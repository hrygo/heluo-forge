import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  buildAppEnv,
  buildMockEnv,
  createPlan,
  describeMockStartupFailure,
  findAppProcessIds,
  isListeningPort,
  listRunningAppIdsForCheck,
  loadEffectiveIam,
  mergeIamConfig,
  parseCli,
  parseDiscoveryUrl,
  parseGatewayUrl,
  parseIamConfigFromDump,
  quitOldAppProcesses,
  readPreprovisionedMockSecret,
  resolveGatewayPlan,
  resolveIsolatedDshHome,
  waitForMockReady,
} from '../scripts/probe/run-installed-mock-iam.mjs';

function withSyntheticCredentials(rawUrl) {
  const url = new URL(rawUrl);
  Reflect.set(url, 'username', 'u');
  Reflect.set(url, 'password', 'synthetic');
  return url.href;
}

const LAUNCHER = fileURLToPath(new URL('../scripts/probe/run-installed-mock-iam.mjs', import.meta.url));
const DUMP = [
  '# == @heluo/forge-core-iam',
  '- id: heluo-iam',
  "  name: '@heluo/forge-core-iam'",
  '  config:',
  '    configFrom: unified-file',
  '    discoveryUrl: http://127.0.0.1:15599/.well-known/openid-configuration',
  '    managedModels:',
  '      baseURL: http://127.0.0.1:8317/v1',
  '# == next',
  '- id: heluo-brand',
].join('\n');

const UNIFIED = {
  authMode: 'confidential',
  clientId: 'DSH',
  clientSecretRef: 'enterprise-oidc',
  clientAuthMethod: 'client_secret_post',
  discoveryUrl: 'https://iam.corp.example/.well-known/openid-configuration',
  managedBaseUrl: 'https://gateway.corp.example/v1/',
};

test('启动器从 dsh --dump-config 提取 heluo-iam 的生效覆盖值', () => {
  assert.deepEqual(parseIamConfigFromDump(DUMP), {
    configFrom: 'unified-file',
    authMode: undefined,
    clientId: undefined,
    clientSecretRef: undefined,
    clientAuthMethod: undefined,
    discoveryUrl: 'http://127.0.0.1:15599/.well-known/openid-configuration',
    managedBaseUrl: 'http://127.0.0.1:8317/v1',
  });
  const realisticDump = [
    '# Effective config for profile: heluo-desktop',
    '- id: heluo-credentials',
    "  name: '@heluo/forge-core-credentials'",
    '  config:',
    '    clientId: unrelated-plugin-id',
    '    discoveryUrl: https://unrelated.example/.well-known/openid-configuration',
    "- id: 'heluo-iam' # enterprise iam",
    "  name: '@heluo/forge-core-iam'",
    '  config: # merged from cordis.patch.yml',
    '    configFrom: "unified-file" # keep unified-file',
    '    nestedOverride:',
    '      clientId: should-not-match-nested',
    '    discoveryUrl: http://127.0.0.1:15599/.well-known/openid-configuration # local mock',
    '    managedModels:',
    "      baseURL: 'http://127.0.0.1:8317/v1'",
    '      defaultProvider: enterprise',
    '- id: heluo-brand',
    '  config:',
    '    clientId: brand-client',
  ].join('\n');
  assert.deepEqual(parseIamConfigFromDump(realisticDump), {
    configFrom: 'unified-file',
    authMode: undefined,
    clientId: undefined,
    clientSecretRef: undefined,
    clientAuthMethod: undefined,
    discoveryUrl: 'http://127.0.0.1:15599/.well-known/openid-configuration',
    managedBaseUrl: 'http://127.0.0.1:8317/v1',
  });
  assert.deepEqual(parseIamConfigFromDump('- id: heluo-iam\n  config: {}\n'), {
    configFrom: undefined,
    authMode: undefined,
    clientId: undefined,
    clientSecretRef: undefined,
    clientAuthMethod: undefined,
    discoveryUrl: undefined,
    managedBaseUrl: undefined,
  });
  assert.throws(() => parseIamConfigFromDump('config: {}'), /没有找到 heluo-iam/);
});

test('启动器用运行期覆盖值，并用统一配置补足认证字段', () => {
  const dump = parseIamConfigFromDump(DUMP);
  assert.deepEqual(mergeIamConfig(dump, UNIFIED), {
    authMode: 'confidential',
    clientId: 'DSH',
    clientSecretRef: 'enterprise-oidc',
    clientAuthMethod: 'client_secret_post',
    discoveryUrl: 'http://127.0.0.1:15599/.well-known/openid-configuration',
    managedBaseUrl: 'http://127.0.0.1:8317/v1',
  });
  assert.equal(mergeIamConfig({ authMode: 'public', clientId: 'client', discoveryUrl: 'http://127.0.0.1:5599/.well-known/openid-configuration' }, undefined).authMode, 'public');
  assert.throws(() => mergeIamConfig(dump, undefined), /没有可识别的 authMode/);
  assert.throws(() => mergeIamConfig({ ...dump, configFrom: undefined }, UNIFIED), /configFrom: unified-file/);
  assert.throws(() => mergeIamConfig({ ...dump, authMode: 'confidential', clientId: undefined }, undefined), /缺少 clientId/);
});

test('Discovery 地址只接受带标准 well-known 后缀的 HTTP 回环模拟形态', () => {
  assert.deepEqual(parseDiscoveryUrl('http://127.0.0.1:15599/.well-known/openid-configuration'), {
    url: 'http://127.0.0.1:15599/.well-known/openid-configuration',
    hostname: '127.0.0.1',
    port: 15599,
    issuer: 'http://127.0.0.1:15599',
  });
  assert.equal(parseDiscoveryUrl('http://iam.forge.test:15599/esc-sso/oidc/.well-known/openid-configuration').issuer, 'http://iam.forge.test:15599');
  for (const bad of [
    'https://127.0.0.1:15599/.well-known/openid-configuration',
    'http://127.0.0.1:15599/.well-known/openid-configuration?x=1',
    'http://127.0.0.1:15599/issuer',
    'http://[::1]:15599/.well-known/openid-configuration',
  ]) assert.throws(() => parseDiscoveryUrl(bad));
  assert.throws(() => parseDiscoveryUrl(withSyntheticCredentials('http://127.0.0.1:15599/.well-known/openid-configuration')), /不能带凭据/);
});

test('网关地址遵循 MOCK_GATEWAY_URL 的 URL 约束，去尾斜杠后输出', () => {
  assert.equal(parseGatewayUrl('https://gateway.example/v1/').hostname, 'gateway.example');
  for (const bad of [
    'ftp://gateway.example/v1',
    'https://gateway.example/v1?key=1',
    'https://gateway.example/v1#frag',
  ]) assert.throws(() => parseGatewayUrl(bad));
  assert.throws(() => parseGatewayUrl(withSyntheticCredentials('https://gateway.example/v1')), /不能带凭据/);
});

test('网关地址已监听时复用用户网关，空闲的 127.0.0.1 地址用内置模拟网关', async () => {
  const listening = async () => true;
  const free = async () => false;
  assert.deepEqual(await resolveGatewayPlan('http://127.0.0.1:8317/v1/', { isListening: listening }), {
    mode: 'user', url: 'http://127.0.0.1:8317/v1',
  });
  assert.deepEqual(await resolveGatewayPlan('http://127.0.0.1:15600/v1/', { isListening: free }), {
    mode: 'builtin', host: '127.0.0.1', port: 15600, prefix: '/v1', url: 'http://127.0.0.1:15600/v1',
  });
  assert.deepEqual(await resolveGatewayPlan('https://gateway.example/v1/', { isListening: listening }), {
    mode: 'user', url: 'https://gateway.example/v1',
  });
  assert.deepEqual(await resolveGatewayPlan(undefined), {
    mode: 'builtin', host: '127.0.0.1', port: 15600, prefix: '/v1', url: 'http://127.0.0.1:15600/v1', unconfigured: true,
  });
  await assert.rejects(resolveGatewayPlan('http://127.0.0.1:15600/', { isListening: free }), /不能作为内置模拟网关前缀/);
});

test('构造 mock 环境时清除旧开关：内置网关与用户网关两套变量互斥，密钥只传给 mock', () => {
  const env = {
    HOME: 'test-home',
    ELECTRON_RUN_AS_NODE: '1',
    MOCK_IAM_PRINT_CONFIG: '1',
    MOCK_GATEWAY_URL: 'https://stale.example/v1',
    MOCK_GATEWAY_HOSTNAME: 'stale.example',
    MOCK_GATEWAY_PORT: '5600',
    MOCK_GATEWAY_PREFIX: '/old',
    MOCK_PRESERVED: 'yes',
    MOCK_IAM_CLIENT_SECRET: 'stale-secret',
  };
  const iam = { authMode: 'confidential', clientId: 'DSH' };
  const discovery = parseDiscoveryUrl('http://127.0.0.1:15599/.well-known/openid-configuration');
  const builtin = { mode: 'builtin', host: '127.0.0.1', port: 15600, prefix: '/v1', url: 'http://127.0.0.1:15600/v1' };
  const builtinEnv = buildMockEnv({ iam, discovery, gateway: builtin, ttlSeconds: 90, secret: 'synthetic-secret', env });
  assert.equal(builtinEnv.MOCK_IAM_PORT, '15599');
  assert.equal(builtinEnv.MOCK_IAM_HOSTNAME, '127.0.0.1');
  assert.equal(builtinEnv.MOCK_IAM_INTERACTIVE, '1');
  assert.equal(builtinEnv.MOCK_IAM_ACCESS_TTL_SECONDS, '90');
  assert.equal(builtinEnv.MOCK_IAM_LOG, '1');
  assert.equal(builtinEnv.MOCK_CLIENT_ID, 'DSH');
  assert.equal(builtinEnv.MOCK_IAM_CLIENT_SECRET, 'synthetic-secret');
  assert.equal(builtinEnv.MOCK_GATEWAY_HOSTNAME, '127.0.0.1');
  assert.equal(builtinEnv.MOCK_GATEWAY_PORT, '15600');
  assert.equal(builtinEnv.MOCK_GATEWAY_PREFIX, '/v1');
  assert.equal(Object.hasOwn(builtinEnv, 'MOCK_GATEWAY_URL'), false);
  assert.equal(Object.hasOwn(builtinEnv, 'ELECTRON_RUN_AS_NODE'), false);
  assert.equal(Object.hasOwn(builtinEnv, 'MOCK_IAM_PRINT_CONFIG'), false);
  assert.equal(builtinEnv.MOCK_PRESERVED, 'yes');
  assert.equal(env.MOCK_GATEWAY_PORT, '5600');

  const user = { mode: 'user', url: 'http://127.0.0.1:8317/v1' };
  const userEnv = buildMockEnv({ iam: { authMode: 'public', clientId: 'DSH' }, discovery, gateway: user, ttlSeconds: 30, secret: 'must-not-leak', env });
  assert.equal(userEnv.MOCK_GATEWAY_URL, 'http://127.0.0.1:8317/v1');
  assert.equal(Object.hasOwn(userEnv, 'MOCK_GATEWAY_HOSTNAME'), false);
  assert.equal(Object.hasOwn(userEnv, 'MOCK_GATEWAY_PORT'), false);
  assert.equal(Object.hasOwn(userEnv, 'MOCK_GATEWAY_PREFIX'), false);
  assert.equal(Object.hasOwn(userEnv, 'MOCK_IAM_CLIENT_SECRET'), false);
  assert.equal(userEnv.MOCK_IAM_ACCESS_TTL_SECONDS, '30');
  assert.throws(() => buildMockEnv({ iam, discovery, gateway: builtin, ttlSeconds: 90, secret: '', env }), /MOCK_IAM_CLIENT_SECRET/);
  const checkEnv = buildMockEnv({ iam, discovery, gateway: builtin, ttlSeconds: 90, secret: '', env, requireSecret: false });
  assert.equal(Object.hasOwn(checkEnv, 'MOCK_IAM_CLIENT_SECRET'), false);
});

test('--check 不因进程列表不可用而失败，正式启动仍拒绝', () => {
  const failingList = () => { throw new Error('无法查询当前 App 进程；未启动任何服务。'); };
  assert.deepEqual(listRunningAppIdsForCheck('/fake/app', { check: true, listIds: failingList }), { ids: [], unavailable: true });
  assert.deepEqual(listRunningAppIdsForCheck('/fake/app', { check: true, listIds: () => ['101'] }), { ids: ['101'], unavailable: false });
  assert.throws(() => listRunningAppIdsForCheck('/fake/app', { check: false, listIds: failingList }), /无法查询当前 App 进程/);
});

test('启动 App 时去掉 Node 模式继承并只设置回环 mock 开关，不把合成密钥带进 App', () => {
  const env = { PATH: '/usr/bin', ELECTRON_RUN_AS_NODE: '1', MOCK_IAM_CLIENT_SECRET: 'synthetic-secret' };
  const appEnv = buildAppEnv(env);
  assert.equal(appEnv.HELUO_DESKTOP_IAM_MOCK, '1');
  assert.equal(Object.hasOwn(appEnv, 'ELECTRON_RUN_AS_NODE'), false);
  assert.equal(Object.hasOwn(appEnv, 'MOCK_IAM_CLIENT_SECRET'), false);
  assert.equal(env.HELUO_DESKTOP_IAM_MOCK, undefined);
});

test('旧 App 进程识别同时匹配主进程与 embedded CLI，不误伤其他命令', () => {
  const executable = '/Applications/heluo-forge-enterprise.app/Contents/MacOS/heluo-forge-enterprise';
  const ps = [
    `  101 ${executable}`,
    `  102 ${executable} /path/embedded-cli.mjs --profile heluo-desktop`,
    `  103 ${executable}-other`,
    `  104 node /path/to/launcher.mjs`,
    '',
  ].join('\n');
  assert.deepEqual(findAppProcessIds(ps, executable), [101, 102]);
});

test('命令行参数有明确默认值，不把非法参数原文带入错误', () => {
  assert.deepEqual(parseCli([]), {
    app: '/Applications/heluo-forge-enterprise.app',
    ttlSeconds: 90,
    subject: undefined,
    email: undefined,
    isolatedHome: false,
    refreshProfile: false,
    quitOldApp: false,
    check: false,
    help: false,
  });
  assert.deepEqual(parseCli(['--app', '/tmp/Test.app', '--ttl-seconds', '30', '--isolated-home', '--refresh-profile', '--quit-old-app', '--check']), {
    app: '/tmp/Test.app',
    ttlSeconds: 30,
    subject: undefined,
    email: undefined,
    isolatedHome: true,
    refreshProfile: true,
    quitOldApp: true,
    check: true,
    help: false,
  });
  assert.throws(() => parseCli(['--refresh-profile']), /--isolated-home/);
  assert.throws(() => parseCli(['--ttl-seconds', '0']), /正整数/);
  assert.throws(() => parseCli(['--ttl-seconds', '86401']), /86400/);
  assert.equal(parseCli(['--subject', '001533']).subject, '001533');
  for (const bad of ['', '   ', '001 533', 'a'.repeat(65)]) {
    assert.throws(() => parseCli(['--subject', bad]), /--subject/);
  }
  assert.throws(() => parseCli(['--client-secret=DO_NOT_ECHO']), (error) => !error.message.includes('DO_NOT_ECHO'));
});

test('隔离 DSH_HOME 在 --check 下严格只读，正常启动按需复制并检测源 profile 更新与 --refresh-profile', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'forge-mock-isolated-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sourceHome = path.join(root, 'source-dsh');
  const mockHome = path.join(root, 'mock-dsh');
  const sourceProfile = path.join(sourceHome, 'profiles', 'heluo-desktop');
  const mockProfile = path.join(mockHome, 'profiles', 'heluo-desktop');
  mkdirSync(path.join(sourceProfile, 'node_modules', 'plugin-target'), { recursive: true });
  writeFileSync(path.join(sourceProfile, '.heluo-enterprise-config.json'), '{"v":1}');
  writeFileSync(path.join(sourceProfile, '.heluo-iam-cli-target.json'), JSON.stringify({ profileDir: sourceProfile }));
  writeFileSync(path.join(sourceProfile, 'node_modules', '.pnpm-workspace-state-v1.json'), JSON.stringify({
    projects: { [sourceProfile]: { dependencies: ['@heluo/forge-enterprise-bundle'] } },
  }));
  writeFileSync(path.join(sourceProfile, 'node_modules', 'plugin-target', 'index.js'), '');
  symlinkSync('plugin-target', path.join(sourceProfile, 'node_modules', 'plugin-link'));
  const env = { HELUO_MOCK_SOURCE_DSH_HOME: sourceHome, HELUO_MOCK_DSH_HOME: mockHome };

  const dry = resolveIsolatedDshHome({ env, check: true, homedir: root });
  assert.equal(dry.effectiveDshHome, sourceHome);
  assert.equal(dry.willCreateProfile, true);
  assert.equal(existsSync(mockProfile), false);

  const created = resolveIsolatedDshHome({ env, check: false, homedir: root });
  assert.equal(created.effectiveDshHome, mockHome);
  assert.equal(created.createdProfile, true);
  assert.equal(readFileSync(path.join(mockProfile, '.heluo-enterprise-config.json'), 'utf8'), '{"v":1}');
  assert.equal(readlinkSync(path.join(mockProfile, 'node_modules', 'plugin-link')), 'plugin-target');
  const state = readFileSync(path.join(mockProfile, 'node_modules', '.pnpm-workspace-state-v1.json'), 'utf8');
  assert.deepEqual(JSON.parse(state).projects, {
    [mockProfile]: { dependencies: ['@heluo/forge-enterprise-bundle'] },
  });
  assert.equal(existsSync(path.join(mockProfile, '.heluo-iam-cli-target.json')), false);
  assert.equal(existsSync(path.join(sourceProfile, '.heluo-iam-cli-target.json')), true);

  writeFileSync(path.join(sourceProfile, '.heluo-enterprise-config.json'), '{"v":2}');
  const future = new Date(Date.now() + 10_000);
  utimesSync(path.join(sourceProfile, '.heluo-enterprise-config.json'), future, future);
  const stale = resolveIsolatedDshHome({ env, check: true, homedir: root });
  assert.equal(stale.staleWarning, true);
  assert.equal(readFileSync(path.join(mockProfile, '.heluo-enterprise-config.json'), 'utf8'), '{"v":1}');

  const dryRefresh = resolveIsolatedDshHome({ env, check: true, refreshProfile: true, homedir: root });
  assert.equal(dryRefresh.willRefreshProfile, true);
  assert.equal(readFileSync(path.join(mockProfile, '.heluo-enterprise-config.json'), 'utf8'), '{"v":1}');

  const refreshed = resolveIsolatedDshHome({ env, check: false, refreshProfile: true, homedir: root });
  assert.equal(refreshed.refreshedProfile, true);
  assert.equal(readFileSync(path.join(mockProfile, '.heluo-enterprise-config.json'), 'utf8'), '{"v":2}');
  assert.equal(readlinkSync(path.join(mockProfile, 'node_modules', 'plugin-link')), 'plugin-target');
  assert.equal(existsSync(path.join(mockProfile, '.heluo-iam-cli-target.json')), false);
});

test('confidential 计划默认从本机凭据库取合成密钥，--subject 覆盖工号且不把密钥传给 App', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'forge-mock-plan-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const profileDir = path.join(root, 'profiles', 'heluo-desktop');
  mkdirSync(profileDir, { recursive: true });
  writeFileSync(path.join(profileDir, '.heluo-enterprise-config.json'), JSON.stringify({
    schema: 'heluo-enterprise-config/1',
    config: { iam: { authMode: 'confidential', clientId: 'DSH', clientSecretRef: 'enterprise-oidc', clientAuthMethod: 'client_secret_post' } },
  }));
  const fakeDsh = path.join(root, 'dump-dsh');
  const dumpPath = path.join(root, 'dump.yml');
  writeFileSync(dumpPath, DUMP);
  writeFileSync(fakeDsh, '#!/bin/sh\ncat "$FAKE_DUMP_FILE"\n');
  chmodSync(fakeDsh, 0o755);
  const env = { ...process.env, DSH_HOME: root, DSH_BIN: fakeDsh, FAKE_DUMP_FILE: dumpPath };
  delete env.MOCK_IAM_CLIENT_SECRET;
  delete env.MOCK_SUBJECT;
  let reads = 0;
  const plan = await createPlan({ ...parseCli(['--subject', '001533']), isolatedHome: false }, env, null, {
    readSecret: async ({ iam }) => {
      reads += 1;
      assert.equal(iam.authMode, 'confidential');
      return 'synthetic-from-store';
    },
  });
  assert.equal(reads, 1);
  assert.equal(plan.secretSource, 'keychain');
  assert.equal(plan.mockEnv.MOCK_IAM_CLIENT_SECRET, 'synthetic-from-store');
  assert.equal(plan.mockEnv.MOCK_SUBJECT, '001533');
  assert.equal(Object.hasOwn(buildAppEnv(plan.mockEnv), 'MOCK_IAM_CLIENT_SECRET'), false);
});

test('readPreprovisionedMockSecret 只接受绑定回环模拟 IAM 且与生效 IAM 配置匹配的凭据', async () => {
  const iam = { authMode: 'confidential', clientId: 'DSH', clientSecretRef: 'enterprise-oidc', clientAuthMethod: 'client_secret_post' };
  const makeBackend = (record) => () => ({
    iamClientSecretRecords: {
      pin: async (key) => (key === 'heluo-forge/iam/record/iam-client-secret/enterprise-oidc' ? { value: JSON.stringify(record) } : null),
    },
  });
  const ok = await readPreprovisionedMockSecret({
    iam,
    homedir: '/tmp/unused',
    openBackend: makeBackend({
      kind: 'grant',
      payload: { value: 'synthetic-keychain-secret', clientId: 'DSH', method: 'client_secret_post', issuer: 'http://127.0.0.1:15599' },
    }),
  });
  assert.equal(ok, 'synthetic-keychain-secret');
  await assert.rejects(readPreprovisionedMockSecret({
    iam,
    homedir: '/tmp/unused',
    openBackend: makeBackend({
      kind: 'grant',
      payload: { value: 'synthetic-keychain-secret', clientId: 'OTHER', method: 'client_secret_post', issuer: 'http://127.0.0.1:15599' },
    }),
  }), /绑定与生效 IAM 配置不一致/);
  await assert.rejects(readPreprovisionedMockSecret({
    iam,
    homedir: '/tmp/unused',
    openBackend: makeBackend({
      kind: 'grant',
      payload: { value: 'synthetic-keychain-secret', clientId: 'DSH', method: 'client_secret_post', issuer: 'https://iam.corp.example' },
    }),
  }), /回环模拟 IAM/);
});

test('等待模拟服务需 Discovery 与 JWKS 都成功且字段完整，并在子进程被信号终止时立即失败', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    if (calls.length === 1) throw new Error('connection refused');
    if (String(url).endsWith('/.well-known/openid-configuration')) return { ok: true, json: async () => ({ issuer: 'http://127.0.0.1:15599', jwks_uri: 'http://127.0.0.1:15599/jwks' }) };
    return { ok: true, json: async () => ({ keys: [] }) };
  };
  const discovery = await waitForMockReady('http://127.0.0.1:15599/.well-known/openid-configuration', { timeoutMs: 2000, fetchImpl });
  assert.equal(discovery.issuer, 'http://127.0.0.1:15599');
  assert.equal(calls.length, 3);
  assert.match(describeMockStartupFailure({ mock: { exitCode: 1, signalCode: null } }), /退出码 1/);
  assert.match(describeMockStartupFailure({ mock: { exitCode: null, signalCode: 'SIGKILL' } }), /被信号终止（SIGKILL）/);
  assert.match(describeMockStartupFailure({ mock: { exitCode: null, signalCode: null }, stoppedSignal: 'SIGINT' }), /停止信号（SIGINT）/);
  assert.equal(describeMockStartupFailure({ mock: { exitCode: null, signalCode: null } }), undefined);
  await assert.rejects(waitForMockReady('http://127.0.0.1:15599/.well-known/openid-configuration', {
    timeoutMs: 1000,
    fetchImpl: async () => { throw new Error('down'); },
    checkFailed: () => describeMockStartupFailure({ mock: { exitCode: null, signalCode: 'SIGTERM' } }),
  }), /被信号终止（SIGTERM）/);
});

test('--quit-old-app 只向目标旧 App 发 SIGTERM 并等待退出，不影响其他进程且超时报错', async (t) => {
  const target = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  const sibling = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  t.after(() => {
    if (target.exitCode === null && target.signalCode === null) target.kill('SIGKILL');
    if (sibling.exitCode === null && sibling.signalCode === null) sibling.kill('SIGKILL');
  });
  const isAlive = (child) => child.exitCode === null && child.signalCode === null;
  await quitOldAppProcesses('/fake/app', [target.pid], {
    timeoutMs: 3000,
    pollMs: 30,
    listIds: () => (isAlive(target) ? [target.pid] : []),
  });
  assert.equal(isAlive(target), false);
  assert.equal(target.signalCode, 'SIGTERM');
  assert.equal(isAlive(sibling), true);

  const sent = [];
  await assert.rejects(
    quitOldAppProcesses('/fake/app', [4242], {
      timeoutMs: 80,
      pollMs: 20,
      listIds: () => [4242],
      killPid: (pid, signal) => { sent.push([pid, signal]); },
    }),
    /旧 App 未在 .*内退出（PID 4242）/
  );
  assert.deepEqual(sent, [[4242, 'SIGTERM']]);
});

test('the installed mock uses the same selected gateway as IAM and keeps explicit profile overrides', { skip: process.platform === 'win32' }, async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'forge-mock-zoned-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'profiles', 'heluo-desktop');
  mkdirSync(dir, { recursive: true });
  const entries = { dev: 'https://dev-dop.corp.example', office: 'https://office-dop.corp.example' };
  const iam = {
    authMode: 'public', clientId: 'desktop', defaultProvider: 'enterprise',
    dev: { managedModels: { baseURL: 'https://dev.corp.example/v1' }, gatewayConsoleUrl: 'https://dev.corp.example/keys' },
    office: { managedModels: { baseURL: 'https://office.corp.example/v1' }, gatewayConsoleUrl: 'https://office.corp.example/keys' },
  };
  writeFileSync(path.join(dir, '.heluo-enterprise-config.json'), JSON.stringify({
    schema: 'heluo-enterprise-config/1', config: { iam }, install: { networkZones: entries },
  }));
  const env = { ...process.env, DSH_HOME: root, DSH_BIN: path.join(root, 'dump'), FAKE_DUMP_FILE: path.join(root, 'row') };
  writeFileSync(env.DSH_BIN, '#!/bin/sh\ncat "$FAKE_DUMP_FILE"\n', { mode: 0o755 });
  writeFileSync(env.FAKE_DUMP_FILE, DUMP.split('    managedModels:')[0]);
  await assert.rejects(loadEffectiveIam({ env }), /安装网络区域/u);
  for (const zone of ['dev', 'office']) {
    writeFileSync(path.join(dir, '.heluo-network-zone.json'), JSON.stringify({ schema: 1, zone, entries, detectedAt: '2026-12-24T00:00:00Z' }));
    assert.equal((await loadEffectiveIam({ env })).managedBaseUrl, iam[zone].managedModels.baseURL);
  }
  writeFileSync(env.FAKE_DUMP_FILE, DUMP);
  assert.equal((await loadEffectiveIam({ env })).managedBaseUrl, 'http://127.0.0.1:8317/v1');
});

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

test('启动器端到端：按临时 profile 启动真实 mock、清理继承冲突变量、等待就绪并随 App 退出释放端口', { skip: process.platform !== 'darwin' }, async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'forge-mock-iam-launcher-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dshHome = path.join(root, 'dsh');
  const profileDir = path.join(dshHome, 'profiles', 'heluo-desktop');
  mkdirSync(profileDir, { recursive: true });
  const iamPort = await freePort();
  const gatewayPort = await freePort();
  writeFileSync(path.join(profileDir, '.heluo-enterprise-config.json'), JSON.stringify({
    schema: 'heluo-enterprise-config/1',
    config: { iam: { authMode: 'confidential', clientId: 'DSH', clientSecretRef: 'enterprise-oidc', clientAuthMethod: 'client_secret_post' } },
  }));
  const dumpFile = path.join(root, 'dump.yml');
  writeFileSync(dumpFile, [
    '- id: heluo-iam',
    '  config:',
    '    configFrom: unified-file',
    '    discoveryUrl: http://127.0.0.1:' + iamPort + '/.well-known/openid-configuration',
    '    managedModels:',
    '      baseURL: http://127.0.0.1:' + gatewayPort + '/v1',
    '- id: heluo-brand',
    '',
  ].join('\n'));
  const fakeDsh = path.join(root, 'fake-dsh');
  writeFileSync(fakeDsh, '#!/bin/sh\ncat "$FAKE_DUMP_FILE"\n');
  chmodSync(fakeDsh, 0o755);
  const fakeApp = path.join(root, 'fake-app');
  writeFileSync(fakeApp, [
    '#!/bin/sh',
    "printf 'fake-app mock=%s electron=%s secret=%s\\n' \"${HELUO_DESKTOP_IAM_MOCK-}\" \"${ELECTRON_RUN_AS_NODE-}\" \"${MOCK_IAM_CLIENT_SECRET-}\"",
    '',
  ].join('\n'));
  chmodSync(fakeApp, 0o755);
  const env = {
    ...process.env,
    HOME: root,
    DSH_HOME: dshHome,
    DSH_BIN: fakeDsh,
    FAKE_DUMP_FILE: dumpFile,
    MOCK_IAM_CLIENT_SECRET: 'synthetic-e2e-secret',
    ELECTRON_RUN_AS_NODE: '1',
    MOCK_GATEWAY_PORT: '1',
    MOCK_GATEWAY_PREFIX: '/stale',
    MOCK_GATEWAY_URL: 'https://stale.invalid/v1',
  };
  const run = spawnSync(process.execPath, [LAUNCHER, '--app', fakeApp], { encoding: 'utf8', env, timeout: 20_000 });
  assert.equal(run.error, undefined);
  assert.equal(run.status, 0, (run.stderr || '') + (run.stdout || ''));
  assert.match(run.stdout, /模拟 IAM 已就绪/);
  assert.equal(run.stdout.includes('模型网关：内置模拟网关 http://127.0.0.1:' + gatewayPort + '/v1'), true);
  assert.match(run.stdout, /fake-app mock=1 electron= secret=\n/);
  assert.match(run.stdout, /App 已退出，本轮已停止模拟 IAM。/);
  assert.equal(run.stderr.includes('synthetic-e2e-secret'), false);
  assert.equal(run.stdout.includes('synthetic-e2e-secret'), false);
  assert.equal(await isListeningPort('127.0.0.1', iamPort), false);
  assert.equal(await isListeningPort('127.0.0.1', gatewayPort), false);
});

test('--check 在 confidential 缺少密钥时只打印计划，不要求密钥也不启动 App', { skip: process.platform !== 'darwin' }, async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'forge-mock-iam-check-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dshHome = path.join(root, 'dsh');
  const profileDir = path.join(dshHome, 'profiles', 'heluo-desktop');
  mkdirSync(profileDir, { recursive: true });
  const iamPort = await freePort();
  const gatewayPort = await freePort();
  writeFileSync(path.join(profileDir, '.heluo-enterprise-config.json'), JSON.stringify({
    schema: 'heluo-enterprise-config/1',
    config: { iam: { authMode: 'confidential', clientId: 'DSH', clientSecretRef: 'enterprise-oidc', clientAuthMethod: 'client_secret_post' } },
  }));
  const dumpFile = path.join(root, 'dump.yml');
  writeFileSync(dumpFile, [
    '- id: heluo-iam',
    '  config:',
    '    configFrom: unified-file',
    '    discoveryUrl: http://127.0.0.1:' + iamPort + '/.well-known/openid-configuration',
    '    managedModels:',
    '      baseURL: http://127.0.0.1:' + gatewayPort + '/v1',
    '- id: heluo-brand',
    '',
  ].join('\n'));
  const fakeDsh = path.join(root, 'fake-dsh');
  writeFileSync(fakeDsh, '#!/bin/sh\ncat "$FAKE_DUMP_FILE"\n');
  chmodSync(fakeDsh, 0o755);
  const marker = path.join(root, 'app-started');
  const fakeApp = path.join(root, 'fake-app');
  writeFileSync(fakeApp, '#!/bin/sh\ntouch "$FAKE_APP_MARKER"\n');
  chmodSync(fakeApp, 0o755);
  const env = {
    ...process.env,
    HOME: root,
    DSH_HOME: dshHome,
    DSH_BIN: fakeDsh,
    FAKE_DUMP_FILE: dumpFile,
    FAKE_APP_MARKER: marker,
  };
  delete env.MOCK_IAM_CLIENT_SECRET;
  const run = spawnSync(process.execPath, [LAUNCHER, '--app', fakeApp, '--check', '--subject', '001533'], { encoding: 'utf8', env, timeout: 20_000 });
  assert.equal(run.error, undefined);
  assert.equal(run.status, 0, (run.stderr || '') + (run.stdout || ''));
  assert.match(run.stdout, /Discovery：http:\/\/127\.0\.0\.1:/);
  assert.match(run.stdout, /模拟身份：001533/);
  assert.match(run.stdout, /客户端密钥：未提供/);
  assert.match(run.stdout, /模拟 IAM 端口：/);
  assert.equal(existsSync(marker), false);
  assert.equal(run.stdout.includes('模拟 IAM 已就绪'), false);
  assert.equal(await isListeningPort('127.0.0.1', iamPort), false);
});

test('--check 自动从统一配置读取 mail.emailDomain 与 --email 覆盖并在计划中打印模拟邮箱', { skip: process.platform !== 'darwin' }, async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'forge-mock-iam-email-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dshHome = path.join(root, 'dsh');
  const profileDir = path.join(dshHome, 'profiles', 'heluo-desktop');
  mkdirSync(profileDir, { recursive: true });
  const iamPort = await freePort();
  const gatewayPort = await freePort();
  writeFileSync(path.join(profileDir, '.heluo-enterprise-config.json'), JSON.stringify({
    schema: 'heluo-enterprise-config/1',
    config: {
      iam: {
        authMode: 'public',
        clientId: 'DSH',
        profileFields: { workNo: 'employeeNumber', email: 'email' },
      },
      mail: {
        webmailUrl: 'https://mail.corp.test',
        emailDomain: 'corp.test',
      },
    },
  }));
  const dumpFile = path.join(root, 'dump.yml');
  writeFileSync(dumpFile, [
    '- id: heluo-iam',
    '  config:',
    '    configFrom: unified-file',
    '    discoveryUrl: http://127.0.0.1:' + iamPort + '/.well-known/openid-configuration',
    '    managedModels:',
    '      baseURL: http://127.0.0.1:' + gatewayPort + '/v1',
    '',
  ].join('\n'));
  const fakeDsh = path.join(root, 'fake-dsh');
  writeFileSync(fakeDsh, '#!/bin/sh\ncat "$FAKE_DUMP_FILE"\n');
  chmodSync(fakeDsh, 0o755);
  const fakeApp = path.join(root, 'fake-app');
  writeFileSync(fakeApp, '#!/bin/sh\nexit 0\n');
  chmodSync(fakeApp, 0o755);
  const env = { ...process.env, HOME: root, DSH_HOME: dshHome, DSH_BIN: fakeDsh, FAKE_DUMP_FILE: dumpFile };
  delete env.MOCK_EMAIL;
  delete env.MOCK_EMAIL_DOMAIN;

  const derived = spawnSync(process.execPath, [LAUNCHER, '--app', fakeApp, '--check', '--subject', '001533'], { encoding: 'utf8', env, timeout: 20_000 });
  assert.equal(derived.status, 0, (derived.stderr || '') + (derived.stdout || ''));
  assert.match(derived.stdout, new RegExp('模拟邮箱：' + ['001533', 'corp\\.test'].join('@')));

  const overrideEmail = ['custom', 'corp.test'].join('@');
  const explicit = spawnSync(process.execPath, [LAUNCHER, '--app', fakeApp, '--check', '--subject', '001533', '--email', overrideEmail], { encoding: 'utf8', env, timeout: 20_000 });
  assert.equal(explicit.status, 0, (explicit.stderr || '') + (explicit.stdout || ''));
  assert.equal(explicit.stdout.includes('模拟邮箱：' + overrideEmail), true);
});
