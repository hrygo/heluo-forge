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
 * Problems of the desktop extension registry: an extension is a role with the package that
 * implements it, each has a zone key of its own, and no zone key is left without a role.
 */
function extensionProblems(group) {
  const keys = Object.keys(group.keys ?? {});
  const extensions = group.extensions;
  if (!Array.isArray(extensions) || extensions.length === 0) return ['desktop.extensions must list the desktop extensions an employee package can carry'];
  const problems = [];
  if (!keys.includes(DESKTOP_EXTENSIONS_KEY)) problems.push(`desktop.keys must declare ${DESKTOP_EXTENSIONS_KEY}`);
  const roles = new Set();
  const packages = new Set();
  for (const entry of extensions) {
    if (entry === null || typeof entry !== 'object' || typeof entry.role !== 'string' || !ROLE_NAME.test(entry.role) || entry.role === 'xiaoyuan') {
      problems.push('desktop.extensions: a role is lower case with dashes, and Xiaoyuan is configured by its own keys');
      continue;
    }
    if (typeof entry.package !== 'string' || !entry.package.startsWith('@heluo/forge-')) {
      problems.push(`desktop.extensions: ${entry.role} must name the package that implements it`);
    } else if (packages.has(entry.package)) {
      problems.push(`desktop.extensions: ${entry.package} implements two roles`);
    }
    if (roles.has(entry.role)) problems.push(`desktop.extensions: ${entry.role} is registered twice`);
    roles.add(entry.role);
    packages.add(entry.package);
    if (!keys.includes(desktopExtensionZonesKey(entry.role))) problems.push(`desktop.extensions: ${entry.role} has no ${desktopExtensionZonesKey(entry.role)}`);
  }
  for (const key of keys.filter((name) => EXTENSION_ZONE_KEY.test(name))) {
    if (![...roles].some((role) => desktopExtensionZonesKey(role) === key)) problems.push(`desktop.${key}: no registered extension has this role`);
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
  for (const [namespace, group] of Object.entries(config)) {
    if (!NAMESPACE_NAME.test(namespace)) problems.push(`namespace ${namespace} must be lower camel case`);
    if (group === null || typeof group !== 'object') {
      problems.push(`namespace ${namespace} must be an object with an owner and its keys`);
      continue;
    }
    const keys = Object.entries(group.keys ?? {});
    // A namespace outside the order would drop its declared keys from every list silently.
    if (!NAMESPACE_ORDER.includes(namespace) && keys.some(([, entry]) => entry?.legacy === undefined)) {
      problems.push(`namespace ${namespace} holds declared keys but is not in the declaration order`);
    }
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
    if (namespace === 'desktop') problems.push(...extensionProblems(group));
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

/** The desktop extensions an employee package can carry: each role with the package that implements it. */
export const DESKTOP_EXTENSION_REGISTRY = Object.freeze(ENTERPRISE_CONFIG.desktop.extensions.map((entry) => Object.freeze({ ...entry })));
/** The keys that configure the desktop extensions: the list of those enabled, then a zone key per registered role. */
export const DESKTOP_EXTENSION_CONFIG_KEYS = Object.freeze([DESKTOP_EXTENSIONS_KEY, ...DESKTOP_EXTENSION_REGISTRY.map(({ role }) => desktopExtensionZonesKey(role))]);

/** Every desktop key: read from the configuration file as well as from the environment. */
export const DESKTOP_RELEASE_KEYS = Object.freeze([...DESKTOP_UPDATE_CONFIG_KEYS, ...DESKTOP_PRESENTATION_CONFIG_KEYS, ...DESKTOP_EXTENSION_CONFIG_KEYS]);

/**
 * Network zone keys (issue #776): the DOP entries of the development/test network
 * and of the office network. They travel in the install section of the packaged
 * `enterprise-config.json`, which the installer reads before any plugin is
 * installed; no plugin sees them.
 */
export const NETWORK_ZONE_CONFIG_KEYS = keysOf(({ module }) => module === 'NETWORK_ZONE');

/** The Xiaoyuan connection keys: the eight that are not tokens. They fill the package's unified configuration file. */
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
 * or blank is left out: an enterprise may provision such a reference instead of delivering it.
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

const DOCUMENT_KEY_SET = new Set(RELEASE_DOCUMENT_KEYS);
/** Why a declared key cannot come from the document, for the refusal that names it. */
const NOT_FROM_CI = new Map(DECLARED_RELEASE_KEYS.filter(({ ci }) => !ci).map(({ key, reason }) => [key, reason]));

/** The entry a key was declared with, declared or legacy. */
export function releaseEntryOf(key) {
  return DECLARED_RELEASE_KEYS.find((entry) => entry.key === key) ?? LEGACY_RELEASE_KEYS[key];
}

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
 * A JSON object of the keys the employee build reads, each with a string value. A blank value
 * is left out, as an unset variable was. Another shape, an unknown key or a key the document
 * cannot carry is refused by name. A malformed document is reported by its position alone:
 * the parser's own message quotes the text around the fault, and that text holds credentials.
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
    throw configInvalid('the release configuration must be a JSON object of keys and string values');
  }
  for (const [key, value] of Object.entries(document)) {
    if (RELEASE_KEY.test(key) === false || !KNOWN_RELEASE_KEYS.has(key)) {
      throw configInvalid(`unknown configuration key in the release configuration: ${key} (refusing to guess where it belongs)`, 'CONFIG_UNKNOWN_KEY');
    }
    if (!DOCUMENT_KEY_SET.has(key)) {
      throw configInvalid(`${key} cannot come from the release configuration: ${NOT_FROM_CI.get(key) ?? 'the employee build does not read it'}`);
    }
    if (typeof value !== 'string') throw configInvalid(`${key} must be a string`);
    if (/[\r\n\0]/u.test(value)) throw configInvalid(`${key} must be a single line`);
  }
  return Object.fromEntries(RELEASE_DOCUMENT_KEYS
    .filter((key) => typeof document[key] === 'string' && document[key].trim() !== '')
    .map((key) => [key, document[key]]));
}

const NETWORKS = Object.freeze(['dev', 'office']);

const splitList = (text) => text.split(',').map((item) => item.trim()).filter((item) => item !== '');

/** `dev, office` in the network order, or a refusal that names the key. */
function networkZonesOf(key, raw) {
  const zones = splitList(raw);
  if (zones.some((zone) => !NETWORKS.includes(zone)) || new Set(zones).size !== zones.length) {
    throw configInvalid(`${key} must list dev, office or both, at most once each`);
  }
  return NETWORKS.filter((network) => zones.includes(network));
}

/**
 * The desktop extensions the configuration enables, each with the networks it runs in when its
 * zone key is set, or null when none is enabled. The employee package declares this very list in
 * its unified configuration file (`install.desktopExtensions`). A zone key counts only for an
 * extension the list names: one set for another role is a configuration error, not a value to keep.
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
  for (const { role } of DESKTOP_EXTENSION_REGISTRY) {
    const key = desktopExtensionZonesKey(role);
    const zones = source[key];
    if (typeof zones !== 'string' || zones.trim() === '') {
      if (!enabled.includes(role)) continue;
      extensions.push({ role });
      continue;
    }
    if (!enabled.includes(role)) throw configInvalid(`${key} is set, but ${DESKTOP_EXTENSIONS_KEY} does not list ${role}`);
    extensions.push({ role, networkZones: networkZonesOf(key, zones) });
  }
  // The list's order is the package's: an extension's zone key does not move it.
  extensions.sort((left, right) => enabled.indexOf(left.role) - enabled.indexOf(right.role));
  return enabled.length === 0 ? null : extensions;
}

/**
 * The desktop extensions an employee package declares it carries (`install.desktopExtensions`),
 * each resolved to its package, or null when it declares none. The section is judged here,
 * where the registered roles are known; nothing that stages an extension guesses a package.
 */
export function desktopExtensionsFromInstall(value) {
  if (value === undefined) return null;
  const invalid = (reason) => configInvalid(`install.desktopExtensions ${reason}`, 'DESKTOP_CONFIG_INVALID');
  if (!Array.isArray(value) || value.length === 0) throw invalid('must be a non-empty array');
  const seen = new Set();
  return value.map((item) => {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) throw invalid('must list an object per extension');
    const registered = DESKTOP_EXTENSION_REGISTRY.find(({ role }) => role === item.role);
    if (registered === undefined) throw invalid(`lists an extension that is not registered: ${String(item.role)}`);
    if (seen.has(item.role)) throw invalid(`lists ${item.role} twice`);
    if (Object.keys(item).some((field) => !['role', 'networkZones'].includes(field))) throw invalid(`may only carry role and networkZones (${item.role})`);
    seen.add(item.role);
    if (item.networkZones === undefined) return { role: item.role, packageName: registered.package };
    const zones = item.networkZones;
    if (!Array.isArray(zones) || zones.length === 0 || zones.some((zone) => !NETWORKS.includes(zone)) || new Set(zones).size !== zones.length) {
      throw invalid(`has invalid network zones for ${item.role}: dev, office or both, at most once each`);
    }
    return { role: item.role, packageName: registered.package, networkZones: NETWORKS.filter((network) => zones.includes(network)) };
  });
}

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
