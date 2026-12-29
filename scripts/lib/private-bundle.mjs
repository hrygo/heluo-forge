/**
 * Private-release maker (issue #222 work items ④ and ⑦).
 *
 * The maker is the step the unified employee build runs after the public
 * artifact: it works from the tarball that build just verified, never from
 * this source checkout directly. Its only jobs are:
 *
 *   1. prove the public input is the one the caller expects (the expected
 *      digest the caller supplies);
 *   2. take the configuration the employee build judged already, as a snapshot;
 *   3. change the documented locations inside the package (the plugin config of
 *      whichever patch layer declares each row, and `package.json` version) plus
 *      add a redacted `heluo-private-release.json`;
 *   4. rebuild the archive from the original bytes and recompute the manifest.
 *
 * Confidential IAM settings in the plugin's row carry only the method and the
 * non-secret reference. The client secret itself is never written here: it
 * travels in the employee package's secrets manifest, as an encrypted file the
 * delivery builder writes.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { hasGatewayZones, isConfigured, validateConfig } from '../../packages/forge-core-iam/src/config.mjs';

import { verifyBundle } from '../verify-enterprise-bundle.mjs';
import { IAM_ENTRIES, IAM_PATHS, SECRET_RELEASE_PATHS } from './release-config.mjs';
import { readBundleEntries } from './bundle-archive.mjs';
import { createBundleManifest, serializeBundleManifest, serializeSha256Sums } from './bundle-manifest.mjs';
import { writeBundleTarball } from './bundle-write.mjs';
import { parsePatchBlocks } from './patch-layer-blocks.mjs';
import { assertOutsideDirectory, atomicWrite, parseDigest, safeRelativePath, scanReleaseFiles, scanText, sha256, stableJson } from './release-support.mjs';

export { hasGatewayZones };
export const PRIVATE_SCHEMA = 'heluo-private-release/1';
export const PRIVATE_METADATA_FILE = 'heluo-private-release.json';
export const TOOL_NAME = 'heluo-forge-release-tools';
export const TOOL_VERSION = '1.0.0';
export const SUPPORTED_PLATFORMS = Object.freeze(['windows-x64', 'linux-x64', 'linux-arm64', 'macos-x64', 'macos-arm64']);
export const IAM_VALIDATOR_MODULES = Object.freeze(['config.mjs', 'model-options.mjs', 'http-url.mjs', 'errors.mjs', 'header-contract.mjs']);

export class PrivateBundleError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = 'PrivateBundleError';
    this.code = code;
    this.details = details;
  }
}

const fail = (code, message, details) => {
  throw new PrivateBundleError(code, message, details);
};

/** The document paths of the IAM keys, by the name each has in its section. */
const IAM = IAM_PATHS;

// This step writes the IAM keys alone, the client secret included: a key of any
// other section would be dropped without a word, so it is refused by name.
const MAKER_KEYS = new Set(Object.keys(IAM_ENTRIES));
// Mirrors userinfo.PROFILE_FIELD_KEYS in the plugin config (#877). The maker
// carries its own copy of the list: keep the two in sync when a key is added,
// or the maker refuses a mapping the plugin would accept.
const PROFILE_FIELD_KEYS = new Set(['workNo', 'name', 'email', 'oaAccount', 'department', 'departmentPath']);
const validatedConfigs = new WeakSet();
// Mirror the plugin's callbackAddress enum. `auto` tries 127.0.0.1 first and
// only falls back to ::1 when that family is missing; a pinned literal is used
// verbatim. `localhost` is not a host the IAM prefix covers, and the bracketed
// `[::1]` form only appears inside a redirect URI, never as the bind address.
const CALLBACK_ADDRESSES = new Set(['auto', '127.0.0.1', '::1']);

/**
 * Mirror of `isConfigured` in packages/forge-core-iam/src/config.mjs. The plugin's
 * own validator decides whether the rest of the config is usable at load time;
 * re-implementing that rule here is what let the maker ship a bundle the plugin
 * refused (issue #254 item 7). A discovery URL without a pinned issuer is ready:
 * the runtime adopts the document's issuer, and enterprise environments broke
 * when the maker also baked in a second, possibly different issuer.
 */
export function isLoginConfigured(iam) {
  if (typeof iam?.clientId !== 'string' || iam.clientId.trim() === '') return false;
  const validated = validateConfig(iam);
  return !validated.issues && isConfigured(validated.value).ok;
}

function isHttpUrl(value, { allowInsecureHttp = false, allowQueryOrHash = false } = {}) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.username !== '' || url.password !== '') return false;
  if (!allowQueryOrHash && (url.hash !== '' || url.search !== '')) return false;
  if (url.protocol === 'https:') return true;
  return url.protocol === 'http:' && allowInsecureHttp;
}

/**
 * Mirror of the plugin's `redirectPath` rules. The value becomes both the
 * callback path and part of the redirect URI the IAM server registers, so a
 * shape the plugin rejects must never reach a private bundle.
 */
function redirectPathProblem(value) {
  const path = IAM.redirectPath;
  if (typeof value !== 'string' || !value.startsWith('/')) return `${path} must start with /`;
  let parsed;
  try {
    parsed = new URL(value, 'https://callback.invalid');
  } catch {
    return `${path} must be an absolute path without query or fragment`;
  }
  if (parsed.pathname !== value || parsed.search !== '' || parsed.hash !== '') {
    return `${path} must be an absolute path without query or fragment`;
  }
  if (value !== '/' && value.endsWith('/')) return `${path} must not end with /`;
  if (value === '/') return `${path} must not be the site root`;
  if (value === '/api/forge-iam' || value.startsWith('/api/forge-iam/')) return `${path} must not overlap /api/forge-iam`;
  return null;
}

/**
 * Put a value at a dotted path of a configuration object, the groups along it made as needed.
 */
function putAt(target, path, value) {
  const steps = path.split('.');
  let at = target;
  for (const step of steps.slice(0, -1)) at = at[step] ??= {};
  at[steps.at(-1)] = value;
}
const put = (target, path, value) => {
  if (value !== undefined && value !== '') putAt(target, path, value);
};

/**
 * Judge a record of release keys and turn it into plugin config objects, applying the
 * same constraints the plugins apply at load time. The maker validates *before*
 * writing, so an invalid private bundle never reaches a delivery directory. Each key
 * is read under its path and lands in the configuration field of the same name, so a
 * refusal names the path and never the value.
 *
 * @param {Record<string, string>} record the release keys that were set, each under its path
 */
export function buildConfig(record) {
  const allowInsecureHttp = record[IAM.allowInsecureHttp] === 'true';
  // The client secret never joins `iam`, so it cannot reach the patch layer: the
  // Host plugin refuses an inline secret. It is carried beside the configuration
  // and only the installer writes it into the target credential store.
  const secretKeys = SECRET_RELEASE_PATHS.filter((path) => record[path] !== undefined);
  let clientSecret;
  const iam = {};
  const problems = [];
  for (const { path, sectionPath, kind, sensitivity } of Object.values(IAM_ENTRIES)) {
    if (sensitivity === 'secret') continue;
    const raw = record[path];
    if (raw === undefined) continue;
    if (kind === 'integer') {
      if (!/^\d+$/u.test(raw)) problems.push(`${path} must be a non-negative integer`);
      else if (path === 'plugin.iam.maxContextWindow' && (!Number.isSafeInteger(Number(raw)) || Number(raw) <= 0)) {
        problems.push(`${path} must be a positive safe integer`);
      } else put(iam, sectionPath, Number(raw));
      continue;
    }
    if (kind === 'boolean') {
      if (raw !== 'true' && raw !== 'false') problems.push(`${path} must be true or false`);
      else put(iam, sectionPath, raw === 'true');
      continue;
    }
    if (path === IAM.scopes) {
      const scopes = raw.split(/[,\s]+/u).filter(Boolean);
      // The plugin refuses a scope list without `openid` (the flow verifies an
      // ID token), so shipping one would make the IAM capability fail to load.
      if (scopes.length === 0) problems.push(`${path} must list at least one scope`);
      else if (!scopes.includes('openid')) problems.push(`${path} must include openid`);
      else put(iam, sectionPath, scopes);
      continue;
    }
    if (path === IAM.profileFields) {
      // `workNo=work_no,name=pinyin,email=mail`. Claim names are tokens, and only
      // known profile keys are accepted, so a typo fails the build instead of
      // silently showing nothing on the account panel. A repeated key is also a
      // failure: the last-wins or drop-the-mapping outcomes both ship a config
      // that shows nothing, so neither is allowed.
      const mapping = {};
      const pairs = raw.split(/[,\s]+/u).filter(Boolean);
      for (const pair of pairs) {
        const at = pair.indexOf('=');
        if (at <= 0 || at === pair.length - 1) {
          problems.push(`${path} must use key=claim pairs (workNo=...,name=...,email=...)`);
          break;
        }
        const key = pair.slice(0, at);
        const claim = pair.slice(at + 1);
        if (!PROFILE_FIELD_KEYS.has(key)) {
          problems.push(`${path} key ${key} must be one of ${[...PROFILE_FIELD_KEYS].join(', ')}`);
          break;
        }
        if (Object.hasOwn(mapping, key)) {
          problems.push(`${path} lists ${key} more than once`);
          break;
        }
        if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/u.test(claim)) {
          problems.push(`${path} claim ${claim} must be a claim-name token`);
          break;
        }
        mapping[key] = claim;
      }
      if (pairs.length === 0) problems.push(`${path} must map at least one key`);
      else if (Object.keys(mapping).length === pairs.length) put(iam, sectionPath, mapping);
      continue;
    }
    if (sectionPath === 'managedModels.baseURL' || sectionPath.endsWith('.managedModels.baseURL')) {
      if (!isHttpUrl(raw, { allowInsecureHttp })) problems.push(`${path} must be an https URL, or http with ${IAM.allowInsecureHttp}=true`);
      else put(iam, sectionPath, raw.replace(/\/+$/u, ''));
      continue;
    }
    if (sectionPath === 'gatewayClaimUrl' || sectionPath.endsWith('.gatewayClaimUrl')) {
      if (!isHttpUrl(raw, { allowInsecureHttp })) {
        problems.push(`${path} must be an https URL (or http with ${IAM.allowInsecureHttp}=true) without userinfo/query/hash`);
        continue;
      }
      put(iam, sectionPath, raw.replace(/\/+$/u, ''));
      continue;
    }
    if (sectionPath === 'gatewayConsoleUrl' || sectionPath.endsWith('.gatewayConsoleUrl') || path === IAM.gatewayCredentialGuideUrl) {
      if (!isHttpUrl(raw, { allowInsecureHttp, allowQueryOrHash: true })) {
        problems.push(`${path} must be an https URL (or http with ${IAM.allowInsecureHttp}=true) without userinfo`);
        continue;
      }
    }
    put(iam, sectionPath, raw);
  }

  // The declaration names one key that carries the client secret.
  if (secretKeys.length === 1) {
    const path = secretKeys[0];
    const value = record[path];
    if (value === '') problems.push(`${path} must contain the client secret`);
    else if (value.includes('\0')) problems.push(`${path} must not contain a NUL byte`);
    else clientSecret = value;
  }

  // No default on purpose: a missing mode used to build a public-auth bundle in silence.
  const mode = iam.authMode;
  if (mode === undefined) problems.push(`${IAM.authMode} is required: public or confidential`);
  else if (!['public', 'confidential'].includes(mode)) problems.push(`${IAM.authMode} must be public or confidential`);
  // A public deployment now states its mode explicitly. The patch carries no
  // authMode line for it, exactly as before the key became required: public is
  // the plugin's own default.
  if (mode === 'public') delete iam.authMode;
  if (mode === 'public') {
    if (iam.clientAuthMethod !== undefined && iam.clientAuthMethod !== 'none') problems.push(`public authentication only permits ${IAM.clientAuthMethod}=none`);
    if (iam.clientSecretRef !== undefined) problems.push(`public authentication must not contain ${IAM.clientSecretRef}`);
  } else if (mode === 'confidential') {
    if (!['client_secret_basic', 'client_secret_post'].includes(iam.clientAuthMethod)) problems.push(`confidential authentication requires ${IAM.clientAuthMethod}=client_secret_basic|client_secret_post`);
    if (iam.clientSecretRef === undefined) problems.push(`confidential authentication requires ${IAM.clientSecretRef}`);
  }
  if (clientSecret !== undefined && mode !== 'confidential') {
    problems.push(`${secretKeys[0]} is only valid with ${IAM.authMode}=confidential`);
  }
  for (const field of ['issuer', 'discoveryUrl', 'authorizationEndpoint', 'tokenEndpoint', 'jwksUri', 'revocationEndpoint', 'endSessionEndpoint', 'userInfoEndpoint']) {
    const value = iam[field];
    if (value === undefined) continue;
    // The declaration names the path: deriving it from the field spelled userInfoEndpoint wrong.
    const path = IAM[field];
    if (!isHttpUrl(value, { allowInsecureHttp })) problems.push(`${path} must be an https URL (or http with ${IAM.allowInsecureHttp}=true) without userinfo/query/hash`);
  }
  if (iam.gatewayResource !== undefined && (typeof iam.gatewayResource !== 'string' || iam.gatewayResource.trim() === '')) problems.push(`${IAM.gatewayResource} must be a non-empty string`);
  if (iam.redirectPath !== undefined) {
    const problem = redirectPathProblem(iam.redirectPath);
    if (problem !== null) problems.push(problem);
  }
  // Discovery supplies the issuer at runtime; carrying a second pinned issuer
  // creates the contradiction that broke enterprise login. Explicit-endpoint
  // mode has no discovery document, so there the issuer stays mandatory.
  if (iam.issuer !== undefined && iam.discoveryUrl !== undefined) {
    problems.push(`${IAM.issuer} must not be set together with ${IAM.discoveryUrl}: the discovery document supplies the issuer, and a second pinned issuer breaks login when the values differ`);
  }
  if (iam.discoveryUrl === undefined && (typeof iam.issuer !== 'string' || iam.issuer.trim() === '')) {
    problems.push(`${IAM.issuer} is required when ${IAM.discoveryUrl} is not set: explicit endpoints need the trusted issuer`);
  }
  if (iam.callbackAddress !== undefined && !CALLBACK_ADDRESSES.has(iam.callbackAddress)) {
    problems.push(`${IAM.callbackAddress} must be auto, 127.0.0.1 or ::1 (localhost and [::1] are not accepted)`);
  }
  // 0 asks the plugin for an OS-assigned loopback port, which is the production
  // form: IAM registers the `http://127.0.0.1:` prefix and accepts any port. A
  // pinned port is only for an authorisation server that demands an exact
  // registered URI, so the maker must accept both and keep the plugin's floor.
  if (iam.callbackPort !== undefined && iam.callbackPort !== 0 && (iam.callbackPort < 1024 || iam.callbackPort > 65535)) {
    problems.push(`${IAM.callbackPort} must be 0 (OS-assigned) or between 1024 and 65535`);
  }
  if ((iam.managedModels !== undefined || hasGatewayZones(iam)) && (typeof iam.defaultProvider !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/u.test(iam.defaultProvider))) {
    problems.push(`${IAM.defaultProvider} must be an exact route ID when managed models are configured`);
  }
  // Run the actual IAM schema shipped with this toolchain; do not mirror its
  // evolving scopes, callback and managed-model constraints in a second schema.
  // Report only known paths, never issue messages that may contain values.
  // A key declared as required has no default: a blank or missing value is refused
  // by name instead of producing a bundle that quietly runs without it.
  for (const { path, required } of Object.values(IAM_ENTRIES)) {
    if (required === true && record[path] === undefined) problems.push(`${path} is required`);
  }
  const runtime = validateConfig(iam);
  if (runtime.issues) {
    const fields = new Set(runtime.issues.map(({ path }) => IAM[path.join('.')] ?? IAM[path[0]]).filter(Boolean));
    problems.push(`IAM runtime validation rejected ${fields.size > 0 ? [...fields].sort().join(', ') : 'configuration'}`);
  }
  for (const path of Object.keys(record)) {
    if (!MAKER_KEYS.has(path)) problems.push(`${path} is not written by this build step; only the employee package build reads it`);
  }
  if (problems.length > 0) fail('CONFIG_INVALID', `configuration is invalid:\n- ${problems.join('\n- ')}`);
  if (!isLoginConfigured(iam)) {
    fail('CONFIG_INVALID', `configuration is invalid:\n- IAM login is incomplete: set ${IAM.discoveryUrl} (preferred) or ${IAM.issuer} plus ${IAM.authorizationEndpoint}, ${IAM.tokenEndpoint} and ${IAM.jwksUri}`);
  }

  const config = freezeConfig({
    iam,
    keys: Object.keys(iam).map((key) => `iam.${key}`).sort(),
    // Kept out of `keys` on purpose: every redacted summary prints that list.
    ...(clientSecret === undefined ? {} : { secret: { clientSecret } }),
  });
  validatedConfigs.add(config);
  return config;
}

function freezeConfig(config) {
  for (const value of Object.values(config)) {
    if (value !== null && typeof value === 'object') freezeConfig(value);
  }
  return Object.freeze(config);
}

/** The validated configuration of a build: a snapshot this module issued, never anything read here. */
export function requireValidatedConfig(config) {
  if (!validatedConfigs.has(config)) fail('CONFIG_INVALID', 'configuration snapshot must come from buildConfig');
  return config;
}

/** Only double-quoted JSON strings are emitted; JSON escapes are valid YAML scalars. */
function emitScalar(value) {
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  fail('PATCH_EMIT_INVALID', `config value of type ${typeof value} is not supported`);
}

function emitMapping(object, indent) {
  const lines = [];
  for (const [key, value] of Object.entries(object)) {
    if (!/^[A-Za-z0-9_.-]+$/u.test(key)) fail('PATCH_EMIT_INVALID', `config key "${key}" cannot be emitted safely`);
    if (Array.isArray(value)) {
      lines.push(`${' '.repeat(indent)}${key}:`);
      for (const item of value) {
        if (item !== null && typeof item === 'object' && !Array.isArray(item)) {
          const nested = emitMapping(item, indent + 4);
          lines.push(`${' '.repeat(indent + 2)}- ${nested[0].trimStart()}`);
          lines.push(...nested.slice(1));
        } else {
          lines.push(`${' '.repeat(indent + 2)}- ${emitScalar(item)}`);
        }
      }
      continue;
    }
    if (value !== null && typeof value === 'object') {
      lines.push(`${' '.repeat(indent)}${key}:`);
      lines.push(...emitMapping(value, indent + 2));
      continue;
    }
    lines.push(`${' '.repeat(indent)}${key}: ${emitScalar(value)}`);
  }
  return lines;
}

/** Replace (or add) `config:` for one `- id:` entry inside the insert list. */
export function injectPatchConfig(text, id, config) {
  if (typeof text !== 'string') fail('PATCH_INVALID', 'patch must be text');
  const lines = text.split('\n');
  const idPattern = new RegExp(`^(\\s*)- id: ${id.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}\\s*$`, 'u');
  const index = lines.findIndex((line) => idPattern.test(line));
  if (index === -1) fail('PATCH_INVALID', `patch has no insert entry with id "${id}"`);
  const baseIndent = idPattern.exec(lines[index])[1].length;
  const childIndent = baseIndent + 2;
  let nameIndex = -1;
  for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
    const line = lines[cursor];
    const trimmed = line.trim();
    if (trimmed === '') continue;
    const indent = line.length - line.trimStart().length;
    if (indent < childIndent) break;
    if (indent === childIndent && trimmed.startsWith('name:')) {
      nameIndex = cursor;
      break;
    }
    if (indent === childIndent && trimmed.startsWith('- id:')) break;
  }
  if (nameIndex === -1) fail('PATCH_INVALID', `patch entry "${id}" has no name line to attach config to`);
  let end = nameIndex + 1;
  let configIndex = -1;
  while (end < lines.length) {
    const line = lines[end];
    const trimmed = line.trim();
    if (trimmed === '') {
      end += 1;
      continue;
    }
    const indent = line.length - line.trimStart().length;
    if (indent < childIndent) break;
    if (indent === childIndent) {
      if (trimmed.startsWith('config:')) configIndex = end;
      else if (!(configIndex !== -1 && end > configIndex)) break;
    }
    end += 1;
  }
  const block = [`${' '.repeat(childIndent)}config:`, ...emitMapping(config, childIndent + 2)];
  if (configIndex !== -1) {
    // Remove the existing config line and every continuation line that belongs to it.
    let stop = configIndex + 1;
    while (stop < lines.length) {
      const line = lines[stop];
      if (line.trim() === '') break;
      if (line.length - line.trimStart().length <= childIndent) break;
      stop += 1;
    }
    lines.splice(configIndex, stop - configIndex, ...block);
  } else {
    lines.splice(nameIndex + 1, 0, ...block);
  }
  return lines.join('\n');
}

/**
 * Inventory of shipped patch files in tarball order, including undeclared files.
 * Runtime configuration uses declaredPatchEntriesOf() in Host declaration order.
 */
export const PATCH_FILE_PATTERN = /^cordis\.patch(?:\.[A-Za-z0-9-]+)?\.yml$/u;

export function patchEntriesOf(entries) {
  return entries.filter((entry) => PATCH_FILE_PATTERN.test(entry.path));
}

function insertedIds(text) {
  const ids = new Set();
  for (const line of text.split('\n')) {
    const match = /^\s*- id: ([A-Za-z0-9][A-Za-z0-9._-]*)$/u.exec(line);
    if (match !== null) ids.add(match[1]);
  }
  return ids;
}

/** `dsh.bundle.patch` 指向的那一层：bundle 必须随包发出，否则装上也加载不到。 */
function declaredPatchPaths(root) {
  const declared = root?.dsh?.bundle?.patch;
  const paths = typeof declared === 'string' ? [declared] : declared;
  if (!Array.isArray(paths) || !paths.length || paths.some(path => typeof path !== 'string')) return undefined;
  const normalized = paths.map(path => path.replace(/^\.\//u, ''));
  if (new Set(normalized).size !== normalized.length || normalized.some(path => !PATCH_FILE_PATTERN.test(path))) return undefined;
  return normalized;
}

/** Match the Host's declaration order; undeclared files never supply configuration. */
export function declaredPatchEntriesOf(entries, root = membersOf(entries).root) {
  const problems = patchLayerProblems(root, entries);
  if (problems.length) fail('PUBLIC_TARBALL_INVALID', problems.join('; '));
  return declaredPatchPaths(root).map(path => entries.find(entry => entry.path === path));
}

export function skillsPatchEntry(entries) {
  const matches = [];
  for (const entry of declaredPatchEntriesOf(entries)) {
    const text = entry.content.toString('utf8');
    const parsed = parsePatchBlocks(text);
    for (const block of parsed.blocks) {
      const insertion = /^\s*- insert:\s*(?:#.*)?$/u.test(parsed.lines[block.start]);
      const rows = insertion ? parsePatchBlocks(parsed.lines.slice(block.start + 1, block.end).join('\n')) : { lines: parsed.lines, blocks: [block] };
      const visit = (level, row) => {
        const direct = level.lines.slice(row.start, row.end).filter(line => new RegExp(`^ {${row.indent + 2}}\\S`, 'u').test(line));
        if (row.id === 'heluo-skills-manager') {
          matches.push({ entry, insertion, name: row.name, disabled: direct.some(line => /^\s+disabled:/u.test(line) && !/^\s+disabled:\s*false\s*(?:#.*)?$/u.test(line)) });
        }
        if (!insertion || row.name !== 'cordis:group' || !direct.some(line => /^\s+group: true\s*$/u.test(line))) return;
        const head = level.lines.findIndex((line, index) => index > row.start && index < row.end && new RegExp(`^ {${row.indent + 2}}config:\\s*$`, 'u').test(line));
        if (head < 0) return;
        const children = parsePatchBlocks(level.lines.slice(head + 1, row.end).join('\n'));
        for (const child of children.blocks) visit(children, child);
      };
      for (const row of rows.blocks) visit(rows, row);
    }
  }
  if (!matches.length) return undefined;
  if (matches.length !== 1 || !matches[0].insertion || matches[0].name !== '@heluo/forge-plugin-skills-manager' || matches[0].disabled) {
    fail('PUBLIC_TARBALL_INVALID', 'Skill Manager must have exactly one enabled insert row with its expected package name in the declared patch layers');
  }
  return matches[0].entry;
}

/** 公版 bundle 的补丁层完整性：必须声明默认层、且默认层真的在包里。 */
export function patchLayerProblems(root, patchEntries) {
  const problems = [];
  const declared = declaredPatchPaths(root);
  if (declared === undefined) {
    problems.push('package.json does not declare dsh.bundle.patch as valid paths');
  } else {
    for (const path of declared) if (!patchEntries.some((entry) => entry.path === path)) problems.push(`bundle does not ship the declared patch ${path}`);
  }
  if (patchEntries.length === 0) problems.push('bundle has no patch file');
  return problems;
}

export function requiredRowsForEntry(name) {
  return name === '@heluo/forge-engineering-bundle'
    ? ['forge-devops', 'heluo-gitee']
    : ['heluo-iam'];
}

/** Public bundles must be configuration-neutral; the check is the acceptance gate. */
export function assertNeutralPatch(input, { required = ['heluo-iam'] } = {}) {
  const texts = (Array.isArray(input) ? input : [input])
    .filter((text) => typeof text === 'string' && text.length > 0);
  const problems = [];
  const requiredSet = new Set(required);
  const neutralChecked = new Set(['heluo-credentials-keychain', 'heluo-iam', 'forge-devops', 'heluo-gitee', 'heluo-skills-manager', ...requiredSet]);
  const seen = new Set();
  const ownerOfId = new Map();
  for (const [index, text] of texts.entries()) {
    const ids = insertedIds(text);
    for (const id of ids) {
      // 同一行出现在两层时归属不明：注入只会落在第一处，另一处留空 config 反而可能覆盖回去。
      if (seen.has(id) && ownerOfId.get(id) !== index) {
        problems.push(`insert id "${id}" is declared by more than one patch layer`);
      }
      ownerOfId.set(id, index);
      seen.add(id);
    }
    for (const id of neutralChecked) {
      if (!ids.has(id)) continue;
      const lines = text.split('\n');
      const rowIndex = lines.findIndex((line) => new RegExp(`^\\s*- id: ${id}$`, 'u').test(line));
      if (lines.filter((line) => new RegExp(`^\\s*- id: ${id}$`, 'u').test(line)).length > 1) {
        problems.push(`insert id "${id}" is declared more than once in a patch layer`);
      }
      const baseIndent = lines[rowIndex].length - lines[rowIndex].trimStart().length;
      for (let cursor = rowIndex + 1; cursor < lines.length; cursor += 1) {
        const line = lines[cursor];
        if (line.trim() === '') continue;
        const indent = line.length - line.trimStart().length;
        if (indent < baseIndent + 2) break;
        if (indent === baseIndent + 2 && line.trim().startsWith('config:')) {
          if (line.trim() !== 'config: {}') problems.push(`public bundle entry "${id}" carries a non-empty config`);
        }
      }
    }
  }
  for (const id of requiredSet) {
    if (!seen.has(id)) problems.push(`patch set has no insert entry "${id}"`);
  }
  return problems;
}

export function readConfigFile(path) {
  let stat;
  try {
    stat = statSync(path);
  } catch {
    fail('CONFIG_UNREADABLE', 'cannot read configuration file; check that it exists and is accessible');
  }
  if (!stat.isFile()) fail('CONFIG_INVALID', 'configuration path must be a regular file');
  if ((stat.mode & 0o077) !== 0) {
    fail('CONFIG_PERMISSIONS', `configuration file permissions are too broad (mode ${(stat.mode & 0o777).toString(8)}); run chmod 600`);
  }
  try {
    return readFileSync(path, 'utf8');
  } catch {
    fail('CONFIG_UNREADABLE', 'cannot read configuration file; check that it exists and is accessible');
  }
}

function membersOf(entries) {
  const members = {};
  let root;
  for (const entry of entries) {
    if (entry.path === 'package.json') {
      try {
        root = JSON.parse(entry.content.toString('utf8'));
      } catch {
        fail('PUBLIC_TARBALL_INVALID', 'package/package.json is not valid JSON');
      }
    }
    const match = /^node_modules\/((?:@[^/]+\/)?[^/]+)\/package\.json$/u.exec(entry.path);
    if (match === null) continue;
    try {
      const manifest = JSON.parse(entry.content.toString('utf8'));
      if (typeof manifest.version === 'string') members[manifest.name ?? match[1]] = manifest.version;
    } catch {
      fail('PUBLIC_TARBALL_INVALID', `node_modules/${match[1]}/package.json is not valid JSON`);
    }
  }
  if (root === undefined) fail('PUBLIC_TARBALL_INVALID', 'public tarball has no package/package.json');
  members[root.name] = root.version;
  return { root, members };
}

// Preserve all bytes except CRLF versus LF, which has the same JavaScript
// meaning but may differ between checkouts (git can convert line endings).
function normalizeValidatorNewlines(content) {
  return Buffer.from(content.toString('latin1').replace(/\r\n/gu, '\n'), 'latin1');
}

/**
 * Bind the maker's validation code to the runtime inside the public artifact: the
 * maker refuses what the shipped plugin would refuse at load time, so the two must
 * be the same bytes. `toolRoot` names the tree whose validators the artifact must
 * carry; it defaults to the checkout this module runs from.
 */
function assertValidatorMatches(entries, { toolRoot, packageName, modules, code, label }) {
  for (const name of modules) {
    const entry = entries.find((item) => item.path === `node_modules/@heluo/${packageName}/src/${name}`);
    const path = toolRoot === undefined
      ? new URL(`../../packages/${packageName}/src/${name}`, import.meta.url)
      : join(toolRoot, 'packages', packageName, 'src', name);
    let expected;
    try {
      expected = readFileSync(path);
    } catch {
      fail(code, `${label} ${name} is unavailable in the build checkout`);
    }
    if (!entry?.content || (!expected.equals(entry.content)
      && !normalizeValidatorNewlines(expected).equals(normalizeValidatorNewlines(entry.content)))) {
      fail(code, `${label} ${name} differs from the build checkout; build the artifact and the employee package from the same source commit`);
    }
  }
}

/** Bind the maker's IAM validation code to the runtime inside the public artifact. */
export function assertIamValidatorMatches(entries, { toolRoot } = {}) {
  assertValidatorMatches(entries, {
    toolRoot, packageName: 'forge-core-iam', modules: IAM_VALIDATOR_MODULES, code: 'IAM_VALIDATOR_MISMATCH', label: 'IAM runtime validator',
  });
}

/**
 * The IAM configuration as the plugin receives it at run time, from whichever
 * carrier brings it: the patch row, or the unified configuration file the employee
 * package carries. One function makes both, so the two cannot disagree.
 */
export function runtimeIamConfig(config) {
  const { allowInsecureHttp, ...runtimeIam } = config.iam;
  // Keep the legacy profile key inert at runtime. Only a confidential private
  // deployment with an explicit maker opt-in may send client secrets over HTTP.
  if (runtimeIam.authMode === 'confidential' && allowInsecureHttp === true) {
    runtimeIam.allowInsecureClientAuthHttp = true;
  }
  return runtimeIam;
}

/**
 * Where the IAM configuration reaches the plugin from. `patch` puts it in the plugin's
 * own row: the form that predates the unified file, which the runtime still accepts.
 * `unified-file` is the employee build: the values travel in the package's unified
 * configuration file (CORP-DSH-ARCH-009 §7.1) and the row only names that file as the
 * carrier, which makes it required where the plugin loads.
 */
export const IAM_CONFIG_CARRIERS = Object.freeze(['patch', 'unified-file']);

export function assertIamConfigCarrier(config, iamConfigCarrier = 'patch') {
  if (hasGatewayZones(config.iam) && iamConfigCarrier !== 'unified-file') {
    fail('CONFIG_INVALID', 'per-network IAM gateways require the employee unified-file carrier');
  }
  if (!IAM_CONFIG_CARRIERS.includes(iamConfigCarrier)) {
    fail('CONFIG_INVALID', `unknown IAM configuration carrier "${String(iamConfigCarrier)}"`);
  }
}

/**
 * Build the private tarball bytes from public entries.
 *
 * @param {{entries: Array<{path: string, content: Buffer, mode: string}>, version: string,
 *   config: ReturnType<typeof buildConfig>, baseSha256: string, requireVersionChange?: boolean,
 *   iamConfigCarrier?: 'patch' | 'unified-file'}} input
 */
export function buildPrivateTarball({ entries, version, config, baseSha256, requireVersionChange = true, iamConfigCarrier = 'patch' }) {
  requireValidatedConfig(config);
  assertIamConfigCarrier(config, iamConfigCarrier);
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(version)) {
    fail('VERSION_INVALID', 'private version must be a semver string with an explicit bump');
  }
  const { root, members } = membersOf(entries);
  if (root.name !== '@heluo/forge-enterprise-bundle') fail('PUBLIC_TARBALL_INVALID', `unexpected entry package "${root.name}"`);
  assertIamValidatorMatches(entries);
  if (requireVersionChange && version === root.version) {
    fail('VERSION_UNCHANGED', `private version must differ from the public version ${root.version}: same name+version must mean the same bytes`);
  }
  const patchEntries = declaredPatchEntriesOf(entries, root);
  const layerProblems = patchLayerProblems(root, patchEntries);
  if (layerProblems.length > 0) {
    fail('PUBLIC_TARBALL_INVALID', `public tarball has an incomplete patch layer set: ${layerProblems.join('; ')}`);
  }
  const patchTexts = patchEntries.map((entry) => entry.content.toString('utf8'));
  const neutral = assertNeutralPatch(patchTexts, { required: requiredRowsForEntry(root.name) });
  if (neutral.length > 0) fail('PUBLIC_TARBALL_INVALID', `public tarball is not configuration-neutral: ${neutral.join('; ')}`);

  // With the file as the carrier the row carries no value at all: the tarball keeps
  // the public, configuration-neutral patch layer and only says where to read.
  const iamRowConfig = iamConfigCarrier === 'unified-file' ? { configFrom: iamConfigCarrier } : runtimeIamConfig(config);
  // Which layer owns which row is a bundle decision, not this tool's: find the
  // row in whichever patch carries it and rewrite there.
  const ownerOf = (id) => patchEntries.find((entry) => insertedIds(entry.content.toString('utf8')).has(id));
  const iamOwner = ownerOf('heluo-iam');
  if (iamOwner === undefined) fail('PUBLIC_TARBALL_INVALID', 'public tarball does not declare the IAM insert row');
  const injectedPatches = new Map();
  const rewrittenLayers = new Map();
  for (const entry of patchEntries) {
    const original = entry.content.toString('utf8');
    let patch = original;
    if (entry === iamOwner) patch = injectPatchConfig(patch, 'heluo-iam', iamRowConfig);
    injectedPatches.set(entry.path, patch);
    // 只有真的被改写的层才进产物与 change 元数据：没改的层重写一遍只会让审计噪声变大。
    if (patch !== original) rewrittenLayers.set(entry.path, patch);
  }
  // `patch` keeps the historical meaning for callers that inspect one file: the
  // layer that carries the IAM row.
  const patch = injectedPatches.get(iamOwner.path);
  const manifest = { ...root, version };
  // The manifest is generated after the version bump, so its member map must
  // match the rewritten package.json rather than the public base version.
  const releaseMembers = { ...members, [root.name]: version };
  const metadata = {
    schema: PRIVATE_SCHEMA,
    entry: { name: root.name, version },
    base: { version: root.version, tarballSha256: baseSha256 },
    tool: { name: TOOL_NAME, version: TOOL_VERSION },
    config: { keys: config.keys, secretEmbedded: config.secret !== undefined, clientSecretEmbedded: config.secret !== undefined, embeddedSecrets: [] },
  };

  const replaced = new Map([
    ['package.json', Buffer.from(stableJson(manifest), 'utf8')],
    ...[...rewrittenLayers].map(([path, text]) => [path, Buffer.from(text, 'utf8')]),
    [PRIVATE_METADATA_FILE, Buffer.from(stableJson(metadata), 'utf8')],
  ]);
  const changed = [...replaced.keys()].sort();
  const files = entries.map((entry) => {
    const body = replaced.get(entry.path) ?? entry.content;
    return { path: entry.path, body, mode: Number.parseInt(entry.mode, 8) };
  });
  for (const [path, body] of replaced) {
    if (!entries.some((entry) => entry.path === path)) files.push({ path, body, mode: 0o644 });
  }
  const tar = writeBundleTarball(files);
  return { tar, patch, patches: injectedPatches, manifest, metadata, changed, members: releaseMembers, files };
}

/**
 * Verify artifact bytes with the independent verifier the delivery pipeline
 * already trusts (`scripts/verify-enterprise-bundle.mjs`).
 *
 * The bytes go into a throwaway directory so no sibling `bundle-manifest.json`
 * is picked up by accident: this is a closure check of the artifact itself, not
 * a comparison against a manifest that may belong to a different download.
 */
function assertArtifactClosure(bytes, { code, label }) {
  const work = mkdtempSync(join(tmpdir(), 'heluo-closure-'));
  try {
    const artifact = join(work, 'artifact.tgz');
    writeFileSync(artifact, bytes);
    const verdict = verifyBundle(artifact);
    if (!verdict.ok) fail(code, `${label} failed the artifact closure check:\n- ${verdict.errors.join('\n- ')}`);
    return verdict;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * Full maker flow. Returns the written paths and a redacted summary.
 *
 * @param {{publicPath: string, expectedSha256: string,
 *   config: ReturnType<typeof buildConfig>, version: string,
 *   output: string, repoRoot?: string, requireVersionChange?: boolean,
 *   iamConfigCarrier?: 'patch' | 'unified-file'}} input
 */
export function makePrivateBundle(input) {
  // 校验器可注入：默认就是交付链信任的独立验证器，测试用它证明「成功必须经过校验」。
  const verify = typeof input.verifyImpl === 'function' ? input.verifyImpl : verifyBundle;
  const publicPath = resolve(input.publicPath);
  if (!existsSync(publicPath)) fail('PUBLIC_MISSING', `public tarball not found: ${publicPath}`);
  const expected = parseDigest(input.expectedSha256, 'public tarball digest');
  const publicBytes = readFileSync(publicPath);
  const actual = sha256(publicBytes);
  if (actual !== expected) {
    fail('PUBLIC_DIGEST_MISMATCH', `public tarball digest ${actual} does not match the trusted digest ${expected}; do not continue from this file`);
  }
  // A digest proves identity, not completeness: a public tarball with a dropped
  // native addon and a recomputed digest still matches its own digest. The input
  // is checked against the same closure rules as the output (issue #254 item 15).
  assertArtifactClosure(publicBytes, { code: 'PUBLIC_INCOMPLETE', label: 'public tarball' });
  const output = resolve(input.output);
  if (input.repoRoot !== undefined) {
    // Component-wise comparison on the canonical paths; a `..secret` sibling or
    // an out-of-checkout symlink back into the checkout both land here.
    try {
      assertOutsideDirectory(output, resolve(input.repoRoot), 'output');
    } catch {
      fail('OUTPUT_INSIDE_REPO', 'output must be outside the source checkout');
    }
  }
  if (existsSync(output)) {
    const entries = readdirSync(output);
    if (entries.length > 0) fail('OUTPUT_EXISTS', `output directory is not empty: ${output}`);
  }
  // The caller passes the validated configuration, used for Discovery and confirmation.
  const config = requireValidatedConfig(input.config);
  const privateEntries = readBundleEntries(publicBytes, { withContent: true });
  const built = buildPrivateTarball({
    entries: privateEntries,
    version: input.version,
    config,
    baseSha256: expected,
    requireVersionChange: input.requireVersionChange ?? true,
    iamConfigCarrier: input.iamConfigCarrier ?? 'patch',
  });
  const scan = scanReleaseFiles(built.files.map((file) => ({ path: file.path, body: file.body })), { publicOnly: false });
  if (scan.length > 0) fail('ARTIFACT_SENSITIVE', `private artifact failed the sensitive scan:\n- ${scan.join('\n- ')}`);

  const digest = sha256(built.tar);
  const tarName = `${built.manifest.name.slice(1).replace('/', '-')}-${input.version}.tgz`;
  const tarballEntries = built.files.map((file) => {
    const body = Buffer.isBuffer(file.body) ? file.body : Buffer.from(file.body, 'utf8');
    return { path: file.path, size: body.length, sha256: sha256(body), mode: file.mode.toString(8).padStart(4, '0') };
  });
  const manifest = createBundleManifest({
    entry: { name: built.manifest.name, version: input.version },
    members: built.members,
    tarball: { name: tarName, sha256: digest, bytes: built.tar.length },
    entries: tarballEntries,
    toolchain: { node: process.version, npm: 'private-maker' },
  });
  const manifestText = serializeBundleManifest(manifest);
  const sidecar = {
    schema: PRIVATE_SCHEMA,
    entry: built.metadata.entry,
    base: built.metadata.base,
    tool: built.metadata.tool,
    config: built.metadata.config,
    changed: built.changed,
    tarball: { name: tarName, sha256: digest, bytes: built.tar.length },
    manifestSha256: sha256(Buffer.from(manifestText, 'utf8')),
    generatedAt: new Date().toISOString(),
  };
  const sumsText = serializeSha256Sums([
    { name: tarName, sha256: digest },
    { name: 'bundle-manifest.json', sha256: sha256(Buffer.from(manifestText, 'utf8')) },
    { name: 'private-release.json', sha256: sha256(Buffer.from(stableJson(sidecar), 'utf8')) },
  ]);

  const parent = dirname(output);
  mkdirSync(parent, { recursive: true });
  const staging = join(parent, `.heluo-private-${process.pid}-${Date.now().toString(36)}`);
  mkdirSync(staging, { recursive: true, mode: 0o700 });
  try {
    writeFileSync(join(staging, tarName), built.tar);
    writeFileSync(join(staging, 'bundle-manifest.json'), manifestText);
    writeFileSync(join(staging, 'private-release.json'), stableJson(sidecar));
    writeFileSync(join(staging, 'SHA256SUMS'), sumsText);
    // Success is reported only for bytes that were verified as written: the same
    // independent verifier, against the manifest generated next to them.
    const verdict = verify(join(staging, tarName), { manifestPath: join(staging, 'bundle-manifest.json') });
    if (!verdict.ok) fail('ARTIFACT_VERIFY_FAILED', `private artifact failed verification:\n- ${verdict.errors.join('\n- ')}`);
    if (existsSync(output)) rmSync(output, { recursive: true, force: true });
    renameSync(staging, output);
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
  return {
    output,
    tarball: join(output, tarName),
    sha256: digest,
    version: input.version,
    base: built.metadata.base,
    changed: built.changed,
    configKeys: built.metadata.config.keys,
    secretEmbedded: built.metadata.config.secretEmbedded,
    clientSecretEmbedded: built.metadata.config.clientSecretEmbedded,
    manifest: join(output, 'bundle-manifest.json'),
    release: join(output, 'private-release.json'),
    verified: true,
  };
}

/** Plan digest binds confirmation to the actual inputs without exposing values. */
export function planDigest({ publicSha256, version, config, platforms }) {
  const canonical = JSON.stringify({
    publicSha256,
    version,
    config,
    platforms: [...platforms].sort(),
  });
  return sha256(Buffer.from(canonical, 'utf8'));
}

export function safeConfigSummary(config) {
  return { keys: config.keys, values: undefined };
}

/** Used by tests and by the delivery builder's preflight of the public input. */
export function inspectPublicTarball(publicPath) {
  const bytes = readFileSync(publicPath);
  const entries = readBundleEntries(bytes, { withContent: true });
  const { root } = membersOf(entries);
  if (root.name !== '@heluo/forge-engineering-bundle') assertIamValidatorMatches(entries);
  const patchEntries = patchEntriesOf(entries);
  const problems = scanReleaseFiles(entries.map((entry) => ({ path: entry.path, body: entry.content })), { publicOnly: true });
  const layerProblems = patchLayerProblems(root, patchEntries);
  problems.push(...layerProblems);
  if (!layerProblems.length) {
    problems.push(...assertNeutralPatch(declaredPatchEntriesOf(entries, root).map((entry) => entry.content.toString('utf8')), { required: requiredRowsForEntry(root.name) }));
  }
  return { sha256: sha256(bytes), version: root.version, name: root.name, files: entries.length, problems };
}

export { scanText };
