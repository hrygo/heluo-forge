/**
 * The profile the build pre-assembled, put in place before a first run.
 *
 * A first run otherwise creates the profile with the host and installs the base
 * from the employee package through its package operations. When the build ran
 * that same installation itself, what it produced travels under
 * `resources/profile-template/`: one archive of the profile's regular files and
 * a `manifest.json` naming the employee package and host it was made for, the
 * paths that named the build machine, and the symbolic links the archive cannot
 * carry.
 *
 * Putting it in place must hold three facts, or the first run goes on as if
 * there were no template:
 *   - the template is the one made for exactly this employee package and host;
 *   - every path that named the build machine names this machine instead, and
 *     the pnpm store the profile records is the one this machine's pnpm uses —
 *     left as it was, pnpm refuses the profile and clears `node_modules`;
 *   - the tree lands under its final name in one rename, or not at all.
 * The installer then runs exactly as before: it finds the base installed with
 * its evidence and verifies it the way it verifies any installation.
 *
 * The archive is the shell's deterministic single-archive format, the one the
 * Office engine travels in; it carries regular files, so links travel in the
 * manifest, each with a relative target that stays inside the tree — and never
 * beneath another link of the manifest, where a path would not mean where it
 * says. A staging directory an earlier first run was killed out of is removed
 * before a new one is made: the shell is single-instance, so none is in use.
 */
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import { PROFILE_TEMPLATE_DIR, PROFILE_TEMPLATE_MANIFEST_PARTS } from './layout.mjs';
import { extractOfficeEngineArchive, OfficeEngineError } from './office-engine.mjs';

export const PROFILE_TEMPLATE_SCHEMA = 'heluo-profile-template/1';
export const PROFILE_TEMPLATE_ARCHIVE = 'profile.tar.zst';

export const PROFILE_TEMPLATE_LIMITS = Object.freeze({
  compressedBytes: 64 * 1024 * 1024,
  totalBytes: 256 * 1024 * 1024,
  fileBytes: 32 * 1024 * 1024,
  maxFiles: 20000,
});

const MODULES_FILE = join('node_modules', '.modules.yaml');
const PROFILE_MANIFEST = 'package.json';
/** A file larger than this, or one with a NUL byte, is not a file whose text is rewritten. */
const TEXT_BYTES = 8 * 1024 * 1024;
const SHA256 = /^[0-9a-f]{64}$/u;

export class ProfileTemplateError extends Error {
  constructor(code, message, options) {
    super(message, options);
    this.name = 'ProfileTemplateError';
    this.code = code;
  }
}

// Not the shell's `fail`: none of these reaches the user. Each is caught by
// `stageProfileTemplate`, said in its outcome, and the first run goes on as before.
const reject = (code, message, cause) => {
  throw new ProfileTemplateError(code, message, cause === undefined ? undefined : { cause });
};

const sha256Hex = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** A relative path that stays inside `root`: no drive, no `..`, no empty part. */
function inside(root, rel) {
  if (typeof rel !== 'string' || rel === '' || isAbsolute(rel) || rel.includes('\\') || rel.includes('\0')) return null;
  const parts = rel.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return null;
  const path = resolve(root, ...parts);
  return path === root ? null : path;
}

/** Read and validate `resources/profile-template/manifest.json`, or null when the build shipped none. */
export function readProfileTemplateManifest(resourcesPath) {
  if (typeof resourcesPath !== 'string' || resourcesPath === '') return null;
  const manifestPath = join(resourcesPath, ...PROFILE_TEMPLATE_MANIFEST_PARTS);
  if (!lstatSync(manifestPath, { throwIfNoEntry: false })?.isFile()) return null;
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    reject('PROFILE_TEMPLATE_MANIFEST_INVALID', 'the profile template manifest is not readable JSON', error);
  }
  const identity = manifest?.identity;
  const roots = manifest?.roots;
  if (
    manifest?.schema !== PROFILE_TEMPLATE_SCHEMA
    || typeof manifest?.profile !== 'string' || !/^[a-z0-9-]{1,64}$/u.test(manifest.profile)
    || (manifest?.format !== 'tar+zstd' && manifest?.format !== 'tar+gzip')
    || typeof manifest?.archive !== 'string' || manifest.archive === '' || /[/\\]/u.test(manifest.archive)
    || typeof manifest?.sha256 !== 'string' || !SHA256.test(manifest.sha256)
    || !Number.isSafeInteger(manifest?.compressedBytes) || manifest.compressedBytes <= 0
    || typeof identity?.manifestDigest !== 'string' || !SHA256.test(identity.manifestDigest)
    || typeof identity?.dshVersion !== 'string' || identity.dshVersion === ''
    || typeof identity?.platform !== 'string' || !/^[a-z0-9]+-[a-z0-9]+$/u.test(identity.platform)
    || roots === null || typeof roots !== 'object' || Array.isArray(roots)
    || Object.values(roots).some((value) => typeof value !== 'string' || !isAbsolute(value) || value === dirname(value))
    || !Array.isArray(manifest?.links)
    || manifest.links.some((link) => inside(resolve('/'), link?.path) === null || typeof link?.target !== 'string' || link.target === '' || isAbsolute(link.target))
  ) {
    reject('PROFILE_TEMPLATE_MANIFEST_INVALID', 'the profile template manifest is invalid');
  }
  return manifest;
}

/** Why the template cannot be used for this first run, or null when it can. */
export function profileTemplateApplies(manifest, { manifestDigest, dshVersion, profile, platform = process.platform, arch = process.arch } = {}) {
  if (typeof manifest !== 'object' || manifest === null) return 'absent';
  if (manifest.schema !== PROFILE_TEMPLATE_SCHEMA) return 'schema';
  if (manifest.profile !== profile) return 'profile';
  if (manifest.identity?.manifestDigest !== manifestDigest) return 'package';
  if (manifest.identity?.dshVersion !== dshVersion) return 'host';
  if (manifest.identity?.platform !== `${platform}-${arch}`) return 'platform';
  return null;
}

const escaped = (text) => JSON.stringify(text).slice(1, -1);

/** The forms one path is written in: plainly, and as a JSON string (its separators escaped); as a URI when it is not plain ASCII. */
function forms(path) {
  return [...new Set([path, escaped(path), ...(/[^\x21-\x7e]/u.test(path) ? [encodeURI(path)] : [])])];
}

/** A Windows directory as it is also written with forward separators, `C:\a\b` as `C:/a/b`; any other path in itself alone. */
const spellings = (path) => (path.includes('\\') ? [path, path.split('\\').join('/')] : [path]);

/** Every form a directory's path can be written in. The one list the shell rewrites by, and the one the build reads to know which roots a profile names. */
export const profileRootForms = (path) => spellings(path).flatMap(forms);

/**
 * Every root in every form it can be written in, each with the path it takes
 * here written in the same form, most specific first. A root this machine has
 * no directory for pairs with itself: nothing is rewritten for it, and it is
 * what `remaining` then finds.
 */
function pairsOf(roots, targets) {
  const pairs = Object.keys(roots).flatMap((key) => {
    const sources = profileRootForms(roots[key]);
    const to = typeof targets?.[key] === 'string' && targets[key] !== '' ? targets[key] : null;
    const replaced = to === null ? sources : profileRootForms(to);
    return sources.map((from, at) => ({ from, to: replaced[at] ?? replaced[0] }));
  });
  if (pairs.length === 0) reject('PROFILE_TEMPLATE_MANIFEST_INVALID', 'the profile template names no build directory');
  return pairs.sort((left, right) => right.from.length - left.from.length);
}

/** Every occurrence of each `from` in `text` becomes its `to`. */
const retext = (text, pairs) => pairs.reduce((out, { from, to }) => out.split(from).join(to), text);

const textOf = (bytes) => {
  if (bytes.length > TEXT_BYTES || bytes.subarray(0, Math.min(bytes.length, TEXT_BYTES)).includes(0)) return null;
  return bytes.toString('utf8');
};

function* filesOf(root) {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) yield* filesOf(path);
    else if (entry.isFile()) yield path;
  }
}

/**
 * Make the tree name this machine where it names the build machine.
 *
 * `roots` are the directories the manifest recorded, each with the path it
 * takes here (`targets`) or nothing when this machine has no such directory. A
 * file whose text still names a build root afterwards is reported in
 * `remaining`: the tree is then not this machine's and must not be put in place.
 *
 * @returns {{rewritten: string[], remaining: string[]}} paths relative to `tree`
 */
export function relocateProfileTemplate(tree, { roots, targets, storeDir = null }) {
  const pairs = pairsOf(roots, targets);
  const rewritten = [];
  const remaining = [];
  const modulesPath = join(tree, ...MODULES_FILE.split('/'));
  for (const path of filesOf(tree)) {
    const bytes = readFileSync(path);
    const text = textOf(bytes);
    if (text === null) continue;
    let out = retext(text, pairs);
    if (path === modulesPath && typeof storeDir === 'string' && storeDir !== '') {
      // The store the profile records decides whether pnpm accepts its node_modules.
      try {
        out = `${JSON.stringify({ ...JSON.parse(out), storeDir }, null, 2)}\n`;
      } catch {
        // Not the record pnpm writes: left as the text replacement made it.
      }
    }
    if (out !== text) {
      writeFileSync(path, out);
      rewritten.push(relative(tree, path).split(sep).join('/'));
    }
    if (pairs.some(({ from }) => forms(from).some((form) => out.includes(form)))) {
      remaining.push(relative(tree, path).split(sep).join('/'));
    }
  }
  return { rewritten, remaining };
}

/**
 * Whether every directory from `tree` down to `parent` that exists is a
 * directory and not a link. The archive carries no link, so a link on the way
 * down was made by an entry of the manifest: beneath it a path no longer means
 * where it says, and a target checked against the tree would not hold.
 */
function solidDirectories(tree, parent) {
  let at = tree;
  for (const part of relative(tree, parent).split(sep).filter((part) => part !== '')) {
    at = join(at, part);
    const info = lstatSync(at, { throwIfNoEntry: false });
    if (info !== undefined && !info.isDirectory()) return false;
  }
  return true;
}

/**
 * The symbolic links the archive does not carry: each relative, inside the
 * tree, and not beneath another link of the manifest.
 */
export function linkProfileTemplate(tree, links, { platform = process.platform } = {}) {
  if (links.length === 0) return 0;
  if (platform === 'win32') reject('PROFILE_TEMPLATE_LINK_UNSUPPORTED', 'the profile template names links this platform cannot create');
  for (const link of links) {
    const path = inside(tree, link.path);
    if (path === null) reject('PROFILE_TEMPLATE_LINK_UNSAFE', 'the profile template names a link outside the profile');
    const target = resolve(dirname(path), link.target);
    if (!(target === tree || target.startsWith(`${tree}${sep}`))) {
      reject('PROFILE_TEMPLATE_LINK_UNSAFE', 'the profile template names a link that leaves the profile');
    }
    if (!solidDirectories(tree, dirname(path))) {
      reject('PROFILE_TEMPLATE_LINK_UNSAFE', 'the profile template names a link beneath a link or a file');
    }
    // Not `existsSync`: it follows a link, so a dangling one would only fail in `symlinkSync`.
    if (lstatSync(path, { throwIfNoEntry: false }) !== undefined) {
      reject('PROFILE_TEMPLATE_LINK_UNSAFE', 'the profile template names a link where something is');
    }
    mkdirSync(dirname(path), { recursive: true });
    symlinkSync(link.target, path);
  }
  return links.length;
}

/**
 * Remove the staging directories a first run that was killed outright left
 * behind. The shell is single-instance, so none of them is in use; only a
 * directory is removed, never a link that merely carries such a name.
 */
function reclaimStaleStaging(profiles, profile) {
  const prefix = `.${profile}.template-`;
  let reclaimed = 0;
  for (const entry of readdirSync(profiles, { withFileTypes: true })) {
    if (!entry.name.startsWith(prefix) || !entry.isDirectory()) continue;
    try {
      rmSync(join(profiles, entry.name), { recursive: true, force: true });
      reclaimed += 1;
    } catch {
      // Best-effort: one that will not go does not keep the template from being put in place.
    }
  }
  return reclaimed;
}

/**
 * Put the template in place as `dshHome/profiles/<profile>`, or say why not.
 *
 * Nothing is left behind on any other outcome: the tree is unpacked beside its
 * final name and renamed there only once it names this machine and nothing else.
 *
 * @param {{resourcesPath: string, manifestDigest: string, dshVersion: string, profile: string, dshHome: string,
 *   env?: object, resolveStoreDir: (input: {cwd: string}) => Promise<string|null>,
 *   limits?: typeof PROFILE_TEMPLATE_LIMITS, platform?: NodeJS.Platform, arch?: string}} input
 *   `resolveStoreDir` asks this machine's pnpm for its store, with the unpacked
 *   profile as the working directory; the shell hands over the bundled pnpm.
 * @returns {Promise<{status: 'absent'|'skipped'|'failed'|'staged', reason?: string, code?: string, ms: number,
 *   files?: number, links?: number, storeDir?: string, reclaimed?: number}>}
 */
export async function stageProfileTemplate({
  resourcesPath, manifestDigest, dshVersion, profile, dshHome, env = process.env, resolveStoreDir,
  limits = PROFILE_TEMPLATE_LIMITS, platform = process.platform, arch = process.arch,
} = {}) {
  const started = performance.now();
  const done = (outcome) => ({ ms: Math.round(performance.now() - started), ...outcome });
  if (typeof profile !== 'string' || profile === '' || typeof dshHome !== 'string' || dshHome === '') {
    return done({ status: 'failed', code: 'BAD_ARGUMENT' });
  }
  let manifest;
  try {
    manifest = readProfileTemplateManifest(resourcesPath);
  } catch (error) {
    return done({ status: 'failed', code: error instanceof ProfileTemplateError ? error.code : 'PROFILE_TEMPLATE_MANIFEST_INVALID' });
  }
  const reason = profileTemplateApplies(manifest, { manifestDigest, dshVersion, profile, platform, arch });
  if (reason === 'absent') return done({ status: 'absent' });
  if (reason !== null) return done({ status: 'skipped', reason });

  const profiles = join(dshHome, 'profiles');
  const profileDir = join(profiles, profile);
  // An existing profile is never replaced: a first run that is not the first has its own state.
  if (lstatSync(profileDir, { throwIfNoEntry: false }) !== undefined) return done({ status: 'skipped', reason: 'profile-exists' });

  const staging = join(profiles, `.${profile}.template-${process.pid}-${Date.now().toString(36)}`);
  try {
    const archivePath = join(resourcesPath, PROFILE_TEMPLATE_DIR, manifest.archive);
    const info = lstatSync(archivePath, { throwIfNoEntry: false });
    if (!info?.isFile() || info.size !== manifest.compressedBytes || info.size > limits.compressedBytes) {
      reject('PROFILE_TEMPLATE_ARCHIVE_REJECTED', 'the profile template archive is not the one the manifest names');
    }
    const bytes = readFileSync(archivePath);
    if (sha256Hex(bytes) !== manifest.sha256) reject('PROFILE_TEMPLATE_ARCHIVE_REJECTED', 'the profile template archive does not match its digest');

    mkdirSync(profiles, { recursive: true });
    const reclaimed = reclaimStaleStaging(profiles, profile);
    mkdirSync(staging);
    let unpacked;
    try {
      unpacked = extractOfficeEngineArchive(bytes, staging, { format: manifest.format, limits });
    } catch (error) {
      reject('PROFILE_TEMPLATE_ARCHIVE_REJECTED', 'the profile template archive could not be unpacked', error instanceof OfficeEngineError ? error : undefined);
    }
    const links = linkProfileTemplate(staging, manifest.links, { platform });
    const profileManifest = join(staging, PROFILE_MANIFEST);
    if (!lstatSync(profileManifest, { throwIfNoEntry: false })?.isFile()) reject('PROFILE_TEMPLATE_INCOMPLETE', 'the profile template carries no profile');
    JSON.parse(readFileSync(profileManifest, 'utf8'));

    // The store is asked for once the tree is unpacked: pnpm answers for the working directory it is in.
    const storeDir = await resolveStoreDir({ cwd: staging });
    if (typeof storeDir !== 'string' || storeDir === '' || !isAbsolute(storeDir)) {
      reject('PROFILE_TEMPLATE_STORE_UNKNOWN', 'this machine\'s pnpm named no store');
    }
    const home = typeof env.HOME === 'string' && env.HOME !== '' ? env.HOME : env.USERPROFILE;
    const targets = {
      home: typeof home === 'string' && home !== '' ? home : null,
      dshHome,
      xdgData: typeof env.XDG_DATA_HOME === 'string' && env.XDG_DATA_HOME !== '' ? env.XDG_DATA_HOME : null,
      localAppData: typeof env.LOCALAPPDATA === 'string' && env.LOCALAPPDATA !== '' ? env.LOCALAPPDATA : null,
      storeDir,
    };
    const relocation = relocateProfileTemplate(staging, { roots: manifest.roots, targets, storeDir });
    if (relocation.remaining.length > 0) {
      reject('PROFILE_TEMPLATE_PATHS_REMAIN', 'the profile template still names the machine it was made on');
    }
    if (lstatSync(profileDir, { throwIfNoEntry: false }) !== undefined) return done({ status: 'skipped', reason: 'profile-exists' });
    renameSync(staging, profileDir);
    return done({ status: 'staged', files: unpacked.fileCount, links, storeDir, ...(reclaimed === 0 ? {} : { reclaimed }) });
  } catch (error) {
    return done({ status: 'failed', code: error instanceof ProfileTemplateError ? error.code : 'PROFILE_TEMPLATE_FAILED' });
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}
