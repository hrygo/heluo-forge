import * as React from 'react';
import { IconAlertTriangle, IconUndoRecall } from './icons.tsx';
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
  recall_unverified: { label: '结果待核验 — 请在企业邮箱确认', tone: 'warn' },
  cancelled: { label: '已取消', tone: 'idle' },
};

function recipientStatusText(status: number, label?: string): string {
  if (label) return label;
  if (status === 0) return '已撤回';
  if (status === 1) return '对方已读';
  if (status === 2) return '不支持撤回';
  return `状态 ${status}`;
}

/**
 * C3 confirmation modal for post-send message recall.
 * Initial focus lands safely on 「取消」; ambiguous transport responses land
 * conservatively in `recall_unverified` and are never retried automatically.
 */
export function RecallModal({ open, message, store, onClose, onRecallUpdated }: RecallModalProps) {
  const [submitting, setSubmitting] = React.useState(false);
  const [errorText, setErrorText] = React.useState('');
  const [result, setResult] = React.useState<MailRecallRequest | null>(message.recall ?? null);

  const dialogRef = React.useRef<HTMLDivElement | null>(null);
  const cancelRef = React.useRef<HTMLButtonElement | null>(null);

  React.useEffect(() => {
    if (open) {
      setErrorText('');
      setResult(message.recall ?? null);
    }
  }, [message.id, message.recall, open]);

  useModalFocus(open, dialogRef, cancelRef, () => {
    if (!submitting) onClose();
  });

  if (!open) return null;

  const isTerminal = result?.state === 'recalled'
    || result?.state === 'failed'
    || result?.state === 'recall_unverified';
  const toList = Array.isArray(message.to) ? message.to.map(String).filter(Boolean) : [];
  const stateMeta = result ? RECALL_STATE_META[result.state] : null;

  const handleConfirmRecall = async () => {
    if (submitting || isTerminal) return;
    setSubmitting(true);
    setErrorText('');
    try {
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
      const confirmRes = await store.apiFetch<MailRecallRequest>(
        `/recall-requests/${encodeURIComponent(createRes.data.id)}/confirm`,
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
        setErrorText('撤回请求未能确认结果，请稍后刷新已发送列表核对，切勿盲目重复撤回。');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fmail-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="撤回已发送邮件确认"
      data-testid="fmail-recall-modal"
      onClick={(event) => {
        if (!submitting && event.target === event.currentTarget) onClose();
      }}
    >
      <div className="fmail-modal" ref={dialogRef} tabIndex={-1}>
        <h3 className="fmail-title fmail-title-brand"><IconUndoRecall size={16} /><span>撤回已发送邮件</span></h3>
        <div className="fmail-confirm-summary">
          <span>主题：<strong>{message.subject || '（无主题）'}</strong></span>
          <span>收件人：{toList.length > 0 ? toList.join('、') : '已发送收件人'}</span>
        </div>

        <div className="fmail-banner fmail-confirm-challenge" role="note">
          <strong className="fmail-wb-card-title-row"><IconAlertTriangle size={14} /><span>请了解撤回限制（不可逆操作）</span></strong>
          <span>仅同域企业邮箱且对方尚未阅读的邮件可能撤回成功；发往外部域的邮件通常无法撤回。网络异常时系统不会自动重试，避免重复触发。</span>
        </div>

        {errorText ? <div className="fmail-danger-note" role="alert">{errorText}</div> : null}

        {result && stateMeta ? (
          <div
            className={
              result.state === 'failed'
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
          </div>
        ) : null}

        <div className="fmail-modal-actions">
          <button
            ref={cancelRef}
            type="button"
            className="fmail-btn"
            data-variant={isTerminal ? 'primary' : undefined}
            disabled={submitting}
            onClick={onClose}
          >
            {isTerminal ? '关闭' : '取消'}
          </button>
          {!isTerminal ? (
            <button
              type="button"
              className="fmail-btn"
              data-variant="danger"
              disabled={submitting}
              onClick={() => void handleConfirmRecall()}
            >
              {submitting ? '撤回中…' : '确认撤回'}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
