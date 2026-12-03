import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const MANAGED_BUNDLES = new Set(['@heluo/forge-enterprise', '@heluo/forge-engineering']);
const protectedResolutions = new Map();
const delegatedPath = process.env.FORGE_DELEGATED_GLOBAL_PNPMFILE;
const delegated = delegatedPath === undefined ? {} : delegatedPath.endsWith('.mjs')
  ? await import(pathToFileURL(delegatedPath).href)
  : createRequire(import.meta.url)(delegatedPath);

export const { finders, resolvers, fetchers } = delegated;

function dependency(lockfile, name) {
  const importer = lockfile?.importers?.['.'];
  const ref = importer?.dependencies?.[name];
  if (typeof ref !== 'string') return undefined;
  const specifier = importer.specifiers?.[name];
  if (ref.startsWith('link:')) return { ref, specifier };
  // Hooks receive pnpm's internal lockfile, with string refs and separate specifiers.
  const key = ref.startsWith('@') ? ref : `${name}@${ref}`;
  const resolution = lockfile.packages?.[key]?.resolution;
  return resolution === undefined ? undefined : { ref, specifier, resolution };
}

export const hooks = {
  ...delegated.hooks,
  preResolution(options, logger) {
    const { lockfileDir, wantedLockfile } = options;
    const manifest = JSON.parse(readFileSync(join(lockfileDir, 'package.json'), 'utf8'));
    protectedResolutions.clear();
    for (const name of manifest.dsh?.profile?.bundles ?? []) {
      if (!MANAGED_BUNDLES.has(name) || !Object.hasOwn(manifest.dependencies ?? {}, name)) continue;
      const record = dependency(wantedLockfile, name);
      if (record === undefined) throw new Error('FORGE_MANAGED_PACKAGE: selected enterprise bundle is missing from the lockfile');
      protectedResolutions.set(name, structuredClone(record));
    }
    return delegated.hooks?.preResolution?.(options, logger);
  },
  async afterAllResolved(lockfile, context) {
    const resolved = delegated.hooks?.afterAllResolved ? await delegated.hooks.afterAllResolved(lockfile, context) : lockfile;
    for (const [name, before] of protectedResolutions) {
      if (!isDeepStrictEqual(before, dependency(resolved, name))) {
        throw new Error('FORGE_MANAGED_PACKAGE: enterprise bundles are maintained by the employee installer');
      }
    }
    return resolved;
  },
};
