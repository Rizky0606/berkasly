import { readFile } from 'node:fs/promises';

import { AppError, ErrorCode, type Logger } from '@berkasly/core';
import type { PrismaClient } from '@berkasly/db';
import { JobStatus } from '@berkasly/db';
import { statfs } from 'node:fs/promises';

import type { JobQueues, QueueCounts } from '@berkasly/core';

export interface MetricsSnapshot {
  queuedepth: { heavy: QueueCounts; light: QueueCounts };
  failedLast24h: number;
  failedStreak: number;
  diskFreeMb: number;
  diskUsedPct: number;
  rssMb: number;
  cgroupPeakRssMb: number | null;
}

export interface Alert {
  kind: 'DISK_FULL' | 'FAILED_STREAK';
  message: string;
}

export interface MetricsDependencies {
  database: Pick<PrismaClient, 'job'>;
  queues: Pick<JobQueues, 'counts'>;
  dataDir: string;
  diskAlertPct: number;
  alertConsecutiveFailures: number;
  webhookUrl: string;
  webhookToken: string;
  logger: Logger;
  postWebhook?: typeof postAlert;
  now?: () => Date;
}

const MB = 1024 * 1024;
const FAILED_WINDOW_HOURS = 24;

async function cgroupPeakRssMb(): Promise<number | null> {
  for (const path of ['/sys/fs/cgroup/memory.peak', '/sys/fs/cgroup/memory/memory.peak']) {
    try {
      const value = Number(await readFile(path, 'utf8'));
      if (Number.isFinite(value) && value > 0) return Math.round(value / MB);
    } catch {
      // cgroup v2/v1 paths differ or the file is absent; try the next one.
    }
  }
  return null;
}

export async function collectMetrics(dependencies: Omit<MetricsDependencies, 'postWebhook' | 'logger' | 'webhookUrl' | 'webhookToken'>): Promise<MetricsSnapshot> {
  const now = dependencies.now?.() ?? new Date();
  const [queueCounts, failedLast24h, jobs, filesystem, peak] = await Promise.all([
    dependencies.queues.counts(),
    dependencies.database.job.count({
      where: { status: JobStatus.FAILED, finishedAt: { gte: new Date(now.getTime() - FAILED_WINDOW_HOURS * 60 * 60 * 1000) } }
    }),
    // Streak of consecutive failures ordered by most recent finishedAt; stops at the first non-failure.
    dependencies.database.job.findMany({
      where: { status: { in: [JobStatus.FAILED, JobStatus.COMPLETED, JobStatus.CANCELLED] }, finishedAt: { not: null } },
      orderBy: { finishedAt: 'desc' },
      take: dependencies.alertConsecutiveFailures,
      select: { status: true }
    }),
    statfs(dependencies.dataDir),
    cgroupPeakRssMb()
  ]);

  const diskFreeMb = Math.round((Number(filesystem.bavail) * Number(filesystem.bsize)) / MB);
  const diskUsedPct = Math.round((1 - Number(filesystem.bavail) / Number(filesystem.blocks)) * 100);
  const failedStreak = jobs.every((job) => job.status === JobStatus.FAILED) ? jobs.length : 0;

  return {
    queuedepth: queueCounts,
    failedLast24h,
    failedStreak,
    diskFreeMb,
    diskUsedPct,
    rssMb: Math.round(process.memoryUsage().rss / MB),
    cgroupPeakRssMb: peak
  };
}

export function evaluateAlerts(snapshot: MetricsSnapshot, dependencies: Pick<MetricsDependencies, 'diskAlertPct' | 'alertConsecutiveFailures'>): Alert[] {
  const alerts: Alert[] = [];
  if (snapshot.diskUsedPct >= dependencies.diskAlertPct) {
    alerts.push({ kind: 'DISK_FULL', message: `Disk usage ${snapshot.diskUsedPct}% (threshold ${dependencies.diskAlertPct}%), free ${snapshot.diskFreeMb} MB` });
  }
  if (snapshot.failedStreak >= dependencies.alertConsecutiveFailures) {
    alerts.push({ kind: 'FAILED_STREAK', message: `${snapshot.failedStreak} jobs failed consecutively (threshold ${dependencies.alertConsecutiveFailures})` });
  }
  return alerts;
}

export async function postAlert(url: string, alert: Alert, token = ''): Promise<void> {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token === '' ? {} : { authorization: `Bearer ${token}` })
    },
    body: JSON.stringify({ content: `[berkasly] ${alert.kind}: ${alert.message}`, text: `[berkasly] ${alert.kind}: ${alert.message}` }),
    signal: AbortSignal.timeout(10_000)
  });
  if (!response.ok) {
    throw new AppError(ErrorCode.INTERNAL, 'Alert webhook delivery failed.', { details: { status: response.status } });
  }
}
