import * as React from 'react';
import { RecipientPicker } from './RecipientPicker.tsx';
import type { DraftSnapshot, MailSharedStore, SendChallenge, SendJobSnapshot } from './types.ts';

export interface ComposeProps {
  draft: DraftSnapshot;
  store: MailSharedStore;
  sessionExpired?: boolean;
  onClose: () => void;
  onJobCreated: (job: SendJobSnapshot) => void;
}

function nextIdempotencyKey(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export function Compose({ draft: initialDraft, store, sessionExpired = false, onClose, onJobCreated }: ComposeProps) {
  const [draftId] = React.useState(initialDraft.draftId);
  const [revision, setRevision] = React.useState(initialDraft.revision);
  const [to, setTo] = React.useState<string[]>(initialDraft.to);
  const [cc, setCc] = React.useState<string[]>(initialDraft.cc);
  const [bcc, setBcc] = React.useState<string[]>(initialDraft.bcc);
  const [subject, setSubject] = React.useState(initialDraft.subject);
  const [text, setText] = React.useState(initialDraft.text);
  const [saving, setSaving] = React.useState(false);
  const [submitting, setSubmitting] = React.useState(false);
  const [notice, setNotice] = React.useState('');
  const [confirmation, setConfirmation] = React.useState<{ confirmationId: string; challenges: SendChallenge[]; digest: string } | null>(null);

  const saveDraft = React.useCallback(async () => {
    setSaving(true);
    try {
      const res = await store.apiFetch<{ revision: number; draftDigest: string }>(`/drafts/${encodeURIComponent(draftId)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          expectedRevision: revision,
          patch: { to, cc, bcc, subject, text },
        }),
      });
      if (res.ok) {
        setRevision(res.data.revision);
        setNotice('已保存草稿');
        return { ok: true as const, revision: res.data.revision, digest: res.data.draftDigest };
      }
      setNotice('保存草稿失败，请检查收件人地址或刷新重试');
      return { ok: false as const };
    } finally {
      setSaving(false);
    }
  }, [bcc, cc, draftId, revision, store, subject, text, to]);

  async function handleSend() {
    if (submitting || saving || sessionExpired) return;
    if (to.length === 0 && cc.length === 0 && bcc.length === 0) {
      setNotice('请至少填写一个收件人');
      return;
    }
    setSubmitting(true);
    setNotice('');
    try {
      const saved = await saveDraft();
      if (!saved.ok) return;
      const idempotencyKey = nextIdempotencyKey('idk');
      const res = await store.apiFetch<
        | { kind: 'job'; sendJobId: string; state: SendJobSnapshot['state']; cancelBefore: string | null }
        | { kind: 'confirmation'; confirmationId: string; challenges: SendChallenge[] }
      >(`/drafts/${encodeURIComponent(draftId)}/send`, {
        method: 'POST',
        body: JSON.stringify({
          expectedRevision: saved.revision,
          expectedDigest: saved.digest,
          idempotencyKey,
        }),
      });
      if (!res.ok) {
        if (res.code === 'DLP_BLOCKED') setNotice('内容命中阻断规则，无法发送。');
        else if (res.code === 'SAFETY_UNAVAILABLE') setNotice('安全检查暂不可用，已阻断发送。');
        else setNotice('当前无法发起发送，请检查内容后重试。');
        return;
      }
      if (res.data.kind === 'confirmation') {
        setConfirmation({
          confirmationId: res.data.confirmationId,
          challenges: res.data.challenges,
          digest: saved.digest,
        });
      } else {
        onJobCreated({
          id: res.data.sendJobId,
          state: res.data.state,
          cancelBefore: res.data.cancelBefore,
          draftId,
          revision: saved.revision,
          errorCode: null,
        });
        onClose();
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function handleConfirmSend() {
    if (!confirmation || submitting) return;
    setSubmitting(true);
    try {
      const idempotencyKey = nextIdempotencyKey('cnf_idk');
      const res = await store.apiFetch<{ sendJobId: string; state: SendJobSnapshot['state']; cancelBefore: string | null }>(
        `/confirmations/${encodeURIComponent(confirmation.confirmationId)}/confirm`,
        {
          method: 'POST',
          body: JSON.stringify({ expectedDigest: confirmation.digest, idempotencyKey }),
        },
      );
      if (res.ok) {
        setConfirmation(null);
        onJobCreated({
          id: res.data.sendJobId,
          state: res.data.state,
          cancelBefore: res.data.cancelBefore,
          draftId,
          revision,
          errorCode: null,
        });
        onClose();
      } else {
        setConfirmation(null);
        setNotice('发送确认已失效，请重新发起。');
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCancelConfirmation() {
    if (!confirmation || submitting) return;
    setSubmitting(true);
    try {
      const res = await store.apiFetch(`/confirmations/${encodeURIComponent(confirmation.confirmationId)}/cancel`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      if (!res.ok) {
        setNotice('取消确认失败，请稍后重试。');
        return;
      }
      setConfirmation(null);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDiscardDraft() {
    if (submitting || saving) return;
    setSubmitting(true);
    try {
      const res = await store.apiFetch(`/drafts/${encodeURIComponent(draftId)}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ expectedRevision: revision }),
      });
      if (!res.ok) {
        setNotice('舍弃草稿失败，请稍后重试。');
        return;
      }
      onClose();
    } finally {
      setSubmitting(false);
    }
  }

  const contextEmails = [...to, ...cc];

  return (
    <section className="fmail-compose-panel" aria-label="写邮件">
      <div className="fmail-compose-head">
        <h2 className="fmail-title">
          {initialDraft.kind === 'forward' ? '转发邮件' : initialDraft.kind === 'new' ? '写邮件' : '回复邮件'}
        </h2>
        <div className="fmail-topbar-right">
          <button type="button" className="fmail-btn" disabled={saving || submitting || sessionExpired} onClick={() => void saveDraft()}>
            保存草稿
          </button>
          <button type="button" className="fmail-btn" onClick={onClose}>
            收起
          </button>
        </div>
      </div>

      <div className="fmail-compose-fields">
        <RecipientPicker label="收件人" inputId="fmail-to" values={to} contextEmails={contextEmails} onChange={setTo} store={store} />
        <RecipientPicker label="抄送" inputId="fmail-cc" values={cc} contextEmails={contextEmails} onChange={setCc} store={store} />
        <RecipientPicker label="密送" inputId="fmail-bcc" values={bcc} contextEmails={contextEmails} onChange={setBcc} store={store} />
        <div className="fmail-field-row">
          <label className="fmail-field-label" htmlFor="fmail-subject">主题</label>
          <input
            id="fmail-subject"
            type="text"
            className="fmail-input"
            value={subject}
            onChange={(event) => setSubject(event.target.value)}
            placeholder="填写邮件主题"
          />
        </div>
      </div>

      <textarea
        className="fmail-compose-textarea"
        aria-label="邮件正文"
        value={text}
        onChange={(event) => setText(event.target.value)}
        placeholder="输入纯文本正文…"
      />

      <div className="fmail-compose-foot">
        <span role="status" aria-live="polite" style={{ fontSize: '12px' }}>
          {notice || `修订 ${revision}`}
        </span>
        <div className="fmail-topbar-right">
          <button type="button" className="fmail-btn" disabled={saving || submitting || sessionExpired} onClick={() => void handleDiscardDraft()}>
            舍弃草稿
          </button>
          <button
            type="button"
            className="fmail-btn"
            data-variant="primary"
            disabled={submitting || sessionExpired}
            onClick={() => void handleSend()}
          >
            发送
          </button>
        </div>
      </div>

      {confirmation ? (
        <div className="fmail-modal-backdrop" role="dialog" aria-modal="true" aria-label="发送前确认">
          <div className="fmail-modal">
            <h3 className="fmail-title">发送前请确认</h3>
            {confirmation.challenges.map((ch, idx) => (
              <div key={`${ch.kind}-${idx}`} className="fmail-banner" style={{ flexDirection: 'column', alignItems: 'flex-start' }}>
                {ch.kind === 'protected_recipients' ? (
                  <>
                    <strong>包含受保护收件人（{ch.count ?? ch.matchedAddresses?.length ?? 0} 位）</strong>
                    <span>{(ch.matchedAddresses ?? []).join('、')}</span>
                  </>
                ) : (
                  <>
                    <strong>内容风险提醒</strong>
                    <span>命中规则：{(ch.ruleIds ?? []).join('、')}</span>
                    {(ch.redactedExcerpts ?? []).length > 0 ? (
                      <span>脱敏摘录：{(ch.redactedExcerpts ?? []).join('；')}</span>
                    ) : null}
                  </>
                )}
              </div>
            ))}
            <div className="fmail-topbar-right" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="fmail-btn" disabled={submitting} onClick={() => void handleCancelConfirmation()}>
                取消发送
              </button>
              <button type="button" className="fmail-btn" data-variant="primary" disabled={submitting} onClick={() => void handleConfirmSend()}>
                确认发送
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
