import { composeHtmlToPlainText } from './compose-helpers.ts';
import { resolveMailAccess, type MailStoreSnapshot } from './types.ts';

export const MAIL_RESOURCE_PROTOCOL = 'mail';
export const MAIL_SUMMARY_RESOURCE_URI = 'dsh-resource://mail/summary';
const MAIL_RESOURCE_PREFIX = `dsh-resource://${MAIL_RESOURCE_PROTOCOL}/`;
const MAX_RESOURCE_SEGMENT_LENGTH = 128;
const CONTROL_OR_SPACE_RE = /[\u0000-\u001f\u007f\s]/u;
const ENCODED_SLASH_RE = /%(?:2f|5c)/iu;
const ALLOWED_PATH_KINDS = new Set(['message', 'thread', 'attachments']);

export type ParsedMailResourceUri =
  | { readonly kind: 'message'; readonly messageId: string }
  | { readonly kind: 'thread'; readonly messageId: string }
  | { readonly kind: 'attachments'; readonly messageId: string }
  | { readonly kind: 'summary' };

export interface MailResourceAddress {
  readonly name: string;
  readonly email: string;
}

export interface MailMessageResourceValue {
  readonly kind: 'message';
  readonly uri: string;
  readonly id: string;
  readonly folderId: string;
  readonly folderName: string | null;
  readonly spamState: 'clean' | 'spam' | 'unknown';
  readonly direction: 'inbound' | 'outbound';
  readonly isRead: boolean;
  readonly from: MailResourceAddress;
  readonly to: readonly MailResourceAddress[];
  readonly cc: readonly MailResourceAddress[];
  readonly subject: string;
  readonly receivedAt: string;
  readonly snippet: string;
  readonly bodyText: string;
  readonly bodyHydrated: boolean;
  readonly bodyUnavailableReason: string | null;
  readonly hasAttachment: boolean;
  readonly attachmentCount: number;
  readonly priority: 'P0' | 'P1' | 'P2';
  readonly prioritySource: string;
  readonly triageState: string;
  readonly snoozeUntil: string | null;
  readonly threadId: string | null;
  readonly replied: boolean;
  readonly localReadOnly: boolean;
}

export interface MailThreadResourceItem {
  readonly id: string;
  readonly folderId: string;
  readonly from: MailResourceAddress;
  readonly subject: string;
  readonly snippet: string;
  readonly receivedAt: string;
  readonly isRead: boolean;
  readonly spamState: 'clean' | 'spam' | 'unknown';
  readonly direction: 'inbound' | 'outbound';
  readonly priority: 'P0' | 'P1' | 'P2';
  readonly triageState: string;
}

export interface MailThreadResourceValue {
  readonly kind: 'thread';
  readonly uri: string;
  readonly messageId: string;
  readonly threadId: string | null;
  readonly count: number;
  readonly messages: readonly MailThreadResourceItem[];
}

export interface MailAttachmentResourceItem {
  readonly id: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly isInline: boolean;
  readonly cacheStatus: string;
  readonly remoteDeleted: boolean;
}

export interface MailAttachmentsResourceValue {
  readonly kind: 'attachments';
  readonly uri: string;
  readonly messageId: string;
  readonly items: readonly MailAttachmentResourceItem[];
}

export interface MailSummaryResourceValue {
  readonly kind: 'summary';
  readonly uri: string;
  readonly connected: boolean;
  readonly localReadOnly: boolean;
  readonly unreadCount: number | null;
  readonly priorityUnreadCount: number;
  readonly outstandingCommitmentsCount: number;
  readonly activeDraftCount: number;
}

export type MailResourceValue =
  | MailMessageResourceValue
  | MailThreadResourceValue
  | MailAttachmentsResourceValue
  | MailSummaryResourceValue;

export interface MailResourceFailure {
  readonly code: string;
  readonly message: string;
}

export type MailResourceFrame<T = MailResourceValue> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: MailResourceFailure };

export interface MailResourceOpenContext {
  readonly signal: AbortSignal;
}

export interface MailResourceProvider {
  readonly protocol: typeof MAIL_RESOURCE_PROTOCOL;
  open(address: string, ctx: MailResourceOpenContext): AsyncIterable<MailResourceFrame>;
}

export interface MailResourceStoreFace {
  getSnapshot(): MailStoreSnapshot;
  subscribe(listener: () => void): () => void;
  apiFetch<T>(
    path: string,
    init?: RequestInit,
  ): Promise<{ ok: true; status: number; data: T } | { ok: false; status: number; code: string; details?: Record<string, unknown> }>;
}

function normalizeMessageIdForBuild(messageId: string): string {
  const trimmed = String(messageId ?? '').trim();
  if (!trimmed || trimmed.length > MAX_RESOURCE_SEGMENT_LENGTH) {
    throw new Error('Invalid mail resource messageId');
  }
  if (trimmed === '.' || trimmed === '..' || trimmed.includes('..') || trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('?') || trimmed.includes('#') || CONTROL_OR_SPACE_RE.test(trimmed)) {
    throw new Error('Invalid mail resource messageId');
  }
  return encodeURIComponent(trimmed);
}

export function buildMailMessageResourceUri(messageId: string): string {
  return `${MAIL_RESOURCE_PREFIX}message/${normalizeMessageIdForBuild(messageId)}`;
}

export function buildMailThreadResourceUri(messageId: string): string {
  return `${MAIL_RESOURCE_PREFIX}thread/${normalizeMessageIdForBuild(messageId)}`;
}

export function buildMailAttachmentsResourceUri(messageId: string): string {
  return `${MAIL_RESOURCE_PREFIX}attachments/${normalizeMessageIdForBuild(messageId)}`;
}

export function parseMailResourceUri(address: string): ParsedMailResourceUri | null {
  if (typeof address !== 'string' || !address.startsWith(MAIL_RESOURCE_PREFIX)) return null;
  if (address.includes('?') || address.includes('#') || address.includes('\\')) return null;
  if (ENCODED_SLASH_RE.test(address) || CONTROL_OR_SPACE_RE.test(address)) return null;
  const rest = address.slice(MAIL_RESOURCE_PREFIX.length);
  if (!rest || rest.includes('//') || rest.startsWith('/') || rest.endsWith('/')) return null;
  const segments = rest.split('/');
  if (segments.some((seg) => !seg || seg === '.' || seg === '..' || seg.includes('..') || seg.length > MAX_RESOURCE_SEGMENT_LENGTH)) {
    return null;
  }
  if (segments.length === 1 && segments[0] === 'summary') {
    return { kind: 'summary' };
  }
  if (segments.length !== 2 || !ALLOWED_PATH_KINDS.has(segments[0])) {
    return null;
  }
  let decodedId: string;
  try {
    decodedId = decodeURIComponent(segments[1]);
  } catch {
    return null;
  }
  if (
    !decodedId
    || decodedId.length > MAX_RESOURCE_SEGMENT_LENGTH
    || decodedId === '.'
    || decodedId === '..'
    || decodedId.includes('..')
    || decodedId.includes('/')
    || decodedId.includes('\\')
    || decodedId.includes('?')
    || decodedId.includes('#')
    || CONTROL_OR_SPACE_RE.test(decodedId)
  ) {
    return null;
  }
  return {
    kind: segments[0] as 'message' | 'thread' | 'attachments',
    messageId: decodedId,
  };
}

function normSpamState(raw: unknown): 'clean' | 'spam' | 'unknown' {
  if (raw === 'clean' || raw === 'spam') return raw;
  return 'unknown';
}

function normPriority(raw: unknown): 'P0' | 'P1' | 'P2' {
  if (raw === 'P0' || raw === 'P1') return raw;
  return 'P2';
}

function normDirection(raw: unknown): 'inbound' | 'outbound' {
  return raw === 'outbound' ? 'outbound' : 'inbound';
}

function normAddress(raw: unknown): MailResourceAddress {
  if (!raw || typeof raw !== 'object') return { name: '', email: '' };
  const record = raw as Record<string, unknown>;
  return {
    name: typeof record.name === 'string' ? record.name : '',
    email: typeof record.email === 'string' ? record.email : '',
  };
}

function normAddressList(raw: unknown): readonly MailResourceAddress[] {
  if (!Array.isArray(raw)) return [];
  return raw.map(normAddress);
}

function sanitizePlainBody(raw: Record<string, unknown>, spamState: 'clean' | 'spam' | 'unknown'): string {
  if (spamState !== 'clean') return '';
  const bodyView = raw.bodyView;
  if (bodyView && typeof bodyView === 'object') {
    const view = bodyView as Record<string, unknown>;
    if (view.kind === 'text' && typeof view.text === 'string') return view.text;
    if (view.kind === 'html' && typeof view.sanitizedHtml === 'string') {
      return composeHtmlToPlainText(view.sanitizedHtml);
    }
  }
  if (typeof raw.bodyText === 'string') return raw.bodyText;
  return '';
}

export function projectMessageResource(
  uri: string,
  raw: unknown,
  localReadOnly: boolean,
): MailMessageResourceValue | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !r.id) return null;
  const spamState = normSpamState(r.spamState);
  // Defense-in-depth: cross-plugin resources NEVER expose spam or unknown messages.
  if (spamState !== 'clean') return null;
  const bodyText = sanitizePlainBody(r, spamState);
  const snippet = typeof r.snippet === 'string'
    ? r.snippet
    : bodyText.replace(/\s+/gu, ' ').trim().slice(0, 200);
  const attachments = Array.isArray(r.attachments) ? r.attachments : [];
  const attachmentCount = typeof r.attachmentCount === 'number' && Number.isFinite(r.attachmentCount)
    ? Math.max(0, Math.trunc(r.attachmentCount))
    : attachments.length;
  const hasAttachment = Boolean(r.hasAttachment) || attachmentCount > 0;
  return {
    kind: 'message',
    uri,
    id: r.id,
    folderId: typeof r.folderId === 'string' ? r.folderId : '',
    folderName: typeof r.folderName === 'string' ? r.folderName : null,
    spamState,
    direction: normDirection(r.direction),
    isRead: r.isRead === true,
    from: normAddress(r.from),
    to: normAddressList(r.to),
    cc: normAddressList(r.cc),
    subject: typeof r.subject === 'string' ? r.subject : '',
    receivedAt: typeof r.receivedAt === 'string' ? r.receivedAt : '',
    snippet,
    bodyText,
    bodyHydrated: r.bodyHydrated === true,
    bodyUnavailableReason: typeof r.bodyUnavailableReason === 'string' ? r.bodyUnavailableReason : null,
    hasAttachment,
    attachmentCount,
    priority: normPriority(r.priority),
    prioritySource: typeof r.prioritySource === 'string' ? r.prioritySource : 'system_default',
    triageState: typeof r.triageState === 'string' ? r.triageState : 'open',
    snoozeUntil: typeof r.snoozeUntil === 'string' ? r.snoozeUntil : null,
    threadId: typeof r.threadId === 'string' ? r.threadId : null,
    replied: r.replied === true,
    localReadOnly,
  };
}

export function projectThreadResource(
  uri: string,
  messageId: string,
  raw: unknown,
): MailThreadResourceValue | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const list = Array.isArray(r.items) ? r.items : (Array.isArray(r.messages) ? r.messages : []);
  const messages: MailThreadResourceItem[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Record<string, unknown>;
    if (typeof item.id !== 'string' || !item.id) continue;
    const spamState = normSpamState(item.spamState);
    if (spamState !== 'clean') continue;
    messages.push({
      id: item.id,
      folderId: typeof item.folderId === 'string' ? item.folderId : '',
      from: normAddress(item.from),
      subject: typeof item.subject === 'string' ? item.subject : '',
      snippet: typeof item.snippet === 'string' ? item.snippet : '',
      receivedAt: typeof item.receivedAt === 'string' ? item.receivedAt : '',
      isRead: item.isRead === true,
      spamState,
      direction: normDirection(item.direction),
      priority: normPriority(item.priority),
      triageState: typeof item.triageState === 'string' ? item.triageState : 'open',
    });
  }
  return {
    kind: 'thread',
    uri,
    messageId,
    threadId: typeof r.threadId === 'string' ? r.threadId : null,
    count: messages.length,
    messages,
  };
}

export function projectAttachmentsResource(
  uri: string,
  messageId: string,
  raw: unknown,
): MailAttachmentsResourceValue | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (r.spamBlocked === true) {
    return { kind: 'attachments', uri, messageId, items: [] };
  }
  const list = Array.isArray(r.attachments) ? r.attachments : (Array.isArray(r.items) ? r.items : []);
  const items: MailAttachmentResourceItem[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Record<string, unknown>;
    if (typeof item.id !== 'string' || !item.id) continue;
    const cache = item.cache && typeof item.cache === 'object' ? (item.cache as Record<string, unknown>) : null;
    const sizeRaw = Number(item.byteSize ?? item.sizeBytes ?? cache?.totalBytes ?? 0);
    items.push({
      id: item.id,
      filename: typeof item.fileName === 'string'
        ? item.fileName
        : (typeof item.filename === 'string' ? item.filename : '未命名附件'),
      mimeType: typeof item.mimeType === 'string' && item.mimeType ? item.mimeType : 'application/octet-stream',
      sizeBytes: Number.isFinite(sizeRaw) && sizeRaw >= 0 ? Math.trunc(sizeRaw) : 0,
      isInline: item.isInline === true || item.kind === 'inline',
      cacheStatus: typeof cache?.status === 'string'
        ? cache.status
        : (typeof item.cacheStatus === 'string' ? item.cacheStatus : 'pending'),
      remoteDeleted: item.remoteDeleted === true || cache?.status === 'remote_deleted',
    });
  }
  return {
    kind: 'attachments',
    uri,
    messageId,
    items,
  };
}

export function projectSummaryResource(uri: string, snapshot: MailStoreSnapshot): MailSummaryResourceValue {
  const access = resolveMailAccess(snapshot);
  const unreadRaw = snapshot.bootstrap?.unreadCount;
  const draftRaw = snapshot.bootstrap?.activeDraftCount;
  return {
    kind: 'summary',
    uri,
    connected: access.isConnected,
    localReadOnly: access.isLocalReadOnly,
    unreadCount: typeof unreadRaw === 'number' && Number.isFinite(unreadRaw) ? Math.max(0, Math.trunc(unreadRaw)) : null,
    priorityUnreadCount: Math.max(0, Math.trunc(Number(snapshot.priorityUnreadCount ?? 0) || 0)),
    outstandingCommitmentsCount: Math.max(0, Math.trunc(Number(snapshot.outstandingCommitmentsCount ?? 0) || 0)),
    activeDraftCount: Math.max(0, Math.trunc(Number(draftRaw ?? 0) || 0)),
  };
}

function errorCodeMessage(code: string): string {
  switch (code) {
    case 'IAM_DENIED':
      return '当前身份未就绪或无权访问邮件资源。';
    case 'NOT_FOUND':
      return '邮件资源不存在或不可访问。';
    case 'MAIL_NOT_BOUND':
      return '当前账号尚未绑定邮箱。';
    case 'INVALID_RESOURCE_URI':
      return '无效的邮件资源地址。';
    case 'DLP_BLOCKED':
      return '邮件内容命中内容安全阻断规则，已拒绝输出。';
    case 'DLP_CONFIRM_REQUIRED':
      return '邮件内容命中安全确认规则，请前往小原邮件工作台查看。';
    case 'SAFETY_UNAVAILABLE':
      return '内容安全策略暂不可用，已拒绝输出邮件资源。';
    case 'TRANSPORT_UNAVAILABLE':
      return '邮件服务暂不可用，请稍后重试。';
    default:
      return '读取邮件资源失败。';
  }
}

function makeFailure(code: string, message?: string): MailResourceFrame {
  return {
    ok: false,
    error: {
      code,
      message: message || errorCodeMessage(code),
    },
  };
}

function isIamBlocked(snapshot: MailStoreSnapshot): boolean {
  return Boolean(snapshot.iamDenied) || !resolveMailAccess(snapshot).canBrowseLocal;
}

export interface MailResourceInvalidation {
  readonly kind?: 'message' | 'thread' | 'attachments' | 'summary';
  readonly messageId?: string;
}

export function createMailResourceProvider(options: {
  store: MailResourceStoreFace;
  subscribeInvalidations?: (listener: (scope?: MailResourceInvalidation | null) => void) => () => void;
}): MailResourceProvider {
  const { store, subscribeInvalidations } = options;

  async function loadFrame(
    uri: string,
    parsed: ParsedMailResourceUri,
    signal: AbortSignal,
  ): Promise<{ frame: MailResourceFrame; terminal: boolean }> {
    const snap = store.getSnapshot();
    if (isIamBlocked(snap)) {
      return { frame: makeFailure('IAM_DENIED'), terminal: true };
    }
    if (parsed.kind === 'summary') {
      return { frame: { ok: true, value: projectSummaryResource(uri, snap) }, terminal: false };
    }
    const encodedId = encodeURIComponent(parsed.messageId);
    const endpoint = parsed.kind === 'message'
      ? `/resources/messages/${encodedId}`
      : (parsed.kind === 'thread'
        ? `/resources/messages/${encodedId}/thread`
        : `/resources/messages/${encodedId}/attachments`);
    const access = resolveMailAccess(snap);
    let res: { ok: true; status: number; data: unknown } | { ok: false; status: number; code: string; details?: Record<string, unknown> };
    try {
      res = await store.apiFetch<unknown>(endpoint, { signal });
    } catch {
      if (signal.aborted) {
        return { frame: makeFailure('ABORTED', '已取消。'), terminal: true };
      }
      return { frame: makeFailure('TRANSPORT_UNAVAILABLE'), terminal: false };
    }
    if (signal.aborted) {
      return { frame: makeFailure('ABORTED', '已取消。'), terminal: true };
    }
    const postSnap = store.getSnapshot();
    if (!res.ok) {
      const code = res.code || 'TRANSPORT_UNAVAILABLE';
      if (code === 'ABORTED') {
        return { frame: makeFailure('ABORTED', '已取消。'), terminal: true };
      }
      if (code === 'IAM_DENIED' || isIamBlocked(postSnap)) {
        return { frame: makeFailure('IAM_DENIED'), terminal: true };
      }
      return { frame: makeFailure(code), terminal: false };
    }
    if (isIamBlocked(postSnap)) {
      return { frame: makeFailure('IAM_DENIED'), terminal: true };
    }
    const projected = parsed.kind === 'message'
      ? projectMessageResource(uri, res.data, access.isLocalReadOnly)
      : (parsed.kind === 'thread'
        ? projectThreadResource(uri, parsed.messageId, res.data)
        : projectAttachmentsResource(uri, parsed.messageId, res.data));
    if (!projected) {
      return { frame: makeFailure('INVALID_RESOURCE_PAYLOAD', '邮件资源数据格式异常。'), terminal: false };
    }
    return { frame: { ok: true, value: projected }, terminal: false };
  }

  return {
    protocol: MAIL_RESOURCE_PROTOCOL,
    async *open(address: string, ctx: MailResourceOpenContext): AsyncIterable<MailResourceFrame> {
      const signal = ctx?.signal;
      if (signal?.aborted) return;
      const parsed = parseMailResourceUri(address);
      if (!parsed) {
        yield makeFailure('INVALID_RESOURCE_URI');
        return;
      }
      if (isIamBlocked(store.getSnapshot())) {
        yield makeFailure('IAM_DENIED');
        return;
      }

      let dirty = false;
      let closed = false;
      let wake: (() => void) | null = null;
      let flushTimer: ReturnType<typeof setTimeout> | null = null;
      let inFlightController: AbortController | null = null;

      const scheduleWake = (immediate = false) => {
        if (closed || signal?.aborted) return;
        dirty = true;
        if (immediate) {
          if (flushTimer !== null) {
            clearTimeout(flushTimer);
            flushTimer = null;
          }
          const notify = wake;
          wake = null;
          if (notify) notify();
          return;
        }
        if (flushTimer !== null) return;
        flushTimer = setTimeout(() => {
          flushTimer = null;
          const notify = wake;
          wake = null;
          if (notify) notify();
        }, 0);
      };

      const onAbort = () => {
        closed = true;
        if (flushTimer !== null) {
          clearTimeout(flushTimer);
          flushTimer = null;
        }
        try { inFlightController?.abort(); } catch { /* ignore */ }
        const notify = wake;
        wake = null;
        if (notify) notify();
      };

      const unsubStore = store.subscribe(() => {
        const nextSnap = store.getSnapshot();
        if (isIamBlocked(nextSnap)) {
          try { inFlightController?.abort(); } catch { /* ignore */ }
          scheduleWake(true);
          return;
        }
        if (parsed.kind === 'summary') {
          scheduleWake(false);
        }
      });
      const unsubInvalidations = typeof subscribeInvalidations === 'function'
        ? subscribeInvalidations((scope) => {
          if (scope) {
            if (scope.kind && scope.kind !== parsed.kind) {
              if (!(scope.kind === 'message' && parsed.kind === 'thread')) return;
            }
            if (scope.messageId && parsed.kind !== 'summary' && scope.messageId !== parsed.messageId) {
              return;
            }
          }
          scheduleWake(false);
        })
        : () => {};
      signal?.addEventListener?.('abort', onAbort, { once: true });

      const waitNext = () => new Promise<void>((resolve) => {
        if (closed || signal?.aborted || dirty) {
          resolve();
          return;
        }
        wake = resolve;
      });

      let lastSerialized = '';
      try {
        while (!closed && !signal?.aborted) {
          dirty = false;
          const controller = typeof AbortController === 'function' ? new AbortController() : null;
          inFlightController = controller;
          const onParentAbort = () => {
            try { controller?.abort(); } catch { /* ignore */ }
          };
          if (controller && signal) {
            if (signal.aborted) controller.abort();
            else signal.addEventListener?.('abort', onParentAbort, { once: true });
          }
          let result: { frame: MailResourceFrame; terminal: boolean };
          try {
            result = await loadFrame(address, parsed, controller ? controller.signal : signal);
          } catch {
            if (closed || signal?.aborted) return;
            result = { frame: makeFailure('TRANSPORT_UNAVAILABLE'), terminal: false };
          } finally {
            if (controller && signal) {
              signal.removeEventListener?.('abort', onParentAbort);
            }
            if (inFlightController === controller) inFlightController = null;
          }
          if (closed || signal?.aborted) return;
          if (result.terminal && !result.frame.ok && result.frame.error.code === 'ABORTED') {
            if (isIamBlocked(store.getSnapshot())) {
              yield makeFailure('IAM_DENIED');
            }
            return;
          }
          let serialized = '';
          try {
            serialized = JSON.stringify(result.frame);
          } catch {
            serialized = '';
          }
          if (!serialized || serialized !== lastSerialized) {
            lastSerialized = serialized;
            yield result.frame;
          }
          if (result.terminal) return;
          await waitNext();
        }
      } finally {
        closed = true;
        if (flushTimer !== null) {
          clearTimeout(flushTimer);
          flushTimer = null;
        }
        try { inFlightController?.abort(); } catch { /* ignore */ }
        signal?.removeEventListener?.('abort', onAbort);
        unsubStore();
        unsubInvalidations();
      }
    },
  };
}
