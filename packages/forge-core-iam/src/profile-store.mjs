// 用户画像的本地持久化（issue #877）。
//
// 独立于 credentials.sqlite：画像是 PII，不是凭据。物理隔离让两者互不争锁，
// 也让「画像库里绝无令牌」这条边界由文件本身保证，而不是靠调用方自觉。
//
// 表只存 profileFields 投影出的字符串字段与元数据；写入前按
// PROFILE_FIELD_KEYS 白名单过滤，任何令牌、授权码、原始 UserInfo 响应都
// 进不来。身份键为 issuer + subject，切换账号即换行，不会串号展示。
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
 * 建表与读写共用一把 SQLite 锁。与 session-renewal-log 相同的做法：
 * 拒绝带 journal/WAL 伴随文件的路径，超时后如实抛错，不静默降级。
 */
async function withDatabase(path, write) {
  const { DatabaseSync } = await import('node:sqlite');
  await mkdir(resolve(path, '..'), { recursive: true, mode: 0o700 });
  const [existing, ...companions] = await Promise.all(
    ['', '-journal', '-wal', '-shm'].map((suffix) => regularFile(`${path}${suffix}`)),
  );
  if (companions.some(Boolean)) throw new Error('invalid profile store coordinator');
  if (!existing) {
    try { writeFileSync(path, '', { flag: 'wx', mode: 0o600 }); }
    catch (cause) { if (cause.code !== 'EEXIST') throw cause; }
  }
  const db = new DatabaseSync(path, { timeout: 0 });
  try {
    db.exec('PRAGMA journal_mode = MEMORY');
    const deadline = performance.now() + LOCK_WAIT_MS;
    for (;;) {
      try { db.exec('BEGIN IMMEDIATE'); break; }
      catch (cause) {
        const primaryCode = cause.errcode & 0xff;
        if (primaryCode !== SQLITE_BUSY && primaryCode !== SQLITE_LOCKED) throw cause;
        const wait = Math.min(LOCK_RETRY_MS, deadline - performance.now());
        if (wait <= 0) throw cause;
        await sleep(wait, undefined, { ref: false });
        if (performance.now() >= deadline) throw cause;
      }
    }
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
  const columns = PROFILE_COLUMNS.map((key) => `"${key}" TEXT`).join(', ');
  db.exec(`CREATE TABLE IF NOT EXISTS iam_profile (
    issuer TEXT NOT NULL,
    subject TEXT NOT NULL,
    ${columns},
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (issuer, subject)
  )`);
  migrateSchema(db);
}

/**
 * 字段白名单变更后的表迁移。
 *
 * CREATE TABLE IF NOT EXISTS 对已存在的表是空操作：旧库少了 departmentPath 列，
 * 后续 INSERT 会直接报 no such column；旧库多出的 position 列则会把已作废的
 * 岗位值留在库里（PII 残留）。这里按 PRAGMA table_info 比对实际列，不一致就
 * 在同一个事务里重建表，只搬还在白名单内的列。
 *
 * 画像是 UserInfo 的本地缓存，删掉的列不再属于契约，不做保留。
 */
function migrateSchema(db) {
  const actual = db.prepare('PRAGMA table_info(iam_profile)').all().map((row) => row.name);
  const expected = ['issuer', 'subject', ...PROFILE_COLUMNS, 'updated_at'];
  if (actual.length === expected.length && expected.every((name) => actual.includes(name))) return;

  const columns = PROFILE_COLUMNS.map((key) => `"${key}" TEXT`).join(', ');
  const carried = PROFILE_COLUMNS.filter((key) => actual.includes(key)).map((key) => `"${key}"`);
  db.exec(`CREATE TABLE iam_profile_migrated (
    issuer TEXT NOT NULL,
    subject TEXT NOT NULL,
    ${columns},
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (issuer, subject)
  )`);
  if (carried.length > 0) {
    const list = carried.join(', ');
    db.exec(`INSERT INTO iam_profile_migrated (issuer, subject, ${list}, updated_at)
      SELECT issuer, subject, ${list}, updated_at FROM iam_profile`);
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

export function createProfileStore({
  home = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh'),
  path = join(resolve(home), DB_FILE_NAME),
} = {}) {
  return {
    path,

    /** 登录成功或重新登录时写入/更新；同一身份覆盖旧值。 */
    async save({ issuer, subject, profile, now = Date.now() }) {
      const row = identityPart(issuer, 'issuer');
      const who = identityPart(subject, 'subject');
      if (profile === null || typeof profile !== 'object' || Array.isArray(profile)) {
        throw new TypeError('profile must be a plain record');
      }
      const values = profileValues(profile);
      if (Object.values(values).every((value) => value === null)) return false;
      const placeholders = PROFILE_COLUMNS.map(() => '?').join(', ');
      const assignments = PROFILE_COLUMNS.map((key) => `"${key}" = excluded."${key}"`).join(', ');
      await withDatabase(path, (db) => {
        ensureSchema(db);
        db.prepare(`INSERT INTO iam_profile (issuer, subject, ${PROFILE_COLUMNS.map((k) => `"${k}"`).join(', ')}, updated_at)
          VALUES (?, ?, ${placeholders}, ?)
          ON CONFLICT (issuer, subject) DO UPDATE SET ${assignments}, updated_at = excluded.updated_at`)
          .run(row, who, ...PROFILE_COLUMNS.map((key) => values[key]), now);
      });
      return true;
    },

    /** 重启恢复会话时先读缓存立即展示；查不到返回 undefined，不伪造空画像。 */
    async load({ issuer, subject }) {
      const row = identityPart(issuer, 'issuer');
      const who = identityPart(subject, 'subject');
      return withDatabase(path, (db) => {
        ensureSchema(db);
        const record = db.prepare(`SELECT ${PROFILE_COLUMNS.map((k) => `"${k}"`).join(', ')}, updated_at
          FROM iam_profile WHERE issuer = ? AND subject = ?`).get(row, who);
        if (!record) return undefined;
        const profile = {};
        for (const key of PROFILE_COLUMNS) {
          const value = record[key];
          if (typeof value === 'string' && value.length > 0) profile[key] = value;
        }
        if (Object.keys(profile).length === 0) return undefined;
        return Object.freeze({ profile: Object.freeze(profile), updatedAt: record.updated_at });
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
