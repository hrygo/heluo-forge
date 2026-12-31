// 原生 format-1 索引的校验与构造（DESIGN-012 §3–§7，CORP-DSH-DESIGN-044 §6.1）。
// 依据对锁定 DSH 随包 @deepseek-ai/dsh-plugin-market-index 上游源码的只读核对：
// - source.registry 与 homepage 接受 http: 与 https:；
// - icon 接受 data:image/(svg+xml|png|jpeg|webp);base64,...（解码后 <= 32 KiB）、https: 及与索引地址严格同源的 http:；
// - 官方解析器对未定义成员是"丢弃"而不是报错，因此企业严格模式会对未知字段给出 INDEX_UNKNOWN_FIELD 警告。

const LANGUAGE = /^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/u;
const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/u;
const NUMERIC = '(?:0|[1-9]\\d*)';
const PRE = `(?:${NUMERIC}|\\d*[a-zA-Z-][0-9a-zA-Z-]*)`;
const SEMVER = new RegExp(`^${NUMERIC}\\.${NUMERIC}\\.${NUMERIC}(?:-${PRE}(?:\\.${PRE})*)?(?:\\+[0-9a-zA-Z-]+(?:\\.[0-9a-zA-Z-]+)*)?$`, 'u');
const COMMIT = /^[0-9a-f]{40}$/u;
const PATH_SEGMENT = /^[A-Za-z0-9._@+-]+$/u;
const DATA_ICON = /^data:(?:image\/svg\+xml|image\/png|image\/jpeg|image\/webp);base64,([A-Za-z0-9+/]*={0,2})$/u;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u;
const HOSTNAME = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*|\[[0-9a-f:]+\])$/iu;
const MAX_PUBLISH_TIMESTAMP = 1e11;
const MAX_ICON_BYTES = 32 * 1024;

const ROOT_KEYS = new Set(['format', 'title', 'description', 'metadata', 'plugins']);
const INDEX_META_KEYS = new Set(['categories', 'labels', 'sortKeys']);
const META_DECL_KEYS = new Set(['title']);
const SORT_DECL_KEYS = new Set(['title', 'order']);
const PLUGIN_KEYS = new Set(['name', 'title', 'description', 'icon', 'author', 'homepage', 'repository', 'metadata', 'versions']);
const PLUGIN_META_KEYS = new Set(['category', 'keywords', 'labels', 'sortKeys']);
const REPO_KEYS = new Set(['url', 'directory']);
const VERSION_KEYS = new Set(['version', 'publishTimestamp', 'source', 'engines']);
const SOURCE_NPM_KEYS = new Set(['type', 'registry']);
const SOURCE_GIT_KEYS = new Set(['type', 'url', 'commit', 'path']);
const ENGINES_KEYS = new Set(['dsh']);

export class IndexFormatError extends Error {
  constructor(path, reason) {
    super(`${path} ${reason}`);
    this.path = path;
    this.reason = reason;
    this.name = 'IndexFormatError';
  }
}

const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value) => typeof value === 'string' && value.trim() !== '';
const own = (record, key, value) => Object.defineProperty(record, key, { value, enumerable: true, writable: true, configurable: true });

/** Normalize and validate an allowlist registry URL prefix (`http:` / `https:`, no credentials/query/fragment). */
export function normalizeRegistryPrefix(raw) {
  if (!text(raw)) throw new Error(`invalid registry allowlist entry: ${JSON.stringify(raw)}`);
  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error(`invalid registry allowlist URL: ${JSON.stringify(raw)}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`registry allowlist URL must use http: or https:: ${JSON.stringify(raw)}`);
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error(`registry allowlist URL must not carry credentials, query or fragment: ${JSON.stringify(raw)}`);
  }
  const pathname = url.pathname.endsWith('/') ? url.pathname : `${url.pathname}/`;
  return { origin: url.origin, pathname, href: `${url.origin}${pathname}` };
}

/** Normalize and validate a bare lowercase hostname for icon/homepage allowlists. */
export function normalizeHostname(raw) {
  if (!text(raw)) throw new Error(`invalid hostname allowlist entry: ${JSON.stringify(raw)}`);
  const trimmed = raw.trim().toLowerCase();
  if (trimmed.includes('://') || trimmed.includes('/') || trimmed.includes('?') || trimmed.includes('#') || trimmed.includes('@') || trimmed.includes('*')) {
    throw new Error(`hostname allowlist entry must be a bare host name: ${JSON.stringify(raw)}`);
  }
  if (!HOSTNAME.test(trimmed)) {
    throw new Error(`invalid hostname allowlist entry: ${JSON.stringify(raw)}`);
  }
  return trimmed;
}

function matchesRegistryAllowlist(candidateHref, prefixes) {
  if (!prefixes || prefixes.length === 0) return false;
  let url;
  try {
    url = new URL(candidateHref);
  } catch {
    return false;
  }
  const pathname = url.pathname.endsWith('/') ? url.pathname : `${url.pathname}/`;
  return prefixes.some((prefix) => url.origin === prefix.origin && pathname.startsWith(prefix.pathname));
}

function parseSemver(version) {
  const withoutBuild = version.split('+')[0];
  const dash = withoutBuild.indexOf('-');
  if (dash === -1) return { core: withoutBuild.split('.').map(Number), pre: null };
  return { core: withoutBuild.slice(0, dash).split('.').map(Number), pre: withoutBuild.slice(dash + 1).split('.') };
}

export function compareSemver(a, b) {
  const left = parseSemver(a);
  const right = parseSemver(b);
  for (let index = 0; index < 3; index += 1) {
    if (left.core[index] !== right.core[index]) return left.core[index] - right.core[index];
  }
  if (left.pre === null && right.pre === null) return 0;
  if (left.pre === null) return 1;
  if (right.pre === null) return -1;
  for (let index = 0; index < Math.max(left.pre.length, right.pre.length); index += 1) {
    if (left.pre[index] === undefined) return -1;
    if (right.pre[index] === undefined) return 1;
    const leftNumeric = /^\d+$/u.test(left.pre[index]);
    const rightNumeric = /^\d+$/u.test(right.pre[index]);
    if (leftNumeric && rightNumeric && Number(left.pre[index]) !== Number(right.pre[index])) {
      return Number(left.pre[index]) - Number(right.pre[index]);
    }
    if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
    if (left.pre[index] !== right.pre[index]) return left.pre[index] < right.pre[index] ? -1 : 1;
  }
  return 0;
}

function isSemverRange(value) {
  if (value === '*') return true;
  if (value.startsWith('workspace:') || value.includes('||')) return false;
  return value.trim().split(/\s+/).every((token) => /^(?:\^|~|>=|<=|>|<|=)?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(token));
}

function normalizeHostSet(raw) {
  if (raw === undefined) return undefined;
  const list = raw instanceof Set ? [...raw] : Array.isArray(raw) ? raw : [];
  return new Set(list.map((entry) => normalizeHostname(entry)));
}

function normalizeRegistryList(raw) {
  if (raw === undefined) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  return list.map((entry) => (typeof entry === 'string' ? normalizeRegistryPrefix(entry) : entry));
}

function createCollector(options) {
  const strict = options.strictEnterprise === true;
  const allowGit = strict ? false : options.allowGit === true;
  const allowRepository = options.allowRepository === true;
  const allowedRegistries = strict ? normalizeRegistryList(options.allowedRegistries) : [];
  const allowedIconHosts = strict ? normalizeHostSet(options.allowedIconHosts) : undefined;
  const allowedHomepageHosts = strict ? normalizeHostSet(options.allowedHomepageHosts) : undefined;
  const findings = [];

  const emit = (code, severity, path, message) => {
    findings.push({ code, severity, path, message });
  };
  const err = (code, path, message) => emit(code, 'error', path, message);
  const warn = (code, path, message) => emit(code, 'warning', path, message);

  function warnUnknownKeys(object, allowed, path) {
    if (!strict) return;
    for (const key of Object.keys(object)) {
      if (!allowed.has(key)) {
        warn('INDEX_UNKNOWN_FIELD', `${path}.${key}`, 'unknown format-1 field will be dropped by native DSH parser');
      }
    }
  }

  function objectAt(value, path) {
    if (!isRecord(value)) {
      err('INDEX_SCHEMA_INVALID', path, 'must be an object');
      return null;
    }
    return value;
  }

  function stringAt(value, path, code = 'INDEX_SCHEMA_INVALID') {
    if (!text(value)) {
      err(code, path, 'must be a non-empty string');
      return undefined;
    }
    return value;
  }

  function optional(object, key, path, read) {
    return Object.hasOwn(object, key) ? read(object[key], `${path}.${key}`) : undefined;
  }

  function localizedText(value, path, code = 'INDEX_SCHEMA_INVALID') {
    if (typeof value === 'string') return stringAt(value, path, code);
    const object = isRecord(value) ? value : null;
    if (object === null) {
      err(code, path, 'must be a non-empty string or localized object');
      return undefined;
    }
    const result = {};
    let valid = true;
    for (const [language, member] of Object.entries(object)) {
      if (!LANGUAGE.test(language)) {
        err(code, `${path}.${language}`, 'must be keyed by a lowercase language id');
        valid = false;
        continue;
      }
      const parsed = stringAt(member, `${path}.${language}`, code);
      if (parsed === undefined) valid = false;
      else own(result, language, parsed);
    }
    if (!Object.hasOwn(result, 'en')) {
      err(code, path, 'must contain en');
      valid = false;
    }
    return valid ? result : undefined;
  }

  function declarations(value, path, read, allowedKeys) {
    const object = objectAt(value, path);
    if (object === null) return {};
    const result = {};
    for (const [id, member] of Object.entries(object)) {
      if (id === '') {
        err('INDEX_SCHEMA_INVALID', path, 'must not declare an empty id');
        continue;
      }
      const entry = objectAt(member, `${path}.${id}`);
      if (entry === null) continue;
      warnUnknownKeys(entry, allowedKeys, `${path}.${id}`);
      const parsed = read(entry, `${path}.${id}`);
      if (parsed !== undefined) own(result, id, parsed);
    }
    return result;
  }

  function declaredId(value, path, declared) {
    const id = stringAt(value, path);
    if (id === undefined) return undefined;
    if (!Object.hasOwn(declared, id)) {
      err('INDEX_SCHEMA_INVALID', path, `references undeclared id ${JSON.stringify(id)}`);
      return undefined;
    }
    return id;
  }

  function indexMetadata(value, path) {
    if (value === undefined) return { categories: {}, labels: {}, sortKeys: {} };
    const object = objectAt(value, path);
    if (object === null) return { categories: {}, labels: {}, sortKeys: {} };
    warnUnknownKeys(object, INDEX_META_KEYS, path);
    return {
      categories: optional(object, 'categories', path, (member, at) => declarations(member, at, (entry, where) => {
        const title = localizedText(entry.title, `${where}.title`);
        return title === undefined ? undefined : { title };
      }, META_DECL_KEYS)) ?? {},
      labels: optional(object, 'labels', path, (member, at) => declarations(member, at, (entry, where) => {
        const title = localizedText(entry.title, `${where}.title`);
        return title === undefined ? undefined : { title };
      }, META_DECL_KEYS)) ?? {},
      sortKeys: optional(object, 'sortKeys', path, (member, at) => declarations(member, at, (entry, where) => {
        if (entry.order !== 'asc' && entry.order !== 'desc') {
          err('INDEX_SCHEMA_INVALID', `${where}.order`, 'must be asc or desc');
          return undefined;
        }
        const title = localizedText(entry.title, `${where}.title`);
        return title === undefined ? undefined : { title, order: entry.order };
      }, SORT_DECL_KEYS)) ?? {},
    };
  }

  function pluginMetadata(value, path, index) {
    if (value === undefined) return { keywords: [], labels: [], sortKeys: {} };
    const object = objectAt(value, path);
    if (object === null) return { keywords: [], labels: [], sortKeys: {} };
    warnUnknownKeys(object, PLUGIN_META_KEYS, path);
    const category = optional(object, 'category', path, (member, at) => declaredId(member, at, index.categories));
    const keywords = optional(object, 'keywords', path, (member, at) => {
      if (!Array.isArray(member)) {
        err('INDEX_SCHEMA_INVALID', at, 'must be an array');
        return [];
      }
      const out = [];
      member.forEach((keyword, position) => {
        if (typeof keyword !== 'string') err('INDEX_SCHEMA_INVALID', `${at}[${position}]`, 'must be a string');
        else out.push(keyword);
      });
      return out;
    }) ?? [];
    const labels = optional(object, 'labels', path, (member, at) => {
      if (!Array.isArray(member)) {
        err('INDEX_SCHEMA_INVALID', at, 'must be an array');
        return [];
      }
      const ids = [];
      member.forEach((label, position) => {
        const id = declaredId(label, `${at}[${position}]`, index.labels);
        if (id !== undefined) ids.push(id);
      });
      if (new Set(ids).size !== ids.length) err('INDEX_SCHEMA_INVALID', at, 'must not repeat a label');
      return ids;
    }) ?? [];
    const sortKeys = optional(object, 'sortKeys', path, (member, at) => {
      const values = {};
      const map = objectAt(member, at);
      if (map === null) return values;
      for (const [id, raw] of Object.entries(map)) {
        if (declaredId(id, `${at}.${id}`, index.sortKeys) === undefined) continue;
        if (typeof raw !== 'string' || raw.trim() === '') err('INDEX_SCHEMA_INVALID', `${at}.${id}`, 'must be a non-empty string');
        else own(values, id, raw);
      }
      return values;
    }) ?? {};
    return {
      ...(category === undefined ? {} : { category }),
      keywords,
      labels,
      sortKeys,
    };
  }

  function httpsUrl(value, path, code = 'INDEX_SCHEMA_INVALID') {
    if (!text(value)) {
      err(code, path, 'must be a non-empty string');
      return undefined;
    }
    let url;
    try {
      url = new URL(value);
    } catch {
      err(code, path, 'must be an absolute URL');
      return undefined;
    }
    if (url.protocol !== 'https:') {
      err(code, path, 'must use https:');
      return undefined;
    }
    return url.href;
  }

  function httpOrHttpsUrl(value, path, code = 'INDEX_SCHEMA_INVALID', { allowHosts, noCredentials = true } = {}) {
    if (!text(value)) {
      err(code, path, 'must be a non-empty string');
      return undefined;
    }
    let url;
    try {
      url = new URL(value);
    } catch {
      err(code, path, 'must be an absolute URL');
      return undefined;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      err(code, path, 'must use http: or https:');
      return undefined;
    }
    if (noCredentials && (url.username || url.password)) {
      err(code, path, 'must not carry credentials');
      return undefined;
    }
    if (allowHosts !== undefined && !allowHosts.has(url.hostname.toLowerCase())) {
      err(code, path, `host ${JSON.stringify(url.hostname.toLowerCase())} is not in allowed host list`);
      return undefined;
    }
    return url.href;
  }

  function registryUrl(value, path) {
    if (!text(value)) {
      err(strict ? 'INDEX_REGISTRY_NOT_ALLOWED' : 'INDEX_SCHEMA_INVALID', path, 'must be a non-empty string');
      return undefined;
    }
    let url;
    try {
      url = new URL(value);
    } catch {
      err(strict ? 'INDEX_REGISTRY_NOT_ALLOWED' : 'INDEX_SCHEMA_INVALID', path, 'must be an absolute URL');
      return undefined;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      err(strict ? 'INDEX_REGISTRY_NOT_ALLOWED' : 'INDEX_SCHEMA_INVALID', path, 'must use http: or https:');
      return undefined;
    }
    if (url.username || url.password || url.search || url.hash) {
      err(strict ? 'INDEX_REGISTRY_NOT_ALLOWED' : 'INDEX_SCHEMA_INVALID', path, 'must not carry credentials, query or fragment');
      return undefined;
    }
    if (strict && !matchesRegistryAllowlist(url.href, allowedRegistries)) {
      err('INDEX_REGISTRY_NOT_ALLOWED', path, `registry ${JSON.stringify(url.href)} is not in allowed registry prefixes`);
      return undefined;
    }
    return url.href;
  }

  function packagePath(value, path) {
    const textValue = stringAt(value, path);
    if (textValue === undefined) return undefined;
    if (textValue.split('/').some((segment) => segment === '.' || segment === '..' || !PATH_SEGMENT.test(segment))) {
      err('INDEX_SCHEMA_INVALID', path, 'must be a relative directory without . or ..');
      return undefined;
    }
    return textValue;
  }

  function repository(value, path) {
    if (strict && options.allowRepository !== true) {
      err('INDEX_REPOSITORY_FORBIDDEN', path, 'repository field is forbidden in strict enterprise mode (prevents unreachable Git detail requests)');
      return undefined;
    }
    const object = objectAt(value, path);
    if (object === null) return undefined;
    warnUnknownKeys(object, REPO_KEYS, path);
    const url = strict
      ? httpOrHttpsUrl(object.url, `${path}.url`, 'INDEX_SCHEMA_INVALID')
      : httpsUrl(object.url, `${path}.url`);
    const directory = optional(object, 'directory', path, packagePath);
    if (url === undefined) return undefined;
    return { url, ...(directory === undefined ? {} : { directory }) };
  }

  function source(value, path) {
    const object = objectAt(value, path);
    if (object === null) return undefined;
    if (object.type === 'npm') {
      warnUnknownKeys(object, SOURCE_NPM_KEYS, path);
      if (strict && !Object.hasOwn(object, 'registry')) {
        err('INDEX_REGISTRY_MISSING', `${path}.registry`, 'source.registry is required in strict enterprise mode');
        return { type: 'npm' };
      }
      const registry = optional(object, 'registry', path, (member, at) => registryUrl(member, at));
      return { type: 'npm', ...(registry === undefined ? {} : { registry }) };
    }
    if (object.type === 'git' && allowGit) {
      warnUnknownKeys(object, SOURCE_GIT_KEYS, path);
      const commit = stringAt(object.commit, `${path}.commit`);
      if (commit !== undefined && !COMMIT.test(commit)) err('INDEX_SCHEMA_INVALID', `${path}.commit`, 'must be a lowercase 40-hex commit');
      const url = httpsUrl(object.url, `${path}.url`);
      if (url !== undefined && !/^(?:\/[^/]+){2,}$/u.test(new URL(url).pathname)) err('INDEX_SCHEMA_INVALID', `${path}.url`, 'must name a repository');
      const packageDir = optional(object, 'path', path, packagePath);
      return commit && url ? { type: 'git', url, commit, ...(packageDir === undefined ? {} : { path: packageDir }) } : undefined;
    }
    err(strict ? 'INDEX_SOURCE_NOT_NPM' : 'INDEX_SCHEMA_INVALID', `${path}.type`, allowGit ? 'must be npm or git' : 'must be npm');
    return undefined;
  }

  function engines(value, path) {
    const object = objectAt(value, path);
    if (object === null) return {};
    warnUnknownKeys(object, ENGINES_KEYS, path);
    const dsh = optional(object, 'dsh', path, (member, at) => {
      const range = stringAt(member, at, strict ? 'INDEX_INVALID_SEMVER' : 'INDEX_SCHEMA_INVALID');
      if (range === undefined) return undefined;
      if (!isSemverRange(range)) {
        err(strict ? 'INDEX_INVALID_SEMVER' : 'INDEX_SCHEMA_INVALID', at, 'must be a SemVer range');
        return undefined;
      }
      return range;
    });
    return dsh === undefined ? {} : { dsh };
  }

  function icon(value, path, base) {
    const raw = stringAt(value, path, strict ? 'INDEX_ICON_INVALID' : 'INDEX_SCHEMA_INVALID');
    if (raw === undefined) return undefined;
    if (raw.startsWith('data:')) {
      const payload = DATA_ICON.exec(raw)?.[1];
      if (payload === undefined || payload === '' || !BASE64.test(payload)) {
        err(strict ? 'INDEX_ICON_INVALID' : 'INDEX_SCHEMA_INVALID', path, 'must be a base64 SVG/PNG/JPEG/WebP data URL');
        return undefined;
      }
      const padding = payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0;
      if ((payload.length / 4) * 3 - padding > MAX_ICON_BYTES) {
        err(strict ? 'INDEX_ICON_INVALID' : 'INDEX_SCHEMA_INVALID', path, 'must not exceed 32 KiB decoded');
        return undefined;
      }
      return raw;
    }
    let resolved;
    try {
      resolved = base === undefined ? new URL(raw) : new URL(raw, base);
    } catch {
      err(
        strict ? 'INDEX_ICON_INVALID' : 'INDEX_SCHEMA_INVALID',
        path,
        base === undefined ? 'relative icon URL requires --base' : 'must be a URL reference',
      );
      return undefined;
    }
    if (resolved.username || resolved.password) {
      err(strict ? 'INDEX_ICON_INVALID' : 'INDEX_SCHEMA_INVALID', path, 'must not carry credentials');
      return undefined;
    }
    if (!strict) {
      if (resolved.protocol !== 'https:') {
        err('INDEX_SCHEMA_INVALID', path, 'must use https:');
        return undefined;
      }
      return resolved.href;
    }
    if (resolved.protocol === 'http:') {
      if (base === undefined) {
        err('INDEX_ICON_INVALID', path, 'http: icon requires --base with matching origin');
        return undefined;
      }
      if ((base.protocol !== 'http:' && base.protocol !== 'https:') || resolved.origin !== base.origin) {
        err('INDEX_ICON_INVALID', path, 'must resolve to https or the index origin');
        return undefined;
      }
    } else if (resolved.protocol !== 'https:') {
      err('INDEX_ICON_INVALID', path, 'must use https:, same-origin http:, or data:');
      return undefined;
    }
    const host = resolved.hostname.toLowerCase();
    if (!allowedIconHosts || !allowedIconHosts.has(host)) {
      err('INDEX_ICON_HOST_NOT_ALLOWED', path, `icon host ${JSON.stringify(host)} is not in allowed icon host list`);
      return undefined;
    }
    return resolved.href;
  }

  function marketVersion(value, path) {
    const object = objectAt(value, path);
    if (object === null) return null;
    warnUnknownKeys(object, VERSION_KEYS, path);
    const version = stringAt(object.version, `${path}.version`, strict ? 'INDEX_INVALID_SEMVER' : 'INDEX_SCHEMA_INVALID');
    let semverValid = false;
    if (version !== undefined) {
      if (!SEMVER.test(version)) {
        err(strict ? 'INDEX_INVALID_SEMVER' : 'INDEX_SCHEMA_INVALID', `${path}.version`, 'must be an exact SemVer version');
      } else {
        semverValid = true;
        if (strict && parseSemver(version).pre !== null) {
          err('INDEX_PRERELEASE_FORBIDDEN', `${path}.version`, `prerelease version ${JSON.stringify(version)} is forbidden in strict enterprise mode`);
        }
      }
    }
    const publishTimestamp = object.publishTimestamp;
    if (!Number.isInteger(publishTimestamp) || publishTimestamp < 0 || publishTimestamp >= MAX_PUBLISH_TIMESTAMP) {
      err('INDEX_SCHEMA_INVALID', `${path}.publishTimestamp`, 'must be integer Unix seconds in [0, 10^11)');
    }
    const parsedSource = source(object.source, `${path}.source`);
    const parsedEngines = optional(object, 'engines', path, engines) ?? {};
    return {
      semverValid,
      entry: {
        version,
        publishTimestamp,
        source: parsedSource,
        engines: parsedEngines,
      },
    };
  }

  function versions(value, path) {
    if (!Array.isArray(value) || value.length === 0) {
      err('INDEX_SCHEMA_INVALID', path, 'must be a non-empty array');
      return [];
    }
    const seen = new Set();
    const entries = [];
    let previousValidVersion;
    for (let position = 0; position < value.length; position += 1) {
      const at = `${path}[${position}]`;
      const result = marketVersion(value[position], at);
      if (result === null) continue;
      const { semverValid, entry } = result;
      if (entry.version !== undefined) {
        if (seen.has(entry.version)) {
          err(strict ? 'INDEX_DUPLICATE_VERSION' : 'INDEX_SCHEMA_INVALID', `${at}.version`, `duplicates ${entry.version}`);
        } else {
          seen.add(entry.version);
          if (strict && semverValid) {
            if (previousValidVersion !== undefined && compareSemver(previousValidVersion, entry.version) < 0) {
              err('INDEX_VERSIONS_NOT_DESCENDING', `${at}.version`, `versions must be in descending SemVer order (${previousValidVersion} before ${entry.version})`);
            }
            previousValidVersion = entry.version;
          }
        }
      }
      entries.push(entry);
    }
    return strict ? entries : entries.sort((left, right) => {
      if (!left.version || !SEMVER.test(left.version) || !right.version || !SEMVER.test(right.version)) return 0;
      return compareSemver(right.version, left.version);
    });
  }

  function plugin(value, path, index, base) {
    const object = objectAt(value, path);
    if (object === null) return null;
    warnUnknownKeys(object, PLUGIN_KEYS, path);
    const name = stringAt(object.name, `${path}.name`);
    if (name !== undefined && (name.length > 214 || !PACKAGE_NAME.test(name))) {
      err('INDEX_SCHEMA_INVALID', `${path}.name`, 'must be a valid npm package name');
    }
    const title = optional(object, 'title', path, localizedText);
    let description;
    if (Object.hasOwn(object, 'description')) {
      description = localizedText(
        object.description,
        `${path}.description`,
        strict ? 'INDEX_MISSING_PLUGIN_DESCRIPTION' : 'INDEX_SCHEMA_INVALID',
      );
    } else if (strict) {
      err('INDEX_MISSING_PLUGIN_DESCRIPTION', `${path}.description`, 'plugin description is required in strict enterprise mode');
    }
    let iconUrl;
    if (Object.hasOwn(object, 'icon')) {
      iconUrl = icon(object.icon, `${path}.icon`, base);
    } else if (strict) {
      warn('INDEX_MISSING_ICON', `${path}.icon`, 'plugin entry does not declare an icon');
    }
    const author = optional(object, 'author', path, (member, at) => stringAt(member, at));
    let homepage;
    if (Object.hasOwn(object, 'homepage')) {
      homepage = strict
        ? httpOrHttpsUrl(object.homepage, `${path}.homepage`, 'INDEX_HOMEPAGE_HOST_NOT_ALLOWED', { allowHosts: allowedHomepageHosts })
        : httpsUrl(object.homepage, `${path}.homepage`);
    } else if (strict) {
      warn('INDEX_MISSING_HOMEPAGE', `${path}.homepage`, 'plugin entry does not declare a homepage URL');
    }
    const repo = optional(object, 'repository', path, repository);
    const metadata = pluginMetadata(object.metadata, `${path}.metadata`, index);
    const parsedVersions = versions(object.versions, `${path}.versions`);
    return {
      name,
      ...(title === undefined ? {} : { title }),
      ...(description === undefined ? {} : { description }),
      ...(iconUrl === undefined ? {} : { icon: iconUrl }),
      ...(author === undefined ? {} : { author }),
      ...(homepage === undefined ? {} : { homepage }),
      ...(repo === undefined ? {} : { repository: repo }),
      metadata,
      versions: parsedVersions,
    };
  }

  return {
    findings,
    strict,
    err,
    warn,
    warnUnknownKeys,
    objectAt,
    localizedText,
    optional,
    indexMetadata,
    plugin,
  };
}

/**
 * 全量诊断校验 format-1 文档；返回规范化索引（存在错误时可能为部分结果）与全部 findings。
 * `indexUrl` 在 `strictEnterprise: true` 下可省略（绝不回退宿主机 `file://`）；省略时相对或 `http:` 图标会被阻断。
 */
export function inspectMarketIndex(value, indexUrl, options = {}) {
  const c = createCollector(options);
  let base;
  if (indexUrl !== undefined) {
    if (!text(indexUrl)) {
      c.err('INDEX_SCHEMA_INVALID', '$', 'index URL must be an absolute URL');
    } else {
      try {
        base = new URL(indexUrl);
      } catch {
        c.err('INDEX_SCHEMA_INVALID', '$', 'index URL must be an absolute URL');
      }
    }
  } else if (!c.strict) {
    c.err('INDEX_SCHEMA_INVALID', '$', 'index URL must be an absolute URL');
  }

  const object = c.objectAt(value, '$');
  if (object === null) return { index: null, findings: c.findings };
  c.warnUnknownKeys(object, ROOT_KEYS, '$');
  if (object.format !== 1) c.err('INDEX_SCHEMA_INVALID', '$.format', 'must be 1');
  const metadata = c.indexMetadata(object.metadata, '$.metadata');
  const plugins = [];
  if (!Array.isArray(object.plugins)) {
    c.err('INDEX_SCHEMA_INVALID', '$.plugins', 'must be an array');
  } else {
    const names = new Set();
    object.plugins.forEach((entry, position) => {
      const parsed = c.plugin(entry, `$.plugins[${position}]`, metadata, base);
      if (parsed === null) return;
      if (parsed.name !== undefined) {
        if (names.has(parsed.name)) {
          c.err(c.strict ? 'INDEX_DUPLICATE_PLUGIN' : 'INDEX_SCHEMA_INVALID', `$.plugins[${position}].name`, `duplicates ${parsed.name}`);
        } else {
          names.add(parsed.name);
        }
      }
      plugins.push(parsed);
    });
  }
  const title = c.localizedText(object.title, '$.title');
  let description;
  if (Object.hasOwn(object, 'description')) {
    description = c.localizedText(object.description, '$.description');
  } else if (c.strict) {
    c.warn('INDEX_MISSING_DESCRIPTION', '$.description', 'index does not declare a top-level description');
  }
  const hasErrors = c.findings.some((finding) => finding.severity === 'error');
  return {
    index: hasErrors ? null : {
      format: 1,
      title,
      ...(description === undefined ? {} : { description }),
      metadata,
      plugins,
    },
    findings: c.findings,
  };
}

/**
 * 校验 format-1 文档。未定义成员按官方行为丢弃；宽松模式输出按 SemVer 降序。
 * 传 `strictEnterprise: true` 时遇首条 error 抛 IndexFormatError（需全量诊断请用 inspectMarketIndex）。
 */
export function parseMarketIndex(value, indexUrl, options = {}) {
  const { index, findings } = inspectMarketIndex(value, indexUrl, options);
  const firstError = findings.find((finding) => finding.severity === 'error');
  if (firstError !== undefined) throw new IndexFormatError(firstError.path, firstError.message);
  return index;
}

/**
 * 生成并自校验一份企业索引。只输出 npm source；相对 icon 基于 indexUrl 解析。
 */
export function buildMarketIndex({ title, description, metadata = {}, plugins, indexUrl }) {
  const index = {
    format: 1,
    title,
    ...(description === undefined ? {} : { description }),
    metadata,
    plugins,
  };
  return parseMarketIndex(index, indexUrl);
}

/** 精确版本的安装目标；企业索引只接受 npm source。 */
export function installTarget(plugin, version) {
  if (version.source?.type !== 'npm') throw new IndexFormatError('$.source.type', 'must be npm');
  return {
    spec: `${plugin.name}@${version.version}`,
    ...(version.source.registry === undefined ? {} : { registry: version.source.registry }),
  };
}
