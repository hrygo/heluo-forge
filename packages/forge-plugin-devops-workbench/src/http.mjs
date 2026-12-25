/**
 * `@heluo/forge-plugin-devops-workbench` 同源 HTTP 路由聚合器（CORP-DSH-DESIGN-028 §5.1）。
 *
 * 安全收敛规则：
 *   1. 不设 CORS 头，接入宿主 `connection` 同源会话鉴权；
 *   2. 全响应 `cache-control: no-store` 与 `x-content-type-options: nosniff`；
 *   3. 全部端点强制要求 `x-forge-workbench-request: 1` 自定义头防跨站伪造；
 *   4. 仅维护公共基础路由与各领域 `routes.mjs` 注册表，各域互不冲突。
 */
import { Buffer } from 'node:buffer';
import { connectionRejection } from '@heluo/forge-enterprise-bundle/connection-admission';
import { ERROR_CODES, WorkbenchError, toErrorEnvelope } from './shared/errors.mjs';
import { createDevRoutes } from './domains/dev/routes.mjs';
import { createOverviewRoutes } from './domains/overview/routes.mjs';
import { createRequirementRoutes } from './domains/requirement/routes.mjs';

export const WORKBENCH_API_PREFIX = '/api/forge-devops-workbench';
export const WORKBENCH_REQUEST_HEADER = 'x-forge-workbench-request';

const MAX_BODY_BYTES = 128 * 1024;

const BASE_HEADERS = Object.freeze({
  'cache-control': 'no-store',
  'content-type': 'application/json; charset=utf-8',
  'x-content-type-options': 'nosniff',
});

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const headersOf = (extra = null) => (extra ? { ...BASE_HEADERS, ...extra } : BASE_HEADERS);

function ok(body, status = 200, extraHeaders = null) {
  return { status, headers: headersOf(extraHeaders), body };
}

function failFromError(err, endpointKind = 'enterprise', requestId = '', extraHeaders = null) {
  if (err instanceof WorkbenchError) {
    return {
      status: err.httpStatus,
      headers: headersOf(extraHeaders),
      body: toErrorEnvelope(err, { endpointKind, requestId }),
    };
  }
  const wrapped = new WorkbenchError(ERROR_CODES.INTERNAL_ERROR, undefined, { requestId });
  return {
    status: wrapped.httpStatus,
    headers: headersOf(extraHeaders),
    body: toErrorEnvelope(wrapped, { endpointKind, requestId }),
  };
}

function normalizePath(raw) {
  if (typeof raw !== 'string' || raw === '') return '/';
  return raw.length > 1 && raw.endsWith('/') ? raw.slice(0, -1) : raw;
}

/**
 * 拆解 origin-form URL，不依赖写死 baseUrl 字面量。
 *
 * @param {string} rawUrl
 */
export function splitRequestUrl(rawUrl) {
  const text = typeof rawUrl === 'string' && rawUrl !== '' ? rawUrl : '/';
  const hashAt = text.indexOf('#');
  const noHash = hashAt === -1 ? text : text.slice(0, hashAt);
  const queryAt = noHash.indexOf('?');
  const pathname = normalizePath(queryAt === -1 ? noHash : noHash.slice(0, queryAt));
  const search = queryAt === -1 ? '' : noHash.slice(queryAt + 1);
  return { pathname, params: new URLSearchParams(search) };
}

function headerValue(headers, name) {
  if (!headers) return undefined;
  if (typeof headers.get === 'function') {
    const val = headers.get(name);
    return typeof val === 'string' ? val : undefined;
  }
  if (typeof headers !== 'object') return undefined;
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) {
      return Array.isArray(v) ? String(v[0] ?? '') : typeof v === 'string' ? v : undefined;
    }
  }
  return undefined;
}

function assertRequestHeader(headers) {
  const value = headerValue(headers, WORKBENCH_REQUEST_HEADER);
  if (value !== '1') {
    throw new WorkbenchError(
      ERROR_CODES.REQUEST_HEADER_REQUIRED,
      `缺少或无效请求头 ${WORKBENCH_REQUEST_HEADER}: 1`,
      { httpStatus: 403, upstream: 'workbench-http' },
    );
  }
}

function parseJsonBody(rawBody) {
  if (isPlainObject(rawBody)) return rawBody;
  const text = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody ?? '');
  if (text.trim() === '') return {};
  try {
    const parsed = JSON.parse(text);
    if (!isPlainObject(parsed)) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, 'JSON 请求体必须为对象');
    }
    return parsed;
  } catch (err) {
    if (err instanceof WorkbenchError) throw err;
    throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, 'JSON 请求体解析失败');
  }
}

async function readRequestBody(req, { maxBytes = MAX_BODY_BYTES, binary = false } = {}) {
  if (isPlainObject(req) && (typeof req.body === 'string' || Buffer.isBuffer(req.body) || isPlainObject(req.body))) {
    if (binary && typeof req.body === 'string') {
      return { text: Buffer.from(req.body, 'utf8'), tooLarge: false };
    }
    return { text: req.body, tooLarge: false };
  }
  if (!req || typeof req[Symbol.asyncIterator] !== 'function') {
    return { text: binary ? Buffer.alloc(0) : '', tooLarge: false };
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
    size += buf.length;
    if (size > maxBytes) {
      if (typeof req.destroy === 'function') req.destroy();
      return { text: binary ? Buffer.alloc(0) : '', tooLarge: true };
    }
    chunks.push(buf);
  }
  const joined = Buffer.concat(chunks);
  return { text: binary ? joined : joined.toString('utf8'), tooLarge: false };
}

function buildSafeContentDisposition(fileName) {
  const cleaned = String(fileName ?? '')
    .replace(/[\r\n\0"/\\]+/gu, '_')
    .trim();
  if (!cleaned) return '';
  const asciiFallback = cleaned.replace(/[^\x20-\x7e]/gu, '_').replace(/^[._]+$/u, '') || 'download.docx';
  const encoded = encodeURIComponent(cleaned);
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

function binaryResponse({ buffer, contentType = 'application/octet-stream', fileName = '', status = 200, extraHeaders = null }) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer ?? '');
  return {
    __binary: true,
    status,
    buffer: buf,
    contentType,
    fileName,
    extraHeaders,
  };
}

function writeResponse(res, result) {
  if (!res) return;
  const headers = isPlainObject(result?.headers) ? result.headers : BASE_HEADERS;
  const isBinary = Boolean(result?.isBinary && Buffer.isBuffer(result?.body));
  const payload = isBinary ? result.body : JSON.stringify(result?.body ?? null);
  try {
    if (typeof res.setHeader === 'function') {
      for (const key of Object.keys(headers)) res.setHeader(key, headers[key]);
      if ('statusCode' in res || typeof res.statusCode === 'number') res.statusCode = result.status;
      if (typeof res.end === 'function' && res.writableEnded !== true) res.end(payload);
      return;
    }
    if (typeof res.writeHead === 'function') {
      res.writeHead(result.status, headers);
      if (typeof res.end === 'function') res.end(payload);
      return;
    }
    res.status = result.status;
    res.headers = headers;
    res.body = payload;
  } catch {
    // 忽略客户端已断开的写异常
  }
}

function toIntOrDefault(val, fallback, min = 1, max = 200) {
  if (val === null || val === undefined || val === '') return fallback;
  const n = Number(val);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `分页或数字参数越界（允许 ${min}-${max}）`);
  }
  return n;
}

function buildCoreRoutes(service) {
  return [
    {
      path: '/bootstrap',
      methods: ['GET'],
      allow: 'GET',
      async handler({ params }) {
        const refresh = params?.get('refresh') === '1' || params?.get('refresh') === 'true';
        return service.getBootstrap({ refresh });
      },
    },
    {
      path: '/config',
      methods: ['GET', 'PUT', 'POST'],
      allow: 'GET, PUT',
      async handler({ method, rawBody }) {
        if (method === 'GET') {
          return service.getRuntimeConfig();
        }
        return service.updateRuntimeConfig(parseJsonBody(rawBody));
      },
    },
    {
      path: '/prompt/build',
      methods: ['POST'],
      allow: 'POST',
      async handler({ rawBody }) {
        return service.buildPrompt(parseJsonBody(rawBody));
      },
    },
    {
      path: '/preferences',
      methods: ['PUT', 'POST'],
      allow: 'PUT',
      async handler({ rawBody }) {
        return service.savePreferences(parseJsonBody(rawBody));
      },
    },
  ];
}

function compileDynamicRoute(route) {
  const parts = normalizePath(route.path).split('/').filter(Boolean);
  const paramNames = [];
  const regexParts = parts.map((seg) => {
    if (seg.startsWith(':') && seg.length > 1) {
      paramNames.push(seg.slice(1));
      return '([^/]+)';
    }
    return seg.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  });
  return {
    route,
    paramNames,
    regex: new RegExp(`^/${regexParts.join('/')}$`, 'u'),
  };
}

function matchDynamicRoute(dynamicRoutes, normSub) {
  for (const item of dynamicRoutes) {
    const match = item.regex.exec(normSub);
    if (!match) continue;
    const pathParams = {};
    for (let i = 0; i < item.paramNames.length; i += 1) {
      try {
        pathParams[item.paramNames[i]] = decodeURIComponent(match[i + 1]);
      } catch {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '请求路径参数编码无效');
      }
    }
    return { route: item.route, pathParams };
  }
  return null;
}

/**
 * 与具体 HTTP 服务器解耦的工作台同源路由处理器。
 *
 * @param {ReturnType<import('./service.mjs').createWorkbenchService>} service
 * @param {{ getConnection?: () => object | undefined }} [options]
 */
export function createWorkbenchHttpApi(service, options = {}) {
  const getEndpointKind = () => service?.endpointKind ?? 'enterprise';
  const getConnection = typeof options?.getConnection === 'function' ? options.getConnection : undefined;

  const helpers = Object.freeze({ toIntOrDefault, parseJsonBody, binaryResponse });
  const routes = [
    ...buildCoreRoutes(service),
    ...createOverviewRoutes(service, helpers),
    ...createRequirementRoutes(service, helpers),
    ...createDevRoutes(service, helpers),
  ];
  const staticRoutes = routes.filter((r) => !r.path.includes(':'));
  const dynamicRoutes = routes.filter((r) => r.path.includes(':')).map(compileDynamicRoute);
  const routeTable = new Map(staticRoutes.map((route) => [route.path, route]));

  async function dispatch({ method = 'GET', pathname, params, headers = {}, rawBody = '', signal, socket }) {
    const endpointKind = getEndpointKind();
    const subPath = pathname.startsWith(WORKBENCH_API_PREFIX)
      ? pathname.slice(WORKBENCH_API_PREFIX.length) || '/'
      : pathname;
    const normSub = normalizePath(subPath);

    try {
      // DSH rc.2 的 admit 会读 signal/socket 拒绝已断开或取消的请求；不要把这两个事实丢掉。
      const connRejected = connectionRejection({ headers, method, signal, socket }, getConnection);
      if (connRejected === 401) {
        return failFromError(
          new WorkbenchError(ERROR_CODES.UNAUTHORIZED, '未通过宿主同源会话鉴权', {
            httpStatus: 401,
            upstream: 'workbench-http',
          }),
          endpointKind,
        );
      }
      if (connRejected === 403) {
        return failFromError(
          new WorkbenchError(ERROR_CODES.FORBIDDEN, '同源连接来源被拒绝', {
            httpStatus: 403,
            upstream: 'workbench-http',
          }),
          endpointKind,
        );
      }
      if (connRejected) {
        return failFromError(
          new WorkbenchError(ERROR_CODES.UNAVAILABLE, '宿主连接鉴权服务暂时不可用', {
            httpStatus: 503,
            upstream: 'workbench-http',
          }),
          endpointKind,
        );
      }

      assertRequestHeader(headers);

      let route = routeTable.get(normSub);
      let pathParams = {};
      if (!route) {
        const matched = matchDynamicRoute(dynamicRoutes, normSub);
        if (matched) {
          route = matched.route;
          pathParams = matched.pathParams;
        }
      }
      if (!route) {
        return failFromError(
          new WorkbenchError(ERROR_CODES.NOT_FOUND, undefined, { httpStatus: 404 }),
          endpointKind,
        );
      }

      const upper = String(method || 'GET').toUpperCase();
      if (!route.methods.includes(upper)) {
        return failFromError(
          new WorkbenchError(ERROR_CODES.METHOD_NOT_ALLOWED, `只支持 ${route.allow}`, { httpStatus: 405 }),
          endpointKind,
          '',
          { allow: route.allow },
        );
      }

      const out = await route.handler({ method: upper, params, pathParams, headers, rawBody, ...helpers });
      if (out && out.__binary === true && Buffer.isBuffer(out.buffer)) {
        const disposition = buildSafeContentDisposition(out.fileName);
        return {
          status: out.status ?? 200,
          isBinary: true,
          headers: headersOf({
            'content-type': out.contentType || 'application/octet-stream',
            'content-length': String(out.buffer.length),
            ...(disposition ? { 'content-disposition': disposition } : {}),
            ...(out.extraHeaders ?? {}),
          }),
          body: out.buffer,
        };
      }
      return ok(out);
    } catch (err) {
      return failFromError(err, endpointKind);
    }
  }

  function resolveRouteMeta(pathname) {
    const subPath = pathname.startsWith(WORKBENCH_API_PREFIX)
      ? pathname.slice(WORKBENCH_API_PREFIX.length) || '/'
      : pathname;
    const normSub = normalizePath(subPath);
    const staticMatch = routeTable.get(normSub);
    if (staticMatch) return staticMatch;
    for (const item of dynamicRoutes) {
      if (item.regex.test(normSub)) return item.route;
    }
    return null;
  }

  return Object.freeze({ dispatch, resolveRouteMeta });
}

/**
 * Node `req/res` 适配器（供 `webServer.register` 使用）。
 */
export function toNodeRoute(api) {
  return async function handleForgeDevopsWorkbenchRequest(req, res) {
    let result;
    try {
      const { pathname, params } = splitRequestUrl(req?.url);
      const method = String(req?.method ?? 'GET').toUpperCase();
      const routeMeta = typeof api?.resolveRouteMeta === 'function' ? api.resolveRouteMeta(pathname) : null;
      const maxBytes = Number.isInteger(routeMeta?.maxBodyBytes) && routeMeta.maxBodyBytes > 0
        ? routeMeta.maxBodyBytes
        : MAX_BODY_BYTES;
      const isBinaryBody = routeMeta?.binaryBody === true;
      let rawBody = isBinaryBody ? Buffer.alloc(0) : '';
      if (method === 'POST' || method === 'PUT') {
        const body = await readRequestBody(req, { maxBytes, binary: isBinaryBody });
        if (body.tooLarge) {
          const limitLabel = maxBytes >= 1024 * 1024
            ? `${Math.round(maxBytes / (1024 * 1024))} MiB`
            : `${Math.round(maxBytes / 1024)} KiB`;
          result = failFromError(new WorkbenchError(ERROR_CODES.BAD_REQUEST, `请求体超过 ${limitLabel} 上限`));
          writeResponse(res, result);
          return;
        }
        rawBody = body.text;
      }
      result = await api.dispatch({
        method,
        pathname,
        params,
        headers: isPlainObject(req?.headers) ? req.headers : {},
        rawBody,
        signal: req?.signal,
        socket: req?.socket !== null && typeof req?.socket === 'object'
          ? { destroyed: req.socket.destroyed === true }
          : undefined,
      });
    } catch (err) {
      result = failFromError(err);
    }
    writeResponse(res, result);
  };
}
