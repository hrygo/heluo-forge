/**
 * Windows zip form tests (CORP-DSH-PLAN-026 §4.3).
 *
 * The zip is the Windows build in its unpack-and-run form: electron-builder
 * stopped at the unpacked application, that directory packed as one zip under a
 * folder named after the application. What is checked here is that the zip
 * holds exactly what the directory held, and that a zip which falls short is
 * never left behind. The real packing runs on the 7-Zip electron-builder is
 * pinned with and is skipped where that is not installed; the pure parts run
 * everywhere.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { APP_IDENTITY } from '../scripts/release-delivery.mjs';
import { builderConfig, builderEntry, builderLaunch, parseArguments, readAppIdentity, resolveTargetArch, builderPlatformArguments } from '../scripts/build-desktop-installer.mjs';
import { assertZipHolds, DirectoryZipError, directoryFiles, packDirectory, parseZipListing, resolveSevenZip, zipArtifactName, zipArguments } from '../scripts/lib/desktop-directory-zip.mjs';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BRAND_DIR = join(REPO_ROOT, 'docs', 'assets', 'branding', 'cyber-long');
const APP = 'heluo-forge-enterprise';

function temp(t) {
  const root = mkdtempSync(join(tmpdir(), 'forge-zip-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

/** electron-builder 自己的库所在的清单，未安装时为 null。 */
function appBuilderPackage() {
  const nested = join(REPO_ROOT, 'services', 'forge-desktop', 'node_modules', 'electron-builder', 'node_modules', 'app-builder-lib', 'package.json');
  const pnpm = join(REPO_ROOT, 'node_modules', '.pnpm', 'app-builder-lib@26.0.12_dmg-builder@26.0.12_electron-builder-squirrel-windows@26.0.12_supports-color@7.2.0', 'node_modules', 'app-builder-lib', 'package.json');
  return existsSync(nested) ? nested : existsSync(pnpm) ? pnpm : null;
}

/** electron-builder 的 CLI 入口，未安装时为 null。 */
function builderEntryPath() {
  return builderEntry(join(REPO_ROOT, 'services', 'forge-desktop', 'node_modules', 'electron-builder'));
}

/**
 * 钉住的 7-Zip 里本机平台的那一个，与被测的解析无关地找出来：经 electron-builder 自己的入口取得，
 * 它会补上执行位——pnpm 装出来的二进制未必带它。未安装时为 null。
 */
async function pinnedSevenZip() {
  const pkg = appBuilderPackage();
  if (pkg === null) return null;
  return createRequire(pkg)('builder-util').getPath7za();
}

/** 没有钉住的 7-Zip 时跳过这个用例；有则把它交给调用方。 */
async function needSevenZip(t) {
  const sevenZip = await pinnedSevenZip();
  if (sevenZip === null) t.skip('pinned 7-Zip is not installed');
  return sevenZip;
}
const needBuilder = { skip: builderEntryPath() === null ? 'electron-builder is not installed' : false };
const code = (expected) => (error) => error instanceof DirectoryZipError && error.code === expected;

/** Run the real 7-Zip the way the module does, for the stubs that stand between it and the module. */
const realRun = (sevenZip, args, cwd) => spawnSync(sevenZip, args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

/** An unpacked application of two files, as electron-builder leaves one: returns where everything is. */
function unpackedApp(root) {
  const output = join(root, 'out');
  const directory = join(output, 'win-unpacked');
  mkdirSync(join(directory, 'resources'), { recursive: true });
  writeFileSync(join(directory, 'a.txt'), 'alpha');
  writeFileSync(join(directory, 'resources', 'b.txt'), 'beta');
  return { output, directory, archive: join(output, 'app.zip'), named: join(output, 'app') };
}

test('Windows 目录目标：只接受 x64，交给 electron-builder 的是 --win --dir；其他目标的参数不变，zip 不是目标名', () => {
  assert.equal(resolveTargetArch('win-dir'), 'x64');
  assert.throws(() => resolveTargetArch('win-dir', 'arm64'), (error) => error.code === 'BAD_ARGUMENT');
  const parsed = parseArguments(['--identity', 'i', '--resources', 'r', '--version', 'v1.2.3', '--output', 'o', '--target', 'win-dir']);
  assert.equal(parsed.target, 'win-dir');
  assert.equal(parsed.arch, 'x64');
  assert.deepEqual(builderPlatformArguments('win-dir', 'x64'), ['--win', '--dir', '--x64']);
  assert.deepEqual(builderPlatformArguments('dir', 'arm64'), ['--mac', '--dir', '--arm64']);
  assert.deepEqual(builderPlatformArguments('mac', 'x64'), ['--mac', '--x64']);
  assert.deepEqual(builderPlatformArguments('win', 'x64'), ['--win', '--x64']);
  assert.deepEqual(builderPlatformArguments('linux', 'arm64'), ['--linux', '--arm64']);
  assert.throws(() => builderPlatformArguments('zip', 'x64'), (error) => error.code === 'BAD_ARGUMENT');
  assert.throws(() => parseArguments(['--identity', 'i', '--resources', 'r', '--version', 'v', '--output', 'o', '--target', 'zip']), (error) => error.code === 'BAD_ARGUMENT');
});

test('启动方式：win-dir 目标原样启动，不预加载安装器的改写模块——回执与 BCJ 过滤器只属于 NSIS 目标', () => {
  const environment = { PATH: 'p' };
  const zip = builderLaunch('win-dir', '/out', environment);
  assert.equal(zip.env, environment);
  assert.deepEqual(zip.preload, []);
  const installer = builderLaunch('win', '/out', environment);
  assert.equal(installer.preload[0], '--import');
  assert.notEqual(installer.env, environment);
  assert.equal(installer.env.ELECTRON_BUILDER_7Z_FILTER, 'BCJ');
  assert.equal(zip.env.ELECTRON_BUILDER_7Z_FILTER, undefined);
});

test('打包配置：zip 形态与安装包来自同一份 electron-builder 配置，差别只在命令行停在哪一步', (t) => {
  const root = temp(t);
  const path = join(root, 'app-identity.json');
  writeFileSync(path, `${JSON.stringify({ schema: 'heluo-app-identity/1', ...APP_IDENTITY, version: '1.2.3-corp.1', brandManifest: 'test' })}\n`);
  const common = { identity: readAppIdentity(path), version: '1.2.3', resourcesDir: join(root, 'resources'), iconsDir: join(BRAND_DIR, 'icons'), appDir: join(REPO_ROOT, 'services', 'forge-desktop'), outputDir: join(root, 'dist') };
  assert.deepEqual(builderConfig({ ...common, target: 'win-dir', arch: 'x64' }), builderConfig({ ...common, target: 'win', arch: 'x64' }));
  assert.equal(builderConfig({ ...common, target: 'win-dir', arch: 'x64' }).afterPack.endsWith('desktop-after-pack.mjs'), true);
});

test('产物名：可执行名、版本、平台与架构；当不了文件名的可执行名、平台或架构被拒', () => {
  assert.equal(zipArtifactName(APP, '0.1.23', 'win', 'x64'), 'heluo-forge-enterprise-0.1.23-win-x64.zip');
  for (const bad of ['../x', 'a/b', '', '.hidden', '-lead', 'a b']) {
    assert.throws(() => zipArtifactName(bad, '1.0.0', 'win', 'x64'), code('ZIP_NAME_INVALID'), JSON.stringify(bad));
  }
  assert.throws(() => zipArtifactName(APP, '1.0.0', 'win', 'x64/..'), code('ZIP_NAME_INVALID'));
  assert.throws(() => zipArtifactName(APP, '1.0.0', 'win/x', 'x64'), code('ZIP_NAME_INVALID'));
});

test('压缩参数：deflate、固定的压缩等级、UTF-8 文件名，归档路径与顶层目录名在最后', () => {
  const args = zipArguments({ archive: '/out/app.zip', topLevel: APP });
  assert.deepEqual(args, ['a', '-tzip', '-mx=5', '-mcu', '-bd', '-y', '-bso0', '-bsp0', '/out/app.zip', APP]);
});

/** What the pinned 7-Zip prints for a zip that holds one folder: a head, a line of dashes, one block per entry, a block that sums it up. */
const LISTING = [
  '',
  '7-Zip (a) [64] 16.02 : Copyright (c) 1999-2016 Igor Pavlov',
  '',
  'Listing archive: /out/app.zip',
  '--',
  `Path = ${APP}`,
  'Type = zip',
  'Physical Size = 1278',
  '',
  '----------',
  `Path = ${APP}`,
  'Folder = +',
  'Size = 0',
  'Attributes = D_ drwxr-xr-x',
  '',
  `Path = ${APP}/hello.txt`,
  'Folder = -',
  'Size = 5',
  'Attributes = _ -rw-r--r--',
  '',
  `Path = ${APP}/resources`,
  'Folder = +',
  'Size = 0',
  'Attributes = D_ drwxr-xr-x',
  '',
  `Path = ${APP}/resources/empty.bin`,
  'Folder = -',
  'Size = 0',
  'Attributes = _ -rw-r--r--',
  '',
  `Path = ${APP}/resources/sub dir`,
  'Folder = +',
  'Size = 0',
  'Attributes = D_ drwxr-xr-x',
  '',
  `Path = ${APP}/resources/sub dir/deep`,
  'Folder = +',
  'Size = 0',
  'Attributes = D_ drwxr-xr-x',
  '',
  `Path = ${APP}/resources/sub dir/deep/\u4e2d\u6587 name.pak`,
  'Folder = -',
  'Size = 1',
  'Attributes = _ -rw-r--r--',
  '',
  `Path = ${APP}/resources/empty dir`,
  'Folder = +',
  'Size = 0',
  'Attributes = D_ drwxr-xr-x',
  '',
  `Path = /out/app.zip`,
  'Type = zip',
  'Physical Size = 1278',
  'Folders = 5',
  'Files = 3',
  '',
].join('\n');

test('列表解析：分隔线之后一个条目一块，目录条目不算文件，文件按顶层目录以下的路径与大小计，汇总块单列；CRLF 与 LF 一样', () => {
  const parsed = parseZipListing(LISTING, APP);
  assert.deepEqual([...parsed.files], [['hello.txt', 5], ['resources/empty.bin', 0], ['resources/sub dir/deep/\u4e2d\u6587 name.pak', 1]]);
  assert.equal(parsed.directories, 5);
  assert.equal(parsed.summary.Files, '3');
  assert.deepEqual([...parseZipListing(LISTING.replaceAll('\n', '\r\n'), APP).files], [...parsed.files]);
});

test('列表解析反向：条目在顶层目录之外、或根本没有列表，即停', () => {
  assert.throws(() => parseZipListing(LISTING.replace(`Path = ${APP}/hello.txt`, 'Path = hello.txt'), APP), (error) => code('ZIP_ENTRY_OUTSIDE')(error) && /"hello\.txt"/u.test(error.message));
  assert.throws(() => parseZipListing(LISTING.replace('----------', ''), APP), code('ZIP_LISTING_UNREADABLE'));
  assert.throws(() => parseZipListing('', APP), code('ZIP_LISTING_UNREADABLE'));
});

/**
 * The same listing as the Windows 7-Zip prints it. An entry's separators are the host's own — the zip handler
 * rewrites `/` into `\` there — and a directory entry has lost its trailing separator on the way.
 */
const WINDOWS_LISTING = LISTING.replaceAll(`Path = ${APP}/`, `Path = ${APP}\\`).replaceAll('\n', '\r\n');

test('清单分隔符跟着宿主走：Windows 上 7-Zip 把条目分隔符打成反斜杠，读出来与 Unix 上的是同一批文件；反斜杠形态下顶层目录之外的条目照样拦住', () => {
  const unix = parseZipListing(LISTING, APP);
  const windows = parseZipListing(WINDOWS_LISTING, APP);
  assert.deepEqual([...windows.files], [...unix.files]);
  assert.equal(windows.directories, unix.directories);
  assert.equal(windows.summary.Files, unix.summary.Files);
  assert.notEqual(WINDOWS_LISTING.includes(`${APP}\\hello.txt`), false);
  assert.throws(() => parseZipListing(WINDOWS_LISTING.replace(`Path = ${APP}\\hello.txt`, 'Path = hello.txt'), APP), (error) => code('ZIP_ENTRY_OUTSIDE')(error) && /"hello\.txt"/u.test(error.message));
});

test('核对：zip 少一个文件、多一个文件、大小不同、或 7-Zip 的汇总数对不上，都点名第一处差异；逐个一致才通过', () => {
  const expected = new Map([['a', 1], ['b/c', 2]]);
  assert.doesNotThrow(() => assertZipHolds(new Map([['b/c', 2], ['a', 1]]), expected, { Files: '2' }));
  assert.doesNotThrow(() => assertZipHolds(new Map([['a', 1], ['b/c', 2]]), expected, null));
  assert.throws(() => assertZipHolds(new Map([['a', 1]]), expected, { Files: '1' }), (error) => code('ZIP_CONTENT_MISMATCH')(error) && /does not hold "b\/c"/u.test(error.message));
  assert.throws(() => assertZipHolds(new Map([['a', 1], ['b/c', 2], ['d', 0]]), expected, null), (error) => code('ZIP_CONTENT_MISMATCH')(error) && /which the directory did not/u.test(error.message));
  assert.throws(() => assertZipHolds(new Map([['a', 1], ['b/c', 3]]), expected, null), (error) => code('ZIP_CONTENT_MISMATCH')(error) && /at 3 bytes and the directory at 2/u.test(error.message));
  assert.throws(() => assertZipHolds(new Map([['a', 1], ['b/c', 2]]), expected, { Files: '1' }), (error) => code('ZIP_CONTENT_MISMATCH')(error) && /sums the zip up as 1/u.test(error.message));
});

test('目录清点：按相对路径与大小列出每个常规文件，空目录不计；链接被拒——zip 带走的是它指向的东西，不是它本身', (t) => {
  const root = temp(t);
  mkdirSync(join(root, 'sub'));
  mkdirSync(join(root, 'empty'));
  writeFileSync(join(root, 'a.txt'), 'alpha');
  writeFileSync(join(root, 'sub', '\u4e2d\u6587.bin'), 'x');
  assert.deepEqual([...directoryFiles(root)], [['a.txt', 5], ['sub/\u4e2d\u6587.bin', 1]]);
  assert.equal(directoryFiles(join(root, 'empty')).size, 0);
  try {
    symlinkSync(join(root, 'a.txt'), join(root, 'link'));
  } catch {
    // A host that does not let its user make a link cannot show this one.
    return;
  }
  assert.throws(() => directoryFiles(root), (error) => code('ZIP_DIRECTORY_ENTRY_UNSUPPORTED')(error) && /link/u.test(error.message));
});

test('真实打包：目录改名为应用名压成一个 zip，顶层只有一个文件夹，内容与目录逐文件一致（含空文件、空目录、空格与中文名），摘要取自归档，压完目录移除', async (t) => {
  const sevenZip = await needSevenZip(t);
  const root = temp(t);
  const output = join(root, 'out');
  const directory = join(output, 'win-unpacked');
  const content = new Map([
    [`${APP}.exe`, 'exe'],
    ['resources/app.asar', 'archive'],
    ['resources/empty.bin', ''],
    ['resources/sub dir/deep/\u4e2d\u6587 name.pak', 'x'],
    ['resources/app.asar.unpacked/dsh/lib/a.node', 'native'],
  ]);
  mkdirSync(join(directory, 'resources/empty dir'), { recursive: true });
  for (const [path, text] of content) {
    mkdirSync(dirname(join(directory, ...path.split('/'))), { recursive: true });
    writeFileSync(join(directory, ...path.split('/')), text);
  }
  const archive = join(output, zipArtifactName(APP, '1.2.3', 'win', 'x64'));

  const result = await packDirectory({ directory, archive, topLevel: APP, sevenZip: sevenZip });

  assert.equal(result.path, archive);
  assert.equal(result.files, content.size);
  let unpackedBytes = 0;
  for (const text of content.values()) unpackedBytes += Buffer.byteLength(text);
  assert.equal(result.unpackedBytes, unpackedBytes);
  assert.equal(result.bytes, statSync(archive).size);
  assert.equal(result.sha256, createHash('sha256').update(readFileSync(archive)).digest('hex'));
  assert.equal(result.topLevel, APP);
  assert.equal(result.compressionLevel, 5);
  // The directory went into the zip under the application's name, and was removed once the zip held.
  assert.deepEqual(result.cleanup, { removed: true });
  assert.equal(existsSync(directory), false);
  assert.equal(existsSync(join(output, APP)), false);
  assert.deepEqual(readdirSync(output), [`${APP}-1.2.3-win-x64.zip`]);

  // The same 7-Zip unpacks it again: one folder, every file as it was, the empty directory back.
  const unpacked = join(root, 'unpacked');
  const extracted = spawnSync(sevenZip, ['x', '-y', `-o${unpacked}`, archive], { encoding: 'utf8' });
  assert.equal(extracted.status, 0, extracted.stderr);
  assert.deepEqual(readdirSync(unpacked), [APP]);
  for (const [path, text] of content) assert.equal(readFileSync(join(unpacked, APP, ...path.split('/')), 'utf8'), text, path);
  assert.equal(statSync(join(unpacked, APP, 'resources', 'empty dir')).isDirectory(), true);
});

test('打包反向：没有应用目录、应用目录是空的、顶层文件夹的名字已被占用，都在写出 zip 之前停下，原有的东西不动', async (t) => {
  const sevenZip = await needSevenZip(t);
  const root = temp(t);
  const archive = join(root, 'app.zip');
  const missing = join(root, 'missing');
  await assert.rejects(packDirectory({ directory: missing, archive, topLevel: 'app', sevenZip: sevenZip }), code('APP_DIRECTORY_MISSING'));
  mkdirSync(missing);
  await assert.rejects(packDirectory({ directory: missing, archive, topLevel: 'app', sevenZip: sevenZip }), (error) => code('APP_DIRECTORY_EMPTY')(error) && /holds no file/u.test(error.message));
  assert.equal(existsSync(archive), false);

  const { output, directory } = unpackedApp(root);
  mkdirSync(join(output, 'app'));
  writeFileSync(join(output, 'app', 'keep'), 'keep');
  await assert.rejects(packDirectory({ directory, archive, topLevel: 'app', sevenZip: sevenZip }), (error) => code('ZIP_TARGET_EXISTS')(error) && /in the way/u.test(error.message));
  // Neither the application directory nor the folder in its way was touched, and nothing was packed.
  assert.equal(existsSync(join(directory, 'a.txt')), true);
  assert.equal(readFileSync(join(output, 'app', 'keep'), 'utf8'), 'keep');
  assert.equal(existsSync(archive), false);
});

test('打包反向：7-Zip 压不出来、列出来的与目录对不上、整包解不出来，都不留下 zip，目录留着供排查，也轮不到清理这一步', async (t) => {
  const sevenZip = await needSevenZip(t);
  // The removal of the directory comes only after the zip is known to be good: a run that never gets there must not reach for it.
  let removals = 0;
  const counting = () => {
    removals += 1;
  };
  // Packed nowhere: the tool fails, and no archive is left for a release to pick up.
  let where = unpackedApp(temp(t));
  await assert.rejects(packDirectory({ ...where, topLevel: 'app', sevenZip: sevenZip, remove: counting, run: () => ({ status: 2, stdout: '', stderr: 'ERROR: disk full' }) }), (error) => code('ZIP_PACK_FAILED')(error) && /disk full/u.test(error.message));
  assert.equal(existsSync(where.archive), false);
  assert.equal(existsSync(join(where.named, 'a.txt')), true);

  // Packed for real, but the listing the module reads has lost one entry: the zip does not hold what the directory held.
  // The listing carries the host's own separator, so the fault is put in in whichever form it is found.
  where = unpackedApp(temp(t));
  let dropped = 0;
  const losing = (sevenZip, args, cwd) => {
    const result = realRun(sevenZip, args, cwd);
    if (args[0] !== 'l') return result;
    const blocks = String(result.stdout ?? '').split(/\r?\n[ \t]*\r?\n/u);
    const kept = blocks.filter((block) => !/^Path = app[\\/]resources[\\/]b\.txt$/mu.test(block));
    dropped += blocks.length - kept.length;
    return { ...result, stdout: kept.join('\n\n') };
  };
  await assert.rejects(packDirectory({ ...where, topLevel: 'app', sevenZip: sevenZip, remove: counting, run: losing }), (error) => code('ZIP_CONTENT_MISMATCH')(error) && /does not hold "resources\/b\.txt"/u.test(error.message));
  assert.equal(dropped, 1, 'the fault took exactly that one entry out of the listing');
  assert.equal(existsSync(where.archive), false);
  assert.equal(existsSync(join(where.named, 'resources', 'b.txt')), true);

  // Packed and listed whole, but the test decode fails: still not delivered.
  where = unpackedApp(temp(t));
  const failingTest = (sevenZip, args, cwd) => {
    const result = realRun(sevenZip, args, cwd);
    return args[0] === 't' ? { ...result, status: 2, stderr: 'ERROR: CRC Failed' } : result;
  };
  await assert.rejects(packDirectory({ ...where, topLevel: 'app', sevenZip: sevenZip, remove: counting, run: failingTest }), (error) => code('ZIP_TEST_FAILED')(error) && /CRC Failed/u.test(error.message));
  assert.equal(existsSync(where.archive), false);
  assert.equal(removals, 0);
});

test('清理反向：zip 核对通过之后应用目录删不掉，不撤销 zip——zip 留下并且完整，目录留着，结果里说明没删掉及原因', async (t) => {
  const sevenZip = await needSevenZip(t);
  const where = unpackedApp(temp(t));
  // A scanner on Windows holding a file: the removal gives up, as the real one does after its retries.
  const held = (target) => {
    throw Object.assign(new Error(`EBUSY: resource busy or locked, rmdir '${target}'`), { code: 'EBUSY' });
  };
  const result = await packDirectory({ ...where, topLevel: 'app', sevenZip: sevenZip, remove: held });
  assert.equal(existsSync(where.archive), true);
  assert.equal(existsSync(join(where.named, 'a.txt')), true);
  assert.equal(result.path, where.archive);
  assert.equal(result.files, 2);
  assert.deepEqual(result.cleanup, { removed: false, error: `EBUSY: resource busy or locked, rmdir '${where.named}'` });
  // The zip is whole: the same 7-Zip unpacks it.
  const unpacked = join(where.output, 'unpacked');
  const extracted = spawnSync(sevenZip, ['x', '-y', `-o${unpacked}`, where.archive], { encoding: 'utf8' });
  assert.equal(extracted.status, 0, extracted.stderr);
  assert.equal(readFileSync(join(unpacked, 'app', 'resources', 'b.txt'), 'utf8'), 'beta');
});

test('真实打包反向：目录里有链接时拒绝打包——zip 带不走它本身，解出来的与原目录不同', async (t) => {
  const sevenZip = await needSevenZip(t);
  const { output, directory, archive } = unpackedApp(temp(t));
  try {
    symlinkSync(join(directory, 'a.txt'), join(directory, 'link'));
  } catch {
    t.diagnostic('this host does not let its user make a link; nothing to show');
    return;
  }
  await assert.rejects(packDirectory({ directory, archive, topLevel: 'app', sevenZip: sevenZip }), code('ZIP_DIRECTORY_ENTRY_UNSUPPORTED'));
  // Refused before anything moved: the directory is where it was and nothing was written.
  assert.equal(existsSync(join(directory, 'a.txt')), true);
  assert.deepEqual(readdirSync(output), ['win-unpacked']);
});

test('7-Zip 解析：取 electron-builder 自己钉住的那一个，是能跑的 7-Zip', needBuilder, async () => {
  const path = await resolveSevenZip(builderEntryPath());
  assert.equal(existsSync(path), true);
  const shown = spawnSync(path, [], { encoding: 'utf8' });
  assert.match(`${shown.stdout}${shown.stderr}`, /^7-Zip/mu);
});
