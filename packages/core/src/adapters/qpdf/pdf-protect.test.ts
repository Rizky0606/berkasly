import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogger, ErrorCode } from '../../index.js';
import type { SafeExecResult } from '../../exec/safe-exec.js';
import type { AdapterContext } from '../types.js';
import type { PdfCompressExecutor } from '../ghostscript/pdf-compress.js';
import { createQpdfPdfProtectAdapter, createQpdfPdfUnlockAdapter } from './pdf-protect.js';

const roots: string[] = [];
const PDF_MIME = 'application/pdf';
const PDF = Buffer.from('%PDF-1.7\nfixture\n');
const PASSWORD = '-sensitive user password';

function result(stdout = '', stderr = '', exitCode = 0): SafeExecResult {
  return { stdout, stderr, exitCode, signal: null };
}

async function fixture(operation: 'pdf.protect' | 'pdf.unlock') {
  const root = await mkdtemp(join(tmpdir(), 'berkasly-pdf-protect-'));
  roots.push(root);
  const workDir = join(root, 'work');
  await mkdir(workDir);
  const inputPath = join(root, 'Laporan.pdf');
  await writeFile(inputPath, PDF);
  const context = {
    jobId: '11111111-1111-4111-8111-111111111111',
    workDir,
    inputs: [{ id: 'id-1', path: inputPath, mime: PDF_MIME, sizeBytes: PDF.byteLength, originalName: 'Laporan.pdf' }],
    options: operation === 'pdf.protect'
      ? { allowPrinting: false, allowModifications: false, allowCopying: false }
      : {},
    secret: PASSWORD,
    signal: new AbortController().signal,
    limits: { maxUploadBytes: 10_000_000, maxBatchFiles: 10, maxPdfPages: 10, maxImagePixels: 1_000_000, zipMaxEntries: 10, zipMaxRatio: 10, zipMaxTotalBytes: 1_000_000 },
    logger: createLogger({ LOG_LEVEL: 'silent' }),
    progress: vi.fn(async () => undefined)
  } as unknown as AdapterContext<Record<string, unknown>>;
  return { root, workDir, inputPath, context };
}

afterEach(async () => {
  while (roots.length > 0) {
    const root = roots.pop();
    if (root !== undefined) await rm(root, { recursive: true, force: true });
  }
});

describe('QPDF PDF protect and unlock adapters', () => {
  it('protects with AES-256 and accepts passwords beginning with a dash', async () => {
    const input = await fixture('pdf.protect');
    let argumentFile: string | undefined;
    let argumentContents = '';
    let argumentMode = 0;
    let outputPath: string | undefined;
    const executor = vi.fn<PdfCompressExecutor>(async (_command, args = []) => {
      const jsonOption = args.find((value) => value.startsWith('--job-json-file='));
      if (jsonOption !== undefined) {
        argumentFile = jsonOption.slice('--job-json-file='.length);
        argumentContents = await readFile(argumentFile, 'utf8');
        argumentMode = (await stat(argumentFile)).mode & 0o777;
        const config = JSON.parse(argumentContents) as { outputFile: string };
        outputPath = config.outputFile;
        await writeFile(outputPath, PDF);
      }
      return result(args.includes('--show-npages') ? '1\n' : '');
    });

    const resultValue = await createQpdfPdfProtectAdapter(executor).run(input.context as never);

    expect(resultValue.outputs).toMatchObject([{ mime: PDF_MIME, role: 'OUTPUT', suggestedName: 'Laporan-protected.pdf' }]);
    expect(outputPath).toBe(resultValue.outputs[0]?.path);
    expect(executor.mock.calls.flatMap(([, args]) => args ?? []).join(' ')).not.toContain(PASSWORD);
    expect(argumentFile).toBeDefined();
    if (process.platform !== 'win32') expect(argumentMode).toBe(0o600);
    expect(JSON.parse(argumentContents)).toMatchObject({
      encrypt: {
        userPassword: PASSWORD,
        ownerPassword: expect.any(String),
        '256bit': { print: 'none', modify: 'none', extract: 'n' }
      }
    });
    await expect(stat(argumentFile!)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(outputPath!)).resolves.toMatchObject({ size: PDF.byteLength });
  });

  it('unlocks with the supplied password file without placing the password in argv', async () => {
    const input = await fixture('pdf.unlock');
    const calls: string[][] = [];
    const executor = vi.fn<PdfCompressExecutor>(async (_command, args = []) => {
      calls.push([...args]);
      if (args.includes('--decrypt')) {
        const outputPath = args.at(-1);
        if (outputPath !== undefined) await writeFile(outputPath, PDF);
      }
      return result(args.includes('--show-npages') ? '1\n' : '');
    });

    const resultValue = await createQpdfPdfUnlockAdapter(executor).run(input.context as never);

    expect(resultValue.outputs).toMatchObject([{ mime: PDF_MIME, role: 'OUTPUT', suggestedName: 'Laporan-unlocked.pdf' }]);
    const flattened = calls.flat().join(' ');
    expect(flattened).not.toContain(PASSWORD);
    expect(flattened).toContain('--password-file=');
    expect(flattened).toContain('--decrypt');
  });

  it('maps QPDF authentication failure to INVALID_PASSWORD', async () => {
    const input = await fixture('pdf.unlock');
    const executor = vi.fn<PdfCompressExecutor>(async () => result('', 'invalid password', 2));

    await expect(createQpdfPdfUnlockAdapter(executor).run(input.context as never))
      .rejects.toMatchObject({ code: ErrorCode.INVALID_PASSWORD });
  });

  it('does not mistake malformed encryption diagnostics for password failures', async () => {
    const input = await fixture('pdf.unlock');
    const executor = vi.fn<PdfCompressExecutor>(async () => result('', 'invalid encryption dictionary', 2));

    await expect(createQpdfPdfUnlockAdapter(executor).run(input.context as never))
      .rejects.toMatchObject({ code: ErrorCode.CORRUPT_FILE });
  });
});
