import { describe, expect, it } from 'vitest';

import { clampComparisonPosition, clampImageZoom, imageFormatLabel, MAX_IMAGE_ZOOM, MIN_IMAGE_ZOOM } from './image-viewer-state.js';

describe('image viewer state', () => {
  it('clamps zoom and comparison positions to safe UI limits', () => {
    expect(clampImageZoom(0)).toBe(MIN_IMAGE_ZOOM);
    expect(clampImageZoom(99)).toBe(MAX_IMAGE_ZOOM);
    expect(clampComparisonPosition(-10)).toBe(0);
    expect(clampComparisonPosition(101)).toBe(100);
    expect(clampComparisonPosition(42.6)).toBe(43);
  });

  it('formats image MIME subtype for metadata', () => {
    expect(imageFormatLabel('image/webp')).toBe('WEBP');
    expect(imageFormatLabel('image/jpeg; charset=binary')).toBe('JPEG');
  });
});
