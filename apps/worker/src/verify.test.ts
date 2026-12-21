import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AppError, ErrorCode } from '@berkasly/core';
import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { verifyOutput, type PdfExecutor } from './verify.js';
import { createPdfThumbnail, verifyPdf } from './verify/pdf.js';
import { createImageThumbnail } from './verify/image.js';

const PDF = Buffer.from('%PDF-1.7\nfixture\n', 'ascii');
const roots: string[] = [];

async function fixture(): Promise<{ root: string; workDir: string; path: string }> {
  const root = await mkdtemp(join(tmpdir(), 'berkasly-verify-'));
  roots.push(root);
  const workDir = join(root, 'work');
  const { mkdir } = await import('node:fs/promises');
  await mkdir(workDir);
  const path = join(workDir, 'output.pdf');
  await writeFile(path, PDF);
  return { root, workDir, path };
}

afterEach(async () => {
  while (roots.length > 0) {
    const root = roots.pop();
    if (root !== undefined) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

const pdf = (path: string) => ({ path, mime: 'application/pdf', suggestedName: 'output.pdf', role: 'OUTPUT' as const });

const image = (path: string, mime: string) => ({ path, mime, suggestedName: 'output', role: 'OUTPUT' as const });

async function imageFixture(): Promise<{ root: string; workDir: string; path: string }> {
  const root = await mkdtemp(join(tmpdir(), 'berkasly-image-verify-'));
  roots.push(root);
  const workDir = join(root, 'work');
  const { mkdir } = await import('node:fs/promises');
  await mkdir(workDir);
  const path = join(workDir, 'output.png');
  await sharp({ create: { width: 4, height: 3, channels: 4, background: { r: 20, g: 80, b: 160, alpha: 1 } } }).png().toFile(path);
  return { root, workDir, path };
}

describe('PDF verifier and thumbnail', () => {
  it('verifies image metadata, dimensions, and format through Sharp', async () => {
    const item = await imageFixture();
    const verified = await verifyOutput(image(item.path, 'image/png'), item.workDir);
    expect(verified).toMatchObject({ mime: 'image/png', width: 4, height: 3 });
  });

  it('rejects an image with a mismatched expected format or corrupt bytes', async () => {
    const item = await imageFixture();
    await expect(verifyOutput(image(item.path, 'image/jpeg'), item.workDir))
      .rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });
    await writeFile(item.path, Buffer.from('not an image', 'ascii'));
    await expect(verifyOutput(image(item.path, 'image/png'), item.workDir))
      .rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });
  });

  it('preserves cancellation during image verification', async () => {
    const item = await imageFixture();
    const controller = new AbortController();
    controller.abort();
    await expect(verifyOutput(image(item.path, 'image/png'), item.workDir, { signal: controller.signal }))
      .rejects.toMatchObject({ code: ErrorCode.CANCELLED });
  });

  it('rejects an empty PDF before invoking qpdf', async () => {
    const item = await fixture();
    await writeFile(item.path, Buffer.alloc(0));
    const executor = vi.fn<PdfExecutor>();
    await expect(verifyPdf(item.path, executor)).rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });
    expect(executor).not.toHaveBeenCalled();
  });

  it('renders only page one at 60 DPI as a PNG preview', async () => {
    const item = await fixture();
    const executor = vi.fn<PdfExecutor>(async (_command, args) => {
      const prefix = args?.at(-1);
      if (prefix === undefined) throw new Error('missing prefix');
      await writeFile(`${prefix}.png`, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]));
      return { stdout: '', stderr: '', exitCode: 0, signal: null };
    });

    const preview = await createPdfThumbnail(item.path, item.workDir, 'laporan.pdf', executor);
    expect(preview).toMatchObject({ mime: 'image/png', role: 'PREVIEW', suggestedName: 'laporan-preview.png' });
    expect(executor).toHaveBeenCalledWith(
      'pdftoppm',
      ['-r', '60', '-f', '1', '-l', '1', '-singlefile', '-png', item.path, expect.stringContaining('output-preview')],
      expect.objectContaining({ timeoutMs: 30_000 })
    );
  });

  it('maps a failed thumbnail renderer to OUTPUT_INVALID', async () => {
    const item = await fixture();
    const executor = vi.fn<PdfExecutor>(async () => ({ stdout: '', stderr: 'renderer failed', exitCode: 1, signal: null }));
    await expect(createPdfThumbnail(item.path, item.workDir, 'laporan.pdf', executor))
      .rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });
  });

  it('runs qpdf check and requires a positive page count', async () => {
    const item = await fixture();
    const executor = vi.fn<PdfExecutor>(async (_command, args) => ({
      stdout: args?.[0] === '--show-npages' ? '1\n' : '',
      stderr: '',
      exitCode: 0,
      signal: null
    }));

    const verified = await verifyOutput(pdf(item.path), item.workDir, { pdfExecutor: executor });
    expect(verified.sizeBytes).toBe(PDF.byteLength);
    expect(verified.pageCount).toBe(1);
    expect(executor).toHaveBeenNthCalledWith(1, 'qpdf', ['--check', item.path], expect.any(Object));
    expect(executor).toHaveBeenNthCalledWith(2, 'qpdf', ['--show-npages', item.path], expect.any(Object));
  });

  it('rejects a non-positive or malformed page count', async () => {
    const item = await fixture();
    const executor = vi.fn<PdfExecutor>(async () => ({ stdout: '0\n', stderr: '', exitCode: 0, signal: null }));
    await expect(verifyPdf(item.path, executor)).rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });

    const malformed = vi.fn<PdfExecutor>(async () => ({ stdout: '1 page\n', stderr: '', exitCode: 0, signal: null }));
    await expect(verifyPdf(item.path, malformed)).rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });
  });

  it('rejects output above the configured page limit', async () => {
    const item = await fixture();
    const executor = vi.fn<PdfExecutor>(async (_command, args) => ({
      stdout: args?.[0] === '--show-npages' ? '3\n' : '',
      stderr: '',
      exitCode: 0,
      signal: null
    }));
    await expect(verifyPdf(item.path, executor, undefined, 2)).rejects.toMatchObject({ code: ErrorCode.TOO_MANY_PAGES });
  });

  it('maps qpdf validation failure to OUTPUT_INVALID', async () => {
    const item = await fixture();
    const executor: PdfExecutor = vi.fn(async () => ({ stdout: '', stderr: 'invalid', exitCode: 2, signal: null }));
    await expect(verifyOutput(pdf(item.path), item.workDir, { pdfExecutor: executor }))
      .rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });
  });

  it('preserves qpdf unavailability', async () => {
    const item = await fixture();
    const executor: PdfExecutor = vi.fn(async () => {
      throw new AppError(ErrorCode.ENGINE_UNAVAILABLE, 'qpdf tidak tersedia');
    });
    await expect(verifyOutput(pdf(item.path), item.workDir, { pdfExecutor: executor }))
      .rejects.toMatchObject({ code: ErrorCode.ENGINE_UNAVAILABLE });
  });

  it('cleans a partial thumbnail when rendering fails', async () => {
    const item = await fixture();
    const executor = vi.fn<PdfExecutor>(async (_command, args) => {
      const prefix = args?.at(-1);
      if (prefix === undefined) throw new Error('missing prefix');
      await writeFile(`${prefix}.png`, Buffer.from([0x89]));
      return { stdout: '', stderr: '', exitCode: 1, signal: null };
    });
    await expect(createPdfThumbnail(item.path, item.workDir, 'output.pdf', executor))
      .rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });
    await expect(import('node:fs/promises').then(({ stat }) => stat(`${item.workDir}/output-preview.png`)))
      .rejects.toThrow();
  });

  it('creates a bounded WebP image preview and removes partial output on failure', async () => {
    const item = await imageFixture();
    const largePath = `${item.workDir}/large.png`;
    await sharp({ create: { width: 2400, height: 1200, channels: 3, background: { r: 20, g: 80, b: 160 } } }).png().toFile(largePath);
    const preview = await createImageThumbnail(largePath, item.workDir, 'foto.png', 'thumbnail', undefined, 10_000_000);
    expect(preview).toMatchObject({ mime: 'image/webp', role: 'PREVIEW', suggestedName: 'foto-preview.webp' });
    const previewBytes = await import('node:fs/promises').then(({ readFile }) => readFile(preview.path));
    const previewMetadata = await sharp(previewBytes).metadata();
    expect(previewMetadata).toMatchObject({ format: 'webp', width: 1600, height: 800 });

    await expect(createImageThumbnail(`${item.workDir}/missing.png`, item.workDir, 'foto.png', 'broken'))
      .rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });
    await expect(import('node:fs/promises').then(({ stat }) => stat(`${item.workDir}/broken-image-preview.webp`)))
      .rejects.toThrow();
  });
});
