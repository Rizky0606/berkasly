import { AppError, ErrorCode } from '../../errors.js';

export interface PdfPageRangeSelection {
  expression: string;
  pages: number[];
  count: number;
}

function invalidRanges(): AppError {
  return new AppError(ErrorCode.VALIDATION_FAILED, 'Rentang halaman PDF tidak valid.');
}

/** Parse qpdf page-range syntax while rejecting out-of-bounds and overlapping pages. */
export function parsePdfPageRanges(value: string, pageCount: number): PdfPageRangeSelection {
  if (!Number.isSafeInteger(pageCount) || pageCount < 1 || typeof value !== 'string') throw invalidRanges();
  const tokens = value.split(',').map((token) => token.trim());
  if (tokens.length === 0 || tokens.some((token) => token.length === 0)) throw invalidRanges();

  const ranges: Array<{ start: number; end: number }> = [];
  for (const token of tokens) {
    const match = /^(\d+)(?:-(\d+))?$/u.exec(token);
    if (match === null) throw invalidRanges();
    const start = Number(match[1]);
    const end = match[2] === undefined ? start : Number(match[2]);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)
      || start < 1 || end < start || end > pageCount) {
      throw invalidRanges();
    }
    ranges.push({ start, end });
  }

  ranges.sort((left, right) => left.start - right.start || left.end - right.end);
  for (let index = 1; index < ranges.length; index += 1) {
    const previous = ranges[index - 1];
    const current = ranges[index];
    if (previous !== undefined && current !== undefined && current.start <= previous.end) throw invalidRanges();
  }

  const pages: number[] = [];
  for (const range of ranges) {
    for (let page = range.start; page <= range.end; page += 1) pages.push(page);
  }
  return { expression: tokens.join(','), pages, count: pages.length };
}

