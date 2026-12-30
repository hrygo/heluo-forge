/**
 * 需求域（需求列表 / 需求与故事详情 / 迭代条目 / RMP 文档检索与大纲正文）API 适配器。
 * 二期新增领域（project / dev / test / delivery / insight）可直接参照本模块结构扩展。
 */
import { ERROR_CODES, WorkbenchError } from '../../shared/errors.mjs';

export const EXCLUSIVE_REQ_VIEWS = Object.freeze([
  'managedByMe',
  'acceptanceByMe',
  'appliedByMe',
  'participantHasMe',
]);

/**
 * 创建需求域上游 API 客户端。
 *
 * @param {(() => object) | { getDopClient: () => object, getRmpClient: () => object }} getDopOrPorts
 * @param {() => object} [getRmpArg]
 */
export function createRequirementApi(getDopOrPorts, getRmpArg) {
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
    if (
      !client
      || typeof client.listAllVerDoc !== 'function'
      || typeof client.listAllNewVerDoc !== 'function'
      || typeof client.listRelDocByReqCode !== 'function'
      || typeof client.getOutlineTree !== 'function'
      || typeof client.getTabContent !== 'function'
    ) {
      throw new WorkbenchError(ERROR_CODES.CONFIG_MISSING, undefined, { upstream: 'rmp-api' });
    }
    return client;
  };

  return Object.freeze({
    queryRequirements({ view = 'managedByMe', search = '', pageNum = 1, pageSize = 20, signal, requestId } = {}) {
      if (!EXCLUSIVE_REQ_VIEWS.includes(view)) {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `不支持的需求视角: ${String(view)}`, { requestId });
      }
      const query = { search, pageNum, pageSize };
      for (const candidate of EXCLUSIVE_REQ_VIEWS) {
        query[candidate] = candidate === view ? 'true' : 'false';
      }
      return dop().requestDop({
        method: 'GET',
        path: '/asd/api/commonDashboard/requirement/query',
        query,
        routeKey: 'requirements.query',
        signal,
        requestId,
      });
    },

    getMyIssues({ pageNum = 1, pageSize = 20, typeIds = 'main_story,assistance_story', signal, requestId } = {}) {
      return dop().requestDop({
        method: 'GET',
        path: '/asd/api/issue/myIssue/list',
        query: { pageNum, pageSize, typeIds },
        routeKey: 'todo.stories',
        signal,
        requestId,
      });
    },

    getRequirementOne({ id, signal, requestId } = {}) {
      const cleanId = String(id ?? '').trim();
      if (cleanId === '') {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '缺少需求标识 requirementId', { requestId });
      }
      return dop().requestDop({
        method: 'GET',
        path: `/asd/api/requirement/one/${encodeURIComponent(cleanId)}`,
        routeKey: 'requirements.one',
        signal,
        requestId,
      });
    },

    async getRequirementStoriesPaged({ id, pageSize = 50, signal, requestId } = {}) {
      const cleanId = String(id ?? '').trim();
      if (cleanId === '') {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '缺少需求标识 requirementId', { requestId });
      }
      const raw = await dop().requestDop({
        method: 'GET',
        path: `/asd/api/requirement/${encodeURIComponent(cleanId)}/story/paged`,
        query: { pageSize },
        routeKey: 'requirements.storiesPaged',
        signal,
        requestId,
      });
      const items = Array.isArray(raw?.data?.items)
        ? raw.data.items
        : (Array.isArray(raw?.items) ? raw.items : []);
      return {
        ...raw,
        items,
        fetchedCount: items.length,
        reportedTotalItems: Number(raw?.data?.totalItems ?? raw?.totalItems ?? items.length),
      };
    },

    getStoryOne({ id, signal, requestId } = {}) {
      const cleanId = String(id ?? '').trim();
      if (cleanId === '') {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '缺少用户故事标识 storyId', { requestId });
      }
      return dop().requestDop({
        method: 'GET',
        path: `/asd/api/story/one/${encodeURIComponent(cleanId)}`,
        routeKey: 'story.one',
        signal,
        requestId,
      });
    },

    getSprintIssueListBySprint({
      sprintId,
      pageNum = 1,
      pageSize = 20,
      search = '',
      assignToUserId = '',
      signal,
      requestId,
    } = {}) {
      const cleanSprintId = String(sprintId ?? '').trim();
      if (cleanSprintId === '') {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '缺少迭代标识 sprintId', { requestId });
      }
      return dop().requestDop({
        method: 'GET',
        path: `/asd/api/sprint/${encodeURIComponent(cleanSprintId)}/issue/list`,
        query: { pageNum, pageSize, search, assignToUserId },
        routeKey: 'story.sprintIssues',
        signal,
        requestId,
      });
    },

    getStoryReqItems({ storyId, pageNum = 1, pageSize = 20, signal, requestId } = {}) {
      const cleanId = String(storyId ?? '').trim();
      if (cleanId === '') {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '缺少用户故事标识 storyId', { requestId });
      }
      return dop().requestDop({
        method: 'GET',
        path: '/asd/api/story/reqItem/query',
        query: { storyId: cleanId, pageNum, pageSize },
        routeKey: 'story.reqItems',
        signal,
        requestId,
      });
    },

    listRequirementReqItemsLatest({ requirementId, pageNum = 1, pageSize = 100, signal, requestId } = {}) {
      const cleanId = String(requirementId ?? '').trim();
      if (cleanId === '') {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '缺少需求标识 requirementId', { requestId });
      }
      return dop().requestDop({
        method: 'GET',
        path: `/asd/api/requirement/${encodeURIComponent(cleanId)}/req-items/latest-versions/query`,
        query: { pageNum, pageSize },
        routeKey: 'requirements.reqItemsLatest',
        signal,
        requestId,
      });
    },

    controlAddStory({ requirementId, teamId, signal, requestId } = {}) {
      const cleanReqId = String(requirementId ?? '').trim();
      const cleanTeamId = String(teamId ?? '').trim();
      if (!cleanReqId || !cleanTeamId) {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '缺少 requirementId 或 teamId', { requestId });
      }
      return dop().requestDop({
        method: 'GET',
        path: `/asd/api/requirement/${encodeURIComponent(cleanReqId)}/team/${encodeURIComponent(cleanTeamId)}/control`,
        routeKey: 'story.controlAdd',
        signal,
        requestId,
      });
    },

    getStoryDefault({ teamId, signal, requestId } = {}) {
      const cleanTeamId = String(teamId ?? '').trim();
      if (!cleanTeamId) {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '缺少分队标识 teamId', { requestId });
      }
      return dop().requestDop({
        method: 'GET',
        path: `/asd/api/team/${encodeURIComponent(cleanTeamId)}/story/default`,
        routeKey: 'story.default',
        signal,
        requestId,
      });
    },

    getStoryOptions({ signal, requestId } = {}) {
      return dop().requestDop({
        method: 'GET',
        path: '/asd/api/story/options',
        routeKey: 'story.options',
        signal,
        requestId,
      });
    },

    getIssuePriorities({ signal, requestId } = {}) {
      return dop().requestDop({
        method: 'GET',
        path: '/asd/api/issue/priority/all',
        routeKey: 'story.priorities',
        signal,
        requestId,
      });
    },

    createMainStory({ teamId, body, signal, requestId } = {}) {
      const cleanTeamId = String(teamId ?? '').trim();
      if (!cleanTeamId) {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '缺少主办分队标识 teamId', { requestId });
      }
      return dop().requestDop({
        method: 'PUT',
        path: `/asd/api/team/${encodeURIComponent(cleanTeamId)}/story`,
        body,
        routeKey: 'story.createMain',
        signal,
        requestId,
      });
    },

    listTeams({ archived = 0, signal, requestId } = {}) {
      return dop().requestDop({
        method: 'GET',
        path: '/uam/api/team/list',
        query: { archived: String(archived) },
        routeKey: 'uam.teamList',
        signal,
        requestId,
      });
    },

    listTeamUsers({ teamId, typeId = 'employee', signal, requestId } = {}) {
      const cleanTeamId = String(teamId ?? '').trim();
      if (!cleanTeamId) {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '缺少分队标识 teamId', { requestId });
      }
      return dop().requestDop({
        method: 'GET',
        path: `/uam/api/team/${encodeURIComponent(cleanTeamId)}/user/list`,
        query: { typeId },
        routeKey: 'uam.teamUsers',
        signal,
        requestId,
      });
    },

    searchUsers({ search = '', pageNum = 1, pageSize = 20, typeId = 'employee', signal, requestId } = {}) {
      return dop().requestDop({
        method: 'GET',
        path: '/uam/api/user/query',
        query: {
          pageNum,
          pageSize,
          search: String(search ?? '').trim(),
          typeId,
        },
        routeKey: 'uam.userSearch',
        signal,
        requestId,
      });
    },

    listUserTeams({ loginCode, archived = 0, signal, requestId } = {}) {
      const cleanCode = String(loginCode ?? '').trim();
      if (!cleanCode) {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '缺少员工工号 loginCode', { requestId });
      }
      return dop().requestDop({
        method: 'GET',
        path: `/uam/api/user/${encodeURIComponent(cleanCode)}/team/list`,
        query: { archived: String(archived) },
        routeKey: 'uam.userTeams',
        signal,
        requestId,
      });
    },

    uploadTempFile({ buffer, fileName = 'image.png', mimeType = 'image/png', signal, requestId } = {}) {
      const client = dop();
      if (typeof client.requestDopMultipart !== 'function') {
        throw new WorkbenchError(ERROR_CODES.CONFIG_MISSING, '当前 DOP 客户端不支持 tempFile 图片上传', { upstream: 'dop-api', requestId });
      }
      return client.requestDopMultipart({
        path: '/uam/api/tempFile',
        fieldName: 'file',
        buffer,
        fileName,
        mimeType,
        routeKey: 'uam.tempFile',
        signal,
        requestId,
      });
    },

    listAllVerArts(params = {}) {
      const client = rmp();
      if (typeof client.listAllVerArts !== 'function') {
        throw new WorkbenchError(ERROR_CODES.CONFIG_MISSING, '当前 RDP 客户端不支持 listAllVerArts 查询', { upstream: 'rmp-api' });
      }
      return client.listAllVerArts(params);
    },

    listAllVerDoc(params = {}) {
      return rmp().listAllVerDoc(params);
    },

    listAllNewVerDoc(params = {}) {
      return rmp().listAllNewVerDoc(params);
    },

    listRelDocByReqCode(params = {}) {
      return rmp().listRelDocByReqCode(params);
    },

    getOutlineTree(params = {}) {
      return rmp().getOutlineTree(params);
    },

    getTabContent(params = {}) {
      return rmp().getTabContent(params);
    },

    getRdpUserId(params = {}) {
      const client = rmp();
      if (typeof client.getRdpUserId !== 'function') {
        throw new WorkbenchError(ERROR_CODES.CONFIG_MISSING, '当前 RDP 客户端不支持获取 _u_info 用户标识', { upstream: 'rmp-api' });
      }
      return client.getRdpUserId(params);
    },

    getRdpUserInfo(params = {}) {
      const client = rmp();
      if (typeof client.getRdpUserInfo === 'function') {
        return client.getRdpUserInfo(params);
      }
      if (typeof client.getRdpUserId === 'function') {
        return Promise.resolve(client.getRdpUserId(params)).then((rdpUserId) => ({
          rdpUserId: String(rdpUserId ?? '').trim(),
          userName: '',
          nickName: '',
        }));
      }
      throw new WorkbenchError(ERROR_CODES.CONFIG_MISSING, '当前 RDP 客户端不支持获取 _u_info 用户信息', { upstream: 'rmp-api' });
    },

    listReqDocsPage(params = {}) {
      const client = rmp();
      if (typeof client.listReqDocsPage !== 'function') {
        throw new WorkbenchError(ERROR_CODES.CONFIG_MISSING, '当前 RDP 客户端不支持文档分页查询', { upstream: 'rmp-api' });
      }
      return client.listReqDocsPage(params);
    },

    listReqDoc(params = {}) {
      const client = rmp();
      if (typeof client.listReqDoc !== 'function') {
        throw new WorkbenchError(ERROR_CODES.CONFIG_MISSING, '当前 RDP 客户端不支持未提出文档查询', { upstream: 'rmp-api' });
      }
      return client.listReqDoc(params);
    },

    createBusinessTask(params = {}) {
      const client = rmp();
      if (typeof client.createBusinessTask !== 'function') {
        throw new WorkbenchError(ERROR_CODES.CONFIG_MISSING, '当前 RDP 客户端不支持创建业务需求申请单', { upstream: 'rmp-api' });
      }
      return client.createBusinessTask(params);
    },

    demandSynchronization(params = {}) {
      const client = rmp();
      if (typeof client.demandSynchronization !== 'function') {
        throw new WorkbenchError(ERROR_CODES.CONFIG_MISSING, '当前 RDP 客户端不支持同步 OA 审批流程', { upstream: 'rmp-api' });
      }
      return client.demandSynchronization(params);
    },

    getUploadFileSize(params = {}) {
      const client = rmp();
      if (typeof client.getUploadFileSize !== 'function') {
        throw new WorkbenchError(ERROR_CODES.CONFIG_MISSING, '当前 RDP 客户端不支持获取上传大小配置', { upstream: 'rmp-api' });
      }
      return client.getUploadFileSize(params);
    },

    getFolderTreeData(params = {}) {
      const client = rmp();
      if (typeof client.getFolderTreeData !== 'function') {
        throw new WorkbenchError(ERROR_CODES.CONFIG_MISSING, '当前 RDP 客户端不支持获取需求文档目录树', { upstream: 'rmp-api' });
      }
      return client.getFolderTreeData(params);
    },

    uploadDocFile(params = {}) {
      const client = rmp();
      if (typeof client.uploadDocFile !== 'function') {
        throw new WorkbenchError(ERROR_CODES.CONFIG_MISSING, '当前 RDP 客户端不支持上传需求文档文件', { upstream: 'rmp-api' });
      }
      return client.uploadDocFile(params);
    },

    saveDoc(params = {}) {
      const client = rmp();
      if (typeof client.saveDoc !== 'function') {
        throw new WorkbenchError(ERROR_CODES.CONFIG_MISSING, '当前 RDP 客户端不支持保存需求文档记录', { upstream: 'rmp-api' });
      }
      return client.saveDoc(params);
    },

    listDocVersions(params = {}) {
      const client = rmp();
      if (typeof client.listDocVersions !== 'function') {
        throw new WorkbenchError(ERROR_CODES.CONFIG_MISSING, '当前 RDP 客户端不支持查询文档版本历史', { upstream: 'rmp-api' });
      }
      return client.listDocVersions(params);
    },

    getDraftVerInfo(params = {}) {
      const client = rmp();
      if (typeof client.getDraftVerInfo !== 'function') {
        throw new WorkbenchError(ERROR_CODES.CONFIG_MISSING, '当前 RDP 客户端不支持查询草稿版本信息', { upstream: 'rmp-api' });
      }
      return client.getDraftVerInfo(params);
    },

    saveRequirementDocVersion(params = {}) {
      const client = rmp();
      if (typeof client.saveRequirementDocVersion !== 'function') {
        throw new WorkbenchError(ERROR_CODES.CONFIG_MISSING, '当前 RDP 客户端不支持需求文档发版', { upstream: 'rmp-api' });
      }
      return client.saveRequirementDocVersion(params);
    },
  });
}
