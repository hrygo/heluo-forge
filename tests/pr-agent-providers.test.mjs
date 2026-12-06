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

function ok(provider) {
  return { ok: true, provider, status: 200, detail: 'ok' };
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
  assert.equal(outputs.model, 'openai/deepseek-v4.1-flash');
  assert.deepEqual(JSON.parse(outputs.fallback_models), ['openai/gpt-6.2-sol']);
  const routes = JSON.parse(outputs.routes);
  assert.equal(routes['openai/deepseek-v4.1-flash'].model, 'openai/deepseek-v4.1-flash');
  assert.equal(routes['openai/deepseek-v4.1-flash'].api_base, 'https://opencode.ai/inference/go/openai/v1');
  assert.equal(routes['openai/deepseek-v4.1-flash'].key_env, 'OPENCODE_GO_API_KEY');
  assert.equal(routes['openai/deepseek-v4.1-flash'].headers['x-opencode-session'], 'pr-agent');
  assert.equal(routes['openai/deepseek-v4.1-flash'].review_timeout_retry_seconds, 120);
  assert.equal(routes['openai/gpt-6.2-sol'].api_base, 'https://api.openai.com/v1');
  assert.equal(routes['openai/gpt-6.2-sol'].review_timeout_retry_seconds, undefined);
  assert.equal(routes['openai/gpt-6.2-sol'].key_env, 'OPENAI_API_KEY');
  assert.equal(routes['openai/gpt-6.2-sol'].max_output_tokens, 12000);
  assert.equal(routes['openai/gpt-6.2-sol'].review_reasoning_effort, 'medium');
});

test('an exhausted OpenAI account leaves Go primary with no fallback', () => {
  const results = [ok('opencode_go'), down('openai', 'quota')];
  const selected = selectProviders(results, ['opencode_go', 'openai']);
  assert.equal(selected.primary, 'opencode_go');
  assert.equal(selected.fallback, '');
  const outputs = buildOutputs({ selected, settings: { opencode_go: settingsFor('opencode_go'), openai: settingsFor('openai') } });
  assert.deepEqual(JSON.parse(outputs.fallback_models), []);
  assert.deepEqual(Object.keys(JSON.parse(outputs.routes)), ['openai/deepseek-v4.1-flash']);
});

test('provider order decides which healthy provider is primary', () => {
  const results = [ok('opencode_go'), ok('openai')];
  assert.equal(selectProviders(results, ['openai', 'opencode_go']).primary, 'openai');
});

test('a duplicate model ID cannot overwrite the preferred provider route', async () => {
  let requests = 0;
  await assert.rejects(main({
    env: { ...goEnv, ...openaiEnv, PR_AGENT_OPENCODE_MODEL: 'gpt-6.2-sol' },
    fetchImpl: async () => {
      requests += 1;
      return fetchReply(200, completion)();
    },
    log: () => {},
    write: () => {},
  }), /PR_AGENT_OPENCODE_MODEL must differ/u);
  assert.equal(requests, 0);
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
  assert.equal(JSON.parse(outputs.routes)['openai/deepseek-v4.1-flash'].api_base, 'https://opencode.ai/zen/go/v1');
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
  assert.deepEqual(Object.keys(JSON.parse(outputs.routes)), ['openai/gpt-6.2-sol']);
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
  assert.equal(written.model, 'openai/deepseek-v4.1-flash');
  assert.equal(written.primary, 'opencode_go');
  assert.ok('routes' in written);
  assert.equal(outputs.fallback, 'openai');
  assert.equal(outputs.summary, 'OpenCode Go=ok OpenAI=deferred');
  assert.deepEqual(urls, ['https://opencode.ai/inference/go/openai/v1/chat/completions']);
  assert.equal(JSON.parse(written.routes)['openai/gpt-6.2-sol'].key_env, 'OPENAI_API_KEY');

  await assert.rejects(main({
    env: {},
    fetchImpl: async () => { throw new Error('unreachable'); },
    log: () => {},
    write: () => {},
  }), /No review provider is available/u);
});
