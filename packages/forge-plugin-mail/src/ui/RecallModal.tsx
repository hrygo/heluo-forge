import * as React from 'react';
import { IconAlertTriangle, IconUndoRecall } from './icons.tsx';
import { parseContactEntry } from './MailContactHeader.tsx';
import { useAnimatedPresence } from './use-animated-presence.ts';
import { useModalFocus } from './use-modal-focus.ts';
import type { MailDetail, MailRecallRequest, MailSharedStore } from './types.ts';

export interface RecallModalProps {
  open: boolean;
  message: MailDetail;
  store: MailSharedStore;
  onClose: () => void;
  onRecallUpdated: (recall: MailRecallRequest) => void;
}

const RECALL_STATE_META: Record<MailRecallRequest['state'], { label: string; tone: 'ok' | 'warn' | 'error' | 'idle' }> = {
  pending_approval: { label: '待确认', tone: 'warn' },
  submitting: { label: '正在发起撤回…', tone: 'idle' },
  recalled: { label: '已完成撤回请求', tone: 'ok' },
  failed: { label: '撤回失败', tone: 'error' },
  failed_known: { label: '撤回失败', tone: 'error' },
  recall_unverified: { label: '结果待核验 — 请在企业邮箱确认', tone: 'warn' },
  cancelled: { label: '已取消', tone: 'idle' },
};

function isRecallFailureState(state: MailRecallRequest['state'] | undefined): boolean {
  return state === 'failed' || state === 'failed_known';
}

function isRecallTerminalState(state: MailRecallRequest['state'] | undefined): boolean {
  return state === 'recalled'
    || state === 'failed'
    || state === 'failed_known'
    || state === 'recall_unverified'
    || state === 'cancelled';
}

function recipientStatusText(status: number, label?: string): string {
  if (label) return label;
  if (status === 0) return '已撤回';
  if (status === 1) return '对方已读';
  if (status === 2) return '不支持撤回';
  if (typeof status === 'number' && Number.isFinite(status)) return '撤回未生效';
  return '待核验';
}

/**
 * C3 confirmation modal for post-send message recall.
 * Initial focus lands safely on 「取消」; ambiguous transport responses land
 * conservatively in `recall_unverified` and are never retried automatically.
 */
const RECALL_WINDOW_MS = 24 * 3_600_000;

function formatCountdownMmSs(remainingMs: number): string {
  const clamped = Math.max(0, Math.floor(remainingMs / 1000));
  if (clamped >= 3600) {
    const hours = Math.floor(clamped / 3600);
    const mins = Math.floor((clamped % 3600) / 60);
    const secs = clamped % 60;
    return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function RecallModal({ open, message, store, onClose, onRecallUpdated }: RecallModalProps) {
  const [submitting, setSubmitting] = React.useState(false);
  const [errorText, setErrorText] = React.useState('');
  const [result, setResult] = React.useState<MailRecallRequest | null>(message.recall ?? null);
  const [pendingManualResolve, setPendingManualResolve] = React.useState<'mark_delivered' | 'mark_recalled' | null>(null);
  const [nowMs, setNowMs] = React.useState(() => Date.now());

  const backdropRef = React.useRef<HTMLDivElement | null>(null);
  const dialogRef = React.useRef<HTMLDivElement | null>(null);
  const cancelRef = React.useRef<HTMLButtonElement | null>(null);
  const onRecallUpdatedRef = React.useRef(onRecallUpdated);
  onRecallUpdatedRef.current = onRecallUpdated;
  const confirmInFlightRef = React.useRef(false);
  const presence = useAnimatedPresence(open, { exitMs: 110, elementRef: backdropRef });

  React.useEffect(() => {
    if (!open) return undefined;
    setErrorText('');
    setPendingManualResolve(null);
    const initial = message.recall ?? null;
    setResult(initial);
    if (isRecallTerminalState(initial?.state)) return undefined;
    let cancelled = false;
    void store.apiFetch<{ items?: MailRecallRequest[] }>(
      `/recall-requests?messageId=${encodeURIComponent(message.id)}&limit=5`,
    ).then((res) => {
      if (cancelled || !res.ok || !Array.isArray(res.data?.items) || res.data.items.length === 0) return;
      const latest = res.data.items[0];
      if (!latest?.id) return;
      setResult(latest);
      onRecallUpdatedRef.current(latest);
    }).catch(() => {
      // Non-fatal: user can still initiate recall safely.
    });
    return () => {
      cancelled = true;
    };
  }, [message.id, message.recall, open, store]);

  const baseTs = Date.parse(message.receivedAt || result?.createdAt || '');
  React.useEffect(() => {
    if (!open || isRecallTerminalState(result?.state)) return undefined;
    const initNow = Date.now();
    setNowMs(initNow);
    const deadlineTs = Number.isNaN(baseTs) ? NaN : baseTs + RECALL_WINDOW_MS;
    if (Number.isFinite(deadlineTs) && initNow >= deadlineTs) return undefined;
    const timer = window.setInterval(() => {
      const curr = Date.now();
      setNowMs(curr);
      if (Number.isFinite(deadlineTs) && curr >= deadlineTs) window.clearInterval(timer);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [baseTs, open, result?.state]);

  useModalFocus(open, dialogRef, cancelRef, () => {
    if (!submitting) onClose();
  });

  if (!presence.mounted) return null;

  const isTerminal = isRecallTerminalState(result?.state);
  const isUnverified = result?.state === 'recall_unverified' && Boolean(result.id);
  const hasPendingApproval = result?.state === 'pending_approval' && Boolean(result.id);
  const toList = Array.isArray(message.to)
    ? message.to.map((entry) => parseContactEntry(entry)?.raw ?? '').filter(Boolean)
    : [];
  const stateMeta = result ? RECALL_STATE_META[result.state] : null;
  const remainingWindowMs = Number.isNaN(baseTs) ? null : Math.max(0, baseTs + RECALL_WINDOW_MS - nowMs);

  const handleConfirmRecall = async () => {
    if (submitting || isTerminal || confirmInFlightRef.current) return;
    confirmInFlightRef.current = true;
    setSubmitting(true);
    setErrorText('');
    try {
      let activeRecord: MailRecallRequest | null = hasPendingApproval ? result : null;
      if (!activeRecord) {
        const createRes = await store.apiFetch<MailRecallRequest>(
          `/messages/${encodeURIComponent(message.id)}/recall-requests`,
          { method: 'POST', body: JSON.stringify({}) },
        );
        if (!createRes.ok) {
          setErrorText(
            createRes.code === 'STALE_REVISION'
              ? '该邮件已有撤回结果，无需重复发起。'
              : '当前无法发起撤回请求，请稍后重试。',
          );
          return;
        }
        activeRecord = createRes.data;
        setResult(activeRecord);
        onRecallUpdated(activeRecord);
      }
      const confirmRes = await store.apiFetch<MailRecallRequest>(
        `/recall-requests/${encodeURIComponent(activeRecord.id)}/confirm`,
        { method: 'POST', body: JSON.stringify({}) },
      );
      if (confirmRes.ok) {
        setResult(confirmRes.data);
        onRecallUpdated(confirmRes.data);
        store.announce(
          confirmRes.data.state === 'recall_unverified'
            ? '撤回结果待核验 — 请在企业邮箱确认'
            : confirmRes.data.state === 'recalled'
              ? '已完成邮件撤回请求'
              : '邮件撤回失败',
        );
      } else {
        // On ambiguous /confirm failure, reconcile read-only via GET before leaving locked state.
        const lookup = await store.apiFetch<{ items?: MailRecallRequest[] }>(
          `/recall-requests?messageId=${encodeURIComponent(message.id)}&limit=5`,
        );
        if (lookup.ok && Array.isArray(lookup.data?.items) && lookup.data.items[0]?.id) {
          const latest = lookup.data.items[0];
          setResult(latest);
          onRecallUpdated(latest);
        } else {
          const fallbackUnverified: MailRecallRequest = { ...activeRecord, state: 'recall_unverified' };
          setResult(fallbackUnverified);
          onRecallUpdated(fallbackUnverified);
        }
        setErrorText('撤回请求未能确认结果，已锁定重复发起，请先在已发送或企业邮箱核对。');
      }
    } finally {
      confirmInFlightRef.current = false;
      setSubmitting(false);
    }
  };

  const handleCancelPending = async () => {
    if (submitting || !hasPendingApproval || !result) return;
    setSubmitting(true);
    setErrorText('');
    try {
      const cancelRes = await store.apiFetch<MailRecallRequest>(
        `/recall-requests/${encodeURIComponent(result.id)}/cancel`,
        { method: 'POST', body: JSON.stringify({}) },
      );
      if (cancelRes.ok) {
        setResult(cancelRes.data);
        onRecallUpdated(cancelRes.data);
        store.announce('已取消撤回申请');
      } else {
        setErrorText('取消撤回申请失败，请稍后重试。');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleReconcileRecall = async () => {
    if (submitting || !isUnverified || !result) return;
    setSubmitting(true);
    setErrorText('');
    try {
      const res = await store.apiFetch<MailRecallRequest & { verified?: boolean }>(
        `/recall-requests/${encodeURIComponent(result.id)}/reconcile`,
        { method: 'POST', body: JSON.stringify({}) },
      );
      if (res.ok) {
        setResult(res.data);
        onRecallUpdated(res.data);
        store.announce(res.data.verified ? '已复核并更新撤回状态' : '暂无法自动核验，请前往企业邮箱确认后人工标记');
      } else {
        setErrorText('复核撤回状态失败，请稍后重试。');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleResolveRecall = async (resolution: 'mark_delivered' | 'mark_recalled') => {
    if (submitting || !isUnverified || !result) return;
    setSubmitting(true);
    setErrorText('');
    try {
      const res = await store.apiFetch<MailRecallRequest>(
        `/recall-requests/${encodeURIComponent(result.id)}/resolve`,
        { method: 'POST', body: JSON.stringify({ resolution, confirm: true }) },
      );
      if (res.ok) {
        setPendingManualResolve(null);
        setResult(res.data);
        onRecallUpdated(res.data);
        store.announce(resolution === 'mark_recalled' ? '已标记撤回成功' : '已标记仍已送达');
      } else {
        setErrorText('更新人工核验结果失败，请刷新重试。');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      ref={backdropRef}
      className="fmail-modal-backdrop"
      data-motion={presence.phase}
      role="dialog"
      aria-modal="true"
      aria-label="撤回已发送邮件确认"
      data-testid="fmail-recall-modal"
      onClick={(event) => {
        if (!submitting && event.target === event.currentTarget) onClose();
      }}
    >
      <div className="fmail-modal" data-motion={presence.phase} ref={dialogRef} tabIndex={-1}>
        <div className="fmail-modal-head">
          <h3 className="fmail-title fmail-title-brand"><IconUndoRecall size={16} /><span>撤回已发送邮件</span></h3>
          {!isTerminal && remainingWindowMs !== null ? (
            <span className="fmail-badge" data-tone={remainingWindowMs > 0 ? 'warn' : 'danger'} data-testid="fmail-recall-countdown">
              {remainingWindowMs > 0 ? `有效倒计时 ${formatCountdownMmSs(remainingWindowMs)}` : '参考撤回窗口已过'}
            </span>
          ) : null}
        </div>
        <div className="fmail-modal-body">
          <div className="fmail-confirm-summary">
            <span>主题：<strong>{message.subject || '（无主题）'}</strong></span>
            <span>收件人：{toList.length > 0 ? toList.join('、') : '已发送收件人'}</span>
          </div>

          <div className="fmail-banner fmail-confirm-challenge" role="note">
            <strong className="fmail-wb-card-title-row"><IconAlertTriangle size={14} /><span>请了解撤回限制（不可逆操作）</span></strong>
            <span>仅同域企业邮箱且对方尚未阅读的邮件可能撤回成功；发往外部域的邮件通常无法撤回。助手无权自动撤回，网络异常时系统不会自动重试，避免重复触发。</span>
          </div>

          {errorText ? <div className="fmail-danger-note" role="alert">{errorText}</div> : null}

          {result && stateMeta ? (
            <div
              className={
                isRecallFailureState(result.state)
                  ? 'fmail-danger-note'
                  : result.state === 'recalled'
                    ? 'fmail-confirm-summary'
                    : 'fmail-banner fmail-confirm-challenge'
              }
              role="status"
              data-testid="fmail-recall-result"
            >
              <span className="fmail-status-pill" data-tone={stateMeta.tone === 'idle' ? undefined : stateMeta.tone}>
                <span className="fmail-status-dot" aria-hidden="true" />
                {stateMeta.label}
              </span>
              {result.recipientsResult.length > 0 ? (
                <div className="fmail-recall-recipients">
                  {result.recipientsResult.map((rc) => (
                    <span key={rc.emailAddress} className="fmail-status-pill">
                      {rc.emailAddress} · {recipientStatusText(rc.status, rc.label)}
                    </span>
                  ))}
                </div>
              ) : null}
              {isUnverified && pendingManualResolve ? (
                <div className="fmail-job-confirm" role="group" aria-label="撤回核验人工确认">
                  <span>
                    {pendingManualResolve === 'mark_recalled'
                      ? '请确认已在企业邮箱核实邮件已被撤回。'
                      : '请确认已在企业邮箱核实邮件仍处于已送达状态。'}
                  </span>
                  <div className="fmail-batch-actions">
                    <button
                      type="button"
                      className="fmail-btn fmail-btn-compact"
                      data-variant="primary"
                      disabled={submitting}
                      onClick={() => void handleResolveRecall(pendingManualResolve)}
                    >
                      确认标记
                    </button>
                    <button
                      type="button"
                      className="fmail-btn fmail-btn-compact"
                      disabled={submitting}
                      onClick={() => setPendingManualResolve(null)}
                    >
                      取消
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="fmail-modal-foot">
          <button
            ref={cancelRef}
            type="button"
            className="fmail-btn"
            data-variant="primary"
            data-modal-autofocus="true"
            disabled={submitting}
            onClick={onClose}
          >
            {isTerminal ? '关闭' : hasPendingApproval ? '暂不处理（关闭）' : '取消撤回（默认）'}
          </button>
          {hasPendingApproval ? (
            <button
              type="button"
              className="fmail-btn"
              disabled={submitting}
              onClick={() => void handleCancelPending()}
            >
              取消撤回申请
            </button>
          ) : null}
          {isUnverified ? (
            <>
              <button
                type="button"
                className="fmail-btn"
                disabled={submitting}
                onClick={() => void handleReconcileRecall()}
              >
                复核状态
              </button>
              <button
                type="button"
                className="fmail-btn"
                disabled={submitting}
                onClick={() => setPendingManualResolve('mark_delivered')}
              >
                标记仍已送达
              </button>
              <button
                type="button"
                className="fmail-btn"
                data-variant="accent"
                disabled={submitting}
                onClick={() => setPendingManualResolve('mark_recalled')}
              >
                标记已撤回
              </button>
            </>
          ) : null}
          {!isTerminal ? (
            <button
              type="button"
              className="fmail-btn"
              data-variant="danger"
              disabled={submitting}
              onClick={() => void handleConfirmRecall()}
            >
              {submitting ? '撤回中…' : '确认执行撤回'}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
