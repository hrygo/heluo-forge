import * as React from 'react';
import { useAnimatedPresence } from './use-animated-presence.ts';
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
  const toastRef = React.useRef<HTMLDivElement | null>(null);
  const lastMessageRef = React.useRef('');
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
  }, [snap.statusMessage, snap.statusNonce, store]);

  if (snap.statusMessage) lastMessageRef.current = snap.statusMessage;
  const presence = useAnimatedPresence(Boolean(snap.statusMessage), {
    exitMs: 100,
    elementRef: toastRef,
  });
  const displayMessage = snap.statusMessage || lastMessageRef.current;

  if (!presence.mounted || !displayMessage) return null;
  return (
    <div
      ref={toastRef}
      className="fmail-global-toast"
      data-motion={presence.phase}
      role="status"
      aria-live="polite"
      data-testid="fmail-global-toast"
    >
      {displayMessage}
    </div>
  );
}
