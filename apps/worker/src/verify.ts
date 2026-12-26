import { open, lstat, realpath, type FileHandle } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';

import { AppError, ErrorCode, detectMagicBytes, detectMagicBytesFromParts, detectMagicPrefix, MAX_MAGIC_SCAN_BYTES } from '@berkasly/core';
import type { AdapterOutputFile } from '@berkasly/core';

import { verifyImage } from './verify/image.js';
import { verifyPdf, type PdfExecutor } from './verify/pdf.js';
import { verifyOfficeOutput } from './verify/ooxml.js';

export { verifyPdf } from './verify/pdf.js';
export { verifyImage } from './verify/image.js';
export { verifyOfficeOutput, MAX_OFFICE_OUTPUT_BYTES, DOCX_MIME, XLSX_MIME } from './verify/ooxml.js';
export type { PdfExecutor } from './verify/pdf.js';

export interface VerifiedOutput {
  output: AdapterOutputFile;
  sizeBytes: number;
  mime: string;
  pageCount?: number;
  officeTableCount?: number;
  officeSheetCount?: number;
  width?: number;
  height?: number;
  fileId?: string;
  sourceFileId?: string;
  sourcePath?: string;
}

const IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heif', 'image/avif']);
const OPENDOCUMENT_MIMES = new Set([
  'application/vnd.oasis.opendocument.text',
  'application/vnd.oasis.opendocument.spreadsheet',
  'application/vnd.oasis.opendocument.presentation'
]);

const MAX_UTF8_SEQUENCE_BYTES = 4;

const OFFICE_MIMES = new Set([
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation'
]);

function mimeMatches(detected: string, expected: string): boolean {
  return detected === expected || (detected === 'application/zip' && OFFICE_MIMES.has(expected))
    || (detected.startsWith('image/') && IMAGE_MIMES.has(expected) && detected === expected);
}

async function readFileRange(handle: FileHandle, length: number, position: number): Promise<Buffer> {
  const bytes = Buffer.allocUnsafe(length);
  let offset = 0;
  while (offset < length) {
    const { bytesRead } = await handle.read(bytes, offset, length - offset, position + offset);
    if (bytesRead === 0) throw new AppError(ErrorCode.OUTPUT_INVALID, 'Output berubah saat diverifikasi.');
    offset += bytesRead;
  }
  return bytes;
}

export interface VerifyOutputOptions {
  pdfExecutor?: PdfExecutor;
  signal?: AbortSignal;
  maxPdfPages?: number;
  maxImagePixels?: number;
  maxOfficeOutputBytes?: number;
  maxImageEdge?: number;
  passwordFile?: string;
}

export async function verifyOutput(
  output: AdapterOutputFile,
  workDir: string,
  options: VerifyOutputOptions = {}
): Promise<VerifiedOutput> {
  try {
    const root = await realpath(workDir);
    const outputPath = resolve(output.path);
    const outputRelative = relative(root, outputPath);
    if (outputRelative.startsWith('..') || isAbsolute(outputRelative)) {
      throw new AppError(ErrorCode.OUTPUT_INVALID, 'Output hasil proses tidak berada di direktori kerja.');
    }
    const filePath = await realpath(output.path);
    const fileRelative = relative(root, filePath);
    if (fileRelative.startsWith('..') || isAbsolute(fileRelative)) {
      throw new AppError(ErrorCode.OUTPUT_INVALID, 'Output hasil proses tidak berada di direktori kerja.');
    }
    const fileStat = await lstat(filePath);
    if (!fileStat.isFile() || fileStat.size <= 0) {
      throw new AppError(ErrorCode.OUTPUT_INVALID, 'Output hasil proses tidak valid.');
    }
    const scanBytes = Math.min(fileStat.size, MAX_MAGIC_SCAN_BYTES + (output.mime.startsWith('text/plain') ? MAX_UTF8_SEQUENCE_BYTES : 0));
    const handle = await open(filePath, 'r');
    let detected: ReturnType<typeof detectMagicBytes>;
    try {
      const scanned = await readFileRange(handle, scanBytes, 0);
      if (fileStat.size > MAX_MAGIC_SCAN_BYTES && OPENDOCUMENT_MIMES.has(output.mime)) {
        const tailStart = Math.max(0, fileStat.size - MAX_MAGIC_SCAN_BYTES);
        const tail = await readFileRange(handle, fileStat.size - tailStart, tailStart);
        detected = detectMagicBytesFromParts(scanned, tail, fileStat.size);
      } else {
        detected = fileStat.size <= MAX_MAGIC_SCAN_BYTES ? detectMagicBytes(scanned) : detectMagicPrefix(scanned);
      }
    } finally {
      await handle.close();
    }
    if (!mimeMatches(detected.mime, output.mime)) {
      throw new AppError(ErrorCode.OUTPUT_INVALID, 'Tipe output hasil proses tidak sesuai.');
    }
    if (output.mime === 'application/pdf') {
      const verifiedPdf = await verifyPdf(filePath, options.pdfExecutor, options.signal, options.maxPdfPages, options.passwordFile);
      return {
        output,
        sizeBytes: verifiedPdf.sizeBytes,
        mime: output.mime,
        pageCount: verifiedPdf.pageCount
      };
    }
    if (output.mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      || output.mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') {
      const office = await verifyOfficeOutput(filePath, output.mime, options.maxOfficeOutputBytes);
      return {
        output,
        sizeBytes: office.sizeBytes,
        mime: output.mime,
        ...(office.tableCount === undefined ? {} : { officeTableCount: office.tableCount }),
        ...(office.sheetCount === undefined ? {} : { officeSheetCount: office.sheetCount })
      };
    }
    if (output.mime === 'image/jpeg' || output.mime === 'image/png' || output.mime === 'image/webp'
      || output.mime === 'image/gif' || output.mime === 'image/heif' || output.mime === 'image/avif') {
      if (output.mime === 'image/gif' || output.mime === 'image/heif') {
        return { output, sizeBytes: fileStat.size, mime: output.mime };
      }
      const verifiedImage = await verifyImage(filePath, output.mime, options.signal, options.maxImagePixels,
        output.mime === 'image/png' || output.mime === 'image/webp' ? options.maxImageEdge : undefined);
      return {
        output,
        sizeBytes: fileStat.size,
        mime: output.mime,
        width: verifiedImage.width,
        height: verifiedImage.height
      };
    }
    return { output, sizeBytes: fileStat.size, mime: output.mime };
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(ErrorCode.OUTPUT_INVALID, 'Output hasil proses tidak dapat diverifikasi.', { cause: error });
  }
}
