import { unlinkSync, writeFileSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import { join } from 'node:path';
import { readEnterpriseConfig } from '../enterprise-config-file.mjs';

const channel = 'heluo-telemetry/1';
const MAX_WORKER_RESTARTS = 2;
const RESTART_BACKOFF_MS = [1000, 5000];
const STABILITY_RESET_MS = 60_000;

function isCloneError(error) {
  return error?.name === 'DataCloneError' || error?.code === 'ERR_DATA_CLONE';
}

// A single child at a time. No renderer bridge, log scraping or additional listening socket.
export function desktopTelemetry({ directory, appVersion, dshVersion, electronVersion, platform,
  disabled = process.env.DSH_TELEMETRY_DISABLED, schemaURL, onError = () => {},
  restartBackoffMs = RESTART_BACKOFF_MS, stabilityResetMs = STABILITY_RESET_MS }) {
  if (disabled) return null;
  let worker, child, config, key, hello, timer, stopped;
  let childOnDisconnect, childOnMessage;
  let verifiedDir = null;
  let restartCount = 0;
  let restartTimer = null;
  let stabilityTimer = null;
  let pending = [];
  const marker = join(directory, 'telemetry', 'running');
  let marked = false;
  function safeError(code) {
    try { onError(code); } catch { /* optional telemetry error sink */ }
  }
  function clearRestartTimer() {
    if (restartTimer !== null) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
  }
  function clearStabilityTimer() {
    if (stabilityTimer !== null) {
      clearTimeout(stabilityTimer);
      stabilityTimer = null;
    }
  }
  function clearMarker() {
    if (!marked) return;
    marked = false;
    try { unlinkSync(marker); } catch { safeError('MARKER'); }
  }
  function requeue(items) {
    if (stopped || !items.length) return;
    pending = [...items, ...pending].slice(0, 16);
  }
  function detachChild() {
    const activeChild = child;
    const onDisconnect = childOnDisconnect;
    const onMessage = childOnMessage;
    child = null;
    childOnDisconnect = undefined;
    childOnMessage = undefined;
    if (!activeChild) return;
    const off = activeChild.off ?? activeChild.removeListener;
    if (typeof off === 'function') {
      if (onDisconnect) try { off.call(activeChild, 'disconnect', onDisconnect); } catch { /* ignore */ }
      if (onMessage) try { off.call(activeChild, 'message', onMessage); } catch { /* ignore */ }
    }
  }
  function resetWorker(targetWorker = worker) {
    if (!targetWorker || worker !== targetWorker) return undefined;
    worker = undefined;
    key = undefined;
    clearInterval(timer);
    clearStabilityTimer();
    clearMarker();
    try { targetWorker.postMessage({ type: 'reset' }); } catch { /* worker already closed */ }
    return Promise.resolve().then(() => targetWorker.terminate()).catch(() => undefined);
  }
  function scheduleRestart(code) {
    safeError(code);
    if (stopped || !verifiedDir || !config || restartCount >= MAX_WORKER_RESTARTS) {
      void stop();
      return false;
    }
    const delay = restartBackoffMs[Math.min(restartCount, restartBackoffMs.length - 1)] ?? 1000;
    restartCount += 1;
    clearRestartTimer();
    restartTimer = setTimeout(() => {
      restartTimer = null;
      if (!stopped && !worker && verifiedDir && config) spawnWorker();
    }, delay);
    restartTimer.unref?.();
    return true;
  }
  function recoverWorker(targetWorker, code) {
    if (stopped || worker !== targetWorker) return;
    void resetWorker(targetWorker);
    scheduleRestart(code);
  }
  function postWorker(msg) {
    const activeWorker = worker;
    if (!activeWorker || stopped) return 'recovering';
    try {
      activeWorker.postMessage(msg);
      return 'sent';
    } catch (error) {
      if (isCloneError(error)) {
        safeError('WORKER_PAYLOAD');
        return 'dropped';
      }
      recoverWorker(activeWorker, 'WORKER');
      return 'recovering';
    }
  }
  function post(msg) {
    if (child?.connected && hello && key) {
      try { child.send({ ...msg, channel }, error => { if (error) safeError('IPC'); }); }
      catch { safeError('IPC'); }
    }
  }
  function start() {
    if (!hello || !key || stopped) return;
    if (postWorker({ type: 'reset' }) !== 'sent') return;
    post({ type: 'start', config, key });
    clearInterval(timer);
    timer = setInterval(() => {
      try { post({ type: 'poll' }); } catch { safeError('IPC'); }
    }, 10000);
    timer.unref();
  }
  function detach() {
    clearInterval(timer);
    hello = false;
    detachChild();
    if (worker) {
      try { worker.postMessage({ type: 'reset' }); } catch { /* worker already closed */ }
    }
  }
  function stop() {
    stopped = true;
    clearRestartTimer();
    clearStabilityTimer();
    clearMarker();
    pending = [];
    clearInterval(timer);
    hello = false;
    detachChild();
    const activeWorker = worker;
    worker = undefined;
    key = undefined;
    if (activeWorker) {
      try { activeWorker.postMessage({ type: 'reset' }); } catch { /* worker already closed */ }
      return Promise.resolve().then(() => activeWorker.terminate()).catch(() => undefined);
    }
    return undefined;
  }
  function receive(msg) {
    if (stopped || !msg || typeof msg !== 'object') return;
    try {
      if (msg.type === 'ready') {
        // Start tracking only after the worker has checked the directory and consumed any stale marker.
        try {
          writeFileSync(marker, appVersion, { flag: 'wx', mode: 0o600 });
          marked = true;
        } catch { safeError('MARKER'); }
        key = msg.key;
        clearStabilityTimer();
        if (restartCount > 0) {
          stabilityTimer = setTimeout(() => {
            stabilityTimer = null;
            if (!stopped && worker) restartCount = 0;
          }, stabilityResetMs);
          stabilityTimer.unref?.();
        }
        start();
      } else if (msg.type === 'storage-error') {
        void stop();
        safeError('STORE');
      } else post(msg);
    } catch {
      safeError('WORKER');
    }
  }
  function spawnWorker() {
    if (worker || stopped) return;
    let nextWorker;
    try {
      nextWorker = new Worker(new URL('./worker.mjs', import.meta.url), {
        workerData: { directory: join(directory, 'telemetry'), appVersion, dshVersion, electronVersion, platform, schemaURL },
      });
      worker = nextWorker;
      nextWorker.on('message', msg => {
        if (worker === nextWorker) receive(msg);
      });
      nextWorker.on('error', () => {
        if (worker === nextWorker && !stopped) recoverWorker(nextWorker, 'WORKER');
      });
      nextWorker.on('exit', code => {
        if (worker === nextWorker && !stopped && code !== 0) recoverWorker(nextWorker, 'WORKER');
      });
      nextWorker.unref();
      const queued = pending;
      pending = [];
      for (let i = 0; i < queued.length; i++) {
        if (worker !== nextWorker || stopped) {
          requeue(queued.slice(i));
          break;
        }
        if (postWorker(queued[i]) === 'recovering') {
          requeue(queued.slice(i));
          break;
        }
      }
    } catch (error) {
      if (nextWorker && worker === nextWorker) {
        worker = undefined;
        try { void nextWorker.terminate().catch?.(() => undefined); } catch { /* ignore */ }
      }
      if (isCloneError(error)) {
        void stop();
        safeError('WORKER');
      } else {
        scheduleRestart('WORKER');
      }
    }
  }

  return {
    attach(handle) {
      try {
        if (stopped || !handle?.connected) return;
        detach();
        child = handle;
        childOnDisconnect = () => {
          try { if (child === handle) detach(); } catch { safeError('IPC'); }
        };
        childOnMessage = msg => {
          try {
            if (stopped || child !== handle || msg?.channel !== channel) return;
            if (msg.type === 'hello') {
              hello = true;
              start();
            } else if (hello && key && ['state', 'events', 'ack'].includes(msg.type)) postWorker(msg);
          } catch { safeError('IPC'); }
        };
        handle.once('disconnect', childOnDisconnect);
        handle.on('message', childOnMessage);
      } catch {
        detachChild();
        safeError('IPC');
      }
    },
    // Only a package whose manifest and checksums have passed can enable the collector.
    verified(packageDir) {
      if (worker || stopped || restartTimer !== null) return;
      let nextConfig;
      try {
        nextConfig = readEnterpriseConfig(packageDir).value?.config.telemetry;
      } catch {
        safeError('CONFIG');
        return;
      }
      if (!nextConfig) return stop();
      config = nextConfig;
      verifiedDir = packageDir;
      spawnWorker();
    },
    desktopAction() {
      try { post({ type: 'desktop-action' }); } catch { safeError('IPC'); }
    },
    record(data) {
      if (stopped) return;
      try {
        const msg = { type: 'shell', data, timestamp: new Date().toISOString() };
        if (worker) {
          if (postWorker(msg) === 'recovering') requeue([msg]);
        } else if (pending.length < 16) {
          pending.push(msg);
        }
      } catch { safeError('WORKER'); }
    },
    stop,
  };
}
