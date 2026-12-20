import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, verify as verifySignature } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { canonicalPayload, createAttestation, formatTrailer, keyIdFromPublicKey, parseTrailer, sha256Hex } from '../scripts/sensitive-scan/lib.mjs';
import { fixture, runTeam } from './support/sensitive-scan-parent-tree-fixture.mjs';

test('remote verifier rejects a cryptographically valid v1 certificate', t => {
  const f = fixture(t); const tree = f.tree('first\n');
  const fields = createAttestation({ body: 'signed\n', tree, rules: 'b'.repeat(64), keyId: keyIdFromPublicKey(f.keys.publicKey), privateKey: f.keys.privateKey }).fields;
  const head = f.commit(tree, f.base, formatTrailer('signed\n', fields));
  const result = f.verify(f.base, head);
  assert.equal(result.status, 1, 'v1 must not constitute a remote certificate');
});

test('rejects v2 certificate replayed onto a different parent tree', t => {
  const f = fixture(t); const signedTree = f.tree('first\n');
  const message = f.v2(signedTree, f.baseTree);
  const original = f.commit(signedTree, f.base, message);
  const good = f.verify(f.base, original); assert.equal(good.status, 0, good.stderr);
  const alternateTree = f.tree('different parent\n');
  const alternateBase = f.commit(alternateTree, f.base, 'alternate base\n');
  const replay = f.commit(signedTree, alternateBase, message);
  const rejected = f.verify(alternateBase, replay);
  assert.equal(rejected.status, 1); assert.match(rejected.stderr, /parent.tree/i);
});

test('accepts v2 replay with the same parent tree and rewritten committer', t => {
  const f = fixture(t); const tree = f.tree('first\n');
  const alternateBase = f.commit(f.baseTree, null, 'different base identity\n');
  assert.notEqual(alternateBase, f.base);
  const replay = f.commit(tree, alternateBase, f.v2(tree, f.baseTree), { GIT_COMMITTER_NAME: 'Another committer' });
  const result = f.verify(alternateBase, replay); assert.equal(result.status, 0, result.stderr);
});

test('accepts two v2 commits with rewritten parent identities but rejects content tampering', t => {
  const f = fixture(t); const firstTree = f.tree('first\n'); const secondTree = f.tree('second\n');
  const firstMessage = f.v2(firstTree, f.baseTree, 'first\n'); const secondMessage = f.v2(secondTree, firstTree, 'second\n');
  const newBase = f.commit(f.baseTree, null, 'rewritten base\n');
  const first = f.commit(firstTree, newBase, firstMessage, { GIT_COMMITTER_NAME: 'Another committer' });
  const second = f.commit(secondTree, first, secondMessage, { GIT_COMMITTER_NAME: 'Another committer' });
  const accepted = f.verify(newBase, second); assert.equal(accepted.status, 0, accepted.stderr);
  const tamperedTree = f.tree('tampered\n');
  const tampered = f.commit(tamperedTree, first, secondMessage);
  const rejected = f.verify(newBase, tampered); assert.equal(rejected.status, 1); assert.match(rejected.stderr, /tree/i);
});

test('changing the signed parent-tree field invalidates the signature', t => {
  const f = fixture(t); const tree = f.tree('first\n');
  const otherTree = f.tree('other\n'); const otherBase = f.commit(otherTree, f.base, 'other\n');
  const original = f.v2(tree, f.baseTree);
  const forged = original.replace(`Sensitive-Scan-ParentTree: ${f.baseTree}`, `Sensitive-Scan-ParentTree: ${otherTree}`);
  const head = f.commit(tree, otherBase, forged);
  const result = f.verify(otherBase, head); assert.equal(result.status, 1); assert.match(result.stderr, /signature verification failed/);
});

test('v2 verification supports SHA-256 Git repositories', t => {
  const f = fixture(t, 'sha256'); const tree = f.tree('first\n');
  const head = f.commit(tree, f.base, f.v2(tree, f.baseTree));
  const result = f.verify(f.base, head); assert.equal(result.status, 0, result.stderr);
});

test('v2 signer excludes rules metadata from trailer and signature payload', t => {
  const f = fixture(t); f.tree('safe\n'); const result = runTeam(f);
  assert.equal(result.status, 0, result.stderr);
  const text = readFileSync(join(f.dir, 'fixture-message'), 'utf8');
  assert.doesNotMatch(text, /^Sensitive-Scan-Rules:/m);
  const { fields } = parseTrailer(text);
  assert.equal(Object.hasOwn(fields, 'rules'), false);
  const payload = canonicalPayload(fields);
  assert.doesNotMatch(payload, /^rules=/m);
  assert.equal(verifySignature(null, Buffer.from(payload), f.keys.publicKey, Buffer.from(fields.sig, 'base64')), true);
});

test('v2 parser and verifier reject old trailers that disclose rules metadata', t => {
  const f = fixture(t); const tree = f.tree('safe\n'); const old = f.v2(tree, f.baseTree, 'signed\n', true);
  assert.match(old, /^Sensitive-Scan-Rules:/m);
  assert.throws(() => parseTrailer(old), /rules/i);
  const head = f.commit(tree, f.base, old);
  const checked = f.verify(f.base, head); assert.equal(checked.status, 1); assert.match(checked.stderr, /rules/i);
});

test('resigning an old v2 trailer never republishes its rules fingerprint', t => {
  const f = fixture(t); const tree = f.tree('safe\n');
  const old = f.v2(tree, f.baseTree, 'signed\n', true);
  const result = runTeam(f, {}, old);
  assert.equal(result.status, 0, result.stderr);
  const text = readFileSync(join(f.dir, 'fixture-message'), 'utf8');
  assert.doesNotMatch(text, /^Sensitive-Scan-Rules:/m);
  assert.equal((text + result.stdout + result.stderr).includes('b'.repeat(64)), false);
  assert.equal(parseTrailer(text).body, 'signed\n');
});

test('malformed old v2 with rules metadata fails closed rather than being signed as prose', t => {
  const f = fixture(t); const tree = f.tree('safe\n');
  const old = f.v2(tree, f.baseTree, 'signed\n', true).replace('Sensitive-Scan-Scanner:', 'Sensitive-Scan-Extra: injected\nSensitive-Scan-Scanner:');
  assert.equal(runTeam(f, {}, old).status, 1);
});

test('malformed v1 and nested trailers with rules fail closed without logging fingerprints', t => {
  const f = fixture(t); const tree = f.tree('safe\n');
  const fields = createAttestation({ body: 'signed\n', tree, rules: 'b'.repeat(64), keyId: keyIdFromPublicKey(f.keys.publicKey), privateKey: f.keys.privateKey }).fields;
  const v1 = formatTrailer('signed\n', fields);
  const nested = `${v1}\n${f.v2(tree, f.baseTree, 'nested\n')}`;
  for (const message of [`${v1}invalid trailing line\n`, nested]) {
    const result = runTeam(f, {}, message);
    assert.equal(result.status, 1);
    assert.equal((result.stdout + result.stderr).includes('b'.repeat(64)), false);
    assert.equal(readFileSync(join(f.dir, 'fixture-message'), 'utf8'), message);
  }
});

test('malformed trailer data is never echoed in verifier or signer errors', t => {
  const f = fixture(t); const tree = f.tree('safe\n');
  const secret = 'synthetic-private-' + 'b'.repeat(64);
  const text = `${f.v2(tree, f.baseTree)}${secret}\n`;
  const result = f.verify(f.base, f.commit(tree, f.base, text));
  assert.equal(result.status, 1); assert.equal((result.stdout + result.stderr).includes(secret), false);
  const old = `${f.v2(tree, f.baseTree, 'signed\n', true)}${secret}\n`;
  const signer = runTeam(f, {}, old);
  assert.equal(signer.status, 1); assert.equal((signer.stdout + signer.stderr).includes(secret), false);
});

test('v2 rejects any additional trailer field', t => {
  const f = fixture(t); const tree = f.tree('safe\n');
  const text = f.v2(tree, f.baseTree).replace('Sensitive-Scan-Scanner:', 'Sensitive-Scan-Extra: untrusted\nSensitive-Scan-Scanner:');
  assert.throws(() => parseTrailer(text), /extra/i);
  const result = f.verify(f.base, f.commit(tree, f.base, text));
  assert.equal(result.status, 1); assert.match(result.stderr, /extra/i);
});

test('different synthetic rules remain private while findings are blocked', t => {
  const f = fixture(t); f.tree('safe\n');
  const outputs = [];
  for (const value of ['FIRST-SYNTHETIC', 'SECOND-SYNTHETIC']) {
    const path = join(f.dir, `rules-${outputs.length}.json`);
    const data = JSON.stringify({ literals: { example: [value] }, patterns: {}, allow: [], ignorePaths: [] });
    writeFileSync(path, data, { mode: 0o600 });
    const result = runTeam(f, { SENSITIVE_SCAN_RULES: path }); assert.equal(result.status, 0, result.stderr);
    const text = readFileSync(join(f.dir, 'fixture-message'), 'utf8');
    assert.equal(text.includes(sha256Hex(data)), false);
    assert.doesNotMatch(text, /^Sensitive-Scan-Rules:/m); outputs.push(text);
  }
  f.tree('SECOND-SYNTHETIC\n');
  assert.equal(runTeam(f, { SENSITIVE_SCAN_RULES: join(f.dir, 'rules-1.json') }).status, 1);
});
