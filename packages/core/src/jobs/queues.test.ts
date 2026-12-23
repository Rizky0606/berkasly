import { beforeEach, describe, expect, it, vi } from 'vitest';

const redisMocks = vi.hoisted(() => ({
  set: vi.fn(async () => 'OK'),
  get: vi.fn<() => Promise<string | null>>(async () => null),
  getdel: vi.fn(async () => null),
  del: vi.fn(async () => 1),
  quit: vi.fn(async () => 'OK')
}));

vi.mock('ioredis', () => ({
  Redis: class {
    set = redisMocks.set;
    get = redisMocks.get;
    getdel = redisMocks.getdel;
    del = redisMocks.del;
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

describe('worker AVIF capability storage', () => {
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
});
