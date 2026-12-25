export const RUNTIME_DEPS_API_PREFIX = '/api/forge-enterprise/runtime-deps';

const MAX_BODY_BYTES = 16 * 1024;

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.statusCode = statusCode;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(body);
}

async function readJsonBody(req) {
  if (req.body !== undefined) {
    if (typeof req.body === 'string') return JSON.parse(req.body || '{}');
    if (req.body !== null && typeof req.body === 'object') return req.body;
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_BODY_BYTES) {
      const error = new Error('request body too large');
      error.code = 'BODY_TOO_LARGE';
      throw error;
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (text === '') return {};
  return JSON.parse(text);
}

/**
 * Create same-origin HTTP handler for `/api/forge-enterprise/runtime-deps`.
 *
 * Routes:
 * - `GET  /`                → list all runtime deps & current status (`?refresh=1` syncs bins first)
 * - `POST /check`           → run parallel update check (check-only by default; pass `autoEnqueue: true` to enqueue)
 * - `POST /auto-update`     → toggle `autoUpdate` for all managed runtime deps (`{ enabled: boolean }`)
 * - `POST /:id/install`     → high-priority manual install/upgrade
 * - `POST /:id/preferences` → update L3 preferences (`autoUpdate` only; rejects `binPath` & `installCommand`)
 */
export function createRuntimeDepsHandler({ manager, zone = null } = {}) {
  return async function handleRuntimeDeps(req, res) {
    const method = String(req?.method ?? 'GET').toUpperCase();
    const rawUrl = String(req?.url ?? '/');
    const [pathname, queryString = ''] = rawUrl.split('?');
    const rel = pathname.startsWith(RUNTIME_DEPS_API_PREFIX)
      ? pathname.slice(RUNTIME_DEPS_API_PREFIX.length) || '/'
      : pathname || '/';

    if (method === 'GET' && (rel === '/' || rel === '')) {
      const params = new URLSearchParams(queryString);
      if (params.get('refresh') === '1' || params.get('refresh') === 'true') {
        manager.syncBins?.();
      }
      sendJson(res, 200, { ok: true, zone, items: manager.list() });
      return;
    }

    if (method === 'POST' && rel === '/check') {
      let body = {};
      try {
        body = await readJsonBody(req);
      } catch (error) {
        const status = error?.code === 'BODY_TOO_LARGE' ? 413 : 400;
        sendJson(res, status, { ok: false, code: 'INVALID_JSON', message: 'invalid JSON body' });
        return;
      }
      const results = await manager.checkUpdates({
        autoEnqueue: body?.autoEnqueue === true,
        forceCheck: body?.forceCheck === true,
        priority: body?.priority === 'high' ? 'high' : 'low',
      });
      sendJson(res, 200, { ok: true, zone, results, items: manager.list() });
      return;
    }

    if (method === 'POST' && rel === '/auto-update') {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (error) {
        const status = error?.code === 'BODY_TOO_LARGE' ? 413 : 400;
        sendJson(res, status, { ok: false, code: 'INVALID_JSON', message: 'invalid JSON body' });
        return;
      }
      if (!body || typeof body.enabled !== 'boolean') {
        sendJson(res, 400, { ok: false, code: 'INVALID_AUTO_UPDATE', message: 'enabled must be a boolean' });
        return;
      }
      const saved = manager.setAllAutoUpdate(body.enabled);
      sendJson(res, saved.ok ? 200 : 400, { ...saved, zone });
      return;
    }

    const installMatch = /^\/([^/]+)\/install$/u.exec(rel);
    if (method === 'POST' && installMatch) {
      const id = decodeURIComponent(installMatch[1]);
      const outcome = await manager.deps.install(id, { priority: 'high' });
      const status = outcome.ok ? 200 : outcome.locked ? 409 : outcome.reason === 'not-configured' ? 404 : 500;
      sendJson(res, status, { ...outcome, items: manager.list() });
      return;
    }

    const prefMatch = /^\/([^/]+)\/preferences$/u.exec(rel);
    if (method === 'POST' && prefMatch) {
      const id = decodeURIComponent(prefMatch[1]);
      let body;
      try {
        body = await readJsonBody(req);
      } catch (error) {
        const status = error?.code === 'BODY_TOO_LARGE' ? 413 : 400;
        sendJson(res, status, { ok: false, code: 'INVALID_JSON', message: 'invalid JSON body' });
        return;
      }
      const saved = manager.updatePreference(id, body);
      if (!saved.ok) {
        const status = saved.code === 'UNKNOWN_DEP_ID' ? 404 : 400;
        sendJson(res, status, saved);
        return;
      }
      sendJson(res, 200, { ...saved, items: manager.list() });
      return;
    }

    sendJson(res, 404, { ok: false, code: 'NOT_FOUND', message: 'route not found' });
  };
}
