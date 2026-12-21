import { copyFile, mkdir, rm, stat } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { safeExec } from '../../exec/safe-exec.js';
import { pdfCompressOptionsSchema } from '../../contracts/operations/pdf-compress.js';
import { AppError, ErrorCode } from '../../errors.js';
const PDF_MIME = 'application/pdf';
const GS_TIMEOUT_MS = 180_000;
const QPDF_TIMEOUT_MS = 10_000;
const PDFINFO_TIMEOUT_MS = 10_000;
const MAX_ENGINE_OUTPUT_BYTES = 64 * 1024;
const PRESET_FOR_OPTIONS = {
    extreme: '/screen',
    recommended: '/ebook',
    high: '/printer'
};
function error(code) {
    const messages = {
        [ErrorCode.TYPE_MISMATCH]: 'Format file tidak cocok dengan operasi yang dipilih.',
        [ErrorCode.UNSUPPORTED_TYPE]: 'Operasi atau format file tidak didukung.',
        [ErrorCode.CORRUPT_FILE]: 'File rusak atau tidak dapat dibaca.',
        [ErrorCode.PASSWORD_PROTECTED]: 'File terlindungi kata sandi.',
        [ErrorCode.ENGINE_FAILED]: 'Engine gagal memproses file.',
        [ErrorCode.OUTPUT_INVALID]: 'Output hasil proses tidak valid.'
    };
    return new AppError(code, messages[code] ?? 'Terjadi kesalahan internal.');
}
function cancelled() {
    return new AppError(ErrorCode.CANCELLED, 'Pekerjaan dibatalkan.');
}
function isPasswordMessage(value) {
    return typeof value === 'string' && /password|encrypt(?:ed|ion)?|protect(?:ed|ion)?/iu.test(value);
}
function isPreservedEngineError(value) {
    return value instanceof AppError
        && (value.code === ErrorCode.ENGINE_UNAVAILABLE || value.code === ErrorCode.TIMEOUT || value.code === ErrorCode.CANCELLED);
}
function mapCommandError(value, fallback) {
    if (value instanceof AppError)
        return value;
    if (isPasswordMessage(value instanceof Error ? value.message : value))
        return error(ErrorCode.PASSWORD_PROTECTED);
    return error(fallback);
}
function outputName(originalName) {
    const safeName = basename(originalName).replace(/[\u0000-\u001f\u007f\\/]/gu, '').trim();
    const extension = extname(safeName);
    const stem = safeName.slice(0, Math.max(0, safeName.length - extension.length)).trim();
    return `${(stem.length > 0 ? Array.from(stem).slice(0, 240).join('') : 'document')}.pdf`;
}
function executionOptions(signal, timeoutMs, cwd) {
    return {
        cwd,
        signal,
        timeoutMs,
        maxStdoutBytes: MAX_ENGINE_OUTPUT_BYTES,
        maxStderrBytes: MAX_ENGINE_OUTPUT_BYTES
    };
}
async function assertInput(input) {
    try {
        const inputStat = await stat(input.path);
        if (!inputStat.isFile() || inputStat.size <= 0)
            throw error(ErrorCode.CORRUPT_FILE);
        return inputStat.size;
    }
    catch (cause) {
        if (cause instanceof AppError)
            throw cause;
        throw error(ErrorCode.CORRUPT_FILE);
    }
}
async function optionalPasswordPreflight(inputPath, executor, signal, cwd) {
    try {
        const result = await executor('pdfinfo', [inputPath], executionOptions(signal, PDFINFO_TIMEOUT_MS, cwd));
        if (isPasswordMessage(result.stderr) || /encrypted\s*:\s*yes/iu.test(result.stdout)) {
            throw error(ErrorCode.PASSWORD_PROTECTED);
        }
        if (result.exitCode !== 0 && isPasswordMessage(`${result.stdout}\n${result.stderr}`)) {
            throw error(ErrorCode.PASSWORD_PROTECTED);
        }
    }
    catch (cause) {
        if (cause instanceof AppError && cause.code === ErrorCode.PASSWORD_PROTECTED)
            throw cause;
        // pdfinfo is only an early password hint; qpdf remains the authoritative check.
        if (isPreservedEngineError(cause) && cause.code !== ErrorCode.ENGINE_UNAVAILABLE)
            throw cause;
    }
}
async function readPageCount(path, executor, signal, fallback, cwd) {
    try {
        const checked = await executor('qpdf', ['--warning-exit-0', '--check', path], executionOptions(signal, QPDF_TIMEOUT_MS, cwd));

        if (checked.exitCode !== 0) {
            if (isPasswordMessage(`${checked.stdout}\n${checked.stderr}`))
                throw error(ErrorCode.PASSWORD_PROTECTED);
            throw error(fallback);
        }
        const pages = await executor('qpdf', ['--show-npages', path], executionOptions(signal, QPDF_TIMEOUT_MS, cwd));
        if (pages.exitCode !== 0) {
            if (isPasswordMessage(`${pages.stdout}\n${pages.stderr}`))
                throw error(ErrorCode.PASSWORD_PROTECTED);
            throw error(fallback);
        }
        const pageText = pages.stdout.trim();
        if (!/^[1-9][0-9]*$/u.test(pageText))
            throw error(fallback);
        const pageCount = Number(pageText);
        if (!Number.isSafeInteger(pageCount) || pageCount < 1)
            throw error(fallback);
        return pageCount;
    }
    catch (cause) {
        if (cause instanceof AppError && cause.code === ErrorCode.PASSWORD_PROTECTED)
            throw cause;
        if (isPreservedEngineError(cause))
            throw cause;
        if (cause instanceof AppError && cause.code === ErrorCode.ENGINE_FAILED)
            throw error(fallback);
        throw mapCommandError(cause, fallback);
    }
}
function gsArguments(inputPath, outputPath, options) {
    const preset = options.preset === 'custom' ? '/default' : PRESET_FOR_OPTIONS[options.preset];
    const args = [
        '-sDEVICE=pdfwrite',
        '-dCompatibilityLevel=1.4',
        '-dNOPAUSE',
        '-dBATCH',
        '-dQUIET',
        '-dSAFER',
        `-sOutputFile=${outputPath}`,
        `-dPDFSETTINGS=${preset}`
    ];
    if (options.preset === 'custom') {
        const dpi = String(options.dpi);
        args.push(`-dColorImageResolution=${dpi}`, `-dGrayImageResolution=${dpi}`, `-dMonoImageResolution=${dpi}`, '-dDownsampleColorImages=true', '-dDownsampleGrayImages=true', '-dDownsampleMonoImages=true');
    }
    args.push(inputPath);
    return args;
}
function noSizeReductionWarning(input, inputBytes, outputBytes) {
    return {
        code: 'NO_SIZE_REDUCTION',
        message: 'Hasil kompresi tidak lebih kecil dari file asli; file asli dikembalikan.',
        details: { fileId: input.id, inputBytes, outputBytes }
    };
}
function createAdapter(executor) {
    return {
        id: 'ghostscript.pdf-compress',
        operation: 'pdf.compress',
        resourceClass: 'heavy',
        optionsSchema: pdfCompressOptionsSchema,
        canHandle: (inputs) => inputs.length === 1 && inputs[0] !== undefined && inputs[0].mime === PDF_MIME,
        async run(context) {
            if (context.signal.aborted)
                throw cancelled();
            const input = context.inputs[0];
            if (input === undefined)
                throw error(ErrorCode.TYPE_MISMATCH);
            if (input.mime !== PDF_MIME)
                throw error(ErrorCode.UNSUPPORTED_TYPE);
            const options = pdfCompressOptionsSchema.parse(context.options);
            const inputBytes = await assertInput(input);
            const outputPath = join(context.workDir, `${context.jobId}-${input.id}-compress.pdf`);
            let keepOutput = false;
            const startedAt = Date.now();
            try {
                await mkdir(context.workDir, { recursive: true });
                await context.progress('validating', 'Memvalidasi PDF.');
                await optionalPasswordPreflight(input.path, executor, context.signal, context.workDir);
                const inputPages = await readPageCount(input.path, executor, context.signal, ErrorCode.CORRUPT_FILE, context.workDir);
                if (inputPages > context.limits.maxPdfPages)
                    throw new AppError(ErrorCode.TOO_MANY_PAGES, 'Jumlah halaman melebihi batas yang diizinkan.');
                if (context.signal.aborted)
                    throw cancelled();
                await context.progress('processing', 'Mengompresi PDF.');
                const gsResult = await executor('gs', gsArguments(input.path, outputPath, options), executionOptions(context.signal, GS_TIMEOUT_MS, context.workDir));
                if (gsResult.exitCode !== 0) {
                    if (isPasswordMessage(`${gsResult.stdout}\n${gsResult.stderr}`))
                        throw error(ErrorCode.PASSWORD_PROTECTED);
                    throw error(ErrorCode.ENGINE_FAILED);
                }
                let candidateBytes;
                try {
                    candidateBytes = (await stat(outputPath)).size;
                }
                catch {
                    throw error(ErrorCode.OUTPUT_INVALID);
                }
                if (candidateBytes <= 0)
                    throw error(ErrorCode.OUTPUT_INVALID);
                const warnings = [];
                let outputBytes = candidateBytes;
                if (candidateBytes >= inputBytes) {
                    await rm(outputPath, { force: true });
                    await copyFile(input.path, outputPath);
                    outputBytes = inputBytes;
                    warnings.push(noSizeReductionWarning(input, inputBytes, outputBytes));
                }
                const outputPages = await readPageCount(outputPath, executor, context.signal, ErrorCode.OUTPUT_INVALID, context.workDir);
                if (outputPages !== inputPages)
                    throw error(ErrorCode.OUTPUT_INVALID);
                if (context.signal.aborted)
                    throw cancelled();
                keepOutput = true;
                return {
                    outputs: [{
                            path: outputPath,
                            mime: PDF_MIME,
                            suggestedName: outputName(input.originalName),
                            role: 'OUTPUT'
                        }],
                    warnings,
                    metrics: {
                        inputBytes,
                        outputBytes,
                        durationMs: Math.max(0, Date.now() - startedAt),
                        preset: options.preset,
                        ...(options.dpi === undefined ? {} : { dpi: options.dpi })
                    }
                };
            }
            catch (cause) {
                if (context.signal.aborted)
                    throw cancelled();
                if (isPreservedEngineError(cause))
                    throw cause;
                throw mapCommandError(cause, ErrorCode.ENGINE_FAILED);
            }
            finally {
                if (!keepOutput)
                    await rm(outputPath, { force: true }).catch(() => undefined);
            }
        }
    };
}
export const pdfCompressAdapter = createAdapter(safeExec);
export function createGhostscriptPdfCompressAdapter(executor = safeExec) {
    return executor === safeExec ? pdfCompressAdapter : createAdapter(executor);
}
