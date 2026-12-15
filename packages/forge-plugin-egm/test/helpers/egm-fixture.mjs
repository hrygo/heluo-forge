import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const EGM_SKILL_NAMES = Object.freeze([
  'egm',
  'egm-bootstrap',
  'egm-brainstorm',
  'egm-draft',
  'egm-drift-report',
  'egm-lite',
  'egm-resolve',
  'egm-review',
  'egm-review-loop',
]);

export const SAMPLE_COMMIT = 'a'.repeat(40);
export const SAMPLE_ARCHIVE_SHA256 = 'b'.repeat(64);

export function createTempDir(t, prefix = 'forge-egm-test-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export function writeSyntheticEgmSnapshot(root, {
  commit = SAMPLE_COMMIT,
  version = '0.2.0',
  archiveSha256 = SAMPLE_ARCHIVE_SHA256,
  license = 'Apache-2.0',
  skillNames = EGM_SKILL_NAMES,
  includeSourceJson = true,
} = {}) {
  mkdirSync(join(root, 'agents'), { recursive: true });
  mkdirSync(join(root, 'resources', 'document_standards'), { recursive: true });
  mkdirSync(join(root, 'docs'), { recursive: true });
  mkdirSync(join(root, 'skills'), { recursive: true });

  writeFileSync(
    join(root, 'LICENSE'),
    '                                 Apache License\n                           Version 2.0, January 2004\n',
  );
  writeFileSync(
    join(root, 'plugin.json'),
    JSON.stringify({ name: 'egm', version, license }, null, 2),
  );
  writeFileSync(join(root, 'agents', 'zoom_out.md'), '# Zoom Out Reviewer\n');
  writeFileSync(join(root, 'resources', 'execution_instructions.md'), '# Shared Execution Instructions\n');
  writeFileSync(join(root, 'resources', 'document_standards', 'zoom-out-standard.md'), '# Zoom Out Standard\n');
  writeFileSync(join(root, 'docs', 'codex.md'), '# Codex Integration\n');
  writeFileSync(join(root, 'docs', 'harnesses.md'), '# Harnesses\n');

  for (const name of skillNames) {
    const dir = join(root, 'skills', name);
    mkdirSync(join(dir, 'references'), { recursive: true });
    writeFileSync(join(dir, 'references', 'guide.md'), `# ${name} Reference\n`);

    const frontmatter = name === 'egm-review'
      ? [
          '---',
          `name: ${name}`,
          `license: ${license}`,
          'disable-model-invocation: true',
          'description: >-',
          '  Orchestrates the EGM Goldfish Review Protocol.',
          '  Executes five review phases with fresh-context reviewers.',
          'metadata:',
          '  logo: assets/icon.svg',
          '---',
        ].join('\n')
      : [
          '---',
          `name: ${name}`,
          `license: ${license}`,
          'disable-model-invocation: true',
          `description: Synthetic ${name} workflow for Heluo Forge tests.`,
          '---',
        ].join('\n');

    const body = [
      `# /${name}`,
      '',
      'In Codex, read [Codex integration](../../docs/codex.md).',
      'Read [execution instructions](../../resources/execution_instructions.md) and [Zoom Out](../../agents/zoom_out.md).',
      'Also inspect [local reference](references/guide.md) and ignore `[example](/absolute/path.md)` and `[Row]([Rel]#L1)`.',
      '',
      '```markdown',
      '[Ignored Inside Fence](../../does-not-exist.md)',
      '```',
      '',
      `Verbatim marker for ${name}.`,
      '',
    ].join('\n');

    writeFileSync(join(dir, 'SKILL.md'), `${frontmatter}\n\n${body}`);
  }

  if (includeSourceJson) {
    writeFileSync(
      join(root, 'source.json'),
      JSON.stringify({
        schema: 'heluo-egm-upstream/1',
        repository: 'google/elephant-goldfish-model',
        ref: 'main',
        commit,
        version,
        archiveSha256,
        license,
        skills: [...skillNames],
      }, null, 2),
    );
  }

  return root;
}
