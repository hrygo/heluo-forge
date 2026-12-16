import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const pkgDir = dirname(dirname(fileURLToPath(import.meta.url)));
const manifest = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
const patchText = readFileSync(join(pkgDir, 'cordis.patch.yml'), 'utf8');
const localeEn = JSON.parse(readFileSync(join(pkgDir, 'locale/en.json'), 'utf8'));
const localeZh = JSON.parse(readFileSync(join(pkgDir, 'locale/zh.json'), 'utf8'));

function checkManifest(pkg) {
  assert.equal(pkg.name, '@heluo/forge-plugin-desktop-actions');
  assert.equal(pkg.private, true);
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.license, 'Apache-2.0');
  assert.match(pkg.engines?.dsh ?? '', /^>=\d+\.\d+\.\d+/u);
  for (const script of ['preinstall', 'install', 'postinstall', 'prepare']) {
    assert.equal(pkg.scripts?.[script], undefined, `must not declare install-time script ${script}`);
  }
  assert.equal(pkg.dsh?.bundle?.patch, './cordis.patch.yml');
  assert.equal(pkg.dsh?.client?.platform, 'web');
  assert.equal(pkg.dsh?.client?.immediately, true);
  assert.deepEqual(pkg.dsh?.client?.inject, ['slots', 'locale']);
  for (const required of ['src', 'client.js', 'locale', 'icon.svg', 'cordis.patch.yml', 'README.md', 'docs']) {
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes(required), `files must include ${required}`);
    assert.ok(existsSync(join(pkgDir, required)), `declared file ${required} must exist`);
  }
  assert.deepEqual(Object.keys(pkg.peerDependencies ?? {}).sort(), ['@heluo/forge-enterprise-bundle', 'react']);
  assert.equal(pkg.peerDependencies['@heluo/forge-enterprise-bundle'], 'workspace:*');
  assert.notEqual(pkg.peerDependenciesMeta?.['@heluo/forge-enterprise-bundle']?.optional, true);
  assert.equal(pkg.peerDependenciesMeta?.react?.optional, true);
}

function checkPatchLayer(text) {
  assert.match(text, /id:\s*heluo-desktop-actions-gate/u);
  assert.match(text, /id:\s*heluo-desktop-actions/u);
  assert.match(text, /name:\s*'@heluo\/forge-plugin-desktop-actions'/u);
  assert.match(text, /inject:\s*\{\s*forgeEnterpriseBase:\s*true,\s*'forgeEnterpriseBase@0\.1\.0':\s*true\s*\}/u);
  assert.doesNotMatch(text, /^\s+isolate:/mu);
  assert.doesNotMatch(text, /^\s+(permission|sandbox):/mu);
}

function keyTree(obj, prefix = '') {
  return Object.keys(obj).sort().flatMap((k) => {
    const val = obj[k];
    const next = prefix ? `${prefix}.${k}` : k;
    return val && typeof val === 'object' && !Array.isArray(val) ? keyTree(val, next) : [next];
  });
}

function checkDetailPage(locale, language) {
  const detailPath = join(pkgDir, locale.meta.detail);
  assert.notEqual(locale.meta.detail, 'README.md', `${language} meta.detail must not point to README.md`);
  const content = readFileSync(detailPath, 'utf8');
  const [heading] = content.split(/\r?\n/u, 1);
  assert.equal(heading, `# ${locale.meta.title}`);
  // P10: employee-facing copy only; no relative links escaping the package, no internal identifiers.
  assert.doesNotMatch(content, /\]\(\s*\.\.\//u, `${language} detail page must not link outside package`);
  assert.doesNotMatch(content, /cordis|__heluoDesktopAction|requestDraftInitialization|ctx\.provide|ChatGPT|Codex/iu);
}

test('package manifest, patch gate, locale parity and detail pages satisfy bundle closure rules', () => {
  checkManifest(manifest);
  checkPatchLayer(patchText);
  assert.deepEqual(keyTree(localeEn), keyTree(localeZh));
  checkDetailPage(localeZh, 'zh');
  checkDetailPage(localeEn, 'en');
});

test('bundled icon.svg is byte-identical to the registered XiaoYuan brand asset', () => {
  const actual = readFileSync(join(pkgDir, 'icon.svg'));
  const canonical = readFileSync(
    join(pkgDir, '..', '..', 'docs', 'assets', 'branding', 'cyber-long', 'components', 'forge-xiaoyuan-symbol-on-light.svg'),
  );
  assert.equal(Buffer.compare(actual, canonical), 0);
});

test('host entry stays a pure assembly point without routes, storage or network access', () => {
  const entry = readFileSync(join(pkgDir, 'src', 'index.mjs'), 'utf8');
  assert.doesNotMatch(entry, /webServer|register\(|fetch\(|node:https?|readFileSync|credentials/u);
  assert.match(entry, /export const inject = \[\];/u);
});

test('README states availability and verification boundary', () => {
  const readme = readFileSync(join(pkgDir, 'README.md'), 'utf8');
  assert.match(readme, /状态：可用/u);
  assert.match(readme, /desktop-integration\.mjs/u);
  assert.match(readme, /node --test packages\/forge-plugin-desktop-actions\/test\/\*\.test\.mjs/u);
});

test('P9 mutation proof: package-shape guards fail when violated', () => {
  assert.throws(() => checkManifest({ ...manifest, scripts: { ...manifest.scripts, postinstall: 'echo bad' } }), /postinstall/u);
  assert.throws(() => checkManifest({ ...manifest, peerDependenciesMeta: { react: { optional: false } } }));
  assert.throws(() => checkPatchLayer(patchText.replace('forgeEnterpriseBase: true', 'forgeEnterpriseBase: false')));
  assert.throws(() => checkDetailPage({ meta: { ...localeZh.meta, detail: 'README.md' } }, 'zh'));
});
