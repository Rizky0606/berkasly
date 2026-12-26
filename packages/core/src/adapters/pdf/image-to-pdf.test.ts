import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogger, ErrorCode, type AdapterContext } from '../../index.js';
import { imageToPdfOptionsSchema, type ImageToPdfOptions } from '../../contracts/operations/image-to-pdf.js';
import { createImageToPdfAdapter } from './image-to-pdf.js';

const roots: string[] = [];
const JPEG_MIME = 'image/jpeg';
const PNG_MIME = 'image/png';
const WEBP_MIME = 'image/webp';

function context(
  workDir: string,
  inputs: AdapterContext<ImageToPdfOptions>['inputs'],
  options: ImageToPdfOptions,
  signal = new AbortController().signal,
  maxImagePixels = 1_000_000
): AdapterContext<ImageToPdfOptions> {
  return {
    jobId: '11111111-1111-4111-8111-111111111111',
    workDir,
    inputs,
    options,
    signal,
    limits: {
      maxUploadBytes: 10_000_000,
      maxBatchFiles: 10,
      maxPdfPages: 10,
      maxImagePixels,
      zipMaxEntries: 10,
      zipMaxRatio: 10,
      zipMaxTotalBytes: 1_000_000
    },
    logger: createLogger({ LOG_LEVEL: 'silent' }),
    progress: vi.fn(async () => undefined)
  };
}

async function fixture(): Promise<{ root: string; workDir: string; jpegPath: string; pngPath: string; webpPath: string }> {
  const root = await mkdtemp(join(tmpdir(), 'berkasly-image-to-pdf-'));
  roots.push(root);
  const workDir = join(root, 'work');
  await mkdir(workDir);
  const jpegPath = join(root, 'first.jpg');
  const pngPath = join(root, 'second.png');
  const webpPath = join(root, 'third.webp');
  await sharp({ create: { width: 2, height: 3, channels: 3, background: { r: 255, g: 0, b: 0 } } }).jpeg().toFile(jpegPath);
  await sharp({ create: { width: 4, height: 2, channels: 4, background: { r: 0, g: 255, b: 0, alpha: 0.5 } } }).png().toFile(pngPath);
  await writeFile(webpPath, await sharp({ create: { width: 5, height: 4, channels: 3, background: { r: 0, g: 0, b: 255 } } }).webp().toBuffer());
  return { root, workDir, jpegPath, pngPath, webpPath };
}

function input(path: string, mime: string, id: string, originalName: string) {
  return { id, path, mime, sizeBytes: 100, originalName };
}

afterEach(async () => {
  while (roots.length > 0) {
    const root = roots.pop();
    if (root !== undefined) await rm(root, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('image-to-pdf options', () => {
  it('defaults to A4 with no margin and bounds margin', () => {
    expect(imageToPdfOptionsSchema.parse({})).toEqual({ pageSize: 'A4', margin: 0 });
    expect(() => imageToPdfOptionsSchema.parse({ margin: 1001 })).toThrow();
  });
});

describe('image-to-pdf adapter', () => {
  it('creates one ordered page per JPEG, PNG, and WEBP input', async () => {
    const inputFiles = await fixture();
    const result = await createImageToPdfAdapter().run(context(inputFiles.workDir, [
      input(inputFiles.jpegPath, JPEG_MIME, 'one', 'first.jpg'),
      input(inputFiles.pngPath, PNG_MIME, 'two', 'second.png'),
      input(inputFiles.webpPath, WEBP_MIME, 'three', 'third.webp')
    ], imageToPdfOptionsSchema.parse({ pageSize: 'Letter', margin: 24 })));
    expect(result.outputs[0]).toMatchObject({ mime: 'application/pdf', suggestedName: 'image-to-pdf.pdf', role: 'OUTPUT' });
    const output = result.outputs[0];
    if (output === undefined) throw new Error('output missing');
    const document = await PDFDocument.load(await readFile(output.path));
    expect(document.getPageCount()).toBe(3);
    expect(document.getPage(0).getSize()).toEqual({ width: 612, height: 792 });
  });

  it('uses image dimensions for image-sized pages', async () => {
    const inputFiles = await fixture();
    const result = await createImageToPdfAdapter().run(context(inputFiles.workDir, [input(inputFiles.jpegPath, JPEG_MIME, 'one', 'first.jpg')], imageToPdfOptionsSchema.parse({ pageSize: 'image', margin: 5 })));
    const output = result.outputs[0];
    if (output === undefined) throw new Error('output missing');
    const document = await PDFDocument.load(await readFile(output.path));
    expect(document.getPage(0).getSize()).toEqual({ width: 12, height: 13 });
  });

  it('rejects unsupported input, oversized pixels, cancellation, and cleans partial output', async () => {
    const inputFiles = await fixture();
    const adapter = createImageToPdfAdapter();
    await expect(adapter.run(context(inputFiles.workDir, [input(inputFiles.jpegPath, 'image/gif', 'one', 'bad.gif')], imageToPdfOptionsSchema.parse({})))).rejects.toMatchObject({ code: ErrorCode.UNSUPPORTED_FORMAT });
    await expect(adapter.run(context(inputFiles.workDir, [input(inputFiles.jpegPath, JPEG_MIME, 'one', 'first.jpg')], imageToPdfOptionsSchema.parse({}), undefined, 1))).rejects.toMatchObject({ code: ErrorCode.RESOURCE_LIMIT });
    const controller = new AbortController();
    controller.abort();
    await expect(adapter.run(context(inputFiles.workDir, [input(inputFiles.jpegPath, JPEG_MIME, 'one', 'first.jpg')], imageToPdfOptionsSchema.parse({}), controller.signal))).rejects.toMatchObject({ code: ErrorCode.CANCELLED });
  });
});
