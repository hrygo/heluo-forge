/**
 * Policy engine for resident context FinOps gate (CORP-DSH-DESIGN-042).
 * Enforces budget invariants, deadline freeze (closed interval now <= deadline),
 * monotonic pendingMigrationPackages shrink, and per-profile Matched-Set Delta.
 */

const TZ_OFFSET_RE = /(?:Z|[+-]\d{2}:\d{2})$/u;

export function parseRfc3339WithTz(value, label) {
  if (typeof value !== 'string' || !TZ_OFFSET_RE.test(value)) {
    const err = new Error(`${label} must be an ISO-8601/RFC 3339 timestamp with explicit timezone offset`);
    err.exitCode = 2;
    throw err;
  }
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) {
    const err = new Error(`${label} is not a valid timestamp: ${value}`);
    err.exitCode = 2;
    throw err;
  }
  return ms;
}

export function validateBudgetConfig(config, nowMs) {
  const errors = [];
  if (!config || config.schemaVersion !== 1) {
    return ['budget config schemaVersion must be 1'];
  }
  if (config.mode !== 'bootstrap' && config.mode !== 'enforced') {
    return [`invalid budget mode: ${String(config.mode)}`];
  }
  const deadlineMs = parseRfc3339WithTz(config.deadline, 'config.deadline');
  const frozen = nowMs > deadlineMs;
  const strictPositive = config.mode === 'enforced' || frozen;

  const ratios = config.bucketRatios;
  if (
    !ratios
    || typeof ratios.tools !== 'number'
    || typeof ratios.skills !== 'number'
    || !(ratios.tools > 0 && ratios.tools < 1)
    || !(ratios.skills > 0 && ratios.skills < 1)
    || Math.abs(ratios.tools + ratios.skills - 1.0) > 1e-9
  ) {
    errors.push('bucketRatios must satisfy 0 < tools, skills < 1 and tools + skills === 1.0 (±1e-9)');
  }

  const checkPositiveOrNull = (val, path) => {
    if (val === null) {
      if (strictPositive) errors.push(`${path} cannot be null when mode="enforced" or after deadline`);
      return;
    }
    if (!Number.isSafeInteger(val) || val <= 0) {
      errors.push(`${path} must be a positive integer (got ${String(val)})`);
    }
  };

  for (const [profile, p] of Object.entries(config.profiles ?? {})) {
    checkPositiveOrNull(p?.maxTokens, `profiles.${profile}.maxTokens`);
    checkPositiveOrNull(p?.repoStaticSkillsMaxTokens, `profiles.${profile}.repoStaticSkillsMaxTokens`);
    checkPositiveOrNull(p?.fetchedUpstreamSkillsMaxTokens, `profiles.${profile}.fetchedUpstreamSkillsMaxTokens`);
    if (
      Number.isSafeInteger(p?.maxTokens) && p.maxTokens > 0
      && Number.isSafeInteger(p?.repoStaticSkillsMaxTokens)
      && Number.isSafeInteger(p?.fetchedUpstreamSkillsMaxTokens)
      && ratios && ratios.tools > 0 && ratios.tools < 1
    ) {
      const toolsCap = Math.floor(p.maxTokens * ratios.tools);
      const skillsCap = p.maxTokens - toolsCap;
      if (p.repoStaticSkillsMaxTokens + p.fetchedUpstreamSkillsMaxTokens > skillsCap) {
        errors.push(`profiles.${profile}: repoStaticSkillsMaxTokens + fetchedUpstreamSkillsMaxTokens exceeds skillsCap (${skillsCap})`);
      }
    }
  }

  for (const [pkg, val] of Object.entries(config.packageBudgets ?? {})) {
    checkPositiveOrNull(val, `packageBudgets.${pkg}`);
  }
  checkPositiveOrNull(config.maxSingleToolTokens, 'maxSingleToolTokens');
  checkPositiveOrNull(config.maxSingleSkillTokens, 'maxSingleSkillTokens');

  if (!Array.isArray(config.pendingMigrationPackages)) {
    errors.push('pendingMigrationPackages must be an array');
  } else if (frozen && config.pendingMigrationPackages.length > 0) {
    errors.push(`pendingMigrationPackages must be empty after deadline (found ${config.pendingMigrationPackages.length})`);
  }

  return errors;
}

export function evaluatePolicy({
  config,
  baseline,
  current,
  nowMs,
  scope = 'static',
  enabledPackagesByProfile,
  baselineEnabledPackagesByProfile,
  allowInitialBaseline = false,
}) {
  const deadlineMs = parseRfc3339WithTz(config.deadline, 'config.deadline');
  const frozen = nowMs > deadlineMs;
  const policyViolations = [];
  const warnings = [];

  const configErrors = validateBudgetConfig(config, nowMs);
  if (configErrors.length > 0) {
    return { exitCode: 2, configErrors, policyViolations, warnings, frozen };
  }

  if (baseline) {
    // Monotonic shrink of pendingMigrationPackages during window (now <= deadline)
    const prevPending = new Set(baseline.pendingMigrationPackages ?? []);
    const currPending = new Set(config.pendingMigrationPackages ?? []);
    for (const pkg of currPending) {
      if (!prevPending.has(pkg)) {
        policyViolations.push(`pendingMigrationPackages: added or re-inserted package "${pkg}" (must shrink monotonically)`);
      }
    }

    // Active toolPackages delta check (per-package monotonic non-increasing)
    const prevTools = baseline.toolPackages ?? {};
    const currTools = current.toolPackages ?? {};
    const approvedEnablements = new Set(Array.isArray(config.approvedEnablements) ? config.approvedEnablements : []);
    const addedPkgs = [];
    for (const [pkg, entry] of Object.entries(currTools)) {
      if (Object.hasOwn(prevTools, pkg)) {
        if (entry.totalTokens > prevTools[pkg].totalTokens) {
          const delta = entry.totalTokens - prevTools[pkg].totalTokens;
          policyViolations.push(`toolPackages.${pkg}: regression +${delta} tokens (${prevTools[pkg].totalTokens} -> ${entry.totalTokens})`);
        }
      } else {
        addedPkgs.push(pkg);
      }
    }

    // Active skillBundles delta check (repoStatic)
    const prevSkills = baseline.skillBundles ?? {};
    const currSkills = current.skillBundles ?? {};
    for (const [bundle, entry] of Object.entries(currSkills)) {
      if (entry.sourceType !== 'repoStatic') continue;
      if (Object.hasOwn(prevSkills, bundle)) {
        if (entry.totalTokens > prevSkills[bundle].totalTokens) {
          const delta = entry.totalTokens - prevSkills[bundle].totalTokens;
          policyViolations.push(`skillBundles.${bundle}: regression +${delta} tokens (${prevSkills[bundle].totalTokens} -> ${entry.totalTokens})`);
        }
      } else if (frozen || !approvedEnablements.has(bundle)) {
        policyViolations.push(`skillBundles.${bundle}: unapproved new repoStatic skill bundle (+${entry.totalTokens} tokens)`);
      }
    }

    // Per-profile isolated Matched-Set Delta (blocks negative-delta token laundering)
    const isLegitimateMigration = (pkg) => !frozen && prevPending.has(pkg) && !currPending.has(pkg);
    const legitimateAddedPkgs = addedPkgs.filter(isLegitimateMigration);
    for (const pkg of addedPkgs) {
      if (!isLegitimateMigration(pkg)) {
        policyViolations.push(`toolPackages.${pkg}: unapproved new resident tool package (+${currTools[pkg]?.totalTokens ?? 0} tokens)`);
      }
    }
    for (const profile of ['office', 'dev']) {
      const prevTotal = baseline.profiles?.[profile]?.staticTotalTokens ?? 0;
      const currTotal = current.profiles?.[profile]?.staticTotalTokens ?? 0;
      const enabledSet = enabledPackagesByProfile?.[profile] ?? new Set();
      const prevEnabledSet = baselineEnabledPackagesByProfile?.[profile];
      let allowedDelta = 0;
      for (const pkg of legitimateAddedPkgs) {
        if (enabledSet.has(pkg)) allowedDelta += currTools[pkg].totalTokens;
      }
      if (prevEnabledSet && !frozen) {
        for (const pkg of enabledSet) {
          if (prevEnabledSet.has(pkg)) continue;
          if (!approvedEnablements.has(pkg)) continue;
          if (Object.hasOwn(prevTools, pkg)) {
            allowedDelta += Math.min(prevTools[pkg].totalTokens ?? 0, currTools[pkg]?.totalTokens ?? 0);
          }
          if (Object.hasOwn(prevSkills, pkg) && prevSkills[pkg]?.sourceType === 'repoStatic') {
            allowedDelta += Math.min(prevSkills[pkg].totalTokens ?? 0, currSkills[pkg]?.totalTokens ?? 0);
          }
        }
      }
      if (currTotal - prevTotal > allowedDelta) {
        policyViolations.push(
          `profiles.${profile}.staticTotalTokens: delta +${currTotal - prevTotal} exceeds allowedDelta +${allowedDelta}`,
        );
      }
    }
  } else if (!allowInitialBaseline) {
    return {
      exitCode: 2,
      configErrors: ['missing baseline.json and --allow-initial-baseline was not passed'],
      policyViolations,
      warnings,
      frozen,
    };
  }

  // Absolute ceiling checks (hard fail when frozen or budget is populated)
  const ratios = config.bucketRatios;
  for (const [pkg, entry] of Object.entries(current.toolPackages ?? {})) {
    const hasBudget = Object.hasOwn(config.packageBudgets ?? {}, pkg);
    if (!hasBudget && (frozen || config.mode === 'enforced')) {
      policyViolations.push(`toolPackages.${pkg}: missing positive packageBudgets entry in enforced/frozen mode`);
    }
    const budget = config.packageBudgets?.[pkg];
    if (Number.isSafeInteger(budget) && budget > 0 && entry.totalTokens > budget) {
      const msg = `toolPackages.${pkg}: ${entry.totalTokens} tokens exceeds packageBudget ${budget} (+${entry.totalTokens - budget})`;
      if (frozen || config.mode === 'enforced') policyViolations.push(msg);
      else warnings.push(msg);
    }
    if (Number.isSafeInteger(config.maxSingleToolTokens) && config.maxSingleToolTokens > 0) {
      for (const item of entry.items) {
        if (item.tokens > config.maxSingleToolTokens) {
          policyViolations.push(`${pkg} -> ${item.sourceFile} -> ${item.id}: ${item.tokens} tokens exceeds maxSingleToolTokens ${config.maxSingleToolTokens}`);
        }
      }
    }
  }

  if (Number.isSafeInteger(config.maxSingleSkillTokens) && config.maxSingleSkillTokens > 0) {
    for (const [bundle, entry] of Object.entries(current.skillBundles ?? {})) {
      for (const item of entry.items) {
        if (item.tokens > config.maxSingleSkillTokens) {
          policyViolations.push(`${bundle} -> ${item.sourceFile} -> ${item.id}: ${item.tokens} tokens exceeds maxSingleSkillTokens ${config.maxSingleSkillTokens}`);
        }
      }
    }
  }

  for (const [profile, cfg] of Object.entries(config.profiles ?? {})) {
    const cur = current.profiles?.[profile];
    if (!cur || !Number.isSafeInteger(cfg?.maxTokens) || cfg.maxTokens <= 0) continue;
    const toolsCap = Math.floor(cfg.maxTokens * ratios.tools);
    const skillsCap = cfg.maxTokens - toolsCap;
    if (cur.toolsTokens > toolsCap) {
      policyViolations.push(`profiles.${profile}.toolsTokens: ${cur.toolsTokens} exceeds toolsCap ${toolsCap}`);
    }
    if (Number.isSafeInteger(cfg.repoStaticSkillsMaxTokens) && cur.repoStaticSkillsTokens > cfg.repoStaticSkillsMaxTokens) {
      policyViolations.push(`profiles.${profile}.repoStaticSkillsTokens: ${cur.repoStaticSkillsTokens} exceeds ${cfg.repoStaticSkillsMaxTokens}`);
    }
    if (scope === 'post-fetch') {
      const fetched = cur.fetchedUpstreamSkillsTokens ?? 0;
      if (Number.isSafeInteger(cfg.fetchedUpstreamSkillsMaxTokens) && fetched > cfg.fetchedUpstreamSkillsMaxTokens) {
        policyViolations.push(`profiles.${profile}.fetchedUpstreamSkillsTokens: ${fetched} exceeds ${cfg.fetchedUpstreamSkillsMaxTokens}`);
      }
      if (cur.repoStaticSkillsTokens + fetched > skillsCap) {
        policyViolations.push(`profiles.${profile}.skillsTokens: ${cur.repoStaticSkillsTokens + fetched} exceeds skillsCap ${skillsCap}`);
      }
      if (cur.staticTotalTokens + fetched > cfg.maxTokens) {
        policyViolations.push(`profiles.${profile}.totalTokens: ${cur.staticTotalTokens + fetched} exceeds maxTokens ${cfg.maxTokens}`);
      }
    } else if (cur.staticTotalTokens > cfg.maxTokens) {
      policyViolations.push(`profiles.${profile}.staticTotalTokens: ${cur.staticTotalTokens} exceeds maxTokens ${cfg.maxTokens}`);
    }
  }

  return {
    exitCode: policyViolations.length > 0 ? 1 : 0,
    configErrors: [],
    policyViolations,
    warnings,
    frozen,
  };
}
