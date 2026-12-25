import { connectionRejection } from '@heluo/forge-enterprise-bundle/connection-admission';
import { MeetingError, publicError } from './errors.mjs';

export const API_PATH = '/api/forge-meeting';
/** Marks a request as the plugin's own: a page that only arrived at the address does not send it. */
export const INTENT_HEADER = 'x-forge-meeting-request';
const HTTP_STATUS = Object.freeze({
  MEETING_BAD_REQUEST: 400,
  MEETING_AUTH_REQUIRED: 401,
  MEETING_FORBIDDEN: 403,
  MEETING_IAM_REQUIRED: 403,
  MEETING_CONFIG_INCOMPLETE: 409,
  MEETING_HOST_UNAVAILABLE: 503,
});

/** Only the local owner reaches the route, and only on purpose: a missing intent header or an admission other than the owner's is refused. */
function authorize(request, getConnection) {
  if (request.headers?.[INTENT_HEADER] !== '1') throw new MeetingError('MEETING_FORBIDDEN');
  const rejection = connectionRejection(request, getConnection);
  if (rejection === 401) throw new MeetingError('MEETING_AUTH_REQUIRED');
  if (rejection === 503) throw new MeetingError('MEETING_HOST_UNAVAILABLE');
  if (rejection === 403) throw new MeetingError('MEETING_FORBIDDEN');
}

function send(response, status, body) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  response.end(JSON.stringify(body));
}

/**
 * The one route of the plugin, `GET /api/forge-meeting/session`, for the Client
 * half: the employee to join as and the address of the meeting service. `session`
 * answers both or throws; each refusal is told to `report` with its code alone.
 */
export function createRoutes({ session, getConnection, report = () => {} }) {
  return async (request, response) => {
    try {
      authorize(request, getConnection);
      const path = new URL(request.url, 'http://localhost').pathname;
      if (path !== `${API_PATH}/session`) {
        send(response, 404, { code: 'MEETING_BAD_REQUEST' });
        return;
      }
      if (request.method !== 'GET') {
        send(response, 405, { code: 'MEETING_BAD_REQUEST' });
        return;
      }
      send(response, 200, await session());
    } catch (cause) {
      const error = publicError(cause);
      report(error);
      send(response, HTTP_STATUS[error.code] ?? 500, { code: error.code, message: error.message });
    }
  };
}
