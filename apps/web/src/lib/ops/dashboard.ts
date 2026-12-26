import { statfs } from 'node:fs/promises';

import { JobStatus, type PrismaClient } from '@berkasly/db';
import type { JobQueueBroker, QueueCounts, QueueName } from '@berkasly/core';

const DURATION_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_DURATION_SAMPLES = 500;
const WORKER_HEARTBEAT_STALE_MS = 90_000;
const FUTURE_CLOCK_TOLERANCE_MS = 5_000;
const MB = 1024 * 1024;

type DashboardDatabase = Pick<PrismaClient, 'job'>;
type DurationSample = { startedAt: Date | null; finishedAt: Date | null; metrics: unknown };

export interface OperationalDashboard {
  queues: Record<QueueName, QueueCounts>;
  runningJobs: number;
  failedLast24h: number;
  duration: { averageMs: number | null; p95Ms: number | null; sampleSize: number };
  disk: { freeMb: number; usedPct: number };
  workerProcessLiveness: { state: 'recent' | 'stale' | 'unavailable'; lastSeenAt: string | null; liveInstances: number };
}

function durationMs(sample: DurationSample): number | null {
  if (typeof sample.metrics === 'object' && sample.metrics !== null && !Array.isArray(sample.metrics)) {
    const duration = (sample.metrics as Record<string, unknown>).durationMs;
    if (typeof duration === 'number' && Number.isFinite(duration) && duration >= 0) return duration;
  }
  if (sample.startedAt === null || sample.finishedAt === null) return null;
  const duration = sample.finishedAt.getTime() - sample.startedAt.getTime();
  return Number.isFinite(duration) && duration >= 0 ? duration : null;
}

function durationSummary(samples: DurationSample[]): OperationalDashboard['duration'] {
  const durations = samples.flatMap((sample) => {
    const value = durationMs(sample);
    return value === null ? [] : [value];
  }).sort((left, right) => left - right);
  if (durations.length === 0) return { averageMs: null, p95Ms: null, sampleSize: 0 };
  const sum = durations.reduce((total, value) => total + value, 0);
  return {
    averageMs: Math.round(sum / durations.length),
    p95Ms: durations[Math.ceil(durations.length * 0.95) - 1] ?? null,
    sampleSize: durations.length
  };
}

function processLiveness(records: Array<{ timestamp: string }>, now: Date): OperationalDashboard['workerProcessLiveness'] {
  const validTimestamps = records.flatMap(({ timestamp }) => {
    const value = new Date(timestamp).getTime();
    return Number.isFinite(value) ? [value] : [];
  });
  if (validTimestamps.length === 0) return { state: 'unavailable', lastSeenAt: null, liveInstances: 0 };
  const liveInstances = validTimestamps.filter((value) => {
    const age = now.getTime() - value;
    return age >= -FUTURE_CLOCK_TOLERANCE_MS && age <= WORKER_HEARTBEAT_STALE_MS;
  }).length;
  const latest = Math.max(...validTimestamps);
  return {
    state: liveInstances > 0 ? 'recent' : 'stale',
    lastSeenAt: new Date(latest).toISOString(),
    liveInstances
  };
}

export async function getOperationalDashboard(
  database: DashboardDatabase,
  queueBroker: Pick<JobQueueBroker, 'counts' | 'getWorkerHeartbeats'>,
  userId: string,
  dataDir: string,
  now = new Date()
): Promise<OperationalDashboard> {
  const durationSince = new Date(now.getTime() - DURATION_WINDOW_MS);
  const failureSince = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const [queues, runningJobs, failedLast24h, recentCompleted, filesystem, workerHeartbeats] = await Promise.all([
    queueBroker.counts(),
    database.job.count({ where: { userId, status: JobStatus.RUNNING } }),
    database.job.count({ where: { userId, status: JobStatus.FAILED, finishedAt: { gte: failureSince, lt: now } } }),
    database.job.findMany({
      where: { userId, status: JobStatus.COMPLETED, finishedAt: { gte: durationSince, lt: now } },
      orderBy: { finishedAt: 'desc' },
      take: MAX_DURATION_SAMPLES,
      select: { startedAt: true, finishedAt: true, metrics: true }
    }),
    statfs(dataDir),
    queueBroker.getWorkerHeartbeats()
  ]);

  const freeBytes = Number(filesystem.bavail) * Number(filesystem.bsize);
  const usedPct = 1 - Number(filesystem.bavail) / Number(filesystem.blocks);
  return {
    queues,
    runningJobs,
    failedLast24h,
    duration: durationSummary(recentCompleted),
    disk: { freeMb: Math.round(freeBytes / MB), usedPct: Math.round(usedPct * 100) },
    workerProcessLiveness: processLiveness(workerHeartbeats, now)
  };
}
