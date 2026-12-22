/**
 * 总览域（待处理流程 5 Tab 行跳转 / 全局待办中心 / 三大进展板指标）外链路由器。
 * 严格约束：绝不在外链中附加明文 Token / Secret。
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

/** 测试平台 flowTypeId 尾号 → 详情路由 tabKey 映射（对齐 tmpTable.vue）。 */
const TMP_FLOW_TAB_KEY_MAP = Object.freeze({
  '01006': 'flowCaseDetail',
  '01007': 'flowCaseDetail',
  '01008': 'flowPlanDetail',
  '01009': 'flowPlanDetail',
  '01014': 'flowBugDetail',
  '01015': 'flowReqDetail',
  '01016': 'flowStoryDetail',
  '01017': 'flowPerformanceReqDetail',
  '01018': 'flowPerformanceProjectDetail',
  '01019': 'flowPerformanceReportDetail',
  '01020': 'flowTestProjectDetail',
  '01021': 'flowCaseDesignDetail',
  '01022': 'flowTurnDetail',
  '01023': 'flowConsolidationCaseDesignDetail',
  '01026': 'djzStoryTestResultInfo',
});

const RMP_HANDLE_TASK_FIELDS = Object.freeze([
  'istatusidcode',
  'rtaskidvpval',
  'iid',
  'sname',
  'istatusidval',
  'istatusid',
  'idoc_id',
  'rrel_req_docvpval',
  'itask_typevpval',
  'ientityid',
]);

function resolveTmpTabKey(flowTypeId) {
  const clean = String(flowTypeId ?? '').trim();
  if (!clean) return '';
  if (Object.hasOwn(TMP_FLOW_TAB_KEY_MAP, clean)) return TMP_FLOW_TAB_KEY_MAP[clean];
  const suffix = clean.replace(/^FTMP/iu, '');
  if (Object.hasOwn(TMP_FLOW_TAB_KEY_MAP, suffix)) return TMP_FLOW_TAB_KEY_MAP[suffix];
  return clean;
}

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

    /** 旧版流程：FDOP* 标准流程走 /dop/asd/{flowId}，其余走 /dop/odo/pages/content/pms/{flowId}/{flowId}。 */
    oldFlowUrl(flowId, taskId, workItemId) {
      const fid = String(flowId ?? '').trim();
      if (!fid) return join('/dop/asd/dashboard');
      const params = new URLSearchParams();
      params.set('flowId', fid);
      params.set('taskId', String(taskId ?? '').trim());
      params.set('workitemId', String(workItemId ?? '').trim());
      if (/^FDOP/iu.test(fid)) {
        return join(`/dop/asd/${encodeURIComponent(fid)}?${params.toString()}`);
      }
      const enc = encodeURIComponent(fid);
      return join(`/dop/odo/pages/content/pms/${enc}/${enc}?${params.toString()}`);
    },

    /** 新版流程：/dop/asd/{definition.key}?taskId={task.id}。 */
    bizFlowUrl(definitionKey, taskId) {
      const key = String(definitionKey ?? '').trim();
      const tid = String(taskId ?? '').trim();
      if (key && tid) {
        return join(`/dop/asd/${encodeURIComponent(key)}?taskId=${encodeURIComponent(tid)}`);
      }
      return join('/dop/asd/dashboard');
    },

    /** 需求平台待办行跳转（仅携带白名单业务字段，绝不附加明文 Token）。 */
    rmpTodoTaskUrl(row) {
      if (!row || typeof row !== 'object') return '';
      const payload = {};
      let hasIdentity = false;
      for (const field of RMP_HANDLE_TASK_FIELDS) {
        if (row[field] !== undefined && row[field] !== null && String(row[field]).trim() !== '') {
          payload[field] = row[field];
          if (field === 'iid' || field === 'idoc_id' || field === 'rtaskidvpval') {
            hasIdentity = true;
          }
        }
      }
      if (!hasIdentity) return '';
      const params = new URLSearchParams();
      params.set('params', JSON.stringify(payload));
      return join(`/rdp/vpgatway/vrmprovider/rms/api/handleTask?${params.toString()}`);
    },

    /** 测试平台审批流跳转（按 flowTypeId 映射 tabKey，绝不附加明文 Token）。 */
    tmpFlowUrl(flowTypeId, flowId) {
      const cleanType = String(flowTypeId ?? '').trim();
      const cleanId = String(flowId ?? '').trim();
      const tabKey = resolveTmpTabKey(cleanType);
      if (!tabKey || !cleanId) return join('/dop/asd/dashboard');
      const params = new URLSearchParams();
      params.set('from', 'n-dop');
      params.set('module', 'tms');
      params.set('flowTypeId', cleanType);
      params.set('flowId', cleanId);
      return join(`/tmp/tms/${encodeURIComponent(tabKey)}?${params.toString()}`);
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
