import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogger, ErrorCode } from '../../index.js';
import { AppError } from '../../errors.js';
import { createGhostscriptPdfTargetSizeAdapter, pdfTargetSizeOptionsSchema } from './pdf-target-size.js';
const PDF_MIME = 'application/pdf';
const roots = [];
function result(stdout = '', stderr = '', exitCode = 0) {
    return { stdout, stderr, exitCode, signal: null };
}
async function fixture() {
    const root = await mkdtemp(join(tmpdir(), 'berkasly-pdf-target-size-'));
    roots.push(root);
    const workDir = join(root, 'work');
    await mkdir(workDir);
    const inputPath = join(root, 'source.pdf');
    await writeFile(inputPath, Buffer.from('%PDF-fake-input%'));
    const inputBytes = (await stat(inputPath)).size;
    return {
        root,
        inputPath,
        context: {
            jobId: '11111111-1111-4111-8111-111111111111',
            workDir,
            inputs: [{
                    id: '22222222-2222-4222-8222-222222222222',
                    path: inputPath,
                    mime: PDF_MIME,
                    sizeBytes: inputBytes,
                    originalName: '../laporan asli.pdf'
                }],
            options: { targetBytes: 100, maxAttempts: 8 },
            signal: new AbortController().signal,
            limits: {
                maxUploadBytes: 10_000_000,
                maxBatchFiles: 1,
                maxPdfPages: 500,
                maxImagePixels: 1_000_000,
                zipMaxEntries: 10,
                zipMaxRatio: 10,
                zipMaxTotalBytes: 1_000_000
            },
            logger: createLogger({ LOG_LEVEL: 'silent' }),
            progress: vi.fn(async () => undefined)
        }
    };
}
function executorWithSizes(sizes, pages = '2') {
    let gsIndex = 0;
    return vi.fn(async (command, args = []) => {
        if (command === 'pdfinfo')
            return result('Encrypted: no\n');
        if (command === 'qpdf' && args[0] === '--check')
            return result();
        if (command === 'qpdf' && args[0] === '--show-npages')
            return result(`${pages}\n`);
        if (command === 'gs') {
            const outputArg = args.find((arg) => arg.startsWith('-sOutputFile='));
            if (outputArg === undefined)
                throw new Error('missing output argument');
            const size = sizes[gsIndex] ?? sizes.at(-1) ?? 1;
            gsIndex += 1;
            await writeFile(outputArg.slice('-sOutputFile='.length), Buffer.alloc(size, 1));
            return result();
        }
        throw new Error(`unexpected command: ${command}`);
    });
}
afterEach(async () => {
    while (roots.length > 0) {
        const root = roots.pop();
        if (root !== undefined)
            await rm(root, { recursive: true, force: true }).catch(() => undefined);
    }
});
describe('PDF target-size options', () => {
    it('requires a positive target and defaults bounded attempts', () => {
        expect(pdfTargetSizeOptionsSchema.parse({ targetBytes: 100 })).toEqual({ targetBytes: 100, maxAttempts: 8 });
        expect(() => pdfTargetSizeOptionsSchema.parse({ targetBytes: 0 })).toThrow();
        expect(() => pdfTargetSizeOptionsSchema.parse({ targetBytes: 100, maxAttempts: 9 })).toThrow();
        expect(() => pdfTargetSizeOptionsSchema.parse({ targetBytes: 100, unknown: true })).toThrow();
    });
});
describe('Ghostscript PDF target-size adapter', () => {
    it('uses printer, ebook, screen and custom DPI sequence and stops at the first match', async () => {
        const fixtureData = await fixture();
        fixtureData.context.options = { targetBytes: 150, maxAttempts: 8 };
        const executor = executorWithSizes([500, 300, 150, 120]);
        const resultValue = await createGhostscriptPdfTargetSizeAdapter(executor).run(fixtureData.context);
        const gsCalls = vi.mocked(executor).mock.calls.filter(([command]) => command === 'gs');
        expect(gsCalls).toHaveLength(3);
        expect(gsCalls[0]?.[1]).toContain('-dPDFSETTINGS=/printer');
        expect(gsCalls[1]?.[1]).toContain('-dPDFSETTINGS=/ebook');
        expect(gsCalls[2]?.[1]).toContain('-dPDFSETTINGS=/screen');
        expect(resultValue.metrics).toMatchObject({ attempts: 3, finalBytes: 150, strategy: 'screen' });
        expect(resultValue.warnings).toEqual([]);
        const output = resultValue.outputs[0];
        if (output === undefined)
            throw new Error('output missing');
        expect(output.path).not.toBe(fixtureData.inputPath);
        expect(output.suggestedName).toBe('laporan asli.pdf');
        expect((await stat(output.path)).size).toBe(150);
    });
    it('bounds attempts, returns smallest candidate and reports TARGET_NOT_REACHED', async () => {
        const fixtureData = await fixture();
        fixtureData.context.options = { targetBytes: 10, maxAttempts: 5 };
        const executor = executorWithSizes([500, 400, 300, 200, 100]);
        const resultValue = await createGhostscriptPdfTargetSizeAdapter(executor).run(fixtureData.context);
        expect(vi.mocked(executor).mock.calls.filter(([command]) => command === 'gs')).toHaveLength(5);
        expect(resultValue.warnings).toEqual([expect.objectContaining({
                code: 'TARGET_NOT_REACHED',
                details: expect.objectContaining({ targetBytes: 10, finalBytes: 100 })
            })]);
        expect(resultValue.metrics).toMatchObject({ attempts: 5, finalBytes: 100, strategy: 'custom-96' });
    });
    it('removes candidates and output when Ghostscript fails', async () => {
        const fixtureData = await fixture();
        const executor = vi.fn(async (command, args = []) => {
            if (command === 'pdfinfo')
                return result('Encrypted: no\n');
            if (command === 'qpdf' && args[0] === '--check')
                return result();
            if (command === 'qpdf' && args[0] === '--show-npages')
                return result('2\n');
            if (command === 'gs') {
                const outputArg = args.find((arg) => arg.startsWith('-sOutputFile='));
                if (outputArg !== undefined)
                    await writeFile(outputArg.slice('-sOutputFile='.length), Buffer.alloc(500));
                throw new AppError(ErrorCode.TIMEOUT, 'Engine melebihi batas waktu.');
            }
            throw new Error(`unexpected command: ${command}`);
        });
        await expect(createGhostscriptPdfTargetSizeAdapter(executor).run(fixtureData.context))
            .rejects.toMatchObject({ code: ErrorCode.TIMEOUT });
        expect(await readdir(fixtureData.context.workDir)).toEqual([]);
    });
    it('maps encrypted PDFs safely and does not invoke Ghostscript', async () => {
        const fixtureData = await fixture();
        const executor = vi.fn(async (command) => {
            if (command === 'pdfinfo')
                return result('Encrypted: yes\n');
            return result();
        });
        await expect(createGhostscriptPdfTargetSizeAdapter(executor).run(fixtureData.context))
            .rejects.toMatchObject({ code: ErrorCode.PASSWORD_PROTECTED });
        expect(vi.mocked(executor).mock.calls.some(([command]) => command === 'gs')).toBe(false);
    });
    it('rejects a candidate whose page count changes', async () => {
        const fixtureData = await fixture();
        let pageCalls = 0;
        const executor = vi.fn(async (command, args = []) => {
            if (command === 'pdfinfo')
                return result('Encrypted: no\\n');
            if (command === 'qpdf' && args[0] === '--check')
                return result();
            if (command === 'qpdf' && args[0] === '--show-npages') {
                pageCalls += 1;
                return result(`${pageCalls === 1 ? 2 : 3}\n`);
            }
            if (command === 'gs') {
                const outputArg = args.find((arg) => arg.startsWith('-sOutputFile='));
                if (outputArg === undefined)
                    throw new Error('missing output argument');
                await writeFile(outputArg.slice('-sOutputFile='.length), Buffer.alloc(50, 1));
                return result();
            }
            throw new Error(`unexpected command: ${command}`);
        });
        await expect(createGhostscriptPdfTargetSizeAdapter(executor).run(fixtureData.context))
            .rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });
        expect(await readdir(fixtureData.context.workDir)).toEqual([]);
    });
    it('preserves cancellation and removes partial output', async () => {
        const fixtureData = await fixture();
        const controller = new AbortController();
        fixtureData.context.signal = controller.signal;
        const executor = vi.fn(async (command) => {
            if (command === 'pdfinfo')
                return result('Encrypted: no\n');
            if (command === 'qpdf')
                return result('2\n');
            controller.abort();
            throw new AppError(ErrorCode.CANCELLED, 'Pekerjaan dibatalkan.');
        });
        await expect(createGhostscriptPdfTargetSizeAdapter(executor).run(fixtureData.context))
            .rejects.toMatchObject({ code: ErrorCode.CANCELLED });
    });
    it('uses safe argument arrays for custom DPI', async () => {
        const fixtureData = await fixture();
        fixtureData.context.options = { targetBytes: 1, maxAttempts: 4 };
        const executor = executorWithSizes([500, 400, 300, 200]);
        await createGhostscriptPdfTargetSizeAdapter(executor).run(fixtureData.context);
        const gsCall = vi.mocked(executor).mock.calls.find(([command, args]) => command === 'gs' && args?.includes('-dColorImageResolution=120'));
        expect(gsCall?.[0]).toBe('gs');
        expect(gsCall?.[1]).toEqual(expect.arrayContaining([
            '-dPDFSETTINGS=/default',
            '-dColorImageResolution=120',
            '-dGrayImageResolution=120',
            '-dMonoImageResolution=120'
        ]));
    });
});
