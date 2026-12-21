import { collectMetrics, evaluateAlerts, postAlert, type MetricsDependencies } from './metrics.js';

export interface MetricsScheduler {
  close(): Promise<void>;
}

export function createMetricsScheduler(dependencies: MetricsDependencies, intervalMinutes: number): MetricsScheduler {
  const intervalMs = intervalMinutes * 60 * 1000;
  let closed = false;
  let inFlight: Promise<void> | undefined;

  const run = (): void => {
    if (closed || inFlight !== undefined) return;
    inFlight = (async () => {
      const snapshot = await collectMetrics(dependencies);
      dependencies.logger.info(snapshot, 'Metrics snapshot');
      const deliver = dependencies.postWebhook ?? postAlert;
      for (const alert of evaluateAlerts(snapshot, dependencies)) {
        dependencies.logger.error({ alert: alert.kind, message: alert.message }, 'Alert triggered');
        if (dependencies.webhookUrl !== '') {
          await deliver(dependencies.webhookUrl, alert).catch(() => {
            dependencies.logger.warn({ errorCode: 'INTERNAL' }, 'Failed to deliver alert webhook');
          });
        }
      }
    })()
      .catch(() => {
        dependencies.logger.error({ errorCode: 'INTERNAL' }, 'Metrics collection failed');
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
