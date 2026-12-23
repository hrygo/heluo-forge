/**
 * 研发域业务编排：四角色研发用户故事列表、角色计数聚合与故事下挂系统变更查询。
 *
 * 严格约束：
 *   1. 仅只读透传与白名单投影，不写上游平台；
 *   2. 列表项按上游实测原样投影（不补发 N+1 详情请求，列表无 `mode` 时返回 `null`）；
 *   3. 共享模式字典单飞缓存解耦调用方 AbortSignal 并带代次校验防脏回写。
 */
import { ERROR_CODES, toErrorEnvelope, WorkbenchError } from '../../shared/errors.mjs';
import { stripHtmlToText } from '../../shared/prompt-utils.mjs';
import { createDevApi, DEV_STORY_ROLES } from './api.mjs';

function projectUser(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const loginCode = String(raw.loginCode ?? '').trim();
  const name = String(raw.name ?? '').trim();
  if (!loginCode && !name) return null;
  return { loginCode, name };
}

function projectNamedEnum(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = raw.id === undefined || raw.id === null ? '' : String(raw.id);
  const name = raw.name === undefined || raw.name === null ? '' : String(raw.name);
  if (!id && !name) return null;
  return { id, name };
}

function projectStoryItem(item, portalLinks) {
  const id = String(item?.id ?? '').trim();
  const code = String(item?.code ?? '').trim();
  const type = projectNamedEnum(item?.type);
  return {
    id,
    code,
    summary: String(item?.summary ?? ''),
    type,
    state: projectNamedEnum(item?.state),
    progressState: projectNamedEnum(item?.progressState),
    scheduleDelay: Number(item?.scheduleDelay ?? 0) === 1 ? 1 : 0,
    releaseDelay: Number(item?.releaseDelay ?? 0) === 1 ? 1 : 0,
    planOnlineDate: item?.planOnlineDate ? String(item.planOnlineDate) : null,
    createDate: item?.createDate ? String(item.createDate) : null,
    assignee: projectUser(item?.assignee),
    manager: projectUser(item?.manager),
    portalUrl: portalLinks?.devStoryUrl?.(id || code, type?.id ?? '') ?? '',
  };
}

function resolveChangeMode(rawMode, modeDict) {
  if (!rawMode) return null;
  if (typeof rawMode === 'object') {
    const id = rawMode.id === undefined || rawMode.id === null ? '' : String(rawMode.id).trim();
    const name = rawMode.name === undefined || rawMode.name === null
      ? (modeDict?.get(id) ?? '')
      : String(rawMode.name).trim();
    if (!id && !name) return null;
    return { id, name: name || id };
  }
  const key = String(rawMode).trim();
  if (!key) return null;
  return { id: key, name: modeDict?.get(key) ?? key };
}

function projectChangeItem(item, portalLinks, modeDict) {
  const id = String(item?.id ?? '').trim();
  const code = String(item?.code ?? '').trim();
  return {
    id,
    code,
    summary: String(item?.summary ?? ''),
    parentId: item?.parentId ? String(item.parentId) : '',
    type: projectNamedEnum(item?.type),
    mode: resolveChangeMode(item?.mode, modeDict),
    state: projectNamedEnum(item?.state),
    progressState: projectNamedEnum(item?.progressState),
    scheduleDelay: Number(item?.scheduleDelay ?? 0) === 1 ? 1 : 0,
    releaseDelay: Number(item?.releaseDelay ?? 0) === 1 ? 1 : 0,
    planOnlineDate: item?.planOnlineDate ? String(item.planOnlineDate) : null,
    createDate: item?.createDate ? String(item.createDate) : null,
    assignee: projectUser(item?.assignee),
    portalUrl: portalLinks?.systemChangeUrl?.(id) ?? '',
  };
}

function extractPlainText(raw) {
  if (raw === null || raw === undefined) return '';
  if (Array.isArray(raw)) {
    return raw
      .map((entry) => {
        if (typeof entry === 'string') return stripHtmlToText(entry).text;
        if (entry && typeof entry === 'object') {
          return stripHtmlToText(entry.text ?? entry.content ?? entry.name ?? '').text;
        }
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  if (typeof raw === 'string') {
    const parsed = stripHtmlToText(raw);
    return parsed.isEmptyPlaceholder ? '' : parsed.text;
  }
  return '';
}

function projectSubSystems(rawList) {
  if (!Array.isArray(rawList)) return [];
  return rawList
    .filter((item) => item && typeof item === 'object')
    .map((item) => ({
      id: String(item.id ?? '').trim(),
      name: String(item.name ?? item.code ?? '').trim(),
      description: String(item.description ?? '').trim(),
    }))
    .filter((item) => item.name || item.description);
}

/**
 * 创建研发域服务实例。
 *
 * @param {{ runtime: ReturnType<import('../../shared/session-runtime.mjs').createSessionRuntime>, logger?: Function }} options
 */
export function createDevDomain({ runtime, logger }) {
  const api = createDevApi(() => runtime.dopClient);

  /** @type {Map<string, Map<string, string>>} */
  const modeDictCache = new Map();
  /** @type {Map<string, Promise<Map<string, string>>>} */
  const inFlightModeDict = new Map();
  let cacheGeneration = 0;

  function clearCaches() {
    cacheGeneration += 1;
    modeDictCache.clear();
    inFlightModeDict.clear();
  }

  runtime.onConfigChange(clearCaches);
  runtime.onDispose(clearCaches);

  async function loadModeDict(sessionKey) {
    const existing = modeDictCache.get(sessionKey);
    if (existing) return existing;
    const inflight = inFlightModeDict.get(sessionKey);
    if (inflight) return inflight;

    const myGen = cacheGeneration;
    const tracked = runtime.trackController();
    const task = (async () => {
      try {
        const raw = await api.getSystemChangeModes({ signal: tracked.controller.signal });
        const dict = new Map();
        if (Array.isArray(raw)) {
          for (const entry of raw) {
            const id = String(entry?.id ?? '').trim();
            const name = String(entry?.name ?? '').trim();
            if (id && name) dict.set(id, name);
          }
        }
        if (myGen === cacheGeneration && dict.size > 0) {
          modeDictCache.set(sessionKey, dict);
        }
        return dict;
      } catch {
        // 模式字典加载失败降级为空表，不阻断故事下变更列表展示
        return new Map();
      } finally {
        tracked.release();
        if (inFlightModeDict.get(sessionKey) === task) {
          inFlightModeDict.delete(sessionKey);
        }
      }
    })();

    inFlightModeDict.set(sessionKey, task);
    return task;
  }

  async function getDevStories({
    role = 'assignedToMe',
    includeRoleCounts = true,
    pageSize = 50,
  } = {}) {
    runtime.assertActive();
    const cleanRole = String(role ?? 'assignedToMe').trim() || 'assignedToMe';
    if (!DEV_STORY_ROLES.includes(cleanRole)) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `不支持的研发故事角色视角: ${cleanRole}`);
    }

    await runtime.resolveAuthSession({ allowSignedOut: false });
    const tracked = runtime.trackController();
    const signal = tracked.controller.signal;
    const portalLinks = runtime.portalLinks;
    const endpointKind = runtime.endpointKind;
    const isLoopbackEndpoint = runtime.isLoopbackEndpoint;

    try {
      const otherRoles = includeRoleCounts
        ? DEV_STORY_ROLES.filter((candidate) => candidate !== cleanRole)
        : [];

      const [activeRaw, ...otherResults] = await Promise.all([
        api.listMyStories({ role: cleanRole, pageNum: 1, pageSize, signal }),
        ...otherRoles.map((candidate) =>
          api.listMyStories({ role: candidate, pageNum: 1, pageSize: 1, signal })
            .then((data) => ({ ok: true, role: candidate, data }))
            .catch((err) => ({ ok: false, role: candidate, err })),
        ),
      ]);

      if (!activeRaw || typeof activeRaw !== 'object' || !Array.isArray(activeRaw.items)) {
        throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, '研发用户故事列表响应格式异常', {
          upstream: 'dop-api',
        });
      }

      const items = activeRaw.items.map((item) => projectStoryItem(item, portalLinks));
      const activeTotal = Number(activeRaw.totalItems ?? items.length);

      /** @type {Record<string, number | null>} */
      const roleCounts = {
        assignedToMe: null,
        managedByMe: null,
        acceptanceByMe: null,
        createdByMe: null,
      };
      roleCounts[cleanRole] = Number.isFinite(activeTotal) ? activeTotal : items.length;

      const partialErrors = [];
      for (const settled of otherResults) {
        if (settled.ok) {
          const total = Number(settled.data?.totalItems ?? (Array.isArray(settled.data?.items) ? settled.data.items.length : 0));
          roleCounts[settled.role] = Number.isFinite(total) ? total : 0;
        } else {
          const env = toErrorEnvelope(settled.err, { endpointKind, partialData: null });
          const errItem = { domain: 'dop', routeKey: `dev.stories.${settled.role}`, ...env.error };
          partialErrors.push(errItem);
          logger?.('workbench.api.partial_error', errItem);
        }
      }

      return {
        ok: true,
        endpointKind,
        isLoopbackEndpoint,
        role: cleanRole,
        roleCounts,
        stories: {
          items,
          totalItems: Number.isFinite(activeTotal) ? activeTotal : items.length,
        },
        partialErrors,
      };
    } finally {
      tracked.release();
    }
  }

  async function getDevStoryChanges({ storyId } = {}) {
    runtime.assertActive();
    const cleanId = String(storyId ?? '').trim();
    if (cleanId === '') {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '缺少用户故事标识 storyId');
    }

    const authState = await runtime.resolveAuthSession({ allowSignedOut: false });
    const tracked = runtime.trackController();
    const signal = tracked.controller.signal;
    const portalLinks = runtime.portalLinks;
    const endpointKind = runtime.endpointKind;
    const isLoopbackEndpoint = runtime.isLoopbackEndpoint;

    try {
      const [rawChanges, modeDict] = await Promise.all([
        api.listStorySystemChanges({ storyId: cleanId, signal }),
        loadModeDict(authState.sessionKey),
      ]);

      if (!Array.isArray(rawChanges)) {
        throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, '故事下系统变更列表应返回纯数组', {
          upstream: 'dop-api',
        });
      }

      const items = rawChanges.map((item) => projectChangeItem(item, portalLinks, modeDict));

      return {
        ok: true,
        endpointKind,
        isLoopbackEndpoint,
        storyId: cleanId,
        items,
        totalItems: items.length,
      };
    } finally {
      tracked.release();
    }
  }

  async function getDevChangeDetail({ changeId, storyId = '' } = {}) {
    runtime.assertActive();
    const cleanChangeId = String(changeId ?? '').trim();
    if (cleanChangeId === '') {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '缺少系统变更标识 changeId');
    }

    const authState = await runtime.resolveAuthSession({ allowSignedOut: false });
    const tracked = runtime.trackController();
    const signal = tracked.controller.signal;
    const portalLinks = runtime.portalLinks;
    const endpointKind = runtime.endpointKind;
    const isLoopbackEndpoint = runtime.isLoopbackEndpoint;

    try {
      const [rawDetail, modeDict] = await Promise.all([
        api.getSystemChangeOne({ id: cleanChangeId, signal }),
        loadModeDict(authState.sessionKey),
      ]);

      if (!rawDetail || typeof rawDetail !== 'object' || Array.isArray(rawDetail)) {
        throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, '系统变更详情响应格式异常', {
          upstream: 'dop-api',
        });
      }

      const resolvedParentId = String(storyId || rawDetail.parentId || '').trim();
      let rawStory = null;
      if (resolvedParentId) {
        rawStory = await api.getStoryOne({ id: resolvedParentId, signal }).catch(() => null);
      }

      const sections = [];
      const directAc = extractPlainText(rawDetail.acceptanceCriteria ?? rawDetail.acceptance_criteria);
      const descriptionText = extractPlainText(rawDetail.description);
      if (directAc) {
        sections.push({ key: 'change_ac', label: '系统变更 AC', text: directAc });
      } else if (descriptionText) {
        sections.push({ key: 'change_ac', label: '系统变更 AC', text: descriptionText });
      }
      const aiAc = extractPlainText(rawDetail.aiAcceptanceCriteria);
      if (aiAc) {
        sections.push({ key: 'ai_ac', label: 'AI 验收标准（参考）', text: aiAc });
      }

      const storyAc = extractPlainText(rawStory?.storyAC ?? rawStory?.story_ac);
      const changeIdOut = String(rawDetail.id ?? cleanChangeId).trim();
      const storyTypeId = String(rawStory?.type?.id ?? '').trim();

      return {
        ok: true,
        endpointKind,
        isLoopbackEndpoint,
        change: {
          id: changeIdOut,
          code: String(rawDetail.code ?? '').trim(),
          summary: String(rawDetail.summary ?? ''),
          parentId: resolvedParentId,
          mode: resolveChangeMode(rawDetail.mode, modeDict),
          state: projectNamedEnum(rawDetail.state),
          assignee: projectUser(rawDetail.assignee),
          manager: projectUser(rawDetail.manager),
          subSystems: projectSubSystems(rawDetail.subSystems),
          schedule: {
            devStartDate: rawDetail.devStartDate ? String(rawDetail.devStartDate) : null,
            devEndDate: rawDetail.devEndDate ? String(rawDetail.devEndDate) : null,
            acceptanceStartDate: rawDetail.acceptanceStartDate ? String(rawDetail.acceptanceStartDate) : null,
            acceptanceEndDate: rawDetail.acceptanceEndDate ? String(rawDetail.acceptanceEndDate) : null,
            regressionStartDate: rawDetail.regressionStartDate ? String(rawDetail.regressionStartDate) : null,
            regressionEndDate: rawDetail.regressionEndDate ? String(rawDetail.regressionEndDate) : null,
          },
          portalUrl: portalLinks?.systemChangeUrl?.(changeIdOut) ?? '',
        },
        acceptance: {
          hasCriteria: sections.length > 0,
          sections,
        },
        storyContext: rawStory
          ? {
            id: String(rawStory.id ?? resolvedParentId).trim(),
            code: String(rawStory.code ?? '').trim(),
            summary: String(rawStory.summary ?? ''),
            storyAc,
            portalUrl: portalLinks?.devStoryUrl?.(String(rawStory.id ?? resolvedParentId).trim(), storyTypeId) ?? '',
          }
          : null,
      };
    } finally {
      tracked.release();
    }
  }

  return Object.freeze({
    getDevStories,
    getDevStoryChanges,
    getDevChangeDetail,
  });
}
