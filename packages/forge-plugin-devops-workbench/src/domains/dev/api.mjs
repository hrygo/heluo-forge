/**
 * 研发域（我的研发用户故事、故事下挂系统变更、变更模式字典与变更详情）API 适配器。
 * 统一复用 `shared/dop-client`（DOP 裸 Authorization 头 + 403 刷新重试）。
 */
import { ERROR_CODES, WorkbenchError } from '../../shared/errors.mjs';

export const DEV_STORY_ROLES = Object.freeze([
  'assignedToMe',
  'managedByMe',
  'acceptanceByMe',
  'createdByMe',
]);

/**
 * 创建研发域上游 API 客户端。
 *
 * @param {(() => object) | { getDopClient: () => object }} getDopOrPorts
 */
export function createDevApi(getDopOrPorts) {
  const getDopClient = typeof getDopOrPorts === 'function' ? getDopOrPorts : getDopOrPorts?.getDopClient;

  const dop = () => {
    const client = typeof getDopClient === 'function' ? getDopClient() : getDopClient;
    if (!client || typeof client.requestDop !== 'function') {
      throw new WorkbenchError(ERROR_CODES.CONFIG_MISSING, undefined, { upstream: 'dop-api' });
    }
    return client;
  };

  return Object.freeze({
    listMyStories({ role = '', pageNum = 1, pageSize = 50, signal, requestId } = {}) {
      const cleanRole = String(role ?? '').trim();
      if (cleanRole !== '' && !DEV_STORY_ROLES.includes(cleanRole)) {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `不支持的研发故事角色视角: ${cleanRole}`, { requestId });
      }
      const query = {
        typeIds: 'main_story,assistance_story',
        pageNum,
        pageSize,
      };
      if (cleanRole !== '') {
        query[cleanRole] = 'true';
      }
      return dop().requestDop({
        method: 'GET',
        path: '/asd/api/issue/myIssue/list',
        query,
        routeKey: cleanRole ? `dev.stories.${cleanRole}` : 'dev.stories.all',
        signal,
        requestId,
      });
    },

    listStorySystemChanges({ storyId, signal, requestId } = {}) {
      const cleanId = String(storyId ?? '').trim();
      if (cleanId === '') {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '缺少用户故事标识 storyId', { requestId });
      }
      return dop().requestDop({
        method: 'GET',
        path: `/asd/api/story/${encodeURIComponent(cleanId)}/systemChange/list`,
        routeKey: 'dev.story.changes',
        signal,
        requestId,
      });
    },

    getSystemChangeModes({ signal, requestId } = {}) {
      return dop().requestDop({
        method: 'GET',
        path: '/asd/api/systemChange/mode/all',
        routeKey: 'dev.systemChange.modes',
        signal,
        requestId,
      });
    },

    getSystemChangeOne({ id, signal, requestId } = {}) {
      const cleanId = String(id ?? '').trim();
      if (cleanId === '') {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '缺少系统变更标识 id', { requestId });
      }
      return dop().requestDop({
        method: 'GET',
        path: `/asd/api/systemChange/one/${encodeURIComponent(cleanId)}`,
        routeKey: 'dev.systemChange.one',
        signal,
        requestId,
      });
    },

    getSystemChangeBriefByCode({ code, signal, requestId } = {}) {
      const cleanCode = String(code ?? '').trim();
      if (cleanCode === '') {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '缺少系统变更编号 code', { requestId });
      }
      return dop().requestDop({
        method: 'GET',
        path: `/asd/api/systemChange/code/${encodeURIComponent(cleanCode)}/brief`,
        routeKey: 'dev.systemChange.brief',
        signal,
        requestId,
      });
    },

    getStoryOne({ id, signal, requestId } = {}) {
      const cleanId = String(id ?? '').trim();
      if (cleanId === '') {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '缺少用户故事标识 storyId', { requestId });
      }
      return dop().requestDop({
        method: 'GET',
        path: `/asd/api/story/one/${encodeURIComponent(cleanId)}`,
        routeKey: 'dev.story.one',
        signal,
        requestId,
      });
    },
  });
}
