import { lstat, mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { TextDecoder } from 'node:util';

import { pdfToTextOptionsSchema, type PdfToTextOptions } from '../../contracts/operations/pdf-to-txt.js';
import { safeExec, type SafeExecOptions, type SafeExecResult } from '../../exec/safe-exec.js';
import { AppError, ErrorCode } from '../../errors.js';
import type { Adapter, AdapterContext, AdapterInputFile, AdapterResult } from '../types.js';

const PDF_MIME = 'application/pdf';
const QPDF_TIMEOUT_MS = 60_000;
const POPPLER_TIMEOUT_MS = 60_000;
const MAX_ENGINE_OUTPUT_BYTES = 64 * 1024;
const MAX_TEXT_SAMPLE_BYTES = 64 * 1024;
const MAX_QUALITY_SAMPLE_BYTES = MAX_TEXT_SAMPLE_BYTES + 3;
const MAX_QUALITY_SAMPLE_PAGES = 3;
const MIN_RECOGNIZED_CHARACTERS_PER_PAGE = 20;

export type PdfToTextExecutor = (command: string, args?: readonly string[], options?: SafeExecOptions) => Promise<SafeExecResult>;

function error(code: ErrorCode): AppError {
  const messages: Partial<Record<ErrorCode, string>> = {
    [ErrorCode.TYPE_MISMATCH]: 'Format file tidak cocok dengan operasi yang dipilih.',
    [ErrorCode.UNSUPPORTED_FORMAT]: 'Operasi atau format file tidak didukung.',
    [ErrorCode.CORRUPT_FILE]: 'File rusak atau tidak dapat dibaca.',
    [ErrorCode.PASSWORD_PROTECTED]: 'File terlindungi kata sandi.',
    [ErrorCode.ENGINE_FAILED]: 'Engine gagal memproses file.',
    [ErrorCode.OUTPUT_INVALID]: 'Output hasil proses tidak valid.',
    [ErrorCode.VALIDATION_FAILED]: 'Pilihan ekstraksi PDF tidak valid.',
    [ErrorCode.RESOURCE_LIMIT]: 'Jumlah halaman melebihi batas yang diizinkan.',
    [ErrorCode.FILE_TOO_LARGE]: 'Ukuran file melebihi batas yang diizinkan.'
  };
  return new AppError(code, messages[code] ?? 'Terjadi kesalahan internal.');
}

function preserved(value: unknown): value is AppError {
  return value instanceof AppError
    && (value.code === ErrorCode.ENGINE_UNAVAILABLE || value.code === ErrorCode.ENGINE_TIMEOUT || value.code === ErrorCode.CANCELLED);
}

function password(value: unknown): boolean {
  return typeof value === 'string' && /password|encrypt(?:ed|ion)?|protect(?:ed|ion)?/iu.test(value);
}

function optionsFor(signal: AbortSignal, cwd: string, timeoutMs: number): SafeExecOptions {
  return { cwd, signal, timeoutMs, maxStdoutBytes: MAX_ENGINE_OUTPUT_BYTES, maxStderrBytes: MAX_ENGINE_OUTPUT_BYTES };
}

function safeStem(originalName: string): string {
  const clean = basename(originalName.replace(/\\/gu, '/')).replace(/[\u0000-\u001f\u007f\\/]/gu, '').trim();
  const extension = extname(clean);
  const stem = clean.slice(0, Math.max(0, clean.length - extension.length)).trim();
  return Array.from(stem || 'document').slice(0, 240).join('');
}

async function readPageCount(input: AdapterInputFile, executor: PdfToTextExecutor, context: AdapterContext<PdfToTextOptions>): Promise<number> {
  const options = optionsFor(context.signal, context.workDir, QPDF_TIMEOUT_MS);
  try {
    const checked = await executor('qpdf', ['--check', input.path], options);
    if (checked.exitCode !== 0) throw error(password(`${checked.stdout}\n${checked.stderr}`) ? ErrorCode.PASSWORD_PROTECTED : ErrorCode.CORRUPT_FILE);
    const result = await executor('qpdf', ['--show-npages', input.path], options);
    const value = result.stdout.trim();
    if (result.exitCode !== 0 || !/^[1-9][0-9]*$/u.test(value)) {
      throw error(password(`${result.stdout}\n${result.stderr}`) ? ErrorCode.PASSWORD_PROTECTED : ErrorCode.CORRUPT_FILE);
    }
    const pageCount = Number(value);
    if (!Number.isSafeInteger(pageCount)) throw error(ErrorCode.CORRUPT_FILE);
    if (pageCount > context.limits.maxPdfPages) throw error(ErrorCode.RESOURCE_LIMIT);
    return pageCount;
  } catch (cause) {
    const inputErrorCodes: readonly ErrorCode[] = [ErrorCode.CORRUPT_FILE, ErrorCode.PASSWORD_PROTECTED, ErrorCode.RESOURCE_LIMIT];
    if (cause instanceof AppError && inputErrorCodes.includes(cause.code)) throw cause;
    if (preserved(cause)) throw cause;
    throw error(ErrorCode.CORRUPT_FILE);
  }
}

async function inspectText(path: string, maxBytes: number): Promise<{ size: number; recognizedCharacters: number }> {
  try {
    const file = await lstat(path);
    if (!file.isFile()) throw error(ErrorCode.OUTPUT_INVALID);
    if (file.size > maxBytes || (file.size === 0 && maxBytes < 1)) throw error(ErrorCode.FILE_TOO_LARGE);
    if (file.size === 0) {
      await writeFile(path, '\n');
      return { size: 1, recognizedCharacters: 0 };
    }
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const sample = Buffer.allocUnsafe(MAX_QUALITY_SAMPLE_BYTES);
    let sampleSize = 0;
    let size = 0;
    for await (const chunk of createReadStream(path, { highWaterMark: MAX_TEXT_SAMPLE_BYTES })) {
      size += chunk.byteLength;
      if (size > maxBytes) throw error(ErrorCode.FILE_TOO_LARGE);
      decoder.decode(chunk, { stream: true });
      const sampleChunk = chunk.subarray(0, sample.length - sampleSize);
      sample.set(sampleChunk, sampleSize);
      sampleSize += sampleChunk.length;
    }
    decoder.decode();
    const sampleText = new TextDecoder('utf-8', { ignoreBOM: true }).decode(sample.subarray(0, sampleSize));
    let sampleOffset = 0;
    let recognizedCharacters = 0;
    for (const character of sampleText) {
      if (sampleOffset >= MAX_TEXT_SAMPLE_BYTES) break;
      if (/[\p{L}\p{N}]/u.test(character)) recognizedCharacters += 1;
      sampleOffset += Buffer.byteLength(character);
    }
    return { size, recognizedCharacters };
  } catch (cause) {
    if (cause instanceof AppError && (cause.code === ErrorCode.OUTPUT_INVALID || cause.code === ErrorCode.FILE_TOO_LARGE)) throw cause;
    throw error(ErrorCode.OUTPUT_INVALID);
  }
}

function createAdapter(executor: PdfToTextExecutor): Adapter<PdfToTextOptions> {
  return {
    id: 'poppler.pdf-to-text',
    operation: 'pdf.to_txt',
    resourceClass: 'light',
    optionsSchema: pdfToTextOptionsSchema,
    canHandle: (inputs) => inputs.length === 1 && inputs[0]?.mime === PDF_MIME,
    async run(context): Promise<AdapterResult> {
      if (context.signal.aborted) throw new AppError(ErrorCode.CANCELLED, 'Pekerjaan dibatalkan.');
      if (context.inputs.length !== 1) throw error(ErrorCode.TYPE_MISMATCH);
      const input = context.inputs[0];
      if (input === undefined || input.mime !== PDF_MIME) throw error(ErrorCode.UNSUPPORTED_FORMAT);
      let options: PdfToTextOptions;
      try { options = pdfToTextOptionsSchema.parse(context.options); } catch { throw error(ErrorCode.VALIDATION_FAILED); }
      const inputInfo = await stat(input.path).catch(() => undefined);
      if (inputInfo === undefined || !inputInfo.isFile() || inputInfo.size <= 0) throw error(ErrorCode.CORRUPT_FILE);
      if (inputInfo.size > context.limits.maxUploadBytes) throw error(ErrorCode.FILE_TOO_LARGE);

      await mkdir(context.workDir, { recursive: true });
      await context.progress('validating', 'Memvalidasi PDF.');
      const pageCount = await readPageCount(input, executor, context);
      const outputName = `${safeStem(input.originalName)}.txt`;
      const outputPath = join(context.workDir, 'output.txt');
      try {
        await context.progress('processing', 'Mengekstrak teks PDF.');
        const args = [...(options.preserveLayout ? ['-layout'] : []), input.path, outputPath];
        const result = await executor('pdftotext', args, optionsFor(context.signal, context.workDir, POPPLER_TIMEOUT_MS));
        if (result.exitCode !== 0) throw error(ErrorCode.ENGINE_FAILED);
        const samplePages = Math.min(pageCount, MAX_QUALITY_SAMPLE_PAGES);
        const text = await inspectText(outputPath, context.limits.maxUploadBytes);
        const warnings: AdapterResult['warnings'] = [];
        if (text.recognizedCharacters < samplePages * MIN_RECOGNIZED_CHARACTERS_PER_PAGE) {
          warnings.push({
            code: 'OCR_SUGGESTED',
            message: 'Teks PDF sedikit atau tidak terbaca. Jika dokumen berupa hasil pindai, coba jalankan OCR.',
            details: { recognizedCharacters: text.recognizedCharacters, pageCount }
          });
        }
        return {
          outputs: [{ path: outputPath, mime: 'text/plain; charset=utf-8', suggestedName: outputName, role: 'OUTPUT' }],
          warnings,
          metrics: { pageCount, outputBytes: text.size, recognizedCharacters: text.recognizedCharacters }
        };
      } catch (cause) {
        await rm(outputPath, { force: true }).catch(() => undefined);
        const outputErrorCodes: readonly ErrorCode[] = [ErrorCode.FILE_TOO_LARGE, ErrorCode.OUTPUT_INVALID, ErrorCode.ENGINE_FAILED];
        if (preserved(cause) || (cause instanceof AppError && outputErrorCodes.includes(cause.code))) throw cause;
        throw error(ErrorCode.ENGINE_FAILED);
      }
    }
  };
}

export const pdfToTextAdapter = createAdapter(safeExec);
export function createPopplerPdfToTextAdapter(executor: PdfToTextExecutor = safeExec): Adapter<PdfToTextOptions> {
  return executor === safeExec ? pdfToTextAdapter : createAdapter(executor);
}
export { pdfToTextOptionsSchema };
export type { PdfToTextOptions };
