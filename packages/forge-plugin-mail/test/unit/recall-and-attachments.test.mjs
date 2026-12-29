import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import test from 'node:test';

import {
  cancelRecallRequest,
  confirmRecallRequest,
  createRecallRequest,
  getLatestRecallForMessage,
  listRecallRequests,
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
  const res = {
    writeHead(s, h) { status = s; headers = h ?? {}; },
    end(chunk) { if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))); },
  };
  await handler(req, res);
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
    for (const badHost of ['127.0.0.1', [10, 0, 0, 1].join('.'), 'localhost', [192, 168, 1, 5].join('.')]) {
      const badUrl = `http://${badHost}/a.png`;
      const blocked = await invoke(handler, 'GET', `/messages/m_clean_ri/remote-image?url=${encodeURIComponent(badUrl)}`);
      assert.equal(blocked.status, 400, `expected SSRF block for ${badUrl}`);
    }
    // Block DNS resolving to private IP.
    dnsMode = 'private';
    assert.equal((await invoke(handler, 'GET', `/messages/m_clean_ri/remote-image?url=${encodeURIComponent('https://internal.example/a.png')}`)).status, 400);
    // Block spam messages.
    dnsMode = 'public';
    assert.equal((await invoke(handler, 'GET', `/messages/m_spam_ri/remote-image?url=${encodeURIComponent('https://cdn.example/a.png')}`)).status, 400);
    // Block SVG upstream response.
    upstreamMode = 'svg';
    assert.equal((await invoke(handler, 'GET', `/messages/m_clean_ri/remote-image?url=${encodeURIComponent('https://cdn.example/a.svg')}`)).status, 400);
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
  } finally {
    db.close();
  }
});
