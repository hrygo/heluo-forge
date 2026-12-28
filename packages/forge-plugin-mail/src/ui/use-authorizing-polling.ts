import * as React from 'react';
import type { MailSharedStore } from './types.ts';

/**
 * Poll GET /bootstrap every 1s ONLY while `authState === 'authorizing'`
 * (max 300s, pauses when document is hidden, refreshes immediately on resume).
 */
export function useAuthorizingPolling(authState: string | null | undefined, store: MailSharedStore): void {
  React.useEffect(() => {
    if (authState !== 'authorizing') return undefined;
    const deadline = Date.now() + 300_000;
    let timer = 0;
    const onVis = () => {
      if (!document.hidden) void store.refreshBootstrap();
    };
    const tick = () => {
      if (Date.now() > deadline) {
        window.clearInterval(timer);
        document.removeEventListener('visibilitychange', onVis);
        return;
      }
      if (document.hidden) return;
      void store.refreshBootstrap();
    };
    timer = window.setInterval(tick, 1000);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [authState, store]);
}
