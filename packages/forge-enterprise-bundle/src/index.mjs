/**
 * `@heluo/forge-enterprise-bundle`：企业通用底座组合入口。
 *
 * 本包只包含通用底座装配与官方行回灌检测（`reflow.mjs`）；不承载研发域能力、
 * 研发 UI 或研发 Skill。
 */
import { mountEnterpriseBase, waitForCompactionDefaults } from './base.mjs';
import { applyPluginMarketDefaults, pluginMarketDefaultsForZone, pluginMarketDefaultsState } from './plugin-market.mjs';
import { schedulePythonRuntimePrompt } from './python-runtime-prompt.mjs';

export {
  detectOfficialRowReflow,
  EnterpriseReflowError,
  OFFICIAL_ROWS,
  rowsFromDump,
} from './reflow.mjs';

export const name = 'forge-enterprise';
export const inject = ['profileContext', 'iam', 'policy', 'credentials', 'iam-atomic-store', 'loader'];
export { mountEnterpriseBase, waitForCompactionDefaults };
export {
  PLUGIN_MARKET_DEFAULTS_STATE_FILE, PLUGIN_MARKET_ROW, applyPluginMarketDefaults,
  pluginMarketDefaultsForZone, pluginMarketDefaultsState, readPluginMarketDefaultsState,
} from './plugin-market.mjs';
export {
  PYTHON_RUNTIME_PROMPT_ORDER, PYTHON_RUNTIME_PROMPT_SECTION, PYTHON_RUNTIME_PROMPT_TEXT,
  schedulePythonRuntimePrompt,
} from './python-runtime-prompt.mjs';

/**
 * Publish the base only after the sibling budget hook is in place, so the root compaction
 * engine — which waits for `forgeEnterpriseBase` — cannot start with the Host budget by race.
 * A disabled or invalid defaults row is skipped and the engine keeps the Host budget.
 */
export async function apply(ctx) {
  await waitForCompactionDefaults(ctx);
  const status = mountEnterpriseBase(ctx);
  schedulePluginMarketDefaults(ctx, pluginMarketDefaultsForZone(status?.pluginMarket, status?.network?.zone));
  schedulePythonRuntimePrompt(ctx);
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
