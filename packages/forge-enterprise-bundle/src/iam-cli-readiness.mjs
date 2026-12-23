/**
 * IAM CLI（`@cli-tools/iam`）就绪状态（issue #1203，适配 #1229 runtime-deps 托管架构）。
 *
 * 入口解析优先级：
 * 1. `forgeEnterpriseBase.deps.resolve('iam-cli')`（`<DSH_HOME>/runtime-deps/` 统一托管）；
 * 2. 兼容历史 profile 根的 `.heluo-cli-toolchain.json`（只读兜底，不再依赖安装器写盘）；
 * 3. 有界入口发现（`<DSH_HOME>/runtime-deps/bin` → `PATH` → `<profile>/node_modules/.bin`），
 *    用 `--version` 输出里的企业标记确认归属。
 *
 * 认证状态每次按需执行 `iam auth status --json` 实时探测，不把历史结论当成长期事实，也不依赖
 * 重启宿主。只读：不写盘、不读取凭据内容、不记录用户名或令牌。认证判定：退出码 0、
 * `credentials` 至少两条且每条 `status === "logged"`。`--version` 成功不等于已登录。
 */
import { execFile as nodeExecFile } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { delimiter, join } from 'node:path';

export const IAM_CLI_PACKAGE = '@cli-tools/iam';
export const CLI_TOOLCHAIN_RECORD_FILE = '.heluo-cli-toolchain.json';
export const IAM_AUTH_MIN_CREDENTIALS = 2;
export const IAM_AUTH_PROBE_TIMEOUT_MS = 10_000;

/** 回退发现的版本探测与候选上限：有界，避免设置页一次 GET 拉起过多子进程。 */
const VERSION_PROBE_TIMEOUT_MS = 2_000;
const MAX_FALLBACK_CANDIDATES = 4;
const IAM_CLI_MARKERS = ['@cli-tools/iam', 'iam-cli'];

/** 就绪状态词表：页面、API 与运行期门禁共用同一组字符串。 */
export const IAM_CLI_STATES = Object.freeze({
  AVAILABLE: 'available',
  MISSING: 'missing',
  UNVERIFIED: 'unverified',
  VERSION_UNKNOWN: 'version-unknown',
  NOT_AUTHENTICATED: 'not-authenticated',
  INVALID_OUTPUT: 'invalid-output',
  PROBE_FAILED: 'probe-failed',
  PROBE_TIMEOUT: 'probe-timeout',
});

/** 各状态的修复提示；`available` 没有提示。文案不包含本机路径或凭据内容。 */
const FIX_HINTS = Object.freeze({
  missing: '未检测到 @cli-tools/iam；请在「设置 → 企业研发工具」等待或重新检测运行期依赖，或确认本机已安装 @cli-tools/iam。',
  unverified: 'IAM CLI 入口身份未确认或不可启动；请检查受管运行期依赖或修复本机 PATH 中的 iam 入口。',
  'version-unknown': '无法识别 IAM CLI 版本；请更新受管运行期依赖中的 @cli-tools/iam 后重试。',
  'not-authenticated': 'IAM CLI 尚未完成登录；请执行 iam auth login（DOP 与 Gitee 各一条凭据）。',
  'invalid-output': 'IAM CLI 认证状态输出无法识别；请确认 IAM CLI 版本后重试。',
  'probe-failed': 'IAM CLI 认证状态探测失败；请稍后重试或检查 IAM CLI 入口。',
  'probe-timeout': 'IAM CLI 认证状态探测超时；请稍后重试。',
});

/** 探测自身异常时的 fail-closed 结果，供 HTTP 层合并，避免无 `iamCli` 时前端退回「已就绪」。 */
export function iamCliFailure(fix = FIX_HINTS['probe-failed']) {
  return Object.freeze({
    packageName: IAM_CLI_PACKAGE,
    state: IAM_CLI_STATES.PROBE_FAILED,
    ready: false,
    entry: null,
    source: null,
    version: null,
    identity: null,
    auth: null,
    fix,
    checkedAt: new Date().toISOString(),
  });
}

/** 读取工具链记录；文件缺失、损坏或形状不对都返回 null。 */
export function readCliToolchainRecord(profileDir) {
  if (typeof profileDir !== 'string' || profileDir === '') return null;
  try {
    const parsed = JSON.parse(readFileSync(join(profileDir, CLI_TOOLCHAIN_RECORD_FILE), 'utf8'));
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** 与 gitee-cli 同口径的超时判定：ETIMEDOUT、killed+signal，或显式 timedOut 标记。 */
function isTimedOut(error) {
  if (error === null || error === undefined) return false;
  if (error.timedOut === true) return true;
  if (error.code === 'ETIMEDOUT') return true;
  const killedBySignal = error.killed === true || error.signal === 'SIGTERM' || error.signal === 'SIGKILL';
  const noExitCode = error.code === null || error.code === undefined;
  return killedBySignal && noExitCode;
}

/** 默认探测执行器：只跑绝对入口、不经 shell，Windows 不闪窗，超时只报告而不抛出。 */
function defaultExec(entry, args, { env, timeout }) {
  return new Promise((resolve) => {
    nodeExecFile(entry, args, { env, timeout, shell: false, windowsHide: true, encoding: 'utf8', maxBuffer: 1_048_576 }, (error, stdout, stderr) => {
      if (error === null) {
        resolve({ code: 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), timedOut: false });
        return;
      }
      resolve({
        code: typeof error?.code === 'number' ? error.code : 1,
        stdout: String(stdout ?? ''),
        stderr: String(stderr ?? ''),
        timedOut: isTimedOut(error),
        ...(typeof error?.code === 'string' ? { errorCode: error.code } : {}),
      });
    });
  });
}

/**
 * 对 IAM CLI 执行一次 `iam auth status --json`。
 *
 * @param {string|null} entry 可启动入口
 * @param {{env?: object, exec?: Function, timeoutMs?: number}} [options]
 * @returns {Promise<{state: string, credentials: number, code?: string|number}>}
 */
export async function probeIamCliAuth(entry, { env = process.env, exec = defaultExec, timeoutMs = IAM_AUTH_PROBE_TIMEOUT_MS } = {}) {
  if (typeof entry !== 'string' || entry === '') return { state: IAM_CLI_STATES.MISSING, credentials: 0 };
  let result;
  try {
    result = await exec(entry, ['auth', 'status', '--json'], { env, timeout: timeoutMs, shell: false, windowsHide: true });
  } catch (error) {
    if (error?.code === 'ENOENT') return { state: IAM_CLI_STATES.MISSING, credentials: 0 };
    if (isTimedOut(error)) return { state: IAM_CLI_STATES.PROBE_TIMEOUT, credentials: 0 };
    return { state: IAM_CLI_STATES.PROBE_FAILED, credentials: 0, code: typeof error?.code === 'string' ? error.code : 'SPAWN_FAILED' };
  }
  if (result?.timedOut === true) return { state: IAM_CLI_STATES.PROBE_TIMEOUT, credentials: 0 };
  if (result?.code !== 0) {
    if (result?.errorCode === 'ENOENT') return { state: IAM_CLI_STATES.MISSING, credentials: 0 };
    return { state: IAM_CLI_STATES.PROBE_FAILED, credentials: 0, code: typeof result?.code === 'number' ? result.code : 1 };
  }
  let parsed;
  try {
    parsed = JSON.parse(String(result?.stdout ?? '').trim());
  } catch {
    return { state: IAM_CLI_STATES.INVALID_OUTPUT, credentials: 0 };
  }
  if (parsed === null || typeof parsed !== 'object' || !Array.isArray(parsed.credentials)) {
    return { state: IAM_CLI_STATES.INVALID_OUTPUT, credentials: 0 };
  }
  const credentials = parsed.credentials;
  const authenticated = credentials.length >= IAM_AUTH_MIN_CREDENTIALS
    && credentials.every((item) => item !== null && typeof item === 'object' && item.status === 'logged');
  return { state: authenticated ? 'authenticated' : IAM_CLI_STATES.NOT_AUTHENTICATED, credentials: credentials.length };
}

/** 从 `--version` 输出里取第一个 SemVer；输出没有版本时返回 null。 */
function versionFromText(text) {
  const match = /\bv?(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)\b/u.exec(String(text ?? ''));
  return match === null ? null : match[1];
}

async function probeIamVersion(exec, entry, env) {
  try {
    const result = await exec(entry, ['--version'], { env, timeout: VERSION_PROBE_TIMEOUT_MS, shell: false, windowsHide: true });
    if (result?.timedOut === true) return { ok: false };
    if (result?.code !== 0) return { ok: false };
    const output = String(result?.stdout ?? '').trim();
    return {
      ok: true,
      version: versionFromText(output),
      verified: IAM_CLI_MARKERS.some((marker) => output.includes(marker)),
    };
  } catch {
    return { ok: false };
  }
}

function isExistingFile(path) {
  try {
    const stat = statSync(path);
    return stat.isFile() || stat.isSymbolicLink();
  } catch {
    return false;
  }
}

/** 有界的入口候选：runtime-deps 导出目录优先，其次 PATH，最后历史 profile `.bin`；最多 MAX_FALLBACK_CANDIDATES 个。 */
function candidateEntries(profileDir, env) {
  const names = process.platform === 'win32' ? ['iam.exe', 'iam.cmd', 'iam.ps1', 'iam.bat', 'iam'] : ['iam'];
  const seen = new Set();
  const candidates = [];
  const add = (entry, source) => {
    if (seen.has(entry) || candidates.length >= MAX_FALLBACK_CANDIDATES) return;
    if (!isExistingFile(entry)) return;
    seen.add(entry);
    candidates.push({ entry, source });
  };
  const dshHome = typeof env?.DSH_HOME === 'string' ? env.DSH_HOME.trim() : '';
  if (dshHome !== '') {
    const managedBinDir = join(dshHome, 'runtime-deps', 'bin');
    for (const name of names) add(join(managedBinDir, name), 'runtime-deps');
  }
  const pathValue = typeof env?.PATH === 'string' ? env.PATH : (typeof env?.Path === 'string' ? env.Path : '');
  for (const dir of pathValue.split(delimiter)) {
    if (typeof dir !== 'string' || dir === '') continue;
    for (const name of names) add(join(dir, name), 'path');
  }
  if (typeof profileDir === 'string' && profileDir !== '') {
    for (const name of names) add(join(profileDir, 'node_modules', '.bin', name), 'profile');
  }
  return candidates;
}

async function discoverIamCli({ profileDir, env, exec }) {
  let unverified = null;
  for (const candidate of candidateEntries(profileDir, env)) {
    const probe = await probeIamVersion(exec, candidate.entry, env);
    if (probe.ok !== true) continue;
    if (probe.verified === true) {
      return {
        found: { entry: candidate.entry, source: candidate.source, version: probe.version ?? null, identity: 'verified' },
        unverified,
      };
    }
    if (unverified === null) {
      unverified = { entry: candidate.entry, source: candidate.source, version: probe.version ?? null, identity: 'foreign' };
    }
  }
  return { found: null, unverified };
}

function finish(base, state, now) {
  let checkedAt;
  try {
    checkedAt = new Date(now()).toISOString();
  } catch {
    checkedAt = new Date(0).toISOString();
  }
  return Object.freeze({
    ...base,
    state,
    ready: state === IAM_CLI_STATES.AVAILABLE,
    fix: FIX_HINTS[state] ?? null,
    checkedAt,
  });
}

/** 从企业底座运行期依赖管理器（forgeEnterpriseBase.deps）解析 iam-cli 托管入口。 */
function resolveManagedIamCli(runtimeDeps, base) {
  if (typeof runtimeDeps?.resolve !== 'function') return null;
  let resolved;
  try {
    resolved = runtimeDeps.resolve('iam-cli');
  } catch {
    return null;
  }
  if (resolved?.ready !== true || typeof resolved.binPath !== 'string' || resolved.binPath === '') return null;
  return {
    ...base,
    entry: resolved.binPath,
    source: typeof resolved.source === 'string' && resolved.source !== '' ? resolved.source : 'runtime-deps',
    version: typeof resolved.version === 'string' && resolved.version !== '' ? resolved.version : null,
    identity: 'verified',
  };
}

async function runIamCliReadiness({
  runtimeDeps = null,
  profileDir = null,
  env = process.env,
  exec,
  timeoutMs,
  now = () => new Date(),
} = {}) {
  const base = { packageName: IAM_CLI_PACKAGE, entry: null, source: null, version: null, identity: null, auth: null };
  const execFn = exec ?? defaultExec;
  const managedEntry = resolveManagedIamCli(runtimeDeps, base);
  const record = managedEntry === null ? readCliToolchainRecord(profileDir) : null;
  const pkg = record?.packages?.[IAM_CLI_PACKAGE];
  const recordEntry = pkg !== null && pkg !== undefined && typeof pkg === 'object' && typeof pkg.entry === 'string' && pkg.entry !== ''
    ? {
        ...base,
        entry: pkg.entry,
        source: typeof pkg.source === 'string' ? pkg.source : null,
        version: typeof pkg.version === 'string' && pkg.version !== '' ? pkg.version : null,
        identity: typeof pkg.identity === 'string' ? pkg.identity : null,
      }
    : null;

  let candidate = managedEntry ?? recordEntry;
  let usable = managedEntry !== null || (recordEntry !== null
    && recordEntry.identity !== 'foreign'
    && recordEntry.version !== null
    && pkg.ready === true);
  let discovered = false;

  if (!usable) {
    const fallback = await discoverIamCli({ profileDir, env, exec: execFn });
    discovered = true;
    if (fallback.found !== null) {
      candidate = { ...base, ...fallback.found };
      usable = true;
    } else if (recordEntry !== null) {
      if (recordEntry.identity === 'foreign' || pkg.ready !== true) return finish(recordEntry, IAM_CLI_STATES.UNVERIFIED, now);
      return finish(recordEntry, IAM_CLI_STATES.VERSION_UNKNOWN, now);
    } else if (fallback.unverified !== null) {
      return finish({ ...base, ...fallback.unverified }, IAM_CLI_STATES.UNVERIFIED, now);
    } else {
      return finish(base, IAM_CLI_STATES.MISSING, now);
    }
  }

  let auth = await probeIamCliAuth(candidate.entry, {
    env,
    ...(exec === undefined ? {} : { exec }),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
  if (auth.state === 'missing' && !discovered) {
    const fallback = await discoverIamCli({ profileDir, env, exec: execFn });
    if (fallback.found !== null) {
      candidate = { ...base, ...fallback.found };
      auth = await probeIamCliAuth(candidate.entry, {
        env,
        ...(exec === undefined ? {} : { exec }),
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
      });
    } else if (fallback.unverified !== null) {
      return finish({ ...base, ...fallback.unverified }, IAM_CLI_STATES.UNVERIFIED, now);
    } else {
      return finish(candidate, IAM_CLI_STATES.MISSING, now);
    }
  }
  if (auth.state === 'missing') return finish(candidate, IAM_CLI_STATES.MISSING, now);
  const state = auth.state === 'authenticated' ? IAM_CLI_STATES.AVAILABLE : auth.state;
  return finish({ ...candidate, auth }, state, now);
}

const IN_FLIGHT = new Map();
const OBJECT_IDS = new WeakMap();
let nextObjectId = 1;
function objectIdOf(value) {
  if (value === null || typeof value !== 'object') return 0;
  let id = OBJECT_IDS.get(value);
  if (id === undefined) {
    id = nextObjectId;
    nextObjectId += 1;
    OBJECT_IDS.set(value, id);
  }
  return id;
}

/**
 * 当前 IAM CLI 就绪状态：先读工具链记录判安装面，再对认证状态做一次运行期探测。
 * 同 profile / 同执行器的并发调用共享一次进行中的探测（single-flight），结果返回后不保留缓存，
 * 因此页面刷新或重新检测仍会重新探测。
 *
 * @param {{runtimeDeps?: object|null, profileDir?: string|null, env?: object, exec?: Function, timeoutMs?: number, now?: Function}} [options]
 * @returns {Promise<{packageName: string, state: string, ready: boolean, entry: string|null, source: string|null, version: string|null, identity: string|null, auth: object|null, fix: string|null, checkedAt: string}>}
 */
export function iamCliReadiness(options = {}) {
  const key = `${objectIdOf(options.runtimeDeps)}\u0000${options.profileDir ?? ''}\u0000${objectIdOf(options.exec)}\u0000${objectIdOf(options.env)}\u0000${options.timeoutMs ?? ''}\u0000${objectIdOf(options.now)}`;
  const pending = IN_FLIGHT.get(key);
  if (pending !== undefined) return pending;
  const promise = runIamCliReadiness(options).finally(() => {
    if (IN_FLIGHT.get(key) === promise) IN_FLIGHT.delete(key);
  });
  IN_FLIGHT.set(key, promise);
  return promise;
}
