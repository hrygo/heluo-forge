import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Readable, Writable } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { apply } from '../../src/index.mjs';
import { MAIL_ERROR_CODES, MAIL_ERROR_SPECS, toErrorResponse } from '../../src/transport/error-map.mjs';
import { createFakeTransport } from '../../src/transport/fake.mjs';

const PKG_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const RULE_VER = `sha256:${createHash('sha256').update('rules-v1').digest('hex')}`;
const addr = (local, domain = 'corp.example') => `${local}@${domain}`;

function createMockCtx({
  iamSession,
  email = addr('alice'),
  policyState = 'absent',
  admit = () => ({ peer: { principal: { kind: 'owner' } } }),
  connectionAvailable = true,
}) {
  const routes = [];
  const listeners = new Map();
  const policy = {
    contentScanInfo: () => ({
      schema: 'heluo.policy.content-scan.v1',
      state: policyState,
      ruleSetVersion: policyState === 'absent' || policyState === 'verified' ? RULE_VER : null,
      maxPayloadBytes: 262144,
    }),
    scanContent: () => ({
      schema: 'heluo.policy.content-scan.v1',
      state: policyState,
      ruleSetVersion: policyState === 'absent' || policyState === 'verified' ? RULE_VER : null,
      maxPayloadBytes: 262144,
      findings: [],
      hard: [],
      confirm: [],
      soft: [],
      skipped: [],
      truncated: false,
    }),
    redactExcerpt: (v) => String(v ?? '').slice(0, 4) + '…',
  };
  const iam = {
    getSession: () => iamSession.current,
    getIdentityProfile: () => ({ email }),
    resolveIdentityProfile: async () => ({ email }),
  };
  let connectionInjected = false;
  const connection = connectionAvailable
    ? {
        admit(request) {
          if (!connectionInjected) throw new Error('cannot get property "connection.authentication" without inject');
          return admit(request);
        },
      }
    : undefined;
  const scope = {
    iam,
    policy,
    credentials: null,
    ...(connectionAvailable ? { connection, 'connection:authentication': {} } : {}),
    webServer: { register: (r) => { routes.push(r); return () => {}; } },
  };
  const ctx = {
    get(key) {
      if (key === 'iam') return iam;
      if (key === 'policy') return policy;
      if (key === 'credentials') return null;
      if (key === 'connection') return connection;
      return undefined;
    },
    inject(deps, cb) {
      if (!deps.every((d) => Object.prototype.hasOwnProperty.call(scope, d))) return;
      if (deps.includes('connection') && deps.includes('connection:authentication')) connectionInjected = true;
      cb(scope);
    },
    on(event, fn) {
      listeners.set(event, fn);
    },
    emit(event) {
      listeners.get(event)?.();
    },
    effect() {},
  };
  return { ctx, routes };
}

async function invoke(handler, method, path, body = undefined, headers = {}) {
  const payload = body === undefined ? '' : JSON.stringify(body);
  const req = Readable.from(payload ? [Buffer.from(payload)] : []);
  req.method = method;
  req.url = `/mail/v1${path}`;
  req.headers = {
    host: '127.0.0.1:4199',
    ...(method !== 'GET' ? { 'content-type': 'application/json', 'x-heluo-mail': '1', origin: 'http://127.0.0.1:4199' } : {}),
    ...headers,
  };
  let status = 200;
  let resHeaders = {};
  const chunks = [];
  const res = {
    writeHead(s, h) {
      status = s;
      resHeaders = h ?? {};
    },
    end(buf) {
      if (buf) chunks.push(Buffer.isBuffer(buf) ? buf : Buffer.from(buf));
    },
  };
  await handler(req, res);
  const text = Buffer.concat(chunks).toString('utf8');
  return { status, headers: resHeaders, body: text ? JSON.parse(text) : null };
}

test('V1-M1-05: covers all 15 stable error codes and all 29 /mail/v1 endpoints with FakeTransport', async () => {
  assert.equal(MAIL_ERROR_CODES.length, 15);
  for (const code of MAIL_ERROR_CODES) {
    const mapped = toErrorResponse({ code, message: 'RAW_SECRET_TEXT' });
    assert.equal(mapped.status, MAIL_ERROR_SPECS[code].status);
    assert.equal(mapped.body.error.code, code);
    assert.ok(!JSON.stringify(mapped.body).includes('RAW_SECRET_TEXT'));
  }

  const iamSession = {
    current: {
      status: 'ready',
      signedIn: true,
      accessExpiresAt: Date.now() + 60_000,
      principal: { issuer: 'https://iam.corp.example', subject: 'emp-001' },
    },
  };
  const { ctx } = createMockCtx({ iamSession });
  const transport = createFakeTransport();
  transport.startInteractiveAuth = async () => ({ ok: true, verifiedAt: '2026-12-26T08:00:00.000Z' });
  transport.abortAuth = async () => ({ ok: true });

  const mounted = apply(ctx, {
    dbPath: ':memory:',
    mail: { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' },
    transport,
  });

  try {
    // 1. GET /bootstrap (needs-login)
    const boot0 = await invoke(mounted.handler, 'GET', '/bootstrap');
    assert.equal(boot0.status, 200);
    assert.equal(boot0.body.bound, false);
    assert.equal(boot0.body.auth.state, 'needs-login');

    // 2. POST /auth/start -> 202 authorizing -> connected
    const start = await invoke(mounted.handler, 'POST', '/auth/start', {});
    assert.equal(start.status, 202);
    await new Promise((r) => setTimeout(r, 20));

    // 3. POST /auth/cancel (idempotent when already connected)
    const cancelAuth = await invoke(mounted.handler, 'POST', '/auth/cancel', {});
    assert.equal(cancelAuth.status, 200);
    assert.equal(cancelAuth.body.auth.state, 'connected');

    const boot1 = await invoke(mounted.handler, 'GET', '/bootstrap');
    assert.equal(boot1.body.bound, true);
    const accId = boot1.body.account.accountId;

    transport.seedFolders(accId, [{ id: 'inbox', name: '收件箱', role: 'inbox', unreadCount: 1 }]);
    transport.seedMessages(accId, [{
      serverMid: 'sm1',
      folderId: 'inbox',
      fromName: 'Bob',
      fromAddr: addr('bob'),
      to: [addr('alice')],
      subject: 'Welcome',
      snippet: 'Hi Alice',
      bodyHtml: '<p>Hi Alice</p><script>alert(1)</script>',
      isRead: false,
      receivedAt: '2026-12-26T08:00:00.000Z',
    }]);
    transport.seedOab(accId, [{ email: addr('bob'), name: 'Bob', dept: '研发', duty: '工程师', orgOrder: 1 }]);

    // 4-7: sync, folders, messages, message detail
    assert.equal((await invoke(mounted.handler, 'POST', '/sync', {})).status, 200);
    const folders = await invoke(mounted.handler, 'GET', '/folders');
    assert.equal(folders.body.folders.length, 1);
    const msgs = await invoke(mounted.handler, 'GET', '/messages?folder=inbox');
    assert.equal(msgs.body.items.length, 1);
    const msgId = msgs.body.items[0].id;
    const detail = await invoke(mounted.handler, 'GET', `/messages/${msgId}`);
    assert.equal(detail.status, 200);
    assert.ok(!detail.body.bodyView.sanitizedHtml.includes('<script'));

    // 8-13: drafts CRUD + send
    const created = await invoke(mounted.handler, 'POST', '/drafts', {
      kind: 'new',
      to: [addr('bob')],
      subject: 'Re',
      text: 'Reply text',
    });
    assert.equal(created.status, 201);
    const draftId = created.body.draftId;
    assert.equal((await invoke(mounted.handler, 'GET', '/drafts')).status, 200);
    assert.equal((await invoke(mounted.handler, 'GET', `/drafts/${draftId}`)).status, 200);
    const patched = await invoke(mounted.handler, 'PATCH', `/drafts/${draftId}`, {
      expectedRevision: 1,
      patch: { text: 'Edited' },
    });
    assert.equal(patched.status, 200);

    const draft2 = await invoke(mounted.handler, 'POST', '/drafts', {
      kind: 'new',
      to: [addr('bob')],
      subject: 'Discard',
      text: 'Bye',
    });
    assert.equal((await invoke(mounted.handler, 'POST', `/drafts/${draft2.body.draftId}/cancel`, { expectedRevision: 1 })).status, 200);

    // 25-27: protected recipients
    assert.equal((await invoke(mounted.handler, 'GET', '/protected-recipients')).status, 200);
    assert.equal((await invoke(mounted.handler, 'PUT', '/protected-recipients', { expectedVersion: 1, recipients: [addr('bob')] })).status, 200);

    // Trigger confirmation flow (13, 14, 15)
    const sentConf = await invoke(mounted.handler, 'POST', `/drafts/${draftId}/send`, {
      expectedRevision: 2,
      expectedDigest: patched.body.draftDigest,
      idempotencyKey: 'k_route_1',
    });
    assert.equal(sentConf.status, 200);
    assert.equal(sentConf.body.kind, 'confirmation');
    const confId = sentConf.body.confirmationId;

    const confirmed = await invoke(mounted.handler, 'POST', `/confirmations/${confId}/confirm`, {
      expectedDigest: patched.body.draftDigest,
      idempotencyKey: 'k_route_1',
    });
    assert.equal(confirmed.status, 202);
    const jobId = confirmed.body.sendJobId;

    assert.equal((await invoke(mounted.handler, 'POST', `/confirmations/${confId}/cancel`, {})).status, 200);

    // 16-19: send-jobs list, detail, cancel, reconcile
    assert.equal((await invoke(mounted.handler, 'GET', '/send-jobs')).status, 200);
    const activeBeforeCancel = await invoke(mounted.handler, 'GET', '/send-jobs?activeOnly=1&limit=5');
    assert.equal(activeBeforeCancel.status, 200);
    assert.equal(activeBeforeCancel.body.items.some((j) => j.id === jobId), true);
    assert.equal((await invoke(mounted.handler, 'GET', `/send-jobs/${jobId}`)).status, 200);
    assert.equal((await invoke(mounted.handler, 'POST', `/send-jobs/${jobId}/cancel`, {})).status, 200);
    const activeAfterCancel = await invoke(mounted.handler, 'GET', '/send-jobs?activeOnly=1&limit=5');
    assert.equal(activeAfterCancel.status, 200);
    assert.equal(activeAfterCancel.body.items.some((j) => j.id === jobId), false);
    const activeTrueAfterCancel = await invoke(mounted.handler, 'GET', '/send-jobs?activeOnly=true&limit=5');
    assert.equal(activeTrueAfterCancel.status, 200);
    assert.equal(activeTrueAfterCancel.body.items.some((j) => j.id === jobId), false);
    const activeFalseAfterCancel = await invoke(mounted.handler, 'GET', '/send-jobs?activeOnly=0&limit=5');
    assert.equal(activeFalseAfterCancel.status, 200);
    assert.equal(activeFalseAfterCancel.body.items.some((j) => j.id === jobId), true);
    const intersectCancelled = await invoke(mounted.handler, 'GET', '/send-jobs?activeOnly=1&state=cancelled');
    assert.equal(intersectCancelled.status, 200);
    assert.equal(intersectCancelled.body.items.length, 0);
    const invalidState = await invoke(mounted.handler, 'GET', '/send-jobs?state=bogus');
    assert.equal(invalidState.status, 400);
    assert.equal(invalidState.body.error.code, 'INVALID_INPUT');
    const fullHistoryAfterCancel = await invoke(mounted.handler, 'GET', '/send-jobs');
    assert.equal(fullHistoryAfterCancel.status, 200);
    assert.equal(fullHistoryAfterCancel.body.items.some((j) => j.id === jobId), true);
    // Reconcile on cancelled returns 409 STALE_REVISION
    assert.equal((await invoke(mounted.handler, 'POST', `/send-jobs/${jobId}/reconcile`, {})).status, 409);

    assert.equal((await invoke(mounted.handler, 'POST', '/protected-recipients/reset', { confirm: true })).status, 200);

    // 20-24: contacts suggest, bindings CRUD, oab sync
    assert.equal((await invoke(mounted.handler, 'POST', '/contacts/oab/sync', {})).status, 200);
    const suggest = await invoke(mounted.handler, 'GET', '/contacts/suggest?query=bob');
    assert.equal(suggest.status, 200);
    assert.equal(suggest.headers['cache-control'], 'no-store');
    assert.equal((await invoke(mounted.handler, 'PUT', '/contact-bindings', { displayName: '鲍勃', email: addr('bob') })).status, 200);
    assert.equal((await invoke(mounted.handler, 'GET', '/contact-bindings')).status, 200);
    assert.equal((await invoke(mounted.handler, 'DELETE', `/contact-bindings/${encodeURIComponent('鲍勃')}`)).status, 200);

    // 28-29: settings get/patch (reject DLP toggle!)
    assert.equal((await invoke(mounted.handler, 'GET', '/settings')).status, 200);
    assert.equal((await invoke(mounted.handler, 'PATCH', '/settings', { undoDelayMs: 3000 })).status, 200);
    assert.equal((await invoke(mounted.handler, 'PATCH', '/settings', { dlpEnabled: false })).status, 400);

    // Cross-account isolation / missing object returns 404
    assert.equal((await invoke(mounted.handler, 'GET', '/drafts/nonexistent')).status, 404);

    // Reject client privilege override keys
    assert.equal((await invoke(mounted.handler, 'POST', '/drafts', { accountId: 'acc_evil', kind: 'new', to: [] })).status, 400);

    // IAM denied blocks access immediately
    iamSession.current = { status: 'signed-out', signedIn: false };
    assert.equal((await invoke(mounted.handler, 'GET', '/bootstrap')).status, 401);
  } finally {
    mounted.teardown();
  }
});

test('V1-M1-01/07 static guards: zero @heluo/forge-core-policy imports, scoped CSS, zero bare colors, exact base gate', () => {
  const pkg = JSON.parse(readFileSync(join(PKG_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.private, true);
  assert.equal(pkg.dependencies, undefined);
  assert.ok(!pkg.files.includes('dev'));
  assert.ok(!JSON.stringify(pkg).includes('@heluo/forge-core-policy'));

  const patch = readFileSync(join(PKG_ROOT, 'cordis.patch.yml'), 'utf8');
  assert.ok(patch.includes('heluo-mail-gate'));
  assert.ok(patch.includes("'forgeEnterpriseBase@0.1.0': true"));

  const clientTs = readFileSync(join(PKG_ROOT, 'src/client.ts'), 'utf8');
  assert.ok(clientTs.includes('SETTINGS_SECTION_ORDER = 58'));
  assert.ok(!clientTs.includes('ctx.tools.register'));

  // Walk src/ and lib/ ensuring zero @heluo/forge-core-policy references.
  const walkFiles = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const p = join(dir, entry.name);
    return entry.isDirectory() ? walkFiles(p) : [p];
  });
  for (const file of [...walkFiles(join(PKG_ROOT, 'src')), ...walkFiles(join(PKG_ROOT, 'lib'))]) {
    const content = readFileSync(file, 'utf8');
    assert.ok(!content.includes('@heluo/forge-core-policy'), `forbidden policy import in ${file}`);
  }

  // CSS scoping and zero bare hex/rgb colors.
  const cssDir = join(PKG_ROOT, 'src/ui/styles');
  for (const name of readdirSync(cssDir).filter((n) => n.endsWith('.css'))) {
    const css = readFileSync(join(cssDir, name), 'utf8');
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/u.test(css), `bare hex color in ${name}`);
    assert.ok(!/\brgba?\(/iu.test(css), `bare rgb/rgba color in ${name}`);
    assert.ok(!/\b100v[wh]\b/iu.test(css), `forbidden viewport unit in ${name}`);
    assert.ok(css.includes('.fmail-root') || css.includes('.fmail-settings') || css.includes('.fmail-capsule') || css.includes('.fmail-chat-card'), `unscoped CSS in ${name}`);
  }
});

test('mail API admission uses the injected connection owner boundary', async () => {
  const iamSession = {
    current: {
      status: 'ready',
      signedIn: true,
      accessExpiresAt: Date.now() + 60_000,
      principal: { issuer: 'https://iam.corp.example', subject: 'emp-admit' },
    },
  };
  const mail = { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' };
  const mount = (options = {}) => {
    const { ctx } = createMockCtx({ iamSession, ...options });
    return apply(ctx, {
      dbPath: ':memory:',
      mail,
      transport: createFakeTransport(),
      probeReachability: async () => ({ reachable: true, reason: 'ok' }),
    });
  };

  const owner = mount();
  try {
    const res = await invoke(owner.handler, 'GET', '/availability');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { visible: true, reachable: true, reason: 'ok' });
  } finally {
    owner.teardown();
  }

  for (const [label, options, status, code] of [
    ['missing connection', { connectionAvailable: false }, 503, 'TRANSPORT_UNAVAILABLE'],
    ['unauthenticated connection', { admit: () => ({ rejection: 401 }) }, 401, 'IAM_DENIED'],
    ['denied connection', { admit: () => ({ rejection: 403 }) }, 403, 'IAM_DENIED'],
    ['non-owner peer', { admit: () => ({ peer: { principal: { kind: 'guest' } } }) }, 403, 'IAM_DENIED'],
  ]) {
    const mounted = mount(options);
    try {
      const res = await invoke(mounted.handler, 'GET', '/availability');
      assert.equal(res.status, status, label);
      assert.equal(res.body.error.code, code, label);
    } finally {
      mounted.teardown();
    }
  }
});

test('EGM R2 regression: strict pagination validation, POST /sync folderId type, and exact JSON content-type', async () => {
  const iamSession = {
    current: {
      status: 'ready',
      signedIn: true,
      accessExpiresAt: Date.now() + 600_000,
      principal: { issuer: ['https:', '', 'iam.corp.test'].join('/'), subject: 'u_r2' },
    },
  };
  const { ctx } = createMockCtx({ iamSession, email: addr('alice', 'corp.test') });
  const transport = createFakeTransport();
  transport.startInteractiveAuth = async () => ({ ok: true, verifiedAt: '2026-12-26T08:00:00.000Z' });
  transport.abortAuth = async () => ({ ok: true });
  const mounted = apply(ctx, {
    dbPath: ':memory:',
    mail: { webmailUrl: ['https:', '', 'mail.corp.test'].join('/'), emailDomain: 'corp.test' },
    transport,
  });
  try {
    await invoke(mounted.handler, 'GET', '/bootstrap');
    await invoke(mounted.handler, 'POST', '/auth/start', {});
    await new Promise((r) => setTimeout(r, 30));

    assert.equal((await invoke(mounted.handler, 'GET', '/messages?limit=0')).status, 400);
    assert.equal((await invoke(mounted.handler, 'GET', '/messages?limit=10abc')).status, 400);
    assert.equal((await invoke(mounted.handler, 'GET', '/messages?cursor=xyz')).status, 400);
    assert.equal((await invoke(mounted.handler, 'GET', '/drafts?limit=0')).status, 400);
    assert.equal((await invoke(mounted.handler, 'GET', '/send-jobs?cursor=-1')).status, 400);
    assert.equal((await invoke(mounted.handler, 'GET', '/contacts/suggest?limit=0')).status, 400);
    assert.equal((await invoke(mounted.handler, 'POST', '/sync', { folderId: 123 })).status, 400);
    assert.equal((await invoke(mounted.handler, 'POST', '/sync', {}, { 'content-type': 'text/plain; application/json' })).status, 400);
  } finally {
    mounted.teardown();
  }
});

test('account-mismatch can recover via explicit POST /auth/start after the host condition is fixed', async () => {
  const iamSession = {
    current: {
      status: 'ready',
      signedIn: true,
      accessExpiresAt: Date.now() + 600_000,
      principal: { issuer: 'https://iam.corp.example', subject: 'u_mismatch_retry' },
    },
  };
  const { ctx } = createMockCtx({ iamSession, email: addr('alice') });
  const transport = createFakeTransport();
  let mismatch = true;
  transport.startInteractiveAuth = async () => (
    mismatch
      ? { ok: false, code: 'AUTH_ACCOUNT_MISMATCH' }
      : { ok: true, verifiedAt: '2026-12-26T08:00:00.000Z' }
  );
  transport.abortAuth = async () => ({ ok: true });
  const mounted = apply(ctx, {
    dbPath: ':memory:',
    mail: { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' },
    transport,
  });

  try {
    assert.equal((await invoke(mounted.handler, 'GET', '/bootstrap')).status, 200);
    assert.equal((await invoke(mounted.handler, 'POST', '/auth/start', {})).status, 202);
    await new Promise((resolveWait) => setTimeout(resolveWait, 20));
    const unavailable = await invoke(mounted.handler, 'GET', '/bootstrap');
    assert.equal(unavailable.body.auth.state, 'unavailable');
    assert.equal(unavailable.body.auth.reason, 'account-mismatch');

    mismatch = false;
    const retried = await invoke(mounted.handler, 'POST', '/auth/start', {});
    assert.equal(retried.status, 202, 'account-mismatch must not be a permanent dead end');
    await new Promise((resolveWait) => setTimeout(resolveWait, 20));
    const recovered = await invoke(mounted.handler, 'GET', '/bootstrap');
    assert.equal(recovered.body.auth.state, 'connected');
    assert.equal(recovered.body.bound, true);
  } finally {
    mounted.teardown();
  }
});

test('connected account can explicitly revalidate without changing identity', async () => {
  const iamSession = {
    current: {
      status: 'ready',
      signedIn: true,
      accessExpiresAt: Date.now() + 600_000,
      principal: { issuer: 'https://iam.corp.example', subject: 'u_revalidate' },
    },
  };
  const { ctx } = createMockCtx({ iamSession, email: addr('alice') });
  const transport = createFakeTransport();
  let authCalls = 0;
  transport.startInteractiveAuth = async () => {
    authCalls += 1;
    return { ok: true, verifiedAt: '2026-12-26T08:00:00.000Z' };
  };
  transport.abortAuth = async () => ({ ok: true });
  const mounted = apply(ctx, {
    dbPath: ':memory:',
    mail: { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' },
    transport,
  });
  try {
    await invoke(mounted.handler, 'GET', '/bootstrap');
    await invoke(mounted.handler, 'POST', '/auth/start', {});
    await new Promise((resolveWait) => setTimeout(resolveWait, 20));
    assert.equal((await invoke(mounted.handler, 'GET', '/bootstrap')).body.auth.state, 'connected');
    assert.equal((await invoke(mounted.handler, 'POST', '/auth/start', {})).status, 200);
    assert.equal(authCalls, 1);

    const revalidated = await invoke(mounted.handler, 'POST', '/auth/start', { revalidate: true });
    assert.equal(revalidated.status, 202);
    await new Promise((resolveWait) => setTimeout(resolveWait, 20));
    assert.equal(authCalls, 2);
    assert.equal((await invoke(mounted.handler, 'GET', '/bootstrap')).body.auth.state, 'connected');
    assert.equal((await invoke(mounted.handler, 'POST', '/auth/start', { revalidate: 'yes' })).status, 400);
  } finally {
    mounted.teardown();
  }
});

test('cancelling revalidation restores connected state and preserves lastVerifiedAt', async () => {
  const iamSession = {
    current: {
      status: 'ready',
      signedIn: true,
      accessExpiresAt: Date.now() + 600_000,
      principal: { issuer: 'https://iam.corp.example', subject: 'u_revalidate_cancel' },
    },
  };
  const { ctx } = createMockCtx({ iamSession, email: addr('alice') });
  const transport = createFakeTransport();
  let mode = 'ok';
  let releasePending = null;
  transport.startInteractiveAuth = async () => {
    if (mode === 'ok') return { ok: true, verifiedAt: '2026-12-26T08:00:00.000Z' };
    if (mode === 'cancelled') return { ok: false, code: 'AUTH_CANCELLED' };
    return new Promise((resolvePending) => {
      releasePending = resolvePending;
    });
  };
  transport.abortAuth = async () => ({ ok: true });
  const mounted = apply(ctx, {
    dbPath: ':memory:',
    mail: { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' },
    transport,
  });

  try {
    await invoke(mounted.handler, 'GET', '/bootstrap');
    await invoke(mounted.handler, 'POST', '/auth/start', {});
    await new Promise((r) => setTimeout(r, 20));
    const initialBoot = await invoke(mounted.handler, 'GET', '/bootstrap');
    assert.equal(initialBoot.body.auth.state, 'connected');
    assert.equal(initialBoot.body.auth.lastVerifiedAt, '2026-12-26T08:00:00.000Z');

    // Case 1: User closes the interactive login window -> transport returns AUTH_CANCELLED.
    mode = 'cancelled';
    assert.equal((await invoke(mounted.handler, 'POST', '/auth/start', { revalidate: true })).status, 202);
    await new Promise((r) => setTimeout(r, 20));
    const afterWindowCancel = await invoke(mounted.handler, 'GET', '/bootstrap');
    assert.equal(afterWindowCancel.body.auth.state, 'connected');
    assert.equal(afterWindowCancel.body.bound, true);
    assert.equal(afterWindowCancel.body.auth.lastVerifiedAt, '2026-12-26T08:00:00.000Z');

    // Case 2: User explicitly calls POST /auth/cancel while revalidation is in flight.
    mode = 'pending';
    assert.equal((await invoke(mounted.handler, 'POST', '/auth/start', { revalidate: true })).status, 202);
    const cancelled = await invoke(mounted.handler, 'POST', '/auth/cancel', {});
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.body.auth.state, 'connected');
    assert.equal(cancelled.body.auth.lastVerifiedAt, '2026-12-26T08:00:00.000Z');

    // Late resolution of the aborted attempt must not overwrite the restored connected state.
    releasePending?.({ ok: false, code: 'AUTH_NETWORK_UNREACHABLE' });
    await new Promise((r) => setTimeout(r, 20));
    const afterLateResolve = await invoke(mounted.handler, 'GET', '/bootstrap');
    assert.equal(afterLateResolve.body.auth.state, 'connected');
    assert.equal(afterLateResolve.body.bound, true);
    assert.equal(afterLateResolve.body.auth.lastVerifiedAt, '2026-12-26T08:00:00.000Z');
  } finally {
    mounted.teardown();
  }
});

test('SESSION_EXPIRED from protected API transitions Host auth state to needs-login/session-expired and allows re-auth without revalidate', async () => {
  const iamSession = {
    current: {
      status: 'ready',
      signedIn: true,
      accessExpiresAt: Date.now() + 600_000,
      principal: { issuer: 'https://iam.corp.example', subject: 'u_expire_sync' },
    },
  };
  const { ctx } = createMockCtx({ iamSession, email: addr('alice') });
  const transport = createFakeTransport();
  let failSyncExpired = true;
  transport.startInteractiveAuth = async () => ({ ok: true, verifiedAt: '2026-12-28T06:00:00.000Z' });
  transport.abortAuth = async () => ({ ok: true });
  const originalSyncFolders = transport.syncFolders.bind(transport);
  transport.syncFolders = async (args) => {
    if (failSyncExpired) {
      throw Object.assign(new Error('session expired'), { code: 'SESSION_EXPIRED' });
    }
    return originalSyncFolders(args);
  };
  const mounted = apply(ctx, {
    dbPath: ':memory:',
    mail: { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' },
    transport,
  });

  try {
    await invoke(mounted.handler, 'GET', '/bootstrap');
    assert.equal((await invoke(mounted.handler, 'POST', '/auth/start', {})).status, 202);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal((await invoke(mounted.handler, 'GET', '/bootstrap')).body.auth.state, 'connected');

    const expiredSync = await invoke(mounted.handler, 'POST', '/sync', {});
    assert.equal(expiredSync.status, 401);
    assert.equal(expiredSync.body.error.code, 'SESSION_EXPIRED');

    const afterExpire = await invoke(mounted.handler, 'GET', '/bootstrap');
    assert.equal(afterExpire.body.bound, false);
    assert.equal(afterExpire.body.auth.state, 'needs-login');
    assert.equal(afterExpire.body.auth.reason, 'session-expired');

    failSyncExpired = false;
    const restart = await invoke(mounted.handler, 'POST', '/auth/start', {});
    assert.equal(restart.status, 202);
    await new Promise((r) => setTimeout(r, 20));
    const recovered = await invoke(mounted.handler, 'GET', '/bootstrap');
    assert.equal(recovered.body.bound, true);
    assert.equal(recovered.body.auth.state, 'connected');

    // Generation guard: stale SESSION_EXPIRED must not expire a newer connected session.
    const seqBefore = mounted.authController.getConnectionSeq();
    mounted.authController.markConnected('2026-12-29T12:00:00.000Z');
    const seqAfter = mounted.authController.getConnectionSeq();
    assert.ok(seqAfter > seqBefore);
    mounted.authController.markSessionExpired({ expectedConnectionSeq: seqBefore });
    assert.equal((await invoke(mounted.handler, 'GET', '/bootstrap')).body.auth.state, 'connected');
    mounted.authController.markSessionExpired({ expectedConnectionSeq: seqAfter });
    assert.equal((await invoke(mounted.handler, 'GET', '/bootstrap')).body.auth.state, 'needs-login');
  } finally {
    mounted.teardown();
  }
});

test('AUTH_ACCOUNT_MISMATCH from protected API transitions Host auth state to unavailable/account-mismatch, clears memory session, and allows re-auth', async () => {
  const iamSession = {
    current: {
      status: 'ready',
      signedIn: true,
      accessExpiresAt: Date.now() + 600_000,
      principal: { issuer: 'https://iam.corp.example', subject: 'u_mismatch_sync' },
    },
  };
  const { ctx } = createMockCtx({ iamSession, email: addr('alice') });
  const transport = createFakeTransport();
  let failSyncMismatch = true;
  let clearedCount = 0;
  transport.startInteractiveAuth = async () => ({ ok: true, verifiedAt: '2026-12-28T06:00:00.000Z' });
  transport.abortAuth = async () => ({ ok: true });
  transport.clearMemorySession = () => { clearedCount += 1; };
  const originalSyncFolders = transport.syncFolders.bind(transport);
  transport.syncFolders = async (args) => {
    if (failSyncMismatch) {
      throw Object.assign(new Error('account mismatch'), { code: 'AUTH_ACCOUNT_MISMATCH' });
    }
    return originalSyncFolders(args);
  };
  const mounted = apply(ctx, {
    dbPath: ':memory:',
    mail: { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' },
    transport,
  });

  try {
    await invoke(mounted.handler, 'GET', '/bootstrap');
    assert.equal((await invoke(mounted.handler, 'POST', '/auth/start', {})).status, 202);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal((await invoke(mounted.handler, 'GET', '/bootstrap')).body.auth.state, 'connected');

    const mismatchSync = await invoke(mounted.handler, 'POST', '/sync', {});
    assert.equal(mismatchSync.status, 409);
    assert.equal(mismatchSync.body.error.code, 'MAIL_NOT_BOUND');
    assert.equal(mismatchSync.body.error.details.reason, 'account-mismatch');
    assert.equal(clearedCount, 1);

    const afterMismatch = await invoke(mounted.handler, 'GET', '/bootstrap');
    assert.equal(afterMismatch.body.bound, false);
    assert.equal(afterMismatch.body.auth.state, 'unavailable');
    assert.equal(afterMismatch.body.auth.reason, 'account-mismatch');

    failSyncMismatch = false;
    assert.equal((await invoke(mounted.handler, 'POST', '/auth/start', {})).status, 202);
    await new Promise((r) => setTimeout(r, 20));
    const recovered = await invoke(mounted.handler, 'GET', '/bootstrap');
    assert.equal(recovered.body.bound, true);
    assert.equal(recovered.body.auth.state, 'connected');
  } finally {
    mounted.teardown();
  }
});

test('lazy message hydration caches sanitized body, sync repairs metadata without clobbering body, and reply_all/suggest exclude multi-address selfEmails', async () => {
  const workNoAddr = addr('100001');
  const primaryAddr = addr('alice');
  const bobAddr = addr('bob');
  const carolAddr = addr('carol');
  const iamSession = {
    current: {
      status: 'ready',
      signedIn: true,
      accessExpiresAt: Date.now() + 600_000,
      principal: { issuer: 'https://iam.corp.example', subject: 'u_lazy_multi' },
    },
  };
  const { ctx } = createMockCtx({ iamSession, email: workNoAddr });
  const transport = createFakeTransport();
  transport.startInteractiveAuth = async () => ({ ok: true, verifiedAt: '2026-12-28T08:00:00.000Z' });
  transport.abortAuth = async () => ({ ok: true });
  transport.getOwnerEmails = () => [primaryAddr, workNoAddr];

  let readCount = 0;
  let syncPass = 1;
  transport.syncFolders = async () => ({
    folders: [{ id: '1', name: '收件箱', role: 'inbox', unreadCount: 1 }],
  });
  transport.syncMessages = async () => ({
    items: [{
      serverMid: 'sm_lazy_1',
      folderId: '1',
      fromName: syncPass === 1 ? '' : 'Bob Li',
      fromAddr: syncPass === 1 ? '' : bobAddr,
      to: syncPass === 1 ? [] : [`Alice <${primaryAddr}>`, `Work <${workNoAddr}>`],
      cc: syncPass === 1 ? [] : [`Carol <${carolAddr}>`],
      subject: 'Multi-addr thread',
      snippet: 'Hello lazy',
      sentAt: syncPass === 1 ? null : '2026-12-28T07:55:00.000Z',
      receivedAt: '2026-12-28T08:00:00.000Z',
      isRead: true,
      headersWhitelist: syncPass === 1 ? {} : { 'message-id': `<${addr('m1')}>` },
      bodyText: null,
      bodyHtml: null,
    }],
    nextCursor: null,
  });
  transport.readMessage = async ({ serverMid }) => {
    readCount += 1;
    assert.equal(serverMid, 'sm_lazy_1');
    return {
      fromName: 'Bob Li',
      fromAddr: bobAddr,
      to: [`Alice <${primaryAddr}>`, `Work <${workNoAddr}>`],
      cc: [`Carol <${carolAddr}>`],
      sentAt: '2026-12-28T07:55:00.000Z',
      headersWhitelist: { 'message-id': `<${addr('m1')}>` },
      bodyHtml: '<div><p>Lazy body</p><script>alert(1)</script></div>',
      bodyText: null,
    };
  };

  const mounted = apply(ctx, {
    dbPath: ':memory:',
    mail: { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' },
    transport,
  });

  try {
    await invoke(mounted.handler, 'GET', '/bootstrap');
    await invoke(mounted.handler, 'POST', '/auth/start', {});
    await new Promise((r) => setTimeout(r, 20));
    assert.equal((await invoke(mounted.handler, 'POST', '/sync', { folderId: '1' })).status, 200);

    const list = await invoke(mounted.handler, 'GET', '/messages?folder=1');
    const messageId = list.body.items[0].id;

    // First read lazy-hydrates and sanitizes body.
    const firstRead = await invoke(mounted.handler, 'GET', `/messages/${messageId}`);
    assert.equal(firstRead.status, 200);
    assert.equal(readCount, 1);
    assert.equal(firstRead.body.bodyView.kind, 'html');
    assert.ok(firstRead.body.bodyView.sanitizedHtml.includes('Lazy body'));
    assert.ok(!firstRead.body.bodyView.sanitizedHtml.includes('<script'));
    assert.ok(firstRead.body.bodyView.sanitizedHtml.includes('Content-Security-Policy'));
    assert.deepEqual(firstRead.body.to, [`Alice <${primaryAddr}>`, `Work <${workNoAddr}>`]);
    assert.deepEqual(firstRead.body.cc, [`Carol <${carolAddr}>`]);

    // Second read hits SQLite cache without calling readMessage again.
    const secondRead = await invoke(mounted.handler, 'GET', `/messages/${messageId}`);
    assert.equal(secondRead.status, 200);
    assert.equal(readCount, 1);

    // Second sync repairs metadata without clobbering hydrated body.
    syncPass = 2;
    assert.equal((await invoke(mounted.handler, 'POST', '/sync', { folderId: '1' })).status, 200);
    const afterResync = await invoke(mounted.handler, 'GET', `/messages/${messageId}`);
    assert.equal(readCount, 1);
    assert.equal(afterResync.body.from.name, 'Bob Li');
    assert.equal(afterResync.body.bodyView.kind, 'html');
    assert.ok(afterResync.body.bodyView.sanitizedHtml.includes('Lazy body'));

    // reply_all excludes BOTH own emails and parses "Name <addr>" rows.
    const draftRes = await invoke(mounted.handler, 'POST', '/drafts', {
      kind: 'reply_all',
      sourceMessageId: messageId,
    });
    assert.equal(draftRes.status, 201);
    const draftDetail = await invoke(mounted.handler, 'GET', `/drafts/${draftRes.body.draftId}`);
    assert.deepEqual(draftDetail.body.to, [bobAddr]);
    assert.deepEqual(draftDetail.body.cc, [carolAddr]);

    // contacts/suggest excludes both own addresses.
    const suggestRes = await invoke(mounted.handler, 'GET', '/contacts/suggest?query=alice');
    assert.equal(suggestRes.status, 200);
    assert.ok(!suggestRes.body.candidates.some((c) => c.email === primaryAddr || c.email === workNoAddr));
  } finally {
    mounted.teardown();
  }
});

test('D-02 & D-11 regression: truncated recipients repaired by readMessage survive resync, re-hydrate legacy rows, and folders sort cleanly', async () => {
  const iamSession = {
    current: {
      status: 'ready',
      signedIn: true,
      accessExpiresAt: Date.now() + 600_000,
      principal: { issuer: 'https://iam.corp.example', subject: 'u_d02_d11' },
    },
  };
  const { ctx } = createMockCtx({ iamSession, email: addr('owner') });
  const transport = createFakeTransport();
  transport.startInteractiveAuth = async () => ({ ok: true, verifiedAt: '2026-12-28T08:00:00.000Z' });
  transport.abortAuth = async () => ({ ok: true });

  const fullTo = [addr('user1'), addr('user2'), addr('user3')];
  const fullCc = [addr('cc1'), addr('cc2')];
  const truncatedTo = [addr('user1'), 'trunc@c'];
  let readCalls = 0;

  transport.syncFolders = async () => ({
    folders: [
      { id: '6', name: '病毒文件夹', role: 'spam', unreadCount: 0 },
      { id: '5', name: '垃圾邮件', role: 'spam', unreadCount: 0 },
      { id: '4', name: '已删除', role: 'other', unreadCount: 0 },
      { id: '99', name: '重要文件', role: 'other', unreadCount: 0 },
      { id: '3', name: '已发送', role: 'sent', unreadCount: 0 },
      { id: '2', name: '草稿箱', role: 'other', unreadCount: 0 },
      { id: '1', name: '收件箱', role: 'inbox', unreadCount: 4 },
    ],
  });
  transport.syncMessages = async ({ folderId }) => ({
    items: folderId === '1'
      ? [{
        serverMid: 'sm_trunc_1',
        folderId: '1',
        fromName: 'Sender',
        fromAddr: addr('sender'),
        to: truncatedTo,
        cc: [],
        subject: 'Truncated list summary',
        snippet: 'Hello',
        sentAt: '2026-12-28T07:55:00.000Z',
        receivedAt: '2026-12-28T08:00:00.000Z',
        isRead: true,
        headersWhitelist: {},
        bodyText: null,
        bodyHtml: null,
      }]
      : [],
    nextCursor: null,
  });
  transport.readMessage = async () => {
    readCalls += 1;
    return {
      fromName: 'Sender',
      fromAddr: addr('sender'),
      to: fullTo,
      cc: fullCc,
      sentAt: '2026-12-28T07:55:00.000Z',
      headersWhitelist: { 'message-id': `<${addr('m_trunc')}>` },
      bodyHtml: '<p>Full detail body</p>',
      bodyText: null,
    };
  };

  const mounted = apply(ctx, {
    dbPath: ':memory:',
    mail: { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' },
    transport,
  });

  try {
    await invoke(mounted.handler, 'GET', '/bootstrap');
    await invoke(mounted.handler, 'POST', '/auth/start', {});
    await new Promise((r) => setTimeout(r, 20));
    assert.equal((await invoke(mounted.handler, 'POST', '/sync', {})).status, 200);

    // D-11: folder order must follow user mental model.
    const foldersRes = await invoke(mounted.handler, 'GET', '/folders');
    assert.deepEqual(
      foldersRes.body.folders.map((f) => f.name),
      ['收件箱', '草稿箱', '已发送', '重要文件', '已删除', '垃圾邮件', '病毒文件夹'],
    );

    const list = await invoke(mounted.handler, 'GET', '/messages?folder=1');
    const messageId = list.body.items[0].id;

    // First read replaces truncated list summary with complete detail To/Cc.
    const firstRead = await invoke(mounted.handler, 'GET', `/messages/${messageId}`);
    assert.equal(readCalls, 1);
    assert.deepEqual(firstRead.body.to, fullTo);
    assert.deepEqual(firstRead.body.cc, fullCc);

    // Subsequent sync MUST NOT overwrite hydrated full To/Cc with truncated list summary.
    assert.equal((await invoke(mounted.handler, 'POST', '/sync', { folderId: '1' })).status, 200);
    const afterResync = await invoke(mounted.handler, 'GET', `/messages/${messageId}`);
    assert.equal(readCalls, 1);
    assert.deepEqual(afterResync.body.to, fullTo);
    assert.deepEqual(afterResync.body.cc, fullCc);

    // Simulate legacy already-hydrated row stuck with truncated addresses; reading repairs it.
    mounted.db.prepare(
      'UPDATE mail_message SET to_json = ?, cc_json = ?, raw_headers_whitelist_json = ? WHERE message_id = ?',
    ).run(JSON.stringify(truncatedTo), '[]', '{}', messageId);
    const repaired = await invoke(mounted.handler, 'GET', `/messages/${messageId}`);
    assert.equal(readCalls, 2);
    assert.deepEqual(repaired.body.to, fullTo);
    assert.deepEqual(repaired.body.cc, fullCc);
    assert.ok(repaired.body.bodyView.sanitizedHtml.includes('Full detail body'));

    // D-03 & D-10 upgrade continuity: legacy cached body_html_sanitized upgrades to v3 rich mode when transport is available.
    const legacyCachedHtml = '<!doctype html><html lang="zh-CN"><head><style>:root{--fmail-paper-bg:#111827;}</style></head><body><img alt="报表" data-fmail-blocked-img="1"><a data-fmail-blocked-link="1">链接</a></body></html>';
    mounted.db.prepare(
      'UPDATE mail_message SET body_html_sanitized = ? WHERE message_id = ?',
    ).run(legacyCachedHtml, messageId);
    const upgradedRes = await invoke(mounted.handler, 'GET', `/messages/${messageId}`);
    assert.equal(readCalls, 3);
    const upgradedHtml = upgradedRes.body.bodyView.sanitizedHtml;
    assert.ok(upgradedHtml.includes('--fmail-paper-v3:1'));
    assert.ok(upgradedHtml.includes('Full detail body'));
    const persistedRow = mounted.db.prepare(
      'SELECT body_html_sanitized FROM mail_message WHERE message_id = ?',
    ).get(messageId);
    assert.equal(persistedRow.body_html_sanitized, upgradedHtml);
  } finally {
    mounted.teardown();
  }
});

test('P1-B regression: Sent toSummary, attachment metadata hydration, wildcard-safe search/filters, remote cursor sync, read-state writeback, and unreadCount', async () => {
  const iamSession = {
    current: {
      status: 'ready',
      signedIn: true,
      accessExpiresAt: Date.now() + 600_000,
      principal: { issuer: 'https://iam.corp.example', subject: 'u_p1b' },
    },
  };
  const { ctx } = createMockCtx({ iamSession, email: addr('owner') });
  const transport = createFakeTransport();
  transport.startInteractiveAuth = async () => ({ ok: true, verifiedAt: '2026-12-28T08:00:00.000Z' });
  transport.abortAuth = async () => ({ ok: true });

  const mounted = apply(ctx, {
    dbPath: ':memory:',
    mail: { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' },
    transport,
  });

  try {
    await invoke(mounted.handler, 'GET', '/bootstrap');
    await invoke(mounted.handler, 'POST', '/auth/start', {});
    await new Promise((r) => setTimeout(r, 20));
    const connectedBoot = await invoke(mounted.handler, 'GET', '/bootstrap');
    const fullAccountId = connectedBoot.body.account.accountId;

    const inboxBatch = Array.from({ length: 52 }, (_, i) => ({
      serverMid: `in_${i}`,
      folderId: '1',
      fromName: i === 0 ? 'Percent_User' : `Sender ${i}`,
      fromAddr: addr(`s${i}`),
      to: [addr('owner')],
      cc: [],
      subject: i === 0 ? '100%_match Report' : `Daily Note ${i}`,
      snippet: `Snippet ${i}`,
      receivedAt: new Date(Date.UTC(2026, 11, 28, 8, 0, 59 - i)).toISOString(),
      isRead: i >= 2,
      hasAttachment: i === 0,
      attachments: i === 0
        ? [{ id: 'att_1', fileName: 'Q4.pdf', mimeType: 'application/pdf', byteSize: 4096, isInline: false, kind: 'attachment' }]
        : [],
      bodyHtml: `<p>Body ${i}</p>`,
      bodyText: null,
    }));
    const sentBatch = [{
      serverMid: 'out_1',
      folderId: '3',
      fromName: 'Owner',
      fromAddr: addr('owner'),
      to: [`Alice <${addr('alice')}>`, `Bob <${addr('bob')}>`],
      cc: [],
      subject: 'Sent update',
      snippet: 'Hello team',
      receivedAt: '2026-12-28T09:00:00.000Z',
      isRead: true,
      hasAttachment: false,
      bodyHtml: '<p>Sent body</p>',
      bodyText: null,
    }];
    transport.seedFolders(fullAccountId, [
      { id: '1', name: '收件箱', role: 'inbox', unreadCount: 2 },
      { id: '3', name: '已发送', role: 'sent', unreadCount: 0 },
    ]);
    transport.seedMessages(fullAccountId, [...inboxBatch, ...sentBatch]);

    // Initial sync pulls first 50 of inbox + exposes syncCursor='50'.
    const sync1 = await invoke(mounted.handler, 'POST', '/sync', {});
    assert.equal(sync1.status, 200);
    const bootstrap = await invoke(mounted.handler, 'GET', '/bootstrap');
    assert.equal(bootstrap.body.capabilities.supportsReadState, true);
    assert.equal(bootstrap.body.unreadCount, 2);

    const folders1 = await invoke(mounted.handler, 'GET', '/folders');
    const inboxFolder = folders1.body.folders.find((f) => f.id === '1');
    assert.equal(inboxFolder.syncCursor, '50');

    // Remote cursor without folderId must return 400.
    assert.equal((await invoke(mounted.handler, 'POST', '/sync', { cursor: '50' })).status, 400);

    // Paging older messages pulls remaining 2 inbox messages and clears syncCursor.
    const sync2 = await invoke(mounted.handler, 'POST', '/sync', { folderId: '1', cursor: '50' });
    assert.equal(sync2.status, 200);
    assert.equal(sync2.body.messageCount, 2);
    assert.equal(sync2.body.nextCursor, null);
    const folders2 = await invoke(mounted.handler, 'GET', '/folders');
    assert.equal(folders2.body.folders.find((f) => f.id === '1').syncCursor, undefined);

    // Sent folder exposes toSummary.
    const sentList = await invoke(mounted.handler, 'GET', '/messages?folder=3');
    assert.equal(sentList.body.items[0].toSummary, 'Alice 等 2 人');

    // Wildcard-safe search (`100%_match`) only matches literal string.
    const searchRes = await invoke(mounted.handler, 'GET', '/messages?folder=1&q=100%25_match');
    assert.equal(searchRes.body.items.length, 1);
    assert.equal(searchRes.body.items[0].hasAttachment, true);
    assert.equal((await invoke(mounted.handler, 'GET', `/messages?folder=1&q=${'a'.repeat(65)}`)).status, 400);

    // Unread & attachment filters.
    const unreadRes = await invoke(mounted.handler, 'GET', '/messages?folder=1&unreadOnly=1');
    assert.equal(unreadRes.body.items.length, 2);
    const attRes = await invoke(mounted.handler, 'GET', '/messages?folder=1&hasAttachment=1');
    assert.equal(attRes.body.items.length, 1);

    // Legacy row with has_attachment=1 & attachments_json='[]' re-hydrates attachments on GET /messages/:id.
    const targetId = attRes.body.items[0].id;
    mounted.db.prepare("UPDATE mail_message SET attachments_json = '[]' WHERE message_id = ?").run(targetId);
    const detail = await invoke(mounted.handler, 'GET', `/messages/${targetId}`);
    assert.equal(detail.body.hasAttachment, true);
    assert.equal(detail.body.attachments.length, 1);
    assert.equal(detail.body.attachments[0].fileName, 'Q4.pdf');

    // Read-state writeback updates message, folder unread_count, inboxUnreadCount, and audit log.
    const markRead = await invoke(mounted.handler, 'POST', `/messages/${targetId}/read-state`, { isRead: true });
    assert.equal(markRead.status, 200);
    assert.equal(markRead.body.isRead, true);
    assert.equal(markRead.body.folderUnreadCount, 1);
    assert.equal(markRead.body.inboxUnreadCount, 1);
    assert.equal(transport.getReadStateCalls().length, 1);
    assert.equal(
      mounted.db.prepare("SELECT COUNT(*) AS c FROM mail_audit_event WHERE action = 'message.read_state'").get().c,
      1,
    );

    // Fail closed when transport does not support read-state.
    transport.setCapabilities({ supportsReadState: false });
    const denied = await invoke(mounted.handler, 'POST', `/messages/${targetId}/read-state`, { isRead: false });
    assert.equal(denied.status, 503);
    assert.equal(denied.body.error.code, 'TRANSPORT_UNAVAILABLE');
  } finally {
    mounted.teardown();
  }
});

test('bootstrap activeDraftCount, draft/job summaries exclude Bcc & body, and send routes auto-dispatch/cancel', async () => {
  const iamSession = {
    current: {
      status: 'ready',
      signedIn: true,
      accessExpiresAt: Date.now() + 600_000,
      principal: { issuer: 'https://iam.corp.example', subject: 'emp-sched' },
    },
  };
  const { ctx } = createMockCtx({ iamSession, email: addr('alice') });
  const transport = createFakeTransport();
  transport.startInteractiveAuth = async () => ({ ok: true, verifiedAt: '2026-12-28T08:00:00.000Z' });
  transport.abortAuth = async () => ({ ok: true });
  const mounted = apply(ctx, {
    dbPath: ':memory:',
    mail: { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' },
    transport,
  });
  try {
    await invoke(mounted.handler, 'GET', '/bootstrap');
    await invoke(mounted.handler, 'POST', '/auth/start', {});
    await new Promise((r) => setTimeout(r, 20));
    await invoke(mounted.handler, 'PATCH', '/settings', { undoDelayMs: 60 });

    const created = await invoke(mounted.handler, 'POST', '/drafts', {
      kind: 'new',
      to: [addr('bob'), addr('carol')],
      bcc: [addr('hidden-bcc')],
      subject: 'Quarter Plan',
      text: '---------- 原始邮件 ----------\nLine one summary for draft list',
    });
    assert.equal(created.status, 201);

    const boot = await invoke(mounted.handler, 'GET', '/bootstrap');
    assert.equal(boot.body.activeDraftCount, 1);

    const list = await invoke(mounted.handler, 'GET', '/drafts?state=active');
    assert.equal(list.body.items[0].toSummary, `${addr('bob')} 等 2 人`);
    assert.equal(list.body.items[0].snippet, 'Line one summary for draft list');
    assert.ok(!JSON.stringify(list.body).includes(addr('hidden-bcc')), 'draft summary must never expose bcc');

    const sent = await invoke(mounted.handler, 'POST', `/drafts/${created.body.draftId}/send`, {
      expectedRevision: created.body.revision,
      expectedDigest: created.body.draftDigest,
      idempotencyKey: 'k_http_sched_1',
    });
    assert.equal(sent.status, 202);
    assert.equal(sent.body.state, 'pending_undo');

    const bootLocked = await invoke(mounted.handler, 'GET', '/bootstrap');
    assert.equal(bootLocked.body.activeDraftCount, 0);

    const jobsNow = await invoke(mounted.handler, 'GET', '/send-jobs?limit=5');
    assert.equal(jobsNow.body.items[0].subject, 'Quarter Plan');
    assert.equal(jobsNow.body.items[0].recipientCount, 3);
    assert.ok(!JSON.stringify(jobsNow.body).includes(addr('hidden-bcc')), 'send-job summary must never expose addresses');
    assert.ok(!JSON.stringify(jobsNow.body).includes('Line one summary'), 'send-job summary must never expose body');

    await new Promise((r) => setTimeout(r, 150));
    const settled = await invoke(mounted.handler, 'GET', `/send-jobs/${sent.body.sendJobId}`);
    assert.equal(settled.body.state, 'sent');
    assert.equal(transport.getDeliveryCalls().length, 1);

    const listAfterSent = await invoke(mounted.handler, 'GET', '/drafts?state=active');
    assert.equal(listAfterSent.body.items.length, 0, 'delivered draft must be excluded from active unsent drafts list');
  } finally {
    mounted.teardown();
  }
});

test('ABS-05: POST /quick-summary enforces IAM, strict q validation, LIKE escaping, metadata-only items, and live legacyConflict', async () => {
  const iamSession = {
    current: {
      status: 'ready',
      signedIn: true,
      accessExpiresAt: Date.now() + 600_000,
      principal: { issuer: 'https://iam.corp.example', subject: 'emp-qs-1' },
    },
  };
  const conflictState = { detected: false, pluginId: null };
  const { ctx } = createMockCtx({ iamSession, email: addr('alice') });
  const transport = createFakeTransport();
  transport.startInteractiveAuth = async () => ({ ok: true, verifiedAt: '2026-12-28T08:00:00.000Z' });
  transport.abortAuth = async () => ({ ok: true });
  const mounted = apply(ctx, {
    dbPath: ':memory:',
    mail: { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' },
    transport,
    detectLegacyConflict: () => conflictState,
  });
  try {
    const boot0 = await invoke(mounted.handler, 'GET', '/bootstrap');
    assert.deepEqual(boot0.body.legacyConflict, { detected: false, pluginId: null });
    conflictState.detected = true;
    conflictState.pluginId = 'dsh-mail';
    const bootConflict = await invoke(mounted.handler, 'GET', '/bootstrap');
    assert.deepEqual(bootConflict.body.legacyConflict, { detected: true, pluginId: 'dsh-mail' });
    conflictState.detected = false;
    conflictState.pluginId = null;

    await invoke(mounted.handler, 'POST', '/auth/start', {});
    await new Promise((r) => setTimeout(r, 20));
    const boot1 = await invoke(mounted.handler, 'GET', '/bootstrap');
    const accId = boot1.body.account.accountId;

    transport.seedFolders(accId, [
      { id: 'inbox', name: '收件箱', role: 'inbox', unreadCount: 2 },
      { id: 'spam', name: '垃圾邮件', role: 'spam', unreadCount: 1 },
    ]);
    transport.seedMessages(accId, [
      {
        serverMid: 'qs-1',
        folderId: 'inbox',
        fromName: 'Bob',
        fromAddr: addr('bob'),
        to: [addr('alice')],
        subject: '100% 进度汇报',
        snippet: 'SECRET_SNIPPET_MUST_NOT_LEAK',
        bodyText: 'SECRET_BODY_TEXT',
        bodyHtml: '<p>SECRET_BODY_HTML</p>',
        isRead: false,
        receivedAt: '2026-12-28T08:00:00.000Z',
      },
      {
        serverMid: 'qs-2',
        folderId: 'inbox',
        fromName: 'Carol',
        fromAddr: addr('carol'),
        to: [addr('alice')],
        subject: '1000 项目总结',
        snippet: 'ANOTHER_SECRET',
        isRead: true,
        receivedAt: '2026-12-28T07:00:00.000Z',
      },
      {
        serverMid: 'qs-spam',
        folderId: 'spam',
        fromName: 'Spammer',
        fromAddr: addr('spam'),
        to: [addr('alice')],
        subject: '100% spam',
        snippet: 'SPAM_SNIPPET',
        isRead: false,
        spamState: 'spam',
        receivedAt: '2026-12-28T09:00:00.000Z',
      },
    ]);
    await invoke(mounted.handler, 'POST', '/sync', {});

    // Input validation.
    assert.equal((await invoke(mounted.handler, 'POST', '/quick-summary', { q: 'a'.repeat(65) })).status, 400);
    assert.equal((await invoke(mounted.handler, 'POST', '/quick-summary', { q: 123 })).status, 400);
    assert.equal((await invoke(mounted.handler, 'POST', '/quick-summary', { extra: true })).status, 400);

    // SQL LIKE wildcard escaping: '100%' matches only '100% 进度汇报', not '1000 项目总结'.
    const filtered = await invoke(mounted.handler, 'POST', '/quick-summary', { q: '100%' });
    assert.equal(filtered.status, 200);
    assert.equal(filtered.body.items.length, 1);
    assert.equal(filtered.body.items[0].subject, '100% 进度汇报');
    const serialized = JSON.stringify(filtered.body);
    assert.ok(!serialized.includes('SECRET_SNIPPET_MUST_NOT_LEAK'));
    assert.ok(!serialized.includes('SECRET_BODY_TEXT'));
    assert.ok(!serialized.includes('SECRET_BODY_HTML'));
    assert.ok(!serialized.includes('100% spam'));
    assert.equal(filtered.body.counts.unreadClean, 2);
    assert.equal(filtered.body.counts.inboxUnread, 2);
    assert.equal(filtered.body.counts.cachedInboxUnread, 1);
    assert.equal('snippet' in filtered.body.items[0], false);
    assert.equal('body_text' in filtered.body.items[0], false);
    assert.equal('body_html' in filtered.body.items[0], false);

    // Global relayBanner priority: pending_undo beats confirmation and stays global under q filter.
    await invoke(mounted.handler, 'PATCH', '/settings', { undoDelayMs: 5_000 });
    const draft = await invoke(mounted.handler, 'POST', '/drafts', {
      kind: 'new',
      to: [addr('bob')],
      subject: 'Urgent',
      text: 'Hold on',
    });
    const sendRes = await invoke(mounted.handler, 'POST', `/drafts/${draft.body.draftId}/send`, {
      expectedRevision: draft.body.revision,
      expectedDigest: draft.body.draftDigest,
      idempotencyKey: 'k_qs_undo_1',
    });
    assert.equal(sendRes.status, 202);
    const withRelay = await invoke(mounted.handler, 'POST', '/quick-summary', { q: 'no-match-xyz' });
    assert.equal(withRelay.status, 200);
    assert.equal(withRelay.body.items.length, 0);
    assert.equal(withRelay.body.counts.activeJobs, 1);
    assert.equal(withRelay.body.relayBanner?.state, 'pending_undo');
    await invoke(mounted.handler, 'POST', `/send-jobs/${sendRes.body.sendJobId}/cancel`, {});

    // IAM denied fails closed.
    iamSession.current = { status: 'signed-out', signedIn: false };
    assert.equal((await invoke(mounted.handler, 'POST', '/quick-summary', {})).status, 401);
  } finally {
    mounted.teardown();
  }
});

test('Slice 2/3 routes: priority rules, triage/undo, batch, thread, handoff-draft, search, today, todos, knowledge, briefing-preview', async () => {
  const iamSession = {
    current: {
      status: 'ready',
      signedIn: true,
      accessExpiresAt: Date.now() + 600_000,
      principal: { issuer: 'https://iam.corp.example', subject: 'emp-s3-1' },
    },
  };
  const { ctx } = createMockCtx({ iamSession, email: addr('alice') });
  const transport = createFakeTransport();
  transport.startInteractiveAuth = async () => ({ ok: true, verifiedAt: '2026-12-28T08:00:00.000Z' });
  transport.abortAuth = async () => ({ ok: true });
  const mounted = apply(ctx, {
    dbPath: ':memory:',
    mail: { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' },
    transport,
  });
  try {
    await invoke(mounted.handler, 'GET', '/bootstrap');
    await invoke(mounted.handler, 'POST', '/auth/start', {});
    await new Promise((r) => setTimeout(r, 20));
    const boot = await invoke(mounted.handler, 'GET', '/bootstrap');
    const accId = boot.body.account.accountId;

    transport.seedFolders(accId, [{ id: 'inbox', name: '收件箱', role: 'inbox', unreadCount: 2 }]);
    transport.seedMessages(accId, [
      {
        serverMid: 's3-1',
        folderId: 'inbox',
        threadId: 'thr-1',
        fromName: 'Lead',
        fromAddr: addr('lead'),
        to: [addr('alice')],
        subject: '请审批 Q4 预算计划',
        snippet: '请在 2026-12-31 前审批完成',
        bodyText: '请在 2026-12-31 前审批完成，存在逾期风险。',
        isRead: false,
        receivedAt: new Date().toISOString(),
      },
      {
        serverMid: 's3-2',
        folderId: 'inbox',
        threadId: 'thr-1',
        fromName: 'Bob',
        fromAddr: addr('bob'),
        to: [addr('alice')],
        subject: 'Re: 请审批 Q4 预算计划',
        snippet: '补充明细已确认',
        bodyText: '补充明细已确认',
        isRead: true,
        receivedAt: new Date().toISOString(),
      },
    ]);
    await invoke(mounted.handler, 'POST', '/sync', {});

    const list = await invoke(mounted.handler, 'GET', '/messages?folder=inbox&priority=P0');
    assert.equal(list.status, 200);
    assert.ok(list.body.items.length >= 1);
    const msgId = list.body.items[0].id;

    // Thread, triage/undo, batch.
    const thread = await invoke(mounted.handler, 'GET', `/messages/${msgId}/thread`);
    assert.equal(thread.status, 200);
    assert.equal(thread.body.items.length, 2);

    const triaged = await invoke(mounted.handler, 'PATCH', `/messages/${msgId}/triage`, { state: 'done' });
    assert.equal(triaged.status, 200);
    assert.equal(triaged.body.triageState, 'done');
    const undone = await invoke(mounted.handler, 'POST', `/messages/${msgId}/triage/undo`, {});
    assert.equal(undone.status, 200);
    assert.equal(undone.body.triageState, 'open');

    const batch = await invoke(mounted.handler, 'POST', '/messages/batch', { messageIds: [msgId], action: 'mark_read' });
    assert.equal(batch.status, 200);
    assert.deepEqual(batch.body.succeeded, [msgId]);

    // ContextEgressGate handoff draft.
    const handoff = await invoke(mounted.handler, 'POST', `/messages/${msgId}/handoff-draft`, {});
    assert.equal(handoff.status, 200);
    assert.ok(handoff.body.prompt.includes('Q4 预算计划'));

    // Priority rules CRUD & dry-run recalc.
    const rule = await invoke(mounted.handler, 'POST', '/priority-rules', {
      mode: 'watch',
      targetPriority: 'P1',
      label: '关注预算',
      match: { subjectKeywords: ['预算'] },
    });
    assert.equal(rule.status, 201);
    const dryRecalc = await invoke(mounted.handler, 'POST', '/priority-rules/recalculate', { dryRun: true });
    assert.equal(dryRecalc.status, 200);
    assert.equal(dryRecalc.body.dryRun, true);
    assert.equal((await invoke(mounted.handler, 'GET', '/priority-rules')).status, 200);

    // Todos CRUD.
    const todo = await invoke(mounted.handler, 'POST', '/todos', { title: '跟进预算审批', messageId: msgId, priority: 'high', dueDate: '2026-12-31' });
    assert.equal(todo.status, 201);
    assert.equal((await invoke(mounted.handler, 'PATCH', `/todos/${todo.body.id}`, { expectedVersion: 1, status: 'done' })).status, 200);

    // Knowledge from message -> confirm.
    const kc = await invoke(mounted.handler, 'POST', '/knowledge/from-message', { messageId: msgId });
    assert.equal(kc.status, 201);
    assert.equal((await invoke(mounted.handler, 'POST', `/knowledge/${kc.body.id}/confirm`, { expectedVersion: 1 })).body.status, 'confirmed');

    // Unified search, today, briefing preview.
    const searchRes = await invoke(mounted.handler, 'GET', '/search?q=预算&scope=all');
    assert.equal(searchRes.status, 200);
    assert.ok(searchRes.body.mail.length >= 1);
    assert.ok(searchRes.body.todos.length >= 1);
    assert.ok(searchRes.body.knowledge.length >= 1);

    const today = await invoke(mounted.handler, 'GET', '/today');
    assert.equal(today.status, 200);
    assert.equal(typeof today.body.counts.unreadClean, 'number');

    const briefing = await invoke(mounted.handler, 'GET', '/briefing-preview?sinceHours=24');
    assert.equal(briefing.status, 200);
    assert.equal(briefing.body.emptyWindow, false);
    assert.ok(briefing.body.actions.length >= 1);
  } finally {
    mounted.teardown();
  }
});

test('acceptance integration: folder totalCount/cachedCount, multi-priority filter, and automatic enterprise emailDomain trust', async () => {
  const iamSession = {
    current: {
      status: 'ready',
      signedIn: true,
      accessExpiresAt: Date.now() + 600_000,
      principal: { issuer: 'https://iam.corp.example', subject: 'u_accept_8' },
    },
  };
  const { ctx } = createMockCtx({ iamSession, email: addr('owner') });
  const transport = createFakeTransport();
  transport.startInteractiveAuth = async () => ({ ok: true, verifiedAt: '2026-12-29T00:00:00.000Z' });
  transport.abortAuth = async () => ({ ok: true });
  const mounted = apply(ctx, {
    dbPath: ':memory:',
    mail: { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' },
    transport,
  });
  try {
    await invoke(mounted.handler, 'GET', '/bootstrap');
    await invoke(mounted.handler, 'POST', '/auth/start', {});
    await new Promise((r) => setTimeout(r, 20));
    const boot = await invoke(mounted.handler, 'GET', '/bootstrap');
    const accountId = boot.body.account.accountId;
    transport.seedFolders(accountId, [{ id: '1', name: '收件箱', role: 'inbox', unreadCount: 2, totalCount: 150 }]);
    transport.seedMessages(accountId, [
      { serverMid: 'a1', folderId: '1', fromName: '同事', fromAddr: addr('colleague'), to: [addr('owner')], subject: '紧急审批', snippet: '请马上审批', receivedAt: '2026-12-29T03:00:00.000Z', isRead: false },
      { serverMid: 'a2', folderId: '1', fromName: '外部', fromAddr: addr('vendor', 'external.example'), to: [addr('owner')], subject: '普通通知', snippet: '参考', receivedAt: '2026-12-29T02:00:00.000Z', isRead: true },
    ]);
    const origSyncMessages = transport.syncMessages.bind(transport);
    transport.syncMessages = async (args) => ({ ...(await origSyncMessages(args)), total: 150 });
    assert.equal((await invoke(mounted.handler, 'POST', '/sync', {})).status, 200);

    const folders = await invoke(mounted.handler, 'GET', '/folders');
    assert.equal(folders.status, 200);
    assert.equal(folders.body.folders[0].totalCount, 150);
    assert.equal(folders.body.folders[0].cachedCount, 2);

    const allMsgs = await invoke(mounted.handler, 'GET', '/messages?folder=1');
    assert.equal(allMsgs.body.totalCount, 2);
    const p0Id = allMsgs.body.items.find((m) => m.subject === '紧急审批').id;
    const extId = allMsgs.body.items.find((m) => m.subject === '普通通知').id;
    mounted.db.prepare("UPDATE mail_triage SET priority = 'P0' WHERE account_id = ? AND message_id = ?").run(accountId, p0Id);
    mounted.db.prepare("UPDATE mail_triage SET priority = 'P2' WHERE account_id = ? AND message_id = ?").run(accountId, extId);

    const importantOnly = await invoke(mounted.handler, 'GET', '/messages?folder=1&priority=P0,P1');
    assert.equal(importantOnly.status, 200);
    assert.equal(importantOnly.body.totalCount, 1);
    assert.equal(importantOnly.body.items[0].id, p0Id);

    assert.equal((await invoke(mounted.handler, 'GET', '/messages?folder=1&priority=P9')).status, 400);

    // Internal domain is automatically derived from enterprise mailConfig.emailDomain (no manual settings needed).
    const entInternal = await invoke(mounted.handler, 'GET', `/messages/${p0Id}/entities`);
    assert.equal(entInternal.status, 200);
    assert.equal(entInternal.body.senderDomain.scope, 'internal');
    assert.equal(entInternal.body.senderDomain.label, '企业内部');

    const entExternal = await invoke(mounted.handler, 'GET', `/messages/${extId}/entities`);
    assert.equal(entExternal.status, 200);
    assert.equal(entExternal.body.senderDomain.scope, 'external');
    assert.equal(entExternal.body.senderDomain.label, '外部邮件');

    // Folder hierarchy depth & sort_order persist through sync and GET /folders.
    transport.seedFolders(accountId, [
      { id: '1', name: '收件箱', role: 'inbox', depth: 0, unreadCount: 2, totalCount: 150 },
      { id: '10', name: '重要项目', role: 'other', depth: 0, unreadCount: 0, totalCount: 0 },
      { id: '11', name: 'AA 子目录', role: 'other', depth: 1, unreadCount: 0, totalCount: 0 },
      { id: '12', name: 'ZZ 父目录', role: 'other', depth: 0, unreadCount: 0, totalCount: 0 },
    ]);
    assert.equal((await invoke(mounted.handler, 'POST', '/sync', {})).status, 200);
    const treeFolders = (await invoke(mounted.handler, 'GET', '/folders')).body.folders;
    const otherFolders = treeFolders.filter((f) => f.role === 'other');
    assert.deepEqual(
      otherFolders.map((f) => [f.id, f.depth]),
      [['10', 0], ['11', 1], ['12', 0]],
    );

    // Offline read of pre-v3 cached clean mail must NOT lock body or persist v3 marker.
    const legacyCleanHtml = '<!doctype html><html lang="zh-CN"><head><style>:root{--fmail-paper-bg:#111827;}</style></head><body><p>Legacy Body</p><span data-fmail-blocked-img="1">[外部图片已拦截]</span></body></html>';
    mounted.db.prepare('UPDATE mail_message SET body_html_sanitized = ? WHERE account_id = ? AND message_id = ?').run(legacyCleanHtml, accountId, p0Id);
    const origReadMessage = transport.readMessage.bind(transport);
    transport.readMessage = async () => null;
    const offlineRead = await invoke(mounted.handler, 'GET', `/messages/${p0Id}`);
    assert.equal(offlineRead.status, 200);
    assert.ok(offlineRead.body.bodyView.sanitizedHtml.includes('--fmail-paper-v2-compat:1'));
    assert.ok(!/<body[^>]*data-fmail-spam-locked="1"/iu.test(offlineRead.body.bodyView.sanitizedHtml));
    assert.equal(
      mounted.db.prepare('SELECT body_html_sanitized FROM mail_message WHERE account_id = ? AND message_id = ?').get(accountId, p0Id).body_html_sanitized,
      legacyCleanHtml,
      'offline compat render must not overwrite cached DB row with v3 marker',
    );
    transport.readMessage = async () => ({
      serverMid: 'a1',
      bodyHtml: '<p>Online Rich <a href="https://docs.corp.example/a">Link</a></p>',
      bodyText: 'Online Rich Link',
    });
    const onlineRead = await invoke(mounted.handler, 'GET', `/messages/${p0Id}`);
    assert.equal(onlineRead.status, 200);
    assert.ok(onlineRead.body.bodyView.sanitizedHtml.includes('--fmail-paper-v3:1'));
    assert.ok(onlineRead.body.bodyView.sanitizedHtml.includes('href="https://docs.corp.example/a"'));
    transport.readMessage = origReadMessage;

    // Unknown mail synced/read must stay strict (no href) and selectable (no data-fmail-spam-locked="1").
    transport.seedFolders(accountId, [
      { id: '1', name: '收件箱', role: 'inbox', unreadCount: 2, totalCount: 150 },
      { id: '9', name: '待定箱', role: 'unknown', unreadCount: 1, totalCount: 1 },
    ]);
    transport.seedMessages(accountId, [
      {
        serverMid: 'unk1',
        folderId: '9',
        fromName: '未知',
        fromAddr: addr('other', 'external.example'),
        to: [addr('owner')],
        subject: 'Unknown Mail',
        snippet: 'unk',
        bodyHtml: '<p><a href="https://evil.example">Bad</a><img src="https://evil.example/x.png"></p>',
        receivedAt: '2026-12-29T04:00:00.000Z',
        isRead: false,
      },
    ]);
    assert.equal((await invoke(mounted.handler, 'POST', '/sync', {})).status, 200);
    const unkRow = mounted.db.prepare("SELECT message_id, spam_state FROM mail_message WHERE account_id = ? AND server_mid = 'unk1'").get(accountId);
    assert.equal(unkRow.spam_state, 'unknown');
    const unkRead = await invoke(mounted.handler, 'GET', `/messages/${unkRow.message_id}`);
    assert.equal(unkRead.status, 200);
    assert.ok(!unkRead.body.bodyView.sanitizedHtml.includes('href='));
    assert.ok(!/<body[^>]*data-fmail-spam-locked="1"/iu.test(unkRead.body.bodyView.sanitizedHtml));

    // Host invariant: message downgraded clean -> spam or clean -> unknown without bodyHtml is forcibly re-sanitized on GET /messages/:id.
    const richCached = mounted.db.prepare('SELECT body_html_sanitized FROM mail_message WHERE account_id = ? AND message_id = ?').get(accountId, p0Id).body_html_sanitized;
    assert.ok(richCached.includes('href='));
    mounted.db.prepare("UPDATE mail_message SET spam_state = 'spam' WHERE account_id = ? AND message_id = ?").run(accountId, p0Id);
    const downgradedSpamRead = await invoke(mounted.handler, 'GET', `/messages/${p0Id}`);
    assert.equal(downgradedSpamRead.status, 200);
    assert.ok(!downgradedSpamRead.body.bodyView.sanitizedHtml.includes('href='));
    assert.ok(/<body[^>]*data-fmail-spam-locked="1"/iu.test(downgradedSpamRead.body.bodyView.sanitizedHtml));
    const persistedSpam = mounted.db.prepare('SELECT body_html_sanitized FROM mail_message WHERE account_id = ? AND message_id = ?').get(accountId, p0Id).body_html_sanitized;
    assert.ok(!persistedSpam.includes('href='));
    assert.ok(/<body[^>]*data-fmail-spam-locked="1"/iu.test(persistedSpam));

    // Clean -> unknown re-sanitizes rich HTML AND clears any stale spam lock.
    mounted.db.prepare("UPDATE mail_message SET spam_state = 'unknown', body_html_sanitized = ? WHERE account_id = ? AND message_id = ?").run(richCached, accountId, p0Id);
    const downgradedUnkRead = await invoke(mounted.handler, 'GET', `/messages/${p0Id}`);
    assert.equal(downgradedUnkRead.status, 200);
    assert.ok(!downgradedUnkRead.body.bodyView.sanitizedHtml.includes('href='));
    assert.ok(!/<body[^>]*data-fmail-spam-locked="1"/iu.test(downgradedUnkRead.body.bodyView.sanitizedHtml));
    const persistedUnk = mounted.db.prepare('SELECT body_html_sanitized FROM mail_message WHERE account_id = ? AND message_id = ?').get(accountId, p0Id).body_html_sanitized;
    assert.ok(!persistedUnk.includes('href='));
    assert.ok(!/<body[^>]*data-fmail-spam-locked="1"/iu.test(persistedUnk));
  } finally {
    mounted.teardown();
  }
});

test('issue #1410 routes: resolve sent_unknown, unified inbox unread, quick-summary inbound filter, excludeArchived, commitment & knowledge lifecycle', async () => {
  const iamSession = {
    current: {
      status: 'ready',
      signedIn: true,
      accessExpiresAt: Date.now() + 600_000,
      principal: { issuer: 'https://iam.corp.example', subject: 'u_1410' },
    },
  };
  const { ctx } = createMockCtx({ iamSession, email: addr('owner') });
  const transport = createFakeTransport();
  transport.startInteractiveAuth = async () => ({ ok: true, verifiedAt: '2026-12-29T00:00:00.000Z' });
  transport.abortAuth = async () => ({ ok: true });
  const mounted = apply(ctx, {
    dbPath: ':memory:',
    mail: { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' },
    transport,
  });
  try {
    await invoke(mounted.handler, 'GET', '/bootstrap');
    await invoke(mounted.handler, 'POST', '/auth/start', {});
    await new Promise((r) => setTimeout(r, 20));
    const boot0 = await invoke(mounted.handler, 'GET', '/bootstrap');
    const accountId = boot0.body.account.accountId;
    const { db } = mounted;

    transport.seedFolders(accountId, [
      { id: '1', name: '收件箱', role: 'inbox', unreadCount: 3, totalCount: 10 },
      { id: '3', name: '已发送', role: 'sent', unreadCount: 0, totalCount: 1 },
    ]);
    transport.seedMessages(accountId, [
      {
        serverMid: 'in_1',
        folderId: '1',
        fromName: 'Bob',
        fromAddr: addr('bob'),
        to: [addr('owner')],
        subject: '收件来信',
        snippet: '请核对内容',
        isRead: false,
        receivedAt: '2026-12-29T01:00:00.000Z',
      },
      {
        serverMid: 'out_1',
        folderId: '3',
        direction: 'outbound',
        fromName: 'Owner',
        fromAddr: addr('owner'),
        to: [addr('bob')],
        subject: '我刚发出的测试邮件',
        snippet: '外发正文',
        isRead: false,
        receivedAt: '2026-12-29T02:00:00.000Z',
      },
    ]);
    assert.equal((await invoke(mounted.handler, 'POST', '/sync', {})).status, 200);

    // A4: all unread entrypoints share the exact authoritative inbox count (3).
    const boot = await invoke(mounted.handler, 'GET', '/bootstrap');
    const today = await invoke(mounted.handler, 'GET', '/today');
    const quick = await invoke(mounted.handler, 'POST', '/quick-summary', {});
    assert.equal(boot.body.unreadCount, 3);
    assert.equal(today.body.counts.inboxUnread, 3);
    assert.equal(today.body.counts.unreadClean, 3);
    assert.equal(quick.body.counts.inboxUnread, 3);
    assert.equal(quick.body.counts.unreadClean, 3);
    assert.equal(quick.body.counts.cachedInboxUnread, 1);

    // A5: quick-summary excludes outbound mail by default.
    assert.deepEqual(quick.body.items.map((i) => i.subject), ['收件来信']);
    assert.equal(quick.body.items[0].direction, 'inbound');

    // A6: archive + excludeArchived=1 hides archived mail from default list.
    const listAll = await invoke(mounted.handler, 'GET', '/messages?folder=1');
    const in1Id = listAll.body.items[0].id;
    assert.equal((await invoke(mounted.handler, 'PATCH', `/messages/${in1Id}/triage`, { state: 'archived' })).status, 200);
    const defaultInbox = await invoke(mounted.handler, 'GET', '/messages?folder=1&excludeArchived=1');
    assert.equal(defaultInbox.body.items.length, 0);
    const archivedList = await invoke(mounted.handler, 'GET', '/messages?folder=1&triageState=archived');
    assert.equal(archivedList.body.items.length, 1);

    // A1: POST /send-jobs/:id/resolve requires confirm:true and unlocks sent_unknown draft.
    const draft = await invoke(mounted.handler, 'POST', '/drafts', {
      kind: 'new',
      to: [addr('bob')],
      subject: '卡住的草稿',
      text: '正文内容',
    });
    const sendRes = await invoke(mounted.handler, 'POST', `/drafts/${draft.body.draftId}/send`, {
      expectedRevision: draft.body.revision,
      expectedDigest: draft.body.draftDigest,
      idempotencyKey: 'k_resolve_1410',
    });
    const jobId = sendRes.body.sendJobId;
    db.prepare("UPDATE mail_send_job SET state = 'sent_unknown', error_code = 'SENT_UNKNOWN' WHERE job_id = ?").run(jobId);

    assert.equal((await invoke(mounted.handler, 'POST', `/send-jobs/${jobId}/resolve`, { resolution: 'unlock_draft', confirm: false })).status, 400);
    const unlocked = await invoke(mounted.handler, 'POST', `/send-jobs/${jobId}/resolve`, { resolution: 'unlock_draft', confirm: true });
    assert.equal(unlocked.status, 200);
    assert.equal(unlocked.body.state, 'cancelled');
    assert.equal(unlocked.body.draftUnlocked, true);
    const draftAfter = await invoke(mounted.handler, 'GET', `/drafts/${draft.body.draftId}`);
    assert.equal(draftAfter.body.lockedByJobId, null);

    // A10: commitment PATCH / cancel / DELETE.
    const cm = await invoke(mounted.handler, 'POST', '/commitments', {
      title: '测试派单',
      recipients: [{ email: addr('bob') }],
      deadlineDate: '2026-12-31',
    });
    assert.equal(cm.status, 201);
    const cmPatched = await invoke(mounted.handler, 'PATCH', `/commitments/${cm.body.id}`, {
      expectedVersion: cm.body.version,
      title: '更新后派单',
      recipients: [{ email: addr('bob') }, { email: addr('carol') }],
    });
    assert.equal(cmPatched.status, 200);
    assert.equal(cmPatched.body.receipts.length, 2);
    const cmCancelled = await invoke(mounted.handler, 'POST', `/commitments/${cm.body.id}/cancel`, {
      expectedVersion: cmPatched.body.version,
    });
    assert.equal(cmCancelled.status, 200);
    assert.equal(cmCancelled.body.status, 'cancelled');
    const cmDeleted = await invoke(mounted.handler, 'DELETE', `/commitments/${cm.body.id}?expectedVersion=${cmCancelled.body.version}`);
    assert.equal(cmDeleted.status, 200);
    assert.equal(cmDeleted.body.deleted, true);

    // A11: knowledge card archive -> restore -> delete.
    const kc = await invoke(mounted.handler, 'POST', '/knowledge', {
      title: '测试卡片',
      summary: '卡片内容',
      kind: 'summary',
    });
    const kcArchived = await invoke(mounted.handler, 'POST', `/knowledge/${kc.body.id}/archive`, { expectedVersion: kc.body.version });
    assert.equal(kcArchived.body.status, 'archived');
    const kcRestored = await invoke(mounted.handler, 'POST', `/knowledge/${kc.body.id}/restore`, {
      expectedVersion: kcArchived.body.version,
      targetStatus: 'confirmed',
    });
    assert.equal(kcRestored.status, 200);
    assert.equal(kcRestored.body.status, 'confirmed');
    const kcRevs = await invoke(mounted.handler, 'GET', `/knowledge/${kc.body.id}/revisions`);
    assert.equal(kcRevs.status, 200);
    assert.equal(kcRevs.body.currentVersion, 3);
    assert.deepEqual(
      kcRevs.body.revisions.map((r) => [r.version, r.changeAction]),
      [[3, 'restore'], [2, 'archive'], [1, 'create']],
    );
    assert.equal((await invoke(mounted.handler, 'GET', `/knowledge/${kc.body.id}/revisions?limit=0`)).status, 400);
    const kcDeleted = await invoke(mounted.handler, 'DELETE', `/knowledge/${kc.body.id}?expectedVersion=${kcRestored.body.version}`);
    assert.equal(kcDeleted.status, 200);
    assert.equal(kcDeleted.body.deleted, true);
    assert.equal((await invoke(mounted.handler, 'GET', `/knowledge/${kc.body.id}/revisions`)).status, 404);

    // EGM PR #1415 route contract guards:
    // 1) GET /folders returns authoritative inboxUnreadCount.
    const foldersRes = await invoke(mounted.handler, 'GET', '/folders');
    assert.equal(foldersRes.status, 200);
    assert.equal(foldersRes.body.inboxUnreadCount, 3);
    // 2) DELETE rejects loose expectedVersion like "1abc".
    assert.equal((await invoke(mounted.handler, 'DELETE', `/commitments/cm_x?expectedVersion=1abc`)).status, 400);
    assert.equal((await invoke(mounted.handler, 'DELETE', `/knowledge/kc_x?expectedVersion=1abc`)).status, 400);
    // 3) POST /templates/apply mode=preview returns replaceText + insertText in a single call and fills {{sender}}.
    const customTpl = await invoke(mounted.handler, 'POST', '/templates', {
      name: '发件人模板',
      bodyTemplate: '你好，来自 {{sender}}',
    });
    assert.equal(customTpl.status, 201);
    const tplPreview = await invoke(mounted.handler, 'POST', '/templates/apply', {
      templateId: customTpl.body.id,
      text: '原稿',
      mode: 'preview',
    });
    assert.equal(tplPreview.status, 200);
    assert.ok(tplPreview.body.replaceText.includes(addr('owner')));
    assert.ok(tplPreview.body.insertText.includes(addr('owner')));
    // 4) POST /drafts honors includeSignature:false even when signatureText is configured.
    await invoke(mounted.handler, 'PATCH', '/settings', { signatureText: 'MY SIGNATURE' });
    const noSigDraft = await invoke(mounted.handler, 'POST', '/drafts', {
      kind: 'new',
      to: [addr('bob')],
      subject: 'No sig',
      text: 'Plain body',
      includeSignature: false,
    });
    assert.equal(noSigDraft.status, 201);
    const fetchedNoSig = await invoke(mounted.handler, 'GET', `/drafts/${noSigDraft.body.draftId}`);
    assert.equal(fetchedNoSig.body.text.includes('MY SIGNATURE'), false);
    // 5) POST /commitments/:id/reconcile & /messages/:id/triage/undo reject unknown body fields.
    assert.equal((await invoke(mounted.handler, 'POST', `/commitments/cm_x/reconcile`, { unexpected: 1 })).status, 400);
    assert.equal((await invoke(mounted.handler, 'POST', `/messages/${in1Id}/triage/undo`, { unexpected: 1 })).status, 400);
  } finally {
    mounted.teardown();
  }
});

test('M10-03: /briefings routes match forge_mail_query(view=briefing) tool signals/headline/action order and enforce bounds', async () => {
  const iamSession = {
    current: {
      status: 'ready',
      signedIn: true,
      accessExpiresAt: Date.now() + 600_000,
      principal: { issuer: 'https://iam.corp.example', subject: 'u_brief_m10' },
    },
  };
  const { ctx } = createMockCtx({ iamSession, email: addr('owner') });
  const registeredTools = new Map();
  const origInject = ctx.inject;
  ctx.inject = (deps, cb) => {
    if (deps.length === 1 && deps[0] === 'tools') {
      cb({
        tools: {
          register(def) {
            registeredTools.set(def.name, def);
            return () => registeredTools.delete(def.name);
          },
        },
      });
      return;
    }
    return origInject(deps, cb);
  };
  const transport = createFakeTransport();
  transport.startInteractiveAuth = async () => ({ ok: true, verifiedAt: '2026-12-29T00:00:00.000Z' });
  transport.abortAuth = async () => ({ ok: true });
  const mounted = apply(ctx, {
    dbPath: ':memory:',
    mail: { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' },
    transport,
  });
  try {
    await invoke(mounted.handler, 'GET', '/bootstrap');
    await invoke(mounted.handler, 'POST', '/auth/start', {});
    await new Promise((r) => setTimeout(r, 20));
    const boot = await invoke(mounted.handler, 'GET', '/bootstrap');
    const accountId = boot.body.account.accountId;
    transport.seedFolders(accountId, [{ id: '1', name: '收件箱', role: 'inbox', unreadCount: 2, totalCount: 2 }]);
    transport.seedMessages(accountId, [
      { serverMid: 'bm1', folderId: '1', fromName: '领导', fromAddr: addr('boss'), to: [addr('owner')], subject: '请审批发布窗口', snippet: '请于2026-12-30前审批', receivedAt: new Date().toISOString(), isRead: false },
      { serverMid: 'bm2', folderId: '1', fromName: '运维', fromAddr: addr('ops'), to: [addr('owner')], subject: '系统变更风险提示', snippet: '存在逾期风险，请确认', receivedAt: new Date().toISOString(), isRead: false },
    ]);
    assert.equal((await invoke(mounted.handler, 'POST', '/sync', {})).status, 200);

    // Invalid mode rejected with 400 INVALID_INPUT.
    const badMode = await invoke(mounted.handler, 'POST', '/briefings/run', { mode: 'bogus' });
    assert.equal(badMode.status, 400);
    assert.equal(badMode.body.error?.code, 'INVALID_INPUT');

    const runInc = await invoke(mounted.handler, 'POST', '/briefings/run', { mode: 'incremental', sinceHours: 24 });
    assert.equal(runInc.status, 201);
    assert.equal(runInc.body.status, 'ready');
    assert.equal(runInc.body.batchSeq, 1);

    const runWin = await invoke(mounted.handler, 'POST', '/briefings/run', { mode: 'window', sinceHours: 24 });
    assert.equal(runWin.status, 201);
    assert.equal(runWin.body.batchSeq, 2);

    const listRes = await invoke(mounted.handler, 'GET', '/briefings?limit=10');
    assert.equal(listRes.status, 200);
    assert.equal(listRes.body.items.length, 2);

    const fetched = await invoke(mounted.handler, 'GET', `/briefings/${encodeURIComponent(runInc.body.runId)}`);
    assert.equal(fetched.status, 200);

    const missing = await invoke(mounted.handler, 'GET', '/briefings/br_does_not_exist');
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error?.code, 'NOT_FOUND');

    const latestViaTool = await registeredTools.get('forge_mail_query').execute({ view: 'briefing' });
    assert.equal(latestViaTool.ok, true);
    const latestViaHttp = await invoke(mounted.handler, 'GET', `/briefings/${encodeURIComponent(runWin.body.runId)}`);
    assert.equal(latestViaHttp.status, 200);
    assert.equal(latestViaTool.headline, latestViaHttp.body.headline);
    assert.deepEqual(latestViaTool.signals, latestViaHttp.body.signals);
    assert.deepEqual(latestViaTool.counts, latestViaHttp.body.counts);
    assert.deepEqual(
      latestViaTool.actions.map((a) => a.messageId),
      latestViaHttp.body.actions.map((a) => a.messageId),
    );

    const msgId = fetched.body.groups.P0[0]?.id ?? fetched.body.groups.P1[0]?.id ?? fetched.body.groups.P2[0]?.id;
    assert.ok(msgId, 'expected at least one grouped message id');
    const insight = await invoke(mounted.handler, 'GET', `/messages/${encodeURIComponent(msgId)}/briefing-insight`);
    assert.equal(insight.status, 200);
    assert.equal(insight.body.available, true);
  } finally {
    mounted.teardown();
  }
});

test('GET /messages/:id degrades to cached local body on transient TRANSPORT_UNAVAILABLE while still propagating SESSION_EXPIRED', async () => {
  const iamSession = {
    current: {
      status: 'ready',
      signedIn: true,
      accessExpiresAt: Date.now() + 600_000,
      principal: { issuer: 'https://iam.corp.example', subject: 'u_cached_fallback' },
    },
  };
  const { ctx } = createMockCtx({ iamSession, email: addr('owner') });
  const transport = createFakeTransport();
  transport.startInteractiveAuth = async () => ({ ok: true, verifiedAt: '2026-12-30T05:00:00.000Z' });
  transport.abortAuth = async () => ({ ok: true });

  let readBehavior = 'transport-error';
  transport.syncFolders = async () => ({
    folders: [{ id: '1', name: '收件箱', role: 'inbox', unreadCount: 2, totalCount: 2 }],
  });
  transport.syncMessages = async ({ folderId }) => ({
    items: folderId === '1'
      ? [
        {
          serverMid: 'sm_cached_att',
          folderId: '1',
          fromName: 'Alice',
          fromAddr: addr('alice'),
          to: [addr('owner')],
          cc: [],
          subject: 'Cached body needing attachment metadata',
          snippet: 'Cached preview',
          receivedAt: '2026-12-30T05:00:00.000Z',
          isRead: true,
          hasAttachment: true,
          attachments: [],
          headersWhitelist: {},
          bodyText: 'Already cached local body',
          bodyHtml: null,
        },
        {
          serverMid: 'sm_uncached',
          folderId: '1',
          fromName: 'Bob',
          fromAddr: addr('bob'),
          to: [addr('owner')],
          cc: [],
          subject: 'Uncached body',
          snippet: 'Snippet only',
          receivedAt: '2026-12-30T05:05:00.000Z',
          isRead: false,
          hasAttachment: false,
          attachments: [],
          headersWhitelist: {},
          bodyText: null,
          bodyHtml: null,
        },
      ]
      : [],
    nextCursor: null,
  });
  transport.readMessage = async () => {
    if (readBehavior === 'transport-error') {
      throw Object.assign(new Error('upstream 500'), { code: 'TRANSPORT_UNAVAILABLE' });
    }
    throw Object.assign(new Error('session expired'), { code: 'SESSION_EXPIRED' });
  };

  const mounted = apply(ctx, {
    dbPath: ':memory:',
    mail: { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' },
    transport,
  });

  try {
    await invoke(mounted.handler, 'GET', '/bootstrap');
    await invoke(mounted.handler, 'POST', '/auth/start', {});
    await new Promise((r) => setTimeout(r, 20));
    assert.equal((await invoke(mounted.handler, 'POST', '/sync', {})).status, 200);

    const list = await invoke(mounted.handler, 'GET', '/messages?folder=1');
    const cachedItem = list.body.items.find((i) => i.subject === 'Cached body needing attachment metadata');
    const uncachedItem = list.body.items.find((i) => i.subject === 'Uncached body');
    assert.ok(cachedItem && uncachedItem);

    // 1. Cached message needing optional attachment refresh degrades cleanly on TRANSPORT_UNAVAILABLE.
    const cachedRes = await invoke(mounted.handler, 'GET', `/messages/${encodeURIComponent(cachedItem.id)}`);
    assert.equal(cachedRes.status, 200);
    assert.equal(cachedRes.body.bodyView.kind, 'text');
    assert.equal(cachedRes.body.bodyView.text, 'Already cached local body');

    // 2. Uncached message still reports 503 TRANSPORT_UNAVAILABLE when upstream fetch fails.
    const uncached503 = await invoke(mounted.handler, 'GET', `/messages/${encodeURIComponent(uncachedItem.id)}`);
    assert.equal(uncached503.status, 503);
    assert.equal(uncached503.body.error?.code, 'TRANSPORT_UNAVAILABLE');

    // 3. SESSION_EXPIRED always propagates (even for cached messages) and transitions auth to needs-login.
    readBehavior = 'session-expired';
    const expiredRes = await invoke(mounted.handler, 'GET', `/messages/${encodeURIComponent(cachedItem.id)}`);
    assert.equal(expiredRes.status, 401);
    assert.equal(expiredRes.body.error?.code, 'SESSION_EXPIRED');
    const bootAfter = await invoke(mounted.handler, 'GET', '/bootstrap');
    assert.equal(bootAfter.body.auth.state, 'needs-login');
    assert.equal(bootAfter.body.auth.reason, 'session-expired');
  } finally {
    mounted.teardown();
  }
});

test('GET /messages/:id degrades cleanly to cached snippet with bodyUnavailableReason=remote_deleted when cloud mail is deleted', async () => {
  const iamSession = {
    current: {
      status: 'ready',
      signedIn: true,
      accessExpiresAt: Date.now() + 600_000,
      principal: { issuer: 'https://iam.corp.example', subject: 'emp-nf' },
    },
  };
  const { ctx } = createMockCtx({ iamSession, email: addr('owner') });
  const transport = createFakeTransport();
  transport.startInteractiveAuth = async () => ({ ok: true, verifiedAt: '2026-12-30T05:00:00.000Z' });
  transport.abortAuth = async () => ({ ok: true });
  transport.syncFolders = async () => ({
    folders: [{ id: '1', name: '收件箱', role: 'inbox', unreadCount: 2, totalCount: 2 }],
  });
  transport.syncMessages = async ({ folderId }) => ({
    items: folderId === '1'
      ? [
        {
          serverMid: 'sm_nf_uncached',
          folderId: '1',
          fromName: 'Bob',
          fromAddr: addr('bob'),
          to: [addr('owner')],
          cc: [],
          subject: 'Deleted uncached mail',
          snippet: 'Cached preview snippet',
          receivedAt: '2026-12-30T05:00:00.000Z',
          isRead: false,
          hasAttachment: false,
          attachments: [],
          headersWhitelist: {},
          bodyText: null,
          bodyHtml: null,
        },
        {
          serverMid: 'sm_nf_cached',
          folderId: '1',
          fromName: 'Alice',
          fromAddr: addr('alice'),
          to: [addr('owner')],
          cc: [],
          subject: 'Deleted cached mail',
          snippet: 'Alice snippet',
          receivedAt: '2026-12-30T05:05:00.000Z',
          isRead: true,
          hasAttachment: true,
          attachments: [],
          headersWhitelist: {},
          bodyText: 'Local full body kept',
          bodyHtml: null,
        },
      ]
      : [],
    nextCursor: null,
  });
  let readCalls = 0;
  transport.readMessage = async () => {
    readCalls += 1;
    throw Object.assign(new Error('deleted on cloud'), { code: 'NOT_FOUND', remoteNotFound: true });
  };
  transport.updateReadState = async () => {
    throw Object.assign(new Error('deleted on cloud'), { code: 'NOT_FOUND', remoteNotFound: true });
  };
  const mounted = apply(ctx, {
    dbPath: ':memory:',
    mail: { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' },
    transport,
  });
  try {
    await invoke(mounted.handler, 'GET', '/bootstrap');
    await invoke(mounted.handler, 'POST', '/auth/start', {});
    await new Promise((r) => setTimeout(r, 20));
    assert.equal((await invoke(mounted.handler, 'POST', '/sync', {})).status, 200);
    const list = await invoke(mounted.handler, 'GET', '/messages?folder=1');
    const uncached = list.body.items.find((i) => i.subject === 'Deleted uncached mail');
    const cached = list.body.items.find((i) => i.subject === 'Deleted cached mail');
    assert.ok(uncached && cached);

    const resUncached = await invoke(mounted.handler, 'GET', `/messages/${encodeURIComponent(uncached.id)}`);
    assert.equal(resUncached.status, 200);
    assert.equal(resUncached.body.bodyHydrated, false);
    assert.equal(resUncached.body.bodyUnavailableReason, 'remote_deleted');
    assert.equal(resUncached.body.bodyView.kind, 'text');
    assert.equal(resUncached.body.bodyView.text, 'Cached preview snippet');
    assert.equal(readCalls, 1);

    // Local-first: reopening a known cloud-deleted message skips redundant upstream readMessage calls.
    const resUncachedAgain = await invoke(mounted.handler, 'GET', `/messages/${encodeURIComponent(uncached.id)}`);
    assert.equal(resUncachedAgain.status, 200);
    assert.equal(resUncachedAgain.body.bodyUnavailableReason, 'remote_deleted');
    assert.equal(readCalls, 1);

    // Local-first: mark-read and batch mark-read succeed locally when remote returns NOT_FOUND.
    // Unread count was 2 in folder '1' (1 uncached unread + 0 cached unread -> wait: check initial folder unread count).
    const beforeFolderUnread = (await invoke(mounted.handler, 'GET', '/folders')).body.inboxUnreadCount;
    const markRes = await invoke(mounted.handler, 'POST', `/messages/${encodeURIComponent(uncached.id)}/read-state`, { isRead: true });
    assert.equal(markRes.status, 200);
    assert.equal(markRes.body.isRead, true);
    assert.equal(markRes.body.remoteSynced, false);
    assert.equal(markRes.body.inboxUnreadCount, Math.max(0, (beforeFolderUnread ?? 1) - 1));

    const batchRes = await invoke(mounted.handler, 'POST', '/messages/batch', {
      messageIds: [uncached.id],
      action: 'mark_unread',
    });
    assert.equal(batchRes.status, 200);
    assert.deepEqual(batchRes.body.succeeded, [uncached.id]);
    assert.equal(batchRes.body.failed.length, 0);

    const resCached = await invoke(mounted.handler, 'GET', `/messages/${encodeURIComponent(cached.id)}`);
    assert.equal(resCached.status, 200);
    assert.equal(resCached.body.bodyHydrated, true);
    assert.equal(resCached.body.bodyUnavailableReason, null);
    assert.equal(resCached.body.bodyView.text, 'Local full body kept');
  } finally {
    mounted.teardown();
  }
});

test('read-state, batch, handoff-draft, and GET attachment skip enforce remote_deleted_at and auth error semantics', async () => {
  const iamSession = {
    current: {
      status: 'ready',
      signedIn: true,
      accessExpiresAt: Date.now() + 600_000,
      principal: { issuer: 'https://iam.corp.example', subject: 'emp-rs' },
    },
  };
  const { ctx } = createMockCtx({ iamSession, email: addr('owner') });
  const transport = createFakeTransport();
  transport.startInteractiveAuth = async () => ({ ok: true, verifiedAt: '2026-12-30T05:00:00.000Z' });
  transport.abortAuth = async () => ({ ok: true });
  transport.syncFolders = async () => ({
    folders: [{ id: '1', name: '收件箱', role: 'inbox', unreadCount: 2, totalCount: 2 }],
  });
  transport.syncMessages = async () => ({
    items: [
      {
        serverMid: 'sm_rs_direct',
        folderId: '1',
        fromName: 'Bob',
        fromAddr: addr('bob'),
        to: [addr('owner')],
        cc: [],
        subject: 'Direct read-state NOT_FOUND',
        snippet: 'Direct snippet',
        receivedAt: '2026-12-30T05:00:00.000Z',
        isRead: false,
        hasAttachment: true,
        attachments: [{ id: '1', fileName: 'a.pdf', mimeType: 'application/pdf', byteSize: 1024, kind: 'attachment', isInline: false }],
        headersWhitelist: {},
        bodyText: null,
        bodyHtml: null,
      },
      {
        serverMid: 'sm_rs_batch',
        folderId: '1',
        fromName: 'Carol',
        fromAddr: addr('carol'),
        to: [addr('owner')],
        cc: [],
        subject: 'Batch auth expired',
        snippet: 'Carol snippet',
        receivedAt: '2026-12-30T05:01:00.000Z',
        isRead: false,
        hasAttachment: false,
        attachments: [],
        headersWhitelist: {},
        bodyText: 'hello',
        bodyHtml: null,
      },
    ],
    nextCursor: null,
  });
  let readMsgCalls = 0;
  let updateMode = 'not-found';
  transport.readMessage = async () => {
    readMsgCalls += 1;
    throw Object.assign(new Error('gone'), { code: 'NOT_FOUND', remoteNotFound: true });
  };
  transport.updateReadState = async () => {
    if (updateMode === 'session-expired') {
      throw Object.assign(new Error('expired'), { code: 'SESSION_EXPIRED' });
    }
    throw Object.assign(new Error('gone'), { code: 'NOT_FOUND', remoteNotFound: true });
  };

  const mounted = apply(ctx, {
    dbPath: ':memory:',
    mail: { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' },
    transport,
  });
  try {
    let registeredCount = 0;
    const origSched = mounted.attachmentStore.scheduleRegisterMessageAttachments;
    mounted.attachmentStore.scheduleRegisterMessageAttachments = (...args) => {
      registeredCount += 1;
      return origSched.apply(mounted.attachmentStore, args);
    };

    await invoke(mounted.handler, 'GET', '/bootstrap');
    await invoke(mounted.handler, 'POST', '/auth/start', {});
    await new Promise((r) => setTimeout(r, 20));
    assert.equal((await invoke(mounted.handler, 'POST', '/sync', {})).status, 200);
    const list = await invoke(mounted.handler, 'GET', '/messages?folder=1');
    const directMsg = list.body.items.find((i) => i.subject === 'Direct read-state NOT_FOUND');
    const batchMsg = list.body.items.find((i) => i.subject === 'Batch auth expired');
    registeredCount = 0;

    // 1. POST /read-state on message NOT previously GET'd hits real NOT_FOUND -> persists remote_deleted_at.
    const markRes = await invoke(mounted.handler, 'POST', `/messages/${encodeURIComponent(directMsg.id)}/read-state`, { isRead: true });
    assert.equal(markRes.status, 200);
    assert.equal(markRes.body.isRead, true);
    assert.equal(markRes.body.remoteSynced, false);
    const dbRow = mounted.db.prepare('SELECT remote_deleted_at FROM mail_message WHERE message_id = ?').get(directMsg.id);
    assert.ok(dbRow?.remote_deleted_at, 'read-state NOT_FOUND must persist remote_deleted_at');

    // 2. Idempotent POST /read-state (changed === false) on remote_deleted_at mail MUST report remoteSynced: false.
    const idemDeleted = await invoke(mounted.handler, 'POST', `/messages/${encodeURIComponent(directMsg.id)}/read-state`, { isRead: true });
    assert.equal(idemDeleted.status, 200);
    assert.equal(idemDeleted.body.remoteSynced, false);

    // 3. GET /messages/:id and POST /handoff-draft on remote_deleted_at mail skip readMessage & scheduleRegisterMessageAttachments.
    const getDeleted = await invoke(mounted.handler, 'GET', `/messages/${encodeURIComponent(directMsg.id)}`);
    assert.equal(getDeleted.status, 200);
    assert.equal(getDeleted.body.bodyUnavailableReason, 'remote_deleted');
    assert.equal(readMsgCalls, 0);
    assert.equal(registeredCount, 0, 'GET on remote_deleted_at mail must skip scheduleRegisterMessageAttachments');

    const handoffDeleted = await invoke(mounted.handler, 'POST', `/messages/${encodeURIComponent(directMsg.id)}/handoff-draft`, {});
    assert.equal(handoffDeleted.status, 200);
    assert.equal(readMsgCalls, 0, 'handoff-draft on remote_deleted_at mail must skip redundant readMessage');

    // 4. Idempotent POST /read-state (changed === false) with supportsReadState: false returns 503.
    const origCaps = transport.capabilities;
    Object.defineProperty(transport, 'capabilities', {
      configurable: true,
      get: () => ({ ...origCaps, supportsReadState: false }),
    });
    const unsupportedIdem = await invoke(mounted.handler, 'POST', `/messages/${encodeURIComponent(batchMsg.id)}/read-state`, { isRead: false });
    assert.equal(unsupportedIdem.status, 503);
    Object.defineProperty(transport, 'capabilities', { configurable: true, value: origCaps });

    // 5. POST /messages/batch propagates SESSION_EXPIRED as HTTP 401 and flips auth to needs-login(session-expired).
    updateMode = 'session-expired';
    const batchExpired = await invoke(mounted.handler, 'POST', '/messages/batch', {
      messageIds: [batchMsg.id],
      action: 'mark_read',
    });
    assert.equal(batchExpired.status, 401);
    const bootAfter = await invoke(mounted.handler, 'GET', '/bootstrap');
    assert.equal(bootAfter.body.auth.state, 'needs-login');
    assert.equal(bootAfter.body.auth.reason, 'session-expired');
  } finally {
    mounted.teardown();
  }
});

test('issue #1442: localReadOnly workbench allows strict local read-only whitelist & ready/orphan attachments while blocking remote/mutating routes, account-mismatch, and IAM loss', async () => {
  const iamSession = {
    current: {
      status: 'ready',
      signedIn: true,
      accessExpiresAt: Date.now() + 600_000,
      principal: { issuer: 'https://iam.corp.example', subject: 'emp-1442-a' },
    },
  };
  let activeEmail = addr('alice1442');
  const { ctx } = createMockCtx({ iamSession, email: activeEmail });
  // Support swapping email dynamically when testing principal switch while keeping connection injection intact.
  const origIam = ctx.get('iam');
  origIam.getIdentityProfile = () => ({ email: activeEmail });
  origIam.resolveIdentityProfile = async () => ({ email: activeEmail });

  let remoteReadCalls = 0;
  let remoteSyncCalls = 0;
  let remoteDlCalls = 0;
  let fileActionCalls = 0;
  let deliverCalls = 0;
  let reachable = true;
  let hangAuth = false;
  const transport = createFakeTransport({ supportsNativeFileActions: true });
  transport.startInteractiveAuth = async () => (hangAuth
    ? new Promise(() => {})
    : { ok: true, verifiedAt: '2026-12-30T06:00:00.000Z' });
  transport.abortAuth = async () => ({ ok: true });
  transport.deliver = async () => {
    deliverCalls += 1;
    return { outcome: 'accepted', serverMessageId: 'srv_should_not_send' };
  };
  transport.syncFolders = async () => {
    remoteSyncCalls += 1;
    return { folders: [{ id: '1', name: '收件箱', role: 'inbox', unreadCount: 1, totalCount: 3 }] };
  };
  transport.syncMessages = async () => {
    remoteSyncCalls += 1;
    return {
      items: [
        {
          serverMid: 'sm_ro_cached',
          folderId: '1',
          fromName: 'Bob',
          fromAddr: addr('bob'),
          to: [activeEmail],
          cc: [],
          subject: 'Cached with ready & uncached attachments',
          snippet: 'Cached snippet',
          receivedAt: '2026-12-30T06:00:00.000Z',
          isRead: false,
          hasAttachment: true,
          attachments: [
            { id: 'r1', fileName: 'ready-a.pdf', mimeType: 'application/pdf', byteSize: 32, kind: 'attachment', isInline: false },
            { id: 'r2', fileName: 'ready-b.pdf', mimeType: 'application/pdf', byteSize: 32, kind: 'attachment', isInline: false },
            { id: 'u1', fileName: 'uncached.pdf', mimeType: 'application/pdf', byteSize: 32, kind: 'attachment', isInline: false },
          ],
          headersWhitelist: {},
          bodyText: 'FULL_LOCAL_BODY',
          bodyHtml: null,
        },
        {
          serverMid: 'sm_ro_uncached',
          folderId: '1',
          fromName: 'Carol',
          fromAddr: addr('carol'),
          to: [activeEmail],
          cc: [],
          subject: 'Uncached body mail',
          snippet: 'Offline snippet only',
          receivedAt: '2026-12-30T05:50:00.000Z',
          isRead: true,
          hasAttachment: false,
          attachments: [],
          headersWhitelist: {},
          bodyText: null,
          bodyHtml: null,
        },
        {
          serverMid: 'sm_ro_orphan',
          folderId: '1',
          fromName: 'Dave',
          fromAddr: addr('dave'),
          to: [activeEmail],
          cc: [],
          subject: 'Cloud deleted orphan',
          snippet: 'Orphan snippet',
          receivedAt: '2026-12-30T05:40:00.000Z',
          isRead: true,
          hasAttachment: true,
          attachments: [
            { id: 'o1', fileName: 'orphan.pdf', mimeType: 'application/pdf', byteSize: 32, kind: 'attachment', isInline: false },
          ],
          headersWhitelist: {},
          bodyText: null,
          bodyHtml: null,
        },
      ],
      nextCursor: null,
    };
  };
  transport.readMessage = async () => {
    remoteReadCalls += 1;
    throw Object.assign(new Error('should not call remotely'), { code: 'TRANSPORT_UNAVAILABLE' });
  };
  const origDl = transport.downloadAttachmentToFile;
  transport.downloadAttachmentToFile = async (args) => {
    remoteDlCalls += 1;
    return origDl.call(transport, args);
  };
  transport.performFileAction = async () => {
    fileActionCalls += 1;
    return { ok: true };
  };

  const mounted = apply(ctx, {
    dbPath: ':memory:',
    mail: { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' },
    transport,
    probeReachability: async () => ({ reachable, reason: reachable ? 'ok' : 'unreachable' }),
  });
  try {
    // 1. Never-bound account: localReadOnly MUST be false, offline /availability MUST stay invisible.
    reachable = false;
    const availUnboundOffline = await invoke(mounted.handler, 'GET', '/availability?refresh=1');
    assert.deepEqual(availUnboundOffline.body, { visible: false, reachable: false, reason: 'unreachable' });
    reachable = true;
    await invoke(mounted.handler, 'GET', '/availability?refresh=1');
    const bootInitial = await invoke(mounted.handler, 'GET', '/bootstrap');
    assert.equal(bootInitial.status, 200);
    assert.equal(bootInitial.body.bound, false);
    assert.equal(bootInitial.body.localReadOnly, false);
    assert.equal(bootInitial.body.account, null);
    assert.equal(bootInitial.body.settings, null);
    assert.equal((await invoke(mounted.handler, 'GET', '/folders')).status, 409);

    // 2. Connect, sync, seed binary attachment bytes, and cache r1, r2, and orphan o1 while connected.
    await invoke(mounted.handler, 'POST', '/auth/start', {});
    await new Promise((r) => setTimeout(r, 20));
    const connectedBoot = await invoke(mounted.handler, 'GET', '/bootstrap');
    const accId = connectedBoot.body.account.accountId;
    const pdfBytes = Buffer.from('%PDF-1.4\nhello offline!\n');
    transport.seedAttachmentBytes(accId, 'sm_ro_cached', 'r1', { buffer: pdfBytes, contentType: 'application/pdf', fileName: 'ready-a.pdf' });
    transport.seedAttachmentBytes(accId, 'sm_ro_cached', 'r2', { buffer: pdfBytes, contentType: 'application/pdf', fileName: 'ready-b.pdf' });
    transport.seedAttachmentBytes(accId, 'sm_ro_orphan', 'o1', { buffer: pdfBytes, contentType: 'application/pdf', fileName: 'orphan.pdf' });
    assert.equal((await invoke(mounted.handler, 'POST', '/sync', {})).status, 200);
    const list = await invoke(mounted.handler, 'GET', '/messages?folder=1');
    const cachedMsg = list.body.items.find((i) => i.subject.startsWith('Cached'));
    const uncachedMsg = list.body.items.find((i) => i.subject.startsWith('Uncached'));
    const orphanMsg = list.body.items.find((i) => i.subject.startsWith('Cloud deleted'));
    assert.ok(cachedMsg && uncachedMsg && orphanMsg);

    assert.equal((await invoke(mounted.handler, 'POST', `/messages/${encodeURIComponent(cachedMsg.id)}/attachments/r1/prepare`, { wait: true })).status, 200);
    assert.equal((await invoke(mounted.handler, 'POST', `/messages/${encodeURIComponent(cachedMsg.id)}/attachments/r2/prepare`, { wait: true })).status, 200);
    assert.equal((await invoke(mounted.handler, 'POST', `/messages/${encodeURIComponent(orphanMsg.id)}/attachments/o1/prepare`, { wait: true })).status, 200);
    mounted.db.prepare(
      "UPDATE mail_message SET remote_deleted_at = '2026-12-30T06:01:00.000Z' WHERE message_id = ?",
    ).run(orphanMsg.id);

    // Seed a ready send job while connected to prove localReadOnly blocks GET /send-jobs/:id & coordinator delivery (P0-1).
    mounted.db.prepare(
      `INSERT INTO mail_draft (account_id, draft_id, kind, revision, state, from_addr, to_json, cc_json, bcc_json, subject, text_body, draft_digest, created_at, updated_at)
       VALUES (?, 'dr_ro_job', 'new', 1, 'active', ?, '[]', '[]', '[]', 'Should defer', 'body', 'sha256:0000000000000000', '2026-12-30T06:00:00.000Z', '2026-12-30T06:00:00.000Z')`,
    ).run(accId, activeEmail);
    mounted.db.prepare(
      `INSERT INTO mail_draft_revision (account_id, draft_id, revision, digest, snapshot_json, created_at)
       VALUES (?, 'dr_ro_job', 1, 'sha256:0000000000000000', '{}', '2026-12-30T06:00:00.000Z')`,
    ).run(accId);
    mounted.db.prepare(
      `INSERT INTO mail_send_job (account_id, job_id, draft_id, revision, digest, idempotency_key, state, cancel_before, dispatch_before, rule_set_version, protected_version, created_at, updated_at)
       VALUES (?, 'sj_ro_1', 'dr_ro_job', 1, 'sha256:0000000000000000', 'idk_ro_1', 'ready', '2026-12-30T05:59:00.000Z', '2026-12-30T07:00:00.000Z', 'v1', 1, '2026-12-30T06:00:00.000Z', '2026-12-30T06:00:00.000Z')`,
    ).run(accId);

    // P1-1: While connected & offline (networkOffline), GET /messages/:id degrades uncached body to offline_uncached instead of 503.
    reachable = false;
    await invoke(mounted.handler, 'GET', '/availability?refresh=1');
    const getOfflineConnected = await invoke(mounted.handler, 'GET', `/messages/${encodeURIComponent(uncachedMsg.id)}`);
    assert.equal(getOfflineConnected.status, 200);
    assert.equal(getOfflineConnected.body.bodyUnavailableReason, 'offline_uncached');
    assert.equal(getOfflineConnected.body.bodyView.text, 'Offline snippet only');
    // Offline /availability MUST be visible:true for an actively bound IAM principal.
    const availBoundOffline = await invoke(mounted.handler, 'GET', '/availability');
    assert.deepEqual(availBoundOffline.body, { visible: true, reachable: false, reason: 'unreachable' });
    reachable = true;
    await invoke(mounted.handler, 'GET', '/availability?refresh=1');

    // Expire Coremail session while IAM stays valid.
    mounted.authController.markSessionExpired();
    remoteReadCalls = 0;
    remoteSyncCalls = 0;
    remoteDlCalls = 0;
    fileActionCalls = 0;
    deliverCalls = 0;

    // 3. GET /bootstrap reflects localReadOnly=true, bound=false, remote caps=false, nativeFileActions=true.
    const bootRo = await invoke(mounted.handler, 'GET', '/bootstrap');
    assert.equal(bootRo.status, 200);
    assert.equal(bootRo.body.bound, false);
    assert.equal(bootRo.body.localReadOnly, true);
    assert.ok(bootRo.body.account?.accountId);
    assert.equal(bootRo.body.capabilities.supportsReadState, false);
    assert.equal(bootRo.body.capabilities.supportsAttachmentDownload, false);
    assert.equal(bootRo.body.capabilities.supportsRecall, false);
    assert.equal(bootRo.body.capabilities.supportsOab, false);
    assert.equal(bootRo.body.capabilities.supportsSentLookup, false);
    assert.equal(bootRo.body.capabilities.supportsNativeFileActions, true);
    assert.equal(bootRo.body.unreadCount, 1);
    assert.equal(bootRo.body.activeDraftCount, 0);

    // P0-1: SendCoordinator defers when mail is not connected (zero DB mutations, zero deliver calls).
    const deferred = await mounted.coordinator.dispatchJob({ accountId: accId, jobId: 'sj_ro_1' });
    assert.deepEqual(deferred, { action: 'deferred', reason: 'mail_not_connected' });
    assert.equal(deliverCalls, 0);
    assert.equal(
      mounted.db.prepare("SELECT state FROM mail_send_job WHERE account_id = ? AND job_id = 'sj_ro_1'").get(accId).state,
      'ready',
    );

    // 4. Minimal whitelisted local read-only routes succeed with ZERO remote transport calls.
    assert.equal((await invoke(mounted.handler, 'GET', '/folders')).status, 200);
    assert.equal((await invoke(mounted.handler, 'GET', '/messages?folder=1')).status, 200);
    assert.equal((await invoke(mounted.handler, 'GET', `/messages/${encodeURIComponent(cachedMsg.id)}/thread`)).status, 200);
    assert.equal((await invoke(mounted.handler, 'GET', '/search?q=FULL_LOCAL_BODY')).status, 200);
    assert.equal((await invoke(mounted.handler, 'GET', `/messages/${encodeURIComponent(cachedMsg.id)}/attachments`)).status, 200);

    const getCached = await invoke(mounted.handler, 'GET', `/messages/${encodeURIComponent(cachedMsg.id)}`);
    assert.equal(getCached.status, 200);
    assert.equal(getCached.body.bodyView.text, 'FULL_LOCAL_BODY');
    assert.equal(getCached.body.bodyUnavailableReason, null);

    const getUncached = await invoke(mounted.handler, 'GET', `/messages/${encodeURIComponent(uncachedMsg.id)}`);
    assert.equal(getUncached.status, 200);
    assert.equal(getUncached.body.bodyUnavailableReason, 'offline_uncached');
    assert.equal(getUncached.body.bodyView.text, 'Offline snippet only');

    const getOrphan = await invoke(mounted.handler, 'GET', `/messages/${encodeURIComponent(orphanMsg.id)}`);
    assert.equal(getOrphan.status, 200);
    assert.equal(getOrphan.body.bodyUnavailableReason, 'remote_deleted');
    assert.equal(getOrphan.body.bodyView.text, 'Orphan snippet');

    // 5. Ready attachments (including orphan on remote_deleted_at mail) succeed offline!
    const invokeBinary = async (method, path, body = undefined) => {
      const payload = body === undefined ? '' : JSON.stringify(body);
      const req = Readable.from(payload ? [Buffer.from(payload)] : []);
      req.method = method;
      req.url = `/mail/v1${path}`;
      req.headers = {
        host: '127.0.0.1:4199',
        ...(method !== 'GET' ? { 'content-type': 'application/json', 'x-heluo-mail': '1', origin: 'http://127.0.0.1:4199' } : {}),
      };
      let status = 200;
      let resHeaders = {};
      const chunks = [];
      const res = new Writable({
        write(chunk, _enc, cb) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          cb();
        },
      });
      res.writeHead = (s, h) => { status = s; resHeaders = h ?? {}; };
      const done = new Promise((resolveDone) => {
        res.once('finish', resolveDone);
        res.once('close', resolveDone);
      });
      await mounted.handler(req, res);
      if (!res.writableEnded) await done;
      return { status, headers: resHeaders, buffer: Buffer.concat(chunks) };
    };
    const dlR1 = await invokeBinary('GET', `/messages/${encodeURIComponent(cachedMsg.id)}/attachments/r1/download`);
    assert.equal(dlR1.status, 200);
    assert.ok(dlR1.buffer.subarray(0, 5).equals(Buffer.from('%PDF-')));
    assert.equal((await invoke(mounted.handler, 'POST', `/messages/${encodeURIComponent(cachedMsg.id)}/attachments/r1/open`, {})).status, 200);
    assert.equal((await invoke(mounted.handler, 'POST', `/messages/${encodeURIComponent(cachedMsg.id)}/attachments/r1/reveal`, {})).status, 200);
    assert.equal((await invoke(mounted.handler, 'POST', `/messages/${encodeURIComponent(cachedMsg.id)}/attachments/r1/save-as`, {})).status, 200);
    const archReady = await invokeBinary('POST', `/messages/${encodeURIComponent(cachedMsg.id)}/attachments/archive`, { attachmentIds: ['r1', 'r2'] });
    assert.equal(archReady.status, 200);
    assert.equal(archReady.headers['content-type'], 'application/zip');
    assert.ok(archReady.buffer.byteLength > 20);
    assert.equal((await invoke(mounted.handler, 'POST', `/messages/${encodeURIComponent(orphanMsg.id)}/attachments/o1/open`, {})).status, 200);
    assert.equal(fileActionCalls, 4);

    // 6. Uncached attachment fails cleanly with 503 offline-attachment-not-cached, ZERO downloads, and ZERO DB row writes (P2-1).
    const u1Before = mounted.db.prepare(
      'SELECT COUNT(*) AS c FROM mail_attachment_cache WHERE account_id = ? AND message_id = ? AND attachment_id = ?',
    ).get(accId, cachedMsg.id, 'u1').c;
    const dlUncached = await invoke(mounted.handler, 'GET', `/messages/${encodeURIComponent(cachedMsg.id)}/attachments/u1/download`);
    assert.equal(dlUncached.status, 503);
    assert.equal(dlUncached.body.error.details.reason, 'offline-attachment-not-cached');
    const u1After = mounted.db.prepare(
      'SELECT COUNT(*) AS c FROM mail_attachment_cache WHERE account_id = ? AND message_id = ? AND attachment_id = ?',
    ).get(accId, cachedMsg.id, 'u1').c;
    assert.equal(u1After, u1Before, 'localOnly uncached prepare must not write SQLite cache metadata');
    const openUncached = await invoke(mounted.handler, 'POST', `/messages/${encodeURIComponent(cachedMsg.id)}/attachments/u1/open`, {});
    assert.equal(openUncached.status, 503);
    assert.equal(openUncached.body.error.details.reason, 'offline-attachment-not-cached');
    const archMixed = await invoke(mounted.handler, 'POST', `/messages/${encodeURIComponent(cachedMsg.id)}/attachments/archive`, { attachmentIds: ['r1', 'u1'] });
    assert.equal(archMixed.status, 503);
    assert.equal(archMixed.body.error.details.reason, 'offline-attachment-not-cached');
    const archDefault = await invoke(mounted.handler, 'POST', `/messages/${encodeURIComponent(cachedMsg.id)}/attachments/archive`, {});
    assert.equal(archDefault.status, 503);
    assert.equal(archDefault.body.error.details.reason, 'offline-attachment-not-cached');
    assert.equal(remoteReadCalls, 0);
    assert.equal(remoteSyncCalls, 0);
    assert.equal(remoteDlCalls, 0);

    // EGM-M08: cache stats is allowed in localReadOnly so Settings renders accurately without 409 noise.
    const cacheStatsRo = await invoke(mounted.handler, 'GET', '/attachments/cache/stats');
    assert.equal(cacheStatsRo.status, 200, 'GET /attachments/cache/stats must return 200 in localReadOnly mode');

    // 7. Mutating, remote, and non-minimal routes strictly fail closed with 409 MAIL_NOT_BOUND + details.authState.
    const blockedCases = [
      ['POST', '/sync', {}],
      ['POST', `/messages/${encodeURIComponent(cachedMsg.id)}/read-state`, { isRead: true }],
      ['POST', '/messages/batch', { messageIds: [cachedMsg.id], action: 'mark_read' }],
      ['PATCH', `/messages/${encodeURIComponent(cachedMsg.id)}/triage`, { state: 'done' }],
      ['POST', `/messages/${encodeURIComponent(cachedMsg.id)}/handoff-draft`, {}],
      ['GET', `/messages/${encodeURIComponent(cachedMsg.id)}/remote-image?url=https%3A%2F%2Fimg.corp.example%2Fa.png`, undefined],
      ['POST', `/messages/${encodeURIComponent(cachedMsg.id)}/attachments/u1/prepare`, { wait: false }],
      ['POST', '/attachments/cache/clear', { confirm: true }],
      ['POST', '/quick-summary', {}],
      ['GET', '/send-jobs', undefined],
      ['GET', '/send-jobs/sj_ro_1', undefined],
      ['GET', '/drafts', undefined],
      ['GET', '/drafts/dr_ro_job', undefined],
      ['GET', '/settings', undefined],
      ['GET', '/today', undefined],
      ['GET', '/todos', undefined],
      ['GET', '/knowledge', undefined],
      ['GET', '/knowledge/kc_ro_1/revisions', undefined],
      ['GET', '/protected-recipients', undefined],
      ['GET', '/contact-bindings', undefined],
      ['GET', '/recall-requests', undefined],
      ['POST', '/drafts', { kind: 'new', to: [], cc: [], bcc: [], subject: 'x', text: 'y' }],
      ['POST', '/todos', { title: 'offline todo' }],
    ];
    for (const [m, p, b] of blockedCases) {
      const resp = await invoke(mounted.handler, m, p, b);
      assert.equal(resp.status, 409, `${m} ${p} must return 409 in localReadOnly mode`);
      assert.equal(resp.body.error.code, 'MAIL_NOT_BOUND');
      assert.equal(resp.body.error.details.authState, 'needs-login');
    }

    // 8. account-mismatch disables localReadOnly, nulls settings, AND cannot be bypassed via startLogin -> cancel (P1-2).
    mounted.authController.markAccountMismatch();
    const bootMismatch = await invoke(mounted.handler, 'GET', '/bootstrap');
    assert.equal(bootMismatch.body.localReadOnly, false);
    assert.equal(bootMismatch.body.settings, null);
    assert.equal((await invoke(mounted.handler, 'GET', '/folders')).status, 409);

    hangAuth = true;
    await invoke(mounted.handler, 'POST', '/auth/start', {});
    const bootMismatchAuth = await invoke(mounted.handler, 'GET', '/bootstrap');
    assert.equal(bootMismatchAuth.body.localReadOnly, false, 'authorizing from account-mismatch must remain blocked');
    assert.equal((await invoke(mounted.handler, 'GET', '/folders')).status, 409);
    await invoke(mounted.handler, 'POST', '/auth/cancel', {});
    const bootMismatchCancel = await invoke(mounted.handler, 'GET', '/bootstrap');
    assert.equal(bootMismatchCancel.body.auth.state, 'unavailable');
    assert.equal(bootMismatchCancel.body.auth.reason, 'account-mismatch');
    assert.equal(bootMismatchCancel.body.localReadOnly, false);
    hangAuth = false;

    // 8b. Soft-unbound account_binding (active = 0) disables localReadOnly.
    mounted.authController.reset('initial');
    mounted.db.prepare('UPDATE account_binding SET active = 0 WHERE account_id = ?').run(accId);
    assert.equal((await invoke(mounted.handler, 'GET', '/bootstrap')).body.localReadOnly, false);
    assert.equal((await invoke(mounted.handler, 'GET', '/folders')).status, 409);
    mounted.db.prepare('UPDATE account_binding SET active = 1 WHERE account_id = ?').run(accId);

    // 9. Principal switch to unbound employee disables localReadOnly immediately (zero cross-account leak).
    mounted.authController.reset('initial');
    iamSession.current.principal.subject = 'emp-1442-b';
    activeEmail = addr('bob1442');
    const bootSwitch = await invoke(mounted.handler, 'GET', '/bootstrap');
    assert.equal(bootSwitch.body.localReadOnly, false);
    assert.equal((await invoke(mounted.handler, 'GET', '/folders')).status, 409);

    // 10. IAM loss immediately blocks every route with 401 IAM_DENIED and hides offline /availability.
    iamSession.current.principal.subject = 'emp-1442-a';
    activeEmail = addr('alice1442');
    iamSession.current.signedIn = false;
    reachable = false;
    assert.deepEqual((await invoke(mounted.handler, 'GET', '/availability?refresh=1')).body, { visible: false, reachable: false, reason: 'unreachable' });
    assert.equal((await invoke(mounted.handler, 'GET', '/folders')).status, 401);
    assert.equal((await invoke(mounted.handler, 'GET', `/messages/${encodeURIComponent(cachedMsg.id)}`)).status, 401);
  } finally {
    mounted.teardown();
  }
});
