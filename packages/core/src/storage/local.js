import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { copyFile, link, lstat, mkdir, realpath, rm, stat, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, win32 } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { AppError, ErrorCode } from '../errors.js';
function storageError(message, cause) {
    return new AppError(ErrorCode.INTERNAL, message, { cause });
}
function invalidKey(message = 'Storage key tidak valid.') {
    return new AppError(ErrorCode.VALIDATION_FAILED, message);
}
function isMissing(error) {
    return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}
function isInsideRoot(root, candidate) {
    const pathRelative = relative(root, candidate);
    return pathRelative === '' || (!pathRelative.startsWith('..') && !isAbsolute(pathRelative));
}
function validateMaxBytes(maxBytes) {
    if (maxBytes !== undefined && (!Number.isSafeInteger(maxBytes) || maxBytes < 0)) {
        throw invalidKey('Batas ukuran file tidak valid.');
    }
}
function validateRange(range) {
    if (!Number.isSafeInteger(range.start) || !Number.isSafeInteger(range.end) || range.start < 0 || range.end < range.start) {
        throw invalidKey('Rentang file tidak valid.');
    }
}
export class LocalStorageDriver {
    configuredRoot;
    constructor(rootPath) {
        if (rootPath.trim().length === 0) {
            throw invalidKey('Direktori storage tidak valid.');
        }
        this.configuredRoot = resolve(rootPath);
    }
    async put(sourceKey, source, opts = {}) {
        validateMaxBytes(opts.maxBytes);
        const targetPath = await this.resolveStoragePath(sourceKey, true);
        const temporaryPath = join(dirname(targetPath), `.${basename(targetPath)}.${randomUUID()}.tmp`);
        const digest = createHash('sha256');
        let sizeBytes = 0;
        const limitedSource = new Transform({
            transform: (chunk, _encoding, callback) => {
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
            }
            catch (error) {
                if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
                    throw new AppError(ErrorCode.VALIDATION_FAILED, 'Storage key sudah digunakan.');
                }
                throw error;
            }
            return { sizeBytes, sha256: digest.digest('hex') };
        }
        catch (error) {
            await rm(temporaryPath, { force: true }).catch(() => undefined);
            if (error instanceof AppError) {
                throw error;
            }
            throw storageError('File tidak dapat disimpan.', error);
        }
    }
    async getStream(sourceKey, range) {
        const filePath = await this.resolveStoragePath(sourceKey, false);
        let fileStat;
        try {
            fileStat = await stat(filePath);
        }
        catch (error) {
            if (isMissing(error)) {
                throw new AppError(ErrorCode.NOT_FOUND, 'File tidak ditemukan.');
            }
            throw storageError('File tidak dapat dibaca.', error);
        }
        if (!fileStat.isFile()) {
            throw new AppError(ErrorCode.NOT_FOUND, 'File tidak ditemukan.');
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
    async copyToLocal(sourceKey, destinationPath) {
        const sourcePath = await this.resolveStoragePath(sourceKey, false);
        try {
            const sourceStat = await stat(sourcePath);
            if (!sourceStat.isFile()) {
                throw new AppError(ErrorCode.NOT_FOUND, 'File tidak ditemukan.');
            }
            await mkdir(dirname(destinationPath), { recursive: true, mode: 0o700 });
            await copyFile(sourcePath, destinationPath);
        }
        catch (error) {
            if (error instanceof AppError) {
                throw error;
            }
            if (isMissing(error)) {
                throw new AppError(ErrorCode.NOT_FOUND, 'File tidak ditemukan.');
            }
            throw storageError('File tidak dapat disalin.', error);
        }
    }
    async putFromLocal(sourceKey, sourcePath, opts = {}) {
        let sourceStat;
        try {
            sourceStat = await lstat(sourcePath);
        }
        catch (error) {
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
    async delete(sourceKey) {
        const filePath = await this.resolveStoragePath(sourceKey, false);
        try {
            const fileStat = await lstat(filePath);
            if (!fileStat.isFile()) {
                throw new AppError(ErrorCode.VALIDATION_FAILED, 'Storage key bukan file.');
            }
            await unlink(filePath);
        }
        catch (error) {
            if (isMissing(error)) {
                return;
            }
            if (error instanceof AppError) {
                throw error;
            }
            throw storageError('File tidak dapat dihapus.', error);
        }
    }
    async exists(sourceKey) {
        const filePath = await this.resolveStoragePath(sourceKey, false);
        try {
            const fileStat = await lstat(filePath);
            return fileStat.isFile();
        }
        catch (error) {
            if (isMissing(error)) {
                return false;
            }
            throw storageError('Storage tidak dapat diperiksa.', error);
        }
    }
    async resolveStoragePath(sourceKey, createParent) {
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
            }
            catch (error) {
                if (error instanceof AppError) {
                    throw error;
                }
                throw storageError('Direktori storage tidak dapat dibuat.', error);
            }
            await this.assertNoSymlink(rootPath, targetPath);
        }
        return targetPath;
    }
    async ensureRoot() {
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
        }
        catch (error) {
            if (error instanceof AppError) {
                throw error;
            }
            throw storageError('Direktori storage tidak dapat diakses.', error);
        }
    }
    async assertNoSymlink(rootPath, targetPath) {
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
            }
            catch (error) {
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
    async existingAncestor(targetPath) {
        let currentPath = targetPath;
        while (true) {
            try {
                await lstat(currentPath);
                return currentPath;
            }
            catch (error) {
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
    validateKey(sourceKey) {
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
