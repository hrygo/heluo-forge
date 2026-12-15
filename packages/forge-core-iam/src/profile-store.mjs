// 用户画像的本地持久化（issue #877）。
//
// 独立于 credentials.sqlite：画像是 PII，不是凭据。物理隔离让两者互不争锁，
// 也让「画像库里绝无令牌」这条边界由文件本身保证，而不是靠调用方自觉。
//
// 表只存 profileFields 投影出的字符串字段与元数据；写入前按
// PROFILE_FIELD_KEYS 白名单过滤，任何令牌、授权码、原始 UserInfo 响应都
// 进不来。身份键为 issuer + subject，切换账号即换行，不会串号展示。
//
// 采集时使用的 claim 映射记录在 claims_json 列：恢复会话按当前映射逐键
// 核对，claim 变了对应缓存即失效（评审 P2），旧值不进视图。
import { writeFileSync } from 'node:fs';
import { lstat, mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { PROFILE_FIELD_KEYS } from './userinfo.mjs';

const DB_FILE_NAME = 'forge-iam-profile.sqlite';
const LOCK_WAIT_MS = 250;
const LOCK_RETRY_MS = 10;
const SQLITE_BUSY = 5;
const SQLITE_LOCKED = 6;
const MAX_IDENTITY_PART = 512;

// 画像列与 PROFILE_FIELD_KEYS 一一对应；加键必须同时改这两处，
// 否则新字段会被静默丢弃（测试按此断言）。
const PROFILE_COLUMNS = Object.freeze([...PROFILE_FIELD_KEYS]);

/**
 * 画像库 schema 版本（评审 P2）。真源是 PRAGMA user_version，不碰 SQLite
 * 内部的 schema_version。只有明确登记过的旧格式才允许迁移；版本未知或高于
 * 当前支持范围时停止读写，保留文件并抛出可识别的 ProfileStoreVersionError，
 * 不做删库重建或静默降级（docs/engineering/sqlite-storage-conventions.md §5）。
 */
const SCHEMA_VERSION = 1;

// 当前版本的完整列布局。带版本戳的库必须逐列吻合，否则同样视为未知格式。
const CURRENT_LAYOUT = Object.freeze(['issuer', 'subject', ...PROFILE_COLUMNS, 'claims_json', 'updated_at']);

// 明确支持的旧格式（无版本戳）。逐个登记：登记过的迁移到当前布局，
// 只搬仍存在的列；没登记过的（包括带未知列的）一律拒绝，避免「打开一次
// 就删掉新版列」这类数据损失。
const KNOWN_PAST_LAYOUTS = [
  // 评审基线（9418beb）写出的库：六键、无 claims_json、无版本戳。
  ['issuer', 'subject', ...PROFILE_COLUMNS, 'updated_at'],
  // 评审基线之前的草稿：带已作废的 position 列。
  ['issuer', 'subject', 'workNo', 'name', 'email', 'oaAccount', 'department', 'position', 'updated_at'],
  // 更早的三键草稿。
  ['issuer', 'subject', 'workNo', 'name', 'email', 'updated_at'],
];

/** 画像库版本不可识别：文件已保留，调用方应停写并提示升级程序。 */
export class ProfileStoreVersionError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'ProfileStoreVersionError';
    this.code = 'IAM_PROFILE_STORE_VERSION';
    this.details = details;
  }
}

function tableColumns(db) {
  return db.prepare('PRAGMA table_info(iam_profile)').all().map((row) => row.name);
}

function sameLayout(actual, expected) {
  return actual.length === expected.length && expected.every((name) => actual.includes(name));
}

/** 只接受非空字符串；身份键长度受限，避免把异常输入写进索引。 */
function identityPart(value, label) {
  if (typeof value !== 'string' || value.length === 0) throw new TypeError(`profile identity needs a ${label}`);
  if (value.length > MAX_IDENTITY_PART) throw new TypeError(`profile identity ${label} is too long`);
  return value;
}

async function regularFile(path) {
  const file = await lstat(path).catch((cause) => {
    if (cause.code !== 'ENOENT') throw cause;
  });
  if (file && (!file.isFile() || file.nlink !== 1)) throw new Error('invalid profile store file type');
  return file;
}

/**
 * SQLITE_BUSY/LOCKED 锁重试：deadline 内按固定步进等待，超时如实抛错，
 * 不静默降级。journal_mode 与 BEGIN IMMEDIATE 一样可能被跨进程连接
 * 竞争（评审 P1），统一走这条重试路径。
 */
async function withBusyRetry(operation) {
  const deadline = performance.now() + LOCK_WAIT_MS;
  for (;;) {
    try { return operation(); }
    catch (cause) {
      const primaryCode = cause.errcode & 0xff;
      if (primaryCode !== SQLITE_BUSY && primaryCode !== SQLITE_LOCKED) throw cause;
      const wait = Math.min(LOCK_RETRY_MS, deadline - performance.now());
      if (wait <= 0) throw cause;
      await sleep(wait, undefined, { ref: false });
      if (performance.now() >= deadline) throw cause;
    }
  }
}

/**
 * 建表与读写共用一把 SQLite 锁。画像库存真实数据页（CREATE/INSERT/DELETE），
 * 不再用 session-renewal-log 的 MEMORY 回滚日志——那对 0 字节纯锁文件无妨，
 * 但真实数据表在断电/强杀时无法回滚；标准 DELETE 模式由 SQLite 在下次打开
 * 时自动回滚遗留 -journal，自愈且不触碰文件头。-journal/-wal/-shm 是合法
 * 伴随文件，不再拒绝（评审 P1）；超时后如实抛错，不静默降级。
 */
async function withDatabase(path, write) {
  const { DatabaseSync } = await import('node:sqlite');
  await mkdir(resolve(path, '..'), { recursive: true, mode: 0o700 });
  if (!(await regularFile(path))) {
    try { writeFileSync(path, '', { flag: 'wx', mode: 0o600 }); }
    catch (cause) { if (cause.code !== 'EEXIST') throw cause; }
  }
  const db = new DatabaseSync(path, { timeout: 0 });
  try {
    // 版本门先于任何写动作（评审 P1）：不可识别的版本在触碰 journal、事务
    // 或布局之前就拒绝，保证「拒绝时文件字节不变」的契约。
    await withBusyRetry(() => {
      const { user_version: version } = db.prepare('PRAGMA user_version').get();
      if (version > SCHEMA_VERSION || version < 0) {
        throw new ProfileStoreVersionError('profile store was written by a newer version', { version, supported: SCHEMA_VERSION });
      }
      const exists = db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'iam_profile'`).get();
      if (!exists && version !== 0) {
        throw new ProfileStoreVersionError('profile store table is missing', { version });
      }
    });
    await withBusyRetry(() => db.exec('BEGIN IMMEDIATE'));
    let result;
    try {
      result = await write(db);
      db.exec('COMMIT');
    } catch (cause) {
      // 回滚失败不掩盖原始错误：close() 仍会丢弃未提交的事务。
      try { db.exec('ROLLBACK'); } catch { /* the original cause wins */ }
      throw cause;
    }
    return result;
  } finally {
    db.close();
  }
}

function ensureSchema(db) {
  const { user_version: version } = db.prepare('PRAGMA user_version').get();
  // 与 withDatabase 的版本门一致（评审 P1）：版本检查先于存在性检查，
  // 「表不存在」分支绝不能新建空表并把版本戳降级覆写。
  if (version > SCHEMA_VERSION || version < 0) {
    throw new ProfileStoreVersionError('profile store was written by a newer version', { version, supported: SCHEMA_VERSION });
  }
  const exists = db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'iam_profile'`).get();
  if (!exists) {
    if (version !== 0) {
      throw new ProfileStoreVersionError('profile store table is missing', { version });
    }
    createCurrentLayout(db);
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    return;
  }
  if (version === SCHEMA_VERSION) {
    // 带当前版本戳但列布局不符：同样按未知格式处理，不得改写。
    const actual = tableColumns(db);
    if (!sameLayout(actual, CURRENT_LAYOUT)) {
      throw new ProfileStoreVersionError('profile store layout does not match its version stamp', { version, actual });
    }
    return;
  }
  // 无版本戳的旧库：只迁移明确登记过的旧布局。
  const actual = tableColumns(db);
  if (!KNOWN_PAST_LAYOUTS.some((layout) => sameLayout(actual, layout))) {
    throw new ProfileStoreVersionError('unknown profile store layout', { version: 0, actual });
  }
  migrateLegacy(db, actual);
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
}

function createCurrentLayout(db) {
  const columns = PROFILE_COLUMNS.map((key) => `"${key}" TEXT`).join(', ');
  db.exec(`CREATE TABLE iam_profile (
    issuer TEXT NOT NULL,
    subject TEXT NOT NULL,
    ${columns},
    claims_json TEXT,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (issuer, subject)
  )`);
}

/**
 * 已登记旧格式到当前布局的迁移：同事务内重建表，只搬两侧都有的列。
 * 画像是 UserInfo 的本地缓存，删掉的列不再属于契约，不做保留；旧库没有
 * claims_json，迁过来的行 claims 为空，恢复路径会按「无法核验」处理。
 */
function migrateLegacy(db, actual) {
  const columns = PROFILE_COLUMNS.map((key) => `"${key}" TEXT`).join(', ');
  const carried = PROFILE_COLUMNS.filter((key) => actual.includes(key)).map((key) => `"${key}"`);
  db.exec(`CREATE TABLE iam_profile_migrated (
    issuer TEXT NOT NULL,
    subject TEXT NOT NULL,
    ${columns},
    claims_json TEXT,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (issuer, subject)
  )`);
  if (carried.length > 0) {
    const list = carried.join(', ');
    db.exec(`INSERT INTO iam_profile_migrated (issuer, subject, ${list}, claims_json, updated_at)
      SELECT issuer, subject, ${list}, NULL, updated_at FROM iam_profile`);
  }
  db.exec('DROP TABLE iam_profile');
  db.exec('ALTER TABLE iam_profile_migrated RENAME TO iam_profile');
}

/**
 * 白名单过滤：只留已知键的非空字符串，未知键与令牌一律丢弃。
 *
 * 全空白串按缺失处理：上游 projectUserInfo 已经 trim 过，这里再守一道，
 * 免得一个只含空格的值落库后在界面上显示成「有名字」的空行。
 */
function profileValues(profile) {
  const values = {};
  for (const key of PROFILE_COLUMNS) {
    const value = profile?.[key];
    values[key] = typeof value === 'string' && value.trim().length > 0 ? value : null;
  }
  return values;
}

/** claim 映射序列化：只留键名为已知画像键的字符串值，供恢复时逐键核对。 */
function claimsJson(claims) {
  if (claims === undefined || claims === null) return null;
  if (typeof claims !== 'object' || Array.isArray(claims)) {
    throw new TypeError('claims must be a plain record when provided');
  }
  const known = {};
  for (const key of PROFILE_COLUMNS) {
    const value = claims[key];
    if (value !== undefined) known[key] = value;
  }
  return JSON.stringify(known);
}

function parseClaimsJson(raw) {
  if (typeof raw !== 'string' || raw.length === 0) return undefined;
  try {
    const parsed = JSON.parse(raw);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    return parsed;
  } catch { return undefined; }
}

export function createProfileStore({
  home = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh'),
  path = join(resolve(home), DB_FILE_NAME),
} = {}) {
  return {
    path,

    /** 登录成功或重新登录时写入/更新；同一身份覆盖旧值。claims 是采集时用的键→claim 映射。 */
    async save({ issuer, subject, profile, claims, now = Date.now() }) {
      const row = identityPart(issuer, 'issuer');
      const who = identityPart(subject, 'subject');
      if (profile === null || typeof profile !== 'object' || Array.isArray(profile)) {
        throw new TypeError('profile must be a plain record');
      }
      const values = profileValues(profile);
      const storedClaims = claimsJson(claims);
      if (Object.values(values).every((value) => value === null)) return false;
      const placeholders = PROFILE_COLUMNS.map(() => '?').join(', ');
      const assignments = PROFILE_COLUMNS.map((key) => `"${key}" = excluded."${key}"`).join(', ');
      await withDatabase(path, (db) => {
        ensureSchema(db);
        db.prepare(`INSERT INTO iam_profile (issuer, subject, ${PROFILE_COLUMNS.map((k) => `"${k}"`).join(', ')}, claims_json, updated_at)
          VALUES (?, ?, ${placeholders}, ?, ?)
          ON CONFLICT (issuer, subject) DO UPDATE SET ${assignments}, claims_json = excluded.claims_json, updated_at = excluded.updated_at`)
          .run(row, who, ...PROFILE_COLUMNS.map((key) => values[key]), storedClaims, now);
      });
      return true;
    },

    /**
     * 重启恢复会话时先读缓存立即展示；查不到返回 undefined，不伪造空画像。
     * claims 是落盘时登记的键→claim 映射，供恢复按当前映射逐键核对；旧格式
     * 迁移来的行 claims 为 undefined，由调用方按无法核验处理。
     */
    async load({ issuer, subject }) {
      const row = identityPart(issuer, 'issuer');
      const who = identityPart(subject, 'subject');
      // 文件不存在时直接返回：恢复是纯读路径，不建库、不创建文件、不抢写锁（评审 P1）。
      if (!(await regularFile(path))) return undefined;
      return withDatabase(path, (db) => {
        ensureSchema(db);
        const record = db.prepare(`SELECT ${PROFILE_COLUMNS.map((k) => `"${k}"`).join(', ')}, claims_json, updated_at
          FROM iam_profile WHERE issuer = ? AND subject = ?`).get(row, who);
        if (!record) return undefined;
        const profile = {};
        for (const key of PROFILE_COLUMNS) {
          const value = record[key];
          if (typeof value === 'string' && value.length > 0) profile[key] = value;
        }
        if (Object.keys(profile).length === 0) return undefined;
        return Object.freeze({
          profile: Object.freeze(profile),
          claims: parseClaimsJson(record.claims_json),
          updatedAt: record.updated_at,
        });
      });
    },

    /** 退出登录时清理该身份；下一个账号读不到上一账号的任何字段。 */
    async clear({ issuer, subject }) {
      const row = identityPart(issuer, 'issuer');
      const who = identityPart(subject, 'subject');
      return withDatabase(path, (db) => {
        ensureSchema(db);
        const result = db.prepare('DELETE FROM iam_profile WHERE issuer = ? AND subject = ?').run(row, who);
        return result.changes > 0;
      });
    },
  };
}

export const PROFILE_STORE_FILE_NAME = DB_FILE_NAME;
export const PROFILE_STORE_COLUMNS = PROFILE_COLUMNS;
export const PROFILE_STORE_SCHEMA_VERSION = SCHEMA_VERSION;
