import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '../../errors.js';
import type { SafeExecOptions, SafeExecResult } from '../../exec/safe-exec.js';
import type { AdapterContext } from '../types.js';
import { createPopplerPdfToTextAdapter } from './pdf-to-text.js';

const roots: string[] = [];
const result = (stdout = '', exitCode = 0): SafeExecResult => ({ stdout, stderr: '', exitCode, signal: null });

async function fixture(preserveLayout = false): Promise<{ context: AdapterContext<{ preserveLayout: boolean }>; input: string }> {
  const root = await mkdtemp(join(tmpdir(), 'berkasly-pdf-to-text-'));
  roots.push(root);
  const workDir = join(root, 'work');
  await mkdir(workDir);
  const input = join(root, 'source.pdf');
  await writeFile(input, Buffer.from('%PDF-1.7\n'));
  return {
    input,
    context: {
      jobId: 'job', workDir,
      inputs: [{ id: 'f', path: input, mime: 'application/pdf', sizeBytes: 9, originalName: '../Laporan.pdf' }],
      options: { preserveLayout },
      signal: new AbortController().signal,
      limits: { maxUploadBytes: 10_000_000, maxBatchFiles: 10, maxPdfPages: 10, maxImagePixels: 10_000_000, zipMaxEntries: 10, zipMaxRatio: 10, zipMaxTotalBytes: 10_000_000 },
      logger: { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined } as never,
      progress: vi.fn(async () => undefined)
    }
  };
}
function adapter(executor: (command: string, args?: readonly string[], options?: SafeExecOptions) => Promise<SafeExecResult>) {
  return createPopplerPdfToTextAdapter(executor);
}


afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

describe('Poppler PDF-to-TXT adapter', () => {
  it.each([false, true])('extracts text, verifies the result, and safely honors preserveLayout=%s', async (preserveLayout) => {
    const { context, input } = await fixture(preserveLayout);
    const calls: Array<[string, readonly string[]]> = [];
    const executor = vi.fn(async (command: string, args: readonly string[] = [], _options?: SafeExecOptions) => {
      calls.push([command, args]);
      if (command === 'qpdf' && args[0] === '--show-npages') return result('1\n');
      if (command === 'pdftotext') await writeFile(args.at(-1) as string, 'Recognized document text.\n');
      return result();
    });

    const output = await adapter(executor).run(context);
    expect(output.outputs).toHaveLength(1);
    expect(output.outputs[0]).toMatchObject({ mime: 'text/plain; charset=utf-8', suggestedName: 'Laporan.txt', role: 'OUTPUT' });
    expect(await readFile(output.outputs[0]!.path, 'utf8')).toBe('Recognized document text.\n');
    expect(output.warnings).toEqual([]);
    expect(calls.find(([command]) => command === 'pdftotext')?.[1]).toEqual([
      ...(preserveLayout ? ['-layout'] : []), input, join(context.workDir, 'output.txt')
    ]);
  });

  it('suggests OCR for empty or sparse extraction and keeps an empty result verifiable', async () => {
    const { context } = await fixture();
    const executor = vi.fn(async (command: string, args: readonly string[] = []) => {
      if (command === 'qpdf' && args[0] === '--show-npages') return result('2\n');
      if (command === 'pdftotext') await writeFile(args.at(-1) as string, '');
      return result();
    });

    const output = await adapter(executor).run(context);
    expect(output.warnings).toEqual([expect.objectContaining({ code: 'OCR_SUGGESTED' })]);
    expect(await readFile(output.outputs[0]!.path, 'utf8')).toBe('\n');
  });

  it('counts a Unicode letter whose UTF-8 sequence crosses the 64 KiB sample boundary', async () => {
    const { context } = await fixture();
    const content = `${'a'.repeat(64 * 1024 - 1)}𐐀${'b'.repeat(10)}`;
    const executor = vi.fn(async (command: string, args: readonly string[] = []) => {
      if (command === 'qpdf' && args[0] === '--show-npages') return result('1\n');
      if (command === 'pdftotext') await writeFile(args.at(-1) as string, content);
      return result();
    });

    const output = await adapter(executor).run(context);
    expect(output.metrics?.recognizedCharacters).toBe(64 * 1024);
  });
  it('enforces the page limit and deletes an oversized partial output', async () => {
    const limited = await fixture();
    limited.context.limits.maxPdfPages = 1;
    const pageExecutor = vi.fn(async (command: string) => command === 'qpdf' ? result('2\n') : result());
    await expect(adapter(pageExecutor).run(limited.context)).rejects.toMatchObject({ code: ErrorCode.RESOURCE_LIMIT });

    const oversized = await fixture();
    oversized.context.limits.maxUploadBytes = 9;
    const outputExecutor = vi.fn(async (command: string, args: readonly string[] = []) => {
      if (command === 'qpdf' && args[0] === '--show-npages') return result('1\n');
      if (command === 'pdftotext') await writeFile(args.at(-1) as string, 'more than four bytes');
      return result();
    });
    await expect(adapter(outputExecutor).run(oversized.context)).rejects.toMatchObject({ code: ErrorCode.FILE_TOO_LARGE });
    expect(outputExecutor).toHaveBeenCalledWith('pdftotext', expect.any(Array), expect.any(Object));
    await expect(stat(join(oversized.context.workDir, 'output.txt'))).rejects.toThrow();
  });
});
