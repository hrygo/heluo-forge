import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ENVIRONMENT_TOKEN_REFS, parseEndpoints } from './config.mjs';
import { ChannelError } from './errors.mjs';
import { isTopic } from './protocol.mjs';

const NETWORK_ENVIRONMENTS = new Map([['dev', 'DEV'], ['office', 'OA']]);

function filesystemError(cause) {
  return typeof cause?.code === 'string' && typeof cause?.syscall === 'string';
}

function readStored(path, fallback) {
  try { return { value: JSON.parse(readFileSync(path(), 'utf8')) }; } catch (cause) {
    if (cause?.code === 'ENOENT') return { value: fallback };
    if (cause instanceof ChannelError) return { code: cause.code };
    if (cause instanceof SyntaxError) return { code: 'CONFIG_INVALID' };
    if (filesystemError(cause)) return { code: 'STORE_UNAVAILABLE' };
    throw cause;
  }
}

function legacyConnection(config, getInstance) {
  const defaults = { apiBaseUrl: config.apiBaseUrl, brokerUrl: config.brokerUrl };
  const saved = readStored(() => join(getInstance().root, 'connection.json'), defaults);
  if (saved.code) return { code: saved.code };
  if (!saved.value?.apiBaseUrl && !saved.value?.brokerUrl && saved.value === defaults) return {};
  const endpoints = parseEndpoints(saved.value);
  if (!endpoints) return { code: 'CONFIG_INVALID' };
  const [scheme, , tenant, namespace, topic] = config.responseTopic?.split('/') ?? [];
  const responseTopic = `${scheme}//${tenant}/${endpoints.responseNamespace ?? namespace}/${topic}`;
  if (!isTopic(responseTopic)) return { code: 'CONFIG_INVALID' };
  return { connection: { apiBaseUrl: endpoints.apiBaseUrl, brokerUrl: endpoints.brokerUrl, responseTopic } };
}

export function createConnectionSettings(config, getInstance, getCredentials, { deployment, zone } = {}) {
  const environment = NETWORK_ENVIRONMENTS.get(zone) ?? null;
  const deployed = config.enabled && environment !== null ? deployment?.profiles[environment] : undefined;
  const legacy = config.enabled && !deployment ? legacyConnection(config, getInstance) : undefined;
  const active = deployed ? {
    apiBaseUrl: deployed.apiBaseUrl,
    brokerUrl: deployed.brokerUrl,
    responseTopic: `persistent://${deployed.pulsarNamespace}/aim-yai-bot-response`,
    connectionEnvironment: environment,
    pulsarTokenRef: undefined,
  } : legacy?.connection;
  const configured = active !== undefined;
  const code = config.enabled && !configured
    ? legacy?.code ?? (deployment && environment === null ? 'NETWORK_ZONE_UNAVAILABLE' : undefined)
    : undefined;
  let startupToken;

  function requireConnection() {
    if (!config.enabled) throw new ChannelError('DISABLED');
    if (!active) throw new ChannelError(code ?? 'CONFIG_INVALID');
    return active;
  }

  async function readLegacyToken() {
    const store = getCredentials();
    if (typeof store?.resolve !== 'function') throw new ChannelError('CREDENTIALS_UNAVAILABLE');
    const scope = JSON.stringify([getInstance().botId, active.brokerUrl]);
    const ref = 'heluo_xiaoyuan_pulsar_' + createHash('sha256').update(scope).digest('hex');
    const saved = await store.resolve(ref);
    if (saved === undefined) return undefined;
    if (typeof saved.value !== 'string' || !saved.value.trim()) throw new ChannelError('CREDENTIALS_UNAVAILABLE');
    return saved.value;
  }

  // The token of the environment in use, by reference. It is read for every connection and
  // not kept from startup, so a token the administrator replaces is the one the next
  // reconnect uses. A reference that is not provisioned is an error of its own: without a
  // token the connection would be made with no authentication at all. A token that is not
  // text or is blank the connector refuses, with the same reason code.
  async function readDeploymentToken() {
    const store = getCredentials();
    if (typeof store?.resolve !== 'function') throw new ChannelError('CREDENTIALS_UNAVAILABLE');
    const saved = await store.resolve(ENVIRONMENT_TOKEN_REFS[environment]);
    if (saved === undefined) throw new ChannelError('CREDENTIALS_UNAVAILABLE');
    return saved.value;
  }

  // Called only for a connection that is being made, which always has an environment in use.
  async function activePulsarToken() {
    if (deployment) return readDeploymentToken();
    // Reconnects use the startup credentials for the legacy deployment.
    startupToken ??= readLegacyToken().catch((cause) => {
      startupToken = undefined;
      throw cause;
    });
    return startupToken;
  }

  return {
    active, configured, activePulsarToken, requireConnection,
    view: () => ({ environment, configured, ...(code && { code }) }),
  };
}
