import { createWriteStream } from 'node:fs';
import { mkdir, open, rm, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createInflateRaw } from 'node:zlib';
import { archiveZipExtractOptionsSchema } from '../../contracts/operations/archive-zip-extract.js';
import { AppError, ErrorCode } from '../../errors.js';
const ZIP_MIME = 'application/zip';
const MAX_SCAN = 65_557;
const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const u16 = (bytes, offset) => bytes.readUInt16LE(offset);
const u32 = (bytes, offset) => bytes.readUInt32LE(offset);
function fail(code, message) { return new AppError(code, message); }
function cancelled() { return fail(ErrorCode.CANCELLED, 'Pekerjaan dibatalkan.'); }
function safeName(name) {
    const normalized = name.replaceAll('\\', '/');
    if (normalized.startsWith('/') || /^[A-Za-z]:\//u.test(normalized) || normalized.split('/').some((part) => part === '..' || part === ''))
        throw fail(ErrorCode.CORRUPT_FILE, 'ZIP memiliki nama entri tidak aman.');
    const clean = basename(normalized).replace(/[\u0000-\u001f\u007f]/gu, '').trim();
    if (clean.length === 0 || clean === '.' || clean === '..')
        throw fail(ErrorCode.CORRUPT_FILE, 'ZIP memiliki nama entri tidak aman.');
    return Array.from(clean).slice(0, 255).join('');
}
function mimeFor(name) { const lower = name.toLowerCase(); if (lower.endsWith('.pdf'))
    return 'application/pdf'; if (/\.(?:jpe?g)$/u.test(lower))
    return 'image/jpeg'; if (lower.endsWith('.png'))
    return 'image/png'; if (lower.endsWith('.webp'))
    return 'image/webp'; if (lower.endsWith('.txt'))
    return 'text/plain; charset=utf-8'; if (lower.endsWith('.zip'))
    return ZIP_MIME; return 'application/octet-stream'; }
function uniqueName(name, used) { const dot = name.lastIndexOf('.'); const stem = dot > 0 ? name.slice(0, dot) : name; const ext = dot > 0 ? name.slice(dot) : ''; let result = name; let index = 2; while (used.has(result.toLowerCase())) {
    const suffix = ` (${index})`;
    result = `${stem.slice(0, Math.max(1, 255 - suffix.length - ext.length))}${suffix}${ext}`;
    index += 1;
} used.add(result.toLowerCase()); return result; }
async function readAll(path) { const handle = await open(path, 'r'); try {
    const info = await handle.stat();
    if (!info.isFile() || info.size <= 0)
        throw fail(ErrorCode.CORRUPT_FILE, 'ZIP rusak atau kosong.');
    const max = Math.min(info.size, MAX_SCAN + 22);
    const buffer = Buffer.alloc(max);
    const result = await handle.read(buffer, 0, max, Math.max(0, info.size - max));
    return buffer.subarray(0, result.bytesRead);
}
finally {
    await handle.close();
} }
async function readExact(handle, target, position) {
    let offset = 0;
    while (offset < target.length) {
        const result = await handle.read(target, offset, target.length - offset, position + offset);
        if (result.bytesRead === 0)
            throw fail(ErrorCode.CORRUPT_FILE, 'ZIP memiliki data terpotong.');
        offset += result.bytesRead;
    }
}
async function parseEntries(path, tail, fileSize, maxEntries) {
    let end = -1;
    for (let offset = tail.length - 22; offset >= Math.max(0, tail.length - MAX_SCAN); offset -= 1) {
        if (tail.readUInt32LE(offset) === END) {
            end = offset;
            break;
        }
    }
    if (end < 0 || end + 22 > tail.length || end + 22 + u16(tail, end + 20) > tail.length)
        throw fail(ErrorCode.CORRUPT_FILE, 'ZIP rusak atau tidak dapat dibaca.');
    const count = u16(tail, end + 10);
    const directorySize = u32(tail, end + 12);
    const directoryOffset = u32(tail, end + 16);
    if (count === 0xffff || count > maxEntries || directorySize > fileSize || directoryOffset > fileSize || directorySize > fileSize - directoryOffset) {
        throw fail(count > maxEntries ? ErrorCode.TOO_MANY_FILES : ErrorCode.CORRUPT_FILE, count > maxEntries ? 'Jumlah entri ZIP melebihi batas.' : 'ZIP memiliki central directory tidak valid.');
    }
    const directoryEnd = directoryOffset + directorySize;
    const handle = await open(path, 'r');
    try {
        const entries = [];
        let offset = directoryOffset;
        for (let index = 0; index < count; index += 1) {
            if (offset + 46 > directoryEnd)
                throw fail(ErrorCode.CORRUPT_FILE, 'ZIP memiliki entri tidak lengkap.');
            const header = Buffer.alloc(46);
            await readExact(handle, header, offset);
            if (header.readUInt32LE(0) !== CENTRAL)
                throw fail(ErrorCode.CORRUPT_FILE, 'ZIP memiliki entri tidak valid.');
            const flags = u16(header, 8);
            const method = u16(header, 10);
            const compressedSize = u32(header, 20);
            const uncompressedSize = u32(header, 24);
            const nameLength = u16(header, 28);
            const extraLength = u16(header, 30);
            const commentLength = u16(header, 32);
            const externalAttributes = u32(header, 38);
            const localOffset = u32(header, 42);
            const endOffset = offset + 46 + nameLength + extraLength + commentLength;
            if (endOffset > directoryEnd)
                throw fail(ErrorCode.CORRUPT_FILE, 'ZIP memiliki data entri tidak valid.');
            const nameBytes = Buffer.alloc(nameLength);
            await readExact(handle, nameBytes, offset + 46);
            entries.push({ name: nameBytes.toString('utf8'), compressedSize, uncompressedSize, method, flags, offset: localOffset, externalAttributes });
            offset = endOffset;
        }
        if (offset !== directoryEnd)
            throw fail(ErrorCode.CORRUPT_FILE, 'ZIP memiliki central directory tidak valid.');
        return { entries, directoryOffset };
    }
    finally {
        await handle.close();
    }
}
async function extractEntry(path, destination, entry, fileSize, directoryOffset, signal) {
    const handle = await open(path, 'r');
    try {
        const local = Buffer.alloc(30);
        await readExact(handle, local, entry.offset);
        if (local.readUInt32LE(0) !== LOCAL)
            throw fail(ErrorCode.CORRUPT_FILE, 'ZIP memiliki header entri tidak valid.');
        const nameLength = u16(local, 26);
        const extraLength = u16(local, 28);
        const start = entry.offset + 30 + nameLength + extraLength;
        if (entry.offset >= directoryOffset || start > directoryOffset || entry.compressedSize > directoryOffset - start || entry.compressedSize > fileSize - start)
            throw fail(ErrorCode.CORRUPT_FILE, 'ZIP memiliki data entri di luar file.');
        const source = entry.compressedSize === 0 ? Readable.from([]) : handle.createReadStream({ start, end: start + entry.compressedSize - 1 });
        const output = createWriteStream(destination, { mode: 0o600 });
        if (entry.method === 0)
            await pipeline(source, output, { signal });
        else
            await pipeline(source, createInflateRaw(), output, { signal });
    }
    finally {
        await handle.close();
    }
}
export const archiveZipExtractAdapter = {
    id: 'archive.zip-extract', operation: 'archive.zip_extract', resourceClass: 'light', optionsSchema: archiveZipExtractOptionsSchema,
    canHandle: (inputs) => inputs.length === 1 && inputs[0]?.mime === ZIP_MIME,
    async run(context) {
        archiveZipExtractOptionsSchema.parse(context.options);
        if (context.signal.aborted)
            throw cancelled();
        const input = context.inputs[0];
        if (input === undefined || input.mime !== ZIP_MIME)
            throw fail(ErrorCode.TYPE_MISMATCH, 'Format file tidak cocok dengan operasi yang dipilih.');
        const created = [];
        try {
            await mkdir(context.workDir, { recursive: true });
            const info = await stat(input.path);
            const tail = await readAll(input.path);
            const parsed = await parseEntries(input.path, tail, info.size, context.limits.zipMaxEntries);
            const { entries, directoryOffset } = parsed;
            const used = new Set();
            let total = 0;
            const outputs = [];
            for (const entry of entries) {
                if (context.signal.aborted)
                    throw cancelled();
                if ((entry.flags & 1) !== 0 || ![0, 8].includes(entry.method) || (entry.externalAttributes & 0x10) !== 0 || (entry.externalAttributes & 0xf0000000) === 0xa0000000)
                    throw fail(ErrorCode.CORRUPT_FILE, 'ZIP memiliki entri yang tidak didukung.');
                const name = uniqueName(safeName(entry.name), used);
                const ratio = entry.compressedSize === 0 ? (entry.uncompressedSize > 0 ? Infinity : 1) : entry.uncompressedSize / entry.compressedSize;
                if (ratio > context.limits.zipMaxRatio)
                    throw fail(ErrorCode.FILE_TOO_LARGE, 'Rasio kompresi ZIP melebihi batas.');
                total += entry.uncompressedSize;
                if (total > context.limits.zipMaxTotalBytes)
                    throw fail(ErrorCode.FILE_TOO_LARGE, 'Ukuran hasil ekstraksi melebihi batas.');
                const outputPath = join(context.workDir, `extract-${created.length}-${name}`);
                await context.progress('processing', `Mengekstrak ${name}.`);
                await extractEntry(input.path, outputPath, entry, info.size, directoryOffset, context.signal);
                const outputStat = await stat(outputPath);
                if (!outputStat.isFile() || outputStat.size !== entry.uncompressedSize || outputStat.size > context.limits.zipMaxTotalBytes)
                    throw fail(ErrorCode.OUTPUT_INVALID, 'Hasil ekstraksi tidak valid.');
                created.push(outputPath);
                outputs.push({ path: outputPath, mime: mimeFor(name), suggestedName: name, role: 'OUTPUT' });
            }
            return { outputs, warnings: [], metrics: { entryCount: entries.length, extractedBytes: total } };
        }
        catch (cause) {
            await Promise.all(created.map((path) => rm(path, { force: true })));
            if (context.signal.aborted || (cause instanceof Error && cause.name === 'AbortError'))
                throw cancelled();
            if (cause instanceof AppError)
                throw cause;
            throw fail(ErrorCode.CORRUPT_FILE, 'ZIP rusak atau tidak dapat dibaca.');
        }
    }
};
