'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import AppShell from '../../components/layout/AppShell';
import { messages } from '../../messages/id';
import type { OperationalDashboard } from '../../lib/ops/dashboard.js';

const dashboardMessages = messages.ops;
const REFRESH_INTERVAL_MS = 30_000;

type LoadState =
  | { kind: 'loading' }
  | { kind: 'error' }
  | { kind: 'ready'; data: OperationalDashboard; updatedAt: string; stale: boolean };

function formatDuration(milliseconds: number | null): string {
  if (milliseconds === null) return dashboardMessages.noDurationData;
  if (milliseconds < 1000) return `${milliseconds} ms`;
  const seconds = milliseconds / 1000;
  return seconds < 60 ? `${seconds.toFixed(1)} dtk` : `${(seconds / 60).toFixed(1)} mnt`;
}

function formatUpdatedAt(value: string): string {
  return new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
}

function formatLastSeen(value: string | null): string {
  if (value === null) return dashboardMessages.workerNoHeartbeat;
  return new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
}

export type DashboardLoadState = { kind: 'loading' } | { kind: 'error' } | { kind: 'ready'; data: OperationalDashboard; updatedAt: string; stale: boolean };

export function DashboardView({ state, onRetry }: Readonly<{ state: DashboardLoadState; onRetry: () => void }>) {
  return (
    <AppShell>
      <section className="ops-container" aria-labelledby="ops-title">
        <header className="ops-header">
          <p className="eyebrow">{dashboardMessages.eyebrow}</p>
          <h1 id="ops-title">{dashboardMessages.title}</h1>
          <p>{dashboardMessages.description}</p>
        </header>

        {state.kind === 'loading' ? (
          <div className="ops-state" role="status">{dashboardMessages.loading}</div>
        ) : null}
        {state.kind === 'error' ? (
          <div className="ops-state ops-state-error" role="alert">
            <h2>{dashboardMessages.errorTitle}</h2>
            <p>{dashboardMessages.errorDescription}</p>
            <button className="button-secondary" type="button" onClick={onRetry}>{dashboardMessages.retry}</button>
          </div>
        ) : null}
        {state.kind === 'ready' ? (
          <>
            {state.stale ? <p className="ops-stale-notice" role="status">{dashboardMessages.refreshStale}</p> : null}
            <DashboardMetrics metrics={state.data} />
            <p className="ops-updated-note">{dashboardMessages.lastUpdated(formatUpdatedAt(state.updatedAt))}</p>
          </>
        ) : null}
      </section>
    </AppShell>
  );
}

function Metric({ label, value, detail }: Readonly<{ label: string; value: string | number; detail?: string }>) {
  return (
    <div className="ops-metric">
      <dt>{label}</dt>
      <dd>{value}</dd>
      {detail ? <p>{detail}</p> : null}
    </div>
  );
}

function DashboardMetrics({ metrics }: Readonly<{ metrics: OperationalDashboard }>) {
  const queueWaiting = metrics.queues.heavy.waiting + metrics.queues.light.waiting;
  const queueActive = metrics.queues.heavy.active + metrics.queues.light.active;
  const processLiveness = metrics.workerProcessLiveness;
  const heartbeatLabel = processLiveness.state === 'recent'
    ? dashboardMessages.workerRecent
    : processLiveness.state === 'stale' ? dashboardMessages.workerStale : dashboardMessages.workerUnavailable;

  return (
    <div className="ops-content" aria-live="polite">
      <section className="ops-panel" aria-labelledby="ops-queue-title">
        <h2 id="ops-queue-title">{dashboardMessages.queuesTitle}</h2>
        <dl className="ops-metrics-grid">
          <Metric label={dashboardMessages.waiting} value={queueWaiting} detail={dashboardMessages.queueBreakdown(metrics.queues.heavy.waiting, metrics.queues.light.waiting)} />
          <Metric label={dashboardMessages.activeQueue} value={queueActive} detail={dashboardMessages.activeBreakdown(metrics.queues.heavy.active, metrics.queues.light.active)} />
          <Metric label={dashboardMessages.runningJobs} value={metrics.runningJobs} />
          <Metric label={dashboardMessages.failedLast24h} value={metrics.failedLast24h} />
        </dl>
      </section>

      <section className="ops-panel" aria-labelledby="ops-duration-title">
        <h2 id="ops-duration-title">{dashboardMessages.durationTitle}</h2>
        <dl className="ops-metrics-grid">
          <Metric label={dashboardMessages.averageDuration} value={formatDuration(metrics.duration.averageMs)} />
          <Metric label={dashboardMessages.p95Duration} value={formatDuration(metrics.duration.p95Ms)} detail={dashboardMessages.durationSamples(metrics.duration.sampleSize)} />
        </dl>
      </section>

      <section className="ops-panel" aria-labelledby="ops-resources-title">
        <h2 id="ops-resources-title">{dashboardMessages.resourcesTitle}</h2>
        <dl className="ops-metrics-grid">
          <Metric label={dashboardMessages.diskFree} value={`${metrics.disk.freeMb.toLocaleString('id-ID')} MB`} detail={dashboardMessages.diskUsed(metrics.disk.usedPct)} />
          <Metric label={dashboardMessages.workerHeartbeat} value={heartbeatLabel} detail={dashboardMessages.workerProcessDetail(processLiveness.liveInstances, formatLastSeen(processLiveness.lastSeenAt))} />
        </dl>
      </section>
      <p className="ops-updated-note">{dashboardMessages.autoRefresh}</p>
    </div>
  );
}

export default function OperationsDashboardPage() {
  const [state, setState] = useState<DashboardLoadState>({ kind: 'loading' });
  const [reloadKey, setReloadKey] = useState(0);
  const inFlight = useRef(false);
  const retry = useCallback(() => setReloadKey((value) => value + 1), []);

  useEffect(() => {
    let mounted = true;
    const controller = new AbortController();
    const refresh = async (): Promise<void> => {
      if (inFlight.current) return;
      inFlight.current = true;
      try {
        const response = await fetch('/api/ops/dashboard', { cache: 'no-store', signal: controller.signal });
        if (!response.ok) throw new Error('dashboard unavailable');
        const data = await response.json() as OperationalDashboard;
        if (mounted) setState({ kind: 'ready', data, updatedAt: new Date().toISOString(), stale: false });
      } catch {
        if (mounted && !controller.signal.aborted) setState((current) => current.kind === 'ready'
          ? { ...current, stale: true }
          : { kind: 'error' });
      } finally {
        inFlight.current = false;
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), REFRESH_INTERVAL_MS);
    return () => {
      mounted = false;
      controller.abort();
      window.clearInterval(timer);
    };
  }, [reloadKey]);

  return <DashboardView state={state} onRetry={retry} />;
}
