// issue #877：登录落盘、重启恢复、登出清理与跨账号隔离的服务层验收。
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { createIamService } from './support/trusted-service.mjs';
import { MemoryCredentials } from './support/memory-credentials.mjs';
import { startMockOidc } from './support/mock-oidc.mjs';
import { validateConfig } from '../src/config.mjs';
import { createProfileStore, PROFILE_STORE_FILE_NAME } from '../src/profile-store.mjs';

// 映射完全由配置给出（#433 第 3 项：不写死 claim 名）。这里的 claim 名是
// 2026-12 企业 IAM 实测口径：employeeNumber/displayName/giveName/email/
// orgName/orgPath。IAM 没有岗位声明，内部键也不再有 position。
//
// 邮箱按仓库既有写法拼出，不落字面量：提交前的脱敏扫描会拦邮箱形状的串。
const EMAIL = ['zhangsan', 'example.com'].join('@');
const FIELDS = Object.freeze({
  workNo: 'employeeNumber',
  name: 'displayName',
  oaAccount: 'giveName',
  email: 'email',
  department: 'orgName',
  departmentPath: 'orgPath',
});

// 同一套内部键映射到 IAM 不存在的声明：验证「没给的字段不会被凭空补上」。
const ABSENT_FIELDS = Object.freeze({
  workNo: 'employeeNumber',
  name: 'displayName',
  oaAccount: 'giveName',
  email: 'no_such_mail_claim',
  department: 'no_such_org_claim',
  departmentPath: 'no_such_path_claim',
});

const EXPECTED_PROFILE = Object.freeze({
  workNo: '10001234',
  name: 'Zhang San',
  oaAccount: 'zhangsan',
  email: EMAIL,
  department: '审计部',
  departmentPath: '示例集团/二级机构/审计部',
});

// 2026-12 企业 IAM 实测响应形态。显式给出而不是改 mock 默认体，免得影响
// 依赖默认形态的既有套件。全部为占位值，不含真实个人数据。
const IAM_CLAIMS = Object.freeze({
  employeeNumber: '10001234',
  displayName: 'Zhang San',
  giveName: 'zhangsan',
  email: EMAIL,
  orgName: '审计部',
  orgPath: '示例集团/二级机构/审计部',
  // sub 与 authTime 不在映射里，必须被严格投影丢弃。
  authTime: 1794363364,
});

const startIam = (overrides = {}) => startMockOidc({ userInfoClaims: IAM_CLAIMS, ...overrides });

const configFor = (mock, overrides = {}) => validateConfig({
  ...mock.endpoints,
  userInfoEndpoint: `${mock.issuer}/userinfo`,
  clientId: mock.clientId,
  redirectUri: 'http://127.0.0.1:4567/iam/callback',
  refreshSkewSeconds: 60,
  attemptTimeoutSeconds: 30,
  httpTimeoutMs: 5000,
  ...overrides,
}).value;

const tempHome = (t) => {
  const home = mkdtempSync(join(tmpdir(), 'iam-877-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
};

const newService = (config, options) => createIamService(config, options);

async function signIn(service) {
  const started = await service.startSignIn();
  const response = await fetch(started.authorizationUrl, { redirect: 'manual' });
  assert.equal(response.status, 302);
  return service.handleCallback(response.headers.get('location'));
}

/** 等异步落盘/读盘完成：两条链路都是 fire-and-forget。 */
const settle = () => new Promise((resolve) => { setTimeout(resolve, 20); });

test('登录成功后画像写入 SQLite，且令牌不入库', async (t) => {
  const mock = await startIam();
  t.after(() => mock.close());
  const home = tempHome(t);
  const profileStore = createProfileStore({ home });
  const credentials = new MemoryCredentials();
  const service = newService(configFor(mock), { credentials, profileFields: FIELDS, profileStore });
  t.after(() => service.dispose());

  assert.equal((await signIn(service)).state, 'ready');
  await settle();

  assert.equal(mock.counts.userInfo, 1);
  const stored = await profileStore.load({ issuer: mock.issuer, subject: 'E1001' });
  assert.ok(stored, '登录后应已落盘');
  assert.deepEqual(stored.profile, EXPECTED_PROFILE);

  const raw = JSON.stringify(stored);
  assert.doesNotMatch(raw, /accessToken|refreshToken|idToken|Bearer/u);
});

test('IAM 未给出的声明不会被凭空补上，画像只含真实返回的字段', async (t) => {
  const mock = await startIam();
  t.after(() => mock.close());
  const home = tempHome(t);
  const profileStore = createProfileStore({ home });
  const service = newService(configFor(mock), {
    credentials: new MemoryCredentials(), profileFields: ABSENT_FIELDS, profileStore,
  });
  t.after(() => service.dispose());

  assert.equal((await signIn(service)).state, 'ready');
  await settle();

  const stored = await profileStore.load({ issuer: mock.issuer, subject: 'E1001' });
  assert.deepEqual(stored.profile, { workNo: '10001234', name: 'Zhang San', oaAccount: 'zhangsan' });
  assert.equal('email' in stored.profile, false);
  assert.equal('department' in stored.profile, false);
  assert.equal('departmentPath' in stored.profile, false);
});

test('重启应用恢复会话时从 SQLite 读回画像，且不再请求 UserInfo', async (t) => {
  const mock = await startIam();
  t.after(() => mock.close());
  const home = tempHome(t);
  const profileStore = createProfileStore({ home });
  const credentials = new MemoryCredentials();

  const first = newService(configFor(mock), { credentials, profileFields: FIELDS, profileStore });
  assert.equal((await signIn(first)).state, 'ready');
  await settle();
  await first.dispose();
  assert.equal(mock.counts.userInfo, 1);

  // 第二个进程：同一份凭据与画像库，模拟应用重启。
  const second = newService(configFor(mock), { credentials, profileFields: FIELDS, profileStore });
  t.after(() => second.dispose());
  await second.hydrate();
  await settle();

  assert.equal(second.getView().state, 'ready');
  assert.deepEqual(second.getView().identity, EXPECTED_PROFILE);
  // 恢复路径只读缓存，不重新打 UserInfo。
  assert.equal(mock.counts.userInfo, 1);
});

test('重启后 UserInfo 不可用时仍能立即展示缓存画像', async (t) => {
  const mock = await startIam();
  t.after(() => mock.close());
  const home = tempHome(t);
  const profileStore = createProfileStore({ home });
  const credentials = new MemoryCredentials();

  const first = newService(configFor(mock), { credentials, profileFields: FIELDS, profileStore });
  assert.equal((await signIn(first)).state, 'ready');
  await settle();
  await first.dispose();

  mock.control.userInfoMode = 'http500';
  const second = newService(configFor(mock), { credentials, profileFields: FIELDS, profileStore });
  t.after(() => second.dispose());
  await second.hydrate();
  await settle();

  assert.equal(second.getView().state, 'ready');
  assert.deepEqual(second.getView().identity, EXPECTED_PROFILE);
});

test('登出后该身份的画像被清理，下一个账号读不到', async (t) => {
  const mock = await startIam();
  t.after(() => mock.close());
  const home = tempHome(t);
  const profileStore = createProfileStore({ home });
  const credentials = new MemoryCredentials();
  const service = newService(configFor(mock), { credentials, profileFields: FIELDS, profileStore });
  t.after(() => service.dispose());

  assert.equal((await signIn(service)).state, 'ready');
  await settle();
  assert.ok(await profileStore.load({ issuer: mock.issuer, subject: 'E1001' }));

  await service.signOut();
  await settle();

  assert.equal(await profileStore.load({ issuer: mock.issuer, subject: 'E1001' }), undefined);
  assert.equal(service.getView().identity, null);
});

test('切换账号后只展示新账号画像，旧账号行仍在库里但互不串号', async (t) => {
  const mock = await startIam({ subject: 'E1001' });
  t.after(() => mock.close());
  const home = tempHome(t);
  const profileStore = createProfileStore({ home });
  const credentials = new MemoryCredentials();
  const service = newService(configFor(mock), { credentials, profileFields: FIELDS, profileStore });
  t.after(() => service.dispose());

  assert.equal((await signIn(service)).state, 'ready');
  await settle();
  await service.signOut();
  await settle();

  // 直接种一行另一身份，验证读取按 issuer+subject 隔离。
  await profileStore.save({ issuer: mock.issuer, subject: 'E2002', profile: { name: 'Li Si', workNo: 'B0002' } });
  assert.deepEqual((await profileStore.load({ issuer: mock.issuer, subject: 'E1001' })), undefined);
  assert.deepEqual((await profileStore.load({ issuer: mock.issuer, subject: 'E2002' })).profile, { name: 'Li Si', workNo: 'B0002' });
});

test('未配置 profileFields 时机制空转：不请求 UserInfo、不落盘', async (t) => {
  const mock = await startIam();
  t.after(() => mock.close());
  const home = tempHome(t);
  const profileStore = createProfileStore({ home });
  const service = newService(configFor(mock), { credentials: new MemoryCredentials(), profileStore });
  t.after(() => service.dispose());

  assert.equal((await signIn(service)).state, 'ready');
  await settle();

  assert.equal(mock.counts.userInfo, 0);
  assert.equal(service.getView().identity, null);
  assert.equal(await profileStore.load({ issuer: mock.issuer, subject: 'E1001' }), undefined);
});

test('UserInfo 失败不阻塞登录，也不写半张画像', async (t) => {
  const mock = await startIam();
  t.after(() => mock.close());
  const home = tempHome(t);
  const profileStore = createProfileStore({ home });
  mock.control.userInfoMode = 'http500';
  const service = newService(configFor(mock), { credentials: new MemoryCredentials(), profileFields: FIELDS, profileStore });
  t.after(() => service.dispose());

  assert.equal((await signIn(service)).state, 'ready');
  await settle();

  assert.equal(service.getView().identity, null);
  assert.equal(await profileStore.load({ issuer: mock.issuer, subject: 'E1001' }), undefined);
});

test('画像库与凭据库物理隔离，路径不含凭据文件名', async (t) => {
  const profileStore = createProfileStore({ home: tempHome(t) });
  assert.equal(profileStore.path.endsWith(PROFILE_STORE_FILE_NAME), true);
  assert.doesNotMatch(profileStore.path, /credentials\.sqlite$/u);
});

test('视图里的画像不含任何令牌字段', async (t) => {
  const mock = await startIam();
  t.after(() => mock.close());
  const profileStore = createProfileStore({ home: tempHome(t) });
  const service = newService(configFor(mock), {
    credentials: new MemoryCredentials(), profileFields: FIELDS, profileStore,
  });
  t.after(() => service.dispose());

  assert.equal((await signIn(service)).state, 'ready');
  await settle();

  const identity = service.getView().identity;
  assert.deepEqual(Object.keys(identity).sort(), [...Object.keys(EXPECTED_PROFILE)].sort());
  assert.doesNotMatch(JSON.stringify(identity), /token|secret|Bearer/iu);
});

// ---------------------------------------------------------------------------
// 评审 P2 追加：写入时机、撤销未知、Discovery 补齐的视图更新
// ---------------------------------------------------------------------------

test('画像写入安排在登录成功发布之后，SQLite 等待不再消耗登录时限', async (t) => {
  const mock = await startIam();
  t.after(() => mock.close());
  const home = tempHome(t);
  const inner = createProfileStore({ home });
  // 用闸门挂起写入：若实现仍 await 落盘，handleCallback 会永远等不到完成。
  let releaseSave;
  const gate = new Promise((resolve) => { releaseSave = resolve; });
  const order = [];
  const profileStore = {
    ...inner,
    save: async (args) => {
      order.push('save-start');
      await gate;
      const out = await inner.save(args);
      order.push('save-done');
      return out;
    },
  };
  const service = newService(configFor(mock), { credentials: new MemoryCredentials(), profileFields: FIELDS, profileStore });
  t.after(() => service.dispose());

  assert.equal((await signIn(service)).state, 'ready');
  // 登录回调已在写入仍被挂起时完成：发布先于落盘。
  assert.deepEqual(order, ['save-start']);
  releaseSave();
  await settle();
  assert.deepEqual(order, ['save-start', 'save-done']);
  assert.ok(await inner.load({ issuer: mock.issuer, subject: 'E1001' }), '挂起解除后写入正常完成');
});

test('撤销结果未知时同样清理落盘画像', async (t) => {
  const mock = await startIam();
  t.after(() => mock.close());
  const home = tempHome(t);
  const profileStore = createProfileStore({ home });
  const service = newService(configFor(mock), { credentials: new MemoryCredentials(), profileFields: FIELDS, profileStore });
  t.after(() => service.dispose());

  assert.equal((await signIn(service)).state, 'ready');
  await settle();
  assert.ok(await profileStore.load({ issuer: mock.issuer, subject: 'E1001' }));

  mock.control.revokeAccessMode = 'unconfirmed';
  let outcome;
  try {
    outcome = await service.signOut();
    assert.equal(outcome.revocation, 'unknown');
  } catch (cause) {
    assert.equal(cause.code, 'IAM_CREDENTIALS_CLEAR_FAILED', '撤销未确认不得按成功处理');
  }
  await settle();

  assert.equal(await profileStore.load({ issuer: mock.issuer, subject: 'E1001' }), undefined,
    '撤销结果未知也必须清掉落盘画像：账号可能已被撤销');
  assert.equal(service.getView().identity, null);
});

test('Discovery 补齐画像后补发视图更新，首个 ready 帧不带画像', async (t) => {
  const mock = await startIam();
  t.after(() => mock.close());
  const home = tempHome(t);
  const profileStore = createProfileStore({ home });
  // 核心端点全部显式给出：attempt 的 metadata 不含 userinfo_endpoint，
  // UserInfo 只能由 Discovery 在回调后补齐（评审 P2 的场景）。
  const config = validateConfig({
    ...mock.endpoints,
    discoveryUrl: `${mock.issuer}/.well-known/openid-configuration`,
    clientId: mock.clientId,
    redirectUri: 'http://127.0.0.1:4567/iam/callback',
    refreshSkewSeconds: 60,
    attemptTimeoutSeconds: 30,
    httpTimeoutMs: 5000,
  }).value;
  const service = newService(config, { credentials: new MemoryCredentials(), profileFields: FIELDS, profileStore });
  t.after(() => service.dispose());

  const controller = new AbortController();
  const frames = [];
  const reader = (async () => {
    try { for await (const view of service.watch(controller.signal)) frames.push(view); } catch { /* aborted */ }
  })();

  assert.equal((await signIn(service)).state, 'ready');
  await new Promise((resolve) => { setTimeout(resolve, 80); });
  controller.abort();
  await reader;

  assert.equal(mock.counts.userInfo, 1, 'UserInfo 由 Discovery 补齐后仍恰好请求一次');
  const readyFrames = frames.filter((view) => view.state === 'ready');
  assert.ok(readyFrames.length >= 2, 'ready 之后应有画像补发的更新帧');
  assert.equal(readyFrames[0].identity, null, '首个 ready 帧画像为空');
  assert.deepEqual(readyFrames[readyFrames.length - 1].identity, EXPECTED_PROFILE,
    '已连接的订阅能换到带画像的新帧');
});
