/**
 * `@heluo/forge-plugin-devops` 入口启动自检薄适配层（复用 `@heluo/forge-enterprise-bundle/cli-selfcheck`）。
 *
 * 三条边界由底座自检内核与本包唯一子进程通道共同守住：
 *   1. 固定 argv 只跑 `--version`；
 *   2. 默认装配只经 `cli-runner`（`shell: false`、8s 短超时、零额外凭据注入）；
 *   3. 不进装配期，只在用户点击自检时执行。
 */
import {
  SELFCHECK_ARGS,
  SELFCHECK_CONTRACT,
  SELFCHECK_OUTPUT_LIMIT,
  SELFCHECK_PURPOSE,
  SELFCHECK_REASONS,
  SELFCHECK_STATES,
  SELFCHECK_TIMEOUT_MS,
  createSelfCheck as createBaseSelfCheck,
  describeSelfCheck as describeBaseSelfCheck,
} from '@heluo/forge-enterprise-bundle/cli-selfcheck';
import { createCliRunner } from './cli-runner.mjs';

export {
  SELFCHECK_ARGS,
  SELFCHECK_CONTRACT,
  SELFCHECK_OUTPUT_LIMIT,
  SELFCHECK_PURPOSE,
  SELFCHECK_REASONS,
  SELFCHECK_STATES,
  SELFCHECK_TIMEOUT_MS,
};

/** 构造自检器。`run` 必须来自 `cli-runner`（唯一子进程通道），本模块不 import `child_process`。 */
export function createSelfCheck({ run, now = Date.now, timeoutMs = SELFCHECK_TIMEOUT_MS } = {}) {
  return createBaseSelfCheck({
    run,
    now,
    timeoutMs,
    includeState: true,
    runnerLabel: 'cli-runner',
  });
}

/**
 * 自检器缺省装配：用 `cli-runner`（唯一子进程通道）构造一个短超时执行器。
 * `env` 走 runner 的允许清单——自检不需要任何凭据，因此不额外注入 key。
 */
export function createSelfCheckRunner({ processEnv = null, timeoutMs = SELFCHECK_TIMEOUT_MS } = {}) {
  const runner = createCliRunner({
    timeoutMs: Number.isFinite(timeoutMs) ? timeoutMs : SELFCHECK_TIMEOUT_MS,
    ...(processEnv === null ? {} : { processEnv }),
  });
  return createSelfCheck({ run: runner.run, timeoutMs });
}

/** 脱敏描述：只有状态/原因/耗时/退出码与一行版本，无路径、无 stderr 细节。 */
export function describeSelfCheck(report) {
  return describeBaseSelfCheck(report, { includeState: true, includeContract: false });
}
