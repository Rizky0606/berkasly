'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';

import AppShell from '../../components/layout/AppShell';
import ConfirmDialog from '../../components/ui/ConfirmDialog';
import {
  ChevronDownIcon,
  ClockIcon,
  CompressIcon,
  ExternalLinkIcon,
  EyeIcon,
  FileDocIcon,
  FilePdfIcon,
  HistoryIcon,
  ImageIcon,
  MergeIcon,
  PinIcon,
  RefreshIcon,
  SlidersIcon,
  TrashIcon
} from '../../components/ui/Icons';
import { messages } from '../../messages/id';

type FileDto = { id: string; pinned: boolean; expiresAt: string | null; name: string };
type Job = { id: string; operation: string; status: string; queuedAt: string; inputs: FileDto[]; outputs: FileDto[]; previews: FileDto[] };
type JobsPage = { jobs: Job[]; nextCursor: string | null };
const operations = Object.keys(messages.history.operations) as Array<keyof typeof messages.history.operations>;

const STATUS_FILTER_OPTIONS = [
  { value: '', label: messages.history.allStatuses },
  { value: 'COMPLETED', label: messages.history.statuses.COMPLETED },
  { value: 'RUNNING', label: messages.history.statuses.RUNNING },
  { value: 'FAILED', label: messages.history.statuses.FAILED },
  { value: 'QUEUED', label: messages.history.statuses.QUEUED },
  { value: 'CANCELLED', label: messages.history.statuses.CANCELLED }
] as const;

function retentionInfo(file: FileDto): { text: string; tone: 'default' | 'safe' | 'expired' } {
  if (file.pinned || file.expiresAt === null) {
    return { text: `${messages.history.retention}: ${messages.history.noExpiry}`, tone: 'safe' };
  }
  const remaining = new Date(file.expiresAt).getTime() - Date.now();
  if (remaining <= 0) {
    return { text: `${messages.history.retention}: ${messages.history.expired}`, tone: 'expired' };
  }
  const hours = Math.ceil(remaining / 3_600_000);
  const label = hours < 24 ? `${hours} jam` : `${Math.ceil(hours / 24)} hari`;
  return { text: `${messages.history.retention}: ${messages.history.expiresIn(label)}`, tone: 'default' };
}

function relativeTimeLabel(isoDate: string): string {
  const date = new Date(isoDate);
  const diffMs = Date.now() - date.getTime();
  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 1) return messages.history.justNow;
  if (diffMin < 60) return messages.history.minutesAgo(diffMin);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const timeStr = date.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
  if (date >= today) return timeStr;
  if (date >= yesterday) return messages.history.yesterdayAt(timeStr);
  const days = Math.max(2, Math.floor(diffMs / 86_400_000));
  return messages.history.daysAgo(days);
}

function groupKeyForDate(isoDate: string): 'today' | 'yesterday' | 'older' {
  const date = new Date(isoDate);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (date >= today) return 'today';
  if (date >= yesterday) return 'yesterday';
  return 'older';
}

function JobIcon({ operation, status }: Readonly<{ operation: string; status: string }>) {
  const isError = status === 'FAILED' || status === 'CANCELLED';
  const isRunning = status === 'RUNNING' || status === 'QUEUED';
  const toneClass = isError
    ? 'icon-box icon-box-error'
    : isRunning
      ? 'icon-box icon-box-peach'
      : 'icon-box icon-box-teal';

  if (operation.startsWith('image.')) return <span className={toneClass}><ImageIcon size={20} /></span>;
  if (operation === 'pdf.merge') return <span className={toneClass}><MergeIcon size={20} /></span>;
  if (operation === 'pdf.compress' || operation === 'compress.target_size') return <span className={toneClass}><CompressIcon size={20} /></span>;
  if (operation.startsWith('pdf.')) return <span className={toneClass}><FilePdfIcon size={20} /></span>;
  return <span className={toneClass}><FileDocIcon size={20} /></span>;
}

function statusPillClass(status: string): string {
  if (status === 'COMPLETED') return 'status-pill status-pill-teal';
  if (status === 'FAILED' || status === 'CANCELLED') return 'status-pill status-pill-error';
  return 'status-pill status-pill-peach';
}

export default function HistoryPage() {
  const historyMessages = messages.history;
  const [jobs, setJobs] = useState<Job[]>([]);
  const [status, setStatus] = useState('');
  const [operation, setOperation] = useState('');
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [deleteTarget, setDeleteTarget] = useState<{ jobIds: string[]; label?: string } | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async (next = false, nextCursor?: string | null) => {
    setLoading(true);
    setError(false);
    const query = new URLSearchParams({ limit: '20' });
    if (status) query.set('status', status);
    if (operation) query.set('operation', operation);
    if (next && nextCursor) query.set('cursor', nextCursor);
    try {
      const response = await fetch(`/api/jobs?${query.toString()}`);
      if (!response.ok) throw new Error('request failed');
      const result = await response.json() as JobsPage;
      setJobs((previous) => next ? [...previous, ...result.jobs] : result.jobs);
      setCursor(result.nextCursor);
      setSelected([]);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, [operation, status]);

  useEffect(() => { void load(); }, [load]);

  async function csrfToken(): Promise<string> {
    const response = await fetch('/api/auth/me', { cache: 'no-store' });
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok || typeof payload !== 'object' || payload === null || !('csrfToken' in payload) || typeof payload.csrfToken !== 'string') {
      throw new Error(historyMessages.errorDescription);
    }
    return payload.csrfToken;
  }

  const togglePin = async (file: FileDto) => {
    try {
      const token = await csrfToken();
      const response = await fetch(`/api/files/${file.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
        body: JSON.stringify({ pinned: !file.pinned })
      });
      if (!response.ok) throw new Error(historyMessages.errorDescription);
      const updated = await response.json() as FileDto;
      setJobs((items) => items.map((job) => ({
        ...job,
        inputs: job.inputs.map((item) => item.id === updated.id ? updated : item),
        outputs: job.outputs.map((item) => item.id === updated.id ? updated : item),
        previews: job.previews.map((item) => item.id === updated.id ? updated : item)
      })));
    } catch {
      setError(true);
    }
  };

  const requestRemove = (jobIds: string[], label?: string) => {
    setDeleteTarget({ jobIds, label });
  };

  const confirmRemove = async () => {
    if (deleteTarget === null || deleting) return;
    const { jobIds } = deleteTarget;
    setDeleting(true);
    try {
      const token = await csrfToken();
      const response = jobIds.length === 1
        ? await fetch(`/api/jobs/${jobIds[0]}`, { method: 'DELETE', headers: { 'X-CSRF-Token': token } })
        : await fetch('/api/jobs/bulk-delete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
          body: JSON.stringify({ jobIds })
        });
      if (!response.ok) throw new Error(historyMessages.errorDescription);
      setJobs((items) => items.filter((job) => !jobIds.includes(job.id)));
      setSelected((items) => items.filter((id) => !jobIds.includes(id)));
      setDeleteTarget(null);
    } catch {
      setDeleteTarget(null);
      setError(true);
    } finally {
      setDeleting(false);
    }
  };

  const groupedJobs = useMemo(() => {
    const groups: Record<'today' | 'yesterday' | 'older', Job[]> = { today: [], yesterday: [], older: [] };
    for (const job of jobs) groups[groupKeyForDate(job.queuedAt)].push(job);
    return [
      { key: 'today' as const, label: historyMessages.groupToday, items: groups.today },
      { key: 'yesterday' as const, label: historyMessages.groupYesterday, items: groups.yesterday },
      { key: 'older' as const, label: historyMessages.groupOlder, items: groups.older }
    ].filter((group) => group.items.length > 0);
  }, [historyMessages.groupOlder, historyMessages.groupToday, historyMessages.groupYesterday, jobs]);

  return (
    <AppShell>
      <div className="history-container">
        <section className="history-header" aria-labelledby="history-title">
          <span className="status-pill status-pill-teal">
            <HistoryIcon size={13} />
            {historyMessages.eyebrow}
          </span>
          <h1 id="history-title">{historyMessages.title}</h1>
          <p>{historyMessages.description}</p>

          <div className="history-filter-bar">
            <div className="filter-pills" style={{ marginBottom: 0 }} role="group" aria-label={historyMessages.statusLabel}>
              {STATUS_FILTER_OPTIONS.map((option) => (
                <button
                  key={option.value || 'all'}
                  type="button"
                  className={status === option.value ? 'filter-pill filter-pill-active' : 'filter-pill'}
                  onClick={() => { setStatus(option.value); setCursor(null); }}
                >
                  {option.label}
                </button>
              ))}
            </div>

            <label className="history-op-select-wrap">
              <SlidersIcon size={15} />
              <select
                aria-label={historyMessages.operationLabel}
                value={operation}
                onChange={(event) => { setOperation(event.target.value); setCursor(null); }}
              >
                <option value="">{historyMessages.allOperations}</option>
                {operations.map((value) => (
                  <option key={value} value={value}>{historyMessages.operations[value]}</option>
                ))}
              </select>
            </label>
          </div>
        </section>

        {loading && jobs.length === 0 && (
          <div className="catalog-state" role="status" aria-live="polite">
            <span className="skeleton skeleton-title" />
            <span className="skeleton skeleton-copy" />
            <p>{historyMessages.loading}</p>
          </div>
        )}

        {error && (
          <div className="catalog-state" role="alert">
            <h2>{historyMessages.errorTitle}</h2>
            <p>{historyMessages.errorDescription}</p>
            <button className="button-secondary" type="button" onClick={() => void load()}>{historyMessages.retry}</button>
          </div>
        )}

        {!loading && !error && jobs.length === 0 && (
          <div className="catalog-state">
            <span className="icon-box icon-box-teal" aria-hidden="true"><HistoryIcon size={20} /></span>
            <h2>{historyMessages.emptyTitle}</h2>
            <p>{historyMessages.emptyDescription}</p>
            <Link className="button-secondary" href="/">{historyMessages.backHome}</Link>
          </div>
        )}

        {groupedJobs.length > 0 && (
          <div className="history-groups">
            {groupedJobs.map((group) => (
              <section key={group.key} aria-labelledby={`history-group-${group.key}`}>
                <div className="history-group-heading">
                  <h2 id={`history-group-${group.key}`}>{group.label}</h2>
                  <div className="history-group-line" aria-hidden="true" />
                </div>
                <div className="history-list">
                  {group.items.map((job) => {
                    const files = [...job.outputs, ...job.inputs];
                    const primaryFile = files[0];
                    const isPinned = files.some((file) => file.pinned);
                    const retention = primaryFile ? retentionInfo(primaryFile) : null;
                    const opLabel = historyMessages.operations[job.operation as keyof typeof historyMessages.operations] ?? job.operation;
                    const stLabel = historyMessages.statuses[job.status as keyof typeof historyMessages.statuses] ?? job.status;
                    const cardClass = `history-card history-card-${job.status.toLowerCase()}`;

                    return (
                      <article className={cardClass} key={job.id}>
                        <div className="history-card-main">
                          <input
                            type="checkbox"
                            className="history-checkbox"
                            checked={selected.includes(job.id)}
                            aria-label={`${historyMessages.selectJob} ${opLabel}`}
                            onChange={(event) => setSelected((items) => event.target.checked ? [...items, job.id] : items.filter((id) => id !== job.id))}
                          />
                          <JobIcon operation={job.operation} status={job.status} />
                          <div className="history-card-body">
                            <div className="history-card-title-row">
                              <h3>{opLabel}</h3>
                              {isPinned && (
                                <span className="status-pill status-pill-peach" style={{ padding: '0.18rem 0.55rem', fontSize: '0.7rem' }}>
                                  <PinIcon size={12} />
                                  {historyMessages.pinnedBadge}
                                </span>
                              )}
                              <span className={statusPillClass(job.status)} style={{ padding: '0.18rem 0.6rem', fontSize: '0.7rem' }}>
                                <span className="status-pill-dot" aria-hidden="true" />
                                {stLabel}
                              </span>
                            </div>

                            <div className="history-card-meta">
                              <span className="history-meta-item">
                                <ClockIcon size={13} />
                                {relativeTimeLabel(job.queuedAt)}
                              </span>
                              <span aria-hidden="true">•</span>
                              <span>{historyMessages.fileCount(files.length)}</span>
                              {primaryFile && (
                                <>
                                  <span aria-hidden="true">•</span>
                                  <span style={{ maxWidth: '18rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={primaryFile.name}>
                                    {primaryFile.name}
                                  </span>
                                </>
                              )}
                              {retention !== null && (
                                <>
                                  <span aria-hidden="true">•</span>
                                  <span className={retention.tone === 'safe' ? 'history-meta-item history-meta-safe' : retention.tone === 'expired' ? 'history-meta-item history-meta-expired' : 'history-meta-item'}>
                                    {retention.text}
                                  </span>
                                </>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="history-card-actions">
                          {primaryFile !== undefined && job.status === 'COMPLETED' && (
                            <button className="button-quiet" type="button" onClick={() => void togglePin(primaryFile)}>
                              <PinIcon size={14} />
                              <span>{primaryFile.pinned ? historyMessages.unpin : historyMessages.pin}</span>
                            </button>
                          )}

                          {job.status === 'COMPLETED' && (
                            <Link className="button-primary" href={`/jobs/${encodeURIComponent(job.id)}`}>
                              <ExternalLinkIcon size={14} />
                              <span>{historyMessages.openResult}</span>
                            </Link>
                          )}

                          {(job.status === 'RUNNING' || job.status === 'QUEUED') && (
                            <Link className="button-secondary" href={`/jobs/${encodeURIComponent(job.id)}`}>
                              <EyeIcon size={14} />
                              <span>{historyMessages.monitor}</span>
                            </Link>
                          )}

                          {(job.status === 'FAILED' || job.status === 'CANCELLED') && (
                            <Link className="button-secondary" href={`/jobs/${encodeURIComponent(job.id)}`}>
                              <RefreshIcon size={14} />
                              <span>{historyMessages.retry}</span>
                            </Link>
                          )}

                          <button
                            className="icon-button icon-button-danger"
                            type="button"
                            aria-label={`${historyMessages.delete} ${opLabel}`}
                            title={historyMessages.delete}
                            onClick={() => requestRemove([job.id], primaryFile ? `${opLabel} · ${primaryFile.name}` : opLabel)}
                          >
                            <TrashIcon size={16} />
                          </button>
                        </div>
                      </article>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        )}

        {cursor && !loading && (
          <div className="history-load-more">
            <button className="button-secondary" type="button" onClick={() => void load(true, cursor)}>
              <ChevronDownIcon size={16} />
              <span>{historyMessages.loadMore}</span>
            </button>
          </div>
        )}
      </div>

      {selected.length > 0 && (
        <div className="bulk-action-bar" role="region" aria-label={historyMessages.deleteSelected}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem' }}>
            <span className="bulk-action-dot" aria-hidden="true" />
            {historyMessages.selectedCount(selected.length)}
          </span>
          <span aria-hidden="true" style={{ color: 'var(--border-strong)' }}>•</span>
          <button
            className="button-quiet button-danger-ghost"
            type="button"
            onClick={() => requestRemove(selected, historyMessages.selectedCount(selected.length))}
          >
            <TrashIcon size={15} />
            <span>{historyMessages.deleteSelectedShort}</span>
          </button>
        </div>
      )}

      <ConfirmDialog
        open={deleteTarget !== null}
        title={deleteTarget === null || deleteTarget.jobIds.length === 1
          ? historyMessages.deleteConfirmTitle
          : historyMessages.bulkDeleteConfirmTitle(deleteTarget.jobIds.length)}
        description={deleteTarget === null || deleteTarget.jobIds.length === 1
          ? historyMessages.deleteConfirm
          : historyMessages.bulkDeleteConfirm}
        detail={deleteTarget?.label}
        confirmLabel={historyMessages.delete}
        cancelLabel={historyMessages.cancelDelete}
        busy={deleting}
        busyLabel={historyMessages.deleting}
        tone="danger"
        onConfirm={() => void confirmRemove()}
        onCancel={() => { if (!deleting) setDeleteTarget(null); }}
      />
    </AppShell>
  );
}
