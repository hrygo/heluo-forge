/**
 * IAM CLI（`@cli-tools/iam`）就绪状态（issue #1203）。
 *
 * 输入只有两处：安装器写在 profile 根的 `.heluo-cli-toolchain.json`（安装位置、来源、版本、
 * 身份与 ready），以及运行期对 `iam auth status --json` 的一次探测（认证状态）。认证状态
 * 每次按需重读、重探测，不把安装时的一次结论当成长期事实，也不依赖重启宿主。
 *
 * 只读：不写盘、不读取凭据内容、不记录用户名或令牌。认证判定与安装器同口径：退出码 0、
 * `credentials` 至少两条且每条 `status === "logged"`。`--version` 成功不等于已登录。
 */
import { execFile as nodeExecFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const IAM_CLI_PACKAGE = '@cli-tools/iam';
export const CLI_TOOLCHAIN_RECORD_FILE = '.heluo-cli-toolchain.json';
export const IAM_AUTH_MIN_CREDENTIALS = 2;
export const IAM_AUTH_PROBE_TIMEOUT_MS = 10_000;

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
  missing: '未检测到 @cli-tools/iam；请重跑研发套件安装器，安装 CLI 工具链。',
  unverified: 'IAM CLI 入口身份未确认或不可启动；请修复入口后重跑安装器。',
  'version-unknown': '无法识别 IAM CLI 版本；请升级 @cli-tools/iam 后重跑安装器。',
  'not-authenticated': 'IAM CLI 尚未完成登录；请执行 iam auth login（DOP 与 Gitee 各一条凭据）。',
  'invalid-output': 'IAM CLI 认证状态输出无法识别；请确认 IAM CLI 版本后重试。',
  'probe-failed': 'IAM CLI 认证状态探测失败；请稍后重试或检查 IAM CLI 入口。',
  'probe-timeout': 'IAM CLI 认证状态探测超时；请稍后重试。',
});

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

/** 默认探测执行器：只跑绝对入口、不经 shell，超时只报告而不抛出。 */
function defaultExec(entry, args, { env, timeout }) {
  return new Promise((resolve) => {
    nodeExecFile(entry, args, { env, timeout, shell: false, encoding: 'utf8', maxBuffer: 1_048_576 }, (error, stdout, stderr) => {
      if (error === null) {
        resolve({ code: 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), timedOut: false });
        return;
      }
      const timedOut = error?.killed === true && error?.signal === 'SIGTERM';
      resolve({
        code: typeof error?.code === 'number' ? error.code : 1,
        stdout: String(stdout ?? ''),
        stderr: String(stderr ?? ''),
        timedOut,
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
    result = await exec(entry, ['auth', 'status', '--json'], { env, timeout: timeoutMs, shell: false });
  } catch (error) {
    if (error?.code === 'ETIMEDOUT' || error?.code === 'ABORT_ERR' || error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      return { state: IAM_CLI_STATES.PROBE_TIMEOUT, credentials: 0 };
    }
    return { state: IAM_CLI_STATES.PROBE_FAILED, credentials: 0, code: typeof error?.code === 'string' ? error.code : 'SPAWN_FAILED' };
  }
  if (result?.timedOut === true) return { state: IAM_CLI_STATES.PROBE_TIMEOUT, credentials: 0 };
  if (result?.code !== 0) {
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

/**
 * 当前 IAM CLI 就绪状态：先读工具链记录判安装面，再对认证状态做一次运行期探测。
 * 安装面不成立时不启动子进程；探测每次调用都会重新执行（不缓存旧结论）。
 *
 * @param {{profileDir?: string, env?: object, exec?: Function, timeoutMs?: number, now?: Function}} [options]
 * @returns {Promise<{packageName: string, state: string, ready: boolean, entry: string|null, source: string|null, version: string|null, identity: string|null, auth: object|null, fix: string|null, checkedAt: string}>}
 */
export async function iamCliReadiness({
  profileDir = null,
  env = process.env,
  exec,
  timeoutMs,
  now = () => new Date(),
} = {}) {
  const base = { packageName: IAM_CLI_PACKAGE, entry: null, source: null, version: null, identity: null, auth: null };
  const record = readCliToolchainRecord(profileDir);
  const pkg = record?.packages?.[IAM_CLI_PACKAGE];
  if (pkg === null || pkg === undefined || typeof pkg !== 'object' || typeof pkg.entry !== 'string' || pkg.entry === '') {
    return finish(base, IAM_CLI_STATES.MISSING, now);
  }
  const installed = {
    ...base,
    entry: pkg.entry,
    source: typeof pkg.source === 'string' ? pkg.source : null,
    version: typeof pkg.version === 'string' && pkg.version !== '' ? pkg.version : null,
    identity: typeof pkg.identity === 'string' ? pkg.identity : null,
  };
  if (installed.identity === 'foreign') return finish(installed, IAM_CLI_STATES.UNVERIFIED, now);
  if (installed.version === null) return finish(installed, IAM_CLI_STATES.VERSION_UNKNOWN, now);
  if (pkg.ready !== true) return finish(installed, IAM_CLI_STATES.UNVERIFIED, now);

  const auth = await probeIamCliAuth(pkg.entry, {
    env,
    ...(exec === undefined ? {} : { exec }),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
  const state = auth.state === 'authenticated' ? IAM_CLI_STATES.AVAILABLE : auth.state;
  return finish({ ...installed, auth }, state, now);
}
