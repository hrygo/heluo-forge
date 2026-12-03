import { createRequire } from 'node:module';
import { configureManagedPackageOperations } from './managed-pnpm.mjs';

const MANAGER = '@deepseek-ai/dsh-plugin-manager';
const MANAGED_BUNDLES = new Set(['@heluo/forge-enterprise', '@heluo/forge-engineering']);

function moduleNames(rows) {
  return rows.flatMap(row => row.group && Array.isArray(row.config)
    ? [row.name, ...moduleNames(row.config)] : [row.name]);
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
  // A host runs one profile per process. The native manager also remembers
  // protected bundles for the life of its instance, so registration is monotonic.
  for (const layer of layers) {
    if (!MANAGED_BUNDLES.has(layer.packageName)) continue;
    for (const name of moduleNames(composeEntries([layer.patches]))) {
      if (typeof name === 'string') PROTECTED_PLUGINS.add(name);
    }
  }
}

export function protectManagedProfile(profile) {
  registerManagedProfile(profile);
  configureManagedPackageOperations(profile);
}

export function applyManagedProfile(ctx) {
  const profile = ctx.profileContext;
  protectManagedProfile(profile);
  // Older supported bundles have no registration entry of their own.
  ctx.on('plugin-manager/changed', () => registerManagedProfile(profile));
}
