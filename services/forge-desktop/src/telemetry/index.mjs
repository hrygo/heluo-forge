import { unlinkSync, writeFileSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import { join } from 'node:path';
import { readEnterpriseConfig } from '../enterprise-config-file.mjs';

const channel = 'heluo-telemetry/1';

// A single child at a time. No renderer bridge, log scraping or additional listening socket.
export function desktopTelemetry({ directory, appVersion, dshVersion, electronVersion, platform,
  disabled = process.env.DSH_TELEMETRY_DISABLED, schemaURL, onError = () => {} }) {
  if (disabled) return null;
  let worker, child, config, key, hello, timer, stopped;
  let pending = [];
  const marker = join(directory, 'telemetry', 'running');
  let marked = false;
  function safeError(code) {
    try { onError(code); } catch { /* optional telemetry error sink */ }
  }
  function postWorker(msg) {
    if (!worker || stopped) return false;
    try {
      worker.postMessage(msg);
      return true;
    } catch {
      void stop();
      safeError('WORKER');
      return false;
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
    if (!postWorker({ type: 'reset' })) return;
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
    child = null;
    if (worker) {
      try { worker.postMessage({ type: 'reset' }); } catch { /* worker already closed */ }
    }
  }
  function stop() {
    stopped = true;
    if (marked) {
      marked = false;
      try { unlinkSync(marker); } catch { safeError('MARKER'); }
    }
    pending = [];
    const activeWorker = worker;
    worker = undefined;
    clearInterval(timer);
    hello = false;
    child = null;
    if (activeWorker) {
      try { activeWorker.postMessage({ type: 'reset' }); } catch { /* worker already closed */ }
      return Promise.resolve().then(() => activeWorker.terminate()).catch(() => undefined);
    }
    return undefined;
  }
  function receive(msg) {
    if (stopped) return;
    try {
      if (msg.type === 'ready') {
        // Start tracking only after the worker has checked the directory and consumed any stale marker.
        try {
          writeFileSync(marker, appVersion, { flag: 'wx', mode: 0o600 });
          marked = true;
        } catch { safeError('MARKER'); }
        key = msg.key;
        start();
      } else if (msg.type === 'storage-error') {
        void stop();
        safeError('STORE');
      } else post(msg);
    } catch {
      void stop();
      safeError('WORKER');
    }
  }

  return {
    attach(handle) {
      try {
        if (stopped || !handle?.connected) return;
        detach();
        child = handle;
        handle.once('disconnect', () => {
          try { if (child === handle) detach(); } catch { safeError('IPC'); }
        });
        handle.on('message', msg => {
          try {
            if (stopped || child !== handle || msg?.channel !== channel) return;
            if (msg.type === 'hello') {
              hello = true;
              start();
            } else if (hello && key && ['state', 'events', 'ack'].includes(msg.type)) postWorker(msg);
          } catch { safeError('IPC'); }
        });
      } catch { safeError('IPC'); }
    },
    // Only a package whose manifest and checksums have passed can enable the collector.
    verified(packageDir) {
      if (worker || stopped) return;
      try {
        config = readEnterpriseConfig(packageDir).value?.config.telemetry;
        if (!config) return stop();
        const nextWorker = new Worker(new URL('./worker.mjs', import.meta.url), {
          workerData: { directory: join(directory, 'telemetry'), appVersion, dshVersion, electronVersion, platform, schemaURL },
        });
        worker = nextWorker;
        nextWorker.on('message', receive);
        nextWorker.on('error', () => {
          if (worker === nextWorker || !stopped) {
            void stop();
            safeError('WORKER');
          }
        });
        nextWorker.on('exit', code => {
          if (worker === nextWorker && !stopped && code !== 0) {
            void stop();
            safeError('WORKER');
          }
        });
        nextWorker.unref();
        const queued = pending;
        pending = [];
        for (const msg of queued) {
          if (!postWorker(msg)) break;
        }
      } catch {
        void stop();
        safeError('WORKER');
      }
    },
    desktopAction() {
      try { post({ type: 'desktop-action' }); } catch { safeError('IPC'); }
    },
    record(data) {
      if (stopped) return;
      try {
        const msg = { type: 'shell', data, timestamp: new Date().toISOString() };
        if (worker) postWorker(msg);
        else if (pending.length < 16) pending.push(msg);
      } catch { safeError('WORKER'); }
    },
    stop,
  };
}
