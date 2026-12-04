import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const BASE_PACKAGE = '@heluo/forge-enterprise-bundle';
export const BASE_SERVICE = 'forgeEnterpriseBase';
export const PRIVATE_MEMBERS = Object.freeze(['@heluo/forge-core-iam', '@heluo/forge-core-policy', '@heluo/forge-core-credentials-keychain', '@heluo/forge-core-brand']);
const manifestPath = fileURLToPath(new URL('../package.json', import.meta.url));
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
export const hasDirectPrivateMember = (profile) => PRIVATE_MEMBERS.some(name => existsSync(join(profile.dir, 'node_modules', name, 'package.json')));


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
  const status = selectedEnterpriseBase(ctx.profileContext);
  if (status === null || hasDirectPrivateMember(ctx.profileContext) || ctx['iam-atomic-store'].verify(ctx.credentials) !== true) return;
  // Cordis owns both services: losing a required provider revokes both, which
  // disposes the dependent groups (and with them the Host and Client entries).
  ctx.provide(BASE_SERVICE, status);
  ctx.provide(`${BASE_SERVICE}@${status.version}`, status);
}
