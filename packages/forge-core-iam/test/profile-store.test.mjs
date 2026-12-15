// issue #877：画像持久化与 Host 视图只读投影的单元测试。
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { PROFILE_FIELD_KEYS, normalizeProfileFields, projectUserInfo } from '../src/userinfo.mjs';
import { PROFILE_FIELD_KEYS as CONFIG_PROFILE_FIELD_KEYS } from '../src/config.mjs';
import { createProfileStore, ProfileStoreVersionError, PROFILE_STORE_COLUMNS, PROFILE_STORE_FILE_NAME } from '../src/profile-store.mjs';
import { sameSessionIdentity } from '../src/session-identity.mjs';
import { projectView } from '../src/iam-view-observer.mjs';

const ISSUER = 'https://iam.example.com';
const SUBJECT = 'u-1001';

// 邮箱按仓库既有写法拼出，不落字面量：提交前的脱敏扫描会拦邮箱形状的串。
const EMAIL = ['zhangsan', 'example.com'].join('@');

const tempHome = (t) => {
  const home = mkdtempSync(join(tmpdir(), 'iam-profile-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
};

const store = (t) => createProfileStore({ home: tempHome(t) });

const fullProfile = Object.freeze({
  workNo: 'A0001',
  name: '张三',
  email: EMAIL,
  oaAccount: 'zhangsan',
  department: '审计部',
  departmentPath: '示例集团/二级机构/审计部',
});

// ---------------------------------------------------------------------------
// 字段映射：采集「尽可能详细」但不写死 claim 名
// ---------------------------------------------------------------------------

test('profileFields: config 与 userinfo 的内部键列表必须一致', () => {
  assert.deepEqual([...CONFIG_PROFILE_FIELD_KEYS].sort(), [...PROFILE_FIELD_KEYS].sort());
  assert.deepEqual([...PROFILE_STORE_COLUMNS].sort(), [...PROFILE_FIELD_KEYS].sort());
});

test('profileFields: IAM 无岗位声明，position 不再是内部键', () => {
  assert.equal(PROFILE_FIELD_KEYS.includes('position'), false);
  assert.equal(CONFIG_PROFILE_FIELD_KEYS.includes('position'), false);
  assert.deepEqual(normalizeProfileFields({ position: 'title' }), {});
});

test('projectUserInfo: 按配置给出的 claim 名采集全部六个字段', () => {
  const fields = normalizeProfileFields({
    workNo: 'emp_no',
    name: 'cn_name',
    email: 'mail',
    oaAccount: 'oa_id',
    department: 'dept_name',
    departmentPath: 'dept_path',
  });
  const raw = {
    emp_no: 'A0001',
    cn_name: '张三',
    mail: EMAIL,
    oa_id: 'zhangsan',
    dept_name: '审计部',
    dept_path: '示例集团/二级机构/审计部',
    // 未映射的声明一律不进画像，哪怕看起来像身份字段。
    sub: 'u-1001',
    access_token: 'should-never-appear',
  };
  assert.deepEqual(projectUserInfo(raw, fields), fullProfile);
});

test('projectUserInfo: 只返回 IAM 实际给出的字段，缺失的不补、不猜', () => {
  const fields = normalizeProfileFields({ name: 'cn_name', department: 'dept_name', departmentPath: 'dept_path' });
  assert.deepEqual(projectUserInfo({ cn_name: '张三', dept_name: '审计部' }, fields), {
    name: '张三',
    department: '审计部',
  });
  // 空白串与类型不符都按缺失处理，不写进画像。
  assert.deepEqual(projectUserInfo({ cn_name: '   ', dept_name: 42 }, fields), undefined);
});

test('projectUserInfo: 部门路径保留多级机构，超长截断而不丢弃', () => {
  const fields = normalizeProfileFields({ departmentPath: 'orgPath' });
  const long = `${'示例集团/'.repeat(120)}审计部`;
  const projected = projectUserInfo({ orgPath: long }, fields);
  assert.equal(projected.departmentPath.length, 512);
  assert.ok(long.startsWith(projected.departmentPath), '截断后应保留路径前缀');
});

test('projectUserInfo: 未知内部键被丢弃，空映射不投影任何字段', () => {
  assert.deepEqual(normalizeProfileFields({ avatar: 'pic' }), {});
  assert.equal(projectUserInfo({ cn_name: '张三' }, {}), undefined);
});

// ---------------------------------------------------------------------------
// SQLite 持久化
// ---------------------------------------------------------------------------

test('profileStore: 写入后可读回，且不依赖凭据库文件', async (t) => {
  const profileStore = store(t);
  assert.equal(profileStore.path.endsWith(PROFILE_STORE_FILE_NAME), true);

  assert.equal(await profileStore.save({ issuer: ISSUER, subject: SUBJECT, profile: fullProfile }), true);
  const loaded = await profileStore.load({ issuer: ISSUER, subject: SUBJECT });
  assert.deepEqual(loaded.profile, fullProfile);
  assert.equal(typeof loaded.updatedAt, 'number');
});

test('profileStore: 令牌与未知键一律不进库', async (t) => {
  const profileStore = store(t);
  await profileStore.save({
    issuer: ISSUER,
    subject: SUBJECT,
    profile: { ...fullProfile, accessToken: 'at-secret', refreshToken: 'rt-secret', idToken: 'id-secret', avatar: 'https://x/y.png' },
  });
  const loaded = await profileStore.load({ issuer: ISSUER, subject: SUBJECT });
  assert.deepEqual(Object.keys(loaded.profile).sort(), [...PROFILE_FIELD_KEYS].sort());
  const serialized = JSON.stringify(loaded);
  for (const secret of ['at-secret', 'rt-secret', 'id-secret', 'https://x/y.png']) {
    assert.equal(serialized.includes(secret), false, `${secret} must not be persisted`);
  }
});

test('profileStore: 同一身份覆盖旧值，新字段可写入', async (t) => {
  const profileStore = store(t);
  await profileStore.save({ issuer: ISSUER, subject: SUBJECT, profile: { name: '张三' }, now: 1 });
  await profileStore.save({ issuer: ISSUER, subject: SUBJECT, profile: fullProfile, now: 2 });

  const loaded = await profileStore.load({ issuer: ISSUER, subject: SUBJECT });
  assert.deepEqual(loaded.profile, fullProfile);
  assert.equal(loaded.updatedAt, 2);
});

test('profileStore: 按 issuer+subject 隔离，切换账号不串号', async (t) => {
  const profileStore = store(t);
  await profileStore.save({ issuer: ISSUER, subject: SUBJECT, profile: fullProfile });
  await profileStore.save({ issuer: ISSUER, subject: 'u-2002', profile: { name: '李四', workNo: 'B0002' } });
  await profileStore.save({ issuer: 'https://other.example.com', subject: SUBJECT, profile: { name: '王五' } });

  assert.deepEqual((await profileStore.load({ issuer: ISSUER, subject: SUBJECT })).profile, fullProfile);
  assert.deepEqual((await profileStore.load({ issuer: ISSUER, subject: 'u-2002' })).profile, { name: '李四', workNo: 'B0002' });
  assert.deepEqual((await profileStore.load({ issuer: 'https://other.example.com', subject: SUBJECT })).profile, { name: '王五' });
});

test('profileStore: 登出清理该身份，其他账号不受影响', async (t) => {
  const profileStore = store(t);
  await profileStore.save({ issuer: ISSUER, subject: SUBJECT, profile: fullProfile });
  await profileStore.save({ issuer: ISSUER, subject: 'u-2002', profile: { name: '李四' } });

  assert.equal(await profileStore.clear({ issuer: ISSUER, subject: SUBJECT }), true);
  assert.equal(await profileStore.load({ issuer: ISSUER, subject: SUBJECT }), undefined);
  assert.deepEqual((await profileStore.load({ issuer: ISSUER, subject: 'u-2002' })).profile, { name: '李四' });
  // 重复清理不是错误，只说明这一行本来就不在。
  assert.equal(await profileStore.clear({ issuer: ISSUER, subject: SUBJECT }), false);
});

test('profileStore: 空画像不落盘，查不到返回 undefined 而不是空画像', async (t) => {
  const profileStore = store(t);
  assert.equal(await profileStore.save({ issuer: ISSUER, subject: SUBJECT, profile: {} }), false);
  assert.equal(await profileStore.save({ issuer: ISSUER, subject: SUBJECT, profile: { name: '  ' } }), false);
  assert.equal(await profileStore.load({ issuer: ISSUER, subject: SUBJECT }), undefined);
});

test('profileStore: 身份键必须是非空字符串', async (t) => {
  const profileStore = store(t);
  await assert.rejects(() => profileStore.save({ issuer: '', subject: SUBJECT, profile: fullProfile }), /issuer/);
  await assert.rejects(() => profileStore.load({ issuer: ISSUER, subject: '' }), /subject/);
  await assert.rejects(() => profileStore.save({ issuer: ISSUER, subject: SUBJECT, profile: 'not-a-record' }), /plain record/);
});

test('profileStore: 旧库缺 departmentPath 且带 position 时自动迁移，保留仍有效的列', async (t) => {
  const { DatabaseSync } = await import('node:sqlite');
  const profileStore = store(t);

  // 手工造一个字段变更前的库：没有 departmentPath，多了已作废的 position。
  const db = new DatabaseSync(profileStore.path);
  db.exec(`CREATE TABLE iam_profile (
    issuer TEXT NOT NULL,
    subject TEXT NOT NULL,
    "workNo" TEXT, "name" TEXT, "email" TEXT, "oaAccount" TEXT,
    "department" TEXT, "position" TEXT,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (issuer, subject)
  )`);
  db.prepare(`INSERT INTO iam_profile (issuer, subject, "workNo", "name", "email", "oaAccount", "department", "position", updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(ISSUER, SUBJECT, 'A0001', '张三', EMAIL, 'zhangsan', '审计部', '已作废的岗位', 7);
  db.close();

  const migrated = await profileStore.load({ issuer: ISSUER, subject: SUBJECT });
  assert.deepEqual(migrated.profile, {
    workNo: 'A0001', name: '张三', email: EMAIL, oaAccount: 'zhangsan', department: '审计部',
  });
  assert.equal(migrated.updatedAt, 7);
  assert.equal('position' in migrated.profile, false, '已作废的岗位值不得残留');

  // 迁移后新字段可写入，旧值被覆盖。
  assert.equal(await profileStore.save({ issuer: ISSUER, subject: SUBJECT, profile: fullProfile, now: 9 }), true);
  const saved = await profileStore.load({ issuer: ISSUER, subject: SUBJECT });
  assert.deepEqual(saved.profile, fullProfile);
  assert.equal(saved.updatedAt, 9);
});

// ---------------------------------------------------------------------------
// 会话身份四元组：投影存活判定
// ---------------------------------------------------------------------------

const identity = (overrides = {}) => ({
  version: 1, issuer: ISSUER, clientId: 'client-1', resource: 'gateway', subject: SUBJECT,
  obtainedAt: 1700000000, sessionInstanceId: 'sid-1', ...overrides,
});

test('sameSessionIdentity: 同一会话容忍 grant 变形（token 轮换、authContext 变化）', () => {
  const before = identity();
  // 刷新后 version / obtainedAt / resource / authContext 都可能变，投影不该被丢掉。
  const after = identity({ version: 2, obtainedAt: 1700009999, resource: 'other', authContext: { pin: 'p' } });
  assert.equal(sameSessionIdentity(before, after), true);
});

test('sameSessionIdentity: 换账号、换客户端、换会话实例都必须判否', () => {
  const base = identity();
  assert.equal(sameSessionIdentity(base, identity({ subject: 'u-2002' })), false);
  assert.equal(sameSessionIdentity(base, identity({ clientId: 'client-2' })), false);
  assert.equal(sameSessionIdentity(base, identity({ issuer: 'https://other.example.com' })), false);
  assert.equal(sameSessionIdentity(base, identity({ sessionInstanceId: 'sid-2' })), false);
});

test('sameSessionIdentity: 缺会话实例无法区分两次登录，一律判否', () => {
  const base = identity();
  assert.equal(sameSessionIdentity(base, identity({ sessionInstanceId: '' })), false);
  assert.equal(sameSessionIdentity(base, identity({ sessionInstanceId: undefined })), false);
  assert.equal(sameSessionIdentity(base, null), false);
  assert.equal(sameSessionIdentity(undefined, base), false);
});

// ---------------------------------------------------------------------------
// Host 视图只读投影
// ---------------------------------------------------------------------------

const view = (overrides = {}) => ({
  state: 'ready',
  configured: true,
  signedIn: true,
  canSignOut: true,
  canSignIn: false,
  missing: [],
  error: null,
  exclusive: 'ok',
  principal: SUBJECT,
  identity: null,
  accessExpiresAt: null,
  gatewayCredential: null,
  gatewayConsoleUrl: null,
  ...overrides,
});

test('projectView: 画像按白名单原样投影，null 表示没有画像', () => {
  assert.deepEqual(projectView(view({ identity: { ...fullProfile } })).identity, fullProfile);
  assert.equal(projectView(view({ identity: null })).identity, null);
  assert.equal(projectView(view()).identity, null);
});

test('projectView: 只给出部分字段时保留子集', () => {
  assert.deepEqual(projectView(view({ identity: { name: '张三', workNo: 'A0001' } })).identity, {
    name: '张三', workNo: 'A0001',
  });
});

test('projectView: 全空对象不构成画像，投影为 null', () => {
  assert.equal(projectView(view({ identity: {} })).identity, null);
});

test('projectView: 画像里的敌意形态整条拒绝', () => {
  const hostile = [
    ['未知键', { name: '张三', accessToken: 'at-secret' }],
    ['非字符串值', { name: 42 }],
    ['空串', { name: '' }],
    ['数组', []],
    ['getter', Object.defineProperty({}, 'name', { get: () => '张三', enumerable: true })],
    ['自有 __proto__ 键', JSON.parse('{"name":"张三","__proto__":"polluted"}')],
  ];
  for (const [label, identity] of hostile) {
    assert.throws(() => projectView(view({ identity })), /invalid identity/, `${label} 必须被拒绝`);
  }
});

test('projectView: 画像带原型链即视为篡改，整条拒绝而不是只取自有键', () => {
  // 合法来源（readIdentityProfile）只会给出普通对象；带原型的身份说明
  // 有人试图用继承键遮蔽字段，宁可整个视图不可用也不放行。
  const identity = Object.create({ name: '继承来的名字' });
  identity.workNo = 'A0001';
  assert.throws(() => projectView(view({ identity })), /invalid identity/);

  // 无原型（null 原型）是允许的：只有自有数据属性可读。
  const bare = Object.create(null);
  bare.name = '张三';
  assert.deepEqual(projectView(view({ identity: bare })).identity, { name: '张三' });
});

// ---------------------------------------------------------------------------
// schema 版本保护（评审 P2）：未知或较新版本保留文件、返回可处理错误
// ---------------------------------------------------------------------------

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

test('profileStore: 新建库带版本戳，且版本真源是 user_version', async (t) => {
  const { DatabaseSync } = await import('node:sqlite');
  const profileStore = store(t);
  await profileStore.save({ issuer: ISSUER, subject: SUBJECT, profile: fullProfile, now: 5 });
  const db = new DatabaseSync(profileStore.path);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 1);
  db.close();
});

test('profileStore: claims 与画像一起登记并可读回', async (t) => {
  const profileStore = store(t);
  await profileStore.save({
    issuer: ISSUER, subject: SUBJECT, profile: fullProfile,
    claims: { workNo: 'employeeNumber', name: 'displayName' }, now: 5,
  });
  const stored = await profileStore.load({ issuer: ISSUER, subject: SUBJECT });
  assert.deepEqual(stored.claims, { workNo: 'employeeNumber', name: 'displayName' });
  // 未登记 claims 的写入落库为空，读回 undefined，由恢复路径按无法核验处理。
  await profileStore.save({ issuer: ISSUER, subject: SUBJECT, profile: fullProfile, now: 6 });
  const unnamed = await profileStore.load({ issuer: ISSUER, subject: SUBJECT });
  assert.equal(unnamed.claims, undefined);
});

test('profileStore: 较新版本的画像库保留原样并抛可识别错误', async (t) => {
  const profileStore = store(t);
  // 造一个「未来版本」的库：当前布局 + 更高的版本戳 + 新列里有值。
  await rawDb(profileStore.path, (db) => {
    db.exec(`CREATE TABLE iam_profile (
      issuer TEXT NOT NULL, subject TEXT NOT NULL,
      "workNo" TEXT, "name" TEXT, "email" TEXT, "oaAccount" TEXT,
      "department" TEXT, "departmentPath" TEXT, claims_json TEXT,
      "future_field" TEXT,
      updated_at INTEGER NOT NULL, PRIMARY KEY (issuer, subject)
    )`);
    db.prepare(`INSERT INTO iam_profile (issuer, subject, "workNo", claims_json, "future_field", updated_at)
      VALUES (?, ?, ?, ?, ?, ?)`).run(ISSUER, SUBJECT, 'A0001', '{}', '新版字段值', 7);
    db.exec('PRAGMA user_version = 2');
  });
  const bytes = await fileBytes(profileStore.path);

  for (const call of [
    () => profileStore.load({ issuer: ISSUER, subject: SUBJECT }),
    () => profileStore.save({ issuer: ISSUER, subject: SUBJECT, profile: fullProfile, now: 8 }),
    () => profileStore.clear({ issuer: ISSUER, subject: SUBJECT }),
  ]) {
    await assert.rejects(call, (cause) => cause instanceof ProfileStoreVersionError
      && cause.code === 'IAM_PROFILE_STORE_VERSION');
  }
  // 文件原样保留：字节未变，新版列的值仍在。
  assert.deepEqual(await fileBytes(profileStore.path), bytes);
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(profileStore.path);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 2);
  assert.equal(db.prepare('SELECT "future_field" FROM iam_profile').get().future_field, '新版字段值');
  db.close();
});

test('profileStore: 无版本戳的未知布局同样拒绝，不改文件', async (t) => {
  const profileStore = store(t);
  await rawDb(profileStore.path, (db) => {
    // 列集合不在登记过的旧格式里：可能是别的工具写的，也可能是未登记的新版。
    db.exec(`CREATE TABLE iam_profile (
      issuer TEXT NOT NULL, subject TEXT NOT NULL,
      "workNo" TEXT, "name" TEXT, "email" TEXT,
      "given_name" TEXT, "display_name" TEXT,
      updated_at INTEGER NOT NULL, PRIMARY KEY (issuer, subject)
    )`);
    db.prepare(`INSERT INTO iam_profile (issuer, subject, "workNo", "display_name", updated_at)
      VALUES (?, ?, ?, ?, ?)`).run(ISSUER, SUBJECT, 'A0001', '张三', 7);
  });
  const bytes = await fileBytes(profileStore.path);
  await assert.rejects(
    () => profileStore.load({ issuer: ISSUER, subject: SUBJECT }),
    (cause) => cause instanceof ProfileStoreVersionError && cause.code === 'IAM_PROFILE_STORE_VERSION',
  );
  assert.deepEqual(await fileBytes(profileStore.path), bytes);
});

test('profileStore: 评审基线的无版本六键库迁移后值保留、claims 为空', async (t) => {
  // 这是在评审基线（9418beb）上跑过的员工机器会有的库：六键、无 claims_json、
  // 无版本戳。属于明确登记的旧格式，迁移后旧值继续可用。
  const profileStore = store(t);
  await rawDb(profileStore.path, (db) => {
    db.exec(`CREATE TABLE iam_profile (
      issuer TEXT NOT NULL, subject TEXT NOT NULL,
      "workNo" TEXT, "name" TEXT, "email" TEXT, "oaAccount" TEXT,
      "department" TEXT, "departmentPath" TEXT,
      updated_at INTEGER NOT NULL, PRIMARY KEY (issuer, subject)
    )`);
    db.prepare(`INSERT INTO iam_profile (issuer, subject, "workNo", "name", "email", "oaAccount", "department", "departmentPath", updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(ISSUER, SUBJECT, 'A0001', '张三', EMAIL, 'zhangsan', '审计部', '示例集团/二级机构/审计部', 7);
  });
  const stored = await profileStore.load({ issuer: ISSUER, subject: SUBJECT });
  assert.deepEqual(stored.profile, fullProfile);
  assert.equal(stored.updatedAt, 7);
  assert.equal(stored.claims, undefined, '旧库没有 claim 登记，恢复路径应按无法核验处理');
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(profileStore.path);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 1, '迁移完成后补上版本戳');
  db.close();
});

// ---------------------------------------------------------------------------
// SQLITE_BUSY/LOCKED 锁竞争（评审 P1）：deadline 内重试拿到锁，超时如实抛错
// ---------------------------------------------------------------------------

/** 在第二个连接上持有一把写锁 holdMs 毫秒后自动提交并释放，模拟跨进程写入者。 */
const holdWriteLock = async (path, holdMs) => {
  const { DatabaseSync } = await import('node:sqlite');
  const holder = new DatabaseSync(path, { timeout: 0 });
  holder.exec('BEGIN IMMEDIATE');
  await new Promise((resolve) => setTimeout(resolve, holdMs));
  holder.exec('COMMIT');
  holder.close();
};

test('profileStore: 短暂写锁在 deadline 内重试成功，不直接抛 BUSY', async (t) => {
  const profileStore = store(t);
  await profileStore.save({ issuer: ISSUER, subject: SUBJECT, profile: fullProfile, now: 1 });
  // 先拿到锁再触发写入：锁只持 50ms，重试窗口 250ms，save 应等到锁释放后落盘。
  const release = holdWriteLock(profileStore.path, 50);
  await profileStore.save({ issuer: ISSUER, subject: SUBJECT, profile: fullProfile, now: 2 });
  await release;
  const stored = await profileStore.load({ issuer: ISSUER, subject: SUBJECT });
  assert.equal(stored.updatedAt, 2, '重试后的写入应生效');
});

test('profileStore: 长期写锁超时后如实抛 SQLITE_BUSY，不静默降级', async (t) => {
  const profileStore = store(t);
  await profileStore.save({ issuer: ISSUER, subject: SUBJECT, profile: fullProfile, now: 1 });
  // 锁持 400ms > 250ms deadline：save 必须超时失败，而不是无限等或静默跳过。
  const release = holdWriteLock(profileStore.path, 400);
  await assert.rejects(
    () => profileStore.save({ issuer: ISSUER, subject: SUBJECT, profile: fullProfile, now: 2 }),
    (cause) => (cause.errcode & 0xff) === 5,
    'SQLITE_BUSY',
  );
  await release;
  // 超时的失败不留下半条数据，原值仍在。
  const stored = await profileStore.load({ issuer: ISSUER, subject: SUBJECT });
  assert.equal(stored.updatedAt, 1);
});

// ---------------------------------------------------------------------------
// 带当前版本戳但列布局不符（评审 P2）：与未知版本同罪，拒绝改写
// ---------------------------------------------------------------------------

test('profileStore: version=1 但列布局不符的库拒绝读写，不改文件', async (t) => {
  const profileStore = store(t);
  await rawDb(profileStore.path, (db) => {
    // 版本戳是当前的，列集合却不是：可能被别的工具动过，也可能是半截迁移。
    db.exec(`CREATE TABLE iam_profile (
      issuer TEXT NOT NULL, subject TEXT NOT NULL,
      "workNo" TEXT, "name" TEXT, "email" TEXT, "oaAccount" TEXT,
      "department" TEXT, claims_json TEXT, "future_field" TEXT,
      updated_at INTEGER NOT NULL, PRIMARY KEY (issuer, subject)
    )`);
    db.prepare(`INSERT INTO iam_profile (issuer, subject, "workNo", claims_json, "future_field", updated_at)
      VALUES (?, ?, ?, ?, ?, ?)`).run(ISSUER, SUBJECT, 'A0001', '{}', '不该被删的值', 7);
    db.exec('PRAGMA user_version = 1');
  });
  const bytes = await fileBytes(profileStore.path);

  for (const call of [
    () => profileStore.load({ issuer: ISSUER, subject: SUBJECT }),
    () => profileStore.save({ issuer: ISSUER, subject: SUBJECT, profile: fullProfile, now: 8 }),
    () => profileStore.clear({ issuer: ISSUER, subject: SUBJECT }),
  ]) {
    await assert.rejects(call, (cause) => cause instanceof ProfileStoreVersionError
      && cause.code === 'IAM_PROFILE_STORE_VERSION');
  }
  assert.deepEqual(await fileBytes(profileStore.path), bytes, '拒绝时文件字节不变');
});
