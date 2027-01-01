import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ChangelogError,
  KEEP_A_CHANGELOG_URL,
  SEMVER_URL,
  checkPrChangelogPolicy,
  compareSemver,
  parseChangelog,
  parseFragmentFilename,
  formatFragmentFilename,
  normalizeFragmentBody,
  validateChangelog,
  validateFragments,
  extractReleaseNotes,
  parseConventionalCommit,
  draftFromCommits,
  promoteUnreleased,
  releaseBodySha256,
  releaseNoteForTag,
} from '../scripts/lib/changelog.mjs';
import { inferIssueIdFromBranch, inferSlugFromBranch, listChangedFileStatuses, listChangedFiles, listWorktreeFileStatuses, readGitFileAtRevision, resolveDefaultPrBase } from '../scripts/changelog.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXAMPLE_REPO = ['https:', '', 'github.com', 'corp-example', 'heluo-forge'].join('/');

const SAMPLE_CHANGELOG = `# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](${KEEP_A_CHANGELOG_URL}),
and this project adheres to [Semantic Versioning](${SEMVER_URL}).

## [Unreleased]

Users can follow release-facing changes through one linked source before the next stable release.

### Added

- Add changelog linkage for release notes.

## [0.2.7] - 2026-12-10

Users can install the engineering suite with its companion workflow and keep desktop behavior aligned with their system theme.

### Added

- Auto-install companion plugin with engineering suite (#857).

### Fixed

- Sync Linux nativeTheme with system preference (#848).

## [0.2.6] - 2026-12-09

Users can upgrade without legacy distribution suffixes while keeping package versions aligned.

### Changed

- **BREAKING**: Drop legacy corp suffix from package versions (#812).

[Unreleased]: ${EXAMPLE_REPO}/compare/v0.2.7...HEAD
[0.2.7]: ${EXAMPLE_REPO}/compare/v0.2.6...v0.2.7
[0.2.6]: ${EXAMPLE_REPO}/releases/tag/v0.2.6
`;

test('parseChangelog parses versions, categories, and reference links', () => {
  const parsed = parseChangelog(SAMPLE_CHANGELOG);
  assert.ok(parsed.unreleased);
  assert.equal(parsed.versions.length, 2);
  assert.equal(parsed.versions[0].version, '0.2.7');
  assert.equal(parsed.versions[0].date, '2026-12-10');
  assert.match(parsed.versions[0].summary, /Users can install/);
  assert.equal(parsed.versions[0].categories.length, 2);
  assert.equal(parsed.links.get('0.2.7'), `${EXAMPLE_REPO}/compare/v0.2.6...v0.2.7`);
});

test('validateChangelog passes for valid Keep a Changelog 2.0.0 document', () => {
  const result = validateChangelog(SAMPLE_CHANGELOG);
  assert.equal(result.ok, true);
  assert.deepEqual(result.errors, []);
});

test('validateChangelog catches invalid category and missing link', () => {
  const bad = `# Changelog

The format is based on [Keep a Changelog](${KEEP_A_CHANGELOG_URL}).

## [Unreleased]

## [0.1.0] - 2026-12-01

This paragraph is present but deliberately lacks the required category summary.

### Misc

- Invalid heading.
`;
  const result = validateChangelog(bad);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.includes('Misc')));
  assert.ok(result.errors.some((e) => e.includes('0.1.0')));
});

test('validateChangelog requires a user-facing leading summary for every version', () => {
  const missing = SAMPLE_CHANGELOG.replace(
    'Users can install the engineering suite with its companion workflow and keep desktop behavior aligned with their system theme.\n\n',
    '',
  );
  const missingResult = validateChangelog(missing);
  assert.equal(missingResult.ok, false);
  assert.ok(missingResult.errors.some((error) => error.includes('[0.2.7] must start with a user-facing value summary')));

  const listSummary = SAMPLE_CHANGELOG.replace(
    'Users can install the engineering suite with its companion workflow and keep desktop behavior aligned with their system theme.',
    '- Add a companion workflow',
  );
  const listResult = validateChangelog(listSummary);
  assert.equal(listResult.ok, false);
  assert.ok(listResult.errors.some((error) => error.includes('summary must be plain prose')));
});

test('extractReleaseNotes extracts a tagged version with compare link', () => {
  const extracted = extractReleaseNotes(SAMPLE_CHANGELOG, 'v0.2.7');
  assert.equal(extracted.found, true);
  assert.equal(extracted.version, '0.2.7');
  assert.equal(extracted.date, '2026-12-10');
  assert.match(extracted.body, /^Users can install/);
  assert.match(extracted.body, /### Added/);
  assert.match(extracted.body, /#857/);
  assert.equal(extracted.compareUrl, `${EXAMPLE_REPO}/compare/v0.2.6...v0.2.7`);
});

test('parseConventionalCommit and draftFromCommits group commits by category', () => {
  const parsed = parseConventionalCommit('feat(desktop)!: unify brand naming (#770)');
  assert.equal(parsed.category, 'Added');
  assert.equal(parsed.scope, 'desktop');
  assert.equal(parsed.breaking, true);
  assert.equal(parsed.summary, 'unify brand naming (#770)');

  const draft = draftFromCommits([
    'feat(ui): add dark mode (#10)',
    'fix(iam): handle timeout (#11)',
    'chore: bump version',
    'security(policy): tighten audit check (#12)',
  ]);
  assert.match(draft, /### Added/);
  assert.match(draft, /### Fixed/);
  assert.match(draft, /### Security/);
  assert.doesNotMatch(draft, /bump version/);
});

test('promoteUnreleased moves Unreleased items into a dated version and updates links', () => {
  const promoted = promoteUnreleased(SAMPLE_CHANGELOG, {
    tag: 'v0.2.8',
    date: '2026-12-11',
    repoUrl: EXAMPLE_REPO,
  });
  assert.match(promoted, /## \[0\.2\.8\] - 2026-12-11/);
  assert.ok(promoted.includes(`[Unreleased]: ${EXAMPLE_REPO}/compare/v0.2.8...HEAD`));
  assert.ok(promoted.includes(`[0.2.8]: ${EXAMPLE_REPO}/compare/v0.2.7...v0.2.8`));
  const check = validateChangelog(promoted);
  assert.equal(check.ok, true);
  assert.deepEqual(check.errors, []);
});

test('releaseNoteForTag returns the exact version body and its digest', () => {
  const note = releaseNoteForTag(SAMPLE_CHANGELOG, 'v0.2.7');
  const extracted = extractReleaseNotes(SAMPLE_CHANGELOG, 'v0.2.7');
  assert.equal(note.body, extracted.body);
  assert.equal(note.bodySha256, releaseBodySha256(note.body));
  assert.match(note.body, /^Users can install/);
  assert.doesNotMatch(note.body, /## 更新说明|构建溯源|变更源/);
});

test('releaseNoteForTag rejects tags absent from CHANGELOG without commit fallback', () => {
  assert.throws(
    () => releaseNoteForTag(SAMPLE_CHANGELOG, 'v0.2.8-rc.1'),
    (error) => error instanceof ChangelogError && error.code === 'CHANGELOG_VERSION_MISSING',
  );
});

test('changelog extract writes only the exact released body and metadata', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(REPO_ROOT, '.tmp-changelog-extract-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const source = path.join(tmpDir, 'CHANGELOG.md');
  const output = path.join(tmpDir, 'release-note.md');
  fs.writeFileSync(source, SAMPLE_CHANGELOG);
  const result = spawnSync('node', [
    'scripts/changelog.mjs', 'extract', '--tag', 'v0.2.7', '--strict',
    '--file', source, '--output', output, '--json',
  ], { cwd: REPO_ROOT, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const metadata = JSON.parse(result.stdout);
  const expected = releaseNoteForTag(SAMPLE_CHANGELOG, 'v0.2.7');
  assert.equal(metadata.bodySha256, expected.bodySha256);
  assert.equal(fs.readFileSync(output, 'utf8'), expected.body);
});

test('repository CHANGELOG.md passes strict validation', () => {
  const filePath = path.join(REPO_ROOT, 'CHANGELOG.md');
  const content = fs.readFileSync(filePath, 'utf8');
  const result = validateChangelog(content);
  assert.equal(result.ok, true, result.errors.join('\n'));
});

test('compareSemver orders numeric and alphanumeric pre-release identifiers per SemVer 2.0.0', () => {
  assert.ok(compareSemver('1.0.0-rc.10', '1.0.0-rc.2') > 0);
  assert.ok(compareSemver('1.0.0-1', '1.0.0-alpha') < 0);
  assert.ok(compareSemver('1.0.0-alpha.1', '1.0.0-alpha') > 0);
  assert.ok(compareSemver('1.0.0', '1.0.0-rc.1') > 0);
});

test('validateChangelog rejects extra non-blockquote intro paragraphs and ignores tilde code fences', () => {
  const multiParagraph = SAMPLE_CHANGELOG.replace(
    'Users can install the engineering suite with its companion workflow and keep desktop behavior aligned with their system theme.',
    'Users can install the engineering suite with its companion workflow and keep desktop behavior aligned with their system theme.\n\nSecond unheaded paragraph that should not be ignored.',
  );
  const multiResult = validateChangelog(multiParagraph);
  assert.equal(multiResult.ok, false);
  assert.ok(multiResult.errors.some((error) => error.includes('summary must be exactly one paragraph')));

  const withTildeFence = SAMPLE_CHANGELOG.replace(
    '- Auto-install companion plugin with engineering suite (#857).',
    '- Auto-install companion plugin with engineering suite (#857).\n\n~~~markdown\n### NotACategory\n## [9.9.9] - 2026-12-31\n~~~',
  );
  const tildeResult = validateChangelog(withTildeFence);
  assert.equal(tildeResult.ok, true, tildeResult.errors.join('\n'));
});

test('parseFragmentFilename and formatFragmentFilename enforce naming and categories', () => {
  const parsed = parseFragmentFilename('1008-network-zone-probe.fixed.md');
  assert.deepEqual(parsed, {
    filename: '1008-network-zone-probe.fixed.md',
    stem: '1008-network-zone-probe',
    type: 'fixed',
    category: 'Fixed',
  });
  assert.equal(parseFragmentFilename('1008.unknown.md'), null);
  assert.equal(parseFragmentFilename('Uppercase.added.md'), null);
  assert.equal(parseFragmentFilename('1008-.fixed.md'), null);
  assert.equal(parseFragmentFilename('1008--probe.fixed.md'), null);

  assert.equal(
    formatFragmentFilename({ id: '1008', slug: 'network-zone-probe', type: 'fixed' }),
    '1008-network-zone-probe.fixed.md',
  );
  assert.equal(formatFragmentFilename({ id: '999', type: 'added' }), '999.added.md');
  assert.throws(
    () => formatFragmentFilename({ id: 'bad/id', type: 'fixed' }),
    (error) => error instanceof ChangelogError && error.code === 'FRAGMENT_ID_INVALID',
  );
  assert.throws(
    () => formatFragmentFilename({ id: '1008', slug: 'bad--slug', type: 'fixed' }),
    (error) => error instanceof ChangelogError && error.code === 'FRAGMENT_SLUG_INVALID',
  );
  assert.throws(
    () => formatFragmentFilename({ id: '1008', type: 'misc' }),
    (error) => error instanceof ChangelogError && error.code === 'FRAGMENT_TYPE_INVALID',
  );
});

test('normalizeFragmentBody normalizes bullets and rejects headings, trailing whitespace, empty bullets, indentation bypasses, or conflict markers', () => {
  assert.equal(normalizeFragmentBody('修复探测误判（#1008）。'), '- 修复探测误判（#1008）。');
  assert.equal(normalizeFragmentBody('- 已带列表项（#1008）。'), '- 已带列表项（#1008）。');
  assert.equal(normalizeFragmentBody('\n- 允许首尾空行（#1008）。\n'), '- 允许首尾空行（#1008）。');
  assert.equal(normalizeFragmentBody('- 第一行（#1008）。\n  补充迁移说明。'), '- 第一行（#1008）。\n  补充迁移说明。');
  assert.throws(
    () => normalizeFragmentBody('   '),
    (error) => error instanceof ChangelogError && error.code === 'FRAGMENT_EMPTY',
  );
  assert.throws(
    () => normalizeFragmentBody('- 末行带尾随空格（#1008）。  \n'),
    (error) => error instanceof ChangelogError && error.code === 'FRAGMENT_WHITESPACE',
  );
  assert.throws(
    () => normalizeFragmentBody('-\n'),
    (error) => error instanceof ChangelogError && error.code === 'FRAGMENT_EMPTY_BULLET',
  );
  assert.throws(
    () => normalizeFragmentBody('  -\n'),
    (error) => error instanceof ChangelogError && error.code === 'FRAGMENT_EMPTY_BULLET',
  );
  assert.throws(
    () => normalizeFragmentBody('### Added\n- bad'),
    (error) => error instanceof ChangelogError && error.code === 'FRAGMENT_HEADING',
  );
  assert.throws(
    () => normalizeFragmentBody('  ### Added\n- bad'),
    (error) => error instanceof ChangelogError && error.code === 'FRAGMENT_HEADING',
  );
  assert.throws(
    () => normalizeFragmentBody('<<<<<<< HEAD\n- conflict'),
    (error) => error instanceof ChangelogError && error.code === 'FRAGMENT_CONFLICT_MARKER',
  );
  assert.throws(
    () => normalizeFragmentBody('  <<<<<<< HEAD\n- conflict'),
    (error) => error instanceof ChangelogError && error.code === 'FRAGMENT_CONFLICT_MARKER',
  );
  assert.throws(
    () => normalizeFragmentBody('  首行缩进散文（#1008）。'),
    (error) => error instanceof ChangelogError && error.code === 'FRAGMENT_INDENT',
  );
});

test('validateFragments validates and sorts fragment entries deterministically', () => {
  const ok = validateFragments([
    { filename: '1008-probe.fixed.md', content: '修复区域探测（#1008）。' },
    { filename: '0997-egm.added.md', content: '- 新增桌面扩展通道（#997）。' },
  ]);
  assert.equal(ok.ok, true);
  assert.deepEqual(
    ok.fragments.map((f) => f.filename),
    ['0997-egm.added.md', '1008-probe.fixed.md'],
  );

  const bad = validateFragments([
    { filename: 'bad-name.md', content: 'hello' },
    { filename: '1008.fixed.md', content: '' },
  ]);
  assert.equal(bad.ok, false);
  assert.equal(bad.errors.length, 2);
});

test('checkPrChangelogPolicy enforces fragment requirement with controlled exemptions', () => {
  const validFrag = checkPrChangelogPolicy({
    fileChanges: [
      { status: 'A', path: 'changelog.d/1008-probe.fixed.md' },
      { status: 'M', path: 'src/a.mjs' },
    ],
  });
  assert.equal(validFrag.ok, true);
  assert.deepEqual(validFrag.fragments, ['changelog.d/1008-probe.fixed.md']);

  const missingFrag = checkPrChangelogPolicy({
    fileChanges: [{ status: 'M', path: 'src/a.mjs' }],
    labels: ['bug'],
    branch: 'fix/issue-1008',
    prNumber: '1042',
  });
  assert.equal(missingFrag.ok, false);
  assert.equal(missingFrag.code, 'PR_CHANGELOG_FRAGMENT_MISSING');
  assert.match(missingFrag.error, /--id 1042/);
  assert.match(missingFrag.error, /no-changelog/);

  const deletedFragOnly = checkPrChangelogPolicy({
    fileChanges: [
      { status: 'D', path: 'changelog.d/1008-probe.fixed.md' },
      { status: 'M', path: 'changelog.d/README.md' },
    ],
  });
  assert.equal(deletedFragOnly.ok, false);
  assert.equal(deletedFragOnly.code, 'PR_CHANGELOG_FRAGMENT_MISSING');

  const invalidFragName = checkPrChangelogPolicy({
    fileChanges: [{ status: 'A', path: 'changelog.d/bad-name.md' }],
  });
  assert.equal(invalidFragName.ok, false);
  assert.equal(invalidFragName.code, 'PR_CHANGELOG_FRAGMENT_INVALID');

  const noChangelogExempt = checkPrChangelogPolicy({
    fileChanges: [{ status: 'M', path: 'tests/foo.test.mjs' }],
    labels: ['no-changelog'],
    branch: 'test/add-unit-cases',
  });
  assert.equal(noChangelogExempt.ok, true);
  assert.match(noChangelogExempt.reason, /no-changelog/);

  const botExempt = checkPrChangelogPolicy({
    fileChanges: [{ status: 'M', path: 'pnpm-lock.yaml' }],
    author: 'dependabot[bot]',
    branch: 'dependabot/npm_and_yarn/foo',
  });
  assert.equal(botExempt.ok, true);
  assert.match(botExempt.reason, /dependabot/);

  const blockedDirectEdit = checkPrChangelogPolicy({
    changedFiles: ['CHANGELOG.md', 'src/a.mjs'],
    labels: ['no-changelog'],
    branch: 'fix/issue-1008',
    author: 'dependabot[bot]',
  });
  assert.equal(blockedDirectEdit.ok, false);
  assert.equal(blockedDirectEdit.code, 'PR_CHANGELOG_DIRECT_EDIT');
  assert.match(blockedDirectEdit.error, /changelog\.d\//);

  assert.equal(
    checkPrChangelogPolicy({
      changedFiles: ['CHANGELOG.md'],
      labels: ['release'],
      branch: 'feat/any',
    }).ok,
    true,
  );
  assert.equal(
    checkPrChangelogPolicy({
      changedFiles: ['CHANGELOG.md'],
      labels: [],
      branch: 'release/v0.2.8',
    }).ok,
    true,
  );
  assert.equal(
    checkPrChangelogPolicy({
      changedFiles: ['CHANGELOG.md'],
      labels: [],
      branch: 'chore/release-0.2.8',
    }).ok,
    true,
  );
});

test('promoteUnreleased merges fragments with empty or non-empty Unreleased and rejects blank summary', () => {
  const emptyUnreleased = SAMPLE_CHANGELOG.replace(
    '## [Unreleased]\n\nUsers can follow release-facing changes through one linked source before the next stable release.\n\n### Added\n\n- Add changelog linkage for release notes.\n',
    '## [Unreleased]\n',
  );
  const promotedEmpty = promoteUnreleased(emptyUnreleased, {
    tag: 'v0.2.8',
    date: '2026-12-15',
    repoUrl: EXAMPLE_REPO,
    summary: '用户可获得更稳定的网络探测与更安全的桌面体验，日常升级不再受并发日志冲突干扰。',
    fragments: [
      { filename: '1008.fixed.md', category: 'Fixed', body: '- 修复区域探测（#1008）。' },
      { filename: '0997.added.md', category: 'Added', body: '- 新增桌面扩展通道（#997）。' },
    ],
  });
  assert.match(promotedEmpty, /## \[0\.2\.8\] - 2026-12-15/);
  assert.match(promotedEmpty, /### Added\n\n- 新增桌面扩展通道（#997）。/);
  assert.match(promotedEmpty, /### Fixed\n\n- 修复区域探测（#1008）。/);
  assert.equal(validateChangelog(promotedEmpty).ok, true);

  const promotedMerged = promoteUnreleased(SAMPLE_CHANGELOG, {
    tag: 'v0.2.8',
    date: '2026-12-15',
    repoUrl: EXAMPLE_REPO,
    fragments: [
      { filename: '0997.added.md', category: 'Added', body: '- 新增桌面扩展通道（#997）。' },
      { filename: '1008.fixed.md', category: 'Fixed', body: '- 修复区域探测（#1008）。' },
    ],
  });
  assert.match(promotedMerged, /Users can follow release-facing changes through one linked source/);
  assert.match(promotedMerged, /### Added\n\n- Add changelog linkage for release notes\.\n- 新增桌面扩展通道（#997）。/);
  assert.match(promotedMerged, /### Fixed\n\n- 修复区域探测（#1008）。/);
  assert.equal(validateChangelog(promotedMerged).ok, true);

  assert.throws(
    () => promoteUnreleased(SAMPLE_CHANGELOG, {
      tag: 'v0.2.8',
      date: '2026-12-15',
      repoUrl: EXAMPLE_REPO,
      summary: '   ',
    }),
    (error) => error instanceof ChangelogError && error.code === 'SUMMARY_EMPTY',
  );

  assert.throws(
    () => promoteUnreleased(emptyUnreleased, {
      tag: 'v0.2.8',
      date: '2026-12-15',
      repoUrl: EXAMPLE_REPO,
      summary: '仅有摘要但没有任何分类变更条目时仍应被空发布拦截。',
      fragments: [],
    }),
    (error) => error instanceof ChangelogError && error.code === 'UNRELEASED_EMPTY',
  );
});

test('CLI add/check/release/check-pr workflows enforce fragment rules end-to-end', (t) => {
  const emptyUnreleased = SAMPLE_CHANGELOG.replace(
    '## [Unreleased]\n\nUsers can follow release-facing changes through one linked source before the next stable release.\n\n### Added\n\n- Add changelog linkage for release notes.\n',
    '## [Unreleased]\n',
  );
  const tmpDir = fs.mkdtempSync(path.join(REPO_ROOT, '.tmp-changelog-fragments-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const changelogFile = path.join(tmpDir, 'CHANGELOG.md');
  const fragmentsDir = path.join(tmpDir, 'changelog.d');
  fs.mkdirSync(fragmentsDir, { recursive: true });
  fs.writeFileSync(path.join(fragmentsDir, 'README.md'), '# keep me\n');
  fs.writeFileSync(changelogFile, emptyUnreleased);

  const addRes = spawnSync('node', [
    'scripts/changelog.mjs', 'add',
    '--id', '1008', '--slug', 'network-probe', '--type', 'fixed',
    '--text', '修复网络探测误判（#1008）。',
    '--fragments-dir', fragmentsDir,
  ], { cwd: REPO_ROOT, encoding: 'utf8' });
  assert.equal(addRes.status, 0, addRes.stderr);
  const fragmentPath = path.join(fragmentsDir, '1008-network-probe.fixed.md');
  assert.ok(fs.existsSync(fragmentPath));

  const dupAddRes = spawnSync('node', [
    'scripts/changelog.mjs', 'add',
    '--id', '1008', '--slug', 'network-probe', '--type', 'fixed',
    '--text', '重复碎片（#1008）。',
    '--fragments-dir', fragmentsDir,
  ], { cwd: REPO_ROOT, encoding: 'utf8' });
  assert.equal(dupAddRes.status, 1);
  assert.match(dupAddRes.stderr, /FRAGMENT_EXISTS/);

  const nestedDir = path.join(fragmentsDir, 'nested');
  fs.mkdirSync(nestedDir);
  const subdirCheckRes = spawnSync('node', [
    'scripts/changelog.mjs', 'check',
    '--file', changelogFile,
    '--fragments-dir', fragmentsDir,
  ], { cwd: REPO_ROOT, encoding: 'utf8' });
  assert.equal(subdirCheckRes.status, 1);
  assert.match(subdirCheckRes.stderr, /subdirectories or special entries are not allowed/);
  fs.rmSync(nestedDir, { recursive: true, force: true });

  const badFragPath = path.join(fragmentsDir, 'invalid-name.md');
  fs.writeFileSync(badFragPath, '- invalid\n');
  const invalidReleaseRes = spawnSync('node', [
    'scripts/changelog.mjs', 'release',
    '--tag', 'v0.2.8', '--date', '2026-12-15',
    '--summary', '测试非法碎片拦截。',
    '--file', changelogFile,
    '--fragments-dir', fragmentsDir,
  ], { cwd: REPO_ROOT, encoding: 'utf8' });
  assert.equal(invalidReleaseRes.status, 1);
  assert.match(invalidReleaseRes.stderr, /FRAGMENTS_INVALID/);
  fs.unlinkSync(badFragPath);

  const checkRes = spawnSync('node', [
    'scripts/changelog.mjs', 'check',
    '--file', changelogFile,
    '--fragments-dir', fragmentsDir,
  ], { cwd: REPO_ROOT, encoding: 'utf8' });
  assert.equal(checkRes.status, 0, checkRes.stderr);
  assert.match(checkRes.stdout, /1 fragment\(s\)/);

  const checkEmptyFailRes = spawnSync('node', [
    'scripts/changelog.mjs', 'check',
    '--file', changelogFile,
    '--fragments-dir', fragmentsDir,
    '--require-empty-fragments',
  ], { cwd: REPO_ROOT, encoding: 'utf8' });
  assert.equal(checkEmptyFailRes.status, 1);
  assert.match(checkEmptyFailRes.stderr, /unconsumed fragment\(s\)/);

  const dryRunRes = spawnSync('node', [
    'scripts/changelog.mjs', 'release',
    '--tag', 'v0.2.8', '--date', '2026-12-15',
    '--summary', '本版修复网络区域探测问题并保持发布链路与文档校验一致。',
    '--file', changelogFile,
    '--fragments-dir', fragmentsDir,
    '--dry-run',
  ], { cwd: REPO_ROOT, encoding: 'utf8' });
  assert.equal(dryRunRes.status, 0, dryRunRes.stderr);
  assert.match(dryRunRes.stdout, /## \[0\.2\.8\] - 2026-12-15/);
  assert.equal(fs.readFileSync(changelogFile, 'utf8'), emptyUnreleased);
  assert.equal(fs.existsSync(fragmentPath), true);

  const releaseRes = spawnSync('node', [
    'scripts/changelog.mjs', 'release',
    '--tag', 'v0.2.8', '--date', '2026-12-15',
    '--summary', '本版修复网络区域探测问题并保持发布链路与文档校验一致。',
    '--file', changelogFile,
    '--fragments-dir', fragmentsDir,
  ], { cwd: REPO_ROOT, encoding: 'utf8' });
  assert.equal(releaseRes.status, 0, releaseRes.stderr);
  assert.equal(fs.existsSync(fragmentPath), false);
  assert.equal(fs.existsSync(path.join(fragmentsDir, 'README.md')), true);

  const checkEmptyOkRes = spawnSync('node', [
    'scripts/changelog.mjs', 'check',
    '--file', changelogFile,
    '--fragments-dir', fragmentsDir,
    '--require-empty-fragments',
  ], { cwd: REPO_ROOT, encoding: 'utf8' });
  assert.equal(checkEmptyOkRes.status, 0, checkEmptyOkRes.stderr);

  const extractRes = spawnSync('node', [
    'scripts/changelog.mjs', 'extract',
    '--tag', 'v0.2.8', '--strict', '--file', changelogFile, '--json',
  ], { cwd: REPO_ROOT, encoding: 'utf8' });
  assert.equal(extractRes.status, 0, extractRes.stderr);
  const meta = JSON.parse(extractRes.stdout);
  assert.equal(meta.version, '0.2.8');

  const checkPrMissing = spawnSync('node', [
    'scripts/changelog.mjs', 'check-pr',
    '--base', 'HEAD', '--head', 'HEAD',
    '--labels', '', '--branch', 'feat/demo', '--pr-number', '1042',
  ], { cwd: REPO_ROOT, encoding: 'utf8' });
  assert.equal(checkPrMissing.status, 1);
  assert.match(checkPrMissing.stderr, /PR_CHANGELOG_FRAGMENT_MISSING/);
  assert.match(checkPrMissing.stderr, /--id 1042/);

  const checkPrExempt = spawnSync('node', [
    'scripts/changelog.mjs', 'check-pr',
    '--base', 'HEAD', '--head', 'HEAD',
    '--labels', 'no-changelog', '--branch', 'feat/demo',
  ], { cwd: REPO_ROOT, encoding: 'utf8' });
  assert.equal(checkPrExempt.status, 0, checkPrExempt.stderr);
  assert.match(checkPrExempt.stdout, /exempted by no-changelog label/);

  const checkPrBadRef = spawnSync('node', [
    'scripts/changelog.mjs', 'check-pr',
    '--base', 'nonexistent-ref-xyz', '--head', 'HEAD',
  ], { cwd: REPO_ROOT, encoding: 'utf8' });
  assert.equal(checkPrBadRef.status, 1);
  assert.match(checkPrBadRef.stderr, /GIT_DIFF_FAILED/);

  const gitRepo = path.join(tmpDir, 'git-repo');
  fs.mkdirSync(gitRepo, { recursive: true });
  const runGit = (args) => {
    const res = spawnSync('git', ['-C', gitRepo, ...args], { encoding: 'utf8' });
    assert.equal(res.status, 0, res.stderr);
    return res.stdout.trim();
  };
  runGit(['init']);
  runGit(['config', 'user.email', 'test-user']);
  runGit(['config', 'user.name', 'Test']);
  fs.writeFileSync(path.join(gitRepo, 'CHANGELOG.md'), '# base\n');
  runGit(['add', 'CHANGELOG.md']);
  runGit(['commit', '--no-gpg-sign', '-m', 'init']);
  const baseSha = runGit(['rev-parse', 'HEAD']);
  fs.writeFileSync(path.join(gitRepo, 'CHANGELOG.md'), '# modified\n');
  runGit(['add', 'CHANGELOG.md']);
  runGit(['commit', '--no-gpg-sign', '-m', 'edit changelog']);
  const headSha = runGit(['rev-parse', 'HEAD']);

  const changed = listChangedFiles(gitRepo, baseSha, headSha);
  assert.deepEqual(changed, ['CHANGELOG.md']);
  const statuses = listChangedFileStatuses(gitRepo, baseSha, headSha);
  assert.deepEqual(statuses, [{ status: 'M', path: 'CHANGELOG.md' }]);
  assert.equal(checkPrChangelogPolicy({ fileChanges: statuses, labels: [], branch: 'feat/test' }).ok, false);
  assert.equal(checkPrChangelogPolicy({ fileChanges: statuses, labels: ['release'], branch: 'feat/test' }).ok, true);

  // Renaming CHANGELOG.md must still be caught as touching CHANGELOG.md, and non-ASCII paths must not be quoted.
  runGit(['mv', 'CHANGELOG.md', 'CHANGELOG-旧版.md']);
  runGit(['commit', '--no-gpg-sign', '-m', 'rename changelog']);
  const renameHead = runGit(['rev-parse', 'HEAD']);
  const renameStatuses = listChangedFileStatuses(gitRepo, headSha, renameHead);
  assert.deepEqual(renameStatuses, [
    { status: 'D', path: 'CHANGELOG.md' },
    { status: 'A', path: 'CHANGELOG-旧版.md' },
  ]);
  const renameDecision = checkPrChangelogPolicy({ fileChanges: renameStatuses, labels: ['no-changelog'], branch: 'feat/test' });
  assert.equal(renameDecision.ok, false);
  assert.equal(renameDecision.code, 'PR_CHANGELOG_DIRECT_EDIT');
});

test('check-pr --worktree catches uncommitted and untracked fragments, skips clean worktrees, and keeps label exemption', (t) => {
  const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'heluo-changelog-worktree-')));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const runGit = (args) => {
    const res = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
    assert.equal(res.status, 0, res.stderr);
    return res.stdout.trim();
  };
  fs.mkdirSync(path.join(repo, 'scripts', 'lib'), { recursive: true });
  fs.copyFileSync(path.join(REPO_ROOT, 'scripts/changelog.mjs'), path.join(repo, 'scripts/changelog.mjs'));
  fs.copyFileSync(path.join(REPO_ROOT, 'scripts/lib/changelog.mjs'), path.join(repo, 'scripts/lib/changelog.mjs'));
  fs.writeFileSync(path.join(repo, 'README.md'), 'base\n');
  runGit(['init']);
  runGit(['config', 'user.email', 'test-user']);
  runGit(['config', 'user.name', 'Test']);
  runGit(['add', '.']);
  runGit(['commit', '--no-gpg-sign', '-m', 'init']);
  const base = runGit(['rev-parse', 'HEAD']);
  const runCheck = (extraEnv = {}) => spawnSync(process.execPath, [
    path.join(repo, 'scripts/changelog.mjs'), 'check-pr', '--worktree', '--base', base,
    '--branch', 'feat/1159-changelog-preflight', '--pr-number', '1159',
  ], { cwd: repo, encoding: 'utf8', env: { ...process.env, CHANGELOG_PR_LABELS: '', ...extraEnv } });

  let res = runCheck();
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /no changes against/u);
  assert.deepEqual(listWorktreeFileStatuses(repo, base), []);

  fs.appendFileSync(path.join(repo, 'README.md'), 'change\n');
  assert.deepEqual(listWorktreeFileStatuses(repo, base), [{ status: 'M', path: 'README.md' }]);
  res = runCheck();
  assert.equal(res.status, 1);
  assert.match(res.stderr, /PR_CHANGELOG_FRAGMENT_MISSING/);

  const fragment = 'changelog.d/1159-changelog-preflight.changed.md';
  fs.mkdirSync(path.join(repo, 'changelog.d'), { recursive: true });
  fs.writeFileSync(path.join(repo, fragment), '- 本地 `pnpm check` 也预检 changelog 碎片（#1159）。\n');
  const statuses = listWorktreeFileStatuses(repo, base);
  assert.deepEqual(statuses.find((entry) => entry.path === fragment), { status: 'A', path: fragment });
  assert.deepEqual(statuses.find((entry) => entry.path === 'README.md'), { status: 'M', path: 'README.md' });
  assert.equal(checkPrChangelogPolicy({ fileChanges: statuses, labels: [], branch: 'feat/1159-changelog-preflight' }).ok, true);
  res = runCheck();
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /pr policy ok/u);

  fs.unlinkSync(path.join(repo, fragment));
  res = runCheck({ CHANGELOG_PR_LABELS: 'no-changelog' });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /exempted by no-changelog label/u);
});

test('inferIssueIdFromBranch and inferSlugFromBranch extract issue metadata from branch names safely', () => {
  assert.equal(inferIssueIdFromBranch('feat/1009-changelog-fragments'), '1009');
  assert.equal(inferIssueIdFromBranch('fix/issue-1008-network-probe'), '1008');
  assert.equal(inferIssueIdFromBranch('fix/pr-42'), '42');
  assert.equal(inferIssueIdFromBranch('1009-direct'), '1009');
  assert.equal(inferIssueIdFromBranch('main'), null);
  assert.equal(inferIssueIdFromBranch('HEAD'), null);
  assert.equal(inferIssueIdFromBranch('feat/changelog-fragments'), null);
  assert.equal(inferIssueIdFromBranch('release/v0.2.8'), null);
  assert.equal(inferIssueIdFromBranch('feat/2026-12-15-cleanup'), null);

  assert.equal(inferSlugFromBranch('feat/1009-changelog-fragments'), 'changelog-fragments');
  assert.equal(inferSlugFromBranch('fix/issue-1008-Network_Probe'), 'network-probe');
  assert.equal(inferSlugFromBranch('fix/pr-42'), null);
  assert.equal(inferSlugFromBranch('1009-direct'), 'direct');
  assert.equal(inferSlugFromBranch('feat/2026-12-15-cleanup'), null);
  assert.equal(readGitFileAtRevision(REPO_ROOT, 'HEAD', 'changelog.d/README.md') !== null, true);
  assert.equal(readGitFileAtRevision(REPO_ROOT, 'HEAD', 'changelog.d/nonexistent-file.md'), null);
});

test('resolveDefaultPrBase selects origin/alpha only for branches descended from origin/alpha and respects explicit --base', (t) => {
  const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'heluo-changelog-alpha-base-')));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const runGit = (args) => {
    const res = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
    assert.equal(res.status, 0, res.stderr);
    return res.stdout.trim();
  };
  fs.mkdirSync(path.join(repo, 'scripts', 'lib'), { recursive: true });
  fs.copyFileSync(path.join(REPO_ROOT, 'scripts/changelog.mjs'), path.join(repo, 'scripts/changelog.mjs'));
  fs.copyFileSync(path.join(REPO_ROOT, 'scripts/lib/changelog.mjs'), path.join(repo, 'scripts/lib/changelog.mjs'));
  fs.writeFileSync(path.join(repo, 'CHANGELOG.md'), '# Changelog\n\n## [0.3.0] - 2026-12-20\n');
  fs.writeFileSync(path.join(repo, 'README.md'), 'base\n');
  runGit(['init', '-b', 'main']);
  runGit(['config', 'user.email', 'test-user']);
  runGit(['config', 'user.name', 'Test']);
  runGit(['add', '.']);
  runGit(['commit', '--no-gpg-sign', '-m', 'main base']);
  const mainSha = runGit(['rev-parse', 'HEAD']);
  runGit(['update-ref', 'refs/remotes/origin/main', mainSha]);

  // Simulate origin/alpha promoting CHANGELOG.md ahead of origin/main.
  runGit(['checkout', '-b', 'alpha']);
  fs.appendFileSync(path.join(repo, 'CHANGELOG.md'), '\n## [0.4.0-alpha-1] - 2027-01-01\n');
  runGit(['add', 'CHANGELOG.md']);
  runGit(['commit', '--no-gpg-sign', '-m', 'promote alpha changelog']);
  const alphaSha = runGit(['rev-parse', 'HEAD']);
  runGit(['update-ref', 'refs/remotes/origin/alpha', alphaSha]);

  // Negative: branch === 'alpha' stays on origin/main.
  assert.equal(resolveDefaultPrBase(repo, 'HEAD', 'alpha'), 'origin/main');
  assert.equal(resolveDefaultPrBase(repo, 'HEAD', 'main'), 'origin/main');

  // Negative: feature branch cut from origin/main stays on origin/main.
  runGit(['checkout', '-b', 'feat/1311-on-main', mainSha]);
  assert.equal(resolveDefaultPrBase(repo, 'HEAD', 'feat/1311-on-main'), 'origin/main');

  // Positive: feature branch cut from origin/alpha resolves origin/alpha and passes check-pr --worktree.
  runGit(['checkout', '-b', 'feat/1311-on-alpha', alphaSha]);
  assert.equal(resolveDefaultPrBase(repo, 'HEAD', 'feat/1311-on-alpha'), 'origin/alpha');

  fs.appendFileSync(path.join(repo, 'README.md'), 'alpha feature edit\n');
  const fragment = 'changelog.d/1311-alpha-feature.added.md';
  fs.mkdirSync(path.join(repo, 'changelog.d'), { recursive: true });
  fs.writeFileSync(path.join(repo, fragment), '- 新增 alpha 分支功能（#1311）。\n');

  const runCheck = (extraArgs = []) => spawnSync(process.execPath, [
    path.join(repo, 'scripts/changelog.mjs'), 'check-pr', '--worktree', ...extraArgs,
  ], { cwd: repo, encoding: 'utf8', env: { ...process.env, CHANGELOG_PR_LABELS: '' } });

  const okRes = runCheck();
  assert.equal(okRes.status, 0, okRes.stderr);
  assert.match(okRes.stdout, /pr policy ok/u);

  // Explicit --base always overrides auto-detection (detects alpha's CHANGELOG.md edit against origin/main).
  const overrideRes = runCheck(['--base', 'origin/main']);
  assert.equal(overrideRes.status, 1);
  assert.match(overrideRes.stderr, /PR_CHANGELOG_DIRECT_EDIT/);
});
