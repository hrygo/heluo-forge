/**
 * The codes of a refused trusted open, as the shell answers the Host's base and
 * the base repeats them to the plugin that asked. Declared once more in the base
 * (`packages/forge-core-iam/src/desktop-channel.mjs`), which cannot import from
 * here; a contract test keeps the two in step.
 *
 * `UNAVAILABLE` and `SESSION_UNAVAILABLE` say there is nothing to lend: the plugin does
 * what it would without the capability. The rest refuse the request itself.
 */
export const TRUSTED_OPEN = Object.freeze({
  /** No sign-in session is kept in this process, so there is nothing to lend. */
  UNAVAILABLE: 'TRUSTED_OPEN_UNAVAILABLE',
  /** The request is not a well-formed one. */
  REQUEST_INVALID: 'TRUSTED_REQUEST_INVALID',
  /** The employee package registered nothing for this plugin. */
  PLUGIN_UNKNOWN: 'TRUSTED_PLUGIN_UNKNOWN',
  /** The address is not an absolute http(s) one without credentials. */
  URL_INVALID: 'TRUSTED_URL_INVALID',
  /** The address is not on an origin the package registered for this plugin. */
  ORIGIN_NOT_ALLOWED: 'TRUSTED_ORIGIN_NOT_ALLOWED',
  /** The shell has not signed in during this process, so no identity platform is known. */
  SESSION_UNAVAILABLE: 'TRUSTED_SESSION_UNAVAILABLE',
  /** The window could not be made ready. */
  WINDOW_FAILED: 'TRUSTED_WINDOW_FAILED',
});
