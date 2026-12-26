import { describe, expect, it, vi } from 'vitest';

import { AppError, ErrorCode } from '@berkasly/core';
import { FileRole, JobStatus } from '@berkasly/db';

import { cancelOwnerJob, createOwnerJob, deleteOwnerJob, getOwnerJob, listOwnerJobs, retryOwnerJob } from './service.js';

const OWNER = '11111111-1111-4111-8111-111111111111';
const INPUT_ID = '22222222-2222-4222-8222-222222222222';
const JOB_ID = '33333333-3333-4333-8333-333333333333';
const createdAt = new Date('2026-12-19T00:00:00.000Z');

function file() {
  return {
    id: INPUT_ID,
    userId: OWNER,
    role: FileRole.ORIGINAL,
    jobId: null,
    originalName: 'input.txt',
    storageKey: 'inputs/2026/12/input',
    mime: 'text/plain',
    sizeBytes: 4n,
    sha256: 'abc',
    pageCount: null,
    width: null,
    height: null,
    pinned: false,
    expiresAt: new Date('2027-01-01T00:00:00.000Z'),
    deletedAt: null,
    createdAt
  };
}

function job(status: string = JobStatus.QUEUED) {
  return {
    id: JOB_ID,
    userId: OWNER,
    operation: 'noop.copy',
    queue: 'light',
    status,
    stage: null,
    options: {},
    warnings: null,
    metrics: null,
    errorCode: null,
    errorMessage: null,
    attempts: 0,
    queuedAt: createdAt,
    startedAt: null,
    finishedAt: null,
    createdAt,
    inputs: [{ file: file(), position: 0, jobId: JOB_ID, fileId: INPUT_ID }],
    outputs: []
  };
}

function config(environment = 'test') {
  return {
    NODE_ENV: environment,
    REDIS_URL: 'redis://localhost:6379'
  } as never;
}

function database(operation: string = 'noop.copy', queue: string = 'light') {
  const row = { ...job(), operation, queue };
  return {
    storedFile: { findMany: vi.fn(async (_args?: unknown) => [file()]) },
    job: {
      create: vi.fn(async (args?: unknown) => {
        const id = (args as { data?: { id?: string } } | undefined)?.data?.id ?? JOB_ID;
        return { ...row, id };
      }),
      findFirst: vi.fn(async (_args?: unknown) => row),
      findMany: vi.fn(async (_args?: unknown) => [row]),
      updateMany: vi.fn(async (_args?: unknown) => ({ count: 1 })),
      deleteMany: vi.fn(async (_args?: unknown) => ({ count: 1 }))
    }
  };
}

const queueBroker = () => ({
  enqueue: vi.fn(async () => undefined),
  remove: vi.fn(async () => undefined),
  has: vi.fn(async () => false),
  setSecret: vi.fn(async () => undefined),
  getSecret: vi.fn(async () => null),
  setAvifCapability: vi.fn(async () => undefined),
  getAvifCapability: vi.fn(async () => false),
  deleteSecret: vi.fn(async () => undefined),
  close: vi.fn(async () => undefined)
});

const validInput = {
  operation: 'noop.copy',
  inputFileIds: [INPUT_ID],
  options: {}
};

const docInput = {
  operation: 'doc.to_pdf',
  inputFileIds: [INPUT_ID],
  options: {}
};

const pdfTargetInput = {
  operation: 'compress.target_size',
  inputFileIds: [INPUT_ID],
  options: { targetBytes: 200_000, maxAttempts: 8 }
};

describe('job service', () => {
  it('creates a queued job and enqueues using the database ID', async () => {
    const db = database();
    const queues = queueBroker();
    const created = await createOwnerJob(config(), db as never, OWNER, validInput, queues);

    expect(created.status).toBe(JobStatus.QUEUED);
    expect(db.job.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        queue: 'light',
        inputs: { create: [{ fileId: INPUT_ID, position: 0 }] }
      })
    }));
    const createdJob = db.job.create.mock.calls[0]?.[0] as { data: { id: string } };
    expect(queues.enqueue).toHaveBeenCalledWith('light', expect.objectContaining({
      jobId: createdJob.data.id,
      operation: 'noop.copy',
      userId: OWNER
    }));
  });

  it('localizes historical job errors and ignores arbitrary stored messages', async () => {
    const db = database();
    const record = {
      ...job(JobStatus.FAILED),
      errorCode: 'TIMEOUT',
      errorMessage: 'raw engine stderr /private/path/secret.txt'
    };
    db.job.findFirst.mockResolvedValue(record as never);

    const dto = await getOwnerJob(db as never, OWNER, JOB_ID);
    expect(dto.error).toMatchObject({
      code: ErrorCode.ENGINE_TIMEOUT,
      message: 'Proses melewati batas waktu dan dihentikan.',
      retrySafety: 'safe',
      suggestedAction: expect.any(String),
      retrySafetyMessage: expect.any(String)
    });
    expect(dto.error?.message).not.toContain('secret.txt');
  });

  it('normalizes historical per-file warning codes to localized guidance and sanitizes the filename', async () => {
    const db = database();
    const record = {
      ...job(JobStatus.COMPLETED),
      warnings: [{
        code: 'FILE_FAILED',
        message: 'unsafe/path: CORRUPT_FILE',
        details: { fileId: INPUT_ID, fileName: '../unsafe/path.pdf', errorCode: 'CORRUPT_FILE' }
      }]
    };
    db.job.findFirst.mockResolvedValue(record as never);

    const dto = await getOwnerJob(db as never, OWNER, JOB_ID);
    expect(dto.warnings).toEqual([{
      code: 'FILE_FAILED',
      message: 'File tidak dapat dibaca. Pastikan file tidak rusak.',
      suggestedAction: 'Periksa file atau unggah salinan baru sebelum membuat pekerjaan lain.',
      retrySafety: 'safe',
      retrySafetyMessage: 'Aman untuk data: pekerjaan tidak mengubah file sumber. Kerusakan file yang sama dapat kembali menggagalkan proses; periksa atau unggah ulang file terlebih dahulu.',
      details: { fileId: INPUT_ID, fileName: 'path.pdf', errorCode: 'CORRUPT_FILE' }
    }]);
  });

  it('falls back unknown historical codes and missing messages to safe internal guidance', async () => {
    const db = database();
    const record = {
      ...job(JobStatus.FAILED),
      errorCode: 'FUTURE_PRIVATE_CODE',
      errorMessage: 'untrusted historical message'
    };
    db.job.findFirst.mockResolvedValue(record as never);

    const dto = await getOwnerJob(db as never, OWNER, JOB_ID);
    expect(dto.error).toMatchObject({ code: ErrorCode.INTERNAL, message: 'Terjadi kesalahan internal.' });
    expect(dto.error?.message).not.toContain('untrusted historical message');
  });

  it('rejects noop.copy in production and rejects unowned input files', async () => {
    const db = database();
    await expect(createOwnerJob(config('production'), db as never, OWNER, validInput, queueBroker())).rejects.toMatchObject({
      code: ErrorCode.UNSUPPORTED_OPERATION
    });
    db.storedFile.findMany.mockResolvedValue([]);
    await expect(createOwnerJob(config(), db as never, OWNER, validInput, queueBroker())).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND
    });
  });

  it('stores a PDF password transiently, excluding it from DB options and queue payload', async () => {
    const db = database('pdf.protect', 'light');
    db.storedFile.findMany.mockResolvedValue([{ ...file(), mime: 'application/pdf' }] as never);
    const queues = queueBroker();
    const password = 'private password';

    const created = await createOwnerJob(config(), db as never, OWNER, {
      operation: 'pdf.protect', inputFileIds: [INPUT_ID], secret: password,
      options: { allowPrinting: true, allowModifications: false, allowCopying: true }
    }, queues);

    const createdJob = db.job.create.mock.calls[0]?.[0] as { data: { id: string } };
    expect(queues.setSecret).toHaveBeenCalledWith(createdJob.data.id, password);
    expect(db.job.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ options: { allowPrinting: true, allowModifications: false, allowCopying: true } })
    }));
    expect(JSON.stringify(db.job.create.mock.calls)).not.toContain(password);
    expect(JSON.stringify(queues.enqueue.mock.calls)).not.toContain(password);
    expect(created).not.toHaveProperty('secret');
  });

  it('enqueues doc.to_pdf on the heavy queue', async () => {
    const db = database('doc.to_pdf', 'heavy');
    const queues = queueBroker();
    await createOwnerJob(config(), db as never, OWNER, docInput, queues);

    expect(db.job.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ operation: 'doc.to_pdf', queue: 'heavy' })
    }));
    expect(queues.enqueue).toHaveBeenCalledWith('heavy', expect.objectContaining({ operation: 'doc.to_pdf' }));
  });

  it('enqueues PDF compress.target_size on the heavy queue from the stored MIME', async () => {
    const db = database('compress.target_size', 'heavy');
    db.storedFile.findMany.mockResolvedValue([{ ...file(), mime: 'application/pdf' }] as never);
    const queues = queueBroker();
    await createOwnerJob(config(), db as never, OWNER, pdfTargetInput, queues);

    expect(db.job.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ operation: 'compress.target_size', queue: 'heavy' })
    }));
    expect(queues.enqueue).toHaveBeenCalledWith('heavy', expect.objectContaining({ operation: 'compress.target_size' }));
  });

  it('keeps image compress.target_size on the light queue', async () => {
    const db = database('compress.target_size', 'light');
    db.storedFile.findMany.mockResolvedValue([{ ...file(), mime: 'image/jpeg' }] as never);
    const queues = queueBroker();
    await createOwnerJob(config(), db as never, OWNER, { ...pdfTargetInput, options: { targetBytes: 200_000, maxAttempts: 8 } }, queues);

    expect(db.job.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ operation: 'compress.target_size', queue: 'light' })
    }));
    expect(queues.enqueue).toHaveBeenCalledWith('light', expect.objectContaining({ operation: 'compress.target_size' }));
  });

  it('enqueues PDF split, extract, and rotate on the light queue', async () => {
    const operations = [
      { operation: 'pdf.split', options: { mode: 'each_page' } },
      { operation: 'pdf.extract_pages', options: { ranges: '1-2' } },
      { operation: 'pdf.rotate', options: { angle: 90 } }
    ] as const;
    for (const input of operations) {
      const db = database(input.operation, 'light');
      db.storedFile.findMany.mockResolvedValue([{ ...file(), mime: 'application/pdf' }] as never);
      const queues = queueBroker();
      await createOwnerJob(config(), db as never, OWNER, { ...input, inputFileIds: [INPUT_ID] }, queues);
      expect(db.job.create).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ operation: input.operation, queue: 'light' })
      }));
      expect(queues.enqueue).toHaveBeenCalledWith('light', expect.objectContaining({ operation: input.operation }));
    }
  });

  it('removes a stored password when database creation fails', async () => {
    const db = database('pdf.protect', 'light');
    db.storedFile.findMany.mockResolvedValue([{ ...file(), mime: 'application/pdf' }] as never);
    db.job.create.mockRejectedValue(new Error('database unavailable'));
    const queues = queueBroker();

    await expect(createOwnerJob(config(), db as never, OWNER, {
      operation: 'pdf.protect', inputFileIds: [INPUT_ID], secret: 'private password', options: {}
    }, queues)).rejects.toThrow('database unavailable');
    const createdJob = db.job.create.mock.calls[0]?.[0] as { data: { id: string } };
    expect(queues.setSecret).toHaveBeenCalledWith(createdJob.data.id, 'private password');
    expect(queues.deleteSecret).toHaveBeenCalledWith(createdJob.data.id);
  });

  it('removes a pending password when a protected job is cancelled', async () => {
    const db = database();
    db.job.findFirst.mockResolvedValue({ ...job(JobStatus.QUEUED), operation: 'pdf.protect' } as never);
    const queues = queueBroker();

    await cancelOwnerJob(config(), db as never, OWNER, JOB_ID, queues);

    expect(queues.deleteSecret).toHaveBeenCalledWith(JOB_ID);
  });

  it.each(['pdf.protect', 'pdf.unlock'])('rejects retry for %s without a fresh password', async (operation) => {
    const db = database();
    db.job.findFirst.mockResolvedValue({ ...job(JobStatus.FAILED), operation } as never);

    await expect(retryOwnerJob(config(), db as never, OWNER, JOB_ID, queueBroker())).rejects.toMatchObject({
      code: ErrorCode.CONFLICT
    });
    expect(db.job.create).not.toHaveBeenCalled();
  });

  it('removes transient secrets before deleting a protected job', async () => {
    const db = database();
    db.job.findFirst.mockResolvedValue({ ...job(JobStatus.FAILED), operation: 'pdf.unlock' } as never);
    Object.assign(db.job, { delete: vi.fn(async () => undefined) });
    Object.assign(db.storedFile, { delete: vi.fn(async () => undefined) });
    const queues = queueBroker();

    await deleteOwnerJob(db as never, { delete: vi.fn(async () => undefined) }, OWNER, JOB_ID, queues);

    expect(queues.deleteSecret).toHaveBeenCalledWith(JOB_ID);
  });

  it('removes the transient password if queue submission fails', async () => {
    const db = database('pdf.unlock', 'light');
    db.storedFile.findMany.mockResolvedValue([{ ...file(), mime: 'application/pdf' }] as never);
    const queues = queueBroker();
    queues.enqueue.mockRejectedValue(new AppError(ErrorCode.ENGINE_UNAVAILABLE, 'queue unavailable'));

    await expect(createOwnerJob(config(), db as never, OWNER, {
      operation: 'pdf.unlock', inputFileIds: [INPUT_ID], secret: 'private password', options: {}
    }, queues)).rejects.toMatchObject({ code: ErrorCode.ENGINE_UNAVAILABLE });
    const createdJob = db.job.create.mock.calls[0]?.[0] as { data: { id: string } };
    expect(queues.deleteSecret).toHaveBeenCalledWith(createdJob.data.id);
  });

  it('deletes a queued database row if Redis enqueue fails', async () => {
    const db = database();
    const queues = queueBroker();
    queues.enqueue.mockRejectedValue(new AppError(ErrorCode.ENGINE_UNAVAILABLE, 'queue unavailable'));

    await expect(createOwnerJob(config(), db as never, OWNER, validInput, queues)).rejects.toMatchObject({
      code: ErrorCode.ENGINE_UNAVAILABLE
    });
    expect(db.job.deleteMany).toHaveBeenCalledWith({
      where: { id: expect.any(String), status: JobStatus.QUEUED }
    });
  });

  it('hides jobs outside the owner and rejects cancel on a completed job', async () => {
    const db = database();
    db.job.findFirst.mockResolvedValue(null as never);
    await expect(getOwnerJob(db as never, 'different-owner', JOB_ID)).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });

    db.job.findFirst.mockResolvedValue(job(JobStatus.COMPLETED));
    await expect(cancelOwnerJob(config(), db as never, OWNER, JOB_ID, queueBroker())).rejects.toMatchObject({ code: ErrorCode.CONFLICT });
  });

  it('uses cursor pagination and cancels queued jobs with queue removal', async () => {
    const db = database();
    const list = await listOwnerJobs(db as never, OWNER, new URLSearchParams('limit=1'));
    expect(db.job.findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 2 }));
    expect(list.jobs).toHaveLength(1);

    db.job.findFirst.mockResolvedValue(job(JobStatus.QUEUED));
    const queues = queueBroker();
    await cancelOwnerJob(config(), db as never, OWNER, JOB_ID, queues);
    expect(queues.remove).toHaveBeenCalledWith('light', JOB_ID);
    expect(db.job.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: JOB_ID, status: JobStatus.QUEUED },
      data: expect.objectContaining({ status: JobStatus.CANCELLED, errorCode: ErrorCode.CANCELLED })
    }));
  });

  it('accepts watermark as a job-history operation filter', async () => {
    const db = database('pdf.watermark', 'light');
    await listOwnerJobs(db as never, OWNER, new URLSearchParams('operation=pdf.watermark'));
    expect(db.job.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ operation: 'pdf.watermark' })
    }));
  });

  it('creates a new queued job when retrying a failed owned job', async () => {
    const db = database();
    db.job.findFirst.mockResolvedValue(job(JobStatus.FAILED));
    const queues = queueBroker();

    const retried = await retryOwnerJob(config(), db as never, OWNER, JOB_ID, queues);

    expect(retried.status).toBe(JobStatus.QUEUED);
    expect(db.job.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ operation: 'noop.copy', options: {}, inputs: { create: [{ fileId: INPUT_ID, position: 0 }] } })
    }));
    expect(queues.enqueue).toHaveBeenCalledWith('light', expect.objectContaining({ operation: 'noop.copy' }));
  });
});
