import { FileRole, JobStatus } from '@berkasly/db';
import { AppError, ErrorCode, LocalStorageDriver } from '@berkasly/core';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
export async function getOwnedFileForStream(database, userId, fileId) {
    if (!UUID_PATTERN.test(fileId)) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, 'ID file tidak valid.');
    }
    const file = await database.storedFile.findFirst({
        where: {
            id: fileId,
            userId,
            deletedAt: null,
            OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }]
        }
    });
    if (file === null) {
        throw new AppError(ErrorCode.NOT_FOUND, 'File tidak ditemukan.');
    }
    const sizeBytes = Number(file.sizeBytes);
    if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0) {
        throw new AppError(ErrorCode.INTERNAL, 'Metadata file tidak valid.');
    }
    return {
        id: file.id,
        originalName: file.originalName,
        storageKey: file.storageKey,
        mime: file.mime,
        sizeBytes
    };
}
export function createStorageDriver(config) {
    return new LocalStorageDriver(config.DATA_DIR);
}
export function toFileDto(file) {
    return {
        id: file.id,
        role: file.role,
        name: file.originalName,
        mime: file.mime,
        sizeBytes: Number(file.sizeBytes),
        ...(file.pageCount === null ? {} : { pageCount: file.pageCount }),
        ...(file.width === null ? {} : { width: file.width }),
        ...(file.height === null ? {} : { height: file.height }),
        ...(file.sourceFileId === null ? {} : file.sourceFileId === undefined ? {} : { sourceFileId: file.sourceFileId }),
        pinned: file.pinned,
        expiresAt: file.expiresAt?.toISOString() ?? null,
        createdAt: file.createdAt.toISOString()
    };
}
export async function createOriginalFiles(database, storage, userId, uploaded, config) {
    const expiresAt = new Date(Date.now() + config.UPLOAD_TTL_HOURS * 60 * 60 * 1000);
    const created = [];
    try {
        const files = [];
        for (const part of uploaded) {
            const file = await database.storedFile.create({
                data: {
                    userId,
                    role: FileRole.ORIGINAL,
                    originalName: part.originalName,
                    storageKey: part.storageKey,
                    mime: part.mime,
                    sizeBytes: BigInt(part.sizeBytes),
                    sha256: part.sha256,
                    expiresAt
                }
            });
            created.push({ id: file.id, storageKey: part.storageKey });
            files.push(toFileDto(file));
        }
        return files;
    }
    catch (error) {
        await Promise.all(created.map(async (file) => {
            await database.storedFile.delete({ where: { id: file.id } }).catch(() => undefined);
            await storage.delete(file.storageKey).catch(() => undefined);
        }));
        await Promise.all(uploaded
            .filter((part) => !created.some((file) => file.storageKey === part.storageKey))
            .map((part) => storage.delete(part.storageKey).catch(() => undefined)));
        throw error;
    }
}
export async function deleteFile(database, storage, userId, fileId) {
    if (!UUID_PATTERN.test(fileId)) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, 'ID file tidak valid.');
    }
    const file = await database.storedFile.findFirst({ where: { id: fileId, userId } });
    if (file === null) {
        throw new AppError(ErrorCode.NOT_FOUND, 'File tidak ditemukan.');
    }
    const activeInput = await database.storedFile.findFirst({
        where: { id: file.id, inputOf: { some: { job: { status: { in: [JobStatus.QUEUED, JobStatus.RUNNING] } } } } },
        select: { id: true }
    });
    const activeOutput = await database.storedFile.findFirst({
        where: { id: file.id, producedBy: { status: { in: [JobStatus.QUEUED, JobStatus.RUNNING] } } },
        select: { id: true }
    });
    if (activeInput !== null || activeOutput !== null) {
        throw new AppError(ErrorCode.CONFLICT, 'File masih digunakan oleh job yang sedang berjalan.');
    }
    await storage.delete(file.storageKey);
    await database.storedFile.delete({ where: { id: file.id } });
}
export async function pinFile(database, userId, fileId, pinned, config) {
    if (!UUID_PATTERN.test(fileId))
        throw new AppError(ErrorCode.VALIDATION_FAILED, 'ID file tidak valid.');
    const file = await database.storedFile.findFirst({ where: { id: fileId, userId, deletedAt: null } });
    if (file === null)
        throw new AppError(ErrorCode.NOT_FOUND, 'File tidak ditemukan.');
    const expiresAt = pinned ? null : new Date(Date.now() + (file.role === FileRole.ORIGINAL ? config.UPLOAD_TTL_HOURS : config.OUTPUT_TTL_HOURS) * 60 * 60 * 1000);
    const updated = await database.storedFile.update({ where: { id: file.id }, data: { pinned, expiresAt } });
    return toFileDto(updated);
}
