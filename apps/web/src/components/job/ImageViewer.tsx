'use client';

import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react';

import { messages } from '../../messages/id';
import { clampImageZoom, imageFormatLabel, IMAGE_ZOOM_STEP, MAX_IMAGE_ZOOM, MIN_IMAGE_ZOOM } from './image-viewer-state';

const viewerMessages = messages.job.imageViewer;

export interface ImageViewerProps {
  fileUrl: string;
  fileName: string;
  mime: string;
  width?: number;
  height?: number;
  alt: string;
}

function dimensions(width: number | undefined, height: number | undefined): string {
  return width !== undefined && height !== undefined ? `${width.toLocaleString('id-ID')} × ${height.toLocaleString('id-ID')} px` : viewerMessages.dimensionsUnavailable;
}

export default function ImageViewer({ fileUrl, fileName, mime, width, height, alt }: Readonly<ImageViewerProps>) {
  const [zoom, setZoom] = useState(MIN_IMAGE_ZOOM);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{ pointerId: number; x: number; y: number } | null>(null);

  useEffect(() => {
    setZoom(MIN_IMAGE_ZOOM);
    setPan({ x: 0, y: 0 });
    setLoading(true);
    setFailed(false);
    setReloadNonce(0);
  }, [fileUrl]);

  const resetView = useCallback(() => {
    setZoom(MIN_IMAGE_ZOOM);
    setPan({ x: 0, y: 0 });
  }, []);

  function changeZoom(delta: number): void {
    setZoom((current) => {
      const next = clampImageZoom(current + delta);
      if (next === MIN_IMAGE_ZOOM) setPan({ x: 0, y: 0 });
      return next;
    });
  }

  function startPan(event: PointerEvent<HTMLDivElement>): void {
    if (zoom <= MIN_IMAGE_ZOOM) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
    setDragging(true);
  }

  function movePan(event: PointerEvent<HTMLDivElement>): void {
    const drag = dragRef.current;
    if (drag === null || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    drag.x = event.clientX;
    drag.y = event.clientY;
    setPan((current) => ({ x: current.x + dx, y: current.y + dy }));
  }

  function endPan(event: PointerEvent<HTMLDivElement>): void {
    if (dragRef.current?.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  }

  if (failed) return <section className="image-viewer image-viewer-state" role="alert"><p>{viewerMessages.loadFailed}</p><button type="button" className="button-secondary" onClick={() => { setLoading(true); setFailed(false); setReloadNonce((current) => current + 1); }}>{viewerMessages.retry}</button></section>;

  return (
    <section className="image-viewer" aria-labelledby="image-viewer-title">
      <div className="image-viewer-heading">
        <div><p className="eyebrow">{viewerMessages.title}</p><h2 id="image-viewer-title">{fileName}</h2><p className="tool-muted">{dimensions(width, height)} · {imageFormatLabel(mime)}</p></div>
        <div className="image-viewer-controls" role="toolbar" aria-label={viewerMessages.title}>
          <button type="button" className="button-secondary" onClick={() => changeZoom(-IMAGE_ZOOM_STEP)} aria-label={viewerMessages.zoomOut} disabled={zoom <= MIN_IMAGE_ZOOM}>−</button>
          <span aria-live="polite">{viewerMessages.zoomValue(Math.round(zoom * 100))}</span>
          <button type="button" className="button-secondary" onClick={() => changeZoom(IMAGE_ZOOM_STEP)} aria-label={viewerMessages.zoomIn} disabled={zoom >= MAX_IMAGE_ZOOM}>+</button>
          <button type="button" className="button-secondary" onClick={resetView}>{viewerMessages.zoomReset}</button>
        </div>
      </div>
      <div className={`image-viewer-stage${dragging ? ' image-viewer-stage-dragging' : ''}`} onPointerDown={startPan} onPointerMove={movePan} onPointerUp={endPan} onPointerCancel={endPan} role="region" aria-label={viewerMessages.panHint}>
        {loading && <p className="image-viewer-overlay" role="status">{viewerMessages.loading}</p>}
        <img key={reloadNonce} src={fileUrl} alt={alt} draggable={false} onLoad={() => { setLoading(false); setFailed(false); }} onError={() => { setLoading(false); setFailed(true); }} style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }} />
      </div>
      <p className="image-viewer-help">{viewerMessages.panHint}</p>
    </section>
  );
}
