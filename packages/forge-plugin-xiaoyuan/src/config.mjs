import { existsSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isTopic, populated } from './protocol.mjs';

const CREDENTIAL_REF = /^[A-Za-z_][A-Za-z_0-9]*$/u;
const KEYS = new Set([
  'enabled', 'botName', 'channel', 'description', 'agent',
  'apiBaseUrl', 'brokerUrl', 'responseTopic', 'sdkDirectory', 'stateDirectory',
  'tlsTrustCertsFilePath', 'pulsarTokenRef', 'defaultEnvironment',
]);
const LEGACY_KEYS = new Set(['botId', 'userId', 'iamSubject', 'fileDeliveryTarget', 'fileUploadBaseUrl']);
const CONNECTION_KEYS = new Set(['apiBaseUrl', 'brokerUrl', 'responseNamespace']);
const NAMESPACE = /^[A-Za-z0-9_.-]+$/u;

export const ENVIRONMENTS = Object.freeze(['DEV', 'OA']);
export const ENVIRONMENT_REFS = Object.freeze({
  DEV: 'HELUO_XIAOYUAN_DEV_CONFIG',
  OA: 'HELUO_XIAOYUAN_OA_CONFIG',
});
export const PRIVATE_ENVIRONMENTS_FILE = 'private-environments.json';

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

export function parseEnvironmentConfig(input) {
  const keys = ['apiBaseUrl', 'brokerUrl', 'pulsarNamespace', 'pulsarToken'];
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || Object.keys(input).length !== keys.length || !keys.every((key) => Object.hasOwn(input, key))) return undefined;
  const endpoints = parseEndpoints({ apiBaseUrl: input.apiBaseUrl, brokerUrl: input.brokerUrl });
  const { pulsarNamespace: namespace, pulsarToken } = input;
  if (!endpoints || typeof namespace !== 'string'
    || !populated(pulsarToken) || pulsarToken.length > 8192 || /[\u0000-\u001f\u007f]/u.test(pulsarToken)) return undefined;
  const pulsarNamespace = namespace.startsWith('aim/') ? namespace : 'aim/' + namespace;
  if (!isTopic(`persistent://${pulsarNamespace}/aim-yai-bot-response`)) return undefined;
  return { ...endpoints, pulsarNamespace, pulsarToken: pulsarToken.trim() };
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
  field('defaultEnvironment', input.defaultEnvironment === undefined || ENVIRONMENTS.includes(input.defaultEnvironment));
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
  const value = Object.fromEntries(Object.entries(input).filter(([key]) => KEYS.has(key)));
  return { value: { ...value, ...endpoints, sdkDirectory } };
}

export const Config = Object.freeze({
  '~standard': Object.freeze({ version: 1, vendor: 'heluo', validate: validateConfig }),
});
