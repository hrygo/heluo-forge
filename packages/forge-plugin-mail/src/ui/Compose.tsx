import * as React from 'react';
import { formatDlpRuleLabel } from './dlp-labels.ts';
import { IconCompose, IconMaximize, IconMinimize, IconSend, IconX } from './icons.tsx';
import { RecipientPicker, type RecipientPickerHandle } from './RecipientPicker.tsx';
import { evaluateDraftWarnings } from '../domain/draft-warnings.mjs';
import { applySignatureToText, SIGNATURE_DELIMITER, stripSignatureFromText } from '../domain/signature.mjs';
import { useAnimatedPresence } from './use-animated-presence.ts';
import { useModalFocus } from './use-modal-focus.ts';
import type { DraftSnapshot, MailSharedStore, MailTemplateItem, SendChallenge, SendJobSnapshot } from './types.ts';

export interface ComposeProps {
  draft: DraftSnapshot;
  store: MailSharedStore;
  sessionExpired?: boolean;
  supportsOab?: boolean;
  panelActive?: boolean;
  hasSiblingModal?: boolean;
  onManageTemplates?: () => void;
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
const DRAFT_BACKUP_PREFIX = 'fmail_draft_backup:';

interface DraftBackupPayload extends ComposeFields {
  savedAt: string;
}

function readDraftBackup(draftId: string): DraftBackupPayload | null {
  if (!draftId) return null;
  try {
    if (typeof sessionStorage === 'undefined') return null;
    const raw = sessionStorage.getItem(`${DRAFT_BACKUP_PREFIX}${draftId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<DraftBackupPayload>;
    if (!Array.isArray(parsed.to) || !Array.isArray(parsed.cc) || !Array.isArray(parsed.bcc)) return null;
    return {
      to: parsed.to.map(String),
      cc: parsed.cc.map(String),
      bcc: parsed.bcc.map(String),
      subject: String(parsed.subject ?? ''),
      text: String(parsed.text ?? ''),
      savedAt: String(parsed.savedAt ?? ''),
    };
  } catch {
    return null;
  }
}

function writeDraftBackup(draftId: string, fields: ComposeFields): void {
  if (!draftId) return;
  try {
    if (typeof sessionStorage === 'undefined') return;
    const payload: DraftBackupPayload = { ...fields, savedAt: new Date().toISOString() };
    sessionStorage.setItem(`${DRAFT_BACKUP_PREFIX}${draftId}`, JSON.stringify(payload));
  } catch {
    // Ignore storage quota or restricted test environments.
  }
}

function clearDraftBackup(draftId: string): void {
  if (!draftId) return;
  try {
    if (typeof sessionStorage === 'undefined') return;
    sessionStorage.removeItem(`${DRAFT_BACKUP_PREFIX}${draftId}`);
  } catch {
    // Ignore storage errors.
  }
}

function renderSafePlainPreview(rawText: string): React.ReactNode {
  const normalized = rawText.replace(/\r\n/gu, '\n');
  const quoteIdx = normalized.indexOf('\n\n---------- ');
  const mainPart = quoteIdx >= 0 ? normalized.slice(0, quoteIdx) : normalized;
  const quotePart = quoteIdx >= 0 ? normalized.slice(quoteIdx + 2) : '';
  const sigIdx = mainPart.indexOf(SIGNATURE_DELIMITER);
  const bodyPart = sigIdx >= 0 ? mainPart.slice(0, sigIdx) : mainPart;
  const sigPart = sigIdx >= 0 ? mainPart.slice(sigIdx + SIGNATURE_DELIMITER.length) : '';
  const paragraphs = bodyPart.split(/\n{2,}/u).filter((p) => p.length > 0);

  return (
    <div className="fmail-compose-preview" data-testid="fmail-compose-preview">
      {paragraphs.length > 0 ? (
        paragraphs.map((para, idx) => (
          <p key={idx} className="fmail-compose-preview-para">{para}</p>
        ))
      ) : (
        <p className="fmail-compose-preview-empty">暂无正文内容</p>
      )}
      {sigPart ? (
        <div className="fmail-compose-preview-sig">
          <div className="fmail-compose-preview-divider" aria-hidden="true" />
          <pre className="fmail-compose-preview-pre">{sigPart}</pre>
        </div>
      ) : null}
      {quotePart ? (
        <blockquote className="fmail-compose-preview-quote">{quotePart}</blockquote>
      ) : null}
    </div>
  );
}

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
  panelActive = true,
  hasSiblingModal = false,
  onManageTemplates,
  onClose,
  onJobCreated,
}: ComposeProps) {
  const [draftId, setDraftId] = React.useState(initialDraft.draftId);
  const [revision, setRevision] = React.useState(initialDraft.revision);
  const [to, setTo] = React.useState<string[]>(initialDraft.to);
  const [cc, setCc] = React.useState<string[]>(initialDraft.cc);
  const [bcc, setBcc] = React.useState<string[]>(initialDraft.bcc);
  const [showCc, setShowCc] = React.useState(initialDraft.cc.length > 0);
  const [showBcc, setShowBcc] = React.useState(initialDraft.bcc.length > 0);
  const [fullscreen, setFullscreen] = React.useState(false);
  const [subject, setSubject] = React.useState(initialDraft.subject);
  const [subjectTouched, setSubjectTouched] = React.useState(false);
  const [sendAttempted, setSendAttempted] = React.useState(false);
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
  const [pendingTemplate, setPendingTemplate] = React.useState<{
    templateId: string;
    templateName: string;
    replaceText: string;
    insertText: string;
    subjectPrefix: string;
  } | null>(null);
  const [templateUndo, setTemplateUndo] = React.useState<{ text: string; subject: string } | null>(null);
  const [templatePreviewMode, setTemplatePreviewMode] = React.useState<'insert' | 'replace'>('replace');
  const [templatePreviewExpanded, setTemplatePreviewExpanded] = React.useState(false);
  const [viewMode, setViewMode] = React.useState<'write' | 'preview'>('write');
  const [includeSignature, setIncludeSignature] = React.useState(() => initialDraft.text.includes(SIGNATURE_DELIMITER));
  const [builtinTemplates, setBuiltinTemplates] = React.useState<MailTemplateItem[]>([]);
  const [customTemplates, setCustomTemplates] = React.useState<MailTemplateItem[]>([]);
  const templatesLoadedRef = React.useRef(false);
  const unsavedBackupKey = React.useMemo(() => {
    const accountId = store.getSnapshot?.()?.bootstrap?.account?.accountId ?? '';
    const scope = String(accountId || initialDraft.from || 'default').trim().toLowerCase();
    return `unsaved:${scope || 'default'}`;
  }, [initialDraft.from, store]);
  const activeBackupKey = draftId || (initialDraft.kind === 'new' ? unsavedBackupKey : '');
  const [pendingBackup, setPendingBackup] = React.useState<DraftBackupPayload | null>(() => {
    const initKey = initialDraft.draftId || (initialDraft.kind === 'new' ? unsavedBackupKey : '');
    if (!initKey) return null;
    const existing = readDraftBackup(initKey);
    if (!existing) return null;
    return sameFields(existing, fieldsOf(initialDraft)) ? null : existing;
  });
  const toPickerRef = React.useRef<RecipientPickerHandle | null>(null);
  const ccPickerRef = React.useRef<RecipientPickerHandle | null>(null);
  const bccPickerRef = React.useRef<RecipientPickerHandle | null>(null);
  const panelRef = React.useRef<HTMLElement | null>(null);
  const textareaRef = React.useRef<HTMLTextAreaElement | null>(null);
  const confirmBackdropRef = React.useRef<HTMLDivElement | null>(null);
  const dialogRef = React.useRef<HTMLDivElement | null>(null);
  const cancelButtonRef = React.useRef<HTMLButtonElement | null>(null);
  const lastConfirmRef = React.useRef<{ confirmationId: string; challenges: SendChallenge[]; digest: string } | null>(null);
  if (confirmation) lastConfirmRef.current = confirmation;
  const confirmPresence = useAnimatedPresence(Boolean(confirmation), {
    exitMs: 110,
    elementRef: confirmBackdropRef,
  });
  const displayConfirmation = confirmation ?? lastConfirmRef.current;
  const mountedRef = React.useRef(true);
  const initialBodyRef = React.useRef(initialDraft.text);

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  React.useEffect(() => {
    if (initialDraft.to.length === 0) toPickerRef.current?.focus();
    else textareaRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const fields: ComposeFields = { to, cc, bcc, subject, text };
  const dirty = !sameFields(fields, savedFields);
  const bodyBytes = estimateUtf8Bytes(subject) + estimateUtf8Bytes(text);
  const overCapacity = bodyBytes > MAX_DRAFT_BYTES;
  const nearCapacity = bodyBytes > MAX_DRAFT_BYTES * 0.8;
  const fromAddress = initialDraft.from || store.getSnapshot?.().bootstrap?.auth?.email || '';
  const signatureText = (store.getSnapshot?.().bootstrap?.settings?.signatureText ?? '').trim();
  const totalRecipients = to.length + cc.length + bcc.length;

  const ensureTemplatesLoaded = React.useCallback(() => {
    if (templatesLoadedRef.current) return;
    templatesLoadedRef.current = true;
    void store.apiFetch<{
      templates?: Array<{ id: string; name: string; description: string }>;
      builtin?: MailTemplateItem[];
      custom?: MailTemplateItem[];
    }>('/templates').then((res) => {
      if (!mountedRef.current) return;
      if (!res.ok) {
        templatesLoadedRef.current = false;
        return;
      }
      const builtins = res.data.builtin ?? (res.data.templates ?? []).map((t) => ({ ...t, source: 'builtin' as const }));
      setBuiltinTemplates(builtins);
      setCustomTemplates(res.data.custom ?? []);
    }).catch(() => {
      templatesLoadedRef.current = false;
    });
  }, [store]);

  const isBlankUnsaved = React.useCallback((f: ComposeFields) => (
    f.to.length === 0
    && f.cc.length === 0
    && f.bcc.length === 0
    && f.subject.trim() === ''
    && (f.text.trim() === '' || f.text === initialBodyRef.current)
  ), []);

  React.useEffect(() => {
    if (sessionExpired) {
      clearDraftBackup(draftId);
      clearDraftBackup(unsavedBackupKey);
      setPendingBackup(null);
      return;
    }
    if (dirty && !pendingBackup && activeBackupKey) {
      const current: ComposeFields = { to, cc, bcc, subject, text };
      if (!draftId && isBlankUnsaved(current)) return;
      writeDraftBackup(activeBackupKey, current);
    }
  }, [activeBackupKey, bcc, cc, dirty, draftId, isBlankUnsaved, pendingBackup, sessionExpired, subject, text, to, unsavedBackupKey]);

  function setStatus(message: string, tone: 'idle' | 'success' | 'error' = 'idle') {
    setNotice(message);
    setNoticeTone(tone);
  }

  const saveDraft = React.useCallback(async (fieldsToSave: ComposeFields, silent = false) => {
    if (saving) return { ok: false as const, code: 'BUSY' };
    setSaving(true);
    try {
      let effectiveDraftId = draftId;
      let res: { ok: true; status: number; data: { draftId?: string; revision: number; draftDigest: string } } | { ok: false; status: number; code: string };
      if (!effectiveDraftId) {
        res = await store.apiFetch<{ draftId: string; revision: number; draftDigest: string }>('/drafts', {
          method: 'POST',
          body: JSON.stringify({
            kind: initialDraft.kind,
            to: fieldsToSave.to,
            cc: fieldsToSave.cc,
            bcc: fieldsToSave.bcc,
            subject: fieldsToSave.subject,
            text: fieldsToSave.text,
            includeSignature,
          }),
        });
        if (res.ok && res.data.draftId) {
          effectiveDraftId = res.data.draftId;
          store.setActiveDraftCount?.(Number(store.getSnapshot?.().bootstrap?.activeDraftCount ?? 0) + 1);
        }
      } else {
        res = await store.apiFetch<{ revision: number; draftDigest: string }>(`/drafts/${encodeURIComponent(effectiveDraftId)}`, {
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
      }
      if (!mountedRef.current) return { ok: false as const, code: 'UNMOUNTED' };
      if (res.ok) {
        if (!draftId && effectiveDraftId) setDraftId(effectiveDraftId);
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
        clearDraftBackup(unsavedBackupKey);
        if (effectiveDraftId) clearDraftBackup(effectiveDraftId);
        setPendingBackup(null);
        setStatus(silent ? '' : '已保存草稿', silent ? 'idle' : 'success');
        return { ok: true as const, draftId: effectiveDraftId, revision: res.data.revision, digest: res.data.draftDigest };
      }
      setAutoSavePaused(true);
      setStatus(saveErrorNotice(res.code), 'error');
      return { ok: false as const, code: res.code };
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  }, [draftId, includeSignature, initialDraft.kind, revision, saving, store, unsavedBackupKey]);

  // Reset autosave backoff when the user edits any field.
  React.useEffect(() => {
    if (autoSavePaused) setAutoSavePaused(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [to, cc, bcc, subject, text]);

  // 1000ms idle auto-save (040C §2.1); skip creating empty backend drafts.
  React.useEffect(() => {
    if (!dirty || saving || submitting || sessionExpired || confirmation || pendingTemplate || autoSavePaused) return undefined;
    const snapshot: ComposeFields = { to: [...to], cc: [...cc], bcc: [...bcc], subject, text };
    if (!draftId && isBlankUnsaved(snapshot)) return undefined;
    const timer = window.setTimeout(() => {
      void saveDraft(snapshot, true);
    }, AUTOSAVE_IDLE_MS);
    return () => window.clearTimeout(timer);
  }, [autoSavePaused, bcc, cc, confirmation, dirty, draftId, isBlankUnsaved, pendingTemplate, saveDraft, saving, sessionExpired, subject, submitting, text, to]);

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
    if (!draftId && isBlankUnsaved(collected.fieldsToUse)) {
      onClose();
      return;
    }
    if (!sameFields(collected.fieldsToUse, savedFields)) {
      const saved = await saveDraft(collected.fieldsToUse, false);
      if (!saved.ok) return;
    }
    store.announce?.('草稿已保存至顶栏「本地草稿」，可随时继续编辑');
    onClose();
  }

  async function handleSend() {
    if (submitting || saving || sessionExpired) return;
    setSendAttempted(true);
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
      if (!saved.ok || !saved.draftId) return;
      const targetDraftId = saved.draftId;
      const idempotencyKey = nextIdempotencyKey('idk');
      const res = await store.apiFetch<
        | { kind: 'job'; sendJobId: string; state: SendJobSnapshot['state']; cancelBefore: string | null }
        | { kind: 'confirmation'; confirmationId: string; challenges: SendChallenge[] }
      >(`/drafts/${encodeURIComponent(targetDraftId)}/send`, {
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
        clearDraftBackup(targetDraftId);
        clearDraftBackup(unsavedBackupKey);
        onJobCreated({
          id: res.data.sendJobId,
          state: res.data.state,
          cancelBefore: res.data.cancelBefore,
          draftId: targetDraftId,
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
        clearDraftBackup(draftId);
        clearDraftBackup(unsavedBackupKey);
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
    if (!draftId) {
      clearDraftBackup(unsavedBackupKey);
      setPendingBackup(null);
      onClose();
      return;
    }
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
      clearDraftBackup(draftId);
      clearDraftBackup(unsavedBackupKey);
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
      if (pendingTemplate) setPendingTemplate(null);
      else if (fullscreen) setFullscreen(false);
      else void handleCollapse();
    }
  }

  useModalFocus(Boolean(confirmation), dialogRef, cancelButtonRef, () => {
    void handleCancelConfirmation();
  });

  const bootstrapSnap = store.getSnapshot?.().bootstrap;
  const fromDomain = (() => {
    const clean = fromAddress.trim().toLowerCase();
    const at = clean.lastIndexOf('@');
    return at >= 0 ? clean.slice(at + 1).trim().replace(/^\./u, '') : '';
  })();
  const internalDomains = [...new Set([
    ...(Array.isArray(bootstrapSnap?.effectiveInternalDomains) ? bootstrapSnap.effectiveInternalDomains : []),
    ...(fromDomain ? [fromDomain] : []),
    ...(Array.isArray(bootstrapSnap?.settings?.internalDomains) ? bootstrapSnap.settings.internalDomains : []),
  ].map((d) => String(d ?? '').trim().toLowerCase().replace(/^\./u, '')).filter(Boolean))];
  const draftWarnings = evaluateDraftWarnings({
    to,
    cc,
    bcc,
    subject,
    text,
    kind: initialDraft.kind,
    hasAttachments: false,
    internalDomains,
  }).filter((w) => {
    if (attachmentHintDismissed && w.code === 'MISSING_ATTACHMENT') return false;
    if (w.code === 'EMPTY_SUBJECT' && !subjectTouched && !sendAttempted) return false;
    return true;
  });

  // Stable document Escape handler scoped to active panel without interfering with host or sibling dialogs.
  const escapeStateRef = React.useRef({
    confirmation: false,
    pendingTemplate: false,
    fullscreen: false,
    panelActive: true,
    hasSiblingModal: false,
    onExitFullscreen: () => {},
    onCollapse: () => {},
  });
  escapeStateRef.current = {
    confirmation: Boolean(confirmation),
    pendingTemplate: Boolean(pendingTemplate),
    fullscreen,
    panelActive,
    hasSiblingModal,
    onExitFullscreen: () => setFullscreen(false),
    onCollapse: () => { void handleCollapse(); },
  };

  React.useEffect(() => {
    if (!panelActive || hasSiblingModal || typeof document === 'undefined') return undefined;
    const onDocKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const st = escapeStateRef.current;
      if (!st.panelActive || st.hasSiblingModal || st.confirmation || st.pendingTemplate) return;
      const target = event.target as (Node & { closest?: (sel: string) => Element | null }) | null;
      if (panelRef.current && target && typeof panelRef.current.contains === 'function' && panelRef.current.contains(target)) {
        return;
      }
      if (target && typeof target.closest === 'function') {
        if (target.closest('[role="dialog"], .fmail-filter-popover, .fmail-snooze-popover, .fmail-more-menu, .fmail-folder-menu')) return;
        const rootEl = panelRef.current && typeof panelRef.current.closest === 'function'
          ? panelRef.current.closest('.fmail-root')
          : null;
        if (rootEl && target !== document.body && !rootEl.contains(target)) return;
      }
      event.preventDefault();
      if (st.fullscreen) st.onExitFullscreen();
      else st.onCollapse();
    };
    document.addEventListener('keydown', onDocKeyDown);
    return () => document.removeEventListener('keydown', onDocKeyDown);
  }, [hasSiblingModal, panelActive]);

  async function handleApplyTemplate(templateId: string) {
    setSelectedTemplateId('');
    if (templateId === '__manage_templates__') {
      onManageTemplates?.();
      return;
    }
    if (!templateId || applyingTemplate) return;
    setTemplatePreviewExpanded(false);
    setApplyingTemplate(true);
    try {
      const res = await store.apiFetch<{
        text: string;
        replaceText?: string;
        insertText?: string;
        templateId: string;
        subjectPrefix?: string;
      }>('/templates/apply', {
        method: 'POST',
        body: JSON.stringify({
          templateId,
          text,
          includeSignature,
          mode: 'preview',
          context: { sender: fromAddress },
        }),
      });
      if (!mountedRef.current) return;
      if (res.ok) {
        const allTpls = [...builtinTemplates, ...customTemplates];
        const tplName = allTpls.find((t) => t.id === templateId)?.name ?? '办公模板';
        const replaceText = typeof res.data.replaceText === 'string' ? res.data.replaceText : res.data.text;
        const insertText = typeof res.data.insertText === 'string' ? res.data.insertText : '';
        setTemplatePreviewMode(insertText && text.trim() !== '' ? 'insert' : 'replace');
        setPendingTemplate({
          templateId,
          templateName: tplName,
          replaceText,
          insertText,
          subjectPrefix: res.data.subjectPrefix ?? '',
        });
      } else {
        setStatus('加载模板预览失败，请稍后重试', 'error');
      }
    } finally {
      if (mountedRef.current) setApplyingTemplate(false);
    }
  }

  function applyPendingTemplateChoice(choice: 'insert' | 'replace') {
    if (!pendingTemplate) return;
    if (choice === 'insert' && !pendingTemplate.insertText) {
      setStatus('当前无法生成插入片段，请改为替换正文或重试', 'error');
      return;
    }
    setTemplateUndo({ text, subject });
    if (choice === 'replace') {
      setText(pendingTemplate.replaceText);
    } else {
      const snippet = pendingTemplate.insertText;
      const el = textareaRef.current;
      const start = el && typeof el.selectionStart === 'number' ? el.selectionStart : null;
      const end = el && typeof el.selectionEnd === 'number' ? el.selectionEnd : start;
      const sigIdx = text.indexOf(SIGNATURE_DELIMITER);
      const quoteIdx = text.indexOf('\n\n---------- ');
      const tailCut = [sigIdx, quoteIdx].filter((i) => i >= 0).sort((a, b) => a - b)[0] ?? -1;
      if (start !== null && end !== null && (tailCut < 0 || start <= tailCut)) {
        const before = text.slice(0, start);
        const after = text.slice(end);
        const sepBefore = before && !before.endsWith('\n') ? '\n\n' : '';
        const sepAfter = after && !after.startsWith('\n') ? '\n\n' : '';
        setText(`${before}${sepBefore}${snippet}${sepAfter}${after}`);
      } else if (tailCut >= 0) {
        const head = text.slice(0, tailCut).replace(/\s+$/u, '');
        const tail = text.slice(tailCut);
        setText(head ? `${head}\n\n${snippet}\n\n${tail.replace(/^\n+/u, '')}` : `${snippet}\n\n${tail.replace(/^\n+/u, '')}`);
      } else {
        setText(text.trim() ? `${text.replace(/\s+$/u, '')}\n\n${snippet}` : snippet);
      }
    }
    if (pendingTemplate.subjectPrefix && !subject.startsWith(pendingTemplate.subjectPrefix)) {
      setSubject(`${pendingTemplate.subjectPrefix}${subject}`);
    }
    setPendingTemplate(null);
    setStatus(choice === 'replace' ? '已替换正文并套用模板（可撤销）' : '已插入办公模板内容（可撤销）', 'success');
  }

  function handleUndoTemplate() {
    if (!templateUndo) return;
    setText(templateUndo.text);
    setSubject(templateUndo.subject);
    setTemplateUndo(null);
    setStatus('已撤销模板套用，恢复原有正文', 'success');
  }

  function handleToggleSignature(nextChecked: boolean) {
    setIncludeSignature(nextChecked);
    if (!signatureText) return;
    setText((prev) => (nextChecked ? applySignatureToText(prev, signatureText) : stripSignatureFromText(prev)));
  }

  function handleRestoreBackup() {
    if (!pendingBackup) return;
    setTo(pendingBackup.to);
    setCc(pendingBackup.cc);
    setBcc(pendingBackup.bcc);
    if (pendingBackup.cc.length > 0) setShowCc(true);
    if (pendingBackup.bcc.length > 0) setShowBcc(true);
    setSubject(pendingBackup.subject);
    setText(pendingBackup.text);
    setIncludeSignature(pendingBackup.text.includes(SIGNATURE_DELIMITER));
    setPendingBackup(null);
    setStatus('已恢复本地暂存内容', 'success');
  }

  const contextEmails = [...to, ...cc];
  const footerTone = notice ? noticeTone : (dirty ? 'dirty' : 'idle');
  const statusText = saving
    ? '正在保存…'
    : notice || (dirty ? '有未保存更改' : (lastSavedLabel ? `已保存 · ${lastSavedLabel}` : '草稿已就绪'));
  const composeTitle = COMPOSE_TITLE[initialDraft.kind] ?? '写邮件';

  const undoDelayMs = Number(store.getSnapshot?.().bootstrap?.settings?.undoDelayMs ?? 4500);
  const undoSecLabel = undoDelayMs > 0 ? `${Number((undoDelayMs / 1000).toFixed(1))} 秒` : '';

  return (
    <>
    <section
      ref={panelRef}
      className="fmail-compose-panel"
      data-fullscreen={fullscreen ? 'true' : 'false'}
      aria-label={composeTitle}
      onKeyDown={handlePanelKeyDown}
    >
      <div className="fmail-compose-head">
        <div className="fmail-compose-title-group">
          <h2 className="fmail-title fmail-title-brand"><IconCompose size={15} /><span>{composeTitle}</span></h2>
        </div>
        <div className="fmail-topbar-right">
          <select
            className="fmail-wb-select"
            aria-label="套用办公模板"
            value={selectedTemplateId}
            disabled={applyingTemplate || saving || submitting || sessionExpired}
            onFocus={ensureTemplatesLoaded}
            onPointerDown={ensureTemplatesLoaded}
            onChange={(e) => void handleApplyTemplate(e.target.value)}
          >
            <option value="">办公模板…</option>
            <optgroup label="内置模板">
              {(builtinTemplates.length > 0 ? builtinTemplates : [
                { id: 'office-standard', name: '日常正式办公' },
                { id: 'office-notice', name: '通知与提醒' },
                { id: 'office-minutes', name: '会议纪要与进展' },
                { id: 'business-formal', name: '正式商务邮件' },
              ]).map((tpl) => (
                <option key={tpl.id} value={tpl.id}>{tpl.name}</option>
              ))}
            </optgroup>
            {customTemplates.length > 0 ? (
              <optgroup label="自定义模板">
                {customTemplates.map((tpl) => (
                  <option key={tpl.id} value={tpl.id}>{tpl.name}</option>
                ))}
              </optgroup>
            ) : null}
            {onManageTemplates ? (
              <option value="__manage_templates__">管理模板…</option>
            ) : null}
          </select>
          <button
            type="button"
            className="fmail-btn fmail-btn-compact fmail-btn-toolbar fmail-compose-expand-btn"
            aria-pressed={fullscreen}
            onClick={() => setFullscreen((prev) => !prev)}
          >
            {fullscreen ? <IconMinimize size={13} /> : <IconMaximize size={13} />}
            <span>{fullscreen ? '退出全屏' : '全屏'}</span>
          </button>
          <button type="button" className="fmail-btn fmail-btn-compact fmail-btn-toolbar" disabled={saving || submitting || sessionExpired} onClick={() => void handleSaveDraft()}>
            {saving ? '保存中…' : '保存草稿'}
          </button>
          <button type="button" className="fmail-btn fmail-btn-compact fmail-btn-toolbar" disabled={saving || submitting} onClick={() => void handleCollapse()}>
            <IconX size={13} />
            <span>收起</span>
          </button>
        </div>
      </div>

      {pendingTemplate ? (
        <div className="fmail-compose-hint-bar fmail-compose-tpl-preview" role="region" aria-label="模板套用预览" data-testid="fmail-template-preview-bar">
          <div className="fmail-compose-tpl-head">
            <strong>模板预览：「{pendingTemplate.templateName}」</strong>
            <span className="fmail-batch-actions">
              {pendingTemplate.insertText ? (
                <>
                  <button
                    type="button"
                    className="fmail-inline-link"
                    aria-pressed={templatePreviewMode === 'insert'}
                    onClick={() => setTemplatePreviewMode('insert')}
                  >
                    插入片段预览
                  </button>
                  <button
                    type="button"
                    className="fmail-inline-link"
                    aria-pressed={templatePreviewMode === 'replace'}
                    onClick={() => setTemplatePreviewMode('replace')}
                  >
                    替换全文预览
                  </button>
                </>
              ) : null}
              <button type="button" className="fmail-btn fmail-btn-compact" data-variant="accent" disabled={!pendingTemplate.insertText} onClick={() => applyPendingTemplateChoice('insert')}>
                插入 / 追加
              </button>
              <button type="button" className="fmail-btn fmail-btn-compact" onClick={() => applyPendingTemplateChoice('replace')}>
                替换正文
              </button>
              <button type="button" className="fmail-btn fmail-btn-compact" data-variant="ghost" onClick={() => setPendingTemplate(null)}>
                取消
              </button>
            </span>
          </div>
          <pre className="fmail-compose-preview-pre">
            {(() => {
              const previewBody = templatePreviewMode === 'insert' && pendingTemplate.insertText
                ? pendingTemplate.insertText
                : pendingTemplate.replaceText;
              if (templatePreviewExpanded || previewBody.length <= 220) return previewBody;
              return `${previewBody.slice(0, 220)}…`;
            })()}
          </pre>
          {(() => {
            const previewBody = templatePreviewMode === 'insert' && pendingTemplate.insertText
              ? pendingTemplate.insertText
              : pendingTemplate.replaceText;
            if (previewBody.length <= 220) return null;
            return (
              <div>
                <button
                  type="button"
                  className="fmail-inline-link"
                  onClick={() => setTemplatePreviewExpanded((prev) => !prev)}
                >
                  {templatePreviewExpanded ? '收起预览' : '展开全文预览'}
                </button>
              </div>
            );
          })()}
        </div>
      ) : null}

      {templateUndo && !pendingTemplate ? (
        <div className="fmail-compose-hint-bar" role="status" data-testid="fmail-template-undo-bar">
          <span>已套用办公模板，如需还原原有正文可立即撤销。</span>
          <span className="fmail-batch-actions">
            <button type="button" className="fmail-inline-link" onClick={handleUndoTemplate}>
              撤销套用
            </button>
            <button type="button" className="fmail-inline-link" onClick={() => setTemplateUndo(null)}>
              知道了
            </button>
          </span>
        </div>
      ) : null}

      {pendingBackup ? (
        <div className="fmail-compose-hint-bar" role="status" data-testid="fmail-compose-restore-banner">
          <span>检测到未同步的本地暂存草稿，是否恢复？</span>
          <span className="fmail-batch-actions">
            <button type="button" className="fmail-inline-link" onClick={handleRestoreBackup}>
              恢复本地暂存
            </button>
            <button
              type="button"
              className="fmail-inline-link"
              onClick={() => {
                clearDraftBackup(activeBackupKey);
                setPendingBackup(null);
              }}
            >
              忽略
            </button>
          </span>
        </div>
      ) : null}

      {draftWarnings.length > 0 ? (
        <div className="fmail-warning-banner" role="status" data-testid="fmail-compose-presend-warnings">
          {draftWarnings.map((w) => (
            <div key={w.code} className="fmail-wb-item-head">
              <span>• {w.message}</span>
              {w.code === 'MISSING_ATTACHMENT' ? (
                <button
                  type="button"
                  className="fmail-inline-link"
                  onClick={() => setAttachmentHintDismissed(true)}
                >
                  知道了
                </button>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}

      <div className="fmail-compose-fields">
        {fromAddress ? (
          <div className="fmail-compose-from-row">
            <span className="fmail-compose-from">发件人：{fromAddress}</span>
          </div>
        ) : null}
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
            onBlur={() => setSubjectTouched(true)}
            onChange={(event) => {
              setSubject(event.target.value);
              if (templateUndo) setTemplateUndo(null);
              if (pendingTemplate) setPendingTemplate(null);
            }}
            placeholder="填写邮件主题"
          />
        </div>
      </div>

      <div className="fmail-compose-mode-bar">
        <div className="fmail-workspace-tabs" role="tablist" aria-label="正文编辑模式">
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'write'}
            className="fmail-workspace-tab"
            data-active={viewMode === 'write' ? 'true' : 'false'}
            onClick={() => setViewMode('write')}
          >
            编辑
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'preview'}
            className="fmail-workspace-tab"
            data-active={viewMode === 'preview' ? 'true' : 'false'}
            onClick={() => setViewMode('preview')}
          >
            预览
          </button>
        </div>
        <div className="fmail-compose-mode-right">
          <span className="fmail-compose-char-count" aria-label="正文字数">{text.length} 字</span>
          {signatureText ? (
            <label className="fmail-compose-sig-toggle">
              <input
                type="checkbox"
                checked={includeSignature}
                onChange={(e) => handleToggleSignature(e.target.checked)}
              />
              附带签名
            </label>
          ) : null}
        </div>
      </div>

      {viewMode === 'write' ? (
        <textarea
          ref={textareaRef}
          className="fmail-compose-textarea"
          aria-label="邮件正文"
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            if (templateUndo) setTemplateUndo(null);
            if (pendingTemplate) setPendingTemplate(null);
          }}
          placeholder="输入纯文本正文…"
        />
      ) : renderSafePlainPreview(text)}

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
          <span className="fmail-compose-shortcut-note">
            {undoSecLabel ? `⌘/Ctrl+Enter 保存 · 发送后 ${undoSecLabel}内可撤销` : '⌘/Ctrl+Enter 保存草稿'}
          </span>
        </div>
        <div className="fmail-topbar-right">
          <button type="button" className="fmail-btn" disabled={saving || submitting || sessionExpired} onClick={() => void handleDiscardDraft()}>
            舍弃草稿
          </button>
          <button
            type="button"
            className="fmail-btn"
            data-variant="primary"
            title={undoSecLabel ? `点击发送后 ${undoSecLabel}内可撤销；命中受保护收件人或安全规则将先确认` : '命中受保护收件人或安全规则将先确认'}
            disabled={saving || submitting || sessionExpired || overCapacity}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => void handleSend()}
          >
            <IconSend size={13} />
            <span>发送</span>
          </button>
        </div>
      </div>
    </section>

      {confirmPresence.mounted && displayConfirmation ? (
        <div
          ref={confirmBackdropRef}
          className="fmail-modal-backdrop"
          data-motion={confirmPresence.phase}
          role="dialog"
          aria-modal="true"
          aria-label="发送前确认"
          onClick={(event) => {
            if (!submitting && event.target === event.currentTarget) void handleCancelConfirmation();
          }}
        >
          <div className="fmail-modal" data-motion={confirmPresence.phase} ref={dialogRef} tabIndex={-1}>
            <div className="fmail-modal-head">
              <h3 className="fmail-title">发送前请确认</h3>
            </div>
            <div className="fmail-modal-body">
              <div className="fmail-confirm-summary">
                <span>主题：<strong>{subject || '（无主题）'}</strong></span>
                <span>收件人：共 {totalRecipients} 位（收件 {to.length}{cc.length > 0 ? ` · 抄送 ${cc.length}` : ''}{bcc.length > 0 ? ` · 密送 ${bcc.length}` : ''}）</span>
              </div>
              {displayConfirmation.challenges.map((ch, idx) => (
                <div key={`${ch.kind}-${idx}`} className="fmail-banner fmail-confirm-challenge">
                  {ch.kind === 'protected_recipients' ? (
                    <>
                      <strong>包含受保护收件人（{ch.count ?? ch.matchedAddresses?.length ?? 0} 位）</strong>
                      <span>{(ch.matchedAddresses ?? []).join('、')}</span>
                    </>
                  ) : (
                    <>
                      <strong>内容风险提醒</strong>
                      <span>命中规则：{(ch.ruleIds ?? []).map(formatDlpRuleLabel).join('、')}</span>
                      {(ch.redactedExcerpts ?? []).length > 0 ? (
                        <span>脱敏摘录：{(ch.redactedExcerpts ?? []).join('；')}</span>
                      ) : null}
                    </>
                  )}
                </div>
              ))}
            </div>
            <div className="fmail-modal-foot">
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
    </>
  );
}
