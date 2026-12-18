import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const pkgDir = dirname(dirname(fileURLToPath(import.meta.url)));
const manifest = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
const patchText = readFileSync(join(pkgDir, 'cordis.patch.yml'), 'utf8');
const localeEn = JSON.parse(readFileSync(join(pkgDir, 'locale/en.json'), 'utf8'));
const localeZh = JSON.parse(readFileSync(join(pkgDir, 'locale/zh.json'), 'utf8'));
const readmeText = readFileSync(join(pkgDir, 'README.md'), 'utf8');

function checkManifest(pkg) {
  assert.equal(pkg.name, '@heluo/forge-plugin-workspace-recency');
  assert.equal(pkg.private, true);
  assert.equal(pkg.type, 'module');
  assert.match(pkg.engines?.dsh ?? '', /^>=\d+\.\d+\.\d+/u);
  assert.equal(typeof pkg.scripts?.test, 'string');
  for (const script of ['preinstall', 'install', 'postinstall', 'prepare']) {
    assert.equal(pkg.scripts?.[script], undefined, `must not declare install-time script ${script}`);
  }
  assert.equal(pkg.dsh?.bundle?.patch, './cordis.patch.yml');
  assert.equal(pkg.dsh?.client, undefined, 'this plugin is host-only and must not declare a browser half');
  for (const required of ['src', 'docs', 'locale', 'icon.svg', 'cordis.patch.yml', 'README.md']) {
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes(required), `files must include ${required}`);
    assert.ok(existsSync(join(pkgDir, required)), `declared file ${required} must exist`);
  }
  assert.deepEqual(Object.keys(pkg.peerDependencies ?? {}), ['@heluo/forge-enterprise-bundle']);
  assert.equal(pkg.peerDependencies['@heluo/forge-enterprise-bundle'], 'workspace:*');
  assert.notEqual(pkg.peerDependenciesMeta?.['@heluo/forge-enterprise-bundle']?.optional, true);
  assert.equal(existsSync(join(pkgDir, pkg.main)), true, 'main entry must exist');
}

function checkPatchLayer(text) {
  assert.match(text, /id:\s*heluo-workspace-recency-gate/u);
  assert.match(text, /id:\s*heluo-workspace-recency/u);
  assert.match(text, /name:\s*'@heluo\/forge-plugin-workspace-recency'/u);
  assert.match(text, /inject:\s*\{\s*forgeEnterpriseBase:\s*true,\s*'forgeEnterpriseBase@0\.1\.0':\s*true\s*\}/u);
  assert.doesNotMatch(text, /^\s+isolate:/mu);
  assert.doesNotMatch(text, /^\s+(permission|sandbox):/mu);
}

function checkDetailPage(locale, language) {
  const detailPath = join(pkgDir, locale.meta.detail);
  assert.ok(locale.meta.title?.trim(), `${language} title is required`);
  assert.ok(locale.meta.description?.trim(), `${language} description is required`);
  assert.notEqual(locale.meta.detail, 'README.md', `${language} meta.detail must not point to README.md`);
  assert.ok(manifest.files.some((file) => locale.meta.detail === file || locale.meta.detail.startsWith(`${file}/`)),
    `${locale.meta.detail} must ship in the package`);
  const content = readFileSync(detailPath, 'utf8');
  const [heading] = content.split(/\r?\n/u, 1);
  assert.equal(heading, `# ${locale.meta.title}`);
  // P10: concise user-facing copy without internal implementation terms or escaping links.
  assert.doesNotMatch(content, /\]\(\s*\.\.\//u, `${language} detail page must not link outside package`);
  assert.doesNotMatch(content, /cordis|ctx\.[A-Za-z]|workspaceRegistry|insertBefore|sessionController|session\/event/iu,
    `${language} detail page must stay user-facing`);
  assert.doesNotMatch(content, /恢复原来的工作区顺序|restores the original workspace order/iu,
    `${language} detail page must not promise restoring the original order on disable`);
  assert.ok(content.length <= 1500, `${language} detail page should fit one screen`);
  assert.match(content, /## (?:主要功能|Features)/u);
  assert.match(content, /## (?:使用方式|Usage)/u);
}

function checkReadme(text) {
  assert.match(text, /^状态：可用$/mu, 'README must declare 状态：可用');
  assert.match(text, /真实.*宿主.*尚未实测|尚未实测/u, 'README must state the real-host verification boundary');
  assert.doesNotMatch(text, /停用本插件[^。\n]*恢复(?:宿主)?原有(?:的)?工作区顺序/u,
    'README must not promise restoring the original order on disable');
}

function checkLogBoundary(indexText, recencyText) {
  assert.match(indexText, /Array\.isArray\(registry\?\.archivedSessionIds\)/u,
    'admission must require workspaceRegistry.archivedSessionIds as an array');
  assert.match(recencyText, /describeFailure/u, 'runtime failures must go through the sanitizer in errors.mjs');
  assert.doesNotMatch(indexText, /\berror\??\.message\b/u, 'entry must not log raw host error messages');
  assert.doesNotMatch(recencyText, /\berror\??\.message\b/u, 'runtime must not copy raw host error messages');
}

function keyTree(obj, prefix = '') {
  return Object.keys(obj).sort().flatMap((key) => {
    const value = obj[key];
    const next = prefix ? `${prefix}.${key}` : key;
    return value && typeof value === 'object' && !Array.isArray(value) ? keyTree(value, next) : [next];
  });
}

test('package manifest, files, and locale parity satisfy bundle closure and P10 rules', () => {
  checkManifest(manifest);
  assert.deepEqual(keyTree(localeEn), keyTree(localeZh));
  checkReadme(readmeText);
  checkDetailPage(localeZh, 'zh');
  checkDetailPage(localeEn, 'en');
});

test('cordis.patch.yml gates the plugin under forgeEnterpriseBase without bypass', () => {
  checkPatchLayer(patchText);
});

test('module boundaries keep host state in recency.mjs and pure planning in plan.mjs', () => {
  const indexText = readFileSync(join(pkgDir, 'src', 'index.mjs'), 'utf8');
  const recencyText = readFileSync(join(pkgDir, 'src', 'recency.mjs'), 'utf8');
  assert.doesNotMatch(indexText, /\blet\s+[A-Za-z_$]/u, 'P2: entry index.mjs must not hold mutable state');
  assert.doesNotMatch(indexText, /\.insertBefore\s*\(/u, 'P2: entry index.mjs must not perform reorder writes');
  assert.doesNotMatch(indexText, /\.list\s*\(/u, 'P2: entry index.mjs must not read host data directly');
  checkLogBoundary(indexText, recencyText);

  const planText = readFileSync(join(pkgDir, 'src', 'plan.mjs'), 'utf8');
  assert.doesNotMatch(planText, /workspaceRegistry|sessionController|ctx\.|Date\.now|Math\.random/u,
    'plan.mjs must stay pure and deterministic');

  const files = readdirSync(join(pkgDir, 'src'));
  assert.deepEqual(files.sort(), ['errors.mjs', 'index.mjs', 'plan.mjs', 'recency.mjs']);
});

test('P9 mutation proof: package-shape guards fail when violated', () => {
  assert.throws(() => checkManifest({ ...manifest, scripts: { ...manifest.scripts, postinstall: 'echo bad' } }), /postinstall/u);
  assert.throws(() => checkManifest({ ...manifest, peerDependenciesMeta: { '@heluo/forge-enterprise-bundle': { optional: true } } }));
  assert.throws(() => checkManifest({ ...manifest, dsh: { ...manifest.dsh, client: { platform: 'web' } } }), /host-only/u);
  assert.throws(() => checkPatchLayer(patchText.replace('forgeEnterpriseBase: true', 'forgeEnterpriseBase: false')));
  assert.throws(() => checkDetailPage({ meta: { ...localeZh.meta, detail: 'README.md' } }, 'zh'), /README\.md/u);
  assert.throws(() => checkDetailPage({ meta: { ...localeZh.meta, title: 'Wrong' } }, 'zh'), /strictly equal/u);
  assert.throws(() => checkReadme(readmeText.replace('状态：可用', '状态：规划')), /状态：可用/u);
  assert.throws(() => checkReadme(`${readmeText}\n停用本插件即可恢复宿主原有工作区顺序`), /must not promise/u);
  const indexText = readFileSync(join(pkgDir, 'src', 'index.mjs'), 'utf8');
  const recencyText = readFileSync(join(pkgDir, 'src', 'recency.mjs'), 'utf8');
  assert.throws(() => checkLogBoundary(indexText.replaceAll('archivedSessionIds', 'archived'), recencyText), /archivedSessionIds/u);
  assert.throws(() => checkLogBoundary(indexText, recencyText.replaceAll('describeFailure', 'describe')), /sanitizer/u);
  assert.throws(() => checkLogBoundary(`${indexText}\nerror.message`, recencyText), /raw host error messages/u);
});
