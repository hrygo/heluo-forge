import { createRequire } from 'node:module';

const MANAGER = '@deepseek-ai/dsh-plugin-manager';
const MANAGED_MODULES = Object.freeze([
  '@heluo/forge-brand',
  '@heluo/forge-credentials-keychain',
  '@heluo/forge-devops',
  '@heluo/forge-engineering',
  '@heluo/forge-engineering/issue-delivery-skill',
  '@heluo/forge-enterprise/compaction-defaults',
  '@heluo/forge-gitee',
  '@heluo/forge-iam',
  '@heluo/forge-policy',
]);

export function registerManagedPlugins(installAnchor) {
  // Resolve from the native manager so the adapter uses the same module instance
  // under npm, pnpm and the installed desktop archive.
  const manager = createRequire(installAnchor).resolve(MANAGER);
  const { PROTECTED_PLUGINS } = createRequire(manager)('@deepseek-ai/dsh-official-bundles');
  if (!(PROTECTED_PLUGINS instanceof Set) || !PROTECTED_PLUGINS.has(MANAGER)) {
    throw new Error('forge: native plugin protection registry is unavailable');
  }

  // A host runs one profile per process. The native manager also remembers
  // protected bundles for the life of its instance, so registration is monotonic.
  for (const moduleName of MANAGED_MODULES) PROTECTED_PLUGINS.add(moduleName);
}
