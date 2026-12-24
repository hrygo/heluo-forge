import test from 'node:test';
import assert from 'node:assert/strict';
import { createIamCliAuthSync, isIamAuthFailureOutput } from '../src/iam-cli-auth-sync.mjs';

function makeDeps(initial = { ready: true, source: 'runtime-deps', binPath: '/mock/runtime-deps/bin/iam' }) {
  let current = initial;
  const listeners = new Set();
  return {
    resolve(id) {
      return id === 'iam-cli' ? current : null;
    },
    onChanged(id, cb) {
      if (id !== 'iam-cli') return () => {};
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    set(next) {
      current = next;
      for (const cb of listeners) cb(next);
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

test('isIamAuthFailureOutput detects unauthenticated and expired credential patterns', () => {
  assert.equal(isIamAuthFailureOutput('Error: No saved API keys found'), true);
  assert.equal(isIamAuthFailureOutput('Not authenticated. Please run iam auth login'), true);
  assert.equal(isIamAuthFailureOutput('HTTP 401 Unauthorized'), true);
  assert.equal(isIamAuthFailureOutput('token expired'), true);
  assert.equal(isIamAuthFailureOutput('请先登录'), true);
  assert.equal(isIamAuthFailureOutput('network timeout connecting to host'), false);
  assert.equal(isIamAuthFailureOutput(''), false);
});

test('ensureAuthenticated runs silent iam auth login once per session, closes stdin, and deduplicates concurrent callers', async () => {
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

  const sync = createIamCliAuthSync({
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
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args, ['auth', 'login']);
  assert.equal(calls[0].options.shell, false);
  assert.equal(calls[0].options.windowsHide, true);
  assert.equal(calls[0].options.env.HELUO_IAM_DESKTOP, '1');
  assert.equal(stdinEnded, 1);

  // Subsequent call for the same session hits cache.
  const r3 = await sync.ensureAuthenticated();
  assert.deepEqual(r3, { ok: true, state: 'synced', cached: true });
  assert.equal(calls.length, 1);

  // Force resync bypasses cache.
  const r4 = await sync.ensureAuthenticated({ force: true });
  assert.deepEqual(r4, { ok: true, state: 'synced', cached: false });
  assert.equal(calls.length, 2);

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

  const sync = createIamCliAuthSync({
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
  assert.equal(calls, 1);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].includes('secret-should-not-log'), false);

  // Within cooldown window -> does not re-run.
  clock += 3000;
  const r2 = await sync.ensureAuthenticated();
  assert.equal(r2.ok, false);
  assert.equal(r2.state, 'cooldown');
  assert.equal(calls, 1);

  // Force bypasses cooldown and succeeds.
  shouldFail = false;
  const r3 = await sync.ensureAuthenticated({ force: true });
  assert.deepEqual(r3, { ok: true, state: 'synced', cached: false });
  assert.equal(calls, 2);

  sync.dispose();
});

test('start() reacts to sign-in, sign-out (logout), and iam-cli dependency installation', async () => {
  const calls = [];
  const execFile = (bin, args, _options, cb) => {
    calls.push({ bin, args });
    cb(null, '', '');
    return { stdin: { end() {} } };
  };

  const deps = makeDeps({ ready: false, source: 'none', binPath: null });
  const iam = makeIam({ signedIn: false, state: 'signed-out' });
  const sync = createIamCliAuthSync({ deps, iam, execFile });
  sync.start();

  // Signed-out + missing dep -> no calls.
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls.length, 0);

  // User signs in -> still missing dep, no exec yet.
  iam.push({ signedIn: true, state: 'ready', issuer: 'https://iam.corp.example', principal: { subject: 'E1001' }, sessionBinding: 'b1' });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls.length, 0);

  // iam-cli finishes installing -> automatically runs `iam auth login`.
  deps.set({ ready: true, source: 'runtime-deps', binPath: '/mock/runtime-deps/bin/iam' });
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(calls.map((c) => c.args), [['auth', 'login']]);

  // User signs out -> runs best-effort `iam auth logout`.
  iam.push({ signedIn: false, state: 'signed-out' });
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(calls.map((c) => c.args), [['auth', 'login'], ['auth', 'logout']]);

  sync.dispose();
});
