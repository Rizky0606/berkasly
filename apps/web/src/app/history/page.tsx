'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';

import AppShell from '../../components/layout/AppShell';
import { messages } from '../../messages/id';

type FileDto = { id: string; pinned: boolean; expiresAt: string | null; name: string };
type Job = { id: string; operation: string; status: string; queuedAt: string; inputs: FileDto[]; outputs: FileDto[]; previews: FileDto[] };
const statuses = ['QUEUED', 'RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED'] as const;
const operations = Object.keys(messages.history.operations) as Array<keyof typeof messages.history.operations>;

function retention(file: FileDto): string {
  if (file.pinned || file.expiresAt === null) return messages.history.noExpiry;
  const remaining = new Date(file.expiresAt).getTime() - Date.now();
  if (remaining <= 0) return messages.history.expired;
  const hours = Math.ceil(remaining / 3_600_000);
  return `${messages.history.retention}: ${hours < 24 ? `${hours} jam` : `${Math.ceil(hours / 24)} hari`}`;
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

  const load = useCallback(async (next = false, nextCursor?: string | null) => {
    setLoading(true); setError(false);
    const query = new URLSearchParams({ limit: '20' });
    if (status) query.set('status', status);
    if (operation) query.set('operation', operation);
    if (next && nextCursor) query.set('cursor', nextCursor);
    try {
      const response = await fetch(`/api/jobs?${query.toString()}`);
      if (!response.ok) throw new Error('request failed');
      const result = await response.json() as { jobs: Job[]; nextCursor: string | null };
      setJobs((previous) => next ? [...previous, ...result.jobs] : result.jobs);
      setCursor(result.nextCursor);
      setSelected([]);
    } catch { setError(true); } finally { setLoading(false); }
  }, [operation, status]);

  useEffect(() => { void load(); }, [load]);

  async function csrfToken(): Promise<string> {
    const response = await fetch('/api/auth/me', { cache: 'no-store' });
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok || typeof payload !== 'object' || payload === null || !('csrfToken' in payload) || typeof payload.csrfToken !== 'string') throw new Error(historyMessages.errorDescription);
    return payload.csrfToken;
  }
  const pin = async (file: FileDto) => {
    try {
      const token = await csrfToken();
      const response = await fetch(`/api/files/${file.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token }, body: JSON.stringify({ pinned: !file.pinned }) });
      if (!response.ok) throw new Error(historyMessages.errorDescription);
      const updated = await response.json() as FileDto;
      setJobs((items) => items.map((job) => ({ ...job, inputs: job.inputs.map((item) => item.id === updated.id ? updated : item), outputs: job.outputs.map((item) => item.id === updated.id ? updated : item), previews: job.previews.map((item) => item.id === updated.id ? updated : item) })));
    } catch { setError(true); }
  };
  const remove = async (jobIds: string[]) => {
    if (!window.confirm(jobIds.length === 1 ? historyMessages.deleteConfirm : historyMessages.bulkDeleteConfirm)) return;
    try {
      const token = await csrfToken();
      const response = jobIds.length === 1
        ? await fetch(`/api/jobs/${jobIds[0]}`, { method: 'DELETE', headers: { 'X-CSRF-Token': token } })
        : await fetch('/api/jobs/bulk-delete', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token }, body: JSON.stringify({ jobIds }) });
      if (!response.ok) throw new Error(historyMessages.errorDescription);
      setJobs((items) => items.filter((job) => !jobIds.includes(job.id))); setSelected([]);
    } catch { setError(true); }
  };
  const hasSelected = useMemo(() => selected.length > 0, [selected]);

  return <AppShell>
    <section className="hero-section" aria-labelledby="history-title"><p className="eyebrow">{historyMessages.eyebrow}</p><h1 id="history-title">{historyMessages.title}</h1><p className="hero-description">{historyMessages.description}</p></section>
    <section className="catalog-section" aria-label={historyMessages.title}>
      <div className="history-filters">
        <label>{historyMessages.statusLabel}<select value={status} onChange={(event) => { setStatus(event.target.value); setCursor(null); }}><option value="">{historyMessages.allStatuses}</option>{statuses.map((value) => <option key={value} value={value}>{historyMessages.statuses[value]}</option>)}</select></label>
        <label>{historyMessages.operationLabel}<select value={operation} onChange={(event) => { setOperation(event.target.value); setCursor(null); }}><option value="">{historyMessages.allOperations}</option>{operations.map((value) => <option key={value} value={value}>{historyMessages.operations[value]}</option>)}</select></label>
        {hasSelected && <button className="button-secondary" type="button" onClick={() => void remove(selected)}>{historyMessages.deleteSelected} ({selected.length})</button>}
      </div>
      {loading && jobs.length === 0 && <p role="status">{historyMessages.loading}</p>}
      {error && <div className="catalog-state"><h2>{historyMessages.errorTitle}</h2><p>{historyMessages.errorDescription}</p><button className="button-secondary" type="button" onClick={() => void load()}>{historyMessages.retry}</button></div>}
      {!loading && !error && jobs.length === 0 && <div className="catalog-state"><span className="state-icon state-icon-soft" aria-hidden="true">◷</span><h2>{historyMessages.emptyTitle}</h2><p>{historyMessages.emptyDescription}</p><Link className="button-secondary" href="/">{historyMessages.backHome}</Link></div>}
      <div className="history-list">{jobs.map((job) => { const files = [...job.inputs, ...job.outputs, ...job.previews]; return <article className="history-card" key={job.id}>
        <div className="history-card-header"><label><input type="checkbox" checked={selected.includes(job.id)} aria-label={historyMessages.selectJob} onChange={(event) => setSelected((items) => event.target.checked ? [...items, job.id] : items.filter((id) => id !== job.id))} /> <strong>{historyMessages.operations[job.operation as keyof typeof historyMessages.operations] ?? job.operation}</strong></label><span>{historyMessages.statuses[job.status as keyof typeof historyMessages.statuses] ?? job.status}</span></div>
        <p className="muted-text">{new Date(job.queuedAt).toLocaleString('id-ID')}</p><ul>{files.map((file) => <li key={file.id}><span>{file.name} · {retention(file)}</span><button className="button-quiet" type="button" onClick={() => void pin(file)}>{file.pinned ? historyMessages.unpin : historyMessages.pin}</button></li>)}</ul>
        <button className="button-quiet" type="button" onClick={() => void remove([job.id])}>{historyMessages.delete}</button>
      </article>; })}</div>
      {cursor && !loading && <button className="button-secondary" type="button" onClick={() => void load(true, cursor)}>{historyMessages.loadMore}</button>}
    </section>
  </AppShell>;
}
