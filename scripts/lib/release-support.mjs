/**
 * Shared release-artifact primitives (issue #222).
 *
 * Everything here is about *evidence*, not packaging policy: digests, atomic
 * writes, structured reads and the one sensitive-content scan used both on
 * staging files and on archive entries. Keeping the scan in one place matters:
 * "the public build has no enterprise secret" must be judged by the same rule
 * the repository checker applies, not by a second, weaker regex list.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import { IAM_CLIENT_BOOTSTRAP_FILE, isIamClientBootstrapPath } from './iam-client-bootstrap-artifact.mjs';
import { HOST_PATH, SECRETS } from './sensitive-patterns.mjs';

export const SHA256 = /^[0-9a-f]{64}$/u;

const TEXT_FILE = /\.(md|mjs|cjs|js|json|ya?ml|txt|html|css|ts|tsx|sh|toml|ini|cfg)$/iu;

/**
 * Files whose *name* alone disqualifies them from a release.
 *
 * `id_*` is the OpenSSH key naming convention; `.env`/`.npmrc`/`.git-credentials`
 * carry live credentials by definition.
 */
const FORBIDDEN_NAMES = /(^|\/)(?:\.env(?:\..*)?|\.npmrc|\.git-credentials|id_(?:rsa|dsa|ecdsa|ed25519))$/u;

/**
 * Extensions that only ever hold private key material or a keystore.
 *
 * `.pem` is rejected on the name alone even when it currently carries only a
 * certificate: the extension cannot tell the two apart, and an artifact gate
 * that has to read the content to decide is one refactor away from shipping the
 * key. A certificate that genuinely has to travel ships as `.crt`/`.cer`, which
 * are public by construction and stay allowed (their content is still scanned
 * for a private key block, so a misnamed key is caught anyway).
 *
 * `.crt`, `.cer` and `.der` are therefore deliberately absent, as is `.pub`:
 * those formats carry no secret, and rejecting them would block legitimate
 * enterprise trust bundles without removing a single real risk.
 */
const FORBIDDEN_EXTENSIONS = /\.(?:pem|key|p12|pfx|jks|keystore|ppk)$/iu;

/**
 * Private-key armor, matched on every entry regardless of its extension.
 *
 * A private key pasted into `deploy/notes.txt`, into a `.json` fixture or into a
 * `.bin` blob has no telling name. PEM armor is ASCII even inside a binary
 * container, so one byte-level search covers every file type. The prefix group
 * covers `RSA`/`EC`/`DSA`/`OPENSSH`/`ENCRYPTED`/`PKCS8`-style armor, a superset of
 * the armor entry in `SECRETS`; this check never widens what is allowed.
 *
 * A *complete* block is required — header, payload, footer. A lone header is not
 * key material: the repository's own scan tests embed one as a probe string, and
 * a gate that fired on it would fail the public build over a test fixture while
 * catching no secret. Every real leak is a complete block, so requiring the
 * footer costs no coverage and removes the only false positive found in-tree.
 */
const PRIVATE_KEY_BLOCK = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----[\s\S]{0,65536}?-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----/u;

const ALLOW_MARKER = 'security-scan: allow';

/**
 * The version a release tag names. `-corp.N` is reserved for the private build of
 * a neutral artifact at that version: a tag carrying it would stamp the neutral
 * artifact with the private namespace, so the same name@version could then mean
 * two different byte sets.
 */
// Strict SemVer 2.0.0 on the version part: no leading zeros in the numeric parts,
// and a prerelease is dot-separated identifiers that are never empty. A tag that
// npm could not publish must not become the version of every package in the
// artifact.
export const RELEASE_TAG = /^v((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)$/u;
/** The private build suffix: `<version>-corp.<n>`, the only place that name shape may appear. */
const PRIVATE_SUFFIX = /-corp\./u;
/**
 * A prerelease identifier that is *only* digits carries no leading zero (SemVer
 * 2.0.0 rule 9). `01fix` is alphanumeric and legal, `01` is not.
 */
const numericWithLeadingZero = (identifier) => /^\d+$/u.test(identifier) && identifier.length > 1 && identifier.startsWith('0');

/**
 * @param {string} tag
 * @returns {string|null} the version the tag names, without the leading `v`, or
 *   `null` when the tag is not a release tag — including any tag that already
 *   carries the private build suffix, which would stamp a neutral artifact with
 *   the private namespace and let one name@version mean two byte sets.
 */
export function versionFromTag(tag) {
  const match = RELEASE_TAG.exec(tag ?? '');
  if (match === null) return null;
  const version = match[1];
  if (PRIVATE_SUFFIX.test(version)) return null;
  if (version.includes('-')) {
    const prerelease = version.slice(version.indexOf('-') + 1).split('.');
    if (prerelease.some(numericWithLeadingZero)) return null;
  }
  return version;
}

export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
export const sha256Of = (text) => sha256(Buffer.from(text, 'utf8'));

export function parseDigest(value, field = 'digest') {
  if (typeof value !== 'string' || !SHA256.test(value)) {
    throw new Error(`release: ${field} must be a lowercase sha256 hex digest`);
  }
  return value;
}

/** Archive paths are relative, `/`-separated and never escape their root. */
export function safeRelativePath(value, field = 'path') {
  if (typeof value !== 'string' || value === '' || value.includes('\0')) throw new Error(`release: ${field} must be a non-empty string`);
  if (value.includes('\\') || value.startsWith('/') || value.endsWith('/') || value.includes('//')) {
    throw new Error(`release: unsafe ${field} "${value}"`);
  }
  if (value.split('/').some((part) => part === '' || part === '.' || part === '..')) {
    throw new Error(`release: unsafe ${field} "${value}"`);
  }
  return value;
}

/**
 * Resolve symlinks on the longest existing prefix of `path`.
 *
 * A directory that does not exist yet still has one real location: its nearest
 * existing ancestor does. Resolving that ancestor is what turns "outside the
 * checkout" into a statement about the file system instead of about a string,
 * and it also collapses platform-level links (`/var` → `/private/var`) so the
 * two sides of a comparison share one canonical form.
 */
function realpathOfNearestExisting(path) {
  let current = resolve(path);
  const missing = [];
  for (;;) {
    try {
      return join(realpathSync(current), ...missing);
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      const parent = dirname(current);
      if (parent === current) return join(current, ...missing);
      missing.unshift(basename(current));
      current = parent;
    }
  }
}

/**
 * Output must never land inside the source checkout (它会被误提交/误打包).
 *
 * Containment is decided per path component on the canonical paths, never by a
 * string prefix: a `..secret` entry *inside* the checkout is inside, a sibling
 * named `..secret` is not, and an out-of-checkout symlink that points back into
 * the checkout is rejected because the nearest existing ancestor is resolved.
 */
export function assertOutsideDirectory(target, forbidden, label = 'output') {
  const from = realpathOfNearestExisting(forbidden);
  const to = realpathOfNearestExisting(target);
  const rel = relative(from, to);
  const inside = rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`));
  if (inside) throw new Error(`release: ${label} "${target}" must be outside ${forbidden}`);
  return resolve(target);
}

export function mkdirp(path) {
  mkdirSync(path, { recursive: true });
}

/**
 * File name of a runner-filesystem path, whichever separator the runner used.
 *
 * `basename()` answers for the current platform only: a POSIX `basename()`
 * does not split a Windows path's backslashes, and extracting with
 * `lastIndexOf('/')` on a Windows path returns the whole absolute path as the
 * "name". Split on both separators so artifact names are correct everywhere.
 */
export function baseNameOf(path) {
  if (typeof path !== 'string' || path === '') throw new Error('release: path must be a non-empty string');
  return path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
}

/** Write then rename in the same directory: a crash leaves the old bytes, never half a file. */
export function atomicWrite(path, bytes) {
  mkdirp(dirname(path));
  const temporary = join(dirname(path), `.${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`);
  try {
    writeFileSync(temporary, bytes, { mode: 0o644 });
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

export const stableJson = (value) => `${JSON.stringify(value, null, 2)}\n`;

/**
 * Zip one directory of a staging tree with the platform's native archiver.
 *
 * POSIX keeps Info-ZIP `zip`: it records Unix permissions, which the employee
 * package's launchers need after extraction. Windows ships no `zip`; its native
 * archiver is the bsdtar build in System32, which selects the zip container from
 * the `.zip` suffix. That one is addressed by its absolute path on purpose:
 * under Git Bash the bare name `tar` resolves to MSYS's GNU tar, which cannot
 * write zip.
 *
 * `zipCommand` is the test seam. It receives the exact Info-ZIP invocation
 * (`zip -r -q <archive> <name>`), so the failure and race cases keep exercising
 * the "nothing is published" contract against a misbehaving external archiver.
 *
 * @param {{staging: string, name: string, archive: string, zipCommand?: string,
 *   platform?: NodeJS.Platform, windowsTar?: string}} input
 */
export function zipDirectory({ staging, name, archive, zipCommand, platform = process.platform, windowsTar } = {}) {
  if (zipCommand !== undefined || platform !== 'win32') {
    execFileSync(zipCommand ?? 'zip', ['-r', '-q', archive, name], { cwd: staging });
    return;
  }
  execFileSync(windowsTar ?? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), ['--auto-compress', '--create', '--file', archive, name], { cwd: staging });
}

export function readJsonFile(path, label = 'JSON file') {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    throw new Error(`release: cannot read ${label} "${path}": ${error.code ?? error.message}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`release: ${label} "${path}" is not valid JSON`);
  }
}

/**
 * Scan one text body.
 *
 * The allow marker is deliberately NOT honored here: an artifact offered to
 * employees or the public cannot inherit a "reviewed, keep it" exemption from a
 * source line. Callers may only exempt a whole file type, never a line.
 *
 * @returns {string[]} labels, never the matched value
 */
export function scanText(text, { hostPaths = true } = {}) {
  const findings = [];
  const lines = text.split('\n');
  for (const [index, line] of lines.entries()) {
    if (hostPaths && HOST_PATH.test(line)) findings.push(`line ${index + 1}: host-specific absolute path`);
    for (const [pattern, label] of SECRETS) {
      if (pattern.test(line)) findings.push(`line ${index + 1}: possible ${label}`);
    }
  }
  return findings;
}

/**
 * Scan the files that will be shipped.
 *
 * @param {Array<{path: string, body: Buffer | string}>} files
 * @param {{publicOnly?: boolean, iamBootstrapFile?: {path: string, body: Buffer | string}}} [options]
 */
export function scanReleaseFiles(files, { publicOnly = false, iamBootstrapFile } = {}) {
  const problems = [];
  for (const file of files) {
    const path = file.path;
    const generatedBootstrap = !publicOnly && file === iamBootstrapFile && path === IAM_CLIENT_BOOTSTRAP_FILE;
    if (FORBIDDEN_NAMES.test(path) || FORBIDDEN_EXTENSIONS.test(path) || (!generatedBootstrap && isIamClientBootstrapPath(path))) {
      problems.push(`package/${path}: credential-like file name is not allowed in a release`);
      continue;
    }
    const text = Buffer.isBuffer(file.body) ? file.body.toString('utf8') : String(file.body ?? '');
    // Content decides for every file type, not only for the text extensions
    // below: a private key in `deploy/notes.txt` or in a `.bin` blob used to be
    // invisible because the scan stopped at the extension check (issue #254
    // review F1: the artifact gate was weaker than the source gate).
    if (PRIVATE_KEY_BLOCK.test(text)) {
      problems.push(`package/${path}: private key block is not allowed in a release (value not printed)`);
      continue;
    }
    if (generatedBootstrap || !TEXT_FILE.test(path)) continue;
    for (const finding of scanText(text, { hostPaths: publicOnly })) {
      problems.push(`package/${path}: ${finding} (value not printed)`);
    }
  }
  return problems;
}

/** A redacted inventory for logs/reports: keys only, never values. */
export function describeConfigKeys(keys) {
  if (!Array.isArray(keys)) throw new Error('release: config keys must be an array');
  return keys.map((key) => safeRelativePath(key, 'config key')).filter((key) => !/SECRET|TOKEN|PASSWORD/iu.test(key)).sort();
}
