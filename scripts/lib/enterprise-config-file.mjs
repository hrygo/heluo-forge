/**
 * The unified enterprise configuration file (CORP-DSH-ARCH-009 §7.1).
 *
 * One file in the root of the employee package carries every non-secret value the
 * build received. The desktop shell and the site package build read the packaged
 * copy; the installer copies it to the profile root for the run time. A secret
 * never enters it: secrets travel in their own delivery and end in the credential
 * store.
 *
 * The file name and the shape are declared once more where this module cannot be
 * imported: the installer ships as a single file, and the desktop shell has no
 * dependency. The contract tests keep those declarations in step with this one.
 */
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { stableJson } from './release-support.mjs';

export const ENTERPRISE_CONFIG_FILE = 'enterprise-config.json';
/** The copy the installer puts in the profile root. */
export const PROFILE_ENTERPRISE_CONFIG_FILE = '.heluo-enterprise-config.json';
export const ENTERPRISE_CONFIG_SCHEMA = 'heluo-enterprise-config/1';
export const ENTERPRISE_CONFIG_MAX_BYTES = 256 * 1024;
/** The enterprise base object's own fields: no namespace may take one of these names. */
export const RESERVED_NAMESPACES = Object.freeze(['contractVersion', 'packageName', 'version', 'profile', 'network', 'deps']);

const NAMESPACE_NAME = /^[a-z][A-Za-z0-9]*$/u;
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Drop what carries no value: an empty object or array is not written. */
function compact(value) {
  if (Array.isArray(value)) {
    const items = value.map(compact).filter((item) => item !== undefined);
    return items.length === 0 ? undefined : items;
  }
  if (!isObject(value)) return value === undefined || value === null ? undefined : value;
  const entries = Object.entries(value).map(([key, item]) => [key, compact(item)]).filter(([, item]) => item !== undefined);
  return entries.length === 0 ? undefined : Object.fromEntries(entries);
}

/**
 * Compose the file. `config` holds each namespace's configuration object, `install`
 * what only the installer reads. A namespace, a sub-object or an array without a
 * value is left out, so a reader never sees an empty section.
 */
export function composeEnterpriseConfig({ config = {}, install = {} } = {}) {
  const namespaces = compact(config);
  const installed = compact(install);
  const file = {
    schema: ENTERPRISE_CONFIG_SCHEMA,
    ...(namespaces === undefined ? {} : { config: namespaces }),
    ...(installed === undefined ? {} : { install: installed }),
  };
  return stableJson(file);
}

/**
 * Parse the file and check its structure. The values are checked by whoever reads a
 * section: each one owns its own fields. Anything that is not a well-formed file is
 * `{ ok: false, reason }`; a well-formed one is `{ ok: true, value }`.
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
    if (!NAMESPACE_NAME.test(name) || RESERVED_NAMESPACES.includes(name)) return { ok: false, reason: 'namespace' };
    if (!isObject(value)) return { ok: false, reason: 'invalid' };
    namespaces[name] = value;
  }
  return {
    ok: true,
    value: Object.freeze({ config: Object.freeze(namespaces), install: Object.freeze({ ...(raw.install ?? {}) }) }),
  };
}

/**
 * Read the file under `directory`. `absent` is the package or profile of a version
 * that does not carry one: readers run as unconfigured, never on a guess.
 */
export function readEnterpriseConfig(directory) {
  if (typeof directory !== 'string' || directory === '') return { status: 'absent' };
  const path = join(directory, ENTERPRISE_CONFIG_FILE);
  let stat;
  try {
    stat = statSync(path);
  } catch (error) {
    if (error?.code === 'ENOENT') return { status: 'absent' };
    return { status: 'invalid', reason: 'unreadable' };
  }
  if (!stat.isFile()) return { status: 'invalid', reason: 'not-regular-file' };
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return { status: 'invalid', reason: 'unreadable' };
  }
  const parsed = parseEnterpriseConfig(text);
  return parsed.ok ? { status: 'ok', text, value: parsed.value } : { status: 'invalid', reason: parsed.reason };
}
