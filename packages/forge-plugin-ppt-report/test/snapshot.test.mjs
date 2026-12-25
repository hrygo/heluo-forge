import assert from 'node:assert/strict';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import {
  extractRelativeMarkdownLinks,
  parseSkillFrontmatter,
  snapshotDigest,
  validateAndLoadPptReportSnapshot,
  PPT_REPORT_ERROR_CODES,
  PptReportSnapshotError,
  SOURCE_SCHEMA,
} from '../src/snapshot.mjs';
import {
  createSyntheticInstalledSnapshot,
  createSyntheticPptReportSnapshot,
  createTempDir,
  writeSyntheticSourceManifest,
} from './helpers/snapshot-fixture.mjs';

const throwsCode = (fn, code) => assert.throws(
  fn,
  (error) => error instanceof PptReportSnapshotError && error.code === code,
);

test('loads a dynamic upstream snapshot with complete provenance and vendored runtime', (t) => {
  const fixture = createSyntheticInstalledSnapshot(t, 'forge-ppt-report-load-', {
    name: 'sample-report',
    version: '24.1.1',
  });
  const snapshot = validateAndLoadPptReportSnapshot(fixture.snapshotDir, {
    sourceManifestPath: fixture.sourceManifestPath,
  });
  assert.equal(snapshot.version, '24.1.1');
  assert.equal(snapshot.skill.name, 'sample-report');
  assert.equal(snapshot.skill.description, 'Synthetic PPT report fixture used by tests.');
  assert.equal(snapshot.skill.disableModelInvocation, false);
  assert.equal(snapshot.source.schema, SOURCE_SCHEMA);
  assert.equal(snapshot.source.source, 'github-release-asset');
  assert.equal(snapshot.source.version, '24.1.1');
  assert.equal(snapshot.source.skillName, 'sample-report');
  assert.equal(snapshot.source.bundleSha256, snapshotDigest(fixture.snapshotDir));
  assert.equal(snapshot.source.fontTools.version, '4.66.1');
  assert.equal(snapshot.source.fontTools.license, 'MIT');
  assert.ok(snapshot.source.adaptations.every((entry) => typeof entry === 'string' && entry.length > 0));
  assert.ok(snapshot.skill.body.includes('# Synthetic presentation skill'));
  assert.equal(existsSync(join(fixture.snapshotDir, 'tests', 'fixtures', 'components.json')), true);
  assert.equal(readFileSync(join(fixture.snapshotDir, 'VERSION'), 'utf8').trim(), snapshot.version);
});

test('parseSkillFrontmatter supports folded descriptions and nested metadata while rejecting invalid input', () => {
  const text = [
    '---',
    'name: sample-report',
    'description: >-',
    '  First line.',
    '  Second line.',
    'disable-model-invocation: true',
    'metadata:',
    '  version: 24.1.1',
    '---',
    '',
    '# Body',
    '',
  ].join('\n');
  const parsed = parseSkillFrontmatter(text, 'SKILL.md');
  assert.equal(parsed.frontmatter.name, 'sample-report');
  assert.equal(parsed.frontmatter.description, 'First line. Second line.');
  assert.equal(parsed.frontmatter['disable-model-invocation'], true);
  assert.equal(parsed.frontmatter.metadata.version, '24.1.1');
  assert.equal(parsed.body, '# Body\n');

  throwsCode(() => parseSkillFrontmatter('# no frontmatter'), PPT_REPORT_ERROR_CODES.FRONTMATTER_INVALID);
  throwsCode(() => parseSkillFrontmatter('---\nname: INVALID NAME\ndescription: ok\n---\nbody\n'),
    PPT_REPORT_ERROR_CODES.FRONTMATTER_INVALID);
  throwsCode(() => parseSkillFrontmatter('---\nname: sample-report\ndescription: ""\n---\nbody\n'),
    PPT_REPORT_ERROR_CODES.FRONTMATTER_INVALID);
});

test('extractRelativeMarkdownLinks ignores URLs, absolute paths, placeholders, inline code and fences', () => {
  const markdown = [
    'See [guide](references/quick.md#section) and ![chart](assets/chart.png "Chart").',
    '[external](https://example.com/guide.md) [absolute](/etc/passwd) [home](~/.agents/skills/x.md).',
    '[template]([RelativePath]#L1) and `[inline](missing-inline.md)`.',
    '```md',
    '[fenced](missing-fenced.md)',
    '```',
    '[anchor](#only-anchor)',
  ].join('\n');
  assert.deepEqual(extractRelativeMarkdownLinks(markdown), [
    'references/quick.md',
    'assets/chart.png',
  ]);
});

test('snapshot validation rejects missing, forbidden, malformed, escaping and unvendored content', (t) => {
  const missing = join(createTempDir(t), 'does-not-exist');
  throwsCode(() => validateAndLoadPptReportSnapshot(missing), PPT_REPORT_ERROR_CODES.SNAPSHOT_MISSING);

  const forbidden = createSyntheticPptReportSnapshot(t);
  for (const [name, create] of [
    ['tests/other', () => mkdirSync(join(forbidden, 'tests', 'other'))],
    ['.venv', () => mkdirSync(join(forbidden, '.venv'))],
    ['__pycache__', () => mkdirSync(join(forbidden, '__pycache__'))],
    ['.DS_Store', () => writeFileSync(join(forbidden, '.DS_Store'), 'x')],
  ]) {
    create();
    throwsCode(() => validateAndLoadPptReportSnapshot(forbidden, { requireSourceManifest: false }),
      PPT_REPORT_ERROR_CODES.SNAPSHOT_INVALID);
    rmSync(join(forbidden, name), { recursive: true, force: true });
  }

  const withSymlink = createSyntheticPptReportSnapshot(t);
  if (process.platform !== 'win32') {
    symlinkSync(join(withSymlink, 'AUTHORS'), join(withSymlink, 'references', 'author-link.md'));
    throwsCode(() => validateAndLoadPptReportSnapshot(withSymlink, { requireSourceManifest: false }),
      PPT_REPORT_ERROR_CODES.SNAPSHOT_INVALID);
  }

  const missingFile = createSyntheticPptReportSnapshot(t);
  rmSync(join(missingFile, 'tests', 'fixtures', 'compatibility.json'));
  throwsCode(() => validateAndLoadPptReportSnapshot(missingFile, { requireSourceManifest: false }),
    PPT_REPORT_ERROR_CODES.SNAPSHOT_INVALID);

  const badVersion = createSyntheticPptReportSnapshot(t);
  writeFileSync(join(badVersion, 'VERSION'), 'not-a-version\n');
  throwsCode(() => validateAndLoadPptReportSnapshot(badVersion, { requireSourceManifest: false }),
    PPT_REPORT_ERROR_CODES.SNAPSHOT_INVALID);

  const badFrontmatter = createSyntheticPptReportSnapshot(t);
  writeFileSync(
    join(badFrontmatter, 'SKILL.md'),
    readFileSync(join(badFrontmatter, 'SKILL.md'), 'utf8').replace('name: sample-report', 'name: INVALID NAME'),
  );
  throwsCode(() => validateAndLoadPptReportSnapshot(badFrontmatter, { requireSourceManifest: false }),
    PPT_REPORT_ERROR_CODES.FRONTMATTER_INVALID);

  const brokenLink = createSyntheticPptReportSnapshot(t);
  appendFileSync(join(brokenLink, 'references', 'quick.md'), '\n[broken](missing-reference.md)\n');
  throwsCode(() => validateAndLoadPptReportSnapshot(brokenLink, { requireSourceManifest: false }),
    PPT_REPORT_ERROR_CODES.BROKEN_LINK);

  const escapingLink = createSyntheticPptReportSnapshot(t);
  appendFileSync(join(escapingLink, 'references', 'quick.md'), '\n[escape](../../../outside.md)\n');
  throwsCode(() => validateAndLoadPptReportSnapshot(escapingLink, { requireSourceManifest: false }),
    PPT_REPORT_ERROR_CODES.BROKEN_LINK);

  const badVendor = createSyntheticPptReportSnapshot(t);
  writeFileSync(
    join(badVendor, 'scripts', 'fontTools', '__init__.py'),
    readFileSync(join(badVendor, 'scripts', 'fontTools', '__init__.py'), 'utf8').replace('4.66.1', '4.66.0'),
  );
  throwsCode(() => validateAndLoadPptReportSnapshot(badVendor, { requireSourceManifest: false }),
    PPT_REPORT_ERROR_CODES.VENDOR_INVALID);
});

test('source manifest drift fails closed and the source manifest is optional only explicitly', (t) => {
  const fixture = createSyntheticInstalledSnapshot(t);
  const source = JSON.parse(readFileSync(fixture.sourceManifestPath, 'utf8'));
  const dir = createTempDir(t);
  const writeSource = (mutate) => {
    const next = structuredClone(source);
    mutate(next);
    const path = join(dir, `source-${Math.random().toString(16).slice(2)}.json`);
    writeFileSync(path, JSON.stringify(next));
    return path;
  };

  for (const mutate of [
    (value) => { value.bundleSha256 = '0'.repeat(64); },
    (value) => { value.version = '24.1.2'; },
    (value) => { value.bundledFiles += 1; },
    (value) => { value.fontTools.version = '4.66.0'; },
    (value) => { value.skillName = 'another-skill'; },
  ]) {
    throwsCode(
      () => validateAndLoadPptReportSnapshot(fixture.snapshotDir, {
        sourceManifestPath: writeSource(mutate),
      }),
      PPT_REPORT_ERROR_CODES.SOURCE_INVALID,
    );
  }

  const withoutSource = validateAndLoadPptReportSnapshot(fixture.snapshotDir, { requireSourceManifest: false });
  assert.equal(withoutSource.source, null);
});

test('synthetic source writer keeps the fixture manifest in sync with the snapshot', (t) => {
  const fixture = createSyntheticInstalledSnapshot(t);
  const rewritten = writeSyntheticSourceManifest(fixture.sourceManifestPath, fixture.snapshotDir, {
    version: '24.1.1',
    skillName: 'sample-report',
  });
  assert.equal(rewritten.schema, SOURCE_SCHEMA);
  const loaded = validateAndLoadPptReportSnapshot(fixture.snapshotDir, { sourceManifestPath: fixture.sourceManifestPath });
  assert.equal(loaded.source.bundledFiles, rewritten.bundledFiles);
});
