import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';

import {
  abbreviateHomePath,
  createMailWorkspaceController,
  DEFAULT_MAIL_WORKSPACE_TITLE,
  resolveDefaultMailWorkspaceDirectory,
} from '../../src/domain/mail-workspace.mjs';
import { upsertBriefingSchedule } from '../../src/domain/briefing-schedule.mjs';
import { getSettings, updateSettings } from '../../src/domain/settings.mjs';
import { apply } from '../../src/index.mjs';
import { closeMailDatabase, ensureAccountBinding, openMailDatabase } from '../../src/store/sqlite.mjs';

const addr = (local, domain = 'corp.example') => `${local}@${domain}`;

function makeFakeWorkspaceRegistry() {
  const workspaces = new Map();
  const environments = new Map();
  let wsSeq = 0;
  let envSeq = 0;
  let createCalls = 0;
  let setResourcesCalls = [];

  return {
    get createCalls() { return createCalls; },
    get setResourcesCalls() { return setResourcesCalls; },
    environments: {
      mainDirectory(envId) {
        const env = environments.get(envId);
        if (!env) throw new Error(`unknown env ${envId}`);
        return env.resources[0].path;
      },
      async setResources(envId, resources) {
        const env = environments.get(envId);
        if (!env) throw new Error(`unknown env ${envId}`);
        setResourcesCalls.push({ envId, resources });
        env.resources = resources.map((r) => ({ ...r }));
        return { ...env };
      },
    },
    get(id) {
      return workspaces.get(id);
    },
    list() {
      return [...workspaces.values()];
    },
    async findByMainDirectory(dir) {
      return [...workspaces.values()].filter((ws) => environments.get(ws.defaultEnvironmentId)?.resources[0]?.path === dir);
    },
    async create(dir, title) {
      createCalls += 1;
      await new Promise((r) => setTimeout(r, 10));
      wsSeq += 1;
      envSeq += 1;
      const wsId = `ws_${wsSeq}`;
      const envId = `env_${envSeq}`;
      environments.set(envId, { id: envId, resources: [{ kind: 'dir', path: dir }] });
      const ws = {
        id: wsId,
        defaultEnvironmentId: envId,
        title: title ?? 'default',
        setTitle(next) { this.title = next; },
      };
      workspaces.set(wsId, ws);
      return ws;
    },
    deleteByUser(id) {
      workspaces.delete(id);
    },
  };
}

function seedMessage(db, accountId, messageId, spamState = 'clean') {
  db.prepare(
    `INSERT OR IGNORE INTO mail_folder (account_id, folder_id, display_name, role, unread_count, updated_at)
     VALUES (?, 'inbox', '收件箱', 'inbox', 1, '2027-01-01T00:00:00.000Z')`,
  ).run(accountId);
  const nextSeq = (db.prepare(
    'SELECT COALESCE(MAX(ingest_seq), 0) AS max_seq FROM mail_message WHERE account_id = ?',
  ).get(accountId)?.max_seq ?? 0) + 1;
  db.prepare(
    `INSERT INTO mail_message (
       account_id, message_id, ingest_seq, server_mid, folder_id, spam_state,
       spam_source, spam_rule_version, to_json, cc_json, subject, received_at,
       raw_headers_whitelist_json, updated_at
     ) VALUES (?, ?, ?, ?, 'inbox', ?, 'folder_role', 'v1', '[]', '[]', '主题示例', '2027-01-01T00:00:00.000Z', '{}', '2027-01-01T00:00:00.000Z')`,
  ).run(accountId, messageId, nextSeq, `mid_${messageId}`, spamState);
}

async function invokeApi(handler, { method = 'GET', url, body = undefined, headers = {} }) {
  const req = new PassThrough();
  req.method = method;
  req.url = url;
  req.headers = {
    host: '127.0.0.1:3000',
    origin: 'http://127.0.0.1:3000',
    ...(method !== 'GET' && method !== 'HEAD' ? { 'content-type': 'application/json', 'x-heluo-mail': '1' } : {}),
    ...headers,
  };
  let status = 200;
  let resBody = '';
  const res = {
    writeHead(s) { status = s; },
    setHeader() {},
    end(chunk) { if (chunk) resBody += String(chunk); },
  };
  const promise = handler(req, res);
  if (body !== undefined) {
    req.end(JSON.stringify(body));
  } else {
    req.end();
  }
  await promise;
  return { status, body: resBody ? JSON.parse(resBody) : {} };
}

test('resolveDefaultMailWorkspaceDirectory and abbreviateHomePath work across macOS/Linux/Windows', () => {
  const macHome = ['', 'Users', 'alice'].join('/');
  const winHome = ['C:', 'Users', 'alice'].join('\\');
  const linuxHome = ['', 'home', 'bob'].join('/');
  assert.equal(
    resolveDefaultMailWorkspaceDirectory({ homeDir: macHome, platform: 'darwin' }),
    `${macHome}/Documents/xiaoyuan-work/xiaoyuan-mail-ws`,
  );
  assert.equal(
    resolveDefaultMailWorkspaceDirectory({ homeDir: winHome, platform: 'win32' }),
    `${winHome}\\Documents\\xiaoyuan-work\\xiaoyuan-mail-ws`,
  );
  assert.equal(
    resolveDefaultMailWorkspaceDirectory({ documentsDirectory: '/data/MyDocs', homeDir: linuxHome, platform: 'linux' }),
    '/data/MyDocs/xiaoyuan-work/xiaoyuan-mail-ws',
  );
  assert.equal(
    abbreviateHomePath(`${macHome}/Documents/xiaoyuan-work/xiaoyuan-mail-ws`, macHome, 'darwin'),
    '~/Documents/xiaoyuan-work/xiaoyuan-mail-ws',
  );
  assert.throws(() => resolveDefaultMailWorkspaceDirectory({ documentsDirectory: 'relative/docs', platform: 'linux' }));
});

test('mail-workspace controller: P12 lazy read, P6 single-flight, rename preservation, user deletion recovery, directory update, open guard', async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'fmail-ws-'));
  const altDir = join(tempRoot, 'custom-dir');
  const db = openMailDatabase(':memory:');
  try {
    ensureAccountBinding(db, {
      accountId: 'acc_ws',
      employeeScope: 'iss:emp1',
      mailboxEmail: addr('alice'),
      nowIso: '2027-01-01T00:00:00.000Z',
    });
    const registry = makeFakeWorkspaceRegistry();
    const openedDirs = [];
    const docsDir = join(tempRoot, 'Documents');
    const controller = createMailWorkspaceController({
      db,
      getWorkspaceRegistry: () => registry,
      resolveDocumentsDir: () => docsDir,
      homeDir: tempRoot,
      platform: process.platform,
      openDirectory: async (dir) => { openedDirs.push(dir); },
      clock: () => Date.parse('2027-01-01T01:00:00.000Z'),
    });

    // Passive read creates nothing.
    const initial = await controller.getWorkspaceStatus({ accountId: 'acc_ws', autoCreate: false });
    assert.equal(initial.status, 'uninitialized');
    assert.equal(initial.title, DEFAULT_MAIL_WORKSPACE_TITLE);
    assert.equal(registry.createCalls, 0);

    // Concurrent ensure creates exactly ONE workspace (P6).
    const [r1, r2, r3] = await Promise.all([
      controller.getWorkspaceStatus({ accountId: 'acc_ws', autoCreate: true }),
      controller.getWorkspaceStatus({ accountId: 'acc_ws', autoCreate: true }),
      controller.getWorkspaceStatus({ accountId: 'acc_ws', autoCreate: true }),
    ]);
    assert.equal(registry.createCalls, 1);
    assert.equal(r1.status, 'ready');
    assert.equal(r1.workspaceId, r2.workspaceId);
    assert.equal(r2.workspaceId, r3.workspaceId);
    assert.equal(r1.directoryAvailable, true);

    // User rename is preserved verbatim.
    registry.get(r1.workspaceId).setTitle('我的邮件工作空间');
    const afterRename = await controller.getWorkspaceStatus({ accountId: 'acc_ws', autoCreate: true });
    assert.equal(afterRename.title, '我的邮件工作空间');

    // Open directory opens the exact real bound path.
    const openRes = await controller.openWorkspaceDirectory({ accountId: 'acc_ws' });
    assert.equal(openRes.ok, true);
    assert.equal(openedDirs.length, 1);
    assert.equal(openedDirs[0], realpathSync(r1.directory));

    // Updating directory rejects relative or missing path, then accepts real directory via environments.setResources.
    await assert.rejects(() => controller.updateWorkspaceDirectory({ accountId: 'acc_ws', directory: 'rel/path' }));
    await assert.rejects(() => controller.updateWorkspaceDirectory({ accountId: 'acc_ws', directory: altDir }));
    const { mkdirSync } = await import('node:fs');
    mkdirSync(altDir, { recursive: true });
    const updated = await controller.updateWorkspaceDirectory({ accountId: 'acc_ws', directory: altDir });
    assert.equal(updated.directory, realpathSync(altDir));
    assert.equal(registry.setResourcesCalls.length, 1);

    // User deletion transitions to deleted_by_user and autoCreate NEVER silently recreates.
    registry.deleteByUser(r1.workspaceId);
    const deleted1 = await controller.getWorkspaceStatus({ accountId: 'acc_ws', autoCreate: true });
    assert.equal(deleted1.status, 'deleted_by_user');
    assert.equal(registry.createCalls, 1);

    // Explicit recreate recovers and binds again.
    const recreated = await controller.recreateWorkspace({ accountId: 'acc_ws' });
    assert.equal(recreated.status, 'ready');
    assert.equal(registry.createCalls, 2);

    // Message-session links enforce clean message & account isolation.
    seedMessage(db, 'acc_ws', 'm_clean', 'clean');
    seedMessage(db, 'acc_ws', 'm_spam', 'spam');
    assert.throws(() => controller.upsertMessageSessionLink({
      accountId: 'acc_ws',
      messageId: 'm_spam',
      sessionId: 'sid_spam',
      workspaceId: recreated.workspaceId,
    }));
    controller.upsertMessageSessionLink({
      accountId: 'acc_ws',
      messageId: 'm_clean',
      sessionId: 'sid_1',
      workspaceId: recreated.workspaceId,
      subjectSnapshot: 'Q4 评审',
    });
    assert.equal(controller.getMessageSessionLink({ accountId: 'acc_ws', messageId: 'm_clean' })?.sessionId, 'sid_1');
    assert.equal(controller.deleteMessageSessionLink({ accountId: 'acc_ws', messageId: 'm_clean' }).deleted, true);
    assert.equal(controller.getMessageSessionLink({ accountId: 'acc_ws', messageId: 'm_clean' }), null);
  } finally {
    closeMailDatabase(db);
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('briefing-schedule passes target.create.workspaceId and settings persists embeddedChatEnabled', async () => {
  const db = openMailDatabase(':memory:');
  try {
    ensureAccountBinding(db, {
      accountId: 'acc_sched',
      employeeScope: 'iss:emp2',
      mailboxEmail: addr('bob'),
      nowIso: '2027-01-01T00:00:00.000Z',
    });
    assert.equal(getSettings(db, 'acc_sched').embeddedChatEnabled, true);
    const updated = updateSettings(db, { accountId: 'acc_sched', patch: { embeddedChatEnabled: false } });
    assert.equal(updated.embeddedChatEnabled, false);
    assert.equal(getSettings(db, 'acc_sched').embeddedChatEnabled, false);
    assert.throws(() => updateSettings(db, { accountId: 'acc_sched', patch: { embeddedChatEnabled: 'yes' } }));

    const createdRequests = [];
    const schedule = {
      async create(req) {
        createdRequests.push(req);
        return { id: 'sch_1', title: req.title, prompt: req.prompt, timing: req.timing, target: req.target, status: 'active', updatedAt: '2027-01-01T00:00:00.000Z' };
      },
      async list() { return { items: [], total: 0 }; },
      async view() { return { code: 'schedule_not_found' }; },
      async edit(req) { return req; },
      async run() { return { ok: true }; },
    };

    const res = await upsertBriefingSchedule({
      schedule,
      db,
      accountId: 'acc_sched',
      input: { kind: 'daily', time: '09:00', active: true },
      workspaceId: 'ws_mail_99',
      clock: () => Date.parse('2027-01-01T00:00:00.000Z'),
    });
    assert.deepEqual(createdRequests[0].target, { kind: 'new_once', create: { workspaceId: 'ws_mail_99' } });
    assert.equal(res.task.workspaceId, 'ws_mail_99');
  } finally {
    closeMailDatabase(db);
  }
});

test('Host apply() does not create workspace eagerly (P12) and /workspace* routes enforce IAM, CSRF, and strict keys', async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'fmail-ws-api-'));
  const registry = makeFakeWorkspaceRegistry();
  const iam = {
    getSession: () => ({
      status: 'ready',
      signedIn: true,
      accessExpiresAt: Date.now() + 600_000,
      principal: { issuer: 'https://iam.corp.example', subject: 'emp-1' },
    }),
    getIdentityProfile: () => ({ email: addr('alice'), workNo: '0421' }),
    resolveIdentityProfile: async () => ({ email: addr('alice'), workNo: '0421' }),
    watch() { return (async function* () {})(); },
  };
  const connection = { admit: () => ({ peer: { principal: { kind: 'owner' } } }) };
  const fakeTransport = {
    capabilities: { available: true, supportsFolderRole: true },
    async ping() { return { status: 'alive' }; },
  };
  const ctx = {
    get: (name) => (name === 'iam' ? iam : name === 'connection' ? connection : name === 'workspaceRegistry' ? registry : null),
    inject(deps, cb) {
      if (deps.includes('connection') && deps.includes('connection:authentication')) {
        return cb({ connection, 'connection:authentication': {} });
      }
      if (deps.includes('iam')) return cb({ iam });
      if (deps.includes('workspaceRegistry')) return cb({ workspaceRegistry: registry });
      return undefined;
    },
    effect() {},
  };

  const instance = apply(ctx, {
    dbPath: ':memory:',
    mail: { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' },
    transport: fakeTransport,
    workspaceRegistry: registry,
    resolveDocumentsDir: () => join(tempRoot, 'Documents'),
    homeDir: tempRoot,
    openWorkspaceDirectory: async () => {},
  });
  try {
    // P12: apply() must NEVER create workspace eagerly.
    assert.equal(registry.createCalls, 0);

    // Connect account.
    instance.authController.markConnected('2027-01-01T00:00:00.000Z');

    // Reject missing CSRF header on POST.
    const noCsrf = await invokeApi(instance.handler, {
      method: 'POST',
      url: '/mail/v1/workspace/ensure',
      body: {},
      headers: { 'x-heluo-mail': '' },
    });
    assert.equal(noCsrf.status, 403);

    // Reject unexpected body keys (e.g. client-injected path on open-directory).
    const badKey = await invokeApi(instance.handler, {
      method: 'POST',
      url: '/mail/v1/workspace/open-directory',
      body: { path: '/etc' },
    });
    assert.equal(badKey.status, 400);

    // GET /workspace is strictly read-only.
    const get1 = await invokeApi(instance.handler, { method: 'GET', url: '/mail/v1/workspace' });
    assert.equal(get1.status, 200);
    assert.equal(get1.body.status, 'uninitialized');
    assert.equal(registry.createCalls, 0);

    // POST /workspace/ensure creates lazily.
    const ens = await invokeApi(instance.handler, { method: 'POST', url: '/mail/v1/workspace/ensure', body: {} });
    assert.equal(ens.status, 200);
    assert.equal(ens.body.status, 'ready');
    assert.equal(registry.createCalls, 1);

    // GET /bootstrap reports supportsMailWorkspace.
    const boot = await invokeApi(instance.handler, { method: 'GET', url: '/mail/v1/bootstrap' });
    assert.equal(boot.status, 200);
    assert.equal(boot.body.capabilities.supportsMailWorkspace, true);
  } finally {
    instance.teardown();
    rmSync(tempRoot, { recursive: true, force: true });
  }
});
