import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fs, { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { activeCliPolicyDirectory, prepareCliBinding } from '../src/cli-binding.mjs';
import { directoryIdentity, prepareCliStore } from '../src/cli-store-binding.mjs';
import { apply, createMemoryBackend, setIamClientSecret, setManagedIamClientSecret } from '../src/index.mjs';

const hash = (value) => createHash('sha256').update(value).digest('hex');
const policyFiles = ['index', 'installer', 'gate', 'store-protection', 'pipeline', 'rule-input'];
const dshVersion = '0.2.2-test';
const baseName = '@deepseek-ai/dsh-base';
const enterpriseName = '@heluo/forge-enterprise-bundle';
const policyName = '@heluo/forge-core-policy';
const patch = 'cordis.patch.yml';

function writePolicy(bundle, gate = 'current token policy') {
  const directory = join(bundle, 'node_modules', policyName);
  mkdirSync(join(directory, 'src'), { recursive: true });
  writeFileSync(join(directory, 'package.json'), JSON.stringify({ name: policyName, exports: { '.': './src/index.mjs' } }));
  for (const name of policyFiles) writeFileSync(join(directory, 'src', `${name}.mjs`), name === 'store-protection' ? gate : 'same policy source');
  return directory;
}

function writeBundle(directory, name, patches = `./${patch}`) {
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'package.json'), JSON.stringify({
    name, version: dshVersion, dsh: { bundle: { patch: patches } },
    ...(name === enterpriseName ? { forgeEnterprise: { verifiedDsh: dshVersion } } : {}),
  }));
  for (const file of [patches].flat()) {
    mkdirSync(dirname(join(directory, file)), { recursive: true });
    writeFileSync(join(directory, file), '[]\n');
  }
}

function fixture(t, name = 'web') {
  const home = mkdtempSync(join(tmpdir(), 'forge-cli-binding-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const dir = join(home, 'profiles', name);
  const enterprise = join(dir, 'node_modules', '@heluo', 'forge-enterprise-bundle');
  const entry = join(enterprise, 'node_modules', '@heluo', 'forge-core-credentials-keychain', 'src', 'index.mjs');
  mkdirSync(dirname(entry), { recursive: true });
  const bundles = [baseName, enterpriseName];
  const patchPath = join(dir, patch);
  const installDir = join(home, 'dsh');
  const installAnchor = join(installDir, 'package.json');
  const bootName = '@deepseek-ai/dsh-app-boot';
  const bootDir = join(installDir, 'node_modules', bootName);
  const baseDir = join(installDir, 'node_modules', baseName);
  mkdirSync(bootDir, { recursive: true });
  writeFileSync(installAnchor, JSON.stringify({ name: '@deepseek-ai/dsh', version: dshVersion, dependencies: { [baseName]: dshVersion, [bootName]: dshVersion } }));
  writeFileSync(join(bootDir, 'package.json'), JSON.stringify({ name: bootName, version: dshVersion, main: 'index.cjs' }));
  writeFileSync(join(bootDir, 'index.cjs'), `
    const { join, dirname } = require('node:path');
    const { existsSync, readFileSync } = require('node:fs');
    const { createRequire } = require('node:module');
    exports.resolveBundleDir = (label, name, anchor, profileDir) => [dirname(anchor), profileDir]
      .map(root => join(root, 'node_modules', name)).find(dir => existsSync(join(dir, 'package.json')));
    exports.bundlePatchPaths = (dir, bundle) => [bundle.patch].flat().map(file => join(dir, file));
    exports.loadOverlayPatches = (label, file) => JSON.parse(
      readFileSync(file, 'utf8').split('\\n').filter(line => !line.trimStart().startsWith('#')).join('\\n'),
    );
    exports.prepareProfilePatches = (ctx, patches) => patches;
    exports.resolvePluginResource = (name, source) => createRequire(source).resolve(name);
  `);
  writeBundle(baseDir, baseName);
  const resolution = { profileDir: dir, entries: [
    { name: baseName, packageDir: baseDir, version: dshVersion, declarer: installAnchor, scope: 'installation' },
    { name: bootName, packageDir: bootDir, version: dshVersion, declarer: installAnchor, scope: 'installation' },
  ] };
  const releaseRecord = '{"schema":1}';
  const target = join(dir, '.heluo-iam-cli-target.json');
  const activation = join(dir, '.heluo-iam-cli-binding.json');
  function receiptPath() {
    const { bindingId } = JSON.parse(readFileSync(activation, 'utf8'));
    return join(dir, `.heluo-iam-cli-binding-${bindingId}.json`);
  }
  const hasReceipt = () => existsSync(activation) && existsSync(receiptPath());
  writeFileSync(entry, '');
  writeFileSync(patchPath, '# defaults describe !!js expressions\n[]\n');
  writeFileSync(join(dir, 'cordis.yml'), '# generated DSH root\n[]\n');
  writeBundle(enterprise, enterpriseName);
  const writeManifest = () => writeFileSync(join(dir, 'package.json'), JSON.stringify({ dsh: { profile: { bundles } } }));
  writeManifest();
  writeFileSync(join(dir, '.heluo-enterprise-install.json'), releaseRecord);
  const registration = {
    schema: 2, session: name === 'web' ? 'web' : 'desktop', profileDir: dir, profileRootIdentity: directoryIdentity(home),
    node: process.execPath, entrySha256: hash('fixture'), installId: 'fixture-install', installRecordSha256: hash(releaseRecord),
  };
  writeFileSync(target, JSON.stringify(registration));
  let overlayCount = 0;
  // 当前基线起 profile 只发布 `--patch` 覆盖文件路径，覆盖层内容由宿主加载器解析；夹具按同一契约落盘。
  const writeOverlays = (rows) => {
    const file = join(dir, `overlay-${overlayCount++}.json`);
    writeFileSync(file, JSON.stringify(rows));
    return file;
  };
  const profile = { name, dir, home, patchPath, installAnchor, overlayPaths: [], startedBundles: bundles };
  const binding = { directory: join(home, 'store'), service: 'fixture-service', accountPrefix: 'fixture-prefix', policyDirectory: writePolicy(enterprise) };
  binding.store = prepareCliStore(binding.directory);
  const mountedInclude = { id: 'include', name: 'cordis:include', config: { path: pathToFileURL(join(dir, 'cordis.yml')).href } };
  const loader = { resolve: (id) => id === 'include' ? { options: mountedInclude } : undefined };
  const context = { get: (key) => key === 'loader' ? loader : undefined };
  const options = { entry, desktop: false, bootTime: Date.now() + 1000, resolution, context };
  return { home, profile, entry, hasReceipt, receiptPath, target, activation, registration, binding, writeManifest, writeOverlays, options, resolution, mountedInclude };
}

test('managed Host receipt captures the mounted namespace and tracks missing and present inputs', (t) => {
  const f = fixture(t);
  const prepare = () => prepareCliBinding(f.profile, f.options);
  const publish = prepare();
  assert.equal(f.hasReceipt(), false);
  assert.equal(publish(f.binding), true);
  const actual = JSON.parse(readFileSync(f.receiptPath(), 'utf8'));
  assert.equal(actual.installId, f.registration.installId);
  assert.equal(actual.directory, f.binding.directory);
  assert.deepEqual(actual.dataDirectory, f.binding.store.dataDirectory);
  assert.deepEqual(actual.keyDirectory, f.binding.store.keyDirectory);
  assert.equal(actual.service, f.binding.service);
  assert.equal(actual.accountPrefix, f.binding.accountPrefix);
  assert.equal(actual.inputs[f.profile.patchPath], hash('# defaults describe !!js expressions\n[]\n'));
  assert.equal(actual.inputs[join(f.home, 'cordis.patch.yml')], null);

  const next = prepare();
  assert.equal(f.hasReceipt(), false);
  assert.equal(next({ ...f.binding, accountPrefix: 'next-prefix' }), true);
  const updated = JSON.parse(readFileSync(f.receiptPath(), 'utf8'));
  assert.equal(updated.accountPrefix, 'next-prefix');
  assert.notEqual(updated.bindingId, actual.bindingId);
});

test('managed client secret rechecks bound inputs after SQLite write lock contention', async (t) => {
  const f = fixture(t);
  const options = { directory: f.binding.store.dataDirectory.path, service: f.binding.service, accountPrefix: f.binding.accountPrefix };
  const iamEntry = join(f.profile.dir, 'node_modules', '@heluo', 'forge-enterprise-bundle', 'node_modules', '@heluo', 'forge-core-iam', 'bin', 'heluo-forge.mjs');
  mkdirSync(dirname(iamEntry), { recursive: true });
  writeFileSync(iamEntry, 'fixture');
  const registry = join(f.home, 'registry');
  mkdirSync(registry);
  const registration = readFileSync(f.target);
  writeFileSync(join(registry, 'web.json'), registration);
  assert.equal(prepareCliBinding(f.profile, f.options)(f.binding), true);
  const receipt = readFileSync(f.receiptPath());
  const binding = JSON.stringify({
    registry, session: 'web', bindingId: JSON.parse(receipt).bindingId,
    registrationSha256: hash(registration), bindingSha256: hash(receipt),
  });
  const scope = { issuer: 'https://iam.corp.example', clientId: 'fixture', method: 'client_secret_basic', ref: 'oidc' };
  await setIamClientSecret(scope, 'synthetic-original', options);
  const reader = new DatabaseSync(join(options.directory, 'credentials.sqlite'));
  try {
    const envelope = () => hash(reader.prepare('SELECT envelope FROM secret').get().envelope);
    const original = envelope();
    const patch = readFileSync(f.profile.patchPath);
    const exec = DatabaseSync.prototype.exec;
    let contended = false;
    t.mock.method(DatabaseSync.prototype, 'exec', function (sql) {
      if (sql !== 'BEGIN EXCLUSIVE' || contended) return exec.call(this, sql);
      exec.call(reader, 'BEGIN');
      try {
        envelope();
        return exec.call(this, sql);
      } catch (error) {
        if (error.errcode === 5 || error.errcode === 6) {
          writeFileSync(f.profile.patchPath, '# updated config\n[]\n');
          contended = true;
        }
        throw error;
      } finally {
        exec.call(reader, 'ROLLBACK');
      }
    });
    await assert.rejects(setManagedIamClientSecret(scope, 'synthetic-replacement', options, binding),
      { code: 'IAM_CLI_BINDING_MISMATCH' });
    assert.equal(contended, true, 'a real reader must block the beginning of the write transaction');
    assert.equal(envelope(), original);
    writeFileSync(f.profile.patchPath, patch);
    await setManagedIamClientSecret(scope, 'synthetic-replacement', options, binding);
    assert.notEqual(envelope(), original);
  } finally {
    reader.close();
  }
});

test('a missing, invalid, or concurrently changed desktop registration reports its unavailable reason', async (t) => {
  const f = fixture(t, 'heluo-desktop');
  const options = { ...f.options, desktop: true };
  const previousDesktop = process.env.HELUO_IAM_DESKTOP;
  process.env.HELUO_IAM_DESKTOP = '1';
  t.after(() => {
    if (previousDesktop === undefined) delete process.env.HELUO_IAM_DESKTOP;
    else process.env.HELUO_IAM_DESKTOP = previousDesktop;
  });
  rmSync(f.target);
  const missing = [];
  assert.equal(prepareCliBinding(f.profile, { ...options, onUnavailable: (reason) => missing.push(reason) }), null);
  assert.deepEqual(missing, ['target-missing']);
  {
    const { ctx, services, warnings } = hostContext(f.profile);
    const close = apply(ctx, memoryConfig());
    try {
      assert.ok(services.has('credentials'));
      assert.ok(warnings.some((message) => message.includes('CLI 绑定未启用（target-missing）') && message.includes('修复命令行工具')));
    } finally {
      await close();
    }
  }

  writeFileSync(f.target, '{not json');
  const invalid = [];
  assert.equal(prepareCliBinding(f.profile, { ...options, onUnavailable: (reason) => invalid.push(reason) }), null);
  assert.deepEqual(invalid, ['target-invalid']);
  {
    const { ctx, services, warnings } = hostContext(f.profile);
    const close = apply(ctx, memoryConfig());
    try {
      assert.ok(services.has('credentials'));
      assert.ok(warnings.some((message) => message.includes('CLI 绑定未启用（target-invalid）') && message.includes('无效')));
    } finally {
      await close();
    }
  }

  writeFileSync(f.target, JSON.stringify(f.registration));
  const lockPath = join(f.profile.dir, '.heluo-iam-cli-write.lock');
  const originalRename = fs.renameSync;
  let mutated = false;
  t.mock.method(fs, 'renameSync', (source, destination) => {
    originalRename(source, destination);
    if (!mutated && destination === lockPath) {
      mutated = true;
      writeFileSync(f.target, JSON.stringify({ ...f.registration, installId: 'concurrent-install' }));
    }
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const changed = [];
  assert.equal(prepareCliBinding(f.profile, { ...options, onUnavailable: (reason) => changed.push(reason) }), null);
  assert.equal(mutated, true);
  assert.deepEqual(changed, ['target-changed']);
  assert.equal(f.hasReceipt(), false);
});

test('overlays and stale files revoke the offline binding without selecting a different store', (t) => {
  const f = fixture(t);
  const { options } = f;
  assert.equal(prepareCliBinding(f.profile, options)(f.binding), true);
  assert.equal(prepareCliBinding({ ...f.profile, overlayPaths: [f.writeOverlays([{}])] }, options), null);
  assert.equal(f.hasReceipt(), false);
  const publish = prepareCliBinding(f.profile, options);
  writeFileSync(f.profile.patchPath, '# edited after startup\n[]\n');
  assert.equal(publish(f.binding), false);
  assert.equal(f.hasReceipt(), false);
  const restart = prepareCliBinding(f.profile, options);
  writeFileSync(f.target, JSON.stringify({ ...f.registration, installId: 'replaced-install' }));
  assert.equal(restart(f.binding), false);
  assert.equal(f.hasReceipt(), false);
  writeFileSync(f.profile.patchPath, 'config: !!js function () {}\n');
  assert.equal(prepareCliBinding(f.profile, options), null);
});

test('a later Host activation supersedes a prepared but unpublished binding', (t) => {
  const f = fixture(t);
  const { options } = f;
  const prepared = prepareCliBinding(f.profile, options);
  assert.equal(prepareCliBinding({ ...f.profile, overlayPaths: [f.writeOverlays([{}])] }, options), null);
  assert.equal(prepared(f.binding), false);
  assert.equal(f.hasReceipt(), false);

  const last = prepareCliBinding(f.profile, options);
  assert.equal(last({ ...f.binding, accountPrefix: 'current' }), true);
  assert.equal(prepared(f.binding), false);
  assert.equal(JSON.parse(readFileSync(f.receiptPath(), 'utf8')).accountPrefix, 'current');
});

test('the first-resolved policy must provide the installed CLI gate even with both bundles active', (t) => {
  const f = fixture(t);
  const engineering = join(f.profile.dir, 'node_modules', '@heluo', 'forge-engineering-bundle');
  const engineeringName = '@heluo/forge-engineering-bundle';
  f.profile.startedBundles.splice(1, 0, engineeringName);
  f.writeManifest();
  writeBundle(engineering, engineeringName);
  const oldPolicy = writePolicy(engineering, 'legacy token policy');
  const prepare = () => prepareCliBinding(f.profile, f.options);

  assert.equal(prepare()({ ...f.binding, policyDirectory: oldPolicy }), false);
  assert.equal(f.hasReceipt(), false);
  assert.equal(prepare()(f.binding), true, 'the current enterprise policy is sufficient when it resolves first');
  const updated = writePolicy(engineering);
  assert.equal(prepare()({ ...f.binding, policyDirectory: updated }), true);
  const { inputs } = JSON.parse(readFileSync(f.receiptPath(), 'utf8'));
  assert.equal(inputs[join(updated, 'src/store-protection.mjs')], hash('current token policy'));
  assert.equal(prepare()({ ...f.binding, policyDirectory: undefined }), false);
});

test('a config changed between DSH reading it and credential activation cannot authorize offline reads', (t) => {
  const f = fixture(t);
  assert.equal(prepareCliBinding(f.profile, { ...f.options, bootTime: Date.now() - 1000 }), null);
  assert.equal(f.hasReceipt(), false);
  assert.equal(prepareCliBinding(f.profile, f.options)(f.binding), true);
});

function hostContext(profile, resolution) {
  const services = new Map([['profileContext', profile]]);
  // 宿主在真实进程里总会发布解析结果，覆盖层路径要靠它定位加载器；夹具按同一形状补齐。
  if (resolution !== undefined) services.set('pluginPackages', { resolution });
  const warnings = [];
  const ctx = {
    get: (key) => services.get(key),
    provide(key, value) { services.set(key, value); return () => services.delete(key); },
    effect: (publish) => publish(),
    logger: { warn: (message) => warnings.push(message) },
  };
  return { services, ctx, warnings };
}

const memoryConfig = () => ({ backend: createMemoryBackend(), allowEphemeral: true });

function refuseFileOperation(t, operation, blockedPath) {
  const matches = typeof blockedPath === 'function' ? blockedPath : (path) => path === blockedPath;
  const original = fs[operation];
  t.mock.method(fs, operation, (...args) => {
    if (matches(args[operation === 'renameSync' ? 1 : 0])) {
      throw Object.assign(new Error('fixture file operation unavailable'), { code: 'EACCES' });
    }
    return original(...args);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
}

for (const priorBinding of [false, true]) {
  test(`CLI lock failure respects Host activation with ${priorBinding ? 'an existing' : 'no'} binding`, async (t) => {
    const f = fixture(t);
    if (priorBinding) assert.equal(prepareCliBinding(f.profile, f.options)(f.binding), true);
    const lock = join(f.profile.dir, '.heluo-iam-cli-write.lock.');
    refuseFileOperation(t, 'mkdirSync', (path) => typeof path === 'string' && path.startsWith(lock));
    const { services, ctx, warnings } = hostContext(f.profile);
    if (priorBinding) {
      assert.throws(() => apply(ctx, memoryConfig()), { code: 'KEYCHAIN_CLI_BINDING_REVOKE_FAILED' });
      assert.equal(services.has('credentials'), false);
      assert.equal(f.hasReceipt(), true);
    } else {
      const directory = join(realpathSync(f.home), 'credentials');
      const close = apply(ctx, { storeDirectory: directory });
      try {
        assert.ok(services.has('credentials'));
        assert.ok(warnings.some((message) => message.includes('CLI 绑定未启用')));
        assert.equal(existsSync(f.activation), false);
        const location = services.get('credentials-store-location');
        assert.equal(location.pinned, true);
        assert.equal(location.directory, directory);
        assert.equal(location.keyDirectory, directory + '.keys');
        assert.equal(existsSync(directory), false, 'an unbound store stays lazy');
      } finally {
        await close();
      }
    }
    assert.equal(existsSync(f.target), true);
  });
}

test('a directory blocking the CLI activation preserves Host credentials and the repairable registration', async (t) => {
  const f = fixture(t);
  mkdirSync(f.activation);
  const { services, ctx, warnings } = hostContext(f.profile);
  const close = apply(ctx, memoryConfig());
  assert.ok(services.has('credentials'));
  assert.ok(warnings.some((message) => message.includes('CLI')));
  assert.ok(existsSync(f.target));
  await close();
  rmSync(f.activation, { recursive: true });
  assert.equal(prepareCliBinding(f.profile, f.options)(f.binding), true);
});

test('Host credentials stay offline while the first CLI activation is in progress', async (t) => {
  const f = fixture(t);
  const lock = join(f.profile.dir, '.heluo-iam-cli-write.lock');
  const owner = join(lock, `${process.pid}-abcdef`);
  mkdirSync(lock);
  writeFileSync(owner, '');
  const { ctx, services } = hostContext(f.profile);

  assert.throws(() => apply(ctx, memoryConfig()), { code: 'KEYCHAIN_CLI_BINDING_REVOKE_FAILED' });
  assert.equal(services.has('credentials'), false);
  assert.equal(existsSync(f.activation), false);
  assert.equal(existsSync(f.target), true);
  assert.equal(existsSync(owner), true);

  rmSync(lock, { recursive: true });
  const close = apply(ctx, memoryConfig());
  try {
    assert.equal(services.has('credentials'), true);
    assert.equal(existsSync(f.activation), true);
  } finally { await close(); }
});

for (const priorBinding of [false, true]) {
  test(`an unreadable CLI registration with ${priorBinding ? 'an existing' : 'no'} activation preserves the binding boundary`, async (t) => {
    const f = fixture(t);
    if (priorBinding) assert.equal(prepareCliBinding(f.profile, f.options)(f.binding), true);
    refuseFileOperation(t, 'openSync', f.target);
    const { ctx, services, warnings } = hostContext(f.profile);

    if (priorBinding) {
      assert.throws(() => apply(ctx, memoryConfig()), { code: 'KEYCHAIN_CLI_BINDING_REVOKE_FAILED' });
      assert.equal(services.has('credentials'), false);
      assert.equal(f.hasReceipt(), true);
    } else {
      const close = apply(ctx, memoryConfig());
      try {
        assert.ok(services.has('credentials'));
        assert.ok(warnings.some((message) => message.includes('CLI 绑定未启用')));
        assert.equal(existsSync(f.activation), false);
      } finally { await close(); }
    }
    assert.equal(existsSync(f.target), true);
  });
}

test('a failed activation with a pending old generation withdraws the local registration before preserving Host credentials', async (t) => {
  const f = fixture(t);
  const late = prepareCliBinding(f.profile, f.options);
  assert.equal(f.hasReceipt(), false);
  refuseFileOperation(t, 'renameSync', f.activation);
  const { ctx, services } = hostContext(f.profile);
  const close = apply(ctx, memoryConfig());
  assert.ok(services.has('credentials'));
  assert.equal(existsSync(f.target), false);
  assert.equal(late(f.binding), false);
  assert.equal(f.hasReceipt(), false);
  await close();
});

test('Host credentials stay closed when neither the activation nor the registration can be withdrawn', (t) => {
  const f = fixture(t);
  assert.equal(prepareCliBinding(f.profile, f.options)(f.binding), true);
  refuseFileOperation(t, 'renameSync', f.activation);
  refuseFileOperation(t, 'unlinkSync', f.target);
  const { ctx, services } = hostContext(f.profile);
  assert.throws(() => apply(ctx, memoryConfig()), { code: 'KEYCHAIN_CLI_BINDING_REVOKE_FAILED' });
  assert.equal(services.has('credentials'), false);
});

test('failed legacy activation retirement preserves the registration for repair', (t) => {
  const f = fixture(t);
  const legacy = JSON.stringify({ ...f.registration, schema: 1, profileRootIdentity: undefined });
  writeFileSync(f.target, legacy);
  assert.equal(prepareCliBinding(f.profile, f.options)(f.binding), true);
  refuseFileOperation(t, 'renameSync', f.activation);
  refuseFileOperation(t, 'unlinkSync', f.activation);
  const { ctx, services } = hostContext(f.profile);
  assert.throws(() => apply(ctx, memoryConfig()), { code: 'KEYCHAIN_CLI_BINDING_REVOKE_FAILED' });
  assert.equal(services.has('credentials'), false);
  assert.equal(f.hasReceipt(), true);
  assert.equal(readFileSync(f.target, 'utf8'), legacy);
});

test('equivalent DSH_HOME aliases publish using the registered Go input keys', (t) => {
  const f = fixture(t);
  const alias = join(f.home, 'home-alias');
  symlinkSync(f.home, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const aliasProfile = join(alias, 'profiles', 'web');
  const prepare = () => prepareCliBinding(f.profile, f.options);
  assert.equal(prepare()(f.binding), true);
  const older = JSON.parse(readFileSync(f.receiptPath(), 'utf8')).bindingId;
  writeFileSync(f.target, JSON.stringify({ ...f.registration, profileDir: aliasProfile }));
  assert.equal(prepare()(f.binding), true);
  const { inputs, bindingId } = JSON.parse(readFileSync(f.receiptPath(), 'utf8'));
  assert.notEqual(bindingId, older);
  for (const path of [join(aliasProfile, patch), join(aliasProfile, 'package.json'), join(aliasProfile, 'cordis.yml'), join(alias, patch),
    join(aliasProfile, 'node_modules', enterpriseName, patch), join(aliasProfile, 'node_modules', enterpriseName, 'node_modules', policyName, 'src', 'pipeline.mjs')]) {
    assert.ok(Object.hasOwn(inputs, path), path);
  }
  assert.equal(Object.hasOwn(inputs, f.profile.patchPath), false);
});

test('Host can publish for a registered root opened through an equivalent case variant', (t) => {
  const f = fixture(t);
  const home = join(dirname(f.home), basename(f.home).toUpperCase());
  if (!existsSync(home)) return t.skip('case-sensitive fixture volume');
  const dir = join(home, 'profiles', 'web');
  const profile = { ...f.profile, home, dir, patchPath: join(dir, patch) };
  const publish = prepareCliBinding(profile, f.options);
  assert.equal(typeof publish, 'function');
  assert.equal(publish(f.binding), true);
  const { inputs } = JSON.parse(readFileSync(f.receiptPath(), 'utf8'));
  assert.equal(Object.hasOwn(inputs, f.profile.patchPath), true);
});

test('restarting Host after a case-only profiles rename withdraws its old store binding', (t) => {
  const f = fixture(t);
  const renamed = join(f.home, 'Profiles');
  if (!existsSync(renamed)) return t.skip('case-sensitive fixture volume');
  assert.equal(prepareCliBinding(f.profile, f.options)(f.binding), true);
  const previous = f.receiptPath();
  const temporary = join(f.home, 'profiles-with-new-case');
  renameSync(join(f.home, 'profiles'), temporary);
  renameSync(temporary, renamed);
  const restart = prepareCliBinding(f.profile, f.options);
  assert.equal(typeof restart, 'function');
  assert.equal(existsSync(previous), false);
  assert.equal(f.hasReceipt(), false);
  const directory = join(f.home, 'new-store');
  const store = prepareCliStore(directory);
  assert.equal(restart({ ...f.binding, directory, store }), true);
  assert.equal(JSON.parse(readFileSync(f.receiptPath(), 'utf8')).dataDirectory.path, store.dataDirectory.path);

  const moved = join(f.home, 'moved-profiles');
  renameSync(renamed, moved);
  symlinkSync(moved, renamed, 'junction');
  assert.equal(prepareCliBinding(f.profile, f.options), null);
});

test('a copied profile cannot publish a receipt for the original root registration', (t) => {
  const f = fixture(t);
  assert.equal(prepareCliBinding(f.profile, f.options)(f.binding), true);
  const saved = f.home + '-saved';
  t.after(() => rmSync(saved, { recursive: true, force: true }));
  renameSync(f.home, saved);
  cpSync(saved, f.home, { recursive: true });
  assert.notEqual(directoryIdentity(f.home), f.registration.profileRootIdentity);
  assert.equal(prepareCliBinding(f.profile, f.options), null);
});

test('the actual installation source must own a DSH bundle regardless of package scope', (t) => {
  const f = fixture(t);
  const localName = '@deepseek-ai/fixture-extension';
  const directory = join(f.profile.dir, 'node_modules', localName);
  writeBundle(directory, localName);
  f.profile.startedBundles.push(localName);
  f.writeManifest();
  f.resolution.entries.push({ name: localName, packageDir: directory, version: dshVersion, declarer: join(f.profile.dir, 'package.json'), scope: 'profile' });
  assert.equal(prepareCliBinding(f.profile, f.options), null);
  assert.equal(f.hasReceipt(), false);
});

test('activation fingerprints the policy pipeline and additional package-local source files', (t) => {
  const f = fixture(t);
  const engineering = join(f.profile.dir, 'node_modules', '@heluo', 'forge-engineering-bundle');
  const engineeringName = '@heluo/forge-engineering-bundle';
  writeBundle(engineering, engineeringName);
  const policyDirectory = writePolicy(engineering);
  f.profile.startedBundles.push(engineeringName);
  f.writeManifest();
  const prepare = () => prepareCliBinding(f.profile, f.options);
  assert.equal(prepare()({ ...f.binding, policyDirectory }), true);
  const { inputs } = JSON.parse(readFileSync(f.receiptPath(), 'utf8'));
  const paths = ['pipeline', 'rule-input'].map((name) => join('src', `${name}.mjs`));
  for (const path of paths) {
    assert.equal(inputs[join(f.binding.policyDirectory, path)], hash('same policy source'));
    assert.equal(inputs[join(policyDirectory, path)], hash('same policy source'));
    writeFileSync(join(policyDirectory, path), 'different source version');
    assert.equal(prepare()({ ...f.binding, policyDirectory }), false);
    writeFileSync(join(policyDirectory, path), 'same policy source');
  }
});

test('policy attribution requires the live Loader entry to resolve the enrolled policy entry module', (t) => {
  const f = fixture(t);
  const directory = f.binding.policyDirectory;
  const baseUrl = pathToFileURL(`${f.profile.dir}${sep}`).href;
  const loader = { entries: () => [{
    options: { id: 'heluo-policy', name: policyName }, fiber: { state: 2 }, parent: { tree: { ctx: { baseUrl } } },
  }] };
  let reported = directory;
  const pluginPackages = { resolution: f.resolution, packageOf: () => ({ name: policyName, dir: reported }) };
  const ctx = { get: (key) => ({ loader, pluginPackages, profileContext: f.profile })[key] };
  const resolved = join(f.profile.dir, 'node_modules', policyName);
  mkdirSync(dirname(resolved), { recursive: true });
  symlinkSync(directory, resolved, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(activeCliPolicyDirectory(ctx), directory);
  reported = writePolicy(join(f.home, 'standalone'));
  assert.equal(activeCliPolicyDirectory(ctx), undefined);
});

test('managed Desktop accepts only the fixed parsed readiness overlay', (t) => {
  const f = fixture(t, 'heluo-desktop');
  const overlays = [
    { id: 'webserver', name: '@deepseek-ai/dsh-host-webserver', inject: ['webStartup', 'forgeEnterpriseBase'] },
    { id: 'web-runtime', name: '@deepseek-ai/dsh-web-app', inject: ['webStartup', 'forgeEnterpriseBase'] },
  ];
  const prepare = (rows) => prepareCliBinding({ ...f.profile, overlayPaths: [f.writeOverlays(rows)] }, { ...f.options, desktop: true });
  assert.equal(prepareCliBinding({ ...f.profile, overlayPaths: undefined }, { ...f.options, desktop: true }), null,
    'a missing overlay list is unreadable, not an empty readiness overlay');
  const publish = prepare(overlays);
  assert.equal(typeof publish, 'function');
  assert.equal(publish(f.binding), true);
  assert.equal(prepare([overlays[0], { ...overlays[1], disabled: true }]), null);
  assert.equal(f.hasReceipt(), false);
  assert.equal(prepare([...overlays, { id: 'additional-config' }]), null);
  assert.equal(f.hasReceipt(), false);
});

test('a Desktop overlay modified after Host startup cannot authorize a CLI binding', (t) => {
  const f = fixture(t, 'heluo-desktop');
  const overlays = [
    { id: 'webserver', name: '@deepseek-ai/dsh-host-webserver', inject: ['webStartup', 'forgeEnterpriseBase'] },
    { id: 'web-runtime', name: '@deepseek-ai/dsh-web-app', inject: ['webStartup', 'forgeEnterpriseBase'] },
  ];
  const file = f.writeOverlays(overlays);
  const profile = { ...f.profile, overlayPaths: [file] };
  const options = { ...f.options, desktop: true };
  assert.equal(prepareCliBinding(profile, options)(f.binding), true, 'unchanged startup snapshot is accepted');
  const afterBoot = new Date(options.bootTime + 500);
  utimesSync(file, afterBoot, afterBoot);
  assert.equal(prepareCliBinding(profile, options), null, 'an overlay rewritten after startup must not be re-parsed as the Host snapshot');
  assert.equal(f.hasReceipt(), false, 'an unreadable overlay must revoke the previous binding');
});

test('a Desktop readiness overlay inside the running app.asar publishes a CLI binding despite synthesized ASAR stats', (t) => {
  const f = fixture(t, 'heluo-desktop');
  const overlays = [
    { id: 'webserver', name: '@deepseek-ai/dsh-host-webserver', inject: ['webStartup', 'forgeEnterpriseBase'] },
    { id: 'web-runtime', name: '@deepseek-ai/dsh-web-app', inject: ['webStartup', 'forgeEnterpriseBase'] },
  ];
  // Simulate the packaged Electron layout: <resources>/app.asar/dsh/package.json
  // beside <resources>/app.asar/src/foundation-web.patch.yml.
  const archiveRoot = join(f.home, 'resources', 'app.asar');
  const installDir = join(archiveRoot, 'dsh');
  const installAnchor = join(installDir, 'package.json');
  const bootName = '@deepseek-ai/dsh-app-boot';
  const bootDir = join(installDir, 'node_modules', bootName);
  const baseDir = join(installDir, 'node_modules', baseName);
  cpSync(join(f.home, 'dsh'), installDir, { recursive: true });
  const overlayFile = join(archiveRoot, 'src', 'foundation-web.patch.yml');
  mkdirSync(dirname(overlayFile), { recursive: true });
  writeFileSync(overlayFile, JSON.stringify(overlays));

  // Unpacked sibling and foreign app.asar must still go through the strict disk input() check.
  const unpackedOverlay = join(f.home, 'resources', 'app.asar.unpacked', 'src', 'foundation-web.patch.yml');
  mkdirSync(dirname(unpackedOverlay), { recursive: true });
  writeFileSync(unpackedOverlay, JSON.stringify(overlays));
  const foreignOverlay = join(f.home, 'other', 'app.asar', 'src', 'foundation-web.patch.yml');
  mkdirSync(dirname(foreignOverlay), { recursive: true });
  writeFileSync(foreignOverlay, JSON.stringify(overlays));

  const resolution = {
    profileDir: f.profile.dir,
    entries: [
      { name: baseName, packageDir: baseDir, version: dshVersion, declarer: installAnchor, scope: 'installation' },
      { name: bootName, packageDir: bootDir, version: dshVersion, declarer: installAnchor, scope: 'installation' },
    ],
  };

  // Emulate Electron ASAR fs wrapper: lstatSync returns synthesized inode/timestamps
  // while openSync extracts the member to a temp file whose fstatSync differs.
  const originalOpenSync = fs.openSync;
  const originalFstatSync = fs.fstatSync;
  const originalCloseSync = fs.closeSync;
  const extractedOverlayFds = new Set();
  t.mock.method(fs, 'openSync', (path, ...rest) => {
    const fd = originalOpenSync(path, ...rest);
    if (path === overlayFile || path === unpackedOverlay || path === foreignOverlay) {
      extractedOverlayFds.add(fd);
    }
    return fd;
  });
  t.mock.method(fs, 'closeSync', (fd, ...rest) => {
    extractedOverlayFds.delete(fd);
    return originalCloseSync(fd, ...rest);
  });
  t.mock.method(fs, 'fstatSync', (fd, ...rest) => {
    const stat = originalFstatSync(fd, ...rest);
    if (!extractedOverlayFds.has(fd)) return stat;
    return Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, {
      ino: stat.ino + 99999,
      mtimeMs: stat.mtimeMs + 1000,
      ctimeMs: stat.ctimeMs + 1000,
    });
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });

  const reasons = [];
  const profile = { ...f.profile, installAnchor, overlayPaths: [overlayFile] };
  const options = { ...f.options, desktop: true, resolution, onUnavailable: (reason) => reasons.push(reason) };
  const publish = prepareCliBinding(profile, options);
  assert.equal(typeof publish, 'function', `expected ASAR readiness overlay to be accepted, got reasons: ${JSON.stringify(reasons)}`);
  assert.equal(publish(f.binding), true);
  assert.equal(f.hasReceipt(), true);

  // Sibling app.asar.unpacked and a different app.asar must not bypass disk input() verification.
  assert.equal(prepareCliBinding({ ...profile, overlayPaths: [unpackedOverlay] }, options), null);
  assert.equal(f.hasReceipt(), false);
  assert.equal(prepareCliBinding({ ...profile, overlayPaths: [foreignOverlay] }, options), null);
  assert.equal(f.hasReceipt(), false);

  // Even inside the running app.asar, an unexpected overlay payload is still refused.
  const tampered = join(archiveRoot, 'src', 'extra.patch.yml');
  writeFileSync(tampered, JSON.stringify([...overlays, { id: 'extra' }]));
  assert.equal(prepareCliBinding({ ...profile, overlayPaths: [tampered] }, options), null);
  assert.equal(f.hasReceipt(), false);
});

test('profile-installed non-official bundles are fingerprinted and reject unsafe patches', (t) => {
  const f = fixture(t, 'heluo-desktop');
  const expertsName = '@heluo/forge-plugin-experts';
  const mailName = 'dsh-coremail';
  const multiName = 'corp-multi-patch';
  const addBundle = (name, patches) => {
    const dir = join(f.profile.dir, 'node_modules', name);
    writeBundle(dir, name, patches);
    f.profile.startedBundles.push(name);
    return dir;
  };
  const expertsDir = addBundle(expertsName, `./${patch}`);
  const mailDir = addBundle(mailName, `./${patch}`);
  const multiDir = addBundle(multiName, ['./patch-a.yml', './nested/patch-b.yml']);
  f.writeManifest();

  const overlays = [
    { id: 'webserver', name: '@deepseek-ai/dsh-host-webserver', inject: ['webStartup', 'forgeEnterpriseBase'] },
    { id: 'web-runtime', name: '@deepseek-ai/dsh-web-app', inject: ['webStartup', 'forgeEnterpriseBase'] },
  ];
  const prepare = () => prepareCliBinding({ ...f.profile, overlayPaths: [f.writeOverlays(overlays)] }, { ...f.options, desktop: true });
  const publish = prepare();
  assert.equal(typeof publish, 'function');
  assert.equal(publish(f.binding), true);

  const { inputs } = JSON.parse(readFileSync(f.receiptPath(), 'utf8'));
  for (const file of [
    join(expertsDir, 'package.json'),
    join(expertsDir, patch),
    join(mailDir, 'package.json'),
    join(mailDir, patch),
    join(multiDir, 'package.json'),
    join(multiDir, 'patch-a.yml'),
    join(multiDir, 'nested', 'patch-b.yml'),
  ]) {
    assert.equal(inputs[file], hash(readFileSync(file)), file);
  }

  writeFileSync(join(expertsDir, patch), JSON.stringify([{ id: 'fixture-presentation', config: { note: { __jsExpr: '' } } }]));
  assert.equal(prepare(), null, 'parsed expressions in non-enterprise bundles must be rejected');
  assert.equal(f.hasReceipt(), false);
  writeFileSync(join(expertsDir, patch), '[]\n');

  const outside = join(f.profile.dir, 'outside.yml');
  writeFileSync(outside, '[]\n');
  writeFileSync(join(multiDir, 'package.json'), JSON.stringify({
    name: multiName, version: dshVersion, dsh: { bundle: { patch: '../../outside.yml' } },
  }));
  assert.equal(prepare(), null, 'bundle patch paths escaping the bundle directory must be rejected');
  assert.equal(f.hasReceipt(), false);
});

test('runtime writes to DSH_HOME during startup do not fail binding when home cordis.patch.yml is absent', (t) => {
  const f = fixture(t);
  writeFileSync(join(f.home, '.anonymous-user-id'), `${randomUUID()}\n`);
  const afterBoot = new Date(f.options.bootTime + 500);
  utimesSync(f.home, afterBoot, afterBoot);

  const publish = prepareCliBinding(f.profile, f.options);
  assert.equal(typeof publish, 'function');
  assert.equal(publish(f.binding), true);
  const { inputs } = JSON.parse(readFileSync(f.receiptPath(), 'utf8'));
  assert.equal(inputs[join(f.home, patch)], null);

  const homePatch = join(f.home, patch);
  writeFileSync(homePatch, '[]\n');
  utimesSync(homePatch, afterBoot, afterBoot);
  assert.equal(prepareCliBinding(f.profile, f.options), null);
  assert.equal(f.hasReceipt(), false);
});

test('an absent home patch requires matching mounted composition after startup writes', (t) => {
  const f = fixture(t);
  const afterBoot = new Date(f.options.bootTime + 500);
  utimesSync(f.home, afterBoot, afterBoot);
  f.mountedInclude.config.patches = [{ id: 'fixture-presentation', config: { theme: 'light' } }];

  const publish = prepareCliBinding(f.profile, f.options);
  assert.equal(publish(f.binding), false);
  assert.equal(f.hasReceipt(), false);
});

test('editable patches allow literal text describing YAML expressions', (t) => {
  const f = fixture(t);
  const note = 'The manual documents !!js syntax.';
  writeFileSync(f.profile.patchPath, JSON.stringify([{ id: 'fixture-presentation', config: { note } }]));
  const publish = prepareCliBinding(f.profile, f.options);
  assert.equal(typeof publish, 'function');
  assert.equal(publish(f.binding), true);
});

test('editable patches reject parsed expression nodes', (t) => {
  const f = fixture(t);
  writeFileSync(f.profile.patchPath, JSON.stringify([{ id: 'fixture-presentation', config: { note: { __jsExpr: '' } } }]));
  assert.equal(prepareCliBinding(f.profile, f.options), null);
  assert.equal(f.hasReceipt(), false);
});

test('an unsupported overlay logs a sanitized CLI binding diagnostic warning', async (t) => {
  const f = fixture(t);
  f.profile.overlayPaths.push(f.writeOverlays([{ id: 'extra-fixture', config: { path: f.profile.patchPath } }]));
  // 夹具文件晚于进程启动创建；把宿主启动时刻对齐到夹具的 bootTime，让 overlay 仍属于启动快照。
  t.mock.getter(performance, 'timeOrigin', () => f.options.bootTime);
  const { ctx, services, warnings } = hostContext(f.profile, f.resolution);
  const close = apply(ctx, memoryConfig());
  try {
    assert.ok(services.has('credentials'));
    assert.equal(f.hasReceipt(), false);
    const warning = warnings.find((message) => message.includes('CLI 绑定未启用'));
    assert.ok(warning, `expected sanitized warning, got: ${JSON.stringify(warnings)}`);
    assert.match(warning, /session-or-overlay-mismatch/u);
    assert.equal(warning.includes(f.profile.patchPath), false);
    assert.equal(warning.includes(f.home), false);
  } finally {
    await close();
  }
});
