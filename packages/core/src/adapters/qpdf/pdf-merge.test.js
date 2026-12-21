import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogger, ErrorCode } from '../../index.js';
import { AppError } from '../../errors.js';
import { createQpdfPdfMergeAdapter, pdfMergeOptionsSchema } from './pdf-merge.js';
const roots = [];
const PDF_MIME = 'application/pdf';
function result(stdout = '', stderr = '', exitCode = 0) {
    return { stdout, stderr, exitCode, signal: null };
}
async function fixture() {
    const root = await mkdtemp(join(tmpdir(), 'berkasly-pdf-merge-'));
    roots.push(root);
    const workDir = join(root, 'work');
    await mkdir(workDir);
    const paths = await Promise.all(['first.pdf', 'second.pdf', 'third.pdf'].map(async (name, index) => {
        const path = join(root, name);
        await writeFile(path, Buffer.alloc(index + 10, 1));
        return path;
    }));
    const inputs = paths.map((path, index) => ({
        id: `id-${index + 1}`,
        path,
        mime: PDF_MIME,
        sizeBytes: index + 10,
        originalName: ['first.pdf', 'second.pdf', 'third.pdf'][index] ?? `file-${index + 1}.pdf`
    }));
    return {
        root,
        workDir,
        paths,
        context: {
            jobId: '11111111-1111-4111-8111-111111111111',
            workDir,
            inputs,
            options: pdfMergeOptionsSchema.parse({}),
            signal: new AbortController().signal,
            limits: {
                maxUploadBytes: 10_000_000,
                maxBatchFiles: 10,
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
function qpdfExecutor(pageCounts) {
    let pageIndex = 0;
    return vi.fn(async (command, args = []) => {
        if (command !== 'qpdf')
            throw new Error(`unexpected command: ${command}`);
        if (args[0] === '--check')
            return result();
        if (args[0] === '--show-npages') {
            const pageCount = pageCounts[pageIndex] ?? pageCounts.at(-1) ?? 1;
            pageIndex += 1;
            return result(`${pageCount}\n`);
        }
        if (args[0] === '--empty') {
            const outputPath = args.at(-1);
            if (outputPath === undefined)
                throw new Error('missing output path');
            await writeFile(outputPath, Buffer.alloc(20, 2));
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
describe('QPDF PDF merge adapter', () => {
    it('requires 2 to 10 PDF inputs and uses supplied ordering in safe argument arrays', async () => {
        const input = await fixture();
        const executor = qpdfExecutor([1, 2, 3, 6]);
        const context = { ...input.context, inputs: input.context.inputs.slice(0, 3) };
        const output = await createQpdfPdfMergeAdapter(executor).run(context);
        const mergeCall = vi.mocked(executor).mock.calls.find(([command, args]) => command === 'qpdf' && args?.[0] === '--empty');
        expect(mergeCall?.[1]).toEqual(['--empty', '--pages', input.paths[0], input.paths[1], input.paths[2], '--', expect.stringMatching(/merged\.pdf$/u)]);
        expect(output.outputs[0]).toMatchObject({ mime: PDF_MIME, suggestedName: 'merged.pdf', role: 'OUTPUT' });
        expect(output.metrics).toMatchObject({ inputCount: 3, pageCount: 6, inputBytes: 33, outputBytes: 20 });
        expect(createQpdfPdfMergeAdapter(executor).canHandle(context.inputs)).toBe(true);
        expect(createQpdfPdfMergeAdapter(executor).canHandle(context.inputs.slice(0, 1))).toBe(false);
    });
    it('enforces total page limit before merge and cleans any output', async () => {
        const input = await fixture();
        const executor = qpdfExecutor([300, 250]);
        const context = { ...input.context, inputs: input.context.inputs.slice(0, 2), limits: { ...input.context.limits, maxPdfPages: 500 } };
        await expect(createQpdfPdfMergeAdapter(executor).run(context)).rejects.toMatchObject({ code: ErrorCode.TOO_MANY_PAGES });
        expect(vi.mocked(executor).mock.calls.some(([command, args]) => command === 'qpdf' && args?.[0] === '--empty')).toBe(false);
        await expect(stat(join(input.workDir, 'merged.pdf'))).rejects.toThrow();
    });
    it('maps corrupt input errors with only the sanitized original filename', async () => {
        const input = await fixture();
        const corruptExecutor = vi.fn(async (command, args = []) => {
            if (command === 'qpdf' && args[0] === '--check')
                return result('bad', 'malformed PDF', 1);
            throw new Error('unexpected command');
        });
        const context = {
            ...input.context,
            inputs: input.context.inputs.slice(0, 2).map((item, index) => index === 0
                ? { ...item, path: '/private/secret/first.pdf', originalName: '../first.pdf' }
                : item)
        };
        const failure = await createQpdfPdfMergeAdapter(corruptExecutor).run(context).catch((error) => error);
        expect(failure).toMatchObject({ code: ErrorCode.CORRUPT_FILE, message: 'File first.pdf rusak atau tidak dapat dibaca.', details: { fileName: 'first.pdf' } });
        expect(String(failure)).not.toContain('/private/secret');
    });
    it('maps password-protected input errors with a sanitized filename', async () => {
        const input = await fixture();
        const passwordExecutor = vi.fn(async (command, args = []) => {
            if (command === 'qpdf' && args[0] === '--check')
                return result('', 'invalid password for encrypted file', 1);
            throw new Error('unexpected command');
        });
        const context = {
            ...input.context,
            inputs: input.context.inputs.slice(0, 2).map((item, index) => index === 0
                ? { ...item, originalName: 'secret\\protected.pdf' }
                : item)
        };
        await expect(createQpdfPdfMergeAdapter(passwordExecutor).run(context)).rejects.toMatchObject({
            code: ErrorCode.PASSWORD_PROTECTED,
            message: 'File protected.pdf terlindungi kata sandi.', details: { fileName: 'protected.pdf' }
        });
    });
    it('rejects output page mismatch and removes the partial output', async () => {
        const input = await fixture();
        const executor = qpdfExecutor([1, 2, 99]);
        const context = { ...input.context, inputs: input.context.inputs.slice(0, 2) };
        await expect(createQpdfPdfMergeAdapter(executor).run(context)).rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });
        await expect(stat(join(input.workDir, 'merged.pdf'))).rejects.toThrow();
    });
    it('preserves timeout and cancellation errors while cleaning output', async () => {
        const input = await fixture();
        const executor = vi.fn(async (command, args = []) => {
            if (command === 'qpdf' && args[0] === '--check')
                return result();
            if (command === 'qpdf' && args[0] === '--show-npages')
                return result('1\n');
            if (command === 'qpdf' && args[0] === '--empty') {
                const outputPath = args.at(-1);
                if (outputPath !== undefined)
                    await writeFile(outputPath, Buffer.alloc(2));
                throw new AppError(ErrorCode.TIMEOUT, 'Engine melebihi batas waktu.');
            }
            throw new Error('unexpected command');
        });
        const context = { ...input.context, inputs: input.context.inputs.slice(0, 2) };
        await expect(createQpdfPdfMergeAdapter(executor).run(context)).rejects.toMatchObject({ code: ErrorCode.TIMEOUT });
        await expect(stat(join(input.workDir, 'merged.pdf'))).rejects.toThrow();
    });
});
