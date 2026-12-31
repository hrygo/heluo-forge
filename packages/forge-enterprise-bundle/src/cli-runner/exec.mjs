/**
 * 受控 CLI 子进程执行器（`@heluo/forge-enterprise-bundle/cli-runner/exec`）。
 *
 * 唯一受控 `execFile` 出口：固定 `shell: false`、`encoding: 'utf8'`、`killSignal: 'SIGTERM'`、
 * `windowsHide: true`，启动后尽力关闭 `stdin` 防止非交互阻塞，兼容回调式（Node 原生）与
 * Promise 式（离线测试注入）两种 `execFile` 实现，并在出口统一执行「先脱敏再截断」。
 */

import { execFile as nodeExecFile } from 'node:child_process';

import { sealOutput } from './redaction.mjs';

/** 单流默认输出上限 1 MiB：够装下列表类 JSON，又不至于把上下文塞满。 */
export const DEFAULT_MAX_OUTPUT_BYTES = 1_048_576;

/** 标准 CLI 调用允许的入参字段白名单（拒绝未知字段，杜绝通用命令字符串通道）。 */
export const INVOCATION_KEYS = Object.freeze(['bin', 'args', 'purpose']);

/**
 * 校验 `{ bin, args, purpose }` 调用形状：拒绝多余字段、空 bin、非字符串数组与 NUL 字符。
 *
 * @param {unknown} input
 * @param {(message: string) => Error} [createError]
 * @returns {{ bin: string, args: string[], purpose: string }}
 */
export function normalizeInvocation(input, createError = (message) => new TypeError(message)) {
  if (input === null || typeof input !== 'object') {
    throw createError('run() 需要 { bin, args, purpose }');
  }
  const extra = Object.keys(input).filter((key) => !INVOCATION_KEYS.includes(key));
  if (extra.length > 0) {
    throw createError(
      `run() 不接受字段 ${extra.join(', ')}：只允许 bin/args/purpose，没有通用命令通道`,
    );
  }

  const { bin, args = [], purpose } = input;
  if (typeof bin !== 'string' || bin.trim().length === 0) {
    throw createError('run().bin 必须是非空可执行标识（PATH 名或环境注入的绝对路径）');
  }
  if (!Array.isArray(args)) {
    throw createError('run().args 必须是字符串数组（程序名与参数分开传，不拼串）');
  }
  for (const arg of args) {
    if (typeof arg !== 'string') {
      throw createError(`run().args 只接受字符串，收到 ${typeof arg}`);
    }
    if (arg.includes('\0')) {
      throw createError('run().args 不允许包含 NUL 字符');
    }
  }
  if (purpose !== undefined && typeof purpose !== 'string') {
    throw createError('run().purpose 必须是字符串（仅用于诊断，可省略）');
  }

  return { bin, args: [...args], purpose: purpose ?? '' };
}

/** 超时在 Node 侧的三种表现（ETIMEDOUT / killed+signal / 假实现显式标记）归一为单一布尔位。 */
export function isTimedOut(error) {
  if (error === null || error === undefined) return false;
  if (error.timedOut === true) return true;
  if (error.code === 'ETIMEDOUT') return true;
  const killedBySignal = error.killed === true || error.signal === 'SIGTERM' || error.signal === 'SIGKILL';
  const noExitCode = error.code === null || error.code === undefined;
  return killedBySignal && noExitCode;
}

/** 提取数值退出码；未启动或被信号终止时返回 `null`。 */
export function exitCodeOf(error) {
  if (error === null || error === undefined) return 0;
  if (typeof error.exitCode === 'number') return error.exitCode;
  if (typeof error.code === 'number') return error.code;
  return null;
}

/** 构造固定受控执行选项：永远 `shell: false`、UTF-8、SIGTERM 与无窗口。 */
export function buildExecOptions({ env, timeoutMs, maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES, cwd } = {}) {
  const options = {
    env,
    encoding: 'utf8',
    timeout: timeoutMs,
    killSignal: 'SIGTERM',
    maxBuffer: maxOutputBytes,
    shell: false,
    windowsHide: true,
  };
  if (typeof cwd === 'string' && cwd.length > 0) {
    options.cwd = cwd;
  }
  return options;
}

/**
 * 唯一受控 `execFile` 调用点：兼容回调式（Node 原生）与 Promise 式（测试注入），
 * 谁先给出结果用谁；启动后尽力关闭子进程 `stdin` 避免交互式阻塞。
 *
 * @param {Function} execFile
 * @param {string} bin
 * @param {string[]} args
 * @param {object} options
 * @returns {Promise<{ error: unknown, stdout?: unknown, stderr?: unknown, promiseResult?: unknown }>}
 */
export function invokeExecFile(execFile, bin, args, options) {
  return new Promise((resolve) => {
    let settled = false;
    const settle = (outcome) => {
      if (settled) return;
      settled = true;
      resolve(outcome);
    };

    let returned;
    try {
      returned = execFile(bin, args, options, (error, stdout, stderr) => {
        settle({ error: error ?? null, stdout, stderr });
      });
    } catch (error) {
      settle({ error, stdout: '', stderr: '' });
      return;
    }

    try {
      returned?.stdin?.end?.();
    } catch {
      // 尽力关闭子进程 stdin，避免 auth login 等命令在非交互管道上阻塞等待输入。
    }

    if (returned !== null && typeof returned === 'object' && typeof returned.then === 'function') {
      returned.then(
        (result) => settle({ error: null, promiseResult: result }),
        (error) => settle({ error, stdout: '', stderr: '' }),
      );
    }
  });
}

function attachRedactionMetadata(result, out, err, includeRedaction) {
  if (!includeRedaction) return result;
  return {
    ...result,
    ...(out.redacted ? { redacted: true, redactionKinds: out.redactionKinds } : {}),
    ...(err.redacted ? { stderrRedacted: true, stderrRedactionKinds: err.redactionKinds } : {}),
  };
}

/**
 * 将 `invokeExecFile` 原始输出收口为标准结果对象（出口统一先脱敏再截断）。
 *
 * @param {{ error: unknown, stdout?: unknown, stderr?: unknown, promiseResult?: unknown }} outcome
 * @param {{ maxOutputBytes?: number, durationMs: number, tokens?: string | Iterable<unknown>, includeRedaction?: boolean }} options
 */
export function finalizeExecOutcome(
  outcome,
  { maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES, durationMs, tokens = [], includeRedaction = false },
) {
  if (outcome.promiseResult !== undefined) {
    const result = outcome.promiseResult;
    if (typeof result === 'string') {
      const out = sealOutput(result, maxOutputBytes, tokens);
      const emptyErr = { text: '', truncated: false, redacted: false, redactionKinds: [] };
      return attachRedactionMetadata(
        {
          exitCode: 0,
          stdout: out.text,
          stderr: '',
          durationMs,
          timedOut: false,
          truncated: out.truncated,
        },
        out,
        emptyErr,
        includeRedaction,
      );
    }
    const record = result !== null && typeof result === 'object' ? result : {};
    const out = sealOutput(record.stdout, maxOutputBytes, tokens);
    const err = sealOutput(record.stderr, maxOutputBytes, tokens);
    const exitCode = typeof record.exitCode === 'number'
      ? record.exitCode
      : (typeof record.code === 'number' ? record.code : (record.timedOut === true ? null : 0));
    return attachRedactionMetadata(
      {
        exitCode,
        stdout: out.text,
        stderr: err.text,
        durationMs,
        timedOut: record.timedOut === true,
        truncated: out.truncated || err.truncated,
      },
      out,
      err,
      includeRedaction,
    );
  }

  const { error, stdout, stderr } = outcome;
  const out = sealOutput(stdout, maxOutputBytes, tokens);
  const err = sealOutput(stderr, maxOutputBytes, tokens);
  if (error === null || error === undefined) {
    return attachRedactionMetadata(
      {
        exitCode: 0,
        stdout: out.text,
        stderr: err.text,
        durationMs,
        timedOut: false,
        truncated: out.truncated || err.truncated,
      },
      out,
      err,
      includeRedaction,
    );
  }

  const effectiveErr = err.text.length > 0
    ? err
    : sealOutput(typeof error.message === 'string' ? error.message : '', maxOutputBytes, tokens);
  return attachRedactionMetadata(
    {
      exitCode: exitCodeOf(error),
      stdout: out.text,
      stderr: effectiveErr.text,
      durationMs,
      timedOut: isTimedOut(error),
      truncated: out.truncated || effectiveErr.truncated,
    },
    out,
    effectiveErr,
    includeRedaction,
  );
}

/**
 * 执行一次受控 CLI 子进程调用并统一收口输出与脱敏。
 *
 * @param {{
 *   execFile?: Function,
 *   bin: string,
 *   args: string[],
 *   env: Record<string, string>,
 *   timeoutMs: number,
 *   maxOutputBytes?: number,
 *   cwd?: string,
 *   now?: () => number,
 *   tokens?: string | Iterable<unknown>,
 *   includeRedaction?: boolean,
 * }} params
 */
export async function executeControlledCli({
  execFile = nodeExecFile,
  bin,
  args,
  env,
  timeoutMs,
  maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES,
  cwd,
  now = Date.now,
  tokens = [],
  includeRedaction = false,
}) {
  const options = buildExecOptions({ env, timeoutMs, maxOutputBytes, cwd });
  const startedAt = now();
  const outcome = await invokeExecFile(execFile, bin, args, options);
  const durationMs = Math.max(0, now() - startedAt);
  return finalizeExecOutcome(outcome, {
    maxOutputBytes,
    durationMs,
    tokens,
    includeRedaction,
  });
}
