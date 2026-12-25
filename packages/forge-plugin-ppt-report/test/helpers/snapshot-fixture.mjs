import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export function createTempDir(t, prefix = 'forge-ppt-report-test-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export function writeSyntheticPptReportSnapshot(root, {
  name = 'sample-report',
  description = 'Synthetic PPT report fixture used by tests.',
  version = '24.1.1',
} = {}) {
  const write = (rel, content) => {
    const target = join(root, ...rel.split('/'));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  };
  write('SKILL.md', [
    '---',
    `name: ${name}`,
    `description: ${description}`,
    '---',
    '',
    '# Synthetic presentation skill',
    '',
    'Read [the quick guide](references/quick.md).',
    '',
  ].join('\n'));
  write('VERSION', `${version}\n`);
  write('references/runtime.md', '# Runtime\n');
  write('references/quick.md', '# Quick start\n');
  write('scripts/render_deck.py', 'print("render fixture")\n');
  write('assets/brand/brand-profile.json', '{"website":{"text":"www.example.com"}}\n');
  write('tests/fixtures/components.json', '{"components":[]}\n');
  write('tests/fixtures/opaque.bin', 'tests/fixtures/unchanged\n');
  return root;
}

export function createSyntheticPptReportSnapshot(t, prefix = 'forge-ppt-report-snapshot-', options = {}) {
  const dir = join(createTempDir(t, prefix), 'upstream');
  mkdirSync(dir, { recursive: true });
  writeSyntheticPptReportSnapshot(dir, options);
  return dir;
}

/** A snapshot in the installed package layout. */
export function createSyntheticInstalledSnapshot(t, prefix = 'forge-ppt-report-installed-', options = {}) {
  const packageRoot = createTempDir(t, prefix);
  const dir = join(packageRoot, 'upstream');
  mkdirSync(dir, { recursive: true });
  writeSyntheticPptReportSnapshot(dir, options);
  return { packageRoot, snapshotDir: dir };
}
