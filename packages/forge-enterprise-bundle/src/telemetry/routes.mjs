import { connectionRejection } from '../connection-admission.mjs';
import { employee } from './collector.mjs';
import { querySummary } from './query.mjs';

export const summaryPath = '/api/forge-telemetry/me/summary';

function reply(res, status, body) {
  if (res.destroyed) return;
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(JSON.stringify(body));
}

export function summaryRoute({ iam, getConnection, search, signal }) {
  return async (req, res) => {
    const refuse = (status, code) => reply(res, status, { error: { code } });
    const rejection = connectionRejection(req, getConnection);
    if (rejection) return refuse(rejection, 'STATS_CONNECTION');
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return refuse(405, 'STATS_METHOD');
    }
    if (req.url !== summaryPath) return refuse(400, 'STATS_PARAMETERS');
    const owner = employee(iam);
    const binding = req.headers['x-forge-session-binding'];
    const current = () => {
      try {
        return owner && owner === employee(iam) && typeof binding === 'string'
          && binding.length > 0 && binding === iam.getView().sessionBinding;
      } catch { return false; }
    };
    if (!current()) return refuse(401, 'STATS_SESSION');
    const closed = new AbortController();
    const cancel = () => closed.abort();
    res.once('close', cancel);
    const timeout = AbortSignal.timeout(5000);
    const request = AbortSignal.any([closed.signal, timeout, signal]);
    try {
      request.throwIfAborted();
      const data = await querySummary(search, owner, request);
      request.throwIfAborted();
      if (!current()) return refuse(401, 'STATS_SESSION');
      return reply(res, 200, data);
    } catch {
      if (!current()) return refuse(401, 'STATS_SESSION');
      if (timeout.aborted) return refuse(504, 'STATS_TIMEOUT');
      return refuse(503, 'STATS_UNAVAILABLE');
    } finally {
      res.off('close', cancel);
    }
  };
}
