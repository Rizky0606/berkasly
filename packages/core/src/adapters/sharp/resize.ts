import { mkdir, rm } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';

import sharp from 'sharp';
import {
  calculateImageResizeDimensions,
  imageResizeOptionsSchema,
  type ImageResizeOptions
} from '../../contracts/operations/image-resize.js';
import { AppError, ErrorCode } from '../../errors.js';
import type { Adapter, AdapterContext, AdapterInputFile, AdapterResult } from '../types.js';

const JPEG_MIME = 'image/jpeg';
const PNG_MIME = 'image/png';
const WEBP_MIME = 'image/webp';
const SUPPORTED_INPUT_MIMES = new Set([JPEG_MIME, PNG_MIME, WEBP_MIME]);
const EXPECTED_FORMATS: Readonly<Record<string, string>> = {
  [JPEG_MIME]: 'jpeg',
  [PNG_MIME]: 'png',
  [WEBP_MIME]: 'webp'
};
const OUTPUT_EXTENSIONS: Readonly<Record<string, string>> = {
  jpeg: 'jpg',
  png: 'png',
  webp: 'webp'
};

type SharpMetadata = Awaited<ReturnType<ReturnType<typeof sharp>['metadata']>>;

function cancelled(): AppError {
  return new AppError(ErrorCode.CANCELLED, 'Pekerjaan dibatalkan.');
}

function safeError(code: ErrorCode): AppError {
  const messages: Partial<Record<ErrorCode, string>> = {
    [ErrorCode.UNSUPPORTED_TYPE]: 'Operasi atau format file tidak didukung.',
    [ErrorCode.TYPE_MISMATCH]: 'Format file tidak cocok dengan operasi yang dipilih.',
    [ErrorCode.CORRUPT_FILE]: 'File rusak atau tidak dapat dibaca.',
    [ErrorCode.IMAGE_TOO_LARGE]: 'Dimensi gambar melebihi batas yang diizinkan.',
    [ErrorCode.OUTPUT_INVALID]: 'Output hasil proses tidak valid.',
    [ErrorCode.ENGINE_FAILED]: 'Engine gagal memproses file.'
  };
  return new AppError(code, messages[code] ?? 'Terjadi kesalahan internal.');
}

function mapSharpError(code: ErrorCode, error: unknown): AppError {
  if (error instanceof AppError) return error;
  if (error instanceof Error && /pixel limit|too many pixels/iu.test(error.message)) {
    return safeError(ErrorCode.IMAGE_TOO_LARGE);
  }
  return safeError(code);
}

function hasValidDimensions(width: number | undefined, height: number | undefined): width is number {
  return width !== undefined && height !== undefined && Number.isSafeInteger(width) && Number.isSafeInteger(height)
    && width > 0 && height > 0;
}

function orientedDimensions(metadata: SharpMetadata): { width: number; height: number } | undefined {
  if (!hasValidDimensions(metadata.width, metadata.height)) return undefined;
  const swaps = metadata.orientation !== undefined && metadata.orientation >= 5 && metadata.orientation <= 8;
  return swaps ? { width: metadata.height as number, height: metadata.width } : { width: metadata.width, height: metadata.height as number };
}

function outputName(originalName: string, format: string): string {
  const safeName = basename(originalName).replace(/[\u0000-\u001f\u007f\\/]/gu, '').trim();
  const extension = extname(safeName);
  const stem = safeName.slice(0, Math.max(0, safeName.length - extension.length)).trim();
  const safeStem = stem.length > 0 ? Array.from(stem).slice(0, 240).join('') : 'image';
  return `${safeStem}.${OUTPUT_EXTENSIONS[format] ?? format}`;
}

function upscaleWarning(
  input: AdapterInputFile,
  sourceWidth: number,
  sourceHeight: number,
  requestedWidth: number,
  requestedHeight: number,
  outputWidth: number,
  outputHeight: number,
  limitedByPixelCap: boolean
) {
  return {
    code: 'UPSCALE_APPLIED',
    message: 'Ukuran gambar diperbesar dari ukuran asli.',
    details: {
      fileId: input.id,
      sourceWidth,
      sourceHeight,
      requestedWidth,
      requestedHeight,
      outputWidth,
      outputHeight,
      limitedByPixelCap
    }
  } as const;
}

export const imageResizeAdapter: Adapter<ImageResizeOptions> = {
  id: 'sharp.resize',
  operation: 'image.resize',
  resourceClass: 'light',
  optionsSchema: imageResizeOptionsSchema,
  canHandle: (inputs) => inputs.length === 1 && inputs[0] !== undefined && SUPPORTED_INPUT_MIMES.has(inputs[0].mime),
  async run(context): Promise<AdapterResult> {
    if (context.signal.aborted) throw cancelled();
    const input = context.inputs[0];
    if (input === undefined || !SUPPORTED_INPUT_MIMES.has(input.mime)) {
      throw safeError(input === undefined ? ErrorCode.TYPE_MISMATCH : ErrorCode.UNSUPPORTED_TYPE);
    }
    const options = imageResizeOptionsSchema.parse(context.options);
    const expectedFormat = EXPECTED_FORMATS[input.mime];
    if (expectedFormat === undefined) throw safeError(ErrorCode.TYPE_MISMATCH);

    await context.progress('processing', 'Mengubah ukuran gambar.');
    let sourceMetadata: SharpMetadata;
    try {
      sourceMetadata = await sharp(input.path, {
        limitInputPixels: context.limits.maxImagePixels,
        failOn: 'error'
      }).metadata();
    } catch (error) {
      throw mapSharpError(ErrorCode.CORRUPT_FILE, error);
    }
    if (sourceMetadata.format !== expectedFormat) throw safeError(ErrorCode.TYPE_MISMATCH);
    const source = orientedDimensions(sourceMetadata);
    if (source === undefined || source.width * source.height > context.limits.maxImagePixels) {
      throw safeError(ErrorCode.IMAGE_TOO_LARGE);
    }
    if (context.signal.aborted) throw cancelled();

    const dimensions = calculateImageResizeDimensions(options, source.width, source.height, context.limits.maxImagePixels);
    const outputPath = join(context.workDir, `${context.jobId}-${input.id}-resize.${OUTPUT_EXTENSIONS[expectedFormat]}`);
    const warning = dimensions.wasUpscale
      ? upscaleWarning(input, source.width, source.height, dimensions.requestedWidth, dimensions.requestedHeight, dimensions.width, dimensions.height, dimensions.limitedByPixelCap)
      : undefined;

    try {
      await mkdir(context.workDir, { recursive: true });
      const fit = options.preserveAspectRatio ? options.fit : 'fill';
      await sharp(input.path, { limitInputPixels: context.limits.maxImagePixels, failOn: 'error' })
        .rotate()
        .resize(dimensions.width, dimensions.height, { fit, withoutEnlargement: false })
        .toFormat(expectedFormat)
        .toFile(outputPath);
    } catch (error) {
      await rm(outputPath, { force: true }).catch(() => undefined);
      if (context.signal.aborted) throw cancelled();
      throw mapSharpError(ErrorCode.CORRUPT_FILE, error);
    }
    if (context.signal.aborted) {
      await rm(outputPath, { force: true }).catch(() => undefined);
      throw cancelled();
    }

    let outputMetadata: SharpMetadata;
    try {
      outputMetadata = await sharp(outputPath, { failOn: 'error' }).metadata();
    } catch (error) {
      await rm(outputPath, { force: true }).catch(() => undefined);
      throw mapSharpError(ErrorCode.OUTPUT_INVALID, error);
    }
    if (outputMetadata.format !== expectedFormat || !hasValidDimensions(outputMetadata.width, outputMetadata.height)) {
      await rm(outputPath, { force: true }).catch(() => undefined);
      throw safeError(ErrorCode.OUTPUT_INVALID);
    }
    if (outputMetadata.width * (outputMetadata.height as number) > context.limits.maxImagePixels) {
      await rm(outputPath, { force: true }).catch(() => undefined);
      throw safeError(ErrorCode.IMAGE_TOO_LARGE);
    }

    return {
      outputs: [{
        path: outputPath,
        mime: input.mime,
        suggestedName: outputName(input.originalName, expectedFormat),
        role: 'OUTPUT'
      }],
      warnings: warning === undefined ? [] : [warning]
    };
  }
};

export function createSharpImageResizeAdapter(): Adapter<ImageResizeOptions> {
  return imageResizeAdapter;
}
