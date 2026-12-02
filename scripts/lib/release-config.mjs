/**
 * Enterprise configuration keys of the unified build (CORP-DSH-PLAN-026 §4.0).
 *
 * One list serves both consumers: `check:repo` admits exactly these names as
 * `secrets.*` references in the release-bundle workflow, and the employee
 * package builder turns the mapped environment variables into maker entries.
 * A key missing here can be neither read by the workflow nor injected.
 *
 * `HELUO_IAM_ISSUER` is listed so that setting it is *refused* by name: the
 * issuer comes from the Discovery document, and the maker rejects both keys
 * together. `HELUO_IAM_ALLOW_INSECURE_HTTP` is a maker-side switch that never
 * reaches the patch layer as such; confidential mode writes it as the plugin's
 * `allowInsecureClientAuthHttp`. `HELUO_IAM_CLIENT_SECRET` never enters the
 * patch layer. The unified build carries it in the installer attachment
 * inside the employee ZIP. An internal build can explicitly also include
 * it in the enterprise TGZ.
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

/** The runner token: the only secret the workflow may map that is not configuration. */
export const RELEASE_TOKEN_SECRET = 'GITHUB_TOKEN';

export function isReleaseSecret(name) {
  return (
    name === RELEASE_TOKEN_SECRET ||
    RELEASE_CONFIG_KEYS.includes(name) ||
    DESKTOP_UPDATE_CONFIG_KEYS.includes(name)
  );
}

const CHANNEL_RE = /^[a-z0-9][a-z0-9-]*$/u;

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
