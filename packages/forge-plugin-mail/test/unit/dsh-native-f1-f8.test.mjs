import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { apply } from '../../src/index.mjs';
import { resolveLiveIamAccount } from '../../src/identity.mjs';
import { ensureAccountBinding, openMailDatabase } from '../../src/store/sqlite.mjs';
import { buildMailTools, MAIL_TOOL_NAMES } from '../../src/tools.mjs';
import { isAbortError, validateJsonSchemaValue } from '../../src/tool-schema-validator.mjs';
import { createFakeTransport } from '../../src/transport/fake.mjs';

const PKG_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const CLIENT_FILE = join(PKG_ROOT, 'lib/client.js');
const addr = (local, domain = 'corp.example') => [local, domain].join('@');
const MAIL_CFG = { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' };

function loadClientBundle(extraGlobals = {}) {
  let captured = null;
  const listeners = new Map();
  const winStub = {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    __ModuleLoader__: { load(def) { captured = def; } },
    ...(extraGlobals.window ?? {}),
  };
  const docStub = {
    hidden: false,
    head: { appendChild() {} },
    querySelector: () => null,
    createElement: () => ({ dataset: {}, textContent: '', remove() {} }),
    addEventListener() {},
    removeEventListener() {},
  };
  const sandbox = {
    window: winStub,
    document: docStub,
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    fetch: extraGlobals.fetch ?? (async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ visible: true, reachable: true }) })),
    AbortController,
    URL,
    URLSearchParams,
    Blob,
    Uint8Array,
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
    setTimeout: extraGlobals.setTimeout ?? setTimeout,
    clearTimeout: extraGlobals.clearTimeout ?? clearTimeout,
    setInterval,
    clearInterval,
  };
  vm.runInNewContext(readFileSync(CLIENT_FILE, 'utf8'), sandbox, { filename: CLIENT_FILE });
  return captured.factory((name) => {
    if (name === 'react') {
      return {
        createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
        Fragment: Symbol.for('react.fragment'),
        useState: (v) => [typeof v === 'function' ? v() : v, () => {}],
        useEffect: () => {},
        useRef: (v) => ({ current: v }),
        useCallback: (fn) => fn,
        useMemo: (fn) => fn(),
        forwardRef: (fn) => fn,
        memo: (fn) => fn,
      };
    }
    throw new Error(`unexpected import: ${name}`);
  });
}

test('F1 Host: iam.watch drives sign-out, principal switch, preserves same-principal refresh, and aborts on teardown', async () => {
  let signedIn = true;
  let subject = 'emp-a';
  let email = addr('alice');
  let watchAborted = false;
  let pushView = null;
  const iam = {
    getSession: () => (signedIn
      ? { status: 'ready', signedIn: true, accessExpiresAt: Date.now() + 600_000, principal: { issuer: 'https://iam.corp.example', subject } }
      : { status: 'signed-out', signedIn: false }),
    getIdentityProfile: () => ({ email }),
    resolveIdentityProfile: async () => ({ email }),
    async *watch(signal) {
      signal.addEventListener('abort', () => { watchAborted = true; }, { once: true });
      yield { state: 'ready', signedIn: true, principal: 'https://iam.corp.example:emp-a' };
      while (!signal.aborted) {
        const next = await new Promise((resolve) => {
          const onAbort = () => resolve(null);
          signal.addEventListener('abort', onAbort, { once: true });
          pushView = (v) => {
            signal.removeEventListener('abort', onAbort);
            resolve(v);
          };
        });
        if (signal.aborted || next === null) return;
        yield next;
      }
    },
  };
  let transportResets = 0;
  const transport = createFakeTransport();
  transport.startInteractiveAuth = async () => ({ ok: true, verifiedAt: '2027-01-01T00:00:00.000Z' });
  const origReset = transport.reset?.bind(transport);
  transport.reset = async () => {
    transportResets += 1;
    await origReset?.();
  };
  const scope = { iam };
  const ctx = {
    get: (n) => scope[n] ?? null,
    inject(deps, cb) {
      if (deps.every((d) => scope[d])) return cb(scope);
      return undefined;
    },
    effect() {},
  };
  const mounted = apply(ctx, { dbPath: ':memory:', mail: MAIL_CFG, transport });
  try {
    const idA = resolveLiveIamAccount({ iam, mailConfig: MAIL_CFG });
    await mounted.authController.startLogin(idA);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(mounted.authController.getAuthSnapshot(idA).state, 'connected');
    await new Promise((r) => setTimeout(r, 15));

    // Same-principal refresh must preserve connected mail session.
    const resetsBeforeSame = transportResets;
    pushView?.({ state: 'ready', signedIn: true, principal: 'https://iam.corp.example:emp-a' });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(mounted.authController.getAuthSnapshot(idA).state, 'connected');
    assert.equal(transportResets, resetsBeforeSame);

    // Principal switch resets session once.
    subject = 'emp-b';
    email = addr('bob');
    pushView?.({ state: 'ready', signedIn: true, principal: 'https://iam.corp.example:emp-b' });
    await new Promise((r) => setTimeout(r, 15));
    const idB = resolveLiveIamAccount({ iam, mailConfig: MAIL_CFG });
    assert.equal(mounted.authController.getAuthSnapshot(idB).state, 'needs-login');
    assert.equal(transportResets, resetsBeforeSame + 1);

    // Sign-out after active session resets cleanly once; repeated signed-out frames do not churn.
    await mounted.authController.startLogin(idB);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(mounted.authController.getAuthSnapshot(idB).state, 'connected');
    const resetsBeforeOut = transportResets;
    signedIn = false;
    pushView?.({ state: 'signed-out', signedIn: false });
    await new Promise((r) => setTimeout(r, 15));
    pushView?.({ state: 'signed-out', signedIn: false });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(transportResets, resetsBeforeOut + 1);
  } finally {
    mounted.teardown();
  }
  assert.equal(watchAborted, true);
});

test('F1 Client: EventSource /api/forge-iam/events wipes state, aborts in-flight fetch, recovers, and falls back on repeated errors', async () => {
  const openedSources = [];
  const abortedUrls = [];
  const timers = [];
  class FakeEventSource {
    constructor(url) {
      this.url = url;
      this.closed = false;
      this.onmessage = null;
      this.onerror = null;
      openedSources.push(this);
    }
    close() { this.closed = true; }
  }
  const fakeFetch = async (url, init = {}) => {
    if (String(url).includes('/slow-check')) {
      return new Promise((_res, rej) => {
        init.signal?.addEventListener('abort', () => {
          abortedUrls.push(String(url));
          rej(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        }, { once: true });
      });
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify(
        String(url).includes('/availability')
          ? { visible: true, reachable: true }
          : { bound: true, auth: { state: 'connected', email: addr('alice'), reason: null, lastVerifiedAt: '2027-01-01T00:00:00.000Z' }, capabilities: {}, unreadCount: 1, activeDraftCount: 0 },
      ),
    };
  };
  const mod = loadClientBundle({
    fetch: fakeFetch,
    window: { EventSource: FakeEventSource },
    setTimeout: (fn, ms) => {
      const h = { fn, ms, cleared: false };
      timers.push(h);
      return h;
    },
    clearTimeout: (h) => { if (h) h.cleared = true; },
  });
  let teardownFn = null;
  const regs = [];
  const ctx = {
    get: () => undefined,
    inject: () => undefined,
    effect: (cb) => { teardownFn = cb(); },
    slots: {
      inject: (_n, cb) => cb(),
      register: (opts, comp) => { regs.push({ opts, comp }); return () => {}; },
    },
  };
  mod.apply(ctx);
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(openedSources.length, 1);
  assert.equal(openedSources[0].url, '/api/forge-iam/events');

  const overlay = regs.find((r) => r.opts.name === 'shell.overlay');
  const mailStore = overlay.comp({}).children[0].props.store;
  const slowReq = mailStore.apiFetch('/slow-check');
  mailStore.setQuickOverlayOpen(true);
  openedSources[0].onmessage({ data: JSON.stringify({ state: 'ready', signedIn: true, principal: 'iss:emp-1' }) });
  openedSources[0].onmessage({ data: JSON.stringify({ state: 'signed-out', signedIn: false }) });
  const slowRes = await slowReq;
  assert.equal(slowRes.code, 'ABORTED');
  assert.equal(abortedUrls.length, 1);
  assert.equal(mailStore.getSnapshot().iamDenied, true);
  assert.equal(mailStore.getSnapshot().quickOverlayOpen, false);

  // EGM-B06: IAM SSE continues reconnecting with capped 60s backoff instead of permanently dying after 4 errors.
  const retryDelays = [];
  for (let i = 0; i < 6; i += 1) {
    const src = openedSources[openedSources.length - 1];
    src.onerror?.();
    const pending = timers.find((t) => !t.cleared);
    assert.ok(pending, `retry timer must be scheduled on failure ${i + 1}`);
    retryDelays.push(pending.ms);
    pending.cleared = true;
    pending.fn();
  }
  assert.equal(openedSources.length, 7, '1 initial stream + continuous capped retries');
  assert.ok(retryDelays[4] >= 60_000 && retryDelays[4] <= 61_000, `5th retry delay should cap around 60s, got ${retryDelays[4]}`);
  assert.ok(retryDelays[5] >= 60_000 && retryDelays[5] <= 61_000, `6th retry delay should remain capped around 60s, got ${retryDelays[5]}`);

  // After outage recovery, IAM sign-out still clears the screen immediately.
  const recoveredSrc = openedSources[openedSources.length - 1];
  recoveredSrc.onmessage({ data: JSON.stringify({ state: 'ready', signedIn: true, principal: 'iss:emp-1' }) });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(mailStore.getSnapshot().iamDenied, false);
  recoveredSrc.onmessage({ data: JSON.stringify({ state: 'signed-out', signedIn: false }) });
  assert.equal(mailStore.getSnapshot().iamDenied, true);

  teardownFn?.();
  assert.equal(openedSources[openedSources.length - 1].closed, true);
});

test('F3: consolidated mail tools reject invalid args before gate, propagate exec.signal, declare safe concurrency, and match output schemas', async () => {
  const db = openMailDatabase(':memory:');
  try {
    ensureAccountBinding(db, {
      accountId: 'acc_f3',
      employeeScope: 'iss:f3',
      mailboxEmail: addr('f3'),
      nowIso: '2027-01-01T00:00:00.000Z',
    });
    db.prepare(
      `INSERT INTO mail_folder (account_id, folder_id, display_name, role, unread_count, updated_at)
       VALUES ('acc_f3', 'inbox', '收件箱', 'inbox', 0, '2027-01-01T00:00:00.000Z')`,
    ).run();
    db.prepare(
      `INSERT INTO mail_message (
         account_id, message_id, ingest_seq, server_mid, folder_id, direction, spam_state,
         spam_source, spam_rule_version, subject, from_name, from_addr, to_json, cc_json,
         snippet, received_at, is_read, has_attachment, attachments_json,
         raw_headers_whitelist_json, updated_at
       ) VALUES (
         'acc_f3', 'm_abort', 1, 'sm_abort', 'inbox', 'inbound', 'clean',
         'folder_role', 'v1', '慢正文测试', 'Alice', ?, '[]', '[]',
         'snip', '2027-01-01T00:00:00.000Z', 0, 0, '[]',
         '{}', '2027-01-01T00:00:00.000Z'
       )`,
    ).run(addr('alice'));

    let gateCalls = 0;
    let transportAborted = false;
    const transport = {
      capabilities: { available: true },
      readMessage: ({ signal }) => new Promise((_res, rej) => {
        signal?.addEventListener('abort', () => {
          transportAborted = true;
          rej(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        }, { once: true });
      }),
    };
    const tools = buildMailTools({
      db,
      authController: { getAuthSnapshot: () => ({ state: 'connected', email: addr('f3') }) },
      resolveIdentity: () => {
        gateCalls += 1;
        return { ok: true, issuer: 'iss', subject: 'f3', employeeScope: 'iss:f3', canonicalEmail: addr('f3'), accountId: 'acc_f3' };
      },
      getPolicy: () => ({ scanContent: () => ({ hard: [], confirm: [], soft: [] }) }),
      getMailConfig: () => MAIL_CFG,
      getTransport: () => transport,
      ensureBinding: () => 'acc_f3',
    });

    for (const t of tools) {
      await assert.rejects(() => t.execute({ unexpectedExtra: true }), (err) => err?.code === 'INVALID_ARGS');
      assert.equal(t.isConcurrencySafe({ unexpectedExtra: true }), false);
      if (t.name === 'forge_mail_read_context') {
        assert.equal(t.isConcurrencySafe({ messageId: 'm_abort' }), false);
      } else {
        assert.equal(t.isConcurrencySafe({ view: 'status' }), true);
      }
    }
    assert.equal(gateCalls, 0, 'invalid args must fail before resolveIdentity/gateAccess runs');

    const readCtx = tools.find((t) => t.name === 'forge_mail_read_context');
    const ac = new AbortController();
    const pending = readCtx.execute({ messageId: 'm_abort' }, { signal: ac.signal });
    await new Promise((r) => setTimeout(r, 15));
    ac.abort();
    await assert.rejects(() => pending, (err) => isAbortError(err));
    assert.equal(transportAborted, true, 'exec.signal must propagate down to transport.readMessage');

    // Every tool's real success output passes its declared concrete output.schema.
    const validArgsByTool = [
      { name: 'forge_mail_query', args: { view: 'status' } },
      { name: 'forge_mail_query', args: { view: 'today' } },
      { name: 'forge_mail_query', args: { view: 'search', q: '慢正文' } },
      { name: 'forge_mail_query', args: { view: 'briefing' } },
      { name: 'forge_mail_query', args: { view: 'todos' } },
      { name: 'forge_mail_query', args: { view: 'knowledge' } },
    ];
    for (const entry of validArgsByTool) {
      const t = tools.find((item) => item.name === entry.name);
      assert.ok(t, `missing tool ${entry.name}`);
      const out = await t.execute(entry.args);
      assert.deepEqual(validateJsonSchemaValue(t.output.schema, out, ''), [], `${entry.name}(${entry.args.view}) output must satisfy schema`);
      // Lossless JSON invariant matching DSH 0.4.0-rc.2 dsh-tools: no undefined values anywhere in output.
      const assertNoUndefined = (val, p = 'root') => {
        assert.notEqual(val, undefined, `${entry.name}(${entry.args.view}) output ${p} must not be undefined`);
        if (val && typeof val === 'object') {
          if (Array.isArray(val)) val.forEach((v, i) => assertNoUndefined(v, `${p}[${i}]`));
          else Object.keys(val).forEach((k) => assertNoUndefined(val[k], `${p}.${k}`));
        }
      };
      assertNoUndefined(out);
    }
  } finally {
    db.close();
  }
});

test('F5: tools and skill unregister dynamically when zymail appears and re-register cleanly when zymail leaves', () => {
  const activeTools = new Set();
  let skillActive = false;
  let skillRegistrations = 0;
  const injects = new Map();
  const zymailDisposers = [];
  const toolsSvc = {
    register(def) {
      activeTools.add(def.name);
      return () => { activeTools.delete(def.name); };
    },
  };
  const skillsSvc = {
    registerProvider() {
      skillActive = true;
      skillRegistrations += 1;
      return () => { skillActive = false; };
    },
  };
  const ctx = {
    get: () => null,
    inject(deps, cb) {
      injects.set(deps.join(','), cb);
      if (deps[0] === 'tools') return cb({ tools: toolsSvc });
      if (deps[0] === 'skills') return cb({ skills: skillsSvc });
      return undefined;
    },
    effect() {},
  };
  const mounted = apply(ctx, { dbPath: ':memory:', mail: MAIL_CFG, transport: createFakeTransport() });
  try {
    assert.equal(activeTools.size, 2);
    assert.equal(skillActive, true);
    const zymailCb = injects.get('zymail');
    assert.equal(typeof zymailCb, 'function');

    // Legacy zymail appears at runtime (HMR enable).
    const disposeZymail = zymailCb({ zymail: { pluginId: 'dsh-mail' } });
    if (typeof disposeZymail === 'function') zymailDisposers.push(disposeZymail);
    assert.equal(activeTools.size, 0);
    assert.equal(skillActive, false);

    // Legacy zymail leaves at runtime (HMR disable).
    for (const fn of zymailDisposers.splice(0)) fn();
    assert.equal(activeTools.size, 2);
    assert.equal(skillActive, true);
    assert.equal(skillRegistrations, 2);
  } finally {
    mounted.teardown();
  }
  assert.equal(activeTools.size, 0);
  assert.equal(skillActive, false);
});

test('F6 & F8: single tool-name source, removed dsh-client-ui-primitives inject, and zero dead legacy references in src/', () => {
  const pkg = JSON.parse(readFileSync(join(PKG_ROOT, 'package.json'), 'utf8'));
  const jsonNames = JSON.parse(readFileSync(join(PKG_ROOT, 'src/shared/tool-names.json'), 'utf8'));
  assert.deepEqual([...MAIL_TOOL_NAMES], jsonNames);
  assert.equal(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-primitives'), false);

  const clientSrc = readFileSync(join(PKG_ROOT, 'src/client.ts'), 'utf8');
  assert.ok(clientSrc.includes("from './shared/tool-names.json'"));

  const forbidden = ['iam/signed-out', 'iam/session-changed', 'toggleTab', 'closeTab', 'openSection'];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(mjs|ts|tsx|json)$/u.test(entry.name)) {
        const text = readFileSync(full, 'utf8');
        for (const token of forbidden) {
          assert.equal(text.includes(token), false, `${full} must not reference removed legacy API "${token}"`);
        }
      }
    }
  };
  walk(join(PKG_ROOT, 'src'));
});
