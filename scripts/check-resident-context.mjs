#!/usr/bin/env node
/**
 * Resident Context FinOps Gate CLI & synchronous Post-Fetch hook (CORP-DSH-DESIGN-042).
 *
 * Exit codes:
 *   0 — all gates passed
 *   1 — policy violation (budget exceeded, regression, KV-Cache violation, malformed frontmatter, etc.)
 *   2 — config / environment error (bad bucketRatios, CI=true with --pkg, unresolvable --base-ref, bad --now)
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { discoverPackageSkills, parseFrontmatter } from './check-skills.mjs';
import {
  computePackageManifestHash,
  computeParamUniqueness,
  computeSkillMetrics,
  computeToolMetrics,
  estimateWeightedV1Tokens,
  ESTIMATOR_VERSION,
  findDynamicStringViolations,
} from './lib/resident-context-meter.mjs';
import { evaluatePolicy, parseRfc3339WithTz } from './lib/resident-context-policy.mjs';

const THIS_FILE = fileURLToPath(import.meta.url);
const REPO_ROOT = resolve(dirname(THIS_FILE), '..');
const REGISTER_CALL_RE = /\b(?:ctx\.tools|tools(?:Svc|Service)?)\.register\(/u;
const KNOWN_FLAGS = new Set([
  '--pkg',
  '--profile',
  '--json',
  '--base-ref',
  '--allow-initial-baseline',
  '--update-baseline',
  '--post-fetch',
  '--now',
]);

const KNOWN_TOOL_PACKAGES = [
  'forge-plugin-skills-manager',
  'forge-plugin-gitee',
  'forge-plugin-devops',
  'forge-plugin-devops-workbench',
  'forge-plugin-market',
  'forge-plugin-experts',
  'forge-plugin-xiaoyuan',
  'forge-core-policy',
  'forge-plugin-wps',
  'forge-plugin-mail',
];

function failWith(code, message) {
  const err = new Error(message);
  err.exitCode = code;
  throw err;
}

function parseArgs(argv) {
  const opts = {
    pkg: undefined,
    profile: undefined,
    json: false,
    baseRef: 'origin/main',
    baseRefExplicit: false,
    allowInitialBaseline: false,
    updateBaseline: false,
    postFetch: false,
    now: undefined,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!KNOWN_FLAGS.has(arg)) {
      failWith(2, `unknown or disallowed argument: ${arg}`);
    }
    if (arg === '--json') opts.json = true;
    else if (arg === '--allow-initial-baseline') opts.allowInitialBaseline = true;
    else if (arg === '--update-baseline') opts.updateBaseline = true;
    else if (arg === '--post-fetch') opts.postFetch = true;
    else {
      const val = argv[i + 1];
      if (!val || val.startsWith('--')) failWith(2, `${arg} requires a value`);
      i += 1;
      if (arg === '--pkg') opts.pkg = val;
      else if (arg === '--profile') {
        if (val !== 'office' && val !== 'dev') failWith(2, `--profile must be office or dev (got ${val})`);
        opts.profile = val;
      } else if (arg === '--base-ref') {
        opts.baseRef = val;
        opts.baseRefExplicit = true;
      }
      else if (arg === '--now') opts.now = val;
    }
  }
  if (opts.pkg && process.env.CI === 'true') {
    failWith(2, '--pkg is forbidden when CI=true');
  }
  return opts;
}

function walkFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else out.push(full);
  }
  return out;
}

function readBuildTopologyFromObject(raw) {
  const build = raw?.build ?? {};
  const list = (s) => (typeof s === 'string' ? s.split(',').map((x) => x.trim()).filter(Boolean) : []);
  const desktopExtensions = list(build.desktopExtensions);
  const disabledExtensions = new Set(list(build.disabledExtensions));
  const zones = build.extensionZones ?? {};

  const enabledForProfile = (profile) => {
    const set = new Set(['forge-core-policy']);
    for (const ext of desktopExtensions) {
      if (disabledExtensions.has(ext)) continue;
      const z = zones[ext];
      if (z && z !== profile) continue;
      if (ext === 'forge-engineering-bundle') {
        set.add('forge-engineering-bundle');
        for (const child of ['forge-plugin-gitee', 'forge-plugin-devops']) {
          if (disabledExtensions.has(child)) continue;
          const childZone = zones[child];
          if (childZone && childZone !== profile) continue;
          set.add(child);
        }
      } else {
        set.add(ext);
      }
    }
    return set;
  };
  return {
    office: enabledForProfile('office'),
    dev: enabledForProfile('dev'),
    disabledExtensions,
  };
}

function readBuildTopology(root, desktopExtensionsOverride = undefined) {
  const buildJsonPath = join(root, 'deploy', 'build.json');
  const raw = existsSync(buildJsonPath) ? JSON.parse(readFileSync(buildJsonPath, 'utf8')) : { build: {} };
  if (desktopExtensionsOverride !== undefined) {
    const extStr = Array.isArray(desktopExtensionsOverride)
      ? desktopExtensionsOverride.join(', ')
      : String(desktopExtensionsOverride ?? '');
    const merged = { ...raw, build: { ...(raw?.build ?? {}), desktopExtensions: extStr } };
    return readBuildTopologyFromObject(merged);
  }
  return readBuildTopologyFromObject(raw);
}

function readSkillBundle(bundle, skillPaths, root, sourceType, { coldSkillBodySoftWarnTokens } = {}) {
  const items = [];
  const rawForHash = [];
  const violations = [];
  const warnings = [];
  for (const skillPath of skillPaths) {
    const text = readFileSync(skillPath, 'utf8');
    const parsed = parseFrontmatter(text, { allowBlockScalars: sourceType === 'fetchedUpstream' });
    const rel = relative(root, skillPath).split(sep).join('/');
    if (parsed.error) {
      violations.push(`${rel}: ${parsed.error}`);
      continue;
    }
    const name = parsed.fields.get('name')?.trim() ?? '';
    const description = parsed.fields.get('description')?.trim() ?? '';
    if (!name || !description) {
      violations.push(`${rel}: frontmatter missing non-empty name or description`);
      continue;
    }
    const metrics = computeSkillMetrics({ name, description, sourceFile: rel });
    violations.push(...findDynamicStringViolations(metrics.serialized, rel));
    if (
      typeof coldSkillBodySoftWarnTokens === 'number'
      && Number.isFinite(coldSkillBodySoftWarnTokens)
      && coldSkillBodySoftWarnTokens > 0
      && typeof parsed.body === 'string'
    ) {
      const bodyTokens = estimateWeightedV1Tokens(parsed.body);
      if (bodyTokens > coldSkillBodySoftWarnTokens) {
        warnings.push(`${rel}: cold SKILL.md body=${bodyTokens} tokens (> ${coldSkillBodySoftWarnTokens})`);
      }
    }
    items.push({ id: metrics.id, tokens: metrics.tokens, schemaHash: metrics.schemaHash, sourceFile: rel });
    rawForHash.push({ name, description });
  }
  const totalTokens = items.reduce((acc, it) => acc + it.tokens, 0);
  return {
    bundle,
    entry: {
      sourceType,
      totalTokens,
      manifestHash: computePackageManifestHash(rawForHash, 'skills'),
      items,
    },
    violations,
    warnings,
  };
}

function collectFetchedUpstreamSkills(fetchedSkillDirs, { coldSkillBodySoftWarnTokens } = {}) {
  const bundles = {};
  const violations = [];
  const warnings = [];
  for (const spec of fetchedSkillDirs ?? []) {
    const { bundle, dir, layout } = spec;
    const found = [];
    if (layout === 'root-skill') {
      const candidate = join(dir, 'SKILL.md');
      if (existsSync(candidate) && statSync(candidate).isFile()) found.push(candidate);
    } else if (layout === 'skills-subdir') {
      const skillsRoot = join(dir, 'skills');
      if (existsSync(skillsRoot)) {
        for (const entry of readdirSync(skillsRoot, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue;
          const candidate = join(skillsRoot, entry.name, 'SKILL.md');
          if (existsSync(candidate) && statSync(candidate).isFile()) found.push(candidate);
        }
      }
    } else {
      failWith(2, `invalid fetchedSkillDirs layout for ${bundle}: ${String(layout)}`);
    }
    if (found.length === 0) {
      violations.push(`${bundle}: fetchedUpstream directory matched 0 SKILL.md files (layout=${layout})`);
      continue;
    }
    const res = readSkillBundle(bundle, found.sort(), dir, 'fetchedUpstream', { coldSkillBodySoftWarnTokens });
    bundles[bundle] = res.entry;
    violations.push(...res.violations);
    warnings.push(...res.warnings);
  }
  return { bundles, violations, warnings };
}

async function collectCurrentState({ root, pendingSet, pkgFilter, fetchedSkillDirs, desktopExtensionsOverride, config = {} }) {
  const paramUniquenessWarnThreshold = typeof config.paramUniquenessWarnThreshold === 'number'
    ? config.paramUniquenessWarnThreshold
    : 0.6;
  const coldSkillBodySoftWarnTokens = typeof config.coldSkillBodySoftWarnTokens === 'number'
    ? config.coldSkillBodySoftWarnTokens
    : undefined;
  const toolPackages = {};
  const skillBundles = {};
  const lintViolations = [];
  const warnings = [];

  // Auxiliary static lint: ensure no non-exempt package calls tools.register without ./resident-context
  const pkgsRoot = join(root, 'packages');
  if (existsSync(pkgsRoot)) {
    for (const entry of readdirSync(pkgsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const pkgDir = entry.name;
      if (pkgFilter && pkgDir !== pkgFilter) continue;
      const pkgJsonPath = join(pkgsRoot, pkgDir, 'package.json');
      if (!existsSync(pkgJsonPath)) continue;
      const pkgJson = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));
      const hasExport = Boolean(pkgJson.exports?.['./resident-context']);
      if (hasExport) {
        const exportRel = pkgJson.exports['./resident-context'];
        const modPath = resolve(pkgsRoot, pkgDir, exportRel);
        const mod = await import(pathToFileURL(modPath).href);
        if (typeof mod.describeResidentContext !== 'function') {
          lintViolations.push(`${pkgDir}: ./resident-context does not export describeResidentContext()`);
          continue;
        }
        const desc = mod.describeResidentContext();
        const desc2 = mod.describeResidentContext();
        const hash1 = computePackageManifestHash(desc.tools, 'tools');
        const hash2 = computePackageManifestHash(desc2.tools, 'tools');
        if (hash1 !== hash2) {
          lintViolations.push(`${pkgDir}: non-deterministic describeResidentContext() manifestHash`);
        }
        const items = [];
        for (const tool of desc.tools) {
          const metrics = computeToolMetrics(tool);
          lintViolations.push(...findDynamicStringViolations(metrics.serialized, `${pkgDir}:${tool.name}`));
          items.push({ id: metrics.id, tokens: metrics.tokens, schemaHash: metrics.schemaHash, sourceFile: metrics.sourceFile });
        }
        const uniq = computeParamUniqueness(desc.tools);
        if (!uniq.na && uniq.ratio < paramUniquenessWarnThreshold) {
          warnings.push(`${pkgDir}: paramUniquenessRatio=${uniq.ratio.toFixed(2)} (< ${paramUniquenessWarnThreshold.toFixed(2)})`);
        }
        toolPackages[pkgDir] = {
          totalTokens: items.reduce((acc, it) => acc + it.tokens, 0),
          manifestHash: hash1,
          items,
        };
      } else if (!pendingSet.has(pkgDir)) {
        const srcFiles = walkFiles(join(pkgsRoot, pkgDir, 'src')).filter((f) => /\.(?:mjs|js|ts|mts)$/u.test(f));
        const hit = srcFiles.find((f) => REGISTER_CALL_RE.test(readFileSync(f, 'utf8')));
        if (hit) {
          lintViolations.push(`${pkgDir}: ${relative(root, hit)} calls tools.register() without exporting ./resident-context`);
        }
      }
    }
    for (const pkgDir of KNOWN_TOOL_PACKAGES) {
      if (pkgFilter && pkgDir !== pkgFilter) continue;
      if (pendingSet.has(pkgDir) || Object.hasOwn(toolPackages, pkgDir)) continue;
      if (existsSync(join(pkgsRoot, pkgDir, 'package.json'))) {
        lintViolations.push(`${pkgDir}: known tool package must export ./resident-context`);
      }
    }
  }

  // Repo-static SKILL.md grouped by package directory
  const groupedSkills = new Map();
  for (const skillPath of discoverPackageSkills(root)) {
    const rel = relative(join(root, 'packages'), skillPath).split(sep);
    const pkgDir = rel[0];
    if (pkgFilter && pkgDir !== pkgFilter) continue;
    if (!groupedSkills.has(pkgDir)) groupedSkills.set(pkgDir, []);
    groupedSkills.get(pkgDir).push(skillPath);
  }
  for (const [bundle, paths] of [...groupedSkills.entries()].sort()) {
    const res = readSkillBundle(bundle, paths, root, 'repoStatic', { coldSkillBodySoftWarnTokens });
    skillBundles[bundle] = res.entry;
    lintViolations.push(...res.violations);
    warnings.push(...res.warnings);
  }

  if (fetchedSkillDirs && fetchedSkillDirs.length > 0) {
    const fetched = collectFetchedUpstreamSkills(fetchedSkillDirs, { coldSkillBodySoftWarnTokens });
    Object.assign(skillBundles, fetched.bundles);
    lintViolations.push(...fetched.violations);
    warnings.push(...fetched.warnings);
  }

  const topology = readBuildTopology(root, desktopExtensionsOverride);
  const profiles = {};
  for (const profile of ['office', 'dev']) {
    const enabled = topology[profile];
    let toolsTokens = 0;
    let repoStaticSkillsTokens = 0;
    let fetchedUpstreamSkillsTokens = 0;
    for (const [pkg, entry] of Object.entries(toolPackages)) {
      if (enabled.has(pkg)) toolsTokens += entry.totalTokens;
    }
    for (const [bundle, entry] of Object.entries(skillBundles)) {
      if (entry.sourceType === 'fetchedUpstream') fetchedUpstreamSkillsTokens += entry.totalTokens;
      else if (enabled.has(bundle)) repoStaticSkillsTokens += entry.totalTokens;
    }
    profiles[profile] = {
      toolsTokens,
      repoStaticSkillsTokens,
      staticTotalTokens: toolsTokens + repoStaticSkillsTokens,
      ...(fetchedSkillDirs ? { fetchedUpstreamSkillsTokens } : {}),
    };
  }

  return { toolPackages, skillBundles, profiles, topology, lintViolations, warnings };
}

function verifyGitRef(root, ref) {
  try {
    execFileSync('git', ['-C', root, 'rev-parse', '--verify', ref], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return true;
  } catch {
    return false;
  }
}

function loadBaselineFromRef(root, baseRef) {
  if (!verifyGitRef(root, baseRef)) {
    return { refValid: false, baseline: undefined, baselineTopology: undefined };
  }
  let baseline;
  try {
    const raw = execFileSync('git', ['-C', root, 'show', `${baseRef}:config/resident-context.baseline.json`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    baseline = JSON.parse(raw);
  } catch {
    return { refValid: true, baseline: undefined, baselineTopology: undefined };
  }
  let baselineTopology;
  try {
    const rawBuild = execFileSync('git', ['-C', root, 'show', `${baseRef}:deploy/build.json`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    baselineTopology = readBuildTopologyFromObject(JSON.parse(rawBuild));
  } catch {
    baselineTopology = undefined;
  }
  return { refValid: true, baseline, baselineTopology };
}

function formatTopAttribution(current) {
  const rows = [];
  for (const [pkg, entry] of Object.entries(current.toolPackages)) {
    for (const item of entry.items) rows.push({ label: `${pkg} -> ${item.sourceFile} -> ${item.id}`, tokens: item.tokens });
  }
  for (const [bundle, entry] of Object.entries(current.skillBundles)) {
    for (const item of entry.items) rows.push({ label: `${bundle} -> ${item.sourceFile} -> ${item.id}`, tokens: item.tokens });
  }
  return rows.sort((a, b) => b.tokens - a.tokens).slice(0, 10);
}

function collectItemTokensMap(state) {
  const map = new Map();
  if (!state) return map;
  for (const [pkg, entry] of Object.entries(state.toolPackages ?? {})) {
    for (const item of entry.items ?? []) {
      map.set(`${pkg} -> ${item.sourceFile} -> ${item.id}`, item.tokens);
    }
  }
  for (const [bundle, entry] of Object.entries(state.skillBundles ?? {})) {
    if (entry?.sourceType === 'fetchedUpstream') continue;
    for (const item of entry.items ?? []) {
      map.set(`${bundle} -> ${item.sourceFile} -> ${item.id}`, item.tokens);
    }
  }
  return map;
}

function formatDeltaAttribution(baseline, current) {
  if (!baseline) {
    return { profiles: null, items: [] };
  }
  const profiles = {
    office: (current.profiles?.office?.staticTotalTokens ?? 0) - (baseline.profiles?.office?.staticTotalTokens ?? 0),
    dev: (current.profiles?.dev?.staticTotalTokens ?? 0) - (baseline.profiles?.dev?.staticTotalTokens ?? 0),
  };
  const baseMap = collectItemTokensMap(baseline);
  const currMap = collectItemTokensMap(current);
  const allLabels = new Set([...baseMap.keys(), ...currMap.keys()]);
  const items = [];
  for (const label of allLabels) {
    const baselineTokens = baseMap.get(label) ?? 0;
    const currentTokens = currMap.get(label) ?? 0;
    const delta = currentTokens - baselineTokens;
    if (delta !== 0) {
      items.push({ label, baselineTokens, currentTokens, delta });
    }
  }
  items.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta) || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
  return { profiles, items };
}

/**
 * Synchronous Post-Fetch gate wrapper for `scripts/build-employee-package.mjs`.
 * Avoids leaking an unawaited Promise from sync `buildEmployeePackage()`.
 */
export function assertResidentContextBudgetSync({ root, desktopExtensions, fetchedSkillDirs, now }) {
  const payload = JSON.stringify({ root, desktopExtensions, fetchedSkillDirs, now });
  try {
    execFileSync(process.execPath, [THIS_FILE, '--post-fetch', '--json'], {
      encoding: 'utf8',
      input: payload,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (error) {
    const detail = error?.stderr?.toString?.().trim() || error?.stdout?.toString?.().trim() || error?.message || String(error);
    const err = new Error(`Resident context budget exceeded: ${detail}`);
    err.code = 'RESIDENT_CONTEXT_EXCEEDED';
    throw err;
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  let root = REPO_ROOT;
  let fetchedSkillDirs;
  let desktopExtensionsOverride;
  let nowIso = opts.now ?? new Date().toISOString();
  const scope = opts.postFetch ? 'post-fetch' : 'static';

  if (opts.postFetch) {
    const stdinText = readFileSync(0, 'utf8');
    const payload = JSON.parse(stdinText);
    root = resolve(payload.root ?? REPO_ROOT);
    fetchedSkillDirs = payload.fetchedSkillDirs ?? [];
    desktopExtensionsOverride = payload.desktopExtensions;
    nowIso = payload.now ?? nowIso;
  }

  const nowMs = parseRfc3339WithTz(nowIso, '--now');
  const budgetPath = join(root, 'config', 'resident-context-budget.json');
  const baselinePath = join(root, 'config', 'resident-context.baseline.json');
  if (!existsSync(budgetPath)) failWith(2, `missing budget config: ${budgetPath}`);
  const config = JSON.parse(readFileSync(budgetPath, 'utf8'));

  if (opts.allowInitialBaseline && config.mode !== 'bootstrap') {
    failWith(2, '--allow-initial-baseline is only allowed when mode="bootstrap"');
  }

  const pendingSet = new Set(config.pendingMigrationPackages ?? []);
  const current = await collectCurrentState({
    root,
    pendingSet,
    pkgFilter: opts.pkg,
    fetchedSkillDirs,
    desktopExtensionsOverride,
    config,
  });

  if (opts.updateBaseline) {
    const nextBaseline = {
      schemaVersion: 1,
      estimatorVersion: ESTIMATOR_VERSION,
      generatedAt: nowIso,
      pendingMigrationPackages: config.pendingMigrationPackages,
      toolPackages: current.toolPackages,
      skillBundles: Object.fromEntries(
        Object.entries(current.skillBundles).filter(([, v]) => v.sourceType === 'repoStatic'),
      ),
      profiles: {
        office: {
          toolsTokens: current.profiles.office.toolsTokens,
          repoStaticSkillsTokens: current.profiles.office.repoStaticSkillsTokens,
          staticTotalTokens: current.profiles.office.staticTotalTokens,
        },
        dev: {
          toolsTokens: current.profiles.dev.toolsTokens,
          repoStaticSkillsTokens: current.profiles.dev.repoStaticSkillsTokens,
          staticTotalTokens: current.profiles.dev.staticTotalTokens,
        },
      },
    };
    writeFileSync(baselinePath, `${JSON.stringify(nextBaseline, null, 2)}\n`);
  }

  const isCiPr = process.env.CI === 'true'
    && (process.env.GITHUB_EVENT_NAME === 'pull_request' || process.env.GITHUB_EVENT_NAME === 'pull_request_target');
  let baseline;
  let baselineTopology;
  if (!opts.allowInitialBaseline) {
    if (opts.postFetch && existsSync(baselinePath)) {
      baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
    } else {
      const loaded = loadBaselineFromRef(root, opts.baseRef);
      if (!loaded.refValid) {
        if (!opts.baseRefExplicit && !isCiPr && existsSync(baselinePath)) {
          baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
        } else {
          failWith(2, `unable to resolve git ref --base-ref=${opts.baseRef}`);
        }
      } else {
        baseline = loaded.baseline;
        baselineTopology = loaded.baselineTopology;
        if (!baseline) {
          if (existsSync(baselinePath) && opts.baseRef === 'origin/main') {
            baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
            baselineTopology = undefined;
          } else {
            failWith(2, `unable to resolve baseline at ${opts.baseRef}:config/resident-context.baseline.json (pass --allow-initial-baseline only in bootstrap PR-1a)`);
          }
        }
      }
    }
  }

  const result = evaluatePolicy({
    config,
    baseline,
    current,
    nowMs,
    scope,
    enabledPackagesByProfile: current.topology,
    baselineEnabledPackagesByProfile: baselineTopology,
    allowInitialBaseline: opts.allowInitialBaseline,
  });

  const allViolations = [...current.lintViolations, ...result.policyViolations];
  const allWarnings = [...current.warnings, ...result.warnings];
  const exitCode = result.configErrors.length > 0 ? 2 : allViolations.length > 0 ? 1 : 0;
  const top = formatTopAttribution(current);
  const deltas = formatDeltaAttribution(baseline, current);

  if (opts.json) {
    process.stdout.write(`${JSON.stringify({
      scope,
      estimatorVersion: ESTIMATOR_VERSION,
      mode: config.mode,
      frozen: result.frozen,
      profiles: opts.profile ? { [opts.profile]: current.profiles[opts.profile] } : current.profiles,
      deltas,
      top,
      configErrors: result.configErrors,
      violations: allViolations,
      warnings: allWarnings,
    }, null, 2)}\n`);
  } else {
    process.stdout.write(`resident-context (${scope}, mode=${config.mode}, frozen=${result.frozen}): office=${current.profiles.office.staticTotalTokens} dev=${current.profiles.dev.staticTotalTokens}\n`);
    for (const row of top) process.stdout.write(`  - ${row.label}: ${row.tokens} tokens\n`);
    if (deltas.profiles) {
      const fmtSigned = (n) => (n > 0 ? `+${n}` : String(n));
      process.stdout.write(`Baseline vs PR Delta: office=${fmtSigned(deltas.profiles.office)} dev=${fmtSigned(deltas.profiles.dev)} (changed items: ${deltas.items.length})\n`);
      for (const item of deltas.items) {
        process.stdout.write(`  Δ ${item.label}: ${item.baselineTokens} -> ${item.currentTokens} (${fmtSigned(item.delta)})\n`);
      }
    } else {
      process.stdout.write('Baseline vs PR Delta: initial baseline (changed items: 0)\n');
    }
    for (const w of allWarnings) process.stderr.write(`warn: ${w}\n`);
    for (const e of result.configErrors) process.stderr.write(`config-error: ${e}\n`);
    for (const v of allViolations) process.stderr.write(`violation: ${v}\n`);
  }
  process.exitCode = exitCode;
}

function sameRealPath(a, b) {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return resolve(a) === resolve(b);
  }
}

if (process.argv[1] !== undefined && sameRealPath(process.argv[1], THIS_FILE)) {
  main().catch((err) => {
    process.stderr.write(`${err?.message ?? err}\n`);
    process.exitCode = err?.exitCode ?? 1;
  });
}
