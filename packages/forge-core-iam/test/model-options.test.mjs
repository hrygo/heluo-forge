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
  MIN_CONTEXT_WINDOW,
  DEFAULT_MAX_TOKENS,
  DEFAULT_COMPACTION_BUDGET,
  minContextWindowFor,
  computeCompactionBudget,
  defaultMaxTokensForContext,
  maxTokensIssue,
  restoreModelOption,
  isRestoredModelSolvable,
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
  assert.equal(buildThinkingLevelMap({ off: 'off' }), undefined);

  const map = buildThinkingLevelMap({ low: 'low', high: 'high' });
  assert.ok(map);
  assert.equal(map.low, 'low');
  assert.equal(map.high, 'high');
  assert.equal(map.off, null);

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
      maxTokens: '128K',
      inputModalities: ['text', 'image'],
      reasoningEfforts: { low: 'low', medium: 'medium', high: 'high' },
    },
    'model-c': {},
  };

  const overlaid = applyModelOptions(raw, options);
  assert.equal(overlaid.length, 3);

  assert.equal(overlaid[0].name, 'Custom A');
  assert.equal(overlaid[0].contextWindow, 128000);
  assert.equal(overlaid[0].maxTokens, 128000);
  assert.equal('hasCustomMaxTokens' in overlaid[0], false);
  assert.deepEqual(overlaid[0].inputModalities, ['text', 'image']);
  assert.equal(overlaid[0].reasoning, true);
  assert.ok(overlaid[0].thinkingLevelMap);
  assert.equal(overlaid[0].thinkingLevelMap.low, 'low');
  assert.equal(overlaid[0].thinkingLevelMap.off, null);

  assert.equal(overlaid[1].name, 'Raw B');
  assert.equal(overlaid[1].contextWindow, 65536);
  assert.equal(overlaid[1].maxTokens, 8192);
  assert.equal('hasCustomMaxTokens' in overlaid[1], false);
  assert.deepEqual(overlaid[1].inputModalities, ['text']);
  assert.equal(overlaid[1].reasoning, true);

  assert.equal(overlaid[2].contextWindow, 256000);
  assert.equal(overlaid[2].maxTokens, 32000);
  assert.equal(formatCapacity(overlaid[2].contextWindow), '256K');
  assert.equal(formatCapacity(overlaid[2].maxTokens), '32K');
});

test('applyModelOptions caps undeclared capacities to the configured maxContextWindow', () => {
  const raw = [{ id: 'manual' }];
  const [capped] = applyModelOptions(raw, {}, 128000);
  assert.equal(capped.contextWindow, 128000);
  assert.equal(capped.maxTokens, 32000);

  const [tiny] = applyModelOptions(raw, {}, 16000);
  assert.equal(tiny.contextWindow, 16000);
  assert.equal(tiny.maxTokens, 15999);

  const [standard] = applyModelOptions(raw, {});
  assert.equal(standard.contextWindow, 256000);
  assert.equal(standard.maxTokens, 32000);
});

test('buildReasoningEffortRange and getReasoningEffortBounds support lower and upper bound selection', () => {
  assert.deepEqual(REASONING_EFFORT_LEVELS, ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.equal(buildReasoningEffortRange('off', 'off'), undefined);
  assert.equal(buildReasoningEffortRange('', ''), undefined);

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

  assert.deepEqual(mergeAvailableModels(undefined, undefined), []);
  assert.deepEqual(mergeAvailableModels([], [{ id: 'only-manual' }]), [
    { id: 'only-manual', name: 'only-manual', source: 'manual' },
  ]);
  assert.deepEqual(mergeAvailableModels([{ id: 'gateway-only', hasManualEntry: true }], []), [
    { id: 'gateway-only', source: 'gateway' },
  ], '网关元数据不能伪造手动声明');

  const oversized = 'x'.repeat(201);
  const filtered = mergeAvailableModels(
    [{ id: '' }, { id: 42 }, { id: oversized }, { id: 'kept-gateway' }],
    [{ id: '' }, { id: null }, { id: oversized }, { id: 'kept-manual' }],
  );
  assert.deepEqual(filtered.map((item) => item.id), ['kept-gateway', 'kept-manual']);
});

test('validateModelOptions enforces MIN_CONTEXT_WINDOW (32769) and MAX_USER_CONTEXT_WINDOW (256K)', () => {
  assert.equal(MIN_CONTEXT_WINDOW, 32769);
  assert.equal(MAX_USER_CONTEXT_WINDOW, 256000);
  assert.equal(minContextWindowFor(), 32769);
  assert.deepEqual(validateModelOptions({}), { ok: true });
  assert.deepEqual(validateModelOptions({ m1: { contextWindow: '256K' } }), { ok: true });
  assert.deepEqual(validateModelOptions({ m1: { contextWindow: 256000 } }), { ok: true });
  assert.deepEqual(validateModelOptions({ m1: { contextWindow: 32769 } }), { ok: true });
  assert.deepEqual(validateModelOptions({ m1: { contextWindow: '' } }), { ok: true });

  const belowMin = validateModelOptions({ m1: { contextWindow: 32768 } });
  assert.equal(belowMin.ok, false);
  assert.equal(belowMin.field, 'contextWindow');
  assert.equal(belowMin.reason, 'below_min');
  assert.equal(belowMin.minContextWindow, 32769);
  assert.match(belowMin.message, /32769/);

  const belowMinPreset = validateModelOptions({ m1: { contextWindow: '32K' } });
  assert.equal(belowMinPreset.ok, false);
  assert.equal(belowMinPreset.reason, 'below_min');

  const tooLarge = validateModelOptions({ m1: { contextWindow: '1M' } });
  assert.equal(tooLarge.ok, false);
  assert.equal(tooLarge.reason, 'exceeds_max');
  assert.equal(tooLarge.maxContextWindow, 256000);
  assert.match(tooLarge.message, /256K/);

  const overByOne = validateModelOptions({ m1: { contextWindow: 256001 } });
  assert.equal(overByOne.ok, false);
  assert.equal(overByOne.reason, 'exceeds_max');

  const invalid = validateModelOptions({ m1: { contextWindow: 'abc' } });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.reason, 'invalid');

  assert.deepEqual(validateModelOptions({ m1: { contextWindow: '1M' } }, { maxContextWindow: 1000000 }), { ok: true });
});

test('computeCompactionBudget matches DSH 0.4 compaction-basic formula and decoupled maxTokens semantics', () => {
  assert.deepEqual(DEFAULT_COMPACTION_BUDGET, {
    headroomTokens: 32768,
    thresholdRatio: 0.9,
    retainTail: false,
    quoteRatio: 0.16,
    quoteTokens: 32768,
    summaryMaxTokens: 12000,
    minSummaryTokens: 12000,
  });

  // 256K context: min(230400, 223232) = 223232; room = 32768; summaryCap = min(12000, 24576) = 12000
  const b256 = computeCompactionBudget(256000, 32000);
  assert.equal(b256.thresholdTokens, 223232);
  assert.equal(b256.roomTokens, 32768);
  assert.equal(b256.summaryCapTokens, 12000);
  assert.equal(b256.quoteTokens, 32768);
  assert.equal(b256.retainTail, false);
  assert.equal(b256.solvable, true);

  // Model output maxTokens (O) no longer shrinks threshold or breaks solvability in 0.4
  const b128_128 = computeCompactionBudget(128000, 128000);
  assert.equal(b128_128.thresholdTokens, 95232);
  assert.equal(b128_128.roomTokens, 32768);
  assert.equal(b128_128.summaryCapTokens, 12000);
  assert.equal(b128_128.solvable, true);

  assert.equal(computeCompactionBudget(64000, 64000).solvable, true);
  assert.equal(computeCompactionBudget(32769, 32000).solvable, true);
  assert.equal(computeCompactionBudget(32768, 32000).solvable, false);
  assert.equal(computeCompactionBudget(16384, 4096).solvable, false);

  // defaultMaxTokensForContext does not clamp to 89904
  assert.equal(defaultMaxTokensForContext(256000), 32000);
  assert.equal(defaultMaxTokensForContext(128000), 32000);
  assert.equal(defaultMaxTokensForContext(16000), 15999);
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

test('restoreModelOption preserves large maxTokens, clamps above-max contextWindow, and drops sub-32769 contextWindow overrides', () => {
  assert.deepEqual(
    restoreModelOption({ contextWindow: '1M', maxTokens: '32K', name: 'keep' }),
    { contextWindow: '256K', maxTokens: '32K', name: 'keep' },
  );
  assert.deepEqual(
    restoreModelOption({ contextWindow: '128K', maxTokens: 'bad', name: 'keep' }),
    { contextWindow: '128K', name: 'keep' },
  );
  // 128K/128K and 64K/64K are fully solvable in 0.4 without clamping to 89904/25904
  assert.deepEqual(
    restoreModelOption({ contextWindow: '128K', maxTokens: '128K' }, {
      model: { id: 'm1', gatewayContextWindow: 256000, gatewayMaxTokens: 32000 },
    }),
    { contextWindow: '128K', maxTokens: '128K' },
  );
  assert.deepEqual(
    restoreModelOption({ contextWindow: '64K', maxTokens: '64K' }, {
      model: { id: 'm1', gatewayContextWindow: 256000, gatewayMaxTokens: 64000 },
    }),
    { contextWindow: '64K', maxTokens: '64K' },
  );
  // Sub-32769 contextWindow override is dropped while preserving valid maxTokens
  assert.deepEqual(
    restoreModelOption({ contextWindow: '32K', maxTokens: '64K' }, {
      model: { id: 'm1', gatewayContextWindow: 256000, gatewayMaxTokens: 32000 },
    }),
    { maxTokens: '64K' },
  );

  // isRestoredModelSolvable flags catalog models whose base contextWindow is < 32769 without a valid override
  assert.equal(isRestoredModelSolvable({}, { model: { id: 'tiny', gatewayContextWindow: 16384 } }), false);
  assert.equal(isRestoredModelSolvable({ contextWindow: '64K' }, { model: { id: 'tiny', gatewayContextWindow: 16384 } }), true);
  assert.equal(isRestoredModelSolvable({}, { model: { id: 'ok', gatewayContextWindow: 128000 } }), true);
});

test('validateModelOptions blocks saving unsolvable < 32769 models and accepts any positive maxTokens on solvable models', () => {
  const models = [
    { id: 'gw-small', name: 'Small GW', gatewayContextWindow: 16384, gatewayMaxTokens: 4096 },
    { id: 'm-ok', name: 'Normal', gatewayContextWindow: 128000, gatewayMaxTokens: 32000 },
  ];
  // Unsolvable catalog model (< 32769) cannot be kept enabled without a >= 32769 contextWindow override
  const smallErr = validateModelOptions({ 'gw-small': {} }, { models });
  assert.equal(smallErr.ok, false);
  assert.equal(smallErr.field, 'contextWindow');
  assert.equal(smallErr.reason, 'compaction_budget');

  // Explicit >= 32769 override makes it valid
  assert.deepEqual(validateModelOptions({ 'gw-small': { contextWindow: '64K' } }, { models }), { ok: true });

  // High maxTokens (100K, 128K, 256K) on a 128K model is accepted in 0.4
  assert.deepEqual(validateModelOptions({ 'm-ok': { maxTokens: '100K' } }, { models }), { ok: true });
  assert.deepEqual(validateModelOptions({ 'm-ok': { contextWindow: '128K', maxTokens: '128K' } }, { models }), { ok: true });

  const badOut = validateModelOptions({ 'm-ok': { maxTokens: 'bad' } }, { models });
  assert.equal(badOut.ok, false);
  assert.equal(badOut.field, 'maxTokens');
  assert.equal(badOut.reason, 'invalid');
});

test('contextWindowIssue rejects non-integer, zero, negative, and sub-32769 numbers', () => {
  const res = validateModelOptions({ m1: { contextWindow: 1.5 } });
  assert.equal(res.ok, false);
  assert.equal(res.field, 'contextWindow');
  assert.equal(res.reason, 'invalid');
  assert.equal(validateModelOptions({ m1: { contextWindow: 0 } }).ok, false);
  assert.equal(validateModelOptions({ m1: { contextWindow: -100 } }).ok, false);
  assert.equal(validateModelOptions({ m1: { contextWindow: 32768 } }).reason, 'below_min');
  assert.equal(validateModelOptions({ m1: { contextWindow: '128.5K' } }).ok, true);
});

test('DEFAULT_COMPACTION_BUDGET stays aligned with heluo-compaction-defaults and client.js', async () => {
  const { existsSync, readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const patchPath = fileURLToPath(new URL('../../forge-enterprise-bundle/cordis.patch.yml', import.meta.url));
  if (existsSync(patchPath)) {
    const content = readFileSync(patchPath, 'utf8');
    const maxTokensMatch = content.match(/heluo-compaction-defaults[\s\S]*?maxTokens:\s*(\d+)/u);
    assert.ok(maxTokensMatch, 'expected maxTokens in heluo-compaction-defaults');
    assert.equal(Number(maxTokensMatch[1]), DEFAULT_COMPACTION_BUDGET.summaryMaxTokens);
    assert.doesNotMatch(content, /heluo-compaction-defaults[\s\S]*?headroomTokens:/u);
    assert.doesNotMatch(content, /heluo-compaction-defaults[\s\S]*?minSummaryTokens:/u);
  }
  const clientPath = fileURLToPath(new URL('../client.js', import.meta.url));
  const clientContent = readFileSync(clientPath, 'utf8');
  assert.match(clientContent, /headroomTokens:\s*32768/u);
  assert.match(clientContent, /thresholdRatio:\s*0\.9/u);
  assert.match(clientContent, /summaryMaxTokens:\s*12000/u);
  assert.match(clientContent, /minSummaryTokens:\s*12000/u);
  assert.doesNotMatch(clientContent, /retainRatio/u);
  assert.doesNotMatch(clientContent, /maxSolvableMaxTokens/u);
});

test('bare decimal strings without K/M suffix and unsafe integers are rejected', () => {
  assert.equal(parseCapacity('1.5'), undefined);
  assert.equal(parseCapacity('0.0001K'), undefined);
  assert.equal(parseCapacity(0.4), undefined);
  assert.equal(parseCapacity('99999999999999999999'), undefined);
  assert.equal(parseCapacity(Number.MAX_SAFE_INTEGER + 1), undefined);
  assert.equal(validateModelOptions({ m1: { contextWindow: '1.5' } }).ok, false);
  assert.equal(validateModelOptions({ m1: { maxTokens: '32.5' } }).ok, false);
  assert.equal(validateModelOptions({ m1: { contextWindow: '128.5K', maxTokens: '16.5K' } }).ok, true);
});
