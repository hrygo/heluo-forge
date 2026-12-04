import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { configureManagedPackageOperations } from './managed-pnpm.mjs';

const MANAGER = '@deepseek-ai/dsh-plugin-manager';
const BASE_BUNDLE = '@heluo/forge-enterprise';
const ENGINEERING_BUNDLE = '@heluo/forge-engineering';

/** Host versions whose registry and bundle-row behaviour this protection was verified against. */
export const VERIFIED_HOSTS = new Set(verifiedHosts());

/**
 * 已验证宿主取自本包清单的 `engines.dsh` 下限：交付物离开仓库后读不到 `.dsh-version`，
 * 清单是唯一随包分发且与基线一致的版本来源，避免在代码里另存一份版本号。
 */
function verifiedHosts() {
  try {
    const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    const match = String(manifest.engines?.dsh ?? '').match(/\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?/u);
    return match === null ? [] : [match[0]];
  } catch {
    return [];
  }
}

/** The registry as the host shipped it, recorded on first use so later calls can prove only additions. */
const baselines = new WeakMap();

function moduleNames(rows) {
  return rows.flatMap(row => row.group && Array.isArray(row.config)
    ? moduleNames(row.config) : [row.name]);
}

function hostVersionOf(profile) {
  try {
    const manifest = JSON.parse(readFileSync(profile.installAnchor, 'utf8'));
    return typeof manifest.version === 'string' ? manifest.version : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Names the selected bundles contribute, read from their own patch layers.
 * The base always counts; the optional suite counts only while the base is selected.
 */
function managedNames(profile, load) {
  const { composeEntries, loadProfileDirectory } = load('@deepseek-ai/dsh-app-boot');
  const { layers } = loadProfileDirectory('dsh', profile.dir, profile.installAnchor, { userLayer: false });
  const baseSelected = layers.some(layer => layer.packageName === BASE_BUNDLE);
  const bundles = [];
  const names = [];
  for (const layer of layers) {
    if (layer.packageName !== BASE_BUNDLE && !(baseSelected && layer.packageName === ENGINEERING_BUNDLE)) continue;
    bundles.push(layer.packageName);
    for (const name of moduleNames(composeEntries([layer.patches]))) {
      if (typeof name === 'string' && !names.includes(name)) names.push(name);
    }
  }
  return { baseSelected, bundles, names };
}

/** Add the managed names to the host registry, which every protection decision reads lazily. */
function registerManagedNames(profile) {
  // Resolve from the native manager so the adapter uses the same module instance
  // under npm, pnpm and the installed desktop archive.
  const load = createRequire(createRequire(profile.installAnchor).resolve(MANAGER));
  const { PROTECTED_PLUGINS } = load('@deepseek-ai/dsh-official-bundles');
  if (!(PROTECTED_PLUGINS instanceof Set) || !PROTECTED_PLUGINS.has(MANAGER)) {
    throw new Error('forge: native plugin protection registry is unavailable');
  }
  let baseline = baselines.get(PROTECTED_PLUGINS);
  if (baseline === undefined) {
    // A host runs one profile per process. The native manager also remembers
    // protected bundles for the life of its instance, so registration is monotonic.
    baseline = new Set(PROTECTED_PLUGINS);
    baselines.set(PROTECTED_PLUGINS, baseline);
  }
  const hostVersion = hostVersionOf(profile);
  const { baseSelected, bundles, names } = managedNames(profile, load);
  for (const name of names) PROTECTED_PLUGINS.add(name);
  // Registration may only add names: a build whose registry lost one of the host's
  // own protected modules has changed under us, so the lock it claims is not trustworthy.
  for (const name of baseline) {
    if (!PROTECTED_PLUGINS.has(name)) {
      throw new Error(`forge: the host protection registry no longer carries ${name}`);
    }
  }
  return {
    baseSelected,
    bundles,
    added: PROTECTED_PLUGINS.size - baseline.size,
    total: PROTECTED_PLUGINS.size,
    hostVersion,
    verified: hostVersion !== undefined && VERIFIED_HOSTS.has(hostVersion),
  };
}

export function registerManagedProfile(profile) {
  return registerManagedNames(profile).baseSelected;
}

/**
 * Best-effort registration from a second mount point (the policy row), so a profile whose
 * dedicated protection row was removed from the patch file still keeps its members
 * registered. It never provides `forgeEnterpriseBase` and never warns: the dedicated row
 * owns the visible status, and a silent failure here must not add a second warning to every
 * policy mount.
 */
export function registerIfPossible(ctx) {
  try {
    registerManagedNames(ctx.profileContext);
  } catch {
    // The dedicated protection row reports `forgeManagedProtection: unavailable`.
  }
}

export function protectManagedProfile(profile) {
  const report = registerManagedNames(profile);
  configureManagedPackageOperations(profile);
  return report;
}

/**
 * Register on mount and after every saved bundle selection. A failure is reported, not
 * turned into a disabled manager: the profile keeps working, the panel exposes the state,
 * and the bundle lock still holds wherever the host applies it.
 */
export function applyManagedProfile(ctx) {
  const profile = ctx.profileContext;
  let report;
  try {
    report = protectManagedProfile(profile);
  } catch (error) {
    const reason = error?.message ?? String(error);
    ctx.provide('forgeManagedProtection', { state: 'unavailable', reason });
    ctx.logger?.warn?.(`[forge-plugin-protection] native plugin protection is unavailable: ${reason}`);
    return;
  }
  ctx.provide('forgeManagedProtection', {
    state: report.verified ? 'active' : 'unverified',
    hostVersion: report.hostVersion,
    bundles: report.bundles,
    total: report.total,
    added: report.added,
  });
  if (!report.verified) {
    ctx.logger?.warn?.(`[forge-plugin-protection] host ${report.hostVersion ?? 'unknown'} is not one of ${[...VERIFIED_HOSTS].join(', ')}; the managed-bundle lock still applies, confirm it after the upgrade`);
  }
  if (report.baseSelected) ctx.provide('forgeEnterpriseBase', true);
  ctx.on('plugin-manager/changed', () => {
    try {
      protectManagedProfile(profile);
    } catch (error) {
      ctx.logger?.warn?.(`[forge-plugin-protection] re-registration failed: ${error?.message ?? String(error)}`);
    }
  });
}
