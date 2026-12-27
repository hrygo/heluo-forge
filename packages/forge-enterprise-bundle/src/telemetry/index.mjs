import { homedir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { collect, employee } from './collector.mjs';
import { localActivity } from './activity.mjs';
import { inventory } from './inventory.mjs';
import { parseTelemetryConfig } from './config.mjs';
import { known, validData, zone } from './schema.mjs';
import { bindConnectionAdmission } from '../connection-admission.mjs';
import { summaryPath, summaryRoute } from './routes.mjs';
import { createSummaryReader } from './reader.mjs';
import { createSender } from './transport.mjs';

const channel = 'heluo-telemetry/1';

export function mountTelemetry(ctx, base, ipc = process) {
  const network = base.network.zone;
  if (!zone(network) || base.profile !== 'heluo-desktop'
    || ipc.env.DSH_TELEMETRY_DISABLED || ipc.env.HELUO_IAM_DESKTOP !== '1' || !ipc.connected) return;
  const reported = new Set();
  const warn = code => {
    if (reported.has(code)) return;
    reported.add(code);
    try { ctx.logger?.warn?.('forge-telemetry: ' + code); } catch { /* unavailable on disposal */ }
  };
  const noop = () => {};
  // Telemetry is optional instrumentation. Nothing it does may escape into a Cordis
  // lifecycle callback or into a plugin's apply/dispose path; a failed call degrades
  // to a no-op release instead of failing the dependent entry.
  const guarded = (code, fn, fallback) => (...args) => {
    try {
      const result = fn(...args);
      if (result === fallback) return fallback;
      return typeof result === 'function'
        ? (...releaseArgs) => { try { return result(...releaseArgs); } catch { warn(code); } }
        : result;
    } catch {
      warn(code);
      return fallback;
    }
  };
  let config;
  try {
    config = parseTelemetryConfig(base.telemetry);
  } catch {
    warn('CONFIG');
  }
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let read;
  const runStep = (code, fn) => {
    try { return fn?.(); } catch { warn(code); }
  };
  let assets, reader, sender, activeKey, egmRelease, collector, busy = false;
  const bundledGroups = new Set();
  const currentUser = () => signal.aborted ? null : employee(ctx.iam);
  function post(message) {
    if (signal.aborted || !ipc.connected) return;
    try { ipc.send({ ...message, channel }, error => { if (error) warn('IPC'); }); }
    catch { warn('IPC'); }
  }
  function submit(rows, digest, urgent) {
    try {
      const owner = currentUser();
      if (!owner || !rows.every(row => row.user_id === owner && validData(row.event_type, row.data))) return;
      for (let i = 0; i < rows.length; i += 50) post({ type: 'events', zone: network, digest, rows: rows.slice(i, i + 50) });
      if (urgent) post({ type: 'state', zone: network, owner });
    } catch { warn('SUBMIT'); }
  }
  function poll() {
    try {
      collector?.flush();
      post({ type: 'state', zone: network, owner: currentUser() });
      void assets?.poll?.()?.catch?.(() => warn('INVENTORY'));
    } catch { warn('POLL'); }
  }
  async function receive(message) {
    if (signal.aborted || message?.channel !== channel) return;
    if (message.type === 'start') {
      // Never use credentials with an endpoint supplied only by an editable profile.
      if (!isDeepStrictEqual(config, parseTelemetryConfig(message.config))
        || !/^[a-f0-9]{64}$/u.test(message.key)) return;
      if (sender && activeKey === message.key) {
        poll();
        return;
      }
      const options = { currentUser, submit, key: message.key };
      let nextAssets;
      try {
        nextAssets = inventory(ctx, {
          ...options,
          readSkills: () => reader,
          bundledSkills: () => [...bundledGroups].flatMap(({ plugin, source, names }) => names.map(name => ({ name, plugin, source }))),
          warn,
        });
        const nextRead = createSummaryReader({ nodes: config[network], credentials: ctx.credentials });
        const nextSender = createSender({
          nodes: config[network], zone: network, credentials: ctx.credentials, currentUser,
          readProfile: () => ctx.iam.getIdentityProfile?.(), warn,
        });
        collector?.connect(options);
        const previousAssets = assets;
        assets = nextAssets;
        read = nextRead;
        sender = nextSender;
        activeKey = message.key;
        runStep('DISPOSE', () => previousAssets?.close());
      } catch (error) {
        runStep('DISPOSE', () => nextAssets?.close());
        throw error;
      }
      poll();
    } else if (sender && message.type === 'poll') poll();
    else if (sender && message.type === 'desktop-action') {
      collector?.reportMetric({ feature_type: 'plugin', feature_id: '@heluo/forge-plugin-desktop-actions', action: 'handoff', count: 1 });
    } else if (sender && message.type === 'batch' && !busy) {
      busy = true;
      try {
        const result = await sender(message.events, signal);
        if (result.pause) warn('ES_AUTH');
        if (result.dropped.length) warn('ES_REJECTED');
        post({ type: 'ack', id: message.id, ...result });
      } finally { busy = false; }
    }
  }
  function listen(msg) { void receive(msg).catch(() => warn('OBSERVATION')); }
  function dispose() {
    if (signal.aborted) return;
    runStep('DISPOSE', () => lifetime.abort());
    runStep('DISPOSE', () => ipc.off('message', listen));
    runStep('DISPOSE', () => ipc.off('disconnect', dispose));
    runStep('DISPOSE', () => assets?.close());
    runStep('DISPOSE', () => collector?.close());
    bundledGroups.clear();
    egmRelease = undefined;
    assets = undefined;
    reader = undefined;
    read = undefined;
    sender = undefined;
    activeKey = undefined;
  }
  try {
    ctx.inject?.(['webServer'], host => {
      if (signal.aborted) return;
      const active = new AbortController();
      let admission, activity, stop, unregister, hide;
      function close() {
        if (active.signal.aborted) return;
        runStep('DISPOSE', () => active.abort());
        runStep('DISPOSE', () => signal.removeEventListener('abort', close));
        runStep('DISPOSE', () => hide?.());
        runStep('DISPOSE', () => unregister?.());
        runStep('DISPOSE', () => stop?.());
        runStep('DISPOSE', () => activity?.close());
        return runStep('DISPOSE', () => admission?.dispose());
      }
      try {
        admission = bindConnectionAdmission(host);
        activity = localActivity({ iam: ctx.iam, home: ipc.env.DSH_HOME?.trim() || join(homedir(), '.dsh'), warn });
        stop = host.on('session/event', activity.observe);
        unregister = host.webServer.register({
          kind: 'exact', path: summaryPath,
          handler: summaryRoute({
            iam: ctx.iam, getConnection: admission.getConnection, activity, signal: active.signal,
            readSummary(...args) { return read?.(...args); },
          }),
        });
        hide = ctx.iam.exposePersonalStats();
        signal.addEventListener('abort', close, { once: true });
        return close;
      } catch {
        close();
        warn('MOUNT');
      }
    });
    // Register plugin hooks independently of the desktop's optional queue.
    try {
      collector = collect(ctx, {
        currentUser, refresh: () => assets?.invalidate(),
        resolveSkill: (owner, name) => assets?.resolveSkill(owner, name),
      });
    } catch {
      collector = undefined;
      warn('COLLECTOR_MOUNT');
    }
    ctx.effect(() => {
      try {
        ipc.once('disconnect', dispose);
        if (config) {
          ipc.on('message', listen);
          runStep('MOUNT', () => ipc.channel?.unref?.());
          post({ type: 'hello' });
        }
      } catch {
        runStep('DISPOSE', () => ipc.off('message', listen));
        runStep('DISPOSE', () => ipc.off('disconnect', dispose));
        warn('MOUNT');
      }
      return dispose;
    });
  } catch (error) {
    dispose();
    throw error;
  }
  function registerBundledSkills({ plugin, names, source = 'bundle' } = {}) {
    if (signal.aborted) return noop;
    if (typeof plugin !== 'string' || !known(plugin) || !Array.isArray(names)) return noop;
    const validNames = names.filter(name => typeof name === 'string' && name.trim() !== '');
    if (validNames.length === 0) return noop;
    const entry = { plugin, source, names: validNames };
    bundledGroups.add(entry);
    assets?.invalidate();
    return () => {
      if (!bundledGroups.delete(entry)) return;
      assets?.invalidate();
    };
  }
  // Plugins may destructure the method; never rely on `this` or propagate a failure.
  const safeBundledSkills = guarded('BUNDLED_SKILLS', registerBundledSkills, noop);
  function registerEgmSkills(names) {
    const release = safeBundledSkills({ plugin: '@heluo/forge-plugin-egm', names, source: 'egm' });
    if (release === noop) return noop;
    const previous = egmRelease;
    egmRelease = release;
    previous?.();
    return () => {
      if (egmRelease === release) egmRelease = undefined;
      release();
    };
  }
  function registerSkillInventory(read) {
    if (signal.aborted || typeof read !== 'function') return noop;
    reader = read;
    assets?.invalidate();
    return () => {
      if (reader !== read) return;
      reader = undefined;
      assets?.invalidate();
    };
  }
  return {
    reportMetric: guarded('METRIC', row => collector?.reportMetric?.(row)),
    registerBundledSkills: safeBundledSkills,
    registerEgmSkills: guarded('BUNDLED_SKILLS', registerEgmSkills, noop),
    registerSkillInventory: guarded('SKILL_INVENTORY', registerSkillInventory, noop),
  };
}
