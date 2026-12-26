import { ErrorCode, assertJobTransition, isQueueName, type JobQueueBroker, type QueueJobData, type QueueName } from '@berkasly/core';
import { JobStatus, type PrismaClient } from '@berkasly/db';

const STALE_RUNNING_MS = 30 * 60 * 1000;
const TIMEOUT_MESSAGE = 'Job melewati batas waktu pemrosesan.';

export interface ReconciliationDependencies {
  findStaleRunning(before: Date): Promise<Array<{ id: string }>>;
  failStaleRunning(id: string, before: Date, now: Date): Promise<boolean>;
  findQueued(): Promise<Array<QueueJobData & { queue: string }>>;
  queues: Pick<JobQueueBroker, 'enqueue' | 'has'>;
  now?: Date;
}

export async function reconcileJobQueues(dependencies: ReconciliationDependencies): Promise<{ requeued: number; timedOut: number }> {
  const now = dependencies.now ?? new Date();
  const staleBefore = new Date(now.getTime() - STALE_RUNNING_MS);
  let timedOut = 0;
  for (const job of await dependencies.findStaleRunning(staleBefore)) {
    if (await dependencies.failStaleRunning(job.id, staleBefore, now)) timedOut += 1;
  }

  let requeued = 0;
  for (const job of await dependencies.findQueued()) {
    if (!isQueueName(job.queue)) continue;
    if (!(await dependencies.queues.has(job.queue, job.jobId))) {
      await dependencies.queues.enqueue(job.queue, {
        jobId: job.jobId,
        operation: job.operation,
        userId: job.userId
      });
      requeued += 1;
    }
  }
  return { requeued, timedOut };
}

export async function reconcileDatabaseJobs(
  database: Pick<PrismaClient, 'job'>,
  queues: Pick<JobQueueBroker, 'enqueue' | 'has'>,
  now = new Date()
): Promise<{ requeued: number; timedOut: number }> {
  return reconcileJobQueues({
    now,
    queues,
    findStaleRunning: (before) => database.job.findMany({
      where: { status: JobStatus.RUNNING, startedAt: { lt: before } },
      select: { id: true }
    }),
    async failStaleRunning(id, before, finishedAt) {
      assertJobTransition(JobStatus.RUNNING, JobStatus.FAILED);
      const result = await database.job.updateMany({
        where: { id, status: JobStatus.RUNNING, startedAt: { lt: before } },
        data: {
          status: JobStatus.FAILED,
          errorCode: ErrorCode.ENGINE_TIMEOUT,
          errorMessage: TIMEOUT_MESSAGE,
          finishedAt
        }
      });
      return result.count > 0;
    },
    findQueued: async () => {
      const jobs = await database.job.findMany({
        where: { status: JobStatus.QUEUED },
        select: { id: true, userId: true, operation: true, queue: true }
      });
      return jobs.map((job) => ({ jobId: job.id, userId: job.userId, operation: job.operation, queue: job.queue }));
    }
  });
}

export function queueConcurrency(config: Pick<import('@berkasly/core').BerkaslyConfig, 'HEAVY_SLOTS' | 'LIGHT_CONCURRENCY'>): Record<QueueName, number> {
  return { heavy: config.HEAVY_SLOTS, light: config.LIGHT_CONCURRENCY };
}
