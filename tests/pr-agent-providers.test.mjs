import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PROVIDERS,
  buildOutputs,
  main,
  probeProvider,
  providerOrder,
  providerSettings,
  selectProviders,
} from '../scripts/pr-agent-providers.mjs';

const env = (overrides = {}) => ({ ...overrides });
const goEnv = env({ OPENCODE_GO_API_KEY: 'go-key' });
const openaiEnv = env({ OPENAI_API_KEY: 'oa-key' });
const completion = JSON.stringify({
  choices: [{ message: { role: 'assistant', content: null }, finish_reason: 'length' }],
});

function settingsFor(id, overrides = {}) {
  const provider = PROVIDERS.find((entry) => entry.id === id);
  const source = id === 'opencode_go' ? goEnv : openaiEnv;
  return providerSettings(provider, { ...source, ...overrides });
}

function ok(provider, base = 'https://provider.example/v1') {
  return { ok: true, provider, status: 200, detail: 'ok', base };
}

function down(provider, reason) {
  return { ok: false, provider, reason, detail: reason };
}

function fetchReply(status, body = '') {
  return async () => ({ ok: status >= 200 && status < 300, status, text: async () => body });
}

test('both providers healthy keeps the configured order and exposes a fallback', () => {
  const results = [ok('opencode_go'), ok('openai')];
  const selected = selectProviders(results, ['opencode_go', 'openai']);
  assert.equal(selected.primary, 'opencode_go');
  assert.equal(selected.fallback, 'openai');

  const settings = { opencode_go: settingsFor('opencode_go'), openai: settingsFor('openai') };
  const outputs = buildOutputs({ selected, settings });
  assert.equal(outputs.model, 'opencode_go/deepseek-v4.1-flash');
  assert.deepEqual(JSON.parse(outputs.fallback_models), ['openai/gpt-6.2-sol']);
  assert.equal(outputs.opencode_go_api_base, 'https://provider.example/v1');
});

test('an OpenAI-only run passes no untested Go endpoint to the container', () => {
  const selected = selectProviders([down('opencode_go', 'quota'), ok('openai', 'https://api.example/v1')],
    ['opencode_go', 'openai']);
  const outputs = buildOutputs({ selected, settings: { opencode_go: settingsFor('opencode_go'), openai: settingsFor('openai') } });
  assert.equal(outputs.model, 'openai/gpt-6.2-sol');
  assert.deepEqual(JSON.parse(outputs.fallback_models), []);
  assert.equal(outputs.opencode_go_api_base, '');
});

test('a deferred Go fallback never publishes an unprobed endpoint', () => {
  const selected = selectProviders([ok('openai', 'https://api.example/v1'), { ok: false, provider: 'opencode_go', reason: 'deferred' }],
    ['openai', 'opencode_go']);
  const outputs = buildOutputs({ selected, settings: { opencode_go: settingsFor('opencode_go'), openai: settingsFor('openai') } });
  assert.equal(outputs.primary, 'openai');
  assert.equal(outputs.fallback, 'opencode_go');
  assert.equal(outputs.opencode_go_api_base, '');
});

test('an exhausted OpenAI account leaves Go primary with no fallback', () => {
  const results = [ok('opencode_go'), down('openai', 'quota')];
  const selected = selectProviders(results, ['opencode_go', 'openai']);
  assert.equal(selected.primary, 'opencode_go');
  assert.equal(selected.fallback, '');
  const outputs = buildOutputs({ selected, settings: { opencode_go: settingsFor('opencode_go'), openai: settingsFor('openai') } });
  assert.deepEqual(JSON.parse(outputs.fallback_models), []);
  assert.equal(outputs.model, 'opencode_go/deepseek-v4.1-flash');
});

test('provider order decides which healthy provider is primary', () => {
  const results = [ok('opencode_go'), ok('openai')];
  assert.equal(selectProviders(results, ['openai', 'opencode_go']).primary, 'openai');
});

test('unknown or duplicated provider order is rejected', () => {
  assert.throws(() => providerOrder({ PR_AGENT_PROVIDER_ORDER: 'opencode_go' }), /exactly once/u);
  assert.throws(() => providerOrder({ PR_AGENT_PROVIDER_ORDER: 'opencode_go,anthropic' }), /unknown providers/u);
  assert.equal(providerOrder({ PR_AGENT_PROVIDER_ORDER: 'openai,opencode_go' })[0], 'openai');
});

test('model and base overrides come from the environment', () => {
  const settings = providerSettings(PROVIDERS[0], {
    ...goEnv, PR_AGENT_OPENCODE_MODEL: 'kimi-k2.5', PR_AGENT_OPENCODE_BASE: 'https://proxy.example/v1', PR_AGENT_SESSION: 'pr-684',
  });
  assert.equal(settings.model, 'kimi-k2.5');
  assert.equal(settings.base, 'https://proxy.example/v1');
  assert.equal(settings.session, 'pr-684');
});

test('a provider without a key is skipped without a network call', async () => {
  let calls = 0;
  const result = await probeProvider(settingsFor('openai', { OPENAI_API_KEY: '' }), {
    fetchImpl: async () => { calls += 1; throw new Error('should not be called'); },
  });
  assert.equal(result.reason, 'no_key');
  assert.equal(calls, 0);
});

test('quota, auth and model failures are classified', async () => {
  const settings = settingsFor('openai');
  assert.equal((await probeProvider(settings, { fetchImpl: fetchReply(429, '{"error":{"code":"insufficient_quota"}}') })).reason, 'quota');
  assert.equal((await probeProvider(settings, { fetchImpl: fetchReply(401, 'unauthorized') })).reason, 'auth');
  assert.equal((await probeProvider(settings, { fetchImpl: fetchReply(404, 'model not found') })).reason, 'model');
});

test('an alternative Go endpoint is used when the default base reports a missing model', async () => {
  const seen = [];
  const outputs = await main({
    env: { ...goEnv, ...openaiEnv, PR_AGENT_PROVIDER_ORDER: 'openai,opencode_go' },
    fetchImpl: async (url) => {
      seen.push(url);
      return url.includes('/inference/go/')
        ? fetchReply(404, 'model not found')()
        : fetchReply(200, completion)();
    },
    log: () => {},
    write: () => {},
  });
  assert.equal(outputs.primary, 'openai');
  assert.equal(outputs.fallback, 'opencode_go');
  assert.equal(outputs.opencode_go_api_base, 'https://opencode.ai/zen/go/v1');
  assert.equal(seen.length, 3);
  assert.equal(new Set(seen).size, 3);
});

test('successful probe status requires a readable Chat Completions response', async () => {
  const settings = settingsFor('openai');
  for (const body of ['<html>entry page</html>', '{"choices":[]}', '{"choices":[{}]}']) {
    const result = await probeProvider(settings, { fetchImpl: fetchReply(200, body) });
    assert.equal(result.ok, false, body);
  }
  const unreadable = await probeProvider(settings, {
    fetchImpl: async () => ({ ok: true, status: 200, text: async () => {
      throw new Error('response aborted');
    } }),
  });
  assert.equal(unreadable.ok, false);
  assert.equal((await probeProvider(settings, { fetchImpl: fetchReply(200, completion) })).ok, true);
});

test('an exhausted Go account probes OpenAI once without probing a second Go endpoint', async () => {
  const requests = [];
  const outputs = await main({
    env: { ...goEnv, ...openaiEnv },
    fetchImpl: async (url, request) => {
      requests.push({ url, body: JSON.parse(request.body) });
      return url.includes('/inference/go/') ? fetchReply(429, 'quota')() : fetchReply(200, completion)();
    },
    log: () => {},
    write: () => {},
  });
  assert.deepEqual(requests.map(({ url }) => new URL(url).host), ['opencode.ai', 'api.openai.com']);
  assert.equal(requests[0].body.max_tokens, 1);
  assert.equal(requests[1].body.max_completion_tokens, 1);
  assert.equal(requests[1].body.max_tokens, undefined);
  assert.equal(outputs.primary, 'openai');
  assert.equal(outputs.fallback, '');
  assert.equal(outputs.opencode_go_api_base, '');
});

test('a network failure is reported as unreachable without throwing', async () => {
  const result = await probeProvider(settingsFor('openai'), {
    fetchImpl: async () => { const error = new Error('connect ECONNREFUSED'); error.name = 'TypeError'; throw error; },
  });
  assert.equal(result.reason, 'unreachable');
  assert.match(result.detail, /could not be read/u);
});

test('main writes the workflow outputs and fails when every provider is down', async () => {
  const written = {};
  const urls = [];
  const outputs = await main({
    env: { ...goEnv, ...openaiEnv },
    fetchImpl: async (url) => {
      urls.push(url);
      return fetchReply(200, completion)();
    },
    log: () => {},
    write: (key, value) => { written[key] = value; },
  });
  assert.equal(written.model, 'opencode_go/deepseek-v4.1-flash');
  assert.equal(written.primary, 'opencode_go');
  assert.equal(written.opencode_go_api_base, 'https://opencode.ai/inference/go/openai/v1');
  assert.equal(outputs.fallback, 'openai');
  assert.equal(outputs.summary, 'OpenCode Go=ok OpenAI=deferred');
  assert.deepEqual(urls, ['https://opencode.ai/inference/go/openai/v1/chat/completions']);

  await assert.rejects(main({
    env: {},
    fetchImpl: async () => { throw new Error('unreachable'); },
    log: () => {},
    write: () => {},
  }), /No review provider is available/u);
});
