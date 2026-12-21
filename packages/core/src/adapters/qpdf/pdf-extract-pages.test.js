import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogger, ErrorCode } from '../../index.js';
import { AppError } from '../../errors.js';
import { createQpdfPdfExtractPagesAdapter, pdfExtractPagesOptionsSchema } from './pdf-extract-pages.js';
const roots = [];
const PDF_MIME = 'application/pdf';
function result(stdout = '', stderr = '', exitCode = 0) {
    return { stdout, stderr, exitCode, signal: null };
}
async function fixture() {
    const root = await mkdtemp(join(tmpdir(), 'berkasly-pdf-extract-'));
    roots.push(root);
    const workDir = join(root, 'work');
    await mkdir(workDir);
    const inputPath = join(root, 'Laporan.pdf');
    await writeFile(inputPath, Buffer.from('%PDF-1.7\nfixture\n'));
    return {
        root,
        workDir,
        inputPath,
        context: {
            jobId: '11111111-1111-4111-8111-111111111111',
            workDir,
            inputs: [{ id: 'id-1', path: inputPath, mime: PDF_MIME, sizeBytes: 18, originalName: '../Laporan.pdf' }],
            options: pdfExtractPagesOptionsSchema.parse({ ranges: '1-2,4' }),
            signal: new AbortController().signal,
            limits: { maxUploadBytes: 10_000_000, maxBatchFiles: 10, maxPdfPages: 10, maxImagePixels: 1_000_000, zipMaxEntries: 10, zipMaxRatio: 10, zipMaxTotalBytes: 1_000_000 },
            logger: createLogger({ LOG_LEVEL: 'silent' }),
            progress: vi.fn(async () => undefined)
        }
    };
}
afterEach(async () => {
    while (roots.length > 0) {
        const root = roots.pop();
        if (root !== undefined)
            await rm(root, { recursive: true, force: true });
    }
});
describe('QPDF PDF extract-pages adapter', () => {
    it('validates ranges, extracts one PDF, and verifies the selected page count', async () => {
        const input = await fixture();
        const executor = vi.fn(async (command, args = []) => {
            if (command !== 'qpdf')
                throw new Error('unexpected command');
            if (args[0] === '--check')
                return result();
            if (args[0] === '--show-npages')
                return result(args[1]?.includes('extracted.pdf') === true ? '3\n' : '4\n');
            if (args[0]?.endsWith('.pdf') && args[1] === '--pages') {
                const output = args.at(-1);
                if (output !== undefined)
                    await writeFile(output, Buffer.from('%PDF-1.7\nextracted\n'));
                return result();
            }
            throw new Error('unexpected qpdf arguments');
        });
        const output = await createQpdfPdfExtractPagesAdapter(executor).run(input.context);
        expect(output.outputs[0]).toMatchObject({ mime: PDF_MIME, suggestedName: 'Laporan-extracted.pdf' });
        expect(vi.mocked(executor).mock.calls.some(([command, args]) => command === 'qpdf' && args?.[0]?.endsWith('.pdf') === true && args?.[1] === '--pages' && args?.[3] === '1-2,4')).toBe(true);
        await expect(stat(output.outputs[0]?.path ?? '')).resolves.toMatchObject({ size: expect.any(Number) });
    });
    it.each(['0', '1-5', '2-3,3-4', '2,2', 'bad'])('rejects invalid range %s before extraction', async (ranges) => {
        const input = await fixture();
        const executor = vi.fn(async (command, args = []) => {
            if (command !== 'qpdf')
                throw new Error('unexpected command');
            if (args[0] === '--check')
                return result();
            if (args[0] === '--show-npages')
                return result('4\n');
            if (args[0]?.endsWith('.pdf') && args[1] === '--pages')
                throw new Error('transformation must not run');
            throw new Error('unexpected qpdf arguments');
        });
        await expect(createQpdfPdfExtractPagesAdapter(executor).run({ ...input.context, options: { ranges } }))
            .rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
        expect(vi.mocked(executor).mock.calls.some(([, args]) => args?.[1] === '--pages')).toBe(false);
    });
    it('preserves timeout and removes a partial output', async () => {
        const input = await fixture();
        const executor = vi.fn(async (command, args = []) => {
            if (command === 'qpdf' && args[0] === '--check')
                return result();
            if (command === 'qpdf' && args[0] === '--show-npages')
                return result('4\n');
            if (command === 'qpdf' && args[0]?.endsWith('.pdf') && args[1] === '--pages') {
                const output = args.at(-1);
                if (output !== undefined)
                    await writeFile(output, Buffer.from('%PDF-1.7\npartial\n'));
                throw new AppError(ErrorCode.TIMEOUT, 'timeout');
            }
            throw new Error('unexpected qpdf arguments');
        });
        await expect(createQpdfPdfExtractPagesAdapter(executor).run(input.context)).rejects.toMatchObject({ code: ErrorCode.TIMEOUT });
        await expect(stat(join(input.workDir, 'Laporan-extracted.pdf'))).rejects.toThrow();
    });
});
