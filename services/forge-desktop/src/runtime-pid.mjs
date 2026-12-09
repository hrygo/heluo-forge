import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** The stored shape of the profile process's lease. */
export const RUNTIME_PID_SCHEMA = 1;

function validText(value) {
  return typeof value === 'string' && value !== '';
}

function validPid(value) {
  return Number.isSafeInteger(value) && value > 0;
}

/**
 * The lease of the profile process this shell spawned, or null. Anything but a
 * complete record of the current schema is treated as no lease.
 */
export function parseRuntimePidRecord(text) {
  let record;
  try {
    record = JSON.parse(String(text));
  } catch {
    return null;
  }
  if (record === null || typeof record !== 'object' || record.schema !== RUNTIME_PID_SCHEMA) return null;
  if (!validPid(record.pid) || !validText(record.profile) || !validText(record.port) || !validText(record.execPath)) return null;
  if (!validText(record.startedAt)) return null;
  return { schema: RUNTIME_PID_SCHEMA, pid: record.pid, profile: record.profile, port: record.port, execPath: record.execPath, startedAt: record.startedAt };
}

/**
 * Whether a command line names the shell's own profile process and nothing
 * else may be signalled on its strength. The check is the whole ownership
 * proof: a process is this shell's leftover only when its command line carries
 * the shell's entry, its own binary and the profile and port the shell fixes —
 * a reused PID running anything else fails it, and so does every program that
 * merely listens on the same port. The flags are matched as whole tokens (the
 * values the shell spawns never contain spaces), so a path with spaces ahead
 * of them cannot shift them.
 *
 * @param {string} cmdline the process's full command line (`ps -o command=` or `Win32_Process.CommandLine`)
 * @param {{profile: string, port: string, entryBasename?: string, execBasename?: string}} input
 */
export function isOwnedOrphanCommandLine(cmdline, { profile, port, entryBasename, execBasename } = {}) {
  if (!validText(cmdline) || !validText(profile) || !validText(port)) return false;
  const tokens = cmdline.split(/\s+/u);
  const flagValue = (flag) => {
    const index = tokens.indexOf(flag);
    return index >= 0 && index + 1 < tokens.length ? tokens[index + 1] : null;
  };
  if (flagValue('--profile') !== profile) return false;
  if (flagValue('--port') !== port) return false;
  if (validText(entryBasename) && !cmdline.includes(entryBasename)) return false;
  if (validText(execBasename) && !cmdline.toLowerCase().includes(execBasename.toLowerCase())) return false;
  return true;
}

/**
 * The file the profile process is remembered in. A missing, unreadable or
 * malformed file reads as no lease; a write that fails is reported once through
 * `onError` and changes nothing about the startup. The record is written
 * atomically (temporary file, then renamed over) and readable by its owner
 * only, like every other file under the user data.
 *
 * @param {{path: string, now?: Function, onError?: Function}} input
 */
export function createRuntimePidStore({ path, now = () => new Date(), onError = () => {} } = {}) {
  const usable = typeof path === 'string' && path !== '';
  const failed = () => {
    try {
      onError('RUNTIME_PID_UNWRITABLE');
    } catch {
      // Reporting must never break the startup.
    }
  };
  return {
    /** The current lease, or null. */
    load() {
      if (!usable) return null;
      try {
        return parseRuntimePidRecord(readFileSync(path, 'utf8'));
      } catch {
        return null;
      }
    },
    /**
     * Name the profile process that has just been spawned. Until the process is
     * seen to exit, the file stands: a shell killed outright leaves it behind,
     * which is exactly what lets the next boot recognise its leftover.
     *
     * @param {{pid: number, profile: string, port: string, execPath: string}} record
     * @returns {boolean} whether the lease was written
     */
    save(record) {
      const pid = record?.pid;
      const { profile, port, execPath } = record ?? {};
      if (!usable || !validPid(pid) || !validText(profile) || !validText(port) || !validText(execPath)) return false;
      const temporary = `${path}.${randomUUID()}.tmp`;
      try {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(temporary, `${JSON.stringify({
          schema: RUNTIME_PID_SCHEMA, pid, profile, port, execPath, startedAt: now().toISOString(),
        })}\n`, { mode: 0o600 });
        renameSync(temporary, path);
        return true;
      } catch {
        try {
          rmSync(temporary, { force: true });
        } catch {
          // Report the write failure even if cleanup also fails.
        }
        failed();
        return false;
      }
    },
    /** Drop the lease; true whether it was removed or was never there. */
    clear() {
      if (!usable) return true;
      try {
        rmSync(path, { force: true });
        return true;
      } catch {
        failed();
        return false;
      }
    },
  };
}
