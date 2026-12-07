import { spawn as nodeSpawn } from 'node:child_process';
import { isAbsolute } from 'node:path';

const PROBE_TIMEOUT_MS = 10_000;
const MAX_OUTPUT_BYTES = 1024;

export const COREMAIL_RUNTIME_REASON = Object.freeze({
  nodeLtsRequired: 'NODE_24_LTS_REQUIRED',
  sqliteUnavailable: 'SQLITE_UNAVAILABLE',
  pathInvalid: 'RUNTIME_PATH_INVALID',
  startFailed: 'RUNTIME_START_FAILED',
  timeout: 'RUNTIME_TIMEOUT',
  probeFailed: 'RUNTIME_PROBE_FAILED',
});

const PROBE = [
  'async function probe() {',
  '  const node = process.versions.node;',
  `  if (!node.startsWith('24.') || !process.release.lts) return { reason: '${COREMAIL_RUNTIME_REASON.nodeLtsRequired}' };`,
  '  try {',
  "    const { DatabaseSync } = await import('node:sqlite');",
  "    const db = new DatabaseSync(':memory:');",
  '    try {',
  "      db.exec('CREATE TABLE probe (value INTEGER); INSERT INTO probe VALUES (42)');",
  "      const row = db.prepare('SELECT value, sqlite_version() AS sqlite FROM probe').get();",
  "      if (row?.value === 42 && typeof row.sqlite === 'string') return { node, sqlite: row.sqlite };",
  '    } finally {',
  '      db.close();',
  '    }',
  '  } catch {}',
  `  return { reason: '${COREMAIL_RUNTIME_REASON.sqliteUnavailable}' };`,
  '}',
  'process.stdout.write(JSON.stringify(await probe()));',
].join('\n');

const failed = (reason) => ({ status: 'failed', reason });

export function isCoremailRuntimeReady(result) {
  return result?.status === 'passed' &&
    typeof result.node === 'string' && /^24\.\d{1,4}\.\d{1,4}$/u.test(result.node) &&
    typeof result.sqlite === 'string' && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/u.test(result.sqlite);
}

function readProbe(output) {
  let result;
  try {
    result = JSON.parse(output);
  } catch {
    return failed(COREMAIL_RUNTIME_REASON.probeFailed);
  }
  if (result?.reason === COREMAIL_RUNTIME_REASON.nodeLtsRequired || result?.reason === COREMAIL_RUNTIME_REASON.sqliteUnavailable) {
    return failed(result.reason);
  }
  const ready = { status: 'passed', node: result?.node, sqlite: result?.sqlite };
  return isCoremailRuntimeReady(ready) ? ready : failed(COREMAIL_RUNTIME_REASON.probeFailed);
}

/** Diagnose the selected Node with a built-in, in-memory probe. Cancellation returns null. */
export async function runCoremailRuntimePreflight({
  nodeEntry,
  signal,
  spawn = nodeSpawn,
  timeout = PROBE_TIMEOUT_MS,
}) {
  if (signal?.aborted) return null;
  if (typeof nodeEntry !== 'string' || !isAbsolute(nodeEntry)) return failed(COREMAIL_RUNTIME_REASON.pathInvalid);

  let child;
  try {
    const env = process.platform === 'win32' && process.env.SystemRoot
      ? { SystemRoot: process.env.SystemRoot }
      : {};
    child = spawn(nodeEntry, ['--input-type=module', '--eval', PROBE], {
      env,
      shell: false,
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
  } catch {
    return failed(COREMAIL_RUNTIME_REASON.startFailed);
  }

  return new Promise((settle) => {
    let output = '';
    let stopReason;
    let startFailed = false;
    const stop = (reason) => {
      if (stopReason !== undefined) return;
      stopReason = reason;
      child.kill('SIGKILL');
    };
    const onAbort = () => stop(null);
    const timer = setTimeout(() => stop(COREMAIL_RUNTIME_REASON.timeout), timeout);

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      if (stopReason !== undefined) return;
      if (Buffer.byteLength(output) + Buffer.byteLength(chunk) > MAX_OUTPUT_BYTES) {
        stop(COREMAIL_RUNTIME_REASON.probeFailed);
      } else {
        output += chunk;
      }
    });
    child.on('error', () => { startFailed = true; });
    child.once('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) settle(null);
      else if (stopReason) settle(failed(stopReason));
      else if (startFailed) settle(failed(COREMAIL_RUNTIME_REASON.startFailed));
      else if (code !== 0) settle(failed(COREMAIL_RUNTIME_REASON.probeFailed));
      else settle(readProbe(output));
    });

    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}
