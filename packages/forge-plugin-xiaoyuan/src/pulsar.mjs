import { createRequire } from 'node:module';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import { parseBrokerUrl } from './config.mjs';
import { ChannelError } from './errors.mjs';

const SDK_VERSION = '1.18.0';
const OPERATION_TIMEOUT_SECONDS = 5;
const RESULT_PREFIX = Object.freeze({
  createProducer: 'Failed to create producer: ',
  metadataCheck: 'Failed to GetPartitionsForTopic: ',
  subscribe: 'Failed to create consumer: ',
  receive: 'Failed to receive message: ',
  send: 'Failed to send message: ',
});
const SDK_RESULTS = new Set([
  'AuthenticationError', 'AuthorizationError', 'ErrorGettingAuthenticationData',
  'ConnectError', 'LookupError', 'TimeOut', 'NotConnected', 'ServiceUnitNotReady',
  'InvalidConfiguration', 'InvalidTopicName', 'TopicNotFound', 'NotAllowedError',
  'ProducerBusy', 'ConsumerBusy',
]);

function probeBroker({ host, port }) {
  return new Promise((resolve) => {
    const socket = createConnection({ host, port, timeout: 5000 });
    function finish(ok) {
      socket.destroy();
      resolve(ok);
    }
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.once('timeout', () => finish(false));
  });
}

export async function probePulsar(brokerUrl) {
  const address = parseBrokerUrl(brokerUrl);
  if (!address) throw new ChannelError('CONFIG_INVALID');
  const probes = await Promise.all(address.brokers.map(probeBroker));
  if (probes.length === 1) return { ok: probes[0] };
  const reachable = probes.filter(Boolean).length;
  return { ok: reachable > 0, reachable, total: probes.length };
}

function sdkResult(stage, cause) {
  const prefix = RESULT_PREFIX[stage];
  const message = cause?.message;
  if (prefix && typeof message === 'string' && message.startsWith(prefix)) {
    const result = message.slice(prefix.length);
    if (SDK_RESULTS.has(result)) return { pulsarResult: result };
  }
  return {};
}

function pulsarFailure(stage, cause) {
  return new ChannelError('BROKER_OFFLINE', { cause, details: { stage, ...sdkResult(stage, cause) } });
}

async function checkMetadata(client, topic) {
  const started = performance.now();
  try {
    await client.getPartitionsForTopic(topic);
    return { ok: true, elapsedMs: Math.round(performance.now() - started) };
  } catch (cause) {
    return { ok: false, elapsedMs: Math.round(performance.now() - started), ...sdkResult('metadataCheck', cause) };
  }
}

function requireSdk(directory) {
  const moduleRoot = join(directory, 'node_modules', 'pulsar-client');
  try {
    const load = createRequire(join(directory, 'package.json'));
    if (load(join(moduleRoot, 'package.json')).version !== SDK_VERSION) throw new ChannelError('SDK_UNAVAILABLE');
    return load(moduleRoot);
  } catch (error) {
    // Native module resolution and loading happen only after binding.
    if (error instanceof ChannelError) throw error;
    throw new ChannelError('SDK_UNAVAILABLE', { cause: error });
  }
}

export function createPulsarConnector({ config, subscription, getCredentials, getLocalToken, report, loadSdk = requireSdk }) {
  return async function connect(topic, { diagnose = false } = {}) {
    const sdk = loadSdk(config.sdkDirectory);
    let authentication;
    let token = await getLocalToken?.();
    let tokenSource = token === undefined ? 'none' : config.connectionEnvironment ? 'deployment' : 'settings';
    if (token === undefined && config.pulsarTokenRef !== undefined) {
      token = (await getCredentials()?.resolve?.(config.pulsarTokenRef))?.value;
      tokenSource = 'deployment';
    }
    if (token !== undefined || config.pulsarTokenRef !== undefined) {
      if (typeof token !== 'string' || token.trim() === '') throw new ChannelError('CREDENTIALS_UNAVAILABLE');
      authentication = new sdk.AuthenticationToken({ token });
    }
    const context = { tokenSource, operationTimeoutMs: OPERATION_TIMEOUT_SECONDS * 1000 };
    let client;
    let producer;
    let consumer;
    let stage = 'createClient';
    let stageStarted = performance.now();
    let lastCompletedStage;
    try {
      client = new sdk.Client({
        serviceUrl: config.brokerUrl, authentication,
        operationTimeoutSeconds: OPERATION_TIMEOUT_SECONDS, connectionTimeoutMs: 5000,
        tlsTrustCertsFilePath: config.tlsTrustCertsFilePath,
        tlsValidateHostname: true, tlsAllowInsecureConnection: false,
        // The SDK may include broker addresses in diagnostic strings.
        log: () => {},
      });
      lastCompletedStage = stage;
      stage = 'createProducer';
      stageStarted = performance.now();
      producer = await client.createProducer({
        topic: config.responseTopic, sendTimeoutMs: 4000, batchingEnabled: false,
      });
      lastCompletedStage = stage;
      stage = 'subscribe';
      stageStarted = performance.now();
      consumer = await client.subscribe({
        topic, subscription, subscriptionType: 'Exclusive',
        subscriptionInitialPosition: 'Earliest', receiverQueueSize: 10,
      });
    } catch (error) {
      const failure = pulsarFailure(stage, error);
      if (diagnose) {
        Object.assign(failure.details, context, {
          failedAt: new Date().toISOString(), elapsedMs: Math.round(performance.now() - stageStarted),
        });
        if (lastCompletedStage) failure.details.lastCompletedStage = lastCompletedStage;
        if (stage === 'createProducer' && failure.details.pulsarResult === 'TimeOut') {
          failure.details.metadataCheck = await checkMetadata(client, config.responseTopic);
        }
      }
      try { await client?.close(); } catch (closeError) { report(closeError); }
      throw failure;
    }
    let closed = false;
    let pump;

    async function consume(handle) {
      while (!closed) {
        let message;
        try {
          message = await consumer.receive(1000);
        } catch (error) {
          if (closed) return;
          if (/^Failed to receive message: TimeOut$/iu.test(error?.message ?? '')) continue;
          throw pulsarFailure('receive', error);
        }
        if (closed) return;
        try {
          await handle(message.getData());
          await consumer.acknowledge(message);
        } catch (error) {
          report(error);
          if (!closed) consumer.negativeAcknowledge(message);
        }
      }
    }

    return {
      diagnostics: { ...context, stage: 'connected', connectedAt: new Date().toISOString() },
      ready: () => !closed && producer.isConnected() && consumer.isConnected(),
      start(handle, disconnected) {
        pump = consume(handle).catch(disconnected);
      },
      async send(bytes) {
        try {
          await producer.send({ data: bytes });
        } catch (error) {
          throw pulsarFailure('send', error);
        }
      },
      async close() {
        closed = true;
        try { await client.close(); } finally { await pump; }
      },
    };
  };
}
