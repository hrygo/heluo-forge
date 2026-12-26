import * as React from 'react';
import {
  authCopyFor,
  type ContactBinding,
  type MailSettings,
  type MailSharedStore,
} from './types.ts';

export interface SettingsProps {
  store: MailSharedStore;
}

export function Settings({ store }: SettingsProps) {
  const [snap, setSnap] = React.useState(() => store.getSnapshot());
  const [settings, setSettings] = React.useState<MailSettings>({
    syncIntervalSec: 60,
    oabSyncIntervalSec: 21600,
    undoDelayMs: 4500,
    updatedAt: null,
  });
  const [bindings, setBindings] = React.useState<ContactBinding[]>([]);
  const [protectedList, setProtectedList] = React.useState<{ status: string; version: number | null; recipientsText: string; available: boolean }>({
    status: 'ready',
    version: 1,
    recipientsText: '',
    available: true,
  });
  const [newName, setNewName] = React.useState('');
  const [newEmail, setNewEmail] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [notice, setNotice] = React.useState('');
  const mountedRef = React.useRef(true);

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  React.useEffect(() => store.subscribe(() => setSnap(store.getSnapshot())), [store]);

  const auth = snap.bootstrap?.auth ?? null;
  const connected = auth?.state === 'connected';

  React.useEffect(() => {
    if (!connected) return;
    let cancelled = false;
    void (async () => {
      const [sRes, bRes, pRes] = await Promise.all([
        store.apiFetch<MailSettings>('/settings'),
        store.apiFetch<{ bindings: ContactBinding[] }>('/contact-bindings'),
        store.apiFetch<{ status: string; version: number | null; recipients: string[]; available: boolean }>('/protected-recipients'),
      ]);
      if (cancelled) return;
      if (sRes.ok) setSettings(sRes.data);
      if (bRes.ok) setBindings(bRes.data.bindings);
      if (pRes.ok) {
        setProtectedList({
          status: pRes.data.status,
          version: pRes.data.version,
          recipientsText: (pRes.data.recipients ?? []).join('\n'),
          available: pRes.data.available,
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [connected, store]);

  const copy = authCopyFor(auth, snap.iamDenied);
  const lastVerifiedLabel = auth?.lastVerifiedAt && !Number.isNaN(Date.parse(auth.lastVerifiedAt))
    ? new Date(auth.lastVerifiedAt).toLocaleString('zh-CN')
    : '尚未验证';

  async function saveSettings() {
    if (busy) return;
    setBusy(true);
    try {
      const res = await store.apiFetch<MailSettings>('/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          syncIntervalSec: Number(settings.syncIntervalSec),
          oabSyncIntervalSec: Number(settings.oabSyncIntervalSec),
          undoDelayMs: Number(settings.undoDelayMs),
        }),
      });
      if (!mountedRef.current) return;
      if (res.ok) {
        setSettings(res.data);
        setNotice('已保存邮件设置');
      } else {
        setNotice('设置数值超出允许范围');
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  async function addBinding() {
    if (busy) return;
    setBusy(true);
    try {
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
        setNotice('已保存联系人绑定');
      } else {
        setNotice('请填写有效的姓名与邮箱');
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  async function removeBinding(normalizedName: string) {
    if (busy) return;
    setBusy(true);
    try {
      const res = await store.apiFetch(`/contact-bindings/${encodeURIComponent(normalizedName)}`, { method: 'DELETE' });
      if (!mountedRef.current) return;
      if (!res.ok) {
        setNotice('移除联系人绑定失败，请稍后重试');
        return;
      }
      const refreshed = await store.apiFetch<{ bindings: ContactBinding[] }>('/contact-bindings');
      if (!mountedRef.current) return;
      if (refreshed.ok) setBindings(refreshed.data.bindings);
      setNotice('已移除联系人绑定');
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  async function saveProtected() {
    if (busy) return;
    if (protectedList.version === null) {
      setNotice('受保护名单当前不可用，请先重置或刷新后重试');
      return;
    }
    setBusy(true);
    try {
      const recipients = protectedList.recipientsText
        .split(/[\n,;]+/u)
        .map((item) => item.trim())
        .filter(Boolean);
      const res = await store.apiFetch<{ version: number; status: string }>('/protected-recipients', {
        method: 'PUT',
        body: JSON.stringify({ expectedVersion: protectedList.version, recipients }),
      });
      if (!mountedRef.current) return;
      if (res.ok) {
        setProtectedList((prev) => ({ ...prev, version: res.data.version, status: res.data.status, available: true }));
        setNotice('已保存受保护收件人名单');
      } else {
        setNotice('保存失败，请确认邮箱格式或刷新后重试');
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  async function resetProtected() {
    if (busy) return;
    setBusy(true);
    try {
      const res = await store.apiFetch<{ version: number; status: string; recipients: string[] }>('/protected-recipients/reset', {
        method: 'POST',
        body: JSON.stringify({ confirm: true }),
      });
      if (!mountedRef.current) return;
      if (res.ok) {
        setProtectedList({ status: res.data.status, version: res.data.version, recipientsText: '', available: true });
        setNotice('已重置受保护收件人名单');
      } else {
        setNotice('重置受保护收件人名单失败，请稍后重试');
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  return (
    <div className="fmail-settings">
      <section className="fmail-settings-card" aria-label="邮箱连接">
        <h3 className="fmail-title">邮箱连接</h3>
        <div className="fmail-list-row-head">
          <span>企业邮箱：{auth?.email ?? '未关联'}</span>
          <span>最近验证：{lastVerifiedLabel}</span>
        </div>
        <p role="status" aria-live="polite" style={{ margin: 0, fontSize: '13px' }}>{copy.text}</p>
        {auth?.state === 'authorizing' ? (
          <div>
            <button type="button" className="fmail-btn" onClick={() => void store.cancelAuth()}>
              取消
            </button>
          </div>
        ) : copy.mode === 'start' && copy.actionLabel ? (
          <div>
            <button type="button" className="fmail-btn" data-variant="primary" onClick={() => void store.startAuth()}>
              {copy.actionLabel}
            </button>
          </div>
        ) : copy.mode === 'refresh' && copy.actionLabel ? (
          <div>
            <button type="button" className="fmail-btn" onClick={() => void store.refreshBootstrap()}>
              {copy.actionLabel}
            </button>
          </div>
        ) : null}
      </section>

      {connected ? (
        <>
          <section className="fmail-settings-card" aria-label="同步与发送窗口">
            <h3 className="fmail-title">同步与发送窗口</h3>
            <label>
              后台同步间隔（15–3600 秒）
              <input
                type="number"
                className="fmail-input"
                min={15}
                max={3600}
                value={settings.syncIntervalSec}
                onChange={(e) => setSettings((s) => ({ ...s, syncIntervalSec: Number(e.target.value) }))}
              />
            </label>
            <label>
              通讯录刷新间隔（3600–86400 秒）
              <input
                type="number"
                className="fmail-input"
                min={3600}
                max={86400}
                value={settings.oabSyncIntervalSec}
                onChange={(e) => setSettings((s) => ({ ...s, oabSyncIntervalSec: Number(e.target.value) }))}
              />
            </label>
            <label>
              发送撤销窗口（0–10000 毫秒）
              <input
                type="number"
                className="fmail-input"
                min={0}
                max={10000}
                value={settings.undoDelayMs}
                onChange={(e) => setSettings((s) => ({ ...s, undoDelayMs: Number(e.target.value) }))}
              />
            </label>
            <div>
              <button type="button" className="fmail-btn" data-variant="primary" disabled={busy} onClick={() => void saveSettings()}>
                保存设置
              </button>
            </div>
          </section>

          <section className="fmail-settings-card" aria-label="受保护收件人">
            <h3 className="fmail-title">受保护收件人</h3>
            <p style={{ margin: 0, fontSize: '12px' }}>每行一个邮箱地址。向名单中地址发送邮件前会要求再次确认。</p>
            {!protectedList.available ? (
              <div className="fmail-danger-note">
                当前受保护收件人策略不可用，发送已被阻止。
                <button type="button" className="fmail-btn" style={{ marginLeft: '8px' }} disabled={busy} onClick={() => void resetProtected()}>
                  重置为空名单
                </button>
              </div>
            ) : null}
            <textarea
              className="fmail-input"
              rows={4}
              value={protectedList.recipientsText}
              onChange={(e) => setProtectedList((p) => ({ ...p, recipientsText: e.target.value }))}
            />
            <div>
              <button type="button" className="fmail-btn" disabled={busy} onClick={() => void saveProtected()}>
                保存名单
              </button>
            </div>
          </section>

          <section className="fmail-settings-card" aria-label="联系人绑定">
            <h3 className="fmail-title">联系人绑定</h3>
            <div style={{ display: 'flex', gap: '8px' }}>
              <input
                type="text"
                className="fmail-input"
                placeholder="常用称呼或姓名"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
              />
              <input
                type="email"
                className="fmail-input"
                placeholder="邮箱地址"
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
              />
              <button type="button" className="fmail-btn" disabled={busy} onClick={() => void addBinding()}>
                添加
              </button>
            </div>
            {bindings.map((b) => (
              <div key={b.normalizedName} className="fmail-list-row-head">
                <span>{b.displayName} → {b.email}</span>
                <button type="button" className="fmail-btn" disabled={busy} onClick={() => void removeBinding(b.normalizedName)}>
                  删除
                </button>
              </div>
            ))}
          </section>
        </>
      ) : null}

      {notice ? <div role="status" aria-live="polite">{notice}</div> : null}
    </div>
  );
}
