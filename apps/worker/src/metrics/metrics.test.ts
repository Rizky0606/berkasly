import { describe, expect, it, vi } from 'vitest';

import { createLogger } from '@berkasly/core';
import { JobStatus } from '@berkasly/db';

import { collectMetrics, evaluateAlerts, postAlert, type MetricsDependencies, type MetricsSnapshot } from './metrics.js';
import { createMetricsScheduler } from './scheduler.js';

const logger = createLogger({ LOG_LEVEL: 'silent' });

function makeDatabase(rows: Array<{ status: JobStatus }>): MetricsDependencies['database'] {
  return {
    job: {
      count: vi.fn(async () => rows.filter((row) => row.status === JobStatus.FAILED).length),
      findMany: vi.fn(async () => rows.slice(0, 3))
    }
  } as unknown as MetricsDependencies['database'];
}

const baseDependencies = (rows: Array<{ status: JobStatus }>) => ({
  database: makeDatabase(rows),
  queues: { counts: async () => ({ heavy: { waiting: 2, active: 1, failed: 0 }, light: { waiting: 0, active: 0, failed: 0 } }) },
  dataDir: '.',
  diskAlertPct: 80,
  alertConsecutiveFailures: 3,
  webhookUrl: '',
  webhookToken: '',
  now: () => new Date('2026-01-01T00:00:00Z')
});

describe('collectMetrics', () => {
  it('collects queue depth, failures, disk, and memory', async () => {
    const snapshot = await collectMetrics(baseDependencies([
      { status: JobStatus.FAILED },
      { status: JobStatus.FAILED },
      { status: JobStatus.COMPLETED }
    ]));
    expect(snapshot.queuedepth.heavy).toEqual({ waiting: 2, active: 1, failed: 0 });
    expect(snapshot.failedLast24h).toBe(2);
    expect(snapshot.failedStreak).toBe(0);
    expect(snapshot.diskFreeMb).toBeGreaterThan(0);
    expect(snapshot.diskUsedPct).toBeGreaterThanOrEqual(0);
    expect(snapshot.rssMb).toBeGreaterThan(0);
    expect(snapshot.cgroupPeakRssMb === null || snapshot.cgroupPeakRssMb > 0).toBe(true);
  });

  it('counts a streak only when the most recent jobs all failed', async () => {
    const snapshot = await collectMetrics(baseDependencies([
      { status: JobStatus.FAILED },
      { status: JobStatus.FAILED },
      { status: JobStatus.FAILED }
    ]));
    expect(snapshot.failedStreak).toBe(3);
  });
});

describe('evaluateAlerts', () => {
  const snapshot = (over: Partial<MetricsSnapshot>): MetricsSnapshot => ({
    queuedepth: { heavy: { waiting: 0, active: 0, failed: 0 }, light: { waiting: 0, active: 0, failed: 0 } },
    failedLast24h: 0,
    failedStreak: 0,
    diskFreeMb: 1024,
    diskUsedPct: 50,
    rssMb: 100,
    cgroupPeakRssMb: null,
    ...over
  });

  it('alerts on disk threshold breach', () => {
    expect(evaluateAlerts(snapshot({ diskUsedPct: 85 }), { diskAlertPct: 80, alertConsecutiveFailures: 3 }))
      .toEqual([{ kind: 'DISK_FULL', message: expect.stringContaining('85%') }]);
  });

  it('alerts on consecutive failure streak', () => {
    expect(evaluateAlerts(snapshot({ failedStreak: 3 }), { diskAlertPct: 80, alertConsecutiveFailures: 3 }))
      .toEqual([{ kind: 'FAILED_STREAK', message: expect.stringContaining('3 jobs') }]);
  });

  it('is silent below thresholds', () => {
    expect(evaluateAlerts(snapshot({ diskUsedPct: 79, failedStreak: 2 }), { diskAlertPct: 80, alertConsecutiveFailures: 3 }))
      .toEqual([]);
  });
});

describe('postAlert', () => {
  it('posts a JSON body and bearer credentials to the webhook', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await postAlert('https://example.invalid/hook', { kind: 'DISK_FULL', message: 'test' }, 'relay-token');
    expect(fetchMock).toHaveBeenCalledWith('https://example.invalid/hook', expect.objectContaining({
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer relay-token' },
      body: JSON.stringify({ content: '[berkasly] DISK_FULL: test', text: '[berkasly] DISK_FULL: test' })
    }));
    vi.unstubAllGlobals();
  });

  it('fails delivery on a non-success webhook response', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 401 })));
    await expect(postAlert('https://example.invalid/hook', { kind: 'FAILED_STREAK', message: 'test' }, 'bad-token'))
      .rejects.toMatchObject({ code: 'INTERNAL', details: { status: 401 } });
    vi.unstubAllGlobals();
  });
});

describe('createMetricsScheduler', () => {
  it('sends a persistent alert at most once per hour', async () => {
    let now = new Date('2026-01-01T00:00:00Z');
    const deps = {
      ...baseDependencies([
        { status: JobStatus.FAILED },
        { status: JobStatus.FAILED },
        { status: JobStatus.FAILED }
      ]),
      logger,
      webhookUrl: 'http://relay/alert',
      diskAlertPct: 101,
      now: () => now,
      postWebhook: vi.fn(async () => undefined)
    };
    const scheduler = createMetricsScheduler(deps, 0.0001);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(deps.postWebhook).toHaveBeenCalledOnce();
    now = new Date(now.getTime() + 60 * 60 * 1000);
    await new Promise((resolve) => setTimeout(resolve, 15));
    await scheduler.close();
    expect(deps.postWebhook).toHaveBeenCalledTimes(2);
  });

  it('runs one snapshot immediately and closes cleanly', async () => {
    const deps = {
      ...baseDependencies([{ status: JobStatus.FAILED }]),
      logger,
      postWebhook: vi.fn(async () => undefined)
    };
    const scheduler = createMetricsScheduler(deps, 5);
    await scheduler.close();
    const job = deps.database.job as unknown as { count: ReturnType<typeof vi.fn> };
    expect(job.count).toHaveBeenCalledOnce();
  });
});
