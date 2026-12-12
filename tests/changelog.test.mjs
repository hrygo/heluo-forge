import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ChangelogError,
  KEEP_A_CHANGELOG_URL,
  SEMVER_URL,
  compareSemver,
  parseChangelog,
  validateChangelog,
  extractReleaseNotes,
  parseConventionalCommit,
  draftFromCommits,
  promoteUnreleased,
  releaseBodySha256,
  releaseNoteForTag,
} from '../scripts/lib/changelog.mjs';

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

