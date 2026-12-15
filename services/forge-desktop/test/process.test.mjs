/**
 * Command execution tests of the desktop shell: one shape of result for every
 * outcome, and the executor that lets the installer reach the embedded
 * runtime and nothing else.
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { embeddedExec, embeddedScriptExec, embeddedToolchainExec, MAX_CAPTURE, runCommand } from '../src/process.mjs';

/** A stand-in for child_process.spawn: the test decides what each child does. */
function fakeSpawn(script = () => {}) {
  const calls = [];
  const spawn = (command, args, options) => {
    const child = new EventEmitter();
    child.stdout = Object.assign(new EventEmitter(), { setEncoding() {} });
    child.stderr = Object.assign(new EventEmitter(), { setEncoding() {} });
    child.stdin = { ended: undefined, on() {}, end(input) { this.ended = input; } };
    child.kills = [];
    child.kill = (signal) => {
      child.kills.push(signal);
    };
    calls.push({ command, args, options, child });
    // The caller attaches its listeners after spawn returns.
    queueMicrotask(() => script(child, { command, args, options }));
    return child;
  };
  return { spawn, calls };
}

const prints = (child, { out = '', err = '', code = 0 }) => {
  if (out !== '') child.stdout.emit('data', out);
  if (err !== '') child.stderr.emit('data', err);
  child.emit('close', code);
};

test('a command reports its exit code and what it printed, run without a shell', async () => {
  const { spawn, calls } = fakeSpawn((child) => prints(child, { out: 'installed\n', err: 'warning\n', code: 3 }));
  const env = { PATH: '/usr/bin' };
  const result = await runCommand('/bin/tool', ['--flag', 'a b'], { env, cwd: '/work', input: 'secret\n', timeout: 1_000, spawn });
  assert.deepEqual(result, { code: 3, stdout: 'installed\n', stderr: 'warning\n' });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args, ['--flag', 'a b']);
  assert.equal(calls[0].options.shell, false);
  assert.equal(calls[0].options.env, env);
  assert.equal(calls[0].options.cwd, '/work');
  // Input reaches stdin; a timeout arms nothing as long as the command finishes.
  assert.equal(calls[0].child.stdin.ended, 'secret\n');
  assert.deepEqual(calls[0].child.kills, []);
});

test('a command that cannot start, crashes or is killed still resolves, with a non-zero code', async () => {
  const failing = fakeSpawn((child) => child.emit('error', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' })));
  const failed = await runCommand('/absent', [], { spawn: failing.spawn });
  assert.equal(failed.code, 1);
  assert.match(failed.stderr, /spawn ENOENT/);
  assert.equal(failed.stdout, '');

  const throwing = () => {
    throw new TypeError('The argument "args" must be of type string');
  };
  const thrown = await runCommand('/bin/tool', null, { spawn: throwing });
  assert.equal(thrown.code, 1);
  assert.match(thrown.stderr, /could not be started/);

  // A signal has no exit code: that is not success.
  const signalled = fakeSpawn((child) => child.emit('close', null, 'SIGTERM'));
  assert.equal((await runCommand('/bin/tool', [], { spawn: signalled.spawn })).code, 1);
});

test('a command that outlives its timeout is killed and said so', async () => {
  const { spawn, calls } = fakeSpawn((child) => {
    // It answers a kill by closing, the way a real process does.
    child.kill = (signal) => {
      child.kills.push(signal);
      child.emit('close', null, signal);
    };
  });
  const result = await runCommand('/bin/slow', ['wait'], { timeout: 10, spawn });
  assert.equal(result.code, 1);
  assert.deepEqual(calls[0].child.kills, ['SIGKILL']);
  assert.match(result.stderr, /did not finish within 10 ms and was killed/);
});

test('an aborted command never spawns, including through the embedded executor', async () => {
  const signal = AbortSignal.abort();
  const { spawn, calls } = fakeSpawn((child) => prints(child, { code: 0 }));
  const exec = embeddedExec({ command: '/apps/electron', entry: '/apps/embedded-cli.mjs', spawn });
  const direct = await runCommand('/bin/tool', [], { signal, spawn });
  const embedded = await exec('/apps/electron', ['--version'], { signal });
  assert.equal(calls.length, 0);
  assert.notEqual(direct.code, 0);
  assert.notEqual(embedded.code, 0);
});

test('an aborted embedded verifier terminates the child and waits for close', async () => {
  const { spawn, calls } = fakeSpawn();
  const exec = embeddedExec({ command: '/apps/electron', entry: '/apps/embedded-cli.mjs', spawn });
  const abort = new AbortController();
  let completed = false;
  const pending = exec('/apps/electron', ['--version'], { signal: abort.signal });
  void pending.then(() => { completed = true; });
  const { child } = calls[0];
  abort.abort();
  assert.deepEqual(child.kills, ['SIGKILL']);
  child.emit('error', new Error('child termination notification'));
  child.emit('exit', null, 'SIGKILL');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(completed, false, 'neither error nor exit proves the child pipes closed');
  child.emit('close', null, 'SIGKILL');
  assert.notEqual((await pending).code, 0);
});

test('the embedded executor runs only the embedded runtime, as Node, with the dsh entry first', async () => {
  const { spawn, calls } = fakeSpawn((child) => prints(child, { out: '{}', code: 0 }));
  const base = { PATH: '/app/bin:/usr/bin', HOME: '/profiles/someone' };
  const exec = embeddedExec({ command: '/apps/electron', entry: '/apps/dsh/lib/bin.js', env: base, spawn });

  // Another binary is refused before anything starts.
  const refused = await exec('/usr/bin/dsh', ['--version'], {});
  assert.equal(refused.code, 1);
  assert.equal(calls.length, 0);

  const env = { PATH: '/usr/bin', DSH_HOME: '/profiles/someone/.dsh' };
  await exec('/apps/electron', ['--profile', 'web', '--dump-config'], { timeout: 5_000, input: 'x', env, cwd: '/work' });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args, ['/apps/dsh/lib/bin.js', '--profile', 'web', '--dump-config']);
  assert.equal(calls[0].command, '/apps/electron');
  // The caller's environment wins over the base one; the Node switch is the executor's alone.
  assert.deepEqual(calls[0].options.env, { ...base, ...env, ELECTRON_RUN_AS_NODE: '1' });
  assert.equal(calls[0].options.cwd, '/work');
  assert.equal(calls[0].child.stdin.ended, 'x');
  assert.equal(calls[0].options.shell, false);
  // The base environment object itself is left as it was.
  assert.equal(base.ELECTRON_RUN_AS_NODE, undefined);

  // A step that outlives its deadline is killed, like any other command.
  const { spawn: hanging, calls: hung } = fakeSpawn((child) => {
    child.kill = (signal) => {
      child.kills.push(signal);
      child.emit('close', null, signal);
    };
  });
  const timedOut = await embeddedExec({ command: '/apps/electron', entry: '/apps/dsh/lib/bin.js', spawn: hanging })('/apps/electron', ['plugin', 'add'], { timeout: 10 });
  assert.equal(timedOut.code, 1);
  assert.deepEqual(hung[0].child.kills, ['SIGKILL']);
  assert.match(timedOut.stderr, /did not finish within 10 ms/);

  // Even an inherited switch cannot turn the child into anything else.
  const forced = await exec('/apps/electron', [], { env: { ELECTRON_RUN_AS_NODE: '0' }, spawn });
  assert.equal(forced.code, 0);
  assert.equal(calls[1].options.env.ELECTRON_RUN_AS_NODE, '1');
});

test('the script executor runs the plugin\'s own CLI as Node, with nothing in front of it', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'forge-script-exec-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const profileDir = join(root, 'profiles', 'web');
  const cli = join(profileDir, 'node_modules', '@heluo', 'forge-enterprise-bundle', 'node_modules', '@heluo', 'forge-core-iam', 'bin', 'heluo-forge.mjs');
  mkdirSync(dirname(cli), { recursive: true });
  writeFileSync(cli, 'export {};\n');
  const { spawn, calls } = fakeSpawn((child) => prints(child, { out: 'stored', code: 0 }));
  const exec = embeddedScriptExec({ command: '/apps/electron', profileDir, env: { HOME: '/profiles/someone' }, spawn });

  const result = await exec([cli, 'client-secret', 'set', '--issuer', 'https://idp.corp.example'], { timeout: 5_000, input: 'the secret bytes', env: { HELUO_FORGE_STORE_DIRECTORY: '/store' } });
  assert.deepEqual(result, { code: 0, stdout: 'stored', stderr: '' });
  // The plugin's CLI is the first thing after the binary: no dsh entry, no profile name in front of it.
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, '/apps/electron');
  assert.deepEqual(calls[0].args, [cli, 'client-secret', 'set', '--issuer', 'https://idp.corp.example']);
  assert.deepEqual(calls[0].options.env, { HOME: '/profiles/someone', HELUO_FORGE_STORE_DIRECTORY: '/store', ELECTRON_RUN_AS_NODE: '1' });
  assert.equal(calls[0].child.stdin.ended, 'the secret bytes');
  assert.equal(calls[0].options.shell, false);
});

test('反向：profile 之外的脚本、相对路径、目录与链接都拒绝，且不启动任何进程', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'forge-script-refuse-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const profileDir = join(root, 'profiles', 'web');
  const cli = join(profileDir, 'node_modules', '@heluo', 'forge-enterprise-bundle', 'node_modules', '@heluo', 'forge-core-iam', 'bin', 'heluo-forge.mjs');
  mkdirSync(dirname(cli), { recursive: true });
  writeFileSync(cli, 'export {};\n');
  const outside = join(root, 'outside.mjs');
  writeFileSync(outside, 'export {};\n');
  const { spawn, calls } = fakeSpawn((child) => prints(child, { code: 0 }));
  const exec = embeddedScriptExec({ command: '/apps/electron', profileDir, spawn });

  const refused = [
    [outside, 'client-secret'],
    [join(profileDir, '..', 'outside.mjs'), 'client-secret'],
    ['heluo-forge.mjs', 'client-secret'],
    [profileDir, 'client-secret'],
    [cli + '/..', 'client-secret'],
    [],
    ['client-secret'],
    [123, 'client-secret'],
    undefined,
  ];
  for (const args of refused) {
    const outcome = await exec(args, {});
    assert.equal(outcome.code, 1);
    assert.match(outcome.stderr, /only a script of the profile/u);
  }
  assert.equal(calls.length, 0, 'nothing was started');
  // A link where the script should be leaves the profile's control of what runs: refused like any other.
  try {
    symlinkSync(outside, join(profileDir, 'linked.mjs'));
    const outcome = await exec([join(profileDir, 'linked.mjs'), 'client-secret'], {});
    assert.equal(outcome.code, 1);
    assert.match(outcome.stderr, /only a script of the profile/u);
    assert.equal(calls.length, 0);
  } catch (error) {
    if (error.code !== 'EPERM' && error.code !== 'EACCES') throw error;
  }
});

test('what a command prints is kept up to a limit, the end first', async () => {
  const { spawn } = fakeSpawn((child) => {
    child.stdout.emit('data', 'BEGINNING' + '0'.repeat(400_000));
    child.stdout.emit('data', '1'.repeat(400_000));
    child.stdout.emit('data', '2'.repeat(400_000));
    child.stderr.emit('data', 'z'.repeat(MAX_CAPTURE + 10));
    child.emit('close', 0);
  });
  const result = await runCommand('/bin/chatty', [], { spawn });
  assert.equal(result.code, 0);
  assert.equal(result.stdout.length, MAX_CAPTURE);
  // More than the limit was printed: its beginning is gone, its end is kept.
  assert.equal(result.stdout.includes('BEGINNING'), false);
  assert.equal(result.stdout.endsWith('2'), true);
  assert.equal(result.stderr.length, MAX_CAPTURE);
});

test('the script executor with electronAsNode disabled uses plain node without injecting ELECTRON_RUN_AS_NODE', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'forge-script-plain-node-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const profileDir = join(root, 'profiles', 'heluo-desktop');
  const cli = join(profileDir, 'node_modules', '@heluo', 'forge-enterprise-bundle', 'node_modules', '@heluo', 'forge-core-iam', 'bin', 'heluo-forge.mjs');
  mkdirSync(dirname(cli), { recursive: true });
  writeFileSync(cli, 'export {};\n');
  const { spawn, calls } = fakeSpawn((child) => prints(child, { out: 'ok', code: 0 }));
  const exec = embeddedScriptExec({
    command: '/apps/primary-runtime/node',
    profileDir,
    env: { HOME: '/profiles/someone', ELECTRON_RUN_AS_NODE: '1' },
    electronAsNode: false,
    spawn,
  });

  const result = await exec([cli, 'credential', 'set', '--ref', 'token'], { env: { HELUO_FORGE_STORE_DIRECTORY: '/store' } });
  assert.deepEqual(result, { code: 0, stdout: 'ok', stderr: '' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, '/apps/primary-runtime/node');
  assert.equal(Object.hasOwn(calls[0].options.env, 'ELECTRON_RUN_AS_NODE'), false);
  assert.equal(calls[0].options.env.HELUO_FORGE_STORE_DIRECTORY, '/store');
});

test('the toolchain executor allows only CLI version probes and @cli-tools npm operations without shell or electron-as-node', async () => {
  const { spawn: posixSpawn, calls: posixCalls } = fakeSpawn((child) => prints(child, { out: '"1.2.3"\n', code: 0 }));
  const posixExec = embeddedToolchainExec({ env: { PATH: '/usr/bin' }, platform: 'linux', spawn: posixSpawn });
  const abort = new AbortController();

  const ver = await posixExec('/usr/local/bin/dop', ['--version'], { signal: abort.signal, timeout: 10_000 });
  assert.equal(ver.code, 0);
  const view = await posixExec('npm', ['view', '@cli-tools/iam', 'version', '--json']);
  assert.equal(view.code, 0);
  const upd = await posixExec('npm', ['install', '-g', '@cli-tools/dop@latest']);
  assert.equal(upd.code, 0);
  assert.equal(posixCalls.length, 3);
  for (const call of posixCalls) {
    assert.equal(call.options.shell, false);
    assert.equal(Object.hasOwn(call.options.env, 'ELECTRON_RUN_AS_NODE'), false);
  }
  assert.equal(abort.signal.aborted, false);
  assert.equal(posixCalls[0].command, '/usr/local/bin/dop');
  assert.deepEqual(posixCalls[0].args, ['--version']);

  const { spawn: winSpawn, calls: winCalls } = fakeSpawn((child) => prints(child, { out: '"1.0.0"\n', code: 0 }));
  const winExec = embeddedToolchainExec({ env: { ComSpec: 'C:\\Windows\\System32\\cmd.exe' }, platform: 'win32', spawn: winSpawn });
  assert.equal((await winExec('C:\\Windows\\System32\\cmd.exe', ['/d', '/s', '/c', 'npm view @cli-tools/gh version --json'])).code, 0);
  assert.equal(winCalls.length, 1);

  for (const [execFn, bin, args] of [
    [posixExec, 'npm', ['install', '-g', 'evil-pkg@latest']],
    [posixExec, 'npm', ['view', '@cli-tools/iam', '--registry=https://evil.example']],
    [posixExec, 'bash', ['-lc', 'id']],
    [posixExec, '/usr/bin/dop', ['auth', 'status']],
    [winExec, 'C:\\Windows\\System32\\cmd.exe', ['/d', '/s', '/c', 'npm view @cli-tools/iam version --json && whoami']],
    [winExec, 'powershell.exe', ['-Command', 'id']],
  ]) {
    const refused = await execFn(bin, args);
    assert.equal(refused.code, 1, `should refuse ${bin} ${args.join(' ')}`);
    assert.match(refused.stderr, /permits only CLI version probes/u);
  }
  assert.equal(posixCalls.length, 3);
  assert.equal(winCalls.length, 1);
});
