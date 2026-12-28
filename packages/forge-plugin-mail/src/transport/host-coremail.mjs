/**
 * Scheme P2 controlled Coremail transport adapter (`CORP-DSH-DESIGN-040K §5.2`, `040F §3`).
 *
 * Security invariants:
 * - Acquires tickets exclusively via private parent-child IPC `heluo-coremail-auth`.
 * - Persists `{ version: 1, sid, cookieString, auth, canonicalEmail, updatedAt }`
 *   exclusively via `session-store.mjs` (`ctx.credentials`), zero passwords, zero SQLite.
 * - Locks every outbound HTTP request Origin === `new URL(config.webmailUrl).origin`.
 * - Uses `redirect: 'manual'` (cross-origin 3xx or login HTML -> `SESSION_EXPIRED`).
 * - Enforces concurrency cap, timeout, and response byte cap.
 * - On `api-rejected`, single-flight silent renewal replays ONLY idempotent reads once.
 * - `DeliveryPort` (`deliver`) NEVER auto-retries; timeout/disconnect/session-expired -> unknown.
 * - After interactive/silent auth returns a ticket, probes server mailbox email and
 *   refuses persistence + sends `clear-partition` on mismatch (`AUTH_ACCOUNT_MISMATCH`).
 */
import { randomUUID } from 'node:crypto';
import { PING_PAYLOAD } from './keepalive.mjs';

export const COREMAIL_CHANNEL = 'heluo-coremail-auth';
export const DEFAULT_TIMEOUT_MS = 15_000;
export const DEFAULT_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
export const DEFAULT_MAX_CONCURRENCY = 4;

const SESSION_REJECTION_CODES = new Set(['FA_INVALID_SESSION', 'S_INVALID_SESSION', 'FA_UNAUTHORIZED', 'FA_NEED_LOGIN']);

function looksLikeLoginHtml(text, contentType) {
  if (!String(contentType ?? '').toLowerCase().includes('text/html')) return false;
  return /fakePassword|id=["']uid["']|sms-verify-wrap/iu.test(String(text ?? '').slice(0, 8192));
}

function classifyJsonBody(data) {
  if (!data || typeof data !== 'object') return { status: 'health-inconclusive' };
  if (data.code === 'S_OK') return { status: 'alive', data };
  if (typeof data.code === 'string' && SESSION_REJECTION_CODES.has(data.code)) {
    return { status: 'api-rejected', code: data.code };
  }
  return { status: 'health-inconclusive', code: typeof data.code === 'string' ? data.code : null };
}

/**
 * Create a parent-process IPC client speaking `heluo-coremail-auth`.
 */
export function createCoremailIpcClient(proc = process, { timeoutMs = 310_000, httpTimeoutMs = 35_000 } = {}) {
  const pending = new Map();
  let attached = false;

  const onMessage = (message) => {
    if (!message || typeof message !== 'object' || message.channel !== COREMAIL_CHANNEL) return;
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    clearTimeout(entry.timer);
    entry.cleanup?.();
    entry.resolve(message);
  };

  const onDisconnect = () => {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.cleanup?.();
      entry.resolve({ ok: false, code: entry.disconnectCode });
    }
    pending.clear();
  };

  function ensureAttached() {
    if (attached || typeof proc?.on !== 'function') return;
    attached = true;
    proc.on('message', onMessage);
    proc.on('disconnect', onDisconnect);
  }

  function request(payload, { reqTimeoutMs = timeoutMs, unavailableCode = 'AUTH_UNAVAILABLE', timeoutCode = 'AUTH_TIMEOUT', abortCode = 'AUTH_CANCELLED', signal } = {}) {
    if (signal?.aborted) {
      return Promise.resolve({ ok: false, code: abortCode });
    }
    if (typeof proc?.send !== 'function' || proc.connected === false) {
      return Promise.resolve({ ok: false, code: unavailableCode });
    }
    ensureAttached();
    const id = `cm_${randomUUID()}`;
    return new Promise((resolve) => {
      const cleanup = () => {
        signal?.removeEventListener?.('abort', onAbort);
      };
      const onAbort = () => {
        if (!pending.delete(id)) return;
        clearTimeout(timer);
        cleanup();
        if (payload.type === 'http-request' && typeof proc?.send === 'function' && proc.connected !== false) {
          try {
            proc.send({ channel: COREMAIL_CHANNEL, id, type: 'http-abort' });
          } catch {
            // Ignore abort send errors on closing IPC.
          }
        }
        resolve({ ok: false, code: abortCode });
      };
      const timer = setTimeout(() => {
        if (!pending.delete(id)) return;
        cleanup();
        if (payload.type === 'http-request' && typeof proc?.send === 'function' && proc.connected !== false) {
          try {
            proc.send({ channel: COREMAIL_CHANNEL, id, type: 'http-abort' });
          } catch {
            // Ignore abort send errors on timeout.
          }
        }
        resolve({ ok: false, code: timeoutCode });
      }, reqTimeoutMs);
      timer.unref?.();
      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }
      pending.set(id, { resolve, timer, cleanup, disconnectCode: unavailableCode });
      try {
        proc.send({ ...payload, channel: COREMAIL_CHANNEL, id });
      } catch {
        clearTimeout(timer);
        pending.delete(id);
        cleanup();
        resolve({ ok: false, code: unavailableCode });
      }
    });
  }

  return {
    authenticate({ mode, accountHash, canonicalEmail }) {
      return request({ type: 'authenticate', mode, accountHash, canonicalEmail });
    },
    abort(accountHash) {
      return request({ type: 'abort', accountHash });
    },
    clearPartition(accountHash) {
      return request({ type: 'clear-partition', accountHash });
    },
    httpRequest({ kind, method, url, headers, body, timeoutMs: reqTimeout, maxResponseBytes }, { signal } = {}) {
      const effectiveTimeout = typeof reqTimeout === 'number' && Number.isFinite(reqTimeout) && reqTimeout > 0
        ? Math.min(Math.trunc(reqTimeout) + 5_000, httpTimeoutMs)
        : httpTimeoutMs;
      return request(
        {
          type: 'http-request',
          kind,
          method,
          url,
          ...(headers !== undefined ? { headers } : {}),
          ...(body !== undefined ? { body } : {}),
          ...(reqTimeout !== undefined ? { timeoutMs: reqTimeout } : {}),
          ...(maxResponseBytes !== undefined ? { maxResponseBytes } : {}),
        },
        {
          reqTimeoutMs: effectiveTimeout,
          unavailableCode: 'HTTP_UNAVAILABLE',
          timeoutCode: 'HTTP_TIMEOUT',
          abortCode: 'HTTP_ABORTED',
          signal,
        },
      );
    },
    dispose() {
      if (attached && typeof proc?.removeListener === 'function') {
        proc.removeListener('message', onMessage);
        proc.removeListener('disconnect', onDisconnect);
        attached = false;
      }
      for (const entry of pending.values()) {
        clearTimeout(entry.timer);
        entry.cleanup?.();
        entry.resolve({ ok: false, code: entry.disconnectCode === 'HTTP_UNAVAILABLE' ? 'HTTP_ABORTED' : 'AUTH_CANCELLED' });
      }
      pending.clear();
    },
  };
}

function normalizeInitHeaders(rawHeaders) {
  if (!rawHeaders) return undefined;
  const out = {};
  if (typeof rawHeaders.forEach === 'function') {
    rawHeaders.forEach((value, key) => {
      out[String(key).toLowerCase()] = String(value);
    });
    return out;
  }
  if (Array.isArray(rawHeaders)) {
    for (const pair of rawHeaders) {
      if (Array.isArray(pair) && pair.length >= 2) {
        out[String(pair[0]).toLowerCase()] = String(pair[1]);
      }
    }
    return out;
  }
  if (typeof rawHeaders === 'object') {
    for (const [key, value] of Object.entries(rawHeaders)) {
      if (value !== undefined) out[String(key).toLowerCase()] = String(value);
    }
    return out;
  }
  return undefined;
}

/**
 * Create a Fetch-compatible adapter that routes Coremail probe and JSON API
 * requests over `heluo-coremail-auth` IPC to the Electron main process
 * (`electron.net.request`).
 */
export function createCoremailIpcFetch(ipcClient, { maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES } = {}) {
  return async function coremailIpcFetch(url, init = {}) {
    const method = String(init?.method ?? 'GET').toUpperCase();
    const kind = method === 'GET' ? 'probe' : 'api';
    const headers = kind === 'api' ? normalizeInitHeaders(init?.headers) : undefined;
    const body = kind === 'api' && typeof init?.body === 'string' ? init.body : undefined;
    const result = await ipcClient.httpRequest(
      {
        kind,
        method,
        url: String(url),
        headers,
        body,
        maxResponseBytes,
      },
      { signal: init?.signal },
    );
    if (!result?.ok) {
      const code = typeof result?.code === 'string' ? result.code : 'HTTP_UNAVAILABLE';
      if (code === 'HTTP_TIMEOUT' || code === 'HTTP_ABORTED') {
        const err = new Error(`Coremail IPC request ${code.toLowerCase()}`);
        err.name = 'AbortError';
        err.code = code;
        throw err;
      }
      const err = new Error(`Coremail IPC request failed (${code})`);
      err.code = code;
      throw err;
    }
    const status = Number.isInteger(result.status) ? result.status : 0;
    const bodyText = typeof result.bodyText === 'string' ? result.bodyText : '';
    return {
      status,
      ok: status >= 200 && status < 300,
      headers: new Headers(result.headers ?? {}),
      text: async () => bodyText,
      body: { cancel: async () => {} },
    };
  };
}

/**
 * Create the scheme P2 controlled Coremail transport.
 */
export function createHostCoremailTransport({
  config,
  sessionStore,
  ipcClient,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES,
  maxConcurrency = DEFAULT_MAX_CONCURRENCY,
  supportsFolderRole = true,
  supportsSentLookup = false,
  supportsOab = false,
  onEvent = () => {},
  clock = () => Date.now(),
}) {
  const baseUrl = String(config?.webmailUrl ?? '').replace(/\/+$/u, '');
  const allowedOrigin = new URL(baseUrl).origin;
  const emailDomain = String(config?.emailDomain ?? '').trim().toLowerCase();

  let memorySession = null;
  let sessionEpoch = 0; // Incremented on reset() to invalidate in-flight auth/reads.
  let sessionVersion = 0; // Incremented on every memorySession mutation to prevent stale restoreSession overwrites.
  const abortEpochByAccount = new Map();
  const silentInFlightByKey = new Map();

  function resolveBoundSession({ accountId, accountHash } = {}) {
    if (!memorySession) return null;
    if (typeof accountId === 'string' && accountId !== '' && `acc_${memorySession.accountHash}` !== accountId) {
      return null;
    }
    if (typeof accountHash === 'string' && accountHash !== '' && memorySession.accountHash !== accountHash) {
      return null;
    }
    return memorySession;
  }
  let activeRequests = 0;
  const waiters = [];

  function acquireSlot() {
    if (activeRequests < maxConcurrency) {
      activeRequests += 1;
      return Promise.resolve();
    }
    return new Promise((resolve) => waiters.push(resolve)).then(() => {
      activeRequests += 1;
    });
  }

  function releaseSlot() {
    activeRequests = Math.max(0, activeRequests - 1);
    const next = waiters.shift();
    if (next) next();
  }

  function assertAllowedOrigin(url) {
    const parsed = new URL(url);
    if (parsed.origin !== allowedOrigin) {
      const err = new Error('origin mismatch');
      err.code = 'AUTH_ORIGIN_MISMATCH';
      throw err;
    }
  }

  async function readBoundedText(response) {
    const reader = response.body?.getReader?.();
    if (!reader) {
      const text = await response.text();
      if (Buffer.byteLength(text, 'utf8') > maxResponseBytes) {
        const err = new Error('response too large');
        err.code = 'TRANSPORT_UNAVAILABLE';
        throw err;
      }
      return text;
    }
    const chunks = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxResponseBytes) {
        await reader.cancel?.();
        const err = new Error('response too large');
        err.code = 'TRANSPORT_UNAVAILABLE';
        throw err;
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  async function rawCoremailPost(func, body, session) {
    if (!session?.sid || !session?.cookieString) {
      return { status: 'api-rejected', code: 'SESSION_EXPIRED' };
    }
    const targetUrl = `${baseUrl}/coremail/s/json?sid=${encodeURIComponent(session.sid)}&func=${encodeURIComponent(func)}`;
    assertAllowedOrigin(targetUrl);

    await acquireSlot();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();
    try {
      const response = await fetchImpl(targetUrl, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          'content-type': 'application/json',
          cookie: session.cookieString,
          referer: `${baseUrl}/coremail/XT5/index.jsp?sid=${encodeURIComponent(session.sid)}`,
        },
        body: JSON.stringify(body ?? {}),
        signal: controller.signal,
      });

      // Strictly refuse cross-origin 3xx redirects.
      if (response.status >= 300 && response.status < 400) {
        return { status: 'api-rejected', code: 'SESSION_EXPIRED' };
      }
      if (response.status === 401 || response.status === 403) {
        return { status: 'api-rejected', code: 'SESSION_EXPIRED' };
      }
      if (!response.ok) {
        return { status: 'request-error', statusCode: response.status };
      }

      const contentType = response.headers?.get?.('content-type') ?? '';
      const text = await readBoundedText(response);
      if (looksLikeLoginHtml(text, contentType)) {
        return { status: 'api-rejected', code: 'SESSION_EXPIRED' };
      }
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        return { status: 'health-inconclusive' };
      }
      return classifyJsonBody(data);
    } catch (error) {
      if (error?.code === 'AUTH_ORIGIN_MISMATCH') throw error;
      return { status: 'request-error' };
    } finally {
      clearTimeout(timer);
      releaseSlot();
    }
  }

  async function verifyMailboxOwner(candidateSession, expectedEmail) {
    const payloads = [
      { attrIds: ['email'], optionalAttrIds: ['primary_email', 'dn_email', 'user_at_domain', 'mainEmail', 'primaryEmail'] },
      { attrIds: ['email'] },
      { optionalAttrIds: ['email', 'primary_email', 'dn_email', 'user_at_domain'] },
    ];
    let res = null;
    for (const payload of payloads) {
      res = await rawCoremailPost('user:getAttrs', payload, candidateSession);
      if (res.status !== 'health-inconclusive') break;
    }
    if (!res || res.status !== 'alive') {
      onEvent({
        type: 'coremail.verify-owner',
        status: res?.status ?? 'health-inconclusive',
        statusCode: res?.statusCode ?? null,
        code: res?.code ?? null,
        hasEmail: false,
        mismatch: false,
      });
      return { ok: false, status: res?.status ?? 'health-inconclusive', code: res?.code ?? null };
    }
    const attrs = res.data?.var ?? res.data?.data ?? {};
    const candidates = [
      ['var.email', attrs?.email],
      ['var.primary_email', attrs?.primary_email],
      ['var.dn_email', attrs?.dn_email],
      ['var.dnemail', attrs?.dnemail],
      ['var.user_at_domain', attrs?.user_at_domain],
      ['var.mainEmail', attrs?.mainEmail],
      ['var.primaryEmail', attrs?.primaryEmail],
      ['data.email', res.data?.email],
    ];
    const expected = String(expectedEmail).trim().toLowerCase();
    const presentFields = [];
    let matchedField = null;
    for (const [name, value] of candidates) {
      if (typeof value !== 'string') continue;
      const normalized = value.trim().toLowerCase();
      if (!normalized) continue;
      presentFields.push(name);
      if (normalized === expected && matchedField === null) {
        matchedField = name;
      }
    }
    if (matchedField === null) {
      onEvent({
        type: 'coremail.verify-owner',
        status: 'alive',
        hasEmail: presentFields.length > 0,
        field: presentFields[0] ?? null,
        fields: presentFields.join(','),
        mismatch: true,
      });
      return { ok: false, mismatch: true };
    }
    onEvent({
      type: 'coremail.verify-owner',
      status: 'alive',
      hasEmail: true,
      field: matchedField,
      mismatch: false,
    });
    return { ok: true };
  }

  async function completeAndPersistAuth({ mode, accountHash, canonicalEmail }) {
    const epoch = sessionEpoch;
    const abortEpoch = mode === 'interactive' ? (abortEpochByAccount.get(accountHash) ?? 0) : 0;
    const isCancelled = () => epoch !== sessionEpoch
      || (mode === 'interactive' && (abortEpochByAccount.get(accountHash) ?? 0) !== abortEpoch);
    const normalizedEmail = String(canonicalEmail ?? '').trim().toLowerCase();
    if (!normalizedEmail.endsWith(`@${emailDomain}`)) {
      return { ok: false, code: 'AUTH_ACCOUNT_MISMATCH' };
    }
    const ticket = await ipcClient.authenticate({ mode, accountHash, canonicalEmail: normalizedEmail });
    if (isCancelled()) {
      return { ok: false, code: 'AUTH_CANCELLED' };
    }
    if (!ticket?.ok) {
      return { ok: false, code: ticket?.code ?? 'AUTH_UNAVAILABLE' };
    }
    if (ticket.finalUrl) {
      try {
        if (new URL(ticket.finalUrl).origin !== allowedOrigin) {
          await ipcClient.clearPartition?.(accountHash);
          return { ok: false, code: 'AUTH_ORIGIN_MISMATCH' };
        }
      } catch {
        await ipcClient.clearPartition?.(accountHash);
        return { ok: false, code: 'AUTH_ORIGIN_MISMATCH' };
      }
    }
    const candidate = {
      accountHash,
      sid: ticket.sid,
      cookieString: ticket.cookieString,
      auth: ticket.auth ?? null,
      canonicalEmail: normalizedEmail,
      updatedAt: new Date(clock()).toISOString(),
    };
    const verified = await verifyMailboxOwner(candidate, candidate.canonicalEmail);
    if (isCancelled()) {
      return { ok: false, code: 'AUTH_CANCELLED' };
    }
    if (verified.mismatch) {
      await ipcClient.clearPartition?.(accountHash);
      return { ok: false, code: 'AUTH_ACCOUNT_MISMATCH' };
    }
    if (!verified.ok) {
      return {
        ok: false,
        code: verified.status === 'request-error' ? 'AUTH_NETWORK_UNREACHABLE' : 'AUTH_UNAVAILABLE',
      };
    }
    const previousSession = mode === 'interactive' && memorySession?.accountHash === accountHash
      ? { ...memorySession }
      : null;
    const saved = await sessionStore.write(accountHash, candidate);
    if (isCancelled()) {
      if (saved.ok && epoch === sessionEpoch) {
        if (previousSession) {
          await sessionStore.write(accountHash, previousSession);
        } else {
          await sessionStore.remove?.(accountHash);
        }
      }
      return { ok: false, code: 'AUTH_CANCELLED' };
    }
    if (!saved.ok) {
      onEvent({ type: 'coremail.session-save', ok: false, reason: saved.reason ?? null });
      return { ok: false, code: 'AUTH_UNAVAILABLE' };
    }
    onEvent({ type: 'coremail.session-save', ok: true, reason: null });
    sessionVersion += 1;
    memorySession = { ...candidate };
    return { ok: true, verifiedAt: candidate.updatedAt };
  }

  async function renewSilentSingleFlight(accountHash, canonicalEmail) {
    const epoch = sessionEpoch;
    const key = `${epoch}:${accountHash}`;
    const existing = silentInFlightByKey.get(key);
    if (existing) return existing;
    const promise = completeAndPersistAuth({ mode: 'silent', accountHash, canonicalEmail })
      .finally(() => {
        if (silentInFlightByKey.get(key) === promise) {
          silentInFlightByKey.delete(key);
        }
      });
    silentInFlightByKey.set(key, promise);
    return promise;
  }

  async function readIdempotent(func, body, scope = {}) {
    const epoch = sessionEpoch;
    const session = resolveBoundSession(scope);
    if (!session) {
      throw Object.assign(new Error('session expired'), { code: 'SESSION_EXPIRED' });
    }
    const expectedAccountId = scope.accountId || `acc_${session.accountHash}`;
    const first = await rawCoremailPost(func, body, session);
    if (epoch !== sessionEpoch || !resolveBoundSession({ accountId: expectedAccountId })) {
      throw Object.assign(new Error('session expired'), { code: 'SESSION_EXPIRED' });
    }
    if (first.status === 'alive') return first.data;
    if (first.status === 'api-rejected') {
      const renewed = await renewSilentSingleFlight(session.accountHash, session.canonicalEmail);
      if (epoch !== sessionEpoch) {
        throw Object.assign(new Error('session expired'), { code: 'SESSION_EXPIRED' });
      }
      if (!renewed.ok) {
        if (memorySession?.accountHash === session.accountHash) {
          sessionVersion += 1;
          memorySession = null;
        }
        if (renewed.code === 'AUTH_ACCOUNT_MISMATCH') {
          throw Object.assign(new Error('account mismatch'), { code: 'AUTH_ACCOUNT_MISMATCH' });
        }
        throw Object.assign(new Error('session expired'), { code: 'SESSION_EXPIRED' });
      }
      const replaySession = resolveBoundSession({ accountId: expectedAccountId });
      if (!replaySession) {
        throw Object.assign(new Error('session expired'), { code: 'SESSION_EXPIRED' });
      }
      const replay = await rawCoremailPost(func, body, replaySession);
      if (epoch !== sessionEpoch) {
        throw Object.assign(new Error('session expired'), { code: 'SESSION_EXPIRED' });
      }
      if (replay.status === 'alive') return replay.data;
      throw Object.assign(new Error('session expired'), { code: 'SESSION_EXPIRED' });
    }
    throw Object.assign(new Error('transport unavailable'), { code: 'TRANSPORT_UNAVAILABLE' });
  }

  return {
    get capabilities() {
      return Object.freeze({
        available: true,
        supportsFolderRole,
        supportsSentLookup,
        supportsOab,
      });
    },

    async restoreSession(accountHash) {
      const epoch = sessionEpoch;
      const version = sessionVersion;
      const loaded = await sessionStore.read(accountHash);
      if (epoch !== sessionEpoch) return { status: 'absent', session: null };
      if (loaded.status !== 'ok' || !loaded.session) return loaded;
      // Never overwrite a fresher session persisted by a racing login/renewal.
      if (version === sessionVersion && memorySession === null) {
        sessionVersion += 1;
        memorySession = { accountHash, ...loaded.session };
      }
      return loaded;
    },

    async startInteractiveAuth({ accountHash, canonicalEmail }) {
      return completeAndPersistAuth({ mode: 'interactive', accountHash, canonicalEmail });
    },

    async abortAuth({ accountHash }) {
      abortEpochByAccount.set(accountHash, (abortEpochByAccount.get(accountHash) ?? 0) + 1);
      return ipcClient.abort(accountHash);
    },

    async renewSilent(accountHash, canonicalEmail) {
      return renewSilentSingleFlight(accountHash, canonicalEmail);
    },

    async ping(scope = {}) {
      const session = resolveBoundSession(scope);
      if (!session) return { status: 'api-rejected', code: 'SESSION_EXPIRED' };
      return rawCoremailPost('mbox:listMessages', PING_PAYLOAD, session);
    },

    clearMemorySession() {
      sessionVersion += 1;
      memorySession = null;
    },

    reset() {
      sessionEpoch += 1;
      sessionVersion += 1;
      memorySession = null;
      abortEpochByAccount.clear();
      silentInFlightByKey.clear();
    },

    async syncFolders({ accountId } = {}) {
      const data = await readIdempotent('mbox:getAllFolders', { stats: true }, { accountId });
      const raw = Array.isArray(data?.var) ? data.var : [];
      const folders = raw.map((f) => ({
        id: String(f.id ?? f.fid),
        name: String(f.name ?? f.id ?? f.fid),
        role: f.specialType === 1 || f.id === 1
          ? 'inbox'
          : f.specialType === 3 || f.id === 3
            ? 'sent'
            : f.specialType === 5 || f.id === 5
              ? 'spam'
              : 'other',
        unreadCount: typeof f.stats?.unreadMessageCount === 'number' ? f.stats.unreadMessageCount : undefined,
      }));
      return { folders };
    },

    async syncMessages({ accountId, folderId } = {}) {
      const normalizedFolderId = folderId === null || folderId === undefined ? '' : String(folderId).trim();
      if (!normalizedFolderId) {
        throw Object.assign(new Error('invalid folderId'), { code: 'INVALID_INPUT' });
      }
      const data = await readIdempotent('mbox:listMessages', {
        fid: /^\d+$/u.test(normalizedFolderId) ? Number(normalizedFolderId) : normalizedFolderId,
        start: 0,
        limit: 50,
        order: 'receivedDate',
        desc: true,
      }, { accountId });
      const raw = Array.isArray(data?.var) ? data.var : [];
      const items = raw.map((m) => {
        const parsedTs = m.receivedDate != null ? Date.parse(String(m.receivedDate)) : Number.NaN;
        const receivedAt = Number.isFinite(parsedTs) ? new Date(parsedTs).toISOString() : new Date(clock()).toISOString();
        return {
          serverMid: String(m.id ?? m.mid),
          folderId: normalizedFolderId,
          fromName: typeof m.fromName === 'string' ? m.fromName : '',
          fromAddr: typeof m.from === 'string' ? m.from : '',
          to: Array.isArray(m.to) ? m.to : [],
          cc: Array.isArray(m.cc) ? m.cc : [],
          subject: String(m.subject ?? ''),
          snippet: String(m.summary ?? ''),
          receivedAt,
          isRead: Boolean(m.flags?.read),
          bodyText: typeof m.bodyText === 'string' ? m.bodyText : null,
          bodyHtml: typeof m.bodyHtml === 'string' ? m.bodyHtml : null,
        };
      });
      return { items, nextCursor: null };
    },

    async readMessage({ accountId, serverMid } = {}) {
      const data = await readIdempotent('mbox:readMessage', { mid: serverMid, mode: 'text' }, { accountId });
      return data?.var ?? null;
    },

    /**
     * DeliveryPort: strictly single-attempt, NEVER auto-retries!
     */
    async deliver({ accountId, draftSnapshot, attemptCorrelationId }) {
      const session = resolveBoundSession({ accountId });
      if (!session) {
        return { outcome: 'rejected_known', errorCode: 'SESSION_EXPIRED' };
      }
      const res = await rawCoremailPost(
        'mbox:compose',
        {
          action: 'deliver',
          attrs: {
            account: session.canonicalEmail,
            to: draftSnapshot.to,
            cc: draftSnapshot.cc,
            bcc: draftSnapshot.bcc,
            subject: draftSnapshot.subject,
            content: draftSnapshot.text,
            isHtml: false,
            clientCorrelationId: attemptCorrelationId,
          },
        },
        session,
      );
      if (res.status === 'alive') {
        const serverMessageId = String(res.data?.var?.mid ?? res.data?.var?.id ?? '');
        if (serverMessageId) {
          return { outcome: 'accepted', serverMessageId };
        }
        return { outcome: 'unknown', errorCode: 'SENT_UNKNOWN' };
      }
      if (res.status === 'api-rejected') {
        // Session rejected before acceptance; do NOT auto-retry delivery.
        return { outcome: 'unknown', errorCode: 'SENT_UNKNOWN' };
      }
      // Network error, timeout, 5xx, or unparseable response -> conservative unknown.
      return { outcome: 'unknown', errorCode: 'SENT_UNKNOWN' };
    },
  };
}
