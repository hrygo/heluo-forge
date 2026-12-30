import * as React from 'react';
import { IconMail } from './icons.tsx';
import { resolveMailAccess, type MailSharedStore } from './types.ts';

export interface MailCompanionHeaderButtonProps {
  store: MailSharedStore;
  sessionId?: string | null;
}

/**
 * Optional `conversation.session.header.utilities` button (`order: 20`).
 * Opens or toggles the right-docked XiaoYuan Mail companion pane without
 * disturbing the active conversation.
 */
export function MailCompanionHeaderButton({ store }: MailCompanionHeaderButtonProps) {
  const [snap, setSnap] = React.useState(() => store.getSnapshot());
  React.useEffect(() => store.subscribe(() => setSnap(store.getSnapshot())), [store]);

  const access = resolveMailAccess(snap);
  const conflict = snap.bootstrap?.legacyConflict?.detected === true;
  if (snap.iamDenied || conflict || !access.canBrowseLocal) return null;

  const hasLinked = Boolean(snap.linkedContext?.messageId);

  const handleClick = () => {
    if (typeof store.toggleRightPane === 'function') {
      store.toggleRightPane();
      return;
    }
    if (snap.linkedContext?.messageId) {
      store.openRightPane?.({
        mode: 'read',
        messageId: snap.linkedContext.messageId,
        ...(snap.linkedContext.folderId ? { folderId: snap.linkedContext.folderId } : {}),
      });
      return;
    }
    store.openMailPanel?.();
  };

  return (
    <span className="fmail-header-utility" data-testid="fmail-header-utility">
      <button
        type="button"
        className="fmail-header-utility-btn"
        data-active={hasLinked ? 'true' : undefined}
        aria-label="打开或切换小原邮件伴读栏"
        title={hasLinked ? `伴读栏：${snap.linkedContext?.subject || '关联邮件'}` : '打开小原邮件伴读栏'}
        onClick={handleClick}
      >
        <IconMail size={14} />
        {hasLinked ? <span className="fmail-header-utility-dot" aria-hidden="true" /> : null}
      </button>
    </span>
  );
}
