/**
 * `@heluo/forge-enterprise-bundle`：企业通用底座组合入口。
 *
 * 本包只包含通用底座装配与官方行回灌检测（`reflow.mjs`）；不承载研发域能力、
 * 研发 UI 或研发 Skill。
 */
import { mountEnterpriseBase, waitForCompactionDefaults } from './base.mjs';

export {
  detectOfficialRowReflow,
  EnterpriseReflowError,
  OFFICIAL_ROWS,
  rowsFromDump,
} from './reflow.mjs';

export const name = 'forge-enterprise';
export const inject = ['profileContext', 'iam', 'policy', 'credentials', 'iam-atomic-store', 'loader'];
export { mountEnterpriseBase, waitForCompactionDefaults };

/**
 * Publish the base only after the sibling budget hook is in place, so the root compaction
 * engine — which waits for `forgeEnterpriseBase` — cannot start with the Host budget by race.
 * A disabled or invalid defaults row is skipped and the engine keeps the Host budget.
 */
export async function apply(ctx) {
  await waitForCompactionDefaults(ctx);
  mountEnterpriseBase(ctx);
}
