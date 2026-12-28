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
const DEFAULT_MOCK_USERNAME = 'mock-user';
const DEFAULT_MOCK_PASSWORD = 'mock-password';
const DEFAULT_MOCK_OTP = '123456';
const escapeHtml = (value) => String(value ?? '')
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&#39;');
const ISSUER_HOST = new URL(ISSUER).host;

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

function html(res, status, title, content, { subtitle = '', eyebrow = '本地模拟环境', icon = 'shield', script = '' } = {}) {
  res.setHeader('cache-control', 'no-store');
  res.setHeader('x-content-type-options', 'nosniff');
  const iconSvg = icon === 'check'
    ? '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="m8.5 12.5 2.4 2.4 4.8-5.1"/></svg>'
    : '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 5 6v6c0 4.5 3 7.8 7 9 4-1.2 7-4.5 7-9V6l-7-3Z"/><path d="m9.5 12 1.8 1.8 3.4-3.6"/></svg>';
  const iconClass = icon === 'check' ? 'brand-mark is-success' : 'brand-mark';
  const safeTitle = escapeHtml(title);
  const safeHost = escapeHtml(ISSUER_HOST);
  const subtitleHtml = subtitle ? `<p class="lead">${escapeHtml(subtitle)}</p>` : '';
  const scriptHtml = script ? `<script>${script}</script>` : '';
  return send(res, status, `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${safeTitle}</title>
<style>
  :root {
    --bg-light: #F4F8FC;
    --bg-dark: #090E1A;
    --surface-light: #FFFFFF;
    --surface-dark: #111827;
    --field-bg-light: #F8FAFC;
    --field-bg-dark: #0B1222;
    --ink-light: #0E2A52;
    --ink-dark: #F1F5F9;
    --muted-light: #48607E;
    --muted-dark: #94A3B8;
    --border-light: #D7E3F0;
    --border-dark: rgba(148, 163, 184, 0.22);
    --field-border-light: #94A3B8;
    --field-border-dark: rgba(148, 163, 184, 0.36);
    --accent-light: #2563EB;
    --accent-dark: #3B82F6;
    --accent-hover-light: #1D4ED8;
    --accent-hover-dark: #2563EB;
    --cyan-light: #003584;
    --cyan-dark: #38BDF8;
    --pill-bg-light: #EFF5FB;
    --pill-bg-dark: rgba(37, 99, 235, 0.16);
    --pill-border-light: #C0D6EC;
    --pill-border-dark: rgba(56, 189, 248, 0.30);
    --btn-sec-bg-light: #F8FAFC;
    --btn-sec-bg-dark: rgba(30, 41, 59, 0.72);
    --btn-sec-hover-light: #EEF4FA;
    --btn-sec-hover-dark: rgba(51, 65, 85, 0.88);
    --danger-light: #B91C1C;
    --danger-dark: #FCA5A5;
    --danger-bg-light: #FEF2F2;
    --danger-bg-dark: rgba(239, 68, 68, 0.14);
    --danger-border-light: #FECACA;
    --danger-border-dark: rgba(248, 113, 113, 0.38);
    --success-light: #047857;
    --success-dark: #34D399;
    --success-bg-light: #ECFDF5;
    --success-bg-dark: rgba(16, 185, 129, 0.15);
    --success-border-light: #A7F3D0;
    --success-border-dark: rgba(52, 211, 153, 0.38);
    --shadow-light: 0 16px 40px -12px rgba(14, 42, 82, 0.12), 0 4px 12px rgba(14, 42, 82, 0.05);
    --shadow-dark: 0 20px 48px -12px rgba(0, 0, 0, 0.55), 0 0 0 1px rgba(148, 163, 184, 0.10);

    --bg: var(--bg-light);
    --surface: var(--surface-light);
    --field-bg: var(--field-bg-light);
    --ink: var(--ink-light);
    --muted: var(--muted-light);
    --border: var(--border-light);
    --field-border: var(--field-border-light);
    --accent: var(--accent-light);
    --accent-hover: var(--accent-hover-light);
    --cyan: var(--cyan-light);
    --pill-bg: var(--pill-bg-light);
    --pill-border: var(--pill-border-light);
    --btn-sec-bg: var(--btn-sec-bg-light);
    --btn-sec-hover: var(--btn-sec-hover-light);
    --danger: var(--danger-light);
    --danger-bg: var(--danger-bg-light);
    --danger-border: var(--danger-border-light);
    --success: var(--success-light);
    --success-bg: var(--success-bg-light);
    --success-border: var(--success-border-light);
    --shadow: var(--shadow-light);

    color-scheme: light dark;
    accent-color: var(--accent);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: var(--bg-dark);
      --surface: var(--surface-dark);
      --field-bg: var(--field-bg-dark);
      --ink: var(--ink-dark);
      --muted: var(--muted-dark);
      --border: var(--border-dark);
      --field-border: var(--field-border-dark);
      --accent: var(--accent-dark);
      --accent-hover: var(--accent-hover-dark);
      --cyan: var(--cyan-dark);
      --pill-bg: var(--pill-bg-dark);
      --pill-border: var(--pill-border-dark);
      --btn-sec-bg: var(--btn-sec-bg-dark);
      --btn-sec-hover: var(--btn-sec-hover-dark);
      --danger: var(--danger-dark);
      --danger-bg: var(--danger-bg-dark);
      --danger-border: var(--danger-border-dark);
      --success: var(--success-dark);
      --success-bg: var(--success-bg-dark);
      --success-border: var(--success-border-dark);
      --shadow: var(--shadow-dark);
    }
  }
  @supports (color: light-dark(white, black)) {
    :root {
      --bg: light-dark(var(--bg-light), var(--bg-dark));
      --surface: light-dark(var(--surface-light), var(--surface-dark));
      --field-bg: light-dark(var(--field-bg-light), var(--field-bg-dark));
      --ink: light-dark(var(--ink-light), var(--ink-dark));
      --muted: light-dark(var(--muted-light), var(--muted-dark));
      --border: light-dark(var(--border-light), var(--border-dark));
      --field-border: light-dark(var(--field-border-light), var(--field-border-dark));
      --accent: light-dark(var(--accent-light), var(--accent-dark));
      --accent-hover: light-dark(var(--accent-hover-light), var(--accent-hover-dark));
      --cyan: light-dark(var(--cyan-light), var(--cyan-dark));
      --pill-bg: light-dark(var(--pill-bg-light), var(--pill-bg-dark));
      --pill-border: light-dark(var(--pill-border-light), var(--pill-border-dark));
      --btn-sec-bg: light-dark(var(--btn-sec-bg-light), var(--btn-sec-bg-dark));
      --btn-sec-hover: light-dark(var(--btn-sec-hover-light), var(--btn-sec-hover-dark));
      --danger: light-dark(var(--danger-light), var(--danger-dark));
      --danger-bg: light-dark(var(--danger-bg-light), var(--danger-bg-dark));
      --danger-border: light-dark(var(--danger-border-light), var(--danger-border-dark));
      --success: light-dark(var(--success-light), var(--success-dark));
      --success-bg: light-dark(var(--success-bg-light), var(--success-bg-dark));
      --success-border: light-dark(var(--success-border-light), var(--success-border-dark));
    }
  }
  *, *::before, *::after { box-sizing: border-box; }
  html, body { height: 100%; }
  body {
    margin: 0;
    min-height: 100vh;
    min-height: 100dvh;
    display: flex;
    padding: 24px 16px;
    background: var(--bg);
    color: var(--ink);
    font-size: 15px;
    line-height: 1.5;
    -webkit-font-smoothing: antialiased;
  }
  .card {
    position: relative;
    width: min(100%, 420px);
    margin: auto;
    padding: 28px 26px 22px;
    border-radius: 16px;
    background: var(--surface);
    border: 1px solid var(--border);
    box-shadow: var(--shadow);
    overflow: hidden;
  }
  .card::before {
    content: "";
    position: absolute;
    inset: 0 0 auto;
    height: 3px;
    background: linear-gradient(90deg, var(--accent), var(--cyan));
  }
  .card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    margin-bottom: 18px;
  }
  .brand-row {
    display: inline-flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }
  .brand-mark {
    width: 36px;
    height: 36px;
    flex-shrink: 0;
    border-radius: 10px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: var(--pill-bg);
    border: 1px solid var(--pill-border);
    color: var(--accent);
  }
  .brand-mark.is-success {
    background: var(--success-bg);
    border-color: var(--success-border);
    color: var(--success);
  }
  .env-badge {
    display: inline-flex;
    align-items: center;
    padding: 2px 9px;
    border-radius: 999px;
    background: var(--pill-bg);
    border: 1px solid var(--pill-border);
    color: var(--cyan);
    font-size: 12px;
    font-weight: 600;
    white-space: nowrap;
  }
  .host-pill {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 12px;
    color: var(--muted);
    background: var(--field-bg);
    border: 1px solid var(--border);
    border-radius: 999px;
    padding: 2px 9px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 170px;
    font-variant-numeric: tabular-nums;
  }
  h1 {
    margin: 0;
    font-size: 20px;
    line-height: 1.35;
    font-weight: 650;
    letter-spacing: -0.01em;
    color: var(--ink);
  }
  .lead {
    margin: 6px 0 0;
    font-size: 13.5px;
    line-height: 1.55;
    color: var(--muted);
  }
  .steps {
    list-style: none;
    margin: 18px 0 0;
    padding: 0;
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
  }
  .step {
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 7px 10px;
    border-radius: 9px;
    border: 1px solid var(--border);
    background: var(--field-bg);
    color: var(--muted);
    font-size: 12.5px;
    font-weight: 500;
  }
  .step-num {
    width: 19px;
    height: 19px;
    flex-shrink: 0;
    border-radius: 50%;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 11px;
    font-weight: 700;
    border: 1px solid var(--field-border);
    color: var(--muted);
  }
  .step.is-active {
    border-color: var(--accent);
    background: var(--pill-bg);
    color: var(--ink);
    font-weight: 600;
  }
  .step.is-active .step-num {
    background: var(--accent);
    border-color: var(--accent);
    color: #FFFFFF;
  }
  .step.is-done {
    border-color: var(--success-border);
    background: var(--success-bg);
    color: var(--success);
  }
  .step.is-done .step-num {
    background: var(--success);
    border-color: var(--success);
    color: #FFFFFF;
  }
  .alert {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    margin: 16px 0 0;
    padding: 10px 12px;
    border-radius: 10px;
    border: 1px solid var(--danger-border);
    background: var(--danger-bg);
    color: var(--danger);
    font-size: 13px;
    line-height: 1.5;
  }
  .alert svg { flex-shrink: 0; margin-top: 2px; }
  form { margin-top: 18px; }
  .field {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin-bottom: 14px;
  }
  label {
    font-size: 13px;
    font-weight: 600;
    color: var(--ink);
  }
  .field-hint {
    margin: 0;
    font-size: 12.5px;
    color: var(--muted);
    line-height: 1.45;
  }
  .input-wrap {
    position: relative;
    display: flex;
    align-items: center;
  }
  input[type="text"],
  input[type="password"] {
    width: 100%;
    min-height: 44px;
    padding: 10px 12px;
    border-radius: 10px;
    border: 1px solid var(--field-border);
    background: var(--field-bg);
    color: var(--ink);
    font: inherit;
    font-size: max(1rem, 15px);
    line-height: 1.4;
    transition: border-color 140ms ease, box-shadow 140ms ease;
  }
  .input-wrap input { padding-right: 44px; }
  input[type="text"]:hover,
  input[type="password"]:hover {
    border-color: var(--accent);
  }
  input[type="text"]:focus-visible,
  input[type="password"]:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
    border-color: var(--accent);
  }
  input[aria-invalid="true"] {
    border-color: var(--danger);
  }
  input[aria-invalid="true"]:focus-visible {
    outline-color: var(--danger);
    border-color: var(--danger);
  }
  input.otp-input {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 1.25rem;
    letter-spacing: 0.3em;
    text-align: center;
    font-variant-numeric: tabular-nums;
  }
  .icon-btn {
    position: absolute;
    right: 4px;
    width: 36px;
    height: 36px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--muted);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: background-color 120ms ease, color 120ms ease;
  }
  .icon-btn:hover { background: var(--btn-sec-hover); color: var(--ink); }
  .icon-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .icon-btn .eye-off { display: none; }
  .icon-btn[aria-pressed="true"] .eye-on { display: none; }
  .icon-btn[aria-pressed="true"] .eye-off { display: block; }
  .btn {
    width: 100%;
    min-height: 44px;
    margin-top: 6px;
    padding: 10px 16px;
    border-radius: 10px;
    border: 1px solid transparent;
    font: inherit;
    font-size: 15px;
    font-weight: 600;
    cursor: pointer;
    transition: background-color 140ms ease, border-color 140ms ease, opacity 140ms ease;
  }
  .btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .btn:disabled { opacity: 0.68; cursor: wait; }
  .btn-primary {
    background: var(--accent);
    color: #FFFFFF;
  }
  .btn-primary:hover:not(:disabled) { background: var(--accent-hover); }
  .btn-secondary {
    background: var(--btn-sec-bg);
    color: var(--ink);
    border-color: var(--border);
  }
  .btn-secondary:hover:not(:disabled) { background: var(--btn-sec-hover); }
  code {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 12px;
    padding: 1px 5px;
    border-radius: 5px;
    background: var(--field-bg);
    border: 1px solid var(--border);
    color: var(--ink);
  }
  .helper-bar {
    margin-top: 16px;
    padding-top: 14px;
    border-top: 1px solid var(--border);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
    font-size: 12px;
    color: var(--muted);
  }
  .helper-values {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    flex-wrap: wrap;
  }
  .btn-link {
    appearance: none;
    background: transparent;
    border: 0;
    padding: 4px 6px;
    margin: -4px -6px;
    border-radius: 6px;
    font: inherit;
    font-size: 12.5px;
    font-weight: 600;
    color: var(--accent);
    cursor: pointer;
    white-space: nowrap;
  }
  .btn-link:hover { text-decoration: underline; }
  .btn-link:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .facts {
    margin: 18px 0 0;
    padding: 12px 14px;
    border-radius: 10px;
    border: 1px solid var(--border);
    background: var(--field-bg);
    display: grid;
    gap: 8px;
    font-size: 13px;
  }
  .fact-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .fact-row dt { color: var(--muted); }
  .fact-row dd {
    margin: 0;
    font-weight: 600;
    color: var(--ink);
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 12.5px;
  }
  .status-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    margin-top: 12px;
    padding: 3px 10px;
    border-radius: 999px;
    border: 1px solid var(--success-border);
    background: var(--success-bg);
    color: var(--success);
    font-size: 12.5px;
    font-weight: 600;
  }
  @media (pointer: coarse) {
    input[type="text"], input[type="password"], .btn { min-height: 48px; }
  }
  @media (max-width: 440px) {
    .card { padding: 24px 18px 18px; border-radius: 14px; }
    .steps { grid-template-columns: 1fr; }
  }
  @media (forced-colors: active) {
    .card { box-shadow: none; border-color: CanvasText; }
    .card::before { display: none; }
  }
  @media (prefers-reduced-motion: reduce) {
    input[type="text"], input[type="password"], .btn, .icon-btn { transition: none; }
  }
</style>
</head>
<body>
<main class="card">
  <header class="card-head">
    <div class="brand-row">
      <span class="${iconClass}">${iconSvg}</span>
      <span class="env-badge">${escapeHtml(eyebrow)}</span>
    </div>
    <span class="host-pill" title="${escapeHtml(ISSUER)}">${safeHost}</span>
  </header>
  <h1>${safeTitle}</h1>
  ${subtitleHtml}
  ${content}
</main>
${scriptHtml}
</body>
</html>`, 'text/html; charset=utf-8');
}

function interactionForm(res, flow, step, status = 200, { username = DEFAULT_MOCK_USERNAME } = {}) {
  const login = step === 'login';
  const failed = status === 401;
  const safeFlow = escapeHtml(flow);
  const safeUser = escapeHtml(username || DEFAULT_MOCK_USERNAME);
  const steps = `<nav aria-label="登录步骤"><ol class="steps">
    <li class="step ${login ? 'is-active" aria-current="step' : 'is-done'}"><span class="step-num" aria-hidden="true">${login ? '1' : '✓'}</span><span>账号密码</span></li>
    <li class="step ${login ? '' : 'is-active" aria-current="step'}"><span class="step-num" aria-hidden="true">2</span><span>多因素验证</span></li>
  </ol></nav>`;
  const errorIcon = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16h.01"/></svg>';
  const error = failed
    ? `<div class="alert" role="alert" id="form-error">${errorIcon}<span>${login
      ? '账号或密码不正确，请重试或点击“恢复默认”。'
      : `验证码不正确，请输入 6 位默认模拟验证码 ${DEFAULT_MOCK_OTP}。`}</span></div>`
    : '';
  const invalidAttrs = failed ? ' aria-invalid="true" aria-describedby="form-error"' : '';
  const otpDescribedBy = failed ? 'otp-hint form-error' : 'otp-hint';
  const eyeSvg = '<svg class="eye-on" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="3"/></svg><svg class="eye-off" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 3 18 18"/><path d="M10.6 10.6a2.5 2.5 0 0 0 3.5 3.5"/><path d="M9.9 5.8A9.8 9.8 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-3.1 3.9"/><path d="M6.4 6.6A17 17 0 0 0 2.5 12s3.5 6.5 9.5 6.5c1.1 0 2.1-.2 3-.5"/></svg>';
  const fields = login
    ? `<div class="field">
      <label for="username">账号</label>
      <input id="username" type="text" name="username" value="${safeUser}" autocomplete="username" autocorrect="off" autocapitalize="none" spellcheck="false" enterkeyhint="next" required${invalidAttrs}>
    </div>
    <div class="field">
      <label for="password">密码</label>
      <div class="input-wrap">
        <input id="password" type="password" name="password" value="${failed ? '' : DEFAULT_MOCK_PASSWORD}" autocomplete="current-password" enterkeyhint="done" required${failed ? ' autofocus' : ''}${invalidAttrs}>
        <button id="toggle-password" class="icon-btn" type="button" aria-pressed="false" aria-label="显示密码" title="显示或隐藏密码">${eyeSvg}</button>
      </div>
    </div>`
    : `<div class="field">
      <label for="otp">验证码</label>
      <p id="otp-hint" class="field-hint">默认本地模拟验证码：<code>${DEFAULT_MOCK_OTP}</code>（6 位数字）</p>
      <input id="otp" class="otp-input" type="text" name="otp" value="${failed ? '' : DEFAULT_MOCK_OTP}" inputmode="numeric" autocomplete="one-time-code" pattern="\\d{6}" maxlength="6" spellcheck="false" enterkeyhint="done" aria-describedby="${otpDescribedBy}" required${failed ? ' autofocus' : ''}${failed ? ' aria-invalid="true"' : ''}>
    </div>`;
  const helper = login
    ? `<div class="helper-bar">
      <span class="helper-values"><span>默认测试凭据</span><code>${DEFAULT_MOCK_USERNAME}</code><span>/</span><code>${DEFAULT_MOCK_PASSWORD}</code></span>
      <button id="fill-defaults" class="btn-link" type="button">恢复默认</button>
    </div>`
    : `<div class="helper-bar">
      <span class="helper-values"><span>默认验证码</span><code>${DEFAULT_MOCK_OTP}</code></span>
      <button id="fill-defaults" class="btn-link" type="button">填入默认</button>
    </div>`;
  const script = `(() => {
    const form = document.getElementById('mock-form');
    const submitBtn = document.getElementById('submit-btn');
    const defaultLabel = submitBtn ? submitBtn.textContent : '';
    const toggle = document.getElementById('toggle-password');
    const pwd = document.getElementById('password');
    if (toggle && pwd) {
      toggle.addEventListener('click', () => {
        const show = pwd.type === 'password';
        pwd.type = show ? 'text' : 'password';
        toggle.setAttribute('aria-pressed', show ? 'true' : 'false');
        toggle.setAttribute('aria-label', show ? '隐藏密码' : '显示密码');
      });
    }
    const fill = document.getElementById('fill-defaults');
    if (fill) {
      fill.addEventListener('click', () => {
        const user = document.getElementById('username');
        const otp = document.getElementById('otp');
        if (user) { user.value = ${JSON.stringify(DEFAULT_MOCK_USERNAME)}; user.removeAttribute('aria-invalid'); }
        if (pwd) { pwd.value = ${JSON.stringify(DEFAULT_MOCK_PASSWORD)}; pwd.removeAttribute('aria-invalid'); }
        if (otp) { otp.value = ${JSON.stringify(DEFAULT_MOCK_OTP)}; otp.removeAttribute('aria-invalid'); }
        const err = document.getElementById('form-error');
        if (err) err.hidden = true;
        submitBtn?.focus();
      });
    }
    for (const el of document.querySelectorAll('input[aria-invalid="true"]')) {
      el.addEventListener('input', () => el.removeAttribute('aria-invalid'), { once: true });
    }
    if (form && submitBtn) {
      form.addEventListener('submit', () => {
        if (form.checkValidity()) {
          submitBtn.disabled = true;
          submitBtn.textContent = ${JSON.stringify(login ? '正在登录…' : '正在验证…')};
        }
      });
      window.addEventListener('pageshow', () => {
        submitBtn.disabled = false;
        submitBtn.textContent = defaultLabel;
      });
    }
  })();`;
  return html(
    res,
    status,
    login ? '模拟 IAM 登录' : '模拟 IAM 多因素验证',
    `${steps}${error}
<form id="mock-form" method="post" action="/mock/interaction"><input type="hidden" name="flow" value="${safeFlow}">
${fields}<button id="submit-btn" class="btn btn-primary" type="submit"${failed ? '' : ' autofocus'}>${login ? '登录' : '验证'}</button></form>${helper}`,
    {
      subtitle: login
        ? '用于本机联调验证，已预填默认测试凭据，可直接登录。'
        : '第二步身份确认，已预填默认模拟验证码，可直接完成验证。',
      script,
    },
  );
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
    const submittedUser = form.get('username') ?? '';
    if (submittedUser !== DEFAULT_MOCK_USERNAME || form.get('password') !== DEFAULT_MOCK_PASSWORD) {
      return interactionForm(res, flow, 'login', 401, { username: submittedUser });
    }
    entry.step = 'mfa';
    return interactionForm(res, flow, 'mfa');
  }
  if (form.get('otp') !== DEFAULT_MOCK_OTP) return interactionForm(res, flow, 'mfa', 401);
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
    const subject = escapeHtml(SUBJECT);
    return html(
      res,
      200,
      `业务浏览器已登录，身份 ${SUBJECT}`,
      `<span class="status-pill">本地模拟会话有效</span>
<dl class="facts">
  <div class="fact-row"><dt>模拟主体</dt><dd>${subject}</dd></div>
  <div class="fact-row"><dt>认证发行者</dt><dd>${escapeHtml(ISSUER_HOST)}</dd></div>
</dl>
<form method="post" action="/mock/business/logout"><button class="btn btn-secondary" type="submit">退出业务会话</button></form>`,
      {
        subtitle: '此会话独立于桌面端授权，退出后仅清除当前浏览器会话。',
        icon: 'check',
      },
    );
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
