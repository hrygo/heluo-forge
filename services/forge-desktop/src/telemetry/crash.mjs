import { rendererGoneCode } from '../renderer-health.mjs';

const signals = new Set(['SIGABRT', 'SIGBUS', 'SIGFPE', 'SIGILL', 'SIGKILL', 'SIGSEGV', 'SIGTERM', 'SIGTRAP']);

// Only stable categories and a process exit status leave the shell. A signal
// describes how a runtime ended, not who sent it or why.
export function crashEvent(source, details) {
  const runtime = source === 'runtime';
  const code = runtime ? details?.code : details?.exitCode;
  const signal = details?.signal;
  let reason;
  if (!runtime) reason = rendererGoneCode(typeof details?.reason === 'string' ? details.reason : null);
  else if (signals.has(signal)) reason = 'RUNTIME_' + signal;
  else reason = signal ? 'RUNTIME_SIGNAL' : 'RUNTIME_EXIT';
  return {
    action: 'crash', outcome: 'failed', crash_source: source, crash_reason: reason,
    ...(Number.isInteger(code) && code >= -2147483648 && code <= 4294967295 ? { exit_code: code } : {}),
  };
}
