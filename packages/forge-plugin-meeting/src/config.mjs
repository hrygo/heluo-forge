import { MeetingError } from './errors.mjs';

// The enterprise namespace as the base publishes it: the address of the meeting
// service and nothing else. The plugin has no credential.
export const CONFIG_KEYS = Object.freeze(['serverUrl']);

function addressText(value) {
  return typeof value === 'string' && value.length <= 512 && !/[\u0000-\u001f\u007f]/u.test(value);
}

/**
 * The root address of the meeting service as a normalized origin
 * (`http://meeting.corp.example:3000`), or undefined when `value` is not one:
 * `http` or `https`, a host, an optional port, and no path, query, fragment or
 * credentials. A lone `/` is the root and is dropped.
 */
export function parseServerUrl(value) {
  if (!addressText(value)) return undefined;
  let url;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.port === '0' || url.username || url.password
    || url.search || url.hash || (url.pathname !== '' && url.pathname !== '/')) return undefined;
  return url.origin;
}

/**
 * The enterprise namespace under the raw row: objects merge key by key, an array
 * or a scalar replaces what is there as a whole, and the row wins. Neither input
 * is changed.
 */
export function mergeConfig(base, override) {
  const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  const entries = Object.entries(base ?? {}).filter(([key]) => !Object.hasOwn(override ?? {}, key));
  for (const [key, value] of Object.entries(override ?? {})) {
    const current = Object.hasOwn(base ?? {}, key) ? base[key] : undefined;
    entries.push([key, isObject(current) && isObject(value) ? mergeConfig(current, value) : value]);
  }
  return Object.fromEntries(entries);
}

/**
 * The merged configuration. `serverUrl` may be absent: the plugin then loads and
 * its panel says the service is not configured. Present, it has to be an address
 * of the shape `parseServerUrl` accepts; any other key is refused.
 */
export function validateConfig(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { issues: [{ message: 'Expected a meeting configuration object' }] };
  }
  const issues = [];
  for (const key of Object.keys(input)) {
    if (!CONFIG_KEYS.includes(key)) issues.push({ path: [key], message: 'Unknown meeting configuration field' });
  }
  const serverUrl = input.serverUrl === undefined ? undefined : parseServerUrl(input.serverUrl);
  if (input.serverUrl !== undefined && serverUrl === undefined) {
    issues.push({ path: ['serverUrl'], message: 'Invalid meeting server address' });
  }
  if (issues.length > 0) return { issues };
  return { value: serverUrl === undefined ? {} : { serverUrl } };
}

/**
 * The configuration the plugin runs with: the enterprise namespace,
 * `forgeEnterpriseBase.meeting`, under the raw row configuration, so that a
 * field the patch layers spell out wins. The row is the value the Host hands to
 * `apply` only when there is no fiber to read it from: with a fiber, that value
 * is the row after its schema, defaults included, and would override the
 * namespace field by field.
 *
 * @param {{namespace?: object, hostConfig?: object, row?: object}} parts
 * @returns {{serverUrl?: string}}
 */
export function resolveConfig({ namespace, hostConfig = {}, row }) {
  const parsed = validateConfig(mergeConfig(namespace ?? {}, row ?? hostConfig));
  if (parsed.issues) throw new MeetingError('MEETING_CONFIG_INVALID');
  return parsed.value;
}

export const Config = Object.freeze({
  '~standard': Object.freeze({ version: 1, vendor: 'heluo', validate: validateConfig }),
});
