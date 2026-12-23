import { existsSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isTopic, populated } from './protocol.mjs';

const CREDENTIAL_REF = /^[A-Za-z_][A-Za-z_0-9]*$/u;
// `dev` and `office` are the environments of the enterprise namespace, as the base publishes
// it (CORP-DSH-ARCH-009 §7.2), named after the network each serves: the section of the release
// configuration document is that namespace as it is written. The other keys are the row's own settings.
const ENVIRONMENT_KEYS = Object.freeze(['dev', 'office']);
const KEYS = new Set([
  'enabled', 'botName', 'description', 'agent',
  'apiBaseUrl', 'brokerUrl', 'responseTopic', 'sdkDirectory', 'stateDirectory',
  'tlsTrustCertsFilePath', 'pulsarTokenRef',
  ...ENVIRONMENT_KEYS,
]);
const LEGACY_KEYS = new Set(['botId', 'userId', 'iamSubject', 'fileDeliveryTarget', 'fileUploadBaseUrl', 'defaultEnvironment', 'channel']);
const CONNECTION_KEYS = new Set(['apiBaseUrl', 'brokerUrl', 'responseNamespace']);
// What one environment's connection consists of, and the single connection an older row states.
const CONNECTION_PROFILE_KEYS = Object.freeze(['apiBaseUrl', 'brokerUrl', 'pulsarNamespace']);
const SINGLE_CONNECTION_KEYS = Object.freeze(['apiBaseUrl', 'brokerUrl', 'responseTopic', 'pulsarTokenRef']);
const NAMESPACE = /^[A-Za-z0-9_.-]+$/u;

export const ENVIRONMENTS = Object.freeze(['DEV', 'OA']);
/** The key of each environment in the configuration: the network it serves, as the installer names it. */
export const ENVIRONMENT_CONFIG_KEYS = Object.freeze({ DEV: 'dev', OA: 'office' });
/**
 * Where each environment's Pulsar token is read: a credential reference, `<namespace>_<field>`
 * (CORP-DSH-ARCH-009 §7.3). A token is never configuration. The employee package delivers it
 * in its secrets manifest — the only way it reaches a terminal — and its installer writes the
 * reference; the plugin only reads it here.
 */
export const ENVIRONMENT_TOKEN_REFS = Object.freeze({
  DEV: 'xiaoyuan_dev_pulsar_token',
  OA: 'xiaoyuan_office_pulsar_token',
});
/** The keys of the `xiaoyuan` namespace as the base publishes it: two environments and the bot's name. */
export const ENTERPRISE_FIELDS = Object.freeze([...ENVIRONMENT_KEYS, 'botName']);

function addressText(value) {
  return typeof value === 'string' && value.length <= 512 && !/[\u0000-\u001f\u007f]/u.test(value);
}

function parseAddress(value, schemes) {
  if (!addressText(value)) return undefined;
  try {
    const url = new URL(value);
    if (schemes.includes(url.protocol) && url.hostname && url.port !== '0' && !url.username && !url.password
      && !url.search && !url.hash) return url;
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
  }
}

export function parseBrokerUrl(value) {
  if (!addressText(value)) return undefined;
  const match = /^(pulsar(?:\+ssl)?):\/\/(.+)$/iu.exec(value.trim());
  if (!match) return undefined;
  const [, scheme, addresses] = match;
  const prefix = scheme + '://';
  const protocol = scheme.toLowerCase() + ':';
  const defaultPort = protocol === 'pulsar+ssl:' ? 6651 : 6650;
  const authorities = addresses.split(',').map((address) => address.trim());
  const brokers = [];
  for (const authority of authorities) {
    if (/[?#@\\\s]/u.test(authority) || /:\/?$/u.test(authority)) return undefined;
    const url = parseAddress(prefix + authority, [protocol]);
    // The SDK's cluster seed parser accepts hostnames and IPv4 addresses.
    if (!url || (url.pathname !== '' && url.pathname !== '/')
      || (authorities.length > 1 && url.hostname.startsWith('['))) return undefined;
    brokers.push({
      host: url.hostname.replace(/^\[|\]$/gu, ''),
      port: Number(url.port || defaultPort),
    });
  }
  return { brokerUrl: prefix + authorities.join(','), brokers };
}

function configuredEndpoints(input) {
  const api = parseAddress(input.apiBaseUrl, ['http:', 'https:']);
  const broker = parseBrokerUrl(input.brokerUrl);
  return {
    ...(api && { apiBaseUrl: api.origin + api.pathname.replace(/\/+$/u, '') }),
    ...(broker && { brokerUrl: broker.brokerUrl }),
  };
}

export function parseEndpoints(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || Object.keys(input).some((key) => !CONNECTION_KEYS.has(key))) return undefined;
  const endpoints = configuredEndpoints(input);
  if (!endpoints.apiBaseUrl || !endpoints.brokerUrl) return undefined;
  if (input.responseNamespace === undefined) return endpoints;
  if (!addressText(input.responseNamespace)) return undefined;
  const responseNamespace = input.responseNamespace.trim();
  return NAMESPACE.test(responseNamespace) ? { ...endpoints, responseNamespace } : undefined;
}

/**
 * One environment's connection as the enterprise namespace states it: the binding service,
 * the broker and the namespace, and nothing else. The response tenant is always `aim`; a
 * namespace written without it is read as lying under that tenant.
 */
export function parseEnvironmentConnection(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || Object.keys(input).length !== CONNECTION_PROFILE_KEYS.length
    || !CONNECTION_PROFILE_KEYS.every((key) => Object.hasOwn(input, key))) return undefined;
  const endpoints = parseEndpoints({ apiBaseUrl: input.apiBaseUrl, brokerUrl: input.brokerUrl });
  if (!endpoints || typeof input.pulsarNamespace !== 'string') return undefined;
  const pulsarNamespace = input.pulsarNamespace.startsWith('aim/') ? input.pulsarNamespace : 'aim/' + input.pulsarNamespace;
  if (!isTopic(`persistent://${pulsarNamespace}/aim-yai-bot-response`)) return undefined;
  return { apiBaseUrl: endpoints.apiBaseUrl, brokerUrl: endpoints.brokerUrl, pulsarNamespace };
}

/**
 * The enterprise namespace, `forgeEnterpriseBase.xiaoyuan`: each environment's connection
 * and the bot's name (CORP-DSH-ARCH-010 §9.2), under the keys of the networks `dev` and
 * `office`. Which environment is in use is not stated here: the plugin takes it from the
 * network zone the base publishes. Tokens are not among these fields either. A section that
 * states nothing is not configured.
 */
export function validateEnterpriseConfig(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { issues: [{ message: 'Expected the Xiaoyuan configuration object' }] };
  }
  const issues = [];
  const value = {};
  for (const key of Object.keys(input)) {
    if (!ENTERPRISE_FIELDS.includes(key)) issues.push({ path: [key], message: 'Unknown enterprise configuration field' });
  }
  for (const [id, key] of Object.entries(ENVIRONMENT_CONFIG_KEYS)) {
    if (input[key] === undefined) continue;
    const connection = parseEnvironmentConnection(input[key]);
    if (connection) value[key] = connection;
    else issues.push({ path: [key], message: `Invalid or incomplete ${id} connection` });
  }
  if (input.botName !== undefined) {
    if (populated(input.botName) && input.botName.length <= 256) value.botName = input.botName;
    else issues.push({ path: ['botName'], message: 'Invalid bot name' });
  }
  return issues.length > 0 ? { issues } : { value };
}

/**
 * The enterprise namespace under the raw row: objects merge key by key, an array or a
 * scalar replaces what is there as a whole, and the row wins. Neither input is changed.
 * It is the rule the base states for every namespace; IAM applies the same one to its own.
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

function packagedSdkDirectory() {
  const manifest = new URL('../pulsar-sdk/node_modules/pulsar-client/package.json', import.meta.url);
  if (existsSync(manifest)) return fileURLToPath(new URL('../pulsar-sdk', import.meta.url));
}

export function validateConfig(input, bundledSdkDirectory = process.env.HELUO_XIAOYUAN_SDK_DIRECTORY) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { issues: [{ message: 'Expected a plugin configuration object' }] };
  }
  const endpoints = configuredEndpoints(input);
  if (input.enabled === undefined || input.enabled === false) return { value: { enabled: false, ...endpoints } };
  const issues = [];
  const field = (path, valid) => {
    if (!valid) issues.push({ path: [path], message: 'Invalid or missing channel configuration' });
  };
  for (const key of Object.keys(input)) {
    if (!KEYS.has(key) && !LEGACY_KEYS.has(key)) issues.push({ message: 'Unknown channel configuration field' });
  }
  field('enabled', input.enabled === true);
  field('botName', populated(input.botName) && input.botName.length <= 256);
  for (const key of ['channel', 'description', 'agent']) {
    field(key, input[key] === undefined || (populated(input[key]) && input[key].length <= 512
      && !/[\u0000-\u001f\u007f]/u.test(input[key])));
  }
  field('apiBaseUrl', input.apiBaseUrl === undefined || endpoints.apiBaseUrl !== undefined);
  field('brokerUrl', input.brokerUrl === undefined || endpoints.brokerUrl !== undefined);
  const environmentOnly = input.apiBaseUrl === undefined && input.brokerUrl === undefined && input.responseTopic === undefined;
  field('responseTopic', environmentOnly || isTopic(input.responseTopic));
  const environments = {};
  for (const key of ENVIRONMENT_KEYS) {
    if (input[key] === undefined) continue;
    const connection = parseEnvironmentConnection(input[key]);
    if (connection) environments[key] = connection;
    else issues.push({ path: [key], message: 'Invalid or incomplete environment connection' });
  }
  // The environments and the single connection of an older row are two ways to say where
  // to connect. Stating both would leave it open which one is meant.
  if (Object.keys(environments).length > 0 && SINGLE_CONNECTION_KEYS.some((key) => input[key] !== undefined)) {
    issues.push({ message: 'State the environments or a single connection, not both' });
  }
  const sdkDirectory = input.sdkDirectory === undefined
    ? bundledSdkDirectory || packagedSdkDirectory()
    : input.sdkDirectory;
  field('sdkDirectory', typeof sdkDirectory === 'string' && isAbsolute(sdkDirectory));
  for (const key of ['stateDirectory', 'tlsTrustCertsFilePath']) {
    field(key, input[key] === undefined || (typeof input[key] === 'string' && isAbsolute(input[key])));
  }
  field('pulsarTokenRef', input.pulsarTokenRef === undefined
    || (typeof input.pulsarTokenRef === 'string' && CREDENTIAL_REF.test(input.pulsarTokenRef)));
  if (issues.length > 0) return { issues };
  const value = Object.fromEntries(Object.entries(input).filter(([key]) => KEYS.has(key) && !ENVIRONMENT_KEYS.includes(key)));
  // Keep existing profiles on their original store and subscription without routing requests by channel.
  if (input.channel !== undefined) value.legacyStorageScope = input.channel;
  return { value: { ...value, ...environments, ...endpoints, sdkDirectory } };
}

/**
 * The row as the Host checks it on its own, before the enterprise namespace is merged under
 * it: what the row states has to be well formed. The bot's name is the one field the
 * namespace supplies, so a row without it is not refused here; `validateConfig` judges the
 * merged configuration when the plugin starts.
 */
export function validateRow(input, bundledSdkDirectory = process.env.HELUO_XIAOYUAN_SDK_DIRECTORY) {
  const parsed = validateConfig(input, bundledSdkDirectory);
  // A Host without a fiber passes this row through validateConfig again after merging.
  // Keep the original field here so the derived storage key never becomes a row option.
  if (parsed.value?.legacyStorageScope !== undefined) return { value: input };
  if (parsed.issues === undefined || !parsed.issues.every((issue) => issue.path?.[0] === 'botName')) return parsed;
  return { value: input };
}

export const Config = Object.freeze({
  '~standard': Object.freeze({ version: 1, vendor: 'heluo', validate: validateRow }),
});
