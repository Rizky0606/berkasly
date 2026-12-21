import { mkdir, rm, stat } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { safeExec } from '../../exec/safe-exec.js';
import { pdfRotateOptionsSchema } from '../../contracts/operations/pdf-rotate.js';
import { AppError, ErrorCode } from '../../errors.js';
import { parsePdfPageRanges } from './pdf-page-ranges.js';
const PDF_MIME = 'application/pdf';
const QPDF_TIMEOUT_MS = 60_000;
const PDFINFO_TIMEOUT_MS = 10_000;
const MAX_ENGINE_OUTPUT_BYTES = 64 * 1024;
function message(code) {
    const messages = {
        [ErrorCode.TYPE_MISMATCH]: 'Format file tidak cocok dengan operasi yang dipilih.',
        [ErrorCode.UNSUPPORTED_TYPE]: 'Operasi atau format file tidak didukung.',
        [ErrorCode.CORRUPT_FILE]: 'File rusak atau tidak dapat dibaca.',
        [ErrorCode.PASSWORD_PROTECTED]: 'File terlindungi kata sandi.',
        [ErrorCode.ENGINE_FAILED]: 'Engine gagal memproses file.',
        [ErrorCode.OUTPUT_INVALID]: 'Output hasil proses tidak valid.',
        [ErrorCode.VALIDATION_FAILED]: 'Rentang halaman PDF tidak valid.',
        [ErrorCode.TOO_MANY_PAGES]: 'Jumlah halaman melebihi batas yang diizinkan.'
    };
    return messages[code] ?? 'Terjadi kesalahan internal.';
}
function error(code) {
    return new AppError(code, message(code));
}
function cancelled() {
    return new AppError(ErrorCode.CANCELLED, 'Pekerjaan dibatalkan.');
}
function isPasswordMessage(value) {
    return typeof value === 'string' && /password|encrypt(?:ed|ion)?|protect(?:ed|ion)?/iu.test(value);
}
function isPreservedError(value) {
    return value instanceof AppError
        && (value.code === ErrorCode.ENGINE_UNAVAILABLE || value.code === ErrorCode.TIMEOUT || value.code === ErrorCode.CANCELLED);
}
function executionOptions(signal, timeoutMs, cwd) {
    return { cwd, signal, timeoutMs, maxStdoutBytes: MAX_ENGINE_OUTPUT_BYTES, maxStderrBytes: MAX_ENGINE_OUTPUT_BYTES };
}
function safeStem(originalName) {
    const cleaned = basename(originalName).replace(/[\u0000-\u001f\u007f\\/]/gu, '').trim();
    const extension = extname(cleaned);
    const stem = cleaned.slice(0, Math.max(0, cleaned.length - extension.length)).trim();
    return Array.from(stem.length > 0 ? stem : 'document').slice(0, 240).join('');
}
function inputError(code, input) {
    const fileName = basename(input.originalName).replace(/[\u0000-\u001f\u007f\\/]/gu, '').trim() || 'document.pdf';
    const detail = code === ErrorCode.PASSWORD_PROTECTED ? 'terlindungi kata sandi.' : 'rusak atau tidak dapat dibaca.';
    return new AppError(code, `File ${fileName} ${detail}`, { details: { fileName } });
}
function parsePageCount(result) {
    if (result.exitCode !== 0 || !/^[1-9][0-9]*$/u.test(result.stdout.trim()))
        throw error(ErrorCode.CORRUPT_FILE);
    const pages = Number(result.stdout.trim());
    if (!Number.isSafeInteger(pages) || pages < 1)
        throw error(ErrorCode.CORRUPT_FILE);
    return pages;
}
async function inputSize(input) {
    try {
        const inputStat = await stat(input.path);
        if (!inputStat.isFile() || inputStat.size <= 0)
            throw new Error('invalid input');
    }
    catch {
        throw inputError(ErrorCode.CORRUPT_FILE, input);
    }
}
async function readInputPages(input, executor, context) {
    try {
        const check = await executor('qpdf', ['--check', input.path], executionOptions(context.signal, QPDF_TIMEOUT_MS, context.workDir));
        if (check.exitCode !== 0)
            throw inputError(isPasswordMessage(`${check.stdout}\n${check.stderr}`) ? ErrorCode.PASSWORD_PROTECTED : ErrorCode.CORRUPT_FILE, input);
        const pagesResult = await executor('qpdf', ['--show-npages', input.path], executionOptions(context.signal, QPDF_TIMEOUT_MS, context.workDir));
        if (pagesResult.exitCode !== 0 || isPasswordMessage(`${pagesResult.stdout}\n${pagesResult.stderr}`)) {
            throw inputError(isPasswordMessage(`${pagesResult.stdout}\n${pagesResult.stderr}`) ? ErrorCode.PASSWORD_PROTECTED : ErrorCode.CORRUPT_FILE, input);
        }
        try {
            return parsePageCount(pagesResult);
        }
        catch {
            throw inputError(ErrorCode.CORRUPT_FILE, input);
        }
    }
    catch (cause) {
        if (cause instanceof AppError && (cause.code === ErrorCode.PASSWORD_PROTECTED || cause.code === ErrorCode.CORRUPT_FILE))
            throw cause;
        if (isPreservedError(cause))
            throw cause;
        throw inputError(isPasswordMessage(cause instanceof Error ? cause.message : cause) ? ErrorCode.PASSWORD_PROTECTED : ErrorCode.CORRUPT_FILE, input);
    }
}
function parseRotations(stdout, pageCount) {
    const rotations = new Map();
    const pageLines = /^\s*Page\s+(\d+).*?\brot(?:ation)?\s*:\s*(-?\d+)/gimu;
    let match;
    while ((match = pageLines.exec(stdout)) !== null) {
        const page = Number(match[1]);
        const rotation = Number(match[2]);
        if (Number.isSafeInteger(page) && Number.isSafeInteger(rotation))
            rotations.set(page, ((rotation % 360) + 360) % 360);
    }
    if (rotations.size > 0)
        return rotations;
    const unnumbered = /^\s*Page\s+rot\s*:\s*(-?\d+)/gimu;
    const values = [];
    while ((match = unnumbered.exec(stdout)) !== null) {
        const rotation = Number(match[1]);
        if (Number.isSafeInteger(rotation))
            values.push(((rotation % 360) + 360) % 360);
    }
    if (values.length === 1) {
        const rotation = values[0];
        if (rotation !== undefined)
            for (let page = 1; page <= pageCount; page += 1)
                rotations.set(page, rotation);
    }
    else {
        for (const [index, rotation] of values.entries()) {
            if (index < pageCount)
                rotations.set(index + 1, rotation);
        }
    }
    return rotations;
}
async function readRotations(path, pageCount, executor, context) {
    const result = await executor('pdfinfo', ['-f', '1', '-l', String(pageCount), path], executionOptions(context.signal, PDFINFO_TIMEOUT_MS, context.workDir));
    if (result.exitCode !== 0) {
        if (isPasswordMessage(`${result.stdout}\n${result.stderr}`))
            throw error(ErrorCode.PASSWORD_PROTECTED);
        throw error(ErrorCode.OUTPUT_INVALID);
    }
    return parseRotations(result.stdout, pageCount);
}
async function outputPages(outputPath, executor, context) {
    const check = await executor('qpdf', ['--check', outputPath], executionOptions(context.signal, QPDF_TIMEOUT_MS, context.workDir));
    if (check.exitCode !== 0)
        throw error(ErrorCode.OUTPUT_INVALID);
    const pagesResult = await executor('qpdf', ['--show-npages', outputPath], executionOptions(context.signal, QPDF_TIMEOUT_MS, context.workDir));
    try {
        return parsePageCount(pagesResult);
    }
    catch {
        throw error(ErrorCode.OUTPUT_INVALID);
    }
}
function selectedPages(options, pageCount) {
    if (options.ranges === undefined || options.ranges === 'all') {
        const pages = Array.from({ length: pageCount }, (_, index) => index + 1);
        return { expression: 'all', pages, count: pageCount };
    }
    return parsePdfPageRanges(options.ranges, pageCount);
}
function createAdapter(executor) {
    return {
        id: 'qpdf.pdf-rotate',
        operation: 'pdf.rotate',
        resourceClass: 'light',
        optionsSchema: pdfRotateOptionsSchema,
        canHandle: (inputs) => inputs.length === 1 && inputs[0] !== undefined && inputs[0].mime === PDF_MIME,
        async run(context) {
            if (context.signal.aborted)
                throw cancelled();
            const input = context.inputs[0];
            if (input === undefined)
                throw error(ErrorCode.TYPE_MISMATCH);
            if (input.mime !== PDF_MIME)
                throw error(ErrorCode.UNSUPPORTED_TYPE);
            let options;
            try {
                options = pdfRotateOptionsSchema.parse(context.options);
            }
            catch {
                throw error(ErrorCode.VALIDATION_FAILED);
            }
            const outputPath = join(context.workDir, `${safeStem(input.originalName)}-rotated.pdf`);
            let keepOutput = false;
            try {
                await mkdir(context.workDir, { recursive: true });
                await context.progress('validating', 'Memvalidasi PDF.');
                await inputSize(input);
                const pageCount = await readInputPages(input, executor, context);
                if (pageCount > context.limits.maxPdfPages)
                    throw error(ErrorCode.TOO_MANY_PAGES);
                let selection;
                try {
                    selection = selectedPages(options, pageCount);
                }
                catch {
                    throw error(ErrorCode.VALIDATION_FAILED);
                }
                const inputRotations = await readRotations(input.path, pageCount, executor, context);
                for (const page of selection.pages)
                    if (!inputRotations.has(page))
                        throw error(ErrorCode.OUTPUT_INVALID);
                if (context.signal.aborted)
                    throw cancelled();
                await context.progress('processing', 'Memutar halaman PDF.');
                const rotateOption = selection.expression === 'all' ? `--rotate=+${options.angle}` : `--rotate=+${options.angle}:${selection.expression}`;
                const transformed = await executor('qpdf', [input.path, rotateOption, '--', outputPath], executionOptions(context.signal, QPDF_TIMEOUT_MS, context.workDir));
                if (transformed.exitCode !== 0) {
                    if (isPasswordMessage(`${transformed.stdout}\n${transformed.stderr}`))
                        throw error(ErrorCode.PASSWORD_PROTECTED);
                    throw error(ErrorCode.ENGINE_FAILED);
                }
                await context.progress('verifying', 'Memverifikasi hasil PDF.');
                const outputStat = await stat(outputPath).catch(() => undefined);
                if (outputStat === undefined || !outputStat.isFile() || outputStat.size <= 0)
                    throw error(ErrorCode.OUTPUT_INVALID);
                const outputPagesCount = await outputPages(outputPath, executor, context);
                if (outputPagesCount !== pageCount)
                    throw error(ErrorCode.OUTPUT_INVALID);
                const outputRotations = await readRotations(outputPath, pageCount, executor, context);
                for (let index = 0; index < selection.pages.length; index += 1) {
                    const sourcePage = selection.pages[index];
                    if (sourcePage === undefined)
                        throw error(ErrorCode.OUTPUT_INVALID);
                    const outputPage = sourcePage;
                    const sourceRotation = inputRotations.get(sourcePage);
                    const actualRotation = outputRotations.get(outputPage);
                    if (sourceRotation === undefined || actualRotation === undefined
                        || actualRotation !== (sourceRotation + options.angle) % 360)
                        throw error(ErrorCode.OUTPUT_INVALID);
                }
                if (context.signal.aborted)
                    throw cancelled();
                keepOutput = true;
                return { outputs: [{ path: outputPath, mime: PDF_MIME, suggestedName: `${safeStem(input.originalName)}-rotated.pdf`, role: 'OUTPUT' }], warnings: [] };
            }
            catch (cause) {
                if (context.signal.aborted)
                    throw cancelled();
                if (isPreservedError(cause))
                    throw cause;
                if (cause instanceof AppError)
                    throw cause;
                throw error(ErrorCode.ENGINE_FAILED);
            }
            finally {
                if (!keepOutput)
                    await rm(outputPath, { force: true }).catch(() => undefined);
            }
        }
    };
}
export { pdfRotateOptionsSchema };
export const pdfRotateAdapter = createAdapter(safeExec);
export function createQpdfPdfRotateAdapter(executor = safeExec) {
    return executor === safeExec ? pdfRotateAdapter : createAdapter(executor);
}
