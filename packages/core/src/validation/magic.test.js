import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { ErrorCode } from '../errors.js';
import { assertAllowedFile } from './allowlist.js';
import { inspectFile } from './inspect.js';
import { detectMagicBytes, FileType } from './magic.js';
function localZipEntry(name, data) {
    const nameBytes = Buffer.from(name, 'utf8');
    const compressed = deflateRawSync(data);
    const local = Buffer.alloc(30 + nameBytes.length + compressed.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 6);
    local.writeUInt32LE(0, 14);
    local.writeUInt32LE(compressed.byteLength, 18);
    local.writeUInt32LE(data.byteLength, 22);
    local.writeUInt16LE(nameBytes.byteLength, 26);
    nameBytes.copy(local, 30);
    compressed.copy(local, 30 + nameBytes.byteLength);
    const central = Buffer.alloc(46 + nameBytes.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(compressed.byteLength, 20);
    central.writeUInt32LE(data.byteLength, 24);
    central.writeUInt16LE(nameBytes.byteLength, 28);
    nameBytes.copy(central, 46);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(1, 8);
    end.writeUInt16LE(1, 10);
    end.writeUInt32LE(central.byteLength, 12);
    end.writeUInt32LE(local.byteLength, 16);
    return Buffer.concat([local, central, end]);
}
function officeFixture(contentType) {
    return localZipEntry('[Content_Types].xml', Buffer.from(`<Types><Override ContentType="application/vnd.openxmlformats-officedocument.${contentType}.main+xml"/></Types>`));
}
describe('detectMagicBytes', () => {
    it.each([
        ['PDF', Buffer.from('%PDF-1.7\n'), FileType.PDF, 'application/pdf'],
        ['JPEG', Buffer.from([0xff, 0xd8, 0xff, 0xe0]), FileType.JPEG, 'image/jpeg'],
        ['PNG', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), FileType.PNG, 'image/png'],
        ['WEBP', Buffer.from('RIFFxxxxWEBPVP8 '), FileType.WEBP, 'image/webp'],
        ['GIF', Buffer.from('GIF89a\x01\x00\x01\x00\x80\x00\x00'), FileType.GIF, 'image/gif'],
        ['HEIF', Buffer.from('....ftypheic....'), FileType.HEIF, 'image/heif'],
        ['ZIP', localZipEntry('data.txt', Buffer.from('content')), FileType.ZIP, 'application/zip'],
        ['DOCX', officeFixture('wordprocessingml.document'), FileType.DOCX, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
        ['XLSX', officeFixture('spreadsheetml.sheet'), FileType.XLSX, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
        ['PPTX', officeFixture('presentationml.presentation'), FileType.PPTX, 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
        ['TXT', Buffer.from('Halo, dunia 🌏\n', 'utf8'), FileType.TXT, 'text/plain; charset=utf-8']
    ])('detects %s from bytes', (_name, bytes, type, mime) => {
        expect(detectMagicBytes(bytes)).toMatchObject({ type, mime });
    });
    it('does not trust a misleading .pdf extension on an executable fixture', () => {
        const executableFixture = Buffer.from('MZ\x90\x00This is an executable, not a PDF.', 'latin1');
        expect(() => inspectFile(executableFixture)).toThrowError(expect.objectContaining({ code: ErrorCode.UNSUPPORTED_TYPE }));
    });
    it('rejects empty and invalid UTF-8 files', () => {
        expect(() => detectMagicBytes(Buffer.alloc(0))).toThrowError(expect.objectContaining({ code: ErrorCode.CORRUPT_FILE }));
        expect(() => detectMagicBytes(Buffer.from([0xc3, 0x28]))).toThrowError(expect.objectContaining({ code: ErrorCode.UNSUPPORTED_TYPE }));
    });
});
describe('inspectFile and operation allowlists', () => {
    it('rejects a detected type that does not match the operation', () => {
        const jpeg = detectMagicBytes(Buffer.from([0xff, 0xd8, 0xff]));
        expect(() => assertAllowedFile('pdf.compress', jpeg)).toThrowError(expect.objectContaining({
            code: ErrorCode.TYPE_MISMATCH,
            message: 'Format file tidak cocok dengan operasi yang dipilih.'
        }));
    });
    it('accepts valid input and enforces the byte limit', () => {
        const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        expect(inspectFile(png, { operation: 'image.convert', maxBytes: png.byteLength })).toMatchObject({
            type: FileType.PNG,
            sizeBytes: png.byteLength
        });
        expect(() => inspectFile(png, { maxBytes: png.byteLength - 1 })).toThrowError(expect.objectContaining({
            code: ErrorCode.FILE_TOO_LARGE
        }));
    });
    it('maps supported input formats to the documented operation allowlists', () => {
        expect(() => assertAllowedFile('doc.to_pdf', detectMagicBytes(Buffer.from('plain text')))).not.toThrow();
        expect(() => assertAllowedFile('image.compress', detectMagicBytes(Buffer.from('RIFFxxxxWEBPVP8 ')))).not.toThrow();
        expect(() => assertAllowedFile('archive.zip_extract', detectMagicBytes(localZipEntry('data.txt', Buffer.from('x'))))).not.toThrow();
        expect(() => assertAllowedFile('image.to_pdf', detectMagicBytes(Buffer.from('....ftypheic....'))))
            .toThrowError(expect.objectContaining({ code: ErrorCode.TYPE_MISMATCH }));
        expect(() => assertAllowedFile('image.convert', detectMagicBytes(Buffer.from('GIF89a\x01\x00\x01\x00\x80\x00\x00')))).not.toThrow();
    });
});
