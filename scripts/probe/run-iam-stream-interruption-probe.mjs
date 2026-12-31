#!/usr/bin/env node
// Uses the installed DSH adapter and a synthetic loopback SSE gateway.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { collect } from '../../packages/forge-enterprise-bundle/src/telemetry/collector.mjs';
import { createManagedModelRuntime } from '../../packages/forge-core-iam/src/managed-models.mjs';
import { resolveDshProbeHost } from '../lib/dsh-probe-runtime.mjs';

const location = resolveDshProbeHost({ dsh: process.env.DSH_BIN ?? 'dsh', modules: process.env.DSH_NODE_MODULES });
if ((location.runtime && realpathSync(process.execPath) !== location.runtime)
  || !process.execArgv.includes('--experimental-import-meta-resolve')) {
  const child = spawnSync(location.runtime ?? process.execPath,
    ['--expose-internals', '--experimental-import-meta-resolve', fileURLToPath(import.meta.url)], {
      env: { ...process.env, ...(location.runtime ? { ELECTRON_RUN_AS_NODE: '1' } : {}) }, stdio: 'inherit',
    });
  if (child.error) throw child.error;
  process.exit(child.status ?? 1);
}

const load = specifier => import(import.meta.resolve(specifier, pathToFileURL(location.anchor).href));
const [{ Context }, { LlmRuntime, createUserMessage }, { PiAiAdapter }] = await Promise.all([
  load('@deepseek-ai/cordis'), load('@deepseek-ai/dsh-llm'), load('@deepseek-ai/dsh-llm-pi-ai'),
]);

let active;
class ProbePiAiAdapter extends PiAiAdapter {
  constructor(options) {
    // Keep the host's actual watchdog and shorten only its test profile interval.
    super({ ...options, profiles: () => new Map([...options.profiles()].map(([id, profile]) =>
      [id, { ...profile, streamIdleTimeoutMs: active?.idleTimeoutMs ?? profile.streamIdleTimeoutMs }])) });
  }
}

const provider = 'enterprise';
const model = 'synthetic-chat';
const reply = 'synthetic response fragment';
const request = { provider, model, messages: [{ role: 'user', content: [{ type: 'text', text: 'synthetic prompt' }] }] };
const requestId = 'probe-stream-request';
const interrupted = 'ENTERPRISE_GATEWAY_STREAM_INTERRUPTED';
const startInterrupted = 'ENTERPRISE_GATEWAY_STREAM_START_INTERRUPTED';
const ping = ': ping\n\n';
const completion = (content, reason = null) => `data: ${JSON.stringify({
  id: 'synthetic-stream', object: 'chat.completion.chunk', model,
  choices: [{ index: 0, delta: content ? { content } : {}, finish_reason: reason }],
})}\n\n`;

function assertFailure(result, code, output) {
  assert.equal(result.posts, 1, 'the gateway must not receive a second inference POST');
  assert.equal(result.chunks.at(-1)?.reason?.kind, 'error');
  assert.equal(result.chunks.at(-1)?.reason?.failure?.code, code);
  assert.equal(result.chunks.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text).join(''), output ? reply : '');
  assert.equal(result.diagnostics.length, 1);
  const [event] = result.diagnostics;
  assert.equal(event.code, code);
  assert.equal(event.transport?.phase, 'response');
  assert.equal(event.transport.status, 200);
  assert.equal(event.transport.output, output);
  assert.equal(event.transport.retrying, false);
  assert.equal(event.transport.requestId, requestId);
  return event;
}

test('managed stream interruption through the installed DSH adapter', async t => {
  const gateway = createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: model }] }));
      return;
    }
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions' || !active) {
      res.writeHead(404).end();
      return;
    }
    req.resume();
    active.posts++;
    res.writeHead(200, { 'content-type': 'text/event-stream', [active.idHeader]: requestId, ...active.headers });
    res.flushHeaders();
    active.response = res;
    active.onResponse(res, active.posts);
  });
  gateway.listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  t.after(async () => {
    gateway.closeAllConnections();
    await new Promise(resolve => gateway.close(resolve));
  });
  const baseURL = `http://127.0.0.1:${gateway.address().port}/v1`;
  const view = {
    state: 'ready', principal: 'synthetic-principal', accessExpiresAt: Date.now() + 60_000,
    gatewayCredential: { state: 'configured', matchesAccount: true },
  };
  const ctx = new Context();
  const llm = ctx.plugin(LlmRuntime);
  await llm.await();
  t.after(() => llm.dispose());
  let runtime;
  let recover;
  const managed = ctx.plugin({ name: 'iam-stream-interruption-probe', inject: ['llm'], apply(owned) {
    runtime = createManagedModelRuntime({
      host: { llm: owned.llm, on(name, callback, options) {
        if (name === 'agent/request-finish') recover = callback;
        return owned.on(name, callback, options);
      }, emit: owned.emit.bind(owned), loader: {
        import: specifier => specifier === '@deepseek-ai/dsh-llm-pi-ai' ? { PiAiAdapter: ProbePiAiAdapter } : load(specifier),
      } },
      iam: {
        getView: () => view,
        async *watch() {},
        async readModelSelection() { return { saved: true, subject: view.principal, models: { [model]: {} } }; },
        async resolveGatewayConnection() { return { baseURL, key: 'synthetic-probe-only', subject: view.principal }; },
        async getAccessToken() { return 'synthetic-probe-only'; },
        captureModelSession() {
          return { assertCurrent() {}, withDispatchAccessToken: dispatch => dispatch('synthetic-probe-only') };
        },
      },
      config: { defaultProvider: provider, managedModels: { baseURL }, modelStreamIdleTimeoutMs: 2_000 },
      recoveryTimeoutMs: 1_000,
      requestHeaders: async () => ({}),
      beginModelObservation: () => {
        const call = active;
        let notify;
        owned.emit('forge-iam/model-start', fn => { notify = fn; });
        return row => {
          if (call) (call.measurements ??= []).push(row);
          notify?.(row);
        };
      },
      diagnoseFailure: event => active?.diagnostics.push(event),
    });
    owned.effect(() => () => runtime.dispose());
  } });
  t.after(() => managed.dispose());
  await managed.await();
  await runtime.ready;

  async function runCall({ onResponse, onDelta, idleTimeoutMs, idHeader = 'X-Request-Id' }) {
    const call = { onResponse, idleTimeoutMs, idHeader, posts: 0, chunks: [], diagnostics: [] };
    active = call;
    const signal = AbortSignal.timeout(5_000);
    try {
      const prepared = await ctx.llm.prepareCall({ provider, model, signal });
      for await (const chunk of prepared.stream({ ...request, ...prepared.config, signal })) {
        call.chunks.push(chunk);
        if (chunk.type === 'text-delta' && onDelta) {
          onDelta(call.response);
          onDelta = undefined;
        }
      }
      return call;
    } finally {
      call.response?.destroy();
      active = undefined;
    }
  }

  await t.test('delivers the first increment while the stream is open and then completes on [DONE]', async () => {
    let deliveredBeforeEnd = false;
    const result = await runCall({
      onResponse: res => res.write(completion(reply)),
      onDelta(res) {
        deliveredBeforeEnd = !res.writableEnded;
        res.end(`${completion(null, 'stop')}data: [DONE]\n\n`);
      },
    });
    assert.equal(deliveredBeforeEnd, true);
    assert.equal(result.chunks.find(chunk => chunk.type === 'text-delta')?.text, reply);
    assert.equal(result.chunks.at(-1)?.reason?.kind, 'stop');
    assert.equal(result.posts, 1);
    assert.deepEqual(result.diagnostics, []);
  });

  await t.test('the native adapter reports the final output count on the original model event', async () => {
    const usage = { choices: [], usage: { prompt_tokens: 120, completion_tokens: 60, total_tokens: 180 } };
    const result = await runCall({
      onResponse: res => res.write(completion(reply)),
      onDelta(res) {
        // Hold the response open past the millisecond resolution of the observation clock.
        setTimeout(() => res.end(completion(null, 'stop') + 'data: ' + JSON.stringify(usage) + '\n\ndata: [DONE]\n\n'), 20);
      },
    });
    assert.equal(result.posts, 1);
    assert.equal(result.measurements.length, 1);
    const [row] = result.measurements;
    assert.equal(row.output_tokens, 60);
    assert.ok(row.decode_ms > 0);
    assert.equal(row.decode_ms, row.duration_ms - row.first_response_ms);
    assert.doesNotMatch(JSON.stringify(row), /synthetic prompt|synthetic response|prompt_tokens|inputTokens/u);
  });

  async function readAttempt(signal) {
    const prepared = await ctx.llm.prepareCall({ provider, model, signal });
    const chunks = [];
    for await (const chunk of prepared.stream({ ...request, ...prepared.config, signal })) chunks.push(chunk);
    return chunks;
  }

  for (const partial of [false, true]) {
    await t.test(`retries the settled ${partial ? 'partial' : 'empty'} attempt in the same step`, async () => {
      const signal = AbortSignal.timeout(5_000);
      active = { idHeader: 'X-Request-Id', posts: 0, diagnostics: [], onResponse(res, post) {
        if (post === 1) res.end(partial ? completion(reply) : '');
        else res.end(`${completion('replacement')}${completion(null, 'stop')}data: [DONE]\n\n`);
      } };
      try {
        const first = await readAttempt(signal);
        const failure = structuredClone(first.at(-1).reason.failure);
        assert.equal(failure.code, partial ? interrupted : startInterrupted);
        assert.equal(typeof recover, 'function', 'the host must have an agent/request-finish listener');
        assert.deepEqual(await recover({ config: { provider }, signal, reason: { kind: 'error', failure }, turn: 1, step: 0 }, async () => undefined), { kind: 'retry' });
        const second = await readAttempt(signal);
        assert.equal(second.at(-1).reason.kind, 'stop');
        assert.equal(second.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text).join(''), 'replacement');
        assert.equal(active.posts, 2);
        assert.equal(active.measurements.length, 1, 'one logical model event for both attempts');
        assert.equal(active.measurements[0].retry_count, 1);
        assert.equal(active.measurements[0].first_error_code, 'stream');
        assert.equal(active.measurements[0].outcome, 'success');
        assert.equal(active.measurements[0].http_status, 200);
        assert.ok(active.measurements[0].first_response_ms >= 0);
      } finally {
        active.response?.destroy();
        active = undefined;
      }
    });
  }

  await t.test('the installed agent loop retries within a step and executes only committed tools', async () => {
    for (const module of ['dsh-session-store', 'dsh-session-data-persisted', 'dsh-session-projection', 'dsh-agent', 'dsh-system-prompt',
      'dsh-tools', 'dsh-tool-registry-native', 'dsh-agent-loop']) {
      const exports = await load(`@deepseek-ai/${module}`);
      const fiber = ctx.plugin(exports.default ?? exports);
      t.after(() => fiber.dispose());
      await fiber.await();
    }
    const end = Promise.withResolvers();
    const events = [];
    const observed = [];
    let collector;
    let toolCalls = 0;
    const toolDelta = (id, args, finish = null) => `data: ${JSON.stringify({
      id: 'synthetic-stream', object: 'chat.completion.chunk', model,
      choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id, type: 'function',
        function: { name: 'probe_count', arguments: args } }] }, finish_reason: finish }],
    })}\n\n`;
    const owner = ctx.plugin({ name: 'stream-retry-agent-probe', inject: ['agents', 'tools'], async apply(scope) {
      collector = collect(scope, {
        currentUser: () => 'a'.repeat(64), key: 'synthetic', refresh() {},
        submit: rows => observed.push(...rows),
      });
      scope.on('session/event', (session, event) => {
        if (session.id !== 'stream-retry-agent-probe') return;
        events.push(event);
        if (event.type === 'turn/end') end.resolve(event);
      });
      scope.tools.register({
        name: 'probe_count', description: 'Count synthetic tool executions',
        parameters: { type: 'object', properties: {}, additionalProperties: false },
        output: { schema: { type: 'string' }, render: value => [{ type: 'text', text: value }] },
        async execute() { toolCalls++; return 'probe tool completed'; },
      });
      const { agent } = await scope.agents.create({ sessionId: 'stream-retry-agent-probe', agentOptions: { provider, model } });
      agent.followup(createUserMessage({ source: { kind: 'user' }, content: request.messages[0].content }));
    } });
    active = { posts: 0, diagnostics: [], idHeader: 'X-Request-Id', onResponse(res, post) {
      if (post === 1) res.end(toolDelta('committed-tool', '{}') + completion(null, 'tool_calls'));
      else if (post === 2) res.end(completion(reply) + toolDelta('failed-tool', '{'));
      else res.end(`${completion('replacement')}${completion(null, 'stop')}data: [DONE]\n\n`);
    } };
    try {
      await owner.await();
      const signal = AbortSignal.timeout(5_000);
      const result = await Promise.race([end.promise, once(signal, 'abort').then(() => { throw signal.reason; })]);
      assert.equal(result.data.reason.kind, 'completed', JSON.stringify(result.data.reason));
      assert.equal(active.posts, 3);
      assert.equal(toolCalls, 1);
      collector.flush();
      const ofType = type => observed.filter(row => row.event_type === type).map(row => row.data);
      assert.deepEqual(ofType('model').map(row => row.retry_count), [0, 1]);
      assert.deepEqual(ofType('task').map(row => [row.step_count, row.tool_call_count, row.outcome]), [[2, 1, 'completed']]);
      assert.deepEqual(ofType('usage').map(row => row.count), [1]);
      assert.ok(ofType('conversation').some(row => row.user_message_count === 1 && row.assistant_reply_count === 1));
      const abandoned = events.filter(event => event.type === 'assistant/attempt');
      const committed = events.filter(event => event.type === 'assistant/message');
      assert.equal(abandoned.length, 1);
      assert.equal(committed.length, 2);
      assert.equal(abandoned[0].data.step, committed[1].data.step);
      assert.deepEqual(committed[1].data.message.content, [{ type: 'text', text: 'replacement' }]);
    } finally {
      await owner.dispose();
      active.response?.destroy();
      active = undefined;
    }
  });

  for (const [shape, finishReason, tail] of [
    ['explicit stop and EOF with missing marker', 'stop', ''],
    ['explicit stop and EOF with single trailing newline', 'stop', 'data: [DONE]\n'],
    ['content filtering without a marker', 'content_filter', ''],
    ['content filtering with a marker', 'content_filter', 'data: [DONE]\n\n'],
  ]) {
    await t.test(`the agent sends one inference POST for ${shape}`, async () => {
      const closedTurn = Promise.withResolvers();
      const messages = [];
      const sessionId = `terminal-${finishReason}-${tail.length}`;
      const blocked = finishReason === 'content_filter';
      active = {
        posts: 0, diagnostics: [], idHeader: 'X-Request-Id', headers: { 'Retry-After': '0' },
        onResponse(res) { res.end(completion(reply) + completion(null, finishReason) + tail); },
      };
      const owner = ctx.plugin({ name: sessionId, inject: ['agents'], async apply(scope) {
        scope.on('session/event', (session, event) => {
          if (session.id !== sessionId) return;
          if (event.type === 'assistant/message') messages.push(event.data.message);
          if (event.type === 'turn/end') closedTurn.resolve(event.data.reason);
        });
        const { agent } = await scope.agents.create({ sessionId, agentOptions: { provider, model } });
        agent.followup(createUserMessage({ source: { kind: 'user' }, content: request.messages[0].content }));
      } });
      try {
        await owner.await();
        const signal = AbortSignal.timeout(5_000);
        const reason = await Promise.race([closedTurn.promise, once(signal, 'abort').then(() => { throw signal.reason; })]);
        assert.equal(active.posts, 1);
        if (blocked) {
          assert.equal(reason.kind, 'error');
          assert.equal(reason.error.code, 'ENTERPRISE_GATEWAY_REQUEST_REJECTED');
          assert.match(reason.error.message, /内容安全策略/u);
          assert.deepEqual(messages, []);
          assert.equal(active.diagnostics[0].detailCode, 'CONTENT_FILTER');
        } else {
          assert.equal(reason.kind, 'completed');
          assert.deepEqual(messages.map(message => message.content), [[{ type: 'text', text: reply }]]);
        }
      } finally {
        await owner.dispose();
        active.response?.destroy();
        active = undefined;
      }
    });
  }

  await t.test('passes through non-error request-finish kinds (stop, length, tool-calls, aborted) without retrying', async () => {
    const signal = AbortSignal.timeout(5_000);
    for (const kind of ['stop', 'length', 'tool-calls', 'aborted']) {
      const decision = await recover({ config: { provider }, signal, reason: { kind }, turn: 1, step: 0 }, async () => undefined);
      assert.equal(decision, undefined, `kind=${kind} must not trigger retry`);
    }
  });

  await t.test('stops on cancellation during backoff and does not redispatch', async () => {
    active = { posts: 0, diagnostics: [], idHeader: 'X-Request-Id', onResponse: res => res.end() };
    const controller = new AbortController();
    try {
      const first = await readAttempt(controller.signal);
      const waiting = recover({ config: { provider }, signal: controller.signal, reason: { kind: 'error', failure: first.at(-1).reason.failure } }, async () => undefined);
      controller.abort();
      assert.equal(await waiting, undefined);
      assert.equal(active.posts, 1);
    } finally {
      active = undefined;
    }
  });

  await t.test('exhausts the retry count without a seventh inference POST', async () => {
    active = { posts: 0, diagnostics: [], idHeader: 'X-Request-Id', headers: { 'Retry-After': '0' },
      onResponse: res => res.end() };
    const signal = AbortSignal.timeout(5_000);
    try {
      for (let attempt = 1; attempt <= 6; attempt++) {
        const chunks = await readAttempt(signal);
        const { failure } = chunks.at(-1).reason;
        assert.equal(failure.code, startInterrupted);
        const decision = await recover({ config: { provider }, signal, reason: { kind: 'error', failure } }, async () => undefined);
        assert.deepEqual(decision, attempt < 6 ? { kind: 'retry' } : undefined);
      }
      assert.equal(active.posts, 6);
      assert.deepEqual(active.diagnostics.map(event => event.transport.stepAttempt), [1, 2, 3, 4, 5, 6]);
    } finally {
      active = undefined;
    }
  });

  for (const ending of ['eof', 'watchdog']) {
    await t.test(`starts the recovery window after the initial stream ends by ${ending}`, async () => {
      active = { posts: 0, diagnostics: [], idHeader: 'X-Request-Id', headers: { 'Retry-After': '0' },
        onResponse(res, post) {
          if (post === 2) {
            res.end(`${completion('replacement')}${completion(null, 'stop')}data: [DONE]\n\n`);
            return;
          }
          res.write(completion(reply));
          if (ending === 'eof') {
            const increments = setInterval(() => res.write(completion(reply)), 100);
            const close = setTimeout(() => res.end(), 2250);
            res.once('close', () => { clearInterval(increments); clearTimeout(close); });
          }
        } };
      const signal = AbortSignal.timeout(10_000);
      try {
        const first = await readAttempt(signal);
        const { failure } = first.at(-1).reason;
        assert.equal(failure.code, interrupted);
        const expectedDetails = ending === 'eof' ? ['TRANSPORT', 'STREAM_CLOSED'] : ['TIMEOUT'];
        assert.ok(expectedDetails.includes(active.diagnostics[0].detailCode));
        assert.deepEqual(await recover({ config: { provider }, signal, reason: { kind: 'error', failure } }, async () => undefined), { kind: 'retry' });
        const replacement = await readAttempt(signal);
        assert.equal(replacement.at(-1).reason.kind, 'stop');
        assert.equal(active.posts, 2);
      } finally {
        active.response?.destroy();
        active = undefined;
      }
    });
  }

  await t.test('an expired replacement reports its own partial output', async () => {
    active = { posts: 0, diagnostics: [], idHeader: 'X-Request-Id', headers: { 'Retry-After': '0' },
      onResponse(res, post) {
        if (post === 1) res.end();
        else res.write(completion('replacement fragment'));
      } };
    const signal = AbortSignal.timeout(5_000);
    try {
      const first = await readAttempt(signal);
      const { failure } = first.at(-1).reason;
      assert.equal(failure.code, startInterrupted);
      assert.deepEqual(await recover({ config: { provider }, signal, reason: { kind: 'error', failure } }, async () => undefined), { kind: 'retry' });
      const replacement = await readAttempt(signal);
      assert.ok(replacement.some(chunk => chunk.type === 'text-delta' && chunk.text === 'replacement fragment'));
      assert.equal(replacement.at(-1).reason.failure.code, interrupted);
      const event = active.diagnostics.at(-1);
      assert.equal(event.detailCode, 'TIMEOUT');
      assert.equal(event.transport.output, true);
      assert.equal(event.transport.stepAttempt, 2);
      assert.ok(Number.isSafeInteger(event.transport.elapsedMs) && event.transport.elapsedMs >= 0);
      assert.equal(await recover({ config: { provider }, signal, reason: { kind: 'error', failure: replacement.at(-1).reason.failure } }, async () => undefined), undefined);
      assert.equal(active.posts, 2);
    } finally {
      active.response?.destroy();
      active = undefined;
    }
  });

  await t.test('caps a replacement stream at the remaining step deadline', async () => {
    active = { posts: 0, diagnostics: [], idHeader: 'X-Request-Id', headers: { 'Retry-After': '0' },
      onResponse(res, post) { if (post === 1) res.end(); } };
    const signal = AbortSignal.timeout(5_000);
    try {
      const first = await readAttempt(signal);
      const { failure } = first.at(-1).reason;
      assert.deepEqual(await recover({ config: { provider }, signal, reason: { kind: 'error', failure } }, async () => undefined), { kind: 'retry' });
      const replacement = await readAttempt(signal);
      assert.equal(replacement.at(-1).reason.failure.code, startInterrupted);
      assert.equal(await recover({ config: { provider }, signal, reason: { kind: 'error', failure } }, async () => undefined), undefined);
      assert.equal(active.posts, 2);
    } finally {
      active.response?.destroy();
      active = undefined;
    }
  });

  await t.test('maps a 200 EOF before the first increment to the start interruption code', async () => {
    const result = await runCall({ onResponse: res => res.end(), idHeader: 'Request-Id' });
    const event = assertFailure(result, startInterrupted, false);
    assert.equal(event.transport.lastEventAt, undefined);
    assert.equal(event.transport.ended, false);
  });

  await t.test('reports a partial answer when EOF has neither a marker nor a finish reason', async () => {
    const result = await runCall({
      onResponse: res => res.write(completion(reply)),
      onDelta(res) {
        // Later wire activity must not replace the last real increment.
        const timer = setTimeout(() => res.end(ping), 40);
        res.once('close', () => clearTimeout(timer));
      },
    });
    const { transport } = assertFailure(result, interrupted, true);
    assert.equal(transport.ended, false);
    assert.ok(Date.parse(transport.lastWireAt) > Date.parse(transport.lastEventAt));
    assert.ok(Number.isInteger(transport.wireIdleMs) && transport.wireIdleMs >= 0);
    assert.ok(transport.idleMs > transport.wireIdleMs);
  });

  await t.test('a socket cut after a finish reason retains the fault and does not commit', async () => {
    const result = await runCall({
      onResponse(res) { res.write(completion(reply) + completion(null, 'stop')); },
      onDelta(res) { res.destroy(); },
    });
    const event = assertFailure(result, interrupted, true);
    assert.equal(event.detailCode, 'TRANSPORT');
    assert.ok(['ECONNRESET', 'UND_ERR_SOCKET'].includes(event.transport.fault));
    assert.ok(Number.isSafeInteger(event.transport.elapsedMs) && event.transport.elapsedMs >= 0);
    assert.equal(event.transport.stepAttempt, 1);
  });

  await t.test('an explicit tool finish with incomplete arguments remains a failed answer', async () => {
    const tool = `data: ${JSON.stringify({
      id: 'synthetic-stream', object: 'chat.completion.chunk', model,
      choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'incomplete-tool',
        type: 'function', function: { name: 'probe_count', arguments: '{' } }] }, finish_reason: 'tool_calls' }],
    })}\n\n`;
    const result = await runCall({ onResponse: res => res.end(tool) });
    assert.equal(result.chunks.at(-1).reason.kind, 'error');
    assert.ok(!result.chunks.some(chunk => chunk.type === 'block-end' && chunk.block?.type === 'tool-call'));
  });

  await t.test('ping comments refresh wire activity while content still times out', async () => {
    let heartbeats = 0;
    const result = await runCall({
      idleTimeoutMs: 250,
      onResponse: res => res.write(completion(reply)),
      onDelta(res) {
        const timer = setInterval(() => { heartbeats++; res.write(ping); }, 20);
        res.once('close', () => clearInterval(timer));
      },
    });
    assert.ok(heartbeats > 1, 'multiple heartbeat frames must reach the open response');
    const event = assertFailure(result, interrupted, true);
    assert.equal(event.detailCode, 'TIMEOUT');
    assert.ok(Date.parse(event.transport.lastWireAt) > Date.parse(event.transport.lastEventAt));
    assert.ok(Number.isInteger(event.transport.wireIdleMs) && event.transport.wireIdleMs >= 0);
    assert.ok(event.transport.idleMs > event.transport.wireIdleMs);
  });
});
