import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogger, ErrorCode } from '../../index.js';
import { targetSizeOptionsSchema } from '../../contracts/operations/target-size.js';
import { createSharpTargetSizeAdapter } from './target-size.js';
const roots = [];
const WEBP_MIME = 'image/webp';
async function fixture(fixtureName) {
    const root = await mkdtemp(join(tmpdir(), 'berkasly-sharp-target-size-'));
    roots.push(root);
    const workDir = join(root, 'work');
    await mkdir(workDir);
    const inputPath = join(root, fixtureName);
    await writeFile(inputPath, await readFile(new URL(`../../../../../tests/fixtures/${fixtureName}`, import.meta.url)));
    return { root, workDir, inputPath, sizeBytes: (await stat(inputPath)).size };
}
function context(input, options) {
    return {
        jobId: '11111111-1111-4111-8111-111111111111',
        workDir: input.workDir,
        inputs: [{
                id: '22222222-2222-4222-8222-222222222222',
                path: input.inputPath,
                mime: WEBP_MIME,
                sizeBytes: input.sizeBytes,
                originalName: 'image-sample.webp'
            }],
        options,
        signal: new AbortController().signal,
        limits: {
            maxUploadBytes: 10_000_000,
            maxBatchFiles: 1,
            maxPdfPages: 10,
            maxImagePixels: 1_000_000,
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
describe('target size options', () => {
    it('requires a positive target and defaults bounded search options', () => {
        expect(targetSizeOptionsSchema.parse({ targetBytes: 63 })).toEqual({ targetBytes: 63, minQuality: 40, maxAttempts: 8 });
        expect(() => targetSizeOptionsSchema.parse({ targetBytes: 0 })).toThrow();
        expect(() => targetSizeOptionsSchema.parse({ targetBytes: 63, unknown: true })).toThrow();
        expect(() => targetSizeOptionsSchema.parse({ targetBytes: 63, minQuality: 101 })).toThrow();
        expect(() => targetSizeOptionsSchema.parse({ targetBytes: 63, maxAttempts: 9 })).toThrow();
    });
});
describe('sharp target size adapter', () => {
    it('finds a quality candidate at or below a small target with real WEBP input', async () => {
        const input = await fixture('image-sample.webp');
        const result = await createSharpTargetSizeAdapter().run(context(input, {
            targetBytes: 63,
            minQuality: 40,
            maxAttempts: 8
        }));
        const output = result.outputs[0];
        if (output === undefined)
            throw new Error('output missing');
        const outputSize = (await stat(output.path)).size;
        expect(output.mime).toBe(WEBP_MIME);
        expect(output.path).not.toBe(input.inputPath);
        expect(outputSize).toBeLessThanOrEqual(63);
        expect(await sharp(output.path).metadata()).toMatchObject({ format: 'webp', width: 2, height: 2 });
        expect(result.warnings).toEqual([]);
        expect(result.metrics).toMatchObject({ inputBytes: input.sizeBytes, outputBytes: outputSize, finalBytes: outputSize });
        expect(result.metrics?.attempts).toBeGreaterThan(1);
        expect(result.metrics?.attempts).toBeLessThanOrEqual(8);
    });
    it('returns the smallest verified candidate and TARGET_NOT_REACHED for an impossible target', async () => {
        const input = await fixture('image-sample.webp');
        const result = await createSharpTargetSizeAdapter().run(context(input, {
            targetBytes: 1,
            minQuality: 40,
            maxAttempts: 8
        }));
        const output = result.outputs[0];
        if (output === undefined)
            throw new Error('output missing');
        const outputSize = (await stat(output.path)).size;
        expect(outputSize).toBeGreaterThan(1);
        expect(result.warnings).toEqual([expect.objectContaining({
                code: 'TARGET_NOT_REACHED',
                details: expect.objectContaining({ targetBytes: 1, finalBytes: outputSize })
            })]);
        expect(result.metrics?.attempts).toBeLessThanOrEqual(8);
        expect(await sharp(output.path).metadata()).toMatchObject({ format: 'webp' });
    });
    it('copies a new verified output without warning when target already exceeds input', async () => {
        const input = await fixture('image-sample.webp');
        const original = await readFile(input.inputPath);
        const result = await createSharpTargetSizeAdapter().run(context(input, {
            targetBytes: input.sizeBytes,
            minQuality: 40,
            maxAttempts: 8
        }));
        const output = result.outputs[0];
        if (output === undefined)
            throw new Error('output missing');
        expect(output.path).not.toBe(input.inputPath);
        expect(await readFile(output.path)).toEqual(original);
        expect(result.warnings).toEqual([]);
        expect(result.metrics).toMatchObject({ attempts: 0, inputBytes: input.sizeBytes, outputBytes: input.sizeBytes, finalBytes: input.sizeBytes });
    });
    it('preserves PNG format while reducing a real fixture', async () => {
        const input = await fixture('image-transparent.png');
        const result = await createSharpTargetSizeAdapter().run({
            ...context(input, { targetBytes: 1, minQuality: 40, maxAttempts: 8 }),
            inputs: [{
                    id: '22222222-2222-4222-8222-222222222222',
                    path: input.inputPath,
                    mime: 'image/png',
                    sizeBytes: input.sizeBytes,
                    originalName: 'transparan.png'
                }]
        });
        const output = result.outputs[0];
        if (output === undefined)
            throw new Error('output missing');
        expect(output.mime).toBe('image/png');
        expect(output.suggestedName).toBe('transparan.png');
        expect(await sharp(output.path).metadata()).toMatchObject({ format: 'png' });
        expect(result.metrics?.attempts).toBeLessThanOrEqual(8);
    });
    it('maps corrupt input safely', async () => {
        const input = await fixture('image-sample.webp');
        await writeFile(input.inputPath, Buffer.from('not-an-image', 'ascii'));
        await expect(createSharpTargetSizeAdapter().run(context(input, {
            targetBytes: 1,
            minQuality: 40,
            maxAttempts: 8
        }))).rejects.toMatchObject({ code: ErrorCode.CORRUPT_FILE });
    });
});
