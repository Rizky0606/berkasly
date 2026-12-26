import { AppError, ErrorCode, type StorageRange } from '@berkasly/core';

export type RangeParseResult =
  | { kind: 'absent' }
  | { kind: 'malformed' }
  | { kind: 'valid'; range: StorageRange }
  | { kind: 'unsatisfiable' };

const DECIMAL_PATTERN = /^\d+$/u;
const SAFE_PREVIEW_MIMES = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']);

function parseDecimal(value: string): number | null {
  if (!DECIMAL_PATTERN.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

export function parseRangeHeader(value: string | null, sizeBytes: number): RangeParseResult {
  if (value === null) return { kind: 'absent' };
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0 || !value.startsWith('bytes=')) {
    return { kind: 'malformed' };
  }

  const specification = value.slice('bytes='.length);
  if (specification.length === 0 || specification.includes(',')) return { kind: 'malformed' };
  const separator = specification.indexOf('-');
  if (separator < 0 || specification.indexOf('-', separator + 1) >= 0) return { kind: 'malformed' };

  const startText = specification.slice(0, separator);
  const endText = specification.slice(separator + 1);
  if (startText.length === 0) {
    const suffixLength = parseDecimal(endText);
    if (suffixLength === null || suffixLength === 0 || sizeBytes === 0) return { kind: 'unsatisfiable' };
    return {
      kind: 'valid',
      range: { start: Math.max(0, sizeBytes - suffixLength), end: sizeBytes - 1 }
    };
  }

  const start = parseDecimal(startText);
  if (start === null || start >= sizeBytes) return { kind: 'unsatisfiable' };
  if (endText.length === 0) return { kind: 'valid', range: { start, end: sizeBytes - 1 } };

  const requestedEnd = parseDecimal(endText);
  if (requestedEnd === null || requestedEnd < start) return { kind: 'unsatisfiable' };
  return { kind: 'valid', range: { start, end: Math.min(requestedEnd, sizeBytes - 1) } };
}

function safeFilename(name: string): string {
  const sanitized = name
    .normalize('NFKC')
    .replace(/[\u0000-\u001f\u007f"\\/]/gu, '_')
    .trim();
  return sanitized.length > 0 && sanitized !== '.' && sanitized !== '..' ? sanitized : 'download';
}

function asciiFilename(name: string): string {
  const decomposed = name.normalize('NFKD').replace(/[\u0300-\u036f]/gu, '');
  const ascii = decomposed.replace(/[^\x20-\x7e]/gu, '_');
  return ascii.length > 0 ? ascii : 'download';
}

function encodeFilename(name: string): string {
  return encodeURIComponent(name).replace(/[!'()*]/gu, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

export function contentDisposition(disposition: 'attachment' | 'inline', originalName: string): string {
  const filename = safeFilename(originalName);
  return `${disposition}; filename="${asciiFilename(filename)}"; filename*=UTF-8''${encodeFilename(filename)}`;
}

export function isPreviewMime(mime: string): boolean {
  return SAFE_PREVIEW_MIMES.has(mime.toLowerCase());
}

export function assertPreviewMime(mime: string): void {
  if (!isPreviewMime(mime)) {
    throw new AppError(ErrorCode.UNSUPPORTED_FORMAT, 'Format file ini tidak dapat ditampilkan sebagai preview.');
  }
}

export function assertNotSvgMime(mime: string): void {
  if (mime.toLowerCase() === 'image/svg+xml') {
    throw new AppError(ErrorCode.UNSUPPORTED_FORMAT, 'File SVG tidak dapat diunduh atau ditampilkan langsung.');
  }
}

export function streamHeaders(
  mime: string,
  disposition: 'attachment' | 'inline',
  originalName: string,
  sizeBytes: number,
  range: StorageRange | undefined
): Headers {
  const headers = new Headers({
    'Content-Type': mime,
    'Content-Disposition': contentDisposition(disposition, originalName),
    'Content-Length': String(range === undefined ? sizeBytes : range.end - range.start + 1),
    'Accept-Ranges': 'bytes',
    'X-Content-Type-Options': 'nosniff'
  });
  if (range !== undefined) {
    headers.set('Content-Range', `bytes ${range.start}-${range.end}/${sizeBytes}`);
  }
  if (disposition === 'inline') {
    headers.set('Content-Security-Policy', "default-src 'none'; sandbox");
  }
  return headers;
}
