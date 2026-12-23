'use client';

import { useCallback, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';

import type { ToolDefinition } from '@berkasly/core';
import Dropzone, { type UploadedFile } from '../upload/Dropzone';
import OptionsForm from './OptionsForm';
import PageOrderEditor, { type PageOrder } from './PageOrderEditor';
import { messages } from '../../messages/id';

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

export default function ToolPage({ tool }: Readonly<{ tool: ToolDefinition }>) {
  const router = useRouter();
  const [uploadedFiles, setUploadedFiles] = useState<UploadedFile[]>([]);
  const [options, setOptions] = useState<Record<string, unknown>>(() => initialOptions(tool));
  const [secret, setSecret] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pageOrderReady, setPageOrderReady] = useState(false);
  const onUploadedFilesChange = useCallback((files: UploadedFile[]) => {
    setUploadedFiles(files);
    if (tool.operation === 'pdf.reorder') setPageOrderReady(false);
  }, [tool.operation]);
  const onPageOrderChange = useCallback((pages: PageOrder[]) => {
    setOptions((current) => ({ ...current, pages }));
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (uploadedFiles.length === 0 || submitting || (tool.operation === 'pdf.reorder' && !pageOrderReady)) return;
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
        body: JSON.stringify({ operation: tool.operation, inputFileIds: uploadedFiles.map((file) => file.id), options, ...(['pdf.protect', 'pdf.unlock'].includes(tool.operation) ? { secret } : {}) })
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new Error(errorMessage(payload, messages.tool.submitFailed));
      if (typeof payload !== 'object' || payload === null || !('id' in payload) || typeof payload.id !== 'string') throw new Error(messages.tool.submitFailed);
      router.push(`/jobs/${encodeURIComponent(payload.id)}`);
    } catch (caught: unknown) {
      setError(caught instanceof Error ? caught.message : messages.tool.submitFailed);
      setSubmitting(false);
    }
  }

  const totalBytes = uploadedFiles.reduce((total, file) => total + file.sizeBytes, 0);
  const canSubmit = uploadedFiles.length > 0 && !submitting && (tool.operation !== 'pdf.reorder' || pageOrderReady)
    && (!['pdf.protect', 'pdf.unlock'].includes(tool.operation) || secret.length > 0);
  const uploadHint = messages.tool.uploadHint(tool.maxUploadMb, tool.maxFiles);
  const resizePreviews = tool.operation === 'image.resize'
    ? uploadedFiles.map((file) => ({ file, dimensions: resizePreview(options, file) }))
    : [];
  const pdfTargetPreset = typeof options.targetBytes === 'number' && [100_000, 200_000, 500_000, 1_000_000, 2_000_000].includes(options.targetBytes)
    ? options.targetBytes
    : 'custom';

  return (
    <>
      <section className="tool-header" aria-labelledby="tool-title">
        <p className="eyebrow">{messages.tool.eyebrow}</p>
        <h1 id="tool-title">{tool.title}</h1>
        <p className="hero-description">{tool.description}</p>
        <dl className="tool-limits">
          <div><dt>{messages.tool.formatsLabel}</dt><dd>{tool.extensions.join(', ')}</dd></div>
          <div><dt>{messages.tool.maxSizeLabel}</dt><dd>{messages.tool.maxSize(tool.maxUploadMb)}</dd></div>
          <div><dt>{messages.tool.maxFilesLabel}</dt><dd>{tool.maxFiles}</dd></div>
        </dl>
      </section>

      <form className="tool-workspace" onSubmit={(event) => void submit(event)}>
        <section className="tool-upload-panel" aria-labelledby="tool-upload-title">
          <div className="section-heading">
            <div><h2 id="tool-upload-title">{messages.tool.uploadTitle}</h2><p>{messages.tool.uploadDescription}</p></div>
            <span className="section-kicker" aria-hidden="true">01</span>
          </div>
          <Dropzone
            acceptedMime={tool.accepts}
            acceptedExtensions={tool.extensions}
            maxFiles={tool.maxFiles}
            maxBytes={tool.maxUploadMb * 1024 * 1024}
            hint={uploadHint}
            onUploadedFilesChange={onUploadedFilesChange}
            reorderable={tool.operation === 'pdf.merge'}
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
          <div className="section-heading"><div><p className="eyebrow">{messages.tool.optionsEyebrow}</p><h2 id="tool-options-title">{messages.tool.optionsTitle}</h2></div><span className="section-kicker" aria-hidden="true">02</span></div>
          {tool.slug === 'compress-pdf-target-size' && (
            <section className="tool-advisory" aria-labelledby="pdf-target-presets-title">
              <strong id="pdf-target-presets-title">{messages.tool.pdfTargetPresetTitle}</strong>
              <select
                aria-label={messages.tool.pdfTargetPresetLabel}
                value={String(pdfTargetPreset)}
                disabled={submitting}
                onChange={(event) => {
                  const value = event.target.value;
                  setOptions((current) => ({ ...current, targetBytes: value === 'custom' ? undefined : Number(value) }));
                }}
              >
                <option value="100000">{messages.tool.pdfTargetPresets.kb100}</option>
                <option value="200000">{messages.tool.pdfTargetPresets.kb200}</option>
                <option value="500000">{messages.tool.pdfTargetPresets.kb500}</option>
                <option value="1000000">{messages.tool.pdfTargetPresets.mb1}</option>
                <option value="2000000">{messages.tool.pdfTargetPresets.mb2}</option>
                <option value="custom">{messages.tool.pdfTargetPresets.custom}</option>
              </select>
            </section>
          )}
          {tool.operation !== 'pdf.reorder' && <OptionsForm schema={tool.options} value={options} onChange={setOptions} disabled={submitting} />}
          {['pdf.protect', 'pdf.unlock'].includes(tool.operation) && (
            <label className="option-field">
              <span>{messages.tool.secretLabel}</span>
              <input type="password" autoComplete="new-password" value={secret} required disabled={submitting} onChange={(event) => setSecret(event.target.value)} />
              <small>{messages.tool.secretDescription}</small>
            </label>
          )}
          {tool.operation === 'image.resize' && (
            <section className="resize-preview" aria-labelledby="resize-preview-title">
              <h3 id="resize-preview-title">{messages.tool.resizePreviewTitle}</h3>
              {resizePreviews.length === 0 ? (
                <p className="tool-muted">{messages.tool.resizePreviewEmpty}</p>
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
          <div className="tool-summary" role="status" aria-live="polite">
            <strong>{messages.tool.selectedFiles(uploadedFiles.length)}</strong>
            <span>{totalBytes > 0 ? formatBytes(totalBytes) : messages.tool.noFileSelected}</span>
          </div>
          <button className="button-primary tool-submit" type="submit" disabled={!canSubmit}>
            {submitting ? messages.tool.processing : messages.tool.process}
          </button>
          {error !== null && <p className="tool-error" role="alert">{error}</p>}
        </aside>
      </form>
    </>
  );
}
