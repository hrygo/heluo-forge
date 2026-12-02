/**
 * Employee package builder tests (CORP-DSH-PLAN-026 §4.0).
 *
 * The builder is the only step that turns the enterprise configuration into
 * something employees receive. These tests pin three things: every mapped key
 * reaches its plugin field or is refused by name; the package is complete and
 * self-verifying; and a configuration value travels only where it belongs (the
 * patch layer for non-secret settings, 0600 files for the client secret).
 */
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  buildEmployeePackage,
  EMPLOYEE_MANIFEST_FILE,
  employeeVersionOf,
  parseArguments,
  releaseNotesOf,
  resolveEmployeeConfig,
} from '../scripts/build-employee-package.mjs';
import { readBundleEntries } from '../scripts/lib/bundle-archive.mjs';
import { buildConfig, buildPrivateTarball, IAM_ENV_MAP, parseEnvConfig, PrivateBundleError, SECRET_ENV_KEYS, verifyDiscovery } from '../scripts/lib/private-bundle.mjs';
import { configTextFromEnv, desktopUpdateConfigFromEnv, isReleaseSecret, RELEASE_CONFIG_KEYS } from '../scripts/lib/release-config.mjs';
import { NACOS_ENV_MAP } from '../scripts/lib/nacos-release.mjs';
import { readZipEntries } from '../scripts/lib/zip-archive.mjs';
import { buildDelivery } from '../scripts/release-delivery.mjs';
import { uploadDraftRelease } from '../scripts/upload-draft-release.mjs';
import { enterpriseSourceRepo, fakePublicBuilder, FREE_FORM, publicTarball, sha256Of, sourceRepo, temp, TOOL_ROOT, VALUES } from './support/employee-package-fixture.mjs';
import { readUpdateConfig } from '../services/forge-desktop/src/updater.mjs';

const TAG = 'v1.2.3';
const ENTRY = '@heluo/forge-enterprise';
const ENGINEERING = '@heluo/forge-engineering';
const BOOTSTRAP_FILE = 'node_modules/@heluo/forge-credentials-keychain/src/iam-client-bootstrap.json';
const DISCOVERY_ISSUER = 'https://idp-7f3a.corp.example/oidc';
const DISCOVERY_TOKEN = 'https://IDP-7F3A.corp.example:443/oidc/token';

function privateDiscoveryConfigText(env, { issuer = DISCOVERY_ISSUER, token = DISCOVERY_TOKEN } = {}) {
  return `${configTextFromEnv(env)}HELUO_IAM_BOOTSTRAP_ISSUER=${issuer}\nHELUO_IAM_BOOTSTRAP_TOKEN_ENDPOINT=${token}\n`;
}

function approvedDiscoveryConfig(approval) {
  return buildConfig(parseEnvConfig(privateDiscoveryConfigText(VALUES, approval), { allowSecret: true }));
}

function checkedDiscovery(config, { issuer = DISCOVERY_ISSUER, token = DISCOVERY_TOKEN } = {}) {
  return verifyDiscovery(config.iam, {
    fetchImpl: async () => Response.json({
      issuer,
      token_endpoint: token,
      authorization_endpoint: 'https://idp-7f3a.corp.example/oidc/authorize',
      jwks_uri: 'https://idp-7f3a.corp.example/oidc/jwks',
    }),
  });
}

function employeeZipFiles(result) {
  const prefix = `${basename(result.output)}/`;
  return new Map(readZipEntries(result.archive, { withContent: true }).map(entry => [entry.path.slice(prefix.length), entry.content]));
}

// Historical combined artifacts retain their own Nacos contract. They do not
// use the current employee build's environment allowlist.
function legacySkillsConfig(env = VALUES) {
  const text = Object.entries(env).filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}=${key === 'HELUO_NACOS_USERNAME' || key === 'HELUO_NACOS_PASSWORD' ? `"${value}"` : value}`).join('\n');
  return buildConfig(parseEnvConfig(text, { allowSecret: true }));
}

function expectCode(fn, code, pattern) {
  assert.throws(fn, (error) => {
    assert.equal(error instanceof PrivateBundleError || error?.name === 'EmployeePackageError', true, `expected a coded error, got ${error?.message}`);
    assert.equal(error.code, code, `expected ${code}, got ${error.code}: ${error.message}`);
    if (pattern !== undefined) assert.match(error.message, pattern);
    return true;
  });
}

/** Every file under `directory`, relative to it with forward slashes. */
function filesUnder(directory) {
  const files = [];
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) walk(path);
      else files.push(path.slice(directory.length + 1).split('\\').join('/'));
    }
  };
  walk(directory);
  return files.sort();
}

test('the tag names the package and gives the private plugin a version of its own', () => {
  assert.deepEqual(employeeVersionOf('v1.2.3'), { packageVersion: '1.2.3', pluginVersion: '1.2.3-corp.1' });
  assert.deepEqual(employeeVersionOf('v1.2.3-rc.1'), { packageVersion: '1.2.3-rc.1', pluginVersion: '1.2.3-rc.1-corp.1' });
  for (const tag of ['1.2.3', 'v1.2', 'v1.2.3+build', 'main', undefined]) {
    expectCode(() => employeeVersionOf(tag), 'TAG_INVALID');
  }
  // `-corp.N` belongs to the private build of a neutral version, never to a tag:
  // a tag carrying it would stamp the neutral artifact with the private name.
  for (const tag of ['v1.2.3-corp.1', 'v1.2.3-corp.2', 'v1.2.3-rc.1-corp.1']) {
    expectCode(() => employeeVersionOf(tag), 'TAG_INVALID', /private-build suffix/u);
  }
  assert.deepEqual(employeeVersionOf('v1.2.3-rc.1'), { packageVersion: '1.2.3-rc.1', pluginVersion: '1.2.3-rc.1-corp.1' });
  assert.deepEqual(employeeVersionOf('v1.2.3-corp', 1).packageVersion, '1.2.3-corp');
});

test('the corp build number is a parameter, so a rebuild never reuses a published version', () => {
  assert.deepEqual(employeeVersionOf('v1.2.3', 2), { packageVersion: '1.2.3', pluginVersion: '1.2.3-corp.2' });
  for (const corp of [0, -1, 1.5, '2', 2 ** 53, 2 ** 53 + 1]) {
    expectCode(() => employeeVersionOf('v1.2.3', corp), 'CORP_INVALID');
  }
});

test('arguments demand a tag, an output and exactly one configuration source', () => {
  const base = ['--tag', TAG, '--output', 'out'];
  assert.equal(parseArguments([...base, '--config', 'enterprise.env']).config, 'enterprise.env');
  assert.equal(parseArguments([...base, '--config-from-env']).configFromEnv, true);
  assert.equal(parseArguments([...base, '--config-from-env']).embedClientSecretInPlugin, false);
  assert.equal(parseArguments([...base, '--config', 'enterprise.env', '--embed-client-secret-in-plugin']).embedClientSecretInPlugin, true);
  assert.deepEqual(parseArguments([...base, '--config', 'e.env', '--previous-issuer', 'https://old', '--previous-issuer', 'https://older']).previousIssuers, [
    'https://old',
    'https://older',
  ]);
  expectCode(() => parseArguments(['--output', 'out']), 'BAD_ARGUMENT', /--tag is required/);
  expectCode(() => parseArguments(['--tag', TAG]), 'BAD_ARGUMENT', /--output is required/);
  expectCode(() => parseArguments(base), 'BAD_ARGUMENT', /exactly one of --config/);
  expectCode(() => parseArguments([...base, '--config', 'e.env', '--config-from-env']), 'BAD_ARGUMENT', /exactly one of --config/);
  expectCode(() => parseArguments([...base, '--config', 'e.env', '--config-stdin']), 'BAD_ARGUMENT', /unknown argument --config-stdin/);
  assert.equal(parseArguments([...base, '--config', 'e.env']).privateBuild, 1);
  assert.equal(parseArguments([...base, '--config', 'e.env', '--corp', '3']).privateBuild, 3);
  expectCode(() => parseArguments([...base, '--config', 'e.env', '--corp', '0']), 'CORP_INVALID');
  expectCode(() => parseArguments([...base, '--config', 'e.env', '--corp', 'abc']), 'CORP_INVALID');
  // 9007199254740993 rounds to 9007199254740992 as a Number: refusing it keeps two
  // build numbers from naming one version.
  expectCode(() => parseArguments([...base, '--config', 'e.env', '--corp', '9007199254740993']), 'CORP_INVALID');
  expectCode(() => parseArguments([...base, '--config', 'e.env', '--corp', '99999999999999999999']), 'CORP_INVALID');
  expectCode(() => parseArguments([...base, '--config', 'e.env', '--corp']), 'BAD_ARGUMENT', /--corp requires a value/);
});

test('the configuration list is part of the maker schema', () => {
  // A key the maker refuses could be mapped into the workflow but never injected.
  const known = new Set([...Object.keys(IAM_ENV_MAP), ...SECRET_ENV_KEYS]);
  assert.deepEqual(RELEASE_CONFIG_KEYS.filter((key) => !known.has(key)), []);
  assert.equal(new Set(RELEASE_CONFIG_KEYS).size, RELEASE_CONFIG_KEYS.length);
});

test('the draft Release workflow does not opt into the private TGZ resource', () => {
  const workflow = readFileSync(new URL('../.github/workflows/release-bundle.yml', import.meta.url), 'utf8');
  assert.match(workflow, /node scripts\/build-employee-package\.mjs/u);
  assert.doesNotMatch(workflow, /--embed-client-secret-in-plugin/u);
  for (const key of ['HELUO_IAM_BOOTSTRAP_ISSUER', 'HELUO_IAM_BOOTSTRAP_TOKEN_ENDPOINT']) {
    assert.equal(isReleaseSecret(key), false);
    assert.equal(configTextFromEnv({ [key]: DISCOVERY_ISSUER }), '');
  }
});

test('the employee CLI stamps the requested corp build on the TGZ with a bootstrap secret', (t) => {
  const root = enterpriseSourceRepo(t, TAG);
  const work = temp(t, 'forge-employee-cli-version-');
  const output = join(work, 'delivery');
  const configPath = join(work, 'release.env');
  const config = {
    HELUO_IAM_AUTH_MODE: VALUES.HELUO_IAM_AUTH_MODE,
    HELUO_IAM_CLIENT_ID: VALUES.HELUO_IAM_CLIENT_ID,
    HELUO_IAM_CLIENT_AUTH_METHOD: VALUES.HELUO_IAM_CLIENT_AUTH_METHOD,
    HELUO_IAM_CLIENT_SECRET_REF: VALUES.HELUO_IAM_CLIENT_SECRET_REF,
    HELUO_IAM_CLIENT_SECRET: VALUES.HELUO_IAM_CLIENT_SECRET,
    HELUO_IAM_ISSUER: DISCOVERY_ISSUER,
    HELUO_IAM_AUTHORIZATION_ENDPOINT: `${DISCOVERY_ISSUER}/authorize`,
    HELUO_IAM_TOKEN_ENDPOINT: `${DISCOVERY_ISSUER}/token`,
    HELUO_IAM_JWKS_URI: `${DISCOVERY_ISSUER}/jwks`,
  };
  writeFileSync(configPath, Object.entries(config).map(([key, value]) => `${key}=${value}`).join('\n'), { mode: 0o600 });
  const childEnv = Object.fromEntries(['PATH', 'Path', 'SystemRoot', 'ComSpec', 'TEMP', 'TMP'].flatMap((key) =>
    process.env[key] === undefined ? [] : [[key, process.env[key]]]));
  const cli = fileURLToPath(new URL('../scripts/build-employee-package.mjs', import.meta.url));
  const summary = JSON.parse(execFileSync(process.execPath, [
    cli, '--config', configPath, '--tag', TAG, '--corp', '2', '--output', output, '--repo-root', root,
    '--license', 'UNLICENSED', '--allow-dirty', '--embed-client-secret-in-plugin', '--json',
  ], { encoding: 'utf8', env: childEnv }));
  const enterprise = summary.packages.find((row) => row.role === 'enterprise');
  assert.equal(enterprise.file, 'enterprise-plugin/heluo-forge-enterprise-1.2.3-corp.2.tgz');
  assert.equal(enterprise.version, '1.2.3-corp.2');
  const entries = readBundleEntries(join(output, enterprise.file), { withContent: true });
  assert.equal(JSON.parse(entries.find((entry) => entry.path === 'package.json').content).version, '1.2.3-corp.2');
  assert.equal(entries.some((entry) => entry.path === BOOTSTRAP_FILE), true);
});

test('the employee CLI contacts Discovery only for an opted-in build with a supplied secret and independent approval', async (t) => {
  const root = temp(t, 'forge-employee-cli-');
  const cli = fileURLToPath(new URL('../scripts/build-employee-package.mjs', import.meta.url));
  let requests = 0;
  const server = createServer((request, response) => {
    requests += 1;
    response.writeHead(503).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const discoveryUrl = `http://127.0.0.1:${server.address().port}/discovery`;
  const env = { ...VALUES, HELUO_IAM_DISCOVERY_URL: discoveryUrl };
  const { HELUO_IAM_CLIENT_SECRET, ...withoutSecret } = env;
  const configPath = join(root, 'approved-release.env');
  writeFileSync(configPath, privateDiscoveryConfigText(env), { mode: 0o600 });
  const args = [cli, '--tag', TAG, '--output', join(root, 'package'), '--repo-root', join(root, 'missing')];
  const run = (settings, ...options) => new Promise(resolve => {
    execFile(process.execPath, [...args, ...options], { env: settings }, (error, stdout, stderr) => resolve({ error, stdout, stderr }));
  });
  for (const [settings, options, code, expectedRequests] of [
    [env, ['--config-from-env'], 'ROOT_INVALID', 0],
    [withoutSecret, ['--config-from-env', '--embed-client-secret-in-plugin'], 'CLIENT_SECRET_REQUIRED', 0],
    [env, ['--config-from-env', '--embed-client-secret-in-plugin'], 'BOOTSTRAP_APPROVAL_REQUIRED', 0],
    [{}, ['--config', configPath, '--embed-client-secret-in-plugin'], 'DISCOVERY_HTTP', 1],
  ]) {
    const result = await run(settings, ...options);
    assert.equal(result.error?.code, 1);
    assert.match(result.stderr, new RegExp(`^${code}:`, 'u'));
    assert.equal(result.stdout, '');
    assert.equal(result.stderr.includes(discoveryUrl), false);
    assert.equal(result.stderr.includes(DISCOVERY_ISSUER), false);
    assert.equal(result.stderr.includes(DISCOVERY_TOKEN), false);
    assert.equal(result.stderr.includes(HELUO_IAM_CLIENT_SECRET), false);
    assert.equal(requests, expectedRequests);
  }
});

test('every configuration key reaches its plugin field, and a bad value is refused by name', () => {
  const config = resolveEmployeeConfig({ env: VALUES });
  const fieldOf = {
    HELUO_IAM_AUTH_MODE: () => config.iam.authMode,
    HELUO_IAM_DISCOVERY_URL: () => config.iam.discoveryUrl,
    HELUO_IAM_REVOCATION_ENDPOINT: () => config.iam.revocationEndpoint,
    HELUO_IAM_CLIENT_ID: () => config.iam.clientId,
    HELUO_IAM_SCOPES: () => config.iam.scopes,
    HELUO_IAM_CALLBACK_PORT: () => config.iam.callbackPort,
    HELUO_IAM_CALLBACK_ADDRESS: () => config.iam.callbackAddress,
    HELUO_IAM_MANAGED_MODELS_BASE_URL: () => config.iam.managedModels.baseURL,
    HELUO_IAM_DEFAULT_PROVIDER: () => config.iam.defaultProvider,
    // A maker-side switch: kept in the snapshot, never written to the patch layer as such.
    HELUO_IAM_ALLOW_INSECURE_HTTP: () => config.iam.allowInsecureHttp,
    HELUO_IAM_CLIENT_AUTH_METHOD: () => config.iam.clientAuthMethod,
    HELUO_IAM_CLIENT_SECRET_REF: () => config.iam.clientSecretRef,
    // The client secret is carried beside the configuration, not inside it.
    HELUO_IAM_CLIENT_SECRET: () => config.secret.clientSecret,
  };
  // `HELUO_IAM_ISSUER` is the one listed key with no valid use in this build.
  assert.deepEqual(Object.keys(fieldOf).sort(), RELEASE_CONFIG_KEYS.filter((key) => key !== 'HELUO_IAM_ISSUER').sort());
  const parsed = { HELUO_IAM_SCOPES: ['openid', 'profile-4a6c'], HELUO_IAM_CALLBACK_PORT: 17321, HELUO_IAM_ALLOW_INSECURE_HTTP: true };
  for (const [key, read] of Object.entries(fieldOf)) {
    assert.deepEqual(read(), parsed[key] ?? VALUES[key], `${key} did not reach its field`);
  }
  assert.equal(Object.hasOwn(config.iam, 'clientSecret'), false);

  const refused = [
    ['HELUO_IAM_AUTH_MODE', 'sso-5b2e', /HELUO_IAM_AUTH_MODE must be public or confidential/],
    // The issuer comes from the Discovery document; explicit-endpoint mode cannot be completed from this list.
    ['HELUO_IAM_ISSUER', 'https://issuer-7f3a.corp.example', /HELUO_IAM_ISSUER must not be set together with HELUO_IAM_DISCOVERY_URL/],
    ['HELUO_IAM_DISCOVERY_URL', 'ftp://idp-7f3a.corp.example', /HELUO_IAM_DISCOVERY_URL must be an https URL/],
    ['HELUO_IAM_REVOCATION_ENDPOINT', 'https://idp-7f3a.corp.example/revoke?token=bad-9c1d', /HELUO_IAM_REVOCATION_ENDPOINT must be an https URL/],
    ['HELUO_IAM_CLIENT_ID', 'client-$(whoami)-5b2e', /HELUO_IAM_CLIENT_ID/],
    ['HELUO_IAM_SCOPES', 'profile-4a6c', /HELUO_IAM_SCOPES must include openid/],
    ['HELUO_IAM_CALLBACK_PORT', '80', /HELUO_IAM_CALLBACK_PORT must be 0/],
    ['HELUO_IAM_CALLBACK_ADDRESS', 'cb-addr-7f3a.corp.example', /HELUO_IAM_CALLBACK_ADDRESS must be auto/],
    ['HELUO_IAM_MANAGED_MODELS_BASE_URL', 'gw-3e9b.corp.example/v1', /HELUO_IAM_MANAGED_MODELS_BASE_URL must be an https URL/],
    ['HELUO_IAM_DEFAULT_PROVIDER', 'bad provider-6f1d!', /HELUO_IAM_DEFAULT_PROVIDER must be an exact route ID/],
    ['HELUO_IAM_ALLOW_INSECURE_HTTP', 'yes-4d7a', /HELUO_IAM_ALLOW_INSECURE_HTTP must be true or false/],
    ['HELUO_IAM_CLIENT_AUTH_METHOD', 'none', /requires HELUO_IAM_CLIENT_AUTH_METHOD=/],
    ['HELUO_IAM_CLIENT_SECRET_REF', 'Bad_Ref-4d7a', /clientSecretRef/],
    // A line break would turn the rest of a secret into a second entry.
    ['HELUO_IAM_CLIENT_SECRET', 'line-one-9e2f\nline-two-7b4c', /expected KEY=VALUE/],
  ];
  for (const [key, value, pattern] of refused) {
    const env = { ...VALUES, [key]: value };
    expectCode(() => resolveEmployeeConfig({ env }), 'CONFIG_INVALID', pattern);
    // Refused by name: neither the value nor its first line is repeated.
    assert.throws(() => resolveEmployeeConfig({ env }), (error) => !error.message.includes(value) && !error.message.includes(value.split('\n')[0]));
  }
  // A client secret only belongs to confidential authentication.
  expectCode(() => resolveEmployeeConfig({ env: { ...VALUES, HELUO_IAM_AUTH_MODE: 'public' } }), 'CONFIG_INVALID', /HELUO_IAM_CLIENT_SECRET\(_FILE\)/);
  // Without the insecure opt-in an HTTP gateway is refused.
  expectCode(
    () => resolveEmployeeConfig({ env: { ...VALUES, HELUO_IAM_ALLOW_INSECURE_HTTP: 'false', HELUO_IAM_MANAGED_MODELS_BASE_URL: 'http://gw-3e9b.corp.example/v1' } }),
    'CONFIG_INVALID',
    /HELUO_IAM_MANAGED_MODELS_BASE_URL must be an https URL/,
  );
  // An issuer alone cannot complete a login: the explicit-endpoint keys are not in the list.
  expectCode(() => resolveEmployeeConfig({ env: { ...VALUES, HELUO_IAM_DISCOVERY_URL: undefined } }), 'CONFIG_INVALID', /HELUO_IAM_ISSUER is required when HELUO_IAM_DISCOVERY_URL is not set/);
  // Nothing mapped, nothing to build with.
  expectCode(() => resolveEmployeeConfig({ env: { PATH: '/usr/bin' } }), 'CONFIG_EMPTY');
  // Keys outside the list are not read, even when present in the environment.
  const ignored = resolveEmployeeConfig({
    env: { ...VALUES, HELUO_GITEE_HOST: 'gitee-7f3a.corp.example', HELUO_IAM_AUTHORIZATION_ENDPOINT: 'https://auth-7f3a.corp.example' },
  });
  assert.deepEqual(ignored.gitee, {});
  assert.equal(ignored.iam.authorizationEndpoint, undefined);
});

test('historical combined bundle parsing preserves Nacos credential whitespace and literal quotes and refuses multiline input', () => {
  for (const key of ['HELUO_NACOS_USERNAME', 'HELUO_NACOS_PASSWORD']) {
    const field = key === 'HELUO_NACOS_USERNAME' ? 'username' : 'password';
    for (const value of ['  synthetic value  ', '"synthetic-value"', "'synthetic-value'", 'synthetic"value']) {
      assert.equal(legacySkillsConfig({ ...VALUES, [key]: value }).nacos[field], value);
    }
    expectCode(() => legacySkillsConfig({ ...VALUES, [key]: 'line-one\nline-two' }), 'CONFIG_INVALID');
  }
});

test('historical combined delivery embeds Nacos input and refuses every missing required field', t => {
  const root = temp(t, 'forge-employee-nacos-');
  const bytes = publicTarball(ENTRY, { skills: true });
  const publicPath = join(root, 'public.tgz');
  writeFileSync(publicPath, bytes);
  const config = legacySkillsConfig();
  const input = { publicPath, publicSha256: sha256Of(bytes), config, embedClientSecret: true,
    version: '1.2.3-corp.1', output: join(root, 'delivery'), dryRun: true };
  const preview = buildDelivery(input);
  assert.equal(preview.plan.nacosConfigured, true);
  assert.equal(preview.plan.clientSecretEmbedded, true);
  assert.deepEqual(preview.plan.embeddedSecrets, ['nacos.password']);
  assert.equal(FREE_FORM.some(value => JSON.stringify(preview.plan).includes(value)), false);
  const built = buildPrivateTarball({ entries: readBundleEntries(bytes, { withContent: true }),
    config, version: input.version, baseSha256: input.publicSha256 });
  assert.ok(built.patch.includes(VALUES.HELUO_NACOS_PASSWORD));
  assert.equal(built.patch.includes(VALUES.HELUO_IAM_CLIENT_SECRET), false);
  assert.equal(built.metadata.config.clientSecretEmbedded, true);
  assert.equal(built.metadata.config.clientSecretBootstrap, undefined);
  assert.equal(built.files.some(file => file.path === BOOTSTRAP_FILE), false);
  for (const key of Object.keys(NACOS_ENV_MAP).filter(key => key !== 'HELUO_NACOS_TIMEOUT_MS')) {
    expectCode(() => buildDelivery({ ...input, config: legacySkillsConfig({ ...VALUES, [key]: undefined }) }), 'CONFIG_INVALID', new RegExp(key));
  }
  assert.equal(existsSync(input.output), false);
  assert.equal(existsSync(`${input.output}.zip`), false);
});

test('a delivery confirmation binds the independently approved Discovery values and exact configuration snapshot', async (t) => {
  const root = temp(t, 'forge-employee-confirm-');
  const publicPath = join(root, 'neutral.tgz');
  const bytes = publicTarball(ENTRY);
  writeFileSync(publicPath, bytes);
  const config = approvedDiscoveryConfig();
  const input = { publicPath, publicSha256: sha256Of(bytes), config, version: '1.2.3-corp.1', output: join(root, 'delivery') };
  const legacy = buildDelivery({ ...input, dryRun: true });
  const embed = { ...input, embedClientSecretInPlugin: true };
  const discovery = await checkedDiscovery(config);
  const canonicalToken = new URL(DISCOVERY_TOKEN).href;
  const otherDiscovery = await checkedDiscovery(config, { token: canonicalToken });
  const wrongConfig = approvedDiscoveryConfig();
  for (const invalid of [undefined, { ...discovery }, await checkedDiscovery(wrongConfig)]) {
    expectCode(() => buildDelivery({ ...embed, dryRun: true, discovery: invalid }), 'DISCOVERY_REQUIRED');
  }
  const bootstrap = buildDelivery({ ...embed, dryRun: true, discovery });
  expectCode(() => buildDelivery({ ...embed, dryRun: true, discovery: otherDiscovery }), 'BOOTSTRAP_APPROVAL_MISMATCH');
  expectCode(() => buildDelivery({ ...embed, confirm: bootstrap.digest, discovery: otherDiscovery }), 'BOOTSTRAP_APPROVAL_MISMATCH');
  const independentlyChangedConfig = approvedDiscoveryConfig({ token: canonicalToken });
  const independentlyChangedDiscovery = await checkedDiscovery(independentlyChangedConfig, { token: canonicalToken });
  const changedInput = { ...embed, config: independentlyChangedConfig, discovery: independentlyChangedDiscovery };
  const changed = buildDelivery({ ...changedInput, dryRun: true });
  assert.notEqual(legacy.digest, bootstrap.digest);
  assert.notEqual(bootstrap.digest, changed.digest);
  assert.equal(legacy.plan.clientSecretBootstrap, undefined);
  assert.equal(bootstrap.plan.clientSecretBootstrap, true);
  for (const output of [discovery, bootstrap.plan]) {
    assert.equal(JSON.stringify(output).includes(DISCOVERY_ISSUER), false);
    assert.equal(JSON.stringify(output).includes(new URL(DISCOVERY_TOKEN).href), false);
  }
  expectCode(() => buildDelivery({ ...embed, confirm: legacy.digest, discovery }), 'CONFIRM_MISMATCH');
  expectCode(() => buildDelivery({ ...changedInput, confirm: bootstrap.digest }), 'CONFIRM_MISMATCH');
  assert.equal(existsSync(input.output), false);
});

test('the package is complete, self-verifying and carries the configuration where it belongs', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-employee-out-');
  const calls = [];
  const output = join(out, 'heluo-forge-employee-1.2.3-assets');
  const result = buildEmployeePackage({
    repoRoot: root,
    tag: TAG,
    output,
    env: VALUES,
    withEngineering: true,
    buildPublicReleaseImpl: fakePublicBuilder({ commit, calls }),
  });

  // Structure: what the employee runs, what is loaded first, and the record of both.
  assert.deepEqual(filesUnder(output).filter((file) => !file.includes('/')), ['INSTALL.md', 'SHA256SUMS', EMPLOYEE_MANIFEST_FILE].sort());
  assert.deepEqual(
    readdirSync(output).sort(),
    ['INSTALL.md', 'SHA256SUMS', 'branding', EMPLOYEE_MANIFEST_FILE, 'engineering-plugin', 'enterprise-plugin', 'installer'],
  );
  assert.equal(existsSync(join(output, 'installer', 'init-enterprise-plugin.mjs')), true);
  assert.equal(existsSync(`${output}.zip`), true);
  assert.equal(statSync(`${output}.zip`).mode & 0o777, 0o600);
  // A finished run leaves no staging directory behind.
  assert.deepEqual(readdirSync(out).sort(), ['heluo-forge-employee-1.2.3-assets', 'heluo-forge-employee-1.2.3-assets.zip']);

  // The manifest records where everything came from, by name and digest.
  const manifest = JSON.parse(readFileSync(join(output, EMPLOYEE_MANIFEST_FILE), 'utf8'));
  assert.deepEqual(manifest, {
    schema: 'heluo-employee-package/1',
    tag: TAG,
    version: '1.2.3',
    source: { commit, dirty: false },
    host: { dshVersion: readFileSync(join(TOOL_ROOT, '.dsh-version'), 'utf8').trim() },
    packages: [
      {
        role: 'enterprise',
        name: ENTRY,
        version: '1.2.3-corp.1',
        file: 'enterprise-plugin/heluo-forge-enterprise-1.2.3-corp.1.tgz',
        sha256: result.packages[0].sha256,
      },
      {
        role: 'engineering',
        name: ENGINEERING,
        // Lockstep: the neutral engineering artifact carries the release version
        // too, so its name@version still identifies the tag it came from.
        version: '1.2.3',
        file: 'engineering-plugin/heluo-forge-engineering-1.2.3.tgz',
        sha256: result.packages[1].sha256,
      },
    ],
    branding: {
      manifestVersion: 'V2.6.0',
      identity: {
        appId: 'com.heluo.forge.enterprise',
        upgradeGuid: '3fa730a8-e95c-45dc-9724-c525f3654136',
        productName: 'Heluo Forge Enterprise',
        executableName: 'heluo-forge-enterprise',
        displayName: '小原办公',
        displayNameEn: 'XiaoYuan Work',
      },
      files: [
        'branding/app-icon.ico',
        'branding/app-icon.icns',
        'branding/app-icon-16.png',
        'branding/app-icon-32.png',
        'branding/app-icon-48.png',
        'branding/app-icon-64.png',
        'branding/app-icon-128.png',
        'branding/app-icon-256.png',
        'branding/app-icon-512.png',
        'branding/app-icon-1024.png',
        'branding/wordmark-color.svg',
        'branding/wordmark-light.svg',
        'branding/wordmark-dark.svg',
        'branding/lockup-horizontal.svg',
        'branding/lockup-horizontal-light.svg',
        'branding/lockup-horizontal-dark.svg',
        'branding/app-identity.json',
      ],
    },
    configKeys: manifest.configKeys,
    clientSecretEmbedded: true,
    discovery: { checked: false, reason: 'not-run: the runner cannot reach the enterprise IAM' },
  });
  assert.equal(manifest.configKeys.includes('iam.discoveryUrl'), true);
  for (const pkg of manifest.packages) {
    assert.equal(sha256Of(readFileSync(join(output, pkg.file))), pkg.sha256, `${pkg.file} digest`);
  }

  // SHA256SUMS covers every file of the package but itself, and every line verifies.
  const listed = new Map(
    readFileSync(join(output, 'SHA256SUMS'), 'utf8')
      .trimEnd()
      .split('\n')
      .map((line) => {
        const match = /^([0-9a-f]{64})  (.+)$/u.exec(line);
        assert.ok(match !== null, `malformed SHA256SUMS line: ${line}`);
        return [match[2], match[1]];
      }),
  );
  assert.deepEqual([...listed.keys()].sort(), filesUnder(output).filter((file) => file !== 'SHA256SUMS'));
  for (const [file, digest] of listed) assert.equal(sha256Of(readFileSync(join(output, file))), digest, `${file} digest`);
  assert.equal(result.archiveSha256, sha256Of(readFileSync(`${output}.zip`)));

  // The builders were asked for this tag from a clean checkout: enterprise first, engineering only on request.
  assert.deepEqual(
    calls.map((call) => [call.tag, call.entry ?? ENTRY, call.includeSource, call.allowDirty]),
    [
      [TAG, ENTRY, false, false],
      [TAG, ENGINEERING, false, false],
    ],
  );

  // Non-secret settings live in the patch layer of the private tarball; the
  // maker-side HTTP switch becomes the plugin's confidential-client switch.
  const entries = readBundleEntries(join(output, manifest.packages[0].file), { withContent: true });
  const patch = entries.find((entry) => entry.path === 'cordis.patch.yml').content.toString('utf8');
  assert.ok(patch.includes(VALUES.HELUO_IAM_DISCOVERY_URL));
  assert.match(patch, /allowInsecureClientAuthHttp: true/);
  assert.doesNotMatch(patch, /allowInsecureHttp:/);
  // Draft delivery keeps the separate installer sidecar. Its TGZ carries the reference.
  assert.equal(patch.includes(VALUES.HELUO_IAM_CLIENT_SECRET), false);
  assert.equal(patch.includes(VALUES.HELUO_NACOS_PASSWORD), false);
  assert.doesNotMatch(patch, /heluo-skills-manager|nacos:/);
  const privateMetadata = JSON.parse(entries.find(entry => entry.path === 'heluo-private-release.json').content);
  assert.equal(privateMetadata.config.clientSecretEmbedded, true);
  assert.equal(privateMetadata.config.clientSecretBootstrap, undefined);
  assert.deepEqual(privateMetadata.config.embeddedSecrets, []);
  assert.equal(entries.some(entry => entry.path === BOOTSTRAP_FILE || entry.content.includes(VALUES.HELUO_IAM_CLIENT_SECRET)), false);
  const zipFiles = employeeZipFiles(result);
  assert.deepEqual(zipFiles.get(manifest.packages[0].file), readFileSync(join(output, manifest.packages[0].file)));
  assert.equal(zipFiles.get('enterprise-plugin/iam-client-secret.txt').toString('utf8'), VALUES.HELUO_IAM_CLIENT_SECRET);
  const secretPath = join(output, 'enterprise-plugin', 'iam-client-secret.txt');
  assert.equal(readFileSync(secretPath, 'utf8'), VALUES.HELUO_IAM_CLIENT_SECRET);
  assert.equal(statSync(secretPath).mode & 0o777, 0o600);
  const binding = JSON.parse(readFileSync(join(output, 'enterprise-plugin', 'client-secret.json'), 'utf8'));
  assert.equal(binding.clientSecretRef, VALUES.HELUO_IAM_CLIENT_SECRET_REF);
  assert.equal(binding.clientAuthMethod, VALUES.HELUO_IAM_CLIENT_AUTH_METHOD);
  // The engineering extension ships neutral: no enterprise value of any kind.
  const engineeringPatch = readBundleEntries(join(output, manifest.packages[1].file), { withContent: true })
    .find((entry) => entry.path === 'cordis.patch.yml')
    .content.toString('utf8');
  assert.equal(FREE_FORM.some((value) => engineeringPatch.includes(value)), false);
});

test('an opted-in employee build embeds the independently approved Discovery binding in both copies of the TGZ', async (t) => {
  const { root, commit } = sourceRepo(t);
  const output = join(temp(t, 'forge-employee-bootstrap-'), 'package');
  const config = approvedDiscoveryConfig();
  const discovery = await checkedDiscovery(config);
  const calls = [];
  const input = {
    repoRoot: root, tag: TAG, output, config, embedClientSecretInPlugin: true,
    buildPublicReleaseImpl: fakePublicBuilder({ commit, calls }),
  };
  const changedIssuer = await checkedDiscovery(config, { issuer: `${DISCOVERY_ISSUER}/other` });
  expectCode(() => buildEmployeePackage({ ...input, discovery: changedIssuer }), 'BOOTSTRAP_APPROVAL_MISMATCH', /HELUO_IAM_BOOTSTRAP_ISSUER/u);
  assert.deepEqual(calls, []);
  assert.equal(existsSync(output), false);
  const result = buildEmployeePackage({ ...input, discovery });
  const { file } = result.packages[0];
  const bytes = readFileSync(join(output, file));
  assert.deepEqual(employeeZipFiles(result).get(file), bytes);
  for (const [name, contents] of [
    [basename(file), bytes],
    ['heluo-forge-employee-assets.zip', readFileSync(result.archive)],
    ['enterprise-preview.bin', bytes],
    ['employee-preview.bin', readFileSync(result.archive)],
  ]) {
    const directory = temp(t, 'forge-employee-draft-');
    writeFileSync(join(directory, name), contents, { mode: 0o600 });
    let requests = 0;
    await assert.rejects(() => uploadDraftRelease({
      tag: TAG, directory, repo: 'corp-example/heluo-forge', token: 'synthetic-release-token',
      fetchImpl: () => { requests++; throw new Error('unexpected GitHub request'); },
    }), { code: 'PRIVATE_BOOTSTRAP_ASSET' });
    assert.equal(requests, 0);
  }
  const { runInit } = await import(pathToFileURL(join(output, 'installer', 'init-enterprise-plugin.mjs')).href);
  const ordinaryHome = join(root, 'ordinary-home');
  const outcome = await runInit({
    argv: ['--release', join(output, 'enterprise-plugin'), '--profile', 'web', '--install-host', '--json'],
    env: { PATH: '', DSH_HOME: ordinaryHome, PNPM_CONFIG_STORE_DIR: join(root, 'shared-store') },
    home: ordinaryHome,
    exec: () => assert.fail('the ZIP initializer invoked the host for a protected TGZ'),
  });
  assert.equal(outcome.result.error.code, 'PROTECTED_INSTALL_REQUIRED');
  assert.equal(existsSync(ordinaryHome), false);
  assert.equal(existsSync(join(root, 'shared-store')), false);
  const entries = readBundleEntries(bytes, { withContent: true });
  const patch = entries.find(entry => entry.path === 'cordis.patch.yml').content.toString('utf8');
  const canonicalToken = new URL(DISCOVERY_TOKEN).href;
  assert.ok(patch.includes(`clientSecretBootstrap:\n          issuer: "${DISCOVERY_ISSUER}"\n          tokenEndpoint: "${canonicalToken}"`));
  assert.ok(patch.includes(`          revocationEndpoint: "${VALUES.HELUO_IAM_REVOCATION_ENDPOINT}"`));
  assert.ok(patch.includes(`discoveryUrl: "${VALUES.HELUO_IAM_DISCOVERY_URL}"`));
  assert.doesNotMatch(patch, /^ {8}(?:issuer|tokenEndpoint):/mu);
  const secretEntries = entries.filter(entry => entry.content.includes(VALUES.HELUO_IAM_CLIENT_SECRET));
  assert.deepEqual(secretEntries.map(entry => [entry.path, entry.mode]), [[BOOTSTRAP_FILE, '0600']]);
  assert.deepEqual(JSON.parse(secretEntries[0].content), {
    schema: 'heluo-iam-client-bootstrap/2',
    issuer: DISCOVERY_ISSUER,
    discoveryUrl: VALUES.HELUO_IAM_DISCOVERY_URL,
    tokenEndpoint: canonicalToken,
    revocationEndpoint: VALUES.HELUO_IAM_REVOCATION_ENDPOINT,
    clientId: VALUES.HELUO_IAM_CLIENT_ID,
    method: VALUES.HELUO_IAM_CLIENT_AUTH_METHOD,
    ref: VALUES.HELUO_IAM_CLIENT_SECRET_REF,
    value: VALUES.HELUO_IAM_CLIENT_SECRET,
  });
  assert.equal(JSON.parse(entries.find(entry => entry.path === 'heluo-private-release.json').content).config.clientSecretBootstrap, true);
  assert.equal(result.discovery.checked, true);
  for (const serialized of [JSON.stringify(result), releaseNotesOf(result), readFileSync(join(output, EMPLOYEE_MANIFEST_FILE), 'utf8')]) {
    assert.equal(serialized.includes(DISCOVERY_ISSUER), false);
    assert.equal(serialized.includes(canonicalToken), false);
  }
});

test('confidential employee packages without a supplied secret keep local provisioning', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-employee-out-');
  const { HELUO_IAM_CLIENT_SECRET, ...env } = VALUES;
  const output = join(out, 'package');
  const calls = [];
  const input = { repoRoot: root, tag: TAG, output, env, buildPublicReleaseImpl: fakePublicBuilder({ commit, calls }) };
  expectCode(() => buildEmployeePackage({ ...input, embedClientSecretInPlugin: true }), 'CLIENT_SECRET_REQUIRED');
  assert.deepEqual(calls, []);
  assert.equal(existsSync(output), false);
  const result = buildEmployeePackage({
    ...input,
  });
  assert.equal(result.clientSecretEmbedded, false);
  const entries = readBundleEntries(join(result.output, result.packages[0].file), { withContent: true });
  const metadata = JSON.parse(entries.find(entry => entry.path === 'heluo-private-release.json').content);
  assert.equal(metadata.config.clientSecretBootstrap, undefined);
  assert.equal(entries.some(entry => entry.path === BOOTSTRAP_FILE), false);
  assert.equal(existsSync(join(result.output, 'enterprise-plugin', 'iam-client-secret.txt')), false);
});

test('without the engineering extension the package holds the enterprise plugin alone', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-employee-out-');
  const calls = [];
  const result = buildEmployeePackage({
    repoRoot: root,
    tag: TAG,
    output: join(out, 'package'),
    env: VALUES,
    buildPublicReleaseImpl: fakePublicBuilder({ commit, calls }),
  });
  assert.deepEqual(
    readdirSync(result.output).sort(),
    ['INSTALL.md', 'SHA256SUMS', 'branding', EMPLOYEE_MANIFEST_FILE, 'enterprise-plugin', 'installer'],
  );
  assert.deepEqual(
    calls.map((call) => call.entry ?? ENTRY),
    [ENTRY],
  );
  assert.deepEqual(
    result.packages.map((pkg) => pkg.role),
    ['enterprise'],
  );
});

test('no configuration value reaches the manifest, the release notes or the receipt', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-employee-out-');
  const result = buildEmployeePackage({
    repoRoot: root,
    tag: TAG,
    output: join(out, 'package'),
    env: VALUES,
    buildPublicReleaseImpl: fakePublicBuilder({ commit }),
  });
  const texts = {
    manifest: readFileSync(join(result.output, EMPLOYEE_MANIFEST_FILE), 'utf8'),
    notes: releaseNotesOf(result),
    receipt: JSON.stringify(result),
    sums: readFileSync(join(result.output, 'SHA256SUMS'), 'utf8'),
  };
  for (const [label, text] of Object.entries(texts)) {
    for (const value of FREE_FORM) assert.equal(text.includes(value), false, `${label} carries a configuration value`);
  }
  // Key names are the trace that remains.
  for (const key of ['iam.clientId', 'iam.discoveryUrl', 'iam.clientSecretRef']) {
    assert.ok(texts.manifest.includes(key) && texts.notes.includes(key), `${key} is missing`);
  }
  assert.match(texts.notes, new RegExp(commit));
  assert.match(texts.notes, /Discovery 预检未在构建时执行/);
});

test('a configuration the plugins would refuse is refused before anything is built', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-employee-out-');
  const calls = [];
  const output = join(out, 'package');
  expectCode(
    () =>
      buildEmployeePackage({
        repoRoot: root,
        tag: TAG,
        output,
        env: { ...VALUES, HELUO_IAM_ISSUER: 'https://issuer-7f3a.corp.example' },
        buildPublicReleaseImpl: fakePublicBuilder({ commit, calls }),
      }),
    'CONFIG_INVALID',
    /HELUO_IAM_ISSUER must not be set together with HELUO_IAM_DISCOVERY_URL/,
  );
  assert.equal(calls.length, 0);
  assert.deepEqual(readdirSync(out), []);
  expectCode(() => buildEmployeePackage({ tag: '1.2.3', output, env: VALUES, repoRoot: root }), 'TAG_INVALID');
  expectCode(() => buildEmployeePackage({ tag: TAG, output, repoRoot: root, env: {} }), 'CONFIG_EMPTY');
  expectCode(
    () => buildEmployeePackage({ tag: TAG, output, repoRoot: root, config: { iam: { clientId: 'unvalidated-5b2e' } } }),
    'CONFIG_INVALID',
  );
  assert.equal(calls.length, 0);
});

test('a configuration file is read only when it is private to the packager', (t) => {
  const dir = temp(t, 'forge-employee-config-');
  const configPath = join(dir, 'enterprise.env');
  const text = Object.entries(VALUES)
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
  writeFileSync(configPath, `${text}\n`, { mode: 0o600 });
  chmodSync(configPath, 0o600);
  assert.equal(resolveEmployeeConfig({ configPath }).iam.clientId, VALUES.HELUO_IAM_CLIENT_ID);
  chmodSync(configPath, 0o644);
  expectCode(() => resolveEmployeeConfig({ configPath }), 'CONFIG_PERMISSIONS', /chmod 600/);
});

test('an occupied destination is never replaced', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-employee-out-');
  const output = join(out, 'package');
  const build = (target = output) =>
    buildEmployeePackage({ repoRoot: root, tag: TAG, output: target, env: VALUES, buildPublicReleaseImpl: fakePublicBuilder({ commit }) });
  mkdirSync(output);
  writeFileSync(join(output, 'kept.txt'), 'placed by someone else');
  expectCode(build, 'OUTPUT_EXISTS', /not empty/);
  assert.equal(readFileSync(join(output, 'kept.txt'), 'utf8'), 'placed by someone else');
  // An archive alone also claims the destination: the directory and the archive are published as a pair.
  rmSync(output, { recursive: true });
  writeFileSync(`${output}.zip`, 'placed by someone else');
  expectCode(build, 'OUTPUT_EXISTS', /archive already exists/);
  assert.equal(readFileSync(`${output}.zip`, 'utf8'), 'placed by someone else');
  // A new or empty directory is an acceptable destination.
  assert.equal(build(join(out, 'new')).version, '1.2.3');
  mkdirSync(join(out, 'empty'));
  assert.equal(build(join(out, 'empty')).version, '1.2.3');
});

test('a build whose record does not match the request is refused before the package is assembled', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-employee-out-');
  const output = join(out, 'package');
  const buildWith = (buildPublicReleaseImpl) =>
    buildEmployeePackage({ repoRoot: root, tag: TAG, output, env: VALUES, buildPublicReleaseImpl });

  // No source commit: the package could not say what it was built from.
  const withoutCommit = (input) => {
    const built = fakePublicBuilder({ commit })(input);
    writeFileSync(built.manifest, JSON.stringify({ tag: input.tag, commit: null, entry: { name: ENTRY }, artifact: {} }));
    return built;
  };
  expectCode(() => buildWith(withoutCommit), 'SOURCE_UNKNOWN', /Git checkout/);
  // A record for another tag: the traceability chain is broken.
  expectCode(() => buildWith(fakePublicBuilder({ commit, tag: 'v9.9.9' })), 'TAG_MISMATCH', /v9\.9\.9/);
  assert.deepEqual(readdirSync(out), []);
});

test('desktop update configuration validates URL scheme, channel and strips trailing slash', () => {
  assert.equal(desktopUpdateConfigFromEnv({}), null);
  assert.deepEqual(
    desktopUpdateConfigFromEnv({
      HELUO_DESKTOP_UPDATE_URL: 'https://update.corp.example/heluo-forge/',
      HELUO_DESKTOP_UPDATE_CHANNEL: 'canary',
    }),
    { schema: 'heluo-desktop-update/1', feedUrl: 'https://update.corp.example/heluo-forge', channel: 'canary' },
  );
  assert.throws(() => desktopUpdateConfigFromEnv({ HELUO_DESKTOP_UPDATE_URL: 'http://update.corp.example/feed' }), (e) => e.code === 'CONFIG_INVALID');
  assert.throws(
    () => desktopUpdateConfigFromEnv({ HELUO_DESKTOP_UPDATE_URL: 'http://update.corp.example/feed', HELUO_IAM_ALLOW_INSECURE_HTTP: 'true' }),
    (e) => e.code === 'CONFIG_INVALID',
  );
  assert.throws(() => desktopUpdateConfigFromEnv({ HELUO_DESKTOP_UPDATE_URL: ['https://', 'corp-user', '@update.corp.example/feed'].join('') }), (e) => e.code === 'CONFIG_INVALID');
  assert.throws(() => desktopUpdateConfigFromEnv({ HELUO_DESKTOP_UPDATE_URL: 'https://update.corp.example/feed?x=1' }), (e) => e.code === 'CONFIG_INVALID');
  assert.throws(() => desktopUpdateConfigFromEnv({ HELUO_DESKTOP_UPDATE_URL: 'https://update.corp.example/feed', HELUO_DESKTOP_UPDATE_CHANNEL: '../bad' }), (e) => e.code === 'CONFIG_INVALID');
});

test('内网 http 更新源要有桌面更新自己的显式开关，并把这一决定写进包内更新配置', () => {
  const intranet = { HELUO_DESKTOP_UPDATE_URL: 'http://update.corp.example/feed/' };
  // 默认拒绝；IAM 的内网 HTTP 开关不适用于更新源（安装包与 IAM 凭据是两条链路，分别确认）。
  assert.throws(() => desktopUpdateConfigFromEnv({ ...intranet, HELUO_IAM_ALLOW_INSECURE_HTTP: 'true' }), (e) => e.code === 'CONFIG_INVALID');
  // 只有字面量 true 才算开启：其余写法一律拒绝，不猜含义。
  for (const value of ['false', '1', 'yes', 'TRUE', '']) {
    assert.throws(
      () => desktopUpdateConfigFromEnv({ ...intranet, HELUO_DESKTOP_UPDATE_ALLOW_INSECURE_HTTP: value }),
      (e) => e.code === 'CONFIG_INVALID',
      `switch=${JSON.stringify(value)}`,
    );
  }
  assert.deepEqual(desktopUpdateConfigFromEnv({ ...intranet, HELUO_DESKTOP_UPDATE_ALLOW_INSECURE_HTTP: 'true' }), {
    schema: 'heluo-desktop-update/1',
    feedUrl: 'http://update.corp.example/feed',
    channel: 'stable',
    allowInsecureHttp: true,
  });
  // https 源不受开关影响：开关不写进配置，也不会把 https 降级。
  assert.deepEqual(desktopUpdateConfigFromEnv({ HELUO_DESKTOP_UPDATE_URL: 'https://update.corp.example/feed', HELUO_DESKTOP_UPDATE_ALLOW_INSECURE_HTTP: 'true' }), {
    schema: 'heluo-desktop-update/1',
    feedUrl: 'https://update.corp.example/feed',
    channel: 'stable',
  });
  // 开关只放行 http，不放行其他协议。
  assert.throws(
    () => desktopUpdateConfigFromEnv({ HELUO_DESKTOP_UPDATE_URL: 'ftp://update.corp.example/feed', HELUO_DESKTOP_UPDATE_ALLOW_INSECURE_HTTP: 'true' }),
    (e) => e.code === 'CONFIG_INVALID',
  );
  // 键在统一构建配置清单内：工作流才能以 Secret 映射它。
  assert.equal(isReleaseSecret('HELUO_DESKTOP_UPDATE_ALLOW_INSECURE_HTTP'), true);
  // 工作流的五个员工包构建步骤（员工包本身与四个桌面 lane 的内嵌重建）都映射了它，否则内嵌的更新配置会缺这一项。
  const workflow = readFileSync(join(TOOL_ROOT, '.github', 'workflows', 'release-bundle.yml'), 'utf8');
  const mapped = workflow.match(/^\s+HELUO_DESKTOP_UPDATE_ALLOW_INSECURE_HTTP: \$\{\{ secrets\.HELUO_DESKTOP_UPDATE_ALLOW_INSECURE_HTTP \}\}$/gmu) ?? [];
  assert.equal(mapped.length, 5, 'each lane that builds the employee package maps the switch');
  assert.equal(workflow.match(/^(\s+)HELUO_DESKTOP_UPDATE_ALLOW_INSECURE_HTTP:/mu)[1], '          ', 'mapped as an environment entry of the build step');
});

test('构建写出的更新配置能被壳原样读回：内网 http 源经开关放行，https 源照旧，没有开关时两侧都拒绝', async (t) => {
  const dir = temp(t, 'forge-desktop-update-config-');
  const cases = [
    [
      { HELUO_DESKTOP_UPDATE_URL: 'http://update.corp.example/feed', HELUO_DESKTOP_UPDATE_ALLOW_INSECURE_HTTP: 'true', HELUO_DESKTOP_UPDATE_CHANNEL: 'canary' },
      { schema: 'heluo-desktop-update/1', feedUrl: 'http://update.corp.example/feed', channel: 'canary' },
    ],
    [{ HELUO_DESKTOP_UPDATE_URL: 'https://update.corp.example/feed' }, { schema: 'heluo-desktop-update/1', feedUrl: 'https://update.corp.example/feed', channel: 'stable' }],
  ];
  for (const [env, expected] of cases) {
    writeFileSync(join(dir, 'desktop-update.json'), JSON.stringify(desktopUpdateConfigFromEnv(env)));
    assert.deepEqual(await readUpdateConfig(dir), expected, JSON.stringify(env));
  }
  // 同一个内网地址没有开关：构建拒绝在先；即便这样一份配置落到包里，壳也拒绝，不会一侧放行一侧拒绝。
  assert.throws(() => desktopUpdateConfigFromEnv({ HELUO_DESKTOP_UPDATE_URL: 'http://update.corp.example/feed' }), (e) => e.code === 'CONFIG_INVALID');
  writeFileSync(join(dir, 'desktop-update.json'), JSON.stringify({ schema: 'heluo-desktop-update/1', feedUrl: 'http://update.corp.example/feed' }));
  await assert.rejects(() => readUpdateConfig(dir), (e) => e.code === 'UPDATE_CONFIG_INVALID');
});
