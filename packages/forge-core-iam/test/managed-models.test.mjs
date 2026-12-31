import test from 'node:test';
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import iamManifest from '../package.json' with { type: 'json' };
import { IamError } from '../src/errors.mjs';
import { applyModelOptions, buildThinkingLevelMap, computeCompactionBudget, createManagedModelRuntime, createNativeGatewayAdapter, DEFAULT_COMPACTION_BUDGET, MIN_CONTEXT_WINDOW, validateManagedModels } from '../src/managed-models.mjs';
import { createModelFailureLogger } from '../src/model-failure-log.mjs';
import { beginObservation } from '../src/model-observation.mjs';

const configuration = { baseURL: 'https://gateway.corp.example/v1' };
function fixture({ gatewayBaseURL = configuration.baseURL, connectionKey, ...overrides } = {}) {
  let view = {
    state: 'ready', principal: 'person-a', accessExpiresAt: new Date(Date.now() + 60000).toISOString(),
    gatewayCredential: { state: 'configured', matchesAccount: true }
  };
  const listeners = new Set();
  let selection = overrides.selection ?? null;
  let authGeneration = 0;
  let selectionGeneration = 0;
  let sessionGeneration = 0;
  const iam = {
    getView: () => structuredClone(view),
    async readModelSelection() {
      return selection
        ? { subject: 'person-a', saved: true, ...structuredClone(selection) }
        : { subject: 'person-a', saved: false, models: {}, defaultModelId: null };
    },
    async saveModelSelection(next) {
      selectionGeneration += 1;
      selection = {
        models: structuredClone(next.models ?? {}), defaultModelId: next.defaultModelId ?? null,
        ...(next.manual?.length ? { manual: structuredClone(next.manual) } : {}),
      };
      return { subject: 'person-a', ...structuredClone(selection) };
    },
    getModelAccessEpoch: () => `${authGeneration}:${sessionGeneration}:${selectionGeneration}`,
    getModelAuthorizationEpoch: () => `${authGeneration}:${sessionGeneration}:synthetic-login-${sessionGeneration}`,
    getModelSessionIdentity: () => `${sessionGeneration}:synthetic-login-${sessionGeneration}`,
    async resolveGatewayConnection() {
      return { baseURL: gatewayBaseURL, key: connectionKey ?? 'synthetic-only', generation: 'one', subject: view.principal };
    },
    async *watch(signal) {
      yield structuredClone(view);
      while (!signal.aborted) {
        const value = await new Promise(resolve => {
          const receive = () => { cleanup(); resolve(structuredClone(view)); };
          const abort = () => { cleanup(); resolve(null); };
          const cleanup = () => { listeners.delete(receive); signal.removeEventListener('abort', abort); };
          listeners.add(receive); signal.addEventListener('abort', abort, { once: true });
        });
        if (value) yield value;
      }
    },
  };
  const events = []; let adapter; let guard; let finishHook; let calls = 0; let credential;
  const host = {
    llm: { registerAdapter(routes, value) { adapter = value; return () => events.push('dispose'); } },
    on(name, callback) {
      if (name === 'llm/stream') guard = callback;
      if (name === 'agent/request-finish') finishHook = callback;
      return () => { };
    },
    emit(name) { events.push(name); }
  };
  const backend = {
    providerInfo: id => ({ id, name: '企业模型' }), providerRetryPolicy: () => undefined,
    imageRequestPricing: () => undefined, imageRequestTarget: (_p, _m, i) => i,
    async resolveModel(provider, model) { return { provider, id: model, name: model }; },
    async prepareCall(provider, model) { return { model: await this.resolveModel(provider, model), stream: o => this.stream(o) }; },
    async *stream(options) { calls++; credential = await options.resolveKey(); yield { type: 'text', text: 'ok' }; yield { type: 'finish', reason: { kind: 'stop' } }; },
  };
  const runtime = createManagedModelRuntime({
    host, iam, config: { defaultProvider: 'enterprise', managedModels: { baseURL: gatewayBaseURL } },
    fetch: async (url, init) => {
      assert.equal(url, gatewayBaseURL + '/models');
      assert.equal(init.headers.authorization, 'Bearer synthetic-only');
      assert.equal(init.redirect, 'error');
      return new Response(JSON.stringify({ data: [{ id: 'enterprise-chat' }] }));
    },
    requestHeaders: async () => ({}),
    ...overrides,
    createAdapter: overrides.createAdapter ?? (async ({ resolveKey }) => new Proxy(backend, {
      get(target, key) {
        if (key === 'stream') return options => target.stream({ ...options, resolveKey });
        if (key === 'prepareCall') return async (provider, model) => ({ model: await target.resolveModel(provider, model), stream: options => target.stream({ ...options, resolveKey }) });
        return typeof target[key] === 'function' ? target[key].bind(target) : target[key];
      }
    }))
  });
  return {
    iam, runtime, events, get adapter() { return adapter; }, get guard() { return guard; }, get finishHook() { return finishHook; }, get calls() { return calls; }, get credential() { return credential; },
    get selection() { return selection; }, get selectionWrites() { return selectionGeneration; },
    cancelSignIn() { authGeneration++; },
    change(next, { newSession = false } = {}) {
      if (newSession) sessionGeneration++;
      view = { ...view, ...next };
      for (const listener of [...listeners]) listener();
    }
  };
}
const chunks = async stream => { const result = []; for await (const chunk of stream) result.push(chunk); return result; };
const options = { provider: 'enterprise', model: 'enterprise-chat', messages: [] };
const tick = () => new Promise(resolve => setImmediate(resolve));

test('model speed uses the first output delta and the last cumulative usage, without changing the stream', async t => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const reports = [];
  const frames = [
    [100, { type: 'text-delta', text: '' }],
    [800, { type: 'reasoning-delta', text: 'private-thought' }],
    [1100, { type: 'usage', usage: { outputTokens: 7 } }],
    [1200, { type: 'text-delta', text: 'private-text' }],
    [3600, { type: 'usage', usage: { outputTokens: 60, inputTokens: 999, reasoningTokens: 5 } }],
    [3800, { type: 'finish', reason: { kind: 'stop' } }],
  ];
  const f = fixture({
    beginModelObservation: () => row => reports.push(row),
    createAdapter: async () => ({
      resolveModel: async (provider, model) => ({ provider, id: model, name: model }),
      async *stream() { for (const [at, chunk] of frames) { now = at; yield chunk; } },
    }),
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  const prepared = await f.adapter.prepareCall(options.provider, options.model);
  assert.deepEqual(await chunks(prepared.stream(options)), frames.map(([, chunk]) => chunk));
  assert.deepEqual(reports, [{
    model_id: options.model, purpose: 'inference', outcome: 'success', retry_count: 0,
    first_response_ms: 800, duration_ms: 3800, output_tokens: 60, decode_ms: 3000,
  }]);
});

test('model speed keeps the first delta across retries but never reuses discarded usage', () => {
  for (const output of [undefined, 21]) {
    let now = 0;
    const reports = [];
    const observation = beginObservation(() => row => reports.push(row), options, () => now);
    observation.sent();
    now = 100;
    observation.first();
    observation.usage(9);
    observation.finish({ kind: 'error', failure: { code: 'STREAM_CLOSED' } }, true);
    now = 500;
    observation.resume();
    observation.sent();
    observation.first();
    if (output !== undefined) observation.usage(output);
    now = 1100;
    observation.finish({ kind: 'stop' });
    assert.deepEqual(reports, [{
      model_id: options.model, purpose: 'inference', retry_count: 1, outcome: 'success', first_error_code: 'stream',
      first_response_ms: 100, duration_ms: 1100, ...(output === undefined ? {} : { output_tokens: output, decode_ms: 1000 }),
    }]);
  }
});

test('model speed omits both counters on invalid samples without dropping the original observation', () => {
  for (const [tokens, first, kind, outcome] of [
    [10, undefined, 'stop', 'success'], [10, 500, 'stop', 'success'], [10, 20, 'aborted', 'cancelled'],
    [10, 20, 'error', 'failed'], [10, 20, undefined, 'unknown'],
    ...[undefined, null, '10', NaN, Infinity, 0, -1, 1.5, 2 ** 31].map(value => [value, 20, 'stop', 'success']),
  ]) {
    let now = 0;
    const reports = [];
    const observation = beginObservation(() => row => reports.push(row), options, () => now);
    if (first !== undefined) { now = first; observation.first(); }
    observation.usage(tokens);
    now = 500;
    observation.finish(kind && { kind });
    assert.equal(reports.length, 1);
    assert.equal(reports[0].outcome, outcome);
    assert.equal(reports[0].duration_ms, 500);
    assert.ok(!('output_tokens' in reports[0]) && !('decode_ms' in reports[0]));
  }
});

test('managed gateway configuration accepts HTTP on any host and rejects invalid addresses', () => {
  assert.equal(validateManagedModels(configuration).issues, undefined);
  assert.equal(validateManagedModels({ ...configuration, baseURL: 'http://gateway.corp.example/v1' }).issues, undefined);
  assert.equal(validateManagedModels({ ...configuration, baseURL: 'http://127.0.0.1:8000/v1' }).issues, undefined);
  for (const candidate of [
    { ...configuration, baseURL: credentialURL() },
    { ...configuration, baseURL: 'ftp://gateway.corp.example/v1' },
    { ...configuration, apiKey: 'synthetic' },
    { ...configuration, models: [{ id: 'same' }, { id: 'same' }] },
  ]) {
    assert.ok(validateManagedModels(candidate).issues);
  }
});

test('login advertises approved models; request takes account credential, not a standalone key', async t => {
  const f = fixture(); t.after(() => f.runtime.dispose()); await f.runtime.ready;
  assert.deepEqual((await f.adapter.listModels('enterprise')).map(m => m.id), ['enterprise-chat']);
  const prepared = await f.adapter.prepareCall(options.provider, options.model);
  const result = await chunks(prepared.stream(options));
  assert.equal(result[0].text, 'ok'); assert.equal(f.calls, 1); assert.equal(f.credential, 'synthetic-only');
});

test('a remote HTTP gateway fetches the model catalogue and prepares an authorized call', async t => {
  const f = fixture({ gatewayBaseURL: 'http://gateway.corp.example/v1' });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  assert.deepEqual((await f.adapter.listModels('enterprise')).map(m => m.id), ['enterprise-chat']);
  const prepared = await f.adapter.prepareCall(options.provider, options.model);
  const result = await chunks(prepared.stream(options));
  assert.equal(result[0].text, 'ok');
  assert.equal(f.credential, 'synthetic-only');
});

test('logout hides models and denies prepared calls with login message without invoking transport', async t => {
  const f = fixture(); t.after(() => f.runtime.dispose()); await f.runtime.ready;
  const prepared = await f.adapter.prepareCall(options.provider, options.model);
  f.change({ state: 'signed-out', principal: null }); await tick();
  assert.deepEqual(await f.adapter.listModels('enterprise'), []);
  const result = await chunks(prepared.stream(options));
  assert.equal(result.at(-1).reason.failure.code, 'IAM_LOGIN_REQUIRED');
  assert.match(result.at(-1).reason.failure.message, /重新登录/);
  assert.equal(f.calls, 0); assert.ok(f.events.includes('llm/adapters-updated'));
});

test('all-route waterfall refuses standalone providers and unknown enterprise model IDs', async t => {
  const f = fixture(); t.after(() => f.runtime.dispose()); await f.runtime.ready;
  for (const request of [{ ...options, provider: 'standalone' }, { ...options, model: 'unapproved' }]) {
    const result = await chunks(f.guard(request, () => { throw new Error('must not dispatch'); }));
    assert.equal(result.at(-1).reason.failure.code, 'ENTERPRISE_MODEL_NOT_ALLOWED');
  }
});

test('expiry, credential removal and account replacement invalidate captured calls', async t => {
  for (const next of [{ accessExpiresAt: Date.now() - 1 }, { gatewayCredential: { state: 'unconfigured' } }, { principal: 'person-b' }]) {
    const f = fixture(); t.after(() => f.runtime.dispose()); await f.runtime.ready;
    const prepared = await f.adapter.prepareCall(options.provider, options.model);
    f.change(next); await tick();
    const result = await chunks(prepared.stream(options));
    assert.equal(result.at(-1).reason.kind, 'error'); assert.equal(f.calls, 0);
  }
});

test('signed-out discovery makes no network request and returns a sign-in error', async t => {
  let requests = 0;
  const f = fixture({ fetch: async () => { requests++; return new Response('{"data":[]}'); } });
  t.after(() => f.runtime.dispose());
  f.change({ state: 'signed-out', principal: null }); await f.runtime.ready;
  await assert.rejects(f.runtime.refresh(), { code: 'IAM_LOGIN_REQUIRED' });
  assert.equal(requests, 0);
});

test('a discovery response arriving after logout cannot repopulate the catalogue', async t => {
  const pending = Promise.withResolvers(); const entered = Promise.withResolvers();
  const f = fixture({ fetch: async () => { entered.resolve(); return pending.promise; } });
  t.after(() => f.runtime.dispose()); await entered.promise;
  f.change({ state: 'signed-out', principal: null });
  pending.resolve(new Response('{"data":[{"id":"enterprise-chat"}]}')); await f.runtime.ready;
  assert.deepEqual(await f.adapter.listModels('enterprise'), []);
  assert.deepEqual(f.runtime.getView().models, []);
});

test('model-list errors are classified without returning gateway response bodies', async t => {
  for (const [status, body, code] of [[401, 'private-body', 'ENTERPRISE_GATEWAY_CREDENTIAL_REJECTED'],
  [403, 'private-body', 'ENTERPRISE_GATEWAY_FORBIDDEN'],
  [429, 'private-body', 'ENTERPRISE_GATEWAY_RATE_LIMIT'],
  [400, 'private-body', 'ENTERPRISE_GATEWAY_REQUEST_REJECTED'],
  [404, 'private-body', 'ENTERPRISE_GATEWAY_REQUEST_REJECTED'],
  [200, '{"data":[{"id":"same"},{"id":"same"}]}', 'ENTERPRISE_MODEL_CATALOG_INVALID'],
  [200, 'not-json-private-body', 'ENTERPRISE_MODEL_CATALOG_INVALID']]) {
    const f = fixture({ fetch: async () => new Response(body, { status }) });
    t.after(() => f.runtime.dispose()); await f.runtime.ready;
    assert.equal(f.runtime.getView().error, code);
    assert.equal(JSON.stringify(f.runtime.getView()).includes('private-body'), false);
    assert.deepEqual(await f.adapter.listModels('enterprise'), []);
  }
});

test('catalogue identifiers are opaque, not a narrowed charset', async () => {
  const data = [{ id: 'gpt-4o@2024-08-06' }, { id: '模型-1' }, { id: 'claude-3-5-sonnet+v2' }];
  const f = fixture({ fetch: async () => new Response(JSON.stringify({ data })) });
  try {
    await f.runtime.ready;
    const ids = f.runtime.getView().models.map(model => model.id);
    assert.deepEqual(ids.sort(), data.map(entry => entry.id).sort());
  } finally {
    await f.runtime.dispose();
  }
});

test('over-limit entries are truncated and counted instead of rejected', async () => {
  const ids = Array.from({ length: 504 }, (_, index) => `bulk-${String(index).padStart(3, '0')}`);
  const f = fixture({ fetch: async () => new Response(JSON.stringify({ data: ids.map(id => ({ id })) })) });
  try {
    await f.runtime.ready;
    const view = f.runtime.getView();
    assert.equal(view.catalogTruncated, 4);
    assert.deepEqual(view.models.map(model => model.id), ids.slice(0, 500));
  } finally {
    await f.runtime.dispose();
  }
});

test('the retained subset does not depend on the gateway response order', async () => {
  const ids = Array.from({ length: 503 }, (_, index) => `model-${String(index).padStart(4, '0')}`);
  const read = async data => {
    const f = fixture({ fetch: async () => new Response(JSON.stringify({ data })) });
    try {
      await f.runtime.ready;
      return f.runtime.getView().models.map(model => model.id);
    } finally {
      await f.runtime.dispose();
    }
  };
  const ascending = await read(ids.map(id => ({ id })));
  const descending = await read([...ids].reverse().map(id => ({ id })));
  assert.deepEqual(descending, ascending);
  assert.deepEqual(ascending, ids.slice(0, 500));
});

test('logout aborts a live transport and prevents a late chunk from being delivered', async t => {
  let requestSignal;
  const entered = Promise.withResolvers();
  const f = fixture({
    createAdapter: async () => ({
      async *stream(options) {
        requestSignal = options.signal; yield { type: 'text-delta', text: 'first' }; entered.resolve();
        await new Promise(resolve => requestSignal.addEventListener('abort', resolve, { once: true }));
        yield { type: 'text-delta', text: 'must-not-deliver' };
      },
    })
  });
  t.after(() => f.runtime.dispose()); await f.runtime.ready;
  const iterator = f.adapter.stream(options)[Symbol.asyncIterator]();
  assert.equal((await iterator.next()).value.text, 'first');
  const pending = iterator.next(); await entered.promise;
  f.change({ state: 'signed-out', principal: null });
  const result = await pending;
  assert.equal(requestSignal.aborted, true);
  assert.equal(result.value.reason.failure.code, 'IAM_LOGIN_REQUIRED');
  await iterator.return();
});

test('a refreshed session reloads the standard catalogue and can make a new call', async t => {
  const f = fixture(); t.after(() => f.runtime.dispose()); await f.runtime.ready;
  f.change({ accessExpiresAt: new Date(Date.now() + 120000).toISOString() }); await tick();
  await f.runtime.refresh();
  assert.equal((await f.adapter.listModels('enterprise')).length, 1);
  assert.equal((await chunks(f.adapter.stream(options))).at(-1).reason.kind, 'stop');
});

test('transport authentication failure differs from IAM logout and does not replay', async t => {
  let dispatches = 0;
  const f = fixture({
    createAdapter: async () => ({
      async *stream() {
        dispatches++; yield { type: 'finish', reason: { kind: 'error', failure: { code: 'AUTH', message: 'private-body' } } };
      }
    })
  });
  t.after(() => f.runtime.dispose()); await f.runtime.ready;
  const result = await chunks(f.adapter.stream(options));
  assert.equal(result.at(-1).reason.failure.code, 'ENTERPRISE_GATEWAY_CREDENTIAL_REJECTED');
  assert.equal(JSON.stringify(result).includes('private-body'), false); assert.equal(dispatches, 1);
});

test('a revoked credential is remembered and never replayed', async t => {
  let dispatches = 0; let fetches = 0;
  const f = fixture({
    fetch: async () => { fetches++; return new Response(JSON.stringify({ data: [{ id: 'enterprise-chat' }] })); },
    createAdapter: async () => ({
      async *stream() {
        dispatches++;
        yield { type: 'finish', reason: { kind: 'error', failure: { status: 401, responseBody: JSON.stringify({ error: { code: 'credential_revoked' } }) } } };
      }
    })
  });
  t.after(() => f.runtime.dispose()); await f.runtime.ready;
  const first = await chunks(f.adapter.stream(options));
  assert.equal(first.at(-1).reason.failure.code, 'ENTERPRISE_GATEWAY_CREDENTIAL_REVOKED');
  const second = await chunks(f.adapter.stream(options));
  assert.equal(second.at(-1).reason.failure.code, 'ENTERPRISE_GATEWAY_CREDENTIAL_REVOKED');
  assert.equal(dispatches, 1);
  const fetched = fetches;
  await f.runtime.refresh().catch(() => { }); await tick();
  assert.equal(fetches, fetched);
  assert.equal(f.runtime.getView().error, 'ENTERPRISE_GATEWAY_CREDENTIAL_REVOKED');
  f.change({ state: 'expired', accessExpiresAt: Date.now() - 1 });
  await tick();
  f.change({ state: 'error', principal: null });
  await tick();
  f.change({ state: 'ready', principal: 'person-a', accessExpiresAt: Date.now() + 60000 }, { newSession: true });
  await tick();
  assert.equal(fetches, fetched);
  assert.deepEqual(await f.adapter.listModels('enterprise'), []);
  assert.equal(f.runtime.getView().error, 'ENTERPRISE_GATEWAY_CREDENTIAL_REVOKED');
});

test('a rejected request is not reported as an unreachable gateway', async t => {
  // The status sits in a different place per SDK: plain `status`, an AI SDK
  // `statusCode`, a response object, or one level deeper after a transport retry.
  const shapes = status => [
    { status },
    { statusCode: status },
    { response: { status } },
    { cause: { statusCode: status } },
  ];
  for (const [status, code] of [[400, 'ENTERPRISE_GATEWAY_REQUEST_REJECTED'], [404, 'ENTERPRISE_GATEWAY_REQUEST_REJECTED'], [429, 'ENTERPRISE_GATEWAY_RATE_LIMIT'], [503, 'ENTERPRISE_GATEWAY_UNAVAILABLE']]) {
    for (const shape of shapes(status)) {
      const f = fixture({
        createAdapter: async () => ({
          async *stream() { throw Object.assign(new Error('private-body'), shape); }
        })
      });
      t.after(() => f.runtime.dispose()); await f.runtime.ready;
      const result = await chunks(f.adapter.stream(options));
      assert.equal(result.at(-1).reason.failure.code, code, JSON.stringify(shape));
      assert.equal(JSON.stringify(result).includes('private-body'), false);
    }
  }
});

test('a rate limit or exhausted quota reported as an error code is not reported as an unreachable gateway', async t => {
  for (const [thrownCode, code] of [['RATE_LIMIT', 'ENTERPRISE_GATEWAY_RATE_LIMIT'], ['QUOTA', 'ENTERPRISE_GATEWAY_QUOTA_EXHAUSTED']]) {
    const f = fixture({
      createAdapter: async () => ({
        async *stream() { throw Object.assign(new Error('private-body'), { code: thrownCode }); }
      })
    });
    t.after(() => f.runtime.dispose()); await f.runtime.ready;
    const result = await chunks(f.adapter.stream(options));
    assert.equal(result.at(-1).reason.failure.code, code, thrownCode);
  }
});

test('an unrecognised failure is neither called unreachable nor rejected', async t => {
  // A gateway swap or SDK upgrade can introduce a code this build never saw.
  // Guessing "cannot connect" sent the user to check a network that was fine.
  for (const shape of [{}, { status: 'not-a-number' }, { cause: {} }, { code: 'SOMETHING_NEW' }, { code: 'UNKNOWN' }]) {
    const f = fixture({
      createAdapter: async () => ({
        async *stream() { throw Object.assign(new Error('private-body'), shape); }
      })
    });
    t.after(() => f.runtime.dispose()); await f.runtime.ready;
    const result = await chunks(f.adapter.stream(options));
    assert.equal(result.at(-1).reason.failure.code, 'ENTERPRISE_GATEWAY_CALL_FAILED', JSON.stringify(shape));
  }
});

test('only evidence of unreachability is reported as an unreachable gateway', async t => {
  for (const shape of [
    Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }),
    { code: 'NETWORK' },
    { code: 'TIMEOUT' },
    { code: 'SERVER_ERROR' },
    { statusCode: 503 },
  ]) {
    const f = fixture({
      createAdapter: async () => ({
        async *stream() { throw Object.assign(new Error('private-body'), shape); }
      })
    });
    t.after(() => f.runtime.dispose()); await f.runtime.ready;
    const result = await chunks(f.adapter.stream(options));
    assert.equal(result.at(-1).reason.failure.code, 'ENTERPRISE_GATEWAY_UNAVAILABLE', JSON.stringify(shape));
  }
});

test('a gateway error body decides the class when the code table cannot', async t => {
  // Shapes seen in the wild: OpenAI `error.code`, RFC 9457 `type`, LiteLLM
  // router cooldowns, and a body embedded in the error message.
  const cases = [
    [{ statusCode: 429, responseBody: '{"error":{"code":"insufficient_quota"}}' }, 'ENTERPRISE_GATEWAY_QUOTA_EXHAUSTED'],
    [{ statusCode: 429, responseBody: '{"error":{"type":"rate_limit_exceeded"}}' }, 'ENTERPRISE_GATEWAY_RATE_LIMIT'],
    [{ statusCode: 429, message: '429: {"code":"model_cooldown","last_upstream_error":"x"}' }, 'ENTERPRISE_GATEWAY_QUOTA_EXHAUSTED'],
    [{ message: '400: {"error":{"code":"context_length_exceeded"}}' }, 'ENTERPRISE_GATEWAY_REQUEST_REJECTED'],
    [{ responseBody: '{"type":"https://example.test/problems/quota-exceeded"}' }, 'ENTERPRISE_GATEWAY_QUOTA_EXHAUSTED'],
    [{ code: 'SOMETHING_NEW', statusCode: 503 }, 'ENTERPRISE_GATEWAY_UNAVAILABLE'],
    [{ code: 'SOMETHING_NEW', responseBody: '{"error":{"code":"never_seen_before"}}' }, 'ENTERPRISE_GATEWAY_CALL_FAILED'],
  ];
  for (const [shape, code] of cases) {
    const f = fixture({
      createAdapter: async () => ({
        async *stream() { throw Object.assign(new Error('private-body'), shape); }
      })
    });
    t.after(() => f.runtime.dispose()); await f.runtime.ready;
    const result = await chunks(f.adapter.stream(options));
    assert.equal(result.at(-1).reason.failure.code, code, JSON.stringify(shape));
    assert.equal(JSON.stringify(result).includes('insufficient_quota'), false);
    assert.equal(JSON.stringify(result).includes('private-body'), false);
  }
});

test('a request the gateway rejects is not reported as an unreachable gateway', async t => {
  for (const [chunkCode, code] of [['INVALID_REQUEST', 'ENTERPRISE_GATEWAY_REQUEST_REJECTED'], ['RATE_LIMIT', 'ENTERPRISE_GATEWAY_RATE_LIMIT'], ['QUOTA', 'ENTERPRISE_GATEWAY_QUOTA_EXHAUSTED']]) {
    const f = fixture({
      createAdapter: async () => ({
        async *stream() { yield { type: 'finish', reason: { kind: 'error', failure: { code: chunkCode, message: 'private-body' } } }; }
      })
    });
    t.after(() => f.runtime.dispose()); await f.runtime.ready;
    const result = await chunks(f.adapter.stream(options));
    assert.equal(result.at(-1).reason.failure.code, code);
    assert.equal(JSON.stringify(result).includes('private-body'), false);
  }
});

test('an unsupported reasoning level names the level instead of the network', async t => {
  const f = fixture({
    createAdapter: async () => ({
      async *stream() { throw Object.assign(new Error('private-body'), { code: 'UNSUPPORTED_REASONING_EFFORT' }); }
    })
  });
  t.after(() => f.runtime.dispose()); await f.runtime.ready;
  const result = await chunks(f.adapter.stream(options));
  assert.equal(result.at(-1).reason.failure.code, 'ENTERPRISE_MODEL_REASONING_UNSUPPORTED');
  assert.equal(JSON.stringify(result).includes('private-body'), false);
});

function credentialURL() {
  const url = new URL('https://gateway.corp.example/v1');
  url.username = 'synthetic-user'; url.password = 'synthetic-password';
  return url.href;
}

test('missing Host adapter capability closes the model surface without breaking account availability', async () => {
  const runtime = createManagedModelRuntime({ host: {}, iam: {}, config: {} });
  await runtime.ready;
  assert.deepEqual(runtime.getView().models, []);
  await assert.rejects(runtime.refresh(), { code: 'ENTERPRISE_MODELS_UNAVAILABLE' });
  await runtime.dispose();
});


test('same-session token renewal preserves a prepared gateway call while updating its expiry', async t => {
  const f = fixture(); t.after(() => f.runtime.dispose()); await f.runtime.ready;
  const prepared = await f.adapter.prepareCall(options.provider, options.model);
  f.change({ accessExpiresAt: new Date(Date.now() + 120000).toISOString() }); await tick();
  assert.equal((await chunks(prepared.stream(options))).at(-1).reason.kind, 'stop');
  assert.equal(f.calls, 1);
});

test('cancelling sign-in without a pending attempt keeps the installed models available', async t => {
  const f = fixture(); t.after(() => f.runtime.dispose()); await f.runtime.ready;
  f.iam.captureModelSession = () => {
    const epoch = f.iam.getModelAuthorizationEpoch();
    return { assertCurrent() {
      if (f.iam.getModelAuthorizationEpoch() !== epoch) throw new IamError('IAM_NOT_SIGNED_IN', 'synthetic session changed');
    } };
  };
  const previous = await f.adapter.prepareCall(options.provider, options.model);
  f.cancelSignIn();

  assert.deepEqual((await f.adapter.listModels('enterprise')).map(model => model.id), ['enterprise-chat']);
  assert.equal(f.runtime.getView().state, 'ready');
  const refused = await chunks(previous.stream(options));
  assert.equal(refused.at(-1).reason.failure.code, 'IAM_LOGIN_REQUIRED');
  assert.equal((await chunks(f.adapter.stream(options))).at(-1).reason.kind, 'stop');
  assert.equal(f.calls, 1);
});

test('a later manual edit preserves a confirmed save when publication fails', async t => {
  const f = fixture(); t.after(() => f.runtime.dispose()); await f.runtime.ready;
  const settings = {
    assertCurrent() {},
    readSelection: () => f.iam.readModelSelection(),
    saveSelection: next => f.iam.saveModelSelection(next),
    async verify() { throw new IamError('IAM_CREDENTIALS_UNAVAILABLE', 'synthetic transient verification failure'); },
  };
  await assert.rejects(f.runtime.updateManualModel({ action: 'add', id: 'manual-first' }, settings), { code: 'IAM_CREDENTIALS_UNAVAILABLE' });
  assert.deepEqual(f.selection.manual.map(({ id }) => id), ['manual-first']);
  assert.deepEqual(f.runtime.getView().models.map(({ id }) => id), ['enterprise-chat']);

  const next = await f.runtime.updateManualModel({ action: 'add', id: 'manual-second' });
  assert.equal(next.persisted, true);
  assert.deepEqual(f.selection.manual.map(({ id }) => id), ['manual-first', 'manual-second']);
  assert.deepEqual(next.manual.map(({ id }) => id), ['manual-first', 'manual-second']);
});

test('fine-grained model options apply capacity and modality overrides to catalog and listModels', async t => {
  const f = fixture(); t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  assert.equal((await f.adapter.listModels('enterprise'))[0].inputModalities[0], 'text');

  await f.runtime.updateModelOptions({
    'enterprise-chat': {
      name: '定制企业大模型',
      contextWindow: '128K',
      maxTokens: '8K',
      inputModalities: ['text', 'image'],
      reasoningEfforts: { off: null, high: 'high' },
    },
  });

  const models = await f.adapter.listModels('enterprise');
  assert.equal(models[0].name, '定制企业大模型');
  assert.deepEqual(models[0].inputModalities, ['text', 'image']);

  const view = f.runtime.getView();
  assert.equal(view.models[0].contextWindow, 128000);
  assert.equal(view.models[0].maxTokens, 8000);
  assert.equal(view.models[0].reasoning, true);

  // Resetting options clears custom overrides and restores fallback capacities.
  await f.runtime.updateModelOptions({});
  assert.equal(f.runtime.getView().models[0].contextWindow, 256000);
  assert.equal(f.runtime.getView().models[0].maxTokens, 32000);
  assert.equal(f.runtime.getView().models[0].reasoning, true);
  assert.deepEqual(f.runtime.getView().models[0].reasoningEfforts, { off: 'off', low: 'low', medium: 'medium', high: 'high' });
});

test('providerRetryPolicy returns complete ResolvedNormalRetryPolicy with retryableCodes array', async t => {
  const f = fixture(); t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  const policy = f.adapter.providerRetryPolicy('enterprise');
  assert.equal(policy.mode, 'normal');
  assert.equal(policy.maxRetries, 0);
  assert.equal(Array.isArray(policy.retryableCodes), true);
  assert.equal(policy.retryableCodes.includes('RATE_LIMIT'), false);
  assert.equal(typeof policy.initialDelayMs, 'number');
  assert.equal(typeof policy.maxDelayMs, 'number');
  assert.equal(typeof policy.jitterRatio, 'number');
});

test('discovery sorts models stably by id and createNativeGatewayAdapter configures compat and thinkingLevelMap', async t => {
  const f = fixture({
    fetch: async () => new Response(JSON.stringify({
      data: [{ id: 'opencode-zen-2' }, { id: 'gpt-6-luna' }, { id: 'gemini-3.5-flash' }, { id: 'gpt-6-astra' }],
    })),
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  // The catalogue is ordered, but only the auto-enabled default is usable until
  // this person turns the others on.
  assert.deepEqual(
    (await f.adapter.listModels('enterprise')).map(m => m.id),
    ['gemini-3.5-flash'],
  );
  assert.equal(f.selection.defaultModelId, 'gemini-3.5-flash');
  const enabled = await f.runtime.updateModelOptions({
    'gemini-3.5-flash': {}, 'gpt-6-astra': {}, 'gpt-6-luna': {}, 'opencode-zen-2': {},
  });
  assert.deepEqual(enabled.enabled.sort(), ['gemini-3.5-flash', 'gpt-6-astra', 'gpt-6-luna', 'opencode-zen-2']);
  assert.deepEqual(
    (await f.adapter.listModels('enterprise')).map(m => m.id),
    ['gemini-3.5-flash', 'gpt-6-astra', 'gpt-6-luna', 'opencode-zen-2'],
  );

  let capturedOptions;
  const rawModels = [{ id: 'default-model' }, { id: 'custom-model' }];
  const overlaid = applyModelOptions(rawModels, {
    'custom-model': { maxTokens: '32K', reasoningEfforts: { off: null, high: 'high' } },
  });
  await createNativeGatewayAdapter({
    host: {
      loader: {
        async import(specifier) {
          if (specifier === '@deepseek-ai/dsh-llm-pi-ai') {
            return { PiAiAdapter: class { constructor(opts) { capturedOptions = opts; } } };
          }
          if (specifier === '@earendil-works/pi-ai/api/openai-completions.lazy') {
            return { openAICompletionsApi: () => ({ stream: () => { }, streamSimple: () => { } }) };
          }
          throw new Error(`unexpected import: ${specifier}`);
        },
      },
    },
    config: { defaultProvider: 'enterprise', managedModels: { baseURL: configuration.baseURL, models: overlaid } },
    resolveKey: async () => 'synthetic-only',
  });
  const profile = capturedOptions.profiles().get('enterprise');
  assert.equal(Array.isArray(profile.retryPolicy.retryableCodes), true);
  // Both default and custom models pass normalized safe-integer maxTokens into configuredMaxTokens
  assert.equal(profile.configuredMaxTokens.get('default-model'), 32000);
  assert.equal(profile.configuredMaxTokens.get('custom-model'), 32000);
  const catalog = profile.piProvider.getModels();
  const defaultEntry = catalog.find(m => m.id === 'default-model');
  assert.equal(defaultEntry.contextWindow, 256000);
  assert.equal(defaultEntry.maxTokens, 32000);
  const customEntry = catalog.find(m => m.id === 'custom-model');
  assert.equal(customEntry.reasoning, true);
  assert.deepEqual(customEntry.thinkingLevelMap, buildThinkingLevelMap({ off: null, high: 'high' }));
  assert.equal(customEntry.thinkingLevelMap.low, null);
  assert.equal(customEntry.thinkingLevelMap.high, 'high');
  assert.equal(customEntry.compat.supportsStore, false);
  assert.equal(customEntry.compat.supportsDeveloperRole, false);
  assert.equal(customEntry.compat.maxTokensField, 'max_tokens');
  // Heartbeats never become events, so the profile cannot rely on them to keep
  // a slow first token alive; the bound matches the host default.
  const profileOptions = capturedOptions.profiles().get('enterprise');
  assert.equal(profileOptions.streamIdleTimeoutMs, 630000);
  // Image budgets stay at the host defaults: an enlarged body is only ever
  // rejected later, by a gateway whose own limit nobody stated.
  assert.equal(profileOptions.maxRequestImageBytes, 20 * 1024 * 1024);
  assert.equal(profileOptions.requestImageBudgetCount, 20);
  assert.equal(profileOptions.maxRequestImages, 50);
  assert.equal(profileOptions.imageOffloadCountQuantum, 10);
  assert.equal(profileOptions.requestImagePixelBudget, 2048 * 2048);
  // PiAiAdapter consumes the resolved profile's raw byte cap, not the configuration input key.
  assert.equal(profileOptions.maxImageBytes, 1024 * 1024);
});

async function nativeIamFixture(resolveIamToken) {
  const received = [];
  const requestLabel = new AsyncLocalStorage();
  let sdkOptions;
  const protocolStreams = [];
  const endpoint = 'https://gateway.corp.example/v1/chat/completions';
  const stream = (_model, _context, options) => {
    const response = Promise.resolve().then(() => options.fetch(endpoint, { method: 'POST', headers: options.headers }));
    const events = {
      async *[Symbol.asyncIterator]() { yield await response; },
      result: () => response,
    };
    protocolStreams.push(events);
    return events;
  };
  await createNativeGatewayAdapter({
    host: {
      loader: {
        async import(identifier) {
          if (identifier === '@deepseek-ai/dsh-llm-pi-ai') {
            return { PiAiAdapter: class { constructor(options) { sdkOptions = options; } } };
          }
          if (identifier === '@earendil-works/pi-ai/api/openai-completions.lazy') {
            return { openAICompletionsApi: () => ({ stream, streamSimple: stream }) };
          }
          throw new Error('Unexpected SDK import');
        },
      },
    },
    config: { defaultProvider: 'enterprise', managedModels: { baseURL: configuration.baseURL, models: [{ id: 'm1' }] } },
    resolveKey: async () => 'synthetic-gateway-key',
    resolveIamToken: resolveIamToken && (() => resolveIamToken(requestLabel.getStore())),
  });
  const profile = sdkOptions.profiles().get('enterprise');
  const provider = profile.piProvider;
  const [model] = provider.getModels();
  return {
    received, protocolStreams, provider,
    open(method, label, beforeStream) {
      return requestLabel.run(label, async () => {
        const apiKey = await sdkOptions.resolveApiKey('enterprise', profile);
        await beforeStream?.();
        return provider[method](model, {}, {
          apiKey,
          headers: { 'x-request-test': label },
          async fetch(url, init) {
            assert.equal(url, endpoint);
            assert.equal(apiKey, 'synthetic-gateway-key');
            const headers = new Headers(init.headers);
            received.push({
              label: headers.get('x-request-test'),
              token: headers.get('x-iam-token'),
              consumer: headers.get('x-consumer-type'),
            });
            return Response.json({ label });
          },
        });
      });
    },
  };
}


test('declared capacities are preserved and missing ones fall back to 256K/32K (issue #202)', async t => {
  const catalogue = {
    data: [
      {
        id: 'alpha',
        capabilities: { context_length: 128000, max_output_tokens: 64000, input_modalities: ['text', 'image'], streaming: true },
        compliance: { level: 'L2', region: 'cn-north-1' },
      },
      { id: 'beta' },
    ],
  };
  const f = fixture({ fetch: async () => new Response(JSON.stringify(catalogue)) });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  const [alpha, beta] = f.runtime.getView().models;
  // Declaration first.
  assert.equal(alpha.contextWindow, 128000);
  assert.equal(alpha.maxTokens, 64000);
  assert.deepEqual(alpha.inputModalities, ['text', 'image']);
  assert.equal(alpha.streaming, true);
  assert.deepEqual(alpha.compliance, { level: 'L2', region: 'cn-north-1' });
  // Baseline only where the gateway said nothing.
  assert.equal(beta.contextWindow, 256000);
  assert.equal(beta.maxTokens, 32000);
  assert.equal(alpha.gatewayMaxTokens, 64000);
  assert.equal(beta.gatewayMaxTokens, null);
  assert.deepEqual(f.runtime.getView().compactionBudget, {
    headroomTokens: 32768,
    thresholdRatio: 0.9,
    retainTail: false,
    quoteRatio: 0.16,
    quoteTokens: 32768,
    summaryMaxTokens: 12000,
    minSummaryTokens: 12000,
  });
  assert.deepEqual(beta.inputModalities, ['text']);
  assert.equal('streaming' in beta, false);
  assert.equal('compliance' in beta, false);
});

test('camelCase capability aliases are read the same way (issue #202)', async t => {
  const catalogue = {
    data: [{
      id: 'alpha',
      capabilities: { contextWindow: 64000, maxOutputTokens: 4096, modalities: ['text'], supportsStreaming: true },
      compliance: { complianceLevel: 'L1', deploymentRegion: 'cn-east-2' },
    }],
  };
  const f = fixture({ fetch: async () => new Response(JSON.stringify(catalogue)) });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  const [alpha] = f.runtime.getView().models;
  assert.equal(alpha.contextWindow, 64000);
  assert.equal(alpha.maxTokens, 4096);
  assert.equal(alpha.streaming, true);
  assert.deepEqual(alpha.compliance, { level: 'L1', region: 'cn-east-2' });
});

test('an unusable declaration falls back to the baseline instead of failing the catalogue (issue #202)', async t => {
  const catalogue = {
    data: [{
      id: 'alpha',
      capabilities: { context_length: -1, max_output_tokens: 1e12, input_modalities: ['audio', 'video'], streaming: 'yes' },
      compliance: { level: 42, region: 'x'.repeat(200) },
    }],
  };
  const f = fixture({ fetch: async () => new Response(JSON.stringify(catalogue)) });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  assert.equal(f.runtime.getView().error, null);
  const [alpha] = f.runtime.getView().models;
  assert.equal(alpha.contextWindow, 256000);
  assert.equal(alpha.maxTokens, 32000);
  assert.deepEqual(alpha.inputModalities, ['text']);
  assert.equal('streaming' in alpha, false);
  assert.equal('compliance' in alpha, false);
});

test('a user override still wins over the declared capacity (issue #202)', async t => {
  const catalogue = { data: [{ id: 'alpha', capabilities: { context_length: 100000, max_output_tokens: 8000 } }] };
  const f = fixture({
    fetch: async () => new Response(JSON.stringify(catalogue)),
    selection: { models: { alpha: { contextWindow: '128k', maxTokens: 4000 } }, defaultModelId: 'alpha' },
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  const [alpha] = f.runtime.getView().models;
  assert.equal(alpha.contextWindow, 128000);
  assert.equal(alpha.maxTokens, 4000);
});

test('compliance metadata is displayed but never changes authorization (issue #202)', async t => {
  const catalogue = {
    data: [
      { id: 'alpha', compliance: { level: 'restricted', region: 'cn-north-1' } },
      { id: 'beta', compliance: { level: 'open' } },
    ],
  };
  // Deliberately opposite to what a compliance-based rule would do: the
  // "restricted" model is the enabled one, the "open" model is disabled. A
  // regression that granted by level or denied restricted models would fail here.
  const f = fixture({
    fetch: async () => new Response(JSON.stringify(catalogue)),
    selection: { models: { alpha: {} }, defaultModelId: 'alpha' },
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  const view = f.runtime.getView();
  assert.deepEqual(view.models.map(model => [model.id, model.enabled]), [['alpha', true], ['beta', false]]);
  assert.equal(view.models.find(model => model.id === 'alpha').compliance.level, 'restricted');
  assert.equal(view.models.find(model => model.id === 'beta').compliance.level, 'open');
  // A "restricted"-labelled but enabled model still runs; an "open"-labelled but
  // disabled one is still refused.
  const ok = await chunks((await f.adapter.prepareCall('enterprise', 'alpha')).stream({ ...options, model: 'alpha' }));
  assert.equal(ok[0].text, 'ok');
  await assert.rejects(() => f.adapter.prepareCall('enterprise', 'beta'), { code: 'ENTERPRISE_MODEL_NOT_ALLOWED' });
});

test('a mixed modality declaration falls back to text instead of advertising a subset (issue #202 review)', async t => {
  const catalogue = {
    data: [
      { id: 'alpha', capabilities: { input_modalities: ['image', 'audio'] } },
      { id: 'beta', capabilities: { input_modalities: ['text', 'image'] } },
    ],
  };
  const f = fixture({ fetch: async () => new Response(JSON.stringify(catalogue)) });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  const [alpha, beta] = f.runtime.getView().models;
  // A declaration mixing a known mode with an unknown one says nothing
  // reliable: claiming "image only" would break plain-text calls.
  assert.deepEqual(alpha.inputModalities, ['text']);
  // A fully known declaration is still adopted.
  assert.deepEqual(beta.inputModalities, ['text', 'image']);
});

test('a model that declares streaming: false is listed but never selectable or callable (issue #202 review)', async t => {
  const catalogue = {
    data: [
      { id: 'alpha', capabilities: { streaming: true, context_length: 64000 } },
      { id: 'beta', capabilities: { streaming: false } },
    ],
  };
  const f = fixture({ fetch: async () => new Response(JSON.stringify(catalogue)) });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  const beta = f.runtime.getView().models.find(model => model.id === 'beta');
  assert.equal(beta.enabled, false);
  assert.equal(beta.streaming, false, 'the declaration stays visible so the UI can label it');

  // Enabling it is refused by omission: the submitted set cannot hold it.
  const saved = await f.runtime.updateModelOptions({ alpha: {}, beta: {} });
  assert.deepEqual(saved.enabled, ['alpha']);
  assert.deepEqual(Object.keys(f.runtime.getModelOptions()), ['alpha']);
  // And a direct call is refused with its own sentence, not "not opened".
  await assert.rejects(f.adapter.prepareCall('enterprise', 'beta'), (error) => {
    assert.equal(error.code, 'ENTERPRISE_MODEL_NOT_ALLOWED');
    assert.equal(error.message, '该模型不支持流式调用，无法在对话中使用。');
    return true;
  });
});

test('the first-run default skips a model that cannot stream (issue #202 review)', async t => {
  const catalogue = { data: [{ id: 'alpha', capabilities: { streaming: false } }, { id: 'beta' }] };
  const f = fixture({ fetch: async () => new Response(JSON.stringify(catalogue)) });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  const view = f.runtime.getView();
  assert.deepEqual(view.enabled, ['beta']);
  assert.equal(view.defaultModelId, 'beta');
});
test('a model disabled on this machine is not described as an enterprise decision (issue #206)', async t => {
  const f = fixture({
    fetch: async () => new Response(JSON.stringify({ data: [{ id: 'alpha' }, { id: 'beta' }] })),
    selection: { models: { alpha: {} }, defaultModelId: 'alpha' },
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  // `beta` is in the enterprise catalogue but this person never enabled it.
  for (const attempt of [
    () => f.adapter.prepareCall('enterprise', 'beta'),
    () => f.adapter.resolveModel('enterprise', 'beta'),
  ]) {
    await assert.rejects(attempt, (error) => {
      assert.equal(error.code, 'ENTERPRISE_MODEL_NOT_ALLOWED');
      assert.equal(error.message, '该模型在本机未启用，请在设置中启用。');
      // The enterprise wording must not appear on a local-preference refusal.
      assert.doesNotMatch(error.message, /企业开放|企业未开放/u);
      return true;
    });
  }
  const streamed = await chunks(f.guard({ provider: 'enterprise', model: 'beta', messages: [] }, async function* () { yield { type: 'text', text: 'leak' }; }));
  assert.equal(streamed[0].reason.failure.code, 'ENTERPRISE_MODEL_NOT_ALLOWED');
  assert.equal(streamed[0].reason.failure.message, '该模型在本机未启用，请在设置中启用。');
  assert.equal(f.calls, 0);
});

test('a model the catalogue never offered says so, with the same contract code (issue #206)', async t => {
  const f = fixture({ fetch: async () => new Response(JSON.stringify({ data: [{ id: 'alpha' }] })) });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  await assert.rejects(f.adapter.prepareCall('enterprise', 'not-offered'), (error) => {
    assert.equal(error.code, 'ENTERPRISE_MODEL_NOT_ALLOWED');
    assert.equal(error.message, '企业目录未提供该模型。');
    return true;
  });
  const streamed = await chunks(f.guard({ provider: 'enterprise', model: 'not-offered', messages: [] }, async function* () { yield { type: 'text', text: 'leak' }; }));
  assert.equal(streamed[0].reason.failure.code, 'ENTERPRISE_MODEL_NOT_ALLOWED');
  assert.equal(streamed[0].reason.failure.message, '企业目录未提供该模型。');
});

test('a route that is not this provider is a caller bug, not a model decision (issue #206)', async t => {
  const f = fixture({ fetch: async () => new Response(JSON.stringify({ data: [{ id: 'alpha' }] })) });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  await assert.rejects(f.adapter.prepareCall('standalone', 'alpha'), (error) => {
    assert.equal(error.code, 'IAM_INTERNAL');
    // Greptile: IAM_INTERNAL has no MESSAGES entry, so this must not be blank.
    assert.equal(typeof error.message, 'string');
    assert.ok(error.message.length > 0);
    return true;
  });
});

test('the stream guard names a foreign provider as a policy limit, not a missing model (issue #206)', async t => {
  const f = fixture({ fetch: async () => new Response(JSON.stringify({ data: [{ id: 'alpha' }] })) });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  const streamed = await chunks(f.guard({ provider: 'standalone', model: 'alpha', messages: [] }, async function* () { yield { type: 'text', text: 'leak' }; }));
  assert.equal(streamed[0].reason.failure.code, 'ENTERPRISE_MODEL_NOT_ALLOWED');
  assert.equal(streamed[0].reason.failure.message, '企业环境仅允许使用企业模型。');
  assert.doesNotMatch(streamed[0].reason.failure.message, /企业目录未提供/u);
});

test('a failed discovery is reported as the gateway failure, not as a missing model (issue #206)', async t => {
  const f = fixture({ fetch: async () => new Response('synthetic outage', { status: 503 }) });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  // No catalogue was ever accepted, so "the catalogue does not offer it" is not
  // a supported conclusion; the refusal must carry the gateway code instead.
  await assert.rejects(f.adapter.prepareCall('enterprise', 'alpha'), (error) => {
    assert.equal(error.code, 'ENTERPRISE_GATEWAY_UNAVAILABLE');
    assert.doesNotMatch(error.message, /企业目录未提供/u);
    return true;
  });
});

test('resolveModel returns the resolved model for an enabled, installed route (issue #202 review)', async t => {
  const f = fixture(); t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  const resolved = await f.adapter.resolveModel('enterprise', options.model);
  // Returning undefined here silently breaks every prepared call.
  assert.ok(resolved, 'resolveModel must not resolve to undefined');
  assert.equal(resolved.id, options.model);
  assert.equal(resolved.provider, 'enterprise');
});

test('a conflicting streaming alias is read conservatively instead of hiding the false (issue #202 review)', async t => {
  // `streaming: null` used to win over `supportsStreaming: false`, so the model
  // stayed selectable even though the gateway said it cannot stream.
  const f = fixture({
    fetch: async () => new Response(JSON.stringify({ data: [
      { id: 'alpha', capabilities: { streaming: null, supportsStreaming: false } },
      { id: 'beta', capabilities: { streaming: true } },
    ] })),
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  const list = await f.adapter.listModels('enterprise');
  assert.deepEqual(list.map(m => m.id), ['beta'], 'a non-streamable model must not be selectable');
});

test('a catalogue that was never read is not reported as "the enterprise never offered it" (issue #202 review)', async t => {
  const f = fixture({
    selection: { models: { alpha: {} }, defaultModelId: 'alpha' },
    fetch: async () => new Response('{}', { status: 503 }),
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  assert.equal(f.runtime.getView().error, 'ENTERPRISE_GATEWAY_UNAVAILABLE');
  // A model the person cannot see because the directory failed is a gateway
  // problem, not an authorization decision about that model.
  await assert.rejects(f.adapter.prepareCall('enterprise', 'ghost'), { code: 'ENTERPRISE_GATEWAY_UNAVAILABLE' });
});

test('a failed rebuild after a metadata-only change keeps installed models callable (issue #202 review)', async t => {
  let catalogue = [{ id: 'enterprise-chat', compliance: { level: 'L1', region: 'cn-north-1' } }];
  let failBuild = false;
  const f = fixture({
    fetch: async () => new Response(JSON.stringify({ data: structuredClone(catalogue) })),
    createAdapter: async () => {
      if (failBuild) throw new TypeError('synthetic adapter failure');
      return {
        providerInfo: id => ({ id, name: '企业模型' }),
        async resolveModel(provider, model) { return { provider, id: model, name: model }; },
        async *stream() { yield { type: 'text', text: 'ok' }; yield { type: 'finish', reason: { kind: 'stop' } }; },
      };
    },
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  // Only the compliance label changes, and the rebuild for it fails.
  failBuild = true;
  catalogue = [{ id: 'enterprise-chat', compliance: { level: 'L3', region: 'cn-north-1' } }];
  await f.runtime.refresh().catch(() => { });
  // Display metadata is not part of the call contract: the model stays callable.
  const result = await chunks(f.adapter.stream(options));
  assert.equal(result[0].text, 'ok');
});

test('overlapping native stream and streamSimple calls resolve their own IAM headers and keep the SDK event streams', async () => {
  const firstHasKey = Promise.withResolvers();
  const allowFirstStream = Promise.withResolvers();
  const fixture = await nativeIamFixture(label => `synthetic-iam-${label}`);
  const verifyFirst = fixture.open('stream', 'first', () => {
    firstHasKey.resolve();
    return allowFirstStream.promise;
  }).then(async first => {
    const [response] = await Array.fromAsync(first);
    assert.deepEqual(await response.json(), { label: 'first' });
    assert.equal(first, fixture.protocolStreams[1]);
  });
  const verifySecond = firstHasKey.promise.then(async () => {
    const second = await fixture.open('streamSimple', 'second');
    assert.deepEqual(await (await second.result()).json(), { label: 'second' });
    assert.equal(second, fixture.protocolStreams[0]);
  }).finally(() => allowFirstStream.resolve());
  await Promise.all([verifyFirst, verifySecond]);
  assert.deepEqual(fixture.received, [
    { label: 'second', token: 'synthetic-iam-second', consumer: 'personal' },
    { label: 'first', token: 'synthetic-iam-first', consumer: 'personal' },
  ]);
  assert.equal(JSON.stringify(fixture.provider.getModels()).includes('synthetic-iam-'), false);
});

test('the native fallback sends nothing when IAM is missing or when an earlier valid token expires', async t => {
  await t.test('resolver absent', async () => {
    const fixture = await nativeIamFixture();
    await assert.rejects(async () => (await fixture.open('stream', 'missing')).result(), { code: 'IAM_LOGIN_REQUIRED' });
    assert.deepEqual(fixture.received, []);
  });
  await t.test('token later unavailable', async () => {
    let token = 'synthetic-iam-valid';
    const fixture = await nativeIamFixture(async () => token);
    const valid = await fixture.open('streamSimple', 'valid');
    await valid.result();
    token = undefined;
    await assert.rejects(async () => (await fixture.open('streamSimple', 'expired')).result(), { code: 'IAM_LOGIN_REQUIRED' });
    assert.deepEqual(fixture.received, [{ label: 'valid', token: 'synthetic-iam-valid', consumer: 'personal' }]);
  });
});

test('first run enables and persists one catalogue model without any user input', async t => {
  const f = fixture({ fetch: async () => new Response(JSON.stringify({ data: [{ id: 'zeta' }, { id: 'alpha' }] })) });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  // Sorted catalogue order decides "first", not the response order.
  assert.deepEqual(f.selection, { models: { alpha: {} }, defaultModelId: 'alpha' });
  assert.deepEqual((await f.adapter.listModels('enterprise')).map(m => m.id), ['alpha']);
  const view = f.runtime.getView();
  assert.equal(view.defaultModelId, 'alpha');
  assert.deepEqual(view.models.filter(m => m.enabled).map(m => m.id), ['alpha']);
  assert.equal(view.models.find(m => m.id === 'zeta').enabled, false);
});

test('the configured default model wins while the gateway still advertises it', async t => {
  const f = fixture({
    config: { defaultProvider: 'enterprise', defaultModel: 'beta', managedModels: configuration },
    fetch: async () => new Response(JSON.stringify({ data: [{ id: 'alpha' }, { id: 'beta' }] })),
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  assert.deepEqual(f.selection, { models: { beta: {} }, defaultModelId: 'beta' });
  assert.deepEqual((await f.adapter.listModels('enterprise')).map(m => m.id), ['beta']);
});

test('a discovered but unenabled model is refused by prepareCall, resolveModel and the stream guard', async t => {
  const f = fixture({ fetch: async () => new Response(JSON.stringify({ data: [{ id: 'alpha' }, { id: 'zeta' }] })) });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  await assert.rejects(f.adapter.prepareCall('enterprise', 'zeta'), { code: 'ENTERPRISE_MODEL_NOT_ALLOWED' });
  await assert.rejects(f.adapter.resolveModel('enterprise', 'zeta'), { code: 'ENTERPRISE_MODEL_NOT_ALLOWED' });
  const streamed = await chunks(f.guard({ provider: 'enterprise', model: 'zeta', messages: [] }, async function* () { yield { type: 'text', text: 'leak' }; }));
  assert.equal(streamed[0].type, 'finish');
  assert.equal(streamed[0].reason.failure.code, 'ENTERPRISE_MODEL_NOT_ALLOWED');
  assert.equal(f.calls, 0);
  // The enabled default still works.
  const prepared = await f.adapter.prepareCall('enterprise', 'alpha');
  assert.equal((await chunks(prepared.stream({ ...options, model: 'alpha' })))[0].text, 'ok');
});

test('a stored selection is adopted on the next start instead of being re-defaulted', async t => {
  const f = fixture({
    selection: { models: { beta: { maxTokens: '8K' }, alpha: {} }, defaultModelId: 'beta' },
    fetch: async () => new Response(JSON.stringify({ data: [{ id: 'alpha' }, { id: 'beta' }, { id: 'zeta' }] })),
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  assert.deepEqual((await f.adapter.listModels('enterprise')).map(m => m.id), ['alpha', 'beta']);
  const view = f.runtime.getView();
  assert.deepEqual(view.enabled.sort(), ['alpha', 'beta']);
  assert.equal(view.models.find(m => m.id === 'beta').maxTokens, 8000);
  // Untouched by the start-up path: no rewrite, no extra id.
  assert.deepEqual(f.selection, { models: { beta: { maxTokens: '8K' }, alpha: {} }, defaultModelId: 'beta' });
});

test('an explicitly empty selection stays empty instead of re-enabling a default', async t => {
  const f = fixture({
    selection: { models: {}, defaultModelId: null },
    fetch: async () => new Response(JSON.stringify({ data: [{ id: 'alpha' }] })),
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  assert.deepEqual(await f.adapter.listModels('enterprise'), []);
  await assert.rejects(f.adapter.prepareCall('enterprise', 'alpha'), { code: 'ENTERPRISE_MODEL_NOT_ALLOWED' });
});

test('a stale or disabled defaultModelId is re-assigned to an enabled catalog model', async t => {
  const f = fixture({
    selection: { models: { beta: {} }, defaultModelId: 'ghost-model' },
    fetch: async () => new Response(JSON.stringify({ data: [{ id: 'alpha' }, { id: 'beta' }] })),
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  assert.equal(f.runtime.getView().defaultModelId, 'beta');
});

test('syncDefaultModel preserves an unavailable host default', async t => {
  let alignedTarget = null;
  const agentDefaultModel = {
    currentSelection: () => ({ provider: 'deepseek-account', model: 'deepseek-chat' }),
    saveSelection: async ({ provider, model }) => { alignedTarget = `${provider}:${model}`; },
  };
  const host = {
    agentDefaultModel,
    llm: {
      registerAdapter() { return () => {}; },
      listProviders: () => [{ id: 'enterprise', name: '企业模型' }],
      listModels: async () => [{ provider: 'enterprise', id: 'alpha', name: 'alpha' }],
    },
    on(name, cb) { return () => {}; },
    emit() {},
  };
  const f = fixture({
    host,
    fetch: async () => new Response(JSON.stringify({ data: [{ id: 'alpha' }] })),
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  assert.equal(typeof f.runtime.syncDefaultModel, 'function');
  await f.runtime.syncDefaultModel();
  assert.equal(alignedTarget, null);
});

test('a new model selection epoch keeps the active gateway usable for new calls', async t => {
  const f = fixture(); t.after(() => f.runtime.dispose()); await f.runtime.ready;
  f.iam.getModelAccessEpoch = () => 'new-selection';
  const prepared = await f.adapter.prepareCall(options.provider, options.model);
  const result = await chunks(prepared.stream(options));
  assert.equal(result[0].text, 'ok');
});

test('getView synchronously clears ghost ready state when session signs out or gateway credential is cleared', async t => {
  const f = fixture(); t.after(() => f.runtime.dispose()); await f.runtime.ready;
  assert.equal(f.runtime.getView().state, 'ready');
  assert.equal(f.runtime.getView().models.length, 1);

  // Synchronously mutate IAM view without waiting for async watch() microtask
  f.change({ state: 'signed-out', principal: null });
  const viewAfterSignOut = f.runtime.getView();
  assert.equal(viewAfterSignOut.state, 'unconfigured');
  assert.equal(viewAfterSignOut.error, null);
  assert.deepEqual(viewAfterSignOut.models, []);
  assert.deepEqual(viewAfterSignOut.enabled, []);
  assert.equal(viewAfterSignOut.defaultModelId, null);
});

test('catalogue transitions notify the plugin view channel, not only the SDK event', async t => {
  let changes = 0;
  const f = fixture({ onChange: () => { changes += 1; } });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  // A catalogue flip without an IAM transition must reach view subscribers,
  // and never more often than the change it describes.
  assert.ok(changes >= 1);
  assert.ok(changes <= f.events.filter(event => event === 'llm/adapters-updated').length);
  assert.equal(f.runtime.getView().state, 'ready');
});

test('the first-run default write does not abort the sync it belongs to', async t => {
  let discovery = 0;
  const f = fixture({ fetch: async () => { discovery += 1; return new Response(JSON.stringify({ data: [{ id: 'enterprise-chat' }] })); } });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  assert.equal(f.runtime.getView().state, 'ready');
  // The selection write bumps the access epoch; if the flight treated that as
  // foreign it would need a second discovery round and flash "error".
  assert.equal(discovery, 1);
  assert.deepEqual(f.runtime.getModelOptions(), { 'enterprise-chat': {} });
});

test('a repeated catalogue failure is published once, not once per refresh', async t => {
  let changes = 0; let discovery = 0;
  const f = fixture({
    fetch: async () => { discovery += 1; return new Response('{"error":"denied"}', { status: 401 }); },
    onChange: () => { changes += 1; },
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  assert.equal(f.runtime.getView().state, 'error');
  const published = changes;
  await f.runtime.refresh().catch(() => { });
  await f.runtime.refresh().catch(() => { });
  // Each frame this notification produced would re-enter the observer loop:
  // an unchanged failure must stay silent or one bad gateway spins forever.
  assert.equal(changes, published);
  assert.ok(discovery >= 3);
});

test('a transient failure keeps the last catalogue and advertises its retry', async t => {
  let offline = false;
  const f = fixture({
    fetch: async () => {
      if (offline) throw new Error('offline');
      return new Response(JSON.stringify({ data: [{ id: 'enterprise-chat' }] }));
    },
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  const fresh = f.runtime.getView();
  assert.equal(fresh.state, 'ready');
  assert.equal(fresh.stale, false);
  assert.ok(Number.isFinite(fresh.syncedAt));

  offline = true;
  await f.runtime.refresh().catch(() => { });
  const stale = f.runtime.getView();
  assert.equal(stale.state, 'error');
  assert.equal(stale.stale, true);
  // The list survives: a blank panel is worse than a marked-stale one.
  assert.deepEqual(stale.models.map(model => model.id), ['enterprise-chat']);
  assert.ok(Number.isFinite(stale.retryAt));
});

test('an expired session keeps the catalogue for the same person and gateway', async t => {
  const f = fixture();
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  assert.deepEqual(f.runtime.getView().models.map(model => model.id), ['enterprise-chat']);
  f.change({ state: 'expired' });
  // Same person, same gateway: the display list is not erased by a lapsed token.
  assert.deepEqual(f.runtime.getView().models.map(model => model.id), ['enterprise-chat']);
  f.change({ state: 'signed-out', principal: null });
  assert.deepEqual(f.runtime.getView().models, []);
});

test('a catalogue refresh recovers after the token lapses on the same person', async t => {
  let discovery = 0;
  const f = fixture({
    // A real fetch rejects immediately on an already-aborted signal, before any
    // connection exists; the fixture must do the same or it hides the defect.
    fetch: async (url, init) => {
      if (init?.signal?.aborted) throw init.signal.reason ?? new DOMException('aborted', 'AbortError');
      discovery += 1;
      return new Response(JSON.stringify({ data: [{ id: 'enterprise-chat' }] }));
    },
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  // The panel stays open past the token's deadline: the runtime cancels this
  // identity's work and marks the session expired, without a new identity.
  f.change({ accessExpiresAt: new Date(Date.now() - 1000).toISOString() });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(f.runtime.getView().error, 'IAM_LOGIN_REQUIRED');
  const before = discovery;
  // The same person's session comes back with no identity change at all. The
  // cancellation must not outlive it: every later discovery used to abort at
  // 0 ms and read as an unreachable gateway.
  f.change({ accessExpiresAt: new Date(Date.now() + 60000).toISOString() });
  await new Promise(resolve => setTimeout(resolve, 10));
  await f.runtime.refresh();
  const view = f.runtime.getView();
  assert.equal(view.state, 'ready');
  assert.equal(view.error, null);
  assert.deepEqual(view.models.map(model => model.id), ['enterprise-chat']);
  assert.ok(discovery > before);
});

test('same-account relogin keeps available models usable regardless of the directory response', async t => {
  const selection = {
    models: { 'enterprise-chat': {}, 'manual-enabled': { maxTokens: 16384 } },
    defaultModelId: 'manual-enabled',
    manual: [{ id: 'manual-enabled' }, { id: 'manual-disabled' }],
  };
  for (const [status, expectedError, resetCache] of [
    [404, 'ENTERPRISE_GATEWAY_REQUEST_REJECTED'],
    [503, 'ENTERPRISE_GATEWAY_UNAVAILABLE', true],
    [400, 'ENTERPRISE_GATEWAY_REQUEST_REJECTED'],
    [401, 'ENTERPRISE_GATEWAY_CREDENTIAL_REJECTED'],
    [403, 'ENTERPRISE_GATEWAY_FORBIDDEN'],
    [403, 'ENTERPRISE_GATEWAY_FORBIDDEN', true],
    [429, 'ENTERPRISE_GATEWAY_RATE_LIMIT'],
    [200, 'ENTERPRISE_MODEL_CATALOG_INVALID'],
    [200, null],
  ]) {
    await t.test(`directory HTTP ${status}, ${expectedError ?? 'valid catalogue'}, ${resetCache ? 'cold' : 'cached'}`, async t => {
      const valid = () => new Response('{"data":[{"id":"enterprise-chat"}]}');
      let directoryReply = valid;
      const f = fixture({
        selection: structuredClone(selection),
        fetch: async () => directoryReply(),
      });
      t.after(() => f.runtime.dispose());
      const list = async () => (await f.adapter.listModels('enterprise')).map(model => model.id);
      await f.runtime.ready;
      assert.deepEqual(await list(), ['enterprise-chat', 'manual-enabled']);

      f.change({ state: 'expired', accessExpiresAt: Date.now() - 1 });
      await tick();
      assert.deepEqual(await list(), []);
      if (resetCache) {
        f.change({ state: 'error', principal: null });
        await tick();
      }
      if (expectedError) directoryReply = () => new Response('{}', { status });
      f.change({ state: 'ready', principal: 'person-a', accessExpiresAt: Date.now() + 60000 }, { newSession: true });
      await tick();

      const view = f.runtime.getView();
      assert.equal(view.error, expectedError);
      assert.equal(view.state, expectedError ? 'error' : 'ready');
      assert.equal(f.selectionWrites, 0);
      assert.deepEqual(f.selection, selection);
      const available = resetCache ? ['manual-enabled'] : ['enterprise-chat', 'manual-enabled'];
      assert.deepEqual(await list(), available);
      for (const model of available) {
        const request = { ...options, model };
        const prepared = await f.adapter.prepareCall(request.provider, request.model);
        assert.equal((await chunks(prepared.stream(request)))[0].text, 'ok');
      }
      if (resetCache) {
        // Cold cache plus a failing directory is a gateway-side failure; only a
        // catalogue that was actually read can say "the enterprise never offered it".
        await assert.rejects(f.adapter.prepareCall('enterprise', 'enterprise-chat'), { code: expectedError });
      }
      await assert.rejects(f.adapter.prepareCall('enterprise', 'manual-disabled'), { code: 'ENTERPRISE_MODEL_NOT_ALLOWED' });
      if (expectedError) {
        directoryReply = valid;
        await f.runtime.refresh();
        assert.deepEqual(await list(), ['enterprise-chat', 'manual-enabled']);
        assert.equal(f.runtime.getView().error, null);
        assert.equal(f.selectionWrites, 0);
      }
    });
  }
});

test('same-account relogin uses the current stored selection with the last confirmed directory', async t => {
  const selectionRead = Promise.withResolvers();
  const releaseRead = Promise.withResolvers();
  let directoryAvailable = true;
  const f = fixture({
    selection: { models: { 'enterprise-chat': {} }, defaultModelId: 'enterprise-chat' },
    fetch: async () => directoryAvailable ? Response.json({ data: [{ id: 'enterprise-chat' }, { id: 'enterprise-other' }] })
      : new Response('{}', { status: 403 }),
  });
  t.after(async () => { releaseRead.resolve(); await f.runtime.dispose(); });
  await f.runtime.ready;
  const list = async () => (await f.adapter.listModels('enterprise')).map(({ id }) => id);
  assert.deepEqual(await list(), ['enterprise-chat']);

  f.iam.captureModelSettings = () => ({
    assertCurrent() {}, async verify() {},
    async readSelection() {
      selectionRead.resolve();
      await releaseRead.promise;
      return f.iam.readModelSelection();
    },
  });
  await f.iam.saveModelSelection({ models: { 'enterprise-other': {} }, defaultModelId: 'enterprise-other' });
  directoryAvailable = false;
  f.change({}, { newSession: true });
  const refresh = assert.rejects(f.runtime.refresh(), { code: 'ENTERPRISE_GATEWAY_FORBIDDEN' });
  await selectionRead.promise;
  assert.deepEqual(await list(), []);
  assert.deepEqual(f.runtime.getView().models.map(({ id }) => id), ['enterprise-chat', 'enterprise-other']);
  releaseRead.resolve();
  await refresh;
  assert.deepEqual(await list(), ['enterprise-other']);
  assert.equal((await chunks(f.adapter.stream({ ...options, model: 'enterprise-other' }))).at(-1).reason.kind, 'stop');
});

test('saved manual models work while directory discovery is pending and inference can still refuse a call', async t => {
  const entered = Promise.withResolvers();
  const directory = Promise.withResolvers();
  const f = fixture({
    selection: { models: { 'manual-enabled': {} }, manual: [{ id: 'manual-enabled' }] },
    fetch: async () => { entered.resolve(); return directory.promise; },
    createAdapter: async () => ({
      async *stream(request) {
        if (request.messages.length > 0) {
          yield { type: 'finish', reason: { kind: 'error', failure: { status: 403 } } };
        } else yield { type: 'text', text: 'ok' };
      },
    }),
  });
  t.after(async () => {
    directory.resolve(new Response('{}', { status: 403 }));
    await f.runtime.dispose();
  });
  await entered.promise;
  assert.equal(f.runtime.getView().state, 'loading');
  assert.deepEqual((await f.adapter.listModels('enterprise')).map(model => model.id), ['manual-enabled']);
  assert.equal((await chunks(f.adapter.stream({ ...options, model: 'manual-enabled' })))[0].text, 'ok');

  directory.resolve(new Response('{}', { status: 403 }));
  await f.runtime.ready;
  assert.equal(f.runtime.getView().error, 'ENTERPRISE_GATEWAY_FORBIDDEN');
  const denied = await chunks(f.adapter.stream({ ...options, model: 'manual-enabled', messages: [{ role: 'user', content: 'test' }] }));
  assert.equal(denied.at(-1).reason.failure.code, 'ENTERPRISE_GATEWAY_FORBIDDEN');
  assert.equal(f.selectionWrites, 0);
});

test('adapter initialization diagnostics preserve directory results and saved manual models', async t => {
  for (const status of [200, 403]) {
    await t.test(`directory HTTP ${status}`, async t => {
      const home = mkdtempSync(join(tmpdir(), 'forge-adapter-diagnostics-'));
      t.after(() => rmSync(home, { recursive: true, force: true }));
      const log = join(home, 'logs', 'forge-iam-model-failures.jsonl');
      const diagnostic = new TypeError('sensitive-adapter-message');
      diagnostic.code = 'sensitive-adapter-code';
      const selection = { models: { 'manual-enabled': {} }, manual: [{ id: 'manual-enabled' }] };
      let canBuild = false;
      let calls = 0;
      const f = fixture({
        selection,
        diagnoseFailure: createModelFailureLogger({ home }),
        fetch: async () => new Response('{"data":[{"id":"enterprise-chat"}]}', { status }),
        async createAdapter({ resolveKey }) {
          if (!canBuild) throw diagnostic;
          return {
            async *stream() {
              assert.equal(await resolveKey(), 'synthetic-only');
              calls++;
              yield { type: 'text', text: 'ok' };
            },
          };
        },
      });
      t.after(() => f.runtime.dispose());
      const sync = () => status === 200 ? f.runtime.refresh()
        : assert.rejects(f.runtime.refresh(), { code: 'ENTERPRISE_GATEWAY_FORBIDDEN' });
      const request = { ...options, model: 'manual-enabled' };
      const list = async () => (await f.adapter.listModels('enterprise')).map(model => model.id);

      await sync();
      const records = readFileSync(log, 'utf8');
      assert.doesNotMatch(records, /sensitive-adapter|synthetic-only|manual-enabled/);
      for (const row of records.trim().split('\n').map(JSON.parse)) {
        assert.equal(row.stage, 'adapter-initialization');
        assert.equal(row.detailCode, 'ADAPTER_TYPE_ERROR');
        assert.equal(row.code, 'ENTERPRISE_MODELS_UNAVAILABLE');
      }
      assert.equal(f.runtime.getView().state, status === 200 ? 'ready' : 'error');
      assert.equal(f.runtime.getView().error, status === 200 ? null : 'ENTERPRISE_GATEWAY_FORBIDDEN');
      assert.deepEqual(await list(), []);
      const denied = await chunks(f.adapter.stream(request));
      assert.equal(denied.at(-1).reason.failure.code, 'ENTERPRISE_MODELS_UNAVAILABLE');

      canBuild = true;
      await sync();
      assert.deepEqual(await list(), ['manual-enabled']);
      assert.equal((await chunks(f.adapter.stream(request)))[0].text, 'ok');
      assert.equal(f.runtime.getView().error, status === 200 ? null : 'ENTERPRISE_GATEWAY_FORBIDDEN');
      f.change({ state: 'signed-out', principal: null });
      const signedOut = await chunks(f.adapter.stream(request));
      assert.equal(signedOut.at(-1).reason.failure.code, 'IAM_LOGIN_REQUIRED');
      assert.equal(calls, 1);
      assert.equal(f.selectionWrites, 0);
      assert.deepEqual(f.selection, selection);
    });
  }
});

test('a failed adapter update keeps unchanged installed models callable after directory success', async t => {
  const f = fixture({
    selection: { models: { 'manual-enabled': {}, 'enterprise-chat': {} }, manual: [{ id: 'manual-enabled' }] },
    fetch: async () => new Response('{"data":[{"id":"enterprise-chat"}]}'),
    async createAdapter({ config, resolveKey }) {
      if (config.managedModels.models.some(model => model.id === 'enterprise-chat')) throw new ReferenceError();
      return { async *stream() { await resolveKey(); yield { type: 'text', text: 'ok' }; } };
    },
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.refresh();
  assert.equal(f.runtime.getView().state, 'ready');
  assert.equal(f.runtime.getView().error, null);
  assert.deepEqual((await f.adapter.listModels('enterprise')).map(model => model.id), ['manual-enabled']);
  assert.equal((await chunks(f.adapter.stream({ ...options, model: 'manual-enabled' })))[0].text, 'ok');
  const unavailable = await chunks(f.adapter.stream(options));
  assert.equal(unavailable.at(-1).reason.failure.code, 'ENTERPRISE_MODELS_UNAVAILABLE');
  assert.equal(f.selectionWrites, 0);
});

test('an account change discards a manual adapter whose build is in flight', async t => {
  let status = 200;
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const f = fixture({
    selection: { models: { 'manual-enabled': {} }, manual: [{ id: 'manual-enabled' }] },
    fetch: async () => new Response('{"data":[{"id":"enterprise-chat"}]}', { status }),
    async createAdapter() {
      if (status === 404) {
        entered.resolve();
        await release.promise;
      }
      return {};
    },
  });
  t.after(async () => {
    release.resolve();
    await f.runtime.dispose();
  });
  await f.runtime.ready;
  status = 404;
  f.change({ state: 'error', principal: null });
  await tick();
  f.change({ state: 'ready', principal: 'person-a', accessExpiresAt: Date.now() + 60000 }, { newSession: true });
  await tick();
  assert.equal(await Promise.race([entered.promise.then(() => true), tick().then(() => false)]), true);

  const interrupted = assert.rejects(f.runtime.refresh(), { code: 'IAM_MODEL_CONTEXT_CHANGED' });
  f.change({ principal: 'person-b', gatewayCredential: { state: 'owner-mismatch', matchesAccount: false } }, { newSession: true });
  release.resolve();
  await interrupted;
  assert.deepEqual(await f.adapter.listModels('enterprise'), []);
  assert.deepEqual(f.runtime.getView().models, []);
  const result = await chunks(f.adapter.stream({ ...options, model: 'manual-enabled' }));
  assert.equal(result.at(-1).reason.failure.code, 'IAM_GATEWAY_CREDENTIAL_REQUIRED');
  assert.equal(f.selectionWrites, 0);
});

test('a stale catalogue still retries and its countdown clears', async t => {
  let offline = false;
  const f = fixture({
    retryDelays: [5],
    fetch: async () => {
      if (offline) throw new Error('offline');
      return new Response(JSON.stringify({ data: [{ id: 'enterprise-chat' }] }));
    },
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  offline = true;
  await f.runtime.refresh().catch(() => { });
  const failed = f.runtime.getView();
  assert.equal(failed.error, 'ENTERPRISE_GATEWAY_UNAVAILABLE');
  assert.ok(Number.isFinite(failed.retryAt));
  offline = false;
  await new Promise(resolve => setTimeout(resolve, 60));
  const recovered = f.runtime.getView();
  // Keeping the last catalogue must not cancel the recovery of the list.
  assert.equal(recovered.state, 'ready');
  assert.equal(recovered.error, null);
  assert.equal(recovered.retryAt, null);
});

test('a cancelled discovery is reported as a cancelled sync, not an unreachable gateway', async t => {
  let failure = null;
  const f = fixture({
    retryDelays: [60000],
    fetch: async () => {
      if (failure) throw failure;
      return new Response(JSON.stringify({ data: [{ id: 'enterprise-chat' }] }));
    },
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  failure = new DOMException('This operation was aborted', 'AbortError');
  await f.runtime.refresh().catch(() => { });
  const cancelled = f.runtime.getView();
  assert.equal(cancelled.error, 'ENTERPRISE_MODEL_SYNC_CANCELLED');
  // Retrying a request we cancelled ourselves repeats the cancellation.
  assert.equal(cancelled.retryAt, null);
  failure = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  await f.runtime.refresh().catch(() => { });
  const timedOut = f.runtime.getView();
  // A real timeout is still a retryable gateway failure and says so.
  assert.equal(timedOut.error, 'ENTERPRISE_GATEWAY_UNAVAILABLE');
  assert.ok(Number.isFinite(timedOut.retryAt));
});

test('a stored credential that cannot be an HTTP header fails deterministically without echo (issue #199)', async t => {
  const unsafe = `uag-sk-u-${'A'.repeat(43)}\r\nSet-Cookie: 1`;
  const f = fixture();
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  // The catalogue was fine; the user then saves a value that cannot travel.
  const resolveConnection = f.iam.resolveGatewayConnection;
  f.iam.resolveGatewayConnection = async () => ({ ...(await resolveConnection()), key: unsafe });
  const prepared = await f.adapter.prepareCall(options.provider, options.model);
  const result = await chunks(prepared.stream(options));
  // The guard fires before any content chunk is produced.
  assert.deepEqual(result.map(chunk => chunk.type), ['finish']);
  const failure = result.at(-1).reason.failure;
  assert.equal(failure.code, 'ENTERPRISE_GATEWAY_CREDENTIAL_UNSENDABLE');
  assert.equal(failure.message, '保存的网关凭证无法用于发送请求，请重新粘贴网关提供的凭证。');
  // Leak scan must compare with JSON-escaped needles: JSON.stringify escapes
  // CR/LF in the OUTPUT, so searching for the raw value would never match even
  // when the value is present verbatim.
  const needle = JSON.stringify(unsafe).slice(1, -1);
  assert.equal(JSON.stringify(result).includes(needle), false);
  assert.equal(JSON.stringify(f.runtime.getView()).includes(needle), false);
  // A later catalogue sync fails at the same guard instead of sending the value.
  await f.runtime.refresh().catch(() => { });
  assert.equal(f.runtime.getView().error, 'ENTERPRISE_GATEWAY_CREDENTIAL_UNSENDABLE');
});

test('the leak scan itself is not vacuous: a planted credential is detected (issue #199)', async t => {
  // Mutation check for the assertions above: if a view or error body ever
  // carried the stored value, the same comparison MUST fire.
  const unsafe = `uag-sk-u-${'A'.repeat(43)}\r\nSet-Cookie: 1`;
  const needle = JSON.stringify(unsafe).slice(1, -1);
  const poisoned = JSON.stringify({ failure: { message: `internal detail ${unsafe}` } });
  assert.equal(poisoned.includes(needle), true);
});

test('header-unsafety follows the transport, not a stricter local rule (issue #199 review)', async t => {
  // Values the transport accepts must travel: embedded TAB, Latin-1, any length.
  for (const connectionKey of [`uag-sk-u-${'B'.repeat(40)} clé`, `key\tpart`, `${'x'.repeat(5000)} !?@#`]) {
    const f = fixture({
      connectionKey,
      fetch: async () => new Response(JSON.stringify({ data: [{ id: 'enterprise-chat' }] })),
    });
    t.after(() => f.runtime.dispose());
    await f.runtime.ready;
    const result = await chunks((await f.adapter.prepareCall(options.provider, options.model)).stream(options));
    assert.equal(result[0].text, 'ok');
    assert.equal(f.credential, connectionKey);
  }
  // Values the transport rejects are still refused deterministically before it.
  for (const blocked of ['凭据-示例', 'bad\x7Fvalue']) {
    const f = fixture();
    t.after(() => f.runtime.dispose());
    await f.runtime.ready;
    const resolveConnection = f.iam.resolveGatewayConnection;
    f.iam.resolveGatewayConnection = async () => ({ ...(await resolveConnection()), key: blocked });
    const result = await chunks((await f.adapter.prepareCall(options.provider, options.model)).stream(options));
    assert.equal(result.at(-1).reason.failure.code, 'ENTERPRISE_GATEWAY_CREDENTIAL_UNSENDABLE');
    assert.equal(JSON.stringify(result).includes(JSON.stringify(blocked).slice(1, -1)), false);
  }
});

test('catalogue requests keep host attribution headers and add only the admission marker (issue #198)', async t => {
  let capturedInit;
  const f = fixture({
    requestHeaders: async () => ({
      'user-agent': 'deepseek-harness/1.2.3', 'x-trace': 'one', 'x-heluo-client': 'stale',
      'x-deepseek-harness-session-id': 'stale-session', 'x-deepseek-harness-compact': '1',
      'x-deepseek-harness-user-id': 'stale-user',
      'X-IAM-Token': 'host-token', 'x-consumer-type': 'personal',
      'x-dsh-auth-token': 'host-native-token', 'X-API-Key': 'host-native-key',
      'Authorization': 'Bearer host-value',
    }),
    fetch: async (url, init) => {
      capturedInit = init;
      return new Response(JSON.stringify({ data: [{ id: 'enterprise-chat' }] }));
    },
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  // The client never rewrites User-Agent and adds no identity header to the
  // catalogue: dual-factor is scoped to inference calls pending gateway
  // written confirmation (issue #198). The admission marker applies to every
  // gateway request (issue #557).
  assert.equal(capturedInit.headers['user-agent'], 'deepseek-harness/1.2.3');
  assert.equal(capturedInit.headers['x-trace'], 'one');
  assert.equal(capturedInit.headers['x-heluo-client'], iamManifest.version);
  assert.equal(capturedInit.headers['x-heluo-client'].includes(','), false);
  assert.equal(capturedInit.headers['X-Heluo-Client'], undefined);
  const wire = new Headers(capturedInit.headers);
  assert.equal(wire.has('x-iam-token'), false);
  assert.equal(wire.has('x-consumer-type'), false);
  assert.equal(wire.has('x-dsh-auth-token'), false);
  assert.equal(wire.has('x-api-key'), false);
  assert.equal(wire.get('authorization'), 'Bearer synthetic-only');
  assert.equal(capturedInit.headers.Authorization, undefined);
  assert.equal(capturedInit.headers['X-IAM-Token'], undefined);
  assert.equal(capturedInit.headers['X-Consumer-Type'], undefined);
  assert.equal(capturedInit.headers['x-deepseek-harness-session-id'], undefined);
  assert.equal(capturedInit.headers['x-deepseek-harness-compact'], undefined);
  assert.equal(capturedInit.headers['x-deepseek-harness-user-id'], undefined);
  // The stored key and any IAM token never reach a view surface.
  assert.equal(JSON.stringify(f.runtime.getView()).includes('synthetic-only'), false);
});

test('the native adapter receives the attachment service and header hook the bundled pi-ai plugin receives', async () => {
  const seen = [];
  const store = { readImageRequest: async () => undefined };
  const prepareHeaders = (request, headers) => ({ ...headers, 'x-hooked': 'one' });
  const loader = {
    async import(specifier) {
      if (specifier === '@deepseek-ai/dsh-llm-pi-ai') {
        return { PiAiAdapter: class { constructor(options) { seen.push(options); } } };
      }
      if (specifier === '@earendil-works/pi-ai/api/openai-completions.lazy') {
        return { openAICompletionsApi: () => ({ stream() { }, streamSimple() { } }) };
      }
      throw new Error(`unexpected import: ${specifier}`);
    },
  };
  const config = {
    defaultProvider: 'enterprise',
    managedModels: {
      baseURL: configuration.baseURL,
      models: applyModelOptions([{ id: 'm1', contextWindow: 200000, maxTokens: 64000, input: ['text'] }], {}),
    },
  };
  // The enterprise route constructs its own PiAiAdapter, so a request carrying an
  // image can only be projected when the attachment service reaches this config;
  // without it the adapter refuses the request before it is sent.
  await createNativeGatewayAdapter({
    host: { loader }, config, resolveKey: async () => 'synthetic-only',
    resolveAttachments: () => store, prepareHeaders,
  });
  assert.equal(seen[0].resolveAttachments(), store);
  assert.equal(seen[0].prepareHeaders({}, { a: '1' })['x-hooked'], 'one');
  // A reduced embedding that supplies neither seam must not fabricate one.
  await createNativeGatewayAdapter({ host: { loader }, config, resolveKey: async () => 'synthetic-only' });
  assert.equal('resolveAttachments' in seen[1], false);
  assert.equal('prepareHeaders' in seen[1], false);
});

test('the runtime forwards the attachment service and header hook to the adapter factory it resolves', async t => {
  const store = { readImageRequest: async () => undefined };
  const prepareHeaders = (request, headers) => headers;
  const received = [];
  const adapter = options => new Proxy({}, {
    get: (_target, key) => {
      if (key === 'providerInfo') return id => ({ id, name: '企业模型' });
      if (key === 'listModels') return async () => [];
      if (key === 'resolveModel') return async (provider, model) => ({ provider, id: model, name: model });
      if (key === 'prepareCall') return async (provider, model) => ({ model: { provider, id: model }, stream: () => (async function* () { })() });
      if (key === 'stream') return () => (async function* () { })();
      return undefined;
    },
  });
  const f = fixture({
    resolveAttachments: () => store,
    prepareHeaders,
    createAdapter: async options => { received.push(options); return adapter(options); },
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  assert.equal(received.length, 1);
  assert.equal(received[0].resolveAttachments(), store);
  assert.equal(new Headers(received[0].prepareHeaders({}, { a: '1' })).get('a'), '1');
  // The enterprise wrapper is part of the managed route, not the caller's hook:
  // it is installed even when the host supplies none, so the gateway still sees
  // the admission marker (issue #557).
  const plain = fixture({ createAdapter: async options => { received.push(options); return adapter(options); } });
  t.after(() => plain.runtime.dispose());
  await plain.runtime.ready;
  assert.equal('resolveAttachments' in received.at(-1), false);
  const headers = new Headers(received.at(-1).prepareHeaders({ sessionId: 'session-1' }, {}));
  assert.equal(headers.get('x-heluo-client'), iamManifest.version);
  assert.equal(headers.get('x-deepseek-harness-session-id'), 'session-1');
  assert.equal(headers.get('x-deepseek-harness-user-id'), 'person-a');
});

test('inference requests merge the enterprise header set after the host hook (issue #557)', async t => {
  const received = [];
  const adapter = () => ({
    providerInfo: id => ({ id, name: '企业模型' }),
    listModels: async () => [],
    resolveModel: async (provider, model) => ({ provider, id: model, name: model }),
    prepareCall: async (provider, model) => ({ model: { provider, id: model }, stream: () => (async function* () { })() }),
    stream: () => (async function* () { })(),
  });
  const f = fixture({
    prepareHeaders: (request, headers) => {
      headers.set('x-host-hook', 'one');
      headers.set('x-deepseek-harness-session-id', 'stale-session');
      headers.set('x-deepseek-harness-compact', '1');
      headers.set('x-deepseek-harness-user-id', 'stale-user');
      headers.set('x-dsh-auth-token', 'host-native-token');
      headers.set('x-api-key', 'host-native-key');
      headers.set('authorization', 'Bearer host-old');
      headers.set('X-IAM-Token', 'host-old-token');
      headers.set('X-Consumer-Type', 'personal');
      return headers;
    },
    createAdapter: async options => { received.push(options); return adapter(); },
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  const prepare = received.at(-1).prepareHeaders;
  const headers = new Headers(prepare({ sessionId: 'session-1', purpose: 'compaction' }, new Headers()));
  assert.equal(headers.get('x-host-hook'), 'one');
  assert.equal(headers.get('x-heluo-client'), iamManifest.version);
  assert.equal(headers.get('x-deepseek-harness-session-id'), 'session-1');
  assert.equal(headers.get('x-deepseek-harness-compact'), '1');
  assert.equal(headers.get('x-deepseek-harness-user-id'), 'person-a');
  // Native triggers stay triggers: no session and no compaction means no header,
  // even when the host hook pre-filled stale values for another request.
  const ordinary = new Headers(prepare({}, new Headers()));
  assert.equal(ordinary.get('x-deepseek-harness-session-id'), null);
  assert.equal(ordinary.get('x-deepseek-harness-compact'), null);
  assert.equal(ordinary.get('x-deepseek-harness-user-id'), 'person-a');
  // Signed out: the audit identity disappears, the admission marker stays.
  f.change({ state: 'signed-out', principal: null });
  const signedOut = new Headers(prepare({ sessionId: 'session-1' }, new Headers()));
  assert.equal(signedOut.get('x-deepseek-harness-user-id'), null);
  assert.equal(signedOut.get('x-heluo-client'), iamManifest.version);
  // DeepSeek-native credentials never ride the enterprise channel.
  for (const headers of [ordinary, signedOut]) {
    assert.equal(headers.get('x-dsh-auth-token'), null);
    assert.equal(headers.get('x-api-key'), null);
    assert.equal(headers.get('authorization'), null);
    assert.equal(headers.get('x-iam-token'), null);
    assert.equal(headers.get('x-consumer-type'), null);
  }
});

test('a non-sendable audit identity is omitted with a diagnostic (issue #560 review)', async t => {
  const logs = [];
  const received = [];
  const adapter = () => ({
    providerInfo: id => ({ id, name: '企业模型' }),
    listModels: async () => [],
    resolveModel: async (provider, model) => ({ provider, id: model, name: model }),
    prepareCall: async (provider, model) => ({ model: { provider, id: model }, stream: () => (async function* () { })() }),
    stream: () => (async function* () { })(),
  });
  const f = fixture({
    logFailure: (detailCode, code) => logs.push([detailCode, code]),
    createAdapter: async options => { received.push(options); return adapter(); },
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  f.change({ principal: 'person-非ASCII' });
  const headers = new Headers(received.at(-1).prepareHeaders({}, new Headers()));
  received.at(-1).prepareHeaders({}, new Headers());
  assert.equal(headers.get('x-deepseek-harness-user-id'), null);
  assert.deepEqual(logs.at(-1), ['ENTERPRISE_IDENTITY_HEADER_DROPPED', 'ENTERPRISE_IDENTITY_FAULT']);
  assert.equal(logs.filter(([detail]) => detail === 'ENTERPRISE_IDENTITY_HEADER_DROPPED').length, 1);
});

test('a failing IAM view omits the user header and records a diagnostic (issue #560 review)', async t => {
  const logs = [];
  const received = [];
  const adapter = () => ({
    providerInfo: id => ({ id, name: '企业模型' }),
    listModels: async () => [],
    resolveModel: async (provider, model) => ({ provider, id: model, name: model }),
    prepareCall: async (provider, model) => ({ model: { provider, id: model }, stream: () => (async function* () { })() }),
    stream: () => (async function* () { })(),
  });
  const f = fixture({
    logFailure: (detailCode, code) => logs.push([detailCode, code]),
    createAdapter: async options => { received.push(options); return adapter(); },
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  const view = f.iam.getView;
  f.iam.getView = () => { throw new Error('view unavailable'); };
  const headers = new Headers(received.at(-1).prepareHeaders({ sessionId: 'session-1' }, new Headers()));
  received.at(-1).prepareHeaders({}, new Headers());
  f.iam.getView = view;
  assert.equal(headers.get('x-deepseek-harness-user-id'), null);
  assert.equal(headers.get('x-heluo-client'), iamManifest.version);
  assert.deepEqual(logs.at(-1), ['ENTERPRISE_IDENTITY_RESOLVE_FAILED', 'ENTERPRISE_IDENTITY_FAULT']);
  assert.equal(logs.filter(([detail]) => detail === 'ENTERPRISE_IDENTITY_RESOLVE_FAILED').length, 1);
  f.change({ state: 'signed-out', principal: null });
  received.at(-1).prepareHeaders({}, new Headers());
  assert.equal(logs.filter(([detail]) => detail === 'ENTERPRISE_IDENTITY_RESOLVE_FAILED').length, 1);
  assert.equal(logs.some(([detail]) => detail === 'ENTERPRISE_IDENTITY_RECOVERED'), false);
});

for (const [mode, code] of [['throw', 'INVALID_ATTACHMENT_REF'], ['finish', 'IMAGE_REQUEST_TOO_LARGE'], ['finish', 'INVALID_IMAGE']]) {
  test(`observed image calls retry a local ${code} (${mode}) once and keep the diagnostic (issue #1039)`, async t => {
    const home = mkdtempSync(join(tmpdir(), 'forge-iam-image-'));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const attempts = [];
    const reports = [];
    const f = fixture({
      beginModelObservation: () => report => reports.push(report),
      diagnoseFailure: createModelFailureLogger({ home }),
      createAdapter: async () => ({
        resolveModel: async (provider, model) => ({ provider, id: model, name: model }),
        async *stream({ messages }) {
          const offloaded = messages[0].content[0].offloaded === true;
          attempts.push(offloaded);
          if (!offloaded) {
            const failure = { code, message: 'private-image-detail' };
            if (mode === 'throw') throw Object.assign(new Error(failure.message), { code });
            yield { type: 'finish', reason: { kind: 'error', failure } };
            return;
          }
          yield { type: 'finish', reason: { kind: 'stop' } };
        },
      }),
    });
    t.after(() => f.runtime.dispose());
    await f.runtime.ready;
    const prepared = await f.adapter.prepareCall(options.provider, options.model);
    const request = { ...options, sessionId: 'synthetic-session',
      messages: [{ role: 'user', content: [{ type: 'image', attachment: { attachmentId: 'synthetic-image' } }] }] };
    const result = await chunks(prepared.stream(request));
    assert.equal(result.at(-1).reason.kind, 'stop');
    assert.deepEqual(attempts, [false, true]);
    assert.deepEqual(reports.map(report => report.outcome), ['success']);
    assert.equal(reports[0].first_error_code, 'content');
    const text = readFileSync(join(home, 'logs', 'forge-iam-model-failures.jsonl'), 'utf8');
    assert.doesNotMatch(text, /private-image-detail|synthetic-image|synthetic-session/);
    const event = JSON.parse(text);
    assert.equal(event.detailCode, code);
    assert.equal(event.code, 'ENTERPRISE_REQUEST_UNSUPPORTED');
    assert.equal(event.stage, 'local');
  });
}

test('a gateway that refuses images downgrades that conversation instead of poisoning every later turn (issue #321)', async t => {
  const attempts = [];
  const f = fixture({
    createAdapter: async () => ({
      providerInfo: id => ({ id, name: '企业模型' }),
      providerRetryPolicy: () => undefined,
      resolveModel: async (provider, model) => ({ provider, id: model, name: model }),
      async *stream(options) {
        attempts.push(options.messages);
        const carrying = options.messages.some(message => Array.isArray(message?.content)
          && message.content.some(block => block?.type === 'image' && block.offloaded !== true));
        if (carrying) throw Object.assign(new Error('images are not supported by this model'), { status: 400 });
        yield { type: 'text', text: 'text only' };
        yield { type: 'finish', reason: { kind: 'stop' } };
      },
    }),
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  const conversation = {
    provider: 'enterprise', model: 'enterprise-chat', sessionId: 'session-with-images',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'look at this' }, { type: 'image', attachment: { attachmentId: 'image-1' } }] }],
  };
  const send = request => (async () => chunks(await (await f.adapter.prepareCall(request.provider, request.model)).stream(request)))();
  // The refused turn is retried once with the image projected as a placeholder,
  // so the person still gets an answer instead of losing the conversation.
  const first = await send(conversation);
  assert.equal(attempts.length, 2);
  assert.equal(attempts[1][0].content[1].offloaded, true);
  assert.equal(first.at(-1).reason.kind, 'stop');
  // The downgrade is remembered per conversation: later turns never send the
  // image at all, so they stop paying for a refusal first.
  const second = await send(conversation);
  assert.equal(attempts.length, 3);
  assert.equal(attempts[2][0].content[1].offloaded, true);
  assert.equal(second.at(-1).reason.kind, 'stop');
  // Another conversation is untouched: it still tries its image first.
  const other = { ...conversation, sessionId: 'session-other' };
  await send(other);
  assert.equal(attempts.length, 5);
  assert.equal(attempts[3][0].content[1].offloaded, undefined);
  assert.equal(attempts[4][0].content[1].offloaded, true);
});

test('only an image refusal downgrades a conversation: a plain outage keeps the images (issue #321)', async t => {
  const attempts = [];
  const f = fixture({
    createAdapter: async () => ({
      providerInfo: id => ({ id, name: '企业模型' }),
      providerRetryPolicy: () => undefined,
      resolveModel: async (provider, model) => ({ provider, id: model, name: model }),
      async *stream(options) {
        attempts.push(options.messages);
        throw Object.assign(new Error('gateway is down'), { status: 503 });
      },
    }),
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  const conversation = {
    provider: 'enterprise', model: 'enterprise-chat', sessionId: 'session-outage',
    messages: [{ role: 'user', content: [{ type: 'image', attachment: { attachmentId: 'image-2' } }] }],
  };
  const first = await chunks(await (await f.adapter.prepareCall(conversation.provider, conversation.model)).stream(conversation));
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0][0].content[0].offloaded, undefined);
  assert.equal(first.at(-1).reason.failure.code, 'ENTERPRISE_GATEWAY_UNAVAILABLE');
  // Nothing was downgraded, so the next turn still carries the image.
  await chunks(await (await f.adapter.prepareCall(conversation.provider, conversation.model)).stream(conversation));
  assert.equal(attempts.length, 2);
  assert.equal(attempts[1][0].content[0].offloaded, undefined);
});

test('a refusal that survives the placeholder retry is not remembered (issue #321)', async t => {
  const attempts = [];
  const f = fixture({
    createAdapter: async () => ({
      providerInfo: id => ({ id, name: '企业模型' }),
      providerRetryPolicy: () => undefined,
      resolveModel: async (provider, model) => ({ provider, id: model, name: model }),
      async *stream(options) {
        attempts.push(options.messages);
        // A parameter error, not an image problem: dropping images cannot fix it.
        throw Object.assign(new Error('max_tokens is out of range'), { status: 400 });
      },
    }),
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  const conversation = {
    provider: 'enterprise', model: 'enterprise-chat', sessionId: 'session-parameter-error',
    messages: [{ role: 'user', content: [{ type: 'image', attachment: { attachmentId: 'image-3' } }] }],
  };
  const send = async () => chunks(await (await f.adapter.prepareCall(conversation.provider, conversation.model)).stream(conversation));
  const first = await send();
  // One placeholder attempt is spent, and it failed for the same reason.
  assert.equal(attempts.length, 2);
  assert.equal(first.at(-1).reason.failure.code, 'ENTERPRISE_GATEWAY_REQUEST_REJECTED');
  // Nothing was remembered, so the next turn still sends the image: dropping it
  // never solved anything, and the person may have fixed the real parameter.
  await send();
  assert.equal(attempts[2][0].content[0].offloaded, undefined);
});

test('the downgrade follows the target model, so switching models tries images again (issue #321)', async t => {
  const attempts = [];
  const f = fixture({
    fetch: async () => new Response(JSON.stringify({ data: [{ id: 'enterprise-chat' }, { id: 'enterprise-vision' }] })),
    selection: { models: { 'enterprise-chat': {}, 'enterprise-vision': {} }, defaultModelId: 'enterprise-chat' },
    createAdapter: async () => ({
      providerInfo: id => ({ id, name: '企业模型' }),
      providerRetryPolicy: () => undefined,
      resolveModel: async (provider, model) => ({ provider, id: model, name: model }),
      async *stream(options) {
        attempts.push(options.messages);
        const carrying = options.messages.some(message => Array.isArray(message?.content)
          && message.content.some(block => block?.type === 'image' && block.offloaded !== true));
        if (carrying && options.model === 'enterprise-chat') throw Object.assign(new Error('no vision here'), { status: 400 });
        yield { type: 'text', text: 'ok' };
        yield { type: 'finish', reason: { kind: 'stop' } };
      },
    }),
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  const conversation = {
    provider: 'enterprise', sessionId: 'session-model-switch',
    messages: [{ role: 'user', content: [{ type: 'image', attachment: { attachmentId: 'image-4' } }] }],
  };
  const send = async model => chunks(await (await f.adapter.prepareCall('enterprise', model)).stream({ ...conversation, model }));
  await send('enterprise-chat');
  assert.equal(attempts.length, 2);
  // The same conversation, same model: the image is skipped from the start.
  await send('enterprise-chat');
  assert.equal(attempts.length, 3);
  assert.equal(attempts[2][0].content[0].offloaded, true);
  // Switching to another model must try its images again.
  await send('enterprise-vision');
  assert.equal(attempts.length, 4);
  assert.equal(attempts[3][0].content[0].offloaded, undefined);
});

test('a catalogue 429 waits as long as Retry-After asks (issue #304)', async t => {
  const f = fixture({
    fetch: async () => new Response('slow down', { status: 429, headers: { 'retry-after': '7' } }),
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  await f.runtime.refresh().catch(() => { });
  const view = f.runtime.getView();
  assert.equal(view.state, 'error');
  // The advertised retry deadline follows the header, not the local backoff.
  assert.ok(Number.isFinite(view.retryAt));
  const waitMs = view.retryAt - Date.now();
  assert.ok(waitMs > 5000 && waitMs <= 7000, `expected ~7s, got ${waitMs}ms`);
});

test('a Retry-After above the ceiling leaves the failure visible (issue #304)', async t => {
  const f = fixture({ fetch: async () => new Response('slow down', { status: 429, headers: { 'retry-after': '120' } }) });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  await f.runtime.refresh().catch(() => { });
  // Waiting two minutes silently is worse than showing the failure now.
  assert.equal(f.runtime.getView().retryAt, null);
});

test('catalogue retries stop after three attempts in total (issue #304)', async t => {
  let calls = 0;
  const f = fixture({
    fetch: async () => {
      calls += 1;
      return new Response('down', { status: 503, headers: { 'retry-after': '0' } });
    },
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;   // first attempt already failed
  const deadline = Date.now() + 5_000;
  while (calls < 3 && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  await new Promise(resolve => setTimeout(resolve, 50));
  // initial + at most two retries; a fourth request would mean the ceiling moved.
  assert.equal(calls, 3, `expected exactly 3 attempts, got ${calls}`);
});

test('a later Retry-After replaces a pending shorter retry (issue #304)', async t => {
  let calls = 0;
  let status = 429;
  let retryAfter = '2';
  const f = fixture({
    fetch: async () => {
      calls += 1;
      return new Response('slow down', { status, headers: { 'retry-after': retryAfter } });
    },
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;                       // first failure schedules ~2s
  const first = f.runtime.getView().retryAt;
  assert.ok(Number.isFinite(first));
  retryAfter = '30';
  await f.runtime.refresh().catch(() => { });  // manual refresh learns 30s
  const second = f.runtime.getView().retryAt;
  assert.ok(Number.isFinite(second));
  // The pending 2s retry must not fire earlier than the latest hint allows.
  assert.ok(second - Date.now() > 20000, `expected the longer wait, got ${second - Date.now()}ms`);
  assert.equal(calls, 2);
});

test('a too-long Retry-After cancels a pending retry instead of firing early (issue #304)', async t => {
  let retryAfter = '2';
  const f = fixture({
    fetch: async () => new Response('slow down', { status: 429, headers: { 'retry-after': retryAfter } }),
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;                       // schedules a short retry
  assert.ok(Number.isFinite(f.runtime.getView().retryAt));
  retryAfter = '120';
  await f.runtime.refresh().catch(() => { });  // now the gateway asks for two minutes
  assert.equal(f.runtime.getView().retryAt, null);
});

test('a valid but very long Retry-After is not mistaken for "no hint" (issue #304)', async t => {
  // 86400 seconds parses fine; falling back to the 2s local backoff would hammer
  // a gateway that explicitly asked for a day.
  const f = fixture({ fetch: async () => new Response('later', { status: 429, headers: { 'retry-after': '86400' } }) });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  assert.equal(f.runtime.getView().retryAt, null);
});

test('the last scheduled retry still honours a newer longer Retry-After (issue #304)', async t => {
  let calls = 0;
  let retryAfter = '0';
  const f = fixture({
    fetch: async () => {
      calls += 1;
      // Call 1 uses Retry-After: 0 to reach the second retry immediately;
      // call 2 schedules the final retry with a 2s wait so it stays pending.
      const header = calls === 2 ? '2' : retryAfter;
      return new Response('slow down', { status: 429, headers: { 'retry-after': header } });
    },
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  // Wait until call 2 has scheduled the final retry (`retryAttempt === retryDelays.length`).
  const deadline = Date.now() + 5_000;
  while (calls < 2 && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(calls, 2, `expected 2 attempts to reach the final scheduled retry, got ${calls}`);
  assert.ok(Number.isFinite(f.runtime.getView().retryAt), 'final retry must be pending before manual refresh');
  retryAfter = '3600';
  await f.runtime.refresh().catch(() => { });
  // The pending (last) retry must be cancelled, not fired against the gateway.
  assert.equal(f.runtime.getView().retryAt, null);
});

test('a failed first directory read reports the same gateway cause on both entries (issue #380)', async t => {
  const f = fixture({ fetch: async () => new Response('{}', { status: 503 }) });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  assert.equal(f.runtime.getView().error, 'ENTERPRISE_GATEWAY_UNAVAILABLE');
  // Direct entry.
  const prepared = await f.adapter.prepareCall('enterprise', 'enterprise-chat').then(() => null, error => error);
  assert.equal(prepared?.code, 'ENTERPRISE_GATEWAY_UNAVAILABLE');
  // Stream guard entry: the same directory failure must not become a generic
  // "models unavailable", or the two entries would describe different causes.
  const streamed = await chunks(f.guard({ provider: 'enterprise', model: 'enterprise-chat', messages: [] }, async function* () {
    yield { type: 'text', text: 'leak' };
  }));
  assert.equal(streamed[0].reason.failure.code, 'ENTERPRISE_GATEWAY_UNAVAILABLE');
});

test('a manual route and the stream guard agree when the directory failed (issue #380)', async t => {
  const f = fixture({
    selection: { models: { 'manual-enabled': {} }, defaultModelId: 'manual-enabled', manual: [{ id: 'manual-enabled' }] },
    fetch: async () => new Response('{}', { status: 503 }),
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  // With a recorded directory failure the manual route does not bypass the
  // refusal: both entries report the gateway cause (see `denialFor`).
  const prepared = await f.adapter.prepareCall('enterprise', 'manual-enabled').then(call => ({ call }), error => ({ error }));
  const fromCall = prepared.error
    ? { code: prepared.error.code }
    : { code: (await chunks(prepared.call.stream({ provider: 'enterprise', model: 'manual-enabled', messages: [] }))).at(-1)?.reason?.failure?.code ?? null };
  const resolvedError = await f.adapter.resolveModel('enterprise', 'manual-enabled').then(() => null, error => error);
  const streamed = await chunks(f.guard({ provider: 'enterprise', model: 'manual-enabled', messages: [] }, async function* () {
    yield { type: 'text', text: 'ok' };
  }));
  const fromGuard = streamed.at(-1)?.reason?.failure?.code ?? null;
  // A manual route with a locally built adapter stays callable even when the
  // directory failed (see `same-account relogin`); all three entries agree.
  assert.equal(fromCall.code, null);
  assert.equal(resolvedError, null, 'resolveModel must serve the manual route too');
  assert.equal(fromGuard, null);
});

test('only a directory that was actually read can say the model is not offered (issue #380)', async t => {
  const f = fixture({
    selection: { models: { 'manual-enabled': {} }, defaultModelId: 'manual-enabled', manual: [{ id: 'manual-enabled' }] },
    fetch: async () => new Response(JSON.stringify({ data: [] })),
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  const prepared = await f.adapter.prepareCall('enterprise', 'ghost').then(() => null, error => error);
  assert.equal(prepared?.code, 'ENTERPRISE_MODEL_NOT_ALLOWED');
  const streamed = await chunks(f.guard({ provider: 'enterprise', model: 'ghost', messages: [] }, async function* () {
    yield { type: 'text', text: 'leak' };
  }));
  assert.equal(streamed[0].reason.failure.code, 'ENTERPRISE_MODEL_NOT_ALLOWED');
  assert.match(streamed[0].reason.failure.message, /企业目录未提供该模型/u);
});

test('adapter-init failure plus a directory 403 reports one reason on every entry (issue #380 review)', async t => {
  let dispatch = 0;
  const f = fixture({
    selection: { models: { 'manual-enabled': {} }, manual: [{ id: 'manual-enabled' }] },
    fetch: async () => new Response('{"data":[]}', { status: 403 }),
    async createAdapter() { throw new TypeError('synthetic adapter failure'); },
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready.catch(() => { });
  await assert.rejects(f.runtime.refresh(), { code: 'ENTERPRISE_GATEWAY_FORBIDDEN' });
  // The directory cause stays visible in the view.
  assert.equal(f.runtime.getView().error, 'ENTERPRISE_GATEWAY_FORBIDDEN');
  const request = { ...options, model: 'manual-enabled' };
  const prepared = await f.adapter.prepareCall('enterprise', 'manual-enabled').then(() => null, error => error);
  const resolvedError = await f.adapter.resolveModel('enterprise', 'manual-enabled').then(() => null, error => error);
  const streamed = await chunks(f.guard(request, async function* () { dispatch += 1; yield { type: 'text', text: 'leak' }; }));
  const codes = [prepared?.code, resolvedError?.code, streamed.at(-1)?.reason?.failure?.code];
  // Nothing can serve the call, so all three entries must name the same cause.
  assert.deepEqual([...new Set(codes)], ['ENTERPRISE_MODELS_UNAVAILABLE'], `entries disagreed: ${codes.join(' / ')}`);
  assert.equal(dispatch, 0, 'a refused call must not reach the transport');
});

test('a catalogue model keeps the shared no-adapter cause across all three entries (issue #380 review)', async t => {
  // `manual-enabled` used to be the only covered shape; a catalogue model goes
  // through the model-level denial first, so this case pins the check order.
  const f = fixture({
    selection: { models: { 'enterprise-chat': {} } },
    fetch: async () => new Response('{"data":[{"id":"enterprise-chat"}]}', { status: 403 }),
    async createAdapter() { throw new TypeError('synthetic adapter failure'); },
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready.catch(() => { });
  await assert.rejects(f.runtime.refresh(), { code: 'ENTERPRISE_GATEWAY_FORBIDDEN' });
  const request = { ...options, model: 'enterprise-chat' };
  const prepared = await f.adapter.prepareCall('enterprise', 'enterprise-chat').then(() => null, error => error);
  const resolvedError = await f.adapter.resolveModel('enterprise', 'enterprise-chat').then(() => null, error => error);
  const streamed = await chunks(f.guard(request, async function* () { yield { type: 'text', text: 'leak' }; }));
  const codes = [prepared?.code, resolvedError?.code, streamed.at(-1)?.reason?.failure?.code];
  // No adapter was ever built here, so the directory failure is the only cause;
  // what matters is that all three entries name that same cause.
  assert.deepEqual([...new Set(codes)], ['ENTERPRISE_GATEWAY_FORBIDDEN'], `entries disagreed: ${codes.join(' / ')}`);
  assert.equal(f.runtime.getView().error, 'ENTERPRISE_GATEWAY_FORBIDDEN');
});

test('selecting a default enables the selected model and preserves existing model options', async t => {
  const f = fixture({
    selection: {
      models: { 'model-a': { maxTokens: 4096 } },
      defaultModelId: 'model-a',
    },
    fetch: async () => new Response(JSON.stringify({
      data: [{ id: 'model-a', streaming: true }, { id: '__proto__', streaming: true }],
    })),
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  assert.equal(f.runtime.getView().defaultModelId, 'model-a');

  const switched = await f.runtime.updateModelOptions(undefined, undefined, { defaultModelId: '__proto__' });
  assert.equal(switched.persisted, true);
  assert.equal(switched.defaultModelId, '__proto__');
  assert.deepEqual(f.selection, { defaultModelId: '__proto__', models: { 'model-a': { maxTokens: 4096 }, ['__proto__']: {} } });

  const newOptions = { 'model-a': { maxTokens: 8192 } };
  const replaced = await f.runtime.updateModelOptions(newOptions, undefined, { defaultModelId: 'model-a' });
  assert.equal(replaced.persisted, true);
  assert.equal(replaced.defaultModelId, 'model-a');
  assert.deepEqual(f.selection, { defaultModelId: 'model-a', models: newOptions });
});

test('an invalid explicit default rejects the whole enterprise model selection', async t => {
  const original = { defaultModelId: 'model-a', models: { 'model-a': { maxTokens: 4096 } } };
  let directory = [
    { id: 'model-a' }, { id: 'model-b' }, { id: 'retiring' },
    { id: 'model-nostream', capabilities: { streaming: false } },
  ];
  const f = fixture({
    selection: original,
    fetch: async () => new Response(JSON.stringify({ data: directory })),
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  directory = directory.filter(({ id }) => id !== 'retiring');
  await f.runtime.refresh();
  const changedOptions = { 'model-b': { maxTokens: 8192 } };

  for (const [defaultModelId, options] of [
    ...['unknown', 'retiring', 'model-nostream'].flatMap(id => [[id, undefined], [id, { ...changedOptions, [id]: {} }]]),
    ['model-a', changedOptions],
    ['model-b', {}],
  ]) {
    await t.test(`${defaultModelId} with ${options === undefined ? 'current' : 'submitted'} options`, async () => {
      const before = f.runtime.getView();
      const eventCount = f.events.length;
      await assert.rejects(f.runtime.updateModelOptions(options, undefined, { defaultModelId }), { code: 'IAM_REQUEST_INVALID' });
      assert.deepEqual(f.runtime.getView(), before);
      assert.equal(f.events.length, eventCount);
      assert.equal(f.selectionWrites, 0);
      assert.deepEqual(f.selection, original);
    });
  }

  directory = [];
  await f.runtime.refresh();
  const empty = f.runtime.getView();
  assert.deepEqual(empty.models, []);
  for (const options of [undefined, { 'model-a': {} }]) {
    await assert.rejects(f.runtime.updateModelOptions(options, undefined, { defaultModelId: 'model-a' }), { code: 'IAM_REQUEST_INVALID' });
    assert.deepEqual(f.runtime.getView(), empty);
    assert.equal(f.selectionWrites, 0);
    assert.deepEqual(f.selection, original);
  }
});

test('an unwritten explicit default can be saved by retrying the same selection', async t => {
  const original = { defaultModelId: 'model-a', models: { 'model-a': { maxTokens: 4096 } } };
  const f = fixture({
    selection: original,
    fetch: async () => new Response(JSON.stringify({ data: [{ id: 'model-a' }, { id: 'model-b' }] })),
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  let writable = false;
  const settings = {
    assertCurrent() {},
    async verify() {},
    async saveSelection(selection) {
      if (!writable) throw new IamError('IAM_MODEL_SELECTION_UNWRITTEN', 'synthetic write failure');
      return f.iam.saveModelSelection(selection);
    },
  };
  const selectModel = () => f.runtime.updateModelOptions(undefined, settings, { defaultModelId: 'model-b' });

  const first = await selectModel();
  assert.equal(first.persisted, false);
  assert.equal(first.defaultModelId, 'model-b');
  assert.equal(f.runtime.getView().selectionError, 'IAM_MODEL_SELECTION_UNWRITTEN');
  assert.equal(f.selectionWrites, 0);
  assert.deepEqual(f.selection, original);

  writable = true;
  const retried = await selectModel();
  assert.equal(retried.persisted, true);
  assert.equal(retried.defaultModelId, 'model-b');
  assert.equal(f.runtime.getView().selectionError, null);
  assert.equal(f.selectionWrites, 1);
  assert.deepEqual(f.selection, { defaultModelId: 'model-b', models: { ...original.models, 'model-b': {} } });
});

test('a call refused because the runtime was disposed is diagnosable as such, without changing the user code (issue #895)', async t => {
  const home = mkdtempSync(join(tmpdir(), 'forge-iam-disposed-diagnostics-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const log = join(home, 'logs', 'forge-iam-model-failures.jsonl');
  const f = fixture({ diagnoseFailure: createModelFailureLogger({ home }) });
  await f.runtime.ready;
  await f.runtime.dispose();

  const denied = await chunks(f.adapter.stream({ ...options, messages: [{ role: 'user', content: 'test' }] }));
  // The user-facing contract is unchanged: one shared code, one shared shape.
  assert.equal(denied.at(-1).reason.failure.code, 'ENTERPRISE_MODELS_UNAVAILABLE');
  // The diagnostic record, though, separates "the local service stopped"
  // from "the enterprise model layer is broken", and carries no config advice.
  const rows = readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
  const disposed = rows.find(row => row.detailCode === 'MODEL_RUNTIME_DISPOSED');
  assert.ok(disposed, `expected a MODEL_RUNTIME_DISPOSED row, got: ${JSON.stringify(rows)}`);
  assert.equal(disposed.code, 'ENTERPRISE_MODELS_UNAVAILABLE');
  assert.doesNotMatch(disposed.message, /管理员|配置/u);
});

test('a session that ends mid-call keeps its own diagnostic code, distinct from a disposed runtime (issue #895)', async t => {
  const home = mkdtempSync(join(tmpdir(), 'forge-iam-session-diagnostics-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const log = join(home, 'logs', 'forge-iam-model-failures.jsonl');
  const f = fixture({ diagnoseFailure: createModelFailureLogger({ home }) });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;

  f.change({ state: 'signed-out', principal: null });
  await tick();
  const denied = await chunks(f.adapter.stream({ ...options, messages: [{ role: 'user', content: 'test' }] }));
  assert.equal(denied.at(-1).reason.failure.code, 'IAM_LOGIN_REQUIRED');
  const rows = readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
  assert.ok(rows.every(row => row.detailCode !== 'MODEL_RUNTIME_DISPOSED'), 'a signed-out session is not a disposed runtime');
});

test('dispose 后非 Disposed 拒绝的失败保留真实诊断码：prepare 期间服务停止不吞 SERVER 原因 (issue #895)', async t => {
  const home = mkdtempSync(join(tmpdir(), 'forge-iam-disposed-race-diagnostics-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const log = join(home, 'logs', 'forge-iam-model-failures.jsonl');
  // The backend prepare crosses the dispose boundary: preparation is in flight
  // when the runtime stops, then the gateway answers with its own failure.
  // That failure is evidence about the gateway, not about the local service
  // stopping, so its diagnostic code must survive disposal.
  let runtime;
  const f = fixture({
    diagnoseFailure: createModelFailureLogger({ home }),
    createAdapter: async () => ({
      async resolveModel(provider, model) { return { provider, id: model, name: model }; },
      async prepareCall() {
        await runtime.dispose();
        throw Object.assign(new Error('synthetic gateway failure'), { code: 'SERVER' });
      },
      async *stream() { yield { type: 'finish', reason: { kind: 'stop' } }; },
    }),
  });
  runtime = f.runtime;
  await f.runtime.ready;

  await assert.rejects(f.adapter.prepareCall('enterprise', 'enterprise-chat'), { code: 'SERVER' });
  const rows = readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
  const raced = rows.find(row => row.code === 'ENTERPRISE_GATEWAY_UNAVAILABLE');
  assert.ok(raced, `expected a real-cause diagnostic row, got: ${JSON.stringify(rows)}`);
  assert.equal(raced.detailCode, 'SERVER');
  assert.match(raced.message, /不可用|无法连接|网络/u);
  assert.ok(rows.every(row => row.detailCode !== 'MODEL_RUNTIME_DISPOSED'), 'a gateway failure racing disposal is not a disposed refusal');
});

test('updateModelOptions rejects contextWindow exceeding MAX_USER_CONTEXT_WINDOW and getView exposes maxContextWindow', async t => {
  const f = fixture();
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;

  assert.equal(f.runtime.getView().maxContextWindow, 256000);

  await f.runtime.updateModelOptions({ 'enterprise-chat': { contextWindow: '128K' } });
  assert.equal(f.runtime.getView().models[0].contextWindow, 128000);

  await assert.rejects(
    f.runtime.updateModelOptions({ 'enterprise-chat': { contextWindow: '1M' } }),
    (err) => err?.code === 'IAM_REQUEST_INVALID' && /256K/.test(err.message),
  );
  await assert.rejects(
    f.runtime.updateModelOptions({ 'enterprise-chat': { contextWindow: 256001 } }),
    (err) => err?.code === 'IAM_REQUEST_INVALID' && /256K/.test(err.message),
  );
  // Existing saved options must remain intact after rejection.
  assert.equal(f.runtime.getView().models[0].contextWindow, 128000);
});

test('context recovery drops only obsolete overrides, including absent models, without writing on load', async t => {
  const legacy = {
    defaultModelId: 'flash',
    models: {
      flash: { contextWindow: '1M', maxTokens: '128K', name: 'Flash', reasoningEfforts: { high: 'high' } },
      chat: { contextWindow: '256K' },
      manual: { contextWindow: 262144, inputModalities: ['text', 'image'] },
      absent: { contextWindow: '512K', name: 'Saved' },
    },
    manual: [{ id: 'manual' }],
  };
  const f = fixture({
    selection: structuredClone(legacy),
    fetch: async () => Response.json({ data: [
      { id: 'flash', capabilities: { context_length: 1000000 } },
      { id: 'chat', capabilities: { context_length: 128000 } },
    ] }),
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  const current = f.runtime.getView();
  assert.deepEqual(current.modelOptions, {
    flash: { contextWindow: '256K', maxTokens: '128K', name: 'Flash', reasoningEfforts: { high: 'high' } },
    chat: { contextWindow: '256K' },
    manual: { contextWindow: '256K', inputModalities: ['text', 'image'] },
    absent: { contextWindow: '256K', name: 'Saved' },
  });
  assert.equal(current.defaultModelId, 'flash');
  assert.deepEqual(current.enabled, Object.keys(legacy.models));
  const byId = id => current.models.find(model => model.id === id);
  assert.equal(byId('flash').contextWindow, 256000);
  assert.equal(byId('chat').gatewayContextWindow, 128000);
  assert.equal(byId('chat').contextWindow, 256000);
  assert.equal(byId('manual').contextWindow, 256000);
  assert.equal(f.selectionWrites, 0);
  assert.deepEqual(f.selection, legacy);
  await assert.rejects(f.runtime.updateModelOptions(legacy.models), { code: 'IAM_REQUEST_INVALID' });
  assert.equal(f.selectionWrites, 0);
  const result = await f.runtime.updateModelOptions({ ...current.modelOptions, chat: { contextWindow: '200K' } });
  assert.equal(result.persisted, true);
  assert.equal(f.selectionWrites, 1);
  assert.equal(f.selection.models.chat.contextWindow, '200K');
  assert.deepEqual(f.selection.models.flash, current.modelOptions.flash);
  assert.deepEqual(f.selection.models.manual, current.modelOptions.manual);
});

test('context recovery also applies to a default-only merge from a peer Host', async t => {
  const f = fixture();
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  const merged = { models: { 'enterprise-chat': { contextWindow: '1M', maxTokens: '32K' } } };
  await f.runtime.updateModelOptions(undefined, {
    assertCurrent() {},
    async verify() {},
    async saveSelection() { return merged; },
  }, { defaultModelId: 'enterprise-chat' });
  const view = f.runtime.getView();
  assert.deepEqual(view.modelOptions, { 'enterprise-chat': { contextWindow: '256K', maxTokens: '32K' } });
  assert.equal(view.models[0].contextWindow, 256000);
  assert.equal(merged.models['enterprise-chat'].contextWindow, '1M');
});

test('refresh preserves 128K maxTokens at 128K contextWindow and drops enabled selection if gateway shrinks below MIN_CONTEXT_WINDOW', async t => {
  let contextLength = 256000;
  const f = fixture({
    fetch: async () => new Response(JSON.stringify({
      data: [{ id: 'enterprise-chat', capabilities: { context_length: contextLength, max_output_tokens: 32000 } }],
    })),
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  await f.runtime.updateModelOptions({ 'enterprise-chat': { maxTokens: '128K' } });
  assert.equal(f.runtime.getView().models[0].maxTokens, 128000);

  // Under DSH 0.4, 128K output remains solvable when gateway shrinks context window to 128K
  contextLength = 128000;
  await f.runtime.refresh();
  const [model] = f.runtime.getView().models;
  assert.equal(model.contextWindow, 128000);
  assert.equal(model.maxTokens, 128000);

  // Shrinking below MIN_CONTEXT_WINDOW (32769) drops the unsolvable model from enabled modelOptions
  contextLength = 16384;
  await f.runtime.refresh();
  assert.deepEqual(f.runtime.getView().modelOptions, {});
});

test('cold-start preserves valid single maxTokens override on a 1M gateway model across initial refresh', async t => {
  const savedSelection = {
    saved: true,
    subject: 'user-1',
    defaultModelId: 'big-1m',
    models: { 'big-1m': { maxTokens: '256K' } },
    manual: [],
  };
  const f = fixture({
    fetch: async () => new Response(JSON.stringify({
      data: [{ id: 'big-1m', capabilities: { context_length: 1000000, max_output_tokens: 64000 } }],
    })),
    selection: structuredClone(savedSelection),
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  const [model] = f.runtime.getView().models;
  assert.equal(model.contextWindow, 1000000);
  assert.equal(model.maxTokens, 256000);
});

test('updating visible manual model while gateway is unreachable preserves single maxTokens override on absent 1M model', async t => {
  let gatewayOnline = false;
  const savedSelection = {
    saved: true,
    subject: 'user-1',
    defaultModelId: 'manual-1',
    models: { 'big-1m': { maxTokens: '256K' }, 'manual-1': {} },
    manual: [{ id: 'manual-1', addedAt: '2026-12-22T00:00:00Z' }],
  };
  const f = fixture({
    fetch: async () => {
      if (!gatewayOnline) return new Response('unavailable', { status: 503 });
      return new Response(JSON.stringify({
        data: [{ id: 'big-1m', capabilities: { context_length: 1000000, max_output_tokens: 64000 } }],
      }));
    },
    selection: structuredClone(savedSelection),
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  // While gateway is unreachable and big-1m is absent from catalogue, saving manual-1 must succeed and keep big-1m intact
  await f.runtime.updateModelOptions({ 'big-1m': { maxTokens: '256K' }, 'manual-1': { name: 'Manual' } });
  assert.deepEqual(f.runtime.getView().modelOptions['big-1m'], { maxTokens: '256K' });

  gatewayOnline = true;
  await f.runtime.refresh();
  const big = f.runtime.getView().models.find(m => m.id === 'big-1m');
  assert.equal(big.contextWindow, 1000000);
  assert.equal(big.maxTokens, 256000);
});

test('managed model runtime enforces SSOT config.maxContextWindow across view, validation, and restore clamping', async t => {
  const savedSelection = {
    saved: true,
    subject: 'user-1',
    defaultModelId: 'chat',
    models: { chat: { contextWindow: '1M', maxTokens: '32K' } },
    manual: [],
  };
  const f = fixture({
    config: { maxContextWindow: 512000 },
    fetch: async () => new Response(JSON.stringify({
      data: [{ id: 'chat', capabilities: { context_length: 1000000, max_output_tokens: 64000 } }],
    })),
    selection: structuredClone(savedSelection),
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  assert.equal(f.runtime.getView().maxContextWindow, 512000);
  // Restored 1M override is clamped to configured SSOT maxContextWindow (512K), not hardcoded 256K
  assert.equal(f.runtime.getView().modelOptions.chat.contextWindow, '512K');
  assert.equal(f.runtime.getView().models[0].contextWindow, 512000);
  // Submitting 512K succeeds, submitting 1M is rejected
  await f.runtime.updateModelOptions({ chat: { contextWindow: '512K', maxTokens: '32K' } });
  await assert.rejects(
    () => f.runtime.updateModelOptions({ chat: { contextWindow: '1M', maxTokens: '32K' } }),
    err => err?.code === 'IAM_REQUEST_INVALID',
  );
});

test('lowering SSOT config.maxContextWindow below 256K caps undeclared defaults and clamps saved overrides', async t => {
  const savedSelection = {
    saved: true,
    subject: 'user-1',
    defaultModelId: 'chat',
    models: { chat: { contextWindow: '256K', maxTokens: '128K' } },
    manual: [],
  };
  const f = fixture({
    config: { maxContextWindow: 128000 },
    fetch: async () => new Response(JSON.stringify({
      data: [{ id: 'chat' }, { id: 'plain' }],
    })),
    selection: structuredClone(savedSelection),
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  assert.equal(f.runtime.getView().maxContextWindow, 128000);
  const chat = f.runtime.getView().models.find(m => m.id === 'chat');
  const plain = f.runtime.getView().models.find(m => m.id === 'plain');
  assert.equal(plain.contextWindow, 128000);
  assert.equal(f.runtime.getView().modelOptions.chat.contextWindow, '128K');
  assert.equal(chat.contextWindow, 128000);
  assert.equal(chat.maxTokens, 128000);
  assert.equal(computeCompactionBudget(128000, 100000, DEFAULT_COMPACTION_BUDGET).solvable, true);
  // Saving maxTokens: 100K on undeclared plain model (effective W = 128K) is valid in 0.4, while < 32769 contextWindow is rejected
  await f.runtime.updateModelOptions({ plain: { maxTokens: '100K' } });
  await assert.rejects(
    () => f.runtime.updateModelOptions({ plain: { contextWindow: '32K' } }),
    err => err?.code === 'IAM_REQUEST_INVALID',
  );
});

test('very small SSOT config.maxContextWindow (< MIN_CONTEXT_WINDOW) caps defaultMaxTokens and never auto-enables unsolvable models', async t => {
  assert.equal(MIN_CONTEXT_WINDOW, 32769);
  const f = fixture({
    config: { maxContextWindow: 16000 },
    fetch: async () => new Response(JSON.stringify({
      data: [{ id: 'tiny' }],
    })),
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  const tiny = f.runtime.getView().models.find(m => m.id === 'tiny');
  assert.equal(tiny.contextWindow, 16000);
  assert.equal(tiny.maxTokens, 15999);
  assert.deepEqual(f.runtime.getView().modelOptions, {});
});

test('manual models keep the SSOT-capped default context in view and adapter entries', async t => {
  let adapterModels;
  const f = fixture({
    config: { maxContextWindow: 128000 },
    fetch: async () => new Response(JSON.stringify({ data: [{ id: 'chat' }] })),
    selection: {
      saved: true,
      subject: 'user-1',
      defaultModelId: 'chat',
      models: { chat: {}, manual: {} },
      manual: [{ id: 'manual', addedAt: '2026-12-27T00:00:00Z' }],
    },
    createAdapter: async ({ config }) => {
      adapterModels = config.managedModels.models.map(({ id, contextWindow, maxTokens }) => ({ id, contextWindow, maxTokens }));
      return {
        providerInfo: id => ({ id, name: id }),
        providerRetryPolicy: () => undefined,
        imageRequestPricing: () => undefined,
        imageRequestTarget: (_provider, _model, input) => input,
        async resolveModel(provider, model) { return { provider, id: model, name: model }; },
        async prepareCall(provider, model) { return { model: await this.resolveModel(provider, model), stream: () => { } }; },
        async *stream() { },
      };
    },
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;

  const view = f.runtime.getView();
  const manual = view.models.find(model => model.id === 'manual');
  assert.equal(view.maxContextWindow, 128000);
  assert.equal(manual.contextWindow, 128000);
  assert.equal(manual.maxTokens, 32000);
  assert.deepEqual(adapterModels?.find(model => model.id === 'manual'), {
    id: 'manual', contextWindow: 128000, maxTokens: 32000,
  });
});

test('U1: agent/request-finish returns undefined for stop/length/tool-calls/aborted and non-matching errors without beforeResend', async t => {
  const f = fixture();
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;
  assert.equal(typeof f.finishHook, 'function');
  const signal = new AbortController().signal;
  for (const kind of ['stop', 'length', 'tool-calls', 'aborted']) {
    const res = await f.finishHook({ config: { provider: 'enterprise' }, signal, reason: { kind } }, async () => 'passed-through');
    assert.equal(res, 'passed-through', `kind=${kind} must pass through without retrying`);
  }
  const nonRetryableErr = await f.finishHook({
    config: { provider: 'enterprise' },
    signal,
    reason: { kind: 'error', failure: { code: 'ENTERPRISE_GATEWAY_REQUEST_REJECTED', message: 'rejected' } },
  }, async () => 'passed-through');
  assert.equal(nonRetryableErr, 'passed-through');
});

test('U9: configured auxiliaryModel is installed for the 4 auxiliary purposes without entering modelOptions, defaultModelId, or listModels', async t => {
  const f = fixture({
    config: { defaultProvider: 'enterprise', managedModels: { baseURL: configuration.baseURL }, auxiliaryModel: 'corp-aux-flash' },
    fetch: async () => new Response(JSON.stringify({
      data: [
        { id: 'enterprise-chat', capabilities: { context_length: 128000, supports_streaming: true } },
        { id: 'corp-aux-flash', capabilities: { context_length: 64000, supports_streaming: true } },
      ],
    })),
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;

  // Not auto-enabled, not defaultModelId, not returned by listModels
  const view = f.runtime.getView();
  assert.deepEqual(view.modelOptions, { 'enterprise-chat': {} });
  assert.equal(view.defaultModelId, 'enterprise-chat');
  assert.deepEqual((await f.adapter.listModels('enterprise')).map(m => m.id), ['enterprise-chat']);

  // prepareCall + resolveModel succeed for auxiliaryModel so DSH can build the call
  const resolved = await f.adapter.resolveModel('enterprise', 'corp-aux-flash');
  assert.equal(resolved.id, 'corp-aux-flash');
  const prepared = await f.adapter.prepareCall('enterprise', 'corp-aux-flash');
  assert.equal(prepared.model.id, 'corp-aux-flash');

  // All 4 auxiliary purposes succeed through llm/stream guard + adapter
  for (const purpose of ['session-title', 'timeline-report', 'translation', 'auto-review']) {
    const req = { provider: 'enterprise', model: 'corp-aux-flash', purpose, messages: [] };
    const out = await chunks(f.guard(req, next => prepared.stream(next)));
    assert.equal(out.at(-1)?.reason?.kind, 'stop', `purpose=${purpose} must be allowed`);
  }

  // Non-auxiliary or missing purpose is refused with ENTERPRISE_MODEL_NOT_ALLOWED
  for (const badPurpose of [undefined, 'compaction', 'user-turn']) {
    const req = { provider: 'enterprise', model: 'corp-aux-flash', ...(badPurpose ? { purpose: badPurpose } : {}), messages: [] };
    const out = await chunks(f.guard(req, next => prepared.stream(next)));
    assert.equal(out.at(-1)?.reason?.failure?.code, 'ENTERPRISE_MODEL_NOT_ALLOWED');
  }

  // Signed-out state blocks auxiliary purpose requests with IAM_LOGIN_REQUIRED
  f.change({ state: 'signed_out', principal: null });
  const signedOut = await chunks(f.guard({ provider: 'enterprise', model: 'corp-aux-flash', purpose: 'session-title', messages: [] }, () => f.adapter.stream(options)));
  assert.equal(signedOut.at(-1)?.reason?.failure?.code, 'IAM_LOGIN_REQUIRED');
});

test('U9: missing or non-streaming auxiliaryModel fails closed without falling back', async t => {
  const fMissing = fixture({
    config: { defaultProvider: 'enterprise', managedModels: { baseURL: configuration.baseURL }, auxiliaryModel: 'absent-aux' },
    fetch: async () => new Response(JSON.stringify({ data: [{ id: 'enterprise-chat' }] })),
  });
  t.after(() => fMissing.runtime.dispose());
  await fMissing.runtime.ready;
  await assert.rejects(() => fMissing.adapter.prepareCall('enterprise', 'absent-aux'), { code: 'ENTERPRISE_MODEL_NOT_ALLOWED' });
  const missingOut = await chunks(fMissing.guard({ provider: 'enterprise', model: 'absent-aux', purpose: 'translation', messages: [] }, () => fMissing.adapter.stream(options)));
  assert.equal(missingOut.at(-1)?.reason?.failure?.code, 'ENTERPRISE_MODEL_NOT_ALLOWED');

  const fNonStream = fixture({
    config: { defaultProvider: 'enterprise', managedModels: { baseURL: configuration.baseURL }, auxiliaryModel: 'batch-only-aux' },
    fetch: async () => new Response(JSON.stringify({
      data: [
        { id: 'enterprise-chat' },
        { id: 'batch-only-aux', capabilities: { supports_streaming: false } },
      ],
    })),
  });
  t.after(() => fNonStream.runtime.dispose());
  await fNonStream.runtime.ready;
  await assert.rejects(() => fNonStream.adapter.prepareCall('enterprise', 'batch-only-aux'), { code: 'ENTERPRISE_MODEL_NOT_ALLOWED' });
  const nonStreamOut = await chunks(fNonStream.guard({ provider: 'enterprise', model: 'batch-only-aux', purpose: 'session-title', messages: [] }, () => fNonStream.adapter.stream(options)));
  assert.equal(nonStreamOut.at(-1)?.reason?.failure?.code, 'ENTERPRISE_MODEL_NOT_ALLOWED');
});

test('U1: non-enterprise agent/request-finish events never clear an enterprise interruptedCalls entry sharing a signal', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('ok', {
    status: 200,
    headers: { 'x-request-id': 'req-u1' },
  }));
  const protocol = {
    async *streamSimple(model, _context, opts) {
      const res = await (opts.fetch ?? fetch)(`${model.baseUrl}/chat/completions`, {
        method: 'POST',
        signal: opts.signal,
        body: '{}',
        headers: new Headers(opts.headers),
      });
      await res.text();
      yield { type: 'text-delta', text: 'part' };
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'TRANSPORT', message: 'cut' } } };
    },
  };
  class PiAiAdapter {
    constructor(opts) { this.opts = opts; }
    async resolveModel(provider, model) { return { provider, id: model, name: model }; }
    async prepareCall(provider, model) { return { model: { provider, id: model, name: model }, stream: opts => this.stream(opts) }; }
    async *stream(opts) {
      const profile = this.opts.profiles().get('enterprise');
      await this.opts.resolveApiKey('enterprise', profile);
      yield* profile.piProvider.streamSimple(profile.piProvider.getModels()[0], {}, { signal: opts.signal });
    }
  }
  let adapter;
  let guard;
  let finishHook;
  const host = {
    llm: { registerAdapter(_routes, value) { adapter = value; return () => {}; } },
    on(name, callback) {
      if (name === 'llm/stream') guard = callback;
      if (name === 'agent/request-finish') finishHook = callback;
      return () => {};
    },
    emit() {},
    loader: {
      async import(specifier) {
        if (specifier === '@deepseek-ai/dsh-llm-pi-ai') return { PiAiAdapter };
        if (specifier === '@earendil-works/pi-ai/api/openai-completions.lazy') return { openAICompletionsApi: () => protocol };
        throw new Error(`unexpected import: ${specifier}`);
      },
    },
  };
  const f = fixture({
    host,
    createAdapter: opts => createNativeGatewayAdapter({
      ...opts,
      resolveIamToken: async () => 'synthetic-iam-token',
    }),
  });
  t.after(() => f.runtime.dispose());
  await f.runtime.ready;

  const turnController = new AbortController();
  const req = {
    provider: 'enterprise',
    model: 'enterprise-chat',
    sessionId: 'sess-u1',
    signal: turnController.signal,
    messages: [],
  };
  const prepared = await adapter.prepareCall('enterprise', 'enterprise-chat', turnController.signal);
  const interrupted = await chunks(guard(req, next => prepared.stream(next)));
  assert.equal(interrupted.at(-1)?.reason?.failure?.code, 'ENTERPRISE_GATEWAY_STREAM_INTERRUPTED');

  // Foreign provider finishes (stop / aborted) sharing the same signal must NOT delete the enterprise interruptedCall.
  let nextCalls = 0;
  for (const kind of ['stop', 'aborted']) {
    const res = await finishHook(
      { config: { provider: 'foreign-provider' }, signal: turnController.signal, reason: { kind } },
      async () => { nextCalls += 1; return 'passed'; },
    );
    assert.equal(res, 'passed');
  }
  assert.equal(nextCalls, 2);

  // When the matching enterprise error finish arrives, its interruptedCall entry is still intact and schedules retry.
  const retryDecision = await finishHook(
    {
      config: { provider: 'enterprise' },
      signal: turnController.signal,
      agent: { session: { id: 'sess-u1' } },
      reason: { kind: 'error', failure: { code: 'ENTERPRISE_GATEWAY_STREAM_INTERRUPTED' } },
    },
    async () => 'unexpected-next',
  );
  assert.deepEqual(retryDecision, { kind: 'retry' });
});
