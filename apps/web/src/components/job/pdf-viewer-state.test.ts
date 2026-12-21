import { describe, expect, it } from 'vitest';

import { clampZoom, MAX_THUMBNAIL_PAGES, MAX_ZOOM, MIN_ZOOM, PDF_DOCUMENT_SECURITY_OPTIONS, PDF_RENDER_ANNOTATION_MODE_DISABLED, thumbnailPageRange, visiblePageRange } from './pdf-viewer-state.js';

describe('PdfViewer state helpers', () => {
  it('disables PDF script evaluation, XFA, streaming prefetch, and annotation rendering', () => {
    expect(PDF_DOCUMENT_SECURITY_OPTIONS).toEqual({
      isEvalSupported: false,
      enableXfa: false,
      disableAutoFetch: true,
      disableStream: true
    });
    expect(PDF_RENDER_ANNOTATION_MODE_DISABLED).toBe(0);
  });

  it('keeps zoom within the supported bounds', () => {
    expect(clampZoom(0)).toBe(MIN_ZOOM);
    expect(clampZoom(1.25)).toBe(1.25);
    expect(clampZoom(10)).toBe(MAX_ZOOM);
  });

  it('loads only the active page and its immediate neighbors', () => {
    expect(visiblePageRange(1, 100)).toEqual([1, 2]);
    expect(visiblePageRange(50, 100)).toEqual([49, 50, 51]);
    expect(visiblePageRange(100, 100)).toEqual([99, 100]);
  });

  it('bounds thumbnail work for long documents', () => {
    expect(thumbnailPageRange(50, 100)).toHaveLength(MAX_THUMBNAIL_PAGES);
    expect(thumbnailPageRange(50, 100)).toEqual([48, 49, 50, 51, 52]);
    expect(thumbnailPageRange(2, 3)).toEqual([1, 2, 3]);
  });
});
