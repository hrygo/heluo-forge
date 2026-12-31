/** Product release roles. New Forge bundles inherit the hard-base rule. */
export const ENTERPRISE_BASE = '@heluo/forge-enterprise-bundle';
export const BUILD_TIME_UI_SDK = '@heluo/forge-ui';
export const LEGACY_MARKET = '@heluo/forge-plugin-market';
export const INTERNAL_MEMBERS = Object.freeze([
  '@heluo/forge-core-brand',
  '@heluo/forge-core-credentials-keychain',
  '@heluo/forge-core-iam',
  '@heluo/forge-core-policy',
]);
export const ENGINEERING_SUITE = '@heluo/forge-engineering-bundle';
const suiteMembers = new Set(['@heluo/forge-plugin-devops', '@heluo/forge-plugin-gitee']);
// DSH resolves these from the owning bundle patch. Check only the two known paths;
// arbitrary relative rows are not workspace or release dependencies.
export const embeddedSuiteEntries = Object.freeze(Object.fromEntries([...suiteMembers].map(name => [
  name, `./node_modules/${name}/src/index.mjs`,
])));
export function patchMemberName(owner, name) {
  if (owner !== ENGINEERING_SUITE) return name;
  return Object.keys(embeddedSuiteEntries).find(key => embeddedSuiteEntries[key] === name) ?? name;
}
const existingConsumers = new Set([...suiteMembers, ENGINEERING_SUITE, '@heluo/forge-plugin-devops-workbench', '@heluo/forge-plugin-experts', '@heluo/forge-plugin-skills-manager', '@heluo/forge-plugin-xiaoyuan']);
const exact = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u;

export const exactEnterpriseVersion = (value) => typeof value === 'string' && exact.test(value);

export function forgePackageRole(pkg) {
  const name = pkg?.name;
  if (name === ENTERPRISE_BASE) return 'base';
  if (name === BUILD_TIME_UI_SDK) return 'build-only';
  if (name === LEGACY_MARKET) return 'historical';
  if (INTERNAL_MEMBERS.includes(name)) return 'internal';
  if (existingConsumers.has(name) || (name?.startsWith?.('@heluo/forge-') && pkg.dsh !== undefined)) return 'consumer';
}

export function forgeReleaseRootError(pkg) {
  const role = forgePackageRole(pkg);
  return role === 'internal' || role === 'historical' || role === 'build-only' ? `${pkg.name} (${role}) must not be a release root` : null;
}

export function hasEnterpriseContract(pkg) {
  return pkg?.name === ENTERPRISE_BASE && pkg.forgeEnterprise?.contractVersion === 1 && exactEnterpriseVersion(pkg.forgeEnterprise.verifiedDsh) && exactEnterpriseVersion(pkg.forgeEnterprise.verifiedPnpm);
}

/** Validate the same dependency boundary for source and independently read tarballs. */
export function forgeDependencyErrors(label, pkg, { source = false, root = false, packed = [] } = {}) {
  const errors = [];
  if (pkg?.name !== BUILD_TIME_UI_SDK) {
    for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
      if (pkg?.[field]?.[BUILD_TIME_UI_SDK] !== undefined) {
        errors.push(`${label}: ${BUILD_TIME_UI_SDK} is a build-time-only SDK and must not appear in ${field}; move it to devDependencies ("workspace:*") and inline it via @heluo/forge-ui/build`);
      }
    }
    if (['bundledDependencies', 'bundleDependencies'].some((field) => Array.isArray(pkg?.[field]) && pkg[field].includes(BUILD_TIME_UI_SDK))
      || packed.some((path) => path.includes(`node_modules/${BUILD_TIME_UI_SDK}/`))) {
      errors.push(`${label}: ${BUILD_TIME_UI_SDK} must not be bundled or packed into runtime artifacts; inline it at build time via @heluo/forge-ui/build`);
    }
    if (source && pkg?.devDependencies?.[BUILD_TIME_UI_SDK] !== undefined && pkg.devDependencies[BUILD_TIME_UI_SDK] !== 'workspace:*') {
      errors.push(`${label}: devDependencies.${BUILD_TIME_UI_SDK} must use "workspace:*"`);
    }
  }
  const role = forgePackageRole(pkg);
  if (role === undefined) return errors;
  if (root) {
    const refusal = forgeReleaseRootError(pkg);
    if (refusal !== null) errors.push(`${label}: ${refusal}`);
  }
  if (role === 'build-only') {
    if (pkg.dsh !== undefined) errors.push(`${label}: ${BUILD_TIME_UI_SDK} (build-only) must not declare a dsh manifest; keep it build-time-only`);
    for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
      if (Object.keys(pkg[field] ?? {}).length > 0) errors.push(`${label}: ${BUILD_TIME_UI_SDK} (build-only) must keep zero runtime ${field}`);
    }
    for (const field of ['bundledDependencies', 'bundleDependencies']) {
      if (Array.isArray(pkg[field]) && pkg[field].length > 0) errors.push(`${label}: ${BUILD_TIME_UI_SDK} (build-only) must not declare ${field}`);
    }
  }
  if (role === 'internal' && pkg.dsh?.bundle !== undefined) errors.push(`${label}: enterprise base member must not declare a bundle`);
  if (role === 'consumer' && (source || root) && pkg.dsh?.bundle === undefined) errors.push(`${label}: downstream release must declare a bundle`);
  const spec = pkg.peerDependencies?.[ENTERPRISE_BASE];
  if (role === 'consumer') {
    if (source ? spec !== 'workspace:*' : !exactEnterpriseVersion(spec)) {
      errors.push(`${label}: enterprise base must be a required peer pinned to the ${source ? 'workspace' : 'matching enterprise release version'}`);
    }
    const optional = pkg.peerDependenciesMeta?.[ENTERPRISE_BASE]?.optional;
    if (optional !== undefined && optional !== false) errors.push(`${label}: enterprise base peer cannot be optional`);
  } else if (spec !== undefined) {
    errors.push(`${label}: enterprise base cannot depend on itself or be a peer of a base member`);
  }
  const dependencies = Object.keys(pkg.dependencies ?? {});
  if (role === 'base' && (pkg.forgeEnterprise !== undefined || (source && pkg.dsh?.bundle !== undefined))) {
    if (source ? pkg.forgeEnterprise?.contractVersion !== 1 : pkg.forgeEnterprise !== undefined && !hasEnterpriseContract(pkg)) errors.push(`${label}: enterprise base is missing the verified Host contract`);
    if (dependencies.length !== INTERNAL_MEMBERS.length || INTERNAL_MEMBERS.some((name) => !dependencies.includes(name))) {
      errors.push(`${label}: enterprise base may carry only its four internal members`);
    }
    for (const field of ['peerDependencies', 'optionalDependencies', 'devDependencies']) {
      if (Object.keys(pkg[field] ?? {}).some((name) => name.startsWith('@heluo/forge-') && !INTERNAL_MEMBERS.includes(name))) {
        errors.push(`${label}: enterprise base must not depend on downstream packages (${field})`);
      }
    }
  }
  if (role === 'internal' && dependencies.some((name) => name.startsWith('@heluo/forge-') && !INTERNAL_MEMBERS.includes(name))) {
    errors.push(`${label}: enterprise base member must not depend on downstream packages`);
  }
  for (const field of ['dependencies', 'optionalDependencies', 'devDependencies']) {
    if (pkg[field]?.[ENTERPRISE_BASE] !== undefined) errors.push(`${label}: enterprise base must never be a ${field} entry`);
  }
  if (['bundledDependencies', 'bundleDependencies'].some((field) => Array.isArray(pkg[field]) && pkg[field].includes(ENTERPRISE_BASE))
    || packed.some((path) => path.includes(`node_modules/${ENTERPRISE_BASE}/`))) {
    errors.push(`${label}: enterprise base must never be bundled into another package`);
  }
  if (role === 'consumer') {
    for (const name of INTERNAL_MEMBERS) {
      if (['dependencies', 'optionalDependencies', 'devDependencies', 'peerDependencies'].some((field) => pkg[field]?.[name] !== undefined)
        || packed.some((path) => path.includes(`node_modules/${name}/`))) {
        errors.push(`${label}: use the enterprise base service instead of copying ${name}`);
      }
    }
    const extraLayer = /^cordis\.patch\..+\.ya?ml$/u;
    if ([...(Array.isArray(pkg.files) ? pkg.files : []), ...packed].some(path => extraLayer.test(path))) {
      errors.push(`${label}: downstream release must not ship extra patch layers`);
    }
    const embedded = [...dependencies, ...(Array.isArray(pkg.bundledDependencies) ? pkg.bundledDependencies : [])];
    if (embedded.some((name) => name.startsWith('@heluo/forge-') && !(pkg.name === ENGINEERING_SUITE && suiteMembers.has(name)))) {
      errors.push(`${label}: only the engineering suite may carry DOP/Gitee downstream members`);
    }
  }
  return errors;
}
