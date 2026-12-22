/**
 * Release configuration keys (CORP-DSH-PLAN-026 §4.0, CORP-DSH-ENG-005 §4).
 *
 * Every key is declared once, in `services/forge-desktop/enterprise-config.mjs`. This
 * module aggregates that declaration for the maker, `check:repo` and the contract
 * report, and checks the declaration when it loads. A key has one name only: its path
 * in the release configuration document, as `plugin.iam.clientId`. No environment
 * variable name and no hand-written key table lives anywhere else.
 *
 * The values reach the employee build from one of two sources: the release configuration
 * document, which is the value of the `HELUO_RELEASE_CONFIG` Secret and the only source the
 * workflow uses, given as a file; or a configuration snapshot that was already judged. Both
 * become the same record of paths and strings, so every rule below judges them alike.
 *
 * Which extensions the package carries, and in which networks, comes from none of them: it is
 * the repository's build configuration, `deploy/build.json` of the checkout being built. The
 * list says what the tag ships and changes with the code, under review; the document holds the
 * enterprise's values. The build lays the two into one record, and the record is scoped to the
 * list before it is judged: a value whose extension does not ship is left out, not refused.
 *
 * The document alone is grouped (CORP-DSH-ENG-005 §4.3): two parts, `common` for what belongs
 * to no plugin and `plugin` for the plugins' own values, a section per namespace under its part,
 * and under it each key at the path its declaration names. A secret sits in no field: it is
 * written in the `secrets` group of the block it belongs to and delivered under a reference
 * that follows from its place. The parser lays the sections out into the record of paths;
 * `releaseDocumentOf` lays the record back into parts and sections, which is what the skeleton
 * and the staged file are written as. A refusal names the path.
 *
 * `plugin.iam.secrets.clientSecret` never enters the patch layer: it travels beside the plugin
 * tarball for first-run provisioning. The desktop keys and the network zone keys never enter a
 * patch layer either: the employee build writes them into the package's unified configuration
 * file, which the shell and the installer read.
 *
 * The Nacos keys are read from the skill manager's own configuration file: they are declared
 * with a `legacy` marker and are listed apart from the declared keys. The Xiaoyuan keys are
 * declared like the others; its validator is run by the employee build, which is the only
 * build that reads them (`scripts/build-employee-package.mjs`), so this module does not load
 * that plugin.
 */
import { createPublicKey } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { CONFIG_FIELDS } from '../../packages/forge-core-iam/src/config.mjs';
import { ENTERPRISE_CONFIG, extensionDirectoryOf, extensionZonesPath } from '../../services/forge-desktop/enterprise-config.mjs';
import { trustedOpenRegistrationOf } from '../../services/forge-desktop/src/first-run.mjs';

/** An extension's zone key where it sits in the `build` section: `forge-plugin-skills-manager` gives `extensionZones.forge-plugin-skills-manager`. */
export { extensionDirectoryOf, extensionZonesPath };

/**
 * The repository's build configuration: the file of a checkout that states which desktop
 * extensions its employee package carries and in which networks. It is the one exception to
 * the values living in the Secret: the list is no credential and no intranet address, and it
 * is to change with the code, under review.
 */
export const BUILD_CONFIG_PATH = 'deploy/build.json';
/** How a refusal names a key of the build configuration: the file, then the key's place in its `build` section. */
export const buildConfigKey = (sectionPath) => `${BUILD_CONFIG_PATH}: build.${sectionPath}`;

/** Namespaces that hold keys, in the order every list below is built. */
const NAMESPACE_ORDER = Object.freeze(['iam', 'xiaoyuan', 'skillsManager', 'docs', 'telemetry', 'desktop', 'network', 'pluginMarket', 'runtimeDependencies', 'packageSources', 'build']);

// `allowInsecureHttp` is the one IAM field the plugin's configuration does not list: it
// is a maker-side switch kept in the configuration snapshot and written into the patch
// as `allowInsecureClientAuthHttp`.
const IAM_MAKER_FIELDS = new Set(['allowInsecureHttp']);

const SENSITIVITIES = ['public', 'private', 'secret'];
const KINDS = ['url', 'host', 'path', 'integer', 'boolean', 'enum', 'list', 'mapping', 'text'];
const NAMESPACE_NAME = /^[a-z][A-Za-z0-9]*$/u;
/** A section of the document: lower case, a dash between words, the way a role is named. */
const SECTION_NAME = /^[a-z][A-Za-z0-9]*(?:-[a-z0-9]+)*$/u;
/** The two parts of the document, in the order it is written: what belongs to no plugin, then the plugins. */
export const RELEASE_DOCUMENT_PARTS = Object.freeze(['common', 'plugin']);
/** One step of a key's path in a section: a field's name, or a role's. */
const PATH_STEP = /^[A-Za-z0-9][A-Za-z0-9_-]*$/u;

/** The steps of a document path, or undefined when it is not one. */
const pathSteps = (path) => (typeof path === 'string' && path.split('.').every((step) => PATH_STEP.test(step)) ? path.split('.') : undefined);

/** `dev.pulsarToken` becomes `dev_pulsar_token`: a credential reference is `<namespace>_<name>`. */
const snakeCase = (text) => text.replaceAll('.', '_').replace(/([a-z0-9])([A-Z])/gu, '$1_$2').toLowerCase();

/**
 * The reference a delivered secret is stored and read under: `<namespace>_<name>`, the name being
 * the secret's place in its section with `secrets` left out (CORP-DSH-ARCH-009 §7.3).
 */
export const credentialRefOf = (namespace, field) => `${snakeCase(namespace)}_${snakeCase(field)}`;
/** The file it travels in under `secrets/`: the reference with dashes. */
export const deliveredSecretFileOf = (namespace, field) => `${credentialRefOf(namespace, field).replaceAll('_', '-')}.txt`;

/**
 * The group a block of a section keeps its secrets in, and nothing else. A secret is written
 * nowhere else in the document: one that belongs to a network sits in that network's group, as in
 * `dev.secrets.pulsarToken`, and one that belongs to the plugin as a whole in the `secrets` of its
 * section. Everything around it is the plugin's configuration as it is written.
 */
export const RELEASE_SECRETS = 'secrets';

const ROLE_NAME = /^[a-z0-9][a-z0-9-]*$/u;
const EXTENSION_ZONE_PATH = /^extensionZones\.[a-z0-9]+(?:-[a-z0-9]+)*$/u;

/** The name a namespace's section has in the document: the namespace's own, unless it says otherwise. */
const sectionNameOf = (namespace) => ENTERPRISE_CONFIG[namespace].section ?? namespace;

/**
 * The path of a key in the document: the part its namespace sits under, its section, and
 * the key's own path in that section.
 */
export const releasePathOf = (namespace, sectionPath) => `${ENTERPRISE_CONFIG[namespace].under}.${sectionNameOf(namespace)}.${sectionPath}`;
/** The place a namespace's section has in the document, as a refusal of the section names it. */
export const releaseSectionPath = (namespace) => `${ENTERPRISE_CONFIG[namespace].under}.${sectionNameOf(namespace)}`;

/**
 * The document paths of a namespace's keys, each under the path it has in its section:
 * `IAM.authMode` is `plugin.iam.authMode`. The readers name a key through these, so a
 * path is written in the declaration and nowhere else.
 */
export function releasePathsOf(namespace) {
  const keys = Object.keys(ENTERPRISE_CONFIG[namespace]?.keys ?? {});
  return Object.freeze(Object.fromEntries(keys.map((sectionPath) => [sectionPath, releasePathOf(namespace, sectionPath)])));
}

const BUILD_PATHS = releasePathsOf('build');
/** The path that lists the desktop extensions an employee package carries. */
export const DESKTOP_EXTENSIONS_PATH = BUILD_PATHS.desktopExtensions;
/** The path that lists the desktop extensions an employee package carries but does not enable after installation. */
export const DISABLED_EXTENSIONS_PATH = BUILD_PATHS.disabledExtensions;

/**
 * The extensions an employee package can carry besides the enterprise base: the package that
 * implements it, the plugin's directory under `packages/` (how the build configuration names it),
 * the role (the short name of its row in the package's manifest and of its `<role>-plugin/`
 * directory), and whether it can be limited to networks.
 */
export const DESKTOP_EXTENSION_REGISTRY = Object.freeze(ENTERPRISE_CONFIG.build.extensions.map((entry) => Object.freeze({
  zoneKey: true, ...entry, directory: extensionDirectoryOf(entry.package),
})));
/** Extensions installed through dedicated assembly channels rather than the standalone desktop extension batch. */
const DISABLED_EXTENSION_EXCLUSIONS = new Set(['forge-engineering-bundle', 'forge-plugin-xiaoyuan']);

/**
 * The paths that decide which extensions an employee package carries and whether they are enabled,
 * each under its name: the list, the disabled list, then a zone path per registered extension that
 * can be limited to networks.
 */
export const DESKTOP_EXTENSION_CONFIG_PATHS = Object.freeze([DESKTOP_EXTENSIONS_PATH, DISABLED_EXTENSIONS_PATH,
  ...DESKTOP_EXTENSION_REGISTRY.filter(({ zoneKey }) => zoneKey).map(({ directory }) => BUILD_PATHS[extensionZonesPath(directory)])]);

/**
 * Problems of the extension registry: an extension is a package with its role, one that can be
 * limited to networks has a zone key of its own, and no zone key is left without its extension.
 */
function extensionProblems(group) {
  const keys = Object.keys(group.keys ?? {});
  const extensions = group.extensions;
  if (!Array.isArray(extensions) || extensions.length === 0) return ['build.extensions must list the extensions an employee package can carry besides the enterprise base'];
  const problems = [];
  if (!keys.includes('desktopExtensions')) problems.push('build.keys must declare desktopExtensions');
  const directories = new Set();
  const roles = new Set();
  const packages = new Set();
  for (const entry of extensions) {
    if (entry === null || typeof entry !== 'object' || typeof entry.package !== 'string' || !entry.package.startsWith('@heluo/forge-')) {
      problems.push('build.extensions: an extension names the package that implements it, as @heluo/forge-plugin-xiaoyuan');
      continue;
    }
    const name = extensionDirectoryOf(entry.package);
    if (typeof entry.role !== 'string' || !ROLE_NAME.test(entry.role)) {
      problems.push(`build.extensions: ${name}: a role is lower case with dashes`);
    } else if (roles.has(entry.role)) {
      problems.push(`build.extensions: ${name}: the role ${entry.role} is that of another extension`);
    }
    roles.add(entry.role);
    if (packages.has(entry.package)) problems.push(`build.extensions: ${entry.package} implements two roles`);
    if (directories.has(name)) problems.push(`build.extensions: ${name} is registered twice`);
    directories.add(name);
    packages.add(entry.package);
    if (entry.zoneKey !== undefined && typeof entry.zoneKey !== 'boolean') problems.push(`build.extensions: ${name} has a zoneKey that is not true or false`);
    const zonePath = extensionZonesPath(name);
    if (entry.zoneKey === false) {
      if (keys.includes(zonePath)) problems.push(`build.${zonePath}: ${name} is not limited to networks and takes no zone key`);
    } else if (!keys.includes(zonePath)) {
      problems.push(`build.extensions: ${name} has no ${zonePath}`);
    }
  }
  for (const key of keys.filter((name) => EXTENSION_ZONE_PATH.test(name))) {
    if (![...directories].some((name) => extensionZonesPath(name) === key)) problems.push(`build.${key}: no registered extension has this directory`);
  }
  return problems;
}

/**
 * Problems of the declaration itself, one per line. Pure, so that a test can hand in a
 * mutated declaration; this module refuses to load while the real one has any.
 */
export function declarationProblems(config = ENTERPRISE_CONFIG) {
  const problems = [];
  const sections = new Map();
  for (const [namespace, group] of Object.entries(config)) {
    if (!NAMESPACE_NAME.test(namespace)) problems.push(`namespace ${namespace} must be lower camel case`);
    if (group === null || typeof group !== 'object') {
      problems.push(`namespace ${namespace} must be an object with an owner and its keys`);
      continue;
    }
    // The document has two parts, common and plugin, and one section per namespace under the part the
    // namespace names, called after the namespace unless it says otherwise.
    if (!RELEASE_DOCUMENT_PARTS.includes(group.under)) problems.push(`namespace ${namespace}: say whether its section sits under common or plugin`);
    // The schema and the report show it above a section, so it is a line of text or nothing.
    if (group.description !== undefined && (typeof group.description !== 'string' || group.description.trim() === '')) {
      problems.push(`namespace ${namespace}: the description of its section is a line of text`);
    }
    const section = group.section ?? namespace;
    if (typeof section !== 'string' || !SECTION_NAME.test(section)) problems.push(`namespace ${namespace}: the section name is lower case, with a dash between words`);
    if (sections.has(section)) problems.push(`namespace ${namespace}: the section ${section} is already the section of ${sections.get(section)}`);
    sections.set(section, namespace);
    const keys = Object.entries(group.keys ?? {});
    // A namespace outside the order would drop its declared keys from every list silently.
    if (!NAMESPACE_ORDER.includes(namespace) && keys.some(([, entry]) => entry?.legacy === undefined)) {
      problems.push(`namespace ${namespace} holds declared keys but is not in the declaration order`);
    }
    const places = new Map();
    const delivered = new Map();
    for (const [path, entry] of keys) {
      const at = `${namespace}.${path}`;
      // The key is the path the value has in its section, a declared key or a legacy one: a name
      // has no second spelling, and the spelling of an environment variable is not one.
      const steps = pathSteps(path);
      if (steps === undefined) problems.push(`${at}: the key is the dot-separated path of the value in its section`);
      // Everything below reads the entry's attributes.
      if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
        problems.push(`${at}: the entry must be an object`);
        continue;
      }
      // The report is the administrator's only guidance: every key says what it means,
      // in a legacy shape or not.
      if (typeof entry.description !== 'string' || entry.description.trim() === '') problems.push(`${at}: description is required`);
      if (steps !== undefined) places.set(path, steps);
      // A key in a legacy shape is listed apart: its value is not a scalar yet, or its
      // delivery does not go through a credential reference.
      if (entry.legacy !== undefined) continue;
      if (!SENSITIVITIES.includes(entry.sensitivity)) problems.push(`${at}: sensitivity`);
      if (!KINDS.includes(entry.kind)) problems.push(`${at}: kind ${entry.kind}`);
      if (typeof entry.required !== 'boolean') problems.push(`${at}: required must be a boolean`);
      if (entry.ci === false && typeof entry.reason !== 'string') problems.push(`${at}: a key the document cannot carry says why`);
      // Where the value lands is stated once. A key that is not a secret names the configuration
      // field it fills; the build's own inputs name none. A secret fills no field: it sits in the
      // `secrets` group of the block it belongs to and is delivered under the reference that
      // follows from its place — unless the plugin's own configuration names the reference in a
      // field, which `refField` then says. The reference itself is written nowhere.
      const secret = entry.sensitivity === 'secret';
      if (entry.ref !== undefined) {
        problems.push(secret ? `${at}: a secret's reference follows from its place under secrets, or from the field refField names, so ref is not written` : `${at}: only a secret lands in a credential reference`);
      }
      if (secret) {
        if (steps !== undefined && (steps.filter((step) => step === RELEASE_SECRETS).length !== 1 || steps.at(-1) === RELEASE_SECRETS)) {
          problems.push(`${at}: a secret sits under secrets in the block it belongs to, as secrets.<name>`);
        }
        if (entry.field !== undefined) problems.push(`${at}: a secret fills no field`);
        if (entry.refField !== undefined && (typeof entry.refField !== 'string' || entry.refField === '')) {
          problems.push(`${at}: refField names the field that holds the credential reference`);
        }
        if (typeof entry.validate !== 'function') problems.push(`${at}: a secret validates its value`);
        if (steps !== undefined && entry.refField === undefined) {
          // Two secrets at places that differ only by `secrets` would be delivered under one
          // reference, and the second would overwrite the first in the credential store.
          const name = steps.filter((step) => step !== RELEASE_SECRETS).join('.');
          if (delivered.has(name)) problems.push(`${at}: two secrets are delivered under ${credentialRefOf(namespace, name)}, the other is ${delivered.get(name)}`);
          delivered.set(name, at);
        }
      } else {
        if (steps?.includes(RELEASE_SECRETS)) problems.push(`${at}: only a secret sits under secrets`);
        if (entry.refField !== undefined) problems.push(`${at}: only a secret lands in a credential reference`);
        // A value lands in the configuration field of its own name, unless `field` says it
        // lands elsewhere. The build's own inputs land nowhere.
        if (namespace === 'build') {
          if (entry.field !== undefined) problems.push(`${at}: the build's own inputs have no field`);
        } else if (entry.field !== undefined) {
          if (pathSteps(entry.field) === undefined) problems.push(`${at}: the field is dot-separated names`);
          if (entry.field === path) problems.push(`${at}: field is written only when the value lands somewhere else than its path`);
        }
      }
    }
    // A path that is a value and a group of values at once could be read neither way.
    const paths = [...places.keys()];
    for (const path of paths) {
      for (let cut = path.lastIndexOf('.'); cut > 0; cut = path.lastIndexOf('.', cut - 1)) {
        if (paths.includes(path.slice(0, cut))) {
          problems.push(`${namespace}: ${section}.${path.slice(0, cut)} is a value and a group of values at once`);
          break;
        }
      }
    }
    if (namespace === 'build') problems.push(...extensionProblems(group));
  }
  return problems;
}

/**
 * A key that is not a field its owner's configuration accepts would be written nowhere. A value
 * lands in the configuration field of its own path unless `field` says it lands elsewhere; either
 * way the owner's configuration must accept where it lands. A secret and a key in a legacy shape
 * fill none. The Xiaoyuan fields are checked where that plugin's validator is loaded, in the
 * employee build: it is the only one that reads them.
 */
export function fieldProblems(config = ENTERPRISE_CONFIG) {
  const problems = [];
  // An entry that is not an object is left to the declaration check, which names it.
  const landings = (namespace) => Object.entries(config[namespace]?.keys ?? {})
    .filter(([, entry]) => entry !== null && typeof entry === 'object' && entry.legacy === undefined && entry.sensitivity !== 'secret')
    .map(([path, entry]) => entry.field ?? path);
  for (const landing of landings('iam')) {
    const root = landing.split('.')[0];
    if (!CONFIG_FIELDS.includes(root) && !IAM_MAKER_FIELDS.has(root)) {
      problems.push(`iam.${landing} is not a field the IAM configuration accepts`);
    }
  }
  return problems;
}

const loadProblems = [...declarationProblems(), ...fieldProblems()];
if (loadProblems.length > 0) throw new Error(`release configuration declaration:\n- ${loadProblems.join('\n- ')}`);

const declared = NAMESPACE_ORDER.flatMap((namespace) => {
  const group = ENTERPRISE_CONFIG[namespace];
  return Object.entries(group.keys ?? {})
    .filter(([, entry]) => entry?.legacy === undefined)
    .map(([sectionPath, entry]) => Object.freeze({
      path: releasePathOf(namespace, sectionPath), sectionPath, namespace,
      sensitivity: entry.sensitivity, kind: entry.kind, required: entry.required, ci: entry.ci ?? true,
      ...(entry.reason === undefined ? {} : { reason: entry.reason }), description: entry.description,
      ...(entry.field === undefined ? {} : { field: entry.field }),
      ...(entry.refField === undefined ? {} : { refField: entry.refField }),
      ...deliveredAs(namespace, sectionPath, entry),
    }));
});

/**
 * What a secret is delivered as when the reference is its own: the name it is reported under, its
 * place in the section with `secrets` left out, and the reference that follows from it,
 * `<namespace>_<name>`. The declaration writes neither; the readers of the secrets manifest take
 * both from here as they always did. A secret whose reference the plugin's own configuration
 * names in a field (`refField`) is delivered under what that field holds, and has neither.
 */
function deliveredAs(namespace, sectionPath, entry) {
  if (entry?.sensitivity !== 'secret' || entry.refField !== undefined) return {};
  const steps = pathSteps(sectionPath);
  if (steps === undefined || !steps.includes(RELEASE_SECRETS)) return {};
  const field = steps.filter((step) => step !== RELEASE_SECRETS).join('.');
  return { field, ref: credentialRefOf(namespace, field) };
}

/** One record per declared key, in declaration order, each named by its path in the document. */
export const DECLARED_RELEASE_KEYS = Object.freeze(declared.map((entry) => Object.freeze(entry)));

/**
 * Keys still in a legacy shape, declared with a `legacy` marker, each under its path. The Nacos
 * keys are read from the skill manager's own configuration file. The workflow guard and the
 * contract report see them next to the declared keys.
 */
export const LEGACY_RELEASE_KEYS = Object.freeze(Object.fromEntries(NAMESPACE_ORDER.flatMap((namespace) => {
  const group = ENTERPRISE_CONFIG[namespace];
  return Object.entries(group.keys ?? {})
    .filter(([, entry]) => entry?.legacy !== undefined)
    .map(([sectionPath, entry]) => [releasePathOf(namespace, sectionPath), Object.freeze({
      namespace, ci: entry.ci ?? true, sensitivity: entry.sensitivity, description: entry.description,
    })]);
})));
/** Why a key in a legacy shape cannot come from the document. */
const LEGACY_REASON = 'the employee build does not read it';

const pathsOf = (predicate) => Object.freeze(DECLARED_RELEASE_KEYS.filter(predicate).map(({ path }) => path));

/** Every IAM key the employee build hands the maker: each field of its configuration and the client secret, those the document carries. */
export const IAM_RELEASE_KEYS = pathsOf(({ namespace, ci }) => namespace === 'iam' && ci);

/**
 * The secret the maker reads, by path: the IAM client secret. It is carried beside the plugin
 * tarball for first-run provisioning and never enters the patch layer.
 */
export const SECRET_RELEASE_PATHS = pathsOf(({ namespace, sensitivity }) => namespace === 'iam' && sensitivity === 'secret');

/**
 * The Xiaoyuan connection keys: the seven that are not tokens. They fill the package's unified configuration file.
 */
export const XIAOYUAN_CONFIG_KEYS = pathsOf(({ namespace, sensitivity }) => namespace === 'xiaoyuan' && sensitivity !== 'secret');

/**
 * Keys that are secrets of an extension other than IAM, each delivered under the reference that
 * follows from its place in the document: the employee package lists them in its secrets
 * manifest, one encrypted file each (CORP-DSH-ARCH-009 §7.3).
 */
export const DELIVERED_SECRET_KEYS = pathsOf(({ ci, sensitivity, ref }) => ci && sensitivity === 'secret' && ref !== undefined);

/**
 * The delivered secrets the record gives, each as the manifest lists it: the owning package,
 * the namespace, the name it is reported under and the value, as written. A key that is unset
 * or blank is left out: a secret reaches a terminal only as the package delivers it.
 */
export function deliveredSecretsOf(record = {}) {
  return DECLARED_RELEASE_KEYS
    .filter(({ path, ci, sensitivity, ref }) => ci && sensitivity === 'secret' && ref !== undefined
      && typeof record[path] === 'string' && record[path].trim() !== '')
    .map(({ path, namespace, field }) => ({ plugin: ENTERPRISE_CONFIG[namespace].owner, namespace, field, value: record[path] }));
}

/** The runner token: the only secret the workflow may map that is not configuration. */
export const RELEASE_TOKEN_SECRET = 'GITHUB_TOKEN';

/** The one Secret of the `release-bundle` environment: the release configuration document, as JSON text. */
export const RELEASE_CONFIG_SECRET = 'HELUO_RELEASE_CONFIG';

/** Keys the release configuration document may carry: every declared key the CI can give. */
export const RELEASE_DOCUMENT_KEYS = pathsOf(({ ci }) => ci);

/**
 * The build's own inputs, which the document alone gives: the license. The workflow reads it
 * from the document.
 */
export const BUILD_INPUT_PATHS = Object.freeze({ publicLicense: BUILD_PATHS.publicLicense });

/** The entry a key was declared with, declared or legacy. */
export function releaseEntryOf(path) {
  return DECLARED_RELEASE_KEYS.find((entry) => entry.path === path) ?? LEGACY_RELEASE_KEYS[path];
}

/**
 * The document's sections, in declaration order: the part of the document each sits under, the
 * name the namespace has there, what it is, and the keys under it, each at its path. A key the
 * document cannot carry is listed too, so that a document which names it is refused with the
 * declaration's own reason and not as unknown.
 */
export const RELEASE_DOCUMENT_SECTIONS = Object.freeze(NAMESPACE_ORDER.map((namespace) => {
  const group = ENTERPRISE_CONFIG[namespace];
  const under = group.under;
  const name = sectionNameOf(namespace);
  const listed = Object.entries(group.keys ?? {})
    .map(([sectionPath, entry]) => ({ sectionPath, entry }))
    .filter(({ entry }) => entry !== null && typeof entry === 'object')
    .map(({ sectionPath, entry }) => ({ sectionPath, steps: pathSteps(sectionPath) }))
    .filter(({ steps }) => steps !== undefined);
  const leaves = inWritingOrder(listed).map(({ sectionPath, steps }) => {
    const legacy = Object.hasOwn(LEGACY_RELEASE_KEYS, releasePathOf(namespace, sectionPath));
    const reason = legacy ? LEGACY_REASON : releaseEntryOf(releasePathOf(namespace, sectionPath)).reason;
    return Object.freeze({
      path: releasePathOf(namespace, sectionPath), steps: Object.freeze(steps),
      ci: reason === undefined, ...(reason === undefined ? {} : { reason }),
    });
  });
  return Object.freeze({
    under, name, namespace, owner: group.owner ?? null,
    ...(group.description === undefined ? {} : { description: group.description }), leaves: Object.freeze(leaves),
  });
}));

/**
 * A section's keys in the order the document is written: each group where its first key was
 * declared, and in every block the `secrets` group last, whatever order the keys are declared in.
 * The skeleton, the report and the type declaration all read this way.
 */
function inWritingOrder(listed) {
  const root = { entries: new Map() };
  for (const leaf of listed) {
    let at = root;
    for (const step of leaf.steps) {
      let child = at.entries.get(step);
      if (child === undefined) at.entries.set(step, (child = { entries: new Map() }));
      at = child;
    }
    at.leaf = leaf;
  }
  const ordered = [];
  const walk = (node) => {
    const names = [...node.entries.keys()];
    for (const name of [...names.filter((each) => each !== RELEASE_SECRETS), ...names.filter((each) => each === RELEASE_SECRETS)]) {
      const child = node.entries.get(name);
      if (child.leaf !== undefined) ordered.push(child.leaf);
      walk(child);
    }
  };
  walk(root);
  return ordered;
}

const SECTION_TREES = new Map(RELEASE_DOCUMENT_PARTS.map((part) => [part,
  new Map(RELEASE_DOCUMENT_SECTIONS.filter((section) => section.under === part).map((section) => [section.name, treeOf(section)]))]));

/** A section's leaves as a tree of groups, one level per step of a path after the section. */
function treeOf(section) {
  const root = { leaves: new Map(), groups: new Map() };
  for (const leaf of section.leaves) {
    let at = root;
    for (const step of leaf.steps.slice(0, -1)) {
      let group = at.groups.get(step);
      if (group === undefined) {
        group = { leaves: new Map(), groups: new Map() };
        at.groups.set(step, group);
      }
      at = group;
    }
    at.leaves.set(leaf.steps.at(-1), leaf);
  }
  return root;
}

/**
 * The document a record of paths is written as: two parts, common first, with a section per
 * namespace under its part and each key at its path. A key the record does not hold is left out,
 * and so is one the document cannot carry; a part with nothing left is left out too. Parts,
 * sections and leaves follow the declaration, so the same record is always the same text.
 */
export function releaseDocumentOf(record = {}) {
  const parts = {};
  for (const { under, name, leaves } of RELEASE_DOCUMENT_SECTIONS) {
    for (const leaf of leaves) {
      if (leaf.ci === false || !Object.hasOwn(record, leaf.path)) continue;
      placeLeaf((parts[under] ??= {})[name] ??= {}, leaf.steps, record[leaf.path]);
    }
  }
  return Object.fromEntries(RELEASE_DOCUMENT_PARTS.filter((part) => Object.hasOwn(parts, part)).map((part) => [part, parts[part]]));
}

/** The document as text, the way the skeleton and the staged file are written. */
export const releaseDocumentText = (record) => `${JSON.stringify(releaseDocumentOf(record), null, 2)}\n`;

/** Put a value at the steps of its path, the groups along it made as needed. */
function placeLeaf(body, steps, value) {
  let at = body;
  for (const step of steps.slice(0, -1)) at = at[step] ??= {};
  at[steps.at(-1)] = value;
}

/**
 * A plugin's section of the document as the package's unified configuration file carries it
 * (CORP-DSH-ARCH-009 §7.1): every key the record sets, at its path and trimmed, a blank one left
 * out, and without the `secrets` groups, whose secrets the package delivers by a reference of
 * their own and which travel in the secrets manifest instead. The section is the plugin's
 * namespace as the plugin's own configuration names it: nothing is assembled key by key, so the
 * two cannot disagree.
 *
 * @param {Record<string, string>} record the release keys that were set, each under its path
 * @param {string} namespace a namespace of the declaration
 * @returns {object|undefined} undefined when the record sets no key of the section
 */
export function releaseSectionOf(record = {}, namespace) {
  const section = RELEASE_DOCUMENT_SECTIONS.find((candidate) => candidate.namespace === namespace);
  if (section === undefined) return undefined;
  const body = {};
  for (const leaf of section.leaves) {
    const value = record[leaf.path];
    if (leaf.ci === false || leaf.steps.includes(RELEASE_SECRETS) || typeof value !== 'string' || value.trim() === '') continue;
    placeLeaf(body, leaf.steps, value.trim());
  }
  return Object.keys(body).length === 0 ? undefined : body;
}

/** The declared entries of one namespace as the maker reads them: path -> entry. */
const entriesOf = (namespace) => Object.freeze(Object.fromEntries(
  DECLARED_RELEASE_KEYS.filter((entry) => entry.namespace === namespace).map((entry) => [entry.path, entry]),
));
export const IAM_ENTRIES = entriesOf('iam');
/** The document paths of the IAM keys, by the path they have in their section. */
export const IAM_PATHS = releasePathsOf('iam');
export const XIAOYUAN_PATHS = releasePathsOf('xiaoyuan');
export const SKILLS_MANAGER_PATHS = releasePathsOf('skillsManager');
/** The document paths of the cloud docs keys, by the path they have in their section: `dev.ksoBaseUrl` and the other five. */
export const DOCS_PATHS = releasePathsOf('docs');
/** The document paths of the desktop keys and of the network zone entries, by the name each has in its section. */
export const DESKTOP_PATHS = releasePathsOf('desktop');
export const NETWORK_ZONE_PATHS = releasePathsOf('network');
export const PLUGIN_MARKET_PATHS = releasePathsOf('pluginMarket');
export const RUNTIME_DEPENDENCIES_PATHS = releasePathsOf('runtimeDependencies');
/** The document paths of the package sources, by the name each has in its section: `dev.npmRegistry` and the other three. */
export const PACKAGE_SOURCE_PATHS = releasePathsOf('packageSources');

const configInvalid = (message, code = 'CONFIG_INVALID') => Object.assign(new Error(message), { code });

/**
 * Parse the release configuration document: the value of `HELUO_RELEASE_CONFIG`.
 *
 * A JSON object with two parts, `common` and `plugin`, a section per namespace under its part,
 * each key at the path its declaration names and a string for its value, a secret in the `secrets`
 * group of the block it belongs to. A blank value is left out. Another shape, an unknown part,
 * section or path, a section put under the wrong part, a key the document cannot carry or a value
 * that is not a string is refused by its path. A malformed document is reported by its position
 * alone: the parser's own message quotes the text around the fault, and that text holds credentials.
 *
 * `$schema` is the one property beside the two parts: the address of the JSON Schema an editor
 * completes and checks the document with. Nothing is read from it. It is the administrator's, so the
 * document they save may carry it; the record, and so the staged file, never does.
 *
 * @returns {Record<string, string>} the keys that are set, each under its path, in declaration order.
 */
export function releaseConfigFromJsonText(text) {
  let document;
  try {
    document = JSON.parse(text);
  } catch (error) {
    const at = /line (\d+) column (\d+)/u.exec(error?.message ?? '');
    throw configInvalid(`the release configuration is not valid JSON${at === null ? '' : ` (line ${at[1]}, column ${at[2]})`}`);
  }
  if (document === null || typeof document !== 'object' || Array.isArray(document)) {
    throw configInvalid('the release configuration must be a JSON object with two parts, common and plugin, each key at its path and a string for its value');
  }
  const found = new Map();
  const sectionNamed = (name) => RELEASE_DOCUMENT_SECTIONS.find((section) => section.name === name);
  for (const [part, body] of Object.entries(document)) {
    if (part === '$schema') {
      if (typeof body !== 'string') throw configInvalid('$schema must be a string: the address of the JSON Schema an editor completes and checks the document with');
      continue;
    }
    if (!RELEASE_DOCUMENT_PARTS.includes(part)) {
      const section = sectionNamed(part);
      throw configInvalid(`unknown configuration key in the release configuration: ${part} is not one of the two parts of the document, common and plugin${section === undefined ? '' : `; the section ${part} sits under ${section.under}`} (refusing to guess where it belongs)`, 'CONFIG_UNKNOWN_KEY');
    }
    if (body === null || typeof body !== 'object' || Array.isArray(body)) throw configInvalid(`${part} must be a JSON object`);
    const trees = SECTION_TREES.get(part);
    for (const [name, group] of Object.entries(body)) {
      const tree = trees.get(name);
      if (tree === undefined) {
        const section = sectionNamed(name);
        throw configInvalid(`unknown configuration key in the release configuration: ${part}.${name} is not a section of ${part}${section === undefined ? '' : `; it sits under ${section.under}`} (refusing to guess where it belongs)`, 'CONFIG_UNKNOWN_KEY');
      }
      readGroup(tree, `${part}.${name}`, group, found);
    }
  }
  return Object.fromEntries(RELEASE_DOCUMENT_KEYS.filter((path) => found.has(path)).map((path) => [path, found.get(path)]));
}

/** Every leaf under a group of a section's tree, in the order the tree was built. */
const leavesOfGroup = (tree) => [
  ...tree.leaves.values(),
  ...[...tree.groups.values()].flatMap((group) => leavesOfGroup(group)),
];

/**
 * Read a section or one group of it: every property is a key at its path, or a group of keys.
 * `source` is where it is read from, as a refusal of an unknown key says.
 */
function readGroup(tree, prefix, body, found, source = 'the release configuration', groupOfDocument = false) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw configInvalid(`${prefix} must be a JSON object`);
  if (groupOfDocument) {
    const leaves = leavesOfGroup(tree);
    if (leaves.length > 0 && leaves.every(({ ci }) => ci === false)) {
      throw configInvalid(`${prefix} cannot come from the release configuration: ${leaves[0].reason}`);
    }
  }
  for (const [step, value] of Object.entries(body)) {
    const path = `${prefix}.${step}`;
    const group = tree.groups.get(step);
    if (group !== undefined) {
      readGroup(group, path, value, found, source, true);
      continue;
    }
    const leaf = tree.leaves.get(step);
    if (leaf === undefined) {
      throw configInvalid(`unknown configuration key in ${source}: ${path} (refusing to guess where it belongs)`, 'CONFIG_UNKNOWN_KEY');
    }
    if (leaf.ci === false) throw configInvalid(`${path} cannot come from the release configuration: ${leaf.reason}`);
    if (typeof value !== 'string') throw configInvalid(`${path} must be a string`);
    if (/[\r\n\0]/u.test(value)) throw configInvalid(`${path} must be a single line`);
    if (value.trim() !== '') found.set(leaf.path, value);
  }
}

/** The networks an extension can be limited to, in the order the package carries their zone entries. */
export const NETWORKS = Object.freeze(['dev', 'office']);
const splitList = (text) => text.split(',').map((item) => item.trim()).filter((item) => item !== '');

/** The zone entries in the order of the record the package carries: `dev` first. */
const NETWORK_ZONE_ORDER = Object.freeze(['dev', 'office']);

/** `dev, office` in the network order, or a refusal that names the key. */
function extensionZonesOf(path, raw) {
  const zones = splitList(raw);
  if (zones.some((zone) => !NETWORKS.includes(zone)) || new Set(zones).size !== zones.length) {
    throw configInvalid(`${path} must list dev, office or both, at most once each`);
  }
  return NETWORKS.filter((network) => zones.includes(network));
}

const TRUSTED_OPEN_PLUGIN = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u;
const MAX_TRUSTED_OPEN_PLUGIN_LENGTH = 214;

/**
 * The trusted open lists as the shell reads them: `{ [plugin]: [addresses] }`. An item is
 * `<plugin>=<address>`, a package name, the first equals sign and the address as written;
 * whether the address is one the shell matches is judged by the shell's own reader, on the
 * whole result.
 */
function trustedOpenList(record, path, example) {
  const raw = record[path];
  const lists = {};
  if (typeof raw !== 'string' || raw.trim() === '') return lists;
  for (const item of splitList(raw)) {
    const at = item.indexOf('=');
    const plugin = at > 0 ? item.slice(0, at) : '';
    const address = at > 0 ? item.slice(at + 1) : '';
    if (plugin.length > MAX_TRUSTED_OPEN_PLUGIN_LENGTH || !TRUSTED_OPEN_PLUGIN.test(plugin) || address === '') {
      throw configInvalid(`${path} must list <plugin>=<address> items, as ${example}`);
    }
    if (!Object.hasOwn(lists, plugin)) lists[plugin] = [];
    lists[plugin].push(address);
  }
  return lists;
}

/**
 * Extract the policy of the desktop sign-in session: whether it is kept for the process, and
 * which partner origins and own callbacks each plugin may open in it. The lists are judged by
 * the shell's reader, so a package never carries a registration the shell would leave
 * unconfigured; a plugin with a callback and no origin is refused here, as is a list beside a
 * switch that is not on. Null when none of the three keys is set.
 *
 * @param {Record<string, string>} record the release keys that were set, each under its path
 */
export function desktopTrustedOpenOf(record = {}) {
  const { 'iam.sessionReuse': reusePath, 'iam.trustedOpenOrigins': originsPath, 'iam.trustedOpenCallbacks': callbacksPath } = DESKTOP_PATHS;
  const rawSwitch = record[reusePath];
  let sessionReuse = false;
  if (rawSwitch !== undefined && typeof rawSwitch !== 'string') {
    throw configInvalid(`${reusePath} must be true or false`);
  }
  const switchValue = typeof rawSwitch === 'string' ? rawSwitch.trim() : '';
  if (switchValue !== '') {
    if (switchValue !== 'true' && switchValue !== 'false') throw configInvalid(`${reusePath} must be true or false`);
    sessionReuse = switchValue === 'true';
  }
  const trustedOpenOrigins = trustedOpenList(record, originsPath, '@heluo/forge-docs=https://docs.corp.example');
  const trustedOpenCallbacks = trustedOpenList(record, callbacksPath, '@heluo/forge-docs=http://127.0.0.1:53682/callback');
  if (!sessionReuse && (Object.keys(trustedOpenOrigins).length > 0 || Object.keys(trustedOpenCallbacks).length > 0)) {
    throw configInvalid(`${originsPath} and ${callbacksPath} need ${reusePath}=true`);
  }
  if (Object.keys(trustedOpenOrigins).length === 0 && Object.keys(trustedOpenCallbacks).length === 0) {
    return sessionReuse ? { sessionReuse } : null;
  }
  const registration = trustedOpenRegistrationOf({ trustedOpenOrigins, trustedOpenCallbacks });
  if (registration === null) {
    throw configInvalid(`${originsPath} and ${callbacksPath} must list, per plugin, exact http(s) origins and loopback callbacks with a fixed port and a path, each plugin with a callback named under the origins too`);
  }
  return {
    sessionReuse,
    trustedOpenOrigins,
    ...(Object.keys(trustedOpenCallbacks).length === 0 ? {} : { trustedOpenCallbacks }),
  };
}

/**
 * The extensions the repository's build configuration lists: their entries of the registry, each
 * with the networks it runs in when its zone key is set, or null when it lists none. They become
 * rows of the employee package's manifest, in the order of the list. The list names an extension by
 * its directory under `packages/`, as `forge-plugin-xiaoyuan`; its full package name is read as the
 * same extension. A zone key counts only for an extension the list names: one set for another
 * extension is an error in the file, not a value to keep. An extension that is not limited to
 * networks has no zone key and always runs in both.
 *
 * @param {Record<string, string>} record the keys the build configuration sets, each under its path
 * @returns {Array<{role: string, package: string, directory: string, zoneKey: boolean, networkZones?: string[]}>|null}
 */
export function desktopExtensionsOf(record = {}) {
  const list = buildConfigKey('desktopExtensions');
  const listed = [];
  const raw = record[DESKTOP_EXTENSIONS_PATH];
  for (const name of typeof raw === 'string' ? splitList(raw) : []) {
    const entry = DESKTOP_EXTENSION_REGISTRY.find(({ package: packageName, directory }) => packageName === name || directory === name);
    if (entry === undefined) {
      throw configInvalid(`${list} lists ${name}, which is not a desktop extension of this repository (plugin directories: ${DESKTOP_EXTENSION_REGISTRY.map(({ directory }) => directory).join(', ')})`);
    }
    if (listed.includes(entry.directory)) throw configInvalid(`${list} lists ${entry.directory} twice`);
    listed.push(entry.directory);
  }
  const disabledList = buildConfigKey('disabledExtensions');
  const disabled = [];
  const rawDisabled = record[DISABLED_EXTENSIONS_PATH];
  for (const name of typeof rawDisabled === 'string' ? splitList(rawDisabled) : []) {
    const entry = DESKTOP_EXTENSION_REGISTRY.find(({ package: packageName, directory }) => packageName === name || directory === name);
    if (entry === undefined) {
      throw configInvalid(`${disabledList} lists ${name}, which is not a desktop extension of this repository (plugin directories: ${DESKTOP_EXTENSION_REGISTRY.map(({ directory }) => directory).join(', ')})`);
    }
    if (disabled.includes(entry.directory)) throw configInvalid(`${disabledList} lists ${entry.directory} twice`);
    if (!listed.includes(entry.directory)) {
      throw configInvalid(`${disabledList} lists ${entry.directory}, but ${list} does not list it`);
    }
    if (DISABLED_EXTENSION_EXCLUSIONS.has(entry.directory)) {
      throw configInvalid(`${disabledList} lists ${entry.directory}, which installs through its own assembly channel and cannot be disabled there`);
    }
    disabled.push(entry.directory);
  }
  const extensions = [];
  for (const entry of DESKTOP_EXTENSION_REGISTRY) {
    const { directory, zoneKey } = entry;
    const zones = zoneKey ? record[desktopExtensionZonesPath(directory)] : undefined;
    const withState = disabled.includes(directory) ? { ...entry, disabled: true } : entry;
    if (typeof zones !== 'string' || zones.trim() === '') {
      if (listed.includes(directory)) extensions.push(withState);
      continue;
    }
    // The file is named once: both keys are in it.
    if (!listed.includes(directory)) throw configInvalid(`${BUILD_CONFIG_PATH}: build.${extensionZonesPath(directory)} is set, but build.desktopExtensions does not list ${directory}`);
    extensions.push({ ...withState, networkZones: extensionZonesOf(buildConfigKey(extensionZonesPath(directory)), zones) });
  }
  // The list's order is the package's: an extension's zone key does not move it.
  extensions.sort((left, right) => listed.indexOf(left.directory) - listed.indexOf(right.directory));
  return listed.length === 0 ? null : extensions;
}

/** The path of an extension's zone key, as the record names it: `forge-plugin-skills-manager` gives `common.build.extensionZones.forge-plugin-skills-manager`. */
export const desktopExtensionZonesPath = (directory) => BUILD_PATHS[extensionZonesPath(directory)];

/** The `build` section of the build configuration as a tree, read the way the document reads a section. */
const BUILD_SELECTION_TREE = treeOf({
  leaves: RELEASE_DOCUMENT_SECTIONS.find(({ namespace }) => namespace === 'build').leaves
    .filter(({ path }) => DESKTOP_EXTENSION_CONFIG_PATHS.includes(path))
    .map((leaf) => ({ ...leaf, ci: true })),
});

const ZONED_EXTENSIONS = DESKTOP_EXTENSION_REGISTRY.filter(({ zoneKey }) => zoneKey);
const ZONED_EXTENSION_DIRECTORIES = Object.freeze(ZONED_EXTENSIONS.map(({ directory }) => directory));
/** A zone key is written by the extension's directory under `packages/`, or by its full package name. */
const ZONE_KEY_DIRECTORY = new Map(ZONED_EXTENSIONS.flatMap(({ directory, package: packageName }) => [
  [directory, directory], [packageName, directory],
]));

/** Normalize the keys of `build.extensionZones` to the registered plugin directories, refusing duplicates and unknown names. */
function normalizedExtensionZones(zones) {
  if (zones === null || typeof zones !== 'object' || Array.isArray(zones)) return zones;
  const written = new Map();
  const normalized = {};
  for (const [key, value] of Object.entries(zones)) {
    const directory = ZONE_KEY_DIRECTORY.get(key);
    if (directory === undefined) {
      throw configInvalid(
        `unknown configuration key in ${BUILD_CONFIG_PATH}: build.extensionZones.${key} (refusing to guess where it belongs; plugin directories that can be limited to networks: ${ZONED_EXTENSION_DIRECTORIES.join(', ')})`,
        'CONFIG_UNKNOWN_KEY',
      );
    }
    if (written.has(directory)) {
      throw configInvalid(`${BUILD_CONFIG_PATH}: build.extensionZones names ${directory} twice: as ${written.get(directory)} and ${key}`);
    }
    written.set(directory, key);
    normalized[directory] = value;
  }
  return normalized;
}

/**
 * Parse the repository's build configuration: a JSON object whose one section is `build`, with
 * the extension list and a zone key per extension that can be limited to networks, each a
 * string. It is read with the document's own reader, so an unknown key, a section that is not
 * `build` or a value that is not a string is refused as the document refuses one, by its place
 * in the file. A blank value is left out.
 *
 * @returns {Record<string, string>} the keys it sets, each under its path
 */
export function buildConfigFromJsonText(text) {
  let file;
  try {
    file = JSON.parse(text);
  } catch {
    // The file is the repository's, with no credential in it; its position would say nothing more.
    throw configInvalid(`${BUILD_CONFIG_PATH} is not valid JSON`);
  }
  if (file === null || typeof file !== 'object' || Array.isArray(file)) {
    throw configInvalid(`${BUILD_CONFIG_PATH} must be a JSON object with one section, build`);
  }
  for (const name of Object.keys(file)) {
    if (name !== 'build') {
      throw configInvalid(`unknown configuration key in ${BUILD_CONFIG_PATH}: ${name} is not the section build (refusing to guess where it belongs)`, 'CONFIG_UNKNOWN_KEY');
    }
  }
  if (!Object.hasOwn(file, 'build')) return {};
  if (file.build === null || typeof file.build !== 'object' || Array.isArray(file.build)) {
    throw configInvalid('build must be a JSON object');
  }
  const build = { ...file.build };
  if (Object.hasOwn(build, 'extensionZones')) build.extensionZones = normalizedExtensionZones(build.extensionZones);
  const found = new Map();
  readGroup(BUILD_SELECTION_TREE, 'build', build, found, BUILD_CONFIG_PATH);
  return Object.fromEntries(DESKTOP_EXTENSION_CONFIG_PATHS.filter((path) => found.has(path)).map((path) => [path, found.get(path)]));
}

/**
 * The build configuration of a checkout, as the keys it sets. The workflow checks the tag out
 * and runs from it, so the checkout it reads is the one it builds. A checkout without the file
 * ships the enterprise base alone, as a list that is not written does.
 *
 * @param {string} root the root of the checkout
 * @returns {Record<string, string>}
 */
export function buildConfigOf(root) {
  const file = join(root, BUILD_CONFIG_PATH);
  if (!existsSync(file)) return {};
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    throw configInvalid(`${BUILD_CONFIG_PATH} cannot be read`, 'CONFIG_UNREADABLE');
  }
  return buildConfigFromJsonText(text);
}

/** The role a namespace's keys belong to when their owner is a registered desktop extension: `xiaoyuan` is one, `iam` and `telemetry` are not. */
const EXTENSION_OF_NAMESPACE = new Map(NAMESPACE_ORDER.flatMap((namespace) => {
  const role = DESKTOP_EXTENSION_REGISTRY.find(({ package: packageName }) => packageName === ENTERPRISE_CONFIG[namespace]?.owner);
  return role === undefined ? [] : [[namespace, role.role]];
}));

/**
 * Whether the package delivers a value, given the extensions the list names. A namespace that is
 * no extension's always delivers. An extension's delivers when it is listed, and a key of a
 * network delivers when the extension runs in that network; a key of no network, as the bot's
 * name, delivers whenever the extension is listed.
 *
 * @param {ReturnType<typeof desktopExtensionsOf>} extensions what the list names
 * @param {string} namespace the namespace the value is declared under
 * @param {string} sectionPath the key's path in its section
 */
export function extensionDelivers(extensions, namespace, sectionPath) {
  const role = EXTENSION_OF_NAMESPACE.get(namespace);
  if (role === undefined) return true;
  const listed = extensions?.find(({ role: name }) => name === role);
  if (listed === undefined) return false;
  if (typeof sectionPath !== 'string') return true;
  const network = sectionPath.split('.')[0];
  return listed.networkZones === undefined || !NETWORKS.includes(network) || listed.networkZones.includes(network);
}

/**
 * The record as the package delivers it: the keys of an extension the list leaves out are left
 * out, tokens included, and an extension limited to networks keeps only the keys of those
 * networks. They are the enterprise's values for an extension this tag does not ship: nothing
 * would deliver them, so nothing requires them either. What a listed extension needs is judged
 * on the scoped record. The paths left out are returned for the report.
 *
 * @param {Record<string, string>} record the values of the sources, with the build configuration's keys
 * @returns {{record: Record<string, string>, leftOut: string[]}}
 */
export function scopedToExtensions(record = {}) {
  const extensions = desktopExtensionsOf(record);
  const scoped = {};
  const leftOut = [];
  for (const [path, value] of Object.entries(record)) {
    if (DESKTOP_EXTENSION_CONFIG_PATHS.includes(path)) {
      scoped[path] = value;
      continue;
    }
    const namespace = NAMESPACE_ORDER.find((name) => path.startsWith(`${releaseSectionPath(name)}.`));
    if (namespace === undefined) {
      scoped[path] = value;
      continue;
    }
    const sectionPath = path.slice(releaseSectionPath(namespace).length + 1);
    if (extensionDelivers(extensions, namespace, sectionPath)) scoped[path] = value;
    else leftOut.push(path);
  }
  return { record: scoped, leftOut };
}

const CHANNEL_RE = /^[a-z0-9][a-z0-9-]*$/u;
/** Long enough for a real platform name, short enough for the toolbar. */
export const DISPLAY_NAME_MAX_LENGTH = 40;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/u;

/**
 * The desktop sign-in toolbar's name for the identity platform, or null when the packager left
 * the built-in default. A name that would break the toolbar is a configuration error, not
 * something to trim silently.
 *
 * @param {Record<string, string>} record the release keys that were set, each under its path
 */
export function desktopPresentationOf(record = {}) {
  const path = DESKTOP_PATHS.iamDisplayName;
  const raw = record[path];
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  const iamDisplayName = raw.trim();
  if (iamDisplayName.length > DISPLAY_NAME_MAX_LENGTH) {
    throw configInvalid(`${path} must be at most ${DISPLAY_NAME_MAX_LENGTH} characters`);
  }
  if (CONTROL_CHARS.test(iamDisplayName)) throw configInvalid(`${path} must not contain control characters`);
  return { iamDisplayName };
}

/** An entry is an origin only: an absolute http(s) URL without credentials, path, query or fragment. */
function networkZoneOrigin(raw, path) {
  const invalid = (detail) => configInvalid(`${path} ${detail}`);
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw invalid('must be a valid absolute URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw invalid('must use http:// or https://');
  if (parsed.username !== '' || parsed.password !== '') throw invalid('must not contain embedded credentials');
  if (parsed.pathname !== '/' || parsed.search || parsed.hash) throw invalid('must be an origin: no path, query or fragment');
  return parsed.origin;
}

/**
 * Extract the network zone rules from the record, or null when both keys are unset. The zone is
 * decided by which of the two DOP entries answers, so both must be given and they must differ;
 * one alone is a configuration error rather than a package that can never decide.
 *
 * @param {Record<string, string>} record the release keys that were set, each under its path
 */
export function networkZonesOf(record = {}) {
  const given = NETWORK_ZONE_ORDER.filter((zone) => typeof record[NETWORK_ZONE_PATHS[zone]] === 'string' && record[NETWORK_ZONE_PATHS[zone]].trim() !== '');
  if (given.length === 0) return null;
  if (given.length !== NETWORK_ZONE_ORDER.length) {
    const missing = NETWORK_ZONE_ORDER.filter((zone) => !given.includes(zone));
    throw configInvalid(`${NETWORK_ZONE_PATHS[given[0]]} needs ${missing.map((zone) => NETWORK_ZONE_PATHS[zone]).join(' and ')}`);
  }
  const [dev, office] = NETWORK_ZONE_ORDER.map((zone) => networkZoneOrigin(record[NETWORK_ZONE_PATHS[zone]].trim(), NETWORK_ZONE_PATHS[zone]));
  if (dev === office) {
    throw configInvalid(`${NETWORK_ZONE_PATHS.dev} and ${NETWORK_ZONE_PATHS.office} must be different entries`);
  }
  return { dev, office };
}

/** The address syntax of the locked DSH native plugin-market (see `.dsh-version`). */
const GIT_MARKET_INDEX_ADDRESS = /^git\+(?:https|ssh):\/\//u;
const GIT_MARKET_INDEX_SSH_USER = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/u;
const GIT_MARKET_INDEX_GITHUB_REPOSITORY = /^\/[\w.-]+\/[\w.-]+\/?$/u;
const GIT_MARKET_INDEX_DEFAULT_PATH = 'index.json';

/**
 * Normalize an explicit `git+https` or `git+ssh` index address the way the locked Host's
 * `parseGitMarketIndexSource` does, or return null when it is not one. The repository and file
 * path must be recognizable without contacting the remote: SSH addresses name their user,
 * GitHub addresses name an owner and repository, and the optional `path` and `ref` options are
 * each allowed once with a repository-relative path and a branch name or full commit SHA.
 */
function normalizedGitPluginMarketIndex(text) {
  if (!GIT_MARKET_INDEX_ADDRESS.test(text)) return null;
  let remote;
  try {
    remote = new URL(text.slice(4));
  } catch {
    return null;
  }
  const ssh = remote.protocol === 'ssh:';
  if (remote.href.includes('#') || remote.password !== ''
    || (ssh ? !GIT_MARKET_INDEX_SSH_USER.test(remote.username) : remote.username !== '')) return null;
  if (remote.hostname === '' || remote.pathname === '' || remote.pathname === '/'
    || /[\s\\]/u.test(text)) return null;
  if (remote.host === 'github.com') {
    if (!GIT_MARKET_INDEX_GITHUB_REPOSITORY.test(remote.pathname)) return null;
    const project = remote.pathname.replace(/\/$/u, '');
    remote.pathname = project.endsWith('.git') ? project : `${project}.git`;
  }
  const options = remote.searchParams;
  const path = options.get('path') ?? GIT_MARKET_INDEX_DEFAULT_PATH;
  const requestedRef = options.get('ref') ?? undefined;
  if ([...options].some(([key]) => key !== 'path' && key !== 'ref')
    || options.getAll('path').length > 1 || options.getAll('ref').length > 1) return null;
  if (/[\u0000-\u001f\u007f\\]/u.test(path)
    || path.split('/').some((part) => part === '' || part === '.' || part === '..')) return null;
  if (requestedRef !== undefined && (/[\u0000-\u0020\u007f~^:?*[\\]/u.test(requestedRef) || requestedRef === '@' || requestedRef === 'HEAD'
    || requestedRef.startsWith('-') || requestedRef.includes('..') || requestedRef.includes('@{') || requestedRef.endsWith('.')
    || requestedRef.split('/').some((part) => part === '' || part.startsWith('.') || part.endsWith('.lock')))) return null;
  const ref = requestedRef !== undefined && /^[0-9a-f]{40}$/iu.test(requestedRef) ? requestedRef.toLowerCase() : requestedRef;
  remote.search = '';
  if (path !== GIT_MARKET_INDEX_DEFAULT_PATH) remote.searchParams.set('path', path);
  if (ref !== undefined) remote.searchParams.set('ref', ref);
  return `git+${remote.href}`;
}

/**
 * Validate and normalize one configured index source with the locked Host's rules: an HTTP(S)
 * URL without credentials or fragment, or a `git+https` / `git+ssh` repository address.
 * @param {string} text
 * @returns {string|null} the canonical address, or null when the Host would refuse it.
 */
export function normalizePluginMarketIndexUrl(text) {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (trimmed.startsWith('git+')) return normalizedGitPluginMarketIndex(trimmed);
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (parsed.username !== '' || parsed.password !== '' || parsed.href.includes('#')) return null;
  return parsed.href;
}

/**
 * Extract the index sources that pre-seed the native plugin market, or null when neither network
 * sets a key. Each network has its own comma-separated leaf: the installer records the network
 * zone, so the unified configuration file keeps a `dev` and an `office` group, each with its
 * `indexes` array, and the base picks the current zone's group before calling the native setter.
 * Each source is validated and normalized before the build with the locked Host's address rules;
 * a refusal names only the key and never repeats the address. The two networks are independent:
 * the same source may be configured for both, but a repeated source within one network is
 * refused after normalization.
 *
 * @param {Record<string, string>} record the release keys that were set, each under its path
 * @returns {{ dev?: { indexes: string[] }, office?: { indexes: string[] } } | null}
 */
export function pluginMarketIndexesOf(record = {}) {
  const section = {};
  for (const network of NETWORKS) {
    const path = PLUGIN_MARKET_PATHS[`${network}.indexes`];
    const raw = record[path];
    if (typeof raw !== 'string' || raw.trim() === '') continue;
    const sources = splitList(raw);
    if (sources.length === 0) continue;
    const invalid = () => configInvalid(`${path} must list absolute http(s) index URLs or git+https and git+ssh repository URLs accepted by the native plugin market, separated by commas`);
    const indexes = [];
    const seen = new Set();
    for (const source of sources) {
      const canonical = normalizePluginMarketIndexUrl(source);
      if (canonical === null) throw invalid();
      if (seen.has(canonical)) throw configInvalid(`${path} must not list an index source twice`);
      seen.add(canonical);
      indexes.push(canonical);
    }
    section[network] = { indexes };
  }
  return Object.keys(section).length === 0 ? null : section;
}

const RUNTIME_DEP_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/u;

/**
 * Extract the per-network runtime dependency package mappings, or null when neither network sets a
 * key. Each network leaf lists comma-separated `<id>=<npm-package>` entries, becoming
 * `{ dev?: Record<string, string>, office?: Record<string, string> }` in `enterprise-config.json`.
 * A refusal names only the key path and never repeats any configured package name.
 *
 * @param {Record<string, string>} record the release keys that were set, each under its path
 * @returns {{ dev?: Record<string, string>, office?: Record<string, string> } | null}
 */
export function runtimeDependenciesOf(record = {}) {
  const section = {};
  for (const network of NETWORKS) {
    const path = RUNTIME_DEPENDENCIES_PATHS[`${network}.packages`];
    const raw = record[path];
    if (typeof raw !== 'string' || raw.trim() === '') continue;
    const entries = splitList(raw);
    if (entries.length === 0) continue;
    const packages = {};
    for (const item of entries) {
      const at = item.indexOf('=');
      const id = at > 0 ? item.slice(0, at).trim() : '';
      const packageName = at > 0 ? item.slice(at + 1).trim() : '';
      if (at <= 0 || !RUNTIME_DEP_ID.test(id) || packageName === ''
        || packageName.length > MAX_TRUSTED_OPEN_PLUGIN_LENGTH || !TRUSTED_OPEN_PLUGIN.test(packageName)) {
        throw configInvalid(`${path} must list <id>=<npm-package> items separated by commas, as devops-cli=@org-cli/dop, gitee-cli=@org-cli/gh`);
      }
      if (Object.hasOwn(packages, id)) {
        throw configInvalid(`${path} must not list a dependency id twice`);
      }
      packages[id] = packageName;
    }
    section[network] = packages;
  }
  return Object.keys(section).length === 0 ? null : section;
}

/**
 * An address a terminal fetches packages from: an absolute http(s) URL without credentials, query
 * or fragment. A path is kept, since a registry or a package index lives under one, so this is not
 * an origin. Intranet sources are served over plain HTTP as well, which the artifact-source
 * decision approves for the terminal; the scheme is therefore not restricted here.
 */
function packageSourceUrl(raw, path) {
  const invalid = (detail) => configInvalid(`${path} ${detail}`);
  if (typeof raw !== 'string' || raw.trim() === '') throw configInvalid(`${path} is required`);
  let parsed;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw invalid('must be a valid absolute URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw invalid('must use http:// or https://');
  if (parsed.username !== '' || parsed.password !== '') throw invalid('must not contain embedded credentials');
  if (parsed.search || parsed.hash) throw invalid('must not contain a query or a fragment');
  return parsed.href;
}

/**
 * Extract the package sources the installer writes on a terminal, both networks of them. All four
 * keys are required: a network without a source is a terminal that cannot fetch a package once it
 * is installed in that network, so a missing key is refused here instead of failing on that
 * terminal later. Each network has an npm registry and a Python package index, each validated
 * before the build; a refusal names only the key and never repeats the address. The two networks
 * are independent: the same source may be configured for both. That the package also carries the
 * zone entries the installer needs to choose between them is judged by the build, not here.
 *
 * @param {Record<string, string>} record the release keys that were set, each under its path
 * @returns {{ dev: { npmRegistry: string, pythonIndex: string }, office: { npmRegistry: string, pythonIndex: string } }}
 */
export function packageSourcesOf(record = {}) {
  const section = {};
  for (const network of NETWORKS) {
    const npmPath = PACKAGE_SOURCE_PATHS[`${network}.npmRegistry`];
    const pythonPath = PACKAGE_SOURCE_PATHS[`${network}.pythonIndex`];
    section[network] = {
      npmRegistry: packageSourceUrl(record[npmPath], npmPath),
      pythonIndex: packageSourceUrl(record[pythonPath], pythonPath),
    };
  }
  return section;
}

/**
 * The update public key the way the shell verifies with it: an Ed25519 key in a standard SPKI
 * PEM. A value of the document is one line, so the key is written there without its line breaks,
 * with or without the BEGIN and END lines; one written with its line breaks is read as well.
 * Whatever comes in is read as a key and written back in the standard form: what is not an Ed25519
 * public key is refused here, by name, and not by the first update check on a terminal.
 */
export function updatePublicKeyPem(text) {
  const refused = (message) => configInvalid(`${DESKTOP_PATHS.publicKey} ${message}`);
  const body = text.replace(/-----[A-Z ]+-----/gu, '').replace(/\s+/gu, '');
  let key;
  try {
    if (!/^[A-Za-z0-9+/]+={0,2}$/u.test(body) || body.length % 4 !== 0) throw new Error('not base64');
    key = createPublicKey({ key: Buffer.from(body, 'base64'), format: 'der', type: 'spki' });
  } catch {
    throw refused('must be the Ed25519 public key of the update signature, written on one line as SPKI PEM without its line breaks (the BEGIN and END lines may be left out)');
  }
  if (key.asymmetricKeyType !== 'ed25519') throw refused('must be an Ed25519 public key');
  return key.export({ type: 'spki', format: 'pem' });
}

/**
 * Extract validated desktop update configuration from the record. Returns null when the update
 * feed is unset or empty.
 *
 * The feed is `https://` unless the packager has explicitly accepted an intranet `http://` feed.
 * Only the literal `true` counts as that acceptance.
 *
 * @param {Record<string, string>} record the release keys that were set, each under its path
 */
export function desktopUpdateOf(record = {}) {
  const { feedUrl, channel: channelPath, publicKey: publicKeyPath, allowInsecureHttp } = DESKTOP_PATHS;
  const rawUrl = record[feedUrl];
  if (typeof rawUrl !== 'string' || rawUrl.trim() === '') return null;
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw configInvalid(`${feedUrl} must be a valid absolute URL`);
  }
  const insecureAllowed = record[allowInsecureHttp] === 'true';
  const schemeAllowed = parsed.protocol === 'https:' || (parsed.protocol === 'http:' && insecureAllowed);
  if (!schemeAllowed) {
    throw configInvalid(insecureAllowed ? `${feedUrl} must use https:// or http://` : `${feedUrl} must use https://, or http:// with ${allowInsecureHttp}=true`);
  }
  if (parsed.username !== '' || parsed.password !== '') throw configInvalid(`${feedUrl} must not contain embedded credentials`);
  if (parsed.search || parsed.hash) throw configInvalid(`${feedUrl} must not contain query or hash`);
  const rawChannel = record[channelPath];
  const channel = typeof rawChannel === 'string' && rawChannel.trim() !== '' ? rawChannel.trim() : 'stable';
  if (!CHANNEL_RE.test(channel)) throw configInvalid(`${channelPath} must match ^[a-z0-9][a-z0-9-]*$`);
  const rawPublicKey = record[publicKeyPath];
  const publicKey = typeof rawPublicKey === 'string' && rawPublicKey.trim() !== '' ? updatePublicKeyPem(rawPublicKey) : undefined;
  return {
    feedUrl: parsed.href.replace(/\/+$/u, ''),
    channel,
    ...(publicKey === undefined ? {} : { publicKey }),
    // Only an `http://` feed carries the switch: the shell accepts it in the clear
    // because the packaged configuration says so, never by its own judgement.
    ...(parsed.protocol === 'http:' ? { allowInsecureHttp: true } : {}),
  };
}
