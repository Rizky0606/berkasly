import { openAsBlob } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

import { AppError, ErrorCode } from '../../errors.js';
import { htmlToPdfOptionsSchema } from '../../jobs/contracts.js';
import type { Adapter, AdapterContext, AdapterInputFile } from '../types.js';

const HTML_MIME = 'text/html';
const PDF_MIME = 'application/pdf';
const REQUEST_TIMEOUT_MS = 120_000;

type FetchLike = typeof fetch;

export interface GotenbergHtmlToPdfOptions {
  fetch?: FetchLike;
  requestTimeoutMs?: number;
}

function safeError(code: ErrorCode): AppError {
  const message = code === ErrorCode.CANCELLED ? 'Pekerjaan dibatalkan.'
    : code === ErrorCode.ENGINE_TIMEOUT ? 'Pemrosesan melewati batas waktu.'
      : code === ErrorCode.ENGINE_UNAVAILABLE ? 'Engine pemrosesan tidak tersedia.'
        : code === ErrorCode.CORRUPT_FILE ? 'File rusak atau tidak dapat dibaca.'
          : code === ErrorCode.TYPE_MISMATCH ? 'Format file tidak cocok dengan operasi yang dipilih.'
            : code === ErrorCode.OUTPUT_INVALID ? 'Output hasil proses tidak valid.'
              : 'Engine gagal memproses file.';
  return new AppError(code, message);
}

function endpoint(baseUrl: string): string {
  return new URL('/forms/chromium/convert/html', baseUrl).toString();
}

function outputName(originalName: string): string {
  const safeName = basename(originalName.replace(/\\/gu, '/')).replace(/[\u0000-\u001f\u007f\\/]/gu, '').trim();
  const stem = safeName.replace(/\.html?$/iu, '').trim();
  return `${stem.length > 0 ? Array.from(stem).slice(0, 240).join('') : 'document'}.pdf`;
}

export function createGotenbergHtmlToPdfAdapter(
  gotenbergUrl: string,
  options: GotenbergHtmlToPdfOptions = {}
): Adapter<Record<string, never>> {
  return {
    id: 'gotenberg.html-to-pdf',
    operation: 'html.to_pdf',
    resourceClass: 'heavy',
    optionsSchema: htmlToPdfOptionsSchema,
    canHandle: (inputs) => inputs.length === 1 && inputs[0]?.mime === HTML_MIME,
    async run(context: AdapterContext<Record<string, never>>) {
      const input: AdapterInputFile | undefined = context.inputs[0];
      if (context.inputs.length !== 1 || input?.mime !== HTML_MIME) throw safeError(ErrorCode.TYPE_MISMATCH);
      await context.progress('processing', 'Mengonversi HTML ke PDF.');

      const controller = new AbortController();
      const abort = (): void => controller.abort();
      const timer = setTimeout(abort, options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS);
      context.signal.addEventListener('abort', abort, { once: true });
      let bytes: Uint8Array;
      try {
        const form = new FormData();
        form.append('files', await openAsBlob(input.path), 'index.html');
        const response = await (options.fetch ?? fetch)(endpoint(gotenbergUrl), {
          method: 'POST',
          body: form,
          signal: controller.signal
        });
        if (!response.ok) {
          response.body?.cancel();
          throw safeError(response.status === 408 ? ErrorCode.ENGINE_TIMEOUT
            : response.status === 429 || response.status === 502 || response.status === 503 || response.status === 504
              ? ErrorCode.ENGINE_UNAVAILABLE
              : response.status === 400 || response.status === 422 ? ErrorCode.CORRUPT_FILE : ErrorCode.ENGINE_FAILED);
        }
        bytes = new Uint8Array(await response.arrayBuffer());
      } catch (error) {
        if (context.signal.aborted) throw safeError(ErrorCode.CANCELLED);
        if (controller.signal.aborted) throw safeError(ErrorCode.ENGINE_TIMEOUT);
        if (error instanceof AppError) throw error;
        throw safeError(error instanceof TypeError ? ErrorCode.ENGINE_UNAVAILABLE : ErrorCode.ENGINE_FAILED);
      } finally {
        clearTimeout(timer);
        context.signal.removeEventListener('abort', abort);
      }

      if (bytes.byteLength === 0) throw safeError(ErrorCode.OUTPUT_INVALID);
      const outputPath = join(context.workDir, `${context.jobId}-${input.id}-html.pdf`);
      await writeFile(outputPath, bytes, { flag: 'wx' });
      return {
        outputs: [{ path: outputPath, mime: PDF_MIME, suggestedName: outputName(input.originalName), role: 'OUTPUT' }],
        warnings: [],
        metrics: { engine: 'gotenberg', attempts: 1 }
      };
    }
  };
}
