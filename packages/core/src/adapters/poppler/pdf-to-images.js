import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { pdfToImagesOptionsSchema } from '../../contracts/operations/pdf-to-images.js';
import { safeExec } from '../../exec/safe-exec.js';
import { AppError, ErrorCode } from '../../errors.js';
import { parsePdfPageRanges } from '../qpdf/pdf-page-ranges.js';
const PDF_MIME = 'application/pdf';
const QPDF_TIMEOUT_MS = 60_000;
const POPPLER_TIMEOUT_MS = 60_000;
const MAX_ENGINE_OUTPUT_BYTES = 64 * 1024;
const PAGE_WIDTH_IN = 8.5;
const PAGE_HEIGHT_IN = 11;
const BYTES_PER_PIXEL = 4;
function error(code, message) {
    const messages = {
        [ErrorCode.TYPE_MISMATCH]: 'Format file tidak cocok dengan operasi yang dipilih.',
        [ErrorCode.UNSUPPORTED_TYPE]: 'Operasi atau format file tidak didukung.',
        [ErrorCode.CORRUPT_FILE]: 'File rusak atau tidak dapat dibaca.',
        [ErrorCode.PASSWORD_PROTECTED]: 'File terlindungi kata sandi.',
        [ErrorCode.ENGINE_FAILED]: 'Engine gagal memproses file.',
        [ErrorCode.OUTPUT_INVALID]: 'Output hasil proses tidak valid.',
        [ErrorCode.VALIDATION_FAILED]: 'Pilihan render PDF tidak valid.',
        [ErrorCode.TOO_MANY_PAGES]: 'Jumlah halaman melebihi batas yang diizinkan.'
    };
    return new AppError(code, message ?? messages[code] ?? 'Terjadi kesalahan internal.');
}
function cancelled() { return new AppError(ErrorCode.CANCELLED, 'Pekerjaan dibatalkan.'); }
const PRESERVED_ERROR_CODES = [ErrorCode.ENGINE_UNAVAILABLE, ErrorCode.TIMEOUT, ErrorCode.CANCELLED];
function preserved(value) {
    return value instanceof AppError && PRESERVED_ERROR_CODES.includes(value.code);
}
function password(value) { return typeof value === 'string' && /password|encrypt(?:ed|ion)?|protect(?:ed|ion)?/iu.test(value); }
function stem(name) {
    const clean = basename(name).replace(/[\u0000-\u001f\u007f\\/]/gu, '').trim();
    const ext = extname(clean);
    return Array.from((clean.slice(0, Math.max(0, clean.length - ext.length)).trim() || 'document')).slice(0, 240).join('');
}
function opts(signal, cwd, timeoutMs) {
    return { cwd, signal, timeoutMs, maxStdoutBytes: MAX_ENGINE_OUTPUT_BYTES, maxStderrBytes: MAX_ENGINE_OUTPUT_BYTES };
}
function u16(n) { const b = Buffer.allocUnsafe(2); b.writeUInt16LE(n, 0); return b; }
function u32(n) { const b = Buffer.allocUnsafe(4); b.writeUInt32LE(n >>> 0, 0); return b; }
const CRC = (() => { const t = new Uint32Array(256); for (let i = 0; i < 256; i += 1) {
    let v = i;
    for (let j = 0; j < 8; j += 1)
        v = (v & 1) === 1 ? (v >>> 1) ^ 0xedb88320 : v >>> 1;
    t[i] = v >>> 0;
} return t; })();
function crc32(data) { let v = 0xffffffff; for (const byte of data)
    v = (v >>> 8) ^ CRC[(v ^ byte) & 0xff]; return (v ^ 0xffffffff) >>> 0; }
function zip(entries) {
    const local = [];
    const central = [];
    let offset = 0;
    for (const entry of entries) {
        const name = Buffer.from(entry.name);
        const sum = crc32(entry.data);
        const header = Buffer.concat([Buffer.from('PK\x03\x04', 'binary'), u16(20), u16(0x800), u16(0), u16(0), u16(0), u32(sum), u32(entry.data.length), u32(entry.data.length), u16(name.length), u16(0), name]);
        local.push(header, entry.data);
        central.push(Buffer.concat([Buffer.from('PK\x01\x02', 'binary'), u16(20), u16(20), u16(0x800), u16(0), u16(0), u16(0), u32(sum), u32(entry.data.length), u32(entry.data.length), u16(name.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset), name]));
        offset += header.length + entry.data.length;
    }
    const centralData = Buffer.concat(central);
    return Buffer.concat([...local, centralData, Buffer.from('PK\x05\x06', 'binary'), u16(0), u16(0), u16(entries.length), u16(entries.length), u32(centralData.length), u32(offset), u16(0)]);
}
function imageValid(data, format) {
    if (format === 'png')
        return data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    return data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
}
function createAdapter(executor) {
    return {
        id: 'poppler.pdf-to-images', operation: 'pdf.to_images', resourceClass: 'light', optionsSchema: pdfToImagesOptionsSchema,
        canHandle: (inputs) => inputs.length === 1 && inputs[0]?.mime === PDF_MIME,
        async run(context) {
            if (context.signal.aborted)
                throw cancelled();
            if (context.inputs.length !== 1)
                throw error(ErrorCode.TYPE_MISMATCH);
            const input = context.inputs[0];
            if (input?.mime !== PDF_MIME)
                throw error(ErrorCode.UNSUPPORTED_TYPE);
            let options;
            try {
                options = pdfToImagesOptionsSchema.parse(context.options);
            }
            catch {
                throw error(ErrorCode.VALIDATION_FAILED);
            }
            const outputPath = join(context.workDir, `${stem(input.originalName)}-images.zip`);
            const intermediates = [];
            let keep = false;
            try {
                await mkdir(context.workDir, { recursive: true });
                await context.progress('validating', 'Memvalidasi PDF.');
                const checked = await executor('qpdf', ['--check', input.path], opts(context.signal, context.workDir, QPDF_TIMEOUT_MS));
                if (checked.exitCode !== 0)
                    throw error(password(`${checked.stdout}\n${checked.stderr}`) ? ErrorCode.PASSWORD_PROTECTED : ErrorCode.CORRUPT_FILE);
                const pageResult = await executor('qpdf', ['--show-npages', input.path], opts(context.signal, context.workDir, QPDF_TIMEOUT_MS));
                const pageCount = Number(pageResult.stdout.trim());
                if (pageResult.exitCode !== 0 || !Number.isSafeInteger(pageCount) || pageCount < 1)
                    throw error(ErrorCode.CORRUPT_FILE);
                if (pageCount > context.limits.maxPdfPages)
                    throw error(ErrorCode.TOO_MANY_PAGES);
                let selection = { pages: Array.from({ length: pageCount }, (_, i) => i + 1), count: pageCount };
                if (options.ranges !== undefined) {
                    try {
                        selection = parsePdfPageRanges(options.ranges, pageCount);
                    }
                    catch {
                        throw error(ErrorCode.VALIDATION_FAILED);
                    }
                }
                // Bound the aggregate raster workload and uncompressed archive size before invoking Poppler.
                const pixels = selection.count * PAGE_WIDTH_IN * PAGE_HEIGHT_IN * options.dpi * options.dpi;
                const estimatedBytes = pixels * BYTES_PER_PIXEL;
                if (pixels > context.limits.maxImagePixels || estimatedBytes > context.limits.zipMaxTotalBytes)
                    throw error(ErrorCode.VALIDATION_FAILED, 'Resolusi hasil terlalu besar untuk batas yang diizinkan.');
                await context.progress('processing', 'Merender halaman PDF.');
                const ext = options.format === 'png' ? 'png' : 'jpg';
                for (const page of selection.pages) {
                    if (context.signal.aborted)
                        throw cancelled();
                    const prefix = join(context.workDir, `.render-${String(page).padStart(6, '0')}`);
                    const renderedPath = `${prefix}-${page}.${ext}`;
                    intermediates.push(renderedPath);
                    const args = ['-r', String(options.dpi), options.format === 'png' ? '-png' : '-jpeg', '-f', String(page), '-l', String(page), input.path, prefix];
                    const result = await executor('pdftoppm', args, opts(context.signal, context.workDir, POPPLER_TIMEOUT_MS));
                    if (result.exitCode !== 0)
                        throw error(ErrorCode.ENGINE_FAILED);
                }
                const entries = [];
                for (let index = 0; index < selection.pages.length; index += 1) {
                    const page = selection.pages[index];
                    const path = `${join(context.workDir, `.render-${String(page).padStart(6, '0')}`)}-${page}.${ext}`;
                    const info = await stat(path).catch(() => undefined);
                    if (info === undefined || !info.isFile() || info.size <= 0)
                        throw error(ErrorCode.OUTPUT_INVALID);
                    const data = await readFile(path);
                    if (!imageValid(data, options.format))
                        throw error(ErrorCode.OUTPUT_INVALID);
                    entries.push({ name: `${stem(input.originalName)}-${String(index + 1).padStart(3, '0')}.${options.format === 'png' ? 'png' : 'jpg'}`, data });
                }
                const archive = zip(entries);
                if (archive.length <= 22)
                    throw error(ErrorCode.OUTPUT_INVALID);
                await writeFile(outputPath, archive);
                const out = await stat(outputPath);
                if (out.size <= 22)
                    throw error(ErrorCode.OUTPUT_INVALID);
                keep = true;
                const previewOutputs = selection.pages.map((page, index) => ({
                    path: `${join(context.workDir, `.render-${String(page).padStart(6, '0')}`)}-${page}.${ext}`,
                    mime: options.format === 'png' ? 'image/png' : 'image/jpeg',
                    suggestedName: `${stem(input.originalName)}-${String(index + 1).padStart(3, '0')}.${ext}`,
                    role: 'PREVIEW'
                }));
                return { outputs: [{ path: outputPath, mime: 'application/zip', suggestedName: `${stem(input.originalName)}-images.zip`, role: 'OUTPUT' }, ...previewOutputs], warnings: [], metrics: { pageCount: selection.count, outputCount: entries.length, dpi: options.dpi } };
            }
            catch (cause) {
                if (context.signal.aborted)
                    throw cancelled();
                if (preserved(cause) || cause instanceof AppError)
                    throw cause;
                throw error(ErrorCode.ENGINE_FAILED);
            }
            finally {
                if (!keep)
                    await Promise.all(intermediates.map((path) => rm(path, { force: true }).catch(() => undefined)));
                if (!keep)
                    await rm(outputPath, { force: true }).catch(() => undefined);
            }
        }
    };
}
export const pdfToImagesAdapter = createAdapter(safeExec);
export function createPopplerPdfToImagesAdapter(executor = safeExec) { return executor === safeExec ? pdfToImagesAdapter : createAdapter(executor); }
export { pdfToImagesOptionsSchema };
