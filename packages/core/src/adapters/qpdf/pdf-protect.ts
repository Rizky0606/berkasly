import { randomBytes } from 'node:crypto';
import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';

import { safeExec, type SafeExecOptions, type SafeExecResult } from '../../exec/safe-exec.js';
import {
  pdfProtectOptionsSchema,
  pdfUnlockOptionsSchema,
  pdfUserPasswordSchema,
  type PdfProtectOptions,
  type PdfUnlockOptions
} from '../../contracts/operations/pdf-protect.js';
import { AppError, ErrorCode } from '../../errors.js';
import type { Adapter, AdapterContext, AdapterInputFile, AdapterResult } from '../types.js';
import type { PdfCompressExecutor } from '../ghostscript/pdf-compress.js';

const PDF_MIME = 'application/pdf';
const QPDF_TIMEOUT_MS = 60_000;
const MAX_ENGINE_OUTPUT_BYTES = 64 * 1024;

function failure(code: ErrorCode): AppError {
  const messages: Partial<Record<ErrorCode, string>> = {
    [ErrorCode.TYPE_MISMATCH]: 'Format file tidak cocok dengan operasi yang dipilih.',
    [ErrorCode.UNSUPPORTED_FORMAT]: 'Operasi atau format file tidak didukung.',
    [ErrorCode.CORRUPT_FILE]: 'File rusak atau tidak dapat dibaca.',
    [ErrorCode.PASSWORD_PROTECTED]: 'File terlindungi kata sandi.',
    [ErrorCode.INVALID_PASSWORD]: 'Kata sandi PDF tidak benar.',
    [ErrorCode.SECRET_UNAVAILABLE]: 'Kata sandi tidak tersedia atau telah kedaluwarsa. Buat job baru.',
    [ErrorCode.ENGINE_UNAVAILABLE]: 'Engine pemrosesan tidak tersedia.',
    [ErrorCode.ENGINE_FAILED]: 'Engine gagal memproses file.',
    [ErrorCode.OUTPUT_INVALID]: 'Output hasil proses tidak valid.',
    [ErrorCode.RESOURCE_LIMIT]: 'Jumlah halaman melebihi batas yang diizinkan.',
    [ErrorCode.CANCELLED]: 'Pekerjaan dibatalkan.'
  };
  return new AppError(code, messages[code] ?? 'Terjadi kesalahan internal.');
}

function preserved(error: unknown): error is AppError {
  return error instanceof AppError
    && (error.code === ErrorCode.ENGINE_UNAVAILABLE || error.code === ErrorCode.ENGINE_TIMEOUT || error.code === ErrorCode.CANCELLED);
}

function passwordFailure(result: SafeExecResult): boolean {
  return /\b(?:password\b.{0,40}\b(?:invalid|incorrect|wrong|bad|does not match)|(?:invalid|incorrect|wrong|bad)\b.{0,40}\bpassword)\b/iu.test(`${result.stdout}\n${result.stderr}`);
}

function execOptions(context: AdapterContext<unknown>): SafeExecOptions {
  return {
    cwd: context.workDir,
    signal: context.signal,
    timeoutMs: QPDF_TIMEOUT_MS,
    maxStdoutBytes: MAX_ENGINE_OUTPUT_BYTES,
    maxStderrBytes: MAX_ENGINE_OUTPUT_BYTES
  };
}

function outputStem(originalName: string): string {
  const name = basename(originalName.replace(/\\/gu, '/')).replace(/[\u0000-\u001f\u007f\\/]/gu, '').trim();
  const extension = extname(name);
  const stem = name.slice(0, Math.max(0, name.length - extension.length)).trim();
  return Array.from(stem || 'document').slice(0, 240).join('');
}

function pages(result: SafeExecResult): number {
  const text = result.stdout.trim();
  if (result.exitCode !== 0 || !/^[1-9][0-9]*$/u.test(text)) throw failure(ErrorCode.CORRUPT_FILE);
  const count = Number(text);
  if (!Number.isSafeInteger(count) || count < 1) throw failure(ErrorCode.CORRUPT_FILE);
  return count;
}

async function requireInput(input: AdapterInputFile, context: AdapterContext<unknown>): Promise<void> {
  try {
    const inputStat = await stat(input.path);
    if (!inputStat.isFile() || inputStat.size <= 0 || input.mime !== PDF_MIME) throw new Error('invalid');
  } catch {
    throw failure(input.mime === PDF_MIME ? ErrorCode.CORRUPT_FILE : ErrorCode.UNSUPPORTED_FORMAT);
  }
  if (context.signal.aborted) throw failure(ErrorCode.CANCELLED);
}

async function inputPageCount(
  input: AdapterInputFile,
  context: AdapterContext<unknown>,
  executor: PdfCompressExecutor,
  passwordFile?: string,
  invalidPasswordCode: ErrorCode = ErrorCode.PASSWORD_PROTECTED
): Promise<number> {
  const prefix = passwordFile === undefined ? [] : [`--password-file=${passwordFile}`];
  let checked: SafeExecResult;
  try {
    checked = await executor('qpdf', [...prefix, '--check', input.path], execOptions(context));
  } catch (cause) {
    if (preserved(cause)) throw cause;
    throw failure(ErrorCode.CORRUPT_FILE);
  }
  if (checked.exitCode !== 0) {
    if (passwordFailure(checked)) throw failure(invalidPasswordCode);
    throw failure(ErrorCode.CORRUPT_FILE);
  }
  try {
    const result = await executor('qpdf', [...prefix, '--show-npages', input.path], execOptions(context));
    if (result.exitCode !== 0 && passwordFailure(result)) throw failure(invalidPasswordCode);
    return pages(result);
  } catch (cause) {
    if (preserved(cause) || cause instanceof AppError) throw cause;
    throw failure(ErrorCode.CORRUPT_FILE);
  }
}

async function validateOutput(
  outputPath: string,
  context: AdapterContext<unknown>,
  executor: PdfCompressExecutor,
  expectedPages: number,
  passwordFile?: string
): Promise<void> {
  const prefix = passwordFile === undefined ? [] : [`--password-file=${passwordFile}`];
  try {
    const outputStat = await stat(outputPath);
    if (!outputStat.isFile() || outputStat.size <= 0) throw failure(ErrorCode.OUTPUT_INVALID);
    const check = await executor('qpdf', [...prefix, '--check', outputPath], execOptions(context));
    if (check.exitCode !== 0) throw failure(ErrorCode.OUTPUT_INVALID);
    const count = await executor('qpdf', [...prefix, '--show-npages', outputPath], execOptions(context));
    if (pages(count) !== expectedPages) throw failure(ErrorCode.OUTPUT_INVALID);
  } catch (cause) {
    if (preserved(cause) || (cause instanceof AppError && cause.code === ErrorCode.OUTPUT_INVALID)) throw cause;
    throw failure(ErrorCode.OUTPUT_INVALID);
  }
}

function secret(context: AdapterContext<unknown>): string {
  const parsed = pdfUserPasswordSchema.safeParse(context.secret);
  if (!parsed.success) throw failure(ErrorCode.SECRET_UNAVAILABLE);
  return parsed.data;
}

async function privateFile(path: string, content: string): Promise<void> {
  await writeFile(path, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
}

function checkCancelled(context: AdapterContext<unknown>): void {
  if (context.signal.aborted) throw failure(ErrorCode.CANCELLED);
}

function createProtectAdapter(executor: PdfCompressExecutor): Adapter<PdfProtectOptions> {
  return {
    id: 'qpdf.pdf-protect',
    operation: 'pdf.protect',
    resourceClass: 'light',
    optionsSchema: pdfProtectOptionsSchema,
    canHandle: (inputs) => inputs.length === 1 && inputs[0]?.mime === PDF_MIME,
    async run(context): Promise<AdapterResult> {
      const input = context.inputs[0];
      if (input === undefined) throw failure(ErrorCode.TYPE_MISMATCH);
      const password = secret(context);
      const options = pdfProtectOptionsSchema.safeParse(context.options);
      if (!options.success) throw failure(ErrorCode.VALIDATION_FAILED);
      const jobFile = join(context.workDir, 'qpdf-encrypt.json');
      const passwordFile = join(context.workDir, 'qpdf-verify.password');
      const outputPath = join(context.workDir, `${outputStem(input.originalName)}-protected.pdf`);
      let keepOutput = false;
      try {
        await mkdir(context.workDir, { recursive: true, mode: 0o700 });
        await requireInput(input, context);
        await context.progress('validating', 'Memvalidasi PDF.');
        const inputPages = await inputPageCount(input, context, executor);
        if (inputPages > context.limits.maxPdfPages) throw failure(ErrorCode.RESOURCE_LIMIT);
        const ownerPassword = randomBytes(32).toString('base64url');
        const permissions = options.data;
        await privateFile(jobFile, JSON.stringify({
          inputFile: input.path,
          outputFile: outputPath,
          encrypt: {
            userPassword: password,
            ownerPassword,
            '256bit': {
              print: permissions.allowPrinting ? 'full' : 'none',
              modify: permissions.allowModifications ? 'all' : 'none',
              extract: permissions.allowCopying ? 'y' : 'n'
            }
          }
        }));
        await privateFile(passwordFile, `${password}\n`);
        checkCancelled(context);
        await context.progress('processing', 'Melindungi PDF.');
        const encrypted = await executor('qpdf', [`--job-json-file=${jobFile}`], execOptions(context));
        if (encrypted.exitCode !== 0) {
          if (passwordFailure(encrypted)) throw failure(ErrorCode.PASSWORD_PROTECTED);
          throw failure(ErrorCode.ENGINE_FAILED);
        }
        const encryption = await executor('qpdf', ['--is-encrypted', outputPath], execOptions(context));
        if (encryption.exitCode !== 0) throw failure(ErrorCode.OUTPUT_INVALID);
        await context.progress('verifying', 'Memverifikasi hasil PDF.');
        await validateOutput(outputPath, context, executor, inputPages, passwordFile);
        checkCancelled(context);
        keepOutput = true;
        return { outputs: [{ path: outputPath, mime: PDF_MIME, suggestedName: `${outputStem(input.originalName)}-protected.pdf`, role: 'OUTPUT' }], warnings: [] };
      } catch (cause) {
        if (preserved(cause)) throw cause;
        if (cause instanceof AppError) throw cause;
        throw failure(ErrorCode.ENGINE_FAILED);
      } finally {
        await Promise.all([rm(jobFile, { force: true }), rm(passwordFile, { force: true })]);
        if (!keepOutput) await rm(outputPath, { force: true }).catch(() => undefined);
      }
    }
  };
}

function createUnlockAdapter(executor: PdfCompressExecutor): Adapter<PdfUnlockOptions> {
  return {
    id: 'qpdf.pdf-unlock',
    operation: 'pdf.unlock',
    resourceClass: 'light',
    optionsSchema: pdfUnlockOptionsSchema,
    canHandle: (inputs) => inputs.length === 1 && inputs[0]?.mime === PDF_MIME,
    async run(context): Promise<AdapterResult> {
      const input = context.inputs[0];
      if (input === undefined) throw failure(ErrorCode.TYPE_MISMATCH);
      const password = secret(context);
      const passwordFile = join(context.workDir, 'qpdf-unlock.password');
      const outputPath = join(context.workDir, `${outputStem(input.originalName)}-unlocked.pdf`);
      let keepOutput = false;
      try {
        await mkdir(context.workDir, { recursive: true, mode: 0o700 });
        await requireInput(input, context);
        await context.progress('validating', 'Memvalidasi PDF.');
        await privateFile(passwordFile, `${password}\n`);
        const inputPages = await inputPageCount(input, context, executor, passwordFile, ErrorCode.INVALID_PASSWORD);
        if (inputPages > context.limits.maxPdfPages) throw failure(ErrorCode.RESOURCE_LIMIT);
        checkCancelled(context);
        await context.progress('processing', 'Membuka proteksi PDF.');
        const decrypted = await executor('qpdf', [`--password-file=${passwordFile}`, input.path, '--decrypt', '--', outputPath], execOptions(context));
        if (decrypted.exitCode !== 0) {
          if (passwordFailure(decrypted)) throw failure(ErrorCode.INVALID_PASSWORD);
          throw failure(ErrorCode.ENGINE_FAILED);
        }
        await context.progress('verifying', 'Memverifikasi hasil PDF.');
        await validateOutput(outputPath, context, executor, inputPages);
        checkCancelled(context);
        keepOutput = true;
        return { outputs: [{ path: outputPath, mime: PDF_MIME, suggestedName: `${outputStem(input.originalName)}-unlocked.pdf`, role: 'OUTPUT' }], warnings: [] };
      } catch (cause) {
        if (preserved(cause)) throw cause;
        if (cause instanceof AppError) throw cause;
        throw failure(ErrorCode.ENGINE_FAILED);
      } finally {
        await rm(passwordFile, { force: true });
        if (!keepOutput) await rm(outputPath, { force: true }).catch(() => undefined);
      }
    }
  };
}

export const pdfProtectAdapter: Adapter<PdfProtectOptions> = createProtectAdapter(safeExec);
export const pdfUnlockAdapter: Adapter<PdfUnlockOptions> = createUnlockAdapter(safeExec);

export function createQpdfPdfProtectAdapter(executor: PdfCompressExecutor = safeExec): Adapter<PdfProtectOptions> {
  return executor === safeExec ? pdfProtectAdapter : createProtectAdapter(executor);
}

export function createQpdfPdfUnlockAdapter(executor: PdfCompressExecutor = safeExec): Adapter<PdfUnlockOptions> {
  return executor === safeExec ? pdfUnlockAdapter : createUnlockAdapter(executor);
}
