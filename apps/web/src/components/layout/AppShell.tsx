'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';

import { messages } from '../../messages/id';

export type ThemePreference = 'light' | 'dark';

const shellMessages = messages.shell;

function setDocumentTheme(theme: ThemePreference | null): void {
  if (theme === null) {
    document.documentElement.removeAttribute('data-theme');
    return;
  }
  document.documentElement.dataset.theme = theme;
}

function ThemeButton({ compact = false }: Readonly<{ compact?: boolean }>) {
  const [theme, setTheme] = useState<ThemePreference>('light');

  useEffect(() => {
    const savedTheme = window.localStorage.getItem('berkasly-theme');
    if (savedTheme === 'light' || savedTheme === 'dark') {
      setTheme(savedTheme);
      setDocumentTheme(savedTheme);
    }
  }, []);

  function toggleTheme(): void {
    const nextTheme: ThemePreference = theme === 'light' ? 'dark' : 'light';
    setTheme(nextTheme);
    window.localStorage.setItem('berkasly-theme', nextTheme);
    setDocumentTheme(nextTheme);
  }

  const label = theme === 'light' ? shellMessages.theme.toDark : shellMessages.theme.toLight;
  return (
    <button
      type="button"
      className={compact ? 'theme-button theme-button-compact' : 'theme-button'}
      onClick={toggleTheme}
      aria-label={label}
      title={label}
    >
      <span aria-hidden="true">{theme === 'light' ? '☾' : '☀'}</span>
      {!compact && <span>{theme === 'light' ? shellMessages.theme.light : shellMessages.theme.dark}</span>}
    </button>
  );
}

function Brand(): ReactNode {
  return (
    <Link className="brand" href="/" aria-label={shellMessages.brandHome}>
      <span className="brand-mark" aria-hidden="true">B</span>
      <span className="brand-name">Berkasly</span>
    </Link>
  );
}

function NavLink({ href, children, current, onNavigate }: Readonly<{
  href: string;
  children: ReactNode;
  current: boolean;
  onNavigate: () => void;
}>) {
  return (
    <Link
      className={current ? 'nav-link nav-link-current' : 'nav-link'}
      href={href}
      aria-current={current ? 'page' : undefined}
      onClick={onNavigate}
    >
      {children}
    </Link>
  );
}

export default function AppShell({ children }: Readonly<{ children: ReactNode }>) {
  const pathname = usePathname();
  const [menuOpen, setMenuOpen] = useState(false);
  const onNavigate = () => setMenuOpen(false);

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">{shellMessages.skipToContent}</a>
      <header className="mobile-header">
        <Brand />
        <div className="mobile-actions">
          <ThemeButton compact />
          <button
            type="button"
            className="menu-button"
            aria-expanded={menuOpen}
            aria-controls="primary-navigation"
            aria-label={menuOpen ? shellMessages.closeMenu : shellMessages.openMenu}
            onClick={() => setMenuOpen((open) => !open)}
          >
            <span aria-hidden="true">{menuOpen ? '×' : '☰'}</span>
          </button>
        </div>
      </header>

      <aside className={menuOpen ? 'shell-sidebar shell-sidebar-open' : 'shell-sidebar'}>
        <Brand />
        <nav id="primary-navigation" className="primary-navigation" aria-label={shellMessages.navigation}>
          <p className="nav-heading">{shellMessages.workspace}</p>
          <NavLink href="/" current={pathname === '/'} onNavigate={onNavigate}>{shellMessages.nav.home}</NavLink>
          <NavLink href="/history" current={pathname.startsWith('/history')} onNavigate={onNavigate}>{shellMessages.nav.history}</NavLink>
          <NavLink href="/settings" current={pathname.startsWith('/settings')} onNavigate={onNavigate}>{shellMessages.nav.settings}</NavLink>
          <p className="nav-heading nav-heading-spaced">{shellMessages.categoriesTitle}</p>
          <NavLink href="/#kategori-dokumen" current={false} onNavigate={onNavigate}>{shellMessages.categories.documents}</NavLink>
          <NavLink href="/#kategori-gambar" current={false} onNavigate={onNavigate}>{shellMessages.categories.images}</NavLink>
          <NavLink href="/#kategori-pdf" current={false} onNavigate={onNavigate}>{shellMessages.categories.pdf}</NavLink>
          <NavLink href="/#kategori-kompres" current={false} onNavigate={onNavigate}>{shellMessages.categories.compression}</NavLink>
        </nav>
        <div className="sidebar-footer">
          <p>{shellMessages.ownerLabel}</p>
          <p className="muted-text">{shellMessages.privateWorkspace}</p>
        </div>
      </aside>

      <div className="shell-content">
        <header className="desktop-header">
          <p className="desktop-header-note">{shellMessages.headerNote}</p>
          <ThemeButton />
        </header>
        <main id="main-content" className="shell-main" tabIndex={-1}>{children}</main>
      </div>
    </div>
  );
}
