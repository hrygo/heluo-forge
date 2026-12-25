/**
 * 企业文档品牌档案与平台称呼动态配置客户端（GET /aic/api/workbench/doc-brand-profile）。
 *
 * 设计约束：
 *   1. 严格只读 GET，外网仓零真实机构名、零部门名、零真实 Logo PNG 字节；
 *   2. 内网运行时按端点/会话周期缓存并单飞去重，失败或超时一律静默降级为中性默认值，绝不阻塞工作台启动或文档渲染；
 *   3. 强制校验 `logo.pngBase64` 的 PNG 文件头与 `logo.sha256` 一致性及体积上限（<= 512 KiB）；
 *   4. 向浏览器 `bootstrap` 返回的公开摘要严格剥离二进制与 Base64 字节。
 */
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';

export const BRAND_PROFILE_API_PATH = '/aic/api/workbench/doc-brand-profile';
export const DEFAULT_BRAND_CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_LOGO_PNG_BYTES = 512 * 1024;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export const DEFAULT_ORG_SHORT_NAME = '示例企业';
export const DEFAULT_TECH_DEPT_NAME = '科技管理部门';

export const DEFAULT_BRAND_UI_LABELS = Object.freeze({
  workbenchTitle: 'DOP 工作台',
  dopPlatformName: 'DOP',
  rdpPlatformName: 'RDP',
});

export const DEFAULT_TEMPLATE_BRAND_META = Object.freeze({
  'business-req-v1.6': Object.freeze({
    fileNamePrefix: DEFAULT_ORG_SHORT_NAME,
    coverTitlePattern: '{orgShortName}_{subject}_业务需求说明书V1.6',
    coverHeaderTitlePattern: '{orgShortName}{subject}',
    coverDocTypeLabel: '业务需求说明书V1.6',
    textOverrides: Object.freeze({
      techDeptPlaceholder: DEFAULT_TECH_DEPT_NAME,
    }),
  }),
  'business-req-initiation-v1.6': Object.freeze({
    fileNamePrefix: DEFAULT_ORG_SHORT_NAME,
    coverTitlePattern: '{orgShortName}_{subject}_业务需求方案V1.6',
    coverHeaderTitlePattern: '{orgShortName}{subject}',
    coverDocTypeLabel: '业务需求方案V1.6',
    textOverrides: Object.freeze({}),
  }),
});

export const DEFAULT_RDP_EDITOR_META = Object.freeze({
  ridAesKey: '',
});

export const DEFAULT_BRAND_PROFILE = Object.freeze({
  source: 'default',
  profileVersion: 'default',
  orgName: DEFAULT_ORG_SHORT_NAME,
  orgShortName: DEFAULT_ORG_SHORT_NAME,
  techDeptName: DEFAULT_TECH_DEPT_NAME,
  uiLabels: DEFAULT_BRAND_UI_LABELS,
  logo: Object.freeze({
    mimeType: 'image/png',
    pngBuffer: null,
    sha256: '',
    widthPx: 204,
    heightPx: 48,
    extentCx: 1943100,
    extentCy: 457200,
  }),
  rdpEditor: DEFAULT_RDP_EDITOR_META,
  templates: DEFAULT_TEMPLATE_BRAND_META,
});

function sanitizeShortText(value, fallback = '', maxLen = 64) {
  if (typeof value !== 'string') return fallback;
  const cleaned = value.replace(/[\r\n\0]+/gu, ' ').trim();
  if (!cleaned) return fallback;
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen) : cleaned;
}

function normalizeUiLabels(rawLabels) {
  const src = rawLabels && typeof rawLabels === 'object' ? rawLabels : {};
  return Object.freeze({
    workbenchTitle: sanitizeShortText(src.workbenchTitle, DEFAULT_BRAND_UI_LABELS.workbenchTitle, 24),
    dopPlatformName: sanitizeShortText(src.dopPlatformName, DEFAULT_BRAND_UI_LABELS.dopPlatformName, 24),
    rdpPlatformName: sanitizeShortText(src.rdpPlatformName, DEFAULT_BRAND_UI_LABELS.rdpPlatformName, 24),
  });
}

function normalizeRdpEditorMeta(rawEditor) {
  if (!rawEditor || typeof rawEditor !== 'object') {
    return DEFAULT_RDP_EDITOR_META;
  }
  const rawKey = typeof rawEditor.ridAesKey === 'string'
    ? rawEditor.ridAesKey.replace(/[\r\n\0]+/gu, '').trim()
    : '';
  const byteLen = rawKey ? Buffer.byteLength(rawKey, 'utf8') : 0;
  // AES-ECB 合法密钥长度仅限 16 / 24 / 32 字节
  if (byteLen !== 16 && byteLen !== 24 && byteLen !== 32) {
    return DEFAULT_RDP_EDITOR_META;
  }
  return Object.freeze({ ridAesKey: rawKey });
}

function normalizePositiveInt(value, fallback) {
  const num = Number(value);
  return Number.isInteger(num) && num > 0 ? num : fallback;
}

function normalizeTemplateEntry(rawEntry, defaults, orgShortName, techDeptName) {
  const src = rawEntry && typeof rawEntry === 'object' ? rawEntry : {};
  const rawOverrides = src.textOverrides && typeof src.textOverrides === 'object' ? src.textOverrides : {};
  const textOverrides = {};
  for (const [k, v] of Object.entries(defaults.textOverrides ?? {})) {
    textOverrides[k] = sanitizeShortText(rawOverrides[k], k === 'techDeptPlaceholder' ? techDeptName : v, 128);
  }
  for (const [k, v] of Object.entries(rawOverrides)) {
    if (!(k in textOverrides) && typeof v === 'string') {
      const cleaned = sanitizeShortText(v, '', 128);
      if (cleaned) textOverrides[k] = cleaned;
    }
  }
  return Object.freeze({
    fileNamePrefix: sanitizeShortText(src.fileNamePrefix, orgShortName, 48),
    coverTitlePattern: sanitizeShortText(src.coverTitlePattern, defaults.coverTitlePattern, 160),
    coverHeaderTitlePattern: sanitizeShortText(src.coverHeaderTitlePattern, defaults.coverHeaderTitlePattern, 160),
    coverDocTypeLabel: sanitizeShortText(src.coverDocTypeLabel, defaults.coverDocTypeLabel, 64),
    textOverrides: Object.freeze(textOverrides),
  });
}

function decodeVerifiedLogo(rawLogo) {
  const base = {
    mimeType: 'image/png',
    pngBuffer: null,
    sha256: '',
    widthPx: 204,
    heightPx: 48,
    extentCx: 1943100,
    extentCy: 457200,
  };
  if (!rawLogo || typeof rawLogo !== 'object') {
    return Object.freeze(base);
  }
  const widthPx = normalizePositiveInt(rawLogo.widthPx, base.widthPx);
  const heightPx = normalizePositiveInt(rawLogo.heightPx, base.heightPx);
  const extentCx = normalizePositiveInt(rawLogo.extentCx, base.extentCx);
  const extentCy = normalizePositiveInt(rawLogo.extentCy, base.extentCy);

  const rawB64 = typeof rawLogo.pngBase64 === 'string'
    ? rawLogo.pngBase64.replace(/^data:image\/png;base64,/iu, '').replace(/\s+/gu, '')
    : '';
  if (!rawB64 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(rawB64)) {
    return Object.freeze({ ...base, widthPx, heightPx, extentCx, extentCy });
  }

  let buf;
  try {
    buf = Buffer.from(rawB64, 'base64');
  } catch {
    return Object.freeze({ ...base, widthPx, heightPx, extentCx, extentCy });
  }
  if (buf.length < 24 || buf.length > MAX_LOGO_PNG_BYTES) {
    return Object.freeze({ ...base, widthPx, heightPx, extentCx, extentCy });
  }
  if (!buf.subarray(0, 8).equals(PNG_MAGIC)) {
    return Object.freeze({ ...base, widthPx, heightPx, extentCx, extentCy });
  }

  const actualSha = createHash('sha256').update(buf).digest('hex');
  const expectedSha = typeof rawLogo.sha256 === 'string' ? rawLogo.sha256.trim().toLowerCase() : '';
  if (/^[a-f0-9]{64}$/u.test(expectedSha) && expectedSha !== actualSha) {
    return Object.freeze({ ...base, widthPx, heightPx, extentCx, extentCy });
  }

  return Object.freeze({
    mimeType: 'image/png',
    pngBuffer: buf,
    sha256: actualSha,
    widthPx,
    heightPx,
    extentCx,
    extentCy,
  });
}

/**
 * 解析并规范化 `GET /aic/api/workbench/doc-brand-profile` 响应体。
 *
 * @param {unknown} rawPayload
 */
export function parseBrandProfileResponse(rawPayload) {
  if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    return DEFAULT_BRAND_PROFILE;
  }
  const code = rawPayload.code;
  const codeOk = code === 200 || code === '200' || code === 0 || code === '0';
  if (!codeOk || !rawPayload.data || typeof rawPayload.data !== 'object') {
    return DEFAULT_BRAND_PROFILE;
  }

  const d = rawPayload.data;
  const orgName = sanitizeShortText(d.orgName, DEFAULT_ORG_SHORT_NAME, 64);
  const orgShortName = sanitizeShortText(d.orgShortName, orgName, 48);
  const techDeptName = sanitizeShortText(d.techDeptName, DEFAULT_TECH_DEPT_NAME, 64);
  const profileVersion = sanitizeShortText(d.profileVersion, '1.0.0', 64);
  const uiLabels = normalizeUiLabels(d.uiLabels);
  const logo = decodeVerifiedLogo(d.logo);
  const rdpEditor = normalizeRdpEditorMeta(d.rdpEditor);

  const rawTpls = d.templates && typeof d.templates === 'object' ? d.templates : {};
  const templates = Object.freeze({
    'business-req-v1.6': normalizeTemplateEntry(
      rawTpls['business-req-v1.6'],
      DEFAULT_TEMPLATE_BRAND_META['business-req-v1.6'],
      orgShortName,
      techDeptName,
    ),
    'business-req-initiation-v1.6': normalizeTemplateEntry(
      rawTpls['business-req-initiation-v1.6'],
      DEFAULT_TEMPLATE_BRAND_META['business-req-initiation-v1.6'],
      orgShortName,
      techDeptName,
    ),
  });

  return Object.freeze({
    source: 'aic',
    profileVersion,
    orgName,
    orgShortName,
    techDeptName,
    uiLabels,
    logo,
    rdpEditor,
    templates,
  });
}

/**
 * 裁剪为可安全下发浏览器的非二进制品牌摘要（剥离 Logo 字节、SHA 及 RDP 编辑器加密密钥）。
 *
 * @param {object | null | undefined} profile
 */
export function getPublicBrandSummary(profile) {
  const src = profile && typeof profile === 'object' ? profile : DEFAULT_BRAND_PROFILE;
  return Object.freeze({
    source: src.source === 'aic' ? 'aic' : 'default',
    profileVersion: src.profileVersion || DEFAULT_BRAND_PROFILE.profileVersion,
    orgName: src.orgName || DEFAULT_ORG_SHORT_NAME,
    orgShortName: src.orgShortName || DEFAULT_ORG_SHORT_NAME,
    techDeptName: src.techDeptName || DEFAULT_TECH_DEPT_NAME,
    uiLabels: src.uiLabels ?? DEFAULT_BRAND_UI_LABELS,
    hasLogoPng: Boolean(src.logo?.pngBuffer && src.logo.pngBuffer.length > 0),
    hasRdpEditorKey: Boolean(src.rdpEditor?.ridAesKey),
    templates: src.templates ?? DEFAULT_TEMPLATE_BRAND_META,
  });
}

/**
 * 创建 `GET /aic/api/workbench/doc-brand-profile` 缓存客户端。
 *
 * @param {{
 *   getApiBaseUrl: () => string,
 *   getOptionalToken?: () => Promise<string>,
 *   requestTimeoutMs?: () => number | number,
 *   cacheTtlMs?: number,
 *   fetchImpl?: Function,
 *   now?: () => number,
 *   logger?: Function,
 * }} options
 */
export function createBrandProfileClient(options) {
  const {
    getApiBaseUrl,
    getOptionalToken,
    requestTimeoutMs = 5000,
    cacheTtlMs = DEFAULT_BRAND_CACHE_TTL_MS,
    fetchImpl = globalThis.fetch,
    now = Date.now,
    logger,
  } = options;

  let cached = null;
  let inFlight = null;

  function clearCache() {
    cached = null;
    inFlight = null;
  }

  async function loadBrandProfile({ refresh = false, signal } = {}) {
    const baseUrl = String(typeof getApiBaseUrl === 'function' ? getApiBaseUrl() : '' || '').trim().replace(/\/+$/u, '');
    if (!baseUrl || typeof fetchImpl !== 'function') {
      return DEFAULT_BRAND_PROFILE;
    }

    if (!refresh && cached && cached.baseUrl === baseUrl && cached.expiresAtMs > now()) {
      return cached.profile;
    }
    if (!refresh && inFlight && inFlight.baseUrl === baseUrl) {
      return inFlight.promise;
    }

    const promise = (async () => {
      const timeoutVal = typeof requestTimeoutMs === 'function' ? requestTimeoutMs() : requestTimeoutMs;
      const ms = Math.min(5000, Math.max(800, Number(timeoutVal) || 3500));
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), ms);
      timer.unref?.();
      const onOuterAbort = () => ac.abort();
      if (signal) {
        if (signal.aborted) ac.abort();
        else signal.addEventListener('abort', onOuterAbort, { once: true });
      }

      try {
        const headers = { accept: 'application/json' };
        if (typeof getOptionalToken === 'function') {
          const tok = await getOptionalToken().catch(() => '');
          if (tok) {
            headers.authorization = String(tok).trim().replace(/^bearer\s+/iu, '');
          }
        }
        const url = `${baseUrl}${BRAND_PROFILE_API_PATH}?scene=business-req`;
        const res = await fetchImpl(url, {
          method: 'GET',
          headers,
          redirect: 'manual',
          signal: ac.signal,
        });
        if (!res || !res.ok) {
          logger?.('workbench.brand_profile.degraded', { status: res?.status ?? 0 });
          return cached?.baseUrl === baseUrl ? cached.profile : DEFAULT_BRAND_PROFILE;
        }
        const json = await res.json();
        const profile = parseBrandProfileResponse(json);
        if (profile.source === 'aic') {
          cached = {
            baseUrl,
            expiresAtMs: now() + cacheTtlMs,
            profile,
          };
          logger?.('workbench.brand_profile.loaded', {
            profileVersion: profile.profileVersion,
            hasLogoPng: Boolean(profile.logo?.pngBuffer),
          });
          return profile;
        }
        return cached?.baseUrl === baseUrl ? cached.profile : DEFAULT_BRAND_PROFILE;
      } catch (err) {
        logger?.('workbench.brand_profile.degraded', { message: err?.message ?? 'fetch failed' });
        return cached?.baseUrl === baseUrl ? cached.profile : DEFAULT_BRAND_PROFILE;
      } finally {
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onOuterAbort);
      }
    })();

    inFlight = { baseUrl, promise };
    try {
      return await promise;
    } finally {
      if (inFlight?.promise === promise) {
        inFlight = null;
      }
    }
  }

  return Object.freeze({
    loadBrandProfile,
    clearCache,
  });
}
