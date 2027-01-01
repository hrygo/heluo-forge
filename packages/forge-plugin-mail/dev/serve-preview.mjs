#!/usr/bin/env node
/**
 * Zero-config local preview server for `@heluo/forge-plugin-mail` (`dev/preview.html`).
 * Bundles `dev/mock-host.ts` and the UI surfaces in memory via local `esbuild`
 * and injects the exact plugin CSS stack so light/dark visual verification covers
 * F1–F20 (incl. simulated chat host slots).
 * Excluded from published package `files`.
 */
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const DEV_DIR = dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = dirname(DEV_DIR);
const FORGE_UI_SRC = resolve(PKG_ROOT, '../forge-ui/src');
const STYLES_DIR = join(PKG_ROOT, 'src/ui/styles');
const PORT = Math.max(0, Number.parseInt(process.env.PORT ?? '4179', 10) || 4179);

const COMBINED_PLUGIN_CSS = [
  readFileSync(join(FORGE_UI_SRC, 'tokens.css'), 'utf8'),
  readFileSync(join(FORGE_UI_SRC, 'patterns.css'), 'utf8'),
  ...[
    'tokens.css',
    'layout.css',
    'list-reader.css',
    'compose.css',
    'overlays.css',
    'capsule-overlay.css',
    'workbench.css',
    'chat-cards.css',
  ].map((file) => readFileSync(join(STYLES_DIR, file), 'utf8')),
].join('\n');

const ENTRY_SOURCE = `
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { createPreviewBootstrap, installPreviewFetchMock } from './mock-host.ts';
import { App } from '../src/ui/App.tsx';
import { ComposerCapsule } from '../src/ui/ComposerCapsule.tsx';
import { GlobalToast } from '../src/ui/GlobalToast.tsx';
import { MailActionCardBody, MAIL_CREATE_TODO_ACTION } from '../src/ui/MailActionCardBody.tsx';
import { MailAssistantActions } from '../src/ui/MailAssistantActions.tsx';
import { MAIL_AUTH_TURN_KEY, MailAuthTurnCard, MailToolViewCard } from '../src/ui/MailChatCards.tsx';
import { MailCompanionHeaderButton } from '../src/ui/MailCompanionHeaderButton.tsx';
import { MailComposerDock } from '../src/ui/MailComposerDock.tsx';
import { MailInputDock } from '../src/ui/MailInputDock.tsx';
import { MailRightPane } from '../src/ui/MailRightPane.tsx';
import { MailSendLifecycleCard } from '../src/ui/MailSendLifecycleCard.tsx';
import { MailUserTextReference } from '../src/ui/MailUserTextReference.tsx';
import { QuickOverlay } from '../src/ui/QuickOverlay.tsx';
import { Settings } from '../src/ui/Settings.tsx';

document.documentElement.dataset.dsThemeSource = 'manual';
installPreviewFetchMock();

const previewAddr = (local, domain = 'corp.example') => [local, domain].join('@');

const listeners = new Set();
const bootstrap = createPreviewBootstrap();
let pendingNav = null;
const pendingHandoffs = new Map();
let activeMode = 'mail';
const state = {
  initialized: true,
  iamDenied: false,
  loading: false,
  offline: false,
  syncBusy: false,
  syncInFlight: false,
  inputDockMounted: false,
  globalToastMounted: false,
  bootstrap,
  unreadCount: bootstrap.unreadCount,
  priorityUnreadCount: 2,
  outstandingCommitmentsCount: 1,
  relayBanner: {
    kind: 'job',
    id: 'job_demo',
    draftId: 'dr_demo_1',
    state: 'pending_undo',
    label: '待发送（可撤销）',
    cancelBefore: new Date(Date.now() + 30_000).toISOString(),
    recipientSummary: 'Bob',
    undoWindowMs: 30_000,
  },
  quickOverlayOpen: false,
  rightPaneOpenBySession: { 'preview-sid': true },
  rightPaneTargetBySession: { 'preview-sid': { mode: 'read', messageId: 'm_101', folderId: 'inbox' } },
  linkedContextBySession: { 'preview-sid': { messageId: 'm_101', folderId: 'inbox', subject: 'Q1 预算审批与架构风险评审', spamState: 'clean' } },
  handoffGuidanceBySession: { 'preview-sid': { text: '已同步建议回复至右侧伴读草稿 · 发信仍需人工确认', messageId: 'm_101', folderId: 'inbox' } },
  chatSendCardBySession: {},
  pendingNavigation: null,
  statusMessage: '',
  statusNonce: 0,
  toastItem: null,
};

const emit = (patch) => {
  Object.assign(state, patch);
  for (const fn of listeners) fn();
};

let renderAll = () => {};
const setMode = (nextMode) => {
  activeMode = nextMode;
  renderAll();
};

const store = {
  getSnapshot: () => ({ ...state }),
  subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  async apiFetch(path, init = {}) {
    const res = await fetch('/mail/v1' + path, {
      ...init,
      headers: { 'content-type': 'application/json', 'x-heluo-mail': '1', ...(init.headers || {}) },
    });
    const text = await res.text();
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch { data = {}; }
    if (res.ok) return { ok: true, status: res.status, data };
    return { ok: false, status: res.status, code: data?.error?.code || 'ERROR', message: data?.error?.message || '', details: data?.error?.details };
  },
  refreshBootstrap: async () => {
    const res = await store.apiFetch('/bootstrap');
    if (res.ok) {
      emit({
        bootstrap: res.data,
        unreadCount: res.data.unreadCount ?? state.unreadCount,
        relayBanner: res.data.relayBanner ?? state.relayBanner,
      });
    }
  },
  startAuth: async () => {
    await store.apiFetch('/auth/start', { method: 'POST', body: '{}' });
    await store.refreshBootstrap();
  },
  cancelAuth: async () => {
    await store.apiFetch('/auth/cancel', { method: 'POST', body: '{}' });
    await store.refreshBootstrap();
  },
  announce(msg) {
    const nonce = (state.statusNonce || 0) + 1;
    emit({ statusMessage: msg, statusNonce: nonce, toastItem: msg ? { id: 't_' + nonce, kind: 'info', message: msg, expiresAt: Date.now() + 3500 } : null });
  },
  showToast(item) {
    const nonce = (state.statusNonce || 0) + 1;
    emit({ statusMessage: item?.message || '', statusNonce: nonce, toastItem: item ? { id: 't_' + nonce, ...item } : null });
  },
  setInputDockMounted: (mounted) => emit({ inputDockMounted: Boolean(mounted) }),
  setGlobalToastMounted: (mounted) => emit({ globalToastMounted: Boolean(mounted) }),
  setActiveDraftCount: (count) => emit({ bootstrap: { ...state.bootstrap, activeDraftCount: count } }),
  setSummaryCounts: (counts) => emit({ ...counts }),
  setQuickOverlayOpen: (open) => emit({ quickOverlayOpen: Boolean(open) }),
  setRightPaneOpen: (open, sid) => emit({ rightPaneOpenBySession: { ...state.rightPaneOpenBySession, [sid || 'preview-sid']: Boolean(open) } }),
  toggleRightPane: (sid) => {
    const key = sid || 'preview-sid';
    emit({ rightPaneOpenBySession: { ...state.rightPaneOpenBySession, [key]: !state.rightPaneOpenBySession[key] } });
    return true;
  },
  openRightPane: (target, sid) => {
    const key = sid || 'preview-sid';
    emit({
      rightPaneOpenBySession: { ...state.rightPaneOpenBySession, [key]: true },
      rightPaneTargetBySession: { ...state.rightPaneTargetBySession, [key]: target },
    });
    return true;
  },
  setLinkedContext: (ctx, sid) => {
    const key = sid || 'preview-sid';
    emit({ linkedContextBySession: { ...state.linkedContextBySession, [key]: ctx } });
  },
  clearLinkedContext: (sid) => {
    const key = sid || 'preview-sid';
    const next = { ...state.linkedContextBySession };
    delete next[key];
    emit({ linkedContextBySession: next });
  },
  setHandoffGuidance: (g, sid) => {
    const key = sid || 'preview-sid';
    const next = { ...state.handoffGuidanceBySession };
    if (g) next[key] = g; else delete next[key];
    emit({ handoffGuidanceBySession: next });
  },
  setChatSendCard: (card, sid) => {
    const key = sid || 'preview-sid';
    const next = { ...state.chatSendCardBySession };
    if (card) next[key] = card; else delete next[key];
    emit({ chatSendCardBySession: next });
  },
  clearChatSendCard: (sid) => {
    const key = sid || 'preview-sid';
    const next = { ...state.chatSendCardBySession };
    delete next[key];
    emit({ chatSendCardBySession: next });
  },
  openMailPanel: () => { setMode('mail'); return true; },
  openChatView: () => { setMode('chat'); return true; },
  openPeerPanel: (peer) => { store.announce('预览态模拟跳转外部模块：' + peer); return true; },
  requestNavigation: (nav) => { pendingNav = nav; emit({ pendingNavigation: nav }); },
  consumeNavigation: () => {
    const out = pendingNav;
    pendingNav = null;
    if (state.pendingNavigation) emit({ pendingNavigation: null });
    return out;
  },
  handoffToSession: async (payload) => {
    const sid = 'preview-sid';
    pendingHandoffs.set(sid, payload);
    store.claimSessionHandoff(sid);
    setMode('chat');
    return 'session';
  },
  handoffToChatDraft: async (text) => {
    store.announce('已模拟填入对话草稿（' + String(text || '').slice(0, 24) + '…）');
    return 'draft';
  },
  claimSessionHandoff: (sid) => {
    const key = sid || 'preview-sid';
    const payload = pendingHandoffs.get(key) || null;
    if (payload) {
      pendingHandoffs.delete(key);
      if (payload.guidanceText) store.setHandoffGuidance({ text: payload.guidanceText, messageId: payload.messageId, folderId: payload.folderId }, key);
      store.setLinkedContext({ messageId: payload.messageId, folderId: payload.folderId, subject: payload.subject, spamState: payload.spamState || 'clean' }, key);
      store.openRightPane({ mode: payload.mode || 'read', messageId: payload.messageId, folderId: payload.folderId }, key);
    }
    return payload;
  },
  consumeSessionHandoff: (sid) => store.claimSessionHandoff(sid),
  registerContextMenuDispatcher: () => () => {},
  ensureMailWorkspace: async () => ({
    supported: true,
    status: 'ready',
    workspaceId: 'ws-mail-preview',
    title: '小原邮件WS',
    directory: '~/Documents/xiaoyuan-work/xiaoyuan-mail-ws',
    displayDirectory: '~/Documents/xiaoyuan-work/xiaoyuan-mail-ws',
    defaultDirectory: '~/Documents/xiaoyuan-work/xiaoyuan-mail-ws',
    directoryAvailable: true,
  }),
  refreshMailWorkspace: async () => ({
    supported: true,
    status: 'ready',
    workspaceId: 'ws-mail-preview',
    title: '小原邮件WS',
    directory: '~/Documents/xiaoyuan-work/xiaoyuan-mail-ws',
    displayDirectory: '~/Documents/xiaoyuan-work/xiaoyuan-mail-ws',
    defaultDirectory: '~/Documents/xiaoyuan-work/xiaoyuan-mail-ws',
    directoryAvailable: true,
  }),
  setEmbeddedChatOpen: (open) => emit({
    embeddedChat: { ...(state.embeddedChat || { sessionId: null, workspaceId: 'ws-mail-preview', workspaceTitle: '小原邮件WS', linkedMessageId: null, linkedFolderId: null, linkedSubject: null, pendingPrompt: null, pendingPromptNonce: 0, resumed: false, status: 'unavailable', error: null }), open: Boolean(open) },
  }),
  setEmbeddedChatState: (patch) => emit({
    embeddedChat: { ...(state.embeddedChat || { open: false, sessionId: null, workspaceId: 'ws-mail-preview', workspaceTitle: '小原邮件WS', linkedMessageId: null, linkedFolderId: null, linkedSubject: null, pendingPrompt: null, pendingPromptNonce: 0, resumed: false, status: 'unavailable', error: null }), ...patch },
  }),
  closeEmbeddedChat: () => emit({
    embeddedChat: { ...(state.embeddedChat || { sessionId: null, workspaceId: 'ws-mail-preview', workspaceTitle: '小原邮件WS', linkedMessageId: null, linkedFolderId: null, linkedSubject: null, pendingPrompt: null, pendingPromptNonce: 0, resumed: false, status: 'unavailable', error: null }), open: false },
  }),
  getShortcutCatalog: () => [],
  getActiveSessionId: () => 'preview-sid',
};

function ChatHostShowcase() {
  const [snap, setSnap] = React.useState(() => store.getSnapshot());
  React.useEffect(() => store.subscribe(() => setSnap(store.getSnapshot())), []);
  const paneOpen = Boolean(snap.rightPaneOpenBySession?.['preview-sid']);
  return React.createElement('div', { style: { display: 'grid', gridTemplateColumns: paneOpen ? 'minmax(0, 1fr) 340px' : 'minmax(0, 1fr)', gap: 16, padding: 16, height: '100%', boxSizing: 'border-box' } },
    React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0, overflow: 'auto' } },
      React.createElement('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } },
        React.createElement('strong', null, '对话宿主模拟（F8 / F17–F20）'),
        React.createElement(MailCompanionHeaderButton, { store, sessionId: 'preview-sid' }),
      ),
      React.createElement(MailUserTextReference, { store, sessionId: 'preview-sid', node: { data: { ref: 'forge-mail:msg:m_101', kind: 'msg', targetId: 'm_101', label: 'Q1 预算审批与架构风险评审' } } }),
      React.createElement(MailToolViewCard, {
        store,
        block: {
          meta: {
            kind: 'mail-today',
            headline: '今日 1 封紧急、2 封重要待处理，1 项派单等待回执确认。',
            viewCounts: { today: 3, waiting: 1, following: 0 },
            items: [{ id: 'm_101', folderId: 'inbox', subject: 'Q1 预算审批与架构风险评审', sender: 'Alice', priority: 'P0', replied: false }],
          },
        },
      }),
      React.createElement(MailAuthTurnCard, {
        store,
        turn: {
          data: {
            get: (k) => k === MAIL_AUTH_TURN_KEY ? {
              auth: {
                kind: 'mail-auth-required',
                code: 'MAIL_NOT_LOGGED_IN',
                reason: 'initial',
                email: bootstrap.auth.email,
                webmailHost: 'mail.corp.example',
                canStartAuth: true,
                message: '预览示例：未连接时的对话内引导卡片。',
              },
            } : null,
          },
        },
      }),
      React.createElement('strong', { style: { fontSize: 12, marginTop: 4 } }, '对话待办行动卡（F24）'),
      React.createElement(MailActionCardBody, {
        store,
        proposal: {
          cardId: 'ac_f24_demo_1',
          action: MAIL_CREATE_TODO_ACTION,
          title: '跟进一季度预算审批风险清单',
          brief: '将这封正常邮件登记为本地邮件待办，截止日期为 2027-01-05。',
          details: {
            title: '跟进一季度预算审批风险清单',
            messageId: 'm_101',
            dueDate: '2027-01-05',
            priority: 'high',
          },
        },
        act: async (verb) => ({
          status: 'settled',
          decision: {
            cardId: 'ac_f24_demo_1',
            action: MAIL_CREATE_TODO_ACTION,
            phase: verb === 'dismiss' ? 'dismissed' : 'created',
            data: verb === 'dismiss' ? {} : { todoId: 'todo_demo1234', todoStatus: 'open' },
          },
        }),
      }),
      React.createElement(MailActionCardBody, {
        store,
        proposal: {
          cardId: 'ac_f24_demo_2',
          action: MAIL_CREATE_TODO_ACTION,
          title: '提交周四发布窗口值班名单',
          brief: '已登记至本地邮件待办并与数据库对账。',
          details: {
            title: '提交周四发布窗口值班名单',
            messageId: 'm_102',
            dueDate: '2027-01-02',
            priority: 'normal',
            waitingOn: '李明',
          },
        },
        decision: {
          cardId: 'ac_f24_demo_2',
          action: MAIL_CREATE_TODO_ACTION,
          phase: 'reconciled',
          data: { todoId: 'todo_demo5678', todoStatus: 'done' },
        },
        act: async () => ({ status: 'refused', reason: 'unavailable' }),
      }),
      React.createElement('strong', { style: { fontSize: 12, marginTop: 4 } }, '对话流四态发信生命周期（F22）'),
      React.createElement(MailSendLifecycleCard, {
        store,
        sessionId: 'preview-sid',
        cardOverride: {
          phase: 'draft',
          draftId: 'dr_f22_1',
          to: [previewAddr('alice'), previewAddr('bob')],
          cc: [previewAddr('lead')],
          subject: 'Re: Q1 预算审批与架构风险评审',
          text: '收到方案，预计周四前完成评审反馈，风险清单已附。',
          attachmentCount: 1,
          updatedAt: Date.now(),
        },
      }),
      React.createElement(MailSendLifecycleCard, {
        store,
        sessionId: 'preview-sid',
        cardOverride: {
          phase: 'undo_countdown',
          draftId: 'dr_f22_2',
          sendJobId: 'sj_f22_2',
          to: [previewAddr('bob')],
          subject: '项目周报同步',
          text: '本周进度正常。',
          cancelBefore: new Date(Date.now() + 3600).toISOString(),
          undoWindowMs: 4500,
          updatedAt: Date.now(),
        },
      }),
      React.createElement(MailSendLifecycleCard, {
        store,
        sessionId: 'preview-sid',
        cardOverride: {
          phase: 'sent',
          sendJobId: 'sj_f22_3',
          to: [previewAddr('team')],
          subject: '迭代上线通知',
          text: '已按计划完成灰度。',
          updatedAt: Date.now(),
        },
      }),
      React.createElement(MailSendLifecycleCard, {
        store,
        sessionId: 'preview-sid',
        cardOverride: {
          phase: 'blocked',
          draftId: 'dr_f22_4',
          draftDigest: 'dig_f22_4',
          confirmationId: 'cnf_f22_4',
          to: [previewAddr('external', 'partner.example')],
          subject: '合作方案核对',
          text: '含外部受保护收件人示例。',
          errorCode: 'DLP_CONFIRM_REQUIRED',
          challenges: [{ kind: 'protected_recipients', matchedAddresses: [previewAddr('external', 'partner.example')], count: 1 }],
          updatedAt: Date.now(),
        },
      }),
      React.createElement(MailAssistantActions, { store, sessionId: 'preview-sid', turnText: '收到方案，预计周四前完成评审反馈。', isMailTurn: true }),
      React.createElement(MailInputDock, { store, sessionId: 'preview-sid' }),
      React.createElement(MailComposerDock, { store, sessionId: 'preview-sid' }),
    ),
    paneOpen ? React.createElement(MailRightPane, { store, sessionId: 'preview-sid' }) : null,
  );
}

const mainRoot = createRoot(document.getElementById('root'));
const capsuleRoot = createRoot(document.getElementById('fmail-capsule-slot'));
renderAll = () => {
  capsuleRoot.render(React.createElement(ComposerCapsule, { store }));
  mainRoot.render(React.createElement(React.Fragment, null,
    activeMode === 'mail'
      ? React.createElement(App, { store, onOpenSettings: () => setMode('settings') })
      : activeMode === 'settings'
        ? React.createElement(Settings, { store })
        : React.createElement(ChatHostShowcase),
    React.createElement(QuickOverlay, { store }),
    React.createElement(GlobalToast, { store }),
  ));
};

document.getElementById('btn-view-mail')?.addEventListener('click', () => setMode('mail'));
document.getElementById('btn-view-settings')?.addEventListener('click', () => setMode('settings'));
document.getElementById('btn-view-chat')?.addEventListener('click', () => setMode('chat'));
document.getElementById('btn-w-1056')?.addEventListener('click', () => { document.getElementById('preview-stage').style.width = '1056px'; });
document.getElementById('btn-w-1216')?.addEventListener('click', () => { document.getElementById('preview-stage').style.width = '1216px'; });
document.getElementById('btn-w-480')?.addEventListener('click', () => { document.getElementById('preview-stage').style.width = '480px'; });
document.getElementById('btn-theme')?.addEventListener('click', (e) => {
  document.documentElement.dataset.dsThemeSource = 'manual';
  const dark = document.body.hasAttribute('data-ds-dark-theme');
  if (dark) {
    document.body.removeAttribute('data-ds-dark-theme');
    document.body.setAttribute('data-ds-theme-light', 'true');
    e.currentTarget.textContent = '切换深色';
  } else {
    document.body.removeAttribute('data-ds-theme-light');
    document.body.setAttribute('data-ds-dark-theme', 'true');
    e.currentTarget.textContent = '切换浅色';
  }
});
renderAll();
`;

const buildRes = await esbuild.build({
  stdin: {
    contents: ENTRY_SOURCE,
    resolveDir: DEV_DIR,
    sourcefile: 'preview-entry.tsx',
    loader: 'tsx',
  },
  bundle: true,
  write: false,
  format: 'iife',
  platform: 'browser',
  target: ['es2022'],
  absWorkingDir: PKG_ROOT,
  nodePaths: [join(PKG_ROOT, 'node_modules')],
  define: { 'process.env.NODE_ENV': '"development"' },
});

const bundleJs = buildRes.outputFiles[0].contents;
const rawHtml = readFileSync(join(DEV_DIR, 'preview.html'), 'utf8');
const styleTag = `<style data-plugin-css="@heluo/forge-plugin-mail/client.css">\n${COMBINED_PLUGIN_CSS}\n</style>`;
const html = rawHtml.replace('</head>', `${styleTag}\n</head>`);

const server = createServer((req, res) => {
  const url = (req.url ?? '/').split('?', 1)[0];
  if (url === '/preview-bundle.js') {
    res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-store' });
    res.end(bundleJs);
    return;
  }
  if (url === '/' || url === '/preview.html') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(html);
    return;
  }
  res.writeHead(404);
  res.end('not found');
});

server.listen(PORT, '127.0.0.1', () => {
  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : PORT;
  console.log(`forge-plugin-mail preview running at http://127.0.0.1:${actualPort}`);
});
