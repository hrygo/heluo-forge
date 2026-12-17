import { lstatSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { employee } from './collector.mjs';
import { user } from './schema.mjs';

function calendar(now) {
  const date = new Date(now + 8 * 3600000);
  const today = date.toISOString().slice(0, 10);
  date.setUTCMonth(date.getUTCMonth() - 2, 1);
  return { today, start: date.toISOString().slice(0, 10) };
}

// Only daily totals leave the observer. No event log, prompts or session identifiers.
function open(home) {
  if (!home || !isAbsolute(home)) throw new Error('ACTIVITY_HOME');
  const directory = join(home, 'forge-stats');
  mkdirSync(directory, { mode: 0o700, recursive: true });
  if (!lstatSync(directory).isDirectory()) throw new Error('ACTIVITY_DIRECTORY');
  const file = join(directory, 'activity.sqlite');
  for (const path of [file, file + '-journal', file + '-wal', file + '-shm']) {
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (info && (!info.isFile() || info.nlink !== 1)) throw new Error('ACTIVITY_FILE');
  }
  if (!lstatSync(file, { throwIfNoEntry: false })) writeFileSync(file, '', { flag: 'wx', mode: 0o600 });
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const db = new DatabaseSync(file, { timeout: 0 });
  try {
    const version = db.prepare('PRAGMA user_version').get().user_version;
    if (version !== 1 && (version !== 0 || db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get())) {
      throw new Error('ACTIVITY_VERSION');
    }
    db.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF');
    if (version === 0) db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE daily_tokens (
        owner TEXT NOT NULL, day TEXT NOT NULL, tokens INTEGER NOT NULL CHECK(tokens BETWEEN 0 AND 9007199254740991),
        PRIMARY KEY (owner, day)
      ) STRICT, WITHOUT ROWID;
      PRAGMA user_version=1; COMMIT`);
    const add = db.prepare(`INSERT INTO daily_tokens (owner,day,tokens) VALUES (?,?,?)
      ON CONFLICT(owner,day) DO UPDATE SET tokens = tokens + excluded.tokens`);
    const prune = db.prepare('DELETE FROM daily_tokens WHERE day < ?');
    const read = db.prepare('SELECT day,tokens FROM daily_tokens WHERE owner=? AND day BETWEEN ? AND ?');
    return {
      append(owner, tokens, now) {
        const { start, today } = calendar(now);
        db.exec('BEGIN IMMEDIATE');
        try {
          add.run(owner, today, tokens);
          prune.run(start);
          db.exec('COMMIT');
        } catch (error) {
          if (db.isTransaction) db.exec('ROLLBACK');
          throw error;
        }
      },
      read(owner, now) {
        const { start, today } = calendar(now);
        const rows = read.all(owner, start, today);
        return { today, totals: Object.fromEntries(rows.map(row => [row.day, row.tokens])) };
      },
      close() { db.close(); },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

// DSH reports disjoint input/cache buckets. Reasoning is already included in output.
function tokenCount(usage) {
  if (!usage) return;
  const counts = [usage.inputTokens, usage.outputTokens, usage.cacheReadTokens ?? 0, usage.cacheWriteTokens ?? 0];
  if (!counts.every(n => Number.isSafeInteger(n) && n >= 0)) return;
  const total = counts.reduce((a, b) => a + b, 0);
  return Number.isSafeInteger(total) ? total : undefined;
}

export function localActivity({ iam, home, now = Date.now, warn }) {
  const turns = new WeakMap();
  let store, closed = false;
  function observe(session, { type, data, seq }) {
    if (closed) return;
    if (type === 'turn/end') return void turns.delete(session);
    if (type !== 'turn/start' && type !== 'assistant/message' && type !== 'assistant/attempt' && type !== 'llm/retry-started') return;
    try {
      const owner = employee(iam);
      const binding = owner && iam.getView().sessionBinding;
      if (!binding) return void turns.delete(session);
      if (type === 'turn/start') {
        turns.set(session, { owner, binding, turn: data.turn, seq });
        return;
      }
      const turn = turns.get(session);
      if (!turn || turn.owner !== owner || turn.binding !== binding || turn.turn !== data.turn) return;
      if (!Number.isSafeInteger(seq) || seq <= turn.seq) return;
      turn.seq = seq;
      if (type === 'llm/retry-started') { turn.step = undefined; return; }
      if (turn.step === data.step) return;
      // A settlement can include both a final usage and its cumulative stream samples.
      const usage = data.usage ?? data.stream?.findLast(row => row.chunk?.type === 'usage')?.chunk.usage;
      const tokens = tokenCount(usage);
      if (!tokens) return;
      turn.step = data.step;
      (store ??= open(home)).append(owner, tokens, now());
    } catch { warn('ACTIVITY_WRITE'); }
  }
  return {
    observe,
    read(owner, instant = now()) {
      if (closed || !user(owner) || employee(iam) !== owner) return null;
      try { return (store ??= open(home)).read(owner, instant); }
      catch { warn('ACTIVITY_READ'); return null; }
    },
    close() {
      if (closed) return;
      closed = true;
      store?.close();
    },
  };
}
