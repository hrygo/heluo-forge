import * as React from 'react';
import { formatReplyForwardSubject } from './compose-helpers.ts';
import { IconBookmark, IconReply } from './icons.tsx';
import {
  resolveMailAccess,
  selectLinkedContext,
  selectRightPaneTarget,
  type MailSharedStore,
} from './types.ts';

export interface MailAssistantActionsProps {
  store: MailSharedStore;
  sessionId?: string | null;
  messageId?: string | null;
  turnText?: string;
  isMailTurn?: boolean;
}

function deriveKnowledgeTitle(text: string, fallbackSubject?: string): string {
  if (fallbackSubject && fallbackSubject.trim()) {
    return fallbackSubject.trim().slice(0, 60);
  }
  const firstLine = text
    .split(/\r?\n/u)
    .map((line) => line.replace(/^[#>*\-\d.\s]+/u, '').trim())
    .find(Boolean);
  return (firstLine || '邮件分析摘要').slice(0, 60);
}

/**
 * Optional `conversation.chat.assistant-actions` reverse-action strip (`order: 30`).
 * Appears ONLY on mail-related assistant turns inside `MessageIconActions.extraActions`.
 * Strictly draft-only:
 * - "写入回复草稿" prefills the right-pane reply editor without auto-sending.
 * - "沉淀为知识" creates an unconfirmed `ai_assisted` draft card only.
 */
export function MailAssistantActions({
  store,
  sessionId = null,
  messageId = null,
  turnText,
  isMailTurn,
}: MailAssistantActionsProps) {
  const [snap, setSnap] = React.useState(() => store.getSnapshot());
  const [savingKnowledge, setSavingKnowledge] = React.useState(false);

  React.useEffect(() => store.subscribe(() => setSnap(store.getSnapshot())), [store]);

  const access = resolveMailAccess(snap);
  const conflict = snap.bootstrap?.legacyConflict?.detected === true;
  if (snap.iamDenied || conflict || !access.isConnected) return null;

  const resolved = typeof turnText === 'string' && typeof isMailTurn === 'boolean'
    ? { text: turnText, isMailRelated: isMailTurn }
    : (messageId ? store.resolveAssistantTurnText?.(sessionId, messageId) ?? null : null);

  if (!resolved || !resolved.isMailRelated) return null;
  const cleanText = resolved.text.trim();
  if (!cleanText) return null;

  const paneTarget = selectRightPaneTarget(snap, sessionId);
  const linked = selectLinkedContext(snap, sessionId);
  const targetMessageId = paneTarget?.messageId ?? linked?.messageId ?? null;
  const targetFolderId = paneTarget?.folderId ?? linked?.folderId;
  const targetSubject = linked?.subject;

  const inEmbeddedMailChat = Boolean(
    sessionId
    && snap.embeddedChat?.open
    && snap.embeddedChat.sessionId === sessionId,
  );

  const handlePrefillReply = () => {
    if (!targetMessageId) {
      store.setChatSendCard?.({
        phase: 'draft',
        to: [],
        subject: '',
        text: cleanText,
        updatedAt: Date.now(),
      }, sessionId);
      store.announce('已生成待发送草稿卡片 · 请补充收件人并人工确认');
      return;
    }
    const immediateTo = linked?.fromEmail ? [linked.fromEmail] : [];
    const fallbackSubject = targetSubject ? formatReplyForwardSubject(targetSubject, 'reply') : '回复草稿';
    if (inEmbeddedMailChat) {
      store.requestNavigation?.({
        view: 'mail',
        messageId: targetMessageId,
        ...(targetFolderId ? { folderId: targetFolderId } : {}),
        composeReplyMessageId: targetMessageId,
      });
      store.setChatSendCard?.({
        phase: 'draft',
        sourceMessageId: targetMessageId,
        sourceFolderId: targetFolderId ?? null,
        to: immediateTo,
        subject: fallbackSubject,
        text: cleanText,
        updatedAt: Date.now(),
      }, sessionId);
      store.announce('已在小原邮件中定位回复草稿 · 发信仍需人工确认');
      return;
    }
    store.openRightPane?.({
      mode: 'reply',
      messageId: targetMessageId,
      ...(targetFolderId ? { folderId: targetFolderId } : {}),
      prefillReplyText: cleanText,
      prefillSource: 'assistant',
      prefillNonce: Date.now(),
    }, sessionId);
    store.setChatSendCard?.({
      phase: 'draft',
      sourceMessageId: targetMessageId,
      sourceFolderId: targetFolderId ?? null,
      to: immediateTo,
      subject: fallbackSubject,
      text: cleanText,
      updatedAt: Date.now(),
    }, sessionId);
    store.setHandoffGuidance?.({
      text: '已同步建议回复至右侧伴读草稿 · 发信仍需人工确认',
      messageId: targetMessageId,
      ...(targetFolderId ? { folderId: targetFolderId } : {}),
    }, sessionId);
    store.announce('已同步建议回复至右侧伴读草稿 · 发信仍需人工确认');
  };

  const handleSaveKnowledgeDraft = async () => {
    if (savingKnowledge) return;
    setSavingKnowledge(true);
    try {
      const res = await store.apiFetch<{ cardId?: string }>('/knowledge', {
        method: 'POST',
        body: JSON.stringify({
          kind: 'summary',
          title: deriveKnowledgeTitle(cleanText, targetSubject),
          summary: cleanText.slice(0, 2000),
          tags: [],
          sourceMessageId: targetMessageId,
          provenance: 'ai_assisted',
        }),
      });
      if (res.ok) {
        store.announce('已保存为知识草稿，请前往知识库核对确认');
      } else {
        store.announce('保存知识草稿失败，请稍后重试');
      }
    } finally {
      setSavingKnowledge(false);
    }
  };

  return (
    <span
      className="fmail-assistant-actions"
      data-testid="fmail-assistant-actions"
      data-compact={inEmbeddedMailChat ? 'true' : undefined}
    >
      <button
        type="button"
        className="fmail-assistant-action-btn"
        aria-label="写入回复草稿"
        title="写入回复草稿"
        onClick={handlePrefillReply}
      >
        <IconReply size={12} />
        <span>{inEmbeddedMailChat ? '写草稿' : '写入回复草稿'}</span>
      </button>
      <button
        type="button"
        className="fmail-assistant-action-btn"
        aria-label="沉淀为知识"
        title="沉淀为知识"
        disabled={savingKnowledge}
        onClick={() => void handleSaveKnowledgeDraft()}
      >
        <IconBookmark size={12} />
        <span>{savingKnowledge ? '保存中…' : (inEmbeddedMailChat ? '存知识' : '沉淀为知识')}</span>
      </button>
    </span>
  );
}
