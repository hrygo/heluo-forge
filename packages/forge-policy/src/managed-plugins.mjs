import { createRequire } from 'node:module';
import { configureManagedPackageOperations } from './managed-pnpm.mjs';

const MANAGER = '@deepseek-ai/dsh-plugin-manager';
const BASE_BUNDLE = '@heluo/forge-enterprise';
const ENGINEERING_BUNDLE = '@heluo/forge-engineering';

function moduleNames(rows) {
  return rows.flatMap(row => row.group && Array.isArray(row.config)
    ? moduleNames(row.config) : [row.name]);
}

export function registerManagedProfile(profile) {
  // Resolve from the native manager so the adapter uses the same module instance
  // under npm, pnpm and the installed desktop archive.
  const load = createRequire(createRequire(profile.installAnchor).resolve(MANAGER));
  const { PROTECTED_PLUGINS } = load('@deepseek-ai/dsh-official-bundles');
  if (!(PROTECTED_PLUGINS instanceof Set) || !PROTECTED_PLUGINS.has(MANAGER)) {
    throw new Error('forge: native plugin protection registry is unavailable');
  }

  const { composeEntries, loadProfileDirectory } = load('@deepseek-ai/dsh-app-boot');
  const { layers } = loadProfileDirectory('dsh', profile.dir, profile.installAnchor, { userLayer: false });
  const baseSelected = layers.some(layer => layer.packageName === BASE_BUNDLE);
  // A host runs one profile per process. The native manager also remembers
  // protected bundles for the life of its instance, so registration is monotonic.
  for (const layer of layers) {
    if (layer.packageName !== BASE_BUNDLE && !(baseSelected && layer.packageName === ENGINEERING_BUNDLE)) continue;
    for (const name of moduleNames(composeEntries([layer.patches]))) {
      if (typeof name === 'string') PROTECTED_PLUGINS.add(name);
    }
  }
  return baseSelected;
}

export function protectManagedProfile(profile) {
  const baseSelected = registerManagedProfile(profile);
  configureManagedPackageOperations(profile);
  return baseSelected;
}

export function applyManagedProfile(ctx) {
  const profile = ctx.profileContext;
  if (protectManagedProfile(profile)) ctx.provide('forgeEnterpriseBase', true);
  // Register the optional suite when the manager applies a saved bundle selection.
  ctx.on('plugin-manager/changed', () => registerManagedProfile(profile));
}
