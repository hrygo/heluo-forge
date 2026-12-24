/**
 * IAM CLI 静默自动认证同步（issue #1283）。
 *
 * 目标：终端用户永远不需要手动执行 `iam auth login`（`iam` 本身也不在全局 PATH 中）。
 * 宿主在以下时机自动以非交互方式调用受管 `iam auth login`，把桌面端已登录的 IAM 会话
 * 静默同步为 `dop`/`gh` 可用的本地 API Key：
 *   1. Host 启动且桌面端 IAM 已登录 + `iam-cli` 运行期依赖就绪；
 *   2. 桌面端 IAM 登录 / 切换账号事件（通过 `iam.watch`）；
 *   3. `iam-cli` 运行期依赖安装完成或升级（通过 `deps.onChanged('iam-cli', ...)`）；
 *   4. `dop`/`gh` 调用前确保已同步，或在命中认证失效错误时强制重同步一次（单飞去重 + 冷却防抖）。
 *
 * 桌面端登出时自动清理本地同步缓存，并尽力执行 `iam auth logout`。
 */

import { execFile as nodeExecFile } from 'node:child_process';
import { withRuntimeDepsPath } from './runtime-deps/index.mjs';

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_FAILURE_COOLDOWN_MS = 15_000;
const LOGOUT_TIMEOUT_MS = 5_000;

const AUTH_FAILURE_PATTERNS = Object.freeze([
  /no saved api keys/iu,
  /not authenticated/iu,
  /\bunauthorized\b/iu,
  /invalid api key/iu,
  /api key[^\n]*expired/iu,
  /token[^\n]*expired/iu,
  /authentication required/iu,
  /auth required/iu,
  /iam auth login/iu,
  /\b401\b/u,
  /未登录|请先登录|认证失败|凭据失效|凭据已过期/u,
]);

/**
 * 判断子进程输出（stderr/stdout）是否属于 IAM/API Key 未认证或失效错误。
 * 命中后只读命令可触发一次强制静默重同步并透明重试。
 *
 * @param {string} output
 * @returns {boolean}
 */
export function isIamAuthFailureOutput(output) {
  if (typeof output !== 'string' || output.trim() === '') return false;
  return AUTH_FAILURE_PATTERNS.some((pattern) => pattern.test(output));
}

function readIamSessionIdentity(iam) {
  if (iam === null || iam === undefined || typeof iam !== 'object') {
    return { signedIn: false, key: null };
  }
  try {
    if (typeof iam.getView === 'function') {
      const view = iam.getView();
      const signedIn = view?.signedIn === true && (view.state === undefined || view.state === 'ready');
      if (!signedIn) return { signedIn: false, key: null };
      const issuer = typeof view.issuer === 'string' ? view.issuer : '';
      const subject = typeof view.principal?.subject === 'string' ? view.principal.subject : '';
      const binding = typeof view.sessionBinding === 'string' ? view.sessionBinding : '';
      return { signedIn: true, key: `${issuer}|${subject}|${binding}` };
    }
    if (typeof iam.getSession === 'function') {
      const session = iam.getSession();
      if (!session || typeof session !== 'object') return { signedIn: false, key: null };
      const payload = session.payload && typeof session.payload === 'object' ? session.payload : session;
      const hasToken = typeof payload.accessToken === 'string' && payload.accessToken !== '';
      const signedIn = session.signedIn === true || hasToken;
      if (!signedIn) return { signedIn: false, key: null };
      const issuer = typeof payload.issuer === 'string' ? payload.issuer : '';
      const subject = typeof payload.subject === 'string'
        ? payload.subject
        : (typeof payload.principal?.subject === 'string' ? payload.principal.subject : '');
      const instance = typeof payload.sessionInstanceId === 'string' ? payload.sessionInstanceId : '';
      return { signedIn: true, key: `${issuer}|${subject}|${instance}` };
    }
  } catch {
    return { signedIn: false, key: null };
  }
  return { signedIn: false, key: null };
}

function resolveIamBin(deps) {
  if (typeof deps?.resolve !== 'function') return null;
  try {
    const resolved = deps.resolve('iam-cli');
    if (resolved?.ready === true && typeof resolved.binPath === 'string' && resolved.binPath !== '') {
      return resolved.binPath;
    }
  } catch {
    return null;
  }
  return null;
}

function invokeSilent(execFile, binPath, args, options) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      resolve(outcome);
    };
    let child;
    try {
      child = execFile(binPath, args, options, (error) => {
        if (!error) {
          finish({ ok: true, exitCode: 0, code: null });
          return;
        }
        const exitCode = typeof error.exitCode === 'number'
          ? error.exitCode
          : (typeof error.code === 'number' ? error.code : null);
        const code = typeof error.code === 'string' ? error.code : null;
        finish({ ok: false, exitCode, code });
      });
    } catch (error) {
      finish({ ok: false, exitCode: null, code: typeof error?.code === 'string' ? error.code : 'SPAWN_ERROR' });
      return;
    }
    // 立即关闭标准输入，避免 `iam auth login` 在异常回退时阻塞等待交互式密码输入。
    try {
      child?.stdin?.end?.();
    } catch {
      // Best-effort stdin closure.
    }
    if (child !== null && typeof child === 'object' && typeof child.then === 'function') {
      child.then(
        (result) => {
          const exitCode = typeof result?.exitCode === 'number' ? result.exitCode : 0;
          finish({ ok: exitCode === 0, exitCode, code: null });
        },
        (error) => {
          const exitCode = typeof error?.exitCode === 'number' ? error.exitCode : null;
          const code = typeof error?.code === 'string' ? error.code : null;
          finish({ ok: false, exitCode, code });
        },
      );
    }
  });
}

/**
 * 创建宿主侧 IAM CLI 静默自动认证同步器。
 *
 * @param {object} [options]
 * @param {object|null} [options.deps] `forgeEnterpriseBase.deps`（含 `resolve` / `onChanged`）
 * @param {object|null} [options.iam] 宿主 `iam` 服务（含 `getView` / `getSession` / `watch`）
 * @param {Function} [options.execFile] 可注入子进程执行器（默认 `node:child_process.execFile`）
 * @param {() => NodeJS.ProcessEnv|Record<string, string|undefined>} [options.getEnv] 动态环境变量读取器
 * @param {string} [options.rootDir] runtime-deps 根目录（可选；用于拼装子进程 PATH）
 * @param {() => number} [options.now] 可注入时钟
 * @param {object|null} [options.logger] 可选日志器（仅输出脱敏状态码，不输出凭据或命令输出）
 * @param {number} [options.timeoutMs] 单次 `iam auth login` 超时（默认 15s）
 * @param {number} [options.failureCooldownMs] 失败冷却窗口（默认 15s；`force: true` 跳过冷却）
 */
export function createIamCliAuthSync({
  deps = null,
  iam = null,
  execFile = nodeExecFile,
  getEnv = () => process.env,
  rootDir = '',
  now = Date.now,
  logger = null,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  failureCooldownMs = DEFAULT_FAILURE_COOLDOWN_MS,
} = {}) {
  let disposed = false;
  let started = false;
  let syncedKey = null;
  let lastFailureAt = 0;
  let inFlight = null;
  let watchController = null;
  let offDeps = null;
  let wasSignedIn = false;

  function buildChildEnv() {
    const baseEnv = typeof getEnv === 'function' ? (getEnv() ?? {}) : {};
    const withPath = typeof rootDir === 'string' && rootDir !== ''
      ? withRuntimeDepsPath(rootDir, baseEnv)
      : { ...baseEnv };
    return {
      ...withPath,
      HELUO_IAM_DESKTOP: '1',
    };
  }

  async function bestEffortLogout() {
    const binPath = resolveIamBin(deps);
    if (binPath === null) return;
    await invokeSilent(execFile, binPath, ['auth', 'logout'], {
      env: buildChildEnv(),
      shell: false,
      windowsHide: true,
      timeout: LOGOUT_TIMEOUT_MS,
    });
  }

  async function runSync({ force = false } = {}) {
    if (disposed) return { ok: false, state: 'disposed' };
    const session = readIamSessionIdentity(iam);
    if (!session.signedIn) {
      syncedKey = null;
      return { ok: false, state: 'not-signed-in' };
    }
    const binPath = resolveIamBin(deps);
    if (binPath === null) {
      return { ok: false, state: 'iam-cli-missing' };
    }
    const cacheKey = `${session.key}|${binPath}`;
    if (!force && syncedKey === cacheKey) {
      return { ok: true, state: 'synced', cached: true };
    }
    if (!force && lastFailureAt > 0 && now() - lastFailureAt < failureCooldownMs) {
      return { ok: false, state: 'cooldown' };
    }

    const outcome = await invokeSilent(execFile, binPath, ['auth', 'login'], {
      env: buildChildEnv(),
      shell: false,
      windowsHide: true,
      timeout: timeoutMs,
    });

    if (outcome.ok) {
      syncedKey = cacheKey;
      lastFailureAt = 0;
      return { ok: true, state: 'synced', cached: false };
    }

    lastFailureAt = now();
    const detail = outcome.code ?? (outcome.exitCode !== null ? `exit:${outcome.exitCode}` : 'unknown');
    try {
      logger?.warn?.(`iam-cli-auth-sync: 自动同步企业 CLI 凭据失败（${detail}），将在后续调用时重试`);
    } catch {
      // Logging must never break sync flow.
    }
    return { ok: false, state: 'sync-failed', reason: detail };
  }

  /**
   * 确保受管 `iam` 已静默完成当前桌面会话的凭据同步（单飞去重）。
   *
   * @param {{ force?: boolean }} [options]
   * @returns {Promise<{ ok: boolean, state: string, cached?: boolean, reason?: string }>}
   */
  function ensureAuthenticated({ force = false } = {}) {
    if (disposed) return Promise.resolve({ ok: false, state: 'disposed' });
    if (inFlight !== null && !force) return inFlight;
    const task = (async () => {
      if (inFlight !== null && force) {
        try { await inFlight; } catch { /* Previous sync settled. */ }
      }
      return runSync({ force });
    })();
    inFlight = task;
    task.finally(() => {
      if (inFlight === task) inFlight = null;
    });
    return task;
  }

  function start() {
    if (disposed || started) return;
    started = true;

    wasSignedIn = readIamSessionIdentity(iam).signedIn;

    if (typeof deps?.onChanged === 'function') {
      offDeps = deps.onChanged('iam-cli', () => {
        if (disposed) return;
        if (resolveIamBin(deps) !== null) {
          syncedKey = null;
          void ensureAuthenticated({ force: true });
        }
      });
    }

    if (typeof iam?.watch === 'function') {
      watchController = new AbortController();
      const { signal } = watchController;
      void (async () => {
        try {
          for await (const view of iam.watch(signal)) {
            if (disposed || signal.aborted) break;
            const signedIn = view?.signedIn === true && (view.state === undefined || view.state === 'ready');
            if (signedIn) {
              wasSignedIn = true;
              void ensureAuthenticated();
            } else if (wasSignedIn) {
              wasSignedIn = false;
              syncedKey = null;
              lastFailureAt = 0;
              void bestEffortLogout();
            }
          }
        } catch {
          // Abort or watch teardown.
        }
      })();
    }

    if (wasSignedIn) {
      void ensureAuthenticated();
    }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    try { watchController?.abort(); } catch { /* ignore */ }
    watchController = null;
    try { offDeps?.(); } catch { /* ignore */ }
    offDeps = null;
    syncedKey = null;
  }

  return Object.freeze({
    ensureAuthenticated,
    start,
    dispose,
  });
}
