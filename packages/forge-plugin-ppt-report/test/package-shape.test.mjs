import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const pkgDir = fileURLToPath(new URL('..', import.meta.url));
const manifest = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
const localeZh = JSON.parse(readFileSync(join(pkgDir, 'locale', 'zh.json'), 'utf8'));
const localeEn = JSON.parse(readFileSync(join(pkgDir, 'locale', 'en.json'), 'utf8'));
const patchText = readFileSync(join(pkgDir, 'cordis.patch.yml'), 'utf8');

function checkManifest(pkg) {
  assert.equal(pkg.name, '@heluo/forge-plugin-ppt-report');
  assert.equal(pkg.version, '0.1.0');
  assert.equal(pkg.private, true);
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.license, 'UNLICENSED');
  assert.equal(pkg.engines.dsh, '>=0.3.0-rc.2');
  assert.equal(pkg.main, './src/index.mjs');
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml');
  assert.deepEqual(pkg.scripts, { test: 'node --test' });
  assert.equal(pkg.scripts.postinstall, undefined);
  assert.equal(pkg.scripts.preinstall, undefined);
  assert.deepEqual(pkg.peerDependencies, { '@heluo/forge-enterprise-bundle': 'workspace:*' });
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.optionalDependencies, undefined);
  assert.notEqual(pkg.peerDependenciesMeta?.['@heluo/forge-enterprise-bundle']?.optional, true);
  for (const entry of ['src', 'docs', 'locale', 'icon.svg', 'cordis.patch.yml', 'README.md', 'LICENSE']) {
    assert.ok(pkg.files.includes(entry), `files must include ${entry}`);
  }
  assert.equal(pkg.files.some((entry) => /(?:^|\/)(?:test|tests|coverage)(?:\/|$)/u.test(entry)), false);
  for (const entry of pkg.files) {
    assert.equal(existsSync(resolve(pkgDir, entry)), true, `declared file ${entry} must exist`);
  }
  for (const target of [pkg.main, pkg.exports['.'], pkg.exports['./package.json'], pkg.exports['./snapshot'], pkg.exports['./provider'], pkg.exports['./icon']]) {
    assert.equal(existsSync(resolve(pkgDir, target)), true, `export target ${target} must exist`);
  }
  assert.equal(pkg.exports['./locale/*.json'], './locale/*.json');
  // The upstream snapshot is injected only when a release package is built from a
  // private GitHub Release asset; neither it nor the build-time vendor tree ships
  // in, or is exported from, the source package.
  for (const baked of ['skills', 'upstream', 'third_party', 'source.json', 'vendor']) {
    assert.equal(pkg.files.includes(baked), false, `files must not include build-time input ${baked}`);
  }
  for (const baked of ['skills', 'upstream', 'source.json']) {
    assert.equal(existsSync(join(pkgDir, baked)), false, `the source checkout must not carry ${baked}`);
  }
  assert.equal(pkg.exports['./source.json'], undefined);
  assert.equal(existsSync(join(pkgDir, 'third_party', 'fontTools')), true, 'the build-time fontTools subset stays beside the shell');
  assert.equal(existsSync(join(pkgDir, 'vendor')), false, 'no native-resource vendor directory may sit in the shell');
}

function checkPatchLayer(text) {
  assert.match(text, /id:\s*heluo-ppt-report-gate/u);
  assert.match(text, /id:\s*heluo-ppt-report-skills/u);
  assert.match(text, /name:\s*'@heluo\/forge-plugin-ppt-report'/u);
  assert.match(text, /inject:\s*\{\s*forgeEnterpriseBase:\s*true,\s*'forgeEnterpriseBase@0\.1\.0':\s*true\s*\}/u);
  assert.doesNotMatch(text, /^\s+isolate:/mu);
  assert.doesNotMatch(text, /^\s+(permission|sandbox):/mu);
}

function keyTree(obj, prefix = '') {
  return Object.keys(obj).sort().flatMap((key) => {
    const value = obj[key];
    const next = prefix ? `${prefix}.${key}` : key;
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? keyTree(value, next)
      : [next];
  });
}

function checkDetailPage(meta, language) {
  assert.notEqual(meta.detail, 'README.md', `${language} meta.detail must not point to README.md`);
  assert.match(meta.detail, /^docs\//u, `${language} meta.detail must ship under docs/`);
  const content = readFileSync(join(pkgDir, meta.detail), 'utf8');
  const [heading] = content.split(/\r?\n/u, 1);
  assert.equal(heading, `# ${meta.title}`);
  assert.doesNotMatch(content, /\]\(\s*\.\.\//u, `${language} detail page must not link outside the package`);
  assert.doesNotMatch(content, /\/Users\/|\/home\//u, `${language} detail page must not contain host paths`);
  assert.doesNotMatch(content, /cordis|ctx\.provide|registerProvider|ChatGPT|Codex|node --test|pnpm|npm/iu);
  assert.match(content, language === 'zh' ? /^## 主要功能$/mu : /^## Features$/mu);
  assert.match(content, language === 'zh' ? /^## 使用方式$/mu : /^## Usage$/mu);
  assert.match(content, language === 'zh' ? /汇报/u : /presentation/iu);
}

test('package manifest, files, exports, peer dependency and locales satisfy bundle closure and P10', () => {
  checkManifest(manifest);
  assert.deepEqual(keyTree(localeEn), keyTree(localeZh));
  checkDetailPage(localeZh.meta, 'zh');
  checkDetailPage(localeEn.meta, 'en');
});

test('cordis.patch.yml gates the skill plugin under forgeEnterpriseBase without bypass', () => {
  checkPatchLayer(patchText);
});

test('runtime source stays offline, read-only, free of personal paths, and keeps index.mjs a pure assembly point', () => {
  for (const name of readdirSync(join(pkgDir, 'src'))) {
    const text = readFileSync(join(pkgDir, 'src', name), 'utf8');
    assert.doesNotMatch(text, /api\.github\.com|fetch\s*\(|node:https?/u, `${name} must not touch the network`);
    assert.doesNotMatch(text, /\/Users\/|\/home\//u, `${name} must not contain host paths`);
    assert.doesNotMatch(text, /~\/\.agents\/skills|~\/\.dsh\/skills/u, `${name} must not read user skill directories`);
  }
  const indexText = readFileSync(join(pkgDir, 'src', 'index.mjs'), 'utf8');
  assert.doesNotMatch(indexText, /readFileSync|readdirSync|existsSync|forgeEnterpriseBase|registerEgmSkills/u);
  assert.match(indexText, /createPptReportSkillProvider/u);
});

test('P9 mutation proof: package-shape guards fail when violated', () => {
  assert.throws(() => checkManifest({ ...manifest, scripts: { ...manifest.scripts, postinstall: 'echo bad' } }), /postinstall/u);
  assert.throws(() => checkManifest({ ...manifest, peerDependenciesMeta: { '@heluo/forge-enterprise-bundle': { optional: true } } }));
  assert.throws(() => checkManifest({ ...manifest, files: [...manifest.files, 'source.json'] }), /source\.json/u);
  assert.throws(() => checkManifest({ ...manifest, files: [...manifest.files, 'skills'] }), /skills/u);
  assert.throws(() => checkManifest({ ...manifest, exports: { ...manifest.exports, './source.json': './source.json' } }), /source\.json/u);
  assert.throws(() => checkPatchLayer(patchText.replace('forgeEnterpriseBase: true', 'forgeEnterpriseBase: false')));
  assert.throws(() => checkDetailPage({ ...localeZh.meta, detail: 'README.md' }, 'zh'), /README\.md/u);
});
