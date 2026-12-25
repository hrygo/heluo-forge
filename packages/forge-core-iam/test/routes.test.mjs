import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createIamRoutes } from '../src/routes.mjs';
import { IamError } from '../src/errors.mjs';
import { createManagedModelRuntime } from '../src/managed-models.mjs';
import { createGrantStore, createModelSelectionStore, GATEWAY_RECORD_KEY, GRANT_KEY, MODEL_SELECTION_KEY } from '../src/store.mjs';
import { createIamService } from './support/trusted-service.mjs';
import { createIamService as createUntrustedService } from '../src/service.mjs';
import { validateConfig } from '../src/config.mjs';
import { MemoryCredentials } from './support/memory-credentials.mjs';
import { startMockOidc } from './support/mock-oidc.mjs';
import { createAtomicGatewayFixture, seedGateway } from './support/atomic-gateway.mjs';

const view = {
  state: 'signed-out', configured: true, signedIn: false, canSignIn: true,
  missing: [], error: null, exclusive: 'ok', principal: null, accessExpiresAt: null,
};

function response() {
  const headers = {};
  let body = '';
  return {
    statusCode: 0,
    headers,
    headersSent: false,
    setHeader(name, value) { headers[name] = value; },
    end(value) { body = value; this.headersSent = true; },
    json() { return JSON.parse(body); },
    text() { return body; },
  };
}

function request(method, url, headers, body, remoteAddress = '127.0.0.1') {
  const req = new EventEmitter();
  req.method = method;
  req.url = url;
  req.headers = headers;
  req.socket = { remoteAddress };
  req.destroy = () => {};
  setImmediate(() => {
    if (body !== undefined) req.emit('data', Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)));
    req.emit('end');
  });
  return req;
}

async function call(handler, method, url, headers = {}, body, remoteAddress) {
  const res = response();
  await handler(request(method, url, headers, body, remoteAddress), res);
  return res;
}

// DSH Connection admits the request unless a test overrides it.
const OWNER_PEER = { principal: { kind: 'owner' } };
const ADMITTED = { admit: () => ({ peer: OWNER_PEER }) };

function routes(service, options = {}) {
  return createIamRoutes(service, { getConnection: () => ADMITTED, ...options });
}

function service(overrides = {}) {
  return {
    getView: () => view,
    startSignIn: async () => ({ view: { ...view, state: 'authenticating' }, authorizationUrl: 'https://iam.example/authorize' }),
    signOut: async () => ({ view, logoutUrl: null }),
    cancelSignIn: async () => ({ ...view, state: 'signed-out' }),
    handleCallback: async () => view,
    loadGatewayCredential: async () => ({ state: 'unconfigured' }),
    saveGatewayCredential: async () => ({ ...view, state: 'ready', gatewayCredential: { state: 'configured' } }),
    clearGatewayCredential: async () => ({ ...view, state: 'ready', gatewayCredential: { state: 'unconfigured' } }),
    ...overrides,
  };
}

test('the desktop sign-in URL is issued only for a desktop presentation request', async () => {
  let started = 0;
  const handler = routes(service({
    startSignIn: async () => {
      started++;
      return { authorizationUrl: 'https://iam.example/authorize' };
    },
  }), { loginPresentation: 'desktop' });
  const headers = { 'x-forge-iam-request': '1', 'content-type': 'application/json' };
  const browser = await call(handler, 'POST', '/api/forge-iam/sign-in', headers);
  assert.equal(browser.statusCode, 403);
  assert.equal(browser.json().error.code, 'IAM_DESKTOP_PRESENTATION_REQUIRED');
  assert.equal(browser.json().authorizationUrl, undefined);
  assert.equal(started, 0);
  const desktop = await call(handler, 'POST', '/api/forge-iam/sign-in', { ...headers, 'x-forge-iam-desktop': '1' });
  assert.equal(desktop.statusCode, 200);
  assert.equal(started, 1);
});

test('the callback route follows the configured path', async () => {
  let called = 0;
  const handler = routes(service({ handleCallback: async () => { called += 1; return view; } }), {
    callbackPath: '/custom/callback',
  });
  const hit = await call(handler, 'GET', '/custom/callback?code=x&state=y');
  assert.equal(hit.statusCode, 200);
  assert.equal(called, 1);
  const miss = await call(handler, 'GET', '/iam/callback?code=x&state=y');
  assert.equal(miss.statusCode, 404);
});

test('the callback completion signal waits for the response to finish or close', async () => {
  for (const event of ['finish', 'close']) {
    let drained = false;
    const handler = routes(service({
      handleCallback: async (_url, responseDone) => {
        void responseDone.then(() => { drained = true; });
      },
    }));
    const res = Object.assign(new EventEmitter(), response());
    await handler(request('GET', '/iam/callback?code=x&state=y'), res);
    assert.equal(res.statusCode, 200);
    assert.equal(drained, false);
    res.emit(event);
    await Promise.resolve();
    assert.equal(drained, true);
  }
});

test('the callback rejects a Host that differs from the live origin', async () => {
  const handler = routes(service(), { getOrigin: () => 'http://127.0.0.1:4567' });
  const callback = await call(handler, 'GET', '/iam/callback?code=x&state=y', { host: 'evil.example:4567' });
  assert.equal(callback.statusCode, 403);
  const good = await call(handler, 'GET', '/iam/callback?code=x&state=y', { host: '127.0.0.1:4567' });
  assert.equal(good.statusCode, 200);
});

test('callback route passes the live origin and exact path to the real service', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  const credentials = new MemoryCredentials();
  const origin = 'http://127.0.0.1:4567';
  const config = validateConfig({
    ...mock.endpoints, clientId: mock.clientId,
    redirectUri: `${origin}/iam/callback`,
  }).value;
  const iam = createIamService(config, { credentials, getOrigin: () => origin });
  const handler = routes(iam, { getOrigin: () => origin });
  const started = await iam.startSignIn();
  const authorization = await fetch(started.authorizationUrl, { redirect: 'manual' });
  const callback = new URL(authorization.headers.get('location'));
  const target = `${callback.pathname}${callback.search}`;
  assert.equal((await call(handler, 'GET', target, { host: '127.0.0.1:4568' })).statusCode, 403);
  assert.equal((await call(handler, 'GET', `http://localhost:4567${target}`, { host: '127.0.0.1:4567' })).statusCode, 403);
  assert.equal((await call(handler, 'GET', `/wrong${target}`, { host: '127.0.0.1:4567' })).statusCode, 404);
  assert.equal(mock.counts.token, 0);
  assert.equal((await call(handler, 'GET', target, { host: '127.0.0.1:4567' })).statusCode, 200);
  assert.equal(iam.getView().state, 'ready');
  assert.equal(mock.counts.token, 1);
});

test('unverified atomic store produces a safe 503 for sign-in', async () => {
  const credentials = new MemoryCredentials();
  const config = { issuer: 'https://iam.example', authorizationEndpoint: 'https://iam.example/authorize', tokenEndpoint: 'https://iam.example/token', jwksUri: 'https://iam.example/jwks', clientId: 'client', redirectUri: 'http://127.0.0.1:4567/iam/callback' };
  const handler = routes(createUntrustedService(config, { credentials }));
  const result = await call(handler, 'POST', '/api/forge-iam/sign-in', { 'x-forge-iam-request': '1', 'content-type': 'application/json' });
  assert.equal(result.statusCode, 503);
  assert.equal(result.json().error.code, 'IAM_ATOMIC_STORE_UNVERIFIED');
  assert.doesNotMatch(result.text(), /refresh-token|access-token/);
});

test('the API defers Host and Origin policy to DSH Connection', async () => {
  let seen = 0;
  const handler = routes(service(), {
    getConnection: () => ({
      admit({ headers }) {
        seen += 1;
        return headers.host === 'evil.example:4567' ? { rejection: 403 } : { peer: OWNER_PEER };
      },
    }),
  });
  const api = await call(handler, 'POST', '/api/forge-iam/sign-in', {
    'x-forge-iam-request': '1', 'content-type': 'application/json', host: 'evil.example:4567',
    origin: 'http://evil.example:4567', 'sec-fetch-site': 'same-origin',
  });
  assert.equal(api.statusCode, 403);
  assert.equal(seen, 1);
});

test('POST keeps the CSRF intent header and fetch metadata checks', async () => {
  const handler = routes(service(), { getOrigin: () => 'http://127.0.0.1:4567' });
  const res = await call(handler, 'POST', '/api/forge-iam/sign-in', {
    'x-forge-iam-request': '1', 'content-type': 'application/json',
    host: '127.0.0.1:4567', origin: 'https://evil.example', 'sec-fetch-site': 'cross-site',
  });
  assert.equal(res.statusCode, 403);
});

test('a rejected API request never reads the shared session', async () => {
  let reads = 0;
  const handler = routes(service({
    syncFromStore: async () => { reads += 1; },
    getView: () => { reads += 1; return { ...view, principal: 'E1001' }; },
  }), { getConnection: () => ({ admit: () => ({ rejection: 403 }) }) });
  const res = await call(handler, 'GET', '/api/forge-iam/view', { host: 'evil.example:4567' });
  assert.equal(res.statusCode, 403);
  assert.doesNotMatch(res.text(), /E1001/);
  assert.equal(reads, 0);
  const admitted = routes(service({
    syncFromStore: async () => { reads += 1; },
    getView: () => { reads += 1; return { ...view, principal: 'E1001' }; },
  }));
  const trusted = await call(admitted, 'GET', '/api/forge-iam/view', { host: '127.0.0.1:4567' });
  assert.equal(trusted.statusCode, 200);
  assert.equal(reads, 2);
});

test('origin lookup failure does not disable the callback Host check', async () => {
  for (const getOrigin of [() => undefined, () => 'not a URL', () => { throw new Error('not listening'); }]) {
    let called = false;
    const handler = routes(service({
      handleCallback: async () => { called = true; return view; },
    }), { getOrigin });
    const headers = { host: 'evil.example:4567', origin: 'http://evil.example:4567' };
    assert.equal((await call(handler, 'GET', '/iam/callback?code=x&state=y', headers)).statusCode, 403);
    assert.equal(called, false);
  }
});

test('GET view syncs the shared record before returning a snapshot', async () => {
  let synced = 0;
  const res = await call(routes(service({ syncFromStore: async () => { synced += 1; } })), 'GET', '/api/forge-iam/view');
  assert.equal(res.statusCode, 200);
  assert.equal(synced, 1);
});

test('GET view returns the non-secret service snapshot', async () => {
  const res = await call(routes(service()), 'GET', '/api/forge-iam/view');
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().state, 'signed-out');
  assert.equal('accessToken' in res.json(), false);
  assert.equal('refreshToken' in res.json(), false);
});

test('sign-in requires the custom request header', async () => {
  const handler = routes(service());
  const missing = await call(handler, 'POST', '/api/forge-iam/sign-in');
  assert.equal(missing.statusCode, 403);
  assert.equal(missing.json().error.code, 'IAM_REQUEST_HEADER_REQUIRED');
  const ok = await call(handler, 'POST', '/api/forge-iam/sign-in', { 'x-forge-iam-request': '1', 'content-type': 'application/json', host: '127.0.0.1:4567' });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().view.state, 'authenticating');
  assert.equal(ok.json().authorizationUrl, 'https://iam.example/authorize');
});

test('sign-in error status is mapped without leaking tokens', async () => {
  const handler = routes(service({
    startSignIn: async () => { throw Object.assign(new Error('nope'), { code: 'IAM_UNREACHABLE', details: {} }); },
  }));
  const res = await call(handler, 'POST', '/api/forge-iam/sign-in', { 'x-forge-iam-request': '1', 'content-type': 'application/json', host: '127.0.0.1:4567' });
  assert.equal(res.statusCode, 502);
  assert.equal(res.json().error.code, 'IAM_UNREACHABLE');
});

test('sign-out returns the view and optional logout URL', async () => {
  const handler = routes(service({
    signOut: async () => ({ view, logoutUrl: 'https://iam.example/logout' }),
  }));
  const res = await call(handler, 'POST', '/api/forge-iam/sign-out', { 'x-forge-iam-request': '1', 'content-type': 'application/json', host: '127.0.0.1:4567' });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().view.state, 'signed-out');
  assert.equal(res.json().logoutUrl, 'https://iam.example/logout');
});

test('sign-out unknown suppresses logout URL and reports unavailable', async () => {
  const handler = routes(service({
    signOut: async () => ({ view: { ...view, state: 'error', error: 'IAM_CREDENTIALS_CLEAR_FAILED' }, revocation: 'unknown', logoutUrl: 'https://iam.example/logout' }),
  }));
  const res = await call(handler, 'POST', '/api/forge-iam/sign-out', { 'x-forge-iam-request': '1', 'content-type': 'application/json', host: '127.0.0.1:4567' });
  assert.equal(res.statusCode, 503);
  assert.equal(res.json().error.code, 'IAM_CREDENTIALS_CLEAR_FAILED');
  assert.equal(res.json().revocation, 'unknown');
  assert.equal(res.json().logoutUrl, null);
  assert.equal('accessToken' in res.json(), false);
  assert.equal('refreshToken' in res.json(), false);
});

test('sign-out preserves an unconfirmed remote revocation warning', async () => {
  const handler = routes(service({
    signOut: async () => ({ view: { ...view, error: 'IAM_REVOCATION_FAILED' }, revocation: 'failed', logoutUrl: null }),
  }));
  const res = await call(handler, 'POST', '/api/forge-iam/sign-out', { 'x-forge-iam-request': '1', 'content-type': 'application/json', host: '127.0.0.1:4567' });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().view.error, 'IAM_REVOCATION_FAILED');
  assert.equal(res.json().revocation, 'failed');
});

test('cancel is a POST with the request header and returns the view', async () => {
  const handler = routes(service());
  const missing = await call(handler, 'POST', '/api/forge-iam/cancel');
  assert.equal(missing.statusCode, 403);
  const ok = await call(handler, 'POST', '/api/forge-iam/cancel', { 'x-forge-iam-request': '1', 'content-type': 'application/json', host: '127.0.0.1:4567' });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().view.state, 'signed-out');
});

test('callback success and failure are HTML and do not expose details', async () => {
  const handler = routes(service());
  const success = await call(handler, 'GET', '/iam/callback?code=c&state=s');
  assert.equal(success.statusCode, 200);
  assert.match(success.text(), /登录完成/);
  assert.doesNotMatch(success.text(), /access|refresh/i);
  assert.match(success.text(), /name="viewport"/);
  assert.match(success.text(), /<title>小原 Work · 登录完成<\/title>/u);
  assert.match(success.text(), /企业统一认证已完成/u);
  assert.match(success.text(), /返回小原 Work/);
  assert.doesNotMatch(success.text(), /DeepSeek Harness/i);
  assert.match(success.text(), /class="brand-name">小原 <span class="brand-work">Work<\/span>/u);
  assert.match(success.text(), /@media \(prefers-color-scheme: dark\)/);
  assert.match(success.text(), /--dsw-alias-bg-layer-1/);
  // The success page ships exactly one nonce-guarded script: it can close a
  // dedicated login window and nothing else.
  const csp = success.headers['content-security-policy'];
  const nonce = /script-src 'nonce-([^']+)'/u.exec(csp)?.[1];
  assert.ok(nonce, 'the closeable page must declare a script nonce');
  assert.match(success.text(), new RegExp(`<script nonce="${nonce.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}">`, 'u'));
  assert.equal((success.text().match(/<script\b/gu) ?? []).length, 1);
  assert.doesNotMatch(success.text(), /<script[^>]+src=|unsafe-inline[^;]*script/u);
  assert.equal(success.headers['referrer-policy'], 'no-referrer');
  assert.doesNotMatch(success.text(), /<link\b|<img\b/i);
  assert.doesNotMatch(success.text(), /code=c|state=s/);
  // The dedicated window is named by the client; the working tab is not.
  assert.match(success.text(), /window\.name === 'dsh-iam-login'/);

  const failure = routes(service({
    handleCallback: async () => { throw Object.assign(new Error('bad'), { code: 'IAM_STATE_MISMATCH' }); },
  }));
  const failed = await call(failure, 'GET', '/iam/callback?code=c&state=s');
  assert.equal(failed.statusCode, 400);
  assert.match(failed.text(), /登录失败/);
  assert.match(failed.text(), /<title>小原 Work · 登录失败<\/title>/u);
  assert.match(failed.text(), /企业统一认证未完成/u);
  assert.match(failed.text(), /返回小原 Work/);
  assert.doesNotMatch(failed.text(), /DeepSeek Harness/i);
  assert.match(failed.text(), /class="brand-name">小原 <span class="brand-work">Work<\/span>/u);
  assert.doesNotMatch(failed.text(), /登录成功|登录已完成/);
  assert.doesNotMatch(failed.text(), /state mismatch|IAM_STATE_MISMATCH/i);
  // A failed attempt never auto-closes or pretends to be done: no script, and
  // the CSP stays as narrow as before.
  assert.doesNotMatch(failed.text(), /<script\b/u);
  assert.equal(failed.headers['content-security-policy'], "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
  assert.doesNotMatch(failed.text(), /关闭此页/u);
});

// An ID token whose time claims fail validation is a sign-in the person has to
// redo, most often after fixing the device clock. The three clock codes are
// registered in ERROR_STATUS, so they reach the browser as 401 instead of the
// 500 reserved for an unknown code, and the JSON API keeps the exact cause
// instead of flattening it into IAM_INTERNAL. The person is still in the system
// browser when the callback page arrives, so for these three codes the page
// carries one fixed next step; it still names no code and no detail, and every
// other failure keeps the generic page.
test('clock-related ID token failures answer 401, keep their code and name the first check', async () => {
  for (const code of ['IAM_ID_TOKEN_ISSUED_AT', 'IAM_ID_TOKEN_NOT_BEFORE', 'IAM_ID_TOKEN_EXPIRED']) {
    const handler = routes(service({
      handleCallback: async () => { throw Object.assign(new Error('clock'), { code }); },
    }));
    const page = await call(handler, 'GET', '/iam/callback?code=c&state=s');
    assert.equal(page.statusCode, 401, code);
    assert.match(page.text(), /登录失败/);
    assert.doesNotMatch(page.text(), /clock|IAM_ID_TOKEN/u);
    assert.match(page.text(), /身份令牌的时间校验未通过。常见原因是本机系统时间与企业认证服务器偏差过大/u, code);
    assert.match(page.text(), /请先校准系统时间与时区，再回到小原 Work 重新登录。如仍失败，请联系管理员/u, code);
    // It is still a failure page: nothing auto-closes it and no script ships.
    assert.doesNotMatch(page.text(), /<script\b|关闭此页/u);
    assert.equal(page.headers['content-security-policy'], "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
    const api = routes(service({
      getView: () => view,
      getSession: async () => { throw Object.assign(new Error('clock'), { code }); },
    }));
    const body = await call(api, 'GET', '/api/forge-iam/session', { host: '127.0.0.1:4567' });
    assert.equal(body.statusCode, 401, code);
    assert.equal(body.json().error.code, code);
  }
  const other = routes(service({
    handleCallback: async () => { throw Object.assign(new Error('bad'), { code: 'IAM_STATE_MISMATCH' }); },
  }));
  const generic = await call(other, 'GET', '/iam/callback?code=c&state=s');
  assert.equal(generic.statusCode, 400);
  assert.match(generic.text(), /回到小原 Work 后重新尝试登录。/u);
  assert.doesNotMatch(generic.text(), /校准系统时间/u);
});

test('every closeable page mints its own nonce and keeps the button honest', async () => {
  const first = await call(routes(service()), 'GET', '/iam/callback?code=c&state=s');
  const second = await call(routes(service()), 'GET', '/iam/callback?code=c&state=s');
  const nonceOf = (response) => /script-src 'nonce-([^']+)'/u.exec(response.headers['content-security-policy'])?.[1];
  assert.ok(nonceOf(first) && nonceOf(second));
  assert.notEqual(nonceOf(first), nonceOf(second), 'each response must mint a fresh nonce');
  // The close button is wired, and a refused close falls back to the manual
  // instruction instead of leaving an action with no feedback.
  for (const response of [first, second]) {
    const text = response.text();
    assert.match(text, /id="fiam-close"/u);
    assert.match(text, /addEventListener\('click', attempt\)/u);
    assert.match(text, /浏览器不允许本页自行关闭，请手动关闭此标签页。/u);
    assert.match(text, /if \(!window\.closed\) advise\(\)/u);
    // Only a window this client opened is allowed to close itself; a working
    // tab that reached this page by navigation is left open.
    assert.match(text, /dedicated = window\.name === 'dsh-iam-login'/u);
    assert.match(text, /if \(dedicated\) attempt\(\)/u);
    // The button must obey the same ownership rule as the automatic close:
    // a working tab that another page opened by script is never closed here.
    assert.match(text, /if \(!dedicated\) \{ advise\(\); return; \}/u);
    assert.match(text, /function attempt\(\) \{[^}]*if \(!dedicated\)/u);
    assert.doesNotMatch(text, /window\.opener/u);
    assert.doesNotMatch(text, /location\.href|location\.replace|window\.open/u);
  }
});

test('methods and unknown paths are rejected without leaking internals', async () => {
  const handler = routes(service());
  const wrongMethod = await call(handler, 'GET', '/api/forge-iam/sign-in');
  assert.equal(wrongMethod.statusCode, 405);
  const missing = await call(handler, 'GET', '/api/forge-iam/nope');
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.json().error.code, 'IAM_NOT_FOUND');
});
test('POST rejects cross-site fetch metadata even with a matching Host', async () => {
  const handler = routes(service(), { getOrigin: () => 'http://127.0.0.1:4567' });
  const res = await call(handler, 'POST', '/api/forge-iam/sign-in', {
    'x-forge-iam-request': '1', 'content-type': 'application/json', host: '127.0.0.1:4567',
    'sec-fetch-site': 'cross-site',
  });
  assert.equal(res.statusCode, 403);
});

test('POST requests reject cross-site origin and non-JSON content', async () => {
  const handler = routes(service());
  const crossSite = await call(handler, 'POST', '/api/forge-iam/sign-in', {
    'x-forge-iam-request': '1', 'content-type': 'application/json', host: '127.0.0.1:4567',
    origin: 'https://evil.example', 'sec-fetch-site': 'cross-site',
  });
  assert.equal(crossSite.statusCode, 403);
  const form = await call(handler, 'POST', '/api/forge-iam/sign-in', {
    'x-forge-iam-request': '1', 'content-type': 'application/x-www-form-urlencoded', host: '127.0.0.1:4567',
  });
  assert.equal(form.statusCode, 403);
});

test('the management API requires DSH Connection authentication', async () => {
  let reads = 0;
  let mutations = 0;
  const handler = routes(service({
    getView: () => { reads += 1; return view; },
    signOut: async () => { mutations += 1; return { view }; },
  }), { getConnection: () => ({ admit: () => ({ rejection: 401 }) }) });
  const read = await call(handler, 'GET', '/api/forge-iam/view', { host: '127.0.0.1:4567' });
  assert.equal(read.statusCode, 401);
  assert.equal(read.json().error.code, 'IAM_UNAUTHENTICATED');
  const write = await call(handler, 'POST', '/api/forge-iam/sign-out', {
    'x-forge-iam-request': '1', 'content-type': 'application/json', host: '127.0.0.1:4567',
  });
  assert.equal(write.statusCode, 401);
  assert.equal(reads, 0);
  assert.equal(mutations, 0);
});

test('the management API fails closed when Connection is unavailable', async () => {
  let reads = 0;
  const handler = routes(service({ getView: () => { reads += 1; return view; } }), {
    getConnection: () => undefined,
  });
  const res = await call(handler, 'GET', '/api/forge-iam/view', { host: '127.0.0.1:4567' });
  assert.equal(res.statusCode, 503);
  assert.equal(res.json().error.code, 'IAM_CONNECTION_UNAVAILABLE');
  assert.equal(reads, 0);
});

test('the management API admits a request the 0.3.0 Connection seam accepts for the owner', async () => {
  let reads = 0;
  const handler = routes(service({ getView: () => { reads += 1; return view; } }), {
    getConnection: () => ({ admit: () => ({ peer: OWNER_PEER }) }),
  });
  const res = await call(handler, 'GET', '/api/forge-iam/view', { host: '127.0.0.1:4567' });
  assert.equal(res.statusCode, 200);
  assert.equal(reads, 1);
});

test('the 0.3.0 Connection rejection is passed through', async () => {
  const handler = routes(service(), {
    getConnection: () => ({ admit: () => ({ rejection: 401 }) }),
  });
  const res = await call(handler, 'GET', '/api/forge-iam/view');
  assert.equal(res.statusCode, 401);
  assert.equal(res.json().error.code, 'IAM_UNAUTHENTICATED');
});

test('a missing 0.3.0 Connection seam fails closed without a credential-only fallback', async () => {
  const rejecting = routes(service(), {
    getConnection: () => ({ admit: () => ({ rejection: 503 }) }),
  });
  const unavailable = await call(rejecting, 'GET', '/api/forge-iam/view');
  assert.equal(unavailable.statusCode, 503);
  assert.equal(unavailable.json().error.code, 'IAM_CONNECTION_UNAVAILABLE');
  const bare = routes(service(), { getConnection: () => ({ authentication: { authenticate: () => ({ peer: OWNER_PEER }) } }) });
  const missing = await call(bare, 'GET', '/api/forge-iam/view');
  assert.equal(missing.statusCode, 503);
  const asynchronous = routes(service(), {
    getConnection: () => ({ admit: () => Promise.resolve({ peer: OWNER_PEER }) }),
  });
  const asyncRes = await call(asynchronous, 'GET', '/api/forge-iam/view');
  assert.equal(asyncRes.statusCode, 503);
});

test('a throwing Connection check fails closed', async () => {
  const handler = routes(service(), {
    getConnection: () => ({ admit() { throw new Error('boom'); } }),
  });
  const res = await call(handler, 'GET', '/api/forge-iam/view', { host: '127.0.0.1:4567' });
  assert.equal(res.statusCode, 503);
});

test('the management API prefers the 0.3.0 Connection admission', async () => {
  let seen;
  const handler = routes(service(), {
    getConnection: () => ({
      admit(request) {
        seen = request;
        return { peer: OWNER_PEER };
      },
      connection: { admit() { throw new Error('nested connection must not run when the bound admit answers'); } },
      authentication: { authenticate: () => { throw new Error('credential-only authentication must not run'); } },
    }),
  });
  const res = await call(handler, 'GET', '/api/forge-iam/view', { host: '127.0.0.1:4567' });
  assert.equal(res.statusCode, 200);
  assert.equal(seen.headers.host, '127.0.0.1:4567');
});

test('the 0.3.0 Connection admission rejection is passed through', async () => {
  const handler = routes(service(), {
    getConnection: () => ({ admit: () => ({ rejection: 403 }) }),
  });
  const res = await call(handler, 'GET', '/api/forge-iam/view');
  assert.equal(res.statusCode, 403);
  assert.equal(res.json().error.code, 'IAM_UNAUTHENTICATED');
});

test('an unavailable 0.3.0 Connection admission fails closed', async () => {
  const throwing = routes(service(), {
    getConnection: () => ({ admit() { throw new Error('boom'); } }),
  });
  const thrown = await call(throwing, 'GET', '/api/forge-iam/view');
  assert.equal(thrown.statusCode, 503);
  const asynchronous = routes(service(), {
    getConnection: () => ({ admit: () => Promise.resolve({ peer: OWNER_PEER }) }),
  });
  const asyncRes = await call(asynchronous, 'GET', '/api/forge-iam/view');
  assert.equal(asyncRes.statusCode, 503);
  assert.equal(asyncRes.json().error.code, 'IAM_CONNECTION_UNAVAILABLE');
});

test('a throwing Connection method getter is unavailable before any IAM operation', async () => {
  let operations = 0;
  const connection = Object.defineProperty({}, 'admit', {
    get() { throw new Error('synthetic method lookup failure'); },
  });
  const handler = routes(service({ getView: () => { operations++; return view; } }), { getConnection: () => connection });
  const res = await call(handler, 'GET', '/api/forge-iam/view');
  assert.equal(res.statusCode, 503);
  assert.equal(res.json().error.code, 'IAM_CONNECTION_UNAVAILABLE');
  assert.equal(operations, 0);
});

for (const [label, result] of [
  ['false', () => false], ['null', () => null], ['zero', () => 0],
  ['empty string', () => ''], ['string status', () => '401'], ['unexpected status', () => 200],
  ['object', () => ({ admitted: true })], ['NaN', () => NaN],
  ['async admission', () => Promise.resolve(undefined)],
  ['async rejection', () => Promise.reject(new Error('synthetic auth failure'))],
]) {
  test(`Connection ${label} result rejects management requests before any IAM operation`, async () => {
    let operations = 0;
    const count = () => { operations++; return view; };
    const handler = routes(service({
      getView: count, syncFromStore: async () => count(), loadGatewayCredential: async () => count(),
      startSignIn: async () => count(), signOut: async () => count(), cancelSignIn: async () => count(),
      saveGatewayCredential: async () => count(), clearGatewayCredential: async () => count(),
    }), { getConnection: () => ({ admit: result }) });
    for (const [method, path] of [
      ['GET', '/view'], ['POST', '/sign-in'], ['POST', '/sign-out'], ['POST', '/cancel'],
      ['GET', '/credential'], ['PUT', '/credential'], ['DELETE', '/credential'],
    ]) {
      const response = await call(handler, method, `/api/forge-iam${path}`, {
        'x-forge-iam-request': '1', 'content-type': 'application/json',
      }, { key: 'synthetic' });
      assert.equal(response.statusCode, 503, `${method} ${path}`);
      assert.equal(response.json().error.code, 'IAM_CONNECTION_UNAVAILABLE');
      assert.equal(response.headers['cache-control'], 'no-store');
    }
    assert.equal(operations, 0);
    await new Promise(setImmediate);
  });
}

test('the OIDC callback does not require a DSH browser session', async () => {
  const handler = routes(service(), { getConnection: () => ({ admit: () => ({ rejection: 401 }) }) });
  const res = await call(handler, 'GET', '/iam/callback?code=c&state=s', { host: '127.0.0.1:4567' });
  assert.equal(res.statusCode, 200);
  assert.match(res.text(), /登录完成/);
});

const MUTATION = { 'x-forge-iam-request': '1', 'content-type': 'application/json' };

test('the credential API saves a key without echoing it', async () => {
  let saved;
  const handler = routes(service({
    saveGatewayCredential: async (input) => {
      saved = input;
      return { ...view, state: 'ready', gatewayCredential: { state: 'configured' } };
    },
  }));
  const key = `uag-${'a'.repeat(32)}`;
  const res = await call(handler, 'PUT', '/api/forge-iam/credential', MUTATION, { key, deviceLabel: ' 工作站-01 ' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(saved, { key, deviceLabel: ' 工作站-01 ' });
  assert.equal(res.text().includes(key), false);
  assert.equal(res.json().view.gatewayCredential.state, 'configured');
});

test('a delayed onboarding credential cannot overwrite a new login of the same account', async t => {
  const issuer = 'https://iam.corp.example';
  const subject = 'same-person';
  const baseURL = 'https://gateway.corp.example/v1';
  const credentials = new MemoryCredentials();
  const grants = createGrantStore(credentials);
  const now = Date.now();
  const grant = {
    version: 1, sessionInstanceId: Buffer.alloc(32, 7).toString('base64url'),
    issuer, subject, clientId: 'dsh-desktop', scope: 'openid',
    accessToken: 'synthetic-access', refreshToken: 'synthetic-refresh',
    obtainedAt: new Date(now).toISOString(), accessExpiresAt: new Date(now + 300_000).toISOString(),
  };
  await grants.write(grant);
  const iam = createIamService({
    issuer, clientId: grant.clientId, redirectUri: 'http://127.0.0.1:4567/iam/callback',
    authorizationEndpoint: `${issuer}/authorize`, tokenEndpoint: `${issuer}/token`, jwksUri: `${issuer}/jwks`,
    managedModels: { baseURL },
  }, { credentials, ...createAtomicGatewayFixture(credentials).options });
  t.after(() => iam.dispose());
  await iam.hydrate();
  const handler = routes(iam);
  const save = body => call(handler, 'PUT', '/api/forge-iam/credential', MUTATION, body);
  const delayed = { key: 'synthetic-old-gateway-key', baseURL, expectedPrincipal: subject, expectedSessionBinding: iam.getView().sessionBinding };
  assert.ok(delayed.expectedSessionBinding);

  await grants.write({ ...grant, sessionInstanceId: Buffer.alloc(32, 8).toString('base64url') });
  await iam.syncFromStore();
  const expectedSessionBinding = iam.getView().sessionBinding;
  assert.notEqual(expectedSessionBinding, delayed.expectedSessionBinding);
  const fresh = await save({ ...delayed, expectedSessionBinding, key: 'synthetic-new-gateway-key' });
  assert.equal(fresh.statusCode, 200, fresh.text());
  const stored = await credentials.readRecord(GATEWAY_RECORD_KEY);
  assert.ok(stored);

  const late = await save(delayed);
  assert.equal(late.statusCode, 409);
  assert.equal(late.json().error.code, 'IAM_GATEWAY_CHANGED');
  assert.deepEqual(await credentials.readRecord(GATEWAY_RECORD_KEY), stored);
});

test('the credential API rejects a malformed key', async () => {
  const handler = routes(service({
    saveGatewayCredential: async () => {
      const error = new Error('invalid');
      error.code = 'IAM_GATEWAY_KEY_INVALID';
      throw error;
    },
  }));
  const res = await call(handler, 'PUT', '/api/forge-iam/credential', MUTATION, { key: 'oops' });
  assert.equal(res.statusCode, 400);
  assert.equal(res.json().error.code, 'IAM_GATEWAY_KEY_INVALID');
});

test('credential writes require the CSRF header and a JSON body', async () => {
  const handler = routes(service());
  assert.equal((await call(handler, 'PUT', '/api/forge-iam/credential', {}, { key: 'x' })).statusCode, 403);
  assert.equal((await call(handler, 'DELETE', '/api/forge-iam/credential', {})).statusCode, 403);
  const noKey = await call(handler, 'PUT', '/api/forge-iam/credential', MUTATION, { deviceLabel: 'x' });
  assert.equal(noKey.statusCode, 400);
  assert.equal(noKey.json().error.code, 'IAM_REQUEST_INVALID');
  const notJson = await call(handler, 'PUT', '/api/forge-iam/credential', MUTATION, '{not json');
  assert.equal(notJson.statusCode, 400);
  assert.equal(notJson.json().error.code, 'IAM_REQUEST_INVALID');
});

test('an oversized credential body is rejected before parsing', async () => {
  const handler = routes(service());
  const oversized = JSON.stringify({ key: 'x'.repeat(9 * 1024) });
  const res = await call(handler, 'PUT', '/api/forge-iam/credential', MUTATION, oversized);
  assert.equal(res.statusCode, 413);
  assert.equal(res.json().error.code, 'IAM_REQUEST_TOO_LARGE');
});

test('the credential API reads and clears the stored credential', async () => {
  let cleared = 0;
  const handler = routes(service({
    loadGatewayCredential: async () => ({ state: 'configured' }),
    getView: () => ({ ...view, state: 'ready', gatewayCredential: { state: 'configured', deviceLabel: '工作站-01' } }),
    clearGatewayCredential: async () => {
      cleared += 1;
      return { ...view, state: 'ready', gatewayCredential: { state: 'unconfigured' } };
    },
  }));
  const read = await call(handler, 'GET', '/api/forge-iam/credential');
  assert.equal(read.statusCode, 200);
  assert.equal(read.json().credential.deviceLabel, '工作站-01');
  const deleted = await call(handler, 'DELETE', '/api/forge-iam/credential', MUTATION);
  assert.equal(deleted.statusCode, 200);
  assert.equal(cleared, 1);
  assert.equal(deleted.json().view.gatewayCredential.state, 'unconfigured');
});

test('the credential API rejects unsupported methods', async () => {
  const res = await call(routes(service()), 'POST', '/api/forge-iam/credential', MUTATION, {});
  assert.equal(res.statusCode, 405);
  assert.equal(res.headers.allow, 'GET, PUT, DELETE');
});

test('the session route returns identity and never a token', async () => {
  const session = {
    status: 'ready',
    signedIn: true,
    principal: { issuer: 'https://iam.corp.example', subject: 'E1001' },
    accessExpiresAt: '2026-11-04T02:00:00.000Z',
    scope: 'openid profile',
  };
  const handler = routes(service({ getSession: () => session }));
  const res = await call(handler, 'GET', '/api/forge-iam/session');
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.deepEqual(res.json(), session);
  assert.doesNotMatch(res.text(), /accessToken|refreshToken|eyJ/u);

  const wrongMethod = await call(handler, 'POST', '/api/forge-iam/session');
  assert.equal(wrongMethod.statusCode, 405);
  assert.equal(wrongMethod.headers.allow, 'GET');
});

test('the session route is refused when the connection seam is unavailable', async () => {
  const handler = createIamRoutes(service({ getSession: () => ({ status: 'ready' }) }), { getConnection: () => undefined });
  const res = await call(handler, 'GET', '/api/forge-iam/session');
  assert.equal(res.statusCode, 503);
  assert.equal(res.json().error.code, 'IAM_CONNECTION_UNAVAILABLE');
});

test('the token route requires the request header and returns expiry only', async () => {
  const handler = routes(service({
    getAccessToken: async () => 'placeholder-access-token',
    getSession: () => ({ status: 'ready', signedIn: true, accessExpiresAt: '2026-11-04T02:00:00.000Z' }),
  }));
  const missingHeader = await call(handler, 'POST', '/api/forge-iam/token', { 'content-type': 'application/json' }, {});
  assert.equal(missingHeader.statusCode, 403);

  const ok = await call(handler, 'POST', '/api/forge-iam/token',
    { 'content-type': 'application/json', 'x-forge-iam-request': '1' }, {});
  assert.equal(ok.statusCode, 200);
  assert.deepEqual(ok.json(), { token: 'placeholder-access-token', expiresAt: '2026-11-04T02:00:00.000Z' });
  assert.equal(ok.headers['cache-control'], 'no-store');

  const wrongMethod = await call(handler, 'GET', '/api/forge-iam/token', { 'x-forge-iam-request': '1' });
  assert.equal(wrongMethod.statusCode, 405);
  assert.equal(wrongMethod.headers.allow, 'POST');
});

test('the token route reports a signed-out session as 401 without a token', async () => {
  const handler = routes(service({
    getAccessToken: async () => { const error = new Error('not signed in'); error.code = 'IAM_NOT_SIGNED_IN'; throw error; },
  }));
  const res = await call(handler, 'POST', '/api/forge-iam/token',
    { 'content-type': 'application/json', 'x-forge-iam-request': '1' }, {});
  assert.equal(res.statusCode, 401);
  assert.equal(res.json().error.code, 'IAM_NOT_SIGNED_IN');
  assert.doesNotMatch(res.text(), /placeholder-access-token/u);
});

test('the bridge admits only a loopback caller holding the capability', async () => {
  const handler = routes(
    service({
      getAccessToken: async () => 'placeholder-bridge-token',
      getSession: () => ({ status: 'ready', accessExpiresAt: '2026-11-04T02:00:00.000Z' }),
    }),
    { getBridgeSecret: async () => 'placeholder-capability' },
  );

  for (const scheme of ['Bearer', 'bearer', 'bEaReR']) {
    const ok = await call(handler, 'POST', '/api/forge-iam/bridge/token',
      { authorization: `${scheme} placeholder-capability` });
    assert.equal(ok.statusCode, 200, scheme);
    assert.deepEqual(ok.json(), { token: 'placeholder-bridge-token', expiresAt: '2026-11-04T02:00:00.000Z' });
    assert.equal(ok.headers['cache-control'], 'no-store');
  }

  for (const capability of ['wrong-capability', 'placeholder-Capability']) {
    const wrong = await call(handler, 'POST', '/api/forge-iam/bridge/token',
      { authorization: `bEaReR ${capability}` });
    assert.equal(wrong.statusCode, 401);
    assert.equal(wrong.json().error.code, 'IAM_BRIDGE_UNAUTHORIZED');
  }

  const remote = await call(handler, 'POST', '/api/forge-iam/bridge/token',
    { authorization: 'Bearer placeholder-capability' }, undefined, '203.0.113.7');
  assert.equal(remote.statusCode, 403);
  assert.equal(remote.json().error.code, 'IAM_BRIDGE_FORBIDDEN');

  const missing = await call(handler, 'POST', '/api/forge-iam/bridge/token', {});
  assert.equal(missing.statusCode, 401);
  assert.doesNotMatch(missing.text(), /placeholder-bridge-token/u);
});

test('the bridge fails closed when no capability is available', async () => {
  const handler = routes(service({ getAccessToken: async () => 'placeholder-bridge-token' }),
    { getBridgeSecret: async () => undefined });
  const res = await call(handler, 'POST', '/api/forge-iam/bridge/token', { authorization: 'Bearer anything' });
  assert.equal(res.statusCode, 503);
  assert.equal(res.json().error.code, 'IAM_CREDENTIALS_UNAVAILABLE');
});

test('the events route streams the same non-sensitive projection as the view', async () => {
  const sampledAt = Date.now();
  const sampledMonotonicAt = 4125.5;
  const current = Object.defineProperties({ state: 'ready', signedIn: true, principal: { issuer: 'https://iam.corp.example', subject: 'E1001' } },
    { sampledAt: { value: sampledAt }, sampledMonotonicAt: { value: sampledMonotonicAt } });
  const handler = routes(service({
    getView: () => current,
    refreshGatewayModels: async () => ({}),
    watch: async function* watch() {
      yield { state: 'signed-out', signedIn: false };
      yield current;
    },
  }));
  const req = request('GET', '/api/forge-iam/events', {});
  const res = {
    statusCode: 0,
    headers: {},
    headersSent: false,
    body: '',
    setHeader(name, value) { this.headers[name] = value; },
    write(chunk) { this.body += chunk; },
    end() { this.headersSent = true; },
  };
  await handler(req, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['content-type'], 'text/event-stream; charset=utf-8');
  assert.equal(res.headers['cache-control'], 'no-store');
  const frames = res.body.split('\n\n').filter(Boolean).map((frame) => JSON.parse(frame.replace(/^data: /u, '')));
  assert.deepEqual(frames.map((frame) => frame.state), ['signed-out', 'ready']);
  assert.equal(frames[1].sampledAt, sampledAt);
  assert.equal(frames[1].sampledMonotonicAt, sampledMonotonicAt);
  assert.deepEqual((await call(handler, 'GET', '/api/forge-iam/view')).json(), frames[1]);
  assert.deepEqual((await call(handler, 'GET', '/api/forge-iam/models')).json().view, frames[1]);
  assert.doesNotMatch(res.body, /token|eyJ/iu);

  const wrongMethod = await call(handler, 'POST', '/api/forge-iam/events');
  assert.equal(wrongMethod.statusCode, 405);
  assert.equal(wrongMethod.headers.allow, 'GET');
});

test('a model-access failure keeps its own code and status', async () => {
  for (const [thrown, status, code] of [
    [new IamError('ENTERPRISE_GATEWAY_UNAVAILABLE', '暂时无法连接企业模型，请稍后重试。'), 502, 'ENTERPRISE_GATEWAY_UNAVAILABLE'],
    [new IamError('ENTERPRISE_GATEWAY_STREAM_START_INTERRUPTED', '企业模型已接收请求，回答开始前连接中断。'), 502, 'ENTERPRISE_GATEWAY_STREAM_START_INTERRUPTED'],
    [new IamError('ENTERPRISE_GATEWAY_STREAM_INTERRUPTED', '企业模型的回答中途断开。'), 502, 'ENTERPRISE_GATEWAY_STREAM_INTERRUPTED'],
    [new IamError('ENTERPRISE_MODEL_CATALOG_INVALID', '网关返回的模型列表无法识别。'), 502, 'ENTERPRISE_MODEL_CATALOG_INVALID'],
    [new IamError('ENTERPRISE_MODEL_SYNC_CANCELLED', '模型目录同步被中断，请重试。'), 409, 'ENTERPRISE_MODEL_SYNC_CANCELLED'],
    [new IamError('IAM_LOGIN_REQUIRED', '企业账号已退出或登录已过期，请重新登录后再使用模型。'), 401, 'IAM_LOGIN_REQUIRED'],
    // An unexpected failure still never describes itself as a model-access code.
    [new Error('synthetic'), 500, 'IAM_INTERNAL'],
  ]) {
    const handler = routes(service({ refreshGatewayModels: async () => { throw thrown; } }));
    const hit = await call(handler, 'GET', '/api/forge-iam/models');
    assert.equal(hit.statusCode, status);
    assert.equal(hit.json().error.code, code);
  }
});

test('model settings only dispatch validated requests without eager session I/O', async () => {
  const calls = [];
  const settings = service({
    syncFromStore: async () => { calls.push('session'); },
    loadGatewayCredential: async () => { calls.push('gateway'); },
    resolveToken: async () => { calls.push('token'); },
    refreshGatewayModels: async () => { calls.push('catalogue'); return {}; },
    updateModelOptions: async () => { calls.push('options'); return {}; },
    updateManualModel: async () => { calls.push('manual'); return {}; },
  });
  const handler = routes(settings);
  const rejected = routes(settings, { getConnection: () => ({ admit: () => ({ rejection: 401 }) }) });
  const path = '/api/forge-iam/models';
  const headers = { 'content-type': 'application/json', 'x-forge-iam-request': '1' };
  assert.equal((await call(rejected, 'GET', path)).statusCode, 401);
  assert.equal((await call(rejected, 'POST', `${path}/manual`, headers)).statusCode, 401);
  assert.equal((await call(handler, 'DELETE', path)).statusCode, 405);
  assert.equal((await call(handler, 'PUT', path)).statusCode, 403);
  assert.equal((await call(handler, 'POST', `${path}/manual`)).statusCode, 403);
  assert.equal((await call(handler, 'PUT', path, headers, '{')).statusCode, 400);
  assert.deepEqual(calls, []);
  assert.equal((await call(handler, 'GET', path)).statusCode, 200);
  assert.equal((await call(handler, 'PUT', path, headers, { options: {} })).statusCode, 200);
  assert.equal((await call(handler, 'POST', `${path}/manual`, headers, { action: 'add', id: 'synthetic' })).statusCode, 200);
  assert.deepEqual(calls, ['catalogue', 'options', 'manual']);
});

test('PUT /api/forge-iam/models forwards optional defaultModelId without requiring options', async () => {
  const received = [];
  const settings = service({
    updateModelOptions: async (options, extra) => {
      received.push({ options, extra });
      return { ok: true };
    },
  });
  const handler = routes(settings);
  const headers = { 'content-type': 'application/json', 'x-forge-iam-request': '1' };

  const resDefaultOnly = await call(handler, 'PUT', '/api/forge-iam/models', headers, { defaultModelId: ' model-b ' });
  assert.equal(resDefaultOnly.statusCode, 200);
  const resBoth = await call(handler, 'PUT', '/api/forge-iam/models', headers, { options: { 'model-a': {} }, defaultModelId: 'model-a' });
  assert.equal(resBoth.statusCode, 200);
  for (const defaultModelId of [123, '', '   ']) {
    const response = await call(handler, 'PUT', '/api/forge-iam/models', headers, { defaultModelId });
    assert.equal(response.statusCode, 400);
    assert.equal(response.json().error.code, 'IAM_REQUEST_INVALID');
  }

  assert.deepEqual(received, [
    { options: undefined, extra: { defaultModelId: 'model-b' } },
    { options: { 'model-a': {} }, extra: { defaultModelId: 'model-a' } },
  ]);
});

test('model settings reject malformed request bodies without changing the selection', async () => {
  const original = { 'model-a': { maxTokens: 4096 } };
  let saved = original;
  let dispatched = 0;
  const handler = routes(service({
    async updateModelOptions(nextOptions) {
      dispatched += 1;
      saved = nextOptions ?? {};
      return { ok: true };
    },
  }));
  const headers = { 'content-type': 'application/json', 'x-forge-iam-request': '1' };
  const path = '/api/forge-iam/models';

  for (const method of ['PUT', 'POST']) {
    for (const body of [null, [], 'model-a', 1, false]) {
      const response = await call(handler, method, path, headers, JSON.stringify(body));
      assert.equal(response.statusCode, 400, `${method} ${JSON.stringify(body)}`);
      assert.equal(response.json().error.code, 'IAM_REQUEST_INVALID');
      assert.deepEqual(saved, original);
    }
    for (const options of [null, [], 'model-a', 1, false]) {
      for (const body of [{ options }, { options, defaultModelId: 'model-a' }]) {
        const response = await call(handler, method, path, headers, body);
        assert.equal(response.statusCode, 400);
        assert.equal(response.json().error.code, 'IAM_REQUEST_INVALID');
        assert.deepEqual(saved, original);
      }
    }
  }
  assert.equal(dispatched, 0);

  for (const body of [{}, { options: {} }]) {
    saved = original;
    assert.equal((await call(handler, 'PUT', path, headers, body)).statusCode, 200);
    assert.deepEqual(saved, {});
  }
  assert.equal(dispatched, 2);
});

test('a managed model rejection returns HTTP 400 without changing the stored selection', async t => {
  const credentials = new MemoryCredentials();
  const issuer = 'https://iam.corp.example';
  const subject = 'person-a';
  const config = {
    issuer,
    authorizationEndpoint: `${issuer}/authorize`, tokenEndpoint: `${issuer}/token`, jwksUri: `${issuer}/jwks`,
    clientId: 'dsh-desktop', redirectUri: 'http://127.0.0.1:4567/iam/callback', defaultProvider: 'enterprise',
    managedModels: { baseURL: 'https://gateway.corp.example/v1' },
  };
  let now = Date.now();
  await createGrantStore(credentials).write({
    version: 1, sessionInstanceId: Buffer.alloc(32, 7).toString('base64url'), issuer, subject, clientId: config.clientId,
    accessToken: 'synthetic-access', refreshToken: 'synthetic-refresh', scope: 'openid',
    accessExpiresAt: new Date(now + 300_000).toISOString(), obtainedAt: new Date(now).toISOString(),
  });
  seedGateway(credentials, {
    value: `uag-${'7'.repeat(32)}`, issuer, ownerSubject: subject, enteredAt: new Date(now).toISOString(),
  });
  const models = { 'model-a': { maxTokens: 4096 } };
  await createModelSelectionStore(credentials).save({ subject, models, defaultModelId: 'model-a' });
  const original = structuredClone(await credentials.readRecord(MODEL_SELECTION_KEY));
  let runtime;
  let tokenRequests = 0;
  const iam = createIamService(config, {
    credentials, now: () => now, getManagedModelRuntime: () => runtime,
    fetch: async () => { tokenRequests += 1; throw new Error('unexpected token request'); },
  });
  t.after(async () => { await runtime?.dispose(); await iam.dispose(); });
  await iam.hydrate();
  let directoryReads = 0;
  const initial = { provider: 'deepseek-official', model: 'deepseek-flash' };
  let chosen = initial;
  const writes = [];
  const settings = {
    describe: () => [{ ns: 'agent-default-model', revision: 7, base: initial, user: chosen === initial ? {} : chosen }],
    async update(ns, patch, revision) {
      writes.push({ ns, patch, revision });
      chosen = patch;
    },
  };
  runtime = createManagedModelRuntime({
    iam, config,
    host: { llm: { registerAdapter: () => () => {} }, on: () => () => {}, get: key => key === 'settings' ? settings : undefined },
    getHostDefaultModel: () => ({ currentSelection: () => chosen }),
    createAdapter: async () => ({}),
    requestHeaders: async () => ({}),
    fetch: async () => {
      directoryReads += 1;
      return Response.json({ data: [{ id: 'model-a' }, { id: 'model-b' }] });
    },
  });
  await runtime.ready;
  assert.equal(iam.getView().modelAccess.state, 'ready');
  const handler = routes(iam);
  const headers = { 'content-type': 'application/json', 'x-forge-iam-request': '1' };
  const put = body => call(handler, 'PUT', '/api/forge-iam/models', headers, body);

  for (const body of [{ defaultModelId: 'unavailable' }, { options: { 'model-b': {} }, defaultModelId: 'unavailable' }]) {
    const response = await put(body);
    assert.equal(response.statusCode, 400);
    assert.equal(response.json().error.code, 'IAM_REQUEST_INVALID');
    assert.deepEqual(await credentials.readRecord(MODEL_SELECTION_KEY), original);
    assert.equal(iam.getView().modelAccess.defaultModelId, 'model-a');
    assert.deepEqual(iam.getView().modelAccess.modelOptions, models);
  }

  const accepted = await put({ defaultModelId: 'model-b' });
  assert.equal(accepted.statusCode, 200);
  assert.equal(accepted.json().persisted, true);
  assert.deepEqual((await credentials.readRecord(MODEL_SELECTION_KEY)).payload.models, { ...models, 'model-b': {} });

  await t.test('finishing onboarding initializes the blank chat from the confirmed preference once', async () => {
    const path = '/api/forge-iam/models/preference/finish';
    const { principal, gatewayCredential, sessionBinding } = iam.getView();
    const expectedBinding = { principal, baseURL: gatewayCredential.baseURL, generation: gatewayCredential.generation, sessionBinding };
    const request = { defaultModelId: 'model-b', expectedBinding };
    const finish = body => call(handler, 'POST', path, headers, body);
    assert.equal((await call(handler, 'POST', path, {}, request)).statusCode, 403);
    assert.equal((await finish({ defaultModelId: 'model-b' })).statusCode, 400);
    assert.equal((await finish({ ...request, expectedBinding: { ...expectedBinding, principal: 'other' } })).statusCode, 409);
    assert.equal((await finish({ ...request, defaultModelId: 'model-a' })).statusCode, 409);
    await call(handler, 'GET', '/api/forge-iam/models/preference');
    assert.deepEqual(writes, [], 'loading, saving the preference and readback are all read-only for the chat');
    const result = await finish(request);
    assert.equal(result.statusCode, 200, result.body);
    assert.equal(result.json().hostDefaultModel, 'aligned');
    assert.deepEqual(writes, [{ ns: 'agent-default-model', patch: { provider: 'enterprise', model: 'model-b' }, revision: 7 }]);
    chosen = { provider: 'enterprise', model: 'model-a', reasoningEffort: 'high' };
    assert.equal((await finish(request)).json().hostDefaultModel, 'kept');
    assert.equal(writes.length, 1);
  });

  await t.test('preference tickets close undelivered writes and fence duplicate submissions', async t => {
    const path = '/api/forge-iam/models/preference';
    const begin = (defaultModelId = 'model-a') => call(handler, 'POST', path, headers, { defaultModelId });
    const check = attemptId => call(handler, 'POST', `${path}/check`, headers, { attemptId });
    const submit = (attemptId, defaultModelId = 'model-a') => put({ defaultModelId, attemptId });
    const issue = async () => {
      const response = await begin();
      assert.equal(response.statusCode, 200);
      return response.json().attemptId;
    };

    const abandoned = await issue();
    const closed = await check(abandoned);
    assert.equal(closed.statusCode, 200);
    assert.equal(closed.json().state, 'not-applied');
    assert.equal((await submit(abandoned)).statusCode, 409);

    const unchanged = await begin('model-b');
    assert.equal(unchanged.statusCode, 200);
    const unchangedAttemptId = unchanged.json().attemptId;
    const closedWithMatchingSelection = await check(unchangedAttemptId);
    assert.equal(closedWithMatchingSelection.statusCode, 200);
    assert.equal(closedWithMatchingSelection.json().state, 'not-applied');
    assert.equal(closedWithMatchingSelection.json().persistedDefaultModelId, 'model-b');
    assert.equal((await submit(unchangedAttemptId, 'model-b')).statusCode, 409);

    const displaced = await issue();
    const active = await issue();
    assert.notEqual(displaced, active);
    assert.equal((await check(displaced)).json().state, 'not-applied');
    assert.equal((await submit(displaced)).statusCode, 409);
    assert.equal((await submit(active, 'model-b')).statusCode, 409);
    assert.equal((await credentials.readRecord(MODEL_SELECTION_KEY)).payload.defaultModelId, 'model-b');

    const modify = credentials.modifyRecord.bind(credentials);
    const read = credentials.readRecord.bind(credentials);
    const preflightEntered = Promise.withResolvers();
    const preflightReleased = Promise.withResolvers();
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    let selectionWrites = 0;
    let firstGrantRead = true;
    credentials.readRecord = async key => {
      if (key === GRANT_KEY && firstGrantRead) {
        firstGrantRead = false;
        preflightEntered.resolve();
        await preflightReleased.promise;
      }
      return read(key);
    };
    credentials.modifyRecord = async (key, mutate) => {
      if (key === MODEL_SELECTION_KEY) {
        selectionWrites += 1;
        entered.resolve();
        await release.promise;
      }
      return modify(key, mutate);
    };
    const write = submit(active);
    try {
      await Promise.race([preflightEntered.promise, write.then(() => assert.fail('preference write did not reach preflight'))]);
      assert.equal((await check(active)).json().state, 'pending');
      assert.equal((await begin('model-b')).statusCode, 409);
      assert.equal((await submit(active)).statusCode, 409);
      assert.equal(selectionWrites, 0);
      preflightReleased.resolve();
      await Promise.race([entered.promise, write.then(() => assert.fail('preference write did not reach storage'))]);
      assert.equal((await check(active)).json().state, 'pending');
      assert.equal((await begin('model-b')).statusCode, 409);
      assert.equal((await submit(active)).statusCode, 409);
      assert.equal(selectionWrites, 1);
    } finally {
      preflightReleased.resolve();
      release.resolve();
      credentials.readRecord = read;
      credentials.modifyRecord = modify;
    }
    assert.equal((await write).json().persisted, true);
    const applied = await check(active);
    assert.equal(applied.json().state, 'applied');
    assert.equal(applied.json().persistedDefaultModelId, 'model-a');
    assert.equal((await submit(active)).statusCode, 409);
    assert.equal((await put({ defaultModelId: 'model-b' })).json().persisted, true);

    const superseded = await check(active);
    assert.equal(superseded.json().state, 'inactive');
    assert.equal(superseded.json().persistedDefaultModelId, 'model-b');
    const retired = await issue();
    for (let index = 0; index < 16; index++) await issue();
    const evicted = await check(retired);
    assert.equal(evicted.json().state, 'inactive');
    assert.equal(evicted.json().persistedDefaultModelId, 'model-b');
    assert.equal((await submit(retired)).statusCode, 409);

    const unwritten = await issue();
    credentials.modifyRecord = async (key, mutate) => {
      if (key !== MODEL_SELECTION_KEY) return modify(key, mutate);
      throw new Error('synthetic failure before write admission');
    };
    try {
      const failed = await submit(unwritten);
      assert.equal(failed.statusCode, 200);
      assert.equal(failed.json().persisted, false);
      credentials.readRecord = async key => {
        if (key === MODEL_SELECTION_KEY) throw new Error('synthetic read failure');
        return read(key);
      };
      assert.equal((await check(unwritten)).statusCode, 503);
    } finally {
      credentials.modifyRecord = modify;
      credentials.readRecord = read;
    }
    assert.equal((await check(unwritten)).json().state, 'not-applied');
    assert.equal((await put({ defaultModelId: 'model-b' })).json().persisted, true);

    for (const { name, target, failBeforeAdmission, failVerification } of [
      { name: 'failure before admission with an already matching selection', target: 'model-b', failBeforeAdmission: true, failVerification: false },
      { name: 'failure before admission followed by a failed confirmation read', target: 'model-a', failBeforeAdmission: true, failVerification: true },
      { name: 'commit followed by a failed confirmation read', target: 'model-a', failBeforeAdmission: false, failVerification: true },
    ]) {
      await t.test(name, async () => {
        const ticket = (await begin(target)).json().attemptId;
        const update = runtime.updateModelOptions;
        const before = structuredClone(await read(MODEL_SELECTION_KEY));
        if (failBeforeAdmission) {
          credentials.modifyRecord = async (key, mutate) => {
            if (key !== MODEL_SELECTION_KEY) return modify(key, mutate);
            throw new Error('synthetic model write was not admitted');
          };
        }
        if (failVerification) {
          runtime.updateModelOptions = async (...args) => {
            const result = await update(...args);
            assert.equal(result.persisted, !failBeforeAdmission);
            credentials.readRecord = async key => {
              if (key === GRANT_KEY) throw new Error('synthetic confirmation read failure');
              return read(key);
            };
            return result;
          };
        }
        try {
          const outcome = await submit(ticket, target);
          assert.equal(outcome.statusCode, failVerification ? 503 : 200);
          if (failVerification) assert.equal((await check(ticket)).statusCode, 503);
          else assert.equal(outcome.json().persisted, false);
        } finally {
          credentials.modifyRecord = modify;
          credentials.readRecord = read;
          runtime.updateModelOptions = update;
        }
        if (failBeforeAdmission) assert.deepEqual(await read(MODEL_SELECTION_KEY), before);
        const settled = await check(ticket);
        assert.equal(settled.statusCode, 200);
        assert.equal(settled.json().state, failBeforeAdmission ? 'not-applied' : 'applied');
        assert.equal(settled.json().persistedDefaultModelId, failBeforeAdmission ? 'model-b' : target);
        const retried = await begin('model-b');
        assert.equal(retried.statusCode, 200);
        assert.equal((await submit(retried.json().attemptId, 'model-b')).json().persisted, true);
      });
    }

    await t.test('checking a preference recovers a storage receipt lost after commit', async () => {
      const ticket = await issue();
      credentials.modifyRecord = async (key, mutate) => {
        const written = await modify(key, mutate);
        if (key === MODEL_SELECTION_KEY) throw new Error('synthetic lost model write receipt');
        return written;
      };
      try {
        const result = await submit(ticket);
        assert.equal(result.statusCode, 200);
        assert.equal(result.json().persisted, false);
      } finally {
        credentials.modifyRecord = modify;
      }

      assert.equal((await read(MODEL_SELECTION_KEY)).payload.defaultModelId, 'model-a');
      const blocked = await begin('model-b');
      assert.equal(blocked.statusCode, 409);
      assert.equal(blocked.json().error.code, 'IAM_MODEL_PREFERENCE_PENDING');
      const recovered = await check(ticket);
      assert.equal(recovered.statusCode, 200);
      assert.equal(recovered.json().state, 'applied');
      assert.equal(recovered.json().persistedDefaultModelId, 'model-a');
      assert.equal((await submit(ticket)).statusCode, 409);
      const next = await begin('model-b');
      assert.equal(next.statusCode, 200);
      assert.equal((await submit(next.json().attemptId, 'model-b')).json().persisted, true);
    });

    await t.test('checking a settled write with a different persisted choice retires its ticket', async () => {
      const ticket = await issue();
      credentials.modifyRecord = async (key, mutate) => {
        if (key !== MODEL_SELECTION_KEY) return modify(key, mutate);
        await mutate(await read(key));
        throw new Error('synthetic failure after write admission');
      };
      try {
        const failed = await submit(ticket);
        assert.equal(failed.statusCode, 200);
        assert.equal(failed.json().persisted, false);
        assert.equal((await begin()).json().error.code, 'IAM_MODEL_PREFERENCE_PENDING');
        credentials.readRecord = async key => {
          if (key === MODEL_SELECTION_KEY) throw new Error('synthetic confirmation read failure');
          return read(key);
        };
        assert.equal((await check(ticket)).statusCode, 503);
        assert.equal((await begin()).json().error.code, 'IAM_MODEL_PREFERENCE_PENDING');
      } finally {
        credentials.modifyRecord = modify;
        credentials.readRecord = read;
      }

      const settled = await check(ticket);
      assert.equal(settled.statusCode, 200);
      assert.equal(settled.json().state, 'inactive');
      assert.equal(settled.json().persistedDefaultModelId, 'model-b');
      assert.equal((await submit(ticket)).statusCode, 409);

      const replacement = await issue();
      assert.notEqual(replacement, ticket);
      assert.equal((await submit(replacement)).json().persisted, true);
      assert.equal((await check(replacement)).json().state, 'applied');
      assert.equal((await check(ticket)).json().state, 'inactive');
      assert.equal((await put({ defaultModelId: 'model-b' })).json().persisted, true);
    });

    const oldLogin = await issue();
    const grants = createGrantStore(credentials);
    const { grant } = await grants.read();
    await grants.write({ ...grant, sessionInstanceId: Buffer.alloc(32, 8).toString('base64url') });
    await iam.syncFromStore();
    await runtime.refresh();
    assert.equal((await check(oldLogin)).json().state, 'unknown');
    assert.equal((await submit(oldLogin)).statusCode, 409);
    assert.equal((await credentials.readRecord(MODEL_SELECTION_KEY)).payload.defaultModelId, 'model-b');
  });

  await t.test('preference tickets require the supplied account and gateway binding', async t => {
    const path = '/api/forge-iam/models/preference';
    const begin = (expectedBinding) => call(handler, 'POST', path, headers, { defaultModelId: 'model-a', expectedBinding });
    const getBinding = async () => {
      const response = await call(handler, 'GET', '/api/forge-iam/view');
      assert.equal(response.statusCode, 200);
      const { principal, gatewayCredential, sessionBinding } = response.json();
      assert.equal(gatewayCredential.state, 'configured');
      return { principal, baseURL: gatewayCredential.baseURL, generation: gatewayCredential.generation, sessionBinding };
    };
    const grants = createGrantStore(credentials);
    const { grant } = await grants.read();
    const baseline = structuredClone(await credentials.readRecord(MODEL_SELECTION_KEY));
    t.after(async () => {
      await grants.write(grant);
      seedGateway(credentials, { value: 'synthetic-key-a', issuer, ownerSubject: subject, enteredAt: new Date(now).toISOString() });
      await credentials.modifyRecord(MODEL_SELECTION_KEY, () => baseline);
      await getBinding();
      await runtime.refresh();
    });

    const openedForA = await getBinding();
    assert.equal(openedForA.principal, subject);

    await t.test('a delayed issuance from the same account before sign-in is rejected', async () => {
      const nextSession = Buffer.alloc(32, 14).toString('base64url');
      await grants.write({ ...grant, sessionInstanceId: nextSession });
      await iam.syncFromStore();
      const current = await getBinding();
      assert.equal(current.principal, openedForA.principal);
      assert.equal(current.baseURL, openedForA.baseURL);
      assert.equal(current.generation, openedForA.generation);
      const fresh = await begin(current);
      assert.equal(fresh.statusCode, 200);
      const stale = await begin(openedForA);
      assert.equal(stale.statusCode, 409);
      assert.equal(stale.json().error.code, 'IAM_MODEL_CONTEXT_CHANGED');
      assert.match(current.sessionBinding, /^[A-Za-z0-9_-]{43}$/);
      assert.notEqual(current.sessionBinding, nextSession);
      assert.notEqual(current.sessionBinding, openedForA.sessionBinding);
      assert.deepEqual(await credentials.readRecord(MODEL_SELECTION_KEY), baseline);
      assert.equal((await put({ defaultModelId: 'model-a', attemptId: fresh.json().attemptId })).json().persisted, true);
      await grants.write(grant);
      await iam.syncFromStore();
      await credentials.modifyRecord(MODEL_SELECTION_KEY, () => baseline);
      await runtime.refresh();
    });

    await t.test('changing a Key with the same account and address rejects the old generation and ticket', async () => {
      const issuedBefore = await begin(openedForA);
      assert.equal(issuedBefore.statusCode, 200);
      seedGateway(credentials, { value: 'synthetic-rotated-key-a', issuer, ownerSubject: subject, enteredAt: new Date(now).toISOString() });
      await iam.loadGatewayCredential({ force: true });
      await runtime.refresh();
      const rotated = await getBinding();
      assert.equal(rotated.principal, openedForA.principal);
      assert.equal(rotated.baseURL, openedForA.baseURL);
      assert.notEqual(rotated.generation, openedForA.generation);
      const oldWrite = await put({ defaultModelId: 'model-a', attemptId: issuedBefore.json().attemptId });
      assert.equal(oldWrite.statusCode, 409);
      assert.deepEqual(await credentials.readRecord(MODEL_SELECTION_KEY), baseline);
      const valid = await begin(rotated);
      assert.equal(valid.statusCode, 200);
      const stale = await begin(openedForA);
      assert.equal(stale.statusCode, 409);
      assert.equal(stale.json().error.code, 'IAM_MODEL_CONTEXT_CHANGED');
      assert.equal(Object.hasOwn(stale.json(), 'attemptId'), false);
      assert.deepEqual(await credentials.readRecord(MODEL_SELECTION_KEY), baseline);
      // A rejected request does not displace a ticket the current binding owns.
      const submitted = await put({ defaultModelId: 'model-a', attemptId: valid.json().attemptId });
      assert.equal(submitted.statusCode, 200);
      assert.equal(submitted.json().persisted, true);
    });

    await t.test('changing accounts rejects a prior view and malformed expectations without writing', async () => {
      const secondSubject = 'person-b';
      await grants.write({ ...grant, subject: secondSubject, sessionInstanceId: Buffer.alloc(32, 9).toString('base64url') });
      seedGateway(credentials, { value: 'synthetic-key-b', issuer, ownerSubject: secondSubject, enteredAt: new Date(now).toISOString() });
      await createModelSelectionStore(credentials).save({ subject: secondSubject, models: { 'model-b': {} }, defaultModelId: 'model-b' });
      const current = await getBinding();
      assert.equal(current.principal, secondSubject);
      const persistedForB = structuredClone(await credentials.readRecord(MODEL_SELECTION_KEY));
      for (const expectedBinding of [openedForA, { ...current, principal: subject }, { ...current, generation: null },
        { ...current, baseURL: 'https://old-gateway.corp.example/v1' }]) {
        const stale = await begin(expectedBinding);
        assert.equal(stale.statusCode, 409);
        assert.equal(stale.json().error.code, 'IAM_MODEL_CONTEXT_CHANGED');
        assert.equal(Object.hasOwn(stale.json(), 'attemptId'), false);
      }
      for (const expectedBinding of [null, [], {}, { ...current, generation: '' }, { ...current, generation: 1 },
        { ...current, generation: undefined }, { ...current, principal: '' }, { ...current, baseURL: null }]) {
        const invalid = await begin(expectedBinding);
        assert.equal(invalid.statusCode, 400);
        assert.deepEqual(invalid.json(), { error: { code: 'IAM_REQUEST_INVALID' } });
      }
      assert.deepEqual(await credentials.readRecord(MODEL_SELECTION_KEY), persistedForB);
    });
  });

  await t.test('the preference endpoint reads the verified durable selection without refreshing', async () => {
    const path = '/api/forge-iam/models/preference';
    const readsBefore = directoryReads;
    const current = await call(handler, 'GET', path);
    assert.equal(current.statusCode, 200);
    assert.equal(current.json().persistedDefaultModelId, 'model-b');
    assert.equal(current.json().view.modelAccess.defaultModelId, 'model-b');

    // Another Host may change the durable record while this runtime retains
    // the previous view. The durable field must not use that in-memory value.
    await createModelSelectionStore(credentials).save({ subject, models, defaultModelId: 'model-a' });
    const latest = await call(handler, 'GET', path);
    assert.equal(latest.statusCode, 200);
    assert.equal(latest.json().persistedDefaultModelId, 'model-a');
    assert.equal(latest.json().view.modelAccess.defaultModelId, 'model-b');
    assert.deepEqual((await credentials.readRecord(MODEL_SELECTION_KEY)).payload.models, models);

    await createModelSelectionStore(credentials).save({ subject, models: {}, defaultModelId: 'model-a' });
    const empty = await call(handler, 'GET', path);
    assert.equal(empty.statusCode, 200);
    assert.equal(empty.json().persistedDefaultModelId, null);
    assert.deepEqual((await credentials.readRecord(MODEL_SELECTION_KEY)).payload.models, {});
    assert.equal(directoryReads, readsBefore);

    const readRecord = credentials.readRecord.bind(credentials);
    credentials.readRecord = async key => {
      if (key === MODEL_SELECTION_KEY) throw new Error('synthetic selection read failure');
      return readRecord(key);
    };
    const unreadable = await call(handler, 'GET', path);
    assert.equal(unreadable.statusCode, 503);
    assert.equal(unreadable.json().error.code, 'IAM_MODEL_SELECTION_UNREADABLE');
    assert.equal(Object.hasOwn(unreadable.json(), 'persistedDefaultModelId'), false);
    assert.equal((await call(handler, 'PUT', path, headers, {})).statusCode, 405);
    assert.equal((await call(routes(iam, { getConnection: () => ({ admit: () => ({ rejection: 401 }) }) }), 'GET', path)).statusCode, 401);

    credentials.readRecord = readRecord;
    seedGateway(credentials, {
      value: `uag-${'8'.repeat(32)}`, issuer, ownerSubject: subject, enteredAt: new Date(now).toISOString(),
    });
    const changed = await call(handler, 'GET', path);
    assert.equal(changed.statusCode, 409);
    assert.equal(changed.json().error.code, 'IAM_MODEL_CONTEXT_CHANGED');
    assert.equal(Object.hasOwn(changed.json(), 'persistedDefaultModelId'), false);

    now += 300_001;
    const expired = await call(handler, 'GET', path);
    assert.equal(expired.statusCode, 401);
    assert.equal(expired.json().error.code, 'IAM_LOGIN_REQUIRED');
    assert.equal(tokenRequests, 0);
    assert.equal(directoryReads, readsBefore);
  });
});

test('callback and bridge admit the same loopback peers with the bridge capability', async () => {
  const handler = routes(service({
    getAccessToken: async () => 'synthetic-access',
    getSession: async () => ({ accessExpiresAt: null }),
  }), { getBridgeSecret: async () => 'synthetic-capability' });
  for (const address of ['127.8.9.10', '0:0:0:0:0:0:0:1', '::FFFF:127.255.0.7', '::ffff:7f0a:1']) {
    const res = await call(handler, 'POST', '/api/forge-iam/bridge/token',
      { authorization: 'Bearer synthetic-capability' }, undefined, address);
    assert.equal(res.statusCode, 200, address);
  }
  const res = await call(handler, 'POST', '/api/forge-iam/bridge/token', {}, undefined, '127.8.9.10');
  assert.equal(res.statusCode, 401, 'a loopback caller still needs the capability');
});

test('a malformed 0.3.0 Connection peer fails closed before any IAM operation', async () => {
  let operations = 0;
  for (const peer of [null, undefined, false, 0, '', 'synthetic', [], true]) {
    for (const getConnection of [() => ({ admit: () => ({ peer }) })]) {
      const handler = routes(service({ getView: () => { operations += 1; return view; } }), { getConnection });
      const res = await call(handler, 'GET', '/api/forge-iam/view', { host: '127.0.0.1:4567' });
      assert.equal(res.statusCode, 503, `peer ${String(peer)}`);
      assert.equal(res.json().error.code, 'IAM_CONNECTION_UNAVAILABLE');
    }
  }
  assert.equal(operations, 0);
});
