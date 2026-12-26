import { openAsBlob } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { AppError, ErrorCode } from '../../errors.js';
import { docToPdfOptionsSchema } from '../../jobs/contracts.js';
import { hasWideXlsxSheet, XLSX_WIDE_COLUMN_THRESHOLD } from '../../validation/xlsx.js';
import type { Adapter, AdapterContext, AdapterInputFile, AdapterResult } from '../types.js';

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const PPTX_MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const TXT_MIME = 'text/plain; charset=utf-8';
const ODT_MIME = 'application/vnd.oasis.opendocument.text';
const ODS_MIME = 'application/vnd.oasis.opendocument.spreadsheet';
const ODP_MIME = 'application/vnd.oasis.opendocument.presentation';
const RTF_MIME = 'application/rtf';
const SUPPORTED_INPUT_MIMES = new Set([DOCX_MIME, XLSX_MIME, PPTX_MIME, TXT_MIME, ODT_MIME, ODS_MIME, ODP_MIME, RTF_MIME]);
const PDF_MIME = 'application/pdf';
const MAX_ATTEMPTS = 2;
const RETRYABLE_STATUS = new Set([408, 429, 502, 503, 504]);
const REQUEST_TIMEOUT_MS = 120_000;

type FetchLike = typeof fetch;
type Sleep = (milliseconds: number) => Promise<void>;

export interface GotenbergDocToPdfOptions {
  fetch?: FetchLike;
  sleep?: Sleep;
  requestTimeoutMs?: number;
}

function cancelled(): AppError {
  return new AppError(ErrorCode.CANCELLED, 'Pekerjaan dibatalkan.');
}

function safeError(code: ErrorCode): AppError {
  const messages: Record<ErrorCode, string> = {
    [ErrorCode.CANCELLED]: 'Pekerjaan dibatalkan.',
    [ErrorCode.ENGINE_TIMEOUT]: 'Pemrosesan melewati batas waktu.',
    [ErrorCode.ENGINE_UNAVAILABLE]: 'Engine pemrosesan tidak tersedia.',
    [ErrorCode.ENGINE_FAILED]: 'Engine gagal memproses file.',
    [ErrorCode.CORRUPT_FILE]: 'File rusak atau tidak dapat dibaca.',
    [ErrorCode.PASSWORD_PROTECTED]: 'File terlindungi kata sandi.',
    [ErrorCode.INVALID_PASSWORD]: 'Kata sandi PDF tidak benar.',
    [ErrorCode.SECRET_UNAVAILABLE]: 'Kata sandi tidak tersedia untuk job ini.',
    [ErrorCode.UNSUPPORTED_FORMAT]: 'Operasi atau format file tidak didukung.',
    [ErrorCode.TYPE_MISMATCH]: 'Format file tidak cocok dengan operasi yang dipilih.',
    [ErrorCode.FILE_TOO_LARGE]: 'Ukuran file melebihi batas yang diizinkan.',
    [ErrorCode.TOO_MANY_FILES]: 'Jumlah file melebihi batas yang diizinkan.',
    [ErrorCode.UNSUPPORTED_OPERATION]: 'Operasi ini tidak tersedia.',
    [ErrorCode.STORAGE_MISSING]: 'File sumber tidak tersedia di penyimpanan.',
    [ErrorCode.RESOURCE_LIMIT]: 'Batas sumber daya proses terlampaui.',
    [ErrorCode.OUTPUT_INVALID]: 'Output hasil proses tidak valid.',
    [ErrorCode.NOT_FOUND]: 'File atau job tidak ditemukan.',
    [ErrorCode.CONFLICT]: 'Status job berubah dan tidak dapat diproses.',
    [ErrorCode.UNAUTHORIZED]: 'Autentikasi diperlukan.',
    [ErrorCode.FORBIDDEN]: 'Akses ditolak.',
    [ErrorCode.RATE_LIMITED]: 'Terlalu banyak permintaan.',
    [ErrorCode.INSUFFICIENT_STORAGE]: 'Ruang penyimpanan tidak mencukupi.',
    [ErrorCode.VALIDATION_FAILED]: 'Data job tidak valid.',
    [ErrorCode.INTERNAL]: 'Terjadi kesalahan internal.'
  };
  return new AppError(code, messages[code]);
}

function isAborted(signal: AbortSignal): boolean {
  return signal.aborted;
}

function retryableNetworkError(error: unknown): boolean {
  return error instanceof TypeError || (error instanceof Error && error.name === 'AbortError');
}

function outputName(originalName: string): string {
  const safeName = basename(originalName.replace(/\\/gu, '/')).replace(/[\u0000-\u001f\u007f\\/]/gu, '').trim();
  const stem = safeName.replace(/\.(?:docx|xlsx|pptx|txt|odt|ods|odp|rtf)$/iu, '').trim();
  return `${stem.length > 0 ? Array.from(stem).slice(0, 240).join('') : 'document'}.pdf`;
}

function documentLabel(mime: string): string {
  if (mime === XLSX_MIME) return 'XLSX';
  if (mime === PPTX_MIME) return 'PPTX';
  if (mime === TXT_MIME) return 'TXT';
  if (mime === ODT_MIME) return 'ODT';
  if (mime === ODS_MIME) return 'ODS';
  if (mime === ODP_MIME) return 'ODP';
  if (mime === RTF_MIME) return 'RTF';
  return 'DOCX';
}

function endpoint(baseUrl: string): string {
  return new URL('/forms/libreoffice/convert', baseUrl).toString();
}

function statusError(status: number): AppError {
  if (status === 408) return safeError(ErrorCode.ENGINE_TIMEOUT);
  if (status === 429 || status === 502 || status === 503 || status === 504) return safeError(ErrorCode.ENGINE_UNAVAILABLE);
  if (status === 400 || status === 422) return safeError(ErrorCode.CORRUPT_FILE);
  return safeError(ErrorCode.ENGINE_FAILED);
}

async function waitForRetry(milliseconds: number, signal: AbortSignal, sleep: Sleep): Promise<void> {
  if (signal.aborted) throw cancelled();
  await sleep(milliseconds);
  if (signal.aborted) throw cancelled();
}

async function requestConversion(
  context: AdapterContext<Record<string, never>>,
  input: AdapterInputFile,
  gotenbergUrl: string,
  options: GotenbergDocToPdfOptions
): Promise<{ bytes: Uint8Array; attempts: number }> {
  const requestFetch = options.fetch ?? fetch;
  const sleep = options.sleep ?? ((milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));
  let lastError: AppError | undefined;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    if (isAborted(context.signal)) throw cancelled();
    const requestController = new AbortController();
    const onAbort = (): void => requestController.abort();
    const timer = setTimeout(() => requestController.abort(), options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS);
    context.signal.addEventListener('abort', onAbort, { once: true });
    try {
      const form = new FormData();
      form.append('files', await openAsBlob(input.path), basename(input.originalName));
      const response = await requestFetch(endpoint(gotenbergUrl), {
        method: 'POST',
        body: form,
        signal: requestController.signal
      });
      if (response.ok) return { bytes: new Uint8Array(await response.arrayBuffer()), attempts: attempt };
      const responseText = (await response.text()).toLowerCase();
      lastError = /password|encrypt|protect/u.test(responseText)
        ? safeError(ErrorCode.PASSWORD_PROTECTED)
        : statusError(response.status);
      context.logger.warn({ jobId: context.jobId, attempt, status: response.status, errorCode: lastError.code }, 'Gotenberg conversion request failed');
      if (!RETRYABLE_STATUS.has(response.status) || attempt === MAX_ATTEMPTS) throw lastError;
    } catch (error) {
      if (context.signal.aborted) throw cancelled();
      if (requestController.signal.aborted) {
        lastError = safeError(ErrorCode.ENGINE_TIMEOUT);
      } else if (error instanceof AppError) {
        lastError = error;
      } else if (retryableNetworkError(error)) {
        lastError = safeError(ErrorCode.ENGINE_UNAVAILABLE);
      } else {
        throw safeError(ErrorCode.ENGINE_FAILED);
      }
      context.logger.warn({ jobId: context.jobId, attempt, errorCode: lastError.code }, 'Gotenberg conversion request failed');
      if (attempt === MAX_ATTEMPTS || (!retryableNetworkError(error) && lastError.code !== ErrorCode.ENGINE_UNAVAILABLE && lastError.code !== ErrorCode.ENGINE_TIMEOUT)) {
        throw lastError;
      }
    } finally {
      clearTimeout(timer);
      context.signal.removeEventListener('abort', onAbort);
    }
    await waitForRetry(100, context.signal, sleep);
  }
  throw lastError ?? safeError(ErrorCode.ENGINE_UNAVAILABLE);
}

export function createGotenbergDocToPdfAdapter(
  gotenbergUrl: string,
  options: GotenbergDocToPdfOptions = {}
): Adapter<Record<string, never>> {
  return {
    id: 'gotenberg.doc-to-pdf',
    operation: 'doc.to_pdf',
    resourceClass: 'heavy',
    optionsSchema: docToPdfOptionsSchema,
    canHandle: (inputs) => inputs.length === 1 && inputs[0] !== undefined && SUPPORTED_INPUT_MIMES.has(inputs[0].mime),
    async run(context) {
      const input = context.inputs[0];
      if (input === undefined || !SUPPORTED_INPUT_MIMES.has(input.mime)) throw safeError(ErrorCode.TYPE_MISMATCH);
      const label = documentLabel(input.mime);
      await context.progress('processing', `Mengonversi ${label} ke PDF.`);
      const wideSheet = input.mime === XLSX_MIME && await hasWideXlsxSheet(input.path, XLSX_WIDE_COLUMN_THRESHOLD);
      const conversion = await requestConversion(context, input, gotenbergUrl, options);
      if (conversion.bytes.byteLength === 0) throw safeError(ErrorCode.OUTPUT_INVALID);
      const outputPath = join(context.workDir, `${context.jobId}-${input.id}-document.pdf`);
      await writeFile(outputPath, conversion.bytes, { flag: 'wx' });
      return {
        outputs: [{ path: outputPath, mime: PDF_MIME, suggestedName: outputName(input.originalName), role: 'OUTPUT' }],
        warnings: wideSheet ? [{
          code: 'FIDELITY_MAY_DIFFER',
          message: 'Sheet XLSX sangat lebar; tata letak PDF mungkin berbeda atau terpotong.',
          details: { thresholdColumns: XLSX_WIDE_COLUMN_THRESHOLD }
        }] : [],
        metrics: { engine: 'gotenberg', attempts: conversion.attempts }
      } satisfies AdapterResult;
    }
  };
}
