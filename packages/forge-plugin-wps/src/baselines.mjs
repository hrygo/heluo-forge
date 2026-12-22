/**
 * 下载基线的**状态文件**存储（设计 V0.5 §6 / §5.2）。
 *
 * 为什么从凭据库迁出来：
 *   基线记录的是「这份云文档我下载时是什么状态」——fileId / 版本 / 修改时间 / sha256，
 *   既不是 token 也不是密钥。放进凭据库会把「断开连接清 token」与「基线属于工作上下文」
 *   两件生命周期不同的事绑在一起，而且让凭据库假装是一个 KV 账本。V0.5 起它落到
 *   Profile 数据目录下的普通 JSON 文件 `forge-docs/baselines.json`。
 *
 * 三条硬约束：
 *   1. **原子写**：临时文件 + fsync + rename。进程被杀或写一半断电时，要么旧文件完整、
 *      要么新文件完整，绝不会出现半个 JSON 让下次加载炸掉。
 *   2. **仅当前用户可读写**：目录 0700、文件 0600（mask 由调用进程的 umask 再收紧）。
 *   3. **有界**：上限 200 条，按 `at` 最近使用时间 LRU 淘汰，不让工作上下文无限增长。
 *
 * 失败降级（REQ-17 / 设计 §8）：`profileContext` 缺失、目录不可写、文件损坏都
 * **不阻断**上传下载——冲突判定退化为没有基线（落 `unknown`），并通过 `onUnavailable`
 * 记一次 `docs.baseline.store_unavailable`（reason: no-profile / io / corrupt）。
 * 宁可如实说「无法确认」，也不冒充「没变过」。
 *
 * 旧版存在凭据库 `forge-docs/baselines` 的记录**不读取、不迁移**：那份数据不可信
 * （可能被当作 token 一起清掉），留着让它自然消失即可。
 */

import { mkdir, readFile, writeFile, rename, unlink, open } from 'node:fs/promises';
import { join, dirname } from 'node:path';

export const BASELINE_DIR = 'forge-docs';
export const BASELINE_FILE = 'baselines.json';
export const DEFAULT_BASELINE_LIMIT = 200;

/**
 * 从 `profileContext` 解析基线数据目录。
 *
 * 宿主 `profileContext` 主要是扁平 `.dir`（见 gitee/devops 的同名实现）；设计文档
 * 额外允许 `home`（个别宿主形状），所以先 home 后 dir。两者都没有时返回 null，
 * 由调用方降级为无基线。
 *
 * @param {object|null|undefined} profileContext
 * @returns {string|null} 基线文件路径
 */
export function baselinePathOf(profileContext) {
  if (!profileContext || typeof profileContext !== 'object') return null;
  const home = typeof profileContext.home === 'string' ? profileContext.home.trim() : '';
  const dir = typeof profileContext.dir === 'string' ? profileContext.dir.trim() : '';
  const base = home !== '' ? home : dir;
  if (base === '') return null;
  return join(base, BASELINE_DIR, BASELINE_FILE);
}

/**
 * @param {{
 *   profileContext: object|null,
 *   limit?: number,
 *   onUnavailable?: (reason: string) => void,
 *   now?: () => number,
 * }} deps
 */
export function createFileBaselineStore({
  profileContext,
  limit = DEFAULT_BASELINE_LIMIT,
  onUnavailable = () => {},
  now = () => Date.now(),
} = {}) {
  const path = baselinePathOf(profileContext);
  const cap = Number.isInteger(limit) && limit > 0 ? limit : DEFAULT_BASELINE_LIMIT;
  let warned = false;

  function degrade(reason) {
    // 同一进程只记一次：目录持续不可写时，每次下载都刷一条日志没有信息量。
    if (!warned) {
      warned = true;
      try {
        onUnavailable(reason);
      } catch {
        // 日志不可用不影响功能
      }
    }
  }

  if (path === null) {
    degrade('no-profile');
  }

  /** 读整份状态文件。返回 `{ items }`，损坏/不可读返回 null。 */
  async function load() {
    if (path === null) return null;
    try {
      const text = await readFile(path, 'utf8');
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        degrade('corrupt');
        return null;
      }
      const items = parsed.items;
      if (!items || typeof items !== 'object' || Array.isArray(items)) {
        degrade('corrupt');
        return null;
      }
      return { items };
    } catch (err) {
      const code = err?.code;
      if (code === 'ENOENT') return { items: {} };
      degrade('corrupt');
      return null;
    }
  }

  /** 原子写：临时文件 → fsync → rename。失败时清理临时文件并降级。 */
  async function save(items) {
    if (path === null) return;
    const dir = dirname(path);
    const tmp = `${path}.${process.pid}.${now()}.tmp`;
    let handle;
    try {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      handle = await open(tmp, 'w', 0o600);
      await handle.writeFile(JSON.stringify({ v: 1, items }), 'utf8');
      await handle.sync();
      await handle.close();
      handle = null;
      await rename(tmp, path);
    } catch {
      if (handle) {
        try {
          await handle.close();
        } catch {
          // 忽略
        }
      }
      try {
        await unlink(tmp);
      } catch {
        // 临时文件可能没创建成功
      }
      degrade('io');
      return;
    }
  }

  return {
    /** 状态文件路径，供诊断/测试；无 profile 时为 null。 */
    path,

    /** @returns {Promise<object|null>} */
    async get(fileId) {
      const id = String(fileId ?? '');
      if (id === '') return null;
      const state = await load();
      if (state === null) return null;
      const item = state.items[id];
      return item && typeof item === 'object' && !Array.isArray(item) ? item : null;
    },

    async set(fileId, data) {
      const id = String(fileId ?? '');
      if (id === '') return;
      const state = (await load()) ?? { items: {} };
      const items = { ...state.items };
      items[id] = {
        version: data?.version ?? null,
        mtime: String(data?.mtime ?? ''),
        sha256: String(data?.sha256 ?? ''),
        at: Number(data?.at ?? now()),
      };
      const keys = Object.keys(items);
      if (keys.length > cap) {
        keys
          .sort((a, b) => Number(items[a]?.at ?? 0) - Number(items[b]?.at ?? 0))
          .slice(0, keys.length - cap)
          .forEach((key) => delete items[key]);
      }
      await save(items);
    },

    async remove(fileId) {
      const id = String(fileId ?? '');
      if (id === '') return;
      const state = await load();
      if (state === null || state.items[id] === undefined) return;
      const items = { ...state.items };
      delete items[id];
      await save(items);
    },
  };
}
