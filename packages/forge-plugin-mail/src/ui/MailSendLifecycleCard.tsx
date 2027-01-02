import * as React from 'react';
import { formatDlpRuleLabel } from './dlp-labels.ts';
import {
  IconAlertTriangle,
  IconCheckCircle,
  IconClock,
  IconCompose,
  IconEdit,
  IconPaperclip,
  IconSend,
  IconShieldCheck,
  IconUndoRecall,
  IconX,
} from './icons.tsx';
import { RecipientPicker, type RecipientPickerHandle } from './RecipientPicker.tsx';
import {
  resolveMailAccess,
  selectChatSendCard,
  type ChatSendCardState,
  type DraftSnapshot,
  type MailRecallRequest,
  type MailSharedStore,
  type SendChallenge,
  type SendJobSnapshot,
} from './types.ts';
import { useUndoCountdown } from './use-undo-countdown.ts';

export interface MailSendLifecycleCardProps {
  store: MailSharedStore;
  sessionId?: string | null;
  /** Optional override for static showcases (e.g. dev preview). */
  cardOverride?: ChatSendCardState | null;
}

function makeIdempotencyKey(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function formatChallengeReason(ch: SendChallenge): string {
  if (ch.kind === 'protected_recipients') {
    const addrs = (ch.matchedAddresses ?? []).join('、');
    return `受保护收件人：${addrs || `${ch.count ?? 0} 位`}`;
  }
  const rules = (ch.ruleIds ?? []).map(formatDlpRuleLabel).join('、');
  return `命中安全规则：${rules || '需人工确认内容'}`;
}

function formatBlockedCode(code?: string | null, fallback?: string | null): string {
  if (fallback && fallback.trim()) return fallback.trim();
  switch (code) {
    case 'DLP_BLOCKED':
      return '邮件内容命中安全阻断规则，已拒绝发送。';
    case 'DLP_CONFIRM_REQUIRED':
      return '邮件内容命中敏感确认规则，需人工核对确认后才可发送。';
    case 'SESSION_EXPIRED':
      return '邮箱连接已过期，重新验证后可继续发送。';
    case 'SAFETY_UNAVAILABLE':
      return '安全检查服务暂不可用，已阻断发送以保障数据安全。';
    case 'PROTECTED_RECIPIENT':
      return '包含受保护收件人，需人工核对确认后才可发送。';
    default:
      return '发送前检查未通过，请核对收件人、主题与正文后再试。';
  }
}

/**
 * F22 4-state chat-stream native send lifecycle card:
 * 1. `draft`: recipients/cc/subject/body excerpt/attachments + inline edit + right-pane + manual send
 * 2. `undo_countdown`: 0.1s tabular countdown + progress bar + immediate undo + bounded job settle
 * 3. `sent` / `sent_unknown`: receipt + reconcile + 2-step recall (default focus Cancel)
 * 4. `blocked`: amber card with plain-language reason + edit/reconnect + C3 confirm (default focus Cancel)
 */
export function MailSendLifecycleCard({
  store,
  sessionId = null,
  cardOverride,
}: MailSendLifecycleCardProps) {
  const [snap, setSnap] = React.useState(() => store.getSnapshot());
  const [editing, setEditing] = React.useState(false);
  const [editToList, setEditToList] = React.useState<string[]>([]);
  const [editSubject, setEditSubject] = React.useState('');
  const [editText, setEditText] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [note, setNote] = React.useState('');
  const [noteTone, setNoteTone] = React.useState<'idle' | 'ok' | 'warn' | 'error'>('idle');
  const [recallConfirmOpen, setRecallConfirmOpen] = React.useState(false);
  const [recallState, setRecallState] = React.useState<MailRecallRequest['state'] | null>(null);

  const mountedRef = React.useRef(true);
  const settledJobIdRef = React.useRef<string | null>(null);
  const recipientPickerRef = React.useRef<RecipientPickerHandle | null>(null);
  const cancelConfirmBtnRef = React.useRef<HTMLButtonElement | null>(null);
  const cancelRecallBtnRef = React.useRef<HTMLButtonElement | null>(null);
  const recipientInputId = React.useId();

  React.useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  React.useEffect(() => store.subscribe(() => setSnap(store.getSnapshot())), [store]);

  const conflictDetected = snap.bootstrap?.legacyConflict?.detected === true;
  const access = resolveMailAccess(snap);
  const card = cardOverride !== undefined ? cardOverride : selectChatSendCard(snap, sessionId);
  const isReadOnlyOverride = cardOverride !== undefined;

  const updateCard = React.useCallback((next: ChatSendCardState | null) => {
    if (isReadOnlyOverride) return;
    if (next) store.setChatSendCard?.(next, sessionId);
    else store.clearChatSendCard?.(sessionId);
  }, [isReadOnlyOverride, sessionId, store]);

  React.useEffect(() => {
    if (!card) {
      setEditing(false);
      setRecallConfirmOpen(false);
      return;
    }
    const nextTo = Array.isArray(card.to) ? card.to.filter(Boolean) : [];
    setEditToList(nextTo);
    setEditSubject(card.subject ?? '');
    setEditText(card.text ?? '');
    if (!isReadOnlyOverride && card.phase === 'draft' && nextTo.length === 0) {
      setEditing(true);
    }
    if (card.phase !== 'sent') setRecallConfirmOpen(false);
  }, [card?.draftId, card?.phase, card?.updatedAt, isReadOnlyOverride]);

  // C3 safe default focus: Cancel on blocked confirmable challenges and 2-step recall.
  React.useEffect(() => {
    if (card?.phase === 'blocked' && card.confirmationId) {
      cancelConfirmBtnRef.current?.focus?.();
    }
  }, [card?.confirmationId, card?.phase]);

  React.useEffect(() => {
    if (recallConfirmOpen) {
      cancelRecallBtnRef.current?.focus?.();
    }
  }, [recallConfirmOpen]);

  // Smooth 0.1s undo countdown + bounded GET /send-jobs/:id settle when window expires.
  const isUndoCountdownPhase = !isReadOnlyOverride && card?.phase === 'undo_countdown';
  const { nowMs: now, cancelBeforeMs } = useUndoCountdown(
    isUndoCountdownPhase ? card?.cancelBefore : null,
    isUndoCountdownPhase,
  );

  React.useEffect(() => {
    settledJobIdRef.current = null;
  }, [cancelBeforeMs, card?.phase, card?.sendJobId, isReadOnlyOverride]);

  React.useEffect(() => {
    if (isReadOnlyOverride || !card || (card.phase !== 'undo_countdown' && card.phase !== 'sending') || !card.sendJobId) return undefined;
    if (card.phase === 'undo_countdown' && (!Number.isFinite(cancelBeforeMs) || now < cancelBeforeMs)) return undefined;
    if (settledJobIdRef.current === card.sendJobId) return undefined;
    settledJobIdRef.current = card.sendJobId;
    const jobId = card.sendJobId;
    let cancelled = false;
    let timer: number | null = null;
    const MAX_ATTEMPTS = 20;

    const poll = async (attempt: number) => {
      if (cancelled || !mountedRef.current) return;
      const res = await store.apiFetch<SendJobSnapshot>(`/send-jobs/${encodeURIComponent(jobId)}`);
      if (cancelled || !mountedRef.current) return;
      if (res.ok) {
        const state = res.data.state;
        if (state === 'sent') {
          store.setSummaryCounts?.({ relayBanner: null });
          updateCard({
            ...card,
            phase: 'sent',
            sentMessageId: res.data.sentMessageId ?? null,
            sentAt: res.data.sentAt ?? null,
            updatedAt: Date.now(),
          });
          return;
        }
        if (state === 'cancelled' || state === 'expired_unsent') {
          store.setSummaryCounts?.({ relayBanner: null });
          updateCard({ ...card, phase: 'draft', sendJobId: undefined, cancelBefore: null, updatedAt: Date.now() });
          return;
        }
        if (state === 'sent_unknown') {
          updateCard({
            ...card,
            phase: 'sent_unknown',
            sentMessageId: res.data.sentMessageId ?? null,
            sentAt: res.data.sentAt ?? null,
            updatedAt: Date.now(),
          });
          return;
        }
        if (state === 'failed_known') {
          store.setSummaryCounts?.({ relayBanner: null });
          updateCard({
            ...card,
            phase: 'blocked',
            errorCode: res.data.errorCode ?? 'SEND_FAILED',
            reasonText: '发送未能完成，内容已保留在草稿箱，可修改后重试。',
            confirmationId: null,
            challenges: undefined,
            updatedAt: Date.now(),
          });
          return;
        }
      }
      if (attempt < MAX_ATTEMPTS) {
        const delay = Math.min(2000, 300 + attempt * 150);
        timer = window.setTimeout(() => { void poll(attempt + 1); }, delay);
      }
    };

    void poll(0);
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [cancelBeforeMs, card, isReadOnlyOverride, now, store, updateCard]);

  if (snap.iamDenied || conflictDetected || !card) return null;

  const ensurePersistedAndPatch = async (toList: string[], subjectVal: string, textVal: string): Promise<DraftSnapshot | null> => {
    if (!card.draftId) {
      const created = await store.apiFetch<{ draftId: string; revision: number; draftDigest: string }>('/drafts', {
        method: 'POST',
        body: JSON.stringify({
          kind: card.sourceMessageId ? 'reply' : 'new',
          ...(card.sourceMessageId ? { sourceMessageId: card.sourceMessageId } : {}),
          to: toList,
          cc: card.cc ?? [],
          bcc: card.bcc ?? [],
          subject: subjectVal,
          text: textVal,
        }),
      });
      if (!created.ok) return null;
      const got = await store.apiFetch<DraftSnapshot>(`/drafts/${encodeURIComponent(created.data.draftId)}`);
      return got.ok ? got.data : null;
    }
    const patched = await store.apiFetch<DraftSnapshot>(`/drafts/${encodeURIComponent(card.draftId)}`, {
      method: 'PATCH',
      body: JSON.stringify({
        expectedRevision: card.revision ?? 1,
        patch: {
          to: toList,
          cc: card.cc ?? [],
          bcc: card.bcc ?? [],
          subject: subjectVal,
          text: textVal,
        },
      }),
    });
    return patched.ok ? patched.data : null;
  };

  const handleDismissCard = () => {
    if (busy || isReadOnlyOverride) return;
    if (card.phase === 'blocked' && card.confirmationId) {
      void store.apiFetch(`/confirmations/${encodeURIComponent(card.confirmationId)}/cancel`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
    }
    if (card.phase === 'draft' && card.draftId) {
      store.announce('已收起待发送卡片，草稿仍保存在草稿箱');
    }
    setEditing(false);
    setNote('');
    updateCard(null);
  };

  const handleDiscardDraft = async () => {
    if (busy || isReadOnlyOverride) return;
    setBusy(true);
    setNote('');
    try {
      if (card.draftId) {
        const res = await store.apiFetch(`/drafts/${encodeURIComponent(card.draftId)}`, {
          method: 'DELETE',
        });
        if (!mountedRef.current) return;
        if (!res.ok) {
          setNote('舍弃草稿失败，请稍后重试。');
          setNoteTone('error');
          return;
        }
        void store.refreshBootstrap();
      }
      if (!mountedRef.current) return;
      setEditing(false);
      updateCard(null);
      store.announce('已舍弃草稿');
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const resolveRecipientsForAction = (): { ok: true; values: string[] } | { ok: false } => {
    if (!editing) {
      const existing = Array.isArray(card.to) ? card.to.filter(Boolean) : [];
      return { ok: true, values: existing };
    }
    const committed = recipientPickerRef.current?.commitPending() ?? { values: editToList, invalid: [] };
    if (committed.invalid.length > 0) {
      setNote(`「${committed.invalid.join('、')}」尚未匹配到有效邮箱地址，请从通讯簿候选中选择或输入完整邮箱。`);
      setNoteTone('warn');
      recipientPickerRef.current?.focus();
      return { ok: false };
    }
    return { ok: true, values: committed.values };
  };

  const handleSaveInlineEdit = async () => {
    if (busy || !access.isConnected) return;
    const resolved = resolveRecipientsForAction();
    if (!resolved.ok) return;
    setBusy(true);
    setNote('');
    try {
      const toList = resolved.values;
      const saved = await ensurePersistedAndPatch(toList, editSubject.trim(), editText);
      if (!mountedRef.current) return;
      if (!saved) {
        setNote('保存草稿修改失败，请重试或在右侧工作台编辑。');
        setNoteTone('error');
        return;
      }
      setEditing(false);
      setNote('已保存修改（未发送）。');
      setNoteTone('ok');
      updateCard({
        ...card,
        phase: 'draft',
        draftId: saved.draftId,
        revision: saved.revision,
        draftDigest: saved.draftDigest,
        to: saved.to,
        cc: saved.cc,
        bcc: saved.bcc,
        subject: saved.subject,
        text: editText,
        errorCode: null,
        reasonText: null,
        confirmationId: null,
        challenges: undefined,
        updatedAt: Date.now(),
      });
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleInitiateSend = async () => {
    if (busy || !access.isConnected) return;
    const resolved = resolveRecipientsForAction();
    if (!resolved.ok) return;
    const toList = resolved.values;
    const subjectVal = editing ? editSubject.trim() : card.subject;
    const textVal = editing ? editText : card.text;
    if (toList.length === 0) {
      setNote('请先添加至少一位收件人（输入姓名可自动联想通讯簿）。');
      setNoteTone('warn');
      setEditing(true);
      recipientPickerRef.current?.focus();
      return;
    }
    if (!textVal.trim()) {
      setNote('请先填写邮件正文。');
      setNoteTone('warn');
      setEditing(true);
      return;
    }
    setBusy(true);
    setNote('');
    try {
      const saved = await ensurePersistedAndPatch(toList, subjectVal, textVal);
      if (!mountedRef.current) return;
      if (!saved) {
        setNote('保存草稿失败，发送未启动。');
        setNoteTone('error');
        return;
      }
      setEditing(false);
      const sendRes = await store.apiFetch<
        | { kind: 'job'; sendJobId: string; state: SendJobSnapshot['state']; cancelBefore: string | null }
        | { kind: 'confirmation'; confirmationId: string; challenges: SendChallenge[] }
      >(`/drafts/${encodeURIComponent(saved.draftId)}/send`, {
        method: 'POST',
        body: JSON.stringify({
          expectedRevision: saved.revision,
          expectedDigest: saved.draftDigest,
          idempotencyKey: makeIdempotencyKey('chat_send'),
        }),
      });
      if (!mountedRef.current) return;
      if (!sendRes.ok) {
        updateCard({
          ...card,
          phase: 'blocked',
          draftId: saved.draftId,
          revision: saved.revision,
          draftDigest: saved.draftDigest,
          to: saved.to,
          subject: saved.subject,
          text: textVal,
          errorCode: sendRes.code,
          reasonText: formatBlockedCode(sendRes.code),
          confirmationId: null,
          challenges: undefined,
          updatedAt: Date.now(),
        });
        return;
      }
      if (sendRes.data.kind === 'confirmation') {
        updateCard({
          ...card,
          phase: 'blocked',
          draftId: saved.draftId,
          revision: saved.revision,
          draftDigest: saved.draftDigest,
          to: saved.to,
          subject: saved.subject,
          text: textVal,
          errorCode: 'DLP_CONFIRM_REQUIRED',
          reasonText: '发送前需人工确认以下风险提示：',
          confirmationId: sendRes.data.confirmationId,
          challenges: sendRes.data.challenges,
          updatedAt: Date.now(),
        });
        return;
      }
      if (sendRes.data.state === 'pending_undo') {
        const undoWindowMs = Math.max(1000, Math.min(10_000, Number(snap.bootstrap?.settings?.undoDelayMs ?? 4500) || 4500));
        const cancelBeforeIso = sendRes.data.cancelBefore || new Date(Date.now() + undoWindowMs).toISOString();
        const recipientSummary = saved.to.length > 1 ? `${saved.to[0]} 等 ${saved.to.length} 人` : (saved.to[0] || '');
        store.setSummaryCounts?.({
          relayBanner: {
            kind: 'job',
            id: sendRes.data.sendJobId,
            draftId: saved.draftId,
            state: 'pending_undo',
            label: '待发送（可撤销）',
            cancelBefore: cancelBeforeIso,
            recipientSummary: recipientSummary || null,
            undoWindowMs,
          },
        });
        updateCard({
          ...card,
          phase: 'undo_countdown',
          draftId: saved.draftId,
          revision: saved.revision,
          draftDigest: saved.draftDigest,
          to: saved.to,
          subject: saved.subject,
          text: textVal,
          sendJobId: sendRes.data.sendJobId,
          cancelBefore: cancelBeforeIso,
          undoWindowMs,
          confirmationId: null,
          challenges: undefined,
          updatedAt: Date.now(),
        });
        return;
      }
      const nextPhase = sendRes.data.state === 'sent'
        ? 'sent'
        : (sendRes.data.state === 'sent_unknown' ? 'sent_unknown' : 'sending');
      updateCard({
        ...card,
        phase: nextPhase,
        draftId: saved.draftId,
        sendJobId: sendRes.data.sendJobId,
        updatedAt: Date.now(),
      });
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleConfirmBlockedSend = async () => {
    if (busy || !card.confirmationId || !card.draftDigest) return;
    setBusy(true);
    setNote('');
    try {
      const res = await store.apiFetch<{ sendJobId: string; state: SendJobSnapshot['state']; cancelBefore?: string | null }>(
        `/confirmations/${encodeURIComponent(card.confirmationId)}/confirm`,
        {
          method: 'POST',
          body: JSON.stringify({
            expectedDigest: card.draftDigest,
            idempotencyKey: makeIdempotencyKey('chat_cnf'),
          }),
        },
      );
      if (!mountedRef.current) return;
      if (!res.ok) {
        updateCard({
          ...card,
          confirmationId: null,
          challenges: undefined,
          errorCode: res.code,
          reasonText: '发送确认已失效，请重新发起确认。',
          updatedAt: Date.now(),
        });
        return;
      }
      if (res.data.state === 'pending_undo') {
        const undoWindowMs = Math.max(1000, Math.min(10_000, Number(snap.bootstrap?.settings?.undoDelayMs ?? 4500) || 4500));
        const cancelBeforeIso = res.data.cancelBefore || new Date(Date.now() + undoWindowMs).toISOString();
        const recipientSummary = card.to.length > 1 ? `${card.to[0]} 等 ${card.to.length} 人` : (card.to[0] || '');
        store.setSummaryCounts?.({
          relayBanner: {
            kind: 'job',
            id: res.data.sendJobId,
            draftId: card.draftId ?? '',
            state: 'pending_undo',
            label: '待发送（可撤销）',
            cancelBefore: cancelBeforeIso,
            recipientSummary: recipientSummary || null,
            undoWindowMs,
          },
        });
        updateCard({
          ...card,
          phase: 'undo_countdown',
          sendJobId: res.data.sendJobId,
          cancelBefore: cancelBeforeIso,
          undoWindowMs,
          confirmationId: null,
          challenges: undefined,
          errorCode: null,
          reasonText: null,
          updatedAt: Date.now(),
        });
      } else {
        const nextPhase = res.data.state === 'sent'
          ? 'sent'
          : (res.data.state === 'sent_unknown' ? 'sent_unknown' : 'sending');
        updateCard({
          ...card,
          phase: nextPhase,
          sendJobId: res.data.sendJobId,
          confirmationId: null,
          challenges: undefined,
          updatedAt: Date.now(),
        });
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleCancelConfirmation = async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (card.confirmationId) {
        await store.apiFetch(`/confirmations/${encodeURIComponent(card.confirmationId)}/cancel`, {
          method: 'POST',
          body: JSON.stringify({}),
        });
      }
      if (!mountedRef.current) return;
      updateCard({
        ...card,
        phase: 'draft',
        confirmationId: null,
        challenges: undefined,
        errorCode: null,
        reasonText: null,
        updatedAt: Date.now(),
      });
      setNote('已取消发送，内容仍保存在草稿中。');
      setNoteTone('idle');
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleUndoSend = async () => {
    if (busy || !card.sendJobId) return;
    setBusy(true);
    setNote('');
    try {
      const res = await store.apiFetch(`/send-jobs/${encodeURIComponent(card.sendJobId)}/cancel`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      if (!mountedRef.current) return;
      if (res.ok) {
        store.setSummaryCounts?.({ relayBanner: null });
        updateCard({
          ...card,
          phase: 'draft',
          sendJobId: undefined,
          cancelBefore: null,
          updatedAt: Date.now(),
        });
        setNote('已撤销发送，内容已保留在草稿箱。');
        setNoteTone('ok');
        store.announce('已撤销本次发送');
        void store.refreshBootstrap();
      } else {
        setNote('撤销窗口可能已结束，请核对发送结果。');
        setNoteTone('warn');
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleReconcile = () => {
    store.requestNavigation?.({ view: 'mail', openReconcile: true });
    store.openMailPanel?.();
  };

  const handleConfirmRecall = async () => {
    if (busy || !card.sendJobId) return;
    if (!card.sentMessageId) {
      setRecallConfirmOpen(false);
      setNote('已发送邮件尚未同步至本地，请前往发件箱同步后发起撤回。');
      setNoteTone('warn');
      return;
    }
    setBusy(true);
    setNote('');
    try {
      const created = await store.apiFetch<MailRecallRequest>(
        `/messages/${encodeURIComponent(card.sentMessageId)}/recall-requests`,
        { method: 'POST', body: JSON.stringify({}) },
      );
      if (!mountedRef.current) return;
      if (!created.ok || !created.data?.id) {
        setRecallConfirmOpen(false);
        setNote('发起撤回失败，请前往发件箱同步后核对。');
        setNoteTone('warn');
        return;
      }
      const confirmed = await store.apiFetch<MailRecallRequest>(
        `/recall-requests/${encodeURIComponent(created.data.id)}/confirm`,
        { method: 'POST', body: JSON.stringify({}) },
      );
      if (!mountedRef.current) return;
      setRecallConfirmOpen(false);
      if (confirmed.ok) {
        setRecallState(confirmed.data.state);
        if (confirmed.data.state === 'recalled') {
          setNote('邮件已撤回。');
          setNoteTone('ok');
        } else {
          setNote('撤回未确认，请前往工作台核对回执状态。');
          setNoteTone('warn');
        }
      } else {
        setRecallState('recall_unverified');
        setNote('撤回未确认，请前往工作台核对。');
        setNoteTone('warn');
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const openInRightPane = () => {
    if (card.sourceMessageId) {
      store.openRightPane?.({
        mode: 'reply',
        messageId: card.sourceMessageId,
        ...(card.sourceFolderId ? { folderId: card.sourceFolderId } : {}),
        prefillReplyText: card.text,
        prefillSource: 'manual',
        prefillNonce: Date.now(),
      }, sessionId);
      return;
    }
    if (card.draftId) {
      store.openRightPane?.({ mode: 'compose', draftId: card.draftId, subject: card.subject }, sessionId);
      return;
    }
    void (async () => {
      const persisted = await ensurePersistedAndPatch(card.to, card.subject, card.text);
      if (!mountedRef.current) return;
      if (persisted?.draftId) {
        updateCard({
          ...card,
          draftId: persisted.draftId,
          revision: persisted.revision,
          draftDigest: persisted.draftDigest,
          updatedAt: Date.now(),
        });
        store.openRightPane?.({ mode: 'compose', draftId: persisted.draftId, subject: persisted.subject }, sessionId);
      } else {
        store.openRightPane?.({ mode: 'compose', subject: card.subject }, sessionId);
      }
    })();
  };

  const totalUndoMs = Math.max(1000, Number(card.undoWindowMs ?? 4500) || 4500);
  const remainingMs = Number.isFinite(cancelBeforeMs)
    ? Math.max(0, cancelBeforeMs - now)
    : totalUndoMs;
  const pct = Math.max(0, Math.min(100, (remainingMs / totalUndoMs) * 100));

  const cardTone = card.phase === 'blocked' || card.phase === 'sent_unknown' || card.phase === 'undo_countdown' || card.phase === 'sending'
    ? 'warn'
    : card.phase === 'sent'
      ? 'ok'
      : 'neutral';

  return (
    <div
      className="fmail-chat-card fmail-send-card"
      data-phase={card.phase}
      data-tone={cardTone}
      data-testid="fmail-send-lifecycle-card"
    >
      <div className="fmail-chat-card-head">
        <h4 className="fmail-chat-card-title fmail-wb-card-title-row">
          {card.phase === 'draft' ? <IconCompose size={14} /> : null}
          {card.phase === 'undo_countdown' || card.phase === 'sending' ? <IconClock size={14} /> : null}
          {card.phase === 'sent' ? <IconCheckCircle size={14} /> : null}
          {card.phase === 'sent_unknown' ? <IconAlertTriangle size={14} /> : null}
          {card.phase === 'blocked' ? <IconShieldCheck size={14} /> : null}
          <span>
            {card.phase === 'draft' ? '待发送草稿（未发送）' : null}
            {card.phase === 'undo_countdown' ? '正在提交发送' : null}
            {card.phase === 'sending' ? '正在投递中…' : null}
            {card.phase === 'sent' ? '已交邮件服务器' : null}
            {card.phase === 'sent_unknown' ? '发送结果待核验' : null}
            {card.phase === 'blocked' ? '发送需人工确认或已阻断' : null}
          </span>
        </h4>
        <div className="fmail-chat-card-head-right">
          <span
            className="fmail-auth-pill"
            data-tone={card.phase === 'blocked' || card.phase === 'sent_unknown' || card.phase === 'undo_countdown' || card.phase === 'sending' ? 'warn' : undefined}
          >
            {card.phase === 'draft' ? '人工确认后发信' : null}
            {card.phase === 'undo_countdown' ? `剩余 ${(remainingMs / 1000).toFixed(1)} 秒` : null}
            {card.phase === 'sending' ? '等待服务器回执' : null}
            {card.phase === 'sent' ? (recallState === 'recalled' ? '已撤回' : (recallState ? '撤回未确认' : '已发送回执')) : null}
            {card.phase === 'sent_unknown' ? '待对账' : null}
            {card.phase === 'blocked' ? (card.confirmationId ? '需二次确认' : '已阻断') : null}
          </span>
          {!isReadOnlyOverride && card.phase !== 'undo_countdown' && card.phase !== 'sending' ? (
            <button
              type="button"
              className="fmail-send-card-close"
              aria-label="关闭草稿卡片"
              title="关闭卡片"
              disabled={busy}
              data-testid="fmail-send-card-close"
              onClick={handleDismissCard}
            >
              <IconX size={13} />
            </button>
          ) : null}
        </div>
      </div>

      {/* State 1: Draft */}
      {card.phase === 'draft' ? (
        <>
          {editing ? (
            <div className="fmail-send-card-edit">
              <RecipientPicker
                ref={recipientPickerRef}
                label="收件人"
                values={editToList}
                contextEmails={card.cc ?? []}
                internalDomains={snap.bootstrap?.settings?.internalDomains ?? []}
                supportsOab={Boolean(snap.bootstrap?.capabilities?.supportsOab)}
                onChange={setEditToList}
                store={store}
                inputId={recipientInputId}
              />
              <input
                type="text"
                className="fmail-send-card-input"
                aria-label="草稿主题"
                placeholder="输入邮件主题…"
                value={editSubject}
                onChange={(e) => setEditSubject(e.target.value)}
              />
              <textarea
                className="fmail-send-card-textarea"
                aria-label="草稿正文"
                placeholder="正文内容…"
                value={editText}
                onChange={(e) => setEditText(e.target.value)}
              />
            </div>
          ) : (
            <div className="fmail-send-card-meta-box">
              <div
                className="fmail-send-card-line"
                data-editable={access.isConnected ? 'true' : undefined}
                onClick={() => { if (access.isConnected && !busy) setEditing(true); }}
              >
                <span className="fmail-send-card-label">收件人</span>
                <span>{card.to.length > 0 ? card.to.join('、') : '点击填写收件人'}</span>
              </div>
              {card.cc && card.cc.length > 0 ? (
                <div className="fmail-send-card-line">
                  <span className="fmail-send-card-label">抄送</span>
                  <span>{card.cc.join('、')}</span>
                </div>
              ) : null}
              <div
                className="fmail-send-card-line"
                data-editable={access.isConnected ? 'true' : undefined}
                onClick={() => { if (access.isConnected && !busy) setEditing(true); }}
              >
                <span className="fmail-send-card-label">主题</span>
                <span>{card.subject || '点击填写主题'}</span>
              </div>
              <p className="fmail-send-card-excerpt">{card.text || '（暂无正文摘要）'}</p>
              {card.attachments && card.attachments.length > 0 ? (
                <div className="fmail-chat-card-meta">
                  <IconPaperclip size={11} />{' '}
                  {card.attachments.map((att) => att.fileName).join('、')}
                </div>
              ) : card.attachmentCount && card.attachmentCount > 0 ? (
                <span className="fmail-auth-pill fmail-wb-card-title-row">
                  <IconPaperclip size={11} />
                  <span>{card.attachmentCount} 个附件</span>
                </span>
              ) : null}
            </div>
          )}
          <div className="fmail-chat-card-actions fmail-send-card-actions-bar">
            <div className="fmail-send-card-actions-group">
              {editing ? (
                card.to.length > 0 ? (
                  <button type="button" className="fmail-chat-btn" disabled={busy} onClick={() => setEditing(false)}>
                    取消编辑
                  </button>
                ) : (
                  <button
                    type="button"
                    className="fmail-chat-btn"
                    disabled={busy}
                    data-testid="fmail-send-card-discard"
                    onClick={() => void handleDiscardDraft()}
                  >
                    舍弃草稿
                  </button>
                )
              ) : (
                <button type="button" className="fmail-chat-btn" disabled={!access.isConnected || busy} onClick={() => setEditing(true)}>
                  <IconEdit size={12} />
                  <span>原地微调</span>
                </button>
              )}
              <button type="button" className="fmail-chat-btn" disabled={busy} onClick={openInRightPane}>
                右侧伴写
              </button>
            </div>
            <div className="fmail-send-card-actions-group">
              {editing ? (
                <button type="button" className="fmail-chat-btn" disabled={!access.isConnected || busy} onClick={() => void handleSaveInlineEdit()}>
                  {busy ? '保存中…' : '保存修改'}
                </button>
              ) : null}
              <button
                type="button"
                className="fmail-chat-btn"
                data-variant="primary"
                disabled={!access.isConnected || busy || (!editing && (card.to.length === 0 || !card.text.trim()))}
                onClick={() => void handleInitiateSend()}
              >
                <IconSend size={12} />
                <span>{busy ? '提交中…' : '确认发送'}</span>
              </button>
            </div>
          </div>
        </>
      ) : null}

      {/* State 2: Undo Countdown */}
      {card.phase === 'undo_countdown' ? (
        <>
          <p className="fmail-chat-card-meta">
            收件人：{card.to.join('、') || '—'} · 主题：{card.subject || '（无主题）'}
          </p>
          <div
            className="fmail-send-progress-track"
            role="progressbar"
            aria-label="撤销发送倒计时"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(pct)}
          >
            <div className="fmail-send-progress-fill" style={{ width: `${pct}%` }} />
          </div>
          <div className="fmail-chat-card-actions">
            <button
              type="button"
              className="fmail-chat-btn"
              disabled={busy || remainingMs <= 0}
              onClick={() => void handleUndoSend()}
            >
              {busy ? '撤销中…' : '立即撤销发送'}
            </button>
            <button type="button" className="fmail-chat-btn" onClick={handleReconcile}>
              查看发件状态
            </button>
          </div>
        </>
      ) : null}

      {/* State 3: Sent / Sent Unknown */}
      {(card.phase === 'sent' || card.phase === 'sent_unknown') ? (
        <>
          <p className="fmail-chat-card-meta">
            {card.phase === 'sent'
              ? `已提交至邮件服务器（${card.to.join('、') || '收件人'}${card.cc && card.cc.length > 0 ? ` · 抄送：${card.cc.join('、')}` : ''} · ${card.subject || '（无主题）'}${card.sentAt ? ` · ${(() => { const ms = Date.parse(card.sentAt); return Number.isFinite(ms) ? new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ms)) : card.sentAt; })()}` : ''}）。`
              : '服务器回执超时，暂无法确认是否已投递成功，请勿盲目重发。'}
          </p>
          {card.phase === 'sent' && snap.bootstrap?.capabilities?.supportsRecall ? (
            <p className="fmail-chat-card-note">撤回结果取决于对方邮件服务器与是否已读；未同步时请先在发件箱同步。</p>
          ) : null}
          {recallConfirmOpen ? (
            <div className="fmail-send-inline-confirm" role="alert" data-testid="fmail-send-recall-confirm">
              <span>确认发起撤回？撤回结果取决于对方邮件服务器与是否已读。</span>
              <div className="fmail-chat-card-actions">
                <button
                  ref={cancelRecallBtnRef}
                  type="button"
                  className="fmail-chat-btn"
                  disabled={busy}
                  onClick={() => setRecallConfirmOpen(false)}
                >
                  取消撤回
                </button>
                <button
                  type="button"
                  className="fmail-chat-btn"
                  data-variant="danger"
                  disabled={busy}
                  onClick={() => void handleConfirmRecall()}
                >
                  确认撤回
                </button>
              </div>
            </div>
          ) : (
            <div className="fmail-chat-card-actions">
              <button type="button" className="fmail-chat-btn" onClick={handleReconcile}>
                核对发件箱
              </button>
              {card.phase === 'sent' && snap.bootstrap?.capabilities?.supportsRecall && recallState !== 'recalled' ? (
                card.sentMessageId ? (
                  <button
                    type="button"
                    className="fmail-chat-btn"
                    disabled={busy}
                    onClick={() => setRecallConfirmOpen(true)}
                  >
                    <IconUndoRecall size={12} />
                    <span>撤回邮件</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="fmail-chat-btn"
                    onClick={() => {
                      store.requestNavigation?.({ view: 'mail', folderId: 'sent' });
                      store.openMailPanel?.();
                    }}
                  >
                    前往发件箱同步后撤回
                  </button>
                )
              ) : null}
            </div>
          )}
        </>
      ) : null}

      {/* State 4: Blocked / Confirmable Challenge */}
      {card.phase === 'blocked' ? (
        <>
          <p className="fmail-chat-card-note">{formatBlockedCode(card.errorCode, card.reasonText)}</p>
          {card.challenges && card.challenges.length > 0 ? (
            <ul className="fmail-send-challenge-list" role="list">
              {card.challenges.map((ch, idx) => (
                <li key={idx}>{formatChallengeReason(ch)}</li>
              ))}
            </ul>
          ) : null}
          <div className="fmail-chat-card-actions">
            {card.errorCode === 'SESSION_EXPIRED' || !access.isConnected ? (
              <button
                type="button"
                className="fmail-chat-btn"
                data-variant="primary"
                disabled={busy}
                onClick={() => void store.startAuth(false)}
              >
                重新连接邮箱
              </button>
            ) : (
              <button
                type="button"
                className="fmail-chat-btn"
                disabled={busy}
                onClick={() => {
                  setEditing(true);
                  updateCard({ ...card, phase: 'draft', confirmationId: null, challenges: undefined, updatedAt: Date.now() });
                }}
              >
                {card.errorCode === 'DLP_BLOCKED' || card.errorCode === 'DLP_CONFIRM_REQUIRED' ? '修改草稿' : '核对收件人'}
              </button>
            )}
            {card.confirmationId ? (
              <>
                <button
                  ref={cancelConfirmBtnRef}
                  type="button"
                  className="fmail-chat-btn"
                  disabled={busy}
                  onClick={() => void handleCancelConfirmation()}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="fmail-chat-btn"
                  data-variant="danger"
                  disabled={busy}
                  onClick={() => void handleConfirmBlockedSend()}
                >
                  确认发送
                </button>
              </>
            ) : null}
          </div>
        </>
      ) : null}

      {note ? (
        <p className={noteTone === 'warn' || noteTone === 'error' ? 'fmail-chat-card-note' : 'fmail-chat-card-meta'} role="status">
          {note}
        </p>
      ) : null}
    </div>
  );
}
