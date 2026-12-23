/**
 * 总览域同源 HTTP 路由表：`/summary`、`/todos`、`/todos/process-configs` 与 `/itsm/open-url`。
 */

/**
 * 声明总览域路由。
 *
 * @param {{ getSummary: Function, listTodos: Function, listProcessConfigs: Function, resolveItsmPortalUrl: Function }} service
 */
export function createOverviewRoutes(service) {
  return [
    {
      path: '/summary',
      methods: ['GET'],
      allow: 'GET',
      async handler({ params }) {
        return service.getSummary({
          reqView: params?.get('reqView') || 'manager',
          implView: params?.get('implView') || 'responsible',
          projView: params?.get('projView') || 'responsible',
          refresh: params?.get('refresh') === '1' || params?.get('refresh') === 'true',
        });
      },
    },
    {
      path: '/todos',
      methods: ['GET'],
      allow: 'GET',
      async handler({ params }) {
        return service.listTodos({
          tab: params?.get('tab') || 'oldFlow',
          page: Number(params?.get('page') || 1),
          pageSize: Number(params?.get('pageSize') || 10),
          search: params?.get('search') || '',
          definitionKey: params?.get('definitionKey') || '',
        });
      },
    },
    {
      path: '/todos/process-configs',
      methods: ['GET'],
      allow: 'GET',
      async handler() {
        return service.listProcessConfigs();
      },
    },
    {
      path: '/itsm/open-url',
      methods: ['GET'],
      allow: 'GET',
      async handler({ params }) {
        return service.resolveItsmPortalUrl({ wjbiid: params?.get('wjbiid') || '' });
      },
    },
  ];
}
