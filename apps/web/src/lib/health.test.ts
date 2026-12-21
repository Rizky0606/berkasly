import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { assertSufficientStorage, checkDeepHealth, checkDisk } from './health.js';

const database = { query: vi.fn(async () => undefined) };

async function tempDirectory(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'berkasly-health-'));
}

describe('health checks', () => {
  it('reports all dependencies healthy', async () => {
    const root = await tempDirectory();
    try {
      const report = await checkDeepHealth({
        database,
        checkRedis: async () => undefined,
        checkGotenberg: async () => undefined,
        dataDir: root,
        minFreeDiskMb: 1,
        logger: undefined
      });
      expect(report.status).toBe('ok');
      expect(report.checks.database.status).toBe('ok');
      expect(report.checks.redis.status).toBe('ok');
      expect(report.checks.gotenberg.status).toBe('ok');
      expect(report.checks.disk.status).toBe('ok');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('returns a failed dependency check without leaking the error message', async () => {
    const root = await tempDirectory();
    try {
      const report = await checkDeepHealth({
        database: { query: vi.fn(async () => { throw new Error('/private/secret'); }) },
        checkRedis: async () => { throw new Error('redis secret'); },
        checkGotenberg: async () => undefined,
        dataDir: root,
        minFreeDiskMb: 1
      });
      expect(report.status).toBe('error');
      expect(report.checks.database).toMatchObject({ status: 'error', error: 'UNAVAILABLE' });
      expect(report.checks.redis).toMatchObject({ status: 'error', error: 'UNAVAILABLE' });
      expect(JSON.stringify(report)).not.toContain('secret');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('rejects uploads below the configured free-space threshold', async () => {
    const root = await tempDirectory();
    try {
      const disk = await checkDisk(root, Number.MAX_SAFE_INTEGER);
      expect(disk.status).toBe('error');
      try {
        assertSufficientStorage(disk);
        expect.fail('Expected insufficient storage error');
      } catch (error) {
        expect(error).toMatchObject({ code: 'INSUFFICIENT_STORAGE' });
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
