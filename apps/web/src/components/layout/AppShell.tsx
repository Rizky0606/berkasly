'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState, type MouseEvent, type ReactNode } from 'react';

import { messages } from '../../messages/id';
import {
  BrandFolderIcon,
  GridIcon,
  HistoryIcon,
  HomeIcon,
  MoonIcon,
  QueueIcon,
  SettingsIcon,
  SunIcon
} from '../ui/Icons';

export type ThemePreference = 'light' | 'dark';

const shellMessages = messages.shell;

interface ViewTransitionLike {
  ready: Promise<void>;
  finished: Promise<void>;
}

type DocumentWithViewTransition = Document & {
  startViewTransition?: (update: () => void) => ViewTransitionLike;
};

let themeFallbackTimer: number | undefined;
let activeThemeTransitionId = 0;

function setDocumentTheme(theme: ThemePreference | null): void {
  if (theme === null) {
    document.documentElement.removeAttribute('data-theme');
    return;
  }
  document.documentElement.dataset.theme = theme;
}

function animateThemeChange(nextTheme: ThemePreference, originX: number, originY: number, apply: () => void): void {
  const prefersReducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
  if (prefersReducedMotion) {
    apply();
    setDocumentTheme(nextTheme);
    return;
  }

  const root = document.documentElement;
  const doc = document as DocumentWithViewTransition;

  if (typeof doc.startViewTransition === 'function') {
    const endRadius = Math.hypot(
      Math.max(originX, window.innerWidth - originX),
      Math.max(originY, window.innerHeight - originY)
    );
    root.style.setProperty('--theme-transition-x', `${originX}px`);
    root.style.setProperty('--theme-transition-y', `${originY}px`);
    root.style.setProperty('--theme-transition-radius', `${endRadius}px`);
    const transitionId = ++activeThemeTransitionId;
    root.dataset.themeTransition = 'reveal';

    const transition = doc.startViewTransition(() => {
      apply();
      setDocumentTheme(nextTheme);
    });

    void transition.finished
      .catch(() => undefined)
      .finally(() => {
        if (activeThemeTransitionId === transitionId) {
          delete root.dataset.themeTransition;
        }
      });
    return;
  }

  // Fallback crossfade for browsers without View Transitions API.
  root.dataset.themeTransition = 'fade';
  apply();
  setDocumentTheme(nextTheme);
  if (themeFallbackTimer !== undefined) window.clearTimeout(themeFallbackTimer);
  themeFallbackTimer = window.setTimeout(() => {
    delete root.dataset.themeTransition;
    themeFallbackTimer = undefined;
  }, 360);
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

  function toggleTheme(event: MouseEvent<HTMLButtonElement>): void {
    const nextTheme: ThemePreference = theme === 'light' ? 'dark' : 'light';
    window.localStorage.setItem('berkasly-theme', nextTheme);
    const rect = event.currentTarget.getBoundingClientRect();
    const originX = rect.left + rect.width / 2;
    const originY = rect.top + rect.height / 2;
    animateThemeChange(nextTheme, originX, originY, () => {
      setTheme(nextTheme);
    });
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
      <span key={theme} className="theme-icon-swap" aria-hidden="true">
        {theme === 'light' ? <MoonIcon size={18} /> : <SunIcon size={18} />}
      </span>
    </button>
  );
}

function Brand(): ReactNode {
  return (
    <Link className="brand" href="/" aria-label={shellMessages.brandHome}>
      <span className="brand-mark" aria-hidden="true">
        <BrandFolderIcon size={24} />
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

function BottomNavLink({ href, label, icon, current }: Readonly<{
  href: string;
  label: string;
  icon: ReactNode;
  current: boolean;
}>) {
  return (
    <Link
      className={current ? 'mobile-bottom-link mobile-bottom-link-current' : 'mobile-bottom-link'}
      href={href}
      aria-current={current ? 'page' : undefined}
    >
      <span className="mobile-bottom-icon" aria-hidden="true">{icon}</span>
      <span className="mobile-bottom-label">{label}</span>
    </Link>
  );
}

export default function AppShell({ children }: Readonly<{ children: ReactNode }>) {
  const pathname = usePathname();
  const noop = () => undefined;
  const isHome = pathname === '/';
  const isHistory = pathname.startsWith('/history') || pathname.startsWith('/jobs');
  const isCatalog = pathname.startsWith('/tools');
  const isSettings = pathname.startsWith('/settings');
  const isOps = pathname.startsWith('/ops');

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">{shellMessages.skipToContent}</a>

      <div className="shell-topbar-wrap">
        <header className="desktop-header shell-topbar">
          <div className="shell-topbar-left">
            <Brand />
            <nav className="desktop-nav" aria-label={shellMessages.navigation}>
              <NavLink href="/" current={isHome} onNavigate={noop}>{shellMessages.nav.home}</NavLink>
              <NavLink href="/history" current={isHistory} onNavigate={noop}>{shellMessages.nav.history}</NavLink>
              <NavLink href="/ops" current={isOps} onNavigate={noop}>{shellMessages.nav.ops}</NavLink>
              <NavLink href="/#katalog-alat" current={isCatalog} onNavigate={noop}>{shellMessages.nav.catalog}</NavLink>
              <NavLink href="/settings" current={isSettings} onNavigate={noop}>{shellMessages.nav.settings}</NavLink>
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
          </div>
        </header>
      </div>

      <main id="main-content" className="shell-main" tabIndex={-1}>{children}</main>

      <nav
        id="primary-navigation"
        className="mobile-bottom-nav"
        aria-label={shellMessages.navigation}
      >
        <BottomNavLink href="/" label={shellMessages.nav.home} icon={<HomeIcon size={19} />} current={isHome} />
        <BottomNavLink href="/history" label={shellMessages.nav.history} icon={<HistoryIcon size={19} />} current={isHistory} />
        <BottomNavLink href="/ops" label={shellMessages.nav.ops} icon={<QueueIcon size={19} />} current={isOps} />
        <BottomNavLink href="/#katalog-alat" label={shellMessages.nav.catalogShort} icon={<GridIcon size={19} />} current={isCatalog} />
        <BottomNavLink href="/settings" label={shellMessages.nav.settings} icon={<SettingsIcon size={19} />} current={isSettings} />
      </nav>
    </div>
  );
}
