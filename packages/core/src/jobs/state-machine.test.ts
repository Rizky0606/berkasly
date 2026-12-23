import { describe, expect, it } from 'vitest';

import { ErrorCode } from '../errors.js';
import { jobCreateInputSchema, resourceClassForOperation } from './contracts.js';
import { assertJobTransition, canTransitionJob } from './state-machine.js';

describe('job state machine', () => {
  it('allows only the documented lifecycle transitions', () => {
    expect(canTransitionJob('QUEUED', 'RUNNING')).toBe(true);
    expect(canTransitionJob('QUEUED', 'CANCELLED')).toBe(true);
    expect(canTransitionJob('RUNNING', 'COMPLETED')).toBe(true);
    expect(canTransitionJob('RUNNING', 'FAILED')).toBe(true);
    expect(canTransitionJob('RUNNING', 'CANCELLED')).toBe(true);
    expect(canTransitionJob('COMPLETED', 'RUNNING')).toBe(false);
    expect(canTransitionJob('FAILED', 'QUEUED')).toBe(false);
  });

  it('rejects an illegal transition with a conflict error', () => {
    expect(() => assertJobTransition('COMPLETED', 'FAILED')).toThrowError(expect.objectContaining({ code: ErrorCode.CONFLICT }));
  });
});

describe('job create contract', () => {
  it('accepts PDF protect/unlock passwords separately from strict persisted options', () => {
    const input = {
      operation: 'pdf.protect',
      inputFileIds: ['11111111-1111-4111-8111-111111111111'],
      secret: 'keep-this-transient',
      options: { allowPrinting: true, allowModifications: false, allowCopying: true }
    };
    expect(jobCreateInputSchema.parse(input)).toEqual(input);
    expect(() => jobCreateInputSchema.parse({ ...input, secret: 'first-line\nsecond-line' })).toThrow();
    expect(() => jobCreateInputSchema.parse({ ...input, options: { allowPrinting: true, unexpected: true } })).toThrow();
    expect(jobCreateInputSchema.parse({
      operation: 'pdf.unlock',
      inputFileIds: ['11111111-1111-4111-8111-111111111111'],
      secret: 'correct horse battery staple',
      options: {}
    }).operation).toBe('pdf.unlock');
  });

  it('accepts noop.copy with UUID inputs and rejects unknown options', () => {
    const input = jobCreateInputSchema.parse({
      operation: 'noop.copy',
      inputFileIds: ['11111111-1111-4111-8111-111111111111'],
      options: {}
    });
    expect(input.operation).toBe('noop.copy');
    expect(() => jobCreateInputSchema.parse({
      operation: 'noop.copy',
      inputFileIds: ['not-a-uuid'],
      options: {}
    })).toThrow();
    expect(() => jobCreateInputSchema.parse({
      operation: 'noop.copy',
      inputFileIds: ['11111111-1111-4111-8111-111111111111'],
      options: { unexpected: true }
    })).toThrow();
  });

  it('accepts doc.to_pdf with multiple inputs and assigns the heavy queue', () => {
    const input = jobCreateInputSchema.parse({
      operation: 'doc.to_pdf',
      inputFileIds: [
        '11111111-1111-4111-8111-111111111111',
        '22222222-2222-4222-8222-222222222222'
      ],
      options: {}
    });
    expect(input.operation).toBe('doc.to_pdf');
    expect(input.inputFileIds).toHaveLength(2);
    expect(resourceClassForOperation(input.operation)).toBe('heavy');
    expect(resourceClassForOperation('pdf.protect')).toBe('light');
    expect(resourceClassForOperation('pdf.unlock')).toBe('light');
    expect(() => jobCreateInputSchema.parse({
      operation: 'doc.to_pdf', inputFileIds: [], options: {}
    })).toThrow();
    expect(() => jobCreateInputSchema.parse({
      operation: 'doc.to_pdf',
      inputFileIds: ['11111111-1111-4111-8111-111111111111'],
      options: { unexpected: true }
    })).toThrow();
  });

  it('accepts exactly one HTML input with empty options and assigns the heavy queue', () => {
    const input = jobCreateInputSchema.parse({
      operation: 'html.to_pdf',
      inputFileIds: ['11111111-1111-4111-8111-111111111111'],
      options: {}
    });
    expect(input.operation).toBe('html.to_pdf');
    expect(resourceClassForOperation(input.operation)).toBe('heavy');
    expect(() => jobCreateInputSchema.parse({ operation: 'html.to_pdf', inputFileIds: [], options: {} })).toThrow();
    expect(() => jobCreateInputSchema.parse({
      operation: 'html.to_pdf',
      inputFileIds: ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'],
      options: {}
    })).toThrow();
    expect(() => jobCreateInputSchema.parse({
      operation: 'html.to_pdf', inputFileIds: ['11111111-1111-4111-8111-111111111111'], options: { url: 'https://example.test' }
    })).toThrow();
  });

  it('accepts image.convert with default WebP options and assigns the light queue', () => {
    const input = jobCreateInputSchema.parse({
      operation: 'image.convert',
      inputFileIds: ['11111111-1111-4111-8111-111111111111'],
      options: {}
    });
    expect(input.operation).toBe('image.convert');
    expect(input.options).toEqual({ format: 'webp' });
    expect(resourceClassForOperation(input.operation)).toBe('light');
    expect(jobCreateInputSchema.parse({
      operation: 'image.convert',
      inputFileIds: ['11111111-1111-4111-8111-111111111111'],
      options: { format: 'jpeg', quality: 80 }
    }).options).toEqual({ format: 'jpeg', quality: 80 });
    expect(jobCreateInputSchema.parse({
      operation: 'image.convert',
      inputFileIds: ['11111111-1111-4111-8111-111111111111'],
      options: { format: 'jpeg', quality: 1 }
    }).options).toEqual({ format: 'jpeg', quality: 1 });
    expect(jobCreateInputSchema.parse({
      operation: 'image.convert',
      inputFileIds: ['11111111-1111-4111-8111-111111111111'],
      options: { format: 'webp', quality: 100 }
    }).options).toEqual({ format: 'webp', quality: 100 });
    expect(() => jobCreateInputSchema.parse({
      operation: 'image.convert',
      inputFileIds: ['11111111-1111-4111-8111-111111111111'],
      options: { format: 'png', quality: 101 }
    })).toThrow();
    expect(() => jobCreateInputSchema.parse({
      operation: 'image.convert',
      inputFileIds: ['11111111-1111-4111-8111-111111111111'],
      options: { format: 'jpeg', quality: 0 }
    })).toThrow();
    expect(() => jobCreateInputSchema.parse({
      operation: 'image.convert',
      inputFileIds: ['11111111-1111-4111-8111-111111111111'],
      options: { format: 'jpeg', quality: 10.5 }
    })).toThrow();
    expect(() => jobCreateInputSchema.parse({
      operation: 'image.convert',
      inputFileIds: ['11111111-1111-4111-8111-111111111111'],
      options: { unexpected: true }
    })).toThrow();
  });

  it('accepts image.resize defaults and validates dimension and percentage modes', () => {
    const input = jobCreateInputSchema.parse({
      operation: 'image.resize',
      inputFileIds: ['11111111-1111-4111-8111-111111111111'],
      options: { mode: 'percentage', percentage: 50 }
    });
    expect(input.options).toMatchObject({ mode: 'percentage', percentage: 50, preserveAspectRatio: true, fit: 'inside' });
    expect(resourceClassForOperation(input.operation)).toBe('light');
    expect(jobCreateInputSchema.parse({
      operation: 'image.resize',
      inputFileIds: ['11111111-1111-4111-8111-111111111111'],
      options: { mode: 'dimensions', width: 10, preserveAspectRatio: true, fit: 'cover' }
    }).options).toMatchObject({ mode: 'dimensions', width: 10, preserveAspectRatio: true, fit: 'cover' });
    expect(() => jobCreateInputSchema.parse({
      operation: 'image.resize', inputFileIds: ['11111111-1111-4111-8111-111111111111'],
      options: { mode: 'dimensions', width: 10, preserveAspectRatio: false, fit: 'inside' }
    })).toThrow();
    expect(() => jobCreateInputSchema.parse({
      operation: 'image.resize', inputFileIds: ['11111111-1111-4111-8111-111111111111'],
      options: { mode: 'percentage', percentage: 1001 }
    })).toThrow();
  });

  it('accepts image.strip_metadata with empty options and assigns the light queue', () => {
    const input = jobCreateInputSchema.parse({
      operation: 'image.strip_metadata',
      inputFileIds: ['11111111-1111-4111-8111-111111111111']
    });
    expect(input.options).toEqual({});
    expect(resourceClassForOperation(input.operation)).toBe('light');
    expect(() => jobCreateInputSchema.parse({
      operation: 'image.strip_metadata',
      inputFileIds: ['11111111-1111-4111-8111-111111111111'],
      options: { keepExif: true }
    })).toThrow();
  });

  it('accepts image.compress defaults and validates quality and PNG mode', () => {
    const input = jobCreateInputSchema.parse({
      operation: 'image.compress',
      inputFileIds: ['11111111-1111-4111-8111-111111111111'],
      options: {}
    });
    expect(input.options).toEqual({ format: 'webp', pngMode: 'lossless' });
    expect(resourceClassForOperation(input.operation)).toBe('light');
    expect(jobCreateInputSchema.parse({
      operation: 'image.compress',
      inputFileIds: ['11111111-1111-4111-8111-111111111111'],
      options: { format: 'png', pngMode: 'palette' }
    }).options).toEqual({ format: 'png', pngMode: 'palette' });
    expect(() => jobCreateInputSchema.parse({
      operation: 'image.compress',
      inputFileIds: ['11111111-1111-4111-8111-111111111111'],
      options: { format: 'png', pngMode: 'other' }
    })).toThrow();
    expect(() => jobCreateInputSchema.parse({
      operation: 'image.compress',
      inputFileIds: ['11111111-1111-4111-8111-111111111111'],
      options: { format: 'jpeg', quality: 101 }
    })).toThrow();
  });

  it('accepts pdf.compress defaults and requires one input and custom DPI', () => {
    const input = jobCreateInputSchema.parse({
      operation: 'pdf.compress',
      inputFileIds: ['11111111-1111-4111-8111-111111111111'],
      options: {}
    });
    expect(input.options).toEqual({ preset: 'recommended' });
    expect(resourceClassForOperation(input.operation)).toBe('heavy');
    expect(() => jobCreateInputSchema.parse({
      operation: 'pdf.compress',
      inputFileIds: [
        '11111111-1111-4111-8111-111111111111',
        '22222222-2222-4222-8222-222222222222'
      ],
      options: {}
    })).toThrow();
    expect(() => jobCreateInputSchema.parse({
      operation: 'pdf.compress',
      inputFileIds: ['11111111-1111-4111-8111-111111111111'],
      options: { preset: 'custom' }
    })).toThrow();
  });

  it('accepts PDF-to-TXT layout options on the light queue', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    const defaults = jobCreateInputSchema.parse({ operation: 'pdf.to_txt', inputFileIds: [id], options: {} });
    expect(defaults.options).toEqual({ preserveLayout: false });
    expect(resourceClassForOperation(defaults.operation)).toBe('light');
    expect(jobCreateInputSchema.parse({ operation: 'pdf.to_txt', inputFileIds: [id], options: { preserveLayout: true } }).options)
      .toEqual({ preserveLayout: true });
    expect(() => jobCreateInputSchema.parse({ operation: 'pdf.to_txt', inputFileIds: [id, id], options: {} })).toThrow();
    expect(() => jobCreateInputSchema.parse({ operation: 'pdf.to_txt', inputFileIds: [id], options: { unexpected: true } })).toThrow();
  });
  it('accepts searchable PDF OCR languages on the heavy queue', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    const defaults = jobCreateInputSchema.parse({ operation: 'pdf.ocr', inputFileIds: [id], options: {} });
    expect(defaults.options).toEqual({ language: 'ind+eng' });
    expect(resourceClassForOperation(defaults.operation)).toBe('heavy');
    expect(jobCreateInputSchema.parse({ operation: 'pdf.ocr', inputFileIds: [id], options: { language: 'ind' } }).options).toEqual({ language: 'ind' });
    expect(jobCreateInputSchema.parse({ operation: 'pdf.ocr', inputFileIds: [id], options: { language: 'eng' } }).options).toEqual({ language: 'eng' });
    expect(() => jobCreateInputSchema.parse({ operation: 'pdf.ocr', inputFileIds: [id], options: { language: 'deu' } })).toThrow();
    expect(() => jobCreateInputSchema.parse({ operation: 'pdf.ocr', inputFileIds: [id, id], options: {} })).toThrow();
  });

  it('accepts watermark settings for one PDF and validates page selection', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    const input = jobCreateInputSchema.parse({
      operation: 'pdf.watermark',
      inputFileIds: [id],
      options: { text: 'CONFIDENTIAL', position: 'center', opacity: 0.25, rotation: -45, ranges: '1,3-4' }
    });
    expect(input.options).toEqual({ text: 'CONFIDENTIAL', position: 'center', opacity: 0.25, rotation: -45, ranges: '1,3-4' });
    expect(resourceClassForOperation(input.operation)).toBe('light');
    expect(() => jobCreateInputSchema.parse({
      operation: 'pdf.watermark', inputFileIds: [id], options: { text: '', position: 'center', opacity: 0.25, rotation: 0 }
    })).toThrow();
    expect(() => jobCreateInputSchema.parse({
      operation: 'pdf.watermark', inputFileIds: [id], options: { text: 'DRAFT', position: 'center', opacity: 1.1, rotation: 0 }
    })).toThrow();
    expect(() => jobCreateInputSchema.parse({
      operation: 'pdf.watermark', inputFileIds: [id, id], options: { text: 'DRAFT' }
    })).toThrow();
  });

  it('accepts compress.target_size defaults and validates a positive target', () => {
    const input = jobCreateInputSchema.parse({
      operation: 'compress.target_size',
      inputFileIds: ['11111111-1111-4111-8111-111111111111'],
      options: { targetBytes: 100_000 }
    });
    expect(input.options).toEqual({ targetBytes: 100_000, minQuality: 40, maxAttempts: 8 });
    expect(resourceClassForOperation(input.operation)).toBe('light');
    expect(() => jobCreateInputSchema.parse({
      operation: 'compress.target_size',
      inputFileIds: ['11111111-1111-4111-8111-111111111111'],
      options: { targetBytes: 0 }
    })).toThrow();
    expect(() => jobCreateInputSchema.parse({
      operation: 'compress.target_size',
      inputFileIds: ['11111111-1111-4111-8111-111111111111'],
      options: { targetBytes: -1 }
    })).toThrow();
    expect(resourceClassForOperation(input.operation, ['application/pdf'])).toBe('heavy');
  });

  it('accepts PDF merge with two to ten inputs and keeps it on the light queue', () => {
    const ids = Array.from({ length: 2 }, (_, index) => `11111111-1111-4111-8111-11111111111${index}`);
    const input = jobCreateInputSchema.parse({ operation: 'pdf.merge', inputFileIds: ids, options: {} });
    expect(input.options).toEqual({});
    expect(resourceClassForOperation(input.operation)).toBe('light');
    expect(() => jobCreateInputSchema.parse({ operation: 'pdf.merge', inputFileIds: [ids[0]], options: {} })).toThrow();
    expect(() => jobCreateInputSchema.parse({ operation: 'pdf.merge', inputFileIds: [...ids, ...ids, ...ids, ...ids, ...ids, ids[0]], options: {} })).toThrow();
    expect(() => jobCreateInputSchema.parse({ operation: 'pdf.merge', inputFileIds: ids, options: { unexpected: true } })).toThrow();
  });

  it('accepts PDF split, extract, and rotate options on the light queue', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    const split = jobCreateInputSchema.parse({ operation: 'pdf.split', inputFileIds: [id], options: { mode: 'ranges', ranges: '1-3,7' } });
    expect(split.options).toEqual({ mode: 'ranges', ranges: '1-3,7' });
    expect(resourceClassForOperation(split.operation)).toBe('light');

    const extract = jobCreateInputSchema.parse({ operation: 'pdf.extract_pages', inputFileIds: [id], options: { ranges: '2-4' } });
    expect(extract.options).toEqual({ ranges: '2-4' });
    expect(resourceClassForOperation(extract.operation)).toBe('light');

    const rotate = jobCreateInputSchema.parse({ operation: 'pdf.rotate', inputFileIds: [id], options: { angle: 180 } });
    expect(rotate.options).toEqual({ angle: 180, ranges: 'all' });
    expect(resourceClassForOperation(rotate.operation)).toBe('light');

    expect(() => jobCreateInputSchema.parse({ operation: 'pdf.split', inputFileIds: [id], options: { mode: 'every_n', n: 0 } })).toThrow();
    expect(() => jobCreateInputSchema.parse({ operation: 'pdf.split', inputFileIds: [id], options: { mode: 'ranges', ranges: '1-' } })).not.toThrow();
    expect(() => jobCreateInputSchema.parse({ operation: 'pdf.extract_pages', inputFileIds: [id], options: {} })).toThrow();
    expect(() => jobCreateInputSchema.parse({ operation: 'pdf.rotate', inputFileIds: [id], options: { angle: 45 } })).toThrow();
  });
});
