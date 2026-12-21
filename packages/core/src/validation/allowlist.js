import { AppError, ErrorCode } from '../errors.js';
const ALL_FILE_TYPES = [
    'pdf',
    'jpeg',
    'png',
    'webp',
    'gif',
    'heif',
    'zip',
    'docx',
    'xlsx',
    'pptx',
    'txt'
];
const IMAGE_TYPES = ['jpeg', 'png', 'webp', 'heif'];
const STRIP_METADATA_TYPES = [...IMAGE_TYPES, 'gif'];
const CONVERT_IMAGE_TYPES = ['jpeg', 'png', 'webp', 'gif', 'heif'];
const COMMON_IMAGE_TYPES = ['jpeg', 'png', 'webp'];
const PDF_TYPES = ['pdf'];
export const OPERATION_ALLOWLIST = {
    'doc.to_pdf': ['docx', 'xlsx', 'pptx', 'txt'],
    'image.convert': CONVERT_IMAGE_TYPES,
    'image.resize': COMMON_IMAGE_TYPES,
    'image.compress': COMMON_IMAGE_TYPES,
    'image.strip_metadata': STRIP_METADATA_TYPES,
    'image.to_pdf': COMMON_IMAGE_TYPES,
    'pdf.compress': PDF_TYPES,
    'pdf.merge': PDF_TYPES,
    'pdf.split': PDF_TYPES,
    'pdf.rotate': PDF_TYPES,
    'pdf.extract_pages': PDF_TYPES,
    'pdf.reorder': PDF_TYPES,
    'pdf.to_images': PDF_TYPES,
    'compress.target_size': ['jpeg', 'png', 'webp', 'pdf'],
    'archive.zip_create': ALL_FILE_TYPES,
    'archive.zip_extract': ['zip']
};
function operationNotSupported() {
    return new AppError(ErrorCode.UNSUPPORTED_TYPE, 'Operasi atau format file tidak didukung.');
}
export function allowedFileTypes(operation) {
    return OPERATION_ALLOWLIST[operation];
}
export function assertAllowedFile(operation, file) {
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
export function isAllowedFile(operation, file) {
    const allowed = OPERATION_ALLOWLIST[operation];
    return allowed !== undefined && allowed.includes(file.type);
}
