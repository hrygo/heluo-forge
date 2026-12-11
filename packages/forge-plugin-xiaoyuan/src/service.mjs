import { createBindingApi, probeBinding } from './binding-api.mjs';
import { createChannel } from './channel.mjs';
import { createConnectionSettings } from './connection-settings.mjs';
import { createNativeRuntime } from './dsh-runtime.mjs';
import { createCloudPublisher, createFileDelivery } from './file-delivery.mjs';
import { createBindingIdentity, createInstance, storageLocation } from './identity.mjs';
import { createTurnInteractions } from './interactions.mjs';
import { createPulsarConnector, probePulsar } from './pulsar.mjs';
import { createStore } from './store.mjs';
import { createTasks } from './tasks.mjs';
import qrcode from './vendor/qrcode.mjs';

function drawQr(content) {
  const qr = qrcode(0, 'M');
  qr.addData(content);
  qr.make();
  return qr.createDataURL(4, 16);
}

export function createService(ctx, config, { report = () => {}, fetchRequest, connect, now, keepAwake, deployment } = {}) {
  const runtime = createNativeRuntime(ctx, report, (options) => createTurnInteractions(ctx, { ...options, report }));
  const getProfile = () => ctx.get('profileContext');
  const getInstance = createInstance(config, getProfile);
  const getCredentials = () => ctx.get('credentials');
  const settings = createConnectionSettings(config, getInstance, getCredentials, {
    deployment, zone: ctx.get('forgeEnterpriseBase')?.network?.zone, report,
  });
  const activeConfig = { ...config, ...settings.active, enabled: config.enabled && settings.configured };
  const location = (owner) => storageLocation(activeConfig, owner, getInstance());
  const identity = createBindingIdentity(activeConfig, {
    getIam: () => ctx.get('iam'), getLoader: () => ctx.get('loader'), getProfile, getInstance,
  });
  const publish = createCloudPublisher(() => ctx.get('forgeCloudDocs'));
  const channel = createChannel({
    config: activeConfig, runtime, report, now, drawQr, identity, keepAwake,
    openStore: (owner) => createStore({ ...location(owner), credentials: getCredentials() }),
    api: createBindingApi(activeConfig, fetchRequest, identity.accessToken),
    connect: connect ?? ((topic, owner, options) => createPulsarConnector({
      config: activeConfig, ...location(owner), getCredentials, getLocalToken: settings.activePulsarToken, report,
    })(topic, options)),
    createTasks: (store, canStart, canObserve, publishPreview, owner, notifyOutbound) => createTasks({
      store, canStart, canObserve, publishPreview, runtime, now, report, owner, notifyOutbound,
      fileDelivery: createFileDelivery({ publish, report }),
    }),
  });

  const withSettings = (action) => async (...args) => ({
    ...await action(...args), enabled: config.enabled, connectionSettings: await settings.view(),
  });
  const view = withSettings(channel.view);
  return {
    ...channel, view,
    begin: withSettings(channel.begin),
    chooseWorkspace: withSettings(channel.chooseWorkspace),
    cancelPairing: withSettings(channel.cancelPairing),
    revoke: withSettings(channel.revoke),
    review: withSettings(channel.review),
    async selectEnvironment(environment) {
      settings.select(environment);
      return view();
    },
    async testConnection() {
      const { apiBaseUrl, brokerUrl, environment } = settings.connectionForTest();
      const [binding, pulsar] = await Promise.all([probeBinding(apiBaseUrl, fetchRequest), probePulsar(brokerUrl)]);
      return { environment, binding, pulsar };
    },
  };
}
