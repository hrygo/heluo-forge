import { parentPort as port, workerData } from 'node:worker_threads';
import { lstatSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { release, totalmem } from 'node:os';
import { openQueue, installation } from './store.mjs';

// The builder stages the enterprise bundle's exact schema next to this worker.
const { validEvent, zone, user } = await import(workerData.schemaURL ?? './schema.mjs');
const { directory, appVersion, dshVersion, platform, electronVersion } = workerData;
const queue = openQueue(directory);
const instance = installation(directory);
const memory = Math.round(totalmem() / 2 ** 30);
const base = {
  schema_version: 1, app_version: appVersion, dsh_version: dshVersion,
  platform, install_id: instance.id,
};
let network = null;
let flight;
let deadline = 0;
let retryAt = 0;
let failures = 0;
let polling = false;
const request = () => {
  if (polling || flight || Date.now() < retryAt) return;
  polling = true;
  port.postMessage({ type: 'poll' });
};
function append(rows, shell = false) {
  const events = [];
  for (const { event_type, data, user_id, timestamp, event_id } of rows) {
    if (shell !== (event_type === 'app') || (!network && !shell)) continue;
    const event = {
      ...base, event_type, data, timestamp: timestamp ?? new Date().toISOString(),
      event_id: event_id ?? randomUUID(), network_zone: network,
      ...(user_id == null ? {} : { user_id }),
    };
    if (validEvent(event, { pendingZone: shell, queued: true })) events.push(event);
  }
  if (events.length && queue.push(events) >= 50) request();
}
// Persist the observation before announcing readiness. Power loss and forced
// shutdown also leave this marker, so it cannot establish a crash or its time.
const marker = join(directory, 'running');
try {
  const prior = lstatSync(marker, { throwIfNoEntry: false });
  if (prior?.isFile() && prior.nlink === 1 && prior.size <= 64) {
    const previous_version = readFileSync(marker, 'utf8');
    append([{ event_type: 'app', data: { action: 'unclean_exit', outcome: 'unknown', previous_version } }], true);
    unlinkSync(marker);
  }
} catch { /* A marker failure must not prevent the rest of the queue from starting. */ }

if (instance.version !== appVersion) {
  append([{ event_type: 'app', data: {
    action: instance.version ? 'upgrade' : 'install', outcome: 'success',
    ...(instance.version ? { previous_version: instance.version } : {}),
    electron_version: electronVersion, os_version: release().match(/^\d+(\.\d+){0,3}/u)?.[0] ?? '0',
    memory_bucket: memory < 8 ? 'lt8' : memory < 16 ? '8-16' : memory < 32 ? '16-32' : memory < 64 ? '32-64' : '64+',
  } }], true);
  instance.save(appVersion);
}

function handle(msg) {
  if (msg.type === 'shell') return append([{ event_type: 'app', data: msg.data, timestamp: msg.timestamp }], true);
  if (msg.type === 'reset') {
    network = null;
    flight = null;
    polling = false;
    failures = retryAt = 0;
  }
  if (msg.type === 'events' && msg.zone === network && Array.isArray(msg.rows) && msg.rows.length <= 50) {
    if (msg.digest === undefined) append(msg.rows);
    else {
      // Persist only the last completed snapshot fingerprint, so restarting the
      // Host or desktop on the same day does not duplicate an unchanged list.
      const last = msg.rows.at(-1)?.data;
      if (!['skill', 'plugin'].includes(last?.asset_type) || !user(msg.digest)) return;
      const slot = network + '-' + last.asset_type;
      if (instance.snapshots[slot] === msg.digest) return;
      append(msg.rows);
      if (last.asset_count !== undefined) {
        instance.snapshots[slot] = msg.digest;
        instance.save(appVersion);
      }
    }
  }
  if (msg.type === 'state' && zone(msg.zone) && (!network || network === msg.zone)) {
    network = msg.zone;
    polling = false;
    // A lost IPC response must not wedge the queue. The same event IDs make a replay safe.
    if (flight && Date.now() >= deadline) flight = null;
    if (flight || Date.now() < retryAt || (msg.owner !== null && !user(msg.owner))) return;
    const events = queue.read(network, msg.owner);
    if (!events.length) return;
    deadline = Date.now() + 30000;
    flight = { id: randomUUID(), events };
    port.postMessage({ type: 'batch', ...flight });
  }
  if (msg.type === 'ack' && flight && flight.id === msg.id) {
    const { events } = flight;
    flight = null;
    const ids = new Set([...msg.accepted, ...msg.dropped]);
    queue.acknowledge(events.filter(e => ids.has(e.event_id)).map(e => e.event_id));
    if (msg.pause) retryAt = Infinity;
    else if (msg.retry) retryAt = Date.now() + [10000, 30000, 60000, 300000][Math.min(failures++, 3)];
    else {
      failures = retryAt = 0;
      if (events.length === 50) request();
    }
  }
}

port.on('message', msg => {
  try { handle(msg); }
  catch {
    // Do not log SQLite or IPC data. The next application boot can recover the queue.
    port.postMessage({ type: 'storage-error' });
    port.close();
    queue.close();
  }
});
port.postMessage({ type: 'ready', key: instance.key });
