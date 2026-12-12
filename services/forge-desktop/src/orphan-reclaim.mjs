import { join } from 'node:path';

import { runCommand } from './process.mjs';
import { isOwnedOrphanCommandLine } from './runtime-pid.mjs';

/**
 * The reclaim of a leftover profile process: a process that once belonged to a
 * shell which was killed outright (crash, power loss, force quit) and is still
 * holding the shell's fixed port. Everything here errs on leaving a stranger's
 * process alone: a PID is signalled only after its command line has been read
 * from the operating system and found to carry this shell's own entry, binary,
 * profile and port — never on a PID or a port alone.
 *
 * Two entrances, both idempotent and both safe to run at every start:
 * - `reclaimFromLease()` — the lease (`runtime-pid.mjs`) names the process the
 *   last run spawned; a still-running process that proves to be this shell's
 *   own is reclaimed, a stale or reused PID record is dropped.
 * - `reclaimByPort()` — after a port conflict, whoever is listening on the
 *   fixed port is looked up by the operating system and put through the same
 *   ownership proof before anything is signalled.
 *
 * Every answer is one of: `reclaimed` (this shell's leftover, terminated),
 * `gone` (the lease's process is no more), `not-owned` (alive, but not ours),
 * `denied` (ours by every sign, but the operating system refuses the signal),
 * `timeout` (signalled and still there), `unavailable` (the probe could not be
 * made) and `none` (nothing to act on). Everything but `reclaimed` leaves the
 * conflict standing for the caller to fail closed on.
 *
 * All platform behaviour is injected or keyed off `platform`, so the module is
 * exercised offline on every platform shape.
 *
 * @param {{platform?: NodeJS.Platform, profile: string, port: string,
 *   entryBasename?: string, execBasename?: string, store?: object|null,
 *   run?: Function, signal?: Function, alive?: Function, setTimer?: Function,
 *   pollStepMs?: number, terminateGraceMs?: number, forceGraceMs?: number,
 *   probeTimeoutMs?: number, ownPid?: number}} input
 *   `run(command, args, options)` answers `{ code, stdout, stderr }` like
 *   `process.mjs`; `signal(pid, sig)` is `process.kill`; `alive(pid)` answers
 *   `'alive'`, `'denied'` or `'gone'` and defaults to a zero-signal probe.
 */
export function createOrphanReclaimer({
  platform = process.platform,
  profile,
  port,
  entryBasename = 'embedded-cli.mjs',
  execBasename,
  store = null,
  run = (command, args, options) => runCommand(command, args, options),
  signal = (pid, sig) => process.kill(pid, sig),
  alive = null,
  setTimer = setTimeout,
  pollStepMs = 150,
  terminateGraceMs = 3_000,
  forceGraceMs = 2_000,
  probeTimeoutMs = platform === 'win32' ? 5_000 : 2_000,
  ownPid = process.pid,
} = {}) {
  const WINDOWS_POWERSHELL = trustedSystemTool('WindowsPowerShell', 'v1.0', 'powershell.exe');
  const aliveOf = alive ?? ((pid) => {
    try {
      signal(pid, 0);
      return 'alive';
    } catch (error) {
      return error?.code === 'EPERM' ? 'denied' : 'gone';
    }
  });
  /**
   * The ownership proof for one process: its command line must carry this
   * shell's entry, binary, profile and port, and on Windows the executable
   * path the system reports must be this application's binary as well —
   * there the command line alone could come from anything. Answers `'ours'`,
   * `'other'` (definitively someone else's) or `'unverifiable'`.
   */
  function ownership({ cmdline, executablePath }) {
    if (platform === 'win32') {
      if (typeof executablePath !== 'string' || executablePath === '') return 'unverifiable';
      const binary = executablePath.slice(Math.max(executablePath.lastIndexOf('\\'), executablePath.lastIndexOf('/')) + 1);
      if (typeof execBasename === 'string' && execBasename !== '' && binary.toLowerCase() !== execBasename.toLowerCase()) return 'other';
    }
    return isOwnedOrphanCommandLine(cmdline, { profile, port, entryBasename, execBasename }) ? 'ours' : 'other';
  }

  /** The listener pids of the fixed port, per platform; null when the probe could not be made. */
  async function listListeners() {
    if (!/^\d{1,9}$/u.test(String(port))) return null;
    if (platform === 'win32') {
      const answer = await run(WINDOWS_POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', [
        '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
        `Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique`,
      ].join('\n')], { timeout: probeTimeoutMs, windowsHide: true });
      return answer.code === 0 ? parsePidLines(answer.stdout) : null;
    }
    if (platform === 'darwin') {
      // lsof answers 1 with nothing on the streams when nobody listens.
      const answer = await run('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], { timeout: probeTimeoutMs });
      if (answer.stdout.trim() !== '') return parsePidLines(answer.stdout);
      return answer.code === 0 || answer.stderr.trim() === '' ? [] : null;
    }
    // Linux: lsof is optional there; iproute2's ss is the fallback.
    const lsof = await run('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], { timeout: probeTimeoutMs });
    if (lsof.stdout.trim() !== '') return parsePidLines(lsof.stdout);
    if (lsof.code === 0 || (lsof.code === 1 && lsof.stderr.trim() === '')) return [];
    const answer = await run('ss', ['-ltnp', `sport = :${port}`], { timeout: probeTimeoutMs });
    return answer.code === 0 ? parseSsPids(answer.stdout) : null;
  }

  /** What the operating system says about one process, or null when it cannot be asked. */
  async function inspectProcess(pid) {
    const id = String(pid);
    if (!/^\d{1,9}$/u.test(id)) return null;
    if (platform === 'win32') {
      // The filter takes an integer this module has just validated as digits.
      const answer = await run(WINDOWS_POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', [
        '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
        `Get-CimInstance Win32_Process -Filter "ProcessId=${id}" | Select-Object ProcessId,ExecutablePath,CommandLine | ConvertTo-Json -Compress`,
      ].join('\n')], { timeout: probeTimeoutMs, windowsHide: true });
      if (answer.code !== 0) return null;
      try {
        const record = JSON.parse(answer.stdout);
        const process = Array.isArray(record) ? record[0] : record;
        const cmdline = typeof process?.CommandLine === 'string' ? process.CommandLine : '';
        if (cmdline === '') return null;
        return { cmdline, executablePath: typeof process?.ExecutablePath === 'string' ? process.ExecutablePath : '' };
      } catch {
        return null;
      }
    }
    const answer = await run('ps', ['-p', id, '-o', 'command='], { timeout: probeTimeoutMs });
    if (answer.code !== 0) return null;
    const cmdline = answer.stdout.trim();
    return cmdline === '' ? null : { cmdline, executablePath: null };
  }

  /** Poll the process away, within the budget given; answers `'gone'`, `'alive'` or `'denied'`. */
  async function waitGone(pid, budgetMs) {
    const steps = Math.max(1, Math.ceil(budgetMs / pollStepMs));
    for (let step = 0; step < steps; step += 1) {
      const state = aliveOf(pid);
      if (state !== 'alive') return state;
      await new Promise((resolve) => {
        const timer = setTimer(resolve, pollStepMs);
        timer?.unref?.();
      });
    }
    return aliveOf(pid);
  }

  /** The lease names this pid no more once it is gone for good. */
  function dropLease(pid) {
    if (store === null || typeof store.load !== 'function') return;
    const lease = store.load();
    if (lease === null || lease.pid === pid) store.clear?.();
  }

  /** Ask a verified process to leave: a grace period first, then the force that remains. */
  async function terminate(pid, source) {
    try {
      signal(pid, 'SIGTERM');
    } catch (error) {
      if (error?.code === 'ESRCH') return finish(pid, source);
      return { status: error?.code === 'EPERM' ? 'denied' : 'unavailable', pid, source };
    }
    const grace = await waitGone(pid, terminateGraceMs);
    if (grace === 'gone') return finish(pid, source);
    if (grace === 'denied') return { status: 'denied', pid, source };
    if (platform === 'win32') {
      // The signal ends the process alone; the tree needs the system tool.
      const forced = await run(trustedSystemTool('taskkill.exe'), ['/PID', String(pid), '/T', '/F'], { timeout: probeTimeoutMs, windowsHide: true });
      if (forced.code !== 0 && aliveOf(pid) === 'alive') return { status: 'denied', pid, source };
    } else {
      try {
        signal(pid, 'SIGKILL');
      } catch (error) {
        if (error?.code === 'EPERM') return { status: 'denied', pid, source };
        if (error?.code !== 'ESRCH') return { status: 'unavailable', pid, source };
      }
    }
    const forced = await waitGone(pid, forceGraceMs);
    if (forced === 'gone') return finish(pid, source);
    return { status: forced === 'denied' ? 'denied' : 'timeout', pid, source };
  }

  function finish(pid, source) {
    dropLease(pid);
    return { status: 'reclaimed', pid, source };
  }

  return {
    /** The process the lease names, reclaimed when it proves to be this shell's leftover. */
    async reclaimFromLease() {
      const lease = store?.load?.() ?? null;
      if (lease === null) return { status: 'none', source: 'lease' };
      const { pid } = lease;
      if (!Number.isSafeInteger(pid) || pid <= 1 || pid === ownPid) {
        store?.clear?.();
        return { status: 'none', source: 'lease' };
      }
      if (lease.profile !== profile || String(lease.port) !== String(port)) return { status: 'none', source: 'lease' };
      const state = aliveOf(pid);
      if (state === 'gone') {
        store?.clear?.();
        return { status: 'gone', pid, source: 'lease' };
      }
      if (state === 'denied') return { status: 'denied', pid, source: 'lease' };
      const info = await inspectProcess(pid);
      if (info === null) return { status: 'unavailable', pid, source: 'lease' };
      // A PID the operating system handed out again is not ours, whatever the
      // lease says: the record goes, no signal is sent.
      if (ownership(info) !== 'ours') {
        store?.clear?.();
        return { status: 'not-owned', pid, source: 'lease' };
      }
      return terminate(pid, 'lease');
    },

    /** Whoever listens on the fixed port, reclaimed when it proves to be this shell's leftover. */
    async reclaimByPort() {
      const pids = await listListeners();
      if (pids === null) return { status: 'unavailable', source: 'port' };
      let unowned = null;
      let unverifiable = null;
      for (const pid of pids) {
        if (!Number.isSafeInteger(pid) || pid <= 1 || pid === ownPid) continue;
        if (aliveOf(pid) !== 'alive') continue;
        const info = await inspectProcess(pid);
        if (info === null || ownership(info) === 'unverifiable') {
          unverifiable = pid;
          continue;
        }
        if (ownership(info) !== 'ours') {
          unowned = pid;
          continue;
        }
        return terminate(pid, 'port');
      }
      if (unowned !== null) return { status: 'not-owned', pid: unowned, source: 'port' };
      if (unverifiable !== null) return { status: 'unavailable', pid: unverifiable, source: 'port' };
      return { status: 'none', source: 'port' };
    },
  };
}

/** The pids of terse per-line output, without duplicates. */
function parsePidLines(text) {
  const pids = [];
  for (const line of String(text).split('\n')) {
    const token = line.trim();
    if (/^\d{1,9}$/u.test(token)) {
      const pid = Number(token);
      if (!pids.includes(pid)) pids.push(pid);
    }
  }
  return pids;
}

/** The pids inside `ss -ltnp`'s `users:(("node",pid=123,fd=18))` rows. */
function parseSsPids(text) {
  const pids = [];
  for (const match of String(text).matchAll(/pid=(\d{1,9})/gu)) {
    const pid = Number(match[1]);
    if (!pids.includes(pid)) pids.push(pid);
  }
  return pids;
}

/** A Windows system tool by its absolute path, never off the PATH (as `updater.mjs`). */
function trustedSystemTool(...segments) {
  const sysRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  return join(sysRoot, 'System32', ...segments);
}

/**
 * Guard preventing `orphan-reclaim` from signalling a live process that owns
 * (or is the active backend child of) an active Layer 3 coexistence lock.
 */
export function isHeldByLiveCoexistenceLock({ pid, metadata }) {
  if (!Number.isSafeInteger(pid) || !metadata || typeof metadata !== 'object') return false;
  return metadata.pid === pid || metadata.runtimePid === pid;
}
