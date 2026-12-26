import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';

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

export interface WorkerHeartbeatRecord {
  instanceId: string;
  timestamp: string;
}

export interface JobQueueBroker {
  enqueue(queue: QueueName, data: QueueJobData): Promise<void>;
  remove(queue: QueueName, jobId: string): Promise<void>;
  has(queue: QueueName, jobId: string): Promise<boolean>;
  setSecret(jobId: string, secret: string): Promise<void>;
  getSecret(jobId: string): Promise<string | null>;
  setAvifCapability(enabled: boolean): Promise<void>;
  getAvifCapability(): Promise<boolean>;
  setWorkerHeartbeat(instanceId: string, timestamp: string): Promise<void>;
  getWorkerHeartbeats(): Promise<WorkerHeartbeatRecord[]>;
  clearWorkerHeartbeat(instanceId: string): Promise<void>;
  deleteSecret(jobId: string): Promise<void>;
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

const SECRET_TTL_SECONDS = 24 * 60 * 60;
const SECRET_KEY_PREFIX = 'berkasly:job-secret:';
const AVIF_CAPABILITY_KEY = 'berkasly:worker-capabilities:avif';
const AVIF_CAPABILITY_TTL_SECONDS = 60;
const WORKER_HEARTBEATS_KEY = 'berkasly:worker-heartbeats';
const WORKER_HEARTBEAT_TTL_SECONDS = 24 * 60 * 60;
const MAX_WORKER_HEARTBEAT_INSTANCES = 100;

export function createJobQueues(redisUrl: string): JobQueues {
  const connection = { url: redisUrl, maxRetriesPerRequest: null };
  const secrets = new Redis(redisUrl, { maxRetriesPerRequest: null });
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
    async setSecret(jobId, secret) {
      try {
        await secrets.set(`${SECRET_KEY_PREFIX}${jobId}`, secret, 'EX', SECRET_TTL_SECONDS);
      } catch (cause) {
        throw new AppError(ErrorCode.ENGINE_UNAVAILABLE, 'Penyimpanan sementara kata sandi tidak tersedia.', { cause });
      }
    },
    async getSecret(jobId) {
      try {
        return await secrets.getdel(`${SECRET_KEY_PREFIX}${jobId}`);
      } catch (cause) {
        throw new AppError(ErrorCode.ENGINE_UNAVAILABLE, 'Penyimpanan sementara kata sandi tidak tersedia.', { cause });
      }
    },
    async setAvifCapability(enabled) {
      try {
        await secrets.set(AVIF_CAPABILITY_KEY, enabled ? 'true' : 'false', 'EX', AVIF_CAPABILITY_TTL_SECONDS);
      } catch (cause) {
        throw new AppError(ErrorCode.ENGINE_UNAVAILABLE, 'Status kemampuan worker tidak dapat disimpan.', { cause });
      }
    },
    async getAvifCapability() {
      try {
        return (await secrets.get(AVIF_CAPABILITY_KEY)) === 'true';
      } catch (cause) {
        throw new AppError(ErrorCode.ENGINE_UNAVAILABLE, 'Status kemampuan worker tidak dapat dibaca.', { cause });
      }
    },
    async setWorkerHeartbeat(instanceId, timestamp) {
      try {
        await secrets.zremrangebyscore(WORKER_HEARTBEATS_KEY, '-inf', Date.now() - WORKER_HEARTBEAT_TTL_SECONDS * 1000);
        await secrets.zadd(WORKER_HEARTBEATS_KEY, new Date(timestamp).getTime(), instanceId);
        await secrets.expire(WORKER_HEARTBEATS_KEY, WORKER_HEARTBEAT_TTL_SECONDS);
      } catch (cause) {
        throw new AppError(ErrorCode.ENGINE_UNAVAILABLE, 'Status worker tidak dapat disimpan.', { cause });
      }
    },
    async getWorkerHeartbeats() {
      try {
        await secrets.zremrangebyscore(WORKER_HEARTBEATS_KEY, '-inf', Date.now() - WORKER_HEARTBEAT_TTL_SECONDS * 1000);
        const values = await secrets.zrevrange(WORKER_HEARTBEATS_KEY, 0, MAX_WORKER_HEARTBEAT_INSTANCES - 1, 'WITHSCORES');
        const records: WorkerHeartbeatRecord[] = [];
        for (let index = 0; index < values.length; index += 2) {
          const instanceId = values[index];
          const timestamp = values[index + 1];
          if (instanceId !== undefined && timestamp !== undefined) {
            records.push({ instanceId, timestamp: new Date(Number(timestamp)).toISOString() });
          }
        }
        return records;
      } catch (cause) {
        throw new AppError(ErrorCode.ENGINE_UNAVAILABLE, 'Status worker tidak dapat dibaca.', { cause });
      }
    },
    async clearWorkerHeartbeat(instanceId) {
      try {
        await secrets.zrem(WORKER_HEARTBEATS_KEY, instanceId);
      } catch (cause) {
        throw new AppError(ErrorCode.ENGINE_UNAVAILABLE, 'Status worker tidak dapat dihapus.', { cause });
      }
    },
    async deleteSecret(jobId) {
      try {
        await secrets.del(`${SECRET_KEY_PREFIX}${jobId}`);
      } catch (cause) {
        throw new AppError(ErrorCode.ENGINE_UNAVAILABLE, 'Penyimpanan sementara kata sandi tidak tersedia.', { cause });
      }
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
      await Promise.all([heavy.close(), light.close(), secrets.quit()]);
    }
  };
}
