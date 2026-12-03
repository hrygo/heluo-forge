#!/usr/bin/env node
// Uses the installed DSH adapter and a synthetic loopback SSE gateway.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createManagedModelRuntime } from '../../packages/forge-iam/src/managed-models.mjs';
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
const [{ Context }, { LlmRuntime }, { PiAiAdapter }] = await Promise.all([
  load('@deepseek-ai/cordis'), load('@deepseek-ai/dsh-llm'), load('@deepseek-ai/dsh-llm-pi-ai'),
]);

class ProbePiAiAdapter extends PiAiAdapter {
  constructor(options) {
    // Keep the host's actual watchdog and shorten only its test profile interval.
    const profiles = new Map([...options.profiles()].map(([id, profile]) => [id, { ...profile, streamIdleTimeoutMs: 250 }]));
    super({ ...options, profiles: () => profiles });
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
  let active;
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
    res.writeHead(200, { 'content-type': 'text/event-stream', [active.idHeader]: requestId });
    res.flushHeaders();
    if (active.posts > 1) { res.end(); return; }
    active.response = res;
    active.onResponse(res);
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
  const managed = ctx.plugin({ name: 'iam-stream-interruption-probe', inject: ['llm'], apply(owned) {
    runtime = createManagedModelRuntime({
      host: { llm: owned.llm, on: owned.on.bind(owned), emit: owned.emit.bind(owned), loader: {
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
      config: { defaultProvider: provider, managedModels: { baseURL } },
      requestHeaders: async () => ({}),
      diagnoseFailure: event => active?.diagnostics.push(event),
    });
    owned.effect(() => () => runtime.dispose());
  } });
  t.after(() => managed.dispose());
  await managed.await();
  await runtime.ready;

  async function runCall({ onResponse, onDelta, idHeader = 'X-Request-Id' }) {
    const call = { onResponse, idHeader, posts: 0, chunks: [], diagnostics: [] };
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

  await t.test('maps a 200 EOF before the first increment to the start interruption code', async () => {
    const result = await runCall({ onResponse: res => res.end(), idHeader: 'Request-Id' });
    const event = assertFailure(result, startInterrupted, false);
    assert.equal(event.transport.lastEventAt, undefined);
    assert.equal(event.transport.ended, false);
  });

  for (const withFinishReason of [false, true]) {
    await t.test(`reports a partial response without [DONE] ${withFinishReason ? 'with' : 'without'} finish_reason`, async () => {
      const result = await runCall({
        onResponse: res => res.write(completion(reply)),
        onDelta(res) {
          // Send later wire activity without another increment. In particular,
          // the SDK's closing block must not replace the last real increment.
          const timer = setTimeout(() => res.end(ping + (withFinishReason ? completion(null, 'stop') : '')), 40);
          res.once('close', () => clearTimeout(timer));
        },
      });
      const { transport } = assertFailure(result, interrupted, true);
      assert.equal(transport.ended, false);
      assert.ok(Date.parse(transport.lastWireAt) > Date.parse(transport.lastEventAt));
      assert.ok(Number.isInteger(transport.wireIdleMs) && transport.wireIdleMs >= 0);
      assert.ok(transport.idleMs > transport.wireIdleMs);
    });
  }

  await t.test('ping comments refresh wire activity while content still times out', async () => {
    let heartbeats = 0;
    const result = await runCall({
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
