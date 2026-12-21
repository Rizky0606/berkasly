import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogger, ErrorCode } from '../../index.js';
import { createQpdfPdfRotateAdapter, pdfRotateOptionsSchema } from './pdf-rotate.js';
const roots = [];
const PDF_MIME = 'application/pdf';
function result(stdout = '', stderr = '', exitCode = 0) {
    return { stdout, stderr, exitCode, signal: null };
}
async function fixture() {
    const root = await mkdtemp(join(tmpdir(), 'berkasly-pdf-rotate-'));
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
            options: pdfRotateOptionsSchema.parse({ angle: 90, ranges: '1-2' }),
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
describe('QPDF PDF rotate adapter', () => {
    it('rotates selected pages and verifies page rotations through pdfinfo', async () => {
        const input = await fixture();
        const executor = vi.fn(async (command, args = []) => {
            if (command === 'qpdf') {
                if (args[0] === '--check')
                    return result();
                if (args[0] === '--show-npages')
                    return result('3\n');
                if (args[0]?.endsWith('.pdf') && args[1]?.startsWith('--rotate=')) {
                    const output = args.at(-1);
                    if (output !== undefined)
                        await writeFile(output, Buffer.from('%PDF-1.7\nrotated\n'));
                    return result();
                }
            }
            if (command === 'pdfinfo') {
                const output = args.at(-1)?.includes('rotated.pdf') === true;
                return result(output ? 'Page 1 rot: 90\nPage 2 rot: 90\nPage 3 rot: 0\n' : 'Page 1 rot: 0\nPage 2 rot: 0\nPage 3 rot: 0\n');
            }
            throw new Error('unexpected engine arguments');
        });
        const output = await createQpdfPdfRotateAdapter(executor).run(input.context);
        expect(output.outputs[0]).toMatchObject({ mime: PDF_MIME, suggestedName: 'Laporan-rotated.pdf' });
        expect(vi.mocked(executor).mock.calls.some(([command, args]) => command === 'qpdf' && args?.[1] === '--rotate=+90:1-2')).toBe(true);
        await expect(stat(output.outputs[0]?.path ?? '')).resolves.toMatchObject({ size: expect.any(Number) });
    });
    it('rejects missing rotation metadata instead of accepting an unverified output', async () => {
        const input = await fixture();
        const executor = vi.fn(async (command, args = []) => {
            if (command === 'qpdf') {
                if (args[0] === '--check')
                    return result();
                if (args[0] === '--show-npages')
                    return result('3\n');
                if (args[0]?.endsWith('.pdf') && args[1]?.startsWith('--rotate=')) {
                    const output = args.at(-1);
                    if (output !== undefined)
                        await writeFile(output, Buffer.from('%PDF-1.7\nrotated\n'));
                    return result();
                }
            }
            if (command === 'pdfinfo')
                return result('');
            throw new Error('unexpected engine arguments');
        });
        await expect(createQpdfPdfRotateAdapter(executor).run(input.context)).rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });
    });
});
