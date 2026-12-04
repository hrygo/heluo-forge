// pnpm 11's profile-local resolution transaction. No disk settings are installed.
import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

import { BASE_PACKAGE as base, PRIVATE_MEMBERS } from './base.mjs';
const profileDir = process.env.FORGE_MANAGED_PROFILE_DIR;
const delegatedPath = process.env.FORGE_DELEGATED_GLOBAL_PNPMFILE;
const loaded = delegatedPath === undefined ? {} : delegatedPath.endsWith('.mjs')
  ? await import(pathToFileURL(delegatedPath).href)
  : createRequire(import.meta.url)(delegatedPath);
const delegated = loaded.default ?? loaded;
export const { finders, resolvers, fetchers } = delegated;

function pin(lockfile) {
  const root = lockfile?.importers?.['.'];
  const ref = root?.dependencies?.[base];
  const specifier = root?.specifiers?.[base];
  if (typeof ref !== 'string' || typeof specifier !== 'string') return null;
  const resolution = lockfile.packages?.[ref.startsWith('@') ? ref : `${base}@${ref}`]?.resolution;
  if (resolution === undefined) return null;
  return { ref, specifier, resolution };
}

const refuse = () => { throw new Error('FORGE_MANAGED_PACKAGE: use the employee installer to replace the enterprise base'); };
let active = false;
let before;
export const hooks = {
  ...delegated.hooks,
  preResolution(options, logger) {
    active = profileDir !== undefined && realpathSync(options.lockfileDir) === profileDir;
    before = active ? structuredClone(pin(options.wantedLockfile)) : undefined;
    if (active && before === null) refuse();
    return delegated.hooks?.preResolution?.(options, logger);
  },
  async afterAllResolved(lockfile, context) {
    const resolved = delegated.hooks?.afterAllResolved ? await delegated.hooks.afterAllResolved(lockfile, context) : lockfile;
    if (active && !isDeepStrictEqual(before, pin(resolved))) refuse();
    const direct = resolved?.importers?.['.']?.specifiers;
    if (active && PRIVATE_MEMBERS.some(name => Object.hasOwn(direct ?? {}, name))) {
      throw new Error('FORGE_INTERNAL_PACKAGE: base members are shipped only inside the enterprise base');
    }
    return resolved;
  },
};
