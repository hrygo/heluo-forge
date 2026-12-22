/**
 * 配置面：字段校验（给宿主的 Standard Schema 入口）与运行时解析（给装配期用）分开。
 *
 * 校验器**不引 schemastery**，与 forge-gitee 的 `ConfigStandard` 同样只实现
 * `~standard.validate`。理由：宿主只在补丁层 `config:` 里喂配置，不做 Web 配置页，
 * 把整条表单依赖链拉进安装单元没有收益（也让内网离线安装少一堆包）。
 *
 * 员工包交付时，非密钥值来自企业底座公布的 `docs` 命名空间：`dev`、`office` 各带
 * `ksoBaseUrl` 与 `appId`；STA 服务两套实例，装配时按底座公布的网络区域选用。
 * 行配置仍可用扁平的 `ksoBaseUrl` / `appId` 以及其余运行参数做本地或独立调试覆盖；
 * 密钥只按 `dev` / `office` 各自推导出的凭据引用读取。
 *
 * 两段职责：
 *   - `validateConfig` / `validateEnterpriseConfig`：判断字段**合法性**，不判断网络要求。
 *   - `resolveConfig`：产出运行时对象，缺必填或网络区域时抛固定错误并列出缺失键名。
 *
 * 这样拆分是为了让"宿主校验通过"与"插件能跑"不是同一件事：前者发生在装配前，后者要等到
 * 真正建客户端时才需要，而缺 `appId` 时的报错必须指名道姓，不能变成一次 401。
 */

import { DocsError, KIND, REASON } from './errors.mjs';

export const DEFAULT_REDIRECT_URI = 'http://127.0.0.1:17890/callback';
export const DEFAULT_LOOPBACK_PORT = 17890;

/**
 * 默认 scope 集。包含读、搜索、盘列表与**上传**：
 *   - `kso.drive.readwrite`：官方「获取盘列表」要求它；只给 `kso.drive.read` 时
 *     `/v7/drives` 会 403，症状是"授权成功、账号却显示不出来"。
 *   - `kso.file.readwrite`：`request_upload` / `commit_upload` 要求它；缺它时
 *     读接口都正常，只有上传报「没有权限 / scope 不足」。早期默认集漏了这一项。
 *   - 读接口的标注并不统一：`/children` 标 `kso.file.read`，服务端按字符串匹配 scope，
 *     所以读、写两个都勾，重复申请不会出错，少一个才会在某个接口上 403。
 */
export const DEFAULT_SCOPES = Object.freeze([
  'kso.user_base.read',
  'kso.drive.read',
  'kso.drive.readwrite',
  'kso.file.read',
  'kso.file.readwrite',
  'kso.file.search',
]);

export const DEFAULTS = Object.freeze({
  redirectUri: DEFAULT_REDIRECT_URI,
  apiPrefix: '/openapi',
  loopbackPort: DEFAULT_LOOPBACK_PORT,
  'credentialRefs.appKey': 'docs_appKey',
  scopes: DEFAULT_SCOPES,
  signCacheTtlSeconds: 0,
  httpTimeoutMs: 15000,
  /*
   * 数据面单次传输的总超时：上传投递正文与下载正文流。与 httpTimeoutMs 独立计时，
   * 避免 100MiB 大文件在 15s 控制面超时下必现失败（设计 §5.1 / §5.2）。
   */
  transferTimeoutMs: 300000,
  /*
   * 身份硬校验开关。
   *
   * 默认开：KSO 返回的 `ex_user_id`（工号）必须等于 IAM 的 `principal.subject`。
   * 关掉只适用于一种部署事实——该环境的 IAM subject 不是工号（换成了 UUID 之类），
   * 此时硬校验无从谈起，只能退到「发起授权的人」这一层标签比对，界面会标「未核验」。
   *
   * 为什么做成开关而不是自动识别：见 `src/binding.mjs` 顶部注释——「工号不等且
   * subject 变了」既可能是换了编码，也可能是换了一个人，本地无法区分。
   */
  identityStrict: true,
  /*
   * 单次上传的大小上限（字节）。默认 100MB。
   *
   * 这是**单次上传**（request_upload + 投递 + commit_upload）的上限，不是分块上传的上限：
   * 分块（create_multipart_upload_task）留到 v2。超过上限时明确报错，而不是让用户等到
   * 传输一半被对象存储断开——那类失败在前端看起来像网络问题。
   */
  uploadMaxBytes: 100 * 1024 * 1024,
});

export const CONFIG_KEYS = Object.freeze([
  'ksoBaseUrl',
  'apiPrefix',
  'appId',
  'redirectUri',
  'loopbackPort',
  'credentialRefs',
  'scopes',
  'signCacheTtlSeconds',
  'httpTimeoutMs',
  'transferTimeoutMs',
  'identityStrict',
  'uploadMaxBytes',
]);

/** 企业命名空间 `forgeEnterpriseBase.docs` 的两个网络分组。 */
export const NETWORK_KEYS = Object.freeze(['dev', 'office']);

/**
 * 已移除的配置键。**必须显式报错，不能落进"未知配置项"**：
 * 升级后补丁层里通常还留着旧键，只说"未知配置项：csBaseUrl"会让人先去猜拼写，
 * 而不是意识到"CS 已经不需要了"；`appKey` 更危险，它是密钥，报错顺带告诉他该写哪儿。
 */
const REMOVED_KEYS = Object.freeze({
  csBaseUrl: 'csBaseUrl 已移除（0.4 起不再需要 CS）：换票与签名都由插件直连完成，请删除该键',
  appKey: 'appKey 不允许写在配置里（会进 profile 与 --dump-config 明文）：员工包交付的密钥由安装器写入凭据库，按网络使用 docs_dev_app_key 或 docs_office_app_key',
  testAppKey: 'testAppKey 已移除：密钥不进入配置与插件包；开发调试请使用合成凭据，随包交付的密钥由员工包写入凭据库',
});

/**
 * 本地单站点模式的必填：站点与应用 ID。员工包内的两套实例由 `dev` / `office` 分组给出，
 * 运行时按网络区域选择后同样要求这两项；密钥永远不在这里。
 */
const REQUIRED = Object.freeze(['ksoBaseUrl', 'appId']);

const POSIX_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** 去掉尾部斜杠；`http://h/` 与 `http://h` 指向同一处，不该因为多一个斜杠启动失败。 */
function trimSlash(value) {
  return value.replace(/\/+$/, '');
}

function isHttpUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * 单字段校验。返回 `{ ok: true, value }` 或 `{ ok: false, message }`。
 *
 * 注意 `ksoBaseUrl` 的两个硬约束：必须是 http(s)，且**不得**带 `/openapi`。
 * 设计 §5.1 把这两条写成启动失败而不是运行期 404——带错前缀时每个工具都会 404，
 * 而 404 的错误文案会说"文档不存在"，把配置错误伪装成业务错误，是最难自查的一类。
 */
const FIELD_VALIDATORS = Object.freeze({
  ksoBaseUrl(raw) {
    if (typeof raw !== 'string') return { ok: false, message: 'ksoBaseUrl 必须是字符串' };
    const value = trimSlash(raw.trim());
    if (!isHttpUrl(value)) return { ok: false, message: 'ksoBaseUrl 必须是 http:// 或 https:// 开头的地址' };
    if (/\/openapi(\/|$)/u.test(value)) {
      return { ok: false, message: 'ksoBaseUrl 不得包含 /openapi，该前缀由接口路径自带' };
    }
    return { ok: true, value };
  },

  /**
   * 业务接口的路径前缀。私有化是 `/openapi`（官方文档写「配置域名 + /openapi + /v7/...」）；
   * 公有云的域名本身就是 `openapi.wps.cn`，路径里没有这一段，那时应显式写空串。
   *
   * 给成可配置而不是写死，是因为写死的那一版只在私有化成立：换到公有云会拼出
   * `https://openapi.wps.cn/openapi/v7/...`，症状又是 404「文档不存在」。
   */
  apiPrefix(raw) {
    if (typeof raw !== 'string') return { ok: false, message: 'apiPrefix 必须是字符串' };
    const value = raw.trim();
    if (value === '') return { ok: true, value: '' };
    if (!value.startsWith('/')) return { ok: false, message: "apiPrefix 必须以 / 开头，或写空串 ''" };
    if (value.endsWith('/')) return { ok: false, message: 'apiPrefix 末尾不得带斜杠' };
    return { ok: true, value };
  },

  appId(raw) {
    if (typeof raw !== 'string' || raw.trim() === '') return { ok: false, message: 'appId 必须是非空字符串' };
    return { ok: true, value: raw.trim() };
  },

  redirectUri(raw) {
    if (typeof raw !== 'string') return { ok: false, message: 'redirectUri 必须是字符串' };
    const value = raw.trim();
    if (!isHttpUrl(value)) return { ok: false, message: 'redirectUri 必须是 http:// 或 https:// 开头的地址' };
    if (value.endsWith('/')) {
      return { ok: false, message: 'redirectUri 末尾不得带斜杠，必须与后台登记值逐字符一致' };
    }
    let parsed;
    try {
      parsed = new URL(value);
    } catch {
      return { ok: false, message: 'redirectUri 不是合法 URL' };
    }
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
      return { ok: false, message: 'redirectUri 必须是 127.0.0.1 或 localhost 回环地址' };
    }
    return { ok: true, value };
  },

  loopbackPort(raw) {
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1024 || n > 65535) {
      return { ok: false, message: 'loopbackPort 必须是 1024–65535 之间的整数' };
    }
    return { ok: true, value: n };
  },

  credentialRefs(raw) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return { ok: false, message: 'credentialRefs 必须是字段对象' };
    }
    const value = {};
    for (const [key, item] of Object.entries(raw)) {
      if (key !== 'appKey') {
        // `csToken` 是最常见的一个：CS 下线后它不再有任何用处，报错要指名。
        return {
          ok: false,
          message: key === 'csToken'
            ? 'credentialRefs.csToken 已移除（0.4 起不再需要 CS）'
            : `未知配置项：credentialRefs.${key}`,
        };
      }
      if (typeof item !== 'string' || !POSIX_NAME.test(item)) {
        return { ok: false, message: 'credentialRefs.appKey 必须是合法的凭据引用名' };
      }
      value[key] = item;
    }
    return { ok: true, value };
  },

  scopes(raw) {
    if (!Array.isArray(raw)) return { ok: false, message: 'scopes 必须是字符串数组' };
    const value = [];
    for (const item of raw) {
      if (typeof item !== 'string' || item.trim() === '') {
        return { ok: false, message: 'scopes 的每一项都必须是非空字符串' };
      }
      value.push(item.trim());
    }
    return { ok: true, value };
  },

  signCacheTtlSeconds(raw) {
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0) return { ok: false, message: 'signCacheTtlSeconds 必须是非负整数' };
    return { ok: true, value: n };
  },

  httpTimeoutMs(raw) {
    const n = Number(raw);
    if (!Number.isInteger(n) || n <= 0) return { ok: false, message: 'httpTimeoutMs 必须是正整数' };
    return { ok: true, value: n };
  },

  transferTimeoutMs(raw) {
    const n = Number(raw);
    if (!Number.isInteger(n) || n <= 0) return { ok: false, message: 'transferTimeoutMs 必须是正整数' };
    return { ok: true, value: n };
  },

  uploadMaxBytes(raw) {
    const n = Number(raw);
    // 下限 1KB：再小连一份空文档都传不上去，多半是把字节数写成了 KB 数。
    if (!Number.isInteger(n) || n < 1024) {
      return { ok: false, message: 'uploadMaxBytes 必须是不小于 1024 的整数（单位：字节）' };
    }
    return { ok: true, value: n };
  },

  identityStrict(raw) {
    // 只认真正的布尔。写成 'false' 字符串是最常见的配置错误，静默转成 false 会
    // 悄悄关掉硬校验，所以这里直接报错，让人把引号去掉。
    if (typeof raw !== 'boolean') return { ok: false, message: 'identityStrict 必须是 true 或 false' };
    return { ok: true, value: raw };
  },
});

const NETWORK_FIELD_KEYS = Object.freeze(['ksoBaseUrl', 'appId']);

/** 校验 `dev`/`office` 分组：每组只允许站点与应用 ID，秘密与其余运行参数不在这里。 */
function validateNetworkGroups(candidate, issues) {
  const value = {};
  for (const network of NETWORK_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(candidate, network)) continue;
    const raw = candidate[network];
    if (raw === null || raw === undefined) continue;
    if (typeof raw !== 'object' || Array.isArray(raw)) {
      issues.push({ message: `${network} 必须是字段对象`, path: [network] });
      continue;
    }
    const group = {};
    for (const [key, item] of Object.entries(raw)) {
      if (!NETWORK_FIELD_KEYS.includes(key)) {
        issues.push({ message: `未知配置项：${network}.${key}`, path: [network, key] });
        continue;
      }
      if (item === null || item === undefined) continue;
      if (typeof item === 'string' && item.trim() === '') continue;
      const verdict = FIELD_VALIDATORS[key](item);
      if (verdict.ok === true) group[key] = verdict.value;
      else issues.push({ message: verdict.message, path: [network, key] });
    }
    value[network] = group;
  }
  return value;
}

/**
 * 字段合法性校验（Standard Schema v1 的 `validate`）。
 *
 * 未知键**报错而非忽略**：拼错 `ksoBaseUrl` 时若静默丢弃，插件会用默认值连到错误环境，
 * 而日志里看不出用户写过什么。
 */
export function validateConfig(input) {
  const candidate = input === undefined || input === null ? {} : input;
  if (typeof candidate !== 'object' || Array.isArray(candidate)) {
    return { issues: [{ message: '配置必须是一个字段对象', path: [] }] };
  }

  const issues = [];
  for (const key of Object.keys(candidate)) {
    if (Object.prototype.hasOwnProperty.call(REMOVED_KEYS, key)) {
      issues.push({ message: REMOVED_KEYS[key], path: [key] });
      continue;
    }
    if (!CONFIG_KEYS.includes(key) && !NETWORK_KEYS.includes(key)) {
      issues.push({ message: `未知配置项：${key}`, path: [key] });
    }
  }

  const value = {};
  for (const field of CONFIG_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(candidate, field)) continue;
    const raw = candidate[field];
    if (raw === null || raw === undefined) continue;
    // 空串一律按「没给」处理，唯独 `apiPrefix` 例外：空串是它的合法取值
    // （公有云域名本身就是 openapi.*，路径里没有这一段）。
    if (typeof raw === 'string' && raw.trim() === '' && field !== 'apiPrefix') continue;
    const verdict = FIELD_VALIDATORS[field](raw);
    if (verdict.ok === true) value[field] = verdict.value;
    else issues.push({ message: verdict.message, path: [field] });
  }
  Object.assign(value, validateNetworkGroups(candidate, issues));

  // 端口与回环地址是一对约束，单独校验任一项都发现不了冲突。
  if (value.redirectUri !== undefined || value.loopbackPort !== undefined) {
    const redirect = value.redirectUri ?? DEFAULTS.redirectUri;
    const port = value.loopbackPort ?? DEFAULTS.loopbackPort;
    const redirectPort = Number(new URL(redirect).port || '80');
    if (redirectPort !== port) {
      issues.push({
        message: `redirectUri 的端口（${redirectPort}）与 loopbackPort（${port}）不一致`,
        path: ['loopbackPort'],
      });
    }
  }

  if (issues.length > 0) return { issues };
  return { value };
}

/**
 * 企业命名空间 `forgeEnterpriseBase.docs` 的形状校验：只允许 `dev` 与 `office` 两组，
 * 每组只允许 `ksoBaseUrl` 与 `appId`。值是否齐全由出包脚本按扩展适用的网络判定。
 */
export function validateEnterpriseConfig(input) {
  const candidate = input === undefined || input === null ? {} : input;
  if (typeof candidate !== 'object' || Array.isArray(candidate)) {
    return { issues: [{ message: '企业配置必须是一个字段对象', path: [] }] };
  }
  const issues = [];
  for (const key of Object.keys(candidate)) {
    if (!NETWORK_KEYS.includes(key)) issues.push({ message: `未知配置项：${key}`, path: [key] });
  }
  const value = validateNetworkGroups(candidate, issues);
  if (issues.length > 0) return { issues };
  return { value };
}

/** 底座命名空间在原始行配置之下：对象逐键合并，数组与标量整体覆盖，行配置优先。 */
export function mergeConfig(base, override) {
  const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  const entries = Object.entries(base ?? {}).filter(([key]) => !Object.hasOwn(override ?? {}, key));
  for (const [key, value] of Object.entries(override ?? {})) {
    const current = Object.hasOwn(base ?? {}, key) ? base[key] : undefined;
    entries.push([key, isObject(current) && isObject(value) ? mergeConfig(current, value) : value]);
  }
  return Object.fromEntries(entries);
}

/** 宿主的配置入口：无依赖的 Standard Schema v1 形状。 */
export const Config = Object.freeze({
  '~standard': Object.freeze({ version: 1, vendor: 'heluo', validate: validateConfig }),
});

/**
 * 运行时解析：合并默认值，检查必填，产出不可变配置对象。
 *
 * 有 `dev` / `office` 分组时按底座公布的网络区域选择站点与应用 ID，密钥引用取
 * `docs_<网络>_app_key`；只有扁平键时按本地单站点模式解析。两种模式都要求站点与应用 ID，
 * 不一致或缺失时抛出固定错误，不猜测站点。
 *
 * @param {unknown} raw 企业命名空间与原始行配置合并后的对象
 * @param {{zone?: string|null}} [options] 底座公布的网络区域
 * @returns {Readonly<object>}
 * @throws {DocsError} `DOCS_CONFIG_INCOMPLETE` / `DOCS_CONFIG_INVALID` / `DOCS_NETWORK_ZONE_UNKNOWN`
 */
export function resolveConfig(raw, { zone = null } = {}) {
  const verdict = validateConfig(raw);
  if (verdict.issues) {
    const first = verdict.issues[0];
    throw new DocsError('DOCS_CONFIG_INVALID', `配置不合法：${first.message}`, {
      kind: KIND.PARAM,
      reason: REASON.CONFIG_INVALID,
      detail: { path: first.path },
    });
  }
  const value = verdict.value;
  const networked = NETWORK_KEYS.some((key) => Object.prototype.hasOwnProperty.call(value, key));
  let active = value;
  let network = null;

  if (networked) {
    if (zone !== 'dev' && zone !== 'office') {
      throw new DocsError('DOCS_NETWORK_ZONE_UNKNOWN', '无法确定当前网络区域，无法选择云文档站点', {
        kind: KIND.PARAM,
        reason: REASON.NETWORK_ZONE_UNKNOWN,
        detail: { zone: zone ?? null },
      });
    }
    network = zone;
    if (Object.prototype.hasOwnProperty.call(value, 'credentialRefs')) {
      throw new DocsError('DOCS_CONFIG_INVALID', '配置不合法：credentialRefs 只用于本地单站点模式；员工包按网络使用 docs_dev_app_key 或 docs_office_app_key', {
        kind: KIND.PARAM,
        reason: REASON.CONFIG_INVALID,
        detail: { path: ['credentialRefs'] },
      });
    }
    const group = value[zone] ?? {};
    const missing = REQUIRED.filter((key) => group[key] === undefined).map((key) => `${zone}.${key}`);
    if (missing.length > 0) {
      throw new DocsError('DOCS_CONFIG_INCOMPLETE', `配置缺少必填项：${missing.join('、')}`, {
        kind: KIND.PARAM,
        reason: REASON.CONFIG_INCOMPLETE,
        detail: { missing },
      });
    }
    active = { ...value, ksoBaseUrl: group.ksoBaseUrl, appId: group.appId };
  } else {
    const missing = REQUIRED.filter((key) => value[key] === undefined);
    if (missing.length > 0) {
      throw new DocsError('DOCS_CONFIG_INCOMPLETE', `配置缺少必填项：${missing.join('、')}`, {
        kind: KIND.PARAM,
        reason: REASON.CONFIG_INCOMPLETE,
        detail: { missing },
      });
    }
  }

  const credentialRefs = networked
    ? { appKey: `docs_${network}_app_key` }
    : { appKey: DEFAULTS['credentialRefs.appKey'], ...(value.credentialRefs ?? {}) };

  return Object.freeze({
    ksoBaseUrl: active.ksoBaseUrl,
    appId: active.appId,
    /*
     * 密钥**不在配置对象里**：它由凭据库按 `credentialRefs.appKey` 现取。
     * 这不只是"换个地方放"——`appKey` 一旦进了这个对象，它就会随
     * `--dump-config`、日志里的 config 快照、错误信封一路外泄。
     */
    apiPrefix: active.apiPrefix ?? DEFAULTS.apiPrefix,
    redirectUri: active.redirectUri ?? DEFAULTS.redirectUri,
    loopbackPort: active.loopbackPort ?? DEFAULTS.loopbackPort,
    credentialRefs: Object.freeze(credentialRefs),
    scopes: Object.freeze(active.scopes ?? DEFAULT_SCOPES),
    signCacheTtlSeconds: active.signCacheTtlSeconds ?? DEFAULTS.signCacheTtlSeconds,
    httpTimeoutMs: active.httpTimeoutMs ?? DEFAULTS.httpTimeoutMs,
    transferTimeoutMs: active.transferTimeoutMs ?? DEFAULTS.transferTimeoutMs,
    identityStrict: active.identityStrict ?? DEFAULTS.identityStrict,
    uploadMaxBytes: active.uploadMaxBytes ?? DEFAULTS.uploadMaxBytes,
    network,
  });
}
