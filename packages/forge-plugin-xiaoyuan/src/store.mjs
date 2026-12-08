import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ChannelError } from './errors.mjs';

const CIPHER = 'aes-256-gcm';

async function encryptionKey(directory, credentials, reference) {
  if (!credentials || typeof credentials.resolve !== 'function' || typeof credentials.set !== 'function') {
    throw new ChannelError('CREDENTIALS_UNAVAILABLE');
  }
  let value = (await credentials.resolve(reference))?.value;
  if (value === undefined) {
    if (existsSync(join(directory, 'channel.sqlite'))) throw new ChannelError('CREDENTIALS_UNAVAILABLE');
    const marker = join(directory, 'key-initializing');
    // The exclusive marker prevents concurrent configuration from overwriting a freshly saved key.
    writeFileSync(marker, '', { flag: 'wx', mode: 0o600 });
    try {
      value = (await credentials.resolve(reference))?.value;
      if (value === undefined) {
        value = randomBytes(32).toString('base64');
        await credentials.set(reference, value);
      }
    } finally {
      unlinkSync(marker);
    }
  }
  if (typeof value !== 'string' || !/^[a-z\d+/]{43}=$/iu.test(value)) {
    throw new ChannelError('CREDENTIALS_UNAVAILABLE');
  }
  return Buffer.from(value, 'base64');
}

export async function createStore({ directory, credentials, keyReference }) {
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const key = await encryptionKey(directory, credentials, keyReference);
    const file = join(directory, 'channel.sqlite');
    const store = openStore(file, key);
    try {
      chmodSync(file, 0o600);
      return store;
    } catch (error) {
      store.close();
      throw error;
    }
  } catch (error) {
    if (error instanceof ChannelError) throw error;
    throw new ChannelError('STORE_UNAVAILABLE', { cause: error });
  }
}

function seal(key, id, value) {
  const iv = randomBytes(12);
  const cipher = createCipheriv(CIPHER, key, iv).setAAD(Buffer.from(id));
  const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

function unseal(key, id, bytes) {
  const decipher = createDecipheriv(CIPHER, key, bytes.subarray(0, 12)).setAAD(Buffer.from(id));
  decipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8');
}

export function openStore(path, key) {
  if (key.byteLength !== 32) throw new ChannelError('CREDENTIALS_UNAVAILABLE');
  const db = new DatabaseSync(path);
  function atomic(callback) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const value = callback();
      db.exec('COMMIT');
      return value;
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }

  try {
    db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 2000; PRAGMA synchronous = FULL');
    atomic(() => {
      const { user_version: version } = db.prepare('PRAGMA user_version').get();
      if (version === 1 || version === 2) {
        const { value } = db.prepare('SELECT value FROM key_check').get();
        if (unseal(key, 'key-check', value) !== 'forge-xiaoyuan') throw new ChannelError('CREDENTIALS_UNAVAILABLE');
        if (version === 2) return;
        db.exec('ALTER TABLE outbox RENAME TO previous_outbox');
      } else if (version === 0) {
        db.exec(`
        CREATE TABLE preference (id INTEGER PRIMARY KEY CHECK(id = 1), workspace TEXT NOT NULL) STRICT;
        CREATE TABLE key_check (value BLOB NOT NULL) STRICT;
        CREATE TABLE sessions (
          workspace TEXT NOT NULL, conversation TEXT NOT NULL, session TEXT NOT NULL,
          PRIMARY KEY (workspace, conversation)
        ) STRICT;
        CREATE TABLE requests (
          request_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, envelope TEXT NOT NULL, workspace TEXT,
          kind TEXT NOT NULL, phase TEXT NOT NULL CHECK (phase IN ('queued', 'running', 'unknown', 'done')),
          session TEXT, reply BLOB
        ) STRICT;
        `);
        db.prepare('INSERT INTO key_check VALUES (?)').run(seal(key, 'key-check', 'forge-xiaoyuan'));
      } else throw new ChannelError('STORE_UNAVAILABLE');
      db.exec(`
        CREATE TABLE outbox (
          id INTEGER PRIMARY KEY AUTOINCREMENT, request_id TEXT NOT NULL REFERENCES requests(request_id),
          type TEXT NOT NULL CHECK (type IN ('input', 'result')), payload BLOB NOT NULL, UNIQUE(request_id, type)
        ) STRICT;
        CREATE INDEX IF NOT EXISTS sessions_by_id ON sessions(session);
        CREATE INDEX IF NOT EXISTS desktop_by_native_request ON requests(session, json_extract(envelope, '$.nativeRequestId'))
          WHERE kind = 'desktop';
        CREATE INDEX IF NOT EXISTS requests_by_chat_seq ON requests(json_extract(envelope, '$.conversationId'), json_extract(envelope, '$.seq'))
          WHERE kind <> 'interaction';
      `);
      if (version === 1) db.exec(`
        INSERT INTO outbox SELECT prior.id, prior.request_id, 'result', requests.reply
          FROM previous_outbox prior JOIN requests USING (request_id) ORDER BY prior.id;
        DROP TABLE previous_outbox;
      `);
      db.exec('PRAGMA user_version = 2');
    });
  } catch (error) {
    db.close();
    throw error;
  }

  const statements = {
    insert: db.prepare("INSERT INTO requests VALUES (?, ?, ?, ?, ?, 'queued', ?, NULL)"),
    get: db.prepare('SELECT * FROM requests WHERE request_id = ?'),
    findSession: db.prepare('SELECT session FROM sessions WHERE workspace = ? AND conversation = ?'),
    setSession: db.prepare(`INSERT INTO sessions VALUES (?, ?, ?)
      ON CONFLICT (workspace, conversation) DO UPDATE SET session = excluded.session`),
    conversation: db.prepare('SELECT workspace, conversation AS conversationId FROM sessions WHERE session = ?'),
    desktop: db.prepare(`SELECT * FROM requests WHERE kind = 'desktop' AND session = ?
      AND json_extract(envelope, '$.nativeRequestId') = ?`),
    previousSeq: db.prepare(`SELECT MAX(json_extract(envelope, '$.seq')) AS seq FROM requests
      WHERE kind <> 'interaction' AND json_extract(envelope, '$.conversationId') = ?`),
    enqueue: db.prepare(`INSERT OR IGNORE INTO outbox (request_id, type, payload)
      SELECT request_id, 'result', reply FROM requests WHERE request_id = ? AND reply IS NOT NULL`),
    enqueueInput: db.prepare("INSERT INTO outbox (request_id, type, payload) VALUES (?, 'input', ?)"),
    inputQueued: db.prepare("SELECT 1 FROM outbox WHERE request_id = ? AND type = 'input'"),
    done: db.prepare("UPDATE requests SET phase = 'done', reply = ? WHERE request_id = ? AND phase <> 'done'"),
    running: db.prepare("UPDATE requests SET phase = 'running', session = ? WHERE request_id = ? AND phase = 'queued'"),
    unknown: db.prepare("UPDATE requests SET phase = 'unknown' WHERE request_id = ? AND phase = 'running'"),
    discardInterruptedTasks: db.prepare(
      "UPDATE requests SET phase = 'done' WHERE kind IN ('task', 'desktop') AND phase IN ('running', 'unknown')",
    ),
    recover: db.prepare("UPDATE requests SET phase = 'unknown' WHERE phase = 'running'"),
    delivery: db.prepare("UPDATE requests SET envelope = json_set(envelope, '$.deliveryRequested', 1) WHERE request_id = ? AND phase = 'running'"),
    pending: db.prepare("SELECT * FROM requests WHERE phase = 'queued' ORDER BY rowid"),
    pendingStops: db.prepare(`SELECT * FROM requests WHERE kind = 'stop' AND phase = 'queued'
      AND json_extract(envelope, '$.targetRequestId') = ? ORDER BY rowid`),
    unresolved: db.prepare("SELECT * FROM requests WHERE phase = 'unknown' AND kind NOT IN ('task', 'desktop') ORDER BY rowid LIMIT 1"),
    outbox: db.prepare('SELECT id, request_id, payload FROM outbox ORDER BY id LIMIT 1'),
    sent: db.prepare('DELETE FROM outbox WHERE id = ?'),
    chosen: db.prepare('SELECT workspace FROM preference WHERE id = 1'),
    select: db.prepare(`INSERT INTO preference VALUES (1, ?)
      ON CONFLICT (id) DO UPDATE SET workspace = excluded.workspace`),
  };

  function add(input, workspace, kind, sessionId) {
    const { requestId, fingerprint, userId, botId, conversationId, seq, deadlineAt, targetRequestId, nativeRequestId } = input;
    const envelope = JSON.stringify({ requestId, userId, botId, conversationId, seq, deadlineAt, targetRequestId, nativeRequestId });
    statements.insert.run(requestId, fingerprint, envelope, workspace ?? null, kind, sessionId ?? null);
  }

  function finish(requestId, result) {
    const cipher = result === undefined ? null : seal(key, requestId, JSON.stringify(result));
    const updated = statements.done.run(cipher, requestId);
    if (updated.changes !== 1) throw new ChannelError('STORE_UNAVAILABLE');
    if (cipher !== null) statements.enqueue.run(requestId);
  }

  const unpack = (row) => ({ ...JSON.parse(row.envelope), sessionId: row.session, workspace: row.workspace, kind: row.kind });

  return Object.freeze({
    atomic, add, finish,
    addDesktop(input, sessionId, frame) {
      add(input, input.workspace, 'desktop', sessionId);
      statements.enqueueInput.run(input.requestId, seal(key, input.requestId, JSON.stringify(frame)));
    },
    findDesktop(sessionId, nativeRequestId) {
      const row = statements.desktop.get(sessionId, nativeRequestId);
      return row && { ...unpack(row), phase: row.phase };
    },
    lastSequence: (conversationId) => statements.previousSeq.get(conversationId).seq ?? -1,
    inputQueued: (id) => statements.inputQueued.get(id) !== undefined,
    lookup: (id) => statements.get.get(id),
    retry: (id) => statements.enqueue.run(id),
    running: (id, sessionId) => {
      if (statements.running.run(sessionId ?? null, id).changes !== 1) throw new ChannelError('STORE_UNAVAILABLE');
    },
    unknown: (id) => statements.unknown.run(id),
    markDelivery: (id) => {
      if (statements.delivery.run(id).changes !== 1) throw new ChannelError('STORE_UNAVAILABLE');
    },
    markInterrupted: () => statements.recover.run(),
    discardInterruptedTasks: () => statements.discardInterruptedTasks.run(),
    queued: () => statements.pending.all().map(unpack),
    pendingStops: (id) => statements.pendingStops.all(id).map(unpack),
    unresolved: () => {
      const row = statements.unresolved.get();
      return row ? unpack(row) : undefined;
    },
    findSession: (workspace, conversation) => statements.findSession.get(workspace, conversation)?.session,
    findConversation: (sessionId) => statements.conversation.get(sessionId),
    setSession: (workspace, conversation, session) => statements.setSession.run(workspace, conversation, session),
    nextResult: () => {
      const row = statements.outbox.get();
      return row ? { id: row.id, bytes: Buffer.from(unseal(key, row.request_id, row.payload)) } : undefined;
    },
    sent: (id) => statements.sent.run(id),
    workspace: () => statements.chosen.get()?.workspace,
    selectWorkspace: (id) => statements.select.run(id),
    close: () => db.close(),
  });
}
