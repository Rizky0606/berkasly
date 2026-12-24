'use client';

import Link from 'next/link';
import { useCallback, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';

import type { ToolDefinition } from '@berkasly/core';
import Dropzone, { type UploadedFile, type UploadItem } from '../upload/Dropzone';
import OptionsForm from './OptionsForm';
import PageOrderEditor, { type PageOrder } from './PageOrderEditor';
import {
  ArrowRightIcon,
  ChevronRightIcon,
  DatabaseIcon,
  FilePdfIcon,
  LayersIcon,
  SlidersIcon
} from '../ui/Icons';
import { messages } from '../../messages/id';
import ConfirmDialog from '../ui/ConfirmDialog';
import { useNavigationGuard } from '../ui/use-navigation-guard';

function initialOptions(tool: ToolDefinition): Record<string, unknown> {
  return Object.fromEntries(Object.entries(tool.options.properties).flatMap(([name, property]) => property.default === undefined ? [] : [[name, property.default]]));
}

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function errorMessage(payload: unknown, fallback: string): string {
  if (typeof payload === 'object' && payload !== null && 'error' in payload) {
    const error = payload.error;
    if (typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string' && error.code in messages.errors) return messages.errors[error.code as keyof typeof messages.errors];
    if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string') return error.message;
  }
  return fallback;
}

function resizePreview(options: Record<string, unknown>, file: UploadedFile): string | null {
  if (file.width === undefined || file.height === undefined) return null;
  const mode = options.mode;
  const preserve = options.preserveAspectRatio !== false;
  let width: number;
  let height: number;
  if (mode === 'percentage' && typeof options.percentage === 'number') {
    const scale = options.percentage / 100;
    width = Math.max(1, Math.round(file.width * scale));
    height = Math.max(1, Math.round(file.height * scale));
  } else if (mode === 'dimensions' && typeof options.width === 'number' && typeof options.height === 'number') {
    if (!preserve && options.width > 0 && options.height > 0) {
      width = Math.round(options.width);
      height = Math.round(options.height);
    } else if (options.fit === 'cover') {
      width = Math.round(options.width);
      height = Math.round(options.height);
    } else {
      const scale = Math.min(options.width / file.width, options.height / file.height);
      width = Math.max(1, Math.round(file.width * scale));
      height = Math.max(1, Math.round(file.height * scale));
    }
  } else if (mode === 'dimensions' && typeof options.width === 'number' && options.width > 0 && preserve) {
    width = Math.round(options.width);
    height = Math.max(1, Math.round(file.height * options.width / file.width));
  } else if (mode === 'dimensions' && typeof options.height === 'number' && options.height > 0 && preserve) {
    height = Math.round(options.height);
    width = Math.max(1, Math.round(file.width * options.height / file.height));
  } else {
    return null;
  }
  return `${file.width} × ${file.height} px → ${width} × ${height} px`;
}

const PDF_TARGET_PRESETS = [
  { value: 100_000, label: messages.tool.pdfTargetPresets.kb100 },
  { value: 200_000, label: messages.tool.pdfTargetPresets.kb200 },
  { value: 500_000, label: messages.tool.pdfTargetPresets.kb500 },
  { value: 1_000_000, label: messages.tool.pdfTargetPresets.mb1 },
  { value: 2_000_000, label: messages.tool.pdfTargetPresets.mb2 },
  { value: 'custom' as const, label: messages.tool.pdfTargetPresets.custom }
];

export default function ToolPage({ tool }: Readonly<{ tool: ToolDefinition }>) {
  const router = useRouter();
  const [uploadedFiles, setUploadedFiles] = useState<UploadedFile[]>([]);
  const [options, setOptions] = useState<Record<string, unknown>>(() => initialOptions(tool));
  const [secret, setSecret] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pageOrderReady, setPageOrderReady] = useState(false);
  const [redirectingToJob, setRedirectingToJob] = useState(false);
  const [uploadingFiles, setUploadingFiles] = useState(false);
  const [hasFailedUploads, setHasFailedUploads] = useState(false);
  const requiresSecret = tool.operation === 'pdf.protect' || tool.operation === 'pdf.unlock';
  const canSubmit = uploadedFiles.length > 0 && !uploadingFiles && !hasFailedUploads && !submitting
    && (tool.operation !== 'pdf.reorder' || pageOrderReady) && (!requiresSecret || secret.length > 0);
  const shouldGuardLeave = !redirectingToJob && (uploadingFiles || submitting || uploadedFiles.length > 0);
  const navigateTo = useCallback((href: string) => {
    router.push(href);
  }, [router]);
  const { pendingAction, confirmLeave, cancelLeave } = useNavigationGuard({
    active: shouldGuardLeave,
    onNavigate: navigateTo
  });
  const onUploadedFilesChange = useCallback((files: UploadedFile[]) => {
    setUploadedFiles(files);
    if (tool.operation === 'pdf.reorder') setPageOrderReady(false);
  }, [tool.operation]);
  const onUploadItemsChange = useCallback((items: UploadItem[]) => {
    setHasFailedUploads(items.some((item) => item.state === 'error'));
  }, []);
  const onPageOrderChange = useCallback((pages: PageOrder[]) => {
    setOptions((current) => ({ ...current, pages }));
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!canSubmit) return;
    setSubmitting(true);
    setError(null);
    try {
      const authResponse = await fetch('/api/auth/me');
      const authPayload: unknown = await authResponse.json().catch(() => null);
      if (!authResponse.ok || typeof authPayload !== 'object' || authPayload === null || !('csrfToken' in authPayload) || typeof authPayload.csrfToken !== 'string') {
        throw new Error(messages.tool.sessionError);
      }
      const response = await fetch('/api/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': authPayload.csrfToken },
        body: JSON.stringify({ operation: tool.operation, inputFileIds: uploadedFiles.map((file) => file.id), options, ...(requiresSecret ? { secret } : {}) })
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new Error(errorMessage(payload, messages.tool.submitFailed));
      if (typeof payload !== 'object' || payload === null || !('id' in payload) || typeof payload.id !== 'string') throw new Error(messages.tool.submitFailed);
      setRedirectingToJob(true);
      router.push(`/jobs/${encodeURIComponent(payload.id)}`);
    } catch (caught: unknown) {
      setError(caught instanceof Error ? caught.message : messages.tool.submitFailed);
      setSubmitting(false);
    }
  }

  const totalBytes = uploadedFiles.reduce((total, file) => total + file.sizeBytes, 0);
  const uploadHint = messages.tool.uploadHint(tool.maxUploadMb, tool.maxFiles);
  const resizePreviews = tool.operation === 'image.resize'
    ? uploadedFiles.map((file) => ({ file, dimensions: resizePreview(options, file) }))
    : [];
  const pdfTargetPreset = typeof options.targetBytes === 'number' && [100_000, 200_000, 500_000, 1_000_000, 2_000_000].includes(options.targetBytes)
    ? options.targetBytes
    : 'custom';
  const formatBadge = tool.extensions.slice(0, 4).map((ext) => ext.toUpperCase()).join(', ') + (tool.extensions.length > 4 ? '…' : '');

  return (
    <>
      <section className="tool-header" aria-labelledby="tool-title">
        <div>
          <nav className="breadcrumb" aria-label="Breadcrumb">
            <Link href="/#katalog-alat">{messages.tool.catalogBreadcrumb}</Link>
            <ChevronRightIcon size={13} />
            <Link href="/#katalog-alat">{messages.shell.categories[tool.category]}</Link>
            <ChevronRightIcon size={13} />
            <span className="breadcrumb-current">{tool.title}</span>
          </nav>
          <h1 id="tool-title">{tool.title}</h1>
          <p className="tool-header-desc">{tool.description}</p>
        </div>

        <div className="tool-spec-pills" aria-label={messages.tool.formatsLabel}>
          <span className="spec-pill spec-pill-accent">
            <FilePdfIcon size={14} />
            {formatBadge}
          </span>
          <span className="spec-pill">
            <DatabaseIcon size={14} />
            {messages.tool.maxSize(tool.maxUploadMb)}
          </span>
          <span className="spec-pill">
            <LayersIcon size={14} />
            {messages.tool.maxFilesBadge(tool.maxFiles)}
          </span>
        </div>
      </section>

      <form className="tool-workspace" onSubmit={(event) => void submit(event)}>
        <section className="tool-upload-stage" aria-label={messages.tool.uploadTitle}>
          <Dropzone
            variant="compact"
            acceptedMime={tool.accepts}
            acceptedExtensions={tool.extensions}
            maxFiles={tool.maxFiles}
            maxBytes={tool.maxUploadMb * 1024 * 1024}
            hint={uploadHint}
            onUploadedFilesChange={onUploadedFilesChange}
            onActiveUploadChange={setUploadingFiles}
            onItemsChange={onUploadItemsChange}
            reorderable={tool.operation === 'pdf.merge'}
            dropzoneTitle={messages.upload.choose}
            dropzoneSubtitle={messages.tool.dropzoneSubtitle}
          />
          {tool.operation === 'pdf.reorder' && uploadedFiles[0] !== undefined && (
            <PageOrderEditor
              fileId={uploadedFiles[0].id}
              fileName={uploadedFiles[0].name}
              disabled={submitting}
              onChange={onPageOrderChange}
              onReadyChange={setPageOrderReady}
            />
          )}
        </section>

        <aside className="tool-options-panel" aria-labelledby="tool-options-title">
          <div className="tool-options-header">
            <h2 id="tool-options-title">{messages.tool.optionsTitle}</h2>
            <span className="status-pill status-pill-teal">
              <SlidersIcon size={13} />
              {messages.tool.studioBadge}
            </span>
          </div>

          {tool.slug === 'compress-pdf-target-size' && (
            <div className="option-field" aria-labelledby="pdf-target-presets-title">
              <span id="pdf-target-presets-title">{messages.tool.pdfTargetPresetTitle}</span>
              <div className="target-pills" role="group" aria-label={messages.tool.pdfTargetPresetLabel}>
                {PDF_TARGET_PRESETS.map((preset) => {
                  const active = pdfTargetPreset === preset.value;
                  return (
                    <button
                      key={String(preset.value)}
                      type="button"
                      disabled={submitting}
                      className={active ? 'target-pill target-pill-active' : 'target-pill'}
                      onClick={() => setOptions((current) => ({ ...current, targetBytes: preset.value === 'custom' ? undefined : preset.value }))}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {tool.operation !== 'pdf.reorder' && (
            <OptionsForm schema={tool.options} value={options} onChange={setOptions} disabled={submitting} />
          )}

          {['pdf.protect', 'pdf.unlock'].includes(tool.operation) && (
            <div className="option-field">
              <label htmlFor="tool-secret-input">{messages.tool.secretLabel}</label>
              <input
                id="tool-secret-input"
                type="password"
                autoComplete="new-password"
                value={secret}
                required
                disabled={submitting}
                onChange={(event) => setSecret(event.target.value)}
              />
              <p className="option-description">{messages.tool.secretDescription}</p>
            </div>
          )}

          {tool.operation === 'image.resize' && (
            <section className="resize-preview" aria-labelledby="resize-preview-title">
              <h3 id="resize-preview-title">{messages.tool.resizePreviewTitle}</h3>
              {resizePreviews.length === 0 ? (
                <p className="tool-muted" style={{ margin: 0 }}>{messages.tool.resizePreviewEmpty}</p>
              ) : (
                <ul>
                  {resizePreviews.map(({ file, dimensions }) => (
                    <li key={file.id}><span>{file.name}</span><strong>{dimensions ?? messages.tool.resizePreviewUnavailable}</strong></li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {tool.operation === 'compress.target_size' && uploadedFiles.some((file) => file.mime === 'image/png') && (
            <section className="tool-advisory" role="note" aria-label={messages.tool.targetSizePngTitle}>
              <strong>{messages.tool.targetSizePngTitle}</strong>
              <p>{messages.tool.targetSizePngDescription}</p>
            </section>
          )}

          <div className="tool-summary-footer">
            <div className="tool-summary-line" role="status" aria-live="polite">
              {messages.tool.selectedFiles(uploadedFiles.length)}
              {totalBytes > 0 ? ` • Total ${formatBytes(totalBytes)}` : ''}
              {uploadingFiles && <div>{messages.tool.waitingForUploads}</div>}
              {hasFailedUploads && <div>{messages.tool.resolveFailedUploads}</div>}
            </div>
            <button className="button-primary tool-submit" type="submit" disabled={!canSubmit}>
              <span>{submitting ? messages.tool.processing : messages.tool.process}</span>
              {!submitting && <ArrowRightIcon size={17} />}
            </button>
            {error !== null && <p className="tool-error" role="alert">{error}</p>}
          </div>
        </aside>
      </form>

      <ConfirmDialog
        open={pendingAction !== null}
        tone="default"
        title={pendingAction?.type === 'reload' ? messages.tool.leaveGuard.reloadTitle : messages.tool.leaveGuard.navigateTitle}
        description={uploadingFiles ? messages.tool.leaveGuard.uploadingDescription : messages.tool.leaveGuard.unsentDescription}
        confirmLabel={pendingAction?.type === 'reload' ? messages.tool.leaveGuard.confirmReload : messages.tool.leaveGuard.confirmLeave}
        cancelLabel={messages.tool.leaveGuard.stay}
        onConfirm={confirmLeave}
        onCancel={cancelLeave}
      />
    </>
  );
}
