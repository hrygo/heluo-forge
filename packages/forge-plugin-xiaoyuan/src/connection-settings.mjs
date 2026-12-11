import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ENVIRONMENTS, ENVIRONMENT_TOKEN_REFS, parseEndpoints } from './config.mjs';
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

export function createConnectionSettings(config, getInstance, getCredentials, { deployment, zone, report = () => {} } = {}) {
  const detected = NETWORK_ENVIRONMENTS.get(zone) ?? null;
  const environments = config.enabled && deployment && detected === null
    ? ENVIRONMENTS.filter((id) => deployment.profiles[id])
    : [];
  const selectionPath = () => join(getInstance().root, 'environment.json');
  const stored = environments.length > 0 ? readStored(selectionPath, 'OA') : undefined;
  const activeEnvironment = detected ?? (ENVIRONMENTS.includes(stored?.value) ? stored.value : null);
  const selectionCode = stored?.code ?? (stored && activeEnvironment === null ? 'CONFIG_INVALID' : undefined);
  const deployed = config.enabled && activeEnvironment !== null ? deployment?.profiles[activeEnvironment] : undefined;
  const legacy = config.enabled && !deployment ? legacyConnection(config, getInstance) : undefined;
  const active = deployed ? {
    apiBaseUrl: deployed.apiBaseUrl,
    brokerUrl: deployed.brokerUrl,
    responseTopic: `persistent://${deployed.pulsarNamespace}/aim-yai-bot-response`,
    connectionEnvironment: activeEnvironment,
    pulsarTokenRef: undefined,
  } : legacy?.connection;
  const configured = active !== undefined;
  const code = config.enabled && !configured ? selectionCode ?? deployment?.code ?? legacy?.code : undefined;
  let environment = activeEnvironment;
  let startupToken;

  function connectionForTest() {
    if (!config.enabled) throw new ChannelError('DISABLED');
    const profile = environments.length > 0 ? deployment.profiles[environment] : active;
    if (!profile) throw new ChannelError(code ?? 'CONFIG_INVALID');
    const { apiBaseUrl, brokerUrl } = profile;
    return { apiBaseUrl, brokerUrl, environment };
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

  // The token of the environment the live connection uses, by reference. It is read for every
  // connection and not kept from startup, so a token the administrator replaces is the one the
  // next reconnect uses. A selection that waits for a restart does not change it: the live
  // connection keeps its environment until then. A reference that is not provisioned is an
  // error of its own: without a token the connection would be made with no authentication at
  // all. A token that is not text or is blank the connector refuses, with the same reason code.
  async function readDeploymentToken() {
    const store = getCredentials();
    if (typeof store?.resolve !== 'function') throw new ChannelError('CREDENTIALS_UNAVAILABLE');
    const saved = await store.resolve(ENVIRONMENT_TOKEN_REFS[activeEnvironment]);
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

  function select(id) {
    if (!config.enabled) throw new ChannelError('DISABLED');
    if (detected !== null) throw new ChannelError('FORBIDDEN');
    if (!environments.includes(id)) throw new ChannelError(deployment?.code ?? 'CONFIG_INVALID');
    if (id === environment) return;

    const path = selectionPath();
    const temporary = `${path}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temporary, JSON.stringify(id) + '\n', { flag: 'wx', mode: 0o600, flush: true });
      renameSync(temporary, path);
      environment = id;
    } catch (cause) {
      if (!filesystemError(cause)) throw cause;
      throw new ChannelError('STORE_UNAVAILABLE', { cause });
    } finally {
      try { rmSync(temporary, { force: true }); } catch (cause) { report(cause); }
    }
  }

  return {
    active, configured, activePulsarToken, connectionForTest, select,
    view() {
      const restartRequired = environment !== activeEnvironment;
      return {
        environment, configured,
        ...(environments.length > 0 && { environments, restartRequired }),
        ...(!restartRequired && code && { code }),
      };
    },
  };
}
