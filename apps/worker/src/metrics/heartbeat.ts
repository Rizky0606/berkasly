import type { Logger } from '@berkasly/core';

export interface WorkerHeartbeatDependencies {
  instanceId: string;
  publish(instanceId: string, timestamp: string): Promise<void>;
  clear(instanceId: string): Promise<void>;
  logger: Logger;
  intervalMs?: number;
  now?: () => Date;
}

export interface WorkerHeartbeatScheduler {
  close(): Promise<void>;
}

export function createWorkerHeartbeatScheduler(dependencies: WorkerHeartbeatDependencies): WorkerHeartbeatScheduler {
  let closed = false;
  let inFlight: Promise<void> | undefined;

  const publish = (): void => {
    if (closed || inFlight !== undefined) return;
    const task = dependencies.publish(dependencies.instanceId, (dependencies.now?.() ?? new Date()).toISOString())
      .catch(() => {
        dependencies.logger.warn({ errorCode: 'INTERNAL' }, 'Worker heartbeat update failed');
      })
      .finally(() => {
        if (inFlight === task) inFlight = undefined;
      });
    inFlight = task;
  };

  const timer = setInterval(publish, dependencies.intervalMs ?? 20_000);
  timer.unref();
  publish();

  return {
    async close(): Promise<void> {
      closed = true;
      clearInterval(timer);
      await inFlight;
      await dependencies.clear(dependencies.instanceId).catch(() => {
        dependencies.logger.warn({ errorCode: 'INTERNAL' }, 'Worker heartbeat cleanup failed');
      });
    }
  };
}
