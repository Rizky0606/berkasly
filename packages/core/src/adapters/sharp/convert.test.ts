import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import sharp from 'sharp';
import { AppError, createLogger, ErrorCode, type AdapterContext } from '../../index.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSharpImageConvertAdapter, probeSharpAvifCodec, type ImageConvertExecutor } from './convert.js';
import type { ImageConvertOptions } from '../../contracts/operations/image-convert.js';

const roots: string[] = [];
const PNG_MIME = 'image/png';
const JPEG_MIME = 'image/jpeg';

function context(
  workDir: string,
  inputPath: string,
  mime: string,
  options: ImageConvertOptions,
  signal = new AbortController().signal,
  maxImagePixels = 1_000_000,
  originalName = 'gambar.asli.png'
): AdapterContext<ImageConvertOptions> {
  return {
    jobId: '11111111-1111-4111-8111-111111111111',
    workDir,
    inputs: [{
      id: '22222222-2222-4222-8222-222222222222',
      path: inputPath,
      mime,
      sizeBytes: 100,
      originalName
    }],
    options,
    signal,
    limits: {
      maxUploadBytes: 10_000_000,
      maxBatchFiles: 1,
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

async function fixture(): Promise<{ root: string; workDir: string; inputPath: string }> {
  const root = await mkdtemp(join(tmpdir(), 'berkasly-sharp-'));
  roots.push(root);
  const workDir = join(root, 'work');
  await mkdir(workDir);
  const inputPath = join(root, 'input.png');
  await sharp({
    create: { width: 2, height: 2, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 0.5 } }
  }).png().toFile(inputPath);
  return { root, workDir, inputPath };
}

afterEach(async () => {
  while (roots.length > 0) {
    const root = roots.pop();
    if (root !== undefined) {
      await rm(root, { recursive: true, force: true }).catch(() => undefined);
    }
  }
});

describe('sharp image conversion adapter', () => {
  it('converts PNG to JPEG, writes in workDir, and warns on alpha flattening', async () => {
    const input = await fixture();
    const result = await createSharpImageConvertAdapter().run(context(input.workDir, input.inputPath, PNG_MIME, { format: 'jpeg' }));
    const output = result.outputs[0];
    expect(output).toBeDefined();
    if (output === undefined) throw new Error('adapter did not produce output');
    expect(output).toMatchObject({ mime: JPEG_MIME, suggestedName: 'gambar.asli.jpg', role: 'OUTPUT' });
    expect(output.path.startsWith(input.workDir)).toBe(true);
    expect(result.warnings).toEqual([expect.objectContaining({ code: 'TRANSPARENCY_FLATTENED' })]);
    expect((await sharp(output.path).metadata()).format).toBe('jpeg');
    const pixels = await sharp(output.path).raw().toBuffer({ resolveWithObject: true });
    expect(pixels.info.channels).toBe(3);
    expect(pixels.data[0]).toBeGreaterThan(240);
    expect(pixels.data[1]).toBeGreaterThan(100);
    expect(pixels.data[1]).toBeLessThan(160);
    expect(pixels.data[2]).toBeGreaterThan(100);
    expect(pixels.data[2]).toBeLessThan(160);
    expect((await readFile(output.path)).byteLength).toBeGreaterThan(0);
  });

  it.each([
    ['image-exif-orientation-6.jpg', 'image/jpeg', 'png', 'image/png'],
    ['image-transparent.png', 'image/png', 'webp', 'image/webp'],
    ['image-sample.webp', 'image/webp', 'jpeg', 'image/jpeg']
  ] as const)('converts %s to %s and preserves positive dimensions', async (fixtureName, inputMime, format, outputMime) => {
    const root = await mkdtemp(join(tmpdir(), 'berkasly-sharp-case-'));
    roots.push(root);
    const workDir = join(root, 'work');
    await mkdir(workDir);
    const inputPath = join(root, fixtureName);
    await writeFile(inputPath, await readFile(new URL(`../../../../../tests/fixtures/${fixtureName}`, import.meta.url)));
    const result = await createSharpImageConvertAdapter().run(context(workDir, inputPath, inputMime, { format }));
    const output = result.outputs[0];
    expect(output?.mime).toBe(outputMime);
    if (output === undefined) throw new Error('adapter did not produce output');
    const metadata = await sharp(output.path).metadata();
    expect(metadata.format).toBe(format);
    expect(metadata.width).toBeGreaterThan(0);
    expect(metadata.height).toBeGreaterThan(0);
    if (fixtureName === 'image-exif-orientation-6.jpg') {
      expect(metadata.width).toBe(2);
      expect(metadata.height).toBe(3);
    }
  });

  it('probes AVIF by encoding a branded file and decoding its pixels', async () => {
    expect(await probeSharpAvifCodec()).toBe(true);
  });

  it('keeps AVIF conversion disabled by default and round-trips only when enabled', async () => {
    const input = await fixture();
    const bytes = await sharp(input.inputPath).avif().toBuffer();
    const avifInput = join(input.root, 'input.avif');
    await writeFile(avifInput, bytes);
    const disabled = createSharpImageConvertAdapter();
    expect(disabled.canHandle([{ mime: 'image/avif', sizeBytes: bytes.byteLength }])).toBe(false);
    await expect(disabled.run(context(input.workDir, avifInput, 'image/avif', { format: 'webp' })))
      .rejects.toMatchObject({ code: ErrorCode.TYPE_MISMATCH });
    await expect(disabled.run(context(input.workDir, input.inputPath, PNG_MIME, { format: 'avif' })))
      .rejects.toMatchObject({ code: ErrorCode.UNSUPPORTED_FORMAT });
    const adapter = createSharpImageConvertAdapter(undefined, { avifEnabled: true });
    expect(adapter.canHandle([{ mime: 'image/avif', sizeBytes: bytes.byteLength }])).toBe(true);
    const result = await adapter.run(context(input.workDir, avifInput, 'image/avif', { format: 'avif' }, undefined, 1_000_000, 'input.avif'));
    expect(result.outputs[0]).toMatchObject({ mime: 'image/avif', suggestedName: 'input.avif' });
    expect((await sharp(result.outputs[0]?.path ?? '').metadata()).width).toBe(2);
  });

  it('maps corrupt image input to CORRUPT_FILE', async () => {
    const input = await fixture();
    await writeFile(input.inputPath, Buffer.from('not-an-image', 'ascii'));
    await expect(createSharpImageConvertAdapter().run(context(input.workDir, input.inputPath, PNG_MIME, { format: 'webp' })))
      .rejects.toMatchObject({ code: ErrorCode.CORRUPT_FILE });
  });

  it('rejects a real animated GIF before decoding any frame', async () => {
    const root = await mkdtemp(join(tmpdir(), 'berkasly-gif-'));
    roots.push(root);
    const workDir = join(root, 'work');
    await mkdir(workDir);
    const inputPath = join(root, 'animasi.gif');
    await writeFile(inputPath, await readFile(new URL('../../../../../tests/fixtures/image-animated.gif', import.meta.url)));
    await expect(createSharpImageConvertAdapter().run(context(workDir, inputPath, 'image/gif', { format: 'webp' })))
      .rejects.toMatchObject({ code: ErrorCode.UNSUPPORTED_FORMAT });
    expect((await readFile(inputPath)).subarray(0, 6).toString('ascii')).toBe('GIF89a');
  });

  it('rejects GIF and images over the pixel limit with safe codes', async () => {
    const input = await fixture();
    const adapter = createSharpImageConvertAdapter();
    await expect(adapter.run(context(input.workDir, input.inputPath, 'image/gif', { format: 'webp' })))
      .rejects.toMatchObject({ code: ErrorCode.UNSUPPORTED_FORMAT });
    await expect(adapter.run(context(input.workDir, input.inputPath, PNG_MIME, { format: 'webp' }, undefined, 1)))
      .rejects.toMatchObject({ code: ErrorCode.RESOURCE_LIMIT });
  });

  it('honors cancellation before processing', async () => {
    const input = await fixture();
    const controller = new AbortController();
    controller.abort();
    await expect(createSharpImageConvertAdapter().run(context(input.workDir, input.inputPath, PNG_MIME, { format: 'webp' }, controller.signal)))
      .rejects.toMatchObject({ code: ErrorCode.CANCELLED });
  });

  it.each([
    ['jpeg', JPEG_MIME, 'jpg'],
    ['webp', 'image/webp', 'webp']
  ] as const)('converts HEIC to %s with exact heif-convert argv and upright dimensions', async (format, outputMime, extension) => {
    const root = await mkdtemp(join(tmpdir(), 'berkasly-heic-'));
    roots.push(root);
    const workDir = join(root, 'work');
    await mkdir(workDir);
    const inputPath = join(root, 'foto.heic');
    await writeFile(inputPath, await readFile(new URL('../../../../../tests/fixtures/image-heic-orientation-6.heic', import.meta.url)));
    const originalBytes = await readFile(inputPath);
    const calls: { command: string; args: readonly string[] }[] = [];
    const executor: ImageConvertExecutor = async (command, args) => {
      calls.push({ command, args });
      await sharp({ create: { width: 800, height: 1200, channels: 3, background: { r: 90, g: 120, b: 160 } } })
        .jpeg().withMetadata({ orientation: 6 }).toFile(args[1] as string);
      return { stdout: '', stderr: '', exitCode: 0, signal: null };
    };
    const result = await createSharpImageConvertAdapter(executor).run(
      context(workDir, inputPath, 'image/heif', { format }, undefined, 2_000_000, 'foto.heic')
    );
    const output = result.outputs[0];
    expect(calls).toHaveLength(1);
    expect(calls[0]?.command).toBe('heif-convert');
    expect(calls[0]?.args).toEqual([inputPath, join(workDir, '11111111-1111-4111-8111-111111111111-22222222-2222-4222-8222-222222222222-heif.jpg')]);
    expect(output).toMatchObject({ mime: outputMime, suggestedName: `foto.${extension}` });
    if (output === undefined) throw new Error('adapter did not produce output');
    const metadata = await sharp(output.path).metadata();
    expect(metadata.format).toBe(format);
    expect(metadata.width).toBe(800);
    expect(metadata.height).toBe(1200);
    expect(await readFile(inputPath)).toEqual(originalBytes);
  });

  it('rejects HEIC to PNG without invoking heif-convert', async () => {
    const input = await fixture();
    const executor = vi.fn<ImageConvertExecutor>();
    await expect(createSharpImageConvertAdapter(executor).run(context(input.workDir, input.inputPath, 'image/heif', { format: 'png' })))
      .rejects.toMatchObject({ code: ErrorCode.UNSUPPORTED_FORMAT });
    expect(executor).not.toHaveBeenCalled();
  });

  it.each([
    [ErrorCode.ENGINE_UNAVAILABLE, 'missing engine'],
    [ErrorCode.ENGINE_FAILED, 'failed engine'],
    [ErrorCode.CANCELLED, 'cancelled engine'],
    [ErrorCode.ENGINE_TIMEOUT, 'timed out engine']
  ] as const)('maps %s from heif-convert and cleans temporary files', async (code, label) => {
    const root = await mkdtemp(join(tmpdir(), 'berkasly-heic-error-'));
    roots.push(root);
    const workDir = join(root, 'work');
    await mkdir(workDir);
    const inputPath = join(root, 'foto.heic');
    await writeFile(inputPath, await readFile(new URL('../../../../../tests/fixtures/image-heic-orientation-6.heic', import.meta.url)));
    const executor: ImageConvertExecutor = async () => {
      throw new AppError(code, label);
    };
    await expect(createSharpImageConvertAdapter(executor).run(context(workDir, inputPath, 'image/heif', { format: 'jpeg' }, undefined, 2_000_000, 'foto.heic')))
      .rejects.toMatchObject({ code });
    await expect(readdir(workDir)).resolves.toEqual([]);
  });

  it('cleans corrupt heif-convert output', async () => {
    const root = await mkdtemp(join(tmpdir(), 'berkasly-heic-corrupt-'));
    roots.push(root);
    const workDir = join(root, 'work');
    await mkdir(workDir);
    const inputPath = join(root, 'foto.heic');
    await writeFile(inputPath, await readFile(new URL('../../../../../tests/fixtures/image-heic-orientation-6.heic', import.meta.url)));
    const executor: ImageConvertExecutor = async (_command, args) => {
      await writeFile(args[1] as string, Buffer.from('not-jpeg', 'ascii'));
      return { stdout: '', stderr: '', exitCode: 0, signal: null };
    };
    await expect(createSharpImageConvertAdapter(executor).run(context(workDir, inputPath, 'image/heif', { format: 'jpeg' }, undefined, 2_000_000, 'foto.heic')))
      .rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });
    await expect(readdir(workDir)).resolves.toEqual([]);
  });
});
