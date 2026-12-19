import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createDbClient, FileRole, JobStatus, seedOwner } from '../../packages/db/src/index.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
const database = databaseUrl ? createDbClient(databaseUrl) : null;

describe.skipIf(database === null)('database integration (set TEST_DATABASE_URL to berkasly_test)', () => {
  if (!database) {
    return;
  }

  const ownerEmail = `db-integration-${randomUUID()}@example.com`;
  const fileId = randomUUID();
  const jobId = randomUUID();

  beforeAll(async () => {
    await database.$connect();
  });

  afterAll(async () => {
    try {
      await database.user.deleteMany({ where: { email: ownerEmail } });
    } finally {
      await database.$disconnect();
    }
  });

  it('seeds the owner idempotently and creates/reads Job and StoredFile', async () => {
    await seedOwner(database, { email: ownerEmail, passwordHash: 'first-test-hash' });
    const firstOwner = await database.user.findUniqueOrThrow({ where: { email: ownerEmail } });

    await seedOwner(database, { email: ownerEmail, passwordHash: 'updated-test-hash' });
    const owner = await database.user.findUniqueOrThrow({ where: { email: ownerEmail } });

    expect(owner.id).toBe(firstOwner.id);
    expect(owner.passwordHash).toBe('updated-test-hash');

    const job = await database.job.create({
      data: {
        id: jobId,
        userId: owner.id,
        operation: 'pdf.compress',
        queue: 'light',
        options: { level: 'recommended' }
      }
    });

    const storedFile = await database.storedFile.create({
      data: {
        id: fileId,
        userId: owner.id,
        role: FileRole.ORIGINAL,
        originalName: 'integration.pdf',
        storageKey: `integration/${fileId}`,
        mime: 'application/pdf',
        sizeBytes: 256n,
        sha256: 'integration-test-sha256'
      }
    });

    const [readJob, readFile] = await Promise.all([
      database.job.findUnique({ where: { id: job.id } }),
      database.storedFile.findUnique({ where: { id: storedFile.id } })
    ]);

    expect(readJob).toMatchObject({ id: jobId, userId: owner.id, status: JobStatus.QUEUED });
    expect(readFile).toMatchObject({
      id: fileId,
      userId: owner.id,
      role: FileRole.ORIGINAL,
      sizeBytes: 256n
    });
  }, 30_000);
});
