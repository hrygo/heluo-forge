import { lookup as dnsLookup } from 'node:dns/promises';
import { connect as netConnect } from 'node:net';

const DETAIL_LIMIT = 200;
const DEFAULT_TIMEOUT_MS = 5000;
const MAX_DNS_WAIT_MS = 3000;
const MAX_DISCOVERY_BODY_BYTES = 256 * 1024;
const REASON_URL = /^init: (?:读取 IAM Discovery 失败（.+）|IAM Discovery 返回 HTTP \d{3})：(https?:\/\/\S+)$/u;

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

/**
 * Read the target reported by the installer in its IAM_DISCOVERY_FAILED reason.
 * The caller admits that verdict only after the employee package was verified.
 *
 * @param {{reason?: string|null}} [input]
 * @returns {{url: string}|null}
 */
export function readDiagnosisTarget({ reason } = {}) {
  const match = typeof reason === 'string' ? REASON_URL.exec(reason.trim()) : null;
  const parsed = match === null ? null : validateHttpUrl(match[1]);
  return parsed === null ? null : { url: parsed.href };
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

async function readDiscoveryBody(body) {
  if (body === null) return '';
  const bytes = new Uint8Array(MAX_DISCOVERY_BODY_BYTES);
  const reader = body.getReader();
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return new TextDecoder().decode(bytes.subarray(0, size));
      if (size + value.byteLength > bytes.length) {
        void reader.cancel().catch(() => {});
        return null;
      }
      bytes.set(value, size);
      size += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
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
  const failHttp = (detail, hint = 'IAM 有响应但 Discovery 异常，请复制诊断信息发给管理员。') => {
    checks[2] = { id: 'http', label: 'IAM 服务响应', status: 'fail', detail };
    return failureResult({ at, target, checks, verdict: 'http', hint });
  };
  let signal;
  let response;
  try {
    signal = AbortSignal.timeout(timeoutMs);
    response = await fetchImpl(parsed.href, { signal, redirect: 'error' });
  } catch (error) {
    const hint = 'IAM HTTP 请求失败，请检查企业网络、代理和 TLS 证书。';
    if (signal?.aborted || error?.name === 'TimeoutError') return failHttp('Discovery 请求超时', hint);
    const cause = error?.cause;
    const detail = clipDetail(cause?.code || error?.code || cause?.message || error?.message || 'FETCH_FAILED');
    return failHttp(detail, hint);
  }

  if (!response?.ok) {
    void response?.body?.cancel().catch(() => {});
    return failHttp(`HTTP ${response?.status ?? 'UNKNOWN'}`);
  }

  let doc;
  try {
    const body = await readDiscoveryBody(response.body);
    if (body === null) return failHttp(`Discovery 响应体超过 ${MAX_DISCOVERY_BODY_BYTES / 1024} KiB`);
    doc = JSON.parse(body);
  } catch (error) {
    let detail = 'Discovery 读取响应失败';
    if (signal.aborted) detail = 'Discovery 响应超时';
    else if (error?.name === 'SyntaxError') detail = 'Discovery 返回非合法 JSON';
    return failHttp(detail);
  }

  if (typeof doc?.issuer !== 'string' || doc.issuer.trim() === '') {
    return failHttp('Discovery 缺少 issuer');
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
