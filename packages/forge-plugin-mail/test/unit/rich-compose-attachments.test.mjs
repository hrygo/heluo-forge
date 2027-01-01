import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { computeAccountHash } from '../../src/config.mjs';
import { computeDraftDigest } from '../../src/domain/digest.mjs';
import { evaluateDraftDlp } from '../../src/domain/dlp.mjs';
import {
  addDraftAttachment,
  listDraftAttachments,
  MAX_DRAFT_ATTACHMENTS,
  removeDraftAttachment,
} from '../../src/domain/draft-attachments.mjs';
import { createDraft, getDraft, softCancelDraft } from '../../src/domain/drafts.mjs';
import { sanitizeComposeHtml } from '../../src/domain/html-sanitizer.mjs';
import { createSendCoordinator } from '../../src/domain/send-coordinator.mjs';
import { confirmSend, submitDraftSend } from '../../src/domain/send-gate.mjs';
import { applySignatureToHtml, stripSignatureFromHtml } from '../../src/domain/signature.mjs';
import { createMailApiHandler } from '../../src/routes.mjs';
import { closeMailDatabase, ensureAccountBinding, openMailDatabase } from '../../src/store/sqlite.mjs';
import { createFakeTransport } from '../../src/transport/fake.mjs';
import { buildMultipartUploadBody, createHostCoremailTransport } from '../../src/transport/host-coremail.mjs';

const PKG_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const CLIENT_FILE = join(PKG_ROOT, 'lib/client.js');

const RULE_VER = `sha256:${'a'.repeat(64)}`;
const addr = (local, domain = 'corp.example') => `${local}@${domain}`;

function makePolicy(rules = {}) {
  return {
    contentScanInfo: () => ({ state: 'verified', ruleSetVersion: RULE_VER, maxPayloadBytes: 512 * 1024 }),
    redactExcerpt: () => '***',
    scanContent: (entries) => {
      const hard = [];
      const confirm = [];
      for (const e of entries) {
        if (rules.hard && String(e.text ?? '').includes(rules.hard)) {
          hard.push({ rule: 'secret-rule', field: e.field });
        }
        if (rules.confirm && String(e.text ?? '').includes(rules.confirm)) {
          confirm.push({ rule: 'confirm-rule', field: e.field, excerpt: '***' });
        }
      }
      return { state: 'verified', ruleSetVersion: RULE_VER, hard, confirm, soft: [], skipped: [], truncated: false };
    },
  };
}

function makeHttpReq({ method = 'GET', url = '/', headers = {}, body = null }) {
  const buf = body === null ? null : (Buffer.isBuffer(body) ? body : Buffer.from(body));
  return {
    method,
    url,
    headers: { host: '127.0.0.1:30810', ...headers },
    async *[Symbol.asyncIterator]() {
      if (buf && buf.byteLength > 0) yield buf;
    },
  };
}

function makeHttpRes() {
  const chunks = [];
  return {
    statusCode: 200,
    headers: {},
    writeHead(status, hdrs = {}) {
      this.statusCode = status;
      this.headers = { ...hdrs };
    },
    end(chunk) {
      if (chunk !== undefined && chunk !== null) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
    },
    getBuffer: () => Buffer.concat(chunks),
    getJson: () => JSON.parse(Buffer.concat(chunks).toString('utf8')),
  };
}

test('sanitizeComposeHtml strips scripts/events/unsafe URLs and preserves rich formatting + HTML signature idempotency', () => {
  const raw = '<h2>标题</h2><script>alert(1)</script><p onclick="evil()">内容 <strong>加粗</strong> <a href="javascript:alert(2)">坏链</a> <a href="https://corp.example/doc">好链</a></p><div data-mail-block="callout">提示</div>';
  const res = sanitizeComposeHtml(raw);
  assert.ok(!res.html.includes('<script'));
  assert.ok(!res.html.includes('onclick'));
  assert.ok(!res.html.includes('javascript:'));
  assert.ok(res.html.includes('<h2>标题</h2>'));
  assert.ok(res.html.includes('<strong>加粗</strong>'));
  assert.ok(res.html.includes('href="https://corp.example/doc"'));
  assert.ok(res.html.includes('data-mail-block="callout"'));
  assert.match(res.text, /标题/u);
  assert.match(res.text, /加粗/u);

  const withReplyQuote = '<p>答复</p><blockquote class="ReferenceQuote">原邮件</blockquote>';
  const sigOnce = applySignatureToHtml(withReplyQuote, 'Alice\n平台组');
  const sigTwice = applySignatureToHtml(sigOnce, 'Alice\n平台组');
  assert.equal(sigOnce, sigTwice);
  assert.ok(sigOnce.indexOf('data-mail-block="signature"') < sigOnce.indexOf('ReferenceQuote'));
  assert.equal(stripSignatureFromHtml(sigOnce), withReplyQuote);
});

test('draft attachments enforce caps, bind sha256 to digest, invalidate confirmation, keep audit filename-free, and clean up on cancel/send', async () => {
  const db = openMailDatabase(':memory:');
  try {
    ensureAccountBinding(db, { accountId: 'acc_1', employeeScope: 'iss:e1', mailboxEmail: addr('alice') });
    const created = createDraft(db, {
      accountId: 'acc_1',
      employeeScope: 'iss:e1',
      fromEmail: addr('alice'),
      input: {
        kind: 'new',
        to: [addr('bob')],
        subject: '附件测试',
        text: '请查收附件',
        html: '<p>请查收<strong>附件</strong></p>',
      },
    });
    const d0 = getDraft(db, { accountId: 'acc_1', draftId: created.draftId });
    assert.equal(d0.html, '<p>请查收<strong>附件</strong></p>');
    assert.deepEqual(d0.attachments, []);

    const policy = makePolicy({ confirm: '请查收' });
    const confRes = submitDraftSend(db, {
      accountId: 'acc_1',
      draftId: created.draftId,
      expectedRevision: created.revision,
      expectedDigest: created.draftDigest,
      idempotencyKey: 'idk_1',
      policy,
    });
    assert.equal(confRes.kind, 'confirmation');

    const added = addDraftAttachment(db, {
      accountId: 'acc_1',
      employeeScope: 'iss:e1',
      draftId: created.draftId,
      expectedRevision: created.revision,
      fileName: '秘密方案.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('ok content', 'utf8'),
    });
    assert.equal(added.revision, 2);
    assert.notEqual(added.draftDigest, created.draftDigest);
    assert.equal(added.attachments.length, 1);

    // Confirmation created on rev 1 MUST be cancelled after attachment mutation.
    const confRow = db.prepare('SELECT state FROM mail_send_confirmation WHERE confirmation_id = ?').get(confRes.confirmationId);
    assert.equal(confRow.state, 'cancelled');

    // Audit table must NOT contain the filename.
    const auditDump = JSON.stringify(db.prepare('SELECT * FROM mail_audit_event').all());
    assert.ok(!auditDump.includes('秘密方案'));

    // Removing attachment bumps revision & updates digest again.
    const removed = removeDraftAttachment(db, {
      accountId: 'acc_1',
      employeeScope: 'iss:e1',
      draftId: created.draftId,
      attachmentId: added.attachment.attachmentId,
      expectedRevision: added.revision,
    });
    assert.equal(removed.revision, 3);
    assert.equal(removed.attachments.length, 0);

    // Re-add an attachment and verify digest determinism.
    const att2 = addDraftAttachment(db, {
      accountId: 'acc_1',
      employeeScope: 'iss:e1',
      draftId: created.draftId,
      expectedRevision: removed.revision,
      fileName: 'report.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('hello world', 'utf8'),
    });
    const dCheck = computeDraftDigest({
      employeeScope: 'iss:e1',
      accountId: 'acc_1',
      from: addr('alice'),
      to: [addr('bob')],
      cc: [],
      bcc: [],
      subject: '附件测试',
      text: '请查收附件',
      html: '<p>请查收<strong>附件</strong></p>',
      kind: 'new',
      attachments: att2.attachments,
    });
    assert.equal(dCheck, att2.draftDigest);

    // Send lifecycle: DLP scans attachment text, coordinator hydrates buffer & delivers isHtml + attachments, then cleans blob.
    const blockedDlp = evaluateDraftDlp({
      policy: makePolicy({ hard: 'TOP_SECRET' }),
      subject: 'ok',
      text: 'ok',
      attachments: [{ fileName: 'leak.txt', mimeType: 'text/plain', byteSize: 10, buffer: Buffer.from('TOP_SECRET') }],
    });
    assert.equal(blockedDlp.outcome, 'block');

    const transport = createFakeTransport();
    const coord = createSendCoordinator({
      db,
      deliveryPort: transport,
      getPolicy: () => makePolicy(),
      isIamActive: () => true,
      clock: () => Date.parse('2026-12-30T00:00:00.000Z'),
    });
    const sendRes = submitDraftSend(db, {
      accountId: 'acc_1',
      draftId: created.draftId,
      expectedRevision: att2.revision,
      expectedDigest: att2.draftDigest,
      idempotencyKey: 'idk_2',
      policy: makePolicy(),
      nowMs: Date.parse('2026-12-30T00:00:00.000Z'),
    });
    assert.equal(sendRes.kind, 'job');
    await coord.processDueJobs({ accountId: 'acc_1' });
    // Advance past undo window by forcing ready state through coordinator clock.
    const coord2 = createSendCoordinator({
      db,
      deliveryPort: transport,
      getPolicy: () => makePolicy(),
      isIamActive: () => true,
      clock: () => Date.parse('2026-12-30T00:00:10.000Z'),
    });
    const outcome = await coord2.dispatchJob({ accountId: 'acc_1', jobId: sendRes.sendJobId });
    assert.equal(outcome.state, 'sent');
    const deliveries = transport.getDeliveryCalls();
    assert.equal(deliveries.length, 1);
    assert.equal(deliveries[0].isHtml, true);
    assert.equal(deliveries[0].attachments.length, 1);
    assert.equal(listDraftAttachments(db, { accountId: 'acc_1', draftId: created.draftId }).length, 0);

    // Tampered blob triggers fail-closed STALE_REVISION before sending.
    const dTamper = createDraft(db, {
      accountId: 'acc_1',
      employeeScope: 'iss:e1',
      fromEmail: addr('alice'),
      input: { kind: 'new', to: [addr('bob')], subject: 't', text: 'b' },
    });
    const aT = addDraftAttachment(db, {
      accountId: 'acc_1',
      employeeScope: 'iss:e1',
      draftId: dTamper.draftId,
      expectedRevision: dTamper.revision,
      fileName: 'ok.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('good'),
    });
    const jT = submitDraftSend(db, {
      accountId: 'acc_1',
      draftId: dTamper.draftId,
      expectedRevision: aT.revision,
      expectedDigest: aT.draftDigest,
      idempotencyKey: 'idk_tamper',
      policy: makePolicy(),
      nowMs: Date.parse('2026-12-30T00:00:00.000Z'),
    });
    db.prepare('UPDATE mail_draft_attachment SET sha256 = ? WHERE attachment_id = ?')
      .run(`sha256:${createHash('sha256').update('evil').digest('hex')}`, aT.attachment.attachmentId);
    const tOut = await coord2.dispatchJob({ accountId: 'acc_1', jobId: jT.sendJobId });
    assert.equal(tOut.state, 'failed_known');
    assert.equal(tOut.errorCode, 'STALE_REVISION');

    // Enforce MAX_DRAFT_ATTACHMENTS & cleanup on softCancelDraft.
    const dCap = createDraft(db, {
      accountId: 'acc_1',
      employeeScope: 'iss:e1',
      fromEmail: addr('alice'),
      input: { kind: 'new', to: [addr('bob')], subject: 'cap', text: 'b' },
    });
    let rev = dCap.revision;
    for (let i = 0; i < MAX_DRAFT_ATTACHMENTS; i += 1) {
      rev = addDraftAttachment(db, {
        accountId: 'acc_1',
        employeeScope: 'iss:e1',
        draftId: dCap.draftId,
        expectedRevision: rev,
        fileName: `f${i}.txt`,
        mimeType: 'text/plain',
        buffer: Buffer.from('x'),
      }).revision;
    }
    assert.throws(() => addDraftAttachment(db, {
      accountId: 'acc_1',
      employeeScope: 'iss:e1',
      draftId: dCap.draftId,
      expectedRevision: rev,
      fileName: 'extra.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('x'),
    }));
    softCancelDraft(db, { accountId: 'acc_1', draftId: dCap.draftId, expectedRevision: rev });
    assert.equal(listDraftAttachments(db, { accountId: 'acc_1', draftId: dCap.draftId }).length, 0);

    // Unused import check guard via confirmSend path.
    assert.equal(typeof confirmSend, 'function');
  } finally {
    closeMailDatabase(db);
  }
});

test('/mail/v1 draft attachment routes enforce clean-only forward attachments and safe download headers', async () => {
  const db = openMailDatabase(':memory:');
  try {
    const accountHash = computeAccountHash({ issuer: 'iss', subject: 'e1', canonicalEmail: addr('alice') });
    const accountId = `acc_${accountHash}`;
    ensureAccountBinding(db, { accountId, employeeScope: 'iss:e1', mailboxEmail: addr('alice') });
    db.prepare(
      `INSERT INTO mail_folder (account_id, folder_id, display_name, role, unread_count, updated_at)
       VALUES (?, '1', '收件箱', 'inbox', 0, '2026-12-30T00:00:00.000Z')`,
    ).run(accountId);
    db.prepare(
      `INSERT INTO mail_message (account_id, message_id, ingest_seq, server_mid, folder_id, spam_state, spam_source, spam_rule_version, to_json, cc_json, subject, received_at, has_attachment, attachments_json, raw_headers_whitelist_json, updated_at)
       VALUES (?, 'm_spam', 1, 'sm_s', '1', 'spam', 'folder_role', 'v1', '[]', '[]', 'spam', '2026-12-30T00:00:00.000Z', 1, ?, '{}', '2026-12-30T00:00:00.000Z')`,
    ).run(accountId, JSON.stringify([{ id: 'p1', fileName: 'bad.txt', mimeType: 'text/plain', byteSize: 4, isInline: false, kind: 'attachment' }]));

    const transport = createFakeTransport();
    const handler = createMailApiHandler({
      db,
      getIam: () => ({
        getSession: () => ({ status: 'ready', signedIn: true, principal: { issuer: 'iss', subject: 'e1' } }),
        getIdentityProfile: () => ({ email: addr('alice') }),
      }),
      getPolicy: () => makePolicy(),
      getMailConfig: () => ({ webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' }),
      getTransport: () => transport,
      authController: { getAuthSnapshot: () => ({ state: 'connected', reason: null, email: addr('alice'), lastVerifiedAt: null }) },
      coordinator: { scheduleJob() {}, cancelScheduledJob() {} },
      getConnection: () => ({ admit: () => ({ peer: { principal: { kind: 'owner' } } }) }),
    });

    const d = createDraft(db, {
      accountId,
      employeeScope: 'iss:e1',
      fromEmail: addr('alice'),
      input: { kind: 'forward', sourceMessageId: null, to: [addr('bob')], subject: 'Fwd', text: 'body' },
    });

    // Spam source attachment MUST be blocked.
    const rSpam = makeHttpRes();
    await handler(makeHttpReq({
      method: 'POST',
      url: `/mail/v1/drafts/${d.draftId}/attachments/from-message`,
      headers: { origin: 'http://127.0.0.1:30810', 'content-type': 'application/json', 'x-heluo-mail': '1' },
      body: JSON.stringify({ expectedRevision: 1, sourceMessageId: 'm_spam', sourceAttachmentId: 'p1' }),
    }), rSpam);
    assert.equal(rSpam.statusCode, 400);

    // Raw binary upload + safe download headers + delete.
    const rUp = makeHttpRes();
    await handler(makeHttpReq({
      method: 'POST',
      url: `/mail/v1/drafts/${d.draftId}/attachments?expectedRevision=1`,
      headers: { origin: 'http://127.0.0.1:30810', 'content-type': 'application/octet-stream', 'x-heluo-mail': '1', 'x-fmail-filename': encodeURIComponent('notes.txt'), 'x-fmail-mime': 'text/plain' },
      body: Buffer.from('draft bytes', 'utf8'),
    }), rUp);
    assert.equal(rUp.statusCode, 201);
    const upJson = rUp.getJson();
    assert.equal(upJson.attachment.fileName, 'notes.txt');

    const rDl = makeHttpRes();
    await handler(makeHttpReq({
      method: 'GET',
      url: `/mail/v1/drafts/${d.draftId}/attachments/${upJson.attachment.attachmentId}/download`,
    }), rDl);
    assert.equal(rDl.statusCode, 200);
    assert.equal(rDl.headers['x-content-type-options'], 'nosniff');
    assert.equal(rDl.headers['content-security-policy'], "sandbox; default-src 'none'");
    assert.equal(rDl.getBuffer().toString('utf8'), 'draft bytes');

    const rDel = makeHttpRes();
    await handler(makeHttpReq({
      method: 'DELETE',
      url: `/mail/v1/drafts/${d.draftId}/attachments/${upJson.attachment.attachmentId}?expectedRevision=${upJson.revision}`,
      headers: { origin: 'http://127.0.0.1:30810', 'x-heluo-mail': '1' },
    }), rDel);
    assert.equal(rDel.statusCode, 200);
    assert.equal(rDel.getJson().attachments.length, 0);
  } finally {
    closeMailDatabase(db);
  }
});

test('host-coremail deliver uploads attachments via kind=upload and sends isHtml=true once, failing closed on upload error', async () => {
  const mp = buildMultipartUploadBody({
    boundary: 'b123',
    fieldName: 'file',
    fileName: 'a.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('hi'),
  });
  assert.ok(mp.toString('utf8').includes('filename="a.txt"'));

  const calls = [];
  let failUpload = false;
  const sessionStore = {
    read: async () => ({
      status: 'ok',
      session: { version: 1, sid: 's1', cookieString: 'Coremail=x', auth: 's1', canonicalEmail: addr('alice'), updatedAt: '2026-12-30T00:00:00.000Z' },
    }),
    write: async () => ({ status: 'ok' }),
    clear: async () => {},
  };
  const ipcClient = {
    authenticate: async () => ({ ok: true }),
    clearPartition: async () => {},
    httpRequest: async (req) => {
      calls.push(req);
      if (req.kind === 'upload') {
        if (failUpload) return { ok: false, code: 'HTTP_NETWORK_ERROR' };
        return { ok: true, status: 200, headers: { 'content-type': 'application/json' }, bodyText: JSON.stringify({ code: 'S_OK', var: { attachmentId: 'up_9', fileName: 'a.txt', size: 2 } }) };
      }
      return { ok: false, code: 'HTTP_INVALID_REQUEST' };
    },
  };
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), ...init });
    if (String(url).includes('/coremail/s/json')) {
      return new Response(JSON.stringify({ code: 'S_OK', var: 'cmp_1' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (String(url).includes('/coremail/common/mbox/compose.jsp')) {
      return new Response(JSON.stringify({ code: 'S_OK', savedSent: { mid: 'srv_mid_1' } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } });
  };
  const transport = createHostCoremailTransport({
    config: { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' },
    sessionStore,
    ipcClient,
    fetchImpl,
  });
  await transport.restoreSession('h1');

  const okDeliver = await transport.deliver({
    accountId: 'acc_h1',
    draftSnapshot: {
      to: [addr('bob')],
      subject: 'HTML',
      text: 'plain',
      html: '<p><strong>rich</strong></p>',
      attachments: [{ fileName: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('hi') }],
    },
  });
  assert.equal(okDeliver.outcome, 'accepted');
  assert.equal(okDeliver.serverMessageId, 'srv_mid_1');
  const uploadReq = calls.find((c) => c.kind === 'upload');
  assert.ok(uploadReq?.bodyBase64, 'upload request must carry bodyBase64');
  const deliverReq = calls.find((c) => c.url.includes('compose.jsp'));
  const deliverBody = JSON.parse(deliverReq.body);
  assert.equal(deliverBody.attrs.isHtml, true);
  assert.equal(deliverBody.attrs.content, '<p><strong>rich</strong></p>');
  assert.equal(deliverBody.attrs.attachments[0].id, 'up_9');

  calls.length = 0;
  failUpload = true;
  const failDeliver = await transport.deliver({
    accountId: 'acc_h1',
    draftSnapshot: {
      to: [addr('bob')],
      subject: 'HTML',
      text: 'plain',
      html: '<p>rich</p>',
      attachments: [{ fileName: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('hi') }],
    },
  });
  assert.equal(failDeliver.outcome, 'rejected_known');
  assert.equal(calls.some((c) => c.url.includes('compose.jsp')), false, 'must NOT call deliver if attachment upload fails');
});

test('V3-07 popover fix: container-type inline-size does NOT offset fixed coordinates, clamps inside .fmail-root, and prefers offsetWidth', async () => {
  const docStub = {
    documentElement: { tagName: 'HTML' },
    hidden: false,
    body: {},
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
    querySelector() { return null; },
    createElement() { return { dataset: {}, remove() {} }; },
    head: { appendChild() {} },
  };
  let captured = null;
  const sandbox = {
    window: {
      innerWidth: 1280,
      innerHeight: 760,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      addEventListener() {},
      removeEventListener() {},
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
      // .fmail-root has container-type: inline-size ONLY (NO transform/filter/contain).
      getComputedStyle: () => ({
        transform: 'none',
        translate: 'none',
        rotate: 'none',
        scale: 'none',
        perspective: 'none',
        filter: 'none',
        backdropFilter: 'none',
        webkitBackdropFilter: 'none',
        containerType: 'inline-size',
        contain: 'none',
        contentVisibility: 'visible',
        willChange: 'auto',
      }),
      __ModuleLoader__: { load(def) { captured = def; } },
    },
    document: docStub,
    HTMLElement: class FakeHTMLElement {},
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    fetch: async () => ({ ok: true, status: 200, text: async () => '{}' }),
    URL,
    URLSearchParams,
    Date,
    Math,
    Set,
    Map,
    Promise,
    JSON,
    Object,
    Array,
    Number,
    String,
    Boolean,
    RegExp,
    Error,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
  };
  vm.runInNewContext(readFileSync(CLIENT_FILE, 'utf8'), sandbox, { filename: CLIENT_FILE });
  const ui = captured.factory((name) => {
    if (name === 'react') return React;
    throw new Error(`unexpected import: ${name}`);
  });

  const rootEl = {
    parentElement: docStub.documentElement,
    getBoundingClientRect: () => ({ left: 240, top: 48, width: 1040, height: 712, right: 1280, bottom: 760 }),
  };
  let measured = null;
  function Probe() {
    const anchorRef = React.useRef({
      parentElement: rootEl,
      closest: (sel) => (sel === '.fmail-root' ? rootEl : null),
      getBoundingClientRect: () => ({ left: 260, top: 100, width: 96, height: 28, right: 356, bottom: 128 }),
    });
    const popRef = React.useRef({
      offsetWidth: 296,
      // Simulate entry scale(0.97) shrinking bounding rect width.
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 287, height: 260, right: 287, bottom: 260 }),
    });
    measured = ui.useFixedPopoverStyle(true, anchorRef, {
      align: 'right',
      minWidth: 240,
      maxWidth: 320,
      popoverRef: popRef,
    });
    return React.createElement('div', null, measured.placement);
  }
  let r = null;
  try {
    await act(async () => {
      r = TestRenderer.create(React.createElement(Probe));
    });
    // rawLeft = 356 - 296 = 60, clamped to rootEl.left + 8 = 248 (NEVER crosses into 240px sidebar!).
    assert.equal(measured.style.left, '248px');
    assert.equal(measured.style.top, '132px');
  } finally {
    if (r) await act(async () => r.unmount());
  }

  // Test non-clamped right-aligned trigger strictly uses viewport coords and offsetWidth (not scaled width).
  function ProbeRight() {
    const anchorRef = React.useRef({
      parentElement: rootEl,
      closest: (sel) => (sel === '.fmail-root' ? rootEl : null),
      getBoundingClientRect: () => ({ left: 820, top: 100, width: 96, height: 28, right: 916, bottom: 128 }),
    });
    const popRef = React.useRef({
      offsetWidth: 296,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 287, height: 260, right: 287, bottom: 260 }),
    });
    measured = ui.useFixedPopoverStyle(true, anchorRef, {
      align: 'right',
      minWidth: 240,
      maxWidth: 320,
      popoverRef: popRef,
    });
    return React.createElement('div', null, measured.placement);
  }
  try {
    await act(async () => {
      r = TestRenderer.create(React.createElement(ProbeRight));
    });
    // MUST equal 916 - 296 = 620px (unscaled offsetWidth, zero container-type subtraction!).
    assert.equal(measured.style.left, '620px');
    assert.equal(measured.style.top, '132px');
  } finally {
    if (r) await act(async () => r.unmount());
  }
});

test('F2: sourceAttachments exposed for reply, reply_all, and forward (clean only) with 25 MB attachment limit', async () => {
  const { MAX_SINGLE_ATTACHMENT_BYTES, MAX_TOTAL_DRAFT_ATTACHMENT_BYTES } = await import('../../src/domain/draft-attachments.mjs');
  assert.equal(MAX_SINGLE_ATTACHMENT_BYTES, 25 * 1024 * 1024);
  assert.equal(MAX_TOTAL_DRAFT_ATTACHMENT_BYTES, 25 * 1024 * 1024);

  const db = openMailDatabase(':memory:');
  try {
    ensureAccountBinding(db, { accountId: 'acc_f2', employeeScope: 'iss:f2', mailboxEmail: addr('alice') });
    db.prepare(
      `INSERT INTO mail_folder (account_id, folder_id, display_name, role, unread_count, updated_at)
       VALUES ('acc_f2', 'inbox', '收件箱', 'inbox', 0, '2026-12-30T00:00:00.000Z')`,
    ).run();
    db.prepare(
      `INSERT INTO mail_message (
         account_id, message_id, ingest_seq, server_mid, folder_id, spam_state, spam_source,
         spam_rule_version, to_json, cc_json, subject, received_at, body_text,
         attachments_json, raw_headers_whitelist_json, updated_at
       ) VALUES (
         'acc_f2', 'm_src', 1, 'sm_src', 'inbox', 'clean', 'folder_role',
         'v1', '[]', '[]', '带附件原信', '2026-12-30T00:00:00.000Z', 'hello',
         ?, '{}', '2026-12-30T00:00:00.000Z'
       )`,
    ).run(JSON.stringify([{ id: 'att_1', fileName: 'report.pdf', mimeType: 'application/pdf', byteSize: 4096, isInline: false, kind: 'attachment' }]));

    for (const kind of ['reply', 'reply_all', 'forward']) {
      const created = createDraft(db, {
        accountId: 'acc_f2',
        employeeScope: 'iss:f2',
        fromEmail: addr('alice'),
        input: { kind, sourceMessageId: 'm_src', to: [addr('bob')], subject: `Re: ${kind}`, text: 'ok' },
      });
      const loaded = getDraft(db, { accountId: 'acc_f2', draftId: created.draftId });
      assert.equal(loaded.sourceAttachments.length, 1, `${kind} draft must expose sourceAttachments`);
      assert.equal(loaded.sourceAttachments[0].id, 'att_1');
    }
  } finally {
    closeMailDatabase(db);
  }
});

test('Commit B regression: ComposeRichEditor rehydrates on remount, clears html in plain mode, and never hijacks Cmd+K', () => {
  const editorSrc = readFileSync(new URL('../../src/ui/ComposeRichEditor.tsx', import.meta.url), 'utf8');
  assert.match(editorSrc, /editorFormat !== 'rich'[\s\S]*lastHtmlRef\.current = ''/);
  assert.match(editorSrc, /\[editableRef, editorFormat, html, text, viewMode\]/);
  assert.match(editorSrc, /onChange\(\{ text: nextText, html: '' \}\)/);
  assert.match(editorSrc, /const richToolsDisabled = disabled \|\| viewMode !== 'write' \|\| editorFormat !== 'rich'/);
  assert.match(editorSrc, /e\.shiftKey && \(e\.metaKey \|\| e\.ctrlKey\) && e\.key\.toLowerCase\(\) === 'k'/);
  assert.match(editorSrc, /onBlur=\{\(\) => setSlashOpen\(false\)\}/);
  const composeSrc = readFileSync(new URL('../../src/ui/Compose.tsx', import.meta.url), 'utf8');
  assert.match(composeSrc, /if \(fmt === 'plain'\) setHtml\(''\)/);
  assert.match(composeSrc, /initialTemplateId=\{galleryInitialId\}/);
});
