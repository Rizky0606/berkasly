'use client';

import { useEffect, useId, useRef } from 'react';

import { AlertCircleIcon, TrashIcon } from './Icons';

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  detail?: string;
  confirmLabel: string;
  cancelLabel: string;
  busy?: boolean;
  busyLabel?: string;
  tone?: 'danger' | 'default';
  onConfirm: () => void;
  onCancel: () => void;
}

export default function ConfirmDialog({
  open,
  title,
  description,
  detail,
  confirmLabel,
  cancelLabel,
  busy = false,
  busyLabel,
  tone = 'danger',
  onConfirm,
  onCancel
}: Readonly<ConfirmDialogProps>) {
  const titleId = useId();
  const descriptionId = useId();
  const cancelButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    cancelButtonRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) onCancel();
    };
    window.addEventListener('keydown', handleKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [busy, onCancel, open]);

  if (!open) return null;

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) onCancel();
      }}
    >
      <div
        className="modal-card"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
      >
        <div className="modal-header">
          <span className={tone === 'danger' ? 'icon-box icon-box-error' : 'icon-box icon-box-peach'} aria-hidden="true">
            {tone === 'danger' ? <TrashIcon size={20} /> : <AlertCircleIcon size={20} />}
          </span>
          <div className="modal-copy">
            <h2 id={titleId}>{title}</h2>
            <p id={descriptionId}>{description}</p>
            {detail !== undefined && detail.length > 0 && (
              <div className="modal-detail-chip" title={detail}>{detail}</div>
            )}
          </div>
        </div>

        <div className="modal-actions">
          <button
            ref={cancelButtonRef}
            type="button"
            className="button-secondary"
            disabled={busy}
            onClick={onCancel}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            className={tone === 'danger' ? 'button-danger' : 'button-primary'}
            disabled={busy}
            onClick={onConfirm}
          >
            {busy && <span className="btn-spinner" aria-hidden="true" />}
            <span>{busy ? (busyLabel ?? confirmLabel) : confirmLabel}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
