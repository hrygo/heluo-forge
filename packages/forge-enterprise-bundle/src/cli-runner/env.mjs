/**
 * 受控 CLI 子进程环境变量白名单与覆写归一化内核（`@heluo/forge-enterprise-bundle/cli-runner/env`）。
 *
 * 零 `child_process`、零 `node:fs`、零隐式 `process.env` 读取：调用方显式传入来源环境，
 * 底座维护唯一一份基础运行态白名单（含系统变量、企业代理/CA 与桌面端 IAM 环回桥接变量
 * `HELUO_FORGE_IAM_URL` / `HELUO_FORGE_BIN` / `HELUO_IAM_DESKTOP`），各插件只通过
 * `extendEnvAllowlist` 追加自身声明的凭据键，彻底消除双侧基础白名单漂移。
 */

/** 跨企业 CLI 插件共用的运行态环境变量基础白名单（不含各插件专属凭据键）。 */
export const BASE_ENV_ALLOWLIST = Object.freeze([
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
  // 企业私有 CA / 证书目录（Go / libcurl 与 TLS 栈均读取这两个变量）。
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  // 桌面端 IAM 环回桥接地址、助手路径与桌面端模式标识（非凭据），供 heluo-forge / dop / gh 续期与无头模式使用。
  'HELUO_FORGE_IAM_URL',
  'HELUO_FORGE_BIN',
  'HELUO_IAM_DESKTOP',
]);

/**
 * 基于 `BASE_ENV_ALLOWLIST` 构造去重保序的冻结白名单（用于各插件追加自身凭据键）。
 *
 * @param {Iterable<string>} [extraKeys]
 * @returns {readonly string[]}
 */
export function extendEnvAllowlist(extraKeys = []) {
  const merged = [...BASE_ENV_ALLOWLIST];
  for (const key of extraKeys ?? []) {
    if (typeof key === 'string' && key.length > 0 && !merged.includes(key)) {
      merged.push(key);
    }
  }
  return Object.freeze(merged);
}

/**
 * 按白名单从显式环境对象筛选子进程变量。
 *
 * @param {Record<string, unknown> | null | undefined} sourceEnv
 * @param {Iterable<string>} [allowlist]
 * @param {{ omitEmpty?: boolean }} [options]
 * @returns {Record<string, string>}
 */
export function pickAllowlistedEnv(sourceEnv, allowlist = BASE_ENV_ALLOWLIST, { omitEmpty = false } = {}) {
  if (sourceEnv === null || sourceEnv === undefined || typeof sourceEnv !== 'object') {
    return {};
  }
  const picked = {};
  for (const key of allowlist) {
    const value = sourceEnv[key];
    if (typeof value !== 'string') continue;
    if (omitEmpty && value.length === 0) continue;
    picked[key] = value;
  }
  return picked;
}

/**
 * 归一化显式环境覆写项：忽略 `null` / `undefined`，非字符串值按调用方错误构造器直接拒绝。
 *
 * @param {unknown} env
 * @param {(message: string) => Error} [createError]
 * @param {string} [objectErrorMessage]
 * @returns {Record<string, string>}
 */
export function normalizeEnvOverrides(
  env,
  createError = (message) => new TypeError(message),
  objectErrorMessage = 'env 必须是对象（子进程环境覆盖项）',
) {
  if (env === null || env === undefined) return {};
  if (typeof env !== 'object') throw createError(objectErrorMessage);
  const overrides = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined || value === null) continue;
    if (typeof value !== 'string') throw createError(`env.${key} 必须是字符串`);
    overrides[key] = value;
  }
  return overrides;
}
