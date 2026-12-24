/**
 * 需求域同源 HTTP 路由表：`/requirements`、`/requirements/:id/attachments`、
 * `/rmp/my-docs`、`/rmp/docs`、`/rmp/outline`、`/templates`、`/deliverables/:deliveryId/download`。
 */

/**
 * 声明需求域路由。
 *
 * @param {{
 *   getRequirements: Function,
 *   searchRmpDocs: Function,
 *   getRmpOutline: Function,
 *   listTemplates: Function,
 *   listRequirementAttachments: Function,
 *   readDeliveryBinary: Function,
 * }} service
 * @param {{ toIntOrDefault: Function, binaryResponse: Function }} helpers
 */
export function createRequirementRoutes(service, helpers) {
  const { toIntOrDefault, parseJsonBody, binaryResponse } = helpers;

  return [
    {
      path: '/requirements',
      methods: ['GET'],
      allow: 'GET',
      async handler({ params }) {
        return service.getRequirements({
          view: params?.get('view') || 'managedByMe',
          search: params?.get('search') || '',
          pageNum: toIntOrDefault(params?.get('pageNum'), 1, 1, 200),
          pageSize: toIntOrDefault(params?.get('pageSize'), 20, 1, 100),
        });
      },
    },
    {
      path: '/requirements/:id/attachments',
      methods: ['GET'],
      allow: 'GET',
      async handler({ pathParams }) {
        return service.listRequirementAttachments({
          requirementId: pathParams?.id || '',
        });
      },
    },
    {
      path: '/rmp/my-docs',
      methods: ['GET'],
      allow: 'GET',
      async handler({ params }) {
        return service.listMyReqDocs({
          scope: params?.get('scope') || 'mine',
          search: params?.get('search') || '',
          currentPage: toIntOrDefault(params?.get('currentPage'), 1, 1, 500),
          numPerPage: toIntOrDefault(params?.get('numPerPage'), 10, 1, 50),
        });
      },
    },
    {
      path: '/rmp/upload-meta',
      methods: ['GET'],
      allow: 'GET',
      async handler() {
        return service.getRmpUploadMeta();
      },
    },
    {
      path: '/rmp/docs/upload',
      methods: ['POST'],
      allow: 'POST',
      binaryBody: true,
      maxBodyBytes: 105 * 1024 * 1024,
      async handler({ params, rawBody }) {
        return service.uploadBusinessReqDoc({
          fileBuffer: rawBody,
          fileName: params?.get('fileName') || '',
          folderId: params?.get('folderId') || '',
          aiDocFlag: params?.get('aiDocFlag') === '1' || params?.get('aiDocFlag') === 'true',
          docTitle: params?.get('docTitle') || '',
        });
      },
    },
    {
      path: '/rmp/docs',
      methods: ['GET'],
      allow: 'GET',
      async handler({ params }) {
        return service.searchRmpDocs({
          quickSearch: params?.get('quickSearch') || '',
          latestOnly: params?.get('latestOnly') === 'true' || params?.get('latestOnly') === '1',
          reqCode: params?.get('reqCode') || '',
          currentPage: toIntOrDefault(params?.get('currentPage'), 1, 1, 200),
          numPerPage: toIntOrDefault(params?.get('numPerPage'), 10, 1, 50),
        });
      },
    },
    {
      path: '/rmp/outline',
      methods: ['GET'],
      allow: 'GET',
      async handler({ params }) {
        return service.getRmpOutline({
          docId: params?.get('docId') || '',
          associatedSystem: params?.get('associatedSystem') || '',
          currentPage: toIntOrDefault(params?.get('currentPage'), 1, 1, 200),
          numPerPage: toIntOrDefault(params?.get('numPerPage'), 100, 1, 500),
        });
      },
    },
    {
      path: '/templates',
      methods: ['GET'],
      allow: 'GET',
      async handler() {
        return service.listTemplates();
      },
    },
    {
      path: '/deliverables/:deliveryId/download',
      methods: ['GET'],
      allow: 'GET',
      async handler({ pathParams }) {
        const bin = await service.readDeliveryBinary(pathParams?.deliveryId || '');
        return binaryResponse({
          buffer: bin.buffer,
          contentType: bin.contentType,
          fileName: bin.fileName,
        });
      },
    },
    {
      path: '/deliverables/:deliveryId/upload-rdp',
      methods: ['POST'],
      allow: 'POST',
      async handler({ pathParams, rawBody }) {
        const body = parseJsonBody(rawBody);
        return service.uploadDeliverableToRdp({
          deliveryId: pathParams?.deliveryId || '',
          folderId: typeof body.folderId === 'string' ? body.folderId : '',
        });
      },
    },
  ];
}
