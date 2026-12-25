/**
 * 唯一子进程出口（T1，§5.5）。
 *
 * 整个 `@heluo/forge-plugin-devops` 里，只有这里碰进程。三条纪律写死在实现里，而不是靠约定：
 *   1. **只有 `execFile`**：程序名与参数分开传，`shell: false`，不存在 heredoc / 管道 /
 *      变量展开这类拼串通道；`sh -c`、同步 exec 一律不出现。
 *   2. **只有 `{bin, args, purpose}` 一种入参**：多余字段直接拒绝，所以没有
 *      "把整条命令当字符串传进来" 的通用逃生口。`bin` 只由适配器从运行时配置取
 *      （dop / gh 两个），不接受模型输入。
 *   3. **有界**：`timeout` 到点杀进程，`maxBuffer` 限制单流字节数；截断与超时都在
 *      返回值里显式可见，不静默当成正常输出。
 *
 * 出厂契约：
 *   createCliRunner({ execFile, env, timeoutMs, maxOutputBytes }) -> { run(args) }
 *   run({ bin, args, purpose })
 *     -> Promise<{ exitCode: number | null, stdout: string, stderr: string,
 *                  durationMs: number, timedOut: boolean, truncated: boolean }>
 *
 * `execFile` 可注入（离线测试用假实现，绝不 spawn 真实 CLI）；不注入时用
 * `node:child_process` 的同名实现，装配层无需额外代码。`env` 是叠加在
 * `process.env` 之上的**覆盖项**，用于给子进程注入非机密开关。
 *
 * 命令失败表现为 `exitCode !== 0`、`timedOut` 或 `exitCode === null`，由适配器映射为失败结果。
 * 入参不合法抛 `TypeError`；装配层传入的同步门禁抛错时不解析凭据或启动进程。
 */

import { execFile as nodeExecFile } from 'node:child_process';

import { DEVOPS_CREDENTIAL_DESCRIPTOR } from './credential-descriptor.mjs';
import { DEFAULT_TIMEOUT_MS } from './runtime-config.mjs';

/** 单流默认上限 1 MiB：足够装下 `gh`/`dop` 的列表输出，又不至于把上下文塞满。 */
export const DEFAULT_MAX_OUTPUT_BYTES = 1_048_576;

/** 允许的入参字段。白名单而非"忽略额外字段"：未知字段意味着有人在试通用命令通道。 */
export const INVOCATION_KEYS = Object.freeze(['bin', 'args', 'purpose']);

/**
 * 子进程环境变量白名单（CORP-DSH-DESIGN-018 §5 / ADR-0011）。
 * 默认剥离宿主环境中的 `DEEPSEEK_API_KEY`、`GITEE_TOKEN` 等无关敏感变量，
 * 只透传子进程运行所需的系统基本变量与 DevOps 自身凭证键 `DEVOPS_API_KEY`。
 *
 * 代理与 CA 变量在内：`dop` 是 Go CLI，企业内网出口通常只经代理、私有网关只认企业根证书；
 * 剥掉它们会让原本可用的网络在企业里变成“连不上”，而这既不是凭据泄露也不是业务数据外带。
 *
 * 代理 URL 不要内嵌凭据（`//user:pass@host` 形态）：子进程输出里出现时会被
 * `redactProxyCredentials` 抹成 `//***@`，但转发给子进程的那份仍是明文。
 */
export const ENV_ALLOWLIST = Object.freeze([
  'PATH',
  'PATHEXT',
  'HOME',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'APPDATA',
  'LOCALAPPDATA',
  'PROGRAMDATA',
  'SYSTEMROOT',
  'SYSTEMDRIVE',
  'WINDIR',
  'COMSPEC',
  'TEMP',
  'TMP',
  'TMPDIR',
  'LANG',
  'LANGUAGE',
  'LC_ALL',
  'LC_CTYPE',
  'LC_MESSAGES',
  'TZ',
  'SHELL',
  'TERM',
  'USER',
  'LOGNAME',
  'PWD',
  'SSH_AUTH_SOCK',
  'XDG_CONFIG_HOME',
  'NO_COLOR',
  'CLICOLOR',
  'CI',
  // 企业出口代理（大小写两种写法在真实环境里都会出现）。
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'all_proxy',
  'no_proxy',
  // 企业私有 CA / 证书目录（Go 与 TLS 栈都读这两个）。
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  // 桌面端 IAM 环回桥接地址、助手路径与桌面端模式标识（非凭据），供 heluo-forge / iam / dop 续期与无头模式使用。
  'HELUO_FORGE_IAM_URL',
  'HELUO_FORGE_BIN',
  'HELUO_IAM_DESKTOP',
  'DEVOPS_API_KEY',
]);

/**
 * 代理 URL 里内嵌的凭据（`//user:pass@proxy:3128` 形态）不是令牌形状，但同样是凭据：
 * 子进程把代理串打进错误输出时，它会原样进工具结果。宁可脱敏，不指望子进程不打。
 */
const PROXY_CREDENTIALS = /(\/\/)[^/@\s]+@/g;

const redactProxyCredentials = (text) =>
  (typeof text === 'string' && text.length > 0 ? text.replace(PROXY_CREDENTIALS, '$1***@') : text);

/** 替换后的占位符：看得出被脱敏过，但看不出原值（长度也不泄露）。与 Gitee 出口同口径。 */
const REDACTED = '***';

/**
 * 凭据变量名（issue #747）：直接取凭证描述符声明的 `allowlistedEnvNames`，避免两处声明漂移。
 * 出口脱敏按最终注入来源收集这些键的值，不按值形状猜。
 */
const CREDENTIAL_ENV_NAMES = DEVOPS_CREDENTIAL_DESCRIPTOR.allowlistedEnvNames;

/** 形状兜底：即使某个来源漏点名，形似令牌串被 CLI 打进错误信息时也要抹掉（与 Gitee 同口径）。 */
const SECRET_SHAPE = /\b(?:gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{16,}|gitee_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,})\b/g;

/** 归一化待脱敏值：去空、去重、长串在前（短令牌是长令牌子串时先换长串，不漏出长串后缀）。 */
function normalizeTokens(values) {
  const seen = [];
  for (const value of values) {
    if (typeof value !== 'string' || value.length === 0) continue;
    if (!seen.includes(value)) seen.push(value);
  }
  return seen.sort((left, right) => right.length - left.length);
}

/** 从一串环境对象里收集凭据键的值（每个来源在被覆盖前各收一份，出口一并抹）。 */
function collectCredentialValues(...sources) {
  const values = [];
  for (const source of sources) {
    if (source === null || typeof source !== 'object') continue;
    for (const name of CREDENTIAL_ENV_NAMES) {
      const value = source[name];
      if (typeof value === 'string' && value.length > 0) values.push(value);
    }
  }
  return values;
}

/**
 * 抛错路径专用收集：托管解析器可能先取到新凭据再抛错，并把值写进错误对象字段
 * 或 `cause` 链。只按凭据键名递归收集字符串值（含 Bearer 前缀剥离），不按值形状猜；
 * 深度与总量设界，防止恶意错误对象让收集本身失控。不解析 message 自由文本：新解析
 * 凭据的值此处无从得知，契约上要求解析器错误信息不得嵌入凭据值。
 */
function collectErrorCredentialValues(err) {
  const values = [];
  const seen = new Set();
  const credentialKeys = new Set([
    ...CREDENTIAL_ENV_NAMES.flatMap((name) => [name, name.toLowerCase()]),
    'authorization',
    'x-devops-key',
    'x-api-key',
    'apikey',
    'api_key',
    'token',
    'access_token',
  ]);
  /**
   * @param {unknown} node
   * @param {number} depth
   */
  function visit(node, depth) {
    if (node === null || typeof node !== 'object' || depth > 4 || seen.has(node)) return;
    seen.add(node);
    if (seen.size > 64) return;
    for (const [key, value] of Object.entries(node)) {
      if (key === 'cause' && value !== null && typeof value === 'object') {
        visit(value, depth + 1);
        continue;
      }
      if (typeof value !== 'string' || value.length === 0) {
        if (value !== null && typeof value === 'object') visit(value, depth + 1);
        continue;
      }
      if (!credentialKeys.has(key.toLowerCase())) continue;
      const bearer = /^Bearer\s+(.+)$/i.exec(value);
      values.push(bearer ? bearer[1] : value);
    }
    // Error 的 cause/message 是不可枚举自有属性，Object.entries 看不到，单独补走。
    const cause = node.cause;
    if (cause !== null && typeof cause === 'object') visit(cause, depth + 1);
  }
  try {
    visit(err, 0);
  } catch {
    // 错误对象带抛错 getter 或 Proxy 时不能反过来中断失败结果：已收集的凭据照常用于脱敏。
  }
  return values;
}

/**
 * 出口脱敏：注入凭据逐字替换成 `***`（长串优先、split/join 不构造正则），
 * 再按形状兜底，最后抹代理内嵌凭据。回调与 Promise 两路共用本函数（issue #747）。
 */
export function scrubSecrets(text, tokens) {
  const source = typeof text === 'string'
    ? text
    : (text === null || text === undefined ? '' : String(text));
  if (source.length === 0) return source;
  let scrubbed = source;
  for (const token of normalizeTokens(tokens)) scrubbed = scrubbed.split(token).join(REDACTED);
  return redactProxyCredentials(scrubbed.replace(SECRET_SHAPE, REDACTED));
}

export function pickAllowlistedEnv(sourceEnv = process.env, allowlist = ENV_ALLOWLIST) {
  if (sourceEnv === null || sourceEnv === undefined || typeof sourceEnv !== 'object') {
    return {};
  }
  const picked = {};
  for (const key of allowlist) {
    const value = sourceEnv[key];
    if (typeof value === 'string') {
      picked[key] = value;
    }
  }
  return picked;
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

function normalizeEnv(env) {
  if (env === null || env === undefined) return {};
  if (typeof env !== 'object') throw new TypeError('env 必须是对象（子进程环境覆盖项）');
  const overrides = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined || value === null) continue;
    if (typeof value !== 'string') throw new TypeError(`env.${key} 必须是字符串`);
    overrides[key] = value;
  }
  return overrides;
}

/**
 * 校验调用形状：只认 `{bin, args, purpose}`，且 `args` 必须是干净的字符串数组。
 * NUL 会被内核截断参数，属于危险输入，直接拒绝。
 */
function normalizeInvocation(input) {
  if (input === null || typeof input !== 'object') {
    throw new TypeError('run() 需要 { bin, args, purpose }');
  }
  const extra = Object.keys(input).filter((key) => !INVOCATION_KEYS.includes(key));
  if (extra.length > 0) {
    throw new TypeError(
      `run() 不接受字段 ${extra.join(', ')}：只允许 bin/args/purpose，没有通用命令通道`,
    );
  }

  const { bin, args = [], purpose } = input;
  if (typeof bin !== 'string' || bin.trim().length === 0) {
    throw new TypeError('run().bin 必须是非空可执行标识（PATH 名或环境注入的绝对路径）');
  }
  if (!Array.isArray(args)) {
    throw new TypeError('run().args 必须是字符串数组（程序名与参数分开传，不拼串）');
  }
  for (const arg of args) {
    if (typeof arg !== 'string') {
      throw new TypeError(`run().args 只接受字符串，收到 ${typeof arg}`);
    }
    if (arg.includes('\0')) {
      throw new TypeError('run().args 不允许包含 NUL 字符');
    }
  }
  if (purpose !== undefined && typeof purpose !== 'string') {
    throw new TypeError('run().purpose 必须是字符串（仅用于诊断，可省略）');
  }

  return { bin, args: [...args], purpose: purpose ?? '' };
}

/**
 * 截断到上限，并如实报告是否截断过——静默截断会让下游把半截 JSON 当成格式错误。
 */
function capText(value, limit) {
  const text = typeof value === 'string'
    ? value
    : (value === null || value === undefined ? '' : String(value));
  if (Buffer.byteLength(text, 'utf8') <= limit) return { text, truncated: false };
  // 按字节切可能落在多字节序列中间：末尾那个替换字符是“切坏了”，不是数据本身，
  // 直接丢掉（下游拿到以 U+FFFD 结尾的 JSON 会误判成编码损坏）。与 Gitee 出口同口径。
  let sliced = Buffer.from(text, 'utf8').subarray(0, limit).toString('utf8');
  if (sliced.endsWith('\uFFFD')) sliced = sliced.slice(0, -1);
  return { text: sliced, truncated: true };
}

/**
 * 同时兼容两种注入形态：
 *   - 回调式（Node `execFile` 的原生形状，生产默认）
 *   - Promise 式（测试里写 `async (bin, args, options) => ({...})` 更顺手）
 * 谁先给出结果用谁，另一个不会覆盖。
 */
function invoke(execFile, bin, args, options) {
  return new Promise((resolve) => {
    let settled = false;
    const settle = (outcome) => {
      if (settled) return;
      settled = true;
      resolve(outcome);
    };

    let returned;
    try {
      returned = execFile(bin, args, options, (error, stdout, stderr) => {
        settle({ error: error ?? null, stdout, stderr });
      });
    } catch (error) {
      settle({ error, stdout: '', stderr: '' });
      return;
    }

    try {
      returned?.stdin?.end?.();
    } catch {
      // 尽力关闭子进程 stdin，避免 auth login 等命令在非交互管道上阻塞等待输入。
    }

    if (returned !== null && typeof returned === 'object' && typeof returned.then === 'function') {
      returned.then(
        (result) => settle({ error: null, promiseResult: result }),
        (error) => settle({ error, stdout: '', stderr: '' }),
      );
    }
  });
}

/** 超时在 Node 侧的三种表现（ETIMEDOUT / killed+signal / 假实现显式标记）统一成一个布尔位。 */
function isTimedOut(error) {
  if (error === null || error === undefined) return false;
  if (error.timedOut === true) return true;
  if (error.code === 'ETIMEDOUT') return true;
  const killedBySignal = error.killed === true || error.signal === 'SIGTERM' || error.signal === 'SIGKILL';
  const noExitCode = error.code === null || error.code === undefined;
  return killedBySignal && noExitCode;
}

function exitCodeOf(error) {
  if (error === null || error === undefined) return 0;
  if (typeof error.exitCode === 'number') return error.exitCode;
  if (typeof error.code === 'number') return error.code;
  return null;
}

/**
 * 出口封口顺序：先脱敏再截断。先截断会把跨界令牌切成前缀残留，
 * 而完整值替换认不出半截、形状兜底也不覆盖 DevOps 令牌形态（#926 评审 P2）。
 * 脱敏后的 `***` 恒短于原令牌，截断只可能切在 `***` 或普通文本上。
 */
function sealOutput(value, limit, tokens) {
  const out = capText(scrubSecrets(value, tokens), limit);
  return out;
}

function fromPromiseResult(result, limit, tokens) {
  if (typeof result === 'string') {
    const out = sealOutput(result, limit, tokens);
    return { exitCode: 0, stdout: out.text, stderr: '', timedOut: false, truncated: out.truncated };
  }
  const record = result !== null && typeof result === 'object' ? result : {};
  const out = sealOutput(record.stdout, limit, tokens);
  const err = sealOutput(record.stderr, limit, tokens);
  const exitCode = typeof record.exitCode === 'number'
    ? record.exitCode
    : (typeof record.code === 'number' ? record.code : (record.timedOut === true ? null : 0));
  return {
    exitCode,
    stdout: out.text,
    stderr: err.text,
    timedOut: record.timedOut === true,
    truncated: out.truncated || err.truncated,
  };
}

/**
 * 装配一个 runner。
 *
 * @param {object} [options]
 * @param {Function} [options.execFile] 注入点；默认 `node:child_process.execFile`
 * @param {Record<string, string | undefined>} [options.env] 子进程环境覆盖项
 * @param {Record<string, string | undefined>} [options.processEnv] 宿主进程环境（默认 `process.env`），按 `ENV_ALLOWLIST` 过滤
 * @param {Function} [options.resolveChildEnv] 可选的按次环境解析钩子（如宿主托管凭证注入；返回 `{ ok: false }` 时 fail closed 且零 spawn）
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
  // 显式 `env` 是调用方（装配层/测试夹具）的刻意覆盖，不再过白名单；它不由模型输入构造，
  // 也不参与凭据解析。托管凭据只在 `resolveChildEnv` 阶段合并，且合并后覆盖静态覆盖项。
  const staticOverrides = normalizeEnv(env);

  /**
   * @param {{bin: string, args?: string[], purpose?: string}} invocation
   * @param {() => void} [assertCurrent] Host-only synchronous check; throws when admission is no longer valid.
   */
  async function run(invocation, assertCurrent) {
    const { bin, args } = normalizeInvocation(invocation);
    const pickedEnv = pickAllowlistedEnv(processEnv);
    const childEnv = { ...pickedEnv, ...staticOverrides };
    // 出口脱敏的待替换值：三个来源（白名单环境、静态覆盖、按次解析）在被覆盖前各收一份。
    // 先分别收集再合并，长串优先替换由 normalizeTokens 收口。
    const credentialValues = collectCredentialValues(pickedEnv, staticOverrides);

    if (typeof resolveChildEnv === 'function') {
      assertCurrent?.();
      let resolved;
      try {
        resolved = await resolveChildEnv();
      } catch (err) {
        const rawMessage = typeof err?.message === 'string' && err.message.length > 0 ? err.message : 'CREDENTIAL_UNAVAILABLE';
        const failureTokens = [...credentialValues, ...collectErrorCredentialValues(err)];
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
        // 失败回路同样算出口：已收集的三来源凭据 + 本次 resolved 里可能带的凭据。
        const failureTokens = [...credentialValues, ...collectCredentialValues(resolved)];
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
        // 先收托管注入的凭据值再合并：合并后 childEnv 里只剩最终注入值，
        // 被覆盖的旧值若在回显里出现同样要抹（collect 在合并前取原值）。
        credentialValues.push(...collectCredentialValues(resolved));
        Object.assign(childEnv, pickAllowlistedEnv(resolved));
      }
    }

    const options = {
      env: childEnv,
      encoding: 'utf8',
      timeout: timeoutMs,
      killSignal: 'SIGTERM',
      maxBuffer: maxOutputBytes,
      shell: false,
      windowsHide: true,
    };

    const startedAt = Date.now();
    assertCurrent?.();
    const outcome = await invoke(execFile, bin, args, options);
    const durationMs = Date.now() - startedAt;

    if (outcome.promiseResult !== undefined) {
      const promised = fromPromiseResult(outcome.promiseResult, maxOutputBytes, credentialValues);
      return {
        ...promised,
        durationMs,
      };
    }

    const { error, stdout, stderr } = outcome;
    if (error === null || error === undefined) {
      const out = sealOutput(stdout, maxOutputBytes, credentialValues);
      const err = sealOutput(stderr, maxOutputBytes, credentialValues);
      return {
        exitCode: 0,
        stdout: out.text,
        stderr: err.text,
        durationMs,
        timedOut: false,
        truncated: out.truncated || err.truncated,
      };
    }

    const out = sealOutput(stdout, maxOutputBytes, credentialValues);
    const err = sealOutput(stderr, maxOutputBytes, credentialValues);
    const message = typeof error.message === 'string' ? error.message : '';
    return {
      exitCode: exitCodeOf(error),
      stdout: out.text,
      stderr: err.text.length > 0 ? err.text : scrubSecrets(message, credentialValues),
      durationMs,
      timedOut: isTimedOut(error),
      truncated: out.truncated || err.truncated,
    };
  }

  return Object.freeze({ run });
}
