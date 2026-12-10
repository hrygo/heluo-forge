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

/** 准入对象 `forgeEnterpriseBase` 的 `network` 字段：`entry` 是当前区域的入口（公布前已校验），未判定时各项为空。 */
function networkZone(zone, entries = zone === null ? null : ENTRIES) {
  return Object.freeze({
    zone,
    source: zone === null ? 'none' : 'install',
    entries,
    entry: zone === null ? null : entries[zone],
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

test('networkZoneApiBaseUrl 读底座公布并校验过的当前区域入口；没有入口时返回空串，不猜、不补默认值', () => {
  assert.equal(networkZoneApiBaseUrl(networkZone('office')), ENTRIES.office);
  assert.equal(networkZoneApiBaseUrl(networkZone('dev')), ENTRIES.dev);
  assert.equal(
    networkZoneApiBaseUrl(networkZone('office', { office: 'https://dopbg.corp.example:8443' })),
    'https://dopbg.corp.example:8443',
  );
  // 入口的合法性由底座在公布前校验一次（见 forge-enterprise-bundle 的用例）；这里只看有没有入口。
  for (const withoutEntry of [
    null,
    undefined,
    {},
    networkZone(null),
    { zone: 'office', source: 'install', entries: ENTRIES, entry: null },
    { zone: 'office', source: 'install', entries: ENTRIES, entry: 123 },
    { zone: 'office', source: 'install', entries: ENTRIES, entry: { toString: () => ENTRIES.office } },
  ]) {
    assert.equal(networkZoneApiBaseUrl(withoutEntry), '', JSON.stringify(withoutEntry));
  }
});

test('工作台运行时（issue #776）：未配地址时走安装期判定的区域入口；已配置或本地覆盖一律优先', async () => {
  let currentNetwork = networkZone('office');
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
  currentNetwork = networkZone('dev');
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

  // 4. 区域未判定（zone null）-> 退回未配置，不猜入口
  currentNetwork = networkZone(null);
  service.refreshNetworkZone();
  assert.equal(service.getRuntimeConfig().config.apiBaseUrl, '');
  assert.equal(service.getRuntimeConfig().configSource, 'unconfigured');
  assert.equal(service.getRuntimeConfig().networkZone, null);
  const bootUnknown = await service.getBootstrap();
  assert.equal(bootUnknown.ready, false);

  // 5. 插件配置已给出地址时，不被网络区域覆盖
  const configured = createWorkbenchService({
    config: { enabled: true, apiBaseUrl: 'http://127.0.0.1:5620' },
    getIam: () => mockIam(),
    fetchImpl: recordingFetch([]),
    runtimeConfigStore: memoryStore(),
    getNetwork: () => networkZone('office'),
  });
  assert.equal(configured.getRuntimeConfig().config.apiBaseUrl, 'http://127.0.0.1:5620');
  assert.equal(configured.getRuntimeConfig().configSource, 'plugin-config');
});

test('工作台插件装配（issue #776）：读取底座对象 forgeEnterpriseBase 的 network 字段，支持晚到与撤回，且环境变量优先', (t) => {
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

  function mountWith({ network = null } = {}) {
    let providedService = null;
    const injections = [];
    const ctx = {
      get(key) {
        if (key === 'forgeEnterpriseBase') return network === null ? undefined : { network };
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
  const ready = mountWith({ network: networkZone('office') });
  assert.equal(ready.service.getRuntimeConfig().config.apiBaseUrl, ENTRIES.office);
  assert.equal(ready.service.getRuntimeConfig().configSource, 'network-zone');
  assert.equal(ready.service.getRuntimeConfig().networkZone, 'office');

  // 2. 底座晚于本插件就绪：inject 回调点火后生效，停用时撤回
  const late = mountWith({ network: null });
  assert.equal(late.service.getRuntimeConfig().config.apiBaseUrl, '');
  const zoneInj = late.injections.find(({ deps }) => Array.isArray(deps) && deps.includes('forgeEnterpriseBase'));
  assert.ok(zoneInj, '工作台插件应通过 inject 监听底座对象');
  const stop = zoneInj.callback({ forgeEnterpriseBase: { network: networkZone('dev') } });
  assert.equal(late.service.getRuntimeConfig().config.apiBaseUrl, ENTRIES.dev);
  assert.equal(late.service.getRuntimeConfig().configSource, 'network-zone');
  stop();
  assert.equal(late.service.getRuntimeConfig().config.apiBaseUrl, '');

  // 3. 环境变量已配置地址时，压过区域入口
  process.env.FORGE_DEVOPS_DOP_ENDPOINT = 'http://127.0.0.1:5630';
  const withEnv = mountWith({ network: networkZone('office') });
  assert.equal(withEnv.service.getRuntimeConfig().config.apiBaseUrl, 'http://127.0.0.1:5630');
  assert.equal(withEnv.service.getRuntimeConfig().configSource, 'env');
});
