import { capabilitiesPath, exactFieldsFor, querySummary } from './query.mjs';
import { telemetryAuthorization } from './transport.mjs';

export class StatsAccessError extends Error {
  constructor(status) {
    // With ignore_unavailable, ES may hide an unauthorized index behind a 404.
    const code = status === 404 ? 'STATS_INDEX_UNAVAILABLE' : 'STATS_READ_DENIED';
    super(code);
    this.code = code;
  }
}

// Constructed only after package/profile agreement. No credential, response, or
// employee-specific result survives the request. Rotate on the next explicit refresh.
export function createSummaryReader({ nodes, credentials, fetchImpl = fetch }) {
  let cursor = 0;
  return async function read(owner, signal, now, current) {
    const check = () => {
      signal.throwIfAborted();
      if (!current()) throw new Error('STATS_SESSION');
    };
    check();
    const authorization = await telemetryAuthorization(credentials);
    check();
    if (!authorization) throw new Error('STATS_CREDENTIALS');
    const node = nodes[cursor];
    async function request(path, body) {
      check();
      let response;
      try {
        response = await fetchImpl(node + path, {
          method: body ? 'POST' : 'GET', signal, redirect: 'error',
          headers: { authorization, ...(body && { 'content-type': 'application/json' }) },
          body: body ? JSON.stringify(body) : undefined,
        });
      } catch {
        if (signal.reason?.name !== 'AbortError') cursor = (cursor + 1) % nodes.length;
        throw new Error('STATS_NETWORK');
      }
      if (!response.ok) {
        await response.body?.cancel();
        if ([401, 403, 404].includes(response.status)) throw new StatsAccessError(response.status);
        if (response.status >= 500) cursor = (cursor + 1) % nodes.length;
        throw new Error('STATS_SEARCH');
      }
      const data = await response.json();
      check();
      return data;
    }
    const field = exactFieldsFor(await request(capabilitiesPath(now)));
    return querySummary(request, owner, signal, now, field);
  };
}
