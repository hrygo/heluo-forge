import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { createKeepAwake } from '../src/keep-awake.mjs';

test('Windows 绑定后请求阻止空闲休眠，重复确认只保留一个请求', () => {
  const calls = [];
  const child = new EventEmitter();
  child.stdin = new EventEmitter();
  child.stdin.end = () => calls.push('closed');
  child.kill = () => { calls.push('killed'); child.emit('exit', 0); };
  child.unref = () => {};
  const hold = createKeepAwake({
    platform: 'win32', systemRoot: 'C:\\Windows',
    report: () => assert.fail('正常释放不报告失败'),
    spawnProcess(command, args, options) { calls.push({ command, args, options }); return child; },
  });
  hold(false);
  hold(true);
  hold(true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.match(calls[0].args.at(-1), /SetThreadExecutionState\(continuous \| systemRequired\)/u);
  hold(false);
  assert.deepEqual(calls.slice(1), ['closed', 'killed']);
});

test('其余平台跳过 Windows 休眠抑制', () => {
  for (const platform of ['darwin', 'linux']) {
    createKeepAwake({ platform, spawnProcess: () => assert.fail('只在 Windows 启用') })(true);
  }
});

test('系统拒绝请求时只报告一次，下一次绑定重新尝试', () => {
  const errors = [];
  const children = [];
  const hold = createKeepAwake({
    platform: 'win32',
    report: (error) => errors.push(error.code),
    spawnProcess() {
      const child = new EventEmitter();
      child.unref = () => {};
      children.push(child);
      return child;
    },
  });
  hold(true);
  children[0].emit('error', Error('test refusal'));
  children[0].emit('exit', 1);
  hold(true);
  assert.equal(children.length, 1);
  assert.deepEqual(errors, ['POWER_INHIBIT_UNAVAILABLE']);
  hold(false);
  hold(true);
  assert.equal(children.length, 2);
});
