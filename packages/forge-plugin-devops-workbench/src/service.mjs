/**
 * `@heluo/forge-plugin-devops-workbench` 纯薄业务装配入口（CORP-DSH-ENG-003 P2）。
 *
 * 职责约束：
 *   1. 本模块零可变状态，不持有状态机、缓存或 AbortController；
 *   2. 唯一运行时状态轴委托 `src/shared/session-runtime.mjs`，各业务域委托 `src/domains/<domain>/service.mjs`；
 *   3. 新增二期领域时只需接入对应域实例与提示词分派行，无需重写基础设施。
 */
import { createCliBridge } from './shared/cli-bridge.mjs';
import { ERROR_CODES, WorkbenchError } from './shared/errors.mjs';
import { createSessionRuntime } from './shared/session-runtime.mjs';
import { createDevDomain } from './domains/dev/service.mjs';
import { createOverviewDomain } from './domains/overview/service.mjs';
import { createRequirementDomain } from './domains/requirement/service.mjs';
import { buildPortalLinks } from './portal-links.mjs';
import { findPromptDomainSpec } from './prompt-builder.mjs';
import { WORKBENCH_TOOLS } from './tools.mjs';

/**
 * 装配 DOP 工作台服务门面。
 *
 * @param {object} options
 */
export function createWorkbenchService(options = {}) {
  const cliBridge = createCliBridge({
    getDevopsService: options.getDevops,
    getGiteeService: options.getGitee,
  });

  const runtime = createSessionRuntime({
    ...options,
    cliBridge,
    buildPortalLinks,
  });

  const overview = createOverviewDomain({ runtime, logger: options.logger });
  const requirement = createRequirementDomain({ runtime, cliBridge, logger: options.logger });
  const dev = createDevDomain({ runtime, logger: options.logger });
  const domainServices = Object.freeze({ requirement });

  function buildPrompt(input = {}) {
    runtime.assertActive();
    if (!input || typeof input !== 'object') {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '提示词请求参数必须为对象');
    }
    // 复用 prompt-builder.mjs 的单一注册表决定领域归属，避免双份分派表漂移
    const spec = findPromptDomainSpec(input.actionKey);
    const domainSvc = spec ? domainServices[spec.domain] : null;
    if (!domainSvc) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `一期不支持的提示词动作键: ${String(input.actionKey ?? '')}`);
    }
    return domainSvc.buildPrompt(input);
  }

  return Object.freeze({
    get isLoopbackEndpoint() {
      return runtime.isLoopbackEndpoint;
    },
    get endpointKind() {
      return runtime.endpointKind;
    },
    get portalLinks() {
      return runtime.portalLinks;
    },
    toolNames: () => [...WORKBENCH_TOOLS],
    getBootstrap: runtime.getBootstrap,
    getRuntimeConfig: runtime.getRuntimeConfig,
    updateRuntimeConfig: runtime.updateRuntimeConfig,
    savePreferences: runtime.savePreferences,
    refreshNetworkZone: runtime.refreshNetworkZone,
    dispose: runtime.dispose,
    resolveItsmPortalUrl: overview.resolveItsmPortalUrl,
    getSummary: overview.getSummary,
    listTodos: overview.listTodos,
    listProcessConfigs: overview.listProcessConfigs,
    getDevStories: dev.getDevStories,
    getDevStoryChanges: dev.getDevStoryChanges,
    getDevChangeDetail: dev.getDevChangeDetail,
    getRequirements: requirement.getRequirements,
    searchRmpDocs: requirement.searchRmpDocs,
    listMyReqDocs: requirement.listMyReqDocs,
    listProposableOaDocs: requirement.listProposableOaDocs,
    proposeOaRequirement: requirement.proposeOaRequirement,
    getRmpUploadMeta: requirement.getRmpUploadMeta,
    uploadBusinessReqDoc: requirement.uploadBusinessReqDoc,
    uploadDeliverableToRdp: requirement.uploadDeliverableToRdp,
    getRmpDocVersions: requirement.getRmpDocVersions,
    publishRmpDocVersion: requirement.publishRmpDocVersion,
    getRmpOutline: requirement.getRmpOutline,
    readRequirementDetail: requirement.readRequirementDetail,
    readRequirementStories: requirement.readRequirementStories,
    readStoryDetail: requirement.readStoryDetail,
    readRmpSection: requirement.readRmpSection,
    searchKnowledgeBase: requirement.searchKnowledgeBase,
    listKnowledgeDocs: requirement.listKnowledgeDocs,
    listRequirementAttachments: requirement.listRequirementAttachments,
    downloadRequirementAttachment: requirement.downloadRequirementAttachment,
    inspectDocument: requirement.inspectDocument,
    listTemplates: requirement.listTemplates,
    fetchTemplate: requirement.fetchTemplate,
    renderDocument: requirement.renderDocument,
    deliverDocument: requirement.deliverDocument,
    readDeliveryBinary: requirement.readDeliveryBinary,
    listDocgenSessions: requirement.listDocgenSessions,
    createDocgenSession: requirement.createDocgenSession,
    getDocgenSession: requirement.getDocgenSession,
    setDocgenAnalysis: requirement.setDocgenAnalysis,
    updateDocgenOutline: requirement.updateDocgenOutline,
    saveManualDocgenChapter: requirement.saveManualDocgenChapter,
    saveDocgenSection: requirement.saveDocgenSection,
    buildDocgenStepTransition: requirement.buildDocgenStepTransition,
    buildDocgenChapterAction: requirement.buildDocgenChapterAction,
    applyDocgenRevision: requirement.applyDocgenRevision,
    dismissDocgenRevision: requirement.dismissDocgenRevision,
    uploadDocgenAsset: requirement.uploadDocgenAsset,
    readDocgenAsset: requirement.readDocgenAsset,
    syncDocgenSession: requirement.syncDocgenSession,
    renderDocgenSession: requirement.renderDocgenSession,
    listRdpFolders: requirement.listRdpFolders,
    landDocgenSessionToRdp: requirement.landDocgenSessionToRdp,
    listRequirementItemsMerged: requirement.listRequirementItemsMerged,
    readRequirementItemContent: requirement.readRequirementItemContent,
    getStorySplitContext: requirement.getStorySplitContext,
    listUamTeams: requirement.listUamTeams,
    listUamTeamUsers: requirement.listUamTeamUsers,
    searchUamUsers: requirement.searchUamUsers,
    listUamUserTeams: requirement.listUamUserTeams,
    listStorygenSessions: requirement.listStorygenSessions,
    createStorygenSession: requirement.createStorygenSession,
    getStorygenSession: requirement.getStorygenSession,
    updateStorygenContext: requirement.updateStorygenContext,
    addManualStorygenStory: requirement.addManualStorygenStory,
    removeStorygenStory: requirement.removeStorygenStory,
    saveManualStorygenStory: requirement.saveManualStorygenStory,
    addStorygenImage: requirement.addStorygenImage,
    removeStorygenImage: requirement.removeStorygenImage,
    batchAssignStorygenSchedule: requirement.batchAssignStorygenSchedule,
    applyStorygenRevision: requirement.applyStorygenRevision,
    dismissStorygenRevision: requirement.dismissStorygenRevision,
    buildStorygenStepTransition: requirement.buildStorygenStepTransition,
    buildStorygenStoryAction: requirement.buildStorygenStoryAction,
    precheckStorygenSession: requirement.precheckStorygenSession,
    syncStorygenSession: requirement.syncStorygenSession,
    commitStorygenSession: requirement.commitStorygenSession,
    buildPrompt,
    _internal: {
      get dopClient() {
        return runtime.dopClient;
      },
      get rmpClient() {
        return runtime.rmpClient;
      },
      cliBridge,
      requirementInternals: requirement._internal,
      preferencesStore: runtime.preferencesStore,
      runtimeConfigStore: runtime.runtimeConfigStore,
    },
  });
}
