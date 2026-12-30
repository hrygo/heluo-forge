import assert from 'node:assert/strict';
import test from 'node:test';
import { Config, resolveConfig } from '../src/config.mjs';
import { API_PATH, INTENT_HEADER, createRoutes } from '../src/http.mjs';
import { inject, name, apply } from '../src/index.mjs';
import { publicError } from '../src/errors.mjs';

const ADDRESS = 'http://meeting.corp.example:3000';
const SESSION = `${API_PATH}/session`;
const INTENT = { [INTENT_HEADER]: '1' };
const OWNER = { admit: () => ({ peer: { principal: { kind: 'owner' } } }) };

/** An IAM service that proves the employee `over` describes; each function of it can be replaced to make it fail. */
function iamService(over = {}) {
  const service = {
    getSession: () => ({ status: 'ready', signedIn: true, principal: { issuer: 'https://iam.corp.example', subject: 'zhang.san' } }),
    getView: () => ({ state: 'ready', signedIn: true, identity: { name: '张三' } }),
    ...over,
  };
  return service;
}

function host({ namespace, row, hostConfig, iam = iamService(), connection = OWNER } = {}) {
  const state = { routes: [], disposers: [], logs: [] };
  const ctx = {
    forgeEnterpriseBase: { meeting: namespace },
    fiber: row === undefined ? undefined : { rawConfig: row },
    webServer: {
      register(route) {
        state.routes.push(route);
        return () => { state.routes = state.routes.filter((one) => one !== route); };
      },
    },
    connection,
    get(service) { return service === 'iam' ? iam : undefined; },
    logger: {
      info(entry) { state.logs.push(['info', entry]); },
      warn(entry) { state.logs.push(['warn', entry]); },
    },
    effect(register, label) {
      const dispose = register();
      state.disposers.push([label, dispose]);
      return dispose;
    },
  };
  const applied = apply(ctx, hostConfig);
  return { ctx, state, applied };
}

async function call(route, { method = 'GET', path = SESSION, headers = INTENT } = {}) {
  const response = { status: 200, heads: null, body: undefined };
  response.writeHead = (status, heads) => { response.status = status; response.heads = heads; };
  response.end = (body) => { response.body = body; };
  await route.handler({ method, url: path, headers }, response);
  return { status: response.status, heads: response.heads, body: response.body === undefined ? undefined : JSON.parse(response.body) };
}

test('the plugin is a plain Host plugin that depends on the web server, the connection seam with its authentication, and the enterprise base', () => {
  assert.equal(name, 'forge-meeting');
  assert.deepEqual(inject, ['webServer', 'connection', 'connection.authentication', 'forgeEnterpriseBase']);
  assert.equal(Config['~standard'].vendor, 'heluo');
  assert.equal(INTENT_HEADER, 'x-forge-meeting-request');
  assert.equal(API_PATH, '/api/forge-meeting');
});

test('apply mounts one anonymous prefix route for the Client half, returns nothing, and unmounts it when disposed', async () => {
  const { state, applied } = host({ namespace: { serverUrl: ADDRESS } });
  assert.equal(applied, undefined);
  assert.equal(state.routes.length, 1);
  const [route] = state.routes;
  assert.equal(route.kind, 'prefix');
  assert.equal(route.path, API_PATH);
  // The handler admits the local owner itself; declared anonymous so the Host does not turn the owner away first.
  assert.equal(route.auth, 'anonymous');
  assert.equal(typeof route.handler, 'function');
  const served = await call(route);
  assert.equal(served.status, 200);
  assert.deepEqual(served.body, { displayName: '张三', serverUrl: ADDRESS });
  assert.equal(served.heads['cache-control'], 'no-store');
  assert.equal(served.heads['x-content-type-options'], 'nosniff');
  assert.equal(served.heads['content-type'], 'application/json; charset=utf-8');

  const [label, dispose] = state.disposers[0];
  assert.equal(label, name);
  assert.equal(typeof dispose, 'function');
  dispose();
  assert.equal(state.routes.length, 0);
});

test('the session carries the employee name and the service address, and nothing else', async () => {
  const [route] = host({ namespace: { serverUrl: ADDRESS } }).state.routes;
  const { body } = await call(route);
  assert.deepEqual(Object.keys(body).sort(), ['displayName', 'serverUrl']);
  // No token, work number or department of the employee is read, let alone answered.
  const iam = iamService({ getAccessToken: () => { throw new Error('must not be read'); } });
  const [other] = host({ namespace: { serverUrl: ADDRESS }, iam }).state.routes;
  assert.equal((await call(other)).status, 200);
});

test('the service address comes from the enterprise namespace, and the row of the patch wins over it', async () => {
  const fromNamespace = host({ namespace: { serverUrl: ADDRESS }, row: {} });
  assert.equal((await call(fromNamespace.state.routes[0])).body.serverUrl, ADDRESS);
  const fromRow = host({ namespace: { serverUrl: ADDRESS }, row: { serverUrl: 'https://meeting.office.corp.example' } });
  assert.equal((await call(fromRow.state.routes[0])).body.serverUrl, 'https://meeting.office.corp.example');
  const fromHost = host({ namespace: {}, hostConfig: { serverUrl: ADDRESS } });
  assert.equal((await call(fromHost.state.routes[0])).body.serverUrl, ADDRESS);
});

test('without a service address the plugin still loads and the session says the service is not configured', async () => {
  const { state } = host({ namespace: {}, row: {} });
  const answered = await call(state.routes[0]);
  assert.equal(answered.status, 409);
  assert.equal(answered.body.code, 'MEETING_CONFIG_INCOMPLETE');
  assert.match(answered.body.message, /未配置/u);
  assert.deepEqual(state.logs, [['info', { event: 'meeting.session.refused', code: 'MEETING_CONFIG_INCOMPLETE' }]]);
});

test('a malformed address in the configuration is refused when the plugin starts, before anything is mounted', () => {
  assert.throws(() => host({ namespace: { serverUrl: `${ADDRESS}/room` }, row: {} }), (error) => error.code === 'MEETING_CONFIG_INVALID');
  assert.throws(() => host({ namespace: { serverUrl: ADDRESS, other: 1 }, row: {} }), (error) => error.code === 'MEETING_CONFIG_INVALID', 'an unknown key is refused as a malformed configuration');
  assert.equal(resolveConfig({ namespace: {}, row: {} }).serverUrl, undefined);
});

test('the employee is proved by the IAM session and the view together; anything else is MEETING_IAM_REQUIRED', async () => {
  const cases = {
    // null, not undefined: undefined would take the helper's default of a signed-in employee.
    'no IAM service': null,
    'IAM without the functions': { getSession: 'no', getView: 'no' },
    'a session read that throws': iamService({ getSession: () => { throw new Error('keystore locked'); } }),
    'a view read that throws': iamService({ getView: () => { throw new TypeError('strict context'); } }),
    'session not ready': iamService({ getSession: () => ({ status: 'expired', signedIn: true, principal: { issuer: 'https://iam.corp.example', subject: 'zhang.san' } }) }),
    'session signed out': iamService({ getSession: () => ({ status: 'ready', signedIn: false, principal: { issuer: 'https://iam.corp.example', subject: 'zhang.san' } }) }),
    'no issuer': iamService({ getSession: () => ({ status: 'ready', signedIn: true, principal: { subject: 'zhang.san' } }) }),
    'no subject': iamService({ getSession: () => ({ status: 'ready', signedIn: true, principal: { issuer: 'https://iam.corp.example' } }) }),
    'view not ready': iamService({ getView: () => ({ state: 'signed-out', signedIn: true, identity: { name: '张三' } }) }),
    'view signed out': iamService({ getView: () => ({ state: 'ready', signedIn: false, identity: { name: '张三' } }) }),
  };
  for (const [title, iam] of Object.entries(cases)) {
    const { state } = host({ namespace: { serverUrl: ADDRESS }, row: {}, iam });
    const answered = await call(state.routes[0]);
    assert.equal(answered.status, 403, title);
    assert.deepEqual(answered.body, { code: 'MEETING_IAM_REQUIRED', message: '请先在「设置 → 企业账号」登录' }, title);
    assert.equal(state.logs[0][1].code, 'MEETING_IAM_REQUIRED', title);
  }
  // The employee is checked before the address: a person not signed in is told that, even when nothing is configured.
  const { state } = host({ namespace: {}, row: {}, iam: null });
  assert.equal((await call(state.routes[0])).body.code, 'MEETING_IAM_REQUIRED');
});

test('the name others see is the account name; without one the account subject stands in', async () => {
  const subject = host({ namespace: { serverUrl: ADDRESS }, row: {}, iam: iamService({ getView: () => ({ state: 'ready', signedIn: true, identity: null }) }) });
  assert.equal((await call(subject.state.routes[0])).body.displayName, 'zhang.san');
  const blank = host({ namespace: { serverUrl: ADDRESS }, row: {}, iam: iamService({ getView: () => ({ state: 'ready', signedIn: true, identity: { name: '   ' } }) }) });
  assert.equal((await call(blank.state.routes[0])).body.displayName, 'zhang.san');
  const trimmed = host({ namespace: { serverUrl: ADDRESS }, row: {}, iam: iamService({ getView: () => ({ state: 'ready', signedIn: true, identity: { name: '  张三  ' } }) }) });
  assert.equal((await call(trimmed.state.routes[0])).body.displayName, '张三');
  const long = host({ namespace: { serverUrl: ADDRESS }, row: {}, iam: iamService({ getView: () => ({ state: 'ready', signedIn: true, identity: { name: '张'.repeat(300) } }) }) });
  assert.equal((await call(long.state.routes[0])).body.displayName.length, 64);
});

test('a restored sign-in without a profile in memory is asked for its profile once, and the session is read again afterwards', async () => {
  let asked = 0;
  const iam = iamService({
    getView: () => ({ state: 'ready', signedIn: true, identity: null }),
    resolveIdentityProfile: async () => { asked += 1; return { name: '张三' }; },
  });
  const { state } = host({ namespace: { serverUrl: ADDRESS }, row: {}, iam });
  assert.equal((await call(state.routes[0])).body.displayName, '张三');
  assert.equal(asked, 1);
  // Already in memory: not asked.
  const cached = host({ namespace: { serverUrl: ADDRESS }, row: {}, iam: iamService({ getView: () => ({ state: 'ready', signedIn: true, identity: { name: '张三' } }), resolveIdentityProfile: async () => { asked += 1; } }) });
  assert.equal((await call(cached.state.routes[0])).body.displayName, '张三');
  assert.equal(asked, 1);
  // The profile cannot be fetched: the subject stands in, and that is not an error.
  const failing = iamService({ getView: () => ({ state: 'ready', signedIn: true, identity: null }), resolveIdentityProfile: async () => { throw new Error('userinfo down'); } });
  assert.equal((await call(host({ namespace: { serverUrl: ADDRESS }, row: {}, iam: failing }).state.routes[0])).body.displayName, 'zhang.san');
  const empty = iamService({ getView: () => ({ state: 'ready', signedIn: true, identity: null }), resolveIdentityProfile: async () => undefined });
  assert.equal((await call(host({ namespace: { serverUrl: ADDRESS }, row: {}, iam: empty }).state.routes[0])).body.displayName, 'zhang.san');
});

test('a sign-in that changed while its profile was fetched proves nothing', async () => {
  let subject = 'zhang.san';
  const iam = iamService({
    getSession: () => ({ status: 'ready', signedIn: true, principal: { issuer: 'https://iam.corp.example', subject } }),
    getView: () => ({ state: 'ready', signedIn: true, identity: null }),
    resolveIdentityProfile: async () => { subject = 'li.si'; return { name: '张三' }; },
  });
  const { state } = host({ namespace: { serverUrl: ADDRESS }, row: {}, iam });
  const answered = await call(state.routes[0]);
  assert.equal(answered.body.code, 'MEETING_IAM_REQUIRED');
  assert.equal(answered.body.message.includes('张三'), false);
});

test('only the local owner reaches the session, and only with the intent header', async () => {
  const answer = async (connection, headers = INTENT) => call(host({ namespace: { serverUrl: ADDRESS }, row: {}, connection }).state.routes[0], { headers });
  assert.equal((await answer(OWNER, {})).status, 403);
  assert.equal((await answer(OWNER, {})).body.code, 'MEETING_FORBIDDEN');
  assert.equal((await answer(OWNER, { [INTENT_HEADER]: 'true' })).body.code, 'MEETING_FORBIDDEN');
  const other = await answer({ admit: () => ({ peer: { principal: { kind: 'user' } } }) });
  assert.equal(other.status, 403);
  assert.equal(other.body.code, 'MEETING_FORBIDDEN');
  assert.equal('displayName' in other.body, false);
  const anonymous = await answer({ admit: () => ({ rejection: 401 }) });
  assert.equal(anonymous.status, 401);
  assert.equal(anonymous.body.code, 'MEETING_AUTH_REQUIRED');
  const forbidden = await answer({ admit: () => ({ rejection: 403 }) });
  assert.equal(forbidden.body.code, 'MEETING_FORBIDDEN');
});

test('a connection seam that is missing, malformed, throwing or asynchronous is unavailable, and nothing is answered', async () => {
  const cases = {
    missing: null,
    'not an object': 'connection',
    'without admit': {},
    'admit throws': { admit: () => { throw new Error('binding missing'); } },
    'admit answers later': { admit: async () => ({ peer: { principal: { kind: 'owner' } } }) },
    'a malformed peer': { admit: () => ({ peer: null }) },
    'no answer': { admit: () => undefined },
  };
  for (const [title, connection] of Object.entries(cases)) {
    const answered = await call(host({ namespace: { serverUrl: ADDRESS }, row: {}, connection }).state.routes[0]);
    assert.equal(answered.status, 503, title);
    assert.equal(answered.body.code, 'MEETING_HOST_UNAVAILABLE', title);
    assert.deepEqual(Object.keys(answered.body).sort(), ['code', 'message'], title);
  }
});

test('the route serves GET /session and nothing else; admission comes before the answer about the path', async () => {
  const [route] = host({ namespace: { serverUrl: ADDRESS }, row: {} }).state.routes;
  for (const method of ['POST', 'PUT', 'DELETE', 'HEAD', 'OPTIONS']) {
    const answered = await call(route, { method });
    assert.equal(answered.status, 405, method);
    assert.equal(answered.body.code, 'MEETING_BAD_REQUEST', method);
  }
  for (const path of [API_PATH, `${API_PATH}/`, `${SESSION}/x`, `${API_PATH}/other`]) {
    const answered = await call(route, { path });
    assert.equal(answered.status, 404, path);
    assert.equal(answered.body.code, 'MEETING_BAD_REQUEST', path);
  }
  assert.equal((await call(route, { path: `${SESSION}?x=1` })).status, 200, 'a query string does not change the path');
  assert.equal((await call(route, { method: 'POST', headers: {} })).status, 403, 'a stray request learns nothing of the paths');
});

test('the Host log names what became of a session request and never an employee', async () => {
  const { state } = host({ namespace: { serverUrl: ADDRESS }, row: {} });
  await call(state.routes[0]);
  assert.deepEqual(state.logs, [['info', { event: 'meeting.session.served' }]]);
  assert.equal(JSON.stringify(state.logs).includes('张三'), false);
  assert.equal(JSON.stringify(state.logs).includes('zhang.san'), false);
  assert.equal(JSON.stringify(state.logs).includes(ADDRESS), false);

  const refused = host({ namespace: {}, row: {}, iam: null }).state;
  await call(refused.routes[0]);
  assert.deepEqual(refused.logs, [['info', { event: 'meeting.session.refused', code: 'MEETING_IAM_REQUIRED' }]]);
});

test('a logger that is missing or throwing changes nothing', async () => {
  const { ctx, state } = host({ namespace: { serverUrl: ADDRESS }, row: {} });
  ctx.logger = undefined;
  assert.equal((await call(state.routes[0])).status, 200);
  ctx.logger = { info() { throw new Error('closed log'); }, warn() { throw new Error('closed log'); } };
  assert.equal((await call(state.routes[0])).status, 200);
});

test('a failure of the route itself is an internal error: stated as that, with its cause only in the Host log', async () => {
  const seen = [];
  const route = createRoutes({
    session: async () => { throw new TypeError('store profile.sqlite is locked'); },
    getConnection: () => OWNER,
    report: (error) => seen.push(error),
  });
  const answered = await call({ handler: route });
  assert.equal(answered.status, 500);
  assert.deepEqual(answered.body, { code: 'MEETING_INTERNAL_ERROR', message: '会议插件发生内部错误' });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].code, 'MEETING_INTERNAL_ERROR');
  assert.match(seen[0].cause.message, /profile\.sqlite is locked/u);
  assert.equal(publicError(new RangeError('x')).code, 'MEETING_INTERNAL_ERROR');
  assert.equal(publicError(seen[0]), seen[0]);
});
