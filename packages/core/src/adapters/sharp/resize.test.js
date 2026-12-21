import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { createLogger, ErrorCode } from '../../index.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { calculateImageResizeDimensions, imageResizeOptionsSchema } from '../../contracts/operations/image-resize.js';
import { createSharpImageResizeAdapter } from './resize.js';
const roots = [];
const JPEG_MIME = 'image/jpeg';
function context(workDir, inputPath, mime, options, signal = new AbortController().signal, maxImagePixels = 1_000_000) {
    return {
        jobId: '11111111-1111-4111-8111-111111111111',
        workDir,
        inputs: [{
                id: '22222222-2222-4222-8222-222222222222',
                path: inputPath,
                mime,
                sizeBytes: 957,
                originalName: 'gambar.asli.jpg'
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
async function fixture(fixtureName = 'image-exif-orientation-6.jpg') {
    const root = await mkdtemp(join(tmpdir(), 'berkasly-sharp-resize-'));
    roots.push(root);
    const workDir = join(root, 'work');
    await mkdir(workDir);
    const inputPath = join(root, fixtureName);
    await writeFile(inputPath, await readFile(new URL(`../../../../../tests/fixtures/${fixtureName}`, import.meta.url)));
    return { root, workDir, inputPath };
}
afterEach(async () => {
    while (roots.length > 0) {
        const root = roots.pop();
        if (root !== undefined)
            await rm(root, { recursive: true, force: true }).catch(() => undefined);
    }
});
describe('image resize options', () => {
    it('calculates percentage and inside dimensions from oriented source pixels', () => {
        const options = imageResizeOptionsSchema.parse({ mode: 'percentage', percentage: 50 });
        expect(calculateImageResizeDimensions(options, 2, 3, 1_000_000)).toMatchObject({
            width: 1,
            height: 2,
            requestedWidth: 1,
            requestedHeight: 2,
            wasUpscale: false,
            limitedByPixelCap: false
        });
        const inside = imageResizeOptionsSchema.parse({ mode: 'dimensions', width: 10, height: 10, fit: 'inside' });
        expect(calculateImageResizeDimensions(inside, 2, 3, 1_000_000)).toMatchObject({ width: 7, height: 10 });
    });
    it('keeps cover and non-preserving dimensions explicit', () => {
        const cover = imageResizeOptionsSchema.parse({ mode: 'dimensions', width: 10, height: 10, fit: 'cover' });
        expect(calculateImageResizeDimensions(cover, 2, 3, 1_000_000)).toMatchObject({ width: 10, height: 10 });
        const stretched = imageResizeOptionsSchema.parse({ mode: 'dimensions', width: 10, height: 4, preserveAspectRatio: false });
        expect(calculateImageResizeDimensions(stretched, 2, 3, 1_000_000)).toMatchObject({ width: 10, height: 4 });
    });
    it('caps requested output pixels without exceeding the configured limit', () => {
        const options = imageResizeOptionsSchema.parse({ mode: 'percentage', percentage: 1000 });
        const dimensions = calculateImageResizeDimensions(options, 2, 3, 10);
        expect(dimensions.width * dimensions.height).toBeLessThanOrEqual(10);
        expect(dimensions.limitedByPixelCap).toBe(true);
        expect(dimensions.wasUpscale).toBe(true);
    });
});
describe('sharp image resize adapter', () => {
    it('resizes an EXIF-oriented JPEG by percentage and emits a new JPEG output', async () => {
        const input = await fixture();
        const options = imageResizeOptionsSchema.parse({ mode: 'percentage', percentage: 50 });
        const result = await createSharpImageResizeAdapter().run(context(input.workDir, input.inputPath, JPEG_MIME, options));
        const output = result.outputs[0];
        expect(output).toMatchObject({ mime: JPEG_MIME, suggestedName: 'gambar.asli.jpg', role: 'OUTPUT' });
        if (output === undefined)
            throw new Error('adapter did not produce output');
        expect(output.path.startsWith(input.workDir)).toBe(true);
        expect(await sharp(output.path).metadata()).toMatchObject({ format: 'jpeg', width: 1, height: 2 });
        expect(result.warnings).toEqual([]);
    });
    it('supports inside, cover, and non-preserving pixel dimensions', async () => {
        const input = await fixture();
        const adapter = createSharpImageResizeAdapter();
        const inside = await adapter.run(context(input.workDir, input.inputPath, JPEG_MIME, imageResizeOptionsSchema.parse({ mode: 'dimensions', width: 10, height: 10, fit: 'inside' })));
        const insideOutput = inside.outputs[0];
        if (insideOutput === undefined)
            throw new Error('inside output missing');
        expect(await sharp(insideOutput.path).metadata()).toMatchObject({ width: 7, height: 10 });
        const cover = await adapter.run(context(input.workDir, input.inputPath, JPEG_MIME, imageResizeOptionsSchema.parse({ mode: 'dimensions', width: 10, height: 10, fit: 'cover' })));
        const coverOutput = cover.outputs[0];
        if (coverOutput === undefined)
            throw new Error('cover output missing');
        expect(await sharp(coverOutput.path).metadata()).toMatchObject({ width: 10, height: 10 });
        const stretched = await adapter.run(context(input.workDir, input.inputPath, JPEG_MIME, imageResizeOptionsSchema.parse({ mode: 'dimensions', width: 4, height: 5, preserveAspectRatio: false })));
        const stretchedOutput = stretched.outputs[0];
        if (stretchedOutput === undefined)
            throw new Error('stretched output missing');
        expect(await sharp(stretchedOutput.path).metadata()).toMatchObject({ width: 4, height: 5 });
    });
    it('warns on upscale and caps the actual output pixels', async () => {
        const input = await fixture();
        const options = imageResizeOptionsSchema.parse({ mode: 'percentage', percentage: 1000 });
        const result = await createSharpImageResizeAdapter().run(context(input.workDir, input.inputPath, JPEG_MIME, options, undefined, 10));
        const output = result.outputs[0];
        if (output === undefined)
            throw new Error('adapter did not produce output');
        const metadata = await sharp(output.path).metadata();
        expect((metadata.width ?? 0) * (metadata.height ?? 0)).toBeLessThanOrEqual(10);
        expect(result.warnings).toEqual([expect.objectContaining({ code: 'UPSCALE_APPLIED' })]);
    });
    it('maps corrupt input and cancellation to safe errors', async () => {
        const input = await fixture();
        await writeFile(input.inputPath, Buffer.from('not-an-image', 'ascii'));
        const options = imageResizeOptionsSchema.parse({ mode: 'percentage', percentage: 50 });
        await expect(createSharpImageResizeAdapter().run(context(input.workDir, input.inputPath, JPEG_MIME, options)))
            .rejects.toMatchObject({ code: ErrorCode.CORRUPT_FILE });
        const controller = new AbortController();
        controller.abort();
        await expect(createSharpImageResizeAdapter().run(context(input.workDir, input.inputPath, JPEG_MIME, options, controller.signal)))
            .rejects.toMatchObject({ code: ErrorCode.CANCELLED });
    });
});
