import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { pdfSplitOptionsSchema } from '../../contracts/operations/pdf-split.js';
import { safeExec } from '../../exec/safe-exec.js';
import { AppError, ErrorCode } from '../../errors.js';
const PDF_MIME = 'application/pdf';
const QPDF_TIMEOUT_MS = 60_000;
const MAX_ENGINE_OUTPUT_BYTES = 64 * 1024;
function error(code, message, details) {
    const messages = {
        [ErrorCode.TYPE_MISMATCH]: 'Format file tidak cocok dengan operasi yang dipilih.',
        [ErrorCode.UNSUPPORTED_TYPE]: 'Operasi atau format file tidak didukung.',
        [ErrorCode.CORRUPT_FILE]: 'File rusak atau tidak dapat dibaca.',
        [ErrorCode.PASSWORD_PROTECTED]: 'File terlindungi kata sandi.',
        [ErrorCode.ENGINE_FAILED]: 'Engine gagal memproses file.',
        [ErrorCode.OUTPUT_INVALID]: 'Output hasil proses tidak valid.',
        [ErrorCode.VALIDATION_FAILED]: 'Rentang halaman tidak valid.',
        [ErrorCode.TOO_MANY_PAGES]: 'Jumlah halaman melebihi batas yang diizinkan.',
        [ErrorCode.TOO_MANY_FILES]: 'Jumlah hasil melebihi batas yang diizinkan.'
    };
    return new AppError(code, message ?? messages[code] ?? 'Terjadi kesalahan internal.', { details });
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
function safeStem(originalName) {
    const cleaned = basename(originalName).replace(/[\u0000-\u001f\u007f\\/]/gu, '').trim();
    const extension = extname(cleaned);
    const stem = cleaned.slice(0, Math.max(0, cleaned.length - extension.length)).trim();
    return Array.from(stem.length > 0 ? stem : 'document').slice(0, 240).join('');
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
function parsePageCount(result) {
    if (result.exitCode !== 0 || !/^[1-9][0-9]*$/u.test(result.stdout.trim()))
        throw error(ErrorCode.CORRUPT_FILE);
    const pages = Number(result.stdout.trim());
    if (!Number.isSafeInteger(pages) || pages < 1)
        throw error(ErrorCode.CORRUPT_FILE);
    return pages;
}
function parseRanges(value, pageCount) {
    const tokens = value.split(',').map((token) => token.trim());
    if (tokens.length === 0 || tokens.some((token) => token.length === 0))
        throw error(ErrorCode.VALIDATION_FAILED);
    const ranges = [];
    const seen = new Set();
    for (const token of tokens) {
        const match = /^(\d+)(?:-(\d+))?$/u.exec(token);
        if (match === null)
            throw error(ErrorCode.VALIDATION_FAILED);
        const start = Number(match[1]);
        const end = match[2] === undefined ? start : Number(match[2]);
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start || end > pageCount) {
            throw error(ErrorCode.VALIDATION_FAILED);
        }
        for (let page = start; page <= end; page += 1) {
            if (seen.has(page))
                throw error(ErrorCode.VALIDATION_FAILED);
            seen.add(page);
        }
        ranges.push([start, end]);
    }
    return ranges;
}
function buildRanges(options, pageCount) {
    if (options.mode === 'ranges')
        return parseRanges(options.ranges, pageCount);
    if (options.mode === 'each_page')
        return Array.from({ length: pageCount }, (_, index) => [index + 1, index + 1]);
    const ranges = [];
    for (let start = 1; start <= pageCount; start += options.n) {
        ranges.push([start, Math.min(pageCount, start + options.n - 1)]);
    }
    return ranges;
}
function inputError(code, input) {
    const fileName = safeStem(input.originalName) + extname(basename(input.originalName));
    const message = code === ErrorCode.PASSWORD_PROTECTED
        ? `File ${fileName} terlindungi kata sandi.`
        : `File ${fileName} rusak atau tidak dapat dibaca.`;
    return error(code, message, { fileName });
}
function mapInputFailure(value, input) {
    if (isPreservedError(value))
        return value;
    if (value instanceof AppError && (value.code === ErrorCode.PASSWORD_PROTECTED || value.code === ErrorCode.CORRUPT_FILE)) {
        return inputError(value.code, input);
    }
    if (isPasswordMessage(value instanceof Error ? value.message : value))
        return inputError(ErrorCode.PASSWORD_PROTECTED, input);
    return inputError(ErrorCode.CORRUPT_FILE, input);
}
function mapEngineFailure(value) {
    if (isPreservedError(value))
        return value;
    if (value instanceof AppError)
        return value;
    if (isPasswordMessage(value instanceof Error ? value.message : value))
        return error(ErrorCode.PASSWORD_PROTECTED);
    return error(ErrorCode.ENGINE_FAILED);
}
function u16(value) {
    const buffer = Buffer.allocUnsafe(2);
    buffer.writeUInt16LE(value, 0);
    return buffer;
}
function u32(value) {
    const buffer = Buffer.allocUnsafe(4);
    buffer.writeUInt32LE(value >>> 0, 0);
    return buffer;
}
const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let index = 0; index < table.length; index += 1) {
        let value = index;
        for (let bit = 0; bit < 8; bit += 1)
            value = (value & 1) === 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
        table[index] = value >>> 0;
    }
    return table;
})();
function crc32(data) {
    let value = 0xffffffff;
    for (const byte of data)
        value = (value >>> 8) ^ CRC_TABLE[(value ^ byte) & 0xff];
    return (value ^ 0xffffffff) >>> 0;
}
function zipArchive(entries) {
    const local = [];
    const central = [];
    let offset = 0;
    for (const entry of entries) {
        const name = Buffer.from(entry.name, 'utf8');
        const checksum = crc32(entry.data);
        const header = Buffer.concat([
            Buffer.from('PK\x03\x04', 'binary'), u16(20), u16(0x800), u16(0), u16(0), u16(0),
            u32(checksum), u32(entry.data.length), u32(entry.data.length), u16(name.length), u16(0), name
        ]);
        local.push(header, entry.data);
        central.push(Buffer.concat([
            Buffer.from('PK\x01\x02', 'binary'), u16(20), u16(20), u16(0x800), u16(0), u16(0), u16(0),
            u32(checksum), u32(entry.data.length), u32(entry.data.length), u16(name.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset), name
        ]));
        offset += header.length + entry.data.length;
    }
    const centralData = Buffer.concat(central);
    return Buffer.concat([
        ...local,
        centralData,
        Buffer.from('PK\x05\x06', 'binary'), u16(0), u16(0), u16(entries.length), u16(entries.length),
        u32(centralData.length), u32(offset), u16(0)
    ]);
}
async function inputPageCount(input, executor, context) {
    try {
        const inputStat = await stat(input.path);
        if (!inputStat.isFile() || inputStat.size <= 0)
            throw inputError(ErrorCode.CORRUPT_FILE, input);
        const checked = await executor('qpdf', ['--check', input.path], executionOptions(context.signal, context.workDir));
        if (checked.exitCode !== 0) {
            if (isPasswordMessage(`${checked.stdout}\\n${checked.stderr}`))
                throw inputError(ErrorCode.PASSWORD_PROTECTED, input);
            throw inputError(ErrorCode.CORRUPT_FILE, input);
        }
        const pages = await executor('qpdf', ['--show-npages', input.path], executionOptions(context.signal, context.workDir));
        if (pages.exitCode !== 0) {
            if (isPasswordMessage(`${pages.stdout}\n${pages.stderr}`))
                throw inputError(ErrorCode.PASSWORD_PROTECTED, input);
            throw inputError(ErrorCode.CORRUPT_FILE, input);
        }
        return parsePageCount(pages);
    }
    catch (cause) {
        throw mapInputFailure(cause, input);
    }
}
function createAdapter(executor) {
    return {
        id: 'qpdf.pdf-split',
        operation: 'pdf.split',
        resourceClass: 'light',
        optionsSchema: pdfSplitOptionsSchema,
        canHandle: (inputs) => inputs.length === 1 && inputs[0]?.mime === PDF_MIME,
        async run(context) {
            if (context.signal.aborted)
                throw cancelled();
            if (context.inputs.length !== 1)
                throw error(ErrorCode.TYPE_MISMATCH);
            if (context.inputs[0]?.mime !== PDF_MIME)
                throw error(ErrorCode.UNSUPPORTED_TYPE);
            let options;
            try {
                options = pdfSplitOptionsSchema.parse(context.options);
            }
            catch {
                throw error(ErrorCode.VALIDATION_FAILED, 'Pilihan pemisahan PDF tidak valid.');
            }
            const input = context.inputs[0];
            const stem = safeStem(input.originalName);
            const outputPath = join(context.workDir, `${stem}-split.zip`);
            const intermediates = [];
            let keepOutput = false;
            const startedAt = Date.now();
            try {
                await mkdir(context.workDir, { recursive: true });
                await context.progress('validating', 'Memvalidasi PDF dan rentang halaman.');
                const pageCount = await inputPageCount(input, executor, context);
                if (pageCount > context.limits.maxPdfPages)
                    throw error(ErrorCode.TOO_MANY_PAGES);
                if (context.signal.aborted)
                    throw cancelled();
                const ranges = buildRanges(options, pageCount);
                if (ranges.length === 0)
                    throw error(ErrorCode.VALIDATION_FAILED);
                if (ranges.length > context.limits.zipMaxEntries)
                    throw error(ErrorCode.TOO_MANY_FILES);
                await context.progress('processing', 'Memisahkan halaman PDF.');
                const entries = [];
                for (let index = 0; index < ranges.length; index += 1) {
                    if (context.signal.aborted)
                        throw cancelled();
                    const [start, end] = ranges[index];
                    const fileName = `${stem}-${String(index + 1).padStart(3, '0')}.pdf`;
                    const intermediate = join(context.workDir, `.split-${String(index + 1).padStart(3, '0')}.pdf`);
                    intermediates.push(intermediate);
                    const range = start === end ? String(start) : `${start}-${end}`;
                    const result = await executor('qpdf', [input.path, '--pages', '.', range, '--', intermediate], executionOptions(context.signal, context.workDir));
                    if (result.exitCode !== 0)
                        throw mapEngineFailure(result);
                    const outputCheck = await executor('qpdf', ['--check', intermediate], executionOptions(context.signal, context.workDir));
                    if (outputCheck.exitCode !== 0)
                        throw error(ErrorCode.OUTPUT_INVALID);
                    const outputPagesResult = await executor('qpdf', ['--show-npages', intermediate], executionOptions(context.signal, context.workDir));
                    let outputPages;
                    try {
                        outputPages = parsePageCount(outputPagesResult);
                    }
                    catch {
                        throw error(ErrorCode.OUTPUT_INVALID);
                    }
                    if (outputPages !== end - start + 1)
                        throw error(ErrorCode.OUTPUT_INVALID);
                    const outputStat = await stat(intermediate);
                    if (!outputStat.isFile() || outputStat.size <= 0)
                        throw error(ErrorCode.OUTPUT_INVALID);
                    entries.push({ name: fileName, data: await readFile(intermediate) });
                }
                if (context.signal.aborted)
                    throw cancelled();
                const archive = zipArchive(entries);
                if (archive.length <= 22)
                    throw error(ErrorCode.OUTPUT_INVALID);
                await writeFile(outputPath, archive, { flag: 'w' });
                const archiveStat = await stat(outputPath);
                if (!archiveStat.isFile() || archiveStat.size <= 22 || archive[0] !== 0x50 || archive[1] !== 0x4b)
                    throw error(ErrorCode.OUTPUT_INVALID);
                keepOutput = true;
                return {
                    outputs: [{ path: outputPath, mime: 'application/zip', suggestedName: `${stem}-split.zip`, role: 'OUTPUT' }],
                    warnings: [],
                    metrics: { pageCount, outputCount: entries.length, outputBytes: archiveStat.size, durationMs: Math.max(0, Date.now() - startedAt) }
                };
            }
            catch (cause) {
                if (context.signal.aborted)
                    throw cancelled();
                if (cause instanceof AppError)
                    throw cause;
                throw mapEngineFailure(cause);
            }
            finally {
                await Promise.all(intermediates.map((path) => rm(path, { force: true }).catch(() => undefined)));
                if (!keepOutput)
                    await rm(outputPath, { force: true }).catch(() => undefined);
            }
        }
    };
}
export { pdfSplitOptionsSchema };
export const pdfSplitAdapter = createAdapter(safeExec);
export function createQpdfPdfSplitAdapter(executor = safeExec) {
    return executor === safeExec ? pdfSplitAdapter : createAdapter(executor);
}
