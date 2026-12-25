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
