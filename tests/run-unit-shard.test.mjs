import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  discoverUnitTestFiles,
  parseShardSpec,
  partitionTestFiles,
  verifyPartition,
} from '../scripts/run-unit-shard.mjs';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const scriptPath = fileURLToPath(new URL('../scripts/run-unit-shard.mjs', import.meta.url));

test('discoverUnitTestFiles finds repository unit tests while excluding hidden dirs and node_modules', () => {
  const files = discoverUnitTestFiles(repoRoot);
  assert.ok(files.length > 400, `expected > 400 test files, got ${files.length}`);
  assert.ok(files.includes('tests/run-unit-shard.test.mjs'));
  assert.ok(files.includes('tests/pr-agent-review.test.mjs'));
  assert.ok(files.every((file) => !file.startsWith('.') && !file.includes('node_modules/')));
  assert.ok(files.every((file) => !file.includes('/support/') && !file.includes('/helpers/')));
});

test('partitionTestFiles covers every discovered test file exactly once with balanced weights', () => {
  const files = discoverUnitTestFiles(repoRoot);
  const firstRun = partitionTestFiles(files, 2);
  const secondRun = partitionTestFiles(files, 2);

  // Deterministic across runs.
  assert.deepEqual(firstRun, secondRun);

  // Zero missed tests, zero duplicates.
  const report = verifyPartition(files, firstRun);
  assert.equal(report.totalFiles, files.length);
  assert.equal(firstRun[0].files.length + firstRun[1].files.length, files.length);

  // Heavy weights are balanced closely across both shards.
  const weightGap = Math.abs(firstRun[0].weight - firstRun[1].weight);
  assert.ok(weightGap <= 10, `expected shard weight gap <= 10, got ${weightGap} (${firstRun[0].weight} vs ${firstRun[1].weight})`);

  // Unlisted new test files are placed deterministically without missing any.
  const withNew = [...files, 'tests/brand-new-unlisted.test.mjs'];
  const expanded = partitionTestFiles(withNew, 2);
  verifyPartition(withNew, expanded);
  assert.equal(expanded[0].files.includes('tests/brand-new-unlisted.test.mjs') !== expanded[1].files.includes('tests/brand-new-unlisted.test.mjs'), true);
});

test('parseShardSpec rejects invalid shard arguments', () => {
  assert.deepEqual(parseShardSpec('1/2'), { index: 1, total: 2 });
  assert.deepEqual(parseShardSpec('2/2'), { index: 2, total: 2 });
  for (const invalid of ['', '0/2', '3/2', '1/0', 'abc', '1/2/3']) {
    assert.throws(() => parseShardSpec(invalid), /Invalid|exceeds/u, invalid);
  }
});

test('CLI --verify-partition succeeds on the live repository', () => {
  const run = spawnSync(process.execPath, [scriptPath, '--verify-partition', '--shards=2'], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /unit-shard partition ok:/u);
});

test('verifyPartition and partitionTestFiles reject invalid inputs and honor custom weights', () => {
  assert.throws(() => partitionTestFiles(['a.test.mjs'], 0), /Invalid total shard count/u);
  assert.throws(() => partitionTestFiles(['a.test.mjs'], 2, { baseWeights: [0] }), /baseWeights length/u);

  const custom = partitionTestFiles(['a.test.mjs', 'b.test.mjs', 'c.test.mjs'], 2, {
    weights: { 'a.test.mjs': 10, 'b.test.mjs': 4 },
    baseWeights: [0, 5],
  });
  verifyPartition(['a.test.mjs', 'b.test.mjs', 'c.test.mjs'], custom);
  assert.deepEqual(custom[0].files, ['a.test.mjs']);
  assert.deepEqual(custom[1].files, ['b.test.mjs', 'c.test.mjs']);

  assert.throws(() => verifyPartition(['a.test.mjs'], [{ files: ['a.test.mjs'] }, { files: ['a.test.mjs'] }]), /Duplicate test file/u);
  assert.throws(() => verifyPartition(['a.test.mjs', 'b.test.mjs'], [{ files: ['a.test.mjs'] }, { files: [] }]), /Partition size mismatch/u);
});

test('CLI validates flags and skips empty shards safely', () => {
  for (const args of [
    ['--unknown'],
    ['--test-timeout='],
    ['--test-timeout=abc'],
    ['--shards=0', '--verify-partition'],
    ['--shard=1/2', '--verify-partition'],
    ['--shards=2'],
  ]) {
    const bad = spawnSync(process.execPath, [scriptPath, ...args], { cwd: repoRoot, encoding: 'utf8' });
    assert.equal(bad.status, 2, args.join(' '));
  }

  const emptyShard = spawnSync(process.execPath, [scriptPath, '--shard=999/999'], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  assert.equal(emptyShard.status, 0, emptyShard.stderr);
  assert.match(emptyShard.stdout, /has no test files; skipping node --test/u);
});
