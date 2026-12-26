import { lstat, rm } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';

import { AppError, ErrorCode, safeExec } from '@berkasly/core';
import type { SafeExecOptions, SafeExecResult } from '@berkasly/core';
import type { AdapterOutputFile } from '@berkasly/core';

export type PdfExecutor = (
  command: string,
  args?: readonly string[],
  options?: SafeExecOptions
) => Promise<SafeExecResult>;

const QPDF_TIMEOUT_MS = 10_000;
const THUMBNAIL_TIMEOUT_MS = 30_000;
const MAX_ENGINE_OUTPUT_BYTES = 64 * 1024;

function invalidPdf(): AppError {
  return new AppError(ErrorCode.OUTPUT_INVALID, 'Output PDF hasil proses tidak valid.');
}

function preserveEngineError(error: unknown): boolean {
  return error instanceof AppError
    && (error.code === ErrorCode.ENGINE_UNAVAILABLE
      || error.code === ErrorCode.ENGINE_TIMEOUT
      || error.code === ErrorCode.CANCELLED);
}

async function assertNonEmptyRegularFile(path: string, errorFactory: () => AppError): Promise<number> {
  try {
    const fileStat = await lstat(path);
    if (!fileStat.isFile() || fileStat.size <= 0) throw errorFactory();
    return fileStat.size;
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw errorFactory();
  }
}

/** Runs qpdf integrity validation and returns the verified positive page count. */
export async function verifyPdf(
  pdfPath: string,
  executor: PdfExecutor = safeExec,
  signal?: AbortSignal,
  maxPages?: number,
  passwordFile?: string
): Promise<{ sizeBytes: number; pageCount: number }> {
  const sizeBytes = await assertNonEmptyRegularFile(pdfPath, invalidPdf);
  const executionOptions: SafeExecOptions = {
    signal,
    timeoutMs: QPDF_TIMEOUT_MS,
    maxStdoutBytes: MAX_ENGINE_OUTPUT_BYTES,
    maxStderrBytes: MAX_ENGINE_OUTPUT_BYTES
  };

  const passwordArgs = passwordFile === undefined ? [] : [`--password-file=${passwordFile}`];
  try {
    const checked = await executor('qpdf', [...passwordArgs, '--check', pdfPath], executionOptions);
    if (checked.exitCode !== 0) throw invalidPdf();
  } catch (error) {
    if (preserveEngineError(error)) throw error;
    throw invalidPdf();
  }

  try {
    const pages = await executor('qpdf', [...passwordArgs, '--show-npages', pdfPath], executionOptions);
    const pageText = pages.stdout.trim();
    if (pages.exitCode !== 0 || !/^[1-9][0-9]*$/u.test(pageText)) throw invalidPdf();
    const pageCount = Number(pageText);
    if (!Number.isSafeInteger(pageCount) || pageCount < 1) throw invalidPdf();
    if (maxPages !== undefined && pageCount > maxPages) {
      throw new AppError(ErrorCode.RESOURCE_LIMIT, 'Jumlah halaman output melebihi batas yang diizinkan.');
    }
    return { sizeBytes, pageCount };
  } catch (error) {
    if (preserveEngineError(error)) throw error;
    if (error instanceof AppError && error.code === ErrorCode.RESOURCE_LIMIT) throw error;
    throw invalidPdf();
  }
}

function previewName(suggestedName: string): string {
  const safeName = basename(suggestedName)
    .replace(/[\u0000-\u001f\u007f\\/]/gu, '')
    .trim();
  const stem = safeName.replace(/\.pdf$/iu, '').trim();
  return `${stem.length > 0 ? stem.slice(0, 240) : 'document'}-preview.png`;
}

/** Renders page one at 60 DPI with Poppler and returns the PREVIEW output descriptor. */
export async function createPdfThumbnail(
  pdfPath: string,
  workDir: string,
  suggestedName: string,
  executor: PdfExecutor = safeExec,
  signal?: AbortSignal
): Promise<AdapterOutputFile> {
  const sourceStem = basename(pdfPath, extname(pdfPath));
  const prefix = join(workDir, `${sourceStem}-preview`);
  const thumbnailPath = `${prefix}.png`;
  try {
    const result = await executor('pdftoppm', [
      '-r', '60',
      '-f', '1',
      '-l', '1',
      '-singlefile',
      '-png',

      pdfPath,
      prefix
    ], {
      signal,
      timeoutMs: THUMBNAIL_TIMEOUT_MS,
      maxStdoutBytes: MAX_ENGINE_OUTPUT_BYTES,
      maxStderrBytes: MAX_ENGINE_OUTPUT_BYTES
    });
    if (result.exitCode !== 0) throw new AppError(ErrorCode.OUTPUT_INVALID, 'Thumbnail PDF tidak valid.');
    await assertNonEmptyRegularFile(thumbnailPath, () => new AppError(ErrorCode.OUTPUT_INVALID, 'Thumbnail PDF tidak valid.'));
    return {
      path: thumbnailPath,
      mime: 'image/png',
      suggestedName: previewName(suggestedName),
      role: 'PREVIEW'
    };
  } catch (error) {
    await rm(thumbnailPath, { force: true }).catch(() => undefined);
    if (preserveEngineError(error)) throw error;
    throw new AppError(ErrorCode.OUTPUT_INVALID, 'Thumbnail PDF tidak dapat dibuat.', { cause: error });
  }
}
