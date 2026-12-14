/**
 * 企业 CLI 工具链安装（`@zyfp-cli/gh`）：沿用现有企业 CLI 安装流程。
 *
 * 决策顺序：
 *   1. 若宿主提供了 `profileContext.dir` 与 `profileContext.packageManager`：
 *      在该 profile 目录执行 `<packageManager> add --allow-build=@zyfp-cli/gh @zyfp-cli/gh`；
 *   2. 若只有 `profileContext.dir`：
 *      在该 profile 目录执行 `pnpm add --allow-build=@zyfp-cli/gh @zyfp-cli/gh`；
 *   3. 无 profile 目录（独立运行态）：执行 `npm install -g @zyfp-cli/gh`。
 *
 * 纪律（与 `docs/contracts/engineering-cli-toolchain.md` §2.2 一致）：
 *   - 不指定版本、不带 `--registry`、不写 `.npmrc`、不读取或传递令牌，沿用本机现有 npm/pnpm 配置；
 *   - 带 `--allow-build=<pkg>` 确保 postinstall 下载原生可执行程序；
 *   - 子进程统一走 `./gitee-cli.mjs` 的唯一出口，不在此文件直接导入 `node:child_process`；
 *   - 错误消息只给人类可读的原因分类，不暴露本机绝对路径或凭据。
 */
import { runPackageCommand } from './gitee-cli.mjs';

export const GH_PACKAGE_NAME = '@zyfp-cli/gh';
export const INSTALL_TIMEOUT_MS = 180_000;

function winCmdQuote(arg) {
  const text = String(arg);
  if (!/[\s"&|<>^()%!]/u.test(text)) return text;
  return `"${text.replace(/"/gu, '""')}"`;
}

function commandInvocation(command, args, env) {
  if (process.platform !== 'win32') return { bin: command, args, windowsVerbatimArguments: false };
  const needsShell = /\.(?:cmd|bat)$/iu.test(command) || (!command.includes('\\') && !command.includes('/') && !command.toLowerCase().endsWith('.exe'));
  if (!needsShell) return { bin: command, args, windowsVerbatimArguments: false };
  const comspec = env.ComSpec || env.COMSPEC || 'cmd.exe';
  const line = [winCmdQuote(command), ...args.map(winCmdQuote)].join(' ');
  return { bin: comspec, args: ['/d', '/s', '/c', `"${line}"`], windowsVerbatimArguments: true };
}

export function classifyFailure(result) {
  if (result?.killed === true || result?.errorCode === 'ETIMEDOUT') {
    return '安装超时，请检查企业内网与 npm 源连通性后重试';
  }
  if (result?.errorCode === 'ENOENT') {
    return '未找到包管理器（pnpm / npm），请确认运行环境或手动指定路径';
  }
  const combined = `${result?.stderr ?? ''}\n${result?.stdout ?? ''}\n${result?.message ?? ''}`;
  if (/\b(?:E401|E403|HTTP\s+40[13]|status(?:\s+code)?\s*[:=]?\s*40[13])\b|unauthorized|forbidden|authentication/iu.test(combined)) {
    return '企业内网源认证失败，请检查 npm 登录状态或配置后重试';
  }
  if (/ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|network|fetch failed/iu.test(combined)) {
    return '无法连接企业内网源，请检查网络或代理设置后重试';
  }
  if (/E404|404 Not Found|ERR_PNPM_NO_MATCHING_VERSION/iu.test(combined)) {
    return `企业内网源中未找到 ${GH_PACKAGE_NAME}，请检查 npm 源配置`;
  }
  if (/EACCES|EPERM|EBUSY/iu.test(combined)) {
    return '安装目录无写入权限或文件被占用，请关闭占用进程后重试';
  }
  const code = typeof result?.code === 'number' ? result.code : null;
  return code !== null ? `安装命令执行失败（退出码 ${code}），请检查 npm 源配置后重试` : '安装失败，请重试';
}

export function profileDirOf(ctx) {
  const profileContext = typeof ctx?.get === 'function' ? ctx.get('profileContext') : undefined;
  const dir = profileContext?.dir ?? profileContext?.profile?.dir;
  return typeof dir === 'string' && dir.trim() !== '' ? dir.trim() : null;
}

export function resolveInstallPlan({ ctx, packageName = GH_PACKAGE_NAME, env = process.env } = {}) {
  const profileContext = typeof ctx?.get === 'function' ? ctx.get('profileContext') : undefined;
  const profileDir = profileDirOf(ctx);
  const pm = profileContext?.packageManager;
  if (profileDir !== null && pm !== null && typeof pm === 'object' && typeof pm.command === 'string' && pm.command.trim() !== '') {
    const baseArgs = Array.isArray(pm.args) ? pm.args.filter((item) => typeof item === 'string') : [];
    const mergedEnv = { ...env, ...(pm.env && typeof pm.env === 'object' ? pm.env : {}) };
    const args = [...baseArgs, 'add', `--allow-build=${packageName}`, packageName];
    return { mode: 'profile-pm', cwd: profileDir, env: mergedEnv, ...commandInvocation(pm.command.trim(), args, mergedEnv) };
  }
  if (profileDir !== null) {
    const args = ['add', `--allow-build=${packageName}`, packageName];
    return { mode: 'profile-pnpm', cwd: profileDir, env, ...commandInvocation('pnpm', args, env) };
  }
  const args = ['install', '-g', packageName];
  return { mode: 'npm-global', cwd: undefined, env, ...commandInvocation('npm', args, env) };
}

/**
 * 构造 `@zyfp-cli/gh` 安装器。
 */
export function createCliInstaller(options = {}) {
  const {
    ctx = null,
    packageName = GH_PACKAGE_NAME,
    exec = runPackageCommand,
    onInstalled = null,
    isReady = ({ snapshot, selfcheck }) => snapshot?.entries?.cliPath?.spawnable === true && selfcheck?.ok !== false,
  } = options ?? {};

  let inFlight = null;

  return async function install() {
    if (inFlight !== null) {
      return { ok: false, code: 'INSTALL_IN_PROGRESS', message: '正在安装中，请稍候' };
    }
    inFlight = (async () => {
      const plan = resolveInstallPlan({ ctx, packageName });
      const result = await exec(plan.bin, plan.args, {
        ...(plan.cwd === undefined ? {} : { cwd: plan.cwd }),
        env: plan.env,
        timeout: INSTALL_TIMEOUT_MS,
        shell: false,
        windowsHide: true,
        ...(plan.windowsVerbatimArguments === true ? { windowsVerbatimArguments: true } : {}),
      });
      if (result?.code !== 0) {
        return { ok: false, code: 'GITEE_INSTALL_FAILED', message: classifyFailure(result) };
      }
      const outcome = typeof onInstalled === 'function' ? await onInstalled() : null;
      const snapshot = outcome && typeof outcome === 'object' && 'snapshot' in outcome ? outcome.snapshot : outcome;
      const selfcheck = outcome && typeof outcome === 'object' && 'selfcheck' in outcome ? outcome.selfcheck : null;
      if (outcome !== null && !isReady({ snapshot, selfcheck })) {
        return {
          ok: false,
          code: 'GITEE_INSTALL_INCOMPLETE',
          message: '安装已完成，但未检测到可用的 Gitee CLI 程序，请重试或手动指定路径',
          ...(snapshot ? { snapshot } : {}),
          ...(selfcheck ? { selfcheck } : {}),
        };
      }
      return {
        ok: true,
        ...(snapshot ? { snapshot } : {}),
        ...(selfcheck ? { selfcheck } : {}),
      };
    })();
    try {
      return await inFlight;
    } finally {
      inFlight = null;
    }
  };
}
