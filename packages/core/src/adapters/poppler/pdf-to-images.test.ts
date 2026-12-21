import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '../../errors.js';
import type { SafeExecResult } from '../../exec/safe-exec.js';
import type { AdapterContext } from '../types.js';
import type { PdfCompressExecutor } from '../ghostscript/pdf-compress.js';
import { createPopplerPdfToImagesAdapter, pdfToImagesOptionsSchema, type PdfToImagesOptions } from './pdf-to-images.js';

const roots: string[] = [];
const result = (stdout = '', exitCode = 0): SafeExecResult => ({ stdout, stderr: '', exitCode, signal: null });

async function fixture(options: { format: PdfToImagesOptions['format']; dpi?: number; ranges?: string } = { format: 'png' }): Promise<{ context: AdapterContext<PdfToImagesOptions>; input: string }> {
  const root = await mkdtemp(join(tmpdir(), 'berkasly-to-images-')); roots.push(root);
  const workDir = join(root, 'work'); await mkdir(workDir);
  const input = join(root, 'unsafe-name.pdf'); await writeFile(input, Buffer.from('%PDF-1.7\n'));
  return {
    input,
    context: {
      jobId: 'job', workDir,
      inputs: [{ id: 'f', path: input, mime: 'application/pdf', sizeBytes: 8, originalName: '../My report.pdf' }],
      options: pdfToImagesOptionsSchema.parse(options),
      signal: new AbortController().signal,
      limits: { maxUploadBytes: 10_000_000, maxBatchFiles: 10, maxPdfPages: 10, maxImagePixels: 10_000_000, zipMaxEntries: 10, zipMaxRatio: 10, zipMaxTotalBytes: 10_000_000 },
      logger: { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined } as never,
      progress: vi.fn(async () => undefined)
    }
  };
}

afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

describe('Poppler PDF to images adapter', () => {
  it('schema defaults dpi and rejects invalid format/dpi', () => {
    expect(pdfToImagesOptionsSchema.parse({ format: 'png' }).dpi).toBe(150);
    expect(() => pdfToImagesOptionsSchema.parse({ format: 'gif' })).toThrow();
    expect(() => pdfToImagesOptionsSchema.parse({ format: 'png', dpi: 71 })).toThrow();
  });

  it('validates PDF, uses argv safely, verifies images, and returns ZIP', async () => {
    const { context, input } = await fixture({ format: 'png', dpi: 72, ranges: '2,1' });
    const calls: Array<[string, readonly string[]]> = [];
    const executor: PdfCompressExecutor = vi.fn(async (command, args = []) => {
      calls.push([command, args]);
      if (command === 'qpdf' && args[0] === '--show-npages') return result('2\n');
      if (command === 'pdftoppm') {
        const prefix = args.at(-1) as string; const page = Number(args[args.indexOf('-f') + 1]);
        await writeFile(`${prefix}-${page}.png`, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1]));
      }
      return result();
    });
    const output = await createPopplerPdfToImagesAdapter(executor).run(context);
    expect(output.outputs[0]).toMatchObject({ mime: 'application/zip', suggestedName: 'My report-images.zip' });
    expect(output.outputs).toHaveLength(3);
    expect(output.outputs[1]).toMatchObject({ role: 'PREVIEW', mime: 'image/png' });
    expect(calls.find(([command]) => command === 'pdftoppm')?.[1]).toEqual(['-r', '72', '-png', '-f', '1', '-l', '1', input, expect.stringContaining('.render-000001')]);
    expect((await readFile(output.outputs[0]!.path)).subarray(0, 2).toString()).toBe('PK');
  });

  it('rejects invalid ranges and page/pixel limits before rendering', async () => {
    const invalid = await fixture({ format: 'jpeg', ranges: '1-3' });
    const executor: PdfCompressExecutor = vi.fn(async (command) => command === 'qpdf' ? result('2\n') : result());
    await expect(createPopplerPdfToImagesAdapter(executor).run(invalid.context)).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
    const limited = await fixture({ format: 'png', dpi: 300 }); limited.context.limits.maxPdfPages = 1;
    await expect(createPopplerPdfToImagesAdapter(executor).run(limited.context)).rejects.toMatchObject({ code: ErrorCode.TOO_MANY_PAGES });
  });

  it('removes partial output and rejects bad image signatures', async () => {
    const { context } = await fixture();
    const executor: PdfCompressExecutor = vi.fn(async (command, args = []) => {
      if (command === 'qpdf' && args[0] === '--show-npages') return result('1\n');
      if (command === 'pdftoppm') { const prefix = args.at(-1) as string; await writeFile(`${prefix}-1.png`, Buffer.from('not png')); }
      return result();
    });
    await expect(createPopplerPdfToImagesAdapter(executor).run(context)).rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });
    await expect(stat(join(context.workDir, 'My report-images.zip'))).rejects.toThrow();
  });
});
