import { ENVIRONMENTS } from './config.mjs';
import { ChannelError, publicError } from './errors.mjs';
import { populated } from './protocol.mjs';
import { connectionRejection } from '@heluo/forge-enterprise-bundle/connection-admission';

export const API_PATH = '/api/forge-xiaoyuan';
const INTENT = 'x-forge-xiaoyuan-request';
const HTTP_STATUS = Object.freeze({
  BAD_REQUEST: 400, CONFIG_INVALID: 400, AUTH_REQUIRED: 401, FORBIDDEN: 403, SIGN_IN_REQUIRED: 403, WORK_NO_UNAVAILABLE: 403,
  DISABLED: 409, WORKSPACE_UNAVAILABLE: 409, MANUAL_USER_REQUIRED: 409, MANUAL_BINDING_EXISTS: 409, HOST_UNAVAILABLE: 503,
  STORE_UNAVAILABLE: 503, CREDENTIALS_UNAVAILABLE: 503, BINDING_OFFLINE: 502,
  BINDING_TOKEN_UNAVAILABLE: 503,
  BINDING_REJECTED: 502, BINDING_INVALID: 502, BROKER_OFFLINE: 503, SDK_UNAVAILABLE: 503,
});

function authorize(request, connection) {
  if (request.headers[INTENT] !== '1') throw new ChannelError('FORBIDDEN');
  const rejection = connectionRejection(request, () => connection);
  if (rejection === 401) throw new ChannelError('AUTH_REQUIRED');
  if (rejection === 503) throw new ChannelError('HOST_UNAVAILABLE');
  if (rejection === 403) throw new ChannelError('FORBIDDEN');
}

async function readJson(request) {
  if (request.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
    throw new ChannelError('BAD_REQUEST');
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 2048) throw new ChannelError('BAD_REQUEST');
    chunks.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new ChannelError('BAD_REQUEST');
    return data;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new ChannelError('BAD_REQUEST');
  }
}

function send(response, status, body) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  response.end(JSON.stringify(body));
}

export function createRoutes(service, getConnection, report) {
  return async (request, response) => {
    try {
      authorize(request, getConnection());
      const path = new URL(request.url, 'http://localhost').pathname;
      if (request.method === 'GET' && path === API_PATH) {
        send(response, 200, await service.view());
        return;
      }
      if (request.method !== 'POST') {
        send(response, 405, { code: 'BAD_REQUEST' });
        return;
      }
      const data = await readJson(request);
      if (path === API_PATH + '/bind') {
        if (data.workspaceId !== undefined && !populated(data.workspaceId)) throw new ChannelError('BAD_REQUEST');
        if (data.userId !== undefined && !populated(data.userId)) throw new ChannelError('BAD_REQUEST');
        send(response, 200, await service.begin(data.workspaceId, data.userId));
      } else if (path === API_PATH + '/workspace') {
        if (!populated(data.workspaceId) || data.workspaceId.length > 512) throw new ChannelError('BAD_REQUEST');
        send(response, 200, await service.chooseWorkspace(data.workspaceId));
      } else if (path === API_PATH + '/cancel-pairing') {
        send(response, 200, await service.cancelPairing());
      } else if (path === API_PATH + '/revoke') {
        send(response, 200, await service.revoke());
      } else if (path === API_PATH + '/review') {
        send(response, 200, await service.review());
      } else if (path === API_PATH + '/environment') {
        if (Object.keys(data).length !== 1 || !ENVIRONMENTS.includes(data.environment)) throw new ChannelError('BAD_REQUEST');
        send(response, 200, await service.selectEnvironment(data.environment));
      } else if (path === API_PATH + '/test-connection') {
        if (Object.keys(data).length !== 0) throw new ChannelError('BAD_REQUEST');
        send(response, 200, await service.testConnection());
      } else {
        send(response, 404, { code: 'BAD_REQUEST' });
      }
    } catch (cause) {
      const error = publicError(cause);
      if (error.code === 'INTERNAL_ERROR') report(cause);
      send(response, HTTP_STATUS[error.code] ?? 500, { code: error.code, message: error.message, details: error.details });
    }
  };
}
