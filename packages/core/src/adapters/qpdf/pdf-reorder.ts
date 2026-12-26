import { mkdir, rm, stat } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';

import { pdfReorderOptionsSchema, type PdfReorderOptions } from '../../contracts/operations/pdf-reorder.js';
import { safeExec, type SafeExecOptions, type SafeExecResult } from '../../exec/safe-exec.js';
import { AppError, ErrorCode } from '../../errors.js';
import type { Adapter, AdapterContext, AdapterInputFile, AdapterResult } from '../types.js';
import type { PdfCompressExecutor } from '../ghostscript/pdf-compress.js';

const PDF_MIME = 'application/pdf';
const QPDF_TIMEOUT_MS = 30_000;
const MAX_ENGINE_OUTPUT_BYTES = 64 * 1024;

function error(code: ErrorCode): AppError {
  const messages: Partial<Record<ErrorCode, string>> = {
    [ErrorCode.TYPE_MISMATCH]: 'Jumlah atau format file tidak cocok dengan operasi yang dipilih.',
    [ErrorCode.UNSUPPORTED_FORMAT]: 'Operasi atau format file tidak didukung.',
    [ErrorCode.CORRUPT_FILE]: 'File rusak atau tidak dapat dibaca.',
    [ErrorCode.PASSWORD_PROTECTED]: 'File terlindungi kata sandi.',
    [ErrorCode.ENGINE_FAILED]: 'Engine gagal memproses file.',
    [ErrorCode.OUTPUT_INVALID]: 'Output hasil proses tidak valid.',
    [ErrorCode.VALIDATION_FAILED]: 'Urutan halaman PDF tidak valid.',
    [ErrorCode.RESOURCE_LIMIT]: 'Jumlah halaman melebihi batas yang diizinkan.'
  };
  return new AppError(code, messages[code] ?? 'Terjadi kesalahan internal.');
}

function cancelled(): AppError {
  return new AppError(ErrorCode.CANCELLED, 'Pekerjaan dibatalkan.');
}

function isPasswordMessage(value: unknown): boolean {
  return typeof value === 'string' && /password|encrypt(?:ed|ion)?|protect(?:ed|ion)?/iu.test(value);
}

function isPreservedError(value: unknown): value is AppError {
  return value instanceof AppError
    && (value.code === ErrorCode.ENGINE_UNAVAILABLE || value.code === ErrorCode.ENGINE_TIMEOUT || value.code === ErrorCode.CANCELLED);
}

function executionOptions(signal: AbortSignal, cwd: string): SafeExecOptions {
  return {
    cwd,
    signal,
    timeoutMs: QPDF_TIMEOUT_MS,
    maxStdoutBytes: MAX_ENGINE_OUTPUT_BYTES,
    maxStderrBytes: MAX_ENGINE_OUTPUT_BYTES
  };
}

function safeStem(originalName: string): string {
  const cleaned = basename(originalName.replace(/\\/gu, '/')).replace(/[\u0000-\u001f\u007f\\/]/gu, '').trim();
  const extension = extname(cleaned);
  const stem = cleaned.slice(0, Math.max(0, cleaned.length - extension.length)).trim();
  return Array.from(stem.length > 0 ? stem : 'document').slice(0, 240).join('');
}

function safeFileName(input: AdapterInputFile): string {
  return Array.from(basename(input.originalName.replace(/\\/gu, '/')).replace(/[\u0000-\u001f\u007f\\/]/gu, '').trim() || 'document.pdf')
    .slice(0, 240)
    .join('');
}

function inputError(code: ErrorCode, input: AdapterInputFile): AppError {
  const fileName = safeFileName(input);
  const detail = code === ErrorCode.PASSWORD_PROTECTED ? 'terlindungi kata sandi.' : 'rusak atau tidak dapat dibaca.';
  return new AppError(code, `File ${fileName} ${detail}`, { details: { fileName } });
}

function parsePageCount(result: SafeExecResult): number {
  if (result.exitCode !== 0 || !/^[1-9][0-9]*$/u.test(result.stdout.trim())) throw error(ErrorCode.CORRUPT_FILE);
  const pages = Number(result.stdout.trim());
  if (!Number.isSafeInteger(pages) || pages < 1) throw error(ErrorCode.CORRUPT_FILE);
  return pages;
}

async function inputSize(input: AdapterInputFile): Promise<void> {
  try {
    const inputStat = await stat(input.path);
    if (!inputStat.isFile() || inputStat.size <= 0) throw new Error('invalid input');
  } catch {
    throw inputError(ErrorCode.CORRUPT_FILE, input);
  }
}

async function readInputPages(
  input: AdapterInputFile,
  executor: PdfCompressExecutor,
  context: AdapterContext<PdfReorderOptions>
): Promise<number> {
  try {
    const check = await executor('qpdf', ['--check', input.path], executionOptions(context.signal, context.workDir));
    if (check.exitCode !== 0) {
      throw inputError(isPasswordMessage(`${check.stdout}\n${check.stderr}`) ? ErrorCode.PASSWORD_PROTECTED : ErrorCode.CORRUPT_FILE, input);
    }

    const pagesResult = await executor('qpdf', ['--show-npages', input.path], executionOptions(context.signal, context.workDir));
    if (pagesResult.exitCode !== 0 || isPasswordMessage(`${pagesResult.stdout}\n${pagesResult.stderr}`)) {
      throw inputError(isPasswordMessage(`${pagesResult.stdout}\n${pagesResult.stderr}`) ? ErrorCode.PASSWORD_PROTECTED : ErrorCode.CORRUPT_FILE, input);
    }
    try {
      return parsePageCount(pagesResult);
    } catch {
      throw inputError(ErrorCode.CORRUPT_FILE, input);
    }
  } catch (cause) {
    if (cause instanceof AppError && (cause.code === ErrorCode.PASSWORD_PROTECTED || cause.code === ErrorCode.CORRUPT_FILE)) throw cause;
    if (isPreservedError(cause)) throw cause;
    throw inputError(isPasswordMessage(cause instanceof Error ? cause.message : cause) ? ErrorCode.PASSWORD_PROTECTED : ErrorCode.CORRUPT_FILE, input);
  }
}

async function verifyOutput(
  outputPath: string,
  expectedPages: number,
  executor: PdfCompressExecutor,
  context: AdapterContext<PdfReorderOptions>
): Promise<void> {
  const outputStat = await stat(outputPath).catch(() => undefined);
  if (outputStat === undefined || !outputStat.isFile() || outputStat.size <= 0) throw error(ErrorCode.OUTPUT_INVALID);

  const check = await executor('qpdf', ['--check', outputPath], executionOptions(context.signal, context.workDir));
  if (check.exitCode !== 0) throw error(ErrorCode.OUTPUT_INVALID);
  const pagesResult = await executor('qpdf', ['--show-npages', outputPath], executionOptions(context.signal, context.workDir));
  let actualPages: number;
  try {
    actualPages = parsePageCount(pagesResult);
  } catch {
    throw error(ErrorCode.OUTPUT_INVALID);
  }
  if (actualPages !== expectedPages) throw error(ErrorCode.OUTPUT_INVALID);
}

function isPageSelection(pages: readonly PdfReorderOptions['pages'][number][], pageCount: number): boolean {
  if (pages.length < 1 || pages.length > pageCount) return false;
  const seen = new Set<number>();
  for (const item of pages) {
    if (!Number.isSafeInteger(item.page) || item.page < 1 || item.page > pageCount || seen.has(item.page)) return false;
    seen.add(item.page);
  }
  return true;
}

function rotationArguments(pages: readonly PdfReorderOptions['pages'][number][]): string[] {
  const args: string[] = [];
  for (const [index, item] of pages.entries()) {
    if (item.rotation !== 0) args.push(`--rotate=+${item.rotation}:${index + 1}`);
  }
  return args;
}

function createAdapter(executor: PdfCompressExecutor): Adapter<PdfReorderOptions> {
  return {
    id: 'qpdf.pdf-reorder',
    operation: 'pdf.reorder',
    resourceClass: 'light',
    optionsSchema: pdfReorderOptionsSchema,
    canHandle: (inputs) => inputs.length === 1 && inputs[0] !== undefined && inputs[0].mime === PDF_MIME,
    async run(context): Promise<AdapterResult> {
      if (context.signal.aborted) throw cancelled();
      if (context.inputs.length !== 1) throw error(ErrorCode.TYPE_MISMATCH);
      const input = context.inputs[0];
      if (input === undefined) throw error(ErrorCode.TYPE_MISMATCH);
      if (input.mime !== PDF_MIME) throw error(ErrorCode.UNSUPPORTED_FORMAT);

      let options: PdfReorderOptions;
      try {
        options = pdfReorderOptionsSchema.parse(context.options);
      } catch {
        throw error(ErrorCode.VALIDATION_FAILED);
      }

      const outputName = `${safeStem(input.originalName)}-reordered.pdf`;
      const outputPath = join(context.workDir, outputName);
      const reorderedPath = join(context.workDir, '.reordered-source.pdf');
      let keepOutput = false;
      try {
        await mkdir(context.workDir, { recursive: true });
        await context.progress('validating', 'Memvalidasi PDF.');
        await inputSize(input);
        const pageCount = await readInputPages(input, executor, context);
        if (pageCount > context.limits.maxPdfPages) throw error(ErrorCode.RESOURCE_LIMIT);
        if (!isPageSelection(options.pages, pageCount)) throw error(ErrorCode.VALIDATION_FAILED);
        const rotations = rotationArguments(options.pages);
        if (context.signal.aborted) throw cancelled();

        await context.progress('processing', 'Mengurutkan halaman PDF.');
        const reorderedTarget = rotations.length === 0 ? outputPath : reorderedPath;
        const transformed = await executor(
          'qpdf',
          [input.path, '--pages', '.', options.pages.map((item) => item.page).join(','), '--', reorderedTarget],
          executionOptions(context.signal, context.workDir)
        );
        if (transformed.exitCode !== 0) {
          if (isPasswordMessage(`${transformed.stdout}\n${transformed.stderr}`)) throw error(ErrorCode.PASSWORD_PROTECTED);
          throw error(ErrorCode.ENGINE_FAILED);
        }
        if (rotations.length > 0) {
          const rotated = await executor(
            'qpdf',
            [reorderedPath, ...rotations, '--', outputPath],
            executionOptions(context.signal, context.workDir)
          );
          if (rotated.exitCode !== 0) {
            if (isPasswordMessage(`${rotated.stdout}\n${rotated.stderr}`)) throw error(ErrorCode.PASSWORD_PROTECTED);
            throw error(ErrorCode.ENGINE_FAILED);
          }
        }
        if (context.signal.aborted) throw cancelled();

        await context.progress('verifying', 'Memverifikasi hasil PDF.');
        await verifyOutput(outputPath, options.pages.length, executor, context);
        if (context.signal.aborted) throw cancelled();
        keepOutput = true;
        return {
          outputs: [{ path: outputPath, mime: PDF_MIME, suggestedName: outputName, role: 'OUTPUT' }],
          warnings: []
        };
      } catch (cause) {
        if (context.signal.aborted) throw cancelled();
        if (isPreservedError(cause)) throw cause;
        if (cause instanceof AppError) throw cause;
        throw error(ErrorCode.ENGINE_FAILED);
      } finally {
        if (!keepOutput) await rm(outputPath, { force: true }).catch(() => undefined);
        await rm(reorderedPath, { force: true }).catch(() => undefined);
      }
    }
  };
}

export { pdfReorderOptionsSchema };
export type { PdfReorderOptions };
export const pdfReorderAdapter: Adapter<PdfReorderOptions> = createAdapter(safeExec);
export function createQpdfPdfReorderAdapter(executor: PdfCompressExecutor = safeExec): Adapter<PdfReorderOptions> {
  return executor === safeExec ? pdfReorderAdapter : createAdapter(executor);
}
export type { PdfCompressExecutor };
