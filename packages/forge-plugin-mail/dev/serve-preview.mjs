#!/usr/bin/env node
/**
 * Zero-config local preview server for `@heluo/forge-plugin-mail` (`dev/preview.html`).
 * Bundles `dev/mock-host.ts` and the UI surfaces in memory via local `esbuild`
 * so light/dark visual verification covers F1–F20 (incl. simulated chat host slots).
 * Excluded from published package `files`.
 */
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const DEV_DIR = dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = dirname(DEV_DIR);
const PORT = Math.max(0, Number.parseInt(process.env.PORT ?? '4179', 10) || 4179);

const ENTRY_SOURCE = `
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { createPreviewBootstrap, installPreviewFetchMock } from './mock-host.ts';
import { App } from '../src/ui/App.tsx';
import { ComposerCapsule } from '../src/ui/ComposerCapsule.tsx';
import { GlobalToast } from '../src/ui/GlobalToast.tsx';
import { MailAssistantActions } from '../src/ui/MailAssistantActions.tsx';
import { MailAuthTurnCard, MailToolViewCard } from '../src/ui/MailChatCards.tsx';
import { MailCompanionHeaderButton } from '../src/ui/MailCompanionHeaderButton.tsx';
import { MailComposerDock } from '../src/ui/MailComposerDock.tsx';
import { MailInputDock } from '../src/ui/MailInputDock.tsx';
import { MailRightPane } from '../src/ui/MailRightPane.tsx';
import { MailUserTextReference } from '../src/ui/MailUserTextReference.tsx';
import { QuickOverlay } from '../src/ui/QuickOverlay.tsx';
import { Settings } from '../src/ui/Settings.tsx';
import '../lib/client.js';

installPreviewFetchMock();

const listeners = new Set();
const bootstrap = createPreviewBootstrap();
const state = {
  initialized: true,
  iamDenied: false,
  loading: false,
  offline: false,
  syncBusy: false,
  bootstrap,
  unreadCount: bootstrap.unreadCount,
  priorityUnreadCount: 2,
  outstandingCommitmentsCount: 1,
  relayBanner: {
    kind: 'job',
    id: 'job_demo',
    draftId: 'dr_demo',
    state: 'pending_undo',
    label: '待发送（可撤销）',
    cancelBefore: new Date(Date.now() + 30_000).toISOString(),
    recipientSummary: 'Bob',
    undoWindowMs: 4500,
  },
  quickOverlayOpen: false,
  rightPaneOpenBySession: { 'preview-sid': true },
  rightPaneTargetBySession: { 'preview-sid': { mode: 'read', messageId: 'm_001' } },
  linkedContextBySession: { 'preview-sid': { messageId: 'm_001', folderId: 'inbox', subject: 'Q4 架构评审方案', spamState: 'clean' } },
  handoffGuidanceBySession: { 'preview-sid': { text: '已同步建议回复至右侧伴读草稿 · 发信仍需人工确认', messageId: 'm_001', folderId: 'inbox' } },
  statusMessage: '',
  statusNonce: 0,
  toastItem: null,
};

const emit = (patch) => {
  Object.assign(state, patch);
  for (const fn of listeners) fn();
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
  refreshBootstrap: async () => {},
  startAuth: async () => {},
  cancelAuth: async () => {},
  announce(msg) {
    const nonce = (state.statusNonce || 0) + 1;
    emit({ statusMessage: msg, statusNonce: nonce, toastItem: { id: 't_' + nonce, kind: 'info', message: msg, expiresAt: Date.now() + 3500 } });
  },
  showToast(item) {
    const nonce = (state.statusNonce || 0) + 1;
    emit({ statusNonce: nonce, toastItem: item ? { id: 't_' + nonce, ...item } : null });
  },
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
  getActiveSessionId: () => 'preview-sid',
};

function ChatHostShowcase() {
  return React.createElement('div', { style: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 340px', gap: 16, padding: 16, height: '100%', boxSizing: 'border-box' } },
    React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
      React.createElement('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } },
        React.createElement('strong', null, '对话宿主模拟（F8 / F17–F20）'),
        React.createElement(MailCompanionHeaderButton, { store, sessionId: 'preview-sid' }),
      ),
      React.createElement(MailUserTextReference, { store, sessionId: 'preview-sid', node: { data: { ref: 'forge-mail:msg:m_001', kind: 'msg', targetId: 'm_001', label: 'Q4 架构评审方案' } } }),
      React.createElement(MailToolViewCard, { store, toolName: 'forge_mail_today', payload: { kind: 'mail-today', count: 3, unreadCount: 4 } }),
      React.createElement(MailAuthTurnCard, { store }),
      React.createElement(MailAssistantActions, { store, sessionId: 'preview-sid', turnText: '收到方案，预计周四前完成评审反馈。', isMailTurn: true }),
      React.createElement(MailInputDock, { store, sessionId: 'preview-sid' }),
      React.createElement(MailComposerDock, { store, sessionId: 'preview-sid' }),
    ),
    React.createElement(MailRightPane, { store, sessionId: 'preview-sid' }),
  );
}

let mode = 'mail';
const mainRoot = createRoot(document.getElementById('root'));
const capsuleRoot = createRoot(document.getElementById('fmail-capsule-slot'));
const renderAll = () => {
  capsuleRoot.render(React.createElement(ComposerCapsule, { store }));
  mainRoot.render(React.createElement(React.Fragment, null,
    mode === 'mail'
      ? React.createElement(App, { store, onOpenSettings: () => { mode = 'settings'; renderAll(); } })
      : mode === 'settings'
        ? React.createElement(Settings, { store })
        : React.createElement(ChatHostShowcase),
    React.createElement(QuickOverlay, { store }),
    React.createElement(GlobalToast, { store }),
  ));
};

document.getElementById('btn-view-mail')?.addEventListener('click', () => { mode = 'mail'; renderAll(); });
document.getElementById('btn-view-settings')?.addEventListener('click', () => { mode = 'settings'; renderAll(); });
document.getElementById('btn-view-chat')?.addEventListener('click', () => { mode = 'chat'; renderAll(); });
document.getElementById('btn-w-1056')?.addEventListener('click', () => { document.getElementById('preview-stage').style.width = '1056px'; });
document.getElementById('btn-w-1216')?.addEventListener('click', () => { document.getElementById('preview-stage').style.width = '1216px'; });
document.getElementById('btn-w-480')?.addEventListener('click', () => { document.getElementById('preview-stage').style.width = '480px'; });
document.getElementById('btn-theme')?.addEventListener('click', (e) => {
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
const html = readFileSync(join(DEV_DIR, 'preview.html'));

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
  res.end('Not Found');
});

server.listen(PORT, '127.0.0.1', () => {
  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : PORT;
  console.log(`mail-preview ready at http://127.0.0.1:${actualPort}/`);
});
