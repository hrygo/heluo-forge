/**
 * 凭据存取：插件侧只认 `ctx.credentials` 这一个 seam，不落任何明文文件。
 *
 * 两种键空间，别混：
 *   - `CredentialRef`：引用名，用来问"这个名字后面是什么"。应用密钥（`docs_appKey`）走这里。
 *   - `CredentialKey`：`<scope>/<id>`，用来存"本插件持有的授权记录"。token 走这里。
 *
 * 宿主把 `CredentialKey` / `CredentialRef` 做成 branded type，但运行时就是字符串；
 * 插件不 import 宿主包（与 forge-gitee 一致，全部靠 ctx 注入），所以这里直接拼字符串。
 * 格式仍是 `scope/id`，`scope` 用包名去掉 `@heluo/` 的部分。
 *
 * 写入只用 `modifyRecord`：它是跨进程串行化的唯一写路径，一次 `read` + 一次 `write`
 * 之间会被别的窗口插队，直接覆盖会互相作废对方刚刷出来的 token。
 */

import { DocsError, KIND, REASON } from './errors.mjs';

export const STORE_SCOPE = 'forge-docs';
export const SESSION_ID = 'session';
/** 下载基线的记录 id。与授权记录分开存：它不含 token，但也不该和 token 一起被清掉。 */
export const BASELINE_ID = 'baselines';

/** 记录格式版本。结构变更时靠它判断要不要丢弃旧记录。 */
export const RECORD_VERSION = 1;

function storeKey(id = SESSION_ID) {
  return `${STORE_SCOPE}/${id}`;
}

function requireSeam(credentials) {
  if (
    !credentials
    || typeof credentials.readRecord !== 'function'
    || typeof credentials.modifyRecord !== 'function'
    || typeof credentials.deleteRecord !== 'function'
  ) {
    throw new DocsError('DOCS_CREDENTIALS_UNAVAILABLE', '凭据服务不可用，无法保存或读取授权', {
      kind: KIND.AUTH,
      reason: REASON.CREDENTIALS_UNAVAILABLE,
    });
  }
  return credentials;
}

/**
 * @param {{
 *   credentials: object,
 *   id?: string,
 *   kind?: string,
 * }} deps
 *
 * `kind` 是记录类型标签。同一个凭据库里会放两类记录：
 *   - `grant`     授权记录（含 token），key 为 `forge-docs/session`
 *   - `baseline`  下载基线（只含 fileId/版本/时间/哈希），key 为 `forge-docs/baselines`
 *
 * 分开的原因：断开连接要清掉 token，但基线记录的是"这份文件我下载时是什么状态"，
 * 属于用户的工作上下文，不该随一次登出消失。两者混在一条记录里，`clear()` 就必然
 * 二选一，要么丢基线，要么留 token。
 */
export function createTokenStore({ credentials, id = SESSION_ID, kind = 'grant' }) {
  const key = storeKey(id);

  return {
    key,

    /**
     * 读授权记录。返回 `payload` 或 `undefined`。
     *
     * 只接受 `kind: 'grant'`：同一个 key 下若被写成了 `api-key` 记录，说明有人手工改过存储，
     * 这时按"没有授权"处理并要求重新登录，而不是尝试解释一个不属于本插件格式的载荷。
     */
    async read() {
      const seam = requireSeam(credentials);
      const record = await seam.readRecord(key);
      if (!record || record.kind !== kind) return undefined;
      const payload = record.payload;
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return undefined;
      if (payload.v !== RECORD_VERSION) return undefined;
      return payload;
    },

    /**
     * 以"读—改—写"事务方式更新记录。`mutate` 收到当前 payload（可能 undefined），
     * 返回新 payload；返回 undefined 表示删除。
     *
     * @param {(current: object | undefined) => object | undefined} mutate
     */
    async update(mutate) {
      const seam = requireSeam(credentials);
      return seam.modifyRecord(key, async (current) => {
        const base = current && current.kind === kind ? current.payload : undefined;
        const usable = base && typeof base === 'object' && base.v === RECORD_VERSION ? base : undefined;
        const next = await mutate(usable);
        if (next === undefined) return undefined;
        return { kind, payload: { ...next, v: RECORD_VERSION } };
      });
    },

    /** 彻底断开：删除记录。私有化无撤销端点，这就是"断开"的全部含义。 */
    async clear() {
      const seam = requireSeam(credentials);
      await seam.deleteRecord(key);
    },
  };
}

/**
 * 下载基线：记录「这份云文档我下载时是什么状态」。
 *
 * 上传时判断「别人改过没有」全靠它——没有基线，客户端只看到一份同名文件，
 * 既不知道它是不是自己传的，也不知道它比自己手上这份新还是旧，只能一律报
 * 「无法确认」。有了基线，才能给出 `same_as_baseline` / `others_after_download`
 * 这种可决策的结论。
 *
 * 只存四个字段，且**不含 token、不含姓名**：`version` / `mtime` / `sha256` / `at`。
 * 键是 `file_id`，所以文件被移动或改名都不影响比对。
 *
 * 上限 200 条：这是工作上下文而不是账本，超过就按最旧淘汰。不设上限会在长期使用后
 * 让这条记录无限增长，而它每次读写都要走一次 `modifyRecord`。
 */
export function createBaselineStore({ credentials, limit = 200 }) {
  const store = createTokenStore({ credentials, id: BASELINE_ID, kind: 'baseline' });

  return {
    /** @returns {Promise<{ version?: number|string, mtime?: string, sha256?: string, at?: number } | null>} */
    async get(fileId) {
      const id = String(fileId ?? '');
      if (id === '') return null;
      const record = await store.read();
      const item = record?.items?.[id];
      return item && typeof item === 'object' && !Array.isArray(item) ? item : null;
    },

    async set(fileId, data) {
      const id = String(fileId ?? '');
      if (id === '') return;
      await store.update((current) => {
        const items = { ...(current?.items ?? {}) };
        items[id] = {
          version: data?.version ?? null,
          mtime: String(data?.mtime ?? ''),
          sha256: String(data?.sha256 ?? ''),
          at: Number(data?.at ?? Date.now()),
        };
        const keys = Object.keys(items);
        if (keys.length > limit) {
          keys
            .sort((a, b) => Number(items[a]?.at ?? 0) - Number(items[b]?.at ?? 0))
            .slice(0, keys.length - limit)
            .forEach((key) => delete items[key]);
        }
        return { ...(current ?? {}), items };
      });
    },

    async remove(fileId) {
      const id = String(fileId ?? '');
      if (id === '') return;
      await store.update((current) => {
        if (!current?.items || current.items[id] === undefined) return current ?? { items: {} };
        const items = { ...current.items };
        delete items[id];
        return { ...current, items };
      });
    },
  };
}

/**
 * 按引用读一个密钥（默认 `docs_appKey`，即后台的 SK / `client_secret`）。
 *
 * **每次用到时现读，不在启动时读入后沿用**（插件规范 P11 最后一条）：密钥轮换后
 * 下一次签名就该用新值，而不是等用户重启 DSH。所以调用方拿到的是一个 getter，
 * 不是一个值——这一点由 `signer.mjs` / `oauth.mjs` 保证。
 *
 * 走**凭据库**而不是配置：配置会进 profile、进 `--dump-config` 输出、进补丁层文件，
 * 三处都是明文落盘。`config.mjs` 现在显式**拒绝**配置里出现 `appKey`，就是为了不留这条后路。
 *
 * @param {{ credentials: object, refName: string }} deps
 * @returns {Promise<string>} 取不到返回 `''`（由调用方决定是报错还是降级）
 */
export async function readSecret({ credentials, refName }) {
  const seam = requireSeam(credentials);
  if (typeof seam.resolve !== 'function') {
    throw new DocsError('DOCS_CREDENTIALS_UNAVAILABLE', '凭据服务不支持按引用解析密钥', {
      kind: KIND.AUTH,
      reason: REASON.CREDENTIALS_UNAVAILABLE,
    });
  }
  const resolved = await seam.resolve(refName);
  const value = typeof resolved === 'string' ? resolved : resolved?.value;
  if (typeof value !== 'string') return '';
  return value.trim();
}
