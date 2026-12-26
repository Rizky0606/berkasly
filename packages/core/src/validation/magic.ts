import { inflateRawSync } from 'node:zlib';

import { AppError, ErrorCode } from '../errors.js';

export const FileType = {
  PDF: 'pdf',
  JPEG: 'jpeg',
  PNG: 'png',
  WEBP: 'webp',
  GIF: 'gif',
  HEIF: 'heif',
  AVIF: 'avif',
  SVG: 'svg',
  ODT: 'odt',
  ODS: 'ods',
  ODP: 'odp',
  RTF: 'rtf',
  ZIP: 'zip',
  DOCX: 'docx',
  XLSX: 'xlsx',
  PPTX: 'pptx',
  HTML: 'html',
  TXT: 'txt'
} as const;

export type FileType = (typeof FileType)[keyof typeof FileType];

export interface DetectedFile {
  type: FileType;
  mime: string;
  extension: string;
}

const FILE_METADATA: Record<FileType, Omit<DetectedFile, 'type'>> = {
  pdf: { mime: 'application/pdf', extension: 'pdf' },
  jpeg: { mime: 'image/jpeg', extension: 'jpg' },
  png: { mime: 'image/png', extension: 'png' },
  webp: { mime: 'image/webp', extension: 'webp' },
  gif: { mime: 'image/gif', extension: 'gif' },
  heif: { mime: 'image/heif', extension: 'heic' },
  avif: { mime: 'image/avif', extension: 'avif' },
  svg: { mime: 'image/svg+xml', extension: 'svg' },
  odt: { mime: 'application/vnd.oasis.opendocument.text', extension: 'odt' },
  ods: { mime: 'application/vnd.oasis.opendocument.spreadsheet', extension: 'ods' },
  odp: { mime: 'application/vnd.oasis.opendocument.presentation', extension: 'odp' },
  rtf: { mime: 'application/rtf', extension: 'rtf' },
  zip: { mime: 'application/zip', extension: 'zip' },
  docx: { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', extension: 'docx' },
  xlsx: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', extension: 'xlsx' },
  pptx: { mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', extension: 'pptx' },
  html: { mime: 'text/html', extension: 'html' },
  txt: { mime: 'text/plain; charset=utf-8', extension: 'txt' }
};

export const MAX_MAGIC_SCAN_BYTES = 2 * 1024 * 1024;
const ZIP_MAX_SCAN_BYTES = MAX_MAGIC_SCAN_BYTES;
const OOXML_CONTENT_TYPES_PATH = '[Content_Types].xml';
const ODF_MIMETYPE_PATH = 'mimetype';
const ODF_MIMETYPES = {
  odt: 'application/vnd.oasis.opendocument.text',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odp: 'application/vnd.oasis.opendocument.presentation'
} as const;
const OOXML_CONTENT_TYPES = {
  docx: 'wordprocessingml.document.main+xml',
  xlsx: 'spreadsheetml.sheet.main+xml',
  pptx: 'presentationml.presentation.main+xml'
} as const;

type OoxmlType = keyof typeof OOXML_CONTENT_TYPES;

function detected(type: FileType): DetectedFile {
  return { type, ...FILE_METADATA[type] };
}

function startsWithBytes(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
  if (bytes.length < offset + signature.length) {
    return false;
  }
  return signature.every((value, index) => bytes[offset + index] === value);
}

function ascii(bytes: Uint8Array, offset: number, length: number): string {
  return Buffer.from(bytes.subarray(offset, offset + length)).toString('latin1');
}

export function hasAvifBrand(bytes: Uint8Array): boolean {
  if (ascii(bytes, 4, 4) !== 'ftyp' || bytes.length < 16) return false;
  const majorBrand = ascii(bytes, 8, 4);
  if (majorBrand === 'avif' || majorBrand === 'avis') return true;
  for (let offset = 16; offset + 4 <= Math.min(bytes.length, 272); offset += 4) {
    const brand = ascii(bytes, offset, 4);
    if (brand === 'avif' || brand === 'avis') return true;
  }
  return false;
}

function isHeif(bytes: Uint8Array): boolean {
  if (ascii(bytes, 4, 4) !== 'ftyp' || bytes.length < 16) {
    return false;
  }

  const majorBrand = ascii(bytes, 8, 4);
  const compatibleBrands = ascii(bytes, 16, Math.min(bytes.length - 16, 256));
  return /^(?:heic|heix|hevc|hevx|mif1|msf1)$/u.test(majorBrand)
    || /(?:heic|heix|hevc|hevx|mif1|msf1)/u.test(compatibleBrands);
}

function findEndOfCentralDirectory(bytes: Uint8Array): number {
  const start = Math.max(0, bytes.length - 65_557);
  for (let offset = bytes.length - 22; offset >= start; offset -= 1) {
    if (startsWithBytes(bytes, [0x50, 0x4b, 0x05, 0x06], offset)) {
      return offset;
    }
  }
  return -1;
}

function readUint16(bytes: Uint8Array, offset: number): number | null {
  if (offset < 0 || offset + 2 > bytes.length) {
    return null;
  }
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8);
}

function readUint32(bytes: Uint8Array, offset: number): number | null {
  if (offset < 0 || offset + 4 > bytes.length) {
    return null;
  }
  return (bytes[offset] ?? 0)
    | ((bytes[offset + 1] ?? 0) << 8)
    | ((bytes[offset + 2] ?? 0) << 16)
    | ((bytes[offset + 3] ?? 0) * 0x1000000);
}

export interface ZipEntry {
  name: string;
  compressedSize: number;
  uncompressedSize: number;
  compressionMethod: number;
  flags: number;
  crc: number;
  localHeaderOffset: number;
}

function readZipEntry(bytes: Uint8Array, expectedName = OOXML_CONTENT_TYPES_PATH, archiveOffset = 0): ZipEntry | null {
  const endOffset = findEndOfCentralDirectory(bytes);
  if (endOffset < 0) {
    return null;
  }

  const entryCount = readUint16(bytes, endOffset + 10);
  const centralDirectorySize = readUint32(bytes, endOffset + 12);
  const centralDirectoryOffset = readUint32(bytes, endOffset + 16);
  const directoryOffset = centralDirectoryOffset === null ? null : centralDirectoryOffset - archiveOffset;
  if (entryCount === null || centralDirectorySize === null || directoryOffset === null
    || directoryOffset < 0 || directoryOffset + centralDirectorySize > bytes.length) {
    return null;
  }

  let offset = directoryOffset;
  for (let index = 0; index < entryCount; index += 1) {
    if (!startsWithBytes(bytes, [0x50, 0x4b, 0x01, 0x02], offset)) {
      return null;
    }
    const compressedSize = readUint32(bytes, offset + 20);
    const uncompressedSize = readUint32(bytes, offset + 24);
    const nameLength = readUint16(bytes, offset + 28);
    const extraLength = readUint16(bytes, offset + 30);
    const commentLength = readUint16(bytes, offset + 32);
    const flags = readUint16(bytes, offset + 8);
    const compressionMethod = readUint16(bytes, offset + 10);
    const crc = readUint32(bytes, offset + 16);
    const localHeaderOffset = readUint32(bytes, offset + 42);
    if (compressedSize === null || uncompressedSize === null || nameLength === null || extraLength === null
      || commentLength === null || flags === null || compressionMethod === null || crc === null || localHeaderOffset === null) {
      return null;
    }
    const nameStart = offset + 46;
    const nextOffset = nameStart + nameLength + extraLength + commentLength;
    if (nextOffset > bytes.length) {
      return null;
    }
    const name = ascii(bytes, nameStart, nameLength);
    if (name === expectedName) {
      return { name, compressedSize, uncompressedSize, compressionMethod, flags, crc, localHeaderOffset };
    }
    offset = nextOffset;
  }
  return null;
}

function readZipEntryFromParts(
  tail: Uint8Array,
  totalSize: number,
  expectedName: string
): ZipEntry | null {
  const tailStart = totalSize - tail.byteLength;
  if (tailStart <= 0) return readZipEntry(tail, expectedName);
  return readZipEntry(tail, expectedName, tailStart);
}

function readZipEntryData(bytes: Uint8Array, entry: ZipEntry, baseOffset = 0): Uint8Array | null {
  if (entry.uncompressedSize > ZIP_MAX_SCAN_BYTES || entry.compressedSize > ZIP_MAX_SCAN_BYTES) {
    return null;
  }
  const localOffset = entry.localHeaderOffset - baseOffset;
  if (localOffset < 0 || localOffset + 30 > bytes.length) {
    return null;
  }
  if (!startsWithBytes(bytes, [0x50, 0x4b, 0x03, 0x04], localOffset)) {
    return null;
  }
  const nameLength = readUint16(bytes, localOffset + 26);
  const extraLength = readUint16(bytes, localOffset + 28);
  if (nameLength === null || extraLength === null) {
    return null;
  }
  const dataStart = localOffset + 30 + nameLength + extraLength;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataStart < 0 || dataEnd > bytes.length) {
    return null;
  }
  const compressed = bytes.subarray(dataStart, dataEnd);
  try {
    if (entry.compressionMethod === 0) {
      return compressed;
    }
    if (entry.compressionMethod === 8) {
      return new Uint8Array(inflateRawSync(compressed, { maxOutputLength: ZIP_MAX_SCAN_BYTES }));
    }
  } catch {
    return null;
  }
  return null;
}

export function findOoxmlContentTypesEntryFromParts(tailInput: Uint8Array, totalSize: number): ZipEntry | null {
  const tail = tailInput instanceof Uint8Array ? tailInput : new Uint8Array(tailInput);
  return readZipEntryFromParts(tail, totalSize, OOXML_CONTENT_TYPES_PATH);
}

export function detectOfficeTypeFromEntrySlice(
  bytesInput: Uint8Array,
  entry: ZipEntry,
  baseOffset = 0
): DetectedFile | null {
  const bytes = bytesInput instanceof Uint8Array ? bytesInput : new Uint8Array(bytesInput);
  const contentTypes = readZipEntryData(bytes, entry, baseOffset);
  if (contentTypes === null) {
    return null;
  }
  let xml: string;
  try {
    xml = new TextDecoder('utf-8', { fatal: true }).decode(contentTypes);
  } catch {
    return null;
  }
  for (const [type, contentType] of Object.entries(OOXML_CONTENT_TYPES) as [OoxmlType, string][]) {
    if (xml.includes(contentType)) {
      return detected(type);
    }
  }
  return null;
}

function detectOpenDocumentType(
  bytes: Uint8Array,
  entry = readZipEntry(bytes, ODF_MIMETYPE_PATH)
): keyof typeof ODF_MIMETYPES | null {
  if (entry === null || entry.localHeaderOffset !== 0 || entry.flags !== 0 || entry.compressionMethod !== 0
    || entry.compressedSize !== entry.uncompressedSize || entry.uncompressedSize > ZIP_MAX_SCAN_BYTES
    || !startsWithBytes(bytes, [0x50, 0x4b, 0x03, 0x04], 0)) return null;
  const localFlags = readUint16(bytes, 6);
  const localMethod = readUint16(bytes, 8);
  const localCrc = readUint32(bytes, 14);
  const localCompressedSize = readUint32(bytes, 18);
  const localUncompressedSize = readUint32(bytes, 22);
  const nameLength = readUint16(bytes, 26);
  const extraLength = readUint16(bytes, 28);
  if (localFlags !== entry.flags || localMethod !== entry.compressionMethod || localCrc !== entry.crc
    || localCompressedSize !== entry.compressedSize || localUncompressedSize !== entry.uncompressedSize
    || nameLength !== ODF_MIMETYPE_PATH.length || extraLength === null
    || ascii(bytes, 30, nameLength) !== ODF_MIMETYPE_PATH) return null;
  const mimeBytes = readZipEntryData(bytes, entry);
  if (mimeBytes === null) return null;
  let mime: string;
  try {
    mime = new TextDecoder('utf-8', { fatal: true }).decode(mimeBytes);
  } catch {
    return null;
  }
  for (const [type, expectedMime] of Object.entries(ODF_MIMETYPES) as [keyof typeof ODF_MIMETYPES, string][]) {
    if (mime === expectedMime) return type;
  }
  return null;
}

function detectOfficeType(bytes: Uint8Array): OoxmlType | null {
  const entry = readZipEntry(bytes);
  if (entry === null) {
    return null;
  }
  const contentTypes = readZipEntryData(bytes, entry);
  if (contentTypes === null) {
    return null;
  }
  let xml: string;
  try {
    xml = new TextDecoder('utf-8', { fatal: true }).decode(contentTypes);
  } catch {
    return null;
  }
  for (const [type, contentType] of Object.entries(OOXML_CONTENT_TYPES) as [OoxmlType, string][]) {
    if (xml.includes(contentType)) {
      return type;
    }
  }
  return null;
}

function isUtf8Text(bytes: Uint8Array): boolean {
  if (bytes.includes(0)) {
    return false;
  }
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

function unsupportedType(): AppError {
  return new AppError(ErrorCode.UNSUPPORTED_FORMAT, 'Format file tidak didukung atau tidak dikenali.');
}

function isHtmlDocument(bytes: Uint8Array): boolean {
  let offset = startsWithBytes(bytes, [0xef, 0xbb, 0xbf]) ? 3 : 0;
  while ([0x09, 0x0a, 0x0c, 0x0d, 0x20].includes(bytes[offset] ?? -1)) offset += 1;
  return /^(?:<!doctype\s+html(?:\s|>)|<html(?:\s|>))/u.test(ascii(bytes, offset, 32).toLowerCase());
}


function isSvgDocument(bytes: Uint8Array): boolean {
  const scanLength = Math.min(bytes.length, MAX_MAGIC_SCAN_BYTES);
  const offset = startsWithBytes(bytes, [0xef, 0xbb, 0xbf]) ? 3 : 0;
  let text = ascii(bytes, offset, scanLength - offset).trimStart();
  if (text.startsWith('<?xml')) {
    const declarationEnd = text.indexOf('?>');
    if (declarationEnd < 0) return false;
    text = text.slice(declarationEnd + 2).trimStart();
  }
  while (text.startsWith('<!--')) {
    const commentEnd = text.indexOf('-->');
    if (commentEnd < 0) return false;
    text = text.slice(commentEnd + 3).trimStart();
  }
  if (/^<!doctype\s+(?:[a-z_][\w.-]*:)?svg(?:[\s>[]|$)/iu.test(text)) return true;
  return text.startsWith('<svg') && (text[4] === '>' || /[\s>]/u.test(text[4] ?? ''));
}

function detectKnownPrefix(bytes: Uint8Array): DetectedFile | null {
  if (startsWithBytes(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) {
    return detected(FileType.PDF);
  }
  if (startsWithBytes(bytes, [0xff, 0xd8, 0xff])) {
    return detected(FileType.JPEG);
  }
  if (startsWithBytes(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return detected(FileType.PNG);
  }
  if (startsWithBytes(bytes, [0x52, 0x49, 0x46, 0x46]) && ascii(bytes, 8, 4) === 'WEBP') {
    return detected(FileType.WEBP);
  }
  if (ascii(bytes, 0, 6) === 'GIF87a' || ascii(bytes, 0, 6) === 'GIF89a') {
    return detected(FileType.GIF);
  }
  if (hasAvifBrand(bytes)) {
    return detected(FileType.AVIF);
  }
  if (isHeif(bytes)) {
    return detected(FileType.HEIF);
  }
  if (ascii(bytes, 0, 5) === '{\\rtf') {
    return detected(FileType.RTF);
  }
  if (startsWithBytes(bytes, [0x50, 0x4b, 0x03, 0x04]) || startsWithBytes(bytes, [0x50, 0x4b, 0x05, 0x06])) {
    return detected(FileType.ZIP);
  }
  if (startsWithBytes(bytes, [0x4d, 0x5a]) || startsWithBytes(bytes, [0x7f, 0x45, 0x4c, 0x46])) {
    throw unsupportedType();
  }
  return null;
}

export function detectMagicPrefix(input: Uint8Array): DetectedFile {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length === 0) {
    throw new AppError(ErrorCode.CORRUPT_FILE, 'File kosong tidak dapat diproses.');
  }
  const known = detectKnownPrefix(bytes);
  if (known !== null) {
    return known;
  }
  if (isUtf8Text(bytes)) {
    return detected(isHtmlDocument(bytes) ? FileType.HTML : isSvgDocument(bytes) ? FileType.SVG : FileType.TXT);
  }
  throw unsupportedType();
}

export function detectMagicBytesFromParts(prefixInput: Uint8Array, tailInput: Uint8Array, totalSize: number): DetectedFile {
  const prefix = prefixInput instanceof Uint8Array ? prefixInput : new Uint8Array(prefixInput);
  const tail = tailInput instanceof Uint8Array ? tailInput : new Uint8Array(tailInput);
  if (totalSize <= 0 || prefix.length === 0) {
    throw new AppError(ErrorCode.CORRUPT_FILE, 'File kosong tidak dapat diproses.');
  }
  const known = detectKnownPrefix(prefix);
  if (known?.type === FileType.ZIP) {
    const ooxmlEntry = readZipEntryFromParts(tail, totalSize, OOXML_CONTENT_TYPES_PATH);
    if (ooxmlEntry !== null) {
      const fromPrefix = detectOfficeTypeFromEntrySlice(prefix, ooxmlEntry, 0);
      if (fromPrefix !== null) return fromPrefix;
      const tailStart = totalSize > tail.byteLength ? totalSize - tail.byteLength : 0;
      const fromTail = detectOfficeTypeFromEntrySlice(tail, ooxmlEntry, tailStart);
      if (fromTail !== null) return fromTail;
    }
    const entry = readZipEntryFromParts(tail, totalSize, ODF_MIMETYPE_PATH);
    return detected(detectOpenDocumentType(prefix, entry) ?? FileType.ZIP);
  }
  if (known !== null) return known;
  return detectMagicPrefix(prefix);
}

export function detectMagicBytes(input: Uint8Array): DetectedFile {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length === 0) {
    throw new AppError(ErrorCode.CORRUPT_FILE, 'File kosong tidak dapat diproses.');
  }
  const known = detectKnownPrefix(bytes);
  if (known !== null && known.type !== FileType.ZIP) {
    return known;
  }
  if (known?.type === FileType.ZIP) {
    const officeType = detectOfficeType(bytes);
    if (officeType !== null) return detected(officeType);
    const openDocumentType = detectOpenDocumentType(bytes);
    return detected(openDocumentType ?? FileType.ZIP);
  }
  if (isUtf8Text(bytes)) {
    return detected(isHtmlDocument(bytes) ? FileType.HTML : isSvgDocument(bytes) ? FileType.SVG : FileType.TXT);
  }
  throw unsupportedType();
}

