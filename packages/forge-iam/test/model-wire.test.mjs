import test from 'node:test';
import assert from 'node:assert/strict';
import { modelFetchOptions, modelTransportDiagnostic, sanitizeModelTransport, trackModelAttempt } from '../src/model-transport.mjs';

const encoder = new TextEncoder();
const address = 'https://gateway.corp.example/v1';
const endpoint = `${address}/chat/completions`;

async function fetchModelResponse(source, init = {}) {
  const attempt = { calls: 0, check() {} };
  const dispatch = async function* () {
    const options = modelFetchOptions({
      async fetch(input, request) {
        assert.equal(input, endpoint);
        assert.equal(request.redirect, 'manual');
        assert.equal(request.headers.get('x-iam-token'), 'synthetic-iam-token');
        return source;
      },
    }, address, async () => 'synthetic-iam-token');
    yield await options.fetch(endpoint, { ...init, method: 'POST' });
  };
  const { value: response } = await trackModelAttempt(dispatch, attempt).next();
  return { attempt, response };
}

function sseResponse(body) {
  return new Response(body, {
    status: 200, statusText: 'OK',
    headers: { 'Content-Type': 'Text/Event-Stream; charset=utf-8', 'X-Request-Id': 'sse-1' },
  });
}

test('stream observation preserves bytes, response metadata and downstream backpressure', async t => {
  const chunks = ['\uFEFFdata: {"content":"回答"}\r\n\r\n', ': heartbeat\r', '\ndata: [D', 'ONE]\r\n\r', '\n'];
  let pulls = 0;
  let now = Date.UTC(2026, 11, 3);
  t.mock.method(Date, 'now', () => now);
  const upstream = new ReadableStream({
    pull(controller) {
      const chunk = chunks[pulls++];
      if (chunk === undefined) controller.close();
      else controller.enqueue(encoder.encode(chunk));
    },
  }, { highWaterMark: 0 });
  const source = sseResponse(upstream);
  Object.defineProperty(source, 'url', { value: endpoint });
  const { attempt, response } = await fetchModelResponse(source);
  assert.ok(response instanceof Response);
  assert.equal(response.status, 200);
  assert.equal(response.statusText, 'OK');
  assert.equal(response.url, source.url);
  assert.equal(response.headers, source.headers);
  assert.equal(pulls, 0);
  assert.ok(Number.isFinite(attempt.acceptedTick));

  const reader = response.body.getReader();
  for (const [index, chunk] of chunks.entries()) {
    now += 1000;
    const { value, done } = await reader.read();
    assert.equal(done, false);
    assert.equal(pulls, index + 1);
    assert.deepEqual(value, encoder.encode(chunk));
    assert.equal(attempt.lastWireAt, now);
    if (index < 3) assert.equal(attempt.wireEnd, undefined);
  }
  assert.equal((await reader.read()).done, true);
  assert.equal(attempt.wireEnd, 'done');
  assert.equal(attempt.failedAtTick, undefined);
  const diagnostic = modelTransportDiagnostic(attempt, true, false);
  assert.equal(diagnostic.ended, true);
  assert.equal(diagnostic.lastWireAt, new Date(now).toISOString());
  assert.equal(diagnostic.requestId, 'sse-1');
  assert.equal(diagnostic.lastEventAt, undefined);
});

test('EOF before a standalone marker reports ended=false', async () => {
  for (const body of ['data: [DONE]\n', ': data: [DONE]\n\n', 'data: [DONE]\ndata\n\n',
    'data:  [DONE]\n\n', 'data: [DONE]tail\n\n', `data: ${'x'.repeat(250_000)}[DONE]\n\n`]) {
    const { attempt, response } = await fetchModelResponse(sseResponse(body));
    assert.equal(await response.text(), body);
    assert.equal(attempt.wireEnd, 'eof');
    assert.ok(Number.isFinite(attempt.failedAtTick));
    const diagnostic = sanitizeModelTransport(modelTransportDiagnostic(attempt, false, false));
    assert.equal(diagnostic.ended, false);
    assert.equal(diagnostic.output, false);
  }
  const { attempt, response } = await fetchModelResponse(sseResponse('data:[DONE]\r\r'));
  await response.text();
  assert.equal(attempt.wireEnd, 'done');
});

test('body errors propagate unchanged and downstream cancellation reaches the source', async () => {
  const socket = Object.assign(new Error('synthetic socket error'), { code: 'ECONNRESET' });
  const cause = new Error('synthetic wire error', { cause: socket });
  let upstream;
  const source = sseResponse(new ReadableStream({ start(controller) { upstream = controller; } }));
  const { attempt, response } = await fetchModelResponse(source);
  const reader = response.body.getReader();
  const pending = reader.read();
  upstream.error(cause);
  await assert.rejects(pending, error => error === cause);
  assert.equal(attempt.wireEnd, 'error');
  assert.ok(Number.isFinite(attempt.failedAtTick));
  const failureDiagnostic = modelTransportDiagnostic(attempt, false, false);
  assert.equal(failureDiagnostic.ended, false);
  assert.equal(failureDiagnostic.fault, 'ECONNRESET');
  assert.ok(Number.isSafeInteger(failureDiagnostic.elapsedMs) && failureDiagnostic.elapsedMs >= 0);

  let cancellation;
  const attemptToCancel = await fetchModelResponse(sseResponse(new ReadableStream({
    cancel(reason) { cancellation = reason; },
  })));
  const cancelledReader = attemptToCancel.response.body.getReader();
  const cancelledRead = cancelledReader.read();
  await cancelledReader.cancel('consumer finished');
  assert.equal((await cancelledRead).done, true);
  assert.equal(cancellation, 'consumer finished');
  assert.equal(attemptToCancel.attempt.wireEnd, 'cancelled');
  assert.equal(attemptToCancel.attempt.failedAtTick, undefined);
  assert.equal(modelTransportDiagnostic(attemptToCancel.attempt, false, false).ended, undefined);

  const abort = new AbortController();
  const abortSource = sseResponse(new ReadableStream({
    start(controller) { abort.signal.addEventListener('abort', () => controller.error(abort.signal.reason)); },
  }));
  const aborted = await fetchModelResponse(abortSource, { signal: abort.signal });
  const abortedRead = aborted.response.body.getReader().read();
  abort.abort(cause);
  await assert.rejects(abortedRead, error => error === cause);
  assert.equal(aborted.attempt.wireEnd, 'cancelled');
});

test('response-body diagnostics retain only registered fault codes', async () => {
  for (const [code, expected] of [
    ['UND_ERR_BODY_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'],
    ['ECONNABORTED', 'ECONNABORTED'],
    ['ERR_STREAM_PREMATURE_CLOSE', 'ERR_STREAM_PREMATURE_CLOSE'],
    ['SYNTHETIC_UNKNOWN_CODE', undefined],
  ]) {
    const cause = Object.assign(new Error('synthetic read failure'), { code });
    const source = sseResponse(new ReadableStream({ pull(controller) { controller.error(cause); } }));
    const { attempt, response } = await fetchModelResponse(source);
    await assert.rejects(response.text(), error => error === cause);
    const diagnostic = sanitizeModelTransport(modelTransportDiagnostic(attempt, false, false));
    assert.equal(diagnostic.fault, expected);
  }
});

test('non-SSE response stays untouched and unknown wire evidence stays absent', async () => {
  const source = new Response('data: [DONE]\n\n');
  const { attempt, response } = await fetchModelResponse(source);
  assert.equal(response, source);
  assert.equal(await response.text(), 'data: [DONE]\n\n');
  assert.equal(attempt.wireEnd, undefined);
  const diagnostic = modelTransportDiagnostic(attempt, false, false);
  assert.equal(diagnostic.ended, undefined);
  assert.equal(diagnostic.wireIdleMs, undefined);
});

test('diagnostics measure content and wire silence with monotonic timestamps and whitelist fields', () => {
  const diagnostic = sanitizeModelTransport({
    ...modelTransportDiagnostic({
      calls: 1, status: 200, requestTick: 40, acceptedTick: 100, lastEventTick: 180, lastWireTick: 220.25, stepAttempt: 2,
      lastEventAt: Date.UTC(2026, 11, 3, 0, 0, 30), lastWireAt: Date.UTC(2026, 11, 3),
      failedAtTick: 270.75, wireEnd: 'eof',
    }, true, false),
    rawBody: 'synthetic body', secretHeader: 'synthetic header',
  });
  assert.deepEqual(diagnostic, {
    phase: 'response', status: 200, lastEventAt: '2026-12-03T00:00:30.000Z',
    lastWireAt: '2026-12-03T00:00:00.000Z', elapsedMs: 230, idleMs: 90, wireIdleMs: 50, stepAttempt: 2, ended: false,
    output: true, retrying: false,
  });
  const invalid = sanitizeModelTransport({
    phase: 'response', wireIdleMs: -1, lastWireAt: 'invalid', ended: 'false',
    elapsedMs: Number.MAX_VALUE, stepAttempt: 0, fault: 'synthetic raw fault',
  });
  assert.deepEqual(invalid, { phase: 'response', output: false, retrying: false });
});
