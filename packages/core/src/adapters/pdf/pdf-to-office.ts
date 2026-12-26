import { lstat } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { safeExec, type SafeExecOptions, type SafeExecResult } from '../../exec/safe-exec.js';
import { AppError, ErrorCode } from '../../errors.js';
import { DEFAULT_PDF_TO_OFFICE_TIMEOUT_MS, effectivePdfPageLimit } from '../../processing-policy.js';
import type { Adapter, AdapterContext, AdapterInputFile, AdapterResult } from '../types.js';
import { pdfToDocxOptionsSchema, type PdfToDocxOptions } from '../../contracts/operations/pdf-to-docx.js';
import { pdfToXlsxOptionsSchema, type PdfToXlsxOptions } from '../../contracts/operations/pdf-to-xlsx.js';

const PDF_MIME = 'application/pdf';
const OUTPUT_LIMIT = 64 * 1024;
type Executor = (command: string, args?: readonly string[], options?: SafeExecOptions) => Promise<SafeExecResult>;
type Format = 'docx' | 'xlsx';

function error(code: ErrorCode): AppError {
  const messages: Partial<Record<ErrorCode, string>> = {
    [ErrorCode.TYPE_MISMATCH]: 'Format file tidak cocok dengan operasi yang dipilih.',
    [ErrorCode.CORRUPT_FILE]: 'File rusak atau tidak dapat dibaca.',
    [ErrorCode.PASSWORD_PROTECTED]: 'File terlindungi kata sandi.',
    [ErrorCode.RESOURCE_LIMIT]: 'Jumlah halaman melebihi batas yang diizinkan.',
    [ErrorCode.ENGINE_FAILED]: 'Engine gagal memproses file.',
    [ErrorCode.OUTPUT_INVALID]: 'Output hasil proses tidak valid.'
  };
  return new AppError(code, messages[code] ?? 'Terjadi kesalahan internal.');
}
function preserved(value: unknown): value is AppError {
  return value instanceof AppError && (value.code === ErrorCode.CANCELLED || value.code === ErrorCode.ENGINE_TIMEOUT || value.code === ErrorCode.ENGINE_UNAVAILABLE);
}
function options(context: AdapterContext<unknown>, timeoutMs: number): SafeExecOptions {
  return { cwd: context.workDir, signal: context.signal, timeoutMs, maxStdoutBytes: OUTPUT_LIMIT, maxStderrBytes: OUTPUT_LIMIT };
}
function pageCount(result: SafeExecResult, failure: ErrorCode): number {
  const value = result.stdout.trim();
  if (result.exitCode !== 0 || !/^[1-9][0-9]*$/u.test(value)) throw error(failure);
  const count = Number(value);
  if (!Number.isSafeInteger(count)) throw error(failure);
  return count;
}

function nonNegativeCount(value: string | undefined): number {
  if (value === undefined || !/^(?:0|[1-9][0-9]*)$/u.test(value)) throw error(ErrorCode.OUTPUT_INVALID);
  const count = Number(value);
  if (!Number.isSafeInteger(count)) throw error(ErrorCode.OUTPUT_INVALID);
  return count;
}
function safeName(name: string, extension: string): string {
  const leaf = basename(name.replace(/\\/gu, '/')).replace(/[\u0000-\u001f\u007f]/gu, '').trim();
  const stem = leaf.slice(0, Math.max(0, leaf.length - extname(leaf).length)).trim();
  return `${Array.from(stem || 'document').slice(0, 240).join('')}.${extension}`;
}
async function ensureOutput(path: string): Promise<void> {
  try { const file = await lstat(path); if (!file.isFile() || file.size <= 0) throw error(ErrorCode.OUTPUT_INVALID); }
  catch (cause) { if (cause instanceof AppError) throw cause; throw error(ErrorCode.OUTPUT_INVALID); }
}

function createAdapter<T>(format: Format, executor: Executor): Adapter<T> {
  const docx = format === 'docx';
  const operation = docx ? 'pdf.to_docx' : 'pdf.to_xlsx';
  return {
    id: docx ? 'docx-from-pdf.pdf-to-docx' : 'camelot.pdf-to-xlsx',
    operation, resourceClass: 'heavy',
    optionsSchema: (docx ? pdfToDocxOptionsSchema : pdfToXlsxOptionsSchema) as Adapter<T>['optionsSchema'],
    canHandle: (inputs: Pick<AdapterInputFile, 'mime' | 'sizeBytes'>[]) => inputs.length === 1 && inputs[0]?.mime === PDF_MIME,
    async run(context: AdapterContext<T>): Promise<AdapterResult> {
      if (context.signal.aborted) throw error(ErrorCode.CANCELLED);
      const input = context.inputs[0];
      if (!input || input.mime !== PDF_MIME) throw error(ErrorCode.TYPE_MISMATCH);
      const inStat = await lstat(input.path).catch(() => null);
      if (!inStat?.isFile() || inStat.size <= 0) throw error(ErrorCode.CORRUPT_FILE);
      const officeTimeoutMs = context.limits.maxPdfToOfficeRuntimeMs ?? DEFAULT_PDF_TO_OFFICE_TIMEOUT_MS;
      const opts = options(context as AdapterContext<unknown>, 10_000);
      let checked: SafeExecResult;
      try { checked = await executor('qpdf', ['--check', input.path], opts); }
      catch (cause) { if (preserved(cause)) throw cause; throw error(ErrorCode.CORRUPT_FILE); }
      if (checked.exitCode !== 0) {
        if (/password|encrypt(?:ed|ion)?/iu.test(`${checked.stdout}\n${checked.stderr}`)) throw error(ErrorCode.PASSWORD_PROTECTED);
        throw error(ErrorCode.CORRUPT_FILE);
      }
      let countResult: SafeExecResult;
      try { countResult = await executor('qpdf', ['--show-npages', input.path], opts); }
      catch (cause) { if (preserved(cause)) throw cause; throw error(ErrorCode.CORRUPT_FILE); }
      const sourcePageCount = pageCount(countResult, ErrorCode.CORRUPT_FILE);
      if (sourcePageCount > effectivePdfPageLimit(operation, context.limits.maxPdfPages)) throw error(ErrorCode.RESOURCE_LIMIT);
      await context.progress('processing');
      const outputPath = join(context.workDir, `converted.${format}`);
      let ruledTableCount: number;
      try {
        if (docx) {
          const tables = await executor('python3', ['-c', 'import camelot,json,sys; tables=camelot.read_pdf(sys.argv[1], pages="all", flavor="lattice", parallel=False); print(json.dumps({"ruledTableCount":len(tables)}))', input.path], options(context as AdapterContext<unknown>, officeTimeoutMs));
          if (tables.exitCode !== 0) throw error(ErrorCode.ENGINE_FAILED);
          const count = /"ruledTableCount"\s*:\s*(\d+)/u.exec(tables.stdout);
          ruledTableCount = nonNegativeCount(count?.[1]);
          const result = await executor('docx-from-pdf', ['convert', input.path, outputPath], options(context as AdapterContext<unknown>, officeTimeoutMs));
          if (result.exitCode !== 0) throw error(ErrorCode.ENGINE_FAILED);
        } else {
          const script = 'import sys, json, camelot; from openpyxl import Workbook; tables=camelot.read_pdf(sys.argv[1], pages="all", flavor="lattice", parallel=False); wb=Workbook(); wb.remove(wb.active); [ (lambda ws,t: [ws.append(list(row)) for row in t.df.itertuples(index=False, name=None)])(wb.create_sheet("Table"+str(i+1)), t) for i,t in enumerate(tables) ]; wb.create_sheet("Table1") if not tables else None; wb.save(sys.argv[2]); print(json.dumps({"ruledTableCount":len(tables)}))';
          const result = await executor('python3', ['-c', script, input.path, outputPath], options(context as AdapterContext<unknown>, officeTimeoutMs));
          if (result.exitCode !== 0) throw error(ErrorCode.ENGINE_FAILED);
          const reported = /"ruledTableCount"\s*:\s*(\d+)/u.exec(result.stdout);
          ruledTableCount = nonNegativeCount(reported?.[1]);
        }
      } catch (cause) { if (preserved(cause) || cause instanceof AppError) throw cause; throw error(ErrorCode.ENGINE_FAILED); }
      await ensureOutput(outputPath);
      const warning = { code: 'FIDELITY_MAY_DIFFER', message: 'Tata letak dan hasil konversi mungkin berbeda dari dokumen asli.' };
      const metrics: Record<string, number> = { sourcePageCount, sourceRuledTableCount: ruledTableCount };
      if (!docx) metrics.sourceSheetCount = Math.max(ruledTableCount, 1);
      return { outputs: [{ path: outputPath, mime: docx ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', suggestedName: safeName(input.originalName, format), role: 'OUTPUT' }], warnings: [warning], metrics };
    }
  };
}
export function createPdfToDocxAdapter(executor: Executor = safeExec): Adapter<PdfToDocxOptions> { return createAdapter<PdfToDocxOptions>('docx', executor); }
export function createPdfToXlsxAdapter(executor: Executor = safeExec): Adapter<PdfToXlsxOptions> { return createAdapter<PdfToXlsxOptions>('xlsx', executor); }
