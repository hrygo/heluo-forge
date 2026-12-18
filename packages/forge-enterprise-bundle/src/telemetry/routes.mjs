import { connectionRejection } from '../connection-admission.mjs';
import { employee } from './collector.mjs';
import { StatsAccessError } from './reader.mjs';

export const summaryPath = '/api/forge-telemetry/me/summary';

function reply(res, status, body) {
  if (res.destroyed) return;
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(JSON.stringify(body));
}

export function summaryRoute({ iam, getConnection, readSummary, activity, signal }) {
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
    // Leave time for the local result to reach the client within its five-second deadline.
    const timeout = AbortSignal.timeout(4500);
    const request = AbortSignal.any([closed.signal, timeout, signal]);
    const now = Date.now();
    let local;
    try {
      request.throwIfAborted();
      local = activity?.read(owner, now);
      const data = await readSummary(owner, request, now, current);
      request.throwIfAborted();
      if (!current()) return refuse(401, 'STATS_SESSION');
      if (!data) return reply(res, 503, { error: { code: 'STATS_NOT_CONFIGURED' }, localActivity: local });
      return reply(res, 200, { ...data, localActivity: local });
    } catch (error) {
      if (!current()) return refuse(401, 'STATS_SESSION');
      if (closed.signal.aborted || signal.aborted) return;
      return reply(res, timeout.aborted ? 504 : 503, {
        error: { code: timeout.aborted ? 'STATS_TIMEOUT' : error instanceof StatsAccessError ? error.code : 'STATS_UNAVAILABLE' },
        localActivity: local,
      });
    } finally {
      res.off('close', cancel);
    }
  };
}
