/**
 * Teamflow 伴随包的受管安装与更新入口。
 *
 * 套件首次受管安装时由安装器离线写入 pending 状态；宿主启动后由此模块在后台异步
 * 执行一次受管安装，同时提供页面里的状态查询、安装/重试、检查更新、立即更新与
 * 自动更新偏好开关接口。包名和范围都来自套件清单，接口不接受调用方传入的包名或版本，
 * 因此它不是任意包的安装入口。
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  applyTeamflowHeadlessBlock,
  hasTeamflowHeadlessBlock,
  isTeamflowUiEscapeEnabled,
  PROFILE_PATCH_FILE,
  reconcileTeamflowHeadlessPatch,
  removeTeamflowHeadlessBlock,
  renderTeamflowHeadlessBlock,
  TEAMFLOW_HEADLESS_BEGIN,
  TEAMFLOW_HEADLESS_END,
  TEAMFLOW_HEADLESS_ENTRY_ID,
  TEAMFLOW_HOST_ENTRY_ID,
  TEAMFLOW_HOST_SUBPATH,
  TEAMFLOW_UI_ESCAPE_ENV,
} from './teamflow-headless.mjs';

export {
  applyTeamflowHeadlessBlock,
  hasTeamflowHeadlessBlock,
  isTeamflowUiEscapeEnabled,
  PROFILE_PATCH_FILE,
  reconcileTeamflowHeadlessPatch,
  removeTeamflowHeadlessBlock,
  renderTeamflowHeadlessBlock,
  TEAMFLOW_HEADLESS_BEGIN,
  TEAMFLOW_HEADLESS_END,
  TEAMFLOW_HEADLESS_ENTRY_ID,
  TEAMFLOW_HOST_ENTRY_ID,
  TEAMFLOW_HOST_SUBPATH,
  TEAMFLOW_UI_ESCAPE_ENV,
};

export const TEAMFLOW_PACKAGE = 'dsh-plugin-teamflow';
export const TEAMFLOW_RANGE = (() => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const range = manifest?.heluo?.companions?.find((item) => item?.name === TEAMFLOW_PACKAGE)?.version;
  if (typeof range !== 'string' || range === '') throw new Error('Teamflow 伴随包范围声明缺失');
  return range;
})();
// 安装循环逐版本下降时以范围的基数作下限；当前清单使用单一 caret 范围。
const TEAMFLOW_MIN_VERSION = TEAMFLOW_RANGE.replace(/^[^0-9]*/u, '').replace(/[<>=~^ ].*$/u, '');
export const TEAMFLOW_INSTALL_STATE_FILE = '.heluo-engineering-auto-companions.json';
export const TEAMFLOW_API_PREFIX = '/api/forge-engineering/teamflow';
export const TEAMFLOW_AUTO_INSTALL_DELAY_MS = 4000;
export const TEAMFLOW_AUTO_UPDATE_INTERVAL_MS = 6 * 60 * 60 * 1000;

const EXACT_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u;
const COMPARATOR = /^(>=|<=|>|<|=|\^|~)?\s*([0-9]+)(?:\.([0-9]+))?(?:\.([0-9]+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)?$/u;

const parseVersion = (value) => {
  if (typeof value !== 'string') return null;
  const match = EXACT_VERSION.exec(value);
  if (match === null) return null;
  return {
    major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]),
    prerelease: match[4] === undefined ? [] : match[4].split('.'),
  };
};
const compareVersion = (left, right) => {
  for (const key of ['major', 'minor', 'patch']) {
    if (left[key] !== right[key]) return left[key] < right[key] ? -1 : 1;
  }
  if (left.prerelease.length === 0 || right.prerelease.length === 0) return left.prerelease.length === right.prerelease.length ? 0 : (left.prerelease.length === 0 ? 1 : -1);
  for (let index = 0; index < Math.max(left.prerelease.length, right.prerelease.length); index += 1) {
    if (left.prerelease[index] === undefined) return -1;
    if (right.prerelease[index] === undefined) return 1;
    const a = left.prerelease[index];
    const b = right.prerelease[index];
    if (a === b) continue;
    if (/^\d+$/u.test(a) && /^\d+$/u.test(b)) return Number(a) < Number(b) ? -1 : 1;
    if (/^\d+$/u.test(a)) return -1;
    if (/^\d+$/u.test(b)) return 1;
    return a < b ? -1 : 1;
  }
  return 0;
};
const bound = (major, minor, patch, prerelease = []) => ({ major, minor, patch, prerelease });
const expandComparator = (token) => {
  if (token === '*' || token.toLowerCase() === 'x') return [{ operator: '>=', version: bound(0, 0, 0) }];
  const match = COMPARATOR.exec(token);
  if (match === null) return null;
  const operator = match[1] ?? '=';
  const major = Number(match[2]);
  const minor = match[3] === undefined ? null : Number(match[3]);
  const patch = match[4] === undefined ? null : Number(match[4]);
  const prerelease = match[5] === undefined ? [] : match[5].split('.');
  const lower = bound(major, minor ?? 0, patch ?? 0, prerelease);
  if (operator === '^') {
    const upper = major > 0 ? bound(major + 1, 0, 0)
      : (minor === null ? bound(1, 0, 0) : (minor > 0 ? bound(0, minor + 1, 0) : bound(0, 0, (patch ?? 0) + 1)));
    return [{ operator: '>=', version: lower }, { operator: '<', version: upper }];
  }
  if (operator === '~') return [{ operator: '>=', version: lower }, { operator: '<', version: minor === null ? bound(major + 1, 0, 0) : bound(major, minor + 1, 0) }];
  if (operator === '=' && (minor === null || patch === null)) return [{ operator: '>=', version: lower }, { operator: '<', version: minor === null ? bound(major + 1, 0, 0) : bound(major, minor + 1, 0) }];
  if (minor !== null && patch === null) {
    if (operator === '>=') return [{ operator: '>=', version: lower }];
    if (operator === '<') return [{ operator: '<', version: lower }];
    if (operator === '>') return [{ operator: '>=', version: bound(major, minor + 1, 0) }];
    if (operator === '<=') return [{ operator: '<', version: bound(major, minor + 1, 0) }];
  }
  return [{ operator, version: lower }];
};
const parseClause = (clause) => {
  const hyphen = /^(\S+)\s+-\s+(\S+)$/u.exec(clause);
  if (hyphen !== null) {
    const lower = parseVersion(hyphen[1]);
    const upper = parseVersion(hyphen[2]);
    return lower === null || upper === null ? null : [{ operator: '>=', version: lower }, { operator: '<=', version: upper }];
  }
  const tokens = clause.replace(/(>=|<=|>|<|=|\^|~)\s+/gu, '$1').split(/\s+/u).filter(Boolean);
  if (tokens.length === 0) return null;
  const expanded = [];
  for (const token of tokens) {
    const part = expandComparator(token);
    if (part === null) return null;
    expanded.push(...part);
  }
  return expanded;
};

/** 与安装器、companion-manifest 同一语义的 semver 范围判定。 */
export function versionSatisfiesRange(value, range) {
  const parsed = parseVersion(value);
  if (parsed === null || typeof range !== 'string') return false;
  return range.split('||').some((clause) => {
    const comparators = parseClause(clause.trim());
    if (comparators === null) return false;
    const allowed = comparators.every(({ operator, version: limit }) => {
      const order = compareVersion(parsed, limit);
      return operator === '>=' ? order >= 0 : operator === '<=' ? order <= 0 : operator === '>' ? order > 0 : operator === '<' ? order < 0 : order === 0;
    });
    if (!allowed || parsed.prerelease.length === 0) return allowed;
    return comparators.some(({ version: limit }) => limit.prerelease.length > 0 && limit.major === parsed.major && limit.minor === parsed.minor && limit.patch === parsed.patch);
  });
}

const statePath = (profileDir) => join(profileDir, TEAMFLOW_INSTALL_STATE_FILE);
const readState = (profileDir) => {
  try {
    const value = JSON.parse(readFileSync(statePath(profileDir), 'utf8'));
    return value?.schema === 1
      && value.package === TEAMFLOW_PACKAGE
      && value.range === TEAMFLOW_RANGE
      && typeof value.status === 'string'
      ? value
      : null;
  } catch {
    return null;
  }
};
const computeUpdateAvailable = (installedVersion, latestVersion) => {
  const installed = parseVersion(installedVersion);
  const latest = parseVersion(latestVersion);
  if (installed === null || latest === null) return false;
  return compareVersion(latest, installed) > 0;
};
const updateMetaFromStored = (stored, installedVersion = null) => {
  const autoUpdate = stored?.autoUpdate !== false;
  const latestVersion = typeof stored?.latestVersion === 'string' && parseVersion(stored.latestVersion) !== null
    ? stored.latestVersion
    : undefined;
  const lastCheckedAt = typeof stored?.lastCheckedAt === 'string' && stored.lastCheckedAt !== ''
    ? stored.lastCheckedAt
    : undefined;
  const updateAvailable = installedVersion !== null && latestVersion !== undefined
    ? computeUpdateAvailable(installedVersion, latestVersion)
    : false;
  return {
    autoUpdate,
    updateAvailable,
    ...(latestVersion === undefined ? {} : { latestVersion }),
    ...(lastCheckedAt === undefined ? {} : { lastCheckedAt }),
  };
};
const errorRecord = (code, detail = '', retryable = true) => ({
  code,
  ...(detail === '' ? {} : { detail: String(detail).slice(0, 240) }),
  retryable,
});
const safeMessage = (error) => {
  const raw = typeof error === 'string'
    ? error
    : (error?.diagnostic ?? error?.message ?? error?.code ?? '');
  return String(raw).replace(/\/\/[^\s/@]+@/gu, '//***@').slice(0, 240);
};
const safeRegistry = (value) => {
  try {
    const url = new URL(value);
    url.username = '';
    url.password = '';
    return `${url.origin}${url.pathname}`;
  } catch {
    return undefined;
  }
};

function baseResult(status) {
  return {
    ok: status === 'installed',
    status,
    package: TEAMFLOW_PACKAGE,
    range: TEAMFLOW_RANGE,
  };
}

function failure(status, error, extra = {}) {
  return {
    ...baseResult(status === 'installed' ? 'failed' : status),
    ok: false,
    ...extra,
    error,
  };
}

function infoFromList(list) {
  const found = Array.isArray(list) ? list.find((entry) => entry?.name === TEAMFLOW_PACKAGE) : null;
  return found && typeof found === 'object' ? found : null;
}

/**
 * 只读状态查询：宿主 PluginManager 优先；拿不到服务/结果时返回 unknown，绝不把
 * 无法确认当成缺失。已有安装状态记录只在「未安装」时用于解释失败。
 */
export async function teamflowStatus({ pluginManager, profileDir, startedBundles, now = () => new Date() } = {}) {
  const stored = typeof profileDir === 'string' && existsSync(statePath(profileDir)) ? readState(profileDir) : null;
  if (!pluginManager || typeof pluginManager.listBundles !== 'function') {
    return failure('unknown', errorRecord('manager-unavailable', 'PluginManager 服务不可用', true), updateMetaFromStored(stored));
  }
  let info;
  try {
    info = infoFromList(await pluginManager.listBundles({ names: [TEAMFLOW_PACKAGE] }));
  } catch (error) {
    return failure('unknown', errorRecord('status-unavailable', safeMessage(error), true), updateMetaFromStored(stored));
  }
  if (info !== null && info.installed === true) {
    const installedVersion = typeof info.version === 'string' ? info.version : null;
    if (info.enabled === false) {
      return {
        ...baseResult('disabled'),
        ...updateMetaFromStored(stored, installedVersion),
        installedVersion,
        resolvedVersion: installedVersion,
        ...(stored?.registry === undefined ? {} : { registry: stored.registry }),
      };
    }
    if (installedVersion === null || !versionSatisfiesRange(installedVersion, TEAMFLOW_RANGE)) {
      return {
        ...baseResult('incompatible'),
        ...updateMetaFromStored(stored, installedVersion),
        installedVersion,
        resolvedVersion: installedVersion,
        error: errorRecord('incompatible-version', installedVersion ?? '', false),
        ...(stored?.registry === undefined ? {} : { registry: stored.registry }),
      };
    }
    // The host only knows what it started with. A fresh process lists the new
    // bundle; an HMR-applied install recorded restartRequired: false. Anything
    // else is installed on disk but still needs a host restart to take effect.
    const started = Array.isArray(startedBundles) ? startedBundles.includes(TEAMFLOW_PACKAGE) : null;
    // 不在本次进程启动集合中即尚未生效（例如由外部装到磁盘）。仅当本次安装
    // 明确由 HMR 直接应用并记录了 restartRequired:false 时不需要重启。
    const restartRequired = started === true ? false
      : (started === false ? stored?.restartRequired !== false : stored?.restartRequired === true);
    return {
      ...baseResult('installed'),
      ...updateMetaFromStored(stored, installedVersion),
      installedVersion,
      resolvedVersion: installedVersion,
      source: 'npm',
      ...(restartRequired === undefined ? {} : { restartRequired }),
      ...(stored?.registry === undefined ? {} : { registry: stored.registry }),
      ...(stored?.updatedAt === undefined ? {} : { updatedAt: stored.updatedAt }),
    };
  }
  if (stored?.status === 'failed') {
    const error = stored.error ?? errorRecord('install-failed', '', stored.retryable !== false);
    return {
      ...baseResult('failed'),
      ...updateMetaFromStored(stored),
      ...(stored.resolvedVersion === undefined ? {} : { resolvedVersion: stored.resolvedVersion }),
      ...(stored.source === 'npm' ? { source: 'npm' } : {}),
      ...(stored.registry === undefined ? {} : { registry: stored.registry }),
      ...(stored.updatedAt === undefined ? {} : { updatedAt: stored.updatedAt }),
      error,
      retryable: error.retryable !== false && stored.retryable !== false,
    };
  }
  return {
    ...baseResult('not-installed'),
    ...updateMetaFromStored(stored),
  };
}

function writeFileAtomic(temporary, text, target) {
  writeFileSync(temporary, text, 'utf8');
  renameSync(temporary, target);
}

function writeState(profileDir, record, now) {
  if (typeof profileDir !== 'string' || profileDir === '') return false;
  try {
    const prev = existsSync(statePath(profileDir)) ? readState(profileDir) : null;
    const preserved = {};
    if (prev !== null) {
      if (typeof prev.autoUpdate === 'boolean') preserved.autoUpdate = prev.autoUpdate;
      if (typeof prev.latestVersion === 'string') preserved.latestVersion = prev.latestVersion;
      if (typeof prev.lastCheckedAt === 'string') preserved.lastCheckedAt = prev.lastCheckedAt;
    }
    const next = {
      schema: 1,
      package: TEAMFLOW_PACKAGE,
      range: TEAMFLOW_RANGE,
      source: 'npm',
      ...preserved,
      ...record,
      updatedAt: now().toISOString(),
    };
    const temporary = `${statePath(profileDir)}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
    writeFileAtomic(temporary, `${JSON.stringify(next, null, 2)}\n`, statePath(profileDir));
    return true;
  } catch {
    return false;
  }
}

function refusalError(refused, hadIncompatible) {
  const problem = refused?.problem ?? 'unknown';
  const detail = safeMessage(refused?.reason ?? '');
  if (problem === 'network') return errorRecord('registry-unavailable', detail, true);
  if (problem === 'not-found') {
    return hadIncompatible
      ? errorRecord('no-compatible-version', detail, true)
      : errorRecord('no-matching-version', detail, true);
  }
  if (problem === 'no-matching-version') return errorRecord('no-matching-version', detail, true);
  if (problem === 'invalid-spec') return errorRecord('invalid-spec', detail, true);
  if (problem === 'not-a-package' || problem === 'not-a-bundle') return errorRecord('invalid-package', detail, true);
  if (problem === 'already-installed') return errorRecord('already-installed', detail, true);
  return errorRecord('install-failed', detail, true);
}

function installFailureError(result) {
  const code = result?.error?.code;
  if (code === 'unexpected-package') return errorRecord('package-mismatch', safeMessage(result.error), true);
  if (code === 'not-bundle') return errorRecord('invalid-package', safeMessage(result.error), true);
  if (code === 'unsupported-platform') return errorRecord('unsupported-platform', safeMessage(result.error), true);
  const kind = result?.packageResult?.kind;
  if (result?.failedAt === 'registry' || code === 'registry-failed') {
    if (kind === 'integrity') return errorRecord('package-integrity', safeMessage(result.error), true);
    if (kind === 'not-found' || kind === 'no-matching-version') return errorRecord('no-matching-version', safeMessage(result.error), true);
    return errorRecord('registry-unavailable', safeMessage(result.error), true);
  }
  return errorRecord('install-failed', safeMessage(result.error), true);
}

/**
 * 查询 registry 并按范围安装固定伴随包。并发调用在同一个 service 内串行化；
 * 只允许套件声明的一个包名，始终由 PluginManager 处理版本与宿主兼容性。
 */
export function createTeamflowService({ resolvePluginManager, resolveProfileDir, resolveStartedBundles, now = () => new Date(), env = process.env, inspect, installBundle, listVersions, updateBundle } = {}) {
  let active = null;
  let headlessRestartPending = false;
  const manager = () => {
    try {
      return typeof resolvePluginManager === 'function' ? resolvePluginManager() : null;
    } catch {
      return null;
    }
  };
  const profileDir = () => {
    try {
      return typeof resolveProfileDir === 'function' ? resolveProfileDir() : null;
    } catch {
      return null;
    }
  };
  const startedBundles = () => {
    try {
      const value = typeof resolveStartedBundles === 'function' ? resolveStartedBundles() : undefined;
      return Array.isArray(value) ? value : undefined;
    } catch {
      return undefined;
    }
  };
  const syncHeadlessForStatus = (dir, observedStatus) => {
    if (typeof dir !== 'string' || dir === '') {
      return { ok: false, changed: false, active: false, reason: 'profile-unavailable' };
    }
    if (observedStatus === 'unknown' || observedStatus === 'installing') {
      return { ok: true, changed: false, skipped: true, reason: observedStatus };
    }
    const shouldBeHeadless = observedStatus === 'installed' && !isTeamflowUiEscapeEnabled(env);
    const outcome = reconcileTeamflowHeadlessPatch({ profileDir: dir, shouldBeHeadless });
    if (outcome.changed === true && observedStatus === 'installed') {
      headlessRestartPending = true;
    }
    return outcome;
  };
  const status = async () => {
    const current = await teamflowStatus({
      pluginManager: manager(),
      profileDir: profileDir(),
      startedBundles: startedBundles(),
      now,
    });
    if (active !== null) {
      return {
        ...baseResult('installing'),
        autoUpdate: current.autoUpdate,
        updateAvailable: current.updateAvailable,
        ...(current.latestVersion === undefined ? {} : { latestVersion: current.latestVersion }),
        ...(current.lastCheckedAt === undefined ? {} : { lastCheckedAt: current.lastCheckedAt }),
        ...(current.installedVersion === undefined ? {} : { installedVersion: current.installedVersion }),
      };
    }
    if (current.status === 'installed' && headlessRestartPending && current.restartRequired !== true) {
      return {
        ...current,
        restartRequired: true,
        restartReason: 'headless-patch-updated',
      };
    }
    return current;
  };
  const installInternal = async () => {
    const dir = profileDir();
    if (typeof dir !== 'string' || dir === '') {
      return failure('failed', errorRecord('profile-unavailable', '无法定位当前 profile 目录', true));
    }
    const current = await teamflowStatus({
      pluginManager: manager(), profileDir: dir, startedBundles: startedBundles(), now,
    });
    if (current.status !== 'not-installed' && current.status !== 'failed') return current;
    const pluginManager = manager();
    if (!pluginManager || typeof pluginManager.inspect !== 'function' || typeof pluginManager.installBundle !== 'function') {
      const error = errorRecord('manager-unavailable', 'PluginManager 服务不可用', true);
      writeState(dir, { status: 'failed', error, retryable: true }, now);
      return failure('failed', error);
    }
    if (existsSync(join(dir, 'node_modules', ...TEAMFLOW_PACKAGE.split('/')))) {
      const error = errorRecord('existing-installation', '检测到已有安装目录，未自动覆盖', false);
      writeState(dir, { status: 'failed', error, retryable: false }, now);
      return failure('failed', error);
    }
    const doInspect = typeof inspect === 'function' ? inspect : (spec) => pluginManager.inspect(spec);
    const doInstall = typeof installBundle === 'function'
      ? installBundle
      : (spec, options) => pluginManager.installBundle(spec, options);
    let below = null;
    let lastReason = null;
    const attempted = new Set();
    const incompatible = async (version, error, registry) => {
      lastReason = errorRecord('no-compatible-version', safeMessage(error), true);
      const parsed = parseVersion(version);
      const minimum = parseVersion(TEAMFLOW_MIN_VERSION);
      if (parsed === null || minimum === null || compareVersion(parsed, minimum) <= 0) return null;
      below = version;
      return lastReason;
    };
    for (;;) {
      const constraint = below === null ? TEAMFLOW_RANGE : `${TEAMFLOW_RANGE} <${below}`;
      let inspected;
      try {
        inspected = await doInspect(`${TEAMFLOW_PACKAGE}@${constraint}`);
      } catch (error) {
        const failureError = errorRecord('registry-unavailable', safeMessage(error), true);
        writeState(dir, { status: 'failed', error: failureError, retryable: true }, now);
        return failure('failed', failureError);
      }
      if (inspected?.status !== 'accepted' || inspected.bundle !== true) {
        if (inspected?.problem === 'already-installed') {
          const observed = await teamflowStatus({
            pluginManager: manager(), profileDir: dir, startedBundles: startedBundles(), now,
          });
          if (observed.status !== 'not-installed' && observed.status !== 'failed') return observed;
        }
        const hadIncompatible = below !== null;
        let error;
        if (inspected?.status === 'accepted') {
          error = errorRecord('invalid-package', '宿主返回的元数据不是可安装的 bundle', true);
        } else if (hadIncompatible && (inspected?.problem === 'not-found' || inspected?.problem === 'no-matching-version' || inspected?.problem === 'invalid-spec' || inspected?.problem === 'unknown')) {
          error = lastReason ?? errorRecord('no-compatible-version', safeMessage(inspected?.reason), true);
        } else {
          error = refusalError(inspected, hadIncompatible);
        }
        writeState(dir, { status: 'failed', error, retryable: error.retryable }, now);
        return failure('failed', error);
      }
      const version = inspected.version;
      const parsedVersion = parseVersion(version);
      if (parsedVersion === null) {
        const error = errorRecord('invalid-package', '', true);
        writeState(dir, { status: 'failed', error, retryable: true }, now);
        return failure('failed', error);
      }
      const lowerThanBelow = below === null || compareVersion(parsedVersion, parseVersion(below)) < 0;
      if (!versionSatisfiesRange(version, TEAMFLOW_RANGE) || !lowerThanBelow) {
        const error = lastReason ?? errorRecord('invalid-package', '', true);
        writeState(dir, { status: 'failed', error, retryable: true }, now);
        return failure('failed', error);
      }
      if (attempted.has(version)) {
        const error = lastReason ?? errorRecord('invalid-package', '', true);
        writeState(dir, { status: 'failed', error, retryable: true }, now);
        return failure('failed', error);
      }
      attempted.add(version);
      const registry = safeRegistry(inspected.registry);
      const written = (record) => writeState(dir, {
        ...record,
        ...(registry === undefined ? {} : { registry }),
        resolvedVersion: version,
      }, now);
      let result;
      try {
        result = await doInstall(`${TEAMFLOW_PACKAGE}@${version}`, {
          saveExact: true,
          expected: { name: TEAMFLOW_PACKAGE, version },
          ...(inspected.registry ? { registry: inspected.registry } : {}),
        });
      } catch (error) {
        if (error?.code === 'incompatible-version') {
          const retry = await incompatible(version, error, registry);
          if (retry !== null) continue;
          const failureError = lastReason ?? errorRecord('no-compatible-version', safeMessage(error), true);
          written({ status: 'failed', error: failureError, retryable: true });
          return failure('failed', failureError, {
            resolvedVersion: version,
            ...(registry === undefined ? {} : { registry, source: 'npm' }),
          });
        }
        const failureError = errorRecord('install-failed', safeMessage(error), true);
        written({ status: 'failed', error: failureError, retryable: true });
        return failure('failed', failureError, {
          resolvedVersion: version,
          ...(registry === undefined ? {} : { registry, source: 'npm' }),
        });
      }
      if (result?.application === 'failed') {
        if (result.error?.code === 'incompatible-version') {
          const retry = await incompatible(version, result.error, registry);
          if (retry !== null) continue;
          const failureError = lastReason ?? errorRecord('no-compatible-version', safeMessage(result.error), true);
          written({ status: 'failed', error: failureError, retryable: true });
          return failure('failed', failureError, {
            resolvedVersion: version,
            ...(registry === undefined ? {} : { registry, source: 'npm' }),
          });
        }
        const error = installFailureError(result);
        written({ status: 'failed', error, retryable: true });
        return failure('failed', error, {
          resolvedVersion: version,
          ...(registry === undefined ? {} : { registry, source: 'npm' }),
        });
      }
      if (result?.application === 'cancelled' || result?.application === 'overridden') {
        const error = errorRecord('install-cancelled', '', true);
        written({ status: 'failed', error, retryable: true });
        return failure('failed', error, {
          resolvedVersion: version,
          ...(registry === undefined ? {} : { registry, source: 'npm' }),
        });
      }
      const verified = await teamflowStatus({
        pluginManager: manager(), profileDir: dir, startedBundles: startedBundles(), now,
      });
      if (verified.status !== 'installed' && verified.status !== 'disabled') {
        const error = errorRecord('verification-failed', verified.error?.detail ?? '', true);
        written({ status: 'failed', error, retryable: true });
        return failure('failed', error, {
          resolvedVersion: version,
          ...(registry === undefined ? {} : { registry, source: 'npm' }),
        });
      }
      const headless = syncHeadlessForStatus(dir, verified.status);
      const headlessChanged = verified.status === 'installed' && headless.changed === true;
      const requiresRestart = result.application === 'restart-required' || headlessChanged;
      const restartReason = result.application === 'restart-required' && typeof result.restartReason === 'string'
        ? result.restartReason
        : (headlessChanged ? 'headless-patch-updated' : undefined);
      const installedVersion = verified.installedVersion ?? version;
      written({
        status: 'installed',
        installedVersion,
        latestVersion: installedVersion,
        lastCheckedAt: now().toISOString(),
        resolvedAt: now().toISOString(),
        error: null,
        retryable: false,
        restartRequired: requiresRestart,
      });
      return {
        ...verified,
        ok: verified.status === 'installed',
        resolvedVersion: installedVersion,
        latestVersion: installedVersion,
        updateAvailable: false,
        source: 'npm',
        ...(registry === undefined ? {} : { registry }),
        restartRequired: requiresRestart,
        ...(requiresRestart && restartReason !== undefined
          ? { restartReason }
          : {}),
      };
    }
  };
  const install = () => {
    if (active !== null) return Promise.resolve({ ...baseResult('installing'), ok: false });
    const run = installInternal().finally(() => { active = null; });
    active = run;
    return run;
  };
  const selectCompatibleNewerVersions = (versions, installedVersion) => {
    if (!Array.isArray(versions)) return [];
    const installedParsed = parseVersion(installedVersion);
    return versions
      .filter((item) => {
        if (!item || item.bundle !== true || item.incompatible) return false;
        const parsed = parseVersion(item.version);
        if (parsed === null || !versionSatisfiesRange(item.version, TEAMFLOW_RANGE)) return false;
        return installedParsed === null || compareVersion(parsed, installedParsed) > 0;
      })
      .sort((a, b) => compareVersion(parseVersion(b.version), parseVersion(a.version)));
  };
  const setAutoUpdate = async (enabled) => {
    if (typeof enabled !== 'boolean') {
      return { ok: false, error: errorRecord('invalid-argument', 'autoUpdate must be boolean', false) };
    }
    const dir = profileDir();
    const current = await teamflowStatus({
      pluginManager: manager(), profileDir: dir, startedBundles: startedBundles(), now,
    });
    if (typeof dir === 'string' && dir !== '') {
      const prev = existsSync(statePath(dir)) ? readState(dir) : null;
      writeState(dir, {
        ...(prev ?? { status: current.status === 'installed' ? 'installed' : 'idle', error: null, retryable: false }),
        autoUpdate: enabled,
      }, now);
    }
    if (enabled === true && current.status === 'installed' && active === null) {
      void maybeAutoUpdate().catch(() => {});
    }
    return {
      ...current,
      ok: true,
      autoUpdate: enabled,
    };
  };
  const checkUpdate = async () => {
    const dir = profileDir();
    const checkedAt = now().toISOString();
    const current = await teamflowStatus({
      pluginManager: manager(), profileDir: dir, startedBundles: startedBundles(), now,
    });
    const pluginManager = manager();
    const doListVersions = typeof listVersions === 'function'
      ? listVersions
      : (typeof pluginManager?.listVersions === 'function'
        ? (name, options) => pluginManager.listVersions(name, options)
        : null);
    if (current.status === 'installed' && doListVersions !== null) {
      let listed;
      try {
        listed = await doListVersions(TEAMFLOW_PACKAGE);
      } catch (error) {
        return {
          ...current,
          ok: false,
          checkStatus: 'error',
          lastCheckedAt: checkedAt,
          error: errorRecord('registry-unavailable', safeMessage(error), true),
        };
      }
      if (listed?.status !== 'listed') {
        return {
          ...current,
          ok: false,
          checkStatus: 'error',
          lastCheckedAt: checkedAt,
          error: refusalError(listed, false),
        };
      }
      const candidates = selectCompatibleNewerVersions(listed.versions, current.installedVersion);
      const latestVersion = candidates.length > 0 ? candidates[0].version : current.installedVersion;
      const updateAvailable = candidates.length > 0;
      if (typeof dir === 'string' && dir !== '') {
        const prev = existsSync(statePath(dir)) ? readState(dir) : null;
        writeState(dir, {
          ...(prev ?? { status: 'installed', installedVersion: current.installedVersion, error: null, retryable: false }),
          latestVersion,
          lastCheckedAt: checkedAt,
        }, now);
      }
      return {
        ...current,
        ok: true,
        checkStatus: updateAvailable ? 'update-available' : 'up-to-date',
        latestVersion,
        updateAvailable,
        lastCheckedAt: checkedAt,
      };
    }
    const doInspect = typeof inspect === 'function'
      ? inspect
      : (typeof pluginManager?.inspect === 'function' ? (spec) => pluginManager.inspect(spec) : null);
    if (doInspect === null) {
      return {
        ...current,
        ok: false,
        checkStatus: 'error',
        lastCheckedAt: checkedAt,
        error: errorRecord('manager-unavailable', 'PluginManager 服务不可用', true),
      };
    }
    let inspected;
    try {
      inspected = await doInspect(`${TEAMFLOW_PACKAGE}@${TEAMFLOW_RANGE}`);
    } catch (error) {
      return {
        ...current,
        ok: false,
        checkStatus: 'error',
        lastCheckedAt: checkedAt,
        error: errorRecord('registry-unavailable', safeMessage(error), true),
      };
    }
    if (inspected?.status !== 'accepted' || inspected.bundle !== true) {
      const err = inspected?.status === 'accepted'
        ? errorRecord('invalid-package', '宿主返回的元数据不是可安装的 bundle', true)
        : refusalError(inspected, false);
      return {
        ...current,
        ok: false,
        checkStatus: 'error',
        lastCheckedAt: checkedAt,
        error: err,
      };
    }
    const latestVersion = inspected.version;
    if (parseVersion(latestVersion) === null || !versionSatisfiesRange(latestVersion, TEAMFLOW_RANGE)) {
      return {
        ...current,
        ok: false,
        checkStatus: 'error',
        lastCheckedAt: checkedAt,
        error: errorRecord('invalid-package', '', true),
      };
    }
    const updateAvailable = current.status === 'installed'
      ? computeUpdateAvailable(current.installedVersion, latestVersion)
      : false;
    if (typeof dir === 'string' && dir !== '') {
      const prev = existsSync(statePath(dir)) ? readState(dir) : null;
      writeState(dir, {
        ...(prev ?? { status: current.status === 'installed' ? 'installed' : 'idle', error: null, retryable: false }),
        latestVersion,
        lastCheckedAt: checkedAt,
      }, now);
    }
    return {
      ...current,
      ok: true,
      checkStatus: updateAvailable ? 'update-available' : 'up-to-date',
      latestVersion,
      updateAvailable,
      lastCheckedAt: checkedAt,
    };
  };
  const updateInternal = async () => {
    const dir = profileDir();
    if (typeof dir !== 'string' || dir === '') {
      return failure('failed', errorRecord('profile-unavailable', '无法定位当前 profile 目录', true));
    }
    const current = await teamflowStatus({
      pluginManager: manager(), profileDir: dir, startedBundles: startedBundles(), now,
    });
    if (current.status === 'not-installed' || current.status === 'failed') {
      return installInternal();
    }
    if (current.status !== 'installed') {
      return { ...current, ok: false };
    }
    const pluginManager = manager();
    const doListVersions = typeof listVersions === 'function'
      ? listVersions
      : (typeof pluginManager?.listVersions === 'function'
        ? (name, options) => pluginManager.listVersions(name, options)
        : null);
    const doUpdateBundle = typeof updateBundle === 'function'
      ? updateBundle
      : (typeof pluginManager?.updateBundle === 'function'
        ? (name, version, options) => pluginManager.updateBundle(name, version, options)
        : null);
    if (doListVersions !== null && doUpdateBundle !== null) {
      let listed;
      try {
        listed = await doListVersions(TEAMFLOW_PACKAGE);
      } catch (error) {
        return {
          ...current,
          ok: false,
          updateStatus: 'error',
          error: errorRecord('registry-unavailable', safeMessage(error), true),
        };
      }
      if (listed?.status !== 'listed') {
        return {
          ...current,
          ok: false,
          updateStatus: 'error',
          error: refusalError(listed, false),
        };
      }
      const candidates = selectCompatibleNewerVersions(listed.versions, current.installedVersion);
      if (candidates.length === 0) {
        const checkedAt = now().toISOString();
        const prev = existsSync(statePath(dir)) ? readState(dir) : null;
        writeState(dir, {
          ...(prev ?? { status: 'installed', installedVersion: current.installedVersion, error: null, retryable: false }),
          latestVersion: current.installedVersion,
          lastCheckedAt: checkedAt,
        }, now);
        return {
          ...current,
          ok: true,
          updateStatus: 'up-to-date',
          latestVersion: current.installedVersion,
          updateAvailable: false,
          lastCheckedAt: checkedAt,
        };
      }
      const rawRegistry = typeof listed.registry === 'string' && listed.registry !== '' ? listed.registry : undefined;
      const registry = safeRegistry(rawRegistry);
      let lastReason = null;
      for (const candidate of candidates) {
        const version = candidate.version;
        let updated;
        try {
          updated = await doUpdateBundle(TEAMFLOW_PACKAGE, version, rawRegistry ? { registry: rawRegistry } : undefined);
        } catch (error) {
          if (error?.code === 'incompatible-version') {
            lastReason = errorRecord('no-compatible-version', safeMessage(error), true);
            continue;
          }
          return {
            ...current,
            ok: false,
            updateStatus: 'error',
            error: errorRecord('install-failed', safeMessage(error), true),
          };
        }
        const result = updated?.result ?? updated;
        if (result?.application === 'failed') {
          if (result.error?.code === 'incompatible-version') {
            lastReason = errorRecord('no-compatible-version', safeMessage(result.error), true);
            continue;
          }
          return {
            ...current,
            ok: false,
            updateStatus: 'error',
            error: installFailureError(result),
          };
        }
        if (result?.application === 'cancelled' || result?.application === 'overridden') {
          return {
            ...current,
            ok: false,
            updateStatus: 'error',
            error: errorRecord('install-cancelled', '', true),
          };
        }
        const verified = await teamflowStatus({
          pluginManager: manager(), profileDir: dir, startedBundles: startedBundles(), now,
        });
        const headless = syncHeadlessForStatus(dir, verified.status);
        const headlessChanged = verified.status === 'installed' && headless.changed === true;
        const requiresRestart = result?.application === 'restart-required' || headlessChanged;
        const restartReason = result?.application === 'restart-required' && typeof result?.restartReason === 'string'
          ? result.restartReason
          : (headlessChanged ? 'headless-patch-updated' : undefined);
        const nextVersion = verified.installedVersion ?? version;
        const checkedAt = now().toISOString();
        writeState(dir, {
          status: 'installed',
          installedVersion: nextVersion,
          resolvedVersion: nextVersion,
          latestVersion: nextVersion,
          lastCheckedAt: checkedAt,
          resolvedAt: checkedAt,
          ...(registry === undefined ? {} : { registry }),
          error: null,
          retryable: false,
          restartRequired: requiresRestart,
        }, now);
        return {
          ...verified,
          ok: verified.status === 'installed',
          updateStatus: 'updated',
          updatedFrom: current.installedVersion,
          installedVersion: nextVersion,
          resolvedVersion: nextVersion,
          latestVersion: nextVersion,
          updateAvailable: false,
          lastCheckedAt: checkedAt,
          source: 'npm',
          ...(registry === undefined ? {} : { registry }),
          restartRequired: requiresRestart,
          ...(requiresRestart && restartReason !== undefined
            ? { restartReason }
            : {}),
        };
      }
      return {
        ...current,
        ok: false,
        updateStatus: 'error',
        error: lastReason ?? errorRecord('no-compatible-version', '', true),
      };
    }
    const doInspect = typeof inspect === 'function'
      ? inspect
      : (typeof pluginManager?.inspect === 'function' ? (spec) => pluginManager.inspect(spec) : null);
    const doInstall = typeof installBundle === 'function'
      ? installBundle
      : (typeof pluginManager?.installBundle === 'function'
        ? (spec, options) => pluginManager.installBundle(spec, options)
        : null);
    if (doInspect === null || doInstall === null) {
      return {
        ...current,
        ok: false,
        updateStatus: 'error',
        error: errorRecord('manager-unavailable', 'PluginManager 服务不可用', true),
      };
    }
    const installedParsed = parseVersion(current.installedVersion);
    let below = null;
    let lastReason = null;
    const attempted = new Set();
    for (;;) {
      const constraint = below === null ? TEAMFLOW_RANGE : `${TEAMFLOW_RANGE} <${below}`;
      let inspected;
      try {
        inspected = await doInspect(`${TEAMFLOW_PACKAGE}@${constraint}`);
      } catch (error) {
        return {
          ...current,
          ok: false,
          updateStatus: 'error',
          error: errorRecord('registry-unavailable', safeMessage(error), true),
        };
      }
      if (inspected?.status !== 'accepted' || inspected.bundle !== true) {
        const err = inspected?.status === 'accepted'
          ? errorRecord('invalid-package', '宿主返回的元数据不是可安装的 bundle', true)
          : refusalError(inspected, below !== null);
        return {
          ...current,
          ok: false,
          updateStatus: 'error',
          error: lastReason ?? err,
        };
      }
      const version = inspected.version;
      const parsedVersion = parseVersion(version);
      if (parsedVersion === null || !versionSatisfiesRange(version, TEAMFLOW_RANGE)) {
        return {
          ...current,
          ok: false,
          updateStatus: 'error',
          error: errorRecord('invalid-package', '', true),
        };
      }
      if (installedParsed !== null && compareVersion(parsedVersion, installedParsed) <= 0) {
        const checkedAt = now().toISOString();
        const prev = existsSync(statePath(dir)) ? readState(dir) : null;
        writeState(dir, {
          ...(prev ?? { status: 'installed', installedVersion: current.installedVersion, error: null, retryable: false }),
          latestVersion: current.installedVersion,
          lastCheckedAt: checkedAt,
        }, now);
        return {
          ...current,
          ok: true,
          updateStatus: 'up-to-date',
          latestVersion: current.installedVersion,
          updateAvailable: false,
          lastCheckedAt: checkedAt,
        };
      }
      if (attempted.has(version)) {
        return {
          ...current,
          ok: false,
          updateStatus: 'error',
          error: lastReason ?? errorRecord('invalid-package', '', true),
        };
      }
      attempted.add(version);
      const registry = safeRegistry(inspected.registry);
      let result;
      try {
        result = await doInstall(`${TEAMFLOW_PACKAGE}@${version}`, {
          saveExact: true,
          expected: { name: TEAMFLOW_PACKAGE, version },
          ...(inspected.registry ? { registry: inspected.registry } : {}),
        });
      } catch (error) {
        if (error?.code === 'incompatible-version') {
          lastReason = errorRecord('no-compatible-version', safeMessage(error), true);
          below = version;
          continue;
        }
        return {
          ...current,
          ok: false,
          updateStatus: 'error',
          error: errorRecord('install-failed', safeMessage(error), true),
        };
      }
      if (result?.application === 'failed') {
        if (result.error?.code === 'incompatible-version') {
          lastReason = errorRecord('no-compatible-version', safeMessage(result.error), true);
          below = version;
          continue;
        }
        return {
          ...current,
          ok: false,
          updateStatus: 'error',
          error: installFailureError(result),
        };
      }
      if (result?.application === 'cancelled' || result?.application === 'overridden') {
        return {
          ...current,
          ok: false,
          updateStatus: 'error',
          error: errorRecord('install-cancelled', '', true),
        };
      }
      const verified = await teamflowStatus({
        pluginManager: manager(), profileDir: dir, startedBundles: startedBundles(), now,
      });
      const headless = syncHeadlessForStatus(dir, verified.status);
      const headlessChanged = verified.status === 'installed' && headless.changed === true;
      const requiresRestart = result.application === 'restart-required' || headlessChanged;
      const restartReason = result.application === 'restart-required' && typeof result.restartReason === 'string'
        ? result.restartReason
        : (headlessChanged ? 'headless-patch-updated' : undefined);
      const nextVersion = verified.installedVersion ?? version;
      const checkedAt = now().toISOString();
      writeState(dir, {
        status: 'installed',
        installedVersion: nextVersion,
        resolvedVersion: nextVersion,
        latestVersion: nextVersion,
        lastCheckedAt: checkedAt,
        resolvedAt: checkedAt,
        ...(registry === undefined ? {} : { registry }),
        error: null,
        retryable: false,
        restartRequired: requiresRestart,
      }, now);
      return {
        ...verified,
        ok: verified.status === 'installed',
        updateStatus: 'updated',
        updatedFrom: current.installedVersion,
        installedVersion: nextVersion,
        resolvedVersion: nextVersion,
        latestVersion: nextVersion,
        updateAvailable: false,
        lastCheckedAt: checkedAt,
        source: 'npm',
        ...(registry === undefined ? {} : { registry }),
        restartRequired: requiresRestart,
        ...(requiresRestart && restartReason !== undefined
          ? { restartReason }
          : {}),
      };
    }
  };
  const update = () => {
    if (active !== null) return Promise.resolve({ ...baseResult('installing'), ok: false, updating: true });
    const run = updateInternal().finally(() => { active = null; });
    active = run;
    return run;
  };
  /**
   * 仅当安装脚本在首次安装时登记了 pending 状态时，在宿主启动后异步触发一次受管安装。
   * 已有安装/停用/不兼容或存在残留目录时一律跳过并消费 pending，避免后续启动重复联网。
   */
  const maybeAutoInstall = async () => {
    const dir = profileDir();
    if (typeof dir !== 'string' || dir === '') return { triggered: false, reason: 'profile-unavailable' };
    const stored = existsSync(statePath(dir)) ? readState(dir) : null;
    if (stored?.status !== 'pending') return { triggered: false, reason: 'not-pending' };
    if (active !== null) return { triggered: false, reason: 'installing' };
    const pluginManager = manager();
    if (!pluginManager || typeof pluginManager.listBundles !== 'function'
      || typeof pluginManager.inspect !== 'function' || typeof pluginManager.installBundle !== 'function') {
      return { triggered: false, reason: 'manager-unavailable' };
    }
    const current = await teamflowStatus({
      pluginManager, profileDir: dir, startedBundles: startedBundles(), now,
    });
    if (current.status !== 'not-installed') {
      syncHeadlessForStatus(dir, current.status);
      if (current.status === 'installed' || current.status === 'disabled' || current.status === 'incompatible') {
        writeState(dir, {
          status: 'skipped',
          reason: current.status,
          error: null,
          retryable: false,
        }, now);
      }
      return { triggered: false, reason: current.status };
    }
    if (existsSync(join(dir, 'node_modules', ...TEAMFLOW_PACKAGE.split('/')))) {
      writeState(dir, {
        status: 'skipped',
        reason: 'existing-installation',
        error: null,
        retryable: false,
      }, now);
      return { triggered: false, reason: 'existing-installation' };
    }
    const result = await install();
    return { triggered: true, result };
  };
  const reconcileHeadless = async () => {
    const dir = profileDir();
    if (typeof dir !== 'string' || dir === '') {
      return { ok: false, changed: false, active: false, reason: 'profile-unavailable' };
    }
    if (active !== null) {
      return { ok: true, changed: false, skipped: true, reason: 'installing' };
    }
    const current = await teamflowStatus({
      pluginManager: manager(), profileDir: dir, startedBundles: startedBundles(), now,
    });
    const outcome = syncHeadlessForStatus(dir, current.status);
    if (outcome.changed === true && current.status === 'installed') {
      const prev = existsSync(statePath(dir)) ? readState(dir) : null;
      if (prev !== null) {
        writeState(dir, { ...prev, restartRequired: true }, now);
      }
    }
    return { ...outcome, status: current.status };
  };
  const maybeAutoUpdate = async () => {
    const dir = profileDir();
    if (typeof dir !== 'string' || dir === '') return { triggered: false, reason: 'profile-unavailable' };
    const stored = existsSync(statePath(dir)) ? readState(dir) : null;
    if (stored?.autoUpdate === false) return { triggered: false, reason: 'auto-update-disabled' };
    if (active !== null) return { triggered: false, reason: 'installing' };
    const current = await teamflowStatus({
      pluginManager: manager(), profileDir: dir, startedBundles: startedBundles(), now,
    });
    if (current.status !== 'installed') return { triggered: false, reason: current.status };
    const checked = await checkUpdate();
    if (!checked.ok) return { triggered: false, reason: 'check-failed', error: checked.error };
    if (checked.updateAvailable !== true) return { triggered: false, reason: 'up-to-date' };
    const result = await update();
    return { triggered: true, result };
  };
  return {
    status,
    install,
    checkUpdate,
    update,
    setAutoUpdate,
    maybeAutoInstall,
    maybeAutoUpdate,
    reconcileHeadless,
    isInstalling: () => active !== null,
  };
}

function respond(res, status, payload) {
  const body = JSON.stringify(payload);
  res.statusCode = status;
  res.setHeader?.('content-type', 'application/json; charset=utf-8');
  res.setHeader?.('cache-control', 'no-store');
  res.end(body);
}

async function readJsonBody(req) {
  if (req?.body !== undefined && req.body !== null) {
    if (typeof req.body === 'object') return req.body;
    if (typeof req.body === 'string') {
      try { return JSON.parse(req.body); } catch { return null; }
    }
  }
  if (typeof req?.[Symbol.asyncIterator] === 'function') {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      size += buf.length;
      if (size > 4096) return null;
      chunks.push(buf);
    }
    if (chunks.length === 0) return {};
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return null; }
  }
  return {};
}

function resolveSubpath(req) {
  const raw = typeof req?.url === 'string' ? req.url : '';
  const pathname = raw.split('?')[0];
  if (pathname.startsWith(TEAMFLOW_API_PREFIX)) {
    return pathname.slice(TEAMFLOW_API_PREFIX.length).replace(/^\/+|\/+$/gu, '');
  }
  return pathname.replace(/^\/+|\/+$/gu, '');
}

/** 同源路由：GET 状态，POST 安装/重试/检查更新/立即更新/自动更新开关；请求体不能指定包名或范围。 */
export function createTeamflowHandler(service) {
  return async (req, res) => {
    try {
      const method = String(req?.method ?? 'GET').toUpperCase();
      const subpath = resolveSubpath(req);
      if (method === 'GET') {
        respond(res, 200, await service.status());
        return;
      }
      if (method === 'POST') {
        if (subpath === 'check-update' && typeof service.checkUpdate === 'function') {
          respond(res, 200, await service.checkUpdate());
          return;
        }
        if (subpath === 'update' && typeof service.update === 'function') {
          const result = await service.update();
          respond(res, result.status === 'installing' ? 409 : 200, result);
          return;
        }
        if (subpath === 'auto-update' && typeof service.setAutoUpdate === 'function') {
          const body = await readJsonBody(req);
          if (!body || typeof body.enabled !== 'boolean') {
            respond(res, 400, { ok: false, error: { code: 'invalid-argument', retryable: false } });
            return;
          }
          respond(res, 200, await service.setAutoUpdate(body.enabled));
          return;
        }
        const result = await service.install();
        respond(res, result.status === 'installing' ? 409 : 200, result);
        return;
      }
      res.setHeader?.('allow', 'GET, POST');
      respond(res, 405, { ok: false, status: 'method-not-allowed' });
    } catch {
      respond(res, 500, { ok: false, status: 'unknown', error: { code: 'internal-error', retryable: true } });
    }
  };
}

const readContextService = (target, key) => {
  if (target === null || target === undefined) return undefined;
  // Cordis Context 在未声明 inject 时直接读取 ctx.<service> 会抛错；有 get() 时只走 get()。
  if (typeof target.get === 'function') return target.get(key);
  return target[key];
};

/** 把路由接到当前 profile；webServer/pluginManager 缺失时只是没有 HTTP 入口。 */
export function registerTeamflowRoute(ctx, { autoInstallDelayMs = TEAMFLOW_AUTO_INSTALL_DELAY_MS, autoUpdateIntervalMs = TEAMFLOW_AUTO_UPDATE_INTERVAL_MS, env = process.env } = {}) {
  const service = createTeamflowService({
    resolvePluginManager: () => readContextService(ctx, 'pluginManager'),
    resolveProfileDir: () => readContextService(ctx, 'profileContext')?.dir,
    resolveStartedBundles: () => readContextService(ctx, 'profileContext')?.startedBundles,
    env,
  });
  const delayMs = Number.isFinite(autoInstallDelayMs) && autoInstallDelayMs >= 0 ? autoInstallDelayMs : TEAMFLOW_AUTO_INSTALL_DELAY_MS;
  const intervalMs = Number.isFinite(autoUpdateIntervalMs) && autoUpdateIntervalMs > 0 ? autoUpdateIntervalMs : 0;
  let dispose = null;
  let disposed = false;
  let autoInstallScheduled = false;
  let autoInstallTimer = null;
  let autoUpdateTimer = null;
  const cancelAutoInstall = () => {
    disposed = true;
    if (autoInstallTimer !== null) {
      clearTimeout(autoInstallTimer);
      autoInstallTimer = null;
    }
    if (autoUpdateTimer !== null) {
      clearInterval(autoUpdateTimer);
      autoUpdateTimer = null;
    }
  };
  const scheduleAutoInstall = (scope) => {
    if (disposed || autoInstallScheduled) return;
    const target = scope ?? ctx;
    const pluginManager = readContextService(target, 'pluginManager');
    const dir = readContextService(target, 'profileContext')?.dir;
    if (!pluginManager || typeof dir !== 'string' || dir === '') return;
    autoInstallScheduled = true;
    autoInstallTimer = setTimeout(() => {
      autoInstallTimer = null;
      if (disposed) return;
      void service.maybeAutoInstall().then(async (outcome) => {
        if (disposed || outcome?.triggered === true) return;
        await service.reconcileHeadless();
        if (disposed) return;
        await service.maybeAutoUpdate();
      }).catch(() => {});
    }, delayMs);
    autoInstallTimer.unref?.();
    if (intervalMs > 0) {
      autoUpdateTimer = setInterval(() => {
        if (disposed) return;
        void service.maybeAutoUpdate().catch(() => {});
      }, intervalMs);
      autoUpdateTimer.unref?.();
    }
  };
  const mount = (scope) => {
    if (dispose !== null) return;
    const server = readContextService(scope ?? ctx, 'webServer') ?? null;
    if (!server || typeof server.register !== 'function') return;
    try {
      const off = server.register({
        kind: 'prefix',
        path: TEAMFLOW_API_PREFIX,
        auth: 'required',
        handler: createTeamflowHandler(service),
        description: '企业研发套件 Teamflow 伴随包状态与受管安装',
      });
      let active = true;
      const teardown = () => {
        if (!active) return;
        active = false;
        if (dispose === teardown) dispose = null;
        if (typeof off === 'function') off();
      };
      dispose = teardown;
      // Cordis 子上下文会在插件卸载/停用时回收 effect；独立调用方仍可用返回值 dispose。
      if (typeof scope?.effect === 'function') scope.effect(() => teardown);
      else if (typeof ctx.effect === 'function') ctx.effect(() => teardown);
    } catch {
      dispose = null;
    }
  };
  if (typeof ctx.effect === 'function') ctx.effect(() => cancelAutoInstall);
  mount(ctx);
  scheduleAutoInstall(ctx);
  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], (host) => mount(host));
    ctx.inject(['pluginManager', 'profileContext'], (host) => scheduleAutoInstall(host));
  }
  return {
    service,
    dispose: () => {
      cancelAutoInstall();
      dispose?.();
    },
  };
}
