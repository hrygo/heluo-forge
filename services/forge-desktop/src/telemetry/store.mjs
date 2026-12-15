import { DatabaseSync } from 'node:sqlite';
import { chmodSync, mkdirSync, lstatSync, writeFileSync, readFileSync, renameSync } from 'node:fs';
import { randomUUID, randomBytes } from 'node:crypto';
import { join } from 'node:path';

const ttl = 14 * 86400000;
export function openQueue(directory, { now = Date.now, limit = 5000, maxBytes = 5 * 1024 * 1024 } = {}) {
  mkdirSync(directory, { mode: 0o700, recursive: true });
  if (!lstatSync(directory).isDirectory()) throw new Error('TELEMETRY_DIRECTORY');
  const path = join(directory, 'telemetry.sqlite');
  for (const file of [path, path + '-wal', path + '-shm', path + '-journal']) {
    const info = lstatSync(file, { throwIfNoEntry: false });
    if (info && (!info.isFile() || info.nlink !== 1)) throw new Error('TELEMETRY_FILE');
  }
  if (!lstatSync(path, { throwIfNoEntry: false })) writeFileSync(path, '', { mode: 0o600, flag: 'wx' });
  chmodSync(path, 0o600);
  const db = new DatabaseSync(path);
  try {
    if (db.prepare('PRAGMA user_version').get().user_version > 1) throw new Error('TELEMETRY_VERSION');
    db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=250; PRAGMA wal_autocheckpoint=128; PRAGMA journal_size_limit=524288');
    db.exec('CREATE TABLE IF NOT EXISTS telemetry_events (id INTEGER PRIMARY KEY, event_id TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, zone TEXT, owner TEXT, payload TEXT NOT NULL, bytes INTEGER NOT NULL); PRAGMA user_version=1');
    const expire = db.prepare('DELETE FROM telemetry_events WHERE created_at <= ?');
    const add = db.prepare('INSERT OR IGNORE INTO telemetry_events (event_id,created_at,zone,owner,payload,bytes) VALUES (?,?,?,?,?,?)');
    const stats = db.prepare('SELECT count(*) AS n, coalesce(sum(bytes),0) AS size FROM telemetry_events');
    const oldest = db.prepare('SELECT id,bytes FROM telemetry_events ORDER BY id LIMIT 1');
    const drop = db.prepare('DELETE FROM telemetry_events WHERE id=?');
    const remove = db.prepare('DELETE FROM telemetry_events WHERE event_id=?');
    const batch = db.prepare('SELECT payload FROM telemetry_events WHERE (zone=? OR zone IS NULL) AND (owner IS NULL OR owner=?) ORDER BY id LIMIT 50');
    const bind = db.prepare('UPDATE telemetry_events SET zone=? WHERE zone IS NULL');
    function transaction(operation) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = operation();
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }
    expire.run(now() - ttl);
    return {
      push(events) {
        return transaction(() => {
          expire.run(now() - ttl);
          for (const event of events) {
            const payload = JSON.stringify(event);
            const bytes = Buffer.byteLength(payload);
            if (bytes <= maxBytes) add.run(event.event_id, now(), event.network_zone ?? null, event.user_id ?? null, payload, bytes);
          }
          let { n, size } = stats.get();
          while (n > limit || size > maxBytes) {
            const row = oldest.get();
            drop.run(row.id);
            size -= row.bytes;
            n--;
          }
          return n;
        });
      },
      read(zone, owner) {
        expire.run(now() - ttl);
        // Only pre-install anonymous shell events can lack a zone. Bind them once.
        bind.run(zone);
        return batch.all(zone, owner ?? null).map(({ payload }) => ({ ...JSON.parse(payload), network_zone: zone }));
      },
      acknowledge(ids) { transaction(() => { for (const id of ids) remove.run(id); }); },
      close() { db.close(); },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

// Keep the installation identity independent of queue eviction and of any IAM credential.
export function installation(directory) {
  const file = join(directory, 'installation.json');
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (info && (!info.isFile() || info.size > 4096)) throw new Error('TELEMETRY_IDENTITY');
  const state = info ? JSON.parse(readFileSync(file, 'utf8')) : {
    id: randomUUID(), key: randomBytes(32).toString('hex'),
  };
  if (!/^[a-f0-9]{64}$/u.test(state.key)) throw new Error('TELEMETRY_IDENTITY');
  return {
    ...state,
    snapshots: state.snapshots ?? {},
    save(version) {
      const tmp = file + '.' + randomUUID();
      writeFileSync(tmp, JSON.stringify({ id: state.id, key: state.key, version, snapshots: this.snapshots }), { flag: 'wx', mode: 0o600 });
      renameSync(tmp, file);
    },
  };
}
