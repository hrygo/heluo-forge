/**
 * 唯一子进程出口（T1，§5.5）。
 *
 * 整个 `@heluo/forge-plugin-devops` 里，只有这里委托 `@heluo/forge-enterprise-bundle/cli-runner`
 * 碰进程。三条纪律由共享内核与本薄适配层共同守住：
 *   1. **只有 `execFile`**：程序名与参数分开传，`shell: false`，无拼串通道，无同步 exec。
 *   2. **只有 `{bin, args, purpose}` 一种入参**：多余字段直接抛 `TypeError` 拒绝。
 *   3. **有界且先脱敏后截断**：`timeout` 到点杀进程，`maxBuffer` 限制单流字节数；出口经共享
 *      `sealOutput` 先脱敏再截断，截断与超时均显式可见。
 *
 * 出厂契约：
 *   createCliRunner({ execFile, env, processEnv, resolveChildEnv, timeoutMs, maxOutputBytes }) -> { run(args, assertCurrent) }
 *   run({ bin, args, purpose })
 *     -> Promise<{ exitCode: number | null, stdout: string, stderr: string,
 *                  durationMs: number, timedOut: boolean, truncated: boolean }>
 */

import { execFile as nodeExecFile } from 'node:child_process';
import {
  DEFAULT_MAX_OUTPUT_BYTES,
  INVOCATION_KEYS,
  collectCredentialValues,
  collectErrorCredentialValues,
  executeControlledCli,
  extendEnvAllowlist,
  normalizeEnvOverrides,
  normalizeInvocation,
  pickAllowlistedEnv as pickKernelAllowlistedEnv,
  scrubSecrets,
} from '@heluo/forge-enterprise-bundle/cli-runner';

import { DEVOPS_CREDENTIAL_DESCRIPTOR } from './credential-descriptor.mjs';
import { DEFAULT_TIMEOUT_MS } from './runtime-config.mjs';

export { DEFAULT_MAX_OUTPUT_BYTES, INVOCATION_KEYS, scrubSecrets };

/**
 * 子进程环境变量白名单（CORP-DSH-DESIGN-018 §5 / ADR-0011）。
 * 复用底座 `BASE_ENV_ALLOWLIST`（系统变量、企业代理/CA、桌面端 IAM 桥接变量），
 * 仅追加 DevOps 自身凭证键 `DEVOPS_API_KEY`。
 */
export const ENV_ALLOWLIST = extendEnvAllowlist(['DEVOPS_API_KEY']);

/**
 * 凭据变量名（issue #747）：直接取凭证描述符声明的 `allowlistedEnvNames`，避免两处声明漂移。
 */
const CREDENTIAL_ENV_NAMES = DEVOPS_CREDENTIAL_DESCRIPTOR.allowlistedEnvNames;

export function pickAllowlistedEnv(sourceEnv = process.env, allowlist = ENV_ALLOWLIST) {
  return pickKernelAllowlistedEnv(sourceEnv, allowlist);
}

function assertOptions({ execFile, timeoutMs, maxOutputBytes, resolveChildEnv }) {
  if (typeof execFile !== 'function') {
    throw new TypeError('createCliRunner 需要可注入的 execFile（唯一子进程出口）');
  }
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
    throw new TypeError(`timeoutMs 必须是正整数，收到 ${String(timeoutMs)}`);
  }
  if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes <= 0) {
    throw new TypeError(`maxOutputBytes 必须是正整数，收到 ${String(maxOutputBytes)}`);
  }
  if (resolveChildEnv !== undefined && resolveChildEnv !== null && typeof resolveChildEnv !== 'function') {
    throw new TypeError('resolveChildEnv 必须是函数或未提供');
  }
}

/**
 * 装配一个 runner。
 *
 * @param {object} [options]
 * @param {Function} [options.execFile] 注入点；默认 `node:child_process.execFile`
 * @param {Record<string, string | undefined>} [options.env] 子进程环境覆盖项
 * @param {Record<string, string | undefined>} [options.processEnv] 宿主进程环境（默认 `process.env`），按 `ENV_ALLOWLIST` 过滤
 * @param {Function} [options.resolveChildEnv] 可选的按次环境解析钩子（返回 `{ ok: false }` 时 fail closed 且零 spawn）
 * @param {number} [options.timeoutMs] 单次调用上限
 * @param {number} [options.maxOutputBytes] 单流输出上限
 */
export function createCliRunner({
  execFile = nodeExecFile,
  env,
  processEnv = process.env,
  resolveChildEnv = null,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES,
} = {}) {
  assertOptions({ execFile, timeoutMs, maxOutputBytes, resolveChildEnv });
  // 显式 `env` 是调用方（装配层/测试夹具）的刻意覆盖，不再过白名单；托管凭据在 `resolveChildEnv` 阶段覆盖合并。
  const staticOverrides = normalizeEnvOverrides(env);

  /**
   * @param {{bin: string, args?: string[], purpose?: string}} invocation
   * @param {() => void} [assertCurrent] Host-only synchronous check; throws when admission is no longer valid.
   */
  async function run(invocation, assertCurrent) {
    const { bin, args } = normalizeInvocation(invocation);
    const pickedEnv = pickAllowlistedEnv(processEnv);
    const childEnv = { ...pickedEnv, ...staticOverrides };
    // 三个来源（白名单环境、静态覆盖、按次解析）在被覆盖前各收一份，出口统一脱敏。
    const credentialValues = collectCredentialValues(CREDENTIAL_ENV_NAMES, pickedEnv, staticOverrides);

    if (typeof resolveChildEnv === 'function') {
      assertCurrent?.();
      let resolved;
      try {
        resolved = await resolveChildEnv();
      } catch (err) {
        const rawMessage = typeof err?.message === 'string' && err.message.length > 0 ? err.message : 'CREDENTIAL_UNAVAILABLE';
        const failureTokens = [...credentialValues, ...collectErrorCredentialValues(err, CREDENTIAL_ENV_NAMES)];
        return {
          exitCode: null,
          stdout: '',
          stderr: scrubSecrets(rawMessage, failureTokens),
          durationMs: 0,
          timedOut: false,
          truncated: false,
        };
      }
      if (resolved !== null && typeof resolved === 'object' && resolved.ok === false) {
        const reason = typeof resolved.message === 'string' && resolved.message.length > 0
          ? resolved.message
          : typeof resolved.code === 'string' && resolved.code.length > 0
            ? resolved.code
            : 'CREDENTIAL_UNAVAILABLE';
        const failureTokens = [...credentialValues, ...collectCredentialValues(CREDENTIAL_ENV_NAMES, resolved)];
        return {
          exitCode: null,
          stdout: '',
          stderr: scrubSecrets(reason, failureTokens),
          durationMs: 0,
          timedOut: false,
          truncated: false,
        };
      }
      if (resolved !== null && typeof resolved === 'object') {
        credentialValues.push(...collectCredentialValues(CREDENTIAL_ENV_NAMES, resolved));
        Object.assign(childEnv, pickAllowlistedEnv(resolved));
      }
    }

    assertCurrent?.();
    return executeControlledCli({
      execFile,
      bin,
      args,
      env: childEnv,
      timeoutMs,
      maxOutputBytes,
      tokens: credentialValues,
      includeRedaction: false,
    });
  }

  return Object.freeze({ run });
}
