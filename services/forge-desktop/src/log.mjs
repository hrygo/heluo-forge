import { appendFileSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

import { repeatable } from './launch-url.mjs';

/**
 * The shell's own account of what it did: one line per event, in the order
 * it happened, in a file per day under the application's user data. The
 * first-run log (`diagnostic.mjs`) keeps the whole story of a failure for
 * whoever reads the status page; this log keeps the events around it — what
 * started, what was shown, what was refused, how long it took — so that a
 * failure can be placed in time and a slow start can be measured.
 *
 * Which events are written is the caller's choice. What a line never carries
 * is decided here: every address loses its query and fragment and every
 * `token=` its value (`repeatable`), a field named like a secret keeps only
 * its name, and nothing is longer than one line of bounded length.
 */

export const LOG_LEVELS = Object.freeze(['debug', 'info', 'warn', 'error']);
/** The logs live under the application's user data, beside the first-run log. */
export const LOG_DIRECTORY_PARTS = Object.freeze(['logs']);
/** How many days before today are kept; the default of `retainDays`. */
export const DEFAULT_RETAIN_DAYS = 7;
/** How large one day's file may become before it is rotated; the default of `maxFileBytes`. */
export const DEFAULT_MAX_FILE_BYTES = 10 * 1024 * 1024;
/** How many rotated copies of a day's file are kept beside it; the default of `maxRotations`. */
export const DEFAULT_MAX_ROTATIONS = 3;

// A day's file and the rotated copies beside it: `shell-YYYY-MM-DD.log`,
// `shell-YYYY-MM-DD.1.log` … — and nothing else in the directory.
const FILE_NAME = /^shell-(\d{4}-\d{2}-\d{2})(?:\.[1-9]\d{0,2})?\.log$/u;
const NAME = /^[A-Za-z0-9_.-]{1,64}$/u;
const SECRET_NAME = /secret|password|passwd|token|cookie|authorization|credential|api[-_]?key/iu;
const BLANKS = /\s+/gu;
const TEXT_LIMIT = 2000;
const LEGACY_CONSOLE_LEVELS = Object.freeze(['verbose', 'info', 'warning', 'error']);
// What a page prints in the ordinary way is detail: it is kept by a log at `debug`, and a page's
// warnings and errors by every log.
const CONSOLE_LEVELS = Object.freeze({ verbose: 'debug', debug: 'debug', info: 'debug', warning: 'warn', warn: 'warn', error: 'error' });

const pad = (value, width = 2) => String(Math.abs(value)).padStart(width, '0');
const dayOf = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
/** The same clock time, `days` days away: taken at noon, so a change of daylight saving time cannot move the day. */
const shiftDays = (date, days) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days, 12);

/** The name of the file of `date`'s day. */
export function shellLogFileName(date) {
  return `shell-${dayOf(date)}.log`;
}

/** The name of the `index`-th rotated copy of a day's file: `shell-YYYY-MM-DD.1.log` and so on. */
export function shellLogRotatedFileName(date, index) {
  return `shell-${dayOf(date)}.${index}.log`;
}

/** Whether `name` is one of this log's own files: a day's file or a rotated copy of one. */
export function isShellLogFileName(name) {
  return typeof name === 'string' && FILE_NAME.test(name);
}

/** The logs' directory under an application's user data directory. */
export function shellLogDirectory(userData) {
  return join(userData, ...LOG_DIRECTORY_PARTS);
}

/**
 * The local time of `date` with its offset from UTC: the reader's own clock,
 * and still unambiguous when two machines' logs are read together.
 */
export function localStamp(date) {
  const offset = -date.getTimezoneOffset();
  const sign = offset < 0 ? '-' : '+';
  const minutes = Math.abs(offset);
  return `${dayOf(date)}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`
    + `${sign}${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

/** One line of text, with what an address or a token would have leaked removed. */
const oneLine = (text) => repeatable(String(text ?? '')).replace(BLANKS, ' ').trim();

/** `text` cut to the length of a field; an ellipsis marks that it was longer. */
const clipped = (text) => (text.length <= TEXT_LIMIT ? text : `${text.slice(0, TEXT_LIMIT)}…`);

/**
 * A field's value as it is written. An error is its code (or its class) and
 * its message; anything else that is not text is JSON, so a nested value stays
 * readable and nothing becomes `[object Object]`.
 */
function written(value) {
  if (typeof value === 'string') return value;
  if (value instanceof Error) return [value.code ?? value.name, value.message].filter(Boolean).join(': ');
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/**
 * The fields as `key=value`, one after another. A key that is not a name is
 * numbered, a field named like a secret keeps only its name, an empty value
 * is the name alone, and `undefined` leaves nothing.
 */
function fieldsOf(fields) {
  if (fields === undefined || fields === null) return '';
  return Object.entries(fields).flatMap(([key, value], index) => {
    if (value === undefined) return [];
    const name = NAME.test(key) ? key : `field${index}`;
    if (SECRET_NAME.test(name)) return [`${name}=…`];
    const text = clipped(oneLine(written(value)));
    return [text === '' ? name : `${name}=${text}`];
  }).join(' ');
}

/**
 * A log under `directory`, or none: without a directory every method returns
 * false and writes nothing, and the shell that holds it needs no checks.
 *
 * A line is appended synchronously and in one piece: the app may be asked to
 * leave right after an event, and what was written last is then the account
 * of why. A line that cannot be written is not a failure of the application.
 *
 * What the log keeps is bounded in both directions. In time: files of days
 * before the last `retainDays` are removed when the log is created and again
 * whenever a new day's file is opened, so a shell that stays up for weeks
 * still honours the retention. In size: a day's file that would grow past
 * `maxFileBytes` is rotated to `shell-YYYY-MM-DD.1.log` and the copies before
 * it move one step on, `maxRotations` of them kept, so a runaway loop of
 * events cannot fill the disk.
 *
 * With `echo` the same line also goes to a terminal (stderr unless a function
 * is given), whether or not the file took it.
 *
 * @param {{directory?: string, level?: string, now?: Function, echo?: Function|boolean,
 *   retainDays?: number, prune?: boolean, maxFileBytes?: number, maxRotations?: number}} [options]
 *   `level` is the lowest level kept and falls back to `info` when it is not one of `LOG_LEVELS`.
 *   Files of days before the last `retainDays` are removed when the log is created and on every new day.
 *   A day's file is rotated once it would pass `maxFileBytes`, keeping `maxRotations` rotated copies.
 */
export function createShellLog({
  directory, level = 'info', now = () => new Date(), echo,
  retainDays = DEFAULT_RETAIN_DAYS, prune = true,
  maxFileBytes = DEFAULT_MAX_FILE_BYTES, maxRotations = DEFAULT_MAX_ROTATIONS,
} = {}) {
  const asked = LOG_LEVELS.indexOf(level);
  const threshold = asked === -1 ? LOG_LEVELS.indexOf('info') : asked;
  const toStderr = (line) => process.stderr.write(`${line}\n`);
  const echoLine = typeof echo === 'function' ? echo : echo === true ? toStderr : null;
  const sizeLimit = Number.isFinite(maxFileBytes) && maxFileBytes > 0 ? Math.trunc(maxFileBytes) : DEFAULT_MAX_FILE_BYTES;
  const rotations = Number.isFinite(maxRotations) ? Math.max(0, Math.trunc(maxRotations)) : DEFAULT_MAX_ROTATIONS;
  let day = null;
  let file = null;
  let directoryReady = false;
  /** The bytes in `file` as this log last knew them; null until it has looked. */
  let size = null;

  /** The file of the day of `at`: a new day is a new file, without the log being told. */
  function target(at) {
    const today = dayOf(at);
    if (today === day) return { file, rolled: false };
    const first = day === null;
    day = today;
    file = join(directory, shellLogFileName(at));
    size = null;
    return { file, rolled: !first };
  }

  /** How large `file` is; what was written since the last look is counted in memory, not read back. */
  function currentSize() {
    if (size === null) {
      try {
        size = statSync(file).size;
      } catch {
        size = 0;
      }
    }
    return size;
  }

  /**
   * `file` becomes its first rotated copy and the copies before it move one
   * step on; the oldest is dropped. Only files of this log's own name are
   * renamed or removed. A rotation that cannot be done is not a failure of the
   * application: the line is written to the file as it is.
   */
  function rotate(at) {
    const rotated = (index) => join(directory, shellLogRotatedFileName(at, index));
    if (rotations === 0) {
      try {
        unlinkSync(file);
      } catch (error) {
        // The file may already be gone: there is nothing left to rotate then.
        if (error?.code !== 'ENOENT') {
          size = null;
          return false;
        }
      }
      size = 0;
      return true;
    }
    let moved = true;
    try {
      for (let index = rotations; index >= 1; index -= 1) {
        const from = index === 1 ? file : rotated(index - 1);
        try {
          renameSync(from, rotated(index));
        } catch (error) {
          // An older copy may not be there yet; failing to move the day's own
          // file is a failed rotation, and the size stays unknown until re-read.
          if (index === 1 && error?.code !== 'ENOENT') moved = false;
        }
      }
    } catch {
      moved = false;
    }
    size = moved ? 0 : null;
    return moved;
  }

  function write(name, event, fields) {
    const at = now();
    const text = `${fields === '' ? '' : ` ${fields}`}`;
    const line = `${localStamp(at)} ${name.toUpperCase().padEnd(5)} ${typeof event === 'string' && NAME.test(event) ? event : 'event'}${text}`;
    let kept = false;
    if (directory !== undefined) {
      // The directory can be removed while the app runs: a line that finds it
      // gone makes it and is written once more; what still fails waits for the next line.
      for (let attempt = 0; attempt < 2 && !kept; attempt += 1) {
        try {
          if (!directoryReady) {
            mkdirSync(directory, { recursive: true, mode: 0o700 });
            directoryReady = true;
          }
          const { file: path, rolled } = target(at);
          // A shell that is never restarted crosses midnight on its own: the retention is applied
          // again whenever a new day's file is opened, so old days do not pile up while the app stays up.
          if (prune && rolled) removeExpired();
          const entry = `${line}\n`;
          const bytes = Buffer.byteLength(entry);
          if (currentSize() + bytes > sizeLimit) rotate(at);
          appendFileSync(path, entry, { mode: 0o600 });
          if (size !== null) size += bytes;
          kept = true;
        } catch {
          directoryReady = false;
          size = null;
        }
      }
    }
    if (echoLine !== null) echoLine(line);
    return kept;
  }

  /** The files of days before the kept ones, removed; their names, or nothing when the directory cannot be read. */
  function removeExpired() {
    if (directory === undefined) return [];
    const days = Number.isFinite(retainDays) ? Math.max(0, Math.trunc(retainDays)) : DEFAULT_RETAIN_DAYS;
    const oldest = dayOf(shiftDays(now(), -days));
    let names;
    try {
      names = readdirSync(directory);
    } catch {
      return [];
    }
    return names.flatMap((name) => {
      const date = FILE_NAME.exec(name)?.[1];
      if (date === undefined || date >= oldest) return [];
      try {
        // Unlink, never a recursive removal: only a file of this log's own name leaves.
        unlinkSync(join(directory, name));
        return [name];
      } catch {
        return [];
      }
    });
  }

  if (prune) removeExpired();

  const log = {
    level: LOG_LEVELS[threshold],
    enabled: directory !== undefined,
    /** Where the files are, for whoever shows the way there; undefined when nothing is kept. */
    directory,
    /** The file of the current day, or null when nothing is kept. */
    path: () => (directory === undefined ? null : join(directory, shellLogFileName(now()))),
    prune: removeExpired,
  };
  for (const [index, name] of LOG_LEVELS.entries()) {
    log[name] = (event, fields) => (index >= threshold ? write(name, event, fieldsOf(fields)) : false);
  }
  return log;
}

/** A log that keeps nothing: for a shell assembled without one. */
export const silentShellLog = () => createShellLog({});

/**
 * The log level of a message a page printed to its console: by the name the
 * event carries (`level` of its details) or, from an older Electron, by the
 * number of its positional arguments (`0` to `3`). What a page prints in the
 * ordinary way is `debug`, so that only its warnings and errors are kept by a
 * log at the default level. Null for anything else.
 */
export function consoleLevel(details, legacyLevel) {
  const named = typeof details?.level === 'string' ? details.level : LEGACY_CONSOLE_LEVELS[legacyLevel];
  return CONSOLE_LEVELS[String(named).toLowerCase()] ?? null;
}

/**
 * What no call site is waiting for: an exception, or the rejection of a
 * promise nobody held, that reached the event loop. Each is one error entry
 * with the stack as it was given.
 *
 * Hearing them is all this does. An uncaught exception is still reported by
 * Electron as it was. A rejected promise nobody holds is, in Electron's main
 * process, only warned about on stderr — which a packaged app does not have —
 * and the app goes on; it goes on just the same here, with the rejection
 * written down instead of lost. The returned function takes the listeners off
 * again.
 *
 * @param {{error: Function}} log
 * @param {{target?: object}} [options] where the events come from; `process` by default
 * @returns {() => void} removes the two listeners
 */
export function captureProcessFailures(log, { target = process } = {}) {
  const describe = (problem) => (problem instanceof Error
    ? { message: problem.message, ...(problem.stack === undefined ? {} : { stack: problem.stack }) }
    : { message: written(problem) });
  const uncaught = (error) => log.error('process.uncaughtException', describe(error));
  const rejected = (reason) => log.error('process.unhandledRejection', describe(reason));
  target.on('uncaughtException', uncaught);
  target.on('unhandledRejection', rejected);
  return () => {
    target.off('uncaughtException', uncaught);
    target.off('unhandledRejection', rejected);
  };
}
