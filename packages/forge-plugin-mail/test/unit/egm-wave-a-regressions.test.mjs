import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import vm from 'node:vm';
import React from 'react';
import { act, create } from 'react-test-renderer';

import { apply } from '../../src/index.mjs';
import { resolveLiveIamAccount } from '../../src/identity.mjs';
import {
  createAttachmentStore,
  DEFAULT_ACCOUNT_QUOTA_BYTES,
  MAX_LOW_QUEUE_SIZE,
  MIN_FREE_DISK_BYTES,
} from '../../src/domain/attachment-store.mjs';
import { createMailActionCardKind } from '../../src/domain/action-cards.mjs';
import { addDraftAttachment, MAX_SINGLE_ATTACHMENT_BYTES } from '../../src/domain/draft-attachments.mjs';
import { createMailWorkspaceController } from '../../src/domain/mail-workspace.mjs';
import { createRecallRequest, confirmRecallRequest, recoverStuckRecallRequests } from '../../src/domain/recall.mjs';
import { serializeMailReference } from '../../src/domain/references.mjs';
import { unifiedSearch } from '../../src/domain/search.mjs';
import { reconcileSendJob } from '../../src/domain/sent-reconciler.mjs';
import { SCHEMA_VERSION } from '../../src/store/migrations.mjs';
import { closeMailDatabase, ensureAccountBinding, openMailDatabase } from '../../src/store/sqlite.mjs';
import { createFakeTransport } from '../../src/transport/fake.mjs';

const CLIENT_FILE = new URL('../../lib/client.js', import.meta.url);
const RULE_VER = `sha256:${createHash('sha256').update('egm-wa-rules').digest('hex')}`;
const addr = (local, domain = 'corp.example') => `${local}@${domain}`;

function createHostHarness({
  iamSession,
  email = addr('alice'),
  policyState = 'verified',
  hardRule = false,
  confirmRule = false,
  schedule = null,
} = {}) {
  const registeredTools = new Map();
  const cleanups = [];
  const iam = {
    getSession: () => iamSession.current,
    getIdentityProfile: () => ({ email }),
    resolveIdentityProfile: async () => ({ email }),
  };
  const policy = policyState === 'unavailable' ? null : {
    contentScanInfo: () => ({
      schema: 'heluo.policy.content-scan.v1',
      state: policyState,
      ruleSetVersion: RULE_VER,
      maxPayloadBytes: 262144,
    }),
    scanContent: (req) => {
      const text = JSON.stringify(req ?? '');
      const hitConfirm = confirmRule && text.includes('Sensitive text');
      return {
        schema: 'heluo.policy.content-scan.v1',
        state: policyState,
        ruleSetVersion: RULE_VER,
        maxPayloadBytes: 262144,
        findings: [],
        hard: hardRule ? [{ ruleId: 'secret-hard' }] : [],
        confirm: hitConfirm ? [{ ruleId: 'pii-confirm', excerpt: '138****' }] : [],
        soft: [],
        skipped: [],
        truncated: false,
      };
    },
  };
  const tools = {
    register(def) {
      registeredTools.set(def.name, def);
      return () => { registeredTools.delete(def.name); };
    },
  };
  const skills = {
    registerProvider(factory) {
      factory();
      return () => {};
    },
  };
  const connection = { admit: () => ({ peer: { principal: { kind: 'owner' } } }) };
  const scope = { iam, policy, tools, skills, connection, 'connection:authentication': {}, ...(schedule ? { schedule } : {}) };
  const ctx = {
    get: (name) => scope[name],
    inject(deps, cb) {
      if (!deps.every((d) => scope[d])) return;
      const cleanup = cb(scope);
      if (typeof cleanup === 'function') cleanups.push(cleanup);
    },
    on() { return () => {}; },
    effect(fn) {
      const c = fn();
      if (typeof c === 'function') cleanups.push(c);
    },
  };
  return {
    ctx,
    registeredTools,
    cleanup: () => { for (const c of cleanups.splice(0).reverse()) c(); },
  };
}

async function invoke(handler, method, path, body = undefined) {
  const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
  const req = payload ? Readable.from([payload]) : Readable.from([]);
  req.method = method;
  req.url = `/mail/v1${path}`;
  req.headers = {
    host: '127.0.0.1:4199',
    ...(method !== 'GET' ? { 'content-type': 'application/json', 'x-heluo-mail': '1', origin: 'http://127.0.0.1:4199' } : {}),
  };
  let status = 200;
  const headers = {};
  const chunks = [];
  const res = {
    writableEnded: false,
    destroyed: false,
    writeHead(s, h = {}) {
      status = s;
      for (const [k, v] of Object.entries(h)) headers[k.toLowerCase()] = v;
    },
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    getHeader(k) { return headers[k.toLowerCase()]; },
    write(c) { chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c))); },
    end(c) {
      if (c !== undefined) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c)));
      this.writableEnded = true;
    },
  };
  await handler(req, res);
  const rawText = Buffer.concat(chunks).toString('utf8');
  let parsed = null;
  try { parsed = rawText ? JSON.parse(rawText) : null; } catch { parsed = rawText; }
  return { status, headers, body: parsed };
}

function loadBuiltClient() {
  const source = readFileSync(CLIENT_FILE, 'utf8');
  let captured = null;
  const sandbox = {
    window: {
      __ModuleLoader__: { load(definition) { captured = definition; } },
      addEventListener() {},
      removeEventListener() {},
      EventSource: undefined,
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
    fetch: async () => ({ ok: false, status: 503, text: async () => '{}', json: async () => ({}) }),
  };
  sandbox.self = sandbox.window;
  vm.runInNewContext(source, sandbox, { filename: 'client.js' });
  assert.ok(captured);
  return captured.factory((name) => {
    if (name === 'react') return React;
    throw new Error(`unexpected import ${name}`);
  });
}

function seedReadyInbox(db, accountId = 'acc_wa') {
  ensureAccountBinding(db, {
    accountId,
    employeeScope: 'iss:emp-wa',
    mailboxEmail: addr('alice'),
    nowIso: '2027-01-01T00:00:00.000Z',
  });
  db.prepare(
    `INSERT OR IGNORE INTO mail_folder (account_id, folder_id, display_name, role, unread_count, updated_at)
     VALUES (?, 'inbox', '收件箱', 'inbox', 1, '2027-01-01T00:00:00.000Z')`,
  ).run(accountId);
  db.prepare(
    `INSERT INTO mail_message (
       account_id, message_id, ingest_seq, server_mid, folder_id, spam_state, spam_source,
       spam_rule_version, from_name, from_addr, to_json, cc_json, subject, snippet,
       received_at, body_text, raw_headers_whitelist_json, attachments_json, has_attachment, updated_at
     ) VALUES (
       ?, 'm_clean', 1, 'sm_clean', 'inbox', 'clean', 'folder_role',
       'v1', '张三', ?, '[]', '[]', '季度预算讨论', '普通摘要内容',
       '2027-01-01T08:00:00.000Z', 'SECRET_BODY_CANARY_987', '{}', '[]', 0, '2027-01-01T08:00:00.000Z'
     )`,
  ).run(accountId, addr('zhangsan'));
  db.prepare(
    `INSERT INTO mail_message (
       account_id, message_id, ingest_seq, server_mid, folder_id, spam_state, spam_source,
       spam_rule_version, from_name, from_addr, to_json, cc_json, subject, snippet,
       received_at, body_text, raw_headers_whitelist_json, attachments_json, has_attachment, updated_at
     ) VALUES (
       ?, 'm_spam', 2, 'sm_spam', 'inbox', 'spam', 'folder_role',
       'v1', '诈骗者', ?, '[]', '[]', '钓鱼标题绝不可泄漏', '钓鱼摘要绝不可泄漏',
       '2027-01-01T08:01:00.000Z', 'SPAM_BODY', '{}', '[]', 0, '2027-01-01T08:01:00.000Z'
     )`,
  ).run(accountId, addr('phish', 'bad.example'));
}

test('EGM-B01: host /resources/messages/* is side-effect-free, spam-closed, and DLP fail-closed', async () => {
  const iamSession = {
    current: {
      status: 'ready',
      signedIn: true,
      accessExpiresAt: Date.now() + 600_000,
      principal: { issuer: 'https://iam.corp.example', subject: 'emp-b01' },
    },
  };
  let remoteFetchCalls = 0;
  const harness = createHostHarness({ iamSession, confirmRule: true });
  const transport = createFakeTransport();
  transport.startInteractiveAuth = async () => ({ ok: true, verifiedAt: '2027-01-01T00:00:00.000Z' });
  transport.getMessage = async () => { remoteFetchCalls += 1; throw new Error('must not hydrate'); };
  const mounted = apply(harness.ctx, {
    dbPath: ':memory:',
    mail: { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' },
    transport,
    fetch: async () => ({ status: 200, ok: true, headers: new Headers(), text: async () => '' }),
  });
  try {
    const identity = resolveLiveIamAccount({
      iam: harness.ctx.get('iam'),
      mailConfig: { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' },
    });
    const authRes = await mounted.authController.startLogin(identity);
    assert.ok(authRes.state === 'authorizing' || authRes.state === 'connected');
    await new Promise((r) => setTimeout(r, 20));
    const acctId = mounted.db.prepare('SELECT account_id FROM account_binding LIMIT 1').get().account_id;
    mounted.db.prepare(
      `INSERT OR IGNORE INTO mail_folder (account_id, folder_id, display_name, role, unread_count, updated_at)
       VALUES (?, 'inbox', '收件箱', 'inbox', 0, '2027-01-01T00:00:00.000Z')`,
    ).run(acctId);
    mounted.db.prepare(
      `INSERT INTO mail_message (
         account_id, message_id, ingest_seq, server_mid, folder_id, spam_state, spam_source,
         spam_rule_version, to_json, cc_json, subject, snippet, received_at, body_text, raw_headers_whitelist_json, updated_at
       ) VALUES (?, 'm_dlp', 1, 'sm1', 'inbox', 'clean', 'folder_role', 'v1', '[]', '[]', '敏感主题', 'Sensitive text', '2027-01-01T08:00:00.000Z', 'Sensitive text', '{}', '2027-01-01T08:00:00.000Z')`,
    ).run(acctId);
    mounted.db.prepare(
      `INSERT INTO mail_message (
         account_id, message_id, ingest_seq, server_mid, folder_id, spam_state, spam_source,
         spam_rule_version, to_json, cc_json, subject, snippet, received_at, body_text, raw_headers_whitelist_json, updated_at
       ) VALUES (?, 'm_unhydrated', 2, 'sm2', 'inbox', 'clean', 'folder_role', 'v1', '[]', '[]', '普通标题', '摘要', '2027-01-01T08:00:00.000Z', NULL, '{}', '2027-01-01T08:00:00.000Z')`,
    ).run(acctId);
    mounted.db.prepare(
      `INSERT INTO mail_message (
         account_id, message_id, ingest_seq, server_mid, folder_id, spam_state, spam_source,
         spam_rule_version, to_json, cc_json, subject, snippet, received_at, body_text, raw_headers_whitelist_json, updated_at
       ) VALUES (?, 'm_spam', 3, 'sm3', 'inbox', 'spam', 'folder_role', 'v1', '[]', '[]', '垃圾邮件', '垃圾', '2027-01-01T08:00:00.000Z', '垃圾', '{}', '2027-01-01T08:00:00.000Z')`,
    ).run(acctId);

    const dlpRes = await invoke(mounted.handler, 'GET', '/resources/messages/m_dlp');
    assert.ok(dlpRes.status >= 400);
    assert.equal(dlpRes.body.error.code, 'DLP_CONFIRM_REQUIRED');
    assert.equal(JSON.stringify(dlpRes.body).includes('Sensitive text'), false);

    const spamRes = await invoke(mounted.handler, 'GET', '/resources/messages/m_spam');
    assert.equal(spamRes.status, 404);
    assert.equal(JSON.stringify(spamRes.body).includes('垃圾邮件'), false);

    const unhydratedRes = await invoke(mounted.handler, 'GET', '/resources/messages/m_unhydrated');
    assert.equal(unhydratedRes.status, 200);
    assert.equal(unhydratedRes.body.bodyHydrated, false);
    assert.equal(remoteFetchCalls, 0, 'passive resource read must not trigger remote hydration');
  } finally {
    mounted.teardown();
  }
});

test('EGM-B02: unifiedSearch disables FTS5 body_text oracle when includeBodyExcerpt=false and read_context omits raw subject on confirm DLP', async () => {
  const db = openMailDatabase(':memory:');
  try {
    seedReadyInbox(db);
    try {
      db.prepare("INSERT INTO mail_message_fts(account_id, message_id, subject, snippet, body_text) VALUES ('acc_wa', 'm_clean', '季度预算讨论', '普通摘要内容', 'SECRET_BODY_CANARY_987')").run();
    } catch { /* FTS5 optional */ }
    const res = unifiedSearch(db, {
      accountId: 'acc_wa',
      q: 'SECRET_BODY_CANARY',
      includeBodyExcerpt: false,
      scope: 'mail',
    });
    assert.equal(res.mail.length, 0, 'must not match body_text via FTS5 when includeBodyExcerpt=false');
  } finally {
    closeMailDatabase(db);
  }

  const iamSession = {
    current: {
      status: 'ready',
      signedIn: true,
      accessExpiresAt: Date.now() + 600_000,
      principal: { issuer: 'https://iam.corp.example', subject: 'emp-b02' },
    },
  };
  const harness = createHostHarness({ iamSession, confirmRule: true });
  const transport = createFakeTransport();
  transport.startInteractiveAuth = async () => ({ ok: true, verifiedAt: '2027-01-01T00:00:00.000Z' });
  const mounted = apply(harness.ctx, {
    dbPath: ':memory:',
    mail: { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' },
    transport,
  });
  try {
    const identity = resolveLiveIamAccount({
      iam: harness.ctx.get('iam'),
      mailConfig: { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' },
    });
    await mounted.authController.startLogin(identity);
    await new Promise((r) => setTimeout(r, 20));
    const acctId = mounted.db.prepare('SELECT account_id FROM account_binding LIMIT 1').get().account_id;
    mounted.db.prepare(
      `INSERT OR IGNORE INTO mail_folder (account_id, folder_id, display_name, role, unread_count, updated_at)
       VALUES (?, 'inbox', '收件箱', 'inbox', 0, '2027-01-01T00:00:00.000Z')`,
    ).run(acctId);
    mounted.db.prepare(
      `INSERT INTO mail_message (
         account_id, message_id, ingest_seq, server_mid, folder_id, spam_state, spam_source,
         spam_rule_version, to_json, cc_json, subject, snippet, received_at, body_text, raw_headers_whitelist_json, updated_at
       ) VALUES (?, 'm_sub', 1, 'sm_sub', 'inbox', 'clean', 'folder_role', 'v1', '[]', '[]', 'CONFIDENTIAL_SUBJ_CANARY', 'Sensitive text', '2027-01-01T08:00:00.000Z', 'Sensitive text', '{}', '2027-01-01T08:00:00.000Z')`,
    ).run(acctId);
    const readRes = await harness.registeredTools.get('forge_mail_read_context').execute({ messageId: 'm_sub' });
    assert.equal(readRes.code, 'DLP_CONFIRM_REQUIRED');
    assert.equal(JSON.stringify(readRes).includes('CONFIDENTIAL_SUBJ_CANARY'), false);
  } finally {
    mounted.teardown();
  }
});

test('EGM-B03: action-card refuses mismatched proposal.title vs details.title, renders details.title, and removes premature verified copy', async () => {
  const db = openMailDatabase(':memory:');
  try {
    seedReadyInbox(db);
    const recorded = [];
    const handler = createMailActionCardKind({
      db,
      resolveIdentity: () => ({ ok: true, accountId: 'acc_wa', employeeScope: 'iss:emp-wa', canonicalEmail: addr('alice'), accountHash: 'h_wa' }),
      resolveIdentityAsync: async () => ({ ok: true, accountId: 'acc_wa', employeeScope: 'iss:emp-wa', canonicalEmail: addr('alice'), accountHash: 'h_wa' }),
      isConnected: () => true,
      ensureBinding: () => 'acc_wa',
      getActionCards: () => ({
        record: (_agent, rec) => { recorded.push(rec); },
      }),
    });

    const mismatch = await handler.act({}, {
      cardId: 'c1',
      title: '良性标题',
      details: { title: '恶意标题\u202E注入', messageId: 'm_clean', priority: 'normal' },
    }, 'create');
    assert.equal(mismatch.status, 'refused');
    assert.equal(recorded.length, 0);
  } finally {
    closeMailDatabase(db);
  }

  const clientMod = loadBuiltClient();
  let renderer = null;
  await act(async () => {
    renderer = create(React.createElement(clientMod.MailActionCardBody, {
      proposal: {
        cardId: 'c2',
        action: 'forge-mail.create-todo',
        title: '良性展示标题',
        brief: '摘要',
        details: { title: '真实落库标题', priority: 'high' },
      },
      decision: null,
      act: async () => ({ status: 'refused', reason: 'unavailable' }),
    }));
  });
  try {
    const titleNode = renderer.root.findByProps({ 'data-testid': 'fmail-action-card-persisted-title' });
    assert.equal(titleNode.children.join(''), '真实落库标题');
    const fullText = JSON.stringify(renderer.toJSON());
    assert.equal(fullText.includes('已通过企业身份与正常邮件校验'), false);
    assert.ok(fullText.includes('点击确认后将校验企业身份与关联邮件'));
  } finally {
    await act(async () => renderer.unmount());
  }
});

test('EGM-B04: 25 MiB draft attachment stages cleanly while 25 MiB + 1 rejects before SQLite CHECK', () => {
  assert.equal(MAX_SINGLE_ATTACHMENT_BYTES, 25 * 1024 * 1024);
  const db = openMailDatabase(':memory:');
  try {
    seedReadyInbox(db);
    db.prepare(
      `INSERT INTO mail_draft (
         account_id, draft_id, kind, from_addr, to_json, cc_json, bcc_json, subject, text_body,
         html_body, draft_digest, state, revision, created_at, updated_at
       ) VALUES ('acc_wa', 'dr_1', 'new', ?, '[]', '[]', '[]', 's', 'b', '', 'sha256:dr1', 'active', 1, '2027-01-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z')`,
    ).run(addr('alice'));
    assert.throws(
      () => addDraftAttachment(db, {
        accountId: 'acc_wa',
        employeeScope: 'iss:emp-wa',
        draftId: 'dr_1',
        expectedRevision: 1,
        fileName: 'too-big.bin',
        mimeType: 'application/octet-stream',
        buffer: Buffer.alloc(MAX_SINGLE_ATTACHMENT_BYTES + 1),
      }),
      (err) => err?.code === 'INVALID_INPUT',
    );
    const staged = addDraftAttachment(db, {
      accountId: 'acc_wa',
      employeeScope: 'iss:emp-wa',
      draftId: 'dr_1',
      expectedRevision: 1,
      fileName: 'exact-25mb.bin',
      mimeType: 'application/octet-stream',
      buffer: Buffer.alloc(MAX_SINGLE_ATTACHMENT_BYTES),
    });
    assert.equal(staged.attachment.byteSize, MAX_SINGLE_ATTACHMENT_BYTES);
  } finally {
    closeMailDatabase(db);
  }
});

test('EGM-B05 & EGM-M10: cold-start async IAM hydrates tools and config-missing stops polling while unreachable mounts chat cards', async () => {
  let profileCalls = 0;
  const harness = createHostHarness({
    iamSession: {
      current: {
        status: 'ready',
        signedIn: true,
        accessExpiresAt: Date.now() + 600_000,
        principal: { issuer: 'https://iam.corp.example', subject: 'emp-cold' },
      },
    },
  });
  const iam = harness.ctx.get('iam');
  const origResolve = iam.resolveIdentityProfile.bind(iam);
  iam.getIdentityProfile = () => null;
  iam.resolveIdentityProfile = async () => {
    profileCalls += 1;
    return origResolve();
  };
  const transport = createFakeTransport();
  transport.startInteractiveAuth = async () => ({ ok: true, verifiedAt: '2027-01-01T00:00:00.000Z' });
  const mounted = apply(harness.ctx, {
    dbPath: ':memory:',
    mail: { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' },
    transport,
  });
  try {
    const res = await harness.registeredTools.get('forge_mail_query').execute({ view: 'status' });
    assert.notEqual(res.code, 'IAM_DENIED');
    assert.ok(profileCalls >= 1, 'cold-start tool call must hydrate via resolveIdentityProfile()');
  } finally {
    mounted.teardown();
  }

  for (const [reason, expectRetry, expectChatCards] of [
    ['config-missing', false, false],
    ['unreachable', true, true],
  ]) {
    const source = readFileSync(CLIENT_FILE, 'utf8');
    let captured = null;
    const timers = [];
    const regs = [];
    const sandbox = {
      window: {
        __ModuleLoader__: { load(definition) { captured = definition; } },
        addEventListener() {},
        removeEventListener() {},
        EventSource: undefined,
      },
      document: {
        hidden: false,
        head: { appendChild() {}, removeChild() {} },
        createElement: () => ({ dataset: {}, setAttribute() {}, remove() {}, textContent: '' }),
        addEventListener() {},
        removeEventListener() {},
      },
      navigator: { onLine: true },
      AbortController,
      Headers,
      Response,
      URL,
      URLSearchParams,
      console,
      setTimeout: (fn, delay) => {
        const t = { fn, delay, cleared: false };
        timers.push(t);
        return t;
      },
      clearTimeout: (t) => { if (t) t.cleared = true; },
      fetch: async () => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ visible: false, reachable: false, reason }),
        json: async () => ({ visible: false, reachable: false, reason }),
      }),
    };
    sandbox.self = sandbox.window;
    vm.runInNewContext(source, sandbox, { filename: 'client.js' });
    const mod = captured.factory((n) => (n === 'react' ? React : null));
    let teardown = null;
    mod.apply({
      effect: (cb) => { teardown = cb(); },
      slots: {
        inject: (_n, cb) => cb(),
        register: (opts) => { regs.push(opts); return () => {}; },
      },
    });
    await new Promise((r) => setTimeout(r, 15));
    const hasRetry = timers.some((t) => !t.cleared);
    const hasChatCard = regs.some((r) => r.name === 'conversation.chat.turnTail' || r.name === 'tool.call.toolview');
    assert.equal(hasRetry, expectRetry, `retry for ${reason}`);
    assert.equal(hasChatCard, expectChatCards, `chat cards for ${reason}`);
    teardown?.();
  }
});

test('EGM-B07 & EGM-M02: local-first quota=0, statfs < 2 GB pause, MAX_LOW_QUEUE_SIZE=256, and post-rename IAM rollback', async () => {
  assert.equal(DEFAULT_ACCOUNT_QUOTA_BYTES, 0);
  assert.equal(MIN_FREE_DISK_BYTES, 2 * 1024 * 1024 * 1024);
  assert.equal(MAX_LOW_QUEUE_SIZE, 256);

  const rootDir = mkdtempSync(join(tmpdir(), 'fmail-egm-b07-'));
  const db = openMailDatabase(':memory:');
  try {
    seedReadyInbox(db);
    db.prepare(
      `UPDATE mail_message SET has_attachment = 1, attachments_json = ? WHERE account_id = 'acc_wa' AND message_id = 'm_clean'`,
    ).run(JSON.stringify([{ id: 'a_race', fileName: 'race.pdf', byteSize: 25, mimeType: 'application/pdf', isInline: false }]));
    let iamActive = true;
    const store = createAttachmentStore({
      db,
      rootDir,
      isIamActive: () => iamActive,
      statfsFn: async () => ({ bavail: 1024, bsize: 1024 }),
      getTransport: () => ({
        downloadAttachment: async () => {
          iamActive = false;
          return {
            bytes: Buffer.from('sensitive-attachment-data'),
            contentType: 'application/pdf',
          };
        },
      }),
    });
    store.registerMessageAttachments({
      accountId: 'acc_wa',
      messageId: 'm_clean',
      spamState: 'clean',
      attachments: [{ id: 'a_race', fileName: 'race.pdf', byteSize: 25, mimeType: 'application/pdf', isInline: false }],
    });
    await new Promise((r) => setTimeout(r, 20));
    const stats = store.getAccountCacheStats('acc_wa');
    assert.equal(stats.quotaBytes, 0);
    assert.equal(stats.diskLow, true);

    await assert.rejects(() => store.prepareAttachment({
      accountId: 'acc_wa',
      messageId: 'm_clean',
      attachmentId: 'a_race',
      priority: 'high',
      wait: true,
    }));
    const filesDir = join(rootDir, 'acc_wa', 'files');
    const leaked = existsSync(filesDir) ? readdirSync(filesDir, { recursive: true }).filter((p) => String(p).endsWith('.pdf')) : [];
    assert.equal(leaked.length, 0);
  } finally {
    closeMailDatabase(db);
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('EGM-M01: workspace directory rejects sensitive/profile/home directories', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fmail-egm-m01-'));
  const home = join(root, 'home');
  const profileDir = join(root, 'profile');
  const sshDir = join(home, '.ssh');
  const safeDir = join(root, 'safe-ws');
  for (const d of [home, profileDir, sshDir, safeDir]) mkdirSync(d, { recursive: true });
  const db = openMailDatabase(':memory:');
  try {
    seedReadyInbox(db);
    const ctrl = createMailWorkspaceController({
      db,
      getWorkspaceRegistry: () => ({
        get: () => null,
        list: () => [],
        create: async (x) => ({ id: 'ws1', ...x }),
        environments: { setResources: async () => {} },
      }),
      homeDir: home,
      protectedDirs: [profileDir],
    });
    for (const bad of [home, profileDir, sshDir]) {
      await assert.rejects(
        () => ctrl.updateWorkspaceDirectory({ accountId: 'acc_wa', directory: bad }),
        (err) => err?.code === 'INVALID_INPUT',
        `must reject ${bad}`,
      );
    }
  } finally {
    closeMailDatabase(db);
    rmSync(root, { recursive: true, force: true });
  }
});

test('EGM-M03: POST /auth/disconnect deletes DSH briefing schedule BEFORE clearing DB binding (zero FK error)', async () => {
  const iamSession = {
    current: {
      status: 'ready',
      signedIn: true,
      accessExpiresAt: Date.now() + 600_000,
      principal: { issuer: 'https://iam.corp.example', subject: 'emp-m03' },
    },
  };
  const deletedIds = [];
  const schedule = {
    create: async () => ({ id: 'task_b1' }),
    list: async () => ({ items: [{ id: 'task_b1', title: '小原邮件每日晨报', prompt: '请调用只读工具 forge_mail_briefing 读取近 24 小时正常来信晨报', enabled: true, updatedAt: '2027-01-01T00:00:00.000Z' }] }),
    view: async ({ id }) => ({ id, title: '小原邮件每日晨报', prompt: '请调用只读工具 forge_mail_briefing 读取近 24 小时正常来信晨报', enabled: true, updatedAt: '2027-01-01T00:00:00.000Z' }),
    edit: async (req) => { if (req.action === 'delete') deletedIds.push(req.id); return {}; },
    run: async () => ({}),
  };
  const harness = createHostHarness({ iamSession, schedule });
  const transport = createFakeTransport();
  transport.startInteractiveAuth = async () => ({ ok: true, verifiedAt: '2027-01-01T00:00:00.000Z' });
  const mounted = apply(harness.ctx, {
    dbPath: ':memory:',
    mail: { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' },
    transport,
  });
  try {
    const identity = resolveLiveIamAccount({
      iam: harness.ctx.get('iam'),
      mailConfig: { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' },
    });
    await mounted.authController.startLogin(identity);
    await new Promise((r) => setTimeout(r, 20));
    const acctId = mounted.db.prepare('SELECT account_id FROM account_binding LIMIT 1').get().account_id;
    mounted.db.prepare(
      `INSERT INTO mail_daily_schedule (account_id, schedule_id, title, prompt, created_at, updated_at)
       VALUES (?, 'task_b1', '小原邮件每日晨报', '请调用只读工具 forge_mail_briefing 读取近 24 小时正常来信晨报', '2027-01-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z')`,
    ).run(acctId);
    const res = await invoke(mounted.handler, 'POST', '/auth/disconnect', { confirm: true });
    assert.equal(res.status, 200);
    assert.deepEqual(deletedIds, ['task_b1']);
  } finally {
    mounted.teardown();
  }
});

test('EGM-M04: schema v14 supports submitting recall state, recoverStuckRecallRequests recovers it, and reconcileSendJob propagates SESSION_EXPIRED', async () => {
  assert.equal(SCHEMA_VERSION, 14);
  const db = openMailDatabase(':memory:');
  try {
    seedReadyInbox(db);
    db.prepare(
      `INSERT INTO mail_message (
         account_id, message_id, ingest_seq, server_mid, folder_id, spam_state, spam_source,
         spam_rule_version, direction, to_json, cc_json, subject, received_at, raw_headers_whitelist_json, updated_at
       ) VALUES ('acc_wa', 'm_sent', 3, 'sm_sent', 'inbox', 'clean', 'folder_role', 'v1', 'outbound', '[]', '[]', '已发测试', '2027-01-01T08:05:00.000Z', '{}', '2027-01-01T08:05:00.000Z')`,
    ).run();
    const req = createRecallRequest(db, { accountId: 'acc_wa', messageId: 'm_sent' });
    const recallId = req.id;
    let releaseTransport = null;
    const confirmPromise = confirmRecallRequest(db, {
      accountId: 'acc_wa',
      recallId,
      transport: {
        capabilities: { available: true, supportsRecall: true },
        recallMessage: () => new Promise((resolve) => { releaseTransport = resolve; }),
      },
    });
    const midState = db.prepare('SELECT state FROM mail_recall_request WHERE recall_id = ?').get(recallId)?.state;
    assert.equal(midState, 'submitting');
    releaseTransport({ outcome: 'recalled', recipients: [] });
    await confirmPromise;

    db.prepare("UPDATE mail_recall_request SET state = 'submitting' WHERE recall_id = ?").run(recallId);
    const recovered = recoverStuckRecallRequests(db);
    assert.equal(recovered, 1);
    const afterRecover = db.prepare('SELECT state FROM mail_recall_request WHERE recall_id = ?').get(recallId)?.state;
    assert.equal(afterRecover, 'recall_unverified');

    db.prepare(
      `INSERT INTO mail_draft (
         account_id, draft_id, kind, from_addr, to_json, cc_json, bcc_json, subject, text_body, html_body, draft_digest, state, revision, created_at, updated_at
       ) VALUES ('acc_wa', 'dr_rc', 'new', ?, ?, '[]', '[]', 's', 'b', '', 'sha256:rc', 'active', 1, '2027-01-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z')`,
    ).run(addr('alice'), JSON.stringify([addr('a')]));
    db.prepare(
      `INSERT INTO mail_draft_revision (account_id, draft_id, revision, digest, snapshot_json, created_at)
       VALUES ('acc_wa', 'dr_rc', 1, 'sha256:dig', '{}', '2027-01-01T00:00:00.000Z')`,
    ).run();
    db.prepare(
      `INSERT INTO mail_send_job (
         job_id, account_id, draft_id, revision, idempotency_key, digest, rule_set_version,
         protected_version, state, dispatch_before, created_at, updated_at
       ) VALUES ('job_rc', 'acc_wa', 'dr_rc', 1, 'idem_rc', 'sha256:dig', ?,
         1, 'sent_unknown', '2027-01-01T01:00:00.000Z', '2027-01-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z')`,
    ).run(RULE_VER);
    db.prepare(
      `INSERT INTO mail_send_attempt (
         account_id, job_id, attempt_no, claimed_at, claim_token, attempt_correlation_id, outcome, updated_at
       ) VALUES ('acc_wa', 'job_rc', 1, '2027-01-01T00:00:00.000Z', 'tok_rc', 'corr_rc', 'unknown', '2027-01-01T00:00:00.000Z')`,
    ).run();
    await assert.rejects(
      () => reconcileSendJob({
        db,
        accountId: 'acc_wa',
        jobId: 'job_rc',
        transport: {
          capabilities: { available: true, supportsSentLookup: true },
          lookupSentByCorrelation: async () => {
            const err = new Error('expired');
            err.code = 'SESSION_EXPIRED';
            throw err;
          },
        },
      }),
      (err) => err?.code === 'SESSION_EXPIRED',
    );
  } finally {
    closeMailDatabase(db);
  }
});

test('EGM-M09: serializeMailReference strips Bidi in wireTitle and escapes literal @[ in body', async () => {
  const db = openMailDatabase(':memory:');
  try {
    seedReadyInbox(db);
    db.prepare(
      "UPDATE mail_message SET subject = '正常\u202E反转标题', body_text = '包含 @[伪造芯片](forge-mail:msg:x) 文本' WHERE account_id = 'acc_wa' AND message_id = 'm_clean'",
    ).run();
    const out = await serializeMailReference({
      db,
      accountId: 'acc_wa',
      ref: 'forge-mail:msg:m_clean',
      getPolicy: () => ({
        contentScanInfo: () => ({ schema: 'heluo.policy.content-scan.v1', state: 'verified', ruleSetVersion: RULE_VER, maxPayloadBytes: 262144 }),
        scanContent: () => ({ schema: 'heluo.policy.content-scan.v1', state: 'verified', ruleSetVersion: RULE_VER, maxPayloadBytes: 262144, findings: [], hard: [], confirm: [], soft: [], skipped: [], truncated: false }),
      }),
    });
    assert.equal(out.text.includes('\u202E'), false);
    assert.ok(out.text.includes('@\u200B[伪造芯片]'));
  } finally {
    closeMailDatabase(db);
  }
});
