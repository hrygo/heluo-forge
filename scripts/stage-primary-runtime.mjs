#!/usr/bin/env node
/**
 * Stage the primary runtime the packaged shell ships (CORP-DSH-PLAN-026 §4.3 P2-4).
 *
 * Upstream ships a relocatable payload of standalone Node.js, pnpm and CPython
 * with the Office authoring libraries, and its `load_workspace_dependencies`
 * tool reads that payload through a `runtime.json`. This script builds the same
 * payload for one target and puts it where the shell hands it to dsh:
 *
 *   <output>/primary-runtime/runtime.json                 what upstream's tool validates
 *   <output>/primary-runtime/dependencies/node/bin/node   the interpreter, nothing else
 *   <output>/primary-runtime/dependencies/pnpm/           the locked npm archive, other targets' native packages removed
 *   <output>/primary-runtime/dependencies/python/         the standalone CPython with the wheels unpacked into it
 *
 * Fail-closed rules:
 *   - every archive is the one upstream's lock names: read from the
 *     digest-addressed cache or downloaded from the locked URL, SHA-256
 *     checked either way, and a cache file is trusted only by its digest;
 *   - the lock inside the ledger must still hash to the upstream file the
 *     ledger names (`--verify-lock` compares it with upstream itself);
 *   - pnpm is the tarball `runtime-lock.json` already locks, so the payload
 *     and `<resources>/pnpm` are the same bytes unpacked the same way;
 *   - the layout helpers are the ones in the staged dsh closure, so the payload
 *     is laid out the way the locked dsh reads it;
 *   - what the interpreter carries that nothing in the payload runs is left out
 *     (the Tcl/Tk toolkit with tkinter, IDLE and the turtle demo, lib2to3, the
 *     headers, and on Windows also the import libraries and the extension modules
 *     of CPython's own test suite); a listed directory or file the archive does
 *     not carry stops the staging;
 *   - licence and notice documents are not staged, wherever in the payload
 *     they lie, and the wheels' RECORDs say so;
 *   - with `--stdlib-archive`, and only for the build machine's own platform
 *     and architecture, the standard library's pure Python is packed into the
 *     one archive the interpreter names first on `sys.path`: whole packages,
 *     each module with hash-checked bytecode beside it. The archive is read
 *     back and held to what the packer says it packed before a loose file goes;
 *     `venv` and `ensurepip` stay loose because CPython's venv copies its
 *     launcher and activation scripts from disk;
 *   - a payload built for the build machine's own platform and architecture
 *     runs before the staging is reported: its Python imports the Office
 *     libraries and writes and reads back a document of each kind, `pip check`
 *     passes, a virtual environment carries pip, the standard library archive
 *     is where the imports come from with bytecode no time zone finds stale,
 *     Node reports the locked version and pnpm starts. A payload that fails is
 *     removed again, and one built for another target is reported as not run.
 *
 * 用法：
 *   node scripts/stage-primary-runtime.mjs --target <mac-arm64|mac-x64|win-x64|linux-x64|linux-arm64> \
 *     --output <resources dir> --pnpm-tgz <path.tgz> --dsh-modules <resources/dsh/node_modules> \
 *     [--version <carrier version>] [--cache <dir>] [--lock <ledger>] [--runtime-lock <runtime-lock.json>] \
 *     [--record <path>] [--stdlib-archive] [--json]
 *   node scripts/stage-primary-runtime.mjs --verify-lock [--lock <ledger>] [--json]
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { readDshVersion } from './lib/dsh-version.mjs';
import {
  UPSTREAM_TAG_PREFIX,
  acceptsNpmPlatform,
  buildManifest,
  formatRecord,
  lockedArchives,
  parseRecord,
  payloadDigest,
  PrimaryRuntimeError,
  readPinnedLock,
  retainRecordFiles,
  retainRecordRows,
  TARGETS,
  upstreamLockUrl,
  wheelEntryProblem,
} from './lib/primary-runtime.mjs';
import { pruneLicenceDocuments } from './lib/licence-documents.mjs';
import { readZipEntries, ZipError } from './lib/zip-archive.mjs';
import { unpackPnpm } from './stage-desktop-payload.mjs';
import { PRIMARY_RUNTIME_DIR } from '../services/forge-desktop/src/layout.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_LOCK = join('services', 'forge-desktop', 'primary-runtime-lock.json');
const DEFAULT_RUNTIME_LOCK = join('services', 'forge-desktop', 'runtime-lock.json');
const SMOKE_SCRIPT = join(HERE, 'lib', 'primary-runtime-smoke.py');
const STDLIB_ARCHIVE_SCRIPT = join(HERE, 'lib', 'primary-runtime-stdlib-archive.py');

/** The upstream package whose exported helpers define and copy the payload. */
const HELPER_PACKAGE = 'dsh-tool-workspace-dependencies';
const HELPER_EXPORTS = ['copyPrimaryRuntime', 'parsePrimaryRuntime', 'primaryRuntimePythonAliases', 'workspaceDependencyPaths'];

/** Distributions whose upstream test suites are left out of the payload. */
const PRUNED_DISTRIBUTIONS = ['numpy', 'pandas'];

/**
 * What the interpreter carries that nothing in the payload runs, left out of
 * the staged Python: the Tcl/Tk toolkit and the modules that only serve it
 * (tkinter, IDLE, the turtle demo), the converter of Python 2 sources, and what
 * compiling a C extension needs (headers and import libraries), which takes a
 * compiler the payload does not carry.
 */
const PYTHON_PRUNED_WINDOWS_DIRS = Object.freeze(['tcl', 'include', 'libs', 'Lib/idlelib', 'Lib/lib2to3', 'Lib/turtledemo', 'Lib/tkinter']);

/**
 * What else the Windows interpreter carries and nothing in the payload runs,
 * as single files: the extension modules of CPython's own test suite, and the
 * Tcl/Tk runtime with its bridge, which has nothing left to serve once
 * `Lib/tkinter` is gone.
 */
const PYTHON_PRUNED_WINDOWS_FILES = Object.freeze([
  'DLLs/_ctypes_test.pyd',
  'DLLs/_testbuffer.pyd',
  'DLLs/_testcapi.pyd',
  'DLLs/_testclinic.pyd',
  'DLLs/_testconsole.pyd',
  'DLLs/_testimportmultiple.pyd',
  'DLLs/_testinternalcapi.pyd',
  'DLLs/_testmultiphase.pyd',
  'DLLs/_testsinglephase.pyd',
  'DLLs/_tkinter.pyd',
  'DLLs/tcl86t.dll',
  'DLLs/tk86t.dll',
]);

/**
 * What the POSIX (`darwin` and `linux`) standalone CPython archives carry that
 * nothing in the payload runs: C headers, the Tcl/Tk 9.0 toolkit and its
 * extensions (`itcl`, `thread`), and the stdlib packages serving GUI/Python 2
 * migration (`idlelib`, `lib2to3`, `turtledemo`, `tkinter`). `share/terminfo`
 * and `lib/python3.12/config-3.12-*` stay untouched.
 */
const PYTHON_PRUNED_POSIX_DIRS = Object.freeze([
  'include',
  'lib/tcl9',
  'lib/tcl9.0',
  'lib/tk9.0',
  'lib/itcl4.3.8',
  'lib/thread3.0.6',
  'lib/python3.12/idlelib',
  'lib/python3.12/lib2to3',
  'lib/python3.12/turtledemo',
  'lib/python3.12/tkinter',
]);

const PYTHON_PRUNED_DARWIN_FILES = Object.freeze([
  'lib/libtcl9.0.dylib',
  'lib/libtcl9tk9.0.dylib',
  'lib/python3.12/lib-dynload/_tkinter.cpython-312-darwin.so',
]);

const PYTHON_PRUNED_LINUX_FILES = Object.freeze({
  x64: Object.freeze([
    'lib/libtcl9.0.so',
    'lib/libtcl9tk9.0.so',
    'lib/python3.12/lib-dynload/_tkinter.cpython-312-x86_64-linux-gnu.so',
  ]),
  arm64: Object.freeze([
    'lib/libtcl9.0.so',
    'lib/libtcl9tk9.0.so',
    'lib/python3.12/lib-dynload/_tkinter.cpython-312-aarch64-linux-gnu.so',
  ]),
});

/**
 * Extensions under `site-packages` that nothing in the payload reads at
 * runtime: C/C++ headers, PEP 561 type stubs, Windows import libraries, and
 * Cython declarations/sources.
 */
const PRUNED_SITE_PACKAGE_EXTENSIONS = new Set(['.h', '.hpp', '.pyi', '.lib', '.pxd', '.pxi', '.pyx']);

/** What the interpreter is asked for the place it looks for its standard library archive: the first such name on `sys.path`. */
const STDLIB_ARCHIVE_LOCATION = 'import os, sys; print(next((entry for entry in sys.path if os.path.basename(entry).startswith("python") and entry.endswith(".zip")), ""))';
/** A bytecode file's header: the interpreter's magic number, then the flags as a 32-bit little-endian word. */
const BYTECODE_HEADER = 16;
const BYTECODE_HEADER_BYTES = 4;
const HASH_BASED = 0b01;
const HASH_CHECKED = 0b10;

const DOWNLOAD_ATTEMPTS = 4;
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;
const DOWNLOAD_BACKOFF_MS = 2_000;
const SMOKE_TIMEOUT_MS = 5 * 60_000;
const TAR_LISTING_BYTES = 64 * 1024 * 1024;
const ERROR_TAIL_BYTES = 2000;

/** Knobs that would change how the interpreters under test start. */
const NODE_KNOBS = new Set(['NODE_OPTIONS', 'NODE_PATH', 'ELECTRON_RUN_AS_NODE']);

export class RuntimeStageError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'RuntimeStageError';
    this.code = code;
  }
}

const fail = (code, message) => {
  throw new RuntimeStageError(code, message);
};

const sha256Hex = (bytes) => createHash('sha256').update(bytes).digest('hex');
const isDigest = (value) => typeof value === 'string' && /^[0-9a-f]{64}$/u.test(value);
const sleep = (ms) => new Promise((resolveSleep) => {
  setTimeout(resolveSleep, ms);
});
const describe = (error) => String(error?.cause?.code ?? error?.code ?? error?.message ?? error ?? 'UNKNOWN');
const tail = (text) => String(text ?? '').slice(-ERROR_TAIL_BYTES).trim();

export function parseArguments(argv) {
  const options = {
    mode: 'stage',
    target: undefined,
    output: undefined,
    pnpmTgz: undefined,
    dshModules: undefined,
    cache: undefined,
    version: undefined,
    lock: undefined,
    runtimeLock: undefined,
    record: undefined,
    stdlibArchive: false,
    json: false,
  };
  const valued = new Map([
    ['--target', 'target'],
    ['--output', 'output'],
    ['--pnpm-tgz', 'pnpmTgz'],
    ['--dsh-modules', 'dshModules'],
    ['--cache', 'cache'],
    ['--version', 'version'],
    ['--lock', 'lock'],
    ['--runtime-lock', 'runtimeLock'],
    ['--record', 'record'],
  ]);
  const staging = new Set(['--target', '--output', '--pnpm-tgz', '--dsh-modules', '--cache', '--version', '--runtime-lock', '--record']);
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (valued.has(argument)) {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) fail('BAD_ARGUMENT', `${argument} requires a value`);
      options[valued.get(argument)] = value;
      index += 1;
      continue;
    }
    if (argument === '--json') {
      options.json = true;
      continue;
    }
    if (argument === '--stdlib-archive') {
      options.stdlibArchive = true;
      continue;
    }
    if (argument === '--verify-lock') {
      options.mode = 'verify-lock';
      continue;
    }
    fail('BAD_ARGUMENT', `unknown argument ${argument}`);
  }
  if (options.mode === 'verify-lock') {
    for (const flag of staging) {
      if (options[valued.get(flag)] !== undefined) fail('BAD_ARGUMENT', `${flag} stages a payload and cannot accompany --verify-lock`);
    }
    if (options.stdlibArchive) fail('BAD_ARGUMENT', '--stdlib-archive stages a payload and cannot accompany --verify-lock');
    return options;
  }
  for (const flag of ['--target', '--output', '--pnpm-tgz', '--dsh-modules']) {
    const value = options[valued.get(flag)];
    if (typeof value !== 'string' || value.trim() === '') fail('BAD_ARGUMENT', `${flag} is required`);
  }
  return options;
}

/** The ledger as parsed JSON; a file that is not there or not JSON is reported as such. */
function readLedger(lockPath) {
  let text;
  try {
    text = readFileSync(resolve(lockPath), 'utf8');
  } catch (error) {
    return fail('LOCK_MISSING', `the primary runtime ledger was not read from ${lockPath}: ${error?.message ?? 'UNKNOWN'}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    return fail('LOCK_INVALID', `the primary runtime ledger ${lockPath} is not JSON`);
  }
}

/**
 * Compare the pinned lock with the file upstream publishes for the dsh version
 * this repository is on. Equal bytes are what let the payload be upstream's;
 * anything else means the ledger was not refreshed with the baseline, and a
 * release build stops here.
 *
 * @param {{lockPath: string, dshVersion: string, fetchImpl?: Function}} input
 *   `fetchImpl` defaults to the global fetch; the tests inject a stand-in.
 */
export async function verifyPinnedLock({ lockPath, dshVersion, fetchImpl = fetch }) {
  const ledger = readLedger(lockPath);
  readPinnedLock(ledger);
  if (typeof dshVersion !== 'string' || dshVersion === '') fail('BAD_ARGUMENT', 'the dsh version is required to locate the upstream lock');
  const url = upstreamLockUrl(ledger, dshVersion);
  let bytes;
  try {
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    bytes = Buffer.from(await response.arrayBuffer());
  } catch (error) {
    return fail('LOCK_SOURCE_UNREACHABLE', `the upstream lock was not fetched from ${url}: ${describe(error)}`);
  }
  const sha256 = sha256Hex(bytes);
  if (sha256 !== ledger.upstream.sha256) {
    fail(
      'LOCK_DRIFT',
      `upstream's ${ledger.upstream.path} at ${UPSTREAM_TAG_PREFIX}${dshVersion} is not the lock this repository pins; refresh ${basename(lockPath)} from that tag`,
    );
  }
  return { schema: 'heluo-primary-runtime-lock-check/1', dshVersion, path: ledger.upstream.path, sha256 };
}

/**
 * The locked archive, from the cache when its bytes verify and otherwise
 * downloaded from the URL upstream's lock names. A transport failure is retried
 * a bounded number of times; bytes that do not match the lock are not, because
 * more of the same will not help.
 *
 * @param {{name: string, url: string, sha256: string}} archive the locked artifact
 * @param {string} cache the digest-addressed cache directory
 * @param {Function} fetchImpl `fetch`-compatible
 * @param {Function} wait between attempts; the tests inject a no-op
 */
async function fetchLockedArchive(archive, cache, fetchImpl, wait) {
  mkdirSync(cache, { recursive: true });
  const file = join(cache, archive.sha256);
  if (existsSync(file)) {
    const cached = readFileSync(file);
    // A cache file is whatever its name says, or it is nothing: it is not repaired, only replaced.
    if (sha256Hex(cached) === archive.sha256) return { ...archive, file, bytes: cached };
    rmSync(file, { force: true });
  }
  let lastError;
  for (let attempt = 1; attempt <= DOWNLOAD_ATTEMPTS; attempt += 1) {
    try {
      const response = await fetchImpl(archive.url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const bytes = Buffer.from(await response.arrayBuffer());
      if (sha256Hex(bytes) !== archive.sha256) {
        fail('ARCHIVE_DIGEST_MISMATCH', `${archive.name} is not the bytes upstream's lock names (${archive.url})`);
      }
      writeFileSync(`${file}.partial`, bytes);
      renameSync(`${file}.partial`, file);
      return { ...archive, file, bytes };
    } catch (error) {
      if (error instanceof RuntimeStageError) throw error;
      lastError = error;
      if (attempt < DOWNLOAD_ATTEMPTS) await wait(DOWNLOAD_BACKOFF_MS * 2 ** (attempt - 1));
    }
  }
  return fail('ARCHIVE_DOWNLOAD_FAILED', `${archive.name} was not downloaded from ${archive.url}: ${describe(lastError)}`);
}

/** The pnpm tarball the build was handed, checked against the ledger row of `<resources>/pnpm`. */
function verifiedPnpm(pnpmTgz, entry) {
  if (typeof pnpmTgz !== 'string' || pnpmTgz.trim() === '') fail('PNPM_TGZ_MISSING', 'the pnpm tarball was not handed over (--pnpm-tgz)');
  const path = resolve(pnpmTgz);
  if (!existsSync(path)) fail('PNPM_TGZ_MISSING', `pnpm tarball not found: ${path}`);
  if (typeof entry?.version !== 'string' || !isDigest(entry?.sha256) || !Number.isSafeInteger(entry?.bytes)) {
    fail('LOCK_INVALID', 'runtime-lock.json has no pnpm version, bytes and sha256');
  }
  const bytes = readFileSync(path);
  if (bytes.length !== entry.bytes || sha256Hex(bytes) !== entry.sha256) {
    fail('STAGE_DIGEST_MISMATCH', 'the pnpm tarball is not the artifact runtime-lock.json locks');
  }
  return { path, bytes, version: entry.version };
}

/**
 * The tar options the host platform's `tar` needs to read the absolute archive
 * paths this script hands it. Windows paths start with a drive letter, and GNU
 * tar reads `C:` as a remote host it must connect to (v0.1.16: `Cannot connect
 * to C: resolve failed`), so the archive stays local only with --force-local;
 * the macOS and Linux readers are BSD tar, which knows no such option.
 */
export function tarPlatformOptions(platform = process.platform) {
  return platform === 'win32' ? ['--force-local'] : [];
}

/** The members a tarball carries, as `tar` lists them. */
function tarMembers(file, name) {
  try {
    const listing = execFileSync('tar', [...tarPlatformOptions(), '-tzf', file], { encoding: 'utf8', maxBuffer: TAR_LISTING_BYTES, stdio: ['ignore', 'pipe', 'pipe'] });
    return listing.split(/\r?\n/u).filter((member) => member !== '');
  } catch (error) {
    return fail('ARCHIVE_INVALID', `${name} is not a tarball: ${tail(error?.stderr ?? error?.message)}`);
  }
}

/** Whether a member lands below the directory it is extracted into. */
function safeMember(member) {
  if (member === '' || member.startsWith('/') || member.includes('\\') || member.includes('\0')) return false;
  const parts = member.replace(/\/+$/u, '').split('/');
  return parts.every((part, index) => (index === 0 && part === '.' && parts.length > 1) || (part !== '' && part !== '.' && part !== '..'));
}

function tarExtract(file, name, destination, members) {
  try {
    execFileSync('tar', [...tarPlatformOptions(), '-xzf', file, '-C', destination, '-p', ...members], { stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    fail('ARCHIVE_INVALID', `${name} was not unpacked: ${tail(error?.stderr ?? error?.message)}`);
  }
}

/**
 * The standalone interpreter under `dependencies/node`: upstream's payload
 * carries `bin/node` (`bin/node.exe` on Windows, unpacked from the zip root
 * where official Windows Node.js archives place `node.exe`) and nothing else of
 * a Node.js distribution — neither its npm, headers or documentation, nor its
 * licence, which the package does not carry.
 */
function stageNode(archive, dependencies, platform) {
  const root = archive.name.replace(/\.(?:zip|tar\.gz)$/u, '');
  const executable = platform === 'win32' ? 'node.exe' : 'node';
  const archiveExecutable = platform === 'win32' ? `${root}/${executable}` : `${root}/bin/${executable}`;
  const members = [archiveExecutable];
  const node = join(dependencies, 'node');
  mkdirSync(join(node, 'bin'), { recursive: true });
  // Reserved the way upstream reserves it: the directory the tool reports for bundled Node packages.
  mkdirSync(join(node, 'node_modules'), { recursive: true });
  writeFileSync(join(node, 'node_modules', 'README.txt'), 'Reserved for bundled Node packages. pnpm uses its default installation directories.\n');

  const placed = [join(node, 'bin', executable)];
  if (archive.name.endsWith('.zip')) {
    let entries;
    try {
      entries = readZipEntries(archive.bytes, { withContent: true });
    } catch (error) {
      fail(zipCode(error), `${archive.name}: ${error.message}`);
    }
    members.forEach((member, index) => {
      const entry = entries.find((candidate) => candidate.path === member);
      if (entry === undefined) fail('ARCHIVE_LAYOUT_INVALID', `${archive.name} carries no ${member}`);
      writeFileSync(placed[index], entry.content, { mode: index === 0 ? 0o755 : 0o644 });
    });
    return;
  }
  const listing = tarMembers(archive.file, archive.name);
  if (!listing.every(safeMember)) fail('ARCHIVE_INVALID', `${archive.name} has a member that would not land below its directory`);
  for (const member of members) {
    if (!listing.includes(member)) fail('ARCHIVE_LAYOUT_INVALID', `${archive.name} carries no ${member}`);
  }
  tarExtract(archive.file, archive.name, node, members);
  members.forEach((member, index) => renameSync(join(node, ...member.split('/')), placed[index]));
  rmSync(join(node, root), { recursive: true, force: true });
}

/** The standalone CPython under `dependencies/python`, unpacked whole: its links are part of how it finds itself. */
function stagePython(archive, dependencies) {
  const listing = tarMembers(archive.file, archive.name);
  if (!listing.every(safeMember)) fail('ARCHIVE_INVALID', `${archive.name} has a member that would not land below its directory`);
  if (!listing.every((member) => member.replace(/\/$/u, '') === 'python' || member.startsWith('python/'))) {
    fail('ARCHIVE_LAYOUT_INVALID', `${archive.name} is not rooted at python/`);
  }
  mkdirSync(dependencies, { recursive: true });
  tarExtract(archive.file, archive.name, dependencies, []);
  if (!statSync(join(dependencies, 'python')).isDirectory()) fail('ARCHIVE_LAYOUT_INVALID', `${archive.name} unpacked to no python/ directory`);
}

/** The wheels, unpacked into site-packages the way an installer would lay them out, with no script run. */
function stageWheels(archives, sitePackages) {
  mkdirSync(sitePackages, { recursive: true });
  const seen = new Set();
  for (const archive of archives) {
    let entries;
    try {
      entries = readZipEntries(archive.bytes, { withContent: true });
    } catch (error) {
      fail(zipCode(error), `${archive.name}: ${error.message}`);
    }
    for (const entry of entries) {
      const problem = wheelEntryProblem(entry.path);
      if (problem !== '') fail('ARCHIVE_UNSUPPORTED', `${archive.name}: ${problem}`);
      if (seen.has(entry.path)) {
        if (entry.directory) continue;
        fail('ARCHIVE_LAYOUT_INVALID', `${archive.name} repeats ${entry.path}, which another wheel already placed`);
      }
      seen.add(entry.path);
      const target = join(sitePackages, ...entry.path.split('/'));
      if (entry.directory) mkdirSync(target, { recursive: true });
      else {
        mkdirSync(dirname(target), { recursive: true });
        // The mode the wheel records: a native extension keeps the bits its build gave it.
        writeFileSync(target, entry.content, { mode: Number.parseInt(entry.mode, 8) });
      }
    }
  }
  return archives.length;
}

/** Every `tests` directory below one package, removed; the paths are what its RECORD rows start with. */
function removeTestDirectories(root, directory) {
  const removed = [];
  for (const entry of readdirSync(join(root, directory), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const path = `${directory}/${entry.name}`;
    if (entry.name === 'tests') {
      rmSync(join(root, path), { recursive: true, force: true });
      removed.push(path);
    } else removed.push(...removeTestDirectories(root, path));
  }
  return removed;
}

/**
 * Leave the upstream test suites of the large numerical libraries out of the
 * payload and keep their RECORD files true, so `pip check` and a reinstall
 * from the record still see a complete distribution.
 */
function prunePythonTests(sitePackages, pythonPackages) {
  const pruned = [];
  for (const name of PRUNED_DISTRIBUTIONS) {
    const version = pythonPackages[name];
    if (typeof version !== 'string') fail('ARCHIVE_LAYOUT_INVALID', `the lock declares no ${name} distribution`);
    const record = join(sitePackages, `${name}-${version}.dist-info`, 'RECORD');
    if (!existsSync(record)) fail('ARCHIVE_LAYOUT_INVALID', `site-packages carries no ${name}-${version} RECORD`);
    let rows;
    try {
      rows = parseRecord(readFileSync(record, 'utf8'));
    } catch (error) {
      fail('ARCHIVE_INVALID', `${name} RECORD: ${error.message}`);
    }
    // Sorted, so the record reads the same whatever order the filesystem lists directories in.
    const removed = removeTestDirectories(sitePackages, name).sort();
    if (removed.length === 0) continue;
    writeFileSync(record, formatRecord(retainRecordRows(rows, removed)));
    pruned.push(...removed);
  }
  return pruned;
}

/** Whether `path` is a directory and nothing else: absent, a file and a link all answer no. */
function isDirectory(path) {
  return lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
}

/** Whether `path` is a regular file and nothing else: absent, a directory and a link all answer no. */
function isRegularFile(path) {
  return lstatSync(path, { throwIfNoEntry: false })?.isFile() === true;
}

function pythonPrunedEntries(platform, arch) {
  if (platform === 'win32') return { dirs: PYTHON_PRUNED_WINDOWS_DIRS, files: PYTHON_PRUNED_WINDOWS_FILES };
  if (platform === 'darwin') return { dirs: PYTHON_PRUNED_POSIX_DIRS, files: PYTHON_PRUNED_DARWIN_FILES };
  if (platform === 'linux' && PYTHON_PRUNED_LINUX_FILES[arch] !== undefined) {
    return { dirs: PYTHON_PRUNED_POSIX_DIRS, files: PYTHON_PRUNED_LINUX_FILES[arch] };
  }
  return null;
}

/**
 * Leave what the interpreter carries but nothing in the payload runs out of the
 * staged Python (`PYTHON_PRUNED_*_DIRS` and `PYTHON_PRUNED_*_FILES`). Every
 * listed path is checked to be what its list says before any is removed: one
 * that is missing, or is something else, means the lists describe another
 * archive, and staging stops instead of shipping a payload nobody described. A
 * link is neither: removing it would leave the tree it points to, which the
 * record would count as removed.
 *
 * @param {string} python the staged interpreter's directory, `dependencies/python`
 * @param {string} [platform] the payload's platform, `process.platform` of the target
 * @param {string} [arch] the payload's architecture, `process.arch` of the target
 * @returns {Array<{path: string, files: number, bytes: number}>} what was removed, in the lists' order
 * @throws {RuntimeStageError} `ARCHIVE_LAYOUT_INVALID` when a listed path is not what its list says
 */
export function prunePythonRuntime(python, platform = process.platform, arch = process.arch) {
  const plan = pythonPrunedEntries(platform, arch);
  if (plan === null) return [];
  const at = (path) => join(python, ...path.split('/'));
  const listed = [
    ...plan.dirs.map((path) => ({ path, kind: 'directory' })),
    ...plan.files.map((path) => ({ path, kind: 'file' })),
  ];
  const unfit = listed.find(({ path, kind }) => (kind === 'directory' ? isDirectory(at(path)) : isRegularFile(at(path))) === false);
  if (unfit !== undefined) {
    fail('ARCHIVE_LAYOUT_INVALID', `the python archive carries no python/${unfit.path} ${unfit.kind}: the list of what is left out of the ${platform} payload describes another archive`);
  }
  return listed.map(({ path, kind }) => {
    const target = at(path);
    const measured = kind === 'directory' ? measure(target) : { fileCount: 1, bytes: statSync(target).size };
    rmSync(target, { recursive: true, force: true });
    return { path, files: measured.fileCount, bytes: measured.bytes };
  });
}

function fileExtension(name) {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot).toLowerCase() : '';
}

/**
 * Remove `site-packages` development-only files (headers, type stubs, import
 * libraries, and Cython declarations/sources) across all platforms and keep
 * `*.dist-info/RECORD` consistent with what remains.
 *
 * @param {string} sitePackages path to `site-packages`
 * @param {string} [_platform] target platform (kept for call-site compatibility)
 * @returns {{files: number, bytes: number}}
 */
export function pruneSitePackagesDevFiles(sitePackages, _platform = process.platform) {
  if (!isDirectory(sitePackages)) return { files: 0, bytes: 0 };
  const removedPaths = new Set();
  let files = 0;
  let bytes = 0;

  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const full = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (entry.name.endsWith('.dist-info') || entry.name.endsWith('.egg-info')) continue;
        walk(full);
        continue;
      }
      if (!entry.isFile() || !PRUNED_SITE_PACKAGE_EXTENSIONS.has(fileExtension(entry.name))) continue;
      bytes += statSync(full).size;
      files += 1;
      rmSync(full);
      removedPaths.add(relative(sitePackages, full).split('\\').join('/'));
    }
  };
  walk(sitePackages);

  rewriteRecords(sitePackages, removedPaths);
  return { files, bytes };
}

/**
 * Remove pre-compiled `__pycache__` bytecode caches under `site-packages`
 * (notably `pip` bytecode caches left in the Windows standalone CPython
 * archive) and synchronize `*.dist-info/RECORD` so no dangling `.pyc` rows
 * remain. Runs safely across all platforms (no-op when none exist).
 *
 * @param {string} sitePackages path to `site-packages`
 * @returns {{directories: number, files: number, bytes: number}}
 */
export function pruneSitePackagesBytecode(sitePackages) {
  if (!isDirectory(sitePackages)) return { directories: 0, files: 0, bytes: 0 };
  const removedPaths = new Set();
  let directories = 0;
  let files = 0;
  let bytes = 0;

  const collectAndMeasure = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const full = join(directory, entry.name);
      if (entry.isDirectory()) {
        collectAndMeasure(full);
      } else {
        files += 1;
        if (!entry.isSymbolicLink()) bytes += lstatSync(full).size;
        removedPaths.add(relative(sitePackages, full).split('\\').join('/'));
      }
    }
  };

  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (entry.name.endsWith('.dist-info') || entry.name.endsWith('.egg-info')) continue;
      const full = join(directory, entry.name);
      if (entry.name === '__pycache__') {
        collectAndMeasure(full);
        rmSync(full, { recursive: true, force: true });
        directories += 1;
        continue;
      }
      walk(full);
    }
  };
  walk(sitePackages);

  rewriteRecords(sitePackages, removedPaths);
  return { directories, files, bytes };
}

/**
 * Take out of every wheel's RECORD the rows that name a removed file, and
 * write back the ones that changed. Both a row's path and `removed` are
 * counted from `site-packages`; a row is dropped when its path is one of them.
 *
 * @param {string} sitePackages path to `site-packages`
 * @param {Iterable<string>} removed paths from `site-packages`
 * @returns {number} the RECORDs rewritten
 */
function rewriteRecords(sitePackages, removed) {
  const gone = [...removed];
  if (gone.length === 0) return 0;
  let rewritten = 0;
  for (const entry of readdirSync(sitePackages, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.endsWith('.dist-info')) continue;
    const record = join(sitePackages, entry.name, 'RECORD');
    if (!existsSync(record)) continue;
    const rows = parseRecord(readFileSync(record, 'utf8'));
    const retained = retainRecordFiles(rows, gone);
    if (retained.length === rows.length) continue;
    writeFileSync(record, formatRecord(retained));
    rewritten += 1;
  }
  return rewritten;
}

/**
 * Hold the packed standard library to what the packer says it packed.
 *
 * The archive is read back whole, every member to its CRC-32. Each module has
 * its bytecode beside it under its own name, where `zipimport` looks; each
 * bytecode file is the interpreter's — its magic number — and is validated by
 * the source's hash and not by a timestamp, which another time zone finds
 * stale. A mismatch refuses: nothing is removed from the payload on the
 * strength of an archive that was not read.
 *
 * @param {Buffer} bytes the archive
 * @param {{magic: string, entries: string[]}} packed what the packer reported
 * @returns {{entries: number, bytecode: number}}
 * @throws {RuntimeStageError} `ARCHIVE_INVALID` or `ARCHIVE_UNSUPPORTED` when the archive cannot be read,
 *   `STDLIB_ARCHIVE_INVALID` when it is not what the packer reported
 */
export function verifyStdlibArchive(bytes, packed) {
  let entries;
  try {
    entries = readZipEntries(bytes, { withContent: true });
  } catch (error) {
    return fail(zipCode(error), `the standard library archive was not read back: ${error.message}`);
  }
  const listed = new Map(entries.map((entry) => [entry.path, entry]));
  const names = new Set(packed.entries);
  if (listed.size !== names.size || [...names].some((name) => !listed.has(name))) {
    fail('STDLIB_ARCHIVE_INVALID', `the standard library archive holds ${listed.size} entries where the packer reported ${names.size}`);
  }
  const magic = Buffer.from(packed.magic, 'hex');
  let bytecode = 0;
  for (const [name, entry] of listed) {
    if (!name.endsWith('.pyc')) continue;
    bytecode += 1;
    const header = entry.content.subarray(0, BYTECODE_HEADER);
    if (header.length < BYTECODE_HEADER || !header.subarray(0, BYTECODE_HEADER_BYTES).equals(magic)) {
      fail('STDLIB_ARCHIVE_INVALID', `${name} is not bytecode of the interpreter that packs the archive`);
    }
    const flags = header.readUInt32LE(BYTECODE_HEADER_BYTES);
    if ((flags & HASH_CHECKED) !== 0 || (flags & HASH_BASED) === 0) {
      fail('STDLIB_ARCHIVE_INVALID', `${name} is not validated by its source's hash: a timestamp goes stale in another time zone`);
    }
    if (!listed.has(name.slice(0, -1))) fail('STDLIB_ARCHIVE_INVALID', `${name} has no source beside it in the archive`);
  }
  return { entries: listed.size, bytecode };
}

/** What under the standard library is not the standard library's pure Python and keeps its bytecode caches. */
const STDLIB_KEEPS = new Set(['site-packages', 'lib-dynload', 'DLLs']);

/** Whether `directory`, counted from `stdlib`, lies in or under a directory the packing leaves alone. */
const underKept = (directory, stdlib) => relative(stdlib, directory).split(sep).some((segment) => STDLIB_KEEPS.has(segment));

/**
 * Pack the standard library's pure Python into the archive the interpreter
 * looks for first, and take the loose files out. `venv` and `ensurepip` stay
 * loose: CPython's venv copies its launcher and activation scripts from its
 * package directory, and ensurepip writes pip from its bundled wheel.
 *
 * The interpreter is asked where it looks (`sys.path`): the place is the
 * interpreter's to say, not this script's to assume — on Windows the archive
 * sits beside `python.exe`, elsewhere in the library's parent directory, and
 * it has to be inside the payload's Python. Only once the archive was read
 * back and held to what the packer reported are the loose files removed, with
 * the bytecode caches left under the library and the directories the removal
 * empties.
 *
 * @param {{python: string, stdlib: string, interpreter: string, scratch: string, run?: Function}} input
 *   `python` is `dependencies/python`, `stdlib` the directory `site-packages` sits in, `interpreter` the Python
 *   executable of the payload, `scratch` a directory the packer may write into; `run` is an injection point
 *   for the offline tests
 * @returns {{archive: string, entries: number, sources: number, bytecode: number, dataFiles: number, bytes: number, removed: number}}
 * @throws {RuntimeStageError} `STDLIB_ARCHIVE_LOCATION_UNKNOWN` when the interpreter names no archive inside the payload
 *   or the payload carries one already, `STDLIB_ARCHIVE_FAILED` when the packer did not run, and what
 *   `verifyStdlibArchive` throws
 */
export function packStdlibArchive({ python, stdlib, interpreter, scratch, run = execFileSync }) {
  if (typeof scratch !== 'string' || scratch === '') fail('BAD_ARGUMENT', 'the packer needs a scratch directory');
  // The packer imports the standard library it is about to pack: its bytecode caches go to the scratch directory, not into the payload.
  const execute = (args) => run(interpreter, ['-I', '-B', '-X', `pycache_prefix=${join(scratch, 'pycache')}`, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: SMOKE_TIMEOUT_MS }).trim();
  let location;
  try {
    location = execute(['-c', STDLIB_ARCHIVE_LOCATION]);
  } catch (error) {
    return fail('STDLIB_ARCHIVE_LOCATION_UNKNOWN', `the interpreter did not say where it looks for its standard library archive: ${tail(error?.stderr ?? error?.message)}`);
  }
  if (location === '' || !isAbsolute(location)) {
    fail('STDLIB_ARCHIVE_LOCATION_UNKNOWN', `the interpreter names no standard library archive on sys.path: it said ${JSON.stringify(location)}`);
  }
  const rawArchive = resolve(location);
  const canonical = (target) => {
    try {
      return realpathSync(target);
    } catch {
      const parent = dirname(target);
      if (parent !== target && existsSync(parent)) {
        try {
          return join(realpathSync(parent), basename(target));
        } catch {
          return resolve(target);
        }
      }
      return resolve(target);
    }
  };
  const canonicalHome = canonical(python);
  const canonicalArchive = canonical(rawArchive);
  // Windows names a path with either case of its drive letter and of its letters: what is compared is one case.
  const folded = (path) => (process.platform === 'win32' ? path.toLowerCase() : path);
  if (!folded(canonicalArchive).startsWith(`${folded(canonicalHome)}${sep}`)) {
    fail('STDLIB_ARCHIVE_LOCATION_UNKNOWN', `the interpreter looks for its standard library archive outside the payload's Python: ${rawArchive}`);
  }
  const archive = join(resolve(python), relative(canonicalHome, canonicalArchive));
  if (existsSync(archive)) fail('STDLIB_ARCHIVE_LOCATION_UNKNOWN', `the payload already carries a standard library archive: ${archive}`);
  let packed;
  try {
    packed = JSON.parse(execute([STDLIB_ARCHIVE_SCRIPT, resolve(stdlib), archive]));
  } catch (error) {
    return fail('STDLIB_ARCHIVE_FAILED', `the standard library was not packed: ${tail(error?.stderr ?? error?.message)}`);
  }
  const bytes = readFileSync(archive);
  const verified = verifyStdlibArchive(bytes, packed);
  // The archive is what the packer said: from here on the loose files go, and the count of what went is kept.
  const library = resolve(stdlib);
  const caches = [];
  for (const entry of readdirSync(library, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory() && entry.name === '__pycache__' && !underKept(join(entry.parentPath, entry.name), library)) caches.push(join(entry.parentPath, entry.name));
  }
  let removed = packed.entries.length;
  for (const name of packed.entries) rmSync(join(library, ...name.split('/')), { force: true });
  for (const cache of caches) {
    removed += measure(cache).fileCount;
    rmSync(cache, { recursive: true, force: true });
  }
  // Deepest first, so that a directory left empty by its children goes too; the library itself and what is kept stay.
  const directories = [];
  for (const entry of readdirSync(library, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory() && entry.name !== '__pycache__' && !underKept(join(entry.parentPath, entry.name), library)) directories.push(join(entry.parentPath, entry.name));
  }
  for (const directory of directories.sort((left, right) => right.length - left.length)) {
    try {
      rmdirSync(directory);
    } catch {
      // Not empty: something the packing left alone is still in it.
    }
  }
  return { archive, entries: verified.entries, sources: packed.sources, bytecode: verified.bytecode, dataFiles: packed.dataFiles, bytes: bytes.length, removed };
}

/** The package directories directly under a `node_modules`, scoped packages one level down; `.bin` holds command shims, not packages. */
function packageDirectories(modules) {
  const directories = (parent) => readdirSync(parent, { withFileTypes: true }).filter((entry) => entry.isDirectory() && entry.name !== '.bin').map((entry) => join(parent, entry.name));
  return directories(modules).flatMap((directory) => (basename(directory).startsWith('@') ? directories(directory) : [directory]));
}

/**
 * The pnpm the payload reports, unpacked from the same bytes as
 * `<resources>/pnpm`. The npm archive carries every platform's optional native
 * package; only what this target can load is kept.
 */
function stagePnpm(bytes, dependencies, platform, arch, version) {
  const pnpm = join(dependencies, 'pnpm');
  unpackPnpm(bytes, pnpm);
  const manifest = JSON.parse(readFileSync(join(pnpm, 'package.json'), 'utf8'));
  if (manifest?.name !== 'pnpm' || manifest?.version !== version) {
    fail('STAGE_PNPM_IDENTITY_MISMATCH', `the unpacked archive is ${manifest?.name}@${manifest?.version}, the lock names pnpm@${version}`);
  }
  const modules = join(pnpm, 'dist', 'node_modules');
  const pruned = [];
  if (existsSync(modules)) {
    for (const directory of packageDirectories(modules)) {
      let fields;
      try {
        fields = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));
      } catch {
        fail('PNPM_MANIFEST_INVALID', `${relative(modules, directory)} carries no readable package.json`);
      }
      const admitted = acceptsNpmPlatform(fields?.os, platform) && acceptsNpmPlatform(fields?.cpu, arch);
      if (admitted) continue;
      rmSync(directory, { recursive: true, force: true });
      pruned.push(relative(modules, directory).split('\\').join('/'));
    }
  }
  return { version: manifest.version, pruned: pruned.sort() };
}

/** Where the zip reader's verdict lands: an archive this payload cannot carry, or one that is broken. */
function zipCode(error) {
  return error instanceof ZipError && error.code === 'ZIP_UNSUPPORTED' ? 'ARCHIVE_UNSUPPORTED' : 'ARCHIVE_INVALID';
}

/**
 * The layout helpers of the staged dsh closure: upstream's own package, read
 * from the exact dsh the app ships. Importing it runs none of its plugin code;
 * what is used are the functions that define and copy the payload.
 *
 * @param {string} dshModules the staged `resources/dsh/node_modules`
 */
export async function loadHelpers(dshModules) {
  if (typeof dshModules !== 'string' || dshModules.trim() === '') {
    fail('RUNTIME_HELPER_MISSING', `the staged dsh closure was not named (--dsh-modules), so ${HELPER_PACKAGE} cannot be read`);
  }
  const entry = join(resolve(dshModules), '@deepseek-ai', HELPER_PACKAGE, 'lib', 'index.js');
  if (!existsSync(entry)) fail('RUNTIME_HELPER_MISSING', `the staged dsh closure carries no ${HELPER_PACKAGE} at ${entry}`);
  const loaded = await import(pathToFileURL(entry).href);
  for (const name of HELPER_EXPORTS) {
    if (typeof loaded[name] !== 'function') fail('RUNTIME_HELPER_MISSING', `${HELPER_PACKAGE} does not export ${name}`);
  }
  return loaded;
}

/** File count and byte count of a tree; a link counts as a file and carries no bytes of its own. */
export function measure(directory) {
  const totals = { fileCount: 0, bytes: 0 };
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isSymbolicLink()) totals.fileCount += 1;
      else if (entry.isDirectory()) walk(path);
      else {
        totals.fileCount += 1;
        totals.bytes += lstatSync(path).size;
      }
    }
  };
  walk(directory);
  return totals;
}

/** An environment for the interpreters under test: no credentials, no Node knobs, and no home to write into. */
function smokeEnvironment(environment, scratch) {
  const env = {};
  for (const [name, value] of Object.entries(environment)) {
    if (value === undefined || NODE_KNOBS.has(name) || /(KEY|SECRET|TOKEN|PASSWORD)/iu.test(name)) continue;
    env[name] = value;
  }
  env.CI = '1';
  for (const [name, path] of Object.entries({ XDG_CACHE_HOME: 'cache', PNPM_HOME: 'pnpm', TMPDIR: 'tmp' })) {
    mkdirSync(join(scratch, path), { recursive: true });
    env[name] = join(scratch, path);
  }
  const home = join(scratch, 'home');
  mkdirSync(home, { recursive: true });
  if (process.platform === 'win32') env.USERPROFILE = home;
  else env.HOME = home;
  return env;
}

/**
 * Run a payload built for this machine the way its first caller will, from a
 * directory that holds nothing of it. A payload for another target is not run:
 * its interpreters cannot start here, and the record says so.
 *
 * @param {string} root a copy of the staged payload the checks may write into
 * @param {object} manifest the `runtime.json` it declares
 * @param {object} helpers the layout helpers of the staged dsh closure
 * @param {{environment?: object, scratch: string}} options
 *   `scratch` is the caller's directory for the working files the checks leave behind
 */
export async function smokePayload(root, manifest, helpers, { environment = process.env, scratch }) {
  if (typeof scratch !== 'string' || scratch === '') fail('BAD_ARGUMENT', 'the checks need a scratch directory');
  if (manifest.platform !== process.platform || manifest.arch !== process.arch) {
    return { status: 'skipped', reason: `built for ${manifest.platform}-${manifest.arch}; its interpreters are checked on that target` };
  }
  const paths = helpers.workspaceDependencyPaths(root, manifest);
  const run = (label, command, args) => {
    try {
      return execFileSync(command, args, { cwd: scratch, env: smokeEnvironment(environment, scratch), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: SMOKE_TIMEOUT_MS }).trim();
    } catch (error) {
      return fail('SMOKE_FAILED', `${label} did not run: ${tail(error?.stderr ?? error?.message)}`);
    }
  };
  const interpreter = `python${manifest.python.split('.').slice(0, 2).join('.')}`;
  if (manifest.platform !== 'win32') {
    // The aliases are links on purpose: a copy would not find the standard library next to itself.
    // The tool refuses an alias that is not one, so its verdict is the check.
    let aliases;
    try {
      aliases = await helpers.primaryRuntimePythonAliases(root, manifest);
    } catch (error) {
      fail('SMOKE_FAILED', `the staged dsh refuses the payload's Python aliases: ${error?.message ?? 'UNKNOWN'}`);
    }
    for (const name of ['python', 'python3']) {
      if (!aliases.has(`dependencies/python/bin/${name}`)) fail('SMOKE_FAILED', `python/bin/${name} is not a relative alias of ${interpreter}`);
    }
    if (!lstatSync(join(root, 'dependencies', 'python', 'bin', interpreter)).isFile()) fail('SMOKE_FAILED', `python/bin/${interpreter} is not a regular file`);
  }
  run('the bundled Python', paths.python, ['-I', '-B', SMOKE_SCRIPT, JSON.stringify(manifest.pythonPackages), manifest.python]);
  run('pip check', paths.python, ['-I', '-B', '-m', 'pip', 'check']);
  const node = run('the bundled Node.js', paths.node, ['-p', 'process.versions.node']).split('\n').pop();
  if (node !== manifest.node) fail('SMOKE_FAILED', `the bundled Node.js reports ${node}, runtime.json declares ${manifest.node}`);
  const pnpm = run('the bundled pnpm', paths.node, [paths.pnpm, '--version']).split('\n').pop();
  if (pnpm !== manifest.pnpm) fail('SMOKE_FAILED', `the bundled pnpm reports ${pnpm}, runtime.json declares ${manifest.pnpm}`);
  return { status: 'passed', node, pnpm, python: manifest.python };
}

/**
 * Build the payload for one target and put it under `<output>/primary-runtime`.
 *
 * @param {object} input
 *   `helpers`, `fetchImpl`, `wait`, `smoke` and `runner` are injection points for the
 *   offline tests; `repoRoot` resolves the default ledgers.
 */
export async function stagePrimaryRuntime({
  target,
  output,
  pnpmTgz,
  dshModules,
  cache,
  version = '0.0.0-dev',
  lockPath,
  runtimeLockPath,
  repoRoot,
  helpers,
  fetchImpl = fetch,
  wait = sleep,
  smoke = true,
  stdlibArchive = false,
  environment = process.env,
  runner = execFileSync,
}) {
  const root = resolve(repoRoot ?? join(HERE, '..'));
  const lock = readPinnedLock(readLedger(lockPath ?? join(root, DEFAULT_LOCK)));
  if (TARGETS[target] === undefined) fail('BAD_TARGET', `unknown target ${String(target)}; expected one of ${Object.keys(TARGETS).join(', ')}`);
  if (typeof version !== 'string' || version === '') fail('BAD_ARGUMENT', 'the carrier version must not be empty');
  const runtimeLock = JSON.parse(readFileSync(resolve(runtimeLockPath ?? join(root, DEFAULT_RUNTIME_LOCK)), 'utf8'));
  const pnpm = verifiedPnpm(pnpmTgz, runtimeLock.pnpm);
  const tool = helpers ?? (await loadHelpers(dshModules));

  const { platform, arch } = TARGETS[target];
  // The standard library is packed by the payload's own interpreter, so only where that interpreter runs.
  if (stdlibArchive && (platform !== process.platform || arch !== process.arch)) {
    fail('BAD_ARGUMENT', `--stdlib-archive packs the standard library with the payload's own interpreter, which does not run here: the payload is built for ${platform}-${arch}`);
  }

  const archives = [];
  for (const archive of lockedArchives(lock, target)) archives.push(await fetchLockedArchive(archive, resolve(cache ?? join(tmpdir(), 'heluo-primary-runtime-cache')), fetchImpl, wait));

  const staging = mkdtempSync(join(tmpdir(), 'heluo-primary-runtime-'));
  const destination = join(resolve(output), PRIMARY_RUNTIME_DIR);
  try {
    const payload = join(staging, 'payload');
    const dependencies = join(payload, 'dependencies');
    stageNode(archives.find((archive) => archive.kind === 'node'), dependencies, platform);
    stagePython(archives.find((archive) => archive.kind === 'python'), dependencies);
    const prunedPython = prunePythonRuntime(join(dependencies, 'python'), platform, arch);
    const bundled = stagePnpm(pnpm.bytes, dependencies, platform, arch, pnpm.version);

    const digest = payloadDigest({ target, lock, pnpmVersion: bundled.version, archives });
    const manifest = buildManifest({ lock, target, version, pnpmVersion: bundled.version, digest });
    try {
      tool.parsePrimaryRuntime(manifest);
    } catch (error) {
      fail('MANIFEST_INVALID', `runtime.json is not a manifest the staged dsh accepts: ${error?.message ?? 'UNKNOWN'}`);
    }
    const paths = tool.workspaceDependencyPaths(payload, manifest);
    stageWheels(archives.filter((archive) => archive.kind === 'wheel'), paths.pythonPackages);
    const pruned = prunePythonTests(paths.pythonPackages, lock.pythonPackages);
    const prunedDevFiles = pruneSitePackagesDevFiles(paths.pythonPackages, platform);
    const prunedBytecode = pruneSitePackagesBytecode(paths.pythonPackages);
    const prunedLicences = pruneLicenceDocuments(payload);
    // A wheel's RECORD stays true to what is installed: the rows of the licence files taken out beside it go with them.
    const sitePackages = relative(payload, paths.pythonPackages).split(sep).join('/');
    rewriteRecords(paths.pythonPackages, prunedLicences.removed.filter((path) => path.startsWith(`${sitePackages}/`)).map((path) => path.slice(sitePackages.length + 1)));
    // The standard library's pure Python in one archive, packed by the payload's own interpreter on the machine that runs it.
    let stdlib = null;
    if (stdlibArchive) {
      mkdirSync(join(staging, 'stdlib-archive'), { recursive: true });
      stdlib = packStdlibArchive({ python: join(dependencies, 'python'), stdlib: dirname(paths.pythonPackages), interpreter: paths.python, scratch: join(staging, 'stdlib-archive'), run: runner });
    }
    // The record names the archive by its path in the payload, as it names everything else.
    const { archive: archivePath, ...packedArchive } = stdlib ?? {};
    writeFileSync(join(payload, 'runtime.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    // What the tool resolves must be what was staged: its paths, not this script's, name the entries.
    // Links are followed, as the tool follows them: `bin/python3` is an alias of the versioned interpreter.
    for (const [path, kind] of [[paths.python, 'file'], [paths.node, 'file'], [paths.pnpm, 'file'], [paths.nodePackages, 'directory'], [paths.pythonPackages, 'directory']]) {
      if (path === undefined) continue;
      const entry = statSync(path);
      if (!(kind === 'file' ? entry.isFile() : entry.isDirectory())) fail('STAGE_LAYOUT_INVALID', `expected a ${kind} where the staged dsh looks for it: ${path}`);
    }

    rmSync(destination, { recursive: true, force: true });
    mkdirSync(dirname(destination), { recursive: true });
    await tool.copyPrimaryRuntime(payload, destination, manifest);
    const staged = measure(destination);
    // The checks run against a copy, the way the tool installs the payload before
    // its first call. An interpreter at work writes — bytecode caches, a virtual
    // environment — and none of it may reach the payload that ships, so the copy
    // is what is written to and then discarded.
    let result = { status: 'not-run' };
    if (smoke) {
      const scratch = mkdtempSync(join(tmpdir(), 'heluo-primary-runtime-smoke-'));
      try {
        // Verbatim, or Node would re-aim the interpreter aliases at this copy by absolute path.
        cpSync(destination, join(scratch, PRIMARY_RUNTIME_DIR), { recursive: true, verbatimSymlinks: true });
        result = await smokePayload(join(scratch, PRIMARY_RUNTIME_DIR), manifest, tool, { environment, scratch });
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    }
    if (JSON.stringify(measure(destination)) !== JSON.stringify(staged)) {
      fail('SMOKE_FAILED', 'the checks changed the staged payload; it must be the same bytes before and after them');
    }
    return {
      schema: 'heluo-primary-runtime-staging/1',
      target,
      platform,
      arch,
      desktopVersion: version,
      payloadDigest: digest,
      node: { version: lock.nodeVersion, ...summarize(archives.find((archive) => archive.kind === 'node')) },
      python: { version: lock.pythonVersion, release: lock.pythonRelease, ...summarize(archives.find((archive) => archive.kind === 'python')) },
      wheels: archives.filter((archive) => archive.kind === 'wheel').map(summarize),
      pnpm: { version: bundled.version, sha256: sha256Hex(pnpm.bytes), bytes: pnpm.bytes.length, pruned: bundled.pruned },
      prunedPythonTests: pruned,
      prunedPython: prunedPython,
      prunedSitePackagesDevFiles: prunedDevFiles,
      prunedSitePackagesBytecode: prunedBytecode,
      prunedLicences: { files: prunedLicences.files, bytes: prunedLicences.bytes, examples: prunedLicences.examples },
      stdlibArchive: stdlib === null ? null : { path: relative(payload, archivePath).split(sep).join('/'), ...packedArchive },
      payload: { directory: PRIMARY_RUNTIME_DIR, ...staged },
      smoke: result,
    };
  } catch (error) {
    // A payload that was not staged whole, or did not run, is not left where a later step would ship it.
    rmSync(destination, { recursive: true, force: true });
    throw error;
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

const summarize = ({ name, sha256, bytes }) => ({ archive: name, sha256, bytes: bytes.length });

async function main() {
  const options = parseArguments(process.argv.slice(2));
  const repoRoot = resolve(HERE, '..');
  if (options.mode === 'verify-lock') {
    const record = await verifyPinnedLock({ lockPath: options.lock ?? join(repoRoot, DEFAULT_LOCK), dshVersion: readDshVersion(repoRoot) });
    process.stdout.write(options.json ? `${JSON.stringify(record, null, 2)}\n` : `lock: ${record.path} at ${UPSTREAM_TAG_PREFIX}${record.dshVersion} is the pinned copy (${record.sha256})\n`);
    return;
  }
  const record = await stagePrimaryRuntime({ ...options, repoRoot });
  if (options.record !== undefined) {
    mkdirSync(dirname(resolve(options.record)), { recursive: true });
    writeFileSync(resolve(options.record), `${JSON.stringify(record, null, 2)}\n`);
  }
  const smoke = record.smoke.status === 'passed' ? 'checks passed' : `checks ${record.smoke.status}`;
  process.stdout.write(
    options.json
      ? `${JSON.stringify(record, null, 2)}\n`
      : `staged: ${resolve(options.output, PRIMARY_RUNTIME_DIR)} (target ${record.target}, node ${record.node.version}, python ${record.python.version}, pnpm ${record.pnpm.version}, ${record.payload.fileCount} files, ${smoke})\n`,
  );
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof RuntimeStageError || error instanceof PrimaryRuntimeError ? error.code : 'FAILED'}: ${error.message}\n`);
    process.exitCode = 1;
  });
}
