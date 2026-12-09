/**
 * Gitee 启动自检（issue #754）：固定 argv、不经凭据、结论是数据不是异常。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SELFCHECK_CONTRACT,
  SELFCHECK_REASONS,
  createSelfCheck,
  describeSelfCheck,
} from '../src/selfcheck.mjs';

const AT = 1762400000000;

function runner(outcome) {
  const calls = [];
  const run = async (invocation) => {
    calls.push(invocation);
    return outcome;
  };
  return { run, calls };
}

test('常量：契约版本 1、固定 argv 只有 --version', () => {
  assert.equal(SELFCHECK_CONTRACT, 1);
  const check = createSelfCheck({ run: async () => ({}), now: () => AT });
  assert.deepEqual(check.args, ['--version']);
});

test('ok：只跑 --version，报告带版本输出与耗时', async () => {
  const { run, calls } = runner({ exitCode: 0, stdout: 'gh version 2.40.0\n', stderr: '', durationMs: 9 });
  const check = createSelfCheck({ run, now: () => AT });
  const report = await check.check({ bin: '/opt/gitee/bin/gh', spawnable: true });
  assert.deepEqual(calls, [{ bin: '/opt/gitee/bin/gh', args: ['--version'], purpose: 'selfcheck' }]);
  assert.equal(report.ok, true);
  assert.equal(report.reason, SELFCHECK_REASONS.OK);
  assert.equal(report.output, 'gh version 2.40.0');
  assert.equal(report.exitCode, 0);
  assert.equal(report.at, AT);
});

test('no-entry：没解析出可执行程序时不启动子进程', async () => {
  const { run, calls } = runner({});
  const check = createSelfCheck({ run, now: () => AT });
  const report = await check.check({ bin: null });
  assert.equal(report.reason, SELFCHECK_REASONS.NO_ENTRY);
  assert.equal(report.started, false);
  assert.equal(calls.length, 0, '解析失败不碰子进程');
});

test('not-spawnable：包装脚本直接给确定性原因，不试探', async () => {
  const { run, calls } = runner({});
  const check = createSelfCheck({ run, now: () => AT });
  const report = await check.check({ bin: '/usr/local/bin/gitee', spawnable: false, form: 'shim' });
  assert.equal(report.reason, SELFCHECK_REASONS.NOT_SPAWNABLE);
  assert.equal(report.form, 'shim');
  assert.equal(calls.length, 0);
});

test('timed-out / spawn-failed / nonzero-exit：三码可区分', async () => {
  const mk = (outcome) => createSelfCheck({ run: runner(outcome).run, now: () => AT });
  const timeout = await mk({ exitCode: null, timedOut: true, stderr: '', stdout: '', durationMs: 8000 }).check({ bin: '/opt/gh', spawnable: true });
  assert.equal(timeout.reason, SELFCHECK_REASONS.TIMED_OUT);
  assert.equal(timeout.started, true, '超时说明启动过');

  const failed = await mk({ exitCode: null, timedOut: false, stderr: 'spawn EACCES', stdout: '', durationMs: 0 }).check({ bin: '/opt/gh', spawnable: true });
  assert.equal(failed.reason, SELFCHECK_REASONS.SPAWN_FAILED);
  assert.equal(failed.started, false);

  const nonzero = await mk({ exitCode: 2, timedOut: false, stderr: 'bad flag', stdout: '', durationMs: 4 }).check({ bin: '/opt/gh', spawnable: true });
  assert.equal(nonzero.reason, SELFCHECK_REASONS.NONZERO_EXIT);
  assert.equal(nonzero.started, true);
});

test('describeSelfCheck 只留可判定字段：不带路径与多行 stderr', () => {
  const described = describeSelfCheck({
    ok: false,
    started: true,
    reason: SELFCHECK_REASONS.NONZERO_EXIT,
    exitCode: 1,
    durationMs: 3,
    output: 'first line\nsecond line',
    secret: 'token',
  });
  assert.deepEqual(Object.keys(described).sort(), ['argv', 'contract', 'durationMs', 'exitCode', 'ok', 'output', 'reason', 'started']);
  assert.equal(described.output, 'first line\nsecond line');
  assert.equal('secret' in described, false, '未在契约里的字段不得外泄');
});
