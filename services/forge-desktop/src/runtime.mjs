import { ShellError } from './errors.mjs';
import { addressInUse, findLaunchUrl, profileIncompatible, repeatable } from './launch-url.mjs';

/**
 * The web profile's process as the runtime needs to see it:
 * - `kill(signal)` asks it to exit;
 * - `exited` settles once it has, with `{ code, signal }`;
 * - `output` and `errors` are async iterables of what it prints.
 *
 * @typedef {{ kill(signal?: string): void,
 *   exited: Promise<{ code?: number | null, signal?: string | null }>,
 *   output: AsyncIterable<string | Uint8Array>, errors: AsyncIterable<string | Uint8Array> }} ProcessHandle
 */

const OUTPUT_TAIL = 64 * 1024;

const tail = (text) => (text.length > OUTPUT_TAIL ? text.slice(-OUTPUT_TAIL) : text);

// Refine only a confirmed Foundation failure. Never forward Host output to
// the status page or event log, even for an unrecognized configuration issue.
function foundationFailureDetails(stderr) {
  const issue = /^[ \t]*IamError: IAM configuration is invalid: (.*)$/mu.exec(stderr)?.[1];
  if (!issue) return undefined;
  if (/^(?:dev\.|office\.)?managedModels\.baseURL:/u.test(issue)) return { reason: 'iam_gateway_invalid' };
  const file = /^config: this profile's \.heluo-enterprise-config\.json cannot be trusted \(([^)]+)\)/u.exec(issue);
  if (!file) return undefined;
  switch (file[1]) {
    case 'encoding': return { reason: 'profile_config_encoding' };
    case 'too-large': return { reason: 'profile_config_too_large' };
    case 'empty':
    case 'invalid':
    case 'schema':
    case 'namespace': return { reason: 'profile_config_invalid' };
    default: return undefined;
  }
}

/** The end of one stream: a string that is replaced whole, never appended to in place. */
const tailBox = () => {
  let text = '';
  return {
    assign: (next) => {
      text = next;
    },
    current: () => text,
  };
};

/**
 * Owns the lifecycle of the web profile's process: one phase at a time, every
 * transition observable, and nothing reported that has not happened. The end
 * of what the process printed is kept, because a start that failed is
 * explained by it.
 *
 * What `onEvent` is told, in the order it happens: `{ type: 'phase', phase,
 * code? }` for each transition, `{ type: 'kill', signal }` each time the
 * process is asked to leave, and `{ type: 'exit', code, signal }` once its
 * exit is seen. None of them carries an address.
 *
 * @param {{ spawn: (foundation: boolean) => ProcessHandle,
 *   beforeStart?: (signal: AbortSignal) => {foundation: boolean} | void | Promise<{foundation: boolean} | void>,
 *   findLaunchUrl?: Function, startTimeoutMs?: number, stopGraceMs?: number, outputGraceMs?: number,
 *   setTimer?: Function, clearTimer?: Function, onEvent?: Function }} input
 *   Everything but `spawn` is an injection point for tests. `outputGraceMs`
 *   bounds how long the verdict of a failed start waits for the rest of the
 *   process's output.
 */
export function createRuntime({
  spawn,
  beforeStart,
  findLaunchUrl: findUrl = findLaunchUrl,
  startTimeoutMs = 60_000,
  stopGraceMs = 5_000,
  outputGraceMs = 1_000,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  onEvent = () => {},
} = {}) {
  let phase = 'idle';
  let child = null;
  let launch = null;
  let lastFailure = null;
  let lastExit = null;
  let starting = null;
  let stopping = null;
  let preflight = null;
  let cancelStart = null;
  let finishStop = null;
  let forceTimer;
  // The last process the runtime killed whose exit has not been observed yet.
  let retiring = null;
  // Where the current process's streams keep their end; empty before the first process.
  let printed = { stdout: tailBox(), stderr: tailBox() };

  function enter(next, code) {
    phase = next;
    onEvent({ type: 'phase', phase: next, ...(code === undefined ? {} : { code }) });
  }

  /** Asking the process to leave is told before it is done: a stop that ended with `SIGKILL` is then told apart from one the process honoured. */
  function kill(handle, signal) {
    onEvent({ type: 'kill', signal });
    handle.kill(signal);
  }

  function failWith(code, message, details = undefined) {
    lastFailure = { code, message };
    enter('failed', code);
    return new ShellError(code, message, details);
  }

  function begin(foundation = false) {
    if (phase !== 'starting') enter('starting');
    let handle;
    try {
      handle = spawn(foundation);
    } catch (error) {
      return Promise.reject(failWith('SPAWN_FAILED', `the web profile could not be started (${error?.code ?? 'UNKNOWN'})`));
    }
    child = handle;
    // Where each stream keeps its end: what a start that failed printed is the record of how far it got.
    const out = tailBox();
    const err = tailBox();
    printed = { stdout: out, stderr: err };
    let settled = false;
    let resolveStart;
    let rejectStart;
    let timer;

    // The moment the verdict of the start is known: from then on nothing the process prints counts.
    const decide = () => {
      settled = true;
      clearTimer(timer);
      launch = null;
    };
    const deliver = (code, message, details) => {
      cancelStart = null;
      starting = null;
      // A stop that came first is not undone by the verdict.
      rejectStart(phase === 'starting' ? failWith(code, message, details) : new ShellError(code, message, details));
    };
    const failStart = (code, message) => {
      if (settled) return;
      decide();
      deliver(code, message);
    };
    /**
     * The verdict of a process that is gone or killed: decided now, delivered
     * once its pipes are read to the end (and, on timeout, its exit is seen) or
     * `outputGraceMs` has passed. The report it wrote before it left may still
     * be in them, and the class of the failure is read from that report.
     */
    const failAfterOutput = (verdict, { waitExit = false } = {}) => {
      if (settled) return;
      decide();
      let grace;
      const drained = waitExit ? Promise.all([outputRead, handle.exited.catch(() => {})]) : outputRead;
      const read = Promise.race([drained, new Promise((resolve) => {
        grace = setTimer(resolve, outputGraceMs);
      })]);
      void read.then(() => {
        clearTimer(grace);
        deliver(...verdict());
      });
    };
    const upgradeStateVerdict = () => {
      const match = /^UPGRADE_STATE_FAILED ([A-Z0-9_]+)(?::[^\r\n]*)?$/mu.exec(err.current());
      if (!match) return null;
      const subCode = match[1];
      const reason = /^[A-Z0-9_]{1,64}$/u.test(subCode) ? subCode.toLowerCase() : 'upgrade_state_failed';
      const message = subCode === 'UPGRADE_STATE_SNAPSHOT_NO_SPACE'
        ? '升级前未能完成本地状态备份（磁盘空间不足），原有数据尚未迁移'
        : subCode === 'UPGRADE_STATE_UNREADABLE'
          ? '升级前未能读取或校验本地状态文件，原有数据尚未迁移'
          : subCode === 'UPGRADE_STATE_SNAPSHOT_WRITE_FAILED'
            ? '升级前未能写入本地状态备份，原有数据尚未迁移'
            : '升级前未能完成本地状态备份，原有数据尚未迁移';
      return ['UPGRADE_STATE_FAILED', message, { reason }];
    };
    const portConflictVerdict = () => (addressInUse(err.current()) ? ['PORT_CONFLICT', 'the web profile could not bind its port'] : null);
    const incompatibleVerdict = () => (profileIncompatible(err.current()) ? ['PROFILE_INCOMPATIBLE', 'the web profile has plugins incompatible with the embedded dsh'] : null);
    // The native required-entry audit prints this row only when it couldn't
    // activate. Don't infer Foundation failure from a generic missing service.
    const foundationVerdict = () => foundation && /^[ \t]+web-runtime \(required\)[ \t]+[^\r\n]*\bforgeEnterpriseBase\b/mu.test(err.current())
      ? ['WORKSPACE_FOUNDATION_UNVERIFIED', 'the live enterprise base did not activate', foundationFailureDetails(err.current())] : null;
    const failureVerdict = () => upgradeStateVerdict() ?? portConflictVerdict() ?? foundationVerdict() ?? incompatibleVerdict();
    const settleReady = (lines) => {
      let url;
      try {
        url = findUrl(lines);
      } catch (error) {
        // An address the shell may not load is not waited out: the
        // service is stopped now, or it would keep listening where it is.
        kill(handle, 'SIGKILL');
        retiring = handle;
        failStart(error?.code ?? 'LAUNCH_URL_REJECTED', error?.message ?? 'the web profile announced an address the shell may not load');
        return;
      }
      if (url === null) return;
      settled = true;
      clearTimer(timer);
      launch = url;
      lastFailure = null;
      starting = null;
      cancelStart = null;
      enter('ready');
      resolveStart({ ...url });
    };
    // Read a stream to its end. Reading continues after readiness on purpose:
    // a pipe nobody drains would block the web profile on its next line. Each
    // stream keeps its end in `keep`; the scanned one is looked at line by line.
    const watch = async (stream, keep, scan) => {
      // One decoder per stream, in streaming mode: a character split across
      // two chunks is joined, not replaced.
      const decoder = new TextDecoder();
      // For the announcement: the text after the last newline, which is not a
      // whole line yet. Only whole lines are looked at, so an address cut in
      // two by the pipe is never taken for complete.
      let rest = '';
      // True while skipping the remainder of an over-limit line whose start was dropped.
      let dropping = false;
      try {
        for await (const chunk of stream) {
          const decoded = typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
          let keptChunk = decoded;
          if (dropping) {
            const nl = keptChunk.indexOf('\n');
            if (nl === -1) {
              keptChunk = '';
            } else {
              dropping = false;
              keptChunk = keptChunk.slice(nl + 1);
            }
          }
          if (keptChunk !== '') {
            const combined = `${keep.current()}${keptChunk}`;
            if (combined.length <= OUTPUT_TAIL) {
              keep.assign(combined);
            } else {
              const from = combined.indexOf('\n', combined.length - OUTPUT_TAIL);
              if (from === -1) {
                dropping = true;
                keep.assign('');
              } else {
                keep.assign(combined.slice(from + 1));
              }
            }
          }
          if (!scan || settled) continue;
          rest = tail(`${rest}${decoded}`);
          const cut = rest.lastIndexOf('\n');
          // Each line is looked at once, when it is complete.
          if (cut === -1) continue;
          const lines = rest.slice(0, cut + 1);
          rest = rest.slice(cut + 1);
          settleReady(lines);
        }
        // A stream that ends may leave an announcement without its newline.
        if (scan && !settled && rest.trim() !== '') settleReady(`${rest}\n`);
      } catch {
        // A stream that breaks is not a verdict; the exit handling below is.
      }
    };

    // The executor runs at once, so the settle functions exist before any
    // timer or exit can reach them.
    starting = new Promise((resolve, reject) => {
      resolveStart = resolve;
      rejectStart = reject;
    });
    cancelStart = () => failStart('STOPPED', 'the web profile was stopped before it was ready');

    handle.exited.then((info = {}) => {
      lastExit = { code: info.code ?? null, signal: info.signal ?? null };
      onEvent({ type: 'exit', ...lastExit });
      if (child === handle) child = null;
      if (retiring === handle) retiring = null;
      // While a restart awaits this retired process, that preflight owns the
      // transition (including a concurrent stop), not the retired attempt.
      if (preflight !== null) return;
      if (phase === 'stopping') {
        launch = null;
        lastFailure = null;
        clearTimer(forceTimer);
        stopping = null;
        enter('stopped');
        finishStop();
        return;
      }
      if (phase === 'starting') {
        failAfterOutput(() => failureVerdict() ?? ['EXITED_BEFORE_READY', `the web profile exited (code ${info.code ?? info.signal ?? 'unknown'})`]);
        return;
      }
      const left = `the web profile exited (code ${info.code ?? info.signal ?? 'unknown'})`;
      if (phase === 'ready') failWith('EXITED', left);
      // Any other phase is `failed` by the deadline or `stopped`: this exit is expected.
    });

    // Both streams are read from here on; `outputRead` settles once both have ended.
    const outputRead = Promise.all([watch(handle.output, out, true), watch(handle.errors, err, false)]);
    timer = setTimer(() => {
      // Past the deadline the process may not linger and announce later.
      kill(handle, 'SIGKILL');
      retiring = handle;
      failAfterOutput(
        () => upgradeStateVerdict() ?? portConflictVerdict() ?? foundationVerdict() ?? ['START_TIMEOUT', `the web profile did not announce its address within ${startTimeoutMs} ms`],
        { waitExit: true },
      );
    }, startTimeoutMs);
    return starting;
  }

  function beginChecked(previous) {
    if (beforeStart === undefined && previous === null) return begin();
    const controller = new AbortController();
    const { signal } = controller;
    const check = Promise.withResolvers();
    const settled = Promise.resolve().then(async () => {
      // A process the runtime killed may still be letting go of its port.
      if (previous !== null) await previous.exited;
      signal.throwIfAborted();
      return beforeStart?.(signal);
    }).then(
      (readiness) => {
        if (signal.aborted) return;
        preflight = null;
        starting = null;
        check.resolve(begin(readiness?.foundation === true));
      },
      (error) => {
        if (signal.aborted) return;
        preflight = null;
        starting = null;
        check.reject(failWith(
          error instanceof ShellError && error.code === 'UPGRADE_STATE_FAILED'
            ? 'UPGRADE_STATE_FAILED'
            : 'WORKSPACE_FOUNDATION_UNVERIFIED',
          error instanceof ShellError ? error.message : 'the managed enterprise profile could not be verified',
          error instanceof ShellError ? error.details : undefined,
        ));
      },
    );
    preflight = {
      settled,
      cancel() {
        const reason = new ShellError('STOPPED', 'the web profile was stopped before verification finished');
        controller.abort(reason);
        starting = null;
        check.reject(reason);
      },
    };
    starting = check.promise;
    enter('starting');
    return check.promise;
  }

  function start() {
    if (phase === 'ready') return Promise.resolve({ ...launch });
    if (phase === 'stopping') {
      return Promise.reject(new ShellError('STOPPING', 'the web profile is stopping; it can be started again once it has exited'));
    }
    if (starting !== null) return starting;
    return beginChecked(retiring);
  }

  function stop() {
    if (stopping !== null) return stopping;
    if (preflight !== null) {
      stopping = preflight.settled.then(() => {
        preflight = null;
        stopping = null;
        lastFailure = null;
        launch = null;
        enter('stopped');
      });
      enter('stopping');
      preflight.cancel();
      return stopping;
    }
    if (cancelStart !== null) cancelStart();
    const handle = child;
    if (handle === null) {
      launch = null;
      if (phase !== 'stopped') enter('stopped');
      return Promise.resolve();
    }
    enter('stopping');
    stopping = new Promise((resolve) => {
      finishStop = resolve;
    });
    kill(handle, 'SIGTERM');
    forceTimer = setTimer(() => kill(handle, 'SIGKILL'), stopGraceMs);
    return stopping;
  }

  /**
   * The phase and what may be said about it. The launch address itself is not
   * part of it — it carries a token — and neither is the query of any address
   * or the value of any token in `output`, the end of what the process printed.
   */
  function snapshot() {
    return {
      phase,
      origin: phase === 'ready' ? launch.origin : null,
      failure: lastFailure === null ? null : { code: lastFailure.code, message: lastFailure.message },
      exit: lastExit,
      output: { stdout: repeatable(printed.stdout.current()), stderr: repeatable(printed.stderr.current()) },
    };
  }

  return { start, stop, snapshot };
}
