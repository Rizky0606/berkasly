'use client';

import { useEffect, useRef, useState, type ChangeEvent, type DragEvent, type KeyboardEvent } from 'react';

import { messages } from '../../messages/id';
import { useBeforeUnload } from '../ui/use-before-unload';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CheckCircleIcon,
  FileDocIcon,
  FilePdfIcon,
  ImageIcon,
  PlusIcon,
  TrashIcon,
  UploadCloudIcon
} from '../ui/Icons';

export type UploadState = 'pending' | 'uploading' | 'completed' | 'error';

export interface UploadedFile {
  id: string;
  name: string;
  mime: string;
  sizeBytes: number;
  width?: number;
  height?: number;
}

export interface UploadItem {
  key: string;
  file: File;
  state: UploadState;
  progress: number;
  id: string | null;
  error: string | null;
  width?: number;
  height?: number;
}

export interface DropzoneQueueActions {
  remove: (item: UploadItem) => void;
  retry: (item: UploadItem) => void;
}

interface FileDtoResponse { files: Array<{ id: string; name?: string; mime?: string; sizeBytes?: number }> }

async function readImageDimensions(file: File): Promise<{ width: number; height: number } | undefined> {
  if (!file.type.startsWith('image/')) return undefined;
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      const dimensions = { width: bitmap.width, height: bitmap.height };
      bitmap.close();
      return dimensions;
    } catch {
      // Some browsers cannot decode HEIF with createImageBitmap; upload remains valid.
    }
  }
  if (typeof URL.createObjectURL !== 'function') return undefined;
  const url = URL.createObjectURL(file);
  try {
    return await new Promise<{ width: number; height: number } | undefined>((resolve) => {
      const image = new Image();
      image.onload = () => resolve(image.naturalWidth > 0 && image.naturalHeight > 0
        ? { width: image.naturalWidth, height: image.naturalHeight }
        : undefined);
      image.onerror = () => resolve(undefined);
      image.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function fileExtensionLabel(name: string): string {
  const parts = name.split('.');
  return parts.length > 1 ? (parts.at(-1) ?? '').toUpperCase() : 'FILE';
}

function FileTypeIcon({ name, mime }: Readonly<{ name: string; mime: string }>) {
  const lower = name.toLowerCase();
  if (mime === 'application/pdf' || lower.endsWith('.pdf')) {
    return <span className="icon-box icon-box-sm icon-box-peach"><FilePdfIcon size={18} /></span>;
  }
  if (mime.startsWith('image/') || /\.(png|jpe?g|webp|heic|heif|gif|svg)$/i.test(lower)) {
    return <span className="icon-box icon-box-sm icon-box-terra"><ImageIcon size={18} /></span>;
  }
  return <span className="icon-box icon-box-sm icon-box-teal"><FileDocIcon size={18} /></span>;
}

export interface DropzoneProps {
  acceptedMime?: readonly string[];
  acceptedExtensions?: readonly string[];
  maxFiles?: number;
  maxBytes?: number;
  hint?: string;
  onUploadedFilesChange?: (files: UploadedFile[]) => void;
  onActiveUploadChange?: (active: boolean) => void;
  onItemsChange?: (items: UploadItem[], actions: DropzoneQueueActions) => void;
  reorderable?: boolean;
  variant?: 'default' | 'bento' | 'compact';
  hideList?: boolean;
  dropzoneTitle?: string;
  dropzoneSubtitle?: string;
}

const uploadMessages = messages.upload;
const DEFAULT_MAX_FILES = 10;
const DEFAULT_MAX_BYTES = 100 * 1024 * 1024;
const ACCEPTED_MIME: Record<string, true> = {
  'application/pdf': true, 'image/jpeg': true, 'image/png': true, 'image/webp': true, 'image/heif': true, 'image/gif': true,
  'application/zip': true, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': true,
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': true,
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': true, 'text/plain': true, 'text/html': true
};

function errorMessage(payload: unknown, fallback: string): string {
  if (typeof payload === 'object' && payload !== null && 'error' in payload) {
    const error = payload.error;
    if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string') {
      return error.message;
    }
  }
  return fallback;
}

function hasAcceptedMime(file: File, acceptedMime: readonly string[]): boolean {
  if (file.type === '') return true;
  return acceptedMime.some((mime) => mime === file.type || mime.split(';', 1)[0] === file.type);
}

function hasAcceptedExtension(file: File, acceptedExtensions: readonly string[]): boolean {
  if (acceptedExtensions.length === 0) return true;
  const name = file.name.toLowerCase();
  return acceptedExtensions.some((extension) => name.endsWith(extension.toLowerCase()));
}

function validClientFile(file: File, maxBytes: number, acceptedMime: readonly string[], acceptedExtensions: readonly string[]): boolean {
  return file.size > 0 && file.size <= maxBytes && hasAcceptedMime(file, acceptedMime) && hasAcceptedExtension(file, acceptedExtensions);
}

export default function Dropzone({
  acceptedMime = Object.keys(ACCEPTED_MIME),
  acceptedExtensions = [],
  maxFiles = DEFAULT_MAX_FILES,
  maxBytes = DEFAULT_MAX_BYTES,
  hint,
  onUploadedFilesChange,
  onActiveUploadChange,
  onItemsChange,
  reorderable = false,
  variant = 'default',
  hideList = false,
  dropzoneTitle,
  dropzoneSubtitle
}: Readonly<DropzoneProps>) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState<UploadItem[]>([]);
  const [csrfToken, setCsrfToken] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const hasActiveUpload = items.some((item) => item.state === 'uploading' || item.state === 'pending');
  useBeforeUnload(onActiveUploadChange === undefined && hasActiveUpload);

  useEffect(() => {
    if (onActiveUploadChange === undefined) return;
    onActiveUploadChange(hasActiveUpload);
  }, [hasActiveUpload, onActiveUploadChange]);

  useEffect(() => {
    if (onUploadedFilesChange === undefined) return;
    onUploadedFilesChange(items.flatMap((item): UploadedFile[] => item.state === 'completed' && item.id !== null ? [{
      id: item.id,
      name: item.file.name,
      mime: item.file.type,
      sizeBytes: item.file.size,
      ...(item.width === undefined || item.height === undefined ? {} : { width: item.width, height: item.height })
    }] : []));
  }, [items, onUploadedFilesChange]);

  function updateItem(key: string, update: Partial<UploadItem>): void {
    setItems((current) => current.map((item) => item.key === key ? { ...item, ...update } : item));
  }

  async function getCsrf(): Promise<string> {
    if (csrfToken !== null) return csrfToken;
    const response = await fetch('/api/auth/me');
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok || typeof payload !== 'object' || payload === null || !('csrfToken' in payload) || typeof payload.csrfToken !== 'string') {
      throw new Error(uploadMessages.sessionError);
    }
    setCsrfToken(payload.csrfToken);
    return payload.csrfToken;
  }

  function upload(item: UploadItem): void {
    updateItem(item.key, { state: 'uploading', progress: 0, error: null });
    void getCsrf().then((token) => new Promise<void>((resolve) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/files');
      xhr.setRequestHeader('X-CSRF-Token', token);
      xhr.upload.addEventListener('progress', (event) => {
        if (event.lengthComputable) updateItem(item.key, { progress: Math.round(event.loaded / event.total * 100) });
      });
      xhr.addEventListener('load', () => {
        let payload: unknown = null;
        try { payload = JSON.parse(xhr.responseText) as unknown; } catch { /* safe fallback below */ }
        if (xhr.status >= 200 && xhr.status < 300 && typeof payload === 'object' && payload !== null && 'files' in payload) {
          const response = payload as FileDtoResponse;
          updateItem(item.key, { state: 'completed', progress: 100, id: response.files[0]?.id ?? null });
        } else {
          updateItem(item.key, { state: 'error', error: errorMessage(payload, uploadMessages.uploadFailed) });
        }
        resolve();
      });
      xhr.addEventListener('error', () => { updateItem(item.key, { state: 'error', error: uploadMessages.networkError }); resolve(); });
      xhr.addEventListener('abort', () => { updateItem(item.key, { state: 'error', error: uploadMessages.networkError }); resolve(); });
      const form = new FormData();
      form.append('files', item.file, item.file.name);
      xhr.send(form);
    })).catch((error: unknown) => {
      updateItem(item.key, { state: 'error', error: error instanceof Error ? error.message : uploadMessages.networkError });
    });
  }

  function addFiles(files: FileList | File[]): void {
    const incoming = Array.from(files).slice(0, Math.max(0, maxFiles - items.length));
    const next = incoming.map((file) => ({
      key: `${file.name}-${file.size}-${file.lastModified}-${crypto.randomUUID()}`,
      file, state: (validClientFile(file, maxBytes, acceptedMime, acceptedExtensions) ? 'pending' : 'error') as UploadState, progress: 0, id: null,
      error: validClientFile(file, maxBytes, acceptedMime, acceptedExtensions) ? null : uploadMessages.invalidFile
    }));
    setItems((current) => [...current, ...next]);
    next.forEach((item) => {
      void readImageDimensions(item.file).then((dimensions) => {
        if (dimensions !== undefined) updateItem(item.key, dimensions);
      });
    });
    next.filter((item) => item.state === 'pending').forEach(upload);
  }

  function onInput(event: ChangeEvent<HTMLInputElement>): void {
    if (event.currentTarget.files !== null) addFiles(event.currentTarget.files);
    event.currentTarget.value = '';
  }
  function onDrop(event: DragEvent<HTMLDivElement>): void {
    event.preventDefault(); setDragging(false); addFiles(event.dataTransfer.files);
  }
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); inputRef.current?.click(); }
  }
  function remove(item: UploadItem): void {
    if (item.id === null) { setItems((current) => current.filter((entry) => entry.key !== item.key)); return; }
    void getCsrf().then((token) => fetch(`/api/files/${encodeURIComponent(item.id as string)}`, {
      method: 'DELETE', headers: { 'X-CSRF-Token': token }
    })).then((response) => {
      if (!response.ok) throw new Error(uploadMessages.deleteFailed);
      setItems((current) => current.filter((entry) => entry.key !== item.key));
    }).catch(() => updateItem(item.key, { error: uploadMessages.deleteFailed }));
  }

  function moveItem(key: string, direction: -1 | 1): void {
    setItems((current) => {
      const index = current.findIndex((item) => item.key === key);
      const nextIndex = index + direction;
      if (index < 0 || nextIndex < 0 || nextIndex >= current.length) return current;
      const next = [...current];
      const [item] = next.splice(index, 1);
      if (item === undefined) return current;
      next.splice(nextIndex, 0, item);
      return next;
    });
  }

  const removeRef = useRef(remove);
  const retryRef = useRef(upload);
  removeRef.current = remove;
  retryRef.current = upload;

  useEffect(() => {
    if (onItemsChange === undefined) return;
    onItemsChange(items, {
      remove: (item) => removeRef.current(item),
      retry: (item) => retryRef.current(item)
    });
  }, [items, onItemsChange]);

  const titleText = dropzoneTitle ?? uploadMessages.choose;
  const subText = dropzoneSubtitle ?? (variant === 'bento' ? uploadMessages.privacyNote : messages.tool.dropzoneSubtitle);
  const hintText = hint ?? uploadMessages.hint;

  return (
    <section aria-label={uploadMessages.title}>
      {variant === 'bento' ? (
        <div
          className="dropzone-bento"
          role="button"
          tabIndex={0}
          aria-describedby="upload-hint"
          onClick={() => inputRef.current?.click()}
          onKeyDown={onKeyDown}
          onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          aria-label={titleText}
          data-dragging={dragging}
        >
          <span className="icon-box icon-box-surface" aria-hidden="true">
            <UploadCloudIcon size={24} />
          </span>
          <p className="dropzone-bento-title">{titleText}</p>
          <p className="dropzone-bento-sub">{subText}</p>
          <button
            type="button"
            className="button-primary"
            onClick={(event) => {
              event.stopPropagation();
              inputRef.current?.click();
            }}
          >
            {uploadMessages.chooseButton}
          </button>
          <p id="upload-hint" className="dropzone-bento-hint">{hintText}</p>
        </div>
      ) : variant === 'compact' ? (
        <div
          className="dropzone-compact-bar"
          role="button"
          tabIndex={0}
          aria-describedby="upload-hint"
          onClick={() => inputRef.current?.click()}
          onKeyDown={onKeyDown}
          onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          aria-label={titleText}
          data-dragging={dragging}
        >
          <div className="dropzone-compact-left">
            <span className="icon-box icon-box-surface" aria-hidden="true">
              <UploadCloudIcon size={22} />
            </span>
            <div>
              <p className="dropzone-compact-title">{titleText}</p>
              <p id="upload-hint" className="dropzone-compact-sub">{subText}</p>
            </div>
          </div>
          <button
            type="button"
            className="button-secondary"
            onClick={(event) => {
              event.stopPropagation();
              inputRef.current?.click();
            }}
          >
            <PlusIcon size={16} />
            <span>{messages.tool.addFile}</span>
          </button>
        </div>
      ) : (
        <div
          className="dropzone-default-box"
          role="button"
          tabIndex={0}
          aria-describedby="upload-hint"
          onClick={() => inputRef.current?.click()}
          onKeyDown={onKeyDown}
          onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          aria-label={titleText}
          data-dragging={dragging}
        >
          <p className="dropzone-bento-title">{titleText}</p>
          <p id="upload-hint" className="dropzone-bento-hint">{hintText}</p>
        </div>
      )}

      <input
        ref={inputRef}
        hidden
        type="file"
        multiple
        accept={acceptedExtensions.join(',') || acceptedMime.join(',')}
        onChange={onInput}
        aria-label={uploadMessages.choose}
      />

      {!hideList && items.length > 0 && (
        <>
          <div className="source-files-header">
            <h3>{messages.tool.sourceFilesTitle(items.length)}</h3>
            {reorderable && <span>{messages.tool.reorderHint}</span>}
          </div>
          <ul className="source-file-list">
            {items.map((item) => (
              <li
                className={item.state === 'error' ? 'source-file-card source-file-card-error' : 'source-file-card'}
                key={item.key}
              >
                <div className="source-file-left">
                  <FileTypeIcon name={item.file.name} mime={item.file.type} />
                  <div className="source-file-info">
                    <p className="source-file-name" title={item.file.name}>{item.file.name}</p>
                    <div className="source-file-meta">
                      <span>{formatFileSize(item.file.size)}</span>
                      <span aria-hidden="true">•</span>
                      <span>{fileExtensionLabel(item.file.name)}</span>
                      <span aria-hidden="true">•</span>
                      {item.state === 'completed' ? (
                        <span className="source-file-status-ok">
                          <CheckCircleIcon size={13} />
                          {uploadMessages.status.completed}
                        </span>
                      ) : item.state === 'uploading' ? (
                        <span>{item.progress}%</span>
                      ) : item.state === 'error' ? (
                        <span className="source-file-status-err" role="alert">
                          {item.error ?? uploadMessages.status.error}
                        </span>
                      ) : (
                        <span>{uploadMessages.status.pending}</span>
                      )}
                    </div>
                  </div>
                </div>
                <div className="source-file-actions">
                  {item.state === 'error' && (
                    <button type="button" className="button-quiet" onClick={() => upload(item)}>
                      {uploadMessages.retry}
                    </button>
                  )}
                  {reorderable && (
                    <>
                      <button
                        type="button"
                        className="icon-button"
                        onClick={() => moveItem(item.key, -1)}
                        disabled={items[0]?.key === item.key}
                        aria-label={uploadMessages.moveUp}
                        title={uploadMessages.moveUp}
                      >
                        <ArrowUpIcon size={16} />
                      </button>
                      <button
                        type="button"
                        className="icon-button"
                        onClick={() => moveItem(item.key, 1)}
                        disabled={items.at(-1)?.key === item.key}
                        aria-label={uploadMessages.moveDown}
                        title={uploadMessages.moveDown}
                      >
                        <ArrowDownIcon size={16} />
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className="icon-button icon-button-danger"
                    onClick={() => remove(item)}
                    aria-label={uploadMessages.remove}
                    title={uploadMessages.remove}
                  >
                    <TrashIcon size={16} />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      <p className="dropzone-sr-status" role="status" aria-live="polite">
        {items.length === 0 ? uploadMessages.empty : uploadMessages.count(items.length)}
      </p>
    </section>
  );
}
