/**
 * 云文档业务请求的**唯一出口**：除本模块外，插件里不允许对 `ksoBaseUrl` 发 fetch。
 *
 * 三条纪律，任何一条破了都会出现"最难自查"的故障：
 *   1. **uri 只组一次**。签名与发送共用同一个字符串变量，绝不各自拼 query——
 *      `KSO-1` 待签串里 uri 是逐字节比对的，差一个 `%20` 与 `+` 就 401，而错误信息不会说是编码问题。
 *   2. **每个请求都签名**。签名常开（设计 §1.1），不存在"有时不带签名头"的分支。
 *   3. **宽进严出**。真实响应形状尚未核验（§12），所以解包容忍多种包裹层；但吐给工具面
 *      的对象形状是固定的，卡片与日志都只依赖这一种形状。
 *
 * 超时不重试：读操作重试收益低，且每次重试还要多走一次签名与租约（设计 §7）。
 */

import { createHash } from 'node:crypto';
import { DocsError, KIND, REASON, fromFetchError, fromHttpStatus } from './errors.mjs';

/**
 * 私有化网关的路径前缀。
 *
 * 官方文档对每个业务接口都写「配置域名 + `/openapi` + `/v7/...`」，但同时写明
 * 「配置域名 + `/openapi` 不参与签名」。也就是说：
 *
 *   - **实际请求的 URL** 是 `{ksoBaseUrl}/openapi/v7/...`
 *   - **参与 HMAC 的 RequestURI** 只有 `/v7/...`
 *
 * 这两者一旦写成同一个变量，只会有两种结果：少了前缀 → 404「文档不存在或已被删除」；
 * 前缀进了签名 → 401「签名或 token 无效」。两种都不像配置问题，所以在 `request()` 里
 * 显式拆成 `signUri` 与 `url` 两个值，任何改动都必须同时看这一行注释。
 */
export const API_PREFIX = '/openapi';

/**
 * 数据面超时（上传投递 / 下载正文流）的默认值。
 *
 * 配置层已给 `transferTimeoutMs` 默认 300000，但 kso-client 也被测试与内嵌调用方
 * 直接用最小 config 构造，那里未必带这个字段。取不到时按同一默认值兜底，
 * 不要回落到控制面的 15s——那会让大文件必现超时。
 */
export const DEFAULT_TRANSFER_TIMEOUT_MS = 300000;
function transferTimeoutOf(config) {
  const n = Number(config?.transferTimeoutMs);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_TRANSFER_TIMEOUT_MS;
}

/**
 * 条目字段映射表。`primary` 是**文档与内网实测确认**的字段名，`fallbacks` 是历史兜底。
 *
 * 为什么要有这张表，而不是继续写 `pickString(node.a, node.b, node.c)`：
 *
 *   字段名写错**不会报错**，只会静默为空。`link_url` 那次就是这样——响应体里明明有，
 *   代码没认，界面上表现为"没有链接""没有修改时间"，看起来像权限问题或数据问题。
 *   同理 `file_type`（下划线风格）长期没被认，文件夹判断只能靠 `type` 兜着，一旦某版本
 *   只回 `file_type`，整个列表的文件夹都会显示成文件、点进去必失败。
 *
 * 所以规则改成：**主字段缺失时用兜底，但兜底必须留痕**；主字段和兜底全落空、而原始对象
 * 里存在形似字段时，再报一条"疑似漏认"。三条路都能在日志里看见，就不再有静默失败。
 */
const ITEM_FIELDS = Object.freeze({
  id: { primary: 'id', fallbacks: ['fileId', 'fileid', 'docId'] },
  name: { primary: 'name', fallbacks: ['fname', 'fileName', 'title'] },
  // 官方是 `file_type`（下划线风格，与 `user_name` / `allotee_type` 一致）。
  kind: { primary: 'file_type', fallbacks: ['type', 'fileType'] },
  size: { primary: 'size', fallbacks: ['fileSize', 'fsize'] },
  mtime: {
    primary: 'mtime',
    fallbacks: ['updated_at', 'modified_at', 'modifiedTime', 'updateTime', 'utime'],
  },
  // `link_url` 是官方「获取子文件列表」与「获取文件信息」的分享链接字段（下划线风格）。
  // 不凭空猜私有化别名：字段漏认会静默丢链接，所以只保留通用兜底，并由
  // `docs.item.field_unmapped` 在日志里点名未识别的形似 key。
  url: { primary: 'link_url', fallbacks: ['url', 'linkUrl', 'webUrl', 'shareUrl'] },
  // 官方同表还有 `shared`（是否已开启分享）。false 表示服务端没给分享链接，
  // 界面应明确显示「未开启分享」，而不是留白或去补查一个不存在的链接。
  shared: { primary: 'shared', fallbacks: [] },
  version: { primary: 'version', fallbacks: ['revision', 'ver'] },
  owner: { primary: 'owner', fallbacks: ['creator', 'creatorName', 'userName'] },
  path: { primary: 'path', fallbacks: ['fullPath', 'parentPath'] },
  // 父目录 id。同名检测用 `/v7/files/search` 精确查名后，需要在结果里按父目录过滤
  // （并非所有实例都支持在 search 上带 parentId 限定）。字段名各版本不一，一并兜底。
  parentId: { primary: 'parent_id', fallbacks: ['parentId', 'folder_id', 'folderId'] },
  // 搜索接口的结果对象可能带 drive_id；缺链接时靠它补查 meta，不用再猜/再列一次盘。
  driveId: { primary: 'drive_id', fallbacks: ['driveId'] },
});

/** 数组字段名。`items` 是实测确认的那一个，其余保留只为不因版本差异静默返回空列表。 */
const LIST_KEYS = ['items', 'list', 'files', 'children', 'records', 'entries'];

/** 元素可能被包的字段名（设计 §5.2：搜索的 items 比 children 多包一层）。 */
const WRAP_KEYS = ['file', 'doc', 'document', 'item', 'node', 'entry'];

function pickString(...candidates) {
  for (const value of candidates) {
    if (typeof value === 'string' && value !== '') return value;
  }
  return '';
}

function pickNumber(...candidates) {
  for (const value of candidates) {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return 0;
}

/**
 * 按映射表取一个字段，并报告它是怎么取到的。
 *
 * @returns {{ value: unknown, via: 'primary'|'fallback'|'missing' }}
 */
function readField(node, spec) {
  const primary = node[spec.primary];
  if (primary !== undefined && primary !== null && primary !== '') {
    return { value: primary, via: 'primary' };
  }
  for (const key of spec.fallbacks) {
    const v = node[key];
    if (v !== undefined && v !== null && v !== '') return { value: v, via: 'fallback', key };
  }
  return { value: undefined, via: 'missing' };
}

/** 各字段的"形似 key"提示词，用来发现映射表没覆盖的字段名。 */
const FIELD_HINTS = Object.freeze({
  url: /link|url|href/iu,
  kind: /type/iu,
  mtime: /time|date/iu,
  size: /size|length/iu,
  name: /name|title/iu,
  version: /version|revision/iu,
});

/**
 * 找出「看起来像目标字段、但映射表和兜底都没覆盖」的 key。
 *
 * 只回 key 名，不回值——值是文件名、时间、链接，都不该进日志。这条是 `link_url`
 * 与 `file_type` 两次漏认的产物：下次官方再加字段，日志会直接点名，不用靠人猜。
 */
export function suspectKeys(node, field) {
  const pattern = FIELD_HINTS[field];
  const spec = ITEM_FIELDS[field];
  if (!pattern || !spec) return [];
  const known = new Set([spec.primary, ...spec.fallbacks]);
  return Object.keys(node).filter((key) => pattern.test(key) && !known.has(key));
}

/**
 * 从任意包裹层里取出条目数组。
 *
 * 之所以写成"猜"，是因为 `items[]` 的实际包裹层数还没核验（§12）。写成猜的代价是可能
 * 藏住契约变化；收益是不会因为多一层 `data` 就静默返回空列表——空列表是最难自查的结果，
 * 用户看到"没搜到"，日志里也没有错误。
 */
export function extractItems(payload, depth = 0) {
  if (payload === null || payload === undefined || depth > 4) return [];
  if (Array.isArray(payload)) return payload;
  if (typeof payload !== 'object') return [];
  for (const key of LIST_KEYS) {
    if (Array.isArray(payload[key])) return payload[key];
  }
  if (payload.data !== undefined) return extractItems(payload.data, depth + 1);
  if (payload.result !== undefined) return extractItems(payload.result, depth + 1);
  return [];
}

/**
 * 时间字段归一成 ISO 字符串。
 *
 * 官方 `mtime` / `ctime` 是 **int64 秒**，不是字符串；早期实现用 `pickString` 取，
 * 数字会被直接丢掉，界面上就是「修改时间空着」。同时容忍毫秒与 ISO 文本。
 */
export function formatTime(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const ms = value < 1e12 ? value * 1000 : value;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? '' : d.toISOString();
  }
  if (typeof value === 'string' && value !== '') {
    if (/^\d{9,13}$/u.test(value)) return formatTime(Number(value));
    return value;
  }
  return '';
}

/**
 * 把一条原始记录压成固定形状。取不到名字的对象视为无效条目，直接丢弃。
 *
 * @param {object} raw 响应里的一个条目
 * @param {(event: string, fields: object) => void} [onWarn]
 *   兜底命中与疑似漏认的出口。传了就留痕，不传就静默——**生产路径必须传**，
 *   否则字段名写错仍然只会表现为"这一列空着"。
 */
export function normalizeItem(raw, onWarn) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  let node = raw;
  for (const key of WRAP_KEYS) {
    if (raw[key] && typeof raw[key] === 'object' && !Array.isArray(raw[key])) {
      node = raw[key];
      break;
    }
  }

  // 一次遍历取值，同时决定要不要告警：分两遍读同一张表容易漏掉新增字段。
  const got = {};
  for (const [field, spec] of Object.entries(ITEM_FIELDS)) {
    got[field] = readField(node, spec);
  }

  if (onWarn) {
    for (const [field, r] of Object.entries(got)) {
      if (r.via === 'fallback') {
        onWarn('docs.item.fallback_field', { field, used: r.key, expected: ITEM_FIELDS[field].primary });
        continue;
      }
      if (r.via !== 'missing') continue;
      // 落空本身多半正常（`path` / `owner` / `version` 常常没有）。只有原始对象里
      // 存在形似字段时才算"漏认"——那才是代码该改的信号。
      const suspects = suspectKeys(node, field);
      if (suspects.length > 0) onWarn('docs.item.field_unmapped', { field, keys: suspects });
    }
  }

  const name = pickString(got.name.value, raw.name);
  if (name === '') return null;

  const creator = node.created_by && typeof node.created_by === 'object' ? node.created_by : {};
  const kind = pickString(got.kind.value);
  const versionValue = got.version.value;

  return {
    id: pickString(got.id.value, raw.id) || name,
    name,
    isDir: node.isDir === true || kind === 'folder' || kind === 'dir',
    size: pickNumber(got.size.value),
    mtime: formatTime(got.mtime.value),
    // 官方把创建者放在 `created_by.name` 里，与平铺的 `owner` 不是一回事，单独优先。
    owner: pickString(creator.name, got.owner.value),
    path: pickString(got.path.value),
    // 官方 `version` 是整数，`pickString` 会把它当"没给"。版本号丢失只影响卡片上的一行，
    // 但它是判断"这份文件是不是我看的那一版"的唯一依据，所以单独兜一下。
    revision:
      typeof versionValue === 'string'
        ? versionValue
        : Number.isFinite(Number(versionValue)) && versionValue !== undefined && versionValue !== null
          ? String(versionValue)
          : '',
    // 三态：true / false / null（服务端未给该字段）。仅 false 有业务含义。
    shared: got.shared.value === true ? true : got.shared.value === false ? false : null,
    // 未开启分享时不给链接，避免卡片与模型回复出现「未开启分享」却又附一条打开链接的矛盾。
    url: got.shared.value === false ? '' : pickString(got.url.value),
    driveId: pickString(got.driveId.value),
    parentId: pickString(got.parentId.value),
  };
}

export function extractTotal(payload, fallback) {
  if (!payload || typeof payload !== 'object') return fallback;
  for (const key of ['total', 'totalCount', 'count']) {
    const n = Number(payload[key]);
    if (Number.isFinite(n)) return n;
  }
  if (payload.data && typeof payload.data === 'object') return extractTotal(payload.data, fallback);
  return fallback;
}

export function extractCursor(payload) {
  if (!payload || typeof payload !== 'object') return '';
  // `next_page_token` 是官方分页字段（云文档列表统一游标），其余是历史兼容。
  for (const key of ['next_page_token', 'nextCursor', 'next', 'cursor']) {
    const v = payload[key];
    if (typeof v === 'string' && v !== '') return v;
  }
  if (payload.data && typeof payload.data === 'object') return extractCursor(payload.data);
  return '';
}

/** 组 query。用 encodeURIComponent 而非 URLSearchParams：后者把空格编成 `+`。 */
export function buildUri(path, query) {
  const entries = Object.entries(query ?? {}).filter(
    ([, v]) => v !== undefined && v !== null && v !== '',
  );
  if (entries.length === 0) return path;
  const qs = entries
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join('&');
  return `${path}?${qs}`;
}

/**
 * @param {{
 *   config: { ksoBaseUrl: string, httpTimeoutMs: number },
 *   broker: { getAccessToken: Function },
 *   signer: { headersFor: Function },
 *   logger?: (event: string, fields: object) => void,
 * }} deps
 */
export function createKsoClient({ config, broker, signer, logger, signal, check }) {
  function requestSignal(ms) {
    check?.();
    const timeout = AbortSignal.timeout(ms);
    return signal ? AbortSignal.any([signal, timeout]) : timeout;
  }

  const root = config.ksoBaseUrl.replace(/\/+$/, '');
  // 前缀可配：私有化是 `/openapi`，公有云（`openapi.wps.cn`）应为空串。
  const prefix = config.apiPrefix ?? API_PREFIX;

  /**
   * 字段映射告警的**进程内去重**。
   *
   * 一页 50 条、每条都报一次，等于把日志淹掉；而"这个版本不认某字段"是个**全局事实**，
   * 报一次就够定位。去重键带上 `used` / `keys`，是为了让"换了兜底字段"也能单独出现。
   */
  const warnedFields = new Set();
  const warnOnce = (event, fields) => {
    const key = `${event}|${fields.field}|${fields.used ?? ''}|${(fields.keys ?? []).join(',')}`;
    if (warnedFields.has(key)) return;
    warnedFields.add(key);
    logger?.(event, fields);
  };

  async function request(path, { method = 'GET', query, body, tool = '', raw = false, accessToken } = {}) {
    // `signUri` 不含 `/openapi`，`url` 含；两者必须来自同一个 `buildUri` 结果，
    // 只是拼 URL 时补前缀——不要各自拼 query，否则签名与发送会差一个字节。
    check?.();
    const signUri = buildUri(path, query);
    const url = `${root}${prefix}${signUri}`;
    // 显式 token 只给登录链路用：换票刚拿到 token、还没落库，此时 `broker.getAccessToken()`
    // 必然抛 NOT_LOGGED_IN——这正是"授权成功但设置页没有用户名"的根因。
    const grant = accessToken ? { accessToken } : await broker.getAccessToken();

    /*
     * body **只序列化一次**，签名与发送共用同一个字符串。
     * `KSO-1` 的待签串里含 `sha256(Body)`：若签名时用 `JSON.stringify(obj)`、发送时再
     * 序列化一次，键序或空格差一点，签名就对不上，而服务端只会回 401「签名无效」。
     * 与 uri 的"只组一次"是同一条纪律。
     */
    const payload = body === undefined || body === null ? null : JSON.stringify(body);
    const contentType = payload === null ? '' : 'application/json';

    const signHeaders = await signer.headersFor({
      method, uri: signUri, body: payload, contentType,
    });

    const headers = {
      Authorization: `Bearer ${grant.accessToken}`,
      ...signHeaders,
    };
    if (payload !== null) headers['content-type'] = contentType;

    const requestAbort = requestSignal(config.httpTimeoutMs);
    let res;
    try {
      res = await fetch(url, {
        method,
        headers,
        body: payload ?? undefined,
        signal: requestAbort,
      });
    } catch (err) {
      throw fromFetchError(err, { tool });
    }

    if (raw) {
      if (!res.ok) throw fromHttpStatus(res.status, await safeText(res), { tool });
      return res;
    }

    const text = await res.text();
    let parsed = null;
    try {
      parsed = text === '' ? null : JSON.parse(text);
    } catch {
      parsed = text;
    }
    if (!res.ok) throw fromHttpStatus(res.status, parsed, { tool });

    // 200 里套业务错误码：私有化实例常见这种形状，不识别会当成空结果。
    const bizCode = parsed && typeof parsed === 'object' ? Number(parsed.code ?? parsed.errCode) : NaN;
    if (Number.isFinite(bizCode) && bizCode !== 0 && bizCode !== 200 && bizCode !== 1000) {
      throw fromHttpStatus(res.status, parsed, { tool });
    }
    logger?.('docs.kso.ok', { tool, path, uriPath: signUri.split('?')[0], status: res.status });
    return parsed;
  }

  /**
   * 带 JSON body 的 POST。薄封装，只是把"写请求都带 body"这件事写明白。
   *
   * 上传的两个接口（request_upload / commit_upload）都要 JSON body，而 body 必须
   * 参与签名——所以它们不能另起一条 fetch，只能回到 `request()`。
   */
  function requestJson(path, { method = 'POST', body, tool = '' } = {}) {
    return request(path, { method, body, tool });
  }

  return {
    /**
     * 当前用户。用来判定登录是否真的可用，也是 userKey 的来源。
     *
     * `accessToken` 只给登录链路用：那时 token 还没写进 store，走 broker 会抛
     * NOT_LOGGED_IN，结果是昵称永远为空、设置页只剩一个 `—`。
     */
    async whoami({ accessToken } = {}) {
      // 官方响应是 `data.{avatar, company_id, id, user_name}`——字段是 `user_name`，
      // 不是 `name`/`userName`。但私有化各版本会再套一层（`data.user.*`）或换写法
      // （`user_id`、`nick_name`），所以这里不按单一形状取：
      //   1. 先定"数据根"：`data` → `user` → 整个 body；
      //   2. 再往下探一层：`user` / `profile`（有就取，没有就用数据根自己）；
      //   3. 取值时数据根也参与，避免昵称在外层、id 在里层这种混排。
      // 任何一层取不到都不报错——设置页显示 id 或 `—` 都比抛错好。
      const body = await request('/v7/' + 'users/current', { tool: 'whoami', accessToken });
      const asObject = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : null);
      const root = asObject(body?.data) ?? asObject(body?.user) ?? asObject(body) ?? {};
      const node = asObject(root.user) ?? asObject(root.profile) ?? root;
      const pick = (...values) => pickString(...values);
      return {
        id: pick(node.id, node.userId, node.user_id, node.accountId, node.account_id, root.id, root.user_id),
        name: pick(
          node.user_name, node.name, node.userName, node.nick_name, node.nickName,
          node.displayName, node.display_name, node.real_name, node.realName,
          root.user_name, root.name,
        ),
        // 企业自建账号 ID（实测内网返回的就是工号）。它是**唯一**能与 IAM
        // `principal.subject` 做硬校验的字段：KSO 侧靠统一认证把两者对上，
        // 客户端只负责比对，不重复建映射。
        // 各私有化版本写法不一，`ex_user_id` 之外还见过 external/third/employee 几类。
        exUserId: pick(
          node.ex_user_id, node.exUserId, node.exuser_id,
          node.external_user_id, node.externalUserId,
          node.third_user_id, node.thirdUserId,
          node.employee_no, node.employeeNo,
          root.ex_user_id, root.exUserId,
        ),
        companyId: pick(node.company_id, node.companyId, root.company_id),
        scopes: Array.isArray(node.scopes) ? node.scopes : [],
        // 只给排障用：昵称落空时靠它定位真实键名（不含值）。
        keys: [...new Set([...Object.keys(node), ...Object.keys(root)])].slice(0, 40),
      };
    },

    /**
     * 盘列表。**这是 driveId 的唯一合法来源。**
     *
     * 不能从 `/v7` 用户接口里猜：用户对象没有 `driveId` 字段（官方文档的"获取盘列表"
     * 才是入口）。猜空的后果不是报错，而是拼出 `/v7/drives//files/0/children` 这种路径，
     * 服务端回一句"盘不存在"，看起来像权限问题。
     *
     * `allotee_type` 必填：`user` 个人盘 / `group` 用户组盘 / `app` 应用盘。个人盘取第一条即可。
     */
    async listDrives({ pageSize = 100 } = {}) {
      // 两条官方入口都要试：
      //   `/v7/drives?allotee_type=user`  —— 按归属人取盘
      //   `/v7/drives/authorized`         —— 按「操作者授权记录」取盘
      // 私有化各版本对这两条的开放情况不同，文档对两者的权限都标 `kso.drive.readwrite`。
      // 403/404 时换下一条；其他错误（401、5xx）直接抛，重试没有意义。
      const attempts = [
        { path: '/v7/drives', query: { allotee_type: 'user', page_size: pageSize } },
        { path: '/v7/drives/authorized', query: { page_size: pageSize } },
      ];

      let lastError = null;
      for (const attempt of attempts) {
        try {
          const body = await request(attempt.path, { query: attempt.query, tool: 'drives' });
          const items = extractItems(body)
            .map((raw) => {
              const creator = raw.created_by && typeof raw.created_by === 'object' ? raw.created_by : {};
              return {
                id: pickString(raw.id),
                name: pickString(raw.name),
                alloteeType: pickString(raw.allotee_type, raw.alloteeType),
                // 个人盘的 `allotee_id` 就是用户 id：某些私有化版本没有用户接口（`users/current`），
                // 这时它是「我是谁」的唯一来源，所以一并带出来。
                alloteeId: pickString(raw.allotee_id, raw.alloteeId),
                owner: pickString(creator.name, raw.owner),
              };
            })
            .filter((item) => item.id !== '');
          if (items.length > 0) {
            // 个人盘优先：`allotee_type === 'user'` 的那条才是「我的云盘」。
            const personal = items.filter((item) => item.alloteeType === 'user');
            const ordered = personal.length > 0 ? [...personal, ...items] : items;
            return { items: ordered, nextCursor: extractCursor(body) };
          }
          lastError = new DocsError('DOCS_NO_DRIVE', '账号下没有可访问的云盘', {
            kind: KIND.PERMISSION,
            reason: REASON.PERMISSION_DENIED,
            detail: { tried: attempts.map((a) => a.path) },
          });
        } catch (err) {
          lastError = err;
          const status = Number(err?.status ?? 0);
          if (status !== 403 && status !== 404) throw err;
        }
      }
      throw lastError ?? new DocsError('DOCS_NO_DRIVE', '账号下没有可访问的云盘', {
        kind: KIND.PERMISSION,
        reason: REASON.PERMISSION_DENIED,
      });
    },

    /**
     * 列目录。第二个路径参数是 **parent_id（目录 id）**，根目录固定传 `0`。
     *
     * 早期实现把用户可读的 `path` 直接塞进这个位置，根目录就成了 `files/%2F/children`，
     * 必 404。官方没有「路径 → id」的接口，所以工具面只暴露 `parentId`。
     */
    async listChildren({ driveId, parentId = '0', pageSize = 50, pageToken = '' }) {
      const pid = parentId === '' || parentId === '/' ? '0' : String(parentId);
      const base = `/v7/drives/${encodeURIComponent(driveId)}/files/${encodeURIComponent(pid)}/children`;
      const body = await request(base, {
        query: { page_size: pageSize, page_token: pageToken },
        tool: 'list',
      });
      const items = extractItems(body);
      return {
        items: items.map((raw) => normalizeItem(raw, warnOnce)).filter(Boolean),
        total: extractTotal(body, items.length),
        nextCursor: extractCursor(body),
      };
    },

    /**
     * 搜索。`type` 是**搜索范围**而不是文件类型：`file_name` / `content` / `all`，
     * 官方标为必填；分页同样用 `page_size` + `page_token`。
     *
     * V0.5 同名检测走这里做精确名查询：`parentId` 可选，实例支持目录限定时带上可
     * 缩小范围；不支持的实例会忽略该参数（此时调用方在结果里按 parentId 再过滤）。
     */
    async search({ keyword, type = 'all', pageSize = 20, pageToken = '', parentId = '' }) {
      const body = await request('/v7/files/search', {
        query: {
          keyword,
          type,
          page_size: pageSize,
          page_token: pageToken,
          ...(parentId !== '' && parentId !== undefined && parentId !== null ? { parent_id: parentId } : {}),
        },
        tool: 'search',
      });
      const items = extractItems(body);
      return {
        items: items.map((raw) => normalizeItem(raw, warnOnce)).filter(Boolean),
        total: extractTotal(body, items.length),
        nextCursor: extractCursor(body),
      };
    },

    async meta({ driveId, fileId }) {
      const base = driveId
        ? `/v7/drives/${encodeURIComponent(driveId)}/files/${encodeURIComponent(fileId)}/meta`
        : `/v7/files/${encodeURIComponent(fileId)}/meta`;
      const body = await request(base, { tool: 'meta' });
      const node = (body && typeof body === 'object' && (body.data ?? body.file ?? body)) || {};
      const item = normalizeItem(node);
      if (!item) {
        throw new DocsError('DOCS_PAYLOAD_SHAPE', '文档详情返回了无法识别的结构', {
          kind: KIND.PARAM,
          reason: REASON.PAYLOAD_SHAPE,
          detail: { tool: 'meta' },
        });
      }
      // 有些实例把 link_url 放在 data 包裹层之外；节点里没取到时再读一次顶层，
      // 否则列表补查链接会静默落空（文件条目没有「打开」链接）。
      if (item.url === '' && body && typeof body === 'object' && body !== node) {
        const top = readField(body, ITEM_FIELDS.url);
        if (typeof top.value === 'string' && top.value !== '') item.url = top.value;
      }
      return item;
    },

    /**
     * 两跳下载：先取预签名地址，再直连取字节。
     *
     * 第二跳**不带** Bearer 与签名头——预签名地址自带凭证，多带反而可能被对象存储拒绝。
     * 但它仍然走本模块，因为"唯一出口"约束的是"谁能发请求"，不是"每个请求都签名"。
     */
    async download({ driveId, fileId }) {
      const base = driveId
        ? `/v7/drives/${encodeURIComponent(driveId)}/files/${encodeURIComponent(fileId)}/download`
        : `/v7/files/${encodeURIComponent(fileId)}/download`;
      const body = await request(base, { tool: 'download' });
      const node = (body && typeof body === 'object' && (body.data ?? body)) || {};
      const url = pickString(node.url, node.downloadUrl, node.link, node.presignedUrl);
      if (url === '') {
        throw new DocsError('DOCS_PAYLOAD_SHAPE', '下载接口没有返回下载地址', {
          kind: KIND.PARAM,
          reason: REASON.PAYLOAD_SHAPE,
          detail: { tool: 'download' },
        });
      }
      const name = pickString(node.name, node.fname, node.fileName) || fileId;
      return { url, name };
    },

    /** 直连取字节。返回 Buffer 与 sha256，落盘由工具层决定。 */
    async fetchBytes(url, { maxBytes = 512 * 1024 * 1024, tool = 'download' } = {}) {
      let res;
      let timer;
      try {
        // 数据面用独立超时：超时即中止流，fromFetchError 把 TimeoutError/AbortError
        // 收敛成 DOCS_TIMEOUT（reason NETWORK_TIMEOUT），不自动重试。
        timer = AbortSignal.timeout(transferTimeoutOf(config));
        res = await fetch(url, { signal: timer });
      } catch (err) {
        throw fromFetchError(err, { tool });
      }
      if (!res.ok) throw fromHttpStatus(res.status, await safeText(res), { tool });
      const declared = Number(res.headers.get('content-length'));
      if (Number.isFinite(declared) && declared > maxBytes) {
        // 已知超限就别开始读正文。
        try {
          await res.body?.cancel?.();
        } catch {
          // 取消失败不影响拒绝
        }
        throw new DocsError('DOCS_TOO_LARGE', `文件超过 ${Math.floor(maxBytes / 1024 / 1024)}MB，未下载`, {
          kind: KIND.PARAM,
          reason: REASON.PAYLOAD_SHAPE,
          detail: { bytes: declared },
        });
      }
      const tooLarge = (bytes) => new DocsError('DOCS_TOO_LARGE', '文件超出下载上限，未保存', {
        kind: KIND.PARAM,
        reason: REASON.PAYLOAD_SHAPE,
        detail: { bytes },
      });
      let buf;
      const reader = res.body && typeof res.body.getReader === 'function' ? res.body.getReader() : null;
      if (reader) {
        // 流式累计：超过 maxBytes 立刻取消读取，不把整份超大文件收进内存后再判超限。
        const chunks = [];
        let total = 0;
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value) continue;
            total += value.byteLength;
            if (total > maxBytes) {
              try {
                await reader.cancel();
              } catch {
                // 取消失败（连接已断）不影响超限结论
              }
              throw tooLarge(total);
            }
            chunks.push(Buffer.from(value));
          }
        } catch (err) {
          if (err instanceof DocsError) throw err;
          throw fromFetchError(err, { tool });
        }
        buf = Buffer.concat(chunks, total);
      } else {
        // 兼容没有 ReadableStream 的响应实现（测试替身/裁剪过的 fetch）。
        buf = Buffer.from(await res.arrayBuffer());
        if (buf.byteLength > maxBytes) throw tooLarge(buf.byteLength);
      }
      return { bytes: buf, sha256: createHash('sha256').update(buf).digest('hex') };
    },

    /**
     * 列完一整个目录（自动翻页）。
     *
     * 上传前找同名文件靠它，而不是靠 `check_name`：`check_name` 需要
     * `v7.0.2607.20260723` 及以后，私有化实例普遍落后；`children` 从
     * `v7.0.2501a.20250116` 就有。**能用的接口优先于精确的接口**——只给一个
     * 「名字是否已存在」的布尔值也不够，我们还要拿同名文件的 `fileId` 去看版本。
     *
     * `maxPages` 是硬上限：目录里有几万条时不该为了找一个名字把整个盘翻一遍。
     * 翻到上限还没找到，就按「没找到」处理，并在返回里标 `truncated` 让上层知道
     * 结论可能是错的（宁可让上层多问一句，也不要静默当成安全）。
     */
    async listAllChildren({ driveId, parentId = '0', maxPages = 5, pageSize = 200 }) {
      const pid = parentId === '' || parentId === '/' ? '0' : String(parentId);
      const base = `/v7/drives/${encodeURIComponent(driveId)}/files/${encodeURIComponent(pid)}/children`;
      const all = [];
      let cursor = '';
      let pages = 0;
      let truncated = false;
      for (; pages < maxPages; pages += 1) {
        const body = await request(base, {
          query: { page_size: pageSize, page_token: cursor },
          tool: 'list',
        });
        all.push(...extractItems(body).map((raw) => normalizeItem(raw, warnOnce)).filter(Boolean));
        cursor = extractCursor(body);
        if (cursor === '') break;
      }
      if (cursor !== '') truncated = true;
      return { items: all, pages, truncated };
    },

    /**
     * 文件版本列表。
     *
     * 需要 `kso.file_version.read`，且实例 ≥ `v7.0.2509.20250925`。**拿不到不算错误**：
     * 上传的冲突判定在「没有版本信息」时要退化成 `unknown` 而不是报错——用户仍然可以
     * 上传，只是提示的措辞会从「别人改过」变成「无法确认」。
     */
    async versions({ driveId, fileId }) {
      const base = driveId
        ? `/v7/drives/${encodeURIComponent(driveId)}/files/${encodeURIComponent(fileId)}/versions`
        : `/v7/files/${encodeURIComponent(fileId)}/versions`;
      try {
        const body = await request(base, { tool: 'versions' });
        return { ok: true, payload: body };
      } catch (err) {
        const status = Number(err?.status ?? 0);
        const code = Number(err?.detail?.ksoCode ?? 0);
        // 403/404 与「版本过低」都当成"这个实例没有版本能力"，而不是致命错误。
        const unavailable = status === 403 || status === 404 || code === 403008043 || code === 403008044;
        if (unavailable) {
          logger?.('docs.versions.unavailable', { status, ksoCode: code || undefined });
          return { ok: false, payload: null, reason: err?.reason ?? 'UNAVAILABLE' };
        }
        throw err;
      }
    },

    /**
     * 第一步：请求上传信息（官方《请求文件上传信息》）。
     *
     * `POST /v7/drives/{drive_id}/files/{parent_id}/request_upload`，这一步只是"申请一个
     * 投递位"，文件还没落地。响应告诉我们往哪儿投、用什么方法、带什么头。
     *
     * 三个字段必须按官方定义读，早期按"流程推断"的版本在这三处全错：
     *   - `store_request.headers` 是 **`[{name,value}]` 数组**，不是对象；
     *   - `store_request.method` 可能是 **`WPS3 POST`**（私有化默认），不是 `PUT`；
     *   - `data.id` 是**上传标识**（第三步 `commit_upload` 的 `body.id`），不是文件 id。
     *
     * `on_name_conflict` 的官方枚举是 `fail` / `rename` / `overwrite` / `replace`，默认
     * `rename`。但"覆盖某个已有文件"的正路不是同名覆盖，而是 `file_id`——官方对该字段的
     * 说明是「更新上传时指定文件id」，所以覆盖场景由 `updateFileId` 显式表达。
     */
    async requestUpload({
      driveId, parentId = '0', name, size, onNameConflict = '', updateFileId = '', sha256 = '',
    }) {
      const pid = parentId === '' || parentId === '/' ? '0' : String(parentId);
      const base = `/v7/drives/${encodeURIComponent(driveId)}/files/${encodeURIComponent(pid)}/request_upload`;
      const body = { name, size };
      if (onNameConflict !== '') body.on_name_conflict = onNameConflict;
      if (updateFileId !== '') body.file_id = updateFileId;
      // 可选。带上让服务端做完整性校验；不带不影响主流程（早期私有化版本未必认）。
      if (sha256 !== '') body.hashes = [{ sum: sha256, type: 'sha256' }];
      const payload = await requestJson(base, { method: 'POST', body, tool: 'upload' });

      const node = unwrap(payload);
      const store = asObject(node.store_request) ?? asObject(node.storeRequest) ?? asObject(node.upload) ?? {};
      const url = pickString(store.url, store.upload_url, store.uploadUrl, store.endpoint, node.upload_url);
      if (url === '') {
        logger?.('docs.upload.request_shape', {
          keys: [...new Set([...Object.keys(node), ...Object.keys(store)])].slice(0, 24),
        });
        throw new DocsError('DOCS_UPLOAD_UNSUPPORTED', '该实例的上传接口没有返回投递地址，无法上传', {
          kind: KIND.PARAM,
          reason: REASON.PAYLOAD_SHAPE,
          detail: { tool: 'upload' },
        });
      }

      // 官方 `body_params` 是 `[{name,value}]`；对象形态是历史兼容。
      const fields = toPairsObject(store.body_params) ?? toPairsObject(store.form_data) ?? null;
      const keys = asObject(node.store_response_keys) ?? {};
      return {
        // `WPS3 POST` 不是合法 HTTP 方法名（含空格），它指"按 WPS3 表单协议 POST"。
        method: normalizeStoreMethod(pickString(store.method)),
        url,
        headers: toPairsObject(store.headers),
        fields,
        // 表单里文件那一项的字段名。官方没写，仅当 `body_params` 非空时才用到。
        fileField: pickString(store.file_field, store.fileField) || 'file',
        // 上传标识：第三步 commit 的 `body.id`。
        uploadId: pickString(node.id, node.upload_id, node.task_id),
        // 第二步响应里要带回来的回传字段名（官方 `store_response_keys`）。
        responseKeys: {
          headerKeys: toStringArray(keys.header_keys),
          bodyKeys: toStringArray(keys.body_keys),
        },
        raw: { keys: [...new Set([...Object.keys(node), ...Object.keys(store)])].slice(0, 24) },
      };
    },

    /**
     * 第二步：按 `store_request` 把字节投递给对象存储（官方《上传实体文件》）。
     *
     * **不带** Bearer 与 KSO 签名头：目标地址自带一次性凭证，多带反而会被对象存储拒绝
     * （与下载第二跳同理）。它仍然走本模块，因为「唯一出口」约束的是谁能发请求。
     *
     * 两种投递形态：
     *   - `body_params` 非空 → `multipart/form-data`，文件作为最后一个 part。**不要手写
     *     content-type**，boundary 必须由运行时生成。
     *   - 没有表单字段 → 裸 body（官方文档的形态就是"二进制实体文件"）。
     *
     * 返回值里的 `storeResponse` 是**第三步的必需品**：官方要求按
     * `store_response_keys.header_keys` 从本次响应头取值（典型 `X-Wps3-Info-Token`），
     * 再作为 `commit_upload` 的 `body.store_response` 回传。收不到就提交不了。
     */
    async putObject(
      { method = 'PUT', url, headers, fields, fileField = 'file' },
      bytes,
      { contentType, fileName, responseKeys = null, tool = 'upload' } = {},
    ) {
      const hdrs = { ...(headers ?? {}) };
      let body;
      if (fields && Object.keys(fields).length > 0) {
        const form = new FormData();
        for (const [key, value] of Object.entries(fields)) {
          form.append(key, typeof value === 'string' ? value : JSON.stringify(value));
        }
        form.append(
          fileField,
          new Blob([bytes], { type: contentType || 'application/octet-stream' }),
          fileName || 'file',
        );
        body = form;
        // 让 fetch 自己带 boundary；手工设了就会与 body 里的 boundary 对不上。
        for (const key of Object.keys(hdrs)) {
          if (key.toLowerCase() === 'content-type') delete hdrs[key];
        }
      } else {
        body = bytes;
        if (!Object.keys(hdrs).some((k) => k.toLowerCase() === 'content-type')) {
          hdrs['content-type'] = contentType || 'application/octet-stream';
        }
      }

      const uploadAbort = requestSignal(transferTimeoutOf(config));
      let res;
      try {
        res = await fetch(url, {
          method: normalizeStoreMethod(method),
          headers: hdrs,
          body,
          signal: uploadAbort,
        });
      } catch (err) {
        throw fromFetchError(err, { tool });
      }
      if (!res.ok) {
        // 对象存储的错误体常常是 XML，直接丢给 fromHttpStatus 只会得到"HTTP 400"。
        // 这里把状态码与一段截断的文本带上，但**不记录**请求 URL（里面含签名）。
        const text = (await safeText(res)).slice(0, 300);
        throw new DocsError(`DOCS_UPLOAD_PUT_${res.status}`, `文件投递被对象存储拒绝（HTTP ${res.status}）`, {
          kind: KIND.NETWORK,
          reason: REASON.NETWORK_UNREACHABLE,
          status: res.status,
          detail: { tool, body: text.includes('<') ? 'xml' : text.slice(0, 120) },
        });
      }
      const storeResponse = collectStoreResponse(res, responseKeys);
      if (storeResponse.some((entry) => entry.value === '')) {
        // 投递成功但没拿到回传凭据：commit 大概率失败。这里不抛（投递本身是成功的），
        // 但把缺了哪个字段写进日志，现场一看就知道是实例不签发还是字段名对不上。
        logger?.('docs.upload.store_response_missing', {
          missing: storeResponse.filter((entry) => entry.value === '').map((entry) => entry.name).join(','),
          headerKeys: responseKeys?.headerKeys?.join(',') ?? '',
        });
      }
      return {
        status: res.status,
        etag: res.headers.get('etag') ?? '',
        storeResponse: storeResponse.filter((entry) => entry.value !== ''),
      };
    },

    /**
     * 第三步：提交上传完成（官方《提交文件上传完成》），文件这时才真正落进目录。
     *
     * 请求体只有两个字段：
     *   - `id`             第一步响应里的上传标识（`data.id`），**不是**文件 id；
     *   - `store_response` 第二步响应中按 `store_response_keys` 取到的回传值，
     *                      形如 `[{name:"X-Wps3-Info-Token", value:"..."}]`。
     *
     * 早期版本按"流程推断"传的是 `{name, size, file_id}`——三个字段一个都不在官方
     * 定义里，服务端要么忽略要么 400。
     */
    async commitUpload({ driveId, parentId = '0', uploadId = '', storeResponse = [] }) {
      const pid = parentId === '' || parentId === '/' ? '0' : String(parentId);
      const base = `/v7/drives/${encodeURIComponent(driveId)}/files/${encodeURIComponent(pid)}/commit_upload`;
      if (uploadId === '') {
        throw new DocsError('DOCS_UPLOAD_UNSUPPORTED', '缺少上传标识（request_upload 未返回 id），无法提交', {
          kind: KIND.PARAM,
          reason: REASON.PAYLOAD_SHAPE,
          detail: { tool: 'upload' },
        });
      }
      const body = {
        id: uploadId,
        store_response: (Array.isArray(storeResponse) ? storeResponse : [])
          .filter((entry) => entry && typeof entry.name === 'string' && entry.name !== '')
          .map((entry) => ({ name: entry.name, value: String(entry.value ?? '') })),
      };
      const payload = await requestJson(base, { method: 'POST', body, tool: 'upload' });
      const node = unwrap(payload);
      const item = normalizeItem(node);
      return {
        fileId: pickString(node.id, node.file_id, node.fileId, item?.id),
        item: item ?? null,
        raw: { keys: Object.keys(node).slice(0, 24) },
      };
    },
  };
}

/**
 * 带 JSON body 的请求。
 *
 * `request()` 原本只发 GET 与无 body 的 POST（读接口全都不需要 body）。上传的三个
 * 接口都要求 JSON body，而且**body 必须参与签名**——`KSO-1` 的待签串里含
 * `sha256(Body)`，body 一改签名就失效，所以这里不能另起一条 fetch，必须回到 `request()`。
 */
function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

/**
 * `[{name, value}]` → `{name: value}`；已是对象形态时原样返回（历史兼容）。
 *
 * 官方 `store_request.headers` / `body_params` 与 `store_response_keys` 都是
 * **数组形态**。早期版本按对象读，`asObject` 对数组返回 `null`，于是头部与表单
 * 全部丢失——症状是投递时 403（没有 Authorization），很难从日志看出是解析问题。
 */
function toPairsObject(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return Object.keys(value).length > 0 ? value : null;
  }
  if (!Array.isArray(value) || value.length === 0) return null;
  const out = {};
  for (const pair of value) {
    const name = pickString(pair?.name, pair?.key);
    if (name === '') continue;
    out[name] = typeof pair?.value === 'string' ? pair.value : String(pair?.value ?? '');
  }
  return Object.keys(out).length > 0 ? out : null;
}

function toStringArray(value) {
  return Array.isArray(value) ? value.filter((entry) => typeof entry === 'string' && entry !== '') : [];
}

/**
 * 把 `store_request.method` 归一成真实 HTTP 动词。
 *
 * 官方值域是 `PUT` 与 `WPS3 POST`。后者含空格，不是合法的 HTTP 方法名，直接塞给
 * `fetch` 会抛 TypeError；它是"按 WPS3 表单协议 POST"的协议标识，动词就是 POST。
 */
function normalizeStoreMethod(value) {
  const raw = pickString(value).toUpperCase();
  if (raw === '') return 'PUT';
  if (raw.startsWith('WPS3')) return 'POST';
  return raw;
}

/**
 * 按 `store_response_keys.header_keys` 从投递响应里取回传值。
 *
 * `body_keys` 暂不支持：官方 `store_response_keys` 同时给出 `header_keys` 与
 * `body_keys`，但响应体里回传值的形状（XML / JSON / 嵌套字段）尚未核验，贸然解析
 * 可能把凭据读成空。调用方（`tools.mjs` 的 `doUpload`）在只拿到 `body_keys` 时
 * 明确报 `DOCS_UPLOAD_UNSUPPORTED`，而不是让 commit 收到空数组后报一个看不懂的 400。
 *
 * 缺字段不抛：投递本身可能已经成功，硬抛会把一次成功判成失败；调用方据 `value === ''`
 * 决定是否提示"这个实例不签发回传凭据"。
 */
function collectStoreResponse(res, responseKeys) {
  const keys = toStringArray(responseKeys?.headerKeys);
  return keys.map((name) => ({ name, value: res.headers.get(name) ?? '' }));
}

/** 剥掉 `{ data: {...} }` / `{ result: {...} }` 这类包裹层。 */
function unwrap(payload) {
  let node = asObject(payload) ?? {};
  for (let depth = 0; depth < 3; depth += 1) {
    const inner = asObject(node.data) ?? asObject(node.result) ?? asObject(node.file);
    if (!inner) break;
    node = inner;
  }
  return node;
}

async function safeText(res) {
  try {
    return await res.text();
  } catch {
    return '';
  }
}
