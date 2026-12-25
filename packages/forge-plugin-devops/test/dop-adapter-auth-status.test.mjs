import test from 'node:test';
import assert from 'node:assert/strict';

import { createDopAdapter } from '../src/dop-adapter.mjs';
import { READ_REASONS } from '../src/read.mjs';

const AT = '2026-12-25T12:00:00.000Z';

function makeRunner({ authHandler, listStdout = JSON.stringify([{ code: 'ARD384859', summary: '测试变更' }]) }) {
  const calls = [];
  const authCalls = [];
  return {
    calls,
    authCalls,
    run: async (input) => {
      if (input.args[0] === 'auth') {
        authCalls.push({ args: [...input.args], purpose: input.purpose });
        return authHandler(input, authCalls.length - 1);
      }
      calls.push({ args: [...input.args], purpose: input.purpose });
      return { exitCode: 0, stdout: listStdout, stderr: '', durationMs: 1, timedOut: false, truncated: false };
    },
  };
}

test('issue #1321: dop auth status 退出码 0 但输出 Not authenticated 时仍触发 dop auth login', async () => {
  const runner = makeRunner({
    authHandler: (input) => input.args[1] === 'status'
      ? {
        exitCode: 0,
        stdout: "Not authenticated.\nRun 'dop auth login' (FORGE-IAM session) or 'dop auth login --token <token>'.\n",
        stderr: '',
        durationMs: 1,
        timedOut: false,
      }
      : { exitCode: 0, stdout: 'Logged in', stderr: '', durationMs: 1, timedOut: false },
  });

  const adapter = createDopAdapter({ runner, dopBin: '/opt/corp/dop', now: () => AT });
  const listed = await adapter.listChanges({});

  assert.equal(listed.status, 'succeeded');
  assert.equal(listed.count, 1);
  assert.deepEqual(runner.authCalls.map((call) => call.purpose), ['dop.auth.status', 'dop.auth.login']);
  assert.equal(runner.calls.length, 1);
});

test('issue #1321: dop auth status 退出码 0 且未认证、随后 auth login 失败时返回 AUTH_REQUIRED 且零业务调用', async () => {
  const runner = makeRunner({
    authHandler: (input) => input.args[1] === 'status'
      ? {
        exitCode: 0,
        stdout: 'Not authenticated.\n',
        stderr: '',
        durationMs: 1,
        timedOut: false,
      }
      : {
        exitCode: 4,
        stdout: '',
        stderr: 'iam CLI not found\nError: FORGE-IAM session login failed (iam exit 4)\n',
        durationMs: 1,
        timedOut: false,
      },
  });

  const adapter = createDopAdapter({ runner, dopBin: '/opt/corp/dop', now: () => AT });
  await assert.rejects(adapter.listChanges({}), (error) => {
    assert.equal(error.code, READ_REASONS.NO_READER);
    assert.equal(error.detail.reason, 'AUTH_REQUIRED');
    assert.equal(error.detail.authState, 'not-authenticated');
    assert.equal(error.detail.statusExitCode, 0);
    assert.equal(error.detail.loginExitCode, 4);
    return true;
  });

  assert.deepEqual(runner.authCalls.map((call) => call.purpose), ['dop.auth.status', 'dop.auth.login']);
  assert.equal(runner.calls.length, 0);
});

test('issue #1326: dop auth status 启动失败（exitCode null, .cmd EINVAL）→ COMMAND_FAILED + CLI_SPAWN_FAILED，不误报未登录也不跑 auth login', async () => {
  const winUsers = ['C:', 'Users'].join('\\');
  const deadCmd = `${winUsers}\\demo\\AppData\\Roaming\\npm\\dop.cmd`;
  const runner = makeRunner({
    authHandler: () => ({
      exitCode: null,
      stdout: '',
      stderr: `spawn EINVAL ${deadCmd}`,
      durationMs: 1,
      timedOut: false,
    }),
  });

  const adapter = createDopAdapter({
    runner,
    dopBin: deadCmd,
    platform: 'win32',
    now: () => AT,
  });

  await assert.rejects(adapter.listChanges({}), (error) => {
    assert.equal(error.code, READ_REASONS.COMMAND_FAILED);
    assert.equal(error.detail.spawnFailed, true);
    assert.equal(error.detail.reason, 'CLI_SPAWN_FAILED');
    assert.equal(error.detail.category, 'WRAPPER_SCRIPT');
    assert.equal(error.detail.suffix, '.cmd');
    assert.equal(error.detail.command, 'dop auth status');
    assert.match(error.message, /dop auth status 未启动/u);
    assert.match(error.message, /\.cmd 包装脚本/u);
    assert.doesNotMatch(error.message, /未登录/u);
    assert.doesNotMatch(error.message, /EINVAL/u);
    assert.ok(!error.message.includes(winUsers), '不得泄露本机绝对路径');
    assert.ok(!JSON.stringify(error.detail).includes(winUsers), 'detail 不得泄露本机绝对路径');
    return true;
  });

  assert.deepEqual(runner.authCalls.map((call) => call.purpose), ['dop.auth.status']);
  assert.equal(runner.calls.length, 0);
});

test('issue #1326: dop auth status 原生入口未启动（exitCode null, ENOENT）→ NATIVE_ENTRY 且零 auth login', async () => {
  const runner = makeRunner({
    authHandler: () => ({
      exitCode: null,
      stdout: '',
      stderr: 'spawn ENOENT',
      durationMs: 1,
      timedOut: false,
    }),
  });

  const adapter = createDopAdapter({
    runner,
    dopBin: '/opt/corp/dop',
    platform: 'linux',
    now: () => AT,
  });

  await assert.rejects(adapter.readChange({ changeId: 'ARD384859' }), (error) => {
    assert.equal(error.code, READ_REASONS.COMMAND_FAILED);
    assert.equal(error.detail.spawnFailed, true);
    assert.equal(error.detail.reason, 'CLI_SPAWN_FAILED');
    assert.equal(error.detail.category, 'NATIVE_ENTRY');
    assert.equal(error.detail.command, 'dop auth status');
    assert.doesNotMatch(error.message, /未登录|包装脚本|ENOENT/u);
    return true;
  });

  assert.deepEqual(runner.authCalls.map((call) => call.purpose), ['dop.auth.status']);
  assert.equal(runner.calls.length, 0);
});

test('issue #1326: dop auth status 确认未登录后，dop auth login 启动失败（exitCode null）→ COMMAND_FAILED + CLI_SPAWN_FAILED', async () => {
  const runner = makeRunner({
    authHandler: (input) => input.args[1] === 'status'
      ? { exitCode: 1, stdout: '', stderr: 'Not authenticated', durationMs: 1, timedOut: false }
      : { exitCode: null, stdout: '', stderr: 'CREDENTIAL_UNAVAILABLE', durationMs: 0, timedOut: false },
  });

  const adapter = createDopAdapter({
    runner,
    dopBin: '/opt/corp/dop',
    platform: 'linux',
    now: () => AT,
  });

  await assert.rejects(adapter.listChanges({}), (error) => {
    assert.equal(error.code, READ_REASONS.COMMAND_FAILED);
    assert.equal(error.detail.spawnFailed, true);
    assert.equal(error.detail.reason, 'CLI_SPAWN_FAILED');
    assert.equal(error.detail.command, 'dop auth login');
    assert.doesNotMatch(error.message, /未登录/u);
    return true;
  });

  assert.deepEqual(runner.authCalls.map((call) => call.purpose), ['dop.auth.status', 'dop.auth.login']);
  assert.equal(runner.calls.length, 0);
});

test('issue #1326: updateChange 阶段 auth status 启动失败（exitCode null）→ 直接抛 spawnFailed 且不做回读', async () => {
  const runner = makeRunner({
    authHandler: () => ({ exitCode: null, stdout: '', stderr: 'spawn EINVAL', durationMs: 1, timedOut: false }),
  });

  const adapter = createDopAdapter({
    runner,
    dopBin: 'C:\\tools\\dop.cmd',
    platform: 'win32',
    now: () => AT,
  });

  await assert.rejects(adapter.updateChange({ changeId: 'ARD384859', summary: 'x' }), (error) => {
    assert.equal(error.code, READ_REASONS.COMMAND_FAILED);
    assert.equal(error.detail.spawnFailed, true);
    assert.equal(error.detail.reason, 'CLI_SPAWN_FAILED');
    assert.equal(error.detail.category, 'WRAPPER_SCRIPT');
    return true;
  });

  assert.deepEqual(runner.authCalls.map((call) => call.purpose), ['dop.auth.status']);
  assert.equal(runner.calls.length, 0);
});

test('issue #1326: dop auth status 返回空结果对象时按 MALFORMED_RESULT 拒绝且零 auth login', async () => {
  const runner = makeRunner({
    authHandler: () => null,
  });

  const adapter = createDopAdapter({ runner, dopBin: '/opt/corp/dop', now: () => AT });
  await assert.rejects(adapter.listChanges({}), (error) => {
    assert.equal(error.code, READ_REASONS.MALFORMED_RESULT);
    assert.equal(error.detail.command, 'dop auth status');
    return true;
  });
  assert.deepEqual(runner.authCalls.map((call) => call.purpose), ['dop.auth.status']);
  assert.equal(runner.calls.length, 0);
});
