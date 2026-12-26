import * as React from 'react';
import { Compose } from './Compose.tsx';
import { DraftsPanel } from './DraftsPanel.tsx';
import { FolderPicker } from './FolderPicker.tsx';
import { MailList } from './MailList.tsx';
import { Reader } from './Reader.tsx';
import { SendJobStatus } from './SendJobStatus.tsx';
import {
  authCopyFor,
  type DraftListItem,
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
  const [nextCursor, setNextCursor] = React.useState<string | null>(null);
  const [loadingMore, setLoadingMore] = React.useState(false);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [detail, setDetail] = React.useState<MailDetail | null>(null);
  const [loadingList, setLoadingList] = React.useState(false);
  const [loadingDetail, setLoadingDetail] = React.useState(false);
  const [syncing, setSyncing] = React.useState(false);
  const [mobileView, setMobileView] = React.useState<'list' | 'reader'>('list');
  const [composeDraft, setComposeDraft] = React.useState<DraftSnapshot | null>(null);
  const [jobs, setJobs] = React.useState<SendJobSnapshot[]>([]);
  const [draftsOpen, setDraftsOpen] = React.useState(false);
  const [drafts, setDrafts] = React.useState<DraftListItem[]>([]);
  const [loadingDrafts, setLoadingDrafts] = React.useState(false);
  const [draftsError, setDraftsError] = React.useState('');

  const headingRef = React.useRef<HTMLHeadingElement | null>(null);
  const loginButtonRef = React.useRef<HTMLButtonElement | null>(null);
  const prevAuthState = React.useRef<string | null>(null);
  const composeDraftRef = React.useRef<DraftSnapshot | null>(null);

  React.useEffect(() => store.subscribe(() => setSnap(store.getSnapshot())), [store]);

  React.useEffect(() => {
    void store.refreshBootstrap();
  }, [store]);

  React.useEffect(() => {
    if (!snap.statusMessage) return undefined;
    const timer = window.setTimeout(() => store.announce(''), 3500);
    return () => window.clearTimeout(timer);
  }, [snap.statusMessage, store]);

  composeDraftRef.current = composeDraft;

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
      detailReqIdRef.current += 1;
      listReqIdRef.current += 1;
      setSelectedId(null);
      setDetail(null);
      setMessages([]);
      setNextCursor(null);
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
      if (!composeDraftRef.current) headingRef.current?.focus();
    } else if (prevAuthState.current === 'authorizing' && nextState === 'needs-login' && auth?.reason === 'cancelled') {
      store.announce('已取消登录');
      if (!composeDraftRef.current) loginButtonRef.current?.focus();
    }
    prevAuthState.current = nextState;
  }, [auth?.reason, auth?.state, store]);

  const activeFolderIdRef = React.useRef(activeFolderId);
  activeFolderIdRef.current = activeFolderId;
  const nextCursorRef = React.useRef<string | null>(null);
  const listReqIdRef = React.useRef(0);
  const detailReqIdRef = React.useRef(0);
  const creatingDraftRef = React.useRef(false);
  const syncingRef = React.useRef(false);
  const autoSyncRef = React.useRef(false);
  const draftsSeqRef = React.useRef(0);

  const loadFolderMessages = React.useCallback(async (
    folderId: string,
    cursor: string | null = null,
    append = false,
  ) => {
    const reqId = append ? listReqIdRef.current : ++listReqIdRef.current;
    if (append) setLoadingMore(true);
    else setLoadingList(true);
    try {
      const params = new URLSearchParams({ limit: '50' });
      if (folderId) params.set('folder', folderId);
      if (cursor) params.set('cursor', cursor);
      const res = await store.apiFetch<{ items: MailListItem[]; nextCursor?: string | null }>(
        `/messages?${params.toString()}`,
      );
      if (reqId !== listReqIdRef.current) return;
      if (res.ok) {
        const page = res.data.items ?? [];
        setMessages((prev) => {
          if (!append) return page;
          const seen = new Set(prev.map((item) => item.id));
          return [...prev, ...page.filter((item) => !seen.has(item.id))];
        });
        const next = res.data.nextCursor ?? null;
        nextCursorRef.current = next;
        setNextCursor(next);
      } else {
        store.announce(append ? '加载更多邮件失败，请稍后重试' : '邮件列表加载失败，请稍后重试');
      }
    } finally {
      if (reqId === listReqIdRef.current) {
        if (append) setLoadingMore(false);
        else setLoadingList(false);
      }
    }
  }, [store]);

  const loadMailbox = React.useCallback(async (): Promise<number | null> => {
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
      if (jRes.ok) setJobs(jRes.data.items);
      return fRes.data.folders.length;
    }
    store.announce('文件夹加载失败，请稍后重试');
    return null;
  }, [loadFolderMessages, store]);

  React.useEffect(() => {
    if (!isConnected) {
      autoSyncRef.current = false;
      return undefined;
    }
    let cancelled = false;
    void (async () => {
      const folderCount = await loadMailbox();
      if (cancelled || folderCount !== 0 || autoSyncRef.current) return;
      autoSyncRef.current = true;
      const syncRes = await store.apiFetch('/sync', { method: 'POST', body: JSON.stringify({}) });
      if (cancelled) return;
      if (!syncRes.ok) {
        store.announce('首次同步失败，请点击“刷新同步”重试');
        return;
      }
      await loadMailbox();
      if (!cancelled) store.announce('邮箱同步完成');
    })();
    return () => {
      cancelled = true;
    };
  }, [isConnected, loadMailbox, store]);

  const openMessage = React.useCallback(async (id: string) => {
    const reqId = ++detailReqIdRef.current;
    setSelectedId(id);
    setMobileView('reader');
    setLoadingDetail(true);
    try {
      const res = await store.apiFetch<MailDetail>(`/messages/${encodeURIComponent(id)}`);
      if (reqId !== detailReqIdRef.current) return;
      if (res.ok) {
        setDetail(res.data);
      } else {
        setDetail(null);
        store.announce(res.code === 'NOT_FOUND' ? '邮件不存在或已不可访问' : '打开邮件失败，请稍后重试');
      }
    } finally {
      if (reqId === detailReqIdRef.current) setLoadingDetail(false);
    }
  }, [store]);

  const handleSync = React.useCallback(async () => {
    if (syncingRef.current || !isConnected) return;
    syncingRef.current = true;
    setSyncing(true);
    try {
      const res = await store.apiFetch('/sync', { method: 'POST', body: JSON.stringify({}) });
      if (res.ok) {
        await loadMailbox();
        store.announce('同步完成');
      } else {
        store.announce('同步失败，请检查网络后重试');
      }
    } finally {
      syncingRef.current = false;
      setSyncing(false);
    }
  }, [isConnected, loadMailbox, store]);

  const openDraftById = React.useCallback(async (draftId: string): Promise<boolean> => {
    if (composeDraftRef.current) {
      store.announce('请先保存或收起当前草稿');
      return false;
    }
    const res = await store.apiFetch<DraftSnapshot>(`/drafts/${encodeURIComponent(draftId)}`);
    if (!res.ok) {
      store.announce('草稿加载失败，请稍后重试');
      return false;
    }
    if (res.data.state !== 'active' || res.data.lockedByJobId) {
      store.announce('该草稿正在发送处理中，暂不可编辑');
      return false;
    }
    setComposeDraft(res.data);
    return true;
  }, [store]);

  const openDraftFor = React.useCallback(async (kind: 'new' | 'reply' | 'reply_all' | 'forward', sourceMessageId?: string) => {
    if (composeDraftRef.current) {
      store.announce('请先保存或收起当前草稿');
      return;
    }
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
      if (!createRes.ok) {
        store.announce('创建草稿失败，请稍后重试');
        return;
      }
      const getRes = await store.apiFetch<DraftSnapshot>(`/drafts/${encodeURIComponent(createRes.data.draftId)}`);
      if (getRes.ok) setComposeDraft(getRes.data);
      else store.announce('加载新草稿失败，请稍后重试');
    } finally {
      creatingDraftRef.current = false;
    }
  }, [store]);

  const refreshDrafts = React.useCallback(async () => {
    const seq = ++draftsSeqRef.current;
    setLoadingDrafts(true);
    setDraftsError('');
    const res = await store.apiFetch<{ items: DraftListItem[] }>('/drafts?state=active&limit=50');
    if (seq !== draftsSeqRef.current) return;
    if (res.ok) {
      setDrafts(res.data.items ?? []);
      setDraftsError('');
    } else {
      setDraftsError('草稿列表加载失败，请稍后重试');
    }
    setLoadingDrafts(false);
  }, [store]);

  const showDrafts = React.useCallback(() => {
    setDraftsOpen(true);
    void refreshDrafts();
  }, [refreshDrafts]);

  const changeFolder = React.useCallback((nextId: string) => {
    if (nextId === activeFolderIdRef.current) return;
    detailReqIdRef.current += 1;
    activeFolderIdRef.current = nextId;
    setActiveFolderId(nextId);
    setSelectedId(null);
    setDetail(null);
    setMessages([]);
    nextCursorRef.current = null;
    setNextCursor(null);
    void loadFolderMessages(nextId);
  }, [loadFolderMessages]);

  const loadMoreMessages = React.useCallback(() => {
    const cursor = nextCursorRef.current;
    if (!cursor || loadingMore) return;
    void loadFolderMessages(activeFolderIdRef.current, cursor, true);
  }, [loadFolderMessages, loadingMore]);

  // Panel-scoped keyboard shortcuts (040A §5.2).
  React.useEffect(() => {
    if (!panelActive || !isConnected || composeDraft || draftsOpen) return;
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
  }, [composeDraft, detail, draftsOpen, isConnected, messages, openDraftFor, openMessage, panelActive, selectedId]);

  // Local skeleton before first GET /bootstrap returns (never flashes login screen).
  if (!snap.initialized) {
    return (
      <div className="fmail-root">
        <div className="fmail-auth-card" aria-busy="true">
          <div className="fmail-skeleton-line fmail-skeleton-sm" />
          <div className="fmail-skeleton-line fmail-skeleton-md" />
          <span role="status" aria-live="polite" className="fmail-auth-copy">
            正在检查邮箱连接…
          </span>
        </div>
      </div>
    );
  }

  // Non-connected view (first login, authorizing, unavailable, IAM denied).
  // Keep the workspace mounted whenever a local draft is open so a re-auth /
  // authorizing transition can never discard unsaved text.
  const keepWorkspaceForDraft = Boolean(composeDraft);
  if (!isConnected && !isExpired && !keepWorkspaceForDraft) {
    const copy = authCopyFor(auth, snap.iamDenied);
    return (
      <div className="fmail-root">
        <div className="fmail-auth-card">
          <h1 className="fmail-title" ref={headingRef} tabIndex={-1}>连接企业邮箱</h1>
          {auth?.email && !snap.iamDenied ? (
            <div className="fmail-auth-email">{auth.email}</div>
          ) : null}
          <p role="status" aria-live="polite" className="fmail-auth-copy">{copy.text}</p>
          {snap.offline ? (
            <p role="status" className="fmail-offline-note">当前网络不可用，连接恢复后会自动重新检查。</p>
          ) : null}
          {!snap.iamDenied && auth?.state === 'needs-login' ? (
            <p className="fmail-auth-hint">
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
            ) : !auth && !snap.iamDenied ? (
              <button type="button" className="fmail-btn" onClick={() => void store.refreshBootstrap()}>
                重试
              </button>
            ) : null}
          </div>
        </div>
      </div>
    );
  }

  const authCopy = authCopyFor(auth, snap.iamDenied);

  return (
    <div className="fmail-root">
      {snap.statusMessage ? (
        <div className="fmail-toast" role="status" aria-live="polite">{snap.statusMessage}</div>
      ) : null}

      <header className="fmail-topbar">
        <div className="fmail-topbar-left">
          <h1 className="fmail-title" ref={headingRef} tabIndex={-1}>小原邮件</h1>
          {folders.length > 0 ? (
            <FolderPicker folders={folders} activeFolderId={activeFolderId} onSelect={changeFolder} />
          ) : null}
        </div>
        <div className="fmail-topbar-right">
          <button type="button" className="fmail-btn" disabled={syncing || !isConnected} onClick={() => void handleSync()}>
            {syncing ? '同步中…' : '刷新同步'}
          </button>
          <button type="button" className="fmail-btn" disabled={!isConnected} onClick={showDrafts}>
            草稿
          </button>
          <button
            type="button"
            className="fmail-btn"
            data-variant="primary"
            disabled={!isConnected || Boolean(composeDraft)}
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

      {!isConnected ? (
        <div className="fmail-banner" role="status">
          <span>{authCopy.text}</span>
          <div className="fmail-topbar-right">
            {auth?.state === 'authorizing' ? (
              <button type="button" className="fmail-btn" onClick={() => void store.cancelAuth()}>
                取消
              </button>
            ) : authCopy.mode === 'start' && authCopy.actionLabel ? (
              <button type="button" className="fmail-btn" data-variant="primary" onClick={() => void store.startAuth()}>
                {authCopy.actionLabel}
              </button>
            ) : authCopy.mode === 'refresh' && authCopy.actionLabel ? (
              <button type="button" className="fmail-btn" onClick={() => void store.refreshBootstrap()}>
                {authCopy.actionLabel}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {snap.offline ? (
        <div className="fmail-banner fmail-offline-banner" role="status">
          当前网络不可用，正在保留当前编辑内容并自动重连。
        </div>
      ) : null}

      <SendJobStatus
        jobs={jobs}
        store={store}
        onJobUpdated={(updated) => setJobs((prev) => prev.map((j) => (j.id === updated.id ? updated : j)))}
        onDraftReopen={openDraftById}
      />

      <main className="fmail-main-grid" data-mobile-view={mobileView}>
        <section className="fmail-list-col" aria-label="邮件列表栏">
          <MailList
            items={messages}
            selectedId={selectedId}
            onSelect={(id) => void openMessage(id)}
            loading={loadingList}
            hasMore={Boolean(nextCursor)}
            loadingMore={loadingMore}
            onLoadMore={loadMoreMessages}
            onSync={() => void handleSync()}
            syncing={syncing}
            connected={isConnected}
          />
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
          sessionExpired={!isConnected}
          onClose={() => setComposeDraft(null)}
          onJobCreated={(job) => setJobs((prev) => [job, ...prev])}
        />
      ) : null}

      {draftsOpen ? (
        <DraftsPanel
          items={drafts}
          loading={loadingDrafts}
          error={draftsError}
          onOpen={(draftId) => {
            void openDraftById(draftId).then((opened) => {
              if (opened) setDraftsOpen(false);
            });
          }}
          onClose={() => setDraftsOpen(false)}
          onRetry={() => void refreshDrafts()}
        />
      ) : null}
    </div>
  );
}
