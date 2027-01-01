import * as React from 'react';
import { StatusPill } from '@heluo/forge-ui/patterns';
import { BriefingScheduleCard } from './BriefingScheduleCard.tsx';
import { formatByteSize } from './format-utils.ts';
import { IconActivity, IconAlertTriangle, IconFolder, IconKeyboard, IconMail, IconShieldCheck, IconSliders, IconUsers } from './icons.tsx';
import { readMailPanelReadonlyShortcuts, readMailShortcutCatalog } from './native-shortcuts.ts';
import {
  authCopyFor,
  resolveMailAccess,
  type ContactBinding,
  type MailAttachmentCacheStats,
  type MailSettings,
  type MailSharedStore,
} from './types.ts';
import { useAuthorizingPolling } from './use-authorizing-polling.ts';
import { useInlineConfirm } from './use-inline-confirm.ts';

export interface SettingsProps {
  store: MailSharedStore;
}

const SYNC_PRESETS: Array<{ label: string; sec: number }> = [
  { label: '1 分钟', sec: 60 },
  { label: '3 分钟', sec: 180 },
  { label: '5 分钟', sec: 300 },
  { label: '15 分钟', sec: 900 },
];

const OAB_PRESETS: Array<{ label: string; sec: number }> = [
  { label: '2 小时', sec: 7200 },
  { label: '6 小时', sec: 21600 },
  { label: '12 小时', sec: 43200 },
  { label: '24 小时', sec: 86400 },
];

const UNDO_PRESETS: Array<{ label: string; ms: number }> = [
  { label: '关闭', ms: 0 },
  { label: '3 秒', ms: 3000 },
  { label: '4.5 秒', ms: 4500 },
  { label: '5 秒', ms: 5000 },
  { label: '10 秒', ms: 10000 },
];

const AUTO_DOWNLOAD_PRESETS: Array<{ label: string; bytes: number }> = [
  { label: '仅点击时', bytes: 0 },
  { label: '25 MB', bytes: 25 * 1024 * 1024 },
  { label: '50 MB', bytes: 50 * 1024 * 1024 },
  { label: '100 MB', bytes: 100 * 1024 * 1024 },
  { label: '200 MB', bytes: 200 * 1024 * 1024 },
];

function formatStorageBytes(bytes: number): string {
  return formatByteSize(bytes, { zeroLabel: '0 B', alwaysOneDecimalKb: true, includeGb: true });
}

function mapStatusPillTone(tone: string): 'neutral' | 'success' | 'warn' | 'danger' {
  if (tone === 'ok') return 'success';
  if (tone === 'warn') return 'warn';
  if (tone === 'error') return 'danger';
  return 'neutral';
}

function settingsDirty(current: MailSettings, saved: MailSettings | null): boolean {
  if (!saved) return false;
  const sameDomains = JSON.stringify(current.internalDomains ?? []) === JSON.stringify(saved.internalDomains ?? []);
  return Number(current.syncIntervalSec) !== Number(saved.syncIntervalSec)
    || Number(current.oabSyncIntervalSec) !== Number(saved.oabSyncIntervalSec)
    || Number(current.undoDelayMs) !== Number(saved.undoDelayMs)
    || Number(current.autoDownloadMaxBytes ?? 50 * 1024 * 1024) !== Number(saved.autoDownloadMaxBytes ?? 50 * 1024 * 1024)
    || Boolean(current.embeddedChatEnabled ?? true) !== Boolean(saved.embeddedChatEnabled ?? true)
    || String(current.signatureText ?? '') !== String(saved.signatureText ?? '')
    || !sameDomains;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

function settingsSaveError(code: string, details?: Record<string, unknown>): string {
  if (code === 'INVALID_INPUT') {
    const field = typeof details?.field === 'string' ? details.field : '';
    if (field === 'syncIntervalSec') return '后台同步间隔须在 15–3600 秒之间。';
    if (field === 'oabSyncIntervalSec') return '通讯录刷新间隔须在 3600–86400 秒之间。';
    if (field === 'undoDelayMs') return '发送撤销窗口须在 0–10000 毫秒之间。';
    if (field === 'signatureText') return '个人邮件签名超出长度限制。';
    if (field === 'internalDomains') return '额外内部域名格式不正确，请按行填写有效域名。';
    return '设置数值超出允许范围，请检查后重试。';
  }
  if (code === 'RATE_LIMITED') return '操作过于频繁，请稍后重试。';
  if (code === 'TRANSPORT_UNAVAILABLE' || code === 'SAFETY_UNAVAILABLE') return '暂时无法连接邮件服务，请稍后重试。';
  return '保存设置失败，请稍后重试。';
}

function connectionPill(
  authState: string | undefined,
  authReason: string | undefined,
  iamDenied: boolean,
  isLocalReadOnly = false,
): { label: string; tone: 'ok' | 'warn' | 'error' | 'idle' } {
  if (iamDenied) return { label: '需登录账号', tone: 'error' };
  if (authState === 'connected') return { label: '已连接', tone: 'ok' };
  if (isLocalReadOnly) return { label: '本机只读', tone: 'warn' };
  if (authState === 'authorizing') return { label: '验证中', tone: 'warn' };
  if (authReason === 'session-expired') return { label: '已过期', tone: 'warn' };
  if (authReason === 'account-mismatch') return { label: '归属不一致', tone: 'error' };
  if (authState === 'needs-login') return { label: '待连接', tone: 'warn' };
  if (authState === 'unavailable') return { label: '暂不可用', tone: 'error' };
  return { label: '检查中', tone: 'idle' };
}

function parseStrictInt(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/u.test(trimmed)) return null;
  const num = Number(trimmed);
  return Number.isSafeInteger(num) ? num : null;
}

function formatShortcutKeysForPlatform(keys: string): string {
  if (typeof navigator === 'undefined') return keys;
  const isNonMac = /win|linux/iu.test(navigator.platform || navigator.userAgent || '');
  if (!isNonMac) return keys;
  return keys.replaceAll('⌘', 'Ctrl+').replaceAll('⇧', 'Shift+').replaceAll('⌥', 'Alt+');
}

export function Settings({ store }: SettingsProps) {
  const [snap, setSnap] = React.useState(() => store.getSnapshot());
  const [settings, setSettings] = React.useState<MailSettings>({
    syncIntervalSec: 60,
    oabSyncIntervalSec: 21600,
    undoDelayMs: 4500,
    autoDownloadMaxBytes: 50 * 1024 * 1024,
    signatureText: '',
    internalDomains: [],
    embeddedChatEnabled: true,
    updatedAt: null,
  });
  const [workspaceBusy, setWorkspaceBusy] = React.useState(false);
  const [workspaceNotice, setWorkspaceNotice] = React.useState<{ text: string; tone: 'ok' | 'error' } | null>(null);
  const [cacheStats, setCacheStats] = React.useState<MailAttachmentCacheStats | null>(null);
  const [cacheStatsError, setCacheStatsError] = React.useState(false);
  const [syncDraft, setSyncDraft] = React.useState('60');
  const [oabDraft, setOabDraft] = React.useState('21600');
  const [undoDraft, setUndoDraft] = React.useState('4500');
  const [domainsText, setDomainsText] = React.useState('');
  const [savedSettings, setSavedSettings] = React.useState<MailSettings | null>(null);
  const settingsDirtyRef = React.useRef(false);
  const [bindings, setBindings] = React.useState<ContactBinding[]>([]);
  const [protectedList, setProtectedList] = React.useState<{
    status: string;
    version: number | null;
    recipientsText: string;
    savedRecipientsText: string;
    available: boolean;
  }>({
    status: 'ready',
    version: 1,
    recipientsText: '',
    savedRecipientsText: '',
    available: true,
  });
  const [newName, setNewName] = React.useState('');
  const [newEmail, setNewEmail] = React.useState('');
  const inlineConfirm = useInlineConfirm<'reset_protected' | 'clear_trusted' | 'clear_cache' | 'disconnect'>(6000);
  const [protectedInput, setProtectedInput] = React.useState('');
  const [protectedInputError, setProtectedInputError] = React.useState('');
  const protectedDirtyRef = React.useRef(false);
  const [pendingDeleteBinding, setPendingDeleteBinding] = React.useState<string | null>(null);
  const [showCustomUndoMs, setShowCustomUndoMs] = React.useState(false);
  const [showCustomSyncSec, setShowCustomSyncSec] = React.useState(false);
  const [showCustomOabSec, setShowCustomOabSec] = React.useState(false);
  const [legacyGuideOpen, setLegacyGuideOpen] = React.useState(false);
  const [cardNotice, setCardNotice] = React.useState<{ section: 'settings' | 'protected' | 'trusted' | 'bindings' | 'cache' | 'disconnect'; text: string; tone: 'ok' | 'error' } | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [notice, setNotice] = React.useState('');
  const [noticeTone, setNoticeTone] = React.useState<'idle' | 'ok' | 'error'>('idle');
  const mountedRef = React.useRef(true);

  const showNotice = React.useCallback((message: string, tone: 'idle' | 'ok' | 'error' = 'idle', section?: 'settings' | 'protected' | 'trusted' | 'bindings' | 'cache' | 'disconnect') => {
    setNotice(message);
    setNoticeTone(tone);
    if (section && (tone === 'ok' || tone === 'error')) {
      setCardNotice({ section, text: message, tone });
    }
  }, []);

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  React.useEffect(() => store.subscribe(() => setSnap(store.getSnapshot())), [store]);

  React.useEffect(() => {
    if (!snap.initialized) void store.refreshBootstrap();
  }, [snap.initialized, store]);

  const auth = snap.bootstrap?.auth ?? null;
  const access = resolveMailAccess(snap);
  const connected = access.isConnected;
  const accountId = access.accountId;
  const supportsOab = snap.bootstrap?.capabilities?.supportsOab === true;
  const supportsFolderRole = snap.bootstrap?.capabilities?.supportsFolderRole === true;
  const supportsSentLookup = snap.bootstrap?.capabilities?.supportsSentLookup === true;
  const supportsAttachmentDownload = snap.bootstrap?.capabilities?.supportsAttachmentDownload === true;
  const supportsNativeFileActions = snap.bootstrap?.capabilities?.supportsNativeFileActions === true;
  const supportsRecall = snap.bootstrap?.capabilities?.supportsRecall === true;
  const supportsScheduledBriefing = snap.bootstrap?.capabilities?.supportsScheduledBriefing === true;
  const shortcutCatalog = React.useMemo(
    () => (typeof store.getShortcutCatalog === 'function' ? store.getShortcutCatalog() : readMailShortcutCatalog()),
    [store],
  );
  const panelReadonlyShortcuts = React.useMemo(() => readMailPanelReadonlyShortcuts(), []);

  useAuthorizingPolling(auth?.state, store);

  const loadCacheStats = React.useCallback(async () => {
    setCacheStatsError(false);
    try {
      const cRes = await store.apiFetch<MailAttachmentCacheStats>('/attachments/cache/stats');
      if (!mountedRef.current) return;
      if (cRes.ok) {
        setCacheStats(cRes.data);
        setCacheStatsError(false);
      } else {
        setCacheStatsError(true);
      }
    } catch {
      if (mountedRef.current) setCacheStatsError(true);
    }
  }, [store]);

  React.useEffect(() => {
    if ((!connected && !access.isLocalReadOnly) || snap.iamDenied) {
      setCacheStats(null);
      setCacheStatsError(false);
      return undefined;
    }
    let cancelled = false;
    void store.apiFetch<MailAttachmentCacheStats>('/attachments/cache/stats')
      .then((cRes) => {
        if (cancelled) return;
        if (cRes.ok) {
          setCacheStats(cRes.data);
          setCacheStatsError(false);
        } else {
          setCacheStatsError(true);
        }
      })
      .catch(() => {
        if (!cancelled) setCacheStatsError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [access.isLocalReadOnly, accountId, connected, snap.iamDenied, store]);

  React.useEffect(() => {
    if (!connected) {
      const defaults: MailSettings = {
        syncIntervalSec: 60,
        oabSyncIntervalSec: 21600,
        undoDelayMs: 4500,
        autoDownloadMaxBytes: 50 * 1024 * 1024,
        signatureText: '',
        internalDomains: [],
        updatedAt: null,
      };
      setSettings(defaults);
      setSavedSettings(null);
      setSyncDraft('60');
      setOabDraft('21600');
      setUndoDraft('4500');
      setDomainsText('');
      setBindings([]);
      setProtectedList({ status: 'ready', version: 1, recipientsText: '', savedRecipientsText: '', available: true });
      setCardNotice(null);
      return undefined;
    }
    let cancelled = false;
    void (async () => {
      const [sRes, bRes, pRes] = await Promise.all([
        store.apiFetch<MailSettings>('/settings'),
        store.apiFetch<{ bindings: ContactBinding[] }>('/contact-bindings'),
        store.apiFetch<{ status: string; version: number | null; recipients: string[]; available: boolean }>('/protected-recipients'),
      ]);
      if (cancelled) return;
      if (sRes.ok && !settingsDirtyRef.current) {
        setSettings(sRes.data);
        setSavedSettings(sRes.data);
        setSyncDraft(String(sRes.data.syncIntervalSec));
        setOabDraft(String(sRes.data.oabSyncIntervalSec));
        setUndoDraft(String(sRes.data.undoDelayMs));
        setDomainsText((sRes.data.internalDomains ?? []).join('\n'));
        if (!UNDO_PRESETS.some((p) => p.ms === Number(sRes.data.undoDelayMs))) {
          setShowCustomUndoMs(true);
        }
        if (!SYNC_PRESETS.some((p) => p.sec === Number(sRes.data.syncIntervalSec))) {
          setShowCustomSyncSec(true);
        }
        if (!OAB_PRESETS.some((p) => p.sec === Number(sRes.data.oabSyncIntervalSec))) {
          setShowCustomOabSec(true);
        }
      }
      if (bRes.ok) setBindings(bRes.data.bindings);
      if (pRes.ok && !protectedDirtyRef.current) {
        const text = (pRes.data.recipients ?? []).join('\n');
        setProtectedList({
          status: pRes.data.status,
          version: pRes.data.version,
          recipientsText: text,
          savedRecipientsText: text,
          available: pRes.data.available,
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [accountId, connected, snap.iamDenied, store]);

  const copy = authCopyFor(auth, snap.iamDenied);
  const pill = connectionPill(auth?.state, auth?.reason, snap.iamDenied, access.isLocalReadOnly);
  const syncParsed = parseStrictInt(syncDraft);
  const oabParsed = parseStrictInt(oabDraft);
  const undoParsed = parseStrictInt(undoDraft);
  const syncInvalid = syncParsed === null || syncParsed < 15 || syncParsed > 3600;
  const oabInvalid = supportsOab && (oabParsed === null || oabParsed < 3600 || oabParsed > 86400);
  const undoInvalid = undoParsed === null || undoParsed < 0 || undoParsed > 10000;
  const effectiveSettings: MailSettings = {
    ...settings,
    syncIntervalSec: syncParsed ?? NaN,
    oabSyncIntervalSec: oabParsed ?? NaN,
    undoDelayMs: undoParsed ?? NaN,
  };
  const dirty = savedSettings !== null && (
    settingsDirty(effectiveSettings, savedSettings)
    || syncDraft.trim() !== String(savedSettings.syncIntervalSec)
    || oabDraft.trim() !== String(savedSettings.oabSyncIntervalSec)
    || undoDraft.trim() !== String(savedSettings.undoDelayMs)
  );
  settingsDirtyRef.current = dirty;
  const hasSettingsValidationError = syncInvalid || oabInvalid || undoInvalid;
  const parsedProtectedLines = React.useMemo(
    () => protectedList.recipientsText.split(/[\n,;]+/u).map((item) => item.trim()).filter(Boolean),
    [protectedList.recipientsText],
  );
  const invalidProtectedEmails = React.useMemo(
    () => parsedProtectedLines.filter((email) => !EMAIL_RE.test(email)),
    [parsedProtectedLines],
  );
  const protectedDirty = protectedList.recipientsText !== protectedList.savedRecipientsText;
  protectedDirtyRef.current = protectedDirty;

  function addProtectedRecipient() {
    const tokens = protectedInput.split(/[\n,;，；\s]+/u).map((item) => item.trim().toLowerCase()).filter(Boolean);
    if (tokens.length === 0) return;
    const bad = tokens.filter((t) => !EMAIL_RE.test(t));
    if (bad.length > 0) {
      setProtectedInputError(`邮箱格式不正确：${bad[0]}`);
      return;
    }
    const merged = [...new Set([...parsedProtectedLines.map((e) => e.toLowerCase()), ...tokens])];
    setProtectedList((p) => ({ ...p, recipientsText: merged.join('\n') }));
    setProtectedInput('');
    setProtectedInputError('');
  }

  function removeProtectedRecipient(email: string) {
    const next = parsedProtectedLines.filter((item) => item.toLowerCase() !== email.toLowerCase());
    setProtectedList((p) => ({ ...p, recipientsText: next.join('\n') }));
  }

  function disconnectMailbox() {
    return runMutation(async () => {
      const res = await store.apiFetch<{ ok: boolean; disconnected: boolean }>('/auth/disconnect', {
        method: 'POST',
        body: JSON.stringify({ confirm: true }),
      });
      if (!mountedRef.current) return;
      inlineConfirm.disarm();
      if (res.ok) {
        showNotice('已断开企业邮箱并清空本机数据', 'ok', 'disconnect');
        await store.refreshBootstrap();
      } else {
        showNotice('断开邮箱失败，请稍后重试', 'error', 'disconnect');
      }
    });
  }
  const lastVerifiedLabel = auth?.lastVerifiedAt && !Number.isNaN(Date.parse(auth.lastVerifiedAt))
    ? new Date(auth.lastVerifiedAt).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
    : '尚未验证';

  async function runMutation(task: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try {
      await task();
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  function saveSettings() {
    if (busy || !dirty || hasSettingsValidationError) return;
    return runMutation(async () => {
      const res = await store.apiFetch<MailSettings>('/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          syncIntervalSec: syncParsed,
          oabSyncIntervalSec: oabParsed ?? settings.oabSyncIntervalSec,
          undoDelayMs: undoParsed,
          autoDownloadMaxBytes: Number(settings.autoDownloadMaxBytes ?? 50 * 1024 * 1024),
          signatureText: String(settings.signatureText ?? ''),
          internalDomains: settings.internalDomains ?? [],
          embeddedChatEnabled: settings.embeddedChatEnabled !== false,
        }),
      });
      if (!mountedRef.current) return;
      if (res.ok) {
        setSettings(res.data);
        setSavedSettings(res.data);
        setSyncDraft(String(res.data.syncIntervalSec));
        setOabDraft(String(res.data.oabSyncIntervalSec));
        setUndoDraft(String(res.data.undoDelayMs));
        setDomainsText((res.data.internalDomains ?? []).join('\n'));
        showNotice('已保存邮件设置', 'ok', 'settings');
        void store.refreshBootstrap();
      } else {
        showNotice(settingsSaveError(res.code, res.details), 'error', 'settings');
      }
    });
  }

  function revertSettings() {
    if (!savedSettings) return;
    setSettings(savedSettings);
    setSyncDraft(String(savedSettings.syncIntervalSec));
    setOabDraft(String(savedSettings.oabSyncIntervalSec));
    setUndoDraft(String(savedSettings.undoDelayMs));
    setDomainsText((savedSettings.internalDomains ?? []).join('\n'));
    setCardNotice(null);
  }

  function addBinding() {
    if (!newName.trim() || !EMAIL_RE.test(newEmail.trim())) {
      showNotice('请填写有效的姓名与邮箱', 'error', 'bindings');
      return undefined;
    }
    return runMutation(async () => {
      const res = await store.apiFetch('/contact-bindings', {
        method: 'PUT',
        body: JSON.stringify({ displayName: newName, email: newEmail }),
      });
      if (!mountedRef.current) return;
      if (res.ok) {
        setNewName('');
        setNewEmail('');
        const refreshed = await store.apiFetch<{ bindings: ContactBinding[] }>('/contact-bindings');
        if (!mountedRef.current) return;
        if (refreshed.ok) setBindings(refreshed.data.bindings);
        showNotice('已保存联系人绑定', 'ok', 'bindings');
      } else {
        showNotice(res.code === 'INVALID_INPUT' ? '请填写有效的姓名与邮箱' : '保存联系人绑定失败，请稍后重试', 'error', 'bindings');
      }
    });
  }

  function updateTrustedSenders(nextList: string[], noticeMessage: string) {
    return runMutation(async () => {
      const res = await store.apiFetch<MailSettings>('/settings', {
        method: 'PATCH',
        body: JSON.stringify({ trustedImageSenders: nextList }),
      });
      if (!mountedRef.current) return;
      if (res.ok) {
        setSettings((prev) => ({ ...prev, trustedImageSenders: res.data.trustedImageSenders ?? nextList }));
        setSavedSettings((prev) => (prev ? { ...prev, trustedImageSenders: res.data.trustedImageSenders ?? nextList } : res.data));
        inlineConfirm.disarm();
        showNotice(noticeMessage, 'ok', 'trusted');
        void store.refreshBootstrap();
      } else {
        showNotice(settingsSaveError(res.code, res.details), 'error', 'trusted');
      }
    });
  }

  function removeBinding(normalizedName: string) {
    return runMutation(async () => {
      const res = await store.apiFetch(`/contact-bindings/${encodeURIComponent(normalizedName)}`, { method: 'DELETE' });
      if (!mountedRef.current) return;
      if (!res.ok) {
        showNotice('移除联系人绑定失败，请稍后重试', 'error', 'bindings');
        return;
      }
      setPendingDeleteBinding(null);
      const refreshed = await store.apiFetch<{ bindings: ContactBinding[] }>('/contact-bindings');
      if (!mountedRef.current) return;
      if (refreshed.ok) setBindings(refreshed.data.bindings);
      showNotice('已移除联系人绑定', 'ok', 'bindings');
    });
  }

  function saveProtected() {
    if (!protectedList.available || !protectedDirty) return;
    if (invalidProtectedEmails.length > 0) {
      showNotice(`存在无效邮箱格式：${invalidProtectedEmails.slice(0, 2).join('、')}`, 'error', 'protected');
      return;
    }
    if (protectedList.version === null) {
      showNotice('受保护名单当前不可用，请先重置或刷新后重试', 'error', 'protected');
      return;
    }
    return runMutation(async () => {
      const recipients = parsedProtectedLines;
      const res = await store.apiFetch<{ version: number; status: string }>('/protected-recipients', {
        method: 'PUT',
        body: JSON.stringify({ expectedVersion: protectedList.version, recipients }),
      });
      if (!mountedRef.current) return;
      if (res.ok) {
        const normalizedText = recipients.join('\n');
        setProtectedList((prev) => ({
          ...prev,
          version: res.data.version,
          status: res.data.status,
          recipientsText: normalizedText,
          savedRecipientsText: normalizedText,
          available: true,
        }));
        showNotice('已保存受保护收件人名单', 'ok', 'protected');
        store.notifySafeListsChanged?.();
        void store.refreshBootstrap?.();
      } else if (res.code === 'INVALID_INPUT') {
        showNotice('保存失败，请确认邮箱格式或刷新后重试', 'error', 'protected');
      } else if (res.code === 'STALE_REVISION') {
        showNotice('名单已被更新，请刷新后重试', 'error', 'protected');
      } else {
        showNotice('保存受保护收件人名单失败，请稍后重试', 'error', 'protected');
      }
    });
  }

  function resetProtected() {
    return runMutation(async () => {
      const res = await store.apiFetch<{ version: number; status: string; recipients: string[] }>('/protected-recipients/reset', {
        method: 'POST',
        body: JSON.stringify({ confirm: true }),
      });
      if (!mountedRef.current) return;
      if (res.ok) {
        inlineConfirm.disarm();
        setProtectedList({
          status: res.data.status,
          version: res.data.version,
          recipientsText: '',
          savedRecipientsText: '',
          available: true,
        });
        showNotice('已重置受保护收件人名单', 'ok', 'protected');
        store.notifySafeListsChanged?.();
        void store.refreshBootstrap?.();
      } else {
        showNotice('重置受保护收件人名单失败，请稍后重试', 'error', 'protected');
      }
    });
  }

  React.useEffect(() => {
    if (!connected && !access.isLocalReadOnly) return;
    void store.refreshMailWorkspace?.();
  }, [accountId, access.isLocalReadOnly, connected, store]);

  function toggleEmbeddedChat(nextEnabled: boolean) {
    setWorkspaceNotice(null);
    setSettings((prev) => ({ ...prev, embeddedChatEnabled: nextEnabled }));
    return runMutation(async () => {
      const res = await store.apiFetch<MailSettings>('/settings', {
        method: 'PATCH',
        body: JSON.stringify({ embeddedChatEnabled: nextEnabled }),
      });
      if (!mountedRef.current) return;
      if (res.ok) {
        setSettings((prev) => ({ ...prev, embeddedChatEnabled: res.data.embeddedChatEnabled !== false }));
        setSavedSettings((prev) => (prev ? { ...prev, embeddedChatEnabled: res.data.embeddedChatEnabled !== false } : res.data));
        setWorkspaceNotice({
          text: nextEnabled ? '已开启页内展开小原对话栏' : '已关闭页内展开，改为通过侧栏或全屏打开',
          tone: 'ok',
        });
        void store.refreshBootstrap();
      } else {
        setSettings((prev) => ({ ...prev, embeddedChatEnabled: !nextEnabled }));
        setWorkspaceNotice({ text: '更新交互方式失败，请稍后重试', tone: 'error' });
      }
    });
  }

  async function handleOpenWorkspaceDir() {
    if (workspaceBusy) return;
    setWorkspaceBusy(true);
    setWorkspaceNotice(null);
    try {
      if (connected && (!mailWorkspace || mailWorkspace.status === 'uninitialized')) {
        await store.ensureMailWorkspace?.();
      }
      const ok = await store.openMailWorkspaceDirectory?.();
      if (!mountedRef.current) return;
      setWorkspaceNotice({
        text: ok ? '已在系统文件管理器中打开默认工作目录' : '无法打开目录，请确认工作区已创建且目录存在',
        tone: ok ? 'ok' : 'error',
      });
    } finally {
      if (mountedRef.current) setWorkspaceBusy(false);
    }
  }

  async function handleRecreateWorkspace() {
    if (workspaceBusy) return;
    setWorkspaceBusy(true);
    setWorkspaceNotice(null);
    try {
      const nextWs = await store.recreateMailWorkspace?.();
      if (!mountedRef.current) return;
      if (nextWs && nextWs.status === 'ready') {
        setWorkspaceNotice({ text: `已重新创建并绑定「${nextWs.title}」`, tone: 'ok' });
      } else {
        setWorkspaceNotice({ text: '重新创建默认工作区失败，请稍后重试', tone: 'error' });
      }
    } finally {
      if (mountedRef.current) setWorkspaceBusy(false);
    }
  }

  async function handleChangeWorkspaceDir() {
    if (workspaceBusy) return;
    setWorkspaceNotice(null);
    let targetId = snap.mailWorkspace?.workspaceId;
    if (connected && (!mailWorkspace || mailWorkspace.status === 'uninitialized')) {
      setWorkspaceBusy(true);
      try {
        const ws = await store.ensureMailWorkspace?.();
        if (!mountedRef.current) return;
        targetId = ws?.workspaceId ?? targetId;
      } finally {
        if (mountedRef.current) setWorkspaceBusy(false);
      }
    }
    const opened = store.editMailWorkspaceProject?.(targetId);
    if (!opened) {
      setWorkspaceNotice({ text: '请在左侧栏找到对应工作区并选择「编辑工作区」更改目录', tone: 'ok' });
    }
  }

  const mailWorkspace = snap.mailWorkspace ?? null;

  return (
    <div className="fmail-settings" data-fui-scope="">
      <h2 className="fmail-settings-page-title">
        <span className="fmail-brand-mark" aria-hidden="true"><IconMail size={14} /></span>
        <span>小原邮件设置</span>
      </h2>
      {snap.bootstrap?.legacyConflict?.detected === true ? (
        <div className="fmail-legacy-banner" role="status" data-testid="fmail-settings-legacy-conflict">
          <div className="fmail-settings-label-col">
            <span>检测到旧版外部邮件扩展仍在运行，建议在插件管理中停用旧版以启用原生对话快捷入口。</span>
            {legacyGuideOpen ? (
              <span className="fmail-settings-hint">
                步骤：打开小原 Work「设置 → 扩展与插件」，找到旧版外部邮件扩展并切换为停用，然后点击右侧「重新检测」。
              </span>
            ) : null}
          </div>
          <div className="fmail-settings-actions">
            <button
              type="button"
              className="fmail-btn fmail-btn-compact"
              aria-expanded={legacyGuideOpen}
              onClick={() => setLegacyGuideOpen((prev) => !prev)}
            >
              {legacyGuideOpen ? '收起指引' : '停用指引'}
            </button>
            <button type="button" className="fmail-btn fmail-btn-compact" onClick={() => void store.refreshBootstrap()}>
              重新检测
            </button>
          </div>
        </div>
      ) : null}

      <section className="fmail-settings-card" aria-label="邮箱连接">
        <div className="fmail-settings-card-head">
          <h3 className="fmail-settings-card-title"><IconMail size={15} /><span>邮箱连接</span></h3>
          <StatusPill
            tone={mapStatusPillTone(pill.tone)}
            label={(
              <>
                <span className="fmail-status-dot" aria-hidden="true" />
                {pill.label}
              </>
            )}
          />
        </div>
        <div className="fmail-settings-row">
          <div className="fmail-settings-meta">
            <span>企业邮箱：{auth?.email ?? '未关联'}</span>
            <span>最近验证：{lastVerifiedLabel}</span>
          </div>
          <p role="status" aria-live="polite" className="fmail-settings-copy">{copy.text}</p>
        </div>
        <div className="fmail-settings-actions">
          {auth?.state === 'authorizing' ? (
            <button type="button" className="fmail-btn" onClick={() => void store.cancelAuth()}>
              取消
            </button>
          ) : snap.offline ? (
            <button type="button" className="fmail-btn" data-variant="primary" onClick={() => void store.refreshBootstrap()}>
              重新检查连接
            </button>
          ) : copy.mode === 'start' && copy.actionLabel ? (
            <button type="button" className="fmail-btn" data-variant="primary" onClick={() => void store.startAuth()}>
              {copy.actionLabel}
            </button>
          ) : copy.mode === 'refresh' && copy.actionLabel ? (
            <button type="button" className="fmail-btn" onClick={() => void store.refreshBootstrap()}>
              {copy.actionLabel}
            </button>
          ) : connected ? (
            <button type="button" className="fmail-btn" onClick={() => void store.startAuth(true)}>
              重新验证
            </button>
          ) : null}
        </div>
      </section>

      {connected ? (
        <>
          <section className="fmail-settings-card" aria-label="同步与发送窗口">
            <h3 className="fmail-settings-card-title"><IconSliders size={15} /><span>同步与发送窗口</span></h3>

            <div className="fmail-settings-control-row">
              <div className="fmail-settings-label-col">
                {showCustomSyncSec ? (
                  <label htmlFor="fmail-sync-interval" className="fmail-settings-label">后台同步间隔</label>
                ) : (
                  <span className="fmail-settings-label">后台同步间隔</span>
                )}
                <span className="fmail-settings-hint">面板打开且无编辑草稿时静默刷新（15–3600 秒）</span>
              </div>
              <div className="fmail-settings-control-col">
                <div className="fmail-preset-group" role="group" aria-label="后台同步间隔预设">
                  {SYNC_PRESETS.map((preset) => (
                    <button
                      key={preset.sec}
                      type="button"
                      className="fmail-preset-btn"
                      data-active={syncParsed === preset.sec ? 'true' : 'false'}
                      onClick={() => {
                        setSyncDraft(String(preset.sec));
                        setSettings((s) => ({ ...s, syncIntervalSec: preset.sec }));
                      }}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className="fmail-inline-link"
                  onClick={() => setShowCustomSyncSec((prev) => !prev)}
                >
                  {showCustomSyncSec ? '收起自定义秒数' : '自定义秒数'}
                </button>
                {showCustomSyncSec ? (
                  <input
                    id="fmail-sync-interval"
                    type="number"
                    className="fmail-input fmail-settings-number"
                    aria-label="后台同步间隔（15–3600 秒）"
                    aria-invalid={syncInvalid || undefined}
                    min={15}
                    max={3600}
                    value={syncDraft}
                    onChange={(e) => setSyncDraft(e.target.value)}
                  />
                ) : null}
                {syncInvalid ? <span className="fmail-danger-note" role="alert">请输入 15–3600 之间的整数秒数</span> : null}
              </div>
            </div>

            {supportsOab ? (
              <div className="fmail-settings-control-row">
                <div className="fmail-settings-label-col">
                  {showCustomOabSec ? (
                    <label htmlFor="fmail-oab-interval" className="fmail-settings-label">通讯录刷新间隔</label>
                  ) : (
                    <span className="fmail-settings-label">通讯录刷新间隔</span>
                  )}
                  <span className="fmail-settings-hint">企业通讯录低频刷新周期（3600–86400 秒）</span>
                </div>
                <div className="fmail-settings-control-col">
                  <div className="fmail-preset-group" role="group" aria-label="通讯录刷新间隔预设">
                    {OAB_PRESETS.map((preset) => (
                      <button
                        key={preset.sec}
                        type="button"
                        className="fmail-preset-btn"
                        data-active={oabParsed === preset.sec ? 'true' : 'false'}
                        onClick={() => {
                          setOabDraft(String(preset.sec));
                          setSettings((s) => ({ ...s, oabSyncIntervalSec: preset.sec }));
                        }}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    className="fmail-inline-link"
                    onClick={() => setShowCustomOabSec((prev) => !prev)}
                  >
                    {showCustomOabSec ? '收起自定义通讯录秒数' : '自定义通讯录秒数'}
                  </button>
                  {showCustomOabSec ? (
                    <input
                      id="fmail-oab-interval"
                      type="number"
                      className="fmail-input fmail-settings-number"
                      aria-label="通讯录刷新间隔（3600–86400 秒）"
                      aria-invalid={oabInvalid || undefined}
                      min={3600}
                      max={86400}
                      value={oabDraft}
                      onChange={(e) => setOabDraft(e.target.value)}
                    />
                  ) : null}
                  {oabInvalid ? <span className="fmail-danger-note" role="alert">请输入 3600–86400 之间的整数秒数</span> : null}
                </div>
              </div>
            ) : (
              <div className="fmail-settings-control-row">
                <div className="fmail-settings-label-col">
                  <span className="fmail-settings-label">企业通讯录</span>
                  <span className="fmail-settings-hint">当前环境暂未接入企业通讯录，仅基于最近协作邮件联想。</span>
                </div>
                <StatusPill tone="neutral" label="未启用" />
              </div>
            )}

            <div className="fmail-settings-control-row">
              <div className="fmail-settings-label-col">
                {showCustomUndoMs ? (
                  <label htmlFor="fmail-undo-delay" className="fmail-settings-label">发送撤销窗口</label>
                ) : (
                  <span className="fmail-settings-label">发送撤销窗口</span>
                )}
                <span className="fmail-settings-hint">点击发送后允许本地撤销的等待时间（0–10000 毫秒）</span>
              </div>
              <div className="fmail-settings-control-col">
                <div className="fmail-preset-group" role="group" aria-label="发送撤销窗口预设">
                  {UNDO_PRESETS.map((preset) => (
                    <button
                      key={preset.ms}
                      type="button"
                      className="fmail-preset-btn"
                      data-active={undoParsed === preset.ms ? 'true' : 'false'}
                      onClick={() => {
                        setUndoDraft(String(preset.ms));
                        setSettings((s) => ({ ...s, undoDelayMs: preset.ms }));
                      }}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className="fmail-inline-link"
                  onClick={() => setShowCustomUndoMs((prev) => !prev)}
                >
                  {showCustomUndoMs ? '收起自定义毫秒' : '自定义毫秒'}
                </button>
                {showCustomUndoMs ? (
                  <input
                    id="fmail-undo-delay"
                    type="number"
                    className="fmail-input fmail-settings-number"
                    aria-label="发送撤销窗口（0–10000 毫秒）"
                    aria-invalid={undoInvalid || undefined}
                    min={0}
                    max={10000}
                    value={undoDraft}
                    onChange={(e) => setUndoDraft(e.target.value)}
                  />
                ) : null}
                {undoInvalid ? <span className="fmail-danger-note" role="alert">请输入 0–10000 之间的整数毫秒数</span> : null}
              </div>
            </div>

            <div className="fmail-settings-control-row">
              <div className="fmail-settings-label-col">
                <span className="fmail-settings-label">大附件自动下载上限</span>
                <span className="fmail-settings-hint">不超过该上限的正常附件将在后台自动缓存到本机；超大附件始终在点击时下载</span>
              </div>
              <div className="fmail-settings-control-col">
                <div className="fmail-preset-group" role="group" aria-label="大附件自动下载上限预设">
                  {AUTO_DOWNLOAD_PRESETS.map((preset) => (
                    <button
                      key={preset.bytes}
                      type="button"
                      className="fmail-preset-btn"
                      data-active={Number(settings.autoDownloadMaxBytes ?? 50 * 1024 * 1024) === preset.bytes ? 'true' : 'false'}
                      onClick={() => setSettings((s) => ({ ...s, autoDownloadMaxBytes: preset.bytes }))}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="fmail-settings-control-row fmail-settings-row-stacked">
              <div className="fmail-settings-label-col">
                <label htmlFor="fmail-signature" className="fmail-settings-label">个人邮件签名</label>
                <span className="fmail-settings-hint">新建草稿与套用模板时自动附加（纯文本，最多 2000 字）</span>
              </div>
              <div className="fmail-settings-control-col">
                <textarea
                  id="fmail-signature"
                  className="fmail-input fmail-settings-textarea"
                  aria-label="个人邮件签名"
                  maxLength={2000}
                  placeholder="例如：张三 · 平台研发部"
                  value={settings.signatureText ?? ''}
                  onChange={(e) => setSettings((s) => ({ ...s, signatureText: e.target.value }))}
                />
              </div>
            </div>

            <div className="fmail-settings-control-row fmail-settings-row-stacked">
              <div className="fmail-settings-label-col">
                <label htmlFor="fmail-internal-domains" className="fmail-settings-label">额外内部域名</label>
                <span className="fmail-settings-hint">已自动识别本企业邮箱域名，如需额外添加子公司或协作域名可按行填写</span>
              </div>
              <div className="fmail-settings-control-col">
                <textarea
                  id="fmail-internal-domains"
                  className="fmail-input fmail-settings-textarea"
                  aria-label="本机内部域名列表"
                  placeholder="corp.example"
                  value={domainsText}
                  onChange={(e) => {
                    const nextText = e.target.value;
                    setDomainsText(nextText);
                    const parsed = nextText
                      .split(/[\n,;]+/u)
                      .map((item) => item.trim().toLowerCase())
                      .filter(Boolean);
                    setSettings((s) => ({ ...s, internalDomains: parsed }));
                  }}
                />
              </div>
            </div>

            {cardNotice?.section === 'settings' ? (
              <div role="status" className={cardNotice.tone === 'error' ? 'fmail-danger-note' : 'fmail-settings-hint'}>
                {cardNotice.text}
              </div>
            ) : null}
            <div className="fmail-settings-actions">
              {dirty ? (
                <button
                  type="button"
                  className="fmail-btn"
                  disabled={busy}
                  onClick={revertSettings}
                >
                  放弃修改
                </button>
              ) : null}
              <button
                type="button"
                className="fmail-btn"
                data-variant="primary"
                disabled={busy || !dirty || hasSettingsValidationError}
                onClick={() => void saveSettings()}
              >
                保存设置
              </button>
            </div>
          </section>

          <section className="fmail-settings-card" aria-label="受保护收件人">
            <div className="fmail-settings-card-head">
              <h3 className="fmail-settings-card-title"><IconShieldCheck size={15} /><span>受保护收件人</span></h3>
              <span className="fmail-badge">{parsedProtectedLines.length} 人</span>
            </div>
            <p className="fmail-settings-hint">添加受保护邮箱地址。向名单中地址发送邮件前会要求再次确认。</p>
            {!protectedList.available ? (
              <div className="fmail-danger-note">
                当前受保护收件人策略不可用，发送已被阻止。
                {inlineConfirm.isArmed('reset_protected') ? (
                  <>
                    <button type="button" className="fmail-btn fmail-inline-action" data-variant="danger" disabled={busy} onClick={() => void resetProtected()}>
                      确认重置为空名单
                    </button>
                    <button type="button" className="fmail-btn fmail-inline-action" disabled={busy} onClick={() => inlineConfirm.disarm()}>
                      取消
                    </button>
                  </>
                ) : (
                  <button type="button" className="fmail-btn fmail-inline-action" disabled={busy} onClick={() => inlineConfirm.arm('reset_protected')}>
                    重置为空名单
                  </button>
                )}
              </div>
            ) : null}
            <div className="fmail-protected-chips" data-testid="fmail-protected-chip-editor">
              {parsedProtectedLines.map((email) => (
                <span key={email} className="fmail-protected-chip">
                  <span>{email}</span>
                  <button
                    type="button"
                    className="fmail-protected-chip-remove"
                    aria-label={`移除受保护收件人 ${email}`}
                    disabled={!protectedList.available}
                    onClick={() => removeProtectedRecipient(email)}
                  >
                    ×
                  </button>
                </span>
              ))}
              {parsedProtectedLines.length === 0 ? (
                <span className="fmail-settings-hint">暂无受保护收件人</span>
              ) : null}
            </div>
            <div className="fmail-protected-chip-form">
              <input
                type="email"
                className="fmail-input"
                aria-label="受保护收件人邮箱列表"
                placeholder="输入邮箱地址后回车或点击添加"
                value={protectedInput}
                disabled={!protectedList.available}
                aria-invalid={Boolean(protectedInputError) || invalidProtectedEmails.length > 0 || undefined}
                onChange={(e) => {
                  setProtectedInput(e.target.value);
                  if (protectedInputError) setProtectedInputError('');
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !(e.nativeEvent.isComposing || e.keyCode === 229)) {
                    e.preventDefault();
                    addProtectedRecipient();
                  }
                }}
              />
              <button
                type="button"
                className="fmail-btn"
                disabled={!protectedList.available || !protectedInput.trim()}
                onClick={addProtectedRecipient}
              >
                添加
              </button>
            </div>
            {protectedInputError ? (
              <div className="fmail-danger-note" role="alert">{protectedInputError}</div>
            ) : null}
            {invalidProtectedEmails.length > 0 ? (
              <div className="fmail-danger-note" role="alert">
                格式异常：{invalidProtectedEmails.slice(0, 3).join('、')}
              </div>
            ) : null}
            {cardNotice?.section === 'protected' ? (
              <div role="status" className={cardNotice.tone === 'error' ? 'fmail-danger-note' : 'fmail-settings-hint'}>
                {cardNotice.text}
              </div>
            ) : null}
            <div className="fmail-settings-actions">
              <button
                type="button"
                className="fmail-btn"
                data-variant="primary"
                disabled={busy || !protectedList.available || !protectedDirty || invalidProtectedEmails.length > 0}
                onClick={() => void saveProtected()}
              >
                保存名单
              </button>
            </div>
          </section>

          <section className="fmail-settings-card" aria-label="外部图片信任发件人">
            <div className="fmail-settings-card-head">
              <div className="fmail-settings-label-col">
                <h3 className="fmail-settings-card-title"><IconShieldCheck size={15} /><span>外部图片信任发件人</span></h3>
                <span className="fmail-settings-hint">打开以下发件人的正常邮件时，将自动通过安全代理加载外部图片。</span>
              </div>
              {(settings.trustedImageSenders?.length ?? 0) > 0 ? (
                inlineConfirm.isArmed('clear_trusted') ? (
                  <div className="fmail-settings-actions">
                    <button
                      type="button"
                      className="fmail-btn fmail-btn-compact"
                      data-variant="danger"
                      disabled={busy}
                      onClick={() => void updateTrustedSenders([], '已清空外部图片信任发件人')}
                    >
                      确认清空
                    </button>
                    <button
                      type="button"
                      className="fmail-btn fmail-btn-compact"
                      disabled={busy}
                      onClick={() => inlineConfirm.disarm()}
                    >
                      取消
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="fmail-btn fmail-btn-compact"
                    disabled={busy}
                    onClick={() => inlineConfirm.arm('clear_trusted')}
                  >
                    清空全部
                  </button>
                )
              ) : null}
            </div>
            {(settings.trustedImageSenders?.length ?? 0) === 0 ? (
              <p className="fmail-settings-hint">暂无信任发件人。阅读邮件时点击「始终信任此发件人」后会出现在这里。</p>
            ) : (settings.trustedImageSenders ?? []).map((email) => (
              <div key={email} className="fmail-binding-row" data-testid="fmail-trusted-image-sender-row">
                <span className="fmail-binding-label">{email}</span>
                <button
                  type="button"
                  className="fmail-btn fmail-btn-compact"
                  disabled={busy}
                  onClick={() => void updateTrustedSenders(
                    (settings.trustedImageSenders ?? []).filter((item) => item !== email),
                    `已移除信任发件人：${email}`,
                  )}
                >
                  移除
                </button>
              </div>
            ))}
            {cardNotice?.section === 'trusted' ? (
              <div role="status" className={cardNotice.tone === 'error' ? 'fmail-danger-note' : 'fmail-settings-hint'}>
                {cardNotice.text}
              </div>
            ) : null}
          </section>

          <section className="fmail-settings-card" aria-label="联系人绑定">
            <div className="fmail-settings-label-col">
              <h3 className="fmail-settings-card-title"><IconUsers size={15} /><span>联系人绑定</span></h3>
              <span className="fmail-settings-hint">将常用称呼固定映射到指定邮箱，收件人联想时优先推荐。</span>
            </div>
            <div className="fmail-binding-form">
              <input
                type="text"
                className="fmail-input"
                aria-label="常用称呼或姓名"
                placeholder="常用称呼或姓名"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
              />
              <input
                type="email"
                className="fmail-input"
                aria-label="邮箱地址"
                placeholder="邮箱地址"
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
              />
              <button type="button" className="fmail-btn" disabled={busy || !newName.trim() || !EMAIL_RE.test(newEmail.trim())} onClick={() => void addBinding()}>
                添加
              </button>
            </div>
            {bindings.length === 0 ? (
              <p className="fmail-settings-hint">暂无绑定记录。</p>
            ) : bindings.map((b) => (
              <div key={b.normalizedName} className="fmail-binding-row">
                <span className="fmail-binding-label">{b.displayName} → {b.email}</span>
                {pendingDeleteBinding === b.normalizedName ? (
                  <div className="fmail-settings-actions">
                    <button
                      type="button"
                      className="fmail-btn fmail-btn-compact"
                      data-variant="danger"
                      disabled={busy}
                      onClick={() => void removeBinding(b.normalizedName)}
                    >
                      确认删除
                    </button>
                    <button
                      type="button"
                      className="fmail-btn fmail-btn-compact"
                      disabled={busy}
                      onClick={() => setPendingDeleteBinding(null)}
                    >
                      取消
                    </button>
                  </div>
                ) : (
                  <button type="button" className="fmail-btn" disabled={busy} onClick={() => setPendingDeleteBinding(b.normalizedName)}>
                    删除
                  </button>
                )}
              </div>
            ))}
            {cardNotice?.section === 'bindings' ? (
              <div role="status" className={cardNotice.tone === 'error' ? 'fmail-danger-note' : 'fmail-settings-hint'}>
                {cardNotice.text}
              </div>
            ) : null}
          </section>
        </>
      ) : null}

      {(connected || access.isLocalReadOnly) && !snap.iamDenied ? (
          <section className="fmail-settings-card" aria-label="本地附件空间">
            {(() => {
              const quotaBytes = typeof cacheStats?.quotaBytes === 'number' ? cacheStats.quotaBytes : 0;
              const hasQuota = Number.isFinite(quotaBytes) && quotaBytes > 0;
              const usedBytes = cacheStats?.usedBytes ?? 0;
              const cleanableCount = cacheStats ? Math.max(0, (cacheStats.readyCount ?? 0) - (cacheStats.protectedCount ?? 0)) : 0;
              const protectedSuffix = (cacheStats?.protectedCount ?? 0) > 0 ? `（含 ${cacheStats?.protectedCount} 个使用中或草稿引用受保护）` : '';
              const pct = hasQuota ? Math.min(100, Math.round((usedBytes / quotaBytes) * 100)) : 0;
              const tone = hasQuota && pct >= 80 ? 'warn' : 'ok';
              return (
                <>
                  <div className="fmail-settings-card-head">
                    <div className="fmail-settings-label-col">
                      <h3 className="fmail-settings-card-title"><IconSliders size={15} /><span>本地附件空间</span></h3>
                      {cacheStatsError ? (
                        <span className="fmail-danger-note" role="alert">
                          读取本地附件空间失败。
                          <button type="button" className="fmail-inline-link" onClick={() => void loadCacheStats()}>重试</button>
                        </span>
                      ) : hasQuota ? (
                        <span className="fmail-settings-hint">
                          已缓存 {cacheStats?.readyCount ?? 0} 个附件，占用 {formatStorageBytes(usedBytes)} / {formatStorageBytes(quotaBytes)}
                          {protectedSuffix}。超出配额会自动清理最久未访问的文件，草稿引用及云端已删邮件的本地保留附件不受影响。
                        </span>
                      ) : (
                        <span className="fmail-settings-hint">
                          {cacheStats?.diskLow
                            ? `本机剩余磁盘空间不足 2 GB，已自动暂停后台静默缓存；手动点击附件仍可按需下载。已缓存 ${cacheStats?.readyCount ?? 0} 个附件，共占用 ${formatStorageBytes(usedBytes)}${protectedSuffix}。`
                            : `已缓存 ${cacheStats?.readyCount ?? 0} 个附件，共占用 ${formatStorageBytes(usedBytes)}（不限配额）${protectedSuffix}。可在需要释放空间时手动清理，草稿引用及云端已删邮件的本地保留附件不受影响。`}
                        </span>
                      )}
                    </div>
                    {inlineConfirm.isArmed('clear_cache') ? (
                      <div className="fmail-settings-actions">
                        <button
                          type="button"
                          className="fmail-btn fmail-btn-compact"
                          data-variant="danger"
                          disabled={busy}
                          onClick={() => void runMutation(async () => {
                            const res = await store.apiFetch<{
                              clearedCount: number;
                              freedBytes: number;
                              keptProtectedCount?: number;
                              residualCount?: number;
                              stats?: MailAttachmentCacheStats;
                            }>('/attachments/cache/clear', {
                              method: 'POST',
                              body: JSON.stringify({ confirm: true }),
                            });
                            if (!mountedRef.current) return;
                            inlineConfirm.disarm();
                            if (res.ok) {
                              if (res.data.stats) setCacheStats(res.data.stats);
                              const notes = [`已清理 ${res.data.clearedCount} 个本地附件`];
                              if ((res.data.keptProtectedCount ?? 0) > 0) {
                                notes.push(`保留 ${res.data.keptProtectedCount} 个受保护附件`);
                              }
                              if ((res.data.residualCount ?? 0) > 0) {
                                notes.push(`${res.data.residualCount} 个文件正被外部程序占用未能删除`);
                              }
                              showNotice(notes.join('，'), 'ok', 'cache');
                            } else {
                              showNotice('清理本地附件失败，请稍后重试', 'error', 'cache');
                            }
                          })}
                        >
                          确认清理
                        </button>
                        <button
                          type="button"
                          className="fmail-btn fmail-btn-compact"
                          disabled={busy}
                          onClick={() => inlineConfirm.disarm()}
                        >
                          取消
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="fmail-btn fmail-btn-compact"
                        disabled={!connected || busy || cacheStatsError || !cacheStats || cleanableCount === 0}
                        onClick={() => inlineConfirm.arm('clear_cache')}
                      >
                        清理本地附件
                      </button>
                    )}
                  </div>
                  {hasQuota ? (
                    <div
                      className="fmail-cache-meter"
                      data-tone={tone}
                      data-testid="fmail-settings-cache-meter"
                      aria-label={`本地附件占用 ${formatStorageBytes(usedBytes)} / ${formatStorageBytes(quotaBytes)}（${pct}%）`}
                    >
                      <span className="fmail-cache-track" aria-hidden="true">
                        <span className="fmail-cache-fill" style={{ width: `${pct}%` }} />
                      </span>
                      <span className="fmail-cache-label">
                        {formatStorageBytes(usedBytes)} / {formatStorageBytes(quotaBytes)}（{pct}%）
                      </span>
                    </div>
                  ) : (
                    <div
                      className="fmail-cache-meter"
                      data-tone={cacheStats?.diskLow ? 'danger' : 'ok'}
                      data-unlimited="true"
                      data-testid="fmail-settings-cache-meter"
                      aria-label={cacheStats?.diskLow ? `磁盘空间不足，已暂停后台静默缓存（已占用 ${formatStorageBytes(usedBytes)}）` : `本地附件占用 ${formatStorageBytes(usedBytes)}（不限配额）`}
                    >
                      <span className="fmail-cache-label">
                        {cacheStats?.diskLow
                          ? `${formatStorageBytes(usedBytes)} · 磁盘空间不足，已暂停后台缓存`
                          : `${formatStorageBytes(usedBytes)} · 不限配额`}
                      </span>
                    </div>
                  )}
                </>
              );
            })()}
            {cardNotice?.section === 'cache' ? (
              <div role="status" className={cardNotice.tone === 'error' ? 'fmail-danger-note' : 'fmail-settings-hint'}>
                {cardNotice.text}
              </div>
            ) : null}
          </section>
      ) : null}

      {connected ? (
        <section className="fmail-settings-card" aria-label="规则与模板管理">
          <div className="fmail-settings-card-head">
            <div className="fmail-settings-label-col">
              <h3 className="fmail-settings-card-title"><IconSliders size={15} /><span>规则与模板管理</span></h3>
              <span className="fmail-settings-hint">优先级分类规则、邮件知识卡片与可复用办公模板集中在主工作区管理。</span>
            </div>
            <button
              type="button"
              className="fmail-btn fmail-btn-compact"
              data-testid="fmail-settings-open-knowledge"
              onClick={() => {
                store.requestNavigation?.({ view: 'knowledge' });
                store.openMailPanel?.();
              }}
            >
              前往知识与规则
            </button>
          </div>
        </section>
      ) : null}

      {(connected || access.isLocalReadOnly) && !snap.iamDenied ? (
        <section
          className="fmail-settings-card"
          aria-label="小原邮件默认工作区"
          data-testid="fmail-settings-mail-workspace"
        >
          <div className="fmail-settings-card-head">
            <div className="fmail-settings-label-col">
              <h3 className="fmail-settings-card-title"><IconFolder size={15} /><span>小原邮件默认工作区</span></h3>
              <span className="fmail-settings-hint">集中保存与邮件相关的对话、纪要与导出文档，与邮件原始数据和附件缓存隔离。</span>
            </div>
          </div>
          <div className="fmail-ws-settings-rows">
            <div className="fmail-settings-control-row">
              <div className="fmail-settings-label-col">
                <span className="fmail-settings-label">工作区名称</span>
                <span className="fmail-settings-hint">可在左侧栏自由改名，系统不会强行覆盖你的名称</span>
              </div>
              <div className="fmail-ws-settings-value">{mailWorkspace?.title || '小原邮件工作区'}</div>
            </div>
            <div className="fmail-settings-control-row">
              <div className="fmail-settings-label-col">
                <span className="fmail-settings-label">默认工作目录</span>
                <span className="fmail-settings-hint">仅用于存放小原协助生成的纪要、摘要与导出文档，与邮件原始数据和附件缓存隔离</span>
              </div>
              <div className="fmail-ws-settings-dir-col">
                <code className="fmail-ws-settings-path">
                  {mailWorkspace?.displayDirectory || '~/Documents/xiaoyuan-work/xiaoyuan-mail-ws'}
                </code>
                <div className="fmail-settings-actions">
                  <button
                    type="button"
                    className="fmail-btn fmail-btn-compact"
                    disabled={workspaceBusy || (mailWorkspace?.status !== 'ready' && !(connected && (!mailWorkspace || mailWorkspace.status === 'uninitialized')))}
                    data-testid="fmail-ws-open-dir-btn"
                    onClick={() => void handleOpenWorkspaceDir()}
                  >
                    打开目录
                  </button>
                  <button
                    type="button"
                    className="fmail-btn fmail-btn-compact"
                    disabled={workspaceBusy || !connected || (mailWorkspace?.status !== 'ready' && (!mailWorkspace || mailWorkspace.status !== 'uninitialized'))}
                    data-testid="fmail-ws-change-dir-btn"
                    onClick={() => void handleChangeWorkspaceDir()}
                  >
                    更改目录
                  </button>
                </div>
              </div>
            </div>
            <div className="fmail-settings-control-row">
              <div className="fmail-settings-label-col">
                <span className="fmail-settings-label">交互方式</span>
                <span className="fmail-settings-hint">同封邮件默认续聊上次对话；点击「小原」时在当前页面展开对话栏</span>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={settings.embeddedChatEnabled !== false}
                className="fmail-rules-switch"
                data-checked={settings.embeddedChatEnabled !== false ? 'true' : 'false'}
                disabled={busy || !connected}
                data-testid="fmail-ws-embedded-toggle"
                onClick={() => void toggleEmbeddedChat(!(settings.embeddedChatEnabled !== false))}
              >
                {settings.embeddedChatEnabled !== false ? '已启用' : '已停用'}
              </button>
            </div>
          </div>
          {mailWorkspace?.status === 'deleted_by_user' ? (
            <div className="fmail-ws-recovery-card" role="status" data-testid="fmail-ws-recovery-card">
              <div className="fmail-ws-recovery-text">
                <IconAlertTriangle size={14} />
                <span>未检测到绑定的默认工作区「{mailWorkspace.title || '小原邮件工作区'}」（可能已被你从侧栏移除），历史邮件不受影响。</span>
              </div>
              <button
                type="button"
                className="fmail-btn fmail-btn-compact"
                data-variant="primary"
                disabled={workspaceBusy || !connected}
                data-testid="fmail-ws-recreate-btn"
                onClick={() => void handleRecreateWorkspace()}
              >
                {workspaceBusy ? '正在恢复…' : '重新创建并绑定小原邮件工作区'}
              </button>
            </div>
          ) : null}
          {workspaceNotice ? (
            <div role="status" className={workspaceNotice.tone === 'error' ? 'fmail-danger-note' : 'fmail-settings-hint'}>
              {workspaceNotice.text}
            </div>
          ) : null}
        </section>
      ) : null}

      {connected ? (
        <BriefingScheduleCard store={store} />
      ) : null}

      <section
        className="fmail-settings-card"
        aria-label="快捷键设置 → 小原邮件"
        data-testid="fmail-settings-shortcuts"
      >
        <div className="fmail-settings-card-head">
          <div className="fmail-settings-label-col">
            <h3 className="fmail-settings-card-title"><IconKeyboard size={15} /><span>快捷键设置 → 小原邮件</span></h3>
            <span className="fmail-settings-hint">保留全局 ⌘K 与 ⌘B 不被覆盖</span>
          </div>
          <span className="fmail-badge" data-tone="ok">无冲突</span>
        </div>
        <div className="fmail-shortcut-catalog">
          {shortcutCatalog.map((item) => (
            <div key={item.id} className="fmail-shortcut-catalog-row">
              <div className="fmail-shortcut-catalog-meta">
                <span>{item.label}</span>
                <span className="fmail-settings-hint">{item.scope}{item.note ? ` · ${item.note}` : ''}</span>
              </div>
              <kbd className="fmail-kbd">{formatShortcutKeysForPlatform(item.keys)}</kbd>
            </div>
          ))}
        </div>
        <span className="fmail-settings-hint">
          上方快捷键已纳入小原 Work 统一管理并可按设备改键，保留全局 {formatShortcutKeysForPlatform('⌘K')} 与 {formatShortcutKeysForPlatform('⌘B')} 不被覆盖。
        </span>
        <div className="fmail-shortcut-subhead">邮件面板内快捷键（只读，不参与全局改键）</div>
        <div className="fmail-shortcut-catalog" data-testid="fmail-settings-panel-shortcuts">
          {panelReadonlyShortcuts.map((item) => (
            <div key={item.id} className="fmail-shortcut-catalog-row">
              <div className="fmail-shortcut-catalog-meta">
                <span>{item.label}</span>
              </div>
              <kbd className="fmail-kbd">{formatShortcutKeysForPlatform(item.keys)}</kbd>
            </div>
          ))}
        </div>
      </section>

      <section className="fmail-settings-card" aria-label="停用指引" data-testid="fmail-settings-disable-guide">
        <div className="fmail-settings-card-head">
          <div className="fmail-settings-label-col">
            <h3 className="fmail-settings-card-title"><IconSliders size={15} /><span>停用指引</span></h3>
            <span className="fmail-settings-hint">
              如需暂时停止使用，可在扩展管理中关闭「小原邮件」。停用不会影响企业邮箱服务器上的原始邮件与文件夹，重新启用后即可恢复。
            </span>
          </div>
        </div>
      </section>

      {!snap.iamDenied && (connected || access.isLocalReadOnly || auth?.reason === 'account-mismatch') ? (
        <section className="fmail-settings-card fmail-settings-danger-card" aria-label="断开并清空" data-testid="fmail-settings-disconnect-card">
          <div className="fmail-settings-card-head">
            <div className="fmail-settings-label-col">
              <h3 className="fmail-settings-card-title"><IconShieldCheck size={15} /><span>断开并清空</span></h3>
              <span className="fmail-settings-hint">
                清除本机保存的邮箱会话、邮件缓存、草稿与本地附件文件；企业邮箱服务器上的邮件不受影响。
              </span>
            </div>
            {inlineConfirm.isArmed('disconnect') ? (
              <div className="fmail-settings-actions">
                <button
                  type="button"
                  className="fmail-btn fmail-btn-compact"
                  data-variant="danger"
                  disabled={busy}
                  data-testid="fmail-settings-disconnect-confirm"
                  onClick={() => void disconnectMailbox()}
                >
                  确认断开并清空
                </button>
                <button
                  type="button"
                  className="fmail-btn fmail-btn-compact"
                  disabled={busy}
                  onClick={() => inlineConfirm.disarm()}
                >
                  取消
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="fmail-btn fmail-btn-compact"
                data-variant="danger"
                disabled={busy}
                data-testid="fmail-settings-disconnect-btn"
                onClick={() => inlineConfirm.arm('disconnect')}
              >
                断开并清空
              </button>
            )}
          </div>
          {cardNotice?.section === 'disconnect' ? (
            <div role="status" className={cardNotice.tone === 'error' ? 'fmail-danger-note' : 'fmail-settings-hint'}>
              {cardNotice.text}
            </div>
          ) : null}
        </section>
      ) : null}

      <details className="fmail-diag-drawer">
        <summary className="fmail-diag-summary"><IconActivity size={14} /><span>环境诊断</span></summary>
        <div className="fmail-diag-body">
          <div className="fmail-diag-row">
            <span>连接状态</span>
            <span>{pill.label}</span>
          </div>
          <div className="fmail-diag-row">
            <span>邮件服务</span>
            <span>{snap.bootstrap?.transport?.available ? '可用' : '不可用'}</span>
          </div>
          <div className="fmail-diag-row">
            <span>文件夹角色识别</span>
            <span>{supportsFolderRole ? '支持' : '未启用'}</span>
          </div>
          <div className="fmail-diag-row">
            <span>已发送箱核对</span>
            <span>{supportsSentLookup ? '支持' : '未启用'}</span>
          </div>
          <div className="fmail-diag-row">
            <span>企业通讯录</span>
            <span>{supportsOab ? '已启用' : '未接入'}</span>
          </div>
          <div className="fmail-diag-row">
            <span>附件安全下载</span>
            <span>{supportsAttachmentDownload ? '支持' : '未启用'}</span>
          </div>
          <div className="fmail-diag-row">
            <span>本机文件操作</span>
            <span>{supportsNativeFileActions ? '支持' : '未启用'}</span>
          </div>
          <div className="fmail-diag-row">
            <span>发后撤回</span>
            <span>{supportsRecall ? '支持' : '未启用'}</span>
          </div>
          <div className="fmail-diag-row">
            <span>自动定时晨报</span>
            <span>{supportsScheduledBriefing ? '支持' : '未启用'}</span>
          </div>
          <div className="fmail-diag-row">
            <span>同步 / 撤销参数</span>
            <span>{settings.syncIntervalSec} 秒 / {settings.undoDelayMs} 毫秒</span>
          </div>
        </div>
      </details>

      {notice && !cardNotice ? <div role="status" aria-live="polite" className="fmail-settings-notice" data-tone={noticeTone}>{notice}</div> : null}
    </div>
  );
}
