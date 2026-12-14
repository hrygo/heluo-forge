/**
 * `@heluo/forge-plugin-devops` 配置页的同源 HTTP 契约（T3）。
 *
 * 页面要的是**服务端事实**（哪一层命中、发现到哪几个路径、写面可不可用），而配置值本身受
 * `dsh-settings` 表单面的 schema 约束（要 `toJSON` + `volatile`），所以数据通道是一条自己的
 * 同源路由，而不是 `configForms`：前缀 `/api/forge-devops`，端点 `/cli`。
 *
 * 三条收紧规则（AC-10 / 偏离 2）：
 *   1. **写完不设 CORS 头**：只有同源页面能读，路径回显不外溢；
 *   2. **全响应 `cache-control: no-store`**：路径与快照不许被任何中间层缓存；
 *   3. **写操作要求 `x-forge-devops-request: 1`**：跨站表单设不了自定义头，浏览器会把带该头的
 *      请求按预检处理，简单表单 POST 直接被挡在门外。
 *
 * 本模块与框架无关：`handleGet` / `handlePost` 返回 `{ status, headers, body }`（`body` 是对象，
 * 由适配器序列化），因此状态码矩阵可以在离线用例里逐条断言；`toNodeRoute` 是唯一的 Node 适配面。
 * 响应体只放**类别词与原因码**，绝不带路径：错误消息由本模块写死，不拼 `error.message`
 * （fs 抛出的错误消息里就带着绝对路径）。
 */
import { Buffer } from 'node:buffer';

import { CLI_FIELDS, CLI_PAGE_HINT, CLI_REASONS } from './cli-config.mjs';

/** 路由前缀：`index.mjs` 用它注册（`kind:'prefix'`），页面用它拼端点。 */
export const CLI_API_PREFIX = '/api/forge-devops';

/** 端点全路径：前缀 + `/cli`。注册成 prefix 或 exact 都指向这里。 */
export const CLI_ROUTE_PATH = `${CLI_API_PREFIX}/cli`;

/** 写操作的预检头（值只有"在不在"的意义，见文件头第 3 条）。 */
export const CLI_REQUEST_HEADER = 'x-forge-devops-request';

/**
 * 自检端点（r18）：`POST` 一次 = 用已解析的入口跑一次固定 `--version`。
 *
 * 它与 `/cli` 分开是**故意的**：`/cli` 的 POST 只改变配置，而这条会启动一个子进程。
 * 分开之后"同源头 + POST"这一道门禁可以直接卡在启动之前，且 GET 永远不会触发执行
 * （`toNodeRoute` 对这条路径只接受 POST，其余方法 405）。
 */
export const CLI_SELFCHECK_PATH = `${CLI_ROUTE_PATH}/selfcheck`;

/**
 * 安装端点：`POST` 一次 = 沿用现有企业 CLI 安装流程安装 `@zyfp-cli/dop` 并刷新快照。
 */
export const CLI_INSTALL_PATH = `${CLI_ROUTE_PATH}/install`;

/** 请求体形状：只认这两个顶层键，多一个就 400（不猜"也许他想写 revision"）。 */
const BODY_KEYS = Object.freeze(['revision', 'fields']);

/** 请求体上限：四个短字段的补丁，超过这个尺寸一定不是本页面发的。 */
const MAX_BODY_BYTES = 64 * 1024;

/** 本模块自己的原因码（配置层的四码之外，只用于"请求不合法 / 路由不存在"）。 */
const CODES = Object.freeze({
  BAD_REQUEST: 'BAD_REQUEST',
  NOT_FOUND: 'NOT_FOUND',
  METHOD_NOT_ALLOWED: 'METHOD_NOT_ALLOWED',
  SNAPSHOT_FAILED: 'CLI_SNAPSHOT_FAILED',
});

/** 响应头：统一 no-store + nosniff，**不设** `access-control-*`。 */
export const BASE_HEADERS = Object.freeze({
  'cache-control': 'no-store',
  'content-type': 'application/json; charset=utf-8',
  'x-content-type-options': 'nosniff',
});

/** 保存结果码 → HTTP 状态。码是配置层的唯一词汇（`cli-config.CLI_REASONS`）。 */
const STATUS_BY_CODE = Object.freeze({
  [CLI_REASONS.CONFLICT]: 409,
  [CLI_REASONS.INVALID]: 422,
  [CLI_REASONS.UNAVAILABLE]: 503,
});

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

const headersOf = (extra = null) => (extra === null ? BASE_HEADERS : { ...BASE_HEADERS, ...extra });

/** 成功响应：`body` 由适配器序列化（用例可以直接 `deepEqual(body, snapshot)`）。 */
export function ok(body, extraHeaders = null) {
  return { status: 200, headers: headersOf(extraHeaders), body };
}

/** 统一错误体 `{ ok:false, code, message, errors?, detail? }`——页面据此选文案，别再拼字符串。 */
export function fail(status, code, message, errors = null, extraHeaders = null, detail = null) {
  const body = { ok: false, code, message };
  if (isPlainObject(errors) && Object.keys(errors).length > 0) body.errors = { ...errors };
  if (isPlainObject(detail) && Object.keys(detail).length > 0) body.detail = { ...detail };
  return { status, headers: headersOf(extraHeaders), body };
}

/**
 * 失败细因（r9 / AC-10）：页面按 `code` 选文案，`detail.reason` + `detail.next` 给出
 * "为什么失败 + 下一步点哪里"。只输出词表值与固定指引——**绝不**拼 `error.message`，
 * 这里就是路径泄漏的最后一道闸。
 */
function failureDetailOf(error, refresh) {
  const code = isPlainObject(error) && typeof error.code === 'string' ? error.code : '';
  if (refresh === true || code === CLI_REASONS.REBUILD_FAILED) {
    return { reason: CLI_REASONS.REBUILD_FAILED, next: CLI_PAGE_HINT };
  }
  return { reason: CODES.SNAPSHOT_FAILED, next: CLI_PAGE_HINT };
}

/** 去掉尾斜杠：`/api/forge-devops/cli/` 与 exact 注册等价。 */
export function normalizeRoutePath(value) {
  if (typeof value !== 'string' || value === '') return '/';
  return value.length > 1 && value.endsWith('/') ? value.slice(0, -1) : value;
}

/**
 * 拆 `req.url`（origin-form）。不用 `URL`：它需要一个带 scheme 的基址，而基址字面量本身就是
 * "硬编码 URL"（交付自检会红），这里只需要路径 + 查询串。
 *
 * @param {string} rawUrl `req.url`
 * @returns {{ pathname: string, params: URLSearchParams }}
 */
export function splitRequestUrl(rawUrl) {
  const text = typeof rawUrl === 'string' && rawUrl !== '' ? rawUrl : '/';
  const hashAt = text.indexOf('#');
  const withoutHash = hashAt === -1 ? text : text.slice(0, hashAt);
  const queryAt = withoutHash.indexOf('?');
  const rawPath = queryAt === -1 ? withoutHash : withoutHash.slice(0, queryAt);
  const search = queryAt === -1 ? '' : withoutHash.slice(queryAt + 1);
  return { pathname: normalizeRoutePath(rawPath), params: new URLSearchParams(search) };
}

/** 大小写不敏感的取头（Node 的 `req.headers` 是小写，用例里常写成驼峰或 Map）。 */
export function headerValue(headers, name) {
  if (headers === null || headers === undefined) return undefined;
  if (typeof headers.get === 'function') {
    const hit = headers.get(name);
    return typeof hit === 'string' ? hit : undefined;
  }
  if (typeof headers !== 'object') return undefined;
  const wanted = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() !== wanted) continue;
    const value = headers[key];
    if (Array.isArray(value)) return typeof value[0] === 'string' ? value[0] : undefined;
    return typeof value === 'string' ? value : undefined;
  }
  return undefined;
}

/** 取查询参数：兼容 `URLSearchParams`、查询串、普通对象三种形态。 */
function queryValue(query, name) {
  if (query === null || query === undefined) return undefined;
  if (typeof query.get === 'function') {
    const hit = query.get(name);
    return typeof hit === 'string' ? hit : undefined;
  }
  if (typeof query === 'string') {
    const params = new URLSearchParams(query.startsWith('?') ? query.slice(1) : query);
    const hit = params.get(name);
    return hit === null ? undefined : hit;
  }
  if (typeof query === 'object') {
    const hit = query[name];
    if (typeof hit === 'string') return hit;
    return hit === true ? 'true' : undefined;
  }
  return undefined;
}

/** `?refresh=1`（也接受 true/yes/on）：只有它会让主机重做一次有界发现（AC-4）。 */
function refreshFlag(query) {
  const raw = queryValue(query, 'refresh');
  if (typeof raw !== 'string') return false;
  const flag = raw.trim().toLowerCase();
  return flag === '1' || flag === 'true' || flag === 'yes' || flag === 'on';
}

/** 请求体 → 对象。非对象 / 非法 JSON / 超限都返回 `{ ok:false }`（由调用方给 400）。 */
export function parseBody(rawBody) {
  if (isPlainObject(rawBody)) return { ok: true, value: rawBody };
  let text = null;
  if (typeof rawBody === 'string') text = rawBody;
  else if (Buffer.isBuffer(rawBody)) text = rawBody.toString('utf8');
  else if (rawBody === null || rawBody === undefined) text = '';
  if (text === null) return { ok: false, reason: 'json' };
  if (Buffer.byteLength(text, 'utf8') > MAX_BODY_BYTES) return { ok: false, reason: 'size' };
  if (text.trim() === '') return { ok: false, reason: 'json' };
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'json' };
  }
  return isPlainObject(value) ? { ok: true, value } : { ok: false, reason: 'json' };
}

/**
 * 建立 HTTP 契约。
 *
 * @param {object} options
 * @param {{revision:Function, snapshot:Function, describe:Function, save:Function}} [options.access]
 *   `createCliAccess()` 的返回值（缺失时读面 503，而不是抛异常）
 * @param {(options: {refresh: boolean}) => object} [options.snapshot]
 *   读快照的**注入源**（r9）：给了它就由它决定 `refresh` 怎么实现（装配层传 `refreshSnapshot()`），
 *   路由不再知道"重建读面"这件事；不给则退回 `access.snapshot()`（既有行为不变）。
 * @param {(options: {revision: string, fields: object}) => Promise<object>} [options.save]
 *   保存的**注入源**（r15）：装配层传 `service.saveCliConfig()`——只有它能给出 `applied`
 *   （"写进文件"与"运行时用上了"是两个结论）。不给则退回 `access.save()`。
 * @param {() => number} [options.now] 时钟：只用于响应头 `x-forge-devops-at`（诊断用）
 * @returns {{handleGet: (request?: object) => object, handlePost: (request?: object) => Promise<object>}}
 */
export function createCliApi(options = {}) {
  const { access = null, snapshot = null, save = null, selfCheck = null, install = null, now = Date.now } = options ?? {};
  const clock = typeof now === 'function' ? now : Date.now;
  const source = typeof snapshot === 'function' ? snapshot : null;
  const canRead = source !== null || (isPlainObject(access) && typeof access.snapshot === 'function');
  const saver = typeof save === 'function' ? save : isPlainObject(access) && typeof access.save === 'function' ? access.save.bind(access) : null;
  const canSave = saver !== null;
  const readSnapshot = source !== null ? source : (request) => access.snapshot(request);
  const checker = typeof selfCheck === 'function' ? selfCheck : null;
  const installer = typeof install === 'function' ? install : null;

  function stamp() {
    const value = clock();
    const at = new Date(typeof value === 'number' && Number.isFinite(value) ? value : Date.now());
    return { 'x-forge-devops-at': at.toISOString() };
  }

  /**
   * GET：无参 = 装配期快照；`?refresh=1` = 重新做一次有界发现（页面唯一的重扫动作）。
   * 刷新走**注入源**（装配层的 `refreshSnapshot()`：发现 → 重建读面 → 同源出响应，AC-8）：
   * 路由自己调 `access.snapshot({ refresh })` 只会重扫不重建，响应与下一次工具调用就不一致了。
   */
  function handleGet(request = {}) {
    if (!canRead) return fail(503, CLI_REASONS.UNAVAILABLE, '配置面尚未装配，无法读取命令行状态');
    const refresh = refreshFlag(request?.query);
    try {
      return ok(readSnapshot({ refresh }), stamp());
    } catch (error) {
      // 不拼 error.message：fs / YAML / 发现的错误消息里可能带绝对路径（AC-10）。
      return fail(
        500,
        CODES.SNAPSHOT_FAILED,
        '读取命令行状态失败，请刷新重试',
        null,
        null,
        failureDetailOf(error, refresh),
      );
    }
  }

  /** POST：预检头 → JSON → 形状 → 保存，状态码见 TECHNICAL §3.1。 */
  async function handlePost(request = {}) {
    if (!canRead || !canSave) {
      return fail(503, CLI_REASONS.UNAVAILABLE, '配置面尚未装配，无法保存配置');
    }

    const token = headerValue(request?.headers, CLI_REQUEST_HEADER);
    if (token !== '1' && token !== 'true') {
      return fail(400, CODES.BAD_REQUEST, `缺少同源请求头 ${CLI_REQUEST_HEADER}: 1`);
    }

    const contentType = headerValue(request?.headers, 'content-type');
    if (typeof contentType === 'string' && contentType !== '' && !/json/iu.test(contentType)) {
      return fail(400, CODES.BAD_REQUEST, '请求体必须是 application/json');
    }

    const parsed = parseBody(request?.rawBody);
    if (parsed.ok !== true) {
      return fail(
        400,
        CODES.BAD_REQUEST,
        parsed.reason === 'size' ? '请求体过大' : '请求体不是合法的 JSON 对象',
      );
    }

    const payload = parsed.value;
    const unknownKeys = Object.keys(payload).filter((key) => !BODY_KEYS.includes(key));
    if (unknownKeys.length > 0) {
      return fail(400, CODES.BAD_REQUEST, '请求体包含未知字段', { [unknownKeys[0]]: '未知字段' });
    }
    if (payload.fields !== undefined && !isPlainObject(payload.fields)) {
      return fail(400, CODES.BAD_REQUEST, 'fields 必须是一个字段对象');
    }
    if (payload.revision !== undefined && typeof payload.revision !== 'string') {
      return fail(400, CODES.BAD_REQUEST, 'revision 必须是字符串');
    }
    const unknownFields = Object.keys(payload.fields ?? {}).filter((field) => !CLI_FIELDS.includes(field));
    if (unknownFields.length > 0) {
      return fail(400, CODES.BAD_REQUEST, '请求体包含未知配置项', { [unknownFields[0]]: '未知配置项' });
    }

    let result;
    try {
      result = await saver({ revision: payload.revision ?? '', fields: payload.fields ?? {} });
    } catch {
      return fail(503, CLI_REASONS.UNAVAILABLE, '写入配置失败，请检查 profile 权限');
    }

    if (isPlainObject(result) && result.ok === true && result.snapshot) {
      // `applied` 原样透传（§3.4）：没有就**不带**这个键，不编一个"已应用"出来。
      const body = isPlainObject(result.applied) ? { ok: true, snapshot: result.snapshot, applied: result.applied } : { ok: true, snapshot: result.snapshot };
      return ok(body, stamp());
    }
    const code = isPlainObject(result) && typeof result.code === 'string' ? result.code : CLI_REASONS.UNAVAILABLE;
    const status = STATUS_BY_CODE[code] ?? 500;
    const message = isPlainObject(result) && typeof result.message === 'string' && result.message !== ''
      ? result.message
      : '保存配置失败';
    const errors = isPlainObject(result) && isPlainObject(result.errors) ? result.errors : null;
    return fail(status, code, message, errors);
  }

  /**
   * POST 自检（r18）：同源头 → 执行注入的自检器 → 200 + 报告。
   *
   * 状态码语义与 `/cli` 不同：**200 只表示"自检跑完了"**，入口能不能用看报告里的
   * `state`/`reason`。把"入口起不来"映射成 5xx 会让页面把一次正常诊断显示成"服务器错误"。
   * 无自检器（装配缺件）→ 503，与读面/写面同一口径。
   */
  async function handleSelfCheck(request = {}) {
    if (checker === null) {
      return fail(503, CLI_REASONS.UNAVAILABLE, '自检尚未装配');
    }
    const token = headerValue(request?.headers, CLI_REQUEST_HEADER);
    if (token !== '1' && token !== 'true') {
      return fail(400, CODES.BAD_REQUEST, `缺少同源请求头 ${CLI_REQUEST_HEADER}: 1`);
    }
    let report;
    try {
      report = await checker();
    } catch {
      // 自检器自己抛错：不猜原因，也不把 message 出网（可能带路径）。
      return fail(500, CODES.SNAPSHOT_FAILED, '自检执行失败');
    }
    return ok({ ok: true, selfcheck: report }, stamp());
  }

  async function handleInstall(request = {}) {
    if (installer === null) {
      return fail(503, CLI_REASONS.UNAVAILABLE, '安装入口尚未装配');
    }
    const token = headerValue(request?.headers, CLI_REQUEST_HEADER);
    if (token !== '1' && token !== 'true') {
      return fail(400, CODES.BAD_REQUEST, `缺少同源请求头 ${CLI_REQUEST_HEADER}: 1`);
    }
    let outcome;
    try {
      outcome = await installer();
    } catch {
      return fail(500, CODES.SNAPSHOT_FAILED, '安装执行失败，请重试');
    }
    if (isPlainObject(outcome) && outcome.ok === true) {
      return ok(outcome, stamp());
    }
    return ok(
      {
        ok: false,
        code: typeof outcome?.code === 'string' ? outcome.code : 'CLI_INSTALL_FAILED',
        message: typeof outcome?.message === 'string' && outcome.message !== '' ? outcome.message : '安装失败，请重试',
        ...(isPlainObject(outcome?.snapshot) ? { snapshot: outcome.snapshot } : {}),
        ...(isPlainObject(outcome?.selfcheck) ? { selfcheck: outcome.selfcheck } : {}),
      },
      stamp(),
    );
  }

  return Object.freeze({ handleGet, handlePost, handleSelfCheck, handleInstall });
}

/** 收集 Node 请求体（有上限）。返回 `{ text, tooLarge }`；非流对象退化为空体。 */
export async function readRequestBody(req) {
  if (isPlainObject(req) && (typeof req.body === 'string' || Buffer.isBuffer(req.body) || isPlainObject(req.body))) {
    return { text: req.body, tooLarge: false };
  }
  if (req === null || req === undefined || typeof req[Symbol.asyncIterator] !== 'function') {
    return { text: '', tooLarge: false };
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
    size += buffer.length;
    if (size > MAX_BODY_BYTES) return { text: '', tooLarge: true };
    chunks.push(buffer);
  }
  return { text: Buffer.concat(chunks).toString('utf8'), tooLarge: false };
}

/** 把 `{ status, headers, body }` 写回 Node 响应；响应已断开就静默（绝不写日志，AC-10）。 */
export function writeResponse(res, result, options = {}) {
  if (res === null || res === undefined) return;
  const headers = isPlainObject(result?.headers) ? result.headers : BASE_HEADERS;
  // HEAD 与 GET 共享状态码与响应头，但不能有响应体（RFC 9110 §9.3.2）。
  const payload = options?.includeBody === false ? '' : JSON.stringify(result?.body ?? null);
  try {
    if (typeof res.setHeader === 'function') {
      for (const key of Object.keys(headers)) res.setHeader(key, headers[key]);
      if ('statusCode' in res || typeof res.statusCode === 'number') res.statusCode = result.status;
      if (typeof res.writeHead === 'function' && typeof res.end !== 'function') {
        res.writeHead(result.status, headers);
        return;
      }
      if (typeof res.end === 'function' && res.writableEnded !== true) res.end(payload);
      return;
    }
    if (typeof res.writeHead === 'function') {
      res.writeHead(result.status, headers);
      if (typeof res.end === 'function') res.end(payload);
      return;
    }
    // 兜底：给"只收集结果"的假对象用（用例/其他框架适配器）。
    res.status = result.status;
    res.headers = headers;
    res.body = payload;
  } catch {
    // 客户端断开：没有可恢复的动作，也不能把内容打进日志。
  }
}

/**
 * Node `req/res` 适配器（`webServer.register` 的 handler 形态）。
 *
 * 路由既可能是 `kind:'prefix'`（`/api/forge-devops`）也可能是 exact（`/cli`），两种都收到同一条
 * `req.url`，所以这里按**全路径**比对 `CLI_ROUTE_PATH`，不依赖注册方式。
 *
 * @param {{handleGet:Function, handlePost:Function}} api `createCliApi()` 的结果
 * @param {{path?: string}} [options] `path` 可覆盖端点（默认 `CLI_ROUTE_PATH`）
 * @returns {(req: object, res: object) => Promise<void>}
 */
export function toNodeRoute(api, options = {}) {
  const routePath = typeof options?.path === 'string' && options.path !== '' ? options.path : CLI_ROUTE_PATH;
  const trimmed = normalizeRoutePath(routePath);
  // 前缀注册时两条路径都会进来：`/cli`（读/保存）与 `/cli/selfcheck`（启动自检）。
  const selfCheckPath = normalizeRoutePath(`${trimmed}/selfcheck`);
  const installPath = normalizeRoutePath(`${trimmed}/install`);

  return async function handleForgeDevopsCliRequest(req, res) {
    let result;
    try {
      const { pathname, params } = splitRequestUrl(req?.url);

      if (pathname === installPath) {
        const method = String(req?.method ?? 'GET').toUpperCase();
        if (method === 'POST') {
          const body = await readRequestBody(req);
          result = body.tooLarge
            ? fail(400, CODES.BAD_REQUEST, '请求体过大')
            : await api.handleInstall({ headers: isPlainObject(req?.headers) ? req.headers : {}, rawBody: body.text });
        } else {
          result = fail(405, CODES.METHOD_NOT_ALLOWED, '安装只支持 POST', null, { allow: 'POST' });
        }
      } else if (pathname === selfCheckPath) {
        const method = String(req?.method ?? 'GET').toUpperCase();
        if (method === 'POST') {
          const body = await readRequestBody(req);
          result = body.tooLarge
            ? fail(400, CODES.BAD_REQUEST, '请求体过大')
            : await api.handleSelfCheck({ headers: isPlainObject(req?.headers) ? req.headers : {}, rawBody: body.text });
        } else {
          // GET 只看不跑：自检会启动子进程，不能让一个可被预取的 GET 触发执行。
          result = fail(405, CODES.METHOD_NOT_ALLOWED, '自检只支持 POST', null, { allow: 'POST' });
        }
      } else if (pathname !== trimmed) {
        result = fail(404, CODES.NOT_FOUND, '未知的配置端点');
      } else {
        const method = String(req?.method ?? 'GET').toUpperCase();
        if (method === 'GET' || method === 'HEAD') {
          result = await api.handleGet({ query: params });
          if (method === 'HEAD') {
            writeResponse(res, result, { includeBody: false });
            return;
          }
        } else if (method === 'POST') {
          const body = await readRequestBody(req);
          result = body.tooLarge
            ? fail(400, CODES.BAD_REQUEST, '请求体过大')
            : await api.handlePost({ headers: isPlainObject(req?.headers) ? req.headers : {}, rawBody: body.text });
        } else {
          result = fail(405, CODES.METHOD_NOT_ALLOWED, '只支持 GET/HEAD/POST', null, { allow: 'GET, POST, HEAD' });
        }
      }
    } catch {
      result = fail(500, CODES.SNAPSHOT_FAILED, '请求处理失败');
    }
    writeResponse(res, result);
  };
}
