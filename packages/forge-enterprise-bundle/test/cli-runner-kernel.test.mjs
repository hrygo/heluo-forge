import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  BASE_ENV_ALLOWLIST,
  DEFAULT_MAX_OUTPUT_BYTES,
  INVOCATION_KEYS,
  MIN_CREDENTIAL_SCRUB_LENGTH,
  buildExecOptions,
  capText,
  collectCredentialValues,
  collectErrorCredentialValues,
  executeControlledCli,
  exitCodeOf,
  extendEnvAllowlist,
  isTimedOut,
  normalizeEnvOverrides,
  normalizeInvocation,
  normalizeTokens,
  pickAllowlistedEnv,
  redactProxyCredentials,
  redactionKinds,
  scrubSecrets,
  sealOutput,
} from '../src/cli-runner/index.mjs';

const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KERNEL_DIR = path.join(PKG_ROOT, 'src', 'cli-runner');

const stripComments = (source) =>
  source
    .replace(/\/\*[\s\S]*?\*\//gu, ' ')
    .split(/\r?\n/u)
    .map((line) => line.replace(/^\s*\/\/.*$/u, ' '))
    .join('\n');

test('静态纯度与唯一出口守卫：redaction/env 零副作用，exec 仅有唯一 execFile 出口', () => {
  for (const pureFile of ['redaction.mjs', 'env.mjs', 'index.mjs']) {
    const code = stripComments(readFileSync(path.join(KERNEL_DIR, pureFile), 'utf8'));
    assert.doesNotMatch(code, /child_process/u, `${pureFile} 不得依赖 child_process`);
    assert.doesNotMatch(code, /node:fs/u, `${pureFile} 不得访问文件系统`);
    assert.doesNotMatch(code, /\bprocess\.env\b/u, `${pureFile} 不得隐式读取 process.env`);
  }

  const execCode = stripComments(readFileSync(path.join(KERNEL_DIR, 'exec.mjs'), 'utf8'));
  assert.equal((execCode.match(/\bexecFile\s*\(/gu) ?? []).length, 1, 'exec.mjs 必须仅有唯一 execFile 调用点');
  assert.doesNotMatch(execCode, /\bspawn\s*\(/u);
  assert.doesNotMatch(execCode, /\bexecSync\s*\(/u);
  assert.doesNotMatch(execCode, /\bshell\s*:\s*true/u);
  assert.doesNotMatch(execCode, /['"`](?:sh|bash|cmd|powershell)['"`]\s*,/u);

  for (const file of ['redaction.mjs', 'env.mjs', 'exec.mjs', 'index.mjs']) {
    const raw = readFileSync(path.join(KERNEL_DIR, file), 'utf8');
    assert.doesNotMatch(raw, /\/Users\/|\/home\/|\/opt\/|[A-Za-z]:\\\\/u, `${file} 不得含本机绝对路径`);
    assert.doesNotMatch(raw, /https?:\/\//u, `${file} 不得含 URL 字面量`);
  }
});

test('环境白名单：BASE_ENV_ALLOWLIST 包含完整 IAM 桥接键，extendEnvAllowlist 去重保序且冻结', () => {
  assert.ok(BASE_ENV_ALLOWLIST.includes('HELUO_FORGE_IAM_URL'));
  assert.ok(BASE_ENV_ALLOWLIST.includes('HELUO_FORGE_BIN'));
  assert.ok(BASE_ENV_ALLOWLIST.includes('HELUO_IAM_DESKTOP'));
  assert.equal(BASE_ENV_ALLOWLIST.includes('DEVOPS_API_KEY'), false);
  assert.equal(BASE_ENV_ALLOWLIST.includes('GITEE_TOKEN'), false);

  const extended = extendEnvAllowlist(['DEVOPS_API_KEY', 'PATH', 'DEVOPS_API_KEY']);
  assert.equal(Object.isFrozen(extended), true);
  assert.equal(extended.filter((k) => k === 'PATH').length, 1);
  assert.equal(extended.filter((k) => k === 'DEVOPS_API_KEY').length, 1);

  const pickedKeepEmpty = pickAllowlistedEnv({ PATH: '/bin', TZ: '', SECRET: 'no' }, ['PATH', 'TZ']);
  assert.deepEqual(pickedKeepEmpty, { PATH: '/bin', TZ: '' });

  const pickedOmitEmpty = pickAllowlistedEnv({ PATH: '/bin', TZ: '', SECRET: 'no' }, ['PATH', 'TZ'], { omitEmpty: true });
  assert.deepEqual(pickedOmitEmpty, { PATH: '/bin' });

  class CustomError extends Error {}
  assert.throws(() => normalizeEnvOverrides('bad', (m) => new CustomError(m)), CustomError);
  assert.throws(() => normalizeEnvOverrides({ A: 1 }, (m) => new CustomError(m)), CustomError);
  assert.deepEqual(normalizeEnvOverrides({ A: '1', B: undefined, C: null }), { A: '1' });
});

test('脱敏与先脱敏后截断：跨截断边界令牌零前缀泄漏、长串优先、UTF-8 多字节不残留 U+FFFD', () => {
  const shortVal = ['synthetic', 'sample'].join('-');
  const longVal = ['synthetic', 'sample', 'extended', '999'].join('-');
  assert.deepEqual(normalizeTokens([shortVal, '  ', longVal, shortVal]), [longVal, shortVal]);
  assert.deepEqual(normalizeTokens(42), []);
  assert.deepEqual(normalizeTokens({}), []);
  assert.equal(scrubSecrets('plain', 42), 'plain');
  assert.equal(scrubSecrets('plain', {}), 'plain');
  assert.deepEqual(redactionKinds('plain', 42), []);
  assert.equal(scrubSecrets(`a=${longVal} b=${shortVal}`, [shortVal, longVal]), 'a=*** b=***');

  const proxy = `http://${['svc-u', 'svc-p'].join(':')}@proxy.corp.example:3128`;
  assert.equal(redactProxyCredentials(`via ${proxy}`), `via http://${'***'}@proxy.corp.example:3128`);
  assert.deepEqual(redactionKinds(`t=${longVal} ${proxy}`, [longVal]), ['token', 'credential-url']);

  const filler = 'x'.repeat(20);
  const tail = 'z'.repeat(20);
  const sealed = sealOutput(`${filler} key=${longVal} ${tail}`, 30, [longVal]);
  assert.equal(sealed.truncated, true);
  assert.equal(sealed.redacted, true);
  assert.deepEqual(sealed.redactionKinds, ['token']);
  assert.equal(sealed.text, `${filler} key=*** z`);
  assert.equal(sealed.text.includes(longVal.slice(0, 4)), false);

  const utf8 = capText('中文中文', 4);
  assert.equal(utf8.truncated, true);
  assert.equal(utf8.text, '中');
  assert.equal(utf8.text.includes('\uFFFD'), false);
});

test('错误对象凭据回收：覆盖字段、cause 链、AggregateError.errors、Bearer 前缀与抛错 getter', () => {
  const v1 = ['synthetic', 'err', 'sample', '1'].join('-');
  const v2 = ['synthetic', 'err', 'sample', '2'].join('-');
  const v3 = ['synthetic', 'err', 'sample', '3'].join('-');
  const cause = Object.assign(new Error('upstream'), { headers: { authorization: `Bearer ${v2}` } });
  const err = Object.assign(new Error('boom', { cause }), { GITEE_TOKEN: v1 });
  Object.defineProperty(err, 'explosive', {
    enumerable: true,
    get() { throw new Error('getter boom'); },
  });

  const collected = collectErrorCredentialValues(err, ['GITEE_TOKEN']);
  assert.ok(collected.includes(v1));
  assert.ok(collected.includes(v2));

  const agg = new AggregateError([Object.assign(new Error('sub'), { DEVOPS_API_KEY: v3 })], 'many');
  assert.ok(collectErrorCredentialValues(agg, ['DEVOPS_API_KEY']).includes(v3));

  const envCollected = collectCredentialValues(['GITEE_TOKEN'], { GITEE_TOKEN: v1 }, { GITEE_TOKEN: v2 });
  assert.deepEqual(envCollected, [v1, v2]);
});

test('受控执行器：校验入参、固定选项、双模式注入、超时与退出码归一化', async () => {
  assert.equal(DEFAULT_MAX_OUTPUT_BYTES, 1_048_576);
  assert.deepEqual([...INVOCATION_KEYS], ['bin', 'args', 'purpose']);
  assert.throws(() => normalizeInvocation({ bin: 'dop', args: [], shell: true }), TypeError);
  assert.throws(() => normalizeInvocation({ bin: 'dop', args: ['a\0b'] }), TypeError);

  const opts = buildExecOptions({ env: { PATH: '/bin' }, timeoutMs: 3000, cwd: '/tmp' });
  assert.equal(opts.shell, false);
  assert.equal(opts.encoding, 'utf8');
  assert.equal(opts.killSignal, 'SIGTERM');
  assert.equal(opts.windowsHide, true);
  assert.equal(opts.cwd, '/tmp');

  assert.equal(isTimedOut({ code: 'ETIMEDOUT' }), true);
  assert.equal(isTimedOut({ killed: true, signal: 'SIGTERM', code: null }), true);
  assert.equal(isTimedOut({ code: 1 }), false);
  assert.equal(exitCodeOf(null), 0);
  assert.equal(exitCodeOf({ exitCode: 5 }), 5);
  assert.equal(exitCodeOf({ code: 'ENOENT' }), null);

  const sample = ['synthetic', 'promise', 'sample', '77'].join('-');
  const promiseRes = await executeControlledCli({
    execFile: async () => ({ exitCode: 0, stdout: `x=${sample}`, stderr: '' }),
    bin: 'gh',
    args: ['version'],
    env: {},
    timeoutMs: 1000,
    tokens: [sample],
    includeRedaction: true,
  });
  assert.equal(promiseRes.stdout, 'x=***');
  assert.equal(promiseRes.redacted, true);
  assert.deepEqual(promiseRes.redactionKinds, ['token']);

  const e2e = await executeControlledCli({
    bin: process.execPath,
    args: ['-e', 'process.stdout.write("kernel-ok")'],
    env: { PATH: process.env.PATH ?? '' },
    timeoutMs: 5000,
  });
  assert.equal(e2e.exitCode, 0);
  assert.equal(e2e.stdout, 'kernel-ok');
  assert.equal(e2e.timedOut, false);
});

test('短误配凭据防污染：自动收集忽略低于 MIN_CREDENTIAL_SCRUB_LENGTH 的极短值，显式 scrubSecrets 仍受控生效', () => {
  assert.equal(MIN_CREDENTIAL_SCRUB_LENGTH, 4);
  assert.deepEqual(
    collectCredentialValues(['DEVOPS_API_KEY', 'GITEE_TOKEN'], { DEVOPS_API_KEY: '1', GITEE_TOKEN: 'ok' }),
    [],
  );
  const shortErr = Object.assign(new Error('bad'), { GITEE_TOKEN: 'a', headers: { authorization: 'Bearer x' } });
  assert.deepEqual(collectErrorCredentialValues(shortErr, ['GITEE_TOKEN']), []);
  assert.equal(scrubSecrets('{"id":1,"ok":true}', collectCredentialValues(['DEVOPS_API_KEY'], { DEVOPS_API_KEY: '1' })), '{"id":1,"ok":true}');
  assert.equal(scrubSecrets('a-b-a', 'a'), '***-b-***');
});

test('error.message 兜底分支复用 sealOutput：先脱敏再按 maxOutputBytes 截断并上报 truncated 与 stderrRedacted', async () => {
  const sample = ['synthetic', 'fallback', 'msg', '0099'].join('-');
  const filler = 'e'.repeat(20);
  const tail = 't'.repeat(20);
  const res = await executeControlledCli({
    execFile: (_bin, _args, _options, callback) => {
      callback(Object.assign(new Error(`${filler} key=${sample} ${tail}`), { code: 'ENOENT' }), '', '');
      return { pid: 1 };
    },
    bin: 'dop',
    args: ['--version'],
    env: {},
    timeoutMs: 1000,
    maxOutputBytes: 30,
    tokens: [sample],
    includeRedaction: true,
  });
  assert.equal(res.exitCode, null);
  assert.equal(res.truncated, true);
  assert.equal(res.stderrRedacted, true);
  assert.deepEqual(res.stderrRedactionKinds, ['token']);
  assert.equal(res.stderr, `${filler} key=*** t`);
  assert.equal(res.stderr.includes(sample.slice(0, 4)), false);
});
