import { mkdir, rm, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { safeExec } from '../../exec/safe-exec.js';
import { pdfMergeOptionsSchema } from '../../contracts/operations/pdf-merge.js';
import { AppError, ErrorCode } from '../../errors.js';
const PDF_MIME = 'application/pdf';
const QPDF_TIMEOUT_MS = 60_000;
const MAX_ENGINE_OUTPUT_BYTES = 64 * 1024;
const MIN_INPUTS = 2;
const MAX_INPUTS = 10;
function genericError(code) {
    const messages = {
        [ErrorCode.TYPE_MISMATCH]: 'Jumlah atau format file tidak cocok dengan operasi yang dipilih.',
        [ErrorCode.UNSUPPORTED_TYPE]: 'Operasi atau format file tidak didukung.',
        [ErrorCode.CORRUPT_FILE]: 'File rusak atau tidak dapat dibaca.',
        [ErrorCode.PASSWORD_PROTECTED]: 'File terlindungi kata sandi.',
        [ErrorCode.ENGINE_FAILED]: 'Engine gagal memproses file.',
        [ErrorCode.OUTPUT_INVALID]: 'Output hasil proses tidak valid.',
        [ErrorCode.TOO_MANY_FILES]: 'Jumlah file melebihi batas yang diizinkan.',
        [ErrorCode.TOO_MANY_PAGES]: 'Jumlah halaman melebihi batas yang diizinkan.'
    };
    return new AppError(code, messages[code] ?? 'Terjadi kesalahan internal.');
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
function executionOptions(signal, cwd) {
    return {
        cwd,
        signal,
        timeoutMs: QPDF_TIMEOUT_MS,
        maxStdoutBytes: MAX_ENGINE_OUTPUT_BYTES,
        maxStderrBytes: MAX_ENGINE_OUTPUT_BYTES
    };
}
function safeOriginalName(originalName) {
    const cleaned = basename(originalName).replace(/[\u0000-\u001f\u007f\\/]/gu, '').trim();
    return Array.from(cleaned.length > 0 ? cleaned : 'document.pdf').slice(0, 240).join('');
}
function inputError(code, input) {
    const fileName = safeOriginalName(input.originalName);
    const message = code === ErrorCode.PASSWORD_PROTECTED
        ? `File ${fileName} terlindungi kata sandi.`
        : `File ${fileName} rusak atau tidak dapat dibaca.`;
    return new AppError(code, message, { details: { fileName } });
}
function mapInputFailure(value, input) {
    if (isPreservedError(value))
        return value;
    if (value instanceof AppError && value.code === ErrorCode.PASSWORD_PROTECTED) {
        return inputError(ErrorCode.PASSWORD_PROTECTED, input);
    }
    if (isPasswordMessage(value instanceof Error ? value.message : value)) {
        return inputError(ErrorCode.PASSWORD_PROTECTED, input);
    }
    return inputError(ErrorCode.CORRUPT_FILE, input);
}
function mapOutputFailure(value) {
    if (isPreservedError(value))
        return value;
    if (value instanceof AppError && value.code === ErrorCode.OUTPUT_INVALID)
        return value;
    return genericError(ErrorCode.OUTPUT_INVALID);
}
function parsePageCount(result) {
    if (result.exitCode !== 0)
        throw genericError(ErrorCode.CORRUPT_FILE);
    const value = result.stdout.trim();
    if (!/^[1-9][0-9]*$/u.test(value))
        throw genericError(ErrorCode.CORRUPT_FILE);
    const pages = Number(value);
    if (!Number.isSafeInteger(pages) || pages < 1)
        throw genericError(ErrorCode.CORRUPT_FILE);
    return pages;
}
async function inputSize(input) {
    try {
        const file = await stat(input.path);
        if (!file.isFile() || file.size <= 0)
            throw new Error('invalid input');
        return file.size;
    }
    catch {
        throw inputError(ErrorCode.CORRUPT_FILE, input);
    }
}
async function readInputPages(input, executor, signal, cwd) {
    try {
        const checked = await executor('qpdf', ['--check', input.path], executionOptions(signal, cwd));
        if (checked.exitCode !== 0) {
            if (isPasswordMessage(`${checked.stdout}\n${checked.stderr}`)) {
                throw inputError(ErrorCode.PASSWORD_PROTECTED, input);
            }
            throw inputError(ErrorCode.CORRUPT_FILE, input);
        }
        const pages = await executor('qpdf', ['--show-npages', input.path], executionOptions(signal, cwd));
        if (pages.exitCode !== 0) {
            if (isPasswordMessage(`${pages.stdout}\n${pages.stderr}`)) {
                throw inputError(ErrorCode.PASSWORD_PROTECTED, input);
            }
            throw inputError(ErrorCode.CORRUPT_FILE, input);
        }
        try {
            return parsePageCount(pages);
        }
        catch {
            throw inputError(isPasswordMessage(`${pages.stdout}\n${pages.stderr}`) ? ErrorCode.PASSWORD_PROTECTED : ErrorCode.CORRUPT_FILE, input);
        }
    }
    catch (cause) {
        if (cause instanceof AppError && cause.details?.fileName !== undefined)
            throw cause;
        throw mapInputFailure(cause, input);
    }
}
function createAdapter(executor) {
    return {
        id: 'qpdf.pdf-merge',
        operation: 'pdf.merge',
        resourceClass: 'light',
        optionsSchema: pdfMergeOptionsSchema,
        canHandle: (inputs) => inputs.length >= MIN_INPUTS
            && inputs.length <= MAX_INPUTS
            && inputs.every((input) => input.mime === PDF_MIME),
        async run(context) {
            if (context.signal.aborted)
                throw cancelled();
            if (context.inputs.length < MIN_INPUTS)
                throw genericError(ErrorCode.TYPE_MISMATCH);
            if (context.inputs.length > MAX_INPUTS)
                throw genericError(ErrorCode.TOO_MANY_FILES);
            if (context.inputs.some((input) => input.mime !== PDF_MIME))
                throw genericError(ErrorCode.UNSUPPORTED_TYPE);
            pdfMergeOptionsSchema.parse(context.options);
            const outputPath = join(context.workDir, 'merged.pdf');
            let keepOutput = false;
            const startedAt = Date.now();
            try {
                await mkdir(context.workDir, { recursive: true });
                await context.progress('validating', 'Memvalidasi PDF.');
                const inputBytes = await Promise.all(context.inputs.map((input) => inputSize(input)));
                const inputPages = [];
                for (const input of context.inputs) {
                    if (context.signal.aborted)
                        throw cancelled();
                    inputPages.push(await readInputPages(input, executor, context.signal, context.workDir));
                }
                const pageCount = inputPages.reduce((total, pages) => total + pages, 0);
                if (pageCount > context.limits.maxPdfPages)
                    throw genericError(ErrorCode.TOO_MANY_PAGES);
                if (context.signal.aborted)
                    throw cancelled();
                await context.progress('processing', 'Menggabungkan PDF.');
                const mergeResult = await executor('qpdf', ['--empty', '--pages', ...context.inputs.map((input) => input.path), '--', outputPath], executionOptions(context.signal, context.workDir));
                if (mergeResult.exitCode !== 0) {
                    if (isPasswordMessage(`${mergeResult.stdout}\n${mergeResult.stderr}`)) {
                        throw genericError(ErrorCode.PASSWORD_PROTECTED);
                    }
                    throw genericError(ErrorCode.ENGINE_FAILED);
                }
                if (context.signal.aborted)
                    throw cancelled();
                await context.progress('verifying', 'Memverifikasi hasil PDF.');
                const outputCheck = await executor('qpdf', ['--check', outputPath], executionOptions(context.signal, context.workDir));
                if (outputCheck.exitCode !== 0)
                    throw genericError(ErrorCode.OUTPUT_INVALID);
                const outputPagesResult = await executor('qpdf', ['--show-npages', outputPath], executionOptions(context.signal, context.workDir));
                let outputPages;
                try {
                    outputPages = parsePageCount(outputPagesResult);
                }
                catch {
                    throw genericError(ErrorCode.OUTPUT_INVALID);
                }
                if (outputPages !== pageCount)
                    throw genericError(ErrorCode.OUTPUT_INVALID);
                let outputBytes;
                try {
                    const outputStat = await stat(outputPath);
                    if (!outputStat.isFile() || outputStat.size <= 0)
                        throw new Error('invalid output');
                    outputBytes = outputStat.size;
                }
                catch {
                    throw genericError(ErrorCode.OUTPUT_INVALID);
                }
                if (context.signal.aborted)
                    throw cancelled();
                keepOutput = true;
                return {
                    outputs: [{ path: outputPath, mime: PDF_MIME, suggestedName: 'merged.pdf', role: 'OUTPUT' }],
                    warnings: [],
                    metrics: {
                        inputCount: context.inputs.length,
                        pageCount,
                        inputBytes: inputBytes.reduce((total, bytes) => total + bytes, 0),
                        outputBytes,
                        durationMs: Math.max(0, Date.now() - startedAt)
                    }
                };
            }
            catch (cause) {
                if (context.signal.aborted)
                    throw cancelled();
                if (isPreservedError(cause))
                    throw cause;
                if (cause instanceof AppError) {
                    if (cause.code === ErrorCode.CORRUPT_FILE || cause.code === ErrorCode.PASSWORD_PROTECTED)
                        throw cause;
                    throw cause;
                }
                throw mapOutputFailure(cause);
            }
            finally {
                if (!keepOutput)
                    await rm(outputPath, { force: true }).catch(() => undefined);
            }
        }
    };
}
export { pdfMergeOptionsSchema };
export const pdfMergeAdapter = createAdapter(safeExec);
export function createQpdfPdfMergeAdapter(executor = safeExec) {
    return executor === safeExec ? pdfMergeAdapter : createAdapter(executor);
}
