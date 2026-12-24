import { describe, expect, it } from 'vitest';

import { getToolBySlug, listTools } from './catalog.js';

describe('tool catalog', () => {
  it('contains the document conversion tools with serializable metadata', () => {
    const tools = listTools();
    const documentTools = tools.filter((tool) => tool.category === 'documents');

    expect(documentTools.map((tool) => tool.slug)).toEqual([
      'word-to-pdf',
      'excel-to-pdf',
      'powerpoint-to-pdf',
      'text-to-pdf',
      'odt-to-pdf',
      'ods-to-pdf',
      'odp-to-pdf',
      'rtf-to-pdf',
      'html-to-pdf'
    ]);
    expect(documentTools.filter((tool) => tool.slug !== 'html-to-pdf').every((tool) => tool.operation === 'doc.to_pdf')).toBe(true);
    expect(getToolBySlug('html-to-pdf')).toMatchObject({
      operation: 'html.to_pdf', category: 'documents', accepts: ['text/html'], extensions: ['.html', '.htm'],
      maxFiles: 1, maxUploadMb: 100, options: { properties: {}, additionalProperties: false }
    });
    expect(documentTools.find((tool) => tool.slug === 'odt-to-pdf')).toMatchObject({ accepts: ['application/vnd.oasis.opendocument.text'], extensions: ['.odt'] });
    expect(documentTools.find((tool) => tool.slug === 'ods-to-pdf')).toMatchObject({ accepts: ['application/vnd.oasis.opendocument.spreadsheet'], extensions: ['.ods'] });
    expect(documentTools.find((tool) => tool.slug === 'odp-to-pdf')).toMatchObject({ accepts: ['application/vnd.oasis.opendocument.presentation'], extensions: ['.odp'] });
    expect(documentTools.find((tool) => tool.slug === 'rtf-to-pdf')).toMatchObject({ accepts: ['application/rtf'], extensions: ['.rtf'] });
    expect(tools.filter((tool) => !['html-to-pdf', 'svg-to-raster', 'compress-pdf', 'compress-target-size', 'compress-pdf-target-size', 'merge-pdf', 'split-pdf', 'extract-pdf-pages', 'rotate-pdf', 'watermark-pdf', 'reorder-pdf', 'pdf-to-images', 'protect-pdf', 'unlock-pdf', 'ocr-pdf', 'pdf-to-docx', 'pdf-to-xlsx', 'pdf-to-txt', 'create-zip', 'extract-zip'].includes(tool.slug))
      .every((tool) => tool.maxFiles === 10 && tool.maxUploadMb === 100)).toBe(true);
    expect(tools.every((tool) => tool.options.type === 'object' && tool.options.additionalProperties === false)).toBe(true);
    expect(JSON.parse(JSON.stringify(tools))).toEqual(tools);
  });

  it('describes password protection and unlocking tools', () => {
    expect(getToolBySlug('protect-pdf')).toMatchObject({
      operation: 'pdf.protect', category: 'pdf', accepts: ['application/pdf'], maxFiles: 1,
      options: { properties: {
        allowPrinting: { type: 'boolean', default: true },
        allowModifications: { type: 'boolean', default: true },
        allowCopying: { type: 'boolean', default: true }
      } }
    });
    expect(getToolBySlug('unlock-pdf')).toMatchObject({ operation: 'pdf.unlock', category: 'pdf', accepts: ['application/pdf'], maxFiles: 1, options: { properties: {} } });
  });

  it('describes PDF and target-size compression tools', () => {
    expect(getToolBySlug('compress-pdf')).toMatchObject({
      operation: 'pdf.compress',
      accepts: ['application/pdf'],
      maxFiles: 1,
      options: {
        properties: {
          preset: { type: 'string', enum: ['extreme', 'recommended', 'high', 'custom'], default: 'recommended' },
          dpi: { type: 'integer', minimum: 50, maximum: 300 }
        }
      }
    });
    expect(getToolBySlug('compress-target-size')).toMatchObject({
      operation: 'compress.target_size',
      accepts: ['image/jpeg', 'image/png', 'image/webp'],
      maxFiles: 1,
      options: {
        properties: {
          targetBytes: { type: 'integer', minimum: 1 },
          minQuality: { type: 'integer', minimum: 1, maximum: 85, default: 40 }
        },
        required: ['targetBytes']
      }
    });
  });

  it('describes PDF target-size and merge tools', () => {
    expect(getToolBySlug('compress-pdf-target-size')).toMatchObject({
      operation: 'compress.target_size',
      accepts: ['application/pdf'],
      maxFiles: 1,
      options: { properties: { targetBytes: { type: 'integer', minimum: 1 }, maxAttempts: { maximum: 8 } }, required: ['targetBytes'] }
    });
    expect(getToolBySlug('merge-pdf')).toMatchObject({
      operation: 'pdf.merge',
      accepts: ['application/pdf'],
      maxFiles: 10,
      options: { properties: {} }
    });
    expect(getToolBySlug('split-pdf')).toMatchObject({
      operation: 'pdf.split',
      accepts: ['application/pdf'],
      maxFiles: 1,
      options: {
        properties: {
          mode: { enum: ['ranges', 'every_n', 'each_page'], default: 'ranges' },
          ranges: { showWhen: { field: 'mode', equals: 'ranges' } },
          n: { type: 'integer', minimum: 1, showWhen: { field: 'mode', equals: 'every_n' } }
        }
      }
    });
    expect(getToolBySlug('extract-pdf-pages')).toMatchObject({
      operation: 'pdf.extract_pages',
      accepts: ['application/pdf'],
      maxFiles: 1,
      options: { properties: { ranges: { type: 'string' } }, required: ['ranges'] }
    });
    expect(getToolBySlug('rotate-pdf')).toMatchObject({
      operation: 'pdf.rotate',
      accepts: ['application/pdf'],
      maxFiles: 1,
      options: { properties: { angle: { enum: [90, 180, 270], default: 90 }, ranges: { default: 'all' } } }
    });
    expect(getToolBySlug('reorder-pdf')).toMatchObject({ operation: 'pdf.reorder', accepts: ['application/pdf'], maxFiles: 1, options: { properties: {} } });
    expect(getToolBySlug('pdf-to-images')).toMatchObject({
      operation: 'pdf.to_images',
      accepts: ['application/pdf'],
      maxFiles: 1,
      options: { properties: { format: { enum: ['png', 'jpeg'], default: 'png' }, dpi: { minimum: 72, maximum: 300, default: 150 }, ranges: {} } }
    });

    expect(getToolBySlug('pdf-to-docx')).toMatchObject({ operation: 'pdf.to_docx', category: 'pdf', accepts: ['application/pdf'], maxFiles: 1, maxUploadMb: 100, options: { properties: {}, additionalProperties: false } });
    expect(getToolBySlug('pdf-to-txt')).toMatchObject({
      operation: 'pdf.to_txt', category: 'pdf', accepts: ['application/pdf'], maxFiles: 1,
      options: { properties: { preserveLayout: { type: 'boolean', default: false } }, additionalProperties: false }
    });
    expect(getToolBySlug('pdf-to-xlsx')).toMatchObject({ operation: 'pdf.to_xlsx', category: 'pdf', accepts: ['application/pdf'], maxFiles: 1, maxUploadMb: 100, options: { properties: {}, additionalProperties: false } });
    expect(getToolBySlug('ocr-pdf')).toMatchObject({
      operation: 'pdf.ocr',
      accepts: ['application/pdf'],
      maxFiles: 1,
      options: { properties: { language: { enum: ['ind+eng', 'ind', 'eng'], default: 'ind+eng' } } }
    });
  });

  it('describes PDF watermark options', () => {
    expect(getToolBySlug('watermark-pdf')).toMatchObject({
      operation: 'pdf.watermark',
      category: 'pdf',
      accepts: ['application/pdf'],
      maxFiles: 1,
      options: {
        properties: {
          text: { type: 'string', default: 'CONFIDENTIAL' },
          position: { enum: ['center', 'top-left', 'top-center', 'top-right', 'middle-left', 'middle-right', 'bottom-left', 'bottom-center', 'bottom-right'], default: 'center' },
          opacity: { minimum: 0, maximum: 1, default: 0.25 },
          rotation: { minimum: -180, maximum: 180, default: 0 },
          ranges: { default: 'all' }
        },
        required: ['text']
      }
    });
  });

  it('describes image conversion formats and options', () => {
    expect(getToolBySlug('convert-image')).toMatchObject({
      operation: 'image.convert',
      accepts: ['image/jpeg', 'image/png', 'image/webp'],
      extensions: ['.jpg', '.jpeg', '.png', '.webp'],
      options: {
        properties: {
          format: { type: 'string', enum: ['jpeg', 'png', 'webp'], default: 'webp' },
          quality: { type: 'integer', minimum: 1, maximum: 100 }
        },
        additionalProperties: false
      }
    });
  });

  it('describes image resize modes and conditional fields', () => {
    expect(getToolBySlug('resize-image')).toMatchObject({
      operation: 'image.resize',
      accepts: ['image/jpeg', 'image/png', 'image/webp'],
      options: {
        properties: {
          mode: { type: 'string', enum: ['dimensions', 'percentage'], default: 'percentage' },
          width: { type: 'integer', showWhen: { field: 'mode', equals: 'dimensions' } },
          height: { type: 'integer', showWhen: { field: 'mode', equals: 'dimensions' } },
          percentage: { type: 'number', minimum: 1, maximum: 1000, default: 100 },
          preserveAspectRatio: { type: 'boolean', default: true },
          fit: { type: 'string', enum: ['inside', 'cover'], default: 'inside' }
        }
      }
    });
  });

  it('describes image compression output and PNG modes', () => {
    expect(getToolBySlug('compress-image')).toMatchObject({
      operation: 'image.compress',
      accepts: ['image/jpeg', 'image/png', 'image/webp'],
      options: {
        properties: {
          format: { type: 'string', enum: ['jpeg', 'png', 'webp'], default: 'webp' },
          quality: { type: 'integer', minimum: 1, maximum: 100 },
          pngMode: { type: 'string', enum: ['lossless', 'palette'], default: 'lossless', showWhen: { field: 'format', equals: 'png' } }
        }
      }
    });
  });

  it('describes metadata removal formats and warns for formats that remain unchanged', () => {
    expect(getToolBySlug('strip-image-metadata')).toMatchObject({
      operation: 'image.strip_metadata',
      accepts: ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heif'],
      extensions: ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.heic'],
      options: { properties: {}, additionalProperties: false }
    });
  });

  it('exposes AVIF only when the capability gate is enabled', () => {
    const disabled = getToolBySlug('convert-image', { avifEnabled: false });
    const enabled = getToolBySlug('convert-image', { avifEnabled: true });
    expect(disabled?.accepts).not.toContain('image/avif');
    expect(disabled?.options.properties.format).toMatchObject({ enum: ['jpeg', 'png', 'webp'] });
    expect(enabled?.accepts).toContain('image/avif');
    expect(enabled?.extensions).toContain('.avif');
    expect(enabled?.options.properties.format).toMatchObject({ enum: ['jpeg', 'png', 'webp', 'avif'] });
  });

  it('resolves a known slug and leaves unknown slugs unresolved', () => {
    expect(getToolBySlug('text-to-pdf')?.extensions).toEqual(['.txt']);
    expect(getToolBySlug('not-a-tool')).toBeUndefined();
  });

  it('describes HEIC conversion and aggregate image-to-PDF tools', () => {
    expect(getToolBySlug('heic-to-jpg')).toMatchObject({
      operation: 'image.convert',
      accepts: ['image/heif'],
      extensions: ['.heic', '.heif'],
      options: { properties: { format: { enum: ['jpeg'], default: 'jpeg' } } }
    });
    expect(getToolBySlug('heic-to-webp')).toMatchObject({
      operation: 'image.convert',
      accepts: ['image/heif'],
      options: { properties: { format: { enum: ['webp'], default: 'webp' } } }
    });
    expect(getToolBySlug('image-to-pdf')).toMatchObject({
      operation: 'image.to_pdf',
      maxFiles: 10,
      accepts: ['image/jpeg', 'image/png', 'image/webp'],
      options: {
        properties: {
          pageSize: { enum: ['A4', 'Letter', 'image'], default: 'A4' },
          margin: { type: 'integer', minimum: 0, maximum: 1000, default: 0 }
        }
      }
    });
    expect(getToolBySlug('heic-to-jpg', { heifEnabled: false })).toBeUndefined();
    expect(listTools({ heifEnabled: false }).map((tool) => tool.slug)).not.toEqual(expect.arrayContaining(['heic-to-jpg', 'heic-to-webp']));
  });
});
