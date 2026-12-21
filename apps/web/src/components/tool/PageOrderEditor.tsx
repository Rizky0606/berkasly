'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from 'pdfjs-dist';

import {
  CanvasPage,
  loadPdfJs,
  type PdfLoadingTask,
  type RenderedPage
} from '../job/PdfViewer';
import { messages } from '../../messages/id';
import { PDF_DOCUMENT_SECURITY_OPTIONS } from '../job/pdf-viewer-state';

const MAX_PAGES = 100;
const THUMBNAIL_SCALE = 0.16;

export interface PageOrder {
  page: number;
  rotation: 0 | 90 | 180 | 270;
}

export interface PageOrderEditorProps {
  fileId?: string;
  fileName: string;
  fileUrl?: string;
  pageCount?: number;
  disabled?: boolean;
  onChange: (pages: PageOrder[]) => void;
  onReadyChange?: (ready: boolean) => void;
}

type EditorPage = PageOrder & { rendered: RenderedPage };

function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'AbortException' || error.name === 'AbortError');
}

function nextRotation(rotation: PageOrder['rotation'], delta: 90 | -90): PageOrder['rotation'] {
  return ((rotation + delta + 360) % 360) as PageOrder['rotation'];
}

export default function PageOrderEditor({
  fileId,
  fileName,
  fileUrl,
  pageCount,
  disabled = false,
  onChange,
  onReadyChange
}: Readonly<PageOrderEditorProps>) {
  const [pages, setPages] = useState<EditorPage[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedPage, setSelectedPage] = useState<number | null>(null);
  const documentRef = useRef<PDFDocumentProxy | null>(null);
  const loadingTaskRef = useRef<PdfLoadingTask | null>(null);
  const renderedRef = useRef<RenderedPage[]>([]);
  const loadKey = useRef(0);

  const setReady = useCallback((ready: boolean) => onReadyChange?.(ready), [onReadyChange]);
  const sourceUrl = fileUrl ?? (fileId === undefined ? undefined : `/api/files/${encodeURIComponent(fileId)}/preview`);

  const loadDocument = useCallback(() => {
    const key = ++loadKey.current;
    setLoading(true);
    setError(null);
    setReady(false);
    setPages([]);
    setSelectedPage(null);
    void loadPdfJs().then(({ getDocument }) => {
      if (loadKey.current !== key || sourceUrl === undefined) return;
      const task = getDocument({
        url: sourceUrl,
        ...PDF_DOCUMENT_SECURITY_OPTIONS,
        withCredentials: true
      });
      loadingTaskRef.current = task;
      return task.promise.then(async (document) => {
        if (loadKey.current !== key) {
          await document.destroy();
          return;
        }
        if (document.numPages > MAX_PAGES) {
          await document.destroy();
          if (loadKey.current === key) {
            setLoading(false);
            setError(messages.tool.pageOrder.tooManyPages);
          }
          return;
        }
        const count = document.numPages;
        const loaded: EditorPage[] = [];
        for (let pageNumber = 1; pageNumber <= count; pageNumber += 1) {
          if (loadKey.current !== key) {
            await document.destroy();
            return;
          }
          const page = await document.getPage(pageNumber);
          const viewport = page.getViewport({ scale: 1 });
          const rendered = { page, width: viewport.width, height: viewport.height };
          renderedRef.current.push(rendered);
          loaded.push({ page: pageNumber, rotation: 0, rendered });
        }
        documentRef.current = document;
        setPages(loaded);
        setLoading(false);
        setReady(loaded.length > 0);
        onChange(loaded.map(({ page, rotation }) => ({ page, rotation })));
      });
    }).catch((caught: unknown) => {
      if (loadKey.current !== key || isAbortError(caught)) return;
      setLoading(false);
      setReady(false);
      setError(messages.tool.pageOrder.loadFailed);
    });
  }, [onChange, setReady, sourceUrl]);

  useEffect(() => {
    renderedRef.current = [];
    loadDocument();
    return () => {
      loadKey.current += 1;
      loadingTaskRef.current?.destroy().catch(() => undefined);
      documentRef.current?.destroy().catch(() => undefined);
      for (const rendered of renderedRef.current) rendered.page.cleanup();
      loadingTaskRef.current = null;
      documentRef.current = null;
      renderedRef.current = [];
    };
  }, [loadDocument]);

  const updatePages = (next: EditorPage[]): void => {
    setPages(next);
    onChange(next.map(({ page, rotation }) => ({ page, rotation })));
  };

  const move = (index: number, direction: -1 | 1): void => {
    const target = index + direction;
    if (target < 0 || target >= pages.length) return;
    const next = [...pages];
    const [item] = next.splice(index, 1);
    if (item === undefined) return;
    next.splice(target, 0, item);
    updatePages(next);
    setSelectedPage(item.page);
  };

  const rotate = (page: number, delta: 90 | -90): void => {
    updatePages(pages.map((item) => item.page === page ? { ...item, rotation: nextRotation(item.rotation, delta) } : item));
    setSelectedPage(page);
  };

  const remove = (index: number): void => {
    if (pages.length <= 1) return;
    const removed = pages[index];
    const next = pages.filter((_, itemIndex) => itemIndex !== index);
    updatePages(next);
    setSelectedPage(next[Math.min(index, next.length - 1)]?.page ?? null);
    removed?.rendered.page.cleanup();
  };

  const drop = (from: number, to: number): void => {
    if (from === to || from < 0 || to < 0 || from >= pages.length || to >= pages.length) return;
    const next = [...pages];
    const [item] = next.splice(from, 1);
    if (item === undefined) return;
    next.splice(to, 0, item);
    updatePages(next);
    setSelectedPage(item.page);
  };

  if (sourceUrl === undefined) {
    return <section className="page-order-editor page-order-editor-state" role="alert"><p>{messages.tool.pageOrder.missingFile}</p></section>;
  }
  if (loading) {
    return <section className="page-order-editor page-order-editor-state" role="status" aria-live="polite"><p>{messages.tool.pageOrder.loading}</p></section>;
  }
  if (error !== null) {
    return <section className="page-order-editor page-order-editor-state" role="alert"><p>{error}</p><button type="button" className="button-secondary" onClick={loadDocument}>{messages.tool.pageOrder.retry}</button></section>;
  }
  if (pages.length === 0) return <section className="page-order-editor page-order-editor-state" role="alert"><p>{messages.tool.pageOrder.empty}</p></section>;

  return (
    <section className="page-order-editor" aria-labelledby="page-order-title">
      <div className="section-heading"><div><h3 id="page-order-title">{messages.tool.pageOrder.title}</h3><p className="tool-muted">{messages.tool.pageOrder.documentInfo(fileName, pages.length, pageCount)}</p></div></div>
      <p className="tool-muted" id="page-order-help">{messages.tool.pageOrder.help}</p>
      <ol className="page-order-grid" aria-describedby="page-order-help">
        {pages.map((item, index) => (
          <li
            key={item.page}
            className={item.page === selectedPage ? 'page-order-item page-order-item-selected' : 'page-order-item'}
            draggable={!disabled}
            onDragStart={(event) => event.dataTransfer.setData('text/plain', String(index))}
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => { event.preventDefault(); drop(Number(event.dataTransfer.getData('text/plain')), index); }}
          >
            <button type="button" className="page-order-thumbnail" disabled={disabled} onClick={() => setSelectedPage(item.page)} onKeyDown={(event) => {
              if (event.key === 'ArrowUp') { event.preventDefault(); move(index, -1); }
              if (event.key === 'ArrowDown') { event.preventDefault(); move(index, 1); }
            }} aria-label={messages.tool.pageOrder.select(item.page)} aria-pressed={item.page === selectedPage}>
              <CanvasPage rendered={item.rendered} zoom={THUMBNAIL_SCALE} pageNumber={item.page} rotation={item.rotation} />
              <span>{messages.tool.pageOrder.page(item.page)}{item.rotation > 0 ? ` · ${item.rotation}°` : ''}</span>
            </button>
            <div className="page-order-actions" role="group" aria-label={messages.tool.pageOrder.actions(item.page)}>
              <button type="button" className="button-secondary" disabled={disabled || index === 0} onClick={() => move(index, -1)} aria-label={messages.tool.pageOrder.moveUp}>↑</button>
              <button type="button" className="button-secondary" disabled={disabled || index === pages.length - 1} onClick={() => move(index, 1)} aria-label={messages.tool.pageOrder.moveDown}>↓</button>
              <button type="button" className="button-secondary" disabled={disabled} onClick={() => rotate(item.page, -90)} aria-label={messages.tool.pageOrder.rotateLeft}>↶</button>
              <button type="button" className="button-secondary" disabled={disabled} onClick={() => rotate(item.page, 90)} aria-label={messages.tool.pageOrder.rotateRight}>↷</button>
              <button type="button" className="button-secondary" disabled={disabled || pages.length <= 1} onClick={() => remove(index)} aria-label={messages.tool.pageOrder.remove}>×</button>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
