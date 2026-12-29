import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { hasGatewayZones, NETWORK_ZONE_IDS, validateGatewayZones } from './config.mjs';
import { readNetworkZone } from './network-zone.mjs';

export { NETWORK_ZONE_IDS };
export { NETWORK_ZONE_RECORD_FILE, parseNetworkZoneRecord, readNetworkZone } from './network-zone.mjs';

/**
 * The unified enterprise configuration file as the run time reads it
 * (CORP-DSH-ARCH-009 §7).
 *
 * The employee package carries the file in its root, with every non-secret value the
 * build received; the installer copies it, byte for byte, into the root of the profile.
 * IAM is the first plugin to read it — the enterprise base waits for IAM before it
 * publishes anything — so the reader lives in this package and the base imports it
 * from here instead of declaring the file a second time. The build scripts, the desktop
 * shell and the installer cannot import it and declare the structure once more each; a
 * contract test in the repository tests keeps every declaration in step.
 *
 * The reader checks the structure of the file alone. Each reader owns the values of its
 * own section: IAM validates `config.iam` with its configuration validator, the base
 * publishes the namespaces as they are.
 *
 * Nothing here is a secret. A secret never enters the file: secrets travel in their own
 * delivery and end in the credential store.
 */
export const PROFILE_ENTERPRISE_CONFIG_FILE = '.heluo-enterprise-config.json';
export const ENTERPRISE_CONFIG_SCHEMA = 'heluo-enterprise-config/1';
export const ENTERPRISE_CONFIG_MAX_BYTES = 256 * 1024;
/** A namespace starts with a lower-case letter and continues with letters and digits. */
export const NAMESPACE_NAME = /^[a-z][A-Za-z0-9]*$/u;
/** The enterprise base object's own fields: no namespace may take one of these names. */
export const RESERVED_NAMESPACES = Object.freeze(['contractVersion', 'packageName', 'version', 'profile', 'network', 'deps']);

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * Parse the file and check its structure. Anything that is not a well-formed file is
 * `{ ok: false, reason }` and hands out nothing; a well-formed one is `{ ok: true, value }`
 * with the namespaces under `config` and the installer's section under `install`, both
 * empty when the file carries neither.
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
    Object.defineProperty(namespaces, name, { value, enumerable: true, writable: true, configurable: true });
  }
  return {
    ok: true,
    value: Object.freeze({ config: Object.freeze(namespaces), install: Object.freeze({ ...(raw.install ?? {}) }) }),
  };
}

/**
 * Read the profile's copy. `absent` when the profile carries no file — the public
 * edition, or a profile the installer has not equipped; `invalid` when the one there
 * cannot be trusted as a whole. A reader never repairs a broken file.
 */
export function readEnterpriseConfig(directory) {
  if (typeof directory !== 'string' || directory === '') return { status: 'absent' };
  const path = join(directory, PROFILE_ENTERPRISE_CONFIG_FILE);
  let stat;
  try {
    stat = statSync(path);
  } catch (error) {
    return error?.code === 'ENOENT' ? { status: 'absent' } : { status: 'invalid', reason: 'unreadable' };
  }
  if (!stat.isFile()) return { status: 'invalid', reason: 'not-regular-file' };
  if (stat.size > ENTERPRISE_CONFIG_MAX_BYTES) return { status: 'invalid', reason: 'too-large' };
  let bytes;
  try {
    bytes = readFileSync(path);
  } catch {
    return { status: 'invalid', reason: 'unreadable' };
  }
  if (bytes.length > ENTERPRISE_CONFIG_MAX_BYTES) return { status: 'invalid', reason: 'too-large' };
  // Only an explicit byte-order mark selects UTF-16. TextDecoder consumes
  // one leading BOM and never substitutes characters in damaged IAM values.
  const mark = bytes.length >= 2 ? bytes.readUInt16BE(0) : 0;
  const encoding = mark === 0xfffe ? 'utf-16le' : mark === 0xfeff ? 'utf-16be' : 'utf-8';
  let text;
  try {
    text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch (error) {
    if (error?.code !== 'ERR_ENCODING_INVALID_ENCODED_DATA') throw error;
    return { status: 'invalid', reason: 'encoding' };
  }
  const parsed = parseEnterpriseConfig(text);
  return parsed.ok ? { status: 'ok', value: parsed.value } : { status: 'invalid', reason: parsed.reason };
}

/**
 * Merge two configuration objects: objects merge key by key, an array or a scalar
 * replaces what is there as a whole, and `override` wins. Neither input is changed.
 */
export function mergeConfig(base, override) {
  const merged = Object.entries(base ?? {})
    .filter(([key]) => !Object.hasOwn(override ?? {}, key))
    .map(([key, value]) => [key, value]);
  for (const [key, value] of Object.entries(override ?? {})) {
    const current = Object.hasOwn(base ?? {}, key) ? base[key] : undefined;
    merged.push([key, isObject(current) && isObject(value) ? mergeConfig(current, value) : value]);
  }
  return Object.fromEntries(merged);
}

/**
 * The configuration IAM validates when its row names the file as the carrier of its
 * enterprise configuration (`configFrom: 'unified-file'`): the file's `iam` section
 * under the raw row configuration, so a field the patch layers spell out wins. It must
 * be the row as written, not the value the Host hands to `apply`: that one carries the
 * schema's defaults, which would otherwise override the file field by field.
 *
 * The row's marker makes the file required. A profile without a readable file, or with
 * one that carries no `iam` section, is refused: the validator would otherwise fall back
 * to its public defaults, and an employee terminal must never run as public because a
 * file went missing.
 *
 * @returns {{ config: Record<string, unknown> } | { issues: Array<{ message: string, path: string[] }> }}
 */
export function unifiedIamConfig(read, rowConfig, directory) {
  if (read.status === 'absent') {
    return { issues: [{ path: [], message: `this profile carries no ${PROFILE_ENTERPRISE_CONFIG_FILE}; rerun the employee installer` }] };
  }
  if (read.status !== 'ok') {
    return { issues: [{ path: [], message: `this profile's ${PROFILE_ENTERPRISE_CONFIG_FILE} cannot be trusted (${read.reason}); rerun the employee installer` }] };
  }
  const section = read.value.config.iam;
  if (section === undefined) {
    return { issues: [{ path: [], message: `${PROFILE_ENTERPRISE_CONFIG_FILE} carries no iam section; rerun the employee installer` }] };
  }
  if (!hasGatewayZones(section)) return { config: mergeConfig(section, rowConfig) };

  // The package supplies a pair for each network. Resolve that layer first: an
  // explicit profile row (including a local mock) still overrides the effective fields.
  const groups = validateGatewayZones(section);
  if (groups.issues) return groups;
  const { zone, entries } = readNetworkZone(directory);
  const rules = read.value.install?.networkZones;
  if (!zone || NETWORK_ZONE_IDS.some(id => entries[id] !== rules?.[id])) {
    return { issues: [{ path: ['networkZones'], message: 'missing or outdated network zone record, rerun the employee installer' }] };
  }
  const { dev, office, ...shared } = section;
  return { config: mergeConfig({ ...shared, ...groups.value[zone] }, rowConfig) };
}

export function readProfileIamConfig(directory, rowConfig = {}) {
  return unifiedIamConfig(readEnterpriseConfig(directory), rowConfig, directory);
}
