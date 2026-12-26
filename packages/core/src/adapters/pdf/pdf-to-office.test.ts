import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { PDFDocument } from 'pdf-lib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppError, createLogger, ErrorCode, type AdapterContext, type SafeExecOptions, type SafeExecResult } from '../../index.js';
import { createPdfToDocxAdapter, createPdfToXlsxAdapter } from './pdf-to-office.js';

const PDF_MIME = 'application/pdf';
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const roots: string[] = [];

function context(workDir: string, inputPath: string, originalName = 'report.pdf', maxPdfPages = 500): AdapterContext<Record<string, never>> {
  return {
    jobId: '11111111-1111-4111-8111-111111111111',
    workDir,
    inputs: [{ id: '22222222-2222-4222-8222-222222222222', path: inputPath, mime: PDF_MIME, sizeBytes: 7, originalName }],
    options: {},
    signal: new AbortController().signal,
    limits: { maxUploadBytes: 1_000_000, maxBatchFiles: 1, maxPdfPages, maxImagePixels: 1_000_000, zipMaxEntries: 10, zipMaxRatio: 10, zipMaxTotalBytes: 1_000_000 },
    logger: createLogger({ LOG_LEVEL: 'silent' }),
    progress: vi.fn(async () => undefined)
  };
}

async function fixture(): Promise<{ root: string; workDir: string; inputPath: string }> {
  const root = await mkdtemp(join(tmpdir(), 'berkasly-pdf-office-'));
  roots.push(root);
  const workDir = join(root, 'work');
  await mkdir(workDir);
  const inputPath = join(root, 'input.pdf');
  const pdf = await PDFDocument.create();
  pdf.addPage([612, 792]);
  await writeFile(inputPath, await pdf.save());
  return { root, workDir, inputPath };
}

function result(stdout = '', stderr = '', exitCode = 0): SafeExecResult {
  return { stdout, stderr, exitCode, signal: null };
}

afterEach(async () => {
  while (roots.length > 0) {
    const root = roots.pop();
    if (root !== undefined) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

describe('PDF-to-Office adapters', () => {
  it.each([
    ['DOCX', createPdfToDocxAdapter, DOCX_MIME],
    ['XLSX', createPdfToXlsxAdapter, XLSX_MIME]
  ] as const)('converts ruled tables to %s with bounded argv execution and a fidelity warning', async (_label, createAdapter, mime) => {
    const item = await fixture();
    const executor = vi.fn(async (command: string, args: readonly string[] = [], _options?: SafeExecOptions): Promise<SafeExecResult> => {
      if (command === 'qpdf' && args[0] === '--check') return result();
      if (command === 'qpdf' && args[0] === '--show-npages') return result('2\n');
      if (command === 'python3' && args[0] === '-c') {
        if (mime === XLSX_MIME && args.length === 4) {
          const outputPath = args[3];
          if (outputPath === undefined) throw new Error('XLSX output path is absent');
          await writeFile(outputPath, 'office-output');
        }
        return result('{"ruledTableCount":2}\n');
      }
      if (command === 'docx-from-pdf') {
        const outputPath = args[2];
        if (outputPath === undefined) throw new Error('DOCX output path is absent');
        await writeFile(outputPath, 'office-output');
        return result();
      }
      throw new Error(`unexpected command: ${command}`);
    });
    const adapter = createAdapter(executor);
    const output = await adapter.run(context(item.workDir, item.inputPath, '../quarterly report.pdf'));
    const outputPath = output.outputs[0]?.path;
    expect(output.outputs).toHaveLength(1);
    expect(output.outputs[0]).toMatchObject({ mime, suggestedName: 'quarterly report.' + (mime === DOCX_MIME ? 'docx' : 'xlsx'), role: 'OUTPUT' });
    expect(output.warnings).toEqual([expect.objectContaining({ code: 'FIDELITY_MAY_DIFFER' })]);
    expect(output.metrics).toMatchObject({ sourcePageCount: 2, sourceRuledTableCount: 2, ...(mime === XLSX_MIME ? { sourceSheetCount: 2 } : {}) });
    expect(outputPath).toBe(join(item.workDir, mime === DOCX_MIME ? 'converted.docx' : 'converted.xlsx'));
    expect((await stat(outputPath as string)).size).toBeGreaterThan(0);
    const calls = executor.mock.calls;
    expect(calls.slice(0, 2).map(([command, args]) => [command, args?.[0]])).toEqual([['qpdf', '--check'], ['qpdf', '--show-npages']]);
    const conversion = calls.find(([command, args]) => command === 'docx-from-pdf' || (mime === XLSX_MIME && command === 'python3' && args?.length === 4));
    expect(conversion?.[2]).toMatchObject({ timeoutMs: 600_000, maxStdoutBytes: 64 * 1024, maxStderrBytes: 64 * 1024, cwd: item.workDir });
    expect(conversion?.[2]?.signal).toBeDefined();
    const pythonCalls = calls.filter(([command, args]) => command === 'python3' && args?.[0] === '-c');
    expect(pythonCalls.every(([, args]) => args?.[2] === item.inputPath)).toBe(true);
    expect(pythonCalls.every(([, args]) => args?.some((arg) => arg.includes('flavor="lattice"') && arg.includes('parallel=False')))).toBe(true);
    if (mime === DOCX_MIME) expect(calls.some(([command, args]) => command === 'docx-from-pdf' && args?.[0] === 'convert' && args[1] === item.inputPath && args[2] === outputPath)).toBe(true);
  });

  it('checks QPDF integrity before page counting or conversion and maps protected PDFs safely', async () => {
    const item = await fixture();
    const executor = vi.fn(async (): Promise<SafeExecResult> => result('', 'encrypted file', 2));
    await expect(createPdfToDocxAdapter(executor).run(context(item.workDir, item.inputPath))).rejects.toMatchObject({ code: ErrorCode.PASSWORD_PROTECTED });
    expect(executor).toHaveBeenCalledTimes(1);
  });

  it('rejects page counts beyond min(configured limit, 50) before conversion', async () => {
    const item = await fixture();
    const executor = vi.fn(async (_command: string, args: readonly string[] = []): Promise<SafeExecResult> => {
      if (args[0] === '--check') return result();
      if (args[0] === '--show-npages') return result('51\n');
      throw new Error('conversion must not run');
    });
    await expect(createPdfToXlsxAdapter(executor).run(context(item.workDir, item.inputPath))).rejects.toMatchObject({ code: ErrorCode.RESOURCE_LIMIT });
    expect(executor).toHaveBeenCalledTimes(2);
  });

  it('uses the configured Office runtime budget for conversion subprocesses', async () => {
    const item = await fixture();
    const configuredTimeoutMs = 37_000;
    const executor = vi.fn(async (command: string, args: readonly string[] = [], _options?: SafeExecOptions): Promise<SafeExecResult> => {
      if (command === 'qpdf' && args[0] === '--check') return result();
      if (command === 'qpdf' && args[0] === '--show-npages') return result('1\n');
      if (command === 'python3' && args[0] === '-c') return result('{"ruledTableCount":1}');
      if (command === 'docx-from-pdf') {
        await writeFile(args[2] as string, 'office-output');
        return result();
      }
      throw new Error(`unexpected command: ${command}`);
    });
    const adapterContext = context(item.workDir, item.inputPath);
    adapterContext.limits.maxPdfToOfficeRuntimeMs = configuredTimeoutMs;

    await createPdfToDocxAdapter(executor).run(adapterContext);
    const conversion = executor.mock.calls.find(([command]) => command === 'docx-from-pdf');
    expect(conversion?.[2]?.timeoutMs).toBe(configuredTimeoutMs);
  });

  it('preserves executor cancellation and timeout errors', async () => {
    const item = await fixture();
    for (const code of [ErrorCode.CANCELLED, ErrorCode.ENGINE_TIMEOUT]) {
      const executor = vi.fn(async () => { throw new AppError(code, 'stopped'); });
      await expect(createPdfToDocxAdapter(executor).run(context(item.workDir, item.inputPath))).rejects.toMatchObject({ code });
    }
  });

  it('rejects malformed table-count output and a missing engine output', async () => {
    const item = await fixture();
    const badCount = vi.fn(async (_command: string, args: readonly string[] = []): Promise<SafeExecResult> => {
      if (args[0] === '--check') return result();
      if (args[0] === '--show-npages') return result('1\n');
      return result('{}');
    });
    await expect(createPdfToDocxAdapter(badCount).run(context(item.workDir, item.inputPath))).rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });

    const missingOutput = vi.fn(async (_command: string, args: readonly string[] = []): Promise<SafeExecResult> => {
      if (args[0] === '--check') return result();
      if (args[0] === '--show-npages') return result('1\n');
      return result('{"ruledTableCount":0}');
    });
    await expect(createPdfToDocxAdapter(missingOutput).run(context(item.workDir, item.inputPath))).rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });
  });
});
