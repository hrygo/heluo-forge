/**
 * Release configuration keys of the unified build (CORP-DSH-PLAN-026 §4.0, CORP-DSH-ENG-005 §4).
 *
 * Every key is declared by the package that consumes it (`src/private-config.mjs`); this
 * module aggregates those declarations for the maker, `check:repo` and the contract report.
 * No configuration key name is spelled a second time here. The inputs of the build itself
 * are declared below, next to the code that reads them.
 *
 * `HELUO_IAM_CLIENT_SECRET` never enters the patch layer: it travels beside the plugin
 * tarball for first-run provisioning. The desktop keys and the network zone keys never
 * enter a patch layer either: the employee build writes them into the sidecars that the
 * shell and the installer read.
 *
 * The Xiaoyuan keys and the Nacos keys are still listed on the tool side. They join the
 * declarations with the secrets-delivery batches (CORP-DSH-PLAN-040 §4.3, §4.4).
 */
import { PRIVATE_CONFIG as IAM } from '../../packages/forge-core-iam/src/private-config.mjs';
import { PRIVATE_CONFIG as GITEE } from '../../packages/forge-plugin-gitee/src/private-config.mjs';
import { NACOS_ENV_MAP } from './nacos-release.mjs';
import { PRIVATE_CONFIG as DESKTOP } from '../../services/forge-desktop/src/private-config.mjs';

/** Inputs of the unified build itself: given as command-line options in both entries.
 * The public ones travel as variables; an intranet address travels as a secret
 * like every other private value (CORP-DSH-ENG-005 §3.3). */
const BUILD_INPUTS = Object.freeze({
  HELUO_PUBLIC_LICENSE: {
    sensitivity: 'public', kind: 'text', required: true, channel: 'variable',
    description: '公开制品声明的许可证标识',
  },
  HELUO_WITH_ENGINEERING: {
    sensitivity: 'public', kind: 'boolean', required: false, channel: 'variable',
    description: '员工包是否附带研发扩展包',
  },
  HELUO_COMPANION_NPM_REGISTRY: {
    sensitivity: 'private', kind: 'url', required: false, channel: 'secret',
    description: '研发套件伴随包的 npm 源，内网地址，构建机匿名只读取包；为空时产物不含可选的伴随包',
  },
});

/**
 * Inputs of the employee package itself (issue #776). The two values are the DOP
 * entries of the development/test network and of the office network. The employee
 * build writes them into the packaged `network-zones.json`: the installer probes
 * each entry once at install time and records the zone that answered, and the
 * enterprise base and the DOP plugins read that record. No plugin sees the keys,
 * so no package declares them. `field` is where a value lands in that file: the
 * `dop` entry of a zone, by zone id.
 */
const PACKAGE_INPUTS = Object.freeze({
  HELUO_NETWORK_ZONE_DEV_DOP: {
    field: 'zones.dev.dop', sensitivity: 'private', kind: 'url', required: false,
    description: '开发测试网的 DOP 入口，只接受 http(s) origin；写入员工包的 network-zones.json，安装时各探测一次以判定所在网络',
  },
  HELUO_NETWORK_ZONE_OFFICE_DOP: {
    field: 'zones.office.dop', sensitivity: 'private', kind: 'url', required: false,
    description: '办公网的 DOP 入口，只接受 http(s) origin；须与开发测试网入口同时给出且不同',
  },
});

/**
 * Keys still owned by tool-side lists. They are named here so the workflow guard and the
 * contract report see the whole surface, but their shape is not yet declared per package.
 */
export const LEGACY_RELEASE_KEYS = Object.freeze({
  HELUO_XIAOYUAN_DEV_CONFIG: { module: 'XIAOYUAN', ci: true, sensitivity: 'secret', description: '小原 DEV 环境的连接信息与令牌（JSON）' },
  HELUO_XIAOYUAN_OA_CONFIG: { module: 'XIAOYUAN', ci: true, sensitivity: 'secret', description: '小原 OA 环境的连接信息与令牌（JSON）' },
  ...Object.fromEntries(Object.keys(NACOS_ENV_MAP).map((key) => [key, {
    module: 'NACOS', ci: false, sensitivity: key === 'HELUO_NACOS_PASSWORD' ? 'secret' : 'private',
    description: '技能管理器独立包的企业技能库配置；员工构建不读取',
  }])),
});

const declared = [
  ...Object.entries(IAM).map(([key, entry]) => ({ key, module: 'IAM', channel: 'secret', ci: true, ...entry })),
  ...Object.entries(GITEE).map(([key, entry]) => ({ key, module: 'GITEE', channel: 'secret', ci: true, ...entry })),
  ...Object.entries(DESKTOP).map(([key, entry]) => ({ key, module: 'DESKTOP', channel: 'secret', ci: true, ...entry })),
  ...Object.entries(PACKAGE_INPUTS).map(([key, entry]) => ({ key, module: 'NETWORK_ZONE', channel: 'secret', ci: true, ...entry })),
  ...Object.entries(BUILD_INPUTS).map(([key, entry]) => ({ key, module: 'BUILD', ci: true, ...entry })),
];

/** One record per declared key, in declaration order. */
export const DECLARED_RELEASE_KEYS = Object.freeze(declared.map((entry) => Object.freeze(entry)));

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
 * other. The switch never reaches the patch layer; it is recorded in the
 * packaged `desktop-update.json` as `allowInsecureHttp: true`, which is what
 * the shell reads at run time.
 */
export const DESKTOP_UPDATE_CONFIG_KEYS = keysOf(({ key }) => key.startsWith('HELUO_DESKTOP_UPDATE_'));

/**
 * Desktop sign-in presentation keys (not part of the IAM plugin patch layer).
 *
 * The toolbar names the sign-in site: the product default is the built-in
 * name, and an enterprise that runs a differently branded identity platform can
 * rename it here without a code change. The value travels in the packaged
 * `desktop-presentation.json`; the shell reads that file and the IAM plugin
 * never sees the key.
 */
export const DESKTOP_PRESENTATION_CONFIG_KEYS = keysOf(({ key }) => key === 'HELUO_IAM_DISPLAY_NAME');

/** Every desktop key: read from the configuration file as well as from the environment. */
export const DESKTOP_RELEASE_KEYS = Object.freeze([...DESKTOP_UPDATE_CONFIG_KEYS, ...DESKTOP_PRESENTATION_CONFIG_KEYS]);

/**
 * Network zone keys (issue #776): the DOP entries of the development/test network
 * and of the office network. They travel in the packaged `network-zones.json`,
 * which the installer reads before any plugin is installed; no plugin sees them.
 */
export const NETWORK_ZONE_CONFIG_KEYS = keysOf(({ module }) => module === 'NETWORK_ZONE');

export const XIAOYUAN_RELEASE_CONFIG_KEYS = Object.freeze(
  Object.entries(LEGACY_RELEASE_KEYS).filter(([, entry]) => entry.module === 'XIAOYUAN' && entry.ci).map(([key]) => key),
);

/** Declared keys the configuration file accepts; the build's own inputs are command-line options. */
export const DECLARED_FILE_KEYS = keysOf(({ module }) => module !== 'BUILD');

/** Every `HELUO_` key the configuration file parser accepts. */
export const FILE_RELEASE_KEYS = Object.freeze([
  ...keysOf(({ module }) => module !== 'BUILD'),
  ...Object.keys(LEGACY_RELEASE_KEYS),
]);

/** The runner token: the only secret the workflow may map that is not configuration. */
export const RELEASE_TOKEN_SECRET = 'GITHUB_TOKEN';

/** Configuration secrets the workflow must map: declared keys plus the legacy Xiaoyuan pair.
 * The build's own inputs are among them when their value is private, such as the
 * companion registry. The Gitee keys are declared but never mapped: the employee package
 * ships the engineering suite configuration-neutral, so there is no Gitee row for their
 * values to reach. */
export const CI_SECRET_KEYS = Object.freeze([
  ...keysOf(({ ci, channel }) => ci && channel === 'secret'),
  ...XIAOYUAN_RELEASE_CONFIG_KEYS,
]);

/** Configuration variables the workflow must read: the build's public inputs only. */
export const CI_VARIABLE_KEYS = keysOf(({ channel }) => channel === 'variable');

export function isReleaseSecret(name) {
  return name === RELEASE_TOKEN_SECRET || CI_SECRET_KEYS.includes(name);
}

/** Every key a declaration or a legacy list knows, whatever entry it arrives through. */
const KNOWN_RELEASE_KEYS = new Set([...DECLARED_RELEASE_KEYS.map(({ key }) => key), ...Object.keys(LEGACY_RELEASE_KEYS)]);
const TEMPLATE_KEY = /^\s*#?\s*(HELUO_[A-Z0-9_]+)=/gmu;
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

/**
 * The configuration file template names exactly the declared file keys: a key it
 * omits cannot be discovered, and a key it lists that no declaration knows cannot
 * be used. Commented-out lines count: they document an optional key.
 */
export function configTemplateProblems(text) {
  const listed = [...text.matchAll(TEMPLATE_KEY)].map((match) => match[1]);
  const seen = new Set();
  const problems = [];
  for (const key of listed) {
    if (seen.has(key)) problems.push(`configuration template lists ${key} more than once`);
    seen.add(key);
  }
  for (const key of listed) {
    if (!DECLARED_FILE_KEYS.includes(key)) problems.push(`configuration template lists ${key}, which no declaration knows`);
  }
  for (const key of DECLARED_FILE_KEYS) {
    if (!seen.has(key)) problems.push(`configuration template does not list ${key}`);
  }
  return problems;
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
  return { schema: 'heluo-desktop-presentation/1', iamDisplayName };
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
  return { schema: 'heluo-network-zones/1', zones: [{ id: 'dev', dop: dev }, { id: 'office', dop: office }] };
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
    schema: 'heluo-desktop-update/1',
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
 * the desktop and network zone keys go straight into their sidecars, the Gitee
 * and Nacos keys are not read by this build, and an unknown `HELUO_` key is refused by the caller
 * before this runs. A value with a line break becomes a second, malformed line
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
