import {
  createJobQueues,
  createLogger,
  JOB_OPERATIONS,
  AppError,
  ErrorCode,
  errorGuidance,
  normalizeErrorCode,
  ERROR_MESSAGES,
  type RetrySafety,
  assertJobTransition,
  isQueueName,
  jobCreateInputSchema,
  resourceClassForOperation,
  type BerkaslyConfig,
  type JobQueueBroker,
  type QueueJobData,
  type QueueName
} from '@berkasly/core';
import { FileRole, JobStatus, type PrismaClient } from '@berkasly/db';
import type { Prisma } from '@berkasly/db';
import { randomUUID } from 'node:crypto';
import { toFileDto, type FileDto } from '../files/service.js';

const UUID_SCHEMA = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const JOB_SELECT = {
  id: true, userId: true, operation: true, queue: true, status: true, stage: true, options: true,
  warnings: true, metrics: true, errorCode: true, errorMessage: true, attempts: true,
  queuedAt: true, startedAt: true, finishedAt: true, createdAt: true,
  inputs: { include: { file: true }, orderBy: { position: 'asc' as const } }, outputs: true
} as const;

type JobRecord = Prisma.JobGetPayload<{ select: typeof JOB_SELECT }>;
let queues: ReturnType<typeof createJobQueues> | undefined;

export interface JobDto {
  id: string;
  operation: string;
  status: string;
  stage: string | null;
  options: unknown;
  inputs: FileDto[];
  outputs: FileDto[];
  previews: FileDto[];
  warnings: Array<{
    code: string;
    message: string;
    details?: unknown;
    suggestedAction?: string;
    retrySafety?: RetrySafety;
    retrySafetyMessage?: string;
  }>;
  metrics?: Record<string, number | string>;
  error?: { code: string; message: string; suggestedAction: string; retrySafety: RetrySafety; retrySafetyMessage: string };
  queuedAt: string;
  startedAt?: string;
  finishedAt?: string;
}

export function jobQueueBroker(config: Pick<BerkaslyConfig, 'REDIS_URL'>): ReturnType<typeof createJobQueues> {
  queues ??= createJobQueues(config.REDIS_URL);
  return queues;
}

function broker(config: Pick<BerkaslyConfig, 'REDIS_URL'>): JobQueueBroker {
  return jobQueueBroker(config);
}
function safeWarningFilename(value: unknown): string {
  if (typeof value !== 'string') return 'input';
  const safeValue = Array.from(value).filter((character) => {
    const codePoint = character.codePointAt(0)!;
    return codePoint > 0x1f && codePoint !== 0x7f;
  }).join('');
  const candidate = safeValue.split(/[\\/]/u).at(-1)?.trim() ?? '';
  return candidate.length === 0 || candidate === '.' || candidate === '..' ? 'input' : Array.from(candidate).slice(0, 255).join('');
}

export function toJobDto(job: JobRecord): JobDto {
  const files = job.outputs.map(toFileDto);
  const warnings = Array.isArray(job.warnings) ? job.warnings.flatMap((value) => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return [];
    const warning = value as Record<string, unknown>;
    if (typeof warning.code !== 'string' || typeof warning.message !== 'string') return [];
    const details = warning.details;
    if (warning.code === 'FILE_FAILED') {
      const fileDetails = typeof details === 'object' && details !== null && !Array.isArray(details)
        ? details as Record<string, unknown>
        : {};
      const guidance = errorGuidance(normalizeErrorCode(typeof fileDetails.errorCode === 'string' ? fileDetails.errorCode : ''));
      return [{
        code: warning.code,
        message: guidance.message,
        suggestedAction: guidance.suggestedAction,
        retrySafety: guidance.retrySafety,
        retrySafetyMessage: guidance.retrySafetyMessage,
        details: {
          ...(typeof fileDetails.fileId === 'string' ? { fileId: fileDetails.fileId } : {}),
          fileName: safeWarningFilename(fileDetails.fileName),
          errorCode: normalizeErrorCode(typeof fileDetails.errorCode === 'string' ? fileDetails.errorCode : '')
        }
      }];
    }
    return [{ code: warning.code, message: warning.message, ...(details === undefined ? {} : { details }) }];
  }) : [];
  const metrics: Record<string, number | string> = {};
  if (typeof job.metrics === 'object' && job.metrics !== null && !Array.isArray(job.metrics)) {
    for (const [key, value] of Object.entries(job.metrics)) {
      if (typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))) metrics[key] = value;
    }
  }
  const dto: JobDto = {
    id: job.id, operation: job.operation, status: job.status, stage: job.stage, options: job.options,
    inputs: job.inputs.map(({ file }) => toFileDto(file)),
    outputs: files.filter((file) => file.role === 'OUTPUT'),
    previews: files.filter((file) => file.role === 'PREVIEW'),
    warnings, queuedAt: job.queuedAt.toISOString(),
    ...(job.startedAt === null ? {} : { startedAt: job.startedAt.toISOString() }),
    ...(job.finishedAt === null ? {} : { finishedAt: job.finishedAt.toISOString() })
  };
  if (Object.keys(metrics).length > 0) dto.metrics = metrics;
  if (job.errorCode !== null) {
    const code = normalizeErrorCode(job.errorCode);
    const guidance = errorGuidance(code);
    dto.error = { code, ...guidance };
  }
  return dto;
}

export async function createOwnerJob(
  config: BerkaslyConfig,
  database: Pick<PrismaClient, 'job' | 'storedFile'>,
  userId: string,
  value: unknown,
  queueBroker: JobQueueBroker = broker(config)
): Promise<JobDto> {
  const result = jobCreateInputSchema.safeParse(value);
  if (!result.success) throw new AppError(ErrorCode.VALIDATION_FAILED, 'Data job tidak valid.');
  const input = result.data;
  if (input.operation === 'noop.copy' && config.NODE_ENV === 'production') {
    throw new AppError(ErrorCode.UNSUPPORTED_OPERATION, 'Operasi ini tidak tersedia.');
  }
  const fileIds = [...new Set(input.inputFileIds)];
  if (fileIds.length > config.MAX_BATCH_FILES) {
    throw new AppError(ErrorCode.TOO_MANY_FILES, 'Jumlah file input melebihi batas.');
  }
  if (fileIds.length !== input.inputFileIds.length) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, 'Daftar file input tidak boleh berisi duplikat.');
  }
  const files = await database.storedFile.findMany({
    where: {
      id: { in: fileIds }, userId, role: FileRole.ORIGINAL, deletedAt: null,
      OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }]
    }
  });
  if (files.length !== fileIds.length) throw new AppError(ErrorCode.NOT_FOUND, 'Satu atau lebih file input tidak ditemukan atau tidak tersedia.');

  const id = randomUUID();
  const queue: QueueName = resourceClassForOperation(input.operation, files.map((file) => file.mime));
  const secret = 'secret' in input ? input.secret : undefined;
  if (secret !== undefined) await queueBroker.setSecret(id, secret);

  let job: JobRecord;
  try {
    job = await database.job.create({
      data: {
        id, userId, operation: input.operation, queue, status: JobStatus.QUEUED,
        options: input.options,
        inputs: { create: fileIds.map((fileId, position) => ({ fileId, position })) }
      },
      select: JOB_SELECT
    });
  } catch (error) {
    if (secret !== undefined) await queueBroker.deleteSecret(id).catch(() => undefined);
    throw error;
  }
  const queueJob: QueueJobData = { jobId: job.id, operation: job.operation, userId: job.userId };
  try {
    await queueBroker.enqueue(queue, queueJob);
  } catch (error) {
    await Promise.allSettled([
      database.job.deleteMany({ where: { id, status: JobStatus.QUEUED } }),
      ...(secret === undefined ? [] : [queueBroker.deleteSecret(id)])
    ]);
    throw error;
  }
  return toJobDto(job);
}

function validateJobId(jobId: string): void {
  if (!UUID_SCHEMA.test(jobId)) throw new AppError(ErrorCode.VALIDATION_FAILED, 'ID job tidak valid.');
}

async function findOwnedJob(database: Pick<PrismaClient, 'job'>, userId: string, jobId: string): Promise<JobRecord> {
  validateJobId(jobId);
  const job = await database.job.findFirst({ where: { id: jobId, userId }, select: JOB_SELECT });
  if (job === null) throw new AppError(ErrorCode.NOT_FOUND, 'Job tidak ditemukan.');
  return job;
}

export async function getOwnerJob(database: Pick<PrismaClient, 'job'>, userId: string, jobId: string): Promise<JobDto> {
  return toJobDto(await findOwnedJob(database, userId, jobId));
}

export async function listOwnerJobs(
  database: Pick<PrismaClient, 'job'>,
  userId: string,
  params: URLSearchParams
): Promise<{ jobs: JobDto[]; nextCursor: string | null }> {
  const rawStatus = params.get('status') ?? undefined;
  const rawOperation = params.get('operation') ?? undefined;
  const rawLimit = params.get('limit') ?? '20';
  const cursor = params.get('cursor') ?? undefined;
  const limit = Number(rawLimit);
  const statuses = Object.values(JobStatus) as string[];
  const operations: readonly string[] = JOB_OPERATIONS;
  if ((rawStatus !== undefined && !statuses.includes(rawStatus)) || (rawOperation !== undefined && !operations.includes(rawOperation)) || !/^\d+$/u.test(rawLimit) || !Number.isInteger(limit) || limit < 1 || limit > 100 || (cursor !== undefined && !UUID_SCHEMA.test(cursor))) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, 'Parameter daftar job tidak valid.');
  }
  const rows = await database.job.findMany({
    where: {
      userId,
      ...(rawStatus === undefined ? {} : { status: rawStatus as (typeof JobStatus)[keyof typeof JobStatus] }),
      ...(rawOperation === undefined ? {} : { operation: rawOperation })
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    ...(cursor === undefined ? {} : { cursor: { id: cursor }, skip: 1 }),
    take: limit + 1, select: JOB_SELECT
  });
  const hasMore = rows.length > limit;
  const jobs = hasMore ? rows.slice(0, limit) : rows;
  return { jobs: jobs.map(toJobDto), nextCursor: hasMore ? (jobs.at(-1)?.id ?? null) : null };
}

export async function deleteOwnerJob(
  database: Pick<PrismaClient, 'job' | 'storedFile'>,
  storage: { delete(key: string): Promise<void> },
  userId: string,
  jobId: string,
  queueBroker: JobQueueBroker
): Promise<void> {
  const job = await findOwnedJob(database, userId, jobId);
  if (job.status === JobStatus.QUEUED || job.status === JobStatus.RUNNING) {
    throw new AppError(ErrorCode.CONFLICT, 'Job yang sedang berjalan tidak dapat dihapus.');
  }
  await queueBroker.deleteSecret(job.id);
  for (const file of job.outputs) {
    await storage.delete(file.storageKey);
    await database.storedFile.delete({ where: { id: file.id } });
  }
  await database.job.delete({ where: { id: job.id } });
}

export async function deleteOwnerJobs(
  database: Pick<PrismaClient, 'job' | 'storedFile'>,
  storage: { delete(key: string): Promise<void> },
  userId: string,
  jobIds: string[],
  queueBroker: JobQueueBroker
): Promise<void> {
  const uniqueIds = [...new Set(jobIds)];
  if (uniqueIds.length === 0 || uniqueIds.length > 100 || uniqueIds.some((id) => !UUID_SCHEMA.test(id))) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, 'Daftar job tidak valid.');
  }
  const jobs = await database.job.findMany({ where: { id: { in: uniqueIds }, userId }, select: JOB_SELECT });
  if (jobs.length !== uniqueIds.length) throw new AppError(ErrorCode.NOT_FOUND, 'Satu atau lebih job tidak ditemukan.');
  if (jobs.some((job) => job.status === JobStatus.QUEUED || job.status === JobStatus.RUNNING)) {
    throw new AppError(ErrorCode.CONFLICT, 'Job yang sedang berjalan tidak dapat dihapus.');
  }
  for (const job of jobs) await deleteOwnerJob(database, storage, userId, job.id, queueBroker);
}

export async function retryOwnerJob(
  config: BerkaslyConfig,
  database: Pick<PrismaClient, 'job' | 'storedFile'>,
  userId: string,
  jobId: string,
  queueBroker: JobQueueBroker = broker(config)
): Promise<JobDto> {
  const job = await findOwnedJob(database, userId, jobId);
  if (job.status !== JobStatus.FAILED && job.status !== JobStatus.CANCELLED) {
    throw new AppError(ErrorCode.CONFLICT, 'Job hanya dapat diulangi setelah gagal atau dibatalkan.');
  }
  if (job.operation === 'pdf.protect' || job.operation === 'pdf.unlock') {
    throw new AppError(ErrorCode.CONFLICT, 'Job PDF berpassword harus dibuat ulang dengan password baru.');
  }
  return createOwnerJob(config, database, userId, {
    operation: job.operation,
    inputFileIds: job.inputs.map((input) => input.fileId),
    options: job.options
  }, queueBroker);
}

export async function cancelOwnerJob(
  config: BerkaslyConfig,
  database: Pick<PrismaClient, 'job'>,
  userId: string,
  jobId: string,
  queueBroker: JobQueueBroker = broker(config)
): Promise<JobDto> {
  const job = await findOwnedJob(database, userId, jobId);
  assertJobTransition(job.status, JobStatus.CANCELLED);
  const update = await database.job.updateMany({
    where: { id: job.id, status: job.status },
    data: { status: JobStatus.CANCELLED, finishedAt: new Date(), errorCode: ErrorCode.CANCELLED, errorMessage: 'Job dibatalkan.' }
  });
  if (update.count === 0) throw new AppError(ErrorCode.CONFLICT, 'Status job berubah; silakan muat ulang.');
  await queueBroker.deleteSecret(job.id);
  if (isQueueName(job.queue)) {
    try {
      await queueBroker.remove(job.queue, job.id);
    } catch (error) {
      createLogger(config).error({ jobId: job.id, error }, 'Failed to remove cancelled job from queue');
    }
  }
  return toJobDto(await findOwnedJob(database, userId, jobId));
}
