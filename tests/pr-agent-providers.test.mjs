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
  assert.equal(routes['openai/gpt-6.2-sol'].api_base, undefined);
  assert.equal(routes['openai/gpt-6.2-sol'].key_env, 'OPENAI_API_KEY');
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
  const settings = settingsFor('opencode_go');
  const result = await probeProvider(settings, {
    fetchImpl: async (url) => {
      seen.push(url);
      return url.includes('/zen/go/v1')
        ? { ok: true, status: 200, text: async () => '' }
        : { ok: false, status: 404, text: async () => 'not found' };
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.base, 'https://opencode.ai/zen/go/v1');
  assert.equal(seen.length >= 2, true);
});

test('a network failure is reported as unreachable without throwing', async () => {
  const result = await probeProvider(settingsFor('openai'), {
    fetchImpl: async () => { const error = new Error('connect ECONNREFUSED'); error.name = 'TypeError'; throw error; },
  });
  assert.equal(result.reason, 'unreachable');
  assert.match(result.detail, /ECONNREFUSED/u);
});

test('main writes the workflow outputs and fails when every provider is down', async () => {
  const written = {};
  const outputs = await main({
    env: { ...goEnv, ...openaiEnv },
    fetchImpl: async () => ({ ok: true, status: 200, text: async () => '' }),
    log: () => {},
    write: (key, value) => { written[key] = value; },
  });
  assert.equal(written.model, 'openai/deepseek-v4.1-flash');
  assert.equal(written.primary, 'opencode_go');
  assert.ok('routes' in written);
  assert.equal(outputs.fallback, 'openai');

  await assert.rejects(main({
    env: {},
    fetchImpl: async () => { throw new Error('unreachable'); },
    log: () => {},
    write: () => {},
  }), /No review provider is available/u);
});