import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  Config,
  DEFAULTS,
  isLoopbackUrl,
  PLACEHOLDER_API_BASE_URL,
  resolveEnvConfig,
  validateConfig,
} from '../src/shared/config.mjs';
import {
  deriveBgVariantUrl,
  deriveEndpointCandidates,
  isAuthorizedAuthTarget,
  raceEndpoint200,
} from '../src/shared/endpoint-resolver.mjs';
import { createRuntimeConfigStore } from '../src/shared/runtime-config.mjs';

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

test('resolveEnvConfig prefers HELUO_DOP_BASE_URL, falls back to FORGE_DEVOPS_DOP_ENDPOINT, reuses FORGE_DEVOPS_TIMEOUT_MS, and ignores invalid values', () => {
  const primary = resolveEnvConfig({
    HELUO_DOP_BASE_URL: 'https://devops.corp.example/',
    FORGE_DEVOPS_DOP_ENDPOINT: 'https://legacy.corp.example/',
    FORGE_DEVOPS_TIMEOUT_MS: '15000',
  });
  assert.equal(primary.apiBaseUrl, 'https://devops.corp.example');
  assert.equal(primary.matchedEnvKey, 'HELUO_DOP_BASE_URL');
  assert.equal(primary.requestTimeoutMs, 15000);
  assert.deepEqual(primary.matchedEnvKeys, ['HELUO_DOP_BASE_URL', 'FORGE_DEVOPS_TIMEOUT_MS']);

  const fallback = resolveEnvConfig({
    FORGE_DEVOPS_DOP_ENDPOINT: 'https://dop.corp.example/',
    FORGE_DEVOPS_TIMEOUT_MS: '12000',
  });
  assert.equal(fallback.apiBaseUrl, 'https://dop.corp.example');
  assert.equal(fallback.matchedEnvKey, 'FORGE_DEVOPS_DOP_ENDPOINT');
  assert.equal(fallback.requestTimeoutMs, 12000);
  assert.deepEqual(fallback.matchedEnvKeys, ['FORGE_DEVOPS_DOP_ENDPOINT', 'FORGE_DEVOPS_TIMEOUT_MS']);

  const invalid = resolveEnvConfig({
    HELUO_DOP_BASE_URL: 'javascript:alert(1)',
    FORGE_DEVOPS_TIMEOUT_MS: '999999',
  });
  assert.equal(invalid.apiBaseUrl, '');
  assert.equal(invalid.requestTimeoutMs, undefined);
  assert.deepEqual(invalid.invalidEnvKeys, ['HELUO_DOP_BASE_URL', 'FORGE_DEVOPS_TIMEOUT_MS']);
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

test('endpoint-resolver: derives +bg only within enterprise parent domain and enforces authorized auth target gate', async () => {
  assert.equal(deriveBgVariantUrl('https://devops.corp.example'), 'https://devopsbg.corp.example');
  assert.equal(deriveBgVariantUrl('https://devops.corp.example:8443/gw/'), 'https://devopsbg.corp.example:8443/gw');
  assert.equal(deriveBgVariantUrl('https://devops.org.com.cn'), 'https://devopsbg.org.com.cn');
  assert.equal(deriveBgVariantUrl('https://devopsbg.corp.example'), '');
  // 禁止对两段域名（如 corp.example）或公共二级后缀顶域（如 org.com.cn）派生，避免改变注册父域
  assert.equal(deriveBgVariantUrl('https://corp.example'), '');
  assert.equal(deriveBgVariantUrl('https://org.com.cn'), '');
  assert.equal(deriveBgVariantUrl('https://example.co.uk'), '');
  assert.equal(deriveBgVariantUrl('http://127.0.0.1:5610'), '');
  assert.equal(deriveBgVariantUrl('http://localhost:5610'), '');
  assert.equal(deriveBgVariantUrl('http://[::1]:5610'), '');

  assert.deepEqual(
    deriveEndpointCandidates('https://devops.corp.example'),
    ['https://devops.corp.example', 'https://devopsbg.corp.example'],
  );
  assert.deepEqual(deriveEndpointCandidates('https://corp.example'), ['https://corp.example']);
  assert.deepEqual(deriveEndpointCandidates('http://127.0.0.1:5610'), ['http://127.0.0.1:5610']);

  // 精确来源授权门禁校验
  assert.equal(isAuthorizedAuthTarget('https://corp.example', 'https://corpbg.example'), false);
  assert.equal(isAuthorizedAuthTarget('https://devops.corp.example', 'https://evil.corp.example'), false);
  assert.equal(isAuthorizedAuthTarget('https://devops.corp.example', 'http://devopsbg.corp.example'), false);
  assert.equal(isAuthorizedAuthTarget('https://devops.corp.example', 'https://devopsbg.corp.example'), true);
  assert.equal(
    isAuthorizedAuthTarget('https://devops.corp.example', 'https://devopsbg.corp.example', {
      allowedOrigins: ['https://devops.corp.example'],
    }),
    false,
  );

  // 未授权候选在 allowedOrigins 收紧策略下即使先返回 200 也禁止胜出
  const blockedRes = await raceEndpoint200(
    ['https://devops.corp.example', 'https://devopsbg.corp.example'],
    {
      allowedOrigins: ['https://devops.corp.example'],
      fetchImpl: async (url) => (
        url.startsWith('https://devopsbg.corp.example/')
          ? { status: 200, body: null }
          : { status: 503, body: null }
      ),
    },
  );
  assert.equal(blockedRes.matched, false);
  assert.equal(blockedRes.resolvedUrl, 'https://devops.corp.example');

  // 竞速 200：devops.corp.example 不通/挂起，devopsbg.corp.example 先返回 200 -> 立即选定 bg 并取消前者
  let abortedUrls = [];
  const resBg = await raceEndpoint200(
    ['https://devops.corp.example', 'https://devopsbg.corp.example'],
    {
      fetchImpl: (url, init) => {
        if (url.startsWith('https://devops.corp.example/')) {
          return new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              abortedUrls.push(url);
              const e = new Error('aborted');
              e.name = 'AbortError';
              reject(e);
            }, { once: true });
          });
        }
        return Promise.resolve({ status: 200, body: null });
      },
      timeoutMs: 3000,
    },
  );
  assert.equal(resBg.matched, true);
  assert.equal(resBg.resolvedUrl, 'https://devopsbg.corp.example');
  assert.deepEqual(abortedUrls, ['https://devops.corp.example/']);

  // 全部返回非 200 或异常时安全回落原始地址且 matched=false
  const resNone = await raceEndpoint200(
    ['https://devops.corp.example', 'https://devopsbg.corp.example'],
    {
      fetchImpl: async () => ({ status: 503, body: null }),
    },
  );
  assert.equal(resNone.matched, false);
  assert.equal(resNone.resolvedUrl, 'https://devops.corp.example');
});
