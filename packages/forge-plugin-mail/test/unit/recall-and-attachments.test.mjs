import assert from 'node:assert/strict';
import { Readable, Writable } from 'node:stream';
import test from 'node:test';

import {
  cancelRecallRequest,
  confirmRecallRequest,
  createRecallRequest,
  getLatestRecallForMessage,
  listRecallRequests,
  reconcileRecallRequest,
  resolveRecallRequest,
} from '../../src/domain/recall.mjs';
import { normalizeSearchText, parseSearchOperators, unifiedSearch } from '../../src/domain/search.mjs';
import { apply } from '../../src/index.mjs';
import { resolveLiveIamAccount } from '../../src/identity.mjs';
import { buildSafeContentDisposition } from '../../src/routes/helpers.mjs';
import { closeMailDatabase, ensureAccountBinding, openMailDatabase } from '../../src/store/sqlite.mjs';
import { createFakeTransport } from '../../src/transport/fake.mjs';

const addr = (local, domain = 'corp.example') => `${local}@${domain}`;

function seedAccount(db, accountId, email) {
  ensureAccountBinding(db, {
    accountId,
    employeeScope: `iss:${accountId}`,
    mailboxEmail: email,
    nowIso: '2026-12-29T00:00:00.000Z',
  });
  db.prepare(
    `INSERT OR IGNORE INTO mail_folder (account_id, folder_id, display_name, role, unread_count, updated_at)
     VALUES (?, 'inbox', '收件箱', 'inbox', 0, '2026-12-29T00:00:00.000Z'),
            (?, 'sent', '已发送', 'sent', 0, '2026-12-29T00:00:00.000Z')`,
  ).run(accountId, accountId);
}

function seedMsg(db, {
  accountId,
  messageId,
  seq,
  serverMid = `sm_${messageId}`,
  folderId = 'sent',
  direction = 'outbound',
  spamState = 'clean',
  isRead = 1,
  fromName = 'Alice',
  fromAddr = addr('alice'),
  subject = 'Test',
  receivedAt = '2026-12-29T01:00:00.000Z',
  hasAttachment = 0,
  attachments = [],
}) {
  db.prepare(
    `INSERT INTO mail_message (
       account_id, message_id, ingest_seq, server_mid, folder_id,
       direction, is_read, spam_state, spam_source, spam_rule_version,
       from_name, from_addr, to_json, cc_json, subject, received_at,
       snippet, raw_headers_whitelist_json, has_attachment, attachments_json, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'folder_role', 'v1', ?, ?, '[]', '[]', ?, ?, '', '{}', ?, ?, ?)`,
  ).run(
    accountId,
    messageId,
    seq,
    serverMid,
    folderId,
    direction,
    isRead,
    spamState,
    fromName,
    fromAddr,
    subject,
    receivedAt,
    hasAttachment,
    JSON.stringify(attachments),
    receivedAt,
  );
}

async function invoke(handler, method, path, body = undefined, extraHeaders = {}) {
  const raw = body !== undefined ? JSON.stringify(body) : '';
  const req = Readable.from(raw ? [Buffer.from(raw)] : []);
  req.method = method;
  req.url = `/mail/v1${path}`;
  req.headers = {
    host: '127.0.0.1:8080',
    origin: 'http://127.0.0.1:8080',
    'x-heluo-mail': '1',
    ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    ...extraHeaders,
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
  const finished = new Promise((resolve) => {
    res.once('finish', resolve);
    res.once('close', resolve);
  });
  await handler(req, res);
  if (!res.writableEnded) await finished;
  const buffer = Buffer.concat(chunks);
  let json = null;
  if (String(headers['content-type'] ?? '').includes('application/json') && buffer.length > 0) {
    json = JSON.parse(buffer.toString('utf8'));
  }
  return { status, headers, buffer, json };
}

test('recall domain enforces outbound/clean checks, idempotent pending_approval, single-shot confirm, and conservative recall_unverified', async () => {
  const db = openMailDatabase(':memory:');
  try {
    seedAccount(db, 'acc_r1', addr('alice'));
    seedAccount(db, 'acc_r2', addr('bob'));
    seedMsg(db, { accountId: 'acc_r1', messageId: 'm_out', seq: 1 });
    seedMsg(db, { accountId: 'acc_r1', messageId: 'm_in', seq: 2, folderId: 'inbox', direction: 'inbound' });
    seedMsg(db, { accountId: 'acc_r1', messageId: 'm_spam', seq: 3, spamState: 'spam' });
    seedMsg(db, { accountId: 'acc_r1', messageId: 'm_ambig', seq: 4 });

    // Reject inbound, spam, and cross-account.
    assert.throws(() => createRecallRequest(db, { accountId: 'acc_r1', messageId: 'm_in' }), (e) => e?.code === 'INVALID_INPUT');
    assert.throws(() => createRecallRequest(db, { accountId: 'acc_r1', messageId: 'm_spam' }), (e) => e?.code === 'INVALID_INPUT');
    assert.throws(() => createRecallRequest(db, { accountId: 'acc_r2', messageId: 'm_out' }), (e) => e?.code === 'NOT_FOUND');

    // Duplicate pending request returns the same row.
    const r1 = createRecallRequest(db, { accountId: 'acc_r1', messageId: 'm_out' });
    const r1Dup = createRecallRequest(db, { accountId: 'acc_r1', messageId: 'm_out' });
    assert.equal(r1.id, r1Dup.id);
    assert.equal(r1.state, 'pending_approval');

    // Cancel path.
    const cancelled = cancelRecallRequest(db, { accountId: 'acc_r1', recallId: r1.id });
    assert.equal(cancelled.state, 'cancelled');

    // Re-request & confirm success (single shot).
    const r2 = createRecallRequest(db, { accountId: 'acc_r1', messageId: 'm_out' });
    const transport = createFakeTransport();
    transport.setRecallResult('sm_m_out', [{ emailAddress: addr('bob'), status: 0 }]);
    const confirmed = await confirmRecallRequest(db, { accountId: 'acc_r1', recallId: r2.id, transport });
    assert.equal(confirmed.state, 'recalled');
    assert.equal(confirmed.recipientsResult.length, 1);
    assert.equal(transport.getRecallCalls().length, 1);
    assert.equal(getLatestRecallForMessage(db, { accountId: 'acc_r1', messageId: 'm_out' })?.state, 'recalled');
    assert.throws(() => createRecallRequest(db, { accountId: 'acc_r1', messageId: 'm_out' }), (e) => e?.code === 'STALE_REVISION');

    // Timeout on recall -> conservative recall_unverified, NEVER retries.
    const r3 = createRecallRequest(db, { accountId: 'acc_r1', messageId: 'm_ambig' });
    transport.setRecallFault('timeout');
    const unverified = await confirmRecallRequest(db, { accountId: 'acc_r1', recallId: r3.id, transport });
    assert.equal(unverified.state, 'recall_unverified');
    assert.equal(transport.getRecallCalls().length, 2);
    assert.equal(listRecallRequests(db, { accountId: 'acc_r1' }).length, 3);
  } finally {
    closeMailDatabase(db);
  }
});

test('structured search parses NFKC fullwidth & inline operators and applies filters identically across FTS5 and LIKE', () => {
  assert.equal(normalizeSearchText('  Ｆｒｏｍ：Ａｌｉｃｅ　预算  '), 'From:Alice 预算');
  const parsed = parseSearchOperators('from:boss has:attachment is:unread p:p0 dir:in after:2026-12-01 预算审批');
  assert.equal(parsed.freeText, '预算审批');
  assert.deepEqual(parsed.operators, {
    sender: 'boss',
    hasAttachment: true,
    unreadOnly: true,
    priority: 'P0',
    direction: 'inbound',
    since: '2026-12-01',
  });
  assert.deepEqual(parseSearchOperators('priority:紧急 审批').operators, { priority: 'P0' });
  assert.deepEqual(parseSearchOperators('priority:重要 合同').operators, { priority: 'P1' });
  assert.deepEqual(parseSearchOperators('priority:普通 通知').operators, { priority: 'P2' });
  assert.deepEqual(parseSearchOperators('p:0 告警').operators, { priority: 'P0' });
  assert.deepEqual(parseSearchOperators('p:1 纪要').operators, { priority: 'P1' });

  const db = openMailDatabase(':memory:');
  try {
    seedAccount(db, 'acc_s1', addr('alice'));
    seedMsg(db, {
      accountId: 'acc_s1', messageId: 'm1', seq: 1, folderId: 'inbox', direction: 'inbound',
      isRead: 0, fromName: 'Boss', fromAddr: addr('boss'), subject: '年度预算附件', hasAttachment: 1,
      receivedAt: '2026-12-15T08:00:00.000Z',
    });
    seedMsg(db, {
      accountId: 'acc_s1', messageId: 'm2', seq: 2, folderId: 'sent', direction: 'outbound',
      isRead: 1, fromName: 'Alice', fromAddr: addr('alice'), subject: '年度预算回复', hasAttachment: 0,
      receivedAt: '2026-12-16T08:00:00.000Z',
    });

    const filtered = unifiedSearch(db, {
      accountId: 'acc_s1',
      q: 'from:boss has:attachment is:unread dir:in after:2026-12-10 预算',
      scope: 'mail',
    });
    assert.deepEqual(filtered.mail.map((m) => m.id), ['m1']);
    assert.equal(filtered.mail[0].hasAttachment, true);
    assert.equal(filtered.mail[0].direction, 'inbound');
  } finally {
    closeMailDatabase(db);
  }
});

test('attachment download route enforces clean-only, safe Content-Disposition, inline MIME allowlist, and zero-filename audit', async () => {
  const disp = buildSafeContentDisposition('attachment', '../evil"\r\n报告.pdf');
  assert.ok(!disp.includes('\r') && !disp.includes('\n'));
  assert.ok(disp.startsWith('attachment;'));
  assert.ok(disp.includes("filename*=UTF-8''"));

  const iamSession = {
    current: {
      status: 'ready',
      signedIn: true,
      accessExpiresAt: Date.now() + 600_000,
      principal: { issuer: 'https://iam.corp.example', subject: 'emp-att-1' },
    },
  };
  const iam = {
    getSession: () => iamSession.current,
    getIdentityProfile: () => ({ email: addr('alice') }),
    resolveIdentityProfile: async () => ({ email: addr('alice') }),
  };
  const transport = createFakeTransport();
  transport.startInteractiveAuth = async () => ({ ok: true, verifiedAt: '2026-12-29T00:00:00.000Z' });
  let connectionInjected = false;
  const connection = {
    admit() {
      if (!connectionInjected) throw new Error('cannot get property "connection.authentication" without inject');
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
    mail: { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' },
    transport,
  });
  try {
    const id = resolveLiveIamAccount({ iam, mailConfig: { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' } });
    await mounted.authController.startLogin(id);
    await new Promise((r) => setTimeout(r, 20));
    await invoke(mounted.handler, 'GET', '/bootstrap');
    mounted.db.prepare(
      `INSERT OR IGNORE INTO mail_folder (account_id, folder_id, display_name, role, unread_count, updated_at)
       VALUES (?, 'inbox', '收件箱', 'inbox', 0, '2026-12-29T00:00:00.000Z'),
              (?, 'sent', '已发送', 'sent', 0, '2026-12-29T00:00:00.000Z')`,
    ).run(id.accountId, id.accountId);

    seedMsg(mounted.db, {
      accountId: id.accountId,
      messageId: 'm_att',
      seq: 1,
      serverMid: 'sm_att',
      folderId: 'inbox',
      direction: 'inbound',
      hasAttachment: 1,
      attachments: [
        { id: 'img1', fileName: 'chart.png', mimeType: 'image/png', byteSize: 4, isInline: true, kind: 'inline' },
        { id: 'doc1', fileName: 'secret.html', mimeType: 'text/html', byteSize: 12, isInline: false, kind: 'attachment' },
      ],
    });
    seedMsg(mounted.db, {
      accountId: id.accountId,
      messageId: 'm_spam_att',
      seq: 2,
      serverMid: 'sm_spam_att',
      spamState: 'spam',
      hasAttachment: 1,
      attachments: [{ id: 's1', fileName: 'bad.png', mimeType: 'image/png', byteSize: 4, isInline: false, kind: 'attachment' }],
    });

    transport.seedAttachmentBytes(id.accountId, 'sm_att', 'img1', { buffer: Buffer.from([137, 80, 78, 71]), contentType: 'image/png' });
    transport.seedAttachmentBytes(id.accountId, 'sm_att', 'doc1', { buffer: Buffer.from('<script>x</script>'), contentType: 'text/html' });

    // Inline allowed for raster image.
    const pngRes = await invoke(mounted.handler, 'GET', '/messages/m_att/attachments/img1/download?inline=1');
    assert.equal(pngRes.status, 200);
    assert.equal(pngRes.headers['content-type'], 'image/png');
    assert.equal(pngRes.headers['x-content-type-options'], 'nosniff');
    assert.ok(String(pngRes.headers['content-disposition']).startsWith('inline;'));
    assert.deepEqual(pngRes.buffer, Buffer.from([137, 80, 78, 71]));

    // Inline forced to attachment + octet-stream for text/html.
    const htmlRes = await invoke(mounted.handler, 'GET', '/messages/m_att/attachments/doc1/download?inline=1');
    assert.equal(htmlRes.status, 200);
    assert.equal(htmlRes.headers['content-type'], 'application/octet-stream');
    assert.ok(String(htmlRes.headers['content-disposition']).startsWith('attachment;'));

    // Spam attachment download blocked.
    assert.equal((await invoke(mounted.handler, 'GET', '/messages/m_spam_att/attachments/s1/download')).status, 400);

    // Zero-filename audit event recorded.
    const auditRows = mounted.db.prepare("SELECT action, outcome, count FROM mail_audit_event WHERE action = 'attachment.download'").all();
    assert.equal(auditRows.length, 2);
    assert.equal(JSON.stringify(auditRows).includes('secret.html'), false);

    // Templates REST routes work end-to-end.
    const tplCreate = await invoke(mounted.handler, 'POST', '/templates', { name: '日报模板', bodyTemplate: '今日进展：{{date}}' });
    assert.equal(tplCreate.status, 201);
    const tplList = await invoke(mounted.handler, 'GET', '/templates');
    assert.equal(tplList.status, 200);
    assert.equal(tplList.json.templates.length, 4);
    assert.equal(tplList.json.custom.length, 1);

    // Recall REST route returns 202 on recall_unverified and embeds recall in GET /messages/:id.
    seedMsg(mounted.db, { accountId: id.accountId, messageId: 'm_sent_rcl', seq: 3, folderId: 'sent', direction: 'outbound' });
    const rclCreate = await invoke(mounted.handler, 'POST', '/messages/m_sent_rcl/recall-requests', {});
    assert.equal(rclCreate.status, 201);
    transport.setRecallFault('timeout');
    const rclConfirm = await invoke(mounted.handler, 'POST', `/recall-requests/${rclCreate.json.id}/confirm`, {});
    assert.equal(rclConfirm.status, 202);
    assert.equal(rclConfirm.json.state, 'recall_unverified');
    const detail = await invoke(mounted.handler, 'GET', '/messages/m_sent_rcl');
    assert.equal(detail.json.recall.state, 'recall_unverified');
  } finally {
    mounted.teardown();
  }
});

test('remote-image proxy blocks SSRF/DNS-private/SVG/spam and allows clean public raster images; PDF/CSV/JSON preview allowed', async () => {
  const { createMailApiHandler } = await import('../../src/routes.mjs');
  const { createAuthStateController } = await import('../../src/auth-controller.mjs');
  const db = openMailDatabase(':memory:');
  try {
    const transport = createFakeTransport();
    const iam = {
      getSession: () => ({
        status: 'ready',
        signedIn: true,
        accessExpiresAt: Date.now() + 600_000,
        principal: { issuer: 'https://iam.corp.example', subject: 'emp-ri' },
      }),
      getIdentityProfile: () => ({ email: addr('alice') }),
      resolveIdentityProfile: async () => ({ email: addr('alice') }),
    };
    const mailConfig = { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' };
    const authController = createAuthStateController({
      getMailConfig: () => mailConfig,
      getTransport: () => transport,
      db,
    });
    const id = resolveLiveIamAccount({ iam, mailConfig });
    ensureAccountBinding(db, {
      accountId: id.accountId,
      employeeScope: id.employeeScope,
      mailboxEmail: id.canonicalEmail,
      nowIso: '2026-12-29T00:00:00.000Z',
    });
    db.prepare(
      `INSERT OR IGNORE INTO mail_folder (account_id, folder_id, display_name, role, unread_count, updated_at)
       VALUES (?, 'inbox', '收件箱', 'inbox', 0, '2026-12-29T00:00:00.000Z'),
              (?, 'sent', '已发送', 'sent', 0, '2026-12-29T00:00:00.000Z')`,
    ).run(id.accountId, id.accountId);
    seedMsg(db, { accountId: id.accountId, messageId: 'm_clean_ri', seq: 1, folderId: 'inbox', direction: 'inbound', spamState: 'clean' });
    seedMsg(db, { accountId: id.accountId, messageId: 'm_spam_ri', seq: 2, folderId: 'inbox', direction: 'inbound', spamState: 'spam' });
    seedMsg(db, {
      accountId: id.accountId,
      messageId: 'm_pdf_ri',
      seq: 3,
      folderId: 'inbox',
      direction: 'inbound',
      spamState: 'clean',
      hasAttachment: 1,
      attachments: [
        { id: 'pdf1', fileName: 'report.pdf', mimeType: 'application/octet-stream', byteSize: 8, isInline: false, kind: 'attachment' },
        { id: 'csv1', fileName: 'data.csv', mimeType: 'application/octet-stream', byteSize: 6, isInline: false, kind: 'attachment' },
      ],
    });
    transport.startInteractiveAuth = async () => ({ ok: true, verifiedAt: '2026-12-29T00:00:00.000Z' });
    await authController.startLogin(id);
    await new Promise((r) => setTimeout(r, 20));
    transport.seedAttachmentBytes(id.accountId, 'sm_m_pdf_ri', 'pdf1', { buffer: Buffer.from('%PDF-1.7'), contentType: 'application/octet-stream' });
    transport.seedAttachmentBytes(id.accountId, 'sm_m_pdf_ri', 'csv1', { buffer: Buffer.from('a,b\n1,2'), contentType: 'application/octet-stream' });

    const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    let upstreamMode = 'png';
    let dnsMode = 'public';
    const handler = createMailApiHandler({
      db,
      getIam: () => iam,
      getPolicy: () => null,
      getMailConfig: () => mailConfig,
      getTransport: () => transport,
      authController,
      coordinator: { processDueJobs: async () => {} },
      getConnection: () => ({ admit: () => ({ peer: { principal: { kind: 'owner' } } }) }),
      remoteImageLookup: async () => (dnsMode === 'private' ? [{ address: [10, 2, 3, 4].join('.') }] : [{ address: '93.184.216.34' }]),
      remoteImageFetch: async () => {
        if (upstreamMode === 'svg') {
          return new Response('<svg/>', { status: 200, headers: { 'content-type': 'image/svg+xml' } });
        }
        return new Response(pngBytes, { status: 200, headers: { 'content-type': 'image/png' } });
      },
    });

    // Block literal loopback/private IPs & localhost.
    const assertUnifiedBlock = (res, label) => {
      assert.equal(res.status, 400, `expected 400 for ${label}`);
      assert.equal(res.json?.error?.code, 'INVALID_INPUT', `expected INVALID_INPUT for ${label}`);
      assert.equal(res.json?.error?.details?.reason, 'remote-image-blocked', `expected remote-image-blocked for ${label}`);
    };
    for (const badHost of ['127.0.0.1', [10, 0, 0, 1].join('.'), 'localhost', [192, 168, 1, 5].join('.'), [198, 51, 100, 7].join('.'), [203, 0, 113, 9].join('.')]) {
      const badUrl = `http://${badHost}/a.png`;
      assertUnifiedBlock(await invoke(handler, 'GET', `/messages/m_clean_ri/remote-image?url=${encodeURIComponent(badUrl)}`), badUrl);
    }
    // Block DNS resolving to private IP & DNS failure (unified error code eliminates host oracle).
    dnsMode = 'private';
    assertUnifiedBlock(await invoke(handler, 'GET', `/messages/m_clean_ri/remote-image?url=${encodeURIComponent('https://internal.example/a.png')}`), 'dns-private');
    dnsMode = 'throw';
    const dnsThrowHandler = createMailApiHandler({
      db,
      getIam: () => iam,
      getPolicy: () => null,
      getMailConfig: () => mailConfig,
      getTransport: () => transport,
      authController,
      coordinator: { processDueJobs: async () => {} },
      getConnection: () => ({ admit: () => ({ peer: { principal: { kind: 'owner' } } }) }),
      remoteImageLookup: async () => { throw new Error('ENOTFOUND'); },
      remoteImageFetch: async () => new Response(pngBytes, { status: 200, headers: { 'content-type': 'image/png' } }),
    });
    assertUnifiedBlock(await invoke(dnsThrowHandler, 'GET', `/messages/m_clean_ri/remote-image?url=${encodeURIComponent('https://missing.example/a.png')}`), 'dns-throw');
    // Block spam messages.
    dnsMode = 'public';
    assert.equal((await invoke(handler, 'GET', `/messages/m_spam_ri/remote-image?url=${encodeURIComponent('https://cdn.example/a.png')}`)).status, 400);
    // Block SVG upstream response with unified error code.
    upstreamMode = 'svg';
    assertUnifiedBlock(await invoke(handler, 'GET', `/messages/m_clean_ri/remote-image?url=${encodeURIComponent('https://cdn.example/a.svg')}`), 'upstream-svg');
    // Allow valid public PNG raster image.
    upstreamMode = 'png';
    const okPng = await invoke(handler, 'GET', `/messages/m_clean_ri/remote-image?url=${encodeURIComponent('https://cdn.example/a.png')}`);
    assert.equal(okPng.status, 200);
    assert.equal(okPng.headers['content-type'], 'image/png');
    assert.equal(okPng.headers['x-content-type-options'], 'nosniff');
    assert.deepEqual(okPng.buffer, pngBytes);

    // Inline PDF & CSV preview allowed via filename extension fallback.
    const okPdf = await invoke(handler, 'GET', '/messages/m_pdf_ri/attachments/pdf1/download?inline=1');
    assert.equal(okPdf.status, 200);
    assert.equal(okPdf.headers['content-type'], 'application/pdf');
    assert.ok(String(okPdf.headers['content-disposition']).startsWith('inline;'));
    assert.equal(okPdf.headers['content-security-policy'], undefined);

    const okCsv = await invoke(handler, 'GET', '/messages/m_pdf_ri/attachments/csv1/download?inline=1');
    assert.equal(okCsv.status, 200);
    assert.ok(String(okCsv.headers['content-type']).startsWith('text/csv'));
    assert.ok(String(okCsv.headers['content-disposition']).startsWith('inline;'));

    // Magic-byte sniffing for octet-stream inline image (no extension), spoofed SVG/HTML block, >2MB text cap, and extended code/config text preview.
    db.prepare(
      `INSERT INTO mail_message (
         account_id, message_id, ingest_seq, server_mid, folder_id, spam_state, spam_source, spam_rule_version,
         from_addr, to_json, cc_json, subject, snippet, received_at, has_attachment, attachments_json, raw_headers_whitelist_json, updated_at
       ) VALUES (?, 'm_extra_att', 4, 'sm_extra_att', 'inbox', 'clean', 'folder_role', 'v1', ?, '[]', '[]', 'extra', '', '2026-12-29T01:00:00.000Z', 1, ?, '{}', '2026-12-29T01:00:00.000Z')`,
    ).run(id.accountId, addr('sender'), JSON.stringify([
      { id: 'inl_raw', fileName: 'inline-1', mimeType: 'application/octet-stream', byteSize: pngBytes.byteLength, isInline: true, kind: 'inline' },
      { id: 'spoof_png', fileName: 'evil.png', mimeType: 'image/png', byteSize: 32, isInline: false, kind: 'attachment' },
      { id: 'spoof_jpg', fileName: 'evil.jpg', mimeType: 'image/jpeg', byteSize: 32, isInline: false, kind: 'attachment' },
      { id: 'big_log', fileName: 'huge.log', mimeType: 'text/plain', byteSize: 2 * 1024 * 1024 + 10, isInline: false, kind: 'attachment' },
      { id: 'cfg_yml', fileName: 'deploy.yaml', mimeType: 'application/octet-stream', byteSize: 24, isInline: false, kind: 'attachment' },
      { id: 'src_py', fileName: 'tool.py', mimeType: 'application/octet-stream', byteSize: 24, isInline: false, kind: 'attachment' },
      { id: 'doc_md', fileName: 'README.markdown', mimeType: 'application/octet-stream', byteSize: 24, isInline: false, kind: 'attachment' },
      { id: 'avif_img', fileName: 'hero.avif', mimeType: 'application/octet-stream', byteSize: 20, isInline: false, kind: 'attachment' },
    ]));
    const avifBytes = Buffer.from([0, 0, 0, 20, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66, 0, 0, 0, 0, 0, 0, 0, 0]);
    transport.seedAttachmentBytes(id.accountId, 'sm_extra_att', 'inl_raw', { buffer: pngBytes, contentType: 'application/octet-stream' });
    transport.seedAttachmentBytes(id.accountId, 'sm_extra_att', 'spoof_png', { buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), contentType: 'image/png' });
    transport.seedAttachmentBytes(id.accountId, 'sm_extra_att', 'spoof_jpg', { buffer: Buffer.from('<!doctype html><script>alert(1)</script>'), contentType: 'image/jpeg' });
    transport.seedAttachmentBytes(id.accountId, 'sm_extra_att', 'big_log', { buffer: Buffer.alloc(2 * 1024 * 1024 + 10, 0x61), contentType: 'text/plain' });
    transport.seedAttachmentBytes(id.accountId, 'sm_extra_att', 'cfg_yml', { buffer: Buffer.from('name: demo\n'), contentType: 'application/octet-stream' });
    transport.seedAttachmentBytes(id.accountId, 'sm_extra_att', 'src_py', { buffer: Buffer.from('print("ok")\n'), contentType: 'application/octet-stream' });
    transport.seedAttachmentBytes(id.accountId, 'sm_extra_att', 'doc_md', { buffer: Buffer.from('# Title\n'), contentType: 'application/octet-stream' });
    transport.seedAttachmentBytes(id.accountId, 'sm_extra_att', 'avif_img', { buffer: avifBytes, contentType: 'application/octet-stream' });

    const sniffedPng = await invoke(handler, 'GET', '/messages/m_extra_att/attachments/inl_raw/download?inline=1');
    assert.equal(sniffedPng.status, 200);
    assert.equal(sniffedPng.headers['content-type'], 'image/png');
    assert.ok(String(sniffedPng.headers['content-disposition']).startsWith('inline;'));

    const spoofSvg = await invoke(handler, 'GET', '/messages/m_extra_att/attachments/spoof_png/download?inline=1');
    assert.equal(spoofSvg.headers['content-type'], 'application/octet-stream');
    assert.ok(String(spoofSvg.headers['content-disposition']).startsWith('attachment;'));

    const spoofHtml = await invoke(handler, 'GET', '/messages/m_extra_att/attachments/spoof_jpg/download?inline=1');
    assert.equal(spoofHtml.headers['content-type'], 'application/octet-stream');
    assert.ok(String(spoofHtml.headers['content-disposition']).startsWith('attachment;'));

    const bigLog = await invoke(handler, 'GET', '/messages/m_extra_att/attachments/big_log/download?inline=1');
    assert.equal(bigLog.headers['content-type'], 'application/octet-stream');
    assert.ok(String(bigLog.headers['content-disposition']).startsWith('attachment;'));

    const yamlRes = await invoke(handler, 'GET', '/messages/m_extra_att/attachments/cfg_yml/download?inline=1');
    assert.ok(String(yamlRes.headers['content-type']).startsWith('text/yaml'));
    assert.ok(String(yamlRes.headers['content-disposition']).startsWith('inline;'));

    const pyRes = await invoke(handler, 'GET', '/messages/m_extra_att/attachments/src_py/download?inline=1');
    assert.ok(String(pyRes.headers['content-type']).startsWith('text/plain'));
    assert.ok(String(pyRes.headers['content-disposition']).startsWith('inline;'));

    const mdRes = await invoke(handler, 'GET', '/messages/m_extra_att/attachments/doc_md/download?inline=1');
    assert.ok(String(mdRes.headers['content-type']).startsWith('text/markdown'));
    assert.ok(String(mdRes.headers['content-disposition']).startsWith('inline;'));

    const avifRes = await invoke(handler, 'GET', '/messages/m_extra_att/attachments/avif_img/download?inline=1');
    assert.equal(avifRes.headers['content-type'], 'image/avif');
    assert.ok(String(avifRes.headers['content-disposition']).startsWith('inline;'));

    // Redirect handling on remote-image proxy: allow <=3 public hops, block redirect to private IP, reject >3 hops,
    // and unify network / non-2xx errors to 400 INVALID_INPUT (remote-image-blocked).
    let hopCount = 0;
    const redirectHandler = createMailApiHandler({
      db,
      getIam: () => iam,
      getPolicy: () => null,
      getMailConfig: () => mailConfig,
      getTransport: () => transport,
      authController,
      coordinator: { processDueJobs: async () => {} },
      getConnection: () => ({ admit: () => ({ peer: { principal: { kind: 'owner' } } }) }),
      remoteImageLookup: async (host) => (host === 'priv.example' ? [{ address: [10, 9, 8, 7].join('.') }] : [{ address: '93.184.216.34' }]),
      remoteImageFetch: async (url) => {
        hopCount += 1;
        if (url === 'https://hop1.example/a.png') {
          return new Response(null, { status: 302, headers: { location: 'https://cdn.example/final.png' } });
        }
        if (url === 'https://evil-redir.example/a.png') {
          return new Response(null, { status: 302, headers: { location: 'https://priv.example/secret.png' } });
        }
        if (url.startsWith('https://loop.example/')) {
          return new Response(null, { status: 302, headers: { location: `https://loop.example/${hopCount}.png` } });
        }
        if (url === 'https://down.example/a.png') {
          throw new Error('ECONNREFUSED');
        }
        if (url === 'https://missing-img.example/a.png') {
          return new Response('nope', { status: 404 });
        }
        return new Response(pngBytes, { status: 200, headers: { 'content-type': 'image/png' } });
      },
    });
    const okRedir = await invoke(redirectHandler, 'GET', `/messages/m_clean_ri/remote-image?url=${encodeURIComponent('https://hop1.example/a.png')}`);
    assert.equal(okRedir.status, 200);
    assert.deepEqual(okRedir.buffer, pngBytes);
    assertUnifiedBlock(await invoke(redirectHandler, 'GET', `/messages/m_clean_ri/remote-image?url=${encodeURIComponent('https://evil-redir.example/a.png')}`), 'priv-redir');
    assertUnifiedBlock(await invoke(redirectHandler, 'GET', `/messages/m_clean_ri/remote-image?url=${encodeURIComponent('https://loop.example/0.png')}`), 'loop-redir');
    assertUnifiedBlock(await invoke(redirectHandler, 'GET', `/messages/m_clean_ri/remote-image?url=${encodeURIComponent('https://down.example/a.png')}`), 'net-down');
    assertUnifiedBlock(await invoke(redirectHandler, 'GET', `/messages/m_clean_ri/remote-image?url=${encodeURIComponent('https://missing-img.example/a.png')}`), 'upstream-404');

    // Spoofed PDF (.pdf / application/pdf without %PDF magic or containing HTML) must downgrade to attachment + octet-stream + sandbox CSP.
    db.prepare(
      `INSERT INTO mail_message (
         account_id, message_id, ingest_seq, server_mid, folder_id, spam_state, spam_source, spam_rule_version,
         from_addr, to_json, cc_json, subject, snippet, received_at, has_attachment, attachments_json, raw_headers_whitelist_json, updated_at
       ) VALUES (?, 'm_spoof_pdf', 5, 'sm_spoof_pdf', 'inbox', 'clean', 'folder_role', 'v1', ?, '[]', '[]', 'spoof pdf', '', '2026-12-29T01:00:00.000Z', 1, ?, '{}', '2026-12-29T01:00:00.000Z')`,
    ).run(id.accountId, addr('sender'), JSON.stringify([
      { id: 'spoof_pdf_html', fileName: 'fake.pdf', mimeType: 'application/pdf', byteSize: 40, isInline: false, kind: 'attachment' },
      { id: 'spoof_pdf_bin', fileName: 'notpdf.pdf', mimeType: 'application/pdf', byteSize: 16, isInline: false, kind: 'attachment' },
    ]));
    transport.seedAttachmentBytes(id.accountId, 'sm_spoof_pdf', 'spoof_pdf_html', { buffer: Buffer.from('<!doctype html><script>alert(1)</script>'), contentType: 'application/pdf' });
    transport.seedAttachmentBytes(id.accountId, 'sm_spoof_pdf', 'spoof_pdf_bin', { buffer: Buffer.from('NOT-A-PDF-HEADER'), contentType: 'application/pdf' });
    for (const attId of ['spoof_pdf_html', 'spoof_pdf_bin']) {
      const spoofPdf = await invoke(handler, 'GET', `/messages/m_spoof_pdf/attachments/${attId}/download?inline=1`);
      assert.equal(spoofPdf.status, 200);
      assert.equal(spoofPdf.headers['content-type'], 'application/octet-stream');
      assert.ok(String(spoofPdf.headers['content-disposition']).startsWith('attachment;'));
      assert.equal(spoofPdf.headers['content-security-policy'], "sandbox; default-src 'none'");
    }
  } finally {
    db.close();
  }
});

test('isPrivateOrReservedIp strictly restricts IPv6 to global unicast 2000::/3 and fetchPinnedRemoteImage prevents DNS rebinding', async () => {
  const { EventEmitter } = await import('node:events');
  const { isPrivateOrReservedIp, fetchPinnedRemoteImage, handleRecallAttachmentRoutes } = await import('../../src/routes/recall-attachment-routes.mjs');

  const priv10 = [10, 0, 0, 1].join('.');
  const loop4 = [127, 0, 0, 1].join('.');
  for (const blocked of [
    `::${loop4}`,
    `::ffff:${loop4}`,
    '::ffff:7f00:1',
    `64:ff9b::${priv10}`,
    '64:ff9b:1::1',
    '2002:0a00:0001::1',
    '2001:db8::1',
    '2001::1',
    '3fff::1',
    'fec0::1',
    'fc00::1',
    'fe80::1',
    'fe80::1%eth0',
    'ff02::1',
    '100::1',
  ]) {
    assert.equal(isPrivateOrReservedIp(blocked), true, `expected blocked IPv6: ${blocked}`);
  }
  assert.equal(isPrivateOrReservedIp('2606:2800:220:1:248:1893:25c8:1946'), false);

  // 1. DNS lookup runs exactly once per hop; pinned lookup returns only validated public IP and preserves TLS SNI.
  let lookupCalls = 0;
  let capturedOpts = null;
  let capturedLookupSingle = null;
  let capturedLookupAll = null;
  const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const makeMockRequest = (remoteAddress) => (opts, onResponse) => {
    capturedOpts = opts;
    opts.lookup('rebind.example', { family: 0 }, (err, address, family) => {
      capturedLookupSingle = { err, address, family };
    });
    opts.lookup('rebind.example', { all: true }, (err, records) => {
      capturedLookupAll = { err, records };
    });
    const req = new EventEmitter();
    req.destroyed = false;
    req.destroy = () => { req.destroyed = true; };
    req.end = () => {
      queueMicrotask(() => {
        const res = new EventEmitter();
        res.statusCode = 200;
        res.headers = { 'content-type': 'image/png' };
        res.socket = { remoteAddress };
        res.resume = () => {};
        res.destroy = () => {};
        onResponse(res);
        if (!req.destroyed) {
          res.emit('data', pngBytes);
          res.emit('end');
        }
      });
    };
    return req;
  };

  const pinnedOk = await fetchPinnedRemoteImage(new URL('https://rebind.example/pic.png'), {
    resolvedAddresses: [{ address: '93.184.216.34', family: 4 }],
    requestImpl: makeMockRequest('93.184.216.34'),
  });
  assert.equal(pinnedOk.status, 200);
  assert.equal(pinnedOk.contentType, 'image/png');
  assert.deepEqual(pinnedOk.buffer, pngBytes);
  assert.equal(capturedOpts.servername, 'rebind.example');
  assert.deepEqual(capturedLookupSingle, { err: null, address: '93.184.216.34', family: 4 });
  assert.deepEqual(capturedLookupAll, { err: null, records: [{ address: '93.184.216.34', family: 4 }] });

  // 2. Socket remoteAddress resolving to private/loopback at connect/response time is rejected even if lookup was public.
  await assert.rejects(
    () => fetchPinnedRemoteImage(new URL('https://rebind.example/pic.png'), {
      resolvedAddresses: [{ address: '93.184.216.34', family: 4 }],
      requestImpl: makeMockRequest(priv10),
    }),
    (err) => err?.code === 'INVALID_INPUT' && err?.details?.reason === 'remote-image-blocked',
  );

  // 3. Route handler invokes remoteImageLookup strictly once before calling fetch.
  const db = openMailDatabase(':memory:');
  try {
    seedAccount(db, 'acc_pin', addr('alice'));
    seedMsg(db, { accountId: 'acc_pin', messageId: 'm_pin', seq: 1, folderId: 'inbox', direction: 'inbound', spamState: 'clean' });
    let capturedAddrs = null;
    const req = Readable.from([]);
    const res = {
      status: 200,
      headers: {},
      body: Buffer.alloc(0),
      writeHead(s, h) { this.status = s; this.headers = h ?? {}; },
      end(b) { if (b) this.body = Buffer.isBuffer(b) ? b : Buffer.from(b); },
    };
    const handled = await handleRecallAttachmentRoutes({
      req,
      res,
      method: 'GET',
      pathname: '/messages/m_pin/remote-image',
      rawUrl: new URL('http://127.0.0.1/mail/v1/messages/m_pin/remote-image?url=https%3A%2F%2Frebind.example%2Fa.png'),
      db,
      accountId: 'acc_pin',
      transport: null,
      remoteImageLookup: async () => {
        lookupCalls += 1;
        return lookupCalls === 1 ? [{ address: '93.184.216.34', family: 4 }] : [{ address: priv10, family: 4 }];
      },
      remoteImageFetch: async (_url, init) => {
        capturedAddrs = init.resolvedAddresses;
        return new Response(pngBytes, { status: 200, headers: { 'content-type': 'image/png' } });
      },
      clock: () => Date.now(),
    });
    assert.equal(handled, true);
    assert.equal(lookupCalls, 1);
    assert.deepEqual(capturedAddrs, [{ address: '93.184.216.34', family: 4 }]);
    assert.equal(res.status, 200);
  } finally {
    closeMailDatabase(db);
  }
});

test('F15: reconcileRecallRequest never re-invokes recallMessage and resolveRecallRequest settles recall_unverified', async () => {
  const db = openMailDatabase(':memory:');
  try {
    ensureAccountBinding(db, {
      accountId: 'acc_rcl',
      employeeScope: 'iss:acc_rcl',
      mailboxEmail: addr('alice'),
      nowIso: '2026-12-28T00:00:00.000Z',
    });
    db.prepare(
      `INSERT INTO mail_folder (account_id, folder_id, display_name, role, unread_count, sync_cursor, updated_at)
       VALUES ('acc_rcl', 'sent', '已发送', 'sent', 0, NULL, '2026-12-28T00:00:00.000Z')`,
    ).run();
    db.prepare(
      `INSERT INTO mail_message (
         account_id, message_id, ingest_seq, server_mid, folder_id, direction, is_read,
         spam_state, spam_source, spam_rule_version, from_name, from_addr, to_json, cc_json,
         subject, received_at, snippet, body_text, raw_headers_whitelist_json, updated_at
       ) VALUES ('acc_rcl', 'm_rcl', 1, 'sm_rcl', 'sent', 'outbound', 1,
         'clean', 'folder_role', 'v1', 'Alice', ?, ?, '[]',
         'Recall test', '2026-12-28T08:00:00.000Z', '', '', '{}', '2026-12-28T08:00:00.000Z')`,
    ).run(addr('alice'), JSON.stringify([addr('bob')]));

    const created = createRecallRequest(db, { accountId: 'acc_rcl', messageId: 'm_rcl' });
    let recallCalls = 0;
    const flakyTransport = {
      capabilities: { available: true, supportsRecall: true },
      async recallMessage() {
        recallCalls += 1;
        throw new Error('timeout');
      },
    };
    const unsettled = await confirmRecallRequest(db, { accountId: 'acc_rcl', recallId: created.id, transport: flakyTransport });
    assert.equal(unsettled.state, 'recall_unverified');
    assert.equal(recallCalls, 1);

    const checked = await reconcileRecallRequest(db, { accountId: 'acc_rcl', recallId: created.id, transport: flakyTransport });
    assert.equal(recallCalls, 1, 'reconcileRecallRequest must NEVER re-invoke recallMessage');
    assert.equal(checked.state, 'recall_unverified');
    assert.equal(checked.verified, false);
    assert.equal(checked.subject, 'Recall test');
    assert.equal(checked.toSummary, addr('bob'));

    assert.throws(
      () => resolveRecallRequest(db, { accountId: 'acc_rcl', recallId: created.id, resolution: 'mark_delivered', confirm: false }),
      (err) => err?.code === 'INVALID_INPUT',
    );
    const resolved = resolveRecallRequest(db, { accountId: 'acc_rcl', recallId: created.id, resolution: 'mark_delivered', confirm: true });
    assert.equal(resolved.state, 'failed_known');
    assert.equal(resolved.errorCode, 'USER_MARKED_DELIVERED');
    assert.equal(resolved.subject, 'Recall test');
    assert.equal(resolved.toSummary, addr('bob'));
  } finally {
    closeMailDatabase(db);
  }
});

test('Commit C regression: AttachmentLightbox blocks SVG/HTML/unsupported tabs, aligns DSH dark palette, excludes inline from ZIP, and RecallModal formats HH:MM:SS', async () => {
  const { readFileSync } = await import('node:fs');
  const lbSrc = readFileSync(new URL('../../src/ui/AttachmentLightbox.tsx', import.meta.url), 'utf8');
  assert.match(lbSrc, /!previewInfo\.previewable \|\| previewInfo\.reason === 'unsupported_type'/);
  assert.match(lbSrc, /from '@heluo\/forge-ui\/tokens'/);
  assert.match(lbSrc, /const bg = palette\['--dsw-alias-bg-layer-1'\]/);
  assert.match(lbSrc, /const fg = palette\['--dsw-alias-label-primary'\]/);
  assert.match(lbSrc, /const link = palette\['--dsw-alias-state-business-primary'\]/);
  assert.match(lbSrc, /att\.kind !== 'inline'/);
  assert.match(lbSrc, /archiveEligible\.length > 50 \|\| archiveTotalBytes > 100 \* 1024 \* 1024/);
  assert.doesNotMatch(lbSrc, /图片\/PDF\/音视频/);
  const recallSrc = readFileSync(new URL('../../src/ui/RecallModal.tsx', import.meta.url), 'utf8');
  assert.match(recallSrc, /if \(clamped >= 3600\)/);
  assert.match(recallSrc, /data-variant="primary"[\s\S]*取消撤回/);
  const readerSrc = readFileSync(new URL('../../src/ui/Reader.tsx', import.meta.url), 'utf8');
  assert.match(readerSrc, /className="fmail-reader-stage" data-host-theme=\{hostTheme\} data-paper=\{effectivePaper\}/);
  const routeSrc = readFileSync(new URL('../../src/routes/attachment-cache-routes.mjs', import.meta.url), 'utf8');
  assert.match(routeSrc, /decodeTextWithFallback\(prefixBuf\)/);
});
