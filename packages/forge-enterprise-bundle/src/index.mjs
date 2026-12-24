/**
 * `@heluo/forge-enterprise-bundle`：企业通用底座组合入口。
 *
 * 本包只包含通用底座装配与官方行回灌检测（`reflow.mjs`）；不承载研发域能力、
 * 研发 UI 或研发 Skill。
 */
import { getIamCliAuthSync, getRuntimeDepsManager, mountEnterpriseBase, waitForCompactionDefaults } from './base.mjs';
import { applyPluginMarketDefaults, pluginMarketDefaultsForZone, pluginMarketDefaultsState } from './plugin-market.mjs';
import { schedulePythonRuntimePrompt } from './python-runtime-prompt.mjs';
import {
  RUNTIME_DEPS_API_PREFIX,
  createRuntimeDepsHandler,
  ensureProcessHeluoForgeCliPath,
  ensureProcessRuntimeDepsPath,
} from './runtime-deps/index.mjs';

export {
  detectOfficialRowReflow,
  EnterpriseReflowError,
  OFFICIAL_ROWS,
  rowsFromDump,
} from './reflow.mjs';

export const name = 'forge-enterprise';
export const inject = ['profileContext', 'iam', 'policy', 'credentials', 'iam-atomic-store', 'loader'];
export { getIamCliAuthSync, getRuntimeDepsManager, mountEnterpriseBase, waitForCompactionDefaults };
export { createIamCliAuthSync, isIamAuthFailureOutput } from './iam-cli-auth-sync.mjs';
export {
  PLUGIN_MARKET_DEFAULTS_STATE_FILE, PLUGIN_MARKET_ROW, applyPluginMarketDefaults,
  pluginMarketDefaultsForZone, pluginMarketDefaultsState, readPluginMarketDefaultsState,
} from './plugin-market.mjs';
export {
  PYTHON_RUNTIME_PROMPT_ORDER, PYTHON_RUNTIME_PROMPT_SECTION, PYTHON_RUNTIME_PROMPT_TEXT,
  schedulePythonRuntimePrompt,
} from './python-runtime-prompt.mjs';
export {
  DEFAULT_RUNTIME_DEPS, RUNTIME_DEPS_API_PREFIX, RUNTIME_DEPS_BIN_DIR,
  createRuntimeDepsHandler, createRuntimeDepsManager,
  ensureProcessHeluoForgeCliPath, ensureProcessRuntimeDepsPath,
  heluoForgeCliBinDir, runtimeDepsBinDir, syncExportedBins, withRuntimeDepsPath,
} from './runtime-deps/index.mjs';

/**
 * Publish the base only after the sibling budget hook is in place, so the root compaction
 * engine — which waits for `forgeEnterpriseBase` — cannot start with the Host budget by race.
 * A disabled or invalid defaults row is skipped and the engine keeps the Host budget.
 */
export async function apply(ctx) {
  await waitForCompactionDefaults(ctx);
  const status = mountEnterpriseBase(ctx);
  scheduleRuntimeDeps(ctx, status);
  schedulePluginMarketDefaults(ctx, pluginMarketDefaultsForZone(status?.pluginMarket, status?.network?.zone));
  schedulePythonRuntimePrompt(ctx);
}

/**
 * Start background runtime-dependency reconciliation (startup + 24h periodic check) and mount
 * the optional same-origin management API `/api/forge-enterprise/runtime-deps` when `webServer`
 * is available.
 */
export function scheduleRuntimeDeps(ctx, status) {
  ensureProcessHeluoForgeCliPath();
  const manager = getRuntimeDepsManager(status);
  if (!manager) return;
  manager.start();
  ensureProcessRuntimeDepsPath(manager.rootDir);
  getIamCliAuthSync(status)?.start();
  if (typeof ctx?.inject !== 'function') return;
  ctx.inject(['webServer'], (scope) => {
    const server = scope?.webServer ?? scope?.get?.('webServer');
    if (!server || typeof server.register !== 'function') return;
    try {
      const unregister = server.register({
        kind: 'prefix',
        path: RUNTIME_DEPS_API_PREFIX,
        handler: createRuntimeDepsHandler({ manager, zone: status?.network?.zone ?? null }),
        description: '企业运行期依赖管理（状态查询 / 检查更新 / 手动安装 / 轻量偏好）',
      });
      return typeof unregister === 'function' ? unregister : undefined;
    } catch {
      return undefined;
    }
  });
}

/**
 * The native market bundle is an optional official bundle selected by the installer/profile. The
 * installer's network zone picks the `pluginMarket.<zone>.indexes` list; a determined zone passes
 * its list (an empty list when that zone has no enterprise default, so an earlier seed can be
 * cleared). This is a runtime write through the market service's own setter: Settings persists it
 * as the profile's user layer, and the profile-side state distinguishes that seeded default from
 * a later user edit so a changed network zone can update or clear it without overwriting a user's
 * choice.
 */
export function schedulePluginMarketDefaults(ctx, providedDefaults) {
  if (typeof ctx?.inject !== 'function' || !Array.isArray(providedDefaults)) return;
  const state = pluginMarketDefaultsState(ctx.profileContext?.dir);
  ctx.inject(['pluginMarket', 'settings'], (scope) => {
    void applyPluginMarketDefaults({
      pluginMarket: scope.pluginMarket,
      settings: scope.settings,
      defaults: providedDefaults,
      state,
    }).catch((error) => {
      // Error codes only: an index URL is configuration and stays out of the console.
      const code = typeof error?.code === 'string' ? error.code : 'UNKNOWN';
      console.error(`forge-enterprise-base: PLUGIN_MARKET_DEFAULTS_FAILED (${code})`);
    });
  });
}
