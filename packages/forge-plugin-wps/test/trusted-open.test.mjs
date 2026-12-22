/**
 * 壳内登录会话复用（受信打开）的离线契约。
 *
 * 这层钉住三件事：
 *   1. 请求形状与员工包登记使用的插件包名一致，回调地址与默认 `redirectUri` 一致；
 *   2. 任何 `openTrusted` 失败都只回退浏览器路径，不阻断授权，且日志不带 URL/query/错误消息；
 *   3. `/api/forge-docs/login` 把结果以 `openedVia` 交给客户端，登录流程本身不被改写。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolveConfig } from '../src/config.mjs';
import { createDocsApi } from '../src/http.mjs';
import {
  openTrustedAuthorization,
  trustedOpenCodeOf,
  TRUSTED_OPEN_PLUGIN_ID,
  TRUSTED_OPEN_REASON,
} from '../src/trusted-open.mjs';

const START_SITE = 'http://kso.example.com';
const AUTH_URL = `${START_SITE}/openapi/oauth2/auth?client_id=app-1&state=state-secret&scope=kso.file.read`;

test('受信打开登记使用当前包名与默认回调地址', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(TRUSTED_OPEN_PLUGIN_ID, pkg.name);
  assert.equal(TRUSTED_OPEN_PLUGIN_ID, '@heluo/forge-plugin-wps');
  assert.ok(TRUSTED_OPEN_REASON.length > 0 && TRUSTED_OPEN_REASON.length <= 64, 'reason 上限 64 字符');
  const config = resolveConfig({ ksoBaseUrl: START_SITE, appId: 'app-1' });
  assert.equal(config.redirectUri, 'http://127.0.0.1:17890/callback');
});

test('受信打开：请求只带插件包名、授权地址与 reason，日志不落授权 URL 的查询串', async () => {
  const asks = [];
  const events = [];
  const out = await openTrustedAuthorization({
    openTrusted: async (request) => {
      asks.push(request);
      return { opened: true, origin: START_SITE };
    },
    authorizeUrl: AUTH_URL,
    logger: (event, fields) => events.push({ event, fields }),
  });

  assert.deepEqual(out, { openedVia: 'trusted' });
  assert.deepEqual(asks, [{ pluginId: '@heluo/forge-plugin-wps', url: AUTH_URL, reason: TRUSTED_OPEN_REASON }]);
  assert.deepEqual(events, [
    { event: 'docs.login.trusted_opened', fields: { origin: START_SITE } },
  ]);
  assert.equal(JSON.stringify(events).includes('state-secret'), false);
  assert.equal(JSON.stringify(events).includes('/openapi/oauth2/auth'), false);
});

test('受信打开拒绝：一律回退浏览器，仅记录固定错误码', async () => {
  const events = [];
  const out = await openTrustedAuthorization({
    openTrusted: async () => {
      throw Object.assign(new Error(`failed opening ${AUTH_URL}`), { code: 'IAM_TRUSTED_OPEN_NOT_ALLOWED' });
    },
    authorizeUrl: AUTH_URL,
    logger: (event, fields) => events.push({ event, fields }),
  });
  assert.deepEqual(out, { openedVia: 'browser' });
  assert.deepEqual(events, [
    { event: 'docs.login.trusted_open_failed', fields: { code: 'IAM_TRUSTED_OPEN_NOT_ALLOWED' } },
  ]);
  assert.equal(JSON.stringify(events).includes('state-secret'), false);
  assert.equal(JSON.stringify(events).includes('failed opening'), false);
});

test('受信打开异常：未知错误码与同步抛错都归一为固定失败码，不泄漏消息', async () => {
  assert.equal(trustedOpenCodeOf({ code: 'IAM_TRUSTED_OPEN_EVIL' }), 'IAM_TRUSTED_OPEN_FAILED');
  assert.equal(trustedOpenCodeOf(new Error(`boom ${AUTH_URL}`)), 'IAM_TRUSTED_OPEN_FAILED');

  const events = [];
  const out = await openTrustedAuthorization({
    openTrusted: () => {
      throw new Error(`sync boom ${AUTH_URL}`);
    },
    authorizeUrl: AUTH_URL,
    logger: (event, fields) => events.push({ event, fields }),
  });
  assert.deepEqual(out, { openedVia: 'browser' });
  assert.deepEqual(events, [
    { event: 'docs.login.trusted_open_failed', fields: { code: 'IAM_TRUSTED_OPEN_FAILED' } },
  ]);
  assert.equal(JSON.stringify(events).includes('boom'), false);
  assert.equal(JSON.stringify(events).includes('state-secret'), false);
});

test('受信打开返回未打开：按固定错误码回退，保留已知拒绝码', async () => {
  for (const [reply, code] of [
    [{ opened: false, code: 'IAM_TRUSTED_OPEN_PLUGIN_UNKNOWN' }, 'IAM_TRUSTED_OPEN_PLUGIN_UNKNOWN'],
    [{ opened: false }, 'IAM_TRUSTED_OPEN_FAILED'],
    [null, 'IAM_TRUSTED_OPEN_FAILED'],
  ]) {
    const events = [];
    const out = await openTrustedAuthorization({
      openTrusted: async () => reply,
      authorizeUrl: AUTH_URL,
      logger: (event, fields) => events.push({ event, fields }),
    });
    assert.deepEqual(out, { openedVia: 'browser' });
    assert.deepEqual(events, [{ event: 'docs.login.trusted_open_failed', fields: { code } }]);
  }
});

test('旧宿主没有 openTrusted：静默走浏览器路径，不报错也不留失败日志', async () => {
  const events = [];
  for (const openTrusted of [undefined, null, 'not-a-function']) {
    const out = await openTrustedAuthorization({
      openTrusted,
      authorizeUrl: AUTH_URL,
      logger: (event, fields) => events.push({ event, fields }),
    });
    assert.deepEqual(out, { openedVia: 'browser' });
  }
  assert.deepEqual(events, []);
});

/** 最小登录依赖：只回答 /login 所需的 begin；不启动真实回环。 */
function fakeApi(openTrusted, events = []) {
  return createDocsApi({
    config: { ksoBaseUrl: START_SITE, appId: 'app-1' },
    broker: { async status() { return {}; }, async disconnect() {} },
    login: {
      async begin() { return { authorizeUrl: AUTH_URL, port: 17890 }; },
      result: () => null,
      isPending: () => true,
    },
    openTrusted,
    logger: (event, fields) => events.push({ event, fields }),
  });
}

test('/api/forge-docs/login：受信打开成功返回 openedVia=trusted，失败返回 browser', async () => {
  const seen = [];
  const trusted = await fakeApi(async (request) => {
    seen.push(request);
    return { opened: true, origin: START_SITE };
  }).dispatch({ method: 'POST', pathname: '/api/forge-docs/login' });
  assert.equal(trusted.status, 200);
  assert.deepEqual(trusted.body, {
    ok: true,
    value: { authorizeUrl: AUTH_URL, port: 17890, openedVia: 'trusted' },
  });
  assert.deepEqual(seen, [{ pluginId: TRUSTED_OPEN_PLUGIN_ID, url: AUTH_URL, reason: TRUSTED_OPEN_REASON }]);

  const fallback = await fakeApi(async () => {
    throw Object.assign(new Error('unavailable'), { code: 'IAM_TRUSTED_OPEN_UNAVAILABLE' });
  }).dispatch({ method: 'POST', pathname: '/api/forge-docs/login' });
  assert.equal(fallback.status, 200);
  assert.deepEqual(fallback.body, {
    ok: true,
    value: { authorizeUrl: AUTH_URL, port: 17890, openedVia: 'browser' },
  });

  const oldHost = await fakeApi(undefined).dispatch({ method: 'POST', pathname: '/api/forge-docs/login' });
  assert.equal(oldHost.body.value.openedVia, 'browser');
});
