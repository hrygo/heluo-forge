#!/usr/bin/env node
// Selects the PR-Agent review provider for one workflow run and emits the
// settings the pinned v0.50.0 image consumes.
//
// A minimal Chat Completions request verifies the primary provider before review.
// With Go first, a healthy Go gateway leaves paid OpenAI calls to PR-Agent's
// in-run fallback. With OpenAI first, also probe Go to resolve its gateway URL.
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
    reviewTimeoutRetrySeconds: 120,
  },
  {
    id: 'openai',
    label: 'OpenAI',
    modelEnv: 'PR_AGENT_OPENAI_MODEL',
    model: 'gpt-6.2-sol',
    defaultBase: 'https://api.openai.com/v1',
    keyEnv: 'OPENAI_API_KEY',
    maxOutputTokens: 12000,
    reviewReasoningEffort: 'medium',
  },
];

const DEFAULT_ORDER = 'opencode_go,openai';
const PROBE_TIMEOUT_MS = 8000;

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
  const model = env[provider.modelEnv]?.trim() || provider.model;
  const configuredBase = provider.baseEnv ? env[provider.baseEnv]?.trim() : '';
  return {
    ...provider,
    model,
    base: configuredBase || provider.defaultBase,
    key: (env[provider.keyEnv] || '').trim(),
    session: env.PR_AGENT_SESSION?.trim() || 'pr-agent',
  };
}

function message({ id, model }) {
  const budget = id === 'openai' ? { max_completion_tokens: 1 } : { max_tokens: 1 };
  return { model, messages: [{ role: 'user', content: 'ping' }], ...budget, stream: false };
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
  const bases = new Set([settings.base, ...(settings.alternativeBases || [])].map((base) => base.replace(/\/+$/u, '')));
  let last = { ok: false, provider: settings.id, reason: 'unreachable', detail: 'no endpoint attempted' };
  for (const base of bases) {
    const round = await probeOnce(settings, base, fetchImpl, timeoutMs);
    if (round.ok) {
      return { ...round, base, latencyMs: Date.now() - started };
    }
    last = round;
    // Authentication and quota errors apply to the provider, not the URL.
    if (!['model', 'unreachable', 'response'].includes(round.reason)) break;
  }
  return { ...last, latencyMs: Date.now() - started };
}

function isCompletion(body) {
  try {
    const { choices } = JSON.parse(body);
    // A one-token reasoning probe can end with length and no visible text.
    return Array.isArray(choices) && choices[0]?.message?.role === 'assistant';
  } catch {
    return false;
  }
}

async function probeOnce(settings, base, fetchImpl, timeoutMs) {
  const url = `${base}/chat/completions`;
  const headers = { 'content-type': 'application/json', authorization: `Bearer ${settings.key}` };
  if (settings.sessionHeader) headers[settings.sessionHeader] = settings.session;
  const signal = AbortSignal.timeout(timeoutMs);
  let response;
  let body;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(message(settings)),
      signal,
    });
    body = await response.text();
  } catch {
    const reason = response && classify(response.status, '');
    return {
      ok: false,
      provider: settings.id,
      status: response?.status,
      reason: reason || 'unreachable',
      detail: signal.aborted ? 'probe timed out' : 'probe request or response body could not be read',
    };
  }
  if (response.ok && isCompletion(body)) {
    return { ok: true, provider: settings.id, status: response.status, detail: 'ok' };
  }
  return {
    ok: false,
    provider: settings.id,
    status: response.status,
    reason: response.ok ? 'response' : classify(response.status, body) || 'request',
    detail: response.ok ? 'Invalid Chat Completions response' : `HTTP ${response.status}`,
  };
}

export function selectProviders(results, order) {
  const byId = new Map(results.map((result) => [result.provider, result]));
  const [primary = '', healthyBackup] = order.filter((id) => byId.get(id)?.ok);
  const deferredBackup = primary && order.find((id) => byId.get(id)?.reason === 'deferred');
  return { primary, fallback: healthyBackup || deferredBackup || '', byId };
}

export function buildOutputs({ selected, settings }) {
  const primarySettings = selected.primary ? settings[selected.primary] : null;
  const routes = {};
  for (const id of [selected.primary, selected.fallback].filter(Boolean)) {
    const entry = settings[id];
    routes[modelId(entry)] = {
      model: modelId(entry),
      key_env: entry.keyEnv,
      api_base: selected.byId.get(id)?.base ?? entry.base,
      ...(entry.sessionHeader ? { headers: { [entry.sessionHeader]: entry.session } } : {}),
      ...(entry.reviewTimeoutRetrySeconds ? { review_timeout_retry_seconds: entry.reviewTimeoutRetrySeconds } : {}),
      ...(entry.maxOutputTokens ? {
        max_output_tokens: entry.maxOutputTokens,
        review_reasoning_effort: entry.reviewReasoningEffort,
      } : {}),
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

async function probeProviders(order, settings, fetchImpl) {
  const [preferred, backup] = order;
  const probe = (id) => probeProvider(settings[id], { fetchImpl });
  if (preferred === 'openai') return Promise.all(order.map(probe));
  const result = await probe(preferred);
  const fallback = result.ok && settings[backup].key
    ? { ok: false, provider: backup, reason: 'deferred' }
    : await probe(backup);
  return [result, fallback];
}

export async function main({ env = process.env, fetchImpl = fetch, log = console.log, write = writeOutput } = {}) {
  const order = providerOrder(env);
  const settings = Object.fromEntries(PROVIDERS.map((provider) => [provider.id, providerSettings(provider, env)]));
  const modelIds = Object.values(settings).filter(({ key }) => key).map(modelId);
  if (new Set(modelIds).size !== modelIds.length) {
    throw new Error('PR_AGENT_OPENCODE_MODEL must differ from the native OpenAI model when both providers are configured');
  }
  const results = await probeProviders(order, settings, fetchImpl);
  const selected = selectProviders(results, order);
  const outputs = buildOutputs({ selected, settings });
  for (const [key, value] of Object.entries(outputs)) write(key, value);
  log(`review providers: ${outputs.summary}`);
  for (const result of results) {
    if (!result.ok && result.reason !== 'deferred') {
      log(`::warning::${result.provider} unavailable (${result.reason}): ${result.detail}`);
    }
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
