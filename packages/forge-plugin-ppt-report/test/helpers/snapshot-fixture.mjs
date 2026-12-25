import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FONTTOOLS_PATH,
  FONTTOOLS_VERSION,
  SOURCE_SCHEMA,
  snapshotSummary,
} from '../../src/snapshot.mjs';

const PACKAGE_ROOT = fileURLToPath(new URL('../..', import.meta.url));

export function createTempDir(t, prefix = 'forge-ppt-report-test-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export function writeSyntheticPptReportSnapshot(root, {
  name = 'sample-report',
  description = 'Synthetic PPT report fixture used by tests.',
  version = '24.1.1',
  includeFontTools = true,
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
  write('CHANGELOG.md', '# Changelog\n\n## 24.1.1\n\n- Fixture.\n');
  write('AUTHORS', 'Synthetic fixture author\n');
  write('requirements.txt', 'python-pptx>=1.0\n');
  write('agents/openai.yaml', 'interface:\n  display_name: Synthetic report\n');
  write('assets/brand/brand-profile.json', '{"website":{"text":"www.example.com"}}\n');
  write('assets/brand/manifest.json', '{"files":{}}\n');
  write('assets/themes/readme.txt', 'theme assets\n');
  write('assets/icons/icons.json', '{"icons":[]}\n');
  write('references/runtime.md', '# Runtime\n\nSee [quick](quick.md) and `../tests/fixtures/compatibility.json`.\n');
  write('references/quick.md', '# Quick start\n\nSee [runtime](runtime.md) and [fixtures](../tests/fixtures/components.json).\n');
  write('references/brand-baseline.md', '# Brand baseline\n');
  write('references/storylines.md', '# Storylines\n');
  write('scripts/render_deck.py', 'FIXTURE_DIR = "tests/fixtures/"\nprint("render fixture")\n');
  write('scripts/read_source.py', 'print("read source fixture")\n');
  write('scripts/read_ppt.py', 'print("read ppt fixture")\n');
  write('scripts/versions.py', 'VERSION = "fixture"\n');
  write('tests/fixtures/compatibility.json', '{"slides":[]}\n');
  write('tests/fixtures/components.json', '{"components":[]}\n');
  write('tests/fixtures/data-display.json', '{"slides":[]}\n');
  write('tests/fixtures/brand-pages.json', '{"slides":[]}\n');
  if (includeFontTools) {
    cpSync(join(PACKAGE_ROOT, 'third_party', 'fontTools'), join(root, ...FONTTOOLS_PATH.split('/')), { recursive: true });
  }
  return root;
}

export function writeSyntheticSourceManifest(path, root, {
  assetId = '123456789',
  version = '24.1.1',
  skillName = 'sample-report',
  archiveSha256 = 'a'.repeat(64),
  archiveBytes = 1024,
} = {}) {
  const summary = snapshotSummary(root);
  const value = {
    schema: SOURCE_SCHEMA,
    source: 'github-release-asset',
    assetId,
    version,
    archiveSha256,
    archiveBytes,
    skillName,
    bundleSha256: summary.sha256,
    bundledFiles: summary.files,
    bundledBytes: summary.bytes,
    fontTools: { version: FONTTOOLS_VERSION, license: 'MIT', path: FONTTOOLS_PATH },
    adaptations: ['synthetic test fixture'],
  };
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
  return value;
}

export function createSyntheticPptReportSnapshot(t, prefix = 'forge-ppt-report-snapshot-', options = {}) {
  const dir = join(createTempDir(t, prefix), 'upstream');
  mkdirSync(dir, { recursive: true });
  writeSyntheticPptReportSnapshot(dir, options);
  return dir;
}

/** A snapshot with a sibling source.json in the installed package layout. */
export function createSyntheticInstalledSnapshot(t, prefix = 'forge-ppt-report-installed-', options = {}) {
  const packageRoot = createTempDir(t, prefix);
  const dir = join(packageRoot, 'upstream');
  mkdirSync(dir, { recursive: true });
  writeSyntheticPptReportSnapshot(dir, options);
  writeSyntheticSourceManifest(join(packageRoot, 'source.json'), dir, {
    version: options.version ?? '24.1.1',
    skillName: options.name ?? 'sample-report',
  });
  return { packageRoot, snapshotDir: dir, sourceManifestPath: join(packageRoot, 'source.json') };
}
