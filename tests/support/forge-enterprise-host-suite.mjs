import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readBundleEntries } from '../../scripts/lib/bundle-archive.mjs';
import { writeBundleTarball } from '../../scripts/lib/bundle-write.mjs';
import { injectPatchConfig } from '../../scripts/lib/private-bundle.mjs';
import { SUITE_MEMBER_LINKS, locateDsh } from '../../scripts/init-enterprise-plugin.mjs';
import {
  HOST_TEST_BUNDLE_CONSUMERS,
  buildHostTestBundles,
  readHostTestBundles,
} from './forge-enterprise-host-bundles.mjs';

export const base = '@heluo/forge-enterprise-bundle';
export const consumers = HOST_TEST_BUNDLE_CONSUMERS;
export const pipelinePackages = consumers.map((name) => `@heluo/${name}`);
export const childIds = ['heluo-engineering-ui', 'heluo-issue-delivery-skill', 'heluo-browser-automation-skill', 'forge-devops', 'heluo-gitee', 'heluo-devops-workbench', 'heluo-skills-manager', 'forge-experts'];
// Not a suite member: the one extension whose configuration is the namespace the base publishes for it.
export const xiaoyuan = 'forge-plugin-xiaoyuan';
export const dsh = process.env.DSH_BIN ?? locateDsh(process.env) ?? 'dsh';
const requiredVersion = readFileSync(new URL('../../.dsh-version', import.meta.url), 'utf8').trim();
const hostVersion = spawnSync(dsh, ['--version'], { encoding: 'utf8', timeout: 5000 });
const actualVersion = hostVersion.status === 0 ? hostVersion.stdout.trim() : null;
if (process.env.DSH_HOST_PROBE_REQUIRED === '1') {
  assert.ifError(hostVersion.error);
  assert.equal(hostVersion.status, 0, `dsh --version failed (${hostVersion.signal ?? `exit ${hostVersion.status}`})`);
  assert.equal(actualVersion, requiredVersion, 'required Forge Host probes must run with the locked DSH version');
}
const skip = actualVersion === requiredVersion ? false : `requires DSH_BIN on ${requiredVersion} (actual: ${actualVersion || 'unavailable'})`;
export const options = { skip, timeout: 120_000 };
export const runtimePatch = fileURLToPath(new URL('../../services/forge-desktop/src/foundation-web.patch.yml', import.meta.url));
export const observerPatch = '- insert:\n    - id: probe-foundation\n      name: ./probe-foundation.mjs\n';
export const profileEnterpriseConfig = '.heluo-enterprise-config.json';
// The `iam` section of a public-mode file with explicit endpoints, so loading needs no network,
// and a callback path unlike the schema's default: only a plugin that runs with this very
// section registers it.
export const fileIam = Object.freeze({
  issuer: 'https://iam.corp.example',
  authorizationEndpoint: 'https://iam.corp.example/authorize',
  tokenEndpoint: 'https://iam.corp.example/token',
  jwksUri: 'https://iam.corp.example/jwks',
  clientId: 'dsh-desktop',
  redirectPath: '/from-file/callback',
});
export const fileDesktop = { presentation: { iamDisplayName: '集团统一认证' } };
export const unifiedFile = (config, install) => `${JSON.stringify({ schema: 'heluo-enterprise-config/1', config, install }, null, 2)}\n`;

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
function buildFixture(t, { installedBase = true, selectedBase = true, installed = consumers, selected = installed, oldBase = false, disabledIam = false, managed = false, disableHmr = false, existingHooks = false, shadowed = false, directInternal = false, hostProbe = true, profile = 'forgeharnessprobe', basePatch, profilePatch = '', xiaoyuanOn = false } = {}) {
  bundles ??= (() => {
    const prebuilt = process.env.DSH_HOST_TEST_BUNDLES_DIR;
    if (prebuilt) return readHostTestBundles(prebuilt);
    const output = mkdtempSync(join(tmpdir(), 'forge-host-artifacts-'));
    process.once('exit', () => rmSync(output, { recursive: true, force: true }));
    // older-* 用当前名 + 0.0.9 版本模拟「同一组件的旧版本安装」；改名后旧 npm 名
    // 会被宿主视为无关包，无法再表达版本错配场景。
    return buildHostTestBundles(output);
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
    // 桌面壳启动 Host 时恒带该标记（services/forge-desktop/src/main.mjs）；它只表示
    // Host 运行在桌面壳内，桌面 profile 的夹具与真实启动方式一致。
    ...(profile === 'heluo-desktop' ? { HELUO_IAM_DESKTOP: '1' } : {}),
  };
  function run(...args) {
    const result = spawnSync(dsh, args, { env, cwd: root, encoding: 'utf8', timeout: 60_000 });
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
  const { patch } = applyFixtureOverlays(root, profile, bundles, env, { managed, disableHmr, disabledIam, hostProbe, profilePatch, existingHooks });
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

function applyFixtureOverlays(root, profile, bundleMap, env, { managed, disableHmr, disabledIam, hostProbe, profilePatch, existingHooks }) {
  const dir = join(root, 'home', 'profiles', profile);
  const patch = [
    managed && '- id: plugin-manager\n  disabled: false\n',
    disableHmr && '- id: hmr\n  disabled: true\n',
    disabledIam && '- id: heluo-iam\n  disabled: true\n',
    hostProbe && observerPatch,
    profilePatch,
  ].filter(Boolean).join('');
  writeFileSync(join(dir, 'cordis.patch.yml'), patch || '[]\n');
  if (hostProbe) writeFileSync(join(dir, 'probe-foundation.mjs'), readFileSync(new URL('./forge-enterprise-host.mjs', import.meta.url)));
  if (managed) {
    const { manifest: pkg, tarball } = bundleMap['forge-enterprise-bundle'];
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
  return { patch: patch || '[]\n' };
}

const profileTemplates = new Map();

function normalizeSetupOptions({
  installedBase = true,
  selectedBase = true,
  installed = consumers,
  selected = installed,
  oldBase = false,
  disabledIam = false,
  managed = false,
  disableHmr = false,
  existingHooks = false,
  shadowed = false,
  directInternal = false,
  hostProbe = true,
  profile = 'forgeharnessprobe',
  basePatch,
  profilePatch = '',
  xiaoyuanOn = false,
} = {}) {
  return { installedBase, selectedBase, installed, selected, oldBase, disabledIam, managed, disableHmr, existingHooks, shadowed, directInternal, hostProbe, profile, basePatch, profilePatch, xiaoyuanOn };
}

function profileTemplateKey(options) {
  return JSON.stringify([
    options.installedBase,
    options.selectedBase,
    options.installed,
    options.selected,
    options.oldBase,
    options.shadowed,
    options.directInternal,
    options.profile,
    typeof options.basePatch === 'function' ? Function.prototype.toString.call(options.basePatch) : options.basePatch,
    options.xiaoyuanOn,
  ]);
}

function relocateEnv(env, fromRoot, toRoot) {
  const prefix = `${fromRoot}${sep}`;
  return Object.fromEntries(Object.entries(env).map(([key, value]) => [
    key,
    key !== 'pnpm_config_store_dir' && typeof value === 'string' && (value === fromRoot || value.startsWith(prefix))
      ? `${toRoot}${value.slice(fromRoot.length)}`
      : value,
  ]));
}

function clonedFixture({ root, template, options }) {
  const { bundles: bundleMap, profile, manifest } = template;
  const dir = join(root, 'home', 'profiles', profile);
  const env = relocateEnv(template.env, template.root, root);
  const { patch } = applyFixtureOverlays(root, profile, bundleMap, env, options);
  const run = (...args) => {
    const result = spawnSync(dsh, args, { env, cwd: root, encoding: 'utf8', timeout: 60_000 });
    assert.equal(result.status, 0, `${args.join(' ')}: ${result.error?.message ?? result.stderr}\n${result.stdout.slice(-3500)}`);
    return result;
  };
  const output = { stderr: '' };
  return {
    env, dir, root, profile, bundles: bundleMap, manifest: structuredClone(manifest), patch,
    dump: () => run('--profile', profile, '--dump-config').stdout,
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

export function setup(t, rawOptions = {}) {
  const options = normalizeSetupOptions(rawOptions);
  const key = profileTemplateKey(options);
  let template = profileTemplates.get(key);
  if (template === undefined) {
    // Profiles that differ only in patch, receipt or hook overlays share one installed base.
    // The template outlives individual tests; every test receives its own copied profile tree.
    const exitScope = { after(callback) { process.once('exit', callback); } };
    template = buildFixture(exitScope, {
      ...options, managed: false, disableHmr: false, disabledIam: false, existingHooks: false, hostProbe: false, profilePatch: '',
    });
    profileTemplates.set(key, template);
  }
  const root = mkdtempSync(join(tmpdir(), 'forge-foundation-host-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  rmSync(root, { recursive: true, force: true });
  const templateStore = join(template.root, 'store');
  // pnpm records its absolute store path in node_modules/.modules.yaml; keep every
  // clone on the template store so offline reinstall stays valid without copying cache bytes.
  cpSync(template.root, root, {
    recursive: true, verbatimSymlinks: true, preserveTimestamps: true,
    filter: (source) => source !== templateStore && !source.startsWith(`${templateStore}${sep}`),
  });
  return clonedFixture({ root, template, options });
}

export const namedRow = (patch) => injectPatchConfig(patch, 'heluo-iam', { configFrom: 'unified-file' });

/** The paths a probe asks the Host about, and what each answered. */
export const PROBE_PATHS = [fileIam.redirectPath, '/iam/callback', '/enterprise/callback', '/own/callback', '/probe-not-a-route'];
export const control = '/probe-not-a-route';
export function observe(fx, ...extra) {
  const { before, routes } = fx.boot({ probePaths: PROBE_PATHS }, ...extra);
  const status = Object.fromEntries(routes.map(({ path, status }) => [path, status]));
  // IAM's callback route answers a GET that carries no code with 400; a path nobody registered
  // gets the Host's own answer for it.
  const registered = (path) => status[path] === 400;
  assert.notEqual(status[control], 400, `the control path is not an IAM route (status ${status[control]})`);
  return { ...before, status, registered };
}
export const identityKeys = ['contractVersion', 'deps', 'network', 'packageName', 'profile', 'version'];

/** The `xiaoyuan` namespace of a unified file, as the employee build writes it from the nine keys. */
export const fileXiaoyuan = Object.freeze({
  dev: { apiBaseUrl: 'https://bind-dev.corp.example', brokerUrl: 'pulsar://broker-dev.corp.example:6650', pulsarNamespace: 'aim/dev-ns' },
  office: { apiBaseUrl: 'https://bind-oa.corp.example', brokerUrl: 'pulsar+ssl://broker-oa.corp.example:6651', pulsarNamespace: 'aim/oa-ns' },
  botName: 'corp-helper',
});
export const xiaoyuanApi = '/api/forge-xiaoyuan';
