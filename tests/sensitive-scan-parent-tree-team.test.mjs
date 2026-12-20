import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, verify as verifySignature } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { canonicalPayload, createAttestation, formatTrailer, keyIdFromPublicKey, parseTrailer, sha256Hex } from '../scripts/sensitive-scan/lib.mjs';
import { fixture, hook, runTeam } from './support/sensitive-scan-parent-tree-fixture.mjs';

test('team signer emits a v2 trailer bound to the parent tree', t => {
  const f = fixture(t); f.tree('first\n');
  const key = join(f.dir, 'synthetic-key.pem'); const rules = join(f.dir, 'synthetic-rules.json'); const message = join(f.dir, 'message');
  writeFileSync(key, f.keys.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  writeFileSync(rules, JSON.stringify({ literals: { example: ['SYNTHETICWORD'] }, patterns: {}, allow: [], ignorePaths: [] }), { mode: 0o600 });
  writeFileSync(message, 'signed\n');
  const result = spawnSync(process.execPath, [hook, message], { cwd: f.repo, env: { ...f.env, SENSITIVE_SCAN_KEY_FILE: key, SENSITIVE_SCAN_RULES: rules }, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const output = readFileSync(message, 'utf8');
  assert.match(output, /Sensitive-Scan: v2/);
  assert.match(output, new RegExp(`Sensitive-Scan-ParentTree: ${f.baseTree}`));
});

test('amend with changed parent tree is not a valid remote certificate', t => {
  const f = fixture(t); const headTree = f.tree('first\n');
  const head = f.commit(headTree, f.base, 'original\n');
  const amendedTree = f.tree('second\n');
  const normal = f.commit(amendedTree, head, f.v2(amendedTree, headTree));
  assert.equal(f.verify(head, normal).status, 0, 'valid v2 baseline');
  const amended = f.commit(amendedTree, f.base, f.v2(amendedTree, headTree));
  const rejected = f.verify(f.base, amended); assert.equal(rejected.status, 1); assert.match(rejected.stderr, /parent.tree/i);
});

test('team signer fails closed when HEAD does not exist', t => {
  const f = fixture(t); f.git(['update-ref', '-d', 'refs/heads/main']); f.tree('new\n');
  assert.equal(runTeam(f).status, 1);
});

test('team signer fails closed during a pending merge', t => {
  const f = fixture(t); f.tree('new\n'); writeFileSync(join(f.repo, '.git', 'MERGE_HEAD'), `${f.base}\n`);
  assert.equal(runTeam(f).status, 1);
});

for (const target of ['HEAD', 'index']) {
  test(`team signer rejects ${target} changing during scan`, { skip: process.platform === 'win32' }, t => {
    const f = fixture(t); f.tree('new\n');
    const other = f.commit(f.baseTree, f.base, 'other head\n');
    const bin = join(f.dir, 'bin'); mkdirSync(bin);
    const actual = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim();
    assert.ok(actual);
    const marker = join(f.dir, 'triggered');
    const mutation = target === 'HEAD' ? `"$real" update-ref HEAD '${other}'` : `"$real" read-tree '${f.baseTree}'`;
    writeFileSync(join(bin, 'git'), `#!/bin/sh\nreal='${actual}'\nif [ "$1" = write-tree ] && [ ! -e '${marker}' ]; then\n  "$real" "$@" || exit $?\n  : > '${marker}'\n  ${mutation} || exit $?\n  exit 0\nfi\nexec "$real" "$@"\n`, { mode: 0o755 });
    const result = runTeam(f, { PATH: `${bin}:${process.env.PATH}` });
    assert.equal(result.status, 1, `signer must reject a racing ${target}`);
  });
}


test('scans the signed tree despite a temporary index ABA', { skip: process.platform === 'win32' }, t => {
  const f = fixture(t); const intended = f.tree('SYNTHETICWORD\n');
  const bin = join(f.dir, 'aba-bin'); mkdirSync(bin);
  const actual = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim(); assert.ok(actual);
  const marker = join(f.dir, 'aba-triggered');
  writeFileSync(join(bin, 'git'), `#!/bin/sh\nreal='${actual}'\nif [ "$1" = diff ] && [ ! -e '${marker}' ]; then\n  : > '${marker}'\n  "$real" read-tree '${f.baseTree}' || exit $?\n  "$real" "$@"\n  status=$?\n  "$real" read-tree '${intended}' || exit $?\n  exit "$status"\nfi\nexec "$real" "$@"\n`, { mode: 0o755 });
  const result = runTeam(f, { PATH: `${bin}:${process.env.PATH}` });
  assert.ok(existsSync(marker), 'the index was switched during the diff');
  assert.equal(f.git(['write-tree']), intended, 'the index was restored to its original tree');
  assert.equal(result.status, 1, 'the signed tree contains a synthetic finding and must not be signed');
});


test('team scanner handles literal special-character paths in immutable trees', t => {
  const f = fixture(t);
  const names = process.platform === 'win32'
    ? ['space name.txt', 'unicode-汉字.txt']
    : ['space name.txt', 'star[1]*.txt', 'colon:name.txt', 'unicode-汉字.txt', 'tab\tname.txt', 'line\nname.txt'];
  for (const name of names) writeFileSync(join(f.repo, name), 'safe\n');
  f.git(['add', '--', ...names.map(name => `:(literal)${name}`)]);
  assert.equal(runTeam(f).status, 0, 'literal paths should scan successfully');
  writeFileSync(join(f.repo, names[1]), 'SYNTHETICWORD\n'); f.git(['add', '--', `:(literal)${names[1]}`]);
  assert.equal(runTeam(f).status, 1, 'literal path findings must be detected');
});

test('tree scanning rejects symlink and submodule entries', { skip: process.platform === 'win32' }, t => {
  const f = fixture(t); symlinkSync('base.txt', join(f.repo, 'link')); f.git(['add', 'link']);
  assert.equal(runTeam(f).status, 1, 'symlink rejected');
  f.git(['reset', '-q']); f.git(['update-index', '--add', '--cacheinfo', `160000,${f.base},submodule`]);
  f.git(['config', 'diff.ignoreSubmodules', 'all']);
  assert.equal(runTeam(f).status, 1, 'gitlink rejected even when Git config hides submodules');
});

test('replacement tree cannot make signer and verifier approve an unscanned tree', t => {
  const f = fixture(t); const original = f.tree('SYNTHETICWORD\n');
  const clean = f.tree('safe\n'); f.git(['read-tree', original]); f.git(['replace', original, clean]);
  assert.notEqual(f.git(['cat-file', '-p', original]), f.git(['cat-file', '-p', original], undefined, { GIT_NO_REPLACE_OBJECTS: '1' }));
  const signed = runTeam(f);
  if (signed.status === 0) {
    const message = readFileSync(join(f.dir, 'fixture-message'), 'utf8');
    const head = f.commit(original, f.base, message);
    const checked = f.verify(f.base, head);
    assert.equal(checked.status, 0, 'demonstrate verifier accepts the misleading signature');
  }
  assert.equal(signed.status, 1, 'actual signed tree contains a synthetic finding');
});

test('verifier rejects an unsigned commit replaced with a signed commit', t => {
  const f = fixture(t); const tree = f.tree('safe\n');
  const unsigned = f.commit(tree, f.base, 'unsigned\n');
  const signed = f.commit(tree, f.base, f.v2(tree, f.baseTree));
  f.git(['replace', unsigned, signed]);
  assert.match(f.git(['cat-file', 'commit', unsigned]), /Sensitive-Scan: v2/);
  const result = f.verify(f.base, unsigned);
  assert.equal(result.status, 1); assert.match(result.stderr, /missing Sensitive-Scan trailer/);
});

test('signer scans actual blobs despite a Git replacement ref', t => {
  const f = fixture(t); const tree = f.tree('SYNTHETICWORD\n');
  const original = f.git(['rev-parse', `${tree}:change.txt`]);
  const replacement = f.git(['hash-object', '-w', '--stdin'], 'safe\n');
  f.git(['replace', original, replacement]);
  assert.equal(f.git(['cat-file', 'blob', original]), 'safe', 'replacement ref redirects the blob');
  assert.equal(f.git(['cat-file', 'blob', original], undefined, { GIT_NO_REPLACE_OBJECTS: '1' }), 'SYNTHETICWORD');
  const result = runTeam(f);
  assert.equal(result.status, 1, 'the real blob contains a synthetic finding');
});

test('team scanner signs a SHA-256 Git tree and verifier accepts it', t => {
  const f = fixture(t, 'sha256'); const tree = f.tree('safe\n');
  const result = runTeam(f); assert.equal(result.status, 0, result.stderr);
  const message = readFileSync(join(f.dir, 'fixture-message'), 'utf8');
  const head = f.commit(tree, f.base, message); const checked = f.verify(f.base, head);
  assert.equal(checked.status, 0, checked.stderr);
});
