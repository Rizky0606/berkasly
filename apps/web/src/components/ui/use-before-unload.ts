'use client';

import { useEffect } from 'react';

/**
 * Triggers the browser's native confirmation prompt when the user tries to
 * reload or leave the page while an upload or job is actively in progress.
 */
export function useBeforeUnload(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      // Required for older Chromium/WebKit builds to display the confirmation dialog.
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [active]);
}
