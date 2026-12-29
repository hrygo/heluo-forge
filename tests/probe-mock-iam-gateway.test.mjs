import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, createPublicKey, randomBytes, verify as verifySignature } from 'node:crypto';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const SCRIPT = fileURLToPath(new URL('../scripts/probe/mock-iam-gateway.mjs', import.meta.url));
const CLIENT = 'test-client';
const REDIRECT = 'http://127.0.0.1:17321/iam/callback';

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function waitFor(url, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return response;
    } catch {
      // 服务还没起来，继续等。
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`模拟器未在 ${timeoutMs}ms 内就绪：${url}`);
}

async function startMock(t, overrides = {}) {
  const iamPort = await freePort();
  const gatewayPort = await freePort();
  const env = { ...process.env };
  delete env.MOCK_IAM_HOSTNAME;
  delete env.MOCK_IAM_INTERACTIVE;
  delete env.MOCK_IAM_ACCESS_TTL_SECONDS;
  delete env.MOCK_IAM_CLIENT_SECRET;
  delete env.MOCK_IAM_LOG;
  delete env.MOCK_IAM_PRINT_CONFIG;
  delete env.MOCK_GATEWAY_HOSTNAME;
  delete env.MOCK_GATEWAY_PREFIX;
  delete env.MOCK_GATEWAY_MODELS;
  delete env.MOCK_GATEWAY_URL;
  const childEnv = {
    ...env,
    MOCK_IAM_PORT: String(iamPort),
    MOCK_CLIENT_ID: CLIENT,
    MOCK_SUBJECT: 'E9001',
    ...overrides,
  };
  // 设置 MOCK_GATEWAY_URL 时不能同时给出内置网关的主机、端口或前缀。
  if (!Object.hasOwn(overrides, 'MOCK_GATEWAY_URL')) childEnv.MOCK_GATEWAY_PORT = String(gatewayPort);
  const child = spawn(process.execPath, [SCRIPT], {
    env: childEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => child.kill('SIGKILL'));
  return { iamPort, gatewayPort, child };
}

const b64 = (value) => Buffer.from(value).toString('base64url');

test('模拟 IAM 在带路径前缀的 well-known 地址发布同一 Discovery', { timeout: 15_000 }, async (t) => {
  const { iamPort } = await startMock(t);
  const issuer = `http://127.0.0.1:${iamPort}`;
  const discovery = await (await waitFor(`${issuer}/esc-sso/oidc/.well-known/openid-configuration`)).json();
  assert.equal(discovery.issuer, issuer);
  assert.equal(discovery.token_endpoint, `${issuer}/token`);
  assert.equal(discovery.jwks_uri, `${issuer}/jwks`);
});

test('MOCK_IAM_PRINT_CONFIG 输出制作期配置块且不启动监听', { timeout: 10_000 }, () => {
  const result = spawnSync(process.execPath, [SCRIPT], {
    env: {
      ...process.env,
      MOCK_IAM_PRINT_CONFIG: '1',
      MOCK_IAM_HOSTNAME: 'iam.forge.test',
      MOCK_IAM_PORT: '19599',
      MOCK_GATEWAY_PORT: '19600',
      MOCK_IAM_CLIENT_SECRET: 'mock-local-secret',
    },
    encoding: 'utf8',
    timeout: 5000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /plugin\.iam\.authMode=confidential/u);
  assert.match(result.stdout, /plugin\.iam\.discoveryUrl=http:\/\/iam\.forge\.test:19599\/\.well-known\/openid-configuration/u);
  assert.match(result.stdout, /plugin\.iam\.managedModels\.baseURL=http:\/\/127\.0\.0\.1:19600\/v1/u);
  assert.match(result.stdout, /已打包交付包：包内显式值优先于运行时环境变量/u);
  assert.doesNotMatch(result.stdout, /mock IAM\s+http/u);
});

test('MOCK_GATEWAY_URL 让 --print-config 直接使用用户提供的网关地址', { timeout: 10_000 }, () => {
  const base = { ...process.env };
  for (const key of Object.keys(base)) if (key.startsWith('MOCK_')) delete base[key];
  const result = spawnSync(process.execPath, [SCRIPT, '--print-config'], {
    env: {
      ...base,
      MOCK_IAM_HOSTNAME: 'iam.forge.test',
      MOCK_IAM_PORT: '19599',
      MOCK_IAM_CLIENT_SECRET: 'mock-local-secret',
      MOCK_GATEWAY_URL: 'https://gateway.example.test:8443/ai/v1///',
    },
    encoding: 'utf8',
    timeout: 5000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /plugin\.iam\.managedModels\.baseURL=https:\/\/gateway\.example\.test:8443\/ai\/v1\n/u);
  assert.doesNotMatch(result.stdout, /plugin\.iam\.defaultModel=/u, '用户网关的模型清单以网关为准，不输出模拟默认模型');

  const withDefault = spawnSync(process.execPath, [SCRIPT, '--print-config'], {
    env: { ...base, MOCK_GATEWAY_URL: 'https://gateway.example.test/v1', MOCK_GATEWAY_MODELS: 'prod-chat-1,prod-chat-2' },
    encoding: 'utf8',
    timeout: 5000,
  });
  assert.equal(withDefault.status, 0, withDefault.stderr);
  assert.match(withDefault.stdout, /plugin\.iam\.defaultModel=prod-chat-1/u);
});

test('MOCK_GATEWAY_URL 下只启动模拟 IAM，不监听内置网关端口', { timeout: 15_000 }, async (t) => {
  const userGateway = 'https://gateway.example.test/v1';
  const { iamPort, gatewayPort, child } = await startMock(t, { MOCK_GATEWAY_URL: userGateway });
  const issuer = `http://127.0.0.1:${iamPort}`;
  await waitFor(`${issuer}/.well-known/openid-configuration`);
  const lines = [];
  child.stdout.on('data', (chunk) => lines.push(...String(chunk).split(/\r?\n/u).filter(Boolean)));
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && !lines.some((line) => line.startsWith('user gateway'))
    && !lines.some((line) => line.startsWith('mock gateway'))) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.ok(lines.some((line) => line.includes(`user gateway  ${userGateway}`)), lines.join(' | '));
  assert.ok(!lines.some((line) => line.startsWith('mock gateway')), lines.join(' | '));
  await assert.rejects(fetch(`http://127.0.0.1:${gatewayPort}/v1/models`), '内置网关端口不应有监听');
});

test('MOCK_GATEWAY_URL 拒绝非法 URL，或与内置网关地址参数同时设置', () => {
  const base = { ...process.env };
  for (const key of Object.keys(base)) if (key.startsWith('MOCK_')) delete base[key];
  const withCredentials = ['https://', 'user', ':', 'secret', '@', 'gateway.example.test', '/v1'].join('');
  for (const value of ['gateway.example.test/v1', 'ftp://gateway.example.test/v1', withCredentials, 'https://gateway.example.test/v1?tenant=x', 'https://gateway.example.test/v1#x', '']) {
    const result = spawnSync(process.execPath, [SCRIPT, '--print-config'], {
      env: { ...base, MOCK_IAM_PORT: '19599', MOCK_GATEWAY_URL: value },
      encoding: 'utf8',
      timeout: 5000,
    });
    assert.equal(result.status, 1, `应拒绝 MOCK_GATEWAY_URL=${JSON.stringify(value)}`);
    assert.match(result.stderr, /MOCK_GATEWAY_URL 必须是绝对 http\/https 网关地址/u);
  }
  for (const [key, value] of [['MOCK_GATEWAY_HOSTNAME', 'gateway.example.test'], ['MOCK_GATEWAY_PORT', '19600'], ['MOCK_GATEWAY_PREFIX', '/v1']]) {
    const result = spawnSync(process.execPath, [SCRIPT, '--print-config'], {
      env: { ...base, MOCK_IAM_PORT: '19599', MOCK_GATEWAY_URL: 'https://gateway.example.test/v1', [key]: value },
      encoding: 'utf8',
      timeout: 5000,
    });
    assert.equal(result.status, 1, `应拒绝同时设置 ${key}`);
    assert.match(result.stderr, new RegExp(`MOCK_GATEWAY_URL 不能与 ${key} 同时设置`, 'u'));
  }
});

test('MOCK_IAM_LOG 按请求输出单行证据', { timeout: 15_000 }, async (t) => {
  const { iamPort, child } = await startMock(t, { MOCK_IAM_LOG: '1' });
  const lines = [];
  child.stdout.on('data', (chunk) => {
    lines.push(...String(chunk).split(/\r?\n/u).filter(Boolean));
  });
  const issuer = `http://127.0.0.1:${iamPort}`;
  await waitFor(`${issuer}/.well-known/openid-configuration`);
  await waitFor(`${issuer}/jwks`);
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && !lines.some((line) => /^iam GET \/jwks 200 \d+ms$/u.test(line))) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.ok(
    lines.some((line) => /^iam GET \/\.well-known\/openid-configuration 200 \d+ms$/u.test(line)),
    `未收到 Discovery 请求日志：${lines.join(' | ')}`,
  );
  assert.ok(lines.some((line) => /^iam GET \/jwks 200 \d+ms$/u.test(line)), '未收到 JWKS 请求日志');
  assert.ok(!lines.some((line) => /at-|rt-/u.test(line)), '日志不应包含令牌');
});

test('模拟网关按自定义地址、路径前缀与模型清单发布', { timeout: 15_000 }, async (t) => {
  const overrides = {
    MOCK_GATEWAY_HOSTNAME: 'gw.forge.test',
    MOCK_GATEWAY_PREFIX: '/gateway/v1',
    MOCK_GATEWAY_MODELS: 'mock-chat-1,mock-chat-pro',
  };
  const { gatewayPort } = await startMock(t, overrides);
  const base = `http://127.0.0.1:${gatewayPort}/gateway/v1`;
  const auth = { authorization: 'Bearer test-key' };
  let models;
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline && !models) {
    try {
      const response = await fetch(`${base}/models`, { headers: auth });
      if (response.ok) models = await response.json();
    } catch {
      // 网关还没起来，继续等。
    }
    if (!models) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(models, '网关未在 8s 内就绪');
  assert.deepEqual(models.data.map((entry) => entry.id), ['mock-chat-1', 'mock-chat-pro']);
  assert.equal((await fetch(`http://127.0.0.1:${gatewayPort}/v1/models`, { headers: auth })).status, 404);
  const reply = await (await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'mock-chat-pro', stream: false }),
  })).json();
  assert.equal(reply.model, 'mock-chat-pro');

  const printed = spawnSync(process.execPath, [SCRIPT, '--print-config'], {
    env: { ...process.env, ...overrides, MOCK_IAM_PORT: '19599', MOCK_GATEWAY_PORT: String(gatewayPort) },
    encoding: 'utf8',
    timeout: 5000,
  });
  assert.equal(printed.status, 0, printed.stderr);
  assert.match(printed.stdout, new RegExp(`plugin\\.iam\\.managedModels\\.baseURL=http://gw\\.forge\.test:${gatewayPort}/gateway/v1`, 'u'));
  assert.match(printed.stdout, /plugin\.iam\.defaultModel=mock-chat-1/u);
});

test('模拟网关拒绝非法地址、路径前缀与模型清单', { timeout: 15_000 }, () => {
  const cases = [
    { env: { MOCK_GATEWAY_PREFIX: 'v1' }, message: /MOCK_GATEWAY_PREFIX 必须是 \/ 开头的路径/u },
    { env: { MOCK_GATEWAY_MODELS: 'bad model' }, message: /MOCK_GATEWAY_MODELS 必须是逗号分隔的模型 ID/u },
    { env: { MOCK_GATEWAY_HOSTNAME: 'http://x' }, message: /MOCK_GATEWAY_HOSTNAME 必须是 ASCII 主机名/u },
  ];
  for (const item of cases) {
    const result = spawnSync(process.execPath, [SCRIPT, '--print-config'], {
      env: { ...process.env, MOCK_IAM_PORT: '19599', MOCK_GATEWAY_PORT: '19600', ...item.env },
      encoding: 'utf8',
      timeout: 5000,
    });
    assert.notEqual(result.status, 0, `应拒绝：${JSON.stringify(item.env)}`);
    assert.match(`${result.stdout}\n${result.stderr}`, item.message);
  }
});

test('模拟 IAM 通过静态 hosts 域名发布 Discovery', { timeout: 15_000 }, async (t) => {
  const { iamPort } = await startMock(t, { MOCK_IAM_HOSTNAME: 'iam.forge.test' });
  const discovery = await (await waitFor(`http://127.0.0.1:${iamPort}/.well-known/openid-configuration`)).json();
  const issuer = `http://iam.forge.test:${iamPort}`;
  assert.equal(discovery.issuer, issuer);
  // 桌面壳是唯一登录形态（issue #1192）：模拟网关不再发布 `end_session_endpoint`。
  for (const endpoint of ['authorization_endpoint', 'token_endpoint', 'jwks_uri', 'revocation_endpoint', 'userinfo_endpoint']) {
    assert.equal(new URL(discovery[endpoint]).origin, issuer, endpoint);
  }
});

test('模拟 IAM 拒绝用 URL 代替主机名', () => {
  const result = spawnSync(process.execPath, [SCRIPT], {
    env: { ...process.env, MOCK_IAM_HOSTNAME: 'http://iam.forge.test:5599/sso' },
    encoding: 'utf8',
    timeout: 5000,
  });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /MOCK_IAM_HOSTNAME/u);
});

test('模拟 IAM 与网关：Discovery、PKCE、ID Token 验签、模型列表与流式对话', { timeout: 30_000 }, async (t) => {
  const { iamPort, gatewayPort } = await startMock(t);
  const issuer = `http://127.0.0.1:${iamPort}`;

  const discovery = await (await waitFor(`${issuer}/.well-known/openid-configuration`)).json();
  assert.equal(discovery.issuer, issuer);
  assert.equal(discovery.token_endpoint, `${issuer}/token`);
  assert.deepEqual(discovery.code_challenge_methods_supported, ['S256']);

  const verifier = b64(randomBytes(32));
  const challenge = b64(createHash('sha256').update(verifier).digest());
  const state = 'state-test';
  const nonce = 'nonce-test';
  const authUrl = new URL(discovery.authorization_endpoint);
  for (const [key, value] of Object.entries({
    response_type: 'code',
    client_id: CLIENT,
    redirect_uri: REDIRECT,
    state,
    nonce,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    scope: 'openid profile offline_access',
  })) authUrl.searchParams.set(key, value);

  const authorize = await fetch(authUrl, { redirect: 'manual' });
  assert.equal(authorize.status, 302);
  const location = new URL(authorize.headers.get('location'));
  assert.equal(location.searchParams.get('state'), state);
  assert.ok(location.origin.startsWith('http://127.0.0.1:17321'));
  const code = location.searchParams.get('code');
  assert.ok(code);

  const tokenResponse = await fetch(discovery.token_endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: CLIENT, code_verifier: verifier }),
  });
  assert.equal(tokenResponse.status, 200);
  const tokens = await tokenResponse.json();
  assert.equal(tokens.token_type, 'Bearer');
  assert.ok(tokens.refresh_token);

  const [header, payload, signature] = tokens.id_token.split('.');
  const decodedHeader = JSON.parse(Buffer.from(header, 'base64url').toString('utf8'));
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  assert.equal(decodedHeader.alg, 'RS256');
  assert.equal(claims.iss, issuer);
  assert.equal(claims.aud, CLIENT);
  assert.equal(claims.sub, 'E9001');
  assert.equal(claims.nonce, nonce);
  const jwks = await (await fetch(discovery.jwks_uri)).json();
  const jwk = jwks.keys.find((key) => key.kid === decodedHeader.kid);
  assert.ok(jwk, 'JWKS 应包含签名 key');
  const publicKey = createPublicKey({ key: jwk, format: 'jwk' });
  assert.ok(verifySignature('RSA-SHA256', Buffer.from(`${header}.${payload}`), publicKey, Buffer.from(signature, 'base64url')));

  const gateway = `http://127.0.0.1:${gatewayPort}/v1`;
  const models = await fetch(`${gateway}/models`, { headers: { authorization: 'Bearer test-key', 'x-iam-token': tokens.access_token } });
  assert.equal(models.status, 200);
  assert.ok((await models.json()).data.some((model) => model.id === 'mock-chat-1'));

  const chat = await fetch(`${gateway}/chat/completions`, {
    method: 'POST',
    headers: { authorization: 'Bearer test-key', 'x-iam-token': tokens.access_token, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'mock-chat-1', stream: true, messages: [{ role: 'user', content: 'ping' }] }),
  });
  assert.equal(chat.status, 200);
  const reader = chat.body.getReader();
  const { value } = await reader.read();
  const firstChunk = new TextDecoder().decode(value);
  assert.match(firstChunk, /chat\.completion\.chunk/u);
  await reader.cancel();

  const refreshed = await fetch(discovery.token_endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: CLIENT }),
  });
  assert.equal(refreshed.status, 200);
  assert.notEqual((await refreshed.json()).refresh_token, tokens.refresh_token);
});

test('模拟 IAM 交互登录与 MFA 完成后签发授权码，业务浏览器退出只结束自身会话', { timeout: 15_000 }, async (t) => {
  const { iamPort } = await startMock(t, {
    MOCK_IAM_INTERACTIVE: '1', MOCK_IAM_ACCESS_TTL_SECONDS: '90', MOCK_IAM_CLIENT_SECRET: 'mock-local-secret',
  });
  const issuer = `http://127.0.0.1:${iamPort}`;
  const discovery = await (await waitFor(`${issuer}/.well-known/openid-configuration`)).json();
  const verifier = b64(randomBytes(32));
  const authUrl = new URL(discovery.authorization_endpoint);
  authUrl.search = new URLSearchParams({
    response_type: 'code', client_id: CLIENT, redirect_uri: REDIRECT, state: 'desktop-state',
    nonce: 'desktop-nonce', code_challenge: b64(createHash('sha256').update(verifier).digest()),
    code_challenge_method: 'S256',
  });
  const post = (path, params, headers) => fetch(new URL(path, issuer), {
    method: 'POST', body: new URLSearchParams(params), headers, redirect: 'manual',
  });
  async function login(start, verifyInvalid = false) {
    const page = await fetch(start, { redirect: 'manual' });
    assert.equal(page.status, 200);
    const loginHtml = await page.text();
    assert.match(loginHtml, /模拟 IAM 登录/u);
    const flow = loginHtml.match(/name="flow" value="([\w-]+)"/u)?.[1];
    assert.ok(flow);
    if (verifyInvalid) {
      assert.equal((await post('/mock/interaction', { flow, otp: '123456' })).status, 401);
      assert.equal((await post('/mock/interaction', { flow, username: 'mock-user', password: 'wrong' })).status, 401);
    }
    const second = await post('/mock/interaction', { flow, username: 'mock-user', password: 'mock-password' });
    assert.equal(second.status, 200);
    assert.match(await second.text(), /模拟 IAM 多因素验证/u);
    if (verifyInvalid) assert.equal((await post('/mock/interaction', { flow, otp: '000000' })).status, 401);
    const completed = await post('/mock/interaction', { flow, otp: '123456' });
    assert.equal(completed.status, 302);
    if (verifyInvalid) assert.equal((await post('/mock/interaction', { flow, otp: '123456' })).status, 400);
    return completed;
  }

  const desktop = await login(authUrl, true);
  const callback = new URL(desktop.headers.get('location'));
  assert.equal(callback.origin, new URL(REDIRECT).origin);
  assert.equal(callback.pathname, new URL(REDIRECT).pathname);
  assert.equal(callback.searchParams.get('state'), 'desktop-state');
  const code = callback.searchParams.get('code');
  assert.ok(code);
  const desktopCookie = desktop.headers.get('set-cookie').split(';')[0];

  const exchangeForm = { grant_type: 'authorization_code', code, redirect_uri: REDIRECT, code_verifier: verifier };
  const missingSecret = await post('/token', { ...exchangeForm, client_id: CLIENT });
  assert.equal((await missingSecret.json()).error, 'invalid_client');
  const basic = `Basic ${Buffer.from(`${CLIENT}:mock-local-secret`).toString('base64')}`;
  const exchanged = await post('/token', exchangeForm, { authorization: basic });
  assert.equal(exchanged.status, 200);
  const tokens = await exchanged.json();
  assert.equal(tokens.expires_in, 90);
  const claims = JSON.parse(Buffer.from(tokens.id_token.split('.')[1], 'base64url'));
  assert.equal(claims.sub, 'E9001');

  const business = await login(`${issuer}/mock/business`);
  const businessCookie = business.headers.get('set-cookie').split(';')[0];
  assert.notEqual(businessCookie, desktopCookie);
  const businessPage = (cookie) => fetch(`${issuer}/mock/business`, { headers: { cookie } });
  assert.match(await (await businessPage(businessCookie)).text(), /业务浏览器已登录，身份 E9001/u);
  const signedOut = await post('/mock/business/logout', {}, { cookie: businessCookie });
  assert.equal(signedOut.status, 302);
  assert.match(signedOut.headers.get('set-cookie'), /Max-Age=0/u);
  assert.match(await (await businessPage(businessCookie)).text(), /模拟 IAM 登录/u);
  assert.match(await (await businessPage(desktopCookie)).text(), /业务浏览器已登录，身份 E9001/u);

  const renewed = await post('/token', {
    grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: CLIENT, client_secret: 'mock-local-secret',
  });
  assert.equal(renewed.status, 200);
  const renewedTokens = await renewed.json();
  assert.notEqual(renewedTokens.refresh_token, tokens.refresh_token);
  assert.equal(renewedTokens.expires_in, 90);
});

test('/userinfo 返回工号与邮箱声明（支持显式 MOCK_EMAIL 与 MOCK_EMAIL_DOMAIN 推导）', { timeout: 15_000 }, async (t) => {
  const explicitEmail = ['e9001', 'corp.test'].join('@');
  const { iamPort } = await startMock(t, {
    MOCK_SUBJECT: 'E9001',
    MOCK_EMAIL: explicitEmail,
    MOCK_WORK_NO_CLAIM: 'work_no',
    MOCK_EMAIL_CLAIM: 'mail',
  });
  const issuer = `http://127.0.0.1:${iamPort}`;
  await waitFor(`${issuer}/.well-known/openid-configuration`);
  const verifier = b64(randomBytes(32));
  const challenge = b64(createHash('sha256').update(verifier).digest());
  const authRes = await fetch(`${issuer}/authorize?client_id=${CLIENT}&redirect_uri=${encodeURIComponent(REDIRECT)}&state=s1&code_challenge=${challenge}`, {
    redirect: 'manual',
  });
  assert.equal(authRes.status, 302);
  const code = new URL(authRes.headers.get('location')).searchParams.get('code');
  const tokenRes = await fetch(`${issuer}/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT,
      code_verifier: verifier,
      client_id: CLIENT,
    }),
  });
  assert.equal(tokenRes.status, 200);
  const { access_token: accessToken } = await tokenRes.json();
  const userInfoRes = await fetch(`${issuer}/userinfo`, {
    headers: { authorization: `Bearer ${accessToken}` },
  });
  assert.equal(userInfoRes.status, 200);
  const userInfo = await userInfoRes.json();
  assert.deepEqual(userInfo, { sub: 'E9001', work_no: 'E9001', mail: explicitEmail });
});

test('/userinfo 在仅提供 MOCK_EMAIL_DOMAIN 时自动推导 <sub|workNo>@<domain>', { timeout: 15_000 }, async (t) => {
  const { iamPort } = await startMock(t, {
    MOCK_SUBJECT: '001533',
    MOCK_EMAIL_DOMAIN: 'corp.test',
  });
  const issuer = `http://127.0.0.1:${iamPort}`;
  await waitFor(`${issuer}/.well-known/openid-configuration`);
  const verifier = b64(randomBytes(32));
  const challenge = b64(createHash('sha256').update(verifier).digest());
  const authRes = await fetch(`${issuer}/authorize?client_id=${CLIENT}&redirect_uri=${encodeURIComponent(REDIRECT)}&state=s2&code_challenge=${challenge}`, {
    redirect: 'manual',
  });
  const code = new URL(authRes.headers.get('location')).searchParams.get('code');
  const tokenRes = await fetch(`${issuer}/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT,
      code_verifier: verifier,
      client_id: CLIENT,
    }),
  });
  const { access_token: accessToken } = await tokenRes.json();
  const userInfo = await (await fetch(`${issuer}/userinfo`, {
    headers: { authorization: `Bearer ${accessToken}` },
  })).json();
  assert.deepEqual(userInfo, {
    sub: '001533',
    employeeNumber: '001533',
    email: ['001533', 'corp.test'].join('@'),
  });
});

test('模拟 IAM 交互页面支持深浅色主题、预填默认凭据并安全回显错误态', { timeout: 15_000 }, async (t) => {
  const { iamPort } = await startMock(t, { MOCK_IAM_INTERACTIVE: '1' });
  const issuer = `http://127.0.0.1:${iamPort}`;
  await waitFor(`${issuer}/.well-known/openid-configuration`);
  const post = (path, params, headers) => fetch(new URL(path, issuer), {
    method: 'POST', body: new URLSearchParams(params), headers, redirect: 'manual',
  });

  const loginRes = await fetch(`${issuer}/mock/business`);
  assert.equal(loginRes.status, 200);
  assert.equal(loginRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(loginRes.headers.get('cache-control'), 'no-store');
  const loginHtml = await loginRes.text();
  assert.match(loginHtml, /<meta name="color-scheme" content="light dark">/u);
  assert.match(loginHtml, /color-scheme:\s*light dark;/u);
  assert.match(loginHtml, /@media \(prefers-color-scheme: dark\)/u);
  assert.match(loginHtml, /light-dark\(/u);
  assert.match(loginHtml, /name="username" value="mock-user"/u);
  assert.match(loginHtml, /name="password" value="mock-password"/u);
  assert.match(loginHtml, /id="toggle-password"[^>]*aria-pressed="false"/u);
  assert.match(loginHtml, /id="fill-defaults"/u);
  const flow = loginHtml.match(/name="flow" value="([\w-]+)"/u)?.[1];
  assert.ok(flow);

  const xssUser = '<script>alert(1)</script>';
  const badLogin = await post('/mock/interaction', { flow, username: xssUser, password: 'wrong' });
  assert.equal(badLogin.status, 401);
  const badLoginHtml = await badLogin.text();
  assert.match(badLoginHtml, /role="alert"/u);
  assert.match(badLoginHtml, /aria-invalid="true"/u);
  assert.match(badLoginHtml, /value="&lt;script&gt;alert\(1\)&lt;\/script&gt;"/u);
  assert.doesNotMatch(badLoginHtml, /<script>alert\(1\)<\/script>/u);
  assert.match(badLoginHtml, /name="password" value=""/u);

  const mfaRes = await post('/mock/interaction', { flow, username: 'mock-user', password: 'mock-password' });
  assert.equal(mfaRes.status, 200);
  const mfaHtml = await mfaRes.text();
  assert.match(mfaHtml, /模拟 IAM 多因素验证/u);
  assert.match(mfaHtml, /name="otp" value="123456"/u);
  assert.match(mfaHtml, /autocomplete="one-time-code"/u);

  const badMfa = await post('/mock/interaction', { flow, otp: '000000' });
  assert.equal(badMfa.status, 401);
  const badMfaHtml = await badMfa.text();
  assert.match(badMfaHtml, /role="alert"/u);
  assert.match(badMfaHtml, /name="otp" value=""/u);

  const done = await post('/mock/interaction', { flow, otp: '123456' });
  assert.equal(done.status, 302);
  const cookie = done.headers.get('set-cookie').split(';')[0];
  const businessHtml = await (await fetch(`${issuer}/mock/business`, { headers: { cookie } })).text();
  assert.match(businessHtml, /<meta name="color-scheme" content="light dark">/u);
  assert.match(businessHtml, /业务浏览器已登录，身份 E9001/u);
  assert.match(businessHtml, /退出业务会话/u);
});
