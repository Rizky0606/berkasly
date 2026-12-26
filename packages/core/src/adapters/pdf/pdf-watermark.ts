import { randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, rm, stat } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';

import { EncryptedPDFError, degrees, PDFDocument, rgb, StandardFonts } from 'pdf-lib';
import { pdfWatermarkOptionsSchema, type PdfWatermarkOptions } from '../../contracts/operations/pdf-watermark.js';
import { AppError, ErrorCode } from '../../errors.js';
import type { Adapter, AdapterContext, AdapterInputFile, AdapterResult } from '../types.js';
import { parsePdfPageRanges } from '../qpdf/pdf-page-ranges.js';

const PDF_MIME = 'application/pdf';
const MAX_TEXT_SIZE = 48;
const PAGE_MARGIN_FRACTION = 0.05;

function error(code: ErrorCode): AppError {
  const messages: Partial<Record<ErrorCode, string>> = {
    [ErrorCode.TYPE_MISMATCH]: 'Format file tidak cocok dengan operasi yang dipilih.',
    [ErrorCode.UNSUPPORTED_FORMAT]: 'Operasi atau format file tidak didukung.',
    [ErrorCode.CORRUPT_FILE]: 'File PDF rusak atau tidak dapat dibaca.',
    [ErrorCode.PASSWORD_PROTECTED]: 'File PDF terlindungi kata sandi.',
    [ErrorCode.RESOURCE_LIMIT]: 'Jumlah halaman melebihi batas yang diizinkan.',
    [ErrorCode.FILE_TOO_LARGE]: 'Ukuran file melebihi batas yang diizinkan.',
    [ErrorCode.ENGINE_FAILED]: 'Engine gagal memproses file.',
    [ErrorCode.OUTPUT_INVALID]: 'Output hasil proses tidak valid.',
    [ErrorCode.VALIDATION_FAILED]: 'Opsi watermark atau rentang halaman tidak valid.'
  };
  return new AppError(code, messages[code] ?? 'Terjadi kesalahan internal.');
}

function safeStem(originalName: string): string {
  const cleaned = basename(originalName.replace(/\\/gu, '/')).replace(/[\u0000-\u001f\u007f\\/]/gu, '').trim();
  const extension = extname(cleaned);
  const stem = cleaned.slice(0, Math.max(0, cleaned.length - extension.length)).trim();
  return Array.from(stem.length > 0 ? stem : 'document').slice(0, 240).join('');
}

function inputFileError(code: ErrorCode, input: AdapterInputFile): AppError {
  const safeName = safeStem(input.originalName);
  const message = code === ErrorCode.PASSWORD_PROTECTED
    ? 'terlindungi kata sandi.'
    : 'rusak atau tidak dapat dibaca.';
  return new AppError(code, `File ${safeName}.pdf ${message}`, { details: { fileName: `${safeName}.pdf` } });
}

function watermarkCoordinates(
  position: PdfWatermarkOptions['position'],
  pageX: number,
  pageY: number,
  pageWidth: number,
  pageHeight: number,
  textWidth: number,
  textHeight: number,
  rotation: number
): { x: number; y: number } {
  const angle = rotation * Math.PI / 180;
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  const corners = [
    [0, 0], [textWidth * cosine, textWidth * sine],
    [-textHeight * sine, textHeight * cosine],
    [textWidth * cosine - textHeight * sine, textWidth * sine + textHeight * cosine]
  ];
  const minX = Math.min(...corners.map(([x]) => x ?? 0));
  const maxX = Math.max(...corners.map(([x]) => x ?? 0));
  const minY = Math.min(...corners.map(([, y]) => y ?? 0));
  const maxY = Math.max(...corners.map(([, y]) => y ?? 0));
  const margin = Math.min(pageWidth, pageHeight) * PAGE_MARGIN_FRACTION;
  const left = pageX + margin;
  const bottom = pageY + margin;
  const right = pageX + pageWidth - margin - (maxX - minX);
  const top = pageY + pageHeight - margin - (maxY - minY);
  const placement = position.split('-');
  const horizontal = placement[1] ?? placement[0];
  const vertical = placement[0] === 'middle' ? 'center' : placement[0];
  const x = horizontal === 'left' ? left : horizontal === 'right' ? right : pageX + (pageWidth - (maxX - minX)) / 2;
  const y = vertical === 'top' ? top : vertical === 'bottom' ? bottom : pageY + (pageHeight - (maxY - minY)) / 2;
  return { x: x - minX, y: y - minY };
}

function watermarkOptions(context: AdapterContext<PdfWatermarkOptions>): PdfWatermarkOptions {
  try {
    return pdfWatermarkOptionsSchema.parse(context.options);
  } catch {
    throw error(ErrorCode.VALIDATION_FAILED);
  }
}

export const pdfWatermarkAdapter: Adapter<PdfWatermarkOptions> = createPdfWatermarkAdapter();

export function createPdfWatermarkAdapter(): Adapter<PdfWatermarkOptions> {
  return {
    id: 'pdf-lib.pdf-watermark',
    operation: 'pdf.watermark',
    resourceClass: 'light',
    optionsSchema: pdfWatermarkOptionsSchema,
    canHandle: (inputs) => inputs.length === 1 && inputs[0]?.mime === PDF_MIME,
    async run(context): Promise<AdapterResult> {
      if (context.signal.aborted) throw error(ErrorCode.CANCELLED);
      const input = context.inputs[0];
      if (input === undefined) throw error(ErrorCode.TYPE_MISMATCH);
      if (input.mime !== PDF_MIME) throw error(ErrorCode.UNSUPPORTED_FORMAT);
      const options = watermarkOptions(context);
      const outputPath = join(context.workDir, `${randomUUID()}.pdf`);
      let outputCreated = false;
      let keepOutput = false;
      try {
        await mkdir(context.workDir, { recursive: true });
        await context.progress('validating', 'Memvalidasi PDF.');
        const inputStat = await lstat(input.path).catch(() => null);
        if (inputStat === null || !inputStat.isFile() || inputStat.size <= 0) throw inputFileError(ErrorCode.CORRUPT_FILE, input);
        if (inputStat.size > context.limits.maxUploadBytes) throw error(ErrorCode.FILE_TOO_LARGE);
        const inputBytes = await readFile(input.path);
        if (inputBytes.length < 5 || !inputBytes.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
          throw inputFileError(ErrorCode.CORRUPT_FILE, input);
        }
        let document: PDFDocument;
        try {
          document = await PDFDocument.load(inputBytes, { updateMetadata: false });
        } catch (cause) {
          if (cause instanceof EncryptedPDFError) throw inputFileError(ErrorCode.PASSWORD_PROTECTED, input);
          throw inputFileError(ErrorCode.CORRUPT_FILE, input);
        }
        if (context.signal.aborted) throw error(ErrorCode.CANCELLED);
        const pageCount = document.getPageCount();
        if (pageCount < 1) throw inputFileError(ErrorCode.CORRUPT_FILE, input);
        if (pageCount > context.limits.maxPdfPages) throw error(ErrorCode.RESOURCE_LIMIT);
        let pages: number[];
        try {
          pages = options.ranges === 'all'
            ? Array.from({ length: pageCount }, (_, index) => index)
            : parsePdfPageRanges(options.ranges, pageCount).pages.map((page) => page - 1);
        } catch {
          throw error(ErrorCode.VALIDATION_FAILED);
        }
        const font = await document.embedFont(StandardFonts.Helvetica);
        try {
          font.encodeText(options.text);
        } catch {
          throw error(ErrorCode.VALIDATION_FAILED);
        }
        await context.progress('processing', 'Menambahkan watermark ke halaman terpilih.');
        for (const pageIndex of pages) {
          if (context.signal.aborted) throw error(ErrorCode.CANCELLED);
          const page = document.getPage(pageIndex);
          const { x: pageX, y: pageY, width: pageWidth, height: pageHeight } = page.getMediaBox();
          const pageRotation = ((page.getRotation().angle % 360) + 360) % 360;
          const displayWidth = pageRotation === 90 || pageRotation === 270 ? pageHeight : pageWidth;
          const displayHeight = pageRotation === 90 || pageRotation === 270 ? pageWidth : pageHeight;
          const initialWidth = font.widthOfTextAtSize(options.text, MAX_TEXT_SIZE);
          const initialHeight = font.heightAtSize(MAX_TEXT_SIZE);
          const angle = options.rotation * Math.PI / 180;
          const rotatedWidth = Math.abs(Math.cos(angle)) * initialWidth + Math.abs(Math.sin(angle)) * initialHeight;
          const rotatedHeight = Math.abs(Math.sin(angle)) * initialWidth + Math.abs(Math.cos(angle)) * initialHeight;
          const maxWidth = displayWidth * (1 - PAGE_MARGIN_FRACTION * 2);
          const maxHeight = displayHeight * (1 - PAGE_MARGIN_FRACTION * 2);
          const fontSize = Math.min(MAX_TEXT_SIZE, MAX_TEXT_SIZE * maxWidth / rotatedWidth, MAX_TEXT_SIZE * maxHeight / rotatedHeight);
          const textWidth = font.widthOfTextAtSize(options.text, fontSize);
          const textHeight = font.heightAtSize(fontSize);
          const displayPosition = watermarkCoordinates(options.position, 0, 0, displayWidth, displayHeight, textWidth, textHeight, options.rotation);
          const x = pageRotation === 90
            ? pageX + pageWidth - displayPosition.y
            : pageRotation === 180
              ? pageX + pageWidth - displayPosition.x
              : pageRotation === 270
                ? pageX + displayPosition.y
                : pageX + displayPosition.x;
          const y = pageRotation === 90
            ? pageY + displayPosition.x
            : pageRotation === 180
              ? pageY + pageHeight - displayPosition.y
              : pageRotation === 270
                ? pageY + pageHeight - displayPosition.x
                : pageY + displayPosition.y;
          page.drawText(options.text, {
            font,
            size: fontSize,
            x,
            y,
            rotate: degrees(options.rotation + pageRotation),
            color: rgb(0.35, 0.35, 0.35),
            opacity: options.opacity
          });
        }
        if (context.signal.aborted) throw error(ErrorCode.CANCELLED);
        await context.progress('verifying', 'Memverifikasi jumlah halaman hasil.');
        const outputBytes = await document.save();
        const outputHandle = await open(outputPath, 'wx');
        outputCreated = true;
        try {
          await outputHandle.writeFile(outputBytes);
        } finally {
          await outputHandle.close();
        }
        const outputStat = await stat(outputPath).catch(() => null);
        if (outputStat === null || !outputStat.isFile() || outputStat.size <= 0) throw error(ErrorCode.OUTPUT_INVALID);
        let verifiedDocument: PDFDocument;
        try {
          verifiedDocument = await PDFDocument.load(outputBytes, { updateMetadata: false });
        } catch {
          throw error(ErrorCode.OUTPUT_INVALID);
        }
        if (verifiedDocument.getPageCount() !== pageCount) throw error(ErrorCode.OUTPUT_INVALID);
        if (context.signal.aborted) throw error(ErrorCode.CANCELLED);
        keepOutput = true;
        return {
          outputs: [{ path: outputPath, mime: PDF_MIME, suggestedName: `${safeStem(input.originalName)}-watermarked.pdf`, role: 'OUTPUT' }],
          warnings: []
        };
      } catch (cause) {
        if (context.signal.aborted) throw error(ErrorCode.CANCELLED);
        if (cause instanceof AppError) throw cause;
        throw error(ErrorCode.ENGINE_FAILED);
      } finally {
        if (!keepOutput && outputCreated) await rm(outputPath, { force: true }).catch(() => undefined);
      }
    }
  };
}
