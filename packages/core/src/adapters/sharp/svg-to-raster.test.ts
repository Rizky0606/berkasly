import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createLogger, ErrorCode, MAX_SVG_INPUT_BYTES, MAX_SVG_RASTER_EDGE, type AdapterContext } from '../../index.js';
import type { SvgToRasterOptions } from '../../contracts/operations/svg-to-raster.js';
import { svgToRasterAdapter } from './svg-to-raster.js';

const roots: string[] = [];
const SVG_FIXTURE = new URL('../../../../../tests/fixtures/svg-to-raster-security.svg', import.meta.url);

function context(workDir: string, inputPath: string, inputBytes: Buffer, maxImagePixels: number): AdapterContext<SvgToRasterOptions> {
  return {
    jobId: '11111111-1111-4111-8111-111111111111',
    workDir,
    inputs: [{ id: '22222222-2222-4222-8222-222222222222', path: inputPath, mime: 'image/svg+xml', sizeBytes: inputBytes.byteLength, originalName: 'fixture.svg' }],
    options: { format: 'png' },
    signal: new AbortController().signal,
    limits: { maxUploadBytes: 10_000_000, maxBatchFiles: 1, maxPdfPages: 10, maxImagePixels, zipMaxEntries: 10, zipMaxRatio: 10, zipMaxTotalBytes: 1_000_000 },
    logger: createLogger({ LOG_LEVEL: 'silent' }),
    progress: vi.fn(async () => undefined)
  };
}

async function makeFixture(source?: Buffer): Promise<{ root: string; workDir: string; inputPath: string; inputBytes: Buffer }> {
  const root = await mkdtemp(join(tmpdir(), 'berkasly-svg-'));
  roots.push(root);
  const workDir = join(root, 'work');
  await mkdir(workDir);
  const inputPath = join(root, 'input.svg');
  const inputBytes = source ?? await readFile(SVG_FIXTURE);
  await writeFile(inputPath, inputBytes);
  return { root, workDir, inputPath, inputBytes };
}

afterEach(async () => {
  while (roots.length > 0) {
    const root = roots.pop();
    if (root !== undefined) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

describe('SVG raster adapter', () => {
  it('renders only whitelisted geometry from an SVG with active and external-content sentinels', async () => {
    const fixture = await makeFixture();
    const result = await svgToRasterAdapter.run(context(fixture.workDir, fixture.inputPath, fixture.inputBytes, 1_000_000));
    const output = result.outputs[0];
    expect(output).toMatchObject({ mime: 'image/png', role: 'OUTPUT' });
    if (output === undefined) throw new Error('SVG raster adapter did not return an output');
    const rendered = await sharp(await readFile(output.path)).raw().toBuffer({ resolveWithObject: true });
    const pixelOffset = (y: number, x: number): number => (y * rendered.info.width + x) * rendered.info.channels;
    expect(rendered.info).toMatchObject({ width: 8, height: 8, channels: 4 });
    expect([...rendered.data.subarray(pixelOffset(3, 3), pixelOffset(3, 3) + 4)]).toEqual([0, 0, 255, 255]);
    expect([...rendered.data.subarray(pixelOffset(0, 0), pixelOffset(0, 0) + 4)]).toEqual([0, 0, 0, 0]);
  });

  it.each([
    ['malformed XML', '<svg xmlns="http://www.w3.org/2000/svg"><rect></svg>'],
    ['DOCTYPE', '<!DOCTYPE svg [<!ENTITY x "oops">]><svg xmlns="http://www.w3.org/2000/svg"/>'],
    ['custom entity without declaration', '<svg xmlns="http://www.w3.org/2000/svg"><text>&custom;</text></svg>']
  ])('rejects %s with parser diagnostics', async (_name, source) => {
    const bytes = Buffer.from(source, 'utf8');
    const fixture = await makeFixture(bytes);
    await expect(svgToRasterAdapter.run(context(fixture.workDir, fixture.inputPath, bytes, 1_000_000)))
      .rejects.toMatchObject({ code: ErrorCode.CORRUPT_FILE });
  });

  it('accepts predefined and numeric XML references in safe attributes', async () => {
    const bytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="&#35;00ff00"/></svg>', 'utf8');
    const fixture = await makeFixture(bytes);
    const result = await svgToRasterAdapter.run(context(fixture.workDir, fixture.inputPath, bytes, 1_000_000));
    expect(result.outputs[0]?.mime).toBe('image/png');
  });

  it('rejects parser input beyond the fixed byte bound', async () => {
    const bytes = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg">${' '.repeat(MAX_SVG_INPUT_BYTES)}</svg>`);
    const fixture = await makeFixture(bytes);
    await expect(svgToRasterAdapter.run(context(fixture.workDir, fixture.inputPath, bytes, 1_000_000)))
      .rejects.toMatchObject({ code: ErrorCode.FILE_TOO_LARGE });
  });

  it.each([
    ['edge', 10_001, 1, 100_000_000],
    ['configured pixel', 101, 100, 10_000]
  ])('rejects SVG exceeding the %s output limit', async (_name, width, height, maxPixels) => {
    const bytes = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"/>`, 'utf8');
    const fixture = await makeFixture(bytes);
    await expect(svgToRasterAdapter.run(context(fixture.workDir, fixture.inputPath, bytes, maxPixels)))
      .rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });
  });

  it('exposes a fixed 10,000 pixel edge and refuses oversized inputs before parsing', async () => {
    expect(MAX_SVG_RASTER_EDGE).toBe(10_000);
    const fixture = await makeFixture(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'));
    expect(svgToRasterAdapter.canHandle([{ mime: 'image/svg+xml', sizeBytes: MAX_SVG_INPUT_BYTES + 1 }])).toBe(false);
  });
});
