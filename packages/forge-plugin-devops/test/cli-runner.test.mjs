/**
 * T1 子进程出口（§5.5）：唯一出口、有界、可注入。
 *
 * 一半用例用假 `execFile` 断言 argv/选项/归一化，另一半用真实子进程跑通端到端
 * （成功、非零退出、超时），确认"注入可测"没有把真实路径漏掉。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createCliRunner, DEFAULT_MAX_OUTPUT_BYTES, ENV_ALLOWLIST } from '../src/cli-runner.mjs';

const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOP_BIN = '/secret/bin/dop';

/** 回调式假 execFile：记录一次调用，按脚本回放结果。 */
function fakeExecFile(handler) {
  const calls = [];
  const execFile = (bin, args, options, callback) => {
    calls.push({ bin, args: [...args], options });
    handler({ bin, args, options }, callback);
    return { pid: 4242 };
  };
  return { execFile, calls };
}

test('成功调用返回五字段，且 argv 与程序名分开传（不拼串）', async () => {
  const { execFile, calls } = fakeExecFile((_call, callback) => {
    callback(null, '{"ok":true}', '');
  });
  const runner = createCliRunner({ execFile, env: { GH_HOST: 'corp.example' } });
  const result = await runner.run({
    bin: DOP_BIN,
    args: ['change', 'view', 'ARD123456', '--json'],
    purpose: '读取变更',
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].bin, DOP_BIN);
  assert.deepEqual(calls[0].args, ['change', 'view', 'ARD123456', '--json']);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, '{"ok":true}');
  assert.equal(result.stderr, '');
  assert.equal(result.timedOut, false);
  assert.equal(result.truncated, false);
  assert.equal(typeof result.durationMs, 'number');
  assert.ok(result.durationMs >= 0);
});

test('带空格的参数仍是单个 argv 元素（没有 shell 展开）', async () => {
  const { execFile, calls } = fakeExecFile((_call, callback) => callback(null, '', ''));
  const runner = createCliRunner({ execFile });
  await runner.run({ bin: 'gh', args: ['issue', 'create', '--title', '门禁 回读 $HOME `id`'] });
  assert.deepEqual(calls[0].args, ['issue', 'create', '--title', '门禁 回读 $HOME `id`']);
});

test('执行选项固定：shell:false、超时、输出上限、utf8、无窗口', async () => {
  const { execFile, calls } = fakeExecFile((_call, callback) => callback(null, '', ''));
  const runner = createCliRunner({ execFile, timeoutMs: 5_000, maxOutputBytes: 4096, env: { GH_HOST: 'corp.example' } });
  await runner.run({ bin: 'gh', args: ['repo', 'view', 'acme/demo'] });

  const options = calls[0].options;
  assert.equal(options.shell, false, '不允许经过 shell');
  assert.equal(options.timeout, 5_000);
  assert.equal(options.maxBuffer, 4096);
  assert.equal(options.encoding, 'utf8');
  assert.equal(options.windowsHide, true);
  assert.equal(options.env.GH_HOST, 'corp.example', 'env 覆盖项进入子进程环境');
  assert.equal(typeof options.env.PATH, 'string', '覆盖项叠加在进程环境之上，不整体替换');
});

test('非零退出：exitCode 取数值并保留 stderr（失败是数据不是异常）', async () => {
  const { execFile } = fakeExecFile((_call, callback) => {
    const error = Object.assign(new Error('命令失败'), { code: 2, exitCode: 2 });
    callback(error, '', 'boom');
  });
  const runner = createCliRunner({ execFile });
  const result = await runner.run({ bin: DOP_BIN, args: ['change', 'view', 'ARD000000', '--json'] });
  assert.equal(result.exitCode, 2);
  assert.equal(result.stderr, 'boom');
  assert.equal(result.timedOut, false);
});

test('超时（killed + 无退出码）归一化为 timedOut', async () => {
  const { execFile } = fakeExecFile((_call, callback) => {
    const error = Object.assign(new Error('killed'), { killed: true, code: null, signal: 'SIGTERM' });
    callback(error, '', '');
  });
  const runner = createCliRunner({ execFile, timeoutMs: 1_000 });
  const result = await runner.run({ bin: 'gh', args: ['repo', 'list'] });
  assert.equal(result.timedOut, true);
  assert.equal(result.exitCode, null);
});

test('ETIMEDOUT 与显式 timedOut 标记同样识别为超时', async () => {
  const byCode = fakeExecFile((_call, callback) => {
    callback(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }), '', '');
  });
  const first = await createCliRunner({ execFile: byCode.execFile }).run({ bin: 'gh', args: [] });
  assert.equal(first.timedOut, true);

  const byFlag = fakeExecFile((_call, callback) => {
    callback(Object.assign(new Error('timeout'), { timedOut: true }), '', '');
  });
  const second = await createCliRunner({ execFile: byFlag.execFile }).run({ bin: 'gh', args: [] });
  assert.equal(second.timedOut, true);
  assert.equal(second.exitCode, null);
});

test('起不来（ENOENT）不吞原因：exitCode null 且 stderr 带消息', async () => {
  const { execFile } = fakeExecFile((_call, callback) => {
    callback(Object.assign(new Error('spawn dop ENOENT'), { code: 'ENOENT' }), '', '');
  });
  const runner = createCliRunner({ execFile });
  const result = await runner.run({ bin: DOP_BIN, args: ['change', 'view', 'ARD123456', '--json'] });
  assert.equal(result.exitCode, null);
  assert.equal(result.stderr, 'spawn dop ENOENT');
  assert.equal(result.timedOut, false);
});

test('输出上限：超限被截断且 truncated 可见（不静默当作完整输出）', async () => {
  const { execFile } = fakeExecFile((_call, callback) => callback(null, 'EXAMPLE-OUTPUT-0001', ''));
  const runner = createCliRunner({ execFile, maxOutputBytes: 8 });
  const result = await runner.run({ bin: 'gh', args: ['issue', 'list'] });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, 'EXAMPLE-');
  assert.equal(result.truncated, true);
});

test('多字节输出按字节截断不抛异常', async () => {
  const { execFile } = fakeExecFile((_call, callback) => callback(null, '中文', ''));
  const runner = createCliRunner({ execFile, maxOutputBytes: 4 });
  const result = await runner.run({ bin: 'gh', args: [] });
  assert.equal(result.truncated, true);
  assert.ok(result.stdout.startsWith('中'));
});

test('Promise 形态的注入同样可用（测试与装配都能换成异步实现）', async () => {
  const execFile = async (bin, args) => ({ exitCode: 0, stdout: `${bin}:${args.length}`, stderr: '' });
  const runner = createCliRunner({ execFile });
  const result = await runner.run({ bin: 'gh', args: ['a', 'b'] });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, 'gh:2');
  assert.equal(result.timedOut, false);
});

test('允许多余字段一律拒绝：没有通用命令字符串通道', async () => {
  const { execFile, calls } = fakeExecFile((_call, callback) => callback(null, '', ''));
  const runner = createCliRunner({ execFile });
  for (const bad of [
    { bin: 'sh', args: ['-c', 'gh repo list'], command: 'gh repo list' },
    { bin: 'gh', args: [], shell: true },
    { bin: 'gh', args: [], timeout: 1 },
  ]) {
    await assert.rejects(() => runner.run(bad), TypeError);
  }
  assert.equal(calls.length, 0, '非法调用零下游调用');
});

test('入参形状错误一律 TypeError', async () => {
  const { execFile } = fakeExecFile((_call, callback) => callback(null, '', ''));
  const runner = createCliRunner({ execFile });
  for (const bad of [
    'gh repo list',
    null,
    {},
    { bin: '' },
    { bin: '   ' },
    { bin: 'gh', args: 'repo list' },
    { bin: 'gh', args: [1] },
    { bin: 'gh', args: ['a\0b'] },
    { bin: 'gh', args: [], purpose: 42 },
  ]) {
    await assert.rejects(() => runner.run(bad), TypeError, `应拒绝：${JSON.stringify(bad)}`);
  }
});

test('装配期校验：注入非函数、超时与上限非正整数都直接报错', () => {
  assert.throws(() => createCliRunner({ execFile: 'execFile' }), TypeError);
  assert.throws(() => createCliRunner({ timeoutMs: 0 }), TypeError);
  assert.throws(() => createCliRunner({ timeoutMs: 1.5 }), TypeError);
  assert.throws(() => createCliRunner({ maxOutputBytes: 0 }), TypeError);
  assert.throws(() => createCliRunner({ env: { GH_HOST: 1 } }), TypeError);
  const ok = createCliRunner({ env: { GH_HOST: undefined } });
  assert.deepEqual(Object.keys(ok), ['run'], 'runner 只暴露 run，没有别的出口');
});

test('并发调用互不干扰', async () => {
  const execFile = (bin, _args, _options, callback) => {
    const delay = bin === 'slow' ? 15 : 1;
    setTimeout(() => callback(null, `out:${bin}`, ''), delay);
  };
  const runner = createCliRunner({ execFile });
  const [slow, fast] = await Promise.all([
    runner.run({ bin: 'slow', args: [] }),
    runner.run({ bin: 'fast', args: [] }),
  ]);
  assert.equal(slow.stdout, 'out:slow');
  assert.equal(fast.stdout, 'out:fast');
});

test('默认上限就是 1 MiB（有界默认值）', () => {
  assert.equal(DEFAULT_MAX_OUTPUT_BYTES, 1_048_576);
});

test('端到端：真实子进程的成功、非零退出与超时三种终态', async () => {
  const runner = createCliRunner({ timeoutMs: 10_000, maxOutputBytes: 64 * 1024 });

  const ok = await runner.run({
    bin: process.execPath,
    args: ['-e', 'process.stdout.write("ready")'],
    purpose: 'e2e-success',
  });
  assert.equal(ok.exitCode, 0, `成功路径应 exit 0，stderr=${ok.stderr}`);
  assert.equal(ok.stdout, 'ready');
  assert.equal(ok.timedOut, false);

  const failed = await runner.run({
    bin: process.execPath,
    args: ['-e', 'process.stderr.write("bad input"); process.exit(3)'],
    purpose: 'e2e-failure',
  });
  assert.equal(failed.exitCode, 3, `非零退出应原样给出，实际 ${failed.exitCode}`);
  assert.equal(failed.stderr, 'bad input');
  assert.equal(failed.timedOut, false);

  const slowRunner = createCliRunner({ timeoutMs: 150 });
  const timedOut = await slowRunner.run({
    bin: process.execPath,
    args: ['-e', 'setTimeout(() => {}, 5000)'],
    purpose: 'e2e-timeout',
  });
  assert.equal(timedOut.timedOut, true, '超时必须在终态可见');
  assert.equal(timedOut.exitCode, null);
});

test('本模块源码委托企业底座共享受控 execFile 内核（无 shell 拼串、无同步 exec、无第二出口）', () => {
  const text = readFileSync(path.join(PKG_ROOT, 'src', 'cli-runner.mjs'), 'utf8');
  assert.ok(!/shell\s*:\s*true/.test(text));
  assert.ok(!/execSync\s*\(/.test(text));
  assert.ok(!/\bspawn\s*\(/.test(text));
  assert.ok(!/['"`]sh['"`]\s*,\s*['"`]-c['"`]/.test(text));
  assert.ok(text.includes("'@heluo/forge-enterprise-bundle/cli-runner'"));
  assert.equal((text.match(/\bexecuteControlledCli\s*\(/g) ?? []).length, 1);
  assert.equal((text.match(/\bexecFile\s*\(/g) ?? []).length, 0);
});

test('ENV_ALLOWLIST 剥离 DEEPSEEK_API_KEY 与 GITEE_TOKEN 等无关环境变量，并放行 HELUO_FORGE_IAM_URL、HELUO_FORGE_BIN 与 HELUO_IAM_DESKTOP', async () => {
  const { execFile, calls } = fakeExecFile((_call, callback) => callback(null, '', ''));
  const iamUrl = ['http', '://127.0.0.1:30810'].join('');
  const forgeBin = '/opt/heluo/bin/heluo-forge';
  const runner = createCliRunner({
    execFile,
    processEnv: {
      PATH: '/usr/bin',
      HELUO_FORGE_IAM_URL: iamUrl,
      HELUO_FORGE_BIN: forgeBin,
      HELUO_IAM_DESKTOP: '1',
      DEVOPS_API_KEY: 'dop-env-token',
      DEEPSEEK_API_KEY: 'ds-secret-must-not-leak',
      GITEE_TOKEN: 'gitee-secret-must-not-leak',
      RANDOM_SECRET: 'other-secret',
    },
  });
  await runner.run({ bin: DOP_BIN, args: ['change', 'view', 'ARD1', '--json'] });

  const passedEnv = calls[0].options.env;
  assert.ok(ENV_ALLOWLIST.includes('DEVOPS_API_KEY'));
  assert.ok(ENV_ALLOWLIST.includes('HELUO_FORGE_IAM_URL'));
  assert.ok(ENV_ALLOWLIST.includes('HELUO_FORGE_BIN'));
  assert.ok(ENV_ALLOWLIST.includes('HELUO_IAM_DESKTOP'));
  assert.equal(passedEnv.PATH, '/usr/bin');
  assert.equal(passedEnv.HELUO_FORGE_IAM_URL, iamUrl);
  assert.equal(passedEnv.HELUO_FORGE_BIN, forgeBin);
  assert.equal(passedEnv.HELUO_IAM_DESKTOP, '1');
  assert.equal(passedEnv.DEVOPS_API_KEY, 'dop-env-token');
  assert.equal(passedEnv.DEEPSEEK_API_KEY, undefined);
  assert.equal(passedEnv.GITEE_TOKEN, undefined);
  assert.equal(passedEnv.RANDOM_SECRET, undefined);
});

test('resolveChildEnv 返回 OWNER_MISMATCH 或抛错时 fail closed 且零子进程 spawn', async () => {
  const { execFile: execA, calls: callsA } = fakeExecFile((_call, callback) => callback(null, 'should-not-run', ''));
  const runnerA = createCliRunner({
    execFile: execA,
    resolveChildEnv: async () => ({ ok: false, code: 'OWNER_MISMATCH', message: 'owner mismatch' }),
  });
  const resA = await runnerA.run({ bin: DOP_BIN, args: ['change', 'view', 'ARD1'] });
  assert.equal(callsA.length, 0, 'fail closed 时绝不触发 execFile');
  assert.equal(resA.exitCode, null);
  assert.equal(resA.stderr, 'owner mismatch');

  const { execFile: execB, calls: callsB } = fakeExecFile((_call, callback) => callback(null, 'should-not-run', ''));
  const runnerB = createCliRunner({
    execFile: execB,
    resolveChildEnv: async () => {
      throw new Error('OWNER_MISMATCH');
    },
  });
  const resB = await runnerB.run({ bin: DOP_BIN, args: ['change', 'view', 'ARD1'] });
  assert.equal(callsB.length, 0, 'resolveChildEnv 抛错时绝不触发 execFile');
  assert.equal(resB.exitCode, null);
  assert.equal(resB.stderr, 'OWNER_MISMATCH');
});

test('子进程输出里的代理内嵌凭据被脱敏', async () => {
  // 内嵌凭据的地址用拼接构造：扫描器会把 `scheme://user:pass@host` 字面量当凭据/邮箱。
  const proxy = `http://${['svc-user', 'svc-pass'].join(':')}@proxy.corp.example:3128`;
  const execFile = (_bin, _args, _options, callback) => {
    callback(new Error('exit 1'), '', `proxy ${proxy} refused`);
  };
  const runner = createCliRunner({ execFile, processEnv: {} });
  const result = await runner.run({ bin: 'dop', args: ['change', 'view', 'ARD1', '--json'] });
  assert.match(result.stderr, /http:\/\/\*\*\*@proxy\.corp\.example/);
  assert.equal(result.stderr.includes('svc-user'), false);
  assert.equal(result.stderr.includes('svc-pass'), false);
});

test('子进程回显注入的 DEVOPS_API_KEY 时出口逐字脱敏（回调路径）', async () => {
  const token = 'synthetic-devops-token-alpha-0001';
  const { execFile } = fakeExecFile((_call, callback) => {
    callback(null, `key=${token}`, `failed with ${token}`);
  });
  const runner = createCliRunner({
    execFile,
    processEnv: { PATH: '/usr/bin', DEVOPS_API_KEY: token },
  });
  const result = await runner.run({ bin: DOP_BIN, args: ['change', 'view', 'ARD1', '--json'] });
  assert.equal(result.stdout, 'key=***');
  assert.equal(result.stderr, 'failed with ***');
  assert.equal(result.stdout.includes(token), false);
  assert.equal(result.stderr.includes(token), false);
});

test('多来源注入的凭据全部收集且长串优先替换（不漏出长串后缀）', async () => {
  const shortToken = 'synthetic-short-token';
  const longToken = 'synthetic-short-token-and-more-suffix';
  const { execFile, calls } = fakeExecFile((_call, callback) => {
    callback(null, `long=${longToken} short=${shortToken}`, '');
  });
  const runner = createCliRunner({
    execFile,
    processEnv: { PATH: '/usr/bin', DEVOPS_API_KEY: shortToken },
    env: { DEVOPS_API_KEY: longToken },
  });
  const result = await runner.run({ bin: DOP_BIN, args: ['change', 'view', 'ARD1', '--json'] });
  assert.equal(calls[0].options.env.DEVOPS_API_KEY, longToken, '静态覆盖项是实际注入值');
  assert.equal(result.stdout, 'long=*** short=***');
});

test('resolveChildEnv 注入的托管凭据回显时同样在出口脱敏', async () => {
  const managedToken = 'synthetic-managed-token-beta-0002';
  const { execFile, calls } = fakeExecFile((_call, callback) => {
    callback(null, `managed=${managedToken}`, `echo ${managedToken}`);
  });
  const runner = createCliRunner({
    execFile,
    processEnv: { PATH: '/usr/bin' },
    resolveChildEnv: async () => ({ DEVOPS_API_KEY: managedToken }),
  });
  const result = await runner.run({ bin: DOP_BIN, args: ['change', 'view', 'ARD1', '--json'] });
  assert.equal(calls[0].options.env.DEVOPS_API_KEY, managedToken, '托管凭据确实注入子进程');
  assert.equal(result.stdout, 'managed=***');
  assert.equal(result.stderr, 'echo ***');
});

test('Promise 路径的 stdout/stderr 同样脱敏（含字符串结果形态）', async () => {
  const token = 'synthetic-devops-token-gamma-0003';
  const objectRunner = createCliRunner({
    execFile: async () => ({ exitCode: 0, stdout: `out ${token}`, stderr: `err ${token}` }),
    processEnv: { PATH: '/usr/bin', DEVOPS_API_KEY: token },
  });
  const objectResult = await objectRunner.run({ bin: 'dop', args: [] });
  assert.equal(objectResult.stdout, 'out ***');
  assert.equal(objectResult.stderr, 'err ***');

  const stringRunner = createCliRunner({
    execFile: async () => `out ${token}`,
    processEnv: { PATH: '/usr/bin', DEVOPS_API_KEY: token },
  });
  const stringResult = await stringRunner.run({ bin: 'dop', args: [] });
  assert.equal(stringResult.stdout, 'out ***');
});

test('resolveChildEnv 抛错且错误信息含已注入凭据时 stderr 同样脱敏', async () => {
  const token = 'synthetic-devops-token-epsilon-0005';
  const runner = createCliRunner({
    execFile: () => { throw new Error('不应启动子进程'); },
    processEnv: { PATH: '/usr/bin', DEVOPS_API_KEY: token },
    resolveChildEnv: async () => { throw new Error(`托管解析失败 key=${token}`); },
  });
  const result = await runner.run({ bin: DOP_BIN, args: [] });
  assert.equal(result.exitCode, null);
  assert.equal(result.stderr, '托管解析失败 key=***');
  assert.equal(result.stderr.includes(token), false);
});

test('resolveChildEnv 抛错携带新解析凭据时同样脱敏（含错误对象字段与 cause 链）', async () => {
  const knownToken = 'synthetic-devops-token-kappa-0010';
  const freshToken = 'synthetic-managed-token-lambda-0011';
  const causeToken = 'synthetic-cause-token-mu-0012';
  const runner = createCliRunner({
    execFile: () => { throw new Error('不应启动子进程'); },
    processEnv: { PATH: '/usr/bin', DEVOPS_API_KEY: knownToken },
    resolveChildEnv: async () => {
      const err = new Error(`托管解析失败 known=${knownToken} fresh=${freshToken} cause=${causeToken}`, {
        cause: Object.assign(new Error(`上游回显 ${causeToken}`), {
          DEVOPS_API_KEY: causeToken,
          headers: { 'x-devops-key': causeToken },
        }),
      });
      err.DEVOPS_API_KEY = freshToken;
      err.headers = { authorization: `Bearer ${freshToken}` };
      throw err;
    },
  });
  const result = await runner.run({ bin: DOP_BIN, args: [] });
  assert.equal(result.exitCode, null);
  assert.equal(result.stderr, '托管解析失败 known=*** fresh=*** cause=***');
  assert.equal(result.stderr.includes(knownToken), false);
  assert.equal(result.stderr.includes(freshToken), false);
  assert.equal(result.stderr.includes(causeToken), false);
});

test('resolveChildEnv 抛错对象带抛错 getter 时仍返回失败结果并脱敏已知凭据', async () => {
  const token = 'synthetic-devops-token-xi-0013';
  const runner = createCliRunner({
    execFile: () => { throw new Error('不应启动子进程'); },
    processEnv: { PATH: '/usr/bin', DEVOPS_API_KEY: token },
    resolveChildEnv: async () => {
      const err = new Error(`托管解析失败 key=${token}`);
      Object.defineProperty(err, 'headers', {
        enumerable: true,
        get() { throw new Error('getter exploded'); },
      });
      throw err;
    },
  });
  const result = await runner.run({ bin: DOP_BIN, args: [] });
  assert.equal(result.exitCode, null);
  assert.equal(result.stderr, '托管解析失败 key=***');
  assert.equal(result.stderr.includes(token), false);
});

test('resolveChildEnv 返回 ok:false 且原因含凭据时 stderr 同样脱敏', async () => {
  const token = 'synthetic-devops-token-zeta-0006';
  const managedToken = 'synthetic-managed-token-eta-0007';
  const runner = createCliRunner({
    execFile: () => { throw new Error('不应启动子进程'); },
    processEnv: { PATH: '/usr/bin', DEVOPS_API_KEY: token },
    resolveChildEnv: async () => ({
      ok: false,
      DEVOPS_API_KEY: managedToken,
      message: `解析未就绪 key=${token} managed=${managedToken}`,
    }),
  });
  const result = await runner.run({ bin: DOP_BIN, args: [] });
  assert.equal(result.exitCode, null);
  assert.equal(result.stderr, '解析未就绪 key=*** managed=***');
  assert.equal(result.stderr.includes(token), false);
  assert.equal(result.stderr.includes(managedToken), false);
});

test('令牌跨越截断边界时先脱敏再截断，出口不残留令牌前缀', async () => {
  const token = 'synthetic-devops-token-theta-0008';
  const filler = 'x'.repeat(20);
  const tail = 'z'.repeat(20);
  // 原始长 20 + 6 + 30 + 20 = 76 字节，limit 30 时未修版本切在令牌开头（'key=sy' 残留）必失败；
  // 脱敏后长 20 + 6 + 3 + 20 = 49 字节，截断落在尾部普通文本上。
  const { execFile } = fakeExecFile((_call, callback) => {
    callback(null, `${filler} key=${token} ${tail}`, '');
  });
  const runner = createCliRunner({
    execFile,
    processEnv: { PATH: '/usr/bin', DEVOPS_API_KEY: token },
    maxOutputBytes: 30,
  });
  const result = await runner.run({ bin: DOP_BIN, args: [] });
  assert.equal(result.truncated, true);
  assert.equal(result.stdout, `${filler} key=*** z`);
  assert.equal(result.stdout.includes(token), false);
  assert.equal(result.stdout.includes(token.slice(0, 4)), false, '截断边界不应残留令牌前缀');
});

test('Promise 路径令牌跨越截断边界时同样先脱敏再截断', async () => {
  const token = 'synthetic-devops-token-iota-0009';
  const filler = 'y'.repeat(20);
  const tail = 'z'.repeat(20);
  const runner = createCliRunner({
    execFile: async () => ({ exitCode: 0, stdout: `${filler} key=${token} ${tail}`, stderr: '' }),
    processEnv: { PATH: '/usr/bin', DEVOPS_API_KEY: token },
    maxOutputBytes: 30,
  });
  const result = await runner.run({ bin: DOP_BIN, args: [] });
  assert.equal(result.truncated, true);
  assert.equal(result.stdout, `${filler} key=*** z`);
  assert.equal(result.stdout.includes(token.slice(0, 4)), false);
});

test('按字节截断落在多字节字符中间时不残留替换字符', async () => {
  const { execFile } = fakeExecFile((_call, callback) => callback(null, '中文中文', ''));
  const runner = createCliRunner({ execFile, maxOutputBytes: 4 });
  const result = await runner.run({ bin: 'gh', args: [] });
  assert.equal(result.truncated, true);
  assert.equal(result.stdout, '中');
  assert.equal(result.stdout.includes('\uFFFD'), false, '截断边界不应残留 U+FFFD');
});

test('子进程启动后立即关闭 stdin，且 stdin.end() 抛错不影响返回结果', async () => {
  let ended = 0;
  const execFile = (_bin, _args, _options, callback) => {
    setImmediate(() => callback(null, 'ok', ''));
    return {
      pid: 4242,
      stdin: { end() { ended += 1; } },
    };
  };
  const runner = createCliRunner({ execFile });
  const result = await runner.run({ bin: DOP_BIN, args: ['auth', 'login'] });
  assert.equal(result.exitCode, 0);
  assert.equal(ended, 1, '应主动关闭子进程 stdin 防止交互式阻塞');

  const throwingExecFile = (_bin, _args, _options, callback) => {
    setImmediate(() => callback(null, 'ok-after-throw', ''));
    return {
      pid: 4243,
      stdin: { end() { throw new Error('already closed'); } },
    };
  };
  const tolerant = createCliRunner({ execFile: throwingExecFile });
  const res2 = await tolerant.run({ bin: DOP_BIN, args: ['auth', 'login'] });
  assert.equal(res2.exitCode, 0);
  assert.equal(res2.stdout, 'ok-after-throw');
});
