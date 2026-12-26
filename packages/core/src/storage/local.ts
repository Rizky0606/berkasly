import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { copyFile, link, lstat, mkdir, realpath, rm, stat, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, win32 } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform, type Readable } from 'node:stream';
import type { Stats } from 'node:fs';

import { AppError, ErrorCode } from '../errors.js';
import type {
  StorageDriver,
  StoragePutOptions,
  StoragePutResult,
  StorageRange
} from './driver.js';

function storageError(message: string, cause: unknown): AppError {
  return new AppError(ErrorCode.INTERNAL, message, { cause });
}

function invalidKey(message = 'Storage key tidak valid.'): AppError {
  return new AppError(ErrorCode.VALIDATION_FAILED, message);
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function isInsideRoot(root: string, candidate: string): boolean {
  const pathRelative = relative(root, candidate);
  return pathRelative === '' || (!pathRelative.startsWith('..') && !isAbsolute(pathRelative));
}

function validateMaxBytes(maxBytes: number | undefined): void {
  if (maxBytes !== undefined && (!Number.isSafeInteger(maxBytes) || maxBytes < 0)) {
    throw invalidKey('Batas ukuran file tidak valid.');
  }
}

function validateRange(range: StorageRange): void {
  if (!Number.isSafeInteger(range.start) || !Number.isSafeInteger(range.end) || range.start < 0 || range.end < range.start) {
    throw invalidKey('Rentang file tidak valid.');
  }
}

export class LocalStorageDriver implements StorageDriver {
  private readonly configuredRoot: string;

  public constructor(rootPath: string) {
    if (rootPath.trim().length === 0) {
      throw invalidKey('Direktori storage tidak valid.');
    }
    this.configuredRoot = resolve(rootPath);
  }

  public async put(sourceKey: string, source: Readable, opts: StoragePutOptions = {}): Promise<StoragePutResult> {
    validateMaxBytes(opts.maxBytes);
    const targetPath = await this.resolveStoragePath(sourceKey, true);
    const temporaryPath = join(dirname(targetPath), `.${basename(targetPath)}.${randomUUID()}.tmp`);
    const digest = createHash('sha256');
    let sizeBytes = 0;

    const limitedSource = new Transform({
      transform: (chunk: Buffer | string, _encoding, callback) => {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        sizeBytes += buffer.byteLength;
        if (opts.maxBytes !== undefined && sizeBytes > opts.maxBytes) {
          callback(new AppError(ErrorCode.FILE_TOO_LARGE, 'Ukuran file melebihi batas yang diizinkan.'));
          return;
        }
        digest.update(buffer);
        callback(null, buffer);
      }
    });

    try {
      await pipeline(source, limitedSource, createWriteStream(temporaryPath, { flags: 'wx', mode: 0o600 }));
      try {
        await link(temporaryPath, targetPath);
        await unlink(temporaryPath);
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
          throw new AppError(ErrorCode.VALIDATION_FAILED, 'Storage key sudah digunakan.');
        }
        throw error;
      }
      return { sizeBytes, sha256: digest.digest('hex') };
    } catch (error) {
      await rm(temporaryPath, { force: true }).catch(() => undefined);
      if (error instanceof AppError) {
        throw error;
      }
      throw storageError('File tidak dapat disimpan.', error);
    }
  }

  public async getStream(sourceKey: string, range?: StorageRange): Promise<Readable> {
    const filePath = await this.resolveStoragePath(sourceKey, false);
    let fileStat: Stats;
    try {
      fileStat = await stat(filePath);
    } catch (error) {
      if (isMissing(error)) {
        throw new AppError(ErrorCode.STORAGE_MISSING, 'File sumber tidak tersedia di penyimpanan.');
      }
      throw storageError('File tidak dapat dibaca.', error);
    }
    if (!fileStat.isFile()) {
      throw new AppError(ErrorCode.STORAGE_MISSING, 'File sumber tidak tersedia di penyimpanan.');
    }
    if (range === undefined) {
      return createReadStream(filePath);
    }
    validateRange(range);
    if (range.start >= fileStat.size) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, 'Rentang file tidak valid.');
    }
    return createReadStream(filePath, { start: range.start, end: Math.min(range.end, fileStat.size - 1) });
  }

  public async copyToLocal(sourceKey: string, destinationPath: string): Promise<void> {
    const sourcePath = await this.resolveStoragePath(sourceKey, false);
    let sourceStat: Stats;
    try {
      sourceStat = await stat(sourcePath);
    } catch (error) {
      if (isMissing(error)) {
        throw new AppError(ErrorCode.STORAGE_MISSING, 'File sumber tidak tersedia di penyimpanan.');
      }
      throw storageError('File tidak dapat disalin.', error);
    }
    if (!sourceStat.isFile()) {
      throw new AppError(ErrorCode.STORAGE_MISSING, 'File sumber tidak tersedia di penyimpanan.');
    }
    try {
      await mkdir(dirname(destinationPath), { recursive: true, mode: 0o700 });
      await copyFile(sourcePath, destinationPath);
    } catch (error) {
      if (isMissing(error)) {
        try {
          const currentSourceStat = await stat(sourcePath);
          if (!currentSourceStat.isFile()) {
            throw new AppError(ErrorCode.STORAGE_MISSING, 'File sumber tidak tersedia di penyimpanan.');
          }
        } catch (sourceError) {
          if (isMissing(sourceError)) {
            throw new AppError(ErrorCode.STORAGE_MISSING, 'File sumber tidak tersedia di penyimpanan.');
          }
          if (sourceError instanceof AppError) throw sourceError;
        }
      }
      throw storageError('File tidak dapat disalin.', error);
    }
  }

  public async putFromLocal(sourceKey: string, sourcePath: string, opts: StoragePutOptions = {}): Promise<StoragePutResult> {
    let sourceStat: Stats;
    try {
      sourceStat = await lstat(sourcePath);
    } catch (error) {
      if (isMissing(error)) {
        throw new AppError(ErrorCode.NOT_FOUND, 'File sumber tidak ditemukan.');
      }
      throw storageError('File sumber tidak dapat dibaca.', error);
    }
    if (!sourceStat.isFile()) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, 'File sumber tidak valid.');
    }
    return this.put(sourceKey, createReadStream(sourcePath), opts);
  }

  public async delete(sourceKey: string): Promise<void> {
    const filePath = await this.resolveStoragePath(sourceKey, false);
    try {
      const fileStat = await lstat(filePath);
      if (!fileStat.isFile()) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, 'Storage key bukan file.');
      }
      await unlink(filePath);
    } catch (error) {
      if (isMissing(error)) {
        return;
      }
      if (error instanceof AppError) {
        throw error;
      }
      throw storageError('File tidak dapat dihapus.', error);
    }
  }

  public async exists(sourceKey: string): Promise<boolean> {
    const filePath = await this.resolveStoragePath(sourceKey, false);
    try {
      const fileStat = await lstat(filePath);
      return fileStat.isFile();
    } catch (error) {
      if (isMissing(error)) {
        return false;
      }
      throw storageError('Storage tidak dapat diperiksa.', error);
    }
  }

  private async resolveStoragePath(sourceKey: string, createParent: boolean): Promise<string> {
    const segments = this.validateKey(sourceKey);
    const rootPath = await this.ensureRoot();
    const targetPath = resolve(rootPath, ...segments);
    if (!isInsideRoot(rootPath, targetPath)) {
      throw invalidKey();
    }

    const parentPath = dirname(targetPath);
    await this.assertNoSymlink(rootPath, targetPath);
    if (createParent) {
      try {
        await mkdir(parentPath, { recursive: true, mode: 0o700 });
      } catch (error) {
        if (error instanceof AppError) {
          throw error;
        }
        throw storageError('Direktori storage tidak dapat dibuat.', error);
      }
      await this.assertNoSymlink(rootPath, targetPath);
    }
    return targetPath;
  }

  private async ensureRoot(): Promise<string> {
    try {
      await mkdir(this.configuredRoot, { recursive: true, mode: 0o700 });
      const configuredStat = await lstat(this.configuredRoot);
      if (configuredStat.isSymbolicLink()) {
        throw new AppError(ErrorCode.FORBIDDEN, 'Direktori storage tidak boleh berupa symlink.');
      }
      const rootPath = await realpath(this.configuredRoot);
      const rootStat = await lstat(rootPath);
      if (!rootStat.isDirectory()) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, 'Direktori storage tidak valid.');
      }
      return rootPath;
    } catch (error) {
      if (error instanceof AppError) {
        throw error;
      }
      throw storageError('Direktori storage tidak dapat diakses.', error);
    }
  }

  private async assertNoSymlink(rootPath: string, targetPath: string): Promise<void> {
    const targetRelative = relative(rootPath, targetPath);
    const segments = targetRelative.length === 0 ? [] : targetRelative.split(/[\\/]+/u);
    let currentPath = rootPath;

    for (const segment of segments) {
      currentPath = join(currentPath, segment);
      try {
        const currentStat = await lstat(currentPath);
        if (currentStat.isSymbolicLink()) {
          throw new AppError(ErrorCode.FORBIDDEN, 'Akses ke path storage tidak diizinkan.');
        }
        if (currentPath !== targetPath && !currentStat.isDirectory()) {
          throw invalidKey();
        }
      } catch (error) {
        if (isMissing(error)) {
          break;
        }
        throw error;
      }
    }

    const existingPath = await this.existingAncestor(targetPath);
    const resolvedExistingPath = await realpath(existingPath);
    if (!isInsideRoot(rootPath, resolvedExistingPath)) {
      throw new AppError(ErrorCode.FORBIDDEN, 'Akses ke path storage tidak diizinkan.');
    }
  }

  private async existingAncestor(targetPath: string): Promise<string> {
    let currentPath = targetPath;
    while (true) {
      try {
        await lstat(currentPath);
        return currentPath;
      } catch (error) {
        if (!isMissing(error)) {
          throw storageError('Path storage tidak dapat diperiksa.', error);
        }
        const parentPath = dirname(currentPath);
        if (parentPath === currentPath) {
          throw new AppError(ErrorCode.NOT_FOUND, 'File tidak ditemukan.');
        }
        currentPath = parentPath;
      }
    }
  }

  private validateKey(sourceKey: string): string[] {
    if (sourceKey.length === 0 || sourceKey.includes('\0') || sourceKey.includes('\\') || sourceKey.startsWith('/') || sourceKey.includes(':') || isAbsolute(sourceKey) || win32.isAbsolute(sourceKey)) {
      throw invalidKey();
    }
    const segments = sourceKey.split('/');
    if (segments.some((segment) => segment.length === 0 || segment === '.' || segment === '..')) {
      throw invalidKey();
    }
    return segments;
  }
}
