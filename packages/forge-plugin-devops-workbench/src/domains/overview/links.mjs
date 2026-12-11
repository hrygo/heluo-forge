/**
 * 总览域（ITSM / 审批流 / 全局待办中心 / 三大进展板指标）外链路由器。
 */

const REQ_STAGE_MAP = Object.freeze({
  pending: 'pending',
  accepted: 'accepted',
  reviewed: 'reviewed',
  inOperation: 'in_operation',
  released: 'released',
});

const IMPL_PERSONNEL_MAP = Object.freeze({
  responsible: Object.freeze({ id: '1', value: 'responsible' }),
  creator: Object.freeze({ id: '2', value: 'creator' }),
  participate: Object.freeze({ id: '3', value: 'participate' }),
});

const RELEASE_FILTER_MAP = Object.freeze({
  'release.approving': Object.freeze(['processStateId', 'approving']),
  'release.waitReleasing': Object.freeze(['processStateId', 'approved']),
  'release.changing': Object.freeze(['processStateId', 'changing']),
  'release.releasing': Object.freeze(['processStateId', 'releasing']),
  'release.delayed': Object.freeze(['progressStatusId', 'delay']),
});

const STORY_FILTER_MAP = Object.freeze({
  'story.normal': Object.freeze({ paramName: 'progressState', paramValue: 'normal' }),
  'story.pause': Object.freeze({ paramName: 'progressState', paramValue: 'pause' }),
  'story.scheduleDelay': Object.freeze({ paramName: 'delayState', paramValue: 'scheduleDelay' }),
  'story.releaseDelay': Object.freeze({ paramName: 'delayState', paramValue: 'releaseDelay' }),
});

const PROJECT_STAGE_MAP = Object.freeze({
  newCreate: 'new_create',
  requirementAnalysis: 'requirement_analysis',
  projectApplication: 'project_application',
  projectPlanning: 'project_planning',
  designAndDevelopment: 'design_and_development',
  systemTesting: 'system_testing',
  acceptanceTesting: 'acceptance_testing',
  regressionTesting: 'regression_testing',
  release: 'release',
});

/**
 * 基于已安全清洗的 `join(subPath)` 构造总览域外链方法。
 *
 * @param {(subPath: string) => string} join
 */
export function buildOverviewLinks(join) {
  return Object.freeze({
    itsmUrl(wjbiid) {
      const clean = String(wjbiid ?? '').trim();
      return clean
        ? join(`/backstage/workflow/serviceApply/applyCopyView?wjbiid=${encodeURIComponent(clean)}`)
        : '';
    },
    bizFlowUrl(definitionKey, taskId) {
      const key = String(definitionKey ?? '').trim();
      const tid = String(taskId ?? '').trim();
      if (key && tid) {
        return join(`/dop/asd/${encodeURIComponent(key)}?taskId=${encodeURIComponent(tid)}`);
      }
      return join('/dop/asd/dashboard');
    },
    todoCenterUrl() {
      return join('/dop/asd/dashboard');
    },
    /**
     * 三大进展板（需求 / 实施 / 项目）可点击数字外链映射（/dop/asd/* 子应用筛选列表路由）。
     * 不可点击指标返回空串 `''`，由前端取消点击态绑定。
     *
     * @param {'requirement'|'implementation'|'project'} boardKey
     * @param {string} metricKey
     * @param {string} [view]
     * @param {{ loginCode?: string }} [options]
     * @returns {string}
     */
    boardLink(boardKey, metricKey, view, options = {}) {
      const cleanMetric = String(metricKey ?? '').trim();
      if (!cleanMetric) return '';

      if (boardKey === 'requirement') {
        if (cleanMetric === 'inProgress') {
          const params = new URLSearchParams();
          params.set('from', 'dashboard');
          const loginCode = String(options?.loginCode ?? '').trim();
          if (loginCode) {
            const roleParam = view === 'business' ? 'businessOwnerUserId' : 'managerUserId';
            params.set(roleParam, loginCode);
          }
          return join(`/dop/asd/listmode?${params.toString()}`);
        }
        const stageId = REQ_STAGE_MAP[cleanMetric];
        if (!stageId) return '';
        const params = new URLSearchParams();
        params.set('stageId', stageId);
        params.set('from', 'dashboard');
        const loginCode = String(options?.loginCode ?? '').trim();
        if (loginCode) {
          const roleParam = view === 'business' ? 'businessOwnerUserId' : 'managerUserId';
          params.set(roleParam, loginCode);
        }
        return join(`/dop/asd/listmode?${params.toString()}`);
      }

      if (boardKey === 'implementation') {
        const personnel = IMPL_PERSONNEL_MAP[view] ?? IMPL_PERSONNEL_MAP.responsible;
        const releaseEntry = RELEASE_FILTER_MAP[cleanMetric];
        if (releaseEntry) {
          const [filterKey, filterVal] = releaseEntry;
          const params = new URLSearchParams();
          params.set(filterKey, filterVal);
          params.set('personnelId', personnel.id);
          params.set('personnelValue', personnel.value);
          params.set('activeName', 'person');
          return join(`/dop/asd/relManage?${params.toString()}`);
        }
        const storyEntry = STORY_FILTER_MAP[cleanMetric];
        if (storyEntry) {
          const params = new URLSearchParams();
          params.set('paramName', storyEntry.paramName);
          params.set('paramValue', storyEntry.paramValue);
          params.set('personnelId', personnel.id);
          params.set('personnelValue', personnel.value);
          params.set('activeName', 'person');
          return join(`/dop/asd/story?${params.toString()}`);
        }
        return '';
      }

      if (boardKey === 'project') {
        const stageId = PROJECT_STAGE_MAP[cleanMetric];
        if (!stageId) return '';
        const tabName = view === 'participant' ? 'participant' : 'responsible';
        const params = new URLSearchParams();
        params.set('stageId', stageId);
        params.set('tabName', tabName);
        return join(`/dop/asd/projectManage?${params.toString()}`);
      }

      return '';
    },
  });
}
