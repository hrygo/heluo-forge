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

for (const platform of ['linux', 'darwin']) {
  test(`${platform} 只抑制空闲休眠，释放旧进程不会影响新绑定`, () => {
    const children = [];
    const errors = [];
    const hold = createKeepAwake({ platform, report: (error) => errors.push(error.code),
      spawnProcess(command, args, options) {
        assert.equal(options.stdio[0], 'pipe');
        if (platform === 'linux') {
          assert.equal(command, '/usr/bin/systemd-inhibit');
          assert.ok(args.includes('--what=idle'));
          assert.equal(args.at(-1), '/bin/cat');
        } else {
          assert.equal(command, '/usr/bin/caffeinate');
          assert.deepEqual(args, ['-i', '-w', String(process.pid)]);
        }
        const child = new EventEmitter();
        child.stdin = new EventEmitter();
        child.stdin.end = () => { child.ended = true; };
        child.kill = () => { child.killed = true; };
        child.unref = () => {};
        children.push(child);
        return child;
      },
    });
    hold(true);
    hold(true);
    assert.equal(children.length, 1);
    hold(false);
    assert.ok(children[0].ended && children[0].killed);
    hold(true);
    children[0].emit('exit', 0);
    assert.deepEqual(errors, []);
    children[1].emit('error', new Error('unavailable'));
    children[1].emit('exit', 1);
    assert.deepEqual(errors, ['POWER_INHIBIT_UNAVAILABLE']);
    hold(false);
  });
}

test('其他平台不启动系统休眠抑制进程', () => {
  createKeepAwake({ platform: 'freebsd', spawnProcess: () => assert.fail('unsupported') })(true);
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
