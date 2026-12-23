'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';

import type { FileDto } from '../../lib/files/service.js';
import type { JobDto } from '../../lib/jobs/service.js';
import { messages } from '../../messages/id';
import OfficeComparison from './OfficeComparison';
import BeforeAfterSlider from './BeforeAfterSlider';
import ImageViewer from './ImageViewer';
import PdfViewer from './PdfViewer';
import { isTerminal, pollDelay, STAGE_LABELS, STATUS_LABELS } from './job-state';

const jobMessages = messages.job;

type WorkspaceState = 'loading' | 'error' | 'ready';

type JobAction = 'cancel' | 'retry';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return jobMessages.units.bytes(bytes);
  if (bytes < 1024 * 1024) return jobMessages.units.kilobytes((bytes / 1024).toLocaleString('id-ID', { maximumFractionDigits: 1 }));
  if (bytes < 1024 * 1024 * 1024) return jobMessages.units.megabytes((bytes / (1024 * 1024)).toLocaleString('id-ID', { maximumFractionDigits: 1 }));
  return jobMessages.units.gigabytes((bytes / (1024 * 1024 * 1024)).toLocaleString('id-ID', { maximumFractionDigits: 1 }));
}

function formatDuration(milliseconds: number): string {
  const seconds = Math.max(0, Math.round(milliseconds / 1000));
  if (seconds < 60) return jobMessages.units.seconds(seconds);
  const minutes = Math.floor(seconds / 60);
  const remaining = seconds % 60;
  return remaining === 0 ? jobMessages.units.minutes(minutes) : jobMessages.units.minutesWithSeconds(minutes, remaining);
}

function errorMessage(payload: unknown, fallback: string): string {
  if (typeof payload === 'object' && payload !== null && 'error' in payload) {
    const error = payload.error;
    if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string') return error.message;
  }
  return fallback;
}

function totalSize(files: FileDto[]): number {
  return files.reduce((total, file) => total + file.sizeBytes, 0);
}

function warningFileId(warning: JobDto['warnings'][number]): string | undefined {
  if (typeof warning.details !== 'object' || warning.details === null || Array.isArray(warning.details)) return undefined;
  const fileId = (warning.details as Record<string, unknown>).fileId;
  return typeof fileId === 'string' ? fileId : undefined;
}

function warningFileName(warning: JobDto['warnings'][number]): string | undefined {
  if (typeof warning.details !== 'object' || warning.details === null || Array.isArray(warning.details)) return undefined;
  const fileName = (warning.details as Record<string, unknown>).fileName;
  return typeof fileName === 'string' ? fileName : undefined;
}

function fileStatus(file: FileDto, job: JobDto): 'completed' | 'failed' | 'pending' {
  const failed = job.warnings.some((warning) => warning.code === 'FILE_FAILED'
    && (warningFileId(warning) === file.id || warningFileName(warning) === file.name));
  if (failed) return 'failed';
  if (job.status === 'COMPLETED' && job.outputs.length > 0) return 'completed';
  return 'pending';
}

function progressStatus(file: FileDto, job: JobDto): 'processing' | 'completed' | 'failed' | 'pending' {
  const raw = job.metrics?.fileProgress;
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const item = parsed.find((value) => typeof value === 'object' && value !== null && !Array.isArray(value)
          && ((value as Record<string, unknown>).fileId === file.id || (value as Record<string, unknown>).name === file.name));
        const status = item && typeof item === 'object' ? (item as Record<string, unknown>).status : undefined;
        if (status === 'processing' || status === 'completed' || status === 'failed') return status;
      }
    } catch {
      // Ignore malformed progress metrics and retain the normal pending state.
    }
  }
  return fileStatus(file, job);
}

function suggestionFor(code: string | undefined): string {
  if (code === 'PASSWORD_PROTECTED') return jobMessages.suggestions.password;
  if (code === 'INVALID_PASSWORD') return jobMessages.suggestions.invalidPassword;
  if (code === 'SECRET_UNAVAILABLE') return jobMessages.suggestions.newPasswordJob;
  if (code === 'FILE_TOO_LARGE' || code === 'TOO_MANY_PAGES') return jobMessages.suggestions.smaller;
  if (code === 'ENGINE_UNAVAILABLE' || code === 'TIMEOUT') return jobMessages.suggestions.retryLater;
  return jobMessages.suggestions.generic;
}

function FileSummary({ file, kind }: Readonly<{ file: FileDto; kind: 'input' | 'output' | 'preview' }>) {
  return (
    <li className="job-file-item">
      <span className="job-file-icon" aria-hidden="true">{kind === 'preview' ? '◉' : kind === 'output' ? '↗' : '↘'}</span>
      <span className="job-file-name" title={file.name}>{file.name}</span>
      <span className="job-file-meta">{formatBytes(file.sizeBytes)}{file.pageCount === undefined ? '' : ` · ${jobMessages.pageCount(file.pageCount)}`}</span>
    </li>
  );
}

function WorkspaceSkeleton() {
  return <div className="job-state job-state-loading" role="status" aria-live="polite"><span className="skeleton skeleton-title" /><span className="skeleton skeleton-copy" /><span className="skeleton skeleton-copy skeleton-copy-short" /></div>;
}

export default function JobWorkspace({ jobId }: Readonly<{ jobId: string }>) {
  const router = useRouter();
  const [job, setJob] = useState<JobDto | null>(null);
  const [state, setState] = useState<WorkspaceState>('loading');
  const [error, setError] = useState<string | null>(null);
  const [action, setAction] = useState<JobAction | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    let pollCount = 0;
    let source: EventSource | undefined;
    let pollFallback = false;
    const controller = new AbortController();

    function schedulePoll(): void {
      if (!active) return;
      const delay = pollDelay(pollCount);
      pollCount += 1;
      timer = window.setTimeout(() => void load(), delay);
    }

    async function load(): Promise<void> {
      try {
        const response = await fetch(`/api/jobs/${encodeURIComponent(jobId)}`, { cache: 'no-store', signal: controller.signal });
        const payload: unknown = await response.json().catch(() => null);
        if (!response.ok) throw new Error(errorMessage(payload, jobMessages.loadFailed));
        if (typeof payload !== 'object' || payload === null || !('id' in payload) || typeof payload.id !== 'string') throw new Error(jobMessages.loadFailed);
        if (!active) return;
        const nextJob = payload as JobDto;
        setJob(nextJob);
        setState('ready');
        setError(null);
        if (!pollFallback && !isTerminal(nextJob.status) && source === undefined) startStream();
        if (!isTerminal(nextJob.status) && pollFallback) schedulePoll();
      } catch (caught: unknown) {
        if (!active || (caught instanceof DOMException && caught.name === 'AbortError')) return;
        setState('error');
        setError(caught instanceof Error ? caught.message : jobMessages.loadFailed);
      }
    }

    // SSE first; EventSource reconnects on its own. Any failure (proxy, 4xx) or
    // unexpected close before a terminal event falls back to polling.
    function startStream(): void {
      source = new EventSource(`/api/jobs/${encodeURIComponent(jobId)}/events`);
      source.addEventListener('job', (event: MessageEvent<string>) => {
        try {
          const payload: unknown = JSON.parse(event.data);
          if (typeof payload !== 'object' || payload === null || !('id' in payload) || typeof payload.id !== 'string') throw new Error(jobMessages.loadFailed);
          if (!active) return;
          setJob(payload as JobDto);
          setState('ready');
          setError(null);
        } catch { /* keep last good state */ }
      });
      source.addEventListener('end', () => {
        // Terminal or gone: refresh once over HTTP to confirm final state, then stop.
        source?.close();
        source = undefined;
        void load();
      });
      source.onerror = () => {
        source?.close();
        source = undefined;
        if (!active) return;
        pollFallback = true;
        schedulePoll();
      };
    }

    void load();
    return () => {
      active = false;
      controller.abort();
      if (timer !== undefined) window.clearTimeout(timer);
      source?.close();
    };
  }, [jobId, reloadKey]);

  async function csrfToken(): Promise<string> {
    const response = await fetch('/api/auth/me', { cache: 'no-store' });
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok || typeof payload !== 'object' || payload === null || !('csrfToken' in payload) || typeof payload.csrfToken !== 'string') {
      throw new Error(jobMessages.sessionError);
    }
    return payload.csrfToken;
  }

  async function runAction(kind: JobAction): Promise<void> {
    if (job === null || action !== null) return;
    setAction(kind);
    setError(null);
    try {
      const token = await csrfToken();
      const response = await fetch(`/api/jobs/${encodeURIComponent(job.id)}/${kind}`, {
        method: 'POST',
        headers: { 'X-CSRF-Token': token }
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new Error(errorMessage(payload, kind === 'cancel' ? jobMessages.cancelFailed : jobMessages.retryFailed));
      if (kind === 'retry') {
        if (typeof payload !== 'object' || payload === null || !('id' in payload) || typeof payload.id !== 'string') throw new Error(jobMessages.retryFailed);
        router.push(`/jobs/${encodeURIComponent(payload.id)}`);
      } else if (typeof payload === 'object' && payload !== null && 'id' in payload) {
        setJob(payload as JobDto);
      }
    } catch (caught: unknown) {
      setError(caught instanceof Error ? caught.message : jobMessages.actionFailed);
    } finally {
      setAction(null);
    }
  }

  const totals = useMemo(() => {
    const metricInputBytes = job?.metrics?.inputBytes;
    const metricOutputBytes = job?.metrics?.outputBytes;
    const metricDuration = job?.metrics?.durationMs;
    const inputBytes = typeof metricInputBytes === 'number' && Number.isFinite(metricInputBytes) ? metricInputBytes : totalSize(job?.inputs ?? []);
    const outputBytes = typeof metricOutputBytes === 'number' && Number.isFinite(metricOutputBytes) ? metricOutputBytes : totalSize(job?.outputs ?? []);
    const reduction = inputBytes > 0 && outputBytes > 0 ? Math.max(0, Math.round((1 - outputBytes / inputBytes) * 100)) : null;
    const started = job?.startedAt === undefined ? null : Date.parse(job.startedAt);
    const finished = job?.finishedAt === undefined ? Date.now() : Date.parse(job.finishedAt);
    const duration = typeof metricDuration === 'number' && Number.isFinite(metricDuration)
      ? formatDuration(metricDuration)
      : started === null || Number.isNaN(started) ? null : formatDuration(Math.max(0, finished - started));
    return { inputBytes, outputBytes, reduction, duration };
  }, [job]);

  const compressionMetrics = useMemo(() => {
    const attempts = job?.metrics?.attempts;
    const finalBytes = job?.metrics?.finalBytes;
    const strategy = job?.metrics?.strategy;
    if ((typeof attempts !== 'number' || !Number.isFinite(attempts))
      && (typeof finalBytes !== 'number' || !Number.isFinite(finalBytes))
      && typeof strategy !== 'string') return null;
    return {
      attempts: typeof attempts === 'number' && Number.isFinite(attempts) ? attempts : null,
      finalBytes: typeof finalBytes === 'number' && Number.isFinite(finalBytes) ? finalBytes : null,
      strategy: typeof strategy === 'string' ? strategy : null
    };
  }, [job]);

  if (state === 'loading' && job === null) return <WorkspaceSkeleton />;
  if (state === 'error' && job === null) {
    return <div className="job-state job-state-error" role="alert"><span className="state-icon" aria-hidden="true">!</span><h1>{jobMessages.errorTitle}</h1><p>{error ?? jobMessages.loadFailed}</p><button type="button" className="button-secondary" onClick={() => { setState('loading'); setError(null); setReloadKey((key) => key + 1); }}>{jobMessages.reload}</button></div>;
  }
  if (job === null) return null;

  const statusLabel = STATUS_LABELS[job.status] ?? job.status;
  const stageLabel = job.stage === null ? null : STAGE_LABELS[job.stage] ?? job.stage;
  const canCancel = job.status === 'QUEUED' || job.status === 'RUNNING';
  const canRetry = (job.status === 'FAILED' || job.status === 'CANCELLED') && job.operation !== 'pdf.protect' && job.operation !== 'pdf.unlock';
  const terminal = isTerminal(job.status);
  const pdfOutput = job.outputs.find((file) => file.mime === 'application/pdf');
  const imageOutput = job.outputs.find((file) => file.mime.startsWith('image/'));
  const imagePreviews = imageOutput === undefined ? [] : job.previews.filter((file) => file.mime.startsWith('image/'));
  const sourceInput = imageOutput?.sourceFileId === undefined ? undefined : job.inputs.find((file) => file.id === imageOutput.sourceFileId);
  const sourcePreview = sourceInput === undefined ? undefined : imagePreviews.find((file) => file.sourceFileId === sourceInput.id);
  const resultPreview = imageOutput === undefined ? undefined : imagePreviews.find((file) => file.sourceFileId === imageOutput.id);
  const imageArchivePreviews = job.operation === 'pdf.to_images'
    ? [...job.previews].filter((file) => file.mime.startsWith('image/')).sort((left, right) => left.name.localeCompare(right.name, 'en', { numeric: true }))
    : [];
  const officeOutput = job.outputs.find((file) => (job.operation === 'pdf.to_docx' && file.mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
    || (job.operation === 'pdf.to_xlsx' && file.mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'));
  const officePreview = officeOutput === undefined ? undefined : job.previews.find((file) => file.mime === 'application/pdf' && file.sourceFileId === officeOutput.id);
  const officeInput = job.inputs.find((file) => file.mime === 'application/pdf');
  const fidelityWarning = job.warnings.find((warning) => warning.code === 'FIDELITY_MAY_DIFFER');
  const hasOfficeComparison = job.status === 'COMPLETED' && officeOutput !== undefined && officePreview !== undefined && officeInput !== undefined;
  const otherWarnings = job.warnings.filter((warning) => !(hasOfficeComparison && warning.code === 'FIDELITY_MAY_DIFFER'));
  const officeComparisonMetrics = job.metrics ?? {};

  return (
    <div className="job-workspace">
      <section className="job-header" aria-labelledby="job-title">
        <p className="eyebrow">{jobMessages.eyebrow}</p>
        <div className="job-title-row"><div><h1 id="job-title">{jobMessages.title}</h1><p className="hero-description">{jobMessages.operation(job.operation)}</p></div><span className={`job-status job-status-${job.status.toLowerCase()}`}>{statusLabel}</span></div>
      </section>

      <section className="job-status-panel" role="status" aria-live="polite" aria-labelledby="job-status-title">
        <div><h2 id="job-status-title">{terminal ? jobMessages.resultTitle : jobMessages.progressTitle}</h2><p>{stageLabel ?? (job.status === 'QUEUED' ? jobMessages.queuedDescription : statusLabel)}</p></div>
        {canCancel && <button type="button" className="button-secondary" disabled={action !== null} onClick={() => void runAction('cancel')}>{action === 'cancel' ? jobMessages.cancelling : jobMessages.cancel}</button>}
      </section>

      {error !== null && <p className="job-inline-error" role="alert">{error} <button type="button" className="job-inline-retry" onClick={() => { setState('loading'); setError(null); setReloadKey((key) => key + 1); }}>{jobMessages.reload}</button></p>}
      {otherWarnings.length > 0 && <section className="job-warning-panel" aria-labelledby="job-warning-title"><h2 id="job-warning-title">{jobMessages.warningTitle}</h2><ul>{otherWarnings.map((warning) => <li key={`${warning.code}-${warning.message}`}><strong>{warning.message}</strong></li>)}</ul></section>}

      <section className="job-summary-grid" aria-label={jobMessages.summaryTitle}>
        <article className="job-summary-card"><span>{jobMessages.sizeSummary}</span><strong>{totals.outputBytes === 0 ? `${formatBytes(totals.inputBytes)} → ${jobMessages.notAvailable}` : `${formatBytes(totals.inputBytes)} → ${formatBytes(totals.outputBytes)}`}</strong></article>
        <article className="job-summary-card"><span>{jobMessages.reduction}</span><strong>{totals.reduction === null ? jobMessages.notAvailable : `${totals.reduction}%`}</strong></article>
        <article className="job-summary-card"><span>{jobMessages.duration}</span><strong>{totals.duration ?? jobMessages.notAvailable}</strong></article>
        {compressionMetrics !== null && <article className="job-summary-card"><span>{jobMessages.compressionMetrics}</span><strong>{compressionMetrics.attempts === null ? '' : `${jobMessages.attempts(compressionMetrics.attempts)} · `}{compressionMetrics.finalBytes === null ? '' : `${jobMessages.finalBytes}: ${formatBytes(compressionMetrics.finalBytes)} · `}{compressionMetrics.strategy ?? jobMessages.notAvailable}</strong></article>}
      </section>

      <div className="job-content-grid">
        <section className="job-files-panel" aria-labelledby="job-input-title"><div className="section-heading"><div><p className="eyebrow">{jobMessages.sourceEyebrow}</p><h2 id="job-input-title">{jobMessages.sourceTitle}</h2></div></div><ul className="job-file-list">{job.inputs.map((file) => <FileSummary key={file.id} file={file} kind="input" />)}</ul></section>
        <section className="job-files-panel" aria-labelledby="job-output-title"><div className="section-heading"><div><p className="eyebrow">{jobMessages.resultEyebrow}</p><h2 id="job-output-title">{jobMessages.resultFilesTitle}</h2></div></div><h3 className="job-subheading">{jobMessages.fileProgressTitle}</h3><p className="tool-muted">{jobMessages.fileProgressCount(job.inputs.filter((file) => progressStatus(file, job) === 'completed').length, job.inputs.length)}</p><ul className="job-file-status-list">{job.inputs.map((file) => { const status = progressStatus(file, job); return <li className="job-file-status-item" key={file.id}><span className="job-file-name" title={file.name}>{file.name}</span><span className={`job-file-status job-file-status-${status}`}>{jobMessages.fileProgressStatus[status]}</span></li>; })}</ul>{job.outputs.length === 0 ? <p className="tool-muted">{jobMessages.noOutputs}</p> : <ul className="job-file-list">{job.outputs.map((file) => <FileSummary key={file.id} file={file} kind="output" />)}</ul>}{job.previews.length > 0 && <><h3 className="job-subheading">{jobMessages.previewTitle}</h3><ul className="job-file-list">{job.previews.map((file) => <FileSummary key={file.id} file={file} kind="preview" />)}</ul></>}</section>
      </div>

      {job.status === 'COMPLETED' && pdfOutput !== undefined && (
        <PdfViewer
          fileUrl={`/api/files/${encodeURIComponent(pdfOutput.id)}/preview`}
          fileName={pdfOutput.name}
          pageCount={pdfOutput.pageCount}
        />
      )}

      {hasOfficeComparison && officeOutput !== undefined && officePreview !== undefined && officeInput !== undefined && (job.operation === 'pdf.to_docx' || job.operation === 'pdf.to_xlsx') && (
        <OfficeComparison
          input={officeInput}
          output={officeOutput}
          preview={officePreview}
          operation={job.operation}
          sourcePageCount={typeof officeComparisonMetrics.sourcePageCount === 'number' ? officeComparisonMetrics.sourcePageCount : undefined}
          resultPageCount={typeof officeComparisonMetrics.resultPageCount === 'number' ? officeComparisonMetrics.resultPageCount : officePreview.pageCount}
          sourceRuledTableCount={typeof officeComparisonMetrics.sourceRuledTableCount === 'number' ? officeComparisonMetrics.sourceRuledTableCount : undefined}
          resultItemCount={typeof officeComparisonMetrics.docxTableCount === 'number' ? officeComparisonMetrics.docxTableCount : typeof officeComparisonMetrics.xlsxSheetCount === 'number' ? officeComparisonMetrics.xlsxSheetCount : undefined}
          fidelityWarning={fidelityWarning?.message ?? jobMessages.officeComparison.fidelityWarning}
        />
      )}

      {job.status === 'COMPLETED' && imageOutput !== undefined && resultPreview !== undefined && (
        <ImageViewer
          fileUrl={`/api/files/${encodeURIComponent(resultPreview.id)}/preview`}
          fileName={imageOutput.name}
          mime={imageOutput.mime}
          width={imageOutput.width}
          height={imageOutput.height}
          alt={jobMessages.imageViewer.resultAlt(imageOutput.name)}
        />
      )}

      {job.status === 'COMPLETED' && imageOutput !== undefined && sourcePreview !== undefined && resultPreview !== undefined && (
        <BeforeAfterSlider
          original={{ url: `/api/files/${encodeURIComponent(sourcePreview.id)}/preview`, name: sourceInput?.name ?? jobMessages.imageViewer.originalLabel, mime: sourceInput?.mime ?? sourcePreview.mime, width: sourcePreview.width, height: sourcePreview.height, alt: jobMessages.imageViewer.originalAlt }}
          result={{ url: `/api/files/${encodeURIComponent(resultPreview.id)}/preview`, name: imageOutput.name, mime: imageOutput.mime, width: imageOutput.width, height: imageOutput.height, alt: jobMessages.imageViewer.resultAlt(imageOutput.name) }}
        />
      )}

      {(job.status === 'FAILED' || job.status === 'CANCELLED') && (
        <section className="job-failure-panel" role="alert" aria-labelledby="job-failure-title">
          <h2 id="job-failure-title">{jobMessages.failureTitle}</h2>
          <p>{job.error?.message ?? statusLabel}</p>
          <p className="tool-muted">{suggestionFor(job.error?.code)}</p>
          {canRetry && <button type="button" className="button-primary job-retry" disabled={action !== null} onClick={() => void runAction('retry')}>{action === 'retry' ? jobMessages.retrying : jobMessages.retry}</button>}
        </section>
      )}
      {job.status === 'COMPLETED' && job.outputs.length > 0 && <div className="job-next-step"><a className="button-primary job-archive-link" href={`/api/jobs/${encodeURIComponent(job.id)}/archive`}>{jobMessages.downloadArchive}</a><Link href="/">{jobMessages.backHome}</Link></div>}
    </div>
  );
}
