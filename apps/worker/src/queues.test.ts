import { describe, expect, it, vi } from 'vitest';

import { ErrorCode } from '@berkasly/core';
import { JobStatus } from '@berkasly/db';
import { reconcileDatabaseJobs, reconcileJobQueues } from './queues.js';

const activeQueueJob = { jobId: '1', userId: 'owner', operation: 'noop.copy', queue: 'light' };

function dependencies() {
  return {
    findStaleRunning: vi.fn(async () => [{ id: 'stale' }]),
    failStaleRunning: vi.fn(async () => true),
    findQueued: vi.fn(async () => [activeQueueJob, { ...activeQueueJob, jobId: '2' }]),
    queues: {
      has: vi.fn(async (_queue: string, jobId: string) => jobId === '1'),
      enqueue: vi.fn(async () => undefined)
    },
    now: new Date('2026-12-19T00:00:00.000Z')
  };
}

describe('worker queue reconciliation', () => {
  it('requeues only missing queued jobs and fails stale running jobs', async () => {
    const deps = dependencies();
    const report = await reconcileJobQueues(deps);

    expect(report).toEqual({ requeued: 1, timedOut: 1 });
    expect(deps.queues.enqueue).toHaveBeenCalledWith('light', {
      jobId: '2', userId: 'owner', operation: 'noop.copy'
    });
    expect(deps.failStaleRunning).toHaveBeenCalledWith('stale', new Date('2026-12-18T23:30:00.000Z'), deps.now);
  });

  it('does not enqueue jobs assigned to an unknown queue', async () => {
    const deps = dependencies();
    deps.findQueued.mockResolvedValue([{ ...activeQueueJob, queue: 'unknown' }]);
    const report = await reconcileJobQueues(deps);

    expect(report.requeued).toBe(0);
    expect(deps.queues.enqueue).not.toHaveBeenCalled();
  });
});

describe('database queue reconciliation', () => {
  it('requeues queued rows and marks stale running rows as timeout', async () => {
    const now = new Date('2026-12-19T00:00:00.000Z');
    const database = {
      job: {
        findMany: vi.fn()
          .mockResolvedValueOnce([{ id: 'running-id' }])
          .mockResolvedValueOnce([{ id: 'queued-id', userId: 'owner', operation: 'noop.copy', queue: 'light' }]),
        updateMany: vi.fn(async () => ({ count: 1 }))
      }
    };
    const queues = {
      has: vi.fn(async () => false),
      enqueue: vi.fn(async () => undefined)
    };

    const result = await reconcileDatabaseJobs(database as never, queues, now);

    expect(result).toEqual({ requeued: 1, timedOut: 1 });
    expect(database.job.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'running-id', status: JobStatus.RUNNING }),
      data: expect.objectContaining({
        status: JobStatus.FAILED,
        errorCode: ErrorCode.ENGINE_TIMEOUT,
        errorMessage: 'Job melewati batas waktu pemrosesan.',
        finishedAt: now
      })
    }));
    expect(queues.enqueue).toHaveBeenCalledWith('light', {
      jobId: 'queued-id', userId: 'owner', operation: 'noop.copy'
    });
  });
});
