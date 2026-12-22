import { collectMetrics, evaluateAlerts, postAlert, type Alert, type MetricsDependencies } from './metrics.js';

const ALERT_COOLDOWN_MS = 60 * 60 * 1000;
const ALERT_KINDS: Alert['kind'][] = ['DISK_FULL', 'FAILED_STREAK'];

export interface MetricsScheduler {
  close(): Promise<void>;
}

export function createMetricsScheduler(dependencies: MetricsDependencies, intervalMinutes: number): MetricsScheduler {
  const intervalMs = intervalMinutes * 60 * 1000;
  let closed = false;
  let inFlight: Promise<void> | undefined;
  const lastDeliveredAt = new Map<Alert['kind'], number>();

  const run = (): void => {
    if (closed || inFlight !== undefined) return;
    inFlight = (async () => {
      const snapshot = await collectMetrics(dependencies);
      dependencies.logger.info(snapshot, 'Metrics snapshot');
      const deliver = dependencies.postWebhook ?? postAlert;
      const alerts = evaluateAlerts(snapshot, dependencies);
      const activeKinds = new Set(alerts.map((alert) => alert.kind));
      for (const kind of ALERT_KINDS) {
        if (!activeKinds.has(kind)) lastDeliveredAt.delete(kind);
      }
      for (const alert of alerts) {
        dependencies.logger.error({ alert: alert.kind, message: alert.message }, 'Alert triggered');
        const now = dependencies.now?.().getTime() ?? Date.now();
        const lastDelivered = lastDeliveredAt.get(alert.kind);
        if (dependencies.webhookUrl !== '' && (lastDelivered === undefined || now - lastDelivered >= ALERT_COOLDOWN_MS)) {
          await deliver(dependencies.webhookUrl, alert, dependencies.webhookToken).then(() => {
            lastDeliveredAt.set(alert.kind, now);
          }).catch(() => {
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
