import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { inspectDocsLane, MANIFEST_PATH } from '../scripts/ci/check-docs-lane-guard.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'docs-lane-guard-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (path, content = '') => {
    const abs = join(root, path);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, 'utf8');
  };
  return { root, write };
}

function writeManifest(repo, { documents, specialPolicies = [], dynamicReaders = [] }) {
  repo.write(MANIFEST_PATH, `${JSON.stringify({
    schemaVersion: 1,
    documents,
    specialPolicies,
    dynamicReaders,
  }, null, 2)}\n`);
}

test('only documents with no external direct consumer remain eligible for the docs lane', (t) => {
  const repo = fixture(t);
  const safe = 'docs/architecture/safe.md';
  const used = 'docs/design/used.md';
  const consumer = 'tests/direct-reader.test.mjs';
  repo.write(safe, '# safe\n');
  repo.write(used, '# used\n');
  repo.write('CHANGELOG.md', '# Changelog\n');
  repo.write(consumer, "import { readFileSync } from 'node:fs';\nreadFileSync('docs/design/used.md', 'utf8');\n");
  writeManifest(repo, {
    documents: [
      { path: safe, consumers: [] },
      { path: used, consumers: [consumer] },
    ],
    specialPolicies: [{
      path: 'CHANGELOG.md',
      allowedOperations: ['modified', 'delete-changelog-fragments'],
      validation: 'node --run check:changelog',
      policy: 'issue #1050',
      consumers: [],
    }],
  });

  const initial = inspectDocsLane(repo.root);
  assert.equal(initial.ok, true, initial.errors.join('\n'));
  assert.equal(initial.safeDocs.has(safe), true);
  assert.equal(initial.safeDocs.has(used), false);
  assert.equal(initial.specialPolicies.has('CHANGELOG.md'), true);

  repo.write('tests/new-consumer.test.mjs', "readFileSync('docs/architecture/safe.md');\n");
  const drifted = inspectDocsLane(repo.root);
  assert.equal(drifted.ok, false);
  assert.match(drifted.errors.join('\n'), /document consumers drifted/u);
  assert.equal(drifted.safeDocs.size, 0);

  rmSync(join(repo.root, consumer));
  rmSync(join(repo.root, 'tests/new-consumer.test.mjs'));
  const stale = inspectDocsLane(repo.root);
  assert.equal(stale.ok, false);
  assert.match(stale.errors.join('\n'), /stale=\[tests\/direct-reader\.test\.mjs\]/u);
});

test('dynamic docs readers block their scope unless the caller is docs-lane or fixture-only', (t) => {
  const repo = fixture(t);
  const doc = 'docs/architecture/safe.md';
  const reader = 'scripts/read-docs.mjs';
  const caller = 'tests/external-caller.test.mjs';
  repo.write(doc, '# safe\n');
  repo.write(reader, [
    "import { readdirSync } from 'node:fs';",
    "import { join } from 'node:path';",
    'export function scanDocs(root) {',
    ['  return readdirSync(', ['join', "(root, 'docs')"].join(''), ');'].join(''),
    '}',
  ].join('\n') + '\n');
  repo.write(caller, "import { scanDocs } from '../scripts/read-docs.mjs';\nscanDocs(process.cwd());\n");
  writeManifest(repo, {
    documents: [{ path: doc, consumers: [] }],
    dynamicReaders: [{
      kind: 'docs',
      source: reader,
      scope: 'docs/',
      readerExports: ['scanDocs'],
      importers: [{ source: caller, runtime: 'external' }],
    }],
  });

  const blocked = inspectDocsLane(repo.root);
  assert.equal(blocked.ok, true, blocked.errors.join('\n'));
  assert.equal(blocked.safeDocs.has(doc), false, 'an external dynamic reader must block the docs lane');

  repo.write('tests/new-dynamic-caller.test.mjs', `import { scanDocs } from '../scripts/read-docs.mjs';\nscanDocs(process.cwd());\n`);
  const drifted = inspectDocsLane(repo.root);
  assert.equal(drifted.ok, false);
  assert.match(drifted.errors.join('\n'), /dynamic reader importers drifted/u);
});

test('template path construction in a read call is treated as a dynamic reader', (t) => {
  const repo = fixture(t);
  const reader = 'scripts/template-reader.mjs';
  repo.write('docs/architecture/safe.md', '# safe\n');
  repo.write(reader, [
    "import { readFileSync } from 'node:fs';",
    "import { join } from 'node:path';",
    'export function readNamed(root, name) {',
    ['  return readFileSync(', ['join', '(root, `docs/architecture/', '$', '{name}', '.md`), "utf8");'].join('')].join(''),
    '}',
  ].join('\n') + '\n');
  writeManifest(repo, {
    documents: [{ path: 'docs/architecture/safe.md', consumers: [] }],
    dynamicReaders: [],
  });

  const result = inspectDocsLane(repo.root);
  assert.equal(result.ok, false);
  assert.match(result.errors.join('\n'), /dynamic readers drifted/u);
});

test('docs subdirectory literals and concatenated prefixes passed to read calls are dynamic readers', (t) => {
  const repo = fixture(t);
  const inlineReader = 'scripts/subdir-reader.mjs';
  const concatReader = 'scripts/concat-reader.mjs';
  const urlReader = 'scripts/url-reader.mjs';
  repo.write('docs/architecture/safe.md', '# safe\n');
  repo.write(inlineReader, [
    "import { readdirSync } from 'node:fs';",
    "import { join } from 'node:path';",
    'export function scan(root) {',
    ['  return readdirSync(', "join", "(root, 'docs", "/architecture'));"].join(''),
    '}',
  ].join('\n') + '\n');
  repo.write(concatReader, [
    "import { readdirSync } from 'node:fs';",
    'export function scan(root, name) {',
    ['  return readdirSync(root + ', "'/docs", "/architecture/' + name);"].join(''),
    '}',
  ].join('\n') + '\n');
  repo.write(urlReader, [
    "import { readFileSync } from 'node:fs';",
    'export function read(name) {',
    ['  return readFileSync(new URL(', '"', '../docs', '/architecture/" + name, import.meta.url));'].join(''),
    '}',
  ].join('\n') + '\n');
  writeManifest(repo, {
    documents: [{ path: 'docs/architecture/safe.md', consumers: [] }],
    dynamicReaders: [],
  });

  const result = inspectDocsLane(repo.root);
  assert.equal(result.ok, false);
  assert.match(result.errors.join('\n'), new RegExp(`${inlineReader}\x00docs/architecture/`, 'u'));
  assert.match(result.errors.join('\n'), new RegExp(`${concatReader}\x00docs/architecture/`, 'u'));
  assert.match(result.errors.join('\n'), new RegExp(`${urlReader}\x00docs/architecture/`, 'u'));
});

test('manifest duplicates and non-policy special paths fail closed', (t) => {
  const repo = fixture(t);
  repo.write('docs/architecture/safe.md', '# safe\n');
  writeManifest(repo, {
    documents: [
      { path: 'docs/architecture/safe.md', consumers: [] },
      { path: 'docs/architecture/safe.md', consumers: [] },
    ],
    specialPolicies: [{ path: 'README.md', consumers: [] }],
  });
  const result = inspectDocsLane(repo.root);
  assert.equal(result.ok, false);
  assert.match(result.errors.join('\n'), /duplicate manifest document/u);
  assert.match(result.errors.join('\n'), /special policy path is not permitted/u);
});
