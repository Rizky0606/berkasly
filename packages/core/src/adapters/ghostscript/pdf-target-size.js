import { copyFile, mkdir, rm, stat } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { safeExec } from '../../exec/safe-exec.js';
import { pdfTargetSizeOptionsSchema } from '../../contracts/operations/pdf-target-size.js';
import { AppError, ErrorCode } from '../../errors.js';
const PDF_MIME = 'application/pdf';
const GS_TIMEOUT_MS = 240_000;
const QPDF_TIMEOUT_MS = 10_000;
const PDFINFO_TIMEOUT_MS = 10_000;
const MAX_ENGINE_OUTPUT_BYTES = 64 * 1024;
const PRESETS = [
    { strategy: 'printer', setting: '/printer' },
    { strategy: 'ebook', setting: '/ebook' },
    { strategy: 'screen', setting: '/screen' }
];
const CUSTOM_DPIS = [120, 96, 72, 60];
const errorMessages = {
    [ErrorCode.TYPE_MISMATCH]: 'Format file tidak cocok dengan operasi yang dipilih.',
    [ErrorCode.UNSUPPORTED_TYPE]: 'Operasi atau format file tidak didukung.',
    [ErrorCode.CORRUPT_FILE]: 'File rusak atau tidak dapat dibaca.',
    [ErrorCode.PASSWORD_PROTECTED]: 'File terlindungi kata sandi.',
    [ErrorCode.ENGINE_FAILED]: 'Engine gagal memproses file.',
    [ErrorCode.OUTPUT_INVALID]: 'Output hasil proses tidak valid.'
};
function error(code) {
    return new AppError(code, errorMessages[code] ?? 'Terjadi kesalahan internal.');
}
function cancelled() {
    return new AppError(ErrorCode.CANCELLED, 'Pekerjaan dibatalkan.');
}
function isPasswordMessage(value) {
    return typeof value === 'string' && /password|protect(?:ed|ion)?|encryption|encrypted\s+(?:file|document)/iu.test(value);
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
function executionOptions(signal, timeoutMs, cwd) {
    return {
        cwd,
        signal,
        timeoutMs,
        maxStdoutBytes: MAX_ENGINE_OUTPUT_BYTES,
        maxStderrBytes: MAX_ENGINE_OUTPUT_BYTES
    };
}
function safePart(value) {
    const cleaned = basename(value).replace(/[\u0000-\u001f\u007f\\/]/gu, '').trim();
    return cleaned.length > 0 ? cleaned : 'document';
}
function outputName(originalName) {
    const safeName = safePart(originalName);
    const extension = extname(safeName);
    const stem = safeName.slice(0, Math.max(0, safeName.length - extension.length)).trim();
    return `${(stem.length > 0 ? Array.from(stem).slice(0, 240).join('') : 'document')}.pdf`;
}
function targetWarning(input, targetBytes, finalBytes) {
    return {
        code: 'TARGET_NOT_REACHED',
        message: 'Ukuran target tidak tercapai; hasil PDF terkecil yang valid dikembalikan.',
        details: { fileId: input.id, targetBytes, finalBytes }
    };
}
function gsArguments(inputPath, outputPath, setting, dpi) {
    const args = [
        '-sDEVICE=pdfwrite',
        '-dCompatibilityLevel=1.4',
        '-dNOPAUSE',
        '-dBATCH',
        '-dQUIET',
        '-dSAFER',
        `-sOutputFile=${outputPath}`,
        `-dPDFSETTINGS=${setting}`
    ];
    if (dpi !== undefined) {
        const value = String(dpi);
        args.push(`-dColorImageResolution=${value}`, `-dGrayImageResolution=${value}`, `-dMonoImageResolution=${value}`, '-dDownsampleColorImages=true', '-dDownsampleGrayImages=true', '-dDownsampleMonoImages=true');
    }
    args.push(inputPath);
    return args;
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
        const output = `${result.stdout}\n${result.stderr}`;
        if (isPasswordMessage(output) || /encrypted\s*:\s*yes/iu.test(output)) {
            throw error(ErrorCode.PASSWORD_PROTECTED);
        }
    }
    catch (cause) {
        if (cause instanceof AppError && cause.code === ErrorCode.PASSWORD_PROTECTED)
            throw cause;
        // pdfinfo is an optional early hint. qpdf remains authoritative for file validity.
        if (isPreservedEngineError(cause) && cause.code !== ErrorCode.ENGINE_UNAVAILABLE)
            throw cause;
    }
}
async function readPageCount(path, executor, signal, fallback, cwd) {
    try {
        const checked = await executor('qpdf', ['--check', path], executionOptions(signal, QPDF_TIMEOUT_MS, cwd));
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
        if (cause instanceof AppError)
            throw error(fallback);
        throw mapCommandError(cause, fallback);
    }
}
async function candidateBytes(path) {
    try {
        const output = await stat(path);
        if (!output.isFile() || output.size <= 0)
            throw error(ErrorCode.OUTPUT_INVALID);
        return output.size;
    }
    catch (cause) {
        if (cause instanceof AppError)
            throw cause;
        throw error(ErrorCode.OUTPUT_INVALID);
    }
}
function createAdapter(executor) {
    return {
        id: 'ghostscript.pdf-target-size',
        operation: 'compress.target_size',
        resourceClass: 'heavy',
        optionsSchema: pdfTargetSizeOptionsSchema,
        canHandle: (inputs) => inputs.length === 1 && inputs[0] !== undefined && inputs[0].mime === PDF_MIME,
        async run(context) {
            if (context.signal.aborted)
                throw cancelled();
            const input = context.inputs[0];
            if (input === undefined)
                throw error(ErrorCode.TYPE_MISMATCH);
            if (input.mime !== PDF_MIME)
                throw error(ErrorCode.UNSUPPORTED_TYPE);
            const options = pdfTargetSizeOptionsSchema.parse(context.options);
            const inputBytes = await assertInput(input);
            const safeJobId = safePart(context.jobId);
            const safeInputId = safePart(input.id);
            const outputPath = join(context.workDir, `${safeJobId}-${safeInputId}-target-size.pdf`);
            const candidatePaths = [];
            let keepOutput = false;
            const startedAt = Date.now();
            try {
                await mkdir(context.workDir, { recursive: true });
                await context.progress('validating', 'Memvalidasi PDF.');
                await optionalPasswordPreflight(input.path, executor, context.signal, context.workDir);
                const inputPages = await readPageCount(input.path, executor, context.signal, ErrorCode.CORRUPT_FILE, context.workDir);
                if (inputPages > context.limits.maxPdfPages) {
                    throw new AppError(ErrorCode.TOO_MANY_PAGES, 'Jumlah halaman melebihi batas yang diizinkan.');
                }
                if (context.signal.aborted)
                    throw cancelled();
                const candidates = [
                    ...PRESETS.map((preset) => ({ strategy: preset.strategy, setting: preset.setting, dpi: undefined })),
                    ...CUSTOM_DPIS.map((dpi) => ({ strategy: `custom-${String(dpi)}`, setting: '/default', dpi }))
                ].slice(0, options.maxAttempts);
                let selected;
                let smallest;
                let attempts = 0;
                await context.progress('processing', 'Mengompresi PDF hingga ukuran target.');
                for (const candidate of candidates) {
                    if (context.signal.aborted)
                        throw cancelled();
                    const candidatePath = join(context.workDir, `${safeJobId}-${safeInputId}-target-${String(attempts + 1)}.pdf`);
                    candidatePaths.push(candidatePath);
                    const gsResult = await executor('gs', gsArguments(input.path, candidatePath, candidate.setting, candidate.dpi), executionOptions(context.signal, GS_TIMEOUT_MS, context.workDir));
                    attempts += 1;
                    if (gsResult.exitCode !== 0) {
                        if (isPasswordMessage(`${gsResult.stdout}\n${gsResult.stderr}`))
                            throw error(ErrorCode.PASSWORD_PROTECTED);
                        throw error(ErrorCode.ENGINE_FAILED);
                    }
                    const bytes = await candidateBytes(candidatePath);
                    const pages = await readPageCount(candidatePath, executor, context.signal, ErrorCode.OUTPUT_INVALID, context.workDir);
                    if (pages !== inputPages)
                        throw error(ErrorCode.OUTPUT_INVALID);
                    const verified = { path: candidatePath, bytes, pages, strategy: candidate.strategy };
                    if (smallest === undefined || bytes < smallest.bytes)
                        smallest = verified;
                    if (bytes <= options.targetBytes) {
                        selected = verified;
                        break;
                    }
                }
                if (selected === undefined) {
                    if (smallest === undefined)
                        throw error(ErrorCode.OUTPUT_INVALID);
                    selected = smallest;
                }
                await context.progress('verifying', 'Memverifikasi hasil PDF.');
                await copyFile(selected.path, outputPath);
                const finalBytes = await candidateBytes(outputPath);
                if (finalBytes <= 0)
                    throw error(ErrorCode.OUTPUT_INVALID);
                if (context.signal.aborted)
                    throw cancelled();
                keepOutput = true;
                const warnings = selected.bytes <= options.targetBytes
                    ? []
                    : [targetWarning(input, options.targetBytes, finalBytes)];
                return {
                    outputs: [{ path: outputPath, mime: PDF_MIME, suggestedName: outputName(input.originalName), role: 'OUTPUT' }],
                    warnings,
                    metrics: {
                        inputBytes,
                        attempts,
                        finalBytes,
                        strategy: selected.strategy,
                        durationMs: Math.max(0, Date.now() - startedAt)
                    }
                };
            }
            catch (cause) {
                if (context.signal.aborted)
                    throw cancelled();
                if (isPreservedEngineError(cause))
                    throw cause;
                if (cause instanceof AppError)
                    throw cause;
                throw mapCommandError(cause, ErrorCode.ENGINE_FAILED);
            }
            finally {
                await Promise.all(candidatePaths.map((path) => rm(path, { force: true }).catch(() => undefined)));
                if (!keepOutput)
                    await rm(outputPath, { force: true }).catch(() => undefined);
            }
        }
    };
}
export { pdfTargetSizeOptionsSchema };
export const pdfTargetSizeAdapter = createAdapter(safeExec);
export function createGhostscriptPdfTargetSizeAdapter(executor = safeExec) {
    return executor === safeExec ? pdfTargetSizeAdapter : createAdapter(executor);
}
