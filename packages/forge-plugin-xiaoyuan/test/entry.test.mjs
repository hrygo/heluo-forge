import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import {
  ENTERPRISE_FIELDS, ENVIRONMENT_TOKEN_REFS, parseEndpoints, validateConfig, validateEnterpriseConfig, validateRow,
} from '../src/config.mjs';
import { apply, inject, resolveConfig } from '../src/index.mjs';
import { createConnectionSettings } from '../src/connection-settings.mjs';
import { API_PATH, createRoutes } from '../src/routes.mjs';
import { createPulsarConnector, probePulsar } from '../src/pulsar.mjs';
import { createBindingApi, probeBinding } from '../src/binding-api.mjs';

test('设置接口仅允许通过 DSH Connection 验证的拥有者', async (t) => {
  let views = 0;
  let mutations = 0;
  const probes = [];
  let revokes = 0;
  const connection = {
    admit({ headers }) {
      if (!headers['x-test-identity']) return { rejection: 401 };
      return { peer: { principal: { kind: headers['x-test-identity'] } } };
    },
  };
  const snapshot = { enabled: true, userId: '000007', botId: '550e8400-e29b-41d4-a716-446655440000' };
  const server = createServer(createRoutes({
    view: () => { views += 1; return snapshot; },
    begin: (workspaceId, userId) => { mutations += 1; return { workspaceId, userId }; },
    revoke: (...args) => {
      assert.deepEqual(args, []);
      revokes += 1;
      return { enabled: true, bound: false };
    },
    chooseWorkspace: (workspaceId) => { mutations += 1; return { workspaceId }; },
    selectEnvironment: (environment) => { mutations += 1; return { environment }; },
    testConnection: (...args) => { probes.push(args); return { binding: { ok: true } }; },
  }, () => connection, assert.fail));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const endpoint = 'http://127.0.0.1:' + server.address().port + API_PATH;
  const intent = { 'x-forge-xiaoyuan-request': '1' };
  const owner = { ...intent, 'x-test-identity': 'owner' };
  assert.equal((await fetch(endpoint, { headers: { 'x-test-identity': 'owner' } })).status, 403);
  assert.equal((await fetch(endpoint, { headers: intent })).status, 401);
  assert.equal((await fetch(endpoint, { headers: { ...intent, 'x-test-identity': 'guest' } })).status, 403);
  assert.equal(views, 0);
  const shown = await fetch(endpoint, { headers: owner });
  assert.equal(shown.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await shown.json(), snapshot);

  const post = (path, body, headers = owner) => fetch(endpoint + path, {
    method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  assert.equal((await post('/workspace', { workspaceId: 123 })).status, 400);
  assert.equal(mutations, 0);
  assert.deepEqual(await (await post('/workspace', { workspaceId: 'workspace-a' })).json(), { workspaceId: 'workspace-a' });
  assert.equal(mutations, 1);

  assert.equal((await post('/test-connection', {}, { ...intent, 'x-test-identity': 'guest' })).status, 403);
  assert.equal((await post('/test-connection', { environment: 'OA' })).status, 400);
  assert.equal((await post('/test-connection', { apiBaseUrl: 'https://bind.corp.example' })).status, 400);
  assert.equal((await post('/environment', { environment: 'OA' }, { ...intent, 'x-test-identity': 'guest' })).status, 403);
  assert.equal((await post('/environment', { environment: 'other' })).status, 400);
  assert.equal((await post('/environment', { environment: 'OA', apiBaseUrl: 'https://bind.corp.example' })).status, 400);
  assert.equal((await post('/connection-settings', {})).status, 404);
  assert.equal((await post('/pulsar-token', {})).status, 404);
  assert.deepEqual(probes, []);
  assert.equal(mutations, 1);
  assert.deepEqual(await (await post('/test-connection', {})).json(), { binding: { ok: true } });
  assert.deepEqual(probes, [[]]);
  assert.equal(mutations, 1);

  const manualBinding = { workspaceId: 'workspace-a', userId: '000007' };
  assert.equal((await post('/bind', manualBinding, { ...intent, 'x-test-identity': 'guest' })).status, 403);
  assert.equal((await post('/bind', { ...manualBinding, userId: 7 })).status, 400);
  assert.equal(mutations, 1);
  assert.deepEqual(await (await post('/bind', manualBinding)).json(), manualBinding);
  assert.equal(mutations, 2);
  assert.deepEqual(await (await post('/environment', { environment: 'OA' })).json(), { environment: 'OA' });
  assert.equal(mutations, 3);

  assert.equal((await post('/revoke', {}, { ...intent, 'x-test-identity': 'guest' })).status, 403);
  assert.equal((await post('/revoke', {}, { 'x-test-identity': 'owner' })).status, 403);
  assert.equal(revokes, 0);
  assert.deepEqual(await (await post('/revoke', { userId: 'other-user', botId: 'other-bot' })).json(),
    { enabled: true, bound: false });
  assert.equal(revokes, 1);
});

test('启用前检验通道地址、部署配置与凭据引用', () => {
  assert.deepEqual(validateConfig({ enabled: false }), { value: { enabled: false } });
  const apiUrl = new URL('http://corp.example');
  apiUrl.username = 'fixture-user';
  apiUrl.password = 'fixture-password';
  const broken = validateConfig({
    enabled: true, apiBaseUrl: apiUrl.href,
    brokerUrl: 'http://corp.example', sdkDirectory: './relative', pulsarTokenRef: 'bad-ref',
  });
  assert.deepEqual(broken.issues.filter((issue) => issue.path).map((issue) => issue.path[0]),
    ['botName', 'apiBaseUrl', 'brokerUrl', 'responseTopic', 'sdkDirectory', 'pulsarTokenRef']);
  assert.ok(!JSON.stringify(broken).includes(apiUrl.password));
  // The row alone may lack the bot's name: the enterprise namespace supplies it. Everything
  // else the row gets wrong is still refused before the namespace is merged.
  // SDK 目录同理：运行时由桌面壳给出。其余写错的地方在合并之前就拒绝。
  const row = (input) => validateRow({ sdkDirectory: resolve('pulsar-sdk'), ...input });
  assert.deepEqual(row({ enabled: true }), { value: { enabled: true, sdkDirectory: resolve('pulsar-sdk') } });
  assert.deepEqual(row({ enabled: true, botName: 'DSH' }), validateConfig({ enabled: true, botName: 'DSH', sdkDirectory: resolve('pulsar-sdk') }));
  assert.deepEqual(row({ enabled: false }).value, { enabled: false });
  assert.deepEqual(row({ enabled: true, brokerUrl: 'http://corp.example' }).issues.map(({ path }) => path), [['botName'], ['brokerUrl'], ['responseTopic']]);
  assert.deepEqual(row({ enabled: true, botName: 'DSH', dev: { apiBaseUrl: 'https://bind.corp.example' } }).issues.map(({ path }) => path), [['dev']]);
  // 旧包写进行里的默认环境不再被读取：行照常加载，这个字段被丢掉。用哪个环境由安装区域决定。
  assert.deepEqual(row({ enabled: true, botName: 'DSH', defaultEnvironment: 'OA' }), { value: { enabled: true, botName: 'DSH', sdkDirectory: resolve('pulsar-sdk') } });
  assert.deepEqual(validateConfig({ enabled: true, botName: 'DSH', sdkDirectory: resolve('pulsar-sdk'), defaultEnvironment: 'UAT' }).value,
    { enabled: true, botName: 'DSH', sdkDirectory: resolve('pulsar-sdk') }, 'a value that is not DEV or OA is dropped the same way');
});

test('两个环境的连接信息和单连接是两种写法，同时出现、连接不完整或把令牌写进配置都拒绝', () => {
  const dev = {
    apiBaseUrl: 'https://bind-dev.corp.example', brokerUrl: 'pulsar://broker-dev.corp.example:6650', pulsarNamespace: 'dev-ns',
  };
  const office = { apiBaseUrl: 'https://bind-oa.corp.example/aim-yai', brokerUrl: 'pulsar+ssl://broker-oa.corp.example', pulsarNamespace: 'aim/office' };
  const full = (input) => validateConfig({ enabled: true, botName: 'DSH', sdkDirectory: resolve('pulsar-sdk'), dev, office, ...input }, resolve('pulsar-sdk'));
  const issuesOf = (input) => full(input).issues?.map(({ path, message }) => path?.join('.') ?? message);
  // 不带租户的命名空间归到 aim 下，带了就照写；配置里只有连接信息。
  const { value } = full({});
  assert.equal(value.dev.pulsarNamespace, 'aim/dev-ns');
  assert.equal(value.office.pulsarNamespace, 'aim/office');
  assert.deepEqual(Object.keys(value.dev).sort(), ['apiBaseUrl', 'brokerUrl', 'pulsarNamespace']);
  assert.deepEqual(issuesOf({ dev: { ...dev, pulsarToken: 'synthetic-token' } }), ['dev']);
  assert.deepEqual(issuesOf({ dev: { apiBaseUrl: dev.apiBaseUrl, brokerUrl: dev.brokerUrl } }), ['dev']);
  assert.deepEqual(issuesOf({ apiBaseUrl: 'https://bind.corp.example' }),
    ['responseTopic', 'State the environments or a single connection, not both']);
  assert.deepEqual(issuesOf({ pulsarTokenRef: 'deployment_ref' }), ['State the environments or a single connection, not both']);
  assert.deepEqual(issuesOf({ prod: dev }), ['Unknown channel configuration field']);
  // 只有一个环境时照常接受；关闭的通道不读连接信息。
  assert.equal(full({ dev: undefined }).value.office.pulsarNamespace, 'aim/office');
  // 环境按网络命名：插件以前把办公网叫 oa，这个名字不再是配置里的键。
  assert.deepEqual(issuesOf({ dev: undefined, office: undefined, oa: office }), ['Unknown channel configuration field']);
  assert.deepEqual(validateConfig({ enabled: false, dev: 'not-a-connection' }), { value: { enabled: false } });
});

test('企业配置的命名空间由出包侧按同一规则校验：只认两个环境与机器人名称', () => {
  assert.deepEqual([...ENTERPRISE_FIELDS], ['dev', 'office', 'botName']);
  const dev = {
    apiBaseUrl: 'https://bind-dev.corp.example', brokerUrl: 'pulsar://broker-dev.corp.example:6650', pulsarNamespace: 'dev-ns',
  };
  const office = { apiBaseUrl: 'https://bind-oa.corp.example', brokerUrl: 'pulsar://broker-oa.corp.example:6650', pulsarNamespace: 'office-ns' };
  assert.deepEqual(validateEnterpriseConfig({}), { value: {} });
  assert.deepEqual(validateEnterpriseConfig({ dev, office, botName: '测试助手' }), { value: {
    dev: { ...dev, pulsarNamespace: 'aim/dev-ns' }, office: { ...office, pulsarNamespace: 'aim/office-ns' }, botName: '测试助手',
  } });
  const pathsOf = (input) => validateEnterpriseConfig(input).issues?.map(({ path }) => path.join('.'));
  for (const pulsarNamespace of ['other/office', 'aim/office/extra', '', 'ns with space']) {
    assert.deepEqual(pathsOf({ office: { ...office, pulsarNamespace } }), ['office'], pulsarNamespace);
  }
  // 出包把这一段原样写进来，所以文档里写什么名字，这里就认什么名字：办公网是 office，不是插件以前的 oa。
  assert.deepEqual(pathsOf({ oa: office }), ['oa']);
  assert.deepEqual(pathsOf({ dev: { ...dev, pulsarToken: 'synthetic-token' } }), ['dev']);
  assert.deepEqual(pathsOf({ dev: { ...dev, apiBaseUrl: 'ftp://bind-dev.corp.example' } }), ['dev']);
  assert.deepEqual(pathsOf({ dev: { ...dev, brokerUrl: 'https://broker-dev.corp.example:6650' } }), ['dev']);
  assert.deepEqual(pathsOf({ token: 'synthetic-token' }), ['token']);
  // 哪个环境在用不由配置说：命名空间里写了默认环境也是不认识的字段。
  assert.deepEqual(pathsOf({ defaultEnvironment: 'OA' }), ['defaultEnvironment']);
  assert.deepEqual(pathsOf({ botName: ' ' }), ['botName']);
  assert.deepEqual(pathsOf({ botName: 'x'.repeat(257) }), ['botName']);
  assert.ok(validateEnterpriseConfig(null).issues.length === 1);
});

const ENTERPRISE = Object.freeze({
  dev: {
    apiBaseUrl: 'https://bind-dev.corp.example', brokerUrl: 'pulsar://broker-dev.corp.example:6650', pulsarNamespace: 'aim/dev',
  },
  office: {
    apiBaseUrl: 'https://bind-oa.corp.example', brokerUrl: 'pulsar+ssl://broker-oa.corp.example:6651', pulsarNamespace: 'aim/office',
  },
  botName: '企业助手',
});
const DEV_TOKEN = 'synthetic-dev-token';
const OA_TOKEN = 'synthetic-oa-token';

test('插件把底座公布的命名空间与原始行配置合并：行里写出的字段优先，宿主交给 apply 的配置不当覆盖层', () => {
  assert.deepEqual(Object.values(ENVIRONMENT_TOKEN_REFS), ['xiaoyuan_dev_pulsar_token', 'xiaoyuan_office_pulsar_token']);
  // The SDK directory is the desktop shell's to provide; it is the same in every case below.
  const sdk = resolve('pulsar-sdk');
  const whole = resolveConfig({ namespace: ENTERPRISE, hostConfig: { enabled: true }, row: { enabled: true, sdkDirectory: sdk } });
  assert.deepEqual(whole.deployment, { profiles: { DEV: ENTERPRISE.dev, OA: ENTERPRISE.office } });
  assert.equal(whole.value.botName, '企业助手');
  // 旧包写进行里的默认环境被丢掉：两个环境都在，用哪个由安装区域决定。
  assert.equal(Object.hasOwn(whole.value, 'defaultEnvironment'), false);

  // 行里写出的字段逐个盖上去：全局字段整体替换，环境里的一个字段盖一个字段。
  const overridden = resolveConfig({ namespace: ENTERPRISE, row: {
    enabled: true, sdkDirectory: sdk, botName: '本机助手', defaultEnvironment: 'OA', dev: { brokerUrl: 'pulsar://local-broker.corp.example:6650' },
  } });
  assert.equal(overridden.value.botName, '本机助手');
  assert.equal(Object.hasOwn(overridden.value, 'defaultEnvironment'), false);
  assert.deepEqual(overridden.value.dev, { apiBaseUrl: ENTERPRISE.dev.apiBaseUrl, brokerUrl: 'pulsar://local-broker.corp.example:6650', pulsarNamespace: 'aim/dev' });
  assert.deepEqual(overridden.value.office, ENTERPRISE.office);
  assert.deepEqual(overridden.deployment.profiles.OA, ENTERPRISE.office);

  // 有 fiber 时只读原始行配置：宿主交给 apply 的那份带着 schema 的默认值，盖上去会让文件的取值失效。
  const fromHostConfig = resolveConfig({ namespace: ENTERPRISE, hostConfig: { enabled: true, botName: '默认名', dev: { apiBaseUrl: 'http://127.0.0.1' } }, row: { enabled: true, sdkDirectory: sdk } });
  assert.equal(fromHostConfig.value.botName, '企业助手');
  assert.equal(fromHostConfig.value.dev.apiBaseUrl, ENTERPRISE.dev.apiBaseUrl);
  // 没有 fiber 的直接嵌入以入参为行配置。
  assert.equal(resolveConfig({ namespace: ENTERPRISE, hostConfig: { enabled: true, sdkDirectory: sdk, botName: '本机助手' } }).value.botName, '本机助手');

  const legacy = { enabled: true, sdkDirectory: sdk, botName: '本机助手', channel: 'app-mini' };
  const restored = resolveConfig({ namespace: ENTERPRISE, hostConfig: validateRow(legacy).value });
  assert.equal(restored.value.legacyStorageScope, 'app-mini');
  assert.ok(!Object.hasOwn(restored.value, 'channel'));
  assert.throws(() => resolveConfig({ namespace: ENTERPRISE, row: { ...legacy, packageName: 'other' } }), { code: 'CONFIG_INVALID' });

  // 底座对象上没有这一段：没有企业配置，不回落到别的来源。
  const plain = resolveConfig({ hostConfig: { enabled: true, sdkDirectory: sdk, botName: 'DSH', responseTopic: 'persistent://test/unit/responses' } });
  assert.equal(plain.value.botName, 'DSH');
  assert.equal(plain.deployment, undefined);
  assert.throws(() => resolveConfig({ hostConfig: { enabled: true, sdkDirectory: sdk } }), { code: 'CONFIG_INVALID' });
  // 配置不成立、行里同时写了环境与单连接，都在启动时拒绝。
  const on = { enabled: true, sdkDirectory: sdk };
  assert.throws(() => resolveConfig({ namespace: { ...ENTERPRISE, office: { apiBaseUrl: 'https://bind-oa.corp.example' } }, row: on }), { code: 'CONFIG_INVALID' });
  // 插件以前把办公网叫 oa：照旧名字写的命名空间在启动时被拒绝，不会被悄悄丢掉。
  assert.throws(() => resolveConfig({ namespace: { ...ENTERPRISE, office: undefined, oa: ENTERPRISE.office }, row: on }), { code: 'CONFIG_INVALID' });
  assert.throws(() => resolveConfig({ namespace: { ...ENTERPRISE, token: DEV_TOKEN }, row: on }), { code: 'CONFIG_INVALID' });
  assert.throws(() => resolveConfig({ namespace: ENTERPRISE, row: { ...on, pulsarTokenRef: 'a_ref' } }), { code: 'CONFIG_INVALID' });
  // 关闭的通道不带环境；令牌的取值不进配置。
  assert.deepEqual(resolveConfig({ namespace: ENTERPRISE, row: { enabled: false } }), { value: { enabled: false }, deployment: undefined });
  assert.equal(JSON.stringify(whole).includes(DEV_TOKEN), false);
});

test('装配时只读配置，不写凭据库；两个令牌在连接时才按引用读', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'xiaoyuan-apply-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.ok(inject.includes('forgeEnterpriseBase') && inject.includes('credentials'));
  const reads = [];
  const writes = [];
  const routes = [];
  const ctx = {
    fiber: { rawConfig: { enabled: true, sdkDirectory: root } },
    forgeEnterpriseBase: { xiaoyuan: ENTERPRISE },
    workspaceRegistry: { get: () => undefined, list: () => [] },
    sessionController: {},
    sessions: {},
    webServer: { register: (route) => { routes.push(route); return () => {}; } },
    effect: (fn) => fn(),
    get(name) {
      if (name === 'profileContext') return { home: root, dir: join(root, 'profile') };
      if (name === 'credentials') return {
        resolve: async (ref) => { reads.push(ref); return { value: ref === ENVIRONMENT_TOKEN_REFS.DEV ? DEV_TOKEN : OA_TOKEN }; },
        set: async (ref) => { writes.push(ref); },
      };
      return undefined;
    },
  };
  await apply(ctx, { enabled: true, botName: '宿主给的默认名' });
  assert.deepEqual(routes.map(({ path }) => path), ['/api/forge-xiaoyuan']);
  assert.deepEqual(reads, [], 'startup does not read a token');
  assert.deepEqual(writes, [], 'startup writes no credential');
  assert.equal(existsSync(join(root, 'profile', 'private-environments.json')), false);
});

test('旧版文件交付配置在加载时丢弃，通道仍可启用', () => {
  const input = { enabled: true, botName: 'DSH', responseTopic: 'persistent://test/unit/responses' };
  const sdk = resolve('pulsar-sdk');
  const expected = { value: { ...input, sdkDirectory: sdk } };
  assert.deepEqual(validateConfig(input, sdk), expected);
  assert.deepEqual(validateConfig({
    ...input, fileDeliveryTarget: 'http', fileUploadBaseUrl: 'http://127.0.0.1:8787/',
  }, sdk), expected);
  assert.deepEqual(validateConfig({ ...input, fileDeliveryTarget: 'cloudDocs' }, sdk), expected);
});

test('部署与设置接口接受单协议的 Pulsar 集群地址，拒绝无效 Broker', () => {
  const apiBaseUrl = 'https://bind.corp.example';
  const cluster = 'pulsar+ssl://broker-a.corp.example,192.0.2.10:16651';
  const single = 'pulsar://broker-a.corp.example:6650/';
  const deployment = { enabled: true, botName: 'DSH', apiBaseUrl, responseTopic: 'persistent://test/unit/responses' };
  for (const brokerUrl of [single, cluster]) {
    assert.deepEqual(parseEndpoints({ apiBaseUrl, brokerUrl }), { apiBaseUrl, brokerUrl });
    assert.equal(validateConfig({ ...deployment, brokerUrl }, resolve('pulsar-sdk')).value.brokerUrl, brokerUrl);
  }
  const brokerWithUserInfo = new URL('pulsar+ssl://broker-b.corp.example:6651');
  brokerWithUserInfo.username = 'fixture-user';
  brokerWithUserInfo.password = 'fixture-password';
  for (const authority of [
    ',broker-b.corp.example:6651', 'broker-a.corp.example:6651,',
    'broker-a.corp.example:6651,,broker-b.corp.example:6651',
    'broker-a.corp.example:6651,broker-b.corp.example:0',
    'broker-a.corp.example:6651,broker-b.corp.example:',
    'broker-a.corp.example:6651,broker-b.corp.example:65536',
    'broker-a.corp.example:6651,[2001:db8::1]:6651',
    'broker-a.corp.example:6651,pulsar://broker-b.corp.example:6650',
    'broker-a.corp.example:6651,' + brokerWithUserInfo.href.slice('pulsar+ssl://'.length),
    'broker-a.corp.example:6651,broker-b.corp.example:6651/topic',
  ]) {
    const brokerUrl = 'pulsar+ssl://' + authority;
    assert.equal(parseEndpoints({ apiBaseUrl, brokerUrl }), undefined);
    assert.deepEqual(validateConfig({ ...deployment, brokerUrl }, resolve('pulsar-sdk')).issues.map((issue) => issue.path), [['brokerUrl']]);
  }
});

test('原有单环境连接保留网关前缀并从回包 Topic 继承租户', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'xiaoyuan-binding-base-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const apiBaseUrl = 'https://bind.corp.example/gateway/aim-yai';
  const brokerUrl = 'pulsar://broker.corp.example:6650';
  await writeFile(join(root, 'connection.json'), JSON.stringify({
    apiBaseUrl: apiBaseUrl + '/', brokerUrl, responseNamespace: 'new-namespace',
  }));
  const settings = createConnectionSettings({
    enabled: true, responseTopic: 'persistent://original-tenant/old-namespace/aim-yai-bot-response',
  }, () => ({ root }));
  assert.deepEqual(settings.active, {
    apiBaseUrl, brokerUrl, responseTopic: 'persistent://original-tenant/new-namespace/aim-yai-bot-response',
  });
  const addressWithUserInfo = new URL(apiBaseUrl);
  addressWithUserInfo.username = 'fixture-user';
  for (const invalid of [apiBaseUrl + '?a=b', apiBaseUrl + '#fragment', addressWithUserInfo.href]) {
    assert.equal(parseEndpoints({ apiBaseUrl: invalid, brokerUrl }), undefined);
  }
});

test('桌面预装 SDK 自动接入，独立安装仍可显式指定路径', () => {
  const input = { enabled: true, botName: 'DSH', responseTopic: 'persistent://aim/dev/aim-yai-bot-response' };
  const bundled = resolve('pulsar-sdk');
  const explicit = resolve('custom-sdk');
  assert.equal(validateConfig(input, bundled).value.sdkDirectory, bundled);
  assert.equal(validateConfig({ ...input, sdkDirectory: explicit }, bundled).value.sdkDirectory, explicit);
});

test('独立插件从包内定位 SDK，并优先使用显式配置和客户端预装的路径', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'xiaoyuan-bundled-sdk-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await cp(new URL('../src/', import.meta.url), join(root, 'src'), { recursive: true });
  const standalone = await import(pathToFileURL(join(root, 'src', 'config.mjs')).href);
  const input = { enabled: true, botName: 'DSH', responseTopic: 'persistent://test/local/response' };
  assert.ok(standalone.validateConfig(input, '').issues.some(({ path }) => path[0] === 'sdkDirectory'));
  const sdk = join(root, 'pulsar-sdk');
  const client = join(sdk, 'node_modules', 'pulsar-client');
  await mkdir(client, { recursive: true });
  await writeFile(join(client, 'package.json'), JSON.stringify({ name: 'pulsar-client', version: '1.18.0' }));
  const desktop = join(root, 'desktop-resources', 'pulsar-sdk');
  const explicit = join(root, 'configured-sdk');
  assert.equal(standalone.validateConfig(input, '').value?.sdkDirectory, await realpath(sdk));
  assert.equal(standalone.validateConfig(input, desktop).value?.sdkDirectory, desktop);
  assert.equal(standalone.validateConfig({ ...input, sdkDirectory: explicit }, desktop).value?.sdkDirectory, explicit);
});

test('旧版保存的 Pulsar Token 仍按 Broker 隔离，部署凭据仍可使用', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'xiaoyuan-pulsar-token-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const instance = { root, botId: 'test-instance' };
  const config = {
    enabled: true, apiBaseUrl: 'https://bind.corp.example', brokerUrl: 'pulsar+ssl://broker.corp.example:6651',
    responseTopic: 'persistent://test/unit/responses',
  };
  const token = 'synthetic-pulsar-first';
  const secret = createHash('sha256').update(JSON.stringify([instance.botId, config.brokerUrl])).digest('hex');
  const tokens = new Map([['heluo_xiaoyuan_pulsar_' + secret, token]]);
  const credentials = { resolve: (ref) => tokens.has(ref) ? { value: tokens.get(ref) } : undefined };
  const settingsFor = (options = config) => createConnectionSettings(options, () => instance, () => credentials);
  assert.equal(await settingsFor().activePulsarToken(), token);
  assert.ok(!JSON.stringify(settingsFor().view()).includes(token));

  await writeFile(join(root, 'connection.json'), JSON.stringify({
    apiBaseUrl: config.apiBaseUrl, brokerUrl: 'pulsar://isolated.corp.example',
  }));
  const deployed = { ...config, pulsarTokenRef: 'deployment_ref' };
  const settings = settingsFor(deployed);
  assert.equal(await settings.activePulsarToken(), undefined);
  let authentication;
  class Client {
    constructor(options) { authentication = options.authentication; }
    async createProducer() { return {}; }
    async subscribe() { return {}; }
    async close() {}
  }
  const connect = createPulsarConnector({
    config: { ...deployed, ...settings.active }, subscription: 'test',
    getCredentials: () => credentials, getLocalToken: settings.activePulsarToken,
    report: assert.fail,
    loadSdk: () => ({ Client, AuthenticationToken: class { constructor({ token }) { this.token = token; } } }),
  });
  await assert.rejects(connect('persistent://test/unit/requests'), { code: 'CREDENTIALS_UNAVAILABLE' });
  tokens.set('deployment_ref', 'synthetic-deployed');
  await (await connect('persistent://test/unit/requests')).close();
  assert.equal(authentication.token, 'synthetic-deployed');
});

test('连通性探测区分绑定接口响应和 Pulsar TCP 可达性', async () => {
  let bindingStatus = 400;
  const requests = [];
  const binding = createServer((request, response) => {
    requests.push({ method: request.method, url: request.url, authorization: request.headers.authorization });
    response.writeHead(bindingStatus, { 'content-type': 'application/json' });
    response.end('{}');
  });
  const broker = createTcpServer((socket) => socket.end());
  const alternate = createTcpServer((socket) => socket.end());
  const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const close = (server) => new Promise((resolve) => server.close(resolve));
  await Promise.all([listen(binding), listen(broker), listen(alternate)]);
  const apiBaseUrl = 'http://127.0.0.1:' + binding.address().port + '/gateway/aim-yai/';
  const brokerUrl = 'pulsar://127.0.0.1:' + broker.address().port;
  const clusterUrl = brokerUrl + ',127.0.0.1:' + alternate.address().port;
  try {
    assert.deepEqual(await Promise.all([probeBinding(apiBaseUrl), probePulsar(brokerUrl)]), [
      { ok: true, httpStatus: 400 }, { ok: true },
    ]);
    bindingStatus = 401;
    assert.deepEqual(await probeBinding(apiBaseUrl), { ok: true, httpStatus: 401 });
    assert.deepEqual(requests, Array(2).fill({
      method: 'GET', url: '/gateway/aim-yai/api/chat/bot/binding/status', authorization: undefined,
    }));
    assert.deepEqual(await probePulsar(clusterUrl), { ok: true, reachable: 2, total: 2 });
    await close(alternate);
    assert.deepEqual(await probePulsar(clusterUrl), { ok: true, reachable: 1, total: 2 });
  } finally {
    await Promise.all([binding, broker, alternate].filter((server) => server.listening).map(close));
  }
  assert.deepEqual(await Promise.all([probeBinding(apiBaseUrl), probePulsar(brokerUrl)]), [{ ok: false }, { ok: false }]);
  assert.deepEqual(await probePulsar(clusterUrl), { ok: false, reachable: 0, total: 2 });
});

test('Pulsar 接线使用专属输入订阅和独立回包 Topic，持久接收后 ACK', async () => {
  const native = [];
  const report = [];
  const packets = [Buffer.from('first'), Buffer.from('retry')];
  const closed = Promise.withResolvers();
  const handled = Promise.withResolvers();
  let count = 0;
  let received = 0;
  class Client {
    constructor(options) { native.push(['client', options]); }
    async createProducer(options) {
      native.push(['producer', options]);
      return { isConnected: () => true, send: (frame) => native.push(['send', frame]) };
    }
    async subscribe(options) {
      native.push(['consumer', options]);
      return {
        isConnected: () => true,
        async receive() {
          const frame = packets[received++];
          if (frame) return { getData: () => frame };
          await closed.promise;
          throw new Error('test connection closed');
        },
        async acknowledge() { native.push(['ack']); },
        negativeAcknowledge() { native.push(['negativeAck']); handled.resolve(); },
      };
    }
    async close() { closed.resolve(); }
  }
  const serviceUrl = 'pulsar+ssl://broker-a.corp.example:6651,broker-b.corp.example:16651';
  const connect = createPulsarConnector({
    config: {
      brokerUrl: serviceUrl,
      responseTopic: 'persistent://test/unit/responses',
      pulsarTokenRef: 'test_broker',
    },
    subscription: 'test-exclusive',
    getCredentials: () => ({
      resolve: (ref) => ref === 'test_broker' ? { value: 'synthetic', source: 'file' } : undefined,
    }),
    report: (error) => report.push(error),
    loadSdk: () => ({ Client, AuthenticationToken: class { constructor({ token }) { assert.equal(token, 'synthetic'); } } }),
  });
  const transport = await connect('persistent://test/unit/requests');
  transport.start(async (bytes) => {
    native.push(['admit', bytes.toString()]);
    count += 1;
    if (count === 2) throw new Error('local durable write failed');
  }, assert.fail);
  await handled.promise;
  assert.deepEqual(native.slice(3).map(([event]) => event), ['admit', 'ack', 'admit', 'negativeAck']);
  assert.equal(native[0][1].tlsAllowInsecureConnection, false);
  assert.equal(native[0][1].tlsValidateHostname, true);
  assert.equal(native[0][1].serviceUrl, serviceUrl);
  assert.equal(native[1][1].topic, 'persistent://test/unit/responses');
  assert.equal(native[2][1].topic, 'persistent://test/unit/requests');
  assert.equal(native[2][1].subscriptionType, 'Exclusive');
  await transport.send(Buffer.from('reply'));
  assert.equal(native.at(-1)[1].data.toString(), 'reply');
  await transport.close();
  assert.equal(report.length, 1);
  assert.equal(transport.ready(), false);
});

test('绑定失败响应区分连接阶段，仅返回受控的 Pulsar 结果及上游状态', async (t) => {
  const secret = 'synthetic-secret-undisclosed';
  const identity = { userId: '000007', botId: 'test-robot' };
  const inputTopic = 'persistent://test/unit/requests';
  const bindingApi = createBindingApi({ apiBaseUrl: 'https://bind.corp.example' }, async () =>
    Response.json({ message: secret }, { status: 503 }));
  let failure;
  let closes = 0;
  const fail = (stage) => {
    if (failure.stage === stage) throw new Error(failure.message);
  };
  class Client {
    constructor() { fail('createClient'); }
    async createProducer() {
      fail('createProducer');
      return { async send() { fail('send'); } };
    }
    async subscribe() { fail('subscribe'); return {}; }
    async close() { closes += 1; }
  }
  const connect = createPulsarConnector({
    config: { brokerUrl: 'pulsar://broker.corp.example:6650', responseTopic: 'persistent://test/unit/responses' },
    subscription: 'test-bind', report: assert.fail, loadSdk: () => ({ Client }),
  });
  const server = createServer(createRoutes({
    async begin() {
      if (failure.stage === 'bindingStatus') return bindingApi.status(identity);
      const transport = await connect(inputTopic);
      try { await transport.send(Buffer.from('synthetic message')); } finally { await transport.close(); }
    },
  }, () => ({ admit: () => ({ peer: { principal: { kind: 'owner' } } }) }), assert.fail));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const endpoint = `http://127.0.0.1:${server.address().port}${API_PATH}/bind`;

  for (const fixture of [
    { stage: 'createClient', message: secret, closes: 0 },
    { stage: 'createProducer', message: 'Failed to create producer: AuthenticationError', result: 'AuthenticationError', closes: 1 },
    { stage: 'subscribe', message: 'Failed to create consumer: ConsumerBusy', result: 'ConsumerBusy', closes: 1 },
    { stage: 'subscribe', message: `Failed to create consumer: ${secret}`, closes: 1 },
    { stage: 'send', message: 'Failed to send message: TimeOut', result: 'TimeOut', closes: 1 },
    { stage: 'bindingStatus', closes: 0, upstreamStatus: 503 },
  ]) {
    failure = fixture;
    closes = 0;
    const response = await fetch(endpoint, {
      method: 'POST', headers: { 'x-forge-xiaoyuan-request': '1', 'content-type': 'application/json' }, body: '{}',
    });
    const raw = await response.text();
    assert.ok(!raw.includes(secret));
    const bindingFailure = fixture.upstreamStatus !== undefined;
    assert.equal(response.status, bindingFailure ? 502 : 503);
    const body = JSON.parse(raw);
    assert.equal(body.code, bindingFailure ? 'BINDING_OFFLINE' : 'BROKER_OFFLINE');
    assert.equal(typeof body.message, 'string');
    assert.deepEqual(body.details, {
      stage: fixture.stage,
      ...(fixture.result && { pulsarResult: fixture.result }),
      ...(bindingFailure && { upstreamStatus: fixture.upstreamStatus }),
    });
    assert.equal(closes, fixture.closes);
  }
});

test('手动 bind 保留生产者原始错误，独立计时同一客户端的元数据复查并限制返回字段', async (t) => {
  const config = { brokerUrl: 'pulsar://a.corp.example:6650,b.corp.example:6650', responseTopic: 'persistent://test/unit/responses' };
  const secret = 'synthetic-undisclosed-token';
  const input = 'persistent://test/unit/private-request';
  let clock = 0;
  t.mock.method(performance, 'now', () => clock);
  let scenario;
  const operations = [];
  class Client {
    constructor(options) {
      operations.push('createClient');
      assert.equal(options.serviceUrl, config.brokerUrl);
      assert.equal(options.authentication?.token, scenario.source === 'none' ? undefined : secret);
      clock += 12;
      if (scenario.stage === 'createClient') throw new Error(secret);
    }
    async createProducer({ topic }) {
      operations.push('createProducer');
      assert.equal(topic, config.responseTopic);
      clock += 5012;
      if (scenario.stage !== 'subscribe') throw new Error('Failed to create producer: ' + scenario.result);
      return {};
    }
    async subscribe() {
      operations.push('subscribe');
      clock += 73;
      throw new Error('Failed to create consumer: ' + scenario.result);
    }
    async getPartitionsForTopic(topic) {
      operations.push('metadata');
      assert.equal(topic, config.responseTopic);
      clock += 37;
      if (scenario.metadataError) throw new Error('Failed to GetPartitionsForTopic: ' + scenario.metadataError);
      return [topic];
    }
    async close() { operations.push('close'); clock += 118; }
  }
  const connect = createPulsarConnector({
    config, subscription: 'private-subscription', report: assert.fail,
    loadSdk: () => ({ Client, AuthenticationToken: class { constructor({ token }) { this.token = token; } } }),
    getLocalToken: () => scenario.source === 'settings' ? secret : undefined,
    getCredentials: () => ({ resolve() { assert.equal(scenario.source, 'deployment'); return { value: secret }; } }),
  });
  const server = createServer(createRoutes({
    begin: () => connect(input, { diagnose: true }),
  }, () => ({ admit: () => ({ peer: { principal: { kind: 'owner' } } }) }), assert.fail));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const endpoint = `http://127.0.0.1:${server.address().port}${API_PATH}/bind`;
  for (scenario of [
    { source: 'settings', result: 'TimeOut' },
    { source: 'deployment', result: 'TimeOut', metadataError: 'TimeOut' },
    { source: 'none', result: 'TimeOut', metadataError: secret },
    { source: 'settings', result: 'AuthorizationError' },
    { source: 'none', stage: 'subscribe', result: 'TimeOut' },
    { source: 'none', stage: 'createClient' },
  ]) {
    operations.length = 0;
    config.pulsarTokenRef = scenario.source === 'none' ? undefined : 'private-credential-ref';
    const response = await fetch(endpoint, { method: 'POST', headers: {
      'x-forge-xiaoyuan-request': '1', 'content-type': 'application/json',
    }, body: '{}' });
    assert.equal(response.status, 503);
    const body = await response.json();
    assert.equal(body.code, 'BROKER_OFFLINE');
    const { failedAt, ...details } = body.details;
    assert.equal(new Date(failedAt).toISOString(), failedAt);
    const stage = scenario.stage ?? 'createProducer';
    const expected = {
      stage,
      tokenSource: scenario.source,
      operationTimeoutMs: 5000, elapsedMs: { createClient: 12, createProducer: 5012, subscribe: 73 }[stage],
    };
    if (scenario.result) expected.pulsarResult = scenario.result;
    if (stage !== 'createClient') expected.lastCompletedStage = stage === 'subscribe' ? 'createProducer' : 'createClient';
    if (stage === 'createProducer' && scenario.result === 'TimeOut') {
      expected.metadataCheck = { ok: !scenario.metadataError, elapsedMs: 37 };
      if (scenario.metadataError === 'TimeOut') expected.metadataCheck.pulsarResult = 'TimeOut';
    }
    assert.deepEqual(details, expected);
    const expectedCalls = ['createClient'];
    if (stage !== 'createClient') {
      expectedCalls.push('createProducer');
      if (expected.metadataCheck) expectedCalls.push('metadata');
      if (stage === 'subscribe') expectedCalls.push('subscribe');
      expectedCalls.push('close');
    }
    assert.deepEqual(operations, expectedCalls);
    for (const privateValue of [secret, input, 'private-subscription', config.pulsarTokenRef, config.brokerUrl, config.responseTopic].filter(Boolean)) {
      assert.ok(!JSON.stringify(body).includes(privateValue));
    }
  }
});

function assertClientBundle(source) {
  assert.deepEqual([...source.matchAll(/^\s*\/\/ §(\d) /gmu)].map((m) => m[1]), ['1', '2', '3', '4']);
  assert.doesNotMatch(source, /\b(?:import\s|localStorage|sessionStorage)\b/u);
  assert.match(source, /async function request\b[\s\S]*?\bfetch\(/u);
  assert.equal([...source.matchAll(/\bfetch\(/gu)].length, 1);
}

function loadClientEntry(code, { confirm, fetchRequest } = {}) {
  let entry;
  runInNewContext(code, {
    window: { confirm, __ModuleLoader__: { load: (input) => { entry = input; } } },
    fetch: fetchRequest,
  });
  return entry;
}

test('浏览器为单 bundle，唯一请求入口和客端状态所有权守卫有反例', async () => {
  const code = await readFile(new URL('../client.js', import.meta.url), 'utf8');
  assertClientBundle(code);
  assert.throws(() => assertClientBundle(code + '\nlocalStorage.setItem("draft", "old");'));
  assert.throws(() => assertClientBundle(code + '\nfetch("/unexpected");'));
  const entry = loadClientEntry(code);
  assert.equal(entry.id, '@heluo/forge-plugin-xiaoyuan');
  const required = [];
  const { apply } = entry.factory((id) => { required.push(id); return {}; });
  const registrations = [];
  apply({
    effect: (fn) => fn(),
    locale: { bind: () => (key) => key, register: () => () => {} },
    slots: {
      inject: (slot, fn) => {
        fn();
        assert.equal(registrations.at(-1).name, slot);
      },
      register: (registration) => { registrations.push(registration); },
    },
  });
  assert.deepEqual(required, ['react', '@deepseek-ai/dsh-client-ui-primitives']);
  assert.deepEqual(registrations.map(({ name, id }) => [name, id]), [
    ['settings.section', 'xiaoyuan'], ['settings.section.icon', 'xiaoyuan'],
  ]);
  assert.equal(registrations[0].order, 55);
});

function findElement(tree, type, label) {
  if (!tree?.children) return;
  if (typeof type === 'function' ? type(tree) : tree.type === type && (!label || tree.children.includes(label))) return tree;
  for (const child of tree.children) {
    const match = findElement(child, type, label);
    if (match) return match;
  }
}

test('设置页中英文标题和分组一致，等待重启时仅显示连接设置', async () => {
  const code = await readFile(new URL('../client.js', import.meta.url), 'utf8');
  const { settings, labels } = clientSettingsViews(code);
  assert.deepEqual(Object.keys(labels.zh).sort(), Object.keys(labels.en).sort());
  for (const locale of ['zh', 'en']) {
    const { title, connection, phone, loading } = labels[locale];
    const connectionSettings = { environment: 'OA', configured: true };
    const waiting = settings(undefined, { locale });
    assert.ok(findElement(waiting, 'h2', title));
    assert.equal(findElement(waiting, 'div').props['aria-label'], loading);
    for (const restartRequired of [false, true]) {
      const tree = settings({ enabled: true, connectionSettings: { ...connectionSettings, restartRequired } }, { locale });
      assert.ok(findElement(tree, 'h2', title));
      assert.ok(findElement(tree, 'h3', connection));
      assert.equal(Boolean(findElement(tree, 'h3', phone)), !restartRequired);
    }
  }
});

function clientSettingsViews(code, options) {
  let states;
  let setters;
  const lifetime = new AbortController();
  const react = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: () => [states.shift(), setters.shift() ?? (() => {})],
    useRef: (current) => ({ current: current ?? lifetime }),
    useEffect: () => {},
  };
  let Settings;
  let labels;
  const primitives = { Button: 'button', Input: 'input', Menu: 'menu', StateDot: 'state-dot', IconChevronDownOutlineRegular: 'svg' };
  loadClientEntry(code, options).factory((id) => id === 'react' ? react : primitives).apply({
    effect: (fn) => fn(),
    locale: {
      bind: () => (key) => key,
      register: (_, messages) => { labels = messages; },
    },
    slots: {
      inject: (_, fn) => fn(),
      register: ({ name }, component) => { if (name === 'settings.section') Settings = component; },
    },
  });
  return {
    labels,
    settings(view, { locale = 'zh', manualId, busy = false, confirmRevoke = false, setConfirmRevoke } = {}) {
      states = [view, undefined, busy, manualId, undefined, confirmRevoke];
      setters = [undefined, undefined, undefined, undefined, undefined, setConfirmRevoke];
      return Settings({ t: (key) => labels[locale][key], getWorkspaceHint: () => undefined });
    },
    connection(tree, checks, { testing = false, setTesting } = {}) {
      const form = findElement(tree, (node) => node.props?.settings);
      states = [checks, testing];
      setters = [undefined, setTesting];
      return form.type(form.props);
    },
    menu(tree, id) {
      const choice = findElement(tree, (node) => node.props?.id === id);
      states = [false];
      setters = [];
      return choice?.type(choice.props);
    },
  };
}

test('绑定服务探测成功只显示可达，异常响应显示 HTTP 状态码', async () => {
  const code = await readFile(new URL('../client.js', import.meta.url), 'utf8');
  const views = clientSettingsViews(code);
  const connectionSettings = {
    configured: true, environment: 'DEV',
  };
  function renderProbeResult(binding, locale = 'zh', pulsar = { ok: true }) {
    const form = views.settings({ enabled: true, connectionSettings }, { locale });
    const tree = views.connection(form, { environment: 'DEV', binding, pulsar });
    const status = tree.children.find((child) => child?.props?.role === 'status');
    return status.children[0].children.map(({ children: [service, outcome] }) => {
      const [dot, ...message] = outcome.children;
      assert.equal(dot.type, 'state-dot');
      const probe = service.children[0] === views.labels[locale].bindingService ? binding : pulsar;
      assert.equal(dot.props.state, probe.ok ? 'done' : 'error');
      return [service.children[0], message.filter(Boolean).join('')];
    });
  }

  assert.deepEqual(renderProbeResult({ ok: true, httpStatus: 400 }), [['绑定服务', '可达'], ['Pulsar TCP 端口', '可达']]);
  assert.deepEqual(renderProbeResult({ ok: true, httpStatus: 400 }, 'en'), [['Binding service', 'Reachable'], ['Pulsar TCP port', 'Reachable']]);
  assert.deepEqual(renderProbeResult({ ok: false, httpStatus: 401 }), [['绑定服务', '响应异常 · HTTP 401'], ['Pulsar TCP 端口', '可达']]);
  assert.deepEqual(renderProbeResult({ ok: false }, 'zh', { ok: false }), [['绑定服务', '不可达'], ['Pulsar TCP 端口', '不可达']]);
  assert.deepEqual(renderProbeResult({ ok: true }, 'zh', { ok: false }), [['绑定服务', '可达'], ['Pulsar TCP 端口', '不可达']]);
  assert.deepEqual(renderProbeResult({ ok: true, httpStatus: 400 }, 'zh', { ok: true, reachable: 1, total: 2 }),
    [['绑定服务', '可达'], ['Pulsar TCP 端口', '可达 · 1/2']]);
});

test('设置页只读展示当前网络并测试当前连接', async () => {
  const code = await readFile(new URL('../client.js', import.meta.url), 'utf8');
  const requests = [];
  const views = clientSettingsViews(code, { fetchRequest: async (url, init) => {
    requests.push({ url, body: JSON.parse(init.body) });
    return Response.json({ binding: { ok: true }, pulsar: { ok: true } });
  } });
  for (const [environment, title] of [['DEV', '开发网'], ['OA', '办公网'], [null, '未判定']]) {
    const connectionSettings = { environment, configured: environment !== null };
    const form = views.settings({ enabled: true, connectionSettings });
    const fields = views.connection(form);
    const [label, controls] = fields.children[0].children;
    assert.equal(label.children[0], '当前网络');
    assert.equal(controls.children[0].children[0], title);
    assert.equal(views.menu(fields, 'forge-xiaoyuan-environment'), undefined);
    assert.equal(controls.children[1].props.disabled, environment === null);
    assert.doesNotMatch(JSON.stringify(fields), /"type":"(?:input|select)"|绑定服务地址|Pulsar 地址|Pulsar 命名空间|Pulsar Token/u);
  }
  const form = views.settings({ enabled: true, connectionSettings: { environment: 'OA', configured: true } });
  const testingStates = [];
  const fields = views.connection(form, {
    environment: 'DEV', binding: { ok: true }, pulsar: { ok: true },
  }, { setTesting: (value) => testingStates.push(value) });
  assert.ok(fields.children.every((child) => child?.children?.[0]?.type !== 'ul'));
  const testConnection = fields.children[0].children[1].children[1].props.onClick();
  assert.deepEqual(testingStates, [true]);
  const testing = views.connection(form, undefined, { testing: true });
  const testingButton = testing.children[0].children[1].children[1];
  assert.equal(testingButton.props.disabled, true);
  assert.equal(testingButton.children[0], '测试中…');
  await testConnection;
  assert.deepEqual(testingStates, [true, false]);
  assert.deepEqual(requests, [{ url: API_PATH + '/test-connection', body: {} }]);
});

test('区域未判定时设置页可切换环境并测试待生效的连接', async () => {
  const code = await readFile(new URL('../client.js', import.meta.url), 'utf8');
  const requests = [];
  const views = clientSettingsViews(code, { fetchRequest: async (url, init) => {
    requests.push({ url, body: JSON.parse(init.body) });
    return Response.json({ binding: { ok: true }, pulsar: { ok: true } });
  } });
  const connectionSettings = { environment: 'OA', configured: true, environments: ['DEV', 'OA'], restartRequired: false };
  const view = { enabled: true, connectionSettings };
  const fields = views.connection(views.settings(view));
  const [label] = fields.children[0].children;
  const menu = views.menu(fields, 'forge-xiaoyuan-environment');
  assert.equal(label.children[0], '连接环境');
  assert.equal(label.props.htmlFor, menu.props.anchor.props.id);
  assert.equal(menu.type, 'menu');
  assert.equal(menu.props.selectedId, 'OA');
  assert.deepEqual(Array.from(menu.props.items, ({ id, label }) => [id, label]), [['DEV', '开发网'], ['OA', '办公网']]);
  const locked = views.menu(views.connection(views.settings(view), undefined, { testing: true }), label.props.htmlFor);
  assert.equal(locked.props.anchor.props.disabled, true);
  locked.props.onSelect('DEV');
  menu.props.onSelect('OA');
  assert.deepEqual(requests, []);
  menu.props.onSelect('DEV');

  const pending = views.settings({
    ...view, connectionSettings: { ...connectionSettings, environment: 'DEV', restartRequired: true },
  });
  assert.doesNotMatch(JSON.stringify(pending), /绑定状态/u);
  const pendingFields = views.connection(pending, { environment: 'OA', binding: { ok: true }, pulsar: { ok: true } });
  assert.match(JSON.stringify(pendingFields), /重启 DSH 后切换环境/u);
  assert.doesNotMatch(JSON.stringify(pendingFields), /绑定服务/u);
  const testButton = pendingFields.children[0].children[1].children[1];
  assert.equal(testButton.props.disabled, false);
  await testButton.props.onClick();
  assert.deepEqual(requests, [
    { url: API_PATH + '/environment', body: { environment: 'DEV' } },
    { url: API_PATH + '/test-connection', body: {} },
  ]);
});

test('工作区菜单保留当前选项，扫码期间只提供取消，在线后提供解绑', async () => {
  const code = await readFile(new URL('../client.js', import.meta.url), 'utf8');
  const requests = [];
  const views = clientSettingsViews(code, { fetchRequest: async (url, init) => {
    requests.push({ url, body: JSON.parse(init.body) });
    return Response.json({ enabled: true });
  } });
  const view = {
    enabled: true, workspaceId: 'a', botName: '企业助手',
    workspaces: [{ id: 'a', title: '项目工作区' }, { id: 'b', title: '设计工作区' }],
  };
  const tree = views.settings(view);
  const workspace = views.menu(tree, findElement(tree, 'label', '工作区').props.htmlFor);
  assert.equal(workspace.props.selectedId, 'a');
  assert.equal(workspace.props.anchor.props.title, '项目工作区');
  workspace.props.onSelect('b');
  const connect = findElement(views.settings({ ...view, workspaceId: 'b' }), 'button', '连接手机');
  assert.equal(connect.props.variant, 'primary');
  await connect.props.onClick();
  const pairing = views.settings({ ...view, pairing: { image: 'test-qr' } });
  assert.equal(findElement(pairing, 'img').props.src, 'test-qr');
  assert.ok(findElement(pairing, 'span', '等待扫码确认'));
  assert.equal(findElement(pairing, 'button', '连接手机'), undefined);
  findElement(pairing, 'button', '取消扫码').props.onClick();
  assert.deepEqual(requests, [
    { url: API_PATH + '/workspace', body: { workspaceId: 'b' } },
    { url: API_PATH + '/bind', body: { workspaceId: 'b' } },
    { url: API_PATH + '/cancel-pairing', body: {} },
  ]);
  const online = views.settings({ ...view, bound: true, online: true });
  assert.equal(findElement(online, 'state-dot').props.state, 'done');
  assert.equal(findElement(online, 'button', '解绑').props.variant, 'outline');
  assert.equal(findElement(online, 'img'), undefined);
  const blocked = views.settings({ ...view, bound: true, code: 'OUTCOME_UNKNOWN' });
  assert.equal(findElement(blocked, 'button', '重新连接').props.disabled, true);
  assert.ok(findElement(blocked, 'button', '核对上次任务'));
});

test('设置页按 Host 准入结果展示手填工号，填写后才能取码', async () => {
  const code = await readFile(new URL('../client.js', import.meta.url), 'utf8');
  const { settings } = clientSettingsViews(code);
  const view = {
    enabled: true,
    workspaces: [{ id: 'workspace-a', title: 'A' }],
    workspaceId: 'workspace-a',
  };
  const manual = { ...view, manualUserIdAllowed: true };
  const field = (tree) => findElement(tree, 'label', '工号（userId）');
  const connect = (tree) => findElement(tree, 'button', '连接手机');

  assert.equal(field(settings(manual)).children[1].props.value, '');
  assert.equal(connect(settings(manual)).props.disabled, true);
  const filled = settings(manual, { manualId: '000007' });
  assert.equal(field(filled).children[1].props.value, '000007');
  assert.equal(connect(filled).props.disabled, false);
  assert.equal(field(settings({ ...view, code: 'SIGN_IN_REQUIRED', manualUserIdAllowed: false })), undefined);
  assert.equal(field(settings({ ...manual, bound: true })), undefined);
});

test('设置页以统一的用户标识标签显示绑定值', async () => {
  const code = await readFile(new URL('../client.js', import.meta.url), 'utf8');
  const { settings } = clientSettingsViews(code);
  const identities = [
    { userId: '000007', userIdSource: 'workNo' },
    { userId: '0007.smith', userIdSource: 'username' },
    { userId: '000008' },
  ];
  for (const identity of identities) {
    for (const [locale, label] of [['zh', '用户标识（userId）'], ['en', 'User ID (userId)']]) {
      const tree = settings({ enabled: true, botId: 'bot', ...identity }, { locale });
      const fields = findElement(tree, 'dl');
      assert.equal(fields.children[0].children[0], label);
      assert.equal(fields.children[1].children[0].children[0], identity.userId);
    }
  }
});

test('设置页只在已绑定时展示解绑，确认后调用同源 Host 接口', async () => {
  const code = await readFile(new URL('../client.js', import.meta.url), 'utf8');
  const requests = [];
  const confirmTransitions = [];
  const { settings } = clientSettingsViews(code, {
    fetchRequest: async (url, init) => {
      requests.push({ url, method: init.method, intent: init.headers['x-forge-xiaoyuan-request'], body: JSON.parse(init.body) });
      return Response.json({ enabled: true, bound: false });
    },
  });
  const findUnpair = (tree, label = '解绑') => findElement(tree, 'button', label);
  const bound = { enabled: true, bound: true, online: true };
  assert.equal(findUnpair(settings({ ...bound, bound: false })), undefined);
  assert.ok(findUnpair(settings(bound, { locale: 'en' }), 'Unpair'));
  assert.equal(findUnpair(settings(bound, { busy: true })).props.disabled, true);
  const rowButton = findUnpair(settings(bound, { setConfirmRevoke: (next) => confirmTransitions.push(next) }));
  rowButton.props.onClick();
  assert.deepEqual(confirmTransitions, [true]);
  assert.deepEqual(requests, []);

  const dialogTree = settings(bound, { confirmRevoke: true, setConfirmRevoke: (next) => confirmTransitions.push(next) });
  const dialog = findElement(dialogTree, (node) => node.props?.role === 'dialog' && node.props?.['aria-modal'] === 'true');
  assert.ok(dialog, '解绑确认须渲染无障碍模态对话框');
  const cancelBtn = findElement(dialog, 'button', '取消扫码');
  assert.ok(cancelBtn);
  cancelBtn.props.onClick();
  assert.deepEqual(confirmTransitions, [true, false]);
  assert.deepEqual(requests, []);

  const confirmBtn = findElement(dialog, 'button', '解绑');
  assert.ok(confirmBtn);
  await confirmBtn.props.onClick();
  assert.deepEqual(requests, [{ url: API_PATH + '/revoke', method: 'POST', intent: '1', body: {} }]);
  assert.deepEqual(confirmTransitions, [true, false, false]);
});

function assertHostAssembly(source, units) {
  assert.doesNotMatch(source, /\b(?:let|var)\s/u);
  assert.doesNotMatch(source, /\.(?:accept|restore|running|finish|sent)\s*\(/u);
  for (const implementation of units) {
    assert.doesNotMatch(implementation, /from\s+['"]\.\/(?:channel|tasks|store|pulsar|dsh-runtime|interactions|service)\.mjs['"]/u);
  }
}

test('Host 装配层只注入端口，状态轴越权或横向导入时守卫失败', async () => {
  const load = (file) => readFile(new URL('../src/' + file + '.mjs', import.meta.url), 'utf8');
  const assembly = await load('service');
  const modules = await Promise.all(['channel', 'tasks', 'store', 'pulsar', 'dsh-runtime', 'interactions'].map(load));
  assertHostAssembly(assembly, modules);
  assert.throws(() => assertHostAssembly(assembly + '\nstore.finish(request, reply);', modules));
  assert.throws(() => assertHostAssembly(assembly, [...modules, "import { openStore } from './store.mjs';"]));
});
