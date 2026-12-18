import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

import { CONFIG_KEYS, resolveConfig } from '../src/config.mjs';
import {
  BAKED_KEYS,
  PATCH_PATH,
  normalizeValues,
  packPackage,
  parseBakedConfig,
  renderPatch,
  sourceTreeConfig,
  stagePackage,
  valuesFromEnv,
} from '../scripts/configure.mjs';

/**
 * 读 tgz 的条目名与指定文件。
 *
 * 不用系统 `tar`：Windows 上有没有、是不是 bsdtar 取决于版本，而这只是解一条 ustar 头。
 * 包是 npm 产出的固定形态（无长名、无链接），512 字节头 + 按 512 对齐的数据足够。
 */
function readTgz(path) {
  const buf = gunzipSync(readFileSync(path));
  const names = [];
  const contents = new Map();
  let offset = 0;
  while (offset + 512 <= buf.length) {
    const header = buf.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const name = header.subarray(0, 100).toString('utf8').replace(/\0.*$/u, '');
    const size = Number.parseInt(header.subarray(124, 136).toString('ascii').replace(/\0.*$/u, '').trim(), 8) || 0;
    const start = offset + 512;
    names.push(name);
    contents.set(name, buf.subarray(start, start + size).toString('utf8'));
    offset = start + Math.ceil(size / 512) * 512;
  }
  return { names, contents };
}

const BASE = {
  ksoBaseUrl: 'http://kso.example.com',
  appId: 'AK0123456789',
};

test('未预置就是 `config: {}`——工具照常注册、调用时报缺键，而不是静默连错环境', () => {
  const text = renderPatch({});
  assert.match(text, /config: \{\}/u);
  assert.deepEqual(parseBakedConfig(text), {});
});

test('预置的两个值能原样读回，并且通过插件自己的校验器', () => {
  const text = renderPatch(BASE);
  const baked = parseBakedConfig(text);
  assert.deepEqual(baked, BASE);

  // 关键断言：能写进补丁层 == 宿主装配能接受。这里用的是宿主同一个入口。
  const resolved = resolveConfig(baked);
  assert.equal(resolved.ksoBaseUrl, BASE.ksoBaseUrl);
  assert.equal(resolved.appId, BASE.appId);
  // 密钥不在包里也不在补丁层：它只存在于凭据库
  assert.equal(Object.prototype.hasOwnProperty.call(baked, 'appKey'), false);
});

test('单引号被正确转义，读回不会截断——appId 里出现引号时不能把 YAML 写坏', () => {
  const appId = "AK-it's-odd";
  const text = renderPatch({ ...BASE, appId });
  assert.match(text, /appId: 'AK-it''s-odd'/u);
  assert.equal(parseBakedConfig(text).appId, appId);
});

test('包里这份补丁层只能出现 CONFIG_KEYS 里的键，且 name 是包根名', () => {
  const text = readFileSync(PATCH_PATH, 'utf8');

  // 拼错键名会被宿主校验拒绝，整条 entry 失活、插件与工具一起消失，--dump-config 也看不出来。
  for (const key of Object.keys(parseBakedConfig(text))) {
    assert.ok(CONFIG_KEYS.includes(key), `补丁层出现未知配置项：${key}`);
  }

  // 预置键必须是 CONFIG_KEYS 的子集（反向也挡一次，防止 BAKED_KEYS 里写了宿主不认的字段）。
  for (const key of BAKED_KEYS) {
    assert.ok(CONFIG_KEYS.includes(key), `BAKED_KEYS 含未知配置项：${key}`);
  }

  assert.match(text, /name: '@heluo\/forge-plugin-wps'/u);
  assert.doesNotMatch(text, /name: '@heluo\/forge-plugin-wps\//u, 'name 必须是包根名');
});

test('源码树必须中性：值只该出现在构建产物里，不该进仓库', () => {
  // 这条是回归线：早先的实现在源码树里写值，内网地址因此随仓库一起走。
  assert.deepEqual(sourceTreeConfig(), {}, '源码树的 cordis.patch.yml 被写入了值，先跑 --reset');
});

test('stagePackage 把值写进副本，源码树逐字节不变', () => {
  const before = readFileSync(PATCH_PATH, 'utf8');
  const dir = mkdtempSync(join(tmpdir(), 'forge-docs-stage-'));
  try {
    const staged = join(dir, 'pkg');
    stagePackage({ values: BASE, stageDir: staged });

    const text = readFileSync(join(staged, 'cordis.patch.yml'), 'utf8');
    assert.deepEqual(parseBakedConfig(text), BASE, '副本里的补丁层应当带上值');
    assert.match(text, /name: '@heluo\/forge-plugin-wps'/u);

    // 暂存目录里不该出现 test/ scripts/ cs/ 这些不进包的东西。
    assert.ok(existsSync(join(staged, 'package.json')));
    assert.ok(existsSync(join(staged, 'src', 'config.mjs')));
    assert.ok(!existsSync(join(staged, 'scripts')), 'scripts/ 不该进包');
    assert.ok(!existsSync(join(staged, 'test')), 'test/ 不该进包');

    // 产物不带 scripts：否则终端上 `npm pack` 会因为 scripts/ 不在包内而失败，
    // packPackage 在暂存目录里执行时也会递归触发自己的 prepack。
    const stagedPkg = JSON.parse(readFileSync(join(staged, 'package.json'), 'utf8'));
    assert.equal(stagedPkg.scripts, undefined, '产物 package.json 不该带 scripts');
    assert.equal(stagedPkg.name, '@heluo/forge-plugin-wps');
    assert.equal(stagedPkg.peerDependencies['@heluo/forge-enterprise-bundle'], '0.1.0');

    assert.equal(readFileSync(PATCH_PATH, 'utf8'), before, '源码树被改写了');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('暂存目录非空时拒绝，避免把上一次环境的值混进这一次的包', () => {
  const dir = mkdtempSync(join(tmpdir(), 'forge-docs-stage-'));
  try {
    stagePackage({ values: BASE, stageDir: join(dir, 'pkg') });
    assert.throws(() => stagePackage({ values: BASE, stageDir: join(dir, 'pkg') }), /暂存目录非空/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('--from-env 只认表里的键，前缀对但拼错的键必须报错', () => {
  assert.deepEqual(valuesFromEnv({ FORGE_DOCS_KSO_BASE_URL: 'http://a:1' }), { ksoBaseUrl: 'http://a:1' });

  // 无关变量一律不看：CI 环境里有成百上千个不带前缀的变量。
  assert.deepEqual(valuesFromEnv({ HOME: '/root', PATH: '/bin' }), {});

  // 拼错一个字符就会产出"看着配好了、其实走默认"的包，那种包在终端上表现为连错环境。
  assert.throws(() => valuesFromEnv({ FORGE_DOCS_CS_URL: 'http://a:1' }), /未知的 FORGE_DOCS_\*/u);
});

test('packPackage 产出的 tgz 内含注入值，且包内没有源码树里的构建物', () => {
  const dir = mkdtempSync(join(tmpdir(), 'forge-docs-pack-'));
  try {
    const tgz = packPackage({ values: BASE, outDir: dir });
    assert.ok(existsSync(tgz), `没有产出 tgz：${tgz}`);

    const { names, contents } = readTgz(tgz);
    const patch = contents.get('package/cordis.patch.yml');
    assert.ok(patch, `包内没有补丁层：${names.join(', ')}`);
    assert.equal(parseBakedConfig(patch).ksoBaseUrl, BASE.ksoBaseUrl);
    assert.equal(parseBakedConfig(patch).appId, BASE.appId);

    assert.ok(names.includes('package/src/index.mjs'), '插件入口没进包');
    for (const name of names) {
      assert.doesNotMatch(name, /^package\/(test|scripts|cs)\//u, `不该把构建物打进包：${name}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


test('scopes 可按构建预置：YAML 列表能写能读回，缺省时不写（沿用插件默认集）', () => {
  assert.equal(Object.prototype.hasOwnProperty.call(parseBakedConfig(renderPatch(BASE)), 'scopes'), false);

  const withScopes = { ...BASE, scopes: ['kso.drive.readwrite', 'kso.file.read'] };
  const text = renderPatch(withScopes);
  assert.deepEqual(parseBakedConfig(text), withScopes);
  assert.deepEqual([...resolveConfig(parseBakedConfig(text)).scopes], withScopes.scopes);

  const normalized = normalizeValues({ ...BASE, scopes: 'kso.file.read, kso.file.search' });
  assert.deepEqual(normalized.scopes, ['kso.file.read', 'kso.file.search']);
});

test('--test-app-key 只用于测试构建：密钥进补丁层、版本带 -test 后缀，源码树保持中性', () => {
  const values = { ...BASE, testAppKey: 'unit-key-test-embed' };
  const text = renderPatch(values);
  assert.match(text, /测试构建/u);
  assert.deepEqual(parseBakedConfig(text), values);

  const dir = mkdtempSync(join(tmpdir(), 'forge-docs-testpack-'));
  try {
    const staged = join(dir, 'pkg');
    stagePackage({ values, stageDir: staged });
    const stagedPkg = JSON.parse(readFileSync(join(staged, 'package.json'), 'utf8'));
    assert.match(stagedPkg.version, /-test$/u);
    assert.equal(readFileSync(PATCH_PATH, 'utf8').includes('unit-key-test-embed'), false, '源码树不得残留测试密钥');

    const tgz = packPackage({ values, outDir: dir });
    assert.match(tgz, /-test\.tgz$/u);
    const { names, contents } = readTgz(tgz);
    assert.ok(names.includes('package/docs/DETAIL.zh.md'), '详情页应随包分发');
    assert.ok(names.includes('package/docs/DETAIL.md'), '英文详情页应随包分发');
    assert.equal(parseBakedConfig(contents.get('package/cordis.patch.yml')).testAppKey, 'unit-key-test-embed');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
