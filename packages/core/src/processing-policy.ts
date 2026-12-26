import type { ProcessingLimits } from './adapters/types.js';
import type { BerkaslyConfig } from './config.js';

export const BYTES_PER_MEGABYTE = 1024 * 1024;
export const PIXELS_PER_MEGAPIXEL = 1_000_000;
export const MAX_OCR_AND_OFFICE_PDF_PAGES = 50;
export const OCR_SKIP_BIG_MEGAPIXELS = 50;
export const DEFAULT_OCR_RUNTIME_MS = 600_000;
export const DEFAULT_PDF_TO_OFFICE_TIMEOUT_MS = 600_000;
export const MAX_OFFICE_OUTPUT_BYTES = 100 * BYTES_PER_MEGABYTE;
export const ARCHIVE_TIMEOUT_SECONDS = 120;

export type ProcessingPolicyConfig = Pick<BerkaslyConfig,
  'MAX_UPLOAD_MB' | 'MAX_BATCH_FILES' | 'MAX_PDF_PAGES' | 'MAX_IMAGE_MEGAPIXELS'
  | 'ZIP_MAX_ENTRIES' | 'ZIP_MAX_RATIO' | 'ZIP_MAX_TOTAL_MB' | 'TIMEOUT_PDF_OCR_S'
  | 'TIMEOUT_PDF_TO_OFFICE_S'
>;

export function maxUploadBytes(config: Pick<BerkaslyConfig, 'MAX_UPLOAD_MB'>): number {
  return config.MAX_UPLOAD_MB * BYTES_PER_MEGABYTE;
}

export function maxImagePixels(config: Pick<BerkaslyConfig, 'MAX_IMAGE_MEGAPIXELS'>): number {
  return config.MAX_IMAGE_MEGAPIXELS * PIXELS_PER_MEGAPIXEL;
}

export function maxZipTotalBytes(config: Pick<BerkaslyConfig, 'ZIP_MAX_TOTAL_MB'>): number {
  return config.ZIP_MAX_TOTAL_MB * BYTES_PER_MEGABYTE;
}

export function effectivePdfPageLimit(operation: string, configuredMaxPages: number): number {
  switch (operation) {
    case 'pdf.ocr':
    case 'pdf.to_docx':
    case 'pdf.to_xlsx':
      return Math.min(configuredMaxPages, MAX_OCR_AND_OFFICE_PDF_PAGES);
    default:
      return configuredMaxPages;
  }
}

export function processingLimitsFromConfig(config: ProcessingPolicyConfig): ProcessingLimits {
  return {
    maxUploadBytes: maxUploadBytes(config),
    maxBatchFiles: config.MAX_BATCH_FILES,
    maxPdfPages: config.MAX_PDF_PAGES,
    maxOcrRuntimeMs: config.TIMEOUT_PDF_OCR_S * 1000,
    maxPdfToOfficeRuntimeMs: config.TIMEOUT_PDF_TO_OFFICE_S * 1000,
    maxOfficeOutputBytes: MAX_OFFICE_OUTPUT_BYTES,
    maxImagePixels: maxImagePixels(config),
    zipMaxEntries: config.ZIP_MAX_ENTRIES,
    zipMaxRatio: config.ZIP_MAX_RATIO,
    zipMaxTotalBytes: maxZipTotalBytes(config)
  };
}

export function maxOutputBytes(mime: string, limits: ProcessingLimits): number {
  return mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    || mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    ? limits.maxOfficeOutputBytes ?? MAX_OFFICE_OUTPUT_BYTES
    : limits.maxUploadBytes;
}

export type OperationTimeoutConfig = Pick<BerkaslyConfig,
  'TIMEOUT_DOC_TO_PDF_S' | 'TIMEOUT_PDF_COMPRESS_S' | 'TIMEOUT_TARGET_SIZE_S'
  | 'TIMEOUT_PDF_TO_IMAGES_S' | 'TIMEOUT_PDF_OCR_S' | 'TIMEOUT_PDF_TO_OFFICE_S' | 'TIMEOUT_IMAGE_S'
>;

export function operationTimeoutSeconds(operation: string, config: OperationTimeoutConfig): number {
  if (operation === 'doc.to_pdf' || operation === 'html.to_pdf') return config.TIMEOUT_DOC_TO_PDF_S;
  if (operation === 'pdf.compress') return config.TIMEOUT_PDF_COMPRESS_S;
  if (operation === 'compress.target_size') return config.TIMEOUT_TARGET_SIZE_S;
  if (operation === 'pdf.to_images' || operation === 'pdf.to_txt') return config.TIMEOUT_PDF_TO_IMAGES_S;
  if (operation === 'pdf.ocr') return config.TIMEOUT_PDF_OCR_S;
  if (operation === 'pdf.to_docx' || operation === 'pdf.to_xlsx') return config.TIMEOUT_PDF_TO_OFFICE_S;
  if (operation === 'archive.zip_create' || operation === 'archive.zip_extract') return ARCHIVE_TIMEOUT_SECONDS;
  return config.TIMEOUT_IMAGE_S;
}
