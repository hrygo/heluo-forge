import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { writeBundleTarball } from '../scripts/lib/bundle-write.mjs';
import { deriveMailDomain, readCoremailInstallation, verifyCoremailTree } from '../scripts/lib/coremail-host/coremail-installation.mjs';
import { locateCoremailTrust } from '../scripts/lib/coremail-trust.mjs';

const target = {
  'darwin-arm64': 'macos-arm64', 'linux-arm64': 'linux-arm64', 'linux-x64': 'linux-x64',
  'win32-x64': 'windows-x64',
}[`${process.platform}-${process.arch}`];
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const privateRelease = JSON.stringify({ coremail: {
  closureSha256: sha256('closure'),
  enterpriseProfileContentSha256: sha256('profile'),
  recipientPolicySha256: sha256('policy'),
} });

test('the trust directory is found through a home that is itself a link', async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), 'forge-coremail-trust-'));
  const real = join(scratch.path, 'real-home');
  const trust = join(real, 'trust', 'coremail');
  mkdirSync(trust, { recursive: true });
  const linked = join(scratch.path, 'linked-home');
  symlinkSync(real, linked, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(await locateCoremailTrust(linked), realpathSync(trust));
  assert.equal(await locateCoremailTrust(join(scratch.path, 'missing')), null);
  assert.equal(await locateCoremailTrust(linked, trust), realpathSync(trust));
  await assert.rejects(locateCoremailTrust(linked, 'relative/trust'), /invalid Coremail trust directory/u);
});

test('verification cancels after stat before opening the file stream', async (t) => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), 'forge-coremail-abort-'));
  const root = realpathSync(scratch.path);
  const file = join(root, 'asset');
  writeFileSync(file, 'data');
  const files = new Map([['asset', { sha256: sha256('data'), bytes: 4 }]]);
  await using handle = await open(file, 'r');
  const fileHandle = Object.getPrototypeOf(handle);
  const stat = fileHandle.stat;
  const controller = new AbortController();
  t.mock.method(fileHandle, 'stat', async function () {
    const info = await stat.call(this);
    controller.abort();
    return info;
  });
  const createStream = t.mock.method(fileHandle, 'createReadStream');

  await assert.rejects(verifyCoremailTree({ files }, root, controller.signal), { name: 'AbortError' });
  assert.equal(createStream.mock.callCount(), 0);
});

test('a Windows shared install validates npm launchers with the signed runtime verifier', async (t) => {
  t.mock.property(process, 'platform', 'win32');
  using scratch = mkdtempDisposableSync(join(tmpdir(), 'forge-coremail-windows-bins-'));
  const root = realpathSync(scratch.path);
  const app = 'node_modules/coremail';
  const verifier = `${app}/scripts/lib/coremail-forge-npm-bins.js`;
  const launcher = join(root, 'node_modules', '.bin', 'mail.cmd');
  const source = `
    import { readFile } from 'node:fs/promises';
    import { join } from 'node:path';
    export async function verifyWindowsNpmBins(root, bin, files, signal) {
      signal.throwIfAborted();
      if (bin !== join(root, 'node_modules', '.bin') || !files.has(${JSON.stringify(verifier)}) ||
          await readFile(join(bin, 'mail.cmd'), 'utf8') !== 'npm launcher') {
        throw Object.assign(new Error('invalid launcher'), { code: 'MANAGED_INSTALLED_RUNTIME_CHANGED' });
      }
    }
  `;
  mkdirSync(dirname(join(root, verifier)), { recursive: true });
  mkdirSync(dirname(launcher), { recursive: true });
  writeFileSync(join(root, app, 'package.json'), '{"type":"module"}');
  writeFileSync(join(root, verifier), source);
  const files = new Map(['package.json', 'scripts/lib/coremail-forge-npm-bins.js'].map((path) => {
    const bytes = readFileSync(join(root, app, path));
    return [`${app}/${path}`, { bytes: bytes.length, sha256: sha256(bytes) }];
  }));
  const defaults = ['product-profile', 'recipient-policy'].map((name) => `${app}/policies/${name}.json`);
  for (const path of defaults) files.set(path, { bytes: 2, sha256: sha256('{}') });
  const installation = { protocol: 'coremail-managed-v2', app, files, root: join(root, 'prepared') };
  const signal = new AbortController().signal;
  writeFileSync(launcher, 'npm launcher');
  await verifyCoremailTree(installation, root, signal);
  await assert.rejects(verifyCoremailTree({ ...installation, root }, root, signal), { code: 'ENOENT' });

  mkdirSync(dirname(join(root, defaults[0])), { recursive: true });
  writeFileSync(join(root, defaults[0]), '{}');
  await assert.rejects(verifyCoremailTree(installation, root, signal), /COREMAIL_INSTALL_UNVERIFIED/);
  writeFileSync(join(root, defaults[1]), '{}');
  await verifyCoremailTree(installation, root, signal);
  await assert.rejects(verifyCoremailTree({ ...installation, root }, root, signal), /COREMAIL_INSTALL_UNVERIFIED/);
  writeFileSync(launcher, 'changed');
  await assert.rejects(verifyCoremailTree(installation, root, new AbortController().signal),
    /COREMAIL_INSTALL_UNVERIFIED/);
  writeFileSync(launcher, 'npm launcher');
  writeFileSync(join(root, verifier), source.replace('npm launcher', 'bad launcher'));
  await assert.rejects(verifyCoremailTree(installation, root, new AbortController().signal),
    /COREMAIL_INSTALL_UNVERIFIED/);
});

test('the bundled Host preserves the Windows install directory and revokes each Agent mount independently', { timeout: 5_000 }, async (t) => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), 'forge-coremail-holder-'));
  const previousHome = process.env.DSH_HOME;
  const previousLocalAppData = process.env.LOCALAPPDATA;
  const previousAppData = process.env.APPDATA;
  const windowsLocalAppData = join(scratch.path, 'Windows Local AppData');
  const windowsAppData = join(scratch.path, 'Windows Roaming AppData');
  process.env.DSH_HOME = scratch.path;
  process.env.LOCALAPPDATA = windowsLocalAppData;
  process.env.APPDATA = windowsAppData;
  t.after(() => {
    if (previousHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousHome;
    if (previousLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = previousLocalAppData;
    if (previousAppData === undefined) delete process.env.APPDATA;
    else process.env.APPDATA = previousAppData;
  });
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const program = join(scratch.path, 'probe.mjs');
  const observedAppData = join(scratch.path, 'probe-app-data');
  writeFileSync(program, `
    import { writeFileSync } from 'node:fs';
    writeFileSync(${JSON.stringify(observedAppData)}, JSON.stringify([process.env.LOCALAPPDATA, process.env.APPDATA]));
    process.stdout.write(JSON.stringify({
      schema_version: 1, status: 'ready',
      data: { action: 'probe', protocol: 'coremail-managed-v1', state: 'reachable', proof: 'synthetic' },
    }));
  `);
  const install = { protocol: 'coremail-managed-v1', ref: { version: '1.2.3', install_id: 'prepared' },
    root: scratch.path, app: join('node_modules', 'coremail'), node: process.execPath, program, clientSha256: sha256('client') };
  const appRoot = join(install.root, install.app);
  const providerEntry = join(appRoot, 'src', 'managed', 'dsh-host.js');
  const active = new Map();
  const mounts = new Map();
  const reverified = [];
  let changed = Promise.withResolvers();
  const notify = () => { changed.resolve(); changed = Promise.withResolvers(); };
  const wait = async (condition) => { while (!condition()) await changed.promise; };
  const fixtureKey = Symbol.for('forge.test.coremail-holder');
  const providerKey = Symbol.for('forge.test.coremail-provider');
  const verificationKey = Symbol.for('forge.test.coremail-tree-verification');
  const installationKey = Symbol.for('forge.test.coremail-prepared');
  const polled = new Set();
  let prepared = false;
  globalThis[installationKey] = async (_home, profile, _trust, _signal, approved) => {
    assert.deepEqual(approved, JSON.parse(privateRelease).coremail);
    polled.add(profile);
    notify();
    return prepared ? install : null;
  };
  globalThis[verificationKey] = (_installation, root) => reverified.push(root);
  globalThis[providerKey] = async (_ctx, { owner }, lifecycle) => {
    mounts.set(owner.session_id, lifecycle);
    notify();
    if (owner.session_id === 'web' && lifecycle?.signal) {
      await new Promise((resolve) => lifecycle.signal.addEventListener('abort', resolve, { once: true }));
      return;
    }
    return { dispose() {} };
  };
  globalThis[fixtureKey] = async ({ signal, readScope, probe, withMount }) => {
    const { profile, sessionId } = readScope();
    active.set(sessionId, profile);
    notify();
    try {
      if (sessionId !== profile) {
        await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
        return;
      }
      if (profile === 'web') assert.ok(await probe());
      const expires = Date.now() + 60_000;
      await withMount({ proofExpiresAt: profile === 'web' ? Date.now() + 1_000 : expires, value: {
        expires_at: expires, grant: 'synthetic', instance: { id: 'instance', port: 4000 },
        dsh_mail: { plugin_id: 'dsh-mail', version: install.ref.version, entry: providerEntry,
          nodePath: install.node, client_sha256: install.clientSha256, [['zy', 'Mail', 'Root'].join('')]: appRoot },
      } }, { commit: () => true, isActive: () => !signal.aborted, revoke() {} });
    } finally {
      active.delete(sessionId);
      notify();
    }
  };
  t.after(() => {
    delete globalThis[fixtureKey];
    delete globalThis[providerKey];
    delete globalThis[verificationKey];
    delete globalThis[installationKey];
  });
  const entry = new URL('../scripts/lib/coremail-host/coremail.mjs', import.meta.url);
  const imports = new Map([
    ['../heluo-private-release.json', privateRelease],
    ['../coremail-trust.mjs', 'export const locateCoremailTrust = async () => "approved"'],
    ['./coremail-installation.mjs', `export const verifyCoremailTree = globalThis[Symbol.for("forge.test.coremail-tree-verification")];
      export const readCoremailInstallation = globalThis[Symbol.for("forge.test.coremail-prepared")];`],
    [pathToFileURL(providerEntry).href, 'export const apply = globalThis[Symbol.for("forge.test.coremail-provider")]'],
    ['./managed-activation.mjs', 'export const runManagedActivation = globalThis[Symbol.for("forge.test.coremail-holder")]'],
  ]);
  const hook = registerHooks({ resolve(specifier, context, nextResolve) {
    const source = context.parentURL === entry.href && imports.get(specifier);
    const type = context.importAttributes.type === 'json' ? 'application/json' : 'text/javascript';
    return source ? { url: `data:${type},${encodeURIComponent(source)}`, shortCircuit: true } : nextResolve(specifier, context);
  } });
  t.after(() => hook.deregister());
  const { apply } = await import(entry.href);
  function host(profile) {
    const handlers = new Map();
    let agent;
    let dispose;
    apply({
      profileContext: { name: profile },
      agents: { list: () => agent ? [agent] : [], get: () => agent },
      on: (name, callback) => handlers.set(name, callback),
      webServer: { register: () => () => {} },
      logger: { warn: assert.fail }, effect: (callback) => { dispose = callback(); },
    });
    t.after(() => dispose());
    return {
      open() { agent = { session: { header: { id: profile } } }; handlers.get('agent/created')({ agent }); },
      close() { const previous = agent; agent = undefined; handlers.get('agent/disposed')({ agent: previous }); },
    };
  }
  const web = host('web');
  const desktop = host('heluo-desktop');
  await wait(() => polled.size === 2);
  assert.equal(active.size, 0);
  prepared = true;
  await new Promise(setImmediate);
  t.mock.timers.tick(5_000);
  await wait(() => active.size === 2);
  web.open();
  desktop.open();
  await wait(() => mounts.has('web') && mounts.has('heluo-desktop'));
  assert.deepEqual(JSON.parse(readFileSync(observedAppData, 'utf8')), [windowsLocalAppData, windowsAppData]);
  assert.deepEqual(reverified, [install.root, install.root]);
  assert.equal(active.size, 2);
  const webMount = mounts.get('web');
  const desktopMount = mounts.get('heluo-desktop');
  assert.ok(webMount?.signal instanceof AbortSignal, 'Forge supplies a cancellation signal to the provider');
  assert.equal(webMount.isActive(), true);
  assert.equal(desktopMount.isActive(), true);

  // The first proof expires while its provider is still mounting.
  t.mock.timers.tick(1_000);
  await wait(() => !active.has('web'));
  assert.equal(webMount.signal.aborted, true);
  assert.equal(webMount.isActive(), false);
  assert.deepEqual([...active.keys()], ['heluo-desktop']);
  assert.equal(desktopMount.isActive(), true);

  web.close();
  desktop.close();
  await wait(() => active.size === 0);
  assert.equal(desktopMount.signal.aborted, true);
  assert.equal(desktopMount.isActive(), false);
});

test('the first Coremail connection has its own setup deadline', { timeout: 5_000 }, async (t) => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), 'forge-coremail-connect-'));
  const previousHome = process.env.DSH_HOME;
  process.env.DSH_HOME = scratch.path;
  const execKey = Symbol.for('forge.test.coremail-connect-exec');
  const candidate = { version: '1.2.3', install_id: 'a'.repeat(64) };
  const active = { version: candidate.version, install_id: 'b'.repeat(64) };
  const installation = { protocol: 'coremail-managed-v2', ref: candidate, activeRef: active,
    node: process.execPath, program: join(scratch.path, 'provider.mjs') };
  const url = 'http://127.0.0.1:31001/coremail/connect#' + '1'.repeat(64);
  const calls = new Map();
  const releases = [];
  const probed = Promise.withResolvers();

  globalThis[execKey] = (_node, [_program, action], { timeout, signal }) => {
    const { promise, resolve } = Promise.withResolvers();
    const child = { stdin: { on() {}, end(input) {
      const request = JSON.parse(input);
      calls.set(action, { wireTimeout: request.timeout_ms, processTimeout: timeout, signal, request });
      if (action === 'deactivate') releases.push({ wireTimeout: request.timeout_ms, processTimeout: timeout });
      const expires_at = Date.now() + 180_000;
      const results = {
        status: { state: 'prepared', candidate_install: candidate },
        probe: { state: 'reachable', candidate_install: candidate, proof: 'synthetic', expires_at },
        'begin-setup': { state: 'setup_required', active_install: active, setup_url: url,
          setup_request_id: request.request_id, expires_at },
        deactivate: {},
      };
      const data = { protocol: installation.protocol, action: action.replace('-', '_'), ...results[action] };
      resolve({ stdout: JSON.stringify({ schema_version: 1, status: 'ready', data }) });
      if (action === 'probe') probed.resolve();
    } } };
    return Object.assign(promise, { child });
  };
  let dispose;
  t.after(async () => {
    await dispose?.();
    delete globalThis[execKey];
    if (previousHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousHome;
  });

  const entry = new URL('../scripts/lib/coremail-host/coremail.mjs?test=connect', import.meta.url);
  const imports = new Map([
    ['node:child_process', 'import { promisify } from "node:util"; export function execFile() {} ' +
      'execFile[promisify.custom] = globalThis[Symbol.for("forge.test.coremail-connect-exec")];'],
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
    return source ? { url: `data:${type},${encodeURIComponent(source)}`, shortCircuit: true } : nextResolve(specifier, context);
  } });
  t.after(() => hook.deregister());
  const { apply } = await import(entry.href);

  const agent = { session: { header: { id: 'compose' } } };
  const browserPeer = { principal: { kind: 'owner' } };
  const peer = { principal: { kind: 'owner' } };
  let handle;
  apply({
    profileContext: { name: 'web' }, agents: { list: () => [agent], get: () => agent },
    get(service) { return service === 'iam' ? { getIdentityProfile: () => ({ name: ' Zhang San ', email: ['zhangsan', 'example.com'].join('@') }) } : undefined; },
    connection: { browserPeer, admit: () => ({ peer }) }, on() {},
    webServer: { register({ handler }) { handle = handler; return () => {}; } },
    logger: { warn: assert.fail }, effect(callback) { dispose = callback(); },
  });
  const call = (method, action = '') => {
    const req = { method, url: '/api/forge-coremail/client?session=compose' + action, headers: { 'x-forge-coremail-session': '1' } };
    const res = { setHeader() {}, end(body) { this.body = body; } };
    handle(req, res);
    return res;
  };
  await probed.promise;
  await new Promise(setImmediate);
  assert.equal(call('GET').statusCode, 200);
  const probeTimeout = process.platform === 'win32' ? 10_000 : 5_000;
  assert.equal(calls.get('probe').wireTimeout, probeTimeout);
  assert.equal(calls.get('probe').processTimeout, probeTimeout + 2_500);

  assert.equal(call('POST', '&action=connect').statusCode, 202);
  assert.equal(JSON.parse(call('GET').body).pending, true);
  const setup = calls.get('begin-setup');
  assert.equal(setup.wireTimeout, 120_000);
  assert.equal(setup.processTimeout, 122_500);
  assert.deepEqual(setup.request.identity_hint, { name: 'Zhang San', email: ['zhangsan', 'example.com'].join('@') });
  await new Promise(setImmediate);
  assert.equal(JSON.parse(call('GET').body).url, url);
  assert.equal(call('POST', '&action=cancel').statusCode, 202);
  await new Promise(setImmediate);
  assert.equal(setup.signal.aborted, true);
  assert.ok(calls.has('deactivate'));
  // A release carries its own short budget instead of the acquisition default.
  assert.deepEqual(releases.at(-1), { wireTimeout: 10_000, processTimeout: 12_500 });
});

test('the signed v2 installation matches the employee package and uses a 32-character build identifier',
  { skip: !target }, async () => {
    using temp = mkdtempDisposableSync(join(tmpdir(), 'forge-coremail-installation-'));
    const home = realpathSync(temp.path);
    const trust = join(home, 'trust');
    const protocol = 'coremail-managed-v2';
    const version = '1.2.3';
    const installId = sha256('staged candidate');
    const root = join(home, protocol, 'versions', version);
    const entry = 'node_modules/coremail/bin/cli.js';
    const managed = 'scripts/coremail-managed.js';
    const managedEntry = `node_modules/coremail/${managed}`;
    const put = (path, bytes) => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, bytes);
    };
    put(join(root, entry), 'cli');
    put(join(root, managedEntry), 'managed');
    const profile = { schema: 'fixture', probe: 'https://mail.corp.example/' };
    const policyBytes = '{"allow":[]}';
    put(join(root, 'enterprise-profile.json'), JSON.stringify(profile, null, 2));
    put(join(root, 'recipient-policy.json'), policyBytes);
    const manifest = JSON.stringify({ version, entry, files: [
      { path: entry, sha256: sha256('cli'), bytes: 3 },
      { path: managedEntry, sha256: sha256('managed'), bytes: 7 },
    ] });
    put(join(root, 'offline-manifest.json'), manifest);
    const nodeSha = sha256('node');
    put(join(home, 'forge-coremail-node', nodeSha + (process.platform === 'win32' ? '.exe' : '')), 'node');
    put(join(home, 'profiles', 'web', 'forge-coremail.json'), JSON.stringify({ version, installId, protocol }));
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    put(join(trust, 'release.pem'), publicKey.export({ type: 'spki', format: 'pem' }));
    const packageSha = sha256('application');
    const runtimeSha = sha256('offline archive');

    function prepare(buildId) {
      // Keys are in canonical order for the closure signature and receipt.
      const payload = {
        checked: { runtime: {
          assets: { application: { sha256: packageSha } }, build_id: buildId, dsh_mail: { version },
          managed: { path: managed, sha256: sha256('managed'), shared: { protocol } },
          offline: { manifest_sha256: sha256(manifest), sha256: runtimeSha },
        } },
        release: { version }, schema: 'coremail-forge-closure-payload-v1',
        spec: { components: { node: { artifact: { bytes: 4, sha256: nodeSha } } }, evidence: 'native', target },
      };
      const envelope = JSON.stringify({
        algorithm: 'ed25519', key_id: sha256(publicKey.export({ type: 'spki', format: 'der' })), payload,
        schema: 'coremail-forge-closure-v1',
        signature: sign(null, Buffer.from(`Coremail Forge closure v1\0${JSON.stringify(payload)}`), privateKey).toString('base64'),
      });
      put(join(root, 'activation-evidence', 'forge-closure.json'), envelope);
      put(join(root, 'installation.json'), JSON.stringify({
        version, install_id: installId, runtime_sha256: runtimeSha, distribution_sha256: sha256(envelope),
      }));
      return sha256(envelope);
    }

    const buildId = `sha256:${'a'.repeat(32)}`;
    const read = (approved) => readCoremailInstallation(home, 'web', trust, new AbortController().signal, approved);
    const approved = {
      closureSha256: prepare(buildId),
      enterpriseProfileContentSha256: sha256(JSON.stringify({ probe: profile.probe, schema: profile.schema })),
      recipientPolicySha256: sha256(policyBytes),
    };
    const installation = await read(approved);
    assert.deepEqual(installation.activeRef, {
      version, install_id: sha256(JSON.stringify([version, buildId, `sha256:${packageSha}`, `sha256:${sha256('cli')}`])),
    });
    for (const field of Object.keys(approved)) {
      assert.equal(await read({ ...approved, [field]: 'f'.repeat(64) }), null, field);
    }
    const invalidBuildClosure = prepare(`sha256:${'a'.repeat(64)}`);
    await assert.rejects(read({ ...approved, closureSha256: invalidBuildClosure }), /COREMAIL_INSTALL_UNVERIFIED/);
  });

test('the preparation CLI runs the approved closure and keeps Node outside the staging directory', { skip: !target }, () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), 'forge-coremail-preparation-'));
  const home = realpathSync(scratch.path);
  const trust = join(home, 'trust');
  const materials = join(home, 'components', 'coremail');
  const protocol = 'coremail-managed-v2';
  const version = '1.2.3';
  const installId = sha256('candidate');
  const managed = 'scripts/coremail-managed.js';
  const entry = 'node_modules/coremail/bin/cli.js';
  const put = (file, bytes) => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, bytes);
  };
  const archive = (name, files) => {
    const root = join(home, name);
    for (const [path, body] of Object.entries(files)) put(join(root, path), body);
    return execFileSync('tar', ['-czf', '-', '-C', root, ...Object.keys(files)]);
  };
  const manifest = JSON.stringify({ entry });
  const reply = { schema_version: 1, status: 'ready', data: {
    protocol, action: 'prepare', state: 'prepared',
    installation: { version, install_id: installId }, candidate_install: { version, install_id: installId },
  } };
  const program = 'process.stdout.write(' + JSON.stringify(JSON.stringify(reply)) + ');';
  const offline = archive('offline', { 'offline-manifest.json': manifest, ['node_modules/coremail/' + managed]: program });
  const platform = writeBundleTarball([{ path: 'release-payload.tgz', body: archive('platform', { 'runtime.tgz': offline }) }]);
  const node = Buffer.from('approved Node bytes');
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  put(join(trust, 'release.pem'), publicKey.export({ type: 'spki', format: 'pem' }));
  const payload = {
    checked: { runtime: {
      assets: { platform: { bytes: platform.length, name: 'platform.tgz', sha256: sha256(platform) } },
      managed: { path: managed, sha256: sha256(program), shared: { protocol } },
      offline: { bytes: offline.length, manifest_sha256: sha256(manifest), path: 'runtime.tgz', sha256: sha256(offline) },
    } },
    schema: 'coremail-forge-closure-payload-v1',
    spec: { components: { node: { artifact: { bytes: node.length, file: 'node.bin', sha256: sha256(node) } } }, evidence: 'native', target },
  };
  const signature = sign(null, Buffer.concat([Buffer.from('Coremail Forge closure v1\0'),
    Buffer.from(JSON.stringify(payload))]), privateKey).toString('base64');
  const envelope = {
    algorithm: 'ed25519',
    key_id: sha256(publicKey.export({ type: 'spki', format: 'der' })),
    payload,
    schema: 'coremail-forge-closure-v1',
    signature,
  };
  const files = {
    'forge-closure.json': JSON.stringify(envelope, null, 2),
    'platform.tgz': platform, 'node.bin': node, 'enterprise-profile.json': '{}', 'recipient-policy.json': '{}',
  };
  for (const [name, bytes] of Object.entries(files)) put(join(materials, name), bytes);
  put(join(materials, 'manifest.json'), JSON.stringify({ files: Object.keys(files).map((file) => ({ file })) }));
  const directory = process.platform === 'win32' ? join(home, 'Profiles', 'Web') : join(home, 'profiles', 'web');
  mkdirSync(directory, { recursive: true });

  const observed = join(home, 'launched-node');
  const windowsAppData = join(home, 'Windows Roaming AppData');
  const preload = join(home, 'lock-launched-node.mjs');
  put(preload, [
    "import childProcess from 'node:child_process';",
    "import fs from 'node:fs/promises';",
    "import { writeFileSync } from 'node:fs';",
    "import { syncBuiltinESMExports } from 'node:module';",
    "import { dirname } from 'node:path';",
    "import { promisify } from 'node:util';",
    'const execute = promisify(childProcess.execFile);',
    'const launch = childProcess.execFile.bind(childProcess);',
    'let launched;',
    'launch[promisify.custom] = (file, args, options) => {',
    '  launched = file;',
    '  writeFileSync(' + JSON.stringify(observed) + ', JSON.stringify({ file, appData: options.env.APPDATA }));',
    '  return execute(process.execPath, args, options);',
    '};',
    'childProcess.execFile = launch;',
    'const remove = fs.rm;',
    'fs.rm = (path, options) => {',
    "  if (launched && dirname(launched) === path) throw Object.assign(new Error('locked executable'), { code: 'EPERM' });",
    '  return remove(path, options);',
    '};',
    'syncBuiltinESMExports();',
  ].join('\n'));
  const launcher = new URL('../scripts/prepare-coremail.mjs', import.meta.url);
  const run = (closureSha256 = sha256(JSON.stringify(envelope))) => spawnSync(process.execPath,
    ['--import', pathToFileURL(preload).href, realpathSync(launcher), home, home, 'web', sha256('{}'), sha256('{}'), closureSha256],
  { encoding: 'utf8', env: { ...process.env, COREMAIL_MANAGED_TRUST_DIR: trust, APPDATA: windowsAppData }, timeout: 10_000 });
  const persistent = join(home, 'forge-coremail-node', sha256(node) + (process.platform === 'win32' ? '.exe' : ''));

  const mismatched = run(sha256('a different approved closure'));
  assert.equal(mismatched.status, 1, mismatched.stdout);
  assert.equal(mismatched.stderr.trim(), 'COREMAIL_PREPARATION_FAILED CLOSURE_MISMATCH');
  assert.equal(existsSync(observed), false);
  assert.equal(existsSync(persistent), false);
  assert.equal(existsSync(join(directory, 'forge-coremail.json')), false);

  // A signed closure whose offline manifest names an entry outside the
  // staging area is refused before anything is written.
  const variantRun = (offlineBytes, manifestText, mutate = undefined) => {
    const wrapper = archive('platform-variant-' + sha256(offlineBytes).slice(0, 8), { 'runtime.tgz': offlineBytes });
    const nextPlatform = writeBundleTarball([{ path: 'release-payload.tgz', body: wrapper }]);
    const nextPayload = JSON.parse(JSON.stringify(payload));
    nextPayload.checked.runtime.assets.platform = { bytes: nextPlatform.length, name: 'platform.tgz', sha256: sha256(nextPlatform) };
    nextPayload.checked.runtime.offline = { ...nextPayload.checked.runtime.offline,
      bytes: offlineBytes.length, manifest_sha256: sha256(manifestText), sha256: sha256(offlineBytes) };
    mutate?.(nextPayload);
    const nextEnvelope = { ...envelope, payload: nextPayload,
      signature: sign(null, Buffer.concat([Buffer.from('Coremail Forge closure v1\0'), Buffer.from(JSON.stringify(nextPayload))]), privateKey).toString('base64') };
    put(join(materials, 'platform.tgz'), nextPlatform);
    put(join(materials, 'forge-closure.json'), JSON.stringify(nextEnvelope, null, 2));
    return run(sha256(JSON.stringify(nextEnvelope)));
  };
  const traversalManifest = JSON.stringify({ entry: '../escape/node_modules/coremail/bin/cli.js' });
  const traversal = variantRun(archive('offline-traversal', { 'offline-manifest.json': traversalManifest,
    ['node_modules/coremail/' + managed]: program }), traversalManifest);
  assert.equal(traversal.status, 1, traversal.stdout);
  assert.equal(traversal.stderr.trim(), 'COREMAIL_PREPARATION_FAILED ARCHIVE_PATH_INVALID');
  assert.equal(existsSync(join(home, 'escape')), false);
  // A signed closure whose offline manifest names a one-segment entry resolves
  // the application directory to the staging area's parent. In companion mode
  // the companion archive must not be expanded there, outside the cleanup.
  const shallowManifest = JSON.stringify({ entry: 'cli.js' });
  const companionMember = 'companion-payload.txt';
  const companion = archive('companion-shallow', { [companionMember]: 'companion bytes' });
  put(join(materials, 'companion.tgz'), companion);
  put(join(materials, 'manifest.json'), JSON.stringify({ files: [...Object.keys(files), 'companion.tgz'].map((file) => ({ file })) }));
  const shallow = variantRun(archive('offline-shallow', { 'offline-manifest.json': shallowManifest,
    ['node_modules/coremail/' + managed]: program }), shallowManifest, (next) => {
    next.checked.runtime.managed = { ...next.checked.runtime.managed, source: 'companion' };
    // Keys stay in canonical order so the envelope hash matches the CLI's.
    next.spec.components = { managed: { artifact: { bytes: companion.length, file: 'companion.tgz', sha256: sha256(companion) } }, node: next.spec.components.node };
  });
  assert.equal(shallow.status, 1, shallow.stdout);
  assert.equal(shallow.stderr.trim(), 'COREMAIL_PREPARATION_FAILED RUNTIME_INVALID');
  assert.equal(existsSync(join(home, companionMember)), false);
  put(join(materials, 'manifest.json'), JSON.stringify({ files: Object.keys(files).map((file) => ({ file })) }));
  // The untampered approved closure is back in place for the remaining cases.
  put(join(materials, 'platform.tgz'), platform);
  put(join(materials, 'forge-closure.json'), JSON.stringify(envelope, null, 2));

  for (let attempt = 0; attempt < 2; attempt++) {
    const result = run();
    assert.ok(existsSync(observed), 'preparation must reach the Node launch');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), 'staged');
    const receipt = JSON.parse(readFileSync(join(directory, 'forge-coremail.json'), 'utf8'));
    assert.deepEqual(receipt, { protocol, version, installId });
    const { file, appData } = JSON.parse(readFileSync(observed, 'utf8'));
    assert.equal(relative(persistent, file), '');
    assert.equal(appData, windowsAppData);
    assert.deepEqual(readFileSync(persistent), node);
  }
  writeFileSync(persistent, 'modified Node');
  assert.equal(run().status, 1);
  assert.equal(readFileSync(persistent, 'utf8'), 'modified Node');

  writeFileSync(persistent, node);
  const redirected = join(home, 'redirected-profile');
  renameSync(directory, redirected);
  symlinkSync(redirected, directory, process.platform === 'win32' ? 'junction' : 'dir');
  const existingReceipt = join(redirected, 'forge-coremail.json');
  writeFileSync(existingReceipt, 'existing receipt');
  assert.equal(run().status, 1);
  assert.equal(readFileSync(existingReceipt, 'utf8'), 'existing receipt');
});

test('deriveMailDomain strips standard mail host prefixes cleanly', () => {
  assert.equal(deriveMailDomain('https://mail.corp.example/coremail/'), 'corp.example');
  assert.equal(deriveMailDomain('https://webmail.sub.corp.example/'), 'sub.corp.example');
  assert.equal(deriveMailDomain('https://corp.example/'), 'corp.example');
  assert.equal(deriveMailDomain('not-a-url'), undefined);
});

test('desktop fusion derives oaAccount email hint, uses native one-step begin-setup, and gates /status & /connect behind IAM', { timeout: 5_000 }, async (t) => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), 'forge-coremail-native-'));
  const previousHome = process.env.DSH_HOME;
  const previousLocalDir = process.env.COREMAIL_LOCAL_DIR;
  process.env.DSH_HOME = scratch.path;
  process.env.COREMAIL_LOCAL_DIR = join(scratch.path, 'coremail-local');
  const execKey = Symbol.for('forge.test.coremail-native-exec');
  const candidate = { version: '1.2.3', install_id: 'a'.repeat(64) };
  const active = { version: candidate.version, install_id: 'b'.repeat(64) };
  const installation = {
    protocol: 'coremail-managed-v2',
    ref: candidate,
    activeRef: active,
    app: join('node_modules', 'coremail'),
    node: process.execPath,
    program: join(scratch.path, 'provider.mjs'),
    clientSha256: sha256('client'),
    webmailUrl: 'https://mail.corp.example/coremail/',
    mailDomain: 'corp.example',
  };
  const calls = [];
  let rejectFirstNative = true;
  let iamReady = false;
  let dispose;
  const probed = Promise.withResolvers();
  const nativeDone = Promise.withResolvers();

  globalThis[execKey] = (_node, [_program, action], { env, timeout }) => {
    const { promise, resolve, reject } = Promise.withResolvers();
    const child = {
      stdin: {
        on() {},
        end(input) {
          const request = JSON.parse(input);
          calls.push({ action, request, env, timeout });
          if (action === 'status') {
            return resolve({ stdout: JSON.stringify({ schema_version: 1, status: 'ready', data: { protocol: installation.protocol, action: 'status', state: 'prepared' } }) });
          }
          if (action === 'probe') {
            probed.resolve();
            return resolve({ stdout: JSON.stringify({ schema_version: 1, status: 'ready', data: { protocol: installation.protocol, action: 'probe', state: 'reachable', candidate_install: candidate, proof: 'p'.repeat(64), expires_at: Date.now() + 60_000 } }) });
          }
          if (action === 'begin-setup') {
            if (request.mode === 'native' && rejectFirstNative) {
              rejectFirstNative = false;
              return reject(Object.assign(new Error('unsupported mode'), { stdout: JSON.stringify({ code: 'INPUT_INVALID' }) }));
            }
            if (request.mode === 'native') nativeDone.resolve();
            return resolve({
              stdout: JSON.stringify({
                schema_version: 1,
                status: 'ready',
                data: request.mode === 'native'
                  ? { protocol: installation.protocol, action: 'begin_setup', state: 'connected', active_install: active, setup_request_id: request.request_id }
                  : { protocol: installation.protocol, action: 'begin_setup', state: 'setup_required', active_install: active, setup_request_id: request.request_id, setup_url: 'http://127.0.0.1:31002/coremail/connect#' + 'f'.repeat(64), expires_at: Date.now() + 60_000 },
              }),
            });
          }
          return resolve({ stdout: JSON.stringify({ schema_version: 1, status: 'ready', data: { protocol: installation.protocol, action } }) });
        },
      },
    };
    return Object.assign(promise, { child });
  };
  t.after(async () => {
    await dispose?.();
    delete globalThis[execKey];
    if (previousHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousHome;
    if (previousLocalDir === undefined) delete process.env.COREMAIL_LOCAL_DIR;
    else process.env.COREMAIL_LOCAL_DIR = previousLocalDir;
  });

  const entry = new URL('../scripts/lib/coremail-host/coremail.mjs?test=native-fusion', import.meta.url);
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
  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      const source = context.parentURL === entry.href && imports.get(specifier);
      const type = context.importAttributes.type === 'json' ? 'application/json' : 'text/javascript';
      return source ? { url: 'data:' + type + ',' + encodeURIComponent(source), shortCircuit: true } : nextResolve(specifier, context);
    },
  });
  t.after(() => hook.deregister());
  const { apply } = await import(entry.href);

  const browserPeer = { principal: { kind: 'owner' } };
  const webServerPeer = { principal: { kind: 'owner' } };
  let admitResult = () => ({ peer: webServerPeer });
  let handle;
  apply({
    profileContext: { name: 'heluo-desktop' },
    agents: { list: () => [], get: () => undefined },
    get(service) {
      if (service !== 'iam') return undefined;
      return {
        getIdentityProfile: () => ({ name: 'Li Si', oaAccount: 'lisi' }),
        getSession: () => (iamReady ? { status: 'ready', signedIn: true, principal: { issuer: 'iam-corp-issuer', subject: 'lisi' } } : { status: 'signed-out', signedIn: false }),
        getView: () => (iamReady ? { state: 'ready', signedIn: true, sessionBinding: 'bind-1' } : { state: 'signed-out', signedIn: false }),
      };
    },
    connection: { browserPeer, admit: (req) => admitResult(req) },
    on() {},
    webServer: { register({ handler }) { handle = handler; return () => {}; } },
    logger: { warn: assert.fail },
    effect(callback) { dispose = callback(); },
  });

  const callHttp = async (method, url, body) => {
    const req = {
      method,
      url,
      headers: { 'x-forge-coremail-session': '1' },
      ...(body !== undefined ? { body } : {}),
    };
    let done;
    const settled = new Promise((r) => { done = r; });
    const res = {
      writableEnded: false,
      headers: {},
      setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
      end(chunk) {
        this.body = chunk;
        this.writableEnded = true;
        done();
      },
    };
    handle(req, res);
    await settled;
    return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
  };

  // Connection admission enforces owner principal even when peer !== browserPeer
  admitResult = () => ({ peer: { principal: { kind: 'guest' } } });
  assert.equal((await callHttp('GET', '/api/forge-coremail/status')).status, 403);
  admitResult = () => ({ rejection: 401 });
  assert.equal((await callHttp('GET', '/api/forge-coremail/status')).status, 401);
  admitResult = () => ({ peer: null });
  assert.equal((await callHttp('GET', '/api/forge-coremail/status')).status, 503);
  admitResult = () => ({ peer: webServerPeer });

  // IAM gate blocks /status and /connect before IAM is ready
  const unauthStatus = await callHttp('GET', '/api/forge-coremail/status');
  assert.equal(unauthStatus.status, 403);
  assert.equal(unauthStatus.body.error.code, 'IAM_SESSION_REQUIRED');
  const unauthConnect = await callHttp('POST', '/api/forge-coremail/connect', { action: 'connect' });
  assert.equal(unauthConnect.status, 403);

  // Ready IAM allows /status -> reachable & unconnected with derived oaAccount + mailDomain hint
  iamReady = true;
  const readyStatus = await callHttp('GET', '/api/forge-coremail/status');
  await probed.promise;
  assert.equal(readyStatus.status, 200);
  assert.deepEqual(readyStatus.body, {
    available: true,
    reachable: true,
    state: 'unconnected',
    accountHint: ['lisi', 'corp.example'].join('@'),
  });

  // Reset fallback flag so onboarding connect exercises native mode and succeeds
  rejectFirstNative = false;
  const startedConnect = await callHttp('POST', '/api/forge-coremail/connect', { action: 'connect' });
  assert.equal(startedConnect.status, 202);
  assert.equal(startedConnect.body.state, 'connecting');
  await nativeDone.promise;
  await new Promise(setImmediate);

  const nativeCall = calls.find((c) => c.action === 'begin-setup' && c.request.mode === 'native');
  assert.ok(nativeCall);
  assert.equal(nativeCall.request.timeout_ms, 300_000);
  assert.deepEqual(nativeCall.request.identity_hint, { name: 'Li Si', email: ['lisi', 'corp.example'].join('@') });
  assert.equal(nativeCall.env.COREMAIL_LOCAL_DIR, process.env.COREMAIL_LOCAL_DIR);

  const postConnectStatus = await callHttp('GET', '/api/forge-coremail/status');
  assert.equal(postConnectStatus.status, 200);
  assert.equal(postConnectStatus.body.state, 'connected');
});

test('onboarding /connect falls back on INPUT_INVALID for legacy providers without identity_hint or native mode', { timeout: 5_000 }, async (t) => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), 'forge-coremail-onboarding-fallback-'));
  const previousHome = process.env.DSH_HOME;
  const previousLocalDir = process.env.COREMAIL_LOCAL_DIR;
  process.env.DSH_HOME = scratch.path;
  process.env.COREMAIL_LOCAL_DIR = join(scratch.path, 'coremail-local');
  const execKey = Symbol.for('forge.test.coremail-onboarding-fallback-exec');
  const candidate = { version: '1.22.3', install_id: 'a'.repeat(64) };
  const active = { version: candidate.version, install_id: 'b'.repeat(64) };
  const installation = {
    protocol: 'coremail-managed-v2',
    ref: candidate,
    activeRef: active,
    app: join('node_modules', 'coremail'),
    node: process.execPath,
    program: join(scratch.path, 'provider.mjs'),
    clientSha256: sha256('client'),
    mailDomain: 'corp.example',
  };
  const beginSetupRequests = [];
  const deactivatedSetupIds = [];
  let allowNativeWithoutHint = true;
  let settledConnect = Promise.withResolvers();
  let dispose;
  const setupUrl = ['http:', '', '127.0.0.1:31003', 'coremail', 'connect#' + 'c'.repeat(64)].join('/');

  globalThis[execKey] = (_node, [_program, action]) => {
    const { promise, resolve, reject } = Promise.withResolvers();
    const child = {
      stdin: {
        on() {},
        end(input) {
          const request = JSON.parse(input);
          if (action === 'status') {
            return resolve({ stdout: JSON.stringify({ schema_version: 1, status: 'ready', data: { protocol: installation.protocol, action: 'status', state: 'prepared' } }) });
          }
          if (action === 'probe') {
            return resolve({ stdout: JSON.stringify({ schema_version: 1, status: 'ready', data: { protocol: installation.protocol, action: 'probe', state: 'reachable', candidate_install: candidate, proof: 'p'.repeat(64), expires_at: Date.now() + 60_000 } }) });
          }
          if (action === 'begin-setup') {
            beginSetupRequests.push(request);
            if (request.identity_hint !== undefined) {
              return reject(Object.assign(new Error('invalid hint'), { stdout: JSON.stringify({ code: 'INPUT_INVALID' }) }));
            }
            if (request.mode === 'native') {
              if (!allowNativeWithoutHint) {
                return reject(Object.assign(new Error('invalid mode'), { stdout: JSON.stringify({ code: 'INPUT_INVALID' }) }));
              }
              return resolve({
                stdout: JSON.stringify({
                  schema_version: 1,
                  status: 'ready',
                  data: { protocol: installation.protocol, action: 'begin_setup', state: 'connected', active_install: active, setup_request_id: request.request_id },
                }),
              });
            }
            return resolve({
              stdout: JSON.stringify({
                schema_version: 1,
                status: 'ready',
                data: {
                  protocol: installation.protocol,
                  action: 'begin_setup',
                  state: 'setup_required',
                  active_install: active,
                  setup_request_id: request.request_id,
                  setup_url: setupUrl,
                  expires_at: Date.now() + 60_000,
                },
              }),
            });
          }
          if (action === 'deactivate') {
            if (request.setup_request_id) deactivatedSetupIds.push(request.setup_request_id);
            settledConnect.resolve();
          }
          return resolve({ stdout: JSON.stringify({ schema_version: 1, status: 'ready', data: { protocol: installation.protocol, action } }) });
        },
      },
    };
    return Object.assign(promise, { child });
  };
  t.after(async () => {
    await dispose?.();
    delete globalThis[execKey];
    if (previousHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousHome;
    if (previousLocalDir === undefined) delete process.env.COREMAIL_LOCAL_DIR;
    else process.env.COREMAIL_LOCAL_DIR = previousLocalDir;
  });

  const entry = new URL('../scripts/lib/coremail-host/coremail.mjs?test=onboarding-fallback', import.meta.url);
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
  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      const source = context.parentURL === entry.href && imports.get(specifier);
      const type = context.importAttributes.type === 'json' ? 'application/json' : 'text/javascript';
      return source ? { url: 'data:' + type + ',' + encodeURIComponent(source), shortCircuit: true } : nextResolve(specifier, context);
    },
  });
  t.after(() => hook.deregister());
  const { apply } = await import(entry.href);

  let handle;
  apply({
    profileContext: { name: 'heluo-desktop' },
    agents: { list: () => [], get: () => undefined },
    get(service) {
      if (service !== 'iam') return undefined;
      return {
        getIdentityProfile: () => ({ name: 'Wang Wu', oaAccount: 'wangwu' }),
        getSession: () => ({ status: 'ready', signedIn: true, principal: { issuer: 'iam-corp-issuer', subject: 'wangwu' } }),
        getView: () => ({ state: 'ready', signedIn: true, sessionBinding: 'bind-2' }),
      };
    },
    connection: {
      browserPeer: { principal: { kind: 'owner' } },
      admit: () => ({ peer: { principal: { kind: 'owner' } } }),
    },
    on() {},
    webServer: { register({ handler }) { handle = handler; return () => {}; } },
    logger: { warn: assert.fail },
    effect(callback) { dispose = callback(); },
  });

  const callHttp = async (method, url, body) => {
    const req = { method, url, headers: { 'x-forge-coremail-session': '1' }, ...(body !== undefined ? { body } : {}) };
    let done;
    const settled = new Promise((r) => { done = r; });
    const res = {
      writableEnded: false,
      setHeader() {},
      end(chunk) { this.body = chunk; this.writableEnded = true; done(); },
    };
    handle(req, res);
    await settled;
    return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
  };

  // Case 1: provider rejects identity_hint but supports native mode -> succeeds on retry without hint
  assert.equal((await callHttp('POST', '/api/forge-coremail/connect', { action: 'connect' })).status, 202);
  await settledConnect.promise;
  await new Promise(setImmediate);
  assert.equal(beginSetupRequests.length, 2);
  assert.equal(beginSetupRequests[0].mode, 'native');
  assert.ok(beginSetupRequests[0].identity_hint);
  assert.equal(beginSetupRequests[1].mode, 'native');
  assert.equal(beginSetupRequests[1].identity_hint, undefined);
  assert.equal((await callHttp('GET', '/api/forge-coremail/status')).body.state, 'connected');

  // Case 2: legacy provider (e.g. 1.22.3) rejects both mode: 'native' and identity_hint -> falls back cleanly
  allowNativeWithoutHint = false;
  beginSetupRequests.length = 0;
  deactivatedSetupIds.length = 0;
  settledConnect = Promise.withResolvers();
  assert.equal((await callHttp('POST', '/api/forge-coremail/connect', { action: 'connect' })).status, 202);
  await settledConnect.promise;
  await new Promise(setImmediate);
  assert.equal(beginSetupRequests.length, 4);
  assert.equal(beginSetupRequests[3].mode, undefined);
  assert.equal(beginSetupRequests[3].identity_hint, undefined);
  assert.equal(deactivatedSetupIds.length, 1);
  const fallbackStatus = await callHttp('GET', '/api/forge-coremail/status');
  assert.equal(fallbackStatus.status, 200);
  assert.equal(fallbackStatus.body.state, 'unconnected');
  assert.equal(fallbackStatus.body.error, 'COREMAIL_MANUAL_SETUP_REQUIRED');
});

test('desktop fusion advertises standby header when no live agent exists and mounts on demand via action=activate', { timeout: 5_000 }, async (t) => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), 'forge-coremail-on-demand-'));
  const previousHome = process.env.DSH_HOME;
  process.env.DSH_HOME = scratch.path;
  const execKey = Symbol.for('forge.test.coremail-on-demand-exec');
  const candidate = { version: '1.2.3', install_id: 'a'.repeat(64) };
  const active = { version: candidate.version, install_id: 'b'.repeat(64) };
  const appRoot = join(scratch.path, 'node_modules', 'coremail');
  const mailEntry = join(appRoot, 'src', 'managed', 'dsh-host.js');
  const clientUrl = `/api/dsh-mail/managed-client/${'c'.repeat(48)}.js`;
  mkdirSync(dirname(mailEntry), { recursive: true });
  writeFileSync(mailEntry, `export function apply() { return { client_url: ${JSON.stringify(clientUrl)}, dispose() {} }; }\n`);
  const installation = {
    protocol: 'coremail-managed-v2',
    ref: candidate,
    activeRef: active,
    app: join('node_modules', 'coremail'),
    node: process.execPath,
    program: join(scratch.path, 'provider.mjs'),
    clientSha256: sha256('client'),
  };
  let iamReady = false;
  let dispose;
  let mounted = Promise.withResolvers();
  let preparedReady = Promise.withResolvers();

  globalThis[execKey] = (_node, [_program, action]) => {
    const { promise, resolve } = Promise.withResolvers();
    const child = {
      stdin: {
        on() {},
        end(input) {
          const request = JSON.parse(input);
          const expires_at = Date.now() + 120_000;
          if (action === 'status') {
            preparedReady.resolve();
            return resolve({ stdout: JSON.stringify({ schema_version: 1, status: 'ready', data: { protocol: installation.protocol, action: 'status', state: 'running', active_install: active } }) });
          }
          if (action === 'probe') {
            return resolve({ stdout: JSON.stringify({ schema_version: 1, status: 'ready', data: { protocol: installation.protocol, action: 'probe', state: 'reachable', active_install: active, proof: 'p'.repeat(64), expires_at } }) });
          }
          if (action === 'activate') {
            if (request.owner?.session_id === 'restored-session') mounted.resolve();
            return resolve({
              stdout: JSON.stringify({
                schema_version: 1,
                status: 'ready',
                data: {
                  protocol: installation.protocol,
                  action: 'activate',
                  state: 'running',
                  health: 'healthy',
                  grant: 'grant-on-demand',
                  instance: { id: 'inst-1', port: 4010 },
                  expires_at,
                  mailbox: 'ready',
                  active_install: active,
                  dsh_mail: {
                    plugin_id: 'dsh-mail',
                    version: active.version,
                    entry: mailEntry,
                    nodePath: installation.node,
                    client_sha256: installation.clientSha256,
                    [['zy', 'Mail', 'Root'].join('')]: appRoot,
                  },
                },
              }),
            });
          }
          return resolve({
            stdout: JSON.stringify({
              schema_version: 1,
              status: 'ready',
              data: { protocol: installation.protocol, action, state: 'released', revoked: true, stop_state: 'still_in_use' },
            }),
          });
        },
      },
    };
    return Object.assign(promise, { child });
  };
  t.after(async () => {
    await dispose?.();
    delete globalThis[execKey];
    if (previousHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousHome;
  });

  const entry = new URL('../scripts/lib/coremail-host/coremail.mjs?test=on-demand', import.meta.url);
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
  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      const source = context.parentURL === entry.href && imports.get(specifier);
      const type = context.importAttributes.type === 'json' ? 'application/json' : 'text/javascript';
      return source ? { url: 'data:' + type + ',' + encodeURIComponent(source), shortCircuit: true } : nextResolve(specifier, context);
    },
  });
  t.after(() => hook.deregister());
  const { apply } = await import(entry.href);

  const liveAgents = new Map();
  const listeners = new Map();
  let handle;
  apply({
    profileContext: { name: 'heluo-desktop' },
    agents: { list: () => [...liveAgents.values()], get: (id) => liveAgents.get(id) },
    get(service) {
      if (service !== 'iam') return undefined;
      return {
        getSession: () => (iamReady ? { status: 'ready', signedIn: true, principal: { issuer: 'iam-corp', subject: 'ci-user' } } : { status: 'signed-out', signedIn: false }),
        getView: () => (iamReady ? { state: 'ready', signedIn: true, sessionBinding: 'bind-ondemand' } : { state: 'signed-out', signedIn: false }),
      };
    },
    connection: {
      browserPeer: { principal: { kind: 'owner' } },
      admit: () => ({ peer: { principal: { kind: 'owner' } } }),
    },
    on(event, fn) { listeners.set(event, fn); },
    webServer: { register({ handler }) { handle = handler; return () => {}; } },
    logger: { warn: assert.fail },
    effect(callback) { dispose = callback(); },
  });

  const callClient = (method, query) => {
    const req = { method, url: `/api/forge-coremail/client?${query}`, headers: { 'x-forge-coremail-session': '1' } };
    const headers = {};
    const res = {
      setHeader(k, v) { headers[k.toLowerCase()] = v; },
      end(body) { this.body = body; },
    };
    handle(req, res);
    return { status: res.statusCode, headers, body: res.body ? JSON.parse(res.body) : null };
  };

  await preparedReady.promise;
  await new Promise(setImmediate);

  // IAM signed out -> 204 without standby header, activation rejected with 204
  const signedOutGet = callClient('GET', 'session=restored-session');
  assert.equal(signedOutGet.status, 204);
  assert.equal(signedOutGet.headers['x-forge-coremail-standby'], undefined);
  assert.equal(callClient('POST', 'session=restored-session&action=activate').status, 204);

  // IAM ready -> 204 WITH standby header, action=activate mounts on demand
  iamReady = true;
  const standbyGet = callClient('GET', 'session=restored-session');
  assert.equal(standbyGet.status, 204);
  assert.equal(standbyGet.headers['x-forge-coremail-standby'], '1');

  assert.equal(callClient('POST', 'session=restored-session&action=activate').status, 202);
  await mounted.promise;
  const deadline = Date.now() + 2_000;
  let activeGet = callClient('GET', 'session=restored-session');
  while (activeGet.status !== 200 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 10));
    activeGet = callClient('GET', 'session=restored-session');
  }
  assert.equal(activeGet.status, 200);
  assert.equal(activeGet.body.url, clientUrl);

  // Real agent creation later takes over cleanly
  const realAgent = { session: { header: { id: 'restored-session' } } };
  liveAgents.set('restored-session', realAgent);
  listeners.get('agent/created')?.({ agent: realAgent });
  await new Promise((r) => setTimeout(r, 20));
});
