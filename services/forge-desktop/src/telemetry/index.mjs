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
  function post(msg) {
    if (child?.connected && hello && key) {
      try { child.send({ ...msg, channel }, error => { if (error) onError('IPC'); }); }
      catch { onError('IPC'); }
    }
  }
  function start() {
    if (!hello || !key) return;
    worker.postMessage({ type: 'reset' });
    post({ type: 'start', config, key });
    clearInterval(timer);
    timer = setInterval(() => post({ type: 'poll' }), 10000);
    timer.unref();
  }
  function detach() {
    clearInterval(timer);
    hello = false;
    child = null;
    worker?.postMessage({ type: 'reset' });
  }
  function stop() {
    stopped = true;
    if (marked) {
      marked = false;
      try { unlinkSync(marker); } catch { onError('MARKER'); }
    }
    pending = [];
    detach();
    return worker?.terminate();
  }
  function receive(msg) {
    if (stopped) return;
    if (msg.type === 'ready') {
      // Start tracking only after the worker has checked the directory and consumed any stale marker.
      try {
        writeFileSync(marker, appVersion, { flag: 'wx', mode: 0o600 });
        marked = true;
      } catch { onError('MARKER'); }
      key = msg.key;
      start();
    } else if (msg.type === 'storage-error') {
      stop();
      onError('STORE');
    } else post(msg);
  }

  return {
    attach(handle) {
      if (stopped || !handle.connected) return;
      detach();
      child = handle;
      handle.once('disconnect', () => { if (child === handle) detach(); });
      handle.on('message', msg => {
        if (child !== handle || msg?.channel !== channel) return;
        if (msg.type === 'hello') {
          hello = true;
          start();
        } else if (hello && key && ['state', 'events', 'ack'].includes(msg.type)) worker.postMessage(msg);
      });
    },
    // Only a package whose manifest and checksums have passed can enable the collector.
    verified(packageDir) {
      if (worker || stopped) return;
      config = readEnterpriseConfig(packageDir).value?.config.telemetry;
      if (!config) return stop();
      try {
        worker = new Worker(new URL('./worker.mjs', import.meta.url), {
          workerData: { directory: join(directory, 'telemetry'), appVersion, dshVersion, electronVersion, platform, schemaURL },
        });
        worker.on('message', receive);
        worker.on('error', () => { stop(); onError('WORKER'); });
        worker.unref();
        for (const msg of pending) worker.postMessage(msg);
        pending = [];
      } catch { stop(); onError('WORKER'); }
    },
    desktopAction() { post({ type: 'desktop-action' }); },
    record(data) {
      if (stopped) return;
      const msg = { type: 'shell', data, timestamp: new Date().toISOString() };
      if (worker) worker.postMessage(msg);
      else if (pending.length < 16) pending.push(msg);
    },
    stop,
  };
}
