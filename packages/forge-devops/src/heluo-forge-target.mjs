/**
 * `heluo-forge` 命令行入口的只读定位与会话环境。
 *
 * `dop` / `gh` 的 `auth` 会在自己的进程里按名字调用 `heluo-forge`。插件拉起的子进程如果只
 * 继承宿主 PATH，图形宿主（双击启动的桌面版、IDE 内嵌终端之外的环境）常常没有
 * `~/.local/bin`，于是 CLI 报“找不到 heluo-forge”。这里在装配期做两件事：
 *
 *   1. 按 `HELUO_FORGE_BIN` → PATH → 平台默认位置定位入口；
 *   2. 把入口目录前置到子进程 PATH，并把宿主形态写进 `HELUO_FORGE_SESSION`。
 *
 * 只读：不启动子进程、不写用户配置、不改宿主 PATH。定位失败不阻塞插件装配，由装配层
 * 告警；错误只给原因码，不带本机绝对路径。
 *
 * 与 `@heluo/forge-gitee` 的同名文件逐字相同（r18 裁决 C：两包各自实现，根目录 parity 用例
 * 守住等价），任一侧漂移都会在 `tests/heluo-forge-target-parity.test.mjs` 变红。
 */
import { isSpawnableEntry } from './entry-form.mjs';
import { envValue, pathModuleFor } from './entry-path.mjs';
import { resolveCommandEntry } from './entry-resolve.mjs';

export const HELUO_FORGE_BIN = 'HELUO_FORGE_BIN';
export const HELUO_FORGE_SESSION = 'HELUO_FORGE_SESSION';
export const HELUO_FORGE_TARGET_KEYS = Object.freeze([HELUO_FORGE_BIN, HELUO_FORGE_SESSION]);

export const TARGET_REASONS = Object.freeze({
  INVALID_EXPLICIT: 'invalid-explicit',
  NOT_FOUND: 'not-found',
  NOT_SPAWNABLE: 'not-spawnable',
});


/**
 * 装配期告警文案：定位失败时给出产品与消费方，不携带本机绝对路径。
 * 定位成功返回 `null`（调用方无需判断）。
 */
export function formatHeluoForgeWarning(target, { product = 'forge', consumer = 'dop/gh' } = {}) {
  if (target !== null && typeof target === 'object' && target.ok === true) return null;
  const reason = target !== null && typeof target === 'object' && typeof target.reason === 'string'
    ? target.reason
    : TARGET_REASONS.NOT_FOUND;
  return `${product}: heluo-forge not found (${reason}); ${consumer} auth may fail`
    + ' — install the employee bundle or use the desktop tray "repair command line tools"';
}

const isWin32 = (platform) => platform === 'win32';

/**
 * 当前宿主形态：`HELUO_IAM_DESKTOP=1` 为 `desktop`，其余为 `web`。
 * 宿主的 `HELUO_IAM_DESKTOP` 由桌面壳或员工安装器设置；显式 `HELUO_FORGE_SESSION` 优先。
 * 非法值返回 `null`，调用方不得静默改成另一端。
 */
export function hostSessionOf(env, platform = process.platform) {
  const explicit = envValue(env, HELUO_FORGE_SESSION, platform);
  if (explicit !== undefined && explicit !== '') {
    return explicit === 'desktop' || explicit === 'web' ? explicit : null;
  }
  return envValue(env, 'HELUO_IAM_DESKTOP', platform) === '1' ? 'desktop' : 'web';
}

function statEntry(fs, file) {
  try {
    return fs.statSync(file);
  } catch {
    return null;
  }
}

function targetOf(bin, source, platform) {
  return { ok: true, bin, dir: pathModuleFor(platform).dirname(bin), source, platform };
}

function defaultEntry({ env, platform, homeDir }) {
  const pm = pathModuleFor(platform);
  if (isWin32(platform)) {
    const base = envValue(env, 'LOCALAPPDATA', platform);
    return typeof base === 'string' && base !== ''
      ? pm.join(base, 'HeluoForge-CLI', 'bin', 'heluo-forge.exe')
      : null;
  }
  const base = typeof homeDir === 'string' && homeDir !== ''
    ? homeDir
    : envValue(env, 'HOME', platform);
  return typeof base === 'string' && base !== ''
    ? pm.join(base, '.local', 'bin', 'heluo-forge')
    : null;
}

/**
 * 定位 `heluo-forge` 可执行入口。
 *
 * @param {object} options
 * @param {Record<string, string | undefined>} [options.env] 定位依据的环境（默认 `process.env`）
 * @param {string} [options.platform] 平台字符串，测试注入
 * @param {object} [options.fs] 同步 fs（`statSync`），测试注入
 * @param {string} [options.homeDir] 覆盖 HOME（macOS/Linux 默认位置）
 * @returns {{ok: true, bin: string, dir: string, source: string, platform: string}
 *   | {ok: false, reason: string, source: string}}
 */
export function resolveHeluoForgeTarget({
  env = process.env,
  platform = process.platform,
  fs = null,
  homeDir,
} = {}) {
  if (fs === null || fs === undefined || typeof fs.statSync !== 'function') {
    throw new TypeError('resolveHeluoForgeTarget 需要注入同步 fs（statSync）');
  }
  const explicit = envValue(env, HELUO_FORGE_BIN, platform);
  if (typeof explicit === 'string' && explicit.trim() !== '') {
    const bin = explicit.trim();
    if (!pathModuleFor(platform).isAbsolute(bin)) return { ok: false, reason: TARGET_REASONS.INVALID_EXPLICIT, source: 'explicit' };
    const stat = statEntry(fs, bin);
    if (stat === null) return { ok: false, reason: TARGET_REASONS.NOT_FOUND, source: 'explicit' };
    if (!isSpawnableEntry({ path: bin, platform, stat })) {
      return { ok: false, reason: TARGET_REASONS.NOT_SPAWNABLE, source: 'explicit' };
    }
    return targetOf(bin, 'explicit', platform);
  }

  const resolved = resolveCommandEntry({
    tool: 'heluo-forge',
    value: 'heluo-forge',
    platform,
    env,
    fs,
  });
  if (resolved.ok === true) {
    return targetOf(resolved.path, resolved.resolvedFrom == null ? 'path' : 'shim', platform);
  }

  const fallback = defaultEntry({ env, platform, homeDir });
  if (fallback === null) return { ok: false, reason: TARGET_REASONS.NOT_FOUND, source: 'default' };
  const stat = statEntry(fs, fallback);
  if (stat === null) return { ok: false, reason: TARGET_REASONS.NOT_FOUND, source: 'default' };
  if (!isSpawnableEntry({ path: fallback, platform, stat })) {
    return { ok: false, reason: TARGET_REASONS.NOT_SPAWNABLE, source: 'default' };
  }
  return targetOf(fallback, 'default', platform);
}

function pathKeyOf(env, platform) {
  if (isWin32(platform) && env !== null && typeof env === 'object') {
    const key = Object.keys(env).find((name) => name.toLowerCase() === 'path');
    if (key !== undefined) return key;
  }
  return 'PATH';
}

function prependPath(existing, dir, platform) {
  const delimiter = isWin32(platform) ? ';' : ':';
  const equal = isWin32(platform)
    ? (left, right) => left.toLowerCase() === right.toLowerCase()
    : (left, right) => left === right;
  const entries = typeof existing === 'string' && existing !== ''
    ? existing.split(delimiter).filter((entry) => entry !== '' && !equal(entry, dir))
    : [];
  return [dir, ...entries].join(delimiter);
}

/**
 * 生成子进程环境覆盖项：会话 + 已定位入口的 PATH 前置。
 * 未定位到入口时仍给会话；会话非法（`null`）时不给会话，保持 CLI 自己的默认选择。
 */
export function withHeluoForgeEnv({
  env = process.env,
  platform = process.platform,
  target = null,
  session = null,
} = {}) {
  const fixups = {};
  if (session === 'web' || session === 'desktop') fixups[HELUO_FORGE_SESSION] = session;
  if (target && target.ok === true) {
    fixups[HELUO_FORGE_BIN] = target.bin;
    const key = pathKeyOf(env, platform);
    const existing = envValue(env, key, platform);
    // 宿主没有 PATH 时不新建只有产品目录的 PATH：那会让子进程丢掉系统目录。
    // 固定入口由 HELUO_FORGE_BIN 承担，PATH 只做兼容兜底。
    if (typeof existing === 'string' && existing !== '') {
      fixups[key] = prependPath(existing, target.dir, platform);
    }
  }
  return fixups;
}
