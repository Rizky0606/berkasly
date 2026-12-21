import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogger, ErrorCode } from '../../index.js';
import { AppError } from '../../errors.js';
import { createQpdfPdfSplitAdapter, pdfSplitOptionsSchema } from './pdf-split.js';
const roots = [];
const PDF_MIME = 'application/pdf';
function result(stdout = '', stderr = '', exitCode = 0) {
    return { stdout, stderr, exitCode, signal: null };
}
async function fixture() {
    const root = await mkdtemp(join(tmpdir(), 'berkasly-pdf-split-'));
    roots.push(root);
    const workDir = join(root, 'work');
    await mkdir(workDir);
    const inputPath = join(root, 'My report.pdf');
    await writeFile(inputPath, Buffer.alloc(20, 1));
    return {
        root,
        workDir,
        inputPath,
        context: {
            jobId: '11111111-1111-4111-8111-111111111111',
            workDir,
            inputs: [{ id: 'id-1', path: inputPath, mime: PDF_MIME, sizeBytes: 20, originalName: '../My report.pdf' }],
            options: pdfSplitOptionsSchema.parse({ mode: 'ranges', ranges: '1-2,4' }),
            signal: new AbortController().signal,
            limits: { maxUploadBytes: 10_000_000, maxBatchFiles: 10, maxPdfPages: 500, maxImagePixels: 1_000_000, zipMaxEntries: 10, zipMaxRatio: 10, zipMaxTotalBytes: 1_000_000 },
            logger: createLogger({ LOG_LEVEL: 'silent' }),
            progress: vi.fn(async () => undefined)
        }
    };
}
function qpdfExecutor(pageCount, outputPages = []) {
    let showCount = 0;
    let outputIndex = 0;
    return vi.fn(async (command, args = []) => {
        if (command !== 'qpdf')
            throw new Error('unexpected command');
        if (args[0] === '--check') {
            const output = args[1];
            if (output?.includes('.split-'))
                await writeFile(output, Buffer.alloc(32, 2));
            return result();
        }
        if (args[0] === '--show-npages') {
            if (showCount === 0) {
                showCount += 1;
                return result(`${pageCount}\n`);
            }
            const outputPageCount = outputPages[outputIndex] ?? 1;
            outputIndex += 1;
            return result(`${outputPageCount}\n`);
        }
        if (args[0]?.endsWith('.pdf') && args[1] === '--pages') {
            const outputPath = args.at(-1);
            if (outputPath === undefined)
                throw new Error('missing output path');
            await writeFile(outputPath, Buffer.alloc(32, 2));
            return result();
        }
        throw new Error('unexpected qpdf arguments');
    });
}
afterEach(async () => {
    while (roots.length > 0) {
        const root = roots.pop();
        if (root !== undefined)
            await rm(root, { recursive: true, force: true }).catch(() => undefined);
    }
});
describe('QPDF PDF split adapter', () => {
    it('supports ranges, emits sequential ZIP entries, and uses safe qpdf arrays', async () => {
        const input = await fixture();
        const executor = qpdfExecutor(4, [2, 1]);
        const output = await createQpdfPdfSplitAdapter(executor).run(input.context);
        const splitCalls = vi.mocked(executor).mock.calls.filter(([command, args]) => command === 'qpdf' && args?.[0] === input.inputPath);
        expect(splitCalls.map(([, args]) => args)).toEqual([
            [input.inputPath, '--pages', '.', '1-2', '--', expect.stringContaining('.split-001.pdf')],
            [input.inputPath, '--pages', '.', '4', '--', expect.stringContaining('.split-002.pdf')]
        ]);
        expect(output.outputs[0]).toMatchObject({ mime: 'application/zip', suggestedName: 'My report-split.zip' });
        const archive = await readFile(output.outputs[0]?.path ?? '');
        expect(archive.subarray(0, 4).toString('binary')).toBe('PK\x03\x04');
        expect(archive.includes(Buffer.from('PK\x01\x02', 'binary'))).toBe(true);
        expect(archive.includes(Buffer.from('My report-001.pdf'))).toBe(true);
        expect(archive.includes(Buffer.from('My report-002.pdf'))).toBe(true);
        await expect(stat(join(input.workDir, '.split-001.pdf'))).rejects.toThrow();
    });
    it.each([
        [{ mode: 'each_page' }, 4],
        [{ mode: 'every_n', n: 2 }, 2]
    ])('supports %s mode', async (options, outputCount) => {
        const input = await fixture();
        const expectedPages = options.mode === 'each_page' ? 1 : 2;
        const executor = qpdfExecutor(4, Array.from({ length: outputCount }, () => expectedPages));
        const output = await createQpdfPdfSplitAdapter(executor).run({ ...input.context, options: pdfSplitOptionsSchema.parse(options) });
        expect(output.metrics?.outputCount).toBe(outputCount);
    });
    it.each(['1-0', '0', '1-5', '2-3,3-4', '2,2', 'nope'])('rejects invalid range %s before split transformation', async (ranges) => {
        const input = await fixture();
        const executor = qpdfExecutor(4);
        await expect(createQpdfPdfSplitAdapter(executor).run({ ...input.context, options: { mode: 'ranges', ranges } })).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
        expect(vi.mocked(executor).mock.calls.some(([, args]) => args?.[0] === input.inputPath)).toBe(false);
    });
    it('enforces max PDF pages before transformation and cleans partial artifacts', async () => {
        const input = await fixture();
        const executor = qpdfExecutor(4);
        await expect(createQpdfPdfSplitAdapter(executor).run({ ...input.context, limits: { ...input.context.limits, maxPdfPages: 3 } })).rejects.toMatchObject({ code: ErrorCode.TOO_MANY_PAGES });
        expect(vi.mocked(executor).mock.calls.some(([, args]) => args?.[0] === input.inputPath && args?.[1] === '--pages')).toBe(false);
        await expect(stat(join(input.workDir, 'My report-split.zip'))).rejects.toThrow();
    });
    it('preserves timeout and cleans intermediate and ZIP files', async () => {
        const input = await fixture();
        const executor = vi.fn(async (command, args = []) => {
            if (command === 'qpdf' && args[0] === '--check')
                return result();
            if (command === 'qpdf' && args[0] === '--show-npages')
                return result('4\n');
            if (command === 'qpdf' && args[0]?.endsWith('.pdf') && args[1] === '--pages') {
                const outputPath = args.at(-1);
                if (outputPath !== undefined)
                    await writeFile(outputPath, Buffer.alloc(2));
                throw new AppError(ErrorCode.TIMEOUT, 'Engine melebihi batas waktu.');
            }
            throw new Error('unexpected qpdf arguments');
        });
        await expect(createQpdfPdfSplitAdapter(executor).run(input.context)).rejects.toMatchObject({ code: ErrorCode.TIMEOUT });
        await expect(stat(join(input.workDir, 'My report-split.zip'))).rejects.toThrow();
        await expect(stat(join(input.workDir, '.split-001.pdf'))).rejects.toThrow();
    });
});
