/**
 * A lease renewal that needs the mailbox login again: the host must release
 * each receipt exactly once and fall back to the repair prompt instead of
 * reporting an unconfirmed release.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const privateRelease = JSON.stringify({ coremail: { closureSha256: sha256('closure') } });

async function checkLoginRequiredRenewal(t, scenario) {
  const cancelDuringRelease = scenario !== 'repair';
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
  writeFileSync(mailEntry, 'export async function apply() { globalThis[Symbol.for("forge.test.coremail-renew-provider")]?.(); return { dispose() {} }; }\n');
  const installation = { protocol: 'coremail-managed-v2', ref: candidate, activeRef: active, app: join('node_modules', 'coremail'),
    node: process.execPath, program: join(scratch.path, 'provider.mjs'), clientSha256: sha256('client') };
  const url = 'http://127.0.0.1:31001/coremail/connect#' + '1'.repeat(64);
  const activations = [];
  const deactivations = [];
  const releaseOptions = [];
  const warnings = [];
  let renewed = false;
  let dispose;
  const mounted = Promise.withResolvers();
  const stopped = Promise.withResolvers();
  globalThis[providerKey] = () => mounted.resolve();

  const leaseOf = (request, mailbox) => ({
    protocol: installation.protocol, action: 'activate', state: 'running', health: 'healthy',
    grant: 'grant-' + request.request_id, instance: { id: 'instance-1', port: 4000 },
    expires_at: Date.now() + (mailbox === 'ready' ? 2_000 : 180_000), mailbox,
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
      const expires_at = Date.now() + 180_000;
      let data;
      if (action === 'status') data = { protocol: installation.protocol, action: 'status', state: 'running', active_install: active };
      else if (action === 'probe') data = { protocol: installation.protocol, action: 'probe', state: 'reachable', active_install: active, proof: 'proof-' + expires_at, expires_at };
      else if (action === 'begin-setup') data = { protocol: installation.protocol, action: 'begin_setup', state: 'setup_required',
        active_install: active, setup_url: url, setup_request_id: request.request_id, expires_at };
      else if (action === 'activate') {
        activations.push(request.request_id);
        // The second acquisition is the renewal: it finds the mailbox logged out.
        data = leaseOf(request, renewed ? 'login_required' : 'ready');
        renewed = true;
      } else if (action === 'deactivate') {
        deactivations.push(request.activation_request_id);
        releaseOptions.push({ timeout, killSignal });
        if (cancelDuringRelease && deactivations.length === 1 && request.activation_request_id === activations[1]) {
          stopped.resolve(dispose());
        }
        // Renewal cleanup fails, and the unconfirmed case also fails the held lease release.
        if (request.activation_request_id !== activations[0] || failHeldRelease) {
          return resolve(Promise.reject(Object.assign(new Error('release failed'), { code: 'MANAGED_DEACTIVATE_FAILED' })));
        }
        data = { protocol: installation.protocol, action: 'deactivate' };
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
  const peer = {};
  let handle;
  apply({
    profileContext: { name: 'web' }, agents: { list: () => [agent], get: () => agent },
    connection: { browserPeer: peer, admit: () => ({ peer }) }, on() {},
    webServer: { register({ handler }) { handle = handler; return () => {}; } },
    logger: { warn(...args) { warnings.push(args); } }, effect(callback) { dispose = callback(); },
  });
  const call = (method, action = '') => {
    const req = { method, url: '/api/forge-coremail/client?session=renew' + action, headers: { 'x-forge-coremail-session': '1' } };
    const res = { setHeader() {}, end(body) { this.body = body; } };
    handle(req, res);
    return res;
  };
  await mounted.promise;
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
  assert.deepEqual(deactivations.map((id) => activations.indexOf(id)), [1, 0],
    'the failed renewal releases its own receipt, and the held one is released once');
  assert.deepEqual(releaseOptions, [
    { timeout: 12_500, killSignal: 'SIGKILL' },
    { timeout: 12_500, killSignal: 'SIGKILL' },
  ], 'a Coremail worker that does not exit must be terminated at the deactivation deadline');
  assert.deepEqual(warnings, failHeldRelease ? [['[forge-coremail] %s', 'MANAGED_ACTIVATION_RELEASE_UNCONFIRMED']] : []);
}

test('a lease renewal that needs login releases each receipt once and keeps the repair prompt', { timeout: 10_000 }, async (t) => {
  await checkLoginRequiredRenewal(t, 'repair');
});

test('stopping the host during a login-required renewal does not release the same receipt twice', { timeout: 10_000 }, async (t) => {
  await checkLoginRequiredRenewal(t, 'cancel');
});

test('stopping the host reports an unconfirmed release of the held receipt', { timeout: 10_000 }, async (t) => {
  await checkLoginRequiredRenewal(t, 'unconfirmed');
});
