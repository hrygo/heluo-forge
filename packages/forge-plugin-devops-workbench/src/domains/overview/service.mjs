/**
 * 总览域业务编排（待处理流程 5-Tab 并发聚合 + 单 Tab 分页/筛选 + 5 路三大进展板 + ITSM 免密换链）。
 *
 * 待处理流程口径（对齐 waitBox.vue waitTabsData，排除待阅事项与通知）：
 *   1. oldFlow（旧版流程）：GET /odo/api/bizFlow/myTasks → data.total / data.workItems[]
 *   2. newFlow（新版流程）：GET /bpm/api/myTasks/active → totalItems / items[]
 *   3. rmp（需求平台）：POST /rdp/vpgatway/vrmprovider/rms/api/listAllTodoTask → data.totalRows / data.resultList[]
 *   4. tmpFlow（测试平台）：GET /tmp/api/flow/open/approval/flow/mine/query → totalItems / items[]
 *   5. itsm（ITSM）：GET /odo/api/online/process/list → total（兜底 data.totalRecord）/ data.results[]
 */
import { ERROR_CODES, toErrorEnvelope, WorkbenchError } from '../../shared/errors.mjs';
import { sanitizePortalUrl, sanitizeTrustedPortalUrl } from '../../shared/url-safety.mjs';
import {
  createOverviewApi,
  IMPL_PROGRESS_VIEWS,
  PROJ_PROGRESS_VIEWS,
  REQ_PROGRESS_VIEWS,
} from './api.mjs';

export const DEFAULT_WAITFLOW_PAGE_SIZE = 10;
const MAX_WAITFLOW_PAGE_SIZE = 50;

export const WAITFLOW_TABS = Object.freeze([
  'oldFlow',
  'newFlow',
  'rmp',
  'tmpFlow',
  'itsm',
]);

function safeNonNegativeInt(val, fallback = 0) {
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : fallback;
}

function clampPage(raw) {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 1 ? Math.trunc(n) : 1;
}

function clampPageSize(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1) return DEFAULT_WAITFLOW_PAGE_SIZE;
  return Math.min(MAX_WAITFLOW_PAGE_SIZE, Math.trunc(n));
}

function buildWaitflowTabSpecs(existingProfileName = '', portalLinks = null) {
  return [
    {
      key: 'oldFlow',
      label: '旧版流程',
      domain: 'dop',
      supportsSearch: true,
      supportsDefinitionFilter: false,
      extract: (d, { page = 1, pageSize = DEFAULT_WAITFLOW_PAGE_SIZE } = {}) => {
        const list = Array.isArray(d?.data?.workItems) ? d.data.workItems : [];
        const count = safeNonNegativeInt(d?.data?.total ?? d?.total, list.length);
        const totalPages = count === 0 ? 0 : Math.ceil(count / pageSize);
        const items = list.map((it) => {
          const flowId = String(it?.flowId ?? '').trim();
          const taskId = String(it?.taskId ?? it?.id ?? '').trim();
          const workItemId = String(it?.workItemId ?? '').trim();
          const nodeLabel = String(it?.nodeNameAlias ?? it?.nodeName ?? it?.status ?? it?.state ?? '').trim();
          return {
            id: workItemId || taskId || flowId,
            code: flowId,
            title: String(it?.taskSummary ?? it?.title ?? it?.flowName ?? it?.name ?? '').trim() || '旧版流程任务',
            flowName: String(it?.flowName ?? '').trim(),
            nodeName: nodeLabel,
            state: nodeLabel,
            applicant: String(it?.createUser ?? '').trim(),
            date: String(it?.startTime ?? it?.createTime ?? '').trim(),
            arriveTime: String(it?.arriveTime ?? '').trim(),
            portalUrl: portalLinks?.oldFlowUrl?.(flowId, taskId, workItemId) ?? portalLinks?.todoCenterUrl?.() ?? '',
          };
        });
        return {
          count,
          page,
          pageSize,
          totalPages,
          hasMore: page * pageSize < count && items.length > 0,
          items,
        };
      },
    },
    {
      key: 'newFlow',
      label: '新版流程',
      domain: 'dop',
      supportsSearch: true,
      supportsDefinitionFilter: true,
      extract: (d, { page = 1, pageSize = DEFAULT_WAITFLOW_PAGE_SIZE } = {}) => {
        const list = Array.isArray(d?.items) ? d.items : [];
        const count = safeNonNegativeInt(d?.totalItems, list.length);
        const totalPages = safeNonNegativeInt(d?.totalPages, count === 0 ? 0 : Math.ceil(count / pageSize));
        const items = list.map((it) => {
          const defKey = String(it?.definition?.key ?? '').trim();
          const defName = String(it?.definition?.name ?? '').trim();
          const taskId = String(it?.task?.id ?? '').trim();
          const nodeName = String(it?.task?.name ?? '').trim();
          const stateName = nodeName || String(it?.state?.name ?? '').trim();
          return {
            id: taskId || String(it?.id ?? '').trim(),
            code: defKey,
            title: String(it?.title ?? defName ?? '').trim() || '新版流程任务',
            flowName: defName,
            nodeName,
            state: stateName,
            applicant: String(it?.startedBy?.name ?? '').trim(),
            date: String(it?.task?.createTime ?? it?.startTime ?? '').trim(),
            arriveTime: '',
            portalUrl: portalLinks?.bizFlowUrl?.(defKey, taskId) ?? portalLinks?.todoCenterUrl?.() ?? '',
          };
        });
        return {
          count,
          page,
          pageSize,
          totalPages,
          hasMore: page * pageSize < count && items.length > 0,
          items,
        };
      },
    },
    {
      key: 'rmp',
      label: '需求平台',
      domain: 'rmp',
      supportsSearch: false,
      supportsDefinitionFilter: false,
      extract: (d, { page = 1, pageSize = DEFAULT_WAITFLOW_PAGE_SIZE } = {}) => {
        const list = Array.isArray(d?.data?.resultList) ? d.data.resultList : [];
        const count = safeNonNegativeInt(d?.data?.totalRows, list.length);
        const totalPages = safeNonNegativeInt(d?.data?.totalPages, count === 0 ? 0 : Math.ceil(count / pageSize));
        const items = list.map((it) => {
          const iid = String(it?.iid ?? it?.idoc_id ?? it?.docid ?? it?.id ?? '').trim();
          const docCode = String(it?.rrel_req_docvpval ?? it?.code ?? '').trim();
          const title = String(it?.sname ?? it?.docname ?? it?.title ?? '').trim()
            || `${existingProfileName || ''} 需求任务`.trim();
          const statusLabel = String(it?.istatusid ?? it?.docstatus ?? it?.status ?? '').trim();
          const flowName = String(it?.iclassid ?? '').trim();
          const portalUrl = portalLinks?.rmpTodoTaskUrl?.(it)
            || portalLinks?.rmpDocUrl?.(it?.idoc_id ?? it?.docid ?? it?.iid ?? docCode)
            || '';
          return {
            id: iid || docCode,
            code: docCode,
            title,
            flowName,
            nodeName: statusLabel,
            state: statusLabel,
            applicant: '',
            date: String(it?.dcreatordate ?? it?.createTime ?? '').trim(),
            arriveTime: String(it?.denddate ?? '').trim(),
            portalUrl,
          };
        });
        return {
          count,
          page,
          pageSize,
          totalPages,
          hasMore: page * pageSize < count && items.length > 0,
          items,
        };
      },
    },
    {
      key: 'tmpFlow',
      label: '测试平台',
      domain: 'dop',
      supportsSearch: false,
      supportsDefinitionFilter: false,
      extract: (d, { page = 1, pageSize = DEFAULT_WAITFLOW_PAGE_SIZE } = {}) => {
        const list = Array.isArray(d?.items) ? d.items : [];
        const count = safeNonNegativeInt(d?.totalItems, list.length);
        const totalPages = safeNonNegativeInt(d?.totalPages, count === 0 ? 0 : Math.ceil(count / pageSize));
        const items = list.map((it) => {
          const flowTypeId = String(it?.flowTypeId ?? '').trim();
          const flowId = String(it?.flowId ?? '').trim();
          const nodeName = String(it?.curNodeName ?? '').trim();
          return {
            id: flowId || flowTypeId,
            code: flowTypeId,
            title: String(it?.title ?? it?.flowTypeName ?? '').trim() || '测试平台流程',
            flowName: String(it?.flowTypeName ?? '').trim(),
            nodeName,
            state: nodeName,
            applicant: String(it?.applyUser?.name ?? '').trim(),
            date: String(it?.applyDate ?? '').trim(),
            arriveTime: String(it?.arrived ?? '').trim(),
            portalUrl: portalLinks?.tmpFlowUrl?.(flowTypeId, flowId) ?? portalLinks?.todoCenterUrl?.() ?? '',
          };
        });
        return {
          count,
          page,
          pageSize,
          totalPages,
          hasMore: page * pageSize < count && items.length > 0,
          items,
        };
      },
    },
    {
      key: 'itsm',
      label: 'ITSM',
      domain: 'dop',
      supportsSearch: true,
      supportsDefinitionFilter: false,
      extract: (d, { page = 1, pageSize = DEFAULT_WAITFLOW_PAGE_SIZE } = {}) => {
        const list = Array.isArray(d?.data?.results) ? d.data.results : [];
        // 严格对齐 itsmTable.vue：总数优先取顶层 total，兜底 data.totalRecord
        const count = safeNonNegativeInt(d?.total ?? d?.data?.totalRecord, list.length);
        const totalPages = safeNonNegativeInt(d?.data?.totalPage, count === 0 ? 0 : Math.ceil(count / pageSize));
        const items = list.map((it) => {
          const wjbiid = String(it?.WJBIID ?? it?.wjbiid ?? '').trim();
          const bizId = String(it?.BUSINESS_ID ?? it?.businessId ?? '').trim();
          const rowId = String(it?.ID_ ?? it?.id ?? '').trim();
          const taskName = String(it?.USERTASK_NAME ?? it?.userTaskName ?? '').trim();
          const typeName = String(it?.typeName ?? '').trim();
          return {
            id: bizId || rowId || wjbiid,
            code: bizId,
            wjbiid,
            title: String(it?.title ?? '').trim() || 'ITSM 工单',
            flowName: typeName,
            nodeName: taskName,
            state: taskName || typeName,
            applicant: String(it?.ASSIGN_NAME ?? it?.applicantName ?? it?.CREATOR ?? '').trim(),
            date: String(it?.ASSIGN_TIME ?? it?.assignTime ?? it?.CREATETIME ?? it?.createTime ?? '').trim(),
            arriveTime: String(it?.process_time ?? '').trim(),
            portalUrl: portalLinks?.itsmUrl?.(wjbiid || bizId || rowId) ?? '',
          };
        });
        return {
          count,
          page,
          pageSize,
          totalPages,
          hasMore: page * pageSize < count && items.length > 0,
          items,
        };
      },
    },
  ];
}

function summarizeWaitflowCategories(results, existingProfileName = '', portalLinks = null) {
  const specs = buildWaitflowTabSpecs(existingProfileName, portalLinks);
  const categories = {};
  const partialErrors = [];
  let totalCount = 0;

  for (let i = 0; i < specs.length; i += 1) {
    const spec = specs[i];
    const settled = results[i];
    if (settled?.status === 'fulfilled') {
      const normalized = spec.extract(settled.value, { page: 1, pageSize: DEFAULT_WAITFLOW_PAGE_SIZE });
      totalCount += normalized.count;
      categories[spec.key] = {
        key: spec.key,
        label: spec.label,
        count: normalized.count,
        page: normalized.page,
        pageSize: normalized.pageSize,
        totalPages: normalized.totalPages,
        hasMore: normalized.hasMore,
        supportsSearch: spec.supportsSearch,
        supportsDefinitionFilter: spec.supportsDefinitionFilter,
        items: normalized.items,
        degraded: false,
        error: null,
      };
    } else {
      const env = toErrorEnvelope(settled?.reason, { partialData: null });
      partialErrors.push({
        domain: spec.domain,
        routeKey: `todo.${spec.key}`,
        ...env.error,
      });
      categories[spec.key] = {
        key: spec.key,
        label: spec.label,
        count: 0,
        page: 1,
        pageSize: DEFAULT_WAITFLOW_PAGE_SIZE,
        totalPages: 0,
        hasMore: false,
        supportsSearch: spec.supportsSearch,
        supportsDefinitionFilter: spec.supportsDefinitionFilter,
        items: [],
        degraded: true,
        error: env.error,
      };
    }
  }

  return { totalCount, categories, partialErrors };
}

/**
 * 创建总览域服务实例。
 *
 * @param {{ runtime: ReturnType<import('../../shared/session-runtime.mjs').createSessionRuntime>, logger?: Function }} options
 */
export function createOverviewDomain({ runtime, logger }) {
  const api = createOverviewApi(
    () => runtime.dopClient,
    () => runtime.rmpClient,
  );

  /** @type {Map<string, Promise<object>>} */
  const inFlightSummary = new Map();

  runtime.onConfigChange(() => {
    inFlightSummary.clear();
  });
  runtime.onDispose(() => {
    inFlightSummary.clear();
  });

  async function getSummary({
    reqView = 'manager',
    implView = 'responsible',
    projView = 'responsible',
    refresh = false,
  } = {}) {
    runtime.assertActive();
    if (!REQ_PROGRESS_VIEWS.includes(reqView)) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `无效需求看板视角: ${String(reqView)}`);
    }
    if (!IMPL_PROGRESS_VIEWS.includes(implView)) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `无效实施看板视角: ${String(implView)}`);
    }
    if (!PROJ_PROGRESS_VIEWS.includes(projView)) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `无效项目看板视角: ${String(projView)}`);
    }

    const authState = await runtime.resolveAuthSession({ allowSignedOut: false });
    const cacheKey = `${authState.sessionKey}|${reqView}|${implView}|${projView}`;

    if (!refresh && inFlightSummary.has(cacheKey)) {
      return inFlightSummary.get(cacheKey);
    }

    // 共享 in-flight 任务使用 runtime 生命周期控制器，避免单请求取消误伤其他并发调用方
    const tracked = runtime.trackController();
    const signal = tracked.controller.signal;
    const portalLinks = runtime.portalLinks;
    const endpointKind = runtime.endpointKind;
    const isLoopbackEndpoint = runtime.isLoopbackEndpoint;

    const task = (async () => {
      try {
        const profile = await runtime.loadCachedProfile(authState.sessionKey, { refresh: false, signal }).catch(() => null);
        const userName = profile?.loginCode || '';

        // 并行请求「待处理流程」5 个 tab 第 1 页（pageSize=10）与 5 路三大进展板
        const [todoResults, boardResults] = await Promise.all([
          Promise.allSettled([
            api.getBizFlowTasks({ pageNum: 1, pageSize: DEFAULT_WAITFLOW_PAGE_SIZE, signal }),
            api.getBpmActiveTasks({ pageNum: 1, pageSize: DEFAULT_WAITFLOW_PAGE_SIZE, signal }),
            api.listRmpTodoTasks({
              sessionKey: authState.sessionKey,
              userName,
              currentPage: 1,
              numPerPage: DEFAULT_WAITFLOW_PAGE_SIZE,
              signal,
            }),
            api.getTmpApprovalTasks({
              loginCode: userName,
              pageNum: 1,
              pageSize: DEFAULT_WAITFLOW_PAGE_SIZE,
              signal,
            }),
            api.getOnlineProcessList({ page: 1, size: DEFAULT_WAITFLOW_PAGE_SIZE, searchText: '', signal }),
          ]),
          Promise.allSettled([
            api.getRequirementProgress({ type: reqView, signal }),
            api.getRequirementInProgress({ type: reqView, signal }),
            api.getReleaseProgress({ personnel: implView, signal }),
            api.getStoryProgress({ personnel: implView, signal }),
            api.getProjectProgress({ qType: projView, signal }),
          ]),
        ]);

        const todosSummary = summarizeWaitflowCategories(todoResults, profile?.name, portalLinks);
        const partialErrors = [...todosSummary.partialErrors];

        const boardKeys = [
          'board.req.progress',
          'board.req.inProgress',
          'board.impl.release',
          'board.impl.story',
          'board.proj.progress',
        ];
        const boardData = [];
        for (let i = 0; i < boardResults.length; i += 1) {
          const settled = boardResults[i];
          if (settled.status === 'fulfilled') {
            boardData.push({ ok: true, data: settled.value, error: null });
          } else {
            const env = toErrorEnvelope(settled.reason, { endpointKind, partialData: null });
            const errItem = { domain: 'dop', routeKey: boardKeys[i], ...env.error };
            partialErrors.push(errItem);
            boardData.push({ ok: false, data: null, error: errItem });
            logger?.('workbench.api.partial_error', errItem);
          }
        }

        for (const todoErr of todosSummary.partialErrors) {
          logger?.('workbench.api.partial_error', todoErr);
        }

        const reqLoginCode = userName || String(boardData[0]?.data?.userId ?? '').trim();

        return {
          ok: true,
          endpointKind,
          isLoopbackEndpoint,
          todos: {
            totalCount: todosSummary.totalCount,
            categories: todosSummary.categories,
          },
          boards: {
            requirement: {
              view: reqView,
              progress: boardData[0].data,
              inProgress: boardData[1].data,
              links: {
                total: portalLinks.boardLink('requirement', 'total', reqView, { loginCode: reqLoginCode }),
                abnormal: portalLinks.boardLink('requirement', 'abnormal', reqView, { loginCode: reqLoginCode }),
                avgAccept: portalLinks.boardLink('requirement', 'avgAccept', reqView, { loginCode: reqLoginCode }),
                avgAnalyze: portalLinks.boardLink('requirement', 'avgAnalyze', reqView, { loginCode: reqLoginCode }),
                inProgress: portalLinks.boardLink('requirement', 'inProgress', reqView, { loginCode: reqLoginCode }),
                pending: portalLinks.boardLink('requirement', 'pending', reqView, { loginCode: reqLoginCode }),
                reviewed: portalLinks.boardLink('requirement', 'reviewed', reqView, { loginCode: reqLoginCode }),
                inOperation: portalLinks.boardLink('requirement', 'inOperation', reqView, { loginCode: reqLoginCode }),
                accepted: portalLinks.boardLink('requirement', 'accepted', reqView, { loginCode: reqLoginCode }),
                released: portalLinks.boardLink('requirement', 'released', reqView, { loginCode: reqLoginCode }),
              },
              errors: [boardData[0].error, boardData[1].error].filter(Boolean),
            },
            implementation: {
              view: implView,
              release: boardData[2].data,
              story: boardData[3].data,
              links: {
                release: {
                  approving: portalLinks.boardLink('implementation', 'release.approving', implView),
                  changing: portalLinks.boardLink('implementation', 'release.changing', implView),
                  waitReleasing: portalLinks.boardLink('implementation', 'release.waitReleasing', implView),
                  releasing: portalLinks.boardLink('implementation', 'release.releasing', implView),
                  delayed: portalLinks.boardLink('implementation', 'release.delayed', implView),
                },
                story: {
                  total: portalLinks.boardLink('implementation', 'story.total', implView),
                  normal: portalLinks.boardLink('implementation', 'story.normal', implView),
                  pause: portalLinks.boardLink('implementation', 'story.pause', implView),
                  releaseDelay: portalLinks.boardLink('implementation', 'story.releaseDelay', implView),
                  scheduleDelay: portalLinks.boardLink('implementation', 'story.scheduleDelay', implView),
                },
              },
              errors: [boardData[2].error, boardData[3].error].filter(Boolean),
            },
            project: {
              view: projView,
              progress: boardData[4].data,
              links: {
                total: portalLinks.boardLink('project', 'total', projView),
                delay: portalLinks.boardLink('project', 'delay', projView),
                newCreate: portalLinks.boardLink('project', 'newCreate', projView),
                requirementAnalysis: portalLinks.boardLink('project', 'requirementAnalysis', projView),
                projectApplication: portalLinks.boardLink('project', 'projectApplication', projView),
                projectPlanning: portalLinks.boardLink('project', 'projectPlanning', projView),
                designAndDevelopment: portalLinks.boardLink('project', 'designAndDevelopment', projView),
                systemTesting: portalLinks.boardLink('project', 'systemTesting', projView),
                acceptanceTesting: portalLinks.boardLink('project', 'acceptanceTesting', projView),
                regressionTesting: portalLinks.boardLink('project', 'regressionTesting', projView),
                release: portalLinks.boardLink('project', 'release', projView),
              },
              errors: [boardData[4].error].filter(Boolean),
            },
          },
          partialErrors,
        };
      } finally {
        tracked.release();
        if (inFlightSummary.get(cacheKey) === task) {
          inFlightSummary.delete(cacheKey);
        }
      }
    })();

    inFlightSummary.set(cacheKey, task);
    return task;
  }

  /**
   * 按单个「待处理流程」tab 分页与筛选查询（供前端加载更多、切换筛选时独立请求）。
   */
  async function listTodos({
    tab = 'oldFlow',
    page = 1,
    pageSize = DEFAULT_WAITFLOW_PAGE_SIZE,
    search = '',
    definitionKey = '',
  } = {}) {
    runtime.assertActive();
    const cleanTab = String(tab ?? '').trim();
    if (!WAITFLOW_TABS.includes(cleanTab)) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `无效待处理流程 tab: ${cleanTab}`);
    }
    const resolvedPage = clampPage(page);
    const resolvedPageSize = clampPageSize(pageSize);
    const cleanSearch = String(search ?? '').trim();
    const cleanDefKey = String(definitionKey ?? '').trim();

    const authState = await runtime.resolveAuthSession({ allowSignedOut: false });
    const tracked = runtime.trackController();
    const signal = tracked.controller.signal;
    const portalLinks = runtime.portalLinks;
    try {
      const profile = (cleanTab === 'rmp' || cleanTab === 'tmpFlow')
        ? await runtime.loadCachedProfile(authState.sessionKey, { refresh: false, signal }).catch(() => null)
        : null;
      const userName = profile?.loginCode || '';

      let raw;
      if (cleanTab === 'oldFlow') {
        raw = await api.getBizFlowTasks({
          pageNum: resolvedPage,
          pageSize: resolvedPageSize,
          search: cleanSearch,
          signal,
        });
      } else if (cleanTab === 'newFlow') {
        raw = await api.getBpmActiveTasks({
          pageNum: resolvedPage,
          pageSize: resolvedPageSize,
          title: cleanSearch,
          definitionKey: cleanDefKey,
          signal,
        });
      } else if (cleanTab === 'rmp') {
        raw = await api.listRmpTodoTasks({
          sessionKey: authState.sessionKey,
          userName,
          currentPage: resolvedPage,
          numPerPage: resolvedPageSize,
          signal,
        });
      } else if (cleanTab === 'tmpFlow') {
        raw = await api.getTmpApprovalTasks({
          loginCode: userName,
          pageNum: resolvedPage,
          pageSize: resolvedPageSize,
          signal,
        });
      } else {
        raw = await api.getOnlineProcessList({
          page: resolvedPage,
          size: resolvedPageSize,
          searchText: cleanSearch,
          signal,
        });
      }

      const spec = buildWaitflowTabSpecs(profile?.name, portalLinks).find((s) => s.key === cleanTab);
      const normalized = spec.extract(raw, { page: resolvedPage, pageSize: resolvedPageSize });
      return {
        ok: true,
        tab: cleanTab,
        label: spec.label,
        count: normalized.count,
        page: normalized.page,
        pageSize: normalized.pageSize,
        totalPages: normalized.totalPages,
        hasMore: normalized.hasMore,
        supportsSearch: spec.supportsSearch,
        supportsDefinitionFilter: spec.supportsDefinitionFilter,
        items: normalized.items,
      };
    } finally {
      tracked.release();
    }
  }

  /**
   * 获取新版流程类型下拉选项（GET /bpm/api/processConfig/list?visible=-1）。
   */
  async function listProcessConfigs() {
    runtime.assertActive();
    await runtime.resolveAuthSession({ allowSignedOut: false });
    const tracked = runtime.trackController();
    try {
      const raw = await api.getBpmProcessConfigs({ visible: -1, signal: tracked.controller.signal });
      const list = Array.isArray(raw) ? raw : (Array.isArray(raw?.data) ? raw.data : []);
      const items = list
        .filter((it) => it && typeof it === 'object' && typeof it.key === 'string' && it.key.trim() !== '')
        .map((it) => ({
          key: String(it.key).trim(),
          name: String(it.name ?? it.key).trim(),
          categoryId: String(it.categoryId ?? '').trim(),
          visible: Number(it.visible ?? 1),
        }));
      return { ok: true, items };
    } finally {
      tracked.release();
    }
  }

  async function resolveItsmPortalUrl({ wjbiid } = {}) {
    runtime.assertActive();
    const cleanId = String(wjbiid ?? '').trim();
    if (!cleanId) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '缺少 ITSM 工单标识 wjbiid');
    }
    await runtime.resolveAuthSession({ allowSignedOut: false });
    const tracked = runtime.trackController();
    const portalLinks = runtime.portalLinks;
    try {
      const res = await api.getOnlineProcessUrl({ wjbiid: cleanId, signal: tracked.controller.signal });
      const rawUrl = String(res?.data ?? '').trim();
      if (rawUrl) {
        const trustedUrl = sanitizeTrustedPortalUrl(rawUrl, runtime.apiBaseUrl, {
          allowedCrossOriginPathPrefixes: ['/ssologin', '/backstage/workflow/'],
        });
        if (trustedUrl) {
          return { ok: true, url: trustedUrl, source: 'itsm-sso' };
        }
        throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, 'ITSM 跳转链接未通过可信源校验', { upstream: 'dop-odo' });
      }
      const fallback = sanitizePortalUrl(portalLinks.itsmUrl(cleanId));
      if (fallback) {
        return { ok: true, url: fallback, source: 'fallback' };
      }
      throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, 'ITSM 跳转链接格式无效', { upstream: 'dop-odo' });
    } finally {
      tracked.release();
    }
  }

  return Object.freeze({
    getSummary,
    listTodos,
    listProcessConfigs,
    resolveItsmPortalUrl,
  });
}
