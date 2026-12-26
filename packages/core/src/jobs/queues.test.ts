import { beforeEach, describe, expect, it, vi } from 'vitest';

const redisMocks = vi.hoisted(() => ({
  set: vi.fn(async () => 'OK'),
  get: vi.fn<() => Promise<string | null>>(async () => null),
  getdel: vi.fn(async () => null),
  del: vi.fn(async () => 1),
  zadd: vi.fn(async () => 1),
  zrange: vi.fn<() => Promise<string[]>>(async () => []),
  zrem: vi.fn(async () => 1),
  zremrangebyscore: vi.fn(async () => 0),
  expire: vi.fn(async () => 1),
  quit: vi.fn(async () => 'OK')
}));

vi.mock('ioredis', () => ({
  Redis: class {
    set = redisMocks.set;
    get = redisMocks.get;
    getdel = redisMocks.getdel;
    del = redisMocks.del;
    zadd = redisMocks.zadd;
    zrevrange = redisMocks.zrange;
    zrem = redisMocks.zrem;
    zremrangebyscore = redisMocks.zremrangebyscore;
    expire = redisMocks.expire;
    quit = redisMocks.quit;
  }
}));

vi.mock('bullmq', () => ({
  Queue: class {
    add = vi.fn(async () => undefined);
    getJob = vi.fn(async () => undefined);
    getJobCounts = vi.fn(async () => ({}));
    close = vi.fn(async () => undefined);
  },
  Worker: class {}
}));

import { createJobQueues } from './queues.js';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('worker Redis heartbeats and capability storage', () => {
  it('publishes an expiring capability and treats missing or false values as disabled', async () => {
    const queues = createJobQueues('redis://localhost:6379');
    await queues.setAvifCapability(true);
    expect(redisMocks.set).toHaveBeenCalledWith('berkasly:worker-capabilities:avif', 'true', 'EX', 60);

    redisMocks.get.mockResolvedValueOnce('true').mockResolvedValueOnce('false').mockResolvedValueOnce(null);
    await expect(queues.getAvifCapability()).resolves.toBe(true);
    await expect(queues.getAvifCapability()).resolves.toBe(false);
    await expect(queues.getAvifCapability()).resolves.toBe(false);
    await queues.close();
  });

  it('keeps per-instance process heartbeats and clears only the requesting worker ID', async () => {
    const queues = createJobQueues('redis://localhost:6379');
    const timestampA = '2026-12-25T12:00:00.000Z';
    const timestampB = '2026-12-25T12:00:20.000Z';
    await queues.setWorkerHeartbeat('worker-a', timestampA);
    await queues.setWorkerHeartbeat('worker-b', timestampB);
    expect(redisMocks.zadd).toHaveBeenNthCalledWith(1, 'berkasly:worker-heartbeats', new Date(timestampA).getTime(), 'worker-a');
    expect(redisMocks.zadd).toHaveBeenNthCalledWith(2, 'berkasly:worker-heartbeats', new Date(timestampB).getTime(), 'worker-b');
    expect(redisMocks.expire).toHaveBeenCalledWith('berkasly:worker-heartbeats', 24 * 60 * 60);

    redisMocks.zrange.mockResolvedValueOnce(['worker-a', String(new Date(timestampA).getTime()), 'worker-b', String(new Date(timestampB).getTime())]);
    expect(redisMocks.zremrangebyscore).toHaveBeenCalledWith('berkasly:worker-heartbeats', '-inf', expect.any(Number));
    await expect(queues.getWorkerHeartbeats()).resolves.toEqual([
      { instanceId: 'worker-a', timestamp: timestampA }, { instanceId: 'worker-b', timestamp: timestampB }
    ]);
    await queues.clearWorkerHeartbeat('worker-a');
    expect(redisMocks.zrem).toHaveBeenCalledWith('berkasly:worker-heartbeats', 'worker-a');
    expect(redisMocks.zrem).not.toHaveBeenCalledWith('berkasly:worker-heartbeats', 'worker-b');
    await queues.close();
  });
});
