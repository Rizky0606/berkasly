'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type * as PdfJsTypes from 'pdfjs-dist';
import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';

import { messages } from '../../messages/id';
import { ChevronLeftIcon, ChevronRightIcon, EyeIcon, MinusIcon, PlusIcon } from '../ui/Icons';
import { clampZoom, MAX_ZOOM, MIN_ZOOM, PDF_DOCUMENT_SECURITY_OPTIONS, PDF_RENDER_ANNOTATION_MODE_DISABLED, thumbnailPageRange, visiblePageRange } from './pdf-viewer-state';

const viewerMessages = messages.job.pdfViewer;
const ZOOM_STEP = 0.25;
const DEFAULT_ZOOM = 1;
const THUMBNAIL_SCALE = 0.14;
const MAX_CANVAS_PIXELS = 16_000_000;
const STAGE_HORIZONTAL_PADDING = 28;

export interface PdfViewerProps {
  fileUrl?: string;
  fileName: string;
  pageCount?: number;
}

type PdfJsModule = typeof PdfJsTypes;
export type PdfLoadingTask = PDFDocumentLoadingTask;
type PdfRenderParameters = Parameters<PDFPageProxy['render']>[0];

export type RenderedPage = {
  page: PDFPageProxy;
  width: number;
  height: number;
};

function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'AbortException' || error.name === 'RenderingCancelledException' || error.name === 'AbortError');
}

export async function loadPdfJs(): Promise<PdfJsModule> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/legacy/build/pdf.worker.mjs', import.meta.url).toString();
  return pdfjs;
}

export function CanvasPage({ rendered, zoom, pageNumber, rotation = 0 }: Readonly<{ rendered: RenderedPage; zoom: number; pageNumber: number; rotation?: number }>) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null) return;
    const viewport = rendered.page.getViewport({ scale: zoom, rotation });
    const context = canvas.getContext('2d', { alpha: false });
    if (context === null) return;

    const devicePixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    const area = Math.max(1, viewport.width * viewport.height);
    const outputScale = Math.min(devicePixelRatio, Math.sqrt(MAX_CANVAS_PIXELS / area));
    const pixelWidth = Math.max(1, Math.floor(viewport.width * outputScale));
    const pixelHeight = Math.max(1, Math.floor(viewport.height * outputScale));

    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
    canvas.style.width = `${Math.floor(viewport.width)}px`;
    canvas.style.height = `${Math.floor(viewport.height)}px`;
    const renderParameters: PdfRenderParameters = {
      canvasContext: context,
      viewport,
      annotationMode: PDF_RENDER_ANNOTATION_MODE_DISABLED,
      transform: [outputScale, 0, 0, outputScale, 0, 0]
    };
    const task = rendered.page.render(renderParameters);
    return () => task.cancel();
  }, [rendered, rotation, zoom]);

  return <canvas ref={canvasRef} className="pdf-page-canvas" role="img" aria-label={`${viewerMessages.page} ${pageNumber}`} />;
}

function PagePlaceholder({ pageNumber, width, height }: Readonly<{ pageNumber: number; width: number; height: number }>) {
  return <div className="pdf-page-placeholder" style={{ width: Math.max(120, Math.round(width)), height: Math.max(160, Math.round(height)) }} aria-label={`${viewerMessages.page} ${pageNumber}`}><span>{viewerMessages.rendering}</span></div>;
}

function PdfDocumentViewer({ fileUrl, fileName, pageCount }: Readonly<{ fileUrl: string; fileName: string; pageCount?: number }>) {
  const headingId = useId();
  const stageRef = useRef<HTMLDivElement>(null);
  const [stageWidth, setStageWidth] = useState(0);
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [zoom, setZoom] = useState(DEFAULT_ZOOM);
  const [renderedPages, setRenderedPages] = useState<ReadonlyMap<number, RenderedPage>>(new Map());
  const [pageSize, setPageSize] = useState({ width: 595, height: 842 });
  const loadingTaskRef = useRef<PdfLoadingTask | null>(null);
  const documentRef = useRef<PDFDocumentProxy | null>(null);
  const renderedPagesRef = useRef<ReadonlyMap<number, RenderedPage>>(new Map());
  const loadKey = useRef(0);

  useEffect(() => {
    const element = stageRef.current;
    if (element === null) return;
    const updateWidth = () => {
      const next = Math.max(0, element.clientWidth - STAGE_HORIZONTAL_PADDING);
      if (next > 0) setStageWidth(next);
    };
    updateWidth();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(updateWidth);
    observer.observe(element);
    return () => observer.disconnect();
  }, [loading, error]);

  const loadDocument = useCallback(() => {
    const key = loadKey.current + 1;
    loadKey.current = key;
    setLoading(true);
    setError(false);
    setPdf(null);
    setRenderedPages(new Map());
    renderedPagesRef.current = new Map();
    setCurrentPage(1);

    void loadPdfJs().then(({ getDocument }) => {
      if (loadKey.current !== key) return;
      const task = getDocument({
        url: fileUrl,
        ...PDF_DOCUMENT_SECURITY_OPTIONS,
        maxImageSize: MAX_CANVAS_PIXELS,
        withCredentials: true
      });
      loadingTaskRef.current = task;
      return task.promise.then(async (document) => {
        if (loadKey.current !== key) {
          await document.destroy();
          return;
        }
        documentRef.current = document;
        setPdf(document);
        setLoading(false);
      });
    }).catch((caught: unknown) => {
      if (loadKey.current !== key || isAbortError(caught)) return;
      setLoading(false);
      setError(true);
    });
  }, [fileUrl]);

  useEffect(() => {
    loadDocument();
    return () => {
      loadKey.current += 1;
      loadingTaskRef.current?.destroy().catch(() => undefined);
      documentRef.current?.destroy().catch(() => undefined);
      for (const rendered of renderedPagesRef.current.values()) rendered.page.cleanup();
      loadingTaskRef.current = null;
      documentRef.current = null;
      renderedPagesRef.current = new Map();
    };
  }, [loadDocument]);

  const totalPages = pdf?.numPages ?? pageCount ?? 0;
  const thumbnailPages = useMemo(() => thumbnailPageRange(currentPage, totalPages), [currentPage, totalPages]);
  const pagesToLoad = useMemo(() => {
    const pages = new Set([...visiblePageRange(currentPage, totalPages), ...thumbnailPages]);
    return [...pages].sort((left, right) => left - right);
  }, [currentPage, thumbnailPages, totalPages]);

  useEffect(() => {
    if (pdf === null || pagesToLoad.length === 0) return;
    let active = true;
    const loadPages = async (): Promise<void> => {
      const previousPages = renderedPagesRef.current;
      const nextPages = new Map<number, RenderedPage>();
      let changed = false;
      for (const pageNumber of pagesToLoad) {
        if (!active) return;
        const existing = previousPages.get(pageNumber);
        if (existing !== undefined) {
          nextPages.set(pageNumber, existing);
          continue;
        }
        const page = await pdf.getPage(pageNumber);
        if (!active) {
          page.cleanup();
          return;
        }
        const viewport = page.getViewport({ scale: 1 });
        nextPages.set(pageNumber, { page, width: viewport.width, height: viewport.height });
        changed = true;
        if (pageNumber === currentPage) setPageSize({ width: viewport.width, height: viewport.height });
      }
      for (const [pageNumber, rendered] of previousPages) {
        if (!nextPages.has(pageNumber)) {
          rendered.page.cleanup();
          changed = true;
        }
      }
      if (!active || !changed) return;
      renderedPagesRef.current = nextPages;
      setRenderedPages(nextPages);
    };
    void loadPages().catch((caught: unknown) => {
      if (active && !isAbortError(caught)) setError(true);
    });
    return () => { active = false; };
  }, [currentPage, pagesToLoad, pdf]);

  const changePage = (nextPage: number): void => setCurrentPage(Math.min(totalPages, Math.max(1, nextPage)));
  const changeZoom = (delta: number): void => setZoom((value) => clampZoom(value + delta));
  const displayedPage = renderedPages.get(currentPage);

  // Fit-to-width baseline so zoom=100% never clips horizontally inside narrow or comparison panes.
  const baseScale = useMemo(() => {
    const activeWidth = displayedPage?.width ?? pageSize.width;
    if (stageWidth <= 0 || activeWidth <= 0) return 1;
    return Math.min(1.35, Math.max(0.35, stageWidth / activeWidth));
  }, [displayedPage?.width, pageSize.width, stageWidth]);
  const effectiveScale = baseScale * zoom;

  if (loading) {
    return (
      <section className="pdf-viewer pdf-viewer-state" role="status" aria-live="polite">
        <span className="job-spinner" aria-hidden="true" />
        <p>{viewerMessages.loading}</p>
      </section>
    );
  }
  if (error || pdf === null) {
    return (
      <section className="pdf-viewer pdf-viewer-state" role="alert">
        <p>{viewerMessages.loadFailed}</p>
        <button type="button" className="button-secondary" onClick={loadDocument}>{viewerMessages.retry}</button>
      </section>
    );
  }
  if (totalPages < 1) {
    return (
      <section className="pdf-viewer pdf-viewer-state" role="status">
        <p>{viewerMessages.unavailable}</p>
      </section>
    );
  }

  return (
    <section className="pdf-viewer" aria-labelledby={headingId}>
      <div className="pdf-viewer-heading">
        <div className="pdf-viewer-title-row">
          <EyeIcon size={16} />
          <h2 id={headingId} title={fileName}>{fileName}</h2>
        </div>
        <span className="spec-pill pdf-page-badge">{viewerMessages.documentInfo(totalPages)}</span>
      </div>

      <div ref={stageRef} className="pdf-page-stage" role="region" aria-label={viewerMessages.pageOf(currentPage, totalPages)}>
        {displayedPage === undefined
          ? <PagePlaceholder pageNumber={currentPage} width={pageSize.width * effectiveScale} height={pageSize.height * effectiveScale} />
          : <CanvasPage rendered={displayedPage} zoom={effectiveScale} pageNumber={currentPage} />}
      </div>

      <div className="pdf-footer">
        <div className="pdf-control-bar" role="toolbar" aria-label={viewerMessages.title}>
          <div className="pdf-dock-nav">
            <button
              type="button"
              className="pdf-dock-btn"
              onClick={() => changePage(currentPage - 1)}
              disabled={currentPage <= 1}
              aria-label={viewerMessages.previous}
              title={viewerMessages.previous}
            >
              <ChevronLeftIcon size={16} />
              <span className="pdf-nav-label">{viewerMessages.previous}</span>
            </button>
            <span className="pdf-page-indicator" aria-live="polite">{viewerMessages.pageOf(currentPage, totalPages)}</span>
            <button
              type="button"
              className="pdf-dock-btn"
              onClick={() => changePage(currentPage + 1)}
              disabled={currentPage >= totalPages}
              aria-label={viewerMessages.next}
              title={viewerMessages.next}
            >
              <span className="pdf-nav-label">{viewerMessages.next}</span>
              <ChevronRightIcon size={16} />
            </button>
          </div>

          <div className="pdf-dock-zoom">
            <button
              type="button"
              className="pdf-dock-btn"
              onClick={() => changeZoom(-ZOOM_STEP)}
              aria-label={viewerMessages.zoomOut}
              title={viewerMessages.zoomOut}
              disabled={zoom <= MIN_ZOOM}
            >
              <MinusIcon size={15} />
            </button>
            <span className="pdf-zoom-value" aria-live="polite">{Math.round(zoom * 100)}%</span>
            <button
              type="button"
              className="pdf-dock-btn"
              onClick={() => changeZoom(ZOOM_STEP)}
              aria-label={viewerMessages.zoomIn}
              title={viewerMessages.zoomIn}
              disabled={zoom >= MAX_ZOOM}
            >
              <PlusIcon size={15} />
            </button>
            <button type="button" className="pdf-dock-reset" onClick={() => setZoom(DEFAULT_ZOOM)}>
              {viewerMessages.zoomReset}
            </button>
          </div>
        </div>

        {totalPages > 1 && (
          <nav className="pdf-thumbnail-strip" aria-label={viewerMessages.page}>
            {thumbnailPages.map((pageNumber) => {
              const thumbnail = renderedPages.get(pageNumber);
              return (
                <button
                  key={pageNumber}
                  type="button"
                  className={pageNumber === currentPage ? 'pdf-thumbnail pdf-thumbnail-current' : 'pdf-thumbnail'}
                  onClick={() => changePage(pageNumber)}
                  aria-label={viewerMessages.thumbnail(pageNumber)}
                  aria-current={pageNumber === currentPage ? 'page' : undefined}
                >
                  <span>{pageNumber}</span>
                  {thumbnail !== undefined && <CanvasPage rendered={thumbnail} zoom={THUMBNAIL_SCALE} pageNumber={pageNumber} />}
                </button>
              );
            })}
          </nav>
        )}
      </div>
    </section>
  );
}

export default function PdfViewer({ fileUrl, fileName, pageCount }: Readonly<PdfViewerProps>) {
  if (fileUrl === undefined || fileUrl.length === 0) {
    return <section className="pdf-viewer pdf-viewer-state" role="status"><p>{viewerMessages.unavailable}</p></section>;
  }
  return <PdfDocumentViewer fileUrl={fileUrl} fileName={fileName} pageCount={pageCount} />;
}
