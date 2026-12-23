import assert from 'node:assert/strict';
import test from 'node:test';

import { IAM_CLI_API_PREFIX, createIamCliHandler, registerIamCliRoute } from '../src/iam-cli.mjs';

function fakeResponse() {
  const response = { statusCode: 0, headers: {}, body: '', ended: false };
  response.setHeader = (name, value) => { response.headers[name] = value; };
  response.end = (body) => { response.body = String(body ?? ''); response.ended = true; };
  return response;
}

test('IAM CLI 状态端点：每次 GET 都调用 readiness，返回完整状态与修复提示', async () => {
  let calls = 0;
  const handler = createIamCliHandler({
    resolveProfileDir: () => '/synthetic/profile',
    readiness: async (input) => {
      calls += 1;
      assert.equal(input.profileDir, '/synthetic/profile');
      return {
        state: calls === 1 ? 'not-authenticated' : 'available',
        ready: calls !== 1,
        version: '1.0.0',
        source: 'profile',
        entry: '/synthetic/iam',
        auth: { state: calls === 1 ? 'not-authenticated' : 'authenticated', credentials: calls === 1 ? 1 : 2 },
        fix: calls === 1 ? '请执行 iam auth login。' : null,
      };
    },
  });
  const first = fakeResponse();
  await handler({ method: 'GET', url: IAM_CLI_API_PREFIX }, first);
  assert.equal(first.statusCode, 200);
  assert.equal(first.headers['cache-control'], 'no-store');
  const firstBody = JSON.parse(first.body);
  assert.equal(firstBody.ok, true);
  assert.equal(firstBody.iamCli.state, 'not-authenticated');
  assert.equal(firstBody.iamCli.ready, false);

  const second = fakeResponse();
  await handler({ method: 'GET', url: IAM_CLI_API_PREFIX }, second);
  const secondBody = JSON.parse(second.body);
  assert.equal(calls, 2, '不得缓存上一次认证结论');
  assert.equal(secondBody.iamCli.state, 'available');
});

test('IAM CLI 状态端点：非 GET 返回 405，异常返回 500 且不泄露细节', async () => {
  const handler = createIamCliHandler({ readiness: async () => { throw new Error('/secret/path'); } });
  const post = fakeResponse();
  await handler({ method: 'POST', url: IAM_CLI_API_PREFIX }, post);
  assert.equal(post.statusCode, 405);

  const failed = fakeResponse();
  await handler({ method: 'GET', url: IAM_CLI_API_PREFIX }, failed);
  assert.equal(failed.statusCode, 500);
  assert.equal(failed.body.includes('/secret/path'), false);
});

test('registerIamCliRoute 挂载前缀、只挂一次、随 dispose 卸载并响应晚到的 webServer', () => {
  const registrations = [];
  const disposed = [];
  let late;
  const host = {
    get(service) {
      if (service === 'profileContext') return { dir: '/synthetic/profile' };
      if (service === 'webServer') {
        return { register: (options) => { registrations.push(options); return () => disposed.push(options); } };
      }
      return undefined;
    },
    inject: (deps, callback) => { late = { deps, callback }; },
  };
  const handle = registerIamCliRoute(host);
  assert.equal(registrations.length, 1);
  assert.equal(registrations[0].kind, 'prefix');
  assert.equal(registrations[0].path, IAM_CLI_API_PREFIX);
  assert.equal(registrations[0].auth, 'required');
  late.callback(host);
  assert.equal(registrations.length, 1, '服务重复就绪时不能重复挂载');
  handle.dispose();
  assert.deepEqual(disposed, [registrations[0]]);

  const lateHost = { get: (service) => (service === 'webServer' ? host.get('webServer') : undefined) };
  const mounted = registerIamCliRoute(lateHost);
  assert.equal(registrations.length, 2);
  mounted.dispose();
});

test('createIamCliHandler forwards resolveRuntimeDeps to readiness', async () => {
  const deps = { resolve: () => ({ ready: true, source: 'runtime-deps', binPath: '/synthetic/iam', version: '1.2.3' }) };
  let received = null;
  const handler = createIamCliHandler({
    resolveRuntimeDeps: () => deps,
    resolveProfileDir: () => null,
    readiness: async (opts) => {
      received = opts;
      return { state: 'available', ready: true, source: 'runtime-deps', version: '1.2.3' };
    },
  });
  let body = null;
  const res = {
    statusCode: 0,
    setHeader() {},
    end(payload) { body = JSON.parse(payload); },
  };
  await handler({ method: 'GET' }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(received.runtimeDeps, deps);
  assert.equal(body.iamCli.source, 'runtime-deps');
});
