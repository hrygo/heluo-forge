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
  const priorityUnread = isConnected && typeof snap.priorityUnreadCount === 'number' && snap.priorityUnreadCount > 0
    ? snap.priorityUnreadCount
    : null;
  const activeDrafts = isConnected && typeof snap.bootstrap.activeDraftCount === 'number' && snap.bootstrap.activeDraftCount > 0
    ? snap.bootstrap.activeDraftCount
    : null;
  const pendingCommitments = isConnected && typeof snap.outstandingCommitmentsCount === 'number' && snap.outstandingCommitmentsCount > 0
    ? snap.outstandingCommitmentsCount
    : null;

  const tooltipParts = ['点击展开速览', '⌘/Ctrl+点击打开小原邮件面板'];
  if (priorityUnread !== null) tooltipParts.push(`重点未读 ${priorityUnread} 封`);
  if (unread !== null) tooltipParts.push(`未读 ${unread} 封`);
  if (activeDrafts !== null) tooltipParts.push(`本地草稿 ${activeDrafts} 份`);
  if (pendingCommitments !== null) tooltipParts.push(`待回执派单 ${pendingCommitments} 项`);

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
        title={tooltipParts.join('；')}
        onClick={handleToggle}
      >
        <span className="fmail-capsule-dot" data-tone={dotTone} aria-hidden="true" />
        <span>小原邮件</span>
        {priorityUnread !== null ? (
          <CountText
            scope="total"
            value={priorityUnread}
            className="fmail-capsule-badge fmail-capsule-badge-danger"
            ariaLabel={`${priorityUnread} 封重点未读`}
          />
        ) : null}
        {unread !== null && priorityUnread === null ? (
          <CountText scope="total" value={unread} className="fmail-capsule-badge" ariaLabel={`${unread} 封未读`} />
        ) : null}
        {activeDrafts !== null && unread === null && priorityUnread === null ? (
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
