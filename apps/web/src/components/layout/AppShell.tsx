'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';

import { messages } from '../../messages/id';
import { BrandFolderIcon, CloseIcon, MenuIcon, MoonIcon, SunIcon } from '../ui/Icons';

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
      className={compact ? 'theme-button theme-button-compact' : 'theme-button theme-button-compact'}
      onClick={toggleTheme}
      aria-label={label}
      title={label}
    >
      {theme === 'light' ? <MoonIcon size={18} /> : <SunIcon size={18} />}
    </button>
  );
}

function Brand(): ReactNode {
  return (
    <Link className="brand" href="/" aria-label={shellMessages.brandHome}>
      <span className="brand-mark" aria-hidden="true">
        <BrandFolderIcon size={18} />
      </span>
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
  const isHome = pathname === '/';
  const isHistory = pathname.startsWith('/history') || pathname.startsWith('/jobs');
  const isCatalog = pathname.startsWith('/tools');
  const isSettings = pathname.startsWith('/settings');

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">{shellMessages.skipToContent}</a>

      <div className="shell-topbar-wrap">
        <header className="desktop-header shell-topbar">
          <div className="shell-topbar-left">
            <Brand />
            <nav className="desktop-nav" aria-label={shellMessages.navigation}>
              <NavLink href="/" current={isHome} onNavigate={onNavigate}>{shellMessages.nav.home}</NavLink>
              <NavLink href="/history" current={isHistory} onNavigate={onNavigate}>{shellMessages.nav.history}</NavLink>
              <NavLink href="/#katalog-alat" current={isCatalog} onNavigate={onNavigate}>{shellMessages.nav.catalog}</NavLink>
              <NavLink href="/settings" current={isSettings} onNavigate={onNavigate}>{shellMessages.nav.settings}</NavLink>
            </nav>
          </div>
          <div className="shell-topbar-right">
            <p className="desktop-header-note">{shellMessages.headerNote}</p>
            <ThemeButton />
          </div>
        </header>

        <header className="mobile-header shell-topbar-mobile">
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
              {menuOpen ? <CloseIcon size={18} /> : <MenuIcon size={18} />}
            </button>
          </div>
        </header>

        <nav
          id="primary-navigation"
          className={menuOpen ? 'mobile-nav-drawer mobile-nav-drawer-open' : 'mobile-nav-drawer'}
          aria-label={shellMessages.navigation}
        >
          <NavLink href="/" current={isHome} onNavigate={onNavigate}>{shellMessages.nav.home}</NavLink>
          <NavLink href="/history" current={isHistory} onNavigate={onNavigate}>{shellMessages.nav.history}</NavLink>
          <NavLink href="/#katalog-alat" current={isCatalog} onNavigate={onNavigate}>{shellMessages.nav.catalog}</NavLink>
          <NavLink href="/settings" current={isSettings} onNavigate={onNavigate}>{shellMessages.nav.settings}</NavLink>
        </nav>
      </div>

      <main id="main-content" className="shell-main" tabIndex={-1}>{children}</main>
    </div>
  );
}
