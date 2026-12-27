#!/usr/bin/env node
/**
 * 独立模拟 IAM + 模型网关（本地 UAT / 目标机验证用测试资源）。
 *
 * 它只依赖 Node.js 标准库，供没有真实企业 IAM 的机器验证**已打包**的交付包：
 * 交付包仍按 issuer/gateway 打包，这里只在本机复现同样的地址与协议形态。
 * 不是企业服务，不校验真实主体，也不产生真实令牌；不要暴露到共享网络。
 *
 *   node scripts/probe/mock-iam-gateway.mjs
 *
 * 环境变量：
 *   MOCK_IAM_HOSTNAME 默认 127.0.0.1，只改变发布的 issuer 和 IAM 端点
 *   MOCK_IAM_PORT     默认 5599
 *   MOCK_GATEWAY_HOSTNAME 默认 127.0.0.1，只改变发布的网关地址
 *   MOCK_GATEWAY_PORT 默认 5600
 *   MOCK_GATEWAY_PREFIX 默认 /v1，网关模型目录与对话的路径前缀
 *   MOCK_GATEWAY_MODELS 默认 mock-chat-1，逗号分隔的模型清单，首个为默认模型
 *   MOCK_GATEWAY_URL  可选：用户提供的完整网关 base URL（绝对 http/https，不带凭据、查询、片段），
 *                     设置后不启动内置 mock 网关；不能与 MOCK_GATEWAY_HOSTNAME/PORT/PREFIX 同时设置
 *   MOCK_CLIENT_ID    默认 heluo-local-uat
 *   MOCK_SUBJECT      默认 E1001
 *   MOCK_WORK_NO      可选：/userinfo 返回的工号声明值（默认与 sub 一致）
 *   MOCK_WORK_NO_CLAIM 可选：/userinfo 工号声明键名（默认 employeeNumber）
 *   MOCK_EMAIL        可选：/userinfo 返回的完整邮箱声明值
 *   MOCK_EMAIL_DOMAIN 可选：未设 MOCK_EMAIL 时按 <sub|workNo>@<domain> 推导邮箱
 *   MOCK_EMAIL_CLAIM  可选：/userinfo 邮箱声明键名（默认 email）
 *   MOCK_IAM_INTERACTIVE        设为 1 时显示合成登录及 MFA 表单
 *   MOCK_IAM_ACCESS_TTL_SECONDS 默认 3600
 *   MOCK_IAM_CLIENT_SECRET      可选合成客户端凭据（Basic / POST）
 *   MOCK_IAM_LOG                设为 1 时按请求输出单行日志（方法、路径、状态、耗时）
 *   MOCK_IAM_PRINT_CONFIG       设为 1 或传 --print-config 时只输出配置块，不监听端口
 *
 * 能力：Discovery、授权码 + PKCE S256、RS256 ID Token 与 JWKS、刷新轮换、撤销
 * （POST 表单与 D1 的 GET ?access_token= 两种），以及模型目录、流式对话。
 * Discovery 也接受带路径前缀的 well-known 地址，网关的地址、路径前缀和模型清单
 * 可按交付包的实际形态配置，便于复现不同的发现地址与网关形态。
 */

import { createServer } from 'node:http';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';

const IAM_PORT = Number(process.env.MOCK_IAM_PORT ?? 5599);
const IAM_HOSTNAME = (process.env.MOCK_IAM_HOSTNAME ?? '127.0.0.1').toLowerCase();
const GW_MODELS = [...new Set((process.env.MOCK_GATEWAY_MODELS ?? 'mock-chat-1').split(',').map(value => value.trim()).filter(Boolean))];
const GW_MODELS_SET = Object.hasOwn(process.env, 'MOCK_GATEWAY_MODELS');
const USER_GATEWAY_URL = process.env.MOCK_GATEWAY_URL;
const HAS_USER_GATEWAY = USER_GATEWAY_URL !== undefined;
let GW_PORT = 5600;
let GW_HOSTNAME = '127.0.0.1';
let GW_PREFIX = '/v1';
const CLIENT_ID = process.env.MOCK_CLIENT_ID ?? 'heluo-local-uat';
const SUBJECT = process.env.MOCK_SUBJECT ?? 'E1001';
const WORK_NO = (process.env.MOCK_WORK_NO ?? '').trim();
const WORK_NO_CLAIM = (process.env.MOCK_WORK_NO_CLAIM ?? 'employeeNumber').trim() || 'employeeNumber';
const EMAIL = (process.env.MOCK_EMAIL ?? '').trim();
const EMAIL_DOMAIN = (process.env.MOCK_EMAIL_DOMAIN ?? '').trim().toLowerCase();
const EMAIL_CLAIM = (process.env.MOCK_EMAIL_CLAIM ?? 'email').trim() || 'email';
const INTERACTIVE = process.env.MOCK_IAM_INTERACTIVE === '1';
const CLIENT_SECRET = process.env.MOCK_IAM_CLIENT_SECRET;
const ACCESS_TTL_SECONDS = Number(process.env.MOCK_IAM_ACCESS_TTL_SECONDS ?? 3600);
if (!Number.isInteger(IAM_PORT) || IAM_PORT < 1 || IAM_PORT > 65535) {
  throw new Error('MOCK_IAM_PORT 必须是 1-65535 的整数');
}
if (!Number.isInteger(ACCESS_TTL_SECONDS) || ACCESS_TTL_SECONDS < 1) {
  throw new Error('MOCK_IAM_ACCESS_TTL_SECONDS 必须是正整数');
}
const hostnamePattern = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
function assertHostname(value, name, portName) {
  if (value.length > 253 || !hostnamePattern.test(value) || !URL.canParse(`http://${value}`)) {
    throw new Error(`${name} 必须是 ASCII 主机名，端口由 ${portName} 配置`);
  }
}
assertHostname(IAM_HOSTNAME, 'MOCK_IAM_HOSTNAME', 'MOCK_IAM_PORT');
if (GW_MODELS.length === 0 || GW_MODELS.some(id => !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u.test(id))) {
  throw new Error('MOCK_GATEWAY_MODELS 必须是逗号分隔的模型 ID');
}
const ISSUER = `http://${IAM_HOSTNAME}:${IAM_PORT}`;
let GATEWAY_BASE;
if (HAS_USER_GATEWAY) {
  for (const name of ['MOCK_GATEWAY_HOSTNAME', 'MOCK_GATEWAY_PORT', 'MOCK_GATEWAY_PREFIX']) {
    if (Object.hasOwn(process.env, name)) throw new Error(`MOCK_GATEWAY_URL 不能与 ${name} 同时设置`);
  }
  let url;
  try { url = new URL(USER_GATEWAY_URL); } catch { /* 下面统一报错 */ }
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')
      || url.username || url.password || url.search || url.hash) {
    throw new Error('MOCK_GATEWAY_URL 必须是绝对 http/https 网关地址，不能带凭据、查询或片段');
  }
  url.pathname = url.pathname.replace(/\/+$/u, '');
  GATEWAY_BASE = url.href.replace(/\/$/u, '');
} else {
  GW_PORT = Number(process.env.MOCK_GATEWAY_PORT ?? 5600);
  GW_HOSTNAME = (process.env.MOCK_GATEWAY_HOSTNAME ?? '127.0.0.1').toLowerCase();
  GW_PREFIX = process.env.MOCK_GATEWAY_PREFIX ?? '/v1';
  if (!Number.isInteger(GW_PORT) || GW_PORT < 1 || GW_PORT > 65535) {
    throw new Error('MOCK_GATEWAY_PORT 必须是 1-65535 的整数');
  }
  assertHostname(GW_HOSTNAME, 'MOCK_GATEWAY_HOSTNAME', 'MOCK_GATEWAY_PORT');
  if (!/^\/(?:[A-Za-z0-9._~-]+)(?:\/[A-Za-z0-9._~-]+)*$/u.test(GW_PREFIX)) {
    throw new Error('MOCK_GATEWAY_PREFIX 必须是 / 开头的路径，例如 /v1 或 /gateway/v1');
  }
  GATEWAY_BASE = `http://${GW_HOSTNAME}:${GW_PORT}${GW_PREFIX}`;
}
const WELL_KNOWN = '/.well-known/openid-configuration';
const LOG_REQUESTS = process.env.MOCK_IAM_LOG === '1';
const b64 = (buf) => Buffer.from(buf).toString('base64url');

// 制作期输入，供私有包烘焙进 cordis.patch.yml。已打包交付包里的显式值优先于运行时环境变量，
// 所以这里同时提示运行期改指向的实际做法，避免把这段配置当成运行时开关。
if (process.env.MOCK_IAM_PRINT_CONFIG === '1' || process.argv.includes('--print-config')) {
  const authMode = CLIENT_SECRET ? 'confidential' : 'public';
  process.stdout.write([
    '# 单机模拟配置（制作期输入，随包烘焙进 cordis.patch.yml）。',
    '# 已打包交付包：包内显式值优先于运行时环境变量，改指向见《IAM 本地模拟验收指南》。',
    `plugin.iam.authMode=${authMode}`,
    `plugin.iam.clientId=${CLIENT_ID}`,
    `plugin.iam.discoveryUrl=${ISSUER}${WELL_KNOWN}`,
    'plugin.iam.allowInsecureHttp=true',
    `plugin.iam.managedModels.baseURL=${GATEWAY_BASE}`,
    'plugin.iam.defaultProvider=enterprise',
    ...(!HAS_USER_GATEWAY || GW_MODELS_SET ? [`plugin.iam.defaultModel=${GW_MODELS[0]}`] : []),
    '',
  ].join('\n'));
  process.exit(0);
}

// 目标机取证用：按请求输出一行（侧别、方法、路径、状态、耗时），不记录查询凭据与请求体。
const logRequests = (side, server) => server.on('request', (req, res) => {
  if (!LOG_REQUESTS) return;
  const started = Date.now();
  res.on('finish', () => {
    const path = new URL(req.url ?? '/', ISSUER).pathname;
    console.log(`${side} ${req.method} ${path} ${res.statusCode} ${Date.now() - started}ms`);
  });
});

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'mock-key-1', use: 'sig', alg: 'RS256' };
const codes = new Map();
const access = new Map();
const refresh = new Map();
const interactions = new Map();
const browserSessions = new Set();
const cookieName = 'mock_iam_session';

function signJwt(payload) {
  const header = { alg: 'RS256', kid: jwk.kid, typ: 'JWT' };
  const input = `${b64(JSON.stringify(header))}.${b64(JSON.stringify(payload))}`;
  const signature = sign('RSA-SHA256', Buffer.from(input), privateKey);
  return `${input}.${b64(signature)}`;
}

function idToken({ sub, nonce, accessToken }) {
  const now = Math.floor(Date.now() / 1000);
  const digest = createHash('sha256').update(accessToken, 'ascii').digest();
  return signJwt({
    iss: ISSUER, aud: CLIENT_ID, sub, iat: now, exp: now + 3600,
    nonce, at_hash: b64(digest.subarray(0, digest.length / 2)),
  });
}

function tokenResponse({ sub, nonce }, form) {
  const at = `at-${b64(randomBytes(18))}`;
  const rt = `rt-${b64(randomBytes(18))}`;
  access.set(at, { sub, exp: Date.now() + ACCESS_TTL_SECONDS * 1000 });
  refresh.set(rt, { sub, nonce });
  const body = {
    access_token: at, token_type: 'Bearer', expires_in: ACCESS_TTL_SECONDS,
    refresh_token: rt, scope: form.get('scope') ?? 'openid profile offline_access',
    id_token: idToken({ sub, nonce, accessToken: at }),
  };
  return body;
}

const send = (res, status, body, type = 'application/json') => {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, { 'content-type': type, 'content-length': Buffer.byteLength(text) });
  res.end(text);
};
const readRaw = (req) => new Promise((resolve, reject) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  req.on('error', reject);
});
const readForm = (req) => new Promise((resolve, reject) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => resolve(new URLSearchParams(Buffer.concat(chunks).toString('utf8'))));
  req.on('error', reject);
});
const pkce = (verifier) => b64(createHash('sha256').update(verifier).digest());

function redirect(res, location) {
  res.writeHead(302, { location });
  return res.end();
}

function authorize(res, { redirectUri, state, challenge, nonce }) {
  const code = b64(randomBytes(16));
  codes.set(code, { challenge, redirectUri, nonce, sub: SUBJECT });
  const location = new URL(redirectUri);
  location.searchParams.set('code', code);
  location.searchParams.set('state', state);
  return redirect(res, location.toString());
}

function clientAuthenticated(req, form) {
  const authorization = req.headers.authorization;
  if (!authorization) return form.get('client_id') === CLIENT_ID && form.get('client_secret') === CLIENT_SECRET;
  const encode = (value) => new URLSearchParams({ value }).toString().slice('value='.length);
  const expected = Buffer.from(`${encode(CLIENT_ID)}:${encode(CLIENT_SECRET)}`).toString('base64');
  const basic = authorization.match(/^Basic (\S+)$/iu);
  return basic?.[1] === expected && !form.has('client_id') && !form.has('client_secret');
}

function browserSession(req) {
  const cookies = (req.headers.cookie ?? '').split(';').map((cookie) => cookie.trim());
  return cookies.find((cookie) => cookie.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
}

function html(res, status, title, content) {
  res.setHeader('cache-control', 'no-store');
  return send(res, status, `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<style>body{font:1rem system-ui,sans-serif;max-width:24rem;margin:3rem auto;padding:0 1rem}label{display:block;margin-bottom:1rem}input{display:block;font:inherit;padding:.4rem}button{font:inherit;padding:.4rem .85rem}</style>
<main><h1>${title}</h1>${content}</main></html>`, 'text/html; charset=utf-8');
}

function interactionForm(res, flow, step, status = 200) {
  const login = step === 'login';
  const fields = login
    ? '<label>账号<input name="username" autocomplete="username" required></label><label>密码<input type="password" name="password" autocomplete="current-password" required></label>'
    : '<label>验证码<input name="otp" inputmode="numeric" autocomplete="one-time-code" required></label>';
  const error = status === 401 ? `<p role="alert">${login ? '账号或密码不正确' : '验证码不正确'}</p>` : '';
  return html(res, status, login ? '模拟 IAM 登录' : '模拟 IAM 多因素验证', `${error}
<form method="post" action="/mock/interaction"><input type="hidden" name="flow" value="${flow}">
${fields}<button type="submit">${login ? '登录' : '验证'}</button></form>`);
}

function startInteraction(res, authorization) {
  const flow = b64(randomBytes(16));
  const now = Date.now();
  for (const [id, entry] of interactions) {
    if (entry.expires <= now) interactions.delete(id);
  }
  interactions.set(flow, { authorization, step: 'login', expires: now + 300_000 });
  return interactionForm(res, flow, 'login');
}

async function advanceInteraction(req, res) {
  const form = await readForm(req);
  const flow = form.get('flow');
  const entry = interactions.get(flow);
  if (!entry || entry.expires <= Date.now()) {
    interactions.delete(flow);
    return send(res, 400, { error: 'invalid_request' });
  }
  if (entry.step === 'login') {
    if (form.get('username') !== 'mock-user' || form.get('password') !== 'mock-password') {
      return interactionForm(res, flow, 'login', 401);
    }
    entry.step = 'mfa';
    return interactionForm(res, flow, 'mfa');
  }
  if (form.get('otp') !== '123456') return interactionForm(res, flow, 'mfa', 401);
  interactions.delete(flow);
  const session = b64(randomBytes(16));
  browserSessions.delete(browserSession(req));
  browserSessions.add(session);
  res.setHeader('set-cookie', `${cookieName}=${session}; Path=/; HttpOnly; SameSite=Strict`);
  if (entry.authorization) return authorize(res, entry.authorization);
  return redirect(res, '/mock/business');
}

function clearBrowserSession(req, res) {
  browserSessions.delete(browserSession(req));
  res.setHeader('set-cookie', `${cookieName}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`);
}

const iam = createServer(async (req, res) => {
  const url = new URL(req.url, ISSUER);
  if (url.pathname.endsWith(WELL_KNOWN)) {
    return send(res, 200, {
      issuer: ISSUER,
      authorization_endpoint: `${ISSUER}/authorize`,
      token_endpoint: `${ISSUER}/token`,
      jwks_uri: `${ISSUER}/jwks`,
      revocation_endpoint: `${ISSUER}/revoke`,
      end_session_endpoint: `${ISSUER}/logout`,
      userinfo_endpoint: `${ISSUER}/userinfo`,
      response_types_supported: ['code'],
      code_challenge_methods_supported: ['S256'],
      subject_types_supported: ['public'],
      id_token_signing_alg_values_supported: ['RS256'],
      token_endpoint_auth_methods_supported: CLIENT_SECRET ? ['client_secret_basic', 'client_secret_post'] : ['none'],
    });
  }
  if (url.pathname === '/jwks') return send(res, 200, { keys: [jwk] });
  if (url.pathname === '/authorize') {
    const redirectUri = url.searchParams.get('redirect_uri');
    const state = url.searchParams.get('state');
    const challenge = url.searchParams.get('code_challenge');
    if (!redirectUri || !URL.canParse(redirectUri) || !state || !challenge || url.searchParams.get('client_id') !== CLIENT_ID) {
      return send(res, 400, { error: 'invalid_request' });
    }
    const authorization = { redirectUri, state, challenge, nonce: url.searchParams.get('nonce') };
    if (INTERACTIVE) {
      const callback = new URL(redirectUri);
      if (callback.protocol !== 'http:' || !['127.0.0.1', '[::1]', 'localhost'].includes(callback.hostname)) {
        return send(res, 400, { error: 'invalid_request' });
      }
      return startInteraction(res, authorization);
    }
    return authorize(res, authorization);
  }
  if (INTERACTIVE && url.pathname === '/mock/interaction' && req.method === 'POST') return advanceInteraction(req, res);
  if (INTERACTIVE && url.pathname === '/mock/business' && req.method === 'GET') {
    if (!browserSessions.has(browserSession(req))) return startInteraction(res);
    const subject = SUBJECT.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    return html(res, 200, `业务浏览器已登录，身份 ${subject}`,
      '<form method="post" action="/mock/business/logout"><button type="submit">退出业务会话</button></form>');
  }
  if (INTERACTIVE && url.pathname === '/mock/business/logout' && req.method === 'POST') {
    clearBrowserSession(req, res);
    return redirect(res, '/mock/business');
  }
  if (url.pathname === '/token' && req.method === 'POST') {
    const form = await readForm(req);
    if (CLIENT_SECRET && !clientAuthenticated(req, form)) return send(res, 400, { error: 'invalid_client' });
    const grantType = form.get('grant_type');
    if (grantType === 'authorization_code') {
      const entry = codes.get(form.get('code'));
      if (!entry) return send(res, 400, { error: 'invalid_grant' });
      if (!CLIENT_SECRET && form.get('client_id') !== CLIENT_ID) return send(res, 400, { error: 'invalid_client' });
      if (pkce(form.get('code_verifier') ?? '') !== entry.challenge) return send(res, 400, { error: 'invalid_grant' });
      codes.delete(form.get('code'));
      return send(res, 200, tokenResponse(entry, form));
    }
    if (grantType === 'refresh_token') {
      const entry = refresh.get(form.get('refresh_token'));
      if (!entry) return send(res, 400, { error: 'invalid_grant' });
      refresh.delete(form.get('refresh_token'));
      return send(res, 200, tokenResponse(entry, form));
    }
    return send(res, 400, { error: 'unsupported_grant_type' });
  }
  if (url.pathname === '/revoke' && req.method === 'GET') {
    // D1 provider shape: token as credential in the query, result flag in JSON.
    const token = url.searchParams.get('access_token') ?? '';
    access.delete(token);
    return send(res, 200, { result: true });
  }
  if (url.pathname === '/revoke' && req.method === 'POST') {
    const form = await readForm(req);
    if (CLIENT_SECRET && !clientAuthenticated(req, form)) return send(res, 400, { error: 'invalid_client' });
    access.delete(form.get('token'));
    refresh.delete(form.get('token'));
    return send(res, 200, {});
  }
  if (url.pathname === '/userinfo') {
    const token = (req.headers.authorization ?? '').replace(/^Bearer /u, '');
    const entry = access.get(token);
    if (!entry || entry.exp <= Date.now()) {
      access.delete(token);
      return send(res, 401, { error: 'invalid_token' });
    }
    const claims = { sub: entry.sub };
    const workNo = WORK_NO || entry.sub;
    if (workNo) claims[WORK_NO_CLAIM] = workNo;
    const email = EMAIL || (EMAIL_DOMAIN && workNo && !workNo.includes('@') ? `${workNo}@${EMAIL_DOMAIN}` : '');
    if (email) claims[EMAIL_CLAIM] = email;
    return send(res, 200, claims);
  }
  if (url.pathname === '/logout') {
    if (INTERACTIVE) clearBrowserSession(req, res);
    const target = url.searchParams.get('post_logout_redirect_uri');
    if (target) return redirect(res, target);
    return send(res, 200, 'logged out', 'text/plain');
  }
  send(res, 404, { error: 'not_found' });
});

const sse = (res, payload) => res.write(`data: ${typeof payload === 'string' ? payload : JSON.stringify(payload)}\n\n`);

const gateway = createServer(async (req, res) => {
  const url = new URL(req.url, GATEWAY_BASE);
  if (!url.pathname.startsWith(`${GW_PREFIX}/`)) return send(res, 404, { error: 'not_found' });
  if (!req.headers.authorization?.startsWith('Bearer ')) {
    return send(res, 401, { error: { code: 'invalid_api_key', message: 'missing credential' } });
  }
  if (url.pathname === `${GW_PREFIX}/models`) {
    return send(res, 200, { object: 'list', data: GW_MODELS.map(id => ({ id, object: 'model', owned_by: 'mock' })) });
  }
  if (url.pathname === `${GW_PREFIX}/chat/completions` && req.method === 'POST') {
    const body = JSON.parse((await readRaw(req)) || '{}');
    const model = body.model ?? GW_MODELS[0];
    const reply = '这是本地模拟网关的回复：凭据与身份链路已打通。';
    if (body.stream !== true) {
      return send(res, 200, {
        id: 'chatcmpl-mock', object: 'chat.completion', created: Math.floor(Date.now() / 1000), model,
        choices: [{ index: 0, message: { role: 'assistant', content: reply }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 12, completion_tokens: 20, total_tokens: 32 },
      });
    }
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive' });
    const created = Math.floor(Date.now() / 1000);
    const base = { id: 'chatcmpl-mock', object: 'chat.completion.chunk', created, model };
    sse(res, { ...base, choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }] });
    for (const piece of reply.match(/.{1,6}/gsu) ?? []) {
      sse(res, { ...base, choices: [{ index: 0, delta: { content: piece }, finish_reason: null }] });
    }
    sse(res, { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
    sse(res, '[DONE]');
    return res.end();
  }
  send(res, 404, { error: 'not_found' });
});

logRequests('iam', iam);
logRequests('gw', gateway);
iam.listen(IAM_PORT, '127.0.0.1', () => console.log(`mock IAM      ${ISSUER}`));
if (HAS_USER_GATEWAY) {
  console.log(`user gateway  ${GATEWAY_BASE} (MOCK_GATEWAY_URL; built-in mock gateway not started)`);
} else {
  gateway.listen(GW_PORT, '127.0.0.1', () => console.log(`mock gateway  ${GATEWAY_BASE}`));
}
