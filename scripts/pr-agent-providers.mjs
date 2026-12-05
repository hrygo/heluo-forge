#!/usr/bin/env node
// Selects the PR-Agent review provider for one workflow run and emits the
// settings the pinned v0.50.0 image consumes.
//
// Two providers are configured. Each is probed with a minimal Chat Completions
// request before the review starts, because a missing key, an exhausted quota
// and a retired model all look identical inside PR-Agent's own failure output.
// The first healthy provider in `PR_AGENT_PROVIDER_ORDER` becomes the primary
// model; the other healthy provider becomes the fallback, so a mid-run quota
// rejection can still complete the review on the remaining provider.
//
// Outputs written to GITHUB_OUTPUT:
//   model            primary model id, prefixed for PR-Agent
//   fallback_models  JSON array of fallback model ids, empty when none
//   routes           JSON map consumed by scripts/pr-agent-coverage.py
//   primary          primary provider id
//   fallback         fallback provider id, empty when none
//   summary          one-line human summary for the job log
import { appendFileSync } from 'node:fs';

export const PROVIDERS = [
  {
    id: 'opencode_go',
    label: 'OpenCode Go',
    modelEnv: 'PR_AGENT_OPENCODE_MODEL',
    model: 'deepseek-v4.1-flash',
    baseEnv: 'PR_AGENT_OPENCODE_BASE',
    defaultBase: 'https://opencode.ai/inference/go/openai/v1',
    alternativeBases: ['https://opencode.ai/zen/go/v1'],
    keyEnv: 'OPENCODE_GO_API_KEY',
    // The Go gateway rejects requests without a session header.
    sessionHeader: 'x-opencode-session',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    modelEnv: 'PR_AGENT_OPENAI_MODEL',
    model: 'gpt-6.2-sol',
    keyEnv: 'OPENAI_API_KEY',
  },
];

const DEFAULT_ORDER = 'opencode_go,openai';
const PROBE_TIMEOUT_MS = 15000;
const PROBE_ATTEMPTS = 2;

export function providerOrder(env = process.env) {
  const raw = (env.PR_AGENT_PROVIDER_ORDER || DEFAULT_ORDER).trim();
  const ids = raw.split(',').map((value) => value.trim()).filter(Boolean);
  const known = new Set(PROVIDERS.map(({ id }) => id));
  const unknown = ids.filter((id) => !known.has(id));
  if (unknown.length) throw new Error(`PR_AGENT_PROVIDER_ORDER lists unknown providers: ${unknown.join(', ')}`);
  if (ids.length !== PROVIDERS.length || new Set(ids).size !== ids.length) {
    throw new Error(`PR_AGENT_PROVIDER_ORDER must list each provider exactly once: ${[...known].join(', ')}`);
  }
  return ids;
}

export function providerSettings(provider, env = process.env) {
  const model = (env[provider.modelEnv] || provider.model).trim();
  const base = provider.defaultBase ? (env[provider.baseEnv] || provider.defaultBase).trim() : '';
  return {
    ...provider,
    model,
    base,
    key: (env[provider.keyEnv] || '').trim(),
    session: (env.PR_AGENT_SESSION || 'pr-agent').trim(),
  };
}

function message(provider, model) {
  return { model, messages: [{ role: 'user', content: 'ping' }], max_tokens: 1, stream: false };
}

function classify(status, body) {
  if (status === 401 || status === 403) return 'auth';
  if (status === 429) return 'quota';
  if (status === 404) return 'model';
  if (status >= 500) return 'server';
  if (status >= 400) {
    const text = typeof body === 'string' ? body.toLowerCase() : '';
    if (text.includes('insufficient_quota') || text.includes('quota') || text.includes('billing')) return 'quota';
    if (text.includes('model')) return 'model';
    return 'request';
  }
  return null;
}

export async function probeProvider(settings, { fetchImpl = fetch, timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  const started = Date.now();
  if (!settings.key) {
    return { ok: false, provider: settings.id, reason: 'no_key', detail: `${settings.keyEnv} is not configured` };
  }
  const bases = settings.base ? [settings.base, ...(settings.alternativeBases || [])] : [''];
  let last = { ok: false, provider: settings.id, reason: 'unreachable', detail: 'no endpoint attempted' };
  for (const base of bases) {
    for (let attempt = 0; attempt < PROBE_ATTEMPTS; attempt += 1) {
      const round = await probeOnce(settings, base, fetchImpl, timeoutMs);
      if (round.ok) {
        return { ...round, base, latencyMs: Date.now() - started };
      }
      last = { ...round, provider: settings.id };
      // Only an endpoint mismatch is worth retrying on another base.
      if (round.reason !== 'model' && round.reason !== 'unreachable') break;
    }
    if (last.reason !== 'model' && last.reason !== 'unreachable') break;
  }
  return { ...last, latencyMs: Date.now() - started };
}

async function probeOnce(settings, base, fetchImpl, timeoutMs) {
  const url = `${base ? base.replace(/\/+$/u, '') : 'https://api.openai.com/v1'}/chat/completions`;
  const headers = { 'content-type': 'application/json', authorization: `Bearer ${settings.key}` };
  if (settings.sessionHeader) headers[settings.sessionHeader] = settings.session;
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(message(settings, settings.model)),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    return { ok: false, provider: settings.id, reason: 'unreachable', detail: error?.name === 'TimeoutError' ? 'probe timed out' : String(error?.message || error) };
  }
  if (response.ok) {
    // Drain the body so the socket is released before the next probe.
    await response.text().catch(() => '');
    return { ok: true, provider: settings.id, status: response.status, detail: 'ok' };
  }
  const body = await response.text().catch(() => '');
  return {
    ok: false,
    provider: settings.id,
    status: response.status,
    reason: classify(response.status, body) || 'request',
    detail: body.slice(0, 200),
  };
}

export function selectProviders(results, order) {
  const byId = new Map(results.map((result) => [result.provider, result]));
  const healthy = order.filter((id) => byId.get(id)?.ok);
  return { primary: healthy[0] || '', fallback: healthy[1] || '', healthy, byId };
}

export function buildOutputs({ selected, settings }) {
  const primarySettings = selected.primary ? settings[selected.primary] : null;
  const routes = {};
  for (const id of selected.healthy) {
    const entry = settings[id];
    routes[modelId(entry)] = {
      model: modelId(entry),
      key_env: entry.keyEnv,
      ...(entry.base ? { api_base: entry.base } : {}),
      ...(entry.sessionHeader ? { headers: { [entry.sessionHeader]: entry.session } } : {}),
    };
  }
  const fallbacks = selected.fallback ? [modelId(settings[selected.fallback])] : [];
  const summary = PROVIDERS.map(({ id, label }) => {
    const result = selected.byId.get(id);
    return `${label}=${result?.ok ? 'ok' : result?.reason || 'skipped'}`;
  }).join(' ');
  return {
    model: primarySettings ? modelId(primarySettings) : '',
    fallback_models: JSON.stringify(fallbacks),
    routes: JSON.stringify(routes),
    primary: selected.primary,
    fallback: selected.fallback,
    summary,
  };
}

export function modelId(settings) {
  // Both providers speak the OpenAI Chat Completions protocol. The prefix keeps
  // PR-Agent's own provider checks resolvable; the base URL and key are routed
  // per model by scripts/pr-agent-coverage.py.
  return `openai/${settings.model}`;
}

export async function main({ env = process.env, fetchImpl = fetch, log = console.log, write = writeOutput } = {}) {
  const order = providerOrder(env);
  const settings = Object.fromEntries(PROVIDERS.map((provider) => [provider.id, providerSettings(provider, env)]));
  const results = await Promise.all(order.map((id) => probeProvider(settings[id], { fetchImpl })));
  const selected = selectProviders(results, order);
  const outputs = buildOutputs({ selected, settings });
  for (const [key, value] of Object.entries(outputs)) write(key, value);
  log(`review providers: ${outputs.summary}`);
  for (const result of results) {
    if (!result.ok) log(`::warning::${result.provider} unavailable (${result.reason}): ${result.detail}`);
  }
  if (!selected.primary) {
    const detail = results.map((result) => `${result.provider}: ${result.reason} (${result.detail})`).join('; ');
    throw new Error(`No review provider is available. ${detail}`);
  }
  log(`review provider: ${selected.primary}${selected.fallback ? ` (fallback: ${selected.fallback})` : ''}`);
  return outputs;
}

export function writeOutput(key, value) {
  const path = process.env.GITHUB_OUTPUT;
  const text = `${key}=${value.replace(/\r?\n/gu, ' ')}\n`;
  if (path) appendFileSync(path, text);
  else process.stdout.write(text);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(`::error::${error.message}`);
    process.exitCode = 1;
  });
}