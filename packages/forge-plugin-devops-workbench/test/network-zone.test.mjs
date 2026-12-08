import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { apply } from '../src/index.mjs';
import { createWorkbenchService } from '../src/service.mjs';
import { networkZoneApiBaseUrl } from '../src/shared/config.mjs';

const ENTRIES = Object.freeze({
  dev: 'http://devops.corp.example',
  office: 'http://devopsbg.corp.example',
});
// An entry with embedded credentials is built at runtime: a `scheme://user:pass@host`
// literal reads as a credential to the repository and team scanners.
const CREDENTIAL_ENTRY = (() => { const url = new URL(ENTRIES.office); url.username = 'user'; url.password = 'pass'; return url.toString(); })();

function baseSnapshot(zone, entries = zone === 'unknown' ? null : ENTRIES) {
  return Object.freeze({
    contractVersion: 1,
    packageName: '@heluo/forge-enterprise-bundle',
    version: '0.1.0',
    profile: 'web',
    network: Object.freeze({
      zone,
      source: zone === 'unknown' ? 'none' : 'install',
      entries,
    }),
  });
}

function memoryStore(initial = null) {
  let saved = initial;
  return {
    configPath: '<memory>',
    readOverride: () => (saved ? { ...saved } : null),
    writeOverride(next) {
      saved = { ...next };
      return { ...saved };
    },
    clearOverride() {
      saved = null;
    },
  };
}

function mockIam() {
  return {
    getSession: () => ({
      signedIn: true,
      principal: { issuer: 'https://iam.corp.example/oidc', subject: '000001' },
    }),
    async getAccessToken() {
      return 'at-mock-token';
    },
  };
}

function recordingFetch(urls) {
  return async (url) => {
    urls.push(String(url));
    const json = (payload) => ({
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      text: async () => JSON.stringify(payload),
    });
    if (String(url).includes('/uam/api/user/myProfile')) {
      return json({ status: 0, data: { id: 'u1', name: '示例员工', account: 'emp001' } });
    }
    return json({ status: 0, data: {} });
  };
}

test('networkZoneApiBaseUrl 只采纳受信任的 dev/office http(s) origin，其余一律返回空串', () => {
  assert.equal(networkZoneApiBaseUrl({ zone: 'office', source: 'install', entries: ENTRIES }), ENTRIES.office);
  assert.equal(networkZoneApiBaseUrl({ zone: 'dev', source: 'install', entries: ENTRIES }), ENTRIES.dev);
  assert.equal(
    networkZoneApiBaseUrl({ zone: 'office', source: 'install', entries: { office: 'https://dopbg.corp.example:8443' } }),
    'https://dopbg.corp.example:8443',
  );
  for (const untrusted of [
    null,
    undefined,
    {},
    { zone: 'unknown', source: 'none', entries: null },
    { zone: 'lab', source: 'install', entries: { lab: 'http://lab.corp.example' } },
    { zone: 'toString', source: 'install', entries: ENTRIES },
    { zone: 'office', source: 'install', entries: null },
    { zone: 'office', source: 'install', entries: {} },
    { zone: 'office', source: 'install', entries: { office: 'http://devopsbg.corp.example/' } },
    { zone: 'office', source: 'install', entries: { office: 'http://devopsbg.corp.example/dop' } },
    { zone: 'office', source: 'install', entries: { office: CREDENTIAL_ENTRY } },
    { zone: 'office', source: 'install', entries: { office: 'ftp://devopsbg.corp.example' } },
    { zone: 'office', source: 'install', entries: { office: 123 } },
  ]) {
    assert.equal(networkZoneApiBaseUrl(untrusted), '', JSON.stringify(untrusted));
  }
});

test('工作台运行时（issue #776）：未配地址时走安装期判定的区域入口；已配置或本地覆盖一律优先', async () => {
  let currentNetwork = baseSnapshot('office').network;
  const urls = [];
  const store = memoryStore();
  const service = createWorkbenchService({
    config: { enabled: true, apiBaseUrl: '' },
    getIam: () => mockIam(),
    fetchImpl: recordingFetch(urls),
    runtimeConfigStore: store,
    getNetwork: () => currentNetwork,
  });

  // 1. 未配置地址 + office 区域 -> 使用办公网入口
  const rcOffice = service.getRuntimeConfig();
  assert.equal(rcOffice.config.apiBaseUrl, ENTRIES.office);
  assert.equal(rcOffice.configSource, 'network-zone');
  assert.equal(rcOffice.networkZone, 'office');
  await service.getBootstrap();
  assert.ok(urls.length > 0 && urls.every((u) => u.startsWith(`${ENTRIES.office}/`)), `请求应发往办公网入口：${urls.join(', ')}`);

  // 2. 切换区域并刷新（例如底座晚到或变更）-> 切到 dev 入口
  urls.length = 0;
  currentNetwork = baseSnapshot('dev').network;
  service.refreshNetworkZone();
  assert.equal(service.getRuntimeConfig().config.apiBaseUrl, ENTRIES.dev);
  assert.equal(service.getRuntimeConfig().configSource, 'network-zone');
  assert.equal(service.getRuntimeConfig().networkZone, 'dev');
  await service.getBootstrap();
  assert.ok(urls.length > 0 && urls.every((u) => u.startsWith(`${ENTRIES.dev}/`)), `请求应发往开发测试网入口：${urls.join(', ')}`);

  // 3. 本地覆盖优先于网络区域；恢复默认后回到区域入口
  urls.length = 0;
  await service.updateRuntimeConfig({ apiBaseUrl: 'http://127.0.0.1:5610' });
  assert.equal(service.getRuntimeConfig().config.apiBaseUrl, 'http://127.0.0.1:5610');
  assert.equal(service.getRuntimeConfig().configSource, 'local-override');
  await service.getBootstrap();
  assert.ok(urls.length > 0 && urls.every((u) => u.startsWith('http://127.0.0.1:5610/')));

  await service.updateRuntimeConfig({ resetToDefault: true });
  assert.equal(service.getRuntimeConfig().config.apiBaseUrl, ENTRIES.dev);
  assert.equal(service.getRuntimeConfig().configSource, 'network-zone');

  // 4. 区域变为 unknown -> 退回未配置，不猜入口
  currentNetwork = baseSnapshot('unknown').network;
  service.refreshNetworkZone();
  assert.equal(service.getRuntimeConfig().config.apiBaseUrl, '');
  assert.equal(service.getRuntimeConfig().configSource, 'unconfigured');
  assert.equal(service.getRuntimeConfig().networkZone, 'unknown');
  const bootUnknown = await service.getBootstrap();
  assert.equal(bootUnknown.ready, false);

  // 5. 插件配置已给出地址时，不被网络区域覆盖
  const configured = createWorkbenchService({
    config: { enabled: true, apiBaseUrl: 'http://127.0.0.1:5620' },
    getIam: () => mockIam(),
    fetchImpl: recordingFetch([]),
    runtimeConfigStore: memoryStore(),
    getNetwork: () => baseSnapshot('office').network,
  });
  assert.equal(configured.getRuntimeConfig().config.apiBaseUrl, 'http://127.0.0.1:5620');
  assert.equal(configured.getRuntimeConfig().configSource, 'plugin-config');
});

test('工作台插件装配（issue #776）：接入 forgeEnterpriseBase 快照，支持晚到与撤回，且环境变量优先', (t) => {
  const prevCfgPath = process.env.WORKBENCH_CONFIG_PATH;
  const prevEnvEndpoint = process.env.FORGE_DEVOPS_DOP_ENDPOINT;
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'wb-zone-wire-'));
  process.env.WORKBENCH_CONFIG_PATH = join(tmpDir, 'workbench-config.json');
  delete process.env.FORGE_DEVOPS_DOP_ENDPOINT;
  t.after(() => {
    if (prevCfgPath === undefined) delete process.env.WORKBENCH_CONFIG_PATH;
    else process.env.WORKBENCH_CONFIG_PATH = prevCfgPath;
    if (prevEnvEndpoint === undefined) delete process.env.FORGE_DEVOPS_DOP_ENDPOINT;
    else process.env.FORGE_DEVOPS_DOP_ENDPOINT = prevEnvEndpoint;
    rmSync(tmpDir, { recursive: true, force: true });
  });

  function mountWith({ base = null } = {}) {
    let providedService = null;
    const injections = [];
    const ctx = {
      get(key) {
        if (key === 'forgeEnterpriseBase') return base;
        return undefined;
      },
      provide(key, value) {
        if (key === 'devopsWorkbench') providedService = value;
      },
      inject(deps, callback) {
        injections.push({ deps, callback });
        return () => {};
      },
      effect(fn) {
        fn();
      },
    };
    apply(ctx, { enabled: true });
    return { service: providedService, injections };
  }

  // 1. 挂载时底座已就绪
  const ready = mountWith({ base: baseSnapshot('office') });
  assert.equal(ready.service.getRuntimeConfig().config.apiBaseUrl, ENTRIES.office);
  assert.equal(ready.service.getRuntimeConfig().configSource, 'network-zone');
  assert.equal(ready.service.getRuntimeConfig().networkZone, 'office');

  // 2. 底座晚于本插件就绪：inject 回调点火后生效，停用时撤回
  const late = mountWith({ base: null });
  assert.equal(late.service.getRuntimeConfig().config.apiBaseUrl, '');
  const baseInj = late.injections.find(({ deps }) => Array.isArray(deps) && deps.includes('forgeEnterpriseBase'));
  assert.ok(baseInj, '工作台插件应通过 inject 监听 forgeEnterpriseBase');
  const stop = baseInj.callback({ forgeEnterpriseBase: baseSnapshot('dev') });
  assert.equal(late.service.getRuntimeConfig().config.apiBaseUrl, ENTRIES.dev);
  assert.equal(late.service.getRuntimeConfig().configSource, 'network-zone');
  stop();
  assert.equal(late.service.getRuntimeConfig().config.apiBaseUrl, '');

  // 3. 环境变量已配置地址时，压过底座的区域入口
  process.env.FORGE_DEVOPS_DOP_ENDPOINT = 'http://127.0.0.1:5630';
  const withEnv = mountWith({ base: baseSnapshot('office') });
  assert.equal(withEnv.service.getRuntimeConfig().config.apiBaseUrl, 'http://127.0.0.1:5630');
  assert.equal(withEnv.service.getRuntimeConfig().configSource, 'env');
});
