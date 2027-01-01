import * as React from 'react';
import {
  attachmentFileKind,
  calculateComposeStats,
  COMPOSE_SHORTCUTS,
  composeHtmlToPlainText,
  FALLBACK_BUILTIN_TEMPLATES,
  formatAttachmentSize,
  MAX_COMPOSE_ATTACHMENT_BYTES,
  MAX_COMPOSE_ATTACHMENTS,
  plainTextToComposeHtml,
  QUICK_SNIPPETS,
  SUBJECT_QUICK_TAGS,
} from './compose-helpers.ts';
import { ComposeRichEditor } from './ComposeRichEditor.tsx';
import { ComposeTemplateGallery } from './ComposeTemplateGallery.tsx';
import { formatDlpRuleLabel } from './dlp-labels.ts';
import {
  IconChevronDown,
  IconCompose,
  IconDrafts,
  IconFileArchive,
  IconFileDoc,
  IconFileImage,
  IconMaximize,
  IconMinimize,
  IconPaperclip,
  IconSend,
  IconX,
  IconZen,
} from './icons.tsx';
import { RecipientPicker, type RecipientPickerHandle } from './RecipientPicker.tsx';
import { evaluateDraftWarnings } from '../domain/draft-warnings.mjs';
import { buildDraftBackupKey } from './storage-hygiene.ts';
import {
  applySignatureToHtml,
  applySignatureToText,
  findSignatureMarkerInText,
  stripSignatureFromHtml,
  stripSignatureFromText,
} from '../domain/signature.mjs';
import { useAnimatedPresence } from './use-animated-presence.ts';
import { useFixedPopoverStyle } from './use-fixed-popover-style.ts';
import { useInlineConfirm } from './use-inline-confirm.ts';
import { useModalFocus } from './use-modal-focus.ts';
import type {
  DraftAttachmentMeta,
  DraftListItem,
  DraftSnapshot,
  MailAttachmentMeta,
  MailSharedStore,
  MailTemplateItem,
  SendChallenge,
  SendJobSnapshot,
} from './types.ts';

export interface ComposeProps {
  draft: DraftSnapshot;
  store: MailSharedStore;
  sessionExpired?: boolean;
  clearBackup?: boolean;
  supportsOab?: boolean;
  panelActive?: boolean;
  hasSiblingModal?: boolean;
  onManageTemplates?: () => void;
  onSwitchDraft?: (draftId: string) => void;
  onClose: () => void;
  onJobCreated: (job: SendJobSnapshot, options?: { trackReceipt?: boolean; recipients?: string[] }) => void;
}

interface ComposeFields {
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  text: string;
  html: string;
}

const AUTOSAVE_IDLE_MS = 1000;
const MAX_DRAFT_BYTES = 262_144;

interface DraftBackupPayload extends ComposeFields {
  savedAt: string;
}

function readDraftBackup(backupKey: string): DraftBackupPayload | null {
  if (!backupKey) return null;
  try {
    if (typeof sessionStorage === 'undefined') return null;
    const raw = sessionStorage.getItem(backupKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<DraftBackupPayload>;
    if (!Array.isArray(parsed.to) || !Array.isArray(parsed.cc) || !Array.isArray(parsed.bcc)) return null;
    return {
      to: parsed.to.map(String),
      cc: parsed.cc.map(String),
      bcc: parsed.bcc.map(String),
      subject: String(parsed.subject ?? ''),
      text: String(parsed.text ?? ''),
      html: String(parsed.html ?? ''),
      savedAt: String(parsed.savedAt ?? ''),
    };
  } catch {
    return null;
  }
}

function writeDraftBackup(backupKey: string, fields: ComposeFields): void {
  if (!backupKey) return;
  try {
    if (typeof sessionStorage === 'undefined') return;
    const payload: DraftBackupPayload = { ...fields, savedAt: new Date().toISOString() };
    sessionStorage.setItem(backupKey, JSON.stringify(payload));
  } catch {
    // Ignore storage quota or restricted test environments.
  }
}

function clearDraftBackup(backupKey: string): void {
  if (!backupKey) return;
  try {
    if (typeof sessionStorage === 'undefined') return;
    sessionStorage.removeItem(backupKey);
  } catch {
    // Ignore storage errors.
  }
}

const ALLOWED_PREVIEW_TAGS = new Set([
  'p', 'br', 'strong', 'b', 'em', 'i', 'u', 's', 'del',
  'h2', 'h3', 'ul', 'ol', 'li', 'blockquote', 'pre', 'code', 'hr', 'a', 'div', 'span',
]);

function isSafePreviewHref(href: string): boolean {
  const trimmed = href.trim().toLowerCase();
  return trimmed.startsWith('https://') || trimmed.startsWith('http://') || trimmed.startsWith('mailto:');
}

function renderDomNodeToReact(node: Node, key: string): React.ReactNode {
  if (node.nodeType === 3) return node.textContent ?? '';
  if (node.nodeType !== 1) return null;
  const el = node as Element;
  const tag = el.tagName.toLowerCase();
  if (tag === 'script' || tag === 'style' || tag === 'iframe' || tag === 'object' || tag === 'embed') return null;
  const children: React.ReactNode[] = [];
  el.childNodes.forEach((child, idx) => {
    const rendered = renderDomNodeToReact(child, `${key}-${idx}`);
    if (rendered !== null && rendered !== '') children.push(rendered);
  });
  if (!ALLOWED_PREVIEW_TAGS.has(tag)) {
    return children.length > 0 ? React.createElement(React.Fragment, { key }, ...children) : null;
  }
  if (tag === 'br' || tag === 'hr') return React.createElement(tag, { key });
  if (tag === 'a') {
    const href = el.getAttribute('href') ?? '';
    if (isSafePreviewHref(href)) {
      return React.createElement('a', {
        key,
        href,
        target: '_blank',
        rel: 'noopener noreferrer',
        className: 'fmail-inline-link',
      }, ...children);
    }
    return React.createElement('span', { key }, ...children);
  }
  if (tag === 'div') {
    const block = el.getAttribute('data-mail-block');
    if (block === 'signature') return null;
    if (block === 'callout') {
      return React.createElement('div', { key, className: 'fmail-compose-preview-callout' }, ...children);
    }
    return React.createElement('div', { key }, ...children);
  }
  if (tag === 'blockquote') {
    return React.createElement('blockquote', { key, className: 'fmail-compose-preview-quote' }, ...children);
  }
  return React.createElement(tag, { key }, ...children);
}

function renderSafeRichPreview(rawText: string, rawHtml: string, editorFormat: 'rich' | 'plain' = 'rich'): React.ReactNode {
  const normalized = (rawText || composeHtmlToPlainText(rawHtml)).replace(/\r\n/gu, '\n');
  const quoteIdx = normalized.indexOf('\n\n---------- ');
  const mainPart = quoteIdx >= 0 ? normalized.slice(0, quoteIdx) : normalized;
  const quotePart = quoteIdx >= 0 ? normalized.slice(quoteIdx + 2) : '';
  const sigMarker = findSignatureMarkerInText(mainPart);
  const bodyPart = sigMarker ? mainPart.slice(0, sigMarker.index) : mainPart;
  const sigPart = sigMarker ? mainPart.slice(sigMarker.contentStart) : '';
  const paragraphs = bodyPart.split(/\n{2,}/u).filter((p) => p.length > 0);
  const hasRichMarkup = editorFormat === 'rich' && /<(?:h2|h3|strong|b|em|i|u|s|del|ul|ol|li|blockquote|pre|code|a|hr|div\s+data-mail-block)/iu.test(rawHtml);

  let richNodes: React.ReactNode[] | null = null;
  if (hasRichMarkup && typeof DOMParser === 'function') {
    try {
      const parser = new DOMParser();
      const doc = parser.parseFromString(rawHtml, 'text/html');
      const nodes: React.ReactNode[] = [];
      doc.body.childNodes.forEach((child, idx) => {
        const rendered = renderDomNodeToReact(child, `rp-${idx}`);
        if (rendered !== null && rendered !== '') nodes.push(rendered);
      });
      if (nodes.length > 0) richNodes = nodes;
    } catch {
      richNodes = null;
    }
  }

  return (
    <div className="fmail-compose-preview" data-testid="fmail-compose-preview">
      {hasRichMarkup ? (
        <span className="fmail-compose-preview-badge">已包含富文本格式（发送前自动安全过滤）</span>
      ) : null}
      {richNodes ? (
        <div className="fmail-compose-preview-rich">{richNodes}</div>
      ) : paragraphs.length > 0 ? (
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
    html: draft.html ?? '',
  };
}

function sameFields(left: ComposeFields, right: ComposeFields): boolean {
  const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((value, index) => value === b[index]);
  return left.subject === right.subject
    && left.text === right.text
    && left.html === right.html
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

function AttachmentGlyph({ fileName }: { fileName: string }) {
  const kind = attachmentFileKind(fileName);
  if (kind === 'image') return <IconFileImage size={13} />;
  if (kind === 'archive') return <IconFileArchive size={13} />;
  return <IconFileDoc size={13} />;
}

export function Compose({
  draft: initialDraft,
  store,
  sessionExpired = false,
  clearBackup = false,
  supportsOab,
  panelActive = true,
  hasSiblingModal = false,
  onManageTemplates,
  onSwitchDraft,
  onClose,
  onJobCreated,
}: ComposeProps) {
  const [draftId, setDraftId] = React.useState(initialDraft.draftId);
  const [revision, setRevision] = React.useState(initialDraft.revision);
  const [latestDigest, setLatestDigest] = React.useState(initialDraft.draftDigest);
  const [to, setTo] = React.useState<string[]>(initialDraft.to);
  const [cc, setCc] = React.useState<string[]>(initialDraft.cc);
  const [bcc, setBcc] = React.useState<string[]>(initialDraft.bcc);
  const [showCc, setShowCc] = React.useState(initialDraft.cc.length > 0);
  const [showBcc, setShowBcc] = React.useState(initialDraft.bcc.length > 0);
  const [fullscreen, setFullscreen] = React.useState(false);
  const [zenMode, setZenMode] = React.useState(false);
  const [subject, setSubject] = React.useState(initialDraft.subject);
  const [subjectTouched, setSubjectTouched] = React.useState(false);
  const [sendAttempted, setSendAttempted] = React.useState(false);
  const [text, setText] = React.useState(initialDraft.text);
  const [html, setHtml] = React.useState(() => initialDraft.html ?? (initialDraft.text ? plainTextToComposeHtml(initialDraft.text) : ''));
  const [attachments, setAttachments] = React.useState<DraftAttachmentMeta[]>(() => initialDraft.attachments ?? []);
  const [uploadingAttachment, setUploadingAttachment] = React.useState(false);
  const [draggingFiles, setDraggingFiles] = React.useState(false);
  const [savedFields, setSavedFields] = React.useState<ComposeFields>(() => ({
    ...fieldsOf(initialDraft),
    html: initialDraft.html ?? (initialDraft.text ? plainTextToComposeHtml(initialDraft.text) : ''),
  }));
  const [lastSavedLabel, setLastSavedLabel] = React.useState('');
  const [saving, setSaving] = React.useState(false);
  const [submitting, setSubmitting] = React.useState(false);
  const [autoSavePaused, setAutoSavePaused] = React.useState(false);
  const [attachmentHintDismissed, setAttachmentHintDismissed] = React.useState(false);
  const [notice, setNotice] = React.useState('');
  const [noticeTone, setNoticeTone] = React.useState<'idle' | 'success' | 'error'>('idle');
  const [confirmation, setConfirmation] = React.useState<{ confirmationId: string; challenges: SendChallenge[]; digest: string } | null>(null);
  const [confirmError, setConfirmError] = React.useState('');
  const [protectedRecipients, setProtectedRecipients] = React.useState<string[]>([]);
  const [galleryOpen, setGalleryOpen] = React.useState(false);
  const [galleryInitialId, setGalleryInitialId] = React.useState('');
  const [snippetsOpen, setSnippetsOpen] = React.useState(false);
  const [shortcutsOpen, setShortcutsOpen] = React.useState(false);
  const [draftSwitcherOpen, setDraftSwitcherOpen] = React.useState(false);
  const [switcherDrafts, setSwitcherDrafts] = React.useState<DraftListItem[]>([]);
  const [switcherLoading, setSwitcherLoading] = React.useState(false);
  const [templateUndo, setTemplateUndo] = React.useState<{ text: string; html: string; subject: string } | null>(null);
  const [viewMode, setViewMode] = React.useState<'write' | 'plain' | 'preview'>('write');
  const [editorFormat, setEditorFormat] = React.useState<'rich' | 'plain'>('rich');
  const [sourceTodos, setSourceTodos] = React.useState<Array<{ id: string; title: string }>>([]);
  const [includeSignature, setIncludeSignature] = React.useState(
    () => Boolean(findSignatureMarkerInText(initialDraft.text)) || Boolean(initialDraft.html?.includes('data-mail-block="signature"')),
  );
  const [trackReceipt, setTrackReceipt] = React.useState(false);
  const [builtinTemplates, setBuiltinTemplates] = React.useState<MailTemplateItem[]>([]);
  const [customTemplates, setCustomTemplates] = React.useState<MailTemplateItem[]>([]);
  const templatesLoadedRef = React.useRef(false);
  const discardConfirm = useInlineConfirm<'discard'>(6000);

  const backupAccountId = store.getSnapshot?.()?.bootstrap?.account?.accountId ?? '';
  const unsavedBackupKey = React.useMemo(
    () => buildDraftBackupKey(backupAccountId, 'unsaved'),
    [backupAccountId],
  );
  const draftBackupKey = draftId ? buildDraftBackupKey(backupAccountId, draftId) : '';
  const activeBackupKey = draftBackupKey || (initialDraft.kind === 'new' ? unsavedBackupKey : '');
  const [pendingBackup, setPendingBackup] = React.useState<DraftBackupPayload | null>(() => {
    const initKey = initialDraft.draftId
      ? buildDraftBackupKey(backupAccountId, initialDraft.draftId)
      : (initialDraft.kind === 'new' ? unsavedBackupKey : '');
    if (!initKey) return null;
    const existing = readDraftBackup(initKey);
    if (!existing) return null;
    const baseline = fieldsOf(initialDraft);
    const matchesText = existing.text === baseline.text && existing.subject === baseline.subject;
    const sameRcpt = existing.to.join(',') === baseline.to.join(',') && existing.cc.join(',') === baseline.cc.join(',') && existing.bcc.join(',') === baseline.bcc.join(',');
    return matchesText && sameRcpt ? null : existing;
  });

  const toPickerRef = React.useRef<RecipientPickerHandle | null>(null);
  const ccPickerRef = React.useRef<RecipientPickerHandle | null>(null);
  const bccPickerRef = React.useRef<RecipientPickerHandle | null>(null);
  const panelRef = React.useRef<HTMLElement | null>(null);
  const richEditorRef = React.useRef<HTMLDivElement | null>(null);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const snippetsBtnRef = React.useRef<HTMLButtonElement | null>(null);
  const snippetsMenuRef = React.useRef<HTMLDivElement | null>(null);
  const shortcutsBtnRef = React.useRef<HTMLButtonElement | null>(null);
  const shortcutsMenuRef = React.useRef<HTMLDivElement | null>(null);
  const draftSwitchBtnRef = React.useRef<HTMLButtonElement | null>(null);
  const draftSwitchMenuRef = React.useRef<HTMLDivElement | null>(null);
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
  const initialHtmlRef = React.useRef(initialDraft.html ?? (initialDraft.text ? plainTextToComposeHtml(initialDraft.text) : ''));
  const dragDepthRef = React.useRef(0);

  const { style: snippetsStyle, placement: snippetsPlacement } = useFixedPopoverStyle(snippetsOpen, snippetsBtnRef, {
    align: 'right',
    minWidth: 288,
    maxWidth: 340,
    maxHeight: 340,
    zIndex: 140,
    gap: 6,
    popoverRef: snippetsMenuRef,
  });
  const { style: shortcutsStyle, placement: shortcutsPlacement } = useFixedPopoverStyle(shortcutsOpen, shortcutsBtnRef, {
    align: 'right',
    minWidth: 260,
    maxWidth: 320,
    maxHeight: 280,
    zIndex: 140,
    gap: 6,
    popoverRef: shortcutsMenuRef,
  });
  const { style: draftSwitchStyle, placement: draftSwitchPlacement } = useFixedPopoverStyle(draftSwitcherOpen, draftSwitchBtnRef, {
    align: 'left',
    minWidth: 260,
    maxWidth: 340,
    maxHeight: 320,
    zIndex: 140,
    gap: 6,
    popoverRef: draftSwitchMenuRef,
  });

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  React.useEffect(() => {
    if (initialDraft.to.length === 0) toPickerRef.current?.focus();
    else richEditorRef.current?.focus?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const canCheckProtected = store.getSnapshot?.()?.bootstrap?.auth?.state === 'connected';
  React.useEffect(() => {
    if (sessionExpired || !canCheckProtected) return undefined;
    let active = true;
    void store.apiFetch<{ recipients?: string[] }>('/protected-recipients')
      .then((res) => {
        if (!active || !res.ok || !Array.isArray(res.data?.recipients)) return;
        setProtectedRecipients(res.data.recipients.map((addr) => String(addr ?? '').trim().toLowerCase()).filter(Boolean));
      })
      .catch(() => {});
    return () => { active = false; };
  }, [canCheckProtected, sessionExpired, store]);

  React.useEffect(() => {
    if (!snippetsOpen && !shortcutsOpen && !draftSwitcherOpen) return undefined;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (snippetsOpen && !snippetsMenuRef.current?.contains(target) && !snippetsBtnRef.current?.contains(target)) {
        setSnippetsOpen(false);
      }
      if (shortcutsOpen && !shortcutsMenuRef.current?.contains(target) && !shortcutsBtnRef.current?.contains(target)) {
        setShortcutsOpen(false);
      }
      if (draftSwitcherOpen && !draftSwitchMenuRef.current?.contains(target) && !draftSwitchBtnRef.current?.contains(target)) {
        setDraftSwitcherOpen(false);
      }
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [draftSwitcherOpen, shortcutsOpen, snippetsOpen]);

  const fields: ComposeFields = { to, cc, bcc, subject, text, html };
  const dirty = !sameFields(fields, savedFields);
  const bodyBytes = estimateUtf8Bytes(subject) + estimateUtf8Bytes(text);
  const overCapacity = bodyBytes > MAX_DRAFT_BYTES;
  const nearCapacity = bodyBytes > MAX_DRAFT_BYTES * 0.8;
  const fromAddress = initialDraft.from || store.getSnapshot?.().bootstrap?.auth?.email || '';
  const signatureText = (store.getSnapshot?.().bootstrap?.settings?.signatureText ?? '').trim();
  const totalRecipients = to.length + cc.length + bcc.length;
  const totalAttachmentBytes = attachments.reduce((sum, a) => sum + (a.byteSize || 0), 0);
  const activeDraftCount = Number(store.getSnapshot?.().bootstrap?.activeDraftCount ?? 0);
  const composeStats = React.useMemo(() => calculateComposeStats(text), [text]);
  const sourceAttachments: MailAttachmentMeta[] = initialDraft.sourceAttachments ?? [];

  React.useEffect(() => {
    const srcId = initialDraft.sourceMessageId;
    if (!srcId || sessionExpired) {
      setSourceTodos([]);
      return undefined;
    }
    let active = true;
    void store.apiFetch<{ items?: Array<{ id?: string; title?: string; status?: string }> }>(
      `/todos?messageId=${encodeURIComponent(srcId)}&status=open&limit=6`,
    ).then((res) => {
      if (!active || !res.ok || !Array.isArray(res.data?.items)) return;
      setSourceTodos(
        res.data.items
          .filter((item) => item && typeof item.id === 'string' && typeof item.title === 'string' && item.status !== 'done' && item.status !== 'dismissed')
          .map((item) => ({ id: String(item.id), title: String(item.title) })),
      );
    }).catch(() => {});
    return () => { active = false; };
  }, [initialDraft.sourceMessageId, sessionExpired, store]);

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

  const openTemplateGallery = (initialId?: string) => {
    ensureTemplatesLoaded();
    setSnippetsOpen(false);
    setShortcutsOpen(false);
    setDraftSwitcherOpen(false);
    setGalleryInitialId(typeof initialId === 'string' ? initialId : '');
    setGalleryOpen(true);
  };

  const loadDraftSwitcher = React.useCallback(async () => {
    setSwitcherLoading(true);
    try {
      const res = await store.apiFetch<{ items: DraftListItem[] }>('/drafts?state=active&limit=20');
      if (mountedRef.current && res.ok) {
        setSwitcherDrafts(res.data.items ?? []);
      }
    } finally {
      if (mountedRef.current) setSwitcherLoading(false);
    }
  }, [store]);

  const isBlankUnsaved = React.useCallback((f: ComposeFields) => (
    f.to.length === 0
    && f.cc.length === 0
    && f.bcc.length === 0
    && f.subject.trim() === ''
    && (f.text.trim() === '' || f.text === initialBodyRef.current)
    && (f.html.trim() === '' || f.html === initialHtmlRef.current)
    && attachments.length === 0
  ), [attachments.length]);

  React.useEffect(() => {
    if (clearBackup) {
      clearDraftBackup(draftBackupKey);
      clearDraftBackup(unsavedBackupKey);
      setPendingBackup(null);
      return;
    }
    if (dirty && !pendingBackup && activeBackupKey) {
      const current: ComposeFields = { to, cc, bcc, subject, text, html };
      if (!draftId && isBlankUnsaved(current)) return;
      writeDraftBackup(activeBackupKey, current);
    }
  }, [activeBackupKey, bcc, cc, clearBackup, dirty, draftId, html, isBlankUnsaved, pendingBackup, subject, text, to, unsavedBackupKey]);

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
            ...(fieldsToSave.html ? { html: fieldsToSave.html } : {}),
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
              html: fieldsToSave.html || '',
            },
          }),
        });
      }
      if (!mountedRef.current) return { ok: false as const, code: 'UNMOUNTED' };
      if (res.ok) {
        if (!draftId && effectiveDraftId) setDraftId(effectiveDraftId);
        setRevision(res.data.revision);
        setLatestDigest(res.data.draftDigest);
        setSavedFields({
          to: [...fieldsToSave.to],
          cc: [...fieldsToSave.cc],
          bcc: [...fieldsToSave.bcc],
          subject: fieldsToSave.subject,
          text: fieldsToSave.text,
          html: fieldsToSave.html,
        });
        setLastSavedLabel(formatSavedTime(Date.now()));
        setAutoSavePaused(false);
        clearDraftBackup(unsavedBackupKey);
        if (effectiveDraftId) clearDraftBackup(buildDraftBackupKey(backupAccountId, effectiveDraftId));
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

  React.useEffect(() => {
    if (autoSavePaused) setAutoSavePaused(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [to, cc, bcc, subject, text, html]);

  React.useEffect(() => {
    if (!dirty || saving || submitting || uploadingAttachment || sessionExpired || confirmation || galleryOpen || autoSavePaused) return undefined;
    const snapshot: ComposeFields = { to: [...to], cc: [...cc], bcc: [...bcc], subject, text, html };
    if (!draftId && isBlankUnsaved(snapshot)) return undefined;
    const timer = window.setTimeout(() => {
      void saveDraft(snapshot, true);
    }, AUTOSAVE_IDLE_MS);
    return () => window.clearTimeout(timer);
  }, [autoSavePaused, bcc, cc, confirmation, dirty, draftId, galleryOpen, html, isBlankUnsaved, saveDraft, saving, sessionExpired, subject, submitting, text, to, uploadingAttachment]);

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
        html,
      },
      invalid,
    };
  }

  async function ensurePersistedDraft(): Promise<{ draftId: string; revision: number; digest: string } | null> {
    const collected = collectFieldsFromPickers();
    if (collected.invalid.length > 0) {
      setStatus(invalidRecipientMessage(collected.invalid), 'error');
      return null;
    }
    if (draftId && !dirty) {
      return { draftId, revision, digest: latestDigest };
    }
    const saved = await saveDraft(collected.fieldsToUse, true);
    if (!saved.ok || !saved.draftId) return null;
    return { draftId: saved.draftId, revision: saved.revision, digest: saved.digest };
  }

  async function handleUploadFiles(fileList: FileList | File[]) {
    if (uploadingAttachment || sessionExpired) return;
    if (typeof store.apiUpload !== 'function') {
      setStatus('当前环境暂不支持上传附件', 'error');
      return;
    }
    const files = Array.from(fileList);
    if (files.length === 0) return;
    const validFiles = files.filter((f) => f.size > 0);
    const skippedEmptyCount = files.length - validFiles.length;
    if (validFiles.length === 0) {
      setStatus(`跳过空文件：${files[0]?.name ?? ''}`, 'error');
      return;
    }
    if (attachments.length + validFiles.length > MAX_COMPOSE_ATTACHMENTS) {
      setStatus(`单封邮件最多添加 ${MAX_COMPOSE_ATTACHMENTS} 个附件`, 'error');
      return;
    }
    const extraBytes = validFiles.reduce((s, f) => s + (f.size || 0), 0);
    if (totalAttachmentBytes + extraBytes > MAX_COMPOSE_ATTACHMENT_BYTES) {
      setStatus('附件总大小超过 26 MB 上限，请精简后再添加', 'error');
      return;
    }
    const persisted = await ensurePersistedDraft();
    if (!persisted) return;

    setUploadingAttachment(true);
    let currentRev = persisted.revision;
    try {
      for (const file of validFiles) {
        const res = await store.apiUpload<{
          attachment: DraftAttachmentMeta;
          revision: number;
          draftDigest: string;
          attachments: DraftAttachmentMeta[];
        }>(`/drafts/${encodeURIComponent(persisted.draftId)}/attachments?expectedRevision=${currentRev}`, {
          name: file.name,
          type: file.type || 'application/octet-stream',
          data: file,
        });
        if (!mountedRef.current) return;
        if (!res.ok) {
          setStatus(`上传「${file.name}」失败，请检查文件大小与格式`, 'error');
          break;
        }
        currentRev = res.data.revision;
        setRevision(res.data.revision);
        setLatestDigest(res.data.draftDigest);
        setAttachments(res.data.attachments ?? []);
        setStatus(
          skippedEmptyCount > 0
            ? `已添加附件「${file.name}」（已跳过 ${skippedEmptyCount} 个空文件）`
            : `已添加附件「${file.name}」`,
          'success',
        );
      }
    } finally {
      if (mountedRef.current) setUploadingAttachment(false);
    }
  }

  async function handleAttachSourceAttachment(att: MailAttachmentMeta) {
    if (uploadingAttachment || sessionExpired || !initialDraft.sourceMessageId) return;
    if (attachments.some((item) => item.sourceAttachmentId === att.id)) return;
    const persisted = await ensurePersistedDraft();
    if (!persisted) return;
    setUploadingAttachment(true);
    try {
      const res = await store.apiFetch<{
        attachment: DraftAttachmentMeta;
        revision: number;
        draftDigest: string;
        attachments: DraftAttachmentMeta[];
      }>(`/drafts/${encodeURIComponent(persisted.draftId)}/attachments/from-message`, {
        method: 'POST',
        body: JSON.stringify({
          expectedRevision: persisted.revision,
          sourceMessageId: initialDraft.sourceMessageId,
          sourceAttachmentId: att.id,
        }),
      });
      if (!mountedRef.current) return;
      if (!res.ok) {
        setStatus(`携带原附件「${att.fileName}」失败，请稍后重试`, 'error');
        return;
      }
      setRevision(res.data.revision);
      setLatestDigest(res.data.draftDigest);
      setAttachments(res.data.attachments ?? []);
      setStatus(`已携带原附件「${att.fileName}」`, 'success');
    } finally {
      if (mountedRef.current) setUploadingAttachment(false);
    }
  }

  async function handleRemoveAttachment(attachmentId: string) {
    if (uploadingAttachment || sessionExpired || !draftId) return;
    setUploadingAttachment(true);
    try {
      const res = await store.apiFetch<{
        revision: number;
        draftDigest: string;
        attachments: DraftAttachmentMeta[];
      }>(`/drafts/${encodeURIComponent(draftId)}/attachments/${encodeURIComponent(attachmentId)}?expectedRevision=${revision}`, {
        method: 'DELETE',
      });
      if (!mountedRef.current) return;
      if (!res.ok) {
        setStatus('移除附件失败，请稍后重试', 'error');
        return;
      }
      setRevision(res.data.revision);
      setLatestDigest(res.data.draftDigest);
      setAttachments(res.data.attachments ?? []);
      setStatus(confirmation ? '已移除附件（原发送确认已自动失效）' : '已移除附件', 'success');
    } finally {
      if (mountedRef.current) setUploadingAttachment(false);
    }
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
    if (sessionExpired) {
      if (dirty && activeBackupKey) {
        const current: ComposeFields = { to, cc, bcc, subject, text, html };
        if (draftId || !isBlankUnsaved(current)) writeDraftBackup(activeBackupKey, current);
      }
      store.announce?.('当前会话已过期，已暂存本地并收起写信窗口；重新验证后可继续编辑');
      onClose();
      return;
    }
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
    if (submitting || saving || uploadingAttachment || sessionExpired) return;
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
        if (res.code === 'DLP_BLOCKED') {
          const ruleIds = Array.isArray(res.details?.ruleIds) ? res.details.ruleIds.map(String) : [];
          const mapped = ruleIds.map(formatDlpRuleLabel).filter(Boolean);
          setStatus(
            mapped.length > 0
              ? `内容或附件命中安全阻断规则（${mapped.join('、')}），无法发送。`
              : '内容或附件命中阻断规则，无法发送。',
            'error',
          );
        } else if (res.code === 'SAFETY_UNAVAILABLE') setStatus('安全检查暂不可用，已阻断发送。', 'error');
        else setStatus('当前无法发起发送，请检查内容后重试。', 'error');
        return;
      }
      if (res.data.kind === 'confirmation') {
        setConfirmError('');
        setConfirmation({
          confirmationId: res.data.confirmationId,
          challenges: res.data.challenges,
          digest: saved.digest,
        });
      } else {
        clearDraftBackup(buildDraftBackupKey(backupAccountId, targetDraftId));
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
        }, {
          trackReceipt,
          recipients: fieldsToSend.to.length > 0 ? [...fieldsToSend.to] : [...fieldsToSend.cc, ...fieldsToSend.bcc],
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
        clearDraftBackup(draftBackupKey);
        clearDraftBackup(unsavedBackupKey);
        setConfirmError('');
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
        }, {
          trackReceipt,
          recipients: to.length > 0 ? [...to] : [...cc, ...bcc],
        });
        onClose();
      } else {
        const msg = res.code === 'CONFIRMATION_STALE' || res.status === 409
          ? '发送确认已失效，请取消后重新发起发送。'
          : '确认发送失败，请稍后重试或取消后重新发起。';
        setConfirmError(msg);
        setStatus(msg, 'error');
      }
    } finally {
      if (mountedRef.current) setSubmitting(false);
    }
  }

  async function handleCancelConfirmation() {
    if (!confirmation || submitting) return;
    if (sessionExpired) {
      setConfirmError('');
      setConfirmation(null);
      return;
    }
    setSubmitting(true);
    try {
      const res = await store.apiFetch(`/confirmations/${encodeURIComponent(confirmation.confirmationId)}/cancel`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      if (!res.ok) {
        if (res.status === 401 || res.status === 409 || res.code === 'SESSION_EXPIRED' || res.code === 'MAIL_NOT_BOUND') {
          setConfirmError('');
          setConfirmation(null);
          return;
        }
        setConfirmError('取消确认失败，请稍后重试。');
        setStatus('取消确认失败，请稍后重试。', 'error');
        return;
      }
      setConfirmError('');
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
      clearDraftBackup(draftBackupKey);
      clearDraftBackup(unsavedBackupKey);
      discardConfirm.disarm();
      onClose();
    } finally {
      if (mountedRef.current) setSubmitting(false);
    }
  }

  function handlePanelKeyDown(event: React.KeyboardEvent<HTMLElement>) {
    if (confirmation) return;
    if (galleryOpen) {
      if (event.key === 'Escape' && !event.defaultPrevented && !((event.nativeEvent as KeyboardEvent | undefined)?.isComposing || event.keyCode === 229)) {
        event.preventDefault();
        setGalleryOpen(false);
      }
      return;
    }
    if ((event.nativeEvent as KeyboardEvent | undefined)?.isComposing || event.keyCode === 229) return;
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      void handleSaveDraft();
    } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      void handleSaveDraft();
    } else if (event.key === 'Escape' && !event.defaultPrevented) {
      event.preventDefault();
      if (snippetsOpen) setSnippetsOpen(false);
      else if (shortcutsOpen) setShortcutsOpen(false);
      else if (draftSwitcherOpen) setDraftSwitcherOpen(false);
      else if (zenMode) setZenMode(false);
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
  const protectedMatches = protectedRecipients.length > 0
    ? [...new Set([...to, ...cc, ...bcc].map((addr) => addr.trim().toLowerCase()).filter((addr) => protectedRecipients.includes(addr)))]
    : [];
  const draftWarnings = [
    ...evaluateDraftWarnings({
      to,
      cc,
      bcc,
      subject,
      text,
      kind: initialDraft.kind,
      hasAttachments: attachments.length > 0,
      internalDomains,
    }).filter((w) => {
      if (attachmentHintDismissed && w.code === 'MISSING_ATTACHMENT') return false;
      if (w.code === 'EMPTY_SUBJECT' && !subjectTouched && !sendAttempted) return false;
      return true;
    }),
    ...(protectedMatches.length > 0
      ? [{
        code: 'PROTECTED_RECIPIENT',
        message: `包含受保护收件人（${protectedMatches.length} 位：${protectedMatches.slice(0, 3).join('、')}${protectedMatches.length > 3 ? ' 等' : ''}），点击发送后需二次确认`,
      }]
      : []),
  ];

  const escapeStateRef = React.useRef({
    blocked: false,
    zenMode: false,
    fullscreen: false,
    panelActive: true,
    onExitZen: () => {},
    onExitFullscreen: () => {},
    onCollapse: () => {},
  });
  escapeStateRef.current = {
    blocked: Boolean(confirmation) || galleryOpen || hasSiblingModal || snippetsOpen || shortcutsOpen || draftSwitcherOpen,
    zenMode,
    fullscreen,
    panelActive,
    onExitZen: () => setZenMode(false),
    onExitFullscreen: () => setFullscreen(false),
    onCollapse: () => { void handleCollapse(); },
  };

  React.useEffect(() => {
    if (!panelActive || hasSiblingModal || typeof document === 'undefined') return undefined;
    const onDocKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const st = escapeStateRef.current;
      if (!st.panelActive || st.blocked) return;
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
      if (st.zenMode) st.onExitZen();
      else if (st.fullscreen) st.onExitFullscreen();
      else st.onCollapse();
    };
    document.addEventListener('keydown', onDocKeyDown);
    return () => document.removeEventListener('keydown', onDocKeyDown);
  }, [hasSiblingModal, panelActive]);

  function handleApplyGalleryTemplate(choice: {
    templateId: string;
    templateName: string;
    mode: 'insert' | 'replace';
    replaceText: string;
    insertText: string;
    subjectPrefix: string;
  }) {
    setTemplateUndo({ text, html, subject });
    if (choice.mode === 'replace') {
      setText(choice.replaceText);
      setHtml(plainTextToComposeHtml(choice.replaceText));
    } else {
      const nextText = text.trim() ? `${text.replace(/\s+$/u, '')}\n\n${choice.insertText}` : choice.insertText;
      setText(nextText);
      setHtml(plainTextToComposeHtml(nextText));
    }
    if (choice.subjectPrefix && !subject.startsWith(choice.subjectPrefix)) {
      setSubject(`${choice.subjectPrefix}${subject}`);
    }
    setStatus(choice.mode === 'replace' ? `已套用模板「${choice.templateName}」（可撤销）` : `已插入模板片段「${choice.templateName}」（可撤销）`, 'success');
  }

  function handleInsertSnippet(snippetText: string) {
    setSnippetsOpen(false);
    if (editorFormat === 'plain') {
      const nextText = text.trim() ? `${text.replace(/\s+$/u, '')}\n${snippetText}` : snippetText;
      setText(nextText);
      setHtml('');
      setStatus('已插入常用语', 'success');
      return;
    }
    const nextText = text.trim() ? `${text.replace(/\s+$/u, '')}\n${snippetText}` : snippetText;
    setText(nextText);
    setHtml((prev) => (prev ? `${prev}<p>${snippetText.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</p>` : plainTextToComposeHtml(nextText)));
    setStatus('已插入常用语', 'success');
  }

  function handleToggleSubjectTag(tag: string) {
    if (subject.startsWith(tag)) {
      setSubject(subject.slice(tag.length).trimStart());
    } else {
      const stripped = SUBJECT_QUICK_TAGS.reduce((acc, t) => (acc.startsWith(t) ? acc.slice(t.length).trimStart() : acc), subject);
      setSubject(`${tag} ${stripped}`.trimEnd());
    }
    setSubjectTouched(true);
  }

  function handleUndoTemplate() {
    if (!templateUndo) return;
    setText(templateUndo.text);
    setHtml(templateUndo.html);
    setSubject(templateUndo.subject);
    setTemplateUndo(null);
    setStatus('已撤销模板套用，恢复原有正文', 'success');
  }

  function handleToggleSignature(nextChecked: boolean) {
    setIncludeSignature(nextChecked);
    if (!signatureText) return;
    setText((prev) => (nextChecked ? applySignatureToText(prev, signatureText) : stripSignatureFromText(prev)));
    if (editorFormat === 'plain') {
      setHtml('');
      return;
    }
    setHtml((prev) => {
      const base = prev || plainTextToComposeHtml(text);
      return nextChecked ? applySignatureToHtml(base, signatureText) : stripSignatureFromHtml(base);
    });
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
    setHtml(pendingBackup.html || plainTextToComposeHtml(pendingBackup.text));
    setIncludeSignature(Boolean(findSignatureMarkerInText(pendingBackup.text)) || pendingBackup.html.includes('data-mail-block="signature"'));
    setPendingBackup(null);
    setStatus('已恢复本地暂存内容', 'success');
  }

  function onDragEnter(e: React.DragEvent<HTMLElement>) {
    if (sessionExpired || uploadingAttachment) return;
    if (!Array.from(e.dataTransfer?.types ?? []).includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setDraggingFiles(true);
  }

  function onDragOver(e: React.DragEvent<HTMLElement>) {
    if (sessionExpired || uploadingAttachment) return;
    if (!Array.from(e.dataTransfer?.types ?? []).includes('Files')) return;
    e.preventDefault();
  }

  function onDragLeave(e: React.DragEvent<HTMLElement>) {
    if (sessionExpired || uploadingAttachment) return;
    if (!Array.from(e.dataTransfer?.types ?? []).includes('Files')) return;
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDraggingFiles(false);
  }

  function onDrop(e: React.DragEvent<HTMLElement>) {
    if (sessionExpired || uploadingAttachment) return;
    if (!e.dataTransfer?.files || e.dataTransfer.files.length === 0) return;
    e.preventDefault();
    dragDepthRef.current = 0;
    setDraggingFiles(false);
    void handleUploadFiles(e.dataTransfer.files);
  }

  async function handleDownloadDraftAttachment(att: DraftAttachmentMeta) {
    if (!draftId || sessionExpired) return;
    const url = `/mail/v1/drafts/${encodeURIComponent(draftId)}/attachments/${encodeURIComponent(att.attachmentId)}/download`;
    try {
      const res = await fetch(url, { credentials: 'same-origin' });
      if (!res.ok) {
        setStatus(`下载草稿附件「${att.fileName}」失败，请稍后重试`, 'error');
        return;
      }
      const blob = await res.blob();
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = att.fileName || 'attachment';
      link.style.display = 'none';
      document.body?.appendChild?.(link);
      link.click();
      link.remove?.();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch {
      setStatus(`下载草稿附件「${att.fileName}」失败，请检查网络连接`, 'error');
    }
  }

  const contextEmails = [...to, ...cc];
  const footerTone = notice ? noticeTone : (dirty ? 'dirty' : 'idle');
  const statusText = saving
    ? '正在保存…'
    : uploadingAttachment
      ? '正在处理附件…'
      : notice || (dirty ? '有未保存更改' : (lastSavedLabel ? `已保存 · ${lastSavedLabel}` : '草稿已就绪'));
  const composeTitle = COMPOSE_TITLE[initialDraft.kind] ?? '写邮件';
  const isReplyOrForward = initialDraft.kind !== 'new';
  const undoDelayMs = Number(store.getSnapshot?.().bootstrap?.settings?.undoDelayMs ?? 4500);
  const undoSecLabel = undoDelayMs > 0 ? `${Number((undoDelayMs / 1000).toFixed(1))} 秒` : '';

  return (
    <>
      <section
        ref={panelRef}
        className="fmail-compose-panel"
        data-fullscreen={fullscreen || zenMode ? 'true' : 'false'}
        data-zen={zenMode ? 'true' : 'false'}
        aria-label={composeTitle}
        onKeyDown={handlePanelKeyDown}
        onDragEnter={onDragEnter}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
      >
        {draggingFiles ? (
          <div className="fmail-compose-dropzone" aria-hidden="true">
            <IconPaperclip size={22} />
            <strong>松开即可添加附件</strong>
            <span>单封邮件最多 {MAX_COMPOSE_ATTACHMENTS} 个附件，总计不超过 26 MB</span>
          </div>
        ) : null}

        <input
          ref={fileInputRef}
          type="file"
          multiple
          disabled={sessionExpired}
          className="fmail-sr-only"
          aria-label="选择本地附件"
          onChange={(e) => {
            if (e.target.files) void handleUploadFiles(e.target.files);
            e.target.value = '';
          }}
        />

        <div className="fmail-compose-head">
          <div className="fmail-compose-title-group">
            <h2 className="fmail-title fmail-title-brand"><IconCompose size={15} /><span>{composeTitle}</span></h2>
            {onSwitchDraft ? (
              <button
                ref={draftSwitchBtnRef}
                type="button"
                className="fmail-compose-draft-switch"
                disabled={sessionExpired}
                aria-haspopup="menu"
                aria-expanded={draftSwitcherOpen}
                onClick={() => {
                  const next = !draftSwitcherOpen;
                  setDraftSwitcherOpen(next);
                  setSnippetsOpen(false);
                  setShortcutsOpen(false);
                  if (next) void loadDraftSwitcher();
                }}
              >
                <IconDrafts size={12} />
                <span>本地草稿{activeDraftCount > 0 ? ` · ${activeDraftCount}` : ''}</span>
                <IconChevronDown size={11} />
              </button>
            ) : null}
          </div>
          <div className="fmail-topbar-right">
            <button
              type="button"
              className="fmail-btn fmail-btn-compact fmail-btn-toolbar"
              aria-pressed={zenMode}
              onClick={() => setZenMode((prev) => !prev)}
            >
              <IconZen size={13} />
              <span>{zenMode ? '退出专注' : '专注模式'}</span>
            </button>
            {!zenMode ? (
              <button
                type="button"
                className="fmail-btn fmail-btn-compact fmail-btn-toolbar fmail-compose-expand-btn"
                aria-pressed={fullscreen}
                onClick={() => setFullscreen((prev) => !prev)}
              >
                {fullscreen ? <IconMinimize size={13} /> : <IconMaximize size={13} />}
                <span>{fullscreen ? '退出全屏' : '全屏'}</span>
              </button>
            ) : null}
            <button type="button" className="fmail-btn fmail-btn-compact fmail-btn-toolbar" disabled={saving || submitting || sessionExpired} onClick={() => void handleSaveDraft()}>
              {saving ? '保存中…' : '保存草稿'}
            </button>
            <button type="button" className="fmail-btn fmail-btn-compact fmail-btn-toolbar" disabled={saving || submitting} onClick={() => void handleCollapse()}>
              <IconX size={13} />
              <span>收起</span>
            </button>
          </div>
        </div>

        {initialDraft.sourceMessageId && !fullscreen && !zenMode ? (
          <div className="fmail-compose-side-hint" data-testid="fmail-compose-side-hint">
            <span>正在对照原邮件 · 写信抽屉不遮挡阅读</span>
          </div>
        ) : null}

        {draftSwitcherOpen ? (
          <div
            ref={draftSwitchMenuRef}
            className="fmail-rich-popover fmail-draft-switcher-menu"
            style={draftSwitchStyle}
            data-placement={draftSwitchPlacement}
            role="menu"
            aria-label="本地未发草稿"
          >
            <div className="fmail-rich-popover-title">快速切换草稿</div>
            {switcherLoading ? (
              <div className="fmail-empty-copy">正在读取草稿…</div>
            ) : switcherDrafts.length === 0 ? (
              <div className="fmail-empty-copy">暂无其他本地草稿</div>
            ) : switcherDrafts.map((item) => (
              <button
                key={item.draftId}
                type="button"
                role="menuitem"
                className="fmail-draft-switch-item"
                data-active={item.draftId === draftId ? 'true' : 'false'}
                disabled={item.draftId === draftId || Boolean(item.lockedByJobId)}
                onClick={() => {
                  setDraftSwitcherOpen(false);
                  void (async () => {
                    const collected = collectFieldsFromPickers();
                    if (collected.invalid.length > 0) {
                      setStatus(invalidRecipientMessage(collected.invalid), 'error');
                      return;
                    }
                    if (!draftId && isBlankUnsaved(collected.fieldsToUse)) {
                      onSwitchDraft?.(item.draftId);
                      return;
                    }
                    if (!sameFields(collected.fieldsToUse, savedFields)) {
                      const saved = await saveDraft(collected.fieldsToUse, true);
                      if (!saved) return;
                    }
                    onSwitchDraft?.(item.draftId);
                  })();
                }}
              >
                <span className="fmail-draft-switch-subject">{item.subject || '（无主题）'}</span>
                <span className="fmail-draft-switch-meta">
                  {item.toSummary || '未填收件人'}{(item.attachmentCount ?? 0) > 0 ? ` · ${item.attachmentCount} 个附件` : ''}
                </span>
              </button>
            ))}
          </div>
        ) : null}

        {snippetsOpen ? (
          <div
            ref={snippetsMenuRef}
            className="fmail-rich-popover fmail-snippets-popover"
            style={snippetsStyle}
            data-placement={snippetsPlacement}
            role="dialog"
            aria-label="常用语"
          >
            <div className="fmail-rich-popover-title">高频常用语（点击插入）</div>
            {QUICK_SNIPPETS.map((group) => (
              <div key={group.category} className="fmail-snippet-group">
                <span className="fmail-snippet-cat">{group.category}</span>
                {group.items.map((item) => (
                  <button
                    key={item.title}
                    type="button"
                    className="fmail-snippet-item"
                    onClick={() => handleInsertSnippet(item.text)}
                  >
                    {item.title}
                  </button>
                ))}
              </div>
            ))}
          </div>
        ) : null}

        {shortcutsOpen ? (
          <div
            ref={shortcutsMenuRef}
            className="fmail-rich-popover fmail-compose-shortcuts-popover"
            style={shortcutsStyle}
            data-placement={shortcutsPlacement}
            role="dialog"
            aria-label="写邮件快捷键"
          >
            <div className="fmail-rich-popover-title">撰写快捷键</div>
            {COMPOSE_SHORTCUTS.map((sc) => (
              <div key={sc.keys} className="fmail-shortcuts-row">
                <kbd className="fmail-kbd">{sc.keys}</kbd>
                <span>{sc.desc}</span>
              </div>
            ))}
          </div>
        ) : null}

        {templateUndo ? (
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

        {!zenMode ? (
          <div className="fmail-compose-fields">
            {fromAddress || !showCc || !showBcc ? (
              <div className="fmail-compose-from-row">
                <span className="fmail-compose-from">{fromAddress ? `发件人：${fromAddress}` : ''}</span>
                {!showCc || !showBcc ? (
                  <span className="fmail-cc-inline-actions">
                    {!showCc ? (
                      <button type="button" className="fmail-link-btn" onClick={() => setShowCc(true)}>添加抄送</button>
                    ) : null}
                    {!showBcc ? (
                      <button type="button" className="fmail-link-btn" onClick={() => setShowBcc(true)}>添加密送</button>
                    ) : null}
                  </span>
                ) : null}
              </div>
            ) : null}
            <RecipientPicker
              ref={toPickerRef}
              label="收件人"
              inputId="fmail-to"
              values={to}
              contextEmails={contextEmails}
              internalDomains={internalDomains}
              otherFieldRecipients={[
                ...cc.map((email) => ({ email, label: '抄送' })),
                ...bcc.map((email) => ({ email, label: '密送' })),
              ]}
              supportsOab={supportsOab}
              onChange={setTo}
              store={store}
            />
            {showCc ? (
              <div className="fmail-field-with-dismiss">
                <RecipientPicker
                  ref={ccPickerRef}
                  label="抄送"
                  inputId="fmail-cc"
                  values={cc}
                  contextEmails={contextEmails}
                  internalDomains={internalDomains}
                  otherFieldRecipients={[
                    ...to.map((email) => ({ email, label: '收件人' })),
                    ...bcc.map((email) => ({ email, label: '密送' })),
                  ]}
                  supportsOab={supportsOab}
                  onChange={setCc}
                  store={store}
                />
                {cc.length === 0 ? (
                  <button type="button" className="fmail-link-btn" aria-label="收起抄送" onClick={() => setShowCc(false)}>收起</button>
                ) : null}
              </div>
            ) : null}
            {showBcc ? (
              <div className="fmail-field-with-dismiss">
                <RecipientPicker
                  ref={bccPickerRef}
                  label="密送"
                  inputId="fmail-bcc"
                  values={bcc}
                  contextEmails={contextEmails}
                  internalDomains={internalDomains}
                  otherFieldRecipients={[
                    ...to.map((email) => ({ email, label: '收件人' })),
                    ...cc.map((email) => ({ email, label: '抄送' })),
                  ]}
                  supportsOab={supportsOab}
                  onChange={setBcc}
                  store={store}
                />
                {bcc.length === 0 ? (
                  <button type="button" className="fmail-link-btn" aria-label="收起密送" onClick={() => setShowBcc(false)}>收起</button>
                ) : null}
              </div>
            ) : null}
            <div className="fmail-field-row">
              <label className="fmail-field-label" htmlFor="fmail-subject">主题</label>
              <div className="fmail-subject-col">
                <div className="fmail-subject-input-wrap">
                  <input
                    id="fmail-subject"
                    type="text"
                    className="fmail-input"
                    value={subject}
                    title={subject}
                    onBlur={() => setSubjectTouched(true)}
                    onChange={(event) => {
                      setSubject(event.target.value);
                      if (templateUndo) setTemplateUndo(null);
                    }}
                    placeholder="填写邮件主题"
                  />
                  {subject ? (
                    <button
                      type="button"
                      className="fmail-search-clear fmail-subject-clear"
                      aria-label="清空主题"
                      onClick={() => setSubject('')}
                    >
                      ×
                    </button>
                  ) : null}
                </div>
                {!isReplyOrForward ? (
                  <div className="fmail-subject-tags" role="group" aria-label="快捷主题标签">
                    {SUBJECT_QUICK_TAGS.map((tag) => (
                      <button
                        key={tag}
                        type="button"
                        className="fmail-subject-tag-chip"
                        data-active={subject.startsWith(tag) ? 'true' : 'false'}
                        onClick={() => handleToggleSubjectTag(tag)}
                      >
                        {tag}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            </div>
          </div>
        ) : null}

        {!zenMode && !isReplyOrForward ? (
          <div className="fmail-compose-tpl-pills" role="group" aria-label="快捷办公模板">
            {(builtinTemplates.length > 0 ? builtinTemplates : FALLBACK_BUILTIN_TEMPLATES).slice(0, 4).map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                className="fmail-compose-tpl-pill"
                disabled={submitting || sessionExpired}
                onClick={() => openTemplateGallery(tpl.id)}
              >
                {tpl.name}
              </button>
            ))}
          </div>
        ) : null}

        <ComposeRichEditor
          html={html}
          text={text}
          editorRef={richEditorRef}
          disabled={submitting || sessionExpired}
          signatureText={signatureText}
          includeSignature={includeSignature}
          onToggleSignature={handleToggleSignature}
          onChange={({ html: nextHtml, text: nextText }) => {
            setHtml(nextHtml);
            setText(nextText);
            if (templateUndo) setTemplateUndo(null);
          }}
          onOpenTemplates={() => openTemplateGallery()}
          onOpenSnippets={() => {
            setShortcutsOpen(false);
            setDraftSwitcherOpen(false);
            setSnippetsOpen((prev) => !prev);
          }}
          onPickAttachments={() => fileInputRef.current?.click()}
          onToggleShortcuts={() => {
            setSnippetsOpen(false);
            setDraftSwitcherOpen(false);
            setShortcutsOpen((prev) => !prev);
          }}
          viewMode={viewMode === 'preview' ? 'preview' : 'write'}
          onViewModeChange={(mode) => setViewMode(mode === 'preview' ? 'preview' : 'write')}
          editorFormat={editorFormat}
          onEditorFormatChange={(fmt) => {
            setEditorFormat(fmt);
            if (fmt === 'plain') setHtml('');
          }}
          sourceTodos={sourceTodos}
          snippetsTriggerRef={snippetsBtnRef}
          shortcutsTriggerRef={shortcutsBtnRef}
          snippetsOpen={snippetsOpen}
          shortcutsOpen={shortcutsOpen}
        />

        {viewMode === 'preview' ? renderSafeRichPreview(text, html, editorFormat) : null}

        {(attachments.length > 0 || sourceAttachments.length > 0) ? (
          <div className="fmail-compose-attachments" data-testid="fmail-compose-attachments">
            <div className="fmail-compose-attachments-row">
              {attachments.map((att) => (
                <span key={att.attachmentId} className="fmail-compose-att-pill">
                  <AttachmentGlyph fileName={att.fileName} />
                  {!sessionExpired && draftId ? (
                    <button
                      type="button"
                      className="fmail-compose-att-name fmail-compose-att-download"
                      title={att.fileName}
                      onClick={() => void handleDownloadDraftAttachment(att)}
                    >
                      {att.fileName}
                    </button>
                  ) : (
                    <span className="fmail-compose-att-name" title={att.fileName}>{att.fileName}</span>
                  )}
                  <span className="fmail-compose-att-size">{formatAttachmentSize(att.byteSize)}</span>
                  <button
                    type="button"
                    className="fmail-chip-remove"
                    aria-label={`移除附件 ${att.fileName}`}
                    disabled={uploadingAttachment || sessionExpired}
                    onClick={() => void handleRemoveAttachment(att.attachmentId)}
                  >
                    <IconX size={11} />
                  </button>
                </span>
              ))}
              {sourceAttachments.filter((sa) => !attachments.some((a) => a.sourceAttachmentId === sa.id)).map((sa) => (
                <button
                  key={sa.id}
                  type="button"
                  className="fmail-compose-att-source"
                  disabled={uploadingAttachment || sessionExpired}
                  onClick={() => void handleAttachSourceAttachment(sa)}
                >
                  <IconPaperclip size={11} />
                  <span>携带原附件：{sa.fileName}（{formatAttachmentSize(sa.byteSize)}）</span>
                </button>
              ))}
            </div>
            <div className="fmail-compose-att-meta">
              {attachments.length > 0 ? (
                <span>{attachments.length} 个附件 · 共 {formatAttachmentSize(totalAttachmentBytes)} / 26 MB</span>
              ) : (
                <span>支持点击「添加附件」或拖拽文件到此处（总计上限 26 MB）</span>
              )}
            </div>
          </div>
        ) : null}

        <div className="fmail-compose-foot">
          <div className="fmail-compose-status-group">
            <span role="status" aria-live="polite" className="fmail-compose-status" data-tone={footerTone}>
              <span className="fmail-compose-status-dot" aria-hidden="true" />
              {statusText}
            </span>
            <span className="fmail-compose-char-count" aria-label="正文字数">
              {composeStats.words} 字{composeStats.readingMinutes > 0 ? ` · 约 ${composeStats.readingMinutes} 分钟` : ''}
            </span>
            {nearCapacity ? (
              <span className="fmail-compose-capacity" data-tone={overCapacity ? 'danger' : 'warn'}>
                {Math.ceil(bodyBytes / 1024)} / 256 KB
              </span>
            ) : null}
            <label className="fmail-compose-track-toggle">
              <input
                type="checkbox"
                checked={trackReceipt}
                onChange={(e) => setTrackReceipt(e.target.checked)}
              />
              <span>发后追踪回执（2 个工作日未复提醒）</span>
            </label>
          </div>
          <div className="fmail-topbar-right">
            {undoSecLabel ? (
              <span className="fmail-compose-shortcut-note">发送后 {undoSecLabel}内可撤销</span>
            ) : null}
            {discardConfirm.isArmed('discard') ? (
              <>
                <button type="button" className="fmail-btn fmail-btn-compact" onClick={() => discardConfirm.disarm()}>取消</button>
                <button
                  type="button"
                  className="fmail-btn fmail-btn-compact"
                  data-variant="danger"
                  disabled={saving || submitting || sessionExpired}
                  onClick={() => void handleDiscardDraft()}
                >
                  确认舍弃
                </button>
              </>
            ) : (
              <button
                type="button"
                className="fmail-btn"
                disabled={saving || submitting || sessionExpired}
                onClick={() => {
                  if (!draftId) void handleDiscardDraft();
                  else discardConfirm.arm('discard');
                }}
              >
                舍弃草稿
              </button>
            )}
            <button
              type="button"
              className="fmail-btn"
              disabled={saving || submitting || sessionExpired}
              onClick={() => void handleSaveDraft()}
            >
              <span>存草稿</span>
              <kbd className="fmail-compose-kbd" aria-hidden="true">⌘Enter</kbd>
            </button>
            <button
              type="button"
              className="fmail-btn"
              data-variant="primary"
              title={undoSecLabel ? `点击发送后 ${undoSecLabel}内可撤销；命中受保护收件人或安全规则将先确认` : '命中受保护收件人或安全规则将先确认'}
              disabled={saving || submitting || uploadingAttachment || sessionExpired || overCapacity}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => void handleSend()}
            >
              <IconSend size={13} />
              <span>发送</span>
            </button>
          </div>
        </div>
      </section>

      <ComposeTemplateGallery
        open={galleryOpen}
        initialTemplateId={galleryInitialId}
        builtinTemplates={builtinTemplates.length > 0 ? builtinTemplates : FALLBACK_BUILTIN_TEMPLATES}
        customTemplates={customTemplates}
        currentText={text}
        currentSubject={subject}
        includeSignature={includeSignature}
        fromAddress={fromAddress}
        store={store}
        onClose={() => setGalleryOpen(false)}
        onApply={handleApplyGalleryTemplate}
        onManageTemplates={onManageTemplates ? () => {
          void (async () => {
            const collected = collectFieldsFromPickers();
            if (collected.invalid.length > 0) {
              setStatus(invalidRecipientMessage(collected.invalid), 'error');
              return;
            }
            if ((draftId || !isBlankUnsaved(collected.fieldsToUse)) && !sameFields(collected.fieldsToUse, savedFields)) {
              const saved = await saveDraft(collected.fieldsToUse, true);
              if (!saved) return;
            }
            onManageTemplates();
          })();
        } : undefined}
      />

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
              {!displayConfirmation.challenges.some((ch) => ch.kind !== 'protected_recipients') ? (
                <span className="fmail-badge" data-tone="ok" data-testid="fmail-sendgate-dlp-ok">内容检查已通过</span>
              ) : null}
            </div>
            <div className="fmail-modal-body">
              <div className="fmail-confirm-summary">
                <span>主题：<strong>{subject || '（无主题）'}</strong></span>
                <span>
                  收件人：共 {totalRecipients} 位（收件 {to.length}{cc.length > 0 ? ` · 抄送 ${cc.length}` : ''}{bcc.length > 0 ? ` · 密送 ${bcc.length}` : ''}）
                </span>
                {attachments.length > 0 ? (
                  <span>附件：共 {attachments.length} 个（{formatAttachmentSize(totalAttachmentBytes)}）</span>
                ) : null}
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
                      <strong>内容需人工复核（{(ch.ruleIds ?? []).map(formatDlpRuleLabel).join('、')}）</strong>
                      <span>{(ch.redactedExcerpts ?? []).join(' / ')}</span>
                    </>
                  )}
                </div>
              ))}
              {confirmError ? (
                <div className="fmail-danger-note" role="alert" data-testid="fmail-confirm-send-error">{confirmError}</div>
              ) : null}
              <p className="fmail-settings-copy">确认后将提交投递队列，并在延迟窗口内保留撤销入口。默认焦点为「取消发送」，防止回车误发。</p>
            </div>
            <div className="fmail-modal-foot">
              <button
                ref={cancelButtonRef}
                type="button"
                className="fmail-btn"
                data-variant="primary"
                data-modal-autofocus="true"
                disabled={submitting}
                onClick={() => void handleCancelConfirmation()}
              >
                取消发送（默认）
              </button>
              <button
                type="button"
                className="fmail-btn"
                data-variant="danger"
                disabled={submitting || sessionExpired}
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
