import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import {
  EGM_ERROR_CODES,
  EgmSnapshotError,
  extractRelativeMarkdownLinks,
  parseSkillFrontmatter,
  validateAndLoadEgmSnapshot,
} from '../src/snapshot.mjs';
import { createTempDir, EGM_SKILL_NAMES, writeSyntheticEgmSnapshot } from './helpers/egm-fixture.mjs';

test('validateAndLoadEgmSnapshot loads all 9 skills including folded multiline descriptions', (t) => {
  const dir = writeSyntheticEgmSnapshot(createTempDir(t));
  const snapshot = validateAndLoadEgmSnapshot(dir);

  assert.equal(snapshot.skills.length, 9);
  assert.deepEqual(snapshot.skills.map((s) => s.name), [...EGM_SKILL_NAMES].sort());
  const review = snapshot.skills.find((s) => s.name === 'egm-review');
  assert.equal(
    review.description,
    'Orchestrates the EGM Goldfish Review Protocol. Executes five review phases with fresh-context reviewers.',
  );
  assert.equal(review.frontmatter.metadata.logo, 'assets/icon.svg');
  assert.equal(snapshot.source.commit, 'a'.repeat(40));
  assert.equal(snapshot.plugin.license, 'Apache-2.0');
});

test('parseSkillFrontmatter rejects missing frontmatter, name mismatch, and non-Apache license', () => {
  assert.throws(
    () => parseSkillFrontmatter('# No frontmatter', 'egm'),
    (error) => error instanceof EgmSnapshotError && error.code === EGM_ERROR_CODES.FRONTMATTER_INVALID,
  );
  assert.throws(
    () => parseSkillFrontmatter('---\nname: wrong\ndescription: ok\n---\nbody\n', 'egm'),
    (error) => error instanceof EgmSnapshotError && error.code === EGM_ERROR_CODES.FRONTMATTER_INVALID,
  );
  assert.throws(
    () => parseSkillFrontmatter('---\nname: egm\ndescription: ok\nlicense: MIT\n---\nbody\n', 'egm'),
    (error) => error instanceof EgmSnapshotError && error.code === EGM_ERROR_CODES.LICENSE_INVALID,
  );
});

test('extractRelativeMarkdownLinks ignores fenced blocks, inline code, URLs, and placeholders', () => {
  const md = [
    'See [doc](../../resources/execution_instructions.md#section) and [ext](https://egm.dev).',
    'Ignore `[inline](../missing.md)` and `[abs](/abs/file.md)` and `[tpl]([RelativePath]#L1)`.',
    '```md',
    '[fenced](../missing-fenced.md)',
    '```',
  ].join('\n');
  assert.deepEqual(extractRelativeMarkdownLinks(md), ['../../resources/execution_instructions.md']);
});

test('validateAndLoadEgmSnapshot fails closed on missing snapshot, missing router, wrong count, broken link, symlink, or license drift', (t) => {
  const missing = join(createTempDir(t), 'does-not-exist');
  assert.throws(
    () => validateAndLoadEgmSnapshot(missing),
    (error) => error instanceof EgmSnapshotError && error.code === EGM_ERROR_CODES.SNAPSHOT_MISSING,
  );

  const fewer = writeSyntheticEgmSnapshot(createTempDir(t), {
    skillNames: EGM_SKILL_NAMES.slice(0, 8),
  });
  assert.throws(
    () => validateAndLoadEgmSnapshot(fewer),
    (error) => error instanceof EgmSnapshotError && error.code === EGM_ERROR_CODES.SKILL_COUNT_INVALID,
  );

  const noRouter = writeSyntheticEgmSnapshot(createTempDir(t), {
    skillNames: [...EGM_SKILL_NAMES.slice(1), 'egm-extra'],
  });
  assert.throws(
    () => validateAndLoadEgmSnapshot(noRouter),
    (error) => error instanceof EgmSnapshotError && error.code === EGM_ERROR_CODES.ROUTER_MISSING,
  );

  const broken = writeSyntheticEgmSnapshot(createTempDir(t));
  writeFileSync(
    join(broken, 'skills', 'egm', 'SKILL.md'),
    '---\nname: egm\ndescription: ok\n---\n[broken](../../resources/missing.md)\n',
  );
  assert.throws(
    () => validateAndLoadEgmSnapshot(broken),
    (error) => error instanceof EgmSnapshotError && error.code === EGM_ERROR_CODES.BROKEN_LINK,
  );

  const escaped = writeSyntheticEgmSnapshot(createTempDir(t));
  writeFileSync(
    join(escaped, 'skills', 'egm', 'SKILL.md'),
    '---\nname: egm\ndescription: ok\n---\n[escape](../../../../etc/passwd)\n',
  );
  assert.throws(
    () => validateAndLoadEgmSnapshot(escaped),
    (error) => error instanceof EgmSnapshotError && error.code === EGM_ERROR_CODES.BROKEN_LINK,
  );

  const badLicense = writeSyntheticEgmSnapshot(createTempDir(t), { license: 'Proprietary' });
  assert.throws(
    () => validateAndLoadEgmSnapshot(badLicense),
    (error) => error instanceof EgmSnapshotError && error.code === EGM_ERROR_CODES.LICENSE_INVALID,
  );

  const noSource = writeSyntheticEgmSnapshot(createTempDir(t), { includeSourceJson: false });
  assert.throws(
    () => validateAndLoadEgmSnapshot(noSource),
    (error) => error instanceof EgmSnapshotError && error.code === EGM_ERROR_CODES.SOURCE_INVALID,
  );

  const withSymlink = writeSyntheticEgmSnapshot(createTempDir(t));
  symlinkSync(join(withSymlink, 'LICENSE'), join(withSymlink, 'docs', 'link-to-license.md'));
  assert.throws(
    () => validateAndLoadEgmSnapshot(withSymlink),
    (error) => error instanceof EgmSnapshotError && error.code === EGM_ERROR_CODES.SNAPSHOT_INVALID,
  );

  const emptyAgents = writeSyntheticEgmSnapshot(createTempDir(t));
  rmSync(join(emptyAgents, 'agents', 'zoom_out.md'));
  assert.throws(
    () => validateAndLoadEgmSnapshot(emptyAgents),
    (error) => error instanceof EgmSnapshotError && error.code === EGM_ERROR_CODES.SNAPSHOT_INVALID,
  );

  const missingSkillMd = writeSyntheticEgmSnapshot(createTempDir(t));
  mkdirSync(join(missingSkillMd, 'skills', 'orphan'), { recursive: true });
  assert.throws(
    () => validateAndLoadEgmSnapshot(missingSkillMd),
    (error) => error instanceof EgmSnapshotError && error.code === EGM_ERROR_CODES.SNAPSHOT_INVALID,
  );
});


test('snapshot rejects source.json version, ref, and skill-list mismatches against the loaded snapshot', (t) => {
  const cases = [
    (source) => { source.version = '9.9.9'; },
    (source) => { source.ref = 'feature'; },
    (source) => { source.skills = source.skills.slice(0, 8); },
    (source) => { source.skills = [...source.skills, 'egm-extra']; },
    (source) => { delete source.skills; },
  ];
  for (const mutate of cases) {
    const dir = writeSyntheticEgmSnapshot(createTempDir(t));
    const sourcePath = join(dir, 'source.json');
    const source = JSON.parse(readFileSync(sourcePath, 'utf8'));
    mutate(source);
    writeFileSync(sourcePath, JSON.stringify(source));
    assert.throws(
      () => validateAndLoadEgmSnapshot(dir),
      (error) => error instanceof EgmSnapshotError && error.code === EGM_ERROR_CODES.SOURCE_INVALID,
    );
  }
});
