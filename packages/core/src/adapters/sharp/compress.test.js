import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogger, ErrorCode } from '../../index.js';
import { imageCompressOptionsSchema } from '../../contracts/operations/image-compress.js';
import { createSharpImageCompressAdapter } from './compress.js';
const roots = [];
const JPEG_MIME = 'image/jpeg';
const PNG_MIME = 'image/png';
const WEBP_MIME = 'image/webp';
async function fixture(fixtureName, mime) {
    const root = await mkdtemp(join(tmpdir(), 'berkasly-sharp-compress-'));
    roots.push(root);
    const workDir = join(root, 'work');
    await mkdir(workDir);
    const inputPath = join(root, fixtureName);
    await writeFile(inputPath, await readFile(new URL(`../../../../../tests/fixtures/${fixtureName}`, import.meta.url)));
    return { root, workDir, inputPath, sizeBytes: (await stat(inputPath)).size, mime };
}
async function context(input, options, signal = new AbortController().signal, maxImagePixels = 1_000_000) {
    return {
        jobId: '11111111-1111-4111-8111-111111111111',
        workDir: input.workDir,
        inputs: [{
                id: '22222222-2222-4222-8222-222222222222',
                path: input.inputPath,
                mime: input.mime,
                sizeBytes: input.sizeBytes,
                originalName: input.inputPath.split(/[\\/]/u).at(-1) ?? 'gambar'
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
afterEach(async () => {
    while (roots.length > 0) {
        const root = roots.pop();
        if (root !== undefined)
            await rm(root, { recursive: true, force: true }).catch(() => undefined);
    }
});
describe('image compress options', () => {
    it('defaults to WebP and lossless PNG mode', () => {
        expect(imageCompressOptionsSchema.parse({})).toEqual({ format: 'webp', pngMode: 'lossless' });
        expect(() => imageCompressOptionsSchema.parse({ quality: 0 })).toThrow();
        expect(() => imageCompressOptionsSchema.parse({ quality: 101 })).toThrow();
        expect(() => imageCompressOptionsSchema.parse({ pngMode: 'quantized' })).toThrow();
    });
});
describe('sharp image compression adapter', () => {
    it('compresses a real JPEG with mozjpeg quality and returns metrics', async () => {
        const input = await fixture('image-exif-orientation-6.jpg', JPEG_MIME);
        const result = await createSharpImageCompressAdapter().run(await context(input, { format: 'jpeg', quality: 20, pngMode: 'lossless' }));
        const output = result.outputs[0];
        expect(output).toMatchObject({ mime: JPEG_MIME, suggestedName: 'image-exif-orientation-6.jpg', role: 'OUTPUT' });
        if (output === undefined)
            throw new Error('adapter did not produce output');
        expect((await sharp(output.path).metadata()).format).toBe('jpeg');
        expect(result.metrics?.inputBytes).toBe(input.sizeBytes);
        expect(result.metrics?.outputBytes).toBe((await stat(output.path)).size);
        expect(result.metrics?.durationMs).toBeGreaterThanOrEqual(0);
    });
    it('supports real WEBP quality and PNG palette/lossless modes', async () => {
        const webp = await fixture('image-sample.webp', WEBP_MIME);
        const webpResult = await createSharpImageCompressAdapter().run(await context(webp, { format: 'webp', quality: 40, pngMode: 'lossless' }));
        const webpOutput = webpResult.outputs[0];
        if (webpOutput === undefined)
            throw new Error('WEBP output missing');
        expect(webpOutput.mime).toBe(WEBP_MIME);
        expect((await sharp(webpOutput.path).metadata()).format).toBe('webp');
        const png = await fixture('image-transparent.png', PNG_MIME);
        for (const pngMode of ['lossless', 'palette']) {
            const result = await createSharpImageCompressAdapter().run(await context(png, { format: 'png', pngMode }));
            const output = result.outputs[0];
            if (output === undefined)
                throw new Error(`PNG ${pngMode} output missing`);
            expect(output.mime).toBe(PNG_MIME);
            expect((await sharp(output.path).metadata()).format).toBe('png');
        }
    });
    it('returns an output in a different format when it reduces size', async () => {
        const input = await fixture('image-exif-orientation-6.jpg', JPEG_MIME);
        const result = await createSharpImageCompressAdapter().run(await context(input, { format: 'webp', quality: 20, pngMode: 'lossless' }));
        const output = result.outputs[0];
        if (output === undefined)
            throw new Error('output missing');
        expect(output.mime).toBe(WEBP_MIME);
        expect((await sharp(output.path).metadata()).format).toBe('webp');
    });
    it('returns the original bytes and NO_SIZE_REDUCTION when the candidate is not smaller', async () => {
        const input = await fixture('image-sample.webp', WEBP_MIME);
        const original = await readFile(input.inputPath);
        const result = await createSharpImageCompressAdapter().run(await context(input, { format: 'png', pngMode: 'lossless' }));
        const output = result.outputs[0];
        if (output === undefined)
            throw new Error('fallback output missing');
        expect(output.mime).toBe(WEBP_MIME);
        expect(await readFile(output.path)).toEqual(original);
        expect(result.warnings).toEqual([expect.objectContaining({ code: 'NO_SIZE_REDUCTION' })]);
        expect(result.metrics).toMatchObject({ inputBytes: input.sizeBytes, outputBytes: input.sizeBytes });
    });
    it('maps corrupt, unsupported, oversized, and cancelled inputs safely', async () => {
        const input = await fixture('image-sample.webp', WEBP_MIME);
        await writeFile(input.inputPath, Buffer.from('not-an-image', 'ascii'));
        await expect(createSharpImageCompressAdapter().run(await context(input, { format: 'webp', pngMode: 'lossless' })))
            .rejects.toMatchObject({ code: ErrorCode.CORRUPT_FILE });
        const gif = await fixture('image-animated.gif', 'image/gif');
        await expect(createSharpImageCompressAdapter().run(await context(gif, { format: 'webp', pngMode: 'lossless' })))
            .rejects.toMatchObject({ code: ErrorCode.UNSUPPORTED_TYPE });
        const png = await fixture('image-transparent.png', PNG_MIME);
        await expect(createSharpImageCompressAdapter().run(await context(png, { format: 'png', pngMode: 'lossless' }, undefined, 1)))
            .rejects.toMatchObject({ code: ErrorCode.IMAGE_TOO_LARGE });
        const controller = new AbortController();
        controller.abort();
        await expect(createSharpImageCompressAdapter().run(await context(png, { format: 'webp', pngMode: 'lossless' }, controller.signal)))
            .rejects.toMatchObject({ code: ErrorCode.CANCELLED });
    });
});
