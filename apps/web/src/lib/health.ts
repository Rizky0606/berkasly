import { statfs } from 'node:fs/promises';

import type { PrismaClient } from '@berkasly/db';
import { AppError, ErrorCode, type Logger } from '@berkasly/core';

export interface HealthCheck {
  status: 'ok' | 'error';
  latencyMs?: number;
  error?: 'UNAVAILABLE' | 'INSUFFICIENT_STORAGE';
}

export interface DeepHealthReport {
  status: 'ok' | 'error';
  checks: {
    database: HealthCheck;
    redis: HealthCheck;
    gotenberg: HealthCheck;
    disk: HealthCheck & { freeBytes?: number; requiredBytes: number };
  };
}

export interface HealthDependencies {
  database: { query(): Promise<void> };
  checkRedis: () => Promise<void>;
  checkGotenberg: () => Promise<void>;
  dataDir: string;
  minFreeDiskMb: number;
  logger?: Logger;
  now?: () => number;
}

const HEALTH_TIMEOUT_MS = 3_000;

function elapsed(start: number, now: () => number): number {
  return Math.max(0, now() - start);
}

async function runCheck(operation: () => Promise<void>, now: () => number): Promise<HealthCheck> {
  const started = now();
  try {
    await operation();
    return { status: 'ok', latencyMs: elapsed(started, now) };
  } catch {
    return { status: 'error', latencyMs: elapsed(started, now), error: 'UNAVAILABLE' };
  }
}

export async function checkGotenberg(urlString: string): Promise<void> {
  const response = await fetch(new URL('/health', urlString), {
    signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS)
  });
  response.body?.cancel();
  if (!response.ok) throw new Error(`Gotenberg health status ${response.status}`);
}

export async function checkDisk(
  dataDir: string,
  minFreeDiskMb: number
): Promise<HealthCheck & { freeBytes?: number; requiredBytes: number }> {
  const requiredBytes = minFreeDiskMb * 1024 * 1024;
  try {
    const filesystem = await statfs(dataDir);
    const freeBytes = Number(filesystem.bavail) * Number(filesystem.bsize);
    return {
      status: freeBytes >= requiredBytes ? 'ok' : 'error',
      freeBytes,
      requiredBytes,
      ...(freeBytes < requiredBytes ? { error: 'INSUFFICIENT_STORAGE' as const } : {})
    };
  } catch {
    return { status: 'error', requiredBytes, error: 'UNAVAILABLE' };
  }
}

export async function checkDeepHealth(dependencies: HealthDependencies): Promise<DeepHealthReport> {
  const now = dependencies.now ?? Date.now;
  const database = await runCheck(() => dependencies.database.query(), now);
  const redis = await runCheck(dependencies.checkRedis, now);
  const gotenberg = await runCheck(dependencies.checkGotenberg, now);
  const disk = await checkDisk(dependencies.dataDir, dependencies.minFreeDiskMb);
  const status = database.status === 'ok' && redis.status === 'ok' && gotenberg.status === 'ok' && disk.status === 'ok'
    ? 'ok'
    : 'error';
  const report: DeepHealthReport = { status, checks: { database, redis, gotenberg, disk } };
  const failedChecks = Object.entries(report.checks)
    .filter(([, check]) => check.status !== 'ok')
    .map(([name]) => name);
  if (failedChecks.length > 0) {
    dependencies.logger?.warn({ health: report.status, failedChecks }, 'Deep health check degraded');
  } else {
    dependencies.logger?.info({ health: report.status }, 'Deep health check completed');
  }
  return report;
}

export function assertSufficientStorage(disk: Awaited<ReturnType<typeof checkDisk>>): void {
  if (disk.status !== 'ok') {
    throw new AppError(ErrorCode.INSUFFICIENT_STORAGE, 'Ruang penyimpanan tidak mencukupi.');
  }
}
