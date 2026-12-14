import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  Config,
  DEFAULT_EKB_CONFIG,
  DEFAULTS,
  isLoopbackUrl,
  PLACEHOLDER_API_BASE_URL,
  resolveEnvConfig,
  validateConfig,
} from '../src/shared/config.mjs';
import {
  DEFAULT_PREFERENCES,
  DEFAULT_VISIBLE_DOMAINS,
  DOMAIN_KEYS,
  LEGACY_DOMAIN_ALIASES,
  ROLE_PRESETS,
  createPreferencesStore,
  validatePreferencesPatch,
} from '../src/shared/preferences.mjs';
import { createRuntimeConfigStore } from '../src/shared/runtime-config.mjs';
import { createSessionRuntime } from '../src/shared/session-runtime.mjs';

test('config: undefined / null / {} normalize to DEFAULTS (empty apiBaseUrl, pure iam) and carry corp.example placeholder', () => {
  assert.equal(PLACEHOLDER_API_BASE_URL, 'https://dop.corp.example');
  assert.equal(DEFAULTS.apiBaseUrl, '');
  assert.equal(DEFAULTS.authMode, 'iam');

  for (const input of [undefined, null, {}]) {
    const out = Config['~standard'].validate(input);
    assert.ok('value' in out);
    assert.deepEqual(out.value, DEFAULTS);
  }
});

test('config: normalizes trailing slash and enforces pure iam authentication', () => {
  const iamCfg = validateConfig({
    enabled: true,
    apiBaseUrl: 'https://dop.corp.example/gateway///',
    authMode: 'iam',
    requestTimeoutMs: 15000,
  });
  assert.equal(iamCfg.apiBaseUrl, 'https://dop.corp.example/gateway');
  assert.equal(iamCfg.authMode, 'iam');
  assert.equal(iamCfg.requestTimeoutMs, 15000);
});

test('config: rejects credential mode, credentialRef, mock switches, squad fields, plaintext tokens and unknown keys', () => {
  const forbiddenPayloads = [
    { authMode: 'credential' },
    { authMode: 'mock' },
    { credentialRef: 'WORKBENCH_DOP_TOKEN' },
    { allowMock: true },
    { mock: true },
    { mockMode: 'local' },
    { squadId: 'team-1' },
    { activeSquadId: 'team-1' },
    { token: 'plain-secret' },
    { unknownKey: 123 },
  ];
  for (const payload of forbiddenPayloads) {
    const res = Config['~standard'].validate(payload);
    assert.ok('issues' in res, `expected issues for ${JSON.stringify(payload)}`);
    assert.throws(() => validateConfig(payload), TypeError);
  }
});

test('config: rejects unsafe schemes, userinfo, query/hash, and out-of-range timeout', () => {
  assert.ok('issues' in Config['~standard'].validate({ apiBaseUrl: 'javascript:alert(1)' }));
  assert.ok('issues' in Config['~standard'].validate({ apiBaseUrl: 'file:///tmp/x' }));
  const urlWithUserInfo = ['https://', 'demo-user', ':', 'demo-val', '@corp.example'].join('');
  assert.ok('issues' in Config['~standard'].validate({ apiBaseUrl: urlWithUserInfo }));
  assert.ok('issues' in Config['~standard'].validate({ apiBaseUrl: 'https://corp.example?a=1' }));
  assert.ok('issues' in Config['~standard'].validate({ requestTimeoutMs: 500 }));
  assert.ok('issues' in Config['~standard'].validate({ requestTimeoutMs: 60001 }));
  assert.ok('issues' in Config['~standard'].validate({ requestTimeoutMs: 1000.5 }));
});

test('resolveEnvConfig reuses FORGE_DEVOPS_DOP_ENDPOINT and FORGE_DEVOPS_TIMEOUT_MS and ignores invalid values', () => {
  const valid = resolveEnvConfig({
    FORGE_DEVOPS_DOP_ENDPOINT: 'https://dop.corp.example/',
    FORGE_DEVOPS_TIMEOUT_MS: '15000',
  });
  assert.equal(valid.apiBaseUrl, 'https://dop.corp.example');
  assert.equal(valid.matchedEnvKey, 'FORGE_DEVOPS_DOP_ENDPOINT');
  assert.equal(valid.requestTimeoutMs, 15000);
  assert.deepEqual(valid.matchedEnvKeys, ['FORGE_DEVOPS_DOP_ENDPOINT', 'FORGE_DEVOPS_TIMEOUT_MS']);

  const invalid = resolveEnvConfig({
    FORGE_DEVOPS_DOP_ENDPOINT: 'javascript:alert(1)',
    FORGE_DEVOPS_TIMEOUT_MS: '999999',
  });
  assert.equal(invalid.apiBaseUrl, '');
  assert.equal(invalid.requestTimeoutMs, undefined);
  assert.deepEqual(invalid.invalidEnvKeys, ['FORGE_DEVOPS_DOP_ENDPOINT', 'FORGE_DEVOPS_TIMEOUT_MS']);
});

test('runtime-config: persists only apiBaseUrl and requestTimeoutMs and strips credentialRef/token/squadId', (t) => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'wb-rt-cfg-'));
  const filePath = join(tmpDir, 'workbench-config.json');
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }));

  const store = createRuntimeConfigStore({ filePath });
  assert.equal(store.readOverride(), null);

  const saved = store.writeOverride({
    apiBaseUrl: 'http://127.0.0.1:5610///',
    requestTimeoutMs: 12000,
    authMode: 'credential',
    credentialRef: 'WORKBENCH_DOP_TOKEN',
    token: 'should-be-stripped',
    squadId: 'should-be-stripped',
  });
  assert.equal(saved.apiBaseUrl, 'http://127.0.0.1:5610');
  assert.equal(saved.requestTimeoutMs, 12000);
  assert.equal('credentialRef' in saved, false);
  assert.equal('authMode' in saved, false);
  assert.equal(existsSync(filePath), true);

  const rawText = readFileSync(filePath, 'utf8');
  assert.equal(rawText.includes('should-be-stripped'), false);
  assert.equal(rawText.includes('credentialRef'), false);
  assert.equal(rawText.includes('token'), false);
  assert.equal(rawText.includes('squadId'), false);

  const loaded = store.readOverride();
  assert.deepEqual(loaded, saved);

  store.clearOverride();
  assert.equal(existsSync(filePath), false);
  assert.equal(store.readOverride(), null);
});

test('isLoopbackUrl distinguishes loopback endpoints from enterprise domains', () => {
  assert.equal(isLoopbackUrl('http://127.0.0.1:5610'), true);
  assert.equal(isLoopbackUrl('http://localhost:5610/api'), true);
  assert.equal(isLoopbackUrl('http://[::1]:5610'), true);
  assert.equal(isLoopbackUrl('https://corp.example'), false);
  assert.equal(isLoopbackUrl(''), false);
  assert.equal(isLoopbackUrl('not-a-url'), false);
});

test('config & resolveEnvConfig support optional EKB config, built-in functional DEFAULT_EKB_CONFIG, and 3-layer merge', () => {
  assert.deepEqual(Object.keys(DEFAULTS), ['enabled', 'apiBaseUrl', 'authMode', 'requestTimeoutMs']);
  assert.equal(DEFAULT_EKB_CONFIG.tenantId, '741322260231425739');
  assert.equal(DEFAULT_EKB_CONFIG.appId, 'AIH');
  assert.deepEqual([...DEFAULT_EKB_CONFIG.requirementKbIds], ['782631951489780631']);
  assert.deepEqual([...DEFAULT_EKB_CONFIG.architectureKbIds], ['794513712233657097']);
  assert.equal(DEFAULT_EKB_CONFIG.ipPort, '127.0.0.1:80');
  assert.equal(DEFAULT_EKB_CONFIG.minScore, 0.35);
  assert.equal(DEFAULT_EKB_CONFIG.userId, '');

  const validEkb = validateConfig({
    enabled: true,
    apiBaseUrl: 'https://dop.corp.example',
    ekb: {
      tenantId: '700000000000000100',
      appId: 'AIH-MOCK',
      userId: 'svc-mock',
      requirementKbIds: ['700000000000000101'],
      architectureKbIds: ['700000000000000102'],
      ipPort: '127.0.0.1:80',
      minScore: 0.4,
    },
  });
  assert.equal(validEkb.ekb.tenantId, '700000000000000100');
  assert.deepEqual([...validEkb.ekb.requirementKbIds], ['700000000000000101']);
  assert.equal(validEkb.ekb.minScore, 0.4);

  // 局部配置仅传部分字段时，未传字段保持空/undefined，不得提前填充默认值掩盖下层覆写
  const partialCfg = validateConfig({
    enabled: true,
    apiBaseUrl: 'https://dop.corp.example',
    ekb: { userId: 'override-user' },
  });
  assert.equal(partialCfg.ekb.userId, 'override-user');
  assert.equal(partialCfg.ekb.ipPort, '');
  assert.equal(partialCfg.ekb.minScore, undefined);

  assert.throws(() => validateConfig({ ekb: { requirementKbIds: ['700000000000000100-700000000000000101'] } }), TypeError);
  assert.throws(() => validateConfig({ ekb: { tenantId: '*' } }), TypeError);
  assert.throws(() => validateConfig({ ekb: { secretKey: 'leaked' } }), TypeError);
  assert.throws(() => validateConfig({ ekb: { minScore: 1.5 } }), TypeError);

  const envParsed = resolveEnvConfig({
    FORGE_DEVOPS_DOP_ENDPOINT: 'https://dop.corp.example',
    HELUO_EKB_TENANT_ID: '700000000000000100',
    HELUO_EKB_APP_ID: 'AIH-MOCK',
    HELUO_EKB_USER_ID: 'svc-mock',
    HELUO_EKB_REQ_KB_ID: '700000000000000101,700000000000000103',
    HELUO_EKB_ARCH_KB_ID: '700000000000000102',
    HELUO_EKB_IP_PORT: '127.0.0.1:8080',
    HELUO_EKB_MIN_SCORE: '0.5',
  });
  assert.equal(envParsed.ekb.tenantId, '700000000000000100');
  assert.deepEqual([...envParsed.ekb.requirementKbIds], ['700000000000000101', '700000000000000103']);
  assert.deepEqual([...envParsed.ekb.architectureKbIds], ['700000000000000102']);
  assert.equal(envParsed.ekb.minScore, 0.5);

  const partialEnv = resolveEnvConfig({
    FORGE_DEVOPS_DOP_ENDPOINT: 'https://dop.corp.example',
    HELUO_EKB_MIN_SCORE: '0.6',
  });
  assert.equal(partialEnv.ekb.minScore, 0.6);
  assert.equal(partialEnv.ekb.ipPort, '');

  const emptyEnv = resolveEnvConfig({ FORGE_DEVOPS_DOP_ENDPOINT: 'https://dop.corp.example' });
  assert.equal(emptyEnv.ekb, null);

  // 三层合并验证：plugin ekb > env ekb > DEFAULT_EKB_CONFIG，并验证 IAM userId 推导
  const rtDefault = createSessionRuntime({
    baseConfig: { enabled: true, apiBaseUrl: 'https://dop.corp.example', authMode: 'iam' },
    envConfig: emptyEnv,
    getIam: () => ({
      getSession: () => ({ signedIn: true, principal: { subject: 'sub-001', loginCode: 'demo-user' } }),
      getAccessToken: async () => 'tok',
    }),
  });
  assert.deepEqual(rtDefault.ekbConfig, DEFAULT_EKB_CONFIG);
  assert.equal(rtDefault.resolveEkbUserId(), 'demo-user');
  rtDefault.dispose();

  const rtMerged = createSessionRuntime({
    baseConfig: {
      enabled: true,
      apiBaseUrl: 'https://dop.corp.example',
      authMode: 'iam',
      ekb: { userId: 'plugin-user' },
    },
    envConfig: partialEnv,
    getIam: () => ({
      getSession: () => ({ signedIn: true, principal: { subject: 'sub-001' } }),
      getAccessToken: async () => 'tok',
    }),
  });
  assert.equal(rtMerged.ekbConfig.tenantId, DEFAULT_EKB_CONFIG.tenantId);
  assert.equal(rtMerged.ekbConfig.appId, DEFAULT_EKB_CONFIG.appId);
  assert.equal(rtMerged.ekbConfig.ipPort, DEFAULT_EKB_CONFIG.ipPort);
  assert.equal(rtMerged.ekbConfig.minScore, 0.6);
  assert.equal(rtMerged.ekbConfig.userId, 'plugin-user');
  assert.equal(rtMerged.resolveEkbUserId(), 'plugin-user');
  rtMerged.dispose();
});

test('workbench domain preferences expose requirement/dev/delivery/insight by default while keeping 6-domain schema, legacy efficiency migration, and preset store upgrade', async () => {
  assert.deepEqual([...DOMAIN_KEYS], ['requirement', 'project', 'dev', 'test', 'delivery', 'insight']);
  assert.equal(LEGACY_DOMAIN_ALIASES.efficiency, 'insight');
  assert.deepEqual([...DEFAULT_VISIBLE_DOMAINS], ['requirement', 'dev', 'delivery', 'insight']);
  assert.deepEqual([...DEFAULT_PREFERENCES.visibleDomains], ['requirement', 'dev', 'delivery', 'insight']);
  assert.deepEqual([...DEFAULT_PREFERENCES.domainOrder], ['requirement', 'project', 'dev', 'test', 'delivery', 'insight']);

  for (const presetKey of ['biz_mgr', 'req_mgr', 'dev_owner', 'tech_lead']) {
    assert.deepEqual(
      ROLE_PRESETS[presetKey].visibleDomains,
      ['requirement', 'dev', 'delivery', 'insight'],
      `${presetKey} 默认展示需求、研发、交付、洞察四域`,
    );
    assert.equal(ROLE_PRESETS[presetKey].domainOrder.length, 6, `${presetKey} 保留 6 域排序兼容全周期扩展`);
  }

  // 向后兼容读取历史 5 域偏好：efficiency 静默映射为 insight，并自动去重且补齐新域 delivery
  const legacyLoaded = validatePreferencesPatch({
    rolePreset: 'custom',
    visibleDomains: ['requirement', 'efficiency', 'insight'],
    domainOrder: ['dev', 'requirement', 'project', 'test', 'efficiency'],
  });
  assert.deepEqual(legacyLoaded.visibleDomains, ['requirement', 'insight']);
  assert.deepEqual(legacyLoaded.domainOrder, ['dev', 'requirement', 'project', 'test', 'insight', 'delivery']);

  // 对已经含旧域名的 base 仅更新 activeTeamId 时，同样完成平滑归一化
  const patchedTeamOnly = validatePreferencesPatch({ activeTeamId: 'team-01' }, {
    rolePreset: 'custom',
    visibleDomains: ['requirement', 'efficiency'],
    domainOrder: ['requirement', 'project', 'dev', 'efficiency', 'test'],
    activeTeamId: '',
  });
  assert.deepEqual(patchedTeamOnly.visibleDomains, ['requirement', 'insight']);
  assert.deepEqual(patchedTeamOnly.domainOrder, ['requirement', 'project', 'dev', 'insight', 'test', 'delivery']);
  assert.equal(patchedTeamOnly.activeTeamId, 'team-01');

  assert.throws(() => validatePreferencesPatch({ visibleDomains: ['requirement', 'unknown'] }), /未定义标识/);

  const switchedToPreset = validatePreferencesPatch({ rolePreset: 'dev_owner' }, legacyLoaded);
  assert.deepEqual(switchedToPreset.visibleDomains, ['requirement', 'dev', 'delivery', 'insight']);

  // 持久化存储读取：早期单域收敛期保存的内置预设自动升级至最新 4 域，custom 手工选择原样保留
  const persisted = new Map([
    ['user-preset', { rolePreset: 'req_mgr', visibleDomains: ['requirement'], activeTeamId: 'team-01' }],
    ['user-custom', { rolePreset: 'custom', visibleDomains: ['requirement'], activeTeamId: 'team-02' }],
  ]);
  const store = createPreferencesStore({
    storage: {
      get: async (k) => persisted.get(k) ?? null,
      set: async (k, val) => { persisted.set(k, val); },
    },
  });
  const upgradedPreset = await store.get('user-preset');
  assert.deepEqual(upgradedPreset.visibleDomains, ['requirement', 'dev', 'delivery', 'insight']);
  assert.equal(upgradedPreset.activeTeamId, 'team-01');

  const preservedCustom = await store.get('user-custom');
  assert.deepEqual(preservedCustom.visibleDomains, ['requirement']);
  assert.equal(preservedCustom.activeTeamId, 'team-02');
});
