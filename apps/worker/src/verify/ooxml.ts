import { inflateRawSync } from 'node:zlib';
import { lstat, open, type FileHandle } from 'node:fs/promises';

import { AppError, ErrorCode, MAX_OFFICE_OUTPUT_BYTES } from '@berkasly/core';
export { MAX_OFFICE_OUTPUT_BYTES };

const MAX_ZIP_ENTRIES = 10_000;
const MAX_CENTRAL_DIRECTORY_BYTES = 8 * 1024 * 1024;
const MAX_XML_ENTRY_BYTES = 2 * 1024 * 1024;
const MAX_XML_TOTAL_BYTES = 16 * 1024 * 1024;
const ZIP_EOCD_SCAN_BYTES = 65_557;
const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

interface ZipEntry {
  name: string;
  compressedSize: number;
  uncompressedSize: number;
  crc32: number;
  method: number;
  flags: number;
  localOffset: number;
}

export interface OfficePackageMetrics {
  sizeBytes: number;
  tableCount?: number;
  sheetCount?: number;
}

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) === 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function invalidOffice(): AppError {
  return new AppError(ErrorCode.OUTPUT_INVALID, 'Output Office hasil proses tidak valid.');
}

async function readExact(handle: FileHandle, length: number, position: number): Promise<Buffer> {
  const result = Buffer.alloc(length);
  let offset = 0;
  while (offset < length) {
    const read = await handle.read(result, offset, length - offset, position + offset);
    if (read.bytesRead === 0) throw invalidOffice();
    offset += read.bytesRead;
  }
  return result;
}

async function parseDirectory(handle: FileHandle, fileSize: number): Promise<{ entries: Map<string, ZipEntry>; directoryOffset: number }> {
  const tailSize = Math.min(fileSize, ZIP_EOCD_SCAN_BYTES);
  const tail = await readExact(handle, tailSize, fileSize - tailSize);
  let endOffset = -1;
  for (let offset = tail.length - 22; offset >= Math.max(0, tail.length - ZIP_EOCD_SCAN_BYTES); offset -= 1) {
    if (tail.readUInt32LE(offset) === EOCD_SIGNATURE
      && offset + 22 + tail.readUInt16LE(offset + 20) === tail.length) {
      endOffset = offset;
      break;
    }
  }
  if (endOffset < 0) throw invalidOffice();

  const diskNumber = tail.readUInt16LE(endOffset + 4);
  const directoryDisk = tail.readUInt16LE(endOffset + 6);
  const diskEntryCount = tail.readUInt16LE(endOffset + 8);
  const entryCount = tail.readUInt16LE(endOffset + 10);
  const directorySize = tail.readUInt32LE(endOffset + 12);
  const directoryOffset = tail.readUInt32LE(endOffset + 16);
  if (diskNumber !== 0 || directoryDisk !== 0 || diskEntryCount !== entryCount
    || entryCount === 0xffff || entryCount > MAX_ZIP_ENTRIES
    || directorySize > MAX_CENTRAL_DIRECTORY_BYTES
    || directoryOffset > fileSize || directorySize > fileSize - directoryOffset
    || directoryOffset + directorySize !== fileSize - tailSize + endOffset) {
    throw invalidOffice();
  }

  const directory = await readExact(handle, directorySize, directoryOffset);
  const entries = new Map<string, ZipEntry>();
  const localOffsets = new Set<number>();
  let offset = 0;
  for (let index = 0; index < entryCount; index += 1) {
    if (offset + 46 > directory.length || directory.readUInt32LE(offset) !== CENTRAL_SIGNATURE) throw invalidOffice();
    const flags = directory.readUInt16LE(offset + 8);
    const method = directory.readUInt16LE(offset + 10);
    const crc = directory.readUInt32LE(offset + 16);
    const compressedSize = directory.readUInt32LE(offset + 20);
    const uncompressedSize = directory.readUInt32LE(offset + 24);
    const nameLength = directory.readUInt16LE(offset + 28);
    const extraLength = directory.readUInt16LE(offset + 30);
    const commentLength = directory.readUInt16LE(offset + 32);
    const localOffset = directory.readUInt32LE(offset + 42);
    if (localOffsets.has(localOffset) || localOffset >= directoryOffset) throw invalidOffice();
    localOffsets.add(localOffset);
    const nextOffset = offset + 46 + nameLength + extraLength + commentLength;
    if (nextOffset > directory.length) throw invalidOffice();
    const name = new TextDecoder('utf-8', { fatal: true }).decode(directory.subarray(offset + 46, offset + 46 + nameLength));
    if (['[Content_Types].xml', 'word/document.xml', 'xl/workbook.xml'].includes(name)
      || /^xl\/worksheets\/sheet[1-9][0-9]*\.xml$/u.test(name)) {
      if (entries.has(name)) throw invalidOffice();
      entries.set(name, { name, compressedSize, uncompressedSize, crc32: crc, method, flags, localOffset });
    }
    offset = nextOffset;
  }
  if (offset !== directory.length) throw invalidOffice();
  return { entries, directoryOffset };
}

async function readEntry(handle: FileHandle, entry: ZipEntry, directoryOffset: number): Promise<{ xml: string; start: number; end: number }> {
  const allowedFlags = 0x0008 | 0x0800 | (entry.method === 8 ? 0x0006 : 0);
  if ((entry.flags & ~allowedFlags) !== 0 || ![0, 8].includes(entry.method)
    || entry.uncompressedSize <= 0 || entry.uncompressedSize > MAX_XML_ENTRY_BYTES
    || entry.compressedSize > MAX_XML_ENTRY_BYTES || entry.localOffset >= directoryOffset
    || entry.localOffset + 30 > directoryOffset) {
    throw invalidOffice();
  }
  const local = await readExact(handle, 30, entry.localOffset);
  if (local.readUInt32LE(0) !== LOCAL_SIGNATURE) throw invalidOffice();
  const localFlags = local.readUInt16LE(6);
  const localMethod = local.readUInt16LE(8);
  const localCrc = local.readUInt32LE(14);
  const localCompressedSize = local.readUInt32LE(18);
  const localUncompressedSize = local.readUInt32LE(22);
  const localNameLength = local.readUInt16LE(26);
  const localExtraLength = local.readUInt16LE(28);
  const dataOffset = entry.localOffset + 30 + localNameLength + localExtraLength;
  if (dataOffset > directoryOffset || entry.compressedSize > directoryOffset - dataOffset) throw invalidOffice();
  let localName: string;
  try {
    localName = new TextDecoder('utf-8', { fatal: true }).decode(await readExact(handle, localNameLength, entry.localOffset + 30));
  } catch {
    throw invalidOffice();
  }
  const descriptor = (entry.flags & 8) !== 0;
  if (localName !== entry.name || localMethod !== entry.method || localFlags !== entry.flags
    || (!descriptor && (localCrc !== entry.crc32 || localCompressedSize !== entry.compressedSize || localUncompressedSize !== entry.uncompressedSize))) {
    throw invalidOffice();
  }
  const dataEnd = dataOffset + entry.compressedSize;
  let entryEnd = dataEnd;
  if (descriptor) {
    if (dataEnd + 12 > directoryOffset) throw invalidOffice();
    const prefix = await readExact(handle, 4, dataEnd);
    const hasSignature = prefix.readUInt32LE(0) === 0x08074b50;
    const descriptorBytes = await readExact(handle, hasSignature ? 16 : 12, dataEnd);
    const descriptorOffset = hasSignature ? 4 : 0;
    if (descriptorBytes.readUInt32LE(descriptorOffset) !== entry.crc32
      || descriptorBytes.readUInt32LE(descriptorOffset + 4) !== entry.compressedSize
      || descriptorBytes.readUInt32LE(descriptorOffset + 8) !== entry.uncompressedSize) throw invalidOffice();
    entryEnd += descriptorBytes.length;
  }
  const compressed = await readExact(handle, entry.compressedSize, dataOffset);
  let data: Buffer;
  try {
    data = entry.method === 0
      ? compressed
      : inflateRawSync(compressed, { maxOutputLength: MAX_XML_ENTRY_BYTES });
  } catch {
    throw invalidOffice();
  }
  if (data.byteLength !== entry.uncompressedSize || data.byteLength > MAX_XML_ENTRY_BYTES || crc32(data) !== entry.crc32) throw invalidOffice();
  try {
    return { xml: new TextDecoder('utf-8', { fatal: true }).decode(data), start: entry.localOffset, end: entryEnd };
  } catch {
    throw invalidOffice();
  }
}

function assertNoOverlappingEntries(ranges: Array<{ start: number; end: number }>): void {
  ranges.sort((left, right) => left.start - right.start);
  for (let index = 1; index < ranges.length; index += 1) {
    const previous = ranges[index - 1];
    const current = ranges[index];
    if (previous === undefined || current === undefined || previous.end > current.start) throw invalidOffice();
  }
}

function hasContentType(xml: string, partName: string, contentType: string): boolean {
  return xml.match(/<Override\b[^>]*>/gu)?.some((element) => {
    const part = /\bPartName\s*=\s*(["'])(.*?)\1/u.exec(element)?.[2];
    const type = /\bContentType\s*=\s*(["'])(.*?)\1/u.exec(element)?.[2];
    return part === partName && type === contentType;
  }) ?? false;
}

/** Verifies a bounded OOXML package structure and returns its regular-file size. */
export async function verifyOfficeOutput(path: string, mime: string, maxBytes = MAX_OFFICE_OUTPUT_BYTES): Promise<OfficePackageMetrics> {
  let handle: FileHandle | undefined;
  try {
    const file = await lstat(path);
    if (!file.isFile() || file.size <= 0 || file.size > maxBytes) throw invalidOffice();
    if (mime !== DOCX_MIME && mime !== XLSX_MIME) throw invalidOffice();
    handle = await open(path, 'r');
    const { entries, directoryOffset } = await parseDirectory(handle, file.size);
    const typesEntry = entries.get('[Content_Types].xml');
    const document = mime === DOCX_MIME ? entries.get('word/document.xml') : undefined;
    const workbook = mime === XLSX_MIME ? entries.get('xl/workbook.xml') : undefined;
    const worksheetEntries = mime === XLSX_MIME
      ? [...entries.values()].filter((entry) => /^xl\/worksheets\/sheet[1-9][0-9]*\.xml$/u.test(entry.name))
      : [];
    if (typesEntry === undefined) throw invalidOffice();
    const requiredEntries = [typesEntry, ...(document === undefined ? [] : [document]), ...(workbook === undefined ? [] : [workbook]), ...worksheetEntries];
    const totalXmlBytes = requiredEntries.reduce((total, entry) => total + entry.uncompressedSize, 0);
    if (totalXmlBytes > MAX_XML_TOTAL_BYTES) throw invalidOffice();
    const ranges: Array<{ start: number; end: number }> = [];
    const typesPart = await readEntry(handle, typesEntry, directoryOffset);
    ranges.push({ start: typesPart.start, end: typesPart.end });
    if (mime === DOCX_MIME) {
      if (document === undefined
        || !hasContentType(typesPart.xml, '/word/document.xml', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml')) throw invalidOffice();
      const documentPart = await readEntry(handle, document, directoryOffset);
      ranges.push({ start: documentPart.start, end: documentPart.end });
      const tableCount = documentPart.xml.match(/<w:tbl(?:\s|>)/gu)?.length ?? 0;
      if (!/<w:document(?:\s|>)/u.test(documentPart.xml) || !/<w:body(?:\s|\/|>)/u.test(documentPart.xml)) throw invalidOffice();
      assertNoOverlappingEntries(ranges);
      return { sizeBytes: file.size, tableCount };
    }
    if (workbook === undefined || worksheetEntries.length === 0
      || !hasContentType(typesPart.xml, '/xl/workbook.xml', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml')) throw invalidOffice();
    const workbookPart = await readEntry(handle, workbook, directoryOffset);
    ranges.push({ start: workbookPart.start, end: workbookPart.end });
    if (!/<(?:\w+:)?workbook(?:\s|>)/u.test(workbookPart.xml)) throw invalidOffice();
    const sheetCount = workbookPart.xml.match(/<(?:\w+:)?sheet(?:\s|>)/gu)?.length ?? 0;
    if (sheetCount !== worksheetEntries.length) throw invalidOffice();
    for (const worksheet of worksheetEntries) {
      const worksheetPart = await readEntry(handle, worksheet, directoryOffset);
      ranges.push({ start: worksheetPart.start, end: worksheetPart.end });
      if (!hasContentType(typesPart.xml, `/${worksheet.name}`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml')
        || !/<(?:\w+:)?worksheet(?:\s|\/|>)/u.test(worksheetPart.xml)) throw invalidOffice();
    }
    assertNoOverlappingEntries(ranges);
    return { sizeBytes: file.size, sheetCount };
  } catch (cause) {
    if (cause instanceof AppError) throw cause;
    throw invalidOffice();
  } finally {
    await handle?.close().catch(() => undefined);
  }
}
