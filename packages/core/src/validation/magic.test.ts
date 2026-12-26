import { readFile } from 'node:fs/promises';
import { deflateRawSync } from 'node:zlib';

import { describe, expect, it } from 'vitest';

import { ErrorCode } from '../errors.js';
import { assertAllowedFile, OPERATION_ALLOWLIST } from './allowlist.js';
import { inspectFile } from './inspect.js';
import { detectMagicBytes, detectMagicBytesFromParts, FileType, MAX_MAGIC_SCAN_BYTES } from './magic.js';

function localZipEntry(name: string, data: Uint8Array, compressionMethod: 0 | 8 = 8): Buffer {
  const nameBytes = Buffer.from(name, 'utf8');
  const compressed = compressionMethod === 0 ? Buffer.from(data) : deflateRawSync(data);
  const local = Buffer.alloc(30 + nameBytes.length + compressed.length);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(compressionMethod, 6);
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
  central.writeUInt16LE(compressionMethod, 10);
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

function officeFixture(contentType: string): Buffer {
  return localZipEntry(
    '[Content_Types].xml',
    Buffer.from(`<Types><Override ContentType="application/vnd.openxmlformats-officedocument.${contentType}.main+xml"/></Types>`)
  );
}

describe('detectMagicBytes', () => {
  it.each([
    ['PDF', Buffer.from('%PDF-1.7\n'), FileType.PDF, 'application/pdf'],
    ['JPEG', Buffer.from([0xff, 0xd8, 0xff, 0xe0]), FileType.JPEG, 'image/jpeg'],
    ['PNG', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), FileType.PNG, 'image/png'],
    ['WEBP', Buffer.from('RIFFxxxxWEBPVP8 '), FileType.WEBP, 'image/webp'],
    ['GIF', Buffer.from('GIF89a\x01\x00\x01\x00\x80\x00\x00'), FileType.GIF, 'image/gif'],
    ['HEIF', Buffer.from('....ftypheic....'), FileType.HEIF, 'image/heif'],
    ['AVIF', Buffer.from('....ftypavif....mif1avif'), FileType.AVIF, 'image/avif'],
    ['ODT', localZipEntry('mimetype', Buffer.from('application/vnd.oasis.opendocument.text'), 0), FileType.ODT, 'application/vnd.oasis.opendocument.text'],
    ['ODS', localZipEntry('mimetype', Buffer.from('application/vnd.oasis.opendocument.spreadsheet'), 0), FileType.ODS, 'application/vnd.oasis.opendocument.spreadsheet'],
    ['ODP', localZipEntry('mimetype', Buffer.from('application/vnd.oasis.opendocument.presentation'), 0), FileType.ODP, 'application/vnd.oasis.opendocument.presentation'],
    ['RTF', Buffer.from('{\\rtf1\\ansi Hello}'), FileType.RTF, 'application/rtf'],
    ['ZIP', localZipEntry('data.txt', Buffer.from('content')), FileType.ZIP, 'application/zip'],
    ['DOCX', officeFixture('wordprocessingml.document'), FileType.DOCX, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    ['XLSX', officeFixture('spreadsheetml.sheet'), FileType.XLSX, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    ['PPTX', officeFixture('presentationml.presentation'), FileType.PPTX, 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
    ['HTML', Buffer.from('\uFEFF  <!doctype html><html><body>Dokumen</body></html>', 'utf8'), FileType.HTML, 'text/html'],
    ['TXT', Buffer.from('Halo, dunia 🌏\n', 'utf8'), FileType.TXT, 'text/plain; charset=utf-8']
  ])('detects %s from bytes', (_name, bytes, type, mime) => {
    expect(detectMagicBytes(bytes)).toMatchObject({ type, mime });
  });

  it('detects SVG only at the document root, including the bounded prefix path', () => {
    const markup = '<svg xmlns="http://www.w3.org/2000/svg"/>';
    expect(detectMagicBytes(Buffer.from(markup))).toMatchObject({ type: FileType.SVG, mime: 'image/svg+xml' });
    expect(detectMagicBytes(Buffer.from('ordinary text with <svg inline>'))).toMatchObject({ type: FileType.TXT });
    const prefix = Buffer.from('<?xml version="1.0"?>\n' + markup);
    expect(detectMagicBytesFromParts(prefix, Buffer.alloc(0), MAX_MAGIC_SCAN_BYTES + 1)).toMatchObject({ type: FileType.SVG });
  });

  it.each([
    ['DOCTYPE SVG', '<!DOCTYPE svg [<!ENTITY x "blocked">]><svg xmlns="http://www.w3.org/2000/svg"/>'],
    ['XML declaration and comment before DOCTYPE', '<?xml version="1.0"?>\n<!--prolog--><!DOCTYPE svg><svg xmlns="http://www.w3.org/2000/svg"/>'],
    ['custom declaration and comment prolog', '<?xml version="1.0" encoding="UTF-8"?>\n<!--prolog--><svg xmlns="http://www.w3.org/2000/svg"/>']
  ])('classifies %s as SVG', (_name, source) => {
    const bytes = Buffer.from(source);
    expect(detectMagicBytes(bytes)).toMatchObject({ type: FileType.SVG, mime: 'image/svg+xml' });
    expect(detectMagicBytesFromParts(bytes.subarray(0, MAX_MAGIC_SCAN_BYTES), Buffer.alloc(0), MAX_MAGIC_SCAN_BYTES + 1))
      .toMatchObject({ type: FileType.SVG, mime: 'image/svg+xml' });
  });
  it('recognizes an uploaded HTML document that references metadata without treating plain text as HTML', async () => {
    const fixture = await readFile(new URL('../../../../tests/fixtures/html-to-pdf-metadata.html', import.meta.url));

    expect(detectMagicBytes(fixture)).toMatchObject({ type: FileType.HTML, mime: 'text/html', extension: 'html' });
    expect(detectMagicBytes(Buffer.from('This is ordinary text with <b>inline markup</b>.', 'utf8')).type).toBe(FileType.TXT);
  });

  it('detects a large DOCX when [Content_Types].xml is in the prefix or in the tail', () => {
    const contentTypesXml = Buffer.from('<Types><Override ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
    const ctName = Buffer.from('[Content_Types].xml', 'utf8');
    const compressed = deflateRawSync(contentTypesXml);
    const local = Buffer.alloc(30 + ctName.length + compressed.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(compressed.byteLength, 18);
    local.writeUInt32LE(contentTypesXml.byteLength, 22);
    local.writeUInt16LE(ctName.byteLength, 26);
    ctName.copy(local, 30);
    compressed.copy(local, 30 + ctName.byteLength);

    const buildArchive = (ctBeforePadding: boolean): Buffer => {
      const paddingSize = MAX_MAGIC_SCAN_BYTES + 128;
      const padName = Buffer.from('word/media/image1.png', 'utf8');
      const padLocal = Buffer.alloc(30 + padName.length + paddingSize);
      padLocal.writeUInt32LE(0x04034b50, 0);
      padLocal.writeUInt16LE(20, 4);
      padLocal.writeUInt32LE(paddingSize, 18);
      padLocal.writeUInt32LE(paddingSize, 22);
      padLocal.writeUInt16LE(padName.byteLength, 26);
      padName.copy(padLocal, 30);

      const ctOffset = ctBeforePadding ? 0 : padLocal.byteLength;
      const body = ctBeforePadding ? Buffer.concat([local, padLocal]) : Buffer.concat([padLocal, local]);

      const central = Buffer.alloc(46 + ctName.length);
      central.writeUInt32LE(0x02014b50, 0);
      central.writeUInt16LE(20, 4);
      central.writeUInt16LE(20, 6);
      central.writeUInt16LE(8, 10);
      central.writeUInt32LE(compressed.byteLength, 20);
      central.writeUInt32LE(contentTypesXml.byteLength, 24);
      central.writeUInt16LE(ctName.byteLength, 28);
      central.writeUInt32LE(ctOffset, 42);
      ctName.copy(central, 46);

      const end = Buffer.alloc(22);
      end.writeUInt32LE(0x06054b50, 0);
      end.writeUInt16LE(1, 8);
      end.writeUInt16LE(1, 10);
      end.writeUInt32LE(central.byteLength, 12);
      end.writeUInt32LE(body.byteLength, 16);
      return Buffer.concat([body, central, end]);
    };

    for (const ctBeforePadding of [true, false]) {
      const largeDocx = buildArchive(ctBeforePadding);
      expect(detectMagicBytesFromParts(
        largeDocx.subarray(0, MAX_MAGIC_SCAN_BYTES),
        largeDocx.subarray(-MAX_MAGIC_SCAN_BYTES),
        largeDocx.byteLength
      )).toMatchObject({
        type: FileType.DOCX,
        mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      });
    }
  });

  it('detects an ODT when its central directory is beyond the bounded prefix', () => {
    const archive = localZipEntry('mimetype', Buffer.from('application/vnd.oasis.opendocument.text'), 0);
    const localEnd = 30 + Buffer.byteLength('mimetype') + Buffer.byteLength('application/vnd.oasis.opendocument.text');
    const centralAndEnd = Buffer.from(archive.subarray(localEnd));
    const padding = Buffer.alloc(MAX_MAGIC_SCAN_BYTES + 8);
    const centralOffset = localEnd + padding.byteLength;
    centralAndEnd.writeUInt32LE(centralOffset, centralAndEnd.byteLength - 6);
    const largeArchive = Buffer.concat([archive.subarray(0, localEnd), padding, centralAndEnd]);

    expect(detectMagicBytesFromParts(
      largeArchive.subarray(0, MAX_MAGIC_SCAN_BYTES),
      largeArchive.subarray(-MAX_MAGIC_SCAN_BYTES),
      largeArchive.byteLength
    )).toMatchObject({ type: FileType.ODT, mime: 'application/vnd.oasis.opendocument.text' });
  });

  it('does not treat text inside a compatible-brand payload as an AVIF brand', () => {
    expect(detectMagicBytes(Buffer.from('....ftypmif1....xxavifxx', 'ascii')).mime).not.toBe('image/avif');
  });

  it('does not identify ODF when local and central ZIP metadata disagree', () => {
    const bytes = localZipEntry('mimetype', Buffer.from('application/vnd.oasis.opendocument.text'), 0);
    const centralDirectoryOffset = bytes.readUInt32LE(bytes.byteLength - 6);
    bytes.writeUInt16LE(8, centralDirectoryOffset + 10);

    expect(detectMagicBytes(bytes).type).toBe(FileType.ZIP);
  });

  it('does not trust a misleading .pdf extension on an executable fixture', () => {
    const executableFixture = Buffer.from('MZ\x90\x00This is an executable, not a PDF.', 'latin1');

    expect(() => inspectFile(executableFixture)).toThrowError(expect.objectContaining({ code: ErrorCode.UNSUPPORTED_FORMAT }));
  });

  it('rejects empty and invalid UTF-8 files', () => {
    expect(() => detectMagicBytes(Buffer.alloc(0))).toThrowError(expect.objectContaining({ code: ErrorCode.CORRUPT_FILE }));
    expect(() => detectMagicBytes(Buffer.from([0xc3, 0x28]))).toThrowError(expect.objectContaining({ code: ErrorCode.UNSUPPORTED_FORMAT }));
  });
});

describe('inspectFile and operation allowlists', () => {
  it('allows HTML only in the HTML-to-PDF and ZIP-create operations', () => {
    const html = detectMagicBytes(Buffer.from('<!doctype html><html><body>Halaman</body></html>', 'utf8'));

    expect(() => assertAllowedFile('html.to_pdf', html)).not.toThrow();
    expect(() => assertAllowedFile('doc.to_pdf', html)).toThrowError(expect.objectContaining({ code: ErrorCode.TYPE_MISMATCH }));
    expect(() => assertAllowedFile('archive.zip_create', html)).not.toThrow();
  });

  it('allows SVG only for the dedicated SVG raster operation', () => {
    const svg = detectMagicBytes(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'));
    expect(() => assertAllowedFile('image.svg_to_raster', svg)).not.toThrow();
    expect(() => assertAllowedFile('noop.copy', svg)).toThrowError(expect.objectContaining({ code: ErrorCode.TYPE_MISMATCH }));
    expect(() => assertAllowedFile('archive.zip_create', svg)).toThrowError(expect.objectContaining({ code: ErrorCode.TYPE_MISMATCH }));
    for (const operation of Object.keys(OPERATION_ALLOWLIST) as Array<keyof typeof OPERATION_ALLOWLIST>) {
      if (operation === 'image.svg_to_raster') continue;
      expect(() => assertAllowedFile(operation, svg)).toThrowError(expect.objectContaining({ code: ErrorCode.TYPE_MISMATCH }));
    }
  });
  it('rejects a detected type that does not match the operation', () => {
    const jpeg = detectMagicBytes(Buffer.from([0xff, 0xd8, 0xff]));

    expect(() => assertAllowedFile('pdf.to_txt', jpeg)).toThrowError(expect.objectContaining({ code: ErrorCode.TYPE_MISMATCH }));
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
    for (const mime of [
      'application/vnd.oasis.opendocument.text',
      'application/vnd.oasis.opendocument.spreadsheet',
      'application/vnd.oasis.opendocument.presentation',
      'application/rtf'
    ]) {
      const type = detectMagicBytes(mime === 'application/rtf'
        ? Buffer.from('{\\rtf1}')
        : localZipEntry('mimetype', Buffer.from(mime), 0));
      expect(() => assertAllowedFile('doc.to_pdf', type)).not.toThrow();
    }
    const avif = detectMagicBytes(Buffer.from('....ftypavif....mif1avif'));
    expect(() => assertAllowedFile('image.convert', avif)).not.toThrow();
    expect(() => assertAllowedFile('image.resize', avif)).toThrowError(expect.objectContaining({ code: ErrorCode.TYPE_MISMATCH }));
    expect(() => assertAllowedFile('image.compress', detectMagicBytes(Buffer.from('RIFFxxxxWEBPVP8 ')))).not.toThrow();
    expect(() => assertAllowedFile('archive.zip_extract', detectMagicBytes(localZipEntry('data.txt', Buffer.from('x'))))).not.toThrow();
    expect(() => assertAllowedFile('image.to_pdf', detectMagicBytes(Buffer.from('....ftypheic....'))))
      .toThrowError(expect.objectContaining({ code: ErrorCode.TYPE_MISMATCH }));
    expect(() => assertAllowedFile('image.convert', detectMagicBytes(Buffer.from('GIF89a\x01\x00\x01\x00\x80\x00\x00')))).not.toThrow();
  });
});
