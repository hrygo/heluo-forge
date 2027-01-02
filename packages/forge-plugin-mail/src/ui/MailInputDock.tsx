import * as React from 'react';
import { EMBEDDED_STARTER_PROMPTS, buildEmbeddedStarterDraft } from './embedded-starters.ts';
import { IconAlertTriangle, IconClock, IconMail, IconSparkles, IconX } from './icons.tsx';
import {
  resolveMailAccess,
  selectChatSendCard,
  selectHandoffGuidance,
  type MailSharedStore,
  type SendJobSnapshot,
} from './types.ts';
import { useUndoCountdown } from './use-undo-countdown.ts';

export interface MailInputDockProps {
  store: MailSharedStore;
  sessionId?: string | null;
}

/**
 * Optional `conversation.input.dock` priority strip (`order: 10`).
 * Surfaces live undo-send countdown, unconfirmed/pending confirmation warnings,
 * and dismissible cross-session handoff guidance. While mounted it sets
 * `inputDockMounted` so `MailComposerDock` omits duplicate relay banners.
 */
export function MailInputDock({ store, sessionId = null }: MailInputDockProps) {
  const [snap, setSnap] = React.useState(() => store.getSnapshot());
  const [cancellingId, setCancellingId] = React.useState<string | null>(null);

  React.useEffect(() => store.subscribe(() => setSnap(store.getSnapshot())), [store]);
  React.useEffect(() => {
    store.setInputDockMounted?.(true);
    return () => {
      store.setInputDockMounted?.(false);
    };
  }, [store]);

  const access = resolveMailAccess(snap);
  const conflictDetected = snap.bootstrap?.legacyConflict?.detected === true;
  const visible = !snap.iamDenied && !conflictDetected && access.isConnected;
  const relay = visible ? (snap.relayBanner ?? null) : null;
  const guidance = visible ? selectHandoffGuidance(snap, sessionId) : null;
  const isUndoable = Boolean(relay && relay.kind === 'job' && relay.state === 'pending_undo');
  const refreshedZeroIdRef = React.useRef<string | null>(null);

  // Fallback when MailRightPane does not mount (sidebarRightTabs absent): claim session handoff atomically.
  React.useEffect(() => {
    if (!visible || guidance || !sessionId) return;
    const handoff = store.claimSessionHandoff
      ? store.claimSessionHandoff(sessionId)
      : store.consumeSessionHandoff?.(sessionId);
    if (!handoff || store.claimSessionHandoff) return;
    if (handoff.guidanceText) {
      store.setHandoffGuidance?.({
        text: handoff.guidanceText,
        ...(handoff.messageId ? { messageId: handoff.messageId } : {}),
        ...(handoff.folderId ? { folderId: handoff.folderId } : {}),
      }, sessionId);
    }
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
  }, [guidance, sessionId, store, visible]);

  const handleUndoExpire = React.useCallback(() => {
    if (!isUndoable || !relay?.id) return;
    if (refreshedZeroIdRef.current === relay.id) return;
    refreshedZeroIdRef.current = relay.id;
    void store.refreshBootstrap();
  }, [isUndoable, relay?.id, store]);

  const { remainingMs: undoRemainingMs } = useUndoCountdown(
    isUndoable ? relay?.cancelBefore : null,
    isUndoable,
    { intervalMs: 200, onExpire: handleUndoExpire },
  );

  const remainSec = relay?.cancelBefore
    ? Math.max(0, Math.ceil(undoRemainingMs / 1000))
    : null;

  const inEmbeddedMailChat = Boolean(
    visible
    && sessionId
    && snap.embeddedChat?.open
    && snap.embeddedChat.sessionId === sessionId,
  );
  const showEmbeddedStarters = Boolean(
    inEmbeddedMailChat
    && snap.embeddedChat?.linkedMessageId
    && snap.embeddedChat?.sessionBlank === false,
  );

  if (!visible || (!relay && !guidance && !showEmbeddedStarters)) return null;

  const handleStarterClick = (promptText: string) => {
    const spec = buildEmbeddedStarterDraft(snap.embeddedChat, promptText);
    store.setEmbeddedChatState?.({
      pendingPrompt: spec.prompt,
      pendingShortPrompt: spec.shortPrompt ?? null,
      pendingReference: spec.reference ?? null,
      pendingPromptNonce: Date.now(),
    });
  };

  const needsVerify = Boolean(
    relay && (
      relay.state === 'sent_unknown'
      || relay.kind === 'confirmation'
      || relay.state === 'pending_confirmation'
    ),
  );

  const openRelayDetail = () => {
    if (!relay) return;
    if (relay.kind === 'job' && relay.state === 'sent_unknown') {
      store.requestNavigation?.({ view: 'mail', openReconcile: true });
      store.openMailPanel?.();
      return;
    }
    store.requestNavigation?.(
      relay.draftId
        ? { view: 'mail', draftId: relay.draftId }
        : { view: 'mail', openDrafts: true },
    );
    store.openMailPanel?.();
  };

  const handleCancelUndo = async () => {
    if (!relay || cancellingId === relay.id) return;
    setCancellingId(relay.id);
    try {
      const res = await store.apiFetch<SendJobSnapshot>(
        `/send-jobs/${encodeURIComponent(relay.id)}/cancel`,
        { method: 'POST', body: JSON.stringify({}) },
      );
      if (res.ok) {
        store.announce('已撤销本次发送，草稿已保留');
        store.setSummaryCounts?.({ relayBanner: null });
        const curCard = selectChatSendCard(store.getSnapshot(), sessionId);
        if (curCard && curCard.phase === 'undo_countdown' && curCard.sendJobId === relay.id) {
          store.setChatSendCard?.({
            ...curCard,
            phase: 'draft',
            sendJobId: undefined,
            cancelBefore: null,
            updatedAt: Date.now(),
          }, sessionId);
        }
        await store.refreshBootstrap();
      } else {
        store.announce('撤销窗口可能已结束，请在小原邮件中查看发送状态');
        await store.refreshBootstrap();
      }
    } finally {
      setCancellingId((prev) => (prev === relay.id ? null : prev));
    }
  };

  return (
    <div className="fmail-input-dock" data-testid="fmail-input-dock" role="region" aria-label="小原邮件提示条">
      {relay ? (
        <div
          className="fmail-input-dock-row"
          data-tone={needsVerify || isUndoable ? 'warn' : 'neutral'}
          data-testid="fmail-input-dock-relay"
        >
          <span className="fmail-input-dock-main">
            {needsVerify ? <IconAlertTriangle size={13} /> : isUndoable ? <IconClock size={13} /> : <IconMail size={13} />}
            <span className="fmail-input-dock-text">
              {isUndoable && relay.recipientSummary ? `${relay.label} · 致 ${relay.recipientSummary}` : relay.label}
            </span>
            {isUndoable && remainSec !== null ? (
              <span className="fmail-input-dock-badge" data-testid="fmail-input-dock-countdown">
                {remainSec > 0 ? `剩余 ${remainSec} 秒` : '正在提交'}
              </span>
            ) : null}
          </span>
          <span className="fmail-input-dock-actions">
            <button
              type="button"
              className="fmail-input-dock-btn"
              onClick={openRelayDetail}
            >
              {needsVerify ? '立即核对' : '查看详情'}
            </button>
            {isUndoable ? (
              <button
                type="button"
                className="fmail-input-dock-btn fmail-input-dock-btn-warn"
                disabled={cancellingId === relay.id || (remainSec !== null && remainSec <= 0)}
                onClick={() => void handleCancelUndo()}
              >
                {cancellingId === relay.id ? '撤销中…' : '撤销发送'}
              </button>
            ) : null}
          </span>
        </div>
      ) : null}
      {guidance ? (
        <div
          className="fmail-input-dock-row"
          data-tone="accent"
          data-testid="fmail-input-dock-guidance"
        >
          <span className="fmail-input-dock-main">
            <IconSparkles size={13} />
            <span className="fmail-input-dock-text">{guidance.text}</span>
          </span>
          <span className="fmail-input-dock-actions">
            {guidance.messageId ? (
              <button
                type="button"
                className="fmail-input-dock-btn"
                onClick={() => {
                  store.openRightPane?.({
                    mode: 'read',
                    messageId: guidance.messageId!,
                    ...(guidance.folderId ? { folderId: guidance.folderId } : {}),
                  }, sessionId);
                }}
              >
                打开伴读
              </button>
            ) : null}
            <button
              type="button"
              className="fmail-input-dock-dismiss"
              aria-label="收起提示"
              title="收起提示"
              onClick={() => store.setHandoffGuidance?.(null, sessionId)}
            >
              <IconX size={12} />
            </button>
          </span>
        </div>
      ) : null}
      {showEmbeddedStarters ? (
        <div
          className="fmail-input-dock-starters"
          aria-label="快捷提问"
          data-testid="fmail-input-dock-starters"
        >
          {EMBEDDED_STARTER_PROMPTS.map((item) => (
            <button
              key={item.id}
              type="button"
              className="fmail-input-dock-starter-pill"
              onClick={() => handleStarterClick(item.prompt)}
            >
              {item.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
