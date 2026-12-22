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
    assert.match(result.fix, /重跑.*安装器/u);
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
  assert.match(result.fix, /升级/u);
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
    exec: async () => { throw Object.assign(new Error('no such file'), { code: 'ENOENT' }); },
  });
  assert.equal(failed.state, IAM_CLI_STATES.PROBE_FAILED);
  assert.equal(failed.ready, false);
});

test('probeIamCliAuth：入口为空直接 missing，不调用执行器', async () => {
  let calls = 0;
  const result = await probeIamCliAuth(null, { exec: async () => { calls += 1; return authOk(); } });
  assert.equal(result.state, IAM_CLI_STATES.MISSING);
  assert.equal(calls, 0);
});
