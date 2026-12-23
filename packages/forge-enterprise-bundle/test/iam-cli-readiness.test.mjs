import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  CLI_TOOLCHAIN_RECORD_FILE,
  IAM_CLI_PACKAGE,
  IAM_CLI_STATES,
  iamCliReadiness,
  probeIamCliAuth,
  readCliToolchainRecord,
} from '../src/iam-cli-readiness.mjs';

function withProfile(t, packages) {
  const root = mkdtempSync(join(tmpdir(), 'heluo-iam-readiness-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  if (packages !== undefined) {
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, CLI_TOOLCHAIN_RECORD_FILE), JSON.stringify({ schema: 1, packages }));
  }
  return root;
}

const iam = (overrides = {}) => ({
  version: '1.0.0',
  source: 'profile',
  entry: '/synthetic/profile/node_modules/@cli-tools/iam/bin/iam',
  identity: 'profile',
  evidence: 'install',
  probe: { ok: true, code: 0, output: '1.0.0' },
  ready: true,
  ...overrides,
});

const authOk = () => ({
  code: 0,
  stdout: JSON.stringify({
    credentials: [
      { username: 'devops-user', status: 'logged', is_api_key_true: true },
      { username: 'gitee-user', status: 'logged', is_api_key_true: false },
    ],
  }),
  stderr: '',
});

test('IAM CLI 就绪：缺失记录、缺失包或入口为空都记 missing，不启动探测', async (t) => {
  const empty = withProfile(t);
  const noPackage = withProfile(t, {});
  const noEntry = withProfile(t, { [IAM_CLI_PACKAGE]: iam({ entry: null }) });
  let calls = 0;
  const exec = async () => { calls += 1; return authOk(); };
  for (const profileDir of [empty, noPackage, noEntry]) {
    const result = await iamCliReadiness({ profileDir, exec });
    assert.equal(result.state, IAM_CLI_STATES.MISSING);
    assert.equal(result.ready, false);
    assert.match(result.fix, /运行期依赖|@cli-tools\/iam/u);
    assert.equal(result.auth, null);
  }
  assert.equal(calls, 0, '安装面不成立时不启动子进程');
});

test('IAM CLI 就绪：记录损坏或形状不对按缺失处理', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'heluo-iam-readiness-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, CLI_TOOLCHAIN_RECORD_FILE), 'not-json');
  assert.equal(readCliToolchainRecord(root), null);
  writeFileSync(join(root, CLI_TOOLCHAIN_RECORD_FILE), '[]');
  assert.equal(readCliToolchainRecord(root), null);
});

test('IAM CLI 就绪：身份未确认或记录未 ready 时记 unverified，且不探测认证', async (t) => {
  const foreign = withProfile(t, { [IAM_CLI_PACKAGE]: iam({ identity: 'foreign' }) });
  const notReady = withProfile(t, { [IAM_CLI_PACKAGE]: iam({ ready: false }) });
  let calls = 0;
  const exec = async () => { calls += 1; return authOk(); };
  for (const profileDir of [foreign, notReady]) {
    const result = await iamCliReadiness({ profileDir, exec });
    assert.equal(result.state, IAM_CLI_STATES.UNVERIFIED);
    assert.equal(result.ready, false);
    assert.match(result.fix, /入口/u);
  }
  assert.equal(calls, 0);
});

test('IAM CLI 就绪：版本不可识别时记 version-unknown', async (t) => {
  const profileDir = withProfile(t, { [IAM_CLI_PACKAGE]: iam({ version: null }) });
  const result = await iamCliReadiness({ profileDir, exec: async () => assert.fail('不得探测') });
  assert.equal(result.state, IAM_CLI_STATES.VERSION_UNKNOWN);
  assert.equal(result.ready, false);
  assert.match(result.fix, /更新.*@cli-tools\/iam/u);
});

test('IAM CLI 就绪：两条凭据全部 logged 才是 available，返回位置、来源与版本', async (t) => {
  const profileDir = withProfile(t, { [IAM_CLI_PACKAGE]: iam() });
  const seen = [];
  const result = await iamCliReadiness({
    profileDir,
    exec: async (entry, args) => { seen.push([entry, args]); return authOk(); },
  });
  assert.equal(result.state, IAM_CLI_STATES.AVAILABLE);
  assert.equal(result.ready, true);
  assert.equal(result.entry, iam().entry);
  assert.equal(result.source, 'profile');
  assert.equal(result.version, '1.0.0');
  assert.deepEqual(result.auth, { state: 'authenticated', credentials: 2 });
  assert.equal(result.fix, null);
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0][1], ['auth', 'status', '--json']);
  assert.equal(JSON.stringify(result).includes('devops-user'), false, '不输出用户名');
});

test('IAM CLI 就绪：凭据不足或存在非 logged 时记 not-authenticated，不视为已登录', async (t) => {
  const profileDir = withProfile(t, { [IAM_CLI_PACKAGE]: iam() });
  for (const credentials of [[{ status: 'logged' }], [{ status: 'logged' }, { status: 'pending' }], []]) {
    const result = await iamCliReadiness({
      profileDir,
      exec: async () => ({ code: 0, stdout: JSON.stringify({ credentials }), stderr: '' }),
    });
    assert.equal(result.state, IAM_CLI_STATES.NOT_AUTHENTICATED);
    assert.equal(result.ready, false);
    assert.equal(result.auth.credentials, credentials.length);
    assert.match(result.fix, /iam auth login/u);
  }
});

test('IAM CLI 就绪：输出不是 JSON、缺 credentials 或退出非 0 时不伪装成已认证', async (t) => {
  const profileDir = withProfile(t, { [IAM_CLI_PACKAGE]: iam() });
  const cases = [
    [{ code: 0, stdout: 'not-json', stderr: '' }, IAM_CLI_STATES.INVALID_OUTPUT],
    [{ code: 0, stdout: JSON.stringify({ credentials: 'x' }), stderr: '' }, IAM_CLI_STATES.INVALID_OUTPUT],
    [{ code: 1, stdout: '', stderr: 'boom' }, IAM_CLI_STATES.PROBE_FAILED],
  ];
  for (const [result, expected] of cases) {
    const readiness = await iamCliReadiness({ profileDir, exec: async () => result });
    assert.equal(readiness.state, expected);
    assert.equal(readiness.ready, false);
  }
});

test('IAM CLI 就绪：探测超时与抛错分别记 probe-timeout / probe-failed', async (t) => {
  const profileDir = withProfile(t, { [IAM_CLI_PACKAGE]: iam() });
  const timeout = await iamCliReadiness({ profileDir, exec: async () => ({ timedOut: true, code: 1, stdout: '' }) });
  assert.equal(timeout.state, IAM_CLI_STATES.PROBE_TIMEOUT);
  assert.equal(timeout.ready, false);

  const thrown = await iamCliReadiness({
    profileDir,
    exec: async () => { throw Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }); },
  });
  assert.equal(thrown.state, IAM_CLI_STATES.PROBE_TIMEOUT);

  const failed = await iamCliReadiness({
    profileDir,
    env: { PATH: '' },
    exec: async () => { throw Object.assign(new Error('permission denied'), { code: 'EACCES' }); },
  });
  assert.equal(failed.state, IAM_CLI_STATES.PROBE_FAILED);
  assert.equal(failed.ready, false);

  const missing = await iamCliReadiness({
    profileDir,
    env: { PATH: '' },
    exec: async () => { throw Object.assign(new Error('no such file'), { code: 'ENOENT' }); },
  });
  assert.equal(missing.state, IAM_CLI_STATES.MISSING);
  assert.equal(missing.ready, false);
});

test('probeIamCliAuth：入口为空直接 missing，不调用执行器', async () => {
  let calls = 0;
  const result = await probeIamCliAuth(null, { exec: async () => { calls += 1; return authOk(); } });
  assert.equal(result.state, IAM_CLI_STATES.MISSING);
  assert.equal(calls, 0);
});


test('IAM CLI 就绪：记录缺失时从 PATH 发现并校验身份与版本', async (t) => {
  const profileDir = withProfile(t);
  const root = mkdtempSync(join(tmpdir(), 'heluo-iam-path-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const entry = join(root, 'iam');
  writeFileSync(entry, '');
  const calls = [];
  const exec = async (file, args) => {
    calls.push([file, args[0]]);
    if (args[0] === '--version') return { code: 0, stdout: 'iam-cli 1.2.3\n', stderr: '' };
    return authOk();
  };
  const result = await iamCliReadiness({ profileDir, env: { PATH: root }, exec });
  assert.equal(result.state, IAM_CLI_STATES.AVAILABLE);
  assert.equal(result.entry, entry);
  assert.equal(result.source, 'path');
  assert.equal(result.version, '1.2.3');
  assert.equal(result.identity, 'verified');
  assert.deepEqual(calls.map((call) => call[1]), ['--version', 'auth']);
});

test('IAM CLI 就绪：PATH 上同名外部程序身份未确认时记 unverified，不探测认证', async (t) => {
  const profileDir = withProfile(t);
  const root = mkdtempSync(join(tmpdir(), 'heluo-iam-foreign-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'iam'), '');
  const result = await iamCliReadiness({
    profileDir,
    env: { PATH: root },
    exec: async (file, args) => {
      assert.equal(args[0], '--version');
      return { code: 0, stdout: 'gh version 2.0.0\n', stderr: '' };
    },
  });
  assert.equal(result.state, IAM_CLI_STATES.UNVERIFIED);
  assert.equal(result.identity, 'foreign');
  assert.equal(result.ready, false);
});

test('IAM CLI 就绪：记录不可用时回落到 PATH 或 profile .bin，ENOENT 归为 missing', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'heluo-iam-repair-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const pathEntry = join(root, 'iam');
  writeFileSync(pathEntry, '');
  const profileDir = withProfile(t, { [IAM_CLI_PACKAGE]: iam({ ready: false }) });
  const exec = async (file, args) => (args[0] === '--version'
    ? { code: 0, stdout: 'iam-cli 2.0.0\n', stderr: '' }
    : authOk());
  const repaired = await iamCliReadiness({ profileDir, env: { PATH: root }, exec });
  assert.equal(repaired.state, IAM_CLI_STATES.AVAILABLE);
  assert.equal(repaired.entry, pathEntry);
  assert.equal(repaired.version, '2.0.0');

  const binDir = join(profileDir, 'node_modules', '.bin');
  mkdirSync(binDir, { recursive: true });
  writeFileSync(join(binDir, 'iam'), '');
  const profileRepair = await iamCliReadiness({
    profileDir: withProfile(t, { [IAM_CLI_PACKAGE]: iam({ ready: false }) }),
    env: { PATH: '' },
    exec,
  });
  assert.equal(profileRepair.state, IAM_CLI_STATES.UNVERIFIED, '无 PATH 且该 profile 没有 .bin 入口');

  const profileOnly = withProfile(t, { [IAM_CLI_PACKAGE]: iam({ ready: false }) });
  mkdirSync(join(profileOnly, 'node_modules', '.bin'), { recursive: true });
  writeFileSync(join(profileOnly, 'node_modules', '.bin', 'iam'), '');
  const found = await iamCliReadiness({ profileDir: profileOnly, env: { PATH: '' }, exec });
  assert.equal(found.state, IAM_CLI_STATES.AVAILABLE);
  assert.equal(found.source, 'profile');

  const gone = await iamCliReadiness({
    profileDir: withProfile(t, { [IAM_CLI_PACKAGE]: iam() }),
    env: { PATH: '' },
    exec: async (file, args) => {
      if (args[0] === '--version') return { code: 0, stdout: 'iam-cli 1.0.0\n', stderr: '' };
      return { code: 1, stdout: '', stderr: 'ENOENT', errorCode: 'ENOENT' };
    },
  });
  assert.equal(gone.state, IAM_CLI_STATES.MISSING);
  assert.equal(gone.ready, false);
});

test('IAM CLI 就绪：同 profile 与执行器的并发探测合并为一次，结束后不缓存', async (t) => {
  const profileDir = withProfile(t, { [IAM_CLI_PACKAGE]: iam() });
  const env = { PATH: '' };
  let calls = 0;
  const exec = async () => {
    calls += 1;
    await new Promise((resolve) => setTimeout(resolve, 10));
    return authOk();
  };
  const [first, second] = await Promise.all([
    iamCliReadiness({ profileDir, env, exec }),
    iamCliReadiness({ profileDir, env, exec }),
  ]);
  assert.equal(calls, 1, '并发调用只启动一次认证探测');
  assert.equal(first.state, IAM_CLI_STATES.AVAILABLE);
  assert.equal(second.state, IAM_CLI_STATES.AVAILABLE);

  await iamCliReadiness({ profileDir, env, exec });
  assert.equal(calls, 2, '探测完成后不缓存旧结果');
});

test('IAM CLI 就绪：优先解析 forgeEnterpriseBase.deps（runtime-deps）托管入口，不依赖旧工具链记录', async (t) => {
  const emptyProfile = withProfile(t);
  const seen = [];
  const runtimeDeps = {
    resolve(id) {
      assert.equal(id, 'iam-cli');
      return {
        id: 'iam-cli',
        ready: true,
        source: 'runtime-deps',
        packageName: IAM_CLI_PACKAGE,
        version: '2.1.0',
        binPath: '/synthetic/dsh-home/runtime-deps/node_modules/@cli-tools/iam/bin/iam',
      };
    },
  };
  const result = await iamCliReadiness({
    runtimeDeps,
    profileDir: emptyProfile,
    env: { PATH: '' },
    exec: async (entry, args) => { seen.push([entry, args]); return authOk(); },
  });
  assert.equal(result.state, IAM_CLI_STATES.AVAILABLE);
  assert.equal(result.ready, true);
  assert.equal(result.source, 'runtime-deps');
  assert.equal(result.version, '2.1.0');
  assert.equal(result.entry, '/synthetic/dsh-home/runtime-deps/node_modules/@cli-tools/iam/bin/iam');
  assert.deepEqual(seen, [['/synthetic/dsh-home/runtime-deps/node_modules/@cli-tools/iam/bin/iam', ['auth', 'status', '--json']]]);
});

test('IAM CLI 就绪：无 runtimeDeps 服务对象时，按 DSH_HOME/runtime-deps/bin 发现受管入口', async (t) => {
  const dshHome = mkdtempSync(join(tmpdir(), 'heluo-iam-dsh-home-'));
  t.after(() => rmSync(dshHome, { recursive: true, force: true }));
  const managedBinDir = join(dshHome, 'runtime-deps', 'bin');
  mkdirSync(managedBinDir, { recursive: true });
  const binPath = join(managedBinDir, process.platform === 'win32' ? 'iam.exe' : 'iam');
  writeFileSync(binPath, '');
  const result = await iamCliReadiness({
    profileDir: null,
    env: { DSH_HOME: dshHome, PATH: '' },
    exec: async (entry, args) => {
      assert.equal(entry, binPath);
      if (args[0] === '--version') return { code: 0, stdout: 'iam-cli 1.3.0\n', stderr: '' };
      return authOk();
    },
  });
  assert.equal(result.state, IAM_CLI_STATES.AVAILABLE);
  assert.equal(result.ready, true);
  assert.equal(result.source, 'runtime-deps');
  assert.equal(result.version, '1.3.0');
  assert.equal(result.entry, binPath);
});
