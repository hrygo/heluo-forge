/**
 * 本地 git 命令面（r10 §3.5 / AC-19）：`commit` / `head` / `branch` / `push` 四个固定动词。
 *
 * 三条边界：
 * 1. **执行只有一个出口**。本模块不 import `node:child_process`、不建子进程，只接收
 *    `runner.runGit(...)`（唯一出口在 `gitee-cli.mjs`：固定 argv、`shell:false`、env allowlist、
 *    超时与 1MiB 截断）。argv 表与输出解析集中在这里，工具层永远拿不到「让模型自己拼命令」的入口。
 * 2. **commit 是本地动作，push 是远端写**。`@heluo/forge-core-policy` 只对目录登记的受控写负责，且受控写
 *    恒须 IAM 身份与前置执行记录，commit 若入目录就只能「默认拒绝」，与「提交必须做」冲突；
 *    因此 commit 只在本地做 `[变更号]` 强校验（`git-message.mjs`），push 走 guard + 动作
 *    `gitee.git.push`：随包目录已登记，确认卡片由 `confirmPush` 控制，并要求 `confirm{repo,object}` 逐字匹配。
 * 3. **只做一件事**：不关闭 PR、不打标签、不改写历史。上面四个动词就是全部能力。
 */

import { GITEE_ACTIONS, ACTION_REASONS, settleActionVerdict } from './gitee-actions.mjs';
import { REPO_PATTERN } from './gitee-adapter.mjs';
import { buildEvidence } from './gitee-session.mjs';
import { assertCommitMessage, CommitMessageError } from './git-message.mjs';

/** 子进程二进制名。argv 由本模块固定拼装，不接受外部传入。 */
export const GIT_BIN = 'git';

/**
 * Total bytes one pre-write read may pull from Git. The whole range has to be
 * scanned (a partial scan is not evidence), so the limit is a budget rather
 * than a truncation: exceeding it fails closed and says so.
 */
export const GIT_READ_BUDGET_BYTES = 8 * 1024 * 1024;

/** 支持的动词（顺序即对外描述顺序）。 */
export const GIT_VERBS = Object.freeze(['commit', 'head', 'branch', 'push']);

/**
 * 两个 git 工具名：模型可见契约的**唯一枚举**。写在真正创建工具定义的模块里，
 * `gitee-tools` 从这里 re-export，避免「加了工具忘登记」的两套清单。
 */
export const GITEE_GIT_TOOLS = Object.freeze({
  COMMIT: 'forge_gitee_git_commit',
  PUSH: 'forge_gitee_git_push',
});

/** 拒绝原因码：`GIT_` 前缀与工具层 `ACTION_REASONS` 分属两层，映射在 `gitFailureVerdict`。 */
export const GIT_REASONS = Object.freeze({
  INVALID_VERB: 'GIT_INVALID_VERB',
  MISSING_MESSAGE: 'GIT_MISSING_MESSAGE',
  INVALID_MESSAGE: 'GIT_INVALID_MESSAGE',
  INVALID_REMOTE: 'GIT_INVALID_REMOTE',
  INVALID_BRANCH: 'GIT_INVALID_BRANCH',
  INVALID_ARGUMENT: 'GIT_INVALID_ARGUMENT',
  SPAWN_FAILED: 'GIT_SPAWN_FAILED',
  COMMAND_FAILED: 'GIT_COMMAND_FAILED',
  COMMAND_TIMEOUT: 'GIT_COMMAND_TIMEOUT',
  INVALID_OUTPUT: 'GIT_INVALID_OUTPUT',
  READBACK_UNAVAILABLE: 'GIT_READBACK_UNAVAILABLE',
  AUTH_TRANSPORT_UNAVAILABLE: 'GIT_AUTH_TRANSPORT_UNAVAILABLE',
  INTERNAL: 'GIT_INTERNAL',
});

/** git 动作错误：`code` = 拒绝原因，`detail` 带「是否可能已发生」的判定依据。 */
export class GiteeGitError extends Error {
  constructor(message, { reason = GIT_REASONS.INTERNAL, detail = null } = {}) {
    super(message);
    this.name = 'GiteeGitError';
    this.code = reason;
    this.reason = reason;
    this.detail = detail;
  }
}

const PURPOSE_OF = Object.freeze({
  commit: 'git.commit',
  head: 'git.head',
  branch: 'git.branch',
  push: 'git.push',
});

// 分支/远端名都直接进 argv：只允许不会被打成选项的字符集，并显式拒绝 git 里语义特殊的写法。
const BRANCH_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/u;
const REMOTE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/u;
const SHA_PATTERN = /^[0-9a-f]{7,40}$/u;
// 仓库形状取自适配器的唯一真源（允许嵌套命名空间：实测企业仓库是 `osc/ard/ard-sdk`）；
// 权威的 target 归一仍在动作层，这里只做入参快速拒绝。
const REPO_TARGET_PATTERN = REPO_PATTERN;

const text = (value) => (typeof value === 'string' ? value.trim() : '');
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const describeError = (error) => text(error?.message) || text(error?.code) || '未知错误';
const clip = (value, max = 180) => {
  const flat = String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

/* ------------------------------------------------- 认证传输面（Windows + DSH 沙箱） */

/**
 * MSYS/sh 认证传输不可用的判定特征（UAT 问题 3）。
 *
 * 现象：Windows 上 git 的 credential helper 由 `sh -c` 包装执行；DSH 沙箱禁止命名管道，
 * sh 在启动阶段就崩，git 拿不到凭据，最后打印 `could not read Username` 这类文本，
 * 看起来像「用户名没配」，实际是**凭据传输通道不可用**。
 *
 * 只采信**只有该运行时才会出现**的特征：
 * 1. 硬特征（单独命中即成立）：`cannot fork`、`CreateFileMapping`、命名管道路径
 *    `\\.\pipe\`、管道创建失败，以及行首 `sh:` / `bash:` 的 shell 自身诊断。
 * 2. 环境特征（必须与「凭据拿不到」的症状同现）：`msys` / `cygwin` / `mingw` 运行时名。
 *    单独出现运行时名不算命中——路径里出现 msys 也可能只是普通报错。
 *
 * 明确**不算**命中：401/403、`Authentication failed`、`permission denied`、孤立的
 * `could not read Username`（没有崩溃特征时就是凭据真的缺失或被拒）、HTTP 传输的
 * `Broken pipe`，以及带 `remote:` 前缀的服务端诊断。最后一条是必要的：服务端 hook 可能
 * 回 `remote: cannot fork: Resource temporarily unavailable`，那是远端资源不足，连接本身
 * 已经建立，不能据此让用户去改本机凭据。判定前先剔除所有 `remote:` 行。
 */
const HARD_AUTH_TRANSPORT_SIGNS = Object.freeze([
  Object.freeze({ id: 'cannot-fork', pattern: /\bcannot fork\b/iu }),
  Object.freeze({ id: 'create-file-mapping', pattern: /\bCreateFileMapping[A-Za-z]*/iu }),
  Object.freeze({ id: 'named-pipe-path', pattern: /\\\\\.\\pipe\\/u }),
  Object.freeze({
    id: 'pipe-setup',
    pattern:
      /\b(?:create|creating|open|opening|make|making)\b[^\r\n]{0,40}\b(?:named\s+)?pipe\b[^\r\n]{0,40}\b(?:fail|error|denied|refused|unavailable)|\b(?:named\s+)?pipe\b[^\r\n]{0,40}\b(?:failed|failure|error|denied|refused|unavailable)\b/iu,
  }),
  Object.freeze({
    // 行首（或 Windows 路径后的）`sh:` / `bash:` 是 shell 自己的诊断：脚本没跑起来，传输层不可用。
    id: 'shell-wrapper',
    pattern: /(?:^|\r?\n)[ \t]*(?:[A-Za-z]:[^\r\n]{0,120}?[\\/])?(?:sh|bash)(?:\.exe)?:[ \t]/iu,
  }),
]);

const ENV_RUNTIME_SIGN = /\b(?:msys[0-9]*|cygwin|mingw(?:32|64)?)\b/iu;
const CREDENTIAL_SYMPTOM_SIGN =
  /\bcould not read (?:Username|Password)\b|\bterminal prompts disabled\b|\bAuthentication failed\b|\bunable to (?:read|get) (?:username|password)\b|\baskpass\b/iu;

/**
 * 从一次 git 执行结果里判定「MSYS/sh 认证传输不可用」。
 *
 * @param {{stdout?: unknown, stderr?: unknown}} outcome 执行器返回的输出（已由出口脱敏）
 * @returns {{signs: readonly string[]} | null} 命中时返回命中的特征 id（静态标签，不含原始输出）
 */
export function detectAuthTransportFailure(outcome = {}) {
  const stderr = typeof outcome.stderr === 'string' ? outcome.stderr : '';
  const stdout = typeof outcome.stdout === 'string' ? outcome.stdout : '';
  // 服务端诊断（`remote:` 前缀）不是本机传输层的证据：连接已经建立，问题在远端。
  const output = `${stderr}\n${stdout}`
    .split(/\r?\n/u)
    .filter((line) => !/^\s*remote:/iu.test(line))
    .join('\n');
  if (output.trim() === '') return null;
  const signs = HARD_AUTH_TRANSPORT_SIGNS.filter(({ pattern }) => pattern.test(output)).map(({ id }) => id);
  if (signs.length > 0) return Object.freeze({ signs: Object.freeze(signs) });
  if (ENV_RUNTIME_SIGN.test(output) && CREDENTIAL_SYMPTOM_SIGN.test(output)) {
    return Object.freeze({ signs: Object.freeze(['runtime-environment', 'credential-symptom']) });
  }
  return null;
}

function assertMessage(value) {
  const message = typeof value === 'string' ? value : '';
  if (message.trim() === '') {
    throw new GiteeGitError('缺少提交信息（message）：git commit 需要一段非空说明', {
      reason: GIT_REASONS.MISSING_MESSAGE,
      detail: { argument: 'message' },
    });
  }
  if (message.includes('\u0000')) {
    throw new GiteeGitError('提交信息包含 NUL 字符：argv 不接受，拒绝执行', {
      reason: GIT_REASONS.INVALID_MESSAGE,
      detail: { argument: 'message' },
    });
  }
  return message;
}

function assertBranch(value) {
  const branch = text(value);
  if (
    branch === '' ||
    !BRANCH_PATTERN.test(branch) ||
    branch.includes('..') ||
    branch.includes('//') ||
    branch.endsWith('/') ||
    branch.endsWith('.lock') ||
    branch.includes('@{')
  ) {
    throw new GiteeGitError(
      `分支名「${branch || '（空）'}」不是受支持的形态（字母/数字开头，只含字母/数字/._/-，不含 ..、//、@{、.lock）`,
      { reason: GIT_REASONS.INVALID_BRANCH, detail: { argument: 'branch' } },
    );
  }
  return branch;
}

function assertRemote(value) {
  const remote = text(value);
  if (remote === '' || !REMOTE_PATTERN.test(remote)) {
    throw new GiteeGitError(`远端名「${remote || '（空）'}」不是受支持的形态（字母/数字/._-，以字母或数字开头）`, {
      reason: GIT_REASONS.INVALID_REMOTE,
      detail: { argument: 'remote' },
    });
  }
  return remote;
}

/**
 * 动词 + 参数 → 固定 argv。`push` 只接受显式的 `<remote> <branch>`：不给 `--all`、`--tags`、
 * `--force`、`--delete` 之类留缝，参数里出现任何 `-` 开头都会被上面的非法字符拒绝。
 */
/** 每个动词接受的参数键：多余键（`force`、`tags`、`all` 之类）一律拒绝，不做静默丢弃。 */
const ARGUMENT_KEYS = Object.freeze({
  commit: Object.freeze(['message']),
  head: Object.freeze([]),
  branch: Object.freeze([]),
  push: Object.freeze(['remote', 'branch', 'commit']),
});

export function gitArgvFor(verb, params = {}) {
  const name = text(verb);
  if (!GIT_VERBS.includes(name)) {
    throw new GiteeGitError(`不支持的 git 动词「${name || '（空）'}」：只允许 ${GIT_VERBS.join(' / ')}`, {
      reason: GIT_REASONS.INVALID_VERB,
      detail: { verb: name },
    });
  }
  const input = isPlainObject(params) ? params : {};
  const unexpected = Object.keys(input).filter((key) => !ARGUMENT_KEYS[name].includes(key));
  if (unexpected.length > 0) {
    throw new GiteeGitError(
      `git ${name} 不接受参数「${unexpected.join('、')}」：只允许 ${ARGUMENT_KEYS[name].join(' / ') || '（无）'}`,
      { reason: GIT_REASONS.INVALID_ARGUMENT, detail: { verb: name, argument: unexpected[0] } },
    );
  }
  switch (name) {
    case 'commit':
      return ['commit', '-m', assertMessage(input.message)];
    case 'head':
      return ['rev-parse', 'HEAD'];
    case 'branch':
      return ['branch', '--show-current'];
    case 'push': {
      const remote = assertRemote(input.remote ?? 'origin');
      const branch = assertBranch(input.branch);
      // 给了 commit 就推这个确切提交，而不是"当前那个同名分支"：策略检查的是某个提交，
      // 审批等待期间分支还能前进，按名字推会把没检查过的提交送出去。
      if (input.commit === undefined) return ['push', remote, branch];
      const commit = text(input.commit);
      if (!/^[0-9a-f]{40,64}$/u.test(commit)) {
        throw new GiteeGitError(`commit「${commit}」不是完整的提交 SHA，拒绝用短名或分支名冒充`, {
          reason: GIT_REASONS.INVALID_ARGUMENT,
          detail: { argument: 'commit' },
        });
      }
      return ['push', remote, `${commit}:refs/heads/${branch}`];
    }
    default:
      throw new GiteeGitError(`git 动词「${name}」没有 argv 定义（实现缺陷）`, {
        reason: GIT_REASONS.INVALID_VERB,
        detail: { verb: name },
      });
  }
}

/** 与 `gitArgvFor` 同源：返回 argv 与用途标签（用途进证据/审计，不靠调用方手写）。 */
export function assertGitArgv(verb, params = {}) {
  const argv = gitArgvFor(verb, params);
  return Object.freeze({ argv: Object.freeze(argv), purpose: PURPOSE_OF[text(verb)] });
}

/**
 * git 适配器：只持有执行器（`runner.runGit`）与 cwd，不做门禁判定。
 * 门禁与工具信封在 `createGitPush` / `createGitCommit`；策略在 guard。
 */
export function createGiteeGitAdapter({ runner, cwd = process.cwd(), now = Date.now } = {}) {
  if (runner === null || typeof runner !== 'object' || typeof runner.runGit !== 'function') {
    throw new TypeError('git 适配器需要 runner.runGit(...)：git 与 gitee CLI 共用唯一执行出口（gitee-cli.mjs）');
  }
  if (typeof cwd !== 'string' || cwd.trim() === '') {
    throw new TypeError('git 适配器需要 cwd（仓库目录）：不传就拒绝，不猜当前目录');
  }
  if (typeof now !== 'function') throw new TypeError('git 适配器的 now 必须是函数');
  const root = cwd;
  const clock = now;

  /**
   * `into` 是**这一次调用**的仓库目录（由调用方给出会话工作目录），省略则回落到装配期目录。
   * 宿主进程自己的 cwd 是启动目录（npx、快捷方式、家目录都可能），拿它当仓库会指向错误目标；
   * 所以每次调用都允许覆盖，取不到才用装配期值兜底。
   */
  async function run(verb, params, into = root) {
    const { argv, purpose } = assertGitArgv(verb, params);
    const dir = typeof into === 'string' && into.trim() !== '' ? into : root;
    let outcome;
    try {
      outcome = await runner.runGit({ args: argv, purpose, cwd: dir });
    } catch (error) {
      // 唯一出口在真正启动子进程前抛错：没有副作用，可以记 failed。
      throw new GiteeGitError(`git ${verb} 未能启动：${describeError(error)}`, {
        reason: GIT_REASONS.SPAWN_FAILED,
        detail: { timedOut: false, mayHaveSideEffect: false },
      });
    }
    if (!isPlainObject(outcome)) {
      throw new GiteeGitError(`git ${verb} 的执行器返回了非对象结果（实现缺陷）`, {
        reason: GIT_REASONS.INVALID_OUTPUT,
        detail: { mayHaveSideEffect: true, readback: true },
      });
    }
    const exitCode = Number.isInteger(outcome.exitCode) ? outcome.exitCode : null;
    const stdout = typeof outcome.stdout === 'string' ? outcome.stdout : '';
    const stderr = typeof outcome.stderr === 'string' ? outcome.stderr : '';
    if (outcome.timedOut === true) {
      throw new GiteeGitError(`git ${verb} 超时（命令可能已执行）：${clip(stderr) || '无输出'}`, {
        reason: GIT_REASONS.COMMAND_TIMEOUT,
        detail: { timedOut: true, mayHaveSideEffect: true },
      });
    }
    if (exitCode !== 0) {
      // 只有远端动词（push）走认证：本地 commit/head/branch 命中同类字样时更可能是 hook 或
      // 本地 shell 问题，不能冒充「认证传输故障」。非零退出即证明命令没有走完，记 failed。
      const transport = verb === 'push' ? detectAuthTransportFailure({ stdout, stderr }) : null;
      if (transport !== null) {
        throw new GiteeGitError(
          `git ${verb} 在 ${dir} 失败（exit ${exitCode === null ? '未知' : exitCode}）：`
            + `凭据传输通道不可用，不是用户名缺失（命中 ${transport.signs.join(' / ')}）；`
            + `原始输出：${clip(stderr || stdout) || '无输出'}`,
          {
            reason: GIT_REASONS.AUTH_TRANSPORT_UNAVAILABLE,
            detail: { exitCode, cwd: dir, mayHaveSideEffect: false, authTransport: { signs: transport.signs } },
          },
        );
      }
      // 把实际目录写进失败说明：`not a git repository` 这类错误的根因几乎都是「跑错了目录」，
      // 不写出来就只能靠猜。
      throw new GiteeGitError(
        `git ${verb} 在 ${dir} 失败（exit ${exitCode === null ? '未知' : exitCode}）：${clip(stderr || stdout) || '无输出'}`,
        { reason: GIT_REASONS.COMMAND_FAILED, detail: { exitCode, cwd: dir, mayHaveSideEffect: false } },
      );
    }
    return Object.freeze({
      exitCode,
      stdout,
      stderr,
      timedOut: false,
      truncated: outcome.truncated === true,
      redacted: outcome.redacted === true,
    });
  }

  async function head(into) {
    const outcome = await run('head', {}, into);
    const sha = (outcome.stdout.split(/\r?\n/u).find((line) => line.trim() !== '') ?? '').trim().toLowerCase();
    if (!SHA_PATTERN.test(sha)) {
      throw new GiteeGitError(`git rev-parse HEAD 的输出不是 sha：${clip(sha) || '（空）'}`, {
        reason: GIT_REASONS.INVALID_OUTPUT,
        detail: { readback: true },
      });
    }
    return Object.freeze({ sha });
  }

  async function branch(into) {
    const outcome = await run('branch', {}, into);
    const name = (outcome.stdout.split(/\r?\n/u).find((line) => line.trim() !== '') ?? '').trim();
    // 分离头指针时 `--show-current` 输出为空：这不是失败，交给调用方决定怎么表达。
    return Object.freeze({ branch: name });
  }

  async function commit({ changeId, message, cwd } = {}) {
    // 适配器自己也校验一次（纵深防御）：即使工具层被绕过，也不会把不合规的提交写进历史。
    const verified = assertCommitMessage({ changeId, message });
    await run('commit', { message }, cwd);
    let sha;
    let branchName;
    try {
      sha = (await head(cwd)).sha;
      branchName = (await branch(cwd)).branch;
    } catch (error) {
      // 提交已经发生，只是回读失败：如实标记「可能已落地」，让工具层转人工核对而不是重放。
      throw new GiteeGitError(`提交已执行，但回读 HEAD 失败：${describeError(error)}`, {
        reason: GIT_REASONS.READBACK_UNAVAILABLE,
        detail: { mayHaveSideEffect: true, readback: true },
      });
    }
    return Object.freeze({
      ok: true,
      changeId: verified.changeId,
      sha,
      subject: verified.subject,
      branch: branchName,
      evidence: buildEvidence({
        command: 'git.commit',
        at: new Date(clock()).toISOString(),
        target: verified.changeId,
        sourceType: 'gitee-cli',
      }),
    });
  }

  async function push({ remote = 'origin', branch: branchName, cwd, commit } = {}) {
    const remoteName = assertRemote(remote);
    const targetBranch = assertBranch(branchName);
    await run('push', { remote: remoteName, branch: targetBranch, ...(commit === undefined ? {} : { commit }) }, cwd);
    return Object.freeze({ ok: true, remote: remoteName, branch: targetBranch, ...(commit === undefined ? {} : { commit }) });
  }

  /**
   * 读取"将要推送的提交"内容（只读）：逐条提交的信息与各自的补丁。
   *
   * 用途只有一个：让策略的内容闸在 push 之前看到真实正文。范围必须落在**调用方要推送的
   * 那个本地分支**（`refs/heads/<branch>`）上，而不是 `HEAD`：`git push <remote> <branch>`
   * 推送的是命名分支，它未必是当前检出分支，用 `HEAD` 读到的正文可能来自另一个分支，
   * 从而漏检真正要发出去的那批提交。
   *
   * 补丁必须**逐条提交**读取，不能只读基线到末端的净补丁：一个提交加进去的凭据，被下一
   * 个提交删掉后，净补丁是干净的，但两个提交都会随 push 发出去，密钥仍留在历史里。
   *
   * 范围必须有确定的上界，读不全就拒绝：
   * - 远端已有同名分支时以它为基线（`<remote>/<branch>`）；
   * - 首次推送、远端还没有该分支时，用与远端默认分支的公共祖先作基线；
   * - 远端一个可比基线都没有（全新仓库/空远端）时，推送内容就是该分支的全部历史；
   * - 提交列表、任一提交的正文读不到或输出被截断，一律报不可读，由调用方拒绝：
   *   既不用"最近 N 条"代替完整集合，也不把读不全的正文当作完整证据。
   * - 子进程出口会先脱敏再交给我们（AC-22），脱敏后的正文不能当作完整证据；但"被抹掉的
   *   是令牌/凭据连接串"这件事本身是可判定的，因此按类别记进 `redactions`，连同脱敏后的
   *   正文一起交给内容闸（D86），由策略按同一套规则判定。类别不在词表里或无法分类时，
   *   仍按"正文读不到"拒绝——宁可拦住，也不把来源不明的正文当作无风险。
   */
  async function readRange({ remote = 'origin', branch: branchName, cwd, budgetBytes = GIT_READ_BUDGET_BYTES } = {}) {
    if (!Number.isSafeInteger(budgetBytes) || budgetBytes <= 0) {
      throw new GiteeGitError('budgetBytes 必须是正整数（字节）', {
        reason: GIT_REASONS.INVALID_ARGUMENT,
        detail: { argument: 'budgetBytes' },
      });
    }
    const remoteName = assertRemote(remote);
    const targetBranch = assertBranch(branchName);
    const dir = typeof cwd === 'string' && cwd.trim() !== '' ? cwd : root;
    const upstream = `${remoteName}/${targetBranch}`;
    // 显式引用而非短名：短名会按 refs/heads → refs/tags → … 的顺序解析，
    // 与 `git push <remote> <branch>` 实际推送的 refs/heads/<branch> 不一定一致。
    const localRef = `refs/heads/${targetBranch}`;
    let bytesRead = 0;
    const budget = Number.isSafeInteger(budgetBytes) && budgetBytes > 0 ? budgetBytes : GIT_READ_BUDGET_BYTES;
    const spend = (stdout) => {
      bytesRead += typeof stdout === 'string' ? Buffer.byteLength(stdout, 'utf8') : 0;
      if (bytesRead > budget) {
        throw new GiteeGitError(`写前读取超过总预算 ${budget} 字节，证据不完整`, {
          reason: GIT_REASONS.READBACK_UNAVAILABLE,
          detail: { mayHaveSideEffect: false, budgetExhausted: true, bytesRead, budgetBytes: budget },
        });
      }
    };
    const collect = async (args) => {
      const outcome = await runner.runGit({ args, purpose: 'git.push-content', cwd: dir });
      if (outcome === null || typeof outcome !== 'object' || outcome.exitCode !== 0) return undefined;
      // 截断的输出会让"读到的内容"少于"要推出去的内容"：提交列表被截断就会漏掉部分提交，
      // 这里一律按读不到处理，由调用方拒绝，绝不把残缺结果当作完整证据。
      if (outcome.truncated === true) return undefined;
      const stdout = typeof outcome.stdout === 'string' ? outcome.stdout : '';
      spend(stdout);
      return stdout;
    };
    const unreadable = (message) => new GiteeGitError(message, {
      reason: GIT_REASONS.READBACK_UNAVAILABLE,
      detail: { mayHaveSideEffect: false },
    });
    const resolved = await collect(['rev-parse', '--verify', '--quiet', localRef]);
    if (resolved === undefined || resolved.trim() === '') {
      throw unreadable(`本地不存在要推送的分支 ${targetBranch}，无法在写前读取其正文`);
    }
    // 基线必须覆盖"这次会推上去的全部提交"：优先远端同名分支，首次推送时退回远端默认分支。
    let base;
    for (const candidate of [upstream, `${remoteName}/HEAD`, `${remoteName}/main`, `${remoteName}/master`]) {
      const mergeBase = await collect(['merge-base', candidate, localRef]);
      if (mergeBase !== undefined && mergeBase.trim() !== '') {
        base = mergeBase.trim();
        break;
      }
    }
    // 远端一个可比基线都没有（全新仓库/空远端）时，这次推送的内容就是该分支的全部历史。
    // 它可能很长，但仍然是**完整**集合：不做"最近 N 条"的截断，读不全照样拒绝。
    // Freeze the target before listing: the range, the per-commit reads and the
    // object handed to `push` must all describe this one commit even if the
    // branch moves while we read (issue #405).
    const frozen = resolved.trim();
    const range = base === undefined ? frozen : `${base}..${frozen}`;
    const listed = await collect(['rev-list', '--reverse', range]);
    if (listed === undefined) {
      throw unreadable(`无法列出 ${targetBranch} 将要推送的提交（范围 ${range} 不可用）`);
    }
    const shas = listed.split('\n').map((line) => line.trim()).filter((line) => line !== '');
    const commits = [];
    const redactions = [];
    for (const sha of shas) {
      // A merge shows no useful patch by default; read its parents explicitly so
      // the evidence covers every side that came in (issue #405).
      const parentLine = await collect(['rev-list', '--parents', '-n', '1', sha]);
      if (typeof parentLine !== 'string') {
        throw unreadable(`无法读取待推送提交 ${sha.slice(0, 12)} 的父提交列表`);
      }
      const parentFields = parentLine.trim().split(/\s+/u).filter((part) => part !== '');
      // 第一列必须是这个提交本身，其余列必须都是完整 sha：格式不对说明读到的不是我们要的东西，
      // 按"没有父提交"处理会让后续普通 show 在合并提交上读出空差异，却仍标记证据完整。
      if (parentFields[0] !== sha || parentFields.slice(1).some((parent) => !/^[0-9a-f]{40}$/u.test(parent))) {
        throw unreadable(`待推送提交 ${sha.slice(0, 12)} 的父提交列表格式无效`);
      }
      const parents = parentFields.slice(1);
      const readOne = async (args, label) => {
        const outcome = await runner.runGit({ args, purpose: 'git.push-content', cwd: dir });
        if (outcome === null || typeof outcome !== 'object' || outcome.exitCode !== 0
          || typeof outcome.stdout !== 'string') {
          throw unreadable(`无法读取待推送提交 ${sha.slice(0, 12)} 的${label}`);
        }
        if (outcome.truncated === true) {
          throw unreadable(`待推送提交 ${sha.slice(0, 12)} 的${label}超过读取上限，无法完整扫描`);
        }
        spend(outcome.stdout);
        return outcome;
      };
      let message;
      let patch;
      const outcomes = [];
      if (parents.length > 1) {
        // Merge: the message once, then one diff per parent so both sides are
        // covered (a plain `show` on a merge prints no patch).
        const head = await readOne(['show', '--no-color', '-s', '--format=%B', sha], '正文');
        outcomes.push(head);
        message = head.stdout.trim();
        const patches = [];
        for (const parent of parents) {
          // 外部 diff / textconv 会把输出换成任意程序的结果；写前证据只认 Git 内建差异。
          const diff = await readOne([
            'diff', '--no-color', '--no-ext-diff', '--no-textconv', '--unified=0', parent, sha,
          ], '逐父差异');
          outcomes.push(diff);
          patches.push(diff.stdout.replace(/^\n+/u, ''));
        }
        patch = patches.join('\n');
      } else {
        const outcome = await readOne([
          'show', '--no-color', '--no-ext-diff', '--no-textconv', '--unified=0', '--format=%B%x00', sha,
        ], '正文');
        outcomes.push(outcome);
        const separator = outcome.stdout.indexOf('\u0000');
        message = (separator === -1 ? outcome.stdout : outcome.stdout.slice(0, separator)).trim();
        patch = separator === -1 ? '' : outcome.stdout.slice(separator + 1);
      }
      // 出口脱敏把命中的令牌换成占位符后，扫描到的就不再是真实正文。能分类的（令牌、连接串）
      // 按类别记下来，策略据此走确认/拒绝；分类缺失或不在词表里说明来源不明，仍按读不到拒绝。
      const field = `commits[${commits.length}]`;
      for (const outcome of outcomes) {
        if (outcome.redacted !== true) continue;
        const kinds = Array.isArray(outcome.redactionKinds) ? outcome.redactionKinds : [];
        const classified = kinds.length > 0 && kinds.every((kind) => kind === 'token' || kind === 'credential-url');
        if (!classified) {
          throw unreadable(`待推送提交 ${sha.slice(0, 12)} 的正文被脱敏，无法完整扫描`);
        }
        for (const kind of kinds) redactions.push(Object.freeze({ sha, field, kind }));
      }
      commits.push(Object.freeze({
        sha,
        message,
        diff: patch.replace(/^\n+/u, ''),
        parents: Object.freeze(parents),
        diffCoverage: parents.length > 1 ? 'per-parent' : 'single',
      }));
    }
    // The branch may have moved while we read; what we scanned is `frozen`, so a
    // moved ref means the push target and the evidence no longer agree.
    const after = await collect(['rev-parse', '--verify', '--quiet', localRef]);
    if (after === undefined) {
      throw new GiteeGitError('写入前无法复核分支引用，证据归属不可确认', {
        reason: GIT_REASONS.READBACK_UNAVAILABLE,
        detail: { mayHaveSideEffect: false, incomplete: true, check: 'unreadable', frozen },
      });
    }
    if (after.trim() !== frozen) {
      throw new GiteeGitError('读取期间分支已移动，写前证据与待推送对象不再一致', {
        reason: GIT_REASONS.READBACK_UNAVAILABLE,
        detail: { mayHaveSideEffect: false, incomplete: true, check: 'moved', frozen, observed: after.trim() },
      });
    }
    // 返回被检查的那个提交：调用方必须把它带到 push 上，检查过的与发出去的才是同一个。
    return Object.freeze({
      sha: frozen,
      commits: Object.freeze(commits),
      redactions: Object.freeze(redactions),
      // Explicit evidence state: a first push has no comparable baseline, the
      // scan is complete, and this is what the budget allowed. `complete` covers
      // the read window only — the ref was still `frozen` when the scan ended;
      // the push that follows is a separate step and can still race (issue #405).
      baseline: base === undefined ? 'none' : 'remote',
      complete: true,
      bytesRead,
      budgetBytes: budget,
    });
  }

  async function resolveCommit(commit, cwd) {
    const failure = (reason, message) => new GiteeGitError(message, { reason, detail: { mayHaveSideEffect: false } });
    const invalid = () => failure(GIT_REASONS.INVALID_ARGUMENT, '提交标识不存在、存在歧义或不是提交对象');
    if (typeof commit !== 'string' || !SHA_PATTERN.test(commit)) throw invalid();
    const dir = typeof cwd === 'string' && cwd.trim() !== '' ? cwd : root;
    const read = async (args) => {
      let result;
      try {
        result = await runner.runGit({ args, purpose: 'git.review-commit', cwd: dir });
      } catch {
        throw failure(GIT_REASONS.SPAWN_FAILED, '无法启动本地 Git 提交解析');
      }
      if (result?.timedOut === true) throw failure(GIT_REASONS.COMMAND_TIMEOUT, '本地 Git 提交解析超时');
      if (!isPlainObject(result) || !Number.isInteger(result.exitCode)) {
        throw failure(GIT_REASONS.INVALID_OUTPUT, '本地 Git 执行器返回无效结果');
      }
      if (result.exitCode !== 0) {
        throw failure(GIT_REASONS.COMMAND_FAILED, '本地 Git 提交解析失败；请检查会话工作目录与仓库可读性');
      }
      if (typeof result.stdout !== 'string' || result.truncated || result.redacted) {
        throw failure(GIT_REASONS.INVALID_OUTPUT, '本地 Git 提交解析输出不完整');
      }
      return result.stdout.trim();
    };
    const output = await read(['rev-parse', `--disambiguate=${commit}`]);
    const oids = output === '' ? [] : output.split(/\r?\n/u);
    if (oids.some((oid) => !/^[0-9a-f]{40}$/u.test(oid) || !oid.startsWith(commit))) {
      throw failure(GIT_REASONS.INVALID_OUTPUT, '本地 Git 返回了不匹配的提交标识');
    }
    if (oids.length !== 1) throw invalid();
    const [oid] = oids;
    const type = await read(['cat-file', '-t', oid]);
    if (['blob', 'tree', 'tag'].includes(type)) throw invalid();
    if (type !== 'commit') throw failure(GIT_REASONS.INVALID_OUTPUT, '本地 Git 返回了无效的对象类型');
    return oid;
  }

  return Object.freeze({
    resolveCommit,
    commit,
    push,
    readRange,
    head,
    branch,
    describe: () =>
      Object.freeze({ bin: GIT_BIN, cwd: root, verbs: GIT_VERBS, shell: false, runner: 'runGit' }),
  });
}

/* ------------------------------------------------------------------ 工具层 */

const TOOL_OUTPUT = Object.freeze({
  schema: { type: 'object' },
  render: (_args, value) => json(value).content,
});

const json = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] });

/** 提交在策略目录里的位置：没有，也不该有（见文件头第 2 条）。 */
const GIT_COMMIT_ACTION = 'gitee.git.commit';

/** 工具层持有的 git 端口：`service.git()` 与 `service.adapter()` 平级（唯一装配点在 index）。 */
function gitPort(service) {
  if (service === null || typeof service !== 'object') {
    throw new TypeError('gitee git 工具需要 service（唯一装配点），不允许直接持有执行器');
  }
  const port = typeof service.git === 'function' ? service.git() : service.git;
  if (port === null || typeof port !== 'object' || typeof port.commit !== 'function' || typeof port.push !== 'function') {
    throw new TypeError('gitee git 工具需要 service.git()（含 commit/push）；缺少即拒绝执行');
  }
  return port;
}

function denyGit(spec, reason, detail, target = null, rule = 'argument-invalid') {
  return settleActionVerdict(
    spec,
    { status: 'denied', reason, rule, detail },
    { target, key: null },
  );
}

/** git 错误 → 动作四状态：只有「确定没启动/没执行」才记 failed，其余一律 unknown（不重放）。 */
function gitFailureVerdict(error, what) {
  const detail = isPlainObject(error?.detail) ? error.detail : {};
  const message = describeError(error);
  if (detail.readback === true) {
    return {
      status: 'unknown',
      reason: ACTION_REASONS.READBACK_UNAVAILABLE,
      rule: 'readback-unavailable',
      detail: `${what}已执行但回读失败，无法确认（不重放）：${message}`,
    };
  }
  if (!(error instanceof GiteeGitError)) {
    // 不是适配器抛的：调用发生在任何子进程之前（端口缺失/参数错误），零副作用。
    return {
      status: 'failed',
      reason: ACTION_REASONS.INTERNAL,
      rule: 'internal-error',
      detail: `${what}未执行：${message}`,
    };
  }
  if (detail.timedOut === true) {
    return {
      status: 'unknown',
      reason: ACTION_REASONS.COMMAND_TIMEOUT,
      rule: 'command-timeout',
      detail: `${what}超时，可能已发生，转人工核对（不自动重放）：${message}`,
    };
  }
  if (error.code === GIT_REASONS.SPAWN_FAILED) {
    return {
      status: 'failed',
      reason: ACTION_REASONS.SPAWN_FAILED,
      rule: 'spawn-failed',
      detail: `${what}命令未启动（无副作用）：${message}`,
    };
  }
  if (error.code === GIT_REASONS.AUTH_TRANSPORT_UNAVAILABLE) {
    // 凭据传输通道在子进程侧就崩了：认证请求没有发出去，远端不会留下任何写入，可安全重试。
    return {
      status: 'failed',
      reason: ACTION_REASONS.AUTH_TRANSPORT_UNAVAILABLE,
      rule: 'auth-transport-unavailable',
      detail: `${what}未发出：凭据传输通道不可用（不是用户名缺失），命令未离开本机，可安全重试：${message}`,
    };
  }
  if (detail.mayHaveSideEffect === true) {
    return {
      status: 'unknown',
      reason: ACTION_REASONS.COMMAND_FAILED,
      rule: 'command-uncertain',
      detail: `${what}结果不确定，转人工核对（不自动重放）：${message}`,
    };
  }
  return { status: 'failed', reason: ACTION_REASONS.COMMAND_FAILED, rule: 'command-failed', detail: `${what}失败：${message}` };
}

function assertKnownArguments(input, allowed) {
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) return `不支持的参数「${key}」：只接受 ${allowed.join(' / ')}`;
  }
  return '';
}

/**
 * `forge_gitee_git_commit`：本地提交。
 *
 * 不经 guard/policy（设计 §3.5）：策略目录表达不了「已启用但不需审批」，硬塞进去只能让提交
 * 要么默认拒绝、要么永远等审批。门禁改为「提交信息必须合规」，不通过时**零子进程**。
 */
export function createGitCommit() {
  const spec = Object.freeze({ tool: GITEE_GIT_TOOLS.COMMIT, action: GIT_COMMIT_ACTION });
  return Object.freeze({
    ...spec,
    async run(args = {}, service, cwd) {
      const input = isPlainObject(args) ? args : {};
      const unknown = assertKnownArguments(input, ['changeId', 'message']);
      if (unknown !== '') return denyGit(spec, ACTION_REASONS.INVALID_ARGUMENT, unknown);
      const changeId = text(input.changeId);
      if (changeId === '') {
        return denyGit(spec, ACTION_REASONS.MISSING_ARGUMENT, '缺少变更号（changeId）：提交首行必须是 `[变更号] 描述`');
      }
      let verified;
      try {
        verified = assertCommitMessage({ changeId, message: input.message });
      } catch (error) {
        if (!(error instanceof CommitMessageError)) throw error;
        return denyGit(
          spec,
          ACTION_REASONS.COMMIT_MESSAGE_INVALID,
          `提交信息不合规：${error.message}；期望格式：${error.expectedFormat}`,
          changeId,
          'commit-message-invalid',
        );
      }
      try {
        const result = await gitPort(service).commit({ changeId: verified.changeId, message: input.message, cwd });
        return settleActionVerdict(
          spec,
          {
            status: 'done',
            value: {
              status: 'done',
              target: verified.changeId,
              object_ref: result.sha,
              readback: {
                via: 'git-rev-parse',
                ok: true,
                sha: result.sha,
                branch: result.branch === '' ? null : result.branch,
              },
              evidence: result.evidence,
              remote_calls: 0,
            },
          },
          { target: verified.changeId, key: null },
        );
      } catch (error) {
        return settleActionVerdict(spec, gitFailureVerdict(error, '本地提交'), {
          target: changeId,
          key: null,
        });
      }
    },
  });
}

/**
 * `forge_gitee_git_push`：远端写，动作 `gitee.git.push`。
 *
 * 门禁（guard）在入参校验之后：默认目录未登记即 denied、登记后仍要 `confirm{repo,object}`；
 * 这两条都不进 `payload.run`，所以拒绝时 git 适配器一次也不会被调用。
 */
export function createGitPush() {
  const spec = Object.freeze({ tool: GITEE_GIT_TOOLS.PUSH, action: GITEE_ACTIONS.GIT_PUSH });
  return Object.freeze({
    ...spec,
    async run(args = {}, service, cwd, exec) {
      const input = isPlainObject(args) ? args : {};
      const unknown = assertKnownArguments(input, ['target', 'branch', 'remote', 'changeId', 'confirm']);
      if (unknown !== '') return denyGit(spec, ACTION_REASONS.INVALID_ARGUMENT, unknown);
      const target = text(input.target);
      if (target === '') {
        return denyGit(spec, ACTION_REASONS.MISSING_TARGET, '缺少 target：推送目标是 `owner/name` 仓库');
      }
      if (!REPO_TARGET_PATTERN.test(target)) {
        return denyGit(spec, ACTION_REASONS.INVALID_TARGET, `target「${target}」不是 owner/name 形态的仓库引用`);
      }
      const branch = text(input.branch);
      if (branch === '') {
        return denyGit(spec, ACTION_REASONS.MISSING_ARGUMENT, '缺少 branch：必须显式给出要推送的分支（不推断远端分支）', target);
      }
      const remote = text(input.remote) || 'origin';
      try {
        assertGitArgv('push', { remote, branch });
      } catch (error) {
        return denyGit(spec, ACTION_REASONS.INVALID_ARGUMENT, `推送参数不合法：${describeError(error)}`, target);
      }
      if (typeof service?.execute !== 'function') {
        throw new TypeError('gitee git 工具需要 service.execute()：写动作不允许绕过门禁');
      }
      // 正文按需读取：只有越过能力域与确认门之后，策略里真正要过内容闸时才会调用它。
      // 读不到就由策略按"内容无法判定"拒绝，而不是让一次远端写在没有正文证据时通过。
      // 记住通过内容检查的那一次读取：push 只推这个提交，不再按可变的同名分支推。
      let checked = undefined;
      const content = async () => {
        const port = gitPort(service);
        if (typeof port.readRange !== 'function') {
          throw new GiteeGitError('git 端口不支持读取推送内容，无法在写前过内容闸', {
            reason: GIT_REASONS.READBACK_UNAVAILABLE,
            detail: { mayHaveSideEffect: false },
          });
        }
        // cwd 必须放在同一个选项对象里：readRange 只从第一参数取目录，
        // 传成第二个实参会静默丢失，让内容检查跑在适配器默认目录而不是会话仓库。
        const range = await port.readRange({ remote, branch, cwd });
        checked = typeof range?.sha === 'string' ? range.sha : undefined;
        return range;
      };

      let verdict;
      try {
        verdict = await service.execute({
          action: spec.action,
          target,
          tool: spec.tool,
          confirm: isPlainObject(input.confirm) ? input.confirm : undefined,
          ...(exec?.agent === undefined ? {} : { agent: exec.agent }),
          ...(exec?.signal === undefined ? {} : { signal: exec.signal }),
          ...(exec?.callId === undefined ? {} : { callId: exec.callId }),
          content,
          payload: {
            arguments: { target, remote, branch, change: text(input.changeId) || null, op: 'push' },
            run: async () => {
              try {
                // 正常情况下门禁已经在准入阶段解析过这一通道；宿主若没解析，这里补读一次，
                // 目的仍是让"读过的那个提交"和"推出去的那个提交"是同一个，而不是按分支名推。
                if (checked === undefined) await content();
                const result = await gitPort(service).push({ remote, branch, cwd, commit: checked });
                return {
                  status: 'done',
                  target,
                  object_ref: `${result.remote}/${result.branch}`,
                  readback: { via: 'git-push', ok: true, remote: result.remote, branch: result.branch },
                  evidence: buildEvidence({
                    command: 'git.push',
                    at: new Date().toISOString(),
                    target,
                    sourceType: 'gitee-cli',
                  }),
                  remote_calls: 1,
                };
              } catch (error) {
                return { ...gitFailureVerdict(error, '推送'), target, remote_calls: 1 };
              }
            },
          },
        });
      } catch (error) {
        return settleActionVerdict(
          spec,
          {
            status: error?.denied === true ? 'denied' : 'failed',
            reason: text(error?.code) || ACTION_REASONS.INTERNAL,
            rule: error?.denied === true ? 'service-refused' : 'internal-error',
            detail: describeError(error),
          },
          { target, key: null },
        );
      }
      return settleActionVerdict(spec, verdict, { target, key: null });
    },
  });
}

/**
 * 两个 git 工具的定义（顺序：commit → push）。输出与既有写工具同形：
 * `{schema:'object', render}` + 一段 JSON 文本，模型按同一套形状读结果。
 */
export function gitToolDefinitions(service, resolveCwd = async () => undefined) {
  const commit = createGitCommit();
  const push = createGitPush();
  // 目录每次现算、不缓存：同一宿主里不同会话的仓库目录不同。
  const cwdFor = async (exec) => {
    try {
      const dir = await resolveCwd(exec);
      return typeof dir === 'string' && dir.trim() !== '' ? dir : undefined;
    } catch {
      // 解析目录失败不该让工具直接崩：退回装配期目录，由 git 自己的报错说明问题。
      return undefined;
    }
  };
  return [
    {
      name: commit.tool,
      description:
        '在本地工作区做一次提交：提交信息首行必须是 `[变更号] 描述`，变更号与 changeId 一致，描述不能为空。' +
        '只提交已暂存的改动，不改写历史、不附加任何开关；返回提交 sha、当前分支与提交信息回读。',
      parameters: {
        type: 'object',
        properties: {
          changeId: {
            type: 'string',
            description: '本变更的变更号（如 CHG-2026-0042）；必须与提交信息开头方括号内逐字一致。',
          },
          message: {
            type: 'string',
            description: '完整提交信息；首行形如 `[CHG-2026-0042] 修复登录超时`，正文可多行。',
          },
        },
        required: ['changeId', 'message'],
        additionalProperties: false,
      },
      output: TOOL_OUTPUT,
      execute: async (args, exec) => json(await commit.run(args ?? {}, service, await cwdFor(exec))),
    },
    {
      name: push.tool,
      description:
        '把当前分支推送到远端：目标仓库必须是 owner/name，分支必须显式给出。默认未登记即拒绝，' +
        '登记后仍需人工审批与 confirm{repo,object}；只推一个分支，不推标签、不强制、不删除远端分支。',
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string', description: '目标仓库 命名空间/仓库（支持嵌套组，如 osc/ard/ard-sdk；不含 #编号）。' },
          branch: { type: 'string', description: '要推送的本地分支名。' },
          remote: { type: 'string', description: '远端名，默认 origin。' },
          changeId: { type: 'string', description: '关联变更号（可选，用于证据与台账关联）。' },
          confirm: {
            type: 'object',
            properties: {
              repo: { type: 'string', description: '与 target 逐字相同的仓库。' },
              object: { type: 'string', description: '与 target 逐字相同的对象（推送时就是仓库本身）。' },
            },
            required: ['repo', 'object'],
            additionalProperties: false,
          },
        },
        required: ['target', 'branch'],
        additionalProperties: false,
      },
      output: TOOL_OUTPUT,
      execute: async (args, exec) => json(await push.run(args ?? {}, service, await cwdFor(exec), exec)),
    },
  ];
}
