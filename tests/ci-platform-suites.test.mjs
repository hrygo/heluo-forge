import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const root = new URL('../', import.meta.url);
const runner = new URL('scripts/run-ci-platform.mjs', root);
const credentialTest = 'packages/forge-core-credentials-keychain/test/';
const hostDefault = 'Host and reader use the platform default with a sibling key directory';

function temp(t) {
  const directory = mkdtempSync(join(tmpdir(), 'forge-ci-platform-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function run(entry, ...args) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, [entry, ...args], { encoding: 'utf8', env, timeout: 30_000 });
}

function exerciseHarness(t, cases, tests) {
  const directory = temp(t);
  const fixture = join(directory, 'cases.test.mjs');
  const entry = join(directory, 'run.mjs');
  writeFileSync(fixture, `import test from 'node:test';\n${tests}`);
  writeFileSync(entry, `import { runNamedTests } from ${JSON.stringify(runner.href)};
    if (!await runNamedTests([{ file: ${JSON.stringify(fixture)}, cases: ${JSON.stringify(cases)} }])) process.exitCode = 1;`);
  return run(entry);
}

test('platform selection runs exact names in the Node harness', (t) => {
  const result = exerciseHarness(t, ['named case (a+b)?'], `
    test('named case (a+b)?', () => {});
    test('named case aab', () => { throw new Error('regex lookalike was selected'); });
    test('prefix named case (a+b)?', () => { throw new Error('substring was selected'); });
  `);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /PASS .*named case \(a\+b\)\?/);
  assert.match(result.stdout, /1 passed, 0 capability skips, 0 failed/);
});

test('platform selection fails for a missing name even when another case executes', (t) => {
  const result = exerciseHarness(t, ['present case', 'renamed case'], `
    test('present case', () => {});
    test('another case', () => { throw new Error('unselected case executed'); });
  `);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /PASS .*present case/);
  assert.match(result.stderr, /FAIL .*renamed case.*did not execute/);
  assert.doesNotMatch(result.stderr, /unselected case executed/);
});

test('platform selection fails when the Node harness matches zero cases', (t) => {
  const result = exerciseHarness(t, ['missing case'], `test('unselected case', () => {});`);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /FAIL .*missing case.*did not execute/);
  assert.match(result.stdout, /0 passed, 0 capability skips, 1 failed/);
});

test('the platform harness reports the cause when the test file cannot load', (t) => {
  const result = exerciseHarness(t, ['unavailable case'], `
    import './synthetic-missing-dependency.mjs';
    test('unavailable case', () => {});
  `);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /ERR_MODULE_NOT_FOUND/);
  assert.match(result.stderr, /synthetic-missing-dependency\.mjs/);
  assert.match(result.stderr, /FAIL .*unavailable case.*did not execute/);
});

test('only exact case-specific capability skip reasons are accepted', (t) => {
  const result = exerciseHarness(t, [
    { name: 'optional socket', skipReasons: ['IPv6 unavailable'] },
    { name: 'optional but misconfigured', skipReasons: ['IPv6 unavailable'] },
    'required socket',
    'required bare skip',
    'unfinished assertion',
  ], `
    test('optional socket', (t) => t.skip('IPv6 unavailable'));
    test('optional but misconfigured', (t) => t.skip('IPv6 probe timed out'));
    test('required socket', (t) => t.skip('IPv6 unavailable'));
    test('required bare skip', { skip: true }, () => {});
    test('unfinished assertion', { todo: true }, () => {});
  `);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /SKIP .*optional socket.*IPv6 unavailable/);
  assert.match(result.stdout, /0 passed, 1 capability skips, 4 failed/);
  assert.match(result.stderr, /FAIL .*optional but misconfigured.*IPv6 probe timed out/);
  assert.match(result.stderr, /FAIL .*required socket.*IPv6 unavailable/);
  assert.match(result.stderr, /FAIL .*required bare skip.*unexpected skip/);
  assert.match(result.stderr, /FAIL .*unfinished assertion.*TODO/);
});

test('the platform entry rejects an incompatible OS before running cases', () => {
  const suite = process.platform === 'win32' ? 'linux-x64' : 'windows-x64';
  const result = run(join(import.meta.dirname, '../scripts/run-ci-platform.mjs'), '--suite', suite);
  assert.equal(result.status, 1);
  assert.match(result.stderr, new RegExp(`\\b${suite} requires `));
  assert.doesNotMatch(result.stdout, /PASS |SKIP |npm/);
});

test('the platform entry no longer offers a Windows ARM64 suite', () => {
  const result = run(join(import.meta.dirname, '../scripts/run-ci-platform.mjs'), '--suite', 'windows-arm64');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Platform suite failed: usage: node scripts\/run-ci-platform\.mjs --suite </u);
  assert.doesNotMatch(result.stderr, /windows-arm64/u);
});

function fixtureCheckout(t, version = process.versions.node) {
  const directory = temp(t);
  for (const path of [
    'scripts/run-ci-platform.mjs',
    'scripts/lib/bundle-rules.mjs',
    'scripts/lib/doc-rules.mjs',
    'scripts/lib/forge-dependency-rules.mjs',
    'scripts/lib/peer-rules.mjs',
    'scripts/lib/skill-format.mjs',
    'scripts/link-workspace.mjs',
  ]) {
    const target = join(directory, path);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(new URL(path, root), target);
  }
  writeFileSync(join(directory, '.node-version'), version);
  return directory;
}

function localCase() {
  const cases = {
    'linux/x64': ['linux-x64', credentialTest + 'default-store-directory.test.mjs', hostDefault],
    'linux/arm64': ['linux-arm64', credentialTest + 'sqlite-concurrent-init.test.mjs', 'two processes safely write during the first initialization'],
    'darwin/arm64': ['macos-arm64', credentialTest + 'default-store-directory.test.mjs', hostDefault],
    'win32/x64': ['windows-x64', credentialTest + 'default-store-directory.test.mjs', hostDefault],
  };
  return cases[`${process.platform}/${process.arch}`];
}

test('the platform entry rejects Node different from the checkout pin', { skip: !localCase() }, (t) => {
  const [suite] = localCase();
  const checkout = fixtureCheckout(t, '0.0.0');
  const result = run(join(checkout, 'scripts/run-ci-platform.mjs'), '--suite', suite);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /requires Node v0\.0\.0, found v/);
  assert.doesNotMatch(result.stdout, /PASS |SKIP |npm/);
});

test('an assertion failure in a selected platform case makes the entry fail', { skip: !localCase() }, (t) => {
  const [suite, file, name] = localCase();
  const checkout = fixtureCheckout(t);
  const fixture = join(checkout, file);
  mkdirSync(dirname(fixture), { recursive: true });
  writeFileSync(fixture, `import test from 'node:test';
    test(${JSON.stringify(name)}, () => { throw new Error('synthetic platform assertion failure'); });`);
  const result = run(join(checkout, 'scripts/run-ci-platform.mjs'), '--suite', suite);
  assert.equal(result.status, 1);
  assert.ok(result.stderr.includes(` :: ${name}`), result.stderr);
  assert.match(result.stderr, /synthetic platform assertion failure/);
});
