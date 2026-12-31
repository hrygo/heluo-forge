import * as React from 'react';
import { IconMail, IconX } from './icons.tsx';
import {
  selectLinkedContext,
  selectRightPaneOpen,
  type MailSharedStore,
} from './types.ts';

export interface MailComposerDockProps {
  store: MailSharedStore;
  sessionId?: string | null;
}

/**
 * Optional `conversation.composer.dock` strip showing the removable linked mail
 * context chip, plus the relay banner fallback when `conversation.input.dock` is
 * unavailable. Renders nothing when signed out or when neither chip has data.
 */
export function MailComposerDock({ store, sessionId = null }: MailComposerDockProps) {
  const [snap, setSnap] = React.useState(() => store.getSnapshot());
  React.useEffect(() => store.subscribe(() => setSnap(store.getSnapshot())), [store]);

  const isConnected = !snap.iamDenied && snap.bootstrap?.auth?.state === 'connected';
  const relay = snap.inputDockMounted ? null : (snap.relayBanner ?? null);
  const linked = selectLinkedContext(snap, sessionId);
  const paneSynced = Boolean(linked && selectRightPaneOpen(snap, sessionId));

  React.useEffect(() => {
    if (!isConnected || linked || !sessionId) return;
    const handoff = store.claimSessionHandoff
      ? store.claimSessionHandoff(sessionId)
      : store.consumeSessionHandoff?.(sessionId);
    if (!handoff || store.claimSessionHandoff) return;
    if (handoff.messageId && handoff.spamState !== 'spam') {
      store.setLinkedContext?.({
        messageId: handoff.messageId,
        ...(handoff.folderId ? { folderId: handoff.folderId } : {}),
        subject: handoff.subject || '关联邮件',
        ...(handoff.spamState ? { spamState: handoff.spamState } : {}),
      }, sessionId);
      store.openRightPane?.({
        mode: handoff.mode === 'reply' ? 'reply' : 'read',
        messageId: handoff.messageId,
        ...(handoff.folderId ? { folderId: handoff.folderId } : {}),
      }, sessionId);
    }
    if (handoff.guidanceText) {
      store.setHandoffGuidance?.({
        text: handoff.guidanceText,
        ...(handoff.messageId ? { messageId: handoff.messageId } : {}),
        ...(handoff.folderId ? { folderId: handoff.folderId } : {}),
      }, sessionId);
    }
  }, [isConnected, linked, sessionId, store]);

  if (!isConnected || (!relay && !linked)) return null;

  const relayWarn = Boolean(
    relay && (relay.state === 'sent_unknown' || relay.kind === 'confirmation' || relay.state === 'pending_confirmation'),
  );
  const safeTone = linked?.spamState === 'spam'
    ? 'danger'
    : linked?.spamState === 'unknown'
      ? 'warn'
      : 'ok';

  return (
    <div className="fmail-composer-dock" data-testid="fmail-composer-dock">
      {relay ? (
        <span className="fmail-dock-chip" data-tone={relayWarn ? 'warn' : undefined}>
          <button
            type="button"
            className="fmail-dock-chip-btn"
            onClick={() => {
              store.requestNavigation?.(
                relay.kind === 'confirmation' && relay.draftId
                  ? { view: 'mail', draftId: relay.draftId }
                  : { view: 'mail', openDrafts: true },
              );
              store.openMailPanel?.();
            }}
          >
            <IconMail size={12} />
            <span>{relay.label}</span>
          </button>
        </span>
      ) : null}
      {linked ? (
        <span className="fmail-dock-chip" data-testid="fmail-linked-context-chip">
          <span
            className="fmail-dock-safe-dot"
            data-tone={safeTone}
            aria-hidden="true"
          />
          <button
            type="button"
            className="fmail-dock-chip-btn"
            title={linked.subject || '关联邮件'}
            onClick={() => {
              const opened = store.openRightPane?.({
                mode: 'read',
                messageId: linked.messageId,
                ...(linked.folderId ? { folderId: linked.folderId } : {}),
              }, sessionId);
              if (!opened) {
                store.requestNavigation?.({
                  view: 'mail',
                  messageId: linked.messageId,
                  ...(linked.folderId ? { folderId: linked.folderId } : {}),
                });
                store.openMailPanel?.();
              }
            }}
          >
            <span>关联：{linked.subject || '未命名邮件'}</span>
          </button>
          <button
            type="button"
            className="fmail-dock-chip-remove"
            aria-label="移除关联邮件"
            title="移除关联邮件"
            onClick={() => store.clearLinkedContext?.(sessionId)}
          >
            <IconX size={11} />
          </button>
        </span>
      ) : null}
      {paneSynced ? (
        <span className="fmail-dock-sync-badge" data-testid="fmail-dock-sync-badge">
          伴读已同步
        </span>
      ) : null}
    </div>
  );
}
