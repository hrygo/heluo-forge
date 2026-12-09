import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ENVIRONMENTS, parseEndpoints } from './config.mjs';
import { ChannelError } from './errors.mjs';
import { isTopic } from './protocol.mjs';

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

export function createConnectionSettings(config, getInstance, getCredentials, report, deployment) {
  const fallback = config.defaultEnvironment ?? (deployment?.profiles.OA && !deployment.profiles.DEV ? 'OA' : 'DEV');
  const legacy = deployment ? undefined : legacyConnection(config, getInstance);
  const profiles = deployment?.profiles ?? (legacy?.connection ? { [fallback]: legacy.connection } : {});
  const environments = ENVIRONMENTS.filter((id) => config.enabled && profiles[id]);
  const selectionPath = () => join(getInstance().root, 'environment.json');
  const selection = readStored(selectionPath, fallback);
  const activeEnvironment = ENVIRONMENTS.includes(selection.value) ? selection.value : fallback;
  const selectionCode = selection.code ?? (ENVIRONMENTS.includes(selection.value) ? undefined : 'CONFIG_INVALID');
  const configured = !selectionCode && environments.includes(activeEnvironment);
  const activeProfile = configured ? profiles[activeEnvironment] : undefined;
  const active = activeProfile && {
    apiBaseUrl: activeProfile.apiBaseUrl,
    brokerUrl: activeProfile.brokerUrl,
    responseTopic: deployment ? `persistent://${activeProfile.pulsarNamespace}/aim-yai-bot-response` : activeProfile.responseTopic,
    ...(deployment && { connectionEnvironment: activeEnvironment, pulsarTokenRef: undefined }),
  };
  let savedEnvironment = selectionCode ? undefined : activeEnvironment;
  let startupToken;

  function connectionFor(id) {
    if (!config.enabled) throw new ChannelError('DISABLED');
    if (!environments.includes(id)) throw new ChannelError('CONFIG_INVALID');
    const { apiBaseUrl, brokerUrl } = profiles[id];
    return { apiBaseUrl, brokerUrl };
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

  function activePulsarToken() {
    if (deployment || !active) return activeProfile?.pulsarToken;
    // Reconnects use the startup credentials for the legacy deployment.
    startupToken ??= readLegacyToken().catch((cause) => {
      startupToken = undefined;
      throw cause;
    });
    return startupToken;
  }

  function select(id) {
    connectionFor(id);
    if (id === savedEnvironment) return;
    const path = selectionPath();
    const temporary = `${path}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temporary, JSON.stringify(id) + '\n', { flag: 'wx', mode: 0o600, flush: true });
      renameSync(temporary, path);
      savedEnvironment = id;
    } catch (cause) {
      if (!filesystemError(cause)) throw cause;
      throw new ChannelError('STORE_UNAVAILABLE', { cause });
    } finally {
      try { rmSync(temporary, { force: true }); } catch (cause) { report(cause); }
    }
  }

  return {
    active, configured, activePulsarToken, connectionFor, select,
    view() {
      const environment = savedEnvironment ?? activeEnvironment;
      const restartRequired = savedEnvironment !== undefined && (environment !== activeEnvironment || Boolean(selectionCode));
      const code = restartRequired || configured ? undefined : selectionCode ?? deployment?.code ?? legacy?.code;
      return { environment, activeEnvironment, environments, configured, restartRequired, ...(code && { code }) };
    },
  };
}
