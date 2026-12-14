/**
 * Release configuration keys (CORP-DSH-PLAN-026 §4.0, CORP-DSH-ENG-005 §4).
 *
 * Every key is declared once, in `services/forge-desktop/enterprise-config.mjs`. This
 * module aggregates that declaration for the maker, `check:repo` and the contract
 * report, and checks the declaration when it loads. No key name and no hand-written
 * key table lives anywhere else.
 *
 * The values reach the employee build from one of three sources: the mapped environment
 * of a local rehearsal, a `KEY=VALUE` file, or the release configuration document, which
 * is the value of the `HELUO_RELEASE_CONFIG` Secret and the only source the workflow
 * uses. All three become the same record of keys and strings, so every rule below judges
 * them alike.
 *
 * The document alone is grouped (CORP-DSH-ENG-005 §4.3): two parts, `common` for what belongs
 * to no plugin and `plugin` for the plugins' own values, a section per namespace under its part,
 * and under it each key at the path its declaration names, the field it fills as a rule. The
 * parser lays the sections out into the record of keys; `releaseDocumentOf` lays the record
 * back into parts and sections, which is what the skeleton and the staged file are written as.
 * A refusal of a document names the path; a refusal of the environment still names the key.
 *
 * `HELUO_IAM_CLIENT_SECRET` never enters the patch layer: it travels beside the plugin
 * tarball for first-run provisioning. The desktop keys and the network zone keys never
 * enter a patch layer either: the employee build writes them into the package's unified
 * configuration file, which the shell and the installer read.
 *
 * The Nacos keys are read from the skill manager's own configuration file: they are
 * declared with a `legacy` marker and are listed apart from the declared keys. The Xiaoyuan
 * keys are declared like the others; its validator is run by the employee build, which is
 * the only build that reads them (`scripts/build-employee-package.mjs`), so this module
 * and the standalone toolchain that carries it do not load that plugin.
 */
import { CONFIG_FIELDS } from '../../packages/forge-core-iam/src/config.mjs';
import { CONFIG_KEYS as GITEE_CONFIG_KEYS } from '../../packages/forge-plugin-gitee/src/runtime-config.mjs';
import { desktopExtensionZonesKey, ENTERPRISE_CONFIG } from '../../services/forge-desktop/enterprise-config.mjs';

/** The name of an extension's zone key: `skills-manager` gives `HELUO_DESKTOP_EXTENSION_SKILLS_MANAGER_ZONES`. */
export { desktopExtensionZonesKey };

/** Namespaces that hold declared keys, in the order every list below is built. */
const NAMESPACE_ORDER = Object.freeze(['iam', 'gitee', 'xiaoyuan', 'desktop', 'network', 'nacos', 'build']);
const MODULE_OF = Object.freeze({ iam: 'IAM', gitee: 'GITEE', desktop: 'DESKTOP', network: 'NETWORK_ZONE', xiaoyuan: 'XIAOYUAN', nacos: 'NACOS', build: 'BUILD' });

// `allowInsecureHttp` is the one IAM field the plugin's configuration does not list: it
// is a maker-side switch kept in the configuration snapshot and written into the patch
// as `allowInsecureClientAuthHttp`.
const IAM_MAKER_FIELDS = new Set(['allowInsecureHttp']);

const SENSITIVITIES = ['public', 'private', 'secret'];
const KINDS = ['url', 'host', 'path', 'integer', 'boolean', 'enum', 'list', 'mapping', 'text'];
const KEY_NAME = /^HELUO_(?!FORGE_)[A-Z0-9_]+$/u;
const NAMESPACE_NAME = /^[a-z][A-Za-z0-9]*$/u;
/** A section of the document: lower case, a dash between words, the way a role is named. */
const SECTION_NAME = /^[a-z][A-Za-z0-9]*(?:-[a-z0-9]+)*$/u;
/** The two parts of the document, in the order it is written: what belongs to no plugin, then the plugins. */
export const RELEASE_DOCUMENT_PARTS = Object.freeze(['common', 'plugin']);
/** The networks a terminal can be in, as the installer names them: a key's value may differ by network. */
export const RELEASE_NETWORKS = Object.freeze(['dev', 'office']);
/** One step of a key's path in a section: a field's name, or a role's. */
const PATH_STEP = /^[A-Za-z0-9][A-Za-z0-9_-]*$/u;

/** The steps of a document path, or undefined when it is not one. */
const pathSteps = (path) => (typeof path === 'string' && path.split('.').every((step) => PATH_STEP.test(step)) ? path.split('.') : undefined);

/**
 * The network a key's value differs by, with the rest of its field after the environment's prefix:
 * in a namespace whose `networks` maps `dev` to `dev`, `dev.apiBaseUrl` is the network `dev` and
 * `apiBaseUrl`. A shared key, or any key of a namespace without `networks`, gives undefined.
 */
function networkOf(networks, field) {
  if (networks === null || typeof networks !== 'object' || Array.isArray(networks) || typeof field !== 'string') return undefined;
  for (const [network, prefix] of Object.entries(networks)) {
    if (typeof prefix === 'string' && prefix !== '' && field.startsWith(`${prefix}.`)) return { network, rest: field.slice(prefix.length + 1) };
  }
  return undefined;
}

/**
 * The steps of a key's path in its section: its own `path`; else its field, with a key that differs
 * by network under its network's name.
 */
const documentStepsOf = (networks, entry) => {
  if (entry?.path !== undefined) return pathSteps(entry.path);
  const split = networkOf(networks, entry?.field);
  return pathSteps(split === undefined ? entry?.field : `${split.network}.${split.rest}`);
};

/** `dev.pulsarToken` becomes `dev_pulsar_token`: a credential reference is `<namespace>_<field>`. */
const snakeCase = (text) => text.replaceAll('.', '_').replace(/([a-z0-9])([A-Z])/gu, '$1_$2').toLowerCase();

/** The reference a delivered secret is stored and read under: `<namespace>_<field>` (CORP-DSH-ARCH-009 §7.3). */
export const credentialRefOf = (namespace, field) => `${namespace}_${snakeCase(field)}`;
/** The file it travels in under `secrets/`: the reference with dashes. */
export const deliveredSecretFileOf = (namespace, field) => `${credentialRefOf(namespace, field).replaceAll('_', '-')}.txt`;

/** The key that lists the desktop extensions an employee package carries. */
export const DESKTOP_EXTENSIONS_KEY = 'HELUO_DESKTOP_EXTENSIONS';
const ROLE_NAME = /^[a-z0-9][a-z0-9-]*$/u;
const EXTENSION_ZONE_KEY = /^HELUO_DESKTOP_EXTENSION_[A-Z0-9_]+_ZONES$/u;

/**
 * Problems of the extension registry: an extension is a role with the package that implements it, one
 * that can be limited to networks has a zone key of its own, and no zone key is left without its role.
 */
function extensionProblems(group) {
  const keys = Object.keys(group.keys ?? {});
  const extensions = group.extensions;
  if (!Array.isArray(extensions) || extensions.length === 0) return ['build.extensions must list the extensions an employee package can carry besides the enterprise base'];
  const problems = [];
  if (!keys.includes(DESKTOP_EXTENSIONS_KEY)) problems.push(`build.keys must declare ${DESKTOP_EXTENSIONS_KEY}`);
  const roles = new Set();
  const packages = new Set();
  for (const entry of extensions) {
    if (entry === null || typeof entry !== 'object' || typeof entry.role !== 'string' || !ROLE_NAME.test(entry.role)) {
      problems.push('build.extensions: a role is lower case with dashes');
      continue;
    }
    if (typeof entry.package !== 'string' || !entry.package.startsWith('@heluo/forge-')) {
      problems.push(`build.extensions: ${entry.role} must name the package that implements it`);
    } else if (packages.has(entry.package)) {
      problems.push(`build.extensions: ${entry.package} implements two roles`);
    }
    if (roles.has(entry.role)) problems.push(`build.extensions: ${entry.role} is registered twice`);
    roles.add(entry.role);
    packages.add(entry.package);
    if (entry.zoneKey !== undefined && typeof entry.zoneKey !== 'boolean') problems.push(`build.extensions: ${entry.role} has a zoneKey that is not true or false`);
    const zoneKey = desktopExtensionZonesKey(entry.role);
    if (entry.zoneKey === false) {
      if (keys.includes(zoneKey)) problems.push(`build.${zoneKey}: ${entry.role} is not limited to networks and takes no zone key`);
    } else if (!keys.includes(zoneKey)) {
      problems.push(`build.extensions: ${entry.role} has no ${zoneKey}`);
    }
  }
  for (const key of keys.filter((name) => EXTENSION_ZONE_KEY.test(name))) {
    if (![...roles].some((role) => desktopExtensionZonesKey(role) === key)) problems.push(`build.${key}: no registered extension has this role`);
  }
  return problems;
}

/**
 * Problems of the declaration itself, one per line. Pure, so that a test can hand in a
 * mutated declaration; this module refuses to load while the real one has any.
 */
export function declarationProblems(config = ENTERPRISE_CONFIG) {
  const problems = [];
  const seen = new Set();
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
    const section = group.section ?? namespace;
    if (typeof section !== 'string' || !SECTION_NAME.test(section)) problems.push(`namespace ${namespace}: the section name is lower case, with a dash between words`);
    if (sections.has(section)) problems.push(`namespace ${namespace}: the section ${section} is already the section of ${sections.get(section)}`);
    sections.set(section, namespace);
    const keys = Object.entries(group.keys ?? {});
    // A namespace outside the order would drop its declared keys from every list silently.
    if (!NAMESPACE_ORDER.includes(namespace) && keys.some(([, entry]) => entry?.legacy === undefined)) {
      problems.push(`namespace ${namespace} holds declared keys but is not in the declaration order`);
    }
    // A namespace whose values differ by network says which prefix of its fields is which network.
    const networks = group.networks;
    if (networks !== undefined) {
      if (networks === null || typeof networks !== 'object' || Array.isArray(networks)) {
        problems.push(`namespace ${namespace}: networks maps each network to the prefix of its environment in the plugin's configuration`);
      } else {
        const names = Object.keys(networks);
        const prefixes = Object.values(networks);
        for (const [network, prefix] of Object.entries(networks)) {
          if (!RELEASE_NETWORKS.includes(network)) problems.push(`namespace ${namespace}: ${network} is not a network the installer can determine; the networks are ${RELEASE_NETWORKS.join(' and ')}`);
          if (typeof prefix !== 'string' || prefix === '' || prefix.includes('.')) problems.push(`namespace ${namespace}: the environment of ${network} is the first step of its fields, not ${String(prefix)}`);
          else if (prefixes.indexOf(prefix) !== names.indexOf(network)) problems.push(`namespace ${namespace}: ${prefix} is the environment of two networks`);
        }
      }
    }
    const places = new Map();
    const byNetwork = new Map();
    for (const [key, entry] of keys) {
      const at = `${namespace}.${key}`;
      if (!KEY_NAME.test(key)) problems.push(`${at}: the key name must be HELUO_<MODULE>_<KEY>, without the FORGE_ prefix`);
      if (seen.has(key)) problems.push(`${key} is declared twice`);
      seen.add(key);
      // Everything below reads the entry's attributes.
      if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
        problems.push(`${at}: the entry must be an object`);
        continue;
      }
      // The report is the administrator's only guidance: every key says what it means,
      // in a legacy shape or not.
      if (typeof entry.description !== 'string' || entry.description.trim() === '') problems.push(`${at}: description is required`);
      // Where the key sits in its section: its own path, or else the field it fills. A key
      // without either has no place in the document; one the document carries must have one.
      const steps = documentStepsOf(networks, entry);
      if (entry.path !== undefined && steps === undefined) problems.push(`${at}: the document path is dot-separated names`);
      if (entry.legacy === undefined && entry.ci !== false && steps === undefined) problems.push(`${at}: a key the document carries names its path or its field`);
      if (steps !== undefined) places.set(key, steps);
      const split = networkOf(networks, entry.field);
      if (split !== undefined) {
        if (!byNetwork.has(split.rest)) byNetwork.set(split.rest, new Map());
        byNetwork.get(split.rest).set(split.network, { key, entry });
      }
      // A key in a legacy shape is listed apart: its value is not a scalar yet, or its
      // delivery does not go through a credential reference.
      if (entry.legacy !== undefined) continue;
      if (!SENSITIVITIES.includes(entry.sensitivity)) problems.push(`${at}: sensitivity`);
      if (!KINDS.includes(entry.kind)) problems.push(`${at}: kind ${entry.kind}`);
      if (typeof entry.required !== 'boolean') problems.push(`${at}: required must be a boolean`);
      if (entry.ci === false && typeof entry.reason !== 'string') problems.push(`${at}: a key the document cannot carry says why`);
      // Where the value lands is stated once: a configuration field; a credential reference
      // named by a field; or a credential reference of its own, which then names the field
      // of its owner's configuration it fills. The build's own inputs have none.
      const stated = [entry.field, entry.ref, entry.refField].filter((value) => value !== undefined);
      if (namespace === 'build') {
        if (stated.length !== 0) problems.push(`${at}: the build's own inputs have no field or reference`);
      } else if (entry.ref !== undefined) {
        if (entry.field === undefined || entry.refField !== undefined) problems.push(`${at}: a reference names the field it fills and no refField`);
        else if (entry.ref !== credentialRefOf(namespace, entry.field)) {
          problems.push(`${at}: the reference must be ${credentialRefOf(namespace, entry.field)}, the namespace and the field`);
        }
      } else if (stated.length !== 1) {
        problems.push(`${at}: exactly one of field, ref or refField`);
      }
      if (entry.sensitivity === 'secret' && !((entry.ref !== undefined || entry.refField !== undefined) && typeof entry.validate === 'function')) {
        problems.push(`${at}: a secret names its credential reference and validates its value`);
      }
      if (entry.sensitivity !== 'secret' && (entry.ref !== undefined || entry.refField !== undefined)) {
        problems.push(`${at}: only a secret lands in a credential reference`);
      }
      if (entry.sensitivity === 'private' && namespace !== 'build' && entry.field === undefined) {
        problems.push(`${at}: private configuration lands in a field`);
      }
    }
    // Two keys at one path of the document would write one value twice; a path that is a value
    // and a group of values at once could be read neither way.
    const paths = new Set([...places.values()].map((steps) => steps.join('.')));
    const first = new Map();
    for (const [key, steps] of places) {
      const path = steps.join('.');
      if (first.has(path)) problems.push(`${namespace}.${key}: two keys sit at ${section}.${path}, the other is ${first.get(path)}`);
      first.set(path, key);
      for (let cut = path.lastIndexOf('.'); cut > 0; cut = path.lastIndexOf('.', cut - 1)) {
        if (paths.has(path.slice(0, cut))) {
          problems.push(`${namespace}: ${section}.${path.slice(0, cut)} is a value and a group of values at once`);
          break;
        }
      }
    }
    // A value that differs by network is declared for every network the namespace names, alike in
    // both: one network without it would leave the plugin without a value there.
    for (const [suffix, declared] of byNetwork) {
      const first = [...declared.values()][0];
      for (const network of Object.keys(networks ?? {})) {
        if (!declared.has(network)) problems.push(`${namespace}.${first.key}: ${network} has no key for ${suffix}; a value that differs by network is declared for every network`);
      }
      for (const { key, entry } of declared.values()) {
        for (const attribute of ['sensitivity', 'ci']) {
          if (entry[attribute] !== first.entry[attribute]) problems.push(`${namespace}.${key}: ${attribute} differs from ${first.key}; the networks are declared alike`);
        }
      }
    }
    if (namespace === 'build') problems.push(...extensionProblems(group));
  }
  return problems;
}

/** A key that names a field its owner's configuration does not accept would be written nowhere. */
export function fieldProblems(config = ENTERPRISE_CONFIG) {
  const problems = [];
  // The Xiaoyuan fields are checked where that plugin's validator is loaded, in the employee
  // build: it is the only one that reads them.
  // An entry that is not an object is left to the declaration check, which names it.
  const entries = (namespace) => Object.entries(config[namespace]?.keys ?? {}).filter(([, entry]) => entry !== null && typeof entry === 'object');
  for (const [key, entry] of entries('iam')) {
    const root = entry.field?.split('.')[0];
    if (root !== undefined && !CONFIG_FIELDS.includes(root) && !IAM_MAKER_FIELDS.has(root)) {
      problems.push(`${key} declares a field the IAM configuration does not accept: ${entry.field}`);
    }
  }
  for (const [key, entry] of entries('gitee')) {
    if (entry.field !== undefined && !GITEE_CONFIG_KEYS.includes(entry.field)) {
      problems.push(`${key} declares a field the Gitee configuration does not accept: ${entry.field}`);
    }
  }
  return problems;
}

const loadProblems = [...declarationProblems(), ...fieldProblems()];
if (loadProblems.length > 0) throw new Error(`release configuration declaration:\n- ${loadProblems.join('\n- ')}`);

const declared = NAMESPACE_ORDER.flatMap((namespace) => Object.entries(ENTERPRISE_CONFIG[namespace]?.keys ?? {})
  .filter(([, entry]) => entry.legacy === undefined)
  .map(([key, entry]) => ({ key, namespace, module: MODULE_OF[namespace], ci: true, ...entry })));

/** One record per declared key, in declaration order. */
export const DECLARED_RELEASE_KEYS = Object.freeze(declared.map((entry) => Object.freeze(entry)));

/**
 * Keys still in a legacy shape, declared with a `legacy` marker. The Nacos keys are read
 * from the skill manager's own configuration file. The workflow guard and the contract
 * report see them next to the declared keys.
 */
export const LEGACY_RELEASE_KEYS = Object.freeze(Object.fromEntries(Object.entries(ENTERPRISE_CONFIG)
  .flatMap(([namespace, group]) => Object.entries(group.keys ?? {}).map(([key, entry]) => ({ namespace, key, entry })))
  .filter(({ entry }) => entry.legacy !== undefined)
  .map(({ namespace, key, entry }) => [key, Object.freeze({
    module: MODULE_OF[namespace], ci: entry.ci ?? true, sensitivity: entry.sensitivity, description: entry.description,
  })])));

const keysOf = (predicate) => Object.freeze(DECLARED_RELEASE_KEYS.filter(predicate).map(({ key }) => key));

/** IAM keys the employee build reads from the environment: every field key plus the client secret. */
export const RELEASE_CONFIG_KEYS = keysOf(({ module, field, refField, ci }) => module === 'IAM' && (field !== undefined || refField !== undefined) && ci);

/**
 * Desktop shell update feed keys (not part of the IAM plugin patch layer).
 *
 * `HELUO_DESKTOP_UPDATE_ALLOW_INSECURE_HTTP` is the packager's explicit decision
 * that the intranet update feed may be plain `http://`. It is a separate switch
 * from `HELUO_IAM_ALLOW_INSECURE_HTTP`: the installers travel on a different
 * chain than IAM credentials, so accepting one in the clear does not accept the
 * other. The switch never reaches the patch layer; it is recorded in the update
 * section of the packaged `enterprise-config.json` as `allowInsecureHttp: true`,
 * which is what the shell reads at run time.
 */
export const DESKTOP_UPDATE_CONFIG_KEYS = keysOf(({ key }) => key.startsWith('HELUO_DESKTOP_UPDATE_'));

/**
 * Desktop sign-in presentation keys (not part of the IAM plugin patch layer).
 *
 * The toolbar names the sign-in site: the product default is the built-in
 * name, and an enterprise that runs a differently branded identity platform can
 * rename it here without a code change. The value travels in the presentation
 * section of the packaged `enterprise-config.json`; the shell reads it and the
 * IAM plugin never sees the key.
 */
export const DESKTOP_PRESENTATION_CONFIG_KEYS = keysOf(({ key }) => key === 'HELUO_IAM_DISPLAY_NAME');

/**
 * The extensions an employee package can carry besides the enterprise base: each role with the
 * package that implements it, and whether it can be limited to networks.
 */
export const DESKTOP_EXTENSION_REGISTRY = Object.freeze(ENTERPRISE_CONFIG.build.extensions.map((entry) => Object.freeze({ zoneKey: true, ...entry })));
/**
 * The keys that decide which extensions an employee package carries: the list, then a zone key per
 * registered extension that can be limited to networks.
 */
export const DESKTOP_EXTENSION_CONFIG_KEYS = Object.freeze([DESKTOP_EXTENSIONS_KEY,
  ...DESKTOP_EXTENSION_REGISTRY.filter(({ zoneKey }) => zoneKey).map(({ role }) => desktopExtensionZonesKey(role))]);

/** Every desktop key: read from the configuration file as well as from the environment. */
export const DESKTOP_RELEASE_KEYS = Object.freeze([...DESKTOP_UPDATE_CONFIG_KEYS, ...DESKTOP_PRESENTATION_CONFIG_KEYS, ...DESKTOP_EXTENSION_CONFIG_KEYS]);

/**
 * Network zone keys (issue #776): the DOP entries of the development/test network
 * and of the office network. They travel in the install section of the packaged
 * `enterprise-config.json`, which the installer reads before any plugin is
 * installed; no plugin sees them.
 */
export const NETWORK_ZONE_CONFIG_KEYS = keysOf(({ module }) => module === 'NETWORK_ZONE');

/** The Xiaoyuan connection keys: the seven that are not tokens. They fill the package's unified configuration file. */
export const XIAOYUAN_CONFIG_KEYS = keysOf(({ module, sensitivity }) => module === 'XIAOYUAN' && sensitivity !== 'secret');

/**
 * Keys that are secrets of an extension other than IAM, each with a fixed reference: the
 * employee package delivers them in its secrets manifest, one encrypted file each
 * (CORP-DSH-ARCH-009 §7.3).
 */
export const DELIVERED_SECRET_KEYS = keysOf(({ ci, sensitivity, ref }) => ci && sensitivity === 'secret' && ref !== undefined);

/**
 * The delivered secrets the environment gives, each as the manifest lists it: the owning
 * package, the namespace, the field it fills and the value, as written. A key that is unset
 * or blank is left out: a secret reaches a terminal only as the package delivers it.
 */
export function deliveredSecretsFromEnv(env = {}) {
  return DECLARED_RELEASE_KEYS
    .filter(({ key, ci, sensitivity, ref }) => ci && sensitivity === 'secret' && ref !== undefined
      && typeof env[key] === 'string' && env[key].trim() !== '')
    .map(({ key, namespace, field }) => ({ plugin: ENTERPRISE_CONFIG[namespace].owner, namespace, field, value: env[key] }));
}

/** The runner token: the only secret the workflow may map that is not configuration. */
export const RELEASE_TOKEN_SECRET = 'GITHUB_TOKEN';

/** The one Secret of the `release-bundle` environment: the release configuration document, as JSON text. */
export const RELEASE_CONFIG_SECRET = 'HELUO_RELEASE_CONFIG';

/**
 * Keys the release configuration document may carry: every declared key the CI can give. The Gitee
 * keys are declared but never carried: the employee package ships the engineering suite
 * configuration-neutral, so there is no Gitee row for their values to reach.
 */
export const RELEASE_DOCUMENT_KEYS = keysOf(({ ci }) => ci);

/** The entry a key was declared with, declared or legacy. */
export function releaseEntryOf(key) {
  return DECLARED_RELEASE_KEYS.find((entry) => entry.key === key) ?? LEGACY_RELEASE_KEYS[key];
}

/**
 * The document's sections, in declaration order: the part of the document each sits under, the
 * name the namespace has there, and the keys under it, each with the path it is written at. A key
 * the document cannot carry is listed too, so that a document which names it is refused with the
 * declaration's own reason and not as unknown. A key without a path has no section. A key that
 * differs by network sits under its network's name and names it in `network`.
 */
export const RELEASE_DOCUMENT_SECTIONS = Object.freeze(NAMESPACE_ORDER.map((namespace) => {
  const group = ENTERPRISE_CONFIG[namespace];
  const under = group.under;
  const name = group.section ?? namespace;
  const { networks } = group;
  const leaves = Object.entries(group.keys ?? {})
    .map(([key, entry]) => ({ key, entry }))
    .filter(({ entry }) => entry !== null && typeof entry === 'object')
    .map(({ key, entry }) => {
      const split = entry.path === undefined ? networkOf(networks, entry.field) : undefined;
      return { key, steps: documentStepsOf(networks, entry), ...(split === undefined ? {} : { network: split.network }) };
    })
    .filter(({ steps }) => steps !== undefined)
    .map(({ key, steps, network }) => {
      const reason = Object.hasOwn(LEGACY_RELEASE_KEYS, key) ? 'the employee build does not read it' : releaseEntryOf(key).reason;
      return Object.freeze({
        key, steps: Object.freeze(steps), path: `${under}.${name}.${steps.join('.')}`,
        ...(network === undefined ? {} : { network }),
        ci: reason === undefined, ...(reason === undefined ? {} : { reason }),
      });
    });
  return Object.freeze({ under, name, namespace, owner: group.owner ?? null, ...(networks === undefined ? {} : { networks: Object.freeze({ ...networks }) }), leaves: Object.freeze(leaves) });
}));

const DOCUMENT_LEAVES = new Map(RELEASE_DOCUMENT_SECTIONS.flatMap((section) => section.leaves.map((leaf) => [leaf.key, leaf])));
const SECTION_TREES = new Map(RELEASE_DOCUMENT_PARTS.map((part) => [part,
  new Map(RELEASE_DOCUMENT_SECTIONS.filter((section) => section.under === part).map((section) => [section.name, treeOf(section)]))]));

/** Where a key sits in the document, as a refusal names it: `plugin.xiaoyuan.dev.pulsarToken`. */
export const releaseDocumentPathOf = (key) => DOCUMENT_LEAVES.get(key)?.path;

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
 * The document a record of keys is written as: two parts, common first, with a section per
 * namespace under its part and each key at its path. A key the record does not hold is left out,
 * and so is one the document cannot carry; a part with nothing left is left out too. Parts,
 * sections and leaves follow the declaration, so the same record is always the same text.
 */
export function releaseDocumentOf(record = {}) {
  const parts = {};
  for (const { under, name, leaves } of RELEASE_DOCUMENT_SECTIONS) {
    for (const leaf of leaves) {
      if (leaf.ci === false || !Object.hasOwn(record, leaf.key)) continue;
      let at = (parts[under] ??= {})[name] ??= {};
      for (const step of leaf.steps.slice(0, -1)) {
        at[step] ??= {};
        at = at[step];
      }
      at[leaf.steps.at(-1)] = record[leaf.key];
    }
  }
  return Object.fromEntries(RELEASE_DOCUMENT_PARTS.filter((part) => Object.hasOwn(parts, part)).map((part) => [part, parts[part]]));
}

/** The document as text, the way the skeleton and the staged file are written. */
export const releaseDocumentText = (record) => `${JSON.stringify(releaseDocumentOf(record), null, 2)}\n`;

const declaredDeclarations = (module) => Object.freeze(Object.fromEntries(
  DECLARED_RELEASE_KEYS.filter((entry) => entry.module === module).map(({ key, ...entry }) => [key, entry]),
));
/** The declared entries of one module as the makers read them: key -> entry. */
export const IAM_DECLARATIONS = declaredDeclarations('IAM');
export const GITEE_DECLARATIONS = declaredDeclarations('GITEE');
export const DESKTOP_DECLARATIONS = declaredDeclarations('DESKTOP');

/** Every key a declaration knows, whatever entry it arrives through. */
const KNOWN_RELEASE_KEYS = new Set([...DECLARED_RELEASE_KEYS.map(({ key }) => key), ...Object.keys(LEGACY_RELEASE_KEYS)]);
const ENV_READ = /(?:process\.env(?:\.|\[\s*['"])|os\.(?:Getenv|LookupEnv)\(\s*['"])(HELUO_[A-Z0-9_]+)/gu;
const DECLARED_KEY_NAMES = new Set(DECLARED_RELEASE_KEYS.map(({ key }) => key));

/**
 * Release keys reach a terminal as configuration and credential references, never
 * as environment variables: they are read by the build tools alone. This is a
 * static scan of the read forms a regular expression can see.
 */
export function runtimeReadsOfReleaseKeys(text) {
  return [...new Set([...text.matchAll(ENV_READ)].map((match) => match[1]).filter((key) => DECLARED_KEY_NAMES.has(key)))];
}

const RELEASE_KEY = /^HELUO_(?!FORGE_)[A-Z0-9_]+$/u;

/**
 * `HELUO_` variables the mapped environment carries but no declaration knows. The
 * configuration-file parser refuses an unknown key; the environment source used to
 * filter by list instead, so a mistyped key was dropped without a word.
 */
export function unknownReleaseEnvKeys(env = {}) {
  return Object.keys(env).filter((key) => RELEASE_KEY.test(key) && !KNOWN_RELEASE_KEYS.has(key)).sort();
}

const configInvalid = (message, code = 'CONFIG_INVALID') => Object.assign(new Error(message), { code });

/**
 * Parse the release configuration document: the value of `HELUO_RELEASE_CONFIG`.
 *
 * A JSON object with two parts, `common` and `plugin`, a section per namespace under its part,
 * each key at the path its declaration names and a string for its value. A blank value is left
 * out, as an unset variable was. Another shape, an unknown part, section or path, a section put
 * under the wrong part, a key the document cannot carry or a value that is not a string is
 * refused by its path. A malformed document is reported by its position alone: the parser's own
 * message quotes the text around the fault, and that text holds credentials.
 *
 * @returns {Record<string, string>} the keys that are set, in declaration order.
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
  return Object.fromEntries(RELEASE_DOCUMENT_KEYS.filter((key) => found.has(key)).map((key) => [key, found.get(key)]));
}

/** Read a section or one group of it: every property is a key at its path, or a group of keys. */
function readGroup(tree, prefix, body, found) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw configInvalid(`${prefix} must be a JSON object`);
  for (const [step, value] of Object.entries(body)) {
    const path = `${prefix}.${step}`;
    const group = tree.groups.get(step);
    if (group !== undefined) {
      readGroup(group, path, value, found);
      continue;
    }
    const leaf = tree.leaves.get(step);
    if (leaf === undefined) {
      throw configInvalid(`unknown configuration key in the release configuration: ${path} (refusing to guess where it belongs)`, 'CONFIG_UNKNOWN_KEY');
    }
    if (leaf.ci === false) throw configInvalid(`${path} cannot come from the release configuration: ${leaf.reason}`);
    if (typeof value !== 'string') throw configInvalid(`${path} must be a string`);
    if (/[\r\n\0]/u.test(value)) throw configInvalid(`${path} must be a single line`);
    if (value.trim() !== '') found.set(leaf.key, value);
  }
}

const RELEASE_KEY_IN_TEXT = /\bHELUO_(?!FORGE_)[A-Z0-9_]+\b/gu;

/**
 * The same refusal with every key named as the document names it. The readers were written for
 * the environment, where a value is `HELUO_XIAOYUAN_DEV_API_BASE_URL`; in a document the same
 * value is `plugin.xiaoyuan.dev.apiBaseUrl`, and that is what the administrator wrote.
 */
export function nameReleaseDocumentPaths(message) {
  if (typeof message !== 'string') return message;
  return message.replace(RELEASE_KEY_IN_TEXT, (key) => DOCUMENT_LEAVES.get(key)?.path ?? key);
}

const splitList = (text) => text.split(',').map((item) => item.trim()).filter((item) => item !== '');

/** `dev, office` in the network order, or a refusal that names the key. */
function networkZonesOf(key, raw) {
  const zones = splitList(raw);
  if (zones.some((zone) => !RELEASE_NETWORKS.includes(zone)) || new Set(zones).size !== zones.length) {
    throw configInvalid(`${key} must list dev, office or both, at most once each`);
  }
  return RELEASE_NETWORKS.filter((network) => zones.includes(network));
}

/**
 * The extensions the configuration enables, each with the networks it runs in when its zone key
 * is set, or null when none is enabled. They become rows of the employee package's manifest, in the
 * order of the list. A zone key counts only for an extension the list names: one set for another
 * role is a configuration error, not a value to keep. An extension that is not limited to networks
 * has no zone key and always runs in both.
 */
export function desktopExtensionsConfigFromEnv(source = {}) {
  const enabled = [];
  const raw = source[DESKTOP_EXTENSIONS_KEY];
  for (const role of typeof raw === 'string' ? splitList(raw) : []) {
    if (!DESKTOP_EXTENSION_REGISTRY.some((entry) => entry.role === role)) {
      throw configInvalid(`${DESKTOP_EXTENSIONS_KEY} lists ${role}, which is not a registered desktop extension (registered: ${DESKTOP_EXTENSION_REGISTRY.map(({ role: name }) => name).join(', ')})`);
    }
    if (enabled.includes(role)) throw configInvalid(`${DESKTOP_EXTENSIONS_KEY} lists ${role} twice`);
    enabled.push(role);
  }
  const extensions = [];
  for (const { role, zoneKey } of DESKTOP_EXTENSION_REGISTRY) {
    const key = desktopExtensionZonesKey(role);
    const zones = zoneKey ? source[key] : undefined;
    if (typeof zones !== 'string' || zones.trim() === '') {
      if (enabled.includes(role)) extensions.push({ role });
      continue;
    }
    if (!enabled.includes(role)) throw configInvalid(`${key} is set, but ${DESKTOP_EXTENSIONS_KEY} does not list ${role}`);
    extensions.push({ role, networkZones: networkZonesOf(key, zones) });
  }
  // The list's order is the package's: an extension's zone key does not move it.
  extensions.sort((left, right) => enabled.indexOf(left.role) - enabled.indexOf(right.role));
  return enabled.length === 0 ? null : extensions;
}

/** The package that implements a role of the registry. The role was judged where the list was read. */
export const registeredExtension = (role) => DESKTOP_EXTENSION_REGISTRY.find((entry) => entry.role === role)?.package;

const CHANNEL_RE = /^[a-z0-9][a-z0-9-]*$/u;
/** Long enough for a real platform name, short enough for the toolbar. */
export const DISPLAY_NAME_MAX_LENGTH = 40;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/u;

/**
 * The desktop sign-in toolbar's name for the identity platform, or null when
 * the packager left the built-in default. A name that would break the toolbar
 * is a configuration error, not something to trim silently.
 */
export function desktopPresentationConfigFromEnv(env = {}) {
  const raw = env.HELUO_IAM_DISPLAY_NAME;
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  const iamDisplayName = raw.trim();
  if (iamDisplayName.length > DISPLAY_NAME_MAX_LENGTH) {
    const error = new Error(`HELUO_IAM_DISPLAY_NAME must be at most ${DISPLAY_NAME_MAX_LENGTH} characters`);
    error.code = 'CONFIG_INVALID';
    throw error;
  }
  if (CONTROL_CHARS.test(iamDisplayName)) {
    const error = new Error('HELUO_IAM_DISPLAY_NAME must not contain control characters');
    error.code = 'CONFIG_INVALID';
    throw error;
  }
  return { iamDisplayName };
}

/** An entry is an origin only: an absolute http(s) URL without credentials, path, query or fragment. */
function networkZoneOrigin(raw, key) {
  const invalid = (detail) => Object.assign(new Error(`${key} ${detail}`), { code: 'CONFIG_INVALID' });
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
 * Extract the network zone rules from environment variables, or null when both
 * keys are unset. The zone is decided by which of the two DOP entries answers,
 * so both must be given and they must differ; one alone is a configuration
 * error rather than a package that can never decide.
 */
export function networkZonesConfigFromEnv(env = {}) {
  const given = NETWORK_ZONE_CONFIG_KEYS.filter((key) => typeof env[key] === 'string' && env[key].trim() !== '');
  if (given.length === 0) return null;
  if (given.length !== NETWORK_ZONE_CONFIG_KEYS.length) {
    throw Object.assign(new Error(`${given[0]} needs ${NETWORK_ZONE_CONFIG_KEYS.filter((key) => !given.includes(key)).join(' and ')}`), { code: 'CONFIG_INVALID' });
  }
  const [dev, office] = NETWORK_ZONE_CONFIG_KEYS.map((key) => networkZoneOrigin(env[key].trim(), key));
  if (dev === office) {
    throw Object.assign(new Error('HELUO_NETWORK_ZONE_DEV_DOP and HELUO_NETWORK_ZONE_OFFICE_DOP must be different entries'), { code: 'CONFIG_INVALID' });
  }
  return { dev, office };
}

/**
 * Extract validated desktop update configuration from environment variables.
 * Returns null when `HELUO_DESKTOP_UPDATE_URL` is unset or empty.
 *
 * The feed is `https://` unless the packager has explicitly accepted an intranet
 * `http://` feed. Only the literal `true` counts as that acceptance.
 */
export function desktopUpdateConfigFromEnv(env = {}) {
  const rawUrl = env.HELUO_DESKTOP_UPDATE_URL;
  if (typeof rawUrl !== 'string' || rawUrl.trim() === '') return null;
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    const error = new Error('HELUO_DESKTOP_UPDATE_URL must be a valid absolute URL');
    error.code = 'CONFIG_INVALID';
    throw error;
  }
  const allowInsecureHttp = env.HELUO_DESKTOP_UPDATE_ALLOW_INSECURE_HTTP === 'true';
  const schemeAllowed = parsed.protocol === 'https:' || (parsed.protocol === 'http:' && allowInsecureHttp);
  if (!schemeAllowed) {
    const error = new Error(
      allowInsecureHttp
        ? 'HELUO_DESKTOP_UPDATE_URL must use https:// or http://'
        : 'HELUO_DESKTOP_UPDATE_URL must use https://, or http:// with HELUO_DESKTOP_UPDATE_ALLOW_INSECURE_HTTP=true',
    );
    error.code = 'CONFIG_INVALID';
    throw error;
  }
  if (parsed.username !== '' || parsed.password !== '') {
    const error = new Error('HELUO_DESKTOP_UPDATE_URL must not contain embedded credentials');
    error.code = 'CONFIG_INVALID';
    throw error;
  }
  if (parsed.search || parsed.hash) {
    const error = new Error('HELUO_DESKTOP_UPDATE_URL must not contain query or hash');
    error.code = 'CONFIG_INVALID';
    throw error;
  }
  const rawChannel = env.HELUO_DESKTOP_UPDATE_CHANNEL;
  const channel = typeof rawChannel === 'string' && rawChannel.trim() !== '' ? rawChannel.trim() : 'stable';
  if (!CHANNEL_RE.test(channel)) {
    const error = new Error('HELUO_DESKTOP_UPDATE_CHANNEL must match ^[a-z0-9][a-z0-9-]*$');
    error.code = 'CONFIG_INVALID';
    throw error;
  }
  const rawPublicKey = env.HELUO_DESKTOP_UPDATE_PUBLIC_KEY;
  const publicKey = typeof rawPublicKey === 'string' && rawPublicKey.trim() !== '' ? rawPublicKey.trim() : undefined;
  return {
    feedUrl: parsed.href.replace(/\/+$/u, ''),
    channel,
    ...(publicKey === undefined ? {} : { publicKey }),
    // Only an `http://` feed carries the switch: the shell accepts it in the clear
    // because the packaged configuration says so, never by its own judgement.
    ...(parsed.protocol === 'http:' ? { allowInsecureHttp: true } : {}),
  };
}

/**
 * Render the mapped environment in the `.env` text format the maker parses.
 *
 * Unset and empty variables are skipped, so a packager who has not configured
 * an optional key needs no placeholder. Only the declared IAM keys are rendered:
 * the desktop and network zone keys go straight into the package's unified
 * configuration file, the Gitee and Nacos keys are not read by this build, and
 * an unknown `HELUO_` key is refused by the caller before this runs. A value with a line break becomes a second, malformed line
 * and is refused by the maker's parser under the key's name, never with the value.
 */
export function configTextFromEnv(env) {
  const lines = [];
  for (const key of RELEASE_CONFIG_KEYS) {
    const value = env[key];
    if (typeof value !== 'string' || value === '') continue;
    lines.push(`${key}=${value}`);
  }
  return lines.length === 0 ? '' : `${lines.join('\n')}\n`;
}
