import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The packaged enterprise configuration file (CORP-DSH-ARCH-009 §7.1).
 *
 * One file in the employee package carries every non-secret value the build
 * received. The shell reads `config.desktop` from it: the update feed, the name of
 * the identity platform on the sign-in toolbar, and the one HTTP origin IAM may be
 * reached over. The unified build (`scripts/lib/enterprise-config-file.mjs`) and
 * the installer declare the same file name and shape; the contract test in the
 * repository tests keeps them in step.
 *
 * A package of a version without the file, or a file that is not well-formed,
 * leaves the shell unconfigured: update disabled, the built-in name, HTTPS only.
 * It never falls back to an older file and never repairs a broken one.
 */
export const ENTERPRISE_CONFIG_FILE = 'enterprise-config.json';
export const ENTERPRISE_CONFIG_SCHEMA = 'heluo-enterprise-config/1';
export const ENTERPRISE_CONFIG_MAX_BYTES = 256 * 1024;

const NAMESPACE_NAME = /^[a-z][A-Za-z0-9]*$/u;
/** The enterprise base object's own fields: no namespace may take one of these names. */
const RESERVED_NAMESPACES = ['contractVersion', 'packageName', 'version', 'profile', 'network', 'deps'];
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * Parse the file and check its structure. Each reader checks the fields of its own
 * section. Anything that is not a well-formed file is `{ ok: false, reason }`.
 */
export function parseEnterpriseConfig(text) {
  if (typeof text !== 'string' || text.length === 0) return { ok: false, reason: 'empty' };
  if (Buffer.byteLength(text, 'utf8') > ENTERPRISE_CONFIG_MAX_BYTES) return { ok: false, reason: 'too-large' };
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'invalid' };
  }
  if (!isObject(raw)) return { ok: false, reason: 'invalid' };
  if (raw.schema !== ENTERPRISE_CONFIG_SCHEMA) return { ok: false, reason: 'schema' };
  for (const section of [raw.config, raw.install]) {
    if (section !== undefined && !isObject(section)) return { ok: false, reason: 'invalid' };
  }
  const namespaces = {};
  for (const [name, value] of Object.entries(raw.config ?? {})) {
    if (!NAMESPACE_NAME.test(name) || RESERVED_NAMESPACES.includes(name) || !isObject(value)) return { ok: false, reason: 'invalid' };
    namespaces[name] = value;
  }
  return { ok: true, value: { config: namespaces, install: { ...(raw.install ?? {}) } } };
}

/**
 * The packaged file under `directory`. `absent` when no file is there, `invalid`
 * when the one there cannot be trusted as a whole.
 */
export function readEnterpriseConfig(directory) {
  if (typeof directory !== 'string' || directory === '') return { status: 'absent' };
  let stat;
  try {
    stat = statSync(join(directory, ENTERPRISE_CONFIG_FILE));
  } catch {
    return { status: 'absent' };
  }
  if (!stat.isFile()) return { status: 'invalid', reason: 'not-regular-file' };
  let text;
  try {
    text = readFileSync(join(directory, ENTERPRISE_CONFIG_FILE), 'utf8');
  } catch {
    return { status: 'invalid', reason: 'unreadable' };
  }
  const parsed = parseEnterpriseConfig(text);
  return parsed.ok ? { status: 'ok', value: parsed.value } : { status: 'invalid', reason: parsed.reason };
}

/** The object at `config.desktop.<name>` of a read file, or undefined when there is none. */
export function desktopSection(read, name) {
  if (read.status !== 'ok') return undefined;
  const section = read.value.config.desktop?.[name];
  return isObject(section) ? section : undefined;
}

export function hasZonedUpdateFeeds(raw) {
  return isObject(raw) && (Object.hasOwn(raw, 'dev') || Object.hasOwn(raw, 'office'));
}

/** Build and shell validate both feeds, even the one not used on this machine. */
export function parseUpdateFeeds(raw, allowInsecureHttp = false) {
  const zoned = hasZonedUpdateFeeds(raw);
  if (zoned && Object.hasOwn(raw, 'feedUrl')) {
    return { field: 'feedUrl', reason: 'cannot be combined with per-network update feeds' };
  }
  const value = {};
  for (const zone of zoned ? ['dev', 'office'] : [null]) {
    const group = zone === null ? raw : raw[zone];
    const field = zone === null ? 'feedUrl' : `${zone}.feedUrl`;
    if (!isObject(group) || typeof group.feedUrl !== 'string' || !group.feedUrl.trim()) {
      return { field, reason: 'is required' };
    }
    if (zone !== null && Object.keys(group).length !== 1) return { field, reason: 'must be the only network setting' };
    let parsed;
    try {
      parsed = new URL(group.feedUrl.trim());
    } catch {
      return { field, reason: 'must be a valid absolute URL' };
    }
    if (parsed.protocol !== 'https:' && !(allowInsecureHttp === true && parsed.protocol === 'http:')) {
      return {
        field, reason: allowInsecureHttp === true ? 'must use https:// or http://' : 'must use https://',
        httpDenied: parsed.protocol === 'http:',
      };
    }
    if (parsed.username || parsed.password) return { field, reason: 'must not contain embedded credentials' };
    if (parsed.href.includes('?') || parsed.href.includes('#')) return { field, reason: 'must not contain query or hash' };
    const feedUrl = parsed.href.replace(/\/+$/u, '');
    if (zone === null) value.feedUrl = feedUrl;
    else value[zone] = { feedUrl };
    if (parsed.protocol === 'http:') value.allowInsecureHttp = true;
  }
  return { value };
}
