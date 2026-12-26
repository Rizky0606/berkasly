import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import type { FileDto } from '../../lib/files/service.js';
import { messages } from '../../messages/id.js';
import OfficeComparison, { type OfficeComparisonProps } from './OfficeComparison.js';
import { JobFailureGuidance, JobWarning } from './JobWorkspace.js';
import { BACKOFF_POLL_DELAY_MS, INITIAL_POLL_DELAY_MS, isTerminal, pollDelay } from './job-state.js';

vi.mock('./PdfViewer.js', async () => {
  const { createElement: createMockElement } = await import('react');
  return {
    default: ({ fileUrl, fileName }: Readonly<{ fileUrl: string; fileName: string }>) =>
      createMockElement('div', { 'data-pdf-url': fileUrl, 'data-pdf-name': fileName })
  };
});

describe('JobWorkspace polling helpers', () => {
  it('starts at 1.5 seconds and backs off to a maximum of 5 seconds', () => {
    expect(pollDelay(0)).toBe(INITIAL_POLL_DELAY_MS);
    expect(pollDelay(1)).toBe(3000);
    expect(pollDelay(2)).toBe(BACKOFF_POLL_DELAY_MS);
    expect(pollDelay(10)).toBe(BACKOFF_POLL_DELAY_MS);
  });

  it.each([
    ['pdf.to_docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', messages.job.docxTableCount],
    ['pdf.to_xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', messages.job.xlsxSheetCount]
  ] as const)('renders %s comparisons with authenticated PDF previews and indicative metrics', (operation, outputMime, resultMetricLabel) => {
    const input: FileDto = {
      id: '11111111-1111-4111-8111-111111111111', role: 'ORIGINAL', name: 'source.pdf', mime: 'application/pdf', sizeBytes: 10,
      pinned: false, expiresAt: null, createdAt: '2026-12-23T00:00:00.000Z'
    };
    const output: FileDto = {
      id: '22222222-2222-4222-8222-222222222222', role: 'OUTPUT', name: operation === 'pdf.to_docx' ? 'result.docx' : 'result.xlsx', mime: outputMime, sizeBytes: 20,
      pinned: false, expiresAt: null, createdAt: '2026-12-23T00:00:00.000Z'
    };
    const preview: FileDto = {
      id: '33333333-3333-4333-8333-333333333333', role: 'PREVIEW', name: 'result.pdf', mime: 'application/pdf', sizeBytes: 30, sourceFileId: output.id,
      pinned: false, expiresAt: null, createdAt: '2026-12-23T00:00:00.000Z'
    };
    const props: OfficeComparisonProps = {
      input, output, preview, operation, sourcePageCount: 3, resultPageCount: 4, sourceRuledTableCount: 5,
      resultItemCount: 6, fidelityWarning: 'Tata letak hasil mungkin berbeda.'
    };
    const markup = renderToStaticMarkup(createElement(OfficeComparison, props));

    expect(markup).toContain(`data-pdf-url="/api/files/${input.id}/preview"`);
    expect(markup).toContain(`data-pdf-url="/api/files/${preview.id}/preview"`);
    expect(markup).toContain('data-pdf-name="result.' + (operation === 'pdf.to_docx' ? 'docx' : 'xlsx') + '"');
    expect(markup).toContain('<dd>3</dd>');
    expect(markup).toContain('<dd>4</dd>');
    expect(markup).toContain('<dd>5</dd>');
    expect(markup).toContain(`<dt>${resultMetricLabel}</dt><dd>6</dd>`);
    expect(markup.match(/Tata letak hasil mungkin berbeda\./gu)).toHaveLength(1);
    expect(markup).not.toContain(`data-pdf-url="/api/files/${output.id}/preview"`);
  });

  it('uses localized history labels and safe password errors', () => {
    expect(messages.job.operation('pdf.protect')).toBe(`Operasi: ${messages.history.operations['pdf.protect']}`);
    expect(messages.job.operation('pdf.unlock')).toBe(`Operasi: ${messages.history.operations['pdf.unlock']}`);
    expect(messages.errors.INVALID_PASSWORD).toBe('Password PDF salah atau tidak dapat digunakan.');
    expect(messages.errors.SECRET_UNAVAILABLE).toBe('Password tidak tersedia. Buat pekerjaan baru dan masukkan password kembali.');
  });

  it('renders localized action and data-safety guidance separately from manual retry eligibility', () => {
    const markup = renderToStaticMarkup(createElement(JobFailureGuidance, {
      error: {
        code: 'ENGINE_FAILED',
        message: 'Pemrosesan gagal.',
        suggestedAction: 'Periksa file dan opsi sebelum mencoba pekerjaan baru.',
        retrySafety: 'conditional',
        retrySafetyMessage: 'Mengulang tidak mengubah file sumber; penyebab deterministik mungkin tetap ada.'
      }
    }));

    expect(markup).toContain('Periksa file dan opsi sebelum mencoba pekerjaan baru.');
    expect(markup).toContain('conditional');
    expect(markup).toContain('Mengulang tidak mengubah file sumber; penyebab deterministik mungkin tetap ada.');
    expect(markup).toContain(messages.job.manualRetryHint);
  });

  it('renders actionable guidance for per-file failures while preserving ordinary warnings', () => {
    const fileFailure = renderToStaticMarkup(createElement(JobWarning, {
      warning: {
        code: 'FILE_FAILED',
        message: 'File rusak atau tidak dapat dibaca.',
        suggestedAction: 'Periksa file atau unggah salinan baru sebelum membuat pekerjaan lain.',
        retrySafety: 'safe',
        retrySafetyMessage: 'Mengulang tidak mengubah file sumber.',
        details: { fileName: 'scan.pdf' }
      }
    }));
    expect(fileFailure).toContain('File: scan.pdf');
    expect(fileFailure).toContain('<strong>File rusak atau tidak dapat dibaca.</strong>');
    expect(fileFailure).toContain('Periksa file atau unggah salinan baru sebelum membuat pekerjaan lain.');
    expect(fileFailure).toContain('safe');
    expect(fileFailure).toContain('Mengulang tidak mengubah file sumber.');

    const ordinary = renderToStaticMarkup(createElement(JobWarning, {
      warning: { code: 'FIDELITY_MAY_DIFFER', message: 'Tata letak hasil mungkin berbeda.' }
    }));
    expect(ordinary).toBe('<strong>Tata letak hasil mungkin berbeda.</strong>');
  });

  it('recognizes terminal statuses so polling can stop', () => {
    expect(isTerminal('COMPLETED')).toBe(true);
    expect(isTerminal('FAILED')).toBe(true);
    expect(isTerminal('CANCELLED')).toBe(true);
    expect(isTerminal('QUEUED')).toBe(false);
    expect(isTerminal('RUNNING')).toBe(false);
  });
});
