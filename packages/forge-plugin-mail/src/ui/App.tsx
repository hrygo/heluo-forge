import * as React from 'react';
import { Compose } from './Compose.tsx';
import { MailList } from './MailList.tsx';
import { Reader } from './Reader.tsx';
import { SendJobStatus } from './SendJobStatus.tsx';
import {
  authCopyFor,
  type DraftSnapshot,
  type MailDetail,
  type MailFolder,
  type MailListItem,
  type MailSharedStore,
  type SendJobSnapshot,
} from './types.ts';

export interface AppProps {
  store: MailSharedStore;
  panelActive?: boolean;
  onOpenSettings?: () => void;
}

export function App({ store, panelActive = true, onOpenSettings }: AppProps) {
  const [snap, setSnap] = React.useState(() => store.getSnapshot());
  const [folders, setFolders] = React.useState<MailFolder[]>([]);
  const [activeFolderId, setActiveFolderId] = React.useState<string>('');
  const [messages, setMessages] = React.useState<MailListItem[]>([]);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [detail, setDetail] = React.useState<MailDetail | null>(null);
  const [loadingList, setLoadingList] = React.useState(false);
  const [loadingDetail, setLoadingDetail] = React.useState(false);
  const [syncing, setSyncing] = React.useState(false);
  const [mobileView, setMobileView] = React.useState<'list' | 'reader'>('list');
  const [composeDraft, setComposeDraft] = React.useState<DraftSnapshot | null>(null);
  const [jobs, setJobs] = React.useState<SendJobSnapshot[]>([]);

  const headingRef = React.useRef<HTMLHeadingElement | null>(null);
  const loginButtonRef = React.useRef<HTMLButtonElement | null>(null);
  const prevAuthState = React.useRef<string | null>(null);

  React.useEffect(() => store.subscribe(() => setSnap(store.getSnapshot())), [store]);

  React.useEffect(() => {
    void store.refreshBootstrap();
  }, [store]);

  const auth = snap.bootstrap?.auth ?? null;
  const isConnected = !snap.iamDenied && auth?.state === 'connected';
  const isExpired = !snap.iamDenied && auth?.state === 'needs-login' && auth.reason === 'session-expired';

  // Poll GET /bootstrap every 1s ONLY while `authorizing` (max 300s, pause on hidden).
  React.useEffect(() => {
    if (auth?.state !== 'authorizing') return;
    const deadline = Date.now() + 300_000;
    let timer = 0;
    const onVis = () => {
      if (!document.hidden) void store.refreshBootstrap();
    };
    const tick = () => {
      if (Date.now() > deadline) {
        window.clearInterval(timer);
        document.removeEventListener('visibilitychange', onVis);
        return;
      }
      if (document.hidden) return;
      void store.refreshBootstrap();
    };
    timer = window.setInterval(tick, 1000);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [auth?.state, store]);

  // Clear in-memory message body & workspace lists when session expires or IAM is denied.
  React.useEffect(() => {
    if (!isConnected) {
      setSelectedId(null);
      setDetail(null);
      setMessages([]);
      setFolders([]);
      setJobs([]);
    }
    if (snap.iamDenied) {
      setComposeDraft(null);
    }
  }, [isConnected, snap.iamDenied]);

  // Focus & screen-reader announcements on auth state transitions (040K §8.3).
  React.useEffect(() => {
    const nextState = auth?.state ?? null;
    if (prevAuthState.current === 'authorizing' && nextState === 'connected') {
      store.announce('企业邮箱已连接');
      headingRef.current?.focus();
    } else if (prevAuthState.current === 'authorizing' && nextState === 'needs-login' && auth?.reason === 'cancelled') {
      store.announce('已取消登录');
      loginButtonRef.current?.focus();
    }
    prevAuthState.current = nextState;
  }, [auth?.reason, auth?.state, store]);

  const activeFolderIdRef = React.useRef(activeFolderId);
  activeFolderIdRef.current = activeFolderId;
  const listReqIdRef = React.useRef(0);
  const detailReqIdRef = React.useRef(0);
  const creatingDraftRef = React.useRef(false);

  const loadFolderMessages = React.useCallback(async (folderId: string) => {
    const reqId = ++listReqIdRef.current;
    setLoadingList(true);
    try {
      const qs = folderId ? `?folder=${encodeURIComponent(folderId)}&limit=50` : '?limit=50';
      const res = await store.apiFetch<{ items: MailListItem[] }>(`/messages${qs}`);
      if (reqId !== listReqIdRef.current) return;
      if (res.ok) {
        setMessages(res.data.items);
      }
    } finally {
      if (reqId === listReqIdRef.current) setLoadingList(false);
    }
  }, [store]);

  const loadMailbox = React.useCallback(async () => {
    const [fRes, jRes] = await Promise.all([
      store.apiFetch<{ folders: MailFolder[] }>('/folders'),
      store.apiFetch<{ items: SendJobSnapshot[] }>('/send-jobs?limit=5'),
    ]);
    if (fRes.ok) {
      setFolders(fRes.data.folders);
      const currentFolderId = activeFolderIdRef.current;
      const preferred = fRes.data.folders.find((f) => f.id === currentFolderId)
        ?? fRes.data.folders.find((f) => f.role === 'inbox')
        ?? fRes.data.folders[0];
      const nextId = preferred?.id ?? '';
      activeFolderIdRef.current = nextId;
      setActiveFolderId(nextId);
      await loadFolderMessages(nextId);
    }
    if (jRes.ok) setJobs(jRes.data.items);
  }, [loadFolderMessages, store]);

  React.useEffect(() => {
    if (isConnected) {
      void loadMailbox();
    }
  }, [isConnected, loadMailbox]);

  const openMessage = React.useCallback(async (id: string) => {
    const reqId = ++detailReqIdRef.current;
    setSelectedId(id);
    setMobileView('reader');
    setLoadingDetail(true);
    try {
      const res = await store.apiFetch<MailDetail>(`/messages/${encodeURIComponent(id)}`);
      if (reqId !== detailReqIdRef.current) return;
      if (res.ok) setDetail(res.data);
    } finally {
      if (reqId === detailReqIdRef.current) setLoadingDetail(false);
    }
  }, [store]);

  const handleSync = React.useCallback(async () => {
    setSyncing(true);
    try {
      const res = await store.apiFetch('/sync', { method: 'POST', body: JSON.stringify({}) });
      if (res.ok) {
        await loadMailbox();
        store.announce('同步完成');
      }
    } finally {
      setSyncing(false);
    }
  }, [loadMailbox, store]);

  const openDraftFor = React.useCallback(async (kind: 'new' | 'reply' | 'reply_all' | 'forward', sourceMessageId?: string) => {
    if (creatingDraftRef.current) return;
    creatingDraftRef.current = true;
    try {
      const createRes = await store.apiFetch<{ draftId: string; revision: number; draftDigest: string }>('/drafts', {
        method: 'POST',
        body: JSON.stringify({
          kind,
          ...(sourceMessageId ? { sourceMessageId } : {}),
          to: [],
          cc: [],
          bcc: [],
          subject: '',
          text: '',
        }),
      });
      if (!createRes.ok) return;
      const getRes = await store.apiFetch<DraftSnapshot>(`/drafts/${encodeURIComponent(createRes.data.draftId)}`);
      if (getRes.ok) setComposeDraft(getRes.data);
    } finally {
      creatingDraftRef.current = false;
    }
  }, [store]);

  // Panel-scoped keyboard shortcuts (040A §5.2).
  React.useEffect(() => {
    if (!panelActive || !isConnected || composeDraft) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) return;

      const key = event.key.toLowerCase();
      if ((key === 'j' || key === 'arrowdown') && messages.length > 0) {
        event.preventDefault();
        const idx = messages.findIndex((m) => m.id === selectedId);
        const next = messages[Math.min(messages.length - 1, idx + 1)];
        if (next) void openMessage(next.id);
      } else if ((key === 'k' || key === 'arrowup') && messages.length > 0) {
        event.preventDefault();
        const idx = messages.findIndex((m) => m.id === selectedId);
        const next = messages[Math.max(0, (idx < 0 ? 1 : idx) - 1)];
        if (next) void openMessage(next.id);
      } else if (key === 'c') {
        event.preventDefault();
        void openDraftFor('new');
      } else if (key === 'r' && detail && detail.spamState !== 'spam') {
        event.preventDefault();
        void openDraftFor('reply', detail.id);
      } else if (key === 'a' && detail && detail.spamState !== 'spam') {
        event.preventDefault();
        void openDraftFor('reply_all', detail.id);
      } else if (key === 'f' && detail && detail.spamState !== 'spam') {
        event.preventDefault();
        void openDraftFor('forward', detail.id);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [composeDraft, detail, isConnected, messages, openDraftFor, openMessage, panelActive, selectedId]);

  // Local skeleton before first GET /bootstrap returns (never flashes login screen).
  if (!snap.initialized) {
    return (
      <div className="fmail-root">
        <div className="fmail-auth-card" aria-busy="true">
          <div className="fmail-skeleton-line" />
          <div className="fmail-skeleton-line" style={{ width: '65%' }} />
          <span role="status" aria-live="polite" style={{ fontSize: '13px' }}>
            正在检查邮箱连接…
          </span>
        </div>
      </div>
    );
  }

  // Non-connected view (first login, authorizing, unavailable, IAM denied).
  if (!isConnected && !isExpired) {
    const copy = authCopyFor(auth, snap.iamDenied);
    return (
      <div className="fmail-root">
        <div className="fmail-auth-card">
          <h1 className="fmail-title" ref={headingRef} tabIndex={-1}>连接企业邮箱</h1>
          {auth?.email && !snap.iamDenied ? (
            <div className="fmail-auth-email">{auth.email}</div>
          ) : null}
          <p role="status" aria-live="polite" style={{ margin: 0, fontSize: '13px' }}>{copy.text}</p>
          {!snap.iamDenied && auth?.state === 'needs-login' ? (
            <p style={{ margin: 0, fontSize: '12px', color: 'var(--fmail-text-muted)' }}>
              邮箱账号由当前企业身份自动确定。登录只在企业邮箱官方页面进行，小原 Work 不保存邮箱密码。
            </p>
          ) : null}
          <div className="fmail-topbar-right">
            {auth?.state === 'authorizing' ? (
              <button type="button" className="fmail-btn" onClick={() => void store.cancelAuth()}>
                取消
              </button>
            ) : copy.mode === 'start' && copy.actionLabel ? (
              <button
                ref={loginButtonRef}
                type="button"
                className="fmail-btn"
                data-variant="primary"
                onClick={() => void store.startAuth()}
              >
                {copy.actionLabel}
              </button>
            ) : copy.mode === 'refresh' && copy.actionLabel ? (
              <button type="button" className="fmail-btn" onClick={() => void store.refreshBootstrap()}>
                {copy.actionLabel}
              </button>
            ) : null}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="fmail-root">
      <div className="fmail-sr-only" role="status" aria-live="polite">{snap.statusMessage}</div>

      <header className="fmail-topbar">
        <div className="fmail-topbar-left">
          <h1 className="fmail-title" ref={headingRef} tabIndex={-1}>小原邮件</h1>
          {folders.length > 0 ? (
            <select
              className="fmail-select"
              style={{ width: 'auto' }}
              aria-label="选择文件夹"
              value={activeFolderId}
              onChange={(event) => {
                const nextId = event.target.value;
                setActiveFolderId(nextId);
                void loadFolderMessages(nextId);
              }}
            >
              {folders.map((folder) => (
                <option key={folder.id} value={folder.id}>
                  {folder.name}{typeof folder.unreadCount === 'number' ? ` (${folder.unreadCount})` : ''}
                </option>
              ))}
            </select>
          ) : null}
        </div>
        <div className="fmail-topbar-right">
          <button type="button" className="fmail-btn" disabled={syncing || isExpired} onClick={() => void handleSync()}>
            {syncing ? '同步中…' : '刷新同步'}
          </button>
          <button
            type="button"
            className="fmail-btn"
            data-variant="primary"
            disabled={isExpired}
            onClick={() => void openDraftFor('new')}
          >
            写邮件
          </button>
          {onOpenSettings ? (
            <button type="button" className="fmail-btn" onClick={onOpenSettings}>
              设置
            </button>
          ) : null}
        </div>
      </header>

      {isExpired ? (
        <div className="fmail-banner" role="status">
          <span>邮箱连接已过期，重新验证后继续。</span>
          <button type="button" className="fmail-btn" data-variant="primary" onClick={() => void store.startAuth()}>
            重新验证
          </button>
        </div>
      ) : null}

      <SendJobStatus
        jobs={jobs}
        store={store}
        onJobUpdated={(updated) => setJobs((prev) => prev.map((j) => (j.id === updated.id ? updated : j)))}
      />

      <main className="fmail-main-grid" data-mobile-view={mobileView}>
        <section className="fmail-list-col" aria-label="邮件列表栏">
          <MailList items={messages} selectedId={selectedId} onSelect={(id) => void openMessage(id)} loading={loadingList} />
        </section>
        <section className="fmail-reader-col" aria-label="邮件阅读区">
          <Reader
            message={detail}
            loading={loadingDetail}
            onBack={() => setMobileView('list')}
            onReply={(kind, msg) => void openDraftFor(kind, msg.id)}
          />
        </section>
      </main>

      {composeDraft ? (
        <Compose
          key={composeDraft.draftId}
          draft={composeDraft}
          store={store}
          sessionExpired={isExpired}
          onClose={() => setComposeDraft(null)}
          onJobCreated={(job) => setJobs((prev) => [job, ...prev])}
        />
      ) : null}
    </div>
  );
}
