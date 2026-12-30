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
      path: '/rmp/oa/proposable',
      methods: ['GET'],
      allow: 'GET',
      async handler({ params }) {
        return service.listProposableOaDocs({
          listAll: params?.get('listAll') === 'true' || params?.get('listAll') === '1',
        });
      },
    },
    {
      path: '/rmp/oa/propose',
      methods: ['POST'],
      allow: 'POST',
      async handler({ rawBody }) {
        const body = parseJsonBody(rawBody);
        return service.proposeOaRequirement({
          mode: typeof body.mode === 'string' ? body.mode : 'submit',
          confirmed: body.confirmed === true,
          docs: Array.isArray(body.docs) ? body.docs : [],
          requirementName: typeof body.requirementName === 'string' ? body.requirementName : '',
          demandBackground: typeof body.demandBackground === 'string' ? body.demandBackground : '',
          description: typeof body.description === 'string' ? body.description : '',
          assignDate: typeof body.assignDate === 'string' ? body.assignDate : '',
          busReqId: typeof body.busReqId === 'string' ? body.busReqId : '',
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
      path: '/rmp/docs/:docId/versions',
      methods: ['GET'],
      allow: 'GET',
      async handler({ pathParams }) {
        return service.getRmpDocVersions({
          docId: pathParams?.docId || '',
        });
      },
    },
    {
      path: '/rmp/docs/:docId/publish',
      methods: ['POST'],
      allow: 'POST',
      async handler({ pathParams, rawBody }) {
        const body = parseJsonBody(rawBody);
        return service.publishRmpDocVersion({
          docId: pathParams?.docId || '',
          reqDocId: typeof body.reqDocId === 'string' ? body.reqDocId : '',
          docverdescr: typeof body.docverdescr === 'string' ? body.docverdescr : '',
          precheckOnly: body.precheckOnly === true,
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
    {
      path: '/docgen/sessions',
      methods: ['GET', 'POST'],
      allow: 'GET, POST',
      async handler({ method, rawBody }) {
        if (method === 'GET') {
          return service.listDocgenSessions();
        }
        return service.createDocgenSession(parseJsonBody(rawBody));
      },
    },
    {
      path: '/docgen/sessions/:sessionId',
      methods: ['GET'],
      allow: 'GET',
      async handler({ pathParams, params }) {
        return service.getDocgenSession(pathParams?.sessionId || 'latest', {
          sinceSeq: toIntOrDefault(params?.get('sinceSeq'), 0, 0, 100000000),
        });
      },
    },
    {
      path: '/docgen/sessions/:sessionId/analysis',
      methods: ['PUT', 'POST'],
      allow: 'PUT',
      async handler({ pathParams, rawBody }) {
        return service.setDocgenAnalysis(pathParams?.sessionId || 'latest', {
          ...parseJsonBody(rawBody),
          manualEdit: true,
        });
      },
    },
    {
      path: '/docgen/sessions/:sessionId/outline',
      methods: ['PUT', 'POST'],
      allow: 'PUT',
      async handler({ pathParams, rawBody }) {
        return service.updateDocgenOutline(pathParams?.sessionId || 'latest', parseJsonBody(rawBody));
      },
    },
    {
      path: '/docgen/sessions/:sessionId/step-transition',
      methods: ['POST'],
      allow: 'POST',
      async handler({ pathParams, rawBody }) {
        return service.buildDocgenStepTransition(pathParams?.sessionId || 'latest', parseJsonBody(rawBody));
      },
    },
    {
      path: '/docgen/sessions/:sessionId/chapter-action',
      methods: ['POST'],
      allow: 'POST',
      async handler({ pathParams, rawBody }) {
        return service.buildDocgenChapterAction(pathParams?.sessionId || 'latest', parseJsonBody(rawBody));
      },
    },
    {
      path: '/docgen/sessions/:sessionId/sections/:scope/:sectionId',
      methods: ['PUT', 'POST'],
      allow: 'PUT',
      async handler({ pathParams, rawBody }) {
        return service.saveDocgenSection(
          pathParams?.sessionId || 'latest',
          pathParams?.scope || 'chapter',
          pathParams?.sectionId || '',
          parseJsonBody(rawBody),
        );
      },
    },
    {
      path: '/docgen/sessions/:sessionId/revisions/:scope/:sectionId/apply',
      methods: ['POST'],
      allow: 'POST',
      async handler({ pathParams, rawBody }) {
        return service.applyDocgenRevision(
          pathParams?.sessionId || 'latest',
          pathParams?.scope || 'chapter',
          pathParams?.sectionId || '',
          parseJsonBody(rawBody),
        );
      },
    },
    {
      path: '/docgen/sessions/:sessionId/revisions/:scope/:sectionId/dismiss',
      methods: ['POST'],
      allow: 'POST',
      async handler({ pathParams }) {
        return service.dismissDocgenRevision(
          pathParams?.sessionId || 'latest',
          pathParams?.scope || 'chapter',
          pathParams?.sectionId || '',
        );
      },
    },
    {
      path: '/docgen/sessions/:sessionId/assets',
      methods: ['POST'],
      allow: 'POST',
      binaryBody: true,
      maxBodyBytes: 6 * 1024 * 1024,
      async handler({ pathParams, params, rawBody }) {
        return service.uploadDocgenAsset(pathParams?.sessionId || 'latest', {
          buffer: rawBody,
          fileName: params?.get('fileName') || '',
          caption: params?.get('caption') || '',
        });
      },
    },
    {
      path: '/docgen/sessions/:sessionId/assets/:assetId',
      methods: ['GET'],
      allow: 'GET',
      async handler({ pathParams }) {
        const asset = service.readDocgenAsset(
          pathParams?.sessionId || 'latest',
          pathParams?.assetId || '',
        );
        return binaryResponse({
          buffer: asset.buffer,
          contentType: asset.contentType,
          fileName: asset.fileName,
        });
      },
    },
    {
      path: '/docgen/sessions/:sessionId/chapters/:chapterId',
      methods: ['PUT', 'POST'],
      allow: 'PUT',
      async handler({ pathParams, rawBody }) {
        return service.saveManualDocgenChapter(
          pathParams?.sessionId || 'latest',
          pathParams?.chapterId || '',
          parseJsonBody(rawBody),
        );
      },
    },
    {
      path: '/docgen/sessions/:sessionId/render',
      methods: ['POST'],
      allow: 'POST',
      async handler({ pathParams, rawBody }) {
        return service.renderDocgenSession(pathParams?.sessionId || 'latest', parseJsonBody(rawBody));
      },
    },
    {
      path: '/rdp/folders',
      methods: ['GET'],
      allow: 'GET',
      async handler() {
        return service.listRdpFolders();
      },
    },
    {
      path: '/docgen/sessions/:sessionId/land-rdp',
      methods: ['POST'],
      allow: 'POST',
      async handler({ pathParams, rawBody }) {
        return service.landDocgenSessionToRdp(pathParams?.sessionId || 'latest', parseJsonBody(rawBody));
      },
    },
    // --- 智能拆分用户故事 4 步工作区与 UAM 分队/人员联动路由 ---
    {
      path: '/requirements/:id/story-split-context',
      methods: ['GET'],
      allow: 'GET',
      async handler({ pathParams, params }) {
        return service.getStorySplitContext({
          requirementId: pathParams?.id || '',
          teamId: params?.get('teamId') || '',
        });
      },
    },
    {
      path: '/requirements/:id/req-items',
      methods: ['GET'],
      allow: 'GET',
      async handler({ pathParams, params }) {
        return service.listRequirementItemsMerged({
          requirementId: pathParams?.id || '',
          reqCode: params?.get('reqCode') || '',
        });
      },
    },
    {
      path: '/uam/teams',
      methods: ['GET'],
      allow: 'GET',
      async handler() {
        return service.listUamTeams();
      },
    },
    {
      path: '/uam/teams/:teamId/users',
      methods: ['GET'],
      allow: 'GET',
      async handler({ pathParams }) {
        return service.listUamTeamUsers({ teamId: pathParams?.teamId || '' });
      },
    },
    {
      path: '/uam/members/search',
      methods: ['GET'],
      allow: 'GET',
      async handler({ params }) {
        return service.searchUamUsers({
          search: params?.get('search') || '',
          pageNum: toIntOrDefault(params?.get('pageNum'), 1, 1, 200),
          pageSize: toIntOrDefault(params?.get('pageSize'), 20, 1, 50),
        });
      },
    },
    {
      path: '/uam/members/:loginCode/teams',
      methods: ['GET'],
      allow: 'GET',
      async handler({ pathParams }) {
        return service.listUamUserTeams({ loginCode: pathParams?.loginCode || '' });
      },
    },
    {
      path: '/storygen/sessions',
      methods: ['GET', 'POST'],
      allow: 'GET, POST',
      async handler({ method, rawBody }) {
        if (method === 'GET') {
          return service.listStorygenSessions();
        }
        return service.createStorygenSession(parseJsonBody(rawBody));
      },
    },
    {
      path: '/storygen/sessions/:sessionId',
      methods: ['GET'],
      allow: 'GET',
      async handler({ pathParams, params }) {
        return service.getStorygenSession(pathParams?.sessionId || 'latest', {
          sinceSeq: toIntOrDefault(params?.get('sinceSeq'), 0, 0, 100000000),
        });
      },
    },
    {
      path: '/storygen/sessions/:sessionId/context',
      methods: ['PUT', 'POST'],
      allow: 'PUT',
      async handler({ pathParams, rawBody }) {
        return service.updateStorygenContext(pathParams?.sessionId || 'latest', parseJsonBody(rawBody));
      },
    },
    {
      path: '/storygen/sessions/:sessionId/step-transition',
      methods: ['POST'],
      allow: 'POST',
      async handler({ pathParams, rawBody }) {
        return service.buildStorygenStepTransition(pathParams?.sessionId || 'latest', parseJsonBody(rawBody));
      },
    },
    {
      path: '/storygen/sessions/:sessionId/story-action',
      methods: ['POST'],
      allow: 'POST',
      async handler({ pathParams, rawBody }) {
        return service.buildStorygenStoryAction(pathParams?.sessionId || 'latest', parseJsonBody(rawBody));
      },
    },
    {
      path: '/storygen/sessions/:sessionId/stories',
      methods: ['POST'],
      allow: 'POST',
      async handler({ pathParams, rawBody }) {
        return service.addManualStorygenStory(pathParams?.sessionId || 'latest', parseJsonBody(rawBody));
      },
    },
    {
      path: '/storygen/sessions/:sessionId/stories/:storyKey',
      methods: ['PUT', 'POST', 'DELETE'],
      allow: 'PUT, DELETE',
      async handler({ method, pathParams, rawBody }) {
        if (method === 'DELETE') {
          return service.removeStorygenStory(pathParams?.sessionId || 'latest', pathParams?.storyKey || '');
        }
        return service.saveManualStorygenStory(
          pathParams?.sessionId || 'latest',
          pathParams?.storyKey || '',
          parseJsonBody(rawBody),
        );
      },
    },
    {
      path: '/storygen/sessions/:sessionId/stories/:storyKey/images',
      methods: ['POST'],
      allow: 'POST',
      binaryBody: true,
      maxBodyBytes: 6 * 1024 * 1024,
      async handler({ pathParams, params, rawBody }) {
        return service.addStorygenImage(pathParams?.sessionId || 'latest', pathParams?.storyKey || '', {
          buffer: rawBody,
          fileName: params?.get('fileName') || '',
          caption: params?.get('caption') || '',
        });
      },
    },
    {
      path: '/storygen/sessions/:sessionId/stories/:storyKey/images/:imageId',
      methods: ['DELETE'],
      allow: 'DELETE',
      async handler({ pathParams }) {
        return service.removeStorygenImage(
          pathParams?.sessionId || 'latest',
          pathParams?.storyKey || '',
          pathParams?.imageId || '',
        );
      },
    },
    {
      path: '/storygen/sessions/:sessionId/batch-assign',
      methods: ['POST'],
      allow: 'POST',
      async handler({ pathParams, rawBody }) {
        return service.batchAssignStorygenSchedule(pathParams?.sessionId || 'latest', parseJsonBody(rawBody));
      },
    },
    {
      path: '/storygen/sessions/:sessionId/revisions/:storyKey/apply',
      methods: ['POST'],
      allow: 'POST',
      async handler({ pathParams }) {
        return service.applyStorygenRevision(pathParams?.sessionId || 'latest', pathParams?.storyKey || '');
      },
    },
    {
      path: '/storygen/sessions/:sessionId/revisions/:storyKey/dismiss',
      methods: ['POST'],
      allow: 'POST',
      async handler({ pathParams }) {
        return service.dismissStorygenRevision(pathParams?.sessionId || 'latest', pathParams?.storyKey || '');
      },
    },
    {
      path: '/storygen/sessions/:sessionId/precheck',
      methods: ['POST'],
      allow: 'POST',
      async handler({ pathParams }) {
        return service.precheckStorygenSession(pathParams?.sessionId || 'latest');
      },
    },
    {
      path: '/storygen/sessions/:sessionId/commit',
      methods: ['POST'],
      allow: 'POST',
      async handler({ pathParams, rawBody }) {
        return service.commitStorygenSession(pathParams?.sessionId || 'latest', parseJsonBody(rawBody));
      },
    },
  ];
}
