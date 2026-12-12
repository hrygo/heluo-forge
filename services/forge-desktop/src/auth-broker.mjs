import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, mkdirSync, unlinkSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname } from 'node:path';

const MAX_BODY_BYTES = 64 * 1024;

function constantTimeTokenMatch(expected, actual) {
  if (typeof expected !== 'string' || expected === '' || typeof actual !== 'string' || actual === '') {
    return false;
  }
  const a = createHash('sha256').update(expected).digest();
  const b = createHash('sha256').update(actual).digest();
  return timingSafeEqual(a, b);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Payload too large'), { status: 413, code: 'PAYLOAD_TOO_LARGE' }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw.trim() === '' ? {} : JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error('Invalid JSON'), { status: 400, code: 'INVALID_JSON' }));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

function mapFailureStatus(code) {
  switch (code) {
    case 'AUTH_INTERACTIVE_REQUIRED':
      return 409;
    case 'AUTH_CANCELLED':
      return 499;
    case 'AUTH_TIMEOUT':
      return 504;
    case 'AUTH_NETWORK_UNREACHABLE':
    case 'AUTH_SUSPENDED':
      return 503;
    default:
      return 502;
  }
}

/**
 * Local AuthBroker server bridging the Coremail backend to `coremail-login.mjs`.
 * Prefers Unix Domain Socket (`0600`) on POSIX or Named Pipe on Windows,
 * falling back to `127.0.0.1` loopback HTTP with strict `Host` validation.
 */
function normalizeTransport(transport) {
  if (transport === undefined || transport === null || transport === '') {
    return process.platform === 'win32' ? 'named-pipe' : 'uds';
  }
  if (transport === 'uds') return 'uds';
  if (transport === 'pipe' || transport === 'named-pipe') return 'named-pipe';
  if (transport === 'loopback' || transport === 'loopback-http') return 'loopback-http';
  throw Object.assign(new TypeError(`Unsupported AuthBroker transport: ${String(transport)}`), {
    code: 'INVALID_AUTH_BROKER_TRANSPORT',
  });
}

export function createAuthBroker({
  brokerToken = randomBytes(32).toString('hex'),
  socketPath = null,
  pipeName = null,
  transport = process.platform === 'win32' ? 'named-pipe' : 'uds',
  coremailLogin,
  getRuntimeConfig = () => ({}),
  isSuspended = () => false,
  onEvent = () => {},
  createServerFn = createServer,
  log = null,
} = {}) {
  const requestedTransport = normalizeTransport(transport);
  let server = null;
  let boundAddress = null;
  let boundTransport = null;

  async function handleRequest(req, res) {
    if (req.method !== 'POST' || req.url !== '/internal/coremail-auth') {
      sendJson(res, 404, { ok: false, code: 'NOT_FOUND' });
      return;
    }

    if (boundTransport === 'loopback-http' && boundAddress && typeof boundAddress === 'object') {
      const expectedHost = `127.0.0.1:${boundAddress.port}`;
      if (req.headers.host !== expectedHost) {
        sendJson(res, 403, { ok: false, code: 'HOST_MISMATCH' });
        return;
      }
    }

    const tokenHeader = req.headers['x-coremail-auth-broker-token'];
    if (!constantTimeTokenMatch(brokerToken, Array.isArray(tokenHeader) ? tokenHeader[0] : tokenHeader)) {
      sendJson(res, 401, { ok: false, code: 'AUTH_BROKER_UNAUTHORIZED' });
      return;
    }

    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      sendJson(res, err?.status ?? 400, { ok: false, code: err?.code ?? 'INVALID_JSON' });
      return;
    }

    const mode = body?.mode === 'interactive' ? 'interactive' : 'silent';
    const accountHint = typeof body?.accountHint === 'string' ? body.accountHint : '';
    const requestId = typeof body?.requestId === 'string' ? body.requestId : '';

    if (isSuspended()) {
      sendJson(res, 503, { ok: false, code: 'AUTH_SUSPENDED', requestId });
      return;
    }

    const runtimeCfg = getRuntimeConfig() ?? {};
    if (!runtimeCfg.coremailUrl) {
      sendJson(res, 503, { ok: false, code: 'COREMAIL_URL_UNAVAILABLE', requestId });
      return;
    }

    onEvent({ type: 'request', mode, requestId });
    const outcome = await coremailLogin.open({
      owner: runtimeCfg.owner ?? null,
      coremailUrl: runtimeCfg.coremailUrl,
      accountHash: runtimeCfg.accountHash,
      accountHint: accountHint || runtimeCfg.accountHint || '',
      mode,
      sessionKeyPresent: runtimeCfg.sessionKeyPresent !== false,
    });

    if (outcome?.ok) {
      sendJson(res, 200, {
        ok: true,
        sid: outcome.sid,
        cookieString: outcome.cookieString,
        auth: outcome.auth ?? null,
        finalUrl: outcome.finalUrl,
        ...(outcome.extractedAccount ? { extractedAccount: outcome.extractedAccount } : {}),
      });
      return;
    }

    const code = outcome?.code ?? 'AUTH_FAILED';
    sendJson(res, mapFailureStatus(code), { ok: false, code, requestId });
  }

  async function start() {
    if (server !== null) return getConnectionInfo();
    const candidateServer = createServerFn((req, res) => {
      void handleRequest(req, res).catch((err) => {
        log?.warn?.('auth-broker.request-error', { code: err?.code ?? null });
        if (!res.headersSent) {
          sendJson(res, 500, { ok: false, code: 'INTERNAL_ERROR' });
        }
      });
    });

    if (requestedTransport === 'uds' && socketPath) {
      mkdirSync(dirname(socketPath), { recursive: true, mode: 0o700 });
      try {
        unlinkSync(socketPath);
      } catch {
        // Ignore missing stale socket.
      }
      await new Promise((resolve, reject) => {
        candidateServer.once('error', reject);
        candidateServer.listen(socketPath, () => {
          candidateServer.removeListener('error', reject);
          resolve();
        });
      });
      try {
        chmodSync(socketPath, 0o600);
      } catch {
        // Ignore on platforms where chmod on sockets is unsupported.
      }
      server = candidateServer;
      boundTransport = 'uds';
      boundAddress = socketPath;
      return getConnectionInfo();
    }

    if (requestedTransport === 'named-pipe' && pipeName) {
      const fullPipe = pipeName.startsWith('\\\\.\\pipe\\') ? pipeName : `\\\\.\\pipe\\${pipeName}`;
      await new Promise((resolve, reject) => {
        candidateServer.once('error', reject);
        candidateServer.listen(fullPipe, () => {
          candidateServer.removeListener('error', reject);
          resolve();
        });
      });
      server = candidateServer;
      boundTransport = 'named-pipe';
      boundAddress = fullPipe;
      return getConnectionInfo();
    }

    await new Promise((resolve, reject) => {
      candidateServer.once('error', reject);
      candidateServer.listen(0, '127.0.0.1', () => {
        candidateServer.removeListener('error', reject);
        resolve();
      });
    });
    server = candidateServer;
    boundTransport = 'loopback-http';
    boundAddress = candidateServer.address();
    return getConnectionInfo();
  }

  function getConnectionInfo() {
    const isSocket = boundTransport === 'uds' || boundTransport === 'named-pipe';
    const isLoopback = boundTransport === 'loopback-http' && boundAddress && typeof boundAddress === 'object';
    const httpScheme = ['http', '://'].join('');
    return {
      transport: boundTransport,
      address: boundAddress,
      ...(isSocket ? { socketPath: boundAddress } : {}),
      ...(isLoopback ? { brokerUrl: `${httpScheme}127.0.0.1:${boundAddress.port}` } : {}),
      brokerToken,
    };
  }

  async function stop() {
    if (server === null) return;
    const current = server;
    server = null;
    await new Promise((resolve) => current.close(() => resolve()));
    if (boundTransport === 'uds' && typeof boundAddress === 'string') {
      try {
        unlinkSync(boundAddress);
      } catch {
        // Already removed.
      }
    }
    boundAddress = null;
    boundTransport = null;
  }

  return { start, stop, getConnectionInfo, handleRequest };
}

/**
 * Push interactively captured Coremail credentials to the backend's
 * `/api/auth/session-import` endpoint using the stdin-injected token.
 */
export async function importSessionToBackend({
  origin,
  sessionImportToken,
  payload,
  fetchFn = globalThis.fetch,
}) {
  const endpoint = new URL('/api/auth/session-import', origin);
  const verifiedAccount = typeof payload?.verifiedAccount === 'string' && payload.verifiedAccount.trim()
    ? payload.verifiedAccount.trim()
    : (typeof payload?.extractedAccount === 'string' && payload.extractedAccount.trim()
      ? payload.extractedAccount.trim()
      : undefined);
  const bodyPayload = verifiedAccount && payload?.verifiedAccount !== verifiedAccount
    ? { ...payload, verifiedAccount }
    : payload;
  const response = await fetchFn(endpoint.href, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      host: endpoint.host,
      'x-coremail-session-import-token': sessionImportToken,
    },
    body: JSON.stringify(bodyPayload),
  });
  const body = await response.json().catch(() => null);
  return { ok: response.ok, status: response.status, body };
}
