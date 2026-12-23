import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_MANUAL_MODELS,
  mergeAvailableModels,
  NO_RETRY_POLICY,
  THINKING_LEVELS,
  REASONING_EFFORT_LEVELS,
  DEFAULT_CONTEXT_WINDOW,
  MAX_USER_CONTEXT_WINDOW,
  DEFAULT_MAX_TOKENS,
  DEFAULT_COMPACTION_BUDGET,
  computeCompactionBudget,
  maxTokensIssue,
  maxSolvableMaxTokens,
  restoreModelOption,
  normalizeGatewayBaseURL,
  validateManagedModels,
  validateModelOptions,
  parseCapacity,
  formatCapacity,
  buildReasoningEffortRange,
  getReasoningEffortBounds,
  buildThinkingLevelMap,
  applyModelOptions,
} from '../src/model-options.mjs';

test('NO_RETRY_POLICY complies with ResolvedNormalRetryPolicy contract', () => {
  assert.equal(NO_RETRY_POLICY.mode, 'normal');
  assert.equal(NO_RETRY_POLICY.maxRetries, 0);
  assert.ok(Array.isArray(NO_RETRY_POLICY.retryableCodes));
  assert.equal(NO_RETRY_POLICY.retryableCodes.length, 0);
  assert.ok(Object.isFrozen(NO_RETRY_POLICY));
  assert.ok(Object.isFrozen(NO_RETRY_POLICY.retryableCodes));
});

test('normalizeGatewayBaseURL keeps the path verbatim and accepts HTTP for any host', () => {
  assert.equal(normalizeGatewayBaseURL('https://gateway.example/v1'), 'https://gateway.example/v1');
  assert.equal(normalizeGatewayBaseURL('https://gateway.example'), 'https://gateway.example');
  assert.equal(normalizeGatewayBaseURL('https://gateway.example///'), 'https://gateway.example');
  assert.equal(normalizeGatewayBaseURL('https://gateway.example/aig/v1/'), 'https://gateway.example/aig/v1');

  assert.equal(normalizeGatewayBaseURL('http://127.0.0.1:8080'), 'http://127.0.0.1:8080');
  assert.equal(normalizeGatewayBaseURL('http://localhost:3000/v1'), 'http://localhost:3000/v1');
  assert.equal(normalizeGatewayBaseURL('http://[::1]:9000'), 'http://[::1]:9000');
  assert.equal(normalizeGatewayBaseURL('http://example.com/v1'), 'http://example.com/v1');
  assert.equal(normalizeGatewayBaseURL('http://192.0.2.10:8000'), 'http://192.0.2.10:8000');
  assert.equal(normalizeGatewayBaseURL('http://[2001:db8::1]:8000/v1/'), 'http://[2001:db8::1]:8000/v1');

  // Rejects embedded credentials, search, hash, or non-http(s) protocols
  const credentialUrl = new URL('https://gateway.example/v1');
  credentialUrl.username = 'synthetic-user';
  credentialUrl.password = 'synthetic-password';
  assert.throws(() => normalizeGatewayBaseURL(credentialUrl));
  assert.throws(() => normalizeGatewayBaseURL('https://gateway.example/v1?token=123'));
  assert.throws(() => normalizeGatewayBaseURL('https://gateway.example/v1#hash'));
  assert.throws(() => normalizeGatewayBaseURL('https://gateway.example/v1?'));
  assert.throws(() => normalizeGatewayBaseURL('https://gateway.example/v1#'));
  assert.equal(normalizeGatewayBaseURL('https://gateway.example/a%3Fb%23c'), 'https://gateway.example/a%3Fb%23c');
  assert.throws(() => normalizeGatewayBaseURL('ftp://gateway.example'));
  assert.throws(() => normalizeGatewayBaseURL('ws://gateway.example'));
  assert.throws(() => normalizeGatewayBaseURL('not-a-url'));
});

test('validateManagedModels handles empty and valid configuration objects', () => {
  assert.deepEqual(validateManagedModels(null), { value: null });
  assert.deepEqual(validateManagedModels(undefined), { value: null });
  assert.deepEqual(validateManagedModels({ baseURL: 'https://gateway.corp.example' }), {
    value: { baseURL: 'https://gateway.corp.example' },
  });
  assert.deepEqual(validateManagedModels({ baseURL: 'http://corp.example' }), {
    value: { baseURL: 'http://corp.example' },
  });
  const invalid = validateManagedModels({ baseURL: 'ftp://corp.example' });
  assert.ok(Array.isArray(invalid.issues));
  assert.equal(invalid.issues[0].path[0], 'managedModels');
});

test('validateManagedModels points to the invalid field', () => {
  assert.deepEqual(validateManagedModels({}).issues[0].path, ['managedModels', 'baseURL']);
  assert.match(validateManagedModels({}).issues[0].message, /required/u);
  assert.deepEqual(validateManagedModels({ baseURL: 'ftp://corp.example' }).issues[0].path, ['managedModels', 'baseURL']);
  assert.doesNotMatch(validateManagedModels({ baseURL: 'ftp://corp.example' }).issues[0].message, /\/v1\/models/u);
  assert.deepEqual(validateManagedModels({ baseURL: 'https://corp.example', other: true }).issues[0].path, ['managedModels']);
});

test('validateManagedModels propagates unexpected exceptions', () => {
  const cause = new TypeError('synthetic unexpected getter failure');
  assert.throws(() => validateManagedModels({ get baseURL() { throw cause; } }), error => error === cause);
});

test('parseCapacity handles numeric and string representations (K / M / pure numbers)', () => {
  assert.equal(parseCapacity(32768), 32768);
  assert.equal(parseCapacity('32768'), 32768);
  assert.equal(parseCapacity('32k'), 32000);
  assert.equal(parseCapacity('32K'), 32000);
  assert.equal(parseCapacity('128k'), 128000);
  assert.equal(parseCapacity('1m'), 1000000);
  assert.equal(parseCapacity('1.5M'), 1500000);

  // Invalid cases
  assert.equal(parseCapacity(undefined), undefined);
  assert.equal(parseCapacity(null), undefined);
  assert.equal(parseCapacity(''), undefined);
  assert.equal(parseCapacity('   '), undefined);
  assert.equal(parseCapacity('abc'), undefined);
  assert.equal(parseCapacity(-100), undefined);
  assert.equal(parseCapacity(0), undefined);
});

test('formatCapacity formats numeric values into compact K / M representation', () => {
  assert.equal(formatCapacity(128000), '128K');
  assert.equal(formatCapacity(1000000), '1M');
  assert.equal(formatCapacity(2000000), '2M');
  assert.equal(formatCapacity(4096), '4096');
  assert.equal(formatCapacity(0), '');
  assert.equal(formatCapacity(-1), '');
  assert.equal(formatCapacity(undefined), '');
});

test('buildThinkingLevelMap correctly maps levels and disables unused with null', () => {
  assert.equal(buildThinkingLevelMap(null), undefined);
  assert.equal(buildThinkingLevelMap(undefined), undefined);
  assert.equal(buildThinkingLevelMap('low'), undefined);
  assert.equal(buildThinkingLevelMap({}), undefined);
  assert.equal(buildThinkingLevelMap({ off: 'off' }), undefined); // only off enabled

  const map = buildThinkingLevelMap({ low: 'low', high: 'high' });
  assert.ok(map);
  assert.equal(map.low, 'low');
  assert.equal(map.high, 'high');
  assert.equal(map.off, null);

  // "off" never becomes a wire value: omission is how an OpenAI-compatible request means it.
  const withOff = buildThinkingLevelMap({ off: 'off', low: 'low' });
  assert.equal(withOff.off, null);
  assert.equal(withOff.low, 'low');
  assert.equal(map.medium, null);
  assert.equal(map.minimal, null);
});

test('applyModelOptions overlays custom options on raw model lists and defaults to 256K context window and 32K maxTokens', () => {
  assert.deepEqual(THINKING_LEVELS, ['off', 'low', 'medium', 'high', 'xhigh', 'max']);
  assert.equal(DEFAULT_CONTEXT_WINDOW, 256000);
  assert.equal(DEFAULT_MAX_TOKENS, 32000);
  const raw = [
    { id: 'model-a', name: 'Raw A', input: ['text'] },
    { id: 'model-b', name: 'Raw B', contextWindow: 65536, maxTokens: 8192, input: ['text'] },
    { id: 'model-c', name: 'Raw C', input: ['text'] },
  ];
  const options = {
    'model-a': {
      name: 'Custom A',
      contextWindow: '128K',
      maxTokens: '32K',
      inputModalities: ['text', 'image'],
      reasoningEfforts: { low: 'low', medium: 'medium', high: 'high' },
    },
    'model-c': {},
  };

  const overlaid = applyModelOptions(raw, options);
  assert.equal(overlaid.length, 3);

  // Model A customized
  assert.equal(overlaid[0].name, 'Custom A');
  assert.equal(overlaid[0].contextWindow, 128000);
  assert.equal(overlaid[0].maxTokens, 32000);
  assert.equal('hasCustomMaxTokens' in overlaid[0], false);
  assert.deepEqual(overlaid[0].inputModalities, ['text', 'image']);
  assert.equal(overlaid[0].reasoning, true);
  assert.ok(overlaid[0].thinkingLevelMap);
  assert.equal(overlaid[0].thinkingLevelMap.low, 'low');
  assert.equal(overlaid[0].thinkingLevelMap.off, null);

  // Model B untouched with explicit raw capacity
  assert.equal(overlaid[1].name, 'Raw B');
  assert.equal(overlaid[1].contextWindow, 65536);
  assert.equal(overlaid[1].maxTokens, 8192);
  assert.equal('hasCustomMaxTokens' in overlaid[1], false);
  assert.deepEqual(overlaid[1].inputModalities, ['text']);
  assert.equal(overlaid[1].reasoning, true);

  // Model C uses the fallback capacities.
  assert.equal(overlaid[2].contextWindow, 256000);
  assert.equal(overlaid[2].maxTokens, 32000);
  assert.equal(formatCapacity(overlaid[2].contextWindow), '256K');
  assert.equal(formatCapacity(overlaid[2].maxTokens), '32K');
});

test('buildReasoningEffortRange and getReasoningEffortBounds support lower and upper bound selection', () => {
  assert.deepEqual(REASONING_EFFORT_LEVELS, ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.equal(buildReasoningEffortRange('off', 'off'), undefined);
  assert.equal(buildReasoningEffortRange('', ''), undefined);

  // Contiguous range from low to xhigh
  const range = buildReasoningEffortRange('low', 'xhigh');
  assert.deepEqual(range, {
    off: null,
    low: 'low',
    medium: 'medium',
    high: 'high',
    xhigh: 'xhigh',
  });
  const bounds = getReasoningEffortBounds(range);
  assert.deepEqual(bounds, {
    enabled: true,
    lower: 'low',
    upper: 'xhigh',
    levels: ['low', 'medium', 'high', 'xhigh'],
  });

  // Range starting from off to high
  const withOff = buildReasoningEffortRange('off', 'high');
  assert.deepEqual(withOff, {
    off: 'off',
    low: 'low',
    medium: 'medium',
    high: 'high',
  });
  assert.deepEqual(getReasoningEffortBounds(withOff), {
    enabled: true,
    lower: 'off',
    upper: 'high',
    levels: ['off', 'low', 'medium', 'high'],
  });

  // Reversed bounds are automatically normalized and 'max' key does not collapse lower bounds
  const reversed = buildReasoningEffortRange('max', 'medium');
  assert.deepEqual(reversed, {
    off: null,
    medium: 'medium',
    high: 'high',
    xhigh: 'xhigh',
    max: 'max',
  });
  assert.deepEqual(getReasoningEffortBounds(reversed), {
    enabled: true,
    lower: 'medium',
    upper: 'max',
    levels: ['medium', 'high', 'xhigh', 'max'],
  });
  assert.deepEqual(buildThinkingLevelMap(reversed), {
    off: null,
    minimal: null,
    low: null,
    medium: 'medium',
    high: 'high',
    xhigh: 'xhigh',
    max: 'max',
  });

  // Shorthand { lower, upper } in buildThinkingLevelMap pins minimal to null
  const thinkingMap = buildThinkingLevelMap({ lower: 'low', upper: 'medium' });
  assert.deepEqual(thinkingMap, {
    off: null,
    minimal: null,
    low: 'low',
    medium: 'medium',
    high: null,
    xhigh: null,
    max: null,
  });
});

test('default thinking range is off through high and explicit options take precedence', () => {
  const [defaultModel, customModel, disabledModel, suppliedModel] = applyModelOptions([
    { id: 'default' }, { id: 'custom' }, { id: 'disabled', reasoning: true },
    { id: 'supplied', reasoningEfforts: { low: 'low', xhigh: 'xhigh' } },
  ], { custom: { reasoningEfforts: { high: 'high' } }, disabled: { reasoningEfforts: { off: 'off' } } });
  assert.deepEqual(defaultModel.reasoningEfforts, { off: 'off', low: 'low', medium: 'medium', high: 'high' });
  assert.equal(defaultModel.thinkingLevelMap.off, null);
  assert.equal(defaultModel.thinkingLevelMap.xhigh, null);
  assert.deepEqual(customModel.reasoningEfforts, { high: 'high' });
  assert.equal(disabledModel.reasoning, false);
  assert.equal(disabledModel.thinkingLevelMap, undefined);
  assert.deepEqual(suppliedModel.reasoningEfforts, { low: 'low', xhigh: 'xhigh' });
});

test('mergeAvailableModels merges catalog and manual lists without mutation and keeps gateway priority', () => {
  assert.equal(MAX_MANUAL_MODELS, 100);
  const catalog = Object.freeze([
    Object.freeze({ id: 'gpt-4o', name: 'GPT-4o', contextWindow: 128000, maxTokens: 16384 }),
    Object.freeze({ id: 'deepseek-r1', name: 'DeepSeek R1' }),
  ]);
  const manual = Object.freeze([
    Object.freeze({ id: 'gpt-4o', addedAt: '2026-11-13T00:00:00.000Z' }),
    Object.freeze({ id: 'custom-model@v1', addedAt: '2026-11-13T00:01:00.000Z' }),
    Object.freeze({ id: 'custom-model@v1', addedAt: '2026-11-13T00:02:00.000Z' }),
  ]);

  const merged = mergeAvailableModels(catalog, manual);
  assert.deepEqual(merged, [
    { id: 'gpt-4o', name: 'GPT-4o', contextWindow: 128000, maxTokens: 16384, source: 'gateway', hasManualEntry: true },
    { id: 'deepseek-r1', name: 'DeepSeek R1', source: 'gateway' },
    { id: 'custom-model@v1', name: 'custom-model@v1', source: 'manual', addedAt: '2026-11-13T00:01:00.000Z' },
  ]);

  // Empty and undefined inputs are handled safely.
  assert.deepEqual(mergeAvailableModels(undefined, undefined), []);
  assert.deepEqual(mergeAvailableModels([], [{ id: 'only-manual' }]), [
    { id: 'only-manual', name: 'only-manual', source: 'manual' },
  ]);
  assert.deepEqual(mergeAvailableModels([{ id: 'gateway-only', hasManualEntry: true }], []), [
    { id: 'gateway-only', source: 'gateway' },
  ], '网关元数据不能伪造手动声明');

  // Ids the model-id contract rejects are dropped on both sides, not carried
  // into the enabled set or the adapter.
  const oversized = 'x'.repeat(201);
  const filtered = mergeAvailableModels(
    [{ id: '' }, { id: 42 }, { id: oversized }, { id: 'kept-gateway' }],
    [{ id: '' }, { id: null }, { id: oversized }, { id: 'kept-manual' }],
  );
  assert.deepEqual(filtered.map((item) => item.id), ['kept-gateway', 'kept-manual']);
});

test('validateModelOptions enforces MAX_USER_CONTEXT_WINDOW and supports custom system limits', () => {
  assert.equal(MAX_USER_CONTEXT_WINDOW, 256000);
  assert.deepEqual(validateModelOptions({}), { ok: true });
  assert.deepEqual(validateModelOptions({ 'm1': { contextWindow: '256K' } }), { ok: true });
  assert.deepEqual(validateModelOptions({ 'm1': { contextWindow: 256000 } }), { ok: true });
  assert.deepEqual(validateModelOptions({ 'm1': { contextWindow: '' } }), { ok: true });

  const tooLarge = validateModelOptions({ 'm1': { contextWindow: '1M' } });
  assert.equal(tooLarge.ok, false);
  assert.equal(tooLarge.reason, 'exceeds_max');
  assert.equal(tooLarge.maxContextWindow, 256000);
  assert.match(tooLarge.message, /256K/);

  const overByOne = validateModelOptions({ 'm1': { contextWindow: 256001 } });
  assert.equal(overByOne.ok, false);
  assert.equal(overByOne.reason, 'exceeds_max');

  const invalid = validateModelOptions({ 'm1': { contextWindow: 'abc' } });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.reason, 'invalid');

  // Raising the system limit allows higher values without changing UI logic.
  assert.deepEqual(validateModelOptions({ 'm1': { contextWindow: '1M' } }, { maxContextWindow: 1000000 }), { ok: true });
});

test('computeCompactionBudget matches DSH compaction-basic formula and exact thresholds', () => {
  assert.deepEqual(DEFAULT_COMPACTION_BUDGET, { headroomTokens: 32000, thresholdRatio: 0.8, retainRatio: 0.16 });

  const b32 = computeCompactionBudget(256000, 32000);
  assert.equal(b32.messageBudget, 224000);
  assert.equal(b32.pressureBudget, 192000);
  assert.equal(b32.threshold, 192000);
  assert.equal(b32.retainBudget, 35840);
  assert.equal(b32.solvable, true);
  assert.equal(b32.earlyCompaction, true);

  const b16 = computeCompactionBudget(256000, 16000);
  assert.equal(b16.threshold, 204800);
  assert.equal(b16.solvable, true);
  assert.equal(b16.earlyCompaction, false);

  const b128_64 = computeCompactionBudget(128000, 64000);
  assert.equal(b128_64.pressureBudget, 32000);
  assert.equal(b128_64.threshold, 32000);
  assert.equal(b128_64.retainBudget, 10240);
  assert.equal(b128_64.solvable, true);
  assert.equal(b128_64.earlyCompaction, true);

  assert.equal(computeCompactionBudget(64000, 32000).solvable, false);
  assert.equal(computeCompactionBudget(128000, 128000).solvable, false);
  assert.equal(computeCompactionBudget(70096, 32000).solvable, true);
  assert.equal(computeCompactionBudget(70095, 32000).solvable, false);
});

test('maxTokensIssue rejects non-integer, zero, negative, and non-numeric values', () => {
  assert.equal(maxTokensIssue(undefined), null);
  assert.equal(maxTokensIssue(''), null);
  assert.equal(maxTokensIssue('32K'), null);
  assert.equal(maxTokensIssue(16000), null);
  assert.equal(maxTokensIssue('abc'), 'invalid');
  assert.equal(maxTokensIssue('0'), 'invalid');
  assert.equal(maxTokensIssue('-8K'), 'invalid');
  assert.equal(maxTokensIssue(1.5), 'invalid');
  assert.equal(maxTokensIssue(Number.MAX_SAFE_INTEGER + 1), 'invalid');
});

test('restoreModelOption applies 3A minimal-loss fallback in priority order', () => {
  // Invalid single fields are dropped first while keeping valid companion fields
  assert.deepEqual(
    restoreModelOption({ contextWindow: '1M', maxTokens: '32K', name: 'keep' }),
    { contextWindow: '256K', maxTokens: '32K', name: 'keep' },
  );
  assert.deepEqual(
    restoreModelOption({ contextWindow: '128K', maxTokens: 'bad', name: 'keep' }),
    { contextWindow: '128K', name: 'keep' },
  );
  // Solvable early-compaction pair (128K/64K) is preserved intact
  assert.deepEqual(
    restoreModelOption({ contextWindow: '128K', maxTokens: '64K' }),
    { contextWindow: '128K', maxTokens: '64K' },
  );
  // Unsolvable pair clamps maxTokens to exact maxSolvableMaxTokens(128K) = 89904
  assert.deepEqual(
    restoreModelOption({ contextWindow: '128K', maxTokens: '128K' }, {
      model: { id: 'm1', gatewayContextWindow: 256000, gatewayMaxTokens: 32000 },
    }),
    { contextWindow: '128K', maxTokens: '89904' },
  );
  // When gateway maxTokens itself makes 64K unsolvable, contextWindow falls back and maxTokens clamps against base 256K
  assert.deepEqual(
    restoreModelOption({ contextWindow: '64K', maxTokens: '64K' }, {
      model: { id: 'm1', gatewayContextWindow: 256000, gatewayMaxTokens: 64000 },
    }),
    { contextWindow: '64K', maxTokens: '25904' },
  );
  // When contextWindow is too small for any positive maxTokens, fall back to model base safely
  assert.deepEqual(
    restoreModelOption({ contextWindow: '32K', maxTokens: '64K' }, {
      model: { id: 'm1', gatewayContextWindow: 256000, gatewayMaxTokens: 32000 },
    }),
    {},
  );
});

test('validateModelOptions validates maxTokens and compaction solvability only when user overrides capacity', () => {
  const models = [
    { id: 'gw-unsolvable', name: 'Small GW', gatewayContextWindow: 64000, gatewayMaxTokens: 64000 },
    { id: 'm-ok', name: 'Normal', gatewayContextWindow: 256000, gatewayMaxTokens: 32000 },
  ];
  // Pure gateway-declared unsolvable model with empty user override must not block saving
  assert.deepEqual(validateModelOptions({ 'gw-unsolvable': {} }, { models }), { ok: true });
  // Early-compaction solvable pair (128K/64K) is accepted
  assert.deepEqual(validateModelOptions({ 'm-ok': { contextWindow: '128K', maxTokens: '64K' } }, { models }), { ok: true });

  const badOut = validateModelOptions({ 'm-ok': { maxTokens: 'bad' } }, { models });
  assert.equal(badOut.ok, false);
  assert.equal(badOut.field, 'maxTokens');
  assert.equal(badOut.reason, 'invalid');

  const unsolvable = validateModelOptions({ 'm-ok': { contextWindow: '64K', maxTokens: '32K' } }, { models });
  assert.equal(unsolvable.ok, false);
  assert.equal(unsolvable.field, 'maxTokens');
  assert.equal(unsolvable.reason, 'compaction_budget');
  assert.match(unsolvable.message, /不满足压缩预算/);
});

test('contextWindowIssue rejects non-integer, zero, and negative raw numbers symmetrically with maxTokensIssue', () => {
  const res = validateModelOptions({ m1: { contextWindow: 1.5 } });
  assert.equal(res.ok, false);
  assert.equal(res.field, 'contextWindow');
  assert.equal(res.reason, 'invalid');
  assert.equal(validateModelOptions({ m1: { contextWindow: 0 } }).ok, false);
  assert.equal(validateModelOptions({ m1: { contextWindow: -100 } }).ok, false);
  assert.equal(validateModelOptions({ m1: { contextWindow: '128.5K' } }).ok, true);
});

test('restoreModelOption defers single-override compaction checks when gateway catalogue is unknown', () => {
  assert.deepEqual(
    restoreModelOption({ maxTokens: '256K' }, { deferCompaction: true }),
    { maxTokens: '256K' },
  );
  // Explicit (W, O) pairs are still checked and clamped immediately without needing gateway metadata
  assert.deepEqual(
    restoreModelOption({ contextWindow: '128K', maxTokens: '128K' }, { deferCompaction: true }),
    { contextWindow: '128K', maxTokens: '89904' },
  );
  assert.deepEqual(
    restoreModelOption({ contextWindow: '64K', maxTokens: '32K' }, { deferCompaction: true }),
    { contextWindow: '64K', maxTokens: '25904' },
  );
});

test('maxSolvableMaxTokens computes exact largest solvable output budget', () => {
  assert.equal(maxSolvableMaxTokens(256000), 217904);
  assert.equal(maxSolvableMaxTokens(128000), 89904);
  assert.equal(maxSolvableMaxTokens(64000), 25904);
  assert.equal(maxSolvableMaxTokens(38097), 1);
  assert.equal(maxSolvableMaxTokens(38096), null);
  assert.equal(maxSolvableMaxTokens(0), null);
  assert.equal(computeCompactionBudget(128000, 89904).solvable, true);
  assert.equal(computeCompactionBudget(128000, 89905).solvable, false);
});

test('validateModelOptions defers single-override compaction check for models absent from catalogue', () => {
  const models = [{ id: 'visible', gatewayContextWindow: 256000, gatewayMaxTokens: 32000 }];
  // big-1m is temporarily absent from models: single-field maxTokens override must not block saving visible models
  assert.deepEqual(
    validateModelOptions({ 'big-1m': { maxTokens: '256K' }, visible: { name: 'Visible' } }, { models }),
    { ok: true },
  );
  // Explicit (W, O) pair on an absent model is still validated immediately
  const badPair = validateModelOptions({ 'big-1m': { contextWindow: '64K', maxTokens: '32K' } }, { models });
  assert.equal(badPair.ok, false);
  assert.equal(badPair.reason, 'compaction_budget');
  // Visible model in catalogue is still validated against its gateway capacity
  const badVisible = validateModelOptions({ visible: { maxTokens: '256K' } }, { models });
  assert.equal(badVisible.ok, false);
  assert.equal(badVisible.reason, 'compaction_budget');
});

test('DEFAULT_COMPACTION_BUDGET.headroomTokens stays aligned with heluo-compaction-defaults in enterprise bundle', async () => {
  const { existsSync, readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const patchPath = fileURLToPath(new URL('../../forge-enterprise-bundle/cordis.patch.yml', import.meta.url));
  if (!existsSync(patchPath)) return;
  const content = readFileSync(patchPath, 'utf8');
  const match = content.match(/heluo-compaction-defaults[\s\S]*?headroomTokens:\s*(\d+)/u);
  assert.ok(match, 'expected headroomTokens in heluo-compaction-defaults');
  assert.equal(Number(match[1]), DEFAULT_COMPACTION_BUDGET.headroomTokens);
  const clientPath = fileURLToPath(new URL('../client.js', import.meta.url));
  const clientContent = readFileSync(clientPath, 'utf8');
  const clientMatch = clientContent.match(/const DEFAULT_COMPACTION_BUDGET = \{\s*headroomTokens:\s*(\d+),\s*thresholdRatio:\s*([\d.]+),\s*retainRatio:\s*([\d.]+)\s*\};/u);
  assert.ok(clientMatch, 'expected DEFAULT_COMPACTION_BUDGET literal in client.js');
  assert.equal(Number(clientMatch[1]), DEFAULT_COMPACTION_BUDGET.headroomTokens);
  assert.equal(Number(clientMatch[2]), DEFAULT_COMPACTION_BUDGET.thresholdRatio);
  assert.equal(Number(clientMatch[3]), DEFAULT_COMPACTION_BUDGET.retainRatio);
});

test('bare decimal strings without K/M suffix are rejected symmetrically with non-integer numbers', () => {
  assert.equal(parseCapacity('1.5'), undefined);
  assert.equal(validateModelOptions({ m1: { contextWindow: '1.5' } }).ok, false);
  assert.equal(validateModelOptions({ m1: { maxTokens: '32.5' } }).ok, false);
  assert.equal(validateModelOptions({ m1: { contextWindow: '128.5K', maxTokens: '16.5K' } }).ok, true);
  // Floating-point headroomTokens uses floored threshold for earlyCompaction
  const b = computeCompactionBudget(100000, 10000, { headroomTokens: 10000.5, thresholdRatio: 0.8, retainRatio: 0.16 });
  assert.equal(b.threshold, 79999);
  assert.equal(b.earlyCompaction, true);
});

test('parseCapacity rejects sub-0.5 rounded zero and unsafe integers; maxSolvableMaxTokens handles MAX_SAFE_INTEGER and non-monotonic retainRatio > thresholdRatio', () => {
  assert.equal(parseCapacity('0.0001K'), undefined);
  assert.equal(parseCapacity(0.4), undefined);
  assert.equal(parseCapacity('99999999999999999999'), undefined);
  assert.equal(parseCapacity(Number.MAX_SAFE_INTEGER + 1), undefined);
  // Exact boundary checks and no overflow hang at MAX_SAFE_INTEGER
  assert.equal(maxSolvableMaxTokens(38096), null);
  assert.equal(maxSolvableMaxTokens(38097), 1);
  assert.equal(maxSolvableMaxTokens(128000), 89904);
  assert.equal(maxSolvableMaxTokens(256000), 217904);
  const large = maxSolvableMaxTokens(Number.MAX_SAFE_INTEGER);
  assert.equal(Number.isSafeInteger(large) && large > 0, true);
  // Non-monotonic ratio-capped regime (retainRatio > thresholdRatio)
  const nonMono = maxSolvableMaxTokens(1000000, { headroomTokens: 32000, thresholdRatio: 0.8, retainRatio: 0.85 });
  assert.equal(nonMono, 786666);
  // Undeclared gatewayContextWindow: null must respect lowered maxContextWindow during validation
  const lowered = validateModelOptions(
    { plain: { maxTokens: '100K' } },
    {
      maxContextWindow: 128000,
      models: [{ id: 'plain', gatewayContextWindow: null, gatewayMaxTokens: null, contextWindow: 128000, maxTokens: 32000 }],
    },
  );
  assert.equal(lowered.ok, false);
  assert.equal(lowered.reason, 'compaction_budget');
});
