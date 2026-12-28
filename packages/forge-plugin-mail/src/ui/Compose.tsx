import * as React from 'react';
import { RecipientPicker, type RecipientPickerHandle } from './RecipientPicker.tsx';
import { evaluateDraftWarnings } from '../domain/draft-warnings.mjs';
import { useModalFocus } from './use-modal-focus.ts';
import type { DraftSnapshot, MailSharedStore, SendChallenge, SendJobSnapshot } from './types.ts';

export interface ComposeProps {
  draft: DraftSnapshot;
  store: MailSharedStore;
  sessionExpired?: boolean;
  supportsOab?: boolean;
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

const AUTOSAVE_IDLE_MS = 1000;
const MAX_DRAFT_BYTES = 262_144;
const ATTACHMENT_HINT_RE = /附件|附上|请查收|\battached\b|\battachment\b/iu;

function estimateUtf8Bytes(input: string): number {
  if (typeof TextEncoder === 'function') return new TextEncoder().encode(input).length;
  return input.length * 3;
}

const COMPOSE_TITLE: Record<DraftSnapshot['kind'], string> = {
  new: '写邮件',
  reply: '回复邮件',
  reply_all: '全部回复',
  forward: '转发邮件',
};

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

function formatSavedTime(ms: number): string {
  return new Date(ms).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function saveErrorNotice(code: string): string {
  if (code === 'INVALID_INPUT') return '保存草稿失败，请检查收件人地址或内容长度';
  if (code === 'STALE_REVISION') return '草稿已在别处变更，请重新打开后再编辑';
  if (code === 'TRANSPORT_UNAVAILABLE' || code === 'RATE_LIMITED') return '暂时无法连接邮件服务，请稍后重试';
  return '保存草稿失败，请稍后重试';
}

export function Compose({
  draft: initialDraft,
  store,
  sessionExpired = false,
  supportsOab,
  onClose,
  onJobCreated,
}: ComposeProps) {
  const [draftId] = React.useState(initialDraft.draftId);
  const [revision, setRevision] = React.useState(initialDraft.revision);
  const [to, setTo] = React.useState<string[]>(initialDraft.to);
  const [cc, setCc] = React.useState<string[]>(initialDraft.cc);
  const [bcc, setBcc] = React.useState<string[]>(initialDraft.bcc);
  const [showCc, setShowCc] = React.useState(initialDraft.cc.length > 0);
  const [showBcc, setShowBcc] = React.useState(initialDraft.bcc.length > 0);
  const [fullscreen, setFullscreen] = React.useState(false);
  const [subject, setSubject] = React.useState(initialDraft.subject);
  const [text, setText] = React.useState(initialDraft.text);
  const [savedFields, setSavedFields] = React.useState<ComposeFields>(() => fieldsOf(initialDraft));
  const [lastSavedLabel, setLastSavedLabel] = React.useState('');
  const [saving, setSaving] = React.useState(false);
  const [submitting, setSubmitting] = React.useState(false);
  const [autoSavePaused, setAutoSavePaused] = React.useState(false);
  const [attachmentHintDismissed, setAttachmentHintDismissed] = React.useState(false);
  const [notice, setNotice] = React.useState('');
  const [noticeTone, setNoticeTone] = React.useState<'idle' | 'success' | 'error'>('idle');
  const [confirmation, setConfirmation] = React.useState<{ confirmationId: string; challenges: SendChallenge[]; digest: string } | null>(null);
  const [selectedTemplateId, setSelectedTemplateId] = React.useState('');
  const [applyingTemplate, setApplyingTemplate] = React.useState(false);
  const toPickerRef = React.useRef<RecipientPickerHandle | null>(null);
  const ccPickerRef = React.useRef<RecipientPickerHandle | null>(null);
  const bccPickerRef = React.useRef<RecipientPickerHandle | null>(null);
  const dialogRef = React.useRef<HTMLDivElement | null>(null);
  const cancelButtonRef = React.useRef<HTMLButtonElement | null>(null);
  const mountedRef = React.useRef(true);

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const fields: ComposeFields = { to, cc, bcc, subject, text };
  const dirty = !sameFields(fields, savedFields);
  const hasAttachmentKeyword = ATTACHMENT_HINT_RE.test(subject) || ATTACHMENT_HINT_RE.test(text);
  const bodyBytes = estimateUtf8Bytes(subject) + estimateUtf8Bytes(text);
  const overCapacity = bodyBytes > MAX_DRAFT_BYTES;
  const nearCapacity = bodyBytes > MAX_DRAFT_BYTES * 0.8;
  const fromAddress = initialDraft.from || store.getSnapshot?.().bootstrap?.auth?.email || '';
  const totalRecipients = to.length + cc.length + bcc.length;

  function setStatus(message: string, tone: 'idle' | 'success' | 'error' = 'idle') {
    setNotice(message);
    setNoticeTone(tone);
  }

  const saveDraft = React.useCallback(async (fieldsToSave: ComposeFields, silent = false) => {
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
      if (!mountedRef.current) return { ok: false as const, code: 'UNMOUNTED' };
      if (res.ok) {
        setRevision(res.data.revision);
        setSavedFields({
          to: [...fieldsToSave.to],
          cc: [...fieldsToSave.cc],
          bcc: [...fieldsToSave.bcc],
          subject: fieldsToSave.subject,
          text: fieldsToSave.text,
        });
        setLastSavedLabel(formatSavedTime(Date.now()));
        setAutoSavePaused(false);
        setStatus(silent ? '' : '已保存草稿', silent ? 'idle' : 'success');
        return { ok: true as const, revision: res.data.revision, digest: res.data.draftDigest };
      }
      setAutoSavePaused(true);
      setStatus(saveErrorNotice(res.code), 'error');
      return { ok: false as const, code: res.code };
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  }, [draftId, revision, saving, store]);

  // Reset autosave backoff when the user edits any field.
  React.useEffect(() => {
    if (autoSavePaused) setAutoSavePaused(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [to, cc, bcc, subject, text]);

  // 1000ms idle auto-save (040C §2.1).
  React.useEffect(() => {
    if (!dirty || saving || submitting || sessionExpired || confirmation || autoSavePaused) return undefined;
    const snapshot: ComposeFields = { to: [...to], cc: [...cc], bcc: [...bcc], subject, text };
    const timer = window.setTimeout(() => {
      void saveDraft(snapshot, true);
    }, AUTOSAVE_IDLE_MS);
    return () => window.clearTimeout(timer);
  }, [autoSavePaused, bcc, cc, confirmation, dirty, saveDraft, saving, sessionExpired, subject, submitting, text, to]);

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
    await saveDraft(collected.fieldsToUse, false);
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
      const saved = await saveDraft(collected.fieldsToUse, false);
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
    if (estimateUtf8Bytes(fieldsToSend.subject) + estimateUtf8Bytes(fieldsToSend.text) > MAX_DRAFT_BYTES) {
      setStatus('正文超过 256 KB 上限，请精简后再发送。', 'error');
      return;
    }
    setTo(fieldsToSend.to);
    setCc(fieldsToSend.cc);
    setBcc(fieldsToSend.bcc);
    setSubmitting(true);
    setStatus('', 'idle');
    try {
      const saved = await saveDraft(fieldsToSend, false);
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
          subject: fieldsToSend.subject,
          recipientCount: fieldsToSend.to.length + fieldsToSend.cc.length + fieldsToSend.bcc.length,
        });
        onClose();
      }
    } finally {
      if (mountedRef.current) setSubmitting(false);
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
          subject,
          recipientCount: totalRecipients,
        });
        onClose();
      } else {
        setConfirmation(null);
        setStatus('发送确认已失效，请重新发起。', 'error');
      }
    } finally {
      if (mountedRef.current) setSubmitting(false);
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
      if (mountedRef.current) setSubmitting(false);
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
      if (mountedRef.current) setSubmitting(false);
    }
  }

  function handlePanelKeyDown(event: React.KeyboardEvent<HTMLElement>) {
    if (confirmation) return;
    if ((event.nativeEvent as KeyboardEvent | undefined)?.isComposing || event.keyCode === 229) return;
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      // 040A §5.2 & 040C §1: Cmd/Ctrl+Enter MUST only save draft, never send.
      event.preventDefault();
      void handleSaveDraft();
    } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      void handleSaveDraft();
    } else if (event.key === 'Escape' && !event.defaultPrevented) {
      event.preventDefault();
      if (fullscreen) setFullscreen(false);
      else void handleCollapse();
    }
  }

  useModalFocus(Boolean(confirmation), dialogRef, cancelButtonRef, () => {
    void handleCancelConfirmation();
  });

  const internalDomains = store.getSnapshot?.().bootstrap?.settings?.internalDomains ?? [];
  const draftWarnings = evaluateDraftWarnings({
    to,
    cc,
    bcc,
    subject,
    text,
    kind: initialDraft.kind,
    hasAttachments: false,
    internalDomains,
  }).filter((w) => !(attachmentHintDismissed && w.code === 'MISSING_ATTACHMENT'));

  async function handleApplyTemplate(templateId: string) {
    setSelectedTemplateId('');
    if (!templateId || applyingTemplate) return;
    setApplyingTemplate(true);
    try {
      const res = await store.apiFetch<{ text: string; templateId: string }>('/templates/apply', {
        method: 'POST',
        body: JSON.stringify({ templateId, text, includeSignature: true }),
      });
      if (res.ok) {
        setText(res.data.text);
        setStatus('已套用办公模板（仅更新正文，不发送邮件）', 'success');
      } else {
        setStatus('套用模板失败，请稍后重试', 'error');
      }
    } finally {
      if (mountedRef.current) setApplyingTemplate(false);
    }
  }

  const contextEmails = [...to, ...cc];
  const footerTone = notice ? noticeTone : (dirty ? 'dirty' : 'idle');
  const statusText = saving
    ? '正在保存…'
    : notice || (dirty ? '有未保存更改' : (lastSavedLabel ? `已保存 · ${lastSavedLabel}` : '草稿已就绪'));
  const composeTitle = COMPOSE_TITLE[initialDraft.kind] ?? '写邮件';

  return (
    <section
      className="fmail-compose-panel"
      data-fullscreen={fullscreen ? 'true' : 'false'}
      aria-label={composeTitle}
      onKeyDown={handlePanelKeyDown}
    >
      <div className="fmail-compose-head">
        <div className="fmail-compose-title-group">
          <h2 className="fmail-title">{composeTitle}</h2>
          {fromAddress ? <span className="fmail-compose-from">发件人：{fromAddress}</span> : null}
        </div>
        <div className="fmail-topbar-right">
          <select
            className="fmail-wb-select"
            aria-label="套用办公模板"
            value={selectedTemplateId}
            disabled={applyingTemplate || saving || submitting || sessionExpired}
            onChange={(e) => void handleApplyTemplate(e.target.value)}
          >
            <option value="">办公模板…</option>
            <option value="office-standard">日常正式办公</option>
            <option value="office-notice">通知与提醒</option>
            <option value="office-minutes">会议纪要与进展</option>
            <option value="business-formal">正式商务邮件</option>
          </select>
          <button
            type="button"
            className="fmail-btn fmail-compose-expand-btn"
            aria-pressed={fullscreen}
            onClick={() => setFullscreen((prev) => !prev)}
          >
            {fullscreen ? '退出全屏' : '全屏'}
          </button>
          <button type="button" className="fmail-btn" disabled={saving || submitting || sessionExpired} onClick={() => void handleSaveDraft()}>
            {saving ? '保存中…' : '保存草稿'}
          </button>
          <button type="button" className="fmail-btn" disabled={saving || submitting} onClick={() => void handleCollapse()}>
            收起
          </button>
        </div>
      </div>

      {draftWarnings.some((w) => w.code !== 'MISSING_ATTACHMENT' && w.code !== 'EMPTY_SUBJECT') ? (
        <div className="fmail-warning-banner" role="status" data-testid="fmail-compose-presend-warnings">
          {draftWarnings
            .filter((w) => w.code !== 'MISSING_ATTACHMENT' && w.code !== 'EMPTY_SUBJECT')
            .map((w) => <span key={w.code}>• {w.message}</span>)}
        </div>
      ) : null}

      <div className="fmail-compose-fields">
        <RecipientPicker
          ref={toPickerRef}
          label="收件人"
          inputId="fmail-to"
          values={to}
          contextEmails={contextEmails}
          otherFieldRecipients={[
            ...cc.map((email) => ({ email, label: '抄送' })),
            ...bcc.map((email) => ({ email, label: '密送' })),
          ]}
          supportsOab={supportsOab}
          onChange={setTo}
          store={store}
        />
        {showCc ? (
          <RecipientPicker
            ref={ccPickerRef}
            label="抄送"
            inputId="fmail-cc"
            values={cc}
            contextEmails={contextEmails}
            otherFieldRecipients={[
              ...to.map((email) => ({ email, label: '收件人' })),
              ...bcc.map((email) => ({ email, label: '密送' })),
            ]}
            supportsOab={supportsOab}
            onChange={setCc}
            store={store}
          />
        ) : null}
        {showBcc ? (
          <RecipientPicker
            ref={bccPickerRef}
            label="密送"
            inputId="fmail-bcc"
            values={bcc}
            contextEmails={contextEmails}
            otherFieldRecipients={[
              ...to.map((email) => ({ email, label: '收件人' })),
              ...cc.map((email) => ({ email, label: '抄送' })),
            ]}
            supportsOab={supportsOab}
            onChange={setBcc}
            store={store}
          />
        ) : null}
        {!showCc || !showBcc ? (
          <div className="fmail-cc-toggle-row">
            {!showCc ? (
              <button type="button" className="fmail-link-btn" onClick={() => setShowCc(true)}>
                添加抄送
              </button>
            ) : null}
            {!showBcc ? (
              <button type="button" className="fmail-link-btn" onClick={() => setShowBcc(true)}>
                添加密送
              </button>
            ) : null}
          </div>
        ) : null}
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

      {hasAttachmentKeyword && !attachmentHintDismissed ? (
        <div className="fmail-compose-hint-bar" role="status">
          <span>当前版本暂不支持附件，请核对正文后继续发送。</span>
          <button
            type="button"
            className="fmail-inline-link"
            onClick={() => setAttachmentHintDismissed(true)}
          >
            知道了
          </button>
        </div>
      ) : null}

      <textarea
        className="fmail-compose-textarea"
        aria-label="邮件正文"
        value={text}
        onChange={(event) => setText(event.target.value)}
        placeholder="输入纯文本正文…"
      />

      <div className="fmail-compose-foot">
        <div className="fmail-compose-status-group">
          <span role="status" aria-live="polite" className="fmail-compose-status" data-tone={footerTone}>
            <span className="fmail-compose-status-dot" aria-hidden="true" />
            {statusText}
          </span>
          {nearCapacity ? (
            <span className="fmail-compose-capacity" data-tone={overCapacity ? 'danger' : 'warn'}>
              {Math.ceil(bodyBytes / 1024)} / 256 KB
            </span>
          ) : null}
          <span className="fmail-compose-shortcut-note">⌘Enter 保存草稿</span>
        </div>
        <div className="fmail-topbar-right">
          <button type="button" className="fmail-btn" disabled={saving || submitting || sessionExpired} onClick={() => void handleDiscardDraft()}>
            舍弃草稿
          </button>
          <button
            type="button"
            className="fmail-btn"
            data-variant="primary"
            disabled={saving || submitting || sessionExpired || overCapacity}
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
            <div className="fmail-confirm-summary">
              <span>主题：<strong>{subject || '（无主题）'}</strong></span>
              <span>收件人：共 {totalRecipients} 位（收件 {to.length}{cc.length > 0 ? ` · 抄送 ${cc.length}` : ''}{bcc.length > 0 ? ` · 密送 ${bcc.length}` : ''}）</span>
            </div>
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
