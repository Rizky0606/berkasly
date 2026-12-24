import busboy from 'busboy';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';

import {
  AppError,
  ErrorCode,
  MAX_MAGIC_SCAN_BYTES,
  createStorageKey,
  detectMagicBytesFromParts,
  detectOfficeTypeFromEntrySlice,
  findOoxmlContentTypesEntryFromParts,
  inspectFile,
  type LocalStorageDriver
} from '@berkasly/core';

export interface UploadStreamOptions {
  maxBytes: number;
  maxFiles: number;
  storage: LocalStorageDriver;
}

export interface UploadedPart {
  originalName: string;
  storageKey: string;
  sizeBytes: number;
  sha256: string;
  mime: string;
  extension: string;
}

function uploadError(message: string, code: ErrorCode = ErrorCode.VALIDATION_FAILED): AppError {
  return new AppError(code, message);
}

function sanitizeOriginalName(filename: string): string {
  const basename = filename
    .replace(/[\u0000-\u001f\u007f-\u009f]/gu, '')
    .split(/[\\/]/u).at(-1)?.trim() ?? '';
  return basename.length === 0 || basename === '.' || basename === '..' ? 'file' : basename;
}

function isMultipartContentType(contentType: string | null): boolean {
  return contentType?.toLowerCase().startsWith('multipart/form-data;') === true
    && /(?:^|;)\s*boundary\s*=\s*(?:"[^"]+"|[^;\s]+)/iu.test(contentType);
}

function readableRequest(request: Request): Readable {
  if (request.body === null) {
    throw uploadError('Body upload kosong.');
  }
  return Readable.fromWeb(request.body as unknown as WebReadableStream<Uint8Array>);
}

async function readStorageSlice(
  storage: LocalStorageDriver,
  storageKey: string,
  start: number,
  end: number
): Promise<Buffer> {
  const source = await storage.getStream(storageKey, { start, end });
  const chunks: Buffer[] = [];
  for await (const chunk of source) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

async function inspectStoredFile(
  storage: LocalStorageDriver,
  storageKey: string,
  sizeBytes: number,
  maxBytes: number
): Promise<{ mime: string; extension: string }> {
  if (sizeBytes === 0) {
    inspectFile(new Uint8Array(), { maxBytes });
  }
  const scanBytes = Math.min(sizeBytes, MAX_MAGIC_SCAN_BYTES);
  const bytes = await readStorageSlice(storage, storageKey, 0, scanBytes - 1);
  if (sizeBytes <= MAX_MAGIC_SCAN_BYTES) {
    const detected = inspectFile(bytes, { maxBytes });
    return { mime: detected.mime, extension: detected.extension };
  }
  const tailStart = Math.max(0, sizeBytes - MAX_MAGIC_SCAN_BYTES);
  const tail = tailStart < sizeBytes ? await readStorageSlice(storage, storageKey, tailStart, sizeBytes - 1) : Buffer.alloc(0);
  let detected = detectMagicBytesFromParts(bytes, tail, sizeBytes);
  // Large OOXML files (e.g. image-heavy DOCX > 2 MB) may store [Content_Types].xml outside both
  // prefix and tail slices; fetch only that bounded entry directly from its central-directory offset.
  if (detected.mime === 'application/zip') {
    const entry = findOoxmlContentTypesEntryFromParts(tail, sizeBytes);
    if (
      entry !== null &&
      entry.compressedSize <= MAX_MAGIC_SCAN_BYTES &&
      entry.uncompressedSize <= MAX_MAGIC_SCAN_BYTES &&
      entry.localHeaderOffset >= 0 &&
      entry.localHeaderOffset + 30 <= sizeBytes
    ) {
      const localHeader = await readStorageSlice(storage, storageKey, entry.localHeaderOffset, entry.localHeaderOffset + 29);
      const nameLength = localHeader.readUInt16LE(26);
      const extraLength = localHeader.readUInt16LE(28);
      const entryEnd = entry.localHeaderOffset + 30 + nameLength + extraLength + entry.compressedSize;
      if (entryEnd <= sizeBytes && entryEnd - entry.localHeaderOffset <= MAX_MAGIC_SCAN_BYTES + 65_536) {
        const entrySlice = await readStorageSlice(storage, storageKey, entry.localHeaderOffset, entryEnd - 1);
        const office = detectOfficeTypeFromEntrySlice(entrySlice, entry, entry.localHeaderOffset);
        if (office !== null) detected = office;
      }
    }
  }
  return { mime: detected.mime, extension: detected.extension };
}

export async function parseUploadStream(
  request: Request,
  options: UploadStreamOptions
): Promise<UploadedPart[]> {
  if (!isMultipartContentType(request.headers.get('content-type'))) {
    throw uploadError('Content-Type upload harus multipart/form-data.');
  }
  if (!Number.isSafeInteger(options.maxBytes) || options.maxBytes <= 0
    || !Number.isSafeInteger(options.maxFiles) || options.maxFiles <= 0) {
    throw uploadError('Batas upload tidak valid.');
  }

  const parser = busboy({
    headers: Object.fromEntries(request.headers.entries()),
    defParamCharset: 'utf8',
    limits: {
      files: options.maxFiles,
      fileSize: options.maxBytes,
      parts: options.maxFiles + 10,
      fields: 10
    }
  });
  const requestStream = readableRequest(request);
  const uploaded: UploadedPart[] = [];
  const temporaryKeys: string[] = [];
  const pendingWrites: Promise<void>[] = [];
  let failure: AppError | null = null;
  let fileCount = 0;
  let sawFilesField = false;

  const fail = (error: AppError): void => {
    if (failure === null) {
      failure = error;
      requestStream.destroy(error);
      parser.destroy(error);
    }
  };

  parser.on('file', (fieldName, file, info) => {
    if (fieldName !== 'files') {
      file.resume();
      fail(uploadError('Field upload harus bernama files.'));
      return;
    }
    sawFilesField = true;
    fileCount += 1;
    if (fileCount > options.maxFiles) {
      file.resume();
      fail(uploadError('Jumlah file melebihi batas.', ErrorCode.TOO_MANY_FILES));
      return;
    }

    const id = randomUUID();
    const storageKey = createStorageKey('inputs', new Date(), id);
    temporaryKeys.push(storageKey);
    const write = options.storage.put(storageKey, file, { maxBytes: options.maxBytes })
      .then(async (stored) => {
        if (file.truncated) {
          throw uploadError('Ukuran file melebihi batas.', ErrorCode.FILE_TOO_LARGE);
        }
        const detected = await inspectStoredFile(options.storage, storageKey, stored.sizeBytes, options.maxBytes);
        uploaded.push({
          originalName: sanitizeOriginalName(info.filename),
          storageKey,
          sizeBytes: stored.sizeBytes,
          sha256: stored.sha256,
          mime: detected.mime,
          extension: detected.extension
        });
      })
      .catch((error: unknown) => {
        fail(error instanceof AppError ? error : new AppError(ErrorCode.INTERNAL, 'Upload tidak dapat disimpan.', { cause: error }));
      });
    pendingWrites.push(write);
  });
  parser.on('field', (fieldName) => {
    fail(uploadError(`Field multipart tidak didukung: ${fieldName}.`));
  });
  parser.on('filesLimit', () => fail(uploadError('Jumlah file melebihi batas.', ErrorCode.TOO_MANY_FILES)));
  parser.on('partsLimit', () => fail(uploadError('Multipart upload memiliki terlalu banyak bagian.')));
  parser.on('fieldsLimit', () => fail(uploadError('Multipart upload memiliki terlalu banyak field.')));
  parser.on('error', (error) => fail(error instanceof AppError ? error : uploadError('Format multipart tidak valid.')));
  const onAbort = (): void => fail(new AppError(ErrorCode.CANCELLED, 'Upload dibatalkan.'));
  request.signal.addEventListener('abort', onAbort, { once: true });

  try {
    await new Promise<void>((resolve, reject) => {
      parser.once('finish', resolve);
      parser.once('error', reject);
      requestStream.once('error', reject);
      requestStream.pipe(parser);
    });
    await Promise.all(pendingWrites);
    if (failure !== null) {
      throw failure;
    }
    if (!sawFilesField || uploaded.length === 0) {
      throw uploadError('Tidak ada file untuk diunggah.');
    }
    return uploaded;
  } catch (error) {
    await Promise.allSettled(pendingWrites);
    await Promise.all(temporaryKeys.map((key) => options.storage.delete(key).catch(() => undefined)));
    if (failure !== null) {
      throw failure;
    }
    if (error instanceof AppError) {
      throw error;
    }
    throw uploadError('Upload tidak dapat diproses.');
  } finally {
    request.signal.removeEventListener('abort', onAbort);
  }
}

export async function deleteUploadedParts(
  storage: LocalStorageDriver,
  uploaded: readonly Pick<UploadedPart, 'storageKey'>[]
): Promise<void> {
  await Promise.all(uploaded.map((part) => storage.delete(part.storageKey).catch(() => undefined)));
}
