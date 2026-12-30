/**
 * 智能拆分用户故事 4 步工作区（context -> skeleton -> ac_detail -> schedule_commit）端到端测试。
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { createMockDopServer } from '../../../scripts/probe/mock-dop-server.mjs';
import {
  DOP_STORY_SPLIT_SKILL_NAME,
  loadStorySplitSkill,
  registerDocgenSkill,
} from '../src/domains/requirement/req-clarify-skill.mjs';
import {
  countAcEffectiveChars,
  formatTodayLocalIso,
  plainAcToHtml,
  validateStoryForCommit,
} from '../src/domains/requirement/storygen-session.mjs';
import {
  createWorkbenchHttpApi,
  splitRequestUrl,
  WORKBENCH_API_PREFIX,
  WORKBENCH_REQUEST_HEADER,
} from '../src/http.mjs';
import { createWorkbenchService } from '../src/service.mjs';
import { buildWorkbenchTools, WORKBENCH_TOOLS } from '../src/tools.mjs';

function makeAuthIam() {
  return {
    getSession: () => ({
      signedIn: true,
      principal: { subject: '000001', loginCode: '000001', name: '示例用户000001' },
    }),
    getAccessToken: async () => 'mock-dop-token',
  };
}

function futureIsoDate(daysAhead = 7) {
  const d = new Date(Date.now() + daysAhead * 24 * 60 * 60 * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

test('dop-story-split skill: loads cleanly, registers alongside dop-req-docgen, and exposes no DOP write tools', async () => {
  const loaded = loadStorySplitSkill();
  assert.equal(loaded.name, DOP_STORY_SPLIT_SKILL_NAME);
  assert.ok(loaded.body.includes('forge_workbench_storygen_sync'));
  assert.ok(loaded.body.includes('forge_workbench_req_items_read'));
  assert.ok(loaded.body.includes('@heluo/forge-plugin-egm'));

  const providers = [];
  const handle = registerDocgenSkill({
    registerProvider(factory) {
      providers.push(factory());
      return () => {};
    },
  });
  const list = await providers[0].list();
  assert.deepEqual(list.map((x) => x.name), ['dop-req-docgen', 'dop-story-split']);
  const fetched = await providers[0].get({ name: 'dop-story-split' });
  assert.equal(fetched?.name, 'dop-story-split');
  assert.ok(fetched?.content.includes('INVEST'));
  handle.dispose();

  for (const name of WORKBENCH_TOOLS) {
    assert.equal(/create_story|commit_story|put_story/iu.test(name), false, `禁止向模型暴露直接写 DOP 故事的工具: ${name}`);
  }
  assert.ok(WORKBENCH_TOOLS.includes('forge_workbench_req_items_read'));
  assert.ok(WORKBENCH_TOOLS.includes('forge_workbench_storygen_sync'));
});

test('storygen-session validator: enforces unique summary, AC >= 11 chars, date >= today, and main/assist team rules', () => {
  const today = formatTodayLocalIso();
  const tomorrow = futureIsoDate(2);
  const existingSet = new Set(['已有故事名称']);
  const batchCounts = new Map([['重复标题', 2], ['正常标题', 1]]);

  const badIssues = validateStoryForCommit({
    summary: '已有故事名称',
    acText: '太短',
    planOnlineDate: '2020-01-01',
    team: { id: '10101', name: '分队1' },
    manager: { loginCode: '000001', name: '员工1', typeId: 'contractor' },
    assistanceStories: [
      { team: { id: '10101', name: '分队1' }, manager: { loginCode: '000002', name: '员工2', typeId: 'employee' } },
      { team: { id: '10102', name: '分队2' }, manager: { loginCode: '', name: '', typeId: 'employee' } },
    ],
  }, { existingSummarySet: existingSet, batchSummaryCounts: batchCounts, todayIso: today, requireSchedule: true });

  assert.ok(badIssues.some((i) => i.message.includes('已有用户故事重名')));
  assert.ok(badIssues.some((i) => i.message.includes('至少需要 11 个字符')));
  assert.ok(badIssues.some((i) => i.message.includes('不能早于今天')));
  assert.ok(badIssues.some((i) => i.message.includes('正式员工')));
  assert.ok(badIssues.some((i) => i.message.includes('不能与主办分队相同')));
  assert.ok(badIssues.some((i) => i.message.includes('缺少开发经理')));

  const goodIssues = validateStoryForCommit({
    summary: '正常标题',
    acText: '1、支持按指标配置固定阈值与浮动比率双轨告警规则；\n2、保存时校验同一指标生效日唯一性。',
    descriptionHtml: plainAcToHtml('1、支持按指标配置固定阈值与浮动比率双轨告警规则；\n2、保存时校验同一指标生效日唯一性。'),
    planOnlineDate: tomorrow,
    team: { id: '10101', name: '分队1' },
    manager: { loginCode: '000001', name: '员工1', typeId: 'employee' },
    assistanceStories: [
      { team: { id: '10102', name: '分队2' }, manager: { loginCode: '000003', name: '员工3', typeId: 'employee' } },
    ],
  }, { existingSummarySet: existingSet, batchSummaryCounts: batchCounts, todayIso: today, requireSchedule: true });

  assert.deepEqual(goodIssues, []);
  assert.ok(countAcEffectiveChars('<p>详细规则：测试校验有效长度满十一个字</p>') >= 11);
});

test('end-to-end 4-step story split workspace: merged req-items, skeleton/AC sync, propose_revision, schedule & DOP commit with retry', async (t) => {
  const { server } = createMockDopServer({ port: 0 });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => server.close(r)));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const service = createWorkbenchService({
    config: { enabled: true, apiBaseUrl: baseUrl, authMode: 'iam', requestTimeoutMs: 5000 },
    getIam: makeAuthIam,
  });
  t.after(() => service.dispose());

  const httpApi = createWorkbenchHttpApi(service, {
    getConnection: () => ({ admit: () => ({ peer: { principal: { kind: 'owner' } } }) }),
  });
  const callHttp = (method, subpath, body = undefined) => {
    const { pathname, params } = splitRequestUrl(`${WORKBENCH_API_PREFIX}${subpath}`);
    return httpApi.dispatch({
      method,
      pathname,
      params,
      headers: { [WORKBENCH_REQUEST_HEADER]: '1' },
      rawBody: body === undefined ? '' : JSON.stringify(body),
    });
  };

  const tools = new Map(buildWorkbenchTools(service).map((def) => [def.name, def]));
  const parseTool = (out) => JSON.parse(out.content[0].text);

  // 1. 有条目的需求 REQ-MOCK-1009：联合查出 5 条条目（3 未关联 + 2 已关联）并默认选中 3 条未关联条目
  const ctxRes = await callHttp('GET', '/requirements/a6524d93122e4aab96022254da0c05cf/story-split-context?teamId=10101');
  assert.equal(ctxRes.status, 200);
  assert.equal(ctxRes.body.ok, true);
  const session = ctxRes.body.session;
  assert.equal(session.mode, 'req_items');
  assert.equal(session.availableReqItems.length, 5);
  assert.equal(session.selectedReqItemIds.length, 3);
  assert.equal(session.availableReqItems.filter((i) => i.linked).length, 2);
  assert.equal(ctxRes.body.options.priorities.length, 5);
  assert.equal(ctxRes.body.options.categories.length, 6);

  // 1b. 模型工具读取未关联条目（仅传 reqCode 不传 requirementId 也能自动反查 UUID 精准对账）+ 读取单条条目正文（entityid=56）
  const listByCodeOnly = parseTool(await tools.get('forge_workbench_req_items_read').execute({
    reqCode: 'REQ-MOCK-1009',
  }));
  assert.equal(listByCodeOnly.ok, true);
  assert.equal(listByCodeOnly.unlinkedCount, 3);
  assert.equal(listByCodeOnly.linkedCount, 2);
  assert.ok(listByCodeOnly.requirementId.length > 0);

  // 1b2. 原生支持 .doc/.docx/.pdf 解析后，默认自动勾选受支持文档附件（含 .doc）
  assert.equal(
    session.selectedAttachmentIds.some((id) => {
      const att = session.attachments.find((a) => a.id === id);
      return att && /\.doc$/iu.test(att.fileName);
    }),
    true,
  );

  const bodyToolRes = parseTool(await tools.get('forge_workbench_req_items_read').execute({
    itemId: '7454000000000001003',
  }));
  assert.equal(bodyToolRes.ok, true);
  assert.ok(bodyToolRes.contentText.includes('双轨告警规则'));

  // 1c. UAM 全量分队、分队成员、跨分队搜人、经理反推分队
  const teamsRes = await callHttp('GET', '/uam/teams');
  assert.equal(teamsRes.status, 200);
  assert.equal(teamsRes.body.items.length, 3);

  const teamUsersRes = await callHttp('GET', '/uam/teams/10102/users');
  assert.equal(teamUsersRes.status, 200);
  assert.ok(teamUsersRes.body.items.some((u) => u.loginCode === '000003'));

  const searchRes = await callHttp('GET', '/uam/members/search?search=000004');
  assert.equal(searchRes.status, 200);
  assert.equal(searchRes.body.items[0].loginCode, '000004');

  const userTeamsRes = await callHttp('GET', '/uam/members/000003/teams');
  assert.equal(userTeamsRes.status, 200);
  assert.equal(userTeamsRes.body.items[0].id, '10102');

  // 2. STEP 1 -> STEP 2：设置目标数量并生成骨架提示词（不自动发消息）
  await callHttp('PUT', `/storygen/sessions/${session.sessionId}/context`, {
    targetCountMode: 'fixed',
    targetCount: 2,
    extraInstruction: '按规则配置与告警通知留痕拆为2个故事',
  });
  const toSkRes = await callHttp('POST', `/storygen/sessions/${session.sessionId}/step-transition`, {
    action: 'to_skeleton',
  });
  assert.equal(toSkRes.status, 200);
  assert.equal(toSkRes.body.phase, 'context', '用户尚未点击左侧发送前应停留在 STEP 1，不提前跳步');
  assert.equal(toSkRes.body.session.progress.activityState, 'awaiting_send');
  assert.ok(toSkRes.body.prompt.includes('精确拆分为 2 个用户故事'));
  assert.ok(toSkRes.body.prompt.includes('规划用户故事摘要'));
  assert.ok(toSkRes.body.prompt.includes('dop-story-split'));

  // 模型小步同步 2 条骨架（覆盖全部 3 条未关联条目）
  const syncSk = parseTool(await tools.get('forge_workbench_storygen_sync').execute({
    action: 'append_skeletons',
    sessionId: session.sessionId,
    replace: true,
    done: true,
    stories: [
      {
        storyKey: 'st-1',
        summary: '日终指标双轨阈值规则管理',
        scopeBrief: '支持按指标配置固定阈值与浮动比率规则',
        descAsA: '运营分析师',
        descIWant: '为关键指标配置双轨告警阈值',
        descSoThat: '及时发现日终指标异常波动',
        reqItemIds: ['7454000000000001003'],
      },
      {
        storyKey: 'st-2',
        summary: '多渠道告警推送与全链路审计留痕',
        scopeBrief: '实现多渠道触达、重跑去重与操作留痕',
        descAsA: '运维与安全审计员',
        descIWant: '接收去重后的异常告警并追溯全链路操作日志',
        descSoThat: '避免重复告警并满足合规审计要求',
        reqItemIds: ['7454000000000001004', '7454000000000001005'],
      },
    ],
  }));
  assert.equal(syncSk.ok, true);
  assert.equal(syncSk.uncoveredReqItemsCount, 0);

  // 2b. STEP 2 金鱼审摘要：必须以 /egm-review 开头、预导出单份快照、且不苛责未写的 AC
  const egmSkRes = await callHttp('POST', `/storygen/sessions/${session.sessionId}/step-transition`, {
    action: 'egm_review_skeleton',
  });
  assert.equal(egmSkRes.status, 200);
  assert.ok(egmSkRes.body.prompt.startsWith('/egm-review [DOP 工作台 · 🐟 金鱼审摘要]'));
  assert.ok(egmSkRes.body.prompt.includes('严禁调 `skills_search` 搜 egm'));
  assert.ok(egmSkRes.body.prompt.includes('暂未编写详细 AC'));
  assert.equal(existsSync(egmSkRes.body.snapshotPath), true);
  assert.ok(readFileSync(egmSkRes.body.snapshotPath, 'utf8').includes('日终指标双轨阈值规则管理'));

  // 2c. STEP 2 重新生成摘要：严禁提前生成 AC，且后端强制隔离 targetStage='skeleton' 不串入 STEP 3
  const regenSkPrompt = await callHttp('POST', `/storygen/sessions/${session.sessionId}/story-action`, {
    storyKey: 'st-1',
    mode: 'regenerate_skeleton',
    instruction: '突出岗位职责',
  });
  assert.equal(regenSkPrompt.status, 200);
  assert.equal(regenSkPrompt.body.targetStage, 'skeleton');
  assert.match(regenSkPrompt.body.prompt, /严禁.*acText/u);
  const skRevRes = parseTool(await tools.get('forge_workbench_storygen_sync').execute({
    action: 'propose_revision',
    sessionId: session.sessionId,
    storyKey: 'st-1',
    targetStage: 'skeleton',
    summary: '运营岗日终指标双轨阈值规则管理',
    descAsA: '作为运营值班岗',
    scopeBrief: '运营岗维护双轨阈值规则与启停状态',
    acText: '即使模型违规多传了 AC 也必须被 STEP 2 强制丢弃',
    notes: '突出运营岗职责',
  }));
  assert.equal(skRevRes.ok, true);
  const afterSkRev = await callHttp('GET', `/storygen/sessions/${session.sessionId}`);
  assert.equal(afterSkRev.body.session.stories[0].pendingRevision.targetStage, 'skeleton');
  assert.equal(afterSkRev.body.session.stories[0].pendingRevision.acText, '', 'STEP 2 摘要候选必须强制剥离 AC，绝不串入 STEP 3');
  assert.equal(afterSkRev.body.session.stories[0].pendingRevision.descAsA, '运营值班岗');
  await callHttp('POST', `/storygen/sessions/${session.sessionId}/revisions/st-1/dismiss`);

  // 3. STEP 2 -> STEP 3：逐条同步 AC + 单条重新生成候选预览与替换 + 金鱼审 AC
  const toAcRes = await callHttp('POST', `/storygen/sessions/${session.sessionId}/step-transition`, {
    action: 'to_ac_detail',
  });
  assert.equal(toAcRes.status, 200);
  assert.ok(toAcRes.body.prompt.includes('逐个细化用户故事 AC'));

  parseTool(await tools.get('forge_workbench_storygen_sync').execute({
    action: 'upsert_story_ac',
    sessionId: session.sessionId,
    storyKey: 'st-1',
    acText: '1、支持按指标维护固定阈值与浮动比率（0.1%~100%）；\n2、同一指标同一生效日仅允许一条有效规则。',
  }));
  parseTool(await tools.get('forge_workbench_storygen_sync').execute({
    action: 'upsert_story_ac',
    sessionId: session.sessionId,
    storyKey: 'st-2',
    acText: '1、异常触发后推送站内信与邮件通知，重跑按指标+告警日去重；\n2、所有导出、阈值变更与告警记录落库审计。',
    done: true,
  }));

  // 候选重新生成：严禁直接覆盖原文，需用户点击替换
  parseTool(await tools.get('forge_workbench_storygen_sync').execute({
    action: 'propose_revision',
    sessionId: session.sessionId,
    storyKey: 'st-1',
    acText: '1、支持双轨阈值增删改查与启停控制；\n2、校验浮动比率边界 0.1%~100% 及生效日冲突拦截；\n3、无权限用户禁止修改规则。',
    notes: '补充权限与启停控制验收项',
  }));
  const beforeApply = await callHttp('GET', `/storygen/sessions/${session.sessionId}`);
  assert.ok(beforeApply.body.session.stories[0].acText.includes('固定阈值'));
  assert.ok(beforeApply.body.session.stories[0].pendingRevision.acText.includes('启停控制'));

  const applied = await callHttp('POST', `/storygen/sessions/${session.sessionId}/revisions/st-1/apply`);
  assert.equal(applied.status, 200);
  assert.ok(applied.body.session.stories[0].acText.includes('启停控制'));
  assert.equal(applied.body.session.stories[0].pendingRevision, null);

  // 金鱼审 AC（以 /egm-review 开头 + 快照包含完整 AC）及状态回写
  const egmAcRes = await callHttp('POST', `/storygen/sessions/${session.sessionId}/step-transition`, {
    action: 'egm_review_ac',
  });
  assert.equal(egmAcRes.status, 200);
  assert.ok(egmAcRes.body.prompt.startsWith('/egm-review [DOP 工作台 · 🐟 金鱼审 AC]'));
  assert.ok(readFileSync(egmAcRes.body.snapshotPath, 'utf8').includes('启停控制'));

  const snapToolRes = parseTool(await tools.get('forge_workbench_storygen_sync').execute({
    action: 'export_snapshot',
    sessionId: session.sessionId,
    stage: 'ac_detail',
  }));
  assert.equal(snapToolRes.ok, true);
  assert.equal(existsSync(snapToolRes.filePath), true);

  parseTool(await tools.get('forge_workbench_storygen_sync').execute({
    action: 'record_egm_review',
    sessionId: session.sessionId,
    stage: 'ac_detail',
    summary: '覆盖 3 条未关联需求条目，无重名冲突，AC 均可测试。',
    findingsCount: 0,
  }));

  // 3b. STEP 3 上传 AC 配图（PNG 魔数校验 + 落库时自动上传 POST /uam/api/tempFile 并嵌入 <img src="...">）
  const tinyPng = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
    0xde, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
    0x44, 0xae, 0x42, 0x60, 0x82,
  ]);
  const imgAddRes = await httpApi.dispatch({
    method: 'POST',
    pathname: `/api/forge-devops-workbench/storygen/sessions/${session.sessionId}/stories/st-1/images`,
    params: new URLSearchParams({ fileName: 'rule-ui.png', caption: '规则配置界面原型' }),
    headers: { 'x-forge-workbench-request': '1', 'content-type': 'application/octet-stream' },
    rawBody: tinyPng,
  });
  assert.equal(imgAddRes.status, 200);
  const imgBody = typeof imgAddRes.body === 'string' ? JSON.parse(imgAddRes.body) : imgAddRes.body;
  assert.equal(imgBody.ok, true);
  assert.equal(imgBody.session.stories[0].acImages.length, 1);
  assert.ok(imgBody.image.dataUrl.startsWith('data:image/png;base64,'));
  // 模拟富文本编辑器将图片内联插在正文中间并缩放至 50%，保存脱水后的 ac-img:// HTML
  const uploadedImgId = imgBody.image.id;
  await callHttp('PUT', `/storygen/sessions/${session.sessionId}/stories/st-1`, {
    acText: `【主流程场景】\n1、支持双轨阈值增删改查与启停控制；\n[[IMG:${uploadedImgId}]]\n2、校验浮动比率边界 0.1%~100% 及生效日冲突拦截；\n3、无权限用户禁止修改规则。`,
    descriptionHtml: `<p><strong>【主流程场景】</strong></p><p>1、支持双轨阈值增删改查与启停控制；</p><p><img data-img-id="${uploadedImgId}" src="ac-img://${uploadedImgId}" style="width:50%;" alt="规则配置界面原型" /></p><p>2、校验浮动比率边界 0.1%~100% 及生效日冲突拦截；</p>`,
  });

  // 4. STEP 4：批量设置上线日期与主办分队/经理 + 给 st-2 添加辅办分队 + 批量落库 DOP
  const planDate = futureIsoDate(10);
  const batchRes = await callHttp('POST', `/storygen/sessions/${session.sessionId}/batch-assign`, {
    planOnlineDate: planDate,
    team: { id: '10101', name: '示例分队1（研发一组）' },
    manager: { loginCode: '000002', name: '示例开发经理A', typeId: 'employee' },
    priority: { id: 'high', name: '高' },
    category: { id: 'requirement', name: '需求类' },
  });
  assert.equal(batchRes.status, 200);
  assert.equal(batchRes.body.updatedCount, 2);

  await callHttp('PUT', `/storygen/sessions/${session.sessionId}/stories/st-2`, {
    assistanceStories: [
      {
        team: { id: '10102', name: '示例分队2（数据治理组）' },
        manager: { loginCode: '000003', name: '示例开发经理B', typeId: 'employee' },
      },
    ],
  });

  const preRes = await callHttp('POST', `/storygen/sessions/${session.sessionId}/precheck`);
  assert.equal(preRes.status, 200);
  assert.equal(preRes.body.canCommit, true);
  assert.deepEqual(preRes.body.errors, []);

  const commitRes = await callHttp('POST', `/storygen/sessions/${session.sessionId}/commit`, {});
  assert.equal(commitRes.status, 200);
  assert.equal(commitRes.body.ok, true);
  assert.equal(commitRes.body.createdCount, 2);
  assert.equal(commitRes.body.failedCount, 0);
  assert.ok(commitRes.body.session.stories.every((s) => s.commitStatus === 'created' && s.createdStoryCode.startsWith('US-MOCK-')));
  // 验证 st-1 的 AC 配图已自动调用 POST /uam/api/tempFile 并拿到 remoteFilePath
  const committedSt1 = commitRes.body.session.stories.find((s) => s.storyKey === 'st-1');
  assert.match(committedSt1.acImages[0].remoteFilePath, /^\/uam\/api\/tempFile\/mock-img-/u);
  const committedDetail = await service._internal.dopClient.requestDop({
    method: 'GET',
    path: `/asd/api/requirement/a6524d93122e4aab96022254da0c05cf/story/paged`,
    query: { pageNum: 1, pageSize: 50 },
  });
  const createdInDop = (committedDetail?.data?.items || committedDetail?.items || []).find((x) => x.code === committedSt1.createdStoryCode);
  assert.ok(createdInDop, '新建故事应出现在需求故事列表中');
  assert.match(String(createdInDop.description || ''), /<img src="\/uam\/api\/tempFile\/mock-img-/u, 'DOP 落库故事 description HTML 应嵌入上传后的图片地址');
  assert.match(String(createdInDop.description || ''), /style="width:50%;/u, 'DOP 落库故事 description HTML 应完整保留用户在富文本框中设置的 50% 缩放尺寸');

  // 幂等复点：已创建项绝不重复创建
  const repeatCommit = await callHttp('POST', `/storygen/sessions/${session.sessionId}/commit`, {});
  assert.equal(repeatCommit.status, 200);
  assert.equal(repeatCommit.body.createdCount, 0);

  // 再次查询该需求的条目关联状态，原本 3 条未关联条目现已自动变为已关联！
  const afterItems = parseTool(await tools.get('forge_workbench_req_items_read').execute({
    requirementId: 'a6524d93122e4aab96022254da0c05cf',
    reqCode: 'REQ-MOCK-1009',
  }));
  assert.equal(afterItems.unlinkedCount, 0);
  assert.equal(afterItems.linkedCount, 5);

  // 5. 无条目的需求 REQ-MOCK-1005：自动进入「按需求内容与已有故事补拆」模式
  const ctxNoItems = await callHttp('GET', '/requirements/dc2cb51273ff489cada9fe06f7a9bb17/story-split-context?teamId=10101');
  assert.equal(ctxNoItems.status, 200);
  assert.equal(ctxNoItems.body.session.mode, 'req_content');
  assert.equal(ctxNoItems.body.session.availableReqItems.length, 0);

  // 6. DOP 400 业务异常真实中文原因透传验证（如重名故事直接落库返回具体业务提示而非笼统 HTTP 400）
  await assert.rejects(
    () => service._internal.dopClient.requestDop({
      method: 'PUT',
      path: '/asd/api/team/10101/story',
      body: {
        requirement: { id: 'a6524d93122e4aab96022254da0c05cf' },
        summary: '日终指标双轨阈值规则管理',
        description: '<p>验证重名拦截能透传服务端真实中文业务错误原因</p>',
        manager: { loginCode: '000002' },
      },
    }),
    /需求下存在相同的用户故事名称/u,
  );

  // 7. AC 质量硬拦截：严禁泄露内部临时键 st-1/st-2，严禁残留【待确认】/待业务确认/TBD 占位词
  const badKeyIssues = validateStoryForCommit({
    summary: '审计留痕接入 st-1 规则变更',
    acText: '1、导出申请、规则变更分别接入 STORY-MOCK-1004 与 st-1、st-2 写入点；2、日志保留周期与脱敏口径【待确认】，归属待业务确认。',
    team: { id: '10101', name: '示例分队1' },
    manager: { loginCode: '000002', name: '示例开发经理A', typeId: 'employee' },
    planOnlineDate: planDate,
  }, { todayIso: '2026-12-28', requireSchedule: true });
  assert.ok(badKeyIssues.some((i) => i.field === 'summary' && /内部临时编号/u.test(i.message)));
  assert.ok(badKeyIssues.some((i) => i.field === 'acText' && /内部临时编号/u.test(i.message)));
  assert.ok(badKeyIssues.some((i) => i.field === 'acText' && /未确认占位词/u.test(i.message)));

  // 验证 STEP 3 提示词与金鱼审 AC 提示词明确禁止 st-1/st-2 与【待确认】，并采用三段式混合标准
  assert.match(toAcRes.body.prompt, /严禁.*st-1.*st-2/u);
  assert.match(toAcRes.body.prompt, /严禁.*【待确认】/u);
  assert.match(toAcRes.body.prompt, /【主流程场景】/u);
  assert.match(toAcRes.body.prompt, /【规则与边界】/u);
  assert.match(toAcRes.body.prompt, /【异常与权限】/u);
  assert.match(egmAcRes.body.prompt, /st-1.*st-2/u);
  assert.match(egmAcRes.body.prompt, /【待确认】/u);
  assert.match(plainAcToHtml('【主流程场景】\n1、场景A：前置...'), /<p><strong>【主流程场景】<\/strong><\/p>/u);
});
