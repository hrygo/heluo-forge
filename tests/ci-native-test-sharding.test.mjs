import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import test from 'node:test';

const REPORTER = `
export default async function* reporter(source) {
  const files = [];
  let total = null;
  for await (const event of source) {
    if (event.type !== 'test:summary') continue;
    if (event.data.file) files.push(event.data.file);
    else total = event.data.counts;
  }
  yield JSON.stringify({ files, total }) + '\\n';
}
`;

function createRoot(t, count = 6) {
  const root = mkdtempSync(join(tmpdir(), 'ci-native-shards-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'tests'), { recursive: true });
  writeFileSync(join(root, '.reporter.mjs'), REPORTER, 'utf8');
  for (let index = 0; index < count; index += 1) {
    writeFileSync(
      join(root, `tests/sample-${index}.test.mjs`),
      `import test from 'node:test';\ntest('sample ${index}', () => {});\n`,
      'utf8',
    );
  }
  return root;
}

function childEnv() {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_TEST_WORKER_ID;
  return env;
}

function run(root, args = []) {
  const result = spawnSync(process.execPath, [
    '--test', ...args, `--test-reporter=${join(root, '.reporter.mjs')}`,
  ], { cwd: root, env: childEnv(), encoding: 'utf8' });
  if (result.error) throw result.error;
  const line = result.stdout.trim().split('\n').at(-1);
  let report = null;
  try {
    report = JSON.parse(line);
  } catch {
    // Keep the status available for negative cases without a reporter summary.
  }
  return {
    status: result.status,
    report,
    files: report?.files?.map((file) => relative(root, file)).sort() ?? [],
    tests: report?.total?.tests,
    stderr: result.stderr,
  };
}

test('Node native shards cover every discovered test file exactly once with matching full-run counts', (t) => {
  const root = createRoot(t);
  const full = run(root);
  const first = run(root, ['--test-shard=1/2', '--test-timeout=120000']);
  const second = run(root, ['--test-shard=2/2', '--test-timeout=120000']);
  assert.equal(full.status, 0, full.stderr);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(full.files.length, 6);
  assert.deepEqual(first.files.toSorted(), [...new Set([...first.files])].sort());
  assert.deepEqual(second.files.toSorted(), [...new Set([...second.files])].sort());
  assert.equal(first.files.some((file) => second.files.includes(file)), false);
  assert.deepEqual([...first.files, ...second.files].sort(), full.files);
  assert.equal(first.tests + second.tests, full.tests);
  assert.equal(full.tests, 6);
});

test('Node native shards propagate test failures and reject invalid shard arguments', (t) => {
  const root = createRoot(t, 2);
  writeFileSync(
    join(root, 'tests/failure.test.mjs'),
    "import test from 'node:test';\ntest('fails', () => { throw new Error('expected shard failure'); });\n",
    'utf8',
  );
  const first = run(root, ['--test-shard=1/2', '--test-timeout=120000']);
  const second = run(root, ['--test-shard=2/2', '--test-timeout=120000']);
  assert.equal([first.status, second.status].some((status) => status !== 0), true);
  const invalid = spawnSync(process.execPath, ['--test', '--test-shard=3/2'], {
    cwd: root,
    env: childEnv(),
    encoding: 'utf8',
  });
  assert.notEqual(invalid.status, 0);
});
