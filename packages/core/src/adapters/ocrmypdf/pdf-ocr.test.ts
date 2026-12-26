import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '../../errors.js';
import type { SafeExecResult } from '../../exec/safe-exec.js';
import type { AdapterContext } from '../types.js';
import type { PdfOcrOptions } from '../../contracts/operations/pdf-ocr.js';
import { createPdfOcrAdapter } from './pdf-ocr.js';

const roots: string[] = [];
const result = (stdout = '', exitCode = 0): SafeExecResult => ({ stdout, stderr: '', exitCode, signal: null });

async function fixture(options: PdfOcrOptions = { language: 'ind+eng' }, pageLimit = 10): Promise<AdapterContext<PdfOcrOptions>> {
  const root = await mkdtemp(join(tmpdir(), 'berkasly-pdf-ocr-'));
  roots.push(root);
  const workDir = join(root, 'work');
  await mkdir(workDir);
  const input = join(root, 'original.pdf');
  await writeFile(input, Buffer.from('%PDF-1.7\nfixture\n'));
  return {
    jobId: 'job',
    workDir,
    inputs: [{ id: 'input', path: input, mime: 'application/pdf', sizeBytes: 17, originalName: '../Quarterly report.pdf' }],
    options,
    signal: new AbortController().signal,
    limits: { maxUploadBytes: 1_000_000, maxBatchFiles: 10, maxPdfPages: pageLimit, maxImagePixels: 10_000_000, zipMaxEntries: 10, zipMaxRatio: 10, zipMaxTotalBytes: 1_000_000 },
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined } as never,
    progress: vi.fn(async () => undefined)
  };
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('OCRmyPDF searchable PDF adapter', () => {
  it.each(['ind', 'eng', 'ind+eng'] as const)('runs OCRmyPDF with the selected %s language and verifies text-bearing output and page count', async (language) => {
    const context = await fixture({ language });
    const calls: Array<[string, readonly string[] | undefined]> = [];
    const executor = vi.fn(async (command: string, args: readonly string[] = []) => {
      calls.push([command, args]);
      if (command === 'pdfinfo') return result('Pages: 3\nEncrypted: no\n');
      if (command === 'qpdf' && args[0] === '--show-npages') return result('3\n');
      if (command === 'ocrmypdf') await writeFile(args.at(-1) as string, Buffer.from('%PDF-1.7\nsearchable\n'));
      if (command === 'pdftotext') return result('This is searchable text across several scanned pages. Pemrosesan dokumen digital can be searched and reviewed.\n');
      return result();
    });

    const output = await createPdfOcrAdapter(executor).run(context);
    const ocrCall = calls.find(([command]) => command === 'ocrmypdf');
    expect(ocrCall?.[1]).toEqual(expect.arrayContaining(['--jobs', '1', '--language', language, '--skip-text', '--skip-big', '50', '--output-type', 'pdf']));
    expect(output.outputs[0]).toMatchObject({ mime: 'application/pdf', suggestedName: 'Quarterly report-searchable.pdf', role: 'OUTPUT' });
    expect(output.warnings).toEqual([]);
    expect(output.metrics).toMatchObject({ pageCount: 3, recognizedCharacters: expect.any(Number) });
  });

  it('rejects page-limit and encrypted input before OCR', async () => {
    const overLimit = await fixture({ language: 'eng' }, 2);
    const overLimitExecutor = vi.fn(async (command: string, args: readonly string[] = []) => {
      if (command === 'pdfinfo') return result('Pages: 3\nEncrypted: no\n');
      if (command === 'qpdf' && args[0] === '--show-npages') return result('3\n');
      return result();
    });
    await expect(createPdfOcrAdapter(overLimitExecutor).run(overLimit)).rejects.toMatchObject({ code: ErrorCode.RESOURCE_LIMIT });
    expect(overLimitExecutor.mock.calls.some(([command]) => command === 'ocrmypdf')).toBe(false);

    const encrypted = await fixture();
    const encryptedExecutor = vi.fn(async (command: string) => command === 'pdfinfo' ? result('Encrypted: yes (print:yes)\n') : result(''));
    await expect(createPdfOcrAdapter(encryptedExecutor).run(encrypted)).rejects.toMatchObject({ code: ErrorCode.PASSWORD_PROTECTED });
    expect(encryptedExecutor.mock.calls.some(([command]) => command === 'ocrmypdf')).toBe(false);

    const fixedCap = await fixture({ language: 'eng' }, 500);
    const fixedCapExecutor = vi.fn(async (command: string, args: readonly string[] = []) => {
      if (command === 'pdfinfo') return result('Pages: 51\nEncrypted: no\n');
      if (command === 'qpdf' && args[0] === '--show-npages') return result('51\n');
      return result();
    });
    await expect(createPdfOcrAdapter(fixedCapExecutor).run(fixedCap)).rejects.toMatchObject({ code: ErrorCode.RESOURCE_LIMIT });
    expect(fixedCapExecutor.mock.calls.some(([command]) => command === 'ocrmypdf')).toBe(false);
  });

  it('warns when sampled output contains little text and rejects an output page-count mismatch', async () => {
    const context = await fixture();
    const sparseExecutor = vi.fn(async (command: string, args: readonly string[] = []) => {
      if (command === 'pdfinfo') return result('Pages: 1\nEncrypted: no\n');
      if (command === 'qpdf' && args[0] === '--show-npages') return result('1\n');
      if (command === 'ocrmypdf') await writeFile(args.at(-1) as string, Buffer.from('%PDF-1.7\nsearchable\n'));
      if (command === 'pdftotext') return result('few words');
      return result();
    });
    const sparse = await createPdfOcrAdapter(sparseExecutor).run(context);
    expect(sparse.warnings).toEqual([expect.objectContaining({ code: 'LOW_OCR_TEXT', message: expect.stringContaining('Tinjau') })]);

    const mismatchContext = await fixture();
    const mismatchExecutor = vi.fn(async (command: string, args: readonly string[] = []) => {
      if (command === 'pdfinfo') return result('Pages: 1\nEncrypted: no\n');
      if (command === 'qpdf' && args[0] === '--show-npages') return result(args.at(-1)?.includes('ocr-searchable.pdf') ? '2\n' : '1\n');
      if (command === 'ocrmypdf') await writeFile(args.at(-1) as string, Buffer.from('%PDF-1.7\nsearchable\n'));
      return result();
    });
    await expect(createPdfOcrAdapter(mismatchExecutor).run(mismatchContext)).rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });
  });

  it('maps failed input validation to safe corruption errors and exercises the schema language allowlist', async () => {
    const context = await fixture();
    const corrupted = vi.fn(async (command: string, args: readonly string[] = []) => {
      if (command === 'pdfinfo') return result('Pages: 1\nEncrypted: no\n');
      if (command === 'qpdf' && args[0] === '--check') return result('', 2);
      return result();
    });
    await expect(createPdfOcrAdapter(corrupted).run(context)).rejects.toMatchObject({ code: ErrorCode.CORRUPT_FILE });
    expect(() => createPdfOcrAdapter().optionsSchema.parse({ language: 'deu' })).toThrow();
    await expect(stat(join(context.workDir, 'ocr-searchable.pdf'))).rejects.toThrow();
  });
});
