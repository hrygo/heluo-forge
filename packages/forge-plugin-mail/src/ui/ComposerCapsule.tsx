import * as React from 'react';
import { CountText } from '@heluo/forge-ui/patterns';
import { IconExternalLink, IconMail } from './icons.tsx';
import type { MailSharedStore } from './types.ts';

export interface ComposerCapsuleProps {
  store: MailSharedStore;
  sessionId?: string | null;
}

/**
 * Conversation input capsule (`conversation.input.left`, order 25).
 * Strictly fail-closed: renders `null` until `/bootstrap` resolves and confirms
 * no legacy `dsh-mail` conflict (`CORP-DSH-PLAN-051 §4.3`).
 */
export function ComposerCapsule({ store, sessionId = null }: ComposerCapsuleProps) {
  const [snap, setSnap] = React.useState(() => store.getSnapshot());
  React.useEffect(() => store.subscribe(() => setSnap(store.getSnapshot())), [store]);

  if (!snap.initialized || snap.iamDenied || snap.bootstrap === null || snap.bootstrap.legacyConflict?.detected === true) {
    return null;
  }

  const inEmbeddedMailChat = Boolean(
    sessionId
    && snap.embeddedChat?.open
    && snap.embeddedChat.sessionId === sessionId,
  );
  if (inEmbeddedMailChat) return null;

  const auth = snap.bootstrap.auth;
  const isConnected = auth.state === 'connected';
  const isLocalReadOnly = !isConnected && snap.bootstrap.localReadOnly === true;
  const isAuthorizing = auth.state === 'authorizing';
  const isOfflineOnly = snap.offline && !isLocalReadOnly;
  const isOfflineReadOnly = isLocalReadOnly && (snap.offline || snap.bootstrap.reachability?.reachable === false);
  const isSyncing = isConnected && !snap.offline && Boolean(snap.syncInFlight || snap.bootstrap.sync?.inFlight);
  const needsLogin = !snap.offline && !isAuthorizing && (auth.state === 'needs-login' || auth.state === 'unavailable');
  const dotTone = isOfflineOnly || isOfflineReadOnly
    ? 'idle'
    : isAuthorizing
      ? 'accent'
      : needsLogin
        ? 'warn'
        : isSyncing
          ? 'accent'
          : isConnected
            ? 'ok'
            : 'idle';

  const unread = isConnected && !isOfflineReadOnly && !isOfflineOnly && typeof snap.bootstrap.unreadCount === 'number' && snap.bootstrap.unreadCount > 0
    ? snap.bootstrap.unreadCount
    : null;
  const priorityUnread = isConnected && !isOfflineReadOnly && !isOfflineOnly && typeof snap.priorityUnreadCount === 'number' && snap.priorityUnreadCount > 0
    ? snap.priorityUnreadCount
    : null;
  const activeDrafts = isConnected && typeof snap.bootstrap.activeDraftCount === 'number' && snap.bootstrap.activeDraftCount > 0
    ? snap.bootstrap.activeDraftCount
    : null;
  const pendingCommitments = isConnected && typeof snap.outstandingCommitmentsCount === 'number' && snap.outstandingCommitmentsCount > 0
    ? snap.outstandingCommitmentsCount
    : null;

  const stateSuffix = isOfflineReadOnly
    ? '离线只读'
    : isOfflineOnly
      ? '离线'
      : isAuthorizing
        ? '授权中'
        : needsLogin
          ? '需验证'
          : isSyncing
            ? '同步中'
            : null;

  const tooltipParts = ['点击展开速览', '⌘/Ctrl+点击打开小原邮件面板'];
  if (stateSuffix) tooltipParts.push(`当前状态：${stateSuffix}`);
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
    <div
      className="fmail-capsule"
      data-fmail-capsule-anchor="true"
      data-open={snap.quickOverlayOpen ? 'true' : 'false'}
      data-state={isOfflineReadOnly ? 'offline' : needsLogin ? 'warn' : isSyncing ? 'syncing' : (unread !== null ? 'unread' : 'idle')}
      data-testid="fmail-composer-capsule"
    >
      <button
        type="button"
        className="fmail-capsule-main"
        aria-expanded={Boolean(snap.quickOverlayOpen)}
        aria-label="小原邮件快捷浮窗"
        title={tooltipParts.join('；')}
        onClick={handleToggle}
      >
        <IconMail size={14} className="fmail-capsule-icon" />
        <span className="fmail-capsule-dot" data-tone={dotTone} aria-hidden="true" />
        <span>小原邮件</span>
        {stateSuffix ? (
          <span className="fmail-capsule-state" data-tone={dotTone}>{stateSuffix}</span>
        ) : null}
        {!stateSuffix && unread !== null ? (
          unread > 99 ? (
            <span className="fmail-capsule-badge" aria-label={`${unread} 封未读`}>99+</span>
          ) : (
            <CountText scope="total" value={unread} className="fmail-capsule-badge" ariaLabel={`${unread} 封未读`} />
          )
        ) : null}
        {!stateSuffix && activeDrafts !== null && unread === null ? (
          <span className="fmail-capsule-badge" data-tone="draft" aria-label={`${activeDrafts} 份本地草稿`}>
            草稿 {activeDrafts}
          </span>
        ) : null}
      </button>
      <span className="fmail-capsule-sep" aria-hidden="true" />
      <button
        type="button"
        className="fmail-capsule-open"
        aria-label="展开侧栏伴读"
        title="展开侧栏伴读"
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey) {
            store.openMailPanel?.();
            return;
          }
          if (typeof store.toggleRightPane === 'function') {
            store.toggleRightPane();
          } else {
            store.openMailPanel?.();
          }
        }}
        onDoubleClick={() => {
          store.openMailPanel?.();
        }}
      >
        <IconExternalLink size={12} />
      </button>
    </div>
  );
}
