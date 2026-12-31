import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { findEscapingDetailLinks, validatePluginDisplayMetadata } from '../scripts/lib/bundle-rules.mjs';

const packages = new URL('../packages/', import.meta.url);

for (const entry of readdirSync(packages, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const root = new URL(`${entry.name}/`, packages);
  const manifestPath = new URL('package.json', root);
  if (!existsSync(manifestPath)) continue;
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const hasLocaleDir = existsSync(new URL('locale/', root));
  const filesDeclaresLocale = (manifest.files ?? []).some(
    (f) => typeof f === 'string' && f.replace(/^(?:\.\/)+/u, '').replace(/\/+$/u, '').match(/^locale(?:\/|$)/u),
  );
  if (!hasLocaleDir && !filesDeclaresLocale) continue;

  test(`${manifest.name} ships parity zh/en plugin metadata and valid user-facing details`, () => {
    const pkgRoot = fileURLToPath(root);
    const locales = {};
    for (const language of ['zh', 'en']) {
      const localeUrl = new URL(`locale/${language}.json`, root);
      locales[language] = existsSync(localeUrl) ? JSON.parse(readFileSync(localeUrl, 'utf8')) : null;
    }
    const readDetail = (detailRel) => {
      const detailPath = resolve(pkgRoot, detailRel);
      const pkgPrefix = `${resolve(pkgRoot)}${sep}`;
      if (!detailPath.startsWith(pkgPrefix)) return null;
      return existsSync(detailPath) && statSync(detailPath).isFile() ? readFileSync(detailPath, 'utf8') : null;
    };
    const { errors } = validatePluginDisplayMetadata({
      pkgName: manifest.name,
      files: manifest.files,
      locales,
      readDetail,
      existsDetail: (rel) => existsSync(resolve(pkgRoot, rel)),
      isFileDetail: (rel) => existsSync(resolve(pkgRoot, rel)) && statSync(resolve(pkgRoot, rel)).isFile(),
    });
    assert.deepEqual(errors, []);
  });
}

test('plugin display metadata validator enforces P10 boundaries, normalization, and all link forms', () => {
  const pkgRoot = resolve(tmpdir(), 'forge-meta-synth');
  const baseZh = { meta: { title: '示例', description: '说明', detail: 'docs/DETAIL.zh.md' } };
  const baseEn = { meta: { title: 'Demo', description: 'Desc', detail: 'docs/DETAIL.md' } };
  const readOk = (rel) => (rel.endsWith('.zh.md') ? '# 示例\n' : '# Demo\n');
  const existingSet = new Set(['docs/DETAIL.zh.md', 'docs/DETAIL.md', 'docs/OTHER.md']);
  const existsDetail = (rel) => existingSet.has(rel);
  const isFileDetail = (rel) => existingSet.has(rel);

  assert.deepEqual(
    validatePluginDisplayMetadata({
      pkgName: '@heluo/forge-demo',
      files: ['locale/', 'docs/'],
      locales: {
        zh: { meta: { ...baseZh.meta, detail: './docs/DETAIL.zh.md' } },
        en: baseEn,
      },
      readDetail: readOk,
      existsDetail,
      isFileDetail,
    }).errors,
    [],
  );

  const missingDesc = validatePluginDisplayMetadata({
    pkgName: '@heluo/forge-demo',
    files: ['locale', 'docs'],
    locales: { zh: { meta: { title: '示例', description: ' ', detail: 'docs/DETAIL.zh.md' } }, en: baseEn },
    readDetail: readOk,
  }).errors;
  assert.ok(missingDesc.some((e) => e.includes('meta.description')), missingDesc.join('\n'));

  const keyMismatch = validatePluginDisplayMetadata({
    pkgName: '@heluo/forge-demo',
    files: ['locale', 'docs'],
    locales: { zh: { ...baseZh, extra: 'x' }, en: baseEn },
    readDetail: readOk,
  }).errors;
  assert.ok(keyMismatch.some((e) => e.includes('missing in en.json')), keyMismatch.join('\n'));

  const emptyObjMismatch = validatePluginDisplayMetadata({
    pkgName: '@heluo/forge-demo',
    files: ['locale', 'docs'],
    locales: { zh: { ...baseZh, empty: {} }, en: baseEn },
    readDetail: readOk,
  }).errors;
  assert.ok(emptyObjMismatch.some((e) => e.includes('"empty"') && e.includes('missing in en.json')), emptyObjMismatch.join('\n'));

  for (const badReadme of ['README.md', 'README.zh.md', 'docs\\README.md']) {
    const readmeErrors = validatePluginDisplayMetadata({
      pkgName: '@heluo/forge-demo',
      files: ['locale', 'docs', 'README.md', 'README.zh.md'],
      locales: { zh: { meta: { ...baseZh.meta, detail: badReadme } }, en: baseEn },
      readDetail: () => '# 示例\n',
    }).errors;
    assert.ok(readmeErrors.some((e) => e.includes('must not point to README.md')), `${badReadme}: ${readmeErrors.join('\n')}`);
  }

  const traversalDetail = validatePluginDisplayMetadata({
    pkgName: '@heluo/forge-demo',
    files: ['locale', 'docs'],
    locales: { zh: { meta: { ...baseZh.meta, detail: 'docs/../unshipped.md' } }, en: baseEn },
    readDetail: readOk,
  }).errors;
  assert.ok(traversalDetail.some((e) => e.includes('without ".."')), traversalDetail.join('\n'));

  const escapingCases = [
    ['relative', '见 [外部](../../other/spec.md)'],
    ['windows-slash', '见 [外部](..\\..\\other\\spec.md)'],
    ['drive-relative', '见 [盘符](C:foo.md)'],
    ['drive-abs', '见 [盘符](C:/demo/spec.md)'],
    ['file-uri', '见 [本地](file:///etc/passwd)'],
    ['tilde', '见 [家目录](~/secret.md)'],
    ['unc', '见 [共享](\\\\server\\share\\x.md)'],
    ['encoded', '见 [编码](%2e%2e/%2e%2e/other/spec.md)'],
    ['unclosed-angle', '见 [broken](<../../other/spec.md)'],
    ['reference', '见 [引用][ext]\n\n[ext]: ../../other/spec.md'],
    ['html-anchor', '<a href="../../other/spec.md">外部</a>'],
    ['nested-badge', '[![icon](icon.svg)](../../other/spec.md)'],
    ['after-inline-triple-backtick', '```inline``` 示例\n\n[逃逸](../../other/spec.md)'],
  ];
  for (const [name, snippet] of escapingCases) {
    const found = findEscapingDetailLinks(pkgRoot, 'docs/DETAIL.zh.md', `# 示例\n\n${snippet}\n`);
    assert.ok(found.length > 0, `${name} should be flagged as escaping`);
  }

  assert.deepEqual(
    findEscapingDetailLinks(pkgRoot, 'docs/DETAIL.zh.md', '# 示例\n\n```md\n[外部](../../other/spec.md)\n```\n'),
    [],
  );

  const unpackagedLink = validatePluginDisplayMetadata({
    pkgName: '@heluo/forge-demo',
    files: ['locale', 'docs/DETAIL.zh.md', 'docs/DETAIL.md'],
    locales: { zh: baseZh, en: baseEn },
    readDetail: (rel) => (rel.endsWith('.zh.md') ? '# 示例\n\n[其他](./OTHER.md)\n' : '# Demo\n'),
    existsDetail,
    isFileDetail,
  }).errors;
  assert.ok(unpackagedLink.some((e) => e.includes('unpackaged file') && e.includes('docs/OTHER.md')), unpackagedLink.join('\n'));

  const missingDetailErrors = validatePluginDisplayMetadata({
    pkgName: '@heluo/forge-demo',
    files: ['locale', 'docs'],
    locales: { zh: baseZh, en: baseEn },
    readDetail: (rel) => (rel.endsWith('.zh.md') ? null : '# Demo\n'),
  }).errors;
  assert.ok(missingDetailErrors.some((e) => e.includes('does not exist')), missingDetailErrors.join('\n'));
});
