/**
 * 研发 CLI 静默自动认证同步。
 *
 * 宿主在以下时机以非交互方式调用受管 `dop auth login` / `gh auth login`，
 * 让桌面端已登录的 IAM 会话被各自 CLI 识别：
 *   1. Host 启动且桌面端 IAM 已登录，对应 CLI 运行期依赖已就绪；
 *   2. 桌面端 IAM 登录 / 切换账号事件（通过 `iam.watch`）；
 *   3. `devops-cli` / `gitee-cli` 运行期依赖安装完成或升级
 *      （通过 `deps.onChanged(...)`）；
 *   4. 显式调用 `ensureAuthenticated`（单飞去重 + 冷却防抖）。
 *
 * 桌面端登出时清理本地同步缓存，并尽力执行 `dop auth logout` / `gh auth logout`。
 * 业务调用前的授权判定与自动登录仍由 devops / gitee 插件各自的 runner 负责。
 */

import { execFile as nodeExecFile } from 'node:child_process';
import { withRuntimeDepsPath } from './runtime-deps/index.mjs';

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_FAILURE_COOLDOWN_MS = 15_000;
const LOGOUT_TIMEOUT_MS = 5_000;

export const CLI_AUTH_SYNC_TARGETS = Object.freeze([
  Object.freeze({
    id: 'dop',
    depId: 'devops-cli',
    loginArgs: Object.freeze(['auth', 'login']),
    logoutArgs: Object.freeze(['auth', 'logout']),
  }),
  Object.freeze({
    id: 'gh',
    depId: 'gitee-cli',
    loginArgs: Object.freeze(['auth', 'login']),
    logoutArgs: Object.freeze(['auth', 'logout']),
  }),
]);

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

function resolveCliBin(deps, depId) {
  if (typeof deps?.resolve !== 'function') return null;
  try {
    const resolved = deps.resolve(depId);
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
    // 立即关闭标准输入，避免 `auth login` 在异常回退时阻塞等待交互式输入。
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
 * 创建宿主侧研发 CLI 静默自动认证同步器。
 *
 * @param {object} [options]
 * @param {object|null} [options.deps] `forgeEnterpriseBase.deps`（含 `resolve` / `onChanged`）
 * @param {object|null} [options.iam] 宿主 `iam` 服务（含 `getView` / `getSession` / `watch`）
 * @param {Function} [options.execFile] 可注入子进程执行器（默认 `node:child_process.execFile`）
 * @param {() => NodeJS.ProcessEnv|Record<string, string|undefined>} [options.getEnv] 动态环境变量读取器
 * @param {string} [options.rootDir] runtime-deps 根目录（可选；用于拼装子进程 PATH）
 * @param {() => number} [options.now] 可注入时钟
 * @param {object|null} [options.logger] 可选日志器（仅输出脱敏状态码，不输出凭据或命令输出）
 * @param {number} [options.timeoutMs] 单次 `auth login` 超时（默认 15s）
 * @param {number} [options.failureCooldownMs] 失败冷却窗口（默认 15s；`force: true` 跳过冷却）
 */
export function createCliAuthSync({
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
  const syncedTargets = new Set();
  const lastFailureByTarget = new Map();
  let lastSessionKey = null;
  let inFlight = null;
  let resyncQueued = false;
  let watchController = null;
  const offDeps = [];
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

  function resolvedTargets() {
    const targets = [];
    for (const target of CLI_AUTH_SYNC_TARGETS) {
      const binPath = resolveCliBin(deps, target.depId);
      if (binPath !== null) targets.push({ target, binPath });
    }
    return targets;
  }

  async function bestEffortLogout() {
    for (const { target, binPath } of resolvedTargets()) {
      await invokeSilent(execFile, binPath, target.logoutArgs, {
        env: buildChildEnv(),
        shell: false,
        windowsHide: true,
        timeout: LOGOUT_TIMEOUT_MS,
      });
    }
  }

  async function runSync({ force = false } = {}) {
    if (disposed) return { ok: false, state: 'disposed' };
    const session = readIamSessionIdentity(iam);
    if (!session.signedIn) {
      syncedTargets.clear();
      lastFailureByTarget.clear();
      lastSessionKey = null;
      return { ok: false, state: 'not-signed-in' };
    }
    if (session.key !== lastSessionKey) {
      syncedTargets.clear();
      lastFailureByTarget.clear();
      lastSessionKey = session.key;
    }
    const targets = resolvedTargets();
    if (targets.length === 0) {
      return { ok: false, state: 'cli-missing' };
    }
    const plans = targets.map(({ target, binPath }) => ({
      target,
      binPath,
      cacheKey: `${session.key}|${target.id}:${binPath}`,
    }));
    const pending = plans.filter((plan) => force || !syncedTargets.has(plan.cacheKey));
    if (pending.length === 0) {
      return { ok: true, state: 'synced', cached: true };
    }
    const currentTime = now();
    const runnable = force
      ? pending
      : pending.filter((plan) => {
        const failedAt = lastFailureByTarget.get(plan.target.id) ?? 0;
        return !(failedAt > 0 && currentTime - failedAt < failureCooldownMs);
      });
    if (runnable.length === 0) {
      return { ok: false, state: 'cooldown' };
    }

    const failures = [];
    for (const { target, binPath, cacheKey } of runnable) {
      const outcome = await invokeSilent(execFile, binPath, target.loginArgs, {
        env: buildChildEnv(),
        shell: false,
        windowsHide: true,
        timeout: timeoutMs,
      });
      if (outcome.ok) {
        syncedTargets.add(cacheKey);
        lastFailureByTarget.delete(target.id);
      } else {
        lastFailureByTarget.set(target.id, now());
        failures.push({
          id: target.id,
          detail: outcome.code ?? (outcome.exitCode !== null ? `exit:${outcome.exitCode}` : 'unknown'),
        });
      }
    }

    if (failures.length === 0) {
      if (runnable.length < pending.length) {
        return { ok: false, state: 'cooldown' };
      }
      return { ok: true, state: 'synced', cached: false };
    }

    const detail = failures[0].detail;
    const failureSummary = failures.map((item) => `${item.id}:${item.detail}`).join(', ');
    try {
      logger?.warn?.(`cli-auth-sync: 自动同步研发 CLI 授权失败（${failureSummary}），将在后续调用时重试`);
    } catch {
      // Logging must never break sync flow.
    }
    return { ok: false, state: 'sync-failed', reason: detail };
  }

  /**
   * 确保受管 `dop` / `gh` 已静默完成当前桌面会话的授权（单飞去重）。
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
      if (inFlight === task) {
        inFlight = null;
        if (resyncQueued && !disposed) {
          resyncQueued = false;
          void ensureAuthenticated();
        }
      }
    });
    return task;
  }

  /** 事件驱动的触发入口：若当前已有同步在飞，标记待补跑避免漏同步新依赖或新会话。 */
  function triggerSync() {
    if (disposed) return;
    if (inFlight !== null) {
      resyncQueued = true;
      return;
    }
    void ensureAuthenticated();
  }

  function start() {
    if (disposed || started) return;
    started = true;

    wasSignedIn = readIamSessionIdentity(iam).signedIn;

    if (typeof deps?.onChanged === 'function') {
      for (const target of CLI_AUTH_SYNC_TARGETS) {
        const off = deps.onChanged(target.depId, () => {
          if (disposed) return;
          if (resolveCliBin(deps, target.depId) !== null) {
            for (const key of [...syncedTargets]) {
              if (key.includes(`|${target.id}:`)) syncedTargets.delete(key);
            }
            lastFailureByTarget.delete(target.id);
            triggerSync();
          }
        });
        if (typeof off === 'function') offDeps.push(off);
      }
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
              triggerSync();
            } else if (wasSignedIn) {
              wasSignedIn = false;
              resyncQueued = false;
              lastSessionKey = null;
              syncedTargets.clear();
              lastFailureByTarget.clear();
              void bestEffortLogout();
            }
          }
        } catch {
          // Abort or watch teardown.
        }
      })();
    }

    if (wasSignedIn) {
      triggerSync();
    }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    resyncQueued = false;
    try { watchController?.abort(); } catch { /* ignore */ }
    watchController = null;
    for (const off of offDeps) {
      try { off?.(); } catch { /* ignore */ }
    }
    offDeps.length = 0;
    syncedTargets.clear();
    lastFailureByTarget.clear();
    lastSessionKey = null;
  }

  return Object.freeze({
    ensureAuthenticated,
    start,
    dispose,
  });
}
