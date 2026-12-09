import { ChannelError } from './errors.mjs';
import { isTopic, populated } from './protocol.mjs';

const PATH = '/api/chat/bot/binding';
const BEARER_TOKEN = /^[A-Za-z0-9._~+\/-]+=*$/u;

function bindingUrl(apiBaseUrl, suffix = '') {
  const { origin, pathname } = new URL(apiBaseUrl);
  const prefix = pathname.replace(/\/+$/u, '');
  return new URL(origin + prefix + PATH + suffix);
}

export async function probeBinding(apiBaseUrl, fetchRequest = fetch) {
  try {
    const response = await fetchRequest(bindingUrl(apiBaseUrl, '/status'), {
      method: 'GET', headers: { accept: 'application/json' }, redirect: 'manual', signal: AbortSignal.timeout(5000),
    });
    await response.body?.cancel();
    return { ok: response.status === 400 || response.status === 401, httpStatus: response.status };
  } catch (cause) {
    if (!(cause instanceof TypeError) && cause?.name !== 'TimeoutError' && cause?.name !== 'AbortError') throw cause;
    return { ok: false };
  }
}

function decodeBinding(payload, owner, statusOnly) {
  if (payload === null || typeof payload !== 'object' || payload.botId !== owner.botId
    || !populated(payload.botName) || typeof payload.bound !== 'boolean') {
    throw new ChannelError('BINDING_INVALID');
  }
  const { botName, bound, topic, qrContent, expireAt } = payload;
  if (statusOnly) {
    if (bound ? !isTopic(topic) : topic !== null) throw new ChannelError('BINDING_INVALID');
    return { bound, botName, topic };
  }
  if (!bound && (!populated(qrContent) || qrContent.length > 2048
    || !Number.isSafeInteger(expireAt) || expireAt <= 0)) {
    throw new ChannelError('BINDING_INVALID');
  }
  return bound ? { bound, botName } : { bound, botName, qrContent, expireAt };
}

export function createBindingApi(config, fetchRequest = fetch, getAccessToken) {
  async function binding(owner, statusOnly) {
    const url = bindingUrl(config.apiBaseUrl, statusOnly ? '/status' : '');
    const fields = { userId: owner.userId, botId: owner.botId };
    if (config.channel) fields.channel = config.channel;
    const headers = { accept: 'application/json' };
    if (config.agent) headers['X-Bot-Agent'] = config.agent;
    const init = { method: statusOnly ? 'GET' : 'POST', headers };
    if (statusOnly) {
      url.search = new URLSearchParams(fields).toString();
    } else {
      headers['content-type'] = 'application/json';
      fields.botName = owner.botName;
      if (config.description) fields.description = config.description;
      init.body = JSON.stringify(fields);
    }
    const stage = statusOnly ? 'bindingStatus' : 'bindingStart';
    return decodeBinding(await request(url, init, stage, owner), owner, statusOnly);
  }

  async function request(url, init, stage, owner) {
    if (owner.userIdSource !== undefined) {
      if (url.protocol !== 'https:') throw new ChannelError('BINDING_HTTPS_REQUIRED', { details: { stage } });
      const token = await getAccessToken?.(owner);
      if (typeof token !== 'string' || !BEARER_TOKEN.test(token)) {
        throw new ChannelError('BINDING_TOKEN_UNAVAILABLE', { details: { stage } });
      }
      init.headers.authorization = 'Bearer ' + token;
    }
    let response;
    try {
      response = await fetchRequest(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(5000) });
    } catch (error) {
      if (!(error instanceof TypeError) && error?.name !== 'TimeoutError' && error?.name !== 'AbortError') throw error;
      throw new ChannelError('BINDING_OFFLINE', { cause: error, details: { stage } });
    }
    if (!response.ok) {
      throw new ChannelError(response.status >= 500 ? 'BINDING_OFFLINE' : 'BINDING_REJECTED', {
        details: { stage, upstreamStatus: response.status },
      });
    }
    try {
      return await response.json();
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      throw new ChannelError('BINDING_INVALID', { cause: error, details: { stage } });
    }
  }

  return {
    begin: (owner) => binding(owner, false),
    status: (owner) => binding(owner, true),
    async revoke(owner) {
      const { userId, botId } = owner;
      const payload = await request(bindingUrl(config.apiBaseUrl, '/revoke'), {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId, botId }),
      }, 'bindingRevoke', owner);
      if (typeof payload?.unbound !== 'boolean' || payload.botId !== botId) throw new ChannelError('BINDING_INVALID');
    },
  };
}
