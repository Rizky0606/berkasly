import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogger, ErrorCode } from '../../index.js';
import { pdfCompressOptionsSchema } from '../../contracts/operations/pdf-compress.js';
import { AppError } from '../../errors.js';
import { createGhostscriptPdfCompressAdapter } from './pdf-compress.js';
const roots = [];
const PDF_MIME = 'application/pdf';
function result(stdout = '', stderr = '', exitCode = 0) {
    return { stdout, stderr, exitCode, signal: null };
}
async function makeContext(options, signal = new AbortController().signal) {
    const root = await mkdtemp(join(tmpdir(), 'berkasly-pdf-compress-'));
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
                    originalName: 'laporan asli.pdf'
                }],
            options,
            signal,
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
function executorWithCandidate(size, pages = '2') {
    return vi.fn(async (command, args = []) => {
        if (command === 'pdfinfo')
            return result('Encrypted: no\n');
        if (command === 'qpdf' && args[0] === '--warning-exit-0' && args[1] === '--check')
            return result();
        if (command === 'qpdf' && args[0] === '--show-npages')
            return result(`${pages}\n`);
        if (command === 'gs') {
            const outputArg = args.find((arg) => arg.startsWith('-sOutputFile='));
            if (outputArg === undefined)
                throw new Error('missing output argument');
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
describe('pdf compression options', () => {
    it('defaults to recommended and requires dpi only for custom', () => {
        expect(pdfCompressOptionsSchema.parse({})).toEqual({ preset: 'recommended' });
        expect(pdfCompressOptionsSchema.parse({ preset: 'custom', dpi: 120 })).toEqual({ preset: 'custom', dpi: 120 });
        expect(() => pdfCompressOptionsSchema.parse({ preset: 'custom' })).toThrow();
        expect(pdfCompressOptionsSchema.parse({ preset: 'recommended', dpi: 120 })).toEqual({ preset: 'recommended', dpi: 120 });
        expect(() => pdfCompressOptionsSchema.parse({ preset: 'custom', dpi: 49 })).toThrow();
        expect(() => pdfCompressOptionsSchema.parse({ unexpected: true })).toThrow();
    });
});
describe('Ghostscript PDF compression adapter', () => {
    it('uses safe argument arrays and custom resolution settings', async () => {
        const input = await makeContext({ preset: 'custom', dpi: 120 });
        const executor = executorWithCandidate(5);
        const adapter = createGhostscriptPdfCompressAdapter(executor);
        const output = await adapter.run(input.context);
        const gsCall = vi.mocked(executor).mock.calls.find(([command]) => command === 'gs');
        expect(gsCall).toBeDefined();
        expect(gsCall?.[1]).toEqual([
            '-sDEVICE=pdfwrite',
            '-dCompatibilityLevel=1.4',
            '-dNOPAUSE',
            '-dBATCH',
            '-dQUIET',
            '-dSAFER',
            expect.stringMatching(/^-sOutputFile=.*\.pdf$/u),
            '-dPDFSETTINGS=/default',
            '-dColorImageResolution=120',
            '-dGrayImageResolution=120',
            '-dMonoImageResolution=120',
            '-dDownsampleColorImages=true',
            '-dDownsampleGrayImages=true',
            '-dDownsampleMonoImages=true',
            input.inputPath
        ]);
        expect(gsCall?.[2]).toMatchObject({ cwd: input.context.workDir, timeoutMs: 180_000, signal: input.context.signal });
        expect(output.outputs[0]).toMatchObject({ mime: PDF_MIME, suggestedName: 'laporan asli.pdf' });
        expect(output.metrics).toMatchObject({ inputBytes: input.context.inputs[0]?.sizeBytes, outputBytes: 5, preset: 'custom', dpi: 120 });
    });
    it('copies the original to a new output when compression does not reduce size', async () => {
        const input = await makeContext({ preset: 'recommended' });
        const original = await readFile(input.inputPath);
        const executor = executorWithCandidate(original.byteLength + 10);
        const output = await createGhostscriptPdfCompressAdapter(executor).run(input.context);
        const descriptor = output.outputs[0];
        expect(descriptor).toBeDefined();
        if (descriptor === undefined)
            throw new Error('missing output');
        expect(await readFile(descriptor.path)).toEqual(original);
        expect(output.warnings).toEqual([expect.objectContaining({ code: 'NO_SIZE_REDUCTION' })]);
        expect(output.metrics?.outputBytes).toBe(original.byteLength);
    });
    it('maps encrypted PDFs reported by pdfinfo and Ghostscript to PASSWORD_PROTECTED', async () => {
        const input = await makeContext({ preset: 'extreme' });
        const pdfinfoEncrypted = vi.fn(async (command) => {
            if (command === 'pdfinfo')
                return result('Encrypted: yes\n');
            return result();
        });
        await expect(createGhostscriptPdfCompressAdapter(pdfinfoEncrypted).run(input.context))
            .rejects.toMatchObject({ code: ErrorCode.PASSWORD_PROTECTED });
        expect(vi.mocked(pdfinfoEncrypted).mock.calls.some(([command]) => command === 'gs')).toBe(false);
        const gsEncrypted = vi.fn(async (command, args = []) => {
            if (command === 'pdfinfo')
                return result('Encrypted: no\n');
            if (command === 'qpdf' && args[0] === '--warning-exit-0' && args[1] === '--check')
                return result();
            if (command === 'qpdf' && args[0] === '--show-npages')
                return result('1\n');
            if (command === 'gs')
                return result('', 'Error: PDF password required', 1);
            throw new Error('unexpected command');
        });
        await expect(createGhostscriptPdfCompressAdapter(gsEncrypted).run(input.context))
            .rejects.toMatchObject({ code: ErrorCode.PASSWORD_PROTECTED });
    });
    it('preserves timeout and cancellation errors and removes partial output', async () => {
        const input = await makeContext({ preset: 'high' });
        const timeoutExecutor = vi.fn(async (command, args = []) => {
            if (command === 'pdfinfo')
                return result('Encrypted: no\n');
            if (command === 'qpdf' && args[0] === '--warning-exit-0' && args[1] === '--check')
                return result();
            if (command === 'qpdf' && args[0] === '--show-npages')
                return result('1\n');
            if (command === 'gs')
                throw new AppError(ErrorCode.TIMEOUT, 'Engine melebihi batas waktu.');
            throw new Error('unexpected command');
        });
        await expect(createGhostscriptPdfCompressAdapter(timeoutExecutor).run(input.context))
            .rejects.toMatchObject({ code: ErrorCode.TIMEOUT });
        const cancelController = new AbortController();
        const cancelInput = await makeContext({ preset: 'high' }, cancelController.signal);
        const cancelExecutor = vi.fn(async (command, args = []) => {
            if (command === 'pdfinfo')
                return result('Encrypted: no\n');
            if (command === 'qpdf' && args[0] === '--warning-exit-0' && args[1] === '--check')
                return result();
            if (command === 'qpdf' && args[0] === '--show-npages')
                return result('1\n');
            if (command === 'gs') {
                cancelController.abort();
                throw new AppError(ErrorCode.CANCELLED, 'Pekerjaan dibatalkan.');
            }
            throw new Error('unexpected command');
        });
        await expect(createGhostscriptPdfCompressAdapter(cancelExecutor).run(cancelInput.context))
            .rejects.toMatchObject({ code: ErrorCode.CANCELLED });
    });
});
