/**
 * 身份绑定：`ex_user_id`（工号）与 IAM `principal.subject` 的一致性校验。
 *
 * 背景：授权页走企业统一认证，KSO 服务端建立「IAM 主体 ↔ kso 账号」映射，
 * 但客户端只拿得到工号，拿不到那个映射。实测内网 `/v7` 用户接口返回
 * `ex_user_id`，值就是工号，而 `subject` 当前也是工号——于是可以硬比对。
 *
 * 这组用例锁三件事：
 *   1. 四态判定本身，以及 identityStrict 开关的降级行为；
 *   2. **写入点必须 strict**：同一台机器、同一个 DSH 用户，浏览器 SSO 却是别人的账号时，
 *      发起人标签必然「一致」，只有 strict 能把它判成 mismatch；
 *   3. 读取点要放宽：IAM 换 subject 编码后，老记录不能被判成串号。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';

import { BINDING, bindingOf, isBlocked, maskId, normalizeIssuer, readPrincipal } from '../src/binding.mjs';
import { createLoginFlow } from '../src/login.mjs';
import { createTokenBroker } from '../src/token-broker.mjs';
import { resolveConfig } from '../src/config.mjs';

const P = { issuer: 'https://iam.corp.example/oidc', subject: '100086' };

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

test('bindingOf：工号等于 subject 就是硬校验通过', () => {
  const grant = { exUserId: '100086', boundPrincipal: P };
  assert.equal(bindingOf(grant, P), BINDING.VERIFIED);
  assert.equal(isBlocked(BINDING.VERIFIED), false);
});

test('bindingOf：实例不返回工号时退到发起人标签', () => {
  assert.equal(bindingOf({ exUserId: '', boundPrincipal: P }, P), BINDING.TAGGED);
  // 标签也没有（老记录）：既不是 verified 也不算串号，如实标 unverified 之外的状态
  assert.equal(bindingOf({ exUserId: '' }, P), BINDING.MISMATCH);
});

test('bindingOf：strictIdentity 关掉时退到标签比对（该部署的 subject 不是工号）', () => {
  const grant = { exUserId: '100086', boundPrincipal: P };
  const moved = { issuer: P.issuer, subject: 'uuid-7f3a' };
  // 默认严格：证明不了是本人，拒绝
  assert.equal(bindingOf(grant, moved), BINDING.MISMATCH);
  // 运维显式关闭，且发起人标签仍对得上（同一个 subject）→ 降级为 tagged
  const sameSubject = { issuer: P.issuer, subject: '100086' };
  const downgraded = bindingOf({ exUserId: '100099', boundPrincipal: P }, sameSubject, { strictIdentity: false });
  assert.equal(downgraded, BINDING.TAGGED);
  assert.equal(isBlocked(downgraded), false);
});

test('bindingOf：标签也不一致 → mismatch', () => {
  const grant = { exUserId: '100086', boundPrincipal: P };
  const other = { issuer: P.issuer, subject: '100099' };
  assert.equal(bindingOf(grant, other), BINDING.MISMATCH);
  assert.equal(isBlocked(BINDING.MISMATCH), true);
});

test('bindingOf：同一个 subject 对应了不同工号 —— 一定是串号，标签一致也不放行', () => {
  /*
   * 真实场景：张三在 DSH 登录（principal = P），点授权，浏览器里却是李四的 SSO 会话，
   * 换回来的工号是 100099。此时发起人标签必然「一致」（都是张三发起的），
   * 唯一能识别出来的依据就是工号与 subject 不等。
   */
  const candidate = { exUserId: '100099', boundPrincipal: P };
  assert.equal(bindingOf(candidate, P), BINDING.MISMATCH);
  assert.equal(isBlocked(BINDING.MISMATCH), true);
});

test('bindingOf：没有 IAM 会话是 unverified，不是 mismatch', () => {
  assert.equal(bindingOf({ exUserId: '100086', boundPrincipal: P }, null), BINDING.UNVERIFIED);
  assert.equal(bindingOf(undefined, P), BINDING.UNVERIFIED);
  assert.equal(isBlocked(BINDING.UNVERIFIED), false, '离线部署不能因为没接 IAM 就用不了');
});

test('issuer 规范化：大小写与尾斜杠不该把同一个人算成两个', () => {
  assert.equal(normalizeIssuer('HTTPS://IAM.Corp.Example/oidc/'), 'https://iam.corp.example/oidc');
  const grant = { exUserId: '', boundPrincipal: { issuer: 'https://IAM.corp.example/oidc/', subject: '100086' } };
  assert.equal(bindingOf(grant, P), BINDING.TAGGED);
});

test('readPrincipal：未登录、缺 subject、服务抛错都归一成 null', () => {
  assert.equal(readPrincipal(null), null);
  assert.equal(readPrincipal({}), null);
  assert.equal(readPrincipal({ getSession: () => ({ signedIn: false, principal: P }) }), null);
  assert.equal(readPrincipal({ getSession: () => ({ signedIn: true }) }), null);
  assert.equal(readPrincipal({ getSession: () => ({ signedIn: true, principal: { issuer: 'x', subject: '  ' } }) }), null);
  assert.equal(readPrincipal({ getSession: () => { throw new Error('scope disposed'); } }), null);
  assert.deepEqual(
    readPrincipal({ getSession: () => ({ signedIn: true, principal: P }) }),
    P,
  );
});

test('maskId：只留后两位，够认出是不是自己', () => {
  assert.equal(maskId('100086'), '****86');
  assert.equal(maskId('12'), '**');
  assert.equal(maskId(''), '');
});

test('登录回调：工号与当前主体不一致时拒绝落库，且旧记录不被改动', async () => {
  const port = await freePort();
  const config = resolveConfig({
    ksoBaseUrl: 'http://kso.example.com',
    appId: 'AKtest',
    loopbackPort: port,
    redirectUri: `http://127.0.0.1:${port}/callback`,
  });

  const saved = [];
  const flow = createLoginFlow({
    config,
    oauth: {
      exchange: async () => ({ accessToken: 'AT', refreshToken: 'RT', expiresIn: 7200 }),
    },
    broker: {
      saveGrant: async (out, extra) => saved.push({ out, extra }),
      patchIdentity: async () => {},
    },
    kso: {
      whoami: async () => ({ id: 'kso-1', name: '李四', exUserId: '100099', keys: [] }),
    },
    iam: { getSession: () => ({ signedIn: true, principal: P }) },
  });

  try {
    const { authorizeUrl } = await flow.begin();
    const state = new URL(authorizeUrl).searchParams.get('state');
    const res = await fetch(`http://127.0.0.1:${port}/callback?code=CODE&state=${state}`);
    assert.equal(res.status, 409);
    assert.equal(saved.length, 0, '被拒时不能写 grant');
    assert.equal(flow.result().reason, 'IDENTITY_MISMATCH');
  } finally {
    flow.stop();
  }
});

test('登录回调：工号一致时写入 boundPrincipal 与 exUserId', async () => {
  const port = await freePort();
  const config = resolveConfig({
    ksoBaseUrl: 'http://kso.example.com',
    appId: 'AKtest',
    loopbackPort: port,
    redirectUri: `http://127.0.0.1:${port}/callback`,
  });

  const saved = [];
  const flow = createLoginFlow({
    config,
    oauth: {
      exchange: async () => ({ accessToken: 'AT', refreshToken: 'RT', expiresIn: 7200 }),
    },
    broker: {
      saveGrant: async (out, extra) => saved.push({ out, extra }),
      patchIdentity: async () => {},
    },
    kso: {
      whoami: async () => ({ id: 'kso-1', name: '张三', exUserId: '100086', keys: [] }),
    },
    iam: { getSession: () => ({ signedIn: true, principal: P }) },
  });

  try {
    const { authorizeUrl } = await flow.begin();
    const state = new URL(authorizeUrl).searchParams.get('state');
    const res = await fetch(`http://127.0.0.1:${port}/callback?code=CODE&state=${state}`);
    assert.equal(res.status, 200);
    assert.equal(saved.length, 1);
    assert.equal(saved[0].extra.exUserId, '100086');
    assert.deepEqual(saved[0].extra.boundPrincipal, P);
    assert.equal(saved[0].extra.binding, BINDING.VERIFIED);
  } finally {
    flow.stop();
  }
});

test('getAccessToken：凭据属于别人时抛 DOCS_IDENTITY_MISMATCH，且不去刷新', async () => {
  const grant = {
    accessToken: 'AT',
    refreshToken: 'RT',
    expiresAt: Date.now() + 3600_000,
    status: 'ok',
    exUserId: '100099',
    boundPrincipal: { issuer: P.issuer, subject: '100099' },
  };
  let refreshed = 0;
  const broker = createTokenBroker({
    store: { read: async () => grant, update: async () => grant, clear: async () => {} },
    oauth: { refresh: async () => { refreshed += 1; return {}; } },
    iam: { getSession: () => ({ signedIn: true, principal: P }) },
  });

  await assert.rejects(broker.getAccessToken(), (err) => err.code === 'DOCS_IDENTITY_MISMATCH');
  assert.equal(refreshed, 0);
});

test('getAccessToken：没有 IAM 时照常工作（离线部署）', async () => {
  const grant = { accessToken: 'AT', refreshToken: 'RT', expiresAt: Date.now() + 3600_000, status: 'ok' };
  const broker = createTokenBroker({
    store: { read: async () => grant, update: async () => grant, clear: async () => {} },
    oauth: { refresh: async () => ({}) },
    iam: null,
  });
  const out = await broker.getAccessToken();
  assert.equal(out.accessToken, 'AT');
});

test('刷新只换票，不动身份字段', async () => {
  let current = {
    accessToken: 'old',
    refreshToken: 'rt',
    expiresAt: 0,
    status: 'ok',
    userKey: 'kso-1',
    userName: '张三',
    exUserId: '100086',
    boundPrincipal: P,
  };
  const store = {
    read: async () => current,
    update: async (mutate) => { current = await mutate(current); return current; },
    clear: async () => {},
  };
  const broker = createTokenBroker({
    store,
    oauth: { refresh: async () => ({ accessToken: 'new', refreshToken: 'rt2', expiresIn: 7200 }) },
    iam: { getSession: () => ({ signedIn: true, principal: P }) },
  });

  const out = await broker.getAccessToken();
  assert.equal(out.accessToken, 'new');
  assert.equal(out.exUserId, '100086');
  assert.deepEqual(out.boundPrincipal, P);
  assert.equal(out.userName, '张三');
});

test('status：把 binding 与 connected 分开给，界面才能说清「核验到什么程度」', async () => {
  const grant = {
    accessToken: 'AT', refreshToken: 'RT', expiresAt: Date.now() + 3600_000, status: 'ok',
    exUserId: '100086', boundPrincipal: P, userName: '张三', scope: 'kso.doclib.read',
  };
  const broker = createTokenBroker({
    store: { read: async () => grant, update: async () => grant, clear: async () => {} },
    oauth: { refresh: async () => ({}) },
    iam: { getSession: () => ({ signedIn: true, principal: P }) },
  });

  const status = await broker.status();
  assert.equal(status.connected, true);
  assert.equal(status.binding, BINDING.VERIFIED);
  assert.equal(status.exUserIdMasked, '****86');
});
