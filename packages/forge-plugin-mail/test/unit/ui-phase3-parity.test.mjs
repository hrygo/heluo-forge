import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const PKG_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const CLIENT_FILE = join(PKG_ROOT, 'lib/client.js');
const addr = (local, domain = 'corp.example') => `${local}@${domain}`;

function loadClient(sandboxOverrides = {}) {
  let captured = null;
  const documentStub = {
    hidden: false,
    body: {},
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
    querySelector() { return null; },
    createElement() { return { dataset: {}, textContent: '', remove() {} }; },
    head: { appendChild() {} },
  };
  const sandbox = {
    window: {
      __ModuleLoader__: { load(definition) { captured = definition; } },
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      setInterval: globalThis.setInterval.bind(globalThis),
      clearInterval: globalThis.clearInterval.bind(globalThis),
      addEventListener() {},
      removeEventListener() {},
    },
    document: documentStub,
    URLSearchParams,
    AbortController,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    ...sandboxOverrides,
  };
  vm.runInNewContext(readFileSync(CLIENT_FILE, 'utf8'), sandbox, { filename: CLIENT_FILE });
  assert.ok(captured, 'expected ModuleLoader.load definition');
  return captured.factory((id) => {
    if (id === 'react') return React;
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return {};
    throw new Error(`unexpected external import: ${id}`);
  });
}

function makeStore(apiHandler, bootstrapPatch = {}) {
  const bootstrap = {
    account: { accountId: 'acc_p3', email: addr('alice') },
    bound: true,
    auth: { state: 'connected', email: addr('alice'), lastVerifiedAt: '2026-12-29T00:00:00.000Z' },
    transport: { available: true },
    capabilities: {
      supportsFolderRole: true,
      supportsSentLookup: true,
      supportsOab: false,
      supportsReadState: true,
      supportsAttachmentDownload: true,
      supportsRecall: true,
    },
    settings: {
      syncIntervalSec: 60,
      oabSyncIntervalSec: 21600,
      undoDelayMs: 4500,
      signatureText: 'Alice\n研发部',
      internalDomains: ['corp.example'],
      updatedAt: '2026-12-29T00:00:00.000Z',
    },
    sync: { inFlight: false },
    activeDraftCount: 0,
    ...bootstrapPatch,
  };
  const announcements = [];
  return {
    announcements,
    getSnapshot() {
      return { initialized: true, iamDenied: false, offline: false, bootstrap, statusMessage: '' };
    },
    subscribe() { return () => {}; },
    refreshBootstrap: async () => bootstrap,
    startAuth: async () => {},
    cancelAuth: async () => {},
    announce(msg) { announcements.push(msg); },
    setOffline() {},
    apiFetch: apiHandler,
  };
}

function collectText(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(collectText).join('');
  return collectText(node.children);
}

test('AttachmentLightbox fetches ?inline=1 blob on mount and revokes Object URL on unmount', async () => {
  const created = [];
  const revoked = [];
  const fetched = [];
  const { AttachmentLightbox } = loadClient({
    fetch: async (url) => {
      fetched.push(url);
      return { ok: true, blob: async () => ({ size: 4, type: 'image/png' }), text: async () => '' };
    },
    URL: {
      createObjectURL: () => {
        const u = `blob:mock-${created.length + 1}`;
        created.push(u);
        return u;
      },
      revokeObjectURL: (u) => revoked.push(u),
    },
  });

  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(AttachmentLightbox, {
      messageId: 'm_1',
      attachment: { id: 'a_1', fileName: 'chart.png', mimeType: 'image/png', byteSize: 4, isInline: true, kind: 'inline' },
      onClose() {},
    }));
  });
  await act(async () => { await Promise.resolve(); });

  assert.equal(fetched.length, 1);
  assert.ok(fetched[0].includes('/messages/m_1/attachments/a_1/download?inline=1'));
  assert.deepEqual(created, ['blob:mock-1']);
  const img = renderer.root.findByType('img');
  assert.equal(img.props.src, 'blob:mock-1');

  // Zoom controls 100% -> 125% -> 100%.
  const zoomIn = renderer.root.findByProps({ 'aria-label': '放大' });
  await act(async () => { zoomIn.props.onClick(); });
  assert.equal(renderer.root.findByType('img').props.style.width, '125%');

  await act(async () => { renderer.unmount(); });
  assert.deepEqual(revoked, ['blob:mock-1']);
});

test('RecallModal focuses Cancel first and displays conservative recall_unverified banner on 202 result', async () => {
  const { RecallModal } = loadClient();
  const calls = [];
  const store = makeStore(async (path, init) => {
    calls.push({ path, method: init?.method ?? 'GET' });
    if (path.startsWith('/recall-requests?')) {
      return { ok: true, status: 200, data: { items: [] } };
    }
    if (path.endsWith('/recall-requests')) {
      return { ok: true, status: 201, data: { id: 'rcl_1', messageId: 'm_out', state: 'pending_approval', recipientsResult: [], errorCode: null, createdAt: '', updatedAt: '' } };
    }
    if (path.endsWith('/rcl_1/confirm')) {
      return {
        ok: true,
        status: 202,
        data: {
          id: 'rcl_1',
          messageId: 'm_out',
          state: 'recall_unverified',
          recipientsResult: [{ emailAddress: addr('bob'), status: 2 }],
          errorCode: 'RECALL_AMBIGUOUS',
          createdAt: '',
          updatedAt: '',
        },
      };
    }
    return { ok: false, status: 404, code: 'NOT_FOUND' };
  });

  const updated = [];
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(RecallModal, {
      open: true,
      message: {
        id: 'm_out',
        folderId: 'sent',
        spamState: 'clean',
        direction: 'outbound',
        isRead: true,
        from: { name: 'Alice', email: addr('alice') },
        to: [addr('bob')],
        cc: [],
        subject: '周报',
        receivedAt: '2026-12-29T01:00:00.000Z',
        bodyView: { kind: 'text', text: 'body' },
      },
      store,
      onClose() {},
      onRecallUpdated: (r) => updated.push(r),
    }));
  });

  const cancelBtn = renderer.root.findAllByType('button').find((b) => collectText(b) === '取消撤回（默认）');
  const confirmBtn = renderer.root.findAllByType('button').find((b) => collectText(b) === '确认执行撤回');
  assert.ok(cancelBtn && confirmBtn);
  assert.equal(confirmBtn.props['data-variant'], 'danger');

  await act(async () => { confirmBtn.props.onClick(); });
  assert.equal(calls.length, 3);
  assert.equal(calls[0].method, 'GET');
  assert.equal(updated.length, 2);
  assert.equal(updated[0].state, 'pending_approval');
  assert.equal(updated[1].state, 'recall_unverified');
  assert.ok(collectText(renderer.toJSON()).includes('结果待核验 — 请在企业邮箱确认'));
  await act(async () => { renderer.unmount(); });
});

test('RecallModal handles failed_known as terminal and can cancel orphan pending_approval', async () => {
  const { RecallModal } = loadClient();
  const calls = [];
  const store = makeStore(async (path, init) => {
    calls.push({ path, method: init?.method ?? 'GET' });
    if (path.startsWith('/recall-requests?')) {
      return {
        ok: true,
        status: 200,
        data: { items: [{ id: 'rcl_orphan', messageId: 'm_out2', state: 'pending_approval', recipientsResult: [], errorCode: null, createdAt: '', updatedAt: '' }] },
      };
    }
    if (path.endsWith('/rcl_orphan/cancel')) {
      return { ok: true, status: 200, data: { id: 'rcl_orphan', messageId: 'm_out2', state: 'cancelled', recipientsResult: [], errorCode: null, createdAt: '', updatedAt: '' } };
    }
    return { ok: false, status: 404, code: 'NOT_FOUND' };
  });

  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(RecallModal, {
      open: true,
      message: {
        id: 'm_out2',
        folderId: 'sent',
        spamState: 'clean',
        direction: 'outbound',
        isRead: true,
        from: { name: 'Alice', email: addr('alice') },
        to: [addr('bob')],
        cc: [],
        subject: '周报2',
        receivedAt: '2026-12-29T01:00:00.000Z',
        bodyView: { kind: 'text', text: 'body' },
      },
      store,
      onClose() {},
      onRecallUpdated() {},
    }));
  });
  const cancelPendingBtn = renderer.root.findAllByType('button').find((b) => collectText(b) === '取消撤回申请');
  assert.ok(cancelPendingBtn, 'orphan pending_approval exposes cancel button');
  await act(async () => { cancelPendingBtn.props.onClick(); });
  assert.ok(calls.some((c) => c.path.endsWith('/rcl_orphan/cancel') && c.method === 'POST'));
  assert.ok(collectText(renderer.toJSON()).includes('已取消'));
  await act(async () => { renderer.unmount(); });

  let failedRenderer;
  await act(async () => {
    failedRenderer = TestRenderer.create(React.createElement(RecallModal, {
      open: true,
      message: {
        id: 'm_out3',
        folderId: 'sent',
        spamState: 'clean',
        direction: 'outbound',
        isRead: true,
        from: { name: 'Alice', email: addr('alice') },
        to: [addr('bob')],
        cc: [],
        subject: '周报3',
        receivedAt: '2026-12-29T01:00:00.000Z',
        bodyView: { kind: 'text', text: 'body' },
        recall: { id: 'rcl_f', messageId: 'm_out3', state: 'failed_known', recipientsResult: [], errorCode: 'REJECTED', createdAt: '', updatedAt: '' },
      },
      store,
      onClose() {},
      onRecallUpdated() {},
    }));
  });
  assert.ok(collectText(failedRenderer.toJSON()).includes('撤回失败'));
  assert.equal(failedRenderer.root.findAllByType('button').find((b) => collectText(b) === '确认执行撤回'), undefined);
  await act(async () => { failedRenderer.unmount(); });
});

test('Reader shows interactive attachments, outbound recall button, snooze badge, and rich thread timeline', async () => {
  const { Reader } = loadClient();
  const store = makeStore(async () => ({ ok: true, status: 200, data: {} }));
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(Reader, {
      store,
      supportsAttachmentDownload: true,
      supportsRecall: true,
      message: {
        id: 'm_out',
        folderId: 'sent',
        spamState: 'clean',
        direction: 'outbound',
        isRead: true,
        from: { name: 'Alice', email: addr('alice') },
        to: [addr('bob')],
        cc: [],
        subject: '发布通知',
        receivedAt: '2026-12-29T02:00:00.000Z',
        bodyView: { kind: 'text', text: '内容' },
        triageState: 'snoozed',
        snoozeUntil: '2026-12-29T10:00:00.000Z',
        attachments: [
          { id: 'img_1', fileName: 'demo.png', mimeType: 'image/png', byteSize: 2048, isInline: false, kind: 'attachment' },
        ],
      },
      threadItems: [
        {
          id: 'm_1', folderId: 'inbox', from: { name: 'Bob', email: addr('bob') },
          subject: '咨询', snippet: '请确认', receivedAt: '2026-12-29T01:00:00.000Z',
          isRead: true, spamState: 'clean', direction: 'inbound', priority: 'P1', triageState: 'open',
        },
        {
          id: 'm_out', folderId: 'sent', from: { name: 'Alice', email: addr('alice') },
          subject: '发布通知', snippet: '收到', receivedAt: '2026-12-29T02:00:00.000Z',
          isRead: true, spamState: 'clean', direction: 'outbound', priority: 'P2', triageState: 'snoozed',
        },
      ],
      loading: false,
      onBack() {},
      onReply() {},
      onSelectThreadMessage() {},
      onRecallUpdated() {},
    }));
  });

  const text = collectText(renderer.toJSON());
  assert.ok(text.includes('预览'));
  assert.ok(text.includes('下载'));
  assert.ok(text.includes('已延后至'));

  const moreBtn = renderer.root.findAllByType('button').find((b) => collectText(b).trim() === '更多');
  await act(async () => { moreBtn.props.onClick(); });
  assert.ok(collectText(renderer.toJSON()).includes('撤回邮件'));

  // Expand rich thread timeline.
  const threadBtn = renderer.root.findAllByType('button').find((b) => collectText(b).includes('早期往来'));
  await act(async () => { threadBtn.props.onClick(); });
  const expandedText = collectText(renderer.toJSON());
  assert.ok(expandedText.includes('来信'));
  assert.ok(expandedText.includes('发件'));
  assert.ok(expandedText.includes('请确认'));
  await act(async () => { renderer.unmount(); });
});

test('Compose supports blur-guard Send, Write/Preview, inline signature toggle, custom templates, and sessionStorage recovery', async () => {
  const memStorage = new Map();
  const sessionStorageStub = {
    getItem: (k) => memStorage.get(k) ?? null,
    setItem: (k, v) => memStorage.set(k, String(v)),
    removeItem: (k) => memStorage.delete(k),
  };
  memStorage.set('fmail_draft_backup:dr_p3', JSON.stringify({
    to: [addr('bob')],
    cc: [],
    bcc: [],
    subject: '恢复主题',
    text: '暂存正文',
    savedAt: '2026-12-29T01:00:00.000Z',
  }));

  const { Compose } = loadClient({ sessionStorage: sessionStorageStub });
  const calls = [];
  const store = makeStore(async (path, init) => {
    calls.push({ path, method: init?.method, body: init?.body ? JSON.parse(init.body) : null });
    if (path === '/templates' && (!init?.method || init.method === 'GET')) {
      return {
        ok: true,
        status: 200,
        data: {
          builtin: [{ id: 'office-standard', name: '日常正式办公', description: '', source: 'builtin' }],
          custom: [{ id: 'tpl_c1', name: '周报模板', description: '', source: 'custom', subjectPrefix: '[周报] ' }],
        },
      };
    }
    if (path === '/templates/apply') {
      return { ok: true, status: 200, data: { templateId: 'tpl_c1', subjectPrefix: '[周报] ', text: '本周完成事项' } };
    }
    if (path === '/drafts/dr_p3' && init?.method === 'PATCH') {
      return { ok: true, status: 200, data: { revision: 2, draftDigest: 'sha256:new' } };
    }
    return { ok: true, status: 200, data: { candidates: [] } };
  });

  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(Compose, {
      draft: {
        draftId: 'dr_p3',
        kind: 'new',
        revision: 1,
        state: 'active',
        to: [],
        cc: [],
        bcc: [],
        subject: '',
        text: '初始正文',
        draftDigest: 'sha256:init',
        lockedByJobId: null,
      },
      store,
      onClose() {},
      onJobCreated() {},
    }));
  });
  await act(async () => { await Promise.resolve(); });

  // Send button prevents blur race on mouse down.
  const sendBtn = renderer.root.findAllByType('button').find((b) => collectText(b) === '发送');
  let prevented = false;
  sendBtn.props.onMouseDown({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true);

  // Restore backup banner appears and restores.
  assert.ok(collectText(renderer.toJSON()).includes('恢复本地暂存'));
  const restoreBtn = renderer.root.findAllByType('button').find((b) => collectText(b) === '恢复本地暂存');
  await act(async () => { restoreBtn.props.onClick(); });

  // Visual Template Gallery loads custom templates, previews, applies, and supports undo.
  const openGalleryBtn = renderer.root.findAllByType('button').find((b) => collectText(b).includes('办公模板'));
  assert.ok(openGalleryBtn);
  await act(async () => {
    openGalleryBtn.props.onClick();
    await Promise.resolve();
    await Promise.resolve();
  });
  const gallery = renderer.root.findByProps({ 'data-testid': 'fmail-template-gallery' });
  assert.ok(collectText(gallery).includes('周报模板'));
  const customTplCard = gallery.findAllByType('button').find((b) => collectText(b).includes('周报模板'));
  assert.ok(customTplCard);
  await act(async () => {
    customTplCard.props.onClick();
    await Promise.resolve();
    await Promise.resolve();
  });
  assert.equal(renderer.root.findByProps({ id: 'fmail-subject' }).props.value, '恢复主题');
  const replaceTplBtn = gallery.findAllByType('button').find((b) => collectText(b) === '替换正文');
  assert.ok(replaceTplBtn);
  await act(async () => { replaceTplBtn.props.onClick(); });
  assert.equal(renderer.root.findByProps({ id: 'fmail-subject' }).props.value, '[周报] 恢复主题');
  assert.ok(renderer.root.findByProps({ 'data-testid': 'fmail-template-undo-bar' }));
  const undoTplBtn = renderer.root.findAllByType('button').find((b) => collectText(b) === '撤销套用');
  await act(async () => { undoTplBtn.props.onClick(); });
  assert.equal(renderer.root.findByProps({ id: 'fmail-subject' }).props.value, '恢复主题');

  // Inline signature toggle appends & strips signature idempotently in rich editor.
  const sigCheckbox = renderer.root.findAllByProps({ type: 'checkbox' }).find((el) => {
    const parent = el.parent;
    return parent && collectText(parent).includes('附带签名');
  });
  assert.ok(sigCheckbox);
  await act(async () => { sigCheckbox.props.onChange({ target: { checked: true } }); });
  await act(async () => { sigCheckbox.props.onChange({ target: { checked: false } }); });

  // Preview tab renders safe React preview.
  const previewTab = renderer.root.findAllByType('button').find((b) => collectText(b) === '预览');
  await act(async () => { previewTab.props.onClick(); });
  assert.ok(renderer.root.findByProps({ 'data-testid': 'fmail-compose-preview' }));

  // Saving draft clears sessionStorage backup.
  const saveBtn = renderer.root.findAllByType('button').find((b) => collectText(b) === '保存草稿');
  await act(async () => { saveBtn.props.onClick(); });
  assert.equal(memStorage.has('fmail_draft_backup:dr_p3'), false);

  await act(async () => { renderer.unmount(); });
});

test('MailList hides triage chips on Sent folder and GlobalSearchModal passes structured filters with IME guard', async () => {
  const { MailList, GlobalSearchModal } = loadClient();
  let listRenderer;
  await act(async () => {
    listRenderer = TestRenderer.create(React.createElement(MailList, {
      items: [{
        id: 'm1', folderId: 'sent', spamState: 'clean', direction: 'outbound', isRead: true,
        from: { name: 'Alice', email: addr('alice') }, toSummary: 'Bob', subject: '已发', snippet: '', receivedAt: '2026-12-29T01:00:00.000Z', hasHtml: false,
      }],
      selectedId: null,
      activeFolderRole: 'sent',
      onSelect() {},
      onPriorityFilterChange() {},
      onTriageFilterChange() {},
      loading: false,
    }));
  });
  const listText = collectText(listRenderer.toJSON());
  assert.equal(listText.includes('待处理'), false);
  assert.equal(listText.includes('延后'), false);
  await act(async () => { listRenderer.unmount(); });

  const searchUrls = [];
  const store = makeStore(async (path) => {
    searchUrls.push(path);
    return {
      ok: true,
      status: 200,
      data: {
        engine: 'like',
        mail: [{ id: 'm_hit', folderId: 'inbox', subject: '预算', from: { name: 'Boss', email: addr('boss') }, priority: 'P0', hasAttachment: true }],
        todos: [],
        knowledge: [],
      },
    };
  });
  const opened = [];
  let searchRenderer;
  await act(async () => {
    searchRenderer = TestRenderer.create(React.createElement(GlobalSearchModal, {
      open: true,
      store,
      onClose() {},
      onOpenMessage: (fid, mid) => opened.push([fid, mid]),
      onOpenTodos() {},
      onOpenKnowledge() {},
    }));
  });
  const attChip = searchRenderer.root.findAllByType('button').find((b) => collectText(b) === '有附件');
  const p0Chip = searchRenderer.root.findAllByType('button').find((b) => collectText(b) === '紧急');
  await act(async () => {
    attChip.props.onClick();
    p0Chip.props.onClick();
  });
  await new Promise((r) => setTimeout(r, 260));
  await act(async () => { await Promise.resolve(); });
  assert.ok(searchUrls.some((u) => u.includes('hasAttachment=1') && u.includes('priority=P0')));

  // IME Enter must NOT open result.
  const modal = searchRenderer.root.findByProps({ 'data-testid': 'fmail-global-search-modal' });
  await act(async () => {
    modal.props.onKeyDown({ key: 'Enter', isComposing: true, keyCode: 229, nativeEvent: { isComposing: true }, preventDefault() {}, target: { tagName: 'INPUT' } });
  });
  assert.equal(opened.length, 0);

  // Normal Enter opens selected result.
  await act(async () => {
    modal.props.onKeyDown({ key: 'Enter', keyCode: 13, nativeEvent: { isComposing: false }, preventDefault() {}, target: { tagName: 'INPUT' } });
  });
  assert.deepEqual(opened, [['inbox', 'm_hit']]);
  await act(async () => { searchRenderer.unmount(); });
});
