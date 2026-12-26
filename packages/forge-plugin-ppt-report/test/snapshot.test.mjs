import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import {
  parseSkillFrontmatter,
  PPT_REPORT_ERROR_CODES,
  PptReportSnapshotError,
  validateAndLoadPptReportSnapshot,
} from '../src/snapshot.mjs';
import {
  createSyntheticInstalledSnapshot,
  createSyntheticPptReportSnapshot,
  createTempDir,
} from './helpers/snapshot-fixture.mjs';

const throwsCode = (fn, code) => assert.throws(
  fn,
  (error) => error instanceof PptReportSnapshotError && error.code === code,
);

test('loads the injected skill without coupling to an upstream file layout', (t) => {
  const fixture = createSyntheticInstalledSnapshot(t, 'forge-ppt-report-load-', {
    name: 'sample-report',
    version: '24.1.1',
  });
  const snapshot = validateAndLoadPptReportSnapshot(fixture.snapshotDir);
  assert.equal(snapshot.version, '24.1.1');
  assert.equal(snapshot.skill.name, 'sample-report');
  assert.equal(snapshot.skill.description, 'Synthetic PPT report fixture used by tests.');
  assert.equal(snapshot.skill.disableModelInvocation, false);
  assert.ok(snapshot.skill.body.includes('# Synthetic presentation skill'));
  assert.equal(existsSync(join(fixture.snapshotDir, 'tests', 'fixtures', 'components.json')), true);
  assert.equal(readFileSync(join(fixture.snapshotDir, 'VERSION'), 'utf8').trim(), snapshot.version);
});

test('parseSkillFrontmatter reads folded descriptions and ignores nested mappings', () => {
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
  assert.equal(parsed.frontmatter.metadata, undefined);
  assert.equal(parsed.body, '# Body\n');

  throwsCode(() => parseSkillFrontmatter('# no frontmatter'), PPT_REPORT_ERROR_CODES.FRONTMATTER_INVALID);
  throwsCode(() => parseSkillFrontmatter('---\nname: INVALID NAME\ndescription: ok\n---\nbody\n'), PPT_REPORT_ERROR_CODES.FRONTMATTER_INVALID);
  throwsCode(() => parseSkillFrontmatter('---\nname: sample-report\ndescription: ""\n---\nbody\n'), PPT_REPORT_ERROR_CODES.FRONTMATTER_INVALID);
});

test('snapshot admission rejects missing, malformed and symlinked roots or SKILL.md', (t) => {
  const missing = join(createTempDir(t), 'does-not-exist');
  throwsCode(() => validateAndLoadPptReportSnapshot(missing), PPT_REPORT_ERROR_CODES.SNAPSHOT_MISSING);

  const badVersion = createSyntheticPptReportSnapshot(t);
  rmSync(join(badVersion, 'VERSION'));
  throwsCode(() => validateAndLoadPptReportSnapshot(badVersion), PPT_REPORT_ERROR_CODES.SNAPSHOT_INVALID);

  const badFrontmatter = createSyntheticPptReportSnapshot(t);
  writeFileSync(
    join(badFrontmatter, 'SKILL.md'),
    readFileSync(join(badFrontmatter, 'SKILL.md'), 'utf8').replace('name: sample-report', 'name: INVALID NAME'),
  );
  throwsCode(() => validateAndLoadPptReportSnapshot(badFrontmatter), PPT_REPORT_ERROR_CODES.FRONTMATTER_INVALID);

  if (process.platform !== 'win32') {
    const linkedSkill = createSyntheticPptReportSnapshot(t);
    const outside = join(createTempDir(t), 'outside.md');
    writeFileSync(outside, '---\nname: sample-report\ndescription: outside\n---\n');
    rmSync(join(linkedSkill, 'SKILL.md'));
    symlinkSync(outside, join(linkedSkill, 'SKILL.md'));
    throwsCode(() => validateAndLoadPptReportSnapshot(linkedSkill), PPT_REPORT_ERROR_CODES.SNAPSHOT_INVALID);

    const root = join(createTempDir(t), 'linked-root');
    const target = createSyntheticPptReportSnapshot(t);
    symlinkSync(target, root);
    throwsCode(() => validateAndLoadPptReportSnapshot(root), PPT_REPORT_ERROR_CODES.SNAPSHOT_INVALID);
  }

  const unrelatedDirectories = createSyntheticPptReportSnapshot(t);
  mkdirSync(join(unrelatedDirectories, 'tests', 'fixtures'), { recursive: true });
  assert.equal(validateAndLoadPptReportSnapshot(unrelatedDirectories).skill.name, 'sample-report');
});

test('parseSkillFrontmatter handles UTF-8 BOM, escaped quotes, trailing delimiter spaces, and when-to-use', () => {
  const text = [
    '\uFEFF---  ',
    'name: sample-report',
    'description: "Generate \"native\" decks\\charts"',
    "when-to-use: 'User asks for ''quarterly'' deck'",
    '---  ',
    '',
    '# Body',
    '',
  ].join('\n');
  const parsed = parseSkillFrontmatter(text, 'SKILL.md');
  assert.equal(parsed.frontmatter.name, 'sample-report');
  assert.equal(parsed.frontmatter.description, 'Generate "native" decks\\charts');
  assert.equal(parsed.frontmatter['when-to-use'], "User asks for 'quarterly' deck");
  assert.equal(parsed.body, '# Body\n');
});

test('VERSION admission fails closed on malformed or symlinked VERSION even when source.json exists', (t) => {
  const installed = createSyntheticInstalledSnapshot(t);
  writeFileSync(join(installed.packageRoot, 'source.json'), JSON.stringify({ version: '24.1.1' }));
  writeFileSync(join(installed.snapshotDir, 'VERSION'), '   \n');
  throwsCode(() => validateAndLoadPptReportSnapshot(installed.snapshotDir), PPT_REPORT_ERROR_CODES.SNAPSHOT_INVALID);

  writeFileSync(join(installed.snapshotDir, 'VERSION'), '1.0.0\n2.0.0\n');
  throwsCode(() => validateAndLoadPptReportSnapshot(installed.snapshotDir), PPT_REPORT_ERROR_CODES.SNAPSHOT_INVALID);

  rmSync(join(installed.snapshotDir, 'VERSION'));
  assert.equal(validateAndLoadPptReportSnapshot(installed.snapshotDir).version, '24.1.1');
  throwsCode(
    () => validateAndLoadPptReportSnapshot(installed.snapshotDir, { allowSourceFallback: false }),
    PPT_REPORT_ERROR_CODES.SNAPSHOT_INVALID,
  );

  if (process.platform !== 'win32') {
    const outside = join(createTempDir(t), 'VERSION');
    writeFileSync(outside, '24.1.1\n');
    symlinkSync(outside, join(installed.snapshotDir, 'VERSION'));
    throwsCode(() => validateAndLoadPptReportSnapshot(installed.snapshotDir), PPT_REPORT_ERROR_CODES.SNAPSHOT_INVALID);
  }
});
