import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import test from 'node:test';

import {
  createAttachmentStore,
  DEFAULT_ACCOUNT_QUOTA_BYTES,
  hasLowPriorityQuotaHeadroom,
  isAttachmentDownloadAdmitted,
  isDangerousAttachmentFileName,
  MAX_SINGLE_ATTACHMENT_CACHE_BYTES,
  writeWindowsMotw,
} from '../../src/domain/attachment-store.mjs';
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
  const store = createAttachmentStore({ db, getTransport: () => transport, isIamActive: () => true, rootDir, maxConcurrency: 1 });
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
    isIamActive: () => true,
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
  const scope = { iam, connection, 'connection:authentication': {} };
  const ctx = {
    get: (n) => (n === 'iam' ? iam : n === 'connection' ? connection : null),
    inject(deps, cb) {
      if (!deps.every((d) => Object.prototype.hasOwnProperty.call(scope, d))) return;
      if (deps.includes('connection') && deps.includes('connection:authentication')) connectionInjected = true;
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

    // Cache stats & protected clear (active forward draft reference must be retained).
    const stats = await invoke(mounted.handler, 'GET', '/attachments/cache/stats');
    assert.equal(stats.status, 200);
    assert.equal(stats.json.readyCount, 2);
    assert.equal(stats.json.protectedCount, 1);
    assert.equal(stats.json.usedBytes, 18);
    const cleared = await invoke(mounted.handler, 'POST', '/attachments/cache/clear', { confirm: true });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.json.clearedCount, 1);
    assert.equal(cleared.json.keptProtectedCount, 1);
    assert.equal(cleared.json.residualCount, 0);
    assert.equal(cleared.json.stats.readyCount, 1);

    // After cancelling the draft, the second clear removes the remaining file.
    const cancelDraft = await invoke(mounted.handler, 'POST', `/drafts/${fwd.json.draftId}/cancel`, {
      expectedRevision: added.json.revision,
    });
    assert.equal(cancelDraft.status, 200);
    const cleared2 = await invoke(mounted.handler, 'POST', '/attachments/cache/clear', { confirm: true });
    assert.equal(cleared2.status, 200);
    assert.equal(cleared2.json.clearedCount, 1);
    assert.equal(cleared2.json.keptProtectedCount, 0);
    assert.equal(cleared2.json.stats.readyCount, 0);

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

test('attachment-store P1 #1: IAM admission fail-closed and abort on signed-out, session-changed, and inject release', async () => {
  assert.equal(isAttachmentDownloadAdmitted({ accountId: 'acc_a', isIamActive: null }), false);
  assert.equal(isAttachmentDownloadAdmitted({ accountId: '', isIamActive: () => true }), false);
  assert.equal(isAttachmentDownloadAdmitted({ accountId: 'acc_a', isIamActive: () => false }), false);
  assert.equal(isAttachmentDownloadAdmitted({ accountId: 'acc_a', isIamActive: () => true }), true);

  for (const trigger of ['signed-out', 'session-changed', 'inject-release']) {
    const rootDir = mkdtempSync(join(tmpdir(), `fmail-att-iam-${trigger}-`));
    let currentSubject = 'emp-1';
    let currentEmail = addr('alice');
    let signedIn = true;
    let disposeIam = null;
    let pushView = null;
    const iam = {
      getSession: () => (signedIn
        ? {
          status: 'ready',
          signedIn: true,
          accessExpiresAt: Date.now() + 600_000,
          principal: { issuer: 'https://iam.corp.example', subject: currentSubject },
        }
        : { status: 'signed-out', signedIn: false }),
      getIdentityProfile: () => ({ email: currentEmail }),
      resolveIdentityProfile: async () => ({ email: currentEmail }),
      async *watch(signal) {
        yield { state: signedIn ? 'ready' : 'signed-out', signedIn };
        while (!signal.aborted) {
          const next = await new Promise((resolve) => {
            const onAbort = () => resolve(null);
            signal.addEventListener('abort', onAbort, { once: true });
            pushView = (view) => {
              signal.removeEventListener('abort', onAbort);
              resolve(view);
            };
          });
          if (signal.aborted || next === null) return;
          yield next;
        }
      },
    };
    const transport = createFakeTransport({ supportsNativeFileActions: true });
    transport.startInteractiveAuth = async () => ({ ok: true, verifiedAt: '2026-12-30T00:00:00.000Z' });
    let abortObserved = false;
    let releaseDownload;
    transport.setDownloadHook(async ({ signal }) => new Promise((_res, rej) => {
      releaseDownload = () => rej(Object.assign(new Error('late'), { code: 'TRANSPORT_UNAVAILABLE' }));
      signal.addEventListener('abort', () => {
        abortObserved = true;
        rej(Object.assign(new Error('aborted'), { code: 'HTTP_ABORTED', name: 'AbortError' }));
      }, { once: true });
    }));
    const scope = { iam, connection: { admit: () => ({ peer: { principal: { kind: 'owner' } } }) }, 'connection:authentication': {} };
    const ctx = {
      get: (n) => (n === 'iam' ? iam : null),
      inject(deps, cb) {
        if (!deps.every((d) => Object.prototype.hasOwnProperty.call(scope, d))) return;
        const cleanup = cb(scope);
        if (deps.length === 1 && deps[0] === 'iam' && typeof cleanup === 'function') disposeIam = cleanup;
      },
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
      await new Promise((r) => setTimeout(r, 15));
      mounted.db.prepare(
        `INSERT OR IGNORE INTO mail_folder (account_id, folder_id, display_name, role, unread_count, updated_at)
         VALUES (?, 'inbox', '收件箱', 'inbox', 0, '2026-12-30T00:00:00.000Z')`,
      ).run(id.accountId);
      const att = { id: 'a_slow', fileName: 'secret.pdf', mimeType: 'application/pdf', byteSize: 32, kind: 'attachment', isInline: false };
      seedMsg(mounted.db, { accountId: id.accountId, messageId: 'm_slow', seq: 1, serverMid: 'sm_slow', attachments: [att] });
      transport.seedAttachmentBytes(id.accountId, 'sm_slow', 'a_slow', { buffer: Buffer.from('%PDF-secret'), contentType: 'application/pdf' });

      const pending = mounted.attachmentStore.prepareAttachment({ accountId: id.accountId, messageId: 'm_slow', attachmentId: 'a_slow', wait: true });
      await new Promise((r) => setTimeout(r, 15));

      if (trigger === 'signed-out') {
        signedIn = false;
        pushView?.({ state: 'signed-out', signedIn: false });
      } else if (trigger === 'session-changed') {
        currentSubject = 'emp-2';
        currentEmail = addr('bob');
        pushView?.({ state: 'ready', signedIn: true, principal: 'https://iam.corp.example:emp-2' });
      } else {
        disposeIam?.();
      }

      await assert.rejects(() => pending);
      assert.equal(abortObserved, true, `${trigger} must abort in-flight attachment download`);
      releaseDownload?.();
      const filesDir = join(rootDir, id.accountId, 'files');
      assert.equal(existsSync(filesDir), false, `${trigger} must not persist old account files`);
      const row = mounted.db.prepare('SELECT status FROM mail_attachment_cache WHERE account_id = ? AND message_id = ?').get(id.accountId, 'm_slow');
      assert.equal(row.status, 'pending');

      // Low-priority silent enqueue and explicit prepare must both refuse inactive old account.
      const callsBefore = transport.getDownloadCalls().length;
      mounted.attachmentStore.registerMessageAttachments({ accountId: id.accountId, messageId: 'm_slow', spamState: 'clean', attachments: [att] });
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(transport.getDownloadCalls().length, callsBefore, `${trigger} must not start new silent download`);
      await assert.rejects(
        () => mounted.attachmentStore.prepareAttachment({ accountId: id.accountId, messageId: 'm_slow', attachmentId: 'a_slow', wait: true }),
        (err) => err?.code === 'IAM_DENIED',
      );
    } finally {
      mounted.teardown();
      rmSync(rootDir, { recursive: true, force: true });
    }
  }
});

test('attachment-store P1 #2: programming errors stay visible (P5) and are not mapped to TRANSPORT_UNAVAILABLE', async () => {
  const rootDir = mkdtempSync(join(tmpdir(), 'fmail-att-p5-'));
  const db = openMailDatabase(':memory:');
  const events = [];
  const transport = createFakeTransport();
  transport.setDownloadHook(async () => {
    throw new TypeError('synthetic programming defect');
  });
  const store = createAttachmentStore({
    db,
    getTransport: () => transport,
    isIamActive: () => true,
    onEvent: (ev) => events.push(ev),
    rootDir,
  });
  try {
    seedAccount(db, 'acc_p5');
    const att = { id: 'a1', fileName: 'doc.pdf', mimeType: 'application/pdf', byteSize: 8, kind: 'attachment', isInline: false };
    seedMsg(db, { accountId: 'acc_p5', messageId: 'm1', seq: 1, serverMid: 'sm1', attachments: [att] });

    await assert.rejects(
      () => store.prepareAttachment({ accountId: 'acc_p5', messageId: 'm1', attachmentId: 'a1', wait: true }),
      (err) => err instanceof TypeError && err.message === 'synthetic programming defect',
    );
    const row = db.prepare('SELECT status, error_code FROM mail_attachment_cache WHERE account_id = ?').get('acc_p5');
    assert.equal(row.status, 'pending');
    assert.equal(row.error_code, null);
    assert.ok(events.some((e) => e.type === 'attachment.store.error' && e.classification === 'programming_error' && e.errorName === 'TypeError'));
  } finally {
    store.dispose();
    closeMailDatabase(db);
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('attachment-store P2 #3: low-priority silent queue stops at quota headroom to prevent churn', async () => {
  assert.equal(hasLowPriorityQuotaHeadroom({ usedBytes: 80, reservedBytes: 10, incomingBytes: 10, quotaBytes: 100 }), true);
  assert.equal(hasLowPriorityQuotaHeadroom({ usedBytes: 80, reservedBytes: 10, incomingBytes: 11, quotaBytes: 100 }), false);

  const rootDir = mkdtempSync(join(tmpdir(), 'fmail-att-churn-'));
  const db = openMailDatabase(':memory:');
  const transport = createFakeTransport();
  const store = createAttachmentStore({
    db,
    getTransport: () => transport,
    isIamActive: () => true,
    rootDir,
    quotaBytes: 100,
    maxConcurrency: 2,
  });
  try {
    seedAccount(db, 'acc_ch');
    const atts = Array.from({ length: 20 }, (_, i) => ({
      id: `a_${i}`,
      fileName: `f_${i}.bin`,
      mimeType: 'application/octet-stream',
      byteSize: 10,
      kind: 'attachment',
      isInline: false,
    }));
    seedMsg(db, { accountId: 'acc_ch', messageId: 'm_ch', seq: 1, serverMid: 'sm_ch', attachments: atts });
    for (const att of atts) {
      transport.seedAttachmentBytes('acc_ch', 'sm_ch', att.id, { buffer: Buffer.alloc(10, 65), contentType: 'application/octet-stream' });
    }

    for (let cycle = 0; cycle < 3; cycle += 1) {
      store.registerMessageAttachments({ accountId: 'acc_ch', messageId: 'm_ch', spamState: 'clean', attachments: atts });
      await new Promise((r) => setTimeout(r, 60));
    }
    assert.equal(transport.getDownloadCalls().length, 10, 'silent queue must converge at quota capacity with zero churn');
    assert.equal(store.getAccountCacheStats('acc_ch').readyCount, 10);

    // Explicit user click still elevates past silent cap and evicts oldest item via LRU.
    await store.prepareAttachment({ accountId: 'acc_ch', messageId: 'm_ch', attachmentId: 'a_19', priority: 'high', wait: true });
    assert.equal(transport.getDownloadCalls().length, 11);
    assert.equal(store.getAccountCacheStats('acc_ch').readyCount, 10);
  } finally {
    store.dispose();
    closeMailDatabase(db);
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('attachment-store P2 #6 & P3 #8: locked-file guard prevents DB orphan, rename rollback deletes final file on DB failure, and MOTW helper works', async () => {
  const rootDir = mkdtempSync(join(tmpdir(), 'fmail-att-win-'));
  const db = openMailDatabase(':memory:');
  let clockMs = Date.parse('2026-12-30T00:00:00.000Z');
  const transport = createFakeTransport();
  let lockedPath = null;
  const events = [];
  const store = createAttachmentStore({
    db,
    getTransport: () => transport,
    isIamActive: () => true,
    onEvent: (ev) => events.push(ev),
    rootDir,
    quotaBytes: 20,
    maxConcurrency: 1,
    clock: () => clockMs,
    removeFile(absPath) {
      if (lockedPath && absPath === lockedPath) {
        throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
      }
      rmSync(absPath, { force: true });
    },
    fileExists: (absPath) => existsSync(absPath),
  });
  try {
    seedAccount(db, 'acc_win');
    const a1 = { id: 'a1', fileName: 'locked.txt', mimeType: 'text/plain', byteSize: 10, kind: 'attachment', isInline: false };
    const a2 = { id: 'a2', fileName: 'free.txt', mimeType: 'text/plain', byteSize: 10, kind: 'attachment', isInline: false };
    const a3 = { id: 'a3', fileName: 'new.txt', mimeType: 'text/plain', byteSize: 10, kind: 'attachment', isInline: false };
    const a4 = { id: 'a4', fileName: 'dbfail.txt', mimeType: 'text/plain', byteSize: 10, kind: 'attachment', isInline: false };
    seedMsg(db, { accountId: 'acc_win', messageId: 'm_win', seq: 1, serverMid: 'sm_win', attachments: [a1, a2, a3, a4] });
    for (const id of ['a1', 'a2', 'a3', 'a4']) {
      transport.seedAttachmentBytes('acc_win', 'sm_win', id, { buffer: Buffer.alloc(10, 66), contentType: 'text/plain' });
    }

    const r1 = await store.prepareAttachment({ accountId: 'acc_win', messageId: 'm_win', attachmentId: 'a1' });
    lockedPath = r1.absPath;
    clockMs += 1000;
    await store.prepareAttachment({ accountId: 'acc_win', messageId: 'm_win', attachmentId: 'a2' });
    clockMs += 1000;
    await store.prepareAttachment({ accountId: 'acc_win', messageId: 'm_win', attachmentId: 'a3' });

    const statuses = store.getMessageAttachmentsWithCache({ accountId: 'acc_win', messageId: 'm_win', attachments: [a1, a2, a3] });
    assert.equal(statuses[0].cache.status, 'ready', 'locked file must remain tracked in DB');
    assert.equal(statuses[1].cache.status, 'pending', 'next unlocked LRU entry is evicted instead');
    assert.equal(statuses[2].cache.status, 'ready');
    assert.ok(events.some((e) => e.type === 'attachment.store.evict_rm_failed' && e.errorCode === 'EBUSY'));

    const cleared = store.clearAccountCache('acc_win');
    assert.equal(cleared.residualCount, 1);
    assert.equal(cleared.clearedCount, 1);
    assert.equal(store.getAccountCacheStats('acc_win').readyCount, 1);

    // Unlock so cleanup succeeds later; now verify rename-before-DB-failure rolls back final file.
    lockedPath = null;
    db.exec(
      `CREATE TRIGGER trg_fail_ready_update
       BEFORE UPDATE OF status ON mail_attachment_cache
       WHEN NEW.status = 'ready' AND NEW.attachment_id = 'a4'
       BEGIN
         SELECT RAISE(ABORT, 'simulated db failure');
       END;`,
    );
    await assert.rejects(() => store.prepareAttachment({ accountId: 'acc_win', messageId: 'm_win', attachmentId: 'a4' }));
    const row4 = db.prepare('SELECT status, rel_path FROM mail_attachment_cache WHERE account_id = ? AND attachment_id = ?').get('acc_win', 'a4');
    assert.equal(row4.status, 'failed');
    assert.equal(row4.rel_path, null);
    const filesSubDir = join(rootDir, 'acc_win', 'files');
    const diskFiles = [];
    if (existsSync(filesSubDir)) {
      for (const bucket of readdirSync(filesSubDir)) {
        for (const f of readdirSync(join(filesSubDir, bucket))) diskFiles.push(f);
      }
    }
    assert.equal(diskFiles.some((f) => f.includes('dbfail.txt')), false, 'DB failure after rename must remove orphaned final file');

    // MOTW helper check.
    const motwCalls = [];
    assert.equal(await writeWindowsMotw('C:\\x\\a.pdf', { platform: 'win32', writeFileFn: async (...a) => motwCalls.push(a) }), true);
    assert.deepEqual(motwCalls, [['C:\\x\\a.pdf:Zone.Identifier', '[ZoneTransfer]\r\nZoneId=3\r\n', 'utf8']]);
  } finally {
    store.dispose();
    closeMailDatabase(db);
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('attachment-store: remote-deleted NOT_FOUND records error_code NOT_FOUND and skips background auto-re-enqueue', async () => {
  const rootDir = mkdtempSync(join(tmpdir(), 'heluo-att-nf-'));
  const db = openMailDatabase(':memory:');
  let dlCalls = 0;
  const att = {
    id: '3',
    fileName: 'gone.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    byteSize: 2048,
    kind: 'attachment',
    isInline: false,
  };
  const store = createAttachmentStore({
    db,
    rootDir,
    isIamActive: () => true,
    getTransport: () => ({
      capabilities: { available: true, supportsAttachmentDownload: true },
      async downloadAttachmentToFile() {
        dlCalls += 1;
        throw Object.assign(new Error('remote deleted'), { code: 'NOT_FOUND', remoteNotFound: true });
      },
    }),
  });
  try {
    seedAccount(db, 'acc_nf');
    seedMsg(db, {
      accountId: 'acc_nf',
      messageId: 'm_nf',
      seq: 1,
      attachments: [att],
    });
    await assert.rejects(
      () => store.prepareAttachment({ accountId: 'acc_nf', messageId: 'm_nf', attachmentId: '3' }),
      (err) => err?.code === 'NOT_FOUND' && err?.details?.reason === 'remote-not-found',
    );
    const row = db.prepare('SELECT status, error_code FROM mail_attachment_cache WHERE account_id = ? AND message_id = ? AND attachment_id = ?').get('acc_nf', 'm_nf', '3');
    assert.equal(row.status, 'failed');
    assert.equal(row.error_code, 'NOT_FOUND');
    assert.equal(dlCalls, 1);

    // Subsequent background registration MUST NOT re-enqueue NOT_FOUND rows.
    store.scheduleRegisterMessageAttachments({
      accountId: 'acc_nf',
      messageId: 'm_nf',
      spamState: 'clean',
      attachments: [att],
    });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(dlCalls, 1);
  } finally {
    store.dispose();
    closeMailDatabase(db);
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('attachment-store local-first: performNativeFileAction opens ready local file even when remote transport is unavailable', async () => {
  const rootDir = mkdtempSync(join(tmpdir(), 'heluo-att-localfirst-'));
  const db = openMailDatabase(':memory:');
  const fileActionCalls = [];
  let dlCalls = 0;
  const att = {
    id: '1',
    fileName: 'local-report.pdf',
    mimeType: 'application/pdf',
    byteSize: 16,
    kind: 'attachment',
    isInline: false,
  };
  let online = true;
  const store = createAttachmentStore({
    db,
    rootDir,
    isIamActive: () => true,
    getTransport: () => ({
      capabilities: { available: online, supportsAttachmentDownload: online, supportsNativeFileActions: true },
      async downloadAttachmentToFile({ destAccountDir, relTempPath }) {
        dlCalls += 1;
        const abs = join(destAccountDir, relTempPath);
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, Buffer.from('%PDF-1.4\nhello!\n'));
        return { byteSize: 16, sha256: 'sha256:mock', contentType: 'application/pdf' };
      },
      async performFileAction(req) {
        fileActionCalls.push(req);
        return { ok: true };
      },
    }),
  });
  try {
    seedAccount(db, 'acc_lf');
    seedMsg(db, { accountId: 'acc_lf', messageId: 'm_lf', seq: 1, attachments: [att] });
    const prepared = await store.prepareAttachment({ accountId: 'acc_lf', messageId: 'm_lf', attachmentId: '1' });
    assert.equal(prepared.ready, true);
    assert.equal(dlCalls, 1);

    // Go offline on remote transport: local-first native action MUST still succeed without touching network.
    online = false;
    const actionRes = await store.performNativeFileAction({
      accountId: 'acc_lf',
      messageId: 'm_lf',
      attachmentId: '1',
      action: 'open',
    });
    assert.equal(actionRes.ok, true);
    assert.equal(dlCalls, 1);
    assert.equal(fileActionCalls.length, 1);
    assert.equal(fileActionCalls[0].action, 'open');
  } finally {
    store.dispose();
    closeMailDatabase(db);
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('attachment-store: performNativeFileAction enforces IAM before DB side effects and protects remote_deleted_at orphan attachments from LRU & cache clear', async () => {
  const rootDir = mkdtempSync(join(tmpdir(), 'heluo-att-orphan-'));
  const db = openMailDatabase(':memory:');
  let iamActive = true;
  let fileActionCalls = 0;
  const attOrphan = { id: '1', fileName: 'orphan.pdf', mimeType: 'application/pdf', byteSize: 600, kind: 'attachment', isInline: false };
  const attNormal = { id: '1', fileName: 'normal.pdf', mimeType: 'application/pdf', byteSize: 600, kind: 'attachment', isInline: false };
  const attSpam = { id: '1', fileName: 'spam.pdf', mimeType: 'application/pdf', byteSize: 32, kind: 'attachment', isInline: false };

  const store = createAttachmentStore({
    db,
    rootDir,
    quotaBytes: 1000,
    isIamActive: () => iamActive,
    getTransport: () => ({
      capabilities: { available: true, supportsAttachmentDownload: true, supportsNativeFileActions: true },
      async downloadAttachmentToFile({ destAccountDir, relTempPath }) {
        const abs = join(destAccountDir, relTempPath);
        mkdirSync(dirname(abs), { recursive: true });
        const payload = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(591, 0x41)]);
        writeFileSync(abs, payload);
        return { byteSize: payload.byteLength, sha256: 'sha256:mock600', contentType: 'application/pdf', headBuffer: payload.subarray(0, 64) };
      },
      async performFileAction() {
        fileActionCalls += 1;
        return { ok: true };
      },
    }),
  });
  try {
    seedAccount(db, 'acc_orp');
    seedMsg(db, { accountId: 'acc_orp', messageId: 'm_orphan', seq: 1, attachments: [attOrphan] });
    seedMsg(db, { accountId: 'acc_orp', messageId: 'm_normal', seq: 2, attachments: [attNormal] });
    seedMsg(db, { accountId: 'acc_orp', messageId: 'm_spam', seq: 3, spamState: 'spam', attachments: [attSpam] });

    // Prepare orphan first (older access time), mark message remote_deleted_at, then prepare normal (pushes total to 1200 > 1000 quota).
    const pOrphan = await store.prepareAttachment({ accountId: 'acc_orp', messageId: 'm_orphan', attachmentId: '1' });
    assert.equal(pOrphan.ready, true);
    db.prepare(
      "UPDATE mail_message SET remote_deleted_at = '2026-12-30T01:00:00.000Z' WHERE account_id = 'acc_orp' AND message_id = 'm_orphan'",
    ).run();
    db.prepare(
      "UPDATE mail_attachment_cache SET last_access_at = '2026-12-30T00:00:00.000Z', updated_at = '2026-12-30T00:00:00.000Z' WHERE account_id = 'acc_orp' AND message_id = 'm_orphan'",
    ).run();

    // Seed a cache row on spam message to verify IAM rejection runs BEFORE spam purge side effect.
    db.prepare(
      `INSERT INTO mail_attachment_cache (
         account_id, message_id, attachment_id, kind, file_name, declared_mime, declared_size,
         status, received_bytes, created_at, updated_at
       ) VALUES ('acc_orp', 'm_spam', '1', 'attachment', 'spam.pdf', 'application/pdf', 32, 'ready', 32, '2026-12-30T00:00:00.000Z', '2026-12-30T00:00:00.000Z')`,
    ).run();

    // IAM inactive: performNativeFileAction MUST throw IAM_DENIED BEFORE asserting/purging spam row.
    iamActive = false;
    await assert.rejects(
      () => store.performNativeFileAction({ accountId: 'acc_orp', messageId: 'm_spam', attachmentId: '1', action: 'open' }),
      (err) => err?.code === 'IAM_DENIED' && err?.status === 401,
    );
    assert.equal(fileActionCalls, 0);
    assert.equal(
      Number(db.prepare("SELECT COUNT(*) AS c FROM mail_attachment_cache WHERE account_id = 'acc_orp' AND message_id = 'm_spam'").get().c),
      1,
      'IAM denial must happen before assertCleanMessageAndMeta purge side effects',
    );
    db.prepare("DELETE FROM mail_attachment_cache WHERE account_id = 'acc_orp' AND message_id = 'm_spam'").run();

    iamActive = true;
    const pNormal = await store.prepareAttachment({ accountId: 'acc_orp', messageId: 'm_normal', attachmentId: '1' });
    assert.equal(pNormal.ready, true);
    // Prepare a third message to force quota eviction against both m_orphan (older!) and m_normal.
    seedMsg(db, { accountId: 'acc_orp', messageId: 'm_new', seq: 4, attachments: [attNormal] });
    const pNew = await store.prepareAttachment({ accountId: 'acc_orp', messageId: 'm_new', attachmentId: '1' });
    assert.equal(pNew.ready, true);

    const orphanRow = db.prepare("SELECT status FROM mail_attachment_cache WHERE account_id = 'acc_orp' AND message_id = 'm_orphan'").get();
    const normalRow = db.prepare("SELECT status FROM mail_attachment_cache WHERE account_id = 'acc_orp' AND message_id = 'm_normal'").get();
    assert.equal(orphanRow.status, 'ready', 'orphan attachment on remote_deleted_at mail must survive LRU eviction');
    assert.equal(existsSync(pOrphan.absPath), true);
    assert.equal(normalRow.status, 'pending', 'normal older attachment should be evicted first');

    const stats = store.getAccountCacheStats('acc_orp');
    assert.ok(stats.protectedCount >= 1);

    const cleared = store.clearAccountCache('acc_orp');
    assert.equal(cleared.keptProtectedCount, 1);
    assert.equal(cleared.clearedCount, 1);
    assert.equal(existsSync(pOrphan.absPath), true, 'clearAccountCache must protect orphan local-only attachments');
  } finally {
    store.dispose();
    closeMailDatabase(db);
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('attachment-store regression: long Chinese filename UTF-8 bound, immediate downloading on retry, and startup auto-heal of transient failures', async () => {
  const rootDir = mkdtempSync(join(tmpdir(), 'fmail-att-reg-'));
  const db = openMailDatabase(':memory:');
  let releaseDownload = null;
  const gate = new Promise((resolve) => { releaseDownload = resolve; });
  const transport = createFakeTransport({ supportsNativeFileActions: true });
  const origDownload = transport.downloadAttachmentToFile.bind(transport);
  transport.downloadAttachmentToFile = async (input) => {
    if (input.attachmentId === 'slow_retry') {
      await gate;
    }
    return origDownload(input);
  };
  const store = createAttachmentStore({ db, getTransport: () => transport, isIamActive: () => true, rootDir, maxConcurrency: 1 });
  try {
    seedAccount(db, 'acc_reg');
    const longZhName = `${'示例企业智能助手建设周报项目材料汇总'.repeat(6)}.docx`;
    const dotSpaceName = '周报文档.docx . . ';
    const attLong = { id: 'long1', fileName: longZhName, mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', byteSize: 8, kind: 'attachment', isInline: false };
    const attDot = { id: 'dot1', fileName: dotSpaceName, mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', byteSize: 8, kind: 'attachment', isInline: false };
    const attRetry = { id: 'slow_retry', fileName: 'retry.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', byteSize: 8, kind: 'attachment', isInline: false };
    const attGone = { id: 'gone1', fileName: 'gone.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', byteSize: 8, kind: 'attachment', isInline: false };
    const attBig = { id: 'big1', fileName: 'big.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', byteSize: 8, kind: 'attachment', isInline: false };
    seedMsg(db, { accountId: 'acc_reg', messageId: 'm_reg', seq: 1, serverMid: 'sm_reg', attachments: [attLong, attDot, attRetry, attGone, attBig] });
    transport.seedAttachmentBytes('acc_reg', 'sm_reg', 'long1', { buffer: Buffer.from('PK\x03\x04abcd'), contentType: attLong.mimeType });
    transport.seedAttachmentBytes('acc_reg', 'sm_reg', 'dot1', { buffer: Buffer.from('PK\x03\x04wxyz'), contentType: attDot.mimeType });
    transport.seedAttachmentBytes('acc_reg', 'sm_reg', 'slow_retry', { buffer: Buffer.from('PK\x03\x041234'), contentType: attRetry.mimeType });

    // 1. Long Chinese filename fits safely inside 255-byte filesystem limit and preserves .docx.
    const savedLong = await store.prepareAttachment({ accountId: 'acc_reg', messageId: 'm_reg', attachmentId: 'long1' });
    assert.equal(savedLong.ready, true);
    const savedBase = savedLong.relPath.split('/').pop();
    assert.ok(Buffer.byteLength(savedBase, 'utf8') <= 215, `expected <=215 UTF-8 bytes, got ${Buffer.byteLength(savedBase, 'utf8')}`);
    assert.ok(savedBase.endsWith('.docx'), 'must preserve .docx extension');
    assert.equal(existsSync(savedLong.absPath), true);

    const savedDot = await store.prepareAttachment({ accountId: 'acc_reg', messageId: 'm_reg', attachmentId: 'dot1' });
    assert.equal(savedDot.ready, true);
    assert.ok(!savedDot.relPath.endsWith('.') && !savedDot.relPath.endsWith(' '), 'must strip trailing dots and spaces');

    // 2. recoverOnStartup resets transient TRANSPORT_UNAVAILABLE & NULL failures while preserving NOT_FOUND & INVALID_INPUT.
    db.prepare(
      `INSERT INTO mail_attachment_cache (account_id, message_id, attachment_id, kind, file_name, declared_mime, declared_size, status, received_bytes, error_code, created_at, updated_at)
       VALUES
         ('acc_reg', 'm_reg', 'slow_retry', 'attachment', 'retry.docx', 'application/octet-stream', 8, 'failed', 0, 'TRANSPORT_UNAVAILABLE', '2026-12-30T00:00:00.000Z', '2026-12-30T00:00:00.000Z'),
         ('acc_reg', 'm_reg', 'gone1', 'attachment', 'gone.docx', 'application/octet-stream', 8, 'failed', 0, 'NOT_FOUND', '2026-12-30T00:00:00.000Z', '2026-12-30T00:00:00.000Z'),
         ('acc_reg', 'm_reg', 'big1', 'attachment', 'big.docx', 'application/octet-stream', 8, 'failed', 0, 'INVALID_INPUT', '2026-12-30T00:00:00.000Z', '2026-12-30T00:00:00.000Z')`,
    ).run();
    store.recoverOnStartup();
    const rowRetryAfterRecover = db.prepare("SELECT status, error_code FROM mail_attachment_cache WHERE account_id = 'acc_reg' AND message_id = 'm_reg' AND attachment_id = 'slow_retry'").get();
    const rowGoneAfterRecover = db.prepare("SELECT status, error_code FROM mail_attachment_cache WHERE account_id = 'acc_reg' AND message_id = 'm_reg' AND attachment_id = 'gone1'").get();
    const rowBigAfterRecover = db.prepare("SELECT status, error_code FROM mail_attachment_cache WHERE account_id = 'acc_reg' AND message_id = 'm_reg' AND attachment_id = 'big1'").get();
    assert.deepEqual({ ...rowRetryAfterRecover }, { status: 'pending', error_code: null });
    assert.deepEqual({ ...rowGoneAfterRecover }, { status: 'failed', error_code: 'NOT_FOUND' });
    assert.deepEqual({ ...rowBigAfterRecover }, { status: 'failed', error_code: 'INVALID_INPUT' });

    // 3. prepareAttachment({ wait: false }) on a failed row synchronously returns downloading & clears errorCode.
    db.prepare("UPDATE mail_attachment_cache SET status = 'failed', error_code = 'TRANSPORT_UNAVAILABLE' WHERE account_id = 'acc_reg' AND message_id = 'm_reg' AND attachment_id = 'slow_retry'").run();
    const prep = await store.prepareAttachment({ accountId: 'acc_reg', messageId: 'm_reg', attachmentId: 'slow_retry', wait: false });
    assert.equal(prep.ready, false);
    assert.equal(prep.cache.status, 'downloading');
    assert.equal(prep.cache.errorCode, null);
    releaseDownload();
    await new Promise((r) => setTimeout(r, 40));
    const rowFinal = db.prepare("SELECT status, error_code FROM mail_attachment_cache WHERE account_id = 'acc_reg' AND message_id = 'm_reg' AND attachment_id = 'slow_retry'").get();
    assert.deepEqual({ ...rowFinal }, { status: 'ready', error_code: null });
  } finally {
    releaseDownload?.();
    store.dispose();
    closeMailDatabase(db);
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('040D-Q2: default attachment cache quota is unlimited (0) while keeping 2 GB single-file limit and explicit LRU support', async () => {
  assert.equal(DEFAULT_ACCOUNT_QUOTA_BYTES, 0);
  assert.equal(MAX_SINGLE_ATTACHMENT_CACHE_BYTES, 2 * 1024 * 1024 * 1024);

  const rootDir = mkdtempSync(join(tmpdir(), 'fmail-att-unlim-'));
  const db = openMailDatabase(':memory:');
  const transport = createFakeTransport();
  const store = createAttachmentStore({
    db,
    getTransport: () => transport,
    isIamActive: () => true,
    rootDir,
    maxConcurrency: 2,
  });
  try {
    seedAccount(db, 'acc_unlim');
    const atts = Array.from({ length: 4 }, (_, i) => ({
      id: `u_${i}`,
      fileName: `doc_${i}.bin`,
      mimeType: 'application/octet-stream',
      byteSize: 16,
      kind: 'attachment',
      isInline: false,
    }));
    seedMsg(db, { accountId: 'acc_unlim', messageId: 'm_unlim', seq: 1, serverMid: 'sm_unlim', attachments: atts });
    for (const att of atts) {
      transport.seedAttachmentBytes('acc_unlim', 'sm_unlim', att.id, { buffer: Buffer.alloc(16, 67), contentType: 'application/octet-stream' });
      await store.prepareAttachment({ accountId: 'acc_unlim', messageId: 'm_unlim', attachmentId: att.id, wait: true });
    }
    const stats = store.getAccountCacheStats('acc_unlim');
    assert.equal(stats.quotaBytes, 0);
    assert.equal(stats.readyCount, 4);
    assert.equal(stats.usedBytes, 64);
  } finally {
    store.dispose();
    closeMailDatabase(db);
    rmSync(rootDir, { recursive: true, force: true });
  }
});
