import { lookup as dnsLookup } from 'node:dns/promises';
import { readFileSync } from 'node:fs';
import { connect as netConnect } from 'node:net';
import { join, resolve } from 'node:path';

import { CLIENT_SECRET_BINDING_PATH } from './first-run.mjs';

const DETAIL_LIMIT = 200;
const DEFAULT_TIMEOUT_MS = 5000;
const MAX_DNS_WAIT_MS = 3000;
const REASON_URL = /：(https?:\/\/\S+)$/u;

const oneLine = (text) => String(text ?? '').replace(/\s+/gu, ' ').trim();

function clipDetail(text) {
  const value = oneLine(text);
  return value.length <= DETAIL_LIMIT ? value : `${value.slice(0, DETAIL_LIMIT - 1)}…`;
}

function validateHttpUrl(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  let parsed;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return null;
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) return null;
  if (parsed.username !== '' || parsed.password !== '') return null;
  return parsed;
}

function discoveryFromIssuer(issuer) {
  if (typeof issuer !== 'string' || issuer.trim() === '') return null;
  return `${issuer.trim().replace(/\/+$/u, '')}/.well-known/openid-configuration`;
}

/**
 * Determine the IAM Discovery URL to probe without ever reading the client
 * secret file itself. Prefers the employee package's `client-secret.json`
 * binding (`discoveryUrl`, or `issuer` + `/.well-known/openid-configuration`),
 * and falls back to the trailing URL in the installer's failure reason.
 *
 * @param {{directory?: string|null, reason?: string|null}} [input]
 * @returns {{url: string}|null}
 */
export function readDiagnosisTarget({ directory, reason } = {}) {
  if (typeof directory === 'string' && directory !== '') {
    try {
      const binding = JSON.parse(readFileSync(join(resolve(directory), CLIENT_SECRET_BINDING_PATH), 'utf8'));
      const candidate = typeof binding?.discoveryUrl === 'string' && binding.discoveryUrl.trim() !== ''
        ? binding.discoveryUrl
        : discoveryFromIssuer(binding?.issuer);
      if (candidate !== null) {
        const parsed = validateHttpUrl(candidate);
        return parsed === null ? null : { url: parsed.href };
      }
    } catch {
      // Missing or unreadable binding falls through to the installer's reason text.
    }
  }
  if (typeof reason === 'string' && reason !== '') {
    const match = REASON_URL.exec(reason.trim());
    if (match !== null) {
      const parsed = validateHttpUrl(match[1]);
      return parsed === null ? null : { url: parsed.href };
    }
  }
  return null;
}

function tcpProbe(host, port, { connect, timeoutMs }) {
  return new Promise((resolveProbe) => {
    let settled = false;
    let socket;
    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket?.destroy?.();
      } catch {
        // Ignore cleanup errors on already-closed sockets.
      }
      resolveProbe(outcome);
    };
    const timer = setTimeout(() => finish({ ok: false, code: 'ETIMEDOUT', detail: 'ETIMEDOUT' }), timeoutMs);
    timer.unref?.();

    try {
      socket = connect({ host, port });
    } catch (error) {
      const code = typeof error?.code === 'string' ? error.code : '';
      finish({ ok: false, code, detail: clipDetail(code || error?.message || 'CONNECT_FAILED') });
      return;
    }

    socket.setTimeout?.(timeoutMs, () => finish({ ok: false, code: 'ETIMEDOUT', detail: 'ETIMEDOUT' }));
    socket.once('connect', () => finish({ ok: true, detail: `${host}:${port}` }));
    socket.once('timeout', () => finish({ ok: false, code: 'ETIMEDOUT', detail: 'ETIMEDOUT' }));
    socket.once('error', (error) => {
      const code = typeof error?.code === 'string' ? error.code : '';
      finish({ ok: false, code, detail: clipDetail(code || error?.message || 'CONNECT_FAILED') });
    });
  });
}

function failureResult({ at, target, checks, verdict, hint }) {
  return { at, target, checks, verdict, hint };
}

/**
 * Run three sequential connectivity checks (DNS -> TCP -> HTTP Discovery)
 * against `url`, stopping at the first failed stage and marking remaining
 * stages as `skipped`.
 *
 * @param {string} url
 * @param {{lookup?: Function, connect?: Function, fetchImpl?: Function, timeoutMs?: number, now?: Function}} [options]
 * @returns {Promise<{at: string, target: string, checks: Array<{id: string, label: string, status: 'ok'|'fail'|'skipped', detail: string}>, verdict: 'ok'|'dns'|'tcp'|'http', hint: string}>}
 */
export async function probeIam(
  url,
  {
    lookup = dnsLookup,
    connect = netConnect,
    fetchImpl = globalThis.fetch,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    now = () => new Date(),
  } = {},
) {
  const parsed = validateHttpUrl(url);
  if (parsed === null) {
    throw new TypeError('probeIam requires an http(s) URL without credentials');
  }

  const stamp = now();
  const at = stamp instanceof Date && !Number.isNaN(stamp.getTime()) ? stamp.toISOString() : String(stamp);
  const target = `${parsed.origin}${parsed.pathname}`;
  const host = parsed.hostname.replace(/^\[|\]$/gu, '');
  const port = parsed.port !== '' ? Number(parsed.port) : (parsed.protocol === 'https:' ? 443 : 80);

  const checks = [
    { id: 'dns', label: '域名解析', status: 'skipped', detail: '' },
    { id: 'tcp', label: '端口连通', status: 'skipped', detail: '' },
    { id: 'http', label: 'IAM 服务响应', status: 'skipped', detail: '' },
  ];

  // 1. DNS lookup
  let dnsTimer;
  try {
    // Bound the wait independently of the OS resolver, which may finish later.
    const deadline = new Promise((_, reject) => {
      dnsTimer = setTimeout(() => reject(new Error('ETIMEDOUT')), Math.min(timeoutMs, MAX_DNS_WAIT_MS));
    });
    const addresses = await Promise.race([lookup(host, { all: true }), deadline]);
    if (!Array.isArray(addresses) || addresses.length === 0) {
      checks[0] = { id: 'dns', label: '域名解析', status: 'fail', detail: '未解析到地址' };
      return failureResult({
        at,
        target,
        checks,
        verdict: 'dns',
        hint: '本机解析不到 IAM 域名，请连接企业网络或 VPN 后重试。',
      });
    }
    checks[0] = { id: 'dns', label: '域名解析', status: 'ok', detail: `解析到 ${addresses.length} 个地址` };
  } catch (error) {
    const detail = clipDetail(error?.code || error?.message || 'DNS_FAILED');
    checks[0] = { id: 'dns', label: '域名解析', status: 'fail', detail };
    return failureResult({
      at,
      target,
      checks,
      verdict: 'dns',
      hint: '本机解析不到 IAM 域名，请连接企业网络或 VPN 后重试。',
    });
  } finally {
    clearTimeout(dnsTimer);
  }

  // 2. TCP connect
  const tcp = await tcpProbe(host, port, { connect, timeoutMs });
  if (!tcp.ok) {
    checks[1] = { id: 'tcp', label: '端口连通', status: 'fail', detail: tcp.detail };
    return failureResult({
      at,
      target,
      checks,
      verdict: 'tcp',
      hint: tcp.code === 'ECONNREFUSED'
        ? 'IAM 端口拒绝连接，服务可能未运行，请联系管理员。'
        : '网络不通，请确认企业网络、VPN 或代理已放行。',
    });
  }
  checks[1] = { id: 'tcp', label: '端口连通', status: 'ok', detail: tcp.detail };

  // 3. HTTP Discovery
  const httpHint = 'IAM 有响应但 Discovery 异常，请复制诊断信息发给管理员。';
  let response;
  try {
    response = await fetchImpl(parsed.href, {
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'error',
    });
  } catch (error) {
    const cause = error?.cause;
    const detail = clipDetail(cause?.code || error?.code || cause?.message || error?.message || 'FETCH_FAILED');
    checks[2] = { id: 'http', label: 'IAM 服务响应', status: 'fail', detail };
    return failureResult({ at, target, checks, verdict: 'http', hint: httpHint });
  }

  if (!response?.ok) {
    checks[2] = { id: 'http', label: 'IAM 服务响应', status: 'fail', detail: `HTTP ${response?.status ?? 'UNKNOWN'}` };
    return failureResult({ at, target, checks, verdict: 'http', hint: httpHint });
  }

  let doc;
  try {
    doc = await response.json();
  } catch {
    checks[2] = { id: 'http', label: 'IAM 服务响应', status: 'fail', detail: 'Discovery 返回非合法 JSON' };
    return failureResult({ at, target, checks, verdict: 'http', hint: httpHint });
  }

  if (typeof doc?.issuer !== 'string' || doc.issuer.trim() === '') {
    checks[2] = { id: 'http', label: 'IAM 服务响应', status: 'fail', detail: 'Discovery 缺少 issuer' };
    return failureResult({ at, target, checks, verdict: 'http', hint: httpHint });
  }

  checks[2] = { id: 'http', label: 'IAM 服务响应', status: 'ok', detail: `HTTP ${response.status}` };
  return {
    at,
    target,
    checks,
    verdict: 'ok',
    hint: '现在可以访问 IAM，点击「重试企业配置」继续。',
  };
}
