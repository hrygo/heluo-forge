import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const pkgDir = dirname(dirname(fileURLToPath(import.meta.url)));
const manifest = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
const patchText = readFileSync(join(pkgDir, 'cordis.patch.yml'), 'utf8');
const localeEn = JSON.parse(readFileSync(join(pkgDir, 'locale/en.json'), 'utf8'));
const localeZh = JSON.parse(readFileSync(join(pkgDir, 'locale/zh.json'), 'utf8'));

function checkManifest(pkg) {
  assert.equal(pkg.name, '@heluo/forge-plugin-egm');
  assert.equal(pkg.private, true);
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.license, 'Apache-2.0');
  assert.match(pkg.engines?.dsh ?? '', /^>=\d+\.\d+\.\d+/u);
  for (const script of ['preinstall', 'install', 'postinstall', 'prepare']) {
    assert.equal(pkg.scripts?.[script], undefined, `must not declare install-time script ${script}`);
  }
  assert.equal(pkg.dsh?.bundle?.patch, './cordis.patch.yml');
  for (const required of ['src', 'docs', 'locale', 'icon.svg', 'cordis.patch.yml', 'README.md', 'LICENSE']) {
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes(required), `files must include ${required}`);
    assert.ok(existsSync(join(pkgDir, required)), `declared file ${required} must exist`);
  }
  assert.equal(pkg.files.includes('upstream'), false, 'upstream snapshot must not be tracked as a static source directory');
  assert.deepEqual(Object.keys(pkg.peerDependencies ?? {}), ['@heluo/forge-enterprise-bundle']);
  assert.equal(pkg.peerDependencies['@heluo/forge-enterprise-bundle'], 'workspace:*');
  assert.notEqual(pkg.peerDependenciesMeta?.['@heluo/forge-enterprise-bundle']?.optional, true);
}

function checkPatchLayer(text) {
  assert.match(text, /id:\s*heluo-egm-gate/u);
  assert.match(text, /id:\s*heluo-egm-skills/u);
  assert.match(text, /name:\s*'@heluo\/forge-plugin-egm'/u);
  assert.match(text, /inject:\s*\{\s*forgeEnterpriseBase:\s*true,\s*'forgeEnterpriseBase@0\.1\.0':\s*true\s*\}/u);
  assert.doesNotMatch(text, /^\s+isolate:/mu);
  assert.doesNotMatch(text, /^\s+(permission|sandbox):/mu);
}

function checkDetailPage(locale, language) {
  const detailPath = join(pkgDir, locale.meta.detail);
  assert.notEqual(locale.meta.detail, 'README.md', `${language} meta.detail must not point to README.md`);
  const content = readFileSync(detailPath, 'utf8');
  const [heading] = content.split(/\r?\n/u, 1);
  assert.equal(heading, `# ${locale.meta.title}`);
  // P10: no relative links escaping package directory, no internal implementation terms, no Codex/ChatGPT copy.
  assert.doesNotMatch(content, /\]\(\s*\.\.\//u, `${language} detail page must not link outside package`);
  assert.doesNotMatch(content, /cordis|ctx\.provide|registerProvider|ChatGPT|Codex|agy plugin/iu);
  for (const entry of ['egm-brainstorm', 'egm-draft', 'egm-review', 'egm-resolve', 'egm-review-loop', 'egm-lite', 'egm-bootstrap', 'egm-drift-report']) {
    assert.ok(content.includes(entry), `${language} detail page must list /${entry}`);
  }
}

function keyTree(obj, prefix = '') {
  return Object.keys(obj).sort().flatMap((k) => {
    const val = obj[k];
    const next = prefix ? `${prefix}.${k}` : k;
    return val && typeof val === 'object' && !Array.isArray(val) ? keyTree(val, next) : [next];
  });
}

test('package manifest, files, and locale parity satisfy bundle closure and P10 rules', () => {
  checkManifest(manifest);
  assert.deepEqual(keyTree(localeEn), keyTree(localeZh));
  checkDetailPage(localeZh, 'zh');
  checkDetailPage(localeEn, 'en');
});

test('cordis.patch.yml gates EGM under forgeEnterpriseBase without bypass', () => {
  checkPatchLayer(patchText);
});

test('runtime source stays offline, read-only, free of hardcoded commits, and keeps P2 pure assembly', () => {
  const srcFiles = readdirSync(join(pkgDir, 'src')).map((name) => join(pkgDir, 'src', name));
  for (const file of srcFiles) {
    const text = readFileSync(file, 'utf8');
    assert.doesNotMatch(text, /2718d15/u, 'must not hardcode upstream commit SHA');
    assert.doesNotMatch(text, /api\.github\.com|codeload\.github\.com|fetch\(|node:https?/u, 'runtime must not touch network');
    assert.doesNotMatch(text, /\.dsh\/egm|\.dsh\/skills/u, 'runtime must not read ~/.dsh/egm or write ~/.dsh/skills');
  }
  const indexText = readFileSync(join(pkgDir, 'src', 'index.mjs'), 'utf8');
  assert.doesNotMatch(indexText, /readFileSync|readdirSync|existsSync/u, 'P2: entry index.mjs only assembles');
  assert.equal(existsSync(resolve(pkgDir, 'upstream')), false, 'upstream snapshot must not be committed to repo');
});

test('P9 mutation proof: package-shape guards fail when violated', () => {
  assert.throws(() => checkManifest({ ...manifest, scripts: { ...manifest.scripts, postinstall: 'echo bad' } }), /postinstall/u);
  assert.throws(() => checkManifest({ ...manifest, peerDependenciesMeta: { '@heluo/forge-enterprise-bundle': { optional: true } } }));
  assert.throws(() => checkPatchLayer(patchText.replace('forgeEnterpriseBase: true', 'forgeEnterpriseBase: false')));
  assert.throws(() => checkDetailPage({ meta: { ...localeZh.meta, detail: 'README.md' } }, 'zh'));
});
