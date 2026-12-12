/**
 * Private-release maker (issue #222 work items ④ and ⑦).
 *
 * The maker runs on a release engineer's machine from a *downloaded* public
 * tarball, never from this source checkout. Its only jobs are:
 *
 *   1. prove the public input is the one the engineer expects (an expected digest
 *      supplied through a trusted channel, not a digest read next to the file);
 *   2. read the enterprise `.env` as **data** -- no shell, no `eval`, no whole-file
 *      substitution into the artifact;
 *   3. change the documented locations inside the package (the plugin config of
 *      whichever patch layer declares each row, and `package.json` version) plus
 *      add a redacted `heluo-private-release.json`;
 *   4. rebuild the archive from the original bytes and recompute the manifest.
 *
 * Confidential IAM settings carry only the method and non-secret reference.
 * The endpoint administrator supplies the secret outside the artifact.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { isConfigured, validateConfig } from '../../packages/iam-core/src/config.mjs';
import { validateGiteeConfig } from '../../packages/forge-plugin-gitee/src/runtime-config.mjs';

import { verifyBundle } from '../verify-enterprise-bundle.mjs';
import { NACOS_ENV_MAP, parseNacosConfig, checkNacosRelease, assertNacosReleaseConfig as assertNacosConfig } from './nacos-release.mjs';
import {
  DELIVERED_SECRET_KEYS,
  DESKTOP_RELEASE_KEYS,
  GITEE_DECLARATIONS,
  IAM_DECLARATIONS,
  NETWORK_ZONE_CONFIG_KEYS,
  XIAOYUAN_CONFIG_KEYS,
} from './release-config.mjs';
import { readBundleEntries } from './bundle-archive.mjs';
import { createBundleManifest, serializeBundleManifest, serializeSha256Sums } from './bundle-manifest.mjs';
import { writeBundleTarball } from './bundle-write.mjs';
import { parsePatchBlocks } from './patch-layer-blocks.mjs';
import { assertOutsideDirectory, atomicWrite, parseDigest, safeRelativePath, scanReleaseFiles, scanText, sha256, SHA256, stableJson } from './release-support.mjs';

export const PRIVATE_SCHEMA = 'heluo-private-release/1';
export const PRIVATE_METADATA_FILE = 'heluo-private-release.json';
export const TOOL_NAME = 'heluo-forge-release-tools';
export const TOOL_VERSION = '1.0.0';
export const SUPPORTED_PLATFORMS = Object.freeze(['windows-x64', 'windows-arm64', 'linux-x64', 'linux-arm64', 'macos-x64', 'macos-arm64']);
export const IAM_VALIDATOR_MODULES = Object.freeze(['config.mjs', 'model-options.mjs', 'http-url.mjs', 'errors.mjs', 'header-contract.mjs']);
export const GITEE_VALIDATOR_MODULES = Object.freeze(['runtime-config.mjs', 'entry-form.mjs']);
/**
 * Source files the maker loads from outside `scripts/`: the validators it runs and
 * the release configuration declaration it reads. The standalone release toolchain
 * must carry all of them, and the public artifacts pair their bundled validators
 * with these copies.
 */
export const RELEASE_SUPPORT_FILES = Object.freeze([
  // IAM 校验器实现在零 DSH 共享内核里；forge-core-iam 只保留再导出壳。
  ...IAM_VALIDATOR_MODULES.map((name) => `packages/iam-core/src/${name}`),
  ...GITEE_VALIDATOR_MODULES.map((name) => `packages/forge-plugin-gitee/src/${name}`),
  'services/forge-desktop/enterprise-config.mjs',
]);
export { NACOS_ENV_MAP, NACOS_RUNTIME_FILE } from './nacos-release.mjs';

const COREMAIL_ROW = { id: 'heluo-coremail', name: '@heluo/forge-enterprise-bundle' };
const COREMAIL_ENTRY = './src/coremail-entry.mjs';
const COREMAIL_MODULE = './src/coremail.mjs';
const COREMAIL_MODULE_FILES = {
  'coremail-trust.mjs': './coremail-trust.mjs',
  'src/coremail.mjs': './coremail-host/coremail.mjs',
  'src/coremail-installation.mjs': './coremail-host/coremail-installation.mjs',
  'src/coremail-client.js': './coremail-host/client.js',
  'src/coremail-archive.mjs': './bundle-archive.mjs',
};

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

const fieldMapOf = (declarations) => Object.freeze(Object.fromEntries(
  Object.entries(declarations).filter(([, entry]) => entry.field !== undefined).map(([key, entry]) => [key, entry.field]),
));
/** The redacted, verified Coremail inputs shared by confirmation and the private artifact. */
export function coremailReleaseOf(input) {
  if (input === undefined) return undefined;
  const { releaseLockSha256, target, closureSha256, enterpriseProfileSha256,
    enterpriseProfileContentSha256, recipientPolicySha256 } = input ?? {};
  if (![releaseLockSha256, closureSha256, enterpriseProfileSha256, enterpriseProfileContentSha256, recipientPolicySha256]
    .every((digest) => typeof digest === 'string' && SHA256.test(digest))
    || target === 'windows-arm64'
    || !(SUPPORTED_PLATFORMS.includes(target) || target === 'windows-arm64-employee-web')) {
    fail('COREMAIL_BUILD_INVALID', 'Coremail confirmation requires the verified release lock, target, closure, profile and recipient policy');
  }
  return { releaseLockSha256, target, closureSha256, enterpriseProfileSha256,
    enterpriseProfileContentSha256, recipientPolicySha256 };
}

/**
 * Enterprise `.env` keys -> IAM patch config keys, derived from the release
 * configuration declaration (`services/forge-desktop/enterprise-config.mjs`).
 *
 * The table is the schema: an unknown `HELUO_` key is an error, not something
 * silently ignored, because a typo would otherwise ship a bundle that looks
 * configured but runs with public-auth defaults.
 */
export const IAM_ENV_MAP = fieldMapOf(IAM_DECLARATIONS);

export const GITEE_ENV_MAP = fieldMapOf(GITEE_DECLARATIONS);

/** Secret-bearing names are recognized so the maker can refuse them explicitly. */
export const SECRET_ENV_KEYS = Object.freeze(Object.keys(IAM_DECLARATIONS).filter((key) => IAM_DECLARATIONS[key].sensitivity === 'secret'));

const ALL_KEYS = new Set([
  ...Object.keys(IAM_ENV_MAP), ...Object.keys(GITEE_ENV_MAP), ...Object.keys(NACOS_ENV_MAP), ...SECRET_ENV_KEYS,
  // Read from the same configuration file by the employee build, for the package's unified
  // configuration file and its secrets manifest.
  ...DESKTOP_RELEASE_KEYS, ...NETWORK_ZONE_CONFIG_KEYS, ...XIAOYUAN_CONFIG_KEYS, ...DELIVERED_SECRET_KEYS,
]);
// A key the file parser accepts but this maker writes nowhere belongs to another build step.
const MAKER_KEYS = new Set([...Object.keys(IAM_ENV_MAP), ...Object.keys(GITEE_ENV_MAP), ...Object.keys(NACOS_ENV_MAP), ...SECRET_ENV_KEYS]);
const INTEGER_KEYS = new Set(
  [IAM_DECLARATIONS, GITEE_DECLARATIONS].flatMap((declarations) => Object.keys(declarations).filter((key) => declarations[key].kind === 'integer')),
);
const BOOLEAN_KEYS = new Set(Object.keys(IAM_DECLARATIONS).filter((key) => IAM_DECLARATIONS[key].kind === 'boolean'));
const PROFILE_FIELD_KEYS = new Set(['workNo', 'name', 'email']);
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

export const DISCOVERY_TIMEOUT_MS = 15_000;

/**
 * Fetch the IAM Discovery document and check that the enterprise config the
 * maker is about to bake into the private bundle is internally consistent.
 *
 * The discovery document is the issuer source for this mode: the bundle carries
 * no pinned `issuer`, and `packages/forge-core-iam/src/oidc.mjs` adopts
 * `document.issuer` at runtime. The maker therefore validates that the document
 * declares an allowed issuer (the runtime still needs one) but does not compare
 * it with a second configured value. Enterprise environments proved that a
 * pinned issuer which disagrees with the document breaks login with
 * `IAM_DISCOVERY_ISSUER_MISMATCH`, so `buildConfig` refuses both fields
 * together rather than letting the maker ship that contradiction.
 *
 * The result is redacted on purpose (issue #254 item 10). It is printed into
 * terminals, assistant context and `private-release.json`, so it carries no
 * issuer and no endpoint value: only whether the check ran, which configured
 * fields matched, and where revocation came from (`configured` / `discovered` /
 * `missing`).
 */
export async function verifyDiscovery(iam, { fetchImpl = globalThis.fetch, timeoutMs = DISCOVERY_TIMEOUT_MS } = {}) {
  if (typeof iam.discoveryUrl !== 'string' || iam.discoveryUrl.trim() === '') {
    return { checked: false, reason: 'no-discovery-url' };
  }
  if (typeof fetchImpl !== 'function') {
    fail('DISCOVERY_UNAVAILABLE', 'this Node.js runtime has no fetch; upgrade Node.js or pass --skip-discovery-check');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  try {
    response = await fetchImpl(iam.discoveryUrl, {
      headers: { accept: 'application/json' },
      redirect: 'error',
      signal: controller.signal,
    });
  } catch (error) {
    const safeCodes = new Set([
      'ECONNREFUSED', 'ECONNRESET', 'ECONNABORTED', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT',
      'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET',
      'CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID', 'DEPTH_ZERO_SELF_SIGNED_CERT',
      'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'ERR_TLS_CERT_ALTNAME_INVALID',
    ]);
    const code = error?.cause?.code;
    const reason = error?.name === 'AbortError' ? 'timed out' : (safeCodes.has(code) ? code : 'network request failed');
    fail('DISCOVERY_UNREACHABLE', `discovery request failed: ${reason}`);
  } finally {
    clearTimeout(timer);
  }
  if (!response.ok) fail('DISCOVERY_HTTP', `discovery endpoint returned HTTP ${response.status}`);
  let document;
  try {
    document = await response.json();
  } catch {
    fail('DISCOVERY_INVALID', 'discovery response is not valid JSON');
  }
  if (typeof document?.issuer !== 'string' || document.issuer.trim() === '') {
    fail('DISCOVERY_INVALID', 'discovery document has no issuer');
  }
  if (!isHttpUrl(document.issuer, { allowInsecureHttp: iam.allowInsecureHttp === true })) {
    fail('DISCOVERY_INVALID', 'discovery issuer is not an allowed URL');
  }
  const matched = [];
  const endpoints = {};
  for (const key of ['authorization_endpoint', 'token_endpoint', 'jwks_uri']) {
    const value = document[key];
    if (typeof value !== 'string' || value.trim() === '') fail('DISCOVERY_INVALID', `discovery document has no ${key}`);
    if (!isHttpUrl(value, { allowInsecureHttp: iam.allowInsecureHttp === true })) {
      fail('DISCOVERY_INVALID', `${key} is not an allowed URL`);
    }
    endpoints[key] = value;
  }
  const mapping = { authorizationEndpoint: 'authorization_endpoint', tokenEndpoint: 'token_endpoint', jwksUri: 'jwks_uri' };
  for (const [field, key] of Object.entries(mapping)) {
    if (typeof iam[field] !== 'string') continue;
    if (iam[field] !== endpoints[key]) fail('DISCOVERY_ENDPOINT_MISMATCH', `configured ${field} does not match discovery ${key}`);
    matched.push(field);
  }
  for (const [field, key] of Object.entries({ revocationEndpoint: 'revocation_endpoint', endSessionEndpoint: 'end_session_endpoint', userInfoEndpoint: 'userinfo_endpoint' })) {
    if (!iam[field] && document[key] && !isHttpUrl(document[key], { allowInsecureHttp: iam.allowInsecureHttp === true })) {
      fail('DISCOVERY_INVALID', `${key} is not an allowed URL`);
    }
  }
  const revocationEndpoint = iam.revocationEndpoint ? 'configured' : (document.revocation_endpoint ? 'discovered' : 'missing');
  return { checked: true, matched, revocationEndpoint };
}

/**
 * Parse one `.env` file strictly. No `export`, no escapes, no continuation lines.
 *
 * Secret-bearing keys stay refused by default. `allowSecret` is the explicit,
 * per-run opt-in (`release-delivery --embed-client-secret`) that lets the maker
 * carry one client secret into the delivery directory for the installer to
 * provision into the target credential store.
 */
export function parseEnvConfig(text, { allowSecret = false } = {}) {
  if (typeof text !== 'string') fail('CONFIG_INVALID', 'configuration must be text');
  const entries = [];
  const seen = new Set();
  for (const [index, raw] of text.split('\n').entries()) {
    const line = raw.replace(/\r$/u, '');
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    if (/^export\s/u.test(trimmed)) {
      fail('CONFIG_INVALID', `.env line ${index + 1}: "export" is not accepted; write KEY=VALUE so the file is parsed as data`);
    }
    const equals = trimmed.indexOf('=');
    if (equals <= 0) fail('CONFIG_INVALID', `.env line ${index + 1}: expected KEY=VALUE`);
    const key = trimmed.slice(0, equals).trim();
    let value = trimmed.slice(equals + 1).trim();
    if (!/^[A-Z][A-Z0-9_]*$/u.test(key)) fail('CONFIG_INVALID', `.env line ${index + 1}: invalid key name`);
    if (seen.has(key)) fail('CONFIG_INVALID', `.env line ${index + 1}: duplicate key "${key}"`);
    seen.add(key);
    if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
      value = value.slice(1, -1);
    }
    if (value.includes('$(') || value.includes('${') || value.includes('`')) {
      fail('CONFIG_INVALID', `.env line ${index + 1}: command/expansion syntax is not accepted in "${key}"`);
    }
    if (value.includes('\0')) fail('CONFIG_INVALID', `.env line ${index + 1}: NUL byte in "${key}"`);
    entries.push({ key, value, line: index + 1 });
  }
  if (entries.length === 0) fail('CONFIG_EMPTY', 'configuration contains no KEY=VALUE entries');
  for (const entry of entries) {
    if (!ALL_KEYS.has(entry.key)) {
      fail('CONFIG_UNKNOWN_KEY', `.env line ${entry.line}: unknown key "${entry.key}" (refusing to guess where it belongs)`);
    }
    if (SECRET_ENV_KEYS.includes(entry.key) && !allowSecret) {
      fail(
        'BUNDLE_SECRET_EMBED_UNSUPPORTED',
        `${entry.key} requires an explicit embed request (release-delivery --embed-client-secret). Without it, provision the client's secret separately in the target credential store.`,
      );
    }
  }
  return entries;
}

function isHttpUrl(value, { allowInsecureHttp = false } = {}) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.username !== '' || url.password !== '' || url.hash !== '' || url.search !== '') return false;
  if (url.protocol === 'https:') return true;
  return url.protocol === 'http:' && allowInsecureHttp;
}

/**
 * Mirror of the plugin's `redirectPath` rules. The value becomes both the
 * callback path and part of the redirect URI the IAM server registers, so a
 * shape the plugin rejects must never reach a private bundle.
 */
function redirectPathProblem(value) {
  if (typeof value !== 'string' || !value.startsWith('/')) return 'HELUO_IAM_REDIRECT_PATH must start with /';
  let parsed;
  try {
    parsed = new URL(value, 'https://callback.invalid');
  } catch {
    return 'HELUO_IAM_REDIRECT_PATH must be an absolute path without query or fragment';
  }
  if (parsed.pathname !== value || parsed.search !== '' || parsed.hash !== '') {
    return 'HELUO_IAM_REDIRECT_PATH must be an absolute path without query or fragment';
  }
  if (value !== '/' && value.endsWith('/')) return 'HELUO_IAM_REDIRECT_PATH must not end with /';
  if (value === '/') return 'HELUO_IAM_REDIRECT_PATH must not be the site root';
  if (value === '/api/forge-iam' || value.startsWith('/api/forge-iam/')) return 'HELUO_IAM_REDIRECT_PATH must not overlap /api/forge-iam';
  return null;
}

/**
 * Convert parsed entries into plugin config objects, applying the same
 * constraints the plugins apply at load time. The maker validates *before*
 * writing, so an invalid private bundle never reaches a delivery directory.
 */
export function buildConfig(entries) {
  const byKey = new Map(entries.map((entry) => [entry.key, entry.value]));
  const allowInsecureHttp = byKey.get('HELUO_IAM_ALLOW_INSECURE_HTTP') === 'true';
  // The client secret never joins `iam`, so it cannot reach the patch layer: the
  // Host plugin refuses an inline secret. It is carried beside the configuration
  // and only the installer writes it into the target credential store.
  const secretKeys = entries.filter((entry) => SECRET_ENV_KEYS.includes(entry.key));
  let clientSecret;
  const iam = {};
  const gitee = {};
  const nacos = {};
  const problems = [];
  const put = (target, key, value) => {
    if (value !== undefined && value !== '') target[key] = value;
  };
  for (const [envKey, field] of Object.entries(IAM_ENV_MAP)) {
    const raw = byKey.get(envKey);
    if (raw === undefined) continue;
    if (INTEGER_KEYS.has(envKey)) {
      if (!/^\d+$/u.test(raw)) problems.push(`${envKey} must be a non-negative integer`);
      else put(iam, field, Number(raw));
      continue;
    }
    if (BOOLEAN_KEYS.has(envKey)) {
      if (raw !== 'true' && raw !== 'false') problems.push(`${envKey} must be true or false`);
      else put(iam, field, raw === 'true');
      continue;
    }
    if (envKey === 'HELUO_IAM_SCOPES') {
      const scopes = raw.split(/[,\s]+/u).filter(Boolean);
      // The plugin refuses a scope list without `openid` (the flow verifies an
      // ID token), so shipping one would make the IAM capability fail to load.
      if (scopes.length === 0) problems.push('HELUO_IAM_SCOPES must list at least one scope');
      else if (!scopes.includes('openid')) problems.push('HELUO_IAM_SCOPES must include openid');
      else put(iam, field, scopes);
      continue;
    }
    if (envKey === 'HELUO_IAM_PROFILE_FIELDS') {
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
          problems.push('HELUO_IAM_PROFILE_FIELDS must use key=claim pairs (workNo=...,name=...,email=...)');
          break;
        }
        const key = pair.slice(0, at);
        const claim = pair.slice(at + 1);
        if (!PROFILE_FIELD_KEYS.has(key)) {
          problems.push(`HELUO_IAM_PROFILE_FIELDS key ${key} must be workNo, name or email`);
          break;
        }
        if (Object.hasOwn(mapping, key)) {
          problems.push(`HELUO_IAM_PROFILE_FIELDS lists ${key} more than once`);
          break;
        }
        if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/u.test(claim)) {
          problems.push(`HELUO_IAM_PROFILE_FIELDS claim ${claim} must be a claim-name token`);
          break;
        }
        mapping[key] = claim;
      }
      if (pairs.length === 0) problems.push('HELUO_IAM_PROFILE_FIELDS must map at least one key');
      else if (Object.keys(mapping).length === pairs.length) put(iam, field, mapping);
      continue;
    }

    if (envKey === 'HELUO_IAM_MANAGED_MODELS_BASE_URL') {
      if (!isHttpUrl(raw, { allowInsecureHttp })) problems.push(`${envKey} must be an https URL, or http with HELUO_IAM_ALLOW_INSECURE_HTTP=true`);
      else iam.managedModels = { baseURL: raw.replace(/\/+$/u, '') };
      continue;
    }
    put(iam, field, raw);
  }
  // The Gitee plugin's own validator decides: a value it refuses at load time is
  // refused here, under the key's name, with the plugin's reason. The maker bakes
  // these values into `cordis.patch.yml`, and it used to keep a mirror of the
  // rules that could disagree with the plugin.
  const giteeCandidate = {};
  for (const [envKey, field] of Object.entries(GITEE_ENV_MAP)) {
    const raw = byKey.get(envKey);
    if (raw === undefined) continue;
    giteeCandidate[field] = GITEE_DECLARATIONS[envKey].kind === 'list' ? raw.split(/[,\s]+/u).filter(Boolean) : raw;
  }
  const verifiedGitee = validateGiteeConfig(giteeCandidate);
  if (verifiedGitee.issues) {
    for (const { message, path } of verifiedGitee.issues) {
      const envKey = Object.keys(GITEE_ENV_MAP).find((key) => GITEE_ENV_MAP[key] === path?.[0]);
      problems.push(`${envKey ?? 'HELUO_GITEE configuration'} is rejected by the Gitee plugin: ${message}`);
    }
  } else {
    Object.assign(gitee, verifiedGitee.value);
  }

  Object.assign(nacos, parseNacosConfig(byKey, problems));
  if (secretKeys.length > 1) {
    problems.push('set only one of HELUO_IAM_CLIENT_SECRET and HELUO_IAM_CLIENT_SECRET_FILE');
  } else if (secretKeys.length === 1) {
    const [entry] = secretKeys;
    let value = entry.value;
    if (entry.key === 'HELUO_IAM_CLIENT_SECRET_FILE') {
      const path = resolve(value);
      try {
        value = readFileSync(path, 'utf8').replace(/\r?\n$/u, '');
      } catch {
        problems.push('HELUO_IAM_CLIENT_SECRET_FILE must point at a readable file');
        value = '';
      }
    }
    if (value === '') problems.push(`${entry.key} must contain the client secret`);
    else if (value.includes('\0')) problems.push(`${entry.key} must not contain a NUL byte`);
    else clientSecret = value;
  }

  // No default on purpose: a missing mode used to build a public-auth bundle in silence.
  const mode = iam.authMode;
  if (mode === undefined) problems.push('HELUO_IAM_AUTH_MODE is required: public or confidential');
  else if (!['public', 'confidential'].includes(mode)) problems.push('HELUO_IAM_AUTH_MODE must be public or confidential');
  // A public deployment now states its mode explicitly. The patch carries no
  // authMode line for it, exactly as before the key became required: public is
  // the plugin's own default.
  if (mode === 'public') delete iam.authMode;
  if (mode === 'public') {
    if (iam.clientAuthMethod !== undefined && iam.clientAuthMethod !== 'none') problems.push('public authentication only permits clientAuthMethod=none');
    if (iam.clientSecretRef !== undefined) problems.push('public authentication must not contain HELUO_IAM_CLIENT_SECRET_REF');
  } else if (mode === 'confidential') {
    if (!['client_secret_basic', 'client_secret_post'].includes(iam.clientAuthMethod)) problems.push('confidential authentication requires HELUO_IAM_CLIENT_AUTH_METHOD=client_secret_basic|client_secret_post');
    if (iam.clientSecretRef === undefined) problems.push('confidential authentication requires HELUO_IAM_CLIENT_SECRET_REF');
  }
  if (clientSecret !== undefined && mode !== 'confidential') {
    problems.push('HELUO_IAM_CLIENT_SECRET(_FILE) is only valid with HELUO_IAM_AUTH_MODE=confidential');
  }
  for (const field of ['issuer', 'discoveryUrl', 'authorizationEndpoint', 'tokenEndpoint', 'jwksUri', 'revocationEndpoint', 'endSessionEndpoint', 'userInfoEndpoint', 'gatewayConsoleUrl']) {
    const value = iam[field];
    if (value === undefined) continue;
    // The declaration names the key; deriving it from the field spelled userInfoEndpoint wrong.
    const envKey = Object.keys(IAM_ENV_MAP).find((key) => IAM_ENV_MAP[key] === field);
    if (!isHttpUrl(value, { allowInsecureHttp })) problems.push(`${envKey} must be an https URL (or http with HELUO_IAM_ALLOW_INSECURE_HTTP=true) without userinfo/query/hash`);
  }
  if (iam.gatewayResource !== undefined && (typeof iam.gatewayResource !== 'string' || iam.gatewayResource.trim() === '')) problems.push('HELUO_IAM_GATEWAY_RESOURCE must be a non-empty string');
  if (iam.redirectPath !== undefined) {
    const problem = redirectPathProblem(iam.redirectPath);
    if (problem !== null) problems.push(problem);
  }
  // Discovery supplies the issuer at runtime; carrying a second pinned issuer
  // creates the contradiction that broke enterprise login. Explicit-endpoint
  // mode has no discovery document, so there the issuer stays mandatory.
  if (iam.issuer !== undefined && iam.discoveryUrl !== undefined) {
    problems.push('HELUO_IAM_ISSUER must not be set together with HELUO_IAM_DISCOVERY_URL: the discovery document supplies the issuer, and a second pinned issuer breaks login when the values differ');
  }
  if (iam.discoveryUrl === undefined && (typeof iam.issuer !== 'string' || iam.issuer.trim() === '')) {
    problems.push('HELUO_IAM_ISSUER is required when HELUO_IAM_DISCOVERY_URL is not set: explicit endpoints need the trusted issuer');
  }
  if (iam.callbackAddress !== undefined && !CALLBACK_ADDRESSES.has(iam.callbackAddress)) {
    problems.push('HELUO_IAM_CALLBACK_ADDRESS must be auto, 127.0.0.1 or ::1 (localhost and [::1] are not accepted)');
  }
  // 0 asks the plugin for an OS-assigned loopback port, which is the production
  // form: IAM registers the `http://127.0.0.1:` prefix and accepts any port. A
  // pinned port is only for an authorisation server that demands an exact
  // registered URI, so the maker must accept both and keep the plugin's floor.
  if (iam.callbackPort !== undefined && iam.callbackPort !== 0 && (iam.callbackPort < 1024 || iam.callbackPort > 65535)) {
    problems.push('HELUO_IAM_CALLBACK_PORT must be 0 (OS-assigned) or between 1024 and 65535');
  }
  if (iam.managedModels !== undefined && (typeof iam.defaultProvider !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/u.test(iam.defaultProvider))) {
    problems.push('HELUO_IAM_DEFAULT_PROVIDER must be an exact route ID when managed models are configured');
  }
  // Run the actual IAM schema shipped with this toolchain; do not mirror its
  // evolving scopes, callback and managed-model constraints in a second schema.
  // Report only known field names, never issue messages that may contain values.
  // A key declared as required has no default: a blank or missing value is refused
  // by name instead of producing a bundle that quietly runs without it.
  for (const declarations of [IAM_DECLARATIONS, GITEE_DECLARATIONS]) {
    for (const [key, entry] of Object.entries(declarations)) {
      if (entry.required === true && byKey.get(key) === undefined) problems.push(`${key} is required`);
    }
  }
  const runtime = validateConfig(iam);
  if (runtime.issues) {
    const fields = new Set(runtime.issues.map((item) => item.path?.[0]).filter((field) => Object.values(IAM_ENV_MAP).includes(field)));
    problems.push(`IAM runtime validation rejected ${fields.size > 0 ? [...fields].sort().join(', ') : 'configuration'}`);
  }
  // The file parser also accepts the desktop keys, which only the employee build
  // reads. Here they would be dropped without a word, so they are refused by name.
  for (const entry of entries) {
    if (!MAKER_KEYS.has(entry.key)) problems.push(`${entry.key} is not written by this build step; only the employee package build reads it`);
  }
  if (problems.length > 0) fail('CONFIG_INVALID', `configuration is invalid:\n- ${problems.join('\n- ')}`);
  if (!isLoginConfigured(iam)) {
    fail('CONFIG_INVALID', 'configuration is invalid:\n- IAM login is incomplete: set HELUO_IAM_DISCOVERY_URL (preferred) or HELUO_IAM_ISSUER plus HELUO_IAM_AUTHORIZATION_ENDPOINT, HELUO_IAM_TOKEN_ENDPOINT and HELUO_IAM_JWKS_URI');
  }

  const config = freezeConfig({
    iam,
    gitee,
    nacos,
    keys: [
      ...Object.keys(iam).map((key) => `iam.${key}`),
      ...Object.keys(gitee).map((key) => `gitee.${key}`),
      ...Object.keys(nacos).map((key) => `nacos.${key}`),
    ].sort(),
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

function requireValidatedConfig(config) {
  if (!validatedConfigs.has(config)) fail('CONFIG_INVALID', 'configuration snapshot must come from buildConfig');
  return config;
}

/** Use the validated configuration from the caller or read it once from the file. */
export function resolveBundleConfig({ config, configPath, allowSecret = false }) {
  if (config !== undefined) return requireValidatedConfig(config);
  return buildConfig(parseEnvConfig(readConfigFile(resolve(configPath)), { allowSecret }));
}

/** Explicit field check retained for callers validating deployment input alone. */
export function assertNacosReleaseConfig(config) {
  assertNacosConfig(config, fail);
}

/** Same plugin-specific gate for previews, CLI confirmation and final writes. */
export function preflightNacosRelease(entries, config, options = {}) {
  const installed = skillsPatchEntry(entries) !== undefined;
  return checkNacosRelease(entries, config, { ...options, installed, fail });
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

function insertBlockRows({ lines }, block) {
  if (/^\s*- insert:\s*(?:#.*)?$/u.test(lines[block.start])) {
    return parsePatchBlocks(lines.slice(block.start + 1, block.end).join('\n'));
  }
}

export function skillsPatchEntry(entries) {
  const matches = [];
  for (const entry of declaredPatchEntriesOf(entries)) {
    const text = entry.content.toString('utf8');
    const parsed = parsePatchBlocks(text);
    for (const block of parsed.blocks) {
      const inserted = insertBlockRows(parsed, block);
      const insertion = inserted !== undefined;
      const rows = inserted ?? { lines: parsed.lines, blocks: [block] };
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
    const parsed = parsePatchBlocks(text);
    const isCoremail = (row) => row.id === COREMAIL_ROW.id || row.name === `${COREMAIL_ROW.name}/coremail`;
    if (parsed.blocks.some((block) => isCoremail(block) || insertBlockRows(parsed, block)?.blocks.some(isCoremail))) {
      problems.push(`public bundle cannot declare the "${COREMAIL_ROW.id}" activation row`);
    }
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
// meaning but may differ between a standalone toolchain and its public bundle.
function normalizeValidatorNewlines(content) {
  return Buffer.from(content.toString('latin1').replace(/\r\n/gu, '\n'), 'latin1');
}

/**
 * Bind the maker's validation code to the runtime inside the public artifact: the
 * maker refuses what the shipped plugin would refuse at load time, so the two must
 * be the same bytes.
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
      fail(code, `${label} ${name} is unavailable; use the toolchain paired with the public release`);
    }
    if (!entry?.content || (!expected.equals(entry.content)
      && !normalizeValidatorNewlines(expected).equals(normalizeValidatorNewlines(entry.content)))) {
      fail(code, `${label} ${name} differs from the public bundle; use the toolchain paired with the public release`);
    }
  }
}

/** Bind the maker's IAM validation code to the runtime inside the public artifact. */
export function assertIamValidatorMatches(entries, { toolRoot } = {}) {
  assertValidatorMatches(entries, {
    toolRoot, packageName: 'iam-core', modules: IAM_VALIDATOR_MODULES, code: 'IAM_VALIDATOR_MISMATCH', label: 'IAM runtime validator',
  });
}

/** The same binding for the Gitee validator the maker runs directly. */
export function assertGiteeValidatorMatches(entries, { toolRoot } = {}) {
  assertValidatorMatches(entries, {
    toolRoot, packageName: 'forge-plugin-gitee', modules: GITEE_VALIDATOR_MODULES, code: 'GITEE_VALIDATOR_MISMATCH', label: 'Gitee runtime validator',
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
 * row, as the standalone maker does. `unified-file` is the employee build: the values
 * travel in the package's unified configuration file (CORP-DSH-ARCH-009 §7.1) and the
 * row only names that file as the carrier, which makes it required where the plugin loads.
 */
export const IAM_CONFIG_CARRIERS = Object.freeze(['patch', 'unified-file']);

/**
 * Build the private tarball bytes from public entries.
 *
 * @param {{entries: Array<{path: string, content: Buffer, mode: string}>, version: string,
 *   config: ReturnType<typeof buildConfig>, baseSha256: string, requireVersionChange?: boolean,
 *   iamConfigCarrier?: 'patch' | 'unified-file', coremail?: ReturnType<typeof coremailReleaseOf>}} input
 */
export function buildPrivateTarball({ entries, version, config, baseSha256, requireVersionChange = true, iamConfigCarrier = 'patch', coremail }) {
  requireValidatedConfig(config);
  if (!IAM_CONFIG_CARRIERS.includes(iamConfigCarrier)) {
    fail('CONFIG_INVALID', `unknown IAM configuration carrier "${String(iamConfigCarrier)}"`);
  }
  const coremailRelease = coremailReleaseOf(coremail);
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
  if (root.exports?.['./coremail'] !== undefined
      || entries.some(({ path }) => path === COREMAIL_ENTRY.slice(2) || Object.hasOwn(COREMAIL_MODULE_FILES, path))) {
    fail('PUBLIC_TARBALL_INVALID', 'public tarball already ships private Coremail modules');
  }
  if (coremailRelease && (!entries.some(({ path }) => path === 'src/managed-activation.mjs')
      || root.name !== '@heluo/forge-enterprise-bundle' || root.exports?.['./client'] !== undefined || root.dsh?.client !== undefined)) {
    fail('PUBLIC_TARBALL_INVALID', 'the Coremail module requires the Forge enterprise bundle');
  }

  // With the file as the carrier the row carries no value at all: the tarball keeps
  // the public, configuration-neutral patch layer and only says where to read.
  const iamRowConfig = iamConfigCarrier === 'unified-file' ? { configFrom: iamConfigCarrier } : runtimeIamConfig(config);
  // Which layer owns which row is a bundle decision, not this tool's: find the
  // row in whichever patch carries it and rewrite there.
  const ownerOf = (id) => patchEntries.find((entry) => insertedIds(entry.content.toString('utf8')).has(id));
  const iamOwner = ownerOf('heluo-iam');
  const giteeOwner = ownerOf('heluo-gitee');
  const skillsOwner = skillsPatchEntry(entries);
  const hasGiteeConfig = Object.keys(config.gitee ?? {}).length > 0;
  // Gitee values were validated with this toolchain's copy of the plugin validator.
  if (hasGiteeConfig) assertGiteeValidatorMatches(entries);
  const hasNacosConfig = Object.keys(config.nacos ?? {}).length > 0;
  const nacosRelease = preflightNacosRelease(entries, config);
  if (iamOwner === undefined || (hasGiteeConfig && giteeOwner === undefined)) {
    fail(
      'PUBLIC_TARBALL_INVALID',
      iamOwner === undefined
        ? 'public tarball does not declare the IAM insert row'
        : 'public tarball does not declare the Gitee insert row required by Gitee configuration',
    );
  }
  const injectedPatches = new Map();
  const rewrittenLayers = new Map();
  for (const entry of patchEntries) {
    const original = entry.content.toString('utf8');
    let patch = original;
    if (entry === iamOwner) patch = injectPatchConfig(patch, 'heluo-iam', iamRowConfig);
    if (giteeOwner !== undefined && entry === giteeOwner && hasGiteeConfig) {
      patch = injectPatchConfig(patch, 'heluo-gitee', config.gitee);
    }
    if (skillsOwner !== undefined && entry === skillsOwner && hasNacosConfig) {
      patch = injectPatchConfig(patch, 'heluo-skills-manager', { nacos: config.nacos });
    }
    injectedPatches.set(entry.path, patch);
    // 只有真的被改写的层才进产物与 change 元数据：没改的层重写一遍只会让审计噪声变大。
    if (patch !== original) rewrittenLayers.set(entry.path, patch);
  }
  // `patch` keeps the historical meaning for callers that inspect one file: the
  // layer that carries the IAM row.
  const patch = injectedPatches.get(iamOwner.path);
  const manifest = { ...root, version };
  if (coremailRelease) {
    // DSH discovers the browser bundle from an active package-root Loader entry.
    manifest.main = COREMAIL_ENTRY;
    manifest.exports = { ...root.exports, '.': COREMAIL_ENTRY, './coremail': COREMAIL_MODULE, './client': './src/coremail-client.js' };
    if (Array.isArray(root.files)) manifest.files = [...root.files, 'coremail-trust.mjs'];
    manifest.dsh = { ...root.dsh, client: { platform: 'web', immediately: true,
      inject: ['modules', 'uiSession', 'slots', 'locale'], external: ['react'] } };
  }
  // The manifest is generated after the version bump, so its member map must
  // match the rewritten package.json rather than the public base version.
  const releaseMembers = { ...members, [root.name]: version };
  const metadata = {
    schema: PRIVATE_SCHEMA,
    entry: { name: root.name, version },
    base: { version: root.version, tarballSha256: baseSha256 },
    tool: { name: TOOL_NAME, version: TOOL_VERSION },
    config: { keys: config.keys, secretEmbedded: nacosRelease.secretEmbedded || config.secret !== undefined, clientSecretEmbedded: config.secret !== undefined, embeddedSecrets: nacosRelease.embeddedSecrets },
    ...(coremailRelease ? { coremail: coremailRelease } : {}),
  };

  const replaced = new Map([
    ['package.json', Buffer.from(stableJson(manifest), 'utf8')],
    ...[...rewrittenLayers].map(([path, text]) => [path, Buffer.from(text, 'utf8')]),
    [PRIVATE_METADATA_FILE, Buffer.from(stableJson(metadata), 'utf8')],
  ]);
  if (coremailRelease) {
    replaced.set(COREMAIL_ENTRY.slice(2), Buffer.from(`import { apply as mountEnterpriseBase } from './index.mjs';
import * as coremail from './coremail.mjs';

export * from './index.mjs';

export function apply(ctx) {
  mountEnterpriseBase(ctx);
  ctx.plugin({ ...coremail, inject: ['forgeEnterpriseBase', ...coremail.inject] });
}
`));
    for (const [path, source] of Object.entries(COREMAIL_MODULE_FILES)) {
      replaced.set(path, readFileSync(new URL(source, import.meta.url)));
    }
  }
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
 * @param {{publicPath: string, expectedSha256: string, configPath?: string,
 *   config?: ReturnType<typeof buildConfig>, version: string,
 *   output: string, repoRoot?: string, requireVersionChange?: boolean,
 *   iamConfigCarrier?: 'patch' | 'unified-file', coremail?: ReturnType<typeof coremailReleaseOf>}} input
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
  // The CLI passes the validated configuration used for Discovery and confirmation.
  const config = resolveBundleConfig(input);
  const privateEntries = readBundleEntries(publicBytes, { withContent: true });
  const built = buildPrivateTarball({
    entries: privateEntries,
    version: input.version,
    config,
    baseSha256: expected,
    requireVersionChange: input.requireVersionChange ?? true,
    iamConfigCarrier: input.iamConfigCarrier ?? 'patch',
    coremail: input.coremail,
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
    ...(built.metadata.coremail ? { coremail: built.metadata.coremail } : {}),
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
    ...(built.metadata.coremail ? { coremail: built.metadata.coremail } : {}),
    manifest: join(output, 'bundle-manifest.json'),
    release: join(output, 'private-release.json'),
    verified: true,
  };
}

/** Plan digest binds confirmation to the actual inputs without exposing values. */
export function planDigest({ publicSha256, version, config, platforms, coremail }) {
  const coremailRelease = coremailReleaseOf(coremail);
  const canonical = JSON.stringify({
    publicSha256,
    version,
    config,
    platforms: [...platforms].sort(),
    ...(coremailRelease ? { coremail: coremailRelease } : {}),
  });
  return sha256(Buffer.from(canonical, 'utf8'));
}

export function safeConfigSummary(config) {
  return { keys: config.keys, values: undefined };
}

/** Used by tests and by the CLI's "public input" preflight. */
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
