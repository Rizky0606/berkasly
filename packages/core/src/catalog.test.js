import { describe, expect, it } from 'vitest';
import { getToolBySlug, listTools } from './catalog.js';
describe('tool catalog', () => {
    it('contains the four document conversion tools with serializable metadata', () => {
        const tools = listTools();
        const documentTools = tools.filter((tool) => tool.category === 'documents');
        expect(documentTools.map((tool) => tool.slug)).toEqual([
            'word-to-pdf',
            'excel-to-pdf',
            'powerpoint-to-pdf',
            'text-to-pdf'
        ]);
        expect(documentTools.every((tool) => tool.operation === 'doc.to_pdf')).toBe(true);
        expect(tools.filter((tool) => !['compress-pdf', 'compress-target-size', 'compress-pdf-target-size', 'merge-pdf', 'split-pdf', 'extract-pdf-pages', 'rotate-pdf', 'reorder-pdf', 'pdf-to-images'].includes(tool.slug))
            .every((tool) => tool.maxFiles === 10 && tool.maxUploadMb === 100)).toBe(true);
        expect(tools.every((tool) => tool.options.type === 'object' && tool.options.additionalProperties === false)).toBe(true);
        expect(JSON.parse(JSON.stringify(tools))).toHaveLength(20);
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
