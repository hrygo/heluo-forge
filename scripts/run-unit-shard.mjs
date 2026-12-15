import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const TEST_FILE_PATTERN = /(?:^|\/)(?:test|test-[^/]+|[^/]+[._-]test)\.(?:c|m)?js$/u;
const IGNORED_DIRS = new Set(['node_modules', 'dist', 'build', 'coverage']);

// Empirically weighted slow tests (approximate seconds on Ubuntu CI runners).
// Unlisted test files receive DEFAULT_TEST_WEIGHT and are distributed deterministically.
export const DEFAULT_TEST_WEIGHT = 1;
export const SHARD_BASE_WEIGHTS = {
  // Shard 2 also runs check:static (~8s) and pr-agent-coverage.test.py (~1s) in check.yml.
  2: [0, 10],
};

export const KNOWN_TEST_WEIGHTS = Object.freeze({
  'tests/pr-agent-review.test.mjs': 45,
  'tests/pr-agent-approval.test.mjs': 18,
  'tests/pr-agent-change-request.test.mjs': 16,
  'tests/pr-agent-review-comments.test.mjs': 14,
  'tests/pr-agent-approval-policy.test.mjs': 12,
  'tests/pr-agent-coverage.test.mjs': 10,
  'tests/pr-agent-providers.test.mjs': 8,
  'tests/ci-classify-changes.test.mjs': 26,
  'tests/sensitive-scan-full-distribution.test.mjs': 18,
  'tests/sensitive-scan-managed-upgrade.test.mjs': 16,
  'tests/sensitive-scan-team.test.mjs': 14,
  'tests/sensitive-scan-post-rewrite.test.mjs': 12,
  'tests/sensitive-scan-pre-push.test.mjs': 12,
  'tests/sensitive-scan-parent-tree.test.mjs': 10,
  'tests/sensitive-scan-server-merge.test.mjs': 10,
  'tests/sensitive-scan-legacy-install.test.mjs': 10,
  'tests/sensitive-scan-windows-paths.test.mjs': 8,
  'tests/sensitive-scan.test.mjs': 8,
  'tests/check-docs.test.mjs': 12,
  'tests/dsh-version.test.mjs': 10,
  'tests/bundle-install-rehearsal.test.mjs': 10,
  'tests/bundle-build.test.mjs': 8,
  'tests/bundle-closure.test.mjs': 8,
  'tests/bundle-verify.test.mjs': 8,
  'tests/forge-experts-enterprise-e2e.test.mjs': 10,
  'tests/iam-broker-integration.test.mjs': 8,
  'tests/integration/iam-shared-session.test.mjs': 8,
  'tests/integration/market-install-archive.test.mjs': 8,
  'tests/changelog.test.mjs': 8,
});

export function discoverUnitTestFiles(root = process.cwd()) {
  const discovered = [];
  function walk(dir, rel = '') {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || IGNORED_DIRS.has(entry.name)) continue;
      const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath, nextRel);
      } else if (entry.isFile() && TEST_FILE_PATTERN.test(nextRel)) {
        discovered.push(nextRel);
      }
    }
  }
  walk(root);
  discovered.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return discovered;
}

export function parseShardSpec(spec) {
  const match = /^([1-9]\d*)\/([1-9]\d*)$/u.exec(String(spec ?? '').trim());
  if (!match) throw new Error(`Invalid shard specification "${spec}"; expected "<index>/<total>" (e.g. 1/2).`);
  const index = Number(match[1]);
  const total = Number(match[2]);
  if (index > total) throw new Error(`Shard index ${index} exceeds total shards ${total}.`);
  return { index, total };
}

export function partitionTestFiles(files, totalShards, { weights = KNOWN_TEST_WEIGHTS, baseWeights } = {}) {
  if (!Number.isInteger(totalShards) || totalShards < 1) {
    throw new Error(`Invalid total shard count: ${totalShards}`);
  }
  const initialLoads = baseWeights ?? SHARD_BASE_WEIGHTS[totalShards] ?? Array(totalShards).fill(0);
  if (initialLoads.length !== totalShards) {
    throw new Error(`baseWeights length (${initialLoads.length}) must match totalShards (${totalShards}).`);
  }
  const shards = Array.from({ length: totalShards }, (_, idx) => ({
    files: [],
    weight: Number(initialLoads[idx] ?? 0),
  }));

  // Deterministic LPT (Longest Processing Time first) greedy bin-packing.
  const ranked = [...files].sort((a, b) => {
    const wa = weights[a] ?? DEFAULT_TEST_WEIGHT;
    const wb = weights[b] ?? DEFAULT_TEST_WEIGHT;
    if (wb !== wa) return wb - wa;
    return a < b ? -1 : a > b ? 1 : 0;
  });

  for (const file of ranked) {
    let bestIndex = 0;
    for (let i = 1; i < shards.length; i += 1) {
      if (shards[i].weight < shards[bestIndex].weight) bestIndex = i;
    }
    shards[bestIndex].files.push(file);
    shards[bestIndex].weight += weights[file] ?? DEFAULT_TEST_WEIGHT;
  }

  for (const shard of shards) {
    shard.files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  }
  return shards;
}

export function verifyPartition(files, shards) {
  const seen = new Set();
  for (let i = 0; i < shards.length; i += 1) {
    for (const file of shards[i].files) {
      if (seen.has(file)) {
        throw new Error(`Duplicate test file across shards: ${file}`);
      }
      seen.add(file);
    }
  }
  const expected = new Set(files);
  if (seen.size !== expected.size) {
    const missing = files.filter((file) => !seen.has(file));
    throw new Error(`Partition size mismatch: expected ${expected.size}, got ${seen.size}; missing: ${missing.slice(0, 5).join(', ')}`);
  }
  for (const file of expected) {
    if (!seen.has(file)) throw new Error(`Missing test file in partition: ${file}`);
  }
  return { totalFiles: files.length, shardCounts: shards.map((s) => s.files.length), shardWeights: shards.map((s) => s.weight) };
}

function main(argv = process.argv.slice(2)) {
  let shardSpec = null;
  let verifyOnly = false;
  let totalForVerify = 2;
  let shardsExplicit = false;
  let timeoutMs = '120000';

  for (const arg of argv) {
    if (arg.startsWith('--shard=')) shardSpec = arg.slice('--shard='.length);
    else if (arg === '--verify-partition') verifyOnly = true;
    else if (arg.startsWith('--shards=')) {
      const rawShards = arg.slice('--shards='.length);
      if (!/^[1-9]\d*$/u.test(rawShards)) {
        console.error(`Invalid --shards value "${rawShards}"; expected a positive integer.`);
        process.exitCode = 2;
        return;
      }
      totalForVerify = Number(rawShards);
      shardsExplicit = true;
    } else if (arg.startsWith('--test-timeout=')) {
      const rawTimeout = arg.slice('--test-timeout='.length);
      if (!/^[1-9]\d*$/u.test(rawTimeout)) {
        console.error(`Invalid --test-timeout value "${rawTimeout}"; expected a positive integer.`);
        process.exitCode = 2;
        return;
      }
      timeoutMs = rawTimeout;
    } else {
      console.error(`Unknown argument: ${arg}`);
      process.exitCode = 2;
      return;
    }
  }

  if (verifyOnly && shardSpec) {
    console.error('Cannot combine --verify-partition with --shard=.');
    process.exitCode = 2;
    return;
  }
  if (!verifyOnly && shardsExplicit) {
    console.error('--shards= is only valid with --verify-partition.');
    process.exitCode = 2;
    return;
  }

  const allFiles = discoverUnitTestFiles(process.cwd());

  if (verifyOnly) {
    const shards = partitionTestFiles(allFiles, totalForVerify);
    const report = verifyPartition(allFiles, shards);
    console.log(`unit-shard partition ok: ${report.totalFiles} files across ${totalForVerify} shards (counts=${report.shardCounts.join('/')}, weights=${report.shardWeights.join('/')})`);
    return;
  }

  if (!shardSpec) {
    console.error('Usage: node scripts/run-unit-shard.mjs --shard=<index>/<total> | --verify-partition [--shards=2]');
    process.exitCode = 2;
    return;
  }

  const { index, total } = parseShardSpec(shardSpec);
  const shards = partitionTestFiles(allFiles, total);
  verifyPartition(allFiles, shards);
  const selected = shards[index - 1];
  console.log(`Running unit shard ${index}/${total}: ${selected.files.length} files (estimated weight ${selected.weight})`);
  if (selected.files.length === 0) {
    console.log(`Unit shard ${index}/${total} has no test files; skipping node --test.`);
    return;
  }

  const result = spawnSync(process.execPath, ['--test', `--test-timeout=${timeoutMs}`, ...selected.files], {
    stdio: 'inherit',
    cwd: process.cwd(),
  });
  if (result.error) {
    console.error(result.error.message);
    process.exitCode = 1;
    return;
  }
  process.exitCode = result.status ?? 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
