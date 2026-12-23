import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { validateConfig } from '../src/config.mjs';
import { createBindingIdentity, createInstance, requireIdentity, storageLocation } from '../src/identity.mjs';

const run = promisify(execFile);

test('旧渠道仅保留本地存储位置，升级后复用原库、凭据引用和订阅', () => {
  const api = 'https://bind.corp.example';
  const broker = 'pulsar://broker.corp.example:6650';
  const instance = { root: tmpdir(), botId: 'test-bot' };
  for (const channel of [undefined, 'app-mini']) {
    const { value } = validateConfig({ enabled: true, botName: '测试助手', sdkDirectory: tmpdir(), channel });
    assert.ok(!Object.hasOwn(value, 'channel'));
    const config = { ...value, apiBaseUrl: api, brokerUrl: broker, connectionEnvironment: 'OA' };
    const oldKey = createHash('sha256').update(JSON.stringify([api, broker, channel ?? '', 'OA', 'owner', instance.botId])).digest('hex');
    assert.deepEqual(storageLocation(config, { key: 'owner' }, instance), {
      directory: join(instance.root, oldKey),
      keyReference: 'heluo_xiaoyuan_state_' + oldKey,
      subscription: 'heluo-xiaoyuan-' + oldKey.slice(0, 32),
    });
  }
});

test('IAM 令牌刷新期间切换账号时丢弃该次令牌', async () => {
  let subject = 'first-login';
  const started = Promise.withResolvers();
  const pending = Promise.withResolvers();
  const iam = {
    getSession: () => ({ signedIn: true, principal: { issuer: 'https://iam.corp.example', subject } }),
    async getAccessToken() {
      started.resolve();
      return pending.promise;
    },
  };
  const identity = createBindingIdentity({ enabled: true }, { getIam: () => iam, getInstance: () => ({ botId: 'bot' }) });
  const owner = await identity.current();
  const read = identity.accessToken(owner);
  await started.promise;
  subject = 'second-login';
  pending.resolve('fixture-previous-session');
  await assert.rejects(read, { code: 'SIGN_IN_REQUIRED' });
});

test('同一 Profile 的并发 Host 共用落盘编号，独立 Profile 取得不同编号', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'xiaoyuan-identity-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const dir = join(home, 'profile-a');
  const alternate = join(home, 'profile-b');
  await Promise.all([mkdir(dir), mkdir(alternate)]);
  const module = new URL('../src/identity.mjs', import.meta.url).href;
  const source = [
    'import { createInstance } from ' + JSON.stringify(module) + ';',
    'const [home,dir] = process.argv.slice(1);',
    'console.log(createInstance({}, () => ({home,dir}))().botId);',
  ].join('\n');
  const launch = (path) => run(process.execPath, ['--input-type=module', '-e', source, home, path]);
  const workers = await Promise.all([launch(dir), launch(dir), launch(dir)]);
  const instance = createInstance({}, () => ({ home, dir }))();
  assert.equal(new Set(workers.map(({ stdout }) => stdout.trim())).size, 1);
  assert.equal(workers[0].stdout.trim(), instance.botId);
  assert.equal((await readFile(join(instance.root, 'bot-id'), 'utf8')).trim(), instance.botId);
  assert.notEqual(createInstance({}, () => ({ home, dir: alternate }))().botId, instance.botId);
});

test('配置中的旧手工身份字段让位于登录工号和实例编号', async () => {
  const { value: config } = validateConfig({
    enabled: true, apiBaseUrl: 'http://127.0.0.1:8080', brokerUrl: 'pulsar://127.0.0.1:6650',
    responseTopic: 'persistent://public/default/test-response', sdkDirectory: tmpdir(),
    botName: '测试助手', botId: 'legacy-bot', userId: 'legacy-user', iamSubject: 'legacy-subject',
  });
  assert.ok(!('botId' in config) && !('userId' in config) && !('iamSubject' in config));
  const iam = {
    getSession: () => ({ signedIn: true, principal: { issuer: 'https://iam.corp.example', subject: 'test-subject' } }),
    getIdentityProfile: () => ({ workNo: '000007' }),
  };
  const getInstance = () => ({ botId: 'provisioned-id' });
  const owner = await requireIdentity(config, () => iam, getInstance);
  assert.equal(owner.userId, '000007');
  assert.equal(owner.botId, 'provisioned-id');
  delete iam.getIdentityProfile;
  assert.equal((await requireIdentity(config, () => iam, getInstance)).userId, 'test-subject');
});

test('工号优先于左下角用户名，缺少、无效或无法读取资料时使用已登录主体原值', async () => {
  const principal = { issuer: 'https://iam.corp.example', subject: '0007.smith' };
  const iam = { getSession: () => ({ signedIn: true, principal }) };
  const read = () => requireIdentity({ enabled: true }, () => iam, () => ({ botId: 'bot' }));
  iam.getIdentityProfile = () => ({ name: '显示名', workNo: '000007' });
  iam.resolveIdentityProfile = () => assert.fail('a valid cached work number is sufficient');
  assert.equal((await read()).userId, '000007');
  iam.getIdentityProfile = () => ({ name: '显示名' });
  iam.resolveIdentityProfile = async () => ({ workNo: '000008' });
  assert.equal((await read()).userId, '000008');
  for (const value of [undefined, '', '  ', 7, 'x'.repeat(129)]) {
    iam.resolveIdentityProfile = async () => ({ name: '显示名', workNo: value });
    const actual = await read();
    assert.equal(actual.userId, principal.subject);
    assert.equal(actual.userIdSource, 'username');
  }
  iam.resolveIdentityProfile = async () => { throw new Error('UserInfo unavailable'); };
  assert.equal((await read()).userId, principal.subject);
  iam.getIdentityProfile = () => { throw new Error('profile getter unavailable'); };
  iam.resolveIdentityProfile = async () => ({ workNo: '000009' });
  assert.equal((await read()).userId, '000009');
});

test('工号读取失败期间退出或更换登录主体时拒绝用户名回退', async () => {
  for (const change of ['signedOut', 'subject', 'issuer', 'service']) {
    let signedIn = true;
    let principal = { issuer: 'https://iam.corp.example', subject: 'old-login' };
    const pending = Promise.withResolvers();
    let iam = { getSession: () => ({ signedIn, principal }), resolveIdentityProfile: () => pending.promise };
    const lookup = requireIdentity({ enabled: true }, () => iam, () => assert.fail('stale identity'));
    if (change === 'signedOut') signedIn = false;
    if (change === 'subject') principal.subject = 'new-login';
    if (change === 'issuer') principal = { ...principal, issuer: 'https://other.corp.example' };
    if (change === 'service') iam = { ...iam };
    pending.reject(new Error('UserInfo unavailable'));
    await assert.rejects(lookup, { code: 'SIGN_IN_REQUIRED' });
  }
});

test('异步读取登录工号时切换账号会拒绝旧工号', async () => {
  const pending = Promise.withResolvers();
  let subject = 'first-login';
  const iam = {
    getSession: () => ({ signedIn: true, principal: { issuer: 'https://iam.corp.example', subject } }),
    resolveIdentityProfile: () => pending.promise,
  };
  const lookup = requireIdentity({ enabled: true }, () => iam, () => assert.fail('should reject old workNo'));
  subject = 'second-login';
  pending.resolve({ workNo: '000007' });
  await assert.rejects(lookup, { code: 'SIGN_IN_REQUIRED' });
});
