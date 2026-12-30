import assert from 'node:assert/strict';
import { createDecipheriv } from 'node:crypto';
import test from 'node:test';

import { createMockDopServer } from '../../../scripts/probe/mock-dop-server.mjs';
import {
  getPublicBrandSummary,
  parseBrandProfileResponse,
} from '../src/shared/brand-profile.mjs';
import {
  buildRdpEditorLink,
  normalizeFolderTreeResponse,
  parseRdpDocViaSocket,
  parseSocketIoV2Packet,
} from '../src/domains/requirement/rdp-landing.mjs';
import {
  DOP_REQ_DOCGEN_SKILL_NAME,
  LEGACY_REQ_CLARIFY_ENABLED,
  loadDocgenSkill,
  registerDocgenSkill,
} from '../src/domains/requirement/req-clarify-skill.mjs';
import { createWorkbenchHttpApi, WORKBENCH_API_PREFIX, WORKBENCH_REQUEST_HEADER } from '../src/http.mjs';
import { createWorkbenchService } from '../src/service.mjs';
import { WORKBENCH_TOOLS } from '../src/tools.mjs';
import { deriveAutoDocTitle } from '../src/domains/requirement/docgen-session.mjs';
import { extractZipEntry } from '../src/domains/requirement/ooxml.mjs';
import { buildRequirementTools } from '../src/domains/requirement/tools.mjs';

function createFakeIam(token = 'mock-dop-token') {
  return {
    getSession() {
      return {
        signedIn: true,
        principal: { subject: '000001', loginCode: '000001', name: '测试人员' },
      };
    },
    async getAccessToken() {
      return token;
    },
  };
}

test('brand-profile: parses rdpEditor.ridAesKey safely and strips key from public browser summary', () => {
  const valid = parseBrandProfileResponse({
    code: 200,
    data: {
      orgName: '示例机构',
      rdpEditor: { ridAesKey: '0123456789ABCDEF' },
    },
  });
  assert.equal(valid.rdpEditor.ridAesKey, '0123456789ABCDEF');

  const pub = getPublicBrandSummary(valid);
  assert.equal(pub.hasRdpEditorKey, true);
  assert.equal('rdpEditor' in pub, false);
  assert.equal(JSON.stringify(pub).includes('0123456789ABCDEF'), false);

  // 非法长度密钥应自动忽略降级
  const invalid = parseBrandProfileResponse({
    code: 200,
    data: {
      orgName: '示例机构',
      rdpEditor: { ridAesKey: 'too-short' },
    },
  });
  assert.equal(invalid.rdpEditor.ridAesKey, '');
  assert.equal(getPublicBrandSummary(invalid).hasRdpEditorKey, false);
});

test('rdp-landing: buildRdpEditorLink encrypts rid with AES-ECB when key present and falls back cleanly', () => {
  const aesKey = '0123456789ABCDEF';
  const fallbackUrl = 'https://dop.corp.example/rdp/vpgatway/vrmprovider/rms/api/viewDocContent?docId=7500000000000000001';
  const withKey = buildRdpEditorLink({
    apiBaseUrl: 'https://dop.corp.example',
    docId: '7500000000000000001',
    ridAesKey: aesKey,
    fallbackUrl,
  });
  assert.equal(withKey.editorLinkMode, 'rid');
  assert.match(withKey.editorUrl, /^https:\/\/dop\.corp\.example\/rdp\/vpword\/index\.html#\/\?rid=/u);

  const ridParam = decodeURIComponent(withKey.editorUrl.split('?rid=')[1]);
  const decipher = createDecipheriv('aes-128-ecb', Buffer.from(aesKey, 'utf8'), null);
  decipher.setAutoPadding(true);
  const plain = Buffer.concat([
    decipher.update(Buffer.from(ridParam, 'base64')),
    decipher.final(),
  ]).toString('utf8');
  const parsed = JSON.parse(plain);
  assert.equal(parsed.docId, '7500000000000000001');
  assert.equal(parsed.busSceneCode, 'brdoc_edit');

  const withoutKey = buildRdpEditorLink({
    apiBaseUrl: 'https://dop.corp.example',
    docId: '7500000000000000001',
    ridAesKey: '',
    fallbackUrl,
  });
  assert.equal(withoutKey.editorLinkMode, 'fallback');
  assert.equal(withoutKey.editorUrl, fallbackUrl);
});

test('rdp-landing: normalizeFolderTreeResponse enforces useAuth===2 selectability', () => {
  const out = normalizeFolderTreeResponse({
    status: 200,
    msg: 'success',
    data: {
      resultList: {
        id: '7411000000000000001',
        name: '根目录',
        path: '根目录',
        useAuth: 1,
        childFolders: [
          {
            id: '7411000000000000002',
            name: '只读目录',
            path: '根目录/只读目录',
            useAuth: 1,
            childFolders: [],
          },
          {
            id: '7411000000000000003',
            name: '可写业务目录',
            path: '根目录/可写业务目录',
            useAuth: 2,
            childFolders: [],
          },
        ],
      },
    },
  });
  assert.equal(out.roots.length, 1);
  assert.equal(out.roots[0].selectable, false);
  assert.equal(out.roots[0].children[0].selectable, false);
  assert.equal(out.roots[0].children[1].selectable, true);
  assert.equal(out.selectableCount, 1);
  assert.equal(out.defaultFolder.id, '7411000000000000003');
});

test('rdp-landing: Socket.IO v2 packet parser and EIO3 /doc parse protocol handles VP0/VP2/error states', async () => {
  const pkt = parseSocketIoV2Packet('43/doc,0["VP000000","ok","0"]');
  assert.equal(pkt.eioType, 'message');
  assert.equal(pkt.sioType, '3');
  assert.equal(pkt.nsp, '/doc');
  assert.equal(pkt.ackId, 0);
  assert.deepEqual(pkt.data, ['VP000000', 'ok', '0']);

  // 构造可控伪 WebSocket 验证三种 ack 路径
  function makeMockWsClass(handler) {
    return class FakeWebSocket {
      constructor(url) {
        this.url = url;
        this.readyState = 1;
        this.listeners = new Map();
        this.sent = [];
        queueMicrotask(() => {
          this.emit('message', { data: '0{"sid":"s1","pingInterval":25000}' });
          this.emit('message', { data: '40' });
        });
      }
      addEventListener(type, fn) {
        if (!this.listeners.has(type)) this.listeners.set(type, []);
        this.listeners.get(type).push(fn);
      }
      emit(type, evt) {
        for (const fn of this.listeners.get(type) ?? []) fn(evt);
      }
      send(frame) {
        this.sent.push(frame);
        handler(this, frame);
      }
      close() {
        this.readyState = 3;
      }
    };
  }

  // 1) VP2 + status=2 已解析直接放行
  const AlreadyWs = makeMockWsClass((ws, frame) => {
    if (frame === '40/doc,') ws.emit('message', { data: '40/doc,' });
    if (frame.startsWith('42/doc,0[')) ws.emit('message', { data: '43/doc,0["VP200001","已解析","2"]' });
  });
  const resAlready = await parseRdpDocViaSocket({
    apiBaseUrl: 'http://127.0.0.1:5610',
    tk: 'tk-1',
    docId: '7500000000000000001',
    WebSocketImpl: AlreadyWs,
  });
  assert.equal(resAlready.ok, true);
  assert.equal(resAlready.alreadyParsed, true);

  // 2) VP2 + status=1 正在解析中返回可重试冲突
  const BusyWs = makeMockWsClass((ws, frame) => {
    if (frame === '40/doc,') ws.emit('message', { data: '40/doc,' });
    if (frame.startsWith('42/doc,0[')) ws.emit('message', { data: '43/doc,0["VP200002","解析中","1"]' });
  });
  await assert.rejects(
    () => parseRdpDocViaSocket({
      apiBaseUrl: 'http://127.0.0.1:5610',
      tk: 'tk-1',
      docId: '7500000000000000001',
      WebSocketImpl: BusyWs,
    }),
    /正在解析中/,
  );

  // 3) VP0 触发 doc parse 并收到 doc parse error
  const ErrWs = makeMockWsClass((ws, frame) => {
    if (frame === '40/doc,') ws.emit('message', { data: '40/doc,' });
    if (frame.startsWith('42/doc,0[')) ws.emit('message', { data: '43/doc,0["VP000000","ok","0"]' });
    if (frame.startsWith('42/doc,[')) ws.emit('message', { data: '42/doc,["doc parse error","VP3","文件损坏"]' });
  });
  await assert.rejects(
    () => parseRdpDocViaSocket({
      apiBaseUrl: 'http://127.0.0.1:5610',
      tk: 'tk-1',
      docId: '7500000000000000001',
      WebSocketImpl: ErrWs,
    }),
    /文件损坏/,
  );
});

test('dop-req-docgen skill: registers new skill by default while legacy req-clarify stays silent', async () => {
  assert.equal(LEGACY_REQ_CLARIFY_ENABLED, false);
  const loaded = loadDocgenSkill();
  assert.equal(loaded.name, DOP_REQ_DOCGEN_SKILL_NAME);
  assert.ok(loaded.body.includes('forge_workbench_docgen_sync'));
  assert.ok(loaded.body.includes('@heluo/forge-plugin-egm'));

  const providers = [];
  const fakeSkillsSvc = {
    registerProvider(factory) {
      const p = factory();
      providers.push(p);
      return () => {};
    },
  };
  const h = registerDocgenSkill(fakeSkillsSvc);
  assert.equal(h.registered, true);
  assert.equal(h.skillName, 'dop-req-docgen');
  const list = await providers[0].list();
  assert.equal(list.length, 2);
  assert.deepEqual(list.map((s) => s.name), ['dop-req-docgen', 'dop-story-split']);
  h.dispose();
});

test('end-to-end docgen workspace + progress ETA + V1.6 render + RDP 4-step landing via mock server', async () => {
  // 安全门禁：RDP 写接口（上传/落库/发版）不得暴露为大模型工具
  for (const name of WORKBENCH_TOOLS) {
    assert.equal(/land|save_doc|save_ver|upload|publish/iu.test(name), false, `禁止向模型暴露外部写入工具: ${name}`);
  }
  assert.ok(WORKBENCH_TOOLS.includes('forge_workbench_docgen_sync'));

  const { server } = createMockDopServer({ port: 0 });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const service = createWorkbenchService({
    config: { apiBaseUrl: baseUrl, enabled: true },
    getIam: () => createFakeIam('mock-dop-token'),
  });
  const api = createWorkbenchHttpApi(service, {
    getConnection: () => ({ admit: () => ({ peer: { principal: { kind: 'owner' } } }) }),
  });
  const reqHeaders = { [WORKBENCH_REQUEST_HEADER]: '1' };

  try {
    // 1. 右侧工作区创建业务需求会话
    const createdRes = await api.dispatch({
      method: 'POST',
      pathname: `${WORKBENCH_API_PREFIX}/docgen/sessions`,
      headers: reqHeaders,
      rawBody: JSON.stringify({
        templateId: 'business-req-v1.6',
        docTitle: '移动端额度调整_业务需求说明书',
        themeSummary: '为移动端企业与个人客户增加线上智能额度申请与自动审批流程',
      }),
    });
    assert.equal(createdRes.status, 200);
    assert.equal(createdRes.body.ok, true);
    const sid = createdRes.body.session.sessionId;
    assert.ok(sid.startsWith('dg_'));
    assert.equal(createdRes.body.session.progress.activityState, 'awaiting_send', '用户尚未点击发送前应处于 awaiting_send 态');
    assert.equal(createdRes.body.session.progress.elapsedMs, 0, '待发送态绝不提前假计时');
    assert.ok(createdRes.body.launchPrompt.includes('dop-req-docgen'));
    assert.ok(createdRes.body.launchPrompt.includes(sid));

    // 2. 用户在右侧微调交互大纲
    const outlineRes = await api.dispatch({
      method: 'PUT',
      pathname: `${WORKBENCH_API_PREFIX}/docgen/sessions/${sid}/outline`,
      headers: reqHeaders,
      rawBody: JSON.stringify({
        outline: [
          { id: 'c1', level: 1, heading: '1 业务背景与目标', guidance: '量化目标' },
          { id: 'c2', level: 1, heading: '2 核心功能与流程', guidance: '申请与审批' },
        ],
      }),
    });
    assert.equal(outlineRes.status, 200);
    assert.equal(outlineRes.body.session.outline.length, 2);

    // 3. 大模型同步进度并逐章推送正文，核验真实启动运行态、实时进度与动态剩余耗时估算
    const prog1 = service.syncDocgenSession({
      action: 'update_progress',
      sessionId: sid,
      phase: 'draft_polish',
      activeChapterId: 'c1',
      stepLabel: '正在撰写第 1/2 章：1 业务背景与目标',
    });
    assert.equal(prog1.session.progress.activityState, 'running');
    assert.equal(prog1.session.progress.activeChapterId, 'c1');
    assert.equal(prog1.session.chapters[0].status, 'generating');

    const ch1 = service.syncDocgenSession({
      action: 'upsert_chapter',
      sessionId: sid,
      chapterId: 'c1',
      heading: '1 业务背景与目标',
      paragraphs: ['提升移动端线上额度申请通过率至 98.00%，减少线下人工材料流转。'],
      durationMs: 12000,
    });
    assert.equal(ch1.session.progress.completedChapters, 1);
    assert.equal(ch1.session.progress.totalChapters, 2);
    assert.equal(ch1.session.progress.avgChapterMs, 12000);
    assert.equal(ch1.session.progress.estimatedRemainingMs, 12000);

    service.syncDocgenSession({
      action: 'upsert_chapter',
      sessionId: sid,
      chapterId: 'c2',
      heading: '2 核心功能与流程',
      paragraphs: ['包含客户发起调整申请、规则实时准入校验与额度生效通知三个核心步骤。'],
      durationMs: 10000,
    });

    // 3.5 右侧原地手动编辑/替换章节并立即落盘
    const manualEditRes = await api.dispatch({
      method: 'PUT',
      pathname: `${WORKBENCH_API_PREFIX}/docgen/sessions/${sid}/chapters/c2`,
      headers: reqHeaders,
      rawBody: JSON.stringify({
        heading: '2 核心功能与端到端流程',
        content: '包含客户发起调整申请、规则实时准入校验、电子签章与额度生效通知四个核心步骤。',
      }),
    });
    assert.equal(manualEditRes.status, 200);
    assert.equal(manualEditRes.body.session.chapters[1].heading, '2 核心功能与端到端流程');
    assert.ok(manualEditRes.body.session.chapters[1].paragraphs[0].includes('电子签章'));

    // 4. 章节润色与 EGM 金鱼评审提示词构造
    const polishRes = await api.dispatch({
      method: 'POST',
      pathname: `${WORKBENCH_API_PREFIX}/docgen/sessions/${sid}/chapter-action`,
      headers: reqHeaders,
      rawBody: JSON.stringify({ mode: 'expand', chapterId: 'c2' }),
    });
    assert.equal(polishRes.status, 200);
    assert.ok(polishRes.body.prompt.includes('扩写'));
    assert.ok(polishRes.body.prompt.includes('c2'));

    const egmRes = await api.dispatch({
      method: 'POST',
      pathname: `${WORKBENCH_API_PREFIX}/docgen/sessions/${sid}/chapter-action`,
      headers: reqHeaders,
      rawBody: JSON.stringify({ mode: 'egm_review' }),
    });
    assert.equal(egmRes.status, 200);
    assert.ok(egmRes.body.prompt.includes('@heluo/forge-plugin-egm'));

    // 5. 右侧一键套用 V1.6 母版渲染高保真 Word
    const renderRes = await api.dispatch({
      method: 'POST',
      pathname: `${WORKBENCH_API_PREFIX}/docgen/sessions/${sid}/render`,
      headers: reqHeaders,
      rawBody: JSON.stringify({}),
    });
    assert.equal(renderRes.status, 200);
    assert.equal(renderRes.body.ok, true);
    assert.ok(renderRes.body.delivery?.deliveryId);
    assert.equal(renderRes.body.session.delivery.deliveryId, renderRes.body.delivery.deliveryId);

    // 6. 查询 RDP 授权文件夹树
    const folderRes = await api.dispatch({
      method: 'GET',
      pathname: `${WORKBENCH_API_PREFIX}/rdp/folders`,
      headers: reqHeaders,
    });
    assert.equal(folderRes.status, 200);
    assert.equal(folderRes.body.ok, true);
    assert.ok(folderRes.body.defaultFolder?.id);

    // 7. 用户显式确认落库 RDP（upload → saveDoc(55) → 原生 WS EIO3 /doc 解析 → saveVer 0.1.0）
    const landRes = await api.dispatch({
      method: 'POST',
      pathname: `${WORKBENCH_API_PREFIX}/docgen/sessions/${sid}/land-rdp`,
      headers: reqHeaders,
      rawBody: JSON.stringify({
        sname: '移动端额度调整_业务需求说明书',
        rfolder: folderRes.body.defaultFolder.id,
      }),
    });
    assert.equal(landRes.status, 200);
    assert.equal(landRes.body.ok, true);
    assert.equal(landRes.body.landing.status, 'done');
    assert.equal(landRes.body.landing.steps.length, 4);
    assert.ok(landRes.body.landing.steps.every((s) => s.status === 'done'));
    assert.equal(landRes.body.landing.result.version, '0.1.0');
    assert.ok(landRes.body.landing.result.verDocId);
    assert.equal(landRes.body.landing.result.editorLinkMode, 'rid');
    assert.match(landRes.body.landing.result.editorUrl, /\/rdp\/vpword\/index\.html#\/\?rid=/u);
    assert.equal(landRes.body.session.progress.percent, 100);
  } finally {
    service.dispose();
    await new Promise((r) => server.close(r));
  }
});

test('业务需求文档发版闭环：上传草稿(0.0.1) -> 查询版本 -> yc预检 -> 发版(0.1.0→0.2.0)解锁OA -> VP2*业务码透传', async () => {
  const { server } = createMockDopServer({ port: 0 });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const service = createWorkbenchService({
    config: { apiBaseUrl: baseUrl, enabled: true },
    getIam: () => createFakeIam('mock-dop-token'),
  });
  const api = createWorkbenchHttpApi(service, {
    getConnection: () => ({ admit: () => ({ peer: { principal: { kind: 'owner' } } }) }),
  });
  const reqHeaders = { [WORKBENCH_REQUEST_HEADER]: '1' };

  try {
    // 1. 先上传一份本地业务需求文档（默认进入编写中草稿 0.0.1，未发版不可提 OA）
    const uploaded = await service.uploadBusinessReqDoc({
      fileBuffer: Buffer.from('PK\x03\x04mock-docx-content', 'binary'),
      fileName: '示例支付对账_业务需求说明书.docx',
    });
    assert.equal(uploaded.ok, true);
    assert.ok(uploaded.docId);

    const beforeList = await service.listMyReqDocs({ scope: 'mine', currentPage: 1, numPerPage: 20 });
    const draftRow = beforeList.items.find((it) => it.docId === uploaded.docId);
    assert.ok(draftRow);
    assert.equal(draftRow.statusName, '编写中');
    assert.equal(draftRow.oaProposable, false, '未发版文档不得开放 OA审批');

    // 2. 查询版本历史与草稿态：此时无正式版本、有草稿 0.0.1
    const ver0 = await api.dispatch({
      method: 'GET',
      pathname: `${WORKBENCH_API_PREFIX}/rmp/docs/${encodeURIComponent(uploaded.docId)}/versions`,
      headers: reqHeaders,
    });
    assert.equal(ver0.status, 200);
    assert.equal(ver0.body.ok, true);
    assert.equal(ver0.body.draft?.version, '0.0.1');
    assert.equal(ver0.body.versions.length, 0);

    // 3. yc 预检分支不推进版本号
    const precheck = await api.dispatch({
      method: 'POST',
      pathname: `${WORKBENCH_API_PREFIX}/rmp/docs/${encodeURIComponent(uploaded.docId)}/publish`,
      headers: reqHeaders,
      rawBody: JSON.stringify({ reqDocId: uploaded.iid, precheckOnly: true }),
    });
    assert.equal(precheck.status, 200);
    assert.equal(precheck.body.precheckOnly, true);
    const verAfterPrecheck = await service.getRmpDocVersions({ docId: uploaded.docId });
    assert.equal(verAfterPrecheck.versions.length, 0);

    // 4. 正式发版（verType=4, distributeType=4）→ 0.1.0，并联动 listPage 状态为「已发版」且解锁 OA审批
    const pub1 = await api.dispatch({
      method: 'POST',
      pathname: `${WORKBENCH_API_PREFIX}/rmp/docs/${encodeURIComponent(uploaded.docId)}/publish`,
      headers: reqHeaders,
      rawBody: JSON.stringify({ reqDocId: uploaded.iid, docverdescr: '首次评审通过发布' }),
    });
    assert.equal(pub1.status, 200);
    assert.equal(pub1.body.ok, true);
    assert.equal(pub1.body.lastPubVersion, '0.1.0');
    assert.ok(pub1.body.verDocId);

    const afterList = await service.listMyReqDocs({ scope: 'mine', currentPage: 1, numPerPage: 20 });
    const pubRow = afterList.items.find((it) => it.docId === uploaded.docId);
    assert.ok(pubRow);
    assert.equal(pubRow.statusName, '已发版');
    assert.equal(pubRow.lastPubVersion, '0.1.0');
    assert.equal(pubRow.oaProposable, true, '发版后文档必须自动进入可提 OA审批状态');

    // 5. 二次发版递增至 0.2.0，listVer 返回倒序 2 条且含版本说明与条目摘要
    const pub2 = await service.publishRmpDocVersion({
      docId: uploaded.docId,
      reqDocId: uploaded.iid,
      docverdescr: '补充异常对账规则',
    });
    assert.equal(pub2.lastPubVersion, '0.2.0');

    const ver2 = await service.getRmpDocVersions({ docId: uploaded.docId });
    assert.equal(ver2.versions.length, 2);
    assert.equal(ver2.versions[0].version, '0.2.0');
    assert.equal(ver2.versions[0].description, '补充异常对账规则');
    assert.equal(ver2.versions[0].distributeTypeLabel, '发布版本');
    assert.ok(ver2.versions[0].distributeDes.includes('【新增】'));
    assert.equal(ver2.versions[1].version, '0.1.0');

    // 6. 业务错误码完整透传（VP200010 文档锁 + VP203_TASK_NOT_COMPLETE 编制任务未完成）
    const lockedDoc = await service.uploadBusinessReqDoc({
      fileBuffer: Buffer.from('PK\x03\x04locked', 'binary'),
      fileName: 'LOCKED_ERR_测试文档.docx',
    });
    const lockedRes = await api.dispatch({
      method: 'POST',
      pathname: `${WORKBENCH_API_PREFIX}/rmp/docs/${encodeURIComponent(lockedDoc.docId)}/publish`,
      headers: reqHeaders,
      rawBody: JSON.stringify({ reqDocId: lockedDoc.iid }),
    });
    assert.equal(lockedRes.status, 400);
    assert.match(lockedRes.body.error.message, /存在文档锁.*VP200010/u);

    const taskPendingDoc = await service.uploadBusinessReqDoc({
      fileBuffer: Buffer.from('PK\x03\x04pending', 'binary'),
      fileName: 'TASK_PENDING_ERR_测试文档.docx',
    });
    const pendingRes = await api.dispatch({
      method: 'POST',
      pathname: `${WORKBENCH_API_PREFIX}/rmp/docs/${encodeURIComponent(taskPendingDoc.docId)}/publish`,
      headers: reqHeaders,
      rawBody: JSON.stringify({ reqDocId: taskPendingDoc.iid }),
    });
    assert.equal(pendingRes.status, 400);
    assert.match(pendingRes.body.error.message, /请等待编制任务完成后进行发版.*VP203_TASK_NOT_COMPLETE/u);
  } finally {
    service.dispose();
    await new Promise((r) => server.close(r));
  }
});

test('4步渐进工作区：需求分析/大纲示例表/重新生成预览替换/Host图床原生嵌入Word与sinceSeq差量同步', async () => {
  const { server } = createMockDopServer({ port: 0 });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const service = createWorkbenchService({
    config: { apiBaseUrl: baseUrl, enabled: true },
    getIam: () => createFakeIam('mock-dop-token'),
  });
  const api = createWorkbenchHttpApi(service, {
    getConnection: () => ({ admit: () => ({ peer: { principal: { kind: 'owner' } } }) }),
  });
  const reqHeaders = { [WORKBENCH_REQUEST_HEADER]: '1' };

  // 构造最小合法 1x1 PNG 供图床与 OOXML 原生嵌入测试
  const tinyPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );

  try {
    // 1. 创建会话 -> STEP 2 大象写入需求分析 -> 验证 sinceSeq 差量查询
    const created = await api.dispatch({
      method: 'POST',
      pathname: `${WORKBENCH_API_PREFIX}/docgen/sessions`,
      headers: reqHeaders,
      rawBody: JSON.stringify({
        docTitle: '服务方案变动主动提醒_业务需求说明书',
        themeSummary: '移动端服务方案变动主动提醒与客户续约转化闭环',
      }),
    });
    const sid = created.body.session.sessionId;
    const seq1 = created.body.session.revisionSeq;

    const unchangedRes = await api.dispatch({
      method: 'GET',
      pathname: `${WORKBENCH_API_PREFIX}/docgen/sessions/${sid}`,
      params: new URLSearchParams({ sinceSeq: String(seq1) }),
      headers: reqHeaders,
    });
    assert.equal(unchangedRes.status, 200);
    assert.equal(unchangedRes.body.unchanged, true);

    const anaOut = service.syncDocgenSession({
      action: 'set_analysis',
      sessionId: sid,
      analysisSections: [
        { id: 'ana-1', heading: '1 业务理解', paragraphs: ['方案规则动态调整背景下主动触达客户。'] },
        { id: 'ana-2', heading: '2 业务范围', paragraphs: ['覆盖移动端标准与大客户订阅客群。'] },
      ],
    });
    assert.equal(anaOut.session.phase, 'analyze');
    assert.equal(anaOut.session.analysisSections.length, 2);

    // 2. STEP 2 -> STEP 3 形成大纲文档（含参考示例表）+ 金鱼审大纲
    const toOutline = await api.dispatch({
      method: 'POST',
      pathname: `${WORKBENCH_API_PREFIX}/docgen/sessions/${sid}/step-transition`,
      headers: reqHeaders,
      rawBody: JSON.stringify({ targetStep: 'outline', templateId: 'business-req-v1.6' }),
    });
    assert.equal(toOutline.status, 200);
    assert.ok(toOutline.body.prompt.includes('形成大纲文档'));

    const outlineOut = service.syncDocgenSession({
      action: 'set_outline',
      sessionId: sid,
      outline: [
        {
          id: 'c1',
          level: 1,
          heading: '1 业务理解与背景目标',
          guidance: '编写说明：明确痛点与量化目标指标表。',
          tables: [
            {
              caption: '表 1-1 建设目标量化指标',
              headers: ['目标指标', '目标值'],
              rows: [['触发触达率', '≥98%']],
            },
          ],
        },
      ],
    });
    assert.equal(outlineOut.session.outline[0].tables.length, 1);

    const egmOutline = await api.dispatch({
      method: 'POST',
      pathname: `${WORKBENCH_API_PREFIX}/docgen/sessions/${sid}/chapter-action`,
      headers: reqHeaders,
      rawBody: JSON.stringify({ mode: 'egm_outline_review' }),
    });
    assert.equal(egmOutline.status, 200);
    assert.ok(egmOutline.body.prompt.startsWith('/egm-review '), '金鱼审大纲提示词必须以 /egm-review 显式斜杠指令开头以激活宿主 EGM 技能');
    assert.ok(egmOutline.body.prompt.includes('@heluo/forge-plugin-egm'));

    // 3. 上传图片至 Host 受控图床（合法 PNG 成功、伪造魔数拒绝）并读取二进制
    const badUpload = await api.dispatch({
      method: 'POST',
      pathname: `${WORKBENCH_API_PREFIX}/docgen/sessions/${sid}/assets`,
      params: new URLSearchParams({ fileName: 'fake.png' }),
      headers: reqHeaders,
      rawBody: Buffer.from('not-a-real-png-header-at-all'),
    });
    assert.equal(badUpload.status, 400);

    const goodUpload = await api.dispatch({
      method: 'POST',
      pathname: `${WORKBENCH_API_PREFIX}/docgen/sessions/${sid}/assets`,
      params: new URLSearchParams({ fileName: 'flow.png', caption: '利率提醒流程图' }),
      headers: reqHeaders,
      rawBody: tinyPng,
    });
    assert.equal(goodUpload.status, 200);
    const assetId = goodUpload.body.asset.assetId;
    assert.ok(assetId.startsWith('img_'));

    const fetchedAsset = await api.dispatch({
      method: 'GET',
      pathname: `${WORKBENCH_API_PREFIX}/docgen/sessions/${sid}/assets/${assetId}`,
      headers: reqHeaders,
    });
    assert.equal(fetchedAsset.status, 200);
    assert.equal(fetchedAsset.isBinary, true);
    assert.equal(Buffer.compare(fetchedAsset.body, tinyPng), 0);

    // 4. STEP 4 写入带表格+图片的章节，并通过「重新生成」候选预览 -> 替换（确认未点击替换前绝不覆盖原文）
    const savedSec = await api.dispatch({
      method: 'PUT',
      pathname: `${WORKBENCH_API_PREFIX}/docgen/sessions/${sid}/sections/chapter/c1`,
      headers: reqHeaders,
      rawBody: JSON.stringify({
        heading: '1 业务理解与背景目标',
        content: '旧版正文：待扩展量化说明。',
        tables: [
          {
            caption: '表 1-1 建设目标量化指标',
            headers: ['目标指标', '目标值'],
            rows: [['触发触达率', '≥98%'], ['打开率', '≥35%']],
          },
        ],
        images: [{ assetId, caption: '图 1-1 利率提醒流程图' }],
      }),
    });
    assert.equal(savedSec.status, 200);
    assert.equal(savedSec.body.session.chapters[0].tables[0].rows.length, 2);
    assert.equal(savedSec.body.session.chapters[0].images[0].assetId, assetId);

    const regenReq = await api.dispatch({
      method: 'POST',
      pathname: `${WORKBENCH_API_PREFIX}/docgen/sessions/${sid}/chapter-action`,
      headers: reqHeaders,
      rawBody: JSON.stringify({
        mode: 'custom',
        scope: 'chapter',
        sectionId: 'c1',
        instruction: '扩展写一下并保留量化指标表',
        previewOnly: true,
      }),
    });
    assert.equal(regenReq.status, 200);
    assert.ok(regenReq.body.prompt.includes('propose_revision'));
    assert.equal(regenReq.body.session.pendingRevisions['chapter:c1'].status, 'pending');

    const proposed = service.syncDocgenSession({
      action: 'propose_revision',
      sessionId: sid,
      scope: 'chapter',
      sectionId: 'c1',
      paragraphs: ['新版扩写正文：完整形成「告知—可算—可转存—可衡量」闭环。'],
      tables: [
        {
          caption: '表 1-1 建设目标量化指标（扩写版）',
          headers: ['目标指标', '目标值', '口径'],
          rows: [['触发触达率', '≥98%', '触达/应触达']],
        },
      ],
    });
    assert.equal(proposed.session.pendingRevisions['chapter:c1'].status, 'ready');
    // 未点击替换前，用户手工编辑的原文必须保持不变（且不强加缩进）
    assert.equal(proposed.session.chapters[0].paragraphs[0], '旧版正文：待扩展量化说明。');

    const applied = await api.dispatch({
      method: 'POST',
      pathname: `${WORKBENCH_API_PREFIX}/docgen/sessions/${sid}/revisions/chapter/c1/apply`,
      headers: reqHeaders,
      rawBody: JSON.stringify({}),
    });
    assert.equal(applied.status, 200);
    assert.equal(applied.body.session.chapters[0].paragraphs[0], '\u3000\u3000新版扩写正文：完整形成「告知—可算—可转存—可衡量」闭环。');
    assert.equal(applied.body.session.chapters[0].tables[0].headers.length, 3);
    assert.equal(applied.body.session.chapters[0].images[0].assetId, assetId, '替换正文后应无损保留原章节挂接图片');
    assert.equal(applied.body.session.pendingRevisions['chapter:c1'], undefined);

    // 5. 生成高保真 Word：验证章节图片已原生打包进 word/media/wb_docimg_1.png 并含 <w:drawing>
    const rendered = await api.dispatch({
      method: 'POST',
      pathname: `${WORKBENCH_API_PREFIX}/docgen/sessions/${sid}/render`,
      headers: reqHeaders,
      rawBody: JSON.stringify({}),
    });
    assert.equal(rendered.status, 200);
    const bin = service.readDeliveryBinary(rendered.body.delivery.deliveryId);
    const rawZipText = bin.buffer.toString('latin1');
    assert.ok(rawZipText.includes('word/media/wb_docimg_1.png'), '生成的 .docx 必须原生打包用户插入的图片');
  } finally {
    service.dispose();
    await new Promise((r) => server.close(r));
  }
});

test('小步快跑 append_outline_nodes、工具轻量回执瘦身、智能标题提取与有序 blocks（图文表混排 + 加粗）导出 Word', async () => {
  // 1. 智能标题提取不再把「请作为资深业务产品经理...」截断成文档名
  assert.equal(
    deriveAutoDocTitle('请作为资深业务产品经理，帮我起草【业务/产品名称】需求，面向【客群】'),
    '未命名业务需求说明书',
  );
  assert.equal(
    deriveAutoDocTitle('请作为资深业务产品经理，围绕【移动端方案变动提醒】撰写业务需求说明书'),
    '移动端方案变动提醒_业务需求说明书',
  );
  assert.equal(
    deriveAutoDocTitle('需要针对企业门户电子凭证批量下载功能设计需求方案'),
    '企业门户电子凭证批量下载功能设计需求方案',
  );

  const { server, port } = await createMockDopServer({ port: 0 });
  const service = createWorkbenchService({
    config: {
      enabled: true,
      apiBaseUrl: `http://127.0.0.1:${port}`,
      authMode: 'iam',
      requestTimeoutMs: 5000,
    },
    getIam: () => createFakeIam('mock-dop-token'),
  });
  const api = createWorkbenchHttpApi(service, {
    getConnection: () => ({ admit: () => ({ peer: { principal: { kind: 'owner' } } }) }),
  });
  const reqHeaders = { [WORKBENCH_REQUEST_HEADER]: '1' };
  const tools = buildRequirementTools(service);
  const syncTool = tools.find((t) => t.name === 'forge_workbench_docgen_sync');
  assert.ok(syncTool);

  const tinyPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );

  try {
    // 2. 创建会话（故意不传 docTitle 并带模板引导语），验证自动提取【...】标题
    const created = await api.dispatch({
      method: 'POST',
      pathname: `${WORKBENCH_API_PREFIX}/docgen/sessions`,
      headers: reqHeaders,
      rawBody: JSON.stringify({
        templateId: 'business-req-v1.6',
        themeSummary: '请作为资深业务产品经理，围绕【企业批量结算智能对账】制定业务需求。',
      }),
    });
    assert.equal(created.status, 200);
    const sid = created.body.session.sessionId;
    assert.equal(created.body.session.docTitle, '企业批量结算智能对账_业务需求说明书');

    // 3. 严格步骤前置门禁：未完成 STEP 2 需求分析前禁止直接推进到 STEP 3（返回 400）
    const blockedOutline = await api.dispatch({
      method: 'POST',
      pathname: `${WORKBENCH_API_PREFIX}/docgen/sessions/${sid}/step-transition`,
      headers: reqHeaders,
      rawBody: JSON.stringify({ targetStep: 'outline', templateId: 'business-req-v1.6' }),
    });
    assert.equal(blockedOutline.status, 400, '未完成需求分析时必须拒绝跳过到构建大纲');

    // 先完成 STEP 2 需求分析 -> 再推进到 STEP 3 放行（提示词应强约束小步快跑 append_outline_nodes）
    await syncTool.execute({
      action: 'upsert_analysis_section',
      sessionId: sid,
      sectionId: 'ana-1',
      heading: '1 业务理解',
      paragraphs: ['实现企业代发薪智能自动对账。'],
    });
    const trans = await api.dispatch({
      method: 'POST',
      pathname: `${WORKBENCH_API_PREFIX}/docgen/sessions/${sid}/step-transition`,
      headers: reqHeaders,
      rawBody: JSON.stringify({ targetStep: 'outline', templateId: 'business-req-v1.6' }),
    });
    assert.equal(trans.status, 200);
    assert.ok(trans.body.prompt.includes('append_outline_nodes'));
    assert.ok(trans.body.prompt.includes('replace: true'));

    // 未完成 STEP 3 大纲前禁止直接推进到 STEP 4 初稿（返回 400）
    const blockedDraft = await api.dispatch({
      method: 'POST',
      pathname: `${WORKBENCH_API_PREFIX}/docgen/sessions/${sid}/step-transition`,
      headers: reqHeaders,
      rawBody: JSON.stringify({ targetStep: 'draft' }),
    });
    assert.equal(blockedDraft.status, 400, '未生成/确认大纲前必须拒绝跳过到生成初稿');

    // 4. 分批调用 append_outline_nodes（首批 replace=true 清空占位 -> 第二批追加 -> 同 id 幂等重试），并验证工具回执 <1024B
    const batch1Res = await syncTool.execute({
      action: 'append_outline_nodes',
      sessionId: sid,
      replace: true,
      phase: 'outline',
      outline: [
        { id: 's-1', level: 1, heading: '1 业务背景与目标', guidance: '说明痛点与指标' },
        { id: 's-2', level: 1, heading: '2 业务流程', guidance: '说明代发薪主流程' },
      ],
    });
    const batch1Raw = batch1Res.content[0].text;
    assert.ok(batch1Raw.length < 1024, `写动作工具回执必须瘦身(<1KB)，实际 ${batch1Raw.length}B`);
    const batch1Json = JSON.parse(batch1Raw);
    assert.equal(batch1Json.ok, true);
    assert.equal(batch1Json.counts.outline, 2);
    assert.equal(batch1Json.session, undefined, '写动作回执不得携带冗余完整 session');

    const batch2Res = await syncTool.execute({
      action: 'append_outline_nodes',
      sessionId: sid,
      outline: [
        { id: 's-3', level: 1, heading: '3 核心功能', guidance: '说明校验与对账功能' },
      ],
    });
    assert.equal(JSON.parse(batch2Res.content[0].text).counts.outline, 3);

    // 模拟单批失败后按原 id 重试并传 done: true 收敛运行态，同时验证后补低序号子节（如 1.1.1 插在 3 之后）自动按编号树归位
    const retryRes = await syncTool.execute({
      action: 'append_outline_nodes',
      sessionId: sid,
      done: true,
      outline: [
        { id: 's-3', level: 1, heading: '3 核心功能需求（重试更新）', guidance: '补充回盘对账规则' },
        { id: 's-1-1', level: 2, heading: '1.1 业务痛点细化', guidance: '后补第 1 章子节' },
        { id: 's-2-1-1', level: 3, heading: '2.1.1 异常顺延规则', guidance: '后补第 2 章孙节' },
      ],
    });
    assert.equal(JSON.parse(retryRes.content[0].text).counts.outline, 5);

    // get_session 必须返回完整 session 供模型读回用户编辑，且 done=true 后 activityState 已收敛为 idle、编号严格有序
    const fullGet = await syncTool.execute({ action: 'get_session', sessionId: sid });
    const fullParsed = JSON.parse(fullGet.content[0].text);
    assert.equal(fullParsed.session.outline.length, 5);
    assert.deepEqual(
      fullParsed.session.outline.map((n) => n.id),
      ['s-1', 's-1-1', 's-2', 's-2-1-1', 's-3'],
      '后补的 1.1 / 2.1.1 子节必须自动按编号树归位，不得堆积在 3 末尾',
    );
    assert.equal(fullParsed.session.outline[4].heading, '3 核心功能需求（重试更新）');
    assert.equal(fullParsed.session.progress.activityState, 'idle', '最后一批传 done=true 后应停止同步生成中状态');

    // 5. 上传图片并按有序 blocks（段1含**加粗** -> 图片 -> 段2 -> 表格 -> 段3）保存章节并导出 Word
    const up = await api.dispatch({
      method: 'POST',
      pathname: `${WORKBENCH_API_PREFIX}/docgen/sessions/${sid}/assets`,
      params: new URLSearchParams({ fileName: 'mid-flow.png', caption: '图 2-1 光标中段插图' }),
      headers: reqHeaders,
      rawBody: tinyPng,
    });
    assert.equal(up.status, 200);
    const assetId = up.body.asset.assetId;

    const saved = await api.dispatch({
      method: 'PUT',
      pathname: `${WORKBENCH_API_PREFIX}/docgen/sessions/${sid}/sections/chapter/s-2`,
      headers: reqHeaders,
      rawBody: JSON.stringify({
        heading: '2 业务流程',
        blocks: [
          { type: 'paragraph', text: '前置段落一：核心口径 **必须T+0完成对账** 不可延迟。' },
          { type: 'image', assetId, caption: '图 2-1 光标中段插图', fileName: 'mid-flow.png', mimeType: 'image/png', widthPx: 1, heightPx: 1 },
          { type: 'paragraph', text: '中间过渡段落二：插图之后紧接规则表。' },
          { type: 'table', caption: '表 2-1 对账规则表', headers: ['场景', '处理方式'], rows: [['金额不平', '挂账待核']] },
          { type: 'paragraph', text: '尾随总结段落三：所有异常留痕审计。' },
        ],
      }),
    });
    assert.equal(saved.status, 200);
    const ch2 = saved.body.session.chapters.find((c) => c.id === 's-2');
    assert.equal(ch2.blocks.length, 5);
    assert.deepEqual(ch2.blocks.map((b) => b.type), ['paragraph', 'image', 'paragraph', 'table', 'paragraph']);

    const rendered = await api.dispatch({
      method: 'POST',
      pathname: `${WORKBENCH_API_PREFIX}/docgen/sessions/${sid}/render`,
      headers: reqHeaders,
      rawBody: JSON.stringify({}),
    });
    assert.equal(rendered.status, 200);
    const bin = service.readDeliveryBinary(rendered.body.delivery.deliveryId);
    const docXml = extractZipEntry(bin.buffer, 'word/document.xml').toString('utf8');

    const posP1 = docXml.indexOf('前置段落一：核心口径');
    const posBold = docXml.indexOf('必须T+0完成对账');
    const posDrawing = docXml.indexOf('rIdWbDocImg1');
    const posP2 = docXml.indexOf('中间过渡段落二：插图之后紧接规则表');
    const posTbl = docXml.indexOf('金额不平');
    const posP3 = docXml.indexOf('尾随总结段落三：所有异常留痕审计');
    assert.ok(posP1 > 0 && posBold > posP1 && posDrawing > posBold && posP2 > posDrawing && posTbl > posP2 && posP3 > posTbl,
      `Word 导出必须严格保持 blocks 混排顺序（p1=${posP1}, bold=${posBold}, draw=${posDrawing}, p2=${posP2}, tbl=${posTbl}, p3=${posP3}）`);
    assert.ok(docXml.slice(posP1, posBold + 20).includes('<w:b/>'), '段落中的 **加粗** 必须渲染为原生 OOXML <w:b/>');

    // 6. 跨步无损继承：STEP 2 插图 -> STEP 3 大纲自动兜底挂接 -> STEP 4 模型只写正文时自动继承大纲的图片与表格
    const upStep2 = await api.dispatch({
      method: 'POST',
      pathname: `${WORKBENCH_API_PREFIX}/docgen/sessions/${sid}/assets`,
      params: new URLSearchParams({ fileName: 'step2-arch.png', caption: '图 S2-1 业务流程全貌' }),
      headers: reqHeaders,
      rawBody: tinyPng,
    });
    assert.equal(upStep2.status, 200);
    const step2AssetId = upStep2.body.asset.assetId;

    await api.dispatch({
      method: 'PUT',
      pathname: `${WORKBENCH_API_PREFIX}/docgen/sessions/${sid}/sections/analysis/ana-3`,
      headers: reqHeaders,
      rawBody: JSON.stringify({
        heading: '3 业务流程',
        paragraphs: ['手工补充的核心流程说明'],
        tables: [{ caption: '表 S2-1 流程节点表', headers: ['节点', '角色'], rows: [['提交', '客户经理']] }],
        images: [{ assetId: step2AssetId, caption: '图 S2-1 业务流程全貌' }],
      }),
    });

    const step2To3 = await api.dispatch({
      method: 'POST',
      pathname: `${WORKBENCH_API_PREFIX}/docgen/sessions/${sid}/step-transition`,
      headers: reqHeaders,
      rawBody: JSON.stringify({ targetStep: 'outline', templateId: 'business-req-v1.6' }),
    });
    assert.ok(step2To3.body.prompt.includes(`assetId="${step2AssetId}"`), 'STEP 2→3 提示词必须透传图片 assetId 坐标');
    assert.ok(step2To3.body.prompt.includes('手工补充的核心流程说明'), 'STEP 2→3 提示词必须携带用户修改的文字');
    assert.ok(step2To3.body.prompt.includes('表 S2-1 流程节点表'), 'STEP 2→3 提示词必须携带用户新增的表格');

    // 模型推 STEP 3 大纲故意不带 images（验证后端按标题「流程」自动匹配到 s-flow 并无损挂接）
    await syncTool.execute({
      action: 'append_outline_nodes',
      sessionId: sid,
      replace: true,
      done: true,
      outline: [
        { id: 's-bg', level: 1, heading: '1 业务背景与目标', guidance: '背景说明' },
        {
          id: 's-flow',
          level: 1,
          heading: '2 业务流程与核心流转',
          guidance: '流程说明',
          tables: [{ caption: '表 2-1 大纲自定义表', headers: ['步骤', '规则'], rows: [['1', '双人复核']] }],
        },
      ],
    });

    const afterStep3 = JSON.parse((await syncTool.execute({ action: 'get_session', sessionId: sid })).content[0].text).session;
    const flowOutline = afterStep3.outline.find((n) => n.id === 's-flow');
    assert.equal(flowOutline.images[0]?.assetId, step2AssetId, 'STEP 2 的图片必须自动按语义匹配继承到 STEP 3 对应大纲节');

    // 模型推 STEP 4 初稿故意只写 paragraphs（不带 images/tables），验证自动无损继承大纲节图片与表格
    await syncTool.execute({
      action: 'upsert_chapter',
      sessionId: sid,
      chapterId: 's-flow',
      paragraphs: ['这是基于大纲生成的正式业务流程初稿正文。'],
    });
    const afterStep4 = JSON.parse((await syncTool.execute({ action: 'get_session', sessionId: sid })).content[0].text).session;
    const flowChapter = afterStep4.chapters.find((c) => c.id === 's-flow');
    assert.equal(flowChapter.images[0]?.assetId, step2AssetId, 'STEP 3 大纲节的图片必须自动无损继承到 STEP 4 初稿画布');
    assert.equal(flowChapter.tables[0]?.caption, '表 2-1 大纲自定义表', 'STEP 3 大纲节的用户表格在模型未传 tables 时必须保留');
  } finally {
    service.dispose();
    await new Promise((r) => server.close(r));
  }
});

test('日志回归与 30 章大文档压测：干净 phase 枚举、嵌套 clarification 容错、get_session 瘦身裁剪、大文档渲染与 /egm-review 终审', async () => {
  const { server, port } = await createMockDopServer({ port: 0 });
  const service = createWorkbenchService({
    config: {
      enabled: true,
      apiBaseUrl: `http://127.0.0.1:${port}`,
      authMode: 'iam',
      requestTimeoutMs: 5000,
    },
    getIam: () => createFakeIam('mock-dop-token'),
  });
  const api = createWorkbenchHttpApi(service, {
    getConnection: () => ({ admit: () => ({ peer: { principal: { kind: 'owner' } } }) }),
  });
  const reqHeaders = { [WORKBENCH_REQUEST_HEADER]: '1' };
  const tools = buildRequirementTools(service);
  const syncTool = tools.find((t) => t.name === 'forge_workbench_docgen_sync');
  assert.ok(syncTool);

  // 1. phase enum 不得残留旧别名污染模型推理
  assert.deepEqual(syncTool.parameters.properties.phase.enum, ['define', 'analyze', 'outline', 'draft']);

  const tinyPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );

  try {
    const created = await api.dispatch({
      method: 'POST',
      pathname: `${WORKBENCH_API_PREFIX}/docgen/sessions`,
      headers: reqHeaders,
      rawBody: JSON.stringify({
        docTitle: '30章大规模业务需求压测文档',
        themeSummary: '验证 30 章分批大纲、逐章成文、瘦身 get_session 与高保真 Word 渲染',
      }),
    });
    const sid = created.body.session.sessionId;

    // 2. 容错模型偶发的嵌套 clarification + 字符串 round:"2"
    const clarRes = await syncTool.execute({
      action: 'update_progress',
      sessionId: sid,
      phase: 'analyze',
      clarification: {
        assumptions: ['默认口径A'],
        clarification: { round: '2', understood: ['渠道范围已锁定'], openQuestions: [] },
      },
    });
    assert.equal(JSON.parse(clarRes.content[0].text).ok, true);
    const afterClar = service.syncDocgenSession({ action: 'get_session', sessionId: sid }).session;
    assert.equal(afterClar.clarification.round, 2);
    assert.deepEqual(afterClar.clarification.understood, ['渠道范围已锁定']);
    assert.deepEqual(afterClar.clarification.assumptions, ['默认口径A']);

    // 3. 压测 30 节大纲（分 6 批每批 5 节，最后一批刻意混入低序号后补子节 1.1.1、3.2.1）
    for (let batch = 0; batch < 5; batch += 1) {
      const nodes = [];
      const chapNo = batch + 1;
      nodes.push({ id: `ch-${chapNo}`, level: 1, heading: `${chapNo} 第${chapNo}大章业务规范`, guidance: `编写说明：第${chapNo}章总体要求` });
      for (let sub = 1; sub <= 4; sub += 1) {
        nodes.push({
          id: `ch-${chapNo}-${sub}`,
          level: 2,
          heading: `${chapNo}.${sub} 第${chapNo}.${sub}节细则`,
          guidance: `编写说明：覆盖核心流程与异常分支 ${chapNo}.${sub}`,
          tables: sub === 1 ? [{ caption: `表 ${chapNo}-1 规则表`, headers: ['编号', '规则'], rows: [['1', '']] }] : [],
        });
      }
      const r = await syncTool.execute({
        action: 'append_outline_nodes',
        sessionId: sid,
        replace: batch === 0,
        phase: 'outline',
        outline: nodes,
      });
      assert.ok(r.content[0].text.length < 1024, '每批写回执必须 <1KB');
    }

    // 第 6 批补入 3 个高序号章 + 2 个低序号后补子节并传 done=true
    const lastBatch = await syncTool.execute({
      action: 'append_outline_nodes',
      sessionId: sid,
      done: true,
      outline: [
        { id: 'ch-6', level: 1, heading: '6 收费与核算规则', guidance: '本次不涉及' },
        { id: 'ch-7', level: 1, heading: '7 数据埋点', guidance: '埋点指标' },
        { id: 'ch-8', level: 1, heading: '8 非功能需求', guidance: '性能与安全' },
        { id: 'ch-1-1-1', level: 3, heading: '1.1.1 后补子节', guidance: '自动归位到 1.1 之后' },
        { id: 'ch-3-2-1', level: 3, heading: '3.2.1 后补子节', guidance: '自动归位到 3.2 之后' },
      ],
    });
    assert.equal(JSON.parse(lastBatch.content[0].text).counts.outline, 30);

    const rawFullSession = service.syncDocgenSession({ action: 'get_session', sessionId: sid }).session;
    const ids = rawFullSession.outline.map((n) => n.id);
    assert.equal(ids.indexOf('ch-1-1-1'), ids.indexOf('ch-1-1') + 1, '1.1.1 必须归位在 1.1 紧后');
    assert.equal(ids.indexOf('ch-3-2-1'), ids.indexOf('ch-3-2') + 1, '3.2.1 必须归位在 3.2 紧后');
    assert.equal(rawFullSession.progress.activityState, 'idle');

    // 上传 1 张图并写入 30 章完整初稿（验证回执始终 <1KB）
    const up = await api.dispatch({
      method: 'POST',
      pathname: `${WORKBENCH_API_PREFIX}/docgen/sessions/${sid}/assets`,
      params: new URLSearchParams({ fileName: 'stress.png', caption: '图 1 压测架构图' }),
      headers: reqHeaders,
      rawBody: tinyPng,
    });
    const assetId = up.body.asset.assetId;

    for (let i = 0; i < rawFullSession.outline.length; i += 1) {
      const node = rawFullSession.outline[i];
      const chRes = await syncTool.execute({
        action: 'upsert_chapter',
        sessionId: sid,
        chapterId: node.id,
        paragraphs: [
          `第 ${i + 1} 节正式业务需求说明：**必须满足企业合规审计口径**，全流程可追溯。`,
          `补充边界规则与异常处理口径，覆盖第 ${i + 1} 节全部业务场景。`,
        ],
        tables: i % 5 === 0
          ? [{ caption: `表 ${i + 1} 量化指标`, headers: ['指标', '目标值', '来源'], rows: [['成功率', '≥99.9%', '监控看板']] }]
          : [],
        images: i === 0 ? [{ assetId, caption: '图 1 压测架构图' }] : [],
      });
      assert.ok(chRes.content[0].text.length < 1024, `第 ${i + 1} 章写回执必须 <1KB`);
    }

    // 4. 验证 get_session 瘦身裁剪：紧凑视图远小于未裁剪全量 JSON，且单章精准读取 <2KB
    const uncompactedSize = JSON.stringify(service.syncDocgenSession({ action: 'get_session', sessionId: sid })).length;
    const compactGetText = (await syncTool.execute({ action: 'get_session', sessionId: sid })).content[0].text;
    assert.ok(compactGetText.length < uncompactedSize * 0.55,
      `30 章大文档 get_session 必须显著瘦身（compact=${compactGetText.length}B vs raw=${uncompactedSize}B）`);
    assert.ok(JSON.parse(compactGetText).hint, '超 24 节应附带按需过滤提示');

    const singleChText = (await syncTool.execute({ action: 'get_session', sessionId: sid, scope: 'chapter', chapterId: 'ch-3-2' })).content[0].text;
    assert.ok(singleChText.length < 2048, `单章 get_session 必须轻巧 (<2KB)，实际 ${singleChText.length}B`);
    assert.equal(JSON.parse(singleChText).section.id, 'ch-3-2');

    // 5. 验证 30 章高保真 Word 渲染合法且包含图与粗体
    const rendered = await api.dispatch({
      method: 'POST',
      pathname: `${WORKBENCH_API_PREFIX}/docgen/sessions/${sid}/render`,
      headers: reqHeaders,
      rawBody: JSON.stringify({}),
    });
    assert.equal(rendered.status, 200);
    const bin = service.readDeliveryBinary(rendered.body.delivery.deliveryId);
    const docXml = extractZipEntry(bin.buffer, 'word/document.xml').toString('utf8');
    assert.ok(docXml.includes('rIdWbDocImg1'));
    assert.ok(docXml.includes('必须满足企业合规审计口径'));

    // 6. 验证金鱼终审自动毫秒级预导出单份完整 Markdown 快照、嵌入路径、禁止拆写 part-a/b/c，且修订既有章追踪 lastUpdatedChapterId
    const egmReview = await api.dispatch({
      method: 'POST',
      pathname: `${WORKBENCH_API_PREFIX}/docgen/sessions/${sid}/chapter-action`,
      headers: reqHeaders,
      rawBody: JSON.stringify({ mode: 'egm_review' }),
    });
    assert.equal(egmReview.status, 200);
    assert.ok(egmReview.body.snapshotPath, '金鱼终审必须自动预导出单份快照文件路径');
    assert.ok(egmReview.body.prompt.startsWith('/egm-review '));
    assert.ok(egmReview.body.prompt.includes(egmReview.body.snapshotPath), '提示词必须直接携带现成快照路径供 3 位金鱼并行读取');
    assert.ok(egmReview.body.prompt.includes('part-a/b/c.md'), '提示词必须禁止重复手抄拆写 part-a/b/c.md');
    assert.ok(egmReview.body.prompt.includes('严禁调 `skills_search` 搜 egm'));
    assert.ok(egmReview.body.prompt.includes('subagent'));

    const snapToolRes = await syncTool.execute({ action: 'export_snapshot', sessionId: sid, scope: 'chapter' });
    const snapJson = JSON.parse(snapToolRes.content[0].text);
    assert.equal(snapJson.ok, true);
    assert.equal(snapJson.sectionCount, 30);
    assert.ok(snapJson.charCount > 1000);

    // 修订已有章节（金鱼终审修订）必须记录 lastUpdatedChapterId 且保留修订语义 stepLabel
    await syncTool.execute({
      action: 'upsert_chapter',
      sessionId: sid,
      chapterId: 'ch-3-2',
      paragraphs: ['修订后的第 3.2 节正文口径。'],
    });
    const afterRev = service.syncDocgenSession({ action: 'get_session', sessionId: sid }).session;
    assert.equal(afterRev.progress.lastUpdatedChapterId, 'ch-3-2');
    assert.ok(afterRev.progress.stepLabel.includes('已修订章节'), `修订已有章节不应误刷为首次完成，实际: ${afterRev.progress.stepLabel}`);
  } finally {
    service.dispose();
    await new Promise((r) => server.close(r));
  }
});

test('防模型乱搜本地 image.png 回归：get_session 带 assetHint、泛文件名脱敏、displayWidthPx 持久化与 done=true 省去回读', async () => {
  const { server } = createMockDopServer({ port: 0 });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const service = createWorkbenchService({
    config: { apiBaseUrl: baseUrl, enabled: true },
    getIam: () => createFakeIam('mock-dop-token'),
  });
  const api = createWorkbenchHttpApi(service, {
    getConnection: () => ({ admit: () => ({ peer: { principal: { kind: 'owner' } } }) }),
  });
  const reqHeaders = { [WORKBENCH_REQUEST_HEADER]: '1' };
  const tinyPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );

  try {
    const created = await api.dispatch({
      method: 'POST',
      pathname: `${WORKBENCH_API_PREFIX}/docgen/sessions`,
      headers: reqHeaders,
      rawBody: JSON.stringify({ docTitle: '指标提醒_业务需求说明书', themeSummary: '日终指标阈值变动主动提醒' }),
    });
    const sid = created.body.session.sessionId;
    const uploaded = service.uploadDocgenAsset(sid, {
      buffer: tinyPng,
      fileName: 'image.png',
      mimeType: 'image/png',
      caption: 'image.png',
    });
    const aid = uploaded.asset.assetId;

    service.syncDocgenSession({
      action: 'upsert_analysis_section',
      sessionId: sid,
      sectionId: 'ana-4',
      heading: '4 关键约束与待确认项',
      blocks: [
        { type: 'paragraph', text: '须符合安全合规与审计要求。' },
        { type: 'image', assetId: aid, caption: 'image.png', fileName: 'image.png', displayWidthPx: 265, widthScale: '50%' },
      ],
    });

    const rawSess = service.syncDocgenSession({ action: 'get_session', sessionId: sid }).session;
    const savedImg = rawSess.analysisSections.find((s) => s.id === 'ana-4')?.images?.[0];
    assert.equal(savedImg?.displayWidthPx, 265, '后端应持久化保存用户缩放后的像素宽度 displayWidthPx');
    assert.equal(savedImg?.widthScale, '50%', '后端应持久化保存缩放刻度 widthScale');

    const syncTool = buildRequirementTools(service).find((t) => t.name === 'forge_workbench_docgen_sync');
    const getToolJson = JSON.parse((await syncTool.execute({ action: 'get_session', sessionId: sid })).content[0].text);
    assert.match(String(getToolJson.assetHint || ''), /Never call glob\/pwsh\/read_file/u, '存在图片资产时 get_session 必须附带禁搜本地磁盘提示');
    const toolImg = getToolJson.session.analysisSections.find((s) => s.id === 'ana-4')?.images?.[0];
    assert.equal(toolImg?.caption, '', 'get_session 返回模型前应剥离泛文件名 image.png 避免误导模型搜盘');

    const toOutline = await api.dispatch({
      method: 'POST',
      pathname: `${WORKBENCH_API_PREFIX}/docgen/sessions/${sid}/step-transition`,
      headers: reqHeaders,
      rawBody: JSON.stringify({ targetStep: 'outline' }),
    });
    assert.equal(toOutline.status, 200);
    assert.ok(toOutline.body.prompt.includes('严禁调用 `glob`/`pwsh`/`bash`/`read_file`'), 'STEP 2→3 提示词必须明确禁止去本地磁盘查找图片');
    assert.ok(!toOutline.body.prompt.includes('caption="image.png"'), '提示词中不得直接暴露 caption="image.png" 诱导搜盘');
    assert.ok(toOutline.body.prompt.includes('严禁只留空表头或 1 行全空骨架'), 'STEP 2→3 大纲提示词必须要求预填真实业务表格内容，禁止空表壳');
    assert.ok(toOutline.body.prompt.includes('3–5 条具体可审阅的业务要点'), 'STEP 2→3 大纲提示词必须要求写出可审阅修改的干货要点');

    // 验证 STEP 3 即使传入 percent: 100，总进度条也严格锁定在 50% 以内，绝不提前报 100%
    service.syncDocgenSession({
      action: 'update_progress',
      sessionId: sid,
      phase: 'outline',
      percent: 100,
      stepLabel: '大纲已全部同步完成，请审阅',
    });
    const outlineProgSess = service.syncDocgenSession({ action: 'get_session', sessionId: sid }).session;
    assert.equal(outlineProgSess.progress.percent, 50, 'STEP 3 构建大纲阶段总进度上限应锁定在 50%，初稿完成才为 100%');

    const doneBatch = JSON.parse((await syncTool.execute({
      action: 'append_outline_nodes',
      sessionId: sid,
      replace: true,
      done: true,
      outline: [{ id: 'sec-1', level: 1, heading: '1 业务理解', guidance: '说明目标' }],
    })).content[0].text);
    assert.match(String(doneBatch.nextHint || ''), /Do NOT call get_session again/u, '最后一批传 done=true 时应提示模型勿重复回读 get_session');
  } finally {
    service.dispose();
    await new Promise((r) => server.close(r));
  }
});

test('分组父标题免水话自动收敛进度 + 需求文档图片缩放(50%/30%)精准映射至 Word OOXML wp:extent', async () => {
  const { server } = createMockDopServer({ port: 0 });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const service = createWorkbenchService({
    config: { apiBaseUrl: baseUrl, enabled: true },
    getIam: () => createFakeIam('mock-dop-token'),
  });
  const api = createWorkbenchHttpApi(service, {
    getConnection: () => ({ admit: () => ({ peer: { principal: { kind: 'owner' } } }) }),
  });
  const reqHeaders = { [WORKBENCH_REQUEST_HEADER]: '1' };

  // 构造 800x400 合法 PNG 头部（仅需 IHDR 宽高用于测试 OOXML extent 缩放）
  const png800 = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAyAAAAGQAQAAAABh5l4UAAAAAnRSTlMAAHaTzTgAAAAqSURBVHgB7cGBAAAAAMOg+VPf4ARVAQAAAAAAAAAAAAAAAAAAAAAAAAB8A3qAAAFzR4lGAAAAAElFTkSuQmCC',
    'base64',
  );

  try {
    const created = await api.dispatch({
      method: 'POST',
      pathname: `${WORKBENCH_API_PREFIX}/docgen/sessions`,
      headers: reqHeaders,
      rawBody: JSON.stringify({ docTitle: '精炼版_业务需求说明书', themeSummary: '验证父标题免水话与 Word 图片等比缩放' }),
    });
    const sid = created.body.session.sessionId;
    const aid = service.uploadDocgenAsset(sid, {
      buffer: png800,
      fileName: 'flow.png',
      mimeType: 'image/png',
      caption: '核心业务流程图',
    }).asset.assetId;

    // 大纲：1 个一级分组父标题 + 2 个二级实质子节
    service.syncDocgenSession({
      action: 'append_outline_nodes',
      sessionId: sid,
      replace: true,
      done: true,
      outline: [
        { id: 'sec-4', level: 1, heading: '4 核心功能需求', guidance: '分组标题' },
        { id: 'sec-4-1', level: 2, heading: '4.1 订阅申请', guidance: '说明订阅入口与规则' },
        { id: 'sec-4-2', level: 2, heading: '4.2 利率提醒触达', guidance: '说明触达频次与渠道' },
      ],
    });

    // STEP 3 -> STEP 4 提示词必须标出父标题免写水话、禁止元叙述与 A-1 编号
    const toDraft = await api.dispatch({
      method: 'POST',
      pathname: `${WORKBENCH_API_PREFIX}/docgen/sessions/${sid}/step-transition`,
      headers: reqHeaders,
      rawBody: JSON.stringify({ targetStep: 'draft' }),
    });
    assert.equal(toDraft.status, 200);
    assert.ok(toDraft.body.prompt.includes('4 核心功能需求 [分组父标题，跳过无需调 upsert_chapter 凑导读废话]'));
    assert.ok(toDraft.body.prompt.includes('不要在每节前再重复调用 `update_progress`'));
    assert.ok(toDraft.body.prompt.includes('严禁在正文中自创 `(待确认项 A-3)` 编号'));

    // 模型只写 2 个实质子节（跳过 sec-4 父标题），进度应自动收敛为 3/3 且 activityState === 'idle'
    service.syncDocgenSession({
      action: 'upsert_chapter',
      sessionId: sid,
      chapterId: 'sec-4-1',
      blocks: [
        { type: 'paragraph', text: '用户在移动端门户发起订阅，默认每日单人最多 3 次，支持参数配置。' },
        { type: 'image', assetId: aid, caption: '核心业务流程图', widthScale: '100%' },
      ],
    });
    const midSess = service.syncDocgenSession({ action: 'get_session', sessionId: sid }).session;
    assert.equal(midSess.progress.completedChapters, 1);
    assert.equal(midSess.progress.activityState, 'running');

    service.syncDocgenSession({
      action: 'upsert_chapter',
      sessionId: sid,
      chapterId: 'sec-4-2',
      paragraphs: ['挂牌利率变动审核通过后触发触达，22:00-08:00 免打扰，支持按业务参数配置。'],
    });
    const doneSess = service.syncDocgenSession({ action: 'get_session', sessionId: sid }).session;
    assert.equal(doneSess.progress.completedChapters, 3, '全部子节完成后，分组父标题应自动计入完成进度');
    assert.equal(doneSess.progress.percent, 100, '初稿全部章节生成完成后总进度应直接达到 100%（下载 Word 或保存需求平台均为后续可选交付）');
    assert.equal(doneSess.progress.estimatedRemainingMs, 0);
    assert.equal(doneSess.progress.activityState, 'idle', '全部子节完成后应自动收敛为 idle 停止同步态');
    assert.equal(doneSess.chapters.find((c) => c.id === 'sec-4')?.status, 'done', '分组父标题不应残留待生成徽标');
    assert.ok(
      doneSess.chapters.find((c) => c.id === 'sec-4-2')?.paragraphs?.[0]?.startsWith('\u3000\u3000'),
      'AI 生成的普通中文正文段落默认应在富文本内容中带 2 字符全角缩进，所见即所得且允许用户增删',
    );

    // 渲染 100% 尺寸 Word，精准提取正文 wb_docimg_1.png 的 wp:extent cx（避开封面 Logo）
    const extractDocImgCx = (xml) => {
      const m = /<wp:extent cx="(\d+)" cy="(\d+)"\/>[\s\S]{0,240}name="wb_docimg_1\.png"/u.exec(xml);
      return m ? { cx: Number(m[1]), cy: Number(m[2]) } : null;
    };
    const render100 = await api.dispatch({
      method: 'POST',
      pathname: `${WORKBENCH_API_PREFIX}/docgen/sessions/${sid}/render`,
      headers: reqHeaders,
      rawBody: JSON.stringify({}),
    });
    assert.equal(render100.status, 200);
    const xml100 = extractZipEntry(service.readDeliveryBinary(render100.body.delivery.deliveryId).buffer, 'word/document.xml').toString('utf8');
    assert.ok(xml100.includes('核心功能需求'), 'Word 渲染必须完整保留一级分组标题');
    assert.ok(xml100.includes('<w:ind w:firstLineChars="200" w:firstLine="420"/>'), '带 2 字符全角缩进的正文导出 Word 应精准映射为 2 字符首行缩进');
    const ext100 = extractDocImgCx(xml100);
    assert.ok(ext100 && ext100.cx > 0, 'Word 必须包含正文内嵌图片 wb_docimg_1.png 的 wp:extent');

    // 验证用户手动删掉 2 字符缩进或增加到 4 字符缩进后，导出 Word 严格忠实所见即所得（不强加缩进）
    service.syncDocgenSession({
      action: 'upsert_chapter',
      sessionId: sid,
      chapterId: 'sec-4-2',
      manualEdit: true,
      paragraphs: ['无缩进顶格段落：用户手动删掉了首行缩进。', '\u3000\u3000\u3000\u3000四字符缩进段落：用户手动增加了缩进。'],
    });
    const renderCustomIndent = await api.dispatch({
      method: 'POST',
      pathname: `${WORKBENCH_API_PREFIX}/docgen/sessions/${sid}/render`,
      headers: reqHeaders,
      rawBody: JSON.stringify({}),
    });
    assert.equal(renderCustomIndent.status, 200);
    const xmlCustom = extractZipEntry(service.readDeliveryBinary(renderCustomIndent.body.delivery.deliveryId).buffer, 'word/document.xml').toString('utf8');
    const noIndentMatch = /<w:p>([\s\S]{0,400})无缩进顶格段落/u.exec(xmlCustom);
    assert.ok(noIndentMatch && !noIndentMatch[1].includes('<w:ind '), '用户手动删掉缩进的段落导出 Word 必须零缩进，绝不强行补缩进');
    assert.ok(xmlCustom.includes('<w:ind w:firstLineChars="400" w:firstLine="840"/>'), '用户手动增加到 4 字符缩进的段落导出 Word 必须精准映射为 4 字符缩进');

    // 将同一张图在画布中缩放到 50% 后重新渲染 Word，验证 cx 精确减半
    service.syncDocgenSession({
      action: 'upsert_chapter',
      sessionId: sid,
      chapterId: 'sec-4-1',
      manualEdit: true,
      blocks: [
        { type: 'paragraph', text: '用户在移动端门户发起订阅，默认每日单人最多 3 次，支持参数配置。' },
        { type: 'image', assetId: aid, caption: '核心业务流程图', displayWidthPx: 265, widthScale: '50%' },
      ],
    });
    const render50 = await api.dispatch({
      method: 'POST',
      pathname: `${WORKBENCH_API_PREFIX}/docgen/sessions/${sid}/render`,
      headers: reqHeaders,
      rawBody: JSON.stringify({}),
    });
    assert.equal(render50.status, 200);
    const xml50 = extractZipEntry(service.readDeliveryBinary(render50.body.delivery.deliveryId).buffer, 'word/document.xml').toString('utf8');
    const ext50 = extractDocImgCx(xml50);
    assert.ok(ext50 && ext50.cx > 0);
    assert.equal(ext50.cx, Math.round(ext100.cx * 0.5), '画布缩放为 50% 后，导出 Word 的图片宽度 cx 必须精确缩小一半');
  } finally {
    service.dispose();
    await new Promise((r) => server.close(r));
  }
});
