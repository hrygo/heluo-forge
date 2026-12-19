import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { readBundleEntries } from '../scripts/lib/bundle-archive.mjs';
import { writeBundleTarball } from '../scripts/lib/bundle-write.mjs';
import { injectPatchConfig } from '../scripts/lib/private-bundle.mjs';
import { cliLayout } from '../scripts/lib/cli-registration.mjs';
import { buildBundle } from '../scripts/build-enterprise-bundle.mjs';
import { ENGINEERING_INSTALL_RECORD_FILE, INSTALL_RECORD_FILE, PLUGIN_MARKET_BUNDLE, SUITE_MEMBER_LINKS, locateDsh, runInit, verifyInstalledFoundation } from '../scripts/init-enterprise-plugin.mjs';
import { NETWORK_ZONE_RECORD_FILE } from '../packages/forge-enterprise-bundle/src/network.mjs';
import { createRuntime } from '../services/forge-desktop/src/runtime.mjs';

const base = '@heluo/forge-enterprise-bundle';
const consumers = ['forge-engineering-bundle', 'forge-plugin-devops', 'forge-plugin-gitee', 'forge-plugin-devops-workbench', 'forge-plugin-skills-manager', 'forge-plugin-experts'];
// Not a suite member: the one extension whose configuration is the namespace the base publishes for it.
const xiaoyuan = 'forge-plugin-xiaoyuan';
const dsh = process.env.DSH_BIN ?? locateDsh(process.env) ?? 'dsh';
const requiredVersion = readFileSync(new URL('../.dsh-version', import.meta.url), 'utf8').trim();
const hostVersion = spawnSync(dsh, ['--version'], { encoding: 'utf8', timeout: 5000 });
const actualVersion = hostVersion.status === 0 ? hostVersion.stdout.trim() : null;
if (process.env.DSH_HOST_PROBE_REQUIRED === '1') {
  assert.ifError(hostVersion.error);
  assert.equal(hostVersion.status, 0, `dsh --version failed (${hostVersion.signal ?? `exit ${hostVersion.status}`})`);
  assert.equal(actualVersion, requiredVersion, 'required Forge Host probes must run with the locked DSH version');
}
const skip = actualVersion === requiredVersion ? false : `requires DSH_BIN on ${requiredVersion} (actual: ${actualVersion || 'unavailable'})`;
const options = { skip, timeout: 90_000 };
const runtimePatch = fileURLToPath(new URL('../services/forge-desktop/src/foundation-web.patch.yml', import.meta.url));
const observerPatch = '- insert:\n    - id: probe-foundation\n      name: ./probe-foundation.mjs\n';
const profileEnterpriseConfig = '.heluo-enterprise-config.json';
// The `iam` section of a public-mode file with explicit endpoints, so loading needs no network,
// and a callback path unlike the schema's default: only a plugin that runs with this very
// section registers it.
const fileIam = Object.freeze({
  issuer: 'https://iam.corp.example',
  authorizationEndpoint: 'https://iam.corp.example/authorize',
  tokenEndpoint: 'https://iam.corp.example/token',
  jwksUri: 'https://iam.corp.example/jwks',
  clientId: 'dsh-desktop',
  redirectPath: '/from-file/callback',
});
const fileDesktop = { presentation: { iamDisplayName: '集团统一认证' } };
const unifiedFile = (config) => `${JSON.stringify({ schema: 'heluo-enterprise-config/1', config }, null, 2)}\n`;

/** The same tarball with its patch rewritten: a base built for another carrier of its rows' configuration. */
function variantOf(t, tarball, rewrite) {
  const dir = mkdtempSync(join(tmpdir(), 'forge-host-variant-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, basename(tarball));
  writeFileSync(path, writeBundleTarball(readBundleEntries(tarball, { withContent: true }).map(({ path, content, mode }) => ({
    path, body: path === 'cordis.patch.yml' ? rewrite(content.toString('utf8')) : content, mode: Number.parseInt(mode, 8),
  }))));
  return path;
}

let bundles;
function setup(t, { installedBase = true, selectedBase = true, installed = consumers, selected = installed, oldBase = false, disabledIam = false, managed = false, disableHmr = false, existingHooks = false, shadowed = false, directInternal = false, hostProbe = true, profile = 'forgeharnessprobe', basePatch, profilePatch = '', xiaoyuanOn = false } = {}) {
  bundles ??= (() => {
    const output = mkdtempSync(join(tmpdir(), 'forge-host-artifacts-'));
    process.on('exit', () => rmSync(output, { recursive: true, force: true }));
    // older-* 用当前名 + 0.0.9 版本模拟「同一组件的旧版本安装」；改名后旧 npm 名
    // 会被宿主视为无关包，无法再表达版本错配场景。
    const legacyEntries = {
      'older-enterprise': 'forge-enterprise-bundle',
      'older-engineering': 'forge-engineering-bundle',
      'older-devops': 'forge-plugin-devops',
      'older-gitee': 'forge-plugin-gitee',
    };
    return Object.fromEntries([...consumers, 'forge-enterprise-bundle', xiaoyuan, ...Object.keys(legacyEntries)].map((name) => [name, buildBundle({
      entry: `@heluo/${legacyEntries[name] ?? name}`, destination: join(output, name),
      ...(legacyEntries[name] !== undefined ? { version: '0.0.9' } : {}),
    })]));
  })();
  const root = mkdtempSync(join(tmpdir(), 'forge-foundation-host-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const dir = join(home, 'profiles', profile);
  mkdirSync(home);
  const npmrc = join(root, 'npmrc');
  writeFileSync(npmrc, '');
  const env = {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: home, USERPROFILE: home,
    DSH_HOME: home, DSH_TELEMETRY_MODE: 'DISABLED', HELUO_FORGE_STORE_DIRECTORY: join(root, 'credentials'),
    XDG_CONFIG_HOME: join(root, 'config'), XDG_CACHE_HOME: join(root, 'cache'), XDG_DATA_HOME: join(root, 'data'),
    pnpm_config_registry: 'http://127.0.0.1:9', pnpm_config_store_dir: join(root, 'store'),
    pnpm_config_userconfig: npmrc, pnpm_config_offline: 'true', pnpm_config_ignore_scripts: 'true',
    FORGE_HOST_RESULT: join(root, 'result.json'),
    FORGE_EXPECT_VERSION: bundles['forge-enterprise-bundle'].manifest.version,
  };
  function run(...args) {
    const result = spawnSync(dsh, args, { env, cwd: root, encoding: 'utf8', timeout: 40_000 });
    assert.equal(result.status, 0, `${args.join(' ')}: ${result.error?.message ?? result.stderr}\n${result.stdout.slice(-3500)}`);
    return result;
  }
  run('--profile', profile, ...(profile === 'web' ? [] : ['--from-default-profile', 'web']), '--dump-config');
  const path = join(dir, 'package.json');
  const original = JSON.parse(readFileSync(path, 'utf8'));
  const currentBase = basePatch === undefined
    ? bundles['forge-enterprise-bundle'].tarball
    : variantOf(t, bundles['forge-enterprise-bundle'].tarball, basePatch);
  // The Xiaoyuan bundle as the employee package ships it: its row says the plugin is on and
  // nothing else (CORP-DSH-ARCH-010 §8.2). The shell hands the plugin its Pulsar SDK the same way.
  const pulsarSdk = join(root, 'pulsar-sdk');
  if (installed.includes(xiaoyuan)) {
    mkdirSync(pulsarSdk);
    env.HELUO_XIAOYUAN_SDK_DIRECTORY = pulsarSdk;
  }
  const tarballOf = (name) => name === xiaoyuan && xiaoyuanOn
    ? variantOf(t, bundles[name].tarball, (text) => injectPatchConfig(text, 'heluo-xiaoyuan', { enabled: true }))
    : bundles[name].tarball;
  const withBase = installedBase ? [oldBase ? bundles['older-enterprise'].tarball : currentBase] : [];
  const initial = [...withBase, ...installed.map(tarballOf)];
  if (initial.length > 0) run('plugin', '--profile', profile, 'add', ...initial, '--offline', '--ignore-scripts');
  // 成员行按包名解析；安装器把 link 登记在 optionalDependencies，把解析钉在套件自带
  // 副本上，这里照做，否则裸名会落到 profile 根下的直装副本（或根本没有），底座按设计拒绝就绪。
  function pinMembers() {
    const current = JSON.parse(readFileSync(path, 'utf8'));
    current.optionalDependencies = { ...current.optionalDependencies, ...SUITE_MEMBER_LINKS };
    writeFileSync(path, JSON.stringify(current));
    run('plugin', '--profile', profile, 'install', '--offline', '--ignore-scripts');
  }
  if (installed.includes('forge-engineering-bundle') && selected.includes('forge-engineering-bundle')
    && existsSync(join(dir, 'node_modules', '@heluo', 'forge-engineering-bundle', 'node_modules', '@heluo', 'forge-plugin-devops'))) {
    pinMembers();
  }
  // 旧 profile 的形态：成员是 profile 根下的直装副本（0.0.9），没有 link 钉定。
  // 单纯对同名 tarball 执行 plugin add 在 pnpm 的 hoisted 布局下会保留既有 link 解析
  // （锁文件仍写 link，node_modules 也不改），所以这里按旧 profile 重建：依赖写成
  // file: 旧成员、清掉 node_modules 与锁文件后重新解析。
  if (shadowed) {
    const current = JSON.parse(readFileSync(path, 'utf8'));
    for (const member of ['@heluo/forge-plugin-devops', '@heluo/forge-plugin-gitee']) delete current.optionalDependencies?.[member];
    current.dependencies['@heluo/forge-plugin-devops'] = `file:${bundles['older-devops'].tarball}`;
    current.dependencies['@heluo/forge-plugin-gitee'] = `file:${bundles['older-gitee'].tarball}`;
    writeFileSync(path, JSON.stringify(current));
    rmSync(join(dir, 'node_modules'), { recursive: true, force: true });
    rmSync(join(dir, 'pnpm-lock.yaml'), { force: true });
    run('plugin', '--profile', profile, 'install', '--offline', '--ignore-scripts');
  }
  if (directInternal) {
    const name = '@heluo/forge-core-brand';
    const source = join(dir, 'node_modules', '@heluo', 'forge-enterprise-bundle', 'node_modules', name);
    const standalone = join(root, 'old-layout-brand.tgz');
    const original = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'));
    // The fixture models a previous direct dependency with the same Host
    // surface, not a broken provider that would independently fail injection.
    writeFileSync(standalone, writeBundleTarball(readBundleEntries(bundles['forge-enterprise-bundle'].tarball, { withContent: true })
      .filter(({ path }) => path.startsWith(`node_modules/${name}/`))
      .map(({ path, content, mode }) => ({ path: path.slice(`node_modules/${name}/`.length), body: content, mode: Number.parseInt(mode, 8) }))));
    run('plugin', '--profile', profile, 'add', standalone, '--offline', '--ignore-scripts');
    assert.equal(JSON.parse(readFileSync(join(dir, 'node_modules', name, 'package.json'), 'utf8')).version, original.version);
  }
  const manifest = JSON.parse(readFileSync(path, 'utf8'));
  manifest.dsh.profile.bundles = [...original.dsh.profile.bundles, ...selectedBase ? [base] : [], ...selected.map((name) => `@heluo/${name}`)];
  writeFileSync(path, JSON.stringify(manifest));
  const patch = [
    managed && '- id: plugin-manager\n  disabled: false\n',
    disableHmr && '- id: hmr\n  disabled: true\n',
    disabledIam && '- id: heluo-iam\n  disabled: true\n',
    hostProbe && observerPatch,
    profilePatch,
  ].filter(Boolean).join('');
  writeFileSync(join(dir, 'cordis.patch.yml'), patch || '[]\n');
  if (hostProbe) writeFileSync(join(dir, 'probe-foundation.mjs'), readFileSync(new URL('./support/forge-enterprise-host.mjs', import.meta.url)));
  if (managed) {
    const { manifest: pkg, tarball } = bundles['forge-enterprise-bundle'];
    writeFileSync(join(dir, '.heluo-enterprise-install.json'), JSON.stringify({
      schema: 1, package: base, version: pkg.version,
      tarballSha256: createHash('sha256').update(readFileSync(tarball)).digest('hex'),
      installedTreeSha256: 'a'.repeat(64),
      ...(managed === 'unverified' ? {} : { forgeEnterprise: pkg.forgeEnterprise }),
    }));
  }
  if (existingHooks) {
    env.FORGE_FIXTURE_HOOK_LOG = join(root, 'hook.log');
    const makeHook = (name) => `module.exports.hooks = {preResolution() { require('node:fs').appendFileSync(process.env.FORGE_FIXTURE_HOOK_LOG, '${name}\\n'); }};\n`;
    const local = join(realpathSync(dir), '.pnpmfile.cjs');
    if (existingHooks === 'shared') {
      env.pnpm_config_global_pnpmfile = local;
      writeFileSync(local, `module.exports.hooks = {afterAllResolved(lockfile) {
        require('node:fs').appendFileSync(process.env.FORGE_FIXTURE_HOOK_LOG, 'shared\\n');
        return lockfile;
      }};\n`);
    } else {
      const previous = join(root, 'global-pnpmfile.cjs');
      env.pnpm_config_global_pnpmfile = previous;
      writeFileSync(previous, makeHook('global'));
      writeFileSync(local, makeHook('local'));
    }
  }
  // What the last boot wrote to stderr, where the Host and the plugins report a failed activation.
  const output = { stderr: '' };
  return {
    env, dir, root, profile, bundles, manifest,
    // The profile's own patch layer, as the fixture wrote it.
    patch: patch || '[]\n',
    dump: () => run('--profile', profile, '--dump-config').stdout,
    // The profile's isolated pnpm env is offline for both commands; only add accepts these flags.
    plugin: (action, ...args) => run('plugin', '--profile', profile, action, ...args, ...(action === 'add' ? ['--offline', '--ignore-scripts'] : [])),
    output,
    boot(input = {}, ...overlays) {
      env.FORGE_HOST_INPUT = JSON.stringify(input);
      const result = run('--profile', profile, ...overlays, '--host', '127.0.0.1', '--port', '0', '--no-open');
      output.stderr = result.stderr;
      assert.ok(existsSync(env.FORGE_HOST_RESULT), 'Host probe ran');
      return JSON.parse(readFileSync(env.FORGE_HOST_RESULT, 'utf8'));
    },
  };
}

const pipelinePackages = consumers.map((name) => `@heluo/${name}`);
const childIds = ['heluo-engineering-ui', 'heluo-issue-delivery-skill', 'heluo-browser-automation-skill', 'forge-devops', 'heluo-gitee', 'heluo-devops-workbench', 'heluo-skills-manager', 'forge-experts'];

test('strict native Host verification fails rather than skipping a wrong DSH executable', () => {
  const env = { ...process.env, DSH_BIN: process.execPath };
  // Invoke an independent runner rather than inheriting the outer test worker.
  delete env.NODE_TEST_CONTEXT;
  const run = (required) => spawnSync(process.execPath, [
    '--test', '--test-reporter=tap', '--test-name-pattern=with no base package$', fileURLToPath(import.meta.url),
  ], { encoding: 'utf8', timeout: 15_000, env: { ...env, DSH_HOST_PROBE_REQUIRED: required } });
  const optional = run('0');
  assert.ifError(optional.error);
  assert.equal(optional.status, 0, optional.stdout);
  assert.match(optional.stdout, /# SKIP requires DSH_BIN/u);
  const required = run('1');
  assert.ifError(required.error);
  assert.equal(required.status, 1, required.stdout);
  assert.match(required.stdout, /required Forge Host probes must run with the locked DSH version/u);
});

test('enterprise images reach the mock gateway via the locked DSH adapter and attachment store', options, () => {
  const probe = fileURLToPath(new URL('../scripts/probe/run-iam-managed-models-probe.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [probe], {
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, DSH_BIN: dsh, DSH_TELEMETRY_MODE: 'DISABLED' },
    encoding: 'utf8', timeout: 30_000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).imagePosts, 3);
});

for (const [label, settings] of [
  ['no base package', { installedBase: false, selectedBase: false }],
  ['base installed but not selected', { selectedBase: false }],
  ['base assembled for a different peer version', { oldBase: true }],
  ['base selected but IAM disabled', { disabledIam: true }],
]) {
  test(`native Host suppresses downstream rows and Client paths with ${label}`, options, (t) => {
    const { before } = setup(t, settings).boot();
    assert.equal(before.policyRows, settings.installedBase === false || settings.selectedBase === false ? 0 : 1);
    assert.deepEqual(before.clients.filter((name) => pipelinePackages.includes(name)), []);
    assert.deepEqual(before.rows.filter(({ id }) => childIds.includes(id)), []);
    assert.equal(Boolean(before.base), settings.oldBase === true, 'a different healthy base still waits for matching downstream peers');
  });
}

test('native Host publishes the installer network zone record in the network field of the one base object', options, (t) => {
  const fx = setup(t);
  const entries = { dev: 'http://devops.corp.example', office: 'http://devopsbg.corp.example' };
  const objectKeys = ['contractVersion', 'network', 'packageName', 'profile', 'version'];
  const absent = fx.boot().before;
  assert.equal(absent.base.contractVersion, 1);
  assert.deepEqual(Object.keys(absent.base).sort(), objectKeys, 'identity fields and the network zone, nothing else');
  assert.deepEqual(absent.base.network, { zone: null, source: 'none', entries: null, entry: null });
  // 安装器写出的记录原样公布，底座不改写、不补默认入口；entry 是记录的那个区域的入口。
  writeFileSync(join(fx.dir, NETWORK_ZONE_RECORD_FILE), JSON.stringify({ schema: 1, zone: 'office', entries, detectedAt: '2026-12-08T00:00:00.000Z' }));
  const office = fx.boot().before;
  assert.deepEqual(office.base.network, { zone: 'office', source: 'install', entries, entry: entries.office });
  writeFileSync(join(fx.dir, NETWORK_ZONE_RECORD_FILE), JSON.stringify({ schema: 1, zone: 'lab', entries, detectedAt: '2026-12-08T00:00:00.000Z' }));
  assert.deepEqual(fx.boot().before.base.network, { zone: null, source: 'invalid', entries: null, entry: null });
});

/** The paths a probe asks the Host about, and what each answered. */
const PROBE_PATHS = [fileIam.redirectPath, '/iam/callback', '/enterprise/callback', '/own/callback', '/probe-not-a-route'];
const control = '/probe-not-a-route';
const namedRow = (patch) => injectPatchConfig(patch, 'heluo-iam', { configFrom: 'unified-file' });
function observe(fx, ...extra) {
  const { before, routes } = fx.boot({ probePaths: PROBE_PATHS }, ...extra);
  const status = Object.fromEntries(routes.map(({ path, status }) => [path, status]));
  // IAM's callback route answers a GET that carries no code with 400; a path nobody registered
  // gets the Host's own answer for it.
  const registered = (path) => status[path] === 400;
  assert.notEqual(status[control], 400, `the control path is not an IAM route (status ${status[control]})`);
  return { ...before, status, registered };
}
const identityKeys = ['contractVersion', 'network', 'packageName', 'profile', 'version'];

test('native Host: IAM runs with the unified file when its row names it, refuses without it, and a profile row that names it again overrides field by field', options, (t) => {
  const fx = setup(t, { installed: [], selected: [], basePatch: namedRow });
  const file = join(fx.dir, profileEnterpriseConfig);
  const write = (text) => writeFileSync(file, text);
  // A row of the profile's own patch layer, above the base's.
  const profileRow = (config) => writeFileSync(join(fx.dir, 'cordis.patch.yml'), `${fx.patch}- id: heluo-iam\n  config:\n${config}`);

  // The row names the file, so the file is required. Without it IAM refuses to load, and the
  // base, which waits for IAM, publishes nothing: no silent fall-back to the public defaults.
  const missing = observe(fx);
  assert.equal(missing.base, null);
  assert.deepEqual(missing.clients, []);
  assert.deepEqual(missing.iamRow, { configFrom: 'unified-file' });
  // The Host reports the failure by the error's message alone; the message names the file and the repair.
  assert.match(fx.output.stderr, /heluo-iam \(@heluo\/forge-core-iam\): IamError: IAM configuration is invalid: config: this profile carries no \.heluo-enterprise-config\.json; rerun the employee installer/u);
  assert.match(fx.output.stderr, /heluo-enterprise-base \(@heluo\/forge-enterprise-bundle\): pending \(waiting for service: iam\)/u, 'the base waits for IAM and publishes nothing');

  // With the file, IAM runs with its section and the base publishes every namespace as written.
  write(unifiedFile({ iam: fileIam, desktop: fileDesktop }));
  const loaded = observe(fx);
  assert.equal(loaded.base?.contractVersion, 1);
  assert.deepEqual(Object.keys(loaded.base).sort(), [...identityKeys, 'desktop', 'iam'].sort());
  assert.deepEqual(loaded.base.iam, fileIam);
  assert.deepEqual(loaded.base.desktop, fileDesktop);
  assert.equal(loaded.registered(fileIam.redirectPath), true, 'the callback route sits where the file puts it');
  assert.equal(loaded.registered('/iam/callback'), false, "the schema's default does not reach it");

  // A profile row replaces the row's configuration wholesale on this Host. One that names the
  // file again overrides field by field, and what it spells out wins.
  profileRow('    configFrom: unified-file\n    redirectPath: /enterprise/callback\n');
  const overridden = observe(fx);
  assert.deepEqual(overridden.iamRow, { configFrom: 'unified-file', redirectPath: '/enterprise/callback' });
  assert.equal(overridden.registered('/enterprise/callback'), true);
  assert.equal(overridden.registered(fileIam.redirectPath), false);
  assert.deepEqual(overridden.base.iam, fileIam, 'the base publishes the file, not the row');
  // One that leaves the marker out turns the row back into the only source there is.
  profileRow('    redirectPath: /own/callback\n');
  const rowOnly = observe(fx);
  assert.deepEqual(rowOnly.iamRow, { redirectPath: '/own/callback' });
  assert.equal(rowOnly.registered('/own/callback'), true);
  assert.equal(rowOnly.registered(fileIam.redirectPath), false);
  assert.deepEqual(rowOnly.base.iam, fileIam, 'what the base publishes still follows the file');
  writeFileSync(join(fx.dir, 'cordis.patch.yml'), fx.patch);

  // A file IAM cannot run with refuses for the same reason as a missing one.
  for (const [text, of, reason] of [
    ['{not json', 'not well-formed', `config: this profile's ${profileEnterpriseConfig} cannot be trusted (invalid); rerun the employee installer`],
    [unifiedFile({ desktop: fileDesktop }), 'without an iam section', `config: ${profileEnterpriseConfig} carries no iam section; rerun the employee installer`],
    [unifiedFile({ iam: { ...fileIam, authMode: 'confidential' } }), 'whose iam section does not validate', 'authMode: confidential authentication requires an explicit method and reference'],
    [unifiedFile({ iam: { ...fileIam, scopes: ['profile'] } }), 'whose iam section does not validate', 'scopes: scopes must include openid'],
    [unifiedFile({ iam: { ...fileIam, redirectPath: 'callback' } }), 'whose iam section does not validate', 'redirectPath: redirectPath must start with /'],
  ]) {
    write(text);
    const refused = observe(fx);
    assert.equal(refused.base, null, `a file ${of}`);
    assert.deepEqual(refused.clients, [], `a file ${of}`);
    // The reason reaches the console, carried by the message the Host reports.
    assert.ok(fx.output.stderr.includes(`IamError: IAM configuration is invalid: ${reason}`), `a file ${of}: ${fx.output.stderr}`);
  }
});

test('native Host: a row that does not name the file leaves IAM on its row, and the base publishes the file as it is, or nothing from one it cannot trust', options, (t) => {
  const fx = setup(t);
  const file = join(fx.dir, profileEnterpriseConfig);
  const write = (text) => writeFileSync(file, text);

  // The public edition's row carries no marker: IAM never reads the file, however it is configured.
  write(unifiedFile({ iam: fileIam, desktop: fileDesktop }));
  const row = observe(fx);
  assert.equal(row.base?.contractVersion, 1);
  assert.deepEqual(Object.keys(row.base).sort(), [...identityKeys, 'desktop', 'iam'].sort());
  assert.deepEqual(row.base.iam, fileIam);
  assert.deepEqual(row.base.desktop, fileDesktop);
  assert.equal(row.registered('/iam/callback'), true, "IAM runs on its row's defaults");
  assert.equal(row.registered(fileIam.redirectPath), false);

  assert.doesNotMatch(fx.output.stderr, /ENTERPRISE_CONFIG_INVALID/u, 'a file the base can trust is not reported');

  // The installer's section is not a namespace and is never published.
  write(unifiedFile({ iam: fileIam }, { networkZones: { dev: 'http://devops.corp.example' } }));
  const withInstall = observe(fx);
  assert.deepEqual(Object.keys(withInstall.base).sort(), [...identityKeys, 'iam'].sort());

  // A file that cannot be trusted withholds every namespace; the identity fields and the
  // network zone stay, and the base says so on the console: the Host prints no plugin log
  // record while it starts.
  for (const [text, reason] of [
    ['{not json', 'invalid'],
    [JSON.stringify({ schema: 'heluo-enterprise-config/2', config: { iam: fileIam } }), 'schema'],
    [unifiedFile({ iam: 'not a namespace' }), 'invalid'],
    [unifiedFile({ Desktop: fileDesktop }), 'namespace'],
  ]) {
    write(text);
    const untrusted = observe(fx);
    assert.equal(untrusted.base?.contractVersion, 1, text.slice(0, 50));
    assert.deepEqual(Object.keys(untrusted.base).sort(), identityKeys, text.slice(0, 50));
    // (The bare callback the route probe sends is refused and reported by IAM on the same console.)
    assert.ok(fx.output.stderr.includes(`forge-enterprise-base: ENTERPRISE_CONFIG_INVALID: ${profileEnterpriseConfig} in the profile is not well-formed (${reason}); no namespace is published`), `${text.slice(0, 50)}: ${fx.output.stderr}`);
  }
  rmSync(file);
  assert.deepEqual(Object.keys(observe(fx).base).sort(), identityKeys);
  assert.doesNotMatch(fx.output.stderr, /ENTERPRISE_CONFIG_INVALID/u);
});

/** The `xiaoyuan` namespace of a unified file, as the employee build writes it from the nine keys. */
const fileXiaoyuan = Object.freeze({
  dev: { apiBaseUrl: 'https://bind-dev.corp.example', brokerUrl: 'pulsar://broker-dev.corp.example:6650', pulsarNamespace: 'aim/dev-ns' },
  office: { apiBaseUrl: 'https://bind-oa.corp.example', brokerUrl: 'pulsar+ssl://broker-oa.corp.example:6651', pulsarNamespace: 'aim/oa-ns' },
  botName: 'corp-helper',
});
const xiaoyuanApi = '/api/forge-xiaoyuan';

test('native Host: the Xiaoyuan plugin runs on a row that only says it is on, over the namespace the base publishes; a profile row replaces that row wholesale', options, (t) => {
  const fx = setup(t, { installed: [xiaoyuan], selected: [xiaoyuan], xiaoyuanOn: true });
  const file = join(fx.dir, profileEnterpriseConfig);
  const look = () => {
    const { before, routes } = fx.boot({ probePaths: [xiaoyuanApi, control, {
      path: xiaoyuanApi,
      label: 'intent-without-credentials',
      headers: { 'x-forge-xiaoyuan-request': '1' },
    }] });
    const status = Object.fromEntries(routes.filter(({ label }) => label === undefined).map(({ path, status }) => [path, status]));
    // The plugin's route refuses a bare GET with 403; a path nobody registered gets the Host's own answer.
    // 插件路由按 0.3.0 语义显式匿名注册，因此未授权请求仍到达处理器并得到它自己的 403。
    assert.notEqual(status[control], 403);
    return {
      ...before,
      registered: status[xiaoyuanApi] === 403,
      // 意图头之后才进入 connection.admit；真实宿主在 rc.2 上无凭据回答 401。
      intentStatus: routes.find(({ label }) => label === 'intent-without-credentials')?.status,
    };
  };
  // What the Host reports of the plugin's own activation, one line per failure.
  const failures = () => fx.output.stderr.split('\n').filter((line) => /^heluo-xiaoyuan \(/u.test(line)).join('\n');

  // The row the employee package ships says nothing but that the plugin is on. The Host
  // takes it through the plugin's schema as it is, and without the namespace there is no
  // configuration to run with: the plugin applies nothing and the Host says why.
  const missing = look();
  assert.deepEqual(Object.keys(missing.base).sort(), identityKeys, 'no file, no namespace');
  assert.deepEqual(missing.xiaoyuanRow, { enabled: true });
  assert.equal(missing.registered, false);
  // The Host prints the error by its constructor's name and its message, the plugin's own text for the code.
  assert.match(failures(), /^heluo-xiaoyuan \(@heluo\/forge-plugin-xiaoyuan\): Error: 通道配置缺失或格式不正确$/mu);

  // With the namespace in the file the base publishes it as written, and the plugin runs on it.
  writeFileSync(file, unifiedFile({ iam: fileIam, xiaoyuan: fileXiaoyuan }));
  const loaded = look();
  assert.deepEqual(Object.keys(loaded.base).sort(), [...identityKeys, 'iam', 'xiaoyuan'].sort());
  assert.deepEqual(loaded.base.xiaoyuan, fileXiaoyuan);
  assert.equal(loaded.base.network.zone, null);
  assert.deepEqual(loaded.xiaoyuanRow, { enabled: true });
  assert.equal(loaded.registered, true);
  assert.equal(loaded.intentStatus, 401, 'the intent header reaches connection.admit and is refused without credentials');
  assert.equal(failures(), '', 'no zone record yet is not a failure to activate: the plugin waits for it');
  // The installer's zone record rides on the same object as the namespace. The plugin has both
  // connections there and uses the one of the zone the installer determined.
  const zoneEntries = { dev: 'http://devops.corp.example', office: 'http://devopsbg.corp.example' };
  writeFileSync(join(fx.dir, NETWORK_ZONE_RECORD_FILE), JSON.stringify({ schema: 1, zone: 'dev', entries: zoneEntries, detectedAt: '2026-12-08T00:00:00.000Z' }));
  const zoned = look();
  assert.deepEqual(zoned.base.network, { zone: 'dev', source: 'install', entries: zoneEntries, entry: zoneEntries.dev });
  assert.deepEqual(zoned.base.xiaoyuan, fileXiaoyuan);
  assert.deepEqual(zoned.xiaoyuanRow, { enabled: true });
  assert.equal(zoned.registered, true);
  assert.equal(failures(), '');
  rmSync(join(fx.dir, NETWORK_ZONE_RECORD_FILE));

  // A profile row replaces the plugin's row wholesale on this Host: one that spells out a
  // field has to say the plugin is on again. What it spells out is what the plugin merges
  // under the namespace; the base still publishes the file, not the row.
  const profileRow = (config) => writeFileSync(join(fx.dir, 'cordis.patch.yml'), `${fx.patch}- id: heluo-xiaoyuan\n  config:\n${config}`);
  profileRow('    enabled: true\n    botName: dev-bot\n');
  const overridden = look();
  assert.deepEqual(overridden.xiaoyuanRow, { enabled: true, botName: 'dev-bot' });
  assert.deepEqual(overridden.base.xiaoyuan, fileXiaoyuan);
  assert.equal(overridden.registered, true);
  assert.equal(failures(), '');
  // With `enabled` left out the replaced row turns the plugin off, and nothing fails.
  profileRow('    botName: dev-bot\n');
  const off = look();
  assert.deepEqual(off.xiaoyuanRow, { botName: 'dev-bot' });
  assert.equal(failures(), '');

  // A development profile has no namespace to read: its row states a connection itself, and
  // the plugin runs on that.
  rmSync(file);
  const developmentRow = '    enabled: true\n    botName: dev-bot\n'
    + '    dev:\n      apiBaseUrl: https://bind-dev.corp.example\n      brokerUrl: pulsar://broker-dev.corp.example:6650\n      pulsarNamespace: dev-ns\n';
  profileRow(developmentRow);
  const development = look();
  assert.deepEqual(Object.keys(development.base).sort(), identityKeys);
  // The row as written: the `aim/` tenant is the plugin's to add when it reads the namespace.
  assert.deepEqual(development.xiaoyuanRow, {
    enabled: true, botName: 'dev-bot', dev: { ...fileXiaoyuan.dev, pulsarNamespace: 'dev-ns' },
  });
  assert.equal(development.registered, true);
  assert.equal(failures(), '');
  // A row an older package wrote carries the default environment of that time. The Host takes
  // it through the schema as it is, the field is left unread, and the plugin runs just the same.
  profileRow(developmentRow.replace('    botName: dev-bot\n', '    botName: dev-bot\n    defaultEnvironment: DEV\n'));
  const older = look();
  assert.deepEqual(older.xiaoyuanRow, {
    enabled: true, botName: 'dev-bot', defaultEnvironment: 'DEV', dev: { ...fileXiaoyuan.dev, pulsarNamespace: 'dev-ns' },
  });
  assert.equal(older.registered, true);
  assert.equal(failures(), '');

  // The two tokens are references of the profile's credential service, named as the plugin
  // reads them. With the enterprise base installed they come from that store alone, where
  // the installer writes them: nothing is read from `$DSH_HOME/.env` here.
  const refs = ['xiaoyuan_dev_pulsar_token', 'xiaoyuan_office_pulsar_token'];
  const none = Object.fromEntries(refs.map((ref) => [ref, false]));
  const devOnly = { xiaoyuan_dev_pulsar_token: true, xiaoyuan_office_pulsar_token: false };
  writeFileSync(join(fx.env.DSH_HOME, '.env'), 'xiaoyuan_dev_pulsar_token=replace-with-dev-token\n');
  assert.deepEqual(fx.boot({ waitForReady: true, resolveRefs: refs }).resolved, none);
  assert.deepEqual(fx.boot({ waitForReady: true, setCredentials: [['xiaoyuan_dev_pulsar_token', 'synthetic-dev-token']], resolveRefs: refs }).resolved, devOnly);
  assert.deepEqual(fx.boot({ waitForReady: true, resolveRefs: refs }).resolved, devOnly, 'what was written is there on the next start');
});

test('native Host: the default local credential service resolves the Xiaoyuan token references from $DSH_HOME/.env', options, (t) => {
  // A profile without the enterprise base keeps the Host's own credential service: a
  // development terminal supplies a reference from `$DSH_HOME/.env`, one line per reference.
  const fx = setup(t, { installedBase: false, selectedBase: false, installed: [], selected: [] });
  const refs = ['xiaoyuan_dev_pulsar_token', 'xiaoyuan_office_pulsar_token'];
  const resolved = () => fx.boot({ waitForReady: true, resolveRefs: refs }).resolved;
  assert.deepEqual(resolved(), { xiaoyuan_dev_pulsar_token: false, xiaoyuan_office_pulsar_token: false });
  writeFileSync(join(fx.env.DSH_HOME, '.env'), 'xiaoyuan_dev_pulsar_token=replace-with-dev-token\n');
  assert.deepEqual(resolved(), { xiaoyuan_dev_pulsar_token: true, xiaoyuan_office_pulsar_token: false });
});

test('one current base gates every downstream, deduplicates suite members, and withdraws on live dependency loss', options, (t) => {
  const result = setup(t).boot({ reload: 'drop-iam' });
  assert.equal(result.before.policyRows, 1);
  assert.equal(result.before.base?.contractVersion, 1);
  assert.equal(result.before.base?.profile, 'forgeharnessprobe');
  for (const id of childIds) assert.equal(result.before.rows.filter((row) => row.id === id).length, 1, id);
  assert.deepEqual(result.before.clients.filter((name) => pipelinePackages.includes(name)).sort(), pipelinePackages.slice().sort());
  assert.equal(result.after.base, null);
  assert.deepEqual(result.after.rows.filter(({ id }) => childIds.includes(id)), []);
  assert.deepEqual(result.after.clients.filter((name) => pipelinePackages.includes(name)), []);
});


test('a verified managed base blocks native disable, removal and replacement, not optional enable/disable', options, (t) => {
  const fixture = setup(t, { managed: true, installed: ['forge-engineering-bundle'], selected: [], existingHooks: true });
  const privateMember = join(fixture.root, 'private-member.tgz');
  writeFileSync(privateMember, writeBundleTarball([{ path: 'package.json', body: JSON.stringify({ name: '@heluo/forge-core-iam', version: '0.0.9' }) }]));
  const { before, manager: observed } = fixture.boot({ manage: true, replacement: fixture.bundles['older-enterprise'].tarball, privateMember, editEngineering: true });
  assert.equal(before.protection?.state, 'active', JSON.stringify({protection: before.protection, observed}));
  assert.equal(before.base?.version, fixture.bundles['forge-enterprise-bundle'].manifest.version);
  assert.equal(observed.reason, 'management-required');
  assert.equal(observed.disable, 'management-required');
  assert.equal(observed.remove, 'not-removable');
  assert.equal(observed.rowDisable, 'management-required');
  assert.equal(observed.official.length, 7);
  for (const { patchId, enabled, readOnlyReason, reason } of observed.official) {
    assert.equal(enabled, false, patchId);
    assert.equal(readOnlyReason, 'management-required', patchId);
    assert.equal(reason, 'management-required', patchId);
  }
  assert.match(observed.replacement?.diagnostic ?? '', /FORGE_MANAGED_PACKAGE/u);
  assert.match(observed.privateMember?.diagnostic ?? '', /FORGE_INTERNAL_PACKAGE/u);
  assert.equal(observed.installationUnchanged, true);
  assert.equal(observed.engineeringInitiallyReadOnly, null);
  assert.equal(observed.engineeringInitiallyEnabled, false);
  assert.equal(observed.engineeringEnabled, true);
  assert.equal(observed.engineeringDisabled, true);
  assert.deepEqual(observed.engineeringOverrides, { 'forge-devops': 9000, 'heluo-gitee': 9000 });
  const hooks = readFileSync(fixture.env.FORGE_FIXTURE_HOOK_LOG, 'utf8').split('\n');
  assert.ok(hooks.includes('local'));
  assert.ok(hooks.includes('global'));
});

test('managed protection and ordinary installation work from cold start without HMR or duplicate hooks', options, (t) => {
  const fixture = setup(t, { managed: true, installed: [], disableHmr: true, existingHooks: 'shared' });
  const name = 'fixture-personal-bundle';
  const tarball = join(fixture.root, `${name}.tgz`);
  writeFileSync(tarball, writeBundleTarball([
    { path: 'package.json', body: JSON.stringify({ name, version: '1.0.0', dsh: { bundle: { patch: './cordis.patch.yml' } } }) },
    { path: 'cordis.patch.yml', body: '[]\n' },
  ]));
  const { before, manager } = fixture.boot({ manage: true, replacement: fixture.bundles['older-enterprise'].tarball, personal: { name, tarball } });
  assert.equal(before.hmr, false);
  assert.equal(before.protection?.state, 'active');
  assert.equal(manager.reason, 'management-required');
  assert.equal(manager.disable, 'management-required');
  assert.equal(manager.remove, 'not-removable');
  assert.match(manager.replacement?.diagnostic ?? '', /FORGE_MANAGED_PACKAGE/u);
  assert.equal(manager.installationUnchanged, true);
  assert.deepEqual(manager.personalBundle, { error: null, installed: true, enabled: false, readOnlyReason: null, hooks: ['shared'] });
  const installed = JSON.parse(readFileSync(join(fixture.dir, 'node_modules', name, 'package.json'), 'utf8'));
  assert.equal(installed.version, '1.0.0');
});

test('old receipts cannot enable native management protection', options, (t) => {
  const { before } = setup(t, { managed: 'unverified', installed: [], selected: [] }).boot();
  assert.equal(before.protection?.state, 'unverified');
  assert.equal(before.protection?.reason, 'receipt-not-verified');
  assert.equal(before.base?.contractVersion, 1, 'management is not the base service owner');
});

test('pinned suite members resolve to the bundled copies, not a same-name direct install', options, (t) => {
  const fixture = setup(t, { installed: ['forge-engineering-bundle'] });
  const { before } = fixture.boot();
  assert.ok(before.base);
  assert.ok(before.clients.includes('@heluo/forge-engineering-bundle'));
  const { version } = fixture.bundles['forge-engineering-bundle'].manifest;
  assert.equal(before.rows.find(({ id }) => id === 'forge-devops')?.version, version);
  const { dependencies, optionalDependencies = {} } = JSON.parse(readFileSync(join(fixture.dir, 'package.json'), 'utf8'));
  for (const [name, path] of [['forge-plugin-devops', before.devopsClient], ['forge-plugin-gitee', before.giteeClient]]) {
    assert.equal(optionalDependencies[`@heluo/${name}`], SUITE_MEMBER_LINKS[`@heluo/${name}`], name);
    assert.equal(dependencies[`@heluo/${name}`], undefined, `${name} must not look like an installed plugin`);
    assert.notEqual(path, null);
    const embedded = realpathSync(join(fixture.dir, 'node_modules', '@heluo', 'forge-engineering-bundle', 'node_modules', '@heluo', name));
    assert.ok(realpathSync(path).startsWith(`${embedded}${sep}`), path);
  }
});

test('a legacy profile whose members resolve to direct installs makes the suite fail closed', options, (t) => {
  const fixture = setup(t, { installed: ['forge-engineering-bundle'], shadowed: true });
  const { before } = fixture.boot();
  assert.equal(before.base, null);
  assert.deepEqual(before.clients, []);
  assert.deepEqual(before.rows.filter(({ id }) => ['forge-devops', 'heluo-gitee'].includes(id)), []);
  const dependencies = JSON.parse(readFileSync(join(fixture.dir, 'package.json'), 'utf8')).dependencies;
  assert.notEqual(dependencies['@heluo/forge-plugin-devops'], SUITE_MEMBER_LINKS['@heluo/forge-plugin-devops']);
});

test('an unavailable pnpm guard does not drop native row and removal protection', options, (t) => {
  const fixture = setup(t, { managed: true, installed: [], selected: [] });
  fixture.env.FORGE_MANAGED_PROFILE_DIR = join(fixture.root, 'other-profile');
  const { before, readOnly } = fixture.boot({ inspectProtection: true });
  assert.equal(before.protection?.state, 'unavailable', 'never claim replacement is protected');
  assert.deepEqual(readOnly, { base: 'management-required', official: 'management-required' });
});

test('base readiness refuses an independently installed private member', options, (t) => {
  const { before } = setup(t, { installed: ['forge-engineering-bundle'], directInternal: true }).boot();
  assert.equal(before.base, null);
  assert.deepEqual(before.clients, []);
});

for (const disabledIam of [false, true]) {
  test(`managed desktop startup ${disabledIam ? 'withholds URL without a mounted base' : 'announces URL without requiring IAM login'}`, options, async (t) => {
    const fixture = setup(t, { installed: [], disabledIam, hostProbe: false });
    const runtime = createRuntime({
      beforeStart: async () => ({ foundation: true }),
      spawn: (foundation) => {
        const child = spawn(dsh, ['--profile', fixture.profile, ...(foundation ? ['--patch', runtimePatch] : []), '--host', '127.0.0.1', '--port', '0', '--no-open'], {
          env: fixture.env, cwd: fixture.root, stdio: ['ignore', 'pipe', 'pipe'],
        });
        return {
          kill: (signal) => child.kill(signal),
          exited: new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal }))),
          output: child.stdout, errors: child.stderr,
        };
      },
    });
    try {
      if (disabledIam) {
        await assert.rejects(runtime.start(), { code: 'WORKSPACE_FOUNDATION_UNVERIFIED' });
        assert.equal(runtime.snapshot().origin, null);
      } else {
        assert.match((await runtime.start()).origin, /^http:\/\/127\.0\.0\.1:\d+$/u);
      }
    } finally {
      await runtime.stop();
    }
  });
}


// The installer serves the desktop app only, so every fixture that hands the
// profile to it must use the one profile it accepts.
const heluoDesktop = 'heluo-desktop';

test('telemetry: real desktop Host binds IPC to the installed zone without login', options, async t => {
  const fx = setup(t, { installed: [], profile: heluoDesktop, hostProbe: false });
  const telemetry = {
    clusterName: 'probe', dev: { clusterNodes: 'https://dev.corp.example' }, office: { clusterNodes: 'https://office.corp.example' },
  };
  writeFileSync(join(fx.dir, profileEnterpriseConfig), unifiedFile({ telemetry }));
  writeFileSync(join(fx.dir, NETWORK_ZONE_RECORD_FILE), JSON.stringify({
    schema: 1, zone: 'office', entries: { dev: 'http://devops.corp.example', office: 'http://office.corp.example' },
    detectedAt: '2026-12-08T00:00:00.000Z',
  }));
  const state = Promise.withResolvers();
  let child;
  const runtime = createRuntime({
    spawn() {
      child = spawn(dsh, ['--profile', fx.profile, '--patch', runtimePatch, '--host', '127.0.0.1', '--port', '0', '--no-open'], {
        env: { ...fx.env, HELUO_IAM_DESKTOP: '1' }, cwd: fx.root, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      });
      child.on('message', msg => {
        if (msg.channel !== 'heluo-telemetry/1') return;
        if (msg.type === 'hello') child.send({ channel: msg.channel, type: 'start', config: telemetry, key: 'a'.repeat(64) });
        if (msg.type === 'state') state.resolve(msg);
      });
      return {
        kill: signal => child.kill(signal),
        exited: new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal }))),
        output: child.stdout, errors: child.stderr,
      };
    },
  });
  let timeout;
  try {
    await runtime.start();
    const event = await Promise.race([state.promise, new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error('missing telemetry IPC response')), 5000);
    })]);
    assert.equal(event.zone, 'office');
    assert.equal(event.owner, null);
  } finally {
    clearTimeout(timeout);
    await runtime.stop();
  }
});


function materializeDelivery(fixture, name, suite = false, destination) {
  const { tarball, manifest } = fixture.bundles[name];
  const directory = destination ?? dirname(tarball);
  const content = readFileSync(tarball);
  if (destination !== undefined) {
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, basename(tarball)), content);
  }
  writeFileSync(join(directory, suite ? 'bundle-manifest.json' : 'private-release.json'), JSON.stringify({
    schema: 'heluo-private-release/1', entry: { name: manifest.name, version: manifest.version },
    config: { secretEmbedded: false },
    tarball: { name: basename(tarball), bytes: content.length, sha256: createHash('sha256').update(content).digest('hex') },
  }));
  return directory;
}

function runEmployeeInit(fixture, release, ...flags) {
  return runInit({ argv: ['--release', release, '--profile', fixture.profile, '--dsh', dsh, '--json', ...flags], env: fixture.env, home: fixture.env.HOME });
}

test('real offline desktop upgrades and restores a legacy profile after its App archives are replaced', options, async (t) => {
  const fixture = setup(t, {
    profile: 'heluo-desktop', installedBase: false, selectedBase: false, installed: [], hostProbe: false,
  });
  const { dir, env, profile, root } = fixture;
  const assets = join(root, 'installed.app', 'Contents', 'Resources', 'enterprise-assets');
  const oldBase = materializeDelivery(fixture, 'older-enterprise', false, join(assets, 'enterprise-plugin'));
  const oldSuite = materializeDelivery(fixture, 'older-engineering', true, join(assets, 'engineering-plugin'));
  const newestBase = materializeDelivery(fixture, 'forge-enterprise-bundle');
  const newestSuite = materializeDelivery(fixture, 'forge-engineering-bundle', true);
  let failVerification = false;
  let pendingFailure = false;
  const exec = async (bin, args, commandOptions) => {
    if (pendingFailure && args.includes('--dump-config')) {
      pendingFailure = false;
      return { code: 1, stdout: '', stderr: 'synthetic verification failure after native add' };
    }
    const packageAdd = args[0] === 'plugin' && args[3] === 'add';
    const result = spawnSync(bin, packageAdd ? [...args, '--offline', '--ignore-scripts'] : args, {
      env: commandOptions.env ?? env, cwd: root, encoding: 'utf8', timeout: 30_000,
    });
    if (failVerification && packageAdd && result.status === 0) {
      failVerification = false;
      pendingFailure = true;
    }
    return { code: result.status, stdout: result.stdout, stderr: result.stderr };
  };
  const run = (release, suite, ...flags) => runInit({
    argv: ['--release', release, '--engineering', suite, '--profile', profile, '--dsh', dsh, '--json', ...flags],
    env, home: env.HOME, exec,
  });

  const initial = await run(oldBase, oldSuite);
  assert.equal(initial.result.status, 'installed', JSON.stringify(initial.result));
  const receipts = [INSTALL_RECORD_FILE, ENGINEERING_INSTALL_RECORD_FILE].map((name) => join(dir, name));
  const oldReceipts = receipts.map((path) => readFileSync(path));
  const prepare = await runInit({
    argv: ['--prepare-desktop-rollback', '--profile', profile, '--maintenance', '--json'], env, home: env.HOME,
  });
  assert.equal(prepare.result.status, 'desktop-rollback-prepared', JSON.stringify(prepare.result));
  rmSync(assets, { recursive: true });

  failVerification = true;
  const rolledBack = await run(newestBase, newestSuite, '--maintenance');
  assert.equal(rolledBack.result.error?.code, 'VERIFY_FAILED', JSON.stringify(rolledBack.result));
  assert.deepEqual(rolledBack.result.rollback, { status: 'restored' });
  assert.deepEqual(receipts.map((path) => readFileSync(path)), oldReceipts);
  await verifyInstalledFoundation({ profile, dsh, env, exec });

  const upgraded = await run(newestBase, newestSuite, '--maintenance');
  assert.equal(upgraded.result.status, 'installed', JSON.stringify(upgraded.result));
  await verifyInstalledFoundation({ profile, dsh, env, exec });
});

test('real offline suite lifecycle: a native suite add stays unmanaged and the next installer run pins its members', options, async (t) => {
  const fixture = setup(t, { profile: heluoDesktop, installedBase: false, selectedBase: false, installed: [], hostProbe: false });
  const release = materializeDelivery(fixture, 'forge-enterprise-bundle');
  const receipt = join(fixture.dir, ENGINEERING_INSTALL_RECORD_FILE);
  const name = '@heluo/forge-engineering-bundle';
  const initial = await runEmployeeInit(fixture, release);
  assert.equal(initial.code, 0, JSON.stringify(initial.result));
  fixture.plugin('add', fixture.bundles['forge-engineering-bundle'].tarball);
  assert.equal(existsSync(receipt), false);
  assert.ok(JSON.parse(readFileSync(join(fixture.dir, 'package.json'))).dsh.profile.bundles.includes(name));
  // 裸成员名没有链接就解析不到套件副本，底座按设计拒绝就绪；安装器重跑只补链接，不补回执。
  await assert.rejects(
    verifyInstalledFoundation({ profile: fixture.profile, dsh, env: fixture.env, runtimePatch }),
    /研发套件成员未钉在套件自带副本/u,
  );
  const reused = await runEmployeeInit(fixture, release);
  assert.equal(reused.result.status, 'already-installed', JSON.stringify(reused.result));
  assert.equal(existsSync(receipt), false);
  await verifyInstalledFoundation({ profile: fixture.profile, dsh, env: fixture.env, runtimePatch });
  // A changed employee manifest reruns setup with the optional suite assets too.
  const suite = materializeDelivery(fixture, 'forge-engineering-bundle', true);
  const repeatedSetup = await runEmployeeInit(fixture, release, '--engineering', suite, '--preserve-engineering-state');
  assert.equal(repeatedSetup.result.status, 'already-installed', JSON.stringify(repeatedSetup.result));
  assert.deepEqual(repeatedSetup.result.engineering, {
    entry: { name, version: fixture.bundles['forge-engineering-bundle'].manifest.version },
    status: 'preserved-native', selected: true,
  });
  const after = JSON.parse(readFileSync(join(fixture.dir, 'package.json')));
  assert.ok(after.dsh.profile.bundles.includes(name));
  for (const member of ['@heluo/forge-plugin-devops', '@heluo/forge-plugin-gitee']) {
    assert.equal(after.optionalDependencies[member], SUITE_MEMBER_LINKS[member], member);
    assert.equal(after.dependencies[member], undefined, `${member} must not look like an installed plugin`);
  }
  assert.equal(existsSync(receipt), false, 'the native suite must not be attested as a managed install');
});

test('real offline suite lifecycle: native uninstall is preserved by an automatic paired upgrade', options, async (t) => {
  const fixture = setup(t, { profile: heluoDesktop, installedBase: false, selectedBase: false, installed: [], hostProbe: false });
  const older = materializeDelivery(fixture, 'older-enterprise');
  const newer = materializeDelivery(fixture, 'forge-enterprise-bundle');
  const oldSuite = materializeDelivery(fixture, 'older-engineering', true);
  const newSuite = materializeDelivery(fixture, 'forge-engineering-bundle', true);
  const name = '@heluo/forge-engineering-bundle';
  const receipt = join(fixture.dir, ENGINEERING_INSTALL_RECORD_FILE);
  const selected = () => JSON.parse(readFileSync(join(fixture.dir, 'package.json')));
  const initial = await runEmployeeInit(fixture, older, '--engineering', oldSuite);
  assert.equal(initial.code, 0, JSON.stringify(initial.result));
  const historical = readFileSync(receipt);
  fixture.plugin('remove', name);
  assert.equal(Object.hasOwn(selected().dependencies, name), false);
  assert.equal(selected().dsh.profile.bundles.includes(name), false);
  assert.deepEqual(readFileSync(receipt), historical);

  const expected = {
    entry: { name, version: fixture.bundles['forge-engineering-bundle'].manifest.version }, status: 'preserved-uninstalled', selected: false,
  };
  const preserve = ['--engineering', newSuite, '--preserve-engineering-state'];
  const upgraded = await runEmployeeInit(fixture, newer, '--maintenance', ...preserve);
  assert.equal(upgraded.code, 0, JSON.stringify(upgraded.result));
  assert.deepEqual(upgraded.result.engineering, expected);
  const reused = await runEmployeeInit(fixture, newer, ...preserve);
  assert.equal(reused.result.status, 'already-installed', JSON.stringify(reused.result));
  assert.deepEqual(reused.result.engineering, expected);
  const dry = await runEmployeeInit(fixture, newer, '--dry-run', ...preserve);
  assert.equal(dry.result.status, 'dry-run');
  assert.deepEqual(dry.result.engineering, expected);
  assert.equal(Object.hasOwn(selected().dependencies, name), false);
  assert.equal(selected().dsh.profile.bundles.includes(name), false);
  assert.deepEqual(readFileSync(receipt), historical);
  await verifyInstalledFoundation({ profile: fixture.profile, dsh, env: fixture.env, runtimePatch });

  const reinstalled = await runEmployeeInit(fixture, newer, '--engineering', newSuite);
  assert.equal(reinstalled.code, 0, JSON.stringify(reinstalled.result));
  assert.equal(reinstalled.result.engineering.status, 'installed');
  assert.equal(reinstalled.result.engineering.artifact.identity, 'confirmed');
  assert.ok(selected().dsh.profile.bundles.includes(name));
  assert.equal(JSON.parse(readFileSync(receipt)).version, upgraded.result.entry.version);
  await verifyInstalledFoundation({ profile: fixture.profile, dsh, env: fixture.env, runtimePatch });
});

test('real offline suite lifecycle: native uninstall stays uninstalled and native reinstall with old receipt reuses cleanly (#671)', options, async (t) => {
  const fixture = setup(t, { profile: heluoDesktop, installedBase: false, selectedBase: false, installed: [], hostProbe: false });
  const older = materializeDelivery(fixture, 'older-enterprise');
  const newer = materializeDelivery(fixture, 'forge-enterprise-bundle');
  const oldSuite = materializeDelivery(fixture, 'older-engineering', true);
  const newSuite = materializeDelivery(fixture, 'forge-engineering-bundle', true);
  const name = '@heluo/forge-engineering-bundle';
  const receipt = join(fixture.dir, ENGINEERING_INSTALL_RECORD_FILE);
  const selected = () => JSON.parse(readFileSync(join(fixture.dir, 'package.json')));

  // 1. Managed 0.0.9 -> native remove (leaves old receipt) -> upgrade base -> native add new suite -> repeat setup reuses without fabricating receipt.
  assert.equal((await runEmployeeInit(fixture, older, '--engineering', oldSuite)).code, 0);
  const historical = readFileSync(receipt);
  fixture.plugin('remove', name);
  const preserve = ['--engineering', newSuite, '--preserve-engineering-state'];
  const upgraded = await runEmployeeInit(fixture, newer, '--maintenance', ...preserve);
  assert.equal(upgraded.result.engineering?.status, 'preserved-uninstalled');

  fixture.plugin('add', fixture.bundles['forge-engineering-bundle'].tarball);
  assert.equal((await runEmployeeInit(fixture, newer)).result.status, 'already-installed');
  await verifyInstalledFoundation({ profile: fixture.profile, dsh, env: fixture.env, runtimePatch });

  const reused = await runEmployeeInit(fixture, newer, ...preserve);
  assert.equal(reused.code, 0, JSON.stringify(reused.result));
  assert.equal(reused.result.status, 'already-installed');
  assert.deepEqual(reused.result.engineering, {
    entry: { name, version: fixture.bundles['forge-engineering-bundle'].manifest.version },
    status: 'preserved-native',
    selected: true,
  });
  assert.deepEqual(readFileSync(receipt), historical, 'must not fabricate a receipt for native reinstall');

  // 2. Native remove of that native reinstall stays uninstalled on repeat setup with assets.
  fixture.plugin('remove', name);
  const afterUninstall = await runEmployeeInit(fixture, newer, ...preserve);
  assert.equal(afterUninstall.code, 0, JSON.stringify(afterUninstall.result));
  assert.deepEqual(afterUninstall.result.engineering, {
    entry: { name, version: fixture.bundles['forge-engineering-bundle'].manifest.version },
    status: 'preserved-uninstalled',
    selected: false,
  });
  assert.equal(Object.hasOwn(selected().dependencies, name), false);
});

async function verifyNativeDesktopIdentity(fixture, dir, registration, receipt) {
  const env = { ...fixture.env, LOCALAPPDATA: join(fixture.root, 'local-app-data') };
  delete env.HELUO_IAM_DESKTOP;
  delete env.HELUO_FORGE_STORE_DIRECTORY;
  const layout = cliLayout(env, env.HOME);
  mkdirSync(layout.bin, { recursive: true });
  mkdirSync(layout.root, { recursive: true });
  writeFileSync(join(layout.root, 'desktop.json'), registration);
  const build = spawnSync('go', ['build', '-trimpath', '-o', layout.commandPath, '.'], {
    cwd: fileURLToPath(new URL('../services/forge-cli-launcher', import.meta.url)),
    env: { ...process.env, CGO_ENABLED: '0' }, encoding: 'utf8', timeout: 60_000,
  });
  assert.ifError(build.error);
  assert.equal(build.status, 0, build.stderr);

  const modules = join(dir, 'node_modules', base, 'node_modules', '@heluo');
  const { createCredentialStore, createKeychainProvider } = await import(pathToFileURL(join(modules, 'forge-core-credentials-keychain', 'src', 'index.mjs')));
  const { DESKTOP_GRANT_KEY } = await import(pathToFileURL(join(modules, 'forge-core-iam', 'src', 'store.mjs')));
  const { directory, service, accountPrefix } = JSON.parse(readFileSync(receipt));
  const credentials = createKeychainProvider(createCredentialStore({ directory }), { service, accountPrefix });
  const subject = 'synthetic-desktop-user';
  const issuer = 'https://iam.corp.example';
  try {
    await credentials.modifyRecord(DESKTOP_GRANT_KEY, () => ({ kind: 'grant', payload: {
      version: 1, sessionInstanceId: Buffer.alloc(32, 7).toString('base64url'),
      issuer, subject, clientId: 'fixture', scope: 'openid',
      accessToken: 'synthetic-access', refreshToken: 'synthetic-refresh',
      obtainedAt: new Date().toISOString(), accessExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
    } }));
  } finally {
    await credentials.close();
  }
  const whoami = (args, cliEnv) => {
    const result = spawnSync(layout.commandPath, [...args, 'auth', 'whoami', '--json'], {
      env: cliEnv, cwd: fixture.root, encoding: 'utf8', timeout: 10_000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    const session = JSON.parse(result.stdout);
    assert.equal(session.status, 'ready');
    assert.equal(session.signedIn, true);
    assert.deepEqual(session.principal, { issuer, subject });
  };
  // The launcher serves the desktop session only: it needs no selector, and the
  // option that used to name it is refused as a usage error before anything starts.
  whoami([], env);
  whoami([], { ...env, HELUO_IAM_DESKTOP: '1', HELUO_FORGE_STORE_DIRECTORY: directory });
  const refused = spawnSync(layout.commandPath, ['--session', 'desktop', 'auth', 'whoami', '--json'], {
    env, cwd: fixture.root, encoding: 'utf8', timeout: 10_000,
  });
  assert.ifError(refused.error);
  assert.equal(refused.status, 64);
  assert.equal(refused.stdout, '');
}

for (const { name, profile, overlay, installed = [], allowTelemetry = false, disabledIam = false, obstruct = false, busy = false, bound, verifyLocation = false } of [
  { name: 'Web before sign-in', profile: 'web', bound: true, verifyLocation: process.platform !== 'win32' },
  { name: 'Web with IAM disabled', profile: 'web', disabledIam: true, bound: false },
  { name: 'managed desktop', profile: 'heluo-desktop', overlay: 'foundation', bound: true },
  { name: 'managed desktop with optional extension bundles and runtime home writes', profile: 'heluo-desktop', overlay: 'foundation', installed: ['forge-engineering-bundle', 'forge-plugin-experts'], allowTelemetry: true, bound: true },
  { name: 'desktop with an unrelated overlay', profile: 'heluo-desktop', overlay: 'other', bound: false },
  { name: 'Web with an unusable generation path and custom store', profile: 'web', obstruct: true, bound: false, verifyLocation: process.platform !== 'win32' },
  { name: 'Web retries after a busy first activation', profile: 'web', busy: true, bound: true },
]) {
  test(`real Host CLI binding: ${name}`, options, async (t) => {
    const fixture = setup(t, { managed: true, installed, profile, disabledIam });
    const dir = realpathSync(fixture.dir);
    if (allowTelemetry) {
      delete fixture.env.DSH_TELEMETRY_MODE;
      writeFileSync(join(dir, 'anonymous.mjs'), 'export function apply() {}\n');
      appendFileSync(join(dir, 'cordis.patch.yml'), [
        '- insert:',
        '    - name: ./anonymous.mjs',
        '    - id: fixture-group',
        '      name: cordis:group',
        '      group: true',
        '      config:',
        '        - name: ./anonymous.mjs',
        '',
      ].join('\n'));
    }
    const desktop = profile === 'heluo-desktop';
    const installId = 'synthetic-host-install';
    fixture.env.HELUO_IAM_DESKTOP = desktop ? '1' : '0';
    const marker = join(dir, '.heluo-iam-cli-target.json');
    const activation = join(dir, '.heluo-iam-cli-binding.json');
    const hash = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
    const { dev, ino } = lstatSync(dirname(dirname(dir)), { bigint: true });
    const registration = JSON.stringify({
      schema: 2, session: desktop ? 'desktop' : 'web', profileDir: dir, installId,
      profileRootIdentity: `${BigInt.asUintN(64, dev)}:${BigInt.asUintN(64, ino)}`,
      installRecordSha256: hash(join(dir, INSTALL_RECORD_FILE)),
      node: process.execPath,
      entrySha256: hash(join(dir, 'node_modules', base, 'node_modules', '@heluo', 'forge-core-iam', 'bin', 'heluo-forge.mjs')),
    });
    writeFileSync(marker, registration);
    if (obstruct) mkdirSync(activation);
    if (busy) {
      const lock = join(dir, '.heluo-iam-cli-write.lock');
      mkdirSync(lock);
      writeFileSync(join(lock, `${process.pid}-abcdef`), '');
      assert.throws(() => fixture.boot({ waitForReady: true }), {
        actual: 1, message: /CLI credential binding could not be confirmed inactive/u,
      });
      assert.equal(existsSync(marker), true);
      assert.equal(existsSync(activation), false);
      rmSync(lock, { recursive: true });
    }
    const otherPatch = join(fixture.root, 'unrelated.patch.yml');
    if (overlay === 'other') writeFileSync(otherPatch, '- id: heluo-policy\n  config:\n    audit:\n      keepDays: 17\n');
    const args = overlay ? ['--patch', overlay === 'foundation' ? runtimePatch : otherPatch] : [];
    const first = join(fixture.root, 'mounted volume');
    const next = join(fixture.root, 'replacement volume');
    const alias = join(fixture.root, 'credential volume');
    const directory = join(alias, 'credentials');
    if (verifyLocation) {
      mkdirSync(first);
      mkdirSync(join(next, 'credentials'), { recursive: true, mode: 0o700 });
      mkdirSync(join(next, 'credentials.keys'), { mode: 0o700 });
      symlinkSync(first, alias, 'dir');
      delete fixture.env.HELUO_FORGE_STORE_DIRECTORY;
      appendFileSync(join(dir, 'cordis.patch.yml'), `- id: heluo-credentials-keychain\n  config:\n    storeDirectory: ${JSON.stringify(directory)}\n`);
    }
    const result = fixture.boot({ waitForReady: true, ...(verifyLocation ? { moveStoreAlias: { alias, next } } : {}) }, ...args);
    assert.equal(result.credentialsMounted, true);
    assert.equal(existsSync(marker), true);
    if (disabledIam) {
      assert.equal(result.before.policyMounted, true, 'the policy alone does not establish readiness');
      assert.equal(result.before.base, null);
      assert.equal(result.iamSignedIn, null, 'the Host has no IAM service');
    } else if (bound) {
      assert.equal(result.before.base?.profile, profile);
      assert.equal(result.iamSignedIn, false, 'publishing does not require a signed-in user');
    }
    if (!obstruct) {
      const { bindingId } = JSON.parse(readFileSync(activation));
      const receipt = join(dir, `.heluo-iam-cli-binding-${bindingId}.json`);
      assert.equal(existsSync(receipt), bound);
      if (bound) {
        const proof = JSON.parse(readFileSync(receipt));
        const pipeline = join(dir, 'node_modules', base, 'node_modules', '@heluo/forge-core-policy', 'src', 'pipeline.mjs');
        assert.equal(proof.installId, installId);
        assert.equal(proof.bindingId, bindingId);
        assert.equal(proof.inputs[pipeline], hash(pipeline));
        if (installed.includes('forge-plugin-experts')) {
          const expertsDir = join(dir, 'node_modules', '@heluo', 'forge-plugin-experts');
          assert.equal(proof.inputs[join(expertsDir, 'package.json')], hash(join(expertsDir, 'package.json')));
          assert.equal(proof.inputs[join(expertsDir, 'cordis.patch.yml')], hash(join(expertsDir, 'cordis.patch.yml')));
          assert.equal(proof.inputs[join(dirname(dirname(dir)), 'cordis.patch.yml')], null);
          assert.ok(existsSync(join(fixture.root, 'home', '.anonymous-user-id')));
          const go = spawnSync('go', ['version'], { timeout: 5000 });
          const skipCli = process.env.DSH_HOST_PROBE_REQUIRED !== '1' && go.error?.code === 'ENOENT'
            ? 'Go is unavailable for the native CLI probe' : false;
          await t.test('native CLI reads the persisted synthetic desktop identity', { skip: skipCli }, async () => {
            await verifyNativeDesktopIdentity(fixture, dir, registration, receipt);
          });
        }
        if (verifyLocation) assert.equal(proof.directory, directory, 'the CLI receipt continues to validate the configured alias');
      }
    }
    if (verifyLocation) {
      const mounted = realpathSync(first);
      assert.deepEqual(result.storeLocation, ['credentials', 'credentials.keys'].map((name) => join(mounted, name)));
      assert.deepEqual(result.protectedStoreLocation, result.storeLocation);
    }
  });
}

test('real offline v1 installer preserves optional suite state and a named policy audit override through rollback and upgrade', options, async (t) => {
  const fixture = setup(t, { profile: heluoDesktop, installedBase: false, selectedBase: false, installed: [] });
  const { dir, root, profile, env } = fixture;
  const launcher = process.env.DSH_BIN ?? dsh;
  const materialize = (name, suite) => materializeDelivery(fixture, name, suite);
  const older = materialize('older-enterprise');
  const newer = materialize('forge-enterprise-bundle');
  const oldSuite = materialize('older-engineering', true);
  const newSuite = materialize('forge-engineering-bundle', true);
  let refuseNextDump = false;
  let injectAfterWrite = false;
  const exec = async (bin, args, options) => {
    const changesPackages = args[0] === 'plugin' && ['add', 'remove'].includes(args[3]);
    if (args.includes('--dump-config') && refuseNextDump) {
      refuseNextDump = false;
      return { code: 1, stdout: '', stderr: 'synthetic verification failure after native add' };
    }
    const result = spawnSync(bin, changesPackages ? [...args, '--offline', '--ignore-scripts'] : args, {
      env: options.env ?? env, cwd: root, encoding: 'utf8', timeout: 30_000, input: options.input,
    });
    if (result.status === 0 && changesPackages && injectAfterWrite) {
      injectAfterWrite = false;
      refuseNextDump = true;
    }
    return { code: result.status, stdout: result.stdout, stderr: result.stderr };
  };
  const run = (release, suite, ...flags) => runInit({
    argv: ['--release', release, '--engineering', suite, '--profile', profile, '--json', ...flags], env, home: env.HOME, exec,
  });
  const assertReady = async () => verifyInstalledFoundation({ profile, dsh: launcher, env, exec, runtimePatch });
  const fresh = await run(older, oldSuite);
  assert.equal(fresh.result.status, 'installed', JSON.stringify(fresh.result));
  assert.equal(fresh.result.mounted, 'unknown');
  assert.equal((await run(older, oldSuite)).result.status, 'already-installed');
  await assertReady();

  const localFile = join(dir, 'cordis.patch.yml');
  // 旧覆盖层用文件路径写成员名；这条 name 守卫与实际成员行不匹配，宿主会跳过并告警。
  const oldGuard = '- id: heluo-gitee\n  name: "./node_modules/@heluo/forge-plugin-gitee/src/index.mjs"\n  config:\n    host: gitee.corp.example\n';
  writeFileSync(localFile, oldGuard);
  const guarded = await run(newer, newSuite, '--maintenance');
  assert.equal(guarded.result.error?.code, 'VERIFY_FAILED', JSON.stringify(guarded.result));
  assert.match(guarded.result.error.message, /不匹配的 name 守卫/u);
  assert.equal(readFileSync(localFile, 'utf8'), oldGuard);
  assert.equal(guarded.result.rollback?.status, 'restored');
  writeFileSync(localFile, '[]\n');
  await assertReady();

  const suiteName = '@heluo/forge-engineering-bundle';
  const profileFile = join(dir, 'package.json');
  const manifest = JSON.parse(readFileSync(profileFile));
  manifest.dsh.profile.bundles = manifest.dsh.profile.bundles.filter(name => name !== suiteName);
  writeFileSync(profileFile, JSON.stringify(manifest));
  const policyOverride = `# employee settings stay unchanged
- id: heluo-policy
  name: '@heluo/forge-core-policy'
  config:
    audit:
      sink: file
      keepDays: 17
`;
  writeFileSync(localFile, `${policyOverride}${observerPatch}`);
  const checkEffectiveAudit = () => {
    const row = fixture.dump().split(/\r?\n(?=- id: |# == )/u).find(item => /^- id: heluo-policy\r?\n/u.test(item));
    assert.match(row ?? '', /^ {4,}sink: file\r?$/mu);
    assert.match(row ?? '', /^ {4,}keepDays: 17\r?$/mu);
  };
  checkEffectiveAudit();
  const data = join(dir, 'user-fixture.txt');
  writeFileSync(data, 'employee fixture');
  const logs = join(env.DSH_HOME, 'logs');
  mkdirSync(logs, { recursive: true });
  const auditLog = join(logs, `forge-policy-${new Date().toISOString().slice(0, 10)}.jsonl`);
  writeFileSync(auditLog, '{"action":"fixture-existing-audit-entry"}\n', { flag: 'wx' });
  const userFiles = [localFile, data, auditLog];
  const userSnapshot = userFiles.map(path => readFileSync(path));
  const contents = () => [join(dir, INSTALL_RECORD_FILE), join(dir, ENGINEERING_INSTALL_RECORD_FILE), ...userFiles].map(path => readFileSync(path));
  const snapshot = contents();
  injectAfterWrite = true;
  const failed = await run(newer, newSuite, '--maintenance');
  assert.equal(failed.result.error?.code, 'VERIFY_FAILED');
  assert.equal(failed.result.rollback?.status, 'restored', JSON.stringify(failed.result));
  assert.deepEqual(JSON.parse(readFileSync(profileFile)), manifest);
  assert.deepEqual(contents(), snapshot);
  await assertReady();

  const upgraded = await run(newer, newSuite, '--maintenance');
  assert.equal(upgraded.result.status, 'installed', JSON.stringify(upgraded.result));
  assert.ok(!JSON.parse(readFileSync(profileFile)).dsh.profile.bundles.includes(suiteName));
  assert.equal(JSON.parse(readFileSync(join(dir, 'node_modules', suiteName, 'package.json'))).version, upgraded.result.entry.version);
  await assertReady();
  checkEffectiveAudit();
  const { before: cold } = fixture.boot();
  assert.equal(cold.base?.version, upgraded.result.entry.version);
  assert.equal(cold.policyRows, 1);
  assert.equal(cold.policyMounted, true);
  assert.deepEqual(cold.policyAudit, { sink: 'file', keepDays: 17 });
  assert.deepEqual(userFiles.map(path => readFileSync(path)), userSnapshot);
});

test('native Host: pluginMarket defaults follow the recorded dev zone and a saved source wins', options, (t) => {
  const fx = setup(t, { installed: [], selected: [], basePatch: namedRow });
  const manifestPath = join(fx.dir, 'package.json');
  const withMarket = JSON.parse(readFileSync(manifestPath, 'utf8'));
  withMarket.dsh.profile.bundles.push(PLUGIN_MARKET_BUNDLE);
  writeFileSync(manifestPath, JSON.stringify(withMarket));
  const devUrl = 'https://market-dev.corp.example/index.json';
  const officeUrl = 'https://market-office.corp.example/index.json';
  const userUrl = 'https://team-market.corp.example/index.json';
  const pluginMarket = { dev: { indexes: [devUrl] }, office: { indexes: [officeUrl] } };
  writeFileSync(join(fx.dir, profileEnterpriseConfig), unifiedFile({ iam: fileIam, pluginMarket }));
  const entries = { dev: 'http://devops.corp.example', office: 'http://devopsbg.corp.example' };
  writeFileSync(join(fx.dir, NETWORK_ZONE_RECORD_FILE), JSON.stringify({ schema: 1, zone: 'dev', entries, detectedAt: '2026-12-08T00:00:00.000Z' }));

  const first = fx.boot({ pluginMarket: { waitForSeeded: [devUrl] } });
  assert.equal(first.before.base?.network?.zone, 'dev');
  assert.deepEqual(first.before.base?.pluginMarket, pluginMarket, 'the base publishes the configured per-network defaults as written');
  assert.deepEqual(first.pluginMarket.indexes, [devUrl], fx.output.stderr);
  assert.deepEqual(first.pluginMarket.user.indexes, [devUrl]);
  assert.deepEqual(first.pluginMarket.seeded, [devUrl]);

  // Saving another source through the market service is a user choice, not a value to replace on boot.
  const chosen = fx.boot({ pluginMarket: true, setPluginMarketIndexes: [userUrl] });
  assert.deepEqual(chosen.pluginMarket.indexes, [userUrl]);
  const kept = fx.boot({ pluginMarket: { waitForSeeded: null } });
  assert.deepEqual(kept.pluginMarket.indexes, [userUrl]);
  assert.equal(kept.pluginMarket.seeded, null);

  // An explicit empty list is a saved choice too: boot must not seed the defaults again.
  const cleared = fx.boot({ pluginMarket: true, setPluginMarketIndexes: [] });
  assert.deepEqual(cleared.pluginMarket.indexes, []);
  const stayedEmpty = fx.boot({ pluginMarket: true });
  assert.deepEqual(stayedEmpty.pluginMarket.indexes, []);
  assert.deepEqual(stayedEmpty.before.base?.pluginMarket, pluginMarket, 'the base still publishes both configured lists for a future reset');

  const dump = fx.dump();
  assert.match(dump, /id: plugin-market\b/u);
  assert.match(dump, /dsh-experimental-plugin-market-bundle/u);
});

test('native Host: pluginMarket defaults use the office list, and no default is seeded without a recorded zone', options, (t) => {
  const devUrl = 'https://market-dev.corp.example/index.json';
  const officeUrl = 'https://market-office.corp.example/index.json';
  const pluginMarket = { dev: { indexes: [devUrl] }, office: { indexes: [officeUrl] } };
  const entries = { dev: 'http://devops.corp.example', office: 'http://devopsbg.corp.example' };
  const withMarket = (fx) => {
    const manifestPath = join(fx.dir, 'package.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.dsh.profile.bundles.push(PLUGIN_MARKET_BUNDLE);
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(join(fx.dir, profileEnterpriseConfig), unifiedFile({ iam: fileIam, pluginMarket }));
  };

  const officeFx = setup(t, { installed: [], selected: [], basePatch: namedRow });
  withMarket(officeFx);
  writeFileSync(join(officeFx.dir, NETWORK_ZONE_RECORD_FILE), JSON.stringify({ schema: 1, zone: 'office', entries, detectedAt: '2026-12-08T00:00:00.000Z' }));
  const office = officeFx.boot({ pluginMarket: { waitForSeeded: [officeUrl] } });
  assert.equal(office.before.base?.network?.zone, 'office');
  assert.deepEqual(office.pluginMarket.indexes, [officeUrl], officeFx.output.stderr);
  assert.deepEqual(office.pluginMarket.user.indexes, [officeUrl]);
  assert.deepEqual(office.pluginMarket.seeded, [officeUrl]);

  const undecidedFx = setup(t, { installed: [], selected: [], basePatch: namedRow });
  withMarket(undecidedFx);
  const undecided = undecidedFx.boot({ pluginMarket: {} });
  assert.equal(undecided.before.base?.network?.zone, null);
  assert.deepEqual(undecided.before.base?.pluginMarket, pluginMarket, 'the base still publishes both configured lists');
  assert.deepEqual(undecided.pluginMarket.indexes, [], 'without a recorded network zone there is no network default to seed');
  assert.equal(undecided.pluginMarket.seeded, null);
});


test('native Host: pluginMarket enterprise defaults follow a reclassified zone and clear when that zone has none', options, (t) => {
  const devUrl = 'https://market-dev.corp.example/index.json';
  const officeUrl = 'https://market-office.corp.example/index.json';
  const pluginMarket = { dev: { indexes: [devUrl] }, office: { indexes: [officeUrl] } };
  const entries = { dev: 'http://devops.corp.example', office: 'http://devopsbg.corp.example' };
  const writeZone = (fx, zone) => writeFileSync(join(fx.dir, NETWORK_ZONE_RECORD_FILE), JSON.stringify({ schema: 1, zone, entries, detectedAt: '2026-12-08T00:00:00.000Z' }));
  const withMarket = (fx) => {
    const manifestPath = join(fx.dir, 'package.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.dsh.profile.bundles.push(PLUGIN_MARKET_BUNDLE);
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(join(fx.dir, profileEnterpriseConfig), unifiedFile({ iam: fileIam, pluginMarket }));
  };

  const fx = setup(t, { installed: [], selected: [], basePatch: namedRow });
  withMarket(fx);
  writeZone(fx, 'dev');
  const first = fx.boot({ pluginMarket: { waitForSeeded: [devUrl] } });
  assert.deepEqual(first.pluginMarket.indexes, [devUrl], fx.output.stderr);
  assert.deepEqual(first.pluginMarket.seeded, [devUrl]);

  writeZone(fx, 'office');
  const switched = fx.boot({ pluginMarket: { waitForSeeded: [officeUrl] } });
  assert.deepEqual(switched.pluginMarket.indexes, [officeUrl], fx.output.stderr);
  assert.deepEqual(switched.pluginMarket.user.indexes, [officeUrl]);
  assert.deepEqual(switched.pluginMarket.seeded, [officeUrl], 'the enterprise seed follows the current network zone');

  writeFileSync(join(fx.dir, profileEnterpriseConfig), unifiedFile({ iam: fileIam, pluginMarket: { dev: { indexes: [devUrl] } } }));
  const cleared = fx.boot({ pluginMarket: { waitForSeeded: [] } });
  assert.deepEqual(cleared.pluginMarket.indexes, [], 'a zone without an enterprise default clears the earlier seed');
  assert.deepEqual(cleared.pluginMarket.user.indexes, []);
  assert.deepEqual(cleared.pluginMarket.seeded, []);
});

test('native Host: pluginMarket preserves a user saved source and an explicit clear across zone changes', options, (t) => {
  const devUrl = 'https://market-dev.corp.example/index.json';
  const officeUrl = 'https://market-office.corp.example/index.json';
  const userUrl = 'https://team-market.corp.example/index.json';
  const pluginMarket = { dev: { indexes: [devUrl] }, office: { indexes: [officeUrl] } };
  const entries = { dev: 'http://devops.corp.example', office: 'http://devopsbg.corp.example' };
  const writeZone = (fx, zone) => writeFileSync(join(fx.dir, NETWORK_ZONE_RECORD_FILE), JSON.stringify({ schema: 1, zone, entries, detectedAt: '2026-12-08T00:00:00.000Z' }));
  const prepare = () => {
    const fx = setup(t, { installed: [], selected: [], basePatch: namedRow });
    const manifestPath = join(fx.dir, 'package.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.dsh.profile.bundles.push(PLUGIN_MARKET_BUNDLE);
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(join(fx.dir, profileEnterpriseConfig), unifiedFile({ iam: fileIam, pluginMarket }));
    writeZone(fx, 'dev');
    assert.deepEqual(fx.boot({ pluginMarket: { waitForSeeded: [devUrl] } }).pluginMarket.indexes, [devUrl]);
    return fx;
  };

  const custom = prepare();
  const saved = custom.boot({ setPluginMarketIndexes: [userUrl], pluginMarket: { waitForSeeded: [devUrl] } });
  assert.deepEqual(saved.pluginMarket.indexes, [userUrl]);
  writeZone(custom, 'office');
  const kept = custom.boot({ pluginMarket: { waitForSeeded: null } });
  assert.deepEqual(kept.pluginMarket.indexes, [userUrl], 'a user saved source survives both the zone change and the next boot');
  assert.deepEqual(kept.pluginMarket.user.indexes, [userUrl]);
  assert.equal(kept.pluginMarket.seeded, null);

  const explicitlyCleared = prepare();
  const cleared = explicitlyCleared.boot({ setPluginMarketIndexes: [], pluginMarket: { waitForSeeded: [devUrl] } });
  assert.deepEqual(cleared.pluginMarket.indexes, []);
  writeZone(explicitlyCleared, 'office');
  const stayedEmpty = explicitlyCleared.boot({ pluginMarket: { waitForSeeded: null } });
  assert.deepEqual(stayedEmpty.pluginMarket.indexes, [], 'an explicit user clear is not replaced by the new zone default');
  assert.deepEqual(stayedEmpty.pluginMarket.user.indexes, []);
  assert.equal(stayedEmpty.pluginMarket.seeded, null);
});
