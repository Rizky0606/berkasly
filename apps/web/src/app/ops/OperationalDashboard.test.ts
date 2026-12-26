import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ usePathname: () => '/ops' }));
vi.mock('next/link', () => ({ default: ({ href, children }: { href: string; children: React.ReactNode }) => createElement('a', { href }, children) }));

import { messages } from '../../messages/id.js';
import { DashboardView } from './OperationalDashboard.js';
import type { OperationalDashboard } from '../../lib/ops/dashboard.js';

beforeEach(() => {
  vi.clearAllMocks();
});

const data: OperationalDashboard = {
  queues: { heavy: { waiting: 1, active: 1, failed: 0 }, light: { waiting: 2, active: 0, failed: 0 } },
  runningJobs: 1,
  failedLast24h: 2,
  duration: { averageMs: 1200, p95Ms: 2500, sampleSize: 4 },
  disk: { freeMb: 10240, usedPct: 42 },
  workerProcessLiveness: { state: 'stale', lastSeenAt: '2026-12-25T12:00:00.000Z', liveInstances: 0 }
};

describe('operational dashboard states', () => {
  it('renders loading and recoverable error states in Indonesian', () => {
    const retry = vi.fn();
    const loading = renderToStaticMarkup(createElement(DashboardView, { state: { kind: 'loading' }, onRetry: retry }));
    const error = renderToStaticMarkup(createElement(DashboardView, { state: { kind: 'error' }, onRetry: retry }));

    expect(loading).toContain(messages.ops.loading);
    expect(error).toContain(messages.ops.errorTitle);
    expect(error).toContain(messages.ops.retry);
  });

  it('renders live metrics and labels process liveness without implying consumer readiness', () => {
    const markup = renderToStaticMarkup(createElement(DashboardView, {
      state: { kind: 'ready', data, updatedAt: '2026-12-25T12:00:00.000Z', stale: false },
      onRetry: vi.fn()
    }));

    expect(markup).toContain('3');
    expect(markup).toContain(messages.ops.failedLast24h);
    expect(markup).toContain('1.2 dtk');
    expect(markup).toContain('2.5 dtk');
    expect(markup).toContain(messages.ops.workerStale);
    expect(markup).toContain('bukan kesiapan konsumen antrean');
    expect(markup).toContain('10.240 MB');
  });

  it('retains last successful data while visibly marking a failed refresh as stale', () => {
    const markup = renderToStaticMarkup(createElement(DashboardView, {
      state: { kind: 'ready', data, updatedAt: '2026-12-25T12:00:00.000Z', stale: true },
      onRetry: vi.fn()
    }));

    expect(markup).toContain(messages.ops.refreshStale);
    expect(markup).toContain('Terakhir berhasil diperbarui:');
    expect(markup).toContain('10.240 MB');
  });
});
