import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, closeSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';

export const INSTANCE_LOCK_FILENAME = 'instance.lock';
export const INSTANCE_METADATA_FILENAME = 'instance-lock.json';
export const CONTROL_FOCUS_TIMEOUT_MS = 2_000;
export const CONTROL_RELEASE_TIMEOUT_MS = 35_000;
export const WAL_PROGRESS_PROMPT_MS = 5_000;
export const WAL_RELEASE_HARD_CAP_MS = 30_000;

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
      if (total > 16 * 1024) {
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

/**
 * Acquire the dual-file coexistence lock (`instance.lock` + `instance-lock.json`)
 * in the Layer 3 Coremail user data directory.
 *
 * `instance.lock` is never unlinked or renamed; `instance-lock.json` is written
 * atomically via `tmp + rename` with `0600` permissions only while holding the lock.
 */
export function acquireCoexistenceLock({
  dataDir,
  metadata,
  tryLock = null,
  releaseLock = null,
}) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const lockPath = join(dataDir, INSTANCE_LOCK_FILENAME);
  const metaPath = join(dataDir, INSTANCE_METADATA_FILENAME);

  if (typeof tryLock !== 'function') {
    throw new TypeError('tryLock function is required');
  }
  const fd = openSync(lockPath, 'a+', 0o600);
  const record = {
    schema_version: 2,
    holder: metadata.holder,
    pid: metadata.pid ?? process.pid,
    processStartTime: metadata.processStartTime ?? new Date().toISOString(),
    runtimePid: metadata.runtimePid ?? null,
    runtimeStartTime: metadata.runtimeStartTime ?? null,
    port: metadata.port ?? null,
    version: metadata.version ?? '0.0.0',
    controlSocketPath: metadata.controlSocketPath ?? null,
    controlToken: metadata.controlToken ?? null,
  };
  try {
    const acquired = Boolean(tryLock(fd, lockPath));
    if (!acquired) {
      try { closeSync(fd); } catch {}
      return {
        acquired: false,
        lockPath,
        metaPath,
        existing: readCoexistenceMetadata(dataDir),
        release() {},
      };
    }
    writeMetadataAtomic(metaPath, record);
  } catch (error) {
    try { closeSync(fd); } catch {}
    throw error;
  }

  let released = false;
  return {
    acquired: true,
    lockPath,
    metaPath,
    metadata: record,
    updateMetadata(patch) {
      if (released) return;
      Object.assign(record, patch);
      writeMetadataAtomic(metaPath, record);
    },
    release() {
      if (released) return;
      released = true;
      try {
        releaseLock?.(fd, lockPath);
      } catch {
        // Ignore unlock errors.
      }
      try {
        closeSync(fd);
      } catch {
        // Ignore close errors.
      }
    },
  };
}

export function writeMetadataAtomic(metaPath, record) {
  const tmpPath = `${metaPath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(record, null, 2), { encoding: 'utf8', mode: 0o600 });
  renameSync(tmpPath, metaPath);
  try {
    chmodSync(metaPath, 0o600);
  } catch {
    // Ignore on platforms where chmod is a no-op.
  }
}

export function readCoexistenceMetadata(dataDir) {
  const metaPath = join(dataDir, INSTANCE_METADATA_FILENAME);
  try {
    const raw = readFileSync(metaPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || parsed.schema_version !== 2) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Local Control Socket server (`POST /control/focus`, `POST /control/release-coremail`).
 */
export function createControlServer({
  controlToken = randomBytes(32).toString('hex'),
  socketPath = null,
  pipeName = null,
  transport = process.platform === 'win32' ? 'pipe' : 'uds',
  onFocus = async () => {},
  onReleaseCoremail = async () => {},
  onAttachInfo = async () => null,
  createServerFn = createServer,
} = {}) {
  let server = null;
  let boundAddress = null;
  let boundTransport = null;
  let releaseInProgress = false;

  async function handleRequest(req, res) {
    if (
      req.method !== 'POST'
      || (req.url !== '/control/focus' && req.url !== '/control/release-coremail' && req.url !== '/control/attach-info')
    ) {
      sendJson(res, 404, { ok: false, code: 'NOT_FOUND' });
      return;
    }

    const tokenHeader = req.headers['x-coremail-control-token'];
    if (!constantTimeTokenMatch(controlToken, Array.isArray(tokenHeader) ? tokenHeader[0] : tokenHeader)) {
      sendJson(res, 401, { ok: false, code: 'UNAUTHORIZED' });
      return;
    }

    try {
      await readJsonBody(req);
    } catch (err) {
      sendJson(res, err?.status ?? 400, { ok: false, code: err?.code ?? 'INVALID_JSON' });
      return;
    }

    if (req.url === '/control/focus') {
      await onFocus();
      sendJson(res, 200, { ok: true });
      return;
    }

    if (req.url === '/control/attach-info') {
      const info = await onAttachInfo();
      if (!info || typeof info !== 'object') {
        sendJson(res, 503, { ok: false, code: 'ATTACH_UNAVAILABLE' });
        return;
      }
      sendJson(res, 200, { ok: true, ...info });
      return;
    }

    if (releaseInProgress) {
      sendJson(res, 409, { ok: false, code: 'RELEASE_IN_PROGRESS' });
      return;
    }

    releaseInProgress = true;
    try {
      const outcome = await onReleaseCoremail();
      if (outcome?.timedOut) {
        sendJson(res, 504, { ok: false, code: 'RELEASE_TIMEOUT' });
        return;
      }
      sendJson(res, 200, { ok: true });
    } finally {
      releaseInProgress = false;
    }
  }

  async function start() {
    if (server !== null) return getConnectionInfo();
    const candidateServer = createServerFn((req, res) => {
      void handleRequest(req, res).catch(() => {
        if (!res.headersSent) {
          sendJson(res, 500, { ok: false, code: 'INTERNAL_ERROR' });
        }
      });
    });

    if (transport === 'uds' && socketPath) {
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
        // Ignore.
      }
      server = candidateServer;
      boundTransport = 'uds';
      boundAddress = socketPath;
      return getConnectionInfo();
    }

    if (transport === 'pipe' && pipeName) {
      const fullPipe = pipeName.startsWith('\\\\.\\pipe\\') ? pipeName : `\\\\.\\pipe\\${pipeName}`;
      await new Promise((resolve, reject) => {
        candidateServer.once('error', reject);
        candidateServer.listen(fullPipe, () => {
          candidateServer.removeListener('error', reject);
          resolve();
        });
      });
      server = candidateServer;
      boundTransport = 'pipe';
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
    boundTransport = 'loopback';
    boundAddress = candidateServer.address();
    return getConnectionInfo();
  }

  function getConnectionInfo() {
    return {
      transport: boundTransport,
      address: boundAddress,
      controlToken,
    };
  }

  async function stop() {
    if (server === null) return;
    const current = server;
    server = null;
    const closed = new Promise((resolve) => current.close(() => resolve()));
    current.closeAllConnections?.();
    await closed;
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

  return { start, stop, getConnectionInfo };
}
