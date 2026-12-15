import { AsyncLocalStorage } from 'node:async_hooks';
import { IamError } from './errors.mjs';
import { gatewayResponseAuthFailure } from './gateway-failure.mjs';
import { DEFAULT_CONSUMER_TYPE, DEFAULT_CONSUMER_TYPE_HEADER, DEFAULT_IAM_TOKEN_HEADER } from './config.mjs';
import { RESERVED_REQUEST_HEADERS } from './header-contract.mjs';

const scope = new AsyncLocalStorage();
const modelCallScope = new AsyncLocalStorage();
const transportFaults = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET',
  'UND_ERR_BODY_TIMEOUT', 'ECONNABORTED', 'ERR_STREAM_PREMATURE_CLOSE',
]);
const safeTransportFault = code => transportFaults.has(code) ? code : undefined;
const completionReasons = new Set(['stop', 'end', 'length', 'function_call', 'tool_calls']);
const maxRetryAfterMs = 86_400_000;
// The gateway's own request id is the only join key its operators can search.
// It is opaque to the plugin, so the writer accepts a bounded safe charset only.
const MODEL_REQUEST_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const requestedId = headers => {
  const value = headers.get('x-request-id') ?? headers.get('request-id');
  return typeof value === 'string' && MODEL_REQUEST_ID.test(value) ? value : undefined;
};

const SSE_MEDIA_TYPE = /^text\/event-stream(?:\s*;|$)/iu;
const SSE_BOM = [0xef, 0xbb, 0xbf];
const SSE_DATA = 'data:';
const SSE_DONE = '[DONE]';

// Match one complete SSE event containing exactly one data field with [DONE].
// Track only prefix lengths and delimiters, including across byte boundaries.
function watchDoneEvent(attempt) {
  let bom = 0;
  let afterCr = false;
  let nonempty = false;
  let field = 0;
  let marker = 0;
  let optionalSpace = true;
  let eventData = 'none';
  return bytes => {
    if (attempt.wireEnd === 'done') return;
    for (const byte of bytes) {
      if (bom < SSE_BOM.length) {
        if (byte === SSE_BOM[bom]) {
          bom++;
          continue;
        }
        if (bom > 0) {
          nonempty = true;
          field = -1;
        }
        bom = SSE_BOM.length;
      }
      if (afterCr) {
        afterCr = false;
        if (byte === 0x0a) continue;
      }
      if (byte === 0x0a || byte === 0x0d) {
        if (!nonempty) {
          if (eventData === 'done') {
            attempt.wireEnd = 'done';
            return;
          }
          eventData = 'none';
        } else if (field === SSE_DATA.length || field === SSE_DATA.length - 1) {
          eventData = eventData === 'none' && marker === SSE_DONE.length ? 'done' : 'other';
        }
        afterCr = byte === 0x0d;
        nonempty = false;
        field = 0;
        marker = 0;
        optionalSpace = true;
        continue;
      }
      nonempty = true;
      if (field === -1) continue;
      if (field < SSE_DATA.length) {
        field = byte === SSE_DATA.charCodeAt(field) ? field + 1 : -1;
      } else if (optionalSpace && byte === 0x20) {
        optionalSpace = false;
      } else if (marker >= 0) {
        optionalSpace = false;
        marker = byte === SSE_DONE.charCodeAt(marker) ? marker + 1 : -1;
      }
    }
  };
}

function observeSseResponse(response, attempt, signal) {
  const upstream = response.body;
  if (!upstream || upstream.locked || !SSE_MEDIA_TYPE.test(response.headers.get('content-type') ?? '')) return response;
  const reader = upstream.getReader();
  const observe = watchDoneEvent(attempt);
  attempt.observingWire = true;
  let cancelled = false;
  const finishWire = end => {
    const result = signal?.aborted ? 'cancelled' : end;
    if (result === 'error' || (result === 'eof' && attempt.wireEnd !== 'done')) {
      attempt.failedAtTick ??= performance.now();
    }
    attempt.wireEnd ??= result;
  };
  const body = new ReadableStream({
    async pull(controller) {
      let packet;
      try { packet = await reader.read(); }
      catch (cause) {
        // This is a rejection from the upstream body, after the HTTP headers.
        if (cancelled) return;
        if (!signal?.aborted) attempt.fault = safeTransportFault((cause?.cause ?? cause)?.code);
        finishWire('error');
        reader.releaseLock();
        controller.error(cause);
        return;
      }
      if (cancelled) return;
      if (packet.done) {
        finishWire('eof');
        reader.releaseLock();
        controller.close();
        return;
      }
      if (packet.value.byteLength > 0) {
        attempt.lastWireAt = Date.now();
        attempt.lastWireTick = performance.now();
        observe(packet.value);
      }
      controller.enqueue(packet.value);
    },
    cancel(reason) {
      cancelled = true;
      finishWire('cancelled');
      return reader.cancel(reason).finally(() => reader.releaseLock());
    },
  }, { highWaterMark: 0 });

  // A constructed Response otherwise loses the fetch URL and headers guard.
  return Object.defineProperties(new Response(body, response), {
    headers: { value: response.headers },
    redirected: { value: response.redirected },
    type: { value: response.type },
    url: { value: response.url },
  });
}

function trackStream(storage, context, dispatch) {
  const iterator = storage.run(context, () => dispatch()[Symbol.asyncIterator]());
  // The lazy SDK runs at each pull, after the adapter's stream was created.
  return {
    [Symbol.asyncIterator]() { return this; },
    next: () => storage.run(context, () => iterator.next()),
    return: () => storage.run(context, () => iterator.return?.() ?? { done: true }),
  };
}

export const trackModelAttempt = (dispatch, attempt) => trackStream(scope, attempt, dispatch);
// Cordis waterfall next() retains the original request object. Use the lazy
// stream's execution context to share the call between the guard and adapter.
export const trackModelCall = (dispatch, call) => trackStream(modelCallScope, call, dispatch);
export const currentModelCall = () => modelCallScope.getStore();

// Read explicit protocol completion before the Host maps SDK events into ModelChunks.
export function observeModelCompletion(stream) {
  const attempt = scope.getStore();
  if (!attempt) return stream;
  return new Proxy(stream, {
    get(target, key) {
      if (key === Symbol.asyncIterator) return async function* () {
        for await (const event of target) {
          // The SDK surfaces content_filter as a terminal error, even on a clean EOF.
          const terminal = event.type === 'done' ? event.message : event.type === 'error' ? event.error : undefined;
          const reason = terminal?.rawStopReason;
          if (reason === 'content_filter') attempt.contentFiltered = true;
          else if (event.type === 'done' && completionReasons.has(reason)) attempt.protocolCompleted = true;
          yield event;
        }
      };
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

export function modelPreconnectFault(attempt) {
  if (attempt?.calls === 1 && attempt.status === undefined && attempt.failedBeforeSend) return attempt.fault;
  return undefined;
}

function isConnectFailure(error) {
  switch (error?.code) {
    case 'EAI_AGAIN': return error.syscall === 'getaddrinfo';
    case 'ECONNREFUSED':
    case 'ETIMEDOUT': return error.syscall === 'connect';
    case 'UND_ERR_CONNECT_TIMEOUT': return true;
    default: return false;
  }
}

export function retryAfterMillis(value) {
  if (!value) return undefined;
  const millis = /^\d{1,6}$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Number.isInteger(millis) && millis >= 0 && millis <= maxRetryAfterMs ? millis : undefined;
}

/**
 * Unbounded form used by callers that decide their own ceiling: a valid but very
 * long wait must stay distinguishable from "no hint at all", otherwise it would
 * silently fall back to a short local backoff.
 */
export function retryAfterHint(value) {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (!text) return undefined;
  const millis = /^\d{1,12}$/u.test(text) ? Number(text) * 1000 : Date.parse(text) - Date.now();
  if (!Number.isFinite(millis) || millis < 0) return undefined;
  return Math.round(millis);
}

/**
 * @param {Record<string, unknown>} options
 * @param {string} baseURL
 * @param {() => Promise<string>} resolveIamToken
 * @param {{ tokenHeader?: string, consumerHeader?: string, consumerType?: string }} [identity]
 *   Header names stay configurable so a gateway change is a config change rather
 *   than a code change; the defaults are what the deployed gateway accepts.
 */
export function modelFetchOptions(options, baseURL, resolveIamToken, identity = {}) {
  const reserved = new Set(RESERVED_REQUEST_HEADERS.map(name => name.toLowerCase()));
  const safeIdentityName = name => typeof name === 'string' && name.length > 0 && !reserved.has(name.toLowerCase())
    ? name : undefined;
  let tokenHeader = safeIdentityName(identity.tokenHeader) ?? DEFAULT_IAM_TOKEN_HEADER;
  let consumerHeader = safeIdentityName(identity.consumerHeader) ?? DEFAULT_CONSUMER_TYPE_HEADER;
  if (tokenHeader.toLowerCase() === consumerHeader.toLowerCase()) {
    tokenHeader = DEFAULT_IAM_TOKEN_HEADER;
    consumerHeader = DEFAULT_CONSUMER_TYPE_HEADER;
  }
  const consumerType = identity.consumerType ?? DEFAULT_CONSUMER_TYPE;
  const attempt = scope.getStore();
  const directFetch = options?.fetch === undefined;
  const fetcher = options?.fetch ?? globalThis.fetch;
  const endpoint = `${baseURL.replace(/\/$/, '')}/chat/completions`;
  return {
    ...options,
    maxRetries: 0,
    async fetch(input, init) {
      const requestInput = input instanceof Request;
      const url = requestInput ? input.url : String(input);
      const method = init?.method ?? (requestInput ? input.method : null);
      const signal = init?.signal ?? (requestInput ? input.signal : undefined);
      const send = async (token) => {
        attempt?.check();
        signal?.throwIfAborted();
        if (typeof token !== 'string' || !token.trim()) {
          throw new IamError('IAM_LOGIN_REQUIRED', 'Model IAM access token is unavailable');
        }
        const outgoing = new Headers(init?.headers ?? (requestInput ? input.headers : undefined));
        outgoing.set(tokenHeader, token);
        outgoing.set(consumerHeader, consumerType);
        // Following a redirect could disclose the credentials or send a second
        // request after the gateway accepted the first one.
        const request = { ...init, headers: outgoing, redirect: 'manual' };
        if (!attempt) return fetcher(input, request);
        attempt.calls++;
        attempt.requestTick = performance.now();
        attempt.sent?.();
        attempt.failedBeforeSend = false;
        try {
          const response = await fetcher(input, request);
          attempt.status = response.status;
          attempt.onStatus?.(response.status);
          attempt.retryAfterMs = retryAfterMillis(response.headers.get('retry-after'));
          if (response.ok) {
            attempt.acceptedTick ??= performance.now();
            attempt.requestId ??= requestedId(response.headers);
            attempt.accept?.();
            return observeSseResponse(response, attempt, signal);
          }
          if (response.status === 401) {
            attempt.authFailure = await gatewayResponseAuthFailure(response);
            if (attempt.authFailure === 'ENTERPRISE_GATEWAY_CREDENTIAL_REVOKED') attempt.revoke?.();
          }
          return response;
        } catch (cause) {
          const socket = cause?.cause ?? cause;
          const connectErrors = socket instanceof AggregateError ? socket.errors : [socket];
          // A Request can carry a dispatcher even when init does not supply one.
          attempt.failedBeforeSend = directFetch && !requestInput
            && request.dispatcher === undefined && !signal?.aborted
            && Array.isArray(connectErrors) && connectErrors.length > 0 && connectErrors.every(isConnectFailure);
          const fault = (attempt.failedBeforeSend ? connectErrors[0] : socket)?.code;
          attempt.fault = safeTransportFault(fault);
          // Publish the proof before the SDK handles the failure: the Host's
          // deadline can expire while the SDK is still unwinding.
          if (modelPreconnectFault(attempt)) attempt.restoreSent?.();
          throw cause;
        }
      };
      try {
        signal?.throwIfAborted();
        if (url !== endpoint || method !== 'POST') throw new IamError('IAM_MODEL_CONTEXT_CHANGED', 'Model transport binding changed');
        // Both token paths enter send(), which rechecks the attempt and
        // cancellation after token resolution and immediately before fetch.
        if (attempt?.withDispatchAccessToken) return await attempt.withDispatchAccessToken(send, signal);
        attempt?.check();
        return await send(await resolveIamToken?.());
      } catch (cause) {
        // SDKs may wrap this failure. Preserve a verified local refusal before
        // the first network call, without reclassifying a transport error.
        if (attempt?.calls === 0) attempt.refuse?.(cause);
        throw cause;
      }
    },
  };
}

export function modelTransportDiagnostic(attempt, output, retrying) {
  if (!attempt?.calls) return undefined;
  const failureTick = attempt.failedAtTick ?? performance.now();
  const contentTick = attempt.lastEventTick ?? attempt.acceptedTick;
  const wireTick = attempt.lastWireTick ?? (attempt.observingWire ? attempt.acceptedTick : undefined);
  const { lastEventAt, lastWireAt, wireEnd } = attempt;
  return {
    phase: attempt.status === undefined ? (modelPreconnectFault(attempt) ? 'before-send' : 'unknown') : 'response',
    status: attempt.status, retryAfterMs: attempt.retryAfterMs, fault: attempt.fault, output, retrying,
    ...(Number.isFinite(attempt.requestTick) ? { elapsedMs: Math.max(0, Math.floor(failureTick - attempt.requestTick)) } : {}),
    ...(Number.isSafeInteger(attempt.stepAttempt) && attempt.stepAttempt > 0 ? { stepAttempt: attempt.stepAttempt } : {}),
    ...(Number.isFinite(lastEventAt) ? { lastEventAt: new Date(lastEventAt).toISOString() } : {}),
    ...(Number.isFinite(contentTick) ? { idleMs: Math.max(0, Math.floor(failureTick - contentTick)) } : {}),
    ...(Number.isFinite(lastWireAt) ? { lastWireAt: new Date(lastWireAt).toISOString() } : {}),
    ...(Number.isFinite(wireTick) ? { wireIdleMs: Math.max(0, Math.floor(failureTick - wireTick)) } : {}),
    ...(wireEnd === 'done' || wireEnd === 'eof' || wireEnd === 'error' ? { ended: wireEnd === 'done' } : {}),
    ...(typeof attempt.requestId === 'string' ? { requestId: attempt.requestId } : {}),
  };
}

const diagnosticTimestamp = value => typeof value === 'string' && value.length <= 32 ? Date.parse(value) : NaN;

export function sanitizeModelTransport(transport) {
  if (!['before-send', 'response', 'unknown'].includes(transport?.phase)) return undefined;
  const { phase, fault, status, retryAfterMs, output, retrying, elapsedMs, stepAttempt, lastEventAt, idleMs, lastWireAt, wireIdleMs, ended, requestId } = transport;
  const lastEvent = diagnosticTimestamp(lastEventAt);
  const lastWire = diagnosticTimestamp(lastWireAt);
  return {
    phase,
    ...(transportFaults.has(fault) ? { fault } : {}),
    ...(Number.isInteger(status) && status >= 100 && status <= 599 ? { status } : {}),
    ...(Number.isInteger(retryAfterMs) && retryAfterMs >= 0 && retryAfterMs <= maxRetryAfterMs ? { retryAfterMs } : {}),
    ...(Number.isSafeInteger(elapsedMs) && elapsedMs >= 0 ? { elapsedMs } : {}),
    ...(Number.isSafeInteger(stepAttempt) && stepAttempt > 0 ? { stepAttempt } : {}),
    ...(Number.isFinite(lastEvent) ? { lastEventAt: new Date(lastEvent).toISOString() } : {}),
    ...(Number.isInteger(idleMs) && idleMs >= 0 ? { idleMs } : {}),
    ...(Number.isFinite(lastWire) ? { lastWireAt: new Date(lastWire).toISOString() } : {}),
    ...(Number.isInteger(wireIdleMs) && wireIdleMs >= 0 ? { wireIdleMs } : {}),
    ...(typeof ended === 'boolean' ? { ended } : {}),
    ...(typeof requestId === 'string' && MODEL_REQUEST_ID.test(requestId) ? { requestId } : {}),
    output: output === true,
    retrying: retrying === true,
  };
}
