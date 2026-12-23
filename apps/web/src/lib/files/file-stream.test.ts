import { describe, expect, it } from 'vitest';

import { contentDisposition, isPreviewMime, parseRangeHeader, streamHeaders } from './file-stream.js';

describe('file stream helpers', () => {
  it.each([
    ['bytes=0-3', { kind: 'valid', range: { start: 0, end: 3 } }],
    ['bytes=3-', { kind: 'valid', range: { start: 3, end: 9 } }],
    ['bytes=-3', { kind: 'valid', range: { start: 7, end: 9 } }]
  ])('parses %s', (value, expected) => {
    expect(parseRangeHeader(value, 10)).toEqual(expected);
  });

  it('clamps an oversized end to the file size', () => {
    expect(parseRangeHeader('bytes=2-999', 10)).toEqual({ kind: 'valid', range: { start: 2, end: 9 } });
  });

  it.each(['bytes=', 'bytes=0-1,4-5', 'items=0-1', 'bytes=0--1'])('rejects malformed range %s', (value) => {
    expect(parseRangeHeader(value, 10)).toEqual({ kind: 'malformed' });
  });

  it.each(['bytes=10-10', 'bytes=4-2', 'bytes=-0'])('marks unsatisfiable range %s', (value) => {
    expect(parseRangeHeader(value, 10)).toEqual({ kind: 'unsatisfiable' });
  });

  it('does not satisfy a range against an empty file', () => {
    expect(parseRangeHeader('bytes=0-', 0)).toEqual({ kind: 'unsatisfiable' });
  });

  it('creates safe attachment and inline dispositions with UTF-8 names', () => {
    const disposition = contentDisposition('attachment', ' laporan/akhir\r\n"é.pdf ');
    expect(disposition).toBe('attachment; filename="laporan_akhir___e.pdf"; filename*=UTF-8\'\'laporan_akhir___%C3%A9.pdf');
    expect(contentDisposition('inline', 'résumé.pdf')).toContain("inline; filename=\"resume.pdf\"; filename*=UTF-8''r%C3%A9sum%C3%A9.pdf");
  });

  it('allows only passive preview MIME types', () => {
    expect(isPreviewMime('application/pdf')).toBe(true);
    expect(isPreviewMime('image/PNG')).toBe(true);
    expect(isPreviewMime('image/svg+xml')).toBe(false);
    expect(isPreviewMime('text/html')).toBe(false);
    expect(isPreviewMime('application/vnd.openxmlformats-officedocument.wordprocessingml.document')).toBe(false);
    expect(isPreviewMime('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')).toBe(false);
  });

  it('builds full and ranged response headers', () => {
    const full = streamHeaders('application/pdf', 'inline', 'hasil.pdf', 10, undefined);
    expect(full.get('Content-Length')).toBe('10');
    expect(full.get('Content-Range')).toBeNull();
    expect(full.get('Content-Security-Policy')).toBe("default-src 'none'; sandbox");
    expect(full.get('X-Content-Type-Options')).toBe('nosniff');

    const ranged = streamHeaders('application/pdf', 'attachment', 'hasil.pdf', 10, { start: 2, end: 4 });
    expect(ranged.get('Content-Length')).toBe('3');
    expect(ranged.get('Content-Range')).toBe('bytes 2-4/10');
    expect(ranged.get('Content-Security-Policy')).toBeNull();
  });
});
