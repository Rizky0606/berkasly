import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';
import {
  imageToPdfOptionsSchema,
  type ImageToPdfOptions
} from '../../contracts/operations/image-to-pdf.js';
import { AppError, ErrorCode } from '../../errors.js';
import type { Adapter, AdapterContext, AdapterInputFile, AdapterResult } from '../types.js';

const JPEG_MIME = 'image/jpeg';
const PNG_MIME = 'image/png';
const WEBP_MIME = 'image/webp';
const PDF_MIME = 'application/pdf';
const SUPPORTED_INPUT_MIMES = new Set([JPEG_MIME, PNG_MIME, WEBP_MIME]);
const EXPECTED_FORMATS: Readonly<Record<string, string>> = {
  [JPEG_MIME]: 'jpeg',
  [PNG_MIME]: 'png',
  [WEBP_MIME]: 'webp'
};
const PAGE_SIZES: Readonly<Record<Exclude<ImageToPdfOptions['pageSize'], 'image'>, [number, number]>> = {
  A4: [595.28, 841.89],
  Letter: [612, 792]
};

type SharpMetadata = Awaited<ReturnType<ReturnType<typeof sharp>['metadata']>>;

type NormalizedImage = {
  bytes: Buffer;
  format: 'jpeg' | 'png';
  width: number;
  height: number;
};

function safeError(code: ErrorCode): AppError {
  const messages: Partial<Record<ErrorCode, string>> = {
    [ErrorCode.TYPE_MISMATCH]: 'Format file tidak cocok dengan operasi yang dipilih.',
    [ErrorCode.UNSUPPORTED_FORMAT]: 'Operasi atau format file tidak didukung.',
    [ErrorCode.CORRUPT_FILE]: 'File rusak atau tidak dapat dibaca.',
    [ErrorCode.RESOURCE_LIMIT]: 'Dimensi gambar melebihi batas yang diizinkan.',
    [ErrorCode.OUTPUT_INVALID]: 'Output hasil proses tidak valid.',
    [ErrorCode.VALIDATION_FAILED]: 'Opsi ukuran halaman atau margin tidak valid.'
  };
  return new AppError(code, messages[code] ?? 'Terjadi kesalahan internal.');
}

function cancelled(): AppError {
  return new AppError(ErrorCode.CANCELLED, 'Pekerjaan dibatalkan.');
}

function hasValidDimensions(width: number | undefined, height: number | undefined): width is number {
  return width !== undefined && height !== undefined && Number.isSafeInteger(width) && Number.isSafeInteger(height)
    && width > 0 && height > 0;
}

function mapSharpError(code: ErrorCode, error: unknown): AppError {
  if (error instanceof AppError) return error;
  if (error instanceof Error && /pixel limit|too many pixels/iu.test(error.message)) {
    return safeError(ErrorCode.RESOURCE_LIMIT);
  }
  return safeError(code);
}

function outputPath(context: AdapterContext<ImageToPdfOptions>): string {
  return join(context.workDir, `${context.jobId}-image-to-pdf.pdf`);
}

function ensurePageArea(pageWidth: number, pageHeight: number, margin: number): void {
  if (margin * 2 >= pageWidth || margin * 2 >= pageHeight) throw safeError(ErrorCode.VALIDATION_FAILED);
}

async function normalizeImage(
  context: AdapterContext<ImageToPdfOptions>,
  input: AdapterInputFile
): Promise<NormalizedImage> {
  const expectedFormat = EXPECTED_FORMATS[input.mime];
  if (expectedFormat === undefined) throw safeError(ErrorCode.TYPE_MISMATCH);

  const inputBytes = await readFile(input.path);
  let metadata: SharpMetadata;
  try {
    metadata = await sharp(inputBytes, {
      limitInputPixels: context.limits.maxImagePixels,
      failOn: 'error'
    }).metadata();
  } catch (error) {
    throw mapSharpError(ErrorCode.CORRUPT_FILE, error);
  }
  if (metadata.format !== expectedFormat || !hasValidDimensions(metadata.width, metadata.height)) {
    throw safeError(ErrorCode.TYPE_MISMATCH);
  }
  if (metadata.width * (metadata.height as number) > context.limits.maxImagePixels) {
    throw safeError(ErrorCode.RESOURCE_LIMIT);
  }

  try {
    const pipeline = sharp(inputBytes, {
      limitInputPixels: context.limits.maxImagePixels,
      failOn: 'error'
    }).rotate();
    const bytes = expectedFormat === 'png'
      ? await pipeline.png().toBuffer()
      : await pipeline.jpeg({ quality: 90 }).toBuffer();
    const normalized = sharp(bytes, { limitInputPixels: context.limits.maxImagePixels, failOn: 'error' });
    const outputMetadata = await normalized.metadata();
    if (!hasValidDimensions(outputMetadata.width, outputMetadata.height)
      || outputMetadata.format !== (expectedFormat === 'png' ? 'png' : 'jpeg')) {
      throw safeError(ErrorCode.OUTPUT_INVALID);
    }
    if (outputMetadata.width * (outputMetadata.height as number) > context.limits.maxImagePixels) {
      throw safeError(ErrorCode.RESOURCE_LIMIT);
    }
    return {
      bytes,
      format: expectedFormat === 'png' ? 'png' : 'jpeg',
      width: outputMetadata.width,
      height: outputMetadata.height
    };
  } catch (error) {
    throw mapSharpError(ErrorCode.CORRUPT_FILE, error);
  }
}

function pageLayout(
  pageSize: ImageToPdfOptions['pageSize'],
  margin: number,
  imageWidth: number,
  imageHeight: number
): { pageWidth: number; pageHeight: number; drawWidth: number; drawHeight: number; x: number; y: number } {
  if (pageSize === 'image') {
    const pageWidth = imageWidth + margin * 2;
    const pageHeight = imageHeight + margin * 2;
    return { pageWidth, pageHeight, drawWidth: imageWidth, drawHeight: imageHeight, x: margin, y: margin };
  }
  const dimensions = PAGE_SIZES[pageSize];
  const [pageWidth, pageHeight] = dimensions;
  ensurePageArea(pageWidth, pageHeight, margin);
  const availableWidth = pageWidth - margin * 2;
  const availableHeight = pageHeight - margin * 2;
  const scale = Math.min(availableWidth / imageWidth, availableHeight / imageHeight);
  const drawWidth = imageWidth * scale;
  const drawHeight = imageHeight * scale;
  return {
    pageWidth,
    pageHeight,
    drawWidth,
    drawHeight,
    x: (pageWidth - drawWidth) / 2,
    y: (pageHeight - drawHeight) / 2
  };
}

export const imageToPdfAdapter: Adapter<ImageToPdfOptions> = {
  id: 'pdf.image-to-pdf',
  operation: 'image.to_pdf',
  resourceClass: 'light',
  optionsSchema: imageToPdfOptionsSchema,
  canHandle: (inputs) => inputs.length > 0 && inputs.every((input) => SUPPORTED_INPUT_MIMES.has(input.mime)),
  async run(context): Promise<AdapterResult> {
    if (context.signal.aborted) throw cancelled();
    const options = imageToPdfOptionsSchema.parse(context.options);
    if (context.inputs.length === 0 || context.inputs.length > context.limits.maxBatchFiles
      || context.inputs.length > context.limits.maxPdfPages) {
      throw new AppError(ErrorCode.TOO_MANY_FILES, 'Jumlah file melebihi batas yang diizinkan.');
    }
    if (context.inputs.some((input) => !SUPPORTED_INPUT_MIMES.has(input.mime))) {
      throw safeError(ErrorCode.UNSUPPORTED_FORMAT);
    }

    const destination = outputPath(context);
    try {
      await context.progress('processing', 'Mengonversi gambar ke PDF.');
      const document = await PDFDocument.create();
      for (const [index, input] of context.inputs.entries()) {
        if (context.signal.aborted) throw cancelled();
        await context.fileProgress?.(index, 'processing');
        const normalized = await normalizeImage(context, input);
        if (context.signal.aborted) throw cancelled();
        const layout = pageLayout(options.pageSize, options.margin, normalized.width, normalized.height);
        const page = document.addPage([layout.pageWidth, layout.pageHeight]);
        const embedded = normalized.format === 'png'
          ? await document.embedPng(normalized.bytes)
          : await document.embedJpg(normalized.bytes);
        page.drawImage(embedded, {
          x: layout.x,
          y: layout.y,
          width: layout.drawWidth,
          height: layout.drawHeight
        });
        await context.fileProgress?.(index, 'completed');
      }
      if (context.signal.aborted) throw cancelled();
      const bytes = await document.save();
      await mkdir(context.workDir, { recursive: true });
      await writeFile(destination, bytes, { flag: 'wx' });
      if (context.signal.aborted) throw cancelled();
      const outputBytes = await readFile(destination);
      const verified = await PDFDocument.load(outputBytes);
      if (verified.getPageCount() !== context.inputs.length || outputBytes.byteLength === 0) {
        throw safeError(ErrorCode.OUTPUT_INVALID);
      }
      return {
        outputs: [{
          path: destination,
          mime: PDF_MIME,
          suggestedName: 'image-to-pdf.pdf',
          role: 'OUTPUT'
        }],
        warnings: []
      };
    } catch (error) {
      await rm(destination, { force: true }).catch(() => undefined);
      if (context.signal.aborted) throw cancelled();
      if (error instanceof AppError) throw error;
      throw safeError(ErrorCode.OUTPUT_INVALID);
    }
  }
};

export function createImageToPdfAdapter(): Adapter<ImageToPdfOptions> {
  return imageToPdfAdapter;
}
