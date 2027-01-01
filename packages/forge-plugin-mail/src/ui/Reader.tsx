import * as React from 'react';
import { AvatarBadge } from '@heluo/forge-ui/patterns';
import { useEscapeLayer } from '@heluo/forge-ui/runtime';
import { classifyAttachmentPreview, RASTER_IMAGE_MIMES } from '../domain/attachment-preview.mjs';
import {
  AttachmentLightbox,
  cancelAttachmentDownload,
  downloadAttachmentsArchive,
  downloadAttachmentSafely,
  performAttachmentAction,
  prepareAttachmentDownload,
} from './AttachmentLightbox.tsx';
import {
  EmptyReaderIllustration,
  IconAlertTriangle,
  IconArchive,
  IconBookmark,
  IconCheck,
  IconChevronDown,
  IconChevronUp,
  IconClock,
  IconDownload,
  IconExternalLink,
  IconEye,
  IconFolder,
  IconForward,
  IconImage,
  IconListPlus,
  IconMailRead,
  IconMailUnread,
  IconMoon,
  IconMoreHorizontal,
  IconPaperclip,
  IconReply,
  IconReplyAll,
  IconSparkles,
  IconSun,
  IconThread,
  IconTrackReceipt,
  IconUndoRecall,
  IconX,
} from './icons.tsx';
import { MailContactHeader } from './MailContactHeader.tsx';
import { formatPriorityLabel, isImportantPriority } from './priority-labels.ts';
import { RecallModal } from './RecallModal.tsx';
import { useAnimatedPresence } from './use-animated-presence.ts';
import { useFixedPopoverStyle } from './use-fixed-popover-style.ts';
import { useHostTheme } from './use-host-theme.ts';
import { useModalFocus } from './use-modal-focus.ts';
import type {
  MailAttachmentCacheState,
  MailAttachmentMeta,
  MailBriefingInsight,
  MailDetail,
  MailRecallRequest,
  MailSafeEntity,
  MailSenderDomainScope,
  MailSharedStore,
  MailThreadItem,
  MailTriageState,
} from './types.ts';

export interface LinkedTodoItem {
  id: string;
  title: string;
  dueDate: string | null;
  status: 'open' | 'done' | 'dismissed';
  version: number;
  messageId: string | null;
}

export interface ReaderProps {
  store?: MailSharedStore;
  message: MailDetail | null;
  loading: boolean;
  readOnly?: boolean;
  folderEmpty?: boolean;
  supportsReadState?: boolean;
  supportsAttachmentDownload?: boolean;
  supportsNativeFileActions?: boolean;
  supportsRecall?: boolean;
  trustedImageSenders?: string[];
  onTrustImageSender?: (senderEmail: string) => void;
  togglingRead?: boolean;
  onToggleRead?: (message: MailDetail, nextIsRead: boolean) => void;
  onRecallUpdated?: (recall: MailRecallRequest) => void;
  triageBusy?: boolean;
  onUpdateTriage?: (message: MailDetail, state: MailTriageState) => void;
  onSnoozePreset?: (message: MailDetail, snoozeUntilIso: string) => void;
  onCreateTodo?: (message: MailDetail) => void;
  onCreateKnowledge?: (message: MailDetail) => void;
  onCreateCommitment?: (message: MailDetail) => void;
  linkedTodos?: LinkedTodoItem[];
  linkedDialogRequest?: { messageId: string; nonce: number } | null;
  onConfirmLinkedTodos?: (message: MailDetail, selectedTodos: LinkedTodoItem[], markMailDone: boolean) => Promise<boolean> | boolean | void;
  briefingInsight?: MailBriefingInsight | null;
  onOpenBriefing?: () => void;
  senderDomain?: MailSenderDomainScope | null;
  entities?: MailSafeEntity[];
  entitiesTruncated?: boolean;
  peerAvailability?: { dop: boolean; gitee: boolean };
  onLookupEntity?: (entity: MailSafeEntity) => Promise<Record<string, unknown> | null>;
  onInsertEntityFactDraft?: (message: MailDetail, text: string) => void;
  onQuickReplyDraft?: (message: MailDetail, text: string) => boolean | void | Promise<boolean | void>;
  onOpenPeerPanel?: (panelId: string) => void;
  undoVisible?: boolean;
  undoLabel?: string;
  onUndoTriage?: (message: MailDetail) => void;
  threadItems?: MailThreadItem[];
  onSelectThreadMessage?: (messageId: string) => void;
  handoffBusy?: boolean;
  hasLinkedSession?: boolean;
  onHandoffToChat?: (message: MailDetail) => void;
  hasPrev?: boolean;
  hasNext?: boolean;
  positionIndex?: number;
  positionTotal?: number;
  onPrev?: () => void;
  onNext?: () => void;
  onCopyEmail?: (message: string) => void;
  onNotify?: (message: string) => void;
  onBack: () => void;
  onReply: (kind: 'reply' | 'reply_all' | 'forward', message: MailDetail) => void;
  onRequestPreviewAttachment?: (messageId: string, attachment: MailAttachmentMeta) => void;
  onAttachmentsUpdated?: (messageId: string, attachments: MailAttachmentMeta[]) => void;
  onRequestRecall?: (message: MailDetail) => void;
}

function escapeHtmlAttr(value: string): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function unescapeHtmlAttr(value: string): string {
  return String(value ?? '')
    .replaceAll('&quot;', '"')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');
}

function LinkedActionsDialog({
  open,
  message,
  todos,
  mode = 'manual',
  onMarkMailOnly,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  message: MailDetail;
  todos: LinkedTodoItem[];
  mode?: 'triage_done' | 'manual';
  onMarkMailOnly?: () => Promise<void> | void;
  onCancel: () => void;
  onConfirm: (message: MailDetail, selectedTodos: LinkedTodoItem[], markMailDone: boolean) => Promise<boolean> | boolean | void;
}) {
  const backdropRef = React.useRef<HTMLDivElement | null>(null);
  const dialogRef = React.useRef<HTMLDivElement | null>(null);
  const cancelRef = React.useRef<HTMLButtonElement | null>(null);
  const busyRef = React.useRef(false);
  const mountedRef = React.useRef(true);
  const wasOpenRef = React.useRef(false);
  const prevMsgIdRef = React.useRef(message.id);
  const [selectedIds, setSelectedIds] = React.useState<Set<string>>(() => new Set(todos.map((t) => t.id)));
  const [markMailDone, setMarkMailDone] = React.useState(mode === 'triage_done');
  const [busy, setBusy] = React.useState(false);
  const presence = useAnimatedPresence(open, { exitMs: 110, elementRef: backdropRef });

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  React.useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    const msgChanged = prevMsgIdRef.current !== message.id;
    wasOpenRef.current = open;
    prevMsgIdRef.current = message.id;
    if (justOpened || (open && msgChanged)) {
      setSelectedIds(new Set(todos.map((t) => t.id)));
      setMarkMailDone(mode === 'triage_done');
    } else if (open) {
      const validIds = new Set(todos.map((t) => t.id));
      setSelectedIds((prev) => {
        let changed = false;
        const next = new Set<string>();
        for (const id of prev) {
          if (validIds.has(id)) next.add(id);
          else changed = true;
        }
        return changed ? next : prev;
      });
    }
  }, [open, message.id, mode, todos]);

  useModalFocus(open, dialogRef, cancelRef, () => {
    if (!busyRef.current) onCancel();
  });

  if (!presence.mounted) return null;

  const toggleId = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const pickedTodos = todos.filter((t) => selectedIds.has(t.id));

  const handleConfirm = async () => {
    if (busyRef.current || pickedTodos.length === 0) return;
    busyRef.current = true;
    setBusy(true);
    try {
      const shouldMarkDone = mode === 'triage_done' ? true : markMailDone;
      const result = await onConfirm(message, pickedTodos, shouldMarkDone);
      if (mountedRef.current && result !== false) onCancel();
    } catch {
      // Keep dialog open on rejection so user can retry or cancel.
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleMarkMailOnlyClick = async () => {
    if (busyRef.current || !onMarkMailOnly) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await onMarkMailOnly();
      if (mountedRef.current) onCancel();
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setBusy(false);
    }
  };

  const dialogTitle = mode === 'manual' ? '关联待办' : '标记邮件「已处理」时关联待办怎么安排？';
  return (
    <div
      ref={backdropRef}
      className="fmail-modal-backdrop"
      data-motion={presence.phase}
      role="dialog"
      aria-modal="true"
      aria-label={dialogTitle}
      data-testid="fmail-linked-actions-dialog"
      onClick={(event) => {
        if (!busyRef.current && event.target === event.currentTarget) onCancel();
      }}
    >
      <div className="fmail-modal" data-motion={presence.phase} ref={dialogRef} tabIndex={-1}>
        <div className="fmail-modal-head">
          <h3 className="fmail-title">{dialogTitle}</h3>
        </div>
        <div className="fmail-modal-body">
          <p className="fmail-auth-copy">此邮件还有 {todos.length} 项未完成关联待办，请选择仅处理邮件或一并完成所选待办。</p>
          <ul className="fmail-linked-actions-list" role="list">
            {todos.map((todo) => (
              <li key={todo.id}>
                <label className="fmail-linked-action-item">
                  <input
                    type="checkbox"
                    checked={selectedIds.has(todo.id)}
                    disabled={busy}
                    onChange={() => toggleId(todo.id)}
                  />
                  <div>
                    <div>{todo.title}</div>
                    {todo.dueDate ? <div className="fmail-linked-action-meta">截止 {todo.dueDate}</div> : null}
                  </div>
                </label>
              </li>
            ))}
          </ul>
          {mode === 'manual' ? (
            <label className="fmail-linked-mail-toggle">
              <input
                type="checkbox"
                checked={markMailDone}
                disabled={busy}
                onChange={(e) => setMarkMailDone(e.target.checked)}
              />
              <span>同时将此邮件标为已处理</span>
            </label>
          ) : null}
        </div>
        <div className="fmail-modal-foot">
          <button
            ref={cancelRef}
            type="button"
            className="fmail-btn"
            disabled={busy}
            onClick={onCancel}
          >
            取消
          </button>
          {onMarkMailOnly ? (
            <button
              type="button"
              className="fmail-btn"
              disabled={busy}
              onClick={() => void handleMarkMailOnlyClick()}
            >
              仅处理邮件
            </button>
          ) : null}
          <button
            type="button"
            className="fmail-btn"
            data-variant="primary"
            disabled={busy || pickedTodos.length === 0}
            onClick={() => void handleConfirm()}
          >
            {busy ? '处理中…' : (mode === 'triage_done' ? '处理并完成所选' : '确认完成选中项')}
          </button>
        </div>
      </div>
    </div>
  );
}

function buildSnoozePresets(nowMs = Date.now()): Array<{ key: string; label: string; iso: string }> {
  const CST_MS = 8 * 3_600_000;
  const cstNow = new Date(nowMs + CST_MS);
  const y = cstNow.getUTCFullYear();
  const m = cstNow.getUTCMonth();
  const d = cstNow.getUTCDate();
  const dow = cstNow.getUTCDay();
  const toUtcIsoFromCst = (year: number, month: number, day: number, hour: number, minute: number) =>
    new Date(Date.UTC(year, month, day, hour, minute) - CST_MS).toISOString();
  const today18 = toUtcIsoFromCst(y, m, d, 18, 0);
  const tomorrow9 = toUtcIsoFromCst(y, m, d + 1, 9, 0);
  const daysToMon = dow === 0 ? 1 : 8 - dow;
  const nextMon9 = toUtcIsoFromCst(y, m, d + daysToMon, 9, 0);
  const presets = [
    { key: '2h', label: '2 小时后', iso: new Date(nowMs + 2 * 3_600_000).toISOString() },
  ];
  if (Date.parse(today18) > nowMs + 15 * 60_000) {
    presets.push({ key: 'today18', label: '今天 18:00', iso: today18 });
  }
  presets.push(
    { key: 'tomorrow9', label: '明天 09:00', iso: tomorrow9 },
    { key: 'nextmon9', label: '下周一 09:00', iso: nextMon9 },
  );
  return presets;
}

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatReceivedAt(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  return new Date(ts).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function applyPaperMode(sanitizedHtml: string, mode: 'light' | 'dark'): string {
  if (/<html(?:\s+[^>]*?)?>/iu.test(sanitizedHtml)) {
    return sanitizedHtml.replace(
      /<html(?:\s+[^>]*?)?>/iu,
      `<html lang="zh-CN" data-fmail-paper="${mode}">`,
    );
  }
  return sanitizedHtml;
}

function extractMarkerValues(html: string, attrName: 'data-fmail-inline-att' | 'data-fmail-remote-img'): string[] {
  const re = new RegExp(`${attrName}="([^"]+)"`, 'giu');
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of html.matchAll(re)) {
    const decoded = unescapeHtmlAttr(m[1]).trim();
    if (decoded && !seen.has(decoded)) {
      seen.add(decoded);
      out.push(decoded);
    }
  }
  return out;
}

function replaceImagePlaceholders(
  html: string,
  attrName: 'data-fmail-inline-att' | 'data-fmail-remote-img',
  dataUriByKey: Map<string, string>,
  failedKeys?: Set<string>,
): string {
  if (dataUriByKey.size === 0 && (!failedKeys || failedKeys.size === 0)) return html;
  if (typeof DOMParser === 'function') {
    try {
      const parser = new DOMParser();
      const doc = parser.parseFromString(html, 'text/html');
      const spans = doc.querySelectorAll(`span[${attrName}]`);
      for (const span of spans) {
        const key = String(span.getAttribute(attrName) ?? '').trim();
        if (!key) continue;
        const altAttr = span.getAttribute('data-fmail-alt');
        const alt = altAttr !== null ? altAttr : '邮件图片';
        const dataUri = dataUriByKey.get(key);
        if (dataUri) {
          const img = doc.createElement('img');
          img.setAttribute('src', dataUri);
          img.setAttribute('alt', alt);
          span.replaceWith(img);
        } else if (failedKeys?.has(key)) {
          const label = attrName === 'data-fmail-remote-img'
            ? (altAttr !== null ? `[外部图片加载失败：${alt.slice(0, 40)}]` : '[外部图片加载失败]')
            : (altAttr !== null ? `[图片加载失败：${alt.slice(0, 40)}]` : '[图片加载失败]');
          span.setAttribute('data-fmail-failed-img', '1');
          span.setAttribute('title', '加载失败');
          span.textContent = label;
        }
      }
      const isFullDoc = /^\s*<!doctype|^\s*<html/iu.test(html);
      return isFullDoc ? `<!DOCTYPE html>${doc.documentElement.outerHTML}` : doc.body.innerHTML;
    } catch {
      // Fall through to deterministic indexOf fallback below.
    }
  }
  // Minimal regex-free scanner fallback for non-DOM environments (e.g. Node unit tests).
  const readAttr = (tagSlice: string, name: string): string | null => {
    const needle = `${name}="`;
    const pos = tagSlice.indexOf(needle);
    if (pos < 0) return null;
    const start = pos + needle.length;
    const end = tagSlice.indexOf('"', start);
    if (end < 0) return null;
    return unescapeHtmlAttr(tagSlice.slice(start, end));
  };
  let out = '';
  let cursor = 0;
  while (cursor < html.length) {
    const openIdx = html.indexOf('<span', cursor);
    if (openIdx < 0) {
      out += html.slice(cursor);
      break;
    }
    const openEnd = html.indexOf('>', openIdx);
    const closeIdx = openEnd >= 0 ? html.indexOf('</span>', openEnd + 1) : -1;
    if (openEnd < 0 || closeIdx < 0) {
      out += html.slice(cursor);
      break;
    }
    const openTag = html.slice(openIdx, openEnd + 1);
    const rawKey = readAttr(openTag, attrName);
    if (rawKey === null) {
      out += html.slice(cursor, openEnd + 1);
      cursor = openEnd + 1;
      continue;
    }
    const key = rawKey.trim();
    const altAttr = readAttr(openTag, 'data-fmail-alt');
    const alt = altAttr !== null ? altAttr : '邮件图片';
    const dataUri = dataUriByKey.get(key);
    out += html.slice(cursor, openIdx);
    if (dataUri) {
      out += `<img src="${escapeHtmlAttr(dataUri)}" alt="${escapeHtmlAttr(alt)}" />`;
    } else if (failedKeys?.has(key)) {
      const label = attrName === 'data-fmail-remote-img'
        ? (altAttr !== null ? `[外部图片加载失败：${alt.slice(0, 40)}]` : '[外部图片加载失败]')
        : (altAttr !== null ? `[图片加载失败：${alt.slice(0, 40)}]` : '[图片加载失败]');
      out += `<span ${attrName}="${escapeHtmlAttr(key)}" data-fmail-failed-img="1" title="加载失败">${escapeHtmlAttr(label)}</span>`;
    } else {
      out += html.slice(openIdx, closeIdx + 7);
    }
    cursor = closeIdx + 7;
  }
  return out;
}

async function fetchRasterDataUri(url: string, signal: AbortSignal): Promise<string | null> {
  if (typeof fetch !== 'function' || typeof FileReader !== 'function') return null;
  try {
    const res = await fetch(url, { credentials: 'same-origin', signal });
    if (!res.ok) return null;
    const blob = await res.blob();
    const baseMime = String(blob.type || res.headers?.get?.('content-type') || '').split(';', 1)[0].trim().toLowerCase();
    if (!RASTER_IMAGE_MIMES.has(baseMime)) return null;
    if (blob.size <= 0 || blob.size > 10 * 1024 * 1024) return null;
    return await new Promise<string | null>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === 'string' && reader.result.startsWith('data:image/') ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

const RECALL_BADGE_MAP: Record<MailRecallRequest['state'], { label: string; tone?: 'ok' | 'warn' | 'danger' }> = {
  pending_approval: { label: '撤回待确认', tone: 'warn' },
  submitting: { label: '撤回中…', tone: 'warn' },
  recalled: { label: '已撤回', tone: 'ok' },
  failed: { label: '撤回失败', tone: 'danger' },
  failed_known: { label: '撤回失败', tone: 'danger' },
  recall_unverified: { label: '撤回待核验', tone: 'warn' },
  cancelled: { label: '已取消撤回' },
};

export function Reader({
  store,
  message,
  loading,
  readOnly = false,
  folderEmpty = false,
  supportsReadState = false,
  supportsAttachmentDownload = false,
  supportsNativeFileActions = false,
  supportsRecall = false,
  trustedImageSenders = [],
  onTrustImageSender,
  togglingRead = false,
  onToggleRead,
  onRecallUpdated,
  triageBusy = false,
  onUpdateTriage,
  onSnoozePreset,
  onCreateTodo,
  onCreateKnowledge,
  onCreateCommitment,
  linkedTodos = [],
  linkedDialogRequest = null,
  onConfirmLinkedTodos,
  briefingInsight = null,
  onOpenBriefing,
  senderDomain = null,
  entities = [],
  entitiesTruncated = false,
  peerAvailability = { dop: false, gitee: false },
  onLookupEntity,
  onInsertEntityFactDraft,
  onQuickReplyDraft,
  onOpenPeerPanel,
  undoVisible = false,
  undoLabel = '已更新状态',
  onUndoTriage,
  threadItems = [],
  onSelectThreadMessage,
  handoffBusy = false,
  hasLinkedSession = false,
  onHandoffToChat,
  hasPrev = false,
  hasNext = false,
  positionIndex,
  positionTotal,
  onPrev,
  onNext,
  onCopyEmail,
  onNotify,
  onBack,
  onReply,
  onRequestPreviewAttachment,
  onAttachmentsUpdated,
  onRequestRecall,
}: ReaderProps) {
  const hostTheme = useHostTheme();
  const [threadExpanded, setThreadExpanded] = React.useState(false);
  const [insightExpanded, setInsightExpanded] = React.useState(false);
  const [attachmentsExpanded, setAttachmentsExpanded] = React.useState(false);
  const [snoozeOpen, setSnoozeOpen] = React.useState(false);
  const [moreOpen, setMoreOpen] = React.useState(false);
  const moreWrapRef = React.useRef<HTMLDivElement | null>(null);
  const moreTriggerRef = React.useRef<HTMLButtonElement | null>(null);
  const moreMenuRef = React.useRef<HTMLDivElement | null>(null);
  const { style: morePopoverStyle, placement: morePlacement } = useFixedPopoverStyle(moreOpen, moreTriggerRef, {
    align: 'right',
    minWidth: 144,
    maxWidth: 240,
    zIndex: 100,
    gap: 4,
    popoverRef: moreMenuRef,
  });
  const [activeEntity, setActiveEntity] = React.useState<{ entity: MailSafeEntity; loading: boolean; data: Record<string, unknown> | null } | null>(null);
  const entityReqSeqRef = React.useRef(0);
  const [quickReplyText, setQuickReplyText] = React.useState('');
  const [quickReplyBusy, setQuickReplyBusy] = React.useState(false);
  const [paperOverride, setPaperOverride] = React.useState<'light' | 'dark' | null>(null);
  const [lightboxAttachment, setLightboxAttachment] = React.useState<MailAttachmentMeta | null>(null);
  const [downloadingAttId, setDownloadingAttId] = React.useState<string | null>(null);
  const [archivingAll, setArchivingAll] = React.useState(false);
  const [cacheOverrides, setCacheOverrides] = React.useState<Map<string, MailAttachmentCacheState>>(() => new Map());
  const [pendingDangerOpenAtt, setPendingDangerOpenAtt] = React.useState<MailAttachmentMeta | null>(null);
  const [recallOpen, setRecallOpen] = React.useState(false);
  const [linkedDialogOpen, setLinkedDialogOpen] = React.useState(false);
  const [linkedDialogMode, setLinkedDialogMode] = React.useState<'manual' | 'triage_done'>('manual');
  const [showRemoteImages, setShowRemoteImages] = React.useState(false);
  const [loadingRemoteImages, setLoadingRemoteImages] = React.useState(false);
  const [remoteRetryToken, setRemoteRetryToken] = React.useState(0);
  const [inlineImageUris, setInlineImageUris] = React.useState<Map<string, string>>(() => new Map());
  const [failedInlineAttIds, setFailedInlineAttIds] = React.useState<Set<string>>(() => new Set());
  const [remoteImageUris, setRemoteImageUris] = React.useState<Map<string, string>>(() => new Map());
  const [failedRemoteImgUrls, setFailedRemoteImgUrls] = React.useState<Set<string>>(() => new Set());

  const messageId = message?.id ?? null;
  const threadId = message?.threadId ?? null;
  const prevThreadIdRef = React.useRef<string | null>(threadId);
  const appliedLinkedNonceRef = React.useRef<number | null>(null);
  const activeMessageIdRef = React.useRef<string | null>(messageId);
  const cacheRefreshSeqRef = React.useRef(0);
  const latestAttachmentsRef = React.useRef<MailAttachmentMeta[]>(Array.isArray(message?.attachments) ? message.attachments : []);
  activeMessageIdRef.current = messageId;
  latestAttachmentsRef.current = Array.isArray(message?.attachments) ? message.attachments : [];
  const senderEmail = (message?.from.email || '').trim().toLowerCase();
  const isSenderTrusted = senderEmail !== '' && trustedImageSenders.some((s) => s.toLowerCase() === senderEmail);
  const isSpam = message?.spamState === 'spam';
  const isUnknown = message?.spamState === 'unknown';
  const htmlBody = message?.bodyView.kind === 'html' ? message.bodyView.sanitizedHtml : '';

  const inlineAttIds = React.useMemo(
    () => (isSpam || isUnknown || !htmlBody ? [] : extractMarkerValues(htmlBody, 'data-fmail-inline-att')),
    [htmlBody, isSpam, isUnknown],
  );
  const remoteImgUrls = React.useMemo(
    () => (isSpam || isUnknown || !htmlBody ? [] : extractMarkerValues(htmlBody, 'data-fmail-remote-img')),
    [htmlBody, isSpam, isUnknown],
  );

  useEscapeLayer(moreOpen, () => {
    setMoreOpen(false);
    setSnoozeOpen(false);
    moreTriggerRef.current?.focus?.();
    return true;
  }, { priority: 30 });

  useEscapeLayer(Boolean(activeEntity), () => {
    setActiveEntity(null);
    return true;
  }, { priority: 25 });

  React.useEffect(() => {
    if (!linkedDialogRequest || linkedDialogRequest.messageId !== messageId || linkedTodos.length === 0) return;
    if (appliedLinkedNonceRef.current === linkedDialogRequest.nonce) return;
    appliedLinkedNonceRef.current = linkedDialogRequest.nonce;
    setLinkedDialogMode('triage_done');
    setLinkedDialogOpen(true);
  }, [linkedDialogRequest, linkedTodos.length, messageId]);

  React.useEffect(() => {
    entityReqSeqRef.current += 1;
    cacheRefreshSeqRef.current += 1;
    if (!threadId || threadId !== prevThreadIdRef.current) {
      setThreadExpanded(false);
    }
    prevThreadIdRef.current = threadId;
    setInsightExpanded(false);
    setAttachmentsExpanded(false);
    setSnoozeOpen(false);
    setMoreOpen(false);
    setActiveEntity(null);
    setQuickReplyText('');
    setQuickReplyBusy(false);
    setLightboxAttachment(null);
    setDownloadingAttId(null);
    setCacheOverrides(new Map());
    setPendingDangerOpenAtt(null);
    setRecallOpen(false);
    setLinkedDialogOpen(false);
    setShowRemoteImages(false);
    setLoadingRemoteImages(false);
    setRemoteRetryToken(0);
    setInlineImageUris(new Map());
    setFailedInlineAttIds(new Set());
    setRemoteImageUris(new Map());
    setFailedRemoteImgUrls(new Set());
  }, [messageId]);

  React.useEffect(() => {
    if (linkedTodos.length === 0 && linkedDialogOpen) {
      setLinkedDialogOpen(false);
    }
  }, [linkedDialogOpen, linkedTodos.length]);

  React.useEffect(() => {
    if (!moreOpen) return undefined;
    const focusTimer = window.setTimeout(() => {
      const menu = moreMenuRef.current;
      if (menu && !menu.contains?.(document.activeElement)) {
        menu.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
      }
    }, 0);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setMoreOpen(false);
        moreTriggerRef.current?.focus();
      }
    };
    const onPointerDown = (e: PointerEvent) => {
      if (!moreWrapRef.current?.contains(e.target as Node)) {
        setMoreOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [moreOpen]);

  function handleMenuKeyDown(
    event: React.KeyboardEvent<HTMLDivElement>,
    menuRef: React.RefObject<HTMLDivElement | null>,
    closeMenu: () => void,
    triggerRef: React.RefObject<HTMLButtonElement | null>,
  ): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeMenu();
      triggerRef.current?.focus();
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return;
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
    if (items.length === 0) return;
    const currentIndex = items.indexOf(document.activeElement as HTMLElement);
    let nextIndex = 0;
    if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = items.length - 1;
    else if (event.key === 'ArrowDown') nextIndex = (currentIndex + 1) % items.length;
    else nextIndex = (currentIndex - 1 + items.length) % items.length;
    event.preventDefault();
    items[nextIndex]?.focus();
  }

  React.useEffect(() => {
    if (!activeEntity) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        entityReqSeqRef.current += 1;
        setActiveEntity(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeEntity]);

  // Clear local optimistic overrides whenever parent passes refreshed attachment metadata
  // so Lightbox `onCacheStale` updates from App.tsx are never shadowed by stale overrides.
  React.useEffect(() => {
    setCacheOverrides(new Map());
  }, [message?.attachments]);

  const refreshAttachmentsCache = React.useCallback(async () => {
    if (!messageId || !store?.apiFetch) return;
    const targetMessageId = messageId;
    const reqSeq = ++cacheRefreshSeqRef.current;
    try {
      const res = await store.apiFetch<{ attachments: MailAttachmentMeta[] }>(`/messages/${encodeURIComponent(targetMessageId)}/attachments`);
      if (activeMessageIdRef.current !== targetMessageId || cacheRefreshSeqRef.current !== reqSeq) return;
      if (!res.ok || !Array.isArray(res.data?.attachments)) return;
      if (onAttachmentsUpdated) {
        onAttachmentsUpdated(targetMessageId, res.data.attachments);
      } else {
        setCacheOverrides((prev) => {
          const next = new Map(prev);
          for (const item of res.data.attachments) {
            if (item.cache) next.set(item.id, item.cache);
          }
          return next;
        });
      }
    } catch {
      // Best-effort cache state refresh.
    }
  }, [messageId, onAttachmentsUpdated, store]);

  // Automatically hydrate authenticated inline CID / Coremail images for clean mail.
  // Local-first: already-cached (`ready`) inline images load directly from local disk
  // even when remote download is unavailable; known cloud-deleted (`NOT_FOUND`) skip network.
  React.useEffect(() => {
    if (!messageId || isSpam || isUnknown || inlineAttIds.length === 0) {
      return undefined;
    }
    const metaById = new Map(latestAttachmentsRef.current.map((a) => [a.id, a]));
    const preFailed = new Set<string>();
    const toFetch: string[] = [];
    for (const attId of inlineAttIds.slice(0, 24)) {
      const cache = metaById.get(attId)?.cache;
      const isKnownDeleted = cache?.status === 'failed' && cache?.errorCode === 'NOT_FOUND';
      const isLocalReady = cache?.status === 'ready';
      if (isKnownDeleted) {
        preFailed.add(attId);
        continue;
      }
      if (isLocalReady || supportsAttachmentDownload) {
        toFetch.push(attId);
      }
    }
    if (toFetch.length === 0) {
      if (preFailed.size > 0) setFailedInlineAttIds(preFailed);
      return undefined;
    }
    const controller = new AbortController();
    let cancelled = false;
    void (async () => {
      const entries = await Promise.all(
        toFetch.map(async (attId) => {
          const url = `/mail/v1/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attId)}/download?inline=1`;
          const dataUri = await fetchRasterDataUri(url, controller.signal);
          return [attId, dataUri] as const;
        }),
      );
      if (cancelled) return;
      const next = new Map<string, string>();
      const failed = new Set<string>(preFailed);
      let hadNewFailure = false;
      for (const [attId, dataUri] of entries) {
        if (dataUri) next.set(attId, dataUri);
        else {
          failed.add(attId);
          hadNewFailure = true;
        }
      }
      if (next.size > 0) setInlineImageUris(next);
      setFailedInlineAttIds(failed);
      if (hadNewFailure) void refreshAttachmentsCache();
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [inlineAttIds, isSpam, isUnknown, messageId, refreshAttachmentsCache, supportsAttachmentDownload]);

  // Load third-party remote images ONLY when explicitly requested or sender is trusted (disabled in local read-only mode).
  const shouldLoadRemote = !readOnly && (showRemoteImages || isSenderTrusted) && !isSpam && !isUnknown;
  React.useEffect(() => {
    if (!messageId || !shouldLoadRemote || remoteImgUrls.length === 0) {
      return undefined;
    }
    const controller = new AbortController();
    let cancelled = false;
    setLoadingRemoteImages(true);
    setFailedRemoteImgUrls(new Set());
    void (async () => {
      try {
        const entries = await Promise.all(
          remoteImgUrls.slice(0, 24).map(async (remoteUrl) => {
            const url = `/mail/v1/messages/${encodeURIComponent(messageId)}/remote-image?url=${encodeURIComponent(remoteUrl)}`;
            const dataUri = await fetchRasterDataUri(url, controller.signal);
            return [remoteUrl, dataUri] as const;
          }),
        );
        if (cancelled) return;
        const next = new Map<string, string>();
        const failed = new Set<string>();
        for (const [remoteUrl, dataUri] of entries) {
          if (dataUri) next.set(remoteUrl, dataUri);
          else failed.add(remoteUrl);
        }
        setRemoteImageUris(next);
        setFailedRemoteImgUrls(failed);
      } finally {
        if (!cancelled) setLoadingRemoteImages(false);
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [messageId, remoteImgUrls, remoteRetryToken, shouldLoadRemote]);

  const attachments = React.useMemo(() => {
    const raw = Array.isArray(message?.attachments) ? message.attachments : [];
    return raw.map((att) => {
      const override = cacheOverrides.get(att.id);
      return override ? { ...att, cache: override } : att;
    });
  }, [cacheOverrides, message?.attachments]);
  const hasDownloadingAttachment = !isSpam && !isUnknown && attachments.some((att) => att.cache?.status === 'downloading');

  React.useEffect(() => {
    if (!messageId || !hasDownloadingAttachment || !store?.apiFetch) return undefined;
    const targetMessageId = messageId;
    let cancelled = false;
    const timer = window.setInterval(() => {
      const reqSeq = ++cacheRefreshSeqRef.current;
      void store.apiFetch<{ attachments: MailAttachmentMeta[] }>(`/messages/${encodeURIComponent(targetMessageId)}/attachments`)
        .then((res) => {
          if (cancelled || activeMessageIdRef.current !== targetMessageId || cacheRefreshSeqRef.current !== reqSeq) return;
          if (!res.ok || !Array.isArray(res.data?.attachments)) return;
          if (onAttachmentsUpdated) {
            onAttachmentsUpdated(targetMessageId, res.data.attachments);
          } else {
            setCacheOverrides((prev) => {
              const next = new Map(prev);
              for (const item of res.data.attachments) {
                if (item.cache) next.set(item.id, item.cache);
              }
              return next;
            });
          }
        })
        .catch(() => {});
    }, 600);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [hasDownloadingAttachment, messageId, onAttachmentsUpdated, store]);

  if (loading && !message) {
    return (
      <div className="fmail-reader-body" aria-busy="true" aria-label="正在加载邮件正文">
        <button type="button" className="fmail-btn fmail-back-btn" onClick={onBack}>
          ← 返回列表
        </button>
        <div className="fmail-reader-skeleton">
          <div className="fmail-skeleton-line fmail-skeleton-md" />
          <div className="fmail-skeleton-line fmail-skeleton-sm" />
          <div className="fmail-skeleton-line" />
          <div className="fmail-skeleton-line fmail-skeleton-snippet" />
          <div className="fmail-skeleton-line fmail-skeleton-subject" />
        </div>
      </div>
    );
  }

  if (!message) {
    if (folderEmpty) {
      return <div className="fmail-reader-body" aria-hidden="true" />;
    }
    return (
      <div className="fmail-reader-body">
        <button type="button" className="fmail-btn fmail-back-btn" onClick={onBack}>
          ← 返回列表
        </button>
        <div className="fmail-empty fmail-empty-reader">
          <EmptyReaderIllustration size={56} className="fmail-empty-icon" />
          <span>选择一封邮件查看内容</span>
          <p className="fmail-shortcut-hint">j / k 切换 · / 搜索 · u 已读 · c 写信 · r / a / f 回复转发 · ? 全部快捷键</p>
        </div>
      </div>
    );
  }

  const receivedLabel = formatReceivedAt(message.receivedAt);
  const toList = Array.isArray(message.to) ? message.to : [];
  const ccList = Array.isArray(message.cc) ? message.cc : [];
  const effectivePaper = paperOverride ?? hostTheme;
  const oppositePaper: 'light' | 'dark' = hostTheme === 'dark' ? 'light' : 'dark';
  const paperToggleLabel = paperOverride
    ? (paperOverride === 'light' ? '纸面：浅色纸面 · 切换随主题' : '纸面：深色纸面 · 切换随主题')
    : (hostTheme === 'dark' ? '切换浅色纸面' : '切换深色纸面');
  const hydratedHtml = !isSpam && htmlBody
    ? replaceImagePlaceholders(
      replaceImagePlaceholders(htmlBody, 'data-fmail-inline-att', inlineImageUris, failedInlineAttIds),
      'data-fmail-remote-img',
      remoteImageUris,
      failedRemoteImgUrls,
    )
    : htmlBody;
  const hasPendingRemoteImages = !isSpam && !isUnknown && remoteImgUrls.length > 0 && !shouldLoadRemote;
  const hasFailedRemoteImages = !isSpam && !isUnknown && shouldLoadRemote && !loadingRemoteImages && failedRemoteImgUrls.size > 0;
  const showAllAttachmentsBar = attachments.length > 0 || message.hasAttachment;
  const archiveEligibleAttachments = attachments.filter((att) => {
    if (att.kind === 'inline') return false;
    if (classifyAttachmentPreview(att).reason === 'exceeds_download_limit') return false;
    const isDeleted = att.cache?.status === 'failed' && att.cache?.errorCode === 'NOT_FOUND';
    if (isDeleted) return false;
    return att.cache?.status === 'ready' || supportsAttachmentDownload;
  });
  const canArchiveAll = !isSpam && !isUnknown && archiveEligibleAttachments.length >= 2;
  const firstPreviewableAtt = !isSpam && !isUnknown
    ? attachments.find((att) => {
        const previewInfo = classifyAttachmentPreview(att);
        const isReady = att.cache?.status === 'ready';
        const isRemoteDeletedAtt = att.cache?.status === 'failed' && att.cache?.errorCode === 'NOT_FOUND';
        const isFailedUnready = att.cache?.status === 'failed' && !isReady && !isRemoteDeletedAtt;
        const exceedsLimit = previewInfo.reason === 'exceeds_download_limit';
        return (isReady || supportsAttachmentDownload) && !exceedsLimit && !isRemoteDeletedAtt && !isFailedUnready && previewInfo.previewable;
      }) ?? null
    : null;
  const readyAttachmentCount = attachments.filter((att) => att.cache?.status === 'ready').length;
  const downloadingAttachmentCount = attachments.filter((att) => att.cache?.status === 'downloading').length;
  const remoteDeletedAttachmentCount = attachments.filter(
    (att) => att.cache?.status === 'failed' && att.cache?.errorCode === 'NOT_FOUND',
  ).length;
  const failedAttachmentCount = attachments.filter(
    (att) => att.cache?.status === 'failed' && att.cache?.errorCode !== 'NOT_FOUND',
  ).length;
  const totalAttachmentBytes = attachments.reduce(
    (sum, att) => sum + (Number.isFinite(Number(att.byteSize)) && Number(att.byteSize) > 0 ? Number(att.byteSize) : 0),
    0,
  );
  const totalAttachmentSizeLabel = formatByteSize(totalAttachmentBytes);
  const allAttachmentsLocalReady = attachments.length > 0 && readyAttachmentCount === attachments.length;
  const disableWriteActions = isSpam || readOnly;
  const hasNarrowOverflowItems = !disableWriteActions || !isSpam;
  const showMoreMenu = Boolean(
    (supportsReadState && onToggleRead)
    || onUpdateTriage
    || (!isSpam && !isUnknown && message.direction === 'outbound' && supportsRecall && store)
    || (!isSpam && !isUnknown && (onCreateTodo || onCreateKnowledge || (message.direction === 'outbound' && onCreateCommitment)))
    || hasNarrowOverflowItems,
  );

  return (
    <>
      <div className="fmail-reader-head">
        {loading ? <div className="fmail-reader-loading-bar" aria-hidden="true" /> : null}
        <div className="fmail-reader-toolbar">
          <div className="fmail-reader-actions">
            <button type="button" className="fmail-btn fmail-back-btn" onClick={onBack}>
              ← 返回列表
            </button>
            {onHandoffToChat && !isSpam && !isUnknown ? (
              <button
                type="button"
                className="fmail-btn fmail-btn-compact fmail-btn-toolbar"
                data-variant="accent"
                aria-label={hasLinkedSession ? '问小原 · 继续讨论' : '问小原 · 总结或拟稿'}
                title={hasLinkedSession ? '问小原 · 继续讨论' : '问小原 · 总结或拟稿'}
                disabled={handoffBusy}
                onClick={() => onHandoffToChat(message)}
              >
                <IconSparkles size={13} />
                <span>{handoffBusy ? '检查中…' : '小原'}</span>
              </button>
            ) : null}
            <button
              type="button"
              className="fmail-btn fmail-btn-compact"
              data-variant={onHandoffToChat && !isSpam && !isUnknown ? undefined : 'accent'}
              disabled={disableWriteActions}
              onClick={() => onReply('reply', message)}
            >
              <IconReply size={13} />
              回复
            </button>
            <button
              type="button"
              className="fmail-btn fmail-btn-compact fmail-btn-toolbar fmail-reader-secondary-btn"
              disabled={disableWriteActions}
              onClick={() => onReply('reply_all', message)}
            >
              <IconReplyAll size={13} />
              全部回复
            </button>
            <button
              type="button"
              className="fmail-btn fmail-btn-compact fmail-btn-toolbar fmail-reader-secondary-btn"
              disabled={disableWriteActions}
              onClick={() => onReply('forward', message)}
            >
              <IconForward size={13} />
              转发
            </button>
            {onUpdateTriage && !isSpam && !isUnknown ? (
              <button
                type="button"
                className="fmail-btn fmail-btn-compact fmail-btn-toolbar"
                disabled={triageBusy || disableWriteActions}
                onClick={() => {
                  if (
                    message.triageState !== 'done'
                    && !disableWriteActions
                    && Boolean(onConfirmLinkedTodos)
                    && linkedTodos.length > 0
                  ) {
                    setLinkedDialogMode('triage_done');
                    setLinkedDialogOpen(true);
                    return;
                  }
                  onUpdateTriage(message, message.triageState === 'done' ? 'open' : 'done');
                }}
              >
                <IconCheck size={13} />
                <span>{message.triageState === 'done' ? '重开' : '已处理'}</span>
              </button>
            ) : null}
            {showMoreMenu ? (
              <div className="fmail-more-wrap" ref={moreWrapRef}>
                <button
                  ref={moreTriggerRef}
                  type="button"
                  className="fmail-btn fmail-btn-compact fmail-btn-toolbar"
                  aria-haspopup="menu"
                  aria-expanded={moreOpen}
                  aria-label="更多操作"
                  onClick={() => {
                    setSnoozeOpen(false);
                    setMoreOpen((prev) => !prev);
                  }}
                >
                  <IconMoreHorizontal size={13} />
                  <span>更多</span>
                </button>
                {moreOpen ? (
                  <div
                    ref={moreMenuRef}
                    className="fmail-more-menu"
                    style={morePopoverStyle}
                    data-placement={morePlacement}
                    role="menu"
                    aria-label="更多邮件操作"
                    onKeyDown={(e) => handleMenuKeyDown(e, moreMenuRef, () => setMoreOpen(false), moreTriggerRef)}
                  >
                    {!disableWriteActions ? (
                      <>
                        <button
                          type="button"
                          role="menuitem"
                          className="fmail-more-option fmail-more-narrow-only"
                          onClick={() => {
                            setMoreOpen(false);
                            onReply('reply_all', message);
                          }}
                        >
                          <IconReplyAll size={13} />
                          <span>全部回复</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          className="fmail-more-option fmail-more-narrow-only"
                          onClick={() => {
                            setMoreOpen(false);
                            onReply('forward', message);
                          }}
                        >
                          <IconForward size={13} />
                          <span>转发</span>
                        </button>
                      </>
                    ) : null}
                    {!isSpam ? (
                      <button
                        type="button"
                        role="menuitem"
                        className="fmail-more-option"
                        onClick={() => {
                          setMoreOpen(false);
                          setPaperOverride((prev) => (prev ? null : oppositePaper));
                        }}
                      >
                        {effectivePaper === 'dark' ? <IconSun size={13} /> : <IconMoon size={13} />}
                        <span>{paperToggleLabel}</span>
                      </button>
                    ) : null}
                    {supportsReadState && onToggleRead ? (
                      <button
                        type="button"
                        role="menuitem"
                        className="fmail-more-option"
                        disabled={togglingRead}
                        onClick={() => {
                          setMoreOpen(false);
                          onToggleRead(message, !message.isRead);
                        }}
                      >
                        {message.isRead ? <IconMailUnread size={13} /> : <IconMailRead size={13} />}
                        <span>{message.isRead ? '标为未读' : '标为已读'}</span>
                      </button>
                    ) : null}
                    {onUpdateTriage ? (
                      <>
                        <button
                          type="button"
                          role="menuitem"
                          className="fmail-more-option"
                          disabled={triageBusy || disableWriteActions}
                          onClick={() => {
                            setMoreOpen(false);
                            if (
                              message.triageState !== 'done'
                              && !isSpam
                              && !isUnknown
                              && !disableWriteActions
                              && Boolean(onConfirmLinkedTodos)
                              && linkedTodos.length > 0
                            ) {
                              setLinkedDialogMode('triage_done');
                              setLinkedDialogOpen(true);
                              return;
                            }
                            onUpdateTriage(message, message.triageState === 'done' ? 'open' : 'done');
                          }}
                        >
                          <IconCheck size={13} />
                          <span>{message.triageState === 'done' ? '重新打开' : '已完成'}</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          className="fmail-more-option"
                          disabled={triageBusy || disableWriteActions}
                          aria-haspopup={onSnoozePreset ? 'menu' : undefined}
                          aria-expanded={onSnoozePreset ? snoozeOpen : undefined}
                          onClick={() => {
                            if (onSnoozePreset) {
                              setSnoozeOpen((prev) => !prev);
                            } else {
                              setMoreOpen(false);
                              onUpdateTriage(message, message.triageState === 'snoozed' ? 'open' : 'snoozed');
                            }
                          }}
                        >
                          <IconClock size={13} />
                          <span>{message.triageState === 'snoozed' ? '已延后' : '延后'}</span>
                          {onSnoozePreset ? (
                            <span
                              className="fmail-more-subchevron"
                              data-open={snoozeOpen ? 'true' : 'false'}
                              aria-hidden="true"
                            >
                              <IconChevronDown size={11} />
                            </span>
                          ) : null}
                        </button>
                        {snoozeOpen && onSnoozePreset ? (
                          <div className="fmail-more-submenu" role="group" aria-label="选择延后时间">
                            {message.triageState === 'snoozed' ? (
                              <button
                                type="button"
                                role="menuitem"
                                className="fmail-more-option"
                                onClick={() => {
                                  setSnoozeOpen(false);
                                  setMoreOpen(false);
                                  onUpdateTriage(message, 'open');
                                }}
                              >
                                <span>取消延后（恢复收件箱）</span>
                              </button>
                            ) : null}
                            {buildSnoozePresets().map((preset) => (
                              <button
                                key={preset.key}
                                type="button"
                                role="menuitem"
                                className="fmail-more-option"
                                onClick={() => {
                                  setSnoozeOpen(false);
                                  setMoreOpen(false);
                                  onSnoozePreset(message, preset.iso);
                                }}
                              >
                                <span>{preset.label}</span>
                              </button>
                            ))}
                          </div>
                        ) : null}
                        <button
                          type="button"
                          role="menuitem"
                          className="fmail-more-option"
                          disabled={triageBusy || disableWriteActions}
                          onClick={() => {
                            setMoreOpen(false);
                            onUpdateTriage(message, message.triageState === 'archived' ? 'open' : 'archived');
                          }}
                        >
                          <IconArchive size={13} />
                          <span>{message.triageState === 'archived' ? '取消归档' : '归档'}</span>
                        </button>
                      </>
                    ) : null}
                    {!isSpam && !isUnknown && message.direction === 'outbound' && supportsRecall && store ? (
                      <button
                        type="button"
                        role="menuitem"
                        className="fmail-more-option"
                        disabled={message.recall?.state === 'recalled'}
                        onClick={() => {
                          setMoreOpen(false);
                          if (onRequestRecall) onRequestRecall(message);
                          else setRecallOpen(true);
                        }}
                      >
                        <IconUndoRecall size={13} />
                        <span>{message.recall?.state === 'recall_unverified' ? '核验撤回结果' : '撤回邮件'}</span>
                      </button>
                    ) : null}
                    {!isSpam && !isUnknown && onCreateTodo ? (
                      <button
                        type="button"
                        role="menuitem"
                        className="fmail-more-option"
                        onClick={() => {
                          setMoreOpen(false);
                          onCreateTodo(message);
                        }}
                      >
                        <IconListPlus size={13} />
                        <span>转待办</span>
                      </button>
                    ) : null}
                    {!isSpam && !isUnknown && onCreateKnowledge ? (
                      <button
                        type="button"
                        role="menuitem"
                        className="fmail-more-option"
                        onClick={() => {
                          setMoreOpen(false);
                          onCreateKnowledge(message);
                        }}
                      >
                        <IconBookmark size={13} />
                        <span>沉淀知识</span>
                      </button>
                    ) : null}
                    {!isSpam && !isUnknown && message.direction === 'outbound' && onCreateCommitment ? (
                      <button
                        type="button"
                        role="menuitem"
                        className="fmail-more-option"
                        onClick={() => {
                          setMoreOpen(false);
                          onCreateCommitment(message);
                        }}
                      >
                        <IconTrackReceipt size={13} />
                        <span>追踪回执</span>
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
          <div className="fmail-reader-nav" aria-label="邮件步进">
            {onPrev || onNext ? (
              <>
                {typeof positionIndex === 'number' && typeof positionTotal === 'number' && positionTotal > 0 ? (
                  <span className="fmail-wb-item-meta" data-testid="fmail-reader-pos">{positionIndex} / {positionTotal}</span>
                ) : null}
                <button
                  type="button"
                  className="fmail-btn fmail-btn-icon fmail-btn-toolbar"
                  aria-label="上一封"
                  title="上一封（k）"
                  disabled={!hasPrev}
                  onClick={onPrev}
                >
                  <IconChevronUp size={14} />
                </button>
                <button
                  type="button"
                  className="fmail-btn fmail-btn-icon fmail-btn-toolbar"
                  aria-label="下一封"
                  title="下一封（j）"
                  disabled={!hasNext}
                  onClick={onNext}
                >
                  <IconChevronDown size={14} />
                </button>
              </>
            ) : null}
          </div>
        </div>
        <h2 className="fmail-reader-subject">
          {isImportantPriority(message.priority) ? (
            <>
              <span className="fmail-prio-badge" data-prio={message.priority}>{formatPriorityLabel(message.priority)}</span>
              {' '}
            </>
          ) : null}
          {message.subject || '（无主题）'}
          {message.replied ? (
            <>
              {' '}
              <span className="fmail-badge" data-tone="ok">已回复</span>
            </>
          ) : null}
          {message.triageState === 'snoozed' ? (
            <>
              {' '}
              <span className="fmail-badge" data-tone="warn" data-testid="fmail-reader-snooze-badge">
                {message.snoozeUntil ? `已延后至 ${formatReceivedAt(message.snoozeUntil)}` : '已延后'}
              </span>
            </>
          ) : null}
          {message.triageState === 'archived' ? (
            <>
              {' '}
              <span className="fmail-badge" data-testid="fmail-reader-archived-badge">已归档</span>
            </>
          ) : null}
          {message.triageState === 'done' ? (
            <>
              {' '}
              <span className="fmail-badge" data-tone="ok">已完成</span>
            </>
          ) : null}
          {message.recall && RECALL_BADGE_MAP[message.recall.state] ? (
            <>
              {' '}
              <span
                className="fmail-badge"
                data-tone={RECALL_BADGE_MAP[message.recall.state].tone}
                data-testid="fmail-reader-recall-badge"
              >
                {RECALL_BADGE_MAP[message.recall.state].label}
              </span>
            </>
          ) : null}
        </h2>

        <MailContactHeader
          messageId={message.id}
          fromName={message.from.name}
          fromEmail={message.from.email}
          toList={toList}
          ccList={ccList}
          receivedLabel={receivedLabel}
          senderDomain={!isSpam ? senderDomain : null}
          onCopyEmail={onCopyEmail}
        />

        {(() => {
          const showInsight = Boolean(briefingInsight?.available && !isSpam && !isUnknown);
          const visibleEntities = entities.filter((entity) => (
            entity.kind === 'dop_req' ? peerAvailability.dop : peerAvailability.gitee
          ));
          const showEntities = !isSpam && !isUnknown && (visibleEntities.length > 0 || Boolean(activeEntity));
          const showLinkedTodos = !isSpam && !isUnknown && !disableWriteActions && Boolean(onConfirmLinkedTodos) && linkedTodos.length > 0;
          if (!showInsight && !showEntities && !showLinkedTodos) return null;
          return (
            <div className="fmail-context-strip" data-testid="fmail-reader-context-strip">
              {showLinkedTodos ? (
                <div className="fmail-linked-todos-row">
                  <button
                    type="button"
                    className="fmail-btn fmail-btn-compact"
                    data-testid="fmail-linked-todos-trigger"
                    onClick={() => {
                      setLinkedDialogMode('manual');
                      setLinkedDialogOpen(true);
                    }}
                  >
                    <IconListPlus size={12} />
                    <span>关联待办（{linkedTodos.length}）</span>
                  </button>
                </div>
              ) : null}
              {showInsight && briefingInsight ? (
                <div className="fmail-insight-card" data-testid="fmail-reader-insight-card">
                  <div className="fmail-wb-item-head">
                    <div className="fmail-batch-actions">
                      <span className="fmail-prio-badge" data-prio={briefingInsight.level ?? 'P2'}>{formatPriorityLabel(briefingInsight.level ?? 'P2')}</span>
                      <strong>晨报摘要（{briefingInsight.reportDate}{(briefingInsight.batchSeq ?? 1) > 1 ? ` 第 ${briefingInsight.batchSeq} 批` : ''}）</strong>
                      {briefingInsight.hasRisk ? <span className="fmail-badge" data-tone="danger">风险</span> : null}
                      {briefingInsight.hasGap ? <span className="fmail-badge" data-tone="warn">待跟进</span> : null}
                      {!insightExpanded && briefingInsight.summary ? (
                        <span className="fmail-wb-item-meta fmail-insight-inline-summary" title={briefingInsight.summary}>
                          {briefingInsight.summary}
                        </span>
                      ) : null}
                    </div>
                    <div className="fmail-batch-actions">
                      <button
                        type="button"
                        className="fmail-inline-link"
                        aria-expanded={insightExpanded}
                        onClick={() => setInsightExpanded((prev) => !prev)}
                      >
                        {insightExpanded ? '收起' : '展开详情'}
                      </button>
                      {onOpenBriefing ? (
                        <button type="button" className="fmail-inline-link" onClick={onOpenBriefing}>
                          查看完整晨报
                        </button>
                      ) : null}
                    </div>
                  </div>
                  {insightExpanded ? (
                    <div>
                      {briefingInsight.summary ? <p>{briefingInsight.summary}</p> : null}
                      {briefingInsight.risk ? <p>风险提示：{briefingInsight.risk}</p> : null}
                      {(briefingInsight.evidenceGaps?.length ?? 0) > 0 ? (
                        <p>缺口：{briefingInsight.evidenceGaps?.join('；')}</p>
                      ) : null}
                      {(briefingInsight.deadlines?.length ?? 0) > 0 ? (
                        <p>提取截止日：{briefingInsight.deadlines?.join('、')}</p>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : null}
              {showEntities ? (
                <div className="fmail-entity-shelf" data-testid="fmail-entity-shelf">
                  <div className="fmail-entity-row">
                    {visibleEntities.map((entity) => (
                      <button
                        key={`${entity.kind}:${entity.value}`}
                        type="button"
                        className="fmail-entity-pill"
                        disabled={!onLookupEntity}
                        title={onLookupEntity ? '点击发起单次只读查询' : '本机只读模式下暂不支持外部协同查询'}
                        onClick={async () => {
                          if (!onLookupEntity) return;
                          const seq = ++entityReqSeqRef.current;
                          setActiveEntity({ entity, loading: true, data: null });
                          const data = await onLookupEntity(entity);
                          if (seq !== entityReqSeqRef.current) return;
                          setActiveEntity({ entity, loading: false, data });
                        }}
                      >
                        {entity.kind === 'dop_req' ? `查看 DOP：${entity.value}` : `查看 Gitee：${entity.value}`}
                      </button>
                    ))}
                    {entitiesTruncated ? <span className="fmail-wb-item-meta">仅检查了前段，未列出全部</span> : null}
                  </div>
                  {activeEntity ? (
                    <div className="fmail-entity-popover" role="region" aria-label="协同只读查询结果">
                      <div className="fmail-wb-item-head">
                        <strong>{activeEntity.entity.value}</strong>
                        <button type="button" className="fmail-inline-link" onClick={() => setActiveEntity(null)}>关闭</button>
                      </div>
                      {activeEntity.loading ? (
                        <span>查询中…</span>
                      ) : activeEntity.data ? (
                        <>
                          <span>标题：{String(activeEntity.data.title ?? '未提供')}</span>
                          <span>状态：{String(activeEntity.data.status ?? '未提供')}</span>
                          {activeEntity.data.owner ? <span>负责人：{String(activeEntity.data.owner)}</span> : null}
                          {Array.isArray(activeEntity.data.partialErrors) && activeEntity.data.partialErrors.length > 0 ? (
                            <span>结果不完整：{activeEntity.data.partialErrors.map(String).join('；')}</span>
                          ) : null}
                          <div className="fmail-batch-actions">
                            {onInsertEntityFactDraft ? (
                              <button
                                type="button"
                                className="fmail-btn fmail-btn-compact"
                                onClick={() => {
                                  const lines = [
                                    `引用协同对象：${activeEntity.entity.value}`,
                                    `标题：${String(activeEntity.data?.title ?? '未提供')}`,
                                    `状态：${String(activeEntity.data?.status ?? '未提供')}`,
                                  ];
                                  onInsertEntityFactDraft(message, lines.join('\n'));
                                }}
                              >
                                带入回复草稿
                              </button>
                            ) : null}
                            {activeEntity.entity.kind === 'dop_req' && onOpenPeerPanel ? (
                              <button
                                type="button"
                                className="fmail-btn fmail-btn-compact"
                                onClick={() => onOpenPeerPanel('forge-devops-workbench')}
                              >
                                在 DOP 工作台查看
                              </button>
                            ) : null}
                          </div>
                        </>
                      ) : (
                        <span>未查询到匹配记录或协同服务暂不可用。</span>
                      )}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          );
        })()}

        {undoVisible && onUndoTriage ? (
          <div className="fmail-undo-bar" role="status" data-testid="fmail-triage-undo-bar">
            <span>{undoLabel}</span>
            <button type="button" className="fmail-btn fmail-btn-compact" onClick={() => onUndoTriage(message)}>
              撤销（15 秒）
            </button>
          </div>
        ) : null}

        {threadItems.length > 1 && onSelectThreadMessage ? (
          <div className="fmail-thread-panel">
            <button
              type="button"
              className="fmail-thread-strip"
              aria-expanded={threadExpanded}
              onClick={() => setThreadExpanded((prev) => !prev)}
            >
              <IconThread size={13} />
              <span>{threadExpanded ? '收起往来线索' : `往来线索 共 ${threadItems.length} 封（早期往来 ${threadItems.length - 1} 封），点击展开`}</span>
            </button>
            {threadExpanded ? (
              <ul className="fmail-thread-list" role="list">
                {threadItems.map((entry) => (
                  <li key={entry.id}>
                    <button
                      type="button"
                      className="fmail-thread-row fmail-thread-row-rich"
                      data-active={entry.id === message.id ? 'true' : 'false'}
                      onClick={() => onSelectThreadMessage(entry.id)}
                    >
                      <AvatarBadge
                        name={entry.from.name || entry.from.email}
                        seed={entry.from.email || entry.from.name}
                        className="fmail-thread-avatar"
                        size={26}
                      />
                      <div className="fmail-thread-main">
                        <div className="fmail-thread-head">
                          <span className="fmail-thread-sender">
                            <span className="fmail-badge">{entry.direction === 'outbound' ? '发件' : '来信'}</span>{' '}
                            {isImportantPriority(entry.priority) ? (
                              <>
                                <span className="fmail-prio-badge" data-prio={entry.priority}>{formatPriorityLabel(entry.priority)}</span>{' '}
                              </>
                            ) : null}
                            {entry.from.name || entry.from.email || '未知发件人'}
                          </span>
                          <span className="fmail-list-time">{formatReceivedAt(entry.receivedAt)}</span>
                        </div>
                        <span className="fmail-thread-subject">{entry.subject || '（无主题）'}</span>
                        {entry.snippet ? <span className="fmail-thread-snippet">{entry.snippet}</span> : null}
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}

        {isSpam ? (
          <div className="fmail-spam-alert" role="alert" data-testid="fmail-spam-warning-banner">
            <IconAlertTriangle size={15} className="fmail-spam-alert-icon" />
            <span>高风险垃圾邮件：已全面禁用正文交互、图片加载、链接点击及附件访问，请勿轻信内容或透露密码/验证码。</span>
          </div>
        ) : null}
        {isUnknown ? (
          <div className="fmail-banner">此邮件尚未完成垃圾邮件判级，请谨慎确认发件人后再回复或转发。</div>
        ) : null}
      </div>

      {showAllAttachmentsBar ? (
        <div className="fmail-reader-attachments-below">
          <div
            className="fmail-attachments-bar"
            data-spam-locked={isSpam ? 'true' : 'false'}
            data-expanded={attachmentsExpanded ? 'true' : 'false'}
            aria-label="附件列表"
          >
            <div className="fmail-attachments-head">
              <button
                type="button"
                className="fmail-attachments-toggle"
                data-testid="fmail-attachments-toggle-btn"
                aria-expanded={attachmentsExpanded}
                onClick={() => setAttachmentsExpanded((prev) => !prev)}
              >
                {attachmentsExpanded ? <IconChevronUp size={13} /> : <IconChevronDown size={13} />}
                <IconPaperclip size={13} />
                <span className="fmail-attachments-title">
                  {attachments.length > 0 ? `附件（${attachments.length}）` : '附件'}
                </span>
                {totalAttachmentSizeLabel ? (
                  <span className="fmail-attachment-meta">{totalAttachmentSizeLabel}</span>
                ) : null}
                {isSpam ? (
                  <span className="fmail-badge fmail-attachment-status" data-tone="danger">已锁定</span>
                ) : downloadingAttachmentCount > 0 ? (
                  <span className="fmail-attachment-progress" role="status">下载中 {downloadingAttachmentCount}</span>
                ) : failedAttachmentCount > 0 ? (
                  <span className="fmail-badge fmail-attachment-status" data-tone="danger">{failedAttachmentCount} 个失败</span>
                ) : remoteDeletedAttachmentCount > 0 ? (
                  <span className="fmail-badge fmail-attachment-status" data-tone="warn">{remoteDeletedAttachmentCount} 个云端已删除</span>
                ) : allAttachmentsLocalReady ? (
                  <span className="fmail-badge fmail-attachment-status" data-tone="ok">已就绪</span>
                ) : null}
                <span className="fmail-attachments-toggle-cue">{attachmentsExpanded ? '收起' : '展开'}</span>
              </button>
              <div className="fmail-attachments-head-actions">
                {isSpam ? (
                  <span className="fmail-attachment-hint fmail-attachment-hint-danger">垃圾邮件已禁止预览与下载所有附件</span>
                ) : isUnknown ? (
                  <span className="fmail-attachment-hint">此邮件尚未完成安全判级，暂禁止预览与下载附件</span>
                ) : null}
                {firstPreviewableAtt ? (
                  <button
                    type="button"
                    className="fmail-btn fmail-btn-compact"
                    data-testid="fmail-attachments-preview-all-btn"
                    onClick={() => {
                      if (onRequestPreviewAttachment) onRequestPreviewAttachment(message.id, firstPreviewableAtt);
                      else setLightboxAttachment(firstPreviewableAtt);
                    }}
                  >
                    <IconEye size={12} />
                    <span>预览全部</span>
                  </button>
                ) : null}
                {canArchiveAll ? (
                  <button
                    type="button"
                    className="fmail-btn fmail-btn-compact"
                    data-testid="fmail-attachments-zip-btn"
                    disabled={archivingAll}
                    onClick={async () => {
                      if (archivingAll) return;
                      setArchivingAll(true);
                      try {
                        const out = await downloadAttachmentsArchive({
                          messageId: message.id,
                          attachmentIds: archiveEligibleAttachments.map((a) => a.id),
                          suggestedName: message.subject ? `${message.subject.slice(0, 40)}-打包.zip` : '邮件附件打包.zip',
                        });
                        if (!out.ok) {
                          onNotify?.(out.message);
                          void refreshAttachmentsCache();
                        } else {
                          onNotify?.(`已打包下载 ${archiveEligibleAttachments.length} 个附件`);
                        }
                      } finally {
                        setArchivingAll(false);
                      }
                    }}
                  >
                    <IconArchive size={12} />
                    <span>
                      {archivingAll
                        ? '正在打包…'
                        : (() => {
                          const total = archiveEligibleAttachments.reduce((s, a) => s + (Number.isFinite(Number(a.byteSize)) ? Number(a.byteSize) : 0), 0);
                          const lbl = formatByteSize(total);
                          return `打包下载（${archiveEligibleAttachments.length}）${lbl ? ` · ${lbl}` : ''}`;
                        })()}
                    </span>
                  </button>
                ) : null}
              </div>
            </div>
            {attachmentsExpanded ? (
              <>
                {!isSpam && !isUnknown ? (
                  <span className="fmail-attachment-hint fmail-attachments-subhint">
                    {!supportsAttachmentDownload
                      ? (readOnly
                        ? (allAttachmentsLocalReady
                          ? '本机只读模式：以下附件已缓存在本机，可直接预览与打开'
                          : readyAttachmentCount > 0
                            ? '本机只读模式：已缓存本机的附件可直接预览与打开；未缓存附件需重新验证邮箱后下载'
                            : '本机只读模式：以下附件尚未缓存到本机，请重新验证邮箱后下载')
                        : (allAttachmentsLocalReady
                          ? '以下附件已缓存在本机，可直接预览与打开'
                          : readyAttachmentCount > 0
                            ? '已缓存本机的附件可直接预览与打开；未缓存附件需邮箱下载通道恢复后获取'
                            : '当前网络或邮箱通道暂不可用，请点击顶部刷新重试'))
                      : '正常附件会自动缓存到本机，预览与打开仅读取本机副本'}
                  </span>
                ) : null}
                <div className="fmail-attachments-list">
              {attachments.length > 0 ? (
                attachments.map((att) => {
                  const sizeLabel = formatByteSize(att.byteSize);
                  const previewInfo = classifyAttachmentPreview(att);
                  const cache = att.cache ?? null;
                  const cacheStatus = cache?.status ?? 'pending';
                  const isDownloadingLocal = cacheStatus === 'downloading';
                  const isReady = cacheStatus === 'ready';
                  const isFailed = cacheStatus === 'failed';
                  const isRemoteDeletedAtt = isFailed && cache?.errorCode === 'NOT_FOUND';
                  const isFailedUnready = isFailed && !isReady && !isRemoteDeletedAtt;
                  const nativeAvailable = supportsNativeFileActions || cache?.nativeActionsAvailable === true;
                  const exceedsLimit = previewInfo.reason === 'exceeds_download_limit';
                  const canAct = (isReady || supportsAttachmentDownload) && !isSpam && !isUnknown && !exceedsLimit && !isRemoteDeletedAtt;
                  const canPreview = canAct && !isFailedUnready && previewInfo.previewable;
                  const isBusy = downloadingAttId === att.id;
                  const pct = isDownloadingLocal && cache?.totalBytes && cache.totalBytes > 0
                    ? Math.min(99, Math.max(0, Math.round((cache.receivedBytes / cache.totalBytes) * 100)))
                    : null;
                  const progressLabel = pct !== null
                    ? `下载中 ${pct}%`
                    : (cache?.receivedBytes ? `下载中 ${formatByteSize(cache.receivedBytes)}` : '下载中…');
                  const downloadTitle = exceedsLimit
                    ? '超过 2 GB 暂不支持下载'
                    : previewInfo.reason === 'too_large_for_preview'
                      ? '文件较大，请保存到本机或用系统默认应用打开'
                      : previewInfo.reason === 'unsupported_type'
                        ? '当前格式暂仅支持打开或另存为'
                        : undefined;
                  const updateCache = (nextCache: MailAttachmentCacheState | null) => {
                    if (!nextCache) return;
                    setCacheOverrides((prev) => {
                      const next = new Map(prev);
                      next.set(att.id, nextCache);
                      return next;
                    });
                  };
                  return (
                    <span
                      key={att.id}
                      className="fmail-attachment-chip"
                      data-disabled={canAct ? 'false' : 'true'}
                      data-cache-status={cacheStatus}
                      title={downloadTitle ? `${att.fileName} · ${downloadTitle}` : att.fileName}
                    >
                      <IconPaperclip size={12} />
                      <span className="fmail-attachment-name">{att.fileName}</span>
                      {sizeLabel ? <span className="fmail-attachment-meta">{sizeLabel}</span> : null}
                      {att.kind === 'inline' ? <span className="fmail-badge">内联</span> : null}
                      {att.kind === 'trs' ? <span className="fmail-badge">超大</span> : null}
                      {isReady ? <span className="fmail-badge fmail-attachment-status" data-tone="ok">已就绪</span> : null}
                      {isDownloadingLocal ? (
                        <span className="fmail-attachment-progress" role="status">{progressLabel}</span>
                      ) : null}
                      {isRemoteDeletedAtt ? (
                        <span
                          className="fmail-badge fmail-attachment-status"
                          data-tone="warn"
                          title="原邮件已从云端删除且本机未缓存，无法再从服务器下载"
                        >
                          云端已删除
                        </span>
                      ) : isFailed ? (
                        <span
                          className="fmail-badge fmail-attachment-status"
                          data-tone="danger"
                          title={
                            cache?.errorCode === 'INVALID_INPUT'
                              ? '文件超出单文件大小上限或受安全策略限制'
                              : cache?.errorCode === 'SESSION_EXPIRED'
                                ? '邮箱会话已过期，重新验证后可重试下载'
                                : '下载暂未成功，请点击重试'
                          }
                        >
                          下载失败
                        </span>
                      ) : null}
                      {exceedsLimit ? (
                        <span className="fmail-attachment-meta" title="当前单文件上限为 2 GB">超 2 GB 暂不支持下载</span>
                      ) : null}
                      {canAct && isDownloadingLocal ? (
                        <button
                          type="button"
                          className="fmail-inline-link fmail-wb-card-title-row"
                          onClick={async () => {
                            const out = await cancelAttachmentDownload({ store, messageId: message.id, attachmentId: att.id });
                            if (!out.ok) onNotify?.(out.message);
                            else updateCache(out.cache);
                          }}
                        >
                          <IconX size={12} />
                          <span>取消</span>
                        </button>
                      ) : null}
                      {canAct && !isDownloadingLocal && !isRemoteDeletedAtt && (isFailed || (cache?.manualRequired && !isReady)) ? (
                        <button
                          type="button"
                          className="fmail-inline-link fmail-wb-card-title-row"
                          disabled={isBusy}
                          onClick={async () => {
                            const out = await prepareAttachmentDownload({ store, messageId: message.id, attachmentId: att.id });
                            if (!out.ok) {
                              onNotify?.(out.message);
                              void refreshAttachmentsCache();
                            } else {
                              updateCache(out.cache);
                            }
                          }}
                        >
                          <IconDownload size={12} />
                          <span>{isFailed ? '重试' : '下载到本机'}</span>
                        </button>
                      ) : null}
                      {canPreview ? (
                        <button
                          type="button"
                          className="fmail-inline-link fmail-wb-card-title-row"
                          onClick={() => {
                            if (onRequestPreviewAttachment) onRequestPreviewAttachment(message.id, att);
                            else setLightboxAttachment(att);
                          }}
                        >
                          <IconEye size={12} />
                          <span>预览</span>
                        </button>
                      ) : null}
                      {canAct && !isDownloadingLocal && !isFailedUnready && nativeAvailable ? (
                        <>
                          <button
                            type="button"
                            className="fmail-inline-link fmail-wb-card-title-row"
                            disabled={isBusy}
                            onClick={async () => {
                              if (downloadingAttId) return;
                              if (cache?.dangerousOpen) {
                                setPendingDangerOpenAtt(att);
                                return;
                              }
                              setDownloadingAttId(att.id);
                              try {
                                const outcome = await performAttachmentAction({
                                  store,
                                  messageId: message.id,
                                  attachmentId: att.id,
                                  action: 'open',
                                });
                                if (!outcome.ok) {
                                  if (outcome.reason === 'dangerous-confirm') {
                                    setPendingDangerOpenAtt(att);
                                  } else {
                                    onNotify?.(outcome.message);
                                    void refreshAttachmentsCache();
                                  }
                                }
                              } finally {
                                setDownloadingAttId(null);
                              }
                            }}
                          >
                            <IconExternalLink size={12} />
                            <span>打开</span>
                          </button>
                          <button
                            type="button"
                            className="fmail-inline-link fmail-wb-card-title-row"
                            disabled={isBusy}
                            onClick={async () => {
                              if (downloadingAttId) return;
                              setDownloadingAttId(att.id);
                              try {
                                const outcome = await performAttachmentAction({
                                  store,
                                  messageId: message.id,
                                  attachmentId: att.id,
                                  action: 'reveal',
                                });
                                if (!outcome.ok) {
                                  onNotify?.(outcome.message);
                                  void refreshAttachmentsCache();
                                }
                              } finally {
                                setDownloadingAttId(null);
                              }
                            }}
                          >
                            <IconFolder size={12} />
                            <span>定位</span>
                          </button>
                        </>
                      ) : null}
                      {canAct && !isDownloadingLocal && !isFailedUnready ? (
                        <button
                          type="button"
                          className="fmail-inline-link fmail-wb-card-title-row"
                          disabled={isBusy}
                          title={downloadTitle}
                          onClick={async () => {
                            if (downloadingAttId) return;
                            setDownloadingAttId(att.id);
                            try {
                              if (nativeAvailable) {
                                const outcome = await performAttachmentAction({
                                  store,
                                  messageId: message.id,
                                  attachmentId: att.id,
                                  action: 'save-as',
                                });
                                if (!outcome.ok) {
                                  onNotify?.(outcome.message);
                                  void refreshAttachmentsCache();
                                } else if (!outcome.cancelled) {
                                  onNotify?.('附件已保存到本机');
                                }
                              } else {
                                const outcome = await downloadAttachmentSafely({ messageId: message.id, attachment: att });
                                if (!outcome.ok) {
                                  onNotify?.(outcome.message);
                                  void refreshAttachmentsCache();
                                }
                              }
                            } finally {
                              setDownloadingAttId(null);
                            }
                          }}
                        >
                          <IconDownload size={12} />
                          <span>{isBusy ? '处理中…' : (nativeAvailable ? '另存为' : '下载')}</span>
                        </button>
                      ) : null}
                    </span>
                  );
                })
              ) : (
                <span className="fmail-attachment-meta">此邮件包含附件</span>
              )}
            </div>
            {pendingDangerOpenAtt ? (
              <div className="fmail-attachment-danger-confirm" role="alert" data-testid="fmail-danger-open-confirm">
                <span>「{pendingDangerOpenAtt.fileName}」为可执行程序或脚本文件，打开后可能运行代码。请确认来源可信后再继续。</span>
                <div className="fmail-settings-actions">
                  <button
                    type="button"
                    className="fmail-btn fmail-btn-compact"
                    data-variant="danger"
                    disabled={downloadingAttId === pendingDangerOpenAtt.id}
                    onClick={async () => {
                      const target = pendingDangerOpenAtt;
                      setDownloadingAttId(target.id);
                      try {
                        const outcome = await performAttachmentAction({
                          store,
                          messageId: message.id,
                          attachmentId: target.id,
                          action: 'open',
                          confirmDangerous: true,
                        });
                        if (!outcome.ok) {
                          onNotify?.(outcome.message);
                          void refreshAttachmentsCache();
                          if (outcome.code === 'NOT_FOUND') setPendingDangerOpenAtt(null);
                        } else {
                          setPendingDangerOpenAtt(null);
                        }
                      } finally {
                        setDownloadingAttId(null);
                      }
                    }}
                  >
                    确认打开
                  </button>
                  <button
                    type="button"
                    className="fmail-btn fmail-btn-compact"
                    onClick={() => setPendingDangerOpenAtt(null)}
                  >
                    取消
                  </button>
                </div>
              </div>
            ) : null}
              </>
            ) : null}
          </div>
        </div>
      ) : null}

      <div className="fmail-reader-body" data-spam-locked={isSpam ? 'true' : 'false'}>
        {message.bodyUnavailableReason === 'remote_deleted' ? (
          <div className="fmail-reader-utility-bar" role="status" data-testid="fmail-remote-deleted-bar">
            <span>该邮件在云端已删除或移动，本机未缓存完整正文，当前仅展示已缓存的邮件摘要。</span>
          </div>
        ) : message.bodyUnavailableReason === 'offline_uncached' ? (
          <div className="fmail-reader-utility-bar" role="status" data-testid="fmail-offline-uncached-bar">
            <span>当前处于本机只读模式，该邮件尚未缓存完整正文，当前仅展示已缓存摘要；重新验证邮箱后可加载全文。</span>
          </div>
        ) : null}
        {message.bodyView.kind === 'html' ? (
          <>
            {!isSpam && !isUnknown && readOnly && remoteImgUrls.length > 0 ? (
              <div className="fmail-reader-utility-bar" role="status" data-testid="fmail-remote-image-bar">
                <div className="fmail-security-bar-main">
                  <IconImage size={13} className="fmail-security-shield" />
                  <span className="fmail-security-summary">本机只读模式下已暂停加载外部图片，重新验证邮箱后可查看。</span>
                </div>
              </div>
            ) : !isSpam && (hasPendingRemoteImages || loadingRemoteImages || hasFailedRemoteImages) ? (
              <div className="fmail-reader-utility-bar" data-testid="fmail-remote-image-bar">
                <div className="fmail-security-bar-main">
                  <IconImage size={13} className="fmail-security-shield" />
                  <span className="fmail-security-summary">
                    {loadingRemoteImages
                      ? '正在加载外部图片…'
                      : hasFailedRemoteImages
                        ? `${failedRemoteImgUrls.size} 张外部图片加载失败`
                        : `已暂缓加载 ${remoteImgUrls.length} 张外部图片以保护隐私`}
                  </span>
                </div>
                <div className="fmail-reader-utility-actions">
                  {hasPendingRemoteImages ? (
                    <>
                      <button
                        type="button"
                        className="fmail-btn fmail-btn-compact"
                        data-variant="accent"
                        onClick={() => setShowRemoteImages(true)}
                      >
                        显示外部图片
                      </button>
                      {senderEmail && onTrustImageSender ? (
                        <button
                          type="button"
                          className="fmail-inline-link"
                          onClick={() => {
                            onTrustImageSender(senderEmail);
                            setShowRemoteImages(true);
                          }}
                        >
                          始终信任此发件人
                        </button>
                      ) : null}
                    </>
                  ) : hasFailedRemoteImages ? (
                    <button
                      type="button"
                      className="fmail-btn fmail-btn-compact"
                      onClick={() => setRemoteRetryToken((n) => n + 1)}
                    >
                      重试
                    </button>
                  ) : null}
                </div>
              </div>
            ) : null}
            {!isSpam && (inlineAttIds.length > 24 || remoteImgUrls.length > 24) ? (
              <div className="fmail-reader-utility-bar" role="status">
                <span>该邮件图片较多，出于性能保护仅自动加载前 24 张内联图与前 24 张外部图。</span>
              </div>
            ) : null}
            <div className="fmail-reader-stage" data-host-theme={hostTheme} data-paper={effectivePaper} data-spam-locked={isSpam ? 'true' : 'false'}>
              <iframe
                className="fmail-reader-iframe"
                title={message.subject || '邮件正文'}
                sandbox={isSpam ? '' : 'allow-popups allow-popups-to-escape-sandbox'}
                srcDoc={applyPaperMode(hydratedHtml, effectivePaper)}
                referrerPolicy="no-referrer"
              />
            </div>
          </>
        ) : (
          <div className="fmail-reader-stage" data-host-theme={hostTheme} data-paper={effectivePaper} data-spam-locked={isSpam ? 'true' : 'false'}>
            <pre className="fmail-reader-text">{message.bodyView.text}</pre>
          </div>
        )}
      </div>

      {!isSpam && !isUnknown && !disableWriteActions && onQuickReplyDraft ? (
        <form
          className="fmail-quick-reply-bar"
          data-testid="fmail-quick-reply-bar"
          onSubmit={(e) => {
            e.preventDefault();
            const trimmed = quickReplyText.trim();
            if (!trimmed || quickReplyBusy) return;
            setQuickReplyBusy(true);
            void Promise.resolve(onQuickReplyDraft(message, trimmed))
              .then((result) => {
                if (result !== false && activeMessageIdRef.current === message.id) setQuickReplyText('');
              })
              .catch(() => {
                // Keep user-entered draft text intact when opening the draft fails.
              })
              .finally(() => {
                if (activeMessageIdRef.current === message.id) setQuickReplyBusy(false);
              });
          }}
        >
          <input
            type="text"
            className="fmail-quick-reply-input"
            aria-label="快速回复草稿输入"
            placeholder={`快速回复 ${message.from.name || message.from.email || '发件人'}（仅存草稿）…`}
            value={quickReplyText}
            disabled={quickReplyBusy}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && ((e.nativeEvent as KeyboardEvent | undefined)?.isComposing || e.keyCode === 229)) {
                e.preventDefault();
              }
            }}
            onChange={(e) => setQuickReplyText(e.target.value)}
          />
          <button
            type="submit"
            className="fmail-btn fmail-btn-compact"
            data-variant="accent"
            disabled={quickReplyBusy}
            onClick={(e) => {
              if (!quickReplyText.trim()) {
                e.preventDefault();
                onReply('reply', message);
              }
            }}
          >
            {quickReplyBusy ? '打开草稿中…' : '打开回复草稿'}
          </button>
        </form>
      ) : null}

      {!onRequestPreviewAttachment && !isSpam && !isUnknown && lightboxAttachment && (lightboxAttachment.cache?.status === 'ready' || supportsAttachmentDownload) ? (
        <AttachmentLightbox
          store={store}
          messageId={message.id}
          attachment={lightboxAttachment}
          attachments={attachments}
          onSelectAttachment={(nextAtt) => setLightboxAttachment(nextAtt)}
          supportsAttachmentDownload={supportsAttachmentDownload}
          supportsNativeFileActions={supportsNativeFileActions}
          hostTheme={hostTheme}
          onNotify={onNotify}
          onCacheStale={() => { void refreshAttachmentsCache(); }}
          onCacheRefreshed={() => { void refreshAttachmentsCache(); }}
          onClose={() => setLightboxAttachment(null)}
        />
      ) : null}

      {!onRequestRecall && supportsRecall && store && onRecallUpdated ? (
        <RecallModal
          open={recallOpen}
          message={message}
          store={store}
          onClose={() => setRecallOpen(false)}
          onRecallUpdated={(recall) => onRecallUpdated(recall)}
        />
      ) : null}

      {onConfirmLinkedTodos ? (
        <LinkedActionsDialog
          open={linkedDialogOpen && !isSpam && !isUnknown && !disableWriteActions && linkedTodos.length > 0}
          message={message}
          todos={linkedTodos}
          mode={linkedDialogMode}
          onMarkMailOnly={onUpdateTriage ? (() => onUpdateTriage(message, 'done')) : undefined}
          onCancel={() => setLinkedDialogOpen(false)}
          onConfirm={onConfirmLinkedTodos}
        />
      ) : null}
    </>
  );
}
