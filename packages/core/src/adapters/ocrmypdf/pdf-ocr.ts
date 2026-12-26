import { lstat, stat } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';

import { pdfOcrOptionsSchema, type PdfOcrOptions } from '../../contracts/operations/pdf-ocr.js';
import { DEFAULT_OCR_RUNTIME_MS, effectivePdfPageLimit, OCR_SKIP_BIG_MEGAPIXELS } from '../../processing-policy.js';
import { safeExec, type SafeExecOptions, type SafeExecResult } from '../../exec/safe-exec.js';
import { AppError, ErrorCode } from '../../errors.js';
import type { Adapter, AdapterContext, AdapterInputFile, AdapterResult } from '../types.js';

const PDF_MIME = 'application/pdf';
const OCR_TESSERACT_TIMEOUT_SECONDS = 120;
const QPDF_TIMEOUT_MS = 10_000;
const PDFINFO_TIMEOUT_MS = 10_000;
const MAX_ENGINE_OUTPUT_BYTES = 64 * 1024;
const MAX_TEXT_SAMPLE_BYTES = 64 * 1024;
const MAX_QUALITY_SAMPLE_PAGES = 3;
const MIN_RECOGNIZED_CHARACTERS_PER_PAGE = 20;

type PdfOcrExecutor = (
  command: string,
  args?: readonly string[],
  options?: SafeExecOptions
) => Promise<SafeExecResult>;

function genericError(code: ErrorCode): AppError {
  const messages: Partial<Record<ErrorCode, string>> = {
    [ErrorCode.TYPE_MISMATCH]: 'Format file tidak cocok dengan operasi yang dipilih.',
    [ErrorCode.UNSUPPORTED_FORMAT]: 'Operasi atau format file tidak didukung.',
    [ErrorCode.CORRUPT_FILE]: 'File rusak atau tidak dapat dibaca.',
    [ErrorCode.PASSWORD_PROTECTED]: 'File terlindungi kata sandi.',
    [ErrorCode.ENGINE_FAILED]: 'Engine gagal memproses file.',
    [ErrorCode.OUTPUT_INVALID]: 'Output hasil proses tidak valid.',
    [ErrorCode.RESOURCE_LIMIT]: 'Jumlah halaman melebihi batas OCR yang diizinkan.'
  };
  return new AppError(code, messages[code] ?? 'Terjadi kesalahan internal.');
}

function isPreservedError(value: unknown): value is AppError {
  return value instanceof AppError
    && (value.code === ErrorCode.ENGINE_UNAVAILABLE || value.code === ErrorCode.ENGINE_TIMEOUT || value.code === ErrorCode.CANCELLED);
}

function isPasswordMessage(value: unknown): boolean {
  return typeof value === 'string' && /password|encrypt(?:ed|ion)?|protect(?:ed|ion)?/iu.test(value);
}

function commandOptions(signal: AbortSignal, timeoutMs: number, cwd: string): SafeExecOptions {
  return {
    cwd,
    signal,
    timeoutMs,
    maxStdoutBytes: MAX_ENGINE_OUTPUT_BYTES,
    maxStderrBytes: MAX_ENGINE_OUTPUT_BYTES
  };
}

function parsePageCount(result: SafeExecResult, failureCode: ErrorCode = ErrorCode.CORRUPT_FILE): number {
  const value = result.stdout.trim();
  if (result.exitCode !== 0 || !/^[1-9][0-9]*$/u.test(value)) throw genericError(failureCode);
  const pages = Number(value);
  if (!Number.isSafeInteger(pages) || pages < 1) throw genericError(failureCode);
  return pages;
}

async function readInputPageCount(
  input: AdapterInputFile,
  executor: PdfOcrExecutor,
  signal: AbortSignal,
  workDir: string
): Promise<number> {
  try {
    const metadata = await executor('pdfinfo', [input.path], commandOptions(signal, PDFINFO_TIMEOUT_MS, workDir));
    if (metadata.exitCode === 0 && /^Encrypted:\s+yes\b/imu.test(metadata.stdout)) {
      throw genericError(ErrorCode.PASSWORD_PROTECTED);
    }
    const checked = await executor('qpdf', ['--check', input.path], commandOptions(signal, QPDF_TIMEOUT_MS, workDir));
    if (checked.exitCode !== 0) {
      const code = isPasswordMessage(`${checked.stdout}\n${checked.stderr}`) ? ErrorCode.PASSWORD_PROTECTED : ErrorCode.CORRUPT_FILE;
      throw genericError(code);
    }
    const pages = await executor('qpdf', ['--show-npages', input.path], commandOptions(signal, QPDF_TIMEOUT_MS, workDir));
    if (pages.exitCode !== 0 || isPasswordMessage(`${pages.stdout}\n${pages.stderr}`)) {
      throw genericError(isPasswordMessage(`${pages.stdout}\n${pages.stderr}`) ? ErrorCode.PASSWORD_PROTECTED : ErrorCode.CORRUPT_FILE);
    }
    return parsePageCount(pages);
  } catch (cause) {
    if (cause instanceof AppError && cause.code === ErrorCode.PASSWORD_PROTECTED) throw cause;
    if (isPreservedError(cause)) throw cause;
    if (cause instanceof AppError && cause.code === ErrorCode.RESOURCE_LIMIT) throw cause;
    throw genericError(ErrorCode.CORRUPT_FILE);
  }
}

async function assertNonEmptyRegularFile(path: string): Promise<void> {
  try {
    const file = await lstat(path);
    if (!file.isFile() || file.size <= 0) throw genericError(ErrorCode.OUTPUT_INVALID);
  } catch (cause) {
    if (cause instanceof AppError) throw cause;
    throw genericError(ErrorCode.OUTPUT_INVALID);
  }
}

function countRecognizedCharacters(text: string): number {
  const sample = text.slice(0, MAX_TEXT_SAMPLE_BYTES);
  return (sample.match(/[\p{L}\p{N}]/gu) ?? []).length;
}

function outputName(originalName: string): string {
  const safeName = basename(originalName.replace(/\\/gu, '/')).replace(/[\u0000-\u001f\u007f\\/]/gu, '').trim();
  const extension = extname(safeName);
  const stem = safeName.slice(0, Math.max(0, safeName.length - extension.length)).trim();
  return `${(stem.length > 0 ? Array.from(stem).slice(0, 240).join('') : 'document')}-searchable.pdf`;
}

export function createPdfOcrAdapter(executor: PdfOcrExecutor = safeExec): Adapter<PdfOcrOptions> {
  return {
    id: 'ocrmypdf.pdf-ocr',
    operation: 'pdf.ocr',
    resourceClass: 'heavy',
    optionsSchema: pdfOcrOptionsSchema,
    canHandle: (inputs) => inputs.length === 1 && inputs[0]?.mime === PDF_MIME,
    async run(context: AdapterContext<PdfOcrOptions>): Promise<AdapterResult> {
      if (context.signal.aborted) throw new AppError(ErrorCode.CANCELLED, 'Pekerjaan dibatalkan.');
      const input = context.inputs[0];
      if (input === undefined || input.mime !== PDF_MIME) throw genericError(ErrorCode.TYPE_MISMATCH);
      const inputStat = await stat(input.path).catch(() => null);
      if (inputStat === null || !inputStat.isFile() || inputStat.size <= 0) throw genericError(ErrorCode.CORRUPT_FILE);

      const pageCount = await readInputPageCount(input, executor, context.signal, context.workDir);
      const maxPages = effectivePdfPageLimit('pdf.ocr', context.limits.maxPdfPages);
      if (pageCount > maxPages) throw genericError(ErrorCode.RESOURCE_LIMIT);

      const outputPath = join(context.workDir, 'ocr-searchable.pdf');
      const ocrTimeoutMs = context.limits.maxOcrRuntimeMs ?? DEFAULT_OCR_RUNTIME_MS;
      const options = commandOptions(context.signal, ocrTimeoutMs, context.workDir);
      try {
        const ocrResult = await executor('ocrmypdf', [
          '--jobs', '1',
          '--language', context.options.language,
          '--skip-text',
          '--skip-big', String(OCR_SKIP_BIG_MEGAPIXELS),
          '--output-type', 'pdf',
          '--optimize', '0',
          '--tesseract-timeout', String(OCR_TESSERACT_TIMEOUT_SECONDS),
          input.path,
          outputPath
        ], options);
        if (ocrResult.exitCode !== 0) throw genericError(ErrorCode.ENGINE_FAILED);
      } catch (cause) {
        if (isPreservedError(cause)) throw cause;
        throw genericError(ErrorCode.ENGINE_FAILED);
      }

      await assertNonEmptyRegularFile(outputPath);
      const outputCheck = await executor('qpdf', ['--check', outputPath], commandOptions(context.signal, QPDF_TIMEOUT_MS, context.workDir))
        .catch((cause: unknown) => {
          if (isPreservedError(cause)) throw cause;
          throw genericError(ErrorCode.OUTPUT_INVALID);
        });
      if (outputCheck.exitCode !== 0) throw genericError(ErrorCode.OUTPUT_INVALID);
      const outputPages = await executor('qpdf', ['--show-npages', outputPath], commandOptions(context.signal, QPDF_TIMEOUT_MS, context.workDir))
        .catch((cause: unknown) => {
          if (isPreservedError(cause)) throw cause;
          throw genericError(ErrorCode.OUTPUT_INVALID);
        });
      const verifiedOutputPageCount = parsePageCount(outputPages, ErrorCode.OUTPUT_INVALID);
      if (verifiedOutputPageCount !== pageCount) throw genericError(ErrorCode.OUTPUT_INVALID);
      const samplePages = Math.min(pageCount, MAX_QUALITY_SAMPLE_PAGES);
      const extracted = await executor('pdftotext', [
        '-layout', '-f', '1', '-l', String(samplePages), outputPath, '-'
      ], commandOptions(context.signal, PDFINFO_TIMEOUT_MS, context.workDir))
        .catch((cause: unknown) => {
          if (isPreservedError(cause)) throw cause;
          throw genericError(ErrorCode.OUTPUT_INVALID);
        });
      if (extracted.exitCode !== 0) throw genericError(ErrorCode.OUTPUT_INVALID);

      const recognizedCharacters = countRecognizedCharacters(extracted.stdout);
      const warnings: AdapterResult['warnings'] = [];
      if (recognizedCharacters < samplePages * MIN_RECOGNIZED_CHARACTERS_PER_PAGE) {
        warnings.push({
          code: 'LOW_OCR_TEXT',
          message: 'Sedikit teks terbaca dari hasil OCR. Tinjau kualitas pindai dan periksa setiap halaman.',
          details: { recognizedCharacters, pageCount }
        });
      }

      return {
        outputs: [{ path: outputPath, mime: PDF_MIME, suggestedName: outputName(input.originalName), role: 'OUTPUT' }],
        warnings,
        metrics: { pageCount, recognizedCharacters }
      };
    }
  };
}
