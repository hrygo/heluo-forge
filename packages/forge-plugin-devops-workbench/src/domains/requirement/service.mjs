/**
 * 需求域业务编排（我的需求/用户故事、RDP 文档检索与大纲正文读取、四类提示词上下文装配）。
 */
import { Buffer } from 'node:buffer';
import os from 'node:os';
import { basename, extname, join, resolve } from 'node:path';
import { ERROR_CODES, toErrorEnvelope, WorkbenchError } from '../../shared/errors.mjs';
import { MAX_DOC_INJECT_BYTES, stripHtmlToText, truncateUtf8Bytes } from '../../shared/prompt-utils.mjs';
import { createRequirementApi } from './api.mjs';
import { createAttachmentStage } from './attachment-stage.mjs';
import { createDeliverableRegistry } from './deliverable.mjs';
import { createDocgenSessionManager } from './docgen-session.mjs';
import { createDocInspector } from './doc-inspector.mjs';
import { createDocRenderer } from './doc-renderer.mjs';
import { createKbApi } from './kb-api.mjs';
import { buildRequirementPrompt, REQUIREMENT_PROMPT_ACTION_KEYS } from './prompts.mjs';
import { createRdpLandingService } from './rdp-landing.mjs';
import { createStorygenSessionManager, plainAcToHtml, resolveAcHtmlForCommit } from './storygen-session.mjs';
import { createTemplateStore } from './template-store.mjs';

const MAX_LOCAL_CONTENT_BYTES = 32 * 1024;
const MAX_RMP_SECTIONS_PER_PROMPT = 12;
const MY_REQ_DOC_SCOPES = Object.freeze(['mine', 'assigned', 'all']);
const ASSIGNED_SCAN_PAGE_SIZE = 500;
const ASSIGNED_SCAN_MAX_PAGES = 10;
const MAX_OA_PROPOSE_DOCS = 20;
const MAX_OA_REQ_NAME_CHARS = 200;
const MAX_OA_TEXT_FIELD_CHARS = 8000;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/u;
const ALLOWED_BIZ_DOC_EXTS = Object.freeze(['.doc', '.docx', '.wps']);
const DEFAULT_UPLOAD_MAX_MB = 100;
const DEFAULT_BIZ_FOLDER_PATH = '/业务需求文档';
const BIZ_DOC_MIME_BY_EXT = Object.freeze({
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.doc': 'application/msword',
  '.wps': 'application/vnd.ms-works',
});

function normalizeFolderNode(rawNode) {
  if (!rawNode || typeof rawNode !== 'object') return null;
  const id = String(rawNode.id ?? '').trim();
  const name = String(rawNode.name ?? '').trim();
  const rawPath = String(rawNode.path ?? '').trim();
  const path = rawPath || (id === '0' ? '/' : (name ? `/${name}` : ''));
  const useAuth = Number(rawNode.useAuth ?? 0);
  const createAuth = Number(rawNode.createAuth ?? 0);
  const rawChildren = Array.isArray(rawNode.childFolders) ? rawNode.childFolders : [];
  const childFolders = rawChildren.map(normalizeFolderNode).filter(Boolean);
  return {
    id,
    name: name || path || id,
    parentId: rawNode.parentId === null || rawNode.parentId === undefined ? null : String(rawNode.parentId),
    path,
    useAuth,
    createAuth,
    // 对齐 RDP 前端 ChooseReqEntity.tsx 真实源码口径：仅 useAuth === 2 节点允许点选
    selectable: useAuth === 2,
    childFolders,
  };
}

function flattenFolders(node, out = []) {
  if (!node) return out;
  out.push(node);
  for (const child of node.childFolders ?? []) {
    flattenFolders(child, out);
  }
  return out;
}

function pickDefaultBizFolder(root) {
  const flat = flattenFolders(root);
  const byPath = flat.find(
    (n) => n.selectable && (n.path === DEFAULT_BIZ_FOLDER_PATH || n.path === '业务需求文档'),
  );
  if (byPath) return { id: byPath.id, name: byPath.name, path: byPath.path };
  const byName = flat.find((n) => n.selectable && n.name === '业务需求文档');
  if (byName) return { id: byName.id, name: byName.name, path: byName.path };
  const firstNonRoot = flat.find((n) => n.selectable && n.id && n.id !== '0');
  if (firstNonRoot) return { id: firstNonRoot.id, name: firstNonRoot.name, path: firstNonRoot.path };
  const rootFallback = flat.find((n) => n.id === '0') ?? flat[0] ?? null;
  return rootFallback
    ? { id: rootFallback.id || '0', name: rootFallback.name || '/', path: rootFallback.path || '/' }
    : { id: '0', name: '/', path: '/' };
}

function sanitizeUploadFileName(rawName) {
  const cleaned = basename(String(rawName ?? ''))
    .replaceAll('\0', '')
    .replace(/[\r\n<>:"/\\|?*]+/gu, '_')
    .trim();
  return cleaned;
}

function stripFileExt(fileName) {
  const ext = extname(fileName);
  return ext ? fileName.slice(0, -ext.length) : fileName;
}

function formatTodayLocalDate() {
  const d = new Date();
  const y = String(d.getFullYear());
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function resolveDocPublishStatusLabel({ statusName = '', lastPubVersion = '', version = '' } = {}) {
  const raw = String(statusName ?? '').trim();
  const lastPub = String(lastPubVersion ?? '').trim();
  const ver = String(version ?? '').trim();
  if (raw === '已发版' || lastPub !== '') return '已发版';
  if (raw === '草稿' || raw === '编写中' || raw === '已入库' || ver === '0.0.1' || !raw) {
    return '草稿';
  }
  return raw;
}

function resolveRawOaStateLabel(src) {
  const candidates = [
    src.sraisestatus,
    src.iraisestatus,
    src.sproposestatus,
    src.iproposestatus,
    src.sreqstatus,
    src.sputstatus,
    src.raiseStatusName,
    src.proposeStatusName,
    src.oaStateLabel,
  ];
  for (const raw of candidates) {
    const v = String(raw ?? '').trim();
    if (!v) continue;
    if (v === '1002235' || v === '1002236' || v === '已提出' || v === 'OA已提出' || v === '审批通过') {
      return 'OA已提出';
    }
    if (v === '1002234' || v === '未提出' || v === 'OA未提出') {
      return 'OA未提出';
    }
  }
  return '';
}

function normalizeMyReqDocRow(row, portalLinks) {
  const src = row && typeof row === 'object' ? row : {};
  const docId = String(src.idoc_id ?? src.docid ?? '').trim();
  const iid = String(src.iid ?? '').trim();
  const currentHandler = typeof src.currentHandlerUser === 'string'
    ? src.currentHandlerUser.trim()
    : String(src.currentHandlerUser?.name ?? '').trim();
  const version = String(src.sdoc_version ?? src.docver ?? '').trim();
  const lastPubVersion = String(src.slast_pub_version ?? '').trim();
  const statusName = String(src.scurrenttaskname ?? '').trim();
  const publishStatusLabel = resolveDocPublishStatusLabel({ statusName, lastPubVersion, version });
  return {
    docId,
    iid,
    code: String(src.scode ?? src.code ?? '').trim(),
    name: String(src.sname ?? src.docname ?? '').trim(),
    version,
    lastPubVersion,
    ownerName: String(src.inamerole ?? '').trim(),
    ownerId: String(src.inamerolevpval ?? '').trim(),
    departmentName: String(src.idepartmentid ?? src.deptname ?? '').trim(),
    currentHandler,
    statusName,
    publishStatusLabel,
    docType: String(src.idoc_type ?? '').trim(),
    writingTask: String(src._writingtask ?? '') === '1',
    createdDate: String(src.dcreatordate ?? '').trim(),
    modifiedDate: String(src.dmodified ?? '').trim(),
    oaProposable: false,
    oaStateLabel: resolveRawOaStateLabel(src),
    portalUrl: portalLinks.rdpDocDetailUrl(docId),
  };
}

function enrichOaProposableFlags(items, proposableDocIds) {
  if (proposableDocIds instanceof Set) {
    return items.map((item) => {
      const hit = Boolean(item.docId && proposableDocIds.has(item.docId));
      if (hit) {
        return {
          ...item,
          oaProposable: true,
          oaStateLabel: 'OA未提出',
        };
      }
      const fallbackLabel = item.oaStateLabel
        || (item.publishStatusLabel === '已发版' ? 'OA已提出' : 'OA未提出');
      return {
        ...item,
        oaProposable: false,
        oaStateLabel: fallbackLabel,
      };
    });
  }
  // 辅助接口不可用或静默降级时，仅对已发版文档开放发起入口，由提交前工具端再次核验
  return items.map((item) => {
    const published = Boolean(item.docId && item.publishStatusLabel === '已发版');
    return {
      ...item,
      oaProposable: published,
      oaStateLabel: item.oaStateLabel || (published ? '' : 'OA未提出'),
    };
  });
}

function buildSyncFileItem(doc, idx) {
  const docId = String(doc.docId ?? doc.docid ?? doc.idoc_id ?? '').trim();
  const iid = String(doc.iid ?? docId).trim();
  const code = String(doc.code ?? doc.scode ?? '').trim();
  const name = String(doc.name ?? doc.sname ?? doc.docName ?? '').trim();
  const version = String(doc.lastPubVersion ?? doc.version ?? doc.sdoc_version ?? doc.ver ?? '').trim();
  const dept = String(doc.departmentName ?? doc.idepartmentid ?? '').trim();
  const owner = String(doc.ownerName ?? doc.inamerole ?? doc.functionaryname ?? '').trim();
  const docType = String(doc.docType ?? doc.idoc_type ?? doc.doctypename ?? '').trim();
  const createdDate = String(doc.createdDate ?? doc.dcreatordate ?? '').trim();
  return {
    row_id: idx + 1,
    iid,
    key: iid,
    ireqiid: iid,
    docid: docId,
    code,
    sfilecode: code,
    name,
    sname: name,
    version,
    sdoc_version: version,
    departmentname: dept,
    idepartmentid: dept,
    functionaryname: owner,
    inamerole: owner,
    creator: owner,
    icreator: owner,
    doctypename: docType,
    idoc_type: docType,
    dcreatordate: createdDate,
  };
}

/**
 * 创建需求域服务实例。
 *
 * @param {{
 *   runtime: ReturnType<import('../../shared/session-runtime.mjs').createSessionRuntime>,
 *   cliBridge?: object,
 *   allowedWorkspaceRoots?: string[] | null,
 *   extraDeliverableRoots?: string[],
 *   extraInspectRoots?: string[],
 *   logger?: Function,
 * }} options
 */
export function createRequirementDomain({
  runtime,
  cliBridge = null,
  allowedWorkspaceRoots = null,
  extraDeliverableRoots = [],
  extraInspectRoots = [],
  logger,
}) {
  const api = createRequirementApi(
    () => runtime.dopClient,
    () => runtime.rmpClient,
  );
  const kbApi = createKbApi({
    runtime,
    getRmpClient: () => runtime.rmpClient,
    logger,
  });
  const attachmentStage = createAttachmentStage({
    runtime,
    getDopClient: () => runtime.dopClient,
    logger,
  });

  function resolveWorkspaceRoots() {
    if (Array.isArray(allowedWorkspaceRoots)) {
      return allowedWorkspaceRoots.map((p) => String(p ?? '').trim()).filter(Boolean).map((p) => resolve(p));
    }
    const roots = [];
    const dshWs = String(process.env.DSH_WORKSPACE_DIR ?? '').trim();
    if (dshWs && !dshWs.includes('\0')) roots.push(resolve(dshWs));
    roots.push(resolve(process.cwd()));
    return [...new Set(roots)];
  }

  function resolveDshReadonlyRoots() {
    const rawHome = String(process.env.DSH_HOME ?? '').trim();
    const dshHome = rawHome && !rawHome.includes('\0') ? resolve(rawHome) : join(os.homedir(), '.dsh');
    return [
      join(dshHome, 'attachments'),
      join(dshHome, 'office-kit', 'outputs'),
    ];
  }

  let docRendererRef = null;
  const deliverableAllowedRoots = () => [
    ...resolveWorkspaceRoots(),
    ...(docRendererRef?.getManagedDirs?.() ?? []),
    ...(Array.isArray(extraDeliverableRoots) ? extraDeliverableRoots : []),
  ];
  const inspectAllowedRoots = () => [
    ...resolveWorkspaceRoots(),
    ...(attachmentStage.getActiveStageDir() ? [attachmentStage.getActiveStageDir()] : []),
    ...(docRendererRef?.getManagedDirs?.() ?? []),
    ...resolveDshReadonlyRoots(),
    ...(Array.isArray(extraInspectRoots) ? extraInspectRoots : []),
  ];

  const docInspector = createDocInspector({
    runtime,
    allowedRoots: inspectAllowedRoots,
    logger,
  });
  const templateStore = createTemplateStore({
    runtime,
    getRmpClient: () => runtime.rmpClient,
    logger,
  });
  const deliverableRegistry = createDeliverableRegistry({
    runtime,
    allowedRoots: deliverableAllowedRoots,
    logger,
  });
  const docRenderer = createDocRenderer({
    runtime,
    templateStore,
    deliverableRegistry,
    allowedRoots: deliverableAllowedRoots,
    logger,
  });
  docRendererRef = docRenderer;

  const docgenSession = createDocgenSessionManager({
    runtime,
    logger,
  });

  const storygenSession = createStorygenSessionManager({
    runtime,
    logger,
  });

  const rdpLanding = createRdpLandingService({
    runtime,
    getRmpClient: () => runtime.rmpClient,
    readDeliveryBinary: deliverableRegistry.readDeliveryBinary,
    logger,
  });

  async function getRequirements({ view = 'managedByMe', search = '', pageNum = 1, pageSize = 20 } = {}) {
    runtime.assertActive();
    runtime.resolveAuthSession({ allowSignedOut: false });

    const tracked = runtime.trackController();
    const signal = tracked.controller.signal;

    try {
      const portalLinks = runtime.portalLinks;
      const endpointKind = runtime.endpointKind;
      // 提前校验 view（由 api.queryRequirements 统一维护白名单规则）并并发拉取故事列表
      const reqPromise = api.queryRequirements({ view, search, pageNum, pageSize, signal });
      const [reqSettled, storySettled] = await Promise.allSettled([
        reqPromise,
        api.getMyIssues({ pageNum, pageSize, signal }),
      ]);
      if (reqSettled.status === 'rejected' && reqSettled.reason?.code === ERROR_CODES.BAD_REQUEST) {
        throw reqSettled.reason;
      }

      const partialErrors = [];
      let requirements = { items: [], totalItems: 0, pageNum, pageSize };
      if (reqSettled.status === 'fulfilled') {
        const rawReqs = reqSettled.value;
        requirements = {
          ...rawReqs,
          items: Array.isArray(rawReqs?.items)
            ? rawReqs.items.map((it) => ({
              ...it,
              portalUrl: portalLinks.requirementUrl(it?.requirementId || it?.requirementNo),
            }))
            : [],
        };
      } else {
        const env = toErrorEnvelope(reqSettled.reason, { endpointKind });
        partialErrors.push({ domain: 'dop', routeKey: 'requirements.query', ...env.error });
      }

      let stories = { items: [], totalItems: 0, pageNum, pageSize };
      if (storySettled.status === 'fulfilled') {
        const rawStories = storySettled.value;
        stories = {
          ...rawStories,
          items: Array.isArray(rawStories?.items)
            ? rawStories.items.map((it) => ({
              ...it,
              portalUrl: portalLinks.storyUrl(it?.id || it?.code),
            }))
            : [],
        };
      } else {
        const env = toErrorEnvelope(storySettled.reason, { endpointKind });
        partialErrors.push({ domain: 'dop', routeKey: 'todo.stories', ...env.error });
      }

      return {
        ok: true,
        view,
        requirements,
        stories,
        partialErrors,
      };
    } finally {
      tracked.release();
    }
  }

  async function searchRmpDocs({
    quickSearch = '',
    latestOnly = false,
    reqCode = '',
    currentPage = 1,
    numPerPage = 10,
  } = {}) {
    runtime.assertActive();
    const authState = await runtime.resolveAuthSession({ allowSignedOut: false });
    const tracked = runtime.trackController();
    try {
      const portalLinks = runtime.portalLinks;
      let raw;
      // 仅按需求号精确关联查询时走 listRelDocByReqCode；若同时传入关键词则走全文/最新版检索并透传 reqCode 过滤
      if (reqCode && !quickSearch) {
        raw = await api.listRelDocByReqCode({
          sessionKey: authState.sessionKey,
          reqCode,
          signal: tracked.controller.signal,
        });
      } else if (latestOnly) {
        raw = await api.listAllNewVerDoc({
          sessionKey: authState.sessionKey,
          reqCode,
          quickSearch,
          currentPage,
          numPerPage,
          signal: tracked.controller.signal,
        });
      } else {
        raw = await api.listAllVerDoc({
          sessionKey: authState.sessionKey,
          reqCode,
          quickSearch,
          currentPage,
          numPerPage,
          signal: tracked.controller.signal,
        });
      }

      const items = (Array.isArray(raw?.data?.resultList) ? raw.data.resultList : []).map((doc) => ({
        ...doc,
        portalUrl: portalLinks.rmpDocUrl(doc?.docid || doc?.iid || doc?.code),
      }));
      const totalRows = Number(raw?.data?.totalRows ?? items.length);
      return {
        ok: true,
        items,
        totalRows,
        currentPage: Number(raw?.data?.currentPage ?? currentPage),
        numPerPage: Number(raw?.data?.numPerPage ?? numPerPage),
      };
    } finally {
      tracked.release();
    }
  }

  async function resolveCurrentUserCode(sessionKey, signal) {
    const rdpUser = await api.getRdpUserInfo({ sessionKey, signal }).catch(() => null);
    if (rdpUser?.userName) {
      return {
        userCode: rdpUser.userName,
        rdpUserId: rdpUser.rdpUserId || '',
        nickName: rdpUser.nickName || '',
      };
    }
    const profile = await runtime.loadCachedProfile(sessionKey, { signal }).catch(() => null);
    const fallbackCode = String(profile?.loginCode ?? profile?.userName ?? profile?.employeeNo ?? '').trim();
    return {
      userCode: fallbackCode,
      rdpUserId: rdpUser?.rdpUserId || '',
      nickName: rdpUser?.nickName || String(profile?.name ?? '').trim(),
    };
  }

  async function tryFetchProposableDocIdSet(sessionKey, signal) {
    try {
      const { userCode } = await resolveCurrentUserCode(sessionKey, signal);
      if (!userCode) return null;
      const res = await api.listReqDoc({ sessionKey, userId: userCode, signal });
      const rows = Array.isArray(res?.data) ? res.data : [];
      const ids = new Set();
      for (const row of rows) {
        const id = String(row?.docId ?? row?.idoc_id ?? row?.docid ?? '').trim();
        if (id) ids.add(id);
      }
      return ids;
    } catch {
      return null;
    }
  }

  async function listMyReqDocs({
    scope = 'mine',
    search = '',
    currentPage = 1,
    numPerPage = 10,
  } = {}) {
    runtime.assertActive();
    const cleanScope = String(scope ?? 'mine').trim();
    if (!MY_REQ_DOC_SCOPES.includes(cleanScope)) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `不支持的需求文档视角: ${cleanScope}`);
    }
    const cleanSearch = String(search ?? '').trim();
    const authState = await runtime.resolveAuthSession({ allowSignedOut: false });
    const tracked = runtime.trackController();
    const signal = tracked.controller.signal;

    try {
      const portalLinks = runtime.portalLinks;
      const portalUrl = portalLinks.rdpPortalUrl();
      const proposableIdsPromise = tryFetchProposableDocIdSet(authState.sessionKey, signal);

      if (cleanScope === 'assigned') {
        // 「分给我的」不可下推过滤，必须以 _writingtask === "1" 为口径做有界分页扫描；有搜索词时先下推 sname 收窄
        const conditions = cleanSearch ? [{ field_name: 'sname', field_value: cleanSearch }] : [];
        const matched = [];
        const startPage = Math.max(1, Number(currentPage) || 1);
        let scanPage = startPage;
        let lastScannedPage = startPage - 1;
        let upstreamTotalPages = 0;
        let upstreamTotalRows = 0;
        let scannedPages = 0;

        while (scannedPages < ASSIGNED_SCAN_MAX_PAGES) {
          const raw = await api.listReqDocsPage({
            sessionKey: authState.sessionKey,
            currentPage: scanPage,
            numPerPage: ASSIGNED_SCAN_PAGE_SIZE,
            conditions,
            signal,
          });
          const data = raw?.data && typeof raw.data === 'object' ? raw.data : {};
          const rows = Array.isArray(data.resultList) ? data.resultList : [];
          upstreamTotalRows = Number(data.totalRows ?? rows.length) || 0;
          upstreamTotalPages = Number(data.totalPages ?? (upstreamTotalRows > 0 ? Math.ceil(upstreamTotalRows / ASSIGNED_SCAN_PAGE_SIZE) : 0)) || 0;
          lastScannedPage = scanPage;
          scannedPages += 1;

          for (const row of rows) {
            if (String(row?._writingtask ?? '') === '1') {
              matched.push(normalizeMyReqDocRow(row, portalLinks));
            }
          }
          if (upstreamTotalPages <= 0 || scanPage >= upstreamTotalPages || rows.length === 0) {
            break;
          }
          scanPage += 1;
        }

        const proposableIds = await proposableIdsPromise;
        const enriched = enrichOaProposableFlags(matched, proposableIds);
        const hasMore = upstreamTotalPages > 0 && lastScannedPage < upstreamTotalPages;
        return {
          ok: true,
          scope: cleanScope,
          search: cleanSearch,
          items: enriched,
          oaStatusResolved: proposableIds instanceof Set,
          totalRows: enriched.length,
          totalPages: upstreamTotalPages,
          currentPage: lastScannedPage,
          nextPage: hasMore ? lastScannedPage + 1 : null,
          numPerPage: ASSIGNED_SCAN_PAGE_SIZE,
          hasMore,
          scannedPages,
          scannedTotalRows: upstreamTotalRows,
          portalUrl,
        };
      }

      const conditions = [];
      if (cleanScope === 'mine') {
        const rdpUserId = await api.getRdpUserId({
          sessionKey: authState.sessionKey,
          signal,
        });
        if (!rdpUserId) {
          throw new WorkbenchError(
            ERROR_CODES.UPSTREAM_SCHEMA_DRIFT,
            '未能从 RDP 会话（_u_info）获取当前用户标识，请重试或重新登录后再查看「我负责的」文档',
            { httpStatus: 502, upstream: 'rmp-sso', retryable: true },
          );
        }
        conditions.push({ field_name: 'inamerole', field_value: rdpUserId });
      }
      if (cleanSearch) {
        conditions.push({ field_name: 'sname', field_value: cleanSearch });
      }

      const [raw, proposableIds] = await Promise.all([
        api.listReqDocsPage({
          sessionKey: authState.sessionKey,
          currentPage,
          numPerPage,
          conditions,
          signal,
        }),
        proposableIdsPromise,
      ]);
      const data = raw?.data && typeof raw.data === 'object' ? raw.data : {};
      const rows = Array.isArray(data.resultList) ? data.resultList : [];
      const items = enrichOaProposableFlags(rows.map((row) => normalizeMyReqDocRow(row, portalLinks)), proposableIds);
      const totalRows = Number(data.totalRows ?? items.length) || 0;
      const effPage = Number(data.currentPage ?? currentPage) || currentPage;
      const effSize = Number(data.numPerPage ?? numPerPage) || numPerPage;
      const totalPages = Number(data.totalPages ?? (totalRows > 0 ? Math.ceil(totalRows / effSize) : 0)) || 0;
      const hasMore = totalPages > 0 && effPage < totalPages;

      return {
        ok: true,
        scope: cleanScope,
        search: cleanSearch,
        items,
        oaStatusResolved: proposableIds instanceof Set,
        totalRows,
        totalPages,
        currentPage: effPage,
        nextPage: hasMore ? effPage + 1 : null,
        numPerPage: effSize,
        hasMore,
        portalUrl,
      };
    } finally {
      tracked.release();
    }
  }

  async function listProposableOaDocs({ listAll = false } = {}) {
    runtime.assertActive();
    const authState = await runtime.resolveAuthSession({ allowSignedOut: false });
    const tracked = runtime.trackController();
    const signal = tracked.controller.signal;
    try {
      const portalLinks = runtime.portalLinks;
      const { userCode, rdpUserId, nickName } = await resolveCurrentUserCode(authState.sessionKey, signal);
      if (!userCode) {
        throw new WorkbenchError(
          ERROR_CODES.UPSTREAM_SCHEMA_DRIFT,
          '未能从 RDP 会话（_u_info）或用户档案获取当前工号，无法查询未提出的需求文档',
          { httpStatus: 502, upstream: 'rmp-sso', retryable: true },
        );
      }
      const raw = await api.listReqDoc({
        sessionKey: authState.sessionKey,
        userId: userCode,
        listAll: Boolean(listAll),
        signal,
      });
      const rows = Array.isArray(raw?.data) ? raw.data : [];
      const items = rows.map((row) => {
        const docId = String(row?.docId ?? row?.idoc_id ?? row?.docid ?? '').trim();
        return {
          docId,
          iid: String(row?.iid ?? '').trim(),
          code: String(row?.code ?? '').trim(),
          name: String(row?.docName ?? row?.sname ?? '').trim(),
          version: String(row?.ver ?? row?.docVer ?? '').trim(),
          departmentName: String(row?.departmentName ?? row?.idepartmentid ?? row?.deptname ?? '').trim(),
          ownerName: String(row?.ownerName ?? row?.inamerole ?? nickName ?? '').trim(),
          createdDate: String(row?.createdDate ?? row?.dcreatordate ?? '').trim(),
          unitId: String(row?.unitid ?? '').trim(),
          oaProposable: true,
          oaStateLabel: 'OA未提出',
          portalUrl: portalLinks.rdpDocDetailUrl(docId),
        };
      });
      return {
        ok: true,
        applicantName: nickName || '',
        hasRdpUserId: Boolean(rdpUserId),
        total: items.length,
        items,
      };
    } finally {
      tracked.release();
    }
  }

  async function draftOaRequirementProposal({
    docs,
    requirementName,
    demandBackground,
    description,
    assignDate,
  } = {}) {
    runtime.assertActive();
    const rawDocs = Array.isArray(docs) ? docs.filter((d) => d && typeof d === 'object') : [];
    if (rawDocs.length === 0) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '请至少传入 1 份待提交 OA审批 的需求文档');
    }
    if (rawDocs.length > MAX_OA_PROPOSE_DOCS) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `单次 OA审批 最多关联 ${MAX_OA_PROPOSE_DOCS} 份需求文档`);
    }

    const portalLinks = runtime.portalLinks;
    const dedupedDocs = [];
    const seenDocIds = new Set();
    for (const item of rawDocs) {
      const docId = String(item.docId ?? item.docid ?? item.idoc_id ?? '').trim();
      if (!docId) {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '待提交需求文档缺少有效 docId');
      }
      if (seenDocIds.has(docId)) continue;
      seenDocIds.add(docId);
      dedupedDocs.push({
        docId,
        iid: String(item.iid ?? '').trim(),
        code: String(item.code ?? item.scode ?? '').trim(),
        name: String(item.name ?? item.sname ?? item.docName ?? '').trim() || docId,
        version: String(item.lastPubVersion ?? item.version ?? item.sdoc_version ?? item.ver ?? '').trim(),
        departmentName: String(item.departmentName ?? item.idepartmentid ?? item.deptname ?? '').trim(),
        ownerName: String(item.ownerName ?? item.inamerole ?? '').trim(),
        docType: String(item.docType ?? item.idoc_type ?? '').trim(),
        createdDate: String(item.createdDate ?? item.dcreatordate ?? '').trim(),
        portalUrl: portalLinks.rdpDocDetailUrl(docId),
      });
    }

    const cleanDate = assignDate !== undefined && assignDate !== null && String(assignDate).trim() !== ''
      ? String(assignDate).trim()
      : formatTodayLocalDate();
    if (!ISO_DATE_RE.test(cleanDate)) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '申请日期 assignDate 必须为 YYYY-MM-DD 格式');
    }

    const cleanName = String(requirementName ?? '').trim().slice(0, MAX_OA_REQ_NAME_CHARS);
    const cleanBg = String(demandBackground ?? '').trim().slice(0, MAX_OA_TEXT_FIELD_CHARS);
    const cleanDesc = String(description ?? '').trim().slice(0, MAX_OA_TEXT_FIELD_CHARS);

    let applicantName = '';
    try {
      const authState = await runtime.resolveAuthSession({ allowSignedOut: false });
      const tracked = runtime.trackController();
      try {
        const userMeta = await resolveCurrentUserCode(authState.sessionKey, tracked.controller.signal);
        applicantName = String(userMeta?.nickName ?? '').trim();
      } finally {
        tracked.release();
      }
    } catch {
      // 草稿模式允许在离线/未登录档案时降级回退至文档负责人或空串，实际发送时由服务端严格鉴权
    }
    if (!applicantName) {
      applicantName = dedupedDocs.find((d) => d.ownerName)?.ownerName || '';
    }

    const draftId = `oa_draft_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    return {
      ok: true,
      mode: 'draft',
      oaDraft: {
        draftId,
        applicantName,
        assignDate: cleanDate,
        requirementName: cleanName,
        demandBackground: cleanBg,
        description: cleanDesc,
        docs: dedupedDocs,
      },
      nextHint:
        '已在当前对话下方生成可编辑的「OA 需求提出审批单」表单卡片。' +
        '请用简洁文字提醒用户：可直接在该卡片中修改需求名称、申请时间、需求背景及必要性分析、需求概述或调整关联文档，确认无误后直接点击卡片上的「发送 OA 审批」按钮完成提交。严禁自行传入 confirmed: true 提交。',
    };
  }

  async function proposeOaRequirement({
    mode = 'submit',
    docs,
    requirementName,
    demandBackground,
    description,
    assignDate,
    busReqId,
    confirmed,
  } = {}) {
    if (String(mode ?? '').trim().toLowerCase() === 'draft') {
      return draftOaRequirementProposal({
        docs,
        requirementName,
        demandBackground,
        description,
        assignDate,
      });
    }
    runtime.assertActive();
    if (confirmed !== true) {
      throw new WorkbenchError(
        ERROR_CODES.BAD_REQUEST,
        '提交 OA审批 前必须先向用户展示完整申请字段预览，并在获得明确确认后传入 confirmed: true',
      );
    }

    const rawDocs = Array.isArray(docs) ? docs.filter((d) => d && typeof d === 'object') : [];
    if (rawDocs.length === 0) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '请至少传入 1 份待提交 OA审批 的需求文档');
    }
    if (rawDocs.length > MAX_OA_PROPOSE_DOCS) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `单次 OA审批 最多关联 ${MAX_OA_PROPOSE_DOCS} 份需求文档`);
    }

    const dedupedDocs = [];
    const seenDocIds = new Set();
    for (const item of rawDocs) {
      const docId = String(item.docId ?? item.docid ?? item.idoc_id ?? '').trim();
      if (!docId) {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '待提交需求文档缺少有效 docId');
      }
      if (seenDocIds.has(docId)) continue;
      seenDocIds.add(docId);
      dedupedDocs.push({ ...item, docId });
    }

    const cleanBusReqId = String(busReqId ?? '').trim();
    const cleanName = String(requirementName ?? '').trim();
    const cleanBg = String(demandBackground ?? '').trim();
    const cleanDesc = String(description ?? '').trim();

    if (!cleanBusReqId) {
      if (!cleanName) {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '缺少需求名称（requirementName）');
      }
      if (cleanName.length > MAX_OA_REQ_NAME_CHARS) {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `需求名称不能超过 ${MAX_OA_REQ_NAME_CHARS} 个字符`);
      }
      if (!cleanBg) {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '缺少需求背景及必要性分析（demandBackground）');
      }
      if (cleanBg.length > MAX_OA_TEXT_FIELD_CHARS) {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `需求背景及必要性分析不能超过 ${MAX_OA_TEXT_FIELD_CHARS} 个字符`);
      }
      if (!cleanDesc) {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '缺少需求概述（description）');
      }
      if (cleanDesc.length > MAX_OA_TEXT_FIELD_CHARS) {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `需求概述不能超过 ${MAX_OA_TEXT_FIELD_CHARS} 个字符`);
      }
    }

    const cleanDate = assignDate !== undefined && assignDate !== null && String(assignDate).trim() !== ''
      ? String(assignDate).trim()
      : formatTodayLocalDate();
    if (!ISO_DATE_RE.test(cleanDate)) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '申请日期 assignDate 必须为 YYYY-MM-DD 格式');
    }
    const assignTime = `${cleanDate} 00:00:00`;

    const authState = await runtime.resolveAuthSession({ allowSignedOut: false });
    const tracked = runtime.trackController();
    const signal = tracked.controller.signal;

    try {
      let effectiveBusReqId = cleanBusReqId;
      let createdName = cleanName;
      if (!effectiveBusReqId) {
        const rdpUserId = await api.getRdpUserId({
          sessionKey: authState.sessionKey,
          signal,
        });
        if (!rdpUserId) {
          throw new WorkbenchError(
            ERROR_CODES.UPSTREAM_SCHEMA_DRIFT,
            '未能从 RDP 会话（_u_info）获取当前申请人 19 位用户标识，请重新登录后重试',
            { httpStatus: 502, upstream: 'rmp-sso', retryable: true },
          );
        }
        // 严格保留 RDP 后端真实拼写：sbussinessname（双 s）、sfileinifo（inifo）
        const created = await api.createBusinessTask({
          sessionKey: authState.sessionKey,
          sparam: {
            sbussinessname: cleanName,
            rbrproposerperson: rdpUserId,
            tbr_assign_time: assignTime,
            sdemandbackground: cleanBg,
            sdescription: cleanDesc,
            sfileinifo: '',
          },
          signal,
        });
        effectiveBusReqId = String(created?.data?.iid ?? '').trim();
        createdName = String(created?.data?.sname ?? cleanName).trim() || cleanName;
      }

      const syncFiles = dedupedDocs.map((doc, idx) => buildSyncFileItem(doc, idx));
      try {
        await api.demandSynchronization({
          sessionKey: authState.sessionKey,
          busReqId: effectiveBusReqId,
          files: syncFiles,
          signal,
        });
      } catch (err) {
        const baseMsg = err instanceof WorkbenchError ? err.message : '同步 OA 审批流程失败';
        const wrapped = new WorkbenchError(
          err instanceof WorkbenchError ? err.code : ERROR_CODES.UNAVAILABLE,
          `业务需求申请单已创建（busReqId: ${effectiveBusReqId}），但同步 OA 失败：${baseMsg}。如需重试，请保留该 busReqId 直接重试第二步以避免重复建单`,
          {
            httpStatus: err instanceof WorkbenchError ? err.httpStatus : 502,
            upstream: 'rmp-api',
            retryable: true,
            cause: err,
          },
        );
        wrapped.busReqId = effectiveBusReqId;
        wrapped.failedStep = 'demandSynchronization';
        throw wrapped;
      }

      logger?.('workbench.oa.proposed', {
        docCount: syncFiles.length,
        reusedBusReqId: Boolean(cleanBusReqId),
        outcome: 'ok',
      });

      const portalLinks = runtime.portalLinks;
      return {
        ok: true,
        busReqId: effectiveBusReqId,
        reusedBusReqId: Boolean(cleanBusReqId),
        requirementName: createdName,
        assignTime,
        docCount: syncFiles.length,
        docs: dedupedDocs.map((d) => ({
          docId: d.docId,
          code: String(d.code ?? '').trim(),
          name: String(d.name ?? d.docName ?? '').trim(),
          version: String(d.lastPubVersion ?? d.version ?? '').trim(),
          portalUrl: portalLinks.rdpDocDetailUrl(d.docId),
        })),
        flag: true,
        nextStepHint: 'OA审批流程已提交并流转至发起人本人节点，后续审批状态由 RDP 平台自动同步。',
      };
    } finally {
      tracked.release();
    }
  }

  async function getRmpOutline({ docId, associatedSystem = '', currentPage = 1, numPerPage = 100 } = {}) {
    runtime.assertActive();
    const authState = await runtime.resolveAuthSession({ allowSignedOut: false });
    const tracked = runtime.trackController();
    try {
      const raw = await api.getOutlineTree({
        sessionKey: authState.sessionKey,
        docId,
        associatedSystem,
        currentPage,
        numPerPage,
        signal: tracked.controller.signal,
      });
      return {
        ok: true,
        docId: String(docId),
        nodes: Array.isArray(raw?.data) ? raw.data : [],
      };
    } finally {
      tracked.release();
    }
  }

  async function buildPrompt(input = {}) {
    runtime.assertActive();
    if (!input || typeof input !== 'object') {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '提示词请求参数必须为对象');
    }
    const { actionKey } = input;
    if (!REQUIREMENT_PROMPT_ACTION_KEYS.includes(actionKey)) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `一期不支持的提示词动作键: ${String(actionKey ?? '')}`);
    }

    const authState = await runtime.resolveAuthSession({ allowSignedOut: false });
    const tracked = runtime.trackController();
    const signal = tracked.controller.signal;

    try {
      let promptResult;

      if (actionKey === 'req.clarify.start') {
        const profile = await runtime.loadCachedProfile(authState.sessionKey, { signal }).catch(() => null);
        promptResult = buildRequirementPrompt({
          ...input,
          actionKey,
          ownerName: input.ownerName || profile?.name || '当前用户',
        });
      } else if (actionKey === 'req.create.one_sentence') {
        const profile = await runtime.loadCachedProfile(authState.sessionKey, { signal }).catch(() => null);
        promptResult = buildRequirementPrompt({
          actionKey,
          idea: input.idea,
          ownerName: input.ownerName || profile?.name || '当前用户',
        });
      } else if (actionKey === 'req.clarify.from_doc') {
        if (input.source === 'local') {
          const rawContent = String(input.content ?? '');
          // Issue #751：超 32 KiB 不再直接拒绝——前端/调用方即便按字节截断外的内容
          // 只要走本入口都应能生成提示词。改为字节边界截断到上限并以 warnings
          // 透传（与 Issue 期望“已自动截取前 32 KiB”对齐），下层 16 KiB 注入截断不变。
          const cappedLocal = truncateUtf8Bytes(rawContent, MAX_LOCAL_CONTENT_BYTES);
          const localWarnings = cappedLocal.truncated
            ? [`本地文档超过 32 KiB，已截取前 ${cappedLocal.byteLength} 字节用于生成提示词；完整文件请通过会话附件带入`]
            : [];
          promptResult = buildRequirementPrompt({
            actionKey,
            source: 'local',
            docName: input.docName || input.fileName,
            docVer: input.docVer || '',
            content: cappedLocal.text,
            warnings: localWarnings,
          });
        } else {
          const docId = String(input.docId ?? '').trim();
          const requestedSections = Array.isArray(input.sections)
            ? input.sections
            : (Array.isArray(input.sectionIids) ? input.sectionIids.map((iid) => ({ iid })) : []);
          if (!docId || requestedSections.length === 0) {
            throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '请指定 RDP 文档 docId 与至少 1 个章节节点');
          }
          const limitedSections = requestedSections.slice(0, MAX_RMP_SECTIONS_PER_PROMPT);
          const warnings = [];
          if (requestedSections.length > MAX_RMP_SECTIONS_PER_PROMPT) {
            warnings.push(`单次最多注入前 ${MAX_RMP_SECTIONS_PER_PROMPT} 个章节，其余未拉取`);
          }

          const settledTabs = await Promise.allSettled(
            limitedSections.map((sec) => api.getTabContent({
              sessionKey: authState.sessionKey,
              iid: sec.iid ?? sec.idoc_id ?? '',
              emptyContent: sec.emptyContent,
              signal,
            })),
          );

          const hydratedSections = [];
          for (let i = 0; i < limitedSections.length; i += 1) {
            const metaSec = limitedSections[i];
            const res = settledTabs[i];
            if (res.status === 'fulfilled') {
              hydratedSections.push({
                iid: metaSec.iid ?? metaSec.idoc_id,
                scode: metaSec.scode ?? '',
                sname: metaSec.sname ?? res.value?.data?.sname ?? '',
                html: res.value?.data?.html ?? '',
              });
            } else {
              warnings.push(`章节 ${metaSec.scode || metaSec.sname || i + 1} 正文读取失败，已跳过`);
            }
          }

          promptResult = buildRequirementPrompt({
            actionKey,
            source: 'rmp',
            docName: input.docName,
            docVer: input.docVer,
            sections: hydratedSections,
            warnings,
          });
        }
      } else if (actionKey === 'req.oa.propose') {
        const profile = await runtime.loadCachedProfile(authState.sessionKey, { signal }).catch(() => null);
        promptResult = buildRequirementPrompt({
          actionKey,
          docs: input.docs,
          ownerName: input.ownerName || profile?.name || '当前用户',
        });
      } else if (actionKey === 'req.card.clarify_and_split') {
        const requirement = await api.getRequirementOne({ id: input.requirementId, signal });
        promptResult = buildRequirementPrompt({
          actionKey,
          mode: input.mode,
          requirement,
        });
      } else {
        // story.card.design_and_prep
        const story = await api.getStoryOne({ id: input.storyId, signal });
        const sprintId = story?.sprint?.id ?? story?.sprintId ?? '';
        const sprintIssue = sprintId
          ? await api.getSprintIssueListBySprint({ sprintId, signal }).catch(() => null)
          : null;
        const changeCodes = Array.isArray(story?.systemChanges)
          ? story.systemChanges.map((item) => (typeof item === 'string' ? item : item?.code)).filter(Boolean)
          : [];
        const cliHints = cliBridge?.readChangeContextHint?.(changeCodes) ?? null;
        promptResult = buildRequirementPrompt({
          actionKey,
          story,
          sprintIssue,
          cliHints,
        });
      }

      logger?.('workbench.prompt.generated', {
        promptKind: promptResult.meta.promptKind,
        docCount: promptResult.meta.docCount,
        charLength: promptResult.meta.charLength,
        truncated: promptResult.meta.truncated,
        deliveryTarget: 'draft-or-clipboard',
      });

      return promptResult;
    } finally {
      tracked.release();
    }
  }

  async function readRequirementDetail({ requirementId } = {}) {
    runtime.assertActive();
    await runtime.resolveAuthSession({ allowSignedOut: false });
    const tracked = runtime.trackController();
    try {
      const portalLinks = runtime.portalLinks;
      const req = await api.getRequirementOne({ id: requirementId, signal: tracked.controller.signal });
      return {
        ok: true,
        id: req?.id ?? requirementId,
        no: req?.no ?? '',
        name: req?.name ?? '',
        stage: req?.stage?.name ?? '',
        state: req?.state?.name ?? '',
        onlineDate: req?.onlineDate ?? null,
        urgency: req?.urgency ?? null,
        manager: req?.manager ? { loginCode: req.manager.loginCode, name: req.manager.name } : null,
        businessOwner: req?.businessOwner
          ? { loginCode: req.businessOwner.loginCode, name: req.businessOwner.name }
          : null,
        backGround: stripHtmlToText(req?.backGround).text,
        description: stripHtmlToText(req?.description).text,
        reqBenefit: stripHtmlToText(req?.reqBenefit).text,
        reqDocs: Array.isArray(req?.reqDocs)
          ? req.reqDocs.map((d) => ({
            docId: String(d?.docId ?? d?.docid ?? d?.docCode ?? ''),
            docCode: String(d?.docCode ?? ''),
            docName: String(d?.docName ?? d?.docname ?? d?.name ?? ''),
            docVer: String(d?.docVer ?? d?.docver ?? ''),
            portalUrl: portalLinks.rmpDocUrl(d?.docId ?? d?.docid ?? d?.docCode),
          }))
          : [],
        portalUrl: portalLinks.requirementUrl(req?.id || requirementId),
      };
    } finally {
      tracked.release();
    }
  }

  async function readStoryDetail({ storyId } = {}) {
    runtime.assertActive();
    await runtime.resolveAuthSession({ allowSignedOut: false });
    const tracked = runtime.trackController();
    const signal = tracked.controller.signal;
    try {
      const portalLinks = runtime.portalLinks;
      const story = await api.getStoryOne({ id: storyId, signal });
      const sprintId = story?.sprint?.id ?? story?.sprintId ?? '';
      const [sprintSettled, reqItemsSettled] = await Promise.allSettled([
        sprintId ? api.getSprintIssueListBySprint({ sprintId, signal }) : Promise.resolve(null),
        api.getStoryReqItems({ storyId, signal }),
      ]);
      const changeCodes = Array.isArray(story?.systemChanges)
        ? story.systemChanges.map((item) => (typeof item === 'string' ? item : item?.code)).filter(Boolean)
        : [];
      const cliHints = cliBridge?.readChangeContextHint?.(changeCodes) ?? null;
      return {
        ok: true,
        id: story?.id ?? storyId,
        code: story?.code ?? '',
        summary: story?.summary ?? '',
        state: story?.state?.name ?? '',
        planOnlineDate: story?.planOnlineDate ?? null,
        priority: story?.priority ?? null,
        storyPoint: story?.storyPoint ?? null,
        requirement: story?.requirement
          ? {
            id: story.requirement.id,
            no: story.requirement.no,
            name: story.requirement.name,
            portalUrl: portalLinks.requirementUrl(story.requirement.id),
          }
          : null,
        description: stripHtmlToText(story?.description).text,
        acceptanceCriteria: stripHtmlToText(story?.storyAC ?? story?.acceptanceCriteria).text,
        systemChanges: story?.systemChanges ?? [],
        sprintEstimate: sprintSettled.status === 'fulfilled' ? sprintSettled.value?.items ?? [] : [],
        linkedReqItems: reqItemsSettled.status === 'fulfilled' ? reqItemsSettled.value?.items ?? [] : [],
        cliHints,
        portalUrl: portalLinks.storyUrl(story?.id || story?.code || storyId),
      };
    } finally {
      tracked.release();
    }
  }

  async function readRmpSection({ iid } = {}) {
    runtime.assertActive();
    const authState = await runtime.resolveAuthSession({ allowSignedOut: false });
    const tracked = runtime.trackController();
    try {
      const raw = await api.getTabContent({
        sessionKey: authState.sessionKey,
        iid,
        signal: tracked.controller.signal,
      });
      const cleaned = stripHtmlToText(raw?.data?.html ?? '');
      const capped = truncateUtf8Bytes(cleaned.text, MAX_DOC_INJECT_BYTES);
      return {
        ok: true,
        iid: String(iid),
        sname: raw?.data?.sname ?? '',
        isEmptyPlaceholder: cleaned.isEmptyPlaceholder,
        truncated: capped.truncated,
        byteLength: capped.byteLength,
        text: capped.text,
      };
    } finally {
      tracked.release();
    }
  }

  async function readRequirementStories({ requirementId, pageSize = 50 } = {}) {
    runtime.assertActive();
    runtime.resolveAuthSession({ allowSignedOut: false });
    const tracked = runtime.trackController();
    try {
      const res = await api.getRequirementStoriesPaged({
        id: requirementId,
        pageSize,
        signal: tracked.controller.signal,
      });
      return {
        ok: true,
        requirementId: String(requirementId),
        fetchedCount: res.fetchedCount,
        reportedTotalItems: res.reportedTotalItems,
        items: res.items,
      };
    } finally {
      tracked.release();
    }
  }

  async function resolveUploadMaxMb(sessionKey, signal) {
    try {
      const res = await api.getUploadFileSize({ sessionKey, code: 'file_size', signal });
      const parsedMb = Number(res?.data);
      if (Number.isFinite(parsedMb) && parsedMb > 0 && parsedMb <= 500) {
        return Math.floor(parsedMb);
      }
    } catch {
      // 限额接口异常时静默回退 RDP 默认 100 MB
    }
    return DEFAULT_UPLOAD_MAX_MB;
  }

  async function getRmpUploadMeta() {
    runtime.assertActive();
    const authState = await runtime.resolveAuthSession({ allowSignedOut: false });
    const tracked = runtime.trackController();
    const signal = tracked.controller.signal;
    try {
      const [treeRes, maxFileSizeMb] = await Promise.all([
        api.getFolderTreeData({ sessionKey: authState.sessionKey, authTree: true, signal }),
        resolveUploadMaxMb(authState.sessionKey, signal),
      ]);
      const rawRoot = treeRes?.data?.resultList ?? null;
      const folderTree = normalizeFolderNode(rawRoot);
      const defaultFolder = pickDefaultBizFolder(folderTree);
      return {
        ok: true,
        docType: { value: '1', label: '业务需求说明书' },
        allowedExtensions: [...ALLOWED_BIZ_DOC_EXTS],
        maxFileSizeMb,
        maxFileSizeBytes: maxFileSizeMb * 1024 * 1024,
        defaultFolder,
        folderTree,
      };
    } finally {
      tracked.release();
    }
  }

  async function uploadBusinessReqDoc({
    fileBuffer,
    fileName,
    folderId = '',
    aiDocFlag = false,
    docTitle = '',
  } = {}) {
    runtime.assertActive();
    const cleanName = sanitizeUploadFileName(fileName);
    if (!cleanName) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '请选择待上传的业务需求文档');
    }
    const ext = extname(cleanName).toLowerCase();
    if (!ALLOWED_BIZ_DOC_EXTS.includes(ext)) {
      throw new WorkbenchError(
        ERROR_CODES.BAD_REQUEST,
        `业务需求说明书仅支持 ${ALLOWED_BIZ_DOC_EXTS.join(' / ')} 格式，当前文件扩展名不支持：${ext || '无扩展名'}`,
      );
    }
    const buf = Buffer.isBuffer(fileBuffer) ? fileBuffer : Buffer.from(fileBuffer ?? []);
    if (buf.length === 0) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '待上传文档内容为空（0 字节）');
    }

    const authState = await runtime.resolveAuthSession({ allowSignedOut: false });
    const tracked = runtime.trackController();
    const signal = tracked.controller.signal;
    try {
      const [treeRes, maxFileSizeMb] = await Promise.all([
        api.getFolderTreeData({ sessionKey: authState.sessionKey, authTree: true, signal }),
        resolveUploadMaxMb(authState.sessionKey, signal),
      ]);
      const maxBytes = maxFileSizeMb * 1024 * 1024;
      if (buf.length > maxBytes) {
        throw new WorkbenchError(
          ERROR_CODES.BAD_REQUEST,
          `上传文件体积超出 RDP 允许上限（最大 ${maxFileSizeMb} MB）`,
        );
      }

      const folderTree = normalizeFolderNode(treeRes?.data?.resultList ?? null);
      const flatFolders = flattenFolders(folderTree);
      const requestedFolderId = String(folderId ?? '').trim();
      let resolvedFolder;
      if (requestedFolderId) {
        const matched = flatFolders.find((n) => n.id === requestedFolderId);
        if (matched) {
          if (!matched.selectable) {
            throw new WorkbenchError(
              ERROR_CODES.BAD_REQUEST,
              `所选目录「${matched.path || matched.name}」无上传权限（需 useAuth=2），请选择其他有权限的目录`,
            );
          }
          resolvedFolder = { id: matched.id, name: matched.name, path: matched.path };
        } else {
          resolvedFolder = { id: requestedFolderId, name: requestedFolderId, path: requestedFolderId };
        }
      } else {
        resolvedFolder = pickDefaultBizFolder(folderTree);
      }

      const mimeType = BIZ_DOC_MIME_BY_EXT[ext] || 'application/octet-stream';
      const uploadRes = await api.uploadDocFile({
        sessionKey: authState.sessionKey,
        fileBuffer: buf,
        fileName: cleanName,
        mimeType,
        signal,
      });
      const fileid = String(uploadRes?.data?.fileid ?? '').trim();
      const uploadedName = String(uploadRes?.data?.filename ?? cleanName).trim() || cleanName;

      // 仅支持业务需求说明书（idoc_type="1"）；需求澄清交付卡片场景设置 ai_doc_flag="1"（不传 aidoctplDocId）
      const cleanTitle = String(docTitle ?? '').trim() || stripFileExt(uploadedName);
      const sparam = aiDocFlag
        ? {
          sname: cleanTitle,
          file: fileid,
          file_label: uploadedName,
          ai_doc_flag: '1',
          rbelong_sys: '',
          rfolder: resolvedFolder.id,
          icreate_type: '3',
          idoc_type: '1',
        }
        : {
          idoc_type: '1',
          screaterequirementcp: { file: fileid, file_label: uploadedName },
          rfolder: resolvedFolder.id,
          rbelong_sys: '',
          icreate_type: '1',
          sdoc_source: '1',
        };

      const saveRes = await api.saveDoc({
        sessionKey: authState.sessionKey,
        sparam,
        entityid: '55',
        viewcode: 'all',
        signal,
      });
      const docId = String(saveRes?.data?.docId ?? '').trim();
      const iid = String(saveRes?.data?.iid ?? '').trim();
      const portalLinks = runtime.portalLinks;

      logger?.('workbench.rmp.doc_uploaded', {
        docType: '1',
        aiDocFlag: Boolean(aiDocFlag),
        byteSize: buf.length,
        hasDocId: Boolean(docId),
        outcome: 'ok',
      });

      return {
        ok: true,
        iid,
        docId,
        fileId: fileid,
        fileName: uploadedName,
        docType: '1',
        docTypeLabel: '业务需求说明书',
        aiDocFlag: Boolean(aiDocFlag),
        folder: resolvedFolder,
        portalUrl: docId ? portalLinks.rdpDocDetailUrl(docId) : portalLinks.rdpPortalUrl(),
      };
    } finally {
      tracked.release();
    }
  }

  async function uploadDeliverableToRdp({ deliveryId, folderId = '' } = {}) {
    runtime.assertActive();
    const bin = deliverableRegistry.readDeliveryBinary(deliveryId);
    return uploadBusinessReqDoc({
      fileBuffer: bin.buffer,
      fileName: bin.fileName,
      folderId,
      aiDocFlag: true,
      docTitle: bin.docTitle || '',
    });
  }

  async function getRmpDocVersions({ docId } = {}) {
    runtime.assertActive();
    const cleanDocId = String(docId ?? '').trim();
    if (!cleanDocId) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '查询文档版本历史缺少 docId');
    }
    const authState = await runtime.resolveAuthSession({ allowSignedOut: false });
    const tracked = runtime.trackController();
    const signal = tracked.controller.signal;
    try {
      const [listSettled, draftSettled] = await Promise.allSettled([
        api.listDocVersions({ sessionKey: authState.sessionKey, docId: cleanDocId, signal }),
        api.getDraftVerInfo({ sessionKey: authState.sessionKey, docId: cleanDocId, signal }),
      ]);
      if (listSettled.status === 'rejected' && draftSettled.status === 'rejected') {
        throw listSettled.reason;
      }

      const rawRows = listSettled.status === 'fulfilled'
        ? (Array.isArray(listSettled.value?.data?.resultList)
          ? listSettled.value.data.resultList
          : (Array.isArray(listSettled.value?.data) ? listSettled.value.data : []))
        : [];
      const versions = rawRows.map((row) => ({
        docVerId: String(row?.docverid ?? '').trim(),
        docId: String(row?.docid ?? '').trim(),
        docIdCode: String(row?.docidcode ?? cleanDocId).trim(),
        version: String(row?.docver ?? '').trim(),
        docVerName: String(row?.docvername ?? '').trim(),
        distributeTypeCode: Number(row?.distributetype ?? 4) || 4,
        distributeTypeLabel: String(row?.distributeType ?? '发布版本').trim() || '发布版本',
        distributeDes: String(row?.distributeDes ?? '').trim(),
        description: String(row?.docverdescr ?? '').trim(),
        addCount: Number(row?.addcount ?? 0) || 0,
        updateCount: Number(row?.updatecount ?? 0) || 0,
        deleteCount: Number(row?.deletecount ?? 0) || 0,
        creatorName: String(row?.creusername ?? row?.lastmodifyusername ?? '').trim(),
        createdTime: String(row?.credttm ?? row?.lastmodifytime ?? '').trim(),
        fileSize: String(row?.filesize ?? '').trim(),
      }));

      const rawDraft = draftSettled.status === 'fulfilled' ? draftSettled.value?.data : null;
      const draft = rawDraft && typeof rawDraft === 'object' && (rawDraft.ver || rawDraft.docname)
        ? {
          version: String(rawDraft.ver ?? '0.0.1').trim() || '0.0.1',
          docName: String(rawDraft.docname ?? '').trim(),
          creatorName: String(rawDraft.sname ?? '').trim(),
          createdDate: String(rawDraft.dcreatordate ?? '').trim(),
          checkVer: Boolean(rawDraft.checkVer),
        }
        : null;

      return {
        ok: true,
        docId: cleanDocId,
        draft,
        versions,
        latestPublishedVersion: versions[0]?.version || '',
      };
    } finally {
      tracked.release();
    }
  }

  async function publishRmpDocVersion({
    docId,
    reqDocId = '',
    docverdescr = '',
    precheckOnly = false,
  } = {}) {
    runtime.assertActive();
    const cleanDocId = String(docId ?? '').trim();
    const cleanReqDocId = String(reqDocId ?? '').trim();
    if (!cleanDocId) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '文档发版缺少必填参数 docId');
    }
    const cleanDescr = String(docverdescr ?? '').trim();
    if (cleanDescr.length > 500) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '版本说明长度不能超过 500 个字符');
    }

    const authState = await runtime.resolveAuthSession({ allowSignedOut: false });
    const tracked = runtime.trackController();
    const signal = tracked.controller.signal;
    try {
      // 需求编写页标准发版固定 verType=4, distributeType=4（0.1.0 递增规则）
      const res = await api.saveRequirementDocVersion({
        sessionKey: authState.sessionKey,
        docId: cleanDocId,
        reqDocId: cleanReqDocId,
        verType: 4,
        distributeType: 4,
        docverdescr: cleanDescr,
        yc: precheckOnly ? '1' : '',
        signal,
      });

      const data = res?.data && typeof res.data === 'object' ? res.data : {};
      const verDocId = String(data.Ver_docId ?? '').trim();
      const lastPubVersion = String(data.slast_pub_version ?? data.version ?? '').trim();
      const docIdCode = String(data.doc_id_code ?? cleanDocId).trim();

      if (!precheckOnly) {
        logger?.('workbench.rmp.doc_published', {
          verType: 4,
          distributeType: 4,
          hasDescription: cleanDescr.length > 0,
          hasNewVersion: Boolean(lastPubVersion),
          outcome: 'ok',
        });
      }

      const portalLinks = runtime.portalLinks;
      return {
        ok: true,
        docId: cleanDocId,
        reqDocId: cleanReqDocId,
        precheckOnly: Boolean(precheckOnly),
        verDocId,
        lastPubVersion,
        docIdCode,
        portalUrl: portalLinks.rdpDocDetailUrl(cleanDocId),
      };
    } finally {
      tracked.release();
    }
  }

  async function renderDocument(input = {}, callOpts = {}) {
    const out = await docRenderer.renderDocument(input, callOpts);
    if (out?.ok && out.delivery) {
      const targetSid = input?.sessionId || 'latest';
      docgenSession.recordDelivery(targetSid, out.delivery);
    }
    return out;
  }

  function deliverDocument(input = {}, callOpts = {}) {
    const out = deliverableRegistry.deliverDocument(input, callOpts);
    if (out?.ok && out.delivery) {
      const targetSid = input?.sessionId || 'latest';
      docgenSession.recordDelivery(targetSid, out.delivery);
    }
    return out;
  }

  async function renderDocgenSession(sessionId, input = {}) {
    runtime.assertActive();
    const { session, sections } = docgenSession.buildSectionsForRender(sessionId);
    const out = await docRenderer.renderDocument({
      stage: 'render',
      docTitle: input.docTitle || session.docTitle,
      templateId: input.templateId || session.templateId,
      coverSubject: input.coverSubject || session.docTitle.replace(/_?业务需求(?:说明书|方案).*$/u, ''),
      version: input.version || 'V1.0.0',
      author: input.author,
      reviewer: input.reviewer,
      revisionSummary: input.revisionSummary || '依据业务需求文档工作区初稿自动成文',
      sections,
      sourceRefs: session.sourceRefs,
      reqCode: session.reqCode,
      autoDeliver: true,
    });
    if (out?.ok && out.delivery) {
      docgenSession.recordDelivery(session.sessionId, out.delivery);
    }
    return {
      ...out,
      session: docgenSession.getSession(session.sessionId).session,
    };
  }

  async function listRdpFolders() {
    runtime.assertActive();
    const tracked = runtime.trackController();
    try {
      return await rdpLanding.listFolders({ signal: tracked.controller.signal });
    } finally {
      tracked.release();
    }
  }

  async function landDocgenSessionToRdp(sessionId, input = {}) {
    runtime.assertActive();
    const current = docgenSession.getSession(sessionId).session;
    const deliveryId = String(input.deliveryId ?? current?.delivery?.deliveryId ?? '').trim();
    const sname = String(input.sname ?? current?.docTitle ?? '').trim();
    const rfolder = String(input.rfolder ?? '').trim();
    const tracked = runtime.trackController();
    try {
      const res = await rdpLanding.landBusinessRequirementDoc({
        deliveryId,
        sname,
        rfolder,
        rbelongSys: String(input.rbelongSys ?? ''),
        signal: tracked.controller.signal,
        onStepUpdate: (snap) => {
          docgenSession.recordLandingSnapshot(current.sessionId, snap);
        },
      });
      return {
        ...res,
        session: docgenSession.getSession(current.sessionId).session,
      };
    } finally {
      tracked.release();
    }
  }

  async function listRequirementItemsMerged({ requirementId = '', reqCode = '', signal } = {}) {
    runtime.assertActive();
    const authState = await runtime.resolveAuthSession({ allowSignedOut: false });
    const tracked = signal ? null : runtime.trackController();
    const effSignal = signal || tracked.controller.signal;
    try {
      let cleanReqId = String(requirementId ?? '').trim();
      let cleanReqCode = String(reqCode ?? '').trim();
      if ((cleanReqId && !cleanReqCode) || (!cleanReqId && cleanReqCode)) {
        try {
          const detail = await api.getRequirementOne({ id: cleanReqId || cleanReqCode, signal: effSignal });
          cleanReqCode = String(detail?.no ?? detail?.requirementNo ?? cleanReqCode).trim();
          cleanReqId = String(detail?.id ?? cleanReqId).trim();
        } catch {
          // 忽略需求详情补查失败，按现有参数继续
        }
      }

      // 1. 拉取 ASD 已关联需求条目最新版（带 storyId / storyCode / storyName）
      const asdItems = [];
      if (cleanReqId) {
        for (let page = 1; page <= 5; page += 1) {
          let raw;
          try {
            raw = await api.listRequirementReqItemsLatest({
              requirementId: cleanReqId,
              pageNum: page,
              pageSize: 100,
              signal: effSignal,
            });
          } catch {
            break;
          }
          const rows = Array.isArray(raw?.items) ? raw.items : [];
          asdItems.push(...rows);
          const totalPages = Number(raw?.totalPages ?? 1) || 1;
          if (rows.length < 100 || page >= totalPages) break;
        }
      }

      // 2. 拉取 RDP 全量需求条目（含未关联故事的条目，自动容错越界页 500）
      const rdpItems = [];
      if (cleanReqCode) {
        for (let page = 1; page <= 5; page += 1) {
          let raw;
          try {
            raw = await api.listAllVerArts({
              sessionKey: authState.sessionKey,
              reqCode: cleanReqCode,
              currentPage: page,
              numPerPage: 50,
              signal: effSignal,
            });
          } catch {
            break;
          }
          const data = raw?.data && typeof raw.data === 'object' ? raw.data : {};
          const rows = Array.isArray(data.resultList) ? data.resultList : [];
          rdpItems.push(...rows);
          const totalPages = Number(data.totalPages ?? 1) || 1;
          if (rows.length === 0 || rows.length < 50 || page >= totalPages) break;
        }
      }

      // 3. 联合对账：按 initId / code / id 建立 ASD 已关联索引
      const linkedByInitId = new Map();
      const linkedByCode = new Map();
      const linkedById = new Map();
      for (const row of asdItems) {
        if (!row || typeof row !== 'object') continue;
        const initId = String(row.initId ?? '').trim();
        const code = String(row.code ?? '').trim();
        const id = String(row.id ?? '').trim();
        if (initId) linkedByInitId.set(initId, row);
        if (code) linkedByCode.set(code, row);
        if (id) linkedById.set(id, row);
      }

      const merged = [];
      const seenKeys = new Set();
      for (const row of rdpItems) {
        if (!row || typeof row !== 'object') continue;
        const iid = String(row.iid ?? row.id ?? '').trim();
        const initId = String(row.initid ?? row.initId ?? '').trim();
        const code = String(row.code ?? '').trim();
        const dedupKey = initId || code || iid;
        if (!dedupKey || seenKeys.has(dedupKey)) continue;
        seenKeys.add(dedupKey);

        const asdMatch = (initId && linkedByInitId.get(initId))
          || (code && linkedByCode.get(code))
          || (iid && linkedById.get(iid))
          || null;
        const storyId = String(asdMatch?.storyId ?? '').trim();
        merged.push({
          id: String(asdMatch?.id ?? iid).trim() || iid,
          code: code || String(asdMatch?.code ?? '').trim(),
          name: String(row.docartname ?? asdMatch?.name ?? '').trim() || code || iid,
          version: String(asdMatch?.version ?? row.docartver ?? '').trim(),
          initId: initId || String(asdMatch?.initId ?? '').trim(),
          docName: String(row.docname ?? '').trim(),
          docVer: String(row.docver ?? '').trim(),
          linked: Boolean(storyId),
          linkedStoryId: storyId,
          linkedStoryCode: String(asdMatch?.storyCode ?? '').trim(),
          linkedStoryName: String(asdMatch?.storyName ?? '').trim(),
        });
      }

      // 补充仅出现在 ASD 已关联列表里的条目（确保用户能看到全部历史关联全貌）
      for (const row of asdItems) {
        if (!row || typeof row !== 'object') continue;
        const id = String(row.id ?? '').trim();
        const initId = String(row.initId ?? '').trim();
        const code = String(row.code ?? '').trim();
        const dedupKey = initId || code || id;
        if (!dedupKey || seenKeys.has(dedupKey)) continue;
        seenKeys.add(dedupKey);
        const storyId = String(row.storyId ?? '').trim();
        merged.push({
          id,
          code,
          name: String(row.name ?? '').trim() || code || id,
          version: String(row.version ?? '').trim(),
          initId,
          docName: '',
          docVer: '',
          linked: Boolean(storyId),
          linkedStoryId: storyId,
          linkedStoryCode: String(row.storyCode ?? '').trim(),
          linkedStoryName: String(row.storyName ?? '').trim(),
        });
      }

      // 未关联条目排在前面，便于 STEP 1 默认勾选
      merged.sort((a, b) => Number(a.linked) - Number(b.linked));
      const unlinkedCount = merged.filter((it) => !it.linked).length;
      return {
        ok: true,
        requirementId: cleanReqId,
        reqCode: cleanReqCode,
        totalItems: merged.length,
        unlinkedCount,
        linkedCount: merged.length - unlinkedCount,
        items: merged,
      };
    } finally {
      tracked?.release();
    }
  }

  async function readRequirementItemContent({ itemId, signal } = {}) {
    runtime.assertActive();
    const cleanIid = String(itemId ?? '').trim();
    if (!cleanIid) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '缺少需求条目 itemId（19 位条目版本 ID）');
    }
    const authState = await runtime.resolveAuthSession({ allowSignedOut: false });
    const tracked = signal ? null : runtime.trackController();
    const effSignal = signal || tracked.controller.signal;
    try {
      const raw = await api.getTabContent({
        sessionKey: authState.sessionKey,
        iid: cleanIid,
        entityid: '56',
        signal: effSignal,
      });
      const data = raw?.data && typeof raw.data === 'object' ? raw.data : {};
      const html = String(data.html ?? data.content ?? '').trim();
      const stripped = stripHtmlToText(html);
      const plain = typeof stripped === 'string' ? stripped : String(stripped?.text ?? '');
      const { text: truncated, truncated: wasTruncated } = truncateUtf8Bytes(plain, MAX_DOC_INJECT_BYTES);
      return {
        ok: true,
        itemId: cleanIid,
        name: String(data.sname ?? '').trim(),
        version: String(data.sbus_version ?? '').trim(),
        contentText: truncated,
        truncated: wasTruncated,
        empty: truncated.length === 0,
      };
    } finally {
      tracked?.release();
    }
  }

  async function listUamTeams() {
    runtime.assertActive();
    await runtime.resolveAuthSession({ allowSignedOut: false });
    const tracked = runtime.trackController();
    try {
      const raw = await api.listTeams({ archived: 0, signal: tracked.controller.signal });
      const list = Array.isArray(raw) ? raw : (Array.isArray(raw?.items) ? raw.items : []);
      const items = list
        .filter((t) => t && typeof t === 'object' && String(t.id ?? '').trim())
        .map((t) => ({
          id: String(t.id).trim(),
          name: String(t.name ?? t.id).trim(),
          parentId: String(t.parent?.id ?? t.parentId ?? '').trim(),
          parentName: String(t.parent?.name ?? t.parentName ?? '').trim(),
        }));
      return { ok: true, items };
    } finally {
      tracked.release();
    }
  }

  async function listUamTeamUsers({ teamId } = {}) {
    runtime.assertActive();
    await runtime.resolveAuthSession({ allowSignedOut: false });
    const cleanTeamId = String(teamId ?? '').trim();
    if (!cleanTeamId) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '缺少分队标识 teamId');
    }
    const tracked = runtime.trackController();
    try {
      const raw = await api.listTeamUsers({ teamId: cleanTeamId, typeId: 'employee', signal: tracked.controller.signal });
      const list = Array.isArray(raw) ? raw : (Array.isArray(raw?.items) ? raw.items : []);
      const items = list
        .filter((u) => u && typeof u === 'object' && String(u.loginCode ?? '').trim())
        .map((u) => ({
          loginCode: String(u.loginCode).trim(),
          name: String(u.name ?? u.loginCode).trim(),
          typeId: String(u.type?.id ?? u.typeId ?? 'employee').trim() || 'employee',
          secondOrgName: String(u.secondOrg?.name ?? '').trim(),
        }));
      return { ok: true, teamId: cleanTeamId, items };
    } finally {
      tracked.release();
    }
  }

  async function searchUamUsers({ search = '', pageNum = 1, pageSize = 20 } = {}) {
    runtime.assertActive();
    await runtime.resolveAuthSession({ allowSignedOut: false });
    const tracked = runtime.trackController();
    try {
      const raw = await api.searchUsers({
        search: String(search ?? '').trim(),
        pageNum,
        pageSize,
        typeId: 'employee',
        signal: tracked.controller.signal,
      });
      const list = Array.isArray(raw?.items) ? raw.items : (Array.isArray(raw) ? raw : []);
      const items = list
        .filter((u) => u && typeof u === 'object' && String(u.loginCode ?? '').trim())
        .map((u) => ({
          loginCode: String(u.loginCode).trim(),
          name: String(u.name ?? u.loginCode).trim(),
          typeId: String(u.type?.id ?? u.typeId ?? 'employee').trim() || 'employee',
          secondOrgName: String(u.secondOrg?.name ?? '').trim(),
        }));
      return {
        ok: true,
        items,
        totalItems: Number(raw?.totalItems ?? items.length) || items.length,
      };
    } finally {
      tracked.release();
    }
  }

  async function listUamUserTeams({ loginCode } = {}) {
    runtime.assertActive();
    await runtime.resolveAuthSession({ allowSignedOut: false });
    const cleanCode = String(loginCode ?? '').trim();
    if (!cleanCode) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '缺少员工工号 loginCode');
    }
    const tracked = runtime.trackController();
    try {
      const raw = await api.listUserTeams({ loginCode: cleanCode, archived: 0, signal: tracked.controller.signal });
      const list = Array.isArray(raw) ? raw : (Array.isArray(raw?.items) ? raw.items : []);
      const items = list
        .filter((t) => t && typeof t === 'object' && String(t.id ?? '').trim())
        .map((t) => ({
          id: String(t.id).trim(),
          name: String(t.name ?? t.id).trim(),
          parentId: String(t.parent?.id ?? t.parentId ?? '').trim(),
          parentName: String(t.parent?.name ?? t.parentName ?? '').trim(),
        }));
      return { ok: true, loginCode: cleanCode, items };
    } finally {
      tracked.release();
    }
  }

  async function getStorySplitContext({ requirementId, teamId = '' } = {}) {
    runtime.assertActive();
    await runtime.resolveAuthSession({ allowSignedOut: false });
    const cleanReqId = String(requirementId ?? '').trim();
    if (!cleanReqId) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '缺少需求标识 requirementId');
    }
    const tracked = runtime.trackController();
    const signal = tracked.controller.signal;
    try {
      const portalLinks = runtime.portalLinks;
      const detail = await api.getRequirementOne({ id: cleanReqId, signal });
      const resolvedReqId = String(detail?.id ?? cleanReqId).trim();
      const reqNo = String(detail?.no ?? detail?.requirementNo ?? '').trim();
      const reqName = String(detail?.name ?? detail?.summary ?? '').trim() || reqNo || resolvedReqId;
      const preferredTeamId = String(teamId ?? detail?.team?.id ?? '').trim();

      const [
        itemsSettled,
        storiesSettled,
        attachmentsSettled,
        optionsSettled,
        prioritiesSettled,
        controlSettled,
        defaultTplSettled,
        teamUsersSettled,
      ] = await Promise.allSettled([
        listRequirementItemsMerged({ requirementId: resolvedReqId, reqCode: reqNo, signal }),
        api.getRequirementStoriesPaged({ id: resolvedReqId, pageSize: 100, signal }),
        attachmentStage.listRequirementAttachments({ requirementId: resolvedReqId, signal }),
        api.getStoryOptions({ signal }),
        api.getIssuePriorities({ signal }),
        preferredTeamId ? api.controlAddStory({ requirementId: resolvedReqId, teamId: preferredTeamId, signal }) : Promise.resolve({ ok: true }),
        preferredTeamId ? api.getStoryDefault({ teamId: preferredTeamId, signal }) : Promise.resolve(null),
        preferredTeamId ? api.listTeamUsers({ teamId: preferredTeamId, typeId: 'employee', signal }) : Promise.resolve([]),
      ]);

      const mergedItems = itemsSettled.status === 'fulfilled' ? itemsSettled.value.items : [];
      const existingStoriesRaw = storiesSettled.status === 'fulfilled' ? (storiesSettled.value.items || []) : [];
      const existingStories = existingStoriesRaw.map((st) => ({
        id: String(st?.id ?? '').trim(),
        code: String(st?.code ?? '').trim(),
        summary: String(st?.summary ?? '').trim(),
        stateName: String(st?.state?.name ?? '').trim(),
        teamName: String(st?.team?.name ?? '').trim(),
        managerName: String(st?.manager?.name ?? '').trim(),
        planOnlineDate: String(st?.planOnlineDate ?? '').trim().slice(0, 10),
        portalUrl: portalLinks.storyUrl(st?.id || st?.code),
      }));

      const rawAtts = attachmentsSettled.status === 'fulfilled'
        ? (Array.isArray(attachmentsSettled.value?.items)
          ? attachmentsSettled.value.items
          : (Array.isArray(attachmentsSettled.value?.attachments) ? attachmentsSettled.value.attachments : []))
        : [];
      const attachments = rawAtts.map((a) => ({
        id: String(a?.attachmentId ?? a?.id ?? '').trim(),
        fileName: String(a?.fileName ?? a?.name ?? '').trim(),
        type: String(a?.type ?? 'req_document').trim(),
        fileSize: Number(a?.fileSize ?? a?.size ?? 0) || 0,
        uploadDate: String(a?.uploadDate ?? '').trim(),
      })).filter((a) => a.id);

      const rawOpts = optionsSettled.status === 'fulfilled' && optionsSettled.value && typeof optionsSettled.value === 'object'
        ? optionsSettled.value
        : {};
      const categories = Array.isArray(rawOpts.storyCategoryList) && rawOpts.storyCategoryList.length > 0
        ? rawOpts.storyCategoryList.map((c) => ({ id: String(c.id), name: String(c.name) }))
        : [{ id: 'requirement', name: '需求类' }];

      const rawPriorities = prioritiesSettled.status === 'fulfilled' && Array.isArray(prioritiesSettled.value)
        ? prioritiesSettled.value
        : [];
      const priorities = rawPriorities.length > 0
        ? rawPriorities.map((p) => ({ id: String(p.id), name: String(p.name) }))
        : [
          { id: 'highest', name: '极高' },
          { id: 'high', name: '高' },
          { id: 'medium', name: '中' },
          { id: 'low', name: '低' },
          { id: 'lowest', name: '极低' },
        ];

      let controlCheck = { allowed: true, reason: '' };
      if (!reqNo) {
        controlCheck = { allowed: false, reason: '此需求暂无需求编号，暂不允许拆分用户故事' };
      } else if (controlSettled.status === 'rejected') {
        const err = controlSettled.reason;
        const status = Number(err?.httpStatus ?? 0);
        const msg = String(err?.message ?? '').trim();
        // 仅当服务端明确返回业务门禁拒绝（HTTP 400 / 403）时才阻断；404/503（如接口未部署或旧版挡板）不误锁工作区，留待落库时由服务端最终校验
        if (msg && (status === 400 || status === 403)) {
          controlCheck = { allowed: false, reason: msg };
        }
      }

      const defaultTpl = defaultTplSettled.status === 'fulfilled' ? defaultTplSettled.value : null;
      const defaultTeam = defaultTpl?.team?.id
        ? {
          id: String(defaultTpl.team.id).trim(),
          name: String(defaultTpl.team.name ?? defaultTpl.team.id).trim(),
          parentName: String(defaultTpl.team.parent?.name ?? '').trim(),
        }
        : (preferredTeamId
          ? { id: preferredTeamId, name: String(detail?.team?.name ?? preferredTeamId).trim(), parentName: '' }
          : null);

      const defaultManagerRaw = defaultTpl?.team?.managerUser ?? defaultTpl?.createUser ?? null;
      const defaultManager = defaultManagerRaw?.loginCode
        ? {
          loginCode: String(defaultManagerRaw.loginCode).trim(),
          name: String(defaultManagerRaw.name ?? defaultManagerRaw.loginCode).trim(),
          typeId: String(defaultManagerRaw.type?.id ?? 'employee').trim() || 'employee',
        }
        : null;

      const teamUsersRaw = teamUsersSettled.status === 'fulfilled'
        ? (Array.isArray(teamUsersSettled.value) ? teamUsersSettled.value : (teamUsersSettled.value?.items || []))
        : [];
      const defaultTeamUsers = teamUsersRaw
        .filter((u) => u && u.loginCode)
        .map((u) => ({
          loginCode: String(u.loginCode).trim(),
          name: String(u.name ?? u.loginCode).trim(),
          typeId: String(u.type?.id ?? 'employee').trim() || 'employee',
        }));

      const requirementMeta = {
        stageName: String(detail?.stage?.name ?? '').trim(),
        stateName: String(detail?.state?.name ?? '').trim(),
        modeName: String(detail?.mode?.name ?? '').trim(),
        managerName: String(detail?.manager?.name ?? detail?.managerUser?.name ?? '').trim(),
        businessOwnerName: String(detail?.businessOwner?.name ?? detail?.businessOwnerUser?.name ?? '').trim(),
        portalUrl: portalLinks.requirementUrl(resolvedReqId || reqNo),
        backgroundSummary: String(stripHtmlToText(String(detail?.backGround ?? ''))?.text ?? '').slice(0, 800),
        descriptionSummary: String(stripHtmlToText(String(detail?.description ?? ''))?.text ?? '').slice(0, 800),
      };

      const sessionRes = storygenSession.createSession({
        requirementId: resolvedReqId,
        requirementNo: reqNo,
        requirementName: reqName,
        requirementMeta,
        controlCheck,
        availableReqItems: mergedItems,
        existingStories,
        attachments,
        defaultTeam,
        defaultManager,
        defaultPriority: priorities.find((p) => p.id === 'medium') || priorities[0] || { id: 'medium', name: '中' },
        defaultCategory: categories.find((c) => c.id === 'requirement') || categories[0] || { id: 'requirement', name: '需求类' },
      });

      return {
        ok: true,
        session: sessionRes.session,
        reused: sessionRes.reused,
        options: {
          categories,
          priorities,
          defaultTeamUsers,
        },
      };
    } finally {
      tracked.release();
    }
  }

  async function commitStorygenSession(sessionId, input = {}) {
    runtime.assertActive();
    await runtime.resolveAuthSession({ allowSignedOut: false });
    const pre = storygenSession.precheckSession(sessionId);
    const snap = pre.session;

    const filterKeys = Array.isArray(input.storyKeys) && input.storyKeys.length > 0
      ? new Set(input.storyKeys.map((k) => String(k ?? '').trim()).filter(Boolean))
      : null;

    const targets = snap.stories.filter((st) => {
      if (st.selected === false || st.commitStatus === 'created') return false;
      if (filterKeys && !filterKeys.has(st.storyKey)) return false;
      return true;
    });

    if (targets.length === 0) {
      return {
        ok: true,
        createdCount: 0,
        failedCount: 0,
        results: [],
        session: snap,
      };
    }

    if (snap.controlCheck?.allowed === false) {
      throw new WorkbenchError(ERROR_CODES.FORBIDDEN, snap.controlCheck.reason || '当前需求不满足新建用户故事条件');
    }

    // 检查目标子集本地预检
    const blocking = [];
    for (const st of targets) {
      for (const iss of st.validation?.commitIssues || []) {
        blocking.push(`${st.summary || st.storyKey}：${iss.message}`);
      }
    }
    if (blocking.length > 0) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `落库预检未通过：${blocking[0]}`);
    }

    const tracked = runtime.trackController();
    const signal = tracked.controller.signal;
    const portalLinks = runtime.portalLinks;
    const defaultTplCache = new Map();
    const results = [];
    let createdCount = 0;
    let failedCount = 0;

    try {
      for (const st of targets) {
        storygenSession.recordStoryCommitState(snap.sessionId, st.storyKey, {
          commitStatus: 'creating',
          commitError: '',
        });
        const mainTeamId = String(st.team?.id ?? '').trim();
        try {
          let tpl = defaultTplCache.get(mainTeamId);
          if (!tpl) {
            try {
              tpl = await api.getStoryDefault({ teamId: mainTeamId, signal });
            } catch {
              tpl = {};
            }
            defaultTplCache.set(mainTeamId, tpl);
          }

          // 落库前按原 DOP EditorV4_index.vue 协议将 AC 配图逐张上传 POST /uam/api/tempFile 并原地嵌入 <img src="filePath" />（保留缩放比例）
          const hasInlineHtml = Boolean(String(st.descriptionHtml ?? '').trim());
          const inlineImgIds = new Set();
          if (hasInlineHtml) {
            for (const m of String(st.descriptionHtml).matchAll(/(?:data-img-id=["']|src=["']ac-img:\/\/)([a-zA-Z0-9_-]+)/giu)) {
              inlineImgIds.add(m[1]);
            }
          }
          const imagesToUpload = (st.acImages || []).filter((im) => (
            !hasInlineHtml || inlineImgIds.has(im.id)
          ));
          const preparedImages = [];
          for (const im of imagesToUpload) {
            let remotePath = String(im.remoteFilePath ?? '').trim();
            if (!remotePath) {
              const mData = /^data:([^;]+);base64,(.+)$/u.exec(String(im.dataUrl ?? ''));
              if (!mData) {
                throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `图片 ${im.fileName || im.id} 内容无效，请重新粘贴上传`);
              }
              const imgBuf = Buffer.from(mData[2], 'base64');
              const uploaded = await api.uploadTempFile({
                buffer: imgBuf,
                fileName: im.fileName || `${im.id}.png`,
                mimeType: im.mimeType || mData[1] || 'image/png',
                signal,
              });
              remotePath = String(uploaded?.filePath ?? uploaded?.data?.filePath ?? '').trim();
              if (!remotePath) {
                throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, `图片 ${im.fileName || im.id} 上传成功但未返回 filePath`);
              }
              storygenSession.recordStoryImageRemotePath(snap.sessionId, st.storyKey, im.id, remotePath);
            }
            preparedImages.push({ ...im, remoteFilePath: remotePath });
          }

          const descriptionHtml = resolveAcHtmlForCommit(st, preparedImages);
          const assistanceStories = (st.assistanceStories || [])
            .filter((a) => a?.team?.id && a?.manager?.loginCode)
            .map((a) => ({
              team: { id: a.team.id, name: a.team.name || a.team.id },
              manager: { loginCode: a.manager.loginCode, name: a.manager.name || a.manager.loginCode },
            }));

          const reqItems = (st.reqItems || [])
            .filter((ri) => ri?.id)
            .map((ri) => ({
              id: ri.id,
              code: ri.code || '',
              name: ri.name || '',
              version: ri.version || '',
              initId: ri.initId || '',
            }));

          const payload = {
            ...(tpl && typeof tpl === 'object' ? tpl : {}),
            requirement: {
              id: snap.requirementId,
              ...(snap.requirementNo ? { no: snap.requirementNo } : {}),
            },
            summary: st.summary,
            description: descriptionHtml,
            descAsA: st.descAsA || '',
            descIWant: st.descIWant || '',
            descSoThat: st.descSoThat || '',
            accountingRule: st.accountingRule || null,
            team: {
              ...(tpl?.team && typeof tpl.team === 'object' ? tpl.team : {}),
              id: mainTeamId,
              name: st.team?.name || tpl?.team?.name || mainTeamId,
            },
            manager: {
              loginCode: st.manager.loginCode,
              name: st.manager.name || st.manager.loginCode,
            },
            assignee: {
              loginCode: st.manager.loginCode,
              name: st.manager.name || st.manager.loginCode,
            },
            priority: st.priority?.id ? { id: st.priority.id, name: st.priority.name || st.priority.id } : null,
            category: st.category?.id ? { id: st.category.id, name: st.category.name || st.category.id } : { id: 'requirement', name: '需求类' },
            planOnlineDate: st.planOnlineDate || null,
            storyPoint: st.storyPoint ?? null,
            assistanceStories,
            reqItems,
          };

          const created = await api.createMainStory({
            teamId: mainTeamId,
            body: payload,
            signal,
          });
          const createdId = String(created?.id ?? '').trim();
          const createdCode = String(created?.code ?? '').trim();
          const createdUrl = portalLinks.storyUrl(createdId || createdCode);
          storygenSession.recordStoryCommitState(snap.sessionId, st.storyKey, {
            commitStatus: 'created',
            createdStoryId: createdId,
            createdStoryCode: createdCode,
            createdPortalUrl: createdUrl,
            commitError: '',
          });
          createdCount += 1;
          results.push({
            storyKey: st.storyKey,
            ok: true,
            storyId: createdId,
            storyCode: createdCode,
            portalUrl: createdUrl,
          });
        } catch (err) {
          const msg = String(err?.message ?? '创建用户故事失败').trim();
          storygenSession.recordStoryCommitState(snap.sessionId, st.storyKey, {
            commitStatus: 'failed',
            commitError: msg,
          });
          failedCount += 1;
          results.push({
            storyKey: st.storyKey,
            ok: false,
            error: msg,
          });
        }
      }

      logger?.('workbench.storygen.batch_commit', {
        sessionId: snap.sessionId,
        attempted: targets.length,
        createdCount,
        failedCount,
      });

      return {
        ok: failedCount === 0,
        createdCount,
        failedCount,
        results,
        session: storygenSession.getSession(snap.sessionId).session,
      };
    } finally {
      tracked.release();
    }
  }

  return Object.freeze({
    getRequirements,
    searchRmpDocs,
    listMyReqDocs,
    listProposableOaDocs,
    proposeOaRequirement,
    getRmpUploadMeta,
    uploadBusinessReqDoc,
    uploadDeliverableToRdp,
    getRmpDocVersions,
    publishRmpDocVersion,
    getRmpOutline,
    readRequirementDetail,
    readRequirementStories,
    readStoryDetail,
    readRmpSection,
    searchKnowledgeBase: kbApi.searchKnowledgeBase,
    listKnowledgeDocs: kbApi.listKnowledgeDocs,
    listRequirementAttachments: attachmentStage.listRequirementAttachments,
    downloadRequirementAttachment: attachmentStage.downloadRequirementAttachment,
    inspectDocument: docInspector.inspectDocument,
    listTemplates: templateStore.listTemplates,
    fetchTemplate: templateStore.fetchTemplate,
    renderDocument,
    deliverDocument,
    readDeliveryBinary: deliverableRegistry.readDeliveryBinary,
    buildPrompt,
    listDocgenSessions: docgenSession.listSessions,
    createDocgenSession: docgenSession.createSession,
    getDocgenSession: docgenSession.getSession,
    setDocgenAnalysis: docgenSession.setAnalysisSections,
    updateDocgenOutline: docgenSession.updateOutline,
    saveManualDocgenChapter: docgenSession.saveManualChapterEdit,
    saveDocgenSection: docgenSession.saveSection,
    buildDocgenStepTransition: docgenSession.buildStepTransitionPrompt,
    buildDocgenChapterAction: docgenSession.buildChapterActionPrompt,
    applyDocgenRevision: docgenSession.applyRevision,
    dismissDocgenRevision: docgenSession.dismissRevision,
    uploadDocgenAsset: docgenSession.uploadAsset,
    readDocgenAsset: docgenSession.readAsset,
    syncDocgenSession: docgenSession.syncFromAgent,
    renderDocgenSession,
    listRdpFolders,
    landDocgenSessionToRdp,
    listRequirementItemsMerged,
    readRequirementItemContent,
    getStorySplitContext,
    listUamTeams,
    listUamTeamUsers,
    searchUamUsers,
    listUamUserTeams,
    listStorygenSessions: storygenSession.listSessions,
    createStorygenSession: storygenSession.createSession,
    getStorygenSession: storygenSession.getSession,
    updateStorygenContext: storygenSession.updateContext,
    addManualStorygenStory: storygenSession.addManualStory,
    removeStorygenStory: storygenSession.removeStory,
    saveManualStorygenStory: storygenSession.saveManualStory,
    addStorygenImage: storygenSession.addStoryImage,
    removeStorygenImage: storygenSession.removeStoryImage,
    batchAssignStorygenSchedule: storygenSession.batchAssignSchedule,
    applyStorygenRevision: storygenSession.applyRevision,
    dismissStorygenRevision: storygenSession.dismissRevision,
    buildStorygenStepTransition: storygenSession.buildStepTransitionPrompt,
    buildStorygenStoryAction: storygenSession.buildStoryActionPrompt,
    precheckStorygenSession: storygenSession.precheckSession,
    syncStorygenSession: storygenSession.syncFromAgent,
    commitStorygenSession,
    _internal: Object.freeze({
      kbApi,
      attachmentStage,
      docInspector,
      templateStore,
      docRenderer,
      deliverableRegistry,
      docgenSession,
      storygenSession,
      rdpLanding,
    }),
  });
}
