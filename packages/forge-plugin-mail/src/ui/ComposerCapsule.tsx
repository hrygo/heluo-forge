import * as React from 'react';
import { CountText } from '@heluo/forge-ui/patterns';
import type { MailSharedStore } from './types.ts';

export interface ComposerCapsuleProps {
  store: MailSharedStore;
}

/**
 * Conversation input capsule (`conversation.input.left`, order 25).
 * Strictly fail-closed: renders `null` until `/bootstrap` resolves and confirms
 * no legacy `dsh-mail` conflict (`CORP-DSH-PLAN-051 §4.3`).
 */
export function ComposerCapsule({ store }: ComposerCapsuleProps) {
  const [snap, setSnap] = React.useState(() => store.getSnapshot());
  React.useEffect(() => store.subscribe(() => setSnap(store.getSnapshot())), [store]);

  if (!snap.initialized || snap.bootstrap === null || snap.bootstrap.legacyConflict?.detected === true) {
    return null;
  }

  const auth = snap.bootstrap.auth;
  const isConnected = !snap.iamDenied && auth.state === 'connected';
  const needsLogin = !snap.iamDenied && (auth.state === 'needs-login' || auth.state === 'unavailable');
  const dotTone = snap.offline
    ? 'idle'
    : needsLogin
      ? 'warn'
      : isConnected
        ? 'ok'
        : 'idle';

  const unread = isConnected && typeof snap.bootstrap.unreadCount === 'number' && snap.bootstrap.unreadCount > 0
    ? snap.bootstrap.unreadCount
    : null;
  const activeDrafts = isConnected && typeof snap.bootstrap.activeDraftCount === 'number' && snap.bootstrap.activeDraftCount > 0
    ? snap.bootstrap.activeDraftCount
    : null;

  const handleToggle = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (event.metaKey || event.ctrlKey) {
      store.openMailPanel?.();
      return;
    }
    store.setQuickOverlayOpen?.(!snap.quickOverlayOpen);
  };

  return (
    <div className="fmail-capsule" data-testid="fmail-composer-capsule">
      <button
        type="button"
        className="fmail-capsule-main"
        aria-expanded={Boolean(snap.quickOverlayOpen)}
        aria-label="小原邮件快捷浮窗"
        title="点击展开速览；⌘/Ctrl+点击打开小原邮件面板"
        onClick={handleToggle}
      >
        <span className="fmail-capsule-dot" data-tone={dotTone} aria-hidden="true" />
        <span>小原邮件</span>
        {unread !== null ? (
          <CountText scope="total" value={unread} className="fmail-capsule-badge" ariaLabel={`${unread} 封未读`} />
        ) : null}
        {activeDrafts !== null && unread === null ? (
          <span className="fmail-capsule-badge" data-tone="draft" aria-label={`${activeDrafts} 份本地草稿`}>
            草稿 {activeDrafts}
          </span>
        ) : null}
      </button>
      <button
        type="button"
        className="fmail-capsule-open"
        aria-label="打开小原邮件工作台"
        title="打开小原邮件工作台"
        onClick={() => store.openMailPanel?.()}
      >
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 3h7v7" />
          <path d="M13 3 6 10" />
          <path d="M13 10v3H3V3h3" />
        </svg>
      </button>
    </div>
  );
}
