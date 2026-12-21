import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { FileRole, type PrismaClient } from '@berkasly/db';
import { ErrorCode, LocalStorageDriver } from '@berkasly/core';

import { deleteFile, getOwnedFileForStream, pinFile, toFileDto } from './service.js';

const sampleFile = {
  id: 'file-id',
  role: FileRole.ORIGINAL,
  originalName: 'é.pdf',
  mime: 'application/pdf',
  sizeBytes: 12n,
  pageCount: null,
  width: null,
  height: null,
  sourceFileId: null,
  pinned: false,
  expiresAt: new Date('2026-12-20T00:00:00.000Z'),
  createdAt: new Date('2026-12-19T00:00:00.000Z')
};

describe('file service', () => {
  it('looks up only active files owned by the requesting user', async () => {
    const findFirst = vi.fn().mockResolvedValue({
      id: '33333333-3333-4333-8333-333333333333',
      originalName: 'hasil.pdf',
      storageKey: 'outputs/hasil.pdf',
      mime: 'application/pdf',
      sizeBytes: 6n
    });
    const database = { storedFile: { findFirst } } as unknown as Pick<PrismaClient, 'storedFile'>;

    await expect(getOwnedFileForStream(database, 'owner-id', '33333333-3333-4333-8333-333333333333')).resolves.toEqual({
      id: '33333333-3333-4333-8333-333333333333',
      originalName: 'hasil.pdf',
      storageKey: 'outputs/hasil.pdf',
      mime: 'application/pdf',
      sizeBytes: 6
    });
    expect(findFirst).toHaveBeenCalledWith({
      where: {
        id: '33333333-3333-4333-8333-333333333333',
        userId: 'owner-id',
        deletedAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: expect.any(Date) } }]
      }
    });
  });

  it.each(['foreign', 'expired', 'deleted'])('maps %s files to NOT_FOUND', async () => {
    const findFirst = vi.fn().mockResolvedValue(null);
    const database = { storedFile: { findFirst } } as unknown as Pick<PrismaClient, 'storedFile'>;

    await expect(getOwnedFileForStream(database, 'owner-id', '33333333-3333-4333-8333-333333333333'))
      .rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
  });

  it('rejects an invalid file ID before querying', async () => {
    const findFirst = vi.fn();
    const database = { storedFile: { findFirst } } as unknown as Pick<PrismaClient, 'storedFile'>;

    await expect(getOwnedFileForStream(database, 'owner-id', 'not-an-id'))
      .rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
    expect(findFirst).not.toHaveBeenCalled();
  });
  it('maps StoredFile BigInt and dates to FileDto', () => {
    expect(toFileDto(sampleFile)).toEqual({
      id: 'file-id', role: 'ORIGINAL', name: 'é.pdf', mime: 'application/pdf', sizeBytes: 12,
      pinned: false, expiresAt: '2026-12-20T00:00:00.000Z', createdAt: '2026-12-19T00:00:00.000Z'
    });
  });

  it('requires ownership before deleting physical and database records', async () => {
    const root = await mkdtemp(join(tmpdir(), 'berkasly-delete-'));
    const storage = new LocalStorageDriver(root);
    const findFirst = vi.fn().mockResolvedValue(null);
    const database = { storedFile: { findFirst } } as unknown as Pick<PrismaClient, 'storedFile'>;

    const fileId = '33333333-3333-4333-8333-333333333333';
    await expect(deleteFile(database, storage, 'other-owner', fileId)).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    expect(findFirst).toHaveBeenCalledWith({ where: { id: fileId, userId: 'other-owner' } });
  });

  it('clears expiry when pinning and restores the original TTL when unpinning', async () => {
    const fileId = '33333333-3333-4333-8333-333333333333';
    const stored = { ...sampleFile, id: fileId };
    const findFirst = vi.fn().mockResolvedValue(stored);
    const update = vi.fn(async ({ data }: { data: { pinned: boolean; expiresAt: Date | null } }) => ({ ...stored, ...data }));
    const database = { storedFile: { findFirst, update } } as unknown as Pick<PrismaClient, 'storedFile'>;
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-20T00:00:00.000Z'));
    try {
      await expect(pinFile(database, 'owner-id', fileId, true, { UPLOAD_TTL_HOURS: 24, OUTPUT_TTL_HOURS: 48 })).resolves.toMatchObject({ pinned: true, expiresAt: null });
      await expect(pinFile(database, 'owner-id', fileId, false, { UPLOAD_TTL_HOURS: 24, OUTPUT_TTL_HOURS: 48 })).resolves.toMatchObject({ pinned: false, expiresAt: '2026-12-21T00:00:00.000Z' });
      expect(update).toHaveBeenNthCalledWith(1, { where: { id: fileId }, data: { pinned: true, expiresAt: null } });
      expect(update).toHaveBeenNthCalledWith(2, { where: { id: fileId }, data: { pinned: false, expiresAt: new Date('2026-12-21T00:00:00.000Z') } });
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses deleting a file referenced by an active job', async () => {
    const fileId = '33333333-3333-4333-8333-333333333333';
    const stored = { ...sampleFile, id: fileId };
    const findFirst = vi.fn().mockResolvedValueOnce(stored).mockResolvedValueOnce({ id: fileId });
    const remove = vi.fn(async () => undefined);
    const database = { storedFile: { findFirst, delete: vi.fn() } } as unknown as Pick<PrismaClient, 'storedFile'>;

    await expect(deleteFile(database, { delete: remove } as unknown as LocalStorageDriver, 'owner-id', fileId)).rejects.toMatchObject({ code: ErrorCode.CONFLICT });
    expect(remove).not.toHaveBeenCalled();
  });
});
