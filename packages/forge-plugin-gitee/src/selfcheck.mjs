/**
 * `@heluo/forge-plugin-gitee` 入口启动自检（issue #754）。
 *
 * `ready` 只说明"入口已解析到能按本插件方式启动的程序"，不是"真跑得起来"。
 * 被解析出来的程序可能缺依赖、被杀软隔离、架构不匹配；这层不确定性以前要等业务命令
 * 失败（`SPAWN_FAILED`）才暴露。自检把它前移到保存配置时：用户改完 `cliPath` 立刻知道
 * 能不能启动，而不是等下一次工具调用。
 *
 * 三条边界与 DevOps 自检（`@heluo/forge-plugin-devops/src/selfcheck.mjs`）一致：
 *   1. **固定 argv**：只跑 `--version`；不接受调用方传命令、参数或环境；
 *   2. **不经 shell**：交给 `gitee-cli` 的唯一出口，`shell: false`，超时 8s（短于业务调用）；
 *      自检走业务调用面（与工具调用同一套环境装配），只跑固定的 `--version`；
 *   3. **不进装配期**：只在保存配置或页面显式请求时执行。
 *
 * 结论是**数据不是异常**：起不来、超时、非零退出都返回结构化报告，由页面按 `reason` 显示。
 */
import { createGiteeRunner } from './gitee-cli.mjs';

/** 报告契约版本：页面按它判形状，改字段必须递增。 */
export const SELFCHECK_CONTRACT = 1;

/** 固定 argv：只问版本，不触达任何业务命令。 */
export const SELFCHECK_ARGS = Object.freeze(['--version']);

/** 自检超时：短于业务调用的 20s，因为它挡在保存交互前面。 */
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
  NOT_GITEE_CLI: 'not-gitee-cli',
  OK: 'ok',
});

/** 识别官方 GitHub CLI 输出（与 Gitee CLI `gh version gitee-cli ...` 区分）。 */
export function isGitHubCliOutput(text) {
  const value = typeof text === 'string' ? text : '';
  if (/gitee-cli/iu.test(value)) return false;
  return /github\.com\/cli\/cli/iu.test(value) || /^gh version \d+\.\d+\.\d+\s+\(\d{4}-\d{2}-\d{2}\)/imu.test(value);
}

/** 单行摘要：去掉空行与控制字符，截到 `SELFCHECK_OUTPUT_LIMIT`。 */
function summarize(text) {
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
 * 构造自检器。`run` 必须来自 `gitee-cli` 的唯一子进程通道，本模块不 import `child_process`。
 */
export function createSelfCheck({ run, now = Date.now, timeoutMs = SELFCHECK_TIMEOUT_MS } = {}) {
  if (typeof run !== 'function') throw new TypeError('createSelfCheck 需要注入 gitee-cli 的 run()');
  if (typeof now !== 'function') throw new TypeError('createSelfCheck 的 now 必须是返回毫秒数的函数');

  async function check(entry = {}) {
    const bin = typeof entry?.bin === 'string' ? entry.bin.trim() : '';
    const form = typeof entry?.form === 'string' ? entry.form : null;
    const at = now();
    if (bin === '') {
      return Object.freeze({
        contract: SELFCHECK_CONTRACT,
        at,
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

    const outcome = await run({ bin, args: [...SELFCHECK_ARGS], purpose: 'selfcheck' });
    const exitCode = typeof outcome?.exitCode === 'number' ? outcome.exitCode : null;
    const timedOut = outcome?.timedOut === true;
    const isGitHubCli = !timedOut && exitCode === 0 && isGitHubCliOutput(outcome?.stdout);
    const reason = timedOut
      ? SELFCHECK_REASONS.TIMED_OUT
      : exitCode === null
        ? SELFCHECK_REASONS.SPAWN_FAILED
        : exitCode !== 0
          ? SELFCHECK_REASONS.NONZERO_EXIT
          : isGitHubCli
            ? SELFCHECK_REASONS.NOT_GITEE_CLI
            : SELFCHECK_REASONS.OK;
    const ok = reason === SELFCHECK_REASONS.OK;
    return Object.freeze({
      contract: SELFCHECK_CONTRACT,
      at,
      ok,
      // 超时也说明它被启动过（只是没在预算内结束）；起不来才是真的没启动。
      started: timedOut || exitCode !== null,
      reason,
      exitCode,
      durationMs: Math.max(0, Math.floor(typeof outcome?.durationMs === 'number' ? outcome.durationMs : 0)),
      argv: SELFCHECK_ARGS.join(' '),
      output: summarize(ok ? outcome?.stdout : outcome?.stderr || outcome?.stdout),
      ...(form === null ? {} : { form }),
    });
  }

  return Object.freeze({ check, timeoutMs, args: [...SELFCHECK_ARGS] });
}

/** 脱敏描述：只有状态/原因/耗时/退出码与一行版本，无路径、无 stderr 细节。 */
export function describeSelfCheck(report) {
  const source = report !== null && typeof report === 'object' ? report : {};
  return Object.freeze({
    contract: SELFCHECK_CONTRACT,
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

/** 默认装配：用 gitee-cli 的 runner（与工具调用同一出口与环境装配）。 */
export function createSelfCheckRunner({ processEnv = null, timeoutMs = SELFCHECK_TIMEOUT_MS } = {}) {
  const runner = createGiteeRunner({
    timeoutMs,
    ...(processEnv === null ? {} : { env: processEnv }),
  });
  return createSelfCheck({ run: runner.run, timeoutMs });
}
