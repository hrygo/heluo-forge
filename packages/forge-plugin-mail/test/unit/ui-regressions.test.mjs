import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { mergeRecipientValues, normalizeRecipientAddress, parseRecipientInput } from '../../src/ui/recipient-utils.ts';
import { authCopyFor } from '../../src/ui/types.ts';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const PKG_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const CLIENT_FILE = join(PKG_ROOT, 'lib/client.js');
const addr = (local, domain = 'corp.example') => `${local}@${domain}`;
const draft = {
  draftId: 'dr_1',
  kind: 'new',
  revision: 1,
  state: 'active',
  to: [],
  cc: [],
  bcc: [],
  subject: '',
  text: 'original',
  draftDigest: 'sha256:old',
  lockedByJobId: null,
};

function loadUiClient(documentStubOverride = null, sandboxOverrides = {}) {
  let captured = null;
  const documentStub = documentStubOverride ?? {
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
    AbortController,
    URLSearchParams,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    ...sandboxOverrides,
  };
  vm.runInNewContext(readFileSync(CLIENT_FILE, 'utf8'), sandbox, { filename: CLIENT_FILE });
  assert.ok(captured, 'client module must register with the host loader');
  return captured.factory((name) => {
    if (name === 'react') return React;
    throw new Error(`unexpected browser import: ${name}`);
  });
}

function buttons(renderer) {
  return renderer.root.findAllByType('button');
}

function buttonText(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(buttonText).join('');
  return buttonText(node.props?.children);
}

function buttonByText(renderer, text) {
  return buttons(renderer).find((button) => button.props.children === text || buttonText(button.props.children).trim() === text);
}

async function settle() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

test('recipient input parser splits pasted separators and rejects malformed tokens', () => {
  const pasted = ` ${addr('Alice', 'Corp.Example')}; ${addr('bob')}, oops，${addr('carol')}`;
  assert.deepEqual(parseRecipientInput(pasted),
    {
      valid: [addr('alice'), addr('bob'), addr('carol')],
      invalid: ['oops'],
    });
  assert.equal(normalizeRecipientAddress('no-at-sign'), null);
  assert.equal(normalizeRecipientAddress(addr('a', 'bad')), null);
  assert.deepEqual(mergeRecipientValues([addr('a')], [addr('a'), addr('b')]), [addr('a'), addr('b')]);
  const mismatch = authCopyFor({
    state: 'unavailable',
    email: addr('alice'),
    reason: 'account-mismatch',
    lastVerifiedAt: null,
  }, false);
  assert.equal(mismatch.mode, 'start');
  assert.equal(mismatch.actionLabel, '重新登录企业邮箱');
});

test('Compose collapse auto-saves dirty text before closing and never closes when save fails', async () => {
  const { Compose } = loadUiClient();
  const calls = [];
  let closes = 0;
  const store = {
    apiFetch: async (path, init = {}) => {
      calls.push({ path, init });
      if (init.method === 'PATCH') {
        return { ok: true, status: 200, data: { revision: 2, draftDigest: 'sha256:new' } };
      }
      throw new Error(`unexpected request ${init.method ?? 'GET'} ${path}`);
    },
  };
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(Compose, {
      draft,
      store,
      onClose: () => { closes += 1; },
      onJobCreated: () => {},
    }));
  });
  const editor = renderer.root.findByProps({ 'data-testid': 'fmail-compose-rich-editor' });
  await act(async () => {
    editor.props.onInput({ currentTarget: { innerHTML: '<p>edited but unsaved</p>' } });
    renderer.root.find((node) => node.type === 'input' && node.props.id === 'fmail-to')
      .props.onChange({ target: { value: addr('bob') } });
  });
  const collapse = buttonByText(renderer, '收起');
  assert.ok(collapse, 'collapse control exists');
  await act(async () => {
    await collapse.props.onClick();
    await settle();
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.method, 'PATCH');
  assert.deepEqual(JSON.parse(calls[0].init.body).patch, {
    to: [addr('bob')],
    cc: [],
    bcc: [],
    subject: '',
    text: 'edited but unsaved',
    html: '<p>edited but unsaved</p>',
  });
  assert.equal(closes, 1);
  await act(async () => renderer.unmount());

  let failedClose = 0;
  const failingStore = {
    apiFetch: async () => ({ ok: false, status: 503, code: 'TRANSPORT_UNAVAILABLE' }),
  };
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(Compose, {
      draft,
      store: failingStore,
      onClose: () => { failedClose += 1; },
      onJobCreated: () => {},
    }));
  });
  await act(async () => {
    renderer.root.findByProps({ 'data-testid': 'fmail-compose-rich-editor' }).props.onInput({ currentTarget: { innerHTML: '<p>keep me</p>' } });
  });
  await act(async () => {
    await buttonByText(renderer, '收起').props.onClick();
    await settle();
  });
  assert.equal(failedClose, 0, 'failed auto-save must keep the compose panel mounted');
  assert.ok(renderer.root.findAllByProps({ 'data-testid': 'fmail-compose-rich-editor' }).length === 1);
  await act(async () => renderer.unmount());
});

test('Compose send commits a valid recipient still sitting in the picker input', async () => {
  const { Compose } = loadUiClient();
  const calls = [];
  let closes = 0;
  const store = {
    apiFetch: async (path, init = {}) => {
      calls.push({ path, init });
      if (path.startsWith('/contacts/suggest')) return { ok: true, status: 200, data: { candidates: [] } };
      if (init.method === 'PATCH') return { ok: true, status: 200, data: { revision: 2, draftDigest: 'sha256:new' } };
      if (path.endsWith('/send')) {
        return {
          ok: true,
          status: 202,
          data: { kind: 'job', sendJobId: 'sj_1', state: 'pending_undo', cancelBefore: '2030-01-01T00:00:00.000Z' },
        };
      }
      throw new Error(`unexpected request ${init.method ?? 'GET'} ${path}`);
    },
  };
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(Compose, {
      draft,
      store,
      onClose: () => { closes += 1; },
      onJobCreated: () => {},
    }));
  });
  const toInput = renderer.root.find((node) => node.type === 'input' && node.props.id === 'fmail-to');
  await act(async () => {
    toInput.props.onChange({ target: { value: addr('bob') } });
  });
  await act(async () => {
    await buttonByText(renderer, '发送').props.onClick();
    await settle();
  });
  const patch = calls.find((call) => call.init.method === 'PATCH');
  assert.ok(patch, 'send must save the pending recipient before submitting');
  assert.deepEqual(JSON.parse(patch.init.body).patch.to, [addr('bob')]);
  const send = calls.find((call) => call.path.endsWith('/send'));
  assert.ok(send);
  assert.equal(closes, 1);
  await act(async () => renderer.unmount());
});

test('App keeps an open dirty Compose mounted across an authorizing re-authentication', async () => {
  const { App } = loadUiClient();
  let snapshot = {
    initialized: true,
    iamDenied: false,
    offline: false,
    statusMessage: '',
    bootstrap: {
      account: { accountId: 'acc_1', email: addr('alice') },
      bound: true,
      auth: { state: 'connected', email: addr('alice'), lastVerifiedAt: null },
      transport: { available: true },
      capabilities: { supportsFolderRole: true, supportsSentLookup: true, supportsOab: true },
      settings: null,
      sync: { inFlight: false },
    },
  };
  const listeners = new Set();
  const emit = () => {
    for (const listener of [...listeners]) listener();
  };
  let startAuthCalls = 0;
  const store = {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    refreshBootstrap: async () => snapshot.bootstrap,
    startAuth: async () => { startAuthCalls += 1; },
    cancelAuth: async () => {},
    announce: (message) => { snapshot = { ...snapshot, statusMessage: message }; emit(); },
    setOffline: (offline) => { snapshot = { ...snapshot, offline }; emit(); },
    apiFetch: async (path, init = {}) => {
      if (path === '/folders') {
        return { ok: true, status: 200, data: { folders: [{ id: 'inbox', name: '收件箱', role: 'inbox' }] } };
      }
      if (path === '/today') {
        return {
          ok: true,
          status: 200,
          data: {
            counts: { unreadClean: 0, outstandingCommitments: 0, openTodoCount: 0, pendingSends: 0 },
            focusMessages: [],
            views: { today: { todos: [], urgentCommitments: [] }, waiting: { todos: [], commitments: [] }, following: { todos: [] } },
            pendingConfirmations: [],
            briefingSummary: { headline: '', emptyWindow: true },
          },
        };
      }
      if (path.startsWith('/send-jobs?')) return { ok: true, status: 200, data: { items: [] } };
      if (path.startsWith('/messages?')) return { ok: true, status: 200, data: { items: [], nextCursor: null } };
      if (path === '/drafts' && init.method === 'POST') {
        return { ok: true, status: 201, data: { draftId: 'dr_1', revision: 1, draftDigest: 'sha256:old' } };
      }
      if (path === '/drafts/dr_1') return { ok: true, status: 200, data: { ...draft } };
      throw new Error(`unexpected request ${init.method ?? 'GET'} ${path}`);
    },
  };

  let renderer;
  try {
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(App, { store }));
      await settle();
    });
    const writeButton = buttonByText(renderer, '写邮件');
    assert.ok(writeButton);
    await act(async () => {
      writeButton.props.onClick();
      await settle();
    });
    const editor = renderer.root.findByProps({ 'data-testid': 'fmail-compose-rich-editor' });
    await act(async () => {
      editor.props.onInput({ currentTarget: { innerHTML: '<p>kept across reauth</p>' } });
    });

    await act(async () => {
      snapshot = {
        ...snapshot,
        bootstrap: {
          ...snapshot.bootstrap,
          bound: false,
          auth: { ...snapshot.bootstrap.auth, state: 'needs-login', reason: 'session-expired' },
        },
      };
      emit();
    });
    const revalidate = buttonByText(renderer, '重新验证');
    assert.ok(revalidate);
    await act(async () => {
      revalidate.props.onClick();
      await settle();
      snapshot = {
        ...snapshot,
        bootstrap: {
          ...snapshot.bootstrap,
          bound: false,
          auth: { ...snapshot.bootstrap.auth, state: 'authorizing' },
        },
      };
      emit();
    });

    assert.equal(startAuthCalls, 1);
    const keptEditor = renderer.root.findByProps({ 'data-testid': 'fmail-compose-rich-editor' });
    assert.equal(keptEditor.props['data-text'], 'kept across reauth');
    assert.ok(buttonByText(renderer, '取消'), 'authorizing state is visible while the draft stays mounted');

    await act(async () => {
      snapshot = {
        ...snapshot,
        bootstrap: {
          ...snapshot.bootstrap,
          bound: true,
          auth: { ...snapshot.bootstrap.auth, state: 'connected' },
        },
      };
      emit();
    });
    assert.equal(renderer.root.findByProps({ 'data-testid': 'fmail-compose-rich-editor' }).props['data-text'], 'kept across reauth');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
  }
});

test('App keeps the server nextCursor and appends the next message page', async () => {
  const { App } = loadUiClient();
  const snapshot = {
    initialized: true,
    iamDenied: false,
    offline: false,
    statusMessage: '',
    bootstrap: {
      account: { accountId: 'acc_1', email: addr('alice') },
      bound: true,
      auth: { state: 'connected', email: addr('alice'), lastVerifiedAt: null },
      transport: { available: true },
      capabilities: { supportsFolderRole: true, supportsSentLookup: true, supportsOab: true },
      settings: null,
      sync: { inFlight: false },
    },
  };
  const message = (id) => ({
    id,
    folderId: 'inbox',
    spamState: 'clean',
    isRead: true,
    from: { name: 'Bob', email: addr('bob') },
    subject: `subject-${id}`,
    snippet: `snippet-${id}`,
    receivedAt: '2026-12-26T08:00:00.000Z',
    hasHtml: false,
  });
  const messagePaths = [];
  const store = {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    refreshBootstrap: async () => snapshot.bootstrap,
    startAuth: async () => {},
    cancelAuth: async () => {},
    announce: () => {},
    setOffline: () => {},
    apiFetch: async (path) => {
      if (path === '/folders') return { ok: true, status: 200, data: { folders: [{ id: 'inbox', name: '收件箱', role: 'inbox' }] } };
      if (path === '/today') {
        return {
          ok: true,
          status: 200,
          data: {
            counts: { unreadClean: 0, outstandingCommitments: 0, openTodoCount: 0, pendingSends: 0 },
            focusMessages: [],
            views: { today: { todos: [], urgentCommitments: [] }, waiting: { todos: [], commitments: [] }, following: { todos: [] } },
            pendingConfirmations: [],
            briefingSummary: { headline: '', emptyWindow: true },
          },
        };
      }
      if (path.startsWith('/send-jobs?')) return { ok: true, status: 200, data: { items: [] } };
      if (path.startsWith('/messages?')) {
        messagePaths.push(path);
        if (path.includes('cursor=1')) return { ok: true, status: 200, data: { items: [message('m2')], totalCount: 2, nextCursor: null } };
        return { ok: true, status: 200, data: { items: [message('m1')], totalCount: 2, nextCursor: '1' } };
      }
      throw new Error(`unexpected request ${path}`);
    },
  };
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(App, { store }));
    await settle();
  });
  // Default cold-start landing tab is 收发箱 (V3 approved decision #1).
  assert.ok(renderer.root.findAll((node) => node.props['data-mail-row-id'] === 'm1').length > 0);
  assert.equal(renderer.root.findAll((node) => node.props['data-mail-row-id'] === 'm2').length, 0);
  const more = buttonByText(renderer, '加载更多');
  assert.ok(more, 'nextCursor produces a load-more control');
  await act(async () => {
    more.props.onClick();
    await settle();
  });
  assert.ok(messagePaths.some((path) => path.includes('cursor=1')));
  assert.ok(renderer.root.findAll((node) => node.props['data-mail-row-id'] === 'm1').length > 0);
  assert.ok(renderer.root.findAll((node) => node.props['data-mail-row-id'] === 'm2').length > 0);
  assert.equal(buttonByText(renderer, '加载更多'), undefined);
  await act(async () => {
    buttonByText(renderer, '今日聚焦').props.onClick();
    await settle();
  });
  assert.ok(renderer.root.findByProps({ 'data-testid': 'fmail-today-workbench' }));
  await act(async () => renderer.unmount());
});

test('RecipientPicker exposes combobox semantics, inline invalid feedback, and SVG remove controls', async () => {
  const { RecipientPicker } = loadUiClient();
  const store = {
    apiFetch: async () => ({ ok: true, status: 200, data: { candidates: [] } }),
  };
  function Harness() {
    const [values, setValues] = React.useState([]);
    return React.createElement(RecipientPicker, {
      label: '收件人',
      inputId: 'fmail-to',
      values,
      contextEmails: [],
      store,
      onChange: setValues,
    });
  }
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(Harness));
  });
  let input = renderer.root.find((node) => node.type === 'input' && node.props.id === 'fmail-to');
  assert.equal(input.props.role, 'combobox');
  assert.equal(input.props['aria-autocomplete'], 'list');
  assert.equal(input.props['aria-controls'], 'fmail-to-listbox');
  let prevented = false;
  await act(async () => {
    input.props.onPaste({
      clipboardData: { getData: () => `${addr('alice')}; bad, ${addr('bob')}` },
      preventDefault: () => { prevented = true; },
    });
    await settle();
  });
  assert.equal(prevented, true, 'multi-address paste is handled by the picker');
  assert.equal(renderer.root.findAll((node) => node.props.className === 'fmail-chip').length, 2);
  input = renderer.root.find((node) => node.type === 'input' && node.props.id === 'fmail-to');
  assert.equal(input.props.value, 'bad');
  assert.equal(input.props['aria-invalid'], true);
  assert.ok(input.props['aria-describedby']);
  assert.equal(renderer.root.find((node) => node.props.id === 'fmail-to-error').props.role, 'alert');
  const remove = renderer.root.findAll((node) => node.type === 'button' && String(node.props.className).includes('fmail-chip-remove'))[0];
  assert.ok(remove.findAllByType('svg').length >= 1);
  assert.equal(String(remove.props.children).includes('×'), false);
  await act(async () => renderer.unmount());
});

test('SendJobStatus reports still-unknown reconcile honestly and restores draft after undo cancel', async () => {
  const { SendJobStatus } = loadUiClient();
  const messages = [];
  const updates = [];
  let reopenedDraft = null;
  const store = {
    apiFetch: async (path) => {
      if (path.endsWith('/reconcile')) {
        return { ok: true, status: 202, data: { state: 'sent_unknown' } };
      }
      if (path.endsWith('/cancel')) {
        return { ok: true, status: 200, data: { id: 'sj_undo', state: 'cancelled' } };
      }
      throw new Error(`unexpected request ${path}`);
    },
    announce: (message) => messages.push(message),
  };
  const unknownJob = { id: 'sj_unknown', state: 'sent_unknown', cancelBefore: null, draftId: 'dr_unknown', revision: 1, errorCode: null };
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(SendJobStatus, {
      jobs: [unknownJob],
      store,
      onJobUpdated: (job) => updates.push(job),
    }));
  });
  await act(async () => {
    await buttonByText(renderer, '核对发送结果').props.onClick();
    await settle();
  });
  assert.deepEqual(messages, ['未在已发送记录中找到唯一匹配邮件，请人工核实后再处置']);
  await act(async () => renderer.unmount());

  messages.length = 0;
  updates.length = 0;
  const undoJob = { id: 'sj_undo', state: 'pending_undo', cancelBefore: '2030-01-01T00:00:00.000Z', draftId: 'dr_undo', revision: 1, errorCode: null };
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(SendJobStatus, {
      jobs: [undoJob],
      store,
      onJobUpdated: (job) => updates.push(job),
      onDraftReopen: async (draftId) => { reopenedDraft = draftId; return true; },
    }));
  });
  try {
    const undoBar = renderer.root.findByProps({ className: 'fmail-job-bar' });
    assert.equal(undoBar.props.role, 'alert');
    assert.equal(undoBar.props['aria-live'], 'assertive');
    const undoBtn = buttons(renderer).find((b) => buttonText(b.props.children).trim() === '立即撤销发送');
    assert.ok(undoBtn, 'undo button must render');
    assert.ok(buttonText(undoBar.props.children).includes('剩余') && buttonText(undoBar.props.children).includes('秒'), 'undo bar displays X.X / Y.Y countdown seconds');
    await act(async () => {
      await undoBtn.props.onClick();
      await settle();
    });
    assert.equal(reopenedDraft, 'dr_undo');
    assert.equal(messages[0], '已撤销发送，草稿已恢复到编辑框');
  } finally {
    await act(async () => renderer.unmount());
  }
});

test('Settings keeps Save disabled until dirty and maps a service failure to a precise notice', async () => {
  const { Settings } = loadUiClient();
  const store = {
    getSnapshot: () => ({
      initialized: true,
      iamDenied: false,
      offline: false,
      statusMessage: '',
      bootstrap: {
        account: { accountId: 'acc_1', email: addr('alice') },
        bound: true,
        auth: { state: 'connected', email: addr('alice'), lastVerifiedAt: null },
        transport: { available: true },
        capabilities: { supportsFolderRole: true, supportsSentLookup: true, supportsOab: true },
        settings: null,
        sync: { inFlight: false },
      },
    }),
    subscribe: () => () => {},
    apiFetch: async (path, init = {}) => {
      if (path === '/settings' && !init.method) {
        return { ok: true, status: 200, data: { syncIntervalSec: 60, oabSyncIntervalSec: 21600, undoDelayMs: 4500, updatedAt: null } };
      }
      if (path === '/contact-bindings') return { ok: true, status: 200, data: { bindings: [] } };
      if (path === '/protected-recipients') return { ok: true, status: 200, data: { status: 'ready', version: 1, recipients: [], available: true } };
      if (path === '/attachments/cache/stats') return { ok: true, status: 200, data: { usedBytes: 0, quotaBytes: 2 * 1024 * 1024 * 1024, readyCount: 0, downloadingCount: 0, failedCount: 0, protectedCount: 0, autoDownloadMaxBytes: 50 * 1024 * 1024 } };
      if (path === '/settings' && init.method === 'PATCH') {
        return { ok: false, status: 503, code: 'SAFETY_UNAVAILABLE' };
      }
      throw new Error(`unexpected request ${init.method ?? 'GET'} ${path}`);
    },
  };
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(Settings, { store }));
    await settle();
  });
  let save = buttonByText(renderer, '保存设置');
  assert.equal(save.props.disabled, true, 'Save is disabled before the loaded form becomes dirty');
  assert.equal(renderer.root.findAll((n) => n.type === 'input' && n.props.id === 'fmail-sync-interval').length, 0);
  await act(async () => {
    buttonByText(renderer, '自定义秒数').props.onClick();
  });
  const syncInput = renderer.root.find((n) => n.type === 'input' && n.props.id === 'fmail-sync-interval');
  assert.ok(syncInput);
  await act(async () => {
    syncInput.props.onChange({ target: { value: '30' } });
  });
  save = buttonByText(renderer, '保存设置');
  assert.equal(save.props.disabled, false);
  await act(async () => {
    await save.props.onClick();
    await settle();
  });
  assert.ok(renderer.root.findAll((node) => node.props.children === '暂时无法连接邮件服务，请稍后重试。').length > 0);
  await act(async () => renderer.unmount());
});

test('MailList does not steal focus when items refresh and only focuses on selection change when list owns focus', async () => {
  const bodyEl = { tagName: 'BODY' };
  const outsideTextarea = { tagName: 'TEXTAREA' };
  const doc = {
    hidden: false,
    body: bodyEl,
    activeElement: outsideTextarea,
    addEventListener() {},
    removeEventListener() {},
  };
  const { MailList } = loadUiClient(doc);

  const mkItem = (id) => ({
    id,
    folderId: 'inbox',
    spamState: 'clean',
    isRead: true,
    from: { name: 'Bob', email: addr('bob') },
    subject: `sub-${id}`,
    snippet: `snip-${id}`,
    receivedAt: '2026-12-26T08:00:00.000Z',
    hasHtml: false,
  });

  const rowStats = new Map();
  const makeRowEl = (id) => {
    const stats = { focusCalls: 0, scrollCalls: 0 };
    rowStats.set(id, stats);
    return {
      dataset: { mailRowId: id },
      focus: () => { stats.focusCalls += 1; },
      scrollIntoView: () => { stats.scrollCalls += 1; },
    };
  };
  let renderedRows = [makeRowEl('m1'), makeRowEl('m2')];
  const listContainer = {
    querySelectorAll: () => renderedRows,
    contains: (el) => renderedRows.includes(el),
  };
  const createNodeMock = (element) => {
    if (element.type === 'div' && element.props.className === 'fmail-list-scroll') return listContainer;
    return null;
  };

  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(
      React.createElement(MailList, {
        items: [mkItem('m1'), mkItem('m2')],
        selectedId: 'm1',
        onSelect: () => {},
        loading: false,
      }),
      { createNodeMock },
    );
  });
  assert.equal(rowStats.get('m1').scrollCalls, 1);
  assert.equal(rowStats.get('m1').focusCalls, 0, 'must not steal focus from an outside editor on initial selection');

  // Switching selection while focus is on document.body (keyboard navigation) focuses the newly selected row.
  doc.activeElement = bodyEl;
  await act(async () => {
    renderer.update(React.createElement(MailList, {
      items: [mkItem('m1'), mkItem('m2')],
      selectedId: 'm2',
      onSelect: () => {},
      loading: false,
    }));
  });
  assert.equal(rowStats.get('m2').scrollCalls, 1);
  assert.equal(rowStats.get('m2').focusCalls, 1);

  // Appending more items (e.g. Load More / Refresh) with unchanged selectedId must NOT re-focus or re-scroll.
  renderedRows = [...renderedRows, makeRowEl('m3')];
  await act(async () => {
    renderer.update(React.createElement(MailList, {
      items: [mkItem('m1'), mkItem('m2'), mkItem('m3')],
      selectedId: 'm2',
      onSelect: () => {},
      loading: false,
    }));
  });
  assert.equal(rowStats.get('m2').scrollCalls, 1, 'items refresh must not re-scroll unchanged selection');
  assert.equal(rowStats.get('m2').focusCalls, 1, 'items refresh must not steal focus back to the selected row');
  await act(async () => renderer.unmount());
});

test('Reader wraps long subjects, displays To/Cc recipients, and shows loading feedback on switch', async () => {
  const { Reader } = loadUiClient();
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(Reader, {
      message: null,
      loading: true,
      onBack: () => {},
      onReply: () => {},
    }));
  });
  assert.equal(renderer.root.findAll((n) => n.props.className === 'fmail-reader-skeleton').length, 1);

  const msg = {
    id: 'm1',
    folderId: 'inbox',
    spamState: 'clean',
    isRead: true,
    headersWhitelist: {},
    from: { name: 'Bob', email: addr('bob') },
    to: [addr('alice')],
    cc: [addr('carol')],
    subject: 'Very long subject that must wrap cleanly across multiple lines',
    receivedAt: '2026-12-26T08:00:00.000Z',
    bodyView: { kind: 'text', text: 'Hello' },
    attachments: [],
  };
  await act(async () => {
    renderer.update(React.createElement(Reader, {
      message: msg,
      loading: true,
      onBack: () => {},
      onReply: () => {},
    }));
  });
  assert.equal(renderer.root.findAll((n) => n.props.className === 'fmail-reader-subject').length, 1);
  assert.equal(renderer.root.findAll((n) => n.props.className === 'fmail-reader-loading-bar').length, 1);
  const contactHeader = renderer.root.findByProps({ 'data-testid': 'fmail-contact-header' });
  const expandBtn = contactHeader.findAllByType('button').find((b) => buttonText(b).includes('至 '));
  assert.ok(expandBtn, 'MailContactHeader shows recipient toggle button');
  await act(async () => {
    expandBtn.props.onClick({ stopPropagation() {} });
  });
  const drawerText = buttonText(renderer.root.findByProps({ 'data-testid': 'fmail-contact-drawer' }));
  assert.ok(drawerText.includes(addr('alice')));
  assert.ok(drawerText.includes(addr('carol')));
  await act(async () => renderer.unmount());
});

test('Compose collapses empty Cc/Bcc until requested and SendJobStatus can dismiss terminal jobs', async () => {
  const { Compose, SendJobStatus } = loadUiClient();
  const store = {
    apiFetch: async () => ({ ok: true, status: 200, data: { revision: 2, draftDigest: 'sha256:new' } }),
    announce: () => {},
  };
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(Compose, {
      draft,
      store,
      onClose: () => {},
      onJobCreated: () => {},
    }));
  });
  assert.equal(renderer.root.findAll((n) => n.type === 'input' && n.props.id === 'fmail-cc').length, 0);
  assert.equal(renderer.root.findAll((n) => n.type === 'input' && n.props.id === 'fmail-bcc').length, 0);
  const ccBtn = buttonByText(renderer, '添加抄送');
  const bccBtn = buttonByText(renderer, '添加密送');
  assert.ok(ccBtn);
  assert.ok(bccBtn);
  await act(async () => {
    ccBtn.props.onClick();
  });
  assert.equal(renderer.root.findAll((n) => n.type === 'input' && n.props.id === 'fmail-cc').length, 1);
  assert.equal(renderer.root.findAll((n) => n.type === 'input' && n.props.id === 'fmail-bcc').length, 0);
  await act(async () => {
    bccBtn.props.onClick();
  });
  assert.equal(renderer.root.findAll((n) => n.type === 'input' && n.props.id === 'fmail-bcc').length, 1);
  await act(async () => renderer.unmount());

  const sentJob = { id: 'sj_done', state: 'sent', cancelBefore: null, draftId: 'dr_done', revision: 1, errorCode: null };
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(SendJobStatus, {
      jobs: [sentJob],
      store,
      onJobUpdated: () => {},
    }));
  });
  const dismissBtn = buttonByText(renderer, '关闭');
  assert.ok(dismissBtn);
  await act(async () => {
    dismissBtn.props.onClick();
  });
  assert.equal(renderer.root.findAll((n) => n.props.className === 'fmail-job-bar').length, 0);
  await act(async () => renderer.unmount());
});

test('D-01 & D-09 regression: Cmd/Ctrl+Enter only saves draft, floating compose toggles fullscreen, reply_all keeps Bcc collapsed, attachment hint & autosave fire', async () => {
  const { Compose } = loadUiClient();
  const calls = [];
  const store = {
    apiFetch: async (path, init = {}) => {
      calls.push({ path, method: init.method ?? 'GET' });
      if (init.method === 'PATCH') return { ok: true, status: 200, data: { revision: 2, draftDigest: 'sha256:new' } };
      throw new Error(`unexpected request ${init.method ?? 'GET'} ${path}`);
    },
    announce: () => {},
  };
  const replyAllDraft = {
    ...draft,
    kind: 'reply_all',
    to: [addr('sender')],
    cc: [addr('c1'), addr('c2'), addr('c3'), addr('c4'), addr('c5')],
    bcc: [],
    subject: 'Weekly report',
    text: '详情请查收',
  };
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(Compose, {
      draft: replyAllDraft,
      store,
      supportsOab: false,
      onClose: () => {},
      onJobCreated: () => {},
    }));
  });

  const panel = renderer.root.find((n) => n.props.className === 'fmail-compose-panel');
  assert.equal(panel.props['data-fullscreen'], 'false');
  assert.equal(buttonText(renderer.root.find((n) => n.type === 'h2')), '全部回复');
  assert.equal(renderer.root.findAll((n) => n.type === 'input' && n.props.id === 'fmail-bcc').length, 0, 'reply_all with Cc must not auto-expand empty Bcc');
  assert.ok(renderer.root.findAll((n) => typeof n.props.children === 'string' && n.props.children.includes('修订')).length === 0);
  const warnBanner = renderer.root.findByProps({ 'data-testid': 'fmail-compose-presend-warnings' });
  assert.ok(warnBanner, 'unified pre-send warning banner shown');
  assert.ok(
    warnBanner.findAll((n) => (Array.isArray(n.props?.children) ? n.props.children.join('') : String(n.props?.children ?? '')).includes('附件')).length > 0,
    'attachment keyword hint shown',
  );

  // Large Cc list collapses behind +2 人 · 展开 button.
  const expandCcChips = buttons(renderer).find((b) => Array.isArray(b.props.children) && b.props.children.join('').includes('+2 人'));
  assert.ok(expandCcChips);

  // Fullscreen toggle.
  await act(async () => {
    buttonByText(renderer, '全屏').props.onClick();
  });
  assert.equal(renderer.root.find((n) => n.props.className === 'fmail-compose-panel').props['data-fullscreen'], 'true');

  // Cmd+Enter and Ctrl+Enter MUST only PATCH draft, never POST /send.
  await act(async () => {
    panel.props.onKeyDown({ metaKey: true, key: 'Enter', preventDefault() {}, nativeEvent: { isComposing: false } });
    await settle();
  });
  assert.deepEqual(calls, [{ path: '/drafts/dr_1', method: 'PATCH' }]);

  await act(async () => {
    panel.props.onKeyDown({ ctrlKey: true, key: 'Enter', preventDefault() {}, nativeEvent: { isComposing: true } });
    await settle();
  });
  assert.equal(calls.length, 1, 'IME composing Cmd/Ctrl+Enter must be ignored');

  // 1000ms idle auto-save after edit.
  await act(async () => {
    renderer.root.findByProps({ 'data-testid': 'fmail-compose-rich-editor' }).props.onInput({ currentTarget: { innerHTML: '<p>auto saved text</p>' } });
  });
  await act(async () => {
    const deadline = Date.now() + 5_000;
    while (calls.length < 2 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25));
      await settle();
    }
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].method, 'PATCH');
  assert.ok(calls.every((c) => !c.path.endsWith('/send')));
  await act(async () => renderer.unmount());
});

test('D-11 & D-12 regression: FolderPicker hides 0 counts, Reader collapses long recipients & switches paper mode, Settings hides OAB when unsupported and guards protected Save', async () => {
  const darkDoc = {
    body: { hasAttribute: (name) => name === 'data-ds-dark-theme' },
    documentElement: { dataset: { dsThemeSource: 'dark' } },
    addEventListener() {},
    removeEventListener() {},
    querySelector: () => null,
  };
  const { FolderPicker, Reader, Settings } = loadUiClient(darkDoc);

  // FolderPicker hides (0).
  let r;
  await act(async () => {
    r = TestRenderer.create(React.createElement(FolderPicker, {
      folders: [
        { id: '1', name: '收件箱', role: 'inbox', unreadCount: 3 },
        { id: '3', name: '已发送', role: 'sent', unreadCount: 0 },
      ],
      activeFolderId: '3',
      onSelect: () => {},
    }));
  });
  const triggerText = buttonText(r.root.findByType('button'));
  assert.equal(triggerText, '已发送');
  await act(async () => r.unmount());

  // Reader collapses >3 recipients, toggles paper mode, and stays quiet when folderEmpty=true.
  await act(async () => {
    r = TestRenderer.create(React.createElement(Reader, {
      message: null,
      loading: false,
      folderEmpty: true,
      onBack: () => {},
      onReply: () => {},
    }));
  });
  assert.equal(r.root.findAll((n) => n.props.className === 'fmail-empty-reader').length, 0);
  await act(async () => {
    r.update(React.createElement(Reader, {
      message: {
        id: 'm_big',
        folderId: '1',
        spamState: 'clean',
        isRead: true,
        headersWhitelist: {},
        from: { name: 'Bob', email: addr('bob') },
        to: [addr('u1'), addr('u2'), addr('u3'), addr('u4'), addr('u5')],
        cc: [],
        subject: 'Big list',
        receivedAt: '2026-12-28T08:00:00.000Z',
        bodyView: { kind: 'html', sanitizedHtml: '<!doctype html><html lang="zh-CN"><head></head><body>Hi</body></html>' },
      },
      loading: false,
      onBack: () => {},
      onReply: () => {},
    }));
  });
  const toggleBtn = r.root.findByProps({ 'data-testid': 'fmail-contact-header' })
    .findAllByType('button')
    .find((b) => buttonText(b).includes('等 5 人'));
  assert.ok(toggleBtn, 'MailContactHeader summarizes 5 recipients');
  await act(async () => {
    toggleBtn.props.onClick({ stopPropagation() {} });
  });
  assert.ok(buttonByText(r, '收起联系人'));
  assert.ok(r.root.findByProps({ 'data-testid': 'fmail-contact-drawer' }).findAllByProps({ className: 'fmail-contact-chip' }).length === 5);
  await act(async () => {
    buttonByText(r, '更多').props.onClick();
  });
  await act(async () => {
    buttonByText(r, '切换浅色纸面').props.onClick();
  });
  assert.ok(r.root.findByType('iframe').props.srcDoc.includes('data-fmail-paper="light"'));
  await act(async () => r.unmount());

  // Settings hides OAB input when supportsOab=false, disables 保存名单 until dirty, and renders 诊断 drawer.
  const store = {
    getSnapshot: () => ({
      initialized: true,
      iamDenied: false,
      offline: false,
      statusMessage: '',
      bootstrap: {
        account: { accountId: 'acc_1', email: addr('alice') },
        bound: true,
        auth: { state: 'connected', email: addr('alice'), lastVerifiedAt: null },
        transport: { available: true },
        capabilities: { supportsFolderRole: true, supportsSentLookup: false, supportsOab: false },
        settings: null,
        sync: { inFlight: false },
      },
    }),
    subscribe: () => () => {},
    refreshBootstrap: async () => null,
    apiFetch: async (path) => {
      if (path === '/settings') return { ok: true, status: 200, data: { syncIntervalSec: 60, oabSyncIntervalSec: 21600, undoDelayMs: 4500, updatedAt: null } };
      if (path === '/contact-bindings') return { ok: true, status: 200, data: { bindings: [] } };
      if (path === '/protected-recipients') return { ok: true, status: 200, data: { status: 'ready', version: 1, recipients: [], available: true } };
      if (path === '/attachments/cache/stats') return { ok: true, status: 200, data: { usedBytes: 0, quotaBytes: 2 * 1024 * 1024 * 1024, readyCount: 0, downloadingCount: 0, failedCount: 0, protectedCount: 0, autoDownloadMaxBytes: 50 * 1024 * 1024 } };
      throw new Error(`unexpected GET ${path}`);
    },
  };
  await act(async () => {
    r = TestRenderer.create(React.createElement(Settings, { store }));
    await settle();
  });
  assert.equal(r.root.findAll((n) => n.type === 'input' && n.props.id === 'fmail-oab-interval').length, 0);
  assert.equal(buttonByText(r, '保存名单').props.disabled, true);
  assert.equal(r.root.findAllByType('details').length, 1);
  await act(async () => r.unmount());
});

test('ConnectCard renders polished skeleton, identity badge, semantic status tones, authorizing steps, and disables invalid login actions', async () => {
  const { App } = loadUiClient();
  const makeStateStore = (snapshot) => ({
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    async refreshBootstrap() { return snapshot.bootstrap; },
    async startAuth() {},
    async cancelAuth() {},
    announce() {},
    setOffline() {},
    async apiFetch() { return { ok: true, status: 200, data: {} }; },
  });
  const baseBootstrap = (auth) => ({
    account: null,
    bound: false,
    auth,
    transport: { available: true },
    capabilities: { supportsFolderRole: true, supportsSentLookup: false, supportsOab: false },
    settings: null,
    sync: { inFlight: false },
  });
  const email = addr('001533');

  // Skeleton state.
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(App, {
      store: makeStateStore({ initialized: false, iamDenied: false, offline: false, bootstrap: null, statusMessage: '' }),
    }));
  });
  assert.equal(renderer.root.findAll((n) => n.props['aria-busy'] === 'true').length, 1);
  await act(async () => renderer.unmount());

  // Initial needs-login: no status callout, readonly identity tag, primary CTA, trust footer.
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(App, {
      store: makeStateStore({
        initialized: true,
        iamDenied: false,
        offline: false,
        bootstrap: baseBootstrap({ state: 'needs-login', reason: 'initial', email, lastVerifiedAt: null }),
        statusMessage: '',
      }),
    }));
  });
  assert.equal(renderer.root.findAll((n) => n.props.className === 'fmail-auth-status').length, 0);
  assert.equal(renderer.root.findAll((n) => n.props.className === 'fmail-auth-identity-tag').length, 1);
  assert.equal(renderer.root.findAll((n) => n.props.className === 'fmail-auth-trust').length, 1);
  assert.ok(buttonByText(renderer, '登录企业邮箱'));
  await act(async () => renderer.unmount());

  // Cancelled: warn callout + CTA.
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(App, {
      store: makeStateStore({
        initialized: true,
        iamDenied: false,
        offline: false,
        bootstrap: baseBootstrap({ state: 'needs-login', reason: 'cancelled', email, lastVerifiedAt: null }),
        statusMessage: '',
      }),
    }));
  });
  assert.equal(renderer.root.findAll((n) => n.props.className === 'fmail-auth-status' && n.props['data-tone'] === 'warn').length, 1);
  await act(async () => renderer.unmount());

  // Authorizing: live dot subtitle + 3-step horizontal guide + cancel button + compact footer omitted.
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(App, {
      store: makeStateStore({
        initialized: true,
        iamDenied: false,
        offline: false,
        bootstrap: baseBootstrap({ state: 'authorizing', email, lastVerifiedAt: null }),
        statusMessage: '',
      }),
    }));
  });
  assert.equal(renderer.root.findAll((n) => n.props.className === 'fmail-auth-brand-pulse').length, 1);
  assert.equal(renderer.root.findAll((n) => n.props.className === 'fmail-auth-step').length, 3);
  assert.equal(renderer.root.findAll((n) => n.props.className === 'fmail-auth-trust').length, 0);
  assert.ok(buttonByText(renderer, '取消'));
  await act(async () => renderer.unmount());

  // Account mismatch: danger callout + explicit retry button.
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(App, {
      store: makeStateStore({
        initialized: true,
        iamDenied: false,
        offline: false,
        bootstrap: baseBootstrap({ state: 'unavailable', reason: 'account-mismatch', email, lastVerifiedAt: null }),
        statusMessage: '',
      }),
    }));
  });
  assert.equal(renderer.root.findAll((n) => n.props.className === 'fmail-auth-status' && n.props['data-tone'] === 'danger').length, 1);
  assert.ok(buttonByText(renderer, '重新登录企业邮箱'));
  await act(async () => renderer.unmount());

  // Config missing: warn callout + no login CTA.
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(App, {
      store: makeStateStore({
        initialized: true,
        iamDenied: false,
        offline: false,
        bootstrap: baseBootstrap({ state: 'unavailable', reason: 'config-missing', email: null, lastVerifiedAt: null }),
        statusMessage: '',
      }),
    }));
  });
  assert.equal(renderer.root.findAll((n) => n.props.className === 'fmail-auth-status' && n.props['data-tone'] === 'warn').length, 1);
  assert.equal(buttons(renderer).length, 0);
  await act(async () => renderer.unmount());

  // Needs-login transport-unavailable: non-VPN warn callout + retry CTA.
  const transportCopy = authCopyFor({
    state: 'needs-login',
    email,
    reason: 'transport-unavailable',
    lastVerifiedAt: null,
  }, false);
  assert.equal(transportCopy.mode, 'start');
  assert.equal(transportCopy.actionLabel, '重试');
  assert.ok(!transportCopy.text.includes('VPN'));
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(App, {
      store: makeStateStore({
        initialized: true,
        iamDenied: false,
        offline: false,
        bootstrap: baseBootstrap({ state: 'needs-login', reason: 'transport-unavailable', email, lastVerifiedAt: null }),
        statusMessage: '',
      }),
    }));
  });
  assert.equal(renderer.root.findAll((n) => n.props.className === 'fmail-auth-status' && n.props['data-tone'] === 'warn').length, 1);
  assert.ok(buttonByText(renderer, '重试'));
  await act(async () => renderer.unmount());
});

test('ConnectCard clears submitting spinner when onStartAuth settles without changing auth state', async () => {
  const { App } = loadUiClient();
  const email = addr('alice');
  let resolveStart;
  let calls = 0;
  const snapshot = {
    initialized: true,
    iamDenied: false,
    offline: false,
    bootstrap: {
      account: null,
      bound: false,
      auth: { state: 'needs-login', reason: 'transport-unavailable', email, lastVerifiedAt: null },
      transport: { available: true },
      capabilities: { supportsFolderRole: true, supportsSentLookup: false, supportsOab: false },
      settings: null,
      sync: { inFlight: false },
    },
    statusMessage: '',
  };
  const store = {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    async refreshBootstrap() { return snapshot.bootstrap; },
    startAuth() {
      calls += 1;
      return new Promise((resolve) => { resolveStart = resolve; });
    },
    async cancelAuth() {},
    announce() {},
    setOffline() {},
    apiFetch: async () => ({ ok: false, status: 503, code: 'TRANSPORT_UNAVAILABLE' }),
  };

  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(App, { store }));
  });
  const cta = buttonByText(renderer, '重试');
  assert.ok(cta);
  assert.equal(cta.props.disabled, false);

  await act(async () => {
    cta.props.onClick();
  });
  assert.equal(calls, 1);
  assert.equal(renderer.root.findByType('button').props.disabled, true);

  await act(async () => {
    resolveStart();
    await settle();
  });
  const recovered = buttonByText(renderer, '重试');
  assert.ok(recovered, 'CTA must return to Retry label after rejected/unchanged startAuth');
  assert.equal(recovered.props.disabled, false);
  await act(async () => renderer.unmount());
});

test('Settings bootstraps when uninitialized and polls refreshBootstrap while authorizing', async () => {
  const listeners = new Set();
  let intervalCb = null;
  let intervalMs = null;
  let cleared = false;
  const documentStub = {
    hidden: false,
    body: {},
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
  };
  let captured = null;
  const sandbox = {
    window: {
      __ModuleLoader__: { load(definition) { captured = definition; } },
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      setInterval(cb, ms) { intervalCb = cb; intervalMs = ms; return 42; },
      clearInterval(id) { if (id === 42) cleared = true; },
      addEventListener() {},
      removeEventListener() {},
    },
    document: documentStub,
    AbortController,
    URLSearchParams,
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
  };
  vm.runInNewContext(readFileSync(CLIENT_FILE, 'utf8'), sandbox, { filename: CLIENT_FILE });
  const { Settings } = captured.factory((name) => {
    if (name === 'react') return React;
    throw new Error(`unexpected browser import: ${name}`);
  });

  const email = addr('alice');
  let refreshCount = 0;
  let snapshot = {
    initialized: false,
    iamDenied: false,
    offline: false,
    bootstrap: null,
    statusMessage: '',
  };
  const emit = (next) => {
    snapshot = next;
    for (const listener of listeners) listener();
  };
  const store = {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    async refreshBootstrap() {
      refreshCount += 1;
      if (refreshCount === 1) {
        emit({
          ...snapshot,
          initialized: true,
          bootstrap: {
            account: null,
            bound: false,
            auth: { state: 'authorizing', email, lastVerifiedAt: null },
            transport: { available: true },
            capabilities: { supportsFolderRole: true, supportsSentLookup: false, supportsOab: false },
            settings: null,
            sync: { inFlight: false },
          },
        });
      }
      return snapshot.bootstrap;
    },
    async startAuth() {},
    async cancelAuth() {},
    announce() {},
    setOffline() {},
    apiFetch: async (path) => {
      if (path === '/settings') {
        return { ok: true, status: 200, data: { syncIntervalSec: 60, oabSyncIntervalSec: 21600, undoDelayMs: 4500, updatedAt: null } };
      }
      if (path === '/contact-bindings') {
        return { ok: true, status: 200, data: { bindings: [] } };
      }
      if (path === '/protected-recipients') {
        return { ok: true, status: 200, data: { status: 'ready', version: 1, recipients: [], available: true } };
      }
      return { ok: true, status: 200, data: {} };
    },
  };

  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(Settings, { store }));
    await settle();
  });
  assert.equal(refreshCount, 1, 'Settings must bootstrap on mount when uninitialized');
  assert.equal(intervalMs, 1000, 'Settings must poll every 1s while authorizing');
  assert.ok(intervalCb);

  await act(async () => {
    intervalCb();
    await settle();
  });
  assert.equal(refreshCount, 2, 'Settings polling tick must call refreshBootstrap');

  await act(async () => {
    emit({
      ...snapshot,
      bootstrap: {
        ...snapshot.bootstrap,
        bound: true,
        auth: { state: 'connected', email, lastVerifiedAt: '2026-12-28T06:00:00.000Z' },
      },
    });
    await settle();
  });
  assert.equal(cleared, true, 'Settings must stop polling after leaving authorizing');
  await act(async () => renderer.unmount());
});

test('createMailStore apiFetch syncs unavailable(account-mismatch) on MAIL_NOT_BOUND and ConnectCard survives rejecting startAuth', async () => {
  const email = addr('alice');
  let nextFetchResponse = null;
  let captured = null;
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
    document: {
      hidden: false,
      body: {},
      activeElement: null,
      addEventListener() {},
      removeEventListener() {},
    },
    fetch: async () => nextFetchResponse,
    URLSearchParams,
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
  };
  vm.runInNewContext(readFileSync(CLIENT_FILE, 'utf8'), sandbox, { filename: CLIENT_FILE });
  const { createMailStore, App } = captured.factory((name) => {
    if (name === 'react') return React;
    throw new Error(`unexpected browser import: ${name}`);
  });

  const store = createMailStore('/mail/v1');
  nextFetchResponse = {
    ok: true,
    status: 200,
    async text() {
      return JSON.stringify({
        account: { accountId: 'acc_1', email },
        bound: true,
        auth: { state: 'connected', email, lastVerifiedAt: '2026-12-28T06:00:00.000Z' },
        transport: { available: true },
        capabilities: { supportsFolderRole: true, supportsSentLookup: true, supportsOab: true },
        settings: null,
        sync: { inFlight: false },
      });
    },
  };
  await store.refreshBootstrap();
  assert.equal(store.getSnapshot().bootstrap.auth.state, 'connected');

  nextFetchResponse = {
    ok: false,
    status: 409,
    async text() {
      return JSON.stringify({
        error: {
          code: 'MAIL_NOT_BOUND',
          message: '当前企业邮箱尚未连接',
          details: { reason: 'account-mismatch' },
        },
      });
    },
  };
  const res = await store.apiFetch('/folders');
  assert.equal(res.ok, false);
  assert.equal(res.code, 'MAIL_NOT_BOUND');
  const snap = store.getSnapshot();
  assert.equal(snap.bootstrap.bound, false);
  assert.equal(snap.bootstrap.auth.state, 'unavailable');
  assert.equal(snap.bootstrap.auth.reason, 'account-mismatch');
  assert.equal(snap.bootstrap.auth.lastVerifiedAt, null);

  // ConnectCard must recover from a rejecting startAuth without leaving submitting stuck.
  const rejectSnapshot = {
    initialized: true,
    iamDenied: false,
    offline: false,
    bootstrap: {
      account: null,
      bound: false,
      auth: { state: 'needs-login', reason: 'transport-unavailable', email, lastVerifiedAt: null },
      transport: { available: true },
      capabilities: { supportsFolderRole: true, supportsSentLookup: false, supportsOab: false },
      settings: null,
      sync: { inFlight: false },
    },
    statusMessage: '',
  };
  const rejectingStore = {
    getSnapshot: () => rejectSnapshot,
    subscribe: () => () => {},
    async refreshBootstrap() { return rejectSnapshot.bootstrap; },
    startAuth: () => Promise.reject(new Error('network boom')),
    async cancelAuth() {},
    announce() {},
    setOffline() {},
    apiFetch: async () => ({ ok: false, status: 503, code: 'TRANSPORT_UNAVAILABLE' }),
  };
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(App, { store: rejectingStore }));
  });
  await act(async () => {
    buttonByText(renderer, '重试').props.onClick();
    await settle();
  });
  const recovered = buttonByText(renderer, '重试');
  assert.ok(recovered);
  assert.equal(recovered.props.disabled, false);
  await act(async () => renderer.unmount());
});

test('P1-B UI regression: Sent toSummary, attachment icon & Reader bar, read-state toggle, search/filters, load older, and sidebar unread badge', async () => {
  const { MailList, Reader, apply: applyClient } = loadUiClient();
  const textOf = (node) => {
    if (node === null || node === undefined || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(textOf).join('');
    return (node.children ?? []).map(textOf).join('');
  };

  // MailList on Sent folder displays 致：<toSummary> and paperclip icon; shows 加载更早邮件 when remote cursor exists.
  let loadOlderClicked = 0;
  let listRenderer;
  await act(async () => {
    listRenderer = TestRenderer.create(React.createElement(MailList, {
      items: [{
        id: 'm_out_1',
        folderId: '3',
        spamState: 'clean',
        isRead: true,
        from: { name: 'Owner', email: addr('owner') },
        toSummary: 'Alice 等 2 人',
        hasAttachment: true,
        subject: 'Proposal',
        snippet: 'See file',
        receivedAt: '2026-12-28T08:00:00.000Z',
        hasHtml: true,
      }],
      selectedId: null,
      activeFolderRole: 'sent',
      hasMore: true,
      onLoadMore: () => { loadOlderClicked += 1; },
      onSelect: () => {},
      loading: false,
    }));
  });
  const listText = textOf(listRenderer.toJSON());
  assert.ok(listText.includes('致：Alice 等 2 人'));
  assert.ok(listRenderer.root.findAllByProps({ 'aria-label': '含附件' }).length === 1);
  await act(async () => {
    buttonByText(listRenderer, '加载更多').props.onClick();
  });
  assert.equal(loadOlderClicked, 1);
  await act(async () => listRenderer.unmount());

  // Reader renders attachment metadata strip and read-state toggle button.
  const toggled = [];
  let readerRenderer;
  await act(async () => {
    readerRenderer = TestRenderer.create(React.createElement(Reader, {
      message: {
        id: 'm_att_1',
        folderId: '1',
        spamState: 'clean',
        isRead: true,
        from: { name: 'Alice', email: addr('alice') },
        to: [addr('owner')],
        cc: [],
        subject: 'Report',
        receivedAt: '2026-12-28T08:00:00.000Z',
        hasAttachment: true,
        attachments: [
          { id: 'a1', fileName: 'Q4.pdf', mimeType: 'application/pdf', byteSize: 4096, isInline: false, kind: 'attachment' },
          { id: 'i1', fileName: 'inline-1.png', mimeType: 'image/png', byteSize: 512, isInline: true, kind: 'inline' },
        ],
        bodyView: { kind: 'text', text: 'Attached' },
      },
      loading: false,
      supportsReadState: true,
      onToggleRead: (msg, next) => toggled.push([msg.id, next]),
      onBack: () => {},
      onReply: () => {},
    }));
  });
  const attToggle = readerRenderer.root.findByProps({ 'data-testid': 'fmail-attachments-toggle-btn' });
  assert.equal(attToggle.props['aria-expanded'], false);
  await act(async () => { attToggle.props.onClick(); });
  const readerText = textOf(readerRenderer.toJSON());
  assert.ok(readerText.includes('Q4.pdf'));
  assert.ok(readerText.includes('4.0 KB'));
  assert.ok(readerText.includes('内联'));
  assert.equal(readerText.includes('前往企业邮箱网页版'), false);
  assert.ok(readerText.includes('当前网络或邮箱通道暂不可用'));
  await act(async () => {
    buttonByText(readerRenderer, '更多').props.onClick();
  });
  await act(async () => {
    buttonByText(readerRenderer, '标为未读').props.onClick();
  });
  assert.deepEqual(toggled, [['m_att_1', false]]);
  await act(async () => readerRenderer.unmount());

  // App topbar search & filters emit expected query params and SidebarTrailingBadge displays 99+.
  const seenUrls = [];
  const bootstrapData = {
    account: { accountId: 'acc_ui_p1b', email: addr('owner') },
    bound: true,
    auth: { state: 'connected', email: addr('owner'), lastVerifiedAt: '2026-12-28T08:00:00.000Z' },
    transport: { available: true },
    capabilities: { supportsFolderRole: true, supportsSentLookup: false, supportsOab: false, supportsReadState: true },
    settings: { syncIntervalSec: 3600, oabSyncIntervalSec: 21600, undoDelayMs: 4500, updatedAt: null },
    sync: { inFlight: false },
    unreadCount: 120,
  };
  const mockFetch = async (url) => {
    const u = String(url);
    seenUrls.push(u);
    if (u.endsWith('/availability')) return new Response(JSON.stringify({ visible: true, reachable: true, reason: 'ok' }), { status: 200 });
    if (u.endsWith('/bootstrap')) return new Response(JSON.stringify(bootstrapData), { status: 200 });
    if (u.endsWith('/folders')) return new Response(JSON.stringify({ folders: [{ id: '1', name: '收件箱', role: 'inbox', unreadCount: 120 }] }), { status: 200 });
    if (u.endsWith('/today')) {
      return new Response(JSON.stringify({
        counts: { unreadClean: 120, outstandingCommitments: 0, openTodoCount: 0, pendingSends: 0 },
        focusMessages: [],
        views: { today: { todos: [], urgentCommitments: [] }, waiting: { todos: [], commitments: [] }, following: { todos: [] } },
        pendingConfirmations: [],
        briefingSummary: { headline: '', emptyWindow: true },
      }), { status: 200 });
    }
    if (u.includes('/send-jobs')) return new Response(JSON.stringify({ items: [] }), { status: 200 });
    return new Response(JSON.stringify({ items: [], nextCursor: null }), { status: 200 });
  };
  const { apply: applyWithFetch } = loadUiClient(null, { fetch: mockFetch });
  const registrations = [];
  let cleanup = null;
  const mockCtx = {
    slots: {
      inject: (_name, cb) => cb(),
      register: (opts, Comp) => { registrations.push({ opts, Comp }); return () => {}; },
    },
    effect: (fn) => { cleanup = fn(); },
  };
  applyWithFetch(mockCtx);
  await settle();
  await settle();
  const trailing = registrations.find((r) => r.opts.name === 'sidebar.panellist.trailing');
  const main = registrations.find((r) => r.opts.name === 'main');
  assert.ok(trailing && main, 'expected main and sidebar.panellist.trailing slots');
  let mainRenderer;
  let badgeRenderer;
  await act(async () => {
    mainRenderer = TestRenderer.create(React.createElement(main.Comp, {}));
    badgeRenderer = TestRenderer.create(React.createElement(trailing.Comp, {}));
    await settle();
  });
  assert.equal(textOf(badgeRenderer.toJSON()), '99+');

  await act(async () => {
    buttonByText(mainRenderer, '收发箱').props.onClick();
    await settle();
  });
  await act(async () => {
    buttons(mainRenderer).find((b) => buttonText(b).trim().startsWith('未读')).props.onClick();
    buttonByText(mainRenderer, '筛选').props.onClick();
    await settle();
  });
  await act(async () => {
    buttonByText(mainRenderer, '仅看含附件').props.onClick();
    await settle();
  });
  assert.ok(seenUrls.some((u) => u.includes('unreadOnly=1') && u.includes('hasAttachment=1')));

  await act(async () => {
    mainRenderer.unmount();
    badgeRenderer.unmount();
  });
  cleanup?.();
});

test('dual-theme host sync, inbox/reader ergonomics, cross-field dedup, draft discard, and sent-job loop', async () => {
  const textOf = (node) => {
    if (node === null || node === undefined || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(textOf).join('');
    return (node.children ?? []).map(textOf).join('');
  };

  // 1. Live MutationObserver updates Reader iframe paper mode when body[data-ds-dark-theme] toggles.
  let isDark = false;
  let observerCb = null;
  class FakeMutationObserver {
    constructor(cb) { observerCb = cb; }
    observe() {}
    disconnect() { observerCb = null; }
  }
  const themeDoc = {
    body: { hasAttribute: (name) => name === 'data-ds-dark-theme' && isDark },
    documentElement: { dataset: { dsThemeSource: 'system' } },
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
    querySelector: () => null,
  };
  const { Reader, MailList, Compose, DraftsPanel, SendJobStatus } = loadUiClient(themeDoc, {
    MutationObserver: FakeMutationObserver,
  });

  let readerRenderer;
  try {
    await act(async () => {
      readerRenderer = TestRenderer.create(React.createElement(Reader, {
        message: {
          id: 'm_theme',
          folderId: '1',
          spamState: 'clean',
          isRead: true,
          from: { name: 'Alice', email: addr('alice') },
          to: [addr('owner')],
          cc: [],
          subject: 'Theme Check',
          receivedAt: '2026-12-28T08:00:00.000Z',
          bodyView: { kind: 'html', sanitizedHtml: '<!doctype html><html lang="zh-CN"><head></head><body>Hello</body></html>' },
        },
        loading: false,
        hasPrev: true,
        hasNext: false,
        onPrev: () => {},
        onNext: () => {},
        onBack: () => {},
        onReply: () => {},
      }));
    });
    assert.ok(readerRenderer.root.findByType('iframe').props.srcDoc.includes('data-fmail-paper="light"'));
    await act(async () => {
      buttonByText(readerRenderer, '更多').props.onClick();
    });
    assert.ok(buttonByText(readerRenderer, '切换深色纸面'));
    assert.equal(readerRenderer.root.findAllByProps({ 'data-testid': 'fmail-remote-image-bar' }).length, 0, 'no redundant banner when no blocked remote images');

    await act(async () => {
      isDark = true;
      observerCb?.();
    });
    assert.ok(readerRenderer.root.findByType('iframe').props.srcDoc.includes('data-fmail-paper="dark"'));
    assert.ok(buttonByText(readerRenderer, '切换浅色纸面'));
    assert.equal(readerRenderer.root.findByProps({ 'aria-label': '上一封' }).props.disabled, false);
    assert.equal(readerRenderer.root.findByProps({ 'aria-label': '下一封' }).props.disabled, true);
  } finally {
    if (readerRenderer) await act(async () => readerRenderer.unmount());
  }

  // 2. MailList renders sibling quick read toggle (never nested inside row button) and highlights search query.
  const readToggled = [];
  let listRenderer;
  try {
    await act(async () => {
      listRenderer = TestRenderer.create(React.createElement(MailList, {
        items: [{
          id: 'm_hl',
          folderId: '1',
          spamState: 'clean',
          isRead: false,
          from: { name: 'Alice', email: addr('alice') },
          subject: 'Budget Review Q4',
          snippet: 'Please review budget numbers',
          receivedAt: '2026-12-28T08:00:00.000Z',
          hasHtml: false,
        }],
        selectedId: null,
        searchQuery: 'budget',
        supportsReadState: true,
        onToggleRead: (item, next) => readToggled.push([item.id, next]),
        onSelect: () => {},
        loading: false,
      }));
    });
    const marks = listRenderer.root.findAllByType('mark');
    assert.equal(marks.length, 2, 'subject and snippet should highlight search term');
    const toggleBtn = listRenderer.root.findByProps({ className: 'fmail-list-read-toggle' });
    await act(async () => {
      toggleBtn.props.onClick({ stopPropagation() {} });
    });
    assert.deepEqual(readToggled, [['m_hl', true]]);
  } finally {
    if (listRenderer) await act(async () => listRenderer.unmount());
  }

  // 3. Compose displays read-only sender header and rejects cross-field duplicate recipient.
  const mockStore = {
    getSnapshot: () => ({
      initialized: true,
      iamDenied: false,
      offline: false,
      statusMessage: '',
      bootstrap: {
        account: { accountId: 'acc_1', email: addr('owner') },
        bound: true,
        auth: { state: 'connected', email: addr('owner'), lastVerifiedAt: null },
        transport: { available: true },
        capabilities: { supportsFolderRole: true, supportsSentLookup: false, supportsOab: false, supportsReadState: true },
        settings: null,
        sync: { inFlight: false },
      },
    }),
    subscribe: () => () => {},
    refreshBootstrap: async () => null,
    startAuth: async () => {},
    cancelAuth: async () => {},
    announce() {},
    setOffline() {},
    apiFetch: async () => ({ ok: true, status: 200, data: { candidates: [] } }),
  };
  let composeRenderer;
  try {
    await act(async () => {
      composeRenderer = TestRenderer.create(React.createElement(Compose, {
        draft: {
          draftId: 'dr_dup',
          kind: 'reply_all',
          revision: 1,
          state: 'active',
          from: addr('owner'),
          to: [addr('alice')],
          cc: [addr('bob')],
          bcc: [],
          subject: 'Re: Hi',
          text: 'Hello',
          draftDigest: 'sha256:abc',
        },
        store: mockStore,
        onClose: () => {},
        onJobCreated: () => {},
      }));
    });
    assert.ok(textOf(composeRenderer.toJSON()).includes(`发件人：${addr('owner')}`));
    const ccInput = composeRenderer.root.find((n) => n.type === 'input' && n.props.id === 'fmail-cc');
    await act(async () => {
      ccInput.props.onChange({ target: { value: addr('alice') } });
    });
    await act(async () => {
      ccInput.props.onKeyDown({ key: 'Enter', preventDefault() {}, nativeEvent: { isComposing: false } });
    });
    assert.ok(textOf(composeRenderer.toJSON()).includes('该地址已在收件人中'));
  } finally {
    if (composeRenderer) await act(async () => composeRenderer.unmount());
  }

  // 4. DraftsPanel renders toSummary, snippet, and supports discard; SendJobStatus shows subject + sent link.
  const discarded = [];
  let draftsRenderer;
  try {
    await act(async () => {
      draftsRenderer = TestRenderer.create(React.createElement(DraftsPanel, {
        items: [{
          draftId: 'dr_list_1',
          kind: 'new',
          revision: 2,
          state: 'active',
          subject: 'Draft Topic',
          toSummary: 'Bob',
          snippet: 'Quick preview line',
          updatedAt: '2026-12-28T08:00:00.000Z',
        }],
        loading: false,
        error: '',
        onOpen: () => {},
        onDiscard: (d) => discarded.push(d.draftId),
        onClose: () => {},
        onRetry: () => {},
      }));
    });
    const draftsText = textOf(draftsRenderer.toJSON());
    assert.ok(draftsText.includes('Quick preview line'));
    assert.ok(draftsText.includes('致：Bob'));
    await act(async () => {
      buttonByText(draftsRenderer, '舍弃草稿').props.onClick();
    });
    assert.deepEqual(discarded, []);
    await act(async () => {
      buttonByText(draftsRenderer, '确认舍弃').props.onClick();
    });
    assert.deepEqual(discarded, ['dr_list_1']);
  } finally {
    if (draftsRenderer) await act(async () => draftsRenderer.unmount());
  }

  let openedSent = 0;
  let reopened = '';
  let jobRenderer;
  try {
    await act(async () => {
      jobRenderer = TestRenderer.create(React.createElement(SendJobStatus, {
        jobs: [
          { id: 'sj_sent', state: 'sent', cancelBefore: null, draftId: 'dr_a', revision: 1, errorCode: null, subject: 'Final PDF' },
          { id: 'sj_fail', state: 'cancelled', cancelBefore: null, draftId: 'dr_b', revision: 1, errorCode: null, subject: 'Draft B' },
        ],
        store: mockStore,
        onJobUpdated: () => {},
        onDraftReopen: (id) => { reopened = id; return true; },
        onOpenSentFolder: () => { openedSent += 1; },
      }));
    });
    assert.ok(textOf(jobRenderer.toJSON()).includes('Final PDF'));
    await act(async () => {
      buttonByText(jobRenderer, '查看已发送').props.onClick();
      buttonByText(jobRenderer, '重新编辑').props.onClick();
    });
    assert.equal(openedSent, 1);
    assert.equal(reopened, 'dr_b');
  } finally {
    if (jobRenderer) await act(async () => jobRenderer.unmount());
  }
});

test('8-item acceptance UI regression: single filter row, spam lock, remote image trust, ContactHeader badges, and seamless 50-item load more', async () => {
  const { App, Reader } = loadUiClient();
  const textOf = (node) => {
    if (node === null || node === undefined || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(textOf).join('');
    return (node.children ?? []).map(textOf).join('');
  };

  // 1. Reader spam lock: alert banner, grayscale lock attr, sandbox="", locked attachments, zero webmail redirect copy.
  let spamRenderer;
  await act(async () => {
    spamRenderer = TestRenderer.create(React.createElement(Reader, {
      message: {
        id: 'm_spam',
        folderId: 'spam',
        spamState: 'spam',
        isRead: true,
        from: { name: 'Bad', email: addr('phish', 'evil.example') },
        to: [addr('owner')],
        cc: [],
        subject: 'Spam Alert Test',
        receivedAt: '2026-12-29T01:00:00.000Z',
        hasAttachment: true,
        attachments: [{ id: 'a1', fileName: 'malware.zip', mimeType: 'application/zip', byteSize: 1024, isInline: false, kind: 'attachment' }],
        bodyView: { kind: 'html', sanitizedHtml: '<!doctype html><html lang="zh-CN"><head></head><body data-fmail-spam-locked="1"><p>Click here</p></body></html>' },
      },
      loading: false,
      supportsAttachmentDownload: true,
      senderDomain: { scope: 'external', domain: 'evil.example', label: '外部邮件' },
      onBack: () => {},
      onReply: () => {},
    }));
  });
  const spamText = textOf(spamRenderer.toJSON());
  assert.ok(spamRenderer.root.findByProps({ 'data-testid': 'fmail-spam-warning-banner' }));
  assert.ok(spamText.includes('垃圾邮件已禁止预览与下载所有附件'));
  assert.equal(spamText.includes('网页版'), false);
  assert.equal(spamRenderer.root.findByType('iframe').props.sandbox, '');
  assert.equal(spamRenderer.root.findByProps({ className: 'fmail-reader-stage' }).props['data-spam-locked'], 'true');
  assert.equal(spamRenderer.root.findAllByProps({ className: 'fmail-external-badge' }).length, 0);
  await act(async () => spamRenderer.unmount());

  // 2. Reader clean mail: safe clickable link sandbox, remote image opt-in + trust sender, external badge, no empty entity shelf.
  const trusted = [];
  let cleanRenderer;
  await act(async () => {
    cleanRenderer = TestRenderer.create(React.createElement(Reader, {
      message: {
        id: 'm_clean',
        folderId: '1',
        spamState: 'clean',
        isRead: true,
        from: { name: 'Partner', email: addr('sales', 'partner.example') },
        to: [addr('owner')],
        cc: [],
        subject: 'Clean Rich Mail',
        receivedAt: '2026-12-29T01:00:00.000Z',
        bodyView: {
          kind: 'html',
          sanitizedHtml: '<!doctype html><html lang="zh-CN"><head></head><body><a href="https://partner.example" target="_blank" rel="noopener noreferrer">Docs</a><span data-fmail-remote-img="https://cdn.example/a.png" data-fmail-alt="Logo">[外部图片]</span></body></html>',
        },
      },
      loading: false,
      supportsAttachmentDownload: true,
      senderDomain: { scope: 'external', domain: 'partner.example', label: '外部邮件' },
      entities: [],
      onTrustImageSender: (email) => trusted.push(email),
      onBack: () => {},
      onReply: () => {},
    }));
  });
  assert.equal(cleanRenderer.root.findByType('iframe').props.sandbox, 'allow-popups allow-popups-to-escape-sandbox');
  assert.ok(cleanRenderer.root.findByProps({ 'data-testid': 'fmail-external-sender-badge' }));
  assert.equal(cleanRenderer.root.findAllByProps({ 'data-testid': 'fmail-entity-shelf' }).length, 0);
  assert.ok(cleanRenderer.root.findByProps({ 'data-testid': 'fmail-remote-image-bar' }));
  await act(async () => {
    buttonByText(cleanRenderer, '始终信任此发件人').props.onClick();
  });
  assert.deepEqual(trusted, [addr('sales', 'partner.example')]);
  await act(async () => cleanRenderer.unmount());

  // 3. App single-row filters (zero P0/P1/P2), real totalCount display, and seamless /sync append without resetting list.
  const makeMsg = (i) => ({
    id: `m_${i}`,
    folderId: '1',
    spamState: 'clean',
    isRead: true,
    priority: i === 0 ? 'P0' : 'P2',
    from: { name: `User ${i}`, email: addr(`u${i}`) },
    subject: `Msg ${i}`,
    snippet: '',
    receivedAt: '2026-12-29T01:00:00.000Z',
    hasHtml: false,
  });
  let synced = false;
  let snapshot = {
    initialized: true,
    iamDenied: false,
    offline: false,
    statusMessage: '',
    bootstrap: {
      account: { accountId: 'acc_u8', email: addr('owner') },
      bound: true,
      auth: { state: 'connected', email: addr('owner'), lastVerifiedAt: '2026-12-29T00:00:00.000Z' },
      transport: { available: true },
      capabilities: { supportsFolderRole: true, supportsSentLookup: false, supportsOab: false, supportsReadState: true, supportsAttachmentDownload: true },
      settings: { syncIntervalSec: 3600, oabSyncIntervalSec: 21600, undoDelayMs: 4500, trustedImageSenders: [], updatedAt: null },
      sync: { inFlight: false },
    },
  };
  const calls = [];
  const store = {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    refreshBootstrap: async () => snapshot.bootstrap,
    startAuth: async () => {},
    cancelAuth: async () => {},
    announce: () => {},
    setOffline: () => {},
    setUnreadCount: () => {},
    apiFetch: async (path, init = {}) => {
      calls.push({ path, method: init.method ?? 'GET' });
      if (path === '/today') {
        return {
          ok: true,
          status: 200,
          data: {
            counts: { unreadClean: 1, outstandingCommitments: 0, openTodoCount: 0, pendingSends: 0 },
            focusMessages: [],
            views: { today: { todos: [], urgentCommitments: [] }, waiting: { todos: [], commitments: [] }, following: { todos: [] } },
            pendingConfirmations: [],
            briefingSummary: { headline: '', emptyWindow: true },
          },
        };
      }
      if (path === '/folders') {
        return {
          ok: true,
          status: 200,
          data: {
            folders: [{ id: '1', name: '收件箱', role: 'inbox', unreadCount: 1, totalCount: 120, syncCursor: synced ? null : '50' }],
          },
        };
      }
      if (path.startsWith('/send-jobs?')) return { ok: true, status: 200, data: { items: [] } };
      if (path === '/sync' && init.method === 'POST') {
        synced = true;
        return { ok: true, status: 200, data: { started: true } };
      }
      if (path.startsWith('/messages?')) {
        if (path.includes('cursor=1')) {
          return { ok: true, status: 200, data: { items: synced ? [makeMsg(1)] : [], totalCount: synced ? 2 : 1, nextCursor: null } };
        }
        return { ok: true, status: 200, data: { items: [makeMsg(0)], totalCount: 1, nextCursor: null } };
      }
      throw new Error(`unexpected ${path}`);
    },
  };
  let appRenderer;
  await act(async () => {
    appRenderer = TestRenderer.create(React.createElement(App, { store }));
    await settle();
  });
  await act(async () => {
    buttonByText(appRenderer, '收发箱').props.onClick();
    await settle();
  });
  const filterRowText = buttonText(appRenderer.root.findByProps({ 'data-testid': 'fmail-single-filter-row' }));
  assert.equal(filterRowText.includes('P0'), false);
  assert.equal(filterRowText.includes('P1'), false);
  assert.equal(buttonText(appRenderer.root.findByProps({ 'data-testid': 'fmail-list-total-count' })), '共 120 封');
  await act(async () => {
    buttonByText(appRenderer, '加载更多').props.onClick();
    await settle();
  });
  assert.ok(calls.some((c) => c.path === '/sync' && c.method === 'POST'));
  assert.ok(appRenderer.root.findAll((n) => n.props['data-mail-row-id'] === 'm_0').length > 0, 'existing rows must not be wiped');
  assert.ok(appRenderer.root.findAll((n) => n.props['data-mail-row-id'] === 'm_1').length > 0, 'new synced row appended seamlessly');
  await act(async () => appRenderer.unmount());
});

test('review-fix UI regression: local attachment cache UI (>25MB allowed, >2GB blocked, manual TRS download, danger confirm), inline failure placeholder, Settings trusted senders, and Sent filter badge', async () => {
  const notices = [];
  const failFetch = async (url) => {
    const u = String(url);
    if (u.includes('/download?inline=1')) {
      return new Response('', { status: 503 });
    }
    return new Response(JSON.stringify({ error: { code: 'INVALID_INPUT' } }), {
      status: 400,
      headers: { 'content-type': 'application/json' },
    });
  };
  const { Reader, Settings, App } = loadUiClient(null, { fetch: failFetch });
  const textOf = (node) => {
    if (node === null || node === undefined || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(textOf).join('');
    return (node.children ?? []).map(textOf).join('');
  };

  // 1. Reader attachment local cache badges, >25 MB TRS manual download, >2 GB block, failed inline marker, and controlled error toast.
  let readerRenderer;
  await act(async () => {
    readerRenderer = TestRenderer.create(React.createElement(Reader, {
      message: {
        id: 'm_guard',
        folderId: '1',
        spamState: 'clean',
        isRead: true,
        from: { name: 'Alice', email: addr('alice') },
        to: [addr('owner')],
        cc: [],
        subject: 'Guard Test',
        receivedAt: '2026-12-29T02:00:00.000Z',
        hasAttachment: true,
        attachments: [
          {
            id: 'huge',
            fileName: 'archive.zip',
            mimeType: 'application/zip',
            byteSize: 30 * 1024 * 1024,
            isInline: false,
            kind: 'trs',
            cache: { status: 'pending', receivedBytes: 0, totalBytes: 30 * 1024 * 1024, byteSize: null, sniffedMime: null, errorCode: null, manualRequired: true, dangerousOpen: false, nativeActionsAvailable: false },
          },
          { id: 'bigtxt', fileName: 'dump.log', mimeType: 'text/plain', byteSize: 3 * 1024 * 1024, isInline: false, kind: 'attachment' },
          { id: 'okdoc', fileName: 'notes.txt', mimeType: 'text/plain', byteSize: 200, isInline: false, kind: 'attachment' },
        ],
        bodyView: {
          kind: 'html',
          sanitizedHtml: '<!doctype html><html lang="zh-CN"><head></head><body><span data-fmail-inline-att="inl_missing">[加载图片中…]</span></body></html>',
        },
      },
      loading: false,
      supportsAttachmentDownload: true,
      onNotify: (msg) => notices.push(msg),
      onBack: () => {},
      onReply: () => {},
    }));
    await settle();
  });
  const attToggle2 = readerRenderer.root.findByProps({ 'data-testid': 'fmail-attachments-toggle-btn' });
  assert.equal(attToggle2.props['aria-expanded'], false);
  await act(async () => { attToggle2.props.onClick(); await settle(); });
  const readerText = textOf(readerRenderer.toJSON());
  assert.ok(readerText.includes('下载到本机'), 'TRS >50MB/manualRequired attachment should offer explicit download to local cache');
  assert.equal(readerText.includes('超 25 MB 暂不支持直传'), false, 'retired 25 MB restriction copy must not appear');
  const previewBtns = readerRenderer.root.findAll((n) => n.type === 'button' && buttonText(n).trim() === '预览');
  assert.equal(previewBtns.length, 2, 'okdoc and >2MB dump.log (truncated F15 preview) should show preview button while zip does not');
  const downloadBtns = readerRenderer.root.findAll((n) => n.type === 'button' && buttonText(n).trim() === '下载');
  assert.equal(downloadBtns.length, 3, '30 MB TRS attachment is now allowed over local streaming cache');
  assert.ok(readerRenderer.root.findByType('iframe').props.srcDoc.includes('[图片加载失败]'));
  await act(async () => {
    await downloadBtns[0].props.onClick();
  });
  assert.ok(notices.some((m) => m.includes('2 GB') || m.includes('安全策略')), 'failed controlled download must surface toast');
  await act(async () => readerRenderer.unmount());

  // 2. Settings lists and removes trustedImageSenders via PATCH /settings.
  const patches = [];
  const trustedAddr = addr('newsletter', 'partner.example');
  const settingsSnap = {
    initialized: true,
    iamDenied: false,
    offline: false,
    statusMessage: '',
    bootstrap: {
      account: { accountId: 'acc_s', email: addr('owner') },
      bound: true,
      auth: { state: 'connected', email: addr('owner'), lastVerifiedAt: '2026-12-29T00:00:00.000Z' },
      transport: { available: true },
      capabilities: { supportsFolderRole: true, supportsSentLookup: true, supportsOab: true, supportsAttachmentDownload: true, supportsRecall: true },
      settings: { syncIntervalSec: 60, oabSyncIntervalSec: 21600, undoDelayMs: 4500, signatureText: '', internalDomains: [], trustedImageSenders: [trustedAddr], updatedAt: null },
      sync: { inFlight: false },
    },
  };
  const settingsStore = {
    getSnapshot: () => settingsSnap,
    subscribe: () => () => {},
    refreshBootstrap: async () => settingsSnap.bootstrap,
    startAuth: async () => {},
    cancelAuth: async () => {},
    announce: () => {},
    setOffline: () => {},
    apiFetch: async (path, init = {}) => {
      if (path === '/settings' && init.method === 'PATCH') {
        const body = JSON.parse(init.body);
        patches.push(body);
        return { ok: true, status: 200, data: { ...settingsSnap.bootstrap.settings, ...body } };
      }
      if (path === '/settings') return { ok: true, status: 200, data: settingsSnap.bootstrap.settings };
      if (path === '/contact-bindings') return { ok: true, status: 200, data: { bindings: [] } };
      if (path === '/protected-recipients') return { ok: true, status: 200, data: { status: 'ready', version: 1, recipients: [], available: true } };
      return { ok: true, status: 200, data: {} };
    },
  };
  let settingsRenderer;
  await act(async () => {
    settingsRenderer = TestRenderer.create(React.createElement(Settings, { store: settingsStore }));
    await settle();
  });
  const row = settingsRenderer.root.findByProps({ 'data-testid': 'fmail-trusted-image-sender-row' });
  assert.ok(textOf(row).includes(trustedAddr));
  await act(async () => {
    row.find((n) => n.type === 'button' && buttonText(n).includes('移除')).props.onClick();
    await settle();
  });
  assert.deepEqual(patches, [{ trustedImageSenders: [] }]);
  await act(async () => settingsRenderer.unmount());

  // 3. Sent folder shows filter trigger badge count when P0,P1 priority is selected in Popover.
  const sentStore = {
    getSnapshot: () => settingsSnap,
    subscribe: () => () => {},
    refreshBootstrap: async () => settingsSnap.bootstrap,
    startAuth: async () => {},
    cancelAuth: async () => {},
    announce: () => {},
    setOffline: () => {},
    setUnreadCount: () => {},
    apiFetch: async (path) => {
      if (path === '/today') {
        return {
          ok: true,
          status: 200,
          data: {
            counts: { unreadClean: 0, outstandingCommitments: 0, openTodoCount: 0, pendingSends: 0 },
            focusMessages: [],
            views: { today: { todos: [], urgentCommitments: [] }, waiting: { todos: [], commitments: [] }, following: { todos: [] } },
            pendingConfirmations: [],
            briefingSummary: { headline: '', emptyWindow: true },
          },
        };
      }
      if (path === '/folders') {
        return { ok: true, status: 200, data: { folders: [{ id: '3', name: '已发送', role: 'sent', totalCount: 1 }] } };
      }
      if (path.startsWith('/send-jobs?')) return { ok: true, status: 200, data: { items: [] } };
      return { ok: true, status: 200, data: { items: [], totalCount: 0, nextCursor: null } };
    },
  };
  let appRenderer;
  await act(async () => {
    appRenderer = TestRenderer.create(React.createElement(App, { store: sentStore }));
    await settle();
  });
  await act(async () => {
    buttonByText(appRenderer, '收发箱').props.onClick();
    await settle();
  });
  await act(async () => {
    buttonByText(appRenderer, '筛选').props.onClick();
    await settle();
  });
  await act(async () => {
    buttonByText(appRenderer, '重要').props.onClick();
    await settle();
  });
  const filterBadges = appRenderer.root.findAllByProps({ className: 'fmail-filter-trigger-badge' });
  assert.ok(filterBadges.length >= 1);
  assert.equal(buttonText(filterBadges[0]), '1');
  await act(async () => appRenderer.unmount());

  // 4. AttachmentLightbox rejects spoofed PDF downgraded to application/octet-stream, and sets referrerPolicy="no-referrer" on valid PDF iframe.
  const createdUrls = [];
  const pdfClient = loadUiClient(null, {
    URL: {
      createObjectURL: (blob) => {
        const u = `blob:pdf-${createdUrls.length + 1}:${blob?.type ?? ''}`;
        createdUrls.push(u);
        return u;
      },
      revokeObjectURL: () => {},
    },
    fetch: async (url) => {
      if (String(url).includes('spoof_pdf')) {
        return new Response('<!doctype html><script>x</script>', {
          status: 200,
          headers: { 'content-type': 'application/octet-stream' },
        });
      }
      return new Response('%PDF-1.7', {
        status: 200,
        headers: { 'content-type': 'application/pdf' },
      });
    },
  });
  let spoofPdfRenderer;
  await act(async () => {
    spoofPdfRenderer = TestRenderer.create(React.createElement(pdfClient.AttachmentLightbox, {
      messageId: 'm_pdf_check',
      attachment: { id: 'spoof_pdf', fileName: 'fake.pdf', mimeType: 'application/pdf', byteSize: 32, isInline: false, kind: 'attachment' },
      onClose: () => {},
    }));
    await settle();
  });
  assert.equal(spoofPdfRenderer.root.findAllByType('iframe').length, 0);
  assert.equal(createdUrls.length, 0);
  assert.ok(textOf(spoofPdfRenderer.toJSON()).includes('内容与声明格式不符'));
  await act(async () => spoofPdfRenderer.unmount());

  let validPdfRenderer;
  await act(async () => {
    validPdfRenderer = TestRenderer.create(React.createElement(pdfClient.AttachmentLightbox, {
      messageId: 'm_pdf_check',
      attachment: { id: 'ok_pdf', fileName: 'real.pdf', mimeType: 'application/pdf', byteSize: 16, isInline: false, kind: 'attachment' },
      onClose: () => {},
    }));
    await settle();
  });
  const pdfFrame = validPdfRenderer.root.findByType('iframe');
  assert.equal(pdfFrame.props.referrerPolicy, 'no-referrer');
  assert.equal(createdUrls.length, 1);
  await act(async () => validPdfRenderer.unmount());
});

test('issue #1410 A1/A3/A6/A7/A9/A10/A11/A12/A13/A14 UI regressions', async () => {
  const textOf = (node) => {
    if (node == null || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(textOf).join('');
    return textOf(node.children ?? node.props?.children);
  };
  const docListeners = new Map();
  const docStub = {
    hidden: false,
    body: {},
    activeElement: null,
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    querySelector() { return null; },
    createElement() { return { dataset: {}, textContent: '', remove() {} }; },
    head: { appendChild() {} },
  };
  const ui = loadUiClient(docStub);

  // A1: SendJobStatus requires inline confirmation before calling POST /send-jobs/:id/resolve
  // and DraftsPanel surfaces lockedByJobState=sent_unknown resolution actions.
  const resolveCalls = [];
  const jobStore = {
    apiFetch: async (path, init = {}) => {
      resolveCalls.push({ path, method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : null });
      return { ok: true, status: 200, data: { id: 'sj_u1', state: 'cancelled', draftId: 'dr_u1', revision: 1, errorCode: 'resolved_retry_edit' } };
    },
    announce: () => {},
  };
  let reopened = null;
  let r;
  await act(async () => {
    r = TestRenderer.create(React.createElement(ui.SendJobStatus, {
      jobs: [{
        id: 'sj_u1',
        state: 'sent_unknown',
        cancelBefore: null,
        draftId: 'dr_u1',
        revision: 1,
        errorCode: null,
        reconcile: { reason: 'lookup_unsupported' },
      }],
      supportsSentLookup: false,
      store: jobStore,
      onJobUpdated: () => {},
      onDraftReopen: async (id) => { reopened = id; return true; },
    }));
  });
  assert.equal(buttonByText(r, '核对发送结果'), undefined);
  assert.ok(textOf(r.toJSON()).includes('当前邮件服务不支持自动关联核对'));
  await act(async () => { buttonByText(r, '解锁并重新编辑').props.onClick(); });
  assert.equal(resolveCalls.length, 0, 'first click only opens confirmation');
  assert.ok(r.root.findByProps({ 'data-testid': 'fmail-job-resolve-confirm' }));
  await act(async () => {
    await buttonByText(r, '确认解锁并编辑').props.onClick();
    await settle();
  });
  assert.equal(resolveCalls.length, 1);
  assert.equal(resolveCalls[0].path, '/send-jobs/sj_u1/resolve');
  assert.deepEqual(resolveCalls[0].body, { resolution: 'retry_edit', confirm: true });
  assert.equal(reopened, 'dr_u1');
  await act(async () => r.unmount());

  const draftResolutions = [];
  await act(async () => {
    r = TestRenderer.create(React.createElement(ui.DraftsPanel, {
      items: [{
        draftId: 'dr_lock',
        kind: 'new',
        revision: 2,
        subject: '锁死草稿',
        snippet: '',
        toSummary: addr('bob'),
        updatedAt: '2026-12-29T01:00:00.000Z',
        lockedByJobId: 'sj_lock',
        lockedByJobState: 'sent_unknown',
      }],
      loading: false,
      error: '',
      onOpen: () => {},
      onResolveLockedDraft: (d, res) => draftResolutions.push({ id: d.draftId, res }),
      onClose: () => {},
      onRetry: () => {},
    }));
  });
  assert.ok(textOf(r.toJSON()).includes('发送结果待确认（需人工处置）'));
  await act(async () => { buttonByText(r, '解锁并编辑').props.onClick(); });
  await act(async () => { buttonByText(r, '确认执行').props.onClick(); });
  assert.deepEqual(draftResolutions, [{ id: 'dr_lock', res: 'retry_edit' }]);
  await act(async () => r.unmount());

  // A3: BriefingDrawer (opened via App's 晨报 button) shows inline handoff feedback, manual textarea on unavailable, and openChatView button.
  let chatOpened = 0;
  const briefingStore = {
    getSnapshot: () => ({
      initialized: true,
      iamDenied: false,
      offline: false,
      statusMessage: '',
      bootstrap: {
        bound: true,
        account: { accountId: 'acc_1', email: addr('alice') },
        auth: { state: 'connected', reason: null, lastVerifiedAt: null, message: '' },
        policy: { state: 'absent', ruleSetVersion: null, maxPayloadBytes: 0 },
        capabilities: { supportsFolderRole: true, supportsSentLookup: true, supportsOab: true, supportsReadState: true, supportsAttachmentDownload: true, supportsRecall: false },
        settings: { syncIntervalSec: 60, undoDelayMs: 4500 },
        sync: { inFlight: false },
        unreadCount: 0,
        activeDraftCount: 0,
      },
    }),
    subscribe: () => () => {},
    refreshBootstrap: async () => null,
    setUnreadCount: () => {},
    setActiveDraftCount: () => {},
    consumeNavigation: () => null,
    apiFetch: async (path) => {
      if (path.startsWith('/briefings?')) return { ok: true, status: 200, data: { items: [] } };
      if (path.startsWith('/briefing-preview')) {
        return {
          ok: true,
          status: 200,
          data: {
            mode: 'live',
            sinceHours: 24,
            emptyWindow: false,
            headline: '今日 1 封紧急来信',
            counts: { total: 1, p0: 1, p1: 0, p2: 0 },
            signals: { risk_count: 1, action_create_count: 1, action_relate_count: 0, action_suggest_count: 0, gap_count: 0 },
            promotedP2Risks: [],
            actions: [{ messageId: 'm_b1', folderId: 'inbox', title: '确认方案', level: 'P0', priority: 'P0', deadlineDisplay: { deadline: '2026-12-30', hasConflict: false, conflicts: [] } }],
          },
        };
      }
      if (path === '/folders') return { ok: true, status: 200, data: { folders: [] } };
      if (path === '/today') return { ok: true, status: 200, data: { generatedAt: '2026-12-29T01:00:00.000Z', todayDate: '2026-12-29', counts: { inboxUnread: 0, unreadClean: 0, snoozedCount: 0, openTodoCount: 0, waitingTodoCount: 0, followingTodoCount: 0, todayTodoCount: 0, pendingSends: 0, outstandingCommitments: 0 }, focusMessages: [], pendingConfirmations: [], outstandingCommitments: [], views: { today: { focusMessages: [], todos: [], urgentCommitments: [], pendingConfirmations: [] }, waiting: { todos: [], commitments: [] }, following: { todos: [] } }, latestRecalcReceipt: null, briefingSummary: { headline: '', emptyWindow: true } } };
      if (path.startsWith('/send-jobs?')) return { ok: true, status: 200, data: { items: [] } };
      return { ok: true, status: 200, data: { items: [], totalCount: 0, nextCursor: null } };
    },
    handoffToChatDraft: async () => 'unavailable',
    openChatView: () => { chatOpened += 1; return true; },
    announce: () => {},
  };
  await act(async () => {
    r = TestRenderer.create(React.createElement(ui.App, { store: briefingStore }));
    await settle();
  });
  await act(async () => {
    buttonByText(r, '晨报 · 规划').props.onClick();
    await settle();
  });
  await act(async () => {
    await r.root.findByProps({ title: '问小原 · 解读晨报' }).props.onClick();
    await settle();
  });
  assert.ok(r.root.findByProps({ 'data-testid': 'fmail-briefing-handoff-status' }));
  assert.ok(r.root.findByProps({ 'aria-label': '待复制晨报摘要' }));
  await act(async () => { buttonByText(r, '前往主对话').props.onClick(); });
  assert.equal(chatOpened, 1);
  await act(async () => r.unmount());

  // A6: MailList and Reader render persistent 已归档 / 已延后 badges and cancel controls with 15s undo label.
  await act(async () => {
    r = TestRenderer.create(React.createElement(ui.MailList, {
      items: [
        { id: 'ma', folderId: 'inbox', spamState: 'clean', isRead: true, triageState: 'archived', from: { name: 'A', email: addr('a') }, subject: '已归档邮件', snippet: '', receivedAt: '2026-12-29T01:00:00.000Z', hasHtml: false },
        { id: 'ms', folderId: 'inbox', spamState: 'clean', isRead: true, triageState: 'snoozed', from: { name: 'B', email: addr('b') }, subject: '已延后邮件', snippet: '', receivedAt: '2026-12-29T01:00:00.000Z', hasHtml: false },
      ],
      selectedId: null,
      onSelect: () => {},
      loading: false,
    }));
  });
  assert.ok(r.root.findByProps({ 'data-testid': 'fmail-list-archived-badge' }));
  assert.ok(r.root.findByProps({ 'data-testid': 'fmail-list-snoozed-badge' }));
  await act(async () => r.unmount());

  const triageChanges = [];
  await act(async () => {
    r = TestRenderer.create(React.createElement(ui.Reader, {
      message: {
        id: 'ms',
        folderId: 'inbox',
        spamState: 'clean',
        isRead: true,
        triageState: 'snoozed',
        headersWhitelist: {},
        from: { name: 'B', email: addr('b') },
        to: [addr('alice')],
        cc: [],
        subject: '已延后主题',
        receivedAt: '2026-12-29T01:00:00.000Z',
        bodyView: { kind: 'text', text: '正文' },
        attachments: [],
      },
      loading: false,
      undoVisible: true,
      undoLabel: '已归档邮件',
      onUndoTriage: () => {},
      onUpdateTriage: (m, state) => triageChanges.push({ id: m.id, state }),
      onSnoozePreset: () => {},
      onBack: () => {},
      onReply: () => {},
    }));
  });
  assert.ok(buttonByText(r, '撤销（15 秒）'));
  await act(async () => { buttonByText(r, '更多').props.onClick(); });
  await act(async () => { buttonByText(r, '已延后').props.onClick(); });
  await act(async () => { buttonByText(r, '取消延后（恢复收件箱）').props.onClick(); });
  assert.deepEqual(triageChanges, [{ id: 'ms', state: 'open' }]);
  await act(async () => r.unmount());

  // A7 & A10: TodayWorkbench shows briefing drill-down, 建议上限, commitment highlight, and edit/cancel/delete confirmations.
  const cmCalls = [];
  let briefingOpened = 0;
  const todayStore = {
    apiFetch: async (path, init = {}) => {
      cmCalls.push({ path, method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : null });
      if (path === '/today') {
        return {
          ok: true,
          status: 200,
          data: {
            generatedAt: '2026-12-29T01:00:00.000Z',
            todayDate: '2026-12-29',
            counts: { inboxUnread: 3, unreadClean: 3, snoozedCount: 0, openTodoCount: 1, waitingTodoCount: 0, followingTodoCount: 0, todayTodoCount: 1, pendingSends: 0, outstandingCommitments: 1 },
            focusMessages: [],
            pendingConfirmations: [],
            outstandingCommitments: [{
              id: 'cm_1',
              title: '回执追踪项',
              version: 1,
              deadlineDate: '2026-12-30',
              notes: '',
              reminderTier: 'd1',
              canComplete: false,
              counts: { total: 1, confirmed: 0, pending: 1, pendingConfirmation: 0, waived: 0 },
              receipts: [{ id: 'rc_1', recipientEmail: addr('bob'), recipientName: 'Bob', status: 'pending' }],
            }],
            views: {
              today: { focusMessages: [], todos: [{ id: 'td_1', messageId: null, messageSubject: null, messageFolderId: null, title: '事项一', status: 'open', priority: 'high', dueDate: null, lifecycleBucket: 'active', waitingOn: '', waitingSince: null, plannedFor: '2026-12-29', snoozedUntil: null, version: 1 }], urgentCommitments: [], pendingConfirmations: [] },
              waiting: {
                todos: [],
                commitments: [{
                  id: 'cm_1',
                  title: '回执追踪项',
                  version: 1,
                  deadlineDate: '2026-12-30',
                  notes: '',
                  reminderTier: 'd1',
                  canComplete: false,
                  counts: { total: 1, confirmed: 0, pending: 1, pendingConfirmation: 0, waived: 0 },
                  receipts: [{ id: 'rc_1', recipientEmail: addr('bob'), recipientName: 'Bob', status: 'pending' }],
                }],
              },
              following: { todos: [] },
            },
            latestRecalcReceipt: null,
            briefingSummary: { headline: '重点关注预算', emptyWindow: false, signals: { risk_count: 2, action_create_count: 1, action_relate_count: 0, action_suggest_count: 0 } },
          },
        };
      }
      return { ok: true, status: 200, data: { ok: true } };
    },
    announce: () => {},
  };
  await act(async () => {
    r = TestRenderer.create(React.createElement(ui.TodayWorkbench, {
      store: todayStore,
      initialSubTab: 'today',
      highlightedCommitmentId: 'cm_1',
      onOpenMessage: () => {},
      onOpenBriefing: () => { briefingOpened += 1; },
      onOpenTodos: () => {},
    }));
    await settle();
  });
  const todayText = textOf(r.toJSON());
  assert.ok(todayText.includes('建议上限'));
  assert.ok(todayText.includes('近 24 小时研判：'));
  await act(async () => { buttonByText(r, '查看 1 项行动 / 2 项风险').props.onClick(); });
  assert.equal(briefingOpened, 1);
  await act(async () => { r.root.findAllByType('button').find((b) => buttonText(b).includes('等待中')).props.onClick(); });
  assert.equal(r.root.findByProps({ 'data-commitment-id': 'cm_1' }).props['data-highlighted'], 'true');
  await act(async () => { buttonByText(r, '取消派单').props.onClick(); });
  await act(async () => {
    await buttonByText(r, '确认取消派单').props.onClick();
    await settle();
  });
  assert.ok(cmCalls.some((c) => c.path === '/commitments/cm_1/cancel' && c.method === 'POST'));
  await act(async () => r.unmount());

  // A11: KnowledgeWorkbench archived card supports restore to draft/confirmed and confirmed delete.
  const kwCalls = [];
  const kwStore = {
    apiFetch: async (path, init = {}) => {
      kwCalls.push({ path, method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : null });
      if (path.startsWith('/knowledge') && (!init.method || init.method === 'GET')) {
        return {
          ok: true,
          status: 200,
          data: {
            items: [{ id: 'kc_arch', kind: 'summary', title: '归档知识', summary: '内容', tags: [], status: 'archived', version: 2 }],
          },
        };
      }
      return { ok: true, status: 200, data: { ok: true } };
    },
    announce: () => {},
  };
  await act(async () => {
    r = TestRenderer.create(React.createElement(ui.KnowledgeWorkbench, { store: kwStore }));
    await settle();
  });
  assert.ok(!textOf(r.toJSON()).includes('归档知识'), 'archived card is hidden under default active filter');
  const kwStatusSelect = r.root.findByProps({ 'aria-label': '筛选知识状态' });
  await act(async () => {
    kwStatusSelect.props.onChange({ target: { value: 'archived' } });
  });
  await act(async () => {
    await buttonByText(r, '恢复并确认').props.onClick();
    await settle();
  });
  assert.ok(kwCalls.some((c) => c.path === '/knowledge/kc_arch/restore' && c.body?.targetStatus === 'confirmed'));
  await act(async () => { buttonByText(r, '删除').props.onClick(); });
  await act(async () => {
    await buttonByText(r, '确认删除').props.onClick();
    await settle();
  });
  assert.ok(kwCalls.some((c) => c.path.startsWith('/knowledge/kc_arch?') && c.method === 'DELETE'));
  await act(async () => r.unmount());

  // A9: GlobalSearchModal renders time label, outbound To summary, and match excerpt.
  const searchStore = {
    apiFetch: async () => ({
      ok: true,
      status: 200,
      data: {
        engine: 'fts5',
        mail: [{
          id: 'm_out',
          folderId: 'sent',
          direction: 'outbound',
          toSummary: '张三',
          subject: '季度预算复核',
          excerpt: '请核对预算附件',
          receivedAt: '2025-11-15T01:30:00.000Z',
          from: { name: 'Alice', email: addr('alice') },
          priority: 'P1',
          hasAttachment: false,
        }],
        todos: [],
        knowledge: [],
      },
    }),
  };
  await act(async () => {
    r = TestRenderer.create(React.createElement(ui.GlobalSearchModal, {
      open: true,
      initialQuery: '预算',
      store: searchStore,
      onClose: () => {},
      onOpenMessage: () => {},
      onOpenTodos: () => {},
      onOpenKnowledge: () => {},
    }));
    await settle();
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 260));
    await settle();
  });
  const searchText = textOf(r.toJSON());
  assert.ok(searchText.includes('致：张三'));
  assert.ok(searchText.includes('请核对预算附件'));
  assert.ok(searchText.includes('2025/11/15'));
  await act(async () => r.unmount());

  // A12 & A13: App labels button 本地草稿, shows server drafts emptyHint, and lazy-creates blank compose without POST /drafts.
  const appCalls = [];
  const appStore = {
    getSnapshot: () => ({
      initialized: true,
      iamDenied: false,
      offline: false,
      statusMessage: '',
      bootstrap: {
        bound: true,
        account: { accountId: 'acc_1', email: addr('alice') },
        auth: { state: 'connected', reason: null, lastVerifiedAt: null, message: '' },
        policy: { state: 'absent', ruleSetVersion: null, maxPayloadBytes: 0 },
        capabilities: { supportsFolderRole: true, supportsSentLookup: true, supportsOab: true, supportsReadState: true, supportsAttachmentDownload: true, supportsRecall: false },
        settings: { syncIntervalSec: 60, undoDelayMs: 4500 },
        sync: { inFlight: false },
        unreadCount: 0,
        activeDraftCount: 1,
      },
    }),
    subscribe: () => () => {},
    refreshBootstrap: async () => null,
    announce: () => {},
    setUnreadCount: () => {},
    setActiveDraftCount: () => {},
    consumeNavigation: () => null,
    apiFetch: async (path, init = {}) => {
      appCalls.push({ path, method: init.method ?? 'GET' });
      if (path === '/folders') {
        return { ok: true, status: 200, data: { folders: [{ id: '2', name: '草稿箱', role: 'other', totalCount: 0 }] } };
      }
      if (path === '/today') {
        return { ok: true, status: 200, data: { generatedAt: '2026-12-29T01:00:00.000Z', todayDate: '2026-12-29', counts: { inboxUnread: 0, unreadClean: 0, snoozedCount: 0, openTodoCount: 0, waitingTodoCount: 0, followingTodoCount: 0, todayTodoCount: 0, pendingSends: 0, outstandingCommitments: 0 }, focusMessages: [], pendingConfirmations: [], outstandingCommitments: [], views: { today: { focusMessages: [], todos: [], urgentCommitments: [], pendingConfirmations: [] }, waiting: { todos: [], commitments: [] }, following: { todos: [] } }, latestRecalcReceipt: null, briefingSummary: { headline: '', emptyWindow: true } } };
      }
      if (path.startsWith('/send-jobs?')) return { ok: true, status: 200, data: { items: [] } };
      return { ok: true, status: 200, data: { items: [], totalCount: 0, nextCursor: null } };
    },
  };
  await act(async () => {
    r = TestRenderer.create(React.createElement(ui.App, { store: appStore }));
    await settle();
  });
  assert.ok(r.root.findAllByType('button').some((b) => buttonText(b).includes('草稿') && String(b.props['aria-label'] ?? '').includes('本地草稿')));
  await act(async () => {
    buttonByText(r, '收发箱').props.onClick();
    await settle();
  });
  assert.ok(r.root.findByProps({ 'data-testid': 'fmail-server-drafts-hint' }));
  await act(async () => {
    buttonByText(r, '写邮件').props.onClick();
    await settle();
  });
  assert.equal(appCalls.some((c) => c.path === '/drafts' && c.method === 'POST'), false, 'opening blank compose must not POST /drafts');
  await act(async () => r.unmount());

  // A13: Compose focuses recipient picker on mount and collapses on outside Escape keydown.
  let toFocused = 0;
  let closed = 0;
  await act(async () => {
    r = TestRenderer.create(React.createElement(ui.Compose, {
      draft: { ...draft, draftId: '', revision: 0, to: [], subject: '', text: '', draftDigest: '' },
      store: { apiFetch: async () => ({ ok: true, status: 200, data: { candidates: [] } }), announce: () => {} },
      onClose: () => { closed += 1; },
      onJobCreated: () => {},
    }), {
      createNodeMock: (el) => {
        if (el.type === 'input' && el.props.id === 'fmail-to') return { focus: () => { toFocused += 1; } };
        if (el.type === 'section' && el.props.className === 'fmail-compose-panel') return { contains: () => false };
        return null;
      },
    });
    await settle();
  });
  assert.equal(toFocused, 1);
  const escHandlers = [...(docListeners.get('keydown') ?? [])];
  assert.ok(escHandlers.length > 0);
  await act(async () => {
    escHandlers[0]({ key: 'Escape', isComposing: false, keyCode: 27, defaultPrevented: false, target: {}, preventDefault() {} });
    await settle();
  });
  assert.equal(closed, 1);
  await act(async () => r.unmount());

  // A14: RecipientPicker deduplicates suggestions case-insensitively and avoids duplicate email display.
  const pickerStore = {
    apiFetch: async () => ({
      ok: true,
      status: 200,
      data: {
        candidates: [
          { email: addr('dup'), name: addr('dup'), dept: '研发部', orgRelation: 'internal', badges: [], highlightRanges: { name: [], email: [] } },
          { email: addr('dup').toUpperCase(), name: 'Dup User', dept: '研发部', orgRelation: 'internal', badges: [], highlightRanges: { name: [], email: [] } },
        ],
      },
    }),
  };
  await act(async () => {
    r = TestRenderer.create(React.createElement(ui.RecipientPicker, {
      label: '收件人',
      inputId: 'fmail-to-dup',
      values: [],
      contextEmails: [],
      onChange: () => {},
      store: pickerStore,
    }));
  });
  await act(async () => {
    r.root.findByType('input').props.onFocus();
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 160));
    await settle();
  });
  const options = r.root.findAllByProps({ role: 'option' });
  assert.equal(options.length, 1);
  const optText = textOf(options[0]);
  assert.equal(optText.split(addr('dup')).length - 1, 1, 'email must appear only once in single-row suggestion');
  await act(async () => r.unmount());
});

test('EGM PR #1415 regression fixes: P1-3..P1-10 UI state, cleanup, keyboard, unread banner, archive paging, template preview, recipient picker', async () => {
  const textOf = (node) => {
    if (node == null || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(textOf).join('');
    return textOf(node.children ?? node.props?.children);
  };
  const mem = new Map();
  const storageStub = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k),
  };
  const docListeners = new Map();
  const docStub = {
    hidden: false,
    body: { tagName: 'BODY' },
    activeElement: null,
    addEventListener(t, fn) {
      if (!docListeners.has(t)) docListeners.set(t, new Set());
      docListeners.get(t).add(fn);
    },
    removeEventListener(t, fn) { docListeners.get(t)?.delete(fn); },
    querySelector() { return null; },
    createElement() { return { dataset: {}, textContent: '', remove() {} }; },
    head: { appendChild() {} },
  };
  const ui = loadUiClient(docStub, { sessionStorage: storageStub });

  // P1-3: discard_draft cancelled job must NOT render 重新编辑; failed_known unlock warning must NOT say 重复投递.
  let r;
  await act(async () => {
    r = TestRenderer.create(React.createElement(ui.SendJobStatus, {
      jobs: [{ id: 'sj_disc', state: 'cancelled', errorCode: 'MANUAL_DISCARD', cancelBefore: null, draftId: 'dr_d', revision: 1 }],
      store: { apiFetch: async () => ({ ok: true, status: 200, data: {} }), announce: () => {} },
      onJobUpdated: () => {},
      onDraftReopen: () => true,
    }));
  });
  assert.ok(textOf(r.toJSON()).includes('已关闭并舍弃草稿'));
  assert.equal(buttonByText(r, '重新编辑'), undefined);
  await act(async () => r.unmount());

  await act(async () => {
    r = TestRenderer.create(React.createElement(ui.SendJobStatus, {
      jobs: [{ id: 'sj_fk', state: 'failed_known', errorCode: 'TRANSPORT_UNAVAILABLE', cancelBefore: null, draftId: 'dr_f', revision: 1 }],
      store: { apiFetch: async () => ({ ok: true, status: 200, data: {} }), announce: () => {} },
      onJobUpdated: () => {},
    }));
  });
  await act(async () => { buttonByText(r, '解锁并重新编辑').props.onClick(); });
  const fkConfirm = textOf(r.root.findByProps({ 'data-testid': 'fmail-job-resolve-confirm' }));
  assert.ok(fkConfirm.includes('已确认未发出'));
  assert.equal(fkConfirm.includes('重复投递'), false);
  await act(async () => r.unmount());

  // P1-5 & P1-4 & P2 #4: lazy unsaved draft uses stable account-scoped backup key (never empty key),
  // supports recovery across reopen, clears orphan backup on save, and sends explicit includeSignature.
  const sentBodies = [];
  const unsavedKey = 'fmail_draft_backup:acc_lazy_1:unsaved';
  const lazyStore = {
    getSnapshot: () => ({ bootstrap: { account: { accountId: 'acc_lazy_1', email: addr('alice') }, auth: { email: addr('alice') }, settings: { signatureText: 'Alice Sig', undoDelayMs: 4500 } } }),
    apiFetch: async (path, init = {}) => {
      if (init.body) sentBodies.push({ path, body: JSON.parse(init.body) });
      return { ok: true, status: 201, data: { draftId: 'dr_new_1', revision: 1, draftDigest: 'sha256:n' } };
    },
    announce: () => {},
  };
  await act(async () => {
    r = TestRenderer.create(React.createElement(ui.Compose, {
      draft: { ...draft, draftId: '', revision: 0, to: [addr('bob')], subject: '无签名', text: '', draftDigest: '' },
      store: lazyStore,
      onClose: () => {},
      onJobCreated: () => {},
    }));
  });
  await act(async () => {
    r.root.findByProps({ 'data-testid': 'fmail-compose-rich-editor' }).props.onInput({ currentTarget: { innerHTML: '<p>正文无签名</p>' } });
  });
  assert.equal(mem.has('fmail_draft_backup:'), false, 'lazy draft must never write empty sessionStorage backup key');
  assert.equal(mem.has(unsavedKey), true, 'lazy draft must persist under stable account-scoped backup key');
  await act(async () => r.unmount());

  // Reopen blank new compose -> restore banner appears, restores text/subject, and save clears both backup keys.
  await act(async () => {
    r = TestRenderer.create(React.createElement(ui.Compose, {
      draft: { ...draft, draftId: '', revision: 0, to: [], subject: '', text: '', draftDigest: '' },
      store: lazyStore,
      onClose: () => {},
      onJobCreated: () => {},
    }));
  });
  assert.ok(r.root.findByProps({ 'data-testid': 'fmail-compose-restore-banner' }));
  await act(async () => { buttonByText(r, '恢复本地暂存').props.onClick(); });
  assert.equal(r.root.findByProps({ 'data-testid': 'fmail-compose-rich-editor' }).props['data-text'], '正文无签名');
  assert.equal(r.root.findByProps({ placeholder: '填写邮件主题' }).props.value, '无签名');
  await act(async () => {
    await r.root.findAllByType('button').find((b) => buttonText(b).includes('存草稿')).props.onClick();
    await settle();
  });
  assert.equal(mem.has(unsavedKey), false, 'saving must clear unsaved local backup key');
  assert.equal(mem.has('fmail_draft_backup:acc_lazy_1:dr_new_1'), false, 'saving must clear target draft backup key');
  const postDraft = sentBodies.find((c) => c.path === '/drafts');
  assert.ok(postDraft);
  assert.equal(postDraft.body.includeSignature, false);
  await act(async () => r.unmount());

  // P3 #5: template preview defaults to insertText when body non-empty, switches to replaceText, and panel Escape only closes preview.
  let tplEscapeClosed = 0;
  await act(async () => {
    r = TestRenderer.create(React.createElement(ui.Compose, {
      draft: { ...draft, draftId: 'dr_tpl_prev', revision: 1, to: [addr('bob')], subject: '周报', text: '已有正文' },
      store: {
        apiFetch: async (path) => {
          if (path === '/templates') {
            return { ok: true, status: 200, data: { builtin: [{ id: 'tpl-dual', name: '双模式模板', description: '', source: 'builtin' }], custom: [] } };
          }
          if (path === '/templates/apply') {
            return { ok: true, status: 200, data: { templateId: 'tpl-dual', subjectPrefix: '', text: '完整替换正文', replaceText: '完整替换正文', insertText: '插入片段内容' } };
          }
          return { ok: true, status: 200, data: { revision: 2, draftDigest: 'sha256:tp' } };
        },
        announce: () => {},
      },
      onClose: () => { tplEscapeClosed += 1; },
      onJobCreated: () => {},
    }));
  });
  const openTplGalleryBtn = buttonByText(r, '办公模板');
  await act(async () => { openTplGalleryBtn.props.onClick(); await settle(); });
  const gallery = () => r.root.findByProps({ 'data-testid': 'fmail-template-gallery' });
  assert.ok(textOf(gallery()).includes('完整替换正文'), 'template gallery shows preview text');
  assert.equal(buttonByText(r, '插入片段').props.disabled, false, 'insert button enabled when insertText is present');
  await act(async () => {
    r.root.find((n) => n.type === 'section' && n.props.className === 'fmail-compose-panel').props.onKeyDown({
      key: 'Escape',
      defaultPrevented: false,
      nativeEvent: { isComposing: false },
      preventDefault() {},
    });
    await new Promise((res) => setTimeout(res, 150));
    await settle();
  });
  assert.equal(r.root.findAllByProps({ 'data-testid': 'fmail-template-gallery' }).length, 0, 'Escape dismisses template gallery');
  assert.equal(tplEscapeClosed, 0, 'Escape in gallery must not collapse compose panel');
  await act(async () => r.unmount());

  // P1-6: panelActive=false disables document Escape listener.
  let collapsed = 0;
  await act(async () => {
    r = TestRenderer.create(React.createElement(ui.Compose, {
      draft: { ...draft, draftId: '', revision: 0, to: [], subject: '', text: '', draftDigest: '' },
      panelActive: false,
      store: { apiFetch: async () => ({ ok: true, status: 200, data: { candidates: [] } }), announce: () => {} },
      onClose: () => { collapsed += 1; },
      onJobCreated: () => {},
    }));
  });
  assert.equal((docListeners.get('keydown')?.size ?? 0), 0, 'inactive Compose must not attach global Escape listener');
  await act(async () => r.unmount());
  assert.equal(collapsed, 0);

  // P1-9: A8 single preview request, no insertText fallback when missing, and manual edit clears templateUndo.
  await act(async () => {
    r = TestRenderer.create(React.createElement(ui.Compose, {
      draft: { ...draft, draftId: 'dr_tpl', revision: 1, to: [addr('bob')], subject: '周报', text: '原正文' },
      store: {
        apiFetch: async (path, init = {}) => {
          if (path === '/templates') {
            return { ok: true, status: 200, data: { builtin: [{ id: 'office-standard', name: '日常正式办公', description: '', source: 'builtin' }], custom: [] } };
          }
          if (path === '/templates/apply') {
            const b = JSON.parse(init.body);
            assert.equal(b.mode, 'preview');
            return { ok: true, status: 200, data: { templateId: 'office-standard', subjectPrefix: '', text: '替换全文', replaceText: '替换全文', insertText: '' } };
          }
          return { ok: true, status: 200, data: { revision: 2, draftDigest: 'sha256:t' } };
        },
        announce: () => {},
      },
      onClose: () => {},
      onJobCreated: () => {},
    }));
  });
  await act(async () => { buttonByText(r, '办公模板').props.onClick(); await settle(); });
  const insertBtn = buttonByText(r, '插入片段');
  assert.equal(insertBtn.props.disabled, true, 'must not fall back insertText to replaceText when insertText missing');
  await act(async () => { buttonByText(r, '替换正文').props.onClick(); await settle(); });
  assert.ok(r.root.findByProps({ 'data-testid': 'fmail-template-undo-bar' }));
  await act(async () => {
    r.root.findByProps({ 'data-testid': 'fmail-compose-rich-editor' }).props.onInput({ currentTarget: { innerHTML: '<p>手工续写</p>' } });
  });
  assert.equal(r.root.findAllByProps({ 'data-testid': 'fmail-template-undo-bar' }).length, 0, 'manual edit clears stale templateUndo');
  await act(async () => r.unmount());

  // P1-7: MailList renders unreadReconcileBanner even when items.length === 0.
  await act(async () => {
    r = TestRenderer.create(React.createElement(ui.MailList, {
      items: [],
      selectedId: null,
      onSelect: () => {},
      loading: false,
      hasActiveFilter: true,
      unreadReconcileBanner: { loaded: 0, total: 5, canLoadMore: true, onLoadMore: () => {}, onSync: () => {} },
    }));
  });
  assert.ok(r.root.findByProps({ 'data-testid': 'fmail-unread-reconcile-banner' }));
  await act(async () => r.unmount());

  // P1-10: RecipientPicker filters already-selected addresses case-insensitively and Escape does not swallow when menu hidden.
  let escPrevented = false;
  await act(async () => {
    r = TestRenderer.create(React.createElement(ui.RecipientPicker, {
      label: '收件人',
      inputId: 'fmail-to-ci',
      values: [addr('dup')],
      contextEmails: [],
      onChange: () => {},
      store: {
        apiFetch: async () => ({
          ok: true,
          status: 200,
          data: {
            candidates: [
              { email: addr('dup').toUpperCase(), name: 'Dup Upper', dept: '研发部', orgRelation: 'internal', badges: [], highlightRanges: { name: [], email: [] } },
              { email: addr('other'), name: 'Other', dept: '研发部', orgRelation: 'internal', badges: [], highlightRanges: { name: [], email: [] } },
            ],
          },
        }),
      },
    }));
  });
  await act(async () => { r.root.findByType('input').props.onFocus(); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 160)); await settle(); });
  const ciOpts = r.root.findAllByProps({ role: 'option' });
  assert.equal(ciOpts.length, 1);
  assert.ok(textOf(ciOpts[0]).includes(addr('other')));
  await act(async () => r.unmount());

  await act(async () => {
    r = TestRenderer.create(React.createElement(ui.RecipientPicker, {
      label: '收件人',
      inputId: 'fmail-to-empty',
      values: [],
      contextEmails: [],
      onChange: () => {},
      store: { apiFetch: async () => ({ ok: true, status: 200, data: { candidates: [] } }) },
    }));
  });
  await act(async () => { r.root.findByType('input').props.onFocus(); });
  await act(async () => {
    r.root.findByType('input').props.onKeyDown({
      key: 'Escape',
      nativeEvent: { isComposing: false },
      preventDefault() { escPrevented = true; },
      stopPropagation() {},
    });
  });
  assert.equal(escPrevented, false, 'Escape must bubble when suggestion menu is not visible');
  await act(async () => r.unmount());
});

test('PR #1415 review-fix UI regressions: relative fixed RecipientPicker menu, discard_draft dismissal, and list undo bar', async () => {
  const textOf = (node) => {
    if (node == null || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(textOf).join('');
    return textOf(node.children ?? node.props?.children);
  };
  const docStub = {
    hidden: false,
    body: {},
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
    querySelector() { return null; },
    createElement() { return { dataset: {}, textContent: '', remove() {} }; },
    head: { appendChild() {} },
  };
  const ui = loadUiClient(docStub);
  let r = null;
  // Review Fix 1: RecipientPicker anchors fixed menu relative to offset .fmail-root containing block (and empty hint shares menuStyle).
  const mockRootEl = {
    getBoundingClientRect: () => ({ left: 240, top: 48, width: 1040, height: 752, right: 1280, bottom: 800 }),
  };
  let suggestCandidates = [
    { email: addr('colleague'), name: '张同事', dept: '平台组', orgRelation: 'internal', badges: [], highlightRanges: { name: [], email: [] } },
  ];
  const offsetPickerStore = {
    apiFetch: async () => ({
      ok: true,
      status: 200,
      data: { candidates: suggestCandidates },
    }),
  };
  await act(async () => {
    r = TestRenderer.create(React.createElement(ui.RecipientPicker, {
      label: '收件人',
      inputId: 'fmail-to-offset',
      values: [],
      contextEmails: [],
      onChange: () => {},
      store: offsetPickerStore,
    }), {
      createNodeMock: (el) => {
        if (el.type === 'div' && el.props.className === 'fmail-picker') {
          return {
            getBoundingClientRect: () => ({ left: 740, top: 260, width: 480, height: 34, right: 1220, bottom: 294 }),
            closest: (sel) => (sel === '.fmail-root' ? mockRootEl : null),
          };
        }
        return null;
      },
    });
  });
  await act(async () => {
    r.root.findByType('input').props.onFocus();
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 160));
    await settle();
  });
  const listboxMenu = r.root.findByProps({ role: 'listbox' });
  assert.equal(listboxMenu.props.style?.position, 'fixed');
  assert.equal(listboxMenu.props.style?.left, '500px', 'left must subtract .fmail-root offset (740 - 240)');
  assert.equal(listboxMenu.props.style?.top, '250px', 'top must subtract .fmail-root offset (294 - 48 + 4)');
  assert.equal(listboxMenu.props.style?.width, '480px');
  assert.equal(listboxMenu.props.style?.marginTop, 0);

  suggestCandidates = [];
  await act(async () => {
    r.root.findByType('input').props.onChange({ target: { value: 'nobody-match' } });
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 180));
    await settle();
  });
  const emptyMenu = r.root.find((n) => n.type === 'div' && String(n.props.className ?? '').includes('fmail-suggest-empty'));
  assert.equal(emptyMenu.props.style?.left, '500px', 'empty hint menu must also receive relative fixed menuStyle');
  assert.equal(emptyMenu.props.style?.top, '250px');
  await act(async () => r.unmount());

  // Review Fix 2: SendJobStatus auto-dismisses discard_draft jobs and suppresses 重新编辑 on MANUAL_DISCARD.
  let trackedJobs = [
    { id: 'job_disc_1', state: 'sent_unknown', cancelBefore: null, draftId: 'drf_disc_1', revision: 1, errorCode: 'SENT_UNKNOWN', subject: '待处置邮件' },
  ];
  const discardJobStore = {
    apiFetch: async (path, init = {}) => {
      if (path === '/send-jobs/job_disc_1/resolve' && init.method === 'POST') {
        return {
          ok: true,
          status: 200,
          data: {
            id: 'job_disc_1',
            state: 'cancelled',
            errorCode: 'MANUAL_DISCARD',
            draftId: 'drf_disc_1',
            revision: 1,
            draftUnlocked: true,
            draftDiscarded: true,
          },
        };
      }
      return { ok: true, status: 200, data: {} };
    },
    announce: () => {},
  };
  await act(async () => {
    r = TestRenderer.create(React.createElement(ui.SendJobStatus, {
      jobs: trackedJobs,
      store: discardJobStore,
      onJobUpdated: (next) => { trackedJobs = [next]; },
      onDraftReopen: async () => true,
    }));
  });
  await act(async () => { buttonByText(r, '关闭并舍弃草稿').props.onClick(); });
  await act(async () => {
    await buttonByText(r, '确认关闭并舍弃').props.onClick();
    await settle();
  });
  await act(async () => {
    r.update(React.createElement(ui.SendJobStatus, {
      jobs: trackedJobs,
      store: discardJobStore,
      onJobUpdated: (next) => { trackedJobs = [next]; },
      onDraftReopen: async () => true,
    }));
  });
  assert.equal(
    r.root.findAll((n) => n.type === 'div' && n.props.className === 'fmail-job-bar').length,
    0,
    'discard_draft resolution must immediately dismiss the job bar',
  );
  await act(async () => r.unmount());

  // Even on fresh mount with historical cancelled jobs, MANUAL_DISCARD must not show 重新编辑 while undo-cancelled still does.
  await act(async () => {
    r = TestRenderer.create(React.createElement(ui.SendJobStatus, {
      jobs: [
        { id: 'job_manual_disc', state: 'cancelled', cancelBefore: null, draftId: 'd1', revision: 1, errorCode: 'MANUAL_DISCARD', subject: '已删草稿' },
        { id: 'job_undo_cancel', state: 'cancelled', cancelBefore: null, draftId: 'd2', revision: 1, errorCode: null, subject: '撤销草稿' },
      ],
      store: discardJobStore,
      onJobUpdated: () => {},
      onDraftReopen: async () => true,
    }));
  });
  const bars = r.root.findAll((n) => n.type === 'div' && n.props.className === 'fmail-job-bar');
  assert.equal(bars.length, 2);
  assert.equal(textOf(bars[0]).includes('重新编辑'), false, 'MANUAL_DISCARD job must never offer 重新编辑');
  assert.equal(textOf(bars[1]).includes('重新编辑'), true, 'normal cancelled job still offers 重新编辑');
  await act(async () => r.unmount());

  // Review Fix 2b & Fix 5: App distinguishes cancelled draft from locked draft, and list triage undo bar renders accurate text/actions.
  const announcements = [];
  let pendingNav = { draftId: 'drf_dead' };
  const listMessages = [
    {
      id: 'm_u1',
      folderId: 'inbox',
      spamState: 'clean',
      direction: 'inbound',
      isRead: true,
      from: { name: 'Sender1', email: addr('s1') },
      toSummary: addr('alice'),
      hasAttachment: false,
      subject: '第一封待办邮件',
      snippet: 's1',
      receivedAt: '2026-12-29T01:00:00.000Z',
      hasHtml: false,
      priority: 'P1',
      prioritySource: 'auto',
      triageState: 'inbox',
      threadId: 'th_u1',
      threadCount: 1,
      replied: false,
    },
    {
      id: 'm_u2',
      folderId: 'inbox',
      spamState: 'clean',
      direction: 'inbound',
      isRead: true,
      from: { name: 'Sender2', email: addr('s2') },
      toSummary: addr('alice'),
      hasAttachment: false,
      subject: '第二封归档邮件',
      snippet: 's2',
      receivedAt: '2026-12-29T00:30:00.000Z',
      hasHtml: false,
      priority: 'P2',
      prioritySource: 'auto',
      triageState: 'inbox',
      threadId: 'th_u2',
      threadCount: 1,
      replied: false,
    },
  ];
  const reviewAppStore = {
    getSnapshot: () => ({
      initialized: true,
      iamDenied: false,
      offline: false,
      statusMessage: '',
      pendingNavigation: pendingNav,
      bootstrap: {
        bound: true,
        account: { accountId: 'acc_1', email: addr('alice') },
        auth: { state: 'connected', reason: null, lastVerifiedAt: null, message: '' },
        policy: { state: 'absent', ruleSetVersion: null, maxPayloadBytes: 0 },
        capabilities: { supportsFolderRole: true, supportsSentLookup: true, supportsOab: true, supportsReadState: true, supportsAttachmentDownload: true, supportsRecall: false },
        settings: { syncIntervalSec: 60, undoDelayMs: 4500 },
        sync: { inFlight: false },
        unreadCount: 0,
        activeDraftCount: 0,
      },
    }),
    subscribe: () => () => {},
    refreshBootstrap: async () => null,
    announce: (msg) => { announcements.push(msg); },
    setUnreadCount: () => {},
    setActiveDraftCount: () => {},
    consumeNavigation: () => {
      const n = pendingNav;
      pendingNav = null;
      return n;
    },
    apiFetch: async (path, init = {}) => {
      if (path === '/drafts/drf_dead') {
        return {
          ok: true,
          status: 200,
          data: { draftId: 'drf_dead', kind: 'new', revision: 2, state: 'cancelled', lockedByJobId: null, to: [], cc: [], bcc: [], subject: 'Dead', text: '', draftDigest: 'sha256:0' },
        };
      }
      if (path === '/folders') {
        return { ok: true, status: 200, data: { folders: [{ id: 'inbox', name: '收件箱', role: 'inbox', unreadCount: 0, totalCount: 2 }] } };
      }
      if (path.startsWith('/messages?')) {
        return { ok: true, status: 200, data: { items: listMessages, totalCount: 2, nextCursor: null } };
      }
      if (path === '/messages/m_u1' || path === '/messages/m_u2') {
        const found = listMessages.find((m) => `/messages/${m.id}` === path);
        return {
          ok: true,
          status: 200,
          data: {
            ...found,
            headersWhitelist: {},
            to: [{ name: 'Alice', email: addr('alice') }],
            cc: [],
            bodyView: { kind: 'text', text: '正文' },
            attachments: [],
            snoozeUntil: null,
            undoExpiresAt: null,
            recall: null,
          },
        };
      }
      if (path.endsWith('/triage') && init.method === 'PATCH') {
        const parsed = JSON.parse(init.body);
        return { ok: true, status: 200, data: { triageState: parsed.state } };
      }
      if (path === '/today') {
        return { ok: true, status: 200, data: { generatedAt: '2026-12-29T01:00:00.000Z', todayDate: '2026-12-29', counts: { inboxUnread: 0, unreadClean: 0, snoozedCount: 0, openTodoCount: 0, waitingTodoCount: 0, followingTodoCount: 0, todayTodoCount: 0, pendingSends: 0, outstandingCommitments: 0 }, focusMessages: [], pendingConfirmations: [], outstandingCommitments: [], views: { today: { focusMessages: [], todos: [], urgentCommitments: [], pendingConfirmations: [] }, waiting: { todos: [], commitments: [] }, following: { todos: [] } }, latestRecalcReceipt: null, briefingSummary: { headline: '', emptyWindow: true } } };
      }
      if (path.startsWith('/send-jobs?')) return { ok: true, status: 200, data: { items: [] } };
      return { ok: true, status: 200, data: { items: [], entities: [], truncated: false, senderDomain: null, peers: { dop: false, gitee: false } } };
    },
  };

  await act(async () => {
    r = TestRenderer.create(React.createElement(ui.App, { store: reviewAppStore }));
    await settle();
  });
  assert.ok(announcements.includes('该草稿已取消或已舍弃，无法继续编辑'), 'cancelled draft must report deleted/invalid instead of sending');
  assert.equal(r.root.findAll((n) => n.type === 'section' && n.props.className === 'fmail-compose-panel').length, 0);

  // Switch to mail list, open m_u1, mark done, then switch to m_u2 -> list undo bar must NOT claim 已移出当前列表 or 查看已归档.
  await act(async () => {
    buttonByText(r, '收发箱').props.onClick();
    await settle();
  });
  await act(async () => {
    r.root.findByProps({ 'data-mail-row-id': 'm_u1' }).props.onClick();
    await settle();
  });
  await act(async () => {
    buttonByText(r, '更多').props.onClick();
    await settle();
  });
  await act(async () => {
    buttonByText(r, '已完成').props.onClick();
    await settle();
  });
  await act(async () => {
    r.root.findByProps({ 'data-mail-row-id': 'm_u2' }).props.onClick();
    await settle();
  });
  const doneUndoBar = r.root.findByProps({ 'data-testid': 'fmail-list-triage-undo-bar' });
  const doneUndoText = textOf(doneUndoBar);
  assert.equal(doneUndoText.includes('已标为已完成'), true);
  assert.equal(doneUndoText.includes('已移出当前列表'), false, 'done item still in list must not claim removed');
  assert.equal(doneUndoText.includes('查看已归档'), false, 'done item must not show 查看已归档 button');

  // Snooze m_u2, then switch back to m_u1 -> list undo bar must NOT claim 已移出当前列表 or 查看已归档.
  await act(async () => {
    buttonByText(r, '更多').props.onClick();
    await settle();
  });
  await act(async () => {
    buttonByText(r, '延后').props.onClick();
    await settle();
  });
  await act(async () => {
    const snoozeMenu = r.root.findByProps({ role: 'group', 'aria-label': '选择延后时间' });
    snoozeMenu.findAllByProps({ role: 'menuitem' })[0].props.onClick();
    await settle();
  });
  await act(async () => {
    r.root.findByProps({ 'data-mail-row-id': 'm_u1' }).props.onClick();
    await settle();
  });
  const snoozeUndoBar = r.root.findByProps({ 'data-testid': 'fmail-list-triage-undo-bar' });
  const snoozeUndoText = textOf(snoozeUndoBar);
  assert.equal(snoozeUndoText.includes('已延后'), true);
  assert.equal(snoozeUndoText.includes('已移出当前列表'), false, 'snoozed item still in list must not claim removed');
  assert.equal(snoozeUndoText.includes('查看已归档'), false, 'snoozed item must not show 查看已归档 button');

  // Archive m_u2, then switch back to m_u1 -> list undo bar MUST show（已移出当前列表）and 查看已归档.
  await act(async () => {
    r.root.findByProps({ 'data-mail-row-id': 'm_u2' }).props.onClick();
    await settle();
  });
  await act(async () => {
    buttonByText(r, '更多').props.onClick();
    await settle();
  });
  await act(async () => {
    buttonByText(r, '归档').props.onClick();
    await settle();
  });
  await act(async () => {
    r.root.findByProps({ 'data-mail-row-id': 'm_u1' }).props.onClick();
    await settle();
  });
  const archUndoBar = r.root.findByProps({ 'data-testid': 'fmail-list-triage-undo-bar' });
  const archUndoText = textOf(archUndoBar);
  assert.equal(archUndoText.includes('已归档（已移出当前列表）'), true);
  assert.equal(archUndoText.includes('查看已归档'), true);
  await act(async () => r.unmount());
});

test('App requests 4-state activeOnly send jobs, preserves live session banners across sync, and SendJobStatus stays SQLite-driven without localStorage', async () => {
  const storageMap = new Map();
  const localStorageStub = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => { storageMap.set(k, String(v)); },
    removeItem: (k) => { storageMap.delete(k); },
  };
  const docStub = {
    hidden: false,
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
    querySelector() { return null; },
    createElement() { return { dataset: {}, textContent: '', remove() {} }; },
    head: { appendChild() {} },
  };
  const ui = loadUiClient(docStub, { localStorage: localStorageStub });
  const calls = [];
  const accountSnap = {
    initialized: true,
    iamDenied: false,
    offline: false,
    statusMessage: '',
    bootstrap: {
      bound: true,
      account: { accountId: 'acc_banner_1', email: addr('alice') },
      auth: { state: 'connected', reason: null, lastVerifiedAt: null, message: '' },
      policy: { state: 'absent', ruleSetVersion: null, maxPayloadBytes: 0 },
      capabilities: { supportsFolderRole: true, supportsSentLookup: false, supportsOab: true, supportsReadState: true, supportsAttachmentDownload: true, supportsRecall: false },
      settings: { syncIntervalSec: 60, undoDelayMs: 4500 },
      sync: { inFlight: false },
      unreadCount: 0,
      activeDraftCount: 0,
    },
  };
  let serverActiveJobs = [
    { id: 'hist_sent_1', state: 'sent', cancelBefore: null, draftId: 'd_hist', revision: 1, errorCode: null, subject: '历史已发送' },
    { id: 'hist_failed_1', state: 'failed_known', cancelBefore: null, draftId: 'd_fk_hist', revision: 1, errorCode: 'TRANSPORT_UNAVAILABLE', subject: '历史失败' },
    { id: 'hist_cancel_1', state: 'cancelled', cancelBefore: null, draftId: 'd_canc', revision: 1, errorCode: null, subject: '历史已取消' },
  ];
  let liveDetailState = 'sent';
  let synced = false;
  const appStore = {
    getSnapshot: () => accountSnap,
    subscribe: () => () => {},
    refreshBootstrap: async () => {},
    announce: () => {},
    setUnreadCount: () => {},
    setActiveDraftCount: () => {},
    consumeNavigation: () => null,
    apiFetch: async (path, init = {}) => {
      calls.push(path);
      if (path === '/folders') {
        return { ok: true, status: 200, data: { folders: [{ id: '1', name: '收件箱', role: 'inbox', totalCount: 0 }] } };
      }
      if (path === '/sync' && init.method === 'POST') {
        synced = true;
        return { ok: true, status: 200, data: {} };
      }
      if (path === '/today') {
        return {
          ok: true,
          status: 200,
          data: {
            generatedAt: '2026-12-29T01:00:00.000Z',
            todayDate: '2026-12-29',
            counts: { inboxUnread: 0, unreadClean: 0, snoozedCount: 0, openTodoCount: 0, waitingTodoCount: 0, followingTodoCount: 0, todayTodoCount: 0, pendingSends: 0, outstandingCommitments: 0 },
            focusMessages: [],
            pendingConfirmations: [],
            outstandingCommitments: [],
            views: { today: { focusMessages: [], todos: [], urgentCommitments: [], pendingConfirmations: [] }, waiting: { todos: [], commitments: [] }, following: { todos: [] } },
            latestRecalcReceipt: null,
            briefingSummary: { headline: '', emptyWindow: true },
          },
        };
      }
      if (path.startsWith('/send-jobs?')) {
        return { ok: true, status: 200, data: { items: serverActiveJobs } };
      }
      if (path === '/send-jobs/sj_vanish_1') {
        return {
          ok: true,
          status: 200,
          data: { id: 'sj_vanish_1', state: liveDetailState, cancelBefore: null, draftId: 'd_v', revision: 2, errorCode: null, subject: '刚落定的邮件' },
        };
      }
      return { ok: true, status: 200, data: { items: [], totalCount: 0, nextCursor: null } };
    },
  };
  let r = null;
  try {
    await act(async () => {
      r = TestRenderer.create(React.createElement(ui.App, { store: appStore }));
      await settle();
    });
    assert.ok(calls.includes('/send-jobs?activeOnly=1&limit=5'), 'App must request activeOnly send jobs on login');
    assert.equal(r.root.findAll((n) => n.type === 'div' && n.props.className === 'fmail-job-bar').length, 0);
    await act(async () => r.unmount());
    r = null;

    // Vanished pending_undo during sync/refresh backfills detail via GET /send-jobs/:id and keeps sent banner alive.
    serverActiveJobs = [
      { id: 'sj_vanish_1', state: 'pending_undo', cancelBefore: new Date(Date.now() + 5000).toISOString(), draftId: 'd_v', revision: 1, errorCode: null, subject: '刚落定的邮件' },
    ];
    calls.length = 0;
    await act(async () => {
      r = TestRenderer.create(React.createElement(ui.App, { store: appStore }));
      await settle();
    });
    assert.equal(r.root.findAll((n) => n.type === 'div' && n.props.className === 'fmail-job-bar').length, 1);
    // Server transitions sj_vanish_1 to sent before next refresh.
    serverActiveJobs = [];
    liveDetailState = 'sent';
    const syncBtn = r.root.findAll((n) => n.type === 'button' && n.props['aria-label'] === '刷新同步')[0];
    assert.ok(syncBtn, 'expected 刷新同步 button');
    await act(async () => {
      await syncBtn.props.onClick();
      await settle();
    });
    assert.equal(synced, true);
    assert.ok(calls.includes('/send-jobs/sj_vanish_1'));
    assert.equal(buttonText(r.root.findByProps({ className: 'fmail-job-bar' })).includes('已交邮件服务器'), true);
    await act(async () => r.unmount());
    r = null;

    // mark_sent auto-dismisses even if onJobResolved/onDraftReopen rejects, without touching localStorage.
    let jobs = [{ id: 'sj_mark_1', state: 'sent_unknown', cancelBefore: null, draftId: 'd_mark', revision: 1, errorCode: 'SENT_UNKNOWN', subject: '待标记邮件' }];
    const announcements = [];
    const jobStore = {
      getSnapshot: () => accountSnap,
      announce: (m) => announcements.push(m),
      apiFetch: async (path, init = {}) => {
        if (path === '/send-jobs/sj_mark_1/resolve' && init.method === 'POST') {
          return { ok: true, status: 200, data: { id: 'sj_mark_1', state: 'sent', draftId: 'd_mark', revision: 1, errorCode: null } };
        }
        return { ok: true, status: 200, data: {} };
      },
    };
    await act(async () => {
      r = TestRenderer.create(React.createElement(ui.SendJobStatus, {
        jobs,
        store: jobStore,
        supportsSentLookup: false,
        onJobUpdated: (next) => { jobs = [next]; },
        onJobResolved: async () => { throw new Error('refresh boom'); },
      }));
    });
    await act(async () => { buttonByText(r, '标记已发送').props.onClick(); });
    await act(async () => {
      await buttonByText(r, '确认标记已发送').props.onClick();
      await settle();
    });
    await act(async () => {
      r.update(React.createElement(ui.SendJobStatus, {
        jobs,
        store: jobStore,
        supportsSentLookup: false,
        onJobUpdated: (next) => { jobs = [next]; },
      }));
    });
    assert.equal(r.root.findAll((n) => n.type === 'div' && n.props.className === 'fmail-job-bar').length, 0);
    assert.equal(announcements.includes('已人工标记为已发送'), true);
    assert.equal(storageMap.size, 0, 'SendJobStatus must not persist dismissed IDs to localStorage');
    await act(async () => r.unmount());
    r = null;

    // Priority ordering keeps non-dismissible sent_unknown visible ahead of dismissible terminal bars when >3 jobs exist.
    const mixedJobs = [
      { id: 't1', state: 'sent', cancelBefore: null, draftId: 'd1', revision: 1, errorCode: null, subject: '已发1' },
      { id: 't2', state: 'sent', cancelBefore: null, draftId: 'd2', revision: 1, errorCode: null, subject: '已发2' },
      { id: 't3', state: 'failed_known', cancelBefore: null, draftId: 'd3', revision: 1, errorCode: 'TRANSPORT_UNAVAILABLE', subject: '失败3' },
      { id: 'u1', state: 'sent_unknown', cancelBefore: null, draftId: 'd4', revision: 1, errorCode: 'SENT_UNKNOWN', subject: '待确认4' },
    ];
    await act(async () => {
      r = TestRenderer.create(React.createElement(ui.SendJobStatus, {
        jobs: mixedJobs,
        store: jobStore,
        supportsSentLookup: false,
        onJobUpdated: () => {},
      }));
    });
    const bars = r.root.findAll((n) => n.type === 'div' && n.props.className === 'fmail-job-bar');
    assert.equal(bars.length, 3);
    assert.equal(buttonText(bars[0]).includes('待确认4'), true);
    await act(async () => r.unmount());
    r = null;

    // Current-session pending_undo -> sent transition still renders 已交邮件服务器.
    const liveUndoJob = { id: 'sj_live_1', state: 'pending_undo', cancelBefore: new Date(Date.now() + 5000).toISOString(), draftId: 'd_live', revision: 1, errorCode: null, subject: '刚发出的邮件' };
    await act(async () => {
      r = TestRenderer.create(React.createElement(ui.SendJobStatus, {
        jobs: [liveUndoJob],
        store: jobStore,
        onJobUpdated: () => {},
      }));
    });
    await act(async () => {
      r.update(React.createElement(ui.SendJobStatus, {
        jobs: [{ ...liveUndoJob, state: 'sent', cancelBefore: null }],
        store: jobStore,
        onJobUpdated: () => {},
      }));
    });
    assert.equal(buttonText(r.root.findByProps({ className: 'fmail-job-bar' })).includes('已交邮件服务器'), true);
  } finally {
    if (r) {
      await act(async () => r.unmount());
      r = null;
    }
  }
});

test('issue #1407 UI regression: Reader ZIP button and AttachmentLightbox DOCX/XLSX/PPTX/CSV/Markdown renderers + degradation', async () => {
  const textOf = (node) => {
    if (node == null || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(textOf).join('');
    return textOf(node.children ?? node.props?.children);
  };
  const archiveCalls = [];
  const createdUrls = [];
  const revokedUrls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    if (u.endsWith('/attachments/archive')) {
      archiveCalls.push({ url: u, method: init.method, body: init.body ? JSON.parse(init.body) : null });
      return new Response(new Uint8Array([0x50, 0x4b, 0x05, 0x06]), {
        status: 200,
        headers: { 'content-type': 'application/zip' },
      });
    }
    return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } });
  };
  const docStub = {
    hidden: false,
    body: {
      appendChild() {},
    },
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
    querySelector() { return null; },
    createElement() {
      return {
        dataset: {},
        style: {},
        textContent: '',
        click() {},
        remove() {},
      };
    },
    head: { appendChild() {} },
  };
  const ui = loadUiClient(docStub, {
    fetch: fetchImpl,
    URL: {
      createObjectURL: () => {
        const id = `blob:zip-${createdUrls.length + 1}`;
        createdUrls.push(id);
        return id;
      },
      revokeObjectURL: (u) => revokedUrls.push(u),
    },
  });

  const multiAtts = [
    { id: 'a1', fileName: '方案.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', byteSize: 4096, kind: 'attachment', isInline: false },
    { id: 'a2', fileName: '台账.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', byteSize: 4096, kind: 'attachment', isInline: false },
    { id: 'a3', fileName: 'logo.png', mimeType: 'image/png', byteSize: 1024, kind: 'inline', isInline: true },
  ];
  const baseMsg = {
    id: 'm_1407',
    folderId: 'inbox',
    spamState: 'clean',
    isRead: true,
    from: { name: 'Alice', email: addr('alice') },
    to: [addr('owner')],
    cc: [],
    subject: '评审材料',
    receivedAt: '2026-12-30T00:00:00.000Z',
    hasAttachment: true,
    attachments: multiAtts,
    bodyView: { kind: 'text', text: '请查阅附件' },
  };

  let r;
  try {
    // 1. Reader shows ZIP button for >=2 non-inline attachments on clean message (count excludes inline).
    await act(async () => {
      r = TestRenderer.create(React.createElement(ui.Reader, {
        message: baseMsg,
        supportsAttachmentDownload: true,
        supportsReadState: false,
        onBack() {},
        onReply() {},
      }));
    });
    const zipBtn = r.root.findByProps({ 'data-testid': 'fmail-attachments-zip-btn' });
    assert.ok(textOf(zipBtn).includes('打包下载（2）'));
    await act(async () => {
      await zipBtn.props.onClick();
      await settle();
    });
    assert.equal(archiveCalls.length, 1);
    assert.equal(archiveCalls[0].method, 'POST');
    assert.deepEqual(archiveCalls[0].body, { attachmentIds: ['a1', 'a2'] });
    assert.deepEqual(createdUrls, ['blob:zip-1']);
    await act(async () => r.unmount());
    r = null;

    // 2. Spam message hides ZIP button and single non-inline attachment hides ZIP button.
    for (const msgOverride of [{ spamState: 'spam' }, { attachments: [multiAtts[0], multiAtts[2]] }]) {
      await act(async () => {
        r = TestRenderer.create(React.createElement(ui.Reader, {
          message: { ...baseMsg, ...msgOverride },
          supportsAttachmentDownload: true,
          supportsReadState: false,
          onBack() {},
          onReply() {},
        }));
      });
      assert.equal(r.root.findAllByProps({ 'data-testid': 'fmail-attachments-zip-btn' }).length, 0);
      await act(async () => r.unmount());
      r = null;
    }

    // 3. Lightbox renders DOCX, XLSX tab switching, PPTX with speaker notes, CSV, Markdown sandboxed iframe, and degradation.
    const makePreviewStore = (response) => ({
      apiFetch: async (path) => {
        if (path.endsWith('/preview')) return response;
        return { ok: true, status: 200, data: { attachments: [] } };
      },
      announce() {},
    });

    // DOCX
    await act(async () => {
      r = TestRenderer.create(React.createElement(ui.AttachmentLightbox, {
        store: makePreviewStore({
          ok: true,
          status: 200,
          data: {
            preview: {
              kind: 'docx',
              truncated: true,
              stats: { paragraphCount: 2, tableCount: 1, charCount: 20 },
              blocks: [
                { type: 'heading', level: 1, runs: [{ text: '项目总结' }] },
                { type: 'list_item', listKind: 'bullet', runs: [{ text: '重点事项', bold: true }] },
                { type: 'table', rows: [[{ text: '列A', colSpan: 2 }]] },
              ],
            },
          },
        }),
        messageId: 'm_1407',
        attachment: multiAtts[0],
        onClose() {},
      }));
      await settle();
    });
    const docxNode = r.root.findByProps({ 'data-testid': 'fmail-preview-docx' });
    assert.ok(textOf(docxNode).includes('项目总结'));
    assert.ok(textOf(docxNode).includes('重点事项'));
    await act(async () => r.unmount());
    r = null;

    // XLSX multi-sheet tab switch
    await act(async () => {
      r = TestRenderer.create(React.createElement(ui.AttachmentLightbox, {
        store: makePreviewStore({
          ok: true,
          status: 200,
          data: {
            preview: {
              kind: 'xlsx',
              totalSheets: 2,
              truncatedSheets: false,
              sheets: [
                { name: '概览', rows: [['指标', '值'], ['总数', '42']], totalRows: 2, totalCols: 2, truncatedRows: false, truncatedCols: false },
                { name: '明细', rows: [['部门', '金额'], ['平台', '100']], totalRows: 2, totalCols: 2, truncatedRows: false, truncatedCols: false },
              ],
            },
          },
        }),
        messageId: 'm_1407',
        attachment: multiAtts[1],
        onClose() {},
      }));
      await settle();
    });
    const xlsxRoot = r.root.findByProps({ 'data-testid': 'fmail-preview-xlsx' });
    assert.ok(textOf(xlsxRoot).includes('42'));
    const tabs = xlsxRoot.findAllByProps({ role: 'tab' });
    assert.equal(tabs.length, 2);
    await act(async () => { tabs[1].props.onClick(); });
    assert.ok(textOf(r.root.findByProps({ 'data-testid': 'fmail-preview-xlsx' })).includes('平台'));
    await act(async () => r.unmount());
    r = null;

    // PPTX with speaker notes
    await act(async () => {
      r = TestRenderer.create(React.createElement(ui.AttachmentLightbox, {
        store: makePreviewStore({
          ok: true,
          status: 200,
          data: {
            preview: {
              kind: 'pptx',
              totalSlides: 1,
              truncatedSlides: false,
              slides: [{ index: 1, title: '年度回顾', paragraphs: [{ text: '成果一', level: 0 }], tables: [], notes: '补充说明' }],
            },
          },
        }),
        messageId: 'm_1407',
        attachment: { id: 'p1', fileName: '汇报.pptx', mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', byteSize: 4096, kind: 'attachment', isInline: false },
        onClose() {},
      }));
      await settle();
    });
    const pptxText = textOf(r.root.findByProps({ 'data-testid': 'fmail-preview-pptx' }));
    assert.ok(pptxText.includes('年度回顾') && pptxText.includes('演讲者备注') && pptxText.includes('补充说明'));
    await act(async () => r.unmount());
    r = null;

    // CSV table
    await act(async () => {
      r = TestRenderer.create(React.createElement(ui.AttachmentLightbox, {
        store: makePreviewStore({
          ok: true,
          status: 200,
          data: {
            preview: { kind: 'csv', delimiter: ',', headers: ['姓名', '状态'], rows: [['张三', '完成']], totalRows: 1, totalCols: 2, truncatedRows: false, truncatedCols: false },
          },
        }),
        messageId: 'm_1407',
        attachment: { id: 'c1', fileName: '清单.csv', mimeType: 'text/csv', byteSize: 128, kind: 'attachment', isInline: false },
        onClose() {},
      }));
      await settle();
    });
    assert.ok(textOf(r.root.findByProps({ 'data-testid': 'fmail-preview-csv' })).includes('张三'));
    await act(async () => r.unmount());
    r = null;

    // Markdown sandboxed iframe with img-src 'none' CSP
    await act(async () => {
      r = TestRenderer.create(React.createElement(ui.AttachmentLightbox, {
        store: makePreviewStore({
          ok: true,
          status: 200,
          data: {
            preview: { kind: 'markdown', sanitizedHtml: '<h1>文档</h1><p>安全正文</p>', truncated: false, stats: { charCount: 12, lineCount: 2 } },
          },
        }),
        messageId: 'm_1407',
        attachment: { id: 'md1', fileName: '说明.md', mimeType: 'text/markdown', byteSize: 128, kind: 'attachment', isInline: false },
        hostTheme: 'dark',
        onClose() {},
      }));
      await settle();
    });
    const mdFrame = r.root.findByProps({ 'data-testid': 'fmail-preview-markdown' });
    assert.equal(mdFrame.props.referrerPolicy, 'no-referrer');
    assert.equal(mdFrame.props.sandbox, 'allow-popups allow-popups-to-escape-sandbox');
    assert.ok(mdFrame.props.srcDoc.includes("img-src 'none'"));
    assert.ok(mdFrame.props.srcDoc.includes('<h1>文档</h1>'));
    await act(async () => r.unmount());
    r = null;

    // Corrupt DOCX degrades gracefully while keeping header open/save-as button enabled
    await act(async () => {
      r = TestRenderer.create(React.createElement(ui.AttachmentLightbox, {
        store: makePreviewStore({
          ok: false,
          status: 400,
          code: 'INVALID_INPUT',
          details: { reason: 'corrupt-document' },
        }),
        messageId: 'm_1407',
        attachment: multiAtts[0],
        supportsNativeFileActions: true,
        onClose() {},
      }));
      await settle();
    });
    assert.ok(textOf(r.root.findByProps({ role: 'alert' })).includes('无法解析该文档'));
    assert.equal(buttonByText(r, '另存为').props.disabled, false);
    assert.equal(buttonByText(r, '打开').props.disabled, false);
  } finally {
    if (r) await act(async () => r.unmount());
  }
});

test('App and MailRightPane announce clear session-expired guidance when opening a message fails with SESSION_EXPIRED', async () => {
  const ui = loadUiClient();
  const announced = [];
  const baseBootstrap = {
    bound: true,
    iamDenied: false,
    auth: { state: 'connected', email: addr('owner'), reason: null, lastVerifiedAt: '2026-12-30T05:00:00.000Z' },
    capabilities: { supportsReadState: true, supportsAttachmentDownload: true, supportsNativeFileActions: true, supportsRecall: true },
    account: { accountId: 'acc_1', email: addr('owner') },
  };
  const listItem = {
    id: 'msg_exp_1',
    folderId: '1',
    spamState: 'clean',
    direction: 'inbound',
    isRead: false,
    from: { name: '架构管理部', email: addr('arch') },
    to: [addr('owner')],
    cc: [],
    subject: '会话过期测试邮件',
    snippet: '点击打开',
    receivedAt: '2026-12-30T03:10:41.000Z',
    hasAttachment: true,
    priority: 'P2',
    prioritySource: 'system_default',
    triageState: 'open',
    replied: false,
  };

  let appRenderer = null;
  let rightRenderer = null;
  try {
    const appStore = {
      getSnapshot: () => ({
        initialized: true,
        iamDenied: false,
        offline: false,
        statusMessage: '',
        globalToastMounted: false,
        bootstrap: baseBootstrap,
        linkedContext: null,
        rightPaneTarget: null,
        priorityUnreadCount: 0,
        outstandingCommitmentsCount: 0,
      }),
      subscribe: () => () => {},
      announce(msg) { announced.push(msg); },
      refreshBootstrap: async () => baseBootstrap,
      startAuth: async () => {},
      cancelAuth: async () => {},
      setUnreadCount: () => {},
      apiFetch: async (path) => {
        if (path === '/folders') {
          return { ok: true, status: 200, data: { folders: [{ id: '1', name: '收件箱', role: 'inbox', unreadCount: 1, totalCount: 1 }], inboxUnreadCount: 1 } };
        }
        if (path.startsWith('/messages?')) {
          return { ok: true, status: 200, data: { items: [listItem], nextCursor: null } };
        }
        if (path === '/messages/msg_exp_1') {
          return { ok: false, status: 401, code: 'SESSION_EXPIRED' };
        }
        if (path.startsWith('/send-jobs')) return { ok: true, status: 200, data: { items: [] } };
        if (path.startsWith('/drafts')) return { ok: true, status: 200, data: { items: [] } };
        if (path === '/settings') return { ok: true, status: 200, data: { trustedImageSenders: [] } };
        return { ok: true, status: 200, data: {} };
      },
    };

    await act(async () => {
      appRenderer = TestRenderer.create(React.createElement(ui.App, { store: appStore }));
      await settle();
    });
    const itemBtn = appRenderer.root.findAllByType('button').find((b) => buttonText(b.props.children).includes('会话过期测试邮件'));
    assert.ok(itemBtn, 'expected inbox item button to render');
    await act(async () => {
      itemBtn.props.onClick();
      await settle();
    });
    assert.ok(
      announced.some((m) => m.includes('邮箱会话已过期，请重新登录企业邮箱')),
      `expected session-expired announcement, got: ${JSON.stringify(announced)}`,
    );

    const rightStore = {
      ...appStore,
      getSnapshot: () => ({
        ...appStore.getSnapshot(),
        rightPaneTarget: { messageId: 'msg_exp_1', mode: 'read' },
      }),
      closeRightPane: () => {},
      apiFetch: async (path) => {
        if (path === '/messages/msg_exp_1') {
          return { ok: false, status: 401, code: 'MAIL_NOT_BOUND', details: { reason: 'session-expired' } };
        }
        return { ok: true, status: 200, data: {} };
      },
    };
    await act(async () => {
      rightRenderer = TestRenderer.create(React.createElement(ui.MailRightPane, { store: rightStore }));
      await settle();
    });
    const paneText = JSON.stringify(rightRenderer.toJSON());
    assert.ok(
      paneText.includes('邮箱会话已过期，请重新登录企业邮箱'),
      `expected right pane session-expired error text, got: ${paneText}`,
    );
  } finally {
    if (appRenderer) await act(async () => appRenderer.unmount());
    if (rightRenderer) await act(async () => rightRenderer.unmount());
  }
});

test('Reader & AttachmentLightbox distinguish cloud-deleted NOT_FOUND from transient download failures', async () => {
  const docStub = {
    hidden: false,
    body: { appendChild() {} },
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
    querySelector() { return null; },
    createElement() { return { dataset: {}, style: {}, textContent: '', click() {}, remove() {} }; },
    head: { appendChild() {} },
  };
  const ui = loadUiClient(docStub);
  let renderer = null;
  try {
    // 1. AttachmentLightbox displays cloud-deleted wording on 404 NOT_FOUND instead of network error.
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.AttachmentLightbox, {
        store: {
          apiFetch: async () => ({ ok: false, status: 404, code: 'NOT_FOUND', details: { reason: 'remote-not-found' } }),
          announce() {},
        },
        messageId: 'm_nf_ui',
        attachment: {
          id: '3',
          fileName: 'gone.xlsx',
          mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          byteSize: 29410,
          isInline: false,
          kind: 'attachment',
        },
        onClose() {},
      }));
      await settle();
    });
    const lightboxJson = JSON.stringify(renderer.toJSON());
    assert.ok(
      lightboxJson.includes('该邮件或附件在云端已删除或移动，无法从服务器下载'),
      `expected remote-deleted lightbox message, got: ${lightboxJson}`,
    );
    await act(async () => renderer.unmount());
    renderer = null;

    // 2. Reader renders remote-deleted bar and hides retry button on NOT_FOUND attachment chip.
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.Reader, {
        message: {
          id: 'm_nf_ui',
          folderId: '1',
          spamState: 'clean',
          isRead: true,
          from: { name: 'Alice', email: addr('alice') },
          to: [addr('owner')],
          cc: [],
          subject: '已清理邮件',
          receivedAt: '2026-12-30T00:00:00.000Z',
          bodyView: { kind: 'text', text: '仅摘要' },
          bodyHydrated: false,
          bodyUnavailableReason: 'remote_deleted',
          hasAttachment: true,
          attachments: [
            {
              id: '3',
              fileName: 'gone.xlsx',
              mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
              byteSize: 29410,
              isInline: false,
              kind: 'attachment',
              cache: {
                status: 'failed',
                receivedBytes: 0,
                totalBytes: 29410,
                byteSize: null,
                sniffedMime: null,
                errorCode: 'NOT_FOUND',
                manualRequired: false,
                dangerousOpen: false,
                nativeActionsAvailable: true,
              },
            },
            {
              id: '4',
              fileName: 'netfail.xlsx',
              mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
              byteSize: 10240,
              isInline: false,
              kind: 'attachment',
              cache: {
                status: 'failed',
                receivedBytes: 0,
                totalBytes: 10240,
                byteSize: null,
                sniffedMime: null,
                errorCode: 'TRANSPORT_UNAVAILABLE',
                manualRequired: false,
                dangerousOpen: false,
                nativeActionsAvailable: true,
              },
            },
          ],
        },
        supportsAttachmentDownload: true,
        supportsReadState: false,
        onBack() {},
        onReply() {},
      }));
      await settle();
    });
    const banner = renderer.root.findByProps({ 'data-testid': 'fmail-remote-deleted-bar' });
    assert.ok(banner, 'expected remote-deleted banner');
    const htmlJson = JSON.stringify(renderer.toJSON());
    assert.ok(htmlJson.includes('云端已删除或移动'), 'expected remote-deleted banner text');
    const toggleBtn = renderer.root.findByProps({ 'data-testid': 'fmail-attachments-toggle-btn' });
    assert.equal(toggleBtn.props['aria-expanded'], false, 'attachments must default collapsed');
    assert.equal(renderer.root.findAll((node) => node.type === 'span' && node.props?.className === 'fmail-attachment-chip').length, 0);
    await act(async () => {
      toggleBtn.props.onClick();
      await settle();
    });
    const expandedJson = JSON.stringify(renderer.toJSON());
    assert.ok(expandedJson.includes('云端已删除'), 'expected remote-deleted attachment badge');
    assert.ok(expandedJson.includes('下载失败'), 'expected transient failure attachment badge');
    const retryButtons = renderer.root.findAllByType('button').filter((b) => buttonText(b.props.children).includes('重试'));
    assert.equal(retryButtons.length, 1, 'only transient failure attachment should render a retry button');
    const failedChip = renderer.root.findAll((node) => node.type === 'span' && node.props?.className === 'fmail-attachment-chip' && JSON.stringify(node.props?.title ?? '').includes('netfail.xlsx'))[0];
    assert.ok(failedChip, 'expected transient failure attachment chip');
    assert.deepEqual(
      failedChip.findAllByType('button').map((b) => buttonText(b.props.children).trim()),
      ['重试'],
      'transient failure attachment chip must not expose preview/open/reveal/save-as before retry succeeds',
    );
    const goneChip = renderer.root.findAll((node) => node.type === 'span' && node.props?.className === 'fmail-attachment-chip' && JSON.stringify(node.props?.title ?? '').includes('gone.xlsx'))[0];
    assert.ok(goneChip, 'expected gone.xlsx chip');
    assert.equal(goneChip.findAllByType('button').length, 0, 'cloud-deleted attachment chip must not expose clickable preview/open/save/retry buttons');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
  }
});

test('local-first UI: image lightbox handles 404 NOT_FOUND with disabled actions and onCacheStale; offline Reader serves ready attachments & excludes NOT_FOUND from zip; live 404 refreshes chip; MailRightPane shows remote-deleted banner', async () => {
  const prevFetch = globalThis.fetch;
  const docStub = {
    hidden: false,
    body: { appendChild() {} },
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
    querySelector() { return null; },
    createElement() { return { dataset: {}, style: {}, textContent: '', click() {}, remove() {} }; },
    head: { appendChild() {} },
  };
  const ui = loadUiClient(docStub, {
    fetch: async () => new Response(JSON.stringify({ error: { code: 'NOT_FOUND' } }), {
      status: 404,
      headers: { 'content-type': 'application/json' },
    }),
  });
  let renderer = null;
  try {
    // 1. Image AttachmentLightbox 404 NOT_FOUND -> unified wording, disabled action buttons, onCacheStale invoked.
    const staleCalls = [];
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.AttachmentLightbox, {
        messageId: 'm_img_404',
        attachment: {
          id: 'img1',
          fileName: 'gone.png',
          mimeType: 'image/png',
          byteSize: 4096,
          isInline: false,
          kind: 'attachment',
        },
        supportsNativeFileActions: true,
        onCacheStale: (id) => staleCalls.push(id),
        onClose() {},
      }));
      await settle();
    });
    const imgJson = JSON.stringify(renderer.toJSON());
    assert.ok(imgJson.includes('该邮件或附件在云端已删除或移动，无法从服务器下载'));
    assert.deepEqual(staleCalls, ['m_img_404']);
    const actionBtns = renderer.root.findAllByType('button').filter((b) => ['打开', '在文件夹中显示', '另存为'].some((lbl) => buttonText(b.props.children).includes(lbl)));
    assert.equal(actionBtns.length, 3);
    assert.ok(actionBtns.every((b) => b.props.disabled === true), 'all lightbox file/download buttons must disable on 404 NOT_FOUND');
    await act(async () => renderer.unmount());
    renderer = null;

    // 2. Reader with supportsAttachmentDownload=false still serves local `ready` attachments and excludes NOT_FOUND from zip.
    const cacheRefreshCalls = [];
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.Reader, {
        store: {
          async apiFetch(path) {
            if (path.endsWith('/attachments')) {
              cacheRefreshCalls.push(path);
              return {
                ok: true,
                status: 200,
                data: {
                  attachments: [
                    {
                      id: 'p1',
                      fileName: 'pending.pdf',
                      mimeType: 'application/pdf',
                      byteSize: 1024,
                      isInline: false,
                      kind: 'attachment',
                      cache: { status: 'failed', receivedBytes: 0, totalBytes: 1024, byteSize: null, sniffedMime: null, errorCode: 'NOT_FOUND', manualRequired: false, dangerousOpen: false, nativeActionsAvailable: true },
                    },
                  ],
                },
              };
            }
            return { ok: false, status: 404, code: 'NOT_FOUND' };
          },
          announce() {},
        },
        message: {
          id: 'm_lf_ui',
          folderId: '1',
          spamState: 'clean',
          isRead: true,
          from: { name: 'Alice', email: addr('alice') },
          to: [addr('owner')],
          cc: [],
          subject: '离线本地优先测试',
          receivedAt: '2026-12-30T00:00:00.000Z',
          bodyView: { kind: 'text', text: '本地正文' },
          hasAttachment: true,
          attachments: [
            {
              id: 'r1',
              fileName: 'ready1.pdf',
              mimeType: 'application/pdf',
              byteSize: 2048,
              isInline: false,
              kind: 'attachment',
              cache: { status: 'ready', receivedBytes: 2048, totalBytes: 2048, byteSize: 2048, sniffedMime: 'application/pdf', errorCode: null, manualRequired: false, dangerousOpen: false, nativeActionsAvailable: true },
            },
            {
              id: 'r2',
              fileName: 'ready2.pdf',
              mimeType: 'application/pdf',
              byteSize: 2048,
              isInline: false,
              kind: 'attachment',
              cache: { status: 'ready', receivedBytes: 2048, totalBytes: 2048, byteSize: 2048, sniffedMime: 'application/pdf', errorCode: null, manualRequired: false, dangerousOpen: false, nativeActionsAvailable: true },
            },
            {
              id: 'g1',
              fileName: 'gone.pdf',
              mimeType: 'application/pdf',
              byteSize: 1024,
              isInline: false,
              kind: 'attachment',
              cache: { status: 'failed', receivedBytes: 0, totalBytes: 1024, byteSize: null, sniffedMime: null, errorCode: 'NOT_FOUND', manualRequired: false, dangerousOpen: false, nativeActionsAvailable: true },
            },
          ],
        },
        supportsAttachmentDownload: false,
        supportsNativeFileActions: true,
        supportsReadState: false,
        onBack() {},
        onReply() {},
      }));
      await settle();
    });
    const zipBtn = renderer.root.findByProps({ 'data-testid': 'fmail-attachments-zip-btn' });
    assert.ok(buttonText(zipBtn.props.children).includes('打包下载（2）'), 'zip button must include the 2 ready local files and exclude NOT_FOUND');
    const offlineToggle = renderer.root.findByProps({ 'data-testid': 'fmail-attachments-toggle-btn' });
    assert.equal(offlineToggle.props['aria-expanded'], false);
    await act(async () => {
      offlineToggle.props.onClick();
      await settle();
    });
    const readyChip = renderer.root.findAll((node) => node.type === 'span' && node.props?.className === 'fmail-attachment-chip' && JSON.stringify(node.props?.title ?? '').includes('ready1.pdf'))[0];
    assert.ok(readyChip.findAllByType('button').length >= 3, 'ready local attachment must stay actionable offline');
    assert.ok(JSON.stringify(renderer.toJSON()).includes('已缓存本机的附件可直接预览与打开'));
    await act(async () => renderer.unmount());
    renderer = null;

    // 3. Clicking a pending attachment that fails with 404 immediately refreshes cacheOverrides into 云端已删除.
    cacheRefreshCalls.length = 0;
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.Reader, {
        store: {
          async apiFetch(path) {
            if (path.endsWith('/attachments')) {
              cacheRefreshCalls.push(path);
              return {
                ok: true,
                status: 200,
                data: {
                  attachments: [
                    {
                      id: 'p1',
                      fileName: 'pending.pdf',
                      mimeType: 'application/pdf',
                      byteSize: 1024,
                      isInline: false,
                      kind: 'attachment',
                      cache: { status: 'failed', receivedBytes: 0, totalBytes: 1024, byteSize: null, sniffedMime: null, errorCode: 'NOT_FOUND', manualRequired: false, dangerousOpen: false, nativeActionsAvailable: true },
                    },
                  ],
                },
              };
            }
            return { ok: false, status: 404, code: 'NOT_FOUND' };
          },
          announce() {},
        },
        message: {
          id: 'm_live_404',
          folderId: '1',
          spamState: 'clean',
          isRead: true,
          from: { name: 'Bob', email: addr('bob') },
          to: [addr('owner')],
          cc: [],
          subject: '实时404刷新测试',
          receivedAt: '2026-12-30T00:00:00.000Z',
          bodyView: { kind: 'text', text: '正文' },
          hasAttachment: true,
          attachments: [
            {
              id: 'p1',
              fileName: 'pending.pdf',
              mimeType: 'application/pdf',
              byteSize: 1024,
              isInline: false,
              kind: 'attachment',
              cache: { status: 'pending', receivedBytes: 0, totalBytes: 1024, byteSize: null, sniffedMime: null, errorCode: null, manualRequired: false, dangerousOpen: false, nativeActionsAvailable: true },
            },
          ],
        },
        supportsAttachmentDownload: true,
        supportsNativeFileActions: true,
        supportsReadState: false,
        onBack() {},
        onReply() {},
      }));
      await settle();
    });
    const liveToggle = renderer.root.findByProps({ 'data-testid': 'fmail-attachments-toggle-btn' });
    await act(async () => {
      liveToggle.props.onClick();
      await settle();
    });
    const openBtn = renderer.root.findAllByType('button').find((b) => buttonText(b.props.children).includes('打开'));
    assert.ok(openBtn);
    await act(async () => {
      openBtn.props.onClick();
      await settle();
    });
    assert.deepEqual(cacheRefreshCalls, ['/messages/m_live_404/attachments']);
    assert.ok(JSON.stringify(renderer.toJSON()).includes('云端已删除'));
    await act(async () => renderer.unmount());
    renderer = null;

    // 4. MailRightPane renders remote-deleted banner when bodyUnavailableReason === 'remote_deleted'.
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.MailRightPane, {
        store: {
          getSnapshot: () => ({
            iamDenied: false,
            bootstrap: { auth: { state: 'connected' }, capabilities: {} },
            rightPaneTarget: { messageId: 'm_rp_del', mode: 'read' },
          }),
          subscribe: () => () => {},
          announce() {},
          refreshBootstrap: async () => {},
          apiFetch: async () => ({
            ok: true,
            status: 200,
            data: {
              id: 'm_rp_del',
              folderId: '1',
              spamState: 'clean',
              isRead: true,
              from: { name: 'Alice', email: addr('alice') },
              to: [addr('owner')],
              cc: [],
              subject: '右侧速览已删除',
              receivedAt: '2026-12-30T00:00:00.000Z',
              bodyView: { kind: 'text', text: '仅摘要' },
              bodyUnavailableReason: 'remote_deleted',
            },
          }),
        },
      }));
      await settle();
    });
    assert.ok(renderer.root.findByProps({ 'data-testid': 'fmail-right-pane-remote-deleted-bar' }));
    await act(async () => renderer.unmount());
    renderer = null;

    // 5. Reader fast-switch A->B race guard: stale A 404 refresh MUST NOT overwrite B's part '1'.
    let resolveMsgARefresh;
    const msgA = {
      id: 'm_race_a',
      folderId: '1',
      spamState: 'clean',
      isRead: true,
      from: { name: 'A', email: addr('a') },
      to: [addr('owner')],
      cc: [],
      subject: 'Mail A',
      receivedAt: '2026-12-30T00:00:00.000Z',
      bodyView: { kind: 'text', text: 'A' },
      hasAttachment: true,
      attachments: [
        {
          id: '1',
          fileName: 'a.pdf',
          mimeType: 'application/pdf',
          byteSize: 1024,
          isInline: false,
          kind: 'attachment',
          cache: { status: 'pending', receivedBytes: 0, totalBytes: 1024, byteSize: null, sniffedMime: null, errorCode: null, manualRequired: false, dangerousOpen: false, nativeActionsAvailable: true },
        },
      ],
    };
    const msgB = {
      ...msgA,
      id: 'm_race_b',
      subject: 'Mail B',
      attachments: [
        {
          id: '1',
          fileName: 'b.pdf',
          mimeType: 'application/pdf',
          byteSize: 2048,
          isInline: false,
          kind: 'attachment',
          cache: { status: 'ready', receivedBytes: 2048, totalBytes: 2048, byteSize: 2048, sniffedMime: 'application/pdf', errorCode: null, manualRequired: false, dangerousOpen: false, nativeActionsAvailable: true },
        },
      ],
    };
    const raceStore = {
      async apiFetch(path) {
        if (path === '/messages/m_race_a/attachments') {
          return new Promise((resolve) => { resolveMsgARefresh = resolve; });
        }
        return { ok: false, status: 404, code: 'NOT_FOUND' };
      },
      announce() {},
    };
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.Reader, {
        store: raceStore,
        message: msgA,
        loading: false,
        supportsAttachmentDownload: true,
        supportsNativeFileActions: true,
        onBack() {},
        onReply() {},
      }));
      await settle();
    });
    const raceToggleA = renderer.root.findByProps({ 'data-testid': 'fmail-attachments-toggle-btn' });
    await act(async () => { raceToggleA.props.onClick(); await settle(); });
    const openA = renderer.root.findAllByType('button').find((b) => buttonText(b.props.children).includes('打开'));
    assert.ok(openA);
    await act(async () => { openA.props.onClick(); await settle(); });
    // Switch to Mail B before Mail A's refresh resolves.
    await act(async () => {
      renderer.update(React.createElement(ui.Reader, {
        store: raceStore,
        message: msgB,
        loading: false,
        supportsAttachmentDownload: true,
        supportsNativeFileActions: true,
        onBack() {},
        onReply() {},
      }));
      await settle();
    });
    await act(async () => {
      resolveMsgARefresh({
        ok: true,
        status: 200,
        data: {
          attachments: [
            {
              id: '1',
              fileName: 'a.pdf',
              mimeType: 'application/pdf',
              byteSize: 1024,
              isInline: false,
              kind: 'attachment',
              cache: { status: 'failed', receivedBytes: 0, totalBytes: 1024, byteSize: null, sniffedMime: null, errorCode: 'NOT_FOUND', manualRequired: false, dangerousOpen: false, nativeActionsAvailable: true },
            },
          ],
        },
      });
      await settle();
    });
    const bJson = JSON.stringify(renderer.toJSON());
    assert.equal(bJson.includes('云端已删除'), false, 'stale Mail A refresh must not poison Mail B part 1');
    assert.ok(bJson.includes('已就绪'), 'Mail B part 1 must stay ready');
    await act(async () => renderer.unmount());
    renderer = null;

    // 6. Parent attachment prop updates clear stale overrides and do NOT trigger inline-image re-fetch.
    let inlineFetchCount = 0;
    const inlineUi = loadUiClient(null, {
      fetch: async () => {
        inlineFetchCount += 1;
        return { ok: false, status: 404, headers: { get: () => 'application/json' }, json: async () => ({ error: { code: 'NOT_FOUND' } }) };
      },
      FileReader: class { readAsDataURL() { this.onload?.(); } },
    });
    const updatedCalls = [];
    const baseInlineMsg = {
      id: 'm_inline_prop',
      folderId: '1',
      spamState: 'clean',
      isRead: true,
      from: { name: 'A', email: addr('a') },
      to: [addr('owner')],
      cc: [],
      subject: 'Inline test',
      receivedAt: '2026-12-30T00:00:00.000Z',
      bodyView: { kind: 'html', sanitizedHtml: '<html><body><span data-fmail-inline-att="inl1">img</span></body></html>' },
      hasAttachment: true,
      attachments: [{
        id: 'inl1',
        fileName: 'i.png',
        mimeType: 'image/png',
        byteSize: 100,
        isInline: true,
        kind: 'inline',
        cache: { status: 'ready', receivedBytes: 100, totalBytes: 100, byteSize: 100, sniffedMime: 'image/png', errorCode: null, manualRequired: false, dangerousOpen: false, nativeActionsAvailable: false },
      }],
    };
    const stableUpdate = (mid, atts) => updatedCalls.push({ mid, atts });
    const inlineStore = {
      apiFetch: async () => ({ ok: true, status: 200, data: { attachments: baseInlineMsg.attachments } }),
      announce() {},
    };
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(inlineUi.Reader, {
        store: inlineStore,
        message: baseInlineMsg,
        loading: false,
        supportsAttachmentDownload: true,
        onAttachmentsUpdated: stableUpdate,
        onBack() {},
        onReply() {},
      }));
      await settle();
    });
    const countAfterMount = inlineFetchCount;
    assert.ok(countAfterMount >= 1);
    assert.ok(updatedCalls.length >= 1, 'onAttachmentsUpdated must be used when provided');
    await act(async () => {
      renderer.update(React.createElement(inlineUi.Reader, {
        store: inlineStore,
        message: {
          ...baseInlineMsg,
          attachments: [{ ...baseInlineMsg.attachments[0] }],
        },
        loading: false,
        supportsAttachmentDownload: true,
        onAttachmentsUpdated: stableUpdate,
        onBack() {},
        onReply() {},
      }));
      await settle();
    });
    assert.equal(inlineFetchCount, countAfterMount, 'updating message.attachments must not re-fetch inline images');
    await act(async () => renderer.unmount());
    renderer = null;

    // 7. AttachmentLightbox short-circuits already-NOT_FOUND (0 fetches) and distinguishes local-file-missing.
    let lbFetches = 0;
    const lbUi = loadUiClient(null, {
      fetch: async () => {
        lbFetches += 1;
        return {
          ok: false,
          status: 404,
          headers: { get: () => 'application/json' },
          json: async () => ({ error: { code: 'NOT_FOUND', details: { reason: 'local-file-missing' } } }),
        };
      },
    });
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(lbUi.AttachmentLightbox, {
        messageId: 'm_lb_gone',
        attachment: {
          id: 'g1',
          fileName: 'gone.pdf',
          mimeType: 'application/pdf',
          byteSize: 1024,
          isInline: false,
          kind: 'attachment',
          cache: { status: 'failed', receivedBytes: 0, totalBytes: 1024, byteSize: null, sniffedMime: null, errorCode: 'NOT_FOUND', manualRequired: false, dangerousOpen: false, nativeActionsAvailable: true },
        },
        supportsNativeFileActions: true,
        onClose() {},
      }));
      await settle();
    });
    assert.equal(lbFetches, 0, 'already-NOT_FOUND attachment must short-circuit without network fetch');
    assert.ok(JSON.stringify(renderer.toJSON()).includes('本机未缓存副本'));
    await act(async () => renderer.unmount());
    renderer = null;

    await act(async () => {
      renderer = TestRenderer.create(React.createElement(lbUi.AttachmentLightbox, {
        messageId: 'm_lb_localmiss',
        attachment: {
          id: 'l1',
          fileName: 'missing.pdf',
          mimeType: 'application/pdf',
          byteSize: 1024,
          isInline: false,
          kind: 'attachment',
          cache: { status: 'ready', receivedBytes: 1024, totalBytes: 1024, byteSize: 1024, sniffedMime: 'application/pdf', errorCode: null, manualRequired: false, dangerousOpen: false, nativeActionsAvailable: true },
        },
        supportsNativeFileActions: true,
        onClose() {},
      }));
      await settle();
    });
    assert.equal(lbFetches, 1);
    assert.ok(JSON.stringify(renderer.toJSON()).includes('本机附件副本已缺失'), 'local-file-missing must show distinct wording');
    await act(async () => renderer.unmount());
    renderer = null;

    // 8. App displayFolderTotal keeps local cached count when cloud totalCount drops to 0.
    const appStore = {
      getSnapshot: () => ({
        initialized: true,
        iamDenied: false,
        offline: false,
        statusMessage: '',
        bootstrap: {
          account: { accountId: 'acc_1', email: addr('owner') },
          bound: true,
          auth: { state: 'connected', email: addr('owner'), lastVerifiedAt: '2026-12-30T00:00:00.000Z' },
          transport: { available: true },
          capabilities: { supportsFolderRole: true, supportsSentLookup: false, supportsOab: false, supportsReadState: true, supportsAttachmentDownload: true, supportsNativeFileActions: true },
          settings: { syncIntervalSec: 60, oabSyncIntervalSec: 21600, undoDelayMs: 4500, updatedAt: null },
          sync: { inFlight: false },
          unreadCount: 0,
        },
      }),
      subscribe: () => () => {},
      async refreshBootstrap() { return this.getSnapshot().bootstrap; },
      setUnreadCount() {},
      setActiveDraftCount() {},
      announce() {},
      async apiFetch(path) {
        if (path === '/folders') {
          return { ok: true, status: 200, data: { inboxUnreadCount: 0, folders: [{ id: '1', name: '收件箱', role: 'inbox', totalCount: 0, cachedCount: 2, unreadCount: 0 }] } };
        }
        if (path.startsWith('/send-jobs')) return { ok: true, status: 200, data: { items: [] } };
        if (path.startsWith('/messages?')) {
          return {
            ok: true,
            status: 200,
            data: {
              totalCount: 2,
              nextCursor: null,
              items: [
                { id: 'c1', folderId: '1', spamState: 'clean', isRead: true, from: { name: 'A', email: addr('a') }, subject: 'C1', snippet: 'S1', receivedAt: '2026-12-30T00:00:00.000Z', hasAttachment: false },
                { id: 'c2', folderId: '1', spamState: 'clean', isRead: true, from: { name: 'B', email: addr('b') }, subject: 'C2', snippet: 'S2', receivedAt: '2026-12-30T00:00:00.000Z', hasAttachment: false },
              ],
            },
          };
        }
        return { ok: true, status: 200, data: {} };
      },
    };
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.App, { store: appStore }));
      await settle();
      await settle();
    });
    const totalBadge = renderer.root.findByProps({ 'data-testid': 'fmail-list-total-count' });
    assert.ok(buttonText(totalBadge.props.children).includes('共 2 封'), 'displayFolderTotal must show max(totalCount, cachedCount, messages.length)');
  } finally {
    globalThis.fetch = prevFetch;
    if (renderer) await act(async () => renderer.unmount());
  }
});

test('issue #1442 UI: localReadOnly keeps same-account workspace mounted, disables writes/remote images, skips sync on offline start, and wipes on IAM loss/mismatch/switch', async () => {
  const listeners = new Set();
  const emit = () => { for (const fn of listeners) fn(); };
  let remoteImgFetches = 0;
  const storageMap = new Map();
  const storageStub = {
    getItem: (k) => storageMap.get(k) ?? null,
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: (k) => storageMap.delete(k),
  };
  let dynamicFetch = async () => {
    remoteImgFetches += 1;
    return { ok: false, status: 409, headers: { get: () => 'application/json' }, json: async () => ({ error: { code: 'MAIL_NOT_BOUND' } }) };
  };
  const ui = loadUiClient(null, {
    sessionStorage: storageStub,
    fetch: (...args) => dynamicFetch(...args),
  });

  const baseMsg = {
    id: 'm_ro_1',
    folderId: '1',
    spamState: 'clean',
    isRead: true,
    from: { name: 'Alice', email: addr('alice') },
    to: [addr('owner')],
    cc: [],
    subject: 'Offline readable',
    snippet: 'Offline snippet',
    receivedAt: '2026-12-30T00:00:00.000Z',
    hasAttachment: true,
    hasHtml: false,
  };
  const baseDetail = {
    ...baseMsg,
    bodyView: { kind: 'text', text: 'Offline snippet' },
    bodyUnavailableReason: 'offline_uncached',
    attachments: [{
      id: 'r1',
      fileName: 'local.pdf',
      mimeType: 'application/pdf',
      byteSize: 1024,
      isInline: false,
      kind: 'attachment',
      cache: { status: 'ready', receivedBytes: 1024, totalBytes: 1024, byteSize: 1024, sniffedMime: 'application/pdf', errorCode: null, manualRequired: false, dangerousOpen: false, nativeActionsAvailable: true },
    }],
  };

  let snapshot = {
    initialized: true,
    iamDenied: false,
    offline: false,
    statusMessage: '',
    bootstrap: {
      account: { accountId: 'acc_ro_1', email: addr('owner') },
      bound: true,
      localReadOnly: false,
      auth: { state: 'connected', email: addr('owner'), lastVerifiedAt: '2026-12-30T00:00:00.000Z' },
      transport: { available: true },
      capabilities: { supportsFolderRole: true, supportsSentLookup: false, supportsOab: false, supportsReadState: true, supportsAttachmentDownload: true, supportsNativeFileActions: true },
      settings: { syncIntervalSec: 60, oabSyncIntervalSec: 21600, undoDelayMs: 4500, trustedImageSenders: [addr('alice')], updatedAt: null },
      sync: { inFlight: false },
      unreadCount: 0,
    },
  };
  const apiCalls = [];
  const store = {
    getSnapshot: () => snapshot,
    subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    refreshBootstrap: async () => snapshot.bootstrap,
    startAuth: async () => {},
    cancelAuth: async () => {},
    setUnreadCount() {},
    setActiveDraftCount() {},
    announce() {},
    async apiFetch(path) {
      apiCalls.push(path);
      if (path === '/folders') return { ok: true, status: 200, data: { inboxUnreadCount: 0, folders: [] } };
      if (path.startsWith('/send-jobs')) return { ok: true, status: 200, data: { items: [] } };
      if (path.startsWith('/messages?')) return { ok: true, status: 200, data: { totalCount: 1, nextCursor: null, items: [baseMsg] } };
      if (path === '/messages/m_ro_1') return { ok: true, status: 200, data: baseDetail };
      return { ok: true, status: 200, data: {} };
    },
  };

  let renderer = null;
  try {
    // 1. Fresh offline startup in localReadOnly with empty folders must NOT call POST /sync.
    snapshot = {
      ...snapshot,
      bootstrap: {
        ...snapshot.bootstrap,
        bound: false,
        localReadOnly: true,
        auth: { state: 'needs-login', reason: 'session-expired', email: addr('owner'), lastVerifiedAt: null },
        capabilities: { ...snapshot.bootstrap.capabilities, supportsReadState: false, supportsAttachmentDownload: false, supportsNativeFileActions: true },
      },
    };
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.App, { store }));
      await settle();
      await settle();
    });
    assert.equal(apiCalls.includes('/sync'), false, 'localReadOnly startup must never call POST /sync');
    assert.ok(renderer.root.findByProps({ 'data-testid': 'fmail-local-readonly-banner' }));
    assert.equal(buttonByText(renderer, '写邮件').props.disabled, true);
    assert.ok(buttonByText(renderer, '重新验证'));

    // Open uncached mail -> shows offline_uncached bar & keeps ready attachment actionable.
    const msgBtn = renderer.root.findAllByType('button').find((b) => buttonText(b.props.children).includes('Offline readable'));
    assert.ok(msgBtn);
    await act(async () => {
      msgBtn.props.onClick();
      await settle();
    });
    assert.ok(renderer.root.findByProps({ 'data-testid': 'fmail-offline-uncached-bar' }));
    assert.equal(buttonByText(renderer, '回复').props.disabled, true);

    // 1b. P1-4: Search & filter pills still issue GET /messages in localReadOnly mode.
    const beforeFilterCalls = apiCalls.filter((p) => p.startsWith('/messages?')).length;
    await act(async () => {
      buttonByText(renderer, '未读').props.onClick();
      await settle();
    });
    assert.ok(apiCalls.filter((p) => p.startsWith('/messages?')).length > beforeFilterCalls, 'filter click must reload messages in localReadOnly');
    assert.ok(apiCalls.some((p) => p.startsWith('/messages?') && p.includes('unreadOnly=1')));

    // 1c. P2-2: Re-authenticating same account from localReadOnly auto-refetches open offline_uncached message.
    const beforeReauthDetail = apiCalls.filter((p) => p === '/messages/m_ro_1').length;
    await act(async () => {
      snapshot = {
        ...snapshot,
        bootstrap: {
          ...snapshot.bootstrap,
          bound: true,
          localReadOnly: false,
          auth: { state: 'connected', email: addr('owner'), lastVerifiedAt: '2026-12-30T06:00:00.000Z' },
          capabilities: { ...snapshot.bootstrap.capabilities, supportsReadState: true, supportsAttachmentDownload: true },
        },
      };
      emit();
      await settle();
    });
    assert.ok(apiCalls.filter((p) => p === '/messages/m_ro_1').length > beforeReauthDetail, 'reconnect must refresh open message');

    // 1d. P1-5: Session expiring while composing lets user collapse without 409 deadlock and preserves sessionStorage backup.
    await act(async () => {
      buttonByText(renderer, '写邮件').props.onClick();
      await settle();
    });
    const subjInput = renderer.root.findByProps({ id: 'fmail-subject' });
    await act(async () => {
      subjInput.props.onChange({ target: { value: 'Secret Draft A' } });
      await settle();
    });
    assert.ok([...storageMap.values()].some((v) => v.includes('Secret Draft A')), 'dirty compose must back up to sessionStorage');
    await act(async () => {
      snapshot = {
        ...snapshot,
        bootstrap: {
          ...snapshot.bootstrap,
          bound: false,
          localReadOnly: true,
          auth: { state: 'needs-login', reason: 'session-expired', email: addr('owner'), lastVerifiedAt: null },
          capabilities: { ...snapshot.bootstrap.capabilities, supportsReadState: false, supportsAttachmentDownload: false },
        },
      };
      emit();
      await settle();
    });
    assert.ok([...storageMap.values()].some((v) => v.includes('Secret Draft A')), 'transient session-expired must keep draft backup');
    const draftsBeforeCollapse = apiCalls.filter((p) => p.startsWith('/drafts')).length;
    await act(async () => {
      buttonByText(renderer, '收起').props.onClick();
      await settle();
    });
    assert.equal(apiCalls.filter((p) => p.startsWith('/drafts')).length, draftsBeforeCollapse, 'offline collapse must not call PATCH/POST /drafts');
    assert.equal(renderer.root.findAllByProps({ id: 'fmail-subject' }).length, 0, 'Compose must close cleanly when sessionExpired');

    // 2. Switching to account-mismatch immediately clears workspace and shows ConnectCard.
    await act(async () => {
      snapshot = {
        ...snapshot,
        bootstrap: {
          ...snapshot.bootstrap,
          bound: false,
          localReadOnly: false,
          account: null,
          auth: { state: 'unavailable', reason: 'account-mismatch', email: addr('owner'), lastVerifiedAt: null },
        },
      };
      emit();
      await settle();
    });
    assert.equal(renderer.root.findAllByProps({ 'data-testid': 'fmail-local-readonly-banner' }).length, 0);
    assert.ok(buttonByText(renderer, '重新登录企业邮箱'));

    // 3. Live same-instance principal switch (NO unmount!) wipes open Compose & falls back cleanly.
    await act(async () => {
      snapshot = {
        ...snapshot,
        iamDenied: false,
        bootstrap: {
          ...snapshot.bootstrap,
          bound: true,
          localReadOnly: false,
          account: { accountId: 'acc_ro_1', email: addr('owner') },
          auth: { state: 'connected', email: addr('owner'), lastVerifiedAt: '2026-12-30T06:00:00.000Z' },
        },
      };
      emit();
      await settle();
    });
    await act(async () => {
      buttonByText(renderer, '写邮件').props.onClick();
      await settle();
    });
    await act(async () => {
      renderer.root.findByProps({ id: 'fmail-subject' }).props.onChange({ target: { value: 'Confidential A' } });
      await settle();
    });
    // 3a. Switch directly to unbound principal B on SAME mounted App instance.
    await act(async () => {
      snapshot = {
        ...snapshot,
        iamDenied: false,
        bootstrap: {
          ...snapshot.bootstrap,
          bound: false,
          localReadOnly: false,
          account: null,
          auth: { state: 'needs-login', reason: 'initial', email: addr('other'), lastVerifiedAt: null },
        },
      };
      emit();
      await settle();
    });
    assert.equal(JSON.stringify(renderer.toJSON()).includes('Confidential A'), false, 'unbound principal switch must wipe open Compose draft');
    assert.equal(JSON.stringify(renderer.toJSON()).includes('Offline readable'), false);
    assert.ok(buttonByText(renderer, '登录企业邮箱'));

    // 3b. Switch directly from connected A (with open lazy draft) to connected B on SAME instance.
    await act(async () => {
      snapshot = {
        ...snapshot,
        bootstrap: {
          ...snapshot.bootstrap,
          bound: true,
          localReadOnly: false,
          account: { accountId: 'acc_ro_1', email: addr('owner') },
          auth: { state: 'connected', email: addr('owner'), lastVerifiedAt: '2026-12-30T06:00:00.000Z' },
        },
      };
      emit();
      await settle();
    });
    await act(async () => {
      buttonByText(renderer, '写邮件').props.onClick();
      await settle();
    });
    await act(async () => {
      renderer.root.findByProps({ id: 'fmail-subject' }).props.onChange({ target: { value: 'LeakToB' } });
      await settle();
    });
    await act(async () => {
      snapshot = {
        ...snapshot,
        bootstrap: {
          ...snapshot.bootstrap,
          bound: true,
          localReadOnly: false,
          account: { accountId: 'acc_ro_2', email: addr('other') },
          auth: { state: 'connected', email: addr('other'), lastVerifiedAt: '2026-12-30T06:01:00.000Z' },
        },
      };
      emit();
      await settle();
    });
    assert.equal(JSON.stringify(renderer.toJSON()).includes('LeakToB'), false, 'direct A->B principal switch must wipe Compose draft immediately');
    await act(async () => renderer.unmount());
    renderer = null;

    // 4. Reader with readOnly=true blocks remote images even for trusted senders and disables 归档 even when callback is passed.
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.Reader, {
        message: {
          ...baseDetail,
          bodyView: { kind: 'html', sanitizedHtml: '<html><body><span data-fmail-remote-img="https://img.corp.example/t.png">img</span></body></html>' },
          bodyUnavailableReason: null,
        },
        loading: false,
        readOnly: true,
        trustedImageSenders: [addr('alice')],
        supportsAttachmentDownload: false,
        supportsNativeFileActions: true,
        onUpdateTriage() {},
        onBack() {},
        onReply() {},
      }));
      await settle();
    });
    assert.equal(remoteImgFetches, 0, 'readOnly Reader must never fetch remote images even for trusted senders');
    assert.ok(JSON.stringify(renderer.toJSON()).includes('本机只读模式下已暂停加载外部图片'));
    await act(async () => { buttonByText(renderer, '更多').props.onClick(); });
    assert.equal(buttonByText(renderer, '归档').props.disabled, true, 'readOnly Reader must disable 归档 even when onUpdateTriage is provided');
    await act(async () => renderer.unmount());
    renderer = null;

    // 5. MailRightPane in localReadOnly renders cached/uncached mail without 快速回复 or 设为关联上下文.
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.MailRightPane, {
        store: {
          getSnapshot: () => ({
            iamDenied: false,
            bootstrap: {
              bound: false,
              localReadOnly: true,
              auth: { state: 'needs-login', reason: 'session-expired', email: addr('owner'), lastVerifiedAt: null },
              capabilities: {},
            },
            rightPaneTarget: { messageId: 'm_ro_1', mode: 'reply' },
          }),
          subscribe: () => () => {},
          announce() {},
          refreshBootstrap: async () => null,
          apiFetch: async () => ({ ok: true, status: 200, data: baseDetail }),
        },
      }));
      await settle();
    });
    assert.ok(renderer.root.findByProps({ 'data-testid': 'fmail-right-pane-readonly-bar' }));
    assert.ok(renderer.root.findByProps({ 'data-testid': 'fmail-right-pane-offline-uncached-bar' }));
    assert.equal(buttonByText(renderer, '快速回复'), undefined, 'MailRightPane must hide 快速回复 in localReadOnly mode');
    assert.equal(buttonByText(renderer, '设为关联上下文'), undefined, 'MailRightPane must hide 设为关联上下文 in localReadOnly mode');
    await act(async () => renderer.unmount());
    renderer = null;

    // 6. GlobalSearchModal readOnly=true hides 待办/知识 scope tabs and renders mail-only title.
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.GlobalSearchModal, {
        open: true,
        readOnly: true,
        store,
        onClose() {},
        onOpenMessage() {},
        onOpenTodos() {},
        onOpenKnowledge() {},
      }));
      await settle();
    });
    assert.ok(JSON.stringify(renderer.toJSON()).includes('全局检索（本机邮件）'));
    assert.equal(buttonByText(renderer, '待办'), undefined);
    assert.equal(buttonByText(renderer, '知识'), undefined);
    await act(async () => renderer.unmount());
    renderer = null;

    // 7. SendJobStatus readOnly=true hides mutating resolution/cancel buttons.
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.SendJobStatus, {
        readOnly: true,
        jobs: [{ id: 'sj_ro', state: 'sent_unknown', cancelBefore: null, draftId: 'dr_1', revision: 1, errorCode: 'SENT_UNKNOWN', subject: 'Pending' }],
        store,
        supportsSentLookup: false,
        onJobUpdated() {},
      }));
      await settle();
    });
    assert.equal(buttonByText(renderer, '标记已发送'), undefined);
    assert.equal(buttonByText(renderer, '解锁并重新编辑'), undefined);
    assert.equal(buttonByText(renderer, '关闭并舍弃草稿'), undefined);
    await act(async () => renderer.unmount());
    renderer = null;

    // 8. MailAuthOnboardingCard hides login button on unavailable(config-missing) even without canStartAuth, and shows readonly button when localReadOnly.
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.MailAuthOnboardingCard, {
        compact: true,
        store: {
          getSnapshot: () => ({
            iamDenied: false,
            bootstrap: {
              bound: false,
              localReadOnly: false,
              auth: { state: 'unavailable', reason: 'config-missing', email: null, lastVerifiedAt: null },
              capabilities: {},
            },
          }),
          subscribe: () => () => {},
          startAuth: async () => {},
          cancelAuth: async () => {},
          refreshBootstrap: async () => null,
        },
      }));
      await settle();
    });
    assert.equal(buttonByText(renderer, '一键登录企业邮箱'), undefined);
    await act(async () => renderer.unmount());
    renderer = null;
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.MailAuthOnboardingCard, {
        compact: true,
        store: {
          getSnapshot: () => ({
            iamDenied: false,
            bootstrap: {
              bound: false,
              localReadOnly: true,
              auth: { state: 'needs-login', reason: 'session-expired', email: addr('owner'), lastVerifiedAt: null },
              capabilities: {},
            },
          }),
          subscribe: () => () => {},
          startAuth: async () => {},
          cancelAuth: async () => {},
          refreshBootstrap: async () => null,
        },
      }));
      await settle();
    });
    assert.ok(renderer.root.findByProps({ 'data-testid': 'fmail-auth-enter-readonly-btn' }));
    await act(async () => renderer.unmount());
    renderer = null;

    // 9. MailList readOnly empty message copy.
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.MailList, {
        items: [],
        selectedId: null,
        onSelect() {},
        loading: false,
        connected: false,
        readOnly: true,
      }));
      await settle();
    });
    assert.ok(JSON.stringify(renderer.toJSON()).includes('本机只读模式下当前文件夹暂无已缓存邮件。'));
    await act(async () => renderer.unmount());
    renderer = null;

    // 10. createMailStore apiFetch: MAIL_NOT_BOUND(initial) never fabricates localReadOnly; IAM_DENIED clears auth/unreadCount.
    const prevDynamicFetch = dynamicFetch;
    let mockResp = { status: 409, body: { error: { code: 'MAIL_NOT_BOUND', details: { reason: 'initial', authState: 'needs-login' } } } };
    let bootBody = {
      account: { accountId: 'acc_ro_1', email: addr('owner') },
      bound: true,
      localReadOnly: false,
      auth: { state: 'connected', email: addr('owner'), lastVerifiedAt: '2026-12-30T00:00:00.000Z' },
      transport: { available: true },
      capabilities: { supportsFolderRole: true, supportsSentLookup: true, supportsOab: true, supportsReadState: true, supportsAttachmentDownload: true, supportsNativeFileActions: true, supportsRecall: true },
      settings: { syncIntervalSec: 60, oabSyncIntervalSec: 21600, undoDelayMs: 4500, updatedAt: null },
      sync: { inFlight: false },
      unreadCount: 5,
    };
    dynamicFetch = async (url) => {
      if (String(url).endsWith('/bootstrap')) {
        return { ok: true, status: 200, text: async () => JSON.stringify(bootBody) };
      }
      return { ok: false, status: mockResp.status, text: async () => JSON.stringify(mockResp.body) };
    };
    try {
      const realStore = ui.createMailStore('/mail/v1');
      await realStore.refreshBootstrap();
      realStore.setLinkedContext({ messageId: 'm1', subject: 'Linked A' });
      // MAIL_NOT_BOUND(initial) MUST NOT fabricate localReadOnly:true!
      bootBody = { ...bootBody, bound: false, localReadOnly: false, account: null, auth: { state: 'needs-login', reason: 'initial', email: addr('other'), lastVerifiedAt: null } };
      await realStore.apiFetch('/folders');
      await settle();
      assert.equal(realStore.getSnapshot().bootstrap.localReadOnly, false);
      assert.equal(realStore.getSnapshot().bootstrap.account, null);
      assert.equal(realStore.getSnapshot().linkedContext, null);

      // IAM_DENIED clears auth, unreadCount, settings, capabilities, and Settings hides connected sections.
      bootBody = {
        ...bootBody,
        account: { accountId: 'acc_ro_1', email: addr('owner') },
        bound: true,
        auth: { state: 'connected', email: addr('owner'), lastVerifiedAt: '2026-12-30T00:00:00.000Z' },
        unreadCount: 7,
      };
      await realStore.refreshBootstrap();
      mockResp = { status: 401, body: { error: { code: 'IAM_DENIED' } } };
      await realStore.apiFetch('/folders');
      const sAfterDeny = realStore.getSnapshot();
      assert.equal(sAfterDeny.iamDenied, true);
      assert.equal(sAfterDeny.bootstrap.auth.state, 'needs-login');
      assert.equal(sAfterDeny.bootstrap.unreadCount, null);
      assert.equal(sAfterDeny.bootstrap.settings, null);
      assert.equal(sAfterDeny.bootstrap.capabilities.supportsReadState, false);
      await act(async () => {
        renderer = TestRenderer.create(React.createElement(ui.Settings, { store: realStore }));
        await settle();
      });
      assert.equal(JSON.stringify(renderer.toJSON()).includes('受保护收件人'), false);
    } finally {
      dynamicFetch = prevDynamicFetch;
    }
  } finally {
    if (renderer) await act(async () => renderer.unmount());
  }
});

test('Wave 1 UX (CORP-DSH-DESIGN-046): MailList island/prio/⌘A, Today zero-card & decoupled empty, Briefing plan N/5, QuickOverlay zero-hide/SVG, Search tokens, Rules guardrail', async () => {
  const treeText = (node) => {
    if (node === null || node === undefined || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(treeText).join('');
    if (Array.isArray(node.children)) return node.children.map(treeText).join('');
    return treeText(node.props?.children);
  };
  const keyListeners = [];
  const docStub = {
    hidden: false,
    body: {},
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
    querySelector() { return null; },
    createElement() { return { dataset: {}, textContent: '', remove() {} }; },
    head: { appendChild() {} },
  };
  const winStub = {
    __ModuleLoader__: null,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
    addEventListener(type, fn) { if (type === 'keydown') keyListeners.push(fn); },
    removeEventListener(type, fn) {
      if (type === 'keydown') {
        const idx = keyListeners.indexOf(fn);
        if (idx >= 0) keyListeners.splice(idx, 1);
      }
    },
    innerWidth: 1280,
    innerHeight: 820,
  };
  let captured = null;
  winStub.__ModuleLoader__ = { load(def) { captured = def; } };
  vm.runInNewContext(readFileSync(CLIENT_FILE, 'utf8'), {
    window: winStub,
    document: docStub,
    AbortController,
    URLSearchParams,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
  }, { filename: CLIENT_FILE });
  const ui = captured.factory((name) => {
    if (name === 'react') return React;
    throw new Error(`unexpected browser import: ${name}`);
  });

  const mailItems = [
    {
      id: 'm_p0', folderId: '1', subject: '紧急审批', from: { name: 'Alice', email: addr('alice') },
      snippet: '请今日批复', receivedAt: '2026-12-30T08:00:00.000Z', isRead: false, hasAttachment: true,
      priority: 'P0', spamState: 'clean', triageState: 'open',
    },
    {
      id: 'm_p1', folderId: '1', subject: '重要评审', from: { name: 'Bob', email: addr('bob') },
      snippet: '请阅附件', receivedAt: '2026-12-30T07:00:00.000Z', isRead: true, hasAttachment: false,
      priority: 'P1', spamState: 'clean', triageState: 'open',
    },
  ];
  let renderer;
  try {
    // 1. MailList: data-prio + bottom floating multi-select island + 本页全选/取消全选
    let selectAllCalls = 0;
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.MailList, {
        items: mailItems,
        selectedId: null,
        onSelect() {},
        selectedBatchIds: ['m_p0'],
        onToggleBatchId() {},
        onSelectAllPage: () => { selectAllCalls += 1; },
        onBatchAction() {},
        onClearBatch() {},
        loading: false,
        totalCount: 2,
      }));
    });
    const listItems = renderer.root.findAllByProps({ className: 'fmail-list-item' });
    assert.equal(listItems[0].props['data-prio'], 'P0');
    assert.equal(listItems[1].props['data-prio'], 'P1');
    const island = renderer.root.findByProps({ 'data-testid': 'fmail-batch-bar' });
    assert.ok(island.props.className.includes('fmail-floating-island'));
    assert.ok(treeText(island).includes('已选 1 封'));
    await act(async () => { buttonByText(renderer, '本页全选').props.onClick(); });
    assert.equal(selectAllCalls, 1);
    await act(async () => {
      renderer.update(React.createElement(ui.MailList, {
        items: mailItems,
        selectedId: null,
        onSelect() {},
        selectedBatchIds: ['m_p0', 'm_p1'],
        onToggleBatchId() {},
        onSelectAllPage: () => { selectAllCalls += 1; },
        onBatchAction() {},
        onClearBatch() {},
        loading: false,
        totalCount: 2,
      }));
    });
    assert.ok(buttonByText(renderer, '取消全选'));
    await act(async () => { renderer.unmount(); renderer = null; });

    // 2. App: ⌘A only selects page when target is inside .fmail-list-col
    const appSnap = {
      initialized: true,
      loading: false,
      offline: false,
      availability: { visible: true, reachable: true, reason: 'ok' },
      iamDenied: false,
      quickOverlayOpen: false,
      bootstrap: {
        bound: true,
        localReadOnly: false,
        visible: true,
        account: { accountId: 'acc_w1', email: addr('owner') },
        auth: { state: 'connected', email: addr('owner'), lastVerifiedAt: '2026-12-30T08:00:00.000Z' },
        unreadCount: 1,
        capabilities: { supportsReadState: true, supportsOab: false, supportsAttachmentDownload: true, supportsRecall: false, supportsSentLookup: false },
        settings: { syncIntervalSec: 300, signatureHtml: '', trustedImageSenders: [] },
      },
      pendingNavigation: null,
    };
    const appStore = {
      getSnapshot: () => appSnap,
      subscribe: () => () => {},
      refreshBootstrap: async () => appSnap.bootstrap,
      announce() {},
      setUnreadCount() {},
      clearPendingNavigation() {},
      apiFetch: async (path) => {
        if (path === '/folders') return { ok: true, status: 200, data: { folders: [{ id: '1', name: '收件箱', role: 'inbox', unreadCount: 1, totalCount: 2 }], inboxUnreadCount: 1 } };
        if (path.startsWith('/messages?')) return { ok: true, status: 200, data: { items: mailItems, total: 2, nextCursor: null } };
        if (path.startsWith('/send-jobs')) return { ok: true, status: 200, data: { items: [] } };
        if (path.startsWith('/drafts')) return { ok: true, status: 200, data: { items: [] } };
        return { ok: true, status: 200, data: {} };
      },
    };
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.App, { store: appStore, panelActive: true }));
      await settle();
    });
    const listKeyPrevent = { defaultPrevented: false };
    await act(async () => {
      for (const fn of [...keyListeners]) {
        fn({
          key: 'a',
          metaKey: true,
          ctrlKey: false,
          shiftKey: false,
          altKey: false,
          isComposing: false,
          keyCode: 65,
          target: { tagName: 'DIV', closest: (sel) => (sel === '.fmail-list-col' ? {} : null) },
          preventDefault() { listKeyPrevent.defaultPrevented = true; },
        });
      }
      await settle();
    });
    assert.equal(listKeyPrevent.defaultPrevented, true);
    assert.ok(treeText(renderer.root.findByProps({ 'data-testid': 'fmail-batch-bar' })).includes('已选 2 封'));
    const readerKeyPrevent = { defaultPrevented: false };
    await act(async () => {
      for (const fn of [...keyListeners]) {
        fn({
          key: 'a',
          metaKey: true,
          ctrlKey: false,
          shiftKey: false,
          altKey: false,
          isComposing: false,
          keyCode: 65,
          target: { tagName: 'DIV', closest: () => null },
          preventDefault() { readerKeyPrevent.defaultPrevented = true; },
        });
      }
      await settle();
    });
    assert.equal(readerKeyPrevent.defaultPrevented, false);
    await act(async () => { renderer.unmount(); renderer = null; });

    // 3. TodayWorkbench: all-zero hides signal strip; non-zero shows only non-zero + decoupled empty state + capacity bar
    let todayData = {
      generatedAt: '2026-12-30T08:00:00.000Z',
      todayDate: '2026-12-30',
      counts: { inboxUnread: 0, unreadClean: 0, outstandingCommitments: 0, openTodoCount: 0, pendingSends: 0 },
      focusMessages: [],
      pendingConfirmations: [],
      outstandingCommitments: [],
      views: { today: { todos: [], urgentCommitments: [] }, waiting: { todos: [], commitments: [] }, following: { todos: [] } },
    };
    const todayStore = {
      getSnapshot: () => appSnap,
      subscribe: () => () => {},
      announce() {},
      apiFetch: async () => ({ ok: true, status: 200, data: todayData }),
    };
    let openedBriefing = 0;
    let openedPlan = 0;
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.TodayWorkbench, {
        store: todayStore,
        onOpenMessage() {},
        onOpenBriefing: () => { openedBriefing += 1; },
        onOpenPlan: () => { openedPlan += 1; },
        onOpenTodos() {},
        onGoMail() {},
      }));
      await settle();
    });
    assert.equal(renderer.root.findAllByProps({ 'data-testid': 'fmail-today-signal-strip' }).length, 0);
    assert.ok(treeText(renderer.toJSON()).includes('今日必办已清空'));
    await act(async () => { buttonByText(renderer, '查看晨报').props.onClick(); });
    assert.equal(openedBriefing, 1);
    assert.equal(openedPlan, 0);
    await act(async () => { renderer.unmount(); renderer = null; });

    todayData = {
      ...todayData,
      counts: { inboxUnread: 3, unreadClean: 3, outstandingCommitments: 0, openTodoCount: 4, pendingSends: 0 },
    };
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.TodayWorkbench, {
        store: todayStore,
        onOpenMessage() {},
        onOpenBriefing: () => { openedBriefing += 1; },
        onOpenPlan: () => { openedPlan += 1; },
        onOpenTodos() {},
        onGoMail() {},
      }));
      await settle();
    });
    const stripText = treeText(renderer.root.findByProps({ 'data-testid': 'fmail-today-signal-strip' }));
    assert.ok(stripText.includes('收件箱未读'));
    assert.ok(stripText.includes('活跃待办'));
    assert.equal(stripText.includes('等待回执'), false);
    assert.equal(stripText.includes('待处理发送'), false);
    const emptyText = treeText(renderer.root.findByProps({ 'data-testid': 'fmail-today-empty-state' }));
    assert.ok(emptyText.includes('今日必办已清空'));
    assert.ok(emptyText.includes('待阅 3 封 · 待办池 4 件'));
    assert.equal(renderer.root.findAllByProps({ 'data-testid': 'fmail-today-capacity-meter' }).length, 0);
    assert.equal(treeText(renderer.toJSON()).includes('今日已排期'), false);
    await act(async () => { buttonByText(renderer, '去规划今天').props.onClick(); });
    assert.equal(openedPlan, 1);
    assert.equal(openedBriefing, 1);
    await act(async () => { renderer.unmount(); renderer = null; });

    todayData = {
      ...todayData,
      focusMessages: [{
        id: 'fm_p0', folderId: '1', subject: '紧急通知', from: { name: 'Alice', email: addr('alice') },
        snippet: '请立即处理', receivedAt: '2026-12-30T08:00:00.000Z', isRead: false, priority: 'P0',
        triageState: 'open', replied: false,
      }],
    };
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.TodayWorkbench, {
        store: todayStore,
        onOpenMessage() {},
        onOpenBriefing: () => { openedBriefing += 1; },
        onOpenTodos() {},
        onGoMail() {},
      }));
      await settle();
    });
    const prioRows = renderer.root.findAllByProps({ className: 'fmail-wb-item fmail-wb-item-prio' });
    assert.equal(prioRows.length, 1);
    assert.equal(prioRows[0].props['data-prio'], 'P0');
    await act(async () => { renderer.unmount(); renderer = null; });

    // 4. BriefingDrawer: 晨报重点 | 规划今天, + 加入今天 updates N/5 + calls onPlanChanged + honest schedule guide
    let planState = {
      todayDate: '2026-12-30',
      views: {
        today: { todos: [{ id: 'td_1', messageId: null, messageFolderId: null, title: '今日项1', dueDate: '2026-12-30', plannedFor: '2026-12-30', version: 1 }] },
        following: { todos: [{ id: 'td_2', messageId: null, messageFolderId: null, title: '跟踪项2', dueDate: null, plannedFor: null, version: 1 }] },
      },
    };
    let planChangedCount = 0;
    const briefingStore = {
      getSnapshot: () => appSnap,
      subscribe: () => () => {},
      announce() {},
      apiFetch: async (path, init = {}) => {
        if (path === '/today') return { ok: true, status: 200, data: planState };
        if (path.startsWith('/briefings?')) return { ok: true, status: 200, data: { items: [] } };
        if (path.startsWith('/briefing-preview')) {
          return {
            ok: true, status: 200,
            data: {
              mode: 'live', sinceHours: 24, emptyWindow: false, headline: '测试晨报',
              counts: { total: 1, p0: 0, p1: 1, p2: 0 },
              signals: { risk_count: 0, action_create_count: 0, action_relate_count: 0, action_suggest_count: 0, gap_count: 0 },
              promotedP2Risks: [], actions: [],
            },
          };
        }
        if (path === '/todos/td_2' && init.method === 'PATCH') {
          planState = {
            todayDate: '2026-12-30',
            views: {
              today: { todos: [...planState.views.today.todos, { id: 'td_2', messageId: null, messageFolderId: null, title: '跟踪项2', dueDate: null, plannedFor: '2026-12-30', version: 2 }] },
              following: { todos: [] },
            },
          };
          return { ok: true, status: 200, data: {} };
        }
        return { ok: true, status: 200, data: {} };
      },
    };
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.BriefingDrawer, {
        open: true,
        store: briefingStore,
        initialMode: 'plan',
        onClose() {},
        onOpenMessage() {},
        onPlanChanged: () => { planChangedCount += 1; },
      }));
      await settle();
    });
    const planTab = renderer.root.findAllByType('button').find((b) => treeText(b).includes('规划今天'));
    assert.equal(planTab?.props['aria-selected'], true);
    // F10: BriefingScheduleCard lives strictly in Tab 1 (晨报重点), never Tab 2 (规划今天).
    assert.equal(renderer.root.findAllByProps({ 'data-testid': 'fmail-briefing-schedule-guide' }).length, 0);
    assert.ok(treeText(renderer.root.findByProps({ 'data-testid': 'fmail-briefing-capacity' })).includes('今日已承载 1 / 5'));
    await act(async () => { buttonByText(renderer, '+ 加入今天').props.onClick(); });
    await act(async () => { await settle(); });
    assert.ok(treeText(renderer.root.findByProps({ 'data-testid': 'fmail-briefing-capacity' })).includes('今日已承载 2 / 5'));
    assert.equal(planChangedCount, 1);
    const briefingTab = renderer.root.findAllByType('button').find((b) => treeText(b).includes('晨报重点'));
    await act(async () => { briefingTab.props.onClick(); await settle(); });
    assert.ok(treeText(renderer.root.findByProps({ 'data-testid': 'fmail-briefing-schedule-guide' })).includes('当前环境未开启自动定时时'));
    // Re-open with initialMode='briefing' should reset to 晨报重点.
    await act(async () => {
      renderer.update(React.createElement(ui.BriefingDrawer, {
        open: false,
        store: briefingStore,
        initialMode: 'plan',
        onClose() {},
        onOpenMessage() {},
        onPlanChanged: () => { planChangedCount += 1; },
      }));
      await settle();
    });
    await act(async () => {
      renderer.update(React.createElement(ui.BriefingDrawer, {
        open: true,
        store: briefingStore,
        initialMode: 'briefing',
        onClose() {},
        onOpenMessage() {},
        onPlanChanged: () => { planChangedCount += 1; },
      }));
      await settle();
    });
    assert.equal(renderer.root.findAllByType('button').find((b) => treeText(b).includes('晨报重点'))?.props['aria-selected'], true);
    await act(async () => { renderer.unmount(); renderer = null; });

    // 5. QuickOverlay: hides 0 unread badge and renders IconPaperclip SVG
    const quickSnap = { ...appSnap, quickOverlayOpen: true };
    const quickStore = {
      getSnapshot: () => quickSnap,
      subscribe: () => () => {},
      announce() {},
      setQuickOverlayOpen() {},
      apiFetch: async () => ({
        ok: true, status: 200,
        data: {
          counts: { inboxUnread: 0, unreadClean: 0, priorityUnread: 0, outstandingCommitments: 0, activeJobs: 0 },
          briefingHeadline: null,
          relayBanner: null,
          items: [{ id: 'q1', folderId: '1', subject: '项目周报', from: { name: 'Alice', email: addr('alice') }, receivedAt: '2026-12-30T08:00:00.000Z', isRead: true, hasAttachment: true, priority: 'P2', replied: false, direction: 'inbound' }],
        },
      }),
    };
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.QuickOverlay, { store: quickStore, viewportHeight: 820 }));
      await settle();
    });
    const quickText = treeText(renderer.toJSON());
    assert.equal(quickText.includes('未读 0'), false);
    assert.equal(renderer.root.findAllByProps({ className: 'fmail-quick-metrics' }).length, 0);
    assert.ok(renderer.root.findByProps({ className: 'fmail-quick-attach-icon', role: 'img', 'aria-label': '含附件' }));
    const quickListText = treeText(renderer.root.findByProps({ className: 'fmail-quick-list' }));
    assert.equal(quickListText.includes('附件'), false);
    await act(async () => { renderer.unmount(); renderer = null; });

    // 6. GlobalSearchModal: zero raw syntax leak, shows clean Chinese filter chips and removable token chips
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.GlobalSearchModal, {
        open: true,
        store: quickStore,
        onClose() {},
        onOpenMessage() {},
        onOpenTodos() {},
        onOpenKnowledge() {},
      }));
      await settle();
    });
    const searchText = treeText(renderer.toJSON());
    assert.equal(searchText.includes('p:0'), false);
    assert.equal(searchText.includes('from:'), false);
    assert.equal(searchText.includes('priority:紧急'), false);
    assert.equal(searchText.includes('has:attachment'), false);
    assert.equal(searchText.includes('is:unread'), false);
    assert.ok(searchText.includes('+ 添加条件'));
    await act(async () => { buttonByText(renderer, '未读').props.onClick(); });
    await act(async () => { buttonByText(renderer, '紧急').props.onClick(); });
    await act(async () => { buttonByText(renderer, '重要').props.onClick(); });
    const tokenBar = renderer.root.findByProps({ 'data-testid': 'fmail-search-token-bar' });
    assert.ok(treeText(tokenBar).includes('未读'));
    assert.ok(treeText(tokenBar).includes('重要度：紧急 / 重要'));
    await act(async () => {
      renderer.root.findByProps({ 'aria-label': '移除筛选 未读' }).props.onClick();
      renderer.root.findByProps({ 'aria-label': '移除筛选 重要度：紧急 / 重要' }).props.onClick();
    });
    assert.equal(renderer.root.findAllByProps({ 'data-testid': 'fmail-search-token-bar' }).length, 0);
    await act(async () => { renderer.unmount(); renderer = null; });

    // 7. PriorityRulesPanel (via KnowledgeWorkbench initialSubTab='rules'): manual override guardrail badge
    const rulesStore = {
      getSnapshot: () => appSnap,
      subscribe: () => () => {},
      announce() {},
      apiFetch: async () => ({ ok: true, status: 200, data: { items: [], rules: [], latestReceipt: null } }),
    };
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.KnowledgeWorkbench, {
        store: rulesStore,
        initialSubTab: 'rules',
        onOpenMessage() {},
      }));
      await settle();
    });
    assert.ok(treeText(renderer.root.findByProps({ 'data-testid': 'fmail-rules-manual-guardrail' })).includes('保留用户手动判级，绝不覆盖'));
    await act(async () => { renderer.unmount(); renderer = null; });

    // 8. MailList >50 items: matches App.tsx 50-item selection cap and toggles button label accurately
    const items55 = Array.from({ length: 55 }, (_, i) => ({
      id: `m_${i + 1}`,
      folderId: '1',
      subject: `邮件 ${i + 1}`,
      from: { name: 'Alice', email: addr('alice') },
      toSummary: '',
      snippet: '摘要',
      receivedAt: '2026-12-30T08:00:00.000Z',
      isRead: true,
      hasAttachment: false,
      priority: 'P2',
      triageState: 'open',
      replied: false,
      direction: 'inbound',
    }));
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.MailList, {
        items: items55,
        selectedId: 'm_1',
        loading: false,
        onSelect() {},
        selectedBatchIds: ['m_1'],
        onToggleBatchId() {},
        onSelectAllPage() {},
        onBatchAction() {},
      }));
      await settle();
    });
    assert.ok(buttonByText(renderer, '全选前 50 封'));
    await act(async () => {
      renderer.update(React.createElement(ui.MailList, {
        items: items55,
        selectedId: 'm_1',
        loading: false,
        onSelect() {},
        selectedBatchIds: items55.slice(0, 50).map((it) => it.id),
        onToggleBatchId() {},
        onSelectAllPage() {},
        onBatchAction() {},
      }));
      await settle();
    });
    assert.ok(buttonByText(renderer, '取消全选'));
    await act(async () => { renderer.unmount(); renderer = null; });

    // 9. BriefingDrawer race guard: slower stale preview response must not overwrite newer window
    const pendingPreviews = new Map();
    const raceStore = {
      getSnapshot: () => appSnap,
      subscribe: () => () => {},
      announce() {},
      apiFetch: (path) => {
        if (path === '/today') return Promise.resolve({ ok: true, status: 200, data: planState });
        if (path.startsWith('/briefings?')) return Promise.resolve({ ok: true, status: 200, data: { items: [] } });
        if (path.startsWith('/briefing-preview?sinceHours=')) {
          return new Promise((resolve) => { pendingPreviews.set(path, resolve); });
        }
        return Promise.resolve({ ok: true, status: 200, data: {} });
      },
    };
    const makePreview = (headline, hours) => ({
      ok: true,
      status: 200,
      data: {
        mode: 'live', sinceHours: hours, emptyWindow: false, headline,
        counts: { total: 1, p0: 0, p1: 1, p2: 0 },
        signals: { risk_count: 0, action_create_count: 0, action_relate_count: 0, action_suggest_count: 0, gap_count: 0 },
        promotedP2Risks: [], actions: [],
      },
    });
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.BriefingDrawer, {
        open: true,
        store: raceStore,
        initialMode: 'briefing',
        onClose() {},
        onOpenMessage() {},
      }));
      await settle();
    });
    await act(async () => { buttonByText(renderer, '近 72 小时').props.onClick(); await settle(); });
    await act(async () => {
      pendingPreviews.get('/briefing-preview?sinceHours=72')(makePreview('新 72 小时晨报', 72));
      await settle();
    });
    assert.ok(treeText(renderer.toJSON()).includes('新 72 小时晨报'));
    await act(async () => {
      pendingPreviews.get('/briefing-preview?sinceHours=24')(makePreview('旧 24 小时晨报', 24));
      await settle();
    });
    assert.ok(treeText(renderer.toJSON()).includes('新 72 小时晨报'));
    assert.equal(treeText(renderer.toJSON()).includes('旧 24 小时晨报'), false);
    await act(async () => { renderer.unmount(); renderer = null; });

    // 10. BriefingDrawer plan mode: /today !ok and reject surface visible alert instead of silent empty state
    const planErrStore = (mode) => ({
      getSnapshot: () => appSnap,
      subscribe: () => () => {},
      announce() {},
      apiFetch: async (path) => {
        if (path === '/today') {
          if (mode === 'reject') throw new Error('network down');
          return { ok: false, status: 500, data: null };
        }
        if (path.startsWith('/briefings?')) return { ok: true, status: 200, data: { items: [] } };
        if (path.startsWith('/briefing-preview')) return makePreview('预览晨报', 24);
        return { ok: true, status: 200, data: {} };
      },
    });
    for (const mode of ['http-error', 'reject']) {
      await act(async () => {
        renderer = TestRenderer.create(React.createElement(ui.BriefingDrawer, {
          open: true,
          store: planErrStore(mode),
          initialMode: 'plan',
          onClose() {},
          onOpenMessage() {},
        }));
        await settle();
      });
      assert.ok(treeText(renderer.root.findByProps({ role: 'alert' })).includes('加载今日待规划事项失败'));
      await act(async () => { renderer.unmount(); renderer = null; });
    }

    // 11. App ⌘A select-all/clear keeps state updater pure and announces exactly once per toggle
    const announcements = [];
    const pureAppStore = {
      ...appStore,
      announce(msg) { announcements.push(msg); },
    };
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.App, { store: pureAppStore, panelActive: true }));
      await settle();
    });
    const fireListSelectAll = async () => {
      await act(async () => {
        for (const fn of [...keyListeners]) {
          fn({
            key: 'a',
            metaKey: true,
            ctrlKey: false,
            shiftKey: false,
            altKey: false,
            isComposing: false,
            keyCode: 65,
            target: { tagName: 'DIV', closest: (sel) => (sel === '.fmail-list-col' ? {} : null) },
            preventDefault() {},
          });
        }
        await settle();
      });
    };
    await fireListSelectAll();
    assert.deepEqual(announcements, ['已全选本页 2 封邮件']);
    await fireListSelectAll();
    assert.deepEqual(announcements, ['已全选本页 2 封邮件', '已取消本页全选']);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
  }
});

test('Wave 2 UX (CORP-DSH-DESIGN-046): Todos time-domain/plan/undo/evidence, Knowledge 3-pane/provenance, Today 3-day fallback, Settings cache meter', async () => {
  const docStub = {
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
    querySelector() { return null; },
    createElement() { return { dataset: {}, textContent: '', remove() {} }; },
    head: { appendChild() {} },
  };
  let captured = null;
  const winStub = {
    __ModuleLoader__: { load(def) { captured = def; } },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
    addEventListener() {},
    removeEventListener() {},
    innerWidth: 1280,
    innerHeight: 820,
  };
  vm.runInNewContext(readFileSync(CLIENT_FILE, 'utf8'), {
    window: winStub,
    document: docStub,
    AbortController,
    URLSearchParams,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
  }, { filename: CLIENT_FILE });
  const ui = captured.factory((name) => {
    if (name === 'react') return React;
    throw new Error(`unexpected browser import: ${name}`);
  });
  const settle = async () => {
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
  };
  const treeText = (node) => {
    if (node == null || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(treeText).join('');
    if (node.children !== undefined) return treeText(node.children);
    if (node.props && node.props.children !== undefined) return treeText(node.props.children);
    return '';
  };
  const buttonByText = (renderer, label) => {
    const buttons = renderer.root.findAllByType('button');
    return buttons.find((b) => treeText(b).trim() === label)
      ?? buttons.find((b) => treeText(b).trim().includes(label));
  };
  const cstToday = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
  const shiftDay = (base, delta) => {
    const [y, m, d] = base.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + delta)).toISOString().slice(0, 10);
  };
  const yesterday = shiftDay(cstToday, -1);
  const inTwoDays = shiftDay(cstToday, 2);

  let renderer = null;
  try {
    // 1. TodosPanel: 3 time-domain groups, + 加入今天/移出今天, 1-step done + 15s undo, and evidence drawer
    const todoCalls = [];
    let todoItems = [
      { id: 'td_over', messageId: 'm_src_1', messageSubject: '逾期邮件', messageFolderId: '1', title: '逾期事项', status: 'open', priority: 'high', dueDate: yesterday, lifecycleBucket: 'active', waitingOn: '', plannedFor: null, version: 1 },
      { id: 'td_today', messageId: null, messageSubject: null, messageFolderId: null, title: '今日事项', status: 'open', priority: 'normal', dueDate: cstToday, lifecycleBucket: 'active', waitingOn: '', plannedFor: cstToday, version: 1 },
      { id: 'td_later', messageId: null, messageSubject: null, messageFolderId: null, title: '后续事项', status: 'open', priority: 'low', dueDate: inTwoDays, lifecycleBucket: 'active', waitingOn: '', plannedFor: null, version: 1 },
    ];
    let handoffMsg = null;
    let planChanged = 0;
    const todosStore = {
      apiFetch: async (path, init = {}) => {
        const method = init.method ?? 'GET';
        const body = init.body ? JSON.parse(init.body) : null;
        todoCalls.push({ path, method, body });
        if (path.startsWith('/todos?status=')) return { ok: true, status: 200, data: { items: todoItems } };
        if (path.startsWith('/todos/') && method === 'PATCH') {
          const id = decodeURIComponent(path.slice('/todos/'.length));
          let updated = null;
          todoItems = todoItems.map((it) => {
            if (it.id !== id) return it;
            updated = { ...it, ...body, version: it.version + 1 };
            delete updated.expectedVersion;
            return updated;
          });
          return { ok: true, status: 200, data: updated };
        }
        if (path === '/messages/m_src_1') {
          return {
            ok: true, status: 200,
            data: {
              id: 'm_src_1', folderId: '1', spamState: 'clean', isRead: true,
              from: { name: 'Alice', email: addr('alice') }, to: [], cc: [],
              subject: '逾期原信主题', receivedAt: '2026-12-29T02:00:00.000Z',
              bodyView: { kind: 'text', text: '原邮件正文依据内容' },
            },
          };
        }
        return { ok: true, status: 200, data: {} };
      },
      announce() {},
    };
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.TodosPanel, {
        store: todosStore,
        onOpenMessage() {},
        onPlanChanged: () => { planChanged += 1; },
        onHandoffToChat: (msg) => { handoffMsg = msg; },
      }));
      await settle();
    });
    assert.ok(treeText(renderer.root.findByProps({ 'data-testid': 'fmail-todos-group-overdue' })).includes('逾期事项'));
    assert.ok(treeText(renderer.root.findByProps({ 'data-testid': 'fmail-todos-group-today' })).includes('今日事项'));
    assert.ok(treeText(renderer.root.findByProps({ 'data-testid': 'fmail-todos-group-later' })).includes('后续事项'));
    await act(async () => { buttonByText(renderer, '+ 加入今天').props.onClick(); await settle(); });
    assert.ok(todoCalls.some((c) => c.path === '/todos/td_over' && c.body?.plannedFor === cstToday));
    assert.equal(planChanged >= 1, true);
    await act(async () => { buttonByText(renderer, '依据').props.onClick(); await settle(); });
    const drawer = renderer.root.findByProps({ 'data-testid': 'fmail-todo-evidence-drawer' });
    assert.ok(treeText(drawer).includes('逾期原信主题'));
    assert.ok(treeText(drawer).includes('原邮件正文依据内容'));
    await act(async () => { buttonByText(renderer, '小原').props.onClick(); });
    assert.equal(handoffMsg?.id, 'm_src_1');
    await act(async () => { buttonByText(renderer, '完成').props.onClick(); await settle(); });
    assert.ok(treeText(renderer.root.findByProps({ 'data-testid': 'fmail-todo-undo-bar' })).includes('撤销（15 秒）'));
    await act(async () => { buttonByText(renderer, '撤销（15 秒）').props.onClick(); await settle(); });
    assert.ok(todoCalls.some((c) => c.method === 'PATCH' && c.body?.status === 'open'));
    assert.equal(renderer.root.findAllByProps({ 'data-testid': 'fmail-todo-undo-bar' }).length, 0);
    await act(async () => { renderer.unmount(); renderer = null; });

    // 2. KnowledgeWorkbench: single left kind rail (no duplicate dropdown), collapsed create form, 3-pane detail & provenance
    let kbHandoff = null;
    const kbStore = {
      apiFetch: async (path) => {
        if (path === '/knowledge') {
          return {
            ok: true, status: 200,
            data: {
              items: [
                { id: 'kc_1', kind: 'decision', title: '发布门禁决议', summary: '统一使用静态检查', tags: ['发布'], sourceMessageId: 'm_kb_1', sourceFolderId: '1', status: 'confirmed', version: 3 },
                { id: 'kc_2', kind: 'fact', title: '存储配额事实', summary: '本地上限 2 GB', tags: ['缓存'], status: 'draft', version: 1 },
              ],
            },
          };
        }
        if (path === '/messages/m_kb_1') {
          return {
            ok: true, status: 200,
            data: {
              id: 'm_kb_1', folderId: '1', spamState: 'clean', isRead: true,
              from: { name: 'Bob', email: addr('bob') }, to: [], cc: [],
              subject: '决议邮件', receivedAt: '2026-12-28T03:00:00.000Z',
              bodyView: { kind: 'text', text: '溯源正文段落' },
            },
          };
        }
        return { ok: true, status: 200, data: {} };
      },
      announce() {},
    };
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.KnowledgeWorkbench, {
        store: kbStore,
        onOpenMessage() {},
        onHandoffToChat: (msg) => { kbHandoff = msg; },
      }));
      await settle();
    });
    assert.equal(renderer.root.findAllByProps({ 'aria-label': '筛选知识类型' }).length, 0);
    assert.equal(renderer.root.findAllByProps({ 'data-testid': 'fmail-kb-create-form' }).length, 0);
    assert.ok(treeText(renderer.root.findByProps({ 'data-testid': 'fmail-knowledge-detail' })).includes('发布门禁决议'));
    await act(async () => { buttonByText(renderer, '展开原信溯源').props.onClick(); await settle(); });
    assert.ok(treeText(renderer.root.findByProps({ 'data-testid': 'fmail-knowledge-provenance' })).includes('溯源正文段落'));
    const provAside = renderer.root.findByProps({ 'data-testid': 'fmail-knowledge-provenance' });
    await act(async () => { provAside.findAllByType('button').find((b) => treeText(b).includes('小原')).props.onClick(); });
    assert.equal(kbHandoff?.id, 'm_kb_1');
    const rail = renderer.root.findByProps({ 'data-testid': 'fmail-knowledge-kind-rail' });
    await act(async () => { rail.findAllByType('button').find((b) => treeText(b).includes('事实')).props.onClick(); });
    assert.ok(treeText(renderer.root.findByProps({ 'data-testid': 'fmail-knowledge-detail' })).includes('存储配额事实'));
    await act(async () => { buttonByText(renderer, '新建知识卡片').props.onClick(); });
    assert.ok(renderer.root.findByProps({ 'data-testid': 'fmail-kb-create-form' }));
    await act(async () => { renderer.unmount(); renderer = null; });

    // 3. TodayWorkbench: 未来 3 天临期 collapsible fallback + + 加入今天
    const fallbackCalls = [];
    const todayFallbackStore = {
      apiFetch: async (path, init = {}) => {
        if (init.method === 'PATCH') fallbackCalls.push({ path, body: JSON.parse(init.body) });
        if (path === '/today') {
          return {
            ok: true, status: 200,
            data: {
              generatedAt: '2026-12-30T08:00:00.000Z',
              todayDate: cstToday,
              counts: { inboxUnread: 0, unreadClean: 0, snoozedCount: 0, openTodoCount: 1, waitingTodoCount: 0, followingTodoCount: 1, todayTodoCount: 0, pendingSends: 0, outstandingCommitments: 0 },
              focusMessages: [], pendingConfirmations: [], outstandingCommitments: [],
              views: {
                today: { focusMessages: [], todos: [], urgentCommitments: [], pendingConfirmations: [] },
                waiting: { todos: [], commitments: [] },
                following: { todos: [{ id: 'td_3d', messageId: null, messageSubject: null, messageFolderId: null, title: '后天截止项', status: 'open', priority: 'normal', dueDate: inTwoDays, lifecycleBucket: 'active', waitingOn: '', plannedFor: null, version: 1 }] },
              },
              latestRecalcReceipt: null,
              briefingSummary: { headline: '', emptyWindow: true },
            },
          };
        }
        return { ok: true, status: 200, data: {} };
      },
      announce() {},
    };
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.TodayWorkbench, {
        store: todayFallbackStore,
        onOpenMessage() {},
        onOpenBriefing() {},
        onOpenTodos() {},
      }));
      await settle();
    });
    const fallbackEl = renderer.root.findByProps({ 'data-testid': 'fmail-today-fallback-due3d' });
    assert.ok(treeText(fallbackEl).includes('未来 3 天临期（1）'));
    assert.ok(treeText(fallbackEl).includes('后天截止项'));
    await act(async () => { buttonByText(renderer, '+ 加入今天').props.onClick(); await settle(); });
    assert.ok(fallbackCalls.some((c) => c.path === '/todos/td_3d' && c.body?.plannedFor === cstToday));
    await act(async () => { renderer.unmount(); renderer = null; });

    // 4. Settings: cache capacity meter ok (<80%) and warn (>=80%)
    for (const [usedBytes, expectedTone, expectedPct] of [[256 * 1024 * 1024, 'ok', '13%'], [1800 * 1024 * 1024, 'warn', '88%']]) {
      const settingsStore = {
        getSnapshot: () => ({
          initialized: true, iamDenied: false, loading: false, syncBusy: false,
          bootstrap: {
            pluginVersion: '0.3.2', auth: { state: 'connected', accountEmail: addr('user'), capabilities: {} },
            settings: { syncIntervalSec: 300, oabSyncIntervalSec: 86400, undoDelayMs: 4500, autoDownloadMaxBytes: 50 * 1024 * 1024, internalDomains: [], trustedImageSenders: [] },
            legacyConflict: { detected: false },
          },
        }),
        subscribe: () => () => {},
        refreshBootstrap: async () => {},
        announce() {},
        apiFetch: async (path) => {
          if (path === '/settings') return { ok: true, status: 200, data: { syncIntervalSec: 300, oabSyncIntervalSec: 86400, undoDelayMs: 4500, autoDownloadMaxBytes: 50 * 1024 * 1024, internalDomains: [], trustedImageSenders: [] } };
          if (path === '/protected-recipients') return { ok: true, status: 200, data: { status: 'ready', version: 1, recipients: [], available: true } };
          if (path === '/contact-bindings') return { ok: true, status: 200, data: { bindings: [] } };
          if (path === '/attachments/cache/stats') return { ok: true, status: 200, data: { readyCount: 2, usedBytes, quotaBytes: 2 * 1024 * 1024 * 1024, protectedCount: 0 } };
          return { ok: true, status: 200, data: {} };
        },
      };
      await act(async () => {
        renderer = TestRenderer.create(React.createElement(ui.Settings, { store: settingsStore }));
        await settle();
      });
      const meter = renderer.root.findByProps({ 'data-testid': 'fmail-settings-cache-meter' });
      assert.equal(meter.props['data-tone'], expectedTone);
      assert.ok(treeText(meter).includes(expectedPct));
      await act(async () => { renderer.unmount(); renderer = null; });
    }

    // 4b. Default unlimited cache quota (quotaBytes: 0) shows 不限配额 without / 2 GB bar and keeps manual clear enabled
    {
      const unlimitedStore = {
        getSnapshot: () => ({
          initialized: true, iamDenied: false, loading: false, syncBusy: false,
          bootstrap: {
            pluginVersion: '0.3.2', auth: { state: 'connected', accountEmail: addr('user'), capabilities: {} },
            settings: { syncIntervalSec: 300, oabSyncIntervalSec: 86400, undoDelayMs: 4500, autoDownloadMaxBytes: 50 * 1024 * 1024, internalDomains: [], trustedImageSenders: [] },
            legacyConflict: { detected: false },
          },
        }),
        subscribe: () => () => {},
        refreshBootstrap: async () => {},
        announce() {},
        apiFetch: async (path) => {
          if (path === '/settings') return { ok: true, status: 200, data: { syncIntervalSec: 300, oabSyncIntervalSec: 86400, undoDelayMs: 4500, autoDownloadMaxBytes: 50 * 1024 * 1024, internalDomains: [], trustedImageSenders: [] } };
          if (path === '/protected-recipients') return { ok: true, status: 200, data: { status: 'ready', version: 1, recipients: [], available: true } };
          if (path === '/contact-bindings') return { ok: true, status: 200, data: { bindings: [] } };
          if (path === '/attachments/cache/stats') return { ok: true, status: 200, data: { readyCount: 3, usedBytes: 245760, quotaBytes: 0, protectedCount: 1 } };
          return { ok: true, status: 200, data: {} };
        },
      };
      await act(async () => {
        renderer = TestRenderer.create(React.createElement(ui.Settings, { store: unlimitedStore }));
        await settle();
      });
      const meter = renderer.root.findByProps({ 'data-testid': 'fmail-settings-cache-meter' });
      assert.equal(meter.props['data-unlimited'], 'true');
      assert.equal(meter.props['data-tone'], 'ok');
      const meterText = treeText(meter);
      assert.ok(meterText.includes('不限配额'), `expected 不限配额 in ${meterText}`);
      assert.ok(!meterText.includes('/ 2 GB') && !meterText.includes('%'), `unexpected quota bar text: ${meterText}`);
      const allText = treeText(renderer.root);
      assert.ok(allText.includes('不限配额'));
      assert.ok(!allText.includes('/ 2 GB'));
      const clearBtn = buttonByText(renderer, '清理本地附件');
      assert.equal(clearBtn.props.disabled, false);
      await act(async () => { renderer.unmount(); renderer = null; });
    }

    // 5. KnowledgeWorkbench P6 single-flight: repeated confirm click while in flight sends only 1 POST
    let confirmCalls = 0;
    let resolveConfirm = null;
    const kbSingleFlightStore = {
      apiFetch: (path, init = {}) => {
        if (path === '/knowledge') {
          return Promise.resolve({
            ok: true, status: 200,
            data: {
              items: [{
                id: 'kc_sf', kind: 'summary', title: '单飞测试卡', summary: '内容',
                tags: [], sourceMessageId: null, sourceFolderId: null, status: 'draft', version: 1,
              }],
            },
          });
        }
        if (path === '/knowledge/kc_sf/confirm' && init.method === 'POST') {
          confirmCalls += 1;
          return new Promise((resolve) => { resolveConfirm = resolve; });
        }
        return Promise.resolve({ ok: true, status: 200, data: {} });
      },
      announce() {},
    };
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.KnowledgeWorkbench, { store: kbSingleFlightStore }));
      await settle();
    });
    const confirmBtn = buttonByText(renderer, '确认');
    await act(async () => {
      confirmBtn.props.onClick();
      confirmBtn.props.onClick();
    });
    assert.equal(confirmCalls, 1);
    await act(async () => {
      resolveConfirm({ ok: true, status: 200, data: {} });
      await settle();
    });
    await act(async () => { renderer.unmount(); renderer = null; });

    // 6. TodosPanel race guard: slower stale open list must not overwrite newer done list
    const pendingTodos = new Map();
    const todoRaceStore = {
      apiFetch: (path) => {
        if (path.startsWith('/todos?status=')) {
          return new Promise((resolve) => { pendingTodos.set(path, resolve); });
        }
        return Promise.resolve({ ok: true, status: 200, data: {} });
      },
      announce() {},
    };
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.TodosPanel, { store: todoRaceStore }));
      await settle();
    });
    await act(async () => { buttonByText(renderer, '已完成').props.onClick(); await settle(); });
    await act(async () => {
      pendingTodos.get('/todos?status=done')({
        ok: true, status: 200,
        data: { items: [{ id: 'td_done', messageId: null, messageSubject: null, messageFolderId: null, title: '新已完成项', status: 'done', priority: 'normal', dueDate: null, lifecycleBucket: 'active', waitingOn: '', plannedFor: null, version: 2 }] },
      });
      await settle();
    });
    assert.ok(treeText(renderer.toJSON()).includes('新已完成项'));
    await act(async () => {
      pendingTodos.get('/todos?status=open')({
        ok: true, status: 200,
        data: { items: [{ id: 'td_old', messageId: null, messageSubject: null, messageFolderId: null, title: '旧待办项', status: 'open', priority: 'normal', dueDate: null, lifecycleBucket: 'active', waitingOn: '', plannedFor: null, version: 1 }] },
      });
      await settle();
    });
    assert.ok(treeText(renderer.toJSON()).includes('新已完成项'));
    assert.equal(treeText(renderer.toJSON()).includes('旧待办项'), false);
    await act(async () => { renderer.unmount(); renderer = null; });

    // 7. TodosPanel deleting the todo currently inside the 15s undo bar dismisses the bar immediately
    let undoDeleteItems = [
      { id: 'td_u', messageId: null, messageSubject: null, messageFolderId: null, title: '可删撤销项', status: 'open', priority: 'normal', dueDate: cstToday, lifecycleBucket: 'active', waitingOn: '', plannedFor: null, version: 1 },
    ];
    const todoUndoDelStore = {
      apiFetch: async (path, init = {}) => {
        if (path.startsWith('/todos?status=')) return { ok: true, status: 200, data: { items: undoDeleteItems } };
        if (path === '/todos/td_u' && init.method === 'PATCH') {
          undoDeleteItems = [{ ...undoDeleteItems[0], status: 'done', version: 2 }];
          return { ok: true, status: 200, data: undoDeleteItems[0] };
        }
        if (path === '/todos/td_u' && init.method === 'DELETE') {
          undoDeleteItems = [];
          return { ok: true, status: 200, data: { deleted: true } };
        }
        return { ok: true, status: 200, data: {} };
      },
      announce() {},
    };
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.TodosPanel, { store: todoUndoDelStore }));
      await settle();
    });
    await act(async () => { buttonByText(renderer, '完成').props.onClick(); await settle(); });
    assert.ok(renderer.root.findByProps({ 'data-testid': 'fmail-todo-undo-bar' }));
    await act(async () => { buttonByText(renderer, '删除').props.onClick(); });
    await act(async () => { buttonByText(renderer, '确认删除').props.onClick(); await settle(); });
    assert.equal(renderer.root.findAllByProps({ 'data-testid': 'fmail-todo-undo-bar' }).length, 0);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
  }
});

test('Wave 3 UX: Reader context strip & quick reply draft, GlobalSearch preview & handoff, Today unread fallback, Rules drag reorder, Templates split preview', async () => {
  const vm = await import('node:vm');
  let registered = null;
  const loader = { load: (entry) => { registered = entry; } };
  const fakeWindow = {
    __ModuleLoader__: loader,
    addEventListener() {},
    removeEventListener() {},
    setTimeout,
    clearTimeout,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  };
  const ctx = {
    window: fakeWindow,
    document: {
      createElement: () => ({ setAttribute() {}, appendChild() {}, remove() {}, style: {} }),
      head: { appendChild() {} },
      body: { dataset: {}, getAttribute: () => null },
      addEventListener() {},
      removeEventListener() {},
      activeElement: null,
    },
    navigator: { clipboard: { writeText: async () => {} } },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    URL,
    URLSearchParams,
    console,
  };
  vm.runInNewContext(readFileSync(CLIENT_FILE, 'utf8'), ctx);
  const ui = registered.factory((id) => {
    if (id === 'react') return React;
    if (id === 'react/jsx-runtime') return jsxRuntime;
    return {};
  });
  const treeText = (node) => {
    if (node == null || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(treeText).join('');
    const children = node.children ?? node.props?.children;
    return treeText(children);
  };
  const buttonByText = (root, text) => {
    const btns = root.root.findAllByType('button');
    return btns.find((b) => treeText(b).trim() === text)
      ?? btns.find((b) => treeText(b).includes(text));
  };
  const settle = () => new Promise((r) => setTimeout(r, 25));

  let renderer;
  try {
    // 1. Reader: unified 小原 (with Scheme C tooltip), unified context strip, safe quick-reply draft bar, hidden on spam/readOnly
    const quickReplies = [];
    const baseMsg = {
      id: 'm_w3_1', folderId: '1', spamState: 'clean', isRead: false,
      from: { name: 'Carol', email: addr('carol') },
      to: [{ name: 'Owner', email: addr('owner') }], cc: [],
      subject: '需求确认', receivedAt: '2026-12-30T08:00:00.000Z',
      bodyView: { kind: 'text', text: '请确认方案范围。' },
      attachments: [],
    };
    const renderReader = (props) => TestRenderer.create(React.createElement(ui.Reader, {
      message: baseMsg,
      loading: false,
      onBack() {},
      onReply() {},
      onHandoffToChat() {},
      briefingInsight: { available: true, reportDate: '2026-12-30', batchSeq: 1, level: 'P1', hasRisk: false, hasGap: true, summary: '需补充接口说明' },
      entities: [{ kind: 'dop_req', value: 'REQ-1001' }],
      peerAvailability: { dop: true, gitee: false },
      onQuickReplyDraft: async (msg, text) => { quickReplies.push({ id: msg.id, text }); },
      ...props,
    }));
    await act(async () => { renderer = renderReader({}); await settle(); });
    const readerAiBtn = buttonByText(renderer, '小原');
    assert.ok(readerAiBtn);
    assert.equal(readerAiBtn.props.title, '问小原 · 总结或拟稿');
    assert.equal(treeText(renderer.toJSON()).includes('交给小原'), false);
    const strip = renderer.root.findByProps({ 'data-testid': 'fmail-reader-context-strip' });
    assert.ok(strip.findByProps({ 'data-testid': 'fmail-reader-insight-card' }));
    assert.ok(strip.findByProps({ 'data-testid': 'fmail-entity-shelf' }));
    const qrInput = renderer.root.findByProps({ 'aria-label': '快速回复草稿输入' });
    await act(async () => { qrInput.props.onChange({ target: { value: '收到，下午确认。' } }); });
    await act(async () => {
      renderer.root.findByProps({ 'data-testid': 'fmail-quick-reply-bar' }).props.onSubmit({ preventDefault() {} });
      await settle();
    });
    assert.deepEqual(quickReplies, [{ id: 'm_w3_1', text: '收到，下午确认。' }]);
    assert.equal(renderer.root.findByProps({ 'aria-label': '快速回复草稿输入' }).props.value, '');
    await act(async () => { renderer.unmount(); renderer = null; });

    // Reader keeps input text when onQuickReplyDraft returns false (e.g., compose busy or API error)
    await act(async () => { renderer = renderReader({ onQuickReplyDraft: async () => false }); await settle(); });
    await act(async () => { renderer.root.findByProps({ 'aria-label': '快速回复草稿输入' }).props.onChange({ target: { value: '保留未创建成功的草稿' } }); });
    await act(async () => {
      renderer.root.findByProps({ 'data-testid': 'fmail-quick-reply-bar' }).props.onSubmit({ preventDefault() {} });
      await settle();
    });
    assert.equal(renderer.root.findByProps({ 'aria-label': '快速回复草稿输入' }).props.value, '保留未创建成功的草稿');
    await act(async () => { renderer.unmount(); renderer = null; });

    await act(async () => { renderer = renderReader({ readOnly: true }); await settle(); });
    assert.equal(renderer.root.findAllByProps({ 'data-testid': 'fmail-quick-reply-bar' }).length, 0);
    await act(async () => { renderer.unmount(); renderer = null; });

    await act(async () => { renderer = renderReader({ message: { ...baseMsg, spamState: 'spam' } }); await settle(); });
    assert.equal(renderer.root.findAllByProps({ 'data-testid': 'fmail-quick-reply-bar' }).length, 0);
    await act(async () => { renderer.unmount(); renderer = null; });

    // 2. GlobalSearchModal: split preview + 小原 fetches detail and closes modal
    let searchHandoff = null;
    let searchClosed = false;
    const searchStore = {
      apiFetch: async (path) => {
        if (path.startsWith('/search?')) {
          return {
            ok: true, status: 200,
            data: {
              engine: 'fts',
              mail: [{ id: 'm_gs_1', folderId: '1', subject: '审批通知', from: { name: 'Dana', email: addr('dana') }, snippet: '请于今日完成审批', priority: 'P1', hasAttachment: true, direction: 'inbound', receivedAt: '2026-12-30T08:00:00.000Z' }],
              todos: [],
              knowledge: [],
            },
          };
        }
        if (path === '/messages/m_gs_1') {
          return {
            ok: true, status: 200,
            data: { ...baseMsg, id: 'm_gs_1', subject: '审批通知' },
          };
        }
        return { ok: true, status: 200, data: {} };
      },
      announce() {},
    };
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.GlobalSearchModal, {
        open: true,
        store: searchStore,
        initialQuery: '审批',
        onClose: () => { searchClosed = true; },
        onOpenMessage() {},
        onOpenTodos() {},
        onOpenKnowledge() {},
        onHandoffToChat: (msg) => { searchHandoff = msg; },
      }));
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 260));
    });
    const previewPane = renderer.root.findByProps({ 'data-testid': 'fmail-search-preview' });
    assert.ok(treeText(previewPane).includes('请于今日完成审批'));
    await act(async () => { buttonByText(renderer, '小原').props.onClick(); await settle(); });
    assert.equal(searchHandoff?.id, 'm_gs_1');
    assert.equal(searchClosed, true);
    await act(async () => { renderer.unmount(); renderer = null; });

    // GlobalSearchModal blocks handoff when detail returns non-clean spamState
    let spamHandoff = null;
    const spamSearchStore = {
      apiFetch: async (path) => {
        if (path.startsWith('/search?')) {
          return {
            ok: true, status: 200,
            data: {
              engine: 'fts',
              mail: [{ id: 'm_gs_spam', folderId: '1', subject: '疑似垃圾', from: { name: 'X', email: addr('x') }, snippet: '异常', priority: 'P2', hasAttachment: false, direction: 'inbound', receivedAt: '2026-12-30T08:00:00.000Z' }],
              todos: [],
              knowledge: [],
            },
          };
        }
        if (path === '/messages/m_gs_spam') {
          return { ok: true, status: 200, data: { ...baseMsg, id: 'm_gs_spam', spamState: 'spam' } };
        }
        return { ok: true, status: 200, data: {} };
      },
      announce() {},
    };
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.GlobalSearchModal, {
        open: true,
        store: spamSearchStore,
        initialQuery: '异常',
        onClose() {},
        onOpenMessage() {},
        onOpenTodos() {},
        onOpenKnowledge() {},
        onHandoffToChat: (msg) => { spamHandoff = msg; },
      }));
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 260)); });
    await act(async () => { buttonByText(renderer, '小原').props.onClick(); await settle(); });
    assert.equal(spamHandoff, null);
    assert.ok(treeText(renderer.root.findByProps({ role: 'alert' })).includes('不可发送给小原'));
    await act(async () => { renderer.unmount(); renderer = null; });

    // 3. TodayWorkbench: focus message 小原 + collapsible 今日待阅来信
    let todayHandoff = null;
    const todayStore = {
      apiFetch: async (path) => {
        if (path === '/today') {
          return {
            ok: true, status: 200,
            data: {
              generatedAt: '2026-12-30T08:00:00.000Z',
              todayDate: '2026-12-30',
              counts: { inboxUnread: 2, unreadClean: 2, snoozedCount: 0, openTodoCount: 0, waitingTodoCount: 0, followingTodoCount: 0, todayTodoCount: 0, pendingSends: 0, outstandingCommitments: 0 },
              focusMessages: [{ id: 'm_foc_1', folderId: '1', subject: '紧急审批', from: { name: 'Eve', email: addr('eve') }, snippet: '重点内容', receivedAt: '2026-12-30T07:00:00.000Z', isRead: false, priority: 'P0' }],
              todayUnreadMessages: [{ id: 'm_unr_1', folderId: '1', subject: '待阅周报', from: { name: 'Frank', email: addr('frank') }, snippet: '周报摘要', receivedAt: '2026-12-30T06:00:00.000Z', isRead: false, priority: 'P2' }],
              pendingConfirmations: [], outstandingCommitments: [],
              views: {
                today: {
                  focusMessages: [{ id: 'm_foc_1', folderId: '1', subject: '紧急审批', from: { name: 'Eve', email: addr('eve') }, snippet: '重点内容', receivedAt: '2026-12-30T07:00:00.000Z', isRead: false, priority: 'P0' }],
                  unreadFallback: [{ id: 'm_unr_1', folderId: '1', subject: '待阅周报', from: { name: 'Frank', email: addr('frank') }, snippet: '周报摘要', receivedAt: '2026-12-30T06:00:00.000Z', isRead: false, priority: 'P2' }],
                  todos: [], urgentCommitments: [], pendingConfirmations: [],
                },
                waiting: { todos: [], commitments: [] },
                following: { todos: [] },
              },
              latestRecalcReceipt: null,
              briefingSummary: { headline: '', emptyWindow: true },
            },
          };
        }
        if (path === '/messages/m_foc_1') {
          return { ok: true, status: 200, data: { ...baseMsg, id: 'm_foc_1', subject: '紧急审批' } };
        }
        return { ok: true, status: 200, data: {} };
      },
      announce() {},
    };
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.TodayWorkbench, {
        store: todayStore,
        onOpenMessage() {},
        onOpenBriefing() {},
        onOpenTodos() {},
        onHandoffToChat: (msg) => { todayHandoff = msg; },
      }));
      await settle();
    });
    const unreadFallbackEl = renderer.root.findByProps({ 'data-testid': 'fmail-today-fallback-unread' });
    assert.ok(treeText(unreadFallbackEl).includes('收件箱待阅来信（1）'));
    assert.ok(treeText(unreadFallbackEl).includes('待阅周报'));
    await act(async () => { buttonByText(renderer, '小原').props.onClick(); await settle(); });
    assert.equal(todayHandoff?.id, 'm_foc_1');
    await act(async () => { renderer.unmount(); renderer = null; });

    // 4. PriorityRulesPanel (via KnowledgeWorkbench initialSubTab='rules'): same-group drag reorder calls /priority-rules/reorder; cross-group drop is ignored
    const reorderCalls = [];
    const rulesStore = {
      apiFetch: async (path, init = {}) => {
        if (path === '/knowledge') return { ok: true, status: 200, data: { items: [] } };
        if (path === '/priority-rules/reorder') reorderCalls.push(JSON.parse(init.body));
        if (path === '/priority-rules') {
          return {
            ok: true, status: 200,
            data: {
              rules: [
                { id: 'rf_1', label: '固定规则A', mode: 'fixed', targetPriority: 'P0', enabled: true, ordinal: 1, match: { fromDomains: ['corp.example'], fromEmails: [], subjectKeywords: [], toOnly: true } },
                { id: 'rw_1', label: '关注规则1', mode: 'watch', targetPriority: 'P1', enabled: true, ordinal: 1, match: { fromDomains: ['corp.example'], fromEmails: [], subjectKeywords: [], toOnly: false } },
                { id: 'rw_2', label: '关注规则2', mode: 'watch', targetPriority: 'P1', enabled: true, ordinal: 2, match: { fromDomains: [], fromEmails: [], subjectKeywords: ['周报'], toOnly: false } },
              ],
              latestReceipt: null,
            },
          };
        }
        return { ok: true, status: 200, data: {} };
      },
      announce() {},
    };
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.KnowledgeWorkbench, { store: rulesStore, initialSubTab: 'rules', onOpenMessage() {} }));
      await settle();
    });
    const ruleItems = renderer.root.findAllByType('li').filter((li) => li.props.draggable === true);
    const fixedItem = ruleItems.find((li) => treeText(li).includes('固定规则A'));
    const watch1 = ruleItems.find((li) => treeText(li).includes('关注规则1'));
    const watch2 = ruleItems.find((li) => treeText(li).includes('关注规则2'));
    // Cross-group drop ignored
    await act(async () => {
      fixedItem.props.onDragStart({ dataTransfer: { setData() {} } });
    });
    await act(async () => {
      watch1.props.onDrop({ preventDefault() {}, dataTransfer: { getData: () => 'rf_1' } });
      await settle();
    });
    assert.equal(reorderCalls.length, 0);
    // Same-group drop triggers reorder
    await act(async () => {
      watch2.props.onDragStart({ dataTransfer: { setData() {} } });
    });
    await act(async () => {
      watch1.props.onDrop({ preventDefault() {}, dataTransfer: { getData: () => 'rw_2' } });
      await settle();
    });
    assert.deepEqual(reorderCalls, [{ mode: 'watch', orderedIds: ['rw_2', 'rw_1'] }]);
    await act(async () => { renderer.unmount(); renderer = null; });

    // 5. TemplatesPanel: split live preview updates with subjectPrefix & {{date}} / {{sender}}
    const tplStore = {
      getSnapshot: () => ({ bootstrap: { auth: { email: addr('owner') } } }),
      apiFetch: async (path) => {
        if (path === '/templates') return { ok: true, status: 200, data: { builtin: [], custom: [] } };
        return { ok: true, status: 200, data: {} };
      },
      announce() {},
    };
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.TemplatesPanel, { store: tplStore }));
      await settle();
    });
    assert.ok(treeText(renderer.root.findByProps({ 'data-testid': 'fmail-tpl-live-preview' })).includes('实时预览替换效果'));
    await act(async () => {
      buttonByText(renderer, '{{主题}}').props.onClick();
    });
    assert.ok(renderer.root.findByProps({ 'aria-label': '模板正文' }).props.value.includes('{{主题}}'));
    await act(async () => {
      renderer.root.findByProps({ 'aria-label': '主题前缀' }).props.onChange({ target: { value: '【周报】' } });
      renderer.root.findByProps({ 'aria-label': '模板正文' }).props.onChange({ target: { value: '日期 {{日期}}，来自 {{发件人}}，主题 {{主题}}' } });
    });
    const livePreviewText = treeText(renderer.root.findByProps({ 'data-testid': 'fmail-tpl-live-preview' }));
    assert.ok(livePreviewText.includes('主题前缀：【周报】'));
    assert.ok(livePreviewText.includes(addr('owner')));
    assert.equal(livePreviewText.includes('{{日期}}'), false);
    assert.equal(livePreviewText.includes('{{发件人}}'), false);
    assert.equal(livePreviewText.includes('{{主题}}'), false);
    await act(async () => { renderer.unmount(); renderer = null; });

    // 6. GlobalSearchModal: rejected search surfaces visible error alert without unhandled rejection
    const rejectSearchStore = {
      apiFetch: async (path) => {
        if (path.startsWith('/search?')) throw new Error('search network failure');
        return { ok: true, status: 200, data: {} };
      },
      announce() {},
    };
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.GlobalSearchModal, {
        open: true,
        store: rejectSearchStore,
        initialQuery: '故障',
        onClose() {},
        onOpenMessage() {},
        onOpenTodos() {},
        onOpenKnowledge() {},
      }));
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 260)); });
    assert.ok(treeText(renderer.root.findByProps({ role: 'alert' })).includes('全局检索失败，请稍后重试'));
    await act(async () => { renderer.unmount(); renderer = null; });

    // 7. PriorityRulesPanel: rejected drag reorder surfaces error and restores interactive state
    const rejectReorderStore = {
      apiFetch: async (path) => {
        if (path === '/knowledge') return { ok: true, status: 200, data: { items: [] } };
        if (path === '/priority-rules/reorder') throw new Error('reorder network failure');
        if (path === '/priority-rules') {
          return {
            ok: true, status: 200,
            data: {
              rules: [
                { id: 'rw_a', label: '关注A', mode: 'watch', targetPriority: 'P1', enabled: true, ordinal: 1, match: { fromDomains: ['corp.example'], fromEmails: [], subjectKeywords: [], toOnly: false } },
                { id: 'rw_b', label: '关注B', mode: 'watch', targetPriority: 'P1', enabled: true, ordinal: 2, match: { fromDomains: [], fromEmails: [], subjectKeywords: ['日报'], toOnly: false } },
              ],
              latestReceipt: null,
            },
          };
        }
        return { ok: true, status: 200, data: {} };
      },
      announce() {},
    };
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.KnowledgeWorkbench, { store: rejectReorderStore, initialSubTab: 'rules', onOpenMessage() {} }));
      await settle();
    });
    const dragItems = renderer.root.findAllByType('li').filter((li) => li.props.draggable === true);
    const itemA = dragItems.find((li) => treeText(li).includes('关注A'));
    const itemB = dragItems.find((li) => treeText(li).includes('关注B'));
    await act(async () => { itemB.props.onDragStart({ dataTransfer: { setData() {} } }); });
    await act(async () => {
      itemA.props.onDrop({ preventDefault() {}, dataTransfer: { getData: () => 'rw_b' } });
      await settle();
    });
    assert.ok(treeText(renderer.root.findByProps({ role: 'alert' })).includes('调整规则顺序失败，请稍后重试'));
    const afterDragItems = renderer.root.findAllByType('li').filter((li) => li.props.draggable === true);
    assert.equal(afterDragItems.length, 2);
    await act(async () => { renderer.unmount(); renderer = null; });
  } finally {
    if (renderer) await act(async () => renderer.unmount());
  }
});

test('Wave 4 UX: KnowledgeWorkbench mutually-exclusive revision diff & provenance drawers + single-version empty guidance', async () => {
  const vm = await import('node:vm');
  let registered = null;
  const loader = { load: (entry) => { registered = entry; } };
  const fakeWindow = {
    __ModuleLoader__: loader,
    addEventListener() {},
    removeEventListener() {},
    setTimeout,
    clearTimeout,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  };
  const ctx = {
    window: fakeWindow,
    document: {
      createElement: () => ({ setAttribute() {}, appendChild() {}, remove() {}, style: {} }),
      head: { appendChild() {} },
      body: { dataset: {}, getAttribute: () => null },
      addEventListener() {},
      removeEventListener() {},
      activeElement: null,
    },
    navigator: { clipboard: { writeText: async () => {} } },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    URL,
    URLSearchParams,
    console,
  };
  vm.runInNewContext(readFileSync(CLIENT_FILE, 'utf8'), ctx);
  const ui = registered.factory((id) => {
    if (id === 'react') return React;
    if (id === 'react/jsx-runtime') return jsxRuntime;
    return {};
  });
  const treeText = (node) => {
    if (node == null || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(treeText).join('');
    const children = node.children ?? node.props?.children;
    return treeText(children);
  };
  const buttonByText = (root, text) => {
    const btns = root.root.findAllByType('button');
    return btns.find((b) => treeText(b).trim() === text)
      ?? btns.find((b) => treeText(b).includes(text));
  };
  const settle = () => new Promise((r) => setTimeout(r, 25));

  const kbStore = {
    apiFetch: async (path) => {
      if (path === '/knowledge') {
        return {
          ok: true, status: 200,
          data: {
            items: [
              { id: 'kc_hist', kind: 'decision', title: '发布门禁决议', summary: '第一行保留\n第三行新增\n第四行确认', tags: ['发布'], sourceMessageId: 'm_hist_src', sourceFolderId: '1', status: 'confirmed', version: 3 },
              { id: 'kc_single', kind: 'fact', title: '单版本卡片', summary: '仅有一条快照', tags: [], sourceMessageId: null, status: 'draft', version: 1 },
            ],
          },
        };
      }
      if (path === '/knowledge/kc_hist/revisions') {
        return {
          ok: true, status: 200,
          data: {
            cardId: 'kc_hist',
            currentVersion: 3,
            revisions: [
              { version: 3, kind: 'decision', title: '发布门禁决议', summary: '第一行保留\n第三行新增\n第四行确认', tags: ['发布'], status: 'confirmed', changeAction: 'confirm', createdAt: '2026-12-30T10:00:00.000Z' },
              { version: 2, kind: 'decision', title: '发布门禁决议', summary: '第一行保留\n第二行旧内容', tags: ['发布'], status: 'draft', changeAction: 'update', createdAt: '2026-12-30T09:00:00.000Z' },
              { version: 1, kind: 'summary', title: '旧标题', summary: '最初草稿', tags: ['初版'], status: 'draft', changeAction: 'create', createdAt: '2026-12-30T08:00:00.000Z' },
            ],
          },
        };
      }
      if (path === '/knowledge/kc_single/revisions') {
        return {
          ok: true, status: 200,
          data: {
            cardId: 'kc_single',
            currentVersion: 1,
            revisions: [
              { version: 1, kind: 'fact', title: '单版本卡片', summary: '仅有一条快照', tags: [], status: 'draft', changeAction: 'create', createdAt: '2026-12-30T08:00:00.000Z' },
            ],
          },
        };
      }
      if (path === '/messages/m_hist_src') {
        return {
          ok: true, status: 200,
          data: {
            id: 'm_hist_src', folderId: '1', spamState: 'clean', isRead: true,
            from: { name: 'Grace', email: addr('grace') }, to: [], cc: [],
            subject: '历史决议原信', receivedAt: '2026-12-30T07:00:00.000Z',
            bodyView: { kind: 'text', text: '原信依据正文' },
          },
        };
      }
      return { ok: true, status: 200, data: {} };
    },
    announce() {},
  };

  let renderer;
  try {
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.KnowledgeWorkbench, { store: kbStore, onOpenMessage() {} }));
      await settle();
    });

    // 1. Open 版本对比: shows diff lines (+ / -) & status meta badge
    await act(async () => { buttonByText(renderer, '版本对比').props.onClick(); await settle(); });
    const historyEl = renderer.root.findByProps({ 'data-testid': 'fmail-knowledge-history' });
    const historyText = treeText(historyEl);
    assert.ok(historyText.includes('状态：草稿 → 已确认'));
    const diffLines = renderer.root.findByProps({ 'data-testid': 'fmail-knowledge-diff-lines' });
    assert.ok(diffLines.findAllByProps({ 'data-kind': 'del' }).some((n) => treeText(n).includes('第二行旧内容')));
    assert.ok(diffLines.findAllByProps({ 'data-kind': 'add' }).some((n) => treeText(n).includes('第三行新增')));
    assert.ok(diffLines.findAllByProps({ 'data-kind': 'same' }).some((n) => treeText(n).includes('第一行保留')));

    // Switch compare base version to v1
    const baseSelect = renderer.root.findByProps({ 'aria-label': '对比基线版本' });
    await act(async () => { baseSelect.props.onChange({ target: { value: '1' } }); });
    const v1HistoryText = treeText(renderer.root.findByProps({ 'data-testid': 'fmail-knowledge-history' }));
    assert.ok(v1HistoryText.includes('标题已更新'));
    assert.ok(v1HistoryText.includes('分类：摘要 → 决策'));
    assert.ok(v1HistoryText.includes('标签已更新'));
    assert.ok(v1HistoryText.includes('最初草稿'));

    // 2. Mutual exclusion: opening 原信溯源 closes 版本对比, and vice versa
    await act(async () => { buttonByText(renderer, '展开原信溯源').props.onClick(); await settle(); });
    assert.equal(renderer.root.findAllByProps({ 'data-testid': 'fmail-knowledge-history' }).length, 0);
    assert.ok(treeText(renderer.root.findByProps({ 'data-testid': 'fmail-knowledge-provenance' })).includes('原信依据正文'));

    await act(async () => { buttonByText(renderer, '版本对比').props.onClick(); await settle(); });
    assert.equal(renderer.root.findAllByProps({ 'data-testid': 'fmail-knowledge-provenance' }).length, 0);
    assert.ok(renderer.root.findByProps({ 'data-testid': 'fmail-knowledge-history' }));

    // 3. Single-version card shows concise guidance with no errors
    const listBtns = renderer.root.findAllByProps({ className: 'fmail-kb-list-item' });
    await act(async () => { listBtns.find((b) => treeText(b).includes('单版本卡片')).props.onClick(); await settle(); });
    await act(async () => { buttonByText(renderer, '版本对比').props.onClick(); await settle(); });
    assert.ok(treeText(renderer.root.findByProps({ 'data-testid': 'fmail-knowledge-history' })).includes('当前仅保留 1 份快照（v1）'));
    await act(async () => { renderer.unmount(); renderer = null; });

    // 4. Empty revisions list (revisions: []) displays honest empty snapshot copy
    const emptyRevStore = {
      apiFetch: async (path) => {
        if (path === '/knowledge') {
          return {
            ok: true, status: 200,
            data: {
              items: [{
                id: 'kc_empty', kind: 'summary', title: '无快照卡片', summary: '内容',
                tags: [], sourceMessageId: null, sourceFolderId: null, status: 'draft', version: 2,
              }],
            },
          };
        }
        if (path === '/knowledge/kc_empty/revisions') {
          return { ok: true, status: 200, data: { cardId: 'kc_empty', currentVersion: 2, revisions: [] } };
        }
        return { ok: true, status: 200, data: {} };
      },
      announce() {},
    };
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.KnowledgeWorkbench, { store: emptyRevStore, onOpenMessage() {} }));
      await settle();
    });
    await act(async () => { buttonByText(renderer, '版本对比').props.onClick(); await settle(); });
    const emptyHistoryText = treeText(renderer.root.findByProps({ 'data-testid': 'fmail-knowledge-history' }));
    assert.ok(emptyHistoryText.includes('暂无可对比的历史修订快照。'));
    assert.equal(emptyHistoryText.includes('当前仅保留 1 份快照'), false);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
  }
});

test('Wave 5 UX: Settings presets + knowledge link, Briefing N/5 breakdown, and plain-language conflict banner', async () => {
  const ui = loadUiClient();
  const treeText = (node) => {
    if (node == null || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(treeText).join('');
    return treeText(node.children ?? node.props?.children);
  };
  const navCalls = [];
  let panelOpened = 0;
  const baseSnap = {
    initialized: true,
    iamDenied: false,
    offline: false,
    availability: { visible: true, reachable: true, reason: 'ok' },
    bootstrap: {
      account: { accountId: 'acc_w5', email: addr('owner') },
      bound: true,
      localReadOnly: false,
      visible: true,
      auth: { state: 'connected', email: addr('owner'), lastVerifiedAt: '2026-12-30T08:00:00.000Z' },
      transport: { available: true },
      capabilities: { supportsFolderRole: true, supportsSentLookup: true, supportsOab: true },
      legacyConflict: { detected: true, pluginId: 'dsh-mail' },
      settings: { syncIntervalSec: 60, oabSyncIntervalSec: 21600, undoDelayMs: 4500, autoDownloadMaxBytes: 50 * 1024 * 1024, internalDomains: [], trustedImageSenders: [] },
      sync: { inFlight: false },
    },
  };
  const settingsStore = {
    getSnapshot: () => baseSnap,
    subscribe: () => () => {},
    refreshBootstrap: async () => baseSnap.bootstrap,
    requestNavigation: (nav) => navCalls.push(nav),
    openMailPanel: () => { panelOpened += 1; return true; },
    announce() {},
    apiFetch: async (path) => {
      if (path === '/settings') return { ok: true, status: 200, data: { syncIntervalSec: 60, oabSyncIntervalSec: 21600, undoDelayMs: 4500, autoDownloadMaxBytes: 50 * 1024 * 1024, internalDomains: [], trustedImageSenders: [] } };
      if (path === '/contact-bindings') return { ok: true, status: 200, data: { bindings: [] } };
      if (path === '/protected-recipients') return { ok: true, status: 200, data: { status: 'ready', version: 1, recipients: [], available: true } };
      if (path === '/attachments/cache/stats') return { ok: true, status: 200, data: { readyCount: 0, usedBytes: 0, quotaBytes: 2 * 1024 * 1024 * 1024, protectedCount: 0 } };
      return { ok: true, status: 200, data: {} };
    },
  };
  let renderer;
  try {
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.Settings, { store: settingsStore }));
      await settle();
    });
    // 1. Default preset values hide raw number inputs; single <details> kept; no raw package name in conflict banner.
    assert.equal(renderer.root.findAll((n) => n.type === 'input' && n.props.id === 'fmail-sync-interval').length, 0);
    assert.equal(renderer.root.findAll((n) => n.type === 'input' && n.props.id === 'fmail-oab-interval').length, 0);
    assert.equal(renderer.root.findAllByType('details').length, 1);
    const conflictText = treeText(renderer.root.findByProps({ 'data-testid': 'fmail-settings-legacy-conflict' }));
    assert.equal(conflictText.includes('dsh-mail'), false);
    assert.ok(conflictText.includes('旧版外部邮件扩展'));
    // Expand custom inputs via toggle links.
    await act(async () => {
      buttonByText(renderer, '自定义秒数').props.onClick();
      buttonByText(renderer, '自定义通讯录秒数').props.onClick();
    });
    assert.ok(renderer.root.find((n) => n.type === 'input' && n.props.id === 'fmail-sync-interval'));
    assert.ok(renderer.root.find((n) => n.type === 'input' && n.props.id === 'fmail-oab-interval'));
    // Navigate to 知识与规则.
    await act(async () => {
      renderer.root.findByProps({ 'data-testid': 'fmail-settings-open-knowledge' }).props.onClick();
    });
    assert.deepEqual(JSON.parse(JSON.stringify(navCalls)), [{ view: 'knowledge' }]);
    assert.equal(panelOpened, 1);
    await act(async () => { renderer.unmount(); renderer = null; });

    // 2. BriefingDrawer N/5 arithmetic breakdown: 已逾期 1 + 今日截止 1 + 持续跟进 1 = 3 / 5
    const briefingStore = {
      getSnapshot: () => baseSnap,
      subscribe: () => () => {},
      announce() {},
      apiFetch: async (path) => {
        if (path === '/today') {
          return {
            ok: true, status: 200,
            data: {
              todayDate: '2026-12-30',
              views: {
                today: {
                  todos: [
                    { id: 'td_ov', messageId: null, messageFolderId: null, title: '逾期项', dueDate: '2026-12-28', plannedFor: null, version: 1 },
                    { id: 'td_dt', messageId: null, messageFolderId: null, title: '今日截止项', dueDate: '2026-12-30', plannedFor: null, version: 1 },
                    { id: 'td_fl', messageId: null, messageFolderId: null, title: '排期跟进项', dueDate: '2027-01-05', plannedFor: '2026-12-30', version: 1 },
                  ],
                },
                following: { todos: [] },
              },
            },
          };
        }
        if (path.startsWith('/briefings?')) return { ok: true, status: 200, data: { items: [] } };
        if (path.startsWith('/briefing-preview')) {
          return {
            ok: true, status: 200,
            data: {
              mode: 'live', sinceHours: 24, emptyWindow: false, headline: '晨报',
              counts: { total: 1, p0: 0, p1: 1, p2: 0 },
              signals: { risk_count: 0, action_create_count: 0, action_relate_count: 0, action_suggest_count: 0, gap_count: 0 },
              promotedP2Risks: [], actions: [],
            },
          };
        }
        return { ok: true, status: 200, data: {} };
      },
    };
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.BriefingDrawer, {
        open: true,
        store: briefingStore,
        initialMode: 'plan',
        onClose() {},
        onOpenMessage() {},
      }));
      await settle();
    });
    const breakdownText = treeText(renderer.root.findByProps({ 'data-testid': 'fmail-briefing-capacity-breakdown' }));
    assert.equal(breakdownText, '已逾期 1 + 今日截止 1 + 持续跟进 1 = 3 / 5');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
  }
});

test('Wave 6 UX: Today cockpit rail/detail & race guard, App compact subnav & auto-track receipt, Reader linked todos dialog', async () => {
  const ui = loadUiClient();
  const treeText = (node) => {
    if (node == null || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(treeText).join('');
    return treeText(node.children ?? node.props?.children);
  };
  const buttonByText = (root, text) => {
    const btns = root.root.findAllByType('button');
    return btns.find((b) => treeText(b).trim() === text)
      ?? btns.find((b) => treeText(b).includes(text));
  };
  const settle = () => new Promise((r) => setTimeout(r, 25));

  let renderer;
  try {
    // 1. F9 TodayWorkbench dual-pane cockpit + selection switch + race guard
    let resolveSlowDetail;
    const todayStore = {
      announce() {},
      apiFetch: async (path) => {
        if (path === '/today') {
          return {
            ok: true,
            status: 200,
            data: {
              generatedAt: '2026-12-30T08:00:00.000Z',
              todayDate: '2026-12-30',
              counts: {
                unreadClean: 2,
                snoozedCount: 0,
                openTodoCount: 1,
                waitingTodoCount: 0,
                followingTodoCount: 0,
                todayTodoCount: 1,
                pendingSends: 0,
                outstandingCommitments: 1,
              },
              focusMessages: [
                {
                  id: 'm_c1', folderId: '1', subject: '首封紧急来信',
                  from: { name: 'Alice', email: addr('alice') }, snippet: '首封摘要',
                  receivedAt: '2026-12-30T07:50:00.000Z', isRead: false, priority: 'P0',
                },
                {
                  id: 'm_c2', folderId: '1', subject: '次封重要来信',
                  from: { name: 'Bob', email: addr('bob') }, snippet: '次封摘要',
                  receivedAt: '2026-12-30T07:30:00.000Z', isRead: true, priority: 'P1',
                },
              ],
              pendingConfirmations: [],
              outstandingCommitments: [],
              views: {
                today: {
                  focusMessages: [],
                  todos: [
                    {
                      id: 'td_c1', messageId: 'm_c1', messageSubject: '首封紧急来信', messageFolderId: '1',
                      title: '核对发布清单', status: 'open', priority: 'high', dueDate: '2026-12-30',
                      lifecycleBucket: 'active', waitingOn: '', waitingSince: null, plannedFor: null,
                      snoozedUntil: null, version: 1,
                    },
                  ],
                  urgentCommitments: [
                    {
                      id: 'cm_c1', title: '确认联调窗口', sourceMessageId: null, sourceFolderId: null,
                      status: 'waiting', deadlineDate: '2026-12-30', nextFollowUpAt: null,
                      notes: '需要各组反馈', reminderTier: 'due_today', canComplete: false, version: 1,
                      counts: { total: 1, confirmed: 0, waived: 0, pending: 1, pendingConfirmation: 0 },
                      receipts: [{ id: 'rc_1', recipientEmail: addr('carol'), recipientName: 'Carol', status: 'pending' }],
                    },
                  ],
                  pendingConfirmations: [],
                },
                waiting: { todos: [], commitments: [] },
                following: { todos: [] },
              },
              latestRecalcReceipt: null,
              briefingSummary: { headline: '今日两封重点来信', emptyWindow: false },
            },
          };
        }
        if (path === '/messages/m_c1') {
          return new Promise((resolve) => {
            resolveSlowDetail = () => resolve({
              ok: true, status: 200,
              data: { id: 'm_c1', folderId: '1', spamState: 'clean', subject: '首封紧急来信', snippet: '首封摘要', bodyView: { kind: 'text', text: '慢速返回的旧正文' } },
            });
          });
        }
        if (path === '/messages/m_c2') {
          return {
            ok: true, status: 200,
            data: { id: 'm_c2', folderId: '1', spamState: 'clean', subject: '次封重要来信', snippet: '次封摘要', bodyView: { kind: 'text', text: '快速返回的新正文' } },
          };
        }
        return { ok: true, status: 200, data: {} };
      },
    };
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.TodayWorkbench, {
        store: todayStore,
        onOpenMessage() {},
        onOpenBriefing() {},
        onOpenTodos() {},
      }));
      await settle();
    });
    assert.ok(renderer.root.findByProps({ 'data-testid': 'fmail-today-cockpit' }));
    assert.ok(renderer.root.findByProps({ 'data-testid': 'fmail-today-rail' }));
    assert.ok(renderer.root.findByProps({ 'data-testid': 'fmail-today-detail' }));
    const c2Select = renderer.root.findAllByProps({ role: 'button' }).find((n) => treeText(n).includes('次封重要来信'));
    await act(async () => { c2Select.props.onClick(); await settle(); });
    assert.ok(treeText(renderer.root.findByProps({ 'data-testid': 'fmail-today-detail' })).includes('快速返回的新正文'));
    await act(async () => { resolveSlowDetail?.(); await settle(); });
    const detailAfterRace = treeText(renderer.root.findByProps({ 'data-testid': 'fmail-today-detail' }));
    assert.ok(detailAfterRace.includes('快速返回的新正文'));
    assert.equal(detailAfterRace.includes('慢速返回的旧正文'), false);
    const todoSelect = renderer.root.findAllByProps({ role: 'button' }).find((n) => treeText(n).includes('核对发布清单'));
    await act(async () => { todoSelect.props.onClick(); await settle(); });
    assert.ok(treeText(renderer.root.findByProps({ 'data-testid': 'fmail-today-detail' })).includes('今日待办'));
    const cmSelect = renderer.root.findAllByProps({ role: 'button' }).find((n) => treeText(n).includes('确认联调窗口'));
    await act(async () => { cmSelect.props.onClick(); await settle(); });
    assert.ok(treeText(renderer.root.findByProps({ 'data-testid': 'fmail-today-detail' })).includes('外发派单'));
    await act(async () => { renderer.unmount(); renderer = null; });

    // 2. F1 App compact subnav + F2 Compose trackReceipt auto-creates commitment once on sent, zero on cancel
    const commitmentPosts = [];
    const baseSnap = {
      initialized: true,
      loading: false,
      offline: false,
      availability: { visible: true, reachable: true, reason: 'ok' },
      iamDenied: false,
      quickOverlayOpen: false,
      bootstrap: {
        bound: true,
        localReadOnly: false,
        visible: true,
        account: { accountId: 'acc_w6', email: addr('owner') },
        auth: { state: 'connected', email: addr('owner'), lastVerifiedAt: '2026-12-30T08:00:00.000Z' },
        unreadCount: 1,
        activeDraftCount: 0,
        capabilities: { supportsReadState: true, supportsOab: false, supportsAttachmentDownload: true, supportsRecall: false, supportsSentLookup: false },
        settings: { syncIntervalSec: 60, undoDelayMs: 4500, autoDownloadMaxBytes: 50 * 1024 * 1024, internalDomains: [], trustedImageSenders: [] },
        sync: { inFlight: false },
      },
    };
    const appStore = {
      getSnapshot: () => baseSnap,
      subscribe: () => () => {},
      refreshBootstrap: async () => baseSnap.bootstrap,
      consumeNavigation: () => null,
      setUnreadCount() {},
      setActiveDraftCount() {},
      announce() {},
      apiFetch: async (path, init = {}) => {
        if (path === '/folders') {
          return {
            ok: true, status: 200,
            data: { folders: [{ id: '1', name: '收件箱', role: 'inbox', totalCount: 1, unreadCount: 1, cachedCount: 1 }], inboxUnreadCount: 1 },
          };
        }
        if (path.startsWith('/folders/1/messages')) {
          return {
            ok: true, status: 200,
            data: {
              items: [{
                id: 'm_w6_1', folderId: '1', subject: '测试邮件', from: { name: 'Alice', email: addr('alice') },
                snippet: '正文摘要', receivedAt: '2026-12-30T08:00:00.000Z', isRead: false, hasAttachment: false,
                priority: 'P1', spamState: 'clean', triageState: 'open',
              }],
              matchedTotal: 1, nextCursor: null,
            },
          };
        }
        if (path === '/send-jobs' || path.startsWith('/send-jobs?')) return { ok: true, status: 200, data: { items: [] } };
        if (path === '/todos?status=open') return { ok: true, status: 200, data: { items: [] } };
        if (path.startsWith('/contacts/suggest')) return { ok: true, status: 200, data: { candidates: [] } };
        if (path === '/drafts' && init.method === 'POST') {
          return {
            ok: true, status: 201,
            data: { draftId: 'dr_w6_1', revision: 1, draftDigest: 'dig_1' },
          };
        }
        if (path === '/drafts/dr_w6_1' && !init.method) {
          return {
            ok: true, status: 200,
            data: {
              draftId: 'dr_w6_1', kind: 'new', state: 'active', revision: 1, draftDigest: 'dig_1',
              to: [addr('bob')], cc: [], bcc: [], subject: '回执追踪主题', text: '请确认', html: '<p>请确认</p>',
              attachments: [], sourceAttachments: [], lockedByJobId: null,
            },
          };
        }
        if (path === '/drafts/dr_w6_1' && init.method === 'PATCH') {
          return {
            ok: true, status: 200,
            data: { revision: 2, draftDigest: 'dig_2' },
          };
        }
        if (path === '/drafts/dr_w6_1/send') {
          return {
            ok: true, status: 202,
            data: { kind: 'job', sendJobId: 'job_track_ok', state: 'pending_undo', cancelBefore: '2099-01-01T00:00:00.000Z' },
          };
        }
        if (path === '/commitments' && init.method === 'POST') {
          commitmentPosts.push(JSON.parse(init.body));
          return { ok: true, status: 201, data: { id: 'cm_auto_1' } };
        }
        if (path === '/send-jobs/job_track_ok') {
          return {
            ok: true, status: 200,
            data: { id: 'job_track_ok', state: 'sent', cancelBefore: null, draftId: 'dr_w6_1', revision: 2, errorCode: null, subject: '回执追踪主题', recipientCount: 1 },
          };
        }
        if (path === '/send-jobs/job_track_cancel') {
          return {
            ok: true, status: 200,
            data: { id: 'job_track_cancel', state: 'cancelled', cancelBefore: null, draftId: 'dr_w6_2', revision: 2, errorCode: null, subject: '已取消主题', recipientCount: 1 },
          };
        }
        return { ok: true, status: 200, data: {} };
      },
    };
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.App, { store: appStore, panelActive: true }));
      await settle();
    });
    const subnav = renderer.root.findByProps({ 'data-testid': 'fmail-list-subnav' });
    assert.ok(subnav);
    assert.ok(renderer.root.findByProps({ 'aria-label': '搜索邮件' }));
    assert.ok(renderer.root.findByProps({ 'data-testid': 'fmail-list-total-count' }));
    assert.ok(renderer.root.findByProps({ 'data-testid': 'fmail-single-filter-row' }));
    assert.equal(renderer.root.findAllByProps({ className: 'fmail-search-row' }).length, 0);

    // Open compose via 写邮件, fill recipient/subject, check 发后追踪回执, send -> transitions pending_undo -> sent
    await act(async () => { buttonByText(renderer, '写邮件').props.onClick(); await settle(); });
    await act(async () => {
      renderer.root.find((n) => n.type === 'input' && n.props.id === 'fmail-to').props.onChange({ target: { value: addr('bob') } });
      renderer.root.find((n) => n.type === 'input' && n.props.id === 'fmail-subject').props.onChange({ target: { value: '回执追踪主题' } });
    });
    const composeTrack = renderer.root.findAllByType('label').find((l) => treeText(l).includes('发后追踪回执'));
    assert.ok(composeTrack);
    const trackCheckbox = composeTrack.findByType('input');
    await act(async () => { trackCheckbox.props.onChange({ target: { checked: true } }); });
    const sendBtn = buttonByText(renderer, '发送');
    await act(async () => { sendBtn.props.onClick(); await settle(); });
    assert.equal(commitmentPosts.length, 0);
    // Drive SendJobStatus job settled -> sent (and verify idempotency via re-invoking callback)
    const jobBar = renderer.root.findByType(ui.SendJobStatus);
    await act(async () => {
      jobBar.props.onJobSettledSent({ id: 'job_track_ok', state: 'sent', subject: '回执追踪主题', recipientCount: 1 });
      jobBar.props.onJobSettledSent({ id: 'job_track_ok', state: 'sent', subject: '回执追踪主题', recipientCount: 1 });
      await settle();
    });
    assert.equal(commitmentPosts.length, 1);
    assert.equal(commitmentPosts[0].title, '回执追踪主题');
    assert.deepEqual(JSON.parse(JSON.stringify(commitmentPosts[0].recipients)), [addr('bob')]);

    // Cancelled job never triggers POST /commitments
    const cancelCalls = [];
    const origFetch = appStore.apiFetch;
    appStore.apiFetch = async (path, init = {}) => {
      if (path === '/drafts/dr_w6_1/send') {
        return { ok: true, status: 202, data: { kind: 'job', sendJobId: 'job_track_cancel', state: 'pending_undo', cancelBefore: '2099-01-01T00:00:00.000Z' } };
      }
      if (path === '/commitments' && init.method === 'POST') cancelCalls.push(init.body);
      return origFetch(path, init);
    };
    await act(async () => { buttonByText(renderer, '写邮件').props.onClick(); await settle(); });
    await act(async () => {
      renderer.root.find((n) => n.type === 'input' && n.props.id === 'fmail-to').props.onChange({ target: { value: addr('bob') } });
      renderer.root.find((n) => n.type === 'input' && n.props.id === 'fmail-subject').props.onChange({ target: { value: '已取消主题' } });
    });
    const trackCheckbox2 = renderer.root.findAllByType('label').find((l) => treeText(l).includes('发后追踪回执')).findByType('input');
    await act(async () => { trackCheckbox2.props.onChange({ target: { checked: true } }); });
    await act(async () => { buttonByText(renderer, '发送').props.onClick(); await settle(); });
    await act(async () => {
      renderer.root.findByType(ui.SendJobStatus).props.onJobUpdated({ id: 'job_track_cancel', state: 'cancelled', subject: '已取消主题', recipientCount: 1 });
      renderer.root.findByType(ui.SendJobStatus).props.onJobSettledSent({ id: 'job_track_cancel', state: 'sent', subject: '已取消主题', recipientCount: 1 });
      await settle();
    });
    assert.equal(cancelCalls.length, 0);
    await act(async () => { renderer.unmount(); renderer = null; });

    // 3. F11 Reader linked todos preview dialog + ordinary 已完成 stays 1-click
    const triageCalls = [];
    const confirmCalls = [];
    const readerMsg = {
      id: 'm_w6_r', folderId: '1', subject: '关联待办邮件',
      from: { name: 'Alice', email: addr('alice') }, to: [], cc: [],
      receivedAt: '2026-12-30T08:00:00.000Z', isRead: true, priority: 'P1',
      spamState: 'clean', triageState: 'open', direction: 'inbound',
      bodyView: { kind: 'text', text: '正文内容' }, attachments: [],
    };
    const linkedTodos = [
      { id: 'td_1', title: '确认方案 A', dueDate: '2026-12-30', status: 'open', version: 2, messageId: 'm_w6_r' },
      { id: 'td_2', title: '更新排期表', dueDate: null, status: 'open', version: 1, messageId: 'm_w6_r' },
    ];
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(ui.Reader, {
        message: readerMsg,
        loading: false,
        onBack() {},
        onReply() {},
        onUpdateTriage: (msg, state) => triageCalls.push({ id: msg.id, state }),
        linkedTodos,
        onConfirmLinkedTodos: async (msg, picked, markDone) => {
          confirmCalls.push({ id: msg.id, ids: picked.map((t) => t.id), markDone });
          await new Promise((r) => setTimeout(r, 30));
          return true;
        },
      }));
      await settle();
    });
    // F11: Clicking 已完成 in 更多 when open linked todos exist auto-opens 3-button LinkedActionsDialog
    await act(async () => { buttonByText(renderer, '更多').props.onClick(); });
    await act(async () => { buttonByText(renderer, '已完成').props.onClick(); await settle(); });
    assert.equal(triageCalls.length, 0);
    const autoDialog = renderer.root.findByProps({ 'data-testid': 'fmail-linked-actions-dialog' });
    assert.ok(treeText(autoDialog).includes('标记邮件「已处理」时关联待办怎么安排？'));
    assert.ok(buttonByText(renderer, '取消'));
    assert.ok(buttonByText(renderer, '仅处理邮件'));
    assert.ok(buttonByText(renderer, '处理并完成所选'));
    // Test 仅处理邮件 branch
    await act(async () => { buttonByText(renderer, '仅处理邮件').props.onClick(); await settle(); });
    assert.deepEqual(triageCalls, [{ id: 'm_w6_r', state: 'done' }]);
    assert.equal(renderer.root.findAllByProps({ 'data-testid': 'fmail-linked-actions-dialog' }).length, 0);

    // Strip shows trigger even without briefingInsight or entities
    const trigger = renderer.root.findByProps({ 'data-testid': 'fmail-linked-todos-trigger' });
    assert.ok(treeText(trigger).includes('关联待办（2）'));
    await act(async () => { trigger.props.onClick(); await settle(); });
    const dialog = renderer.root.findByProps({ 'data-testid': 'fmail-linked-actions-dialog' });
    const checkboxes = dialog.findAll((n) => n.type === 'input' && n.props.type === 'checkbox');
    assert.equal(checkboxes.length, 3);
    assert.equal(checkboxes[0].props.checked, true);
    assert.equal(checkboxes[1].props.checked, true);
    assert.equal(checkboxes[2].props.checked, false);
    // Uncheck second todo, check markMailDone, double-click confirm synchronously (single-flight)
    await act(async () => {
      checkboxes[1].props.onChange({ target: { checked: false } });
      checkboxes[2].props.onChange({ target: { checked: true } });
    });
    const confirmBtn = buttonByText(renderer, '确认完成选中项');
    await act(async () => {
      confirmBtn.props.onClick();
      confirmBtn.props.onClick();
      await settle();
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    assert.equal(confirmCalls.length, 1);
    assert.deepEqual(confirmCalls[0], { id: 'm_w6_r', ids: ['td_1'], markDone: true });
    assert.equal(renderer.root.findAllByProps({ 'data-testid': 'fmail-linked-actions-dialog' }).length, 0);

    // Re-open via 已完成 in triage_done mode and confirm 处理并完成所选 sends markMailDone=true
    await act(async () => { buttonByText(renderer, '更多').props.onClick(); });
    await act(async () => { buttonByText(renderer, '已完成').props.onClick(); await settle(); });
    const triageConfirmBtn = buttonByText(renderer, '处理并完成所选');
    await act(async () => {
      triageConfirmBtn.props.onClick();
      triageConfirmBtn.props.onClick();
      await settle();
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    assert.equal(confirmCalls.length, 2);
    assert.deepEqual(confirmCalls[1], { id: 'm_w6_r', ids: ['td_1', 'td_2'], markDone: true });
    assert.equal(renderer.root.findAllByProps({ 'data-testid': 'fmail-linked-actions-dialog' }).length, 0);

    // Re-open, clear linkedTodos -> [], then add a new todo on same message: dialog must NOT auto-reopen
    await act(async () => {
      renderer.root.findByProps({ 'data-testid': 'fmail-linked-todos-trigger' }).props.onClick();
      await settle();
    });
    assert.ok(renderer.root.findByProps({ 'data-testid': 'fmail-linked-actions-dialog' }));
    await act(async () => {
      renderer.update(React.createElement(ui.Reader, {
        message: readerMsg,
        loading: false,
        onBack() {},
        onReply() {},
        onUpdateTriage: (msg, state) => triageCalls.push({ id: msg.id, state }),
        linkedTodos: [],
        onConfirmLinkedTodos: async () => true,
      }));
      await settle();
    });
    // When linkedTodos is empty, 已完成 stays strictly 1-click
    await act(async () => { buttonByText(renderer, '更多').props.onClick(); });
    await act(async () => { buttonByText(renderer, '已完成').props.onClick(); });
    assert.equal(triageCalls.length, 2);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 130));
    });
    await act(async () => {
      renderer.update(React.createElement(ui.Reader, {
        message: readerMsg,
        loading: false,
        onBack() {},
        onReply() {},
        onUpdateTriage: (msg, state) => triageCalls.push({ id: msg.id, state }),
        linkedTodos: [{ id: 'td_3', title: '新增关联待办', dueDate: null, status: 'open', version: 1, messageId: 'm_w6_r' }],
        onConfirmLinkedTodos: async () => true,
      }));
      await settle();
    });
    assert.equal(renderer.root.findAllByProps({ 'data-testid': 'fmail-linked-actions-dialog' }).length, 0);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
  }
});

test('Commit D regressions: localReadOnly Settings controls, Reader back button on loading/empty, MailList 50-item paging & floating island read gate, disconnected tabs disabled', async () => {
  const ui = loadUiClient();
  // 1. Reader shows ← 返回列表 during loading and empty states
  let r;
  await act(async () => {
    r = TestRenderer.create(React.createElement(ui.Reader, { message: null, loading: true, onBack() {}, onReply() {} }));
  });
  assert.ok(buttonByText(r, '← 返回列表'));
  await act(async () => r.unmount());
  await act(async () => {
    r = TestRenderer.create(React.createElement(ui.Reader, { message: null, loading: false, onBack() {}, onReply() {} }));
  });
  assert.ok(buttonByText(r, '← 返回列表'));
  await act(async () => r.unmount());

  // 2. MailList computes pages by 50 and hides 已读/未读 in floating island when supportsReadState=false
  const items31 = Array.from({ length: 31 }, (_, i) => ({
    id: `m_d_${i}`, folderId: 'inbox', spamState: 'clean', isRead: false,
    from: { name: 'Bob', email: addr('bob') }, subject: `主题 ${i}`, snippet: '',
    receivedAt: '2026-12-30T08:00:00.000Z', hasHtml: false,
  }));
  await act(async () => {
    r = TestRenderer.create(React.createElement(ui.MailList, {
      items: items31, totalCount: 31, selectedId: null, loading: false,
      supportsReadState: false, selectedBatchIds: ['m_d_0'],
      onSelect() {}, onBatchAction() {}, onToggleBatchId() {}, onClearBatch() {},
    }));
  });
  const moreText = buttonText(r.root.findByProps({ className: 'fmail-list-more-meta' }));
  assert.ok(moreText.includes('第 1 / 1 页'), `expected 1/1 page for 31 items, got: ${moreText}`);
  const island = r.root.findByProps({ 'data-testid': 'fmail-batch-bar' });
  assert.equal(island.findAllByType('button').some((b) => buttonText(b).trim() === '已读'), false);
  assert.equal(island.findAllByType('button').some((b) => buttonText(b).trim() === '未读'), false);
  await act(async () => r.unmount());

  // 3. Settings exposes 断开并清空 and 本地附件空间 in localReadOnly mode
  const roStore = {
    getSnapshot: () => ({
      initialized: true, iamDenied: false, offline: false, loading: false,
      bootstrap: {
        iamUser: { email: addr('alice'), displayName: 'Alice' },
        auth: { state: 'needs-login', reason: 'session-expired', email: addr('alice'), lastVerifiedAt: null },
        localReadOnly: true,
        capabilities: { supportsOab: false, supportsScheduledBriefing: false },
        legacyConflict: { detected: false, plugins: [] },
        settings: { syncIntervalMs: 300000, undoDelayMs: 4500, signature: '', internalDomains: ['corp.example'], trustedImageSenders: [] },
      },
    }),
    subscribe: () => () => {},
    apiFetch: async (path) => {
      if (path === '/attachments/cache/stats') {
        return { ok: true, status: 200, data: { fileCount: 2, totalBytes: 4096, limitBytes: 2 * 1024 ** 3 } };
      }
      if (path === '/protected-recipients') return { ok: true, status: 200, data: { recipients: [], version: 1 } };
      if (path === '/settings') return { ok: true, status: 200, data: { syncIntervalMs: 300000, undoDelayMs: 4500, signature: '', internalDomains: ['corp.example'], trustedImageSenders: [] } };
      return { ok: true, status: 200, data: {} };
    },
    refreshBootstrap: async () => {},
    startAuth: async () => {},
    cancelAuth: async () => {},
    announce: () => {},
  };
  await act(async () => {
    r = TestRenderer.create(React.createElement(ui.Settings, { store: roStore }));
    await settle();
  });
  assert.ok(buttonByText(r, '断开并清空'));
  assert.equal(r.root.findAllByProps({ 'aria-label': '本地附件空间' }).length, 1);
  assert.equal(buttonByText(r, '清理本地附件').props.disabled, true);
  await act(async () => r.unmount());

  // 4. App disables non-mail workspace tabs when disconnected
  await act(async () => {
    r = TestRenderer.create(React.createElement(ui.App, {
      store: {
        ...roStore,
        apiFetch: async (path) => {
          if (path === '/folders') return { ok: true, status: 200, data: { folders: [{ id: 'inbox', name: '收件箱', role: 'inbox', unreadCount: 0, totalCount: 0 }] } };
          if (path.startsWith('/messages?')) return { ok: true, status: 200, data: { items: [], totalCount: 0, nextCursor: null } };
          if (path.startsWith('/send-jobs?')) return { ok: true, status: 200, data: { items: [] } };
          return { ok: true, status: 200, data: {} };
        },
      },
    }));
    await settle();
  });
  const tabs = r.root.findAllByProps({ className: 'fmail-workspace-tab' });
  const todayTab = tabs.find((b) => buttonText(b).includes('今日聚焦'));
  assert.equal(todayTab.props.disabled, true);
  await act(async () => r.unmount());
});

test('Commit F regressions: PriorityRulesPanel string[] protected recipients, Today !data gate & 待确认 copy, Briefing single 小原 button, Knowledge Markdown blocks & source meta, Templates currentMailSubject passthrough', async () => {
  const ui = loadUiClient();
  // 1. PriorityRulesPanel (via KnowledgeWorkbench rules subTab) renders real email strings from GET /protected-recipients (not 受保护联系人)
  let r;
  await act(async () => {
    r = TestRenderer.create(React.createElement(ui.KnowledgeWorkbench, {
      initialSubTab: 'rules',
      store: {
        getSnapshot: () => ({
          initialized: true, iamDenied: false, offline: false, loading: false,
          bootstrap: { auth: { state: 'connected', email: addr('alice'), lastVerifiedAt: null }, settings: { internalDomains: ['corp.example'], trustedImageSenders: [] } },
        }),
        subscribe: () => () => {},
        announce: () => {},
        apiFetch: async (path) => {
          if (path === '/priority-rules') return { ok: true, status: 200, data: { rules: [], latestReceipt: null } };
          if (path === '/protected-recipients') return { ok: true, status: 200, data: { recipients: [addr('board', 'corp.example'), addr('audit', 'partner.example')] } };
          if (path === '/settings') return { ok: true, status: 200, data: { internalDomains: ['corp.example'], trustedImageSenders: [] } };
          if (path.startsWith('/knowledge')) return { ok: true, status: 200, data: { items: [] } };
          return { ok: true, status: 200, data: {} };
        },
      },
    }));
    await settle();
  });
  const safeText = buttonText(r.root.findByProps({ 'data-testid': 'fmail-safe-lists-card' }).props.children);
  assert.ok(safeText.includes(addr('board', 'corp.example')));
  assert.ok(safeText.includes(addr('audit', 'partner.example')));
  assert.ok(safeText.includes('内部核心'));
  assert.ok(safeText.includes('外部保护'));
  assert.equal(safeText.includes('受保护联系人'), false);
  await act(async () => r.unmount());

  // 2. TodayWorkbench hides cockpit while !data is loading (no fake 0 / 5 flash)
  let resolveToday;
  await act(async () => {
    r = TestRenderer.create(React.createElement(ui.TodayWorkbench, {
      store: {
        getSnapshot: () => ({ initialized: true, iamDenied: false, offline: false, loading: false, bootstrap: { auth: { state: 'connected', email: addr('alice'), lastVerifiedAt: null } } }),
        subscribe: () => () => {},
        announce: () => {},
        apiFetch: () => new Promise((res) => { resolveToday = res; }),
      },
      onOpenMessage() {},
      onOpenBriefing() {},
      onOpenTodos() {},
    }));
  });
  assert.equal(r.root.findAllByProps({ 'data-testid': 'fmail-today-cockpit' }).length, 0);
  await act(async () => {
    resolveToday({ ok: true, status: 200, data: { todayDate: '2026-12-31', counts: { unreadClean: 0, outstandingCommitments: 0, openTodoCount: 0, pendingSends: 0 }, focusMessages: [], views: { today: { todos: [], urgentCommitments: [] }, waiting: { todos: [], commitments: [] }, following: { todos: [] } }, pendingConfirmations: [], briefingSummary: { headline: '', emptyWindow: true } } });
    await settle();
  });
  // Empty Today shows clean empty card without redundant 0 / 5 capacity meter card
  assert.ok(r.root.findByProps({ 'data-testid': 'fmail-today-empty-state' }));
  assert.equal(r.root.findAllByProps({ 'data-testid': 'fmail-today-capacity-meter' }).length, 0);
  await act(async () => r.unmount());

  // 3. TemplatesPanel does not bake literal 当前邮件主题示例 into real draft try action when no active subject
  let triedDraft = null;
  await act(async () => {
    r = TestRenderer.create(React.createElement(ui.TemplatesPanel, {
      store: {
        getSnapshot: () => ({ bootstrap: { auth: { email: addr('alice') } } }),
        subscribe: () => () => {},
        announce: () => {},
        apiFetch: async () => ({
          ok: true, status: 200,
          data: {
            builtin: [{ id: 'b1', name: '进度同步', description: '同步模板', bodyTemplate: '主题：{{主题}}，来自 {{发件人}}', source: 'builtin' }],
            custom: [],
          },
        }),
      },
      onTryTemplateInCompose: (d) => { triedDraft = d; },
    }));
    await settle();
  });
  await act(async () => buttonByText(r, '在写信抽屉中试用').props.onClick());
  assert.ok(triedDraft);
  assert.equal(triedDraft.text.includes('当前邮件主题示例'), false);
  await act(async () => r.unmount());
});

test('Reader & MailRightPane attachments default collapsed, show summary badges, expand/collapse cleanly, and auto-collapse on message switch', async () => {
  const docStub = {
    hidden: false,
    body: { appendChild() {} },
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
    querySelector() { return null; },
    createElement() { return { dataset: {}, style: {}, textContent: '', click() {}, remove() {} }; },
    head: { appendChild() {} },
  };
  const ui = loadUiClient(docStub, { fetch: async () => new Response('{}', { status: 404 }) });
  const makeMsg = (id, status, errorCode = null) => ({
    id,
    folderId: '1',
    spamState: 'clean',
    isRead: true,
    from: { name: 'Alice', email: addr('alice') },
    to: [addr('owner')],
    cc: [],
    subject: `附件折叠测试 ${id}`,
    receivedAt: '2027-01-01T00:00:00.000Z',
    bodyView: { kind: 'text', text: '正文内容' },
    hasAttachment: true,
    attachments: [
      {
        id: 'a1',
        fileName: '周报.docx',
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        byteSize: 82 * 1024,
        isInline: false,
        kind: 'attachment',
        cache: {
          status,
          receivedBytes: status === 'ready' ? 82 * 1024 : 0,
          totalBytes: 82 * 1024,
          byteSize: status === 'ready' ? 82 * 1024 : null,
          sniffedMime: null,
          errorCode,
          manualRequired: false,
          dangerousOpen: false,
          nativeActionsAvailable: true,
        },
      },
    ],
  });

  let r = null;
  try {
    await act(async () => {
      r = TestRenderer.create(React.createElement(ui.Reader, {
        message: makeMsg('m_col_1', 'ready'),
        supportsAttachmentDownload: true,
        supportsNativeFileActions: true,
        onBack() {},
        onReply() {},
      }));
      await settle();
    });
    const toggle1 = r.root.findByProps({ 'data-testid': 'fmail-attachments-toggle-btn' });
    assert.equal(toggle1.props['aria-expanded'], false);
    assert.ok(buttonText(toggle1.props.children).includes('附件（1）'));
    assert.ok(buttonText(toggle1.props.children).includes('已就绪'));
    assert.equal(r.root.findAll((n) => n.type === 'span' && n.props?.className === 'fmail-attachment-chip').length, 0);

    await act(async () => { toggle1.props.onClick(); await settle(); });
    assert.equal(r.root.findByProps({ 'data-testid': 'fmail-attachments-toggle-btn' }).props['aria-expanded'], true);
    assert.equal(r.root.findAll((n) => n.type === 'span' && n.props?.className === 'fmail-attachment-chip').length, 1);

    // Switching message auto-collapses attachments and shows failure count badge.
    await act(async () => {
      r.update(React.createElement(ui.Reader, {
        message: makeMsg('m_col_2', 'failed', 'TRANSPORT_UNAVAILABLE'),
        supportsAttachmentDownload: true,
        supportsNativeFileActions: true,
        onBack() {},
        onReply() {},
      }));
      await settle();
    });
    const toggle2 = r.root.findByProps({ 'data-testid': 'fmail-attachments-toggle-btn' });
    assert.equal(toggle2.props['aria-expanded'], false);
    assert.ok(buttonText(toggle2.props.children).includes('1 个失败'));

    await act(async () => {
      r.update(React.createElement(ui.Reader, {
        message: makeMsg('m_col_3', 'downloading'),
        supportsAttachmentDownload: true,
        supportsNativeFileActions: true,
        onBack() {},
        onReply() {},
      }));
      await settle();
    });
    assert.ok(buttonText(r.root.findByProps({ 'data-testid': 'fmail-attachments-toggle-btn' }).props.children).includes('下载中 1'));
    await act(async () => r.unmount());
    r = null;

    // MailRightPane attachments also default collapsed and toggle cleanly.
    await act(async () => {
      r = TestRenderer.create(React.createElement(ui.MailRightPane, {
        store: {
          getSnapshot: () => ({
            iamDenied: false,
            bootstrap: { auth: { state: 'connected' }, capabilities: {} },
            rightPaneTarget: { messageId: 'm_rp_col', mode: 'read' },
          }),
          subscribe: () => () => {},
          announce() {},
          refreshBootstrap: async () => {},
          apiFetch: async () => ({ ok: true, status: 200, data: makeMsg('m_rp_col', 'ready') }),
        },
      }));
      await settle();
    });
    const rpToggle = r.root.findByProps({ 'data-testid': 'fmail-right-pane-attachments-toggle' });
    assert.equal(rpToggle.props['aria-expanded'], false);
    assert.equal(r.root.findAll((n) => n.type === 'button' && n.props?.className === 'fmail-right-pane-attach-chip').length, 0);
    await act(async () => { rpToggle.props.onClick(); await settle(); });
    assert.equal(r.root.findByProps({ 'data-testid': 'fmail-right-pane-attachments-toggle' }).props['aria-expanded'], true);
    assert.equal(r.root.findAll((n) => n.type === 'button' && n.props?.className === 'fmail-right-pane-attach-chip').length, 1);
  } finally {
    if (r) await act(async () => r.unmount());
  }
});

test('localReadOnly App loadMailbox skips /send-jobs and /drafts (zero 409 MAIL_NOT_BOUND calls)', async () => {
  const ui = loadUiClient({
    hidden: false,
    body: { appendChild() {} },
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
    querySelector() { return null; },
    createElement() { return { dataset: {}, style: {}, textContent: '', click() {}, remove() {} }; },
    head: { appendChild() {} },
  });
  const requestedPaths = [];
  const snap = {
    initialized: true,
    iamDenied: false,
    offline: false,
    syncInFlight: false,
    statusMessage: '',
    statusNonce: 0,
    toastItem: null,
    quickOverlayOpen: false,
    pendingNavigation: null,
    bootstrap: {
      bound: false,
      localReadOnly: true,
      account: { accountId: 'acc_ro', email: addr('alice'), displayName: 'Alice' },
      capabilities: {
        supportsSentLookup: false,
        supportsOab: false,
        supportsReadState: false,
        supportsAttachmentDownload: false,
        supportsRecall: false,
      },
      settings: null,
      unreadCount: 1,
      activeDraftCount: 0,
      auth: { state: 'needs-login', email: addr('alice'), reason: 'initial', lastVerifiedAt: null },
    },
  };
  const store = {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    announce() {},
    showToast() {},
    setUnreadCount() {},
    setActiveDraftCount() {},
    consumeNavigation: () => null,
    refreshBootstrap: async () => snap.bootstrap,
    startAuth: async () => {},
    cancelAuth: async () => {},
    apiFetch: async (path) => {
      requestedPaths.push(path);
      if (path === '/folders') {
        return {
          ok: true,
          status: 200,
          data: {
            folders: [{ id: '1', name: '收件箱', role: 'inbox', unreadCount: 1, totalCount: 1 }],
            inboxUnreadCount: 1,
          },
        };
      }
      if (path.startsWith('/messages?')) {
        return { ok: true, status: 200, data: { items: [], nextCursor: null } };
      }
      if (path.startsWith('/send-jobs') || path.startsWith('/drafts')) {
        return { ok: false, status: 409, code: 'MAIL_NOT_BOUND', details: { reason: 'initial' } };
      }
      return { ok: true, status: 200, data: {} };
    },
  };
  let r = null;
  try {
    await act(async () => {
      r = TestRenderer.create(React.createElement(ui.App, { store }));
      await settle();
    });
    assert.ok(requestedPaths.includes('/folders'), 'localReadOnly must still load cached folders');
    assert.ok(requestedPaths.some((p) => p.startsWith('/messages?')), 'localReadOnly must still load cached messages');
    assert.equal(requestedPaths.filter((p) => p.startsWith('/send-jobs')).length, 0, 'localReadOnly must not poll /send-jobs');
    assert.equal(requestedPaths.filter((p) => p.startsWith('/drafts')).length, 0, 'localReadOnly must not fetch /drafts');
  } finally {
    if (r) await act(async () => r.unmount());
  }
});
