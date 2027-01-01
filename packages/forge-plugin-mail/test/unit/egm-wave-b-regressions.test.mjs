import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import React from 'react';
import { act, create } from 'react-test-renderer';
import { DSH_DARK_PALETTE, DSH_LIGHT_PALETTE } from '@heluo/forge-ui/tokens';

import { evaluateDraftDlp } from '../../src/domain/dlp.mjs';
import { DEFAULT_MAIL_WORKSPACE_TITLE, LEGACY_MAIL_WORKSPACE_TITLE } from '../../src/domain/mail-workspace.mjs';
import { renderOfficeAttachmentToPdf } from '../../src/domain/office-kit-preview.mjs';
import { buildZipArchiveAsync, openZipArchive } from '../../src/domain/zip-codec.mjs';
import { closeMailDatabase, ensureAccountBinding, openMailDatabase } from '../../src/store/sqlite.mjs';
import { createSyncRunner } from '../../src/sync-runner.mjs';
import { createHostCoremailTransport } from '../../src/transport/host-coremail.mjs';

const PKG_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const REPO_ROOT = resolve(PKG_ROOT, '../..');
const CLIENT_FILE = join(PKG_ROOT, 'lib/client.js');
const RULE_VER = `sha256:${createHash('sha256').update('egm-wb-rules').digest('hex')}`;
const addr = (local, domain = 'corp.example') => `${local}@${domain}`;

function loadBuiltClient() {
  const source = readFileSync(CLIENT_FILE, 'utf8');
  let captured = null;
  const sandbox = {
    window: {
      __ModuleLoader__: { load(definition) { captured = definition; } },
      addEventListener() {},
      removeEventListener() {},
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    },
    document: {
      hidden: false,
      head: { appendChild() {}, removeChild() {} },
      createElement: () => ({ dataset: {}, setAttribute() {}, remove() {}, textContent: '' }),
      addEventListener() {},
      removeEventListener() {},
    },
    navigator: { onLine: true, clipboard: { writeText: async () => {} } },
    AbortController,
    Headers,
    Response,
    URL,
    URLSearchParams,
    console,
    setTimeout,
    clearTimeout,
    fetch: async () => ({ ok: false, status: 503, text: async () => '{}' }),
  };
  sandbox.self = sandbox.window;
  vm.runInNewContext(source, sandbox, { filename: 'client.js' });
  assert.ok(captured);
  return captured.factory((name) => {
    if (name === 'react') return React;
    throw new Error(`unexpected import ${name}`);
  });
}

test('EGM-B10: forge-ui border polarity matches DSH 0.4.0-rc.2 (l1 < l2 < l3 < l4), mail CSS bugs fixed, and ui-registry scans all 8 mail CSS files', () => {
  for (const [label, pal] of [['light', DSH_LIGHT_PALETTE], ['dark', DSH_DARK_PALETTE]]) {
    const a1 = pal['--dsw-alias-border-l1'][3];
    const a2 = pal['--dsw-alias-border-l2'][3];
    const a3 = pal['--dsw-alias-border-l3'][3];
    const a4 = pal['--dsw-alias-border-l4'][3];
    assert.ok(a1 < a2 && a2 < a3 && a3 < a4, `${label} border alpha must increase monotonically: ${[a1, a2, a3, a4]}`);
  }
  const listReaderCss = readFileSync(join(PKG_ROOT, 'src/ui/styles/list-reader.css'), 'utf8');
  assert.equal(listReaderCss.includes('auto none auto 74px'), false);
  assert.ok(listReaderCss.includes('contain-intrinsic-size: auto 74px;'));

  const layoutCss = readFileSync(join(PKG_ROOT, 'src/ui/styles/layout.css'), 'utf8');
  assert.ok(layoutCss.includes('width: clamp(276px, 26cqi, 328px);'));
  assert.equal(/@container fmail-root \(max-width: 720px\)\s*\{\s*\.fmail-root\s*\{/u.test(layoutCss), false);
  assert.ok(layoutCss.includes('.fmail-ws-mark {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  color: var(--dsw-alias-state-business-primary);'));

  const tokensCss = readFileSync(join(PKG_ROOT, 'src/ui/styles/tokens.css'), 'utf8');
  assert.ok(tokensCss.includes('--fmail-dur-instant: 0.01ms;'));

  const registrySrc = readFileSync(join(REPO_ROOT, 'scripts/lib/ui-registry.mjs'), 'utf8');
  for (const file of ['tokens.css', 'layout.css', 'list-reader.css', 'compose.css', 'overlays.css', 'capsule-overlay.css', 'workbench.css', 'chat-cards.css']) {
    assert.ok(registrySrc.includes(`'src/ui/styles/${file}'`), `ui-registry must include ${file}`);
  }
});

test('EGM-M05: MailEmbeddedChatPane retries unavailable fillSessionDraft and surfaces copy fallback bar', async () => {
  const ui = loadBuiltClient();
  let fillAttempts = 0;
  const listeners = new Set();
  const state = {
    iamDenied: false,
    offline: false,
    bootstrap: { bound: true, auth: { state: 'connected', email: addr('alice'), reason: null, lastVerifiedAt: '2027-01-01T00:00:00.000Z' }, capabilities: {}, unreadCount: 0, activeDraftCount: 0 },
    embeddedChat: {
      open: true,
      sessionId: 'sid_emb',
      workspaceId: 'ws_emb',
      workspaceTitle: '小原邮件工作区',
      linkedMessageId: null,
      linkedFolderId: null,
      linkedSubject: null,
      pendingPrompt: '请总结这封邮件的重点',
      pendingShortPrompt: null,
      pendingReference: null,
      pendingPromptNonce: 1,
      resumed: false,
      status: 'ready',
      error: null,
    },
  };
  const store = {
    getSnapshot: () => state,
    subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    setEmbeddedChatState: (patch) => { state.embeddedChat = { ...state.embeddedChat, ...patch }; for (const fn of listeners) fn(); },
    announce() {},
  };
  const bridge = {
    isAvailable: () => true,
    getWorkspaceMeta: () => ({ id: 'ws_emb', title: '小原邮件工作区' }),
    listWorkspaceSessions: () => [{ sessionId: 'sid_emb', title: '会话 1', updatedAt: '2027-01-01T00:00:00.000Z' }],
    subscribeWorkspaceSessions: () => () => {},
    retainSession: (sid) => ({ sessionId: sid, release() {} }),
    releaseActiveSession() {},
    fillSessionDraft: async () => {
      fillAttempts += 1;
      return 'unavailable';
    },
  };
  const SessionProvider = ({ children }) => React.createElement(React.Fragment, null, children);
  let r;
  await act(async () => {
    r = create(React.createElement(ui.MailEmbeddedChatPane, {
      store,
      bridge,
      SessionProvider,
      renderSlot: () => React.createElement('div', null, 'chat-slot'),
    }));
  });
  await act(async () => {
    await new Promise((res) => setTimeout(res, 1050));
  });
  try {
    assert.ok(fillAttempts >= 4, `expected initial + 3 retries, got ${fillAttempts}`);
    const fallback = r.root.findByProps({ 'data-testid': 'fmail-embedded-copy-fallback' });
    assert.ok(fallback);
  } finally {
    await act(async () => r.unmount());
  }
});

test('EGM-M06: officeKit singleflight + 50 MB PDF ceiling, async ZIP codec, and sync-runner inbox-first per-folder isolation', async () => {
  // Singleflight deduplication
  let convertCalls = 0;
  const pdfHead = Buffer.from('%PDF-1.7\nhello');
  const fakeKit = {
    convert: async () => {
      convertCalls += 1;
      await new Promise((r) => setTimeout(r, 25));
      return { pdf: pdfHead, missingFonts: [] };
    },
  };
  const [r1, r2] = await Promise.all([
    renderOfficeAttachmentToPdf({ officeKit: fakeKit, accountId: 'a1', messageId: 'm1', attachmentId: 'att1', extension: 'docx', buffer: Buffer.from('abc'), version: 'v1' }),
    renderOfficeAttachmentToPdf({ officeKit: fakeKit, accountId: 'a1', messageId: 'm1', attachmentId: 'att1', extension: 'docx', buffer: Buffer.from('abc'), version: 'v1' }),
  ]);
  assert.equal(convertCalls, 1);
  assert.deepEqual(r1.pdf, r2.pdf);

  // 50 MB PDF ceiling
  const hugePdf = Buffer.alloc(50 * 1024 * 1024 + 1);
  hugePdf.write('%PDF-1.7', 0, 'ascii');
  await assert.rejects(
    () => renderOfficeAttachmentToPdf({
      officeKit: { convert: async () => ({ pdf: hugePdf }) },
      accountId: 'a1',
      messageId: 'm2',
      attachmentId: 'att2',
      extension: 'docx',
      buffer: Buffer.from('abc'),
      version: 'v2',
    }),
    (err) => err?.code === 'INVALID_INPUT' && err?.details?.reason === 'too-large-for-preview',
  );

  // Async ZIP round-trip
  const zipBuf = await buildZipArchiveAsync([{ name: 'note.txt', data: Buffer.from('hello async zip') }]);
  const archive = openZipArchive(zipBuf);
  assert.equal(archive.readEntry('note.txt').toString('utf8'), 'hello async zip');

  // sync-runner inbox-first & secondary folder error isolation
  const db = openMailDatabase(':memory:');
  try {
    ensureAccountBinding(db, { accountId: 'acc_sync', employeeScope: 'iss:sync', mailboxEmail: addr('alice'), nowIso: '2027-01-01T00:00:00.000Z' });
    const callOrder = [];
    const runner = createSyncRunner({
      db,
      getTransport: () => ({
        capabilities: { available: true, supportsFolderRole: true },
        syncFolders: async () => ({
          folders: [
            { id: 'custom_1', name: '其他', role: 'custom', unreadCount: 0 },
            { id: 'inbox', name: '收件箱', role: 'inbox', unreadCount: 1 },
          ],
        }),
        syncMessages: async ({ folderId }) => {
          callOrder.push(folderId);
          if (folderId === 'custom_1') {
            const err = new Error('transient');
            err.code = 'TRANSPORT_UNAVAILABLE';
            throw err;
          }
          return {
            items: [{ serverMid: 'sm_inbox_1', subject: '首屏来信', fromAddr: addr('bob'), receivedAt: '2027-01-01T08:00:00.000Z', isRead: false }],
            nextCursor: null,
            total: 1,
          };
        },
      }),
    });
    const res = await runner.syncAccountMailbox({ accountId: 'acc_sync' });
    assert.deepEqual(callOrder, ['inbox', 'custom_1']);
    assert.equal(res.addedCount, 1);
    assert.equal(res.partialErrors?.length, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM mail_message WHERE account_id = 'acc_sync'").get().c, 1);
  } finally {
    closeMailDatabase(db);
  }
});

test('EGM-M07: workspace display rename keeps legacy title, cordis declares profileContext, and non-TRS 500 fallback retries', async () => {
  assert.equal(DEFAULT_MAIL_WORKSPACE_TITLE, '小原邮件工作区');
  assert.equal(LEGACY_MAIL_WORKSPACE_TITLE, '小原邮件WS');
  const cordisYaml = readFileSync(join(PKG_ROOT, 'cordis.patch.yml'), 'utf8');
  assert.match(cordisYaml, /profileContext:\s*true/u);

  const src = readFileSync(join(PKG_ROOT, 'src/transport/host-coremail.mjs'), 'utf8');
  assert.match(src, /if \(Number\(fb\.statusCode \?\? 0\) >= 500\)\s*\{\s*throw transportUnavailableError\(true\);/u);
  assert.equal(typeof createHostCoremailTransport, 'function');
});

test('EGM-M10 & Decision 4: ComposerCapsule meta/double click opens panel, MailRightPane locks spam, and Reader places collapsed attachments above body', async () => {
  const ui = loadBuiltClient();
  let openedPanel = 0;
  let toggledRight = 0;
  const capsuleStore = {
    getSnapshot: () => ({
      initialized: true,
      iamDenied: false,
      offline: false,
      bootstrap: { bound: true, auth: { state: 'connected', email: addr('alice'), reason: null, lastVerifiedAt: '2027-01-01T00:00:00.000Z' }, capabilities: {}, unreadCount: 2, activeDraftCount: 0 },
    }),
    subscribe: () => () => {},
    openMailPanel: () => { openedPanel += 1; return true; },
    toggleRightPane: () => { toggledRight += 1; return true; },
  };
  let capRenderer;
  await act(async () => {
    capRenderer = create(React.createElement(ui.ComposerCapsule, { store: capsuleStore }));
  });
  try {
    const openBtn = capRenderer.root.findByProps({ className: 'fmail-capsule-open' });
    await act(async () => { openBtn.props.onClick({ metaKey: true, ctrlKey: false }); });
    await act(async () => { openBtn.props.onDoubleClick(); });
    assert.equal(openedPanel, 2);
    assert.equal(toggledRight, 0);
  } finally {
    await act(async () => capRenderer.unmount());
  }

  // Reader places attachment bar BEFORE the message .fmail-reader-body (skip loading skeleton at top of component).
  const readerSrc = readFileSync(join(PKG_ROOT, 'src/ui/Reader.tsx'), 'utf8');
  const attIdx = readerSrc.indexOf('className="fmail-reader-attachments-below"');
  const bodyIdx = readerSrc.indexOf('className="fmail-reader-body" data-spam-locked=');
  assert.ok(attIdx > 0 && bodyIdx > 0 && attIdx < bodyIdx, 'collapsed attachment bar must render above .fmail-reader-body');

  // MailRightPane spam banner & disabled attachment chips
  const rightPaneSrc = readFileSync(join(PKG_ROOT, 'src/ui/MailRightPane.tsx'), 'utf8');
  assert.ok(rightPaneSrc.includes('data-testid="fmail-right-pane-spam-banner"'));
  assert.ok(rightPaneSrc.includes('disabled={attachLocked}'));
});

test('EGM-N02 & EGM-N05: trigger dispose unsubscribes store and DLP does not double-charge text + html', () => {
  const ui = loadBuiltClient();
  let unsubCalls = 0;
  const src = ui.createMailReferenceTriggerSource({
    store: {
      getSnapshot: () => ({ iamDenied: false, offline: false, bootstrap: null }),
      subscribe: () => () => { unsubCalls += 1; },
      apiFetch: async () => ({ ok: false, status: 404, code: 'NOT_FOUND' }),
    },
  });
  assert.equal(typeof src.dispose, 'function');
  src.dispose();
  assert.equal(unsubCalls, 1);

  const policy = {
    contentScanInfo: () => ({ schema: 'heluo.policy.content-scan.v1', state: 'verified', ruleSetVersion: RULE_VER, maxPayloadBytes: 100 }),
    scanContent: () => ({ schema: 'heluo.policy.content-scan.v1', state: 'verified', ruleSetVersion: RULE_VER, maxPayloadBytes: 100, findings: [], hard: [], confirm: [], soft: [], skipped: [], truncated: false }),
  };
  const dlpRes = evaluateDraftDlp({
    policy,
    subject: 'hi',
    text: 'a'.repeat(70),
    html: `<p>${'a'.repeat(70)}</p>`,
  });
  assert.equal(dlpRes.outcome, 'pass');
});
