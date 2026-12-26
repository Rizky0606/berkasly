import { describe, expect, it, vi } from 'vitest';

import { createLogger } from '@berkasly/core';
import { createWorkerHeartbeatScheduler } from './heartbeat.js';

describe('createWorkerHeartbeatScheduler', () => {
  it('publishes immediately and clears the Redis heartbeat on close', async () => {
    const publish = vi.fn(async (_instanceId: string, _timestamp: string) => undefined);
    const clear = vi.fn(async (_instanceId: string) => undefined);
    const scheduler = createWorkerHeartbeatScheduler({
      instanceId: 'worker-a',
      publish,
      clear,
      logger: createLogger({ LOG_LEVEL: 'silent' }),
      now: () => new Date('2026-12-25T12:00:00.000Z')
    });
    await Promise.resolve();

    expect(publish).toHaveBeenCalledOnce();
    expect(publish).toHaveBeenCalledWith('worker-a', '2026-12-25T12:00:00.000Z');
    await scheduler.close();
    expect(clear).toHaveBeenCalledOnce();
    expect(clear).toHaveBeenCalledWith('worker-a');
  });
});
