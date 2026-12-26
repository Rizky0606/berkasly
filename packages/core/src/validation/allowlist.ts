import { AppError, ErrorCode } from '../errors.js';
import type { DetectedFile, FileType } from './magic.js';

export type OperationId =
  | 'noop.copy'
  | 'doc.to_pdf'
  | 'html.to_pdf'
  | 'image.convert'
  | 'image.resize'
  | 'image.compress'
  | 'image.strip_metadata'
  | 'image.to_pdf'
  | 'image.svg_to_raster'
  | 'pdf.compress'
  | 'pdf.merge'
  | 'pdf.split'
  | 'pdf.rotate'
  | 'pdf.watermark'
  | 'pdf.extract_pages'
  | 'pdf.reorder'
  | 'pdf.to_images'
  | 'pdf.ocr'
  | 'pdf.to_docx'
  | 'pdf.to_xlsx'
  | 'pdf.to_txt'
  | 'compress.target_size'
  | 'archive.zip_create'
  | 'archive.zip_extract';

const ALL_FILE_TYPES: readonly FileType[] = [
  'pdf',
  'jpeg',
  'png',
  'webp',
  'gif',
  'heif',
  'avif',
  'zip',
  'docx',
  'xlsx',
  'pptx',
  'txt',
  'odt',
  'ods',
  'odp',
  'rtf',
  'html'
];

const IMAGE_TYPES: readonly FileType[] = ['jpeg', 'png', 'webp', 'heif'];
const STRIP_METADATA_TYPES: readonly FileType[] = [...IMAGE_TYPES, 'gif'];
const CONVERT_IMAGE_TYPES: readonly FileType[] = ['jpeg', 'png', 'webp', 'gif', 'heif', 'avif'];
const COMMON_IMAGE_TYPES: readonly FileType[] = ['jpeg', 'png', 'webp'];
const PDF_TYPES: readonly FileType[] = ['pdf'];

export const OPERATION_ALLOWLIST: Readonly<Record<OperationId, readonly FileType[]>> = {
  'noop.copy': ALL_FILE_TYPES.filter((type) => type !== 'svg'),
  'doc.to_pdf': ['docx', 'xlsx', 'pptx', 'txt', 'odt', 'ods', 'odp', 'rtf'],
  'html.to_pdf': ['html'],
  'image.convert': CONVERT_IMAGE_TYPES,
  'image.resize': COMMON_IMAGE_TYPES,
  'image.compress': COMMON_IMAGE_TYPES,
  'image.strip_metadata': STRIP_METADATA_TYPES,
  'image.to_pdf': COMMON_IMAGE_TYPES,
  'image.svg_to_raster': ['svg'],
  'pdf.compress': PDF_TYPES,
  'pdf.merge': PDF_TYPES,
  'pdf.split': PDF_TYPES,
  'pdf.rotate': PDF_TYPES,
  'pdf.watermark': PDF_TYPES,
  'pdf.extract_pages': PDF_TYPES,
  'pdf.reorder': PDF_TYPES,
  'pdf.to_images': PDF_TYPES,
  'pdf.ocr': PDF_TYPES,
  'pdf.to_docx': PDF_TYPES,
  'pdf.to_xlsx': PDF_TYPES,
  'pdf.to_txt': PDF_TYPES,
  'compress.target_size': ['jpeg', 'png', 'webp', 'pdf'],
  'archive.zip_create': ALL_FILE_TYPES,
  'archive.zip_extract': ['zip']
};

function operationNotSupported(): AppError {
  return new AppError(ErrorCode.UNSUPPORTED_FORMAT, 'Operasi atau format file tidak didukung.');
}

export function allowedFileTypes(operation: OperationId): readonly FileType[] {
  return OPERATION_ALLOWLIST[operation];
}

export function assertAllowedFile(operation: OperationId, file: DetectedFile): void {
  const allowed = OPERATION_ALLOWLIST[operation];
  if (allowed === undefined) {
    throw operationNotSupported();
  }
  if (!allowed.includes(file.type)) {
    throw new AppError(ErrorCode.TYPE_MISMATCH, 'Format file tidak cocok dengan operasi yang dipilih.', {
      details: { operation, detectedType: file.type }
    });
  }
}

export function isAllowedFile(operation: OperationId, file: DetectedFile): boolean {
  const allowed = OPERATION_ALLOWLIST[operation];
  return allowed !== undefined && allowed.includes(file.type);
}
