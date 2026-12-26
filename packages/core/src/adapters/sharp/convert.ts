import { mkdir, readFile, rm } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';

import sharp from 'sharp';
import { imageConvertOptionsSchema, type ImageConvertOptions } from '../../contracts/operations/image-convert.js';
import { AppError, ErrorCode } from '../../errors.js';
import { hasAvifBrand } from '../../validation/magic.js';
import { safeExec, type SafeExecOptions, type SafeExecResult } from '../../exec/safe-exec.js';
import type { Adapter, AdapterContext, AdapterInputFile, AdapterResult } from '../types.js';

const JPEG_MIME = 'image/jpeg';
const PNG_MIME = 'image/png';
const WEBP_MIME = 'image/webp';
const GIF_MIME = 'image/gif';
const HEIF_MIME = 'image/heif';
const AVIF_MIME = 'image/avif';
const HEIF_CONVERT = 'heif-convert';
const COMMON_INPUT_MIMES = [JPEG_MIME, PNG_MIME, WEBP_MIME, GIF_MIME, HEIF_MIME];
const OUTPUT_MIMES: Record<ImageConvertOptions['format'], string> = {
  jpeg: JPEG_MIME,
  png: PNG_MIME,
  webp: WEBP_MIME,
  avif: AVIF_MIME
};
const OUTPUT_EXTENSIONS: Record<ImageConvertOptions['format'], string> = {
  jpeg: 'jpg',
  png: 'png',
  webp: 'webp',
  avif: 'avif'
};
export type ImageConvertExecutor = (
  command: string,
  args: readonly string[],
  options: SafeExecOptions
) => Promise<SafeExecResult>;

type SharpMetadata = Awaited<ReturnType<ReturnType<typeof sharp>['metadata']>>;

function cancelled(): AppError {
  return new AppError(ErrorCode.CANCELLED, 'Pekerjaan dibatalkan.');
}

function safeError(code: ErrorCode): AppError {
  const messages: Partial<Record<ErrorCode, string>> = {
    [ErrorCode.UNSUPPORTED_FORMAT]: 'Operasi atau format file tidak didukung.',
    [ErrorCode.CORRUPT_FILE]: 'File rusak atau tidak dapat dibaca.',
    [ErrorCode.TYPE_MISMATCH]: 'Format file tidak cocok dengan operasi yang dipilih.',
    [ErrorCode.RESOURCE_LIMIT]: 'Dimensi gambar melebihi batas yang diizinkan.',
    [ErrorCode.OUTPUT_INVALID]: 'Output hasil proses tidak valid.',
    [ErrorCode.ENGINE_FAILED]: 'Engine gagal memproses file.'
  };
  return new AppError(code, messages[code] ?? 'Terjadi kesalahan internal.');
}

function inputTypeError(input: AdapterInputFile): AppError {
  return input.mime === GIF_MIME ? safeError(ErrorCode.UNSUPPORTED_FORMAT) : safeError(ErrorCode.TYPE_MISMATCH);
}

function outputName(originalName: string, format: ImageConvertOptions['format']): string {
  const safeName = basename(originalName).replace(/[\u0000-\u001f\u007f\\/]/gu, '').trim();
  const extension = extname(safeName);
  const stem = safeName.slice(0, Math.max(0, safeName.length - extension.length)).trim();
  return `${stem.length > 0 ? Array.from(stem).slice(0, 240).join('') : 'image'}.${OUTPUT_EXTENSIONS[format]}`;
}

function hasValidDimensions(width: number | undefined, height: number | undefined): boolean {
  return width !== undefined && height !== undefined && Number.isSafeInteger(width) && Number.isSafeInteger(height)
    && width > 0 && height > 0;
}

function isGif(format: string | undefined, inputMime: string): boolean {
  return inputMime === GIF_MIME || format?.toLowerCase() === 'gif';
}

function expectedInputFormat(mime: string): string {
  if (mime === JPEG_MIME) return 'jpeg';
  if (mime === PNG_MIME) return 'png';
  return 'webp';
}

type SharpAvifPipeline = ReturnType<typeof sharp> & { avif: (options?: { quality?: number }) => ReturnType<typeof sharp> };

export async function probeSharpAvifCodec(): Promise<boolean> {
  try {
    const encoded = await (sharp({ create: { width: 1, height: 1, channels: 3, background: '#fff' } }) as SharpAvifPipeline)
      .avif({ quality: 50 }).toBuffer();
    if (!hasAvifBrand(encoded)) return false;
    const decoded = await sharp(encoded, { failOn: 'error', limitInputPixels: 1 })
      .raw().toBuffer({ resolveWithObject: true });
    return decoded.info.width === 1 && decoded.info.height === 1
      && decoded.info.channels === 3 && decoded.data.byteLength === 3;
  } catch {
    return false;
  }
}

export interface SharpImageConvertCapabilities {
  avifEnabled?: boolean;
}

function mapSharpError(code: ErrorCode, error: unknown): AppError {
  if (error instanceof AppError) return error;
  if (error instanceof Error && /pixel limit|too many pixels/iu.test(error.message)) {
    return safeError(ErrorCode.RESOURCE_LIMIT);
  }
  return safeError(code);
}

function createImageConvertAdapter(executor: ImageConvertExecutor, capabilities: SharpImageConvertCapabilities): Adapter<ImageConvertOptions> {
  const supportedInputMimes = new Set([...COMMON_INPUT_MIMES, ...(capabilities.avifEnabled === true ? [AVIF_MIME] : [])]);
  return {
    id: 'sharp.convert',
    operation: 'image.convert',
    resourceClass: 'light',
    optionsSchema: imageConvertOptionsSchema,
    canHandle: (inputs) => inputs.length === 1 && inputs[0] !== undefined && supportedInputMimes.has(inputs[0].mime),
    async run(context): Promise<AdapterResult> {
      if (context.signal.aborted) throw cancelled();
      const input = context.inputs[0];
      if (input === undefined || !supportedInputMimes.has(input.mime)) {
        throw input === undefined ? safeError(ErrorCode.TYPE_MISMATCH) : inputTypeError(input);
      }
      const options = imageConvertOptionsSchema.parse(context.options);
      if (input.mime === GIF_MIME || (input.mime === HEIF_MIME && options.format === 'png')
        || (options.format === 'avif' && capabilities.avifEnabled !== true)) {
        throw safeError(ErrorCode.UNSUPPORTED_FORMAT);
      }
      await context.progress('processing', 'Mengonversi gambar.');

      const outputPath = join(context.workDir, `${context.jobId}-${input.id}-image.${OUTPUT_EXTENSIONS[options.format]}`);
      const temporaryPath = input.mime === HEIF_MIME ? join(context.workDir, `${context.jobId}-${input.id}-heif.jpg`) : undefined;
      let sourcePath = input.path;
      let sourceBytes: Buffer | undefined = input.mime === AVIF_MIME ? await readFile(input.path) : undefined;
      try {
        await mkdir(context.workDir, { recursive: true });
        if (temporaryPath !== undefined) {
          try {
            await executor(HEIF_CONVERT, [input.path, temporaryPath], { cwd: context.workDir, signal: context.signal });
          } catch (error) {
            if (error instanceof AppError) throw error;
            throw mapSharpError(ErrorCode.ENGINE_FAILED, error);
          }
          if (context.signal.aborted) throw cancelled();
          sourcePath = temporaryPath;
          sourceBytes = await readFile(sourcePath);
        }

        const source = sourceBytes === undefined ? sourcePath : sourceBytes;
        if (input.mime === AVIF_MIME && !hasAvifBrand(sourceBytes ?? Buffer.alloc(0))) {
          throw safeError(ErrorCode.TYPE_MISMATCH);
        }
        let sourceMetadata: SharpMetadata;
        try {
          sourceMetadata = await sharp(source, {
            limitInputPixels: context.limits.maxImagePixels,
            failOn: 'error'
          }).metadata();
        } catch (error) {
          throw mapSharpError(input.mime === HEIF_MIME ? ErrorCode.OUTPUT_INVALID : ErrorCode.CORRUPT_FILE, error);
        }
        if (isGif(sourceMetadata.format, input.mime)) throw safeError(ErrorCode.UNSUPPORTED_FORMAT);
        if (input.mime === AVIF_MIME
          ? sourceMetadata.format !== 'heif'
          : input.mime !== HEIF_MIME && sourceMetadata.format !== expectedInputFormat(input.mime)) {
          throw safeError(ErrorCode.TYPE_MISMATCH);
        }
        const sourceWidth = sourceMetadata.width;
        const sourceHeight = sourceMetadata.height;
        if (!hasValidDimensions(sourceWidth, sourceHeight)) throw safeError(ErrorCode.CORRUPT_FILE);
        if (sourceWidth * sourceHeight > context.limits.maxImagePixels) throw safeError(ErrorCode.RESOURCE_LIMIT);
        if (context.signal.aborted) throw cancelled();

        const flattened = options.format === 'jpeg' && input.mime === PNG_MIME && sourceMetadata.hasAlpha === true;
        let pipeline = sharp(source, {
          limitInputPixels: context.limits.maxImagePixels,
          failOn: 'error'
        });
        // heif-convert emits upright pixel dimensions and retains the EXIF orientation tag.
        // Rotating that JPEG again would turn the portrait back into landscape.
        if (input.mime !== HEIF_MIME) pipeline = pipeline.rotate();
        if (flattened) pipeline = pipeline.flatten({ background: '#ffffff' });

        if (options.format === 'jpeg') {
          pipeline = pipeline.jpeg({ quality: options.quality, mozjpeg: true });
        } else if (options.format === 'webp') {
          pipeline = pipeline.webp({ quality: options.quality });
        } else if (options.format === 'avif') {
          pipeline = (pipeline as SharpAvifPipeline).avif({ quality: options.quality });
        } else {
          pipeline = pipeline.png();
        }
        await pipeline.toFile(outputPath);
        if (context.signal.aborted) throw cancelled();

        let outputMetadata: SharpMetadata;
        try {
          outputMetadata = await sharp(await readFile(outputPath), { failOn: 'error' }).metadata();
        } catch (error) {
          throw mapSharpError(ErrorCode.OUTPUT_INVALID, error);
        }
        if ((options.format === 'avif'
          ? (!hasAvifBrand(await readFile(outputPath)) || outputMetadata.format !== 'heif')
          : outputMetadata.format !== options.format)
          || !hasValidDimensions(outputMetadata.width, outputMetadata.height)) {
          throw safeError(ErrorCode.OUTPUT_INVALID);
        }

        return {
          outputs: [{
            path: outputPath,
            mime: OUTPUT_MIMES[options.format],
            suggestedName: outputName(input.originalName, options.format),
            role: 'OUTPUT'
          }],
          warnings: flattened ? [{
            code: 'TRANSPARENCY_FLATTENED',
            message: 'Transparansi PNG diratakan dengan latar putih saat dikonversi ke JPEG.'
          }] : []
        };
      } catch (error) {
        await rm(outputPath, { force: true }).catch(() => undefined);
        throw error instanceof AppError ? error : mapSharpError(ErrorCode.CORRUPT_FILE, error);
      } finally {
        if (temporaryPath !== undefined) await rm(temporaryPath, { force: true }).catch(() => undefined);
      }
    }
  };
}

export const imageConvertAdapter: Adapter<ImageConvertOptions> = createImageConvertAdapter(safeExec, {});

export function createSharpImageConvertAdapter(
  executor: ImageConvertExecutor = safeExec,
  capabilities: SharpImageConvertCapabilities = {}
): Adapter<ImageConvertOptions> {
  return executor === safeExec && capabilities.avifEnabled !== true
    ? imageConvertAdapter
    : createImageConvertAdapter(executor, capabilities);
}
