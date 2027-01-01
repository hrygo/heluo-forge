import type * as React from 'react';
import { resolveMailAccess, type MailSharedStore } from './types.ts';

export const MAIL_TRIGGER_SOURCE_NAME = 'forge-mail';
const MAIL_REF_RE = /^forge-mail:(msg|todo|knowledge):([A-Za-z0-9._:@/-]{1,200})$/u;
const MAIL_DIR_ROOT = 'mail/';

const MAIL_SUBDIRS: ReadonlyArray<{
  path: string;
  label: string;
  description: string;
  kind: 'message' | 'todo' | 'knowledge';
  sectionLabel: string;
}> = [
  { path: 'mail/inbox/', label: '收件箱', description: '浏览正常收件箱来信', kind: 'message', sectionLabel: '小原邮件 · 收件箱' },
  { path: 'mail/todos/', label: '待办', description: '浏览待处理邮件待办', kind: 'todo', sectionLabel: '小原邮件 · 待办' },
  { path: 'mail/knowledge/', label: '知识', description: '浏览已确认邮件知识', kind: 'knowledge', sectionLabel: '小原邮件 · 知识' },
];

export interface MailReferenceItem {
  ref: string;
  kind: 'message' | 'todo' | 'knowledge';
  id: string;
  folderId?: string;
  title: string;
  subtitle: string;
  badge: string;
  categoryLabel: string;
  meta: string;
  hasAttachment?: boolean;
  spamState?: 'clean' | 'spam' | 'unknown';
}

export interface MailTriggerCandidate {
  name: string;
  description?: string;
  section?: string;
  icon?: React.ComponentType<{ size?: number; className?: string }>;
  drill?: boolean;
  value?: string;
}

export interface MailTriggerCrumb {
  label: string;
  value: string;
  current?: boolean;
}

export interface MailReferenceDescriptor {
  source: string;
  ref: string;
  label?: string;
  appearance?: 'session' | 'file' | 'folder';
  icon?: 'mail' | 'todo' | 'knowledge';
  clipboardText?: string;
}

function parseRef(ref: string): { kind: 'msg' | 'todo' | 'knowledge'; id: string } | null {
  if (typeof ref !== 'string') return null;
  const match = MAIL_REF_RE.exec(ref.trim());
  if (!match) return null;
  return { kind: match[1] as 'msg' | 'todo' | 'knowledge', id: match[2] };
}

function parseCandidateValue(raw: string | undefined): { kind: 'mail-dir'; path: string } | { kind: 'mail-item'; ref: string } | null {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    const parsed = JSON.parse(raw) as { kind?: unknown; path?: unknown; ref?: unknown };
    if (parsed?.kind === 'mail-dir' && typeof parsed.path === 'string' && parsed.path.startsWith(MAIL_DIR_ROOT)) {
      return { kind: 'mail-dir', path: parsed.path };
    }
    if (parsed?.kind === 'mail-item' && typeof parsed.ref === 'string' && parseRef(parsed.ref)) {
      return { kind: 'mail-item', ref: parsed.ref };
    }
    return null;
  } catch {
    return null;
  }
}

function parseDirQuery(query: string): {
  mode: 'flat' | 'root' | 'subdir';
  subdir?: (typeof MAIL_SUBDIRS)[number];
  search: string;
} {
  let trimmed = query.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as { kind?: unknown; path?: unknown };
      if (parsed?.kind === 'mail-dir' && typeof parsed.path === 'string') {
        trimmed = parsed.path.trim();
      }
    } catch {
      // Fall through to plain path parsing.
    }
  }
  if (trimmed === 'mail' || trimmed === MAIL_DIR_ROOT) {
    return { mode: 'root', search: '' };
  }
  for (const subdir of MAIL_SUBDIRS) {
    if (trimmed.startsWith(subdir.path)) {
      return { mode: 'subdir', subdir, search: trimmed.slice(subdir.path.length).trim() };
    }
  }
  if (trimmed.startsWith(MAIL_DIR_ROOT)) {
    return { mode: 'root', search: trimmed.slice(MAIL_DIR_ROOT.length).trim() };
  }
  return { mode: 'flat', search: trimmed };
}

function formatSerializeError(code: string, details?: Record<string, unknown>): string {
  if (code === 'IAM_DENIED') {
    return '企业登录态已失效，请重新登录后再发送。';
  }
  if (code === 'SAFETY_UNAVAILABLE') {
    return '安全核验服务暂不可用，已拦截发送并保留草稿。';
  }
  if (code === 'DLP_BLOCKED' || code === 'DLP_CONFIRM_REQUIRED' || code === 'CONFIRMATION_REQUIRED') {
    return '所引用内容包含敏感信息或需二次核对，已拦截发送并保留草稿。';
  }
  if (code === 'NOT_FOUND') {
    return '引用的邮件内容已不存在或无权访问，请移除该引用后重试。';
  }
  if (code === 'INVALID_INPUT' && details?.reason === 'spam-excluded') {
    return '该引用来自已隔离邮件，已阻止发送。';
  }
  return '引用内容核验未通过，已保留草稿，请稍后重试。';
}

/**
 * Native `@` conversation input trigger source (`inputTriggers.registerSource`).
 *
 * Uses `order: 2` and `showGroupTitle: false` so XiaoYuan Mail coexists cleanly
 * alongside built-in `@plugin` and `@reference` file suggestions without
 * exposing raw internal source keys. Supports `Tab` directory drill-down across
 * inbox / todos / knowledge and keeps `appearance: 'file'` for broad host
 * compatibility.
 */
export function createMailReferenceTriggerSource({
  store,
  icon,
  icons,
  isAvailable = () => true,
}: {
  store: MailSharedStore;
  icon?: React.ComponentType<{ size?: number; className?: string }>;
  icons?: Partial<Record<'message' | 'todo' | 'knowledge', React.ComponentType<{ size?: number; className?: string }>>>;
  isAvailable?: () => boolean;
}) {
  const byCandidate = new WeakMap<object, MailReferenceItem>();
  const byRef = new Map<string, MailReferenceItem>();
  const MAX_REF_CACHE = 200;
  let lastCacheKey = '';
  const clearStaleRefCache = () => {
    const snap = store.getSnapshot();
    const acct = snap.bootstrap?.account?.accountId ?? '';
    const ok = !snap.iamDenied && !snap.offline && snap.bootstrap?.legacyConflict?.detected !== true && resolveMailAccess(snap).isConnected;
    const key = ok && acct ? acct : '';
    if (key !== lastCacheKey) {
      byRef.clear();
      lastCacheKey = key;
    }
  };
  clearStaleRefCache();
  const unsubStore = store.subscribe?.(clearStaleRefCache);

  function canQuery(): boolean {
    if (!isAvailable()) return false;
    const snap = store.getSnapshot();
    if (snap.iamDenied || snap.offline) return false;
    if (snap.bootstrap?.legacyConflict?.detected === true) return false;
    return resolveMailAccess(snap).isConnected;
  }

  function dirCandidate(name: string, description: string, path: string, section = '小原邮件'): MailTriggerCandidate {
    return {
      name,
      description,
      section,
      ...(icon ? { icon } : {}),
      drill: true,
      value: JSON.stringify({ kind: 'mail-dir', path }),
    };
  }

  return {
    name: MAIL_TRIGGER_SOURCE_NAME,
    trigger: '@',
    order: 2,
    showGroupTitle: false,
    header(_session: { sessionId?: string } | null | undefined, options: { query?: string; drilled?: boolean } = {}): MailTriggerCrumb[] | undefined {
      const parsed = parseDirQuery(typeof options.query === 'string' ? options.query : '');
      if (parsed.mode === 'flat') return undefined;
      const rootValue = JSON.stringify({ kind: 'mail-dir', path: MAIL_DIR_ROOT });
      if (parsed.mode === 'root') {
        return [{ label: '小原邮件', value: rootValue, current: true }];
      }
      const subdir = parsed.subdir!;
      return [
        { label: '小原邮件', value: rootValue },
        { label: subdir.label, value: JSON.stringify({ kind: 'mail-dir', path: subdir.path }), current: true },
      ];
    },
    async candidates(
      _session: { sessionId?: string } | null | undefined,
      options: { query?: string; quoted?: boolean; position?: string; drilled?: boolean; signal?: AbortSignal } = {},
    ): Promise<MailTriggerCandidate[]> {
      if (options.quoted || options.signal?.aborted || !canQuery()) return [];
      const parsed = parseDirQuery(typeof options.query === 'string' ? options.query : '');

      if (parsed.mode === 'root') {
        const needle = parsed.search.toLowerCase();
        return MAIL_SUBDIRS
          .filter((d) => !needle || d.label.toLowerCase().includes(needle) || d.path.toLowerCase().includes(needle))
          .map((d) => dirCandidate(d.label, d.description, d.path));
      }

      const params = new URLSearchParams({ limit: '12' });
      if (parsed.mode === 'subdir' && parsed.subdir) {
        params.set('kind', parsed.subdir.kind);
      }
      if (parsed.search) params.set('q', parsed.search);

      const res = await store.apiFetch<{ items?: MailReferenceItem[] }>(
        `/references/search?${params.toString()}`,
        options.signal ? { signal: options.signal } : {},
      );
      if (!res.ok || options.signal?.aborted || !canQuery()) return [];
      const items = Array.isArray(res.data?.items) ? res.data.items : [];
      const sectionLabel = parsed.mode === 'subdir' && parsed.subdir ? parsed.subdir.sectionLabel : '小原邮件';
      const out: MailTriggerCandidate[] = [];
      for (const item of items) {
        if (!item || typeof item.ref !== 'string' || !parseRef(item.ref)) continue;
        byRef.delete(item.ref);
        byRef.set(item.ref, item);
        if (byRef.size > MAX_REF_CACHE) {
          const oldest = byRef.keys().next().value;
          if (typeof oldest === 'string') byRef.delete(oldest);
        }
        const detail = [item.badge, item.subtitle, item.meta].filter(Boolean).join(' · ');
        // Keep `name` human-readable and omit a mismatched `label` so host MenuView
        // never renders raw internal `forge-mail:...` identifiers as `itemAlias`.
        const itemIcon = icons?.[item.kind] ?? icon;
        const candidate: MailTriggerCandidate = {
          name: item.title || '（无主题）',
          ...(detail ? { description: detail } : {}),
          section: sectionLabel,
          ...(itemIcon ? { icon: itemIcon } : {}),
          value: JSON.stringify({ kind: 'mail-item', ref: item.ref }),
        };
        byCandidate.set(candidate, item);
        out.push(candidate);
      }
      if (parsed.mode === 'flat') {
        out.push(dirCandidate('按目录浏览：收件箱 / 待办 / 知识', '进入下级目录继续检索', MAIL_DIR_ROOT));
      }
      return out;
    },
    onPick({
      candidate,
    }: {
      candidate?: MailTriggerCandidate;
      action?: 'pick' | 'drill';
    } = {}): { insert: MailReferenceDescriptor } | { text: string; continue: true } | undefined {
      if (!candidate || !canQuery()) return undefined;
      const parsedValue = parseCandidateValue(candidate.value);
      if (parsedValue?.kind === 'mail-dir') {
        return { text: `@${parsedValue.path}`, continue: true };
      }
      const item = byCandidate.get(candidate)
        ?? (parsedValue?.kind === 'mail-item' ? byRef.get(parsedValue.ref) : undefined)
        ?? byRef.get(candidate.name);
      if (!item || !parseRef(item.ref)) return undefined;
      const clipPrefix = item.categoryLabel ? `${item.categoryLabel}：` : '邮件引用：';
      const iconKind = item.kind === 'todo' ? 'todo' : item.kind === 'knowledge' ? 'knowledge' : 'mail';
      return {
        insert: {
          source: MAIL_TRIGGER_SOURCE_NAME,
          ref: item.ref,
          label: item.title || '（无主题）',
          appearance: 'file',
          icon: iconKind,
          clipboardText: `${clipPrefix}${item.title || '（无主题）'}`,
        },
      };
    },
    openReference(
      session: { sessionId?: string } | null | undefined,
      descriptor: { ref?: string; appearance?: string } = {},
    ): boolean {
      const ref = typeof descriptor?.ref === 'string' ? descriptor.ref : '';
      const parsed = parseRef(ref);
      if (!parsed) return false;
      const cached = byRef.get(ref);
      if (parsed.kind === 'msg') {
        store.openRightPane?.({
          mode: 'read',
          messageId: parsed.id,
          ...(cached?.folderId ? { folderId: cached.folderId } : {}),
        }, session?.sessionId ?? null);
        return true;
      }
      if (parsed.kind === 'todo') {
        store.requestNavigation?.({ view: 'todos', todoId: parsed.id });
        store.openMailPanel?.();
        return true;
      }
      store.requestNavigation?.({ view: 'knowledge', cardId: parsed.id });
      store.openMailPanel?.();
      return true;
    },
    codec: {
      clipboardText(ref: string): string {
        const cached = byRef.get(ref);
        if (cached) {
          const clipPrefix = cached.categoryLabel ? `${cached.categoryLabel}：` : '邮件引用：';
          return `${clipPrefix}${cached.title || '（无主题）'}`;
        }
        return '小原邮件引用';
      },
      async serialize(ref: string, signal?: AbortSignal): Promise<string> {
        if (signal?.aborted) {
          throw new Error('引用核验已取消，已保留草稿。');
        }
        if (!parseRef(ref)) {
          throw new Error('引用格式无效，请移除该引用后重试。');
        }
        const snap = store.getSnapshot();
        if (snap.iamDenied) {
          throw new Error('企业登录态已失效，请重新登录后再发送。');
        }
        if (!resolveMailAccess(snap).isConnected) {
          throw new Error('企业邮箱尚未连接，请连接邮箱后再发送引用。');
        }
        const res = await store.apiFetch<{ text?: string }>(
          '/references/serialize',
          {
            method: 'POST',
            body: JSON.stringify({ ref }),
            ...(signal ? { signal } : {}),
          },
        );
        if (signal?.aborted) {
          throw new Error('引用核验已取消，已保留草稿。');
        }
        if (!res.ok) {
          throw new Error(formatSerializeError(res.code, res.details));
        }
        const text = typeof res.data?.text === 'string' ? res.data.text : '';
        if (!text.trim()) {
          throw new Error('引用内容为空，请移除该引用后重试。');
        }
        return text;
      },
    },
    dispose() {
      if (typeof unsubStore === 'function') unsubStore();
    },
  };
}
