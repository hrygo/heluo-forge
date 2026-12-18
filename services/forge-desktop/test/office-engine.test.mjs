/**
 * Tests for the Windows single-archive Office engine packer and extract-on-first-use loader.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { zstdCompressSync } from 'node:zlib';

import { OFFICE_ENGINE_DIR, OFFICE_ENGINE_MANIFEST_PARTS } from '../src/layout.mjs';
import {
  OFFICE_ENGINE_SCHEMA,
  OfficeEngineError,
  cleanupOfficeEngineCache,
  defaultOfficeEngineCacheRoot,
  ensureOfficeEngineExtracted,
  extractOfficeEngineArchive,
  installLazyOfficeEngine,
  officeEngineSlotName,
  packOfficeEngineArchive,
  readOfficeEngineManifest,
} from '../src/office-engine.mjs';

const ENGINE = 'libreoffice-kit-win32-x64';
const PACKAGE_NAME = `@deepseek-ai/${ENGINE}`;
const VERSION = '0.2.4';

function temp(t, prefix = 'forge-office-engine-test-') {
  const root = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function createFakeEngineDir(root, { version = VERSION, includeExecutable = true, includePrebuilds = true, longPath = false } = {}) {
  const dir = join(root, 'source-engine');
  const write = (rel, content) => {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), content);
  };
  write('package.json', `${JSON.stringify({ name: PACKAGE_NAME, version }, null, 2)}\n`);
  if (includePrebuilds) {
    write('prebuilds.json', `${JSON.stringify({
      schemaVersion: 1,
      status: 'built',
      platform: 'win32-x64',
      engine: { executable: 'bin/dsoffice.exe', programDirectory: 'program' },
    }, null, 2)}\n`);
  }
  if (includeExecutable) {
    write('bin/dsoffice.exe', Buffer.from('MZfake-dsoffice-binary'));
  }
  write('program/registry/main.xcd', '<oor:data/>');
  if (longPath) {
    const deep = `program/share/${'very-long-segment-name-'.repeat(5)}deep-file.dat`;
    assert.ok(Buffer.byteLength(deep, 'utf8') > 100);
    write(deep, 'long-path-content');
  }
  return dir;
}

function stageArchiveFixture(root, options = {}) {
  const sourceDir = createFakeEngineDir(root, options);
  const resourcesPath = join(root, 'resources');
  const format = options.format ?? 'tar+zstd';
  const archive = `${ENGINE}.${format === 'tar+gzip' ? 'tar.gz' : 'tar.zst'}`;
  const archivePath = join(resourcesPath, OFFICE_ENGINE_DIR, archive);
  const packed = packOfficeEngineArchive(sourceDir, archivePath, { format, compressionLevel: 3 });
  const manifest = {
    schema: OFFICE_ENGINE_SCHEMA,
    engine: ENGINE,
    packageName: PACKAGE_NAME,
    version: options.version ?? VERSION,
    format: packed.format,
    archive,
    sha256: packed.sha256,
    compressedBytes: packed.compressedBytes,
    unpackedBytes: packed.unpackedBytes,
    fileCount: packed.fileCount,
  };
  writeFileSync(join(resourcesPath, ...OFFICE_ENGINE_MANIFEST_PARTS), `${JSON.stringify(manifest, null, 2)}\n`);
  return { resourcesPath, archivePath, manifest, sourceDir };
}

/** Build a minimal synthetic USTAR tar buffer for negative security tests. */
function makeRawTar(entries) {
  const chunks = [];
  for (const { name, typeflag = '0', content = Buffer.alloc(0) } of entries) {
    const header = Buffer.alloc(512);
    header.write(name, 0, Math.min(Buffer.byteLength(name), 100), 'utf8');
    header.write('0000644\0', 100, 8, 'ascii');
    header.write('0000000\0', 108, 8, 'ascii');
    header.write('0000000\0', 116, 8, 'ascii');
    header.write(`${content.length.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
    header.write(`${'0'.repeat(11)}\0`, 136, 12, 'ascii');
    header.fill(0x20, 148, 156);
    header[156] = typeflag.charCodeAt(0);
    header.write('ustar\0', 257, 6, 'ascii');
    header.write('00', 263, 2, 'ascii');
    let sum = 0;
    for (let i = 0; i < 512; i += 1) sum += header[i];
    header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
    chunks.push(header);
    if (content.length > 0) {
      chunks.push(content);
      const pad = Math.ceil(content.length / 512) * 512 - content.length;
      if (pad > 0) chunks.push(Buffer.alloc(pad));
    }
  }
  chunks.push(Buffer.alloc(1024));
  return Buffer.concat(chunks);
}

test('packOfficeEngineArchive 与 extractOfficeEngineArchive 支持 zstd/gzip、超长 PAX 路径并保持字节确定性', (t) => {
  const root = temp(t);
  const sourceDir = createFakeEngineDir(root, { longPath: true });

  for (const format of ['tar+zstd', 'tar+gzip']) {
    const outA = join(root, `a.${format}`);
    const outB = join(root, `b.${format}`);
    const packedA = packOfficeEngineArchive(sourceDir, outA, { format, compressionLevel: 3 });
    const packedB = packOfficeEngineArchive(sourceDir, outB, { format, compressionLevel: 3 });
    assert.equal(packedA.sha256, packedB.sha256, `${format} must be deterministic`);
    assert.deepEqual(readFileSync(outA), readFileSync(outB));

    const dest = join(root, `extracted-${format}`);
    const extracted = extractOfficeEngineArchive(readFileSync(outA), dest, {
      expectedSha256: packedA.sha256,
      format,
    });
    assert.equal(extracted.fileCount, packedA.fileCount);
    assert.equal(extracted.unpackedBytes, packedA.unpackedBytes);
    assert.deepEqual(readFileSync(join(dest, 'bin/dsoffice.exe')), Buffer.from('MZfake-dsoffice-binary'));
    const deep = `program/share/${'very-long-segment-name-'.repeat(5)}deep-file.dat`;
    assert.equal(readFileSync(join(dest, deep), 'utf8'), 'long-path-content');
  }
});

test('反向：归档摘要被篡改、路径穿越、符号链接、重复条目与超额体积均 fail-closed 拒绝', (t) => {
  const root = temp(t);
  const { archivePath, manifest } = stageArchiveFixture(root);
  const bytes = readFileSync(archivePath);

  // Tampered SHA-256
  assert.throws(
    () => extractOfficeEngineArchive(bytes, join(root, 'tampered'), { expectedSha256: '0'.repeat(64), format: manifest.format }),
    (error) => error instanceof OfficeEngineError && error.code === 'OFFICE_ENGINE_DIGEST_MISMATCH',
  );

  // Path traversal
  const traversal = zstdCompressSync(makeRawTar([{ name: '../escape.txt', content: Buffer.from('bad') }]));
  assert.throws(
    () => extractOfficeEngineArchive(traversal, join(root, 'traversal'), { format: 'tar+zstd' }),
    (error) => error instanceof OfficeEngineError && error.code === 'OFFICE_ENGINE_ARCHIVE_CORRUPT',
  );

  // Symlink entry
  const symlinkTar = zstdCompressSync(makeRawTar([{ name: 'bin/link', typeflag: '2' }]));
  assert.throws(
    () => extractOfficeEngineArchive(symlinkTar, join(root, 'symlink'), { format: 'tar+zstd' }),
    (error) => error instanceof OfficeEngineError && error.code === 'OFFICE_ENGINE_ARCHIVE_CORRUPT',
  );

  // Duplicate entry
  const dupTar = zstdCompressSync(makeRawTar([
    { name: 'a.txt', content: Buffer.from('1') },
    { name: 'a.txt', content: Buffer.from('2') },
  ]));
  assert.throws(
    () => extractOfficeEngineArchive(dupTar, join(root, 'dup'), { format: 'tar+zstd' }),
    (error) => error instanceof OfficeEngineError && error.code === 'OFFICE_ENGINE_ARCHIVE_CORRUPT',
  );

  // Size budget exceeded
  assert.throws(
    () => extractOfficeEngineArchive(bytes, join(root, 'budget'), {
      format: manifest.format,
      limits: { compressedBytes: 1024 * 1024, totalBytes: 10, fileBytes: 10, maxFiles: 100 },
    }),
    (error) => error instanceof OfficeEngineError && error.code === 'OFFICE_ENGINE_ARCHIVE_TOO_LARGE',
  );
});

test('ensureOfficeEngineExtracted 首次原子解压、命中缓存跳过归档、回收陈旧锁并清理旧版本槽位', (t) => {
  const root = temp(t);
  const { resourcesPath, archivePath, manifest } = stageArchiveFixture(root);
  const cacheRoot = join(root, 'local-cache');

  // Seed an older slot and an unrelated directory
  const oldSlot = join(cacheRoot, `${ENGINE}-0.2.3-aaaaaaaaaaaa`);
  const unrelated = join(cacheRoot, 'unrelated-dir');
  mkdirSync(oldSlot, { recursive: true });
  mkdirSync(unrelated, { recursive: true });

  // Seed a stale lock file (10 minutes old)
  const slotName = officeEngineSlotName(manifest);
  const lockPath = join(cacheRoot, `${slotName}.lock`);
  writeFileSync(lockPath, JSON.stringify({ pid: 999999 }));
  const past = new Date(Date.now() - 10 * 60_000);
  utimesSync(lockPath, past, past);

  // First extraction succeeds, reclaims stale lock, cleans old slot, keeps unrelated dir
  const pkgPath = ensureOfficeEngineExtracted({ resourcesPath, cacheRoot });
  assert.equal(existsSync(pkgPath), true);
  assert.equal(JSON.parse(readFileSync(pkgPath, 'utf8')).version, VERSION);
  assert.equal(existsSync(join(cacheRoot, slotName, '.ready')), true);
  assert.equal(existsSync(lockPath), false);
  assert.equal(existsSync(oldSlot), false, 'older engine slot must be pruned');
  assert.equal(existsSync(unrelated), true, 'unrelated directory must stay');

  // Cache hit: even if archive is removed, ready slot returns immediately without re-extracting
  rmSync(archivePath);
  const cachedPath = ensureOfficeEngineExtracted({ resourcesPath, cacheRoot });
  assert.equal(cachedPath, pkgPath);
});

test('反向：磁盘空间不足或归档缺关键二进制时给出明确错误码且不留半成品', (t) => {
  const root = temp(t);
  const { resourcesPath, manifest } = stageArchiveFixture(root);
  const cacheRoot = join(root, 'cache-disk-full');

  assert.throws(
    () => ensureOfficeEngineExtracted({
      resourcesPath,
      cacheRoot,
      statfs: () => ({ bavail: 1, bsize: 4096 }),
    }),
    (error) => error instanceof OfficeEngineError && error.code === 'OFFICE_ENGINE_DISK_FULL',
  );
  assert.equal(existsSync(join(cacheRoot, officeEngineSlotName(manifest))), false);

  // Incomplete archive missing bin/dsoffice.exe
  const rootIncomplete = temp(t);
  const incomplete = stageArchiveFixture(rootIncomplete, { includeExecutable: false });
  const cacheIncomplete = join(rootIncomplete, 'cache-incomplete');
  assert.throws(
    () => ensureOfficeEngineExtracted({ resourcesPath: incomplete.resourcesPath, cacheRoot: cacheIncomplete }),
    (error) => error instanceof OfficeEngineError && error.code === 'OFFICE_ENGINE_INCOMPLETE',
  );
  assert.equal(existsSync(join(cacheIncomplete, officeEngineSlotName(incomplete.manifest))), false);
});

test('installLazyOfficeEngine 只拦截目标引擎 manifest 解析，其余请求零开销透传，无 manifest 时不安装钩子', (t) => {
  const root = temp(t);
  // Absent manifest -> no-op
  const empty = installLazyOfficeEngine({ resourcesPath: join(root, 'no-office-engine') });
  assert.equal(empty.installed, false);

  const { resourcesPath } = stageArchiveFixture(root);
  const cacheRoot = join(root, 'hook-cache');
  const passthrough = [];
  const fakeModuleApi = {
    _resolveFilename(request) {
      passthrough.push(request);
      return `/resolved/${request}`;
    },
  };
  let extractCalls = 0;
  const hook = installLazyOfficeEngine({
    resourcesPath,
    cacheRoot,
    moduleApi: fakeModuleApi,
    extract: (opts) => {
      extractCalls += 1;
      return ensureOfficeEngineExtracted(opts);
    },
  });
  t.after(() => hook.restore?.());
  assert.equal(hook.installed, true);
  assert.equal(hook.packageName, PACKAGE_NAME);

  // Non-target requests pass through without triggering extraction
  assert.equal(fakeModuleApi._resolveFilename('node:fs'), '/resolved/node:fs');
  assert.equal(fakeModuleApi._resolveFilename('@deepseek-ai/dsh/package.json'), '/resolved/@deepseek-ai/dsh/package.json');
  assert.equal(extractCalls, 0);
  assert.deepEqual(passthrough, ['node:fs', '@deepseek-ai/dsh/package.json']);

  // First target request triggers extraction; second hits in-memory cache
  const first = fakeModuleApi._resolveFilename(`${PACKAGE_NAME}/package.json`);
  const second = fakeModuleApi._resolveFilename(`${PACKAGE_NAME}/package.json`);
  assert.equal(first, second);
  assert.equal(extractCalls, 1);
  assert.equal(existsSync(first), true);

  hook.restore();
  assert.equal(fakeModuleApi._resolveFilename(`${PACKAGE_NAME}/package.json`), `/resolved/${PACKAGE_NAME}/package.json`);
});

test('defaultOfficeEngineCacheRoot 与 cleanupOfficeEngineCache 使用非漫游目录并支持卸载清理', (t) => {
  const root = temp(t);
  const localAppData = join(root, 'LocalAppData');
  const winCache = defaultOfficeEngineCacheRoot({ platform: 'win32', env: { LOCALAPPDATA: localAppData }, home: root });
  assert.equal(winCache, join(localAppData, 'heluo-forge', 'office-engine'));

  assert.equal(cleanupOfficeEngineCache({ platform: 'win32', env: { LOCALAPPDATA: localAppData }, home: root }), false);
  mkdirSync(join(winCache, 'slot-1'), { recursive: true });
  writeFileSync(join(winCache, 'slot-1', 'dsoffice.exe'), 'x');
  assert.equal(cleanupOfficeEngineCache({ platform: 'win32', env: { LOCALAPPDATA: localAppData }, home: root }), true);
  assert.equal(existsSync(winCache), false);

  // Invalid manifest JSON fails closed
  const badResources = join(root, 'bad-res');
  mkdirSync(join(badResources, OFFICE_ENGINE_DIR), { recursive: true });
  writeFileSync(join(badResources, ...OFFICE_ENGINE_MANIFEST_PARTS), '{ bad json');
  assert.throws(
    () => readOfficeEngineManifest(badResources),
    (error) => error instanceof OfficeEngineError && error.code === 'OFFICE_ENGINE_MANIFEST_INVALID',
  );
  // Sanity check SHA-256 helper consistency
  assert.equal(createHash('sha256').update('ok').digest('hex').length, 64);
});
