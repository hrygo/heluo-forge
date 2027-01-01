import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import {
  getBriefingScheduleState,
  MAIL_BRIEFING_SCHEDULE_PROMPT,
  scheduleTagForAccount,
} from '../../src/domain/briefing-schedule.mjs';
import { createDraft, getDraft } from '../../src/domain/drafts.mjs';
import {
  createPriorityRule,
  previewPriorityRecalculation,
} from '../../src/domain/priority-rules.mjs';
import {
  confirmRecallRequest,
  reconcileRecallRequest,
} from '../../src/domain/recall.mjs';
import { parseSearchOperators } from '../../src/domain/search.mjs';
import {
  findSignatureMarkerInText,
  stripSignatureFromHtml,
  stripSignatureFromText,
} from '../../src/domain/signature.mjs';
import {
  applyTemplateById,
  createCustomTemplate,
} from '../../src/domain/templates.mjs';
import { resolveLiveIamAccount } from '../../src/identity.mjs';
import { createMailApiHandler } from '../../src/routes.mjs';
import { ensureAccountBinding, openMailDatabase } from '../../src/store/sqlite.mjs';
import { createSyncRunner } from '../../src/sync-runner.mjs';

const PKG_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const CLIENT_FILE = join(PKG_ROOT, 'lib/client.js');
const NOW = Date.parse('2026-12-31T02:00:00.000Z');
const addr = (local, domain = 'corp.example') => `${local}@${domain}`;
const MAIL_CONFIG = {
  webmailUrl: 'https://mail.corp.example',
  emailDomain: 'corp.example',
  allowedDomains: ['corp.example'],
};

function makeLiveIdentity() {
  return resolveLiveIamAccount({
    iam: {
      getSession: () => ({
        status: 'ready',
        signedIn: true,
        principal: { issuer: 'https://iam.corp.example', subject: 'emp-ux-1' },
      }),
      getIdentityProfile: () => ({ email: addr('alice') }),
    },
    mailConfig: MAIL_CONFIG,
    clock: () => NOW,
  });
}

function seedAccount(db, accountId = 'acc_ux', employeeScope = 'emp-ux-1', email = addr('alice')) {
  ensureAccountBinding(db, {
    accountId,
    employeeScope,
    mailboxEmail: email,
    nowIso: '2026-12-31T00:00:00.000Z',
  });
  db.prepare(
    `INSERT INTO mail_folder (account_id, folder_id, display_name, role, unread_count, updated_at)
     VALUES (?, 'inbox', '收件箱', 'inbox', 1, '2026-12-31T01:00:00.000Z'),
            (?, 'sent', '已发送', 'sent', 0, '2026-12-31T01:00:00.000Z')`,
  ).run(accountId, accountId);
}

function insertMessage(db, {
  accountId,
  messageId,
  ingestSeq = 1,
  folderId = 'inbox',
  serverMid = `srv_${messageId}`,
  spamState = 'clean',
  direction = 'inbound',
  fromName = '张三',
  fromAddr = addr('zhangsan'),
  toJson = JSON.stringify([addr('alice')]),
  subject = '预算复核',
  bodyText = '请确认预算明细。',
  receivedAt = '2026-12-31T01:30:00.000Z',
  hasAttachment = 0,
  attachmentsJson = '[]',
}) {
  db.prepare(
    `INSERT INTO mail_message (
       account_id, message_id, ingest_seq, folder_id, server_mid, spam_state, spam_source, spam_rule_version,
       direction, is_read, from_name, from_addr, to_json, cc_json, subject, snippet, body_text,
       raw_headers_whitelist_json, received_at, has_attachment, attachments_json, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, 'folder_role', 'v1', ?, 0, ?, ?, ?, '[]', ?, ?, ?, '{}', ?, ?, ?, '2026-12-31T01:00:00.000Z')`,
  ).run(accountId, messageId, ingestSeq, folderId, serverMid, spamState, direction, fromName, fromAddr, toJson, subject, bodyText.slice(0, 40), bodyText, receivedAt, hasAttachment, attachmentsJson);
}

function makeReq(method, url, body) {
  const payload = body === undefined ? '' : JSON.stringify(body);
  const stream = Readable.from(payload ? [payload] : []);
  stream.method = method;
  stream.url = url;
  stream.headers = {
    host: '127.0.0.1',
    origin: 'http://127.0.0.1',
    ...(method !== 'GET' ? { 'content-type': 'application/json', 'x-heluo-mail': '1' } : {}),
  };
  return stream;
}

async function callHandler(handler, method, url, body) {
  let status = 200;
  const chunks = [];
  const res = {
    writeHead(s) { status = s; },
    setHeader() {},
    end(chunk) { if (chunk) chunks.push(Buffer.from(chunk)); },
  };
  await handler(makeReq(method, url, body), res);
  return { status, body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') };
}

function fakeReact() {
  const base = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    Fragment: Symbol.for('react.fragment'),
    forwardRef: (render) => render,
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
    useRef: (initial) => ({ current: initial }),
    useEffect: () => {},
    useLayoutEffect: () => {},
    useCallback: (cb) => cb,
    useMemo: (factory) => factory(),
    useId: () => 'fmail-ux-reg',
  };
  return new Proxy(base, { get: (t, k) => (k in t ? t[k] : () => {}) });
}

function loadClient(react) {
  const source = readFileSync(CLIENT_FILE, 'utf8');
  let captured = null;
  const sandbox = {
    window: { __ModuleLoader__: { load(def) { captured = def; } }, addEventListener() {}, removeEventListener() {} },
    document: { hidden: false, head: { appendChild() {} }, querySelector: () => null, createElement: () => ({ dataset: {}, textContent: '', remove() {} }), addEventListener() {}, removeEventListener() {} },
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {},
    URLSearchParams,
    fetch: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ visible: true, reachable: true }) }),
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox, { filename: CLIENT_FILE });
  return captured.factory((name) => {
    if (name === 'react') return react;
    throw new Error(`unexpected require: ${name}`);
  });
}

function collectText(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(collectText).join('');
  if (typeof node.type === 'function') return collectText(node.type(node.props));
  return collectText(node.children);
}

test('Round 2 backend safety: templates $-patterns, nested div signatures, CN direction search, sync fencing, recall lock, and HTML-only quote fallback', async () => {
  const db = openMailDatabase(':memory:');
  try {
    seedAccount(db, 'acc_r2');

    // 1. Templates single-pass callback prevents $-pattern corruption & second-order expansion.
    const tpl = createCustomTemplate(db, {
      accountId: 'acc_r2',
      name: '注入安全模板',
      description: '验证特殊替换符',
      subjectPrefix: '[S]',
      bodyTemplate: '发件人：{{发件人}}；主题：{{主题}}；日期：{{日期}}',
      clock: () => NOW,
    });
    const applied = applyTemplateById(db, {
      accountId: 'acc_r2',
      templateId: tpl.id,
      context: {
        sender: '$$100 $& {{主题}}',
        subject: "$'预算",
        date: '2026-12-31-EXTRA-LONG-UNTRUSTED-DATE-SUFFIX-9999',
      },
      clock: () => NOW,
    });
    assert.equal(applied.text, "发件人：$$100 $& {{主题}}；主题：$'预算；日期：2026-12-31-EXTRA-LONG-UNTRUSTED-");

    // 2. Signature balanced <div> scanner removes nested wrappers without truncating following quote;
    //    text stripper handles leading `-- \n` and trimmed `--\n` without eating single-newline or `---` dividers.
    const nested = '<p>正文</p><div data-mail-block="signature"><div>嵌套签名</div></div><blockquote class="ReferenceQuote">原邮件</blockquote>';
    assert.equal(stripSignatureFromHtml(nested), '<p>正文</p><blockquote class="ReferenceQuote">原邮件</blockquote>');
    assert.equal(stripSignatureFromText('-- \nAlice'), '');
    assert.equal(stripSignatureFromText('\n-- \nAlice'), '');
    assert.equal(stripSignatureFromText('\n--\nAlice'), '');
    assert.equal(stripSignatureFromText('正文\n\n--\nAlice'), '正文');
    assert.equal(stripSignatureFromText('正文\n--\n非签名'), '正文\n--\n非签名');
    assert.equal(stripSignatureFromText('正文\n\n---\n分隔线'), '正文\n\n---\n分隔线');
    assert.deepEqual(findSignatureMarkerInText('-- \nAlice'), { index: 0, contentStart: 4 });

    // 3. Search parses CN direction synonyms.
    assert.equal(parseSearchOperators('方向:收件 预算').operators.direction, 'inbound');
    assert.equal(parseSearchOperators('方向:发信 预算').operators.direction, 'outbound');

    // 4. confirmRecallRequest blocks concurrent duplicate remote recall calls & reconcile rethrows auth mismatch.
    insertMessage(db, { accountId: 'acc_r2', messageId: 'm_rc_r2', folderId: 'sent', direction: 'outbound' });
    db.prepare(
      `INSERT INTO mail_recall_request (
         account_id, recall_id, message_id, server_mid, state, recipients_result_json, created_at, updated_at
       ) VALUES ('acc_r2', 'rc_r2', 'm_rc_r2', 'srv_rc_r2', 'pending_approval', '[]', '2026-12-31T01:00:00.000Z', '2026-12-31T01:00:00.000Z'),
                ('acc_r2', 'rc_r2_auth', 'm_rc_r2', 'srv_rc_r2', 'recall_unverified', '[]', '2026-12-31T01:00:00.000Z', '2026-12-31T01:00:00.000Z')`,
    ).run();
    let releaseRecall = null;
    let recallCalls = 0;
    const recallTransport = {
      capabilities: { available: true, supportsRecall: true },
      recallMessage: () => new Promise((resolve) => {
        recallCalls += 1;
        releaseRecall = resolve;
      }),
    };
    const firstConfirm = confirmRecallRequest(db, { accountId: 'acc_r2', recallId: 'rc_r2', transport: recallTransport, clock: () => NOW });
    await assert.rejects(
      () => confirmRecallRequest(db, { accountId: 'acc_r2', recallId: 'rc_r2', transport: recallTransport, clock: () => NOW }),
      (err) => err.code === 'STALE_REVISION',
    );
    assert.equal(recallCalls, 1);
    releaseRecall({ outcome: 'recalled', recipients: [] });
    assert.equal((await firstConfirm).state, 'recalled');

    await assert.rejects(
      () => reconcileRecallRequest(db, {
        accountId: 'acc_r2',
        recallId: 'rc_r2_auth',
        transport: {
          capabilities: { available: true },
          getRecallStatus: async () => {
            const err = new Error('mismatch');
            err.code = 'AUTH_ACCOUNT_MISMATCH';
            throw err;
          },
        },
        clock: () => NOW,
      }),
      (err) => err.code === 'AUTH_ACCOUNT_MISMATCH',
    );

    // 5. sync-runner returns addedCount/updatedCount and fences commits when connectionSeq changes mid-sync.
    let connSeq = 1;
    const syncMsgs = [{ id: 'srv_sync_1', folderId: 'inbox', direction: 'inbound', isRead: false, from: { name: 'A', email: addr('a') }, to: [addr('alice')], subject: '同步1', snippet: 's', receivedAt: '2026-12-31T01:00:00.000Z' }];
    const runner = createSyncRunner({
      db,
      getConnectionSeq: () => connSeq,
      getTransport: () => ({
        capabilities: { available: true },
        syncFolders: async () => ({ folders: [{ id: 'inbox', name: '收件箱', role: 'inbox', unreadCount: 1 }] }),
        syncMessages: async () => ({ items: syncMsgs, nextCursor: null }),
      }),
      clock: () => NOW,
    });
    const firstSync = await runner.syncAccountMailbox({ accountId: 'acc_r2' });
    assert.equal(firstSync.addedCount, 1);
    assert.equal(firstSync.updatedCount, 0);
    const secondSync = await runner.syncAccountMailbox({ accountId: 'acc_r2' });
    assert.equal(secondSync.addedCount, 0);
    assert.equal(secondSync.updatedCount, 1);

    const fencedRunner = createSyncRunner({
      db,
      getConnectionSeq: () => connSeq,
      getTransport: () => ({
        capabilities: { available: true },
        syncFolders: async () => ({ folders: [{ id: 'inbox', name: '收件箱', role: 'inbox', unreadCount: 2 }] }),
        syncMessages: async () => {
          connSeq += 1;
          return {
            items: [{ id: 'srv_sync_stale', folderId: 'inbox', direction: 'inbound', isRead: false, from: { name: 'B', email: addr('b') }, to: [addr('alice')], subject: '过期同步', snippet: 's', receivedAt: '2026-12-31T01:10:00.000Z' }],
            nextCursor: null,
          };
        },
      }),
      clock: () => NOW,
    });
    await assert.rejects(
      () => fencedRunner.syncAccountMailbox({ accountId: 'acc_r2' }),
      (err) => err.code === 'SESSION_EXPIRED',
    );
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM mail_message WHERE server_mid = 'srv_sync_stale'").get().n, 0);

    // 6. HTML-only reply draft builds quote fallback and appends ReferenceQuote.
    insertMessage(db, {
      accountId: 'acc_r2',
      messageId: 'm_html_only',
      ingestSeq: 99,
      subject: '纯HTML',
      bodyText: '',
    });
    db.prepare('UPDATE mail_message SET body_html_sanitized = ? WHERE account_id = ? AND message_id = ?')
      .run('<p>仅含HTML的正文内容</p>', 'acc_r2', 'm_html_only');
    const htmlDraft = createDraft(db, {
      accountId: 'acc_r2',
      employeeScope: 'emp-ux-1',
      fromEmail: addr('alice'),
      input: {
        kind: 'reply',
        sourceMessageId: 'm_html_only',
        to: [addr('zhangsan')],
        subject: 'Re: 纯HTML',
        text: '好的',
        html: '<p>好的</p>',
      },
      nowIso: '2026-12-31T02:00:00.000Z',
    });
    const savedHtmlDraft = getDraft(db, { accountId: 'acc_r2', draftId: htmlDraft.draftId });
    assert.match(savedHtmlDraft.text, /仅含HTML的正文内容/);
    assert.match(savedHtmlDraft.html ?? '', /<blockquote class="ReferenceQuote">/);
  } finally {
    db.close();
  }
});

test('Round 2 disconnect audit event, briefing paused projection, priority user_manual lock, and RecallModal contact formatting', async () => {
  const db = openMailDatabase(':memory:');
  try {
    const identity = makeLiveIdentity();
    assert.ok(identity);
    seedAccount(db, identity.accountId, identity.employeeScope, identity.canonicalEmail);
    insertMessage(db, { accountId: identity.accountId, messageId: 'm_disc_1' });

    let purgedFilesFor = null;
    const handler = createMailApiHandler({
      db,
      getIam: () => ({
        getSession: () => ({
          status: 'ready',
          signedIn: true,
          principal: { issuer: 'https://iam.corp.example', subject: 'emp-ux-1' },
        }),
        getIdentityProfile: () => ({ email: addr('alice') }),
      }),
      getConnection: () => ({ admit: () => ({ peer: { principal: { kind: 'owner' } } }) }),
      getMailConfig: () => MAIL_CONFIG,
      getTransport: () => ({ capabilities: { available: true } }),
      authController: {
        getAuthSnapshot: () => ({ state: 'connected', email: addr('alice') }),
        disconnect: async () => ({ disconnected: true, state: 'needs-login', email: addr('alice') }),
      },
      attachmentStore: { purgeAccountFiles: (id) => { purgedFilesFor = id; } },
      clock: () => NOW,
    });

    const bad = await callHandler(handler, 'POST', '/mail/v1/auth/disconnect', {});
    assert.equal(bad.status, 400);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM mail_message').get().n, 1);

    const ok = await callHandler(handler, 'POST', '/mail/v1/auth/disconnect', { confirm: true });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.disconnected, true);
    assert.equal(purgedFilesFor, identity.accountId);
    assert.equal(
      db.prepare("SELECT COUNT(*) AS n FROM mail_audit_event WHERE account_id = ? AND action = 'mail.auth.disconnect' AND outcome = 'ok'").get(identity.accountId).n,
      1,
    );

    // briefing-schedule status='paused' must project active=false even when stale active=true is present.
    const pausedState = await getBriefingScheduleState({
      schedule: {
        async create() { return null; },
        async view() { return null; },
        async edit() { return null; },
        async run() { return null; },
        async list() {
          return {
            items: [{
              id: 'sch_paused',
              title: scheduleTagForAccount('acc_paused'),
              prompt: MAIL_BRIEFING_SCHEDULE_PROMPT,
              status: 'paused',
              active: true,
              kind: 'daily',
              time: '08:30',
              timeZone: 'Asia/Shanghai',
            }],
            shown: 1,
            total: 1,
            limit: 100,
            offset: 0,
          };
        },
      },
      accountId: 'acc_paused',
    });
    assert.equal(pausedState.task?.status, 'paused');
    assert.equal(pausedState.task?.active, false);

    // priority-rules skips spam + manual/user_manual rows and counts clean rows only.
    seedAccount(db, 'acc_eval', 'emp-eval', addr('eval'));
    insertMessage(db, { accountId: 'acc_eval', messageId: 'm_c1', ingestSeq: 1, spamState: 'clean', subject: '加急审批' });
    insertMessage(db, { accountId: 'acc_eval', messageId: 'm_s1', ingestSeq: 2, spamState: 'spam', subject: '加急广告' });
    insertMessage(db, { accountId: 'acc_eval', messageId: 'm_m1', ingestSeq: 3, spamState: 'clean', subject: '加急人工' });
    insertMessage(db, { accountId: 'acc_eval', messageId: 'm_um1', ingestSeq: 4, spamState: 'clean', subject: '加急锁定' });
    db.prepare(
      `INSERT INTO mail_triage (account_id, message_id, priority, priority_source, triage_state, updated_at)
       VALUES ('acc_eval', 'm_m1', 'P2', 'manual', 'open', '2026-12-31T01:00:00.000Z'),
              ('acc_eval', 'm_um1', 'P1', 'user_manual', 'open', '2026-12-31T01:00:00.000Z')`,
    ).run();
    createPriorityRule(db, {
      accountId: 'acc_eval',
      mode: 'fixed',
      targetPriority: 'P0',
      label: '加急规则',
      match: { subjectKeywords: ['加急'] },
      clock: () => NOW,
    });
    const preview = previewPriorityRecalculation(db, 'acc_eval', [addr('eval')]);
    assert.equal(preview.evaluatedCount, 3);
    assert.equal(preview.skippedManualCount, 2);
    assert.equal(preview.changedCount, 1);
    assert.equal(preview.samples[0].messageId, 'm_c1');
  } finally {
    db.close();
  }

  // RecallModal formats contact objects cleanly without [object Object].
  const react = fakeReact();
  const mod = loadClient(react);
  const recallTree = mod.RecallModal({
    open: true,
    message: {
      id: 'm_obj_to',
      folderId: 'sent',
      subject: '撤回对象',
      from: { name: 'Alice', email: addr('alice') },
      to: [{ name: '李四', email: addr('lisi') }],
      receivedAt: '2026-12-31T01:00:00.000Z',
      isRead: true,
      hasHtml: false,
      recall: null,
    },
    store: {
      getSnapshot: () => ({ initialized: true, iamDenied: false, offline: false, bootstrap: null, statusMessage: '' }),
      subscribe: () => () => {},
      apiFetch: async () => ({ ok: true, status: 200, data: { items: [] } }),
    },
    onClose() {},
    onRecallUpdated() {},
  });
  const text = collectText(recallTree);
  assert.ok(text.includes(addr('lisi')));
  assert.equal(text.includes('[object Object]'), false);
});
