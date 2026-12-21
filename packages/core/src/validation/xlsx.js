import { inflateRawSync } from 'node:zlib';
import { open } from 'node:fs/promises';
export const XLSX_WIDE_COLUMN_THRESHOLD = 256;
const ZIP_END_OF_CENTRAL_DIRECTORY_BYTES = 65_557;
const MAX_XLSX_INSPECTION_BYTES = 2 * 1024 * 1024;
const WORKSHEET_ENTRY_PATTERN = /^xl\/worksheets\/sheet[0-9]+\.xml$/u;
function readUint16(bytes, offset) {
    if (offset < 0 || offset + 2 > bytes.length)
        return null;
    return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8);
}
function readUint32(bytes, offset) {
    if (offset < 0 || offset + 4 > bytes.length)
        return null;
    return (bytes[offset] ?? 0)
        | ((bytes[offset + 1] ?? 0) << 8)
        | ((bytes[offset + 2] ?? 0) << 16)
        | ((bytes[offset + 3] ?? 0) * 0x1000000);
}
function hasSignature(bytes, signature, offset) {
    return offset >= 0 && offset + signature.length <= bytes.length
        && signature.every((value, index) => bytes[offset + index] === value);
}
async function readAt(handle, position, length) {
    const buffer = Buffer.alloc(length);
    const result = await handle.read(buffer, 0, length, position);
    return buffer.subarray(0, result.bytesRead);
}
function findEndOfCentralDirectory(bytes) {
    const start = Math.max(0, bytes.length - ZIP_END_OF_CENTRAL_DIRECTORY_BYTES);
    for (let offset = bytes.length - 22; offset >= start; offset -= 1) {
        if (hasSignature(bytes, [0x50, 0x4b, 0x05, 0x06], offset))
            return offset;
    }
    return -1;
}
async function readEntries(handle, fileSize) {
    const tailLength = Math.min(fileSize, ZIP_END_OF_CENTRAL_DIRECTORY_BYTES);
    const tail = await readAt(handle, fileSize - tailLength, tailLength);
    const endOffset = findEndOfCentralDirectory(tail);
    if (endOffset < 0)
        return [];
    const entryCount = readUint16(tail, endOffset + 10);
    const centralDirectorySize = readUint32(tail, endOffset + 12);
    const centralDirectoryOffset = readUint32(tail, endOffset + 16);
    if (entryCount === null || centralDirectorySize === null || centralDirectoryOffset === null
        || centralDirectorySize > MAX_XLSX_INSPECTION_BYTES
        || centralDirectoryOffset + centralDirectorySize > fileSize) {
        return [];
    }
    const centralDirectory = await readAt(handle, centralDirectoryOffset, centralDirectorySize);
    if (centralDirectory.length !== centralDirectorySize)
        return [];
    const entries = [];
    let offset = 0;
    for (let index = 0; index < entryCount; index += 1) {
        if (!hasSignature(centralDirectory, [0x50, 0x4b, 0x01, 0x02], offset))
            return [];
        const compressedSize = readUint32(centralDirectory, offset + 20);
        const uncompressedSize = readUint32(centralDirectory, offset + 24);
        const nameLength = readUint16(centralDirectory, offset + 28);
        const extraLength = readUint16(centralDirectory, offset + 30);
        const commentLength = readUint16(centralDirectory, offset + 32);
        const compressionMethod = readUint16(centralDirectory, offset + 10);
        const localHeaderOffset = readUint32(centralDirectory, offset + 42);
        if (compressedSize === null || uncompressedSize === null || nameLength === null || extraLength === null
            || commentLength === null || compressionMethod === null || localHeaderOffset === null)
            return [];
        const nameStart = offset + 46;
        const nextOffset = nameStart + nameLength + extraLength + commentLength;
        if (nextOffset > centralDirectory.length)
            return [];
        const name = Buffer.from(centralDirectory.subarray(nameStart, nameStart + nameLength)).toString('utf8');
        if (WORKSHEET_ENTRY_PATTERN.test(name)) {
            entries.push({ name, compressedSize, uncompressedSize, compressionMethod, localHeaderOffset });
        }
        offset = nextOffset;
    }
    return entries;
}
async function readEntryData(handle, entry) {
    if (entry.compressedSize > MAX_XLSX_INSPECTION_BYTES || entry.uncompressedSize > MAX_XLSX_INSPECTION_BYTES)
        return null;
    const localHeader = await readAt(handle, entry.localHeaderOffset, 30);
    if (!hasSignature(localHeader, [0x50, 0x4b, 0x03, 0x04], 0))
        return null;
    const nameLength = readUint16(localHeader, 26);
    const extraLength = readUint16(localHeader, 28);
    if (nameLength === null || extraLength === null)
        return null;
    const dataStart = entry.localHeaderOffset + 30 + nameLength + extraLength;
    const compressed = await readAt(handle, dataStart, entry.compressedSize);
    if (compressed.length !== entry.compressedSize)
        return null;
    try {
        if (entry.compressionMethod === 0)
            return compressed;
        if (entry.compressionMethod === 8) {
            return new Uint8Array(inflateRawSync(compressed, { maxOutputLength: MAX_XLSX_INSPECTION_BYTES }));
        }
    }
    catch {
        return null;
    }
    return null;
}
function columnNumber(column) {
    let value = 0;
    for (const character of column.toUpperCase()) {
        const code = character.codePointAt(0) ?? 0;
        if (code < 65 || code > 90)
            return 0;
        value = value * 26 + code - 64;
    }
    return value;
}
function isWideWorksheet(xml, threshold) {
    const references = xml.matchAll(/(?:\bref|\br)\s*=\s*["']([^"']+)["']/gu);
    for (const match of references) {
        const reference = match[1];
        if (reference === undefined)
            continue;
        for (const part of reference.split(':', 2)) {
            const column = /^\$?([A-Z]{1,3})\$?[0-9]+$/iu.exec(part)?.[1];
            if (column !== undefined && columnNumber(column) > threshold)
                return true;
        }
    }
    return false;
}
/** Returns true when bounded worksheet metadata shows a sheet wider than the warning threshold. */
export async function hasWideXlsxSheet(path, threshold = XLSX_WIDE_COLUMN_THRESHOLD) {
    if (!Number.isSafeInteger(threshold) || threshold < 1)
        return false;
    let handle;
    try {
        handle = await open(path, 'r');
        const fileSize = (await handle.stat()).size;
        if (fileSize <= 0 || fileSize > Number.MAX_SAFE_INTEGER)
            return false;
        const entries = await readEntries(handle, fileSize);
        for (const entry of entries) {
            const data = await readEntryData(handle, entry);
            if (data === null)
                continue;
            try {
                const xml = new TextDecoder('utf-8', { fatal: true }).decode(data);
                if (isWideWorksheet(xml, threshold))
                    return true;
            }
            catch {
                // The conversion engine remains the authority for malformed worksheet XML.
            }
        }
        return false;
    }
    catch {
        return false;
    }
    finally {
        await handle?.close().catch(() => undefined);
    }
}
