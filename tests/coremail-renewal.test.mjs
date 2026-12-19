import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const privateRelease = JSON.stringify({ coremail: { closureSha256: sha256('closure') } });

async function checkRenewal(t, scenario) {
  const legacy = scenario === 'legacy';
  const healthyRenewal = scenario === 'healthy' || legacy;
  const verifyDesktopWindow = scenario === 'desktop-window';
  const switching = scenario === 'switch' || scenario === 'unknown' || scenario === 'readback';
  const unknownRelease = scenario === 'unknown';
  const unconfirmedRenewal = scenario === 'renewal-stopping';
  const cancelDuringRelease = scenario === 'cancel' || scenario === 'unconfirmed';
  const failHeldRelease = scenario === 'unconfirmed';
  using scratch = mkdtempDisposableSync(join(tmpdir(), 'forge-coremail-renew-'));
  const previousHome = process.env.DSH_HOME;
  process.env.DSH_HOME = scratch.path;
  const execKey = Symbol.for(`forge.test.coremail-renew-exec.${scenario}`);
  const providerKey = Symbol.for('forge.test.coremail-renew-provider');
  const candidate = { version: '1.2.3', install_id: 'a'.repeat(64) };
  const active = { version: candidate.version, install_id: 'b'.repeat(64) };
  const appRoot = join(scratch.path, 'node_modules', 'coremail');
  const mailEntry = join(appRoot, 'src', 'managed', 'dsh-host.js');
  mkdirSync(dirname(mailEntry), { recursive: true });
  writeFileSync(mailEntry, `export function apply(_ctx, _options, lifecycle) {
    globalThis[Symbol.for("forge.test.coremail-renew-provider")](lifecycle);
    return { client_url: '/api/dsh-mail/managed-client/${'a'.repeat(48)}.js', dispose() {} };
  }\n`);
  const installation = { protocol: legacy ? 'coremail-managed-v1' : 'coremail-managed-v2', ref: candidate, activeRef: active, app: join('node_modules', 'coremail'),
    node: process.execPath, program: join(scratch.path, 'provider.mjs'), clientSha256: sha256('client') };
  const url = 'http://127.0.0.1:31001/coremail/connect#' + '1'.repeat(64);
  const nextUrl = 'http://127.0.0.1:31001/coremail/connect#' + '2'.repeat(64);
  const activations = [];
  const deactivations = [];
  const releaseOptions = [];
  const warnings = [];
  const commands = [];
  let beforeCompensation;
  let lifecycle;
  let dispose;
  const mounted = Promise.withResolvers();
  const renewed = Promise.withResolvers();
  const releaseChecked = Promise.withResolvers();
  const stopped = Promise.withResolvers();
  const switched = Promise.withResolvers();
  const setupRequests = [];
  const setupReleases = [];
  globalThis[providerKey] = (value) => {
    if (lifecycle) switched.resolve();
    lifecycle = value;
    mounted.resolve();
  };

  const leaseOf = (request, mailbox) => ({
    protocol: installation.protocol, action: 'activate', state: 'running', health: 'healthy',
    grant: healthyRenewal ? 'same-grant' : 'grant-' + request.request_id, instance: { id: 'instance-1', port: 4000 },
    expires_at: Date.now() + (activations.length === 1 ? 2_000 : 120_000), mailbox,
    active_install: active,
    dsh_mail: {
      plugin_id: 'dsh-mail', version: active.version, entry: mailEntry, nodePath: installation.node,
      client_sha256: installation.clientSha256, [['zy', 'Mail', 'Root'].join('')]: appRoot,
    },
  });
  globalThis[execKey] = (_node, [_program, action], { timeout, killSignal }) => {
    const { promise, resolve } = Promise.withResolvers();
    const child = { stdin: { on() {}, end(input) {
      const request = JSON.parse(input);
      commands.push({ action, request, timeout, killSignal });
      const expires_at = Date.now() + 180_000;
      let data;
      if (action === 'status') {
        data = { protocol: installation.protocol, action: 'status', state: 'running', active_install: active };
        if (request.activation_request_id) {
          if (unconfirmedRenewal) data = { ...data, state: 'stopping', request: 'revoked' };
          else data.request = unknownRelease ? 'unknown' : scenario === 'readback' ? 'revoked' : 'held';
          releaseChecked.resolve();
        }
      }
      else if (action === 'probe') data = { protocol: installation.protocol, action: 'probe', state: 'reachable', active_install: active, proof: 'proof-' + expires_at, expires_at };
      else if (action === 'begin-setup') {
        setupRequests.push(request.request_id);
        data = { protocol: installation.protocol, action: 'begin_setup', state: 'setup_required',
          active_install: active, setup_url: setupRequests.length === 1 ? url : nextUrl, setup_request_id: request.request_id, expires_at };
      }
      else if (action === 'activate') {
        activations.push(request.request_id);
        const renewing = activations.length > 1;
        data = leaseOf(request, renewing && !healthyRenewal && !switching ? 'login_required' : 'ready');
        if (renewing) renewed.resolve();
      } else if (action === 'deactivate') {
        if (request.setup_request_id !== undefined) {
          setupReleases.push(request.setup_request_id);
          return resolve({ stdout: JSON.stringify({ schema_version: 1, status: 'ready',
            data: { protocol: installation.protocol, action: 'deactivate' } }) });
        }
        deactivations.push(request.activation_request_id);
        releaseOptions.push({ timeout, killSignal });
        if (!healthyRenewal && request.activation_request_id === activations[1]) {
          beforeCompensation = {
            active: lifecycle.isActive(),
            aborted: lifecycle.signal.aborted,
            clientStatus: call('GET').statusCode,
          };
          if (cancelDuringRelease) stopped.resolve(dispose());
        }
        if ((failHeldRelease || (switching && !unknownRelease && deactivations.length === 1))
            && request.activation_request_id === activations[0]) {
          return resolve(Promise.reject(Object.assign(new Error('release failed'), { code: 'MANAGED_DEACTIVATE_FAILED' })));
        }
        data = { protocol: installation.protocol, action: 'deactivate' };
        if (!legacy) {
          const revoked = !(unknownRelease && request.activation_request_id === activations[0]);
          const stopping = unconfirmedRenewal && request.activation_request_id === activations[1];
          data = { ...data, state: 'released', revoked, stop_state: stopping ? 'stopping' : revoked ? 'still_in_use' : 'not_owned' };
        }
      }
      resolve({ stdout: JSON.stringify({ schema_version: 1, status: 'ready', data }) });
    } } };
    return Object.assign(promise, { child });
  };
  t.after(async () => {
    await dispose?.();
    delete globalThis[execKey];
    delete globalThis[providerKey];
    if (previousHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousHome;
  });

  const entry = new URL(`../scripts/lib/coremail-host/coremail.mjs?test=renew-${scenario}`, import.meta.url);
  const imports = new Map([
    ['node:child_process', 'import { promisify } from "node:util"; export function execFile() {} ' +
      `execFile[promisify.custom] = globalThis[Symbol.for(${JSON.stringify(Symbol.keyFor(execKey))})];`],
    ['../heluo-private-release.json', privateRelease],
    ['../coremail-trust.mjs', 'export const locateCoremailTrust = async () => "approved"'],
    ['./coremail-installation.mjs', 'export const verifyCoremailTree = async () => {}; ' +
      'export const readCoremailInstallation = async () => (' + JSON.stringify(installation) + ');'],
    ['./managed-activation.mjs', 'export { runManagedActivation } from ' +
      JSON.stringify(new URL('../packages/forge-enterprise-bundle/src/managed-activation.mjs', import.meta.url).href) + ';'],
  ]);
  const hook = registerHooks({ resolve(specifier, context, nextResolve) {
    const source = context.parentURL === entry.href && imports.get(specifier);
    const type = context.importAttributes.type === 'json' ? 'application/json' : 'text/javascript';
    return source ? { url: 'data:' + type + ',' + encodeURIComponent(source), shortCircuit: true } : nextResolve(specifier, context);
  } });
  t.after(() => hook.deregister());
  const { apply } = await import(entry.href);

  const agent = { session: { header: { id: 'renew' } } };
  const replacement = { session: { header: { id: 'replacement' } } };
  const browserPeer = { principal: { kind: 'owner' } };
  const peer = { principal: { kind: 'owner' } };
  let handle;
  apply({
    profileContext: { name: verifyDesktopWindow ? 'heluo-desktop' : 'web' }, agents: { list: () => [agent],
      get: (id) => ({ renew: agent, replacement })[id] },
    connection: { browserPeer, admit: () => ({ peer }) }, on() {},
    webServer: { register({ handler }) { handle = handler; return () => {}; } },
    logger: { warn(...args) { warnings.push(args); } }, effect(callback) { dispose = callback(); },
  });
  const request = (method, query, headers = { 'x-forge-coremail-session': '1' }) => {
    const req = { method, url: '/api/forge-coremail/client?' + query, headers };
    const res = { setHeader() {}, end(body) { this.body = body; } };
    handle(req, res);
    return res;
  };
  const call = (method, action = '') => request(method, 'session=renew' + action);
  await mounted.promise;
  await new Promise(setImmediate);
  assert.equal(call('GET').statusCode, 200, 'the initial mount is published');
  if (switching) {
    assert.equal(request('POST', 'session=replacement').statusCode, 204);
    if (!unknownRelease) await switched.promise;
    await new Promise(setImmediate);
    const [initial] = commands.filter(({ action }) => action === 'activate');
    const expected = { protocol: installation.protocol, active_install: active, owner: initial.request.owner,
      activation_request_id: initial.request.request_id };
    const original = commands.filter(({ request }) => request.activation_request_id === initial.request.request_id);
    const expectedActions = scenario === 'readback' ? ['deactivate', 'status'] : ['deactivate', 'status', 'deactivate'];
    assert.deepEqual(original.map(({ action }) => action), expectedActions);
    for (const { request: { timeout_ms, ...scope }, timeout, killSignal } of original) {
      assert.deepEqual(scope, expected);
      assert.equal(timeout_ms, 10_000);
      assert.equal(timeout, 12_500);
      assert.equal(killSignal, 'SIGKILL');
    }
    if (unknownRelease) {
      assert.equal(request('GET', 'session=replacement').statusCode, 204);
      assert.equal(activations.length, 1, 'an unknown same-key release leaves the next Agent closed');
    } else {
      assert.equal(request('GET', 'session=replacement').statusCode, 200);
      assert.equal(commands[commands.indexOf(original.at(-1)) + 1].action, 'status');
    }
    await dispose();
    assert.deepEqual(warnings, [['[forge-coremail] %s', 'MANAGED_ACTIVATION_RELEASE_UNCONFIRMED']]);
    return;
  }
  if (healthyRenewal) {
    await renewed.promise;
    await new Promise(setImmediate);
    assert.equal(lifecycle.isActive(), true);
    assert.equal(call('GET').statusCode, 200, 'the healthy renewal keeps the mount published');
    assert.deepEqual(deactivations, []);
    await dispose();
    assert.equal(activations.length, 2);
    assert.deepEqual(deactivations, [activations[1]]);
    assert.ok(commands.every(({ action }) => action !== 'status' || !legacy));
    assert.deepEqual(warnings, []);
    return;
  }
  if (unconfirmedRenewal) {
    await releaseChecked.promise;
    await new Promise(setImmediate);
    assert.equal(call('GET').statusCode, 204, 'stopping must not reopen the repair prompt');
    assert.deepEqual(deactivations, [activations[1], activations[0], activations[1]]);
    assert.deepEqual(warnings, [['[forge-coremail] %s', 'MANAGED_ACTIVATION_RELEASE_UNCONFIRMED']]);
    await dispose();
    return;
  }
  const waitForRepair = async () => {
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      const body = call('GET').body;
      if (body && JSON.parse(body).repair === true) return JSON.parse(body);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.fail('the repair prompt never appeared: ' + JSON.stringify({ activations, deactivations, body: call('GET').body }));
  };
  if (cancelDuringRelease) {
    await stopped.promise;
  } else {
    const shown = await waitForRepair();
    assert.equal(shown.setup, true);
    assert.equal(shown.repair, true);
  }
  assert.equal(activations.length, 2, 'the lease is acquired once and renewed once');
  assert.deepEqual(beforeCompensation, { active: false, aborted: true, clientStatus: 204 },
    'the old mount is revoked before release of the failed renewal starts');
  assert.deepEqual(deactivations.map((id) => activations.indexOf(id)), [1, 0],
    'the failed renewal releases its own receipt, and the held one is released once');
  assert.deepEqual(releaseOptions, [
    { timeout: 12_500, killSignal: 'SIGKILL' },
    { timeout: 12_500, killSignal: 'SIGKILL' },
  ], 'a Coremail worker that does not exit must be terminated at the deactivation deadline');
  assert.deepEqual(warnings, failHeldRelease ? [['[forge-coremail] %s', 'MANAGED_ACTIVATION_RELEASE_UNCONFIRMED']] : []);
  if (verifyDesktopWindow) {
    const windowRequest = (action, target = url, headers = {}) => request('POST', `window=${action}`, {
      'x-forge-coremail-session': '1', 'x-forge-coremail-target': target, ...headers,
    });
    assert.equal(windowRequest('verify').statusCode, 404, 'a setup offer has no verified address before begin-setup');
    assert.equal(call('POST', '&action=connect').statusCode, 202);
    await new Promise(setImmediate);
    assert.equal(JSON.parse(call('GET').body).url, url);
    assert.equal(windowRequest('verify', url, { 'sec-fetch-site': 'none' }).statusCode, 200);
    assert.equal(windowRequest('verify', url, { 'sec-fetch-site': 'cross-site' }).statusCode, 403);
    assert.equal(windowRequest('cancel', `${url.slice(0, -1)}2`).statusCode, 404);
    assert.equal(windowRequest('verify').statusCode, 200, 'another setup cannot cancel the current one');
    assert.equal(windowRequest('cancel').statusCode, 202);
    await new Promise(setImmediate);
    assert.deepEqual(setupReleases, setupRequests);
    assert.equal(windowRequest('verify').statusCode, 404);
    assert.deepEqual(await waitForRepair(), { setup: true, repair: true }, 'manual close returns to a fresh offer');
    assert.equal(call('POST', '&action=connect').statusCode, 202);
    await new Promise(setImmediate);
    assert.equal(JSON.parse(call('GET').body).url, nextUrl);
    assert.equal(windowRequest('cancel').statusCode, 404, 'a late close cannot cancel the replacement window');
    assert.equal(windowRequest('verify', nextUrl).statusCode, 200);
    await dispose();
    assert.equal(setupRequests.length, 2);
    assert.notEqual(setupRequests[0], setupRequests[1]);
    assert.deepEqual(setupReleases, setupRequests);
  }
}

test('a lease renewal that needs login releases each receipt once and keeps the repair prompt', { timeout: 10_000 }, async (t) => {
  await checkRenewal(t, 'repair');
});

test('stopping the host during a login-required renewal does not release the same receipt twice', { timeout: 10_000 }, async (t) => {
  await checkRenewal(t, 'cancel');
});

test('stopping the host reports an unconfirmed release of the held receipt', { timeout: 10_000 }, async (t) => {
  await checkRenewal(t, 'unconfirmed');
});

test('a healthy renewal retains the mount and releases the renewed receipt on shutdown', { timeout: 10_000 }, async (t) => {
  await checkRenewal(t, 'healthy');
});

test('the desktop connection window can verify and cancel only the current published setup', { timeout: 10_000 }, async (t) => {
  await checkRenewal(t, 'desktop-window');
});

test('a browser session switch reconciles and releases the exact old activation before opening the next one', { timeout: 5_000 }, async (t) => {
  await checkRenewal(t, 'switch');
});

test('an unknown activation release keeps a replacement session closed and lets the Host stop', { timeout: 5_000 }, async (t) => {
  await checkRenewal(t, 'unknown');
});

test('a confirmed status readback lets the next session proceed without another deactivate', { timeout: 5_000 }, async (t) => {
  await checkRenewal(t, 'readback');
});

test('a released envelope with stopping status keeps the old renewal closed and postpones repair', { timeout: 5_000 }, async (t) => {
  await checkRenewal(t, 'renewal-stopping');
});

test('a V1 renewal uses its existing release reply without keyed reconciliation', { timeout: 5_000 }, async (t) => {
  await checkRenewal(t, 'legacy');
});
