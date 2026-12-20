/**
 * Primary runtime staging tests (CORP-DSH-PLAN-026 §4.3 P2-4).
 *
 * `scripts/stage-primary-runtime.mjs` assembles the payload the packaged shell
 * hands to dsh out of the archives upstream's lock names. These tests build
 * that payload through the real script from stand-in archives, with the
 * network refused, and hold it to the layout the locked dsh reads, to the
 * digest checks and to the fail-closed rules the header of the script states.
 * The locked archives are far too large for a unit test; what stands in for
 * them keeps only the properties the script depends on.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { LEDGER_SCHEMA, TARGETS, lockedArchives, lockProblems, readPinnedLock } from '../scripts/lib/primary-runtime.mjs';
import { measure, packStdlibArchive, parseArguments, prunePythonRuntime, pruneSitePackagesBytecode, pruneSitePackagesDevFiles, smokePayload, stagePrimaryRuntime, tarPlatformOptions, verifyPinnedLock, verifyStdlibArchive } from '../scripts/stage-primary-runtime.mjs';
import { PRIMARY_RUNTIME_DIR } from '../services/forge-desktop/src/layout.mjs';
import { readZipEntries } from '../scripts/lib/zip-archive.mjs';
import * as helpers from './fixtures/primary-runtime-helpers.mjs';
import { writeZip } from './fixtures/zip-writer.mjs';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LEDGER_PATH = join(REPO_ROOT, 'services', 'forge-desktop', 'primary-runtime-lock.json');
const HELPERS_SOURCE = join(REPO_ROOT, 'tests', 'fixtures', 'primary-runtime-helpers.mjs');

// The stand-in interpreters are shell scripts and the aliases are links: both are POSIX.
const POSIX = process.platform !== 'win32';
const HOST = { darwin: process.arch === 'arm64' ? 'mac-arm64' : 'mac-x64', linux: process.arch === 'arm64' ? 'linux-arm64' : 'linux-x64' }[process.platform];
const NODE_ARCHIVE = { 'mac-arm64': 'darwin-arm64.tar.gz', 'mac-x64': 'darwin-x64.tar.gz', 'linux-x64': 'linux-x64.tar.gz', 'linux-arm64': 'linux-arm64.tar.gz' };
const PYTHON_VERSION = '3.12.14';
const PNPM_VERSION = '11.28.5-test';
const PYTHON_PACKAGES = { numpy: '2.3.5', pandas: '3.0.1', lxml: '6.1.3', 'python-docx': '1.2.0' };
/** What the Windows interpreter carries and the payload leaves out, where the locked archive puts it under `python/`: directories, and single files. */
const PYTHON_PRUNED_DIRS = ['tcl', 'include', 'libs', 'Lib/idlelib', 'Lib/lib2to3', 'Lib/turtledemo', 'Lib/tkinter'];
const PYTHON_PRUNED_FILES = [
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
];
const PYTHON_PRUNED_POSIX_DIRS = [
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
];
const PYTHON_PRUNED_DARWIN_FILES = [
  'lib/libtcl9.0.dylib',
  'lib/libtcl9tk9.0.dylib',
  'lib/python3.12/lib-dynload/_tkinter.cpython-312-darwin.so',
];
const PYTHON_PRUNED_LINUX_FILES = {
  x64: [
    'lib/libtcl9.0.so',
    'lib/libtcl9tk9.0.so',
    'lib/python3.12/lib-dynload/_tkinter.cpython-312-x86_64-linux-gnu.so',
  ],
  arm64: [
    'lib/libtcl9.0.so',
    'lib/libtcl9tk9.0.so',
    'lib/python3.12/lib-dynload/_tkinter.cpython-312-aarch64-linux-gnu.so',
  ],
};
const PRUNED_FILE = 'left out of the payload\n';

const refused = (code) => (error) => typeof error?.code === 'string' && error.code === code;
const sha256Hex = (bytes) => createHash('sha256').update(bytes).digest('hex');

function temp(t) {
  const root = mkdtempSync(join(tmpdir(), 'forge-primary-runtime-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

/** Archive a directory tree under one root name; links stay links, as the locked archives carry them. */
function archiveTree(source, root, tgz) {
  const staged = mkdtempSync(join(dirname(tgz), 'reroot-'));
  execFileSync('cp', ['-R', source, join(staged, root)], { stdio: ['ignore', 'ignore', 'pipe'] });
  execFileSync('tar', ['-czf', tgz, '-C', staged, root], { stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, COPYFILE_DISABLE: '1' } });
  rmSync(staged, { recursive: true, force: true });
  return readFileSync(tgz);
}

/** Put bytes into the digest-addressed cache and describe them the way upstream's lock would. */
function cached(cache, bytes, url) {
  const sha256 = sha256Hex(bytes);
  writeFileSync(join(cache, sha256), bytes);
  return { name: basename(url), url, sha256, bytes };
}

/** A stand-in wheel: its files, and the RECORD an installer would leave beside them. */
function putWheel(cache, name, members, { crlf = false, record } = {}) {
  const files = members.filter((member) => !member.directory).map((member) => member.path);
  const line = crlf ? '\r\n' : '\n';
  const rows = [...files.map((path) => `${path},sha256:0,0`), `${name}.dist-info/RECORD,,`];
  const bytes = writeZip([
    ...members,
    { path: `${name}.dist-info`, directory: true },
    { path: `${name}.dist-info/METADATA`, content: `Metadata-Version: 2.1\nName: ${name}\n` },
    { path: `${name}.dist-info/RECORD`, content: record ?? `${rows.join(line)}${line}` },
  ]);
  return cached(cache, bytes, `https://files.example.invalid/${name}-py3-none-any.whl`);
}

const numpyWheel = (cache, options) => putWheel(cache, 'numpy-2.3.5', [
  { path: 'numpy', directory: true },
  { path: 'numpy/__init__.py', content: 'VERSION = "2.3.5"\n' },
  { path: 'numpy/tests', directory: true },
  { path: 'numpy/tests/test_api.py', content: '# upstream test suite\n' },
  { path: 'numpy/_core', directory: true },
  { path: 'numpy/_core/__init__.py', content: '' },
  { path: 'numpy/_core/tests', directory: true },
  { path: 'numpy/_core/tests/test_c.py', content: '# upstream test suite\n' },
  { path: 'numpy/_core/_multiarray_umath.so', content: 'native extension', mode: 0o100755 },
], options);

/** One staging fixture: the archives in a cache, the ledgers, the helper package and the arguments. */
function fixture(t, { smoke = false, python = 'ok', numpy, native, extraWheel } = {}) {
  const root = temp(t);
  const cache = join(root, 'cache');
  mkdirSync(cache, { recursive: true });
  const nodeVersion = process.versions.node;
  const [platform, arch] = [TARGETS[HOST].platform, TARGETS[HOST].arch];

  const nodeSource = join(root, 'node-source');
  mkdirSync(join(nodeSource, 'bin'), { recursive: true });
  mkdirSync(join(nodeSource, 'share'), { recursive: true });
  // The checks need a Node that really starts; every other case is content with a file that does not.
  if (smoke) symlinkSync(process.execPath, join(nodeSource, 'bin', 'node'));
  else writeFileSync(join(nodeSource, 'bin', 'node'), '#!/bin/sh\necho stand-in node\n', { mode: 0o755 });
  writeFileSync(join(nodeSource, 'LICENSE'), 'Node.js is MIT licensed\n');
  writeFileSync(join(nodeSource, 'share', 'node-doc'), 'a distribution also carries npm, headers and docs\n');
  const nodeArchive = `node-v${nodeVersion}-${NODE_ARCHIVE[HOST]}`;
  const node = cached(cache, archiveTree(nodeSource, nodeArchive.replace(/\.tar\.gz$/u, ''), join(root, 'node.tgz')), `https://nodejs.example.invalid/dist/v${nodeVersion}/${nodeArchive}`);

  const pythonSource = join(root, 'python-source');
  mkdirSync(join(pythonSource, 'bin'), { recursive: true });
  mkdirSync(join(pythonSource, 'lib', 'python3.12'), { recursive: true });
  const interpreters = {
    ok: '#!/bin/sh\n# A stand-in interpreter: it answers what the checks ask of it.\nexit 0\n',
    failing: '#!/bin/sh\nexit 1\n',
    // An interpreter at work writes where it runs; the checks must not let that reach the payload.
    dirty: '#!/bin/sh\ntouch "$(dirname "$0")/touched-by-the-checks"\nexit 0\n',
  };
  writeFileSync(join(pythonSource, 'bin', 'python3.12'), interpreters[python], { mode: 0o755 });
  symlinkSync('python3.12', join(pythonSource, 'bin', 'python'));
  symlinkSync('python3.12', join(pythonSource, 'bin', 'python3'));
  writeFileSync(join(pythonSource, 'lib', 'python3.12', 'os.py'), '# stand-in standard library\n');
  if (platform === 'darwin') writeFileSync(join(pythonSource, 'lib', 'libpython3.12.dylib'), 'standin libpython\n');
  else if (platform === 'linux') {
    writeFileSync(join(pythonSource, 'lib', 'libpython3.12.so.1.0'), 'standin libpython\n');
    writeFileSync(join(pythonSource, 'lib', 'libpython3.so'), 'standin libpython3\n');
  }
  const posixFiles = platform === 'darwin' ? PYTHON_PRUNED_DARWIN_FILES : (PYTHON_PRUNED_LINUX_FILES[arch] ?? []);
  for (const directory of PYTHON_PRUNED_POSIX_DIRS) {
    mkdirSync(join(pythonSource, ...directory.split('/')), { recursive: true });
    writeFileSync(join(pythonSource, ...directory.split('/'), 'standin.txt'), PRUNED_FILE);
  }
  for (const file of posixFiles) {
    mkdirSync(dirname(join(pythonSource, ...file.split('/'))), { recursive: true });
    writeFileSync(join(pythonSource, ...file.split('/')), PRUNED_FILE);
  }
  // Each distribution ships a licence beside its program; none of them travels with the payload.
  writeFileSync(join(pythonSource, 'LICENSE.txt'), 'Python License\n');
  const pythonArchive = `cpython-${PYTHON_VERSION}+20260901-standin-install_only_stripped.tar.gz`;
  const pythonArchiveEntry = cached(cache, archiveTree(pythonSource, 'python', join(root, 'python.tgz')), `https://github.example.invalid/astral-sh/python-build-standalone/releases/download/20260901/${pythonArchive}`);

  const wheels = [
    numpyWheel(cache, numpy),
    putWheel(cache, 'pandas-3.0.1', [
      { path: 'pandas/__init__.py', content: '' },
      { path: 'pandas/tests', directory: true },
      { path: 'pandas/tests/util.py', content: '# upstream test suite\n' },
    ]),
    putWheel(cache, 'lxml-6.1.3', [{ path: 'lxml/etree.so', content: 'native extension', mode: 0o100755 }]),
  ];
  const shared = [
    // A wheel may carry console scripts, and its `.data` directory names no scheme of its own.
    putWheel(cache, 'python_docx-1.2.0', [
      { path: 'docx/__init__.py', content: '' },
      { path: 'python_docx-1.2.0.data', directory: true },
      { path: 'python_docx-1.2.0.data/scripts', directory: true },
      { path: 'python_docx-1.2.0.data/scripts/docx', content: '#!/bin/sh\n' },
    ]),
  ];
  if (extraWheel !== undefined) shared.push(extraWheel(cache));

  const target = {
    nodeArchive: NODE_ARCHIVE[HOST],
    nodeSha256: node.sha256,
    pythonTarget: 'standin',
    pythonSha256: pythonArchiveEntry.sha256,
    wheels: wheels.map(({ url, sha256 }) => ({ url, sha256 })),
  };
  const elsewhere = { nodeArchive: 'standin.tar.gz', nodeSha256: 'a'.repeat(64), pythonTarget: 'standin', pythonSha256: 'b'.repeat(64), wheels: [] };
  const lock = {
    nodeVersion,
    pythonVersion: PYTHON_VERSION,
    pythonRelease: '20260901',
    targets: Object.fromEntries(Object.keys(TARGETS).map((name) => [name, name === HOST ? target : elsewhere])),
    wheels: shared.map(({ url, sha256 }) => ({ url, sha256 })),
    pythonPackages: PYTHON_PACKAGES,
  };
  const lockPath = join(root, 'primary-runtime-lock.json');
  writeLedger(lockPath, lock);

  const pnpmSource = join(root, 'pnpm-source');
  mkdirSync(join(pnpmSource, 'bin'), { recursive: true });
  mkdirSync(join(pnpmSource, 'dist', 'node_modules', '.bin'), { recursive: true });
  writeFileSync(join(pnpmSource, 'LICENSE'), 'MIT\n');
  writeFileSync(join(pnpmSource, 'package.json'), `${JSON.stringify({ name: 'pnpm', version: PNPM_VERSION })}\n`);
  writeFileSync(join(pnpmSource, 'bin', 'pnpm.mjs'), `console.log(${JSON.stringify(PNPM_VERSION)});\n`, { mode: 0o755 });
  writeFileSync(join(pnpmSource, 'dist', 'node_modules', '.bin', 'pnpm'), 'command shim, not a package\n');
  const packages = native ?? {
    '@reflink/reflink-here': { os: [platform], cpu: [arch] },
    '@reflink/reflink-there': { os: [platform], cpu: [arch === 'arm64' ? 'x64' : 'arm64'] },
    'reflink-anywhere': {},
    'reflink-not-here': { os: [`!${platform}`] },
  };
  for (const [name, fields] of Object.entries(packages)) {
    mkdirSync(join(pnpmSource, 'dist', 'node_modules', ...name.split('/')), { recursive: true });
    // `manifest: false` leaves a package without the file the pruning reads; a file of its own keeps the directory alive when unpacked.
    if (fields?.manifest === false) {
      writeFileSync(join(pnpmSource, 'dist', 'node_modules', ...name.split('/'), 'index.js'), 'void 0;\n');
      continue;
    }
    writeFileSync(join(pnpmSource, 'dist', 'node_modules', ...name.split('/'), 'package.json'), `${JSON.stringify({ name, ...fields })}\n`);
  }
  const pnpmTgz = join(root, 'pnpm.tgz');
  const pnpmBytes = archiveTree(pnpmSource, 'package', pnpmTgz);
  const runtimeLockPath = join(root, 'runtime-lock.json');
  writeFileSync(runtimeLockPath, `${JSON.stringify({
    schema: 'heluo-desktop-runtime-lock/1',
    dsh: { version: '0.0.0-test', sha256: 'c'.repeat(64), bytes: 1 },
    pnpm: { version: PNPM_VERSION, sha256: sha256Hex(pnpmBytes), bytes: pnpmBytes.length },
  }, null, 2)}\n`);

  const dshModules = join(root, 'dsh', 'node_modules');
  const helperEntry = join(dshModules, '@deepseek-ai', 'dsh-tool-workspace-dependencies', 'lib');
  mkdirSync(helperEntry, { recursive: true });
  cpSync(HELPERS_SOURCE, join(helperEntry, 'index.js'));

  const resources = join(root, 'resources');
  return {
    root,
    cache,
    lock,
    lockPath,
    runtimeLockPath,
    pnpmTgz,
    pnpmBytes,
    pythonArchiveEntry,
    resources,
    payload: join(resources, PRIMARY_RUNTIME_DIR),
    sitePackages: join(resources, PRIMARY_RUNTIME_DIR, 'dependencies', 'python', 'lib', `python${PYTHON_VERSION.split('.').slice(0, 2).join('.')}`, 'site-packages'),
    // Arguments for one staging run; the network is refused so that nothing but the cache can feed it.
    args: (overrides = {}) => ({
      target: HOST,
      output: resources,
      pnpmTgz,
      dshModules,
      cache,
      version: 'v1.2.3-test',
      lockPath,
      runtimeLockPath,
      repoRoot: REPO_ROOT,
      fetchImpl: async (url) => {
        throw new Error(`the network is refused in this test (${url})`);
      },
      wait: async () => {},
      smoke: false,
      ...overrides,
    }),
  };
}

function writeLedger(path, lock) {
  const upstream = { repository: 'deepseek-ai/deepseek-harness', path: 'scripts/primary-runtime/lock.json', sha256: sha256Hex(`${JSON.stringify(lock, undefined, 2)}\n`) };
  writeFileSync(path, `${JSON.stringify({ schema: LEDGER_SCHEMA, upstream, lock }, null, 2)}\n`);
}

test('参数：暂存必填四项，未知参数与缺值即拒，--verify-lock 不与暂存参数同用', () => {
  const full = ['--target', 'mac-arm64', '--output', 'out', '--pnpm-tgz', 'pnpm.tgz', '--dsh-modules', 'node_modules'];
  assert.deepEqual(parseArguments(full), {
    mode: 'stage',
    target: 'mac-arm64',
    output: 'out',
    pnpmTgz: 'pnpm.tgz',
    dshModules: 'node_modules',
    cache: undefined,
    version: undefined,
    lock: undefined,
    runtimeLock: undefined,
    record: undefined,
    stdlibArchive: false,
    json: false,
  });
  assert.equal(parseArguments([...full, '--cache', 'cache', '--version', 'v2', '--lock', 'a.json', '--runtime-lock', 'b.json', '--record', 'c.json', '--json']).json, true);
  // 标准库打包是显式开启的：不开就按上游布局散装暂存。
  assert.equal(parseArguments([...full, '--stdlib-archive']).stdlibArchive, true);
  for (const flag of ['--target', '--output', '--pnpm-tgz', '--dsh-modules']) {
    const index = full.indexOf(flag);
    assert.throws(() => parseArguments([...full.slice(0, index), ...full.slice(index + 2)]), refused('BAD_ARGUMENT'), `${flag} is required`);
    assert.throws(() => parseArguments([...full.slice(0, index), flag]), refused('BAD_ARGUMENT'), `${flag} needs a value`);
    assert.throws(() => parseArguments([...full.slice(0, index), flag, '--json']), refused('BAD_ARGUMENT'), `${flag} does not take another flag as its value`);
  }
  assert.throws(() => parseArguments(['--target', 'mac-arm64', '--no-smoke']), refused('BAD_ARGUMENT'));
  assert.deepEqual(parseArguments(['--verify-lock', '--json']), { mode: 'verify-lock', json: true, target: undefined, output: undefined, pnpmTgz: undefined, dshModules: undefined, cache: undefined, version: undefined, lock: undefined, runtimeLock: undefined, record: undefined, stdlibArchive: false });
  assert.throws(() => parseArguments(['--verify-lock', '--target', 'mac-arm64']), refused('BAD_ARGUMENT'));
  assert.throws(() => parseArguments(['--verify-lock', '--record', 'r.json']), refused('BAD_ARGUMENT'));
  assert.throws(() => parseArguments(['--verify-lock', '--stdlib-archive']), refused('BAD_ARGUMENT'));
});

test('measure：文件与链接计入个数，链接不计字节，目录不计个数', (t) => {
  const root = temp(t);
  mkdirSync(join(root, 'lib'));
  writeFileSync(join(root, 'a'), 'abc');
  writeFileSync(join(root, 'lib', 'b'), '12345');
  symlinkSync('a', join(root, 'link'));
  assert.deepEqual(measure(root), { fileCount: 3, bytes: 8 });
});

test('仓库台账：内嵌副本与上游逐字节一致，Node 与 .node-version 相同，五个目标与 wheel 齐全（变异证明）', () => {
  const ledger = JSON.parse(readFileSync(LEDGER_PATH, 'utf8'));
  const lock = readPinnedLock(ledger);
  assert.equal(ledger.schema, LEDGER_SCHEMA);
  assert.equal(ledger.upstream.sha256, sha256Hex(`${JSON.stringify(lock, undefined, 2)}\n`), 'the embedded lock is exactly the upstream file the ledger names');
  assert.equal(lock.nodeVersion, readFileSync(join(REPO_ROOT, '.node-version'), 'utf8').trim(), 'the payload runs the Node this repository is built with');
  assert.deepEqual(Object.keys(lock.targets), Object.keys(TARGETS));
  for (const artifact of Object.values(lock.targets)) {
    assert.equal(artifact.wheels.length, 4, 'each target carries its own binary wheels');
    assert.match(artifact.nodeSha256, /^[0-9a-f]{64}$/u);
    assert.match(artifact.pythonSha256, /^[0-9a-f]{64}$/u);
  }
  assert.equal(lock.wheels.length, 10, 'the pure wheels are shared by every target');
  assert.equal(Object.keys(lock.pythonPackages).length, 14);
  for (const name of ['numpy', 'pandas']) assert.equal(typeof lock.pythonPackages[name], 'string', `${name} is declared, so its test suite can be pruned`);

  // A lock edited by hand cannot pass for upstream's, whichever field is touched.
  const edits = [
    { edit: (copy) => { copy.pythonVersion = '3.13.0'; }, unusable: false },
    { edit: (copy) => { delete copy.targets['linux-arm64']; }, unusable: true },
    { edit: (copy) => { copy.targets['mac-arm64'].nodeSha256 = '0'.repeat(64); }, unusable: false },
    { edit: (copy) => { copy.wheels.pop(); }, unusable: false },
    { edit: (copy) => { copy.targets['win-x64'].wheels = []; }, unusable: false },
    { edit: (copy) => { copy.targets['win-x64'].nodeArchive = ''; }, unusable: true },
  ];
  for (const { edit, unusable } of edits) {
    const tampered = structuredClone(ledger);
    edit(tampered.lock);
    assert.throws(() => readPinnedLock(tampered), refused('LOCK_TAMPERED'));
    // Even with the digest brought in line with the edit, a lock that cannot build every target is refused.
    tampered.upstream.sha256 = sha256Hex(`${JSON.stringify(tampered.lock, undefined, 2)}\n`);
    if (unusable) assert.throws(() => readPinnedLock(tampered), refused('LOCK_INVALID'));
    // A consistent lock is a lock; only the comparison with upstream says whose it is.
    else assert.equal(readPinnedLock(tampered), tampered.lock);
  }
});

test('lockedArchives：下载清单按上游构建器的方式推导', () => {
  const lock = readPinnedLock(JSON.parse(readFileSync(LEDGER_PATH, 'utf8')));
  const archives = lockedArchives(lock, 'mac-arm64');
  assert.equal(archives.length, 16, 'one Node.js archive, one CPython archive, four target wheels, ten shared wheels');
  assert.equal(archives[0].url, `https://nodejs.org/dist/v${lock.nodeVersion}/node-v${lock.nodeVersion}-darwin-arm64.tar.gz`);
  assert.equal(archives[0].sha256, lock.targets['mac-arm64'].nodeSha256);
  assert.equal(archives[1].url, `https://github.com/astral-sh/python-build-standalone/releases/download/${lock.pythonRelease}/cpython-${lock.pythonVersion}%2B${lock.pythonRelease}-aarch64-apple-darwin-install_only_stripped.tar.gz`);
  assert.equal(archives[1].sha256, lock.targets['mac-arm64'].pythonSha256);
  assert.equal(archives.filter((archive) => archive.kind === 'wheel').length, 14);
  assert.equal(new Set(archives.map((archive) => archive.name)).size, archives.length, 'no two archives share a name');
  assert.throws(() => lockedArchives(lock, 'mac-arm'), refused('BAD_TARGET'));
});

test('--verify-lock：与上游同版本的文件一致则通过，不一致或取不到即停', async () => {
  const ledger = JSON.parse(readFileSync(LEDGER_PATH, 'utf8'));
  const upstreamBytes = `${JSON.stringify(ledger.lock, undefined, 2)}\n`;
  const requested = [];
  const serving = (status, body) => async (url) => {
    requested.push(url);
    return { ok: status === 200, status, arrayBuffer: async () => Buffer.from(body) };
  };
  const record = await verifyPinnedLock({ lockPath: LEDGER_PATH, dshVersion: '0.0.0-probe', fetchImpl: serving(200, upstreamBytes) });
  assert.equal(record.sha256, ledger.upstream.sha256);
  assert.deepEqual(requested, ['https://raw.githubusercontent.com/deepseek-ai/deepseek-harness/dsh-v0.0.0-probe/scripts/primary-runtime/lock.json'], 'the tag follows the dsh version this repository is on');
  await assert.rejects(verifyPinnedLock({ lockPath: LEDGER_PATH, dshVersion: '0.0.0-probe', fetchImpl: serving(200, '{}\n') }), refused('LOCK_DRIFT'));
  await assert.rejects(verifyPinnedLock({ lockPath: LEDGER_PATH, dshVersion: '0.0.0-probe', fetchImpl: serving(404, '') }), refused('LOCK_SOURCE_UNREACHABLE'));
  await assert.rejects(verifyPinnedLock({ lockPath: LEDGER_PATH, dshVersion: '0.0.0-probe', fetchImpl: async () => { throw new Error('ECONNRESET'); } }), /ECONNRESET/u);
  await assert.rejects(verifyPinnedLock({ lockPath: LEDGER_PATH, dshVersion: '', fetchImpl: serving(200, upstreamBytes) }), refused('BAD_ARGUMENT'));
  await assert.rejects(verifyPinnedLock({ lockPath: join(REPO_ROOT, 'no-such-ledger.json'), dshVersion: '0.0.0-probe', fetchImpl: serving(200, upstreamBytes) }), refused('LOCK_MISSING'));
});

test('载荷布局：runtime.json 与上游工具读取的三个解释器落在暂存目录', { skip: !POSIX }, async (t) => {
  const f = fixture(t);
  const record = await stagePrimaryRuntime(f.args());
  const manifest = JSON.parse(readFileSync(join(f.payload, 'runtime.json'), 'utf8'));
  assert.equal(record.schema, 'heluo-primary-runtime-staging/1');
  assert.equal(record.target, HOST);
  assert.equal(record.payload.directory, PRIMARY_RUNTIME_DIR);
  assert.equal(manifest.desktopVersion, 'v1.2.3-test');
  assert.equal(manifest.platform, process.platform);
  assert.equal(manifest.python, PYTHON_VERSION);
  assert.equal(manifest.node, process.versions.node);
  assert.equal(manifest.pnpm, PNPM_VERSION);
  assert.deepEqual(manifest.pythonPackages, PYTHON_PACKAGES);
  assert.equal(manifest.payloadDigest, record.payloadDigest);
  assert.equal(record.node.version, process.versions.node);
  assert.equal(record.python.version, PYTHON_VERSION);
  assert.equal(record.wheels.length, 4);
  assert.equal(record.smoke.status, 'not-run');
  // The paths the tool derives for the locked dsh are where the entries are.
  const paths = helpers.workspaceDependencyPaths(f.payload, manifest);
  assert.equal(existsSync(paths.python), true, 'python');
  assert.equal(existsSync(paths.node), true, 'node');
  assert.equal(existsSync(paths.pnpm), true, 'pnpm');
  assert.equal(existsSync(join(paths.pythonPackages, 'numpy', '__init__.py')), true, 'the wheels are unpacked into site-packages');
  assert.equal(readFileSync(paths.python, 'utf8'), readFileSync(join(f.root, 'python-source', 'bin', 'python3.12'), 'utf8'));
  // The aliases stay relative links: a copy would not find the standard library next to itself.
  for (const name of ['python', 'python3']) {
    assert.equal(lstatSync(join(f.payload, 'dependencies', 'python', 'bin', name)).isSymbolicLink(), true, name);
    assert.equal(readlinkSync(join(f.payload, 'dependencies', 'python', 'bin', name)), 'python3.12');
  }
  assert.equal(lstatSync(join(f.payload, 'dependencies', 'python', 'bin', 'python3.12')).isFile(), true);
});

test('win-x64 载荷布局：从 Windows Node zip 根目录取 node.exe 落到 bin/node.exe，并跳过非 Windows 主机冒烟（回归）', { skip: !POSIX }, async (t) => {
  const buildWinFixture = (nodeEntries, pythonDirs = PYTHON_PRUNED_DIRS, pythonFiles = PYTHON_PRUNED_FILES) => {
    const f = fixture(t);
    const root = temp(t);
    const cache = join(root, 'win-cache');
    mkdirSync(cache, { recursive: true });
    const nodeVersion = process.versions.node;
    const nodeRoot = `node-v${nodeVersion}-win-x64`;
    const nodeBytes = writeZip(nodeEntries(nodeRoot));
    const nodeEntry = cached(cache, nodeBytes, `https://nodejs.example.invalid/dist/v${nodeVersion}/${nodeRoot}.zip`);

    const pythonSource = join(root, 'win-python');
    mkdirSync(join(pythonSource, 'Lib', 'site-packages', 'pip', '__pycache__'), { recursive: true });
    mkdirSync(join(pythonSource, 'Lib', 'site-packages', 'pip-26.2.1.dist-info'), { recursive: true });
    writeFileSync(join(pythonSource, 'python.exe'), 'MZ-standin-python');
    writeFileSync(join(pythonSource, 'Lib', 'os.py'), '# stand-in stdlib\n');
    writeFileSync(join(pythonSource, 'Lib', 'site-packages', 'pip', '__init__.py'), '__version__ = "26.2.1"\n');
    writeFileSync(join(pythonSource, 'Lib', 'site-packages', 'pip', '__pycache__', '__init__.cpython-312.pyc'), 'pyc-bytes');
    writeFileSync(join(pythonSource, 'Lib', 'site-packages', 'pip-26.2.1.dist-info', 'RECORD'), 'pip/__init__.py,sha256=a,21\npip/__pycache__/__init__.cpython-312.pyc,,\npip-26.2.1.dist-info/RECORD,,\n');
    // What the real archive carries beside the interpreter: each directory with a file of its own, and each file of the list.
    for (const directory of pythonDirs) {
      mkdirSync(join(pythonSource, ...directory.split('/')), { recursive: true });
      writeFileSync(join(pythonSource, ...directory.split('/'), 'standin.txt'), PRUNED_FILE);
    }
    mkdirSync(join(pythonSource, 'DLLs'), { recursive: true });
    for (const file of pythonFiles) writeFileSync(join(pythonSource, ...file.split('/')), PRUNED_FILE);
    writeFileSync(join(pythonSource, 'DLLs', '_ssl.pyd'), 'kept: an extension the payload runs\n');
    const pythonArchive = `cpython-${PYTHON_VERSION}+20260901-x86_64-pc-windows-msvc-install_only_stripped.tar.gz`;
    const pythonEntry = cached(cache, archiveTree(pythonSource, 'python', join(root, 'win-python.tgz')), `https://github.example.invalid/astral-sh/python-build-standalone/releases/download/20260901/${pythonArchive}`);

    const winWheels = [numpyWheel(cache), putWheel(cache, 'pandas-3.0.1', [{ path: 'pandas/__init__.py', content: '' }]), putWheel(cache, 'lxml-6.1.3', [{ path: 'lxml/etree.pyd', content: 'pyd' }])];
    const sharedWheels = [putWheel(cache, 'python_docx-1.2.0', [{ path: 'docx/__init__.py', content: '' }])];
    const lock = {
      nodeVersion,
      pythonVersion: PYTHON_VERSION,
      pythonRelease: '20260901',
      targets: {
        ...f.lock.targets,
        'win-x64': {
          nodeArchive: 'win-x64.zip',
          nodeSha256: nodeEntry.sha256,
          pythonTarget: 'x86_64-pc-windows-msvc',
          pythonSha256: pythonEntry.sha256,
          wheels: winWheels.map(({ url, sha256 }) => ({ url, sha256 })),
        },
      },
      wheels: sharedWheels.map(({ url, sha256 }) => ({ url, sha256 })),
      pythonPackages: PYTHON_PACKAGES,
    };
    const lockPath = join(root, 'win-primary-runtime-lock.json');
    writeLedger(lockPath, lock);
    return { f, cache, lockPath };
  };

  // Official Windows Node.js zips keep `node.exe` at `<root>/node.exe`, never `<root>/bin/node.exe`.
  const valid = buildWinFixture((nodeRoot) => [
    { path: `${nodeRoot}/node.exe`, content: 'MZ-standin-node' },
    { path: `${nodeRoot}/LICENSE`, content: 'Node.js MIT\n' },
    { path: `${nodeRoot}/npm.cmd`, content: '@ECHO OFF\n' },
  ]);
  const record = await stagePrimaryRuntime(valid.f.args({ target: 'win-x64', cache: valid.cache, lockPath: valid.lockPath, smoke: process.platform !== 'win32' }));
  const manifest = JSON.parse(readFileSync(join(valid.f.payload, 'runtime.json'), 'utf8'));
  const paths = helpers.workspaceDependencyPaths(valid.f.payload, manifest);
  assert.equal(record.target, 'win-x64');
  assert.equal(record.smoke.status, 'skipped');
  assert.equal(manifest.platform, 'win32');
  assert.equal(readFileSync(paths.node, 'utf8'), 'MZ-standin-node');
  assert.equal(existsSync(join(valid.f.payload, 'dependencies', 'node', 'LICENSE')), false, 'the licence of the distribution does not travel with the payload');
  assert.equal(existsSync(join(valid.f.payload, 'dependencies', 'node', 'npm.cmd')), false);
  assert.equal(readFileSync(paths.python, 'utf8'), 'MZ-standin-python');
  assert.equal(existsSync(join(paths.pythonPackages, 'numpy', '__init__.py')), true);
  // What nothing in the payload runs is left out of the Windows payload, and the record says what: the directories, then the single files.
  const pruned = [...PYTHON_PRUNED_DIRS, ...PYTHON_PRUNED_FILES];
  assert.deepEqual(record.prunedPython, pruned.map((path) => ({ path, files: 1, bytes: PRUNED_FILE.length })));
  const pythonHome = join(valid.f.payload, 'dependencies', 'python');
  for (const path of pruned) assert.equal(existsSync(join(pythonHome, ...path.split('/'))), false, path);
  assert.equal(readFileSync(join(pythonHome, 'DLLs', '_ssl.pyd'), 'utf8'), 'kept: an extension the payload runs\n', 'an extension not on the list stays');
  assert.equal(readFileSync(join(pythonHome, 'Lib', 'os.py'), 'utf8'), '# stand-in stdlib\n', 'the standard library itself stays');
  assert.deepEqual(record.prunedSitePackagesBytecode, { directories: 1, files: 1, bytes: 'pyc-bytes'.length });
  assert.equal(existsSync(join(paths.pythonPackages, 'pip', '__pycache__')), false, 'pre-compiled pip bytecode cache is pruned');
  assert.equal(existsSync(join(paths.pythonPackages, 'pip', '__init__.py')), true, 'pip runtime source stays');
  assert.equal(readFileSync(join(paths.pythonPackages, 'pip-26.2.1.dist-info', 'RECORD'), 'utf8'), 'pip/__init__.py,sha256=a,21\npip-26.2.1.dist-info/RECORD,,\n');

  // Reverse: a Windows zip missing `<root>/node.exe` (e.g. only under `bin/`) fails closed.
  const wrongLayout = buildWinFixture((nodeRoot) => [
    { path: `${nodeRoot}/bin/node.exe`, content: 'MZ-standin-node' },
    { path: `${nodeRoot}/LICENSE`, content: 'Node.js MIT\n' },
  ]);
  await assert.rejects(
    stagePrimaryRuntime(wrongLayout.f.args({ target: 'win-x64', cache: wrongLayout.cache, lockPath: wrongLayout.lockPath, smoke: false })),
    (error) => refused('ARCHIVE_LAYOUT_INVALID')(error) && error.message.includes('node.exe'),
  );

  // Reverse: an archive without one of the listed directories is not the archive the list describes. Staging stops and leaves nothing.
  const withoutTcl = buildWinFixture(
    (nodeRoot) => [
      { path: `${nodeRoot}/node.exe`, content: 'MZ-standin-node' },
      { path: `${nodeRoot}/LICENSE`, content: 'Node.js MIT\n' },
    ],
    PYTHON_PRUNED_DIRS.filter((path) => path !== 'tcl'),
  );
  await assert.rejects(
    stagePrimaryRuntime(withoutTcl.f.args({ target: 'win-x64', cache: withoutTcl.cache, lockPath: withoutTcl.lockPath, smoke: false })),
    (error) => refused('ARCHIVE_LAYOUT_INVALID')(error) && error.message.includes('python/tcl'),
  );
  assert.equal(existsSync(withoutTcl.f.payload), false, 'a refused staging leaves no payload');

  // Reverse: the same for one of the listed files.
  const withoutBridge = buildWinFixture(
    (nodeRoot) => [
      { path: `${nodeRoot}/node.exe`, content: 'MZ-standin-node' },
      { path: `${nodeRoot}/LICENSE`, content: 'Node.js MIT\n' },
    ],
    PYTHON_PRUNED_DIRS,
    PYTHON_PRUNED_FILES.filter((path) => path !== 'DLLs/_tkinter.pyd'),
  );
  await assert.rejects(
    stagePrimaryRuntime(withoutBridge.f.args({ target: 'win-x64', cache: withoutBridge.cache, lockPath: withoutBridge.lockPath, smoke: false })),
    (error) => refused('ARCHIVE_LAYOUT_INVALID')(error) && error.message.includes('python/DLLs/_tkinter.pyd file'),
  );
  assert.equal(existsSync(withoutBridge.f.payload), false, 'a refused staging leaves no payload');
});

test('Windows、macOS 与 Linux 解释器带着而载荷用不到的目录与文件不随包：先逐个核对再删除，缺一个或有一个名不符实即停且一个都不删；未知平台不动（正反向）', (t) => {
  const build = (directories, files = PYTHON_PRUNED_FILES) => {
    const python = join(temp(t), 'python');
    mkdirSync(join(python, 'Lib'), { recursive: true });
    mkdirSync(join(python, 'DLLs'), { recursive: true });
    writeFileSync(join(python, 'python.exe'), 'MZ');
    writeFileSync(join(python, 'Lib', 'os.py'), '# the standard library itself\n');
    writeFileSync(join(python, 'DLLs', '_ssl.pyd'), 'kept\n');
    for (const directory of directories) {
      mkdirSync(join(python, ...directory.split('/')), { recursive: true });
      writeFileSync(join(python, ...directory.split('/'), 'file.txt'), 'x'.repeat(10));
    }
    for (const file of files) writeFileSync(join(python, ...file.split('/')), 'x'.repeat(10));
    return python;
  };
  const at = (python, path) => join(python, ...path.split('/'));
  const listed = [...PYTHON_PRUNED_DIRS, ...PYTHON_PRUNED_FILES];

  const windows = build(PYTHON_PRUNED_DIRS);
  assert.deepEqual(prunePythonRuntime(windows, 'win32'), listed.map((path) => ({ path, files: 1, bytes: 10 })));
  for (const path of listed) assert.equal(existsSync(at(windows, path)), false, path);
  assert.equal(existsSync(join(windows, 'Lib', 'os.py')), true, 'the standard library stays');
  assert.equal(existsSync(join(windows, 'DLLs', '_ssl.pyd')), true, 'an extension that is not on the list stays');
  assert.equal(existsSync(join(windows, 'python.exe')), true, 'the interpreter stays');

  // Without one of them the archive is another one than the list describes: nothing is removed, not even what is there.
  // The directories are checked before the files, and a file missing at the end of its list costs none of the directories either.
  for (const [missing, message] of [
    ['tcl', 'python/tcl directory'],
    ['DLLs/tk86t.dll', 'python/DLLs/tk86t.dll file'],
  ]) {
    const partial = build(PYTHON_PRUNED_DIRS.filter((path) => path !== missing), PYTHON_PRUNED_FILES.filter((path) => path !== missing));
    assert.throws(() => prunePythonRuntime(partial, 'win32'), (error) => refused('ARCHIVE_LAYOUT_INVALID')(error) && error.message.includes(message));
    for (const path of listed.filter((path) => path !== missing)) assert.equal(existsSync(at(partial, path)), true, `${path} stays when the list does not fit`);
  }

  // Something that is there but not what the list says is refused the same way, wherever it stands in the list:
  // as the last of the directories it must not cost the six before it, and as the last of the files none of the
  // directories. A link is neither: removing it would leave the tree it points to, which the record would count as removed.
  const lastFile = PYTHON_PRUNED_FILES.at(-1);
  const cases = [
    ['a file', (python, replaced) => writeFileSync(at(python, replaced), 'not a directory\n'), 'tcl'],
    ['a file', (python, replaced) => writeFileSync(at(python, replaced), 'not a directory\n'), 'Lib/tkinter'],
    ['a directory', (python, replaced) => mkdirSync(at(python, replaced)), lastFile],
  ];
  if (POSIX) {
    cases.push(['a link', (python, replaced) => symlinkSync(join(python, 'elsewhere'), at(python, replaced), 'dir'), 'Lib/tkinter']);
    cases.push(['a link', (python, replaced) => symlinkSync(join(python, 'elsewhere-file'), at(python, replaced), 'file'), lastFile]);
  }
  for (const [kind, place, replaced] of cases) {
    const wrong = build(PYTHON_PRUNED_DIRS.filter((path) => path !== replaced), PYTHON_PRUNED_FILES.filter((path) => path !== replaced));
    mkdirSync(join(wrong, 'elsewhere'));
    writeFileSync(join(wrong, 'elsewhere-file'), 'the target of a link\n');
    place(wrong, replaced);
    assert.throws(
      () => prunePythonRuntime(wrong, 'win32'),
      (error) => refused('ARCHIVE_LAYOUT_INVALID')(error) && error.message.includes(`python/${replaced}`),
      `${kind} as ${replaced} is refused with the path named`,
    );
    for (const path of [...listed.filter((path) => path !== replaced), replaced, 'elsewhere', 'elsewhere-file']) {
      assert.equal(existsSync(at(wrong, path)), true, `${path} stays when ${replaced} is ${kind}`);
    }
  }

  // POSIX platforms (`darwin` and `linux` x64/arm64) also fail-closed prune Tcl/Tk 9.0, GUI stdlib, headers, and _tkinter.
  const buildPosix = (platform, arch, directories = PYTHON_PRUNED_POSIX_DIRS, files = platform === 'darwin' ? PYTHON_PRUNED_DARWIN_FILES : PYTHON_PRUNED_LINUX_FILES[arch]) => {
    const python = join(temp(t), `python-${platform}-${arch}`);
    mkdirSync(join(python, 'bin'), { recursive: true });
    mkdirSync(join(python, 'lib', 'python3.12', 'lib-dynload'), { recursive: true });
    writeFileSync(join(python, 'bin', 'python3.12'), '#!/bin/sh\n');
    writeFileSync(join(python, 'lib', 'python3.12', 'os.py'), '# the standard library itself\n');
    writeFileSync(join(python, 'lib', 'python3.12', 'lib-dynload', '_ssl.so'), 'kept\n');
    if (platform === 'darwin') {
      writeFileSync(join(python, 'lib', 'libpython3.12.dylib'), 'kept-libpython\n');
    } else {
      writeFileSync(join(python, 'lib', 'libpython3.12.so.1.0'), 'kept-libpython\n');
      writeFileSync(join(python, 'lib', 'libpython3.so'), 'kept-libpython3\n');
      mkdirSync(join(python, 'share', 'terminfo'), { recursive: true });
      writeFileSync(join(python, 'share', 'terminfo', 'xterm'), 'terminfo\n');
    }
    for (const directory of directories) {
      mkdirSync(join(python, ...directory.split('/')), { recursive: true });
      writeFileSync(join(python, ...directory.split('/'), 'file.txt'), 'x'.repeat(10));
    }
    for (const file of files) {
      mkdirSync(dirname(join(python, ...file.split('/'))), { recursive: true });
      writeFileSync(join(python, ...file.split('/')), 'x'.repeat(10));
    }
    return python;
  };

  for (const [platform, arch, keptFiles, missingDir, missingFile] of [
    ['darwin', 'arm64', ['lib/libpython3.12.dylib'], 'lib/tk9.0', 'lib/libtcl9tk9.0.dylib'],
    ['darwin', 'x64', ['lib/libpython3.12.dylib'], 'lib/tcl9.0', 'lib/python3.12/lib-dynload/_tkinter.cpython-312-darwin.so'],
    ['linux', 'x64', ['lib/libpython3.12.so.1.0', 'lib/libpython3.so', 'share/terminfo/xterm'], 'lib/tk9.0', 'lib/python3.12/lib-dynload/_tkinter.cpython-312-x86_64-linux-gnu.so'],
    ['linux', 'arm64', ['lib/libpython3.12.so.1.0', 'lib/libpython3.so', 'share/terminfo/xterm'], 'lib/tcl9', 'lib/python3.12/lib-dynload/_tkinter.cpython-312-aarch64-linux-gnu.so'],
  ]) {
    const posixFiles = platform === 'darwin' ? PYTHON_PRUNED_DARWIN_FILES : PYTHON_PRUNED_LINUX_FILES[arch];
    const posixListed = [...PYTHON_PRUNED_POSIX_DIRS, ...posixFiles];
    const okTree = buildPosix(platform, arch);
    assert.deepEqual(prunePythonRuntime(okTree, platform, arch), posixListed.map((path) => ({ path, files: 1, bytes: 10 })));
    for (const path of posixListed) assert.equal(existsSync(at(okTree, path)), false, `${platform}-${arch}: ${path} pruned`);
    for (const kept of [...keptFiles, 'lib/python3.12/os.py', 'lib/python3.12/lib-dynload/_ssl.so', 'bin/python3.12']) {
      assert.equal(existsSync(at(okTree, kept)), true, `${platform}-${arch}: ${kept} preserved`);
    }

    const noDir = buildPosix(platform, arch, PYTHON_PRUNED_POSIX_DIRS.filter((path) => path !== missingDir), posixFiles);
    assert.throws(() => prunePythonRuntime(noDir, platform, arch), (error) => refused('ARCHIVE_LAYOUT_INVALID')(error) && error.message.includes(`python/${missingDir} directory`));
    for (const path of posixListed.filter((p) => p !== missingDir)) assert.equal(existsSync(at(noDir, path)), true);

    const noFile = buildPosix(platform, arch, PYTHON_PRUNED_POSIX_DIRS, posixFiles.filter((path) => path !== missingFile));
    assert.throws(() => prunePythonRuntime(noFile, platform, arch), (error) => refused('ARCHIVE_LAYOUT_INVALID')(error) && error.message.includes(`python/${missingFile} file`));
    for (const path of posixListed.filter((p) => p !== missingFile)) assert.equal(existsSync(at(noFile, path)), true);

    if (POSIX) {
      const symlinked = buildPosix(platform, arch, PYTHON_PRUNED_POSIX_DIRS, posixFiles.filter((path) => path !== missingFile));
      writeFileSync(join(symlinked, 'link-target'), 'x\n');
      symlinkSync(join(symlinked, 'link-target'), at(symlinked, missingFile));
      assert.throws(() => prunePythonRuntime(symlinked, platform, arch), (error) => refused('ARCHIVE_LAYOUT_INVALID')(error) && error.message.includes(`python/${missingFile} file`));
      for (const path of posixListed) assert.equal(existsSync(at(symlinked, path)), true);
    }
  }

  // Wrong Linux arch archive is refused fail-closed before deleting anything.
  const wrongArch = buildPosix('linux', 'arm64');
  assert.throws(
    () => prunePythonRuntime(wrongArch, 'linux', 'x64'),
    (error) => refused('ARCHIVE_LAYOUT_INVALID')(error) && error.message.includes('_tkinter.cpython-312-x86_64-linux-gnu.so'),
  );
  assert.equal(existsSync(at(wrongArch, 'include/file.txt')), true);

  // Unknown platforms are left untouched.
  const other = build(PYTHON_PRUNED_DIRS);
  assert.deepEqual(prunePythonRuntime(other, 'freebsd', 'x64'), []);
  assert.equal(existsSync(at(other, 'tcl', 'file.txt')), true);
  assert.equal(existsSync(at(other, PYTHON_PRUNED_FILES[0])), true);
});

test('只有解释器进入载荷：Node.js 发行包里的其余成员不随包，许可证也在其中', { skip: !POSIX }, async (t) => {
  const f = fixture(t);
  await stagePrimaryRuntime(f.args());
  const node = join(f.payload, 'dependencies', 'node');
  assert.equal(readdirSync(node).sort().join(','), 'bin,node_modules', 'the interpreter and the reserved packages directory, nothing else');
  assert.equal(existsSync(join(node, 'LICENSE')), false, 'the licence of the distribution does not travel with the payload');
  assert.equal(existsSync(join(node, 'share')), false, 'the documentation of the distribution is left out');
  assert.equal(statSync(join(node, 'bin', 'node')).isFile(), true, 'the interpreter is a file, not a link into the cache');
});

test('载荷摘要只取决于输入：同样的输入两次暂存得到同一棵树，换载体版本只改 runtime.json', { skip: !POSIX }, async (t) => {
  const f = fixture(t);
  const first = await stagePrimaryRuntime(f.args());
  const again = await stagePrimaryRuntime(f.args());
  assert.equal(again.payloadDigest, first.payloadDigest);
  assert.deepEqual(again.payload, first.payload, 'staging the same inputs twice leaves the same tree');
  const reversioned = await stagePrimaryRuntime(f.args({ version: 'v9.9.9-other' }));
  assert.equal(reversioned.payloadDigest, first.payloadDigest, 'the digest names the inputs, not the carrier');
  assert.equal(reversioned.payload.fileCount, first.payload.fileCount);
  // The manifest is the one file that names the carrier; a longer version makes it exactly that much longer.
  assert.equal(reversioned.payload.bytes - first.payload.bytes, 'v9.9.9-other'.length - 'v1.2.3-test'.length);
  assert.equal(JSON.parse(readFileSync(join(f.payload, 'runtime.json'), 'utf8')).desktopVersion, 'v9.9.9-other');
});

test('缓存里的归档不符摘要时不被使用，改取锁定的字节后缓存被修正（变异证明）', { skip: !POSIX }, async (t) => {
  const f = fixture(t);
  const cachedPath = join(f.cache, f.pythonArchiveEntry.sha256);
  writeFileSync(cachedPath, Buffer.from(f.pythonArchiveEntry.bytes).fill(0, 0, 64));
  const served = [];
  const record = await stagePrimaryRuntime(f.args({
    fetchImpl: async (url) => {
      served.push(url);
      if (url !== lockedArchives(f.lock, HOST).find((archive) => archive.kind === 'python').url) throw new Error(`unexpected request for ${url}`);
      return { ok: true, arrayBuffer: async () => f.pythonArchiveEntry.bytes };
    },
  }));
  assert.deepEqual(served, [lockedArchives(f.lock, HOST).find((archive) => archive.kind === 'python').url], 'only the archive that failed its digest is fetched');
  assert.equal(sha256Hex(readFileSync(cachedPath)), f.pythonArchiveEntry.sha256, 'the cache holds the verified bytes again');
  assert.equal(record.python.sha256, f.pythonArchiveEntry.sha256);
});

test('反向：取到的字节与锁不符即停，缓存与输出里都不留东西', { skip: !POSIX }, async (t) => {
  const f = fixture(t);
  const requested = [];
  await assert.rejects(stagePrimaryRuntime(f.args({
    cache: join(f.root, 'fresh-cache'),
    fetchImpl: async (url) => {
      requested.push(url);
      return { ok: true, arrayBuffer: async () => Buffer.from('not the locked archive') };
    },
  })), refused('ARCHIVE_DIGEST_MISMATCH'));
  assert.equal(requested.length, 1, 'a digest mismatch is not retried: more of the same bytes will not help');
  assert.deepEqual(readdirSync(join(f.root, 'fresh-cache')), [], 'nothing unverified is written into the cache');
  assert.equal(existsSync(f.payload), false);
});

test('反向：传输失败重试有界，放弃后不留输出', { skip: !POSIX }, async (t) => {
  const f = fixture(t);
  const waits = [];
  const requested = [];
  await assert.rejects(stagePrimaryRuntime(f.args({
    cache: join(f.root, 'fresh-cache'),
    fetchImpl: async (url) => {
      requested.push(url);
      throw new Error('ECONNRESET');
    },
    wait: async (ms) => { waits.push(ms); },
  })), refused('ARCHIVE_DOWNLOAD_FAILED'));
  assert.equal(requested.length, 4, 'four attempts');
  assert.deepEqual(waits, [2000, 4000, 8000], 'a growing pause between attempts, none after the last');
  assert.equal(existsSync(f.payload), false);
});

test('反向：pnpm 归档不是 runtime-lock 锁定的那一个即停（变异证明）', { skip: !POSIX }, async (t) => {
  const f = fixture(t);
  // The same file edited after the ledger was written.
  writeFileSync(f.pnpmTgz, Buffer.from(f.pnpmBytes).fill(1, f.pnpmBytes.length - 64));
  await assert.rejects(stagePrimaryRuntime(f.args()), refused('STAGE_DIGEST_MISMATCH'));
  await assert.rejects(stagePrimaryRuntime(f.args({ pnpmTgz: join(f.root, 'missing.tgz') })), refused('PNPM_TGZ_MISSING'));
  await assert.rejects(stagePrimaryRuntime(f.args({ pnpmTgz: undefined })), refused('PNPM_TGZ_MISSING'));
  const ledger = JSON.parse(readFileSync(f.runtimeLockPath, 'utf8'));
  delete ledger.pnpm.sha256;
  writeFileSync(f.runtimeLockPath, JSON.stringify(ledger));
  await assert.rejects(stagePrimaryRuntime(f.args()), refused('LOCK_INVALID'));
  assert.equal(existsSync(f.payload), false);
});

test('pnpm：别的目标的原生包被裁掉，本目标与无约束的保留，.bin 不被当作包', { skip: !POSIX }, async (t) => {
  const f = fixture(t);
  const record = await stagePrimaryRuntime(f.args());
  const modules = join(f.payload, 'dependencies', 'pnpm', 'dist', 'node_modules');
  assert.equal(record.pnpm.version, PNPM_VERSION);
  assert.deepEqual(record.pnpm.pruned, ['@reflink/reflink-there', 'reflink-not-here']);
  assert.equal(existsSync(join(modules, '@reflink', 'reflink-here')), true);
  assert.equal(existsSync(join(modules, '@reflink', 'reflink-there')), false);
  assert.equal(existsSync(join(modules, 'reflink-anywhere')), true);
  assert.equal(existsSync(join(modules, 'reflink-not-here')), false);
  assert.equal(existsSync(join(modules, '.bin', 'pnpm')), true, 'the command shims are left alone');
  assert.equal(existsSync(join(f.payload, 'dependencies', 'pnpm', 'bin', 'pnpm.mjs')), true);
  assert.equal(statSync(join(f.payload, 'dependencies', 'pnpm', 'bin', 'pnpm.mjs')).mode & 0o777, 0o755);
});

test('反向：pnpm 自带包的清单不可读，或平台约束不是字符串数组即停', { skip: !POSIX }, async (t) => {
  const invalid = fixture(t, { native: { 'reflink-bad': { os: 'darwin' } } });
  await assert.rejects(stagePrimaryRuntime(invalid.args()), refused('PNPM_MANIFEST_INVALID'));
  const unreadable = fixture(t, { native: { 'reflink-no-manifest': { manifest: false } } });
  await assert.rejects(stagePrimaryRuntime(unreadable.args()), refused('PNPM_MANIFEST_INVALID'));
  assert.equal(existsSync(invalid.payload), false);
  assert.equal(existsSync(unreadable.payload), false);
});

test('反向：wheel 要求载荷给不了的安装路径即停', { skip: !POSIX }, async (t) => {
  // `purelib` is where an installer would redirect files; nothing here does that.
  const f = fixture(t, {
    extraWheel: (cache) => putWheel(cache, 'six-1.17.0', [
      { path: 'six-1.17.0.data', directory: true },
      { path: 'six-1.17.0.data/purelib/six.py', content: '' },
    ]),
  });
  await assert.rejects(stagePrimaryRuntime(f.args()), (error) => refused('ARCHIVE_UNSUPPORTED')(error) && /six-1\.17\.0\.data\/purelib\/six\.py/u.test(error.message));
  assert.equal(existsSync(f.payload), false);
});

test('numpy 与 pandas 的上游测试目录被裁掉，RECORD 同步且不再带 CRLF；原生扩展保留执行位', { skip: !POSIX }, async (t) => {
  const f = fixture(t, { numpy: { crlf: true } });
  const record = await stagePrimaryRuntime(f.args());
  assert.equal(existsSync(join(f.sitePackages, 'numpy', 'tests')), false);
  assert.equal(existsSync(join(f.sitePackages, 'numpy', '_core', 'tests')), false);
  assert.equal(existsSync(join(f.sitePackages, 'pandas', 'tests')), false);
  assert.equal(existsSync(join(f.sitePackages, 'numpy', '_core', '_multiarray_umath.so')), true, 'the native extension is not a test');
  assert.equal(statSync(join(f.sitePackages, 'numpy', '_core', '_multiarray_umath.so')).mode & 0o777, 0o755, 'the wheel recorded the mode');
  assert.deepEqual(record.prunedPythonTests, ['numpy/_core/tests', 'numpy/tests', 'pandas/tests'], 'every tests directory below both packages, in byte order');
  const rows = readFileSync(join(f.sitePackages, 'numpy-2.3.5.dist-info', 'RECORD'), 'utf8');
  assert.equal(rows.includes('\r'), false);
  assert.equal(rows.includes('/tests/'), false);
  assert.match(rows, /^numpy\/__init__\.py,sha256:0,0$/mu);
  assert.match(rows, /^numpy-2\.3\.5\.dist-info\/RECORD,,$/mu);
  assert.equal(existsSync(join(f.sitePackages, 'python_docx-1.2.0.data', 'scripts', 'docx')), true, 'console scripts a wheel carries are unpacked where it lays them');
});

test('反向：RECORD 不是纯 path,hash,size 行即停，裁剪不建立在误读的记录上', { skip: !POSIX }, async (t) => {
  const f = fixture(t, { numpy: { record: '"numpy/__init__.py",, \nnumpy/tests/test_api.py,,\n' } });
  await assert.rejects(stagePrimaryRuntime(f.args()), refused('ARCHIVE_INVALID'));
  assert.equal(existsSync(f.payload), false);
});

test('反向：暂存的 dsh 闭包里没有布局助手，或它不导出所需函数即停', { skip: !POSIX }, async (t) => {
  const f = fixture(t);
  await assert.rejects(stagePrimaryRuntime(f.args({ dshModules: join(f.root, 'nowhere') })), refused('RUNTIME_HELPER_MISSING'));
  const partial = join(f.root, 'partial', 'node_modules', '@deepseek-ai', 'dsh-tool-workspace-dependencies', 'lib');
  mkdirSync(partial, { recursive: true });
  writeFileSync(join(partial, 'index.js'), 'export const workspaceDependencyPaths = () => ({});\n');
  await assert.rejects(stagePrimaryRuntime(f.args({ dshModules: join(f.root, 'partial', 'node_modules') })), refused('RUNTIME_HELPER_MISSING'));
  await assert.rejects(stagePrimaryRuntime(f.args({ dshModules: undefined })), refused('RUNTIME_HELPER_MISSING'));
});

test('反向：台账里的上游锁被改动即停（变异证明）', { skip: !POSIX }, async (t) => {
  const f = fixture(t);
  const ledger = JSON.parse(readFileSync(f.lockPath, 'utf8'));
  ledger.lock.targets[HOST].pythonSha256 = 'f'.repeat(64);
  writeFileSync(f.lockPath, JSON.stringify(ledger));
  await assert.rejects(stagePrimaryRuntime(f.args()), refused('LOCK_TAMPERED'));
  assert.equal(existsSync(f.payload), false);
});

test('反向：目标名未知，或载体版本为空即停', { skip: !POSIX }, async (t) => {
  const f = fixture(t);
  await assert.rejects(stagePrimaryRuntime(f.args({ target: 'mac-arm' })), refused('BAD_TARGET'));
  await assert.rejects(stagePrimaryRuntime(f.args({ version: '' })), refused('BAD_ARGUMENT'));
});

test('本机构建的载荷要过检查：替身解释器与真实 Node 都被启动，暂存载荷不被写入', { skip: !POSIX }, async (t) => {
  const f = fixture(t, { smoke: true, python: 'dirty' });
  const unrun = await stagePrimaryRuntime(f.args());
  const record = await stagePrimaryRuntime(f.args({ smoke: true }));
  assert.deepEqual(record.smoke, { status: 'passed', node: process.versions.node, pnpm: PNPM_VERSION, python: PYTHON_VERSION });
  assert.deepEqual(record.payload, unrun.payload, 'a payload that passed its checks is the same payload as one that was never run');
  assert.equal(record.payloadDigest, unrun.payloadDigest);
  assert.equal(existsSync(join(f.payload, 'dependencies', 'python', 'bin', 'touched-by-the-checks')), false, 'what the interpreters wrote went into the copy, not into the payload');
});

test('反向：解释器跑不起来时暂存失败，已放好的载荷被撤下', { skip: !POSIX }, async (t) => {
  const f = fixture(t, { smoke: true, python: 'failing' });
  await assert.rejects(stagePrimaryRuntime(f.args({ smoke: true })), refused('SMOKE_FAILED'));
  assert.equal(existsSync(f.payload), false, 'a payload that did not pass its checks is not left where a later step would ship it');
});

test('检查只为构建机自己的目标运行：别的目标不运行并如实记录', { skip: !POSIX }, async (t) => {
  const f = fixture(t, { smoke: true });
  const record = await stagePrimaryRuntime(f.args({ smoke: true }));
  const manifest = JSON.parse(readFileSync(join(f.payload, 'runtime.json'), 'utf8'));
  const scratch = mkdtempSync(join(tmpdir(), 'forge-primary-runtime-scratch-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const foreign = await smokePayload(f.payload, { ...manifest, arch: manifest.arch === 'arm64' ? 'x64' : 'arm64' }, helpers, { scratch, environment: {} });
  assert.equal(foreign.status, 'skipped');
  assert.match(foreign.reason, /checked on that target/u);
  assert.equal(record.smoke.status, 'passed');
  assert.equal(existsSync(join(f.payload, 'runtime.json')), true);
  await assert.rejects(smokePayload(f.payload, manifest, helpers, { environment: {} }), refused('BAD_ARGUMENT'));
});

/** Why the release workflow would not put the right payload into the right installer; empty when it does. */
function workflowProblems(workflow) {
  // A job is everything below its two-space key, up to the next job.
  const jobs = Object.fromEntries(
    workflow.split(/\n  (?=[a-z][\w-]*:[ \t]*\n)/u).slice(1).map((block) => [block.slice(0, block.indexOf(':')), block]),
  );
  // A staged command is a first line ending in a backslash and the lines it is joined to; the one-line lock check is not one.
  const stagings = (block) => [...block.matchAll(/stage-primary-runtime\.mjs[^\n]*\n(?:[^\S\n]+[^\n]*\\\n)+[^\S\n]+[^\n]*/gu)].map((match) => ({ command: match[0], at: match.index }));
  const problems = [];
  const prepare = jobs['run-desktop-runtime-preparation'];
  if (prepare === undefined) {
    problems.push('run-desktop-runtime-preparation: no such job');
  } else {
    const verified = prepare.indexOf('stage-primary-runtime.mjs --verify-lock');
    const packed = prepare.indexOf('prepare-desktop-runtime.mjs --output');
    const uploaded = prepare.indexOf('name: desktop-runtime-artifacts');
    if (!(0 <= verified && verified < packed && packed < uploaded)) {
      problems.push('run-desktop-runtime-preparation: the pinned lock must be compared with upstream before packing and uploading the runtime artifacts');
    }
  }
  // One entry per desktop job of the workflow; a job that is not listed here is not checked.
  for (const [name, target] of [['build-desktop-macos-arm64', 'mac-arm64'], ['build-desktop-windows-x64', 'win-x64'], ['build-desktop-linux-x64-deb', 'linux-x64'], ['build-desktop-linux-arm64-deb', 'linux-arm64']]) {
    const block = jobs[name];
    if (block === undefined) {
      problems.push(`${name}: no such job`);
      continue;
    }
    const commands = stagings(block);
    // The payload is laid out the way the locked dsh reads it, so it is staged once the closure is there, and before the installer.
    if (commands.length === 1) {
      const before = block.indexOf('stage-desktop-payload.mjs');
      const after = block.indexOf('build-desktop-installer.mjs');
      if (!(0 <= before && before < commands[0].at && commands[0].at < after)) {
        problems.push(`${name}: the bundled runtime must be staged after the dsh closure and before the installer`);
      }
    } else {
      problems.push(`${name}: exactly one staging of the bundled runtime`);
    }
    // The downloaded workflow artifact must be re-verified before it is unpacked.
    const downloaded = block.indexOf('name: desktop-runtime-artifacts');
    const reverified = block.indexOf('prepare-desktop-runtime.mjs --verify "$RUNNER_TEMP/desktop-runtime"');
    if (!(0 <= downloaded && downloaded < reverified && reverified < block.indexOf('stage-desktop-payload.mjs'))) {
      problems.push(`${name}: the downloaded runtime artifacts must be re-verified before staging`);
    }
    // Inside the app directory: electron-builder counts the paths it matches from there, and packs only what really lies inside it.
    if (!block.includes('echo "STAGED_DIR=$GITHUB_WORKSPACE/services/forge-desktop/.staged" >> "$GITHUB_ENV"')) {
      problems.push(`${name}: the payload must be staged inside the app directory, as STAGED_DIR`);
    }
    if (!block.includes('--resources "$STAGED_DIR/resources"')) problems.push(`${name}: the installer must be built from the staged payload`);
    for (const flag of [`--target ${target}`, '--output "$STAGED_DIR/resources"', '--pnpm-tgz "$PNPM_TGZ"', '--dsh-modules "$STAGED_DIR/resources/dsh/node_modules"', '--version "$GITHUB_REF_NAME"']) {
      if (commands.length === 1 && !commands[0].command.includes(flag)) problems.push(`${name}: the staging must pass ${flag}`);
    }
    // The standard library archive is packed on native runners (`build-desktop-macos-arm64`, `build-desktop-windows-x64`, `build-desktop-linux-x64-deb`),
    // while cross-built `build-desktop-linux-arm64-deb` runs on x64 and keeps loose stdlib.
    const expectsStdlibArchive = name === 'build-desktop-macos-arm64' || name === 'build-desktop-windows-x64' || name === 'build-desktop-linux-x64-deb';
    if (commands.length === 1 && commands[0].command.includes('--stdlib-archive') !== expectsStdlibArchive) {
      problems.push(`${name}: ${expectsStdlibArchive ? 'native staging must pack the standard library with --stdlib-archive' : 'cross-built staging must not pass --stdlib-archive'}`);
    }
  }
  return problems;
}

test('流水线契约：前置任务核对台账并分发运行时制品，四个桌面任务复审后按目标暂存运行时，暂存位于应用目录之内', () => {
  const workflow = readFileSync(join(REPO_ROOT, '.github', 'workflows', 'release-bundle.yml'), 'utf8');
  assert.deepEqual(workflowProblems(workflow), []);
});

test('反向：流水线里运行时暂缺的任何一环都被识别（变异证明）', () => {
  const workflow = readFileSync(join(REPO_ROOT, '.github', 'workflows', 'release-bundle.yml'), 'utf8');
  const variants = [
    ['the lock is not compared with upstream', workflow.replace('      - name: Verify the pinned runtime lock against upstream\n        run: node scripts/stage-primary-runtime.mjs --verify-lock\n', ''), /run-desktop-runtime-preparation: the pinned lock must be compared with upstream/u],
    ['the macOS job does not re-verify its downloaded runtime artifacts', workflow.replace('          node scripts/prepare-desktop-runtime.mjs --verify "$RUNNER_TEMP/desktop-runtime" --github-env "$GITHUB_ENV" --github-summary "$GITHUB_STEP_SUMMARY"\n', ''), /build-desktop-macos-arm64: the downloaded runtime artifacts must be re-verified/u],
    ['the Windows job builds the wrong payload', workflow.replace(/(stage-primary-runtime\.mjs[^\n]*\n\s+)--target win-x64/u, '$1--target linux-x64'), /build-desktop-windows-x64: the staging must pass --target win-x64/u],
    ['the macOS job stages before the dsh closure', workflow.replace(/(      - name: Stage the desktop payload\n(?:        [^\n]*\n)*?)(      - name: Stage the bundled runtime\n        run: \|\n(?:[^\n]*\n)*?[^\n]*primary-runtime-record\.json"(?: \\\n[^\n]*--stdlib-archive)?\n)/u, '$2$1'), /build-desktop-macos-arm64: the bundled runtime must be staged after the dsh closure/u],
    ['the runtime is not staged at all', workflow.replace(/      - name: Stage the bundled runtime\n        run: \|\n(?:[^\n]*\n)*?[^\n]*primary-runtime-record\.json"(?: \\\n[^\n]*--stdlib-archive)?\n/u, ''), /build-desktop-macos-arm64: exactly one staging/u],
    ['the payload is staged outside the app directory', workflow.replaceAll('echo "STAGED_DIR=$GITHUB_WORKSPACE/services/forge-desktop/.staged"', 'echo "STAGED_DIR=$RUNNER_TEMP/staged"'), /build-desktop-macos-arm64: the payload must be staged inside the app directory/u],
    ['only one Linux job stages outside the app directory', workflow.replace(/(  build-desktop-linux-arm64-deb:\n(?:[^\n]*\n)*?[^\S\n]*)echo "STAGED_DIR=\$GITHUB_WORKSPACE\/services\/forge-desktop\/\.staged"/u, '$1echo "STAGED_DIR=$RUNNER_TEMP/staged"'), /build-desktop-linux-arm64-deb: the payload must be staged inside the app directory/u],
    ['the installer is built from somewhere else', workflow.replace('--resources "$STAGED_DIR/resources"', '--resources "$RUNNER_TEMP/staged/resources"'), /build-desktop-macos-arm64: the installer must be built from the staged payload/u],
    ['the Windows job leaves the standard library loose', workflow.replace(/(  build-desktop-windows-x64:\n[\s\S]*?primary-runtime-record\.json" \\\n\s+)--stdlib-archive\n/u, '$1--record-unused\n'), /build-desktop-windows-x64: native staging must pack the standard library with --stdlib-archive/u],
    ['the macOS job leaves the standard library loose', workflow.replace(/(  build-desktop-macos-arm64:\n[\s\S]*?primary-runtime-record\.json" \\\n\s+)--stdlib-archive\n/u, '$1--record-unused\n'), /build-desktop-macos-arm64: native staging must pack the standard library with --stdlib-archive/u],
    ['the Linux x64 job leaves the standard library loose', workflow.replace(/(  build-desktop-linux-x64-deb:\n[\s\S]*?primary-runtime-record\.json" \\\n\s+)--stdlib-archive\n/u, '$1--record-unused\n'), /build-desktop-linux-x64-deb: native staging must pack the standard library with --stdlib-archive/u],
    ['the Linux arm64 cross-build job passes --stdlib-archive', workflow.replace(/(  build-desktop-linux-arm64-deb:\n[\s\S]*?primary-runtime-record\.json")\n/u, '$1 \\\n            --stdlib-archive\n'), /build-desktop-linux-arm64-deb: cross-built staging must not pass --stdlib-archive/u],
  ];
  for (const [label, variant, pattern] of variants) {
    assert.notEqual(variant, workflow, `${label}: the mutation must change the workflow`);
    const problems = workflowProblems(variant);
    assert.ok(problems.some((problem) => pattern.test(problem)), `${label}: ${problems.join('; ') || 'no problem reported'}`);
  }
});

test('反向：Windows 上的 tar 必须带 --force-local——GNU tar 把 `C:` 盘符路径当远程主机（回归 v0.1.16 远端失败）', () => {
  // The Windows job hands `tar` absolute paths like `D:\a\_temp\...`; without the option GNU tar
  // tries to connect to a host named `C` instead of reading the archive, which is how v0.1.16 failed.
  assert.deepEqual(tarPlatformOptions('win32'), ['--force-local']);
  assert.deepEqual(tarPlatformOptions('darwin'), [], 'BSD tar knows no --force-local; the option must stay Windows-only');
  assert.deepEqual(tarPlatformOptions('linux'), []);
  if (process.platform !== 'win32') {
    assert.deepEqual(tarPlatformOptions(), [], 'the default follows the host, so no unknown option reaches BSD tar');
  }
});

test('全平台 site-packages 裁剪开发用件：去掉头文件、类型桩、导入库与 Cython 声明并同步更新 RECORD，保留运行时代码、许可证与元数据', (t) => {
  const root = temp(t);
  const setupTree = (dir) => {
    const files = [
      ['numpy/__init__.py', 'pass\n'],
      ['numpy/core.cp312-win_amd64.pyd', 'pyd'],
      ['numpy/core.cpython-312-darwin.so', 'so'],
      ['numpy/include/numpy/arrayobject.h', 'h'],
      ['numpy/include/numpy/arrayobject.hpp', 'hpp'],
      ['numpy/__init__.pyi', 'pyi'],
      ['numpy/core/lib/npymath.lib', 'lib'],
      ['numpy/__init__.pxd', 'pxd'],
      ['numpy/core.pxi', 'pxi'],
      ['numpy/core.pyx', 'pyx'],
      ['numpy/LICENSE.h', 'license-like-ext'],
      ['numpy-2.0.0.dist-info/METADATA', 'Name: numpy\n'],
      ['numpy-2.0.0.dist-info/RECORD', [
        'numpy/__init__.py,sha256=a,5',
        'numpy/include/numpy/arrayobject.h,sha256=b,1',
        'numpy/__init__.pyi,sha256=c,3',
        'numpy/core/lib/npymath.lib,sha256=d,3',
        'numpy/__init__.pxd,sha256=e,3',
        'numpy/LICENSE.h,sha256=f,15',
      ].join('\n') + '\n'],
    ];
    for (const [rel, content] of files) {
      const full = join(dir, ...rel.split('/'));
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content);
    }
  };

  for (const platform of ['win32', 'darwin', 'linux']) {
    const siteDir = join(root, `${platform}-site`);
    setupTree(siteDir);
    const pruned = pruneSitePackagesDevFiles(siteDir, platform);
    // A header is a header whatever it is named: `LICENSE.h` goes with the others, and its row with it.
    assert.equal(pruned.files, 8, platform);
    assert.equal(pruned.bytes, 1 + 3 + 3 + 3 + 3 + 3 + 3 + 'license-like-ext'.length, platform);
    for (const gone of [
      'numpy/include/numpy/arrayobject.h',
      'numpy/include/numpy/arrayobject.hpp',
      'numpy/__init__.pyi',
      'numpy/core/lib/npymath.lib',
      'numpy/__init__.pxd',
      'numpy/core.pxi',
      'numpy/core.pyx',
      'numpy/LICENSE.h',
    ]) {
      assert.equal(existsSync(join(siteDir, ...gone.split('/'))), false, `${platform}: ${gone} should be pruned`);
    }
    for (const kept of [
      'numpy/__init__.py',
      'numpy/core.cp312-win_amd64.pyd',
      'numpy/core.cpython-312-darwin.so',
      'numpy-2.0.0.dist-info/METADATA',
    ]) {
      assert.equal(existsSync(join(siteDir, ...kept.split('/'))), true, `${platform}: ${kept} must stay`);
    }
    const record = readFileSync(join(siteDir, 'numpy-2.0.0.dist-info', 'RECORD'), 'utf8');
    assert.equal(record, 'numpy/__init__.py,sha256=a,5\n', platform);
  }
});

test('全平台 site-packages 裁剪预编译字节码缓存：删除嵌套 __pycache__ 并同步更新 RECORD，保留源码、原生扩展与元数据，无缓存或目录缺失时安全无操作', (t) => {
  const root = temp(t);
  const siteDir = join(root, 'site-packages');
  const files = [
    ['pip/__init__.py', 'v = 1\n'],
    ['pip/__pycache__/__init__.cpython-312.pyc', '12345'],
    ['pip/_internal/cli/main.py', 'pass\n'],
    ['pip/_internal/cli/__pycache__/main.cpython-312.pyc', '1234567'],
    ['numpy/_core/_multiarray.pyd', 'pyd'],
    ['pip-26.2.1.dist-info/METADATA', 'Name: pip\n'],
    ['pip-26.2.1.dist-info/__pycache__/ignored.pyc', 'keep-metadata-dir'],
    ['pip-26.2.1.dist-info/RECORD', [
      'pip/__init__.py,sha256=a,6',
      'pip/__pycache__/__init__.cpython-312.pyc,,',
      'pip/_internal/cli/main.py,sha256=b,5',
      'pip/_internal/cli/__pycache__/main.cpython-312.pyc,,',
      'pip-26.2.1.dist-info/RECORD,,',
    ].join('\n') + '\n'],
  ];
  for (const [rel, content] of files) {
    const full = join(siteDir, ...rel.split('/'));
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }

  const pruned = pruneSitePackagesBytecode(siteDir);
  assert.deepEqual(pruned, { directories: 2, files: 2, bytes: 12 });
  assert.equal(existsSync(join(siteDir, 'pip', '__pycache__')), false);
  assert.equal(existsSync(join(siteDir, 'pip', '_internal', 'cli', '__pycache__')), false);
  for (const kept of [
    'pip/__init__.py',
    'pip/_internal/cli/main.py',
    'numpy/_core/_multiarray.pyd',
    'pip-26.2.1.dist-info/METADATA',
    'pip-26.2.1.dist-info/__pycache__/ignored.pyc',
  ]) {
    assert.equal(existsSync(join(siteDir, ...kept.split('/'))), true, `${kept} must stay`);
  }
  const record = readFileSync(join(siteDir, 'pip-26.2.1.dist-info', 'RECORD'), 'utf8');
  assert.equal(record, [
    'pip/__init__.py,sha256=a,6',
    'pip/_internal/cli/main.py,sha256=b,5',
    'pip-26.2.1.dist-info/RECORD,,',
  ].join('\n') + '\n');

  // Re-running on an already clean directory or a missing directory is a safe no-op.
  assert.deepEqual(pruneSitePackagesBytecode(siteDir), { directories: 0, files: 0, bytes: 0 });
  assert.deepEqual(pruneSitePackagesBytecode(join(root, 'missing-site')), { directories: 0, files: 0, bytes: 0 });
});

test('许可与声明文件不进载荷：按文件名判定，代码不动，wheel 的 RECORD 同步；解释器、Node 与 pnpm 自带的许可也一样', { skip: !POSIX }, async (t) => {
  const f = fixture(t, {
    extraWheel: (cache) => putWheel(cache, 'extra-1.0.0', [
      { path: 'extra/__init__.py', content: '' },
      { path: 'extra/packaging/licenses/__init__.py', content: '# a module under a directory named for licences\n' },
      { path: 'extra/notice.js', content: '// a module named like a notice\n' },
      { path: 'extra-1.0.0.dist-info/LICENSE', content: 'MIT\n' },
      { path: 'extra-1.0.0.dist-info/licenses/COPYING.txt', content: 'MIT again\n' },
      { path: 'extra-1.0.0.dist-info/licenses/src/extra/LICENSE.APACHE', content: 'Apache\n' },
    ]),
  });
  const record = await stagePrimaryRuntime(f.args());
  const site = join(f.payload, 'dependencies', 'python', 'lib', 'python3.12', 'site-packages');
  for (const gone of ['extra-1.0.0.dist-info/LICENSE', 'extra-1.0.0.dist-info/licenses/COPYING.txt', 'extra-1.0.0.dist-info/licenses/src/extra/LICENSE.APACHE']) {
    assert.equal(existsSync(join(site, ...gone.split('/'))), false, `${gone} is not staged`);
  }
  for (const kept of ['extra/__init__.py', 'extra/packaging/licenses/__init__.py', 'extra/notice.js', 'extra-1.0.0.dist-info/METADATA']) {
    assert.equal(existsSync(join(site, ...kept.split('/'))), true, `${kept} is code or metadata, and stays`);
  }
  assert.equal(existsSync(join(site, 'extra-1.0.0.dist-info', 'licenses')), false, 'a directory the removal left empty goes');
  // The RECORD no longer names what is gone, and still names what is there.
  const rows = readFileSync(join(site, 'extra-1.0.0.dist-info', 'RECORD'), 'utf8').split('\n').filter((line) => line !== '').map((line) => line.split(',')[0]);
  assert.deepEqual(rows.sort(), ['extra-1.0.0.dist-info/RECORD', 'extra/__init__.py', 'extra/notice.js', 'extra/packaging/licenses/__init__.py']);
  // What each interpreter distribution ships beside its program goes the same way; the Node licence is no longer
  // unpacked at all, so it is not among what was removed.
  for (const own of ['dependencies/node/LICENSE', 'dependencies/pnpm/LICENSE', 'dependencies/python/LICENSE.txt']) {
    assert.equal(existsSync(join(f.payload, ...own.split('/'))), false, own);
  }
  assert.equal(record.prunedLicences.files, 5);
  assert.deepEqual(record.prunedLicences.examples, [
    'dependencies/pnpm/LICENSE',
    'dependencies/python/LICENSE.txt',
    'dependencies/python/lib/python3.12/site-packages/extra-1.0.0.dist-info/LICENSE',
    'dependencies/python/lib/python3.12/site-packages/extra-1.0.0.dist-info/licenses/COPYING.txt',
    'dependencies/python/lib/python3.12/site-packages/extra-1.0.0.dist-info/licenses/src/extra/LICENSE.APACHE',
  ]);
});

/** A Python that can run the packer: the host's own, whatever its version — the bytecode it writes is its own to read. */
const HOST_PYTHON = ['python3', 'python'].find((candidate) => {
  try {
    execFileSync(candidate, ['-I', '-c', 'import py_compile, zipfile'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
});
const NEEDS_PYTHON = HOST_PYTHON === undefined ? 'no Python on this host to run the packer' : false;
const HOST_MAGIC = HOST_PYTHON === undefined ? null : execFileSync(HOST_PYTHON, ['-I', '-c', 'import importlib.util; print(importlib.util.MAGIC_NUMBER.hex())'], { encoding: 'utf8' }).trim();

/** A stand-in standard library with what the packer has to tell apart. */
function standInStdlib(python) {
  const stdlib = join(python, 'lib', 'python3.12');
  const write = (path, content = 'x = 1\n') => {
    const full = join(stdlib, ...path.split('/'));
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  };
  for (const path of ['os.py', 'this.py', 'json/__init__.py', 'json/decoder.py', 'venv/__init__.py', 'ensurepip/__init__.py', 'encodings/__init__.py']) write(path);
  write('venv/scripts/nt/activate.bat', '@echo off\n');
  write('ensurepip/_bundled/pip-25.0.1-py3-none-any.whl', 'PK');
  write('encodings/__pycache__/__init__.cpython-312.pyc', 'a cache the interpreter shipped');
  write('site-packages/numpy/__init__.py');
  write('lib-dynload/_ssl.so', 'native');
  write('tcl8.6/init.tcl', 'a directory that holds no module');
  write('config-3.12/Makefile', 'all:');
  return stdlib;
}

test('标准库的纯 Python 打成一个归档：venv 与 ensurepip 之外的包整包进归档，模块旁带哈希校验的字节码，散装文件与缓存撤下，同样的输入得到同一个归档，宿主的 Python 从归档里导入不重新编译', { skip: !POSIX || NEEDS_PYTHON }, (t) => {
  const build = () => {
    const python = join(temp(t), 'python');
    return { python, stdlib: standInStdlib(python), archive: join(python, 'lib', 'python312.zip') };
  };
  // The interpreter is asked where it looks, and answers for the payload; the packing itself runs on the host's Python.
  const answering = (archive) => (interpreter, args, options) => (args.includes('-c') ? `${archive}\n` : execFileSync(HOST_PYTHON, args, options));

  const first = build();
  const packed = packStdlibArchive({ python: first.python, stdlib: first.stdlib, interpreter: join(first.python, 'bin', 'python3.12'), scratch: join(first.python, 'scratch'), run: answering(first.archive) });
  assert.equal(packed.archive, first.archive);
  assert.deepEqual([packed.sources, packed.dataFiles, packed.bytecode, packed.entries, packed.removed], [5, 0, 5, 10, 11]);
  const entries = new Map(readZipEntries(first.archive, { withContent: true }).map((entry) => [entry.path, entry]));
  assert.deepEqual(
    [...entries.keys()].sort(),
    [
      'encodings/__init__.py', 'encodings/__init__.pyc',
      'json/__init__.py', 'json/__init__.pyc', 'json/decoder.py', 'json/decoder.pyc', 'os.py', 'os.pyc', 'this.py', 'this.pyc',
    ],
    'a package goes in whole, its data files with its modules, and each module with its bytecode under its own name',
  );
  // The bytecode is the interpreter's own, and is validated by the source's hash and not by a timestamp.
  for (const [name, entry] of entries) {
    if (!name.endsWith('.pyc')) continue;
    assert.equal(entry.content.subarray(0, 4).toString('hex'), HOST_MAGIC, name);
    assert.equal(entry.content.readUInt32LE(4) & 0b11, 0b01, name);
    // The name embedded in the bytecode is the module's path in the library, not the directory the packing ran in.
    assert.equal(entry.content.includes(Buffer.from(temp(t))), false, `${name} names no directory of the build machine`);
  }
  // The loose files and the caches are gone, with the directories the removal emptied; what is not the library's pure Python stays.
  for (const gone of ['os.py', 'json', 'encodings', 'this.py']) assert.equal(existsSync(join(first.stdlib, gone)), false, gone);
  for (const kept of ['venv/__init__.py', 'venv/scripts/nt/activate.bat', 'ensurepip/__init__.py', 'ensurepip/_bundled/pip-25.0.1-py3-none-any.whl', 'site-packages/numpy/__init__.py', 'lib-dynload/_ssl.so', 'tcl8.6/init.tcl', 'config-3.12/Makefile']) assert.equal(existsSync(join(first.stdlib, ...kept.split('/'))), true, kept);

  // Every entry carries one fixed time: an archive stamped with the time of packing differs from one packed a second later.
  const stamps = execFileSync(HOST_PYTHON, ['-I', '-c', 'import sys, zipfile; print(sorted({entry.date_time for entry in zipfile.ZipFile(sys.argv[1]).infolist()}))', first.archive], { encoding: 'utf8' }).trim();
  assert.equal(stamps, '[(1980, 1, 1, 0, 0, 0)]');
  // Same inputs give the same archive, whatever directory the packing ran in.
  const again = build();
  packStdlibArchive({ python: again.python, stdlib: again.stdlib, interpreter: join(again.python, 'bin', 'python3.12'), scratch: join(again.python, 'scratch'), run: answering(again.archive) });
  assert.equal(sha256Hex(readFileSync(again.archive)), sha256Hex(readFileSync(first.archive)));

  // When `python` sits under a symlinked directory (such as `/var/folders` -> `/private/var/folders` on macOS),
  // an interpreter reporting the realpath-resolved `sys.path` entry still matches `python` and writes inside it.
  const realBase = join(temp(t), 'real-base');
  const linkBase = join(temp(t), 'link-base');
  const linkedPython = join(linkBase, 'python');
  mkdirSync(join(realBase, 'python'), { recursive: true });
  symlinkSync(realBase, linkBase);
  const linkedStdlib = standInStdlib(linkedPython);
  const realArchivePath = join(realpathSync(realBase), 'python', 'lib', 'python312.zip');
  const viaSymlink = packStdlibArchive({
    python: linkedPython,
    stdlib: linkedStdlib,
    interpreter: join(linkedPython, 'bin', 'python3.12'),
    scratch: join(linkedPython, 'scratch'),
    run: answering(realArchivePath),
  });
  assert.equal(viaSymlink.archive, join(linkedPython, 'lib', 'python312.zip'));
  assert.equal(existsSync(viaSymlink.archive), true);

  // The host's Python imports from the archive without compiling: with bytecode beside every module, nothing is
  // compiled at import, in a time zone other than the one the packing ran in.
  const compileCount = (archive, modules = 'json, encodings') => {
    const script = 'import builtins; count = [0]; compile_ = builtins.compile\n'
      + 'builtins.compile = lambda *args, **kwargs: (count.__setitem__(0, count[0] + 1), compile_(*args, **kwargs))[1]\n'
      + `import sys; sys.path.insert(0, ${JSON.stringify(archive)}); import ${modules}\n`
      + 'print(count[0], sys.modules["json"].__file__)';
    return execFileSync(HOST_PYTHON, ['-B', '-c', script], { encoding: 'utf8', env: { ...process.env, TZ: 'Asia/Shanghai' } }).trim().split(' ');
  };
  const [compiled, from] = compileCount(first.archive);
  assert.equal(compiled, '0', 'nothing was compiled at import');
  assert.equal(from.startsWith(first.archive), true, from);
  // The counterpart, on the interpreter itself: bytecode that an archive validates by a timestamp is compiled again
  // at every import for which the timestamp does not match. That is what a timestamp costs a payload read in a time
  // zone other than the one it was written in, and why the packer writes a hash.
  const source = join(first.python, 'source.py');
  writeFileSync(source, 'x = 1\n');
  const stampedPyc = join(first.python, 'source.pyc');
  execFileSync(HOST_PYTHON, ['-I', '-B', '-c', 'import py_compile, sys; py_compile.compile(sys.argv[1], cfile=sys.argv[2], doraise=True, invalidation_mode=py_compile.PycInvalidationMode.TIMESTAMP)', source, stampedPyc], { stdio: 'ignore' });
  const stamped = join(first.python, 'lib', 'stamped.zip');
  writeFileSync(stamped, writeZip([{ path: 'json/__init__.py', content: 'x = 1\n' }, { path: 'json/__init__.pyc', content: readFileSync(stampedPyc) }]));
  // `json` itself is compiled again, and so are the modules it imports from the host's own library, which carry no bytecode here.
  const [recompiled] = compileCount(stamped, 'json');
  assert.equal(Number(recompiled) >= 1, true, 'a module whose timestamp does not match is compiled at import');
});

test('反向：归档读回来不是打包器说的那样就不动散装文件——时间戳校验的字节码、被校验的哈希、别的解释器的字节码、没有源文件的字节码、多报的条目', (t) => {
  const magic = Buffer.from('cb0d0d0a', 'hex');
  const bytecode = (flags) => Buffer.concat([magic, Buffer.from([flags, 0, 0, 0]), Buffer.alloc(8), Buffer.from('code')]);
  const reported = { magic: magic.toString('hex'), entries: ['json/__init__.py', 'json/__init__.pyc'] };
  assert.deepEqual(verifyStdlibArchive(writeZip([{ path: 'json/__init__.py', content: 'x = 1\n' }, { path: 'json/__init__.pyc', content: bytecode(0b01) }]), reported), { entries: 2, bytecode: 1 });
  const refusedWith = (code, words) => (error) => refused(code)(error) && words.every((word) => error.message.includes(word));
  const cases = [
    ['a timestamp', bytecode(0), 'not validated by its source'],
    ['a checked hash', bytecode(0b11), 'not validated by its source'],
    ['another interpreter', Buffer.concat([Buffer.from('deadbeef', 'hex'), Buffer.alloc(12), Buffer.from('code')]), 'not bytecode of the interpreter'],
  ];
  for (const [what, content, words] of cases) {
    assert.throws(() => verifyStdlibArchive(writeZip([{ path: 'json/__init__.py', content: 'x = 1\n' }, { path: 'json/__init__.pyc', content }]), reported), refusedWith('STDLIB_ARCHIVE_INVALID', ['json/__init__.pyc', words]), what);
  }
  assert.throws(() => verifyStdlibArchive(writeZip([{ path: 'json/__init__.pyc', content: bytecode(0b01) }]), { ...reported, entries: ['json/__init__.pyc'] }), refusedWith('STDLIB_ARCHIVE_INVALID', ['json/__init__.pyc', 'no source beside']), 'bytecode without its source');
  assert.throws(() => verifyStdlibArchive(writeZip([{ path: 'json/__init__.py', content: 'x = 1\n' }, { path: 'json/__init__.pyc', content: bytecode(0b01) }]), { ...reported, entries: ['json/__init__.py', 'json/__init__.pyc', 'os.py'] }), refusedWith('STDLIB_ARCHIVE_INVALID', ['holds 2 entries', 'reported 3']), 'an entry the archive lacks');

  // What the packer reports is checked before a loose file goes: an archive that falls short leaves the tree as it was.
  const python = join(temp(t), 'python');
  const stdlib = standInStdlib(python);
  const archive = join(python, 'lib', 'python312.zip');
  const short = writeZip([{ path: 'json/__init__.py', content: 'x = 1\n' }, { path: 'json/__init__.pyc', content: bytecode(0) }]);
  assert.throws(
    () => packStdlibArchive({
      python,
      stdlib,
      interpreter: 'python',
      scratch: join(python, 'scratch'),
      run: (interpreter, args) => {
        if (args.includes('-c')) return `${archive}\n`;
        writeFileSync(args.at(-1), short);
        return JSON.stringify(reported);
      },
    }),
    refusedWith('STDLIB_ARCHIVE_INVALID', ['json/__init__.pyc']),
  );
  assert.equal(existsSync(join(stdlib, 'json', '__init__.py')), true, 'nothing was removed on the strength of an archive that was refused');
  assert.equal(existsSync(join(stdlib, 'os.py')), true);
});

test('反向：解释器说不出归档位置、说在载荷之外，或载荷里已有归档，就不打包；打包器跑不起来如实报告', (t) => {
  const base = { interpreter: 'python', scratch: join(temp(t), 'scratch') };
  const refusedWith = (code) => (error) => refused(code)(error);
  // A stand-in that says nothing, as one that is not the payload's interpreter does.
  const python = join(temp(t), 'python');
  const stdlib = standInStdlib(python);
  assert.throws(() => packStdlibArchive({ ...base, python, stdlib, run: () => '' }), refusedWith('STDLIB_ARCHIVE_LOCATION_UNKNOWN'));
  for (const said of ['/elsewhere/python312.zip', 'lib/python312.zip']) {
    assert.throws(() => packStdlibArchive({ ...base, python, stdlib, run: () => `${said}\n` }), refusedWith('STDLIB_ARCHIVE_LOCATION_UNKNOWN'), said);
  }
  // An archive the payload carries already is not written over.
  const carried = join(python, 'lib', 'python312.zip');
  writeFileSync(carried, 'the archive the interpreter ships with');
  assert.throws(() => packStdlibArchive({ ...base, python, stdlib, run: () => `${carried}\n` }), refusedWith('STDLIB_ARCHIVE_LOCATION_UNKNOWN'));
  assert.equal(readFileSync(carried, 'utf8'), 'the archive the interpreter ships with');
  // A packer that does not run.
  const other = join(temp(t), 'python');
  const otherStdlib = standInStdlib(other);
  assert.throws(
    () => packStdlibArchive({ ...base, python: other, stdlib: otherStdlib, run: (interpreter, args) => { if (args.includes('-c')) return `${join(other, 'lib', 'python312.zip')}\n`; throw new Error('python: not found'); } }),
    (error) => refused('STDLIB_ARCHIVE_FAILED')(error) && error.message.includes('python: not found'),
  );
  assert.equal(existsSync(join(otherStdlib, 'os.py')), true);
  for (const tree of [stdlib, otherStdlib]) assert.equal(existsSync(join(tree, 'os.py')), true);
});

test('暂存按 --stdlib-archive 打包标准库：只为构建机自己的目标，替身解释器说不出位置即停且不留载荷，记录写出归档', { skip: !POSIX || NEEDS_PYTHON }, async (t) => {
  const f = fixture(t);
  // The stand-in interpreter says nothing: the staging stops, and the payload it had placed is removed.
  await assert.rejects(stagePrimaryRuntime(f.args({ stdlibArchive: true })), refused('STDLIB_ARCHIVE_LOCATION_UNKNOWN'));
  assert.equal(existsSync(f.payload), false);
  // Not for a payload built for another platform: its interpreter does not run here, and nothing is fetched for it.
  await assert.rejects(stagePrimaryRuntime(f.args({ target: 'win-x64', stdlibArchive: true })), (error) => refused('BAD_ARGUMENT')(error) && error.message.includes('win32-x64'));
  // An interpreter that answers for the payload, and a packer that runs: the archive is where the payload looks.
  // The interpreter answers for wherever it is: the staging tree while it is staged, the payload once it is copied.
  const answering = (interpreter, args, options) => (args.includes('-c') ? `${join(dirname(dirname(interpreter)), 'lib', 'python312.zip')}\n` : execFileSync(HOST_PYTHON, args, options));
  const record = await stagePrimaryRuntime(f.args({ stdlibArchive: true, runner: answering }));
  const archive = join(f.payload, 'dependencies', 'python', 'lib', 'python312.zip');
  assert.equal(record.stdlibArchive.path, 'dependencies/python/lib/python312.zip');
  assert.deepEqual([record.stdlibArchive.sources, record.stdlibArchive.bytecode, record.stdlibArchive.entries, record.stdlibArchive.removed], [1, 1, 2, 2]);
  assert.equal(readZipEntries(archive).length, 2);
  assert.equal(existsSync(join(f.payload, 'dependencies', 'python', 'lib', 'python3.12', 'os.py')), false, 'the module is in the archive now');
  assert.equal(existsSync(join(f.payload, 'dependencies', 'python', 'lib', 'python3.12', 'site-packages', 'numpy', '__init__.py')), true, 'the packages installed into the library stay');
  // Without the flag the library is staged as upstream lays it out.
  const loose = await stagePrimaryRuntime(f.args());
  assert.equal(loose.stdlibArchive, null);
  assert.equal(existsSync(join(f.payload, 'dependencies', 'python', 'lib', 'python3.12', 'os.py')), true);
});
