/**
 * `@heluo/forge-engineering-bundle`：研发套件组合入口。
 *
 * 本包作为独立的研发域预装包，集成「企业研发工具」设置容器、Issue 交付 Skill、
 * 五类研发能力开关判定，以及 DevOps（DOP）与 Gitee 工作流扩展；不包含企业账号或通用模型底座。
 */
export {
  EnterpriseSwitchError,
  ROLE_PRESETS,
  SWITCH_IDS,
  SWITCH_REASONS,
  describeSwitchInput,
  resolveSwitches,
} from './switches.mjs';

export {
  assembleEnterpriseSkills,
  EnterpriseSkillError,
  loadClausePack,
  preActionConstraints,
  registerEnterpriseSkills,
  registerEnterpriseSkillsViaProvider,
  selectClauses,
} from './skills.mjs';

export {
  applyTeamflowHeadlessBlock,
  createTeamflowHandler,
  createTeamflowService,
  hasTeamflowHeadlessBlock,
  isTeamflowUiEscapeEnabled,
  PROFILE_PATCH_FILE,
  reconcileTeamflowHeadlessPatch,
  registerTeamflowRoute,
  removeTeamflowHeadlessBlock,
  renderTeamflowHeadlessBlock,
  teamflowStatus,
  TEAMFLOW_API_PREFIX,
  TEAMFLOW_HEADLESS_BEGIN,
  TEAMFLOW_HEADLESS_END,
  TEAMFLOW_HEADLESS_ENTRY_ID,
  TEAMFLOW_HOST_ENTRY_ID,
  TEAMFLOW_HOST_SUBPATH,
  TEAMFLOW_INSTALL_STATE_FILE,
  TEAMFLOW_PACKAGE,
  TEAMFLOW_RANGE,
  TEAMFLOW_UI_ESCAPE_ENV,
  versionSatisfiesRange,
} from './teamflow.mjs';

import { registerTeamflowRoute } from './teamflow.mjs';

export const name = 'forge-engineering';

/**
 * 宿主入口：接入 Teamflow 伴随包的只读状态与受管安装路由。服务端不持有凭据，
 * 包名和版本范围由套件固定声明，浏览器只触发安装或重试。
 */
export function apply(ctx) {
  if (ctx === null || typeof ctx !== 'object') return undefined;
  return registerTeamflowRoute(ctx);
}
