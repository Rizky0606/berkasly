'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';

import type { ToolDefinition } from '@berkasly/core';
import AppShell from '../components/layout/AppShell';
import Dropzone from '../components/upload/Dropzone';
import { messages } from '../messages/id';

type CatalogState = 'loading' | 'empty' | 'error' | 'ready';

const homeMessages = messages.home;
type Category = keyof typeof homeMessages.categoryDescription;

const categories: Array<{ id: string; key: Category; label: string }> = [
  { id: 'kategori-dokumen', key: 'documents', label: messages.shell.categories.documents },
  { id: 'kategori-gambar', key: 'images', label: messages.shell.categories.images },
  { id: 'kategori-pdf', key: 'pdf', label: messages.shell.categories.pdf },
  { id: 'kategori-kompres', key: 'compression', label: messages.shell.categories.compression }
];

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
        <h3>{homeMessages.states.errorTitle}</h3>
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

  const filteredTools = tools.filter((tool) => {
    const haystack = `${tool.title} ${tool.description} ${tool.extensions.join(' ')}`.toLocaleLowerCase();
    return haystack.includes(query.trim().toLocaleLowerCase());
  });

  return (
    <AppShell>
      <section className="hero-section" aria-labelledby="home-title">
        <p className="eyebrow">{homeMessages.eyebrow}</p>
        <h1 id="home-title">{homeMessages.title}</h1>
        <p className="hero-description">{homeMessages.description}</p>
      </section>

      <section className="upload-panel" aria-labelledby="upload-panel-title">
        <div className="section-heading">
          <div>
            <h2 id="upload-panel-title">{homeMessages.uploadTitle}</h2>
            <p>{homeMessages.uploadDescription}</p>
          </div>
          <span className="section-kicker" aria-hidden="true">01</span>
        </div>
        <Dropzone />
      </section>

      <section className="catalog-section" aria-labelledby="catalog-title">
        <div className="section-heading">
          <div>
            <p className="eyebrow">{homeMessages.catalogEyebrow}</p>
            <h2 id="catalog-title">{homeMessages.catalogTitle}</h2>
            <p>{homeMessages.catalogDescription}</p>
          </div>
          <span className="section-kicker" aria-hidden="true">02</span>
        </div>

        {catalogState === 'ready' && (
          <>
            <label className="catalog-search-label" htmlFor="catalog-search">{homeMessages.searchLabel}</label>
            <input
              id="catalog-search"
              className="catalog-search"
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={homeMessages.searchPlaceholder}
            />
            {filteredTools.length > 0 ? (
              <div className="tool-grid">
                {filteredTools.map((tool) => (
                  <Link className="tool-card" href={`/tools/${encodeURIComponent(tool.slug)}`} key={tool.slug}>
                    <div className="category-card-top">
                      <span className="category-icon" aria-hidden="true">{tool.title.slice(0, 1)}</span>
                      <span className="tool-category">{messages.shell.categories[tool.category]}</span>
                    </div>
                    <h3>{tool.title}</h3>
                    <p>{tool.description}</p>
                    <span className="tool-card-format">{tool.extensions.join(', ')}</span>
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
                  <span className="category-icon" aria-hidden="true">{category.label.slice(0, 1)}</span>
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
