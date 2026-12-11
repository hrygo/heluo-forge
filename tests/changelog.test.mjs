import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  KEEP_A_CHANGELOG_URL,
  SEMVER_URL,
  parseChangelog,
  validateChangelog,
  extractReleaseNotes,
  parseConventionalCommit,
  draftFromCommits,
  promoteUnreleased,
  renderReleaseChangelogSection,
} from '../scripts/lib/changelog.mjs';
import { releaseNotesOf } from '../scripts/build-employee-package.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXAMPLE_REPO = ['https:', '', 'github.com', 'corp-example', 'heluo-forge'].join('/');

const SAMPLE_CHANGELOG = `# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](${KEEP_A_CHANGELOG_URL}),
and this project adheres to [Semantic Versioning](${SEMVER_URL}).

## [Unreleased]

### Added

- Add changelog linkage for release notes.

## [0.2.7] - 2026-12-10

### Added

- Auto-install companion plugin with engineering suite (#857).

### Fixed

- Sync Linux nativeTheme with system preference (#848).

## [0.2.6] - 2026-12-09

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

### Misc

- Invalid heading.
`;
  const result = validateChangelog(bad);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.includes('Misc')));
  assert.ok(result.errors.some((e) => e.includes('0.1.0')));
});

test('extractReleaseNotes extracts a tagged version with compare link', () => {
  const extracted = extractReleaseNotes(SAMPLE_CHANGELOG, 'v0.2.7');
  assert.equal(extracted.found, true);
  assert.equal(extracted.version, '0.2.7');
  assert.equal(extracted.date, '2026-12-10');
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

test('releaseNotesOf embeds CHANGELOG section when changelogText is provided', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(REPO_ROOT, '.tmp-changelog-test-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const archivePath = path.join(tmpDir, 'heluo-forge-employee-assets.zip');
  fs.writeFileSync(archivePath, 'zip-bytes');

  const notes = releaseNotesOf(
    {
      tag: 'v0.2.7',
      version: '0.2.7',
      source: { commit: '0'.repeat(40), dirty: false },
      host: { dshVersion: '0.2.2-rc.5' },
      archive: archivePath,
      archiveSha256: 'a'.repeat(64),
      packages: [{ name: '@heluo/forge-enterprise-bundle', version: '0.2.7', sha256: 'b'.repeat(64) }],
      companions: [],
      configKeys: ['iam.issuer'],
    },
    { changelogText: SAMPLE_CHANGELOG, repoUrl: EXAMPLE_REPO },
  );
  assert.match(notes, /## 更新说明/);
  assert.match(notes, /Auto-install companion plugin/);
  assert.match(notes, /## 构建溯源/);
});

test('renderReleaseChangelogSection falls back to commits for prerelease tags', () => {
  const markdown = renderReleaseChangelogSection({
    tag: 'v0.2.8-rc.1',
    changelogText: SAMPLE_CHANGELOG,
    fallbackCommits: ['feat(cli): add status check (#900)'],
    repoUrl: EXAMPLE_REPO,
  });
  assert.match(markdown, /## 更新说明/);
  assert.match(markdown, /自动生成/);
  assert.match(markdown, /add status check/);
});

test('repository CHANGELOG.md passes strict validation', () => {
  const filePath = path.join(REPO_ROOT, 'CHANGELOG.md');
  const content = fs.readFileSync(filePath, 'utf8');
  const result = validateChangelog(content);
  assert.equal(result.ok, true, result.errors.join('\n'));
});
