import { mkdir, mkdtemp, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import type * as FsPromises from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const storageMock = vi.hoisted(() => ({ copyFile: undefined as (() => Promise<void>) | undefined }));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>();
  return {
    ...actual,
    copyFile: (...args: Parameters<typeof actual.copyFile>) => storageMock.copyFile === undefined
      ? actual.copyFile(...args)
      : storageMock.copyFile()
  };
});

import { ErrorCode } from '../errors.js';
import { LocalStorageDriver } from './local.js';

async function readStream(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

describe('LocalStorageDriver', () => {
  let root: string;
  let driver: LocalStorageDriver;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'berkasly-storage-'));
    driver = new LocalStorageDriver(root);
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('stores a stream, returns its size and SHA-256, and reads ranges', async () => {
    const result = await driver.put('uploads/2026/12/example.bin', Readable.from([Buffer.from('abcdef')]), { maxBytes: 10 });

    expect(result).toEqual({
      sizeBytes: 6,
      sha256: 'bef57ec7f53a6d40beb640a780a639c83bc29ac8a9816f1fc6c5c6dcd93c4721'
    });
    expect(await driver.exists('uploads/2026/12/example.bin')).toBe(true);
    await expect(readStream(await driver.getStream('uploads/2026/12/example.bin', { start: 1, end: 3 }))).resolves.toEqual(Buffer.from('bcd'));
    await expect(readStream(await driver.getStream('uploads/2026/12/example.bin'))).resolves.toEqual(Buffer.from('abcdef'));
  });

  it('rejects oversized streams and removes the partial file', async () => {
    const source = Readable.from([Buffer.from('abc'), Buffer.from('def')]);
    await expect(driver.put('uploads/too-large.bin', source, { maxBytes: 5 }))
      .rejects.toMatchObject({ code: ErrorCode.FILE_TOO_LARGE });

    expect(source.destroyed).toBe(true);
    expect(await driver.exists('uploads/too-large.bin')).toBe(false);
  });

  it('rejects traversal, absolute, and duplicate keys', async () => {
    for (const key of ['../outside', '/outside', 'C:/outside', 'nested\\outside', 'nested//outside']) {
      await expect(driver.put(key, Readable.from(['data']))).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
    }

    await driver.put('outputs/result.bin', Readable.from(['data']));
    await expect(driver.put('outputs/result.bin', Readable.from(['again'])))
      .rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
  });

  it('rejects a symlink that points outside the storage root', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'berkasly-storage-outside-'));
    const linkPath = join(root, 'escape');
    try {
      await symlink(outside, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
      await expect(driver.put('escape/file.bin', Readable.from(['blocked'])))
        .rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
      await expect(driver.getStream('escape/file.bin')).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
      expect(await readFile(join(outside, 'file.bin')).catch(() => null)).toBeNull();
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('copies from and to local files, then deletes storage data', async () => {
    const sourcePath = join(root, 'source.txt');
    const destinationPath = join(root, 'work', 'copy.txt');
    await writeFile(sourcePath, 'local content');

    const result = await driver.putFromLocal('inputs/source.txt', sourcePath);
    expect(result.sizeBytes).toBe(13);
    await driver.copyToLocal('inputs/source.txt', destinationPath);
    await expect(readFile(destinationPath, 'utf8')).resolves.toBe('local content');

    await driver.delete('inputs/source.txt');
    expect(await driver.exists('inputs/source.txt')).toBe(false);
  });

  it('rejects symlink source paths in putFromLocal', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'berkasly-storage-source-'));
    const sourcePath = join(root, 'source-link');
    try {
      await writeFile(join(outside, 'secret.txt'), 'secret');
      await symlink(outside, sourcePath, process.platform === 'win32' ? 'junction' : 'dir');
      await expect(driver.putFromLocal('inputs/secret.txt', sourcePath))
        .rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('classifies source disappearance during copy as STORAGE_MISSING', async () => {
    await driver.put('race.bin', Readable.from(['bytes']));
    const storagePath = join(root, 'race.bin');
    storageMock.copyFile = async () => {
      await unlink(storagePath);
      throw Object.assign(new Error('source disappeared'), { code: 'ENOENT' });
    };
    try {
      await expect(driver.copyToLocal('race.bin', join(root, 'work', 'race.bin')))
        .rejects.toMatchObject({ code: ErrorCode.STORAGE_MISSING });
    } finally {
      storageMock.copyFile = undefined;
    }
  });

  it('maps missing and non-regular stored objects to STORAGE_MISSING and preserves destination failures', async () => {
    await expect(driver.getStream('missing.bin')).rejects.toMatchObject({ code: ErrorCode.STORAGE_MISSING });
    await expect(driver.copyToLocal('missing.bin', join(root, 'work', 'copy.bin'))).rejects.toMatchObject({ code: ErrorCode.STORAGE_MISSING });
    await mkdir(join(root, 'directory.bin'));
    await expect(driver.getStream('directory.bin')).rejects.toMatchObject({ code: ErrorCode.STORAGE_MISSING });
    await expect(driver.copyToLocal('directory.bin', join(root, 'work', 'directory.bin'))).rejects.toMatchObject({ code: ErrorCode.STORAGE_MISSING });
    await driver.put('destination-error.bin', Readable.from(['bytes']));
    await expect(driver.copyToLocal('destination-error.bin', '')).rejects.toMatchObject({ code: ErrorCode.INTERNAL });
    await driver.put('file.bin', Readable.from(['12345']));
    await expect(readStream(await driver.getStream('file.bin', { start: 3, end: 99 }))).resolves.toEqual(Buffer.from('45'));
    await expect(driver.getStream('file.bin', { start: 5, end: 5 })).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
    await expect(driver.getStream('file.bin', { start: 4, end: 3 })).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
  });
});
