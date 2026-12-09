import { ChannelError, publicError } from './errors.mjs';
import { decodeInput, heartbeat } from './protocol.mjs';

const POLL_MS = 1500;
const RECHECK_MS = 15000;
const HEARTBEAT_MS = 10000;
const DISCARDED_INPUT = new Set([
  'INVALID_MESSAGE', 'WRONG_BINDING', 'UNSUPPORTED_TYPE', 'REQUEST_ID_CONFLICT',
  'TARGET_NOT_ACTIVE', 'INVALID_ANSWER', 'INTERACTION_UNAVAILABLE',
]);

export function createChannel({
  config, identity, openStore, runtime, api, connect, createTasks, drawQr, report, now = Date.now, keepAwake = () => {},
}) {
  let control = Promise.resolve();
  let refreshing;
  let flushing;
  let timer;
  let stopped = false;
  let owner;
  let binding;
  let pairing;
  let subscription;
  let store;
  let tasks;
  let reconciled = false;
  let verified = false;
  let checkedAt = -Infinity;
  let lastHeartbeat;
  let error;

  function serialize(operation) {
    const queued = control.then(() => {
      if (stopped) throw new ChannelError('DISABLED');
      return operation();
    });
    control = queued.catch(() => {});
    return queued;
  }

  function recordFailure(cause) {
    error = publicError(cause);
    report(cause);
  }

  async function disconnect() {
    const current = subscription;
    subscription = undefined;
    lastHeartbeat = undefined;
    if (current) await current.close();
  }

  function clearBinding() {
    keepAwake(false);
    verified = false;
    pairing = undefined;
    binding = undefined;
    checkedAt = -Infinity;
  }

  async function closeScope() {
    clearBinding();
    owner = undefined;
    reconciled = false;
    const previous = { store, tasks };
    store = undefined;
    tasks = undefined;
    try {
      await disconnect();
    } finally {
      try { await previous.tasks?.close(); } finally { previous.store?.close(); }
    }
  }

  async function checkIdentity() {
    try {
      const current = await identity.current();
      if (owner && owner.key !== current.key) await closeScope();
      owner ??= current;
      verified = true;
      return owner;
    } catch (cause) {
      clearBinding();
      await disconnect();
      throw cause;
    }
  }

  async function currentIdentity() {
    const expected = owner;
    const current = await identity.current();
    if (!verified || expected !== owner || current.key !== expected?.key) {
      throw new ChannelError('SIGN_IN_REQUIRED');
    }
    return current;
  }

  function selectedWorkspace(hint) {
    const selected = store?.workspace();
    if (selected !== undefined) return selected;
    const workspaces = runtime.workspaces();
    if (hint && workspaces.some(({ id }) => id === hint)) return hint;
    return workspaces.length === 1 ? workspaces[0].id : undefined;
  }

  function showPairing(response) {
    pairing = { image: drawQr(response.qrContent), expireAt: response.expireAt };
    binding = { bound: false, botName: response.botName, topic: null };
    checkedAt = now();
  }

  async function issueManualBinding(hint, userId) {
    const candidate = identity.candidate(userId);
    if (identity.read()?.key === candidate.key) return undefined;
    const workspaces = runtime.workspaces();
    const workspaceId = hint ?? (workspaces.length === 1 ? workspaces[0].id : undefined);
    if (!workspaceId || !await runtime.isAvailable(workspaceId)) throw new ChannelError('WORKSPACE_UNAVAILABLE');
    const response = await api.begin(identity.candidate(userId));
    if (response.bound) throw new ChannelError('MANUAL_BINDING_EXISTS');
    if (response.expireAt <= now()) throw new ChannelError('BINDING_INVALID');
    // A new manually entered ID can be polled only after this Host has obtained a QR code for it.
    identity.rememberIssued(userId);
    return { candidate, workspaceId, response };
  }

  function connected(source) {
    return verified && binding?.bound === true && !stopped && source === subscription && source?.ready() === true;
  }

  async function publishHeartbeat() {
    const source = subscription;
    if (!connected(source)) {
      lastHeartbeat = undefined;
      return;
    }
    try {
      const workspaceId = selectedWorkspace();
      const available = workspaceId !== undefined && await runtime.isAvailable(workspaceId);
      const ready = available && !tasks.blocked();
      const workspaceName = available ? runtime.workspaces().find(({ id }) => id === workspaceId)?.title : undefined;
      const checkedAt = now();
      if (lastHeartbeat && checkedAt >= lastHeartbeat.timestamp && checkedAt - lastHeartbeat.timestamp < HEARTBEAT_MS
        && lastHeartbeat.workspaceId === workspaceId && lastHeartbeat.workspaceName === workspaceName
        && lastHeartbeat.ready === ready) return;

      const current = await currentIdentity();
      if (!connected(source)) return;
      const timestamp = now();
      lastHeartbeat = { workspaceId, workspaceName, ready, timestamp };
      await source.send(Buffer.from(JSON.stringify(heartbeat(current, ready, workspaceName, timestamp))));
    } catch (cause) {
      report(cause);
    }
  }

  async function initializeStore() {
    const scope = owner;
    store ??= await openStore(scope);
    if (tasks) return;
    const target = store;
    const isReady = (source) => scope === owner && connected(source);
    const canUse = async (source) => {
      if (!isReady(source)) return false;
      try {
        await currentIdentity();
        return isReady(source);
      } catch (cause) {
        recordFailure(cause);
        return false;
      }
    };
    const canObserve = async () => {
      const eligible = () => scope === owner && verified && binding?.bound === true && reconciled && !stopped;
      if (!eligible()) return false;
      try {
        await currentIdentity();
        return eligible();
      } catch (cause) {
        recordFailure(cause);
        return false;
      }
    };
    // Outbox writes can share a synchronous SQLite transaction. Read after it settles.
    const notifyOutbound = () => queueMicrotask(() => {
      if (isReady(subscription) && !flushing) void flush().catch(recordFailure);
    });
    tasks = createTasks(target, () => canUse(subscription), canObserve, async (frame) => {
      const source = subscription;
      if (!await canUse(source) || !isReady(source)) return false;
      if (target.inputQueued(frame.requestId)) {
        await flush();
        if (!isReady(source) || target.inputQueued(frame.requestId)) return false;
      }
      await source.send(Buffer.from(JSON.stringify(frame)));
      return true;
    }, scope, notifyOutbound);
  }

  async function receive(bytes, source) {
    if (!verified || !binding?.bound || source !== subscription || stopped) throw new ChannelError('BROKER_OFFLINE');
    const owner = await currentIdentity();
    if (!verified || !binding?.bound || source !== subscription || stopped) throw new ChannelError('BROKER_OFFLINE');
    try {
      const input = decodeInput(bytes, owner);
      if (!input.replyTo && tasks.blocked()) throw new ChannelError('OUTCOME_UNKNOWN');
      const workspace = selectedWorkspace();
      if (source !== subscription || stopped) throw new ChannelError('BROKER_OFFLINE');
      await tasks.accept(input, workspace);
    } catch (cause) {
      if (!DISCARDED_INPUT.has(cause?.code)) throw cause;
      report(cause);
    }
  }

  function flush() {
    if (flushing) return flushing;
    const source = subscription;
    const target = store;
    const drain = async () => {
      while (connected(source) && target === store) {
        const next = target.nextResult();
        if (!next) return;
        await currentIdentity();
        if (!connected(source) || target !== store) return;
        await source.send(next.bytes);
        if (target === store) target.sent(next.id);
      }
    };
    flushing = drain().finally(() => { flushing = undefined; });
    return flushing;
  }

  async function checkBinding(owner, manual = false) {
    if (pairing?.expireAt <= now()) pairing = undefined;
    const reconnecting = binding?.bound === true && !subscription?.ready();
    if (reconnecting) lastHeartbeat = undefined;
    if (manual || now() - checkedAt >= (pairing || reconnecting ? POLL_MS : RECHECK_MS)) {
      try {
        const latest = await api.status(owner);
        await currentIdentity();
        if (latest.topic !== binding?.topic || !latest.bound) await disconnect();
        binding = latest;
        keepAwake(latest.bound);
        checkedAt = now();
      } catch (cause) {
        if (cause?.code !== 'BINDING_OFFLINE') keepAwake(false);
        binding = undefined;
        await disconnect();
        throw cause;
      }
    }
    if (!binding?.bound) return;
    pairing = undefined;
    if (binding.topic === config.responseTopic) throw new ChannelError('BINDING_INVALID');
    let reconnected = false;
    if (!subscription) {
      const connection = await connect(binding.topic, owner, { diagnose: manual });
      subscription = connection;
      try {
        await currentIdentity();
        if (!reconciled) {
          tasks.restore();
          reconciled = true;
        }
        connection.start((bytes) => receive(bytes, connection), (cause) => {
          if (subscription !== connection || stopped) return;
          recordFailure(cause);
          // Wait for the pump callback to return before closing the transport.
          void serialize(async () => {
            if (subscription === connection) await disconnect();
          }).catch(report);
        });
        reconnected = true;
      } catch (cause) {
        await disconnect();
        throw cause;
      }
    }
    tasks.wake();
    await tasks.flushInteractions(reconnected);
    await flush();
    await publishHeartbeat();
  }

  function refresh() {
    if (!config.enabled || stopped) return Promise.resolve();
    if (refreshing) return refreshing;
    refreshing = serialize(async () => {
      try {
        const owner = await checkIdentity();
        await initializeStore();
        await checkBinding(owner);
        error = undefined;
      } catch (cause) {
        if (cause?.code === 'MANUAL_USER_REQUIRED') error = undefined;
        else recordFailure(cause);
      }
    }).finally(() => { refreshing = undefined; });
    return refreshing;
  }

  async function view() {
    let visible = verified;
    let confirmedIdentity;
    let failure = error;
    const candidate = visible ? selectedWorkspace() : undefined;
    const available = candidate !== undefined && await runtime.isAvailable(candidate);
    if (visible) {
      try { confirmedIdentity = await currentIdentity(); } catch (cause) {
        visible = false;
        failure = publicError(cause);
      }
    }
    const manualUserIdAllowed = identity.allowed();
    const workspaceId = visible || manualUserIdAllowed ? selectedWorkspace() : undefined;
    const bound = visible && binding?.bound === true;
    const online = !failure && bound && subscription?.ready() === true;
    const blocked = bound && tasks?.blocked();
    const pair = visible && pairing?.expireAt > now() ? pairing : undefined;
    return {
      enabled: config.enabled,
      bound,
      online: online && !blocked && available && workspaceId === candidate,
      ...(online && subscription.diagnostics && { details: subscription.diagnostics }),
      code: blocked ? 'OUTCOME_UNKNOWN' : failure?.code,
      manualUserIdAllowed,
      userId: confirmedIdentity?.userId,
      userIdSource: confirmedIdentity?.userIdSource,
      botId: confirmedIdentity?.botId,
      botName: visible ? binding?.botName ?? config.botName : undefined,
      workspaces: visible || manualUserIdAllowed ? runtime.workspaces() : [],
      workspaceId,
      pairing: pair,
    };
  }

  return {
    view, refresh,
    start() {
      if (timer || !config.enabled || stopped) return;
      timer = setInterval(() => { void refresh().catch(report); }, POLL_MS);
      timer.unref?.();
      void refresh().catch(report);
    },
    begin(hint, userId) {
      return serialize(async () => {
        const issued = userId === undefined ? undefined : await issueManualBinding(hint, userId);
        const owner = await checkIdentity();
        if (issued && issued.candidate.key !== owner.key) throw new ChannelError('FORBIDDEN');
        await initializeStore();
        const choice = issued?.workspaceId ?? selectedWorkspace(hint);
        if (!choice || !await runtime.isAvailable(choice)) throw new ChannelError('WORKSPACE_UNAVAILABLE');
        await currentIdentity();
        if (store.workspace() === undefined) store.selectWorkspace(choice);
        const previousConnection = subscription;
        if (issued) {
          showPairing(issued.response);
        } else if (binding?.bound === true) {
          await checkBinding(owner, true);
        } else if (!pairing || pairing.expireAt <= now()) {
          const response = await api.begin(owner);
          await currentIdentity();
          if (response.bound) {
            await checkBinding(owner, true);
          } else showPairing(response);
        }
        error = undefined;
        const state = await view();
        if (state.details) state.details = { ...state.details, reused: previousConnection === subscription };
        return state;
      });
    },
    chooseWorkspace(workspaceId) {
      return serialize(async () => {
        await checkIdentity();
        await initializeStore();
        if (!await runtime.isAvailable(workspaceId)) throw new ChannelError('WORKSPACE_UNAVAILABLE');
        await currentIdentity();
        store.selectWorkspace(workspaceId);
        await publishHeartbeat();
        return view();
      });
    },
    cancelPairing() {
      return serialize(async () => {
        await checkIdentity();
        pairing = undefined;
        return view();
      });
    },
    revoke() {
      return serialize(async () => {
        const owner = await checkIdentity();
        pairing = undefined;
        checkedAt = -Infinity;
        // Release the input subscription before the server attempts to delete its topic.
        await disconnect().catch(report);
        await currentIdentity();
        try {
          await api.revoke(owner);
        } catch (cause) {
          recordFailure(cause);
          throw cause;
        }
        binding = undefined;
        keepAwake(false);
        checkedAt = now();
        error = undefined;
        return view();
      });
    },
    review() {
      return serialize(async () => {
        await checkIdentity();
        if (!reconciled || !subscription?.ready()) throw new ChannelError('BROKER_OFFLINE');
        await tasks.review();
        await publishHeartbeat();
        return view();
      });
    },
    async close() {
      stopped = true;
      clearInterval(timer);
      await control;
      await closeScope();
    },
  };
}
