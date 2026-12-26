'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';

import type { FileDto } from '../../lib/files/service.js';
import type { JobDto } from '../../lib/jobs/service.js';
import { errorGuidance } from '@berkasly/core';
import { messages } from '../../messages/id';
import {
  AlertCircleIcon,
  ArchiveIcon,
  ArrowLeftIcon,
  CheckIcon,
  ChevronDownIcon,
  ClockIcon,
  CompressIcon,
  DownloadIcon,
  FileDocIcon,
  FilePdfIcon,
  ImageIcon,
  RefreshIcon
} from '../ui/Icons';
import OfficeComparison from './OfficeComparison';
import BeforeAfterSlider from './BeforeAfterSlider';
import ImageViewer from './ImageViewer';
import PdfViewer from './PdfViewer';
import { isTerminal, pollDelay, STAGE_LABELS, STATUS_LABELS } from './job-state';

const jobMessages = messages.job;

type WorkspaceState = 'loading' | 'error' | 'ready';
type JobAction = 'cancel' | 'retry';

const STEPPER_ORDER = ['validating', 'processing', 'verifying', 'previewing'] as const;
const COMPRESSION_OPERATIONS = new Set(['pdf.compress', 'compress.target_size', 'image.compress']);
const LONG_RUNNING_SECONDS = 90;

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

function formatElapsedClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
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

function operationLabel(operation: string): string {
  return messages.history.operations[operation as keyof typeof messages.history.operations] ?? operation;
}

function statusPillClass(status: string): string {
  if (status === 'COMPLETED') return 'status-pill status-pill-teal';
  if (status === 'FAILED' || status === 'CANCELLED') return 'status-pill status-pill-error';
  return 'status-pill status-pill-peach';
}

function stepState(stepKey: typeof STEPPER_ORDER[number], job: JobDto): 'done' | 'active' | 'failed' | 'pending' {
  if (job.status === 'COMPLETED') return 'done';
  const stageIndex = job.stage === null ? -1 : STEPPER_ORDER.indexOf(job.stage.toLowerCase() as typeof STEPPER_ORDER[number]);
  const index = STEPPER_ORDER.indexOf(stepKey);
  if (job.status === 'FAILED' || job.status === 'CANCELLED') {
    if (stageIndex > index) return 'done';
    if (stageIndex === index || (stageIndex === -1 && index === 0)) return 'failed';
    return 'pending';
  }
  if (job.status === 'QUEUED') return index === 0 ? 'pending' : 'pending';
  if (stageIndex > index) return 'done';
  if (stageIndex === index || (stageIndex === -1 && index === 1)) return 'active';
  return 'pending';
}

function OutputFileIcon({ mime }: Readonly<{ mime: string }>) {
  if (mime === 'application/pdf') return <span className="icon-box icon-box-sm icon-box-peach"><FilePdfIcon size={18} /></span>;
  if (mime.startsWith('image/')) return <span className="icon-box icon-box-sm icon-box-terra"><ImageIcon size={18} /></span>;
  return <span className="icon-box icon-box-sm icon-box-teal"><FileDocIcon size={18} /></span>;
}

function WorkspaceSkeleton() {
  return (
    <div className="job-state" role="status" aria-live="polite">
      <span className="skeleton skeleton-title" />
      <span className="skeleton skeleton-copy" />
      <span className="skeleton skeleton-copy skeleton-copy-short" />
    </div>
  );
}

export function JobWarning({ warning }: Readonly<{ warning: JobDto['warnings'][number] }>) {
  const isFileFailure = warning.code === 'FILE_FAILED'
    && warning.suggestedAction !== undefined
    && warning.retrySafety !== undefined
    && warning.retrySafetyMessage !== undefined;
  return (
    <>
      {isFileFailure && <p className="tool-muted">File: {warningFileName(warning)}</p>}
      <strong>{warning.message}</strong>
      {isFileFailure && (
        <>
          <p className="tool-muted">{warning.suggestedAction}</p>
          <p className="tool-muted"><strong>{jobMessages.retrySafety} ({warning.retrySafety}):</strong> {warning.retrySafetyMessage}</p>
        </>
      )}
    </>
  );
}

export function JobFailureGuidance({ error }: Readonly<{ error: NonNullable<JobDto['error']> }>) {
  return (
    <>
      <p>{error.message}</p>
      <p className="tool-muted">{error.suggestedAction}</p>
      <p className="tool-muted"><strong>{jobMessages.retrySafety} ({error.retrySafety}):</strong> {error.retrySafetyMessage}</p>
      <p className="tool-muted">{jobMessages.manualRetryHint}</p>
    </>
  );
}

export default function JobWorkspace({ jobId }: Readonly<{ jobId: string }>) {
  const router = useRouter();
  const [job, setJob] = useState<JobDto | null>(null);
  const [state, setState] = useState<WorkspaceState>('loading');
  const [error, setError] = useState<string | null>(null);
  const [action, setAction] = useState<JobAction | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [selectedOutputId, setSelectedOutputId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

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

  const activeJob = job !== null && !isTerminal(job.status);

  // Live 1-second ticker while a job is queued or running so users see clear activity.
  useEffect(() => {
    if (!activeJob) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [activeJob]);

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
    const reduction = inputBytes > 0 && outputBytes > 0 && outputBytes < inputBytes ? Math.round((1 - outputBytes / inputBytes) * 100) : null;
    const started = job?.startedAt === undefined ? null : Date.parse(job.startedAt);
    const finished = job?.finishedAt === undefined ? nowMs : Date.parse(job.finishedAt);
    const duration = typeof metricDuration === 'number' && Number.isFinite(metricDuration)
      ? formatDuration(metricDuration)
      : started === null || Number.isNaN(started) ? null : formatDuration(Math.max(0, finished - started));
    return { inputBytes, outputBytes, reduction, duration };
  }, [job, nowMs]);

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
    return (
      <div className="job-state job-state-error" role="alert">
        <span className="state-icon" aria-hidden="true">!</span>
        <h1>{jobMessages.errorTitle}</h1>
        <p>{error ?? jobMessages.loadFailed}</p>
        <button type="button" className="button-secondary" onClick={() => { setState('loading'); setError(null); setReloadKey((key) => key + 1); }}>
          {jobMessages.reload}
        </button>
      </div>
    );
  }
  if (job === null) return null;

  const statusLabel = STATUS_LABELS[job.status] ?? job.status;
  const stageLabel = job.stage === null ? null : STAGE_LABELS[job.stage] ?? job.stage;
  const canCancel = job.status === 'QUEUED' || job.status === 'RUNNING';
  const canRetry = (job.status === 'FAILED' || job.status === 'CANCELLED') && job.operation !== 'pdf.protect' && job.operation !== 'pdf.unlock';
  const shortId = job.id.slice(0, 8).toUpperCase();
  const isCompressionOp = COMPRESSION_OPERATIONS.has(job.operation);

  const startedRefMs = job.startedAt !== undefined ? Date.parse(job.startedAt) : Date.parse(job.queuedAt);
  const elapsedSeconds = Number.isNaN(startedRefMs) ? 0 : Math.max(0, Math.floor((nowMs - startedRefMs) / 1000));
  const completedInputs = job.inputs.filter((file) => progressStatus(file, job) === 'completed').length;
  const hasDeterminateProgress = job.inputs.length > 1 && completedInputs > 0 && job.status === 'RUNNING';
  const progressPercent = hasDeterminateProgress ? Math.min(99, Math.round((completedInputs / job.inputs.length) * 100)) : null;

  const pdfOutputs = job.outputs.filter((file) => file.mime === 'application/pdf');
  const activePdfOutput = pdfOutputs.find((file) => file.id === selectedOutputId) ?? pdfOutputs[0];
  const imageOutputs = job.outputs.filter((file) => file.mime.startsWith('image/'));
  const activeImageOutput = imageOutputs.find((file) => file.id === selectedOutputId) ?? imageOutputs[0];
  const imagePreviews = activeImageOutput === undefined ? [] : job.previews.filter((file) => file.mime.startsWith('image/'));
  const sourceInput = activeImageOutput?.sourceFileId === undefined ? undefined : job.inputs.find((file) => file.id === activeImageOutput.sourceFileId);
  const sourcePreview = sourceInput === undefined ? undefined : imagePreviews.find((file) => file.sourceFileId === sourceInput.id);
  const resultPreview = activeImageOutput === undefined ? undefined : imagePreviews.find((file) => file.sourceFileId === activeImageOutput.id);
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

  const hasSinglePreviewPane = job.status === 'COMPLETED' && !hasOfficeComparison && (
    activePdfOutput !== undefined
    || (activeImageOutput !== undefined && resultPreview !== undefined)
    || imageArchivePreviews.length > 0
  );

  const summaryHeadline = isCompressionOp && totals.reduction !== null
    ? `${totals.reduction}% ${jobMessages.smallerSuffix}`
    : totals.outputBytes > 0
      ? formatBytes(totals.outputBytes)
      : isTerminal(job.status)
        ? statusLabel
        : stageLabel ?? jobMessages.queuedDescription;

  const summaryLabel = isCompressionOp && totals.reduction !== null
    ? jobMessages.efficiencyLabel
    : totals.outputBytes > 0
      ? jobMessages.outputSizeLabel
      : jobMessages.summaryCardLabel;

  const headerAndActionsCard = (
    <section className="job-card" aria-labelledby="job-title">
      <div className="job-card-head">
        <div>
          <span className="job-card-eyebrow">{jobMessages.eyebrow}</span>
          <h1 id="job-title">#{shortId} — {operationLabel(job.operation)}</h1>
        </div>
        <span className={statusPillClass(job.status)} role="status" aria-live="polite">
          <span className={activeJob ? 'status-pill-dot status-pill-dot-pulse' : 'status-pill-dot'} aria-hidden="true" />
          {statusLabel}
        </span>
      </div>

      <div className="job-head-actions">
        <Link className="button-secondary" href="/">
          <ArrowLeftIcon size={16} />
          <span>{jobMessages.backHome}</span>
        </Link>
        {job.status === 'COMPLETED' && job.outputs.length > 0 && (
          <a className="button-primary" href={`/api/jobs/${encodeURIComponent(job.id)}/archive`}>
            <ArchiveIcon size={16} />
            <span>{jobMessages.downloadArchive}</span>
          </a>
        )}
        {canCancel && (
          <button
            type="button"
            className="button-secondary"
            disabled={action !== null}
            onClick={() => void runAction('cancel')}
          >
            {action === 'cancel' ? jobMessages.cancelling : jobMessages.cancel}
          </button>
        )}
      </div>
    </section>
  );

  const liveProgressCard = activeJob ? (
    <section
      className={elapsedSeconds >= LONG_RUNNING_SECONDS ? 'job-live-banner job-live-banner-slow' : 'job-live-banner'}
      aria-live="polite"
      aria-label={jobMessages.progressTitle}
    >
      <div className="job-live-top">
        <div className="job-live-title-wrap">
          <span className="job-spinner" aria-hidden="true" />
          <div>
            <h2>{job.status === 'QUEUED' ? jobMessages.queuedTitle : (stageLabel ?? jobMessages.progressTitle)}</h2>
            <p>{elapsedSeconds >= LONG_RUNNING_SECONDS ? jobMessages.runningLongHint : jobMessages.runningHint}</p>
          </div>
        </div>
        <span className="job-elapsed-badge">
          <ClockIcon size={13} />
          <span>{formatElapsedClock(elapsedSeconds)}</span>
        </span>
      </div>
      <div
        className="job-live-track"
        role="progressbar"
        aria-label={jobMessages.indeterminateProgress}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={progressPercent ?? undefined}
      >
        {progressPercent !== null ? (
          <div className="job-live-fill" style={{ width: `${progressPercent}%` }} />
        ) : (
          <div className="job-live-indeterminate" />
        )}
      </div>
      {hasDeterminateProgress && (
        <p className="job-live-sub">{jobMessages.fileProgressCount(completedInputs, job.inputs.length)} ({progressPercent}%)</p>
      )}
    </section>
  ) : null;

  const summaryCard = (
    <section className="job-savings-card" aria-label={jobMessages.summaryTitle}>
      <div className="job-savings-top">
        <div>
          <span className="job-savings-label">{summaryLabel}</span>
          <div className="job-savings-big">{summaryHeadline}</div>
        </div>
        <span className="icon-box icon-box-surface" aria-hidden="true">
          {isCompressionOp ? <CompressIcon size={20} /> : <FileDocIcon size={20} />}
        </span>
      </div>
      <div className="job-savings-meta">
        <div>
          <span>{jobMessages.sizeShortLabel}</span>
          <strong>{totals.outputBytes === 0 ? `${formatBytes(totals.inputBytes)} → ${jobMessages.notAvailable}` : `${formatBytes(totals.inputBytes)} → ${formatBytes(totals.outputBytes)}`}</strong>
        </div>
        <div>
          <span>{jobMessages.timeShortLabel}</span>
          <strong>{activeJob ? formatElapsedClock(elapsedSeconds) : (totals.duration ?? jobMessages.notAvailable)}</strong>
        </div>
        <div>
          <span>{jobMessages.profileShortLabel}</span>
          <strong>{compressionMetrics?.strategy ?? (compressionMetrics?.attempts ? jobMessages.attempts(compressionMetrics.attempts) : operationLabel(job.operation))}</strong>
        </div>
      </div>
    </section>
  );

  const stepperCard = (
    <section className="job-stepper" aria-label={jobMessages.progressTitle}>
      {STEPPER_ORDER.map((stepKey) => {
        const stateKind = stepState(stepKey, job);
        return (
          <div className={`stepper-item stepper-item-${stateKind}`} key={stepKey}>
            <span className="stepper-dot" aria-hidden="true">
              {stateKind === 'done'
                ? <CheckIcon size={13} />
                : stateKind === 'failed'
                  ? <AlertCircleIcon size={13} />
                  : STEPPER_ORDER.indexOf(stepKey) + 1}
            </span>
            <span className="stepper-label">{jobMessages.stepperLabels[stepKey]}</span>
          </div>
        );
      })}
    </section>
  );

  const filesCard = (
    <section className="job-card" aria-labelledby="job-output-title">
      <div className="job-results-header">
        <h2 id="job-output-title">{jobMessages.resultFilesTitle} ({job.outputs.length})</h2>
        {job.outputs.length > 0 && hasSinglePreviewPane && <span>{jobMessages.clickToPreview}</span>}
      </div>

      {job.outputs.length === 0 ? (
        <>
          <p className="tool-muted" style={{ margin: 0 }}>{jobMessages.noOutputs}</p>
          <ul className="job-file-status-list">
            {job.inputs.map((file) => {
              const fStatus = progressStatus(file, job);
              return (
                <li className="job-file-status-item" key={file.id}>
                  <span className="job-file-name" title={file.name}>{file.name}</span>
                  <span className={`job-file-status job-file-status-${fStatus}`}>{jobMessages.fileProgressStatus[fStatus]}</span>
                </li>
              );
            })}
          </ul>
        </>
      ) : (
        <ul className="job-result-list">
          {job.outputs.map((file) => {
            const isActive = hasSinglePreviewPane && ((activePdfOutput?.id === file.id) || (activeImageOutput?.id === file.id));
            const matchingInput = file.sourceFileId ? job.inputs.find((item) => item.id === file.sourceFileId) : undefined;
            const fileReduction = isCompressionOp && matchingInput && matchingInput.sizeBytes > 0 && file.sizeBytes > 0 && file.sizeBytes < matchingInput.sizeBytes
              ? Math.round((1 - file.sizeBytes / matchingInput.sizeBytes) * 100)
              : null;
            return (
              <li
                key={file.id}
                className={isActive ? 'job-result-item job-result-item-active' : 'job-result-item'}
                onClick={hasSinglePreviewPane ? () => setSelectedOutputId(file.id) : undefined}
              >
                <div className="job-result-left">
                  <OutputFileIcon mime={file.mime} />
                  <div className="job-result-info">
                    <p className="job-result-name" title={file.name}>{file.name}</p>
                    <div className="job-result-meta">
                      <span>{formatBytes(file.sizeBytes)}</span>
                      {fileReduction !== null && fileReduction > 0 && (
                        <span className="status-pill status-pill-teal" style={{ padding: '0.1rem 0.45rem', fontSize: '0.68rem' }}>
                          −{fileReduction}%
                        </span>
                      )}
                    </div>
                  </div>
                </div>
                <a
                  className="button-secondary"
                  style={{ minHeight: '2.15rem', padding: '0.3rem 0.7rem', fontSize: '0.78rem', flexShrink: 0 }}
                  href={`/api/files/${encodeURIComponent(file.id)}/download`}
                  onClick={(event) => event.stopPropagation()}
                >
                  <DownloadIcon size={14} />
                  <span>{jobMessages.download}</span>
                </a>
              </li>
            );
          })}
        </ul>
      )}

      <details className="job-source-details">
        <summary>
          <span>{jobMessages.sourceTitle} ({job.inputs.length})</span>
          <ChevronDownIcon size={17} className="details-chevron" />
        </summary>
        <ul className="job-source-list">
          {job.inputs.map((file) => (
            <li key={file.id}>
              <span title={file.name}>{file.name}</span>
              <span>{formatBytes(file.sizeBytes)}</span>
            </li>
          ))}
        </ul>
      </details>
    </section>
  );

  const failureGuidance = job.error ?? { code: 'INTERNAL', ...errorGuidance('INTERNAL') };

  const alertsBlock = (
    <>
      {error !== null && (
        <p className="job-inline-error" role="alert">
          {error}{' '}
          <button type="button" className="job-inline-retry" onClick={() => { setState('loading'); setError(null); setReloadKey((key) => key + 1); }}>
            {jobMessages.reload}
          </button>
        </p>
      )}
      {otherWarnings.length > 0 && (
        <section className="job-warning-panel" aria-labelledby="job-warning-title">
          <h2 id="job-warning-title">{jobMessages.warningTitle}</h2>
          <ul>
            {otherWarnings.map((warning) => (
              <li key={`${warning.code}-${warning.message}`}><JobWarning warning={warning} /></li>
            ))}
          </ul>
        </section>
      )}
      {(job.status === 'FAILED' || job.status === 'CANCELLED') && (
        <section className="job-failure-panel" role="alert" aria-labelledby="job-failure-title">
          <h2 id="job-failure-title">{jobMessages.failureTitle}</h2>
          {job.error === undefined
            ? <p>{statusLabel}</p>
            : <JobFailureGuidance error={failureGuidance} />}
          {canRetry && (
            <button type="button" className="button-primary job-retry" disabled={action !== null} onClick={() => void runAction('retry')}>
              <RefreshIcon size={16} />
              <span>{action === 'retry' ? jobMessages.retrying : jobMessages.retry}</span>
            </button>
          )}
        </section>
      )}
    </>
  );

  // For side-by-side OfficeComparison, put summary/files neatly on top and give the comparison panel FULL width.
  if (hasOfficeComparison && officeOutput !== undefined && officePreview !== undefined && officeInput !== undefined && (job.operation === 'pdf.to_docx' || job.operation === 'pdf.to_xlsx')) {
    return (
      <div className="job-comparison-layout">
        <div className="job-top-grid">
          <div className="job-left-pane">
            {headerAndActionsCard}
            {stepperCard}
          </div>
          <div className="job-left-pane">
            {summaryCard}
            {filesCard}
          </div>
        </div>
        {alertsBlock}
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
      </div>
    );
  }

  return (
    <div className={hasSinglePreviewPane ? 'job-studio-grid' : 'job-left-pane'} style={hasSinglePreviewPane ? undefined : { maxWidth: '50rem', margin: '0 auto' }}>
      <div className="job-left-pane">
        {headerAndActionsCard}
        {liveProgressCard}
        {alertsBlock}
        {summaryCard}
        {stepperCard}
        {filesCard}
      </div>

      {hasSinglePreviewPane && (
        <div className="job-right-pane">
          {job.status === 'COMPLETED' && activePdfOutput !== undefined && (
            <PdfViewer
              fileUrl={`/api/files/${encodeURIComponent(activePdfOutput.id)}/preview`}
              fileName={activePdfOutput.name}
              pageCount={activePdfOutput.pageCount}
            />
          )}

          {job.status === 'COMPLETED' && activeImageOutput !== undefined && resultPreview !== undefined && (
            <ImageViewer
              fileUrl={`/api/files/${encodeURIComponent(resultPreview.id)}/preview`}
              fileName={activeImageOutput.name}
              mime={activeImageOutput.mime}
              width={activeImageOutput.width}
              height={activeImageOutput.height}
              alt={jobMessages.imageViewer.resultAlt(activeImageOutput.name)}
            />
          )}

          {job.status === 'COMPLETED' && activeImageOutput !== undefined && sourcePreview !== undefined && resultPreview !== undefined && (
            <BeforeAfterSlider
              original={{ url: `/api/files/${encodeURIComponent(sourcePreview.id)}/preview`, name: sourceInput?.name ?? jobMessages.imageViewer.originalLabel, mime: sourceInput?.mime ?? sourcePreview.mime, width: sourcePreview.width, height: sourcePreview.height, alt: jobMessages.imageViewer.originalAlt }}
              result={{ url: `/api/files/${encodeURIComponent(resultPreview.id)}/preview`, name: activeImageOutput.name, mime: activeImageOutput.mime, width: activeImageOutput.width, height: activeImageOutput.height, alt: jobMessages.imageViewer.resultAlt(activeImageOutput.name) }}
            />
          )}

          {job.status === 'COMPLETED' && imageArchivePreviews.length > 0 && (
            <section className="job-card" aria-label={jobMessages.imageArchive.title}>
              <h2 style={{ fontSize: '1rem', marginBottom: '0.85rem' }}>{jobMessages.imageArchive.title}</h2>
              <ul className="job-preview-grid">
                {imageArchivePreviews.map((file, index) => (
                  <li className="job-preview-grid-item" key={file.id}>
                    <a href={`/api/files/${encodeURIComponent(file.id)}/preview`} target="_blank" rel="noreferrer">
                      <img src={`/api/files/${encodeURIComponent(file.id)}/preview`} alt={jobMessages.imageArchive.alt(index + 1)} loading="lazy" />
                    </a>
                    <span>{jobMessages.imageArchive.page(index + 1)}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
