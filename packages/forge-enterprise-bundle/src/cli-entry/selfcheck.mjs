/**
 * CLI 入口启动自检公共内核（`@heluo/forge-enterprise-bundle/cli-selfcheck`，唯一真源）。
 *
 * 三条边界写死在内核里：
 *   1. **固定 argv**：只跑 `--version`，不接受调用方传命令、参数或环境；
 *   2. **不碰 `child_process`**：必须注入各插件唯一受控子进程通道的 `run()`；
 *   3. **不进装配期**：只在保存配置或页面显式请求时执行。
 *
 * 结论是**数据不是异常**：起不来、超时、非零退出都返回结构化冻结报告。
 */

/** 报告契约版本：页面按它判形状，改字段必须递增。 */
export const SELFCHECK_CONTRACT = 1;

/** 固定 argv：只问版本，不触达任何业务命令（不读项目、不写盘、不改远端）。 */
export const SELFCHECK_ARGS = Object.freeze(['--version']);

/** 传给 runner 的 purpose：只用于日志语境，不参与命令构造。 */
export const SELFCHECK_PURPOSE = 'selfcheck';

/** 自检超时：短于业务调用的 20s，因为它挡在配置页的交互前面。 */
export const SELFCHECK_TIMEOUT_MS = 8000;

/** 报告里回显的输出上限：`--version` 只有一行，截断只为兜住异常输出。 */
export const SELFCHECK_OUTPUT_LIMIT = 200;

/** 失败原因码（页面据此换文案，不再解析字符串）。 */
export const SELFCHECK_REASONS = Object.freeze({
  NO_ENTRY: 'no-entry',
  NOT_SPAWNABLE: 'not-spawnable',
  SPAWN_FAILED: 'spawn-failed',
  TIMED_OUT: 'timed-out',
  NONZERO_EXIT: 'nonzero-exit',
  OK: 'ok',
});

/** 报告状态：与 readiness 同一套词，避免页面上出现第二套"成没成"。 */
export const SELFCHECK_STATES = Object.freeze({
  PASS: 'pass',
  FAIL: 'fail',
  NOT_RUN: 'not-run',
});

/** 单行摘要：去掉空行与控制字符，截到 `SELFCHECK_OUTPUT_LIMIT`。 */
export function summarizeSelfCheckOutput(text) {
  const value = typeof text === 'string' ? text : '';
  const firstLine = value
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .find((line) => line !== '');
  if (firstLine === undefined) return '';
  const clean = firstLine.replace(/[\u0000-\u001f\u007f]/gu, ' ').trim();
  return clean.length > SELFCHECK_OUTPUT_LIMIT ? `${clean.slice(0, SELFCHECK_OUTPUT_LIMIT)}…` : clean;
}

/**
 * 构造自检器。`run` 必须来自各插件唯一受控子进程通道，本模块不 import `child_process`。
 *
 * @param {object} [options]
 * @param {(invocation: { bin: string, args: string[], purpose: string }) => Promise<object>} options.run
 * @param {() => number} [options.now]
 * @param {number} [options.timeoutMs]
 * @param {boolean} [options.includeState] 是否在报告里输出 `state`（`pass`/`fail`/`not-run`），默认 `true`
 * @param {string} [options.runnerLabel] 校验报错里的通道名称，默认 `cli runner`
 */
export function createSelfCheck({
  run,
  now = Date.now,
  timeoutMs = SELFCHECK_TIMEOUT_MS,
  includeState = true,
  runnerLabel = 'cli runner',
} = {}) {
  if (typeof run !== 'function') throw new TypeError(`createSelfCheck 需要注入 ${runnerLabel} 的 run()`);
  if (typeof now !== 'function') throw new TypeError('createSelfCheck 的 now 必须是返回毫秒数的函数');
  const allowedMs = Number.isFinite(timeoutMs) ? Math.max(1, Math.floor(timeoutMs)) : SELFCHECK_TIMEOUT_MS;

  /**
   * 跑一次自检。
   *
   * @param {{bin?: string|null, form?: string|null, spawnable?: boolean}} [entry]
   */
  async function check(entry = {}) {
    const bin = typeof entry?.bin === 'string' ? entry.bin.trim() : '';
    const form = typeof entry?.form === 'string' ? entry.form : null;
    const at = now();
    if (bin === '') {
      return Object.freeze({
        contract: SELFCHECK_CONTRACT,
        at,
        ...(includeState ? { state: SELFCHECK_STATES.NOT_RUN } : {}),
        ok: false,
        started: false,
        reason: SELFCHECK_REASONS.NO_ENTRY,
        exitCode: null,
        durationMs: 0,
        argv: SELFCHECK_ARGS.join(' '),
        output: '',
      });
    }
    // 解析阶段已明确"这是包装脚本、起不来"：不必真跑一次再失败，也避免把 shim 交给 execFile。
    if (entry?.spawnable === false) {
      return Object.freeze({
        contract: SELFCHECK_CONTRACT,
        at,
        ...(includeState ? { state: SELFCHECK_STATES.FAIL } : {}),
        ok: false,
        started: false,
        reason: SELFCHECK_REASONS.NOT_SPAWNABLE,
        exitCode: null,
        durationMs: 0,
        argv: SELFCHECK_ARGS.join(' '),
        output: '',
        ...(form === null ? {} : { form }),
      });
    }

    const outcome = await run({ bin, args: [...SELFCHECK_ARGS], purpose: SELFCHECK_PURPOSE });
    const exitCode = typeof outcome?.exitCode === 'number' ? outcome.exitCode : null;
    const timedOut = outcome?.timedOut === true;
    const reason = timedOut
      ? SELFCHECK_REASONS.TIMED_OUT
      : exitCode === null
        ? SELFCHECK_REASONS.SPAWN_FAILED
        : exitCode === 0
          ? SELFCHECK_REASONS.OK
          : SELFCHECK_REASONS.NONZERO_EXIT;
    const ok = reason === SELFCHECK_REASONS.OK;
    return Object.freeze({
      contract: SELFCHECK_CONTRACT,
      at,
      ...(includeState ? { state: ok ? SELFCHECK_STATES.PASS : SELFCHECK_STATES.FAIL } : {}),
      ok,
      // 超时也说明它被启动过（只是没在预算内结束）；起不来才是真的没启动。
      started: timedOut || exitCode !== null,
      reason,
      exitCode,
      durationMs: Math.max(0, Math.floor(typeof outcome?.durationMs === 'number' ? outcome.durationMs : 0)),
      argv: SELFCHECK_ARGS.join(' '),
      output: summarizeSelfCheckOutput(ok ? outcome?.stdout : outcome?.stderr || outcome?.stdout),
      ...(form === null ? {} : { form }),
    });
  }

  return Object.freeze({ check, timeoutMs: allowedMs, args: [...SELFCHECK_ARGS] });
}

/**
 * 脱敏描述：只有状态/原因/耗时/退出码与一行版本，无路径、无 stderr 细节。
 *
 * @param {unknown} report
 * @param {{ includeState?: boolean, includeContract?: boolean }} [options]
 */
export function describeSelfCheck(report, { includeState = true, includeContract = false } = {}) {
  const source = report !== null && typeof report === 'object' ? report : {};
  return Object.freeze({
    ...(includeContract ? { contract: SELFCHECK_CONTRACT } : {}),
    ...(includeState
      ? { state: typeof source.state === 'string' ? source.state : SELFCHECK_STATES.NOT_RUN }
      : {}),
    ok: source.ok === true,
    started: source.started === true,
    reason: typeof source.reason === 'string' ? source.reason : SELFCHECK_REASONS.NO_ENTRY,
    exitCode: typeof source.exitCode === 'number' ? source.exitCode : null,
    durationMs: typeof source.durationMs === 'number' && Number.isFinite(source.durationMs) ? source.durationMs : 0,
    argv: typeof source.argv === 'string' ? source.argv : SELFCHECK_ARGS.join(' '),
    output: typeof source.output === 'string' ? source.output : '',
    ...(typeof source.form === 'string' ? { form: source.form } : {}),
  });
}
