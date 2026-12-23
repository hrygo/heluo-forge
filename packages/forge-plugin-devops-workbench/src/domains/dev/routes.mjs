/**
 * 研发域同源 HTTP 路由表：`/dev/stories`、`/dev/stories/:storyId/changes` 与 `/dev/changes/:changeId/detail`。
 */

/**
 * 声明研发域路由。
 *
 * @param {{ getDevStories: Function, getDevStoryChanges: Function, getDevChangeDetail: Function }} service
 * @param {{ toIntOrDefault: Function }} helpers
 */
export function createDevRoutes(service, { toIntOrDefault }) {
  return [
    {
      path: '/dev/stories',
      methods: ['GET'],
      allow: 'GET',
      async handler({ params }) {
        const includeFlag = params?.get('includeRoleCounts');
        const includeRoleCounts = includeFlag === null || includeFlag === ''
          ? true
          : (includeFlag !== '0' && includeFlag !== 'false');
        return service.getDevStories({
          role: params?.get('role') || 'assignedToMe',
          includeRoleCounts,
          pageSize: toIntOrDefault(params?.get('pageSize'), 50, 1, 200),
        });
      },
    },
    {
      path: '/dev/stories/:storyId/changes',
      methods: ['GET'],
      allow: 'GET',
      async handler({ pathParams }) {
        return service.getDevStoryChanges({
          storyId: pathParams?.storyId || '',
        });
      },
    },
    {
      path: '/dev/changes/:changeId/detail',
      methods: ['GET'],
      allow: 'GET',
      async handler({ pathParams, params }) {
        return service.getDevChangeDetail({
          changeId: pathParams?.changeId || '',
          storyId: params?.get('storyId') || '',
        });
      },
    },
  ];
}
