import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(async () => ({ user: { id: 'owner-id' }, token: 'session' })),
  count: vi.fn(async ({ where }: { where: { status: string; finishedAt?: { gte: Date; lt: Date } } }) => {
    if (where.status === 'RUNNING') return 2;
    const failureTimes = [new Date(Date.now() - 10_000), new Date(Date.now() + 60_000)];
    return failureTimes.filter((finishedAt) => where.finishedAt !== undefined
      && finishedAt >= where.finishedAt.gte && finishedAt < where.finishedAt.lt).length;
  }),
  findMany: vi.fn(async ({ where }: { where: { finishedAt: { gte: Date; lt: Date } } }) => {
    const now = Date.now();
    const records = [
      { startedAt: new Date(now - 90_000), finishedAt: new Date(now - 89_000), metrics: { durationMs: 1000 } },
      { startedAt: new Date(now - 73_000), finishedAt: new Date(now - 70_000), metrics: null },
      { startedAt: new Date(now - 70_000), finishedAt: new Date(now - 61_000), metrics: { durationMs: 9000 } },
      { startedAt: new Date(now - 60_000), finishedAt: new Date(now + 60_000), metrics: { durationMs: 100_000 } }
    ];
    return records.filter((record) => record.finishedAt >= where.finishedAt.gte && record.finishedAt < where.finishedAt.lt);
  }),
  counts: vi.fn(async () => ({
    heavy: { waiting: 2, active: 1, failed: 0 },
    light: { waiting: 3, active: 2, failed: 0 }
  })),
  getWorkerHeartbeats: vi.fn(async () => [{ instanceId: 'worker-a', timestamp: new Date(Date.now() - 120_000).toISOString() }]),
  errorResponse: vi.fn((error: unknown) => new Response(JSON.stringify({ error: String(error) }), { status: 401 }))
}));

vi.mock('../../../../lib/auth/request.js', () => ({ requireSession: mocks.requireSession }));
vi.mock('../../../../lib/http.js', () => ({ errorResponse: mocks.errorResponse }));
vi.mock('../../../../lib/server.js', () => ({
  getServerRuntime: vi.fn(() => ({ config: { DATA_DIR: '.' }, database: { job: { count: mocks.count, findMany: mocks.findMany } } }))
}));
vi.mock('../../../../lib/jobs/service.js', () => ({ jobQueueBroker: vi.fn(() => ({ counts: mocks.counts, getWorkerHeartbeats: mocks.getWorkerHeartbeats })) }));

beforeEach(() => {
  vi.clearAllMocks();
});

import { GET } from './route.js';

const request = () => new NextRequest('https://berkasly.example.test/api/ops/dashboard');

describe('GET /api/ops/dashboard', () => {
  it('returns real, user-scoped metrics with bounded duration aggregation', async () => {
    const response = await GET(request());
    const report = await response.json();

    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(report.queues.heavy.waiting + report.queues.light.waiting).toBe(5);
    expect(report.runningJobs).toBe(2);
    expect(report.failedLast24h).toBe(1);
    expect(report.duration).toEqual({ averageMs: 4333, p95Ms: 9000, sampleSize: 3 });
    expect(report.disk.freeMb).toBeGreaterThanOrEqual(0);
    expect(report.workerProcessLiveness.state).toBe('stale');
    expect(mocks.count).toHaveBeenNthCalledWith(1, { where: { userId: 'owner-id', status: 'RUNNING' } });
    const failureWhere = mocks.count.mock.calls[1]?.[0].where as { finishedAt: { gte: Date; lt: Date } };
    expect(failureWhere.finishedAt.gte).toBeInstanceOf(Date);
    expect(failureWhere.finishedAt.lt).toBeInstanceOf(Date);
    expect(failureWhere.finishedAt.gte.getTime()).toBeLessThan(failureWhere.finishedAt.lt.getTime());
    const durationQuery = mocks.findMany.mock.calls[0]?.[0] as {
      where: { finishedAt: { gte: Date; lt: Date } };
      orderBy: { finishedAt: string };
      take: number;
    };
    expect(durationQuery.where.finishedAt.gte).toBeInstanceOf(Date);
    expect(durationQuery.where.finishedAt.lt).toBeInstanceOf(Date);
    expect(durationQuery.where.finishedAt.gte.getTime()).toBeLessThan(durationQuery.where.finishedAt.lt.getTime());
    expect(durationQuery.orderBy).toEqual({ finishedAt: 'desc' });
    expect(durationQuery.take).toBe(500);
  });

  it('requires a valid session before reading operational data', async () => {
    mocks.requireSession.mockRejectedValueOnce(new Error('unauthorized'));
    const response = await GET(request());

    expect(response.status).toBe(401);
    expect(mocks.counts).not.toHaveBeenCalled();
  });
});
