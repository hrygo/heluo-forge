/**
 * `@heluo/forge-plugin-gitee` 入口启动自检薄适配层（复用 `@heluo/forge-enterprise-bundle/cli-selfcheck`）。
 *
 * 三条边界由底座自检内核与本包唯一子进程通道共同守住：
 *   1. 固定 argv 只跑 `--version`；
 *   2. 默认装配只经 `gitee-cli`（`shell: false`、8s 短超时）；
 *   3. 不进装配期，只在保存配置或页面显式请求时执行。
 */
import {
  SELFCHECK_ARGS,
  SELFCHECK_CONTRACT,
  SELFCHECK_OUTPUT_LIMIT,
  SELFCHECK_REASONS,
  SELFCHECK_TIMEOUT_MS,
  createSelfCheck as createBaseSelfCheck,
  describeSelfCheck as describeBaseSelfCheck,
} from '@heluo/forge-enterprise-bundle/cli-selfcheck';
import { createGiteeRunner } from './gitee-cli.mjs';

export {
  SELFCHECK_ARGS,
  SELFCHECK_CONTRACT,
  SELFCHECK_OUTPUT_LIMIT,
  SELFCHECK_REASONS,
  SELFCHECK_TIMEOUT_MS,
};

/** 构造自检器。`run` 必须来自 `gitee-cli` 的唯一子进程通道，本模块不 import `child_process`。 */
export function createSelfCheck({ run, now = Date.now, timeoutMs = SELFCHECK_TIMEOUT_MS } = {}) {
  return createBaseSelfCheck({
    run,
    now,
    timeoutMs,
    includeState: false,
    runnerLabel: 'gitee-cli',
  });
}

/** 脱敏描述：只有契约版本/原因/耗时/退出码与一行版本，无路径、无 stderr 细节。 */
export function describeSelfCheck(report) {
  return describeBaseSelfCheck(report, { includeState: false, includeContract: true });
}

/** 默认装配：用 gitee-cli 的 runner（与工具调用同一出口与环境装配）。 */
export function createSelfCheckRunner({ processEnv = null, timeoutMs = SELFCHECK_TIMEOUT_MS } = {}) {
  const runner = createGiteeRunner({
    timeoutMs: Number.isFinite(timeoutMs) ? timeoutMs : SELFCHECK_TIMEOUT_MS,
    ...(processEnv === null ? {} : { env: processEnv }),
  });
  return createSelfCheck({ run: runner.run, timeoutMs });
}
