import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { PROFILE_ENTERPRISE_CONFIG_FILE } from '@heluo/forge-core-iam/enterprise-config';
import { mountDesktopNotifications } from './desktop-notifications.mjs';
import { readEnterpriseNamespaces } from './namespaces.mjs';
import { mountTelemetry } from './telemetry/index.mjs';
import { readNetworkZone } from './network.mjs';
import {
  createRuntimeDepsManager,
  ensureProcessHeluoForgeCliPath,
  ensureProcessPrimaryRuntimePath,
  ensureProcessRuntimeDepsPath,
} from './runtime-deps/index.mjs';
import { createCliAuthSync } from './cli-auth-sync.mjs';

export const BASE_PACKAGE = '@heluo/forge-enterprise-bundle';
export const BASE_SERVICE = 'forgeEnterpriseBase';
const COMPACTION_DEFAULTS_ROW = 'heluo-compaction-defaults';
export const PRIVATE_MEMBERS = Object.freeze(['@heluo/forge-core-iam', '@heluo/forge-core-policy', '@heluo/forge-core-credentials-keychain', '@heluo/forge-core-brand']);
const manifestPath = fileURLToPath(new URL('../package.json', import.meta.url));
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
export const hasDirectPrivateMember = (profile) => PRIVATE_MEMBERS.some(name => existsSync(join(profile.dir, 'node_modules', name, 'package.json')));

const runtimeDepsManagers = new WeakMap();
const cliAuthSyncs = new WeakMap();

/**
 * Retrieve the internal runtime-deps controller associated with a mounted `forgeEnterpriseBase`
 * object (used by the enterprise bundle entry to start background checks and mount HTTP routes
 * without exposing internal methods on the public `base.deps` 3-method contract).
 */
export function getRuntimeDepsManager(base) {
  return base && typeof base === 'object' ? runtimeDepsManagers.get(base) ?? null : null;
}

/**
 * Retrieve the internal dop/gh silent auth synchronizer associated with `forgeEnterpriseBase`.
 */
export function getCliAuthSync(base) {
  return base && typeof base === 'object' ? cliAuthSyncs.get(base) ?? null : null;
}

const SUITE_PACKAGE = '@heluo/forge-engineering-bundle';
const SUITE_MEMBERS = Object.freeze(['@heluo/forge-plugin-devops', '@heluo/forge-plugin-gitee']);

/**
 * The suite's patch rows name its members by package. The installer pins those names to the
 * copies shipped inside the suite with link dependencies declared as optionalDependencies (the
 * plugin listing only treats `dependencies` as installed plugins), so a selected suite whose member
 * resolves anywhere else (a direct install, a replaced link, a removed archive) must not
 * report the base ready: the rows would then run a copy the suite never shipped.
 */
export const hasUnpinnedSuiteMembers = (profile) => {
  try {
    const selected = readJson(join(profile.dir, 'package.json'));
    const names = selected.dsh?.profile?.bundles;
    if (!Array.isArray(names) || !names.includes(SUITE_PACKAGE)) return false;
    const suite = join(profile.dir, 'node_modules', SUITE_PACKAGE);
    const { version } = readJson(join(suite, 'package.json'));
    return SUITE_MEMBERS.some((name) => {
      const embedded = realpathSync(join(suite, 'node_modules', name));
      if (realpathSync(join(profile.dir, 'node_modules', name)) !== embedded) return true;
      return readJson(join(embedded, 'package.json')).version !== version;
    });
  } catch {
    return true;
  }
};

/**
 * Wait until the sibling compaction-defaults row has registered its `internal/config` hook.
 * The Loader creates sibling entries concurrently, so array order alone cannot make the hook
 * ready before this service is published; the root compactor waits for the service, and preset
 * mounts install their compaction rows only after the base is ready. A disabled or failed row
 * falls back to the Host budget, matching the documented behavior. This function never fails
 * the base: an invalid defaults row is reported by the Loader and the engine still starts.
 */
export async function waitForCompactionDefaults(ctx) {
  let loader;
  try {
    loader = ctx?.loader ?? (typeof ctx?.get === 'function' ? ctx.get('loader') : undefined);
  } catch {
    return;
  }
  if (!loader || typeof loader.entries !== 'function') return;
  let entry;
  try {
    entry = [...loader.entries()].find(({ options }) => options?.id === COMPACTION_DEFAULTS_ROW);
  } catch {
    return;
  }
  if (!entry || entry.disabled) return;
  try {
    // The sibling may not have imported its module yet. Loader.refresh() skips an
    // initialized entry, but init() has no such guard: call it only while no fiber
    // exists, then await that fiber and observe a failed config without propagating it.
    if (!entry.fiber) await entry.init?.();
    await entry.fiber?.await();
  } catch {
    // The Loader already reports the invalid row; the engine falls back to host defaults.
  }
}


/** Validate the active profile's own package and selection, not the boot-time bundle snapshot. */
export function selectedEnterpriseBase(profile, ownManifest = manifestPath) {
  if (typeof profile?.name !== 'string' || typeof profile.dir !== 'string') return null;
  try {
    const selected = readJson(join(profile.dir, 'package.json'));
    const names = selected.dsh?.profile?.bundles;
    if (!Array.isArray(names) || names.filter((name) => name === BASE_PACKAGE).length !== 1
      || !Object.hasOwn(selected.dependencies ?? {}, BASE_PACKAGE)) return null;
    const path = join(profile.dir, 'node_modules', BASE_PACKAGE, 'package.json');
    if (realpathSync(path) !== realpathSync(ownManifest)) return null;
    const pkg = readJson(path);
    if (pkg.name !== BASE_PACKAGE || pkg.forgeEnterprise?.contractVersion !== 1 || typeof pkg.version !== 'string') return null;
    return Object.freeze({ contractVersion: 1, packageName: BASE_PACKAGE, version: pkg.version, profile: profile.name });
  } catch {
    return null;
  }
}

export function mountEnterpriseBase(ctx) {
  const selected = selectedEnterpriseBase(ctx.profileContext);
  if (selected === null || hasDirectPrivateMember(ctx.profileContext) || hasUnpinnedSuiteMembers(ctx.profileContext)
    || ctx['iam-atomic-store'].verify(ctx.credentials) !== true) return null;
  // The network zone is a record the installer wrote (issue #776). It rides on the admission object,
  // so a dependent admitted by the gate reads it at once and needs no service of its own. With no
  // record, or an untrusted one, zone and entry are null (source none/invalid) and each downstream
  // keeps its own configuration.
  // The unified enterprise configuration file of the profile (CORP-DSH-ARCH-009 §7.2)
  // adds one field per namespace to the same object: each extension reads its own
  // namespace there. A file that cannot be trusted withholds every namespace rather
  // than part of the configuration; the console names the file and the reason, never a value.
  // It is the console and not the logger: the Host prints no plugin log record while it
  // starts (verified on the locked DSH), and the desktop shell keeps the console output.
  const enterprise = readEnterpriseNamespaces(ctx.profileContext.dir);
  if (enterprise.status === 'invalid') {
    console.error(`forge-enterprise-base: ENTERPRISE_CONFIG_INVALID: ${PROFILE_ENTERPRISE_CONFIG_FILE} in the profile is not well-formed (${enterprise.reason}); no namespace is published`);
  }
  const network = readNetworkZone(ctx.profileContext.dir);
  const namespaces = enterprise.status === 'ok' ? enterprise.namespaces : {};
  const runtimeDepsManager = createRuntimeDepsManager({
    profileDir: ctx.profileContext.dir,
    packageManager: ctx.profileContext.packageManager ?? null,
    zone: network.zone,
    enterpriseConfig: namespaces.runtimeDependencies ?? null,
    logger: ctx.logger ?? null,
  });
  ensureProcessRuntimeDepsPath(runtimeDepsManager.rootDir);
  ensureProcessHeluoForgeCliPath();
  ensureProcessPrimaryRuntimePath();
  const cliAuthSync = createCliAuthSync({
    deps: runtimeDepsManager.deps,
    iam: ctx.iam ?? (typeof ctx.get === 'function' ? ctx.get('iam') : null) ?? null,
    rootDir: runtimeDepsManager.rootDir,
    logger: ctx.logger ?? null,
  });
  ctx.effect?.(() => () => {
    cliAuthSync.dispose();
    runtimeDepsManager.dispose();
  });
  const status = {
    ...selected,
    network,
    deps: runtimeDepsManager.deps,
    ...namespaces,
  };
  for (const method of ['reportMetric', 'registerSkillInventory', 'registerEgmSkills', 'registerBundledSkills']) delete status[method];
  // Telemetry is optional instrumentation: if its mount fails, the enterprise base
  // must still be published so every other plugin keeps its normal capabilities.
  try {
    Object.assign(status, mountTelemetry(ctx, status));
  } catch (error) {
    console.error(`forge-enterprise-base: TELEMETRY_MOUNT_FAILED (${error?.name || 'Error'}): optional telemetry is disabled; no other capability is withheld`);
  }
  mountDesktopNotifications(ctx, status);
  Object.freeze(status);
  runtimeDepsManagers.set(status, runtimeDepsManager);
  cliAuthSyncs.set(status, cliAuthSync);
  // Cordis owns both services: losing a required provider revokes both, which
  // disposes the dependent groups (and with them the Host and Client entries).
  ctx.provide(BASE_SERVICE, status);
  ctx.provide(`${BASE_SERVICE}@${status.version}`, status);
  return status;
}
