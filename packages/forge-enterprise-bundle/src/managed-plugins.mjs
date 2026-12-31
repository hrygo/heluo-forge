import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BASE_PACKAGE, hasDirectPrivateMember, selectedEnterpriseBase } from './base.mjs';
import { configureManagedPnpm } from './managed-pnpm.mjs';

export const name = 'forge-enterprise-management';
export const inject = ['profileContext', 'loader'];
const manager = '@deepseek-ai/dsh-plugin-manager';
const receiptFile = '.heluo-enterprise-install.json';
const pin = new URL('../package.json', import.meta.url);
const digest = /^[a-f0-9]{64}$/u;
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
export const ownedRows = new Map([
  ['heluo-enterprise-management', `${BASE_PACKAGE}/managed-plugins`],
  ['heluo-enterprise-base', BASE_PACKAGE],
  ['heluo-iam', '@heluo/forge-core-iam'],
  ['heluo-policy', '@heluo/forge-core-policy'],
  ['heluo-brand', '@heluo/forge-core-brand'],
  ['heluo-credentials-keychain', '@heluo/forge-core-credentials-keychain'],
  ['heluo-compaction-defaults', `${BASE_PACKAGE}/compaction-defaults`],
]);

// These are the exact official modules disabled by the exclusive enterprise
// patch, not a wildcard over the upstream distribution.
export const exclusiveRows = new Map([
  ['deepseek-account', '@deepseek-ai/dsh-deepseek-account'],
  ['ui-settings-account', '@deepseek-ai/dsh-client-ui-settings-account'],
  ['llm-deepseek-account', '@deepseek-ai/dsh-llm-deepseek-account'],
  ['llm-deepseek', '@deepseek-ai/dsh-llm-deepseek-api-key'],
  ['llm-pi-ai', '@deepseek-ai/dsh-llm-pi-ai'],
  ['ui-settings-models', '@deepseek-ai/dsh-client-ui-settings-models'],
  ['credentials', '@deepseek-ai/dsh-credentials-local'],
]);

function exclusiveModuleNames(entries) {
  const seen = new Set();
  const modules = [];
  for (const { id, name, disabled } of entries) {
    if (!exclusiveRows.has(id)) continue;
    if (seen.has(id) || name !== exclusiveRows.get(id) || disabled !== true) {
      throw new Error('official-disablement-unverified');
    }
    seen.add(id);
    modules.push(name);
  }
  if (modules.length === 0) throw new Error('official-disablement-unverified');
  return modules;
}

function managedEligibility(profile) {
  const base = selectedEnterpriseBase(profile);
  if (base === null || !existsSync(join(profile.dir, receiptFile))) return { reason: 'unmanaged-profile' };
  const receipt = readJson(join(profile.dir, receiptFile));
  const build = readJson(pin).forgeEnterprise;
  const runtime = readJson(profile.installAnchor);
  if (receipt.schema !== 1 || receipt.package !== BASE_PACKAGE || receipt.version !== base.version
    || !digest.test(receipt.tarballSha256) || !digest.test(receipt.installedTreeSha256)
    || receipt.forgeEnterprise?.contractVersion !== build?.contractVersion
    || receipt.forgeEnterprise?.verifiedDsh !== build?.verifiedDsh
    || receipt.forgeEnterprise?.verifiedPnpm !== build?.verifiedPnpm) return { reason: 'receipt-not-verified' };
  // Compatibility is checked before any process-local native registry change.
  if (runtime.name !== '@deepseek-ai/dsh' || !build?.verifiedDsh || runtime.version !== build.verifiedDsh) {
    return { reason: 'unverified-host-version' };
  }
  if (hasDirectPrivateMember(profile)) {
    return { reason: 'private-member-installed-directly' };
  }
  if (!existsSync(join(profile.dir, 'pnpm-lock.yaml'))) return { reason: 'package-lock-missing' };
  return { runtimeVersion: runtime.version, pnpmVersion: build.verifiedPnpm };
}

function registryFor(profile) {
  const host = createRequire(profile.installAnchor);
  const fromManager = createRequire(host.resolve(manager));
  const { PROTECTED_PLUGINS } = fromManager('@deepseek-ai/dsh-official-bundles');
  if (!(PROTECTED_PLUGINS instanceof Set) || !PROTECTED_PLUGINS.has(manager)) throw new Error('native-registry-unavailable');
  const { composeEntries, loadProfileDirectory } = host('@deepseek-ai/dsh-app-boot');
  const { layers } = loadProfileDirectory('dsh', profile.dir, profile.installAnchor, { userLayer: false });
  const own = layers.filter(({ packageName }) => packageName === BASE_PACKAGE);
  if (own.length !== 1) throw new Error('enterprise-layer-not-unique');
  if ([...exclusiveRows.keys()].some(id => !own[0].patches.some(row => row.id === id && row.disabled === true))) throw new Error('exclusive-layer-not-verified');
  const inserted = composeEntries([own[0].patches.filter((patch) => patch.insert !== undefined)]);
  const names = new Map(inserted.map(({ id, name }) => [id, name]));
  if ([...ownedRows].some(([id, name]) => names.get(id) !== name)) throw new Error('enterprise-layer-not-verified');
  return { native: PROTECTED_PLUGINS, fromManager };
}

export async function apply(ctx) {
  let restore;
  let nativeRegistryActive = false;
  const report = (fields) => ctx.provide('forgeManagedProtection', Object.freeze(fields));
  try {
    const eligibility = managedEligibility(ctx.profileContext);
    if (eligibility.reason !== undefined) {
      report({ state: 'unverified', reason: eligibility.reason });
      return;
    }
    const entries = [...ctx.loader.entries()].map(({ options }) => options);
    const official = exclusiveModuleNames(entries);
    const { native, fromManager } = registryFor(ctx.profileContext);
    // The native manager positively caches protected bundles for its lifetime.
    // Keep the exact row protection even when the separate replacement guard fails.
    for (const moduleName of [...ownedRows.values(), ...official]) native.add(moduleName);
    nativeRegistryActive = true;
    const pnpmCommand = entries.find(row => row.name === manager)?.config?.pnpmCommand;
    if (ctx.profileContext.packageManager == null && pnpmCommand !== undefined && pnpmCommand !== 'pnpm') {
      report({ state: 'unavailable', reason: 'package-manager-command-unverified', nativeRegistryActive });
      return;
    }
    // Use the same executable resolution as the pinned native manager,
    // including Windows pnpm shims; do not introduce a second tool dependency.
    const { execa } = await import(pathToFileURL(fromManager.resolve('execa')).href);
    restore = await configureManagedPnpm(ctx.profileContext, eligibility.pnpmVersion, execa);
    ctx.effect(() => restore);
    report({ state: 'active', hostVersion: eligibility.runtimeVersion });
  } catch {
    restore?.();
    report({ state: 'unavailable', reason: 'host-management-compatibility', nativeRegistryActive });
    ctx.logger.warn('forge-enterprise: managed plugin protection unavailable; use the employee installer to repair this profile');
  }
}
