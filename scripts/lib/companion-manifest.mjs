/**
 * Companion manifests: the packages a bundle needs installed beside it.
 *
 * A DeepSeek Harness bundle can declare other bundles in its patch, but it
 * cannot declare an install-time dependency: the profile's `dsh.profile.bundles`
 * list is the only source of what gets mounted, and the same package cannot be
 * mounted from two active Loader sources. So a bundle that needs a third-party
 * package installed (the engineering suite and Teamflow) ships a companion
 * manifest *beside* its own tarball. The employee package builder writes it and
 * the managed installer reads it inside the same install transaction.
 *
 * The contract is deliberately separate from `bundle-manifest.mjs`: one bundle
 * manifest describes exactly one tarball, while a companion manifest lists an
 * arbitrary number of other tarballs, each pinned by digest.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const COMPANION_FORMAT_VERSION = 1;
export const COMPANION_MANIFEST_FILE = 'companions.json';
export const COMPANION_DIRECTORY = 'companions';

const SHA256 = /^[0-9a-f]{64}$/u;
const PLAIN_NAME = /^[^/\\\r\n]+$/u;
// npm package names and exact published versions only: a tag such as `latest`
// would install a moving target, and the manifest must pin bytes for one build.
const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u;
const VERSION = /^[0-9][0-9A-Za-z.+_-]*$/u;
// Only these packages ship as companions. Everything under `@heluo/` is the
// workspace bundle family: it travels with the enterprise or engineering
// tarball (bundledDependencies) and must never be fetched as a separate file.
const DECLARATION_FIELDS = new Set(['name', 'version', 'required']);
const WORKSPACE_SCOPES = ['@heluo/'];
const WORKSPACE_ENTRIES = ['@heluo/forge-enterprise', '@heluo/forge-enterprise-bundle', '@heluo/forge-engineering', '@heluo/forge-engineering-bundle'];

const fail = (message) => { throw new Error(`companion manifest: ${message}`); };

function requireText(value, field) {
  if (typeof value !== 'string' || value === '') fail(`${field} must be a non-empty string`);
  return value;
}

function requireDigest(value, field) {
  if (typeof value !== 'string' || !SHA256.test(value)) fail(`${field} must be a lowercase sha256 hex digest`);
  return value;
}

function requireCount(value, field) {
  if (!Number.isInteger(value) || value < 0) fail(`${field} must be a non-negative integer`);
  return value;
}

function requirePlainName(value, field) {
  const name = requireText(value, field);
  if (!PLAIN_NAME.test(name) || name === '.' || name === '..') fail(`${field} must be a plain file name`);
  return name;
}

function requireName(value, field) {
  const name = requireText(value, field);
  if (!PACKAGE_NAME.test(name)) fail(`${field} must be a package name`);
  return name;
}

function requireVersion(value, field) {
  const version = requireText(value, field);
  if (!VERSION.test(version)) fail(`${field} must be an exact published version`);
  return version;
}

/** The file name a companion tarball takes inside the employee package. */
export function companionTarballName({ name, version } = {}) {
  const base = requireName(name, 'companion name').split('/').pop();
  return `${base}-${requireVersion(version, 'companion version')}.tgz`;
}

function normalizeCompanion(entry, index) {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) fail(`companions[${index}] must be an object`);
  const name = requireName(entry.name, `companions[${index}].name`);
  const version = requireVersion(entry.version, `companions[${index}].version`);
  // Omission means optional: a companion never blocks the install it rides on.
  const required = entry.required ?? false;
  if (typeof required !== 'boolean') fail(`companions[${index}].required must be a boolean`);
  const tarball = entry.tarball ?? fail(`companions[${index}].tarball must be an object`);
  return {
    name,
    version,
    required,
    tarball: {
      name: requirePlainName(tarball.name, `companions[${index}].tarball.name`),
      sha256: requireDigest(tarball.sha256, `companions[${index}].tarball.sha256`),
      bytes: requireCount(tarball.bytes, `companions[${index}].tarball.bytes`),
    },
  };
}

function normalizeCompanions(list) {
  if (!Array.isArray(list)) fail('companions must be an array');
  const companions = list.map((entry, index) => normalizeCompanion(entry, index));
  const seen = new Set();
  for (const companion of companions) {
    if (seen.has(companion.name)) fail(`duplicate companion ${companion.name}`);
    seen.add(companion.name);
  }
  return companions;
}

/**
 * @param {{companions: Array<{name: string, version: string, required?: boolean,
 *   tarball: {name: string, sha256: string, bytes: number}}>}} input
 */
export function createCompanionManifest({ companions } = {}) {
  return { formatVersion: COMPANION_FORMAT_VERSION, companions: normalizeCompanions(companions ?? []) };
}

/** Fixed key order, two-space indent, trailing newline: byte-stable for one input. */
export function serializeCompanionManifest(manifest) {
  const source = manifest ?? fail('manifest must be an object');
  if (source.formatVersion !== COMPANION_FORMAT_VERSION) fail(`unsupported formatVersion ${JSON.stringify(source.formatVersion)}`);
  const ordered = { formatVersion: COMPANION_FORMAT_VERSION, companions: normalizeCompanions(source.companions ?? []) };
  return `${JSON.stringify(ordered, null, 2)}\n`;
}

export function parseCompanionManifest(text) {
  if (typeof text !== 'string' || text.trim() === '') fail('manifest text must be a non-empty string');
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    fail('not valid JSON');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) fail('manifest must be a JSON object');
  if (parsed.formatVersion !== COMPANION_FORMAT_VERSION) fail(`unsupported formatVersion ${JSON.stringify(parsed.formatVersion)} (expected ${COMPANION_FORMAT_VERSION})`);
  return { formatVersion: COMPANION_FORMAT_VERSION, companions: normalizeCompanions(parsed.companions) };
}

function isWorkspacePackage(name) {
  return WORKSPACE_ENTRIES.includes(name) || WORKSPACE_SCOPES.some((scope) => name.startsWith(scope));
}

/**
 * Reads the `heluo.companions` declarations of a `package.json`. Pure: no fs, no
 * printing; `where` only labels errors. The declaration surface is intentionally
 * narrower than the delivered manifest — it pins only name/version and an
 * optional `required`, because digests are produced at build time.
 *
 * - Missing `heluo`/`heluo.companions` means "no companions" (empty array).
 * - Only `name`, `version`, and `required` are accepted; `required` defaults to
 *   false and never blocks the install a companion rides on.
 * - `@heluo/*` packages are rejected: they ship with the workspace bundle and
 *   must not be fetched as separate files. The same goes for the two entry
 *   packages, which are also matched by the scope rule.
 */
export function readCompanionDeclarations(manifest, where = 'package.json') {
  if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest)) fail(`${where} must be a JSON object`);
  const heluo = manifest.heluo;
  if (heluo === undefined || heluo === null) return [];
  if (typeof heluo !== 'object' || Array.isArray(heluo)) fail(`${where}: heluo must be an object`);
  const declared = heluo.companions;
  if (declared === undefined) return [];
  if (!Array.isArray(declared)) fail(`${where}: heluo.companions must be an array`);
  const seen = new Set();
  return declared.map((entry, index) => {
    const at = `${where}: heluo.companions[${index}]`;
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) fail(`${at} must be an object`);
    for (const key of Object.keys(entry)) {
      if (!DECLARATION_FIELDS.has(key)) fail(`${at}.${key} is not a companion declaration field`);
    }
    const name = requireName(entry.name, `${at}.name`);
    if (isWorkspacePackage(name)) {
      fail(`${at}.name must not be a @heluo package (${name}); those ship with the workspace bundle`);
    }
    const version = requireVersion(entry.version, `${at}.version`);
    // Omission means optional: see createCompanionManifest.
    const required = entry.required ?? false;
    if (typeof required !== 'boolean') fail(`${at}.required must be a boolean`);
    if (seen.has(name)) fail(`${at}.name duplicates ${name}`);
    seen.add(name);
    return { name, version, required };
  });
}

const digestOf = (bytes) => createHash('sha256').update(bytes).digest('hex');

function readFileAt(readFile, path, label) {
  try {
    return readFile(path);
  } catch (error) {
    if (error?.code === 'ENOENT') fail(`${label} is missing: ${path}`);
    fail(`cannot read ${label}: ${error?.code ?? 'unknown error'}`);
  }
}

/**
 * Reads a delivered companion set: `companions.json` plus every tarball it
 * names, all relative to `directory`. The file reader is injected so tests can
 * drive the whole digest/count verification without touching a build tree.
 *
 * Fails closed with a contextual error, and never echoes tarball content.
 * Returns the declarations enriched with `tarballPath`, `sha256`, and `bytes`.
 */
export function readCompanionDelivery({ directory, readFile = readFileSync } = {}) {
  if (typeof directory !== 'string' || directory === '') fail('directory must be a non-empty string');
  const manifestPath = join(directory, COMPANION_MANIFEST_FILE);
  const text = readFileAt(readFile, manifestPath, COMPANION_MANIFEST_FILE).toString('utf8');
  const manifest = parseCompanionManifest(text);
  const seenFiles = new Set();
  const companions = manifest.companions.map((companion) => {
    const expected = companionTarballName(companion);
    if (companion.tarball.name !== expected) {
      fail(`companion ${companion.name}: tarball ${companion.tarball.name} does not match ${expected}`);
    }
    if (seenFiles.has(companion.tarball.name)) fail(`duplicate companion tarball ${companion.tarball.name}`);
    seenFiles.add(companion.tarball.name);
    const tarballPath = join(directory, COMPANION_DIRECTORY, companion.tarball.name);
    const bytes = readFileAt(readFile, tarballPath, `companion tarball ${companion.tarball.name}`);
    if (!(bytes instanceof Uint8Array)) fail(`companion ${companion.name}: tarball reader did not return bytes`);
    if (bytes.length !== companion.tarball.bytes) {
      fail(`companion ${companion.name}: tarball is ${bytes.length} bytes, manifest says ${companion.tarball.bytes}`);
    }
    if (digestOf(bytes) !== companion.tarball.sha256) {
      fail(`companion ${companion.name}: tarball sha256 does not match the manifest`);
    }
    return {
      name: companion.name,
      version: companion.version,
      required: companion.required,
      tarballName: companion.tarball.name,
      tarballPath,
      sha256: companion.tarball.sha256,
      bytes: companion.tarball.bytes,
    };
  });
  return { formatVersion: manifest.formatVersion, companions };
}
