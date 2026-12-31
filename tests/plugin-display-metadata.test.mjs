import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, resolve, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { unfenced } from '../scripts/lib/doc-rules.mjs';

const packages = new URL('../packages/', import.meta.url);
// Shrinking ratchet: remove packages once their detail pages stop linking outside the package root.
const LEGACY_ESCAPING_DETAIL_ALLOWLIST = new Set(['@heluo/forge-core-brand']);

function flattenKeys(value, prefix = '') {
  const keys = new Set();
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return keys;
  for (const [key, nested] of Object.entries(value)) {
    const full = prefix ? `${prefix}.${key}` : key;
    if (nested !== null && typeof nested === 'object' && !Array.isArray(nested)) {
      for (const child of flattenKeys(nested, full)) keys.add(child);
    } else {
      keys.add(full);
    }
  }
  return keys;
}

function findEscapingDetailLinks(pkgRoot, detailRel, detailText) {
  const escaping = [];
  const baseDir = dirname(resolve(pkgRoot, detailRel));
  const pkgPrefix = `${resolve(pkgRoot)}${sep}`;
  const visibleText = unfenced(detailText).join('\n');
  for (const match of visibleText.matchAll(/!?\[[^\]\n]*\]\(([^)\n]+)\)/gu)) {
    let target = match[1].trim();
    if (target.startsWith('<')) {
      const closing = target.indexOf('>');
      target = closing === -1
        ? target.slice(1).trim().split(/\s+/u)[0]
        : target.slice(1, closing).trim();
    } else {
      target = target.split(/\s+/u)[0];
    }
    target = target.split('#')[0].split('?')[0].trim();
    if (!target) continue;
    if (/^file:/iu.test(target) || /^[a-z]:[\\/]/iu.test(target)) {
      escaping.push(target);
      continue;
    }
    if (/^[a-z][a-z0-9+.-]*:/iu.test(target)) continue;
    const resolved = resolve(baseDir, target);
    if (!resolved.startsWith(pkgPrefix) && resolved !== resolve(pkgRoot)) {
      escaping.push(target);
    }
  }
  return escaping;
}

function validatePluginDisplayMetadata({
  pkgName,
  pkgRoot,
  files,
  locales,
  readDetail,
  allowEscaping = false,
}) {
  const errors = [];
  const zh = locales.zh;
  const en = locales.en;
  if (!zh || !en) {
    errors.push(`${pkgName}: must ship both locale/zh.json and locale/en.json`);
    return { errors, escapingCount: 0 };
  }
  const zhKeys = flattenKeys(zh);
  const enKeys = flattenKeys(en);
  for (const key of zhKeys) {
    if (!enKeys.has(key)) errors.push(`${pkgName}: locale key "${key}" present in zh.json but missing in en.json`);
  }
  for (const key of enKeys) {
    if (!zhKeys.has(key)) errors.push(`${pkgName}: locale key "${key}" present in en.json but missing in zh.json`);
  }
  let escapingCount = 0;
  for (const language of ['zh', 'en']) {
    const meta = locales[language]?.meta ?? {};
    for (const field of ['title', 'description', 'detail']) {
      if (typeof meta[field] !== 'string' || !meta[field].trim()) {
        errors.push(`${pkgName} (${language}): meta.${field} must be a non-empty string`);
      }
    }
    if (typeof meta.detail !== 'string' || !meta.detail.trim()) continue;
    if (/^readme\.md$/iu.test(basename(meta.detail))) {
      errors.push(`${pkgName} (${language}): meta.detail must not point to README.md (got "${meta.detail}")`);
    }
    if (!files.some((file) => meta.detail === file || meta.detail.startsWith(`${file}/`))) {
      errors.push(`${pkgName} (${language}): meta.detail "${meta.detail}" must ship in package.json#files`);
    }
    const text = readDetail(meta.detail);
    if (typeof text !== 'string') {
      errors.push(`${pkgName} (${language}): meta.detail "${meta.detail}" does not exist`);
      continue;
    }
    const [heading] = text.split(/\r?\n/u, 1);
    if (typeof meta.title === 'string' && meta.title.trim() && heading !== `# ${meta.title}`) {
      errors.push(`${pkgName} (${language}): first heading "${heading}" must match "# ${meta.title}"`);
    }
    const escaping = findEscapingDetailLinks(pkgRoot, meta.detail, text);
    escapingCount += escaping.length;
    if (!allowEscaping && escaping.length > 0) {
      errors.push(`${pkgName} (${language}): ${meta.detail} has relative link(s) escaping package root: ${escaping.join(', ')}`);
    }
  }
  return { errors, escapingCount };
}

for (const entry of readdirSync(packages, { withFileTypes: true })) {
  if (!entry.isDirectory() || !entry.name.startsWith('forge-')) continue;

  const root = new URL(`${entry.name}/`, packages);
  const manifestPath = new URL('package.json', root);
  if (!existsSync(manifestPath)) continue;
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (!manifest.files?.includes('locale')) continue;

  test(`${manifest.name} ships parity zh/en plugin metadata and valid user-facing details`, () => {
    const pkgRoot = fileURLToPath(root);
    const locales = {};
    for (const language of ['zh', 'en']) {
      const localeUrl = new URL(`locale/${language}.json`, root);
      locales[language] = existsSync(localeUrl) ? JSON.parse(readFileSync(localeUrl, 'utf8')) : null;
    }
    const allowEscaping = LEGACY_ESCAPING_DETAIL_ALLOWLIST.has(manifest.name);
    const { errors, escapingCount } = validatePluginDisplayMetadata({
      pkgName: manifest.name,
      pkgRoot,
      files: manifest.files,
      locales,
      readDetail: (detailRel) => {
        const detailPath = resolve(pkgRoot, detailRel);
        const pkgPrefix = `${resolve(pkgRoot)}${sep}`;
        if (!detailPath.startsWith(pkgPrefix)) return null;
        return existsSync(detailPath) ? readFileSync(detailPath, 'utf8') : null;
      },
      allowEscaping,
    });
    assert.deepEqual(errors, []);
    if (allowEscaping) {
      assert.ok(escapingCount > 0, `${manifest.name} no longer has escaping detail links; remove it from LEGACY_ESCAPING_DETAIL_ALLOWLIST`);
    }
  });
}

test('plugin display metadata validator rejects missing description, locale mismatch, README detail, and escaping links', () => {
  const pkgRoot = '/synthetic/packages/forge-demo';
  const baseZh = { meta: { title: '示例', description: '说明', detail: 'docs/DETAIL.zh.md' } };
  const baseEn = { meta: { title: 'Demo', description: 'Desc', detail: 'docs/DETAIL.md' } };
  const readOk = (rel) => (rel.endsWith('.zh.md') ? '# 示例\n' : '# Demo\n');

  assert.deepEqual(
    validatePluginDisplayMetadata({ pkgName: '@heluo/forge-demo', pkgRoot, files: ['locale', 'docs'], locales: { zh: baseZh, en: baseEn }, readDetail: readOk }).errors,
    [],
  );

  const missingDesc = validatePluginDisplayMetadata({
    pkgName: '@heluo/forge-demo',
    pkgRoot,
    files: ['locale', 'docs'],
    locales: { zh: { meta: { title: '示例', description: ' ', detail: 'docs/DETAIL.zh.md' } }, en: baseEn },
    readDetail: readOk,
  }).errors;
  assert.ok(missingDesc.some((e) => e.includes('meta.description')), missingDesc.join('\n'));

  const keyMismatch = validatePluginDisplayMetadata({
    pkgName: '@heluo/forge-demo',
    pkgRoot,
    files: ['locale', 'docs'],
    locales: { zh: { ...baseZh, extra: 'x' }, en: baseEn },
    readDetail: readOk,
  }).errors;
  assert.ok(keyMismatch.some((e) => e.includes('missing in en.json')), keyMismatch.join('\n'));

  const readmeDetail = validatePluginDisplayMetadata({
    pkgName: '@heluo/forge-demo',
    pkgRoot,
    files: ['locale', 'README.md'],
    locales: { zh: { meta: { ...baseZh.meta, detail: 'README.md' } }, en: { meta: { ...baseEn.meta, detail: 'docs/DETAIL.md' } } },
    readDetail: (rel) => (rel === 'README.md' ? '# 示例\n' : '# Demo\n'),
  }).errors;
  assert.ok(readmeDetail.some((e) => e.includes('must not point to README.md')), readmeDetail.join('\n'));

  const escaping = validatePluginDisplayMetadata({
    pkgName: '@heluo/forge-demo',
    pkgRoot,
    files: ['locale', 'docs'],
    locales: { zh: baseZh, en: baseEn },
    readDetail: (rel) => (rel.endsWith('.zh.md') ? '# 示例\n\n见 [外部](../../other/spec.md)\n' : '# Demo\n'),
  }).errors;
  assert.ok(escaping.some((e) => e.includes('escaping package root')), escaping.join('\n'));

  assert.deepEqual(
    validatePluginDisplayMetadata({
      pkgName: '@heluo/forge-demo',
      pkgRoot,
      files: ['locale', 'docs'],
      locales: { zh: baseZh, en: baseEn },
      readDetail: (rel) => (rel.endsWith('.zh.md') ? '# 示例\n\n```md\n[外部](../../other/spec.md)\n```\n' : '# Demo\n'),
    }).errors,
    [],
  );

  const localSchemeErrors = validatePluginDisplayMetadata({
    pkgName: '@heluo/forge-demo',
    pkgRoot,
    files: ['locale', 'docs'],
    locales: { zh: baseZh, en: baseEn },
    readDetail: (rel) => (rel.endsWith('.zh.md')
      ? '# 示例\n\n[本地](file:///etc/passwd) [盘符](C:/demo/spec.md)\n'
      : '# Demo\n'),
  }).errors;
  assert.ok(localSchemeErrors.some((e) => e.includes('escaping package root') && e.includes('file:///etc/passwd')), localSchemeErrors.join('\n'));
  assert.ok(localSchemeErrors.some((e) => e.includes('escaping package root') && e.includes('C:/demo/spec.md')), localSchemeErrors.join('\n'));

  const unclosedAngleErrors = validatePluginDisplayMetadata({
    pkgName: '@heluo/forge-demo',
    pkgRoot,
    files: ['locale', 'docs'],
    locales: { zh: baseZh, en: baseEn },
    readDetail: (rel) => (rel.endsWith('.zh.md') ? '# 示例\n\n[broken](<../../other/spec.md)\n' : '# Demo\n'),
  }).errors;
  assert.ok(unclosedAngleErrors.some((e) => e.includes('escaping package root') && e.includes('../../other/spec.md')), unclosedAngleErrors.join('\n'));

  const missingDetailErrors = validatePluginDisplayMetadata({
    pkgName: '@heluo/forge-demo',
    pkgRoot,
    files: ['locale', 'docs'],
    locales: { zh: baseZh, en: baseEn },
    readDetail: (rel) => (rel.endsWith('.zh.md') ? null : '# Demo\n'),
  }).errors;
  assert.ok(missingDetailErrors.some((e) => e.includes('does not exist')), missingDetailErrors.join('\n'));
});
