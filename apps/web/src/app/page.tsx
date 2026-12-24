'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';

import type { ToolDefinition } from '@berkasly/core';
import AppShell from '../components/layout/AppShell';
import {
  ArchiveIcon,
  ArrowRightIcon,
  ChevronRightIcon,
  CompressIcon,
  FileDocIcon,
  FilePdfIcon,
  HistoryIcon,
  ImageIcon,
  LockIcon,
  MergeIcon,
  RefreshIcon,
  ReorderIcon,
  SearchIcon,
  SlidersIcon,
  SwapIcon,
  TableIcon
} from '../components/ui/Icons';
import { messages } from '../messages/id';

type CatalogState = 'loading' | 'empty' | 'error' | 'ready';
type RecentState = 'loading' | 'empty' | 'error' | 'ready';
type RecentJobFile = { id: string; name: string };
type RecentJob = {
  id: string;
  operation: string;
  status: string;
  queuedAt: string;
  inputs: RecentJobFile[];
  outputs: RecentJobFile[];
};

const homeMessages = messages.home;
const historyMessages = messages.history;
const RECENT_JOBS_LIMIT = 4;
const RECENT_POLL_INTERVAL_MS = 4000;
const QUICK_TOOL_SLUGS = ['compress-pdf', 'word-to-pdf', 'compress-image', 'merge-pdf'] as const;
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

function operationLabel(operation: string): string {
  const ops = historyMessages.operations as Record<string, string>;
  return ops[operation] ?? operation;
}

function statusLabel(status: string): string {
  const statuses = historyMessages.statuses as Record<string, string>;
  return statuses[status] ?? status;
}

function statusPillClass(status: string): string {
  if (status === 'COMPLETED') return 'status-pill status-pill-teal';
  if (status === 'FAILED' || status === 'CANCELLED') return 'status-pill status-pill-error';
  return 'status-pill status-pill-peach';
}

function relativeTimeLabel(isoDate: string): string {
  const date = new Date(isoDate);
  if (Number.isNaN(date.getTime())) return '';
  const diffMs = Date.now() - date.getTime();
  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 1) return historyMessages.justNow;
  if (diffMin < 60) return historyMessages.minutesAgo(diffMin);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const timeStr = date.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
  if (date >= today) return timeStr;
  if (date >= yesterday) return historyMessages.yesterdayAt(timeStr);
  const days = Math.max(2, Math.floor(diffMs / 86_400_000));
  return historyMessages.daysAgo(days);
}

function RecentJobIcon({ operation, status }: Readonly<{ operation: string; status: string }>) {
  const isError = status === 'FAILED' || status === 'CANCELLED';
  const isActive = status === 'RUNNING' || status === 'QUEUED';
  const toneClass = isError
    ? 'icon-box icon-box-sm icon-box-error'
    : isActive
      ? 'icon-box icon-box-sm icon-box-peach'
      : 'icon-box icon-box-sm icon-box-teal';

  if (operation.startsWith('image.')) return <span className={toneClass}><ImageIcon size={18} /></span>;
  if (operation === 'pdf.merge') return <span className={toneClass}><MergeIcon size={18} /></span>;
  if (operation === 'pdf.compress' || operation === 'compress.target_size') return <span className={toneClass}><CompressIcon size={18} /></span>;
  if (operation.startsWith('pdf.')) return <span className={toneClass}><FilePdfIcon size={18} /></span>;
  return <span className={toneClass}><FileDocIcon size={18} /></span>;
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
  const [recentState, setRecentState] = useState<RecentState>('loading');
  const [recentJobs, setRecentJobs] = useState<RecentJob[]>([]);
  const [refreshingRecent, setRefreshingRecent] = useState(false);
  const recentAbortRef = useRef<AbortController | null>(null);

  const loadRecentJobs = useCallback(async (silent = false) => {
    recentAbortRef.current?.abort();
    const controller = new AbortController();
    recentAbortRef.current = controller;
    if (!silent) setRecentState((prev) => (prev === 'ready' ? 'ready' : 'loading'));
    setRefreshingRecent(true);
    try {
      const response = await fetch(`/api/jobs?limit=${RECENT_JOBS_LIMIT}`, {
        cache: 'no-store',
        signal: controller.signal
      });
      const payload: unknown = await response.json().catch(() => null);
      if (
        !response.ok ||
        typeof payload !== 'object' ||
        payload === null ||
        !('jobs' in payload) ||
        !Array.isArray(payload.jobs)
      ) {
        throw new Error('recent-jobs');
      }
      const nextJobs = payload.jobs as RecentJob[];
      setRecentJobs(nextJobs);
      setRecentState(nextJobs.length === 0 ? 'empty' : 'ready');
    } catch (error: unknown) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      setRecentState('error');
    } finally {
      if (recentAbortRef.current === controller) {
        setRefreshingRecent(false);
      }
    }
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

  useEffect(() => {
    void loadRecentJobs();
    return () => recentAbortRef.current?.abort();
  }, [loadRecentJobs]);

  const hasActiveRecentJob = recentJobs.some((job) => job.status === 'QUEUED' || job.status === 'RUNNING');

  useEffect(() => {
    if (!hasActiveRecentJob) return;
    const timer = window.setInterval(() => {
      void loadRecentJobs(true);
    }, RECENT_POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [hasActiveRecentJob, loadRecentJobs]);

  function retryCatalog(): void {
    loadCatalog();
  }

  const quickTools: ToolDefinition[] = (() => {
    if (tools.length === 0) return [];
    const selected: ToolDefinition[] = [];
    for (const slug of QUICK_TOOL_SLUGS) {
      const found = tools.find((tool) => tool.slug === slug);
      if (found) selected.push(found);
    }
    if (selected.length < 4) {
      for (const tool of tools) {
        if (selected.length >= 4) break;
        if (!selected.some((item) => item.slug === tool.slug)) selected.push(tool);
      }
    }
    return selected;
  })();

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
            <p className="hero-description">{homeMessages.heroDescription}</p>
            <div className="hero-actions">
              <a href="#katalog-alat" className="button-primary">
                <span>{homeMessages.browseCatalog}</span>
                <ArrowRightIcon size={15} />
              </a>
              <Link href="/history" className="button-secondary">
                <HistoryIcon size={15} />
                <span>{homeMessages.openHistory}</span>
              </Link>
            </div>
          </div>

          {quickTools.length > 0 && (
            <div className="quick-tools" aria-label={homeMessages.quickActionsTitle}>
              <p className="quick-tools-label">{homeMessages.quickActionsTitle}</p>
              <div className="quick-tools-grid">
                {quickTools.map((tool) => (
                  <Link
                    key={tool.slug}
                    href={`/tools/${encodeURIComponent(tool.slug)}`}
                    className="quick-tool-chip"
                  >
                    <ToolIcon tool={tool} />
                    <span className="quick-tool-chip-text">
                      <span className="quick-tool-chip-title">{tool.title}</span>
                      <span className="quick-tool-chip-badge">{toolBadgeLabel(tool)}</span>
                    </span>
                    <ChevronRightIcon size={15} className="quick-tool-chip-arrow" />
                  </Link>
                ))}
              </div>
            </div>
          )}

          <p className="hero-footer-note">{homeMessages.privacyFooter}</p>
        </div>

        <aside className="bento-card" aria-labelledby="recent-history-title">
          <div className="queue-header">
            <div className="queue-title-wrap">
              <HistoryIcon size={20} />
              <h2 id="recent-history-title">{homeMessages.recentTitle}</h2>
            </div>
            <div className="recent-header-actions">
              {recentJobs.length > 0 && (
                <span className="status-pill status-pill-neutral">{homeMessages.recentCount(recentJobs.length)}</span>
              )}
              <button
                type="button"
                className="recent-refresh"
                onClick={() => void loadRecentJobs(true)}
                disabled={refreshingRecent}
                aria-label={homeMessages.recentRefresh}
                title={homeMessages.recentRefresh}
              >
                <RefreshIcon size={15} className={refreshingRecent ? 'recent-refresh-spinning' : undefined} />
              </button>
            </div>
          </div>

          {recentState === 'loading' ? (
            <div className="recent-skeleton-list" role="status" aria-live="polite" aria-label={homeMessages.recentLoading}>
              {[0, 1, 2].map((index) => (
                <div className="recent-skeleton-row" key={index}>
                  <span className="skeleton recent-skeleton-icon" />
                  <div className="recent-skeleton-copy">
                    <span className="skeleton recent-skeleton-line" />
                    <span className="skeleton recent-skeleton-line recent-skeleton-line-short" />
                  </div>
                </div>
              ))}
            </div>
          ) : recentState === 'error' ? (
            <div className="queue-empty" role="alert">
              <span className="state-icon" aria-hidden="true">!</span>
              <h3>{homeMessages.recentErrorTitle}</h3>
              <p>{homeMessages.recentErrorDescription}</p>
              <button type="button" className="button-secondary" onClick={() => void loadRecentJobs()}>
                {homeMessages.recentRetry}
              </button>
            </div>
          ) : recentState === 'empty' ? (
            <div className="queue-empty">
              <span className="icon-box icon-box-surface" aria-hidden="true">
                <HistoryIcon size={22} />
              </span>
              <h3>{homeMessages.recentEmptyTitle}</h3>
              <p>{homeMessages.recentEmptyDescription}</p>
            </div>
          ) : (
            <ul className="recent-list">
              {recentJobs.map((job) => {
                const primaryName = job.inputs[0]?.name ?? job.outputs[0]?.name ?? homeMessages.recentUntitled;
                const extraInputs = Math.max(0, job.inputs.length - 1);
                const displayName = extraInputs > 0 ? `${primaryName} +${extraInputs}` : primaryName;
                const isActive = job.status === 'QUEUED' || job.status === 'RUNNING';
                const timeText = relativeTimeLabel(job.queuedAt);
                return (
                  <li key={job.id}>
                    <Link href={`/jobs/${encodeURIComponent(job.id)}`} className="recent-item">
                      <div className="recent-item-main">
                        <RecentJobIcon operation={job.operation} status={job.status} />
                        <div className="recent-item-copy">
                          <p className="recent-item-name" title={primaryName}>{displayName}</p>
                          <p className="recent-item-meta">
                            {operationLabel(job.operation)}
                            {timeText ? ` • ${timeText}` : ''}
                          </p>
                        </div>
                      </div>
                      <div className="recent-item-side">
                        <span className={statusPillClass(job.status)}>
                          {isActive && <span className="recent-status-dot" aria-hidden="true" />}
                          {statusLabel(job.status)}
                        </span>
                        <ChevronRightIcon size={15} className="recent-item-arrow" />
                      </div>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}

          <div className="queue-footer">
            <span>{hasActiveRecentJob ? homeMessages.recentActiveHint : homeMessages.privacyFooter}</span>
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
