import { mkdir, mkdtemp, rm, stat, utimes } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createLogger, LocalStorageDriver } from '@berkasly/core';
import { describe, expect, it } from 'vitest';

import { runRetentionCleanup, type CleanupDependencies } from './cleanup.js';

interface FileState {
  id: string;
  storageKey: string;
  sizeBytes: bigint;
  pinned: boolean;
  expiresAt: Date | null;
  deletedAt: Date | null;
  producedByStatus?: 'QUEUED' | 'RUNNING' | 'FAILED' | 'CANCELLED';
  producedByFinishedAt?: Date;
}

interface CleanupState {
  files: FileState[];
  activeJobIds: string[];
  activeFileIds: string[];
}

function makeDatabase(state: CleanupState): CleanupDependencies['database'] {
  return {
    job: {
      findMany: async () => state.activeJobIds.map((id) => ({ id }))
    },
    jobInput: {
      findMany: async () => state.activeFileIds.map((fileId) => ({ fileId })),
      deleteMany: async (args: unknown) => {
        const fileId = (args as { where: { fileId: string } }).where.fileId;
        state.activeFileIds = state.activeFileIds.filter((id) => id !== fileId);
        return { count: 1 };
      }
    },
    storedFile: {
      findMany: async () => state.files.filter((file) => {
        if (file.deletedAt !== null) return true;
        if (file.pinned || file.producedByStatus === 'QUEUED' || file.producedByStatus === 'RUNNING') return false;
        if (file.expiresAt !== null && file.expiresAt <= NOW) return true;
        return (file.producedByStatus === 'FAILED' || file.producedByStatus === 'CANCELLED')
          && file.producedByFinishedAt !== undefined
          && file.producedByFinishedAt <= FAILED_BEFORE;
      }),
      updateMany: async (args: unknown) => {
        const query = args as { where: { id: string; deletedAt?: null }; data: { deletedAt: Date } };
        const file = state.files.find((candidate) => candidate.id === query.where.id);
        if (file === undefined || file.pinned || file.producedByStatus === 'QUEUED' || file.producedByStatus === 'RUNNING') return { count: 0 };
        if (query.where.deletedAt === null && file.deletedAt !== null) return { count: 0 };
        file.deletedAt = query.data.deletedAt;
        return { count: 1 };
      },
      delete: async (args: unknown) => {
        const id = (args as { where: { id: string } }).where.id;
        state.files = state.files.filter((file) => file.id !== id);
        return {};
      }
    }
  } as CleanupDependencies['database'];
}

const NOW = new Date('2026-12-19T12:00:00.000Z');
const FAILED_BEFORE = new Date('2026-12-19T11:00:00.000Z');

async function makeFixture(): Promise<{
  root: string;
  storage: LocalStorageDriver;
  state: CleanupState;
  dependencies: CleanupDependencies;
}> {
  const root = await mkdtemp(join(tmpdir(), 'berkasly-cleanup-'));
  const storage = new LocalStorageDriver(join(root, 'storage'));
  const state: CleanupState = { files: [], activeJobIds: [], activeFileIds: [] };
  const dependencies: CleanupDependencies = {
    database: makeDatabase(state),
    storage,
    workDir: join(root, 'work'),
    failedArtifactTtlHours: 1,
    logger: createLogger({ LOG_LEVEL: 'silent' }),
    now: () => NOW
  };
  return { root, storage, state, dependencies };
}

async function addFile(fixture: Awaited<ReturnType<typeof makeFixture>>, file: FileState): Promise<void> {
  await fixture.storage.put(file.storageKey, Readable.from([Buffer.from(file.id)]));
  fixture.state.files.push(file);
}

async function isPresent(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

describe('runRetentionCleanup', () => {
  it('deletes expired and failed artifacts, preserving pinned and active inputs', async () => {
    const fixture = await makeFixture();
    try {
      await addFile(fixture, {
        id: 'expired', storageKey: 'inputs/expired', sizeBytes: 7n, pinned: false,
        expiresAt: new Date('2026-12-19T11:59:00.000Z'), deletedAt: null
      });
      await addFile(fixture, {
        id: 'pinned', storageKey: 'inputs/pinned', sizeBytes: 6n, pinned: true,
        expiresAt: new Date('2026-12-19T11:59:00.000Z'), deletedAt: null
      });
      await addFile(fixture, {
        id: 'active', storageKey: 'inputs/active', sizeBytes: 6n, pinned: false,
        expiresAt: new Date('2026-12-19T11:59:00.000Z'), deletedAt: null
      });
      await addFile(fixture, {
        id: 'failed', storageKey: 'outputs/failed', sizeBytes: 6n, pinned: false,
        expiresAt: null, deletedAt: null, producedByStatus: 'FAILED', producedByFinishedAt: FAILED_BEFORE
      });
      fixture.state.activeFileIds.push('active');

      const report = await runRetentionCleanup(fixture.dependencies);

      expect(report.filesDeleted).toBe(2);
      expect(report.bytesDeleted).toBe(13);
      expect(fixture.state.files.map((file) => file.id)).toEqual(['pinned', 'active']);
      expect(await fixture.storage.exists('inputs/expired')).toBe(false);
      expect(await fixture.storage.exists('outputs/failed')).toBe(false);
      expect(await fixture.storage.exists('inputs/pinned')).toBe(true);
      expect(await fixture.storage.exists('inputs/active')).toBe(true);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('keeps deletedAt rows for retry when physical deletion fails', async () => {
    const fixture = await makeFixture();
    const originalDelete = fixture.storage.delete.bind(fixture.storage);
    let fail = true;
    fixture.storage.delete = async (key: string): Promise<void> => {
      if (fail && key === 'outputs/retry') throw new Error('disk failure');
      await originalDelete(key);
    };
    try {
      await addFile(fixture, {
        id: 'retry', storageKey: 'outputs/retry', sizeBytes: 5n, pinned: false,
        expiresAt: new Date('2026-12-19T11:00:00.000Z'), deletedAt: null
      });

      const first = await runRetentionCleanup(fixture.dependencies);
      expect(first.filesFailed).toBe(1);
      expect(fixture.state.files[0]?.deletedAt).toEqual(NOW);
      expect(await fixture.storage.exists('outputs/retry')).toBe(true);

      fail = false;
      const second = await runRetentionCleanup(fixture.dependencies);
      expect(second.filesDeleted).toBe(1);
      expect(fixture.state.files).toHaveLength(0);
      expect(await fixture.storage.exists('outputs/retry')).toBe(false);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('removes orphan work directories older than the retention window only', async () => {
    const fixture = await makeFixture();
    const oldPath = join(fixture.dependencies.workDir, 'orphan-old');
    const freshPath = join(fixture.dependencies.workDir, 'orphan-fresh');
    const activePath = join(fixture.dependencies.workDir, 'active-job');
    try {
      await Promise.all([
        mkdir(oldPath, { recursive: true }), mkdir(freshPath, { recursive: true }), mkdir(activePath, { recursive: true })
      ]);
      const oldDate = new Date('2026-12-19T10:00:00.000Z');
      await utimes(oldPath, oldDate, oldDate);
      fixture.state.activeJobIds.push('active-job');

      const report = await runRetentionCleanup(fixture.dependencies);

      expect(report.workDirsDeleted).toBe(1);
      expect(await isPresent(oldPath)).toBe(false);
      expect(await isPresent(freshPath)).toBe(true);
      expect(await isPresent(activePath)).toBe(true);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });
});
