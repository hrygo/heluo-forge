import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  computeParamUniqueness,
  computeToolMetrics,
  estimateWeightedV1Tokens,
  findDynamicStringViolations,
  stableStringify,
} from '../scripts/lib/resident-context-meter.mjs';
import { evaluatePolicy, parseRfc3339WithTz, validateBudgetConfig } from '../scripts/lib/resident-context-policy.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const GATE_SCRIPT = join(REPO_ROOT, 'scripts', 'check-resident-context.mjs');
const DEADLINE = '2027-01-10T23:59:59+08:00';
const DEADLINE_MS = Date.parse(DEADLINE);

function baseEnforcedConfig(overrides = {}) {
  return {
    schemaVersion: 1,
    mode: 'enforced',
    estimatorVersion: 'weighted-v1',
    deadline: DEADLINE,
    pendingMigrationPackages: [],
    bucketRatios: { tools: 0.85, skills: 0.15 },
    profiles: {
      office: { maxTokens: 1000, repoStaticSkillsMaxTokens: 100, fetchedUpstreamSkillsMaxTokens: 50 },
      dev: { maxTokens: 1000, repoStaticSkillsMaxTokens: 100, fetchedUpstreamSkillsMaxTokens: 50 },
    },
    packageBudgets: { 'pkg-a': 400, 'pkg-b': 400 },
    maxSingleToolTokens: 200,
    maxSingleSkillTokens: 200,
    coldSkillBodySoftWarnTokens: 4000,
    paramUniquenessWarnThreshold: 0.6,
    ...overrides,
  };
}

function runGate(args, { cwd = REPO_ROOT, env = {}, input } = {}) {
  const childEnv = { ...process.env };
  delete childEnv.CI;
  delete childEnv.GITHUB_EVENT_NAME;
  return spawnSync(process.execPath, [GATE_SCRIPT, ...args], {
    cwd,
    env: { ...childEnv, ...env },
    input,
    encoding: 'utf8',
  });
}

test('stableStringify sorts keys deterministically, drops object undefined, normalizes -0, and rejects NaN/Infinity/array undefined', () => {
  assert.equal(stableStringify({ b: 1, a: undefined, c: -0 }), '{"b":1,"c":0}');
  assert.throws(() => stableStringify([1, undefined]), /undefined array element/);
  assert.throws(() => stableStringify({ x: Number.NaN }), /non-finite/);
  assert.throws(() => stableStringify(Number.POSITIVE_INFINITY), /non-finite/);
});

test('weighted-v1 counts Unicode code points without doubling surrogate pairs', () => {
  // ASCII: 7 chars / 3.5 = 2
  assert.equal(estimateWeightedV1Tokens('abcdefg'), 2);
  // 1 emoji (surrogate pair in UTF-16) = 1 non-ASCII code point => ceil(1.2) = 2
  assert.equal(estimateWeightedV1Tokens('😀'), 2);
  // Mixed: 1 ASCII + 1 CJK => ceil(1/3.5 + 1.2) = ceil(1.4857) = 2
  assert.equal(estimateWeightedV1Tokens('a中'), 2);
});

test('computeParamUniqueness handles allowlist-only zero denominator without NaN', () => {
  const res = computeParamUniqueness([
    { parameters: { properties: { id: {}, query: {}, limit: {} } } },
  ]);
  assert.equal(res.na, true);
  assert.equal(res.ratio, 1.0);
  assert.ok(Number.isFinite(res.ratio));
});

test('computeToolMetrics rejects illegal resident:conditional combination', () => {
  assert.throws(
    () => computeToolMetrics({
      name: 'bad_tool',
      loadingTier: 'resident',
      registrationMode: 'conditional',
      description: 'desc',
      parameters: { type: 'object', properties: {} },
    }),
    (err) => err.exitCode === 1 && /Illegal loadingTier\/registrationMode/.test(err.message),
  );
});

test('findDynamicStringViolations flags timestamps, UUIDs, personal paths, and template placeholders', () => {
  assert.ok(findDynamicStringViolations('at 2026-12-26T15:00:00+08:00', 't').length === 1);
  assert.ok(findDynamicStringViolations('id 550e8400-e29b-41d4-a716-446655440000', 't').length === 1);
  assert.ok(findDynamicStringViolations('path ' + '/' + 'Users/alice/file', 't').length === 1);
  assert.ok(findDynamicStringViolations('val ${TOKEN}', 't').length === 1);
  assert.equal(findDynamicStringViolations('plain static description', 't').length, 0);
});

test('parseRfc3339WithTz rejects timestamps without timezone offset', () => {
  assert.throws(
    () => parseRfc3339WithTz('2027-01-10T23:59:59', '--now'),
    (err) => err.exitCode === 2,
  );
});

test('validateBudgetConfig enforces bucketRatios in (0, 1), positive ceilings, and post-deadline empty pending list', () => {
  assert.ok(validateBudgetConfig(baseEnforcedConfig({ bucketRatios: { tools: -0.2, skills: 1.2 } }), DEADLINE_MS).length > 0);
  assert.ok(validateBudgetConfig(baseEnforcedConfig({ bucketRatios: { tools: 0.8, skills: 0.1 } }), DEADLINE_MS).length > 0);
  assert.ok(validateBudgetConfig(baseEnforcedConfig({ packageBudgets: { 'pkg-a': null, 'pkg-b': 400 } }), DEADLINE_MS).length > 0);
  assert.ok(validateBudgetConfig(baseEnforcedConfig({ packageBudgets: { 'pkg-a': 0, 'pkg-b': 400 } }), DEADLINE_MS).length > 0);
  // During window (now <= deadline), pendingMigrationPackages may be non-empty even in enforced mode
  assert.equal(
    validateBudgetConfig(baseEnforcedConfig({ pendingMigrationPackages: ['pkg-c'] }), DEADLINE_MS).length,
    0,
  );
  // After deadline (now > deadline), non-empty pendingMigrationPackages is a config error
  assert.ok(
    validateBudgetConfig(baseEnforcedConfig({ pendingMigrationPackages: ['pkg-c'] }), DEADLINE_MS + 1000).length > 0,
  );
});

test('evaluatePolicy enforces closed interval now <= deadline, monotonic shrink, and per-profile Matched-Set Delta', () => {
  const baseline = {
    pendingMigrationPackages: ['pkg-office-only', 'pkg-other'],
    toolPackages: { 'pkg-a': { totalTokens: 100, items: [] } },
    skillBundles: {},
    profiles: {
      office: { toolsTokens: 100, repoStaticSkillsTokens: 50, staticTotalTokens: 150 },
      dev: { toolsTokens: 100, repoStaticSkillsTokens: 50, staticTotalTokens: 150 },
    },
  };
  const enabledPackagesByProfile = {
    office: new Set(['pkg-a', 'pkg-office-only']),
    dev: new Set(['pkg-a']),
  };

  // Valid migration PR: pkg-a compressed 100->90, pkg-office-only migrated (+60 office, +0 dev)
  const validCurr = {
    toolPackages: {
      'pkg-a': { totalTokens: 90, items: [] },
      'pkg-office-only': { totalTokens: 60, items: [] },
    },
    skillBundles: {},
    profiles: {
      office: { toolsTokens: 150, repoStaticSkillsTokens: 50, staticTotalTokens: 200 },
      dev: { toolsTokens: 90, repoStaticSkillsTokens: 50, staticTotalTokens: 140 },
    },
  };
  const migrationConfig = (overrides = {}) => baseEnforcedConfig({
    packageBudgets: { 'pkg-a': 400, 'pkg-b': 400, 'pkg-office-only': 400 },
    pendingMigrationPackages: ['pkg-other'],
    ...overrides,
  });
  const ok = evaluatePolicy({
    config: migrationConfig(),
    baseline,
    current: validCurr,
    nowMs: DEADLINE_MS,
    enabledPackagesByProfile,
  });
  assert.equal(ok.frozen, false);
  assert.equal(ok.exitCode, 0);

  // Cross-profile inflation: office-only package migration inflates dev profile
  const crossProfileCurr = {
    ...validCurr,
    profiles: {
      ...validCurr.profiles,
      dev: { toolsTokens: 150, repoStaticSkillsTokens: 50, staticTotalTokens: 200 },
    },
  };
  const badCross = evaluatePolicy({
    config: migrationConfig(),
    baseline,
    current: crossProfileCurr,
    nowMs: DEADLINE_MS,
    enabledPackagesByProfile,
  });
  assert.equal(badCross.exitCode, 1);
  assert.ok(badCross.policyViolations.some((v) => v.includes('profiles.dev.staticTotalTokens')));

  // Re-inserting a package into pendingMigrationPackages fails with exitCode 1
  const badPending = evaluatePolicy({
    config: migrationConfig({ pendingMigrationPackages: ['pkg-other', 'pkg-new'] }),
    baseline,
    current: validCurr,
    nowMs: DEADLINE_MS,
    enabledPackagesByProfile,
  });
  assert.equal(badPending.exitCode, 1);
  assert.ok(badPending.policyViolations.some((v) => v.includes('monotonically')));

  // Exact deadline + 1s switches frozen=true and rejects non-empty pending list with exitCode 2
  const frozenErr = evaluatePolicy({
    config: migrationConfig(),
    baseline,
    current: validCurr,
    nowMs: DEADLINE_MS + 1000,
    enabledPackagesByProfile,
  });
  assert.equal(frozenErr.frozen, true);
  assert.equal(frozenErr.exitCode, 2);
});

test('CLI rejects bypass flags, CI=true with --pkg, and missing timezone on --now with exitCode 2', () => {
  for (const badFlag of ['--waive', '--skip', '--force']) {
    const res = runGate([badFlag]);
    assert.equal(res.status, 2, `expected exit 2 for ${badFlag}`);
  }
  assert.equal(runGate(['--pkg', 'forge-plugin-gitee'], { env: { CI: 'true' } }).status, 2);
  assert.equal(runGate(['--now', '2026-12-26T15:00:00']).status, 2);
});

test('CLI produces deterministic JSON across TZ=UTC and different cwd', () => {
  const otherCwd = mkdtempSync(join(tmpdir(), 'rc-cwd-'));
  try {
    const r1 = runGate(['--json', '--now', '2026-12-26T15:00:00+08:00'], {
      cwd: REPO_ROOT,
      env: { TZ: 'Asia/Shanghai' },
    });
    const r2 = runGate(['--json', '--now', '2026-12-26T15:00:00+08:00'], {
      cwd: otherCwd,
      env: { TZ: 'UTC' },
    });
    assert.equal(r1.status, 0, r1.stderr);
    assert.equal(r2.status, 0, r2.stderr);
    assert.deepEqual(JSON.parse(r1.stdout), JSON.parse(r2.stdout));
  } finally {
    rmSync(otherCwd, { recursive: true, force: true });
  }
});

test('CLI --post-fetch fails closed when an upstream bundle matches 0 SKILL.md files and accepts root-skill/skills-subdir layouts', () => {
  const root = mkdtempSync(join(tmpdir(), 'rc-post-fetch-'));
  try {
    mkdirSync(join(root, 'config'), { recursive: true });
    mkdirSync(join(root, 'deploy'), { recursive: true });
    mkdirSync(join(root, 'egm', 'skills', 'demo'), { recursive: true });
    mkdirSync(join(root, 'ppt'), { recursive: true });
    mkdirSync(join(root, 'empty-ppt'), { recursive: true });
    writeFileSync(join(root, 'deploy', 'build.json'), JSON.stringify({
      build: { desktopExtensions: 'forge-plugin-egm, forge-plugin-ppt-report', extensionZones: {}, disabledExtensions: '' },
    }));
    writeFileSync(join(root, 'config', 'resident-context-budget.json'), JSON.stringify(baseEnforcedConfig()));
    writeFileSync(join(root, 'config', 'resident-context.baseline.json'), JSON.stringify({
      schemaVersion: 1,
      pendingMigrationPackages: [],
      toolPackages: {},
      skillBundles: {},
      profiles: {
        office: { toolsTokens: 0, repoStaticSkillsTokens: 0, staticTotalTokens: 0 },
        dev: { toolsTokens: 0, repoStaticSkillsTokens: 0, staticTotalTokens: 0 },
      },
    }));
    writeFileSync(join(root, 'egm', 'skills', 'demo', 'SKILL.md'), '---\nname: demo\ndescription: Demo upstream skill.\n---\n\n# Demo\n');
    writeFileSync(join(root, 'ppt', 'SKILL.md'), '---\nname: ppt-demo\ndescription: PPT root skill.\n---\n\n# PPT\n');

    const okPayload = JSON.stringify({
      root,
      now: '2026-12-26T15:00:00+08:00',
      fetchedSkillDirs: [
        { bundle: 'forge-plugin-egm', dir: join(root, 'egm'), layout: 'skills-subdir' },
        { bundle: 'forge-plugin-ppt-report', dir: join(root, 'ppt'), layout: 'root-skill' },
      ],
    });
    const okRes = runGate(['--post-fetch', '--json'], { input: okPayload });
    assert.equal(okRes.status, 0, okRes.stderr || okRes.stdout);

    const emptyPayload = JSON.stringify({
      root,
      now: '2026-12-26T15:00:00+08:00',
      fetchedSkillDirs: [
        { bundle: 'forge-plugin-ppt-report', dir: join(root, 'empty-ppt'), layout: 'root-skill' },
      ],
    });
    const failRes = runGate(['--post-fetch', '--json'], { input: emptyPayload });
    assert.equal(failRes.status, 1, failRes.stdout);
    assert.ok(JSON.parse(failRes.stdout).violations.some((v) => v.includes('matched 0 SKILL.md')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('AC-NEG-07: parseFrontmatter fails closed on missing frontmatter or unclosed delimiter', async () => {
  const { parseFrontmatter } = await import('../scripts/check-skills.mjs');
  const missing = parseFrontmatter('# No frontmatter here\n');
  assert.ok(missing.error);
  const unclosed = parseFrontmatter('---\nname: broken\ndescription: oops\n');
  assert.ok(unclosed.error);
});

test('AC-NEG-11: CLI fails closed with exitCode 2 when --base-ref is unresolvable', () => {
  const badRef = runGate(['--base-ref', 'refs/heads/definitely-does-not-exist-finops']);
  assert.equal(badRef.status, 2);
});

test('AC-NEG-12: gate scripts import only Node built-ins and relative local modules (zero external deps)', () => {
  const files = [
    join(REPO_ROOT, 'scripts', 'check-resident-context.mjs'),
    join(REPO_ROOT, 'scripts', 'lib', 'resident-context-meter.mjs'),
    join(REPO_ROOT, 'scripts', 'lib', 'resident-context-policy.mjs'),
  ];
  const importRe = /^\s*import\s+(?:[^'"]+\s+from\s+)?['"]([^'"]+)['"]/gmu;
  for (const file of files) {
    const src = readFileSync(file, 'utf8');
    for (const match of src.matchAll(importRe)) {
      const spec = match[1];
      assert.ok(
        spec.startsWith('node:') || spec.startsWith('./') || spec.startsWith('../'),
        `disallowed external import in ${file}: ${spec}`,
      );
    }
  }
});

test('CI shallow checkout without origin/main falls back to local baseline when --base-ref is omitted', () => {
  const shallow = mkdtempSync(join(tmpdir(), 'finops-shallow-'));
  try {
    const clone = spawnSync('git', ['clone', '--depth=1', `file://${REPO_ROOT}`, shallow], { encoding: 'utf8' });
    assert.equal(clone.status, 0, clone.stderr);
    const detach = spawnSync('git', ['-C', shallow, 'checkout', '--detach', 'HEAD'], { encoding: 'utf8' });
    assert.equal(detach.status, 0, detach.stderr);
    const rmRemote = spawnSync('git', ['-C', shallow, 'remote', 'remove', 'origin'], { encoding: 'utf8' });
    writeFileSync(join(shallow, 'scripts', 'check-resident-context.mjs'), readFileSync(join(REPO_ROOT, 'scripts', 'check-resident-context.mjs')));
    assert.equal(rmRemote.status, 0, rmRemote.stderr);

    const nonPrCiEnv = { ...process.env, CI: 'true', GITHUB_EVENT_NAME: 'push' };
    const okRun = spawnSync(process.execPath, [join(shallow, 'scripts', 'check-resident-context.mjs'), '--json'], {
      cwd: shallow,
      env: nonPrCiEnv,
      encoding: 'utf8',
    });
    assert.equal(okRun.status, 0, `expected shallow CI fallback to pass: ${okRun.stderr}\n${okRun.stdout}`);
    const report = JSON.parse(okRun.stdout);
    assert.deepEqual(report.violations, []);
    assert.deepEqual(report.configErrors, []);

    const explicitBad = spawnSync(
      process.execPath,
      [join(shallow, 'scripts', 'check-resident-context.mjs'), '--base-ref', 'origin/main'],
      { cwd: shallow, env: nonPrCiEnv, encoding: 'utf8' },
    );
    assert.equal(explicitBad.status, 2, 'explicit --base-ref origin/main must still fail closed with exitCode 2');
  } finally {
    rmSync(shallow, { recursive: true, force: true });
  }
});

test('evaluatePolicy rejects re-inserting into pendingMigrationPackages even after baseline pending list is empty', () => {
  const cfg = {
    schemaVersion: 1,
    mode: 'enforced',
    deadline: '2027-01-10T23:59:59+08:00',
    bucketRatios: { tools: 0.85, skills: 0.15 },
    profiles: {
      office: { maxTokens: 13000, repoStaticSkillsMaxTokens: 350, fetchedUpstreamSkillsMaxTokens: 1600 },
      dev: { maxTokens: 13000, repoStaticSkillsMaxTokens: 350, fetchedUpstreamSkillsMaxTokens: 1600 },
    },
    packageBudgets: { 'forge-plugin-gitee': 4500 },
    maxSingleToolTokens: 1865,
    maxSingleSkillTokens: 160,
    pendingMigrationPackages: ['forge-plugin-gitee'],
  };
  const baseline = {
    pendingMigrationPackages: [],
    toolPackages: {},
    skillBundles: {},
    profiles: { office: { staticTotalTokens: 0 }, dev: { staticTotalTokens: 0 } },
  };
  const current = {
    toolPackages: {},
    skillBundles: {},
    profiles: {
      office: { toolsTokens: 0, repoStaticSkillsTokens: 0, staticTotalTokens: 0 },
      dev: { toolsTokens: 0, repoStaticSkillsTokens: 0, staticTotalTokens: 0 },
    },
  };
  const res = evaluatePolicy({
    config: cfg,
    baseline,
    current,
    nowMs: Date.parse('2026-12-26T10:00:00+08:00'),
    enabledPackagesByProfile: { office: new Set(), dev: new Set() },
  });
  assert.equal(res.exitCode, 1);
  assert.ok(res.policyViolations.some((v) => v.includes('pendingMigrationPackages') && v.includes('forge-plugin-gitee')));
});

test('CLI enforces KNOWN_TOOL_PACKAGES export requirement even when source does not match REGISTER_CALL_RE', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'finops-known-pkg-'));
  try {
    mkdirSync(join(tmp, 'config'), { recursive: true });
    mkdirSync(join(tmp, 'packages', 'forge-plugin-wps', 'src'), { recursive: true });
    writeFileSync(join(tmp, 'packages', 'forge-plugin-wps', 'package.json'), JSON.stringify({ name: '@heluo/forge-plugin-wps', exports: { '.': './src/index.mjs' } }));
    writeFileSync(join(tmp, 'packages', 'forge-plugin-wps', 'src', 'index.mjs'), 'export function apply() {}\n');
    writeFileSync(join(tmp, 'config', 'resident-context-budget.json'), JSON.stringify({
      schemaVersion: 1,
      mode: 'enforced',
      deadline: '2027-01-10T23:59:59+08:00',
      bucketRatios: { tools: 0.85, skills: 0.15 },
      profiles: {
        office: { maxTokens: 13000, repoStaticSkillsMaxTokens: 350, fetchedUpstreamSkillsMaxTokens: 1600 },
        dev: { maxTokens: 13000, repoStaticSkillsMaxTokens: 350, fetchedUpstreamSkillsMaxTokens: 1600 },
      },
      packageBudgets: { 'forge-plugin-wps': 1500 },
      maxSingleToolTokens: 1865,
      maxSingleSkillTokens: 160,
      pendingMigrationPackages: [],
    }));
    writeFileSync(join(tmp, 'config', 'resident-context.baseline.json'), JSON.stringify({
      schemaVersion: 1,
      pendingMigrationPackages: [],
      toolPackages: {},
      skillBundles: {},
      profiles: { office: { staticTotalTokens: 0 }, dev: { staticTotalTokens: 0 } },
    }));
    const payload = JSON.stringify({ root: tmp, desktopExtensions: [], fetchedSkillDirs: [], now: '2026-12-26T10:00:00+08:00' });
    const run = spawnSync(process.execPath, [join(REPO_ROOT, 'scripts', 'check-resident-context.mjs'), '--post-fetch', '--json'], {
      cwd: tmp,
      input: payload,
      encoding: 'utf8',
    });
    assert.equal(run.status, 1, `expected exit 1, got ${run.status}: ${run.stderr}\n${run.stdout}`);
    const report = JSON.parse(run.stdout);
    assert.ok(report.violations.some((v) => v.includes('forge-plugin-wps') && v.includes('known tool package must export ./resident-context')));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('evaluatePolicy denies allowedDelta and rejects missing packageBudgets for brand-new packages after pending list is empty', () => {
  const baseline = {
    pendingMigrationPackages: [],
    toolPackages: { 'pkg-a': { totalTokens: 100, items: [] } },
    skillBundles: {},
    profiles: {
      office: { toolsTokens: 100, repoStaticSkillsTokens: 0, staticTotalTokens: 100 },
      dev: { toolsTokens: 100, repoStaticSkillsTokens: 0, staticTotalTokens: 100 },
    },
  };
  const current = {
    toolPackages: {
      'pkg-a': { totalTokens: 100, items: [] },
      'pkg-rogue': { totalTokens: 50, items: [] },
    },
    skillBundles: {},
    profiles: {
      office: { toolsTokens: 150, repoStaticSkillsTokens: 0, staticTotalTokens: 150 },
      dev: { toolsTokens: 100, repoStaticSkillsTokens: 0, staticTotalTokens: 100 },
    },
  };
  const res = evaluatePolicy({
    config: baseEnforcedConfig({ pendingMigrationPackages: [] }),
    baseline,
    current,
    nowMs: DEADLINE_MS,
    enabledPackagesByProfile: {
      office: new Set(['pkg-a', 'pkg-rogue']),
      dev: new Set(['pkg-a']),
    },
  });
  assert.equal(res.exitCode, 1);
  assert.ok(res.policyViolations.some((v) => v.includes('profiles.office.staticTotalTokens') && v.includes('allowedDelta +0')));
  assert.ok(res.policyViolations.some((v) => v.includes('toolPackages.pkg-rogue: missing positive packageBudgets')));
});

test('CI pull_request shallow checkout without origin/main fails closed with exitCode 2 even without --base-ref', () => {
  const shallow = mkdtempSync(join(tmpdir(), 'finops-pr-shallow-'));
  try {
    const clone = spawnSync('git', ['clone', '--depth=1', `file://${REPO_ROOT}`, shallow], { encoding: 'utf8' });
    assert.equal(clone.status, 0, clone.stderr);
    assert.equal(spawnSync('git', ['-C', shallow, 'checkout', '--detach', 'HEAD'], { encoding: 'utf8' }).status, 0);
    assert.equal(spawnSync('git', ['-C', shallow, 'remote', 'remove', 'origin'], { encoding: 'utf8' }).status, 0);
    writeFileSync(join(shallow, 'scripts', 'check-resident-context.mjs'), readFileSync(join(REPO_ROOT, 'scripts', 'check-resident-context.mjs')));
    writeFileSync(join(shallow, 'scripts', 'lib', 'resident-context-policy.mjs'), readFileSync(join(REPO_ROOT, 'scripts', 'lib', 'resident-context-policy.mjs')));

    const prRun = spawnSync(
      process.execPath,
      [join(shallow, 'scripts', 'check-resident-context.mjs'), '--json'],
      { cwd: shallow, env: { ...process.env, CI: 'true', GITHUB_EVENT_NAME: 'pull_request' }, encoding: 'utf8' },
    );
    assert.equal(prRun.status, 2, `expected exit 2 in PR CI without origin/main, got ${prRun.status}: ${prRun.stderr}\n${prRun.stdout}`);
  } finally {
    rmSync(shallow, { recursive: true, force: true });
  }
});

test('CLI emits non-blocking soft warning for cold SKILL.md body and includes deltas attribution in JSON output', () => {
  const root = mkdtempSync(join(tmpdir(), 'rc-soft-warn-'));
  try {
    mkdirSync(join(root, 'config'), { recursive: true });
    mkdirSync(join(root, 'deploy'), { recursive: true });
    mkdirSync(join(root, 'packages', 'pkg-skill', 'skills', 'demo'), { recursive: true });
    writeFileSync(join(root, 'deploy', 'build.json'), JSON.stringify({
      build: { desktopExtensions: 'pkg-skill', extensionZones: {}, disabledExtensions: '' },
    }));
    writeFileSync(join(root, 'config', 'resident-context-budget.json'), JSON.stringify(baseEnforcedConfig({
      coldSkillBodySoftWarnTokens: 20,
      packageBudgets: {},
    })));
    writeFileSync(join(root, 'config', 'resident-context.baseline.json'), JSON.stringify({
      schemaVersion: 1,
      pendingMigrationPackages: [],
      toolPackages: {},
      skillBundles: {
        'pkg-skill': {
          sourceType: 'repoStatic',
          totalTokens: 30,
          items: [{ id: 'demo', tokens: 30, sourceFile: 'packages/pkg-skill/skills/demo/SKILL.md' }],
        },
      },
      profiles: {
        office: { toolsTokens: 0, repoStaticSkillsTokens: 30, staticTotalTokens: 30 },
        dev: { toolsTokens: 0, repoStaticSkillsTokens: 30, staticTotalTokens: 30 },
      },
    }));
    const longBody = 'x'.repeat(140);
    writeFileSync(
      join(root, 'packages', 'pkg-skill', 'skills', 'demo', 'SKILL.md'),
      `---\nname: demo\ndescription: Short trigger.\n---\n\n# Demo\n\n${longBody}\n`,
    );

    const payload = JSON.stringify({ root, fetchedSkillDirs: [], now: '2026-12-26T15:00:00+08:00' });
    const res = runGate(['--post-fetch', '--json'], { input: payload });
    assert.equal(res.status, 0, res.stderr || res.stdout);
    const report = JSON.parse(res.stdout);
    assert.ok(report.warnings.some((w) => w.includes('cold SKILL.md body=') && w.includes('(> 20)')));
    assert.ok(report.deltas && report.deltas.profiles);
    assert.equal(typeof report.deltas.profiles.office, 'number');
    assert.ok(Array.isArray(report.deltas.items));
    assert.ok(report.deltas.items.some((item) => item.label.includes('pkg-skill -> packages/pkg-skill/skills/demo/SKILL.md -> demo')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('CODEOWNERS explicitly protects both resident-context budget and baseline files', () => {
  const codeowners = readFileSync(join(REPO_ROOT, '.github', 'CODEOWNERS'), 'utf8');
  assert.match(codeowners, /^\/config\/resident-context-\*\.json\s+@/mu);
  assert.match(codeowners, /^\/config\/resident-context\.baseline\.json\s+@/mu);
});

test('evaluatePolicy supports promoting already-baselined disabled packages across deploy/build.json with strict ratchets and ceilings', () => {
  const cfg = baseEnforcedConfig({
    approvedEnablements: ['pkg-b'],
    profiles: {
      office: { maxTokens: 1000, repoStaticSkillsMaxTokens: 100, fetchedUpstreamSkillsMaxTokens: 50 },
      dev: { maxTokens: 1000, repoStaticSkillsMaxTokens: 100, fetchedUpstreamSkillsMaxTokens: 50 },
    },
    packageBudgets: { 'pkg-a': 400, 'pkg-b': 400 },
  });
  const baseline = {
    pendingMigrationPackages: [],
    toolPackages: {
      'pkg-a': { totalTokens: 100, items: [] },
      'pkg-b': { totalTokens: 200, items: [] },
    },
    skillBundles: {
      'pkg-a': { sourceType: 'repoStatic', totalTokens: 30, items: [] },
      'pkg-b': { sourceType: 'repoStatic', totalTokens: 80, items: [] },
    },
    profiles: {
      office: { toolsTokens: 100, repoStaticSkillsTokens: 30, staticTotalTokens: 130 },
      dev: { toolsTokens: 100, repoStaticSkillsTokens: 30, staticTotalTokens: 130 },
    },
  };
  const baselineEnabledPackagesByProfile = {
    office: new Set(['pkg-a']),
    dev: new Set(['pkg-a']),
  };

  // Positive: promote pkg-b (tools 200 + repoStatic skill shrunk 80 -> 60) into office & dev
  const okRes = evaluatePolicy({
    config: cfg,
    baseline,
    current: {
      toolPackages: {
        'pkg-a': { totalTokens: 100, items: [] },
        'pkg-b': { totalTokens: 200, items: [] },
      },
      skillBundles: {
        'pkg-a': { sourceType: 'repoStatic', totalTokens: 30, items: [] },
        'pkg-b': { sourceType: 'repoStatic', totalTokens: 60, items: [] },
      },
      profiles: {
        office: { toolsTokens: 300, repoStaticSkillsTokens: 90, staticTotalTokens: 390 },
        dev: { toolsTokens: 300, repoStaticSkillsTokens: 90, staticTotalTokens: 390 },
      },
    },
    nowMs: DEADLINE_MS,
    enabledPackagesByProfile: {
      office: new Set(['pkg-a', 'pkg-b']),
      dev: new Set(['pkg-a', 'pkg-b']),
    },
    baselineEnabledPackagesByProfile,
  });
  assert.equal(okRes.exitCode, 0, okRes.policyViolations.join('; '));

  // Negative 1: promoting pkg-b while inflating its tool tokens fails ratchet and profile delta
  const inflateRes = evaluatePolicy({
    config: cfg,
    baseline,
    current: {
      toolPackages: {
        'pkg-a': { totalTokens: 100, items: [] },
        'pkg-b': { totalTokens: 220, items: [] },
      },
      skillBundles: {
        'pkg-a': { sourceType: 'repoStatic', totalTokens: 30, items: [] },
        'pkg-b': { sourceType: 'repoStatic', totalTokens: 60, items: [] },
      },
      profiles: {
        office: { toolsTokens: 320, repoStaticSkillsTokens: 90, staticTotalTokens: 410 },
        dev: { toolsTokens: 320, repoStaticSkillsTokens: 90, staticTotalTokens: 410 },
      },
    },
    nowMs: DEADLINE_MS,
    enabledPackagesByProfile: {
      office: new Set(['pkg-a', 'pkg-b']),
      dev: new Set(['pkg-a', 'pkg-b']),
    },
    baselineEnabledPackagesByProfile,
  });
  assert.equal(inflateRes.exitCode, 1);
  assert.ok(inflateRes.policyViolations.some((v) => v.includes('toolPackages.pkg-b: regression +20')));
  assert.ok(inflateRes.policyViolations.some((v) => v.includes('profiles.office.staticTotalTokens')));

  // Negative 2: promoting a dev-only disabled package must not allow office profile growth
  const crossRes = evaluatePolicy({
    config: cfg,
    baseline,
    current: {
      toolPackages: {
        'pkg-a': { totalTokens: 100, items: [] },
        'pkg-b': { totalTokens: 200, items: [] },
      },
      skillBundles: {
        'pkg-a': { sourceType: 'repoStatic', totalTokens: 30, items: [] },
        'pkg-b': { sourceType: 'repoStatic', totalTokens: 60, items: [] },
      },
      profiles: {
        office: { toolsTokens: 300, repoStaticSkillsTokens: 90, staticTotalTokens: 390 },
        dev: { toolsTokens: 300, repoStaticSkillsTokens: 90, staticTotalTokens: 390 },
      },
    },
    nowMs: DEADLINE_MS,
    enabledPackagesByProfile: {
      office: new Set(['pkg-a']),
      dev: new Set(['pkg-a', 'pkg-b']),
    },
    baselineEnabledPackagesByProfile,
  });
  assert.equal(crossRes.exitCode, 1);
  assert.ok(crossRes.policyViolations.some((v) => v.includes('profiles.office.staticTotalTokens: delta +260 exceeds allowedDelta +0')));

  // Negative 3: promoting pkg-b whose repoStatic skill pushes profile over repoStaticSkillsMaxTokens fails
  const ceilingRes = evaluatePolicy({
    config: cfg,
    baseline,
    current: {
      toolPackages: {
        'pkg-a': { totalTokens: 100, items: [] },
        'pkg-b': { totalTokens: 200, items: [] },
      },
      skillBundles: {
        'pkg-a': { sourceType: 'repoStatic', totalTokens: 30, items: [] },
        'pkg-b': { sourceType: 'repoStatic', totalTokens: 80, items: [] },
      },
      profiles: {
        office: { toolsTokens: 300, repoStaticSkillsTokens: 110, staticTotalTokens: 410 },
        dev: { toolsTokens: 300, repoStaticSkillsTokens: 110, staticTotalTokens: 410 },
      },
    },
    nowMs: DEADLINE_MS,
    enabledPackagesByProfile: {
      office: new Set(['pkg-a', 'pkg-b']),
      dev: new Set(['pkg-a', 'pkg-b']),
    },
    baselineEnabledPackagesByProfile,
  });
  assert.equal(ceilingRes.exitCode, 1);
  assert.ok(ceilingRes.policyViolations.some((v) => v.includes('profiles.office.repoStaticSkillsTokens: 110 exceeds 100')));

  // Negative 4: enabling a brand-new unbaselined package still receives allowedDelta +0
  const unbaselinedRes = evaluatePolicy({
    config: cfg,
    baseline,
    current: {
      toolPackages: {
        'pkg-a': { totalTokens: 100, items: [] },
        'pkg-b': { totalTokens: 200, items: [] },
        'pkg-new': { totalTokens: 50, items: [] },
      },
      skillBundles: {
        'pkg-a': { sourceType: 'repoStatic', totalTokens: 30, items: [] },
        'pkg-b': { sourceType: 'repoStatic', totalTokens: 80, items: [] },
      },
      profiles: {
        office: { toolsTokens: 150, repoStaticSkillsTokens: 30, staticTotalTokens: 180 },
        dev: { toolsTokens: 100, repoStaticSkillsTokens: 30, staticTotalTokens: 130 },
      },
    },
    nowMs: DEADLINE_MS,
    enabledPackagesByProfile: {
      office: new Set(['pkg-a', 'pkg-new']),
      dev: new Set(['pkg-a']),
    },
    baselineEnabledPackagesByProfile,
  });
  assert.equal(unbaselinedRes.exitCode, 1);
  assert.ok(unbaselinedRes.policyViolations.some((v) => v.includes('profiles.office.staticTotalTokens: delta +50 exceeds allowedDelta +0')));

  // EGM-B08 Negative 5: promoting pkg-b WITHOUT approvedEnablements is rejected in enforced mode.
  const unapprovedRes = evaluatePolicy({
    config: baseEnforcedConfig({
      profiles: cfg.profiles,
      packageBudgets: cfg.packageBudgets,
    }),
    baseline,
    current: {
      toolPackages: {
        'pkg-a': { totalTokens: 100, items: [] },
        'pkg-b': { totalTokens: 200, items: [] },
      },
      skillBundles: {
        'pkg-a': { sourceType: 'repoStatic', totalTokens: 30, items: [] },
        'pkg-b': { sourceType: 'repoStatic', totalTokens: 60, items: [] },
      },
      profiles: {
        office: { toolsTokens: 300, repoStaticSkillsTokens: 90, staticTotalTokens: 390 },
        dev: { toolsTokens: 300, repoStaticSkillsTokens: 90, staticTotalTokens: 390 },
      },
    },
    nowMs: DEADLINE_MS,
    enabledPackagesByProfile: {
      office: new Set(['pkg-a', 'pkg-b']),
      dev: new Set(['pkg-a', 'pkg-b']),
    },
    baselineEnabledPackagesByProfile,
  });
  assert.equal(unapprovedRes.exitCode, 1);

  // EGM-B08 Negative 6: frozen window (nowMs > deadline) rejects even approvedEnablements growth.
  const frozenRes = evaluatePolicy({
    config: baseEnforcedConfig({
      approvedEnablements: ['pkg-b'],
      profiles: cfg.profiles,
      packageBudgets: cfg.packageBudgets,
    }),
    baseline,
    current: {
      toolPackages: {
        'pkg-a': { totalTokens: 100, items: [] },
        'pkg-b': { totalTokens: 200, items: [] },
      },
      skillBundles: {
        'pkg-a': { sourceType: 'repoStatic', totalTokens: 30, items: [] },
        'pkg-b': { sourceType: 'repoStatic', totalTokens: 60, items: [] },
      },
      profiles: {
        office: { toolsTokens: 300, repoStaticSkillsTokens: 90, staticTotalTokens: 390 },
        dev: { toolsTokens: 300, repoStaticSkillsTokens: 90, staticTotalTokens: 390 },
      },
    },
    nowMs: DEADLINE_MS + 1000,
    enabledPackagesByProfile: {
      office: new Set(['pkg-a', 'pkg-b']),
      dev: new Set(['pkg-a', 'pkg-b']),
    },
    baselineEnabledPackagesByProfile,
  });
  assert.equal(frozenRes.exitCode, 1);
  assert.equal(frozenRes.frozen, true);

  // EGM-B08 Negative 7: token laundering (shrinking pkg-a to add unapproved pkg-new / repoStatic skill) is blocked.
  const launderRes = evaluatePolicy({
    config: baseEnforcedConfig({
      profiles: cfg.profiles,
      packageBudgets: { 'pkg-a': 400, 'pkg-b': 400, 'pkg-new': 400 },
    }),
    baseline,
    current: {
      toolPackages: {
        'pkg-a': { totalTokens: 20, items: [] },
        'pkg-b': { totalTokens: 200, items: [] },
        'pkg-new': { totalTokens: 50, items: [] },
      },
      skillBundles: {
        'pkg-a': { sourceType: 'repoStatic', totalTokens: 10, items: [] },
        'pkg-b': { sourceType: 'repoStatic', totalTokens: 80, items: [] },
        'pkg-new': { sourceType: 'repoStatic', totalTokens: 15, items: [] },
      },
      profiles: {
        office: { toolsTokens: 70, repoStaticSkillsTokens: 25, staticTotalTokens: 95 },
        dev: { toolsTokens: 70, repoStaticSkillsTokens: 25, staticTotalTokens: 95 },
      },
    },
    nowMs: DEADLINE_MS,
    enabledPackagesByProfile: {
      office: new Set(['pkg-a', 'pkg-new']),
      dev: new Set(['pkg-a', 'pkg-new']),
    },
    baselineEnabledPackagesByProfile,
  });
  assert.equal(launderRes.exitCode, 1);
});
