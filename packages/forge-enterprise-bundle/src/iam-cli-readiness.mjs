/**
 * IAM CLI（`@cli-tools/iam`）就绪状态（issue #1203 / #1267）。
 *
 * 严格依赖 `runtime-deps`（`forgeEnterpriseBase.deps.resolve('iam-cli')`）：
 * - 只关注工具是否已在运行期依赖目录中安装就绪，不探测登录态（不再执行 `iam auth status --json`）；
 * - 不回退 `.heluo-cli-toolchain.json`、`PATH` 或 `profile/node_modules/.bin`；
 * - 零子进程、零写盘、不读取凭据内容。
 */

export const IAM_CLI_PACKAGE = '@cli-tools/iam';

/** 就绪状态词表：仅表达安装就绪态。 */
export const IAM_CLI_STATES = Object.freeze({
  AVAILABLE: 'available',
  MISSING: 'missing',
});

const FIX_HINTS = Object.freeze({
  missing: '未检测到 IAM 运行期依赖；请点击顶部「检查更新」自动安装或稍后「重新检测」。',
});

/** 探测自身异常时的 fail-closed 结果，供 HTTP 层合并。 */
export function iamCliFailure(fix = FIX_HINTS.missing) {
  return Object.freeze({
    packageName: IAM_CLI_PACKAGE,
    state: IAM_CLI_STATES.MISSING,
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

function formatCheckedAt(now) {
  try {
    return new Date(now()).toISOString();
  } catch {
    return new Date(0).toISOString();
  }
}

/**
 * 当前 IAM CLI 安装就绪状态：仅从 `forgeEnterpriseBase.deps.resolve('iam-cli')` 解析。
 *
 * @param {{runtimeDeps?: object|null, now?: Function}} [options]
 * @returns {Promise<{packageName: string, state: string, ready: boolean, entry: string|null, source: string|null, version: string|null, identity: string|null, auth: null, fix: string|null, checkedAt: string}>}
 */
export async function iamCliReadiness({ runtimeDeps = null, now = () => new Date() } = {}) {
  const checkedAt = formatCheckedAt(now);
  if (typeof runtimeDeps?.resolve === 'function') {
    let resolved = null;
    try {
      resolved = runtimeDeps.resolve('iam-cli');
    } catch {
      resolved = null;
    }
    if (
      resolved?.ready === true
      && resolved.source === 'runtime-deps'
      && typeof resolved.binPath === 'string'
      && resolved.binPath !== ''
    ) {
      return Object.freeze({
        packageName: typeof resolved.packageName === 'string' && resolved.packageName !== ''
          ? resolved.packageName
          : IAM_CLI_PACKAGE,
        state: IAM_CLI_STATES.AVAILABLE,
        ready: true,
        entry: resolved.binPath,
        source: 'runtime-deps',
        version: typeof resolved.version === 'string' && resolved.version !== '' ? resolved.version : null,
        identity: 'verified',
        auth: null,
        fix: null,
        checkedAt,
      });
    }
  }

  return Object.freeze({
    packageName: IAM_CLI_PACKAGE,
    state: IAM_CLI_STATES.MISSING,
    ready: false,
    entry: null,
    source: null,
    version: null,
    identity: null,
    auth: null,
    fix: FIX_HINTS.missing,
    checkedAt,
  });
}
