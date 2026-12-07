/**
 * Enterprise configuration keys of the unified build (CORP-DSH-PLAN-026 §4.0).
 *
 * The IAM list is shared by `check:repo` and the enterprise configuration
 * maker. The Xiaoyuan keys are scoped to the separate desktop build input
 * and only participate in the workflow secret allowlist here.
 *
 * `HELUO_IAM_ISSUER` is listed so that setting it is *refused* by name: the
 * issuer comes from the Discovery document, and the maker rejects both keys
 * together. `HELUO_IAM_ALLOW_INSECURE_HTTP` is a maker-side switch that never
 * reaches the patch layer as such; confidential mode writes it as the plugin's
 * `allowInsecureClientAuthHttp`. `HELUO_IAM_CLIENT_SECRET` never enters the
 * patch layer: it travels beside the plugin tarball for first-run provisioning.
 * Nacos configuration belongs to the standalone Skill Manager package builder;
 * the employee build neither maps nor reads those environment variables.
 */
export const RELEASE_CONFIG_KEYS = Object.freeze([
  'HELUO_IAM_AUTH_MODE',
  'HELUO_IAM_ISSUER',
  'HELUO_IAM_DISCOVERY_URL',
  'HELUO_IAM_REVOCATION_ENDPOINT',
  'HELUO_IAM_CLIENT_ID',
  'HELUO_IAM_SCOPES',
  'HELUO_IAM_CALLBACK_PORT',
  'HELUO_IAM_CALLBACK_ADDRESS',
  'HELUO_IAM_MANAGED_MODELS_BASE_URL',
  'HELUO_IAM_DEFAULT_PROVIDER',
  'HELUO_IAM_ALLOW_INSECURE_HTTP',
  'HELUO_IAM_CLIENT_AUTH_METHOD',
  'HELUO_IAM_CLIENT_SECRET_REF',
  'HELUO_IAM_CLIENT_SECRET',
]);

export const DESKTOP_UPDATE_CONFIG_FILE = 'desktop-update.json';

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
export const DESKTOP_UPDATE_CONFIG_KEYS = Object.freeze([
  'HELUO_DESKTOP_UPDATE_URL',
  'HELUO_DESKTOP_UPDATE_CHANNEL',
  'HELUO_DESKTOP_UPDATE_PUBLIC_KEY',
  'HELUO_DESKTOP_UPDATE_ALLOW_INSECURE_HTTP',
]);

/**
 * Desktop sign-in presentation keys (not part of the IAM plugin patch layer).
 *
 * The toolbar names the sign-in site: the product default is the built-in
 * name, and an enterprise that runs a differently branded identity platform can
 * rename it here without a code change. The value travels in the packaged
 * `desktop-presentation.json`; the shell reads that file and the IAM plugin
 * never sees the key.
 */
export const DESKTOP_PRESENTATION_CONFIG_KEYS = Object.freeze(['HELUO_IAM_DISPLAY_NAME']);

/**
 * Network zone keys (issue #776). The two values are the DOP entries of the
 * development/test network and of the office network. They travel in the
 * packaged `network-zones.json`; the installer probes each entry once at
 * install time, records the zone that answered, and the enterprise base and
 * the DOP plugins read that record. The IAM plugin never sees the keys.
 */
export const NETWORK_ZONE_CONFIG_KEYS = Object.freeze(['HELUO_NETWORK_ZONE_DEV_DOP', 'HELUO_NETWORK_ZONE_OFFICE_DOP']);

/** The runner token: the only secret the workflow may map that is not configuration. */
export const RELEASE_TOKEN_SECRET = 'GITHUB_TOKEN';
export const XIAOYUAN_RELEASE_CONFIG_KEYS = Object.freeze(['HELUO_XIAOYUAN_DEV_CONFIG', 'HELUO_XIAOYUAN_OA_CONFIG']);

export function isReleaseSecret(name) {
  return (
    name === RELEASE_TOKEN_SECRET ||
    RELEASE_CONFIG_KEYS.includes(name) ||
    DESKTOP_UPDATE_CONFIG_KEYS.includes(name) ||
    DESKTOP_PRESENTATION_CONFIG_KEYS.includes(name) ||
    NETWORK_ZONE_CONFIG_KEYS.includes(name) ||
    XIAOYUAN_RELEASE_CONFIG_KEYS.includes(name)
  );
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
 * an optional key needs no placeholder. Keys outside the list are ignored by
 * construction: they cannot be mapped into the workflow in the first place.
 * A value with a line break becomes a second, malformed line and is refused by
 * the maker's parser under the key's name, never with the value.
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
