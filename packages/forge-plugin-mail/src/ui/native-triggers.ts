import { resolveMailAccess, type MailSharedStore } from './types.ts';

export const MAIL_TRIGGER_SOURCE_NAME = 'forge-mail';
const MAIL_REF_RE = /^forge-mail:(msg|todo|knowledge):([A-Za-z0-9._:@/-]{1,200})$/u;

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
  label: string;
  description?: string;
}

export interface MailReferenceDescriptor {
  source: string;
  ref: string;
  label?: string;
  appearance?: 'session' | 'file' | 'folder';
  clipboardText?: string;
}

function parseRef(ref: string): { kind: 'msg' | 'todo' | 'knowledge'; id: string } | null {
  if (typeof ref !== 'string') return null;
  const match = MAIL_REF_RE.exec(ref.trim());
  if (!match) return null;
  return { kind: match[1] as 'msg' | 'todo' | 'knowledge', id: match[2] };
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
 * Uses `appearance: 'file'` so references validate and render as clickable
 * chips across locked and newer DSH host runtimes; newer hosts optionally override
 * the glyph via `conversation.input.reference.icon`.
 */
export function createMailReferenceTriggerSource({
  store,
  isAvailable = () => true,
}: {
  store: MailSharedStore;
  isAvailable?: () => boolean;
}) {
  const byCandidate = new WeakMap<object, MailReferenceItem>();
  const byRef = new Map<string, MailReferenceItem>();

  function canQuery(): boolean {
    if (!isAvailable()) return false;
    const snap = store.getSnapshot();
    if (snap.iamDenied || snap.offline) return false;
    if (snap.bootstrap?.legacyConflict?.detected === true) return false;
    return resolveMailAccess(snap).isConnected;
  }

  return {
    name: MAIL_TRIGGER_SOURCE_NAME,
    trigger: '@',
    async candidates(
      _session: { sessionId?: string } | null | undefined,
      options: { query?: string; quoted?: boolean; position?: string; signal?: AbortSignal } = {},
    ): Promise<MailTriggerCandidate[]> {
      if (options.quoted || options.signal?.aborted || !canQuery()) return [];
      const q = typeof options.query === 'string' ? options.query.trim() : '';
      const params = new URLSearchParams({ limit: '12' });
      if (q) params.set('q', q);
      const res = await store.apiFetch<{ items?: MailReferenceItem[] }>(
        `/references/search?${params.toString()}`,
        options.signal ? { signal: options.signal } : {},
      );
      if (!res.ok || options.signal?.aborted || !canQuery()) return [];
      const items = Array.isArray(res.data?.items) ? res.data.items : [];
      const out: MailTriggerCandidate[] = [];
      for (const item of items) {
        if (!item || typeof item.ref !== 'string' || !parseRef(item.ref)) continue;
        byRef.set(item.ref, item);
        const detail = [item.badge, item.subtitle, item.meta].filter(Boolean).join(' · ');
        const candidate: MailTriggerCandidate = {
          name: item.ref,
          label: item.title || '（无主题）',
          ...(detail ? { description: detail } : {}),
        };
        byCandidate.set(candidate, item);
        out.push(candidate);
      }
      return out;
    },
    onPick({ candidate }: { candidate?: MailTriggerCandidate } = {}): { insert: MailReferenceDescriptor } | undefined {
      if (!candidate || !canQuery()) return undefined;
      const item = byCandidate.get(candidate) ?? byRef.get(candidate.name);
      if (!item || !parseRef(item.ref)) return undefined;
      const clipPrefix = item.categoryLabel ? `${item.categoryLabel}：` : '邮件引用：';
      return {
        insert: {
          source: MAIL_TRIGGER_SOURCE_NAME,
          ref: item.ref,
          label: item.title || '（无主题）',
          appearance: 'file',
          clipboardText: `${clipPrefix}${item.title || '（无主题）'}`,
        },
      };
    },
    openReference(
      _session: { sessionId?: string } | null | undefined,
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
        });
        return true;
      }
      if (parsed.kind === 'todo') {
        store.requestNavigation?.({ view: 'todos' });
        store.openMailPanel?.();
        return true;
      }
      store.requestNavigation?.({ view: 'knowledge' });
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
  };
}
