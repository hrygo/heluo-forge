/**
 * 总览域（待处理流程 5 Tab + 2 辅助端点 + 三大进展板）API 适配器。
 * 复用 `shared/dop-client`（裸头 + 403）与 `shared/rmp-sso`（/sso 换 _tk）。
 */
import { ERROR_CODES, WorkbenchError } from '../../shared/errors.mjs';

export const REQ_PROGRESS_VIEWS = Object.freeze(['manager', 'business']);
export const IMPL_PROGRESS_VIEWS = Object.freeze(['responsible', 'participate', 'creator']);
export const PROJ_PROGRESS_VIEWS = Object.freeze(['responsible', 'participant']);

/**
 * 创建总览域上游 API 客户端。
 *
 * @param {(() => object) | { getDopClient: () => object, getRmpClient: () => object }} getDopOrPorts
 * @param {() => object} [getRmpArg]
 */
export function createOverviewApi(getDopOrPorts, getRmpArg) {
  const getDopClient = typeof getDopOrPorts === 'function' ? getDopOrPorts : getDopOrPorts?.getDopClient;
  const getRmpClient = typeof getDopOrPorts === 'function' ? getRmpArg : getDopOrPorts?.getRmpClient;

  const dop = () => {
    const client = typeof getDopClient === 'function' ? getDopClient() : getDopClient;
    if (!client || typeof client.requestDop !== 'function') {
      throw new WorkbenchError(ERROR_CODES.CONFIG_MISSING, undefined, { upstream: 'dop-api' });
    }
    return client;
  };

  const rmp = () => {
    const client = typeof getRmpClient === 'function' ? getRmpClient() : getRmpClient;
    if (!client || typeof client.listAllTodoTask !== 'function') {
      throw new WorkbenchError(ERROR_CODES.CONFIG_MISSING, undefined, { upstream: 'rmp-api' });
    }
    return client;
  };

  return Object.freeze({
    // --- 待处理流程 5 Tab + 2 辅助端点（对齐 waitBox.vue 口径） ---
    getBizFlowTasks({ pageNum = 1, pageSize = 10, search = '', applyUser = '', signal, requestId } = {}) {
      const query = { pageNum, pageSize };
      const cleanSearch = String(search ?? '').trim();
      const cleanApplyUser = String(applyUser ?? '').trim();
      if (cleanSearch) query.search = cleanSearch;
      if (cleanApplyUser) query.applyUser = cleanApplyUser;
      return dop().requestDop({
        method: 'GET',
        path: '/odo/api/bizFlow/myTasks',
        query,
        routeKey: 'todo.oldFlow',
        signal,
        requestId,
      });
    },

    getBpmActiveTasks({ pageNum = 1, pageSize = 10, title = '', definitionKey = '', signal, requestId } = {}) {
      const query = { pageNum, pageSize };
      const cleanTitle = String(title ?? '').trim();
      const cleanDefKey = String(definitionKey ?? '').trim();
      if (cleanTitle) query.title = cleanTitle;
      if (cleanDefKey) query.definitionKey = cleanDefKey;
      return dop().requestDop({
        method: 'GET',
        path: '/bpm/api/myTasks/active',
        query,
        routeKey: 'todo.newFlow',
        signal,
        requestId,
      });
    },

    getBpmProcessConfigs({ visible = -1, signal, requestId } = {}) {
      return dop().requestDop({
        method: 'GET',
        path: '/bpm/api/processConfig/list',
        query: { visible },
        routeKey: 'todo.newFlow.processConfigs',
        signal,
        requestId,
      });
    },

    listRmpTodoTasks({ sessionKey, userName = '', currentPage = 1, numPerPage = 10, signal, requestId } = {}) {
      return rmp().listAllTodoTask({ sessionKey, userName, currentPage, numPerPage, signal, requestId });
    },

    getTmpApprovalTasks({ loginCode = '', pageNum = 1, pageSize = 10, signal, requestId } = {}) {
      return dop().requestDop({
        method: 'GET',
        path: '/tmp/api/flow/open/approval/flow/mine/query',
        query: {
          loginCode: String(loginCode ?? '').trim(),
          pageNum,
          pageSize,
        },
        routeKey: 'todo.tmpFlow',
        signal,
        requestId,
      });
    },

    getOnlineProcessList({ page = 1, size = 10, searchText = '', signal, requestId } = {}) {
      return dop().requestDop({
        method: 'GET',
        path: '/odo/api/online/process/list',
        query: {
          searchText: String(searchText ?? '').trim(),
          page,
          size,
        },
        routeKey: 'todo.itsm',
        signal,
        requestId,
      });
    },

    getOnlineProcessUrl({ wjbiid, signal, requestId } = {}) {
      const cleanId = String(wjbiid ?? '').trim();
      if (cleanId === '') {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '缺少 ITSM 工单标识 wjbiid', { requestId });
      }
      return dop().requestDop({
        method: 'GET',
        path: '/odo/api/online/process/url',
        query: { wjbiid: cleanId },
        routeKey: 'todo.itsm.openUrl',
        signal,
        requestId,
      });
    },

    // --- 三大进展板（5 路并发） ---
    getRequirementProgress({ type = 'manager', signal, requestId } = {}) {
      const resolvedType = REQ_PROGRESS_VIEWS.includes(type) ? type : 'manager';
      return dop().requestDop({
        method: 'GET',
        path: '/asd/api/dashboard/requirement/progress',
        query: { type: resolvedType },
        routeKey: 'board.req.progress',
        signal,
        requestId,
      });
    },

    getRequirementInProgress({ type = 'manager', signal, requestId } = {}) {
      const resolvedType = REQ_PROGRESS_VIEWS.includes(type) ? type : 'manager';
      return dop().requestDop({
        method: 'GET',
        path: '/asd/api/dashboard/requirement/inProgress',
        query: { type: resolvedType },
        routeKey: 'board.req.inProgress',
        signal,
        requestId,
      });
    },

    getReleaseProgress({ personnel = 'responsible', signal, requestId } = {}) {
      const resolved = IMPL_PROGRESS_VIEWS.includes(personnel) ? personnel : 'responsible';
      return dop().requestDop({
        method: 'GET',
        path: '/asd/api/release/progress',
        query: { personnel: resolved },
        routeKey: 'board.impl.release',
        signal,
        requestId,
      });
    },

    getStoryProgress({ personnel = 'responsible', signal, requestId } = {}) {
      const resolved = IMPL_PROGRESS_VIEWS.includes(personnel) ? personnel : 'responsible';
      return dop().requestDop({
        method: 'GET',
        path: '/asd/api/story/progress',
        query: { personnel: resolved },
        routeKey: 'board.impl.story',
        signal,
        requestId,
      });
    },

    getProjectProgress({ qType = 'responsible', signal, requestId } = {}) {
      const resolved = PROJ_PROGRESS_VIEWS.includes(qType) ? qType : 'responsible';
      return dop().requestDop({
        method: 'GET',
        path: '/ppm/api/project/progress',
        query: { qType: resolved },
        routeKey: 'board.proj.progress',
        signal,
        requestId,
      });
    },
  });
}
