import * as React from 'react';
import type { MailSharedStore } from './types.ts';

export interface GlobalToastProps {
  store: MailSharedStore;
}

/**
 * Host-level toast mounted alongside QuickOverlay inside `shell.overlay`.
 * Registers `globalToastMounted` so `App.tsx` suppresses its duplicate inline toast.
 */
export function GlobalToast({ store }: GlobalToastProps) {
  const [snap, setSnap] = React.useState(() => store.getSnapshot());
  React.useEffect(() => store.subscribe(() => setSnap(store.getSnapshot())), [store]);

  React.useEffect(() => {
    store.setGlobalToastMounted?.(true);
    return () => {
      store.setGlobalToastMounted?.(false);
    };
  }, [store]);

  React.useEffect(() => {
    if (!snap.statusMessage) return undefined;
    const timer = setTimeout(() => store.announce(''), 3500);
    return () => clearTimeout(timer);
  }, [snap.statusMessage, store]);

  if (!snap.statusMessage) return null;
  return (
    <div className="fmail-global-toast" role="status" aria-live="polite" data-testid="fmail-global-toast">
      {snap.statusMessage}
    </div>
  );
}
