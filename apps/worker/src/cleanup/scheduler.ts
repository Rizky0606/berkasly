import { runRetentionCleanup, type CleanupDependencies } from './cleanup.js';

export interface RetentionCleanupScheduler {
  close(): Promise<void>;
}

export function createRetentionCleanupScheduler(
  dependencies: CleanupDependencies,
  intervalMinutes: number
): RetentionCleanupScheduler {
  const intervalMs = intervalMinutes * 60 * 1000;
  let closed = false;
  let inFlight: Promise<void> | undefined;

  const run = (): void => {
    if (closed || inFlight !== undefined) return;
    inFlight = runRetentionCleanup(dependencies)
      .then(() => undefined)
      .catch((error: unknown) => {
        dependencies.logger.error({ errorCode: 'INTERNAL' }, 'Retention cleanup failed');
      })
      .finally(() => {
        inFlight = undefined;
      });
  };

  const timer = setInterval(run, intervalMs);
  timer.unref();
  run();

  return {
    async close(): Promise<void> {
      closed = true;
      clearInterval(timer);
      await inFlight;
    }
  };
}
