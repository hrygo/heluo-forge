/**
 * The unpacked application of one Windows build, packed as one zip.
 *
 * `scripts/build-desktop-installer.mjs --target win-dir` stops electron-builder
 * at the unpacked application (`--win --dir`: the directory the installer
 * would have packed) and hands that directory to this module. The directory is
 * renamed after the application and zipped under that one name, which is the
 * other delivery form of the same build: unpack it and run it, with no
 * installer — no entry under Programs and Features, no shortcut, no
 * uninstaller.
 *
 * The zip is made by the 7-Zip electron-builder is pinned with (`7zip-bin`,
 * resolved the way its own requires do), so a build host needs no archive tool
 * of its own and every host uses the same one.
 *
 * Fail-closed. The directory is counted file by file before it is packed. The
 * archive is then listed, compared with that count entry for entry, and tested
 * by 7-Zip itself; a zip that falls short is removed, so that no incomplete
 * archive is left where a release would pick it up, and the directory is kept.
 * An empty application directory is refused: there is nothing to deliver.
 * Removing the directory once the zip is good is the one step that does not
 * fail the build: the zip stays, and the summary says the directory was left.
 */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createReadStream, readdirSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, sep } from 'node:path';

export class DirectoryZipError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'DirectoryZipError';
    this.code = code;
  }
}

const fail = (code, message) => {
  throw new DirectoryZipError(code, message);
};

/**
 * The deflate level the zip is written with. The build's time is what the
 * level buys; the application is the same either way. Measured on one host on
 * the real application directory (5281 files, 965 MiB): at this level, with
 * the listing, the test decode and the digest, the whole packing took 37
 * seconds for 349 MiB, where the switches electron-builder gives a zip under
 * `maximum` (`-mx=9 -mfb=258 -mpass=15`) had written 70 MB after three minutes.
 */
export const ZIP_COMPRESSION_LEVEL = 5;
const ZIP_SWITCHES = ['-tzip', `-mx=${ZIP_COMPRESSION_LEVEL}`, '-mcu'];

/** The name of the directory electron-builder writes an unpacked Windows application to. */
export const WINDOWS_UNPACKED_DIR = 'win-unpacked';

/** One token of an asset or directory name: ASCII letters, digits, dot, dash and underscore, not starting with a dot or dash. */
const TOKEN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

/**
 * The zip's file name: the application's executable name, the version, the platform and the architecture.
 *
 * It is the name the release workflow moves to the draft Release, and the one its upload step waits for: a zip
 * named anything else stays behind, and so does everything the job built before it.
 *
 * @param {string} executableName from the app identity
 * @param {string} version without a leading `v`, as `normalizeVersion` returns it
 * @param {string} platform
 * @param {string} arch
 * @returns {string}
 * @throws {DirectoryZipError} when the executable name, the platform or the architecture is not one name token
 */
export function zipArtifactName(executableName, version, platform, arch) {
  if (typeof executableName !== 'string' || !TOKEN.test(executableName)) fail('ZIP_NAME_INVALID', `the application's executable name ${JSON.stringify(executableName)} is not usable as a file name`);
  if (typeof platform !== 'string' || !TOKEN.test(platform)) fail('ZIP_NAME_INVALID', `the platform ${JSON.stringify(platform)} is not usable in a file name`);
  if (typeof arch !== 'string' || !TOKEN.test(arch)) fail('ZIP_NAME_INVALID', `the architecture ${JSON.stringify(arch)} is not usable in a file name`);
  return `${executableName}-${version}-${platform}-${arch}.zip`;
}

/** The arguments that write the zip: one top-level directory, every entry below it. */
export function zipArguments({ archive, topLevel }) {
  return ['a', ...ZIP_SWITCHES, '-bd', '-y', '-bso0', '-bsp0', archive, topLevel];
}

/** The arguments that list every entry of the zip in full. `-sccUTF-8` makes the names UTF-8, whatever the host's console code page is. */
export const ZIP_LIST_ARGUMENTS = ['l', '-slt', '-sccUTF-8'];

/** The arguments that have 7-Zip decode the whole archive and check it. */
export const ZIP_TEST_ARGUMENTS = ['t', '-bso0', '-bsp0'];

/**
 * The regular files below `root`, by their `/`-separated path from it, each with its size: what the zip has to hold, one by one.
 *
 * A link is neither: 7-Zip stores what a link points to, so what comes out of the zip is not what went in, and a directory holding one is refused.
 *
 * @param {string} root
 * @returns {Map<string, number>}
 * @throws {DirectoryZipError} for an entry that is neither a regular file nor a directory
 */
export function directoryFiles(root) {
  const files = new Map();
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(path);
        continue;
      }
      if (!entry.isFile()) fail('ZIP_DIRECTORY_ENTRY_UNSUPPORTED', `${relative(root, path).split(sep).join('/')} is neither a regular file nor a directory: a zip cannot carry it as itself`);
      files.set(relative(root, path).split(sep).join('/'), statSync(path).size);
    }
  };
  walk(root);
  return files;
}

/**
 * What `7za l -slt` printed about one zip: the files it holds, by their path from the top-level directory, with their sizes.
 *
 * The listing has a head, a line of dashes, then one block per entry and a last block that sums the archive up. A directory entry is marked by 7-Zip itself (`Folder = +`, or an attribute that starts with `D`): its trailing separator is not there to tell it by. An entry's separators are the host's own — 7-Zip prints `/` on a Unix host and `\` on Windows — so both are read as one. Nothing may lie outside `topLevel`: the zip is one folder to unpack.
 *
 * @param {string} text the listing
 * @param {string} topLevel
 * @returns {{files: Map<string, number>, directories: number, summary: object|null}}
 * @throws {DirectoryZipError} when there is no listing, or an entry lies outside the top-level directory
 */
export function parseZipListing(text, topLevel) {
  const lines = String(text ?? '').split(/\r?\n/u);
  const separator = lines.findIndex((line) => /^-{10,}\s*$/u.test(line));
  if (separator === -1) fail('ZIP_LISTING_UNREADABLE', '7-Zip printed no listing of the zip');
  const files = new Map();
  const directories = [];
  let summary = null;
  for (const block of lines.slice(separator + 1).join('\n').split(/\n\s*\n/u)) {
    const fields = {};
    for (const line of block.split('\n')) {
      const match = /^([A-Za-z ]+) = (.*)$/u.exec(line);
      if (match) fields[match[1]] = match[2];
    }
    // The block that sums the archive up carries no entry.
    if (fields['Physical Size'] !== undefined) {
      summary = fields;
      continue;
    }
    if (fields.Path === undefined) continue;
    const path = fields.Path.replaceAll('\\', '/');
    const isDirectory = fields.Folder === '+' || /^D/u.test(fields.Attributes ?? '') || path.endsWith('/');
    if (path !== topLevel && !path.startsWith(`${topLevel}/`)) {
      fail('ZIP_ENTRY_OUTSIDE', `the zip holds ${JSON.stringify(path)}, which is not below ${JSON.stringify(topLevel)}`);
    }
    if (isDirectory) {
      directories.push(path);
      continue;
    }
    files.set(path.slice(topLevel.length + 1), Number(fields.Size));
  }
  return { files, directories: directories.length, summary };
}

/**
 * Whether the zip holds exactly what the directory held: the same files, by path, each of the same size.
 *
 * @param {Map<string, number>} listed
 * @param {Map<string, number>} expected
 * @param {object|null} summary the listing's own file count, when it printed one
 * @throws {DirectoryZipError} naming the first difference
 */
export function assertZipHolds(listed, expected, summary) {
  const count = `the directory held ${expected.size} files and the zip lists ${listed.size}`;
  const missing = [...expected.keys()].find((path) => !listed.has(path));
  if (missing !== undefined) fail('ZIP_CONTENT_MISMATCH', `the zip does not hold ${JSON.stringify(missing)}; ${count}`);
  const extra = [...listed.keys()].find((path) => !expected.has(path));
  if (extra !== undefined) fail('ZIP_CONTENT_MISMATCH', `the zip holds ${JSON.stringify(extra)}, which the directory did not; ${count}`);
  const resized = [...expected].find(([path, size]) => listed.get(path) !== size);
  if (resized !== undefined) fail('ZIP_CONTENT_MISMATCH', `the zip holds ${JSON.stringify(resized[0])} at ${listed.get(resized[0])} bytes and the directory at ${resized[1]}; ${count}`);
  const counted = Number(summary?.Files);
  if (summary !== null && Number.isSafeInteger(counted) && counted !== expected.size) {
    fail('ZIP_CONTENT_MISMATCH', `7-Zip sums the zip up as ${counted} files, where the directory held ${expected.size}`);
  }
}

/** How 7-Zip is run: in `cwd`, its output captured, a tool that cannot start reported as a failure rather than thrown. */
function runSevenZip(sevenZip, args, cwd) {
  const result = spawnSync(sevenZip, args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  if (result.error !== undefined) fail('ZIP_TOOL_FAILED', `7-Zip could not be started: ${result.error.message}`);
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

// The tool's last word is what a failure message quotes; a tool that never started printed nothing.
const lastLine = (text) => String(text ?? '').trim().split('\n').at(-1) ?? '';

const sha256File = (path) => new Promise((resolveHash, reject) => {
  const hash = createHash('sha256');
  createReadStream(path).on('data', (chunk) => hash.update(chunk)).on('end', () => resolveHash(hash.digest('hex'))).on('error', reject);
});

/**
 * Pack the unpacked application as one zip.
 *
 * The directory is renamed to `topLevel` beside the archive first, so that the zip holds one folder named after the application: what a person unpacks is one folder to put anywhere and one to delete. A zip left by an earlier build is removed before anything is written, so that it can never pass for this build's.
 *
 * The order is what makes the failure safe. The directory is counted, then packed, then listed against that count and tested. Whatever fails after the zip was begun removes the zip; the directory stays, renamed, for whoever looks into the failure. Removing the directory comes only once the zip is known to be good, and is the one step that cannot fail the build: a directory that a scanner keeps a hold of is reported as left behind, and the zip stays with it.
 *
 * @param {{directory: string, archive: string, topLevel: string, sevenZip: string, run?: Function, digest?: Function, remove?: Function}} input `directory` is where electron-builder wrote the application, in the same directory as `archive`;
 *   `run`, `digest` and `remove` are injection points for the offline tests
 * @returns {Promise<{path: string, bytes: number, sha256: string, files: number, unpackedBytes: number, topLevel: string, compressionLevel: number, cleanup: {removed: true} | {removed: false, error: string}}>}
 * @throws {DirectoryZipError} when there is nothing to pack, when the place the directory would go is taken, when 7-Zip fails,
 *   or when the zip does not hold what the directory held; the zip is then removed and the directory kept
 */
export async function packDirectory({ directory, archive, topLevel, sevenZip, run = runSevenZip, digest = sha256File, remove = rmSync }) {
  if (statSync(directory, { throwIfNoEntry: false })?.isDirectory() !== true) {
    fail('APP_DIRECTORY_MISSING', `the unpacked application is not a directory: ${JSON.stringify(directory)}`);
  }
  const expected = directoryFiles(directory);
  if (expected.size === 0) fail('APP_DIRECTORY_EMPTY', `the unpacked application holds no file: ${JSON.stringify(directory)}`);
  if (typeof topLevel !== 'string' || !TOKEN.test(topLevel)) fail('ZIP_NAME_INVALID', `the top-level directory name ${JSON.stringify(topLevel)} is not usable in a zip`);

  const parent = dirname(directory);
  const named = join(parent, topLevel);
  rmSync(archive, { force: true });
  if (named !== directory && statSync(named, { throwIfNoEntry: false }) !== undefined) {
    fail('ZIP_TARGET_EXISTS', `${JSON.stringify(named)} is in the way of the folder the zip is made from; an earlier build left it, and it is not this build's to remove`);
  }
  if (named !== directory) renameSync(directory, named);

  let verified;
  try {
    const packed = run(sevenZip, zipArguments({ archive, topLevel }), parent);
    if (packed.status !== 0) fail('ZIP_PACK_FAILED', `7-Zip could not pack the application: ${lastLine(packed.stderr)}`);
    const listing = run(sevenZip, [...ZIP_LIST_ARGUMENTS, archive], parent);
    if (listing.status !== 0) fail('ZIP_LIST_FAILED', `7-Zip could not list the zip: ${lastLine(listing.stderr)}`);
    const listed = parseZipListing(listing.stdout, topLevel);
    assertZipHolds(listed.files, expected, listed.summary);
    const tested = run(sevenZip, [...ZIP_TEST_ARGUMENTS, archive], parent);
    if (tested.status !== 0) fail('ZIP_TEST_FAILED', `7-Zip could not decode the whole zip: ${lastLine(tested.stderr)}`);
    const bytes = statSync(archive).size;
    const sha256 = await digest(archive);
    let unpackedBytes = 0;
    for (const size of expected.values()) unpackedBytes += size;
    verified = { path: archive, bytes, sha256, files: expected.size, unpackedBytes, topLevel, compressionLevel: ZIP_COMPRESSION_LEVEL };
  } catch (error) {
    rmSync(archive, { force: true });
    throw error;
  }

  // The zip is good, so from here on nothing is allowed to undo it. A scanner on Windows may hold a just-written
  // file for a moment: the removal waits for it, a bounded number of times, and one that still fails is reported.
  let cleanup = { removed: true };
  try {
    remove(named, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch (error) {
    cleanup = { removed: false, error: String(error?.message ?? error) };
  }
  return { ...verified, cleanup };
}

/**
 * The 7-Zip of the electron-builder that is installed: the one its own packing uses, for the host it runs on.
 *
 * @param {string} builderEntry electron-builder's CLI, whose dependencies are resolved the way its own requires are
 * @returns {Promise<string>} the path of the executable
 */
export async function resolveSevenZip(builderEntry) {
  // pnpm reaches packages through links: the entry's real path is where its dependencies resolve, as its own requires do.
  const require = createRequire(realpathSync(builderEntry));
  return require('builder-util').getPath7za();
}
