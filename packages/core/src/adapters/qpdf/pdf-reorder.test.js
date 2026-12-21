import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogger, ErrorCode } from '../../index.js';
import { AppError } from '../../errors.js';
import { createQpdfPdfReorderAdapter, pdfReorderOptionsSchema } from './pdf-reorder.js';
const roots = [];
const PDF_MIME = 'application/pdf';
function result(stdout = '', stderr = '', exitCode = 0) {
    return { stdout, stderr, exitCode, signal: null };
}
async function fixture() {
    const root = await mkdtemp(join(tmpdir(), 'berkasly-pdf-reorder-'));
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
            options: pdfReorderOptionsSchema.parse({ pages: [{ page: 3 }, { page: 1 }, { page: 2 }] }),
            signal: new AbortController().signal,
            limits: {
                maxUploadBytes: 10_000_000,
                maxBatchFiles: 10,
                maxPdfPages: 10,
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
afterEach(async () => {
    while (roots.length > 0) {
        const root = roots.pop();
        if (root !== undefined)
            await rm(root, { recursive: true, force: true });
    }
});
describe('QPDF PDF reorder adapter', () => {
    it('requires a strict non-empty integer order array', () => {
        expect(pdfReorderOptionsSchema.parse({ pages: [{ page: 3 }] })).toEqual({ pages: [{ page: 3, rotation: 0 }] });
        expect(() => pdfReorderOptionsSchema.parse({ pages: [] })).toThrow();
        expect(() => pdfReorderOptionsSchema.parse({ pages: [{ page: 1.5 }] })).toThrow();
        expect(() => pdfReorderOptionsSchema.parse({ pages: [{ page: 1, rotation: 45 }] })).toThrow();
        expect(() => pdfReorderOptionsSchema.parse({ pages: [{ page: 1 }], extra: true })).toThrow();
    });
    it('validates the PDF, passes a safe page expression, and verifies output pages', async () => {
        const input = await fixture();
        const executor = vi.fn(async (command, args = []) => {
            if (command !== 'qpdf')
                throw new Error('unexpected command');
            if (args[0] === '--check')
                return result();
            if (args[0] === '--show-npages')
                return result('3\n');
            if (args[0] === input.inputPath && args[1] === '--pages') {
                const output = args.at(-1);
                if (output !== undefined)
                    await writeFile(output, Buffer.from('%PDF-1.7\nreordered\n'));
                return result();
            }
            throw new Error('unexpected qpdf arguments');
        });
        const output = await createQpdfPdfReorderAdapter(executor).run(input.context);
        const transformCall = vi.mocked(executor).mock.calls.find(([command, args]) => command === 'qpdf' && args?.[0] === input.inputPath);
        expect(transformCall?.[1]).toEqual([
            input.inputPath,
            '--pages',
            '.',
            '3,1,2',
            '--',
            join(input.workDir, 'Laporan-reordered.pdf')
        ]);
        expect(output.outputs).toEqual([{
                path: join(input.workDir, 'Laporan-reordered.pdf'),
                mime: PDF_MIME,
                suggestedName: 'Laporan-reordered.pdf',
                role: 'OUTPUT'
            }]);
        await expect(stat(join(input.workDir, 'Laporan-reordered.pdf'))).resolves.toMatchObject({ size: expect.any(Number) });
    });
    it('deletes selected pages and applies output-page rotations', async () => {
        const input = await fixture();
        const executor = vi.fn(async (command, args = []) => {
            if (command !== 'qpdf')
                throw new Error('unexpected command');
            if (args[0] === '--check')
                return result();
            if (args[0] === '--show-npages')
                return result(args[1]?.includes('Laporan-reordered.pdf') === true ? '2\n' : '3\n');
            const output = args.at(-1);
            if (args[1] === '--pages' || args.some((arg) => arg.startsWith('--rotate='))) {
                if (output !== undefined)
                    await writeFile(output, Buffer.from('%PDF-1.7\nreordered\n'));
                return result();
            }
            throw new Error('unexpected qpdf arguments');
        });
        const output = await createQpdfPdfReorderAdapter(executor).run({
            ...input.context,
            options: { pages: [{ page: 3, rotation: 90 }, { page: 1, rotation: 0 }] }
        });
        expect(output.outputs[0]?.path).toBe(join(input.workDir, 'Laporan-reordered.pdf'));
        const rotateCall = vi.mocked(executor).mock.calls.find(([, args]) => args?.some((arg) => arg.startsWith('--rotate=')));
        expect(rotateCall?.[1]).toContain('--rotate=+90:1');
        expect(vi.mocked(executor).mock.calls.some(([, args]) => args?.[1] === '--pages' && args.includes('3,1'))).toBe(true);
    });
    it.each([
        [{ page: 1 }, { page: 2 }, { page: 2 }],
        [{ page: 0 }, { page: 1 }],
        [{ page: 1 }, { page: 2 }, { page: 4 }],
        [{ page: 1 }, { page: 2 }, { page: 3 }, { page: 4 }]
    ])('rejects invalid page selection %j before transformation', async (...pages) => {
        const input = await fixture();
        const executor = vi.fn(async (command, args = []) => {
            if (command !== 'qpdf')
                throw new Error('unexpected command');
            if (args[0] === '--check')
                return result();
            if (args[0] === '--show-npages')
                return result('3\n');
            if (args[1] === '--pages')
                throw new Error('transformation must not run');
            throw new Error('unexpected qpdf arguments');
        });
        await expect(createQpdfPdfReorderAdapter(executor).run({
            ...input.context,
            options: { pages }
        })).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
        expect(vi.mocked(executor).mock.calls.some(([, args]) => args?.[1] === '--pages')).toBe(false);
    });
    it('rejects PDFs over maxPdfPages before transformation', async () => {
        const input = await fixture();
        const executor = vi.fn(async (command, args = []) => {
            if (command === 'qpdf' && args[0] === '--check')
                return result();
            if (command === 'qpdf' && args[0] === '--show-npages')
                return result('11\n');
            if (command === 'qpdf' && args[1] === '--pages')
                throw new Error('transformation must not run');
            throw new Error('unexpected qpdf arguments');
        });
        await expect(createQpdfPdfReorderAdapter(executor).run(input.context)).rejects.toMatchObject({ code: ErrorCode.TOO_MANY_PAGES });
        expect(vi.mocked(executor).mock.calls.some(([, args]) => args?.[1] === '--pages')).toBe(false);
    });
    it('removes a partial output when output verification fails', async () => {
        const input = await fixture();
        const executor = vi.fn(async (command, args = []) => {
            if (command === 'qpdf' && args[0] === '--check' && args[1] === input.inputPath)
                return result();
            if (command === 'qpdf' && args[0] === '--show-npages' && args[1] === input.inputPath)
                return result('3\n');
            if (command === 'qpdf' && args[1] === '--pages') {
                const output = args.at(-1);
                if (output !== undefined)
                    await writeFile(output, Buffer.from('%PDF-1.7\npartial\n'));
                return result();
            }
            if (command === 'qpdf' && args[0] === '--check')
                return result('', 'invalid output', 2);
            throw new Error('unexpected qpdf arguments');
        });
        await expect(createQpdfPdfReorderAdapter(executor).run(input.context)).rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });
        await expect(stat(join(input.workDir, 'Laporan-reordered.pdf'))).rejects.toThrow();
    });
    it('preserves timeout errors and cleans output', async () => {
        const input = await fixture();
        const executor = vi.fn(async (command, args = []) => {
            if (command === 'qpdf' && args[0] === '--check')
                return result();
            if (command === 'qpdf' && args[0] === '--show-npages')
                return result('3\n');
            if (command === 'qpdf' && args[1] === '--pages') {
                const output = args.at(-1);
                if (output !== undefined)
                    await writeFile(output, Buffer.from('%PDF-1.7\npartial\n'));
                throw new AppError(ErrorCode.TIMEOUT, 'timeout');
            }
            throw new Error('unexpected qpdf arguments');
        });
        await expect(createQpdfPdfReorderAdapter(executor).run(input.context)).rejects.toMatchObject({ code: ErrorCode.TIMEOUT });
        await expect(stat(join(input.workDir, 'Laporan-reordered.pdf'))).rejects.toThrow();
    });
});
