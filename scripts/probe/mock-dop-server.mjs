#!/usr/bin/env node
/**
 * 外网独立DOP 平台 HTTP API 挡板（测试/探针资源，严禁打入发布包）。
 *
 * 1:1 仿真内网统一网关按 Path 前缀分域的真实协议细节：
 *   - 严格仅监听 127.0.0.1，读取二次脱敏离线夹具；
 *   - DOP 域（/uam|asd|ppm|bpm|odo|tmp/api/**）：强制裸 Authorization 头（拒绝 Bearer 前缀），无效返回 403；
 *   - RMP 域（/rdp/vpgatway/**）：强制先调 /sso 换 302 _tk，再持 Bearer <_tk> 调用，无效/直透返回 401 空体；
 *   - 强校验 commonDashboard 4 个互斥布尔视角参数与 getOutlineTree 的 form-urlencoded 提交格式；
 *   - 支持 x-mock-scenario=empty 与 x-mock-fault（401/403/429/503/delay:<ms>）。
 */
import { Buffer } from 'node:buffer';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import { buildMinimalDocxBuffer } from '../../packages/forge-plugin-devops-workbench/src/domains/requirement/ooxml.mjs';
import { buildMinimalOle2DocBuffer } from '../../packages/forge-plugin-devops-workbench/src/domains/requirement/doc-ole2.mjs';

const DEFAULT_PORT = 5610;
const DEFAULT_TOKENS = Object.freeze(['mock-dop-token']);
const DEFAULT_FIXTURES_DIR = fileURLToPath(new URL('./fixtures/dop-workbench', import.meta.url));
const WORKBENCH_TEMPLATES_DIR = fileURLToPath(
  new URL('../../packages/forge-plugin-devops-workbench/assets/templates', import.meta.url),
);
const TK_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_BODY_BYTES = 1024 * 1024;
const MAX_FAULT_DELAY_MS = 5000;

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.allocUnsafe(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.allocUnsafe(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])) >>> 0, 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function buildNeutralMockLogoPng(width = 204, height = 48) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = 1 + width * 3;
  const raw = Buffer.allocUnsafe(stride * height);
  for (let y = 0; y < height; y += 1) {
    const rowOff = y * stride;
    raw[rowOff] = 0; // filter none
    for (let x = 0; x < width; x += 1) {
      const px = rowOff + 1 + x * 3;
      raw[px] = 0x3b;
      raw[px + 1] = 0x6c;
      raw[px + 2] = 0xf5;
    }
  }

  const buf = Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  return {
    pngBase64: buf.toString('base64'),
    sha256: createHash('sha256').update(buf).digest('hex'),
  };
}

const MOCK_BRAND_LOGO = buildNeutralMockLogoPng(204, 48);

const EXCLUSIVE_REQ_VIEWS = Object.freeze([
  'managedByMe',
  'acceptanceByMe',
  'appliedByMe',
  'participantHasMe',
]);

const EXCLUSIVE_DEV_STORY_ROLES = Object.freeze([
  'assignedToMe',
  'managedByMe',
  'acceptanceByMe',
  'createdByMe',
]);

function loadFixtures(fixturesDir) {
  const map = new Map();
  function walk(dir, relPrefix = '') {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(full, rel);
        continue;
      }
      if (!entry.isFile() || !entry.name.endsWith('.json') || entry.name === 'manifest.json') continue;
      const parsed = JSON.parse(readFileSync(full, 'utf8'));
      map.set(rel, parsed);
      // 同时支持按裸文件名查找子目录分域夹具（仅当不覆盖已有键时）
      if (rel !== entry.name && !map.has(entry.name)) {
        map.set(entry.name, parsed);
      }
    }
  }
  walk(fixturesDir);
  return map;
}

const clone = (value) => JSON.parse(JSON.stringify(value));

function sendJson(res, status, body, extraHeaders = {}) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': String(Buffer.byteLength(text)),
    ...extraHeaders,
  });
  res.end(text);
}

function sendEmpty(res, status, extraHeaders = {}) {
  res.writeHead(status, { 'content-length': '0', 'cache-control': 'no-store', ...extraHeaders });
  res.end();
}

function sendText(res, status, text) {
  res.writeHead(status, {
    'content-type': 'text/plain; charset=utf-8',
    'content-length': String(Buffer.byteLength(text)),
    'cache-control': 'no-store',
  });
  res.end(text);
}

function sendHtml(res, status, html) {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'content-length': String(Buffer.byteLength(html)),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(html);
}

function escapeHtml(raw) {
  return String(raw ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function renderPortalPage({ title, badge, rows = [], bodyHtml = '', backTitle = 'DOP 平台 · 外网挡板示意页面' }) {
  const rowsHtml = rows
    .map(([k, v]) => `<tr><th>${escapeHtml(k)}</th><td>${escapeHtml(v)}</td></tr>`)
    .join('');
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${escapeHtml(title)} - ${escapeHtml(backTitle)}</title>
<style>
  :root {
    --bg-light: #F4F8FC;
    --bg-dark: #090E1A;
    --surface-light: #FFFFFF;
    --surface-dark: #111827;
    --sub-bg-light: #F8FAFC;
    --sub-bg-dark: #0B1222;
    --ink-light: #0E2A52;
    --ink-dark: #F1F5F9;
    --muted-light: #48607E;
    --muted-dark: #94A3B8;
    --border-light: #D7E3F0;
    --border-dark: rgba(148, 163, 184, 0.22);
    --accent-light: #2563EB;
    --accent-dark: #3B82F6;
    --cyan-light: #003584;
    --cyan-dark: #38BDF8;
    --pill-bg-light: #EFF5FB;
    --pill-bg-dark: rgba(37, 99, 235, 0.16);
    --pill-border-light: #C0D6EC;
    --pill-border-dark: rgba(56, 189, 248, 0.30);
    --warn-bg-light: #FFFBEB;
    --warn-bg-dark: rgba(245, 158, 11, 0.14);
    --warn-border-light: #FDE68A;
    --warn-border-dark: rgba(251, 191, 36, 0.32);
    --warn-ink-light: #92400E;
    --warn-ink-dark: #FCD34D;
    --shadow-light: 0 16px 40px -12px rgba(14, 42, 82, 0.12), 0 4px 12px rgba(14, 42, 82, 0.05);
    --shadow-dark: 0 20px 48px -12px rgba(0, 0, 0, 0.55), 0 0 0 1px rgba(148, 163, 184, 0.10);

    --bg: var(--bg-light);
    --surface: var(--surface-light);
    --sub-bg: var(--sub-bg-light);
    --ink: var(--ink-light);
    --muted: var(--muted-light);
    --border: var(--border-light);
    --accent: var(--accent-light);
    --cyan: var(--cyan-light);
    --pill-bg: var(--pill-bg-light);
    --pill-border: var(--pill-border-light);
    --warn-bg: var(--warn-bg-light);
    --warn-border: var(--warn-border-light);
    --warn-ink: var(--warn-ink-light);
    --shadow: var(--shadow-light);

    color-scheme: light dark;
    accent-color: var(--accent);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: var(--bg-dark);
      --surface: var(--surface-dark);
      --sub-bg: var(--sub-bg-dark);
      --ink: var(--ink-dark);
      --muted: var(--muted-dark);
      --border: var(--border-dark);
      --accent: var(--accent-dark);
      --cyan: var(--cyan-dark);
      --pill-bg: var(--pill-bg-dark);
      --pill-border: var(--pill-border-dark);
      --warn-bg: var(--warn-bg-dark);
      --warn-border: var(--warn-border-dark);
      --warn-ink: var(--warn-ink-dark);
      --shadow: var(--shadow-dark);
    }
  }
  @supports (color: light-dark(white, black)) {
    :root {
      --bg: light-dark(var(--bg-light), var(--bg-dark));
      --surface: light-dark(var(--surface-light), var(--surface-dark));
      --sub-bg: light-dark(var(--sub-bg-light), var(--sub-bg-dark));
      --ink: light-dark(var(--ink-light), var(--ink-dark));
      --muted: light-dark(var(--muted-light), var(--muted-dark));
      --border: light-dark(var(--border-light), var(--border-dark));
      --accent: light-dark(var(--accent-light), var(--accent-dark));
      --cyan: light-dark(var(--cyan-light), var(--cyan-dark));
      --pill-bg: light-dark(var(--pill-bg-light), var(--pill-bg-dark));
      --pill-border: light-dark(var(--pill-border-light), var(--pill-border-dark));
      --warn-bg: light-dark(var(--warn-bg-light), var(--warn-bg-dark));
      --warn-border: light-dark(var(--warn-border-light), var(--warn-border-dark));
      --warn-ink: light-dark(var(--warn-ink-light), var(--warn-ink-dark));
    }
  }
  *, *::before, *::after { box-sizing: border-box; }
  html, body { min-height: 100%; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--ink);
    font-size: 14px;
    line-height: 1.6;
    -webkit-font-smoothing: antialiased;
  }
  .notice {
    background: var(--warn-bg);
    color: var(--warn-ink);
    border-bottom: 1px solid var(--warn-border);
    padding: 10px 16px;
    font-size: 12.5px;
    font-weight: 500;
  }
  .notice-inner {
    max-width: 880px;
    margin: 0 auto;
    display: flex;
    align-items: center;
    gap: 8px;
    line-height: 1.45;
  }
  .notice-inner svg { flex-shrink: 0; }
  .shell {
    max-width: 880px;
    margin: 28px auto 40px;
    padding: 0 16px;
  }
  .wrap {
    position: relative;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 16px;
    padding: 26px 28px;
    box-shadow: var(--shadow);
    overflow: hidden;
  }
  .wrap::before {
    content: "";
    position: absolute;
    inset: 0 0 auto;
    height: 3px;
    background: linear-gradient(90deg, var(--accent), var(--cyan));
  }
  .hdr {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 12px;
    border-bottom: 1px solid var(--border);
    padding-bottom: 16px;
    margin-bottom: 20px;
  }
  h1 {
    margin: 0;
    font-size: 20px;
    line-height: 1.35;
    font-weight: 650;
    letter-spacing: -0.01em;
    color: var(--ink);
    flex: 1 1 260px;
    word-break: break-word;
  }
  .badge {
    display: inline-flex;
    align-items: center;
    padding: 3px 11px;
    border-radius: 999px;
    background: var(--pill-bg);
    border: 1px solid var(--pill-border);
    color: var(--cyan);
    font-size: 12px;
    font-weight: 600;
    white-space: nowrap;
  }
  .table-wrap {
    border: 1px solid var(--border);
    border-radius: 12px;
    overflow: hidden;
    margin-bottom: 18px;
  }
  table.meta {
    width: 100%;
    border-collapse: collapse;
    margin: 0;
  }
  table.meta th,
  table.meta td {
    padding: 10px 14px;
    border-bottom: 1px solid var(--border);
    font-size: 13.5px;
    text-align: left;
    vertical-align: top;
    word-break: break-word;
  }
  table.meta tr:last-child th,
  table.meta tr:last-child td {
    border-bottom: 0;
  }
  table.meta th {
    width: 164px;
    background: var(--sub-bg);
    color: var(--muted);
    font-weight: 600;
  }
  table.meta td {
    color: var(--ink);
    font-variant-numeric: tabular-nums;
  }
  .section-box {
    background: var(--sub-bg);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 16px 18px;
    font-size: 13.5px;
    line-height: 1.7;
    color: var(--ink);
    overflow-wrap: break-word;
  }
  .section-box > strong {
    display: block;
    margin: 14px 0 6px;
    font-size: 13px;
    font-weight: 650;
    color: var(--muted);
  }
  .section-box > strong:first-child { margin-top: 0; }
  .section-box p { margin: 6px 0; }
  .section-box ul,
  .section-box ol {
    margin: 6px 0;
    padding-left: 20px;
  }
  .section-box li { margin: 4px 0; }
  .section-box a { color: var(--accent); text-underline-offset: 2px; }
  .section-box code,
  .section-box pre {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 12.5px;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 6px;
    color: var(--ink);
  }
  .section-box code { padding: 1px 5px; }
  .section-box pre { padding: 10px 12px; overflow-x: auto; }
  .section-box table {
    width: 100%;
    border-collapse: collapse;
    margin: 8px 0;
    background: var(--surface);
  }
  .section-box table th,
  .section-box table td {
    padding: 7px 10px;
    border: 1px solid var(--border);
    font-size: 13px;
    text-align: left;
  }
  .section-box table th {
    background: var(--pill-bg);
    color: var(--ink);
    font-weight: 600;
  }
  @media (max-width: 600px) {
    .shell { margin: 16px auto 28px; }
    .wrap { padding: 20px 18px; border-radius: 14px; }
    h1 { font-size: 18px; }
    table.meta, table.meta tbody, table.meta tr, table.meta th, table.meta td {
      display: block;
      width: 100%;
    }
    table.meta th {
      border-bottom: 0;
      padding: 10px 12px 4px;
      font-size: 12px;
    }
    table.meta td {
      padding: 2px 12px 10px;
    }
  }
  @media (forced-colors: active) {
    .wrap { box-shadow: none; border-color: CanvasText; }
    .wrap::before { display: none; }
    .notice { border-bottom-color: CanvasText; }
  }
  @media (prefers-reduced-motion: reduce) {
    * { transition: none !important; animation: none !important; }
  }
</style>
</head>
<body>
  <div class="notice" role="note">
    <div class="notice-inner">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 10v6M12 7.2h.01"/></svg>
      <span>外网独立挡板示意页（mock-dop-server）：真实页面样式与 URL 对齐内网实测路径；内网环境配置 DOP 服务地址后直接跳转企业 DOP 平台。</span>
    </div>
  </div>
  <div class="shell">
    <main class="wrap">
      <header class="hdr">
        <h1>${escapeHtml(title)}</h1>
        <span class="badge">${escapeHtml(badge)}</span>
      </header>
      <div class="table-wrap">
        <table class="meta"><tbody>${rowsHtml}</tbody></table>
      </div>
      ${bodyHtml ? `<section class="section-box">${bodyHtml}</section>` : ''}
    </main>
  </div>
</body>
</html>`;
}

function readBodyBuffer(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        reject(new Error('REQUEST_BODY_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => resolveBody(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function readBody(req) {
  return readBodyBuffer(req, MAX_BODY_BYTES).then((buf) => buf.toString('utf8'));
}

function parseJsonSafe(raw) {
  if (!raw || raw.trim() === '') return {};
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function dopForbidden(res, fixtures, req, path) {
  if (req.headers['x-mock-dop-error-mode'] === 'text') {
    return sendText(res, 403, 'Access Denied');
  }
  const tpl = fixtures.get('auth_error_dop_403.json') ?? {
    timestamp: '2026-11-26 12:00:00',
    status: 403,
    error: 'Forbidden',
    message: 'Access Denied',
    path,
  };
  return sendJson(res, 403, { ...tpl, path });
}

function isDopDomain(pathname) {
  return /^\/(?:uam|asd|ppm|bpm|odo|tmp)\/api\//u.test(pathname);
}

function isRmpDomain(pathname) {
  return pathname.startsWith('/rdp/vpgatway/') || pathname.startsWith('/ekb/');
}

function selectByKey(mapping, value, fallbackKey) {
  const key = mapping[value] ?? fallbackKey;
  return key;
}

const KB_STATUS_BY_CODE = Object.freeze({
  '0': '待上传',
  '1': '待上架',
  '2': '上架成功',
  '3': '下架成功',
  '4': '上架失败',
});

function buildSampleDocxForDocId(docId) {
  if (docId === 'ID-MOCK-7593') {
    const specFile = join(WORKBENCH_TEMPLATES_DIR, 'business-req-v1.6.template.json');
    if (existsSync(specFile)) {
      return buildMinimalDocxBuffer(JSON.parse(readFileSync(specFile, 'utf8')));
    }
    return buildMinimalDocxBuffer({
      title: '示例企业_XX业务_业务需求说明书V1.6',
      headings: [
        { level: 1, text: '需求概述' },
        { level: 2, text: '背景' },
        { level: 1, text: '业务功能类需求' },
      ],
      paragraphs: ['本模板为外网挡板合成的 V1.6 标准空白结构示例。'],
    });
  }
  if (docId === 'ID-MOCK-7600') {
    const specFile = join(WORKBENCH_TEMPLATES_DIR, 'business-req-initiation-v1.6.template.json');
    if (existsSync(specFile)) {
      return buildMinimalDocxBuffer(JSON.parse(readFileSync(specFile, 'utf8')));
    }
    return buildMinimalDocxBuffer({
      title: '示例企业_XX项目_业务需求方案V1.6',
      headings: [
        { level: 1, text: '需求概述' },
        { level: 2, text: '背景' },
        { level: 1, text: '业务效益目标' },
      ],
      paragraphs: ['本模板为外网挡板合成的项目立项阶段业务需求方案 V1.6 空白结构示例。'],
    });
  }
  if (docId === 'ID-MOCK-7598') {
    return buildMinimalDocxBuffer({
      title: '示例企业_XX项目_软件需求分析及设计说明书',
      headings: [
        { level: 1, text: '需求概述' },
        { level: 2, text: '背景' },
        { level: 2, text: '建设目标' },
        { level: 1, text: '总体项目范围' },
        { level: 1, text: '非功能性需求' },
      ],
      paragraphs: ['软件需求说明书空白模板示例。'],
    });
  }
  if (docId === 'ID-MOCK-7596') {
    return buildMinimalDocxBuffer({
      title: '示例企业_XX项目_详细设计说明书',
      headings: [
        { level: 1, text: '前言' },
        { level: 1, text: '系统结构' },
        { level: 2, text: '功能需求' },
        { level: 1, text: '子系统1' },
      ],
      paragraphs: ['详细设计说明书空白模板示例。'],
    });
  }
  return buildMinimalDocxBuffer({
    title: `知识库需求文档_${docId}`,
    headings: [
      { level: 1, text: '需求概述' },
      { level: 2, text: '业务背景与目标' },
      { level: 1, text: '业务功能类需求' },
      { level: 2, text: '审批阈值与复核规则' },
      { level: 1, text: '非功能类需求' },
      { level: 2, text: '安全性要求' },
    ],
    paragraphs: [
      '单笔大额交易金额 >= 500000 元须触发双人复核；支持按一级机构配置阈值。',
      '批量敏感数据查询须执行脱敏与水印审计，禁止办公网批量导出。',
    ],
  });
}

function sendBinary(res, status, buffer, extraHeaders = {}) {
  res.writeHead(status, {
    'content-length': String(buffer.length),
    'cache-control': 'no-store',
    ...extraHeaders,
  });
  res.end(buffer);
}

/**
 * 创建独立DOP 平台挡板 HTTP Server 实例（仅监听 127.0.0.1）。
 * @param {{ fixturesDir?: string, validTokens?: string[], acceptAtPrefix?: boolean, host?: string, port?: number }} [options]
 */
export function createMockDopServer(options = {}) {
  const fixturesDir = resolve(options.fixturesDir ?? DEFAULT_FIXTURES_DIR);
  const fixtures = loadFixtures(fixturesDir);
  const validTokens = new Set(
    (options.validTokens && options.validTokens.length > 0 ? options.validTokens : DEFAULT_TOKENS)
      .map((item) => item.trim())
      .filter(Boolean),
  );
  const acceptAtPrefix = Boolean(options.acceptAtPrefix);
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? DEFAULT_PORT;

  if (host !== '127.0.0.1' && host !== 'localhost') {
    throw new Error('mock-dop-server 只允许绑定 127.0.0.1 或 localhost');
  }

  /** 内存缓存 RMP `/sso` 签发的 `_tk` 会话，模拟 12h 有效期。 */
  const tkStore = new Map();
  /** 内存缓存 `/uam/api/auth/oidcExchange` 签发的短期 DOP 会话令牌。 */
  const exchangedDopTokens = new Set();
  /** 内存模拟 RDP 提出状态机（docId -> 1002234 未提出 / 1002235 已提出 / 1002236 审批通过）。 */
  const oaRaiseState = new Map();
  /** 内存模拟通过 PUT /asd/api/team/:teamId/story 新建的用户故事（requirementId -> StoryInfo[]）。 */
  const createdMockStoriesByReq = new Map();
  /** 内存模拟新建故事时关联的需求条目（reqItemId -> { storyId, storyCode, storyName }）。 */
  const linkedMockReqItemMap = new Map();
  /** 内存模拟 POST /uam/api/tempFile 上传的临时图片（fileName -> { buf, contentType }）。 */
  const uploadedMockTempFiles = new Map();
  let mockStorySeq = 2001;

  const MOCK_UAM_TEAMS = [
    { id: '10101', name: '示例分队1（研发一组）', parent: { id: 'grp-1', name: '平台研发组' }, archived: 0 },
    { id: '10102', name: '示例分队2（数据治理组）', parent: { id: 'grp-1', name: '平台研发组' }, archived: 0 },
    { id: '10103', name: '示例分队3（运营协同组）', parent: { id: 'grp-2', name: '业务产品组' }, archived: 0 },
  ];

  const MOCK_UAM_USERS = [
    { loginCode: '000001', name: '示例用户000001', type: { id: 'employee', name: '正式员工' }, secondOrg: { code: 'ORG01', name: '示例研发部门1' }, teamIds: ['10101', '10102'] },
    { loginCode: '000002', name: '示例开发经理A', type: { id: 'employee', name: '正式员工' }, secondOrg: { code: 'ORG01', name: '示例研发部门1' }, teamIds: ['10101'] },
    { loginCode: '000003', name: '示例开发经理B', type: { id: 'employee', name: '正式员工' }, secondOrg: { code: 'ORG02', name: '示例数据部门2' }, teamIds: ['10102'] },
    { loginCode: '000004', name: '示例开发经理C', type: { id: 'employee', name: '正式员工' }, secondOrg: { code: 'ORG03', name: '示例协同部门3' }, teamIds: ['10103'] },
  ];

  const MOCK_STORY_OPTIONS = {
    storyCategoryList: [
      { id: 'requirement', name: '需求类' },
      { id: 'production_defect', name: '生产缺陷类' },
      { id: 'pre_production_defect', name: '准生产缺陷类' },
      { id: 'production_event', name: '生产事件类' },
      { id: 'production_problem', name: '生产问题类' },
      { id: 'security_loophole', name: '安全漏洞类' },
    ],
    storyProgressStateList: [
      { id: 'normal', name: '正常' },
      { id: 'pause', name: '暂停' },
      { id: 'terminate', name: '终止' },
    ],
    storyRollbackStateList: [
      { id: 'no_require_rollback', name: '无需回退' },
      { id: 'rollback_success', name: '回退完毕' },
    ],
  };

  const MOCK_ISSUE_PRIORITIES = [
    { id: 'highest', name: '极高' },
    { id: 'high', name: '高' },
    { id: 'medium', name: '中' },
    { id: 'low', name: '低' },
    { id: 'lowest', name: '极低' },
  ];

  // REQ-MOCK-1009 附带 5 条 RDP 需求条目（2 条已关联历史故事 + 3 条未关联），其余需求无条目用于测试补拆模式
  const MOCK_REQ_ITEMS_1009 = [
    {
      iid: '7454000000000001001',
      initid: '7454000000000000001',
      code: 'ART-MOCK-0001',
      docartname: '报表多维度筛选与导出任务提交',
      docartver: '0.1.0',
      docver: '0.2.0',
      docname: '示例业务需求说明书_1009',
      initialLinked: { storyId: 'STORY-MOCK-EXIST-1', storyCode: 'US-MOCK-1001', storyName: '报表基础查询与筛选入口' },
      html: '<p>功能说明：支持按部门、日期区间与指标类型多维度筛选业务汇总数据，点击导出生成同步或异步任务。</p><p>约束：单次回溯不超过 90 天，超 5 万条记录自动转异步打包并发送站内通知。</p>',
    },
    {
      iid: '7454000000000001002',
      initid: '7454000000000000002',
      code: 'ART-MOCK-0002',
      docartname: '导出任务状态追踪与结果下载',
      docartver: '0.1.0',
      docver: '0.2.0',
      docname: '示例业务需求说明书_1009',
      initialLinked: { storyId: 'STORY-MOCK-EXIST-2', storyCode: 'US-MOCK-1002', storyName: '异步导出任务队列与下载中心' },
      html: '<p>功能说明：在任务中心展示最近 7 天导出任务进度（排队中/生成中/已完成/失败），支持失败重试与文件下载。</p>',
    },
    {
      iid: '7454000000000001003',
      initid: '7454000000000000003',
      code: 'ART-MOCK-0003',
      docartname: '日终指标差异阈值双轨规则配置',
      docartver: '0.1.0',
      docver: '0.2.0',
      docname: '示例业务需求说明书_1009',
      initialLinked: null,
      html: '<p>功能说明：允许运营人员针对不同指标维护固定阈值与浮动比率双轨告警规则，支持启用/停用与生效日期控制。</p><p>边界规则：同一指标同一生效日仅允许存在一条有效规则，浮动比率范围 0.1%~100%。</p>',
    },
    {
      iid: '7454000000000001004',
      initid: '7454000000000000004',
      code: 'ART-MOCK-0004',
      docartname: '多渠道告警推送与重跑去重机制',
      docartver: '0.1.0',
      docver: '0.2.0',
      docname: '示例业务需求说明书_1009',
      initialLinked: null,
      html: '<p>功能说明：指标触发阈值后按配置向责任人推送站内信与邮件通知；日终批量重跑时按「指标+告警日」维度去重，避免重复轰炸。</p>',
    },
    {
      iid: '7454000000000001005',
      initid: '7454000000000000005',
      code: 'ART-MOCK-0005',
      docartname: '导出与告警操作全链路审计留痕',
      docartver: '0.1.0',
      docver: '0.2.0',
      docname: '示例业务需求说明书_1009',
      initialLinked: null,
      html: '<p>功能说明：记录导出申请、文件下载、阈值变更及告警触达的完整审计日志（操作人、时间、筛选参数、结果状态），支持按权限检索。</p>',
    },
  ];
  const extraOaDocsEnabled = process.env.MOCK_DOP_EXTRA_OA_DOCS === '1';
  const EXTRA_OA_MOCK_DOCS = [
    {
      idoc_id: 'ID-MOCK-5001',
      iid: 'ID-MOCK-6001',
      scode: 'DOC-MOCK-1001',
      sname: '客户套餐变动主动提醒业务需求说明书',
      sdoc_version: '0.1.1',
      slast_pub_version: '0.1.0',
      idoc_type: '业务需求说明书',
      idoc_typevpval: '1',
      inamerole: '示例用户000001',
      inamerolevpval: '9000000001',
      currentHandlerUser: '示例用户000001',
      idepartmentid: '示例部门1',
      idepartmentidvpval: 'DEPT-MOCK-01',
      scurrenttaskname: '已发版',
      _writingtask: null,
      dcreatordate: '2026-12-24',
      dmodified: '2026-12-25',
      row_id: 101,
    },
    {
      idoc_id: 'ID-MOCK-5002',
      iid: 'ID-MOCK-6002',
      scode: 'DOC-MOCK-1002',
      sname: '企业高频订单异常流转智能监控需求说明书',
      sdoc_version: '0.2.1',
      slast_pub_version: '0.2.0',
      idoc_type: '业务需求说明书',
      idoc_typevpval: '1',
      inamerole: '示例用户000001',
      inamerolevpval: '9000000001',
      currentHandlerUser: '示例用户000001',
      idepartmentid: '示例部门1',
      idepartmentidvpval: 'DEPT-MOCK-01',
      scurrenttaskname: '已发版',
      _writingtask: null,
      dcreatordate: '2026-12-22',
      dmodified: '2026-12-24',
      row_id: 102,
    },
    {
      idoc_id: 'ID-MOCK-5003',
      iid: 'ID-MOCK-6003',
      scode: 'DOC-MOCK-1003',
      sname: '活跃客户流失预警与精准留存运营需求说明书',
      sdoc_version: '0.1.1',
      slast_pub_version: '0.1.0',
      idoc_type: '业务需求说明书',
      idoc_typevpval: '1',
      inamerole: '示例用户000001',
      inamerolevpval: '9000000001',
      currentHandlerUser: '示例用户000001',
      idepartmentid: '示例部门1',
      idepartmentidvpval: 'DEPT-MOCK-01',
      scurrenttaskname: '已发版',
      _writingtask: null,
      dcreatordate: '2026-12-20',
      dmodified: '2026-12-23',
      row_id: 103,
    },
    {
      idoc_id: 'ID-MOCK-5004',
      iid: 'ID-MOCK-6004',
      scode: 'DOC-MOCK-1004',
      sname: '移动端多维度电子凭证批量导出需求说明书',
      sdoc_version: '0.1.1',
      slast_pub_version: '0.1.0',
      idoc_type: '业务需求说明书',
      idoc_typevpval: '1',
      inamerole: '示例用户000001',
      inamerolevpval: '9000000001',
      currentHandlerUser: '示例用户000001',
      idepartmentid: '示例部门1',
      idepartmentidvpval: 'DEPT-MOCK-01',
      scurrenttaskname: '已发版',
      _writingtask: null,
      dcreatordate: '2026-12-18',
      dmodified: '2026-12-22',
      row_id: 104,
    },
    {
      idoc_id: 'ID-MOCK-5005',
      iid: 'ID-MOCK-6005',
      scode: 'DOC-MOCK-1005',
      sname: '企业服务资源配额年度自动复核需求说明书',
      sdoc_version: '0.2.1',
      slast_pub_version: '0.2.0',
      idoc_type: '业务需求说明书',
      idoc_typevpval: '1',
      inamerole: '示例用户000001',
      inamerolevpval: '9000000001',
      currentHandlerUser: '示例用户000001',
      idepartmentid: '示例部门1',
      idepartmentidvpval: 'DEPT-MOCK-01',
      scurrenttaskname: '已发版',
      _writingtask: null,
      dcreatordate: '2026-12-16',
      dmodified: '2026-12-21',
      row_id: 105,
    },
  ];
  const EXTRA_OA_DOC_CONTENT = {
    'ID-MOCK-5001': [
      {
        iid: '95001001',
        title: '1 业务背景与目标',
        html: '<p>在服务方案动态调整常态化背景下，客户对规则变动感知滞后，易引发咨询压力与客户流失。本项目拟构建套餐变动主动提醒能力，通过移动端消息推送与短信协同触达，提升客户知情满意度与续约留存率。</p>',
      },
      {
        iid: '95001002',
        title: '2 核心功能需求',
        html: '<p>支持移动端与 Web 端客户自主订阅或撤回变更提醒；系统在方案生效后自动圈选受影响客群，按免打扰时段与单日频次上限规则完成精准推送，并提供变更明细查询与客服回溯支撑。</p>',
      },
    ],
    'ID-MOCK-5002': [
      {
        iid: '95002001',
        title: '1 业务背景与目标',
        html: '<p>重点企业客户的高频异常订单流转依赖人工 T+1 抽查，风险识别滞后且人工核查成本高。本项目旨在建设企业异常流转实时监控与分级预警体系，缩短响应时间并降低业务运营风险。</p>',
      },
      {
        iid: '95002002',
        title: '2 核心功能需求',
        html: '<p>按企业规模与业务类型配置单笔及日累计阈值预警规则，触发异常后自动生成核查工单推送至客户经理与运营专员，实现预警派发、人工核实、结果闭环与审计报送全流程留痕。</p>',
      },
    ],
    'ID-MOCK-5003': [
      {
        iid: '95003001',
        title: '1 业务背景与目标',
        html: '<p>核心活跃客户在停用或缩减服务前缺乏提前预警手段，运营团队介入偏晚。本项目通过整合使用频次、到期合约及渠道活跃度数据，建立流失预警与精准留存运营机制，稳定核心客户规模。</p>',
      },
      {
        iid: '95003002',
        title: '2 核心功能需求',
        html: '<p>构建客户流失风险评分模型并每日更新重点关注名单；自动向运营经理推送跟进任务及匹配方案建议，追踪触达转化率与续约回流成效，为管理层运营决策提供量化看板支撑。</p>',
      },
    ],
    'ID-MOCK-5004': [
      {
        iid: '95004001',
        title: '1 业务背景与目标',
        html: '<p>企业及高频使用客户在季度对账与归档期间需逐笔下载电子凭证，操作繁琐且易造成服务台咨询压力。本项目拟提供移动端多维度电子凭证批量导出能力，提升自助服务体验并压降人工服务成本。</p>',
      },
      {
        iid: '95004002',
        title: '2 核心功能需求',
        html: '<p>支持客户按时间区间、单据类型、额度范围筛选并一键批量导出 PDF/压缩包格式电子凭证（单次支持近 12 个月、最多 500 笔），大批量任务异步打包并通过消息中心推送下载链接，全程加盖电子签章与操作留痕。</p>',
      },
    ],
    'ID-MOCK-5005': [
      {
        iid: '95005001',
        title: '1 业务背景与目标',
        html: '<p>企业存量客户年度服务资源配额复核依赖人工逐户调取经营与履约数据，审批周期长、影响续期体验。本项目通过规则引擎与多源数据自动核验实现配额智能复核，提升服务效率与风险可控度。</p>',
      },
      {
        iid: '95005002',
        title: '2 核心功能需求',
        html: '<p>到期前 30 天自动触发存量客户使用流水、履约指标批量核验，无异常信号客户支持自动续期并通知客户确认，命中预警规则的客户自动转入人工复审队列并附风险提示摘要。</p>',
      },
    ],
  };
  const getExtraOaDocs = () => (extraOaDocsEnabled ? EXTRA_OA_MOCK_DOCS.map((d) => ({ ...d })) : []);
  /** 内存模拟 vrm_businessreq 主表（busReqId -> 业务需求单记录）。 */
  const oaBusinessTasks = new Map();
  let oaBusReqSeq = 9100000000;
  /** 内存模拟 vrm/upload 文件存储与 saveDoc 已建档业务需求文档。 */
  const uploadedFiles = new Map();
  const uploadedDocs = [];
  /** 内存模拟基础夹具文档发版后的叠加状态（docId -> { sdoc_version, slast_pub_version, scurrenttaskname }）。 */
  const docPublishOverlay = new Map();
  /** 内存模拟 /vrm/doc/listVer 文档版本历史表（docId -> VersionRow[]）。 */
  const docVersionsStore = new Map();
  let uploadFileSeq = 9200000000;
  let savedDocSeq = 9300000000;
  let docVerSeq = 9400000000;

  const bumpRdpDocVersion = (currentVer, verTypeNum) => {
    const clean = String(currentVer ?? '').trim();
    const parts = /^(\d+)\.(\d+)\.(\d+)$/u.exec(clean);
    let major = parts ? Number(parts[1]) : 0;
    let minor = parts ? Number(parts[2]) : 0;
    let patch = parts ? Number(parts[3]) : 0;
    if (verTypeNum === 3) {
      major = major >= 1 ? major + 1 : 1;
      minor = 0;
      patch = 0;
    } else if (verTypeNum === 4) {
      if (!parts || (major === 0 && minor === 0)) {
        major = 0;
        minor = 1;
        patch = 0;
      } else {
        minor += 1;
        patch = 0;
      }
    } else {
      patch += 1;
    }
    return `${major}.${minor}.${patch}`;
  };

  const applyDocPublishOverlay = (row) => {
    if (!row || typeof row !== 'object') return row;
    const docId = String(row.idoc_id ?? '').trim();
    const overlay = docId ? docPublishOverlay.get(docId) : null;
    return overlay ? { ...row, ...overlay } : row;
  };

  const buildSeedVersionRows = (docRow) => {
    if (!docRow) return [];
    const docId = String(docRow.idoc_id ?? '').trim();
    const lastPub = String(docRow.slast_pub_version ?? '').trim();
    if (!docId || !lastPub) return [];
    const docName = String(docRow.sname ?? '示例业务需求文档').trim();
    const ownerName = String(docRow.inamerole ?? '示例用户000001').trim() || '示例用户000001';
    return [
      {
        docver: lastPub,
        docverid: `VER-SEED-${docId}`,
        docid: `VDOC-SEED-${docId}`,
        docidcode: docId,
        distributetype: 4,
        distributeType: '发布版本',
        distributeDes: '【新增】：0个条目\n【修改】：0个条目\n【删除】：0个条目',
        docvername: `${docName}-${lastPub}`,
        docverdescr: '',
        filestate: 0,
        busoutlinesum: 1.0,
        addcount: 0,
        updatecount: 0,
        deletecount: 0,
        nowhseartcount: 0,
        relflag: 1,
        atchurl: null,
        ssheet_unit_id: null,
        filesize: '42.00KB',
        creuserid: '9000000001',
        creusername: ownerName,
        lastmodifyuserid: '9000000001',
        lastmodifyusername: ownerName,
        credttm: '20261220100000000',
        lastmodifytime: '20261220100000000',
        row_id: 1,
      },
    ];
  };

  const parseMultipartParts = (rawBuffer, contentType) => {
    const ctype = String(contentType ?? '');
    const m = /boundary=(?:"([^"]+)"|([^;\s]+))/iu.exec(ctype);
    if (!ctype.toLowerCase().includes('multipart/form-data') || !m) {
      return null;
    }
    const boundary = m[1] || m[2];
    const latin1 = Buffer.isBuffer(rawBuffer) ? rawBuffer.toString('latin1') : String(rawBuffer ?? '');
    const segments = latin1.split(`--${boundary}`);
    const fields = {};
    const files = {};
    for (const part of segments) {
      if (!part || part === '--' || part === '--\r\n' || part === '--\n') continue;
      const sepIdx = part.indexOf('\r\n\r\n');
      const altSepIdx = sepIdx >= 0 ? sepIdx : part.indexOf('\n\n');
      if (altSepIdx < 0) continue;
      const headerLen = sepIdx >= 0 ? 4 : 2;
      const headerBlock = Buffer.from(part.slice(0, altSepIdx), 'latin1').toString('utf8');
      const nameMatch = /name="([^"]+)"/iu.exec(headerBlock);
      if (!nameMatch) continue;
      let rawVal = part.slice(altSepIdx + headerLen);
      if (rawVal.endsWith('\r\n')) rawVal = rawVal.slice(0, -2);
      else if (rawVal.endsWith('\n')) rawVal = rawVal.slice(0, -1);
      const fileNameMatch = /filename="([^"]*)"/iu.exec(headerBlock);
      const valBuf = Buffer.from(rawVal, 'latin1');
      if (fileNameMatch) {
        files[nameMatch[1]] = { fileName: fileNameMatch[1], buffer: valBuf };
      } else {
        fields[nameMatch[1]] = valBuf.toString('utf8');
      }
    }
    return { fields, files };
  };

  const parseMultipartFormFields = (rawBody, contentType) => {
    const ctype = String(contentType ?? '');
    const m = /boundary=(?:"([^"]+)"|([^;\s]+))/iu.exec(ctype);
    if (!ctype.toLowerCase().includes('multipart/form-data') || !m) {
      return null;
    }
    const boundary = m[1] || m[2];
    const parts = String(rawBody ?? '').split(`--${boundary}`);
    const fields = {};
    for (const part of parts) {
      if (!part || part === '--' || part === '--\r\n' || part === '--\n') continue;
      const sepIdx = part.indexOf('\r\n\r\n');
      const altSepIdx = sepIdx >= 0 ? sepIdx : part.indexOf('\n\n');
      if (altSepIdx < 0) continue;
      const headerLen = sepIdx >= 0 ? 4 : 2;
      const headerBlock = part.slice(0, altSepIdx);
      const nameMatch = /name="([^"]+)"/iu.exec(headerBlock);
      if (!nameMatch) continue;
      let val = part.slice(altSepIdx + headerLen);
      if (val.endsWith('\r\n')) val = val.slice(0, -2);
      else if (val.endsWith('\n')) val = val.slice(0, -1);
      fields[nameMatch[1]] = val;
    }
    return fields;
  };

  const isValidRawToken = (token) => {
    if (typeof token !== 'string') return false;
    const trimmed = token.trim();
    if (trimmed.length === 0 || /^bearer\s+/iu.test(trimmed)) return false;
    if (validTokens.has(trimmed) || exchangedDopTokens.has(trimmed)) return true;
    return acceptAtPrefix && trimmed.startsWith('at-') && trimmed.length >= 10;
  };

  const isValidTkBearer = (authHeader) => {
    if (typeof authHeader !== 'string') return false;
    const m = /^Bearer\s+(\S+)$/u.exec(authHeader.trim());
    if (!m) return false;
    const record = tkStore.get(m[1]);
    if (!record) return false;
    if (Date.now() > record.expiresAt) {
      tkStore.delete(m[1]);
      return false;
    }
    return true;
  };

  const getFixture = (name) => {
    const data = fixtures.get(name);
    if (data === undefined) throw new Error(`Missing mock fixture: ${name}`);
    return clone(data);
  };

  const MOCK_REQUIREMENT_COPY = Object.freeze({
    'REQ-MOCK-1005': {
      backGround: '<p>示例需求背景：当前跨部门业务流程与审批节点配置口径分散，缺少统一标准化管控台账，导致日常运维与合规核对成本较高。</p>',
      description: '<p>示例需求描述：1）梳理标准化流程模板与状态流转规则；2）统一审批节点授权配置与操作留痕口径；3）支持现有单据按只读基线比对差异。</p>',
      reqBenefit: '<p>统一跨部门业务流程标准，降低手工核对与返工成本约 30%。</p>',
      reqDocs: [
        {
          docCode: 'DOC-MOCK-1002',
          docId: '90001002',
          docName: '示例业务需求规格说明书_1.0.0',
          docVer: '1.2.0',
        },
      ],
    },
    'REQ-MOCK-1006': {
      backGround: '<p>示例需求背景：既有流程审批链路存在重复录入与多口径校验问题，亟需通过标准化模板收口分支逻辑与异常处理规则。</p>',
      description: '<p>示例需求描述：1）收敛常规流程申请与复核分支；2）明确异常驳回与超时升级策略；3）提供流程变更追溯与合规审计日志。</p>',
      reqBenefit: '<p>压缩常规流程流转耗时，消除多头校验造成的口径偏差。</p>',
      reqDocs: [
        {
          docCode: 'DOC-MOCK-1003',
          docId: '90001003',
          docName: '示例业务需求规格说明书_1.0.0',
          docVer: '2.0.0',
        },
      ],
    },
    'REQ-MOCK-1007': {
      backGround: '<p>示例需求背景：参与类待办需求在受理阶段缺乏统一基线模板，业务口径变更缺少结构化追踪视图。</p>',
      description: '<p>示例需求描述：1）建立需求受理前核心业务要素预检清单；2）规范跨团队协同评审结论回填格式；3）保留版本演进审计记录。</p>',
      reqBenefit: '<p>缩短受理前口径对齐周期，提升跨团队协同效率。</p>',
      reqDocs: [
        {
          docCode: 'DOC-MOCK-1001',
          docId: '90001001',
          docName: '示例业务需求规格说明书_1.0.0',
          docVer: '1.1.0',
        },
      ],
    },
    'REQ-MOCK-1008': {
      backGround: '<p>示例需求背景：实施阶段中长期流程优化事项缺乏分级追踪指标与阶段复盘统计口径。</p>',
      description: '<p>示例需求描述：1）统一实施中需求的状态变更检查点；2）支持按渠道与业务域汇总异常挂起项；3）输出阶段性流程标准化达成报告。</p>',
      reqBenefit: '<p>强化实施过程透明度与标准化执行落地率。</p>',
      reqDocs: [
        {
          docCode: 'DOC-MOCK-1002',
          docId: '90001002',
          docName: '示例业务需求规格说明书_1.0.0',
          docVer: '1.2.0',
        },
      ],
    },
  });

  const safeDecodeParam = (raw) => {
    try {
      return decodeURIComponent(String(raw ?? '')).trim();
    } catch {
      return '';
    }
  };

  const resolveRequirementDetail = (rawId) => {
    const key = safeDecodeParam(rawId);
    if (!key || key === 'NOPE') return null;

    const base = getFixture('requirement_one.json');
    const lowerKey = key.toLowerCase();
    if (String(base.id ?? '').toLowerCase() === lowerKey || String(base.no ?? '').toLowerCase() === lowerKey) {
      return base;
    }

    const managed = getFixture('commonDashboard_requirement_managed.json');
    const participant = getFixture('commonDashboard_requirement_participant.json');
    const pool = [
      ...(Array.isArray(managed?.items) ? managed.items : []),
      ...(Array.isArray(participant?.items) ? participant.items : []),
    ];
    const matched = pool.find(
      (item) =>
        String(item?.requirementId ?? '').toLowerCase() === lowerKey ||
        String(item?.requirementNo ?? '').toLowerCase() === lowerKey,
    );
    if (!matched) return null;

    const overrideCopy = MOCK_REQUIREMENT_COPY[matched.requirementNo] ?? {};
    const detail = clone(base);
    detail.id = matched.requirementId;
    detail.no = matched.requirementNo;
    detail.name = matched.requirementName;
    if (matched.stage) detail.stage = matched.stage;
    if (matched.state) detail.state = matched.state;
    if (detail.archInfo && typeof detail.archInfo === 'object') {
      detail.archInfo.requirementId = matched.requirementId;
    }
    if (matched.managerUser && detail.manager) {
      detail.manager.loginCode = matched.managerUser.loginCode ?? detail.manager.loginCode;
      detail.manager.name = matched.managerUser.name ?? detail.manager.name;
    }
    if (matched.businessOwnerUser && detail.businessOwner) {
      detail.businessOwner.loginCode = matched.businessOwnerUser.loginCode ?? detail.businessOwner.loginCode;
      detail.businessOwner.name = matched.businessOwnerUser.name ?? detail.businessOwner.name;
    }
    if (matched.archManagerUser && detail.archManager) {
      detail.archManager.loginCode = matched.archManagerUser.loginCode ?? detail.archManager.loginCode;
      detail.archManager.name = matched.archManagerUser.name ?? detail.archManager.name;
    }
    if (matched.projectManager && detail.projectManager) {
      detail.projectManager.loginCode = matched.projectManager.loginCode ?? detail.projectManager.loginCode;
      detail.projectManager.name = matched.projectManager.name ?? detail.projectManager.name;
    }
    if (overrideCopy.backGround) detail.backGround = overrideCopy.backGround;
    if (overrideCopy.description) detail.description = overrideCopy.description;
    if (overrideCopy.reqBenefit) detail.reqBenefit = overrideCopy.reqBenefit;
    if (Array.isArray(overrideCopy.reqDocs)) detail.reqDocs = clone(overrideCopy.reqDocs);
    return detail;
  };

  const handleDopRequest = async (req, res, url, emptyScenario) => {
    const { pathname, searchParams } = url;

    // OIDC 换票接口位于 /auth/** 白名单内，接收 Bearer IAM OIDC 令牌并签发短期 DOP 会话 UUID
    if (req.method === 'POST' && pathname === '/uam/api/auth/oidcExchange') {
      const auth = String(req.headers.authorization ?? '');
      const m = /^Bearer\s+(\S+)$/iu.exec(auth.trim());
      if (!m || !isValidRawToken(m[1])) {
        return sendJson(res, 401, { error: 'invalid_token', message: 'OIDC access token invalid' });
      }
      const dopSessionToken = `dop-oidc-${randomBytes(12).toString('hex')}`;
      exchangedDopTokens.add(dopSessionToken);
      res.setHeader('Cache-Control', 'no-store');
      return sendJson(res, 200, {
        token: dopSessionToken,
        loginCode: '000001',
        expiresIn: 18000,
        mode: 'oidc',
      });
    }

    if (!isValidRawToken(req.headers.authorization)) {
      return dopForbidden(res, fixtures, req, url.pathname);
    }

    if (req.method === 'GET' && pathname === '/uam/api/user/myProfile') {
      return sendJson(res, 200, getFixture('uam_myProfile.json'));
    }
    if (req.method === 'GET' && pathname === '/uam/api/team/list') {
      if (emptyScenario || !searchParams.has('archived')) return sendJson(res, 200, []);
      return sendJson(res, 200, clone(MOCK_UAM_TEAMS));
    }
    if (req.method === 'GET' && pathname === '/uam/api/group/list') {
      return sendJson(res, 200, []);
    }
    if (req.method === 'GET' && /^\/uam\/api\/team\/([^/]+)\/user\/list$/u.test(pathname)) {
      const m = /^\/uam\/api\/team\/([^/]+)\/user\/list$/u.exec(pathname);
      const teamId = decodeURIComponent(m[1]);
      if (emptyScenario) return sendJson(res, 200, []);
      const members = MOCK_UAM_USERS.filter((u) => u.teamIds.includes(teamId));
      return sendJson(res, 200, clone(members.length > 0 ? members : MOCK_UAM_USERS.slice(0, 2)));
    }
    if (req.method === 'GET' && pathname === '/uam/api/user/query') {
      const kw = String(searchParams.get('search') ?? '').trim().toLowerCase();
      const items = kw
        ? MOCK_UAM_USERS.filter((u) => u.name.toLowerCase().includes(kw) || u.loginCode.toLowerCase().includes(kw))
        : MOCK_UAM_USERS;
      return sendJson(res, 200, {
        items: clone(items),
        pageNum: 1,
        pageSize: 20,
        totalItems: items.length,
        totalPages: 1,
      });
    }
    if (req.method === 'GET' && /^\/uam\/api\/user\/([^/]+)\/team\/list$/u.test(pathname)) {
      const m = /^\/uam\/api\/user\/([^/]+)\/team\/list$/u.exec(pathname);
      const loginCode = decodeURIComponent(m[1]);
      const user = MOCK_UAM_USERS.find((u) => u.loginCode === loginCode);
      const list = user
        ? MOCK_UAM_TEAMS.filter((t) => user.teamIds.includes(t.id))
        : MOCK_UAM_TEAMS.slice(0, 1);
      return sendJson(res, 200, clone(list));
    }

    // --- Domain: overview（待处理流程 5-tab + 辅助接口，保留历史兼容接口） ---
    if (req.method === 'GET' && pathname === '/asd/api/todo/list') {
      return sendJson(res, 200, getFixture('todo_list.json'));
    }
    if (req.method === 'GET' && pathname === '/asd/api/issue/myIssue/list') {
      const typeIds = String(searchParams.get('typeIds') ?? '').trim();
      const activeRoles = EXCLUSIVE_DEV_STORY_ROLES.filter((k) => searchParams.get(k) === 'true');
      if (activeRoles.length > 1) {
        return sendJson(res, 400, {
          path: pathname,
          error: 'Bad Request',
          message: `互斥角色参数最多只能启用一个，当前收到: ${activeRoles.join(',')}`,
          status: 400,
        });
      }
      let payload;
      if (typeIds === 'system_change') {
        const pageNum = Number(searchParams.get('pageNum') ?? 1) || 1;
        payload = getFixture(pageNum >= 2 ? 'dev/change_list_page2.json' : 'dev/change_list_page1.json');
      } else if (activeRoles.length === 1) {
        const roleFixtureMap = {
          assignedToMe: 'dev/story_mine_assigned.json',
          managedByMe: 'dev/story_mine_managed.json',
          acceptanceByMe: 'dev/story_mine_acceptance.json',
          createdByMe: 'dev/story_mine_created.json',
        };
        payload = getFixture(roleFixtureMap[activeRoles[0]]);
      } else if (searchParams.get('pageSize') === '10' && typeIds === 'main_story,assistance_story') {
        payload = getFixture('dev/story_kpi_all.json');
      } else {
        payload = getFixture('myIssue_list.json');
        // 合并本进程通过 STEP 4 新建的模拟用户故事，并将 totalItems 与实际列表对齐（避免页签数字与下方条数脱节）
        const baseItems = Array.isArray(payload.items) ? payload.items : [];
        const dynamicAll = [];
        for (const list of createdMockStoriesByReq.values()) {
          for (const st of list) {
            dynamicAll.push({
              id: st.id,
              code: st.code,
              summary: st.summary,
              state: st.state || { id: 'created', name: '新建' },
              assignee: st.manager || { loginCode: '000001', name: '示例用户1' },
              manager: st.manager || { loginCode: '000001', name: '示例用户1' },
              planOnlineDate: st.planOnlineDate ? `${st.planOnlineDate} 00:00:00` : null,
              scheduleDelay: 0,
              releaseDelay: 0,
              type: { id: 'main_story', name: '主办故事' },
            });
          }
        }
        const merged = [...dynamicAll, ...baseItems];
        payload.items = merged;
        payload.totalItems = merged.length;
        payload.totalPages = merged.length > 0 ? 1 : 0;
      }
      if (emptyScenario) {
        payload.items = [];
        payload.totalItems = 0;
        payload.totalPages = 0;
      }
      return sendJson(res, 200, payload);
    }
    if (req.method === 'GET' && pathname === '/odo/api/bizFlow/myTasks') {
      const payload = getFixture('odo_myTasks.json');
      const pageNum = Math.max(1, Number(searchParams.get('pageNum') ?? 1) || 1);
      const pageSize = Math.min(50, Math.max(1, Number(searchParams.get('pageSize') ?? 10) || 10));
      const search = String(searchParams.get('search') ?? '').trim().toLowerCase();
      const applyUser = String(searchParams.get('applyUser') ?? '').trim().toLowerCase();
      let list = Array.isArray(payload.data?.workItems) ? payload.data.workItems : [];
      if (emptyScenario) {
        list = [];
      } else {
        if (search) {
          list = list.filter((it) =>
            String(it.taskSummary ?? '').toLowerCase().includes(search)
            || String(it.flowName ?? '').toLowerCase().includes(search)
            || String(it.flowId ?? '').toLowerCase().includes(search),
          );
        }
        if (applyUser) {
          list = list.filter((it) => String(it.createUser ?? '').toLowerCase().includes(applyUser));
        }
      }
      const total = list.length;
      const start = (pageNum - 1) * pageSize;
      payload.total = total;
      payload.data = {
        ...(payload.data ?? {}),
        pageNum,
        pageSize,
        total,
        workItems: list.slice(start, start + pageSize),
      };
      return sendJson(res, 200, payload);
    }
    if (req.method === 'GET' && pathname === '/bpm/api/myTasks/active') {
      const payload = getFixture('bpm_myTasks_active.json');
      const pageNum = Math.max(1, Number(searchParams.get('pageNum') ?? 1) || 1);
      const pageSize = Math.min(50, Math.max(1, Number(searchParams.get('pageSize') ?? 10) || 10));
      const title = String(searchParams.get('title') ?? '').trim().toLowerCase();
      const definitionKey = String(searchParams.get('definitionKey') ?? '').trim();
      let list = Array.isArray(payload.items) ? payload.items : [];
      if (emptyScenario) {
        list = [];
      } else {
        if (title) {
          list = list.filter((it) =>
            String(it.title ?? '').toLowerCase().includes(title)
            || String(it.definition?.name ?? '').toLowerCase().includes(title),
          );
        }
        if (definitionKey) {
          list = list.filter((it) => String(it.definition?.key ?? '') === definitionKey);
        }
      }
      const totalItems = list.length;
      const totalPages = totalItems === 0 ? 0 : Math.ceil(totalItems / pageSize);
      const start = (pageNum - 1) * pageSize;
      return sendJson(res, 200, {
        items: list.slice(start, start + pageSize),
        pageNum,
        pageSize,
        totalItems,
        totalPages,
      });
    }
    if (req.method === 'GET' && pathname === '/bpm/api/processConfig/list') {
      const list = getFixture('bpm_processConfig_list.json');
      return sendJson(res, 200, emptyScenario ? [] : list);
    }
    if (req.method === 'GET' && pathname === '/tmp/api/flow/open/approval/flow/mine/query') {
      const payload = getFixture('tmp_approval_mine.json');
      const pageNum = Math.max(1, Number(searchParams.get('pageNum') ?? 1) || 1);
      const pageSize = Math.min(50, Math.max(1, Number(searchParams.get('pageSize') ?? 10) || 10));
      const list = emptyScenario ? [] : (Array.isArray(payload.items) ? payload.items : []);
      const totalItems = list.length;
      const totalPages = totalItems === 0 ? 0 : Math.ceil(totalItems / pageSize);
      const start = (pageNum - 1) * pageSize;
      return sendJson(res, 200, {
        items: list.slice(start, start + pageSize),
        pageNum,
        pageSize,
        totalItems,
        totalPages,
      });
    }
    if (req.method === 'POST' && pathname === '/tmp/api/app/defect/myDefect/query') {
      await readBody(req);
      return sendJson(res, 200, getFixture('tmp_defect_myDefect.json'));
    }
    if (req.method === 'GET' && pathname === '/odo/api/procalmation/list') {
      const payload = getFixture('odo_procalmation.json');
      const size = Math.max(1, Number(searchParams.get('size') ?? 10) || 10);
      if (emptyScenario) {
        payload.data = [];
        payload.total = 0;
      } else if (Array.isArray(payload.data)) {
        payload.data = payload.data.slice(0, size);
      }
      return sendJson(res, 200, payload);
    }
    if (req.method === 'GET' && pathname === '/odo/api/online/process/list') {
      const payload = getFixture('odo_itsm_list.json');
      const page = Math.max(1, Number(searchParams.get('page') ?? 1) || 1);
      const size = Math.min(50, Math.max(1, Number(searchParams.get('size') ?? 10) || 10));
      const searchText = String(searchParams.get('searchText') ?? '').trim().toLowerCase();
      let list = Array.isArray(payload.data?.results) ? payload.data.results : [];
      if (emptyScenario) {
        list = [];
      } else if (searchText) {
        list = list.filter((it) =>
          String(it.title ?? '').toLowerCase().includes(searchText)
          || String(it.BUSINESS_ID ?? '').toLowerCase().includes(searchText)
          || String(it.typeName ?? '').toLowerCase().includes(searchText),
        );
      }
      const total = list.length;
      const totalPage = total === 0 ? 0 : Math.ceil(total / size);
      const start = (page - 1) * size;
      payload.total = total;
      payload.data = {
        ...(payload.data ?? {}),
        totalPage,
        pageSize: size,
        totalRecord: total,
        pageNum: page,
        results: list.slice(start, start + size),
      };
      return sendJson(res, 200, payload);
    }
    if (req.method === 'GET' && pathname === '/odo/api/online/process/url') {
      const wjbiid = String(searchParams.get('wjbiid') ?? '').trim();
      if (!wjbiid) {
        return sendJson(res, 400, { code: 400, data: null, message: 'Missing wjbiid', total: 0 });
      }
      const reqHost = req.headers.host || `${host}:${port}`;
      const payload = getFixture('odo_itsm_process_url.json');
      return sendJson(res, 200, {
        ...payload,
        code: 0,
        data: `http://${reqHost}/backstage/workflow/serviceApply/applyCopyView?wjbiid=${encodeURIComponent(wjbiid)}`,
      });
    }

    // --- Domain: overview（三大进展板） ---
    if (req.method === 'GET' && pathname === '/asd/api/dashboard/requirement/progress') {
      const file = selectByKey(
        { business: 'requirement_progress_business.json', manager: 'requirement_progress_manager.json' },
        searchParams.get('type'),
        'requirement_progress_manager.json',
      );
      return sendJson(res, 200, getFixture(file));
    }
    if (req.method === 'GET' && pathname === '/asd/api/dashboard/requirement/inProgress') {
      const file = selectByKey(
        { business: 'requirement_inProgress_business.json', manager: 'requirement_inProgress_manager.json' },
        searchParams.get('type'),
        'requirement_inProgress_manager.json',
      );
      return sendJson(res, 200, getFixture(file));
    }
    if (req.method === 'GET' && pathname === '/asd/api/release/progress') {
      const file = selectByKey(
        {
          responsible: 'release_progress_responsible.json',
          participate: 'release_progress_participate.json',
          creator: 'release_progress_creator.json',
        },
        searchParams.get('personnel'),
        'release_progress_responsible.json',
      );
      return sendJson(res, 200, getFixture(file));
    }
    if (req.method === 'GET' && pathname === '/asd/api/story/progress') {
      const file = selectByKey(
        {
          responsible: 'story_progress_responsible.json',
          participate: 'story_progress_participate.json',
          creator: 'story_progress_creator.json',
        },
        searchParams.get('personnel'),
        'story_progress_responsible.json',
      );
      return sendJson(res, 200, getFixture(file));
    }
    if (req.method === 'GET' && pathname === '/ppm/api/project/progress') {
      const file = selectByKey(
        {
          responsible: 'project_progress_responsible.json',
          participant: 'project_progress_participant.json',
        },
        searchParams.get('qType'),
        'project_progress_responsible.json',
      );
      return sendJson(res, 200, getFixture(file));
    }

    // --- Domain: requirement（我的需求列表 & 详情 & 故事 & 迭代 & 变更） ---
    if (req.method === 'GET' && pathname === '/asd/api/commonDashboard/requirement/query') {
      const activeViews = EXCLUSIVE_REQ_VIEWS.filter((k) => searchParams.get(k) === 'true');
      if (activeViews.length > 1) {
        return sendJson(res, 400, {
          path: pathname,
          error: 'Bad Request',
          message: `互斥视角参数最多只能启用一个，当前收到: ${activeViews.join(',')}`,
          status: 400,
        });
      }
      const useParticipant = searchParams.get('participantHasMe') === 'true';
      const payload = getFixture(
        useParticipant
          ? 'commonDashboard_requirement_participant.json'
          : 'commonDashboard_requirement_managed.json',
      );
      const search = (searchParams.get('search') ?? '').trim().toLowerCase();
      if (emptyScenario) {
        payload.items = [];
        payload.totalItems = 0;
        payload.totalPages = 0;
      } else if (search !== '' && Array.isArray(payload.items)) {
        payload.items = payload.items.filter(
          (item) =>
            String(item.requirementNo ?? '').toLowerCase().includes(search) ||
            String(item.requirementName ?? '').toLowerCase().includes(search),
        );
        payload.totalItems = payload.items.length;
        payload.totalPages = payload.items.length > 0 ? 1 : 0;
      } else if (Array.isArray(payload.items)) {
        payload.totalItems = payload.items.length;
        payload.totalPages = payload.items.length > 0 ? 1 : 0;
      }
      return sendJson(res, 200, payload);
    }

    if (req.method === 'GET' && pathname.startsWith('/asd/api/requirement/one/')) {
      const id = pathname.slice('/asd/api/requirement/one/'.length);
      const detail = resolveRequirementDetail(id);
      if (!detail) {
        return sendJson(res, 400, { path: pathname, error: 'Common Exception', message: '数据不存在', status: 400 });
      }
      return sendJson(res, 200, detail);
    }

    if (req.method === 'GET' && (pathname.startsWith('/asd/api/story/one/') || pathname === '/asd/api/story/info')) {
      const id =
        pathname === '/asd/api/story/info'
          ? searchParams.get('code') ?? ''
          : pathname.slice('/asd/api/story/one/'.length);
      if (!id || id === 'NOPE') {
        return sendJson(res, 400, { path: '/story/info', error: 'Common Exception', message: '数据不存在', status: 400 });
      }
      const storyPayload = getFixture('story_one.json');
      if (
        id === 'a1b482d506b44a1bad233e210e9df2c7'
        || id === 'e30e39cddd8148689cddf92f1255bfe2'
        || id === '0213f180ca3d4d7085fb598b48735ea3'
      ) {
        storyPayload.id = id;
        storyPayload.storyAC = [
          '<p>1. 接口入参缺失必填字段或超长时，返回明确错误码与可读提示，禁止返回 500 堆栈。</p>',
          '<p>2. 核心业务变更须提供自动化单测覆盖正常路径、边界空态与失败降级路径。</p>',
          '<p>3. 生产发布窗口内支持无损回滚，不修改历史兼容接口出参结构。</p>',
        ].join('');
      }
      return sendJson(res, 200, storyPayload);
    }

    if (req.method === 'GET' && pathname === '/asd/api/systemChange/info') {
      const code = searchParams.get('code') ?? '';
      if (!code || code === 'NOPE') return sendJson(res, 200, {});
      const storyOne = getFixture('story_one.json');
      return sendJson(res, 200, {
        code,
        changeType: '应用开发变更',
        team: '示例分队1',
        state: '开发中',
        summary: '示例系统变更单',
        description: '外网独立挡板提供的示例系统变更单上下文',
        userStory: storyOne,
      });
    }

    if (req.method === 'GET' && /^\/asd\/api\/sprint\/[^/]+\/issue\/list$/u.test(pathname)) {
      const payload = getFixture('sprint_issue_list.json');
      if (emptyScenario) {
        payload.items = [];
        payload.totalItems = 0;
        payload.totalPages = 0;
      }
      return sendJson(res, 200, payload);
    }

    if (req.method === 'GET' && pathname === '/asd/api/sprint/issue/list') {
      return sendJson(res, 404, {
        timestamp: '2026-11-27 12:00:00',
        status: 404,
        error: 'Not Found',
        message: 'No message available',
        path: pathname,
      });
    }

    if (req.method === 'POST' && pathname === '/uam/api/tempFile') {
      const rawBuf = await readBodyBuffer(req, 6 * 1024 * 1024);
      const id = `mock-img-${randomBytes(4).toString('hex')}.png`;
      uploadedMockTempFiles.set(id, { buf: rawBuf, contentType: 'image/png' });
      return sendJson(res, 200, {
        filePath: `/uam/api/tempFile/${id}`,
        fileName: id,
        size: rawBuf.length,
      });
    }

    if (req.method === 'GET' && pathname.startsWith('/uam/api/tempFile/')) {
      const id = decodeURIComponent(pathname.slice('/uam/api/tempFile/'.length));
      const hit = uploadedMockTempFiles.get(id);
      if (!hit) {
        return sendJson(res, 404, { error: 'Not Found', message: '临时图片不存在' });
      }
      return sendBinary(res, 200, hit.buf, { 'content-type': hit.contentType });
    }

    if (req.method === 'GET' && pathname === '/asd/api/story/options') {
      return sendJson(res, 200, clone(MOCK_STORY_OPTIONS));
    }

    if (req.method === 'GET' && pathname === '/asd/api/issue/priority/all') {
      return sendJson(res, 200, clone(MOCK_ISSUE_PRIORITIES));
    }

    if (req.method === 'GET' && /^\/asd\/api\/requirement\/([^/]+)\/team\/([^/]+)\/control$/u.test(pathname)) {
      const m = /^\/asd\/api\/requirement\/([^/]+)\/team\/([^/]+)\/control$/u.exec(pathname);
      const reqId = decodeURIComponent(m[1]);
      if (reqId === 'NOPE') {
        return sendJson(res, 400, { path: pathname, error: 'Common Exception', message: '所选需求不存在', status: 400 });
      }
      return sendJson(res, 200, { ok: true, allowed: true });
    }

    if (req.method === 'GET' && /^\/asd\/api\/team\/([^/]+)\/story\/default$/u.test(pathname)) {
      const m = /^\/asd\/api\/team\/([^/]+)\/story\/default$/u.exec(pathname);
      const teamId = decodeURIComponent(m[1]);
      const team = MOCK_UAM_TEAMS.find((t) => t.id === teamId) || MOCK_UAM_TEAMS[0];
      const mgr = MOCK_UAM_USERS.find((u) => u.teamIds.includes(team.id)) || MOCK_UAM_USERS[0];
      return sendJson(res, 200, {
        team: { ...clone(team), managerUser: clone(mgr) },
        type: { id: 'main_story', name: '主办故事' },
        createUser: clone(MOCK_UAM_USERS[0]),
        assistanceStories: [],
        reqItems: [],
      });
    }

    if (req.method === 'PUT' && /^\/asd\/api\/team\/([^/]+)\/story$/u.test(pathname)) {
      const m = /^\/asd\/api\/team\/([^/]+)\/story$/u.exec(pathname);
      const teamId = decodeURIComponent(m[1]);
      const raw = await readBody(req);
      const body = parseJsonSafe(raw);
      if (!body || typeof body !== 'object') {
        return sendJson(res, 400, { path: pathname, error: 'Bad Request', message: '请求体必须为 JSON 对象', status: 400 });
      }
      const reqId = String(body.requirement?.id ?? '').trim();
      const summary = String(body.summary ?? '').trim();
      const descPlain = String(body.description ?? '').replace(/<[^>]+>/gu, '').replace(/详细规则：|界面设计：|\s+/gu, '');
      if (!reqId) {
        return sendJson(res, 400, { path: pathname, error: 'Common Exception', message: '需求不能为空', status: 400 });
      }
      if (!summary) {
        return sendJson(res, 400, { path: pathname, error: 'Common Exception', message: '用户故事名称不能为空', status: 400 });
      }
      if (summary.length > 500) {
        return sendJson(res, 400, { path: pathname, error: 'Common Exception', message: '用户故事名称不能超过500个字符', status: 400 });
      }
      if (!descPlain) {
        return sendJson(res, 400, { path: pathname, error: 'Common Exception', message: '用户故事描述【AC】不能为空', status: 400 });
      }
      const mgrCode = String(body.manager?.loginCode ?? '').trim();
      if (!mgrCode) {
        return sendJson(res, 400, { path: pathname, error: 'Common Exception', message: '主办开发经理不能为空', status: 400 });
      }
      if (body.planOnlineDate) {
        const d = new Date();
        const todayIso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        if (String(body.planOnlineDate).slice(0, 10) < todayIso) {
          return sendJson(res, 400, { path: pathname, error: 'Common Exception', message: '计划上线时间不能早于当前时间', status: 400 });
        }
      }
      const existingFixture = getFixture('asd_requirement_stories_paged.json');
      const baseStories = Array.isArray(existingFixture?.data?.items)
        ? existingFixture.data.items
        : (Array.isArray(existingFixture?.items) ? existingFixture.items : []);
      const addedList = createdMockStoriesByReq.get(reqId) || [];
      if ([...baseStories, ...addedList].some((s) => String(s?.summary ?? '').trim().toLowerCase() === summary.toLowerCase())) {
        return sendJson(res, 400, { path: pathname, error: 'Common Exception', message: '需求下存在相同的用户故事名称', status: 400 });
      }
      const seenAssist = new Set();
      for (const as of Array.isArray(body.assistanceStories) ? body.assistanceStories : []) {
        const aTeamId = String(as?.team?.id ?? '').trim();
        const aMgrCode = String(as?.manager?.loginCode ?? '').trim();
        if (!aTeamId || !aMgrCode) {
          return sendJson(res, 400, { path: pathname, error: 'Common Exception', message: '辅办分队及开发经理不能为空', status: 400 });
        }
        if (aTeamId === teamId) {
          return sendJson(res, 400, { path: pathname, error: 'Common Exception', message: '主办与辅办不能存在相同的分队', status: 400 });
        }
        if (seenAssist.has(aTeamId)) {
          return sendJson(res, 400, { path: pathname, error: 'Common Exception', message: '同一分队无法创建相同的辅办故事', status: 400 });
        }
        seenAssist.add(aTeamId);
      }

      const seq = mockStorySeq++;
      const createdId = `STORY-MOCK-${seq}`;
      const createdCode = `US-MOCK-${seq}`;
      const teamObj = MOCK_UAM_TEAMS.find((t) => t.id === teamId) || { id: teamId, name: body.team?.name || teamId };
      const mgrObj = MOCK_UAM_USERS.find((u) => u.loginCode === mgrCode) || { loginCode: mgrCode, name: body.manager?.name || mgrCode };
      const createdStory = {
        id: createdId,
        code: createdCode,
        summary,
        description: body.description,
        descAsA: body.descAsA || '',
        descIWant: body.descIWant || '',
        descSoThat: body.descSoThat || '',
        planOnlineDate: body.planOnlineDate || null,
        team: clone(teamObj),
        manager: clone(mgrObj),
        state: { id: 'wait_analysis', name: '待分析' },
        requirement: { id: reqId, no: body.requirement?.no || '' },
        assistanceStories: Array.isArray(body.assistanceStories) ? clone(body.assistanceStories) : [],
        reqItems: Array.isArray(body.reqItems) ? clone(body.reqItems) : [],
      };
      addedList.unshift(createdStory);
      createdMockStoriesByReq.set(reqId, addedList);
      for (const ri of createdStory.reqItems) {
        if (ri?.id) {
          linkedMockReqItemMap.set(String(ri.id), { storyId: createdId, storyCode: createdCode, storyName: summary });
        }
      }
      return sendJson(res, 200, createdStory);
    }

    if (req.method === 'GET' && /^\/asd\/api\/requirement\/([^/]+)\/req-items\/latest-versions\/query$/u.test(pathname)) {
      const m = /^\/asd\/api\/requirement\/([^/]+)\/req-items\/latest-versions\/query$/u.exec(pathname);
      const reqId = decodeURIComponent(m[1]);
      const detail = resolveRequirementDetail(reqId);
      const reqNo = String(detail?.no ?? reqId).trim();
      if (emptyScenario || (reqNo !== 'REQ-MOCK-1009' && reqId !== 'REQ-MOCK-1009')) {
        return sendJson(res, 200, { items: [], pageNum: 1, pageSize: 100, totalItems: 0, totalPages: 0 });
      }
      const items = MOCK_REQ_ITEMS_1009
        .map((it) => {
          const dynLink = linkedMockReqItemMap.get(it.iid);
          const link = dynLink || it.initialLinked;
          if (!link) return null;
          return {
            id: it.iid,
            initId: it.initid,
            code: it.code,
            name: it.docartname,
            version: it.docartver,
            storyId: link.storyId,
            storyCode: link.storyCode,
            storyName: link.storyName,
            latestVersion: true,
          };
        })
        .filter(Boolean);
      return sendJson(res, 200, {
        items,
        pageNum: 1,
        pageSize: 100,
        totalItems: items.length,
        totalPages: items.length > 0 ? 1 : 0,
      });
    }

    if (req.method === 'GET' && pathname === '/asd/api/story/reqItem/query') {
      return sendJson(res, 200, getFixture('asd_story_reqItem_query.json'));
    }

    if (req.method === 'GET' && /^\/asd\/api\/requirement\/([^/]+)\/story\/paged$/u.test(pathname)) {
      const m = /^\/asd\/api\/requirement\/([^/]+)\/story\/paged$/u.exec(pathname);
      const id = decodeURIComponent(m[1]);
      if (!id || id === 'NOPE') {
        return sendJson(res, 400, { path: pathname, error: 'Common Exception', message: '数据不存在', status: 400 });
      }
      const payload = getFixture('asd_requirement_stories_paged.json');
      const createdList = createdMockStoriesByReq.get(id) || [];
      if (emptyScenario && payload.data) {
        payload.data.items = [];
      } else if (createdList.length > 0) {
        if (Array.isArray(payload.data?.items)) {
          payload.data.items = [...clone(createdList), ...payload.data.items];
          payload.data.totalItems = payload.data.items.length;
        } else if (Array.isArray(payload.items)) {
          payload.items = [...clone(createdList), ...payload.items];
          payload.totalItems = payload.items.length;
        }
      }
      return sendJson(res, 200, payload);
    }

    if (req.method === 'GET' && /^\/asd\/api\/requirement\/([^/]+)\/attachment$/u.test(pathname)) {
      const m = /^\/asd\/api\/requirement\/([^/]+)\/attachment$/u.exec(pathname);
      const detail = resolveRequirementDetail(m[1]);
      if (!detail) {
        return sendJson(res, 400, { path: pathname, error: 'Common Exception', message: '数据不存在', status: 400 });
      }
      if (emptyScenario) {
        return sendJson(res, 200, []);
      }
      const list = getFixture('asd_requirement_attachments.json');
      if (Array.isArray(list)) {
        for (const item of list) {
          if (item && typeof item === 'object') {
            item.requirementId = detail.id;
          }
        }
      }
      return sendJson(res, 200, list);
    }

    if (req.method === 'GET' && /^\/asd\/api\/requirement\/([^/]+)\/attachment\/download$/u.test(pathname)) {
      const m = /^\/asd\/api\/requirement\/([^/]+)\/attachment\/download$/u.exec(pathname);
      const attachmentId = decodeURIComponent(m[1]);
      if (attachmentId === 'OVERSIZE' || req.headers['x-mock-oversize'] === '1') {
        const big = Buffer.alloc(128 * 1024, 0x41);
        return sendBinary(res, 200, big, {
          'content-type': 'application/octet-stream',
          'content-disposition': 'attachment;filename=oversize.bin',
        });
      }
      const list = getFixture('asd_requirement_attachments.json');
      const matched = Array.isArray(list) ? list.find((item) => item.id === attachmentId) : null;
      if (!matched) {
        return sendJson(res, 400, { error: 'Common Exception', message: '附件不存在', status: 400 });
      }
      const encodedName = encodeURIComponent(matched.fileName);
      if (matched.fileName.toLowerCase().endsWith('.doc')) {
        const docBuf = buildMinimalOle2DocBuffer({
          title: '一、历史方案说明与业务规则基线',
          paragraphs: [
            '1.1 核心背景与现状约束',
            '本附件为老旧 Word 97-2003 (.doc) 历史方案归档，记录既有日终批处理与业务状态变更的核心约束。',
            '1.2 关键业务规则与边界',
            '业务状态变更前须校验当前阶段检查点与审批结论，挂起状态需记录原因并支持运营手动恢复；失败重试上限默认 3 次且支持按环境配置。',
            '指标项\x07默认策略\x07说明\x07\x07报表导出历史回溯\x0790天（可配）\x07同步导出上限 5 万行\x07\x07告警推送重试\x073次固定间隔\x07失败落审计表\x07\x07',
          ],
        });
        return sendBinary(res, 200, docBuf, {
          'content-type': 'application/msword;charset=UTF-8',
          'content-disposition': `attachment;filename=${encodedName}`,
        });
      }
      const docxBuf = buildMinimalDocxBuffer({
        title: matched.fileName,
        headings: [
          { level: 1, text: '接口字段补充说明' },
          { level: 2, text: '请求与响应口径' },
        ],
        paragraphs: [
          '1、日终报表导出规则：支持按部门、日期区间（最长回溯 90 天）与指标类型导出 CSV/Excel 报表；单次超过 5 万行自动转异步任务并发送站内下载通知。',
          '2、异常预警规则：支持针对每个核心指标配置固定阈值与浮动比率双轨规则，浮动比率允许范围 0.1%~100%，同一指标同一生效日仅允许存在一条有效规则。',
          '3、推送与审计留痕：命中阈值后向责任人推送站内信与邮件，重跑按「指标+告警日」去重；全部导出、阈值变更与告警触达写入审计日志。',
        ],
      });
      return sendBinary(res, 200, docxBuf, {
        'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'content-disposition': `attachment;filename=${encodedName}`,
      });
    }

    // --- Domain: dev（研发域故事下挂系统变更、变更详情/简要与模式字典） ---
    if (req.method === 'GET' && /^\/asd\/api\/story\/([^/]+)\/systemChange\/list$/u.test(pathname)) {
      const m = /^\/asd\/api\/story\/([^/]+)\/systemChange\/list$/u.exec(pathname);
      const storyId = decodeURIComponent(m[1]).trim();
      if (!storyId || storyId === 'NOPE') {
        return sendJson(res, 400, { path: pathname, error: 'Common Exception', message: '数据不存在', status: 400 });
      }
      if (emptyScenario) {
        return sendJson(res, 200, getFixture('dev/change_by_story_empty.json'));
      }
      const multi = getFixture('dev/change_by_story_multi.json');
      if (Array.isArray(multi) && multi.length > 0 && multi[0]?.parentId === storyId) {
        return sendJson(res, 200, multi);
      }
      const single = getFixture('dev/change_by_story_single.json');
      if (Array.isArray(single) && single.length > 0 && single[0]?.parentId === storyId) {
        return sendJson(res, 200, single);
      }
      const allChanges = [
        ...(getFixture('dev/change_list_page1.json')?.items ?? []),
        ...(getFixture('dev/change_list_page2.json')?.items ?? []),
      ];
      const matched = allChanges.filter((item) => item && item.parentId === storyId);
      if (matched.length > 0) {
        return sendJson(res, 200, matched);
      }
      return sendJson(res, 200, getFixture('dev/change_by_story_empty.json'));
    }

    if (req.method === 'GET' && /^\/asd\/api\/systemChange\/one\/([^/]+)$/u.test(pathname)) {
      const m = /^\/asd\/api\/systemChange\/one\/([^/]+)$/u.exec(pathname);
      const id = decodeURIComponent(m[1]).trim();
      if (!id || id === 'NOPE') {
        return sendJson(res, 400, { path: pathname, error: 'Common Exception', message: '数据不存在', status: 400 });
      }
      const detail = getFixture('dev/systemChange_detail.json');
      if (id !== detail.id) {
        detail.id = id;
      }
      return sendJson(res, 200, detail);
    }

    if (req.method === 'GET' && /^\/asd\/api\/systemChange\/code\/([^/]+)\/brief$/u.test(pathname)) {
      const m = /^\/asd\/api\/systemChange\/code\/([^/]+)\/brief$/u.exec(pathname);
      const code = decodeURIComponent(m[1]).trim();
      if (!code || code === 'NOPE') {
        return sendJson(res, 400, { path: pathname, error: 'Common Exception', message: '数据不存在', status: 400 });
      }
      const brief = getFixture('dev/systemChange_brief.json');
      if (code !== brief.code) {
        brief.code = code;
      }
      return sendJson(res, 200, brief);
    }

    if (req.method === 'GET' && pathname === '/asd/api/systemChange/mode/all') {
      return sendJson(res, 200, getFixture('dev/systemChange_mode_all.json'));
    }

    // --- Domain: phase2 reserved（项目 / 测试 / 交付 / 洞察四域待采契约路由占位） ---
    return sendJson(res, 404, { error: 'Not Found', path: pathname });
  };

  const handleRmpRequest = async (req, res, url, emptyScenario) => {
    const { pathname, searchParams } = url;

    if (req.method === 'GET' && pathname === '/rdp/vpgatway/vrmprovider/rms/api/sso') {
      const ssoToken = searchParams.get('token');
      if (!isValidRawToken(ssoToken)) {
        return sendEmpty(res, 401);
      }
      const tk = `tk-${randomBytes(12).toString('hex')}`;
      tkStore.set(tk, { expiresAt: Date.now() + TK_TTL_MS });
      const uInfoPayload = Buffer.from(
        JSON.stringify({
          userid: '9000000001',
          username: '000001',
          nickName: '示例用户000001',
          departmentId: 'DEPT-MOCK-01',
          departmentName: '示例部门1',
          userCode: 'USER-MOCK-001',
          extraInfo: { userid: null, username: null, userCode: null, departmentId: null, departmentName: null },
        }),
        'utf8',
      ).toString('base64');
      return sendEmpty(res, 302, {
        location: '/rdp/vpgatway/home',
        'set-cookie': [
          `_tk=${tk}; Path=/; HttpOnly`,
          `_u_info=${uInfoPayload}; Path=/`,
        ],
      });
    }

    if (req.method === 'GET' && pathname === '/rdp/vpgatway/vrmprovider/rms/api/viewDocContent') {
      const docId = searchParams.get('docId') || searchParams.get('unitId') || 'DOC-MOCK-1001';
      return sendEmpty(res, 302, {
        location: `/rdp/#/sso_login?_tk=mock-tk-preview&href=docContent&docId=${encodeURIComponent(docId)}`,
      });
    }

    // OA → RDP 审批状态回调（无鉴权，propose=1002235 / finished=1002236 / invalid=1002234）
    if (req.method === 'POST' && pathname === '/__mock/reset-oa') {
      await readBody(req);
      oaRaiseState.clear();
      return sendJson(res, 200, { ok: true, resetCount: 'all', message: 'All mock OA raise states reset to 1002234 (OA未提出)' });
    }

    if (req.method === 'POST' && pathname === '/rdp/vpgatway/vrmprovider/rms/api/syncOAReqStatus') {
      const body = parseJsonSafe(await readBody(req)) ?? {};
      const phase = String(body.phase ?? '').trim();
      const phaseMap = { propose: 1002235, finished: 1002236, invalid: 1002234 };
      const nextState = phaseMap[phase];
      const docIds = String(body.docIds ?? '')
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean);
      if (!nextState || docIds.length === 0) {
        return sendJson(res, 200, { infocode: 'VP400001', msg: '无效的 phase 或 docIds', data: false, status: 400 });
      }
      for (const id of docIds) {
        oaRaiseState.set(id, nextState);
      }
      return sendJson(res, 200, {
        timestamp: '2026-12-23 10:00:00',
        infocode: 'VP000000',
        msg: null,
        data: { updated: docIds.length, phase, stateCode: nextState },
        status: 200,
      });
    }

    if (pathname.startsWith('/rdp/vpgatway/aiprovider/')) {
      if (req.method === 'POST' && pathname === '/rdp/vpgatway/aiprovider/api/llm/search') {
        if (req.headers['x-mock-rag-auth'] === 'required') {
          const auth = String(req.headers.authorization ?? '');
          if (!auth.startsWith('Bearer ') || auth.slice(7).trim() === '') {
            return sendJson(res, 401, { status: 401, error: 'Unauthorized', message: 'Token required', path: pathname });
          }
        }
        const rawBody = await readBody(req);
        const body = parseJsonSafe(rawBody);
        const q = body && typeof body.search === 'string' ? body.search.trim() : '';
        if (emptyScenario || !q || q.includes('NOMATCH')) {
          return sendEmpty(res, 200);
        }
        const hits = getFixture('rdp_kb_search_hit.json');
        const prepared = hits.map((item) => ({ ...item, query: q }));
        const shape = String(req.headers['x-mock-rag-shape'] ?? 'single').trim();
        let payload;
        if (shape === 'array') payload = prepared;
        else if (shape === 'wrapped') payload = { data: prepared };
        else payload = prepared[0];
        // 将 18 位测试 ID 字符串还原成裸大整数，真测 JS 大整数防精度丢失能力
        const text = JSON.stringify(payload).replace(/"(900719925474099\d{3})"/gu, '$1');
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'content-length': String(Buffer.byteLength(text)),
        });
        return res.end(text);
      }
      return sendJson(res, 404, {
        timestamp: '2026-12-07T03:56:10.411+00:00',
        status: 404,
        error: 'Not Found',
        path: pathname.slice('/rdp/vpgatway/aiprovider'.length) || pathname,
      });
    }

    if (req.method === 'POST' && pathname === '/ekb/api/openapi/ai/v1/vector/search') {
      if (req.headers['x-mock-ekb-auth'] === 'required') {
        const auth = String(req.headers.authorization ?? '');
        if (!auth.startsWith('Bearer ') || auth.slice(7).trim() === '') {
          return sendJson(res, 401, { status: 401, error: 'Unauthorized', message: 'Token required', path: pathname });
        }
      }
      const rawBody = await readBody(req);
      const body = parseJsonSafe(rawBody) ?? {};
      const ipPort = String(body.ipPort ?? '').trim();
      if (!ipPort) {
        return sendJson(res, 200, { code: '0', msg: 'ip不存在。' });
      }
      const appId = String(body.appId ?? '').trim();
      if (!appId || appId === 'WRONG') {
        return sendJson(res, 200, { code: '0', msg: `AppId不存在 ：【${appId}】。` });
      }
      const tenantId = String(body.tenantId ?? '').trim();
      if (!/^\d{6,30}$/u.test(tenantId)) {
        return sendJson(res, 200, { code: '0', msg: 'tenantId参数格式错误。' });
      }
      const rawKbList = Array.isArray(body.knowledgeIdList)
        ? body.knowledgeIdList
        : (Array.isArray(body.knowledgeList) ? body.knowledgeList : []);
      const validMockKbScopes = new Map([
        ['782631951489780631', 'requirement'],
        ['700000000000000101', 'requirement'],
        ['794513712233657097', 'architecture'],
        ['700000000000000102', 'architecture'],
      ]);
      const kbIds = rawKbList.map((id) => String(id ?? '').trim()).filter(Boolean);
      if (kbIds.length === 0 || kbIds.some((id) => !validMockKbScopes.has(id))) {
        return sendJson(res, 200, { code: '99', msg: '知识库不存在。' });
      }
      const requestedScopes = new Set(kbIds.map((id) => validMockKbScopes.get(id)));

      const q = typeof body.query === 'string' ? body.query.trim() : '';
      const rawHits = getFixture('ekb_direct_search_hit.json');
      const scopedHits = rawHits.filter((item) => requestedScopes.has(item.kbScope));
      const lowOnly = emptyScenario || !q || q.includes('NOMATCH') || req.headers['x-mock-ekb-empty'] === '1';
      const selected = lowOnly
        ? scopedHits.filter((item) => Number(item?.score?.value ?? 1) < 0.05)
        : scopedHits;
      const cleaned = selected.map((item) => {
        const { kbScope: _ks, knowledgeId: _ki, ...rest } = item;
        return { ...rest, query: q || item.query };
      });
      const text = JSON.stringify({ code: '1', msg: '', data: cleaned }).replace(/"(900719925474099\d{3})"/gu, '$1');
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'content-length': String(Buffer.byteLength(text)),
      });
      return res.end(text);
    }

    if (pathname.startsWith('/ekb/')) {
      return sendJson(res, 404, { error: 'Not Found', path: pathname });
    }

    if (!isValidTkBearer(req.headers.authorization)) {
      return sendEmpty(res, 401);
    }

    if (req.method === 'POST' && pathname === '/rdp/vpgatway/vrmprovider/vrm/doc/listPage') {
      const ctype = String(req.headers['content-type'] ?? '').toLowerCase();
      const raw = await readBody(req);
      const payload = getFixture('rdp_vrm_doc_listPage.json');
      const baseRows = (Array.isArray(payload.data?.resultList) ? payload.data.resultList : []).map(applyDocPublishOverlay);
      const allRows = [...uploadedDocs, ...getExtraOaDocs().map(applyDocPublishOverlay), ...baseRows];

      if (emptyScenario) {
        return sendJson(res, 200, {
          ...payload,
          data: { currentPage: 1, numPerPage: 10, totalPages: 0, totalRows: 0, resultList: [] },
        });
      }

      // 对齐实测行为：仅 application/x-www-form-urlencoded 表单参数生效；JSON body 会被后端静默忽略并返回全量
      const isForm = ctype.includes('application/x-www-form-urlencoded');
      const form = isForm ? new URLSearchParams(raw) : new URLSearchParams();
      const currentPage = Math.max(1, Number.parseInt(form.get('currentPage') || '1', 10) || 1);
      const numPerPage = Math.max(1, Number.parseInt(form.get('numPerPage') || '10', 10) || 10);

      let filtered = [...allRows];
      const rawCondition = form.get('condition');
      if (isForm && rawCondition && rawCondition.trim() !== '') {
        const conds = parseJsonSafe(rawCondition);
        if (!Array.isArray(conds)) {
          return sendJson(res, 200, {
            timestamp: '2026-12-23 09:00:00',
            infocode: 'VP302503',
            msg: 'condition 参数格式错误',
            data: null,
            status: 500,
          });
        }
        for (const item of conds) {
          if (!item || typeof item !== 'object') continue;
          if (item.expression !== undefined && item.expression !== null && String(item.expression).trim() !== '') {
            return sendJson(res, 200, {
              timestamp: '2026-12-23 09:00:00',
              infocode: 'VP302503',
              msg: '执行数据库操作出错',
              data: null,
              status: 500,
            });
          }
          const fieldName = String(item.field_name ?? '').trim();
          const fieldValue = String(item.field_value ?? '');
          if (fieldName === 'inamerole') {
            // 严格只认 19 位 RDP userid（inamerolevpval）；传工号或姓名均返回 0 条
            filtered = filtered.filter((row) => String(row.inamerolevpval ?? '') === fieldValue);
          } else if (fieldName === 'sname') {
            const terms = fieldValue.split(/\s+/u).filter(Boolean);
            if (fieldValue !== '' && terms.length === 0) {
              // 纯空白不 trim，字面匹配
              filtered = filtered.filter((row) => String(row.sname ?? '').includes(fieldValue));
            } else if (terms.length > 0) {
              // 多词 OR 字面模糊匹配（不把 % / _ 当 SQL 通配符）
              filtered = filtered.filter((row) => {
                const nameLower = String(row.sname ?? '').toLowerCase();
                return terms.some((term) => nameLower.includes(term.toLowerCase()));
              });
            }
          } else if (fieldName === 'idoc_id') {
            filtered = filtered.filter((row) => String(row.idoc_id ?? '') === fieldValue);
          } else if (fieldName === 'inamerolevpval') {
            // 实测后端不认 vpval 列名作为 condition 字段，返回空
            filtered = [];
          }
        }
      }

      const totalRows = filtered.length;
      const totalPages = totalRows > 0 ? Math.ceil(totalRows / numPerPage) : 0;
      const start = (currentPage - 1) * numPerPage;
      const pageRows = filtered.slice(start, start + numPerPage);
      return sendJson(res, 200, {
        ...payload,
        data: {
          currentPage,
          numPerPage,
          totalPages,
          totalRows,
          resultList: pageRows,
        },
      });
    }

    if (req.method === 'POST' && pathname === '/rdp/vpgatway/vrmprovider/rms/api/listReqDoc') {
      const body = parseJsonSafe(await readBody(req)) ?? {};
      const userId = String(body.userId ?? '').trim();
      if (!userId) {
        return sendJson(res, 200, {
          timestamp: '2026-12-23 10:00:00',
          infocode: 'VP400001',
          msg: '缺少 userId 参数',
          data: [],
          status: 400,
        });
      }
      if (emptyScenario) {
        return sendJson(res, 200, {
          timestamp: '2026-12-23 10:00:00',
          infocode: 'VP000000',
          msg: null,
          data: [],
          status: 200,
        });
      }
      const listAll = Boolean(body.listAll);
      const payload = getFixture('rdp_vrm_doc_listPage.json');
      const baseRows = (Array.isArray(payload.data?.resultList) ? payload.data.resultList : []).map(applyDocPublishOverlay);
      const allRows = [...uploadedDocs, ...getExtraOaDocs().map(applyDocPublishOverlay), ...baseRows];
      const candidates = allRows
        .filter((row) => {
          const docId = String(row.idoc_id ?? '').trim();
          if (!docId) return false;
          const isPublished = String(row.scurrenttaskname ?? '').trim() === '已发版';
          if (!isPublished) return false;
          if (!listAll && String(row.inamerolevpval ?? '').trim() !== '9000000001') return false;
          const raiseState = oaRaiseState.get(docId) ?? 1002234;
          return raiseState === 1002234;
        })
        .map((row) => ({
          ver: String(row.slast_pub_version || row.sdoc_version || '0.1.0'),
          docName: String(row.sname ?? ''),
          code: String(row.scode ?? ''),
          iid: String(row.iid ?? ''),
          docId: String(row.idoc_id ?? ''),
          unitid: String(row.idoc_id ?? ''),
        }));
      return sendJson(res, 200, {
        timestamp: '2026-12-23 10:00:00',
        infocode: 'VP000000',
        msg: null,
        data: candidates,
        status: 200,
      });
    }

    if (req.method === 'POST' && pathname === '/rdp/vpgatway/vrmprovider/vrm/business/createBusinessTask') {
      const raw = await readBody(req);
      const fields = parseMultipartFormFields(raw, req.headers['content-type']);
      if (!fields || !fields.sparam) {
        return sendJson(res, 200, {
          timestamp: '2026-12-23 10:00:00',
          infocode: 'VP400002',
          msg: 'createBusinessTask 必须通过 multipart/form-data 传入 sparam 字段',
          data: null,
          status: 400,
        });
      }
      const sparam = parseJsonSafe(fields.sparam);
      if (
        !sparam
        || typeof sparam !== 'object'
        || !String(sparam.sbussinessname ?? '').trim()
        || !String(sparam.rbrproposerperson ?? '').trim()
        || !String(sparam.tbr_assign_time ?? '').trim()
        || !String(sparam.sdemandbackground ?? '').trim()
        || !String(sparam.sdescription ?? '').trim()
        || !Object.prototype.hasOwnProperty.call(sparam, 'sfileinifo')
      ) {
        return sendJson(res, 200, {
          timestamp: '2026-12-23 10:00:00',
          infocode: 'VP400003',
          msg: 'sparam 缺少必填字段或拼写不符（需含 sbussinessname/rbrproposerperson/tbr_assign_time/sdemandbackground/sdescription/sfileinifo）',
          data: null,
          status: 400,
        });
      }
      oaBusReqSeq += 1;
      const busReqId = String(oaBusReqSeq);
      const sname = String(sparam.sbussinessname).trim();
      oaBusinessTasks.set(busReqId, { iid: busReqId, sname, sparam, docIds: [] });
      return sendJson(res, 200, {
        timestamp: '2026-12-23 10:00:00',
        infocode: 'VP000000',
        msg: null,
        redirectUrl: null,
        data: { iid: busReqId, sname },
        status: 200,
        requestTraceId: `mock-trace-${busReqId}`,
      });
    }

    if (req.method === 'POST' && pathname === '/rdp/vpgatway/vrmprovider/rms/dataSync/demandSynchronization') {
      const raw = await readBody(req);
      const fields = parseMultipartFormFields(raw, req.headers['content-type']);
      if (!fields || !fields.busReqId || !fields.filesStr) {
        return sendJson(res, 200, {
          timestamp: '2026-12-23 10:00:00',
          infocode: 'VP400004',
          msg: 'demandSynchronization 必须通过 multipart/form-data 传入 busReqId 与 filesStr',
          data: { flag: false },
          status: 400,
        });
      }
      const busReqId = String(fields.busReqId).trim();
      const task = oaBusinessTasks.get(busReqId);
      if (!task) {
        return sendJson(res, 200, {
          timestamp: '2026-12-23 10:00:00',
          infocode: 'VP400404',
          msg: `未找到业务需求单 busReqId=${busReqId}`,
          data: { flag: false },
          status: 404,
        });
      }
      const files = parseJsonSafe(fields.filesStr);
      if (!Array.isArray(files) || files.length === 0 || files.some((f) => !f || !String(f.docid ?? '').trim())) {
        return sendJson(res, 200, {
          timestamp: '2026-12-23 10:00:00',
          infocode: 'VP400005',
          msg: 'filesStr 必须为非空 JSON 数组且每项包含 docid',
          data: { flag: false },
          status: 400,
        });
      }
      if (req.headers['x-mock-oa-fail'] === '1') {
        return sendJson(res, 200, {
          timestamp: '2026-12-23 10:00:00',
          infocode: 'VP500001',
          msg: 'OA 下游模拟推送失败',
          data: { flag: false },
          status: 500,
        });
      }
      const docIds = files.map((f) => String(f.docid).trim());
      task.docIds = docIds;
      for (const id of docIds) {
        oaRaiseState.set(id, 1002235);
      }
      return sendJson(res, 200, {
        timestamp: '2026-12-23 10:00:00',
        infocode: 'VP000000',
        msg: null,
        redirectUrl: null,
        data: { flag: true },
        status: 200,
        requestTraceId: `mock-sync-${busReqId}`,
      });
    }

    if (req.method === 'GET' && pathname === '/rdp/vpgatway/vrmprovider/vrm/documentfolder/getFolderTreeData') {
      const payload = getFixture('rdp_folder_tree.json');
      return sendJson(res, 200, payload);
    }

    if (req.method === 'POST' && pathname === '/rdp/vpgatway/vrmprovider/vrm/doc/getUploadFileSize') {
      const ctype = String(req.headers['content-type'] ?? '').toLowerCase();
      const raw = await readBody(req);
      if (!ctype.includes('application/x-www-form-urlencoded')) {
        return sendJson(res, 500, {
          timestamp: '2026-12-24 09:00:00',
          infocode: 'VP300500',
          msg: 'getUploadFileSize 仅接受 application/x-www-form-urlencoded 表单参数',
          data: null,
          status: 500,
        });
      }
      const form = new URLSearchParams(raw);
      const code = String(form.get('code') ?? '').trim();
      const sizeByCode = {
        file_size: '100',
        annex_file_size: '50',
        excel_file_size: '20',
      };
      if (!sizeByCode[code]) {
        return sendJson(res, 500, {
          timestamp: '2026-12-24 09:00:00',
          infocode: 'VP303001',
          msg: `缺少系统参数配置: ${code}`,
          data: null,
          status: 500,
        });
      }
      return sendJson(res, 200, {
        timestamp: '2026-12-24 09:00:00',
        infocode: 'VP000000',
        msg: null,
        redirectUrl: null,
        data: sizeByCode[code],
        status: 200,
        requestTraceId: 'RDPRMS261224000000000002',
      });
    }

    if (req.method === 'POST' && pathname === '/rdp/vpgatway/vrmprovider/vrm/upload') {
      const rawBuf = await readBodyBuffer(req, 110 * 1024 * 1024);
      const parsed = parseMultipartParts(rawBuf, req.headers['content-type']);
      const uploaded = parsed?.files?.file;
      if (!uploaded || !uploaded.buffer || uploaded.buffer.length === 0) {
        return sendJson(res, 500, {
          timestamp: '2026-12-24 09:00:00',
          infocode: 'VP203',
          msg: '上传文件为空或缺少 file 字段',
          data: null,
          status: 500,
        });
      }
      const fileName = String(uploaded.fileName || parsed?.fields?.name || 'document.docx').trim();
      const extMatch = /\.([a-z0-9]+)$/iu.exec(fileName);
      const ext = extMatch ? extMatch[1].toLowerCase() : '';
      const allowed = new Set([
        'doc', 'docx', 'wps', 'xls', 'xlsx', 'pdf', 'png', 'jpg',
        'gif', 'bmp', 'jpeg', 'txt', 'pptx', 'ppt', 'zip', 'rar', 'tar',
      ]);
      if (!allowed.has(ext)) {
        return sendJson(res, 500, {
          timestamp: '2026-12-24 09:00:00',
          infocode: 'VP203',
          msg: '上传的文件不是指定类型的文档，请确认后在上传！',
          data: null,
          status: 500,
        });
      }
      uploadFileSeq += 1;
      const fileid = `20261224/${uploadFileSeq}`;
      uploadedFiles.set(fileid, {
        fileid,
        filename: fileName,
        size: uploaded.buffer.length,
        ext,
      });
      return sendJson(res, 200, {
        timestamp: '2026-12-24 09:00:00',
        infocode: 'VP000000',
        msg: null,
        redirectUrl: null,
        data: {
          options: { delete: true, download: true, preview: true, edit: true, update: true },
          fileid,
          filename: fileName,
          size: uploaded.buffer.length,
          createtime: '2026-12-24 09:00:00',
          creator: '000001',
          iid: String(uploadFileSeq),
          fileextension: ext,
          viewurl: `/rdp/vpgatway/vrmprovider/file/view?fileId=${encodeURIComponent(fileid)}`,
        },
        status: 200,
        requestTraceId: `RDPRMS${uploadFileSeq}`,
      });
    }

    if (req.method === 'POST' && pathname === '/rdp/vpgatway/vrmprovider/vrm/doc/saveDoc') {
      const rawBuf = await readBodyBuffer(req, MAX_BODY_BYTES);
      const parsed = parseMultipartParts(rawBuf, req.headers['content-type']);
      if (!parsed || !parsed.fields?.sparam) {
        return sendJson(res, 500, {
          timestamp: '2026-12-24 09:00:00',
          infocode: 'VP203',
          msg: 'saveDoc 必须通过 multipart/form-data 传入 sparam、entityid 与 viewcode',
          data: null,
          status: 500,
        });
      }
      const sparam = parseJsonSafe(parsed.fields.sparam);
      const fileId = String(sparam?.screaterequirementcp?.file ?? sparam?.file ?? '').trim();
      const fileLabel = String(sparam?.screaterequirementcp?.file_label ?? sparam?.file_label ?? '').trim();
      if (!fileId) {
        return sendJson(res, 500, {
          timestamp: '2026-12-24 09:00:00',
          infocode: 'VP203',
          msg: '需求文档创建【file】参数丢失',
          data: null,
          status: 500,
        });
      }
      const stored = uploadedFiles.get(fileId);
      const effectiveFileName = fileLabel || stored?.filename || '未命名文档.docx';
      if (effectiveFileName.includes('REVISE_ERR')) {
        return sendJson(res, 500, {
          timestamp: '2026-12-24 09:00:00',
          infocode: 'VP203',
          msg: '您选择的文档存在修订模式，请修改后上传!',
          data: null,
          status: 500,
        });
      }
      if (effectiveFileName.includes('INVALID_WORD')) {
        return sendJson(res, 500, {
          timestamp: '2026-12-24 09:00:00',
          infocode: 'VP203',
          msg: `文档${effectiveFileName}是非法word文档，请选择正确的文档上传!`,
          data: null,
          status: 500,
        });
      }
      const extMatch = /\.([a-z0-9]+)$/iu.exec(effectiveFileName);
      const ext = extMatch ? extMatch[1].toLowerCase() : (stored?.ext || 'docx');
      if (!['doc', 'docx', 'wps'].includes(ext)) {
        return sendJson(res, 500, {
          timestamp: '2026-12-24 09:00:00',
          infocode: 'VP203',
          msg: '上传的文件不是指定类型的文档，请确认后在上传',
          data: null,
          status: 500,
        });
      }
      savedDocSeq += 1;
      const docId = `ID-MOCK-UP-${savedDocSeq}`;
      const iid = `ID-MOCK-ITEM-${savedDocSeq}`;
      const docName = String(sparam?.sname ?? '').trim() || effectiveFileName.replace(/\.[^.]+$/u, '');
      const folderId = String(sparam?.rfolder ?? '').trim() || '0';
      uploadedDocs.unshift({
        idoc_id: docId,
        iid,
        scode: `DOC-MOCK-UP-${savedDocSeq}`,
        sname: docName,
        sdoc_version: '0.0.1',
        slast_pub_version: '',
        idoc_type: '业务需求说明书',
        idoc_typevpval: String(sparam?.idoc_type ?? '1'),
        inamerole: '示例用户000001',
        inamerolevpval: '9000000001',
        currentHandlerUser: '示例用户000001',
        idepartmentid: '示例部门1',
        idepartmentidvpval: 'DEPT-MOCK-01',
        scurrenttaskname: '编写中',
        _writingtask: null,
        dcreatordate: '2026-12-24',
        dmodified: '2026-12-24',
        rfolder: folderId,
        ai_doc_flag: sparam?.ai_doc_flag ?? null,
        row_id: 0,
      });
      return sendJson(res, 200, {
        timestamp: '2026-12-24 09:00:00',
        infocode: 'VP000000',
        msg: null,
        redirectUrl: null,
        data: {
          iid,
          docId,
          ai_doc_flag: sparam?.ai_doc_flag ?? null,
          rfolder: folderId,
        },
        status: 200,
        requestTraceId: `RDPRMS${savedDocSeq}`,
      });
    }

    if (
      (req.method === 'POST' || req.method === 'GET')
      && (pathname === '/rdp/vpgatway/vrmprovider/vrm/doc/listVer'
        || pathname === '/rdp/vpgatway/vrmprovider/vrm/doc/getDocVer')
    ) {
      let docId = String(searchParams.get('docId') ?? '').trim();
      if (!docId && req.method === 'POST') {
        const raw = await readBody(req);
        const ctype = String(req.headers['content-type'] ?? '').toLowerCase();
        if (ctype.includes('application/json')) {
          docId = String((parseJsonSafe(raw) ?? {}).docId ?? '').trim();
        } else {
          docId = String(new URLSearchParams(raw).get('docId') ?? '').trim();
        }
      }
      if (!docId) {
        return sendJson(res, 400, { status: 400, infocode: 'VP400001', msg: 'listVer missing docId' });
      }
      const listPayload = getFixture('rdp_vrm_doc_listPage.json');
      const baseRows = (Array.isArray(listPayload.data?.resultList) ? listPayload.data.resultList : []).map(applyDocPublishOverlay);
      const docRow = [...uploadedDocs, ...baseRows].find((r) => String(r.idoc_id) === docId) ?? null;
      const rows = docVersionsStore.has(docId)
        ? docVersionsStore.get(docId)
        : buildSeedVersionRows(docRow);
      return sendJson(res, 200, {
        timestamp: '2026-12-24 14:30:00',
        infocode: 'VP000000',
        msg: null,
        data: {
          resultList: emptyScenario ? [] : rows,
        },
        status: 200,
      });
    }

    if (
      (req.method === 'POST' || req.method === 'GET')
      && pathname === '/rdp/vpgatway/vrmprovider/vrm/doc/getDraftVerInfo'
    ) {
      let docId = String(searchParams.get('docId') ?? '').trim();
      if (!docId && req.method === 'POST') {
        const raw = await readBody(req);
        const ctype = String(req.headers['content-type'] ?? '').toLowerCase();
        if (ctype.includes('application/json')) {
          docId = String((parseJsonSafe(raw) ?? {}).docId ?? '').trim();
        } else {
          docId = String(new URLSearchParams(raw).get('docId') ?? '').trim();
        }
      }
      if (!docId) {
        return sendJson(res, 400, { status: 400, infocode: 'VP400001', msg: 'getDraftVerInfo missing docId' });
      }
      const listPayload = getFixture('rdp_vrm_doc_listPage.json');
      const baseRows = (Array.isArray(listPayload.data?.resultList) ? listPayload.data.resultList : []).map(applyDocPublishOverlay);
      const docRow = [...uploadedDocs, ...baseRows].find((r) => String(r.idoc_id) === docId) ?? null;
      return sendJson(res, 200, {
        timestamp: '2026-12-24 14:30:00',
        infocode: 'VP000000',
        msg: null,
        data: {
          checkVer: true,
          ver: '0.0.1',
          code: 'true',
          sname: String(docRow?.inamerole ?? '示例用户000001'),
          docid: docId,
          dcreatordate: `${String(docRow?.dcreatordate ?? '2026-12-24')} 09:00`,
          icreator: '9000000001',
          docname: String(docRow?.sname ?? '示例业务需求文档'),
        },
        status: 200,
      });
    }

    if (req.method === 'POST' && pathname === '/rdp/vpgatway/vrmprovider/vrm/doc/saveVer') {
      const rawBuf = await readBodyBuffer(req, MAX_BODY_BYTES);
      const ctype = String(req.headers['content-type'] ?? '').toLowerCase();
      let fields = {};
      if (ctype.includes('multipart/form-data')) {
        fields = parseMultipartParts(rawBuf, req.headers['content-type'])?.fields ?? {};
      } else if (ctype.includes('application/x-www-form-urlencoded')) {
        const sp = new URLSearchParams(rawBuf.toString('utf8'));
        for (const [k, v] of sp.entries()) fields[k] = v;
      } else {
        fields = parseJsonSafe(rawBuf.toString('utf8')) ?? {};
      }

      const rawDocId = String(fields.docId ?? '').trim();
      const rawReqDocId = String(fields.reqDocId ?? '').trim();
      const rawVerType = String(fields.verType ?? '').trim();
      const docverdescr = String(fields.docverdescr ?? '').trim();
      const distributeTypeNum = Number(fields.distributeType ?? 4) || 4;
      const isPrecheck = String(fields.yc ?? '').trim() !== '';

      if (!rawDocId && !rawReqDocId) {
        return sendJson(res, 400, { status: 400, infocode: 'VP400001', msg: 'saveVer missing docId or reqDocId' });
      }
      if (!rawVerType) {
        return sendJson(res, 500, {
          timestamp: '2026-12-24 14:30:00',
          infocode: 'VP203_MISS_PARAMETER',
          msg: '发版类型必输!',
          data: null,
          status: 500,
        });
      }

      const listPayload = getFixture('rdp_vrm_doc_listPage.json');
      const baseRows = (Array.isArray(listPayload.data?.resultList) ? listPayload.data.resultList : []).map(applyDocPublishOverlay);
      const uploadedMatch = uploadedDocs.find(
        (d) => (rawDocId && String(d.idoc_id) === rawDocId) || (rawReqDocId && String(d.iid) === rawReqDocId),
      );
      const baseMatch = uploadedMatch
        ? null
        : baseRows.find(
          (d) => (rawDocId && String(d.idoc_id) === rawDocId) || (rawReqDocId && String(d.iid) === rawReqDocId),
        );
      const targetDoc = uploadedMatch ?? baseMatch ?? null;
      const resolvedDocId = rawDocId || String(targetDoc?.idoc_id ?? '').trim() || rawReqDocId;
      const docName = String(targetDoc?.sname ?? '示例业务需求文档').trim();

      const faultMode = String(req.headers['x-mock-savever-error'] ?? '').trim().toUpperCase();
      if (faultMode === 'LOCKED' || docName.includes('LOCKED_ERR')) {
        return sendJson(res, 500, {
          timestamp: '2026-12-24 14:30:00',
          infocode: 'VP200010',
          msg: '存在文档锁,解锁后手动发版!',
          data: null,
          status: 500,
        });
      }
      if (faultMode === 'CHANGE_TASK' || docName.includes('CHANGE_TASK_ERR')) {
        return sendJson(res, 500, {
          timestamp: '2026-12-24 14:30:00',
          infocode: 'VP200010',
          msg: '存在未完成的变更任务',
          data: null,
          status: 500,
        });
      }
      if (faultMode === 'TASK_NOT_COMPLETE' || docName.includes('TASK_PENDING_ERR')) {
        return sendJson(res, 500, {
          timestamp: '2026-12-24 14:30:00',
          infocode: 'VP203_TASK_NOT_COMPLETE',
          msg: '请等待编制任务完成后进行发版。',
          data: null,
          status: 500,
        });
      }
      if (faultMode === 'CREATING') {
        return sendJson(res, 500, {
          timestamp: '2026-12-24 14:30:00',
          infocode: 'VP203_WORD_CREATE_VERSION',
          msg: '文档正在生成版本,请稍候...',
          data: null,
          status: 500,
        });
      }

      // yc 预检分支：仅执行前置校验不生成新版本
      if (isPrecheck) {
        return sendJson(res, 200, {
          timestamp: '2026-12-24 14:30:00',
          infocode: 'VP000000',
          msg: null,
          data: null,
          status: 200,
        });
      }

      const verTypeNum = Number(rawVerType) || 4;
      const existingRows = docVersionsStore.has(resolvedDocId)
        ? [...docVersionsStore.get(resolvedDocId)]
        : buildSeedVersionRows(targetDoc);
      const prevPubVer = existingRows[0]?.docver || String(targetDoc?.slast_pub_version ?? '').trim();
      const nextVer = bumpRdpDocVersion(prevPubVer, verTypeNum);

      docVerSeq += 1;
      const verDocId = `VDOC-MOCK-${docVerSeq}`;
      const docVerId = `VER-MOCK-${docVerSeq}`;
      const nowStamp = '20261224143000000';
      const newVersionRow = {
        docver: nextVer,
        docverid: docVerId,
        docid: verDocId,
        docidcode: resolvedDocId,
        distributetype: distributeTypeNum,
        distributeType: distributeTypeNum === 3 ? '发布基线' : '发布版本',
        distributeDes: '【新增】：0个条目\n【修改】：0个条目\n【删除】：0个条目',
        docvername: `${docName}-${nextVer}`,
        docverdescr,
        filestate: 0,
        busoutlinesum: 1.0,
        addcount: 0,
        updatecount: 0,
        deletecount: 0,
        nowhseartcount: 0,
        relflag: 1,
        atchurl: null,
        ssheet_unit_id: null,
        filesize: '45.20KB',
        creuserid: '9000000001',
        creusername: '示例用户000001',
        lastmodifyuserid: '9000000001',
        lastmodifyusername: '示例用户000001',
        credttm: nowStamp,
        lastmodifytime: nowStamp,
        row_id: 1,
      };
      const updatedRows = [newVersionRow, ...existingRows].map((row, i) => ({ ...row, row_id: i + 1 }));
      docVersionsStore.set(resolvedDocId, updatedRows);

      if (uploadedMatch) {
        uploadedMatch.sdoc_version = nextVer;
        uploadedMatch.slast_pub_version = nextVer;
        uploadedMatch.scurrenttaskname = '已发版';
      } else if (baseMatch) {
        docPublishOverlay.set(resolvedDocId, {
          sdoc_version: nextVer,
          slast_pub_version: nextVer,
          scurrenttaskname: '已发版',
        });
      }

      return sendJson(res, 200, {
        timestamp: '2026-12-24 14:30:00',
        infocode: 'VP000000',
        msg: null,
        data: {
          Ver_docId: verDocId,
          slast_pub_version: nextVer,
          doc_id_code: resolvedDocId,
        },
        status: 200,
      });
    }

    if (req.method === 'POST' && pathname === '/rdp/vpgatway/vrmprovider/rms/newService/listPageByDocVer') {
      const raw = await readBody(req);
      const ctype = String(req.headers['content-type'] ?? '').toLowerCase();
      let params;
      if (ctype.includes('application/json') && raw.trim() !== '') {
        const j = parseJsonSafe(raw) ?? {};
        params = new URLSearchParams(Object.entries(j).map(([k, v]) => [k, String(v ?? '')]));
      } else {
        params = new URLSearchParams(raw);
      }
      const payload = getFixture('rdp_kb_listPageByDocVer.json');
      if (emptyScenario && payload.data) {
        payload.data.resultList = [];
        payload.data.totalRows = 0;
        return sendJson(res, 200, payload);
      }
      let list = Array.isArray(payload.data?.resultList) ? payload.data.resultList : [];
      const kbStatusCode = params.get('knowledgeBaseStatus');
      if (kbStatusCode !== null && kbStatusCode !== '') {
        const expectedLabel = KB_STATUS_BY_CODE[kbStatusCode];
        list = expectedLabel ? list.filter((it) => it.status === expectedLabel) : [];
      }
      const docName = (params.get('docName') ?? '').trim().toLowerCase();
      if (docName !== '') {
        list = list.filter((it) => String(it.sfilename ?? '').toLowerCase().includes(docName));
      }
      const docType = (params.get('docType') ?? '').trim();
      if (docType !== '') {
        list = list.filter((it) => String(it.idoc_type ?? '') === docType);
      }
      payload.data.resultList = list;
      payload.data.totalRows = list.length;
      return sendJson(res, 200, payload);
    }

    if (req.method === 'POST' && pathname === '/rdp/vpgatway/vrmprovider/api/all/pageData') {
      await readBody(req);
      const entityid = String(searchParams.get('entityid') ?? '');
      if (entityid === '137') {
        const payload = getFixture('rdp_template_137_list.json');
        if (emptyScenario && payload.data) {
          payload.data.resultList = [];
          payload.data.totalRows = 0;
        }
        return sendJson(res, 200, payload);
      }
      return sendJson(res, 200, { timestamp: '2026-12-07 10:35:00', infocode: 'VP000000', data: { resultList: [], totalRows: 0 }, status: 200 });
    }

    if (req.method === 'GET' && pathname === '/rdp/vpgatway/vrmprovider/rms/api/downloadDoc') {
      const docId = String(searchParams.get('docId') ?? '').trim();
      if (!docId) {
        return sendJson(res, 400, { status: 400, infocode: 'VP400004', msg: 'Missing docId' });
      }
      if (docId === 'NOPE') {
        return sendJson(res, 404, { status: 404, error: 'Not Found', path: pathname });
      }
      const buf = buildSampleDocxForDocId(docId);
      return sendBinary(res, 200, buf, {
        'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'content-disposition': `attachment;filename=${encodeURIComponent(`${docId}.docx`)}`,
      });
    }

    if (req.method === 'POST' && pathname === '/rdp/vpgatway/vrmprovider/rms/api/listAllTodoTask') {
      const body = parseJsonSafe(await readBody(req)) ?? {};
      const payload = getFixture('rmp_listAllTodoTask.json');
      const currentPage = Math.max(1, Number(body.currentPage ?? 1) || 1);
      const numPerPage = Math.min(50, Math.max(1, Number(body.numPerPage ?? 10) || 10));
      const all = emptyScenario ? [] : (Array.isArray(payload.data?.resultList) ? payload.data.resultList : []);
      const totalRows = all.length;
      const totalPages = totalRows === 0 ? 0 : Math.ceil(totalRows / numPerPage);
      const start = (currentPage - 1) * numPerPage;
      const pageItems = all.slice(start, start + numPerPage);
      payload.data = {
        ...(payload.data ?? {}),
        numPerPage,
        totalRows,
        totalPages,
        currentPage,
        startIndex: start,
        lastIndex: start + pageItems.length,
        resultList: pageItems,
      };
      return sendJson(res, 200, payload);
    }

    if (
      req.method === 'POST' &&
      (pathname === '/rdp/vpgatway/vrmprovider/rms/api/listAllVerDoc' ||
        pathname === '/rdp/vpgatway/vrmprovider/rms/api/listAllNewVerDoc')
    ) {
      const body = parseJsonSafe(await readBody(req));
      if (body === null) return sendJson(res, 400, { status: 400, infocode: 'VP400001', msg: 'Invalid JSON body' });
      const file =
        pathname.endsWith('listAllNewVerDoc') ? 'rmp_listAllNewVerDoc.json' : 'rmp_listAllVerDoc.json';
      const payload = getFixture(file);
      const q = String(body.quickSearch ?? '').trim().toLowerCase();
      if (emptyScenario && payload.data) {
        payload.data.resultList = [];
        payload.data.totalRows = 0;
      } else if (q !== '' && Array.isArray(payload.data?.resultList)) {
        payload.data.resultList = payload.data.resultList.filter(
          (doc) =>
            String(doc.docname ?? '').toLowerCase().includes(q) ||
            String(doc.code ?? '').toLowerCase().includes(q),
        );
        payload.data.totalRows = payload.data.resultList.length;
      }
      return sendJson(res, 200, payload);
    }

    if (req.method === 'POST' && pathname === '/rdp/vpgatway/vrmprovider/rms/api/listRelDocByReqCode') {
      await readBody(req);
      return sendJson(res, 200, getFixture('rmp_listRelDocByReqCode.json'));
    }

    if (req.method === 'POST' && pathname === '/rdp/vpgatway/vrmprovider/rms/api/listAllVerArts') {
      const body = parseJsonSafe(await readBody(req)) || {};
      const reqCode = String(body.reqCode ?? '').trim();
      const currentPage = Number(body.currentPage ?? 1) || 1;
      const numPerPage = Number(body.numPerPage ?? 10) || 10;
      const quickSearch = String(body.quickSearch ?? '').trim().toLowerCase();
      if (emptyScenario || reqCode !== 'REQ-MOCK-1009') {
        return sendJson(res, 200, {
          infocode: 'VP000000',
          status: 200,
          data: { currentPage, numPerPage, totalPages: 0, totalRows: 0, resultList: [] },
        });
      }
      const filtered = quickSearch
        ? MOCK_REQ_ITEMS_1009.filter((it) => it.docartname.toLowerCase().includes(quickSearch) || it.code.toLowerCase().includes(quickSearch))
        : MOCK_REQ_ITEMS_1009;
      const totalPages = Math.max(1, Math.ceil(filtered.length / numPerPage));
      if (currentPage > totalPages) {
        // 仿真真实 RDP 越界页返回 500 VP300500
        return sendJson(res, 500, {
          infocode: 'VP300500',
          status: 500,
          msg: '服务端调用异常，请与系统管理员联系！',
          data: null,
        });
      }
      const slice = filtered.slice((currentPage - 1) * numPerPage, currentPage * numPerPage);
      return sendJson(res, 200, {
        infocode: 'VP000000',
        status: 200,
        data: {
          currentPage,
          numPerPage,
          totalPages,
          totalRows: filtered.length,
          resultList: slice.map((it) => ({
            code: it.code,
            docartname: it.docartname,
            docartver: it.docartver,
            docver: it.docver,
            iid: it.iid,
            initid: it.initid,
            docname: it.docname,
          })),
        },
      });
    }

    if (
      req.method === 'POST' &&
      (pathname === '/rdp/vpgatway/vrmprovider/vrm/docArt/getOutlineTree' ||
        pathname === '/rdp/vpgatway/vrmprovider/vrm/docArt/selectArtInfo')
    ) {
      const ctype = String(req.headers['content-type'] ?? '').toLowerCase();
      const raw = await readBody(req);
      if (!ctype.includes('application/x-www-form-urlencoded')) {
        return sendJson(res, 400, {
          status: 400,
          infocode: 'VP400002',
          msg: 'Must send application/x-www-form-urlencoded form body, not JSON',
        });
      }
      const form = new URLSearchParams(raw);
      const requestedDocId = String(form.get('docId') ?? '').trim();
      if (!requestedDocId) {
        return sendJson(res, 400, { status: 400, infocode: 'VP400003', msg: 'Missing required form field docId' });
      }
      if (!emptyScenario && EXTRA_OA_DOC_CONTENT[requestedDocId]) {
        const docMeta = EXTRA_OA_MOCK_DOCS.find((d) => d.idoc_id === requestedDocId);
        const sections = EXTRA_OA_DOC_CONTENT[requestedDocId];
        return sendJson(res, 200, {
          timestamp: '2026-12-25 10:00:00',
          infocode: 'VP000000',
          msg: null,
          redirectUrl: null,
          status: 200,
          data: sections.map((sec, idx) => ({
            scode: `ART-${requestedDocId}-${idx + 1}`,
            doc_name: docMeta?.sname || requestedDocId,
            parent_id: requestedDocId,
            sname: sec.title,
            idoc_id: sec.iid,
            disp_indx: (idx + 1) * 10,
            doc_outline_id: `${sec.iid}0`,
            sys_name: '核心业务系统',
            sbus_version: docMeta?.sdoc_version || '0.1.1',
            row_id: idx,
            bus_flag: '1',
          })),
        });
      }
      const payload = getFixture('rmp_getOutlineTree.json');
      if (emptyScenario) payload.data = [];
      return sendJson(res, 200, payload);
    }

    if (req.method === 'GET' && pathname === '/rdp/vpgatway/vrmprovider/vrm/docArt/getTabContent') {
      const payload = getFixture('rmp_getTabContent.json');
      const iid = searchParams.get('iid') ?? '';
      const matchedReqItem = MOCK_REQ_ITEMS_1009.find((it) => it.iid === iid);
      if (matchedReqItem && payload.data) {
        payload.data.iid = matchedReqItem.iid;
        payload.data.sname = matchedReqItem.docartname;
        payload.data.sbus_version = matchedReqItem.docartver;
        payload.data.html = matchedReqItem.html;
        return sendJson(res, 200, payload);
      }
      const matchedExtra = Object.values(EXTRA_OA_DOC_CONTENT)
        .flat()
        .find((sec) => sec.iid === iid);
      if (matchedExtra && payload.data) {
        payload.data.html = matchedExtra.html;
        return sendJson(res, 200, payload);
      }
      if ((searchParams.get('emptyContent') === '1' || iid === '90002003') && payload.data) {
        payload.data.html = '<p class="nodata"></p>';
      } else if (iid === '90002002' && payload.data) {
        payload.data.html =
          '<p>示例需求正文（1.2 异常预警规则与通知渠道）：系统按日终数据核对指标差异，发现异常触发告警。待澄清口径：差异预警阈值（固定阈值/浮动比率）、多渠道推送组合（站内信/邮件/即时消息）及重跑去重策略。</p>';
      }
      return sendJson(res, 200, payload);
    }

    // --- Domain: dev（研发域故事下挂系统变更、变更详情/简要与模式字典） ---
    if (req.method === 'GET' && /^\/asd\/api\/story\/([^/]+)\/systemChange\/list$/u.test(pathname)) {
      const m = /^\/asd\/api\/story\/([^/]+)\/systemChange\/list$/u.exec(pathname);
      const storyId = decodeURIComponent(m[1]).trim();
      if (!storyId || storyId === 'NOPE') {
        return sendJson(res, 400, { path: pathname, error: 'Common Exception', message: '数据不存在', status: 400 });
      }
      if (emptyScenario) {
        return sendJson(res, 200, getFixture('dev/change_by_story_empty.json'));
      }
      const multi = getFixture('dev/change_by_story_multi.json');
      if (Array.isArray(multi) && multi.length > 0 && multi[0]?.parentId === storyId) {
        return sendJson(res, 200, multi);
      }
      const single = getFixture('dev/change_by_story_single.json');
      if (Array.isArray(single) && single.length > 0 && single[0]?.parentId === storyId) {
        return sendJson(res, 200, single);
      }
      const allChanges = [
        ...(getFixture('dev/change_list_page1.json')?.items ?? []),
        ...(getFixture('dev/change_list_page2.json')?.items ?? []),
      ];
      const matched = allChanges.filter((item) => item && item.parentId === storyId);
      if (matched.length > 0) {
        return sendJson(res, 200, matched);
      }
      return sendJson(res, 200, getFixture('dev/change_by_story_empty.json'));
    }

    if (req.method === 'GET' && /^\/asd\/api\/systemChange\/one\/([^/]+)$/u.test(pathname)) {
      const m = /^\/asd\/api\/systemChange\/one\/([^/]+)$/u.exec(pathname);
      const id = decodeURIComponent(m[1]).trim();
      if (!id || id === 'NOPE') {
        return sendJson(res, 400, { path: pathname, error: 'Common Exception', message: '数据不存在', status: 400 });
      }
      const detail = getFixture('dev/systemChange_detail.json');
      if (id !== detail.id) {
        detail.id = id;
      }
      return sendJson(res, 200, detail);
    }

    if (req.method === 'GET' && /^\/asd\/api\/systemChange\/code\/([^/]+)\/brief$/u.test(pathname)) {
      const m = /^\/asd\/api\/systemChange\/code\/([^/]+)\/brief$/u.exec(pathname);
      const code = decodeURIComponent(m[1]).trim();
      if (!code || code === 'NOPE') {
        return sendJson(res, 400, { path: pathname, error: 'Common Exception', message: '数据不存在', status: 400 });
      }
      const brief = getFixture('dev/systemChange_brief.json');
      if (code !== brief.code) {
        brief.code = code;
      }
      return sendJson(res, 200, brief);
    }

    if (req.method === 'GET' && pathname === '/asd/api/systemChange/mode/all') {
      return sendJson(res, 200, getFixture('dev/systemChange_mode_all.json'));
    }

    // --- Domain: phase2 reserved（项目 / 测试 / 交付 / 洞察四域待采契约路由占位） ---
    return sendJson(res, 404, { error: 'Not Found', path: pathname });
  };

  const handlePortalPage = (req, res, url) => {
    const { pathname, searchParams } = url;
    if (req.method !== 'GET') return false;

    if (pathname === '/dop/asd/requirement' || pathname.startsWith('/dop/requirement/')) {
      const rawId = pathname === '/dop/asd/requirement'
        ? (searchParams.get('id') || '')
        : safeDecodeParam(pathname.slice('/dop/requirement/'.length));
      const reqOne = resolveRequirementDetail(rawId) ?? getFixture('requirement_one.json');
      const displayId = rawId || reqOne.id;
      const html = renderPortalPage({
        title: `${reqOne.no} · ${reqOne.name}`,
        badge: `${reqOne.stage?.name ?? '实施中'} / ${reqOne.state?.name ?? '正常'}`,
        rows: [
          ['需求 ID / 编号', `${displayId} / ${reqOne.no}`],
          ['需求经理', reqOne.manager?.name ?? '--'],
          ['业务负责人', reqOne.businessOwner?.name ?? '--'],
          ['计划上线时间', reqOne.onlineDate ?? '--'],
          ['关联文档', (reqOne.reqDocs ?? []).map((d) => `${d.docName} (v${d.docVer})`).join('、') || '--'],
        ],
        bodyHtml: `<strong>业务背景</strong>${reqOne.backGround ?? ''}<strong>需求描述</strong>${reqOne.description ?? ''}`,
      });
      sendHtml(res, 200, html);
      return true;
    }

    if (
      pathname === '/dop/asd/storyDetail'
      || pathname === '/dop/asd/assisStoryDetail'
      || pathname.startsWith('/dop/story/')
    ) {
      const st = getFixture('story_one.json');
      const isAssist = pathname === '/dop/asd/assisStoryDetail';
      const rawId = (pathname === '/dop/asd/storyDetail' || isAssist)
        ? (searchParams.get('id') || st.code)
        : decodeURIComponent(pathname.slice('/dop/story/'.length) || st.code);
      const html = renderPortalPage({
        title: `${st.code} · ${st.summary}`,
        badge: isAssist ? `辅办 · ${st.state?.name ?? '开发中'}` : (st.state?.name ?? '开发中'),
        rows: [
          ['故事标识', `${rawId} / ${st.code}`],
          ['所属需求', `${st.requirement?.no ?? '--'} · ${st.requirement?.name ?? '--'}`],
          ['经办人 / 业务负责', `${st.assignee?.name ?? '--'} / ${st.businessOwner?.name ?? '--'}`],
          ['计划上线时间', st.planOnlineDate ?? '--'],
          ['关联系统变更', (st.systemChanges ?? []).map((c) => `${c.code}（${c.systemName}）`).join('、') || '暂无'],
        ],
        bodyHtml: `<strong>故事描述</strong>${st.description ?? ''}`,
      });
      sendHtml(res, 200, html);
      return true;
    }

    if (pathname === '/dop/asd/systemChange') {
      const chg = getFixture('dev/systemChange_detail.json');
      const rawId = searchParams.get('id') || chg.id;
      const html = renderPortalPage({
        title: `${chg.code} · ${chg.summary}`,
        badge: chg.state?.name ?? '开发中',
        rows: [
          ['变更标识', `${rawId} / ${chg.code}`],
          ['变更模式', chg.mode?.name ?? '--'],
          ['经办人 / 负责人', `${chg.assignee?.name ?? '--'} / ${chg.manager?.name ?? '--'}`],
          ['所属故事 ID', chg.parentId ?? '--'],
        ],
        bodyHtml: `<strong>变更描述</strong>${chg.description ?? ''}`,
      });
      sendHtml(res, 200, html);
      return true;
    }

    if (pathname.startsWith('/rdp/doc/') || pathname.startsWith('/rmp/doc/') || pathname === '/rdp/') {
      const docs = getFixture('rmp_listAllVerDoc.json');
      const outline = getFixture('rmp_getOutlineTree.json');
      const content = getFixture('rmp_getTabContent.json');
      const docId = searchParams.get('docId')
        || decodeURIComponent(pathname.replace(/^\/(?:rmp|rdp)\/doc\//u, ''))
        || docs?.data?.resultList?.[0]?.docid;
      const matched = (docs?.data?.resultList ?? []).find((d) => String(d.docid) === docId || String(d.code) === docId)
        ?? docs?.data?.resultList?.[0];
      const outlineHtml = (outline?.data ?? [])
        .map((n) => `<li><strong>${escapeHtml(n.scode)}</strong> ${escapeHtml(n.sname)}</li>`)
        .join('');
      const html = renderPortalPage({
        title: `RMP 文档 · ${matched?.docname ?? docId}`,
        badge: `${matched?.docver ?? '1.0.0'} · ${matched?.docstatus ?? '已发版'}`,
        rows: [
          ['文档编号 / ID', `${matched?.code ?? '--'} / ${docId}`],
          ['作者 / 部门', `${matched?.username ?? '--'} / ${matched?.deptname ?? '--'}`],
        ],
        bodyHtml: `<strong>大纲目录</strong><ul>${outlineHtml}</ul><strong>正文摘录</strong>${content?.data?.html ?? ''}`,
      });
      sendHtml(res, 200, html);
      return true;
    }

    if (pathname === '/backstage/workflow/serviceApply/applyCopyView' || pathname.startsWith('/odo/itsm/')) {
      const itsm = getFixture('odo_itsm_list.json');
      const id = searchParams.get('wjbiid') || decodeURIComponent(pathname.replace(/^\/odo\/itsm\//u, ''));
      const item = itsm?.data?.results?.[0] ?? {};
      const html = renderPortalPage({
        title: `ITSM 工单 · ${item.BUSINESS_ID || id || '工单详情'}`,
        badge: item.USERTASK_NAME ?? '受理中',
        rows: [
          ['WJBIID / 编号', `${id || item.WJBIID || '--'} / ${item.BUSINESS_ID || '--'}`],
          ['工单标题', item.title ?? '--'],
          ['类型 / 受理人', `${item.typeName ?? '--'} / ${item.CURRENT_ACCEPTANCEMAN_NAME ?? '--'}`],
          ['分派时间', item.ASSIGN_TIME ?? '--'],
        ],
      });
      sendHtml(res, 200, html);
      return true;
    }

    if (pathname === '/' || pathname === '/dop/asd/dashboard' || pathname === '/dop/todo') {
      const html = renderPortalPage({
        title: 'DOP 平台 · 全局工作台中心示意页',
        badge: '仪表盘与待办汇聚',
        rows: [
          ['路由确认', pathname],
          ['说明', '外网挡板示意页：内网环境将直接打开企业DOP 平台对应页面'],
        ],
      });
      sendHtml(res, 200, html);
      return true;
    }

    if (
      pathname === '/dop/asd/listmode'
      || pathname === '/dop/asd/relManage'
      || pathname === '/dop/asd/story'
      || pathname === '/dop/asd/projectManage'
    ) {
      const html = renderPortalPage({
        title: `DOP 平台 · 进展板列表筛选示意页 (${pathname})`,
        badge: '筛选列表路由',
        rows: [
          ['路由确认', `${pathname}${url.search}`],
          ['说明', '外网挡板示意页：对应进展板点击后的筛选列表页面'],
        ],
      });
      sendHtml(res, 200, html);
      return true;
    }

    return false;
  };

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', `http://${host}:${port}`);

      if (req.method === 'GET' && url.pathname === '/__mock/health') {
        return sendJson(res, 200, {
          ok: true,
          service: 'mock-dop-server',
          fixtures: fixtures.size,
        });
      }

      const fault = String(req.headers['x-mock-fault'] ?? '').trim();
      if (fault === '401') return sendEmpty(res, 401);
      if (fault === '403') return dopForbidden(res, fixtures, req, url.pathname);
      if (fault === '429') return sendJson(res, 429, { status: 429, error: 'Too Many Requests' }, { 'retry-after': '2' });
      if (fault === '503') return sendJson(res, 503, { status: 503, error: 'Service Unavailable' });
      if (fault.startsWith('delay:')) {
        const ms = Math.min(MAX_FAULT_DELAY_MS, Math.max(0, Number(fault.slice(6)) || 0));
        if (ms > 0) await new Promise((r) => setTimeout(r, ms));
      }

      const emptyScenario = req.headers['x-mock-scenario'] === 'empty';

      if (req.method === 'GET' && url.pathname === '/aic/api/workbench/doc-brand-profile') {
        let orgShortName = '示例企业';
        let techDeptName = '示例部门1';
        let uiLabels = {
          workbenchTitle: 'DOP 工作台',
          dopPlatformName: 'DOP',
          rdpPlatformName: 'RDP',
        };
        const rawOverride = String(req.headers['x-mock-brand-labels'] ?? '').trim();
        if (rawOverride) {
          try {
            const parsed = JSON.parse(rawOverride);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              if (typeof parsed.orgShortName === 'string' && parsed.orgShortName.trim()) {
                orgShortName = parsed.orgShortName.trim();
              }
              if (typeof parsed.techDeptName === 'string' && parsed.techDeptName.trim()) {
                techDeptName = parsed.techDeptName.trim();
              }
              const labelSource = parsed.uiLabels && typeof parsed.uiLabels === 'object' ? parsed.uiLabels : parsed;
              uiLabels = {
                workbenchTitle: typeof labelSource.workbenchTitle === 'string' && labelSource.workbenchTitle.trim()
                  ? labelSource.workbenchTitle.trim()
                  : uiLabels.workbenchTitle,
                dopPlatformName: typeof labelSource.dopPlatformName === 'string' && labelSource.dopPlatformName.trim()
                  ? labelSource.dopPlatformName.trim()
                  : uiLabels.dopPlatformName,
                rdpPlatformName: typeof labelSource.rdpPlatformName === 'string' && labelSource.rdpPlatformName.trim()
                  ? labelSource.rdpPlatformName.trim()
                  : uiLabels.rdpPlatformName,
              };
            }
          } catch {
            // 忽略非法测试头
          }
        }
        return sendJson(res, 200, {
          code: 200,
          total: 0,
          message: 'success',
          data: {
            profileVersion: 'mock-2026-12-09',
            orgName: orgShortName,
            orgShortName,
            techDeptName,
            uiLabels,
            logo: {
              mimeType: 'image/png',
              pngBase64: MOCK_BRAND_LOGO.pngBase64,
              sha256: MOCK_BRAND_LOGO.sha256,
              widthPx: 204,
              heightPx: 48,
              extentCx: 1943100,
              extentCy: 457200,
              svg: null,
            },
            ...(req.headers['x-mock-no-editor-key'] === '1'
              ? {}
              : {
                rdpEditor: {
                  ridAesKey: '0123456789ABCDEF',
                },
              }),
            templates: {
              'business-req-v1.6': {
                fileNamePrefix: orgShortName,
                coverTitlePattern: '{orgShortName}_{subject}_业务需求说明书V1.6',
                coverHeaderTitlePattern: '{orgShortName}{subject}',
                coverDocTypeLabel: '业务需求说明书V1.6',
                textOverrides: {
                  techDeptPlaceholder: techDeptName,
                },
              },
              'business-req-initiation-v1.6': {
                fileNamePrefix: orgShortName,
                coverTitlePattern: '{orgShortName}_{subject}_业务需求方案V1.6',
                coverHeaderTitlePattern: '{orgShortName}{subject}',
                coverDocTypeLabel: '业务需求方案V1.6',
                textOverrides: {},
              },
            },
          },
        });
      }

      if (isDopDomain(url.pathname)) return await handleDopRequest(req, res, url, emptyScenario);
      if (isRmpDomain(url.pathname)) return await handleRmpRequest(req, res, url, emptyScenario);
      if (handlePortalPage(req, res, url)) return undefined;

      return sendJson(res, 404, { error: 'Not Found', path: url.pathname });
    } catch (error) {
      return sendJson(res, 500, { error: 'Mock Server Internal Error', detail: String(error?.message ?? error) });
    }
  });

  // 仿真 RDP Engine.IO v3 + Socket.IO v2 (/doc) 文档解析 WebSocket 协议
  const sendWsTextFrame = (socket, text) => {
    if (socket.destroyed) return;
    const payload = Buffer.from(String(text), 'utf8');
    let header;
    if (payload.length < 126) {
      header = Buffer.from([0x81, payload.length]);
    } else if (payload.length < 65536) {
      header = Buffer.allocUnsafe(4);
      header[0] = 0x81;
      header[1] = 126;
      header.writeUInt16BE(payload.length, 2);
    } else {
      header = Buffer.allocUnsafe(10);
      header[0] = 0x81;
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(payload.length), 2);
    }
    socket.write(Buffer.concat([header, payload]));
  };

  server.on('upgrade', (req, socket) => {
    try {
      const url = new URL(req.url ?? '/', `http://${host}:${port}`);
      if (!url.pathname.startsWith('/rdp/socket.io')) {
        socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
        socket.destroy();
        return;
      }
      const tk = String(url.searchParams.get('token') ?? '').trim();
      if (!tk || !tkStore.has(tk)) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
      const wsKey = String(req.headers['sec-websocket-key'] ?? '');
      if (!wsKey) {
        socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
        socket.destroy();
        return;
      }
      const acceptKey = createHash('sha1')
        .update(`${wsKey}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest('base64');
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n'
        + 'Upgrade: websocket\r\n'
        + 'Connection: Upgrade\r\n'
        + `Sec-WebSocket-Accept: ${acceptKey}\r\n\r\n`,
      );

      sendWsTextFrame(socket, `0${JSON.stringify({ sid: randomBytes(8).toString('hex'), upgrades: [], pingInterval: 25000, pingTimeout: 60000 })}`);
      sendWsTextFrame(socket, '40');

      let buf = Buffer.alloc(0);
      socket.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        while (buf.length >= 2) {
          const opcode = buf[0] & 0x0f;
          const masked = (buf[1] & 0x80) !== 0;
          let len = buf[1] & 0x7f;
          let offset = 2;
          if (len === 126) {
            if (buf.length < 4) return;
            len = buf.readUInt16BE(2);
            offset = 4;
          } else if (len === 127) {
            if (buf.length < 10) return;
            len = Number(buf.readBigUInt64BE(2));
            offset = 10;
          }
          const maskLen = masked ? 4 : 0;
          if (buf.length < offset + maskLen + len) return;
          const maskKey = masked ? buf.subarray(offset, offset + 4) : null;
          const raw = Buffer.from(buf.subarray(offset + maskLen, offset + maskLen + len));
          if (maskKey) {
            for (let i = 0; i < raw.length; i += 1) raw[i] ^= maskKey[i % 4];
          }
          buf = buf.subarray(offset + maskLen + len);

          if (opcode === 0x08) {
            socket.end();
            return;
          }
          if (opcode !== 0x01) continue;
          const msg = raw.toString('utf8');
          if (msg === '2') {
            sendWsTextFrame(socket, '3');
          } else if (msg === '40/doc' || msg === '40/doc,') {
            sendWsTextFrame(socket, '40/doc,');
          } else if (msg.startsWith('42/doc,0[')) {
            sendWsTextFrame(socket, '43/doc,0["VP000000","ok","0"]');
          } else if (msg.startsWith('42/doc,[')) {
            sendWsTextFrame(socket, '42/doc,["doc process start","VP000000","开始解析业务需求文档"]');
            setTimeout(() => sendWsTextFrame(socket, '42/doc,["doc process percent","VP000000",30]'), 25);
            setTimeout(() => sendWsTextFrame(socket, '42/doc,["doc process percent","VP000000",75]'), 55);
            setTimeout(() => {
              sendWsTextFrame(socket, '42/doc,["doc process percent","VP000000",100]');
              sendWsTextFrame(socket, '42/doc,["doc process end","VP000000","文档解析完成"]');
            }, 90);
          }
        }
      });
    } catch {
      try { socket.destroy(); } catch { /* ignore */ }
    }
  });

  return { server, fixtures, tkStore, host, port };
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const port = Number(process.env.MOCK_DOP_PORT ?? DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('MOCK_DOP_PORT 必须是 0–65535 的整数');
  }
  const extraTokens = (process.env.MOCK_DOP_TOKEN ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const { server, fixtures } = createMockDopServer({
    port,
    validTokens: extraTokens.length > 0 ? extraTokens : DEFAULT_TOKENS,
    acceptAtPrefix: process.env.MOCK_DOP_ACCEPT_AT_PREFIX === '1',
  });
  server.listen(port, '127.0.0.1', () => {
    const addr = server.address();
    console.log(`mock-dop-server listening on http://127.0.0.1:${addr.port} (fixtures=${fixtures.size})`);
  });
}
