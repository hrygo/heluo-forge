import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import test from 'node:test';

import { runCoremailRuntimePreflight } from '../src/coremail-runtime.mjs';

const nodeEntry = process.execPath;

test('Desktop Coremail preflight runs the selected Node and reads the SQLite version', async () => {
  const result = await runCoremailRuntimePreflight({
    nodeEntry,
    spawn(command, args, options) {
      assert.equal(command, nodeEntry);
      assert.equal(options.shell, false);
      assert.equal(options.env.NODE_OPTIONS, undefined);
      return spawn(command, args, options);
    },
  });
  assert.equal(result.status, 'passed');
  assert.equal(result.node, process.versions.node);
  const { DatabaseSync } = await import('node:sqlite');
  const database = new DatabaseSync(':memory:');
  try {
    assert.equal(result.sqlite, database.prepare('SELECT sqlite_version() AS version').get().version);
  } finally {
    database.close();
  }
});

test('Desktop Coremail preflight reports when SQLite is disabled in the selected Node', async () => {
  const result = await runCoremailRuntimePreflight({
    nodeEntry,
    spawn: (command, args, options) => spawn(command, ['--no-experimental-sqlite', ...args], options),
  });
  assert.deepEqual(result, { status: 'failed', reason: 'SQLITE_UNAVAILABLE' });
});

test('Desktop Coremail preflight rejects an out-of-range version field', async () => {
  const result = await runCoremailRuntimePreflight({
    nodeEntry,
    spawn: (command, _args, options) => spawn(command, [
      '-e', 'process.stdout.write(JSON.stringify({ node: "24.12345.0", sqlite: "3.53.4" }));',
    ], options),
  });
  assert.deepEqual(result, { status: 'failed', reason: 'RUNTIME_PROBE_FAILED' });
});

test('Desktop Coremail preflight returns a controlled error for a Node that cannot start', async () => {
  assert.deepEqual(await runCoremailRuntimePreflight({ nodeEntry: join(nodeEntry, 'missing-node') }),
    { status: 'failed', reason: 'RUNTIME_START_FAILED' });
  assert.deepEqual(await runCoremailRuntimePreflight({ nodeEntry: 'node' }),
    { status: 'failed', reason: 'RUNTIME_PATH_INVALID' });
});

test('Desktop Coremail preflight does not start a process for a pre-aborted signal', async () => {
  assert.equal(await runCoremailRuntimePreflight({
    nodeEntry,
    signal: AbortSignal.abort(),
    spawn() { assert.fail('pre-aborted signal must never start Node'); },
  }), null);
});

test('Desktop Coremail preflight waits for the killed child to close on cancellation', async (t) => {
  const controller = new AbortController();
  let closed = false;
  const result = await runCoremailRuntimePreflight({
    nodeEntry,
    signal: controller.signal,
    timeout: 5_000,
    spawn(command, _args, options) {
      const child = spawn(command, ['-e', 'process.stdout.write("ready"); setInterval(() => {}, 1000);'], options);
      t.after(() => { if (!closed) child.kill('SIGKILL'); });
      child.stdout.once('data', () => controller.abort());
      child.once('close', () => { closed = true; });
      return child;
    },
  });
  assert.equal(result, null);
  assert.equal(closed, true);
});

test('Desktop Coremail preflight times out and reaps a blocked Node child', async (t) => {
  let closed = false;
  const result = await runCoremailRuntimePreflight({
    nodeEntry,
    timeout: 300,
    spawn(command, _args, options) {
      const child = spawn(command, ['-e', 'setInterval(() => {}, 1000);'], options);
      t.after(() => { if (!closed) child.kill('SIGKILL'); });
      child.once('close', () => { closed = true; });
      return child;
    },
  });
  assert.deepEqual(result, { status: 'failed', reason: 'RUNTIME_TIMEOUT' });
  assert.equal(closed, true);
});

test('Desktop Coremail preflight bounds unexpected output and reaps the child without returning the output', async (t) => {
  let closed = false;
  const result = await runCoremailRuntimePreflight({
    nodeEntry,
    timeout: 5_000,
    spawn(command, _args, options) {
      const child = spawn(command, [
        '-e', 'process.stdout.write("fixture".repeat(1024)); setInterval(() => {}, 1000);',
      ], options);
      t.after(() => { if (!closed) child.kill('SIGKILL'); });
      child.once('close', () => { closed = true; });
      return child;
    },
  });
  assert.deepEqual(result, { status: 'failed', reason: 'RUNTIME_PROBE_FAILED' });
  assert.equal(closed, true);
});
