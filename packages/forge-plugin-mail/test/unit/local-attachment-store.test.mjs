import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import test from 'node:test';

import { createAttachmentStore, isDangerousAttachmentFileName } from '../../src/domain/attachment-store.mjs';
import { addDraftAttachment } from '../../src/domain/draft-attachments.mjs';
import { createDraft } from '../../src/domain/drafts.mjs';
import { resolveLiveIamAccount } from '../../src/identity.mjs';
import { apply } from '../../src/index.mjs';
import { closeMailDatabase, ensureAccountBinding, openMailDatabase, purgeAccountData, softUnbindAccount } from '../../src/store/sqlite.mjs';
import { createFakeTransport } from '../../src/transport/fake.mjs';

const addr = (local, domain = 'corp.example') => `${local}@${domain}`;

function seedAccount(db, accountId, email = addr('alice')) {
  ensureAccountBinding(db, {
    accountId,
    employeeScope: `iss:${accountId}`,
    mailboxEmail: email,
    nowIso: '2026-12-30T00:00:00.000Z',
  });
  db.prepare(
    `INSERT OR IGNORE INTO mail_folder (account_id, folder_id, display_name, role, unread_count, updated_at)
     VALUES (?, 'inbox', '收件箱', 'inbox', 0, '2026-12-30T00:00:00.000Z')`,
  ).run(accountId);
}

function seedMsg(db, {
  accountId,
  messageId,
  seq,
  serverMid = `sm_${messageId}`,
  spamState = 'clean',
  attachments = [],
}) {
  db.prepare(
    `INSERT INTO mail_message (
       account_id, message_id, ingest_seq, server_mid, folder_id, direction, is_read,
       spam_state, spam_source, spam_rule_version, from_name, from_addr, to_json, cc_json,
       subject, received_at, snippet, raw_headers_whitelist_json, has_attachment, attachments_json, updated_at
     ) VALUES (?, ?, ?, ?, 'inbox', 'inbound', 0, ?, 'folder_role', 'v1', 'Bob', ?, '[]', '[]', 'Subj', '2026-12-30T00:00:00.000Z', '', '{}', ?, ?, '2026-12-30T00:00:00.000Z')`,
  ).run(accountId, messageId, seq, serverMid, spamState, addr('bob'), attachments.length > 0 ? 1 : 0, JSON.stringify(attachments));
}

async function invoke(handler, method, path, body = undefined) {
  const raw = body !== undefined ? JSON.stringify(body) : '';
  const req = Readable.from(raw ? [Buffer.from(raw)] : []);
  req.method = method;
  req.url = `/mail/v1${path}`;
  req.headers = {
    host: '127.0.0.1:8080',
    origin: 'http://127.0.0.1:8080',
    'x-heluo-mail': '1',
    ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
  };
  let status = 200;
  let headers = {};
  const chunks = [];
  const res = new Writable({
    write(chunk, _enc, cb) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      cb();
    },
  });
  res.writeHead = (s, h) => { status = s; headers = h ?? {}; };
  const done = new Promise((resolve) => {
    res.once('finish', resolve);
    res.once('close', resolve);
  });
  await handler(req, res);
  if (!res.writableEnded) await done;
  const buffer = Buffer.concat(chunks);
  const json = String(headers['content-type'] ?? '').includes('application/json') && buffer.length > 0
    ? JSON.parse(buffer.toString('utf8'))
    : null;
  return { status, headers, buffer, json };
}

test('attachment-store: P12 zero startup network, silent queue <=50MB, >50MB/TRS manual, spam/unknown blocked', async () => {
  const rootDir = mkdtempSync(join(tmpdir(), 'fmail-att-q-'));
  const db = openMailDatabase(':memory:');
  const transport = createFakeTransport({ supportsNativeFileActions: true });
  const store = createAttachmentStore({ db, getTransport: () => transport, rootDir, maxConcurrency: 1 });
  try {
    store.recoverOnStartup();
    assert.equal(transport.getDownloadCalls().length, 0, 'startup recovery must perform zero network calls');

    seedAccount(db, 'acc_q1');
    const smallAtt = { id: 'a_small', fileName: 'report.pdf', mimeType: 'application/pdf', byteSize: 16, kind: 'attachment', isInline: false };
    const trsAtt = { id: 'trs:key=k1&code=c1', fileName: 'video.mp4', mimeType: 'video/mp4', byteSize: 1024, kind: 'trs', isInline: false };
    const hugeAtt = { id: 'a_huge', fileName: 'iso.bin', mimeType: 'application/octet-stream', byteSize: 60 * 1024 * 1024, kind: 'attachment', isInline: false };
    seedMsg(db, { accountId: 'acc_q1', messageId: 'm_clean', seq: 1, serverMid: 'sm_clean', attachments: [smallAtt, trsAtt, hugeAtt] });
    seedMsg(db, { accountId: 'acc_q1', messageId: 'm_spam', seq: 2, serverMid: 'sm_spam', spamState: 'spam', attachments: [smallAtt] });
    seedMsg(db, { accountId: 'acc_q1', messageId: 'm_unknown', seq: 3, serverMid: 'sm_unknown', spamState: 'unknown', attachments: [smallAtt] });

    transport.seedAttachmentBytes('acc_q1', 'sm_clean', 'a_small', { buffer: Buffer.from('%PDF-1.7-content'), contentType: 'application/pdf' });
    transport.seedAttachmentBytes('acc_q1', 'sm_clean', 'trs:key=k1&code=c1', { buffer: Buffer.from('0123456789abcdef'), contentType: 'video/mp4' });
    transport.seedAttachmentBytes('acc_q1', 'sm_spam', 'a_small', { buffer: Buffer.from('bad'), contentType: 'text/plain' });

    store.registerMessageAttachments({ accountId: 'acc_q1', messageId: 'm_spam', spamState: 'spam', attachments: [smallAtt] });
    store.registerMessageAttachments({ accountId: 'acc_q1', messageId: 'm_unknown', spamState: 'unknown', attachments: [smallAtt] });
    store.registerMessageAttachments({ accountId: 'acc_q1', messageId: 'm_clean', spamState: 'clean', attachments: [smallAtt, trsAtt, hugeAtt] });

    // Wait for silent download of smallAtt.
    await new Promise((r) => setTimeout(r, 40));
    const states = store.getMessageAttachmentsWithCache({
      accountId: 'acc_q1',
      messageId: 'm_clean',
      attachments: [smallAtt, trsAtt, hugeAtt],
    });
    assert.equal(states[0].cache.status, 'ready');
    assert.equal(states[0].cache.sniffedMime, 'application/pdf');
    assert.equal(states[1].cache.status, 'pending');
    assert.equal(states[1].cache.manualRequired, true);
    assert.equal(states[2].cache.status, 'pending');
    assert.equal(states[2].cache.manualRequired, true);
    assert.equal(transport.getDownloadCalls().length, 1, 'only small non-TRS clean attachment downloads silently');

    // Spam & unknown rejected on explicit prepare.
    await assert.rejects(
      () => store.prepareAttachment({ accountId: 'acc_q1', messageId: 'm_spam', attachmentId: 'a_small' }),
      (err) => err?.details?.reason === 'spam-blocked',
    );
    await assert.rejects(
      () => store.prepareAttachment({ accountId: 'acc_q1', messageId: 'm_unknown', attachmentId: 'a_small' }),
      (err) => err?.details?.reason === 'spam-blocked',
    );

    // Explicit click prepares TRS attachment and serves second read locally without network.
    const trsReady = await store.prepareAttachment({ accountId: 'acc_q1', messageId: 'm_clean', attachmentId: 'trs:key=k1&code=c1', priority: 'high', wait: true });
    assert.equal(trsReady.ready, true);
    assert.equal(transport.getDownloadCalls().length, 2);
    const localAgain = await store.readAttachmentBuffer({ accountId: 'acc_q1', messageId: 'm_clean', attachmentId: 'trs:key=k1&code=c1' });
    assert.equal(localAgain.byteSize, 16);
    assert.equal(transport.getDownloadCalls().length, 2, 'cached file must never re-hit cloud');
  } finally {
    store.dispose();
    closeMailDatabase(db);
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('attachment-store: elevation/single-flight, cancel cleanup, LRU protecting active leases & draft refs, and unbind purge', async () => {
  const rootDir = mkdtempSync(join(tmpdir(), 'fmail-att-lru-'));
  const db = openMailDatabase(':memory:');
  let clockMs = Date.parse('2026-12-30T00:00:00.000Z');
  const transport = createFakeTransport({ supportsNativeFileActions: true });
  const store = createAttachmentStore({
    db,
    getTransport: () => transport,
    rootDir,
    quotaBytes: 30,
    maxConcurrency: 1,
    clock: () => clockMs,
  });
  try {
    seedAccount(db, 'acc_l1');
    const mkAtt = (id, name = `${id}.txt`) => ({ id, fileName: name, mimeType: 'text/plain', byteSize: 10, kind: 'attachment', isInline: false });
    const a1 = mkAtt('a1');
    const a2 = mkAtt('a2');
    const a3 = mkAtt('a3');
    const a4 = mkAtt('a4');
    seedMsg(db, { accountId: 'acc_l1', messageId: 'm1', seq: 1, serverMid: 'sm1', attachments: [a1, a2, a3, a4] });

    for (const id of ['a1', 'a2', 'a3', 'a4']) {
      transport.seedAttachmentBytes('acc_l1', 'sm1', id, { buffer: Buffer.alloc(10, id.charCodeAt(1)), contentType: 'text/plain' });
    }

    // Download a1 (t=0), a2 (t=1000). Protect a1 via active draft forward_source reference.
    await store.prepareAttachment({ accountId: 'acc_l1', messageId: 'm1', attachmentId: 'a1' });
    const draft = createDraft(db, {
      accountId: 'acc_l1',
      employeeScope: 'iss:acc_l1',
      fromEmail: addr('alice'),
      input: { kind: 'forward', sourceMessageId: 'm1', to: [addr('bob')], subject: 'Fwd', text: 'hi' },
      nowIso: new Date(clockMs).toISOString(),
    });
    addDraftAttachment(db, {
      accountId: 'acc_l1',
      employeeScope: 'iss:acc_l1',
      draftId: draft.draftId,
      expectedRevision: draft.revision,
      fileName: 'a1.txt',
      mimeType: 'text/plain',
      buffer: Buffer.alloc(10, 49),
      sourceKind: 'forward_source',
      sourceMessageId: 'm1',
      sourceAttachmentId: 'a1',
    });

    clockMs += 1000;
    await store.prepareAttachment({ accountId: 'acc_l1', messageId: 'm1', attachmentId: 'a2' });
    const lease2 = await store.acquireReadStream({ accountId: 'acc_l1', messageId: 'm1', attachmentId: 'a2' });
    lease2.stream.destroy();

    // Download a3 -> total 30 > quota 25, but a1 (draft ref) & a2 (active lease) are both protected!
    clockMs += 1000;
    await store.prepareAttachment({ accountId: 'acc_l1', messageId: 'm1', attachmentId: 'a3' });
    let statuses = store.getMessageAttachmentsWithCache({ accountId: 'acc_l1', messageId: 'm1', attachments: [a1, a2, a3] });
    assert.deepEqual(statuses.map((s) => s.cache.status), ['ready', 'ready', 'ready']);

    // Release a2 lease and download a4 -> a2 is now evicted, while a1 (draft ref) remains protected!
    lease2.release();
    clockMs += 1000;
    await store.prepareAttachment({ accountId: 'acc_l1', messageId: 'm1', attachmentId: 'a4' });
    statuses = store.getMessageAttachmentsWithCache({ accountId: 'acc_l1', messageId: 'm1', attachments: [a1, a2, a3, a4] });
    assert.equal(statuses[0].cache.status, 'ready', 'active draft forward_source must not be evicted');
    assert.equal(statuses[1].cache.status, 'pending', 'oldest unprotected attachment must be evicted');
    assert.equal(statuses[2].cache.status, 'ready');
    assert.equal(statuses[3].cache.status, 'ready');

    // Cancel aborts in-flight download and leaves zero temp files.
    let releaseSlow;
    transport.setDownloadHook(async ({ signal }) => new Promise((_res, rej) => {
      releaseSlow = () => rej(Object.assign(new Error('late'), { code: 'HTTP_ABORTED' }));
      signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { code: 'HTTP_ABORTED', name: 'AbortError' })), { once: true });
    }));
    const pendingPromise = store.prepareAttachment({ accountId: 'acc_l1', messageId: 'm1', attachmentId: 'a2', wait: true });
    await new Promise((r) => setTimeout(r, 15));
    const cancelled = store.cancelDownload({ accountId: 'acc_l1', messageId: 'm1', attachmentId: 'a2' });
    assert.equal(cancelled.attachment.cache.status, 'pending');
    await assert.rejects(() => pendingPromise);
    releaseSlow?.();
    const tmpDir = join(rootDir, 'acc_l1', '.tmp');
    assert.equal(existsSync(tmpDir) ? readdirSync(tmpDir).length : 0, 0);

    // Soft unbind removes account attachment directory automatically.
    assert.equal(existsSync(join(rootDir, 'acc_l1')), true);
    softUnbindAccount(db, 'acc_l1');
    assert.equal(existsSync(join(rootDir, 'acc_l1')), false);

    // Purge account data removes rows cleanly too.
    purgeAccountData(db, 'acc_l1');
  } finally {
    store.dispose();
    closeMailDatabase(db);
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('attachment-cache routes: open danger confirm, reveal, save-as, cache stats/clear, and forward reads local file', async () => {
  const rootDir = mkdtempSync(join(tmpdir(), 'fmail-att-route-'));
  const iam = {
    getSession: () => ({
      status: 'ready',
      signedIn: true,
      accessExpiresAt: Date.now() + 600_000,
      principal: { issuer: 'https://iam.corp.example', subject: 'emp-1408' },
    }),
    getIdentityProfile: () => ({ email: addr('alice') }),
    resolveIdentityProfile: async () => ({ email: addr('alice') }),
  };
  const transport = createFakeTransport({ supportsNativeFileActions: true });
  transport.startInteractiveAuth = async () => ({ ok: true, verifiedAt: '2026-12-30T00:00:00.000Z' });
  let connectionInjected = false;
  const connection = {
    admit() {
      if (!connectionInjected) throw new Error('missing inject');
      return { peer: { principal: { kind: 'owner' } } };
    },
  };
  const scope = { iam, connection, 'connection.authentication': {} };
  const ctx = {
    get: (n) => (n === 'iam' ? iam : n === 'connection' ? connection : null),
    inject(deps, cb) {
      if (!deps.every((d) => Object.prototype.hasOwnProperty.call(scope, d))) return;
      if (deps.includes('connection') && deps.includes('connection.authentication')) connectionInjected = true;
      cb(scope);
    },
    on() { return () => {}; },
    effect() {},
  };
  const mounted = apply(ctx, {
    dbPath: ':memory:',
    attachmentRootDir: rootDir,
    mail: { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' },
    transport,
  });
  try {
    const id = resolveLiveIamAccount({ iam, mailConfig: { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' } });
    await mounted.authController.startLogin(id);
    await new Promise((r) => setTimeout(r, 20));
    const boot = await invoke(mounted.handler, 'GET', '/bootstrap');
    assert.equal(boot.json.capabilities.supportsNativeFileActions, true);

    mounted.db.prepare(
      `INSERT OR IGNORE INTO mail_folder (account_id, folder_id, display_name, role, unread_count, updated_at)
       VALUES (?, 'inbox', '收件箱', 'inbox', 0, '2026-12-30T00:00:00.000Z')`,
    ).run(id.accountId);
    const pdfAtt = { id: 'p1', fileName: 'brief.pdf', mimeType: 'application/pdf', byteSize: 8, kind: 'attachment', isInline: false };
    const shAtt = { id: 's1', fileName: 'script.sh', mimeType: 'text/plain', byteSize: 10, kind: 'attachment', isInline: false };
    seedMsg(mounted.db, { accountId: id.accountId, messageId: 'm_rt', seq: 1, serverMid: 'sm_rt', attachments: [pdfAtt, shAtt] });
    transport.seedAttachmentBytes(id.accountId, 'sm_rt', 'p1', { buffer: Buffer.from('%PDF-1.7'), contentType: 'application/pdf' });
    transport.seedAttachmentBytes(id.accountId, 'sm_rt', 's1', { buffer: Buffer.from('#!/bin/sh\n'), contentType: 'text/plain' });

    assert.equal(isDangerousAttachmentFileName('script.sh'), true);

    // Dangerous open rejected with 409 before download or fileAction.
    const dangerRes = await invoke(mounted.handler, 'POST', '/messages/m_rt/attachments/s1/open', {});
    assert.equal(dangerRes.status, 409);
    assert.equal(dangerRes.json.error.details.reason, 'dangerous-extension-confirm-required');
    assert.equal(transport.getFileActionCalls().length, 0);

    // Confirmed open downloads locally then calls performFileAction.
    const openOk = await invoke(mounted.handler, 'POST', '/messages/m_rt/attachments/s1/open', { confirmDangerous: true });
    assert.equal(openOk.status, 200);
    assert.equal(transport.getFileActionCalls().length, 1);

    // Reveal & save-as succeed on local pdf file.
    const revealRes = await invoke(mounted.handler, 'POST', '/messages/m_rt/attachments/p1/reveal', {});
    assert.equal(revealRes.status, 200);
    const dlCountAfterPrep = transport.getDownloadCalls().length;
    const saveRes = await invoke(mounted.handler, 'POST', '/messages/m_rt/attachments/p1/save-as', {});
    assert.equal(saveRes.status, 200);
    assert.equal(transport.getDownloadCalls().length, dlCountAfterPrep, 'save-as reuses local cache');

    // Forward attachment reads from local cache without re-downloading.
    const fwd = await invoke(mounted.handler, 'POST', '/drafts', {
      kind: 'forward', sourceMessageId: 'm_rt', to: [addr('bob')], subject: 'Fwd', text: 'body',
    });
    const added = await invoke(mounted.handler, 'POST', `/drafts/${fwd.json.draftId}/attachments/from-message`, {
      expectedRevision: fwd.json.revision, sourceMessageId: 'm_rt', sourceAttachmentId: 'p1',
    });
    assert.equal(added.status, 201);
    assert.equal(transport.getDownloadCalls().length, dlCountAfterPrep, 'forward reads local attachment cache');

    // Cache stats & clear.
    const stats = await invoke(mounted.handler, 'GET', '/attachments/cache/stats');
    assert.equal(stats.status, 200);
    assert.equal(stats.json.fileCount, 2);
    const cleared = await invoke(mounted.handler, 'POST', '/attachments/cache/clear', { confirm: true });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.json.clearedCount, 2);
    assert.equal(cleared.json.stats.fileCount, 0);

    // Audit events contain zero filenames or paths.
    const audit = JSON.stringify(mounted.db.prepare('SELECT * FROM mail_audit_event').all());
    assert.equal(audit.includes('script.sh'), false);
    assert.equal(audit.includes('brief.pdf'), false);
    assert.equal(audit.includes(rootDir), false);
  } finally {
    mounted.teardown();
    rmSync(rootDir, { recursive: true, force: true });
  }
});
