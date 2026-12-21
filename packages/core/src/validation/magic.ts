import { inflateRawSync } from 'node:zlib';

import { AppError, ErrorCode } from '../errors.js';

export const FileType = {
  PDF: 'pdf',
  JPEG: 'jpeg',
  PNG: 'png',
  WEBP: 'webp',
  GIF: 'gif',
  HEIF: 'heif',
  ZIP: 'zip',
  DOCX: 'docx',
  XLSX: 'xlsx',
  PPTX: 'pptx',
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
  zip: { mime: 'application/zip', extension: 'zip' },
  docx: { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', extension: 'docx' },
  xlsx: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', extension: 'xlsx' },
  pptx: { mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', extension: 'pptx' },
  txt: { mime: 'text/plain; charset=utf-8', extension: 'txt' }
};

export const MAX_MAGIC_SCAN_BYTES = 2 * 1024 * 1024;
const ZIP_MAX_SCAN_BYTES = MAX_MAGIC_SCAN_BYTES;
const OOXML_CONTENT_TYPES_PATH = '[Content_Types].xml';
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

interface ZipEntry {
  name: string;
  compressedSize: number;
  uncompressedSize: number;
  compressionMethod: number;
  localHeaderOffset: number;
}

function readZipEntry(bytes: Uint8Array): ZipEntry | null {
  const endOffset = findEndOfCentralDirectory(bytes);
  if (endOffset < 0) {
    return null;
  }

  const entryCount = readUint16(bytes, endOffset + 10);
  const centralDirectorySize = readUint32(bytes, endOffset + 12);
  const centralDirectoryOffset = readUint32(bytes, endOffset + 16);
  if (entryCount === null || centralDirectorySize === null || centralDirectoryOffset === null
    || centralDirectoryOffset + centralDirectorySize > bytes.length) {
    return null;
  }

  let offset = centralDirectoryOffset;
  for (let index = 0; index < entryCount; index += 1) {
    if (!startsWithBytes(bytes, [0x50, 0x4b, 0x01, 0x02], offset)) {
      return null;
    }
    const compressedSize = readUint32(bytes, offset + 20);
    const uncompressedSize = readUint32(bytes, offset + 24);
    const nameLength = readUint16(bytes, offset + 28);
    const extraLength = readUint16(bytes, offset + 30);
    const commentLength = readUint16(bytes, offset + 32);
    const compressionMethod = readUint16(bytes, offset + 10);
    const localHeaderOffset = readUint32(bytes, offset + 42);
    if (compressedSize === null || uncompressedSize === null || nameLength === null || extraLength === null
      || commentLength === null || compressionMethod === null || localHeaderOffset === null) {
      return null;
    }
    const nameStart = offset + 46;
    const nextOffset = nameStart + nameLength + extraLength + commentLength;
    if (nextOffset > bytes.length) {
      return null;
    }
    const name = ascii(bytes, nameStart, nameLength);
    if (name === OOXML_CONTENT_TYPES_PATH) {
      return { name, compressedSize, uncompressedSize, compressionMethod, localHeaderOffset };
    }
    offset = nextOffset;
  }
  return null;
}

function readZipEntryData(bytes: Uint8Array, entry: ZipEntry): Uint8Array | null {
  if (entry.uncompressedSize > ZIP_MAX_SCAN_BYTES || entry.compressedSize > ZIP_MAX_SCAN_BYTES) {
    return null;
  }
  if (!startsWithBytes(bytes, [0x50, 0x4b, 0x03, 0x04], entry.localHeaderOffset)) {
    return null;
  }
  const nameLength = readUint16(bytes, entry.localHeaderOffset + 26);
  const extraLength = readUint16(bytes, entry.localHeaderOffset + 28);
  if (nameLength === null || extraLength === null) {
    return null;
  }
  const dataStart = entry.localHeaderOffset + 30 + nameLength + extraLength;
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
  return new AppError(ErrorCode.UNSUPPORTED_TYPE, 'Format file tidak didukung atau tidak dikenali.');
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
  if (isHeif(bytes)) {
    return detected(FileType.HEIF);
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
    return detected(FileType.TXT);
  }
  throw unsupportedType();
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
    return detected(officeType ?? FileType.ZIP);
  }
  if (isUtf8Text(bytes)) {
    return detected(FileType.TXT);
  }
  throw unsupportedType();
}

