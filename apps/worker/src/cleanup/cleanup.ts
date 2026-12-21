import { lstat, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

import { ErrorCode, type Logger, type StorageDriver } from '@berkasly/core';
import { JobStatus, type PrismaClient } from '@berkasly/db';

const ACTIVE_JOB_STATUSES = [JobStatus.QUEUED, JobStatus.RUNNING] as const;
const FAILED_JOB_STATUSES = [JobStatus.FAILED, JobStatus.CANCELLED] as const;

export interface CleanupDependencies {
  database: Pick<PrismaClient, 'job' | 'jobInput' | 'storedFile'>;
  storage: Pick<StorageDriver, 'delete'>;
  workDir: string;
  failedArtifactTtlHours: number;
  logger: Logger;
  now?: () => Date;
}

export interface CleanupReport {
  filesMarked: number;
  filesDeleted: number;
  filesFailed: number;
  bytesDeleted: number;
  workDirsDeleted: number;
  workDirsFailed: number;
}

interface CleanupFile {
  id: string;
  storageKey: string;
  sizeBytes: bigint;
  deletedAt: Date | null;
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function toSafeBytes(sizeBytes: bigint): number {
  const value = Number(sizeBytes);
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

async function findActiveFileIds(database: CleanupDependencies['database']): Promise<Set<string>> {
  const rows = await database.jobInput.findMany({
    where: { job: { status: { in: [...ACTIVE_JOB_STATUSES] } } },
    select: { fileId: true }
  });
  return new Set(rows.map((row) => row.fileId));
}

async function findActiveJobIds(database: CleanupDependencies['database']): Promise<Set<string>> {
  const rows = await database.job.findMany({
    where: { status: { in: [...ACTIVE_JOB_STATUSES] } },
    select: { id: true }
  });
  return new Set(rows.map((row) => row.id));
}

async function findFileCandidates(
  database: CleanupDependencies['database'],
  now: Date,
  failedBefore: Date,
  activeFileIds: Set<string>
): Promise<CleanupFile[]> {
  return database.storedFile.findMany({
    where: {
      id: { notIn: [...activeFileIds] },
      NOT: { producedBy: { is: { status: { in: [...ACTIVE_JOB_STATUSES] } } } },
      OR: [
        { deletedAt: { not: null }, pinned: false },
        { deletedAt: null, pinned: false, expiresAt: { lte: now } },
        {
          deletedAt: null,
          pinned: false,
          producedBy: {
            is: {
              status: { in: [...FAILED_JOB_STATUSES] },
              finishedAt: { lte: failedBefore }
            }
          }
        }
      ]
    },
    select: { id: true, storageKey: true, sizeBytes: true, deletedAt: true }
  });
}

async function markForDeletion(
  database: CleanupDependencies['database'],
  file: CleanupFile,
  now: Date
): Promise<boolean> {
  const result = await database.storedFile.updateMany({
    where: {
      id: file.id,
      pinned: false,
      ...(file.deletedAt === null ? { deletedAt: null } : {}),
      inputOf: { none: { job: { status: { in: [...ACTIVE_JOB_STATUSES] } } } },
      NOT: { producedBy: { is: { status: { in: [...ACTIVE_JOB_STATUSES] } } } }
    },
    data: { deletedAt: file.deletedAt ?? now }
  });
  return result.count > 0;
}

async function deleteFileCandidate(
  dependencies: CleanupDependencies,
  file: CleanupFile,
  now: Date,
  report: Pick<CleanupReport, 'filesMarked' | 'filesDeleted' | 'filesFailed' | 'bytesDeleted'>
): Promise<void> {
  try {
    if (await markForDeletion(dependencies.database, file, now)) {
      report.filesMarked += file.deletedAt === null ? 1 : 0;
    } else {
      return;
    }
  } catch (error) {
    report.filesFailed += 1;
    dependencies.logger.warn({ fileId: file.id, errorCode: ErrorCode.INTERNAL }, 'Retention cleanup could not mark file');
    return;
  }

  try {
    await dependencies.storage.delete(file.storageKey);
  } catch (error) {
    report.filesFailed += 1;
    dependencies.logger.warn({ fileId: file.id, errorCode: ErrorCode.INTERNAL }, 'Retention cleanup could not delete file content');
    return;
  }

  try {
    await dependencies.database.jobInput.deleteMany({ where: { fileId: file.id } });
    await dependencies.database.storedFile.delete({ where: { id: file.id } });
    report.filesDeleted += 1;
    report.bytesDeleted += toSafeBytes(file.sizeBytes);
  } catch (error) {
    report.filesFailed += 1;
    dependencies.logger.warn({ fileId: file.id, errorCode: ErrorCode.INTERNAL }, 'Retention cleanup could not delete file record');
  }
}

async function cleanupFiles(
  dependencies: CleanupDependencies,
  now: Date,
  failedBefore: Date,
  activeFileIds: Set<string>
): Promise<Pick<CleanupReport, 'filesMarked' | 'filesDeleted' | 'filesFailed' | 'bytesDeleted'>> {
  const report: Pick<CleanupReport, 'filesMarked' | 'filesDeleted' | 'filesFailed' | 'bytesDeleted'> = {
    filesMarked: 0,
    filesDeleted: 0,
    filesFailed: 0,
    bytesDeleted: 0
  };
  const candidates = await findFileCandidates(dependencies.database, now, failedBefore, activeFileIds);
  for (const file of candidates) {
    if (activeFileIds.has(file.id)) continue;
    await deleteFileCandidate(dependencies, file, now, report);
  }
  return report;
}

async function cleanupOrphanWorkDirs(
  dependencies: CleanupDependencies,
  activeJobIds: Set<string>,
  olderThan: Date
): Promise<Pick<CleanupReport, 'workDirsDeleted' | 'workDirsFailed'>> {
  const report: Pick<CleanupReport, 'workDirsDeleted' | 'workDirsFailed'> = {
    workDirsDeleted: 0,
    workDirsFailed: 0
  };
  let entries;
  try {
    entries = await readdir(dependencies.workDir, { withFileTypes: true });
  } catch (error) {
    if (isMissing(error)) return report;
    throw error;
  }

  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || activeJobIds.has(entry.name)) continue;
    const candidatePath = join(dependencies.workDir, entry.name);
    let directoryStat;
    try {
      directoryStat = await lstat(candidatePath);
    } catch (error) {
      if (isMissing(error)) continue;
      report.workDirsFailed += 1;
      dependencies.logger.warn({ errorCode: ErrorCode.INTERNAL }, 'Retention cleanup could not inspect work directory');
      continue;
    }
    if (!directoryStat.isDirectory() || directoryStat.mtime > olderThan) continue;

    try {
      await rm(candidatePath, { recursive: true, force: true });
      report.workDirsDeleted += 1;
    } catch (error) {
      report.workDirsFailed += 1;
      dependencies.logger.warn({ errorCode: ErrorCode.INTERNAL }, 'Retention cleanup could not delete orphan work directory');
    }
  }
  return report;
}

export async function runRetentionCleanup(dependencies: CleanupDependencies): Promise<CleanupReport> {
  const now = dependencies.now?.() ?? new Date();
  const failedBefore = new Date(now.getTime() - dependencies.failedArtifactTtlHours * 60 * 60 * 1000);
  const orphanBefore = failedBefore;
  const activeFileIds = await findActiveFileIds(dependencies.database);
  const activeJobIds = await findActiveJobIds(dependencies.database);
  const fileReport = await cleanupFiles(dependencies, now, failedBefore, activeFileIds);
  const workDirReport = await cleanupOrphanWorkDirs(dependencies, activeJobIds, orphanBefore);
  const report: CleanupReport = {
    filesMarked: fileReport.filesMarked,
    filesDeleted: fileReport.filesDeleted,
    filesFailed: fileReport.filesFailed,
    bytesDeleted: fileReport.bytesDeleted,
    workDirsDeleted: workDirReport.workDirsDeleted,
    workDirsFailed: workDirReport.workDirsFailed
  };

  dependencies.logger.info(report, 'Retention cleanup completed');
  return report;
}
