/**
 * Asset package tests (issue #222 items ③④⑤⑥).
 *
 * The delivery builder is the step of the unified employee build that turns
 * the verified public artifact plus the enterprise configuration into the
 * package the desktop installers are built from. These tests pin the package
 * shape and the fail-closed behaviour that keeps a half-built package from
 * being mistaken for one.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { APP_IDENTITY, buildDelivery, writeBrandingAssets } from '../scripts/release-delivery.mjs';
import { readBundleEntries } from '../scripts/lib/bundle-archive.mjs';
import { writeBundleTarball } from '../scripts/lib/bundle-write.mjs';
import { buildConfig, GITEE_VALIDATOR_MODULES, parseEnvConfig, PrivateBundleError } from '../scripts/lib/private-bundle.mjs';
import { zipDirectory } from '../scripts/lib/release-support.mjs';
import { readEmbeddedClientSecret } from '../scripts/init-enterprise-plugin.mjs';
import { readZipEntries } from '../scripts/lib/zip-archive.mjs';

const TOOL_ROOT = fileURLToPath(new URL('..', import.meta.url));

function temp(t, prefix = 'forge-delivery-test-') {
  const root = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => {
    assert.ok(root.startsWith(join(tmpdir(), prefix)));
    rmSync(root, { recursive: true, force: true });
  });
  return root;
}

function neutralPatch({ managedActivation = false } = {}) {
  return [
    '# fixture composition',
    '- insert:',
    ...(managedActivation ? ['    - id: heluo-enterprise-base', "      name: '@heluo/forge-enterprise-bundle'"] : []),
    '    - id: heluo-iam',
    "      name: '@heluo/forge-core-iam'",
    '    - id: heluo-gitee',
    "      name: '@heluo/forge-plugin-gitee'",
    '      config: {}',
    '    - id: heluo-skills-manager',
    "      name: '@heluo/forge-plugin-skills-manager'",
    '      config: {}',
    '    - id: forge-devops',
    "      name: '@heluo/forge-plugin-devops'",
    '      config: {}',
    '',
  ].join('\n');
}

function publicTarball({ managedActivation = false } = {}) {
  return writeBundleTarball([
    {
      path: 'package.json',
      body: `${JSON.stringify({ name: '@heluo/forge-enterprise-bundle', version: '0.1.0', license: 'Apache-2.0', dsh: { bundle: { patch: './cordis.patch.yml' } } }, null, 2)}\n`,
    },
    { path: 'cordis.patch.yml', body: neutralPatch({ managedActivation }) },
    { path: 'README.md', body: '# fixture\n' },
    ...(managedActivation ? [{ path: 'src/managed-activation.mjs', body: 'export function runManagedActivation() {}\n' }] : []),
    { path: 'node_modules/@heluo/forge-plugin-skills-manager/lib/nacos.js',
      body: readFileSync(new URL('../packages/forge-plugin-skills-manager/lib/nacos.js', import.meta.url)) },
    ...['config.mjs', 'model-options.mjs', 'http-url.mjs', 'errors.mjs', 'header-contract.mjs'].map((name) => ({
      path: `node_modules/@heluo/forge-core-iam/src/${name}`,
      body: readFileSync(new URL(`../packages/forge-core-iam/src/${name}`, import.meta.url)),
    })),
    ...GITEE_VALIDATOR_MODULES.map((name) => ({
      path: `node_modules/@heluo/forge-plugin-gitee/src/${name}`,
      body: readFileSync(new URL(`../packages/forge-plugin-gitee/src/${name}`, import.meta.url)),
    })),
  ]);
}

function fixture(t, options) {
  const root = temp(t);
  const publicPath = join(root, 'public.tgz');
  const bytes = publicTarball(options);
  writeFileSync(publicPath, bytes);
  const configPath = join(root, 'enterprise.env');
  writeFileSync(
    configPath,
    [
      'plugin.iam.authMode=public',
      'plugin.iam.discoveryUrl=https://iam.corp.example/.well-known/openid-configuration',
      'plugin.iam.clientId=test-client',
      'plugin.iam.scopes=openid profile',
      'plugin.iam.callbackPort=17321',
      'plugin.iam.managedModels.baseURL=https://gateway.corp.example/v1',
      'plugin.iam.defaultProvider=route-1',
      '',
    ].join('\n'),
  );
  chmodSync(configPath, 0o600);
  return { root, publicPath, configPath, sha256: sha256Of(bytes) };
}

function sha256Of(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function expectCode(fn, code) {
  assert.throws(fn, (error) => {
    assert.equal(error instanceof PrivateBundleError, true, `expected PrivateBundleError, got ${error?.message}`);
    assert.equal(error.code, code, `expected ${code}, got ${error.code}: ${error.message}`);
    return true;
  });
}

test('delivery plan distinguishes Nacos password from an explicitly embedded IAM client secret', t => {
  const { root, publicPath, configPath, sha256 } = fixture(t);
  const baseEnv = readFileSync(configPath, 'utf8').split('\n').filter(line => !line.startsWith('plugin.iam.authMode='));
  for (const withClientSecret of [false, true]) {
    const config = buildConfig(parseEnvConfig([
      ...baseEnv,
      `plugin.iam.authMode=${withClientSecret ? 'confidential' : 'public'}`,
      ...(withClientSecret ? [
        'plugin.iam.clientAuthMethod=client_secret_post',
        'plugin.iam.clientSecretRef=enterprise-oidc',
        'plugin.iam.secrets.clientSecret=synthetic-client-secret',
      ] : []),
    ].join('\n'), { allowSecret: true }));
    const result = buildDelivery({ publicPath, publicSha256: sha256, config,
      embedClientSecret: withClientSecret, version: '0.1.0-corp.1',
      output: join(root, 'delivery'), toolRoot: TOOL_ROOT, dryRun: true });
    assert.equal(result.plan.clientSecretEmbedded, withClientSecret);
    assert.deepEqual(result.plan.embeddedSecrets, []);
    assert.doesNotMatch(JSON.stringify(result.plan), /synthetic-client-secret|synthetic-password/);
  }
});

test('Coremail confirmation binds the approved inputs recorded in the written private artifact', (t) => {
  const { root, publicPath, configPath, sha256 } = fixture(t, { managedActivation: true });
  const output = join(root, 'delivery');
  const coremail = {
    releaseLockSha256: 'a'.repeat(64),
    target: 'macos-arm64',
    closureSha256: 'e'.repeat(64),
    enterpriseProfileSha256: 'b'.repeat(64),
    enterpriseProfileContentSha256: 'f'.repeat(64),
    recipientPolicySha256: 'c'.repeat(64),
  };
  const input = { publicPath, publicSha256: sha256, configPath, version: '0.1.0-corp.1', output, toolRoot: TOOL_ROOT, coremail };
  expectCode(() => buildDelivery({ ...input, coremail: { ...coremail, closureSha256: undefined }, dryRun: true }),
    'COREMAIL_BUILD_INVALID');
  const preview = buildDelivery({ ...input, dryRun: true });
  for (const field of Object.keys(coremail)) {
    const changed = { ...coremail, [field]: field === 'target' ? 'windows-x64' : 'd'.repeat(64) };
    assert.notEqual(buildDelivery({ ...input, coremail: changed, dryRun: true }).digest, preview.digest, field);
    expectCode(() => buildDelivery({ ...input, coremail: changed, confirm: preview.digest }), 'CONFIRM_MISMATCH');
    assert.equal(existsSync(output), false);
    assert.equal(existsSync(`${output}.zip`), false);
  }
  const delivered = buildDelivery({ ...input, confirm: preview.digest });
  const entries = readBundleEntries(readFileSync(delivered.privateTarball), { withContent: true });
  assert.deepEqual(preview.plan.coremail, coremail);
  const { name, exports, dsh } = JSON.parse(entries.find(({ path }) => path === 'package.json').content);
  const patch = entries.find(({ path }) => path === 'cordis.patch.yml').content.toString('utf8');
  assert.match(patch, new RegExp(`- id: heluo-enterprise-base\\n +name: '${name}'\\n`, 'u'));
  assert.equal([...patch.matchAll(new RegExp(`^ +name: '${name}'$`, 'gmu'))].length, 1);
  assert.equal(dsh.client.platform, 'web');
  const entry = entries.find(({ path }) => path === exports['.'].slice(2));
  assert.match(entry.content.toString('utf8'), /mountEnterpriseBase\(ctx\);\s*ctx\.plugin\(\{ \.\.\.coremail, inject: \['forgeEnterpriseBase', \.\.\.coremail\.inject\] \}\);/u);
  const host = entries.find(({ path }) => path === exports['./coremail'].slice(2));
  assert.match(host.content.toString('utf8'), /from '\.\.\/heluo-private-release\.json' with \{ type: 'json' \}/u);
  assert.deepEqual(JSON.parse(entries.find(({ path }) => path === 'heluo-private-release.json').content).coremail, coremail);
  assert.deepEqual(JSON.parse(readFileSync(join(dirname(delivered.privateTarball), 'private-release.json'))).coremail, coremail);

  for (const name of ['install-macos.command', 'install-linux.sh', 'install-windows.cmd']) {
    assert.equal(existsSync(join(output, 'installer', name)), false, `${name} should be retired`);
  }
  const guide = readFileSync(join(output, 'INSTALL.md'), 'utf8');
  assert.match(guide, /## Coremail 目标说明[\s\S]*本包的 Coremail 目标为 `macos-arm64`/u);
});

test('dry-run prints the redacted plan and writes nothing', (t) => {
  const { root, publicPath, configPath, sha256 } = fixture(t);
  const output = join(root, 'delivery');
  const result = buildDelivery({
    publicPath,
    publicSha256: sha256,
    configPath,
    version: '0.1.0-corp.1',
    output,
    toolRoot: TOOL_ROOT,
    dryRun: true,
  });
  assert.equal(result.written, false);
  assert.equal(result.plan.configValues, 'redacted');
  assert.equal(result.plan.configKeys.includes('iam.discoveryUrl'), true);
  assert.equal(result.plan.configKeys.includes('iam.issuer'), false);
  assert.equal(result.plan.loginReady, true);
  assert.deepEqual(result.plan.embeddedSecrets, []);
  assert.equal(result.plan.gatewayConfigured, true);
  assert.equal(result.plan.revocationConfigured, false);
  assert.equal(JSON.stringify(result.plan).includes('iam.corp.example'), false);
  assert.doesNotMatch(JSON.stringify(result.plan), /svc-ci|synthetic-password|nacos\.corp\.example/);
  assert.equal(existsSync(output), false);
  assert.equal(existsSync(`${output}.zip`), false);
  assert.match(result.digest, /^[0-9a-f]{64}$/u);
});

test('delivery rejects unvalidated snapshots and preserves the preview digest for validated input', (t) => {
  const { root, publicPath, configPath, sha256 } = fixture(t);
  const output = join(root, 'delivery');
  const input = { publicPath, publicSha256: sha256, configPath, version: '0.1.0-corp.1', output, dryRun: true };
  const config = buildConfig(parseEnvConfig(readFileSync(configPath, 'utf8')));
  expectCode(() => buildDelivery({ ...input, config: structuredClone(config) }), 'CONFIG_INVALID');
  assert.equal(buildDelivery({ ...input, configPath: undefined, config }).digest, buildDelivery(input).digest);
  assert.equal(existsSync(output), false);
});

test('a login-only plan reports that gateway and revocation are not configured', (t) => {
  const { root, publicPath, configPath, sha256 } = fixture(t);
  const config = readFileSync(configPath, 'utf8').split('\n')
    .filter((line) => !line.startsWith('plugin.iam.managedModels.baseURL=') && !line.startsWith('plugin.iam.defaultProvider='));
  writeFileSync(configPath, config.join('\n'));
  const result = buildDelivery({ publicPath, publicSha256: sha256, configPath, version: '0.1.0-corp.1', output: join(root, 'delivery'), toolRoot: TOOL_ROOT, dryRun: true });
  assert.equal(result.plan.loginReady, true);
  assert.equal(result.plan.gatewayConfigured, false);
  assert.equal(result.plan.revocationConfigured, false);
});

// --- properties first pinned through the retired maker CLIs, now at the builder entry ---

test('a git-ignored configuration inside a checkout is accepted and never packed; the checkout stays a forbidden output', (t) => {
  const { root, publicPath, sha256 } = fixture(t);
  const outside = temp(t);
  const ignoredConfig = join(root, '.env');
  writeFileSync(ignoredConfig, readFileSync(join(root, 'enterprise.env')), { mode: 0o600 });
  writeFileSync(join(root, '.gitignore'), readFileSync(join(TOOL_ROOT, '.gitignore')));
  execFileSync('git', ['init', '-q', root]);
  execFileSync('git', ['check-ignore', '-q', '--', '.env'], { cwd: root });
  mkdirSync(join(root, 'scripts', 'lib'), { recursive: true });
  for (const file of ['init-enterprise-plugin.mjs', 'lib/cli-registration.mjs']) {
    writeFileSync(join(root, 'scripts', file), readFileSync(join(TOOL_ROOT, 'scripts', file)));
  }

  const input = { publicPath, publicSha256: sha256, configPath: ignoredConfig, version: '0.1.0-corp.1', toolRoot: root };
  const output = join(outside, 'delivery');
  const plan = buildDelivery({ ...input, output, dryRun: true });
  const result = buildDelivery({ ...input, output, confirm: plan.digest.slice(0, 16) });
  assert.equal(result.written, true);
  const files = readBundleEntries(readFileSync(result.privateTarball), { withContent: true });
  assert.equal(files.some((file) => file.path.split('/').includes('.env')), false);

  const forbiddenOutput = join(root, 'forbidden-output');
  expectCode(() => buildDelivery({ ...input, output: forbiddenOutput, dryRun: true }), 'OUTPUT_INSIDE_REPO');
  assert.equal(existsSync(forbiddenOutput), false);
});

test('a configuration changed between preview and confirmation is refused', (t) => {
  // The plan digest binds the configuration: what was previewed is the only thing a confirmation can build.
  const { root, publicPath, configPath, sha256 } = fixture(t);
  const output = join(root, 'delivery');
  const input = { publicPath, publicSha256: sha256, configPath, version: '0.1.0-corp.1', output, toolRoot: TOOL_ROOT };
  const { digest } = buildDelivery({ ...input, dryRun: true });
  writeFileSync(configPath, readFileSync(configPath, 'utf8').replace('plugin.iam.clientId=test-client', 'plugin.iam.clientId=other-client'));
  expectCode(() => buildDelivery({ ...input, confirm: digest.slice(0, 16) }), 'CONFIRM_MISMATCH');
  assert.equal(existsSync(output), false);
  assert.equal(existsSync(`${output}.zip`), false);
});

test('a missing configuration file is refused without its path in the error', (t) => {
  const { root, publicPath, sha256 } = fixture(t);
  const marker = 'sensitive-config-path-marker';
  assert.throws(
    () => buildDelivery({ publicPath, publicSha256: sha256, configPath: join(root, marker), version: '0.1.0-corp.1',
      output: join(root, 'delivery'), toolRoot: TOOL_ROOT, dryRun: true }),
    (error) => error.code === 'CONFIG_UNREADABLE' && error.message.includes(marker) === false,
  );
});

test('a package without complete IAM login config is refused before writing', (t) => {
  const { root, publicPath, sha256 } = fixture(t);
  const configPath = join(root, 'incomplete.env');
  writeFileSync(
    configPath,
    [
      'plugin.iam.authMode=public',
      'plugin.iam.issuer=https://iam.corp.example',
      'plugin.iam.clientId=test-client',
      '',
    ].join('\n'),
  );
  chmodSync(configPath, 0o600);
  const output = join(root, 'delivery');
  expectCode(
    () => buildDelivery({
      publicPath,
      publicSha256: sha256,
      configPath,
      version: '0.1.0-corp.1',
      output,
      toolRoot: TOOL_ROOT,
      dryRun: true,
    }),
    'CONFIG_INVALID',
  );
  assert.equal(existsSync(output), false);
});

test('builder writes the asset package and a zip, with no employee launcher', (t) => {
  const { root, publicPath, configPath, sha256 } = fixture(t);
  const output = join(root, 'delivery');
  const plan = buildDelivery({
    publicPath,
    publicSha256: sha256,
    configPath,
    version: '0.1.0-corp.1',
    output,
    toolRoot: TOOL_ROOT,
    dryRun: true,
  });
  const result = buildDelivery({
    publicPath,
    publicSha256: sha256,
    configPath,
    version: '0.1.0-corp.1',
    output,
    toolRoot: TOOL_ROOT,
    confirm: plan.digest.slice(0, 16),
  });
  assert.equal(result.written, true);
  assert.match(result.archiveSha256, /^[0-9a-f]{64}$/u);
  for (const path of [
    'enterprise-plugin/heluo-forge-enterprise-bundle-0.1.0-corp.1.tgz',
    'enterprise-plugin/private-release.json',
    'enterprise-plugin/bundle-manifest.json',
    'installer/init-enterprise-plugin.mjs',
    'installer/cli-registration.mjs',
    'branding/app-icon.ico',
    'branding/app-icon.icns',
    ...[16, 32, 48, 64, 128, 256, 512, 1024].map((size) => `branding/app-icon-${size}.png`),
    'branding/wordmark-color.svg',
    'branding/wordmark-light.svg',
    'branding/wordmark-dark.svg',
    'branding/lockup-horizontal.svg',
    'branding/lockup-horizontal-light.svg',
    'branding/lockup-horizontal-dark.svg',
    'branding/app-identity.json',
    'INSTALL.md',
    'SHA256SUMS',
  ]) {
    assert.equal(existsSync(join(output, path)), true, `${path} is missing`);
  }
  assert.equal(existsSync(`${output}.zip`), true);
  // The note is for administrators: employees install the desktop app and run nothing from this package.
  const note = readFileSync(join(output, 'INSTALL.md'), 'utf8');
  assert.match(note, /^# 小原 Work 企业资产包说明$/mu);
  assert.match(note, /桌面安装包（Windows 安装包与解压即用包、macOS 安装包、银河麒麟 deb）的构建来源/u);
  assert.match(note, /应用首次启动时自行完成企业插件安装/u);
  assert.match(note, /--unregister-cli --profile heluo-desktop --json/u, '管理员撤销命令行登记的命令');
  assert.match(note, /--prepare-desktop-rollback --profile heluo-desktop --maintenance --json/u, '替换应用前保留旧插件归档的命令');
  assert.doesNotMatch(note, /dsh web|HELUO_PROFILE|install-[a-z]+\.(?:command|sh|cmd)/u, '资产包说明不再指导员工运行启动器或 Web 版');
  assert.doesNotMatch(note, /内嵌的 IAM 客户端密钥/u, '未内嵌密钥的包不含密钥章节');
  assert.match(note, /凭据存储不可用/u);
  assert.match(note, /XDG_DATA_HOME[^\n]+\.local\/share\/HeluoForge/u);
  assert.match(note, /\.keys\S*keyring\.json/u);
  assert.match(note, /HTTP[^\n]+明文[^\n]+客户端密钥/u);
  const sums = readFileSync(join(output, 'SHA256SUMS'), 'utf8');
  assert.match(sums, /enterprise-plugin\/heluo-forge-enterprise-bundle-0\.1\.0-corp\.1\.tgz/u);
  const helper = 'installer/cli-registration.mjs';
  const entries = new Map(readZipEntries(result.archive, { withContent: true }).map((entry) => [entry.path, entry.content]));
  const helperBytes = entries.get(`${basename(output)}/${helper}`);
  assert.deepEqual(helperBytes, readFileSync(join(TOOL_ROOT, 'scripts', 'lib', 'cli-registration.mjs')));
  const installerMembers = [...entries.keys()].filter((path) => path.startsWith(`${basename(output)}/installer/`)
    && !path.endsWith('/')).map((path) => path.slice(basename(output).length + 1)).sort();
  // Only what the desktop shell calls: the retired route B shipped three employee launchers beside these.
  assert.deepEqual(installerMembers, [helper, 'installer/init-enterprise-plugin.mjs']);
  assert.equal(entries.has(`${basename(output)}/employee-manifest.json`), false, 'the employee manifest is added by the unified build');
  assert.deepEqual(entries.get(`${basename(output)}/SHA256SUMS`), Buffer.from(sums));
  assert.ok(sums.split('\n').includes(`${sha256Of(helperBytes)}  ${helper}`));
  assert.equal(sums.includes('config.example'), false);
  assert.equal(JSON.stringify(result).includes('iam.corp.example'), false);
});

test('a wrong confirmation writes nothing', (t) => {
  const { root, publicPath, configPath, sha256 } = fixture(t);
  const output = join(root, 'delivery');
  expectCode(
    () => buildDelivery({
      publicPath,
      publicSha256: sha256,
      configPath,
      version: '0.1.0-corp.1',
      output,
      toolRoot: TOOL_ROOT,
      confirm: 'deadbeefdeadbeef',
    }),
    'CONFIRM_MISMATCH',
  );
  assert.equal(existsSync(output), false);
  assert.equal(existsSync(`${output}.zip`), false);
});

test('a world-readable configuration is refused before any write', (t) => {
  const { root, publicPath, configPath, sha256 } = fixture(t);
  chmodSync(configPath, 0o644);
  const output = join(root, 'delivery');
  expectCode(
    () => buildDelivery({
      publicPath,
      publicSha256: sha256,
      configPath,
      version: '0.1.0-corp.1',
      output,
      toolRoot: TOOL_ROOT,
      confirm: 'aaaaaaaaaaaa',
    }),
    'CONFIG_PERMISSIONS',
  );
  assert.equal(existsSync(output), false);
});

test('a secret in the configuration cannot become part of the delivery', (t) => {
  const { root, publicPath, configPath, sha256 } = fixture(t);
  writeFileSync(configPath, 'plugin.iam.secrets.clientSecret=leaked-value\n');
  chmodSync(configPath, 0o600);
  expectCode(
    () => buildDelivery({
      publicPath,
      publicSha256: sha256,
      configPath,
      version: '0.1.0-corp.1',
      output: join(root, 'delivery'),
      toolRoot: TOOL_ROOT,
      confirm: 'aaaaaaaaaaaa',
    }),
    'BUNDLE_SECRET_EMBED_UNSUPPORTED',
  );
});

test('a mismatched public digest is refused', (t) => {
  const { root, publicPath, configPath } = fixture(t);
  expectCode(
    () => buildDelivery({
      publicPath,
      publicSha256: '0'.repeat(64),
      configPath,
      version: '0.1.0-corp.1',
      output: join(root, 'delivery'),
      toolRoot: TOOL_ROOT,
      confirm: 'aaaaaaaaaaaa',
    }),
    'PUBLIC_DIGEST_MISMATCH',
  );
});

test('output inside the source checkout is refused', (t) => {
  const { publicPath, configPath, sha256 } = fixture(t);
  expectCode(
    () => buildDelivery({
      publicPath,
      publicSha256: sha256,
      configPath,
      version: '0.1.0-corp.1',
      output: join(TOOL_ROOT, 'dist', 'delivery'),
      toolRoot: TOOL_ROOT,
      confirm: 'aaaaaaaaaaaa',
    }),
    'OUTPUT_INSIDE_REPO',
  );
});

test('an out-of-checkout symlink that points back in is refused', (t) => {
  const { root, publicPath, configPath, sha256 } = fixture(t);
  const link = join(root, 'into-checkout');
  symlinkSync(TOOL_ROOT, link, 'dir');
  expectCode(
    () => buildDelivery({
      publicPath,
      publicSha256: sha256,
      configPath,
      version: '0.1.0-corp.1',
      output: join(link, 'delivery'),
      toolRoot: TOOL_ROOT,
      confirm: 'aaaaaaaaaaaa',
    }),
    'OUTPUT_INSIDE_REPO',
  );
});

test('a sibling directory named like a parent reference is not mistaken for the checkout', (t) => {
  const { root, publicPath, configPath, sha256 } = fixture(t);
  const output = join(root, '..delivery');
  const plan = buildDelivery({
    publicPath,
    publicSha256: sha256,
    configPath,
    version: '0.1.0-corp.1',
    output,
    toolRoot: TOOL_ROOT,
    dryRun: true,
  });
  assert.ok(plan);
});

test('a non-empty output directory is refused', (t) => {
  const { root, publicPath, configPath, sha256 } = fixture(t);
  const output = join(root, 'delivery');
  mkdirSync(output);
  writeFileSync(join(output, 'keep.txt'), 'keep');
  const plan = buildDelivery({
    publicPath,
    publicSha256: sha256,
    configPath,
    version: '0.1.0-corp.1',
    output,
    toolRoot: TOOL_ROOT,
    dryRun: true,
  });
  expectCode(
    () => buildDelivery({
      publicPath,
      publicSha256: sha256,
      configPath,
      version: '0.1.0-corp.1',
      output,
      toolRoot: TOOL_ROOT,
      confirm: plan.digest.slice(0, 16),
    }),
    'OUTPUT_EXISTS',
  );
  assert.equal(readFileSync(join(output, 'keep.txt'), 'utf8'), 'keep');
});

/** 先演练拿确认码，再真正打包；extra 用来注入测试用参数（如 zipCommand）。 */
function packageDelivery({ publicPath, configPath, sha256 }, output, extra = {}) {
  const base = {
    publicPath,
    publicSha256: sha256,
    configPath,
    version: '0.1.0-corp.1',
    output,
    toolRoot: TOOL_ROOT,
  };
  // 预览与正式执行必须用同一组开关，否则带密钥/绑定历史时预览会先被拒。
  const plan = buildDelivery({ ...base, dryRun: true, ...extra });
  return buildDelivery({ ...base, confirm: plan.digest.slice(0, 16), ...extra });
}


test('zip failure publishes nothing, so a retry is not blocked by OUTPUT_EXISTS', (t) => {
  const { root, publicPath, configPath, sha256 } = fixture(t);
  const output = join(root, 'delivery');
  const input = { publicPath, configPath, sha256 };
  expectCode(
    () => packageDelivery(input, output, { zipCommand: join(root, 'missing', 'zip-not-here') }),
    'ARCHIVE_FAILED',
  );
  assert.equal(existsSync(output), false, '打包失败不能留下半成品输出目录');
  assert.equal(existsSync(`${output}.zip`), false, '打包失败不能留下 zip');

  const retried = packageDelivery(input, output);
  assert.equal(retried.written, true, '重跑不应被 OUTPUT_EXISTS 挡住');
  assert.equal(existsSync(`${output}.zip`), true);
  assert.equal(existsSync(join(output, 'INSTALL.md')), true);
});

test('zip failure keeps a pre-existing empty output directory and never deletes user files', (t) => {
  const { root, publicPath, configPath, sha256 } = fixture(t);
  const output = join(root, 'delivery');
  mkdirSync(output);
  expectCode(
    () => packageDelivery({ publicPath, configPath, sha256 }, output, { zipCommand: join(root, 'missing', 'zip') }),
    'ARCHIVE_FAILED',
  );
  assert.equal(existsSync(output), true, '用户原有的空目录必须原样保留');
  assert.deepEqual(readdirSync(output), [], '失败时不能往里写任何东西');
  assert.equal(existsSync(`${output}.zip`), false);
});

/** 假的 zip：把本次运行预留的占位文件换成「别人」的 zip，然后失败（PR #256 R4）。 */
function zipReplacedByAnotherProcess(root, archive) {
  const path = join(root, 'zip-replaced.sh');
  writeFileSync(path, `#!/bin/sh\nrm -f '${archive}'\nprintf 'external-zip' > '${archive}'\nexit 1\n`);
  chmodSync(path, 0o755);
  return path;
}

/** 假的 zip：模拟并发进程在打包期间发布了最终目录，然后照常写出 zip（PR #256 R4）。 */
function zipWhileAnotherProcessPublishes(root, output, partialArchiveIndex = 3) {
  const path = join(root, 'zip-concurrent.sh');
  writeFileSync(
    path,
    [
      '#!/bin/sh',
      `mkdir -p '${output}'`,
      `printf 'published by A\\n' > '${output}/INSTALL.md'`,
      `: > "$${partialArchiveIndex}"`,
      'exit 0',
      '',
    ].join('\n'),
  );
  chmodSync(path, 0o755);
  return path;
}

/** 假的 zip：只写出 zip 再失败，模拟本次运行自己的产物（PR #256 R4）。 */
function zipFailingAfterWrite(root) {
  const path = join(root, 'zip-failing.sh');
  writeFileSync(path, '#!/bin/sh\n: > "$3"\nexit 1\n');
  chmodSync(path, 0o755);
  return path;
}

/** 暂存目录是发布前的唯一中间产物，失败后必须清理干净。 */
function stagingLeftovers(root) {
  return readdirSync(root).filter((name) => name.startsWith('.release-delivery-'));
}

test(
  'an archive created by another process during the build is never deleted (PR #256 R4)',
  { skip: process.platform === 'win32' ? 'needs a POSIX shell to fake the zip step' : false },
  (t) => {
    const { root, publicPath, configPath, sha256 } = fixture(t);
    const output = join(root, 'delivery');
    const archive = `${output}.zip`;
    const warnings = [];
    expectCode(
      () => packageDelivery({ publicPath, configPath, sha256 }, output, {
        zipCommand: zipReplacedByAnotherProcess(root, archive),
        warn: (message) => warnings.push(message),
      }),
      'ARCHIVE_FAILED',
    );
    assert.equal(existsSync(archive), true, '别的进程写出的 zip 不能被本次运行的失败清理删掉');
    assert.equal(readFileSync(archive, 'utf8'), 'external-zip');
    assert.equal(warnings.length, 1, '跳过清理必须告警，不能静默');
    assert.match(warnings[0], /left .*delivery\.zip in place: it was replaced by another process/u);
    assert.equal(existsSync(output), false);
    assert.deepEqual(stagingLeftovers(root), []);
  },
);

test(
  'a delivery directory published by a concurrent run survives this run failing (PR #256 R4)',
  { skip: process.platform === 'win32' ? 'needs a POSIX shell to fake the zip step' : false },
  (t) => {
    const { root, publicPath, configPath, sha256 } = fixture(t);
    const output = join(root, 'delivery');
    const warnings = [];
    expectCode(
      () => packageDelivery({ publicPath, configPath, sha256 }, output, {
        zipCommand: zipWhileAnotherProcessPublishes(root, output),
        warn: (message) => warnings.push(message),
      }),
      'OUTPUT_EXISTS',
    );
    assert.deepEqual(readdirSync(output), ['INSTALL.md'], '先到者的产物必须原样保留');
    assert.equal(readFileSync(join(output, 'INSTALL.md'), 'utf8'), 'published by A\n');
    assert.equal(existsSync(`${output}.zip`), false, '失败时本次运行的 zip 不能留在发布位上');
    assert.deepEqual(warnings, [], '没有替换发生时不该告警');
    assert.deepEqual(stagingLeftovers(root), []);
  },
);

test(
  'a failure still removes the artifacts this run created (PR #256 R4)',
  { skip: process.platform === 'win32' ? 'needs a POSIX shell to fake the zip step' : false },
  (t) => {
    const { root, publicPath, configPath, sha256 } = fixture(t);
    const output = join(root, 'delivery');
    const archive = `${output}.zip`;
    const warnings = [];
    expectCode(
      () => packageDelivery({ publicPath, configPath, sha256 }, output, {
        zipCommand: zipFailingAfterWrite(root),
        warn: (message) => warnings.push(message),
      }),
      'ARCHIVE_FAILED',
    );
    assert.equal(existsSync(archive), false, '本次运行预留的 zip 占位必须清掉');
    assert.equal(existsSync(output), false);
    assert.deepEqual(warnings, [], '自己的产物不需要告警');
    assert.deepEqual(stagingLeftovers(root), []);
  },
);

/** 假的归档器：只记录工作目录与参数，用来断言各平台归档器的调用契约。 */
function recordingArchiver(root, record) {
  const path = join(root, 'archiver-recorder.sh');
  writeFileSync(path, `#!/bin/sh\nprintf '%s\\n' "$PWD" "$@" > '${record}'\nexit 0\n`);
  chmodSync(path, 0o755);
  return path;
}

const ZIP_MAGIC = 'PK\u0003\u0004';

test(
  'each platform hands its archiver the same job: one directory, zipped from the staging tree',
  { skip: process.platform === 'win32' ? 'needs a POSIX shell to fake the archiver' : false },
  (t) => {
    const root = temp(t, 'forge-zip-contract-');
    const staging = join(root, 'staging');
    mkdirSync(join(staging, 'package'), { recursive: true });
    writeFileSync(join(staging, 'package', 'INSTALL.md'), '# guide\n');
    const archive = join(root, 'package.zip');

    // POSIX keeps Info-ZIP: the injected zipCommand still receives the exact
    // Info-ZIP invocation, so the failure and race cases above stay honest.
    // (The shell reports its physical working directory: /var is a symlink on macOS.)
    const invoked = (record) => {
      const [cwd, ...args] = readFileSync(record, 'utf8').trimEnd().split('\n');
      return { cwd, args };
    };
    const zipRecord = join(root, 'zip.args');
    zipDirectory({ staging, name: 'package', archive, zipCommand: recordingArchiver(root, zipRecord) });
    assert.deepEqual(invoked(zipRecord), { cwd: realpathSync(staging), args: ['-r', '-q', archive, 'package'] });

    // Windows ships no zip: System32's bsdtar picks the zip container from the
    // .zip suffix and must be addressed as the archiver of that platform.
    const tarRecord = join(root, 'tar.args');
    zipDirectory({ staging, name: 'package', archive, platform: 'win32', windowsTar: recordingArchiver(root, tarRecord) });
    assert.deepEqual(invoked(tarRecord), { cwd: realpathSync(staging), args: ['--auto-compress', '--create', '--file', archive, 'package'] });

    // An explicit zipCommand wins over the platform default.
    const explicit = join(root, 'explicit.args');
    zipDirectory({ staging, name: 'package', archive, platform: 'win32', zipCommand: recordingArchiver(root, explicit) });
    assert.deepEqual(invoked(explicit), { cwd: realpathSync(staging), args: ['-r', '-q', archive, 'package'] });
  },
);

test('the default archiver of this platform writes a real zip', (t) => {
  const root = temp(t, 'forge-zip-default-');
  const staging = join(root, 'staging');
  mkdirSync(join(staging, 'package', 'installer'), { recursive: true });
  writeFileSync(join(staging, 'package', 'INSTALL.md'), '# guide\n');
  writeFileSync(join(staging, 'package', 'installer', 'run.sh'), '#!/bin/sh\n');
  const archive = join(root, 'package.zip');
  zipDirectory({ staging, name: 'package', archive });
  assert.equal(readFileSync(archive).subarray(0, 4).toString('latin1'), ZIP_MAGIC);
});

const BSDTAR = process.platform === 'win32' ? '' : (spawnSync('/usr/bin/tar', ['--version'], { encoding: 'utf8' }).stdout ?? '');

test(
  'the Windows archiver syntax is one a real bsdtar accepts',
  { skip: /bsdtar/u.test(BSDTAR) ? false : 'needs a bsdtar (the libarchive tar Windows ships) to exercise the Windows syntax' },
  (t) => {
    const root = temp(t, 'forge-zip-bsdtar-');
    const staging = join(root, 'staging');
    mkdirSync(join(staging, 'package', 'installer'), { recursive: true });
    writeFileSync(join(staging, 'package', 'INSTALL.md'), '# guide\n');
    writeFileSync(join(staging, 'package', 'installer', 'run.sh'), '#!/bin/sh\n');
    const archive = join(root, 'package.zip');
    zipDirectory({ staging, name: 'package', archive, platform: 'win32', windowsTar: '/usr/bin/tar' });
    assert.equal(readFileSync(archive).subarray(0, 4).toString('latin1'), ZIP_MAGIC);
    const listing = execFileSync('/usr/bin/tar', ['-tf', archive], { encoding: 'utf8' });
    assert.match(listing, /package\/INSTALL\.md/u);
    assert.match(listing, /package\/installer\/run\.sh/u);
  },
);

test('内嵌客户端密钥：写进交付目录，但不进插件包、不进 plan、不落 zip 之外的明文清单', (t) => {
  const { root, publicPath, sha256 } = fixture(t);
  const secret = 'corp-secret-value-abcdef';
  const configPath = join(root, 'confidential.env');
  writeFileSync(configPath, [
    'plugin.iam.authMode=confidential',
    'plugin.iam.discoveryUrl=https://iam.corp.example/.well-known/openid-configuration',
    'plugin.iam.clientId=DSH',
    'plugin.iam.clientAuthMethod=client_secret_post',
    'plugin.iam.clientSecretRef=enterprise-oidc',
    'plugin.iam.scopes=openid profile offline_access',
    '',
  ].join('\n'));
  chmodSync(configPath, 0o600);
  const withSecret = `${configPath}.secret`;
  writeFileSync(withSecret, `${readFileSync(configPath, 'utf8')}plugin.iam.secrets.clientSecret=${secret}\n`);
  chmodSync(withSecret, 0o600);
  const output = join(root, 'delivery');
  const base = { publicPath, publicSha256: sha256, configPath: withSecret, version: '0.1.0-corp.1', output, toolRoot: TOOL_ROOT };

  // 默认仍然拒绝：内嵌密钥必须由构建显式选择。
  expectCode(() => buildDelivery({ ...base, dryRun: true }), 'BUNDLE_SECRET_EMBED_UNSUPPORTED');
  assert.equal(existsSync(output), false);

  const plan = buildDelivery({ ...base, embedClientSecret: true, dryRun: true });
  assert.equal(plan.plan.clientSecretEmbedded, true);
  assert.equal(JSON.stringify(plan.plan).includes(secret), false, 'plan 只报摘要口径，不能带密钥原文');

  const result = buildDelivery({ ...base, embedClientSecret: true, confirm: plan.digest.slice(0, 16) });
  assert.equal(result.written, true);

  const pluginDir = join(output, 'enterprise-plugin');
  const secretPath = join(pluginDir, 'iam-client-secret.txt');
  const rawSecretFile = readFileSync(secretPath);
  assert.equal(rawSecretFile.toString('utf8').includes(secret), false, '交付目录中密钥文件不得出现明文');
  assert.equal(statSync(secretPath).mode & 0o777, 0o600, '密钥文件必须 0600');

  const binding = JSON.parse(readFileSync(join(pluginDir, 'client-secret.json'), 'utf8'));
  assert.equal(binding.schema, 'heluo-client-secret/2');
  assert.equal(binding.cipher, 'aes-256-gcm');
  assert.equal(binding.file, 'iam-client-secret.txt');
  assert.equal(binding.sha256, sha256Of(rawSecretFile));
  assert.equal(readEmbeddedClientSecret(pluginDir).bytes.toString('utf8'), secret, '安装器可解密还原密钥');
  assert.equal(binding.clientId, 'DSH');
  assert.equal(binding.clientAuthMethod, 'client_secret_post');
  assert.equal(binding.clientSecretRef, 'enterprise-oidc');
  assert.equal(binding.discoveryUrl, 'https://iam.corp.example/.well-known/openid-configuration');

  const sums = readFileSync(join(output, 'SHA256SUMS'), 'utf8');
  assert.match(sums, /enterprise-plugin\/iam-client-secret\.txt/u);
  assert.match(sums, /enterprise-plugin\/client-secret\.json/u);

  // 插件包本身不含密钥：sidecar 只标记「随交付内嵌」，patch/配置里没有值。
  assert.equal(readFileSync(result.privateTarball).includes(Buffer.from(secret)), false, '插件 tgz 不能夹带密钥');
  const sidecarEntry = readBundleEntries(result.privateTarball, { withContent: true })
    .find((entry) => entry.path.endsWith('heluo-private-release.json'));
  const sidecar = JSON.parse(Buffer.from(sidecarEntry.content).toString('utf8'));
  assert.equal(sidecar.config.secretEmbedded, true);
  assert.equal(JSON.stringify(sidecar).includes(secret), false);

  const guide = readFileSync(join(output, 'INSTALL.md'), 'utf8');
  assert.match(guide, /关于本包内嵌的 IAM 客户端密钥/u, '包内说明必须讲清密钥随包下发与首启预置');
  assert.match(guide, /profiles\/heluo-desktop\//u, '手工预置命令指向桌面壳独占的 profile');
  assert.doesNotMatch(guide, /profiles\/web\//u);
  assert.equal(guide.includes(secret), false, '包内说明不能出现密钥原文');

  // 手工预置命令读的是标准输入里的密钥原文。包内的 iam-client-secret.txt 是加密封装，
  // 把它重定向给命令会写入封装文本：命令报告成功，登录却失败。
  const command = guide.match(/```sh\n([\s\S]*?)```/u)?.[1] ?? '';
  assert.match(command, /client-secret set/u, '说明里给出手工预置命令');
  assert.doesNotMatch(command, /iam-client-secret\.txt/u, '手工预置命令不得把包内封装文件重定向进标准输入');
  assert.match(command, /< "\$RAW_SECRET_FILE"/u, '密钥原文经标准输入提供');
  assert.match(guide, /加密封装/u);
  assert.match(guide, /应用首启页重试/u, '先引导桌面首启重试');
  assert.ok(guide.indexOf('应用首启页重试') < guide.indexOf('```sh'), '首启重试排在手工预置之前');
  assert.match(guide, /受管安装的 Linux DEB/u, '说明受管 DEB 的封装文件保留行为');
  assert.match(command, /--method client_secret_post/u, '手工预置命令使用本包登记的认证方法');

  // 认证方法按包写入，不写死。
  const basicConfig = `${configPath}.basic`;
  writeFileSync(basicConfig, readFileSync(withSecret, 'utf8')
    .replace('plugin.iam.clientAuthMethod=client_secret_post', 'plugin.iam.clientAuthMethod=client_secret_basic'));
  chmodSync(basicConfig, 0o600);
  const basicOutput = join(root, 'delivery-basic');
  const basicPlan = buildDelivery({ ...base, configPath: basicConfig, output: basicOutput, embedClientSecret: true, dryRun: true });
  buildDelivery({ ...base, configPath: basicConfig, output: basicOutput, embedClientSecret: true, confirm: basicPlan.digest.slice(0, 16) });
  const basicGuide = readFileSync(join(basicOutput, 'INSTALL.md'), 'utf8');
  assert.match(basicGuide, /--method client_secret_basic/u);
  assert.doesNotMatch(basicGuide, /--method client_secret_post/u);
});

test('历史 issuer 写进 client-secret.json，供安装器在换环境后更正绑定', (t) => {
  // 同一 ref 在旧交付里绑定过别的 issuer 时，目标机的 set 会被凭据库拒绝；构建方知道旧值，
  // 就以 --previous-issuer 传入，安装器据此逐个 replace。
  const { root, publicPath, sha256 } = fixture(t);
  const configPath = join(root, 'confidential.env');
  writeFileSync(configPath, [
    'plugin.iam.authMode=confidential',
    'plugin.iam.discoveryUrl=https://iam.corp.example/.well-known/openid-configuration',
    'plugin.iam.clientId=DSH',
    'plugin.iam.clientAuthMethod=client_secret_post',
    'plugin.iam.clientSecretRef=enterprise-oidc',
    'plugin.iam.scopes=openid profile offline_access',
    'plugin.iam.secrets.clientSecret=corp-secret-value-abcdef',
    '',
  ].join('\n'));
  chmodSync(configPath, 0o600);
  const output = join(root, 'delivery');
  const result = packageDelivery(
    { publicPath, configPath, sha256 },
    output,
    { embedClientSecret: true, previousIssuers: ['https://old.corp.example/oidc'] },
  );
  assert.equal(result.written, true);
  const binding = JSON.parse(readFileSync(join(output, 'enterprise-plugin', 'client-secret.json'), 'utf8'));
  assert.deepEqual(binding.previousIssuers, ['https://old.corp.example/oidc']);
  assert.equal(JSON.stringify(binding).includes('corp-secret-value-abcdef'), false, '绑定文件不含密钥原文');
});

// ---- outer brand materials -----------------------------------------------------

const BRAND_DIR = join('docs', 'assets', 'branding', 'cyber-long');
const BRAND_SOURCES = [
  ...[16, 32, 48, 64, 128, 256, 512, 1024].map((size) => `sizes/app-icon-${size}.png`),
  'primary/wordmark-color.svg',
  'primary/wordmark-light.svg',
  'primary/wordmark-dark.svg',
  'primary/lockup-horizontal.svg',
  'primary/lockup-horizontal-light.svg',
  'primary/lockup-horizontal-dark.svg',
];

function copyBrandingInputs(root) {
  const brandDir = join(root, BRAND_DIR);
  const sourceDir = join(TOOL_ROOT, BRAND_DIR);
  const manifest = JSON.parse(readFileSync(join(sourceDir, 'manifest.json'), 'utf8'));
  manifest.assets = manifest.assets.filter((asset) => BRAND_SOURCES.includes(asset.path));
  for (const dir of ['sizes', 'primary']) mkdirSync(join(brandDir, dir), { recursive: true });
  for (const asset of manifest.assets) {
    writeFileSync(join(brandDir, asset.path), readFileSync(join(sourceDir, asset.path)));
  }
  writeFileSync(join(brandDir, 'manifest.json'), `${JSON.stringify(manifest)}\n`);
  return brandDir;
}

test('外层品牌：从登记 PNG 生成系统图标，按既有顺序交付品牌材料和身份记录', (t) => {
  const root = temp(t, 'forge-brand-out-');
  const brandDir = copyBrandingInputs(root);
  const content = join(root, 'content');
  const branding = join(content, 'branding');
  const result = writeBrandingAssets(content, root, '0.1.0-corp.1');
  assert.deepEqual(result.files, [
    'branding/app-icon.ico',
    'branding/app-icon.icns',
    ...BRAND_SOURCES.map((source) => `branding/${basename(source)}`),
    'branding/app-identity.json',
  ]);
  for (const source of BRAND_SOURCES) {
    const name = basename(source);
    assert.equal(
      readFileSync(join(branding, name)).equals(readFileSync(join(brandDir, source))),
      true,
      `${name} 必须与品牌源逐字节一致`,
    );
  }

  const png = (size) => readFileSync(join(brandDir, 'sizes', `app-icon-${size}.png`));
  const ico = readFileSync(join(branding, 'app-icon.ico'));
  const icoSizes = [16, 32, 48, 64, 128, 256];
  assert.equal(ico.readUInt16LE(2), 1);
  assert.equal(ico.readUInt16LE(4), icoSizes.length);
  for (const [index, size] of icoSizes.entries()) {
    const entry = 6 + 16 * index;
    assert.equal(ico[entry] || 256, size);
    const length = ico.readUInt32LE(entry + 8);
    const offset = ico.readUInt32LE(entry + 12);
    assert.ok(ico.subarray(offset, offset + length).equals(png(size)), `ICO ${size}px 条目必须来自登记 PNG`);
  }

  const icns = readFileSync(join(branding, 'app-icon.icns'));
  assert.equal(icns.toString('ascii', 0, 4), 'icns');
  assert.equal(icns.readUInt32BE(4), icns.length);
  let offset = 8;
  for (const [type, size] of [['ic11', 32], ['ic12', 64], ['ic07', 128], ['ic08', 256], ['ic09', 512], ['ic10', 1024]]) {
    assert.equal(icns.toString('ascii', offset, offset + 4), type);
    const end = offset + icns.readUInt32BE(offset + 4);
    assert.ok(icns.subarray(offset + 8, end).equals(png(size)), `ICNS ${size}px 条目必须来自登记 PNG`);
    offset = end;
  }
  assert.equal(offset, icns.length);
  const identity = JSON.parse(readFileSync(join(content, 'branding', 'app-identity.json'), 'utf8'));
  assert.deepEqual(
    { ...identity, version: null, brandManifest: null },
    { schema: 'heluo-app-identity/1', ...APP_IDENTITY, version: null, brandManifest: null },
  );
  assert.equal(identity.version, '0.1.0-corp.1');
  assert.equal(typeof identity.brandManifest, 'string');
});

test('外层品牌降级：源码树缺品牌套件时返回 null 不建目录（不阻塞插件级品牌化）', (t) => {
  const root = temp(t, 'forge-brand-missing-');
  mkdirSync(join(root, 'scripts'), { recursive: true });
  writeFileSync(join(root, 'scripts', 'init-enterprise-plugin.mjs'), 'void 0;\n');
  const result = writeBrandingAssets(join(root, 'content'), root, '0.1.0-corp.1');
  assert.equal(result, null);
  assert.equal(existsSync(join(root, 'content', 'branding')), false);
});

test('外层品牌反向：登记 PNG 的内容被篡改时拒绝生成系统图标', (t) => {
  const root = temp(t, 'forge-brand-tamper-');
  const brandDir = copyBrandingInputs(root);
  const iconPath = join(brandDir, 'sizes', 'app-icon-32.png');
  const tampered = readFileSync(iconPath);
  tampered[tampered.length - 1] ^= 1;
  writeFileSync(iconPath, tampered);

  const content = join(root, 'content');
  assert.throws(
    () => writeBrandingAssets(content, root, '0.1.0-corp.1'),
    (error) => error.code === 'SOURCE_MISMATCH' && /app-icon-32\.png SHA-256/u.test(error.message),
  );
  assert.equal(existsSync(join(content, 'branding')), false);
});
