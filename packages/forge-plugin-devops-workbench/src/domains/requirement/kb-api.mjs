/**
 * 需求知识库 RAG 语义检索与文档列表查询模块（CORP-DSH-TOOLS-002 §3.4.1 & CORP-DSH-DESIGN-028A §5.1）。
 *
 * 严格遵循内网探针与源码核验口径：
 *   1. 支持双轨检索：配置了 `runtime.ekbConfig` 时优先直连 `/ekb/api/openapi/ai/v1/vector/search`
 *      （支持 `scope` 指定需求库/架构规范库、按 `minScore` 过滤 0.002 级低分噪声切片），失败时自动降级；
 *   2. 兜底/默认走 `/rdp/vpgatway/aiprovider/api/llm/search`：无命中与缺参返回 `HTTP 200 + 空响应体`，
 *      必须按合法 0 命中处理，不得报 JSON 解析错误；
 *   3. 生产响应 `pageId` / `spaceId` / `pageContentId` 为 18–22 位裸整数，必须先字符串化后再 `JSON.parse`；
 *   4. 兼容数组 `[{...}]`、`{ data: [...] }` 与单对象 `{...}` 三种顶层响应形态（EKB 直连为 `{ code: "1", data: [...] }`）；
 *   5. 知识库文档“已解析可检索”口径为 `status === '上架成功'`（`knowledgeBaseStatus=2`），反查正文兼容 `..docx` 规整。
 */
import { DEFAULT_EKB_IP_PORT, DEFAULT_EKB_MIN_SCORE } from '../../shared/config.mjs';
import { ERROR_CODES, WorkbenchError } from '../../shared/errors.mjs';
import { parseDocxOutlineAndText, quoteLargeJsonIntegers } from './ooxml.mjs';

const HTML_BODY_RE = /^\s*(?:<!doctype\s+html|<html\b)/iu;
const DEFAULT_MAX_EXPAND_CHARS = 12000;
const MIN_EXPAND_CHARS = 1000;
const MAX_EXPAND_CHARS = 32000;
const DEFAULT_KB_TOP_K = 8;
const MAX_KB_TOP_K = 20;
const PURE_NUMERIC_ID_RE = /^\d{6,30}$/u;
const VALID_KB_SCOPES = new Set(['requirement', 'architecture', 'all']);
const VALID_KB_MODES = new Set(['auto', 'ekb', 'proxy']);

function clampExpandChars(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_MAX_EXPAND_CHARS;
  return Math.min(MAX_EXPAND_CHARS, Math.max(MIN_EXPAND_CHARS, Math.floor(n)));
}

function clampTopK(value) {
  if (value === undefined || value === null || value === '') return DEFAULT_KB_TOP_K;
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_KB_TOP_K;
  return Math.min(MAX_KB_TOP_K, Math.max(1, Math.floor(n)));
}

function validateExplicitKnowledgeIds(knowledgeIds) {
  if (knowledgeIds === undefined || knowledgeIds === null) return null;
  if (!Array.isArray(knowledgeIds)) {
    throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, 'knowledgeIds 必须为字符串数组');
  }
  const normalized = [];
  for (const raw of knowledgeIds) {
    const id = String(raw ?? '').trim();
    if (!id) continue;
    if (id.includes('-') || !PURE_NUMERIC_ID_RE.test(id)) {
      throw new WorkbenchError(
        ERROR_CODES.BAD_REQUEST,
        'knowledgeIds 必须传纯数字知识库 ID，不得传入 "spaceId-knowledgeId" 拼接格式',
      );
    }
    if (!normalized.includes(id)) normalized.push(id);
  }
  return normalized;
}

function resolveTargetKbIds({ scope, explicitIds, ekbConfig }) {
  if (explicitIds && explicitIds.length > 0) return explicitIds;
  if (!ekbConfig) return [];
  const reqIds = Array.isArray(ekbConfig.requirementKbIds) ? ekbConfig.requirementKbIds : [];
  const archIds = Array.isArray(ekbConfig.architectureKbIds) ? ekbConfig.architectureKbIds : [];
  if (scope === 'requirement') return [...reqIds];
  if (scope === 'architecture') return [...archIds];
  const merged = [...reqIds];
  for (const id of archIds) {
    if (!merged.includes(id)) merged.push(id);
  }
  return merged;
}

function hasCompleteEkbCredentials(ekbConfig) {
  return Boolean(
    ekbConfig
    && typeof ekbConfig.tenantId === 'string' && PURE_NUMERIC_ID_RE.test(ekbConfig.tenantId)
    && typeof ekbConfig.appId === 'string' && ekbConfig.appId.trim() !== '',
  );
}

function normalizeHitArray(parsed) {
  if (Array.isArray(parsed)) return parsed;
  if (parsed && typeof parsed === 'object') {
    if (Array.isArray(parsed.data)) return parsed.data;
    if (Array.isArray(parsed.items)) return parsed.items;
    if (Array.isArray(parsed.resultList)) return parsed.resultList;
    if (typeof parsed.sourceText === 'string' || typeof parsed.sourceName === 'string' || parsed.pageId !== undefined) {
      return [parsed];
    }
  }
  return null;
}

function sanitizeHitItem(item) {
  const raw = item && typeof item === 'object' ? item : {};
  return {
    query: String(raw.query ?? ''),
    sourceText: String(raw.sourceText ?? ''),
    sourceName: String(raw.sourceName ?? ''),
    sourcePage: raw.sourcePage !== undefined && raw.sourcePage !== null ? String(raw.sourcePage) : '',
    score: raw.score && typeof raw.score === 'object'
      ? {
        type: String(raw.score.type ?? 'rerank'),
        value: Number.isFinite(Number(raw.score.value)) ? Number(raw.score.value) : null,
      }
      : null,
    pageId: raw.pageId !== undefined && raw.pageId !== null ? String(raw.pageId) : '',
    spaceId: raw.spaceId !== undefined && raw.spaceId !== null ? String(raw.spaceId) : '',
    spaceTitle: String(raw.spaceTitle ?? ''),
    filePath: String(raw.filePath ?? ''),
    fileMdPath: String(raw.fileMdPath ?? ''),
    pageUrl: String(raw.pageUrl ?? ''),
    sourceType: raw.sourceType ?? null,
    knowledgeType: raw.knowledgeType ?? null,
    category: String(raw.category ?? ''),
  };
}

function linkTimeoutAndSignal(outerSignal, timeoutMs) {
  const controller = new AbortController();
  let timedOut = false;
  let outerAborted = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error('TIMEOUT'));
  }, timeoutMs);
  timer.unref?.();
  const onAbort = () => {
    outerAborted = true;
    controller.abort(outerSignal?.reason);
  };
  if (outerSignal) {
    if (outerSignal.aborted) onAbort();
    else outerSignal.addEventListener('abort', onAbort, { once: true });
  }
  return {
    signal: controller.signal,
    wasTimedOut: () => timedOut,
    wasOuterAborted: () => outerAborted,
    cleanup() {
      clearTimeout(timer);
      if (outerSignal) outerSignal.removeEventListener('abort', onAbort);
    },
  };
}

/**
 * 创建需求知识库 API 适配器。
 *
 * @param {{ runtime: object, getRmpClient: () => object, logger?: Function }} options
 */
export function createKbApi({ runtime, getRmpClient, logger }) {
  async function postRagSearch({ baseUrl, query, token = '', signal, timeoutMs, requestId = '' }) {
    const headers = {
      'content-type': 'application/json',
      accept: 'application/json',
    };
    if (token) {
      headers.authorization = `Bearer ${token.replace(/^bearer\s+/iu, '')}`;
    }
    const linked = linkTimeoutAndSignal(signal, timeoutMs);
    try {
      const response = await runtime.fetchImpl(`${baseUrl}/rdp/vpgatway/aiprovider/api/llm/search`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ search: query }),
        redirect: 'manual',
        signal: linked.signal,
      });
      if (response.status >= 300 && response.status < 400) {
        throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, '知识库检索返回非预期重定向，已阻断', {
          httpStatus: 502,
          upstream: 'rag-api',
          requestId,
        });
      }
      const text = await response.text();
      return { status: response.status, text };
    } catch (err) {
      if (err instanceof WorkbenchError) throw err;
      if (linked.wasOuterAborted()) {
        throw new WorkbenchError(ERROR_CODES.CONFLICT_BUSY, '知识库检索已被调用方取消', {
          upstream: 'rag-api',
          retryable: false,
          requestId,
          cause: err,
        });
      }
      throw new WorkbenchError(
        ERROR_CODES.UNAVAILABLE,
        linked.wasTimedOut() ? '需求知识库 RAG 检索超时' : '需求知识库 RAG 检索连接失败',
        { upstream: 'rag-api', retryable: true, requestId, cause: err },
      );
    } finally {
      linked.cleanup();
    }
  }

  async function postEkbDirectSearch({
    baseUrl,
    ekbConfig,
    query,
    knowledgeIdList,
    token = '',
    signal,
    timeoutMs,
    requestId = '',
  }) {
    const headers = {
      'content-type': 'application/json',
      accept: 'application/json',
    };
    if (token) {
      headers.authorization = `Bearer ${token.replace(/^bearer\s+/iu, '')}`;
    }
    const resolvedUserId = String(ekbConfig.userId || runtime.resolveEkbUserId?.() || 'heluo-forge').trim() || 'heluo-forge';
    const body = JSON.stringify({
      appId: ekbConfig.appId,
      userId: resolvedUserId,
      tenantId: ekbConfig.tenantId,
      ipPort: ekbConfig.ipPort || DEFAULT_EKB_IP_PORT,
      query,
      knowledgeIdList,
    });
    const linked = linkTimeoutAndSignal(signal, timeoutMs);
    try {
      const response = await runtime.fetchImpl(`${baseUrl}/ekb/api/openapi/ai/v1/vector/search`, {
        method: 'POST',
        headers,
        body,
        redirect: 'manual',
        signal: linked.signal,
      });
      if (response.status >= 300 && response.status < 400) {
        throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, 'EKB 直连检索返回非预期重定向，已阻断', {
          httpStatus: 502,
          upstream: 'ekb-api',
          requestId,
        });
      }
      const text = await response.text();
      return { status: response.status, text };
    } catch (err) {
      if (err instanceof WorkbenchError) throw err;
      if (linked.wasOuterAborted()) {
        throw new WorkbenchError(ERROR_CODES.CONFLICT_BUSY, 'EKB 直连检索已被调用方取消', {
          upstream: 'ekb-api',
          retryable: false,
          requestId,
          cause: err,
        });
      }
      throw new WorkbenchError(
        ERROR_CODES.UNAVAILABLE,
        linked.wasTimedOut() ? 'EKB 直连向量检索超时' : 'EKB 直连向量检索连接失败',
        { upstream: 'ekb-api', retryable: true, requestId, cause: err },
      );
    } finally {
      linked.cleanup();
    }
  }

  async function runEkbDirectAttempt({
    baseUrl,
    ekbConfig,
    query,
    knowledgeIdList,
    signal,
    timeoutMs,
    requestId,
  }) {
    let res = await postEkbDirectSearch({
      baseUrl,
      ekbConfig,
      query,
      knowledgeIdList,
      signal,
      timeoutMs,
      requestId,
    });
    if (res.status === 401 || res.status === 403) {
      const optionalToken = await runtime.resolveOptionalToken();
      if (optionalToken) {
        res = await postEkbDirectSearch({
          baseUrl,
          ekbConfig,
          query,
          knowledgeIdList,
          token: optionalToken,
          signal,
          timeoutMs,
          requestId,
        });
      }
      if (res.status === 401 || res.status === 403) {
        throw new WorkbenchError(ERROR_CODES.UPSTREAM_AUTH_DENIED, 'EKB 直连服务鉴权失败（HTTP 401/403）', {
          httpStatus: res.status,
          upstream: 'ekb-api',
          retryable: false,
          requestId,
        });
      }
    }
    if (res.status < 200 || res.status >= 300) {
      throw new WorkbenchError(
        res.status === 404 ? ERROR_CODES.NOT_FOUND : ERROR_CODES.UNAVAILABLE,
        `EKB 直连检索失败（HTTP ${res.status}）`,
        { httpStatus: res.status, upstream: 'ekb-api', retryable: res.status >= 500, requestId },
      );
    }
    if (HTML_BODY_RE.test(res.text) || res.text.trim() === '') {
      throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, 'EKB 直连检索返回 HTML 或空响应', {
        httpStatus: 502,
        upstream: 'ekb-api',
        requestId,
      });
    }
    let parsed;
    try {
      parsed = JSON.parse(quoteLargeJsonIntegers(res.text));
    } catch {
      throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, 'EKB 直连检索响应不是合法 JSON', {
        httpStatus: 502,
        upstream: 'ekb-api',
        requestId,
      });
    }
    if (!parsed || typeof parsed !== 'object' || String(parsed.code ?? '') !== '1' || !Array.isArray(parsed.data)) {
      const msg = typeof parsed?.msg === 'string' && parsed.msg.trim() ? parsed.msg.trim() : `code=${String(parsed?.code ?? 'unknown')}`;
      throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, `EKB 直连检索返回业务错误（${msg}）`, {
        httpStatus: 502,
        upstream: 'ekb-api',
        requestId,
      });
    }
    return { status: res.status, rawItems: parsed.data };
  }

  async function expandDocumentByName({ expandDocName, maxExpandChars, signal, requestId }) {
    const cleanName = String(expandDocName ?? '').trim();
    if (!cleanName) return { expandedDoc: null, expandWarning: '' };

    const authState = runtime.resolveAuthSession({ allowSignedOut: true });
    if (!authState.ready) {
      return { expandedDoc: null, expandWarning: '未登录企业 IAM，无法反查整篇知识库文档正文' };
    }
    const rmp = typeof getRmpClient === 'function' ? getRmpClient() : getRmpClient;
    if (!rmp || typeof rmp.listPageByDocVer !== 'function' || typeof rmp.downloadDoc !== 'function') {
      return { expandedDoc: null, expandWarning: 'RDP 客户端尚未就绪，跳过整篇正文展开' };
    }

    const singleDotName = cleanName.replace(/\.{2,}(docx|doc)$/iu, '.$1');
    const baseNameNoExt = singleDotName.replace(/\.(docx|doc)$/iu, '').trim();
    const candidateNames = [cleanName];
    if (singleDotName && !candidateNames.includes(singleDotName)) candidateNames.push(singleDotName);
    if (baseNameNoExt && baseNameNoExt.length >= 2 && !candidateNames.includes(baseNameNoExt)) {
      candidateNames.push(baseNameNoExt);
    }

    try {
      let rows = [];
      for (const queryName of candidateNames) {
        let kbList = await rmp.listPageByDocVer({
          sessionKey: authState.sessionKey,
          docName: queryName,
          knowledgeBaseStatus: '2',
          currentPage: 1,
          numPerPage: 5,
          signal,
          requestId,
        });
        rows = Array.isArray(kbList?.data?.resultList) ? kbList.data.resultList : [];
        if (rows.length === 0) {
          kbList = await rmp.listPageByDocVer({
            sessionKey: authState.sessionKey,
            docName: queryName,
            currentPage: 1,
            numPerPage: 5,
            signal,
            requestId,
          });
          rows = Array.isArray(kbList?.data?.resultList) ? kbList.data.resultList : [];
        }
        if (rows.length > 0) break;
      }
      if (rows.length === 0) {
        return { expandedDoc: null, expandWarning: `知识库列表未查到匹配文档: ${cleanName}` };
      }

      const exact = rows.find((r) => {
        const fn = String(r?.sfilename ?? '').trim();
        return fn === cleanName || fn === singleDotName;
      }) ?? rows[0];
      const docId = String(exact?.doc_id ?? exact?.docid ?? exact?.iid ?? '').trim();
      if (!docId) {
        return { expandedDoc: null, expandWarning: `匹配到的文档缺少 doc_id: ${cleanName}` };
      }

      const binary = await rmp.downloadDoc({
        sessionKey: authState.sessionKey,
        docId,
        signal,
        requestId,
      });
      const parsed = parseDocxOutlineAndText(binary.buffer);
      const fullText = parsed.plainText ?? '';
      const truncated = fullText.length > maxExpandChars;
      const text = truncated ? `${fullText.slice(0, maxExpandChars)}\n...[已按 ${maxExpandChars} 字符上限截断]` : fullText;

      return {
        expandedDoc: {
          docId,
          fileName: String(exact?.sfilename ?? cleanName),
          docType: String(exact?.idoc_type ?? ''),
          status: String(exact?.status ?? ''),
          headingCount: parsed.headingCount,
          headings: parsed.headings.slice(0, 60),
          truncated,
          text,
        },
        expandWarning: '',
      };
    } catch (err) {
      return {
        expandedDoc: null,
        expandWarning: `展开整篇文档失败（${err?.code ?? 'EXPAND_FAILED'}）：${err?.message ?? '请改用命中片段或手动核对'}`,
      };
    }
  }

  async function runProxyAttempt({ baseUrl, cleanQuery, signal, timeoutMs, requestId }) {
    let res = await postRagSearch({
      baseUrl,
      query: cleanQuery,
      signal,
      timeoutMs,
      requestId,
    });

    if (res.status === 401 || res.status === 403) {
      const optionalToken = await runtime.resolveOptionalToken();
      if (optionalToken) {
        res = await postRagSearch({
          baseUrl,
          query: cleanQuery,
          token: optionalToken,
          signal,
          timeoutMs,
          requestId,
        });
      }
      if (res.status === 401 || res.status === 403) {
        throw new WorkbenchError(ERROR_CODES.UPSTREAM_AUTH_DENIED, '需求知识库服务鉴权失败（HTTP 401/403）', {
          httpStatus: res.status,
          upstream: 'rag-api',
          retryable: false,
          requestId,
        });
      }
    }

    if (res.status === 404) {
      throw new WorkbenchError(ERROR_CODES.NOT_FOUND, '需求知识库检索接口不存在（HTTP 404）', {
        httpStatus: 404,
        upstream: 'rag-api',
        retryable: false,
        requestId,
      });
    }
    if (res.status === 400) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '知识库检索请求参数无效（HTTP 400）', {
        httpStatus: 400,
        upstream: 'rag-api',
        retryable: false,
        requestId,
      });
    }
    if (res.status >= 500) {
      throw new WorkbenchError(ERROR_CODES.UNAVAILABLE, `需求知识库服务异常（HTTP ${res.status}）`, {
        httpStatus: 503,
        upstream: 'rag-api',
        retryable: true,
        requestId,
      });
    }
    if (res.status < 200 || res.status >= 300) {
      throw new WorkbenchError(ERROR_CODES.UNAVAILABLE, `需求知识库返回异常状态 HTTP ${res.status}`, {
        httpStatus: res.status,
        upstream: 'rag-api',
        retryable: false,
        requestId,
      });
    }

    if (res.text.trim() === '') {
      return { status: res.status, emptyBody: true, rawItems: [] };
    }

    if (HTML_BODY_RE.test(res.text)) {
      throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, '知识库检索返回 HTML 拦截页', {
        httpStatus: 502,
        upstream: 'rag-api',
        requestId,
      });
    }

    let parsed;
    try {
      parsed = JSON.parse(quoteLargeJsonIntegers(res.text));
    } catch {
      throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, '知识库检索响应不是合法 JSON', {
        httpStatus: 502,
        upstream: 'rag-api',
        requestId,
      });
    }

    const rawItems = normalizeHitArray(parsed);
    if (rawItems === null) {
      throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, '知识库检索响应结构异常', {
        httpStatus: 502,
        upstream: 'rag-api',
        requestId,
      });
    }
    return { status: res.status, emptyBody: false, rawItems };
  }

  async function searchKnowledgeBase({
    query,
    scope = 'requirement',
    knowledgeIds,
    topK = DEFAULT_KB_TOP_K,
    minScore,
    mode = 'auto',
    expandDocName = '',
    maxExpandChars = DEFAULT_MAX_EXPAND_CHARS,
    signal,
    requestId = '',
  } = {}) {
    runtime.assertActive();
    const cleanQuery = String(query ?? '').trim();
    if (cleanQuery === '') {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '请提供知识库检索关键词或查询语句 query', { requestId });
    }
    const normScope = String(scope ?? 'requirement').trim() || 'requirement';
    if (!VALID_KB_SCOPES.has(normScope)) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `不支持的 scope: ${normScope}（仅支持 requirement / architecture / all）`, { requestId });
    }
    const normMode = String(mode ?? 'auto').trim() || 'auto';
    if (!VALID_KB_MODES.has(normMode)) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `不支持的 mode: ${normMode}（仅支持 auto / ekb / proxy）`, { requestId });
    }
    const explicitIds = validateExplicitKnowledgeIds(knowledgeIds);
    const hasExplicitMinScore = minScore !== undefined && minScore !== null && minScore !== '';
    if (hasExplicitMinScore) {
      const scoreVal = Number(minScore);
      if (!Number.isFinite(scoreVal) || scoreVal < 0 || scoreVal > 1) {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, 'minScore 必须为 0 到 1 之间的有效数值', { requestId });
      }
    }

    const cappedTopK = clampTopK(topK);
    const cappedExpandChars = clampExpandChars(maxExpandChars);
    const started = Date.now();
    const tracked = runtime.trackController(signal);

    try {
      const baseUrl = runtime.apiBaseUrl;
      const timeoutMs = runtime.requestTimeoutMs || 10000;
      const ekbConfig = runtime.ekbConfig ?? null;
      const targetKbIds = resolveTargetKbIds({ scope: normScope, explicitIds, ekbConfig });
      const effectiveMinScore = hasExplicitMinScore
        ? Number(minScore)
        : (Number.isFinite(ekbConfig?.minScore) ? ekbConfig.minScore : DEFAULT_EKB_MIN_SCORE);

      if (normMode === 'ekb') {
        if (!hasCompleteEkbCredentials(ekbConfig)) {
          throw new WorkbenchError(
            ERROR_CODES.CONFIG_MISSING,
            '未完整配置 EKB 直连参数（需提供 tenantId / appId）',
            { upstream: 'ekb-api', requestId },
          );
        }
        if (targetKbIds.length === 0) {
          throw new WorkbenchError(
            ERROR_CODES.BAD_REQUEST,
            `当前 scope (${normScope}) 未配置或传入目标知识库 ID（knowledgeIds）`,
            { upstream: 'ekb-api', requestId },
          );
        }
      }

      const canAttemptEkb = normMode !== 'proxy' && hasCompleteEkbCredentials(ekbConfig) && targetKbIds.length > 0;
      let channel = 'rdp-proxy';
      let fallbackReason = '';
      let httpStatus = 200;
      let emptyBody = false;
      let rawItems = [];

      if (canAttemptEkb) {
        try {
          const ekbOut = await runEkbDirectAttempt({
            baseUrl,
            ekbConfig,
            query: cleanQuery,
            knowledgeIdList: targetKbIds,
            signal: tracked.controller.signal,
            timeoutMs,
            requestId,
          });
          channel = 'ekb-direct';
          httpStatus = ekbOut.status;
          rawItems = ekbOut.rawItems;
        } catch (err) {
          if (normMode === 'ekb' || err?.code === ERROR_CODES.CONFLICT_BUSY) {
            throw err;
          }
          fallbackReason = `EKB 直连失败已自动降级代理接口（${err?.message ?? err?.code ?? 'EKB_ERROR'}）`;
        }
      }

      if (channel === 'rdp-proxy') {
        const proxyOut = await runProxyAttempt({
          baseUrl,
          cleanQuery,
          signal: tracked.controller.signal,
          timeoutMs,
          requestId,
        });
        httpStatus = proxyOut.status;
        emptyBody = proxyOut.emptyBody;
        rawItems = proxyOut.rawItems;
      }

      const normalized = rawItems.map(sanitizeHitItem);
      let items = normalized;
      let filteredLowScoreCount = 0;

      if (channel === 'ekb-direct' || hasExplicitMinScore) {
        const kept = normalized.filter((it) => Number.isFinite(it.score?.value) && it.score.value >= effectiveMinScore);
        filteredLowScoreCount = normalized.length - kept.length;
        kept.sort((a, b) => (b.score?.value ?? 0) - (a.score?.value ?? 0));
        items = kept.slice(0, cappedTopK);
      } else if (items.length > cappedTopK) {
        items = items.slice(0, cappedTopK);
      }

      if (items.length === 0) {
        const defaultExpandTarget = expandDocName.trim();
        const { expandedDoc, expandWarning } = defaultExpandTarget
          ? await expandDocumentByName({
            expandDocName: defaultExpandTarget,
            maxExpandChars: cappedExpandChars,
            signal: tracked.controller.signal,
            requestId,
          })
          : { expandedDoc: null, expandWarning: '' };
        logger?.('workbench.kb.search', {
          channel,
          queryLength: cleanQuery.length,
          hitCount: 0,
          filteredLowScoreCount,
          expanded: Boolean(expandedDoc),
          httpStatus,
          emptyBody,
          durationMs: Date.now() - started,
        });
        return {
          ok: true,
          channel,
          query: cleanQuery,
          hitCount: 0,
          filteredLowScoreCount,
          items: [],
          expandedDoc,
          expandWarning,
          ...(fallbackReason ? { fallbackReason } : {}),
          message: filteredLowScoreCount > 0
            ? `知识库仅返回 ${filteredLowScoreCount} 条低于阈值 ${effectiveMinScore} 的低相关度片段，已判定为无有效命中`
            : '知识库未召回相近规范或历史文档',
        };
      }

      const { expandedDoc, expandWarning } = await expandDocumentByName({
        expandDocName,
        maxExpandChars: cappedExpandChars,
        signal: tracked.controller.signal,
        requestId,
      });

      logger?.('workbench.kb.search', {
        channel,
        queryLength: cleanQuery.length,
        hitCount: items.length,
        filteredLowScoreCount,
        expanded: Boolean(expandedDoc),
        httpStatus,
        emptyBody,
        durationMs: Date.now() - started,
      });

      return {
        ok: true,
        channel,
        query: cleanQuery,
        hitCount: items.length,
        filteredLowScoreCount,
        items,
        expandedDoc,
        expandWarning,
        ...(fallbackReason ? { fallbackReason } : {}),
      };
    } finally {
      tracked.release();
    }
  }

  async function listKnowledgeDocs({
    docName = '',
    docType = '',
    systemId = '',
    demandManager = '',
    knowledgeBaseStatus = '',
    currentPage = 1,
    numPerPage = 20,
    signal,
    requestId = '',
  } = {}) {
    runtime.assertActive();
    const authState = runtime.resolveAuthSession({ allowSignedOut: false });
    const tracked = runtime.trackController(signal);
    try {
      const rmp = typeof getRmpClient === 'function' ? getRmpClient() : getRmpClient;
      const raw = await rmp.listPageByDocVer({
        sessionKey: authState.sessionKey,
        docName,
        docType,
        systemId,
        demandManager,
        knowledgeBaseStatus,
        currentPage,
        numPerPage,
        signal: tracked.controller.signal,
        requestId,
      });
      const resultList = Array.isArray(raw?.data?.resultList) ? raw.data.resultList : [];
      return {
        ok: true,
        items: resultList.map((row) => ({
          scode: String(row?.scode ?? ''),
          docId: String(row?.doc_id ?? ''),
          iid: String(row?.iid ?? ''),
          fileName: String(row?.sfilename ?? ''),
          docType: String(row?.idoc_type ?? ''),
          docVer: String(row?.doc_ver ?? ''),
          docStatus: String(row?.docStatus ?? ''),
          kbStatus: String(row?.status ?? ''),
          systemName: row?.sys_name ?? null,
        })),
        totalRows: Number(raw?.data?.totalRows ?? resultList.length),
        currentPage: Number(raw?.data?.currentPage ?? currentPage),
        numPerPage: Number(raw?.data?.numPerPage ?? numPerPage),
      };
    } finally {
      tracked.release();
    }
  }

  return Object.freeze({
    searchKnowledgeBase,
    listKnowledgeDocs,
  });
}
