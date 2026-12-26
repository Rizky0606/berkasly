import { describe, expect, it } from 'vitest';

import {
  effectivePdfPageLimit,
  maxImagePixels,
  maxOutputBytes,
  maxUploadBytes,
  maxZipTotalBytes,
  operationTimeoutSeconds,
  processingLimitsFromConfig,
  type OperationTimeoutConfig,
  type ProcessingPolicyConfig
} from './processing-policy.js';

const config = {
  MAX_UPLOAD_MB: 100,
  MAX_BATCH_FILES: 10,
  MAX_PDF_PAGES: 500,
  MAX_IMAGE_MEGAPIXELS: 100,
  ZIP_MAX_ENTRIES: 1000,
  ZIP_MAX_RATIO: 100,
  ZIP_MAX_TOTAL_MB: 1024,
  TIMEOUT_PDF_OCR_S: 600,
  TIMEOUT_PDF_TO_OFFICE_S: 600,
  TIMEOUT_DOC_TO_PDF_S: 120,
  TIMEOUT_PDF_COMPRESS_S: 180,
  TIMEOUT_TARGET_SIZE_S: 240,
  TIMEOUT_PDF_TO_IMAGES_S: 120,
  TIMEOUT_IMAGE_S: 60
} satisfies ProcessingPolicyConfig & OperationTimeoutConfig;

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const PPTX_MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

describe('processing policy', () => {
  it('converts configured values to the existing byte and pixel budgets', () => {
    expect(maxUploadBytes(config)).toBe(100 * 1024 * 1024);
    expect(maxImagePixels(config)).toBe(100_000_000);
    expect(maxZipTotalBytes(config)).toBe(1024 * 1024 * 1024);
    expect(processingLimitsFromConfig(config)).toEqual({
      maxUploadBytes: 100 * 1024 * 1024,
      maxBatchFiles: 10,
      maxPdfPages: 500,
      maxOcrRuntimeMs: 600_000,
      maxPdfToOfficeRuntimeMs: 600_000,
      maxOfficeOutputBytes: 100 * 1024 * 1024,
      maxImagePixels: 100_000_000,
      zipMaxEntries: 1000,
      zipMaxRatio: 100,
      zipMaxTotalBytes: 1024 * 1024 * 1024
    });
  });

  it('preserves configured PDF pages and the OCR/Office 50-page cap', () => {
    expect(effectivePdfPageLimit('pdf.compress', 500)).toBe(500);
    expect(effectivePdfPageLimit('pdf.ocr', 500)).toBe(50);
    expect(effectivePdfPageLimit('pdf.to_docx', 40)).toBe(40);
    expect(effectivePdfPageLimit('pdf.to_xlsx', 500)).toBe(50);
  });

  it('keeps operation watchdog values and the Office output cap scoped to DOCX/XLSX', () => {
    expect(operationTimeoutSeconds('doc.to_pdf', config)).toBe(120);
    expect(operationTimeoutSeconds('pdf.compress', config)).toBe(180);
    expect(operationTimeoutSeconds('compress.target_size', config)).toBe(240);
    expect(operationTimeoutSeconds('pdf.to_images', config)).toBe(120);
    expect(operationTimeoutSeconds('pdf.to_txt', config)).toBe(120);
    expect(operationTimeoutSeconds('pdf.ocr', config)).toBe(600);
    expect(operationTimeoutSeconds('pdf.to_docx', config)).toBe(600);
    expect(operationTimeoutSeconds('archive.zip_extract', config)).toBe(120);
    expect(operationTimeoutSeconds('image.compress', config)).toBe(60);
    const limits = { ...processingLimitsFromConfig(config), maxUploadBytes: 200 * 1024 * 1024 };
    expect(maxOutputBytes(DOCX_MIME, limits)).toBe(100 * 1024 * 1024);
    expect(maxOutputBytes(XLSX_MIME, limits)).toBe(100 * 1024 * 1024);
    expect(maxOutputBytes(PPTX_MIME, limits)).toBe(200 * 1024 * 1024);
  });
});
