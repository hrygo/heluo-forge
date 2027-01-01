import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import {
  assertGeometryAndElevation,
  assertLiveDswTokens,
  assertZeroBareColors,
} from '@heluo/forge-ui/testing';

import { runAndPersistBriefing } from '../../src/domain/briefing-prep.mjs';
import { apply } from '../../src/index.mjs';
import { resolveLiveIamAccount } from '../../src/identity.mjs';
import { registerMailSkill } from '../../src/skill.mjs';
import { MAIL_TOOL_NAMES } from '../../src/tools.mjs';
import { createFakeTransport } from '../../src/transport/fake.mjs';

const PKG_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const CLIENT_FILE = join(PKG_ROOT, 'lib/client.js');
const RULE_VER = `sha256:${createHash('sha256').update('tool-rules').digest('hex')}`;
const addr = (local, domain = 'corp.example') => `${local}@${domain}`;

const ALLOWED_SCHEMA_KEYS = new Set([
  'type', 'oneOf', 'properties', 'required', 'additionalProperties',
  'items', 'enum', 'const', 'description', 'title', 'default', 'examples',
]);

function assertSubsetSchema(node, label) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return;
  for (const key of Object.keys(node)) {
    assert.ok(ALLOWED_SCHEMA_KEYS.has(key), `${label} uses unsupported schema keyword "${key}"`);
  }
  if (node.properties && typeof node.properties === 'object') {
    for (const [prop, child] of Object.entries(node.properties)) {
      assertSubsetSchema(child, `${label}.properties.${prop}`);
    }
  }
  if (node.items) assertSubsetSchema(node.items, `${label}.items`);
}

function createHostHarness({ iamSession, email = addr('alice'), policyState = 'verified', hardRule = false, confirmRule = false } = {}) {
  const registeredTools = new Map();
  let toolDisposed = 0;
  let skillRegistered = 0;
  let skillDisposed = 0;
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
    scanContent: () => ({
      schema: 'heluo.policy.content-scan.v1',
      state: policyState,
      ruleSetVersion: RULE_VER,
      maxPayloadBytes: 262144,
      findings: [],
      hard: hardRule ? [{ ruleId: 'secret-hard' }] : [],
      confirm: confirmRule ? [{ ruleId: 'pii-confirm', excerpt: '138****' }] : [],
      soft: [],
      skipped: [],
      truncated: false,
    }),
  };
  const tools = {
    register(def) {
      registeredTools.set(def.name, def);
      return () => {
        toolDisposed += 1;
        registeredTools.delete(def.name);
      };
    },
  };
  const skills = {
    registerProvider(factory) {
      skillRegistered += 1;
      factory();
      return () => { skillDisposed += 1; };
    },
  };
  const scope = { iam, policy, tools, skills };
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
  const cleanups = [];
  return {
    ctx,
    registeredTools,
    stats: () => ({ toolDisposed, skillRegistered, skillDisposed }),
    cleanup: () => { for (const c of cleanups.splice(0).reverse()) c(); },
  };
}

test('registers exact 2 consolidated read-only tools with strict DSH JSON schema subset and bundled skill lifecycle', () => {
  const iamSession = {
    current: {
      status: 'ready',
      signedIn: true,
      accessExpiresAt: Date.now() + 600_000,
      principal: { issuer: 'https://iam.corp.example', subject: 'emp-tool-1' },
    },
  };
  const harness = createHostHarness({ iamSession });
  const mounted = apply(harness.ctx, {
    dbPath: ':memory:',
    mail: { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' },
    transport: createFakeTransport(),
  });
  try {
    assert.equal(harness.registeredTools.size, 2);
    assert.deepEqual([...harness.registeredTools.keys()].sort(), [...MAIL_TOOL_NAMES].sort());
    for (const forbidden of ['send', 'delete', 'recall', 'approve', 'write', 'draft']) {
      assert.ok(![...harness.registeredTools.keys()].some((n) => n.includes(forbidden)), `unexpected mutating tool containing ${forbidden}`);
    }
    for (const def of harness.registeredTools.values()) {
      assert.equal(typeof def.output?.render, 'function');
      assert.equal(typeof def.output?.presentationMeta, 'function');
      assertSubsetSchema(def.parameters, `${def.name}.parameters`);
      assertSubsetSchema(def.output.schema, `${def.name}.output.schema`);
    }
    assert.equal(harness.stats().skillRegistered, 1);

    // Idempotent skill registration on same service instance.
    const h1 = registerMailSkill(harness.ctx.get('skills'));
    const h2 = registerMailSkill(harness.ctx.get('skills'));
    assert.equal(h1, h2);
    h1.dispose();
  } finally {
    mounted.teardown();
  }
  assert.equal(harness.registeredTools.size, 0);
  assert.ok(harness.stats().toolDisposed >= 2);
});

test('zero-prerequisite chat onboarding: unauthenticated tool calls emit mail-auth-required with IAM-matched email', async () => {
  const iamSession = {
    current: {
      status: 'ready',
      signedIn: true,
      accessExpiresAt: Date.now() + 600_000,
      principal: { issuer: 'https://iam.corp.example', subject: 'emp-onboard-1' },
    },
  };
  const harness = createHostHarness({ iamSession });
  const transport = createFakeTransport();
  const mounted = apply(harness.ctx, {
    dbPath: ':memory:',
    mail: { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' },
    transport,
  });
  try {
    for (const view of ['status', 'today', 'search']) {
      const def = harness.registeredTools.get('forge_mail_query');
      const val = await def.execute({ view });
      assert.equal(val.ok, false);
      assert.equal(val.status, 'needs_user_action');
      assert.equal(val.code, 'MAIL_NOT_LOGGED_IN');
      assert.equal(val.email, addr('alice'));
      assert.equal(val.canStartAuth, true);
      const meta = def.output.presentationMeta({ view }, val);
      assert.equal(meta.kind, 'mail-auth-required');
      assert.equal(meta.code, 'MAIL_NOT_LOGGED_IN');
      assert.equal(meta.email, addr('alice'));
      assert.equal(meta.webmailHost, 'mail.corp.example');
      assert.equal(meta.canStartAuth, true);
    }

    // Session expired maps precisely.
    mounted.authController.markSessionExpired();
    const expiredVal = await harness.registeredTools.get('forge_mail_query').execute({ view: 'status' });
    assert.equal(expiredVal.code, 'SESSION_EXPIRED');
    assert.equal(harness.registeredTools.get('forge_mail_query').output.presentationMeta({ view: 'status' }, expiredVal).code, 'SESSION_EXPIRED');

    // Account mismatch maps precisely.
    mounted.authController.markAccountMismatch();
    const mismatchVal = await harness.registeredTools.get('forge_mail_query').execute({ view: 'status' });
    assert.equal(mismatchVal.code, 'MAIL_ACCOUNT_MISMATCH');

    // IAM signed out fails closed.
    iamSession.current = { status: 'signed-out', signedIn: false };
    const deniedVal = await harness.registeredTools.get('forge_mail_query').execute({ view: 'status' });
    assert.equal(deniedVal.ok, false);
    assert.equal(deniedVal.code, 'IAM_DENIED');
  } finally {
    mounted.teardown();
  }
});

test('forge_mail_read_context enforces ContextEgressGate fail-closed on spam, DLP hard/confirm, and unavailable policy', async () => {
  const iamSession = {
    current: {
      status: 'ready',
      signedIn: true,
      accessExpiresAt: Date.now() + 600_000,
      principal: { issuer: 'https://iam.corp.example', subject: 'emp-egress-1' },
    },
  };
  for (const [label, opts, spamState, expectedCode] of [
    ['spam message', {}, 'spam', 'INVALID_INPUT'],
    ['unknown message', {}, 'unknown', 'INVALID_INPUT'],
    ['hard DLP', { hardRule: true }, 'clean', 'DLP_BLOCKED'],
    ['confirm DLP', { confirmRule: true }, 'clean', 'DLP_CONFIRM_REQUIRED'],
    ['policy unavailable', { policyState: 'unavailable' }, 'clean', 'SAFETY_UNAVAILABLE'],
  ]) {
    const harness = createHostHarness({ iamSession, ...opts });
    const transport = createFakeTransport();
    transport.startInteractiveAuth = async () => ({ ok: true, verifiedAt: '2026-12-28T08:00:00.000Z' });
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
      await harness.registeredTools.get('forge_mail_query').execute({ view: 'status' });
      const targetAcctId = identity.accountId;
      mounted.db.prepare(
        `INSERT OR IGNORE INTO mail_folder (account_id, folder_id, display_name, role, unread_count, updated_at)
         VALUES (?, 'inbox', '收件箱', 'inbox', 0, '2026-12-28T08:00:00.000Z')`,
      ).run(targetAcctId);
      mounted.db.prepare(
        `INSERT INTO mail_message (
           account_id, message_id, ingest_seq, server_mid, folder_id, spam_state, spam_source,
           spam_rule_version, to_json, cc_json, subject, received_at, body_text, raw_headers_whitelist_json, updated_at
         ) VALUES (?, 'm_eg', 1, 'sm_eg', 'inbox', ?, 'folder_role', 'v1', '[]', '[]', 'Sub', '2026-12-28T08:00:00.000Z', 'Sensitive text', '{}', '2026-12-28T08:00:00.000Z')`,
      ).run(targetAcctId, spamState);
      const res = await harness.registeredTools.get('forge_mail_read_context').execute({ messageId: 'm_eg' });
      assert.equal(res.ok, false, label);
      assert.equal(res.code, expectedCode, label);
      assert.equal(String(res.message ?? '').includes('fail-closed'), false, `${label}: user-facing message must avoid internal jargon`);
      const readMeta = harness.registeredTools.get('forge_mail_read_context').output.presentationMeta({ messageId: 'm_eg' }, res);
      if (expectedCode === 'DLP_CONFIRM_REQUIRED') {
        assert.equal(readMeta.kind, 'mail-dlp-confirm');
        assert.equal(readMeta.messageId, 'm_eg');
        assert.equal(readMeta.folderId, 'inbox');
        assert.equal(JSON.stringify(readMeta).includes('Sensitive text'), false);
      } else {
        assert.equal(readMeta.kind, 'mail-error');
      }

      // EGM-B02: forge_mail_query(view=search) fails closed on unavailable policy and never leaks body_text excerpts or DLP-blocked snippets.
      const searchRes = await harness.registeredTools.get('forge_mail_query').execute({ view: 'search', q: 'Sub', scope: 'mail' });
      if (expectedCode === 'SAFETY_UNAVAILABLE') {
        assert.equal(searchRes.ok, false, label);
        assert.equal(searchRes.code, 'SAFETY_UNAVAILABLE', label);
      } else {
        assert.equal(searchRes.ok, true, label);
        const hit = (searchRes.mail ?? []).find((m) => m.id === 'm_eg');
        if (hit) {
          assert.equal('excerpt' in hit, false, label);
          assert.equal(JSON.stringify(searchRes).includes('Sensitive text'), false, label);
        }
      }
      const sensitiveQueryRes = await harness.registeredTools.get('forge_mail_query').execute({ view: 'search', q: 'Sensitive', scope: 'mail' });
      assert.equal(JSON.stringify(sensitiveQueryRes).includes('Sensitive text'), false, label);
    } finally {
      mounted.teardown();
    }
  }
});

test('MailAuthOnboardingCard renders zero network requests, supports one-click login and draft-only continuation, and MailChatCards aggregate cleanly', async () => {
  let startAuthCalls = 0;
  let handoffCalls = [];
  let fetchCalls = 0;
  let snap = {
    initialized: true,
    iamDenied: false,
    offline: false,
    bootstrap: {
      bound: false,
      auth: { state: 'needs-login', email: addr('alice'), reason: 'initial', lastVerifiedAt: null },
      transport: { available: true },
      capabilities: { supportsFolderRole: true, supportsSentLookup: true, supportsOab: false },
      settings: null,
      sync: { inFlight: false },
    },
    statusMessage: '',
  };
  const store = {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    refreshBootstrap: async () => null,
    startAuth: async () => { startAuthCalls += 1; },
    cancelAuth: async () => {},
    announce: () => {},
    setOffline: () => {},
    openMailPanel: () => true,
    requestNavigation: () => {},
    handoffToChatDraft: async (text) => { handoffCalls.push(text); return 'draft'; },
    apiFetch: async () => { fetchCalls += 1; return { ok: false, status: 500, code: 'ERR' }; },
  };

  let captured = null;
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    Fragment: Symbol.for('react.fragment'),
    forwardRef: (r) => r,
    useState: (i) => [typeof i === 'function' ? i() : i, () => {}],
    useRef: (i) => ({ current: i }),
    useEffect: () => {},
    useLayoutEffect: () => {},
    useCallback: (f) => f,
    useMemo: (f) => f(),
    useId: () => 'fmail-onb-id',
  };
  const sandbox = {
    window: { setTimeout: () => 1, clearTimeout: () => {}, setInterval: () => 1, clearInterval: () => {}, addEventListener() {}, removeEventListener() {}, __ModuleLoader__: { load(d) { captured = d; } } },
    document: { hidden: false, addEventListener() {}, removeEventListener() {} },
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
  };
  vm.runInNewContext(readFileSync(CLIENT_FILE, 'utf8'), sandbox, { filename: CLIENT_FILE });
  const exported = captured.factory((n) => {
    if (n === 'react') return react;
    throw new Error(`unexpected import: ${n}`);
  });

  // 1) Turn aggregator only consumes mail-auth-required meta.
  const turnDef = exported.mailAuthTurnDefinition;
  const startState = turnDef.start({}, {
    event: {
      type: 'tool/result',
      data: { turn: 3, meta: { kind: 'mail-auth-required', code: 'MAIL_NOT_LOGGED_IN', reason: 'initial', email: addr('alice'), webmailHost: 'mail.corp.example', canStartAuth: true } },
    },
  });
  const ignoredState = turnDef.update({ state: startState }, {
    event: { type: 'tool/result', data: { turn: 3, meta: { kind: 'other', code: 'MAIL_NOT_LOGGED_IN' } } },
  });
  assert.equal(ignoredState.auth.code, 'MAIL_NOT_LOGGED_IN');
  const loc = turnDef.buildLocationData({ state: ignoredState }, 'turn', null);
  assert.equal(loc.key, 'forge-mail-auth');
  assert.equal(loc.value.auth.email, addr('alice'));

  // 2) Render onboarding card: zero apiFetch calls; click triggers startAuth.
  const unauthCard = exported.MailAuthOnboardingCard({ store, meta: loc.value.auth, showActionButton: true });
  assert.equal(fetchCalls, 0);
  const actionsDiv = unauthCard.children.find((c) => c?.props?.className === 'fmail-auth-actions');
  await actionsDiv.children[0].props.onClick();
  assert.equal(startAuthCalls, 1);

  // 3) Connected state offers draft-only continuation button.
  snap = { ...snap, bootstrap: { ...snap.bootstrap, bound: true, auth: { state: 'connected', email: addr('alice'), lastVerifiedAt: '2026-12-28T08:00:00.000Z' } } };
  const connCard = exported.MailAuthOnboardingCard({ store, meta: loc.value.auth, showActionButton: true });
  const connActions = connCard.children.find((c) => c?.props?.className === 'fmail-auth-actions');
  await connActions.children[0].props.onClick();
  assert.equal(handoffCalls.length, 1);
  assert.ok(handoffCalls[0].includes('继续刚才的邮件查询'));

  // 4) MailToolViewCard respects showLoginButton=false when turnTail already owns the button.
  const inlineDedup = exported.MailToolViewCard({ store, phase: 'result', block: { meta: loc.value.auth }, showLoginButton: false });
  assert.equal(inlineDedup.props.showActionButton, false);

  // 5) MailToolViewCard renders MailDlpConfirmCard (never null) for mail-dlp-confirm meta.
  const dlpCard = exported.MailToolViewCard({
    store,
    phase: 'result',
    block: {
      meta: {
        kind: 'mail-dlp-confirm',
        code: 'DLP_CONFIRM_REQUIRED',
        messageId: 'm_dlp_1',
        folderId: 'inbox',
        subject: '敏感材料核对',
        message: '邮件正文命中敏感内容确认规则，请前往小原邮件工作台确认后再交接分析。',
      },
    },
  });
  assert.ok(dlpCard);
  assert.equal(dlpCard.props['data-testid'], 'fmail-dlp-confirm-card');
});

test('chat-cards.css satisfies live DSH token, bare color, and geometry/elevation guards', () => {
  const css = readFileSync(join(PKG_ROOT, 'src/ui/styles/chat-cards.css'), 'utf8');
  assertLiveDswTokens(css);
  assertZeroBareColors(css);
  assertGeometryAndElevation(css);
});

test('enriched tools return commitments, replied flags, entities, senderDomain, briefingInsight, waiting todos, and optional templates', async () => {
  const iamSession = {
    current: {
      status: 'ready',
      signedIn: true,
      accessExpiresAt: Date.now() + 600_000,
      principal: { issuer: 'https://iam.corp.example', subject: 'emp-enrich-1' },
    },
  };
  const harness = createHostHarness({ iamSession });
  const transport = createFakeTransport();
  transport.startInteractiveAuth = async () => ({ ok: true, verifiedAt: '2026-12-29T00:00:00.000Z' });
  const mounted = apply(harness.ctx, {
    dbPath: ':memory:',
    mail: { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' },
    transport,
    devopsWorkbench: { async getRequirements() { return { items: [] }; } },
  });
  try {
    const identity = resolveLiveIamAccount({
      iam: harness.ctx.get('iam'),
      mailConfig: { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' },
    });
    await mounted.authController.startLogin(identity);
    await new Promise((r) => setTimeout(r, 20));
    const status0 = await harness.registeredTools.get('forge_mail_query').execute({ view: 'status' });
    assert.equal(status0.ok, true);
    assert.equal(status0.peers.dop, true);
    assert.equal(status0.peers.gitee, false);
    assert.equal(status0.counts.outstandingCommitments, 0);

    const acct = identity.accountId;
    mounted.db.prepare(
      `INSERT OR IGNORE INTO mail_folder (account_id, folder_id, display_name, role, unread_count, updated_at)
       VALUES (?, 'inbox', '收件箱', 'inbox', 3, '2026-12-29T00:00:00.000Z'),
              (?, 'sent', '已发送', 'sent', 0, '2026-12-29T00:00:00.000Z')`,
    ).run(acct, acct);
    mounted.db.prepare(
      `INSERT INTO mail_message (
         account_id, message_id, ingest_seq, server_mid, folder_id, direction, thread_id,
         spam_state, spam_source, spam_rule_version, from_addr, from_name, to_json, cc_json,
         subject, snippet, body_text, received_at, is_read, raw_headers_whitelist_json, updated_at
       ) VALUES
         (?, 'm_ctx', 1, 'sm_ctx', 'inbox', 'inbound', 'th_ctx', 'clean', 'folder_role', 'v1', ?, 'Boss', '[]', '[]', '需求 REQ-2026-7777', 'snippet', '参考 team/demo#12', '2026-12-29T00:00:00.000Z', 0, '{}', '2026-12-29T00:00:00.000Z'),
         (?, 'm_out_unread', 2, 'sm_out_unread', 'sent', 'outbound', 'th_out', 'clean', 'folder_role', 'v1', ?, 'Alice', '[]', '[]', '已发回执', 'out', 'outbound body', '2026-12-29T00:05:00.000Z', 0, '{}', '2026-12-29T00:05:00.000Z')`,
    ).run(acct, addr('boss'), acct, addr('alice'));

    const statusSynced = await harness.registeredTools.get('forge_mail_query').execute({ view: 'status' });
    assert.equal(statusSynced.ok, true);
    assert.equal(statusSynced.counts.inboxUnread, 3, 'forge_mail_query(view=status) must follow authoritative inbox unread count');
    assert.equal(statusSynced.counts.unreadClean, 3, 'unread outbound mail must not inflate unreadClean');
    assert.equal(statusSynced.counts.unreadSource, 'folder');

    const ctxRes = await harness.registeredTools.get('forge_mail_read_context').execute({ messageId: 'm_ctx' });
    assert.equal(ctxRes.ok, true);
    assert.equal(ctxRes.replied, false);
    assert.equal(ctxRes.entities.length, 2);
    assert.equal(ctxRes.senderDomain.scope, 'internal');
    assert.equal(ctxRes.senderDomain.label, '企业内部');
    assert.equal(ctxRes.bodyHydrated, true);
    assert.equal(ctxRes.snippetOnly, false);

    // P0-2 external domain check + P0-3 hydration check (hydrated online vs offline snippetOnly)
    mounted.db.prepare(
      `INSERT INTO mail_message (
         account_id, message_id, ingest_seq, server_mid, folder_id, direction, thread_id,
         spam_state, spam_source, spam_rule_version, from_addr, from_name, to_json, cc_json,
         subject, snippet, body_text, received_at, is_read, raw_headers_whitelist_json, updated_at
       ) VALUES (?, 'm_ext_snip', 3, 'sm_ext', 'inbox', 'inbound', 'th_ext', 'clean', 'folder_role', 'v1', ?, 'Vendor', '[]', '[]', '外部报价', '仅有预览摘要', NULL, '2026-12-29T00:10:00.000Z', 0, '{}', '2026-12-29T00:10:00.000Z')`,
    ).run(acct, addr('vendor', 'external.example'));
    mounted.setTransport({
      capabilities: { available: true },
      async readMessage() {
        throw new Error('NETWORK_OFFLINE');
      },
    });
    const offlineCtx = await harness.registeredTools.get('forge_mail_read_context').execute({ messageId: 'm_ext_snip' });
    assert.equal(offlineCtx.ok, true);
    assert.equal(offlineCtx.senderDomain.scope, 'external');
    assert.equal(offlineCtx.senderDomain.label, '外部邮件');
    assert.equal(offlineCtx.bodyHydrated, false);
    assert.equal(offlineCtx.snippetOnly, true);

    mounted.setTransport({
      capabilities: { available: true },
      async readMessage({ serverMid }) {
        if (serverMid === 'sm_ext') {
          return { bodyText: '已水合完整外部报价正文内容', bodyHtml: null, attachments: [] };
        }
        return null;
      },
    });
    const hydratedCtx = await harness.registeredTools.get('forge_mail_read_context').execute({ messageId: 'm_ext_snip' });
    assert.equal(hydratedCtx.ok, true);
    assert.equal(hydratedCtx.bodyHydrated, true);
    assert.equal(hydratedCtx.snippetOnly, false);
    assert.ok(hydratedCtx.text.includes('已水合完整外部报价正文内容'));

    const todayRes = await harness.registeredTools.get('forge_mail_query').execute({ view: 'today' });
    assert.equal(todayRes.ok, true);
    assert.equal(typeof todayRes.viewCounts.today, 'number');
    const todayMeta = harness.registeredTools.get('forge_mail_query').output.presentationMeta({ view: 'today' }, todayRes);
    assert.deepEqual(todayMeta.viewCounts, todayRes.viewCounts);
    assert.ok(Array.isArray(todayMeta.outstandingCommitments));

    const briefRes = await harness.registeredTools.get('forge_mail_query').execute({ view: 'briefing' });
    assert.equal(briefRes.ok, true);
    assert.equal(briefRes.persistedRunId, null);
    const briefMeta0 = harness.registeredTools.get('forge_mail_query').output.presentationMeta({ view: 'briefing' }, briefRes);
    assert.ok(Array.isArray(briefMeta0.signals), 'briefing presentationMeta.signals must be normalized array');

    const todosRes = await harness.registeredTools.get('forge_mail_query').execute({ view: 'todos', status: 'waiting' });
    assert.equal(todosRes.ok, true);
    assert.deepEqual(todosRes.items, []);
    const todosMeta = harness.registeredTools.get('forge_mail_query').output.presentationMeta({ view: 'todos' }, {
      ok: true,
      items: [{ id: 't_ov', title: '逾期项', status: 'open', dueDate: '2020-01-01' }],
    });
    assert.equal(todosMeta.overdueCount, 1);

    const knowRes = await harness.registeredTools.get('forge_mail_query').execute({ view: 'knowledge', includeTemplates: true });
    assert.equal(knowRes.ok, true);
    assert.equal(knowRes.templates.length, 4);
    const knowMeta = harness.registeredTools.get('forge_mail_query').output.presentationMeta({ view: 'knowledge' }, knowRes);
    assert.equal(knowMeta.templates.length, 4);

    // Wave D: read_context presentationMeta exposes folderId, peers, attachments, briefingInsight.
    const readTool = harness.registeredTools.get('forge_mail_read_context');
    const readMeta = readTool.output.presentationMeta({ messageId: 'm_ext_snip' }, hydratedCtx);
    assert.equal(readMeta.folderId, 'inbox');
    assert.deepEqual(readMeta.peers, { dop: true, gitee: false });
    assert.ok(Array.isArray(readMeta.attachments));
    assert.equal('briefingInsight' in readMeta, true);

    // Wave D: briefing with explicit sinceHours returns live window_preview even when archived batch exists.
    runAndPersistBriefing(mounted.db, { accountId: acct, sinceHours: 24 });
    const persistedRes = await harness.registeredTools.get('forge_mail_query').execute({ view: 'briefing' });
    assert.equal(persistedRes.ok, true);
    assert.ok(persistedRes.persistedRunId);
    const persistedMeta = harness.registeredTools.get('forge_mail_query').output.presentationMeta({ view: 'briefing' }, persistedRes);
    assert.ok(persistedMeta.reportDate);
    const livePreviewRes = await harness.registeredTools.get('forge_mail_query').execute({ view: 'briefing', sinceHours: 72 });
    assert.equal(livePreviewRes.ok, true);
    assert.equal(livePreviewRes.mode, 'window_preview');
    assert.equal(livePreviewRes.persistedRunId, null);
    assert.equal(livePreviewRes.batchSeq, null);
  } finally {
    mounted.teardown();
  }
});

test('Wave D: MailAuthOnboardingCard preserves default continuation prompt and honors originalQuery', async () => {
  const handoffCalls = [];
  const store = {
    getSnapshot: () => ({
      initialized: true,
      iamDenied: false,
      offline: false,
      bootstrap: {
        account: { accountId: 'acct_1', email: addr('alice') },
        bound: true,
        auth: { state: 'connected', email: addr('alice'), lastVerifiedAt: '2026-12-29T00:00:00.000Z' },
        unreadCount: 2,
        activeDraftCount: 0,
      },
      statusMessage: '',
    }),
    subscribe: () => () => {},
    startAuth: async () => {},
    cancelAuth: async () => {},
    refreshBootstrap: async () => null,
    openMailPanel: () => true,
    handoffToChatDraft: async (text) => { handoffCalls.push(text); return 'draft'; },
  };
  let captured = null;
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    Fragment: Symbol.for('react.fragment'),
    forwardRef: (r) => r,
    useState: (i) => [typeof i === 'function' ? i() : i, () => {}],
    useRef: (i) => ({ current: i }),
    useEffect: () => {},
    useLayoutEffect: () => {},
    useCallback: (f) => f,
    useMemo: (f) => f(),
    useId: () => 'fmail-onb-q',
  };
  const sandbox = {
    window: { setTimeout: () => 1, clearTimeout: () => {}, addEventListener() {}, removeEventListener() {}, __ModuleLoader__: { load(d) { captured = d; } } },
    document: { hidden: false, addEventListener() {}, removeEventListener() {} },
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
  };
  vm.runInNewContext(readFileSync(CLIENT_FILE, 'utf8'), sandbox, { filename: CLIENT_FILE });
  const exported = captured.factory((n) => {
    if (n === 'react') return react;
    throw new Error(`unexpected import: ${n}`);
  });
  const defaultCard = exported.MailAuthOnboardingCard({ store, showActionButton: true });
  await defaultCard.children.find((c) => c?.props?.className === 'fmail-auth-actions').children[0].props.onClick();
  assert.equal(handoffCalls[0], '企业邮箱已连接，请继续刚才的邮件查询。');

  const queryCard = exported.MailAuthOnboardingCard({ store, showActionButton: true, originalQuery: '帮我总结昨天的预算邮件' });
  await queryCard.children.find((c) => c?.props?.className === 'fmail-auth-actions').children[0].props.onClick();
  assert.equal(handoffCalls[1], '企业邮箱已连接，请继续处理刚才的问题：帮我总结昨天的预算邮件');
});

test('M7-04: legacy zymail conflict skips tool/skill mount, cold reference docs stay clean, and teardown disposes skill provider', async () => {
  const iamSession = {
    current: {
      status: 'ready',
      signedIn: true,
      accessExpiresAt: Date.now() + 600_000,
      principal: { issuer: 'https://iam.corp.example', subject: 'emp-legacy-1' },
    },
  };
  const harness = createHostHarness({ iamSession });
  const origGet = harness.ctx.get;
  const origInject = harness.ctx.inject;
  const connection = { admit: () => ({ peer: { principal: { kind: 'owner' } } }) };
  harness.ctx.get = (name) => {
    if (name === 'zymail') return { pluginId: 'dsh-mail' };
    if (name === 'connection') return connection;
    return origGet(name);
  };
  harness.ctx.inject = (deps, cb) => {
    if (deps.includes('connection')) {
      cb({ connection, 'connection:authentication': {} });
      return;
    }
    return origInject(deps, cb);
  };

  const conflictMounted = apply(harness.ctx, {
    dbPath: ':memory:',
    mail: { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' },
    transport: createFakeTransport(),
  });
  try {
    assert.equal(harness.registeredTools.size, 0, 'legacy zymail conflict must skip tool registration');
    assert.equal(harness.stats().skillRegistered, 0, 'legacy zymail conflict must skip skill registration');
    let statusCode = 0;
    let bodyText = '';
    const res = {
      writeHead(code) { statusCode = code; },
      setHeader() {},
      end(chunk) { bodyText += String(chunk ?? ''); },
    };
    const req = {
      method: 'GET',
      url: '/mail/v1/bootstrap',
      headers: { host: '127.0.0.1:0' },
      socket: { remoteAddress: '127.0.0.1' },
    };
    await new Promise((resolveDone) => {
      res.end = (chunk) => { bodyText += String(chunk ?? ''); resolveDone(); };
      conflictMounted.handler(req, res);
    });
    assert.equal(statusCode, 200);
    const parsed = JSON.parse(bodyText);
    assert.equal(parsed.legacyConflict?.detected, true);
    assert.equal(parsed.legacyConflict?.pluginId, 'dsh-mail');
  } finally {
    conflictMounted.teardown();
  }

  // Verify cold reference documents exist, are non-empty, and contain zero legacy channel references.
  for (const rel of ['query-and-triage.md', 'briefing-and-commitments.md', 'security-and-drafting.md']) {
    const doc = readFileSync(join(PKG_ROOT, 'skills/xiaoyuan-mail/references', rel), 'utf8');
    assert.ok(doc.trim().length > 80, `reference doc ${rel} must be non-empty`);
    assert.equal(/obsidian|lark-cli|zy-mail\s+patrol/iu.test(doc), false, `reference doc ${rel} must not contain legacy external channels`);
  }

  // Verify teardown invokes skills provider dispose callback when mounted cleanly.
  const cleanHarness = createHostHarness({ iamSession });
  const cleanMounted = apply(cleanHarness.ctx, {
    dbPath: ':memory:',
    mail: { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' },
    transport: createFakeTransport(),
  });
  assert.equal(cleanHarness.stats().skillRegistered, 1);
  assert.equal(cleanHarness.stats().skillDisposed, 0);
  cleanMounted.teardown();
  assert.equal(cleanHarness.stats().skillDisposed, 1, 'teardown must dispose registered skill provider');
});
