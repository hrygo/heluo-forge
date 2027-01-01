import * as React from 'react';
import { AvatarBadge } from '@heluo/forge-ui/patterns';
import { formatDlpRuleLabel } from './dlp-labels.ts';
import { EmptyReaderIllustration, IconAlertTriangle, IconChevronDown, IconChevronUp, IconMail, IconPaperclip, IconSend, IconSparkles, IconX } from './icons.tsx';
import { formatPriorityLabel, isImportantPriority } from './priority-labels.ts';
import { decodeHtmlEntities } from './text-utils.ts';
import {
  resolveMailAccess,
  selectChatSendCard,
  selectRightPaneTarget,
  type ChatSendCardState,
  type DraftSnapshot,
  type MailDetail,
  type MailSharedStore,
  type SendChallenge,
  type SendJobSnapshot,
} from './types.ts';

export interface MailRightPaneProps {
  store: MailSharedStore;
  sessionId?: string | null;
}

function formatSender(detail: MailDetail): string {
  const name = detail.from?.name?.trim();
  const email = detail.from?.email?.trim();
  if (name && email && name !== email) return `${name} <${email}>`;
  return name || email || '未知发件人';
}

function formatTime(iso: string | undefined): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  return new Date(ts).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function formatCcSummary(list: unknown[]): string {
  if (!Array.isArray(list) || list.length === 0) return '';
  const labels = list.map((entry) => {
    if (typeof entry === 'string') return entry.trim();
    if (entry && typeof entry === 'object') {
      const rec = entry as { name?: string; email?: string };
      return String(rec.name || rec.email || '').trim();
    }
    return '';
  }).filter(Boolean);
  if (labels.length === 0) return '';
  return labels.length > 3 ? `${labels.slice(0, 3).join('、')} 等 ${labels.length} 人` : labels.join('、');
}

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function bodyTextOf(detail: MailDetail): string {
  if (detail.bodyView.kind === 'text') return detail.bodyView.text || '（无正文内容）';
  const stripped = detail.bodyView.sanitizedHtml
    .replace(/<style[\s\S]*?<\/style>/giu, ' ')
    .replace(/<script[\s\S]*?<\/script>/giu, ' ')
    .replace(/<br\s*\/?>/giu, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6])>/giu, '\n')
    .replace(/<[^>]+>/gu, '');
  return decodeHtmlEntities(stripped)
    .replace(/\n{3,}/gu, '\n\n')
    .trim() || '（无正文内容）';
}

function makeKey(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function parseRecipientList(raw: string): string[] {
  return raw
    .split(/[;,；，\n]+/u)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Compact S2 right-docked pane for reading a message and composing a controlled
 * reply directly beside the active chat conversation. All sends still go through
 * the full SendGate (`/drafts` + `/drafts/:id/send` + `/confirmations/:id/confirm`).
 */
export function MailRightPane({ store, sessionId = null }: MailRightPaneProps) {
  const [snap, setSnap] = React.useState(() => store.getSnapshot());
  const [detail, setDetail] = React.useState<MailDetail | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [errorText, setErrorText] = React.useState('');
  const [replyOpen, setReplyOpen] = React.useState(false);
  const [replyAll, setReplyAll] = React.useState(false);
  const [replyDraft, setReplyDraft] = React.useState<DraftSnapshot | null>(null);
  const [replyText, setReplyText] = React.useState('');
  const [attachmentsExpanded, setAttachmentsExpanded] = React.useState(false);
  const [prefillBadge, setPrefillBadge] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [submitting, setSubmitting] = React.useState(false);
  const [notice, setNotice] = React.useState('');
  const [noticeTone, setNoticeTone] = React.useState<'idle' | 'ok' | 'error'>('idle');
  const [confirmation, setConfirmation] = React.useState<{
    confirmationId: string;
    challenges: SendChallenge[];
    digest: string;
    draftId: string;
    to: string[];
    subject: string;
    text: string;
  } | null>(null);
  const [composeDraft, setComposeDraft] = React.useState<DraftSnapshot | null>(null);
  const [composeToText, setComposeToText] = React.useState('');
  const [composeSubject, setComposeSubject] = React.useState('');
  const [composeBody, setComposeBody] = React.useState('');
  const [undoJob, setUndoJob] = React.useState<{
    sendJobId: string;
    draftId: string;
    cancelBeforeMs: number;
    remainingMs: number;
    recipientSummary: string;
    subject: string;
    busy: boolean;
  } | null>(null);
  const reqSeqRef = React.useRef(0);
  const replyBaseQuoteRef = React.useRef('');
  const replyTextareaRef = React.useRef<HTMLTextAreaElement | null>(null);
  const confirmCancelRef = React.useRef<HTMLButtonElement | null>(null);
  const appliedPrefillNonceRef = React.useRef<number | null>(null);
  const loadedDraftKeyRef = React.useRef<string | null>(null);
  const mountedRef = React.useRef(true);

  React.useEffect(() => {
    mountedRef.current = true;
    store.setRightPaneOpen?.(true, sessionId);
    return () => {
      mountedRef.current = false;
      store.setRightPaneOpen?.(false, sessionId);
    };
  }, [sessionId, store]);

  React.useEffect(() => store.subscribe(() => setSnap(store.getSnapshot())), [store]);

  const target = selectRightPaneTarget(snap, sessionId);
  const { isConnected, isLocalReadOnly, canBrowseLocal } = resolveMailAccess(snap);

  // Consume P13 cross-session handoff payload on mount and sessionId switch.
  React.useEffect(() => {
    if (!canBrowseLocal) return;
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
    if (handoff.messageId) {
      if (handoff.spamState !== 'spam') {
        store.setLinkedContext?.({
          messageId: handoff.messageId,
          ...(handoff.folderId ? { folderId: handoff.folderId } : {}),
          subject: handoff.subject || '关联邮件',
          ...(handoff.spamState ? { spamState: handoff.spamState } : {}),
        }, sessionId);
      }
      store.openRightPane?.({
        mode: handoff.mode === 'reply' ? 'reply' : 'read',
        messageId: handoff.messageId,
        ...(handoff.folderId ? { folderId: handoff.folderId } : {}),
      }, sessionId);
    }
  }, [canBrowseLocal, sessionId, store]);

  const loadMessage = React.useCallback(async (messageId: string, openReply: boolean) => {
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setErrorText('');
    setDetail(null);
    setReplyDraft(null);
    setReplyAll(false);
    setReplyText('');
    setAttachmentsExpanded(false);
    replyBaseQuoteRef.current = '';
    setConfirmation(null);
    setNotice('');
    setReplyOpen(openReply);
    try {
      const res = await store.apiFetch<MailDetail>(`/messages/${encodeURIComponent(messageId)}`);
      if (!mountedRef.current || seq !== reqSeqRef.current) return;
      if (res.ok) {
        setDetail(res.data);
      } else {
        const isSessionExpired = res.code === 'SESSION_EXPIRED'
          || (res.code === 'MAIL_NOT_BOUND' && res.details?.reason === 'session-expired');
        setErrorText(
          isSessionExpired
            ? '邮箱会话已过期，请重新登录企业邮箱。'
            : res.code === 'NOT_FOUND'
              ? '该邮件在云端已删除或不可用。'
              : '加载邮件失败，请稍后重试。',
        );
      }
    } finally {
      if (mountedRef.current && seq === reqSeqRef.current) setLoading(false);
    }
  }, [store]);

  const loadedMsgIdRef = React.useRef<string | null>(null);
  const prevSessionIdRef = React.useRef<string | null | undefined>(sessionId);

  // Default focus on Cancel button whenever a C3 confirmation challenge opens.
  // Keep attachments collapsed by default (user-approved rule) and hydrate draft recipient when loaded.
  React.useEffect(() => {
    setAttachmentsExpanded(false);
    const senderEmail = detail?.from?.email?.trim();
    if (!detail?.id || !senderEmail) return;
    const curCard = selectChatSendCard(store.getSnapshot(), sessionId);
    if (curCard && curCard.phase === 'draft' && curCard.sourceMessageId === detail.id && (!curCard.to || curCard.to.length === 0)) {
      store.setChatSendCard?.({ ...curCard, to: [senderEmail], updatedAt: Date.now() }, sessionId);
    }
  }, [detail?.id, detail?.from?.email, sessionId, store]);

  React.useEffect(() => {
    if (confirmation) confirmCancelRef.current?.focus?.();
  }, [confirmation]);

  // Smooth 0.1s countdown timer for inline undo window after submitting send.
  React.useEffect(() => {
    if (!undoJob) return undefined;
    const tick = () => {
      const remaining = Math.max(0, undoJob.cancelBeforeMs - Date.now());
      setUndoJob((prev) => (prev && prev.sendJobId === undoJob.sendJobId ? { ...prev, remainingMs: remaining } : prev));
      if (remaining <= 0) {
        window.clearInterval(timer);
        setUndoJob((prev) => (prev && prev.sendJobId === undoJob.sendJobId ? null : prev));
        void store.refreshBootstrap();
      }
    };
    const timer = window.setInterval(tick, 100);
    return () => window.clearInterval(timer);
  }, [store, undoJob?.cancelBeforeMs, undoJob?.sendJobId]);

  const registerPendingUndo = React.useCallback((info: {
    sendJobId: string;
    draftId: string;
    cancelBefore: string | null;
    to: string[];
    subject: string;
    text: string;
    sourceMessageId?: string | null;
    sourceFolderId?: string | null;
  }) => {
    const undoWindowMs = Math.max(1000, Math.min(10_000, Number(snap.bootstrap?.settings?.undoDelayMs ?? 4500) || 4500));
    const parsedCancel = info.cancelBefore ? Date.parse(info.cancelBefore) : NaN;
    const cancelBeforeMs = Number.isFinite(parsedCancel) ? parsedCancel : (Date.now() + undoWindowMs);
    const cancelBeforeIso = info.cancelBefore || new Date(cancelBeforeMs).toISOString();
    const firstRecipient = info.to[0] || '';
    const recipientSummary = info.to.length > 1
      ? `${firstRecipient} 等 ${info.to.length} 人`
      : firstRecipient;
    setUndoJob({
      sendJobId: info.sendJobId,
      draftId: info.draftId,
      cancelBeforeMs,
      remainingMs: Math.max(0, cancelBeforeMs - Date.now()),
      recipientSummary,
      subject: info.subject,
      busy: false,
    });
    store.setSummaryCounts?.({
      relayBanner: {
        kind: 'job',
        id: info.sendJobId,
        draftId: info.draftId,
        state: 'pending_undo',
        label: '待发送（可撤销）',
        cancelBefore: cancelBeforeIso,
        recipientSummary: recipientSummary || null,
        undoWindowMs,
      },
    });
    const cardState: ChatSendCardState = {
      phase: 'undo_countdown',
      draftId: info.draftId,
      sourceMessageId: info.sourceMessageId ?? null,
      sourceFolderId: info.sourceFolderId ?? null,
      to: info.to,
      subject: info.subject,
      text: info.text,
      sendJobId: info.sendJobId,
      cancelBefore: cancelBeforeIso,
      undoWindowMs,
      updatedAt: Date.now(),
    };
    store.setChatSendCard?.(cardState, sessionId);
  }, [sessionId, snap.bootstrap?.settings?.undoDelayMs, store]);

  const handleUndoSendJob = async () => {
    if (!undoJob || undoJob.busy) return;
    const jobId = undoJob.sendJobId;
    setUndoJob((prev) => (prev ? { ...prev, busy: true } : null));
    try {
      const res = await store.apiFetch(`/send-jobs/${encodeURIComponent(jobId)}/cancel`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      if (!mountedRef.current) return;
      if (res.ok) {
        setUndoJob(null);
        store.setSummaryCounts?.({ relayBanner: null });
        store.clearChatSendCard?.(sessionId);
        setNotice('已撤销发送，内容保留在草稿箱。');
        setNoticeTone('ok');
        store.announce('已撤销发送');
        void store.refreshBootstrap();
      } else {
        setUndoJob((prev) => (prev ? { ...prev, busy: false } : null));
        setNotice('撤销窗口已过或无法撤销，请前往工作台核对。');
        setNoticeTone('error');
      }
    } catch {
      if (!mountedRef.current) return;
      setUndoJob((prev) => (prev ? { ...prev, busy: false } : null));
      setNotice('撤销请求失败，请前往工作台核对发送状态。');
      setNoticeTone('error');
    }
  };

  React.useEffect(() => {
    if (prevSessionIdRef.current !== sessionId) {
      prevSessionIdRef.current = sessionId;
      appliedPrefillNonceRef.current = null;
      loadedMsgIdRef.current = null;
      loadedDraftKeyRef.current = null;
    }
  }, [sessionId]);

  // Load standalone draft when opened in `mode: 'compose'`.
  React.useEffect(() => {
    if (!canBrowseLocal || target?.mode !== 'compose') {
      loadedDraftKeyRef.current = null;
      return;
    }
    const key = `${sessionId ?? ''}::${target.draftId ?? 'new'}`;
    if (loadedDraftKeyRef.current === key) return;
    loadedDraftKeyRef.current = key;
    setConfirmation(null);
    setNotice('');
    if (!target.draftId) {
      setComposeDraft(null);
      setComposeToText('');
      setComposeSubject(target.subject ?? '');
      setComposeBody('');
      return;
    }
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setErrorText('');
    void (async () => {
      try {
        const res = await store.apiFetch<DraftSnapshot>(`/drafts/${encodeURIComponent(target.draftId!)}`);
        if (!mountedRef.current || seq !== reqSeqRef.current) return;
        if (res.ok) {
          setComposeDraft(res.data);
          setComposeToText((res.data.to ?? []).join('、'));
          setComposeSubject(res.data.subject ?? '');
          setComposeBody(res.data.text ?? '');
        } else {
          setErrorText('加载草稿失败或草稿已被移除。');
        }
      } finally {
        if (mountedRef.current && seq === reqSeqRef.current) setLoading(false);
      }
    })();
  }, [canBrowseLocal, sessionId, store, target?.draftId, target?.mode, target?.subject]);

  React.useEffect(() => {
    if (!canBrowseLocal || target?.mode === 'compose' || !target?.messageId) {
      if (target?.mode === 'compose') return;
      reqSeqRef.current += 1;
      loadedMsgIdRef.current = null;
      setDetail(null);
      setErrorText('');
      setLoading(false);
      setReplyOpen(false);
      setReplyDraft(null);
      setPrefillBadge(false);
      replyBaseQuoteRef.current = '';
      setConfirmation(null);
      return;
    }
    const loadKey = `${sessionId ?? ''}::${target.messageId}`;
    if (loadedMsgIdRef.current === loadKey) {
      if (isConnected && target.mode === 'reply') setReplyOpen(true);
      return;
    }
    loadedMsgIdRef.current = loadKey;
    void loadMessage(target.messageId, isConnected && target.mode === 'reply');
  }, [canBrowseLocal, isConnected, loadMessage, sessionId, target?.messageId, target?.mode]);

  React.useEffect(() => {
    if (!isConnected || !target?.prefillReplyText) return;
    const nonce = target.prefillNonce ?? 0;
    if (appliedPrefillNonceRef.current === nonce) return;
    appliedPrefillNonceRef.current = nonce;
    setReplyOpen(true);
    setReplyText(target.prefillReplyText);
    setPrefillBadge(target.prefillSource === 'assistant');
    setConfirmation(null);
  }, [isConnected, target?.prefillNonce, target?.prefillReplyText, target?.prefillSource]);

  React.useEffect(() => {
    if (replyOpen && detail && detail.spamState !== 'spam') {
      replyTextareaRef.current?.focus();
    }
  }, [detail, replyOpen]);

  const ensureReplyDraft = async (includeCc = replyAll): Promise<DraftSnapshot | null> => {
    if (!detail) return null;
    const expectedKind = includeCc ? 'reply_all' : 'reply';
    if (replyDraft && replyDraft.kind === expectedKind) return replyDraft;
    const createRes = await store.apiFetch<{ draftId: string; revision: number; draftDigest: string }>('/drafts', {
      method: 'POST',
      body: JSON.stringify({
        kind: expectedKind,
        sourceMessageId: detail.id,
        to: [],
        cc: [],
        bcc: [],
        subject: '',
        text: '',
      }),
    });
    if (!createRes.ok) {
      setNotice('创建回复草稿失败，请稍后重试。');
      setNoticeTone('error');
      return null;
    }
    const getRes = await store.apiFetch<DraftSnapshot>(`/drafts/${encodeURIComponent(createRes.data.draftId)}`);
    if (!getRes.ok) {
      setNotice('加载回复草稿失败，请稍后重试。');
      setNoticeTone('error');
      return null;
    }
    replyBaseQuoteRef.current = getRes.data.text;
    setReplyDraft(getRes.data);
    return getRes.data;
  };

  const handleSaveReplyDraft = async (options?: { silent?: boolean }): Promise<DraftSnapshot | null> => {
    if (!detail || saving) return null;
    setSaving(true);
    setNotice('');
    try {
      const base = await ensureReplyDraft();
      if (!base) return null;
      const baseQuote = replyBaseQuoteRef.current;
      const mergedText = replyText.trim()
        ? (baseQuote ? `${replyText}\n\n${baseQuote}`.trimEnd() : replyText.trimEnd())
        : baseQuote;
      const patchRes = await store.apiFetch<DraftSnapshot>(`/drafts/${encodeURIComponent(base.draftId)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          expectedRevision: base.revision,
          patch: {
            to: base.to,
            cc: base.cc,
            bcc: base.bcc,
            subject: base.subject,
            text: mergedText,
          },
        }),
      });
      if (!patchRes.ok) {
        setNotice(patchRes.code === 'STALE_REVISION' ? '草稿已在别处更新，请前往工作台继续编辑。' : '保存草稿失败，请稍后重试。');
        setNoticeTone('error');
        return null;
      }
      setReplyDraft(patchRes.data);
      if (!options?.silent) {
        setNotice('已保存回复草稿（未发送）。');
        setNoticeTone('ok');
        store.announce('已保存回复草稿');
      }
      return patchRes.data;
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  const handleSendReply = async () => {
    if (!detail || submitting || detail.spamState === 'spam') return;
    if (!replyText.trim()) {
      setNotice('请先填写回复内容。');
      setNoticeTone('error');
      return;
    }
    setSubmitting(true);
    setNotice('');
    try {
      const saved = await handleSaveReplyDraft({ silent: true });
      if (!saved) return;
      const sendRes = await store.apiFetch<
        | { kind: 'job'; sendJobId: string; state: SendJobSnapshot['state']; cancelBefore: string | null }
        | { kind: 'confirmation'; confirmationId: string; challenges: SendChallenge[] }
      >(`/drafts/${encodeURIComponent(saved.draftId)}/send`, {
        method: 'POST',
        body: JSON.stringify({
          expectedRevision: saved.revision,
          expectedDigest: saved.draftDigest,
          idempotencyKey: makeKey('rp_idk'),
        }),
      });
      if (!sendRes.ok) {
        if (sendRes.code === 'DLP_BLOCKED' || sendRes.code === 'SAFETY_UNAVAILABLE') {
          store.setChatSendCard?.({
            phase: 'blocked',
            draftId: saved.draftId,
            draftDigest: saved.draftDigest,
            sourceMessageId: detail.id,
            sourceFolderId: detail.folderId,
            to: saved.to,
            cc: saved.cc,
            subject: saved.subject,
            text: replyText,
            errorCode: sendRes.code,
            reasonText: sendRes.code === 'DLP_BLOCKED' ? '内容命中阻断规则，无法发送。' : '安全检查暂不可用，已阻断发送。',
            updatedAt: Date.now(),
          }, sessionId);
        }
        setNotice(
          sendRes.code === 'DLP_BLOCKED'
            ? '内容命中阻断规则，无法发送。'
            : sendRes.code === 'SAFETY_UNAVAILABLE'
              ? '安全检查暂不可用，已阻断发送。'
              : '发起发送失败，请检查内容后重试。',
        );
        setNoticeTone('error');
        return;
      }
      if (sendRes.data.kind === 'confirmation') {
        setConfirmation({
          confirmationId: sendRes.data.confirmationId,
          challenges: sendRes.data.challenges,
          digest: saved.draftDigest,
          draftId: saved.draftId,
          to: saved.to,
          subject: saved.subject,
          text: replyText,
        });
        store.setChatSendCard?.({
          phase: 'blocked',
          draftId: saved.draftId,
          draftDigest: saved.draftDigest,
          sourceMessageId: detail.id,
          sourceFolderId: detail.folderId,
          to: saved.to,
          cc: saved.cc,
          subject: saved.subject,
          text: replyText,
          confirmationId: sendRes.data.confirmationId,
          challenges: sendRes.data.challenges,
          errorCode: 'CONFIRMATION_REQUIRED',
          updatedAt: Date.now(),
        }, sessionId);
      } else {
        setConfirmation(null);
        if (sendRes.data.state === 'pending_undo') {
          registerPendingUndo({
            sendJobId: sendRes.data.sendJobId,
            draftId: saved.draftId,
            cancelBefore: sendRes.data.cancelBefore,
            to: saved.to,
            subject: saved.subject,
            text: replyText,
            sourceMessageId: detail.id,
            sourceFolderId: detail.folderId,
          });
        } else {
          store.setChatSendCard?.({
            phase: sendRes.data.state === 'sent' ? 'sent' : (sendRes.data.state === 'sent_unknown' ? 'sent_unknown' : 'sending'),
            draftId: saved.draftId,
            sourceMessageId: detail.id,
            sourceFolderId: detail.folderId,
            to: saved.to,
            cc: saved.cc,
            subject: saved.subject,
            text: replyText,
            sendJobId: sendRes.data.sendJobId,
            updatedAt: Date.now(),
          }, sessionId);
        }
        setReplyText('');
        setReplyDraft(null);
        replyBaseQuoteRef.current = '';
        setReplyOpen(false);
        setNotice('已提交发送（可在工作台撤销窗口内取消）。');
        setNoticeTone('ok');
        store.announce('已提交回复发送');
        void store.refreshBootstrap();
      }
    } finally {
      if (mountedRef.current) setSubmitting(false);
    }
  };

  const handleSaveComposeDraft = async (options?: { silent?: boolean }): Promise<DraftSnapshot | null> => {
    if (saving || !isConnected) return null;
    const toList = parseRecipientList(composeToText);
    setSaving(true);
    setNotice('');
    try {
      const base = composeDraft;
      if (!base) {
        const createRes = await store.apiFetch<{ draftId: string; revision: number; draftDigest: string }>('/drafts', {
          method: 'POST',
          body: JSON.stringify({
            kind: 'new',
            to: toList,
            cc: [],
            bcc: [],
            subject: composeSubject.trim(),
            text: composeBody,
          }),
        });
        if (!createRes.ok) {
          setNotice('创建草稿失败，请稍后重试。');
          setNoticeTone('error');
          return null;
        }
        const getRes = await store.apiFetch<DraftSnapshot>(`/drafts/${encodeURIComponent(createRes.data.draftId)}`);
        if (!getRes.ok) {
          setNotice('加载草稿失败，请稍后重试。');
          setNoticeTone('error');
          return null;
        }
        setComposeDraft(getRes.data);
        if (!options?.silent) {
          setNotice('已保存草稿（未发送）。');
          setNoticeTone('ok');
          store.announce('已保存草稿');
        }
        return getRes.data;
      }
      const patchRes = await store.apiFetch<DraftSnapshot>(`/drafts/${encodeURIComponent(base.draftId)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          expectedRevision: base.revision,
          patch: {
            to: toList,
            cc: base.cc,
            bcc: base.bcc,
            subject: composeSubject.trim(),
            text: composeBody,
          },
        }),
      });
      if (!patchRes.ok) {
        setNotice(patchRes.code === 'STALE_REVISION' ? '草稿已在别处更新，请前往工作台继续编辑。' : '保存草稿失败，请稍后重试。');
        setNoticeTone('error');
        return null;
      }
      setComposeDraft(patchRes.data);
      if (!options?.silent) {
        setNotice('已保存草稿（未发送）。');
        setNoticeTone('ok');
        store.announce('已保存草稿');
      }
      return patchRes.data;
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  const handleSendComposeDraft = async () => {
    if (submitting || !isConnected) return;
    if (parseRecipientList(composeToText).length === 0) {
      setNotice('请先填写至少一位收件人。');
      setNoticeTone('error');
      return;
    }
    if (!composeBody.trim()) {
      setNotice('请先填写邮件正文。');
      setNoticeTone('error');
      return;
    }
    setSubmitting(true);
    setNotice('');
    try {
      const saved = await handleSaveComposeDraft({ silent: true });
      if (!saved) return;
      const sendRes = await store.apiFetch<
        | { kind: 'job'; sendJobId: string; state: SendJobSnapshot['state']; cancelBefore: string | null }
        | { kind: 'confirmation'; confirmationId: string; challenges: SendChallenge[] }
      >(`/drafts/${encodeURIComponent(saved.draftId)}/send`, {
        method: 'POST',
        body: JSON.stringify({
          expectedRevision: saved.revision,
          expectedDigest: saved.draftDigest,
          idempotencyKey: makeKey('rp_cmp'),
        }),
      });
      if (!sendRes.ok) {
        if (sendRes.code === 'DLP_BLOCKED' || sendRes.code === 'SAFETY_UNAVAILABLE') {
          store.setChatSendCard?.({
            phase: 'blocked',
            draftId: saved.draftId,
            draftDigest: saved.draftDigest,
            to: saved.to,
            cc: saved.cc,
            subject: saved.subject,
            text: composeBody,
            errorCode: sendRes.code,
            reasonText: sendRes.code === 'DLP_BLOCKED' ? '内容命中阻断规则，无法发送。' : '安全检查暂不可用，已阻断发送。',
            updatedAt: Date.now(),
          }, sessionId);
        }
        setNotice(
          sendRes.code === 'DLP_BLOCKED'
            ? '内容命中阻断规则，无法发送。'
            : sendRes.code === 'SAFETY_UNAVAILABLE'
              ? '安全检查暂不可用，已阻断发送。'
              : '发起发送失败，请检查收件人与内容后重试。',
        );
        setNoticeTone('error');
        return;
      }
      if (sendRes.data.kind === 'confirmation') {
        setConfirmation({
          confirmationId: sendRes.data.confirmationId,
          challenges: sendRes.data.challenges,
          digest: saved.draftDigest,
          draftId: saved.draftId,
          to: saved.to,
          subject: saved.subject,
          text: composeBody,
        });
        store.setChatSendCard?.({
          phase: 'blocked',
          draftId: saved.draftId,
          draftDigest: saved.draftDigest,
          to: saved.to,
          cc: saved.cc,
          subject: saved.subject,
          text: composeBody,
          confirmationId: sendRes.data.confirmationId,
          challenges: sendRes.data.challenges,
          errorCode: 'CONFIRMATION_REQUIRED',
          updatedAt: Date.now(),
        }, sessionId);
      } else {
        setConfirmation(null);
        if (sendRes.data.state === 'pending_undo') {
          registerPendingUndo({
            sendJobId: sendRes.data.sendJobId,
            draftId: saved.draftId,
            cancelBefore: sendRes.data.cancelBefore,
            to: saved.to,
            subject: saved.subject,
            text: composeBody,
          });
        } else if (sendRes.data.state === 'sent' || sendRes.data.state === 'sent_unknown') {
          store.setChatSendCard?.({
            phase: sendRes.data.state === 'sent' ? 'sent' : 'sent_unknown',
            draftId: saved.draftId,
            to: saved.to,
            cc: saved.cc,
            subject: saved.subject,
            text: composeBody,
            sendJobId: sendRes.data.sendJobId,
            updatedAt: Date.now(),
          }, sessionId);
        }
        setComposeDraft(null);
        setComposeToText('');
        setComposeSubject('');
        setComposeBody('');
        setNotice('已提交发送（可在撤销窗口内取消）。');
        setNoticeTone('ok');
        store.announce('已提交发送');
        void store.refreshBootstrap();
      }
    } finally {
      if (mountedRef.current) setSubmitting(false);
    }
  };

  const handleConfirmSend = async () => {
    if (!confirmation || submitting) return;
    setSubmitting(true);
    try {
      const res = await store.apiFetch<{ sendJobId: string; state: SendJobSnapshot['state']; cancelBefore?: string | null }>(
        `/confirmations/${encodeURIComponent(confirmation.confirmationId)}/confirm`,
        {
          method: 'POST',
          body: JSON.stringify({
            expectedDigest: confirmation.digest,
            idempotencyKey: makeKey('rp_cnf'),
          }),
        },
      );
      if (res.ok) {
        const snapshotConf = confirmation;
        setConfirmation(null);
        if (res.data.state === 'pending_undo') {
          registerPendingUndo({
            sendJobId: res.data.sendJobId,
            draftId: snapshotConf.draftId,
            cancelBefore: res.data.cancelBefore ?? null,
            to: snapshotConf.to,
            subject: snapshotConf.subject,
            text: snapshotConf.text,
            sourceMessageId: detail?.id ?? null,
            sourceFolderId: detail?.folderId ?? null,
          });
        } else {
          store.setChatSendCard?.({
            phase: res.data.state === 'sent' ? 'sent' : (res.data.state === 'sent_unknown' ? 'sent_unknown' : 'sending'),
            draftId: snapshotConf.draftId,
            sourceMessageId: detail?.id ?? null,
            sourceFolderId: detail?.folderId ?? null,
            to: snapshotConf.to,
            subject: snapshotConf.subject,
            text: snapshotConf.text,
            sendJobId: res.data.sendJobId,
            updatedAt: Date.now(),
          }, sessionId);
        }
        if (target?.mode === 'compose') {
          setComposeDraft(null);
          setComposeToText('');
          setComposeSubject('');
          setComposeBody('');
        } else {
          setReplyText('');
          setReplyDraft(null);
          replyBaseQuoteRef.current = '';
          setReplyOpen(false);
        }
        setNotice('已确认并提交发送。');
        setNoticeTone('ok');
        store.announce('已确认并提交发送');
        void store.refreshBootstrap();
      } else {
        setConfirmation(null);
        setNotice('发送确认已失效，请重新发起。');
        setNoticeTone('error');
      }
    } finally {
      if (mountedRef.current) setSubmitting(false);
    }
  };

  const handleCancelConfirmation = async () => {
    if (!confirmation || submitting) return;
    setSubmitting(true);
    try {
      await store.apiFetch(`/confirmations/${encodeURIComponent(confirmation.confirmationId)}/cancel`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setConfirmation(null);
    } finally {
      if (mountedRef.current) setSubmitting(false);
    }
  };

  const openFullWorkbench = () => {
    if (target?.mode === 'compose') {
      const navDraftId = composeDraft?.draftId ?? target.draftId;
      store.requestNavigation?.(navDraftId ? { view: 'mail', draftId: navDraftId } : { view: 'mail', openComposeNew: true });
      store.openMailPanel?.();
      return;
    }
    store.requestNavigation?.({
      view: 'mail',
      ...(detail
        ? { messageId: detail.id, folderId: detail.folderId }
        : target?.messageId
          ? { messageId: target.messageId, folderId: target.folderId }
          : {}),
    });
    store.openMailPanel?.();
  };

  return (
    <div className="fmail-root fmail-right-pane" data-fui-scope="" data-testid="fmail-right-pane">
      <div className="fmail-right-pane-head">
        <div className="fmail-title-brand">
          <span className="fmail-brand-mark" aria-hidden="true"><IconMail size={13} /></span>
          <h3 className="fmail-right-pane-title">小原邮件</h3>
          <span className="fmail-right-pane-isolation">按会话隔离草稿</span>
        </div>
        <div className="fmail-right-pane-head-actions">
          <button type="button" className="fmail-btn fmail-btn-compact" onClick={openFullWorkbench}>
            在工作台打开
          </button>
          <button
            type="button"
            className="fmail-btn fmail-btn-compact"
            aria-label="收起伴读栏"
            title="收起伴读栏"
            onClick={() => store.toggleRightPane?.(sessionId)}
          >
            <IconX size={12} />
            <span>收起</span>
          </button>
        </div>
      </div>

      {undoJob ? (
        <div className="fmail-right-pane-undo-bar" role="status" data-testid="fmail-right-pane-undo-bar">
          <span>正在等待发送（{(undoJob.remainingMs / 1000).toFixed(1)} 秒内可撤销）</span>
          <button
            type="button"
            className="fmail-btn fmail-btn-compact"
            disabled={undoJob.busy}
            onClick={() => void handleUndoSendJob()}
          >
            {undoJob.busy ? '撤销中…' : '立即撤销发送'}
          </button>
        </div>
      ) : null}

      {!canBrowseLocal ? (
        <div className="fmail-wb-empty">
          <EmptyReaderIllustration size={48} />
          <span>请先在工作台或对话卡片中连接企业邮箱。</span>
          <button type="button" className="fmail-btn" data-variant="primary" onClick={openFullWorkbench}>
            打开完整工作台
          </button>
        </div>
      ) : target?.mode === 'compose' ? (
        loading ? (
          <div className="fmail-wb-loading" aria-busy="true" aria-label="正在加载草稿">
            <div className="fmail-skeleton-line fmail-skeleton-md" />
            <div className="fmail-skeleton-line" />
          </div>
        ) : errorText ? (
          <div className="fmail-wb-empty" role="alert">
            <span>{errorText}</span>
            <button type="button" className="fmail-btn fmail-btn-compact" onClick={openFullWorkbench}>
              打开完整工作台
            </button>
          </div>
        ) : (
          <div className="fmail-right-pane-compose" data-testid="fmail-right-pane-compose">
            <input
              type="text"
              className="fmail-wb-input"
              aria-label="收件人"
              placeholder="收件人（多个用逗号或分号分隔）"
              value={composeToText}
              disabled={!isConnected || submitting}
              onChange={(e) => {
                setComposeToText(e.target.value);
                if (confirmation) setConfirmation(null);
              }}
            />
            <input
              type="text"
              className="fmail-wb-input"
              aria-label="主题"
              placeholder="邮件主题"
              value={composeSubject}
              disabled={!isConnected || submitting}
              onChange={(e) => {
                setComposeSubject(e.target.value);
                if (confirmation) setConfirmation(null);
              }}
            />
            <textarea
              className="fmail-wb-textarea"
              aria-label="邮件正文"
              placeholder="输入邮件正文（⌘Enter / Ctrl+Enter 仅保存草稿）…"
              value={composeBody}
              disabled={!isConnected || submitting}
              onChange={(e) => {
                setComposeBody(e.target.value);
                if (confirmation) setConfirmation(null);
              }}
              onKeyDown={(e) => {
                if ((e.nativeEvent as KeyboardEvent).isComposing || e.keyCode === 229) return;
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                  e.preventDefault();
                  void handleSaveComposeDraft();
                }
              }}
            />
            {notice ? (
              <div className={noticeTone === 'error' ? 'fmail-danger-note' : 'fmail-wb-item-meta'} role="status">
                {notice}
              </div>
            ) : null}
            {confirmation ? (
              <div className="fmail-banner fmail-confirm-challenge" role="alert" data-testid="fmail-right-pane-confirm">
                <strong>发送前需人工确认：</strong>
                {confirmation.challenges.map((ch, idx) => (
                  <span key={idx}>
                    {ch.kind === 'protected_recipients'
                      ? `受保护收件人：${(ch.matchedAddresses ?? []).join('、') || `${ch.count ?? 0} 位`}`
                      : `命中安全规则：${(ch.ruleIds ?? []).map(formatDlpRuleLabel).join('、') || '需确认内容'}`}
                  </span>
                ))}
                <div className="fmail-batch-actions">
                  <button
                    ref={confirmCancelRef}
                    type="button"
                    className="fmail-btn fmail-btn-compact"
                    disabled={submitting}
                    onClick={() => void handleCancelConfirmation()}
                  >
                    取消
                  </button>
                  <button type="button" className="fmail-btn fmail-btn-compact" data-variant="danger" disabled={submitting} onClick={() => void handleConfirmSend()}>
                    确认发送
                  </button>
                </div>
              </div>
            ) : (
              <div className="fmail-batch-actions">
                <button type="button" className="fmail-btn fmail-btn-compact" disabled={!isConnected || saving || submitting} onClick={() => void handleSaveComposeDraft()}>
                  {saving ? '保存中…' : '保存草稿'}
                </button>
                <button type="button" className="fmail-btn fmail-btn-compact" disabled={saving || submitting} onClick={openFullWorkbench}>
                  完整写信
                </button>
                <button type="button" className="fmail-btn fmail-btn-compact" data-variant="primary" disabled={!isConnected || saving || submitting} onClick={() => void handleSendComposeDraft()}>
                  <IconSend size={12} />
                  <span>{submitting ? '提交中…' : '发送邮件（需确认）'}</span>
                </button>
              </div>
            )}
          </div>
        )
      ) : !target?.messageId ? (
        <div className="fmail-wb-empty">
          <EmptyReaderIllustration size={48} />
          <span>从对话卡片点击「查看原邮件」或「起草回复」，即可在此侧边对照阅读。</span>
          <button type="button" className="fmail-btn" onClick={openFullWorkbench}>
            打开完整工作台
          </button>
        </div>
      ) : loading ? (
        <div className="fmail-wb-loading" aria-busy="true" aria-label="正在加载邮件">
          <div className="fmail-skeleton-line fmail-skeleton-md" />
          <div className="fmail-skeleton-line" />
          <div className="fmail-skeleton-line fmail-skeleton-sm" />
        </div>
      ) : errorText ? (
        <div className="fmail-wb-empty" role="alert">
          <span>{errorText}</span>
          <div className="fmail-batch-actions">
            <button type="button" className="fmail-btn fmail-btn-compact" onClick={() => void loadMessage(target.messageId!, isConnected && target.mode === 'reply')}>
              重试
            </button>
            <button type="button" className="fmail-btn fmail-btn-compact" onClick={openFullWorkbench}>
              打开完整工作台
            </button>
          </div>
        </div>
      ) : detail ? (
        <>
          <div className="fmail-right-pane-meta">
            <div className="fmail-right-pane-subject-row">
              {detail.folderName ? <span className="fmail-badge">{detail.folderName}</span> : null}
              {detail.priority && isImportantPriority(detail.priority) ? (
                <span className="fmail-prio-badge" data-prio={detail.priority}>
                  {formatPriorityLabel(detail.priority)}
                </span>
              ) : null}
              <h4 className="fmail-right-pane-title">{detail.subject || '（无主题）'}</h4>
            </div>
            <div className="fmail-right-pane-sender-row">
              <AvatarBadge name={detail.from?.name || detail.from?.email || '未'} seed={detail.from?.email || detail.from?.name || 'mail'} size={24} />
              <div className="fmail-wb-item-main">
                <span className="fmail-wb-item-meta">{formatSender(detail)}</span>
                <span className="fmail-wb-item-meta">
                  {[formatTime(detail.receivedAt), formatCcSummary(detail.cc) ? `抄送：${formatCcSummary(detail.cc)}` : ''].filter(Boolean).join(' · ')}
                </span>
              </div>
            </div>
            {detail.spamState !== 'clean' ? (
              <div className="fmail-spam-alert" role="alert" data-testid="fmail-right-pane-spam-banner">
                <IconAlertTriangle size={14} className="fmail-spam-alert-icon" />
                <span>
                  {detail.spamState === 'spam'
                    ? '高风险垃圾邮件：已禁用附件访问与回复操作，请勿轻信内容或透露密码/验证码。'
                    : '此邮件尚未完成安全检查，暂禁止访问附件，请谨慎确认发件人。'}
                </span>
              </div>
            ) : null}
            {(() => {
              const nonInlineAttachments = Array.isArray(detail.attachments)
                ? detail.attachments.filter((att) => !att.isInline)
                : [];
              if (nonInlineAttachments.length === 0) return null;
              const attachLocked = detail.spamState !== 'clean';
              return (
                <>
                  <button
                    type="button"
                    className="fmail-right-pane-attach-toggle"
                    data-testid="fmail-right-pane-attachments-toggle"
                    data-spam-locked={attachLocked ? 'true' : 'false'}
                    aria-expanded={attachmentsExpanded}
                    onClick={() => setAttachmentsExpanded((prev) => !prev)}
                  >
                    {attachmentsExpanded ? <IconChevronUp size={11} /> : <IconChevronDown size={11} />}
                    <IconPaperclip size={11} />
                    <span>附件（{nonInlineAttachments.length}）</span>
                    {attachLocked ? (
                      <span className="fmail-badge fmail-attachment-status" data-tone="danger">已锁定</span>
                    ) : null}
                    <span className="fmail-wb-item-meta">{attachmentsExpanded ? '收起' : '展开'}</span>
                  </button>
                  {attachmentsExpanded ? (
                    <div className="fmail-right-pane-attach-row" aria-label="附件列表" data-spam-locked={attachLocked ? 'true' : 'false'}>
                      {nonInlineAttachments.slice(0, 6).map((att) => (
                        <button
                          key={att.id}
                          type="button"
                          className="fmail-right-pane-attach-chip"
                          disabled={attachLocked}
                          title={attachLocked ? '非正常邮件已锁定附件访问' : `在工作台查看附件：${att.fileName}`}
                          onClick={() => {
                            if (attachLocked) return;
                            store.requestNavigation?.({
                              view: 'mail',
                              messageId: detail.id,
                              folderId: detail.folderId,
                            });
                            store.openMailPanel?.();
                          }}
                        >
                          <IconPaperclip size={11} />
                          <span>{att.fileName}</span>
                          {att.byteSize > 0 ? <span className="fmail-wb-item-meta">{formatByteSize(att.byteSize)}</span> : null}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </>
              );
            })()}
          </div>

          {isLocalReadOnly ? (
            <div className="fmail-reader-utility-bar" role="status" data-testid="fmail-right-pane-readonly-bar">
              <span>本机只读模式：可查阅已缓存邮件，重新验证后恢复回复与关联操作。</span>
            </div>
          ) : null}

          <div className="fmail-batch-actions">
            {isConnected && detail.spamState !== 'spam' ? (
              <button
                type="button"
                className="fmail-btn fmail-btn-compact"
                data-variant={replyOpen ? undefined : 'primary'}
                onClick={() => setReplyOpen((prev) => !prev)}
              >
                {replyOpen ? '收起回复' : '快速回复'}
              </button>
            ) : null}
            {isConnected ? (
              <button
                type="button"
                className="fmail-btn fmail-btn-compact"
                onClick={() => {
                  store.setLinkedContext?.({
                    messageId: detail.id,
                    folderId: detail.folderId,
                    subject: detail.subject || '（无主题）',
                    spamState: detail.spamState,
                    fromEmail: detail.from?.email ?? null,
                  }, sessionId);
                  store.announce('已设为对话关联上下文');
                }}
              >
                设为关联上下文
              </button>
            ) : null}
          </div>

          {detail.bodyUnavailableReason === 'remote_deleted' ? (
            <div className="fmail-reader-utility-bar" role="status" data-testid="fmail-right-pane-remote-deleted-bar">
              <span>该邮件在云端已删除或移动，本机未缓存完整正文，当前仅展示已缓存摘要。</span>
            </div>
          ) : detail.bodyUnavailableReason === 'offline_uncached' ? (
            <div className="fmail-reader-utility-bar" role="status" data-testid="fmail-right-pane-offline-uncached-bar">
              <span>当前处于本机只读模式，该邮件尚未缓存完整正文，当前仅展示已缓存摘要；重新验证邮箱后可加载全文。</span>
            </div>
          ) : null}

          <div className="fmail-right-pane-body">{bodyTextOf(detail)}</div>

          {notice ? (
            <div className={noticeTone === 'error' ? 'fmail-danger-note' : 'fmail-wb-item-meta'} role="status">
              {notice}
            </div>
          ) : null}

          {isConnected && replyOpen && detail.spamState !== 'spam' ? (
            <div className="fmail-right-pane-reply" data-testid="fmail-right-pane-reply">
              {prefillBadge ? (
                <div className="fmail-right-pane-prefill-note" data-testid="fmail-right-pane-prefill-note">
                  <IconSparkles size={12} />
                  <span>已填入小原建议回复 · 可自由编辑</span>
                </div>
              ) : null}
              <div className="fmail-right-pane-reply-meta" data-testid="fmail-right-pane-reply-meta">
                <span>
                  {[
                    `收件人：${replyDraft?.to?.length ? replyDraft.to.join('、') : (detail.from?.name || detail.from?.email || '未知发件人')}`,
                    (replyAll || (replyDraft?.cc?.length ?? 0) > 0) && (replyDraft?.cc?.length ? formatCcSummary(replyDraft.cc) : formatCcSummary(detail.cc))
                      ? `抄送：${replyDraft?.cc?.length ? formatCcSummary(replyDraft.cc) : formatCcSummary(detail.cc)}`
                      : '',
                  ].filter(Boolean).join(' · ')}
                </span>
                {detail.cc.length > 0 ? (
                  <button
                    type="button"
                    role="switch"
                    aria-checked={replyAll}
                    className="fmail-inline-link"
                    data-testid="fmail-right-pane-reply-all-toggle"
                    onClick={() => {
                      setReplyAll((prev) => !prev);
                      setReplyDraft(null);
                    }}
                  >
                    {replyAll ? '移除原抄送' : `包含原抄送（${detail.cc.length}）`}
                  </button>
                ) : null}
              </div>
              <textarea
                ref={replyTextareaRef}
                className="fmail-wb-textarea"
                aria-label="快速回复正文"
                placeholder="输入回复内容（⌘Enter / Ctrl+Enter 仅保存草稿）…"
                value={replyText}
                onChange={(e) => {
                  setReplyText(e.target.value);
                  if (confirmation) setConfirmation(null);
                }}
                onKeyDown={(e) => {
                  if ((e.nativeEvent as KeyboardEvent).isComposing || e.keyCode === 229) return;
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                    e.preventDefault();
                    void handleSaveReplyDraft();
                  }
                }}
              />
              {confirmation ? (
                <div className="fmail-banner fmail-confirm-challenge" role="alert" data-testid="fmail-right-pane-confirm">
                  <strong>发送前需人工确认：</strong>
                  {confirmation.challenges.map((ch, idx) => (
                    <span key={idx}>
                      {ch.kind === 'protected_recipients'
                        ? `受保护收件人：${(ch.matchedAddresses ?? []).join('、') || `${ch.count ?? 0} 位`}`
                        : `命中安全规则：${(ch.ruleIds ?? []).map(formatDlpRuleLabel).join('、') || '需确认内容'}`}
                    </span>
                  ))}
                  <div className="fmail-batch-actions">
                    <button
                      ref={confirmCancelRef}
                      type="button"
                      className="fmail-btn fmail-btn-compact"
                      disabled={submitting}
                      onClick={() => void handleCancelConfirmation()}
                    >
                      取消
                    </button>
                    <button type="button" className="fmail-btn fmail-btn-compact" data-variant="danger" disabled={submitting} onClick={() => void handleConfirmSend()}>
                      确认发送
                    </button>
                  </div>
                </div>
              ) : (
                <div className="fmail-batch-actions">
                  <button type="button" className="fmail-btn fmail-btn-compact" disabled={saving || submitting} onClick={() => void handleSaveReplyDraft()}>
                    {saving ? '保存中…' : '保存草稿'}
                  </button>
                  <button
                    type="button"
                    className="fmail-btn fmail-btn-compact"
                    disabled={saving || submitting}
                    onClick={() => {
                      void (async () => {
                        if (replyText.trim()) {
                          const saved = await handleSaveReplyDraft({ silent: true });
                          if (saved?.draftId) {
                            store.requestNavigation?.({ view: 'mail', draftId: saved.draftId });
                            store.openMailPanel?.();
                            return;
                          }
                        } else if (replyDraft?.draftId) {
                          store.requestNavigation?.({ view: 'mail', draftId: replyDraft.draftId });
                          store.openMailPanel?.();
                          return;
                        }
                        store.requestNavigation?.({ view: 'mail', composeReplyMessageId: detail.id });
                        store.openMailPanel?.();
                      })();
                    }}
                  >
                    完整写信
                  </button>
                  <button type="button" className="fmail-btn fmail-btn-compact" data-variant="primary" disabled={saving || submitting} onClick={() => void handleSendReply()}>
                    <IconSend size={12} />
                    <span>{submitting ? '提交中…' : '发送回复（需确认）'}</span>
                  </button>
                </div>
              )}
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
