import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { truncate } from 'node:fs/promises';

import { AppError, ErrorCode, MAX_MAGIC_SCAN_BYTES } from '@berkasly/core';
import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { verifyOutput, type PdfExecutor } from './verify.js';
import { createPdfThumbnail, verifyPdf } from './verify/pdf.js';
import { createImageThumbnail } from './verify/image.js';
import { DOCX_MIME, MAX_OFFICE_OUTPUT_BYTES, XLSX_MIME } from './verify/ooxml.js';

const PDF = Buffer.from('%PDF-1.7\nfixture\n', 'ascii');
const roots: string[] = [];

function checksum(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) === 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

interface ZipFixtureEntry {
  name: string;
  contents: string;
  descriptor?: boolean;
}

function zip(entries: ZipFixtureEntry[], corruptDescriptor = false): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let localOffset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const contents = Buffer.from(entry.contents, 'utf8');
    const crc = checksum(contents);
    const descriptor = entry.descriptor ?? false;
    const local = Buffer.alloc(30 + name.length + contents.length + (descriptor ? 16 : 0));
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(descriptor ? 0x0008 : 0, 6);
    if (!descriptor) {
      local.writeUInt32LE(crc, 14);
      local.writeUInt32LE(contents.length, 18);
      local.writeUInt32LE(contents.length, 22);
    }
    local.writeUInt16LE(name.length, 26);
    name.copy(local, 30);
    contents.copy(local, 30 + name.length);
    if (descriptor) {
      const descriptorOffset = 30 + name.length + contents.length;
      local.writeUInt32LE(0x08074b50, descriptorOffset);
      local.writeUInt32LE(corruptDescriptor ? (crc ^ 1) >>> 0 : crc, descriptorOffset + 4);
      local.writeUInt32LE(contents.length, descriptorOffset + 8);
      local.writeUInt32LE(contents.length, descriptorOffset + 12);
    }
    locals.push(local);

    const record = Buffer.alloc(46 + name.length);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(20, 4);
    record.writeUInt16LE(20, 6);
    record.writeUInt16LE(descriptor ? 0x0008 : 0, 8);
    record.writeUInt32LE(crc, 16);
    record.writeUInt32LE(contents.length, 20);
    record.writeUInt32LE(contents.length, 24);
    record.writeUInt16LE(name.length, 28);
    record.writeUInt32LE(localOffset, 42);
    name.copy(record, 46);
    central.push(record);
    localOffset += local.length;
  }
  const directory = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(directory.length, 12);
  eocd.writeUInt32LE(localOffset, 16);
  return Buffer.concat([...locals, directory, eocd]);
}

function docxFixture(): Buffer {
  return zip([
    { name: '[Content_Types].xml', contents: '<Types><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>' },
    { name: 'word/document.xml', contents: '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl></w:tbl><w:tbl></w:tbl></w:body></w:document>' }
  ]);
}

function localHeaderOffset(bytes: Buffer, name: string): number {
  const nameBytes = Buffer.from(name, 'utf8');
  let searchFrom = 0;
  while (searchFrom < bytes.byteLength) {
    const nameOffset = bytes.indexOf(nameBytes, searchFrom);
    if (nameOffset < 0) break;
    const headerOffset = nameOffset - 30;
    if (headerOffset >= 0 && bytes.readUInt32LE(headerOffset) === 0x04034b50) return headerOffset;
    searchFrom = nameOffset + 1;
  }
  throw new Error(`ZIP local header not found for ${name}`);
}

function xlsxFixture(): Buffer {
  return zip([
    { name: '[Content_Types].xml', contents: '<Types><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>' },
    { name: 'xl/workbook.xml', contents: '<workbook><sheets><sheet name="Sheet1" sheetId="1"/></sheets></workbook>' },
    { name: 'xl/worksheets/sheet1.xml', contents: '<worksheet/>' }
  ]);
}

async function fixture(): Promise<{ root: string; workDir: string; path: string }> {
  const root = await mkdtemp(join(tmpdir(), 'berkasly-verify-'));
  roots.push(root);
  const workDir = join(root, 'work');
  const { mkdir } = await import('node:fs/promises');
  await mkdir(workDir);
  const path = join(workDir, 'output.pdf');
  await writeFile(path, PDF);
  return { root, workDir, path };
}

afterEach(async () => {
  while (roots.length > 0) {
    const root = roots.pop();
    if (root !== undefined) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

const pdf = (path: string) => ({ path, mime: 'application/pdf', suggestedName: 'output.pdf', role: 'OUTPUT' as const });

const image = (path: string, mime: string) => ({ path, mime, suggestedName: 'output', role: 'OUTPUT' as const });

async function imageFixture(): Promise<{ root: string; workDir: string; path: string }> {
  const root = await mkdtemp(join(tmpdir(), 'berkasly-image-verify-'));
  roots.push(root);
  const workDir = join(root, 'work');
  const { mkdir } = await import('node:fs/promises');
  await mkdir(workDir);
  const path = join(workDir, 'output.png');
  await sharp({ create: { width: 4, height: 3, channels: 4, background: { r: 20, g: 80, b: 160, alpha: 1 } } }).png().toFile(path);
  return { root, workDir, path };
}

describe('PDF verifier and thumbnail', () => {
  it.each([MAX_MAGIC_SCAN_BYTES - 1, MAX_MAGIC_SCAN_BYTES])(
    'verifies UTF-8 TXT output when a multibyte character starts at byte %s', async (prefixLength) => {
      const item = await fixture();
      const path = join(item.workDir, 'output.txt');
      await writeFile(path, `${'x'.repeat(prefixLength)}🌏`, 'utf8');

      await expect(verifyOutput(image(path, 'text/plain; charset=utf-8'), item.workDir)).resolves.toMatchObject({
        mime: 'text/plain; charset=utf-8'
      });
    }
  );
  it('counts DOCX tables and XLSX sheets from verified XML entries', async () => {
    const item = await fixture();
    const docxPath = join(item.workDir, 'counted.docx');
    const xlsxPath = join(item.workDir, 'counted.xlsx');
    await writeFile(docxPath, docxFixture());
    await writeFile(xlsxPath, zip([
      { name: '[Content_Types].xml', contents: '<Types><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>' },
      { name: 'xl/workbook.xml', contents: '<workbook><sheets><sheet name="Sheet1" sheetId="1"/><sheet name="Sheet2" sheetId="2"/></sheets></workbook>' },
      { name: 'xl/worksheets/sheet1.xml', contents: '<worksheet/>' },
      { name: 'xl/worksheets/sheet2.xml', contents: '<worksheet/>' }
    ]));
    const odtMime = 'application/vnd.oasis.opendocument.text';
    const odtPath = join(item.workDir, 'counted.odt');
    const invalidOdtPath = join(item.workDir, 'invalid.odt');
    await writeFile(odtPath, zip([{ name: 'mimetype', contents: odtMime }]));
    await writeFile(invalidOdtPath, zip([{ name: 'content.xml', contents: '<document/>' }]));
    expect(await verifyOutput(image(odtPath, odtMime), item.workDir)).toMatchObject({ mime: odtMime });
    await expect(verifyOutput(image(invalidOdtPath, odtMime), item.workDir)).rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });

    expect(await verifyOutput(image(docxPath, DOCX_MIME), item.workDir)).toMatchObject({ officeTableCount: 2 });
    expect(await verifyOutput(image(xlsxPath, XLSX_MIME), item.workDir)).toMatchObject({ officeSheetCount: 2 });
  });

  it('verifies large ODF packages without accepting arbitrary ZIP output', async () => {
    const item = await fixture();
    const odtMime = 'application/vnd.oasis.opendocument.text';
    const largeOdtPath = join(item.workDir, 'large.odt');
    const largeZipPath = join(item.workDir, 'large.zip');
    const boundaryOdtPath = join(item.workDir, 'boundary.odt');
    const boundaryZipPath = join(item.workDir, 'boundary.zip');
    const content = 'x'.repeat(MAX_MAGIC_SCAN_BYTES + 1024);
    const boundaryContent = 'x'.repeat(MAX_MAGIC_SCAN_BYTES - 30 - Buffer.byteLength('mimetype') - Buffer.byteLength(odtMime)
      - 30 - Buffer.byteLength('content.xml') - 1);
    await writeFile(largeOdtPath, zip([
      { name: 'mimetype', contents: odtMime },
      { name: 'content.xml', contents: content }
    ]));
    await writeFile(largeZipPath, zip([{ name: 'content.xml', contents: content }]));
    await writeFile(boundaryOdtPath, zip([
      { name: 'mimetype', contents: odtMime },
      { name: 'content.xml', contents: boundaryContent }
    ]));
    await writeFile(boundaryZipPath, zip([{ name: 'content.xml', contents: boundaryContent }]));

    await expect(verifyOutput(image(largeOdtPath, odtMime), item.workDir)).resolves.toMatchObject({ mime: odtMime });
    await expect(verifyOutput(image(largeZipPath, odtMime), item.workDir)).rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });
    await expect(verifyOutput(image(boundaryOdtPath, odtMime), item.workDir)).resolves.toMatchObject({ mime: odtMime });
    await expect(verifyOutput(image(boundaryZipPath, odtMime), item.workDir)).rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });
  });

  it('accepts structurally valid DOCX and XLSX packages', async () => {
    const item = await fixture();
    const docxPath = join(item.workDir, 'valid.docx');
    const xlsxPath = join(item.workDir, 'valid.xlsx');
    await writeFile(docxPath, docxFixture());
    await writeFile(xlsxPath, xlsxFixture());
    expect(await verifyOutput(image(docxPath, DOCX_MIME), item.workDir)).toMatchObject({ mime: DOCX_MIME });
    expect(await verifyOutput(image(xlsxPath, XLSX_MIME), item.workDir)).toMatchObject({ mime: XLSX_MIME });
  });

  it('accepts OOXML entries with validated ZIP data descriptors', async () => {
    const item = await fixture();
    const path = join(item.workDir, 'descriptor.docx');
    await writeFile(path, zip([
      { name: '[Content_Types].xml', contents: '<Types><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>', descriptor: true },
      { name: 'word/document.xml', contents: '<w:document><w:body/></w:document>', descriptor: true }
    ]));
    await expect(verifyOutput(image(path, DOCX_MIME), item.workDir)).resolves.toMatchObject({ officeTableCount: 0 });
    await writeFile(path, zip([
      { name: '[Content_Types].xml', contents: '<Types><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>', descriptor: true },
      { name: 'word/document.xml', contents: '<w:document><w:body/></w:document>', descriptor: true }
    ], true));
    await expect(verifyOutput(image(path, DOCX_MIME), item.workDir)).rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });
  });

  it('rejects corrupt Office payload CRCs and local-header mismatches', async () => {
    const item = await fixture();
    const path = join(item.workDir, 'corrupt.docx');
    const bytes = docxFixture();
    const localOffset = localHeaderOffset(bytes, 'word/document.xml');
    const nameLength = bytes.readUInt16LE(localOffset + 26);
    const dataOffset = localOffset + 30 + nameLength + bytes.readUInt16LE(localOffset + 28);
    bytes[dataOffset] = (bytes[dataOffset] ?? 0) ^ 1;
    await writeFile(path, bytes);
    await expect(verifyOutput(image(path, DOCX_MIME), item.workDir)).rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });

    const badHeader = docxFixture();
    const headerOffset = localHeaderOffset(badHeader, 'word/document.xml');
    badHeader.writeUInt16LE(8, headerOffset + 8);
    await writeFile(path, badHeader);
    await expect(verifyOutput(image(path, DOCX_MIME), item.workDir)).rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });
  });

  it('rejects workbooks whose worksheet records and parts do not match', async () => {
    const item = await fixture();
    const path = join(item.workDir, 'mismatched.xlsx');
    await writeFile(path, zip([
      { name: '[Content_Types].xml', contents: '<Types><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>' },
      { name: 'xl/workbook.xml', contents: '<workbook><sheets><sheet name="Sheet1" sheetId="1"/><sheet name="Sheet2" sheetId="2"/></sheets></workbook>' },
      { name: 'xl/worksheets/sheet1.xml', contents: '<worksheet/>' }
    ]));
    await expect(verifyOutput(image(path, XLSX_MIME), item.workDir)).rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });
  });

  it('rejects non-ZIP trailing bytes after the central directory', async () => {
    const item = await fixture();
    const path = join(item.workDir, 'trailing.docx');
    await writeFile(path, Buffer.concat([docxFixture(), Buffer.from('unexpected')]));
    await expect(verifyOutput(image(path, DOCX_MIME), item.workDir)).rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });
  });

  it('rejects ZIP files missing required Office package parts', async () => {
    const item = await fixture();
    const path = join(item.workDir, 'incomplete.docx');
    await writeFile(path, zip([{ name: '[Content_Types].xml', contents: '<Types/>' }]));
    await expect(verifyOutput(image(path, DOCX_MIME), item.workDir))
      .rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });

    const badXlsxPath = join(item.workDir, 'incomplete.xlsx');
    await writeFile(badXlsxPath, zip([
      { name: '[Content_Types].xml', contents: '<Types/>' },
      { name: 'xl/workbook.xml', contents: '<workbook/>' }
    ]));
    await expect(verifyOutput(image(badXlsxPath, XLSX_MIME), item.workDir))
      .rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });
  });

  it('rejects Office outputs above the 100 MiB cap before ZIP parsing', async () => {
    const item = await fixture();
    const path = join(item.workDir, 'oversized.docx');
    await writeFile(path, docxFixture());
    await truncate(path, MAX_OFFICE_OUTPUT_BYTES + 1);
    await expect(verifyOutput(image(path, DOCX_MIME), item.workDir))
      .rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });
  });

  it('rejects Office output above a caller-provided budget before ZIP parsing', async () => {
    const item = await fixture();
    const path = join(item.workDir, 'budget.docx');
    await writeFile(path, docxFixture());
    await expect(verifyOutput(image(path, DOCX_MIME), item.workDir, { maxOfficeOutputBytes: 1 }))
      .rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });
  });

  it('verifies image metadata, dimensions, and format through Sharp', async () => {
    const item = await imageFixture();
    const verified = await verifyOutput(image(item.path, 'image/png'), item.workDir);
    expect(verified).toMatchObject({ mime: 'image/png', width: 4, height: 3 });
  });

  it('rejects PNG output above the operation-specific edge cap even when pixel capacity allows it', async () => {
    const item = await imageFixture();
    await sharp({ create: { width: 11, height: 1, channels: 4, background: '#000' } }).png().toFile(item.path);
    await expect(verifyOutput(image(item.path, 'image/png'), item.workDir, { maxImagePixels: 100_000, maxImageEdge: 10 }))
      .rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });
  });

  it('accepts AVIF output only when AVIF brand and image decode are both valid', async () => {
    const item = await imageFixture();
    const bytes = await sharp(item.path).avif().toBuffer();
    await writeFile(item.path, bytes);
    await expect(verifyOutput(image(item.path, 'image/avif'), item.workDir))
      .resolves.toMatchObject({ mime: 'image/avif', width: 4, height: 3 });
    await writeFile(item.path, bytes.subarray(0, 396));
    await expect(verifyOutput(image(item.path, 'image/avif'), item.workDir))
      .rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });
    const heif = await readFile(new URL('../../../tests/fixtures/image-heic-orientation-6.heic', import.meta.url));
    await writeFile(item.path, heif);
    await expect(verifyOutput(image(item.path, 'image/avif'), item.workDir))
      .rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });
    const malformedBrand = Buffer.from(bytes);
    malformedBrand.write('heic', 8, 'ascii');
    malformedBrand.write('mif1', 20, 'ascii');
    await writeFile(item.path, malformedBrand);
    await expect(verifyOutput(image(item.path, 'image/avif'), item.workDir))
      .rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });
  });

  it('rejects an image with a mismatched expected format or corrupt bytes', async () => {
    const item = await imageFixture();
    await expect(verifyOutput(image(item.path, 'image/jpeg'), item.workDir))
      .rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });
    await writeFile(item.path, Buffer.from('not an image', 'ascii'));
    await expect(verifyOutput(image(item.path, 'image/png'), item.workDir))
      .rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });
  });

  it('preserves cancellation during image verification', async () => {
    const item = await imageFixture();
    const controller = new AbortController();
    controller.abort();
    await expect(verifyOutput(image(item.path, 'image/png'), item.workDir, { signal: controller.signal }))
      .rejects.toMatchObject({ code: ErrorCode.CANCELLED });
  });

  it('rejects an empty PDF before invoking qpdf', async () => {
    const item = await fixture();
    await writeFile(item.path, Buffer.alloc(0));
    const executor = vi.fn<PdfExecutor>();
    await expect(verifyPdf(item.path, executor)).rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });
    expect(executor).not.toHaveBeenCalled();
  });

  it('renders only page one at 60 DPI as a PNG preview', async () => {
    const item = await fixture();
    const executor = vi.fn<PdfExecutor>(async (_command, args) => {
      const prefix = args?.at(-1);
      if (prefix === undefined) throw new Error('missing prefix');
      await writeFile(`${prefix}.png`, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]));
      return { stdout: '', stderr: '', exitCode: 0, signal: null };
    });

    const preview = await createPdfThumbnail(item.path, item.workDir, 'laporan.pdf', executor);
    expect(preview).toMatchObject({ mime: 'image/png', role: 'PREVIEW', suggestedName: 'laporan-preview.png' });
    expect(executor).toHaveBeenCalledWith(
      'pdftoppm',
      ['-r', '60', '-f', '1', '-l', '1', '-singlefile', '-png', item.path, expect.stringContaining('output-preview')],
      expect.objectContaining({ timeoutMs: 30_000 })
    );
  });

  it('maps a failed thumbnail renderer to OUTPUT_INVALID', async () => {
    const item = await fixture();
    const executor = vi.fn<PdfExecutor>(async () => ({ stdout: '', stderr: 'renderer failed', exitCode: 1, signal: null }));
    await expect(createPdfThumbnail(item.path, item.workDir, 'laporan.pdf', executor))
      .rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });
  });

  it('passes the supplied password file to both QPDF validation calls', async () => {
    const item = await fixture();
    const passwordFile = join(item.workDir, 'password.txt');
    await writeFile(passwordFile, 'user secret\n', { mode: 0o600 });
    const executor = vi.fn<PdfExecutor>(async (_command, args) => ({
      stdout: args?.[1] === '--show-npages' ? '1\n' : '',
      stderr: '',
      exitCode: 0,
      signal: null
    }));

    await verifyPdf(item.path, executor, undefined, undefined, passwordFile);

    expect(executor).toHaveBeenNthCalledWith(1, 'qpdf', [`--password-file=${passwordFile}`, '--check', item.path], expect.any(Object));
    expect(executor).toHaveBeenNthCalledWith(2, 'qpdf', [`--password-file=${passwordFile}`, '--show-npages', item.path], expect.any(Object));
  });

  it('runs qpdf check and requires a positive page count', async () => {
    const item = await fixture();
    const executor = vi.fn<PdfExecutor>(async (_command, args) => ({
      stdout: args?.[0] === '--show-npages' ? '1\n' : '',
      stderr: '',
      exitCode: 0,
      signal: null
    }));

    const verified = await verifyOutput(pdf(item.path), item.workDir, { pdfExecutor: executor });
    expect(verified.sizeBytes).toBe(PDF.byteLength);
    expect(verified.pageCount).toBe(1);
    expect(executor).toHaveBeenNthCalledWith(1, 'qpdf', ['--check', item.path], expect.any(Object));
    expect(executor).toHaveBeenNthCalledWith(2, 'qpdf', ['--show-npages', item.path], expect.any(Object));
  });

  it('rejects a non-positive or malformed page count', async () => {
    const item = await fixture();
    const executor = vi.fn<PdfExecutor>(async () => ({ stdout: '0\n', stderr: '', exitCode: 0, signal: null }));
    await expect(verifyPdf(item.path, executor)).rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });

    const malformed = vi.fn<PdfExecutor>(async () => ({ stdout: '1 page\n', stderr: '', exitCode: 0, signal: null }));
    await expect(verifyPdf(item.path, malformed)).rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });
  });

  it('rejects output above the configured page limit', async () => {
    const item = await fixture();
    const executor = vi.fn<PdfExecutor>(async (_command, args) => ({
      stdout: args?.[0] === '--show-npages' ? '3\n' : '',
      stderr: '',
      exitCode: 0,
      signal: null
    }));
    await expect(verifyPdf(item.path, executor, undefined, 2)).rejects.toMatchObject({ code: ErrorCode.RESOURCE_LIMIT });
  });

  it('maps qpdf validation failure to OUTPUT_INVALID', async () => {
    const item = await fixture();
    const executor: PdfExecutor = vi.fn(async () => ({ stdout: '', stderr: 'invalid', exitCode: 2, signal: null }));
    await expect(verifyOutput(pdf(item.path), item.workDir, { pdfExecutor: executor }))
      .rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });
  });

  it('preserves qpdf unavailability', async () => {
    const item = await fixture();
    const executor: PdfExecutor = vi.fn(async () => {
      throw new AppError(ErrorCode.ENGINE_UNAVAILABLE, 'qpdf tidak tersedia');
    });
    await expect(verifyOutput(pdf(item.path), item.workDir, { pdfExecutor: executor }))
      .rejects.toMatchObject({ code: ErrorCode.ENGINE_UNAVAILABLE });
  });

  it('cleans a partial thumbnail when rendering fails', async () => {
    const item = await fixture();
    const executor = vi.fn<PdfExecutor>(async (_command, args) => {
      const prefix = args?.at(-1);
      if (prefix === undefined) throw new Error('missing prefix');
      await writeFile(`${prefix}.png`, Buffer.from([0x89]));
      return { stdout: '', stderr: '', exitCode: 1, signal: null };
    });
    await expect(createPdfThumbnail(item.path, item.workDir, 'output.pdf', executor))
      .rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });
    await expect(import('node:fs/promises').then(({ stat }) => stat(`${item.workDir}/output-preview.png`)))
      .rejects.toThrow();
  });

  it('creates a bounded WebP image preview and removes partial output on failure', async () => {
    const item = await imageFixture();
    const largePath = `${item.workDir}/large.png`;
    await sharp({ create: { width: 2400, height: 1200, channels: 3, background: { r: 20, g: 80, b: 160 } } }).png().toFile(largePath);
    const preview = await createImageThumbnail(largePath, item.workDir, 'foto.png', 'thumbnail', undefined, 10_000_000);
    expect(preview).toMatchObject({ mime: 'image/webp', role: 'PREVIEW', suggestedName: 'foto-preview.webp' });
    const previewBytes = await import('node:fs/promises').then(({ readFile }) => readFile(preview.path));
    const previewMetadata = await sharp(previewBytes).metadata();
    expect(previewMetadata).toMatchObject({ format: 'webp', width: 1600, height: 800 });

    await expect(createImageThumbnail(`${item.workDir}/missing.png`, item.workDir, 'foto.png', 'broken'))
      .rejects.toMatchObject({ code: ErrorCode.OUTPUT_INVALID });
    await expect(import('node:fs/promises').then(({ stat }) => stat(`${item.workDir}/broken-image-preview.webp`)))
      .rejects.toThrow();
  });
});
