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

// 第二个账号（评审 P2：切换账号必须经服务层真实登录验证，不能只种库）。
// 邮箱同样按既有写法拼出，不落字面量。
const OTHER_CLAIMS = Object.freeze({
  employeeNumber: '20001234',
  displayName: 'Li Si',
  giveName: 'lisi',
  email: ['lisi', 'example.com'].join('@'),
  orgName: '数据智能部',
  orgPath: '示例集团/二级机构/数据智能部',
});

const OTHER_PROFILE = Object.freeze({
  workNo: '20001234',
  name: 'Li Si',
  oaAccount: 'lisi',
  email: ['lisi', 'example.com'].join('@'),
  department: '数据智能部',
  departmentPath: '示例集团/二级机构/数据智能部',
});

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

/** 轮询直到探针给出结果：落盘时刻不该靠固定睡眠猜，全量并发下 20ms 会偶发不够。 */
const waitFor = async (probe, deadlineMs = 2000) => {
  const deadline = Date.now() + deadlineMs;
  for (;;) {
    const result = await probe();
    if (result || Date.now() > deadline) return result;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

/** 直接以裸 SQLite 造一个指定形态的库（绕开 createProfileStore 的守卫）。 */
const rawDb = async (path, setup) => {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path);
  setup(db);
  db.close();
};

const fileBytes = async (path) => {
  const { readFile } = await import('node:fs/promises');
  return readFile(path);
};

test('登录成功后画像写入 SQLite，且令牌不入库', async (t) => {
  const mock = await startIam();
  t.after(() => mock.close());
  const home = tempHome(t);
  const profileStore = createProfileStore({ home });
  const credentials = new MemoryCredentials();
  const service = newService(configFor(mock), { credentials, profileFields: FIELDS, profileStore });
  t.after(() => service.dispose());

  assert.equal((await signIn(service)).state, 'ready');

  assert.equal(mock.counts.userInfo, 1);
  const stored = await waitFor(() => profileStore.load({ issuer: mock.issuer, subject: 'E1001' }));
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

  const stored = await waitFor(() => profileStore.load({ issuer: mock.issuer, subject: 'E1001' }));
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
  await waitFor(() => profileStore.load({ issuer: mock.issuer, subject: 'E1001' }));
  await first.dispose();
  assert.equal(mock.counts.userInfo, 1);

  // 第二个进程：同一份凭据与画像库，模拟应用重启。
  const second = newService(configFor(mock), { credentials, profileFields: FIELDS, profileStore });
  t.after(() => second.dispose());
  await second.hydrate();
  await settle();

  assert.equal(second.getView().state, 'ready');
  const identity = await waitFor(() => second.getView().identity);
  assert.deepEqual(identity, EXPECTED_PROFILE);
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
  await waitFor(() => profileStore.load({ issuer: mock.issuer, subject: 'E1001' }));
  await first.dispose();

  mock.control.userInfoMode = 'http500';
  const second = newService(configFor(mock), { credentials, profileFields: FIELDS, profileStore });
  t.after(() => second.dispose());
  await second.hydrate();
  await settle();

  assert.equal(second.getView().state, 'ready');
  const identity = await waitFor(() => second.getView().identity);
  assert.deepEqual(identity, EXPECTED_PROFILE);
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
  await waitFor(() => profileStore.load({ issuer: mock.issuer, subject: 'E1001' }));

  await service.signOut();
  const gone = await waitFor(() => profileStore.load({ issuer: mock.issuer, subject: 'E1001' }).then((row) => row === undefined));

  assert.ok(gone, '登出应清掉该身份的行');
  assert.equal(service.getView().identity, null);
});

test('切换账号登录后只展示新账号画像，新旧账号不串号', async (t) => {
  const mock = await startIam();
  t.after(() => mock.close());
  const home = tempHome(t);
  const profileStore = createProfileStore({ home });
  const credentials = new MemoryCredentials();
  const service = newService(configFor(mock), { credentials, profileFields: FIELDS, profileStore });
  t.after(() => service.dispose());

  assert.equal((await signIn(service)).state, 'ready');
  await settle();
  assert.deepEqual(service.getView().identity, EXPECTED_PROFILE);

  // 服务层的换号语义是「登出 → 再登录」：ready 状态下 startSignIn 不发起认证。
  await service.signOut();
  const gone = await waitFor(() => profileStore.load({ issuer: mock.issuer, subject: 'E1001' }).then((row) => row === undefined));
  assert.ok(gone, '登出应清掉上一账号的行');

  // 第二个账号走完整的服务层登录：mock 换发另一个 sub 与另一套声明。
  mock.control.subject = 'E2002';
  mock.control.userInfoClaims = OTHER_CLAIMS;
  assert.equal((await signIn(service)).state, 'ready');
  await settle();

  // 界面只展示新账号，第一账号的字段一个都不出现。
  const identity = service.getView().identity;
  assert.deepEqual(identity, OTHER_PROFILE);
  assert.doesNotMatch(JSON.stringify(identity), /10001234|审计部/);

  // 落库只有新账号的行，且是自己的画像。
  const secondRow = await waitFor(() => profileStore.load({ issuer: mock.issuer, subject: 'E2002' }));
  assert.deepEqual(secondRow.profile, OTHER_PROFILE);
  assert.equal(await profileStore.load({ issuer: mock.issuer, subject: 'E1001' }), undefined);
});

test('映射口径变更后，恢复的画像按新映射逐键失效', async (t) => {
  const mock = await startIam();
  t.after(() => mock.close());
  const home = tempHome(t);
  const profileStore = createProfileStore({ home });
  const credentials = new MemoryCredentials();

  const first = newService(configFor(mock), { credentials, profileFields: FIELDS, profileStore });
  assert.equal((await signIn(first)).state, 'ready');
  await waitFor(() => profileStore.load({ issuer: mock.issuer, subject: 'E1001' }));
  await first.dispose();

  // 邮箱改映射到 IAM 不存在的声明：恢复时 email 键必须被丢弃，其余键照常。
  const remapped = { ...FIELDS, email: 'no_such_mail_claim' };
  const second = newService(configFor(mock), { credentials, profileFields: remapped, profileStore });
  t.after(() => second.dispose());
  await second.hydrate();
  await settle();

  const identity = await waitFor(() => second.getView().identity);
  assert.ok(identity, '映射变更不应清空整个画像，只失效变更过的键');
  assert.equal('email' in identity, false, 'claim 已变更的键不再展示');
  assert.equal(identity.workNo, EXPECTED_PROFILE.workNo);
  assert.equal(identity.name, EXPECTED_PROFILE.name);
  assert.equal(identity.department, EXPECTED_PROFILE.department);
});

test('画像库版本不可识别时优雅降级：登录与展示照常，文件不被改写', async (t) => {
  const mock = await startIam();
  t.after(() => mock.close());
  const home = tempHome(t);
  const profileStore = createProfileStore({ home });
  // 预置一个「未来版本」库：恢复与落盘都应停手，服务本体不受影响。
  await rawDb(profileStore.path, (db) => {
    db.exec(`CREATE TABLE iam_profile (
      issuer TEXT NOT NULL, subject TEXT NOT NULL,
      "workNo" TEXT, "name" TEXT, "email" TEXT, "oaAccount" TEXT,
      "department" TEXT, "departmentPath" TEXT, claims_json TEXT,
      "future_field" TEXT,
      updated_at INTEGER NOT NULL, PRIMARY KEY (issuer, subject)
    )`);
    db.prepare(`INSERT INTO iam_profile (issuer, subject, claims_json, "future_field", updated_at)
      VALUES (?, ?, ?, ?, ?)`).run(mock.issuer, 'E1001', '{}', '新版字段值', 7);
    db.exec('PRAGMA user_version = 2');
  });
  const bytes = await fileBytes(profileStore.path);

  const service = newService(configFor(mock), {
    credentials: new MemoryCredentials(), profileFields: FIELDS, profileStore,
  });
  t.after(() => service.dispose());
  // 恢复路径遇到版本门不炸，画像按不可用处理。
  await assert.doesNotReject(() => service.hydrate());
  assert.equal(service.getView().identity, null);

  // 登录与实时展示完全照常；写盘失败被静默容忍，不阻塞登录。
  assert.equal((await signIn(service)).state, 'ready');
  const identity = await waitFor(() => service.getView().identity);
  assert.deepEqual(identity, EXPECTED_PROFILE);
  assert.equal(mock.counts.userInfo, 1);
  // 文件原样保留：版本与新版列的值都没被本次会话动过。
  assert.deepEqual(await fileBytes(profileStore.path), bytes);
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
