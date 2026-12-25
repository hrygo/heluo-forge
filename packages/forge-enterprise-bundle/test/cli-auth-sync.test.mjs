import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createCliAuthSync } from '../src/cli-auth-sync.mjs';

const DOP_DEP = Object.freeze({ ready: true, source: 'runtime-deps', binPath: '/mock/runtime-deps/bin/dop' });
const GH_DEP = Object.freeze({ ready: true, source: 'runtime-deps', binPath: '/mock/runtime-deps/bin/gh' });

function makeDeps(initial = { 'devops-cli': DOP_DEP, 'gitee-cli': GH_DEP }) {
  let current = { ...initial };
  const listeners = new Map();
  return {
    resolve(id) {
      return current[id] ?? null;
    },
    onChanged(id, cb) {
      if (id !== 'devops-cli' && id !== 'gitee-cli') return () => {};
      let set = listeners.get(id);
      if (!set) {
        set = new Set();
        listeners.set(id, set);
      }
      set.add(cb);
      return () => set.delete(cb);
    },
    set(id, next) {
      current = { ...current, [id]: next };
      for (const cb of listeners.get(id) ?? []) cb(next);
    },
  };
}

function makeIam(initialView = { signedIn: true, state: 'ready', issuer: 'https://iam.corp.example', principal: { subject: 'E1001' }, sessionBinding: 'bind-1' }) {
  let view = initialView;
  const waiters = [];
  const queue = [];
  return {
    getView: () => view,
    push(next) {
      view = next;
      if (waiters.length > 0) {
        waiters.shift()(next);
      } else {
        queue.push(next);
      }
    },
    async *watch(signal) {
      while (!signal?.aborted) {
        if (queue.length > 0) {
          yield queue.shift();
          continue;
        }
        const next = await new Promise((resolve) => {
          const onAbort = () => resolve(null);
          signal?.addEventListener('abort', onAbort, { once: true });
          waiters.push((value) => {
            signal?.removeEventListener('abort', onAbort);
            resolve(value);
          });
        });
        if (next === null || signal?.aborted) break;
        yield next;
      }
    },
  };
}

test('ensureAuthenticated runs dop and gh auth login once per session, closes stdin, and deduplicates concurrent callers', async () => {
  const calls = [];
  let stdinEnded = 0;
  let release;
  const gate = new Promise((r) => { release = r; });

  const execFile = (bin, args, options, cb) => {
    calls.push({ bin, args, options });
    const fakeChild = {
      stdin: { end: () => { stdinEnded += 1; } },
    };
    gate.then(() => cb(null, 'ok\n', ''));
    return fakeChild;
  };

  const sync = createCliAuthSync({
    deps: makeDeps(),
    iam: makeIam(),
    execFile,
    getEnv: () => ({ PATH: '/usr/bin' }),
  });

  const p1 = sync.ensureAuthenticated();
  const p2 = sync.ensureAuthenticated();
  release();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.deepEqual(r1, { ok: true, state: 'synced', cached: false });
  assert.deepEqual(r2, { ok: true, state: 'synced', cached: false });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map((call) => call.bin), ['/mock/runtime-deps/bin/dop', '/mock/runtime-deps/bin/gh']);
  for (const call of calls) {
    assert.deepEqual(call.args, ['auth', 'login']);
    assert.equal(call.options.shell, false);
    assert.equal(call.options.windowsHide, true);
    assert.equal(call.options.env.HELUO_IAM_DESKTOP, '1');
  }
  assert.equal(stdinEnded, 2);

  // Subsequent call for the same session hits cache.
  const r3 = await sync.ensureAuthenticated();
  assert.deepEqual(r3, { ok: true, state: 'synced', cached: true });
  assert.equal(calls.length, 2);

  // Force resync bypasses cache.
  const r4 = await sync.ensureAuthenticated({ force: true });
  assert.deepEqual(r4, { ok: true, state: 'synced', cached: false });
  assert.equal(calls.length, 4);

  sync.dispose();
});

test('issue #1321 regression: passing rootDir preserves baseEnv and appends runtime-deps/bin to PATH', async () => {
  const calls = [];
  const execFile = (bin, args, options, cb) => {
    calls.push({ bin, args, options });
    cb(null, 'ok\n', '');
    return { stdin: { end() {} } };
  };

  const rootDir = '/mock/dsh/runtime-deps';
  const sync = createCliAuthSync({
    deps: makeDeps(),
    iam: makeIam(),
    execFile,
    rootDir,
    getEnv: () => ({
      PATH: '/usr/bin',
      HOME: '/mock/home',
      HELUO_FORGE_IAM_URL: 'http://127.0.0.1:30810',
    }),
  });

  const result = await sync.ensureAuthenticated();
  assert.deepEqual(result, { ok: true, state: 'synced', cached: false });
  assert.equal(calls.length, 2);
  const expectedBinDir = join(rootDir, 'bin');
  for (const call of calls) {
    const env = call.options.env;
    const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path') ?? 'PATH';
    assert.equal(env.HOME, '/mock/home');
    assert.equal(env.HELUO_FORGE_IAM_URL, 'http://127.0.0.1:30810');
    assert.equal(env.HELUO_IAM_DESKTOP, '1');
    assert.equal(Object.hasOwn(env, '0'), false, 'rootDir string must not be spread into env');
    assert.ok(env[pathKey].includes('/usr/bin'));
    assert.ok(env[pathKey].includes(expectedBinDir));
  }

  sync.dispose();
});

test('ensureAuthenticated applies cooldown after failure unless force=true', async () => {
  let clock = 1000;
  let shouldFail = true;
  let calls = 0;
  const warnings = [];
  const execFile = (_bin, _args, _options, cb) => {
    calls += 1;
    if (shouldFail) cb(Object.assign(new Error('failed'), { exitCode: 1 }), '', 'secret-should-not-log');
    else cb(null, 'ok', '');
    return { stdin: { end() {} } };
  };

  const sync = createCliAuthSync({
    deps: makeDeps(),
    iam: makeIam(),
    execFile,
    now: () => clock,
    failureCooldownMs: 10_000,
    logger: { warn: (msg) => warnings.push(msg) },
  });

  const r1 = await sync.ensureAuthenticated();
  assert.equal(r1.ok, false);
  assert.equal(r1.state, 'sync-failed');
  assert.equal(calls, 2);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].includes('secret-should-not-log'), false);

  // Within cooldown window -> does not re-run.
  clock += 3000;
  const r2 = await sync.ensureAuthenticated();
  assert.equal(r2.ok, false);
  assert.equal(r2.state, 'cooldown');
  assert.equal(calls, 2);

  // Force bypasses cooldown and succeeds.
  shouldFail = false;
  const r3 = await sync.ensureAuthenticated({ force: true });
  assert.deepEqual(r3, { ok: true, state: 'synced', cached: false });
  assert.equal(calls, 4);

  sync.dispose();
});

test('start() reacts to sign-in, devops-cli/gitee-cli installation, sign-out logout, and sign-in again', async () => {
  const calls = [];
  const execFile = (bin, args, _options, cb) => {
    calls.push({ bin, args });
    cb(null, '', '');
    return { stdin: { end() {} } };
  };

  const deps = makeDeps({
    'devops-cli': { ready: false, source: 'none', binPath: null },
    'gitee-cli': { ready: false, source: 'none', binPath: null },
  });
  const iam = makeIam({ signedIn: false, state: 'signed-out' });
  const sync = createCliAuthSync({ deps, iam, execFile });
  sync.start();

  // Signed-out + missing deps -> no calls.
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls.length, 0);

  // User signs in -> still missing deps, no exec yet.
  iam.push({ signedIn: true, state: 'ready', issuer: 'https://iam.corp.example', principal: { subject: 'E1001' }, sessionBinding: 'b1' });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls.length, 0);

  // devops-cli finishes installing -> automatically runs `dop auth login`.
  deps.set('devops-cli', DOP_DEP);
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(calls.map((c) => c.bin + ' ' + c.args.join(' ')), [
    '/mock/runtime-deps/bin/dop auth login',
  ]);

  // gitee-cli finishes installing -> runs only the missing `gh auth login` (dop stays cached).
  deps.set('gitee-cli', GH_DEP);
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(calls.map((c) => c.bin + ' ' + c.args.join(' ')), [
    '/mock/runtime-deps/bin/dop auth login',
    '/mock/runtime-deps/bin/gh auth login',
  ]);

  // User signs out -> best-effort per-CLI logout.
  iam.push({ signedIn: false, state: 'signed-out' });
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(calls.map((c) => c.bin + ' ' + c.args.join(' ')), [
    '/mock/runtime-deps/bin/dop auth login',
    '/mock/runtime-deps/bin/gh auth login',
    '/mock/runtime-deps/bin/dop auth logout',
    '/mock/runtime-deps/bin/gh auth logout',
  ]);

  // Signing in again re-runs the logins.
  iam.push({ signedIn: true, state: 'ready', issuer: 'https://iam.corp.example', principal: { subject: 'E1002' }, sessionBinding: 'b2' });
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(calls.slice(4).map((c) => c.bin + ' ' + c.args.join(' ')), [
    '/mock/runtime-deps/bin/dop auth login',
    '/mock/runtime-deps/bin/gh auth login',
  ]);

  sync.dispose();
});

test('in-flight sync queues follow-up resync when a new CLI becomes ready mid-flight', async () => {
  const calls = [];
  let releaseDop;
  const dopGate = new Promise((resolve) => { releaseDop = resolve; });

  const execFile = (bin, args, _options, cb) => {
    calls.push(`${bin} ${args.join(' ')}`);
    if (bin === DOP_DEP.binPath) {
      dopGate.then(() => cb(null, 'ok', ''));
    } else {
      cb(null, 'ok', '');
    }
    return { stdin: { end() {} } };
  };

  const deps = makeDeps({
    'devops-cli': DOP_DEP,
    'gitee-cli': { ready: false, source: 'none', binPath: null },
  });
  const iam = makeIam();
  const sync = createCliAuthSync({ deps, iam, execFile });
  sync.start();

  // Wait until dop auth login is in flight, then mark gitee-cli ready.
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(calls, ['/mock/runtime-deps/bin/dop auth login']);

  deps.set('gitee-cli', GH_DEP);
  releaseDop();
  await new Promise((r) => setTimeout(r, 30));

  assert.deepEqual(calls, [
    '/mock/runtime-deps/bin/dop auth login',
    '/mock/runtime-deps/bin/gh auth login',
  ]);
  sync.dispose();
});

test('switching IAM account clears cooldown and logs per-target failure details', async () => {
  let clock = 1000;
  let shouldFail = true;
  const calls = [];
  const warnings = [];
  const execFile = (bin, args, _options, cb) => {
    calls.push(`${bin} ${args.join(' ')}`);
    if (!shouldFail) {
      cb(null, 'ok', '');
    } else if (bin === DOP_DEP.binPath) {
      cb(Object.assign(new Error('dop failed'), { exitCode: 1 }), '', '');
    } else {
      cb(Object.assign(new Error('gh timeout'), { code: 'ETIMEDOUT' }), '', '');
    }
    return { stdin: { end() {} } };
  };

  const iam = makeIam({
    signedIn: true,
    state: 'ready',
    issuer: 'https://iam.corp.example',
    principal: { subject: 'E1001' },
    sessionBinding: 'b1',
  });
  const sync = createCliAuthSync({
    deps: makeDeps(),
    iam,
    execFile,
    now: () => clock,
    failureCooldownMs: 15_000,
    logger: { warn: (msg) => warnings.push(msg) },
  });
  sync.start();

  await new Promise((r) => setTimeout(r, 30));
  assert.equal(calls.length, 2);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /dop:exit:1/);
  assert.match(warnings[0], /gh:ETIMEDOUT/);

  // Within cooldown window, switch IAM account -> cooldown must reset and sync immediately.
  clock += 2000;
  shouldFail = false;
  iam.push({
    signedIn: true,
    state: 'ready',
    issuer: 'https://iam.corp.example',
    principal: { subject: 'E1002' },
    sessionBinding: 'b2',
  });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(calls.length, 4);

  sync.dispose();
});
