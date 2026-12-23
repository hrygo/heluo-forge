/**
 * 研发域（主办/辅办用户故事详情、系统变更详情）外链路由器。
 */

/**
 * 基于已安全清洗的 `join(subPath)` 构造研发域外链方法。
 *
 * @param {(subPath: string) => string} join
 */
export function buildDevLinks(join) {
  return Object.freeze({
    devStoryUrl(id, storyTypeId = '') {
      const clean = String(id ?? '').trim();
      if (!clean) return '';
      const path = String(storyTypeId ?? '').trim() === 'assistance_story'
        ? '/dop/asd/assisStoryDetail'
        : '/dop/asd/storyDetail';
      return join(`${path}?id=${encodeURIComponent(clean)}`);
    },
    systemChangeUrl(id) {
      const clean = String(id ?? '').trim();
      return clean ? join(`/dop/asd/systemChange?id=${encodeURIComponent(clean)}`) : '';
    },
  });
}
