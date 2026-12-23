import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { getToolBySlug } from '@berkasly/core';
import ToolPage from './ToolPage.js';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));

 describe('PDF watermark tool', () => {
  it('renders text, position, opacity, rotation, and page-range controls', () => {
    const tool = getToolBySlug('watermark-pdf');
    if (tool === undefined) throw new Error('Missing catalog tool: watermark-pdf');
    const markup = renderToStaticMarkup(createElement(ToolPage, { tool }));

    expect(markup).toContain('Teks watermark');
    expect(markup).toContain('Posisi');
    expect(markup).toContain('Opasitas');
    expect(markup).toContain('Rotasi (derajat)');
    expect(markup).toContain('Halaman');
  });
});

describe('PDF password tools', () => {
  it.each(['protect-pdf', 'unlock-pdf'])('renders %s with a required password-only input', (slug) => {
    const tool = getToolBySlug(slug);
    if (tool === undefined) throw new Error(`Missing catalog tool: ${slug}`);
    const markup = renderToStaticMarkup(createElement(ToolPage, { tool }));

    expect(markup).toContain('type="password"');
    expect(markup).toContain('required=""');
    expect(markup).toContain('Password PDF');
    if (tool.operation === 'pdf.protect') {
      expect(markup).toContain('Izinkan pencetakan');
      expect(markup).toContain('Izinkan perubahan');
      expect(markup).toContain('Izinkan salin teks dan gambar');
    }
  });
});
