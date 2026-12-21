import { Queue, Worker } from 'bullmq';

import { AppError, ErrorCode } from '../errors.js';

export const QUEUE_NAMES = ['heavy', 'light'] as const;
export type QueueName = (typeof QUEUE_NAMES)[number];
export type ResourceClass = QueueName;

export interface QueueJobData {
  jobId: string;
  operation: string;
  userId: string;
}

export interface JobQueue {
  add(name: string, data: QueueJobData, options: { jobId: string }): Promise<unknown>;
  getJob(jobId: string): Promise<{ remove(): Promise<void> } | undefined>;
}

export interface QueueCounts {
  waiting: number;
  active: number;
  failed: number;
}

export interface JobQueueBroker {
  enqueue(queue: QueueName, data: QueueJobData): Promise<void>;
  remove(queue: QueueName, jobId: string): Promise<void>;
  has(queue: QueueName, jobId: string): Promise<boolean>;
  counts(): Promise<Record<QueueName, QueueCounts>>;
  close(): Promise<void>;
}

export interface JobQueues extends JobQueueBroker {
  readonly heavy: JobQueue;
  readonly light: JobQueue;
  ping(): Promise<void>;
}

export type QueueProcessor = (data: QueueJobData, signal?: AbortSignal) => Promise<void>;

export interface JobWorkers {
  readonly heavy: Worker<QueueJobData, void>;
  readonly light: Worker<QueueJobData, void>;
  close(): Promise<void>;
}

export function isQueueName(value: string): value is QueueName {
  return value === 'heavy' || value === 'light';
}

export function createJobWorkers(
  redisUrl: string,
  processor: QueueProcessor,
  concurrency: Record<QueueName, number>
): JobWorkers {
  const connection = { url: redisUrl, maxRetriesPerRequest: null };
  const create = (name: QueueName): Worker<QueueJobData, void> => new Worker<QueueJobData, void>(
    name,
    async (job, _token, signal) => processor(job.data, signal),
    { connection, concurrency: concurrency[name] }
  );
  const heavy = create('heavy');
  const light = create('light');
  return {
    heavy,
    light,
    async close() {
      await Promise.all([heavy.close(), light.close()]);
    }
  };
}

export function createJobQueues(redisUrl: string): JobQueues {
  const connection = { url: redisUrl, maxRetriesPerRequest: null };
  const heavy = new Queue<QueueJobData, void, string>('heavy', { connection });
  const light = new Queue<QueueJobData, void, string>('light', { connection });
  const queues: Record<QueueName, JobQueue> = { heavy, light };

  return {
    heavy,
    light,
    async enqueue(name, data) {
      try {
        await queues[name].add(data.operation, data, { jobId: data.jobId });
      } catch (cause) {
        throw new AppError(ErrorCode.ENGINE_UNAVAILABLE, 'Antrean job tidak tersedia.', { cause });
      }
    },
    async remove(name, jobId) {
      const job = await queues[name].getJob(jobId);
      if (job !== undefined) {
        await job.remove();
      }
    },
    async has(name, jobId) {
      return (await queues[name].getJob(jobId)) !== undefined;
    },
    async counts() {
      const [heavyCounts, lightCounts] = await Promise.all([heavy.getJobCounts(), light.getJobCounts()]);
      const pick = (counts: { waiting?: number; active?: number; failed?: number }): QueueCounts => ({
        waiting: counts.waiting ?? 0,
        active: counts.active ?? 0,
        failed: counts.failed ?? 0
      });
      return { heavy: pick(heavyCounts), light: pick(lightCounts) };
    },
    async ping() {
      await Promise.all([heavy.getJobCounts(), light.getJobCounts()]);
    },
    async close() {
      await Promise.all([heavy.close(), light.close()]);
    }
  };
}
