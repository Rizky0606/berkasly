'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

export type PendingLeaveAction =
  | { type: 'reload' }
  | { type: 'navigate'; href: string };

export interface UseNavigationGuardOptions {
  active: boolean;
  onNavigate: (href: string) => void;
}

/**
 * Intercepts keyboard reloads (F5, Ctrl/Cmd+R) and internal link clicks so the
 * app can render a custom ConfirmDialog instead of losing in-progress uploads or
 * unsent tool state. Keeps a native `beforeunload` fallback for browser chrome
 * actions (tab close / address-bar reload) where browsers forbid custom UI.
 */
export function useNavigationGuard({ active, onNavigate }: Readonly<UseNavigationGuardOptions>) {
  const [pendingAction, setPendingAction] = useState<PendingLeaveAction | null>(null);
  const bypassRef = useRef(false);

  useEffect(() => {
    if (!active) {
      bypassRef.current = false;
      setPendingAction(null);
      return;
    }

    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (bypassRef.current) return;
      event.preventDefault();
      // Required for older Chromium/WebKit builds to display the confirmation dialog.
      event.returnValue = '';
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (bypassRef.current) return;
      const key = event.key.toLowerCase();
      const isF5 = event.key === 'F5';
      const isModR = (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && key === 'r';
      if (!isF5 && !isModR) return;
      event.preventDefault();
      setPendingAction({ type: 'reload' });
    };

    const handleClick = (event: MouseEvent) => {
      if (bypassRef.current) return;
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest('a[href]');
      if (!(anchor instanceof HTMLAnchorElement)) return;
      if (anchor.hasAttribute('download') || anchor.target === '_blank') return;

      const rawHref = anchor.getAttribute('href');
      if (rawHref === null || rawHref.startsWith('#')) return;

      let url: URL;
      try {
        url = new URL(anchor.href, window.location.href);
      } catch {
        return;
      }
      if (url.origin !== window.location.origin) return;
      if (url.pathname === window.location.pathname && url.search === window.location.search) return;

      event.preventDefault();
      event.stopPropagation();
      setPendingAction({ type: 'navigate', href: `${url.pathname}${url.search}${url.hash}` });
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('click', handleClick, true);

    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('click', handleClick, true);
    };
  }, [active]);

  const cancelLeave = useCallback(() => {
    setPendingAction(null);
  }, []);

  const confirmLeave = useCallback(() => {
    const action = pendingAction;
    if (action === null) return;
    bypassRef.current = true;
    setPendingAction(null);
    if (action.type === 'reload') {
      window.location.reload();
      return;
    }
    onNavigate(action.href);
  }, [onNavigate, pendingAction]);

  return { pendingAction, confirmLeave, cancelLeave };
}
