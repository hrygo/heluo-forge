/**
 * 授权跳转链接的**逐参数**断言。
 *
 * 这一层此前没有用例，代价是：实现里把路径写成了通用的 `/oauth2/authorize`、
 * scope 用空格拼，两个错误都只在浏览器里表现为"授权页打不开/授权失败"，
 * 单测、`--dump-config`、日志全都看不出来。内网实测前必须由用例钉住。
 *
 * 依据（两处一致）：
 *   - 私有化：`{配置域名}/openapi/oauth2/auth`——《wps 开放平台调用流程》"构造授权跳转链接"
 *   - 公网：`https://openapi.wps.cn/oauth2/auth`——官方《用户授权流程》
 *   - scope「多个需使用英文逗号分隔，如：kso.doclib.readwrite,kso.drive.read」
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';

import { createLoginFlow, AUTHORIZE_PATH, SCOPE_SEPARATOR } from '../src/login.mjs';
import { resolveConfig } from '../src/config.mjs';

/** 拿一个当前空闲的端口：先绑 0 让内核分配，再关掉（后续立刻被登录流占用）。 */
async function freePort() {
  const srv = createServer();
  await new Promise((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', resolve);
  });
  const { port } = srv.address();
  await new Promise((resolve) => srv.close(resolve));
  return port;
}

async function buildFlow(overrides = {}) {
  const port = await freePort();
  const config = resolveConfig({
    ksoBaseUrl: 'http://kso.example.com',
    appId: 'AKtest',
    loopbackPort: port,
    redirectUri: `http://127.0.0.1:${port}/callback`,
    ...overrides,
  });
  const flow = createLoginFlow({
    config,
    oauth: { exchange: async () => ({}) },
    broker: { saveGrant: async () => {}, patchIdentity: async () => {} },
    kso: { whoami: async () => ({}) },
  });
  return { flow, config, port };
}

test('授权路径是 oauth2/auth，不是通用 OAuth 的 authorize', () => {
  assert.equal(AUTHORIZE_PATH, '/openapi/oauth2/auth');
});

test('授权链接：路径、client_id、response_type、redirect_uri、state 逐项正确', async () => {
  const { flow, config, port } = await buildFlow();
  try {
    const { authorizeUrl } = await flow.begin();
    const url = new URL(authorizeUrl);

    assert.equal(url.origin, 'http://kso.example.com');
    assert.equal(url.pathname, '/openapi/oauth2/auth');
    assert.equal(url.searchParams.get('client_id'), 'AKtest');
    assert.equal(url.searchParams.get('response_type'), 'code');
    // redirect_uri 必须与后台登记值逐字符一致；URLSearchParams 会做 encode，解码后应还原。
    assert.equal(url.searchParams.get('redirect_uri'), `http://127.0.0.1:${port}/callback`);
    // state 是防伪造用的，32 字节随机 → 64 位十六进制。
    assert.match(url.searchParams.get('state') ?? '', /^[0-9a-f]{64}$/u);
    assert.equal(config.loopbackPort, port);
  } finally {
    flow.stop();
  }
});

test('scope 用英文逗号拼接，不是空格', async () => {
  const { flow } = await buildFlow({
    scopes: ['kso.user_base.read', 'kso.drive.read', 'kso.file.read', 'kso.file.search'],
  });
  try {
    const { authorizeUrl } = await flow.begin();
    const scope = new URL(authorizeUrl).searchParams.get('scope');

    assert.equal(SCOPE_SEPARATOR, ',');
    assert.equal(scope, 'kso.user_base.read,kso.drive.read,kso.file.read,kso.file.search');
    // 授权 URI 里保留原始逗号：部分私有化网关会按原始查询串切 scope，看到 %2C 会报 invalid_scope。
    assert.equal(authorizeUrl.includes('%2C'), false);
    assert.match(authorizeUrl, /[?&]scope=kso\.user_base\.read,kso\.drive\.read,kso\.file\.read,kso\.file\.search(?:&|$)/u);
    // 空格拼接是这次要防的回归：整串会被当成一个 scope 名，授权页回 invalid_scope。
    assert.equal(scope.includes(' '), false);
    assert.equal(scope.split(',').length, 4);
  } finally {
    flow.stop();
  }
});

test('默认 scope 带 drive.readwrite：缺它时盘列表 403，账号显示不出来', async () => {
  const { flow, config } = await buildFlow();
  try {
    const { authorizeUrl } = await flow.begin();
    const scope = new URL(authorizeUrl).searchParams.get('scope') ?? '';
    assert.deepEqual(scope.split(','), [...config.scopes]);
    assert.equal(scope.includes('kso.drive.readwrite'), true);
    // 仍然是"只读用法"：没有任何写接口，readwrite 只是因为官方把盘列表标成了它
    assert.equal(scope.includes('kso.file.readwrite'), true, '上传需要 kso.file.readwrite，默认 scope 必须包含');
  } finally {
    flow.stop();
  }
});

test('回环单活：重复 begin 复用同一个进行中尝试（同 authorizeUrl/state，不新起监听）', async () => {
  const { flow } = await buildFlow();
  try {
    const first = await flow.begin();
    const second = await flow.begin();
    const third = await flow.begin();
    assert.equal(second.authorizeUrl, first.authorizeUrl, '重复调用必须复用同一个 authorizeUrl');
    assert.equal(third.authorizeUrl, first.authorizeUrl);
    assert.equal(new URL(second.authorizeUrl).searchParams.get('state'),
      new URL(first.authorizeUrl).searchParams.get('state'), 'state 不能被重新生成');
    assert.equal(flow.isPending(), true);
    // 若第二次 begin 真的再去 listen 同一端口，会 EADDRINUSE 抛错；没有抛说明走了单活分支。
  } finally {
    flow.stop();
  }
});

test('回环单活：stop 后再次 begin 生成新的 state（旧尝试已关闭）', async () => {
  const { flow } = await buildFlow();
  try {
    const first = await flow.begin();
    const stateBefore = new URL(first.authorizeUrl).searchParams.get('state');
    flow.stop();
    assert.equal(flow.isPending(), false);
    const second = await flow.begin();
    const stateAfter = new URL(second.authorizeUrl).searchParams.get('state');
    assert.notEqual(stateAfter, stateBefore, '新尝试必须有新 state');
  } finally {
    flow.stop();
  }
});
