import * as React from 'react';
import { IconMail } from './icons.tsx';
import { resolveMailAccess, selectLinkedContext, selectRightPaneOpen, type MailSharedStore } from './types.ts';

export interface MailCompanionHeaderButtonProps {
  store: MailSharedStore;
  sessionId?: string | null;
}

/**
 * Optional `conversation.session.header.utilities` button (`order: 20`).
 * Opens or toggles the right-docked XiaoYuan Mail companion pane without
 * disturbing the active conversation.
 */
export function MailCompanionHeaderButton({ store, sessionId = null }: MailCompanionHeaderButtonProps) {
  const [snap, setSnap] = React.useState(() => store.getSnapshot());
  React.useEffect(() => store.subscribe(() => setSnap(store.getSnapshot())), [store]);

  const access = resolveMailAccess(snap);
  const conflict = snap.bootstrap?.legacyConflict?.detected === true;
  if (snap.iamDenied || conflict || !access.canBrowseLocal) return null;

  const linked = selectLinkedContext(snap, sessionId);
  const hasLinked = Boolean(linked?.messageId);
  const paneOpen = selectRightPaneOpen(snap, sessionId);

  const handleClick = () => {
    if (typeof store.toggleRightPane === 'function') {
      store.toggleRightPane(sessionId);
      return;
    }
    if (linked?.messageId) {
      store.openRightPane?.({
        mode: 'read',
        messageId: linked.messageId,
        ...(linked.folderId ? { folderId: linked.folderId } : {}),
      }, sessionId);
      return;
    }
    store.openMailPanel?.();
  };

  return (
    <span className="fmail-header-utility" data-testid="fmail-header-utility">
      <button
        type="button"
        className="fmail-header-utility-btn"
        data-active={paneOpen || hasLinked ? 'true' : undefined}
        aria-pressed={paneOpen}
        aria-label={paneOpen ? '收起小原邮件伴读栏' : '打开小原邮件伴读栏'}
        title={paneOpen ? '收起小原邮件伴读栏' : (hasLinked ? `伴读栏：${linked?.subject || '关联邮件'}` : '打开小原邮件伴读栏')}
        onClick={handleClick}
      >
        <IconMail size={14} />
        <span className="fmail-header-utility-label">{paneOpen ? '收起伴读' : '伴读'}</span>
        {hasLinked && !paneOpen ? <span className="fmail-header-utility-dot" aria-hidden="true" /> : null}
      </button>
    </span>
  );
}
