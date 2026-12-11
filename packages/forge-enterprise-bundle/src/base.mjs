import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { PROFILE_ENTERPRISE_CONFIG_FILE } from '@heluo/forge-core-iam/enterprise-config';
import { readEnterpriseNamespaces } from './namespaces.mjs';
import { readNetworkZone } from './network.mjs';

export const BASE_PACKAGE = '@heluo/forge-enterprise-bundle';
export const BASE_SERVICE = 'forgeEnterpriseBase';
export const PRIVATE_MEMBERS = Object.freeze(['@heluo/forge-core-iam', '@heluo/forge-core-policy', '@heluo/forge-core-credentials-keychain', '@heluo/forge-core-brand']);
const manifestPath = fileURLToPath(new URL('../package.json', import.meta.url));
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
export const hasDirectPrivateMember = (profile) => PRIVATE_MEMBERS.some(name => existsSync(join(profile.dir, 'node_modules', name, 'package.json')));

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
    || ctx['iam-atomic-store'].verify(ctx.credentials) !== true) return;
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
  const status = Object.freeze({
    ...selected,
    network: readNetworkZone(ctx.profileContext.dir),
    ...(enterprise.status === 'ok' ? enterprise.namespaces : {}),
  });
  // Cordis owns both services: losing a required provider revokes both, which
  // disposes the dependent groups (and with them the Host and Client entries).
  ctx.provide(BASE_SERVICE, status);
  ctx.provide(`${BASE_SERVICE}@${status.version}`, status);
}
