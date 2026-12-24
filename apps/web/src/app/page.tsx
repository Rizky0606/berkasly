'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';

import type { ToolDefinition } from '@berkasly/core';
import AppShell from '../components/layout/AppShell';
import Dropzone, {
  formatFileSize,
  type DropzoneQueueActions,
  type UploadItem
} from '../components/upload/Dropzone';
import {
  AlertCircleIcon,
  ArchiveIcon,
  ArrowRightIcon,
  CheckCircleIcon,
  CompressIcon,
  FileDocIcon,
  FilePdfIcon,
  ImageIcon,
  LockIcon,
  MergeIcon,
  QueueIcon,
  ReorderIcon,
  SearchIcon,
  SlidersIcon,
  SwapIcon,
  TableIcon,
  UploadCloudIcon
} from '../components/ui/Icons';
import { messages } from '../messages/id';

type CatalogState = 'loading' | 'empty' | 'error' | 'ready';
const homeMessages = messages.home;
type Category = keyof typeof homeMessages.categoryDescription;
type FilterCategory = 'all' | Category;

const categories: Array<{ id: string; key: Category; label: string }> = [
  { id: 'kategori-dokumen', key: 'documents', label: messages.shell.categories.documents },
  { id: 'kategori-gambar', key: 'images', label: messages.shell.categories.images },
  { id: 'kategori-pdf', key: 'pdf', label: messages.shell.categories.pdf },
  { id: 'kategori-kompres', key: 'compression', label: messages.shell.categories.compression }
];

function toolBadgeLabel(tool: ToolDefinition): string {
  if (tool.slug === 'word-to-pdf' || tool.slug === 'odt-to-pdf' || tool.slug === 'rtf-to-pdf') return `${tool.extensions[0]?.replace('.', '').toUpperCase() ?? 'DOC'} → PDF`;
  if (tool.slug === 'excel-to-pdf' || tool.slug === 'ods-to-pdf') return `${tool.extensions[0]?.replace('.', '').toUpperCase() ?? 'XLS'} → PDF`;
  if (tool.slug === 'powerpoint-to-pdf' || tool.slug === 'odp-to-pdf') return `${tool.extensions[0]?.replace('.', '').toUpperCase() ?? 'PPT'} → PDF`;
  if (tool.slug === 'heic-to-jpg') return 'HEIC → JPG';
  if (tool.slug === 'heic-to-webp') return 'HEIC → WEBP';
  if (tool.slug === 'image-to-pdf') return 'IMG → PDF';
  if (tool.slug === 'svg-to-raster') return 'SVG → PNG';
  if (tool.slug === 'pdf-to-docx') return 'PDF → DOCX';
  if (tool.slug === 'pdf-to-xlsx') return 'PDF → XLSX';
  if (tool.slug === 'pdf-to-txt') return 'PDF → TXT';
  if (tool.slug === 'pdf-to-images') return 'PDF → IMG';
  if (tool.slug === 'resize-image') return 'PX / %';
  if (tool.slug === 'compress-target-size' || tool.slug === 'compress-pdf-target-size') return 'KB / MB';
  if (tool.extensions.length > 0 && tool.extensions.length <= 3) {
    return tool.extensions.map((ext) => ext.replace('.', '').toUpperCase()).join(' / ');
  }
  return messages.shell.categories[tool.category];
}

function ToolIcon({ tool }: Readonly<{ tool: ToolDefinition }>) {
  const toneClass = tool.category === 'images'
    ? 'icon-box icon-box-peach'
    : tool.category === 'pdf'
      ? 'icon-box icon-box-terra'
      : 'icon-box icon-box-teal';

  let icon = <FileDocIcon size={20} />;
  if (tool.slug === 'excel-to-pdf' || tool.slug === 'ods-to-pdf' || tool.slug === 'pdf-to-xlsx') icon = <TableIcon size={20} />;
  else if (tool.operation === 'image.convert') icon = <SwapIcon size={20} />;
  else if (tool.category === 'images') icon = <ImageIcon size={20} />;
  else if (tool.operation === 'pdf.compress') icon = <CompressIcon size={20} />;
  else if (tool.operation === 'pdf.merge') icon = <MergeIcon size={20} />;
  else if (tool.operation === 'pdf.reorder') icon = <ReorderIcon size={20} />;
  else if (tool.operation === 'pdf.protect' || tool.operation === 'pdf.unlock') icon = <LockIcon size={20} />;
  else if (tool.operation === 'compress.target_size') icon = <SlidersIcon size={20} />;
  else if (tool.operation.startsWith('archive.')) icon = <ArchiveIcon size={20} />;
  else if (tool.category === 'pdf') icon = <FilePdfIcon size={20} />;

  return <span className={toneClass}>{icon}</span>;
}

function QueueFileIcon({ file }: Readonly<{ file: File }>) {
  const lower = file.name.toLowerCase();
  if (file.type === 'application/pdf' || lower.endsWith('.pdf')) {
    return <span className="icon-box icon-box-sm icon-box-teal"><FilePdfIcon size={18} /></span>;
  }
  if (file.type.startsWith('image/') || /\.(png|jpe?g|webp|heic|heif|gif|svg)$/i.test(lower)) {
    return <span className="icon-box icon-box-sm icon-box-error"><ImageIcon size={18} /></span>;
  }
  return <span className="icon-box icon-box-sm icon-box-peach"><FileDocIcon size={18} /></span>;
}

function CatalogPlaceholder({ state, onRetry }: Readonly<{ state: CatalogState; onRetry: () => void }>) {
  if (state === 'loading') {
    return (
      <div className="catalog-state" role="status" aria-live="polite">
        <span className="skeleton skeleton-title" />
        <span className="skeleton skeleton-copy" />
        <span className="skeleton skeleton-copy skeleton-copy-short" />
      </div>
    );
  }
  if (state === 'error') {
    return (
      <div className="catalog-state" role="alert">
        <span className="state-icon" aria-hidden="true">!</span>
        <h2>{homeMessages.states.errorTitle}</h2>
        <p>{homeMessages.states.errorDescription}</p>
        <button type="button" className="button-secondary" onClick={onRetry}>{homeMessages.states.retry}</button>
      </div>
    );
  }
  if (state === 'ready') return null;
  return (
    <div className="catalog-state">
      <span className="state-icon state-icon-soft" aria-hidden="true">✦</span>
      <h3>{homeMessages.catalogEmptyTitle}</h3>
      <p>{homeMessages.catalogEmptyDescription}</p>
    </div>
  );
}

export default function HomePage() {
  const [catalogState, setCatalogState] = useState<CatalogState>('loading');
  const [tools, setTools] = useState<ToolDefinition[]>([]);
  const [query, setQuery] = useState('');
  const [activeCategory, setActiveCategory] = useState<FilterCategory>('all');
  const [queueItems, setQueueItems] = useState<UploadItem[]>([]);
  const [queueActions, setQueueActions] = useState<DropzoneQueueActions | null>(null);

  const handleItemsChange = useCallback((items: UploadItem[], actions: DropzoneQueueActions) => {
    setQueueItems(items);
    setQueueActions(actions);
  }, []);

  function loadCatalog(): () => void {
    const controller = new AbortController();
    setCatalogState('loading');
    void fetch('/api/tools', { signal: controller.signal })
      .then(async (response) => {
        const payload: unknown = await response.json().catch(() => null);
        if (!response.ok || typeof payload !== 'object' || payload === null || !('tools' in payload) || !Array.isArray(payload.tools)) {
          throw new Error('catalog');
        }
        const nextTools = payload.tools as ToolDefinition[];
        setTools(nextTools);
        setCatalogState(nextTools.length === 0 ? 'empty' : 'ready');
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') return;
        setCatalogState('error');
      });
    return () => controller.abort();
  }

  useEffect(() => loadCatalog(), []);

  function retryCatalog(): void {
    loadCatalog();
  }

  const totalQueueBytes = queueItems.reduce((sum, item) => sum + item.file.size, 0);

  const filteredTools = tools.filter((tool) => {
    const matchesCategory = activeCategory === 'all' || tool.category === activeCategory;
    const haystack = `${tool.title} ${tool.description} ${tool.extensions.join(' ')}`.toLocaleLowerCase();
    const matchesQuery = haystack.includes(query.trim().toLocaleLowerCase());
    return matchesCategory && matchesQuery;
  });

  return (
    <AppShell>
      <section className="home-bento" aria-labelledby="home-title">
        <div className="bento-card">
          <div className="bento-hero-top">
            <span className="status-pill status-pill-teal">
              <span className="status-pill-dot" aria-hidden="true" />
              {homeMessages.eyebrow}
            </span>
            <h1 id="home-title">{homeMessages.title}</h1>
          </div>
          <Dropzone variant="bento" hideList onItemsChange={handleItemsChange} />
        </div>

        <aside className="bento-card" aria-labelledby="queue-panel-title">
          <div className="queue-header">
            <div className="queue-title-wrap">
              <QueueIcon size={20} />
              <h2 id="queue-panel-title">{homeMessages.queueTitle} ({queueItems.length})</h2>
            </div>
            <span className="status-pill status-pill-neutral">{formatFileSize(totalQueueBytes)}</span>
          </div>

          {queueItems.length === 0 ? (
            <div className="queue-empty">
              <span className="icon-box icon-box-surface" aria-hidden="true">
                <UploadCloudIcon size={22} />
              </span>
              <h3>{homeMessages.queueEmptyTitle}</h3>
              <p>{homeMessages.queueEmptyDescription}</p>
            </div>
          ) : (
            <ul className="queue-list">
              {queueItems.map((item) => {
                const ext = item.file.name.includes('.') ? item.file.name.split('.').at(-1)?.toUpperCase() : 'FILE';
                const isError = item.state === 'error';
                const isDone = item.state === 'completed';
                return (
                  <li className={isError ? 'queue-item queue-item-error' : 'queue-item'} key={item.key}>
                    <div className="queue-item-top">
                      <div className="queue-item-info">
                        <QueueFileIcon file={item.file} />
                        <div style={{ minWidth: 0 }}>
                          <p className="queue-item-name" title={item.file.name}>{item.file.name}</p>
                          <p className="queue-item-meta">{formatFileSize(item.file.size)} • {ext}</p>
                        </div>
                      </div>
                      {isDone ? (
                        <span className="status-pill status-pill-teal">
                          <CheckCircleIcon size={13} />
                          {messages.upload.status.completed} 100%
                        </span>
                      ) : isError ? (
                        <span className="status-pill status-pill-error">
                          <AlertCircleIcon size={13} />
                          {messages.upload.status.error}
                        </span>
                      ) : (
                        <span className="status-pill status-pill-peach">
                          {item.state === 'uploading' ? `${messages.upload.status.uploading} ${item.progress}%` : messages.upload.status.pending}
                        </span>
                      )}
                    </div>
                    <div className="queue-item-bottom">
                      <div className="progress-track">
                        <div
                          className={isError ? 'progress-fill progress-fill-error' : isDone ? 'progress-fill' : 'progress-fill progress-fill-peach'}
                          style={{ width: `${isError ? 35 : isDone ? 100 : item.progress}%` }}
                        />
                      </div>
                      {queueActions !== null && (
                        <div className="queue-item-actions">
                          {isError && (
                            <>
                              <button type="button" onClick={() => queueActions.retry(item)}>{messages.upload.retry}</button>
                              <span aria-hidden="true">•</span>
                            </>
                          )}
                          <button type="button" className="queue-action-danger" onClick={() => queueActions.remove(item)}>
                            {messages.upload.remove}
                          </button>
                        </div>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          <div className="queue-footer">
            <span>{homeMessages.privacyFooter}</span>
            <Link href="/history">
              <span>{homeMessages.viewAllHistory}</span>
              <ArrowRightIcon size={14} />
            </Link>
          </div>
        </aside>
      </section>

      <section className="catalog-section" id="katalog-alat" aria-labelledby="catalog-title">
        <div className="catalog-header-row">
          <div>
            <h2 id="catalog-title">{homeMessages.catalogTitle}</h2>
            <p>{homeMessages.catalogDescription}</p>
          </div>
          {catalogState === 'ready' && (
            <div className="catalog-search-wrap">
              <label className="catalog-search-label" htmlFor="catalog-search">{homeMessages.searchLabel}</label>
              <span className="catalog-search-icon" aria-hidden="true"><SearchIcon size={17} /></span>
              <input
                id="catalog-search"
                className="catalog-search"
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={homeMessages.searchPlaceholder}
              />
            </div>
          )}
        </div>

        {catalogState === 'ready' && (
          <>
            <div className="filter-pills" role="group" aria-label={homeMessages.catalogTitle}>
              <button
                type="button"
                className={activeCategory === 'all' ? 'filter-pill filter-pill-active' : 'filter-pill'}
                onClick={() => setActiveCategory('all')}
              >
                {homeMessages.allCategories}
              </button>
              {categories.map((category) => (
                <button
                  type="button"
                  key={category.key}
                  id={category.id}
                  className={activeCategory === category.key ? 'filter-pill filter-pill-active' : 'filter-pill'}
                  onClick={() => setActiveCategory(category.key)}
                >
                  {category.label}
                </button>
              ))}
            </div>

            {filteredTools.length > 0 ? (
              <div className="tool-grid">
                {filteredTools.map((tool) => (
                  <Link
                    className={`tool-card tool-card-${tool.category}`}
                    href={`/tools/${encodeURIComponent(tool.slug)}`}
                    key={tool.slug}
                  >
                    <div>
                      <div className="tool-card-top">
                        <ToolIcon tool={tool} />
                        <span className={tool.category === 'images' ? 'tool-card-badge tool-card-badge-images' : tool.category === 'pdf' ? 'tool-card-badge tool-card-badge-pdf' : 'tool-card-badge'}>
                          {toolBadgeLabel(tool)}
                        </span>
                      </div>
                      <h3>{tool.title}</h3>
                      <p>{tool.description}</p>
                    </div>
                    <span className="tool-card-cta">
                      <span>{homeMessages.openTool}</span>
                      <ArrowRightIcon size={14} />
                    </span>
                  </Link>
                ))}
              </div>
            ) : (
              <div className="catalog-state">
                <h3>{homeMessages.searchEmptyTitle}</h3>
                <p>{homeMessages.searchEmptyDescription}</p>
              </div>
            )}
          </>
        )}

        {catalogState !== 'ready' && (
          <div className="category-grid">
            {categories.map((category) => (
              <article className="category-card" id={category.id} key={category.key}>
                <div className="category-card-top">
                  <span className="icon-box icon-box-sm icon-box-teal" aria-hidden="true">{category.label.slice(0, 1)}</span>
                  <span className="coming-soon">{homeMessages.availableSoon}</span>
                </div>
                <h3>{category.label}</h3>
                <p>{homeMessages.categoryDescription[category.key]}</p>
              </article>
            ))}
          </div>
        )}
        <CatalogPlaceholder state={catalogState} onRetry={retryCatalog} />
      </section>
    </AppShell>
  );
}
