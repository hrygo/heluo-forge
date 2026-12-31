/**
 * `@heluo/forge-plugin-gitee` 的唯一子进程出口（TK2，AC-23；r10 起兼管本地 git）与凭据面。
 *
 * 本包所有子进程调用都必须经过这里的 `run()`（gitee CLI）或 `runGit()`（本地 git），
 * 底层统一委托 `@heluo/forge-enterprise-bundle/cli-runner` 的唯一受控 `execFile` 内核：
 *   1. **入参白名单**：`run({ bin, args, purpose })` / `runGit({ args, purpose, cwd })`，
 *      多一个字段直接抛 `GiteeCliError` 拒绝。
 *   2. **有界且先脱敏后截断**：`shell: false`、超时 → `timedOut`、单流 1 MiB 截断 → `truncated`，
 *      经共享 `sealOutput` 先脱敏再截断，并按 stdout / stderr 分路报告 `redacted` / `redactionKinds`（D86）。
 *   3. **环境白名单**：基于底座 `BASE_ENV_ALLOWLIST`（含 `HELUO_FORGE_BIN` 等 IAM 桥接变量）追加
 *      唯一凭据例外 `GITEE_TOKEN` + `authEnv` 点名凭据；本地 git 读取剥离全部凭据键并叠加
 *      `GIT_TERMINAL_PROMPT=0`。
 *   4. **落盘凭据检测**：默认只告警（`persistentToken: 'warn'`）；配成 `block` 时在第一次调用前
 *      抛 `GITEE_PERSISTENT_TOKEN`（零子进程）。
 */

import { execFile as nodeExecFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { isCliAuthFailureOutput } from '@heluo/forge-enterprise-bundle/cli-auth-failure';
import {
  DEFAULT_MAX_OUTPUT_BYTES,
  INVOCATION_KEYS,
  collectCredentialValues,
  collectErrorCredentialValues,
  executeControlledCli,
  extendEnvAllowlist,
  normalizeEnvOverrides,
  normalizeInvocation as normalizeKernelInvocation,
  pickAllowlistedEnv,
  redactionKinds,
  scrubSecrets,
} from '@heluo/forge-enterprise-bundle/cli-runner';

import { GITEE_CREDENTIAL_DESCRIPTOR } from './credential-descriptor.mjs';
import {
  DEFAULT_AUTH_ENV,
  DEFAULT_PERSISTENT_TOKEN_POLICY,
  DEFAULT_TIMEOUT_MS,
  PERSISTENT_TOKEN_BLOCK_MESSAGE,
  PERSISTENT_TOKEN_POLICIES,
} from './runtime-config.mjs';

export { DEFAULT_MAX_OUTPUT_BYTES, INVOCATION_KEYS, redactionKinds, scrubSecrets };

/** git 调用的入参字段：**没有** bin（bin 在装配期固定），只有 argv 与工作目录。 */
export const GIT_INVOCATION_KEYS = Object.freeze(['args', 'purpose', 'cwd']);

/** 本地 git 的默认可执行名：走 PATH，装配期可用 `gitBin` 覆盖。 */
export const DEFAULT_GIT_BIN = 'git';

/**
 * git 子进程额外的环境位：`GIT_TERMINAL_PROMPT=0` 让 git 在缺凭据时**报错退出**而不是
 * 阻塞等输入（管道里没有终端，等待会一直拖到超时）。只加这一位，不覆盖白名单推导结果。
 */
const GIT_ENV_OVERRIDES = Object.freeze({ GIT_TERMINAL_PROMPT: '0' });

/**
 * 从宿主继承给子进程的环境变量白名单：复用底座 `BASE_ENV_ALLOWLIST`（含系统运行态、企业代理/CA、
 * `HELUO_FORGE_IAM_URL` / `HELUO_FORGE_BIN` / `HELUO_IAM_DESKTOP`），并追加本 CLI 的唯一凭据例外 `GITEE_TOKEN`。
 */
export const ENV_ALLOWLIST = extendEnvAllowlist(['GITEE_TOKEN']);

/** 仅只读 Gitee 业务命令允许在认证失效后自动重登并重试一次；写命令与 git.push 永不重放。 */
const READONLY_RETRY_PURPOSES = Object.freeze(new Set([
  'gitee.repository.view',
  'gitee.repository.list',
  'gitee.issue.view',
  'gitee.issue.list',
  'gitee.pr.view',
  'gitee.pr.list',
]));

/** 凭据面的固定原因码（TECHNICAL §8.3）：落盘令牌阻断、缺令牌。 */
export const CREDENTIAL_REASONS = Object.freeze({
  PERSISTENT: 'GITEE_PERSISTENT_TOKEN',
  AUTH_MISSING: 'AUTH_MISSING',
});

/** CLI 配置目录里可能落盘凭据的 YAML 文件名（`gh` 兼容布局）。 */
const CONFIG_FILE_NAMES = Object.freeze(['hosts.yml', 'hosts.yaml', 'config.yml', 'config.yaml']);

/** 本 CLI 的实际落盘布局：`<用户主目录>/.gitee-cli/config.json`（规格 §1.5）。 */
const GITEE_CONFIG_DIR_NAME = '.gitee-cli';
const GITEE_CONFIG_FILE_NAMES = Object.freeze(['config.json']);

/** 只扫描前 64 KiB：令牌在文件头部，超大文件不该成为启动期开销。 */
const MAX_CREDENTIAL_SCAN_BYTES = 65_536;

/**
 * 落盘令牌的形态判据（不解析 YAML，只认键值形状，永不返回命中值本身，AC-22 不回显）。
 */
const PERSISTENT_TOKEN_PATTERNS = Object.freeze([
  /(?:^|\n)[ \t-]*(?:oauth_)?token[ \t]*[:=][ \t]*['"]?[^\s'"#]{8,}/i,
  /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /(?:^|\n)[ \t-]*(?:token|pat|access[_-]?token)[ \t]*[:=][ \t]*['"]?[0-9a-f]{32,}/i,
]);

/**
 * 本模块唯一的错误类型：形状错误（更可能是代码 bug）与凭据拒止（安全结论）都用它，
 * 但 `code` / `reason` / `status` 分开表达，便于适配器映射四状态。
 */
export class GiteeCliError extends Error {
  /**
   * @param {string} message 可展示原因（不得含令牌值）
   * @param {{code?: string, reason?: string | null, status?: string | null, detail?: object}} [options]
   */
  constructor(message, { code = 'INVOCATION_INVALID', reason = null, status = null, detail = {} } = {}) {
    super(message);
    this.name = 'GiteeCliError';
    this.code = code;
    this.reason = reason;
    this.status = status;
    this.detail = Object.freeze({ ...detail });
  }
}

const cliError = (message) => new GiteeCliError(message);

/** 字符串修剪；非字符串/空白返回 `null`（"没给"与"给了空"在这里等价）。 */
function asText(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/**
 * 凭据变量名：数组或单值；重复消除但保序（先配先生效）。
 * 空数组合法（r10）：默认 `authEnv` 为空，表示不注入额外凭据变量。
 */
function normalizeAuthEnv(authEnv) {
  const list = Array.isArray(authEnv) ? authEnv : [authEnv];
  const names = [];
  for (const entry of list) {
    const name = asText(entry);
    if (name === null) throw new GiteeCliError('authEnv 只接受非空环境变量名');
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
      throw new GiteeCliError('authEnv 不是合法的环境变量名（只允许字母、数字与下划线）');
    }
    if (!names.includes(name)) names.push(name);
  }
  return names;
}

/**
 * 子进程环境 = 白名单里的运行态变量 + `authEnv` 点名的凭据。
 * 先白名单，再逐个覆写凭据变量——同名变量以 `source` 为准。
 */
function buildChildEnv(source, authEnv) {
  const childEnv = pickAllowlistedEnv(source, ENV_ALLOWLIST, { omitEmpty: true });
  for (const name of authEnv) {
    const value = asText(source[name]);
    if (value !== null) childEnv[name] = value;
  }
  return childEnv;
}

/** 默认读文件：任何错误都当"没有这个文件"，检测不该因为权限/缺失而中断。 */
function defaultReadFile(file) {
  try {
    return readFileSync(file, { encoding: 'utf8' });
  } catch {
    return null;
  }
}

/**
 * 从环境推出 CLI 配置目录下的候选文件：`gh` 兼容的 YAML 布局 + 本 CLI 的 JSON 布局。
 */
function candidateConfigFiles(env) {
  const source = env === null || env === undefined ? {} : env;
  const files = [];
  const pushDir = (dir, segments, names) => {
    const base = asText(dir);
    if (base === null) return;
    const trimmed = base.replace(/[\\/]+$/, '');
    if (trimmed.length === 0) return;
    for (const name of names) files.push([trimmed, ...segments, name].join('/'));
  };

  pushDir(source.GH_CONFIG_DIR, [], CONFIG_FILE_NAMES);
  const xdg = asText(source.XDG_CONFIG_HOME);
  if (xdg !== null) pushDir(xdg, ['gh'], CONFIG_FILE_NAMES);
  const appData = asText(source.APPDATA);
  if (appData !== null) pushDir(appData, ['GitHub CLI'], CONFIG_FILE_NAMES);
  const home = asText(source.HOME) ?? asText(source.USERPROFILE);
  if (home !== null) pushDir(home, ['.config', 'gh'], CONFIG_FILE_NAMES);
  for (const profile of [asText(source.HOME), asText(source.USERPROFILE)]) {
    if (profile !== null) pushDir(profile, [GITEE_CONFIG_DIR_NAME], GITEE_CONFIG_FILE_NAMES);
  }

  return [...new Set(files)];
}

/** `~/.gitee-cli/config.json` 的判据：解析 JSON 后看顶层 `token` 是不是非空字符串。 */
function hasJsonToken(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return false;
  }
  const flat = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed);
  return flat && typeof parsed.token === 'string' && parsed.token.trim() !== '';
}

function hasPersistentToken(text, file = '') {
  if (String(file).toLowerCase().endsWith('.json') && hasJsonToken(text)) return true;
  for (const pattern of PERSISTENT_TOKEN_PATTERNS) {
    if (pattern.test(text)) return true;
  }
  return false;
}

/**
 * 落盘凭据自检（AC-22）：CLI 配置目录里存在持久令牌时报告文件名与下一步动作，绝不回显令牌值。
 *
 * @param {{env?: object, readFile?: (file: string) => string | null}} [options]
 * @returns {Readonly<{blocked: boolean, reason: string | null, files: readonly string[],
 *   checked: number, next_action: string | null}>}
 */
export function detectPersistentToken({ env = {}, readFile = defaultReadFile } = {}) {
  if (typeof readFile !== 'function') {
    throw new GiteeCliError('detectPersistentToken 需要可注入的 readFile');
  }
  const files = candidateConfigFiles(env);
  const hits = [];
  for (const file of files) {
    let text;
    try {
      text = readFile(file);
    } catch {
      text = null;
    }
    if (typeof text !== 'string' || text.length === 0) continue;
    if (hasPersistentToken(text.slice(0, MAX_CREDENTIAL_SCAN_BYTES), file)) hits.push(file);
  }

  if (hits.length === 0) {
    return Object.freeze({ blocked: false, reason: null, files: Object.freeze([]), checked: files.length, next_action: null });
  }
  return Object.freeze({
    blocked: true,
    reason: CREDENTIAL_REASONS.PERSISTENT,
    files: Object.freeze([...hits]),
    checked: files.length,
    next_action: '删除 CLI 配置目录里的明文令牌（如 ~/.gitee-cli/config.json），改用 gh auth login 存入系统凭据库，然后重启插件',
  });
}

/**
 * 校验 git 调用形状：只认 `{args, purpose, cwd}`，`args` 必须是非空的干净字符串数组。
 */
function normalizeGitInvocation(input) {
  if (input === null || typeof input !== 'object') {
    throw new GiteeCliError('runGit() 需要 { args, purpose }');
  }
  const extra = Object.keys(input).filter((key) => !GIT_INVOCATION_KEYS.includes(key));
  if (extra.length > 0) {
    throw new GiteeCliError(`runGit() 不接受字段 ${extra.join(', ')}：只允许 args/purpose/cwd，可执行由装配期固定`);
  }

  const { args, purpose, cwd } = input;
  if (!Array.isArray(args) || args.length === 0) {
    throw new GiteeCliError('runGit().args 必须是非空的字符串数组（子命令与参数分开传，不拼串）');
  }
  for (const arg of args) {
    if (typeof arg !== 'string' || arg.length === 0) {
      throw new GiteeCliError('runGit().args 只接受非空字符串');
    }
    if (arg.includes('\0')) {
      throw new GiteeCliError('runGit().args 不允许包含 NUL 字符');
    }
  }
  if (purpose !== undefined && typeof purpose !== 'string') {
    throw new GiteeCliError('runGit().purpose 必须是字符串（仅用于诊断，可省略）');
  }
  if (cwd !== undefined && cwd !== null) {
    if (typeof cwd !== 'string' || cwd.trim().length === 0 || cwd.includes('\0')) {
      throw new GiteeCliError('runGit().cwd 必须是非空且不含 NUL 的目录路径（可省略）');
    }
  }

  return { args: [...args], purpose: purpose ?? '', cwd: asText(cwd) };
}

function assertOptions({ execFile, timeoutMs, maxOutputBytes, now }) {
  if (typeof execFile !== 'function') {
    throw new GiteeCliError('createGiteeRunner 需要可注入的 execFile（唯一子进程出口）');
  }
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
    throw new GiteeCliError('timeoutMs 必须是正整数');
  }
  if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes <= 0) {
    throw new GiteeCliError('maxOutputBytes 必须是正整数');
  }
  if (typeof now !== 'function') {
    throw new GiteeCliError('now 必须是返回时间戳的函数（可注入时钟）');
  }
}

function assertPolicy(persistentTokenPolicy) {
  if (!PERSISTENT_TOKEN_POLICIES.includes(persistentTokenPolicy)) {
    throw new GiteeCliError(`persistentToken 只接受 ${PERSISTENT_TOKEN_POLICIES.join(' / ')}`);
  }
  return persistentTokenPolicy;
}

/** 诊断里只给文件名：看得出用哪个可执行，又不泄露本机绝对路径。 */
function baseName(bin) {
  const parts = String(bin).split(/[\\/]/).filter((part) => part.length > 0);
  return parts.length > 0 ? parts[parts.length - 1] : String(bin);
}

/**
 * 装配唯一子进程出口。
 *
 * @param {object} [options]
 * @param {Function} [options.execFile] 注入点；默认 `node:child_process.execFile`
 * @param {Record<string, string | undefined>} [options.env] 显式环境（覆盖进程环境）
 * @param {number} [options.timeoutMs] 单次调用上限（默认与配置层同源）
 * @param {number} [options.maxOutputBytes] 单流输出上限
 * @param {() => number} [options.now] 可注入时钟（时长统计）
 * @param {string[] | string} [options.authEnv] 凭据变量名（默认与配置层同源）
 * @param {(file: string) => string | null} [options.readFile] 凭据自检的读文件注入点
 * @param {string} [options.gitBin] 本地 git 可执行（默认 `git`，走 PATH）
 * @param {string} [options.gitCwd] git 默认工作目录（省略则用子进程继承的 cwd）
 * @param {'warn' | 'block'} [options.persistentTokenPolicy] 落盘凭据策略
 */
export function createGiteeRunner({
  execFile = nodeExecFile,
  env,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES,
  now = Date.now,
  authEnv = DEFAULT_AUTH_ENV,
  readFile = defaultReadFile,
  gitBin = DEFAULT_GIT_BIN,
  gitCwd,
  persistentTokenPolicy = DEFAULT_PERSISTENT_TOKEN_POLICY,
  resolveChildEnv = null,
  cliBin: cliBinOption = 'gh',
} = {}) {
  assertOptions({ execFile, timeoutMs, maxOutputBytes, now });
  if (resolveChildEnv !== undefined && resolveChildEnv !== null && typeof resolveChildEnv !== 'function') {
    throw new GiteeCliError('resolveChildEnv 必须是函数或未提供');
  }
  const authNames = normalizeAuthEnv(authEnv);
  if (typeof readFile !== 'function') throw new GiteeCliError('readFile 必须是函数（凭据自检注入点）');
  if (typeof gitBin !== 'string' || gitBin.trim().length === 0) {
    throw new GiteeCliError('gitBin 必须是非空可执行标识');
  }
  const workdir = asText(gitCwd);
  const authBinOf = () => {
    const candidate = typeof cliBinOption === 'function' ? cliBinOption() : cliBinOption;
    return typeof candidate === 'string' && candidate.trim() !== '' ? candidate.trim() : null;
  };
  const policy = assertPolicy(persistentTokenPolicy);

  const overrides = normalizeEnvOverrides(env, cliError, 'env 必须是对象（环境变量覆盖项）');
  const source = { ...process.env, ...overrides };
  const childEnv = buildChildEnv(source, authNames);
  const gitChildEnv = buildChildEnv(source, []);
  const credentialNames = new Set([
    ...authNames,
    ...(GITEE_CREDENTIAL_DESCRIPTOR.allowlistedEnvNames ?? []),
  ]);
  for (const name of credentialNames) delete gitChildEnv[name];
  // 收集全部已声明凭据键（含白名单直通的 GITEE_TOKEN 与显式 authEnv），确保未点名 authEnv 时同样参与出口脱敏。
  const baseTokens = collectCredentialValues(credentialNames, childEnv, overrides);
  const detectEnv = env === null || env === undefined ? { ...process.env } : overrides;

  /** 自检只做一次：CLI 配置目录不会在一次装配里变化，重复读盘只是纯开销。 */
  let credentialSnapshot = null;
  function credentialStatus() {
    if (credentialSnapshot === null) {
      const detected = detectPersistentToken({ env: detectEnv, readFile });
      credentialSnapshot = Object.freeze({
        ...detected,
        policy,
        enforced: detected.blocked && policy === 'block',
      });
    }
    return credentialSnapshot;
  }

  /** 命中落盘凭据且策略为 block 时先拒后调：一次子进程都不起（AC-22）。 */
  function assertCredentialsOpen() {
    const credentials = credentialStatus();
    if (credentials.enforced !== true) return;
    throw new GiteeCliError(
      PERSISTENT_TOKEN_BLOCK_MESSAGE,
      {
        code: 'PERSISTENT_TOKEN',
        reason: CREDENTIAL_REASONS.PERSISTENT,
        status: 'denied',
        detail: { files: credentials.files, next_action: credentials.next_action, policy: credentials.policy },
      },
    );
  }

  /** auth 命令自身失败时的统一出口：不回显子进程输出，不把内部路径带进文案。 */
  function authError(message, detail) {
    throw new GiteeCliError(message, {
      code: 'AUTH_MISSING',
      reason: 'AUTH_MISSING',
      status: 'denied',
      detail: { ...detail, fix: '请在终端运行 gh auth login 后重试。' },
    });
  }

  /** 每次需要认证的调用前，按工具自己的 `auth status` 验证授权；未授权则执行 `auth login`。 */
  async function ensureAuthorized({ bin = null, forceLogin = false } = {}) {
    const authBin = asText(bin) ?? authBinOf();
    if (authBin === null) {
      authError('未配置 gh 可执行入口，Gitee 命令不执行。请在终端运行 gh auth login 后重试。', {
        authState: 'missing-bin',
      });
    }
    let statusExitCode = null;
    if (!forceLogin) {
      const status = await execute(authBin, ['auth', 'status'], {
        authorize: false,
        resolveEnv: false,
      });
      if (status.timedOut === true) {
        authError('gh auth status 超时，未取得授权状态，Gitee 命令不执行。请在终端运行 gh auth login 后重试。', {
          authState: 'status-timeout',
        });
      }
      statusExitCode = Number.isInteger(status.exitCode) ? status.exitCode : null;
      if (statusExitCode === 0) return;
    }
    const login = await execute(authBin, ['auth', 'login'], {
      authorize: false,
      resolveEnv: false,
    });
    if (login.timedOut === true) {
      authError('gh auth login 超时，Gitee 命令不执行。请在终端运行 gh auth login 后重试。', {
        authState: 'login-timeout',
        statusExitCode,
      });
    }
    const loginExitCode = Number.isInteger(login.exitCode) ? login.exitCode : null;
    if (loginExitCode !== 0) {
      authError('gh 未登录且自动登录失败，Gitee 命令不执行。请在终端运行 gh auth login 后重试。', {
        authState: 'not-authenticated',
        statusExitCode,
        loginExitCode,
      });
    }
  }

  /** 两个命令面共用的执行体：经底座共享内核执行并严格先脱敏后截断。 */
  async function execute(bin, args, { cwd, extraEnv, withAuth = true, authorize = true, resolveEnv = true, authBin = null, purpose = '' } = {}) {
    const remoteGit = purpose === 'git.push';
    const giteeOperation = typeof purpose === 'string' && purpose.startsWith('gitee.');
    if (withAuth && authorize && (giteeOperation || remoteGit) && args[0] !== 'auth') {
      await ensureAuthorized({ bin: authBin ?? bin });
    }
    let resolvedEnv = {};
    const extraTokens = [];
    if (resolveEnv && typeof resolveChildEnv === 'function') {
      let resolved;
      try {
        resolved = await resolveChildEnv();
      } catch (error) {
        const code = typeof error?.code === 'string' && error.code.length > 0 ? error.code : 'CREDENTIAL_UNAVAILABLE';
        const rawMessage = typeof error?.message === 'string' && error.message.length > 0 ? error.message : code;
        const failureTokens = [...baseTokens, ...collectErrorCredentialValues(error, credentialNames)];
        throw new GiteeCliError(scrubSecrets(rawMessage, failureTokens), { code, reason: code, status: 'denied' });
      }
      if (resolved !== null && typeof resolved === 'object' && resolved.ok === false) {
        const code = typeof resolved.code === 'string' && resolved.code.length > 0 ? resolved.code : 'CREDENTIAL_UNAVAILABLE';
        const rawMessage = typeof resolved.message === 'string' && resolved.message.length > 0 ? resolved.message : code;
        const failureTokens = [...baseTokens, ...collectCredentialValues(credentialNames, resolved)];
        throw new GiteeCliError(scrubSecrets(rawMessage, failureTokens), { code, reason: code, status: 'denied' });
      }
      if (resolved !== null && typeof resolved === 'object') {
        const allowedKeys = new Set(withAuth ? [...ENV_ALLOWLIST, ...authNames] : [...ENV_ALLOWLIST]);
        for (const [key, rawVal] of Object.entries(resolved)) {
          if (!allowedKeys.has(key)) continue;
          const val = asText(rawVal);
          if (val !== null) {
            resolvedEnv[key] = val;
          }
        }
        extraTokens.push(...collectCredentialValues(credentialNames, resolvedEnv));
      }
    }

    const effectiveEnv = {
      ...(withAuth ? childEnv : gitChildEnv),
      ...(extraEnv ?? {}),
      ...resolvedEnv,
    };
    if (!withAuth) {
      for (const name of credentialNames) delete effectiveEnv[name];
    }

    const allTokens = extraTokens.length > 0 ? [...baseTokens, ...extraTokens] : baseTokens;
    const runOnce = () => executeControlledCli({
      execFile,
      bin,
      args,
      env: effectiveEnv,
      timeoutMs,
      maxOutputBytes,
      cwd,
      now,
      tokens: allTokens,
      includeRedaction: true,
    });

    let result = await runOnce();
    if (
      withAuth
      && authorize
      && READONLY_RETRY_PURPOSES.has(purpose)
      && args[0] !== 'auth'
      && result.timedOut !== true
      && Number.isInteger(result.exitCode)
      && result.exitCode !== 0
      && isCliAuthFailureOutput(`${result.stderr ?? ''}\n${result.stdout ?? ''}`)
    ) {
      await ensureAuthorized({ bin: authBin ?? bin, forceLogin: true });
      result = await runOnce();
    }

    return result;
  }

  /**
   * @param {{bin: string, args?: string[], purpose?: string}} invocation
   * @returns {Promise<{exitCode: number | null, stdout: string, stderr: string,
   *   durationMs: number, timedOut: boolean, truncated: boolean}>}
   */
  async function run(invocation) {
    const { bin, args, purpose } = normalizeKernelInvocation(invocation, cliError);
    assertCredentialsOpen();
    return execute(bin, args, { purpose });
  }

  /**
   * 本地 git 调用面（r10）：与 `run()` 同一执行体，只叠加 `GIT_TERMINAL_PROMPT=0` 与 cwd。
   *
   * @param {{args: string[], purpose?: string, cwd?: string}} invocation
   * @returns {Promise<{exitCode: number | null, stdout: string, stderr: string,
   *   durationMs: number, timedOut: boolean, truncated: boolean}>}
   */
  async function runGit(invocation) {
    const { args, cwd, purpose } = normalizeGitInvocation(invocation);
    assertCredentialsOpen();
    const withAuth = purpose === 'git.push';
    return execute(gitBin, args, { cwd: cwd ?? workdir, extraEnv: GIT_ENV_OVERRIDES, withAuth, authBin: authBinOf(), purpose });
  }

  function describe() {
    const credentials = credentialStatus();
    return Object.freeze({
      timeoutMs,
      maxOutputBytes,
      authEnv: Object.freeze([...authNames]),
      persistentToken: credentials.blocked ? 'detected' : 'absent',
      persistentTokenPolicy: policy,
      git: Object.freeze({
        bin: baseName(gitBin),
        cwd: workdir === null ? null : baseName(workdir),
        terminalPrompt: false,
      }),
      shell: false,
    });
  }

  return Object.freeze({ run, runGit, credentialStatus, describe });
}
