import { AppError, ErrorCode } from '../errors.js';
import { assertAllowedFile, type OperationId } from './allowlist.js';
import { detectMagicBytes, type DetectedFile } from './magic.js';

export interface InspectFileOptions {
  maxBytes?: number;
  operation?: OperationId;
}

export interface InspectedFile extends DetectedFile {
  sizeBytes: number;
}

export function inspectFile(input: Uint8Array, options: InspectFileOptions = {}): InspectedFile {
  const sizeBytes = input.byteLength;
  if (sizeBytes === 0) {
    throw new AppError(ErrorCode.CORRUPT_FILE, 'File kosong tidak dapat diproses.');
  }
  if (options.maxBytes !== undefined && (!Number.isSafeInteger(options.maxBytes) || options.maxBytes <= 0)) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, 'Batas ukuran file tidak valid.');
  }
  if (options.maxBytes !== undefined && sizeBytes > options.maxBytes) {
    throw new AppError(ErrorCode.FILE_TOO_LARGE, 'Ukuran file melebihi batas yang diizinkan.', {
      details: { maxBytes: options.maxBytes }
    });
  }

  const detected = detectMagicBytes(input);
  if (options.operation !== undefined) {
    assertAllowedFile(options.operation, detected);
  }
  return { ...detected, sizeBytes };
}
