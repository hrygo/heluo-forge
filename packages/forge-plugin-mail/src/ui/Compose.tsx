import * as React from 'react';
import { RecipientPicker, type RecipientPickerHandle } from './RecipientPicker.tsx';
import { useModalFocus } from './use-modal-focus.ts';
import type { DraftSnapshot, MailSharedStore, SendChallenge, SendJobSnapshot } from './types.ts';

export interface ComposeProps {
  draft: DraftSnapshot;
  store: MailSharedStore;
  sessionExpired?: boolean;
  onClose: () => void;
  onJobCreated: (job: SendJobSnapshot) => void;
}

interface ComposeFields {
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  text: string;
}

function fieldsOf(draft: DraftSnapshot): ComposeFields {
  return {
    to: [...draft.to],
    cc: [...draft.cc],
    bcc: [...draft.bcc],
    subject: draft.subject,
    text: draft.text,
  };
}

function sameFields(left: ComposeFields, right: ComposeFields): boolean {
  const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((value, index) => value === b[index]);
  return left.subject === right.subject
    && left.text === right.text
    && sameList(left.to, right.to)
    && sameList(left.cc, right.cc)
    && sameList(left.bcc, right.bcc);
}

function nextIdempotencyKey(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function saveErrorNotice(code: string): string {
  if (code === 'INVALID_INPUT') return '保存草稿失败，请检查收件人地址或内容长度';
  if (code === 'STALE_REVISION') return '草稿已在别处变更，请重新打开后再编辑';
  if (code === 'TRANSPORT_UNAVAILABLE' || code === 'RATE_LIMITED') return '暂时无法连接邮件服务，请稍后重试';
  return '保存草稿失败，请稍后重试';
}

export function Compose({ draft: initialDraft, store, sessionExpired = false, onClose, onJobCreated }: ComposeProps) {
  const [draftId] = React.useState(initialDraft.draftId);
  const [revision, setRevision] = React.useState(initialDraft.revision);
  const [to, setTo] = React.useState<string[]>(initialDraft.to);
  const [cc, setCc] = React.useState<string[]>(initialDraft.cc);
  const [bcc, setBcc] = React.useState<string[]>(initialDraft.bcc);
  const [showCcBcc, setShowCcBcc] = React.useState(initialDraft.cc.length > 0 || initialDraft.bcc.length > 0);
  const [subject, setSubject] = React.useState(initialDraft.subject);
  const [text, setText] = React.useState(initialDraft.text);
  const [savedFields, setSavedFields] = React.useState<ComposeFields>(() => fieldsOf(initialDraft));
  const [saving, setSaving] = React.useState(false);
  const [submitting, setSubmitting] = React.useState(false);
  const [notice, setNotice] = React.useState('');
  const [noticeTone, setNoticeTone] = React.useState<'idle' | 'success' | 'error'>('idle');
  const [confirmation, setConfirmation] = React.useState<{ confirmationId: string; challenges: SendChallenge[]; digest: string } | null>(null);
  const toPickerRef = React.useRef<RecipientPickerHandle | null>(null);
  const ccPickerRef = React.useRef<RecipientPickerHandle | null>(null);
  const bccPickerRef = React.useRef<RecipientPickerHandle | null>(null);
  const dialogRef = React.useRef<HTMLDivElement | null>(null);
  const cancelButtonRef = React.useRef<HTMLButtonElement | null>(null);

  const fields: ComposeFields = { to, cc, bcc, subject, text };
  const dirty = !sameFields(fields, savedFields);

  function setStatus(message: string, tone: 'idle' | 'success' | 'error' = 'idle') {
    setNotice(message);
    setNoticeTone(tone);
  }

  async function saveDraft(fieldsToSave: ComposeFields = fields) {
    if (saving) return { ok: false as const, code: 'BUSY' };
    setSaving(true);
    try {
      const res = await store.apiFetch<{ revision: number; draftDigest: string }>(`/drafts/${encodeURIComponent(draftId)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          expectedRevision: revision,
          patch: {
            to: fieldsToSave.to,
            cc: fieldsToSave.cc,
            bcc: fieldsToSave.bcc,
            subject: fieldsToSave.subject,
            text: fieldsToSave.text,
          },
        }),
      });
      if (res.ok) {
        setRevision(res.data.revision);
        setSavedFields({
          to: [...fieldsToSave.to],
          cc: [...fieldsToSave.cc],
          bcc: [...fieldsToSave.bcc],
          subject: fieldsToSave.subject,
          text: fieldsToSave.text,
        });
        setStatus('已保存草稿', 'success');
        return { ok: true as const, revision: res.data.revision, digest: res.data.draftDigest };
      }
      setStatus(saveErrorNotice(res.code), 'error');
      return { ok: false as const, code: res.code };
    } finally {
      setSaving(false);
    }
  }

  function invalidRecipientMessage(invalid: string[]): string {
    const first = invalid[0] ?? '';
    return `请检查收件人邮箱格式${first ? `：${first}` : ''}`;
  }

  function collectFieldsFromPickers(): { fieldsToUse: ComposeFields; invalid: string[] } {
    const toResult = toPickerRef.current?.commitPending() ?? { values: to, invalid: [] };
    const ccResult = ccPickerRef.current?.commitPending() ?? { values: cc, invalid: [] };
    const bccResult = bccPickerRef.current?.commitPending() ?? { values: bcc, invalid: [] };
    const invalid = [...toResult.invalid, ...ccResult.invalid, ...bccResult.invalid];
    return {
      fieldsToUse: {
        to: toResult.values,
        cc: ccResult.values,
        bcc: bccResult.values,
        subject,
        text,
      },
      invalid,
    };
  }

  async function handleSaveDraft() {
    if (submitting || saving || sessionExpired) return;
    const collected = collectFieldsFromPickers();
    if (collected.invalid.length > 0) {
      setStatus(invalidRecipientMessage(collected.invalid), 'error');
      return;
    }
    setTo(collected.fieldsToUse.to);
    setCc(collected.fieldsToUse.cc);
    setBcc(collected.fieldsToUse.bcc);
    await saveDraft(collected.fieldsToUse);
  }

  async function handleCollapse() {
    if (saving || submitting) return;
    const collected = collectFieldsFromPickers();
    if (collected.invalid.length > 0) {
      setStatus(invalidRecipientMessage(collected.invalid), 'error');
      return;
    }
    setTo(collected.fieldsToUse.to);
    setCc(collected.fieldsToUse.cc);
    setBcc(collected.fieldsToUse.bcc);
    if (!sameFields(collected.fieldsToUse, savedFields)) {
      const saved = await saveDraft(collected.fieldsToUse);
      if (!saved.ok) return;
    }
    onClose();
  }

  async function handleSend() {
    if (submitting || saving || sessionExpired) return;
    const collected = collectFieldsFromPickers();
    const { fieldsToUse: fieldsToSend, invalid } = collected;
    if (invalid.length > 0) {
      setStatus(invalidRecipientMessage(invalid), 'error');
      return;
    }
    if (fieldsToSend.to.length === 0 && fieldsToSend.cc.length === 0 && fieldsToSend.bcc.length === 0) {
      setStatus('请至少填写一个收件人', 'error');
      return;
    }
    setTo(fieldsToSend.to);
    setCc(fieldsToSend.cc);
    setBcc(fieldsToSend.bcc);
    setSubmitting(true);
    setStatus('', 'idle');
    try {
      const saved = await saveDraft(fieldsToSend);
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
        if (res.code === 'DLP_BLOCKED') setStatus('内容命中阻断规则，无法发送。', 'error');
        else if (res.code === 'SAFETY_UNAVAILABLE') setStatus('安全检查暂不可用，已阻断发送。', 'error');
        else setStatus('当前无法发起发送，请检查内容后重试。', 'error');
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
        setStatus('发送确认已失效，请重新发起。', 'error');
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
        setStatus('取消确认失败，请稍后重试。', 'error');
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
        setStatus('舍弃草稿失败，请稍后重试。', 'error');
        return;
      }
      onClose();
    } finally {
      setSubmitting(false);
    }
  }

  function handlePanelKeyDown(event: React.KeyboardEvent<HTMLElement>) {
    if (confirmation) return;
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      void handleSend();
    } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      void handleSaveDraft();
    } else if (event.key === 'Escape' && !event.defaultPrevented) {
      event.preventDefault();
      void handleCollapse();
    }
  }

  useModalFocus(Boolean(confirmation), dialogRef, cancelButtonRef, () => {
    void handleCancelConfirmation();
  });

  const contextEmails = [...to, ...cc];
  const footerTone = notice ? noticeTone : (dirty ? 'dirty' : 'idle');

  return (
    <section className="fmail-compose-panel" aria-label="写邮件" onKeyDown={handlePanelKeyDown}>
      <div className="fmail-compose-head">
        <h2 className="fmail-title">
          {initialDraft.kind === 'forward' ? '转发邮件' : initialDraft.kind === 'new' ? '写邮件' : '回复邮件'}
        </h2>
        <div className="fmail-topbar-right">
          <button type="button" className="fmail-btn" disabled={saving || submitting || sessionExpired} onClick={() => void handleSaveDraft()}>
            {saving ? '保存中…' : '保存草稿'}
          </button>
          <button type="button" className="fmail-btn" disabled={saving || submitting} onClick={() => void handleCollapse()}>
            收起
          </button>
        </div>
      </div>

      <div className="fmail-compose-fields">
        <RecipientPicker ref={toPickerRef} label="收件人" inputId="fmail-to" values={to} contextEmails={contextEmails} onChange={setTo} store={store} />
        {showCcBcc ? (
          <>
            <RecipientPicker ref={ccPickerRef} label="抄送" inputId="fmail-cc" values={cc} contextEmails={contextEmails} onChange={setCc} store={store} />
            <RecipientPicker ref={bccPickerRef} label="密送" inputId="fmail-bcc" values={bcc} contextEmails={contextEmails} onChange={setBcc} store={store} />
          </>
        ) : (
          <div className="fmail-cc-toggle-row">
            <button type="button" className="fmail-link-btn" onClick={() => setShowCcBcc(true)}>
              添加抄送 / 密送
            </button>
          </div>
        )}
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
        <span role="status" aria-live="polite" className="fmail-compose-status" data-tone={footerTone}>
          {notice || (dirty ? '有未保存更改' : `修订 ${revision}`)}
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
          <div className="fmail-modal" ref={dialogRef} tabIndex={-1}>
            <h3 className="fmail-title">发送前请确认</h3>
            {confirmation.challenges.map((ch, idx) => (
              <div key={`${ch.kind}-${idx}`} className="fmail-banner fmail-confirm-challenge">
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
            <div className="fmail-modal-actions">
              <button
                ref={cancelButtonRef}
                type="button"
                className="fmail-btn"
                data-variant="primary"
                disabled={submitting}
                onClick={() => void handleCancelConfirmation()}
              >
                取消发送
              </button>
              <button
                type="button"
                className="fmail-btn"
                data-variant="danger"
                disabled={submitting}
                onClick={() => void handleConfirmSend()}
              >
                确认发送
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
