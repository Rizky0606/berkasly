import { describe, expect, it } from 'vitest';

import nextConfig from '../../next.config';
import { ERROR_MESSAGES, ErrorCode, listTools } from '@berkasly/core';
import { messages } from '../messages/id';

describe('web workspace', () => {
  it('uses the standalone Next.js output for deployment', () => {
    expect(nextConfig.output).toBe('standalone');
  });

  it('defines an Indonesian message for every shared error code', () => {
    expect(Object.keys(ERROR_MESSAGES).sort()).toEqual([...Object.values(ErrorCode)].sort());
    expect(messages.errors).toEqual(ERROR_MESSAGES);
    for (const code of Object.values(ErrorCode)) {
      expect(messages.errors[code]).toBeTruthy();
    }
  });

  it('keeps the M0-14 shell labels in Indonesian and defines empty-state copy', () => {
    expect(messages.shell.nav.home).toBe('Beranda');
    expect(messages.shell.categories.documents).toBe('Dokumen');
    expect(messages.home.catalogEmptyTitle).toBeTruthy();
    expect(messages.home.states.loading).toBeTruthy();
    expect(messages.home.states.errorTitle).toBeTruthy();
    expect(messages.job.stages.validating).toBe('Memvalidasi file');
    expect(messages.job.stages.processing).toBe('Memproses file');
    expect(messages.job.stages.verifying).toBe('Memeriksa hasil');
    expect(messages.job.stages.previewing).toBe('Membuat preview');
    expect(listTools().map((tool) => tool.slug)).toEqual([
      'word-to-pdf',
      'excel-to-pdf',
      'powerpoint-to-pdf',
      'text-to-pdf',
      'odt-to-pdf',
      'ods-to-pdf',
      'odp-to-pdf',
      'rtf-to-pdf',
      'html-to-pdf',
      'convert-image',
      'heic-to-jpg',
      'heic-to-webp',
      'image-to-pdf',
      'svg-to-raster',
      'resize-image',
      'compress-image',
      'strip-image-metadata',
      'compress-pdf',
      'compress-target-size',
      'compress-pdf-target-size',
      'merge-pdf',
      'split-pdf',
      'extract-pdf-pages',
      'rotate-pdf',
      'watermark-pdf',
      'reorder-pdf',
      'pdf-to-images',
      'protect-pdf',
      'unlock-pdf',
      'ocr-pdf',
      'pdf-to-docx',
      'pdf-to-xlsx',
      'pdf-to-txt',
      'create-zip',
      'extract-zip'
    ]);
  });
});
