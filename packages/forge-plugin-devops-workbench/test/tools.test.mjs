import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { buildMinimalDocxBuffer } from '../src/domains/requirement/ooxml.mjs';
import { apply } from '../src/index.mjs';
import { WORKBENCH_TOOLS } from '../src/tools.mjs';

function useIsolatedConfigPath(t) {
  const prev = process.env.WORKBENCH_CONFIG_PATH;
  const prevDshHome = process.env.DSH_HOME;
  const prevWorkspace = process.env.DSH_WORKSPACE_DIR;
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'wb-tools-cfg-'));
  const workspaceDir = join(tmpDir, 'workspace');
  mkdirSync(workspaceDir, { recursive: true });
  process.env.WORKBENCH_CONFIG_PATH = join(tmpDir, 'workbench-config.json');
  process.env.DSH_HOME = join(tmpDir, 'dsh-home');
  process.env.DSH_WORKSPACE_DIR = workspaceDir;
  t.after(() => {
    if (prev === undefined) delete process.env.WORKBENCH_CONFIG_PATH;
    else process.env.WORKBENCH_CONFIG_PATH = prev;
    if (prevDshHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prevDshHome;
    if (prevWorkspace === undefined) delete process.env.DSH_WORKSPACE_DIR;
    else process.env.DSH_WORKSPACE_DIR = prevWorkspace;
    rmSync(tmpDir, { recursive: true, force: true });
  });
  return { tmpDir, workspaceDir };
}

const MOCK_SERVER_SCRIPT = resolve(
  fileURLToPath(new URL('../../../scripts/probe/mock-dop-server.mjs', import.meta.url)),
);

async function startMockServer(t) {
  const child = spawn(process.execPath, [MOCK_SERVER_SCRIPT], {
    env: {
      ...process.env,
      MOCK_DOP_PORT: '0',
      MOCK_DOP_TOKEN: 'mock-dop-token',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => {
    if (!child.killed) child.kill();
  });

  return new Promise((resolveUrl, reject) => {
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => reject(new Error(`Mock server startup timeout: ${stderr}`)), 8000);
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
      const m = /(http:\/\/127\.0\.0\.1:\d+)/u.exec(stdout);
      if (m) {
        clearTimeout(timer);
        resolveUrl(m[1]);
      }
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
  });
}

function parseToolJson(result) {
  const txt = result?.content?.[0]?.text ?? '{}';
  return JSON.parse(txt);
}

test('workbench registers 12 read-only, inspect, render & delivery tools via ctx.tools and queries external mock server end-to-end', async (t) => {
  const { workspaceDir } = useIsolatedConfigPath(t);
  const baseUrl = await startMockServer(t);
  const registered = new Map();
  const registeredProviders = [];
  const disposers = [];

  const fakeCtx = {
    iam: {
      getSession: () => ({ signedIn: true, principal: { subject: '000001' } }),
      getAccessToken: async () => 'mock-dop-token',
    },
    tools: {
      register(def) {
        registered.set(def.name, def);
        return () => {
          registered.delete(def.name);
        };
      },
    },
    skills: {
      registerProvider(factory) {
        const provider = factory();
        registeredProviders.push(provider);
        return () => {
          const idx = registeredProviders.indexOf(provider);
          if (idx >= 0) registeredProviders.splice(idx, 1);
        };
      },
    },
    inject() {
      return () => {};
    },
    provide() {},
    effect(fn) {
      const d = fn();
      if (typeof d === 'function') disposers.push(d);
    },
  };

  const service = apply(fakeCtx, {
    enabled: true,
    apiBaseUrl: baseUrl,
    authMode: 'iam',
    requestTimeoutMs: 5000,
  });

  assert.deepEqual(service.toolNames(), [...WORKBENCH_TOOLS]);
  assert.equal(registered.size, 15);
  for (const name of WORKBENCH_TOOLS) {
    assert.ok(registered.has(name), `missing tool ${name}`);
  }
  assert.equal(registeredProviders.length, 1);
  const bundledSkills = await registeredProviders[0].list();
  assert.equal(bundledSkills[0].name, 'dop-req-docgen');

  // 1. forge_workbench_requirement_read（按 ID/编号匹配对应需求 + 未知 ID 拦截）
  const reqOut = parseToolJson(await registered.get('forge_workbench_requirement_read').execute({
    requirementId: 'a6524d93122e4aab96022254da0c05cf',
  }));
  assert.equal(reqOut.ok, true);
  assert.equal(reqOut.no, 'REQ-MOCK-1009');
  assert.ok(reqOut.description.includes('汇总报表'));
  assert.ok(reqOut.portalUrl.startsWith(`${baseUrl}/dop/asd/requirement?id=`));

  const req1005Out = parseToolJson(await registered.get('forge_workbench_requirement_read').execute({
    requirementId: 'dc2cb51273ff489cada9fe06f7a9bb17',
  }));
  assert.equal(req1005Out.ok, true);
  assert.equal(req1005Out.id, 'dc2cb51273ff489cada9fe06f7a9bb17');
  assert.equal(req1005Out.no, 'REQ-MOCK-1005');
  assert.notEqual(req1005Out.backGround, reqOut.backGround);

  const reqUnknownOut = parseToolJson(await registered.get('forge_workbench_requirement_read').execute({
    requirementId: 'REQ-NONEXISTENT-9999',
  }));
  assert.equal(reqUnknownOut.ok, false);

  // 2. forge_workbench_story_read
  const storyOut = parseToolJson(await registered.get('forge_workbench_story_read').execute({
    storyId: 'STORY-MOCK-1004',
  }));
  assert.equal(storyOut.ok, true);
  assert.equal(storyOut.code, 'STORY-MOCK-1004');
  assert.ok(Array.isArray(storyOut.systemChanges) && storyOut.systemChanges.length > 0);
  assert.ok(storyOut.portalUrl.startsWith(`${baseUrl}/dop/asd/storyDetail?id=`));

  // 3. forge_workbench_rmp_doc_search
  const docsOut = parseToolJson(await registered.get('forge_workbench_rmp_doc_search').execute({
    quickSearch: '',
    latestOnly: false,
  }));
  assert.equal(docsOut.ok, true);
  assert.ok(docsOut.items.length > 0);
  assert.ok(docsOut.items[0].portalUrl.startsWith(`${baseUrl}/rdp/vpgatway/vrmprovider/rms/api/viewDocContent?docId=`));

  // 4. forge_workbench_rmp_outline_read
  const outlineOut = parseToolJson(await registered.get('forge_workbench_rmp_outline_read').execute({
    docId: docsOut.items[0].docid,
  }));
  assert.equal(outlineOut.ok, true);
  assert.equal(outlineOut.nodes.length, 3);

  // 5. forge_workbench_rmp_section_read（普通章节 + nodata 空正文识别）
  const sec1 = parseToolJson(await registered.get('forge_workbench_rmp_section_read').execute({
    iid: outlineOut.nodes[0].idoc_id,
  }));
  assert.equal(sec1.ok, true);
  assert.equal(sec1.isEmptyPlaceholder, false);
  assert.ok(sec1.text.includes('导出范围'));

  const sec3Empty = parseToolJson(await registered.get('forge_workbench_rmp_section_read').execute({
    iid: '90002003',
  }));
  assert.equal(sec3Empty.ok, true);
  assert.equal(sec3Empty.isEmptyPlaceholder, true);
  assert.equal(sec3Empty.text, '');

  // 6. forge_workbench_todo_summary
  const sumOut = parseToolJson(await registered.get('forge_workbench_todo_summary').execute({
    reqView: 'manager',
  }));
  assert.equal(sumOut.ok, true);
  assert.equal(sumOut.totalTodos, 67);
  assert.deepEqual(Object.keys(sumOut.todoCounts), ['oldFlow', 'newFlow', 'rmp', 'tmpFlow', 'itsm']);

  // 7. forge_workbench_kb_search（代理命中 + 18位长整数保真 + 展开整篇 + NOMATCH 200空体）
  const kbHit = parseToolJson(await registered.get('forge_workbench_kb_search').execute({
    query: '组织结算',
    mode: 'proxy',
    expandDocName: '示例企业_组织结算升级_业务需求说明书_V1.0.docx',
  }));
  assert.equal(kbHit.ok, true);
  assert.equal(kbHit.channel, 'rdp-proxy');
  assert.equal(kbHit.hitCount, 1);
  assert.equal(kbHit.items[0].pageId, '900719925474099311');
  assert.equal(kbHit.items[0].spaceId, '900719925474099300');
  assert.ok(kbHit.expandedDoc && kbHit.expandedDoc.docId === 'ID-MOCK-2001');
  assert.ok(kbHit.expandedDoc.text.includes('500000'));

  const kbNoMatch = parseToolJson(await registered.get('forge_workbench_kb_search').execute({
    query: 'NOMATCH_NOTHING',
    mode: 'proxy',
  }));
  assert.equal(kbNoMatch.ok, true);
  assert.equal(kbNoMatch.hitCount, 0);
  assert.deepEqual(kbNoMatch.items, []);

  // 7b. forge_workbench_kb_search 指定 knowledgeIds 触发错误拦截（禁止拼接格式）
  const badKbIdOut = parseToolJson(await registered.get('forge_workbench_kb_search').execute({
    query: '组织结算',
    mode: 'proxy',
    knowledgeIds: ['700000000000000100-700000000000000101'],
  }));
  assert.equal(badKbIdOut.ok, false);
  assert.equal(badKbIdOut.code, 'BAD_REQUEST');

  // 8. forge_workbench_requirement_attachments（list + download .doc/.docx + NOPE 400）
  const attList = parseToolJson(await registered.get('forge_workbench_requirement_attachments').execute({
    requirementId: 'a6524d93122e4aab96022254da0c05cf',
    action: 'list',
  }));
  assert.equal(attList.ok, true);
  assert.equal(attList.count, 2);

  const attDocDl = parseToolJson(await registered.get('forge_workbench_requirement_attachments').execute({
    requirementId: 'a6524d93122e4aab96022254da0c05cf',
    action: 'download',
    attachmentId: attList.items[0].attachmentId,
  }));
  assert.equal(attDocDl.ok, true);
  assert.equal(attDocDl.needsDocConvert, true);

  const attDocxDl = parseToolJson(await registered.get('forge_workbench_requirement_attachments').execute({
    requirementId: 'a6524d93122e4aab96022254da0c05cf',
    action: 'download',
    attachmentId: attList.items[1].attachmentId,
  }));
  assert.equal(attDocxDl.ok, true);
  assert.equal(attDocxDl.needsDocConvert, false);

  const attMissing = parseToolJson(await registered.get('forge_workbench_requirement_attachments').execute({
    requirementId: 'a6524d93122e4aab96022254da0c05cf',
    action: 'download',
    attachmentId: 'NOPE',
  }));
  assert.equal(attMissing.ok, false);
  assert.equal(attMissing.code, 'ITEM_NOT_FOUND');

  // 8b. forge_workbench_doc_inspect（端到端解析刚刚下载的 .docx 附件 + 拦截老旧 .doc 引导 office_convert）
  const inspectDocx = parseToolJson(await registered.get('forge_workbench_doc_inspect').execute({
    filePath: attDocxDl.localPath,
  }));
  assert.equal(inspectDocx.ok, true);
  assert.equal(inspectDocx.format, 'docx');
  assert.ok(inspectDocx.sectionCount >= 1);

  const inspectLegacyDoc = parseToolJson(await registered.get('forge_workbench_doc_inspect').execute({
    filePath: attDocDl.localPath,
  }));
  assert.equal(inspectLegacyDoc.ok, false);
  assert.equal(inspectLegacyDoc.code, 'BAD_REQUEST');
  assert.ok(inspectLegacyDoc.message.includes('office_convert'));

  // 9. forge_workbench_template_fetch（常态固定 2 个语义模板 + cached-shell，支持 forceRefresh: true 走在线拉取）
  const tplList = parseToolJson(await registered.get('forge_workbench_template_fetch').execute({
    action: 'list',
  }));
  assert.equal(tplList.ok, true);
  assert.equal(tplList.source, 'cached-shell');
  assert.equal(tplList.items.length, 2);
  assert.equal(tplList.items[0].templateId, 'business-req-v1.6');
  assert.equal(tplList.items[0].isDefault, true);
  assert.ok(tplList.items[0].name.includes('示例企业'));
  assert.ok(tplList.items[0].name.includes('需求分析阶段'));
  assert.equal(tplList.items[1].templateId, 'business-req-initiation-v1.6');
  assert.ok(tplList.items[1].name.includes('项目立项阶段'));

  const tplFetched = parseToolJson(await registered.get('forge_workbench_template_fetch').execute({
    action: 'fetch',
  }));
  assert.equal(tplFetched.ok, true);
  assert.equal(tplFetched.source, 'cached-shell');
  assert.ok(tplFetched.headingCount >= 20);
  assert.ok(Array.isArray(tplFetched.outlineTree) && tplFetched.outlineTree.length > 0);

  const tplFetchedInit = parseToolJson(await registered.get('forge_workbench_template_fetch').execute({
    action: 'fetch',
    templateId: tplList.items[1].templateId,
  }));
  assert.equal(tplFetchedInit.ok, true);
  assert.equal(tplFetchedInit.source, 'cached-shell');
  assert.ok(tplFetchedInit.headingCount >= 12);

  const tplFetchedOnline = parseToolJson(await registered.get('forge_workbench_template_fetch').execute({
    action: 'fetch',
    templateId: 'business-req-v1.6',
    forceRefresh: true,
  }));
  assert.equal(tplFetchedOnline.ok, true);
  assert.equal(tplFetchedOnline.source, 'online');

  // 10b. forge_workbench_doc_render（一步母版套壳渲染 + 自动登记交付卡片）
  const renderDir = join(workspaceDir, 'render-out');
  mkdirSync(renderDir, { recursive: true });
  const renderOutPath = join(renderDir, 'rendered-initiation.docx');
  const renderedRes = parseToolJson(await registered.get('forge_workbench_doc_render').execute({
    docTitle: '端到端套壳渲染业务需求方案',
    templateId: 'business-req-initiation-v1.6',
    outputPath: renderOutPath,
    coverSubject: '企业协同服务立项方案',
    version: 'V1.0.0',
    author: '示例用户1',
    revisionSummary: '套壳渲染初稿',
    reqCode: 'REQ-MOCK-1009',
    sourceRefs: ['REQ-MOCK-1009'],
    sections: [
      { level: 1, heading: '1 需求概述' },
      { level: 2, heading: '1.1 背景', paragraphs: ['完成多轮封闭式需求澄清并拍板确认书。'] },
      {
        level: 2,
        heading: '功能范围',
        tables: [{
          caption: '1、核心平台',
          headerFill: '0070C0',
          headerColor: 'FFFFFF',
          headers: ['序号', '模块', '功能', '功能说明'],
          rows: [['1', '协同', '批量导数', '支持脱敏审计导出']],
        }],
      },
    ],
  }));
  assert.equal(renderedRes.ok, true);
  assert.equal(renderedRes.templateId, 'business-req-initiation-v1.6');
  assert.equal(renderedRes.docxPath, renderOutPath);
  assert.equal(existsSync(renderOutPath), true);
  assert.ok(renderedRes.tableCount >= 1);
  assert.match(renderedRes.delivery.deliveryId, /^dlv_[a-f0-9]{24}$/u);
  const deliveredBin = service.readDeliveryBinary(renderedRes.delivery.deliveryId);
  assert.ok(deliveredBin.buffer.length > 1000);

  // 10c. forge_workbench_doc_render 分段草稿累加（2 批 append + 1 批 render）端到端测试
  const chunkOutPath = join(renderDir, 'rendered-chunked.docx');
  const renderTool = registered.get('forge_workbench_doc_render');
  const app1 = parseToolJson(await renderTool.execute({
    stage: 'append',
    docTitle: '工具端到端分段渲染文档',
    templateId: 'business-req-v1.6',
    outputPath: chunkOutPath,
    coverSubject: '分段工具端到端测试',
    reqCode: 'REQ-MOCK-1009',
    sourceRefs: ['REQ-MOCK-1009'],
    sections: [{ level: 1, heading: '需求概述', paragraphs: ['第1批工具写入正文。'] }],
  }));
  assert.equal(app1.ok, true);
  assert.equal(app1.stage, 'append');
  assert.match(app1.draftId, /^dft_[a-f0-9]{16}$/u);

  const app2 = parseToolJson(await renderTool.execute({
    stage: 'append',
    draftId: app1.draftId,
    sourceRefs: ['《工具分段补充参考》'],
    sections: [{ level: 1, heading: '业务功能', paragraphs: ['第2批工具追加功能。'] }],
  }));
  assert.equal(app2.ok, true);
  assert.equal(app2.chunkIndex, 2);

  const finRes = parseToolJson(await renderTool.execute({
    stage: 'render',
    draftId: app1.draftId,
    autoDeliver: true,
    sections: [{ level: 1, heading: '非功能需求', paragraphs: ['第3批收尾成文。'] }],
  }));
  assert.equal(finRes.ok, true);
  assert.equal(finRes.stage, 'render');
  assert.equal(finRes.chunksMerged, 3);
  assert.equal(finRes.sectionCount, 3);
  assert.equal(existsSync(chunkOutPath), true);
  assert.match(finRes.delivery.deliveryId, /^dlv_[a-f0-9]{24}$/u);
  assert.ok(service.readDeliveryBinary(finRes.delivery.deliveryId).buffer.length > 1000);

  // 10. forge_workbench_doc_deliver（合法 .docx 交付 + 非法路径/扩展名拒绝 + 生产态白名单与受信任 exec 边界）
  const deliverDir = join(workspaceDir, 'deliver-out');
  mkdirSync(deliverDir, { recursive: true });
  const deliverDocPath = join(deliverDir, 'clarified-spec.docx');
  writeFileSync(
    deliverDocPath,
    buildMinimalDocxBuffer({
      title: '端到端交付需求说明书',
      headings: [{ level: 1, text: '需求概述' }, { level: 1, text: '业务流程' }],
      paragraphs: ['已确认生成交付产物。'],
    }),
  );

  const dlvOk = parseToolJson(await registered.get('forge_workbench_doc_deliver').execute({
    docTitle: '端到端交付需求说明书',
    templateName: '业务需求说明书（V1.6）',
    docxPath: deliverDocPath,
    reqCode: 'REQ-MOCK-1009',
    sourceRefs: ['REQ-MOCK-1009'],
  }));
  assert.equal(dlvOk.ok, true);
  assert.match(dlvOk.delivery.deliveryId, /^dlv_[a-f0-9]{24}$/u);
  assert.equal(dlvOk.delivery.sectionCount, 2);

  const dlvBad = parseToolJson(await registered.get('forge_workbench_doc_deliver').execute({
    docTitle: '端到端交付需求说明书',
    templateName: '业务需求说明书（V1.6）',
    docxPath: join(deliverDir, 'not-exist.txt'),
  }));
  assert.equal(dlvBad.ok, false);
  assert.equal(dlvBad.code, 'INVALID_DELIVERABLE');

  // 生产态白名单越界回归：白名单外合法 .docx 对 deliver / inspect / render 一律 fail-closed 拒绝
  const outsideDir = mkdtempSync(join(os.tmpdir(), 'wb-tools-outside-'));
  const customWsDir = mkdtempSync(join(os.tmpdir(), 'wb-tools-customws-'));
  t.after(() => {
    rmSync(outsideDir, { recursive: true, force: true });
    rmSync(customWsDir, { recursive: true, force: true });
  });
  const outsideDocx = join(outsideDir, 'host-secret.docx');
  writeFileSync(
    outsideDocx,
    buildMinimalDocxBuffer({
      title: '白名单外敏感文档',
      headings: [{ level: 1, text: '机密正文' }],
      paragraphs: ['不应该被读取或交付'],
    }),
  );

  const dlvOutside = parseToolJson(await registered.get('forge_workbench_doc_deliver').execute({
    docTitle: '越界交付应拒绝',
    templateName: 'V1.6',
    docxPath: outsideDocx,
  }));
  assert.equal(dlvOutside.ok, false);
  assert.equal(dlvOutside.code, 'INVALID_DELIVERABLE');

  const inspectOutside = parseToolJson(await registered.get('forge_workbench_doc_inspect').execute({
    filePath: outsideDocx,
  }));
  assert.equal(inspectOutside.ok, false);
  assert.equal(inspectOutside.code, 'BAD_REQUEST');

  const renderOutside = parseToolJson(await registered.get('forge_workbench_doc_render').execute({
    docTitle: '越界写出应拒绝',
    templateId: 'business-req-v1.6',
    outputPath: join(outsideDir, 'forbidden', 'out.docx'),
    sections: [{ level: 1, heading: '概述', paragraphs: ['正文章节'] }],
  }));
  assert.equal(renderOutside.ok, false);
  assert.equal(renderOutside.code, 'BAD_REQUEST');
  assert.equal(existsSync(join(outsideDir, 'forbidden')), false);

  // 受信任宿主 exec.cwd：支持会话跨工作区交付并记住 matchedRoot 供后续 HTTP 下载复核
  const customDocx = join(customWsDir, 'session-spec.docx');
  writeFileSync(
    customDocx,
    buildMinimalDocxBuffer({
      title: '跨工作区交付文档',
      headings: [{ level: 1, text: '目标章节' }],
      paragraphs: ['受信任工作区文档内容'],
    }),
  );
  const dlvTrusted = parseToolJson(await registered.get('forge_workbench_doc_deliver').execute({
    docTitle: '跨工作区交付文档',
    templateName: '业务需求说明书（V1.6）',
    docxPath: customDocx,
  }, { cwd: customWsDir }));
  assert.equal(dlvTrusted.ok, true);
  assert.ok(service.readDeliveryBinary(dlvTrusted.delivery.deliveryId).buffer.length > 500);
  // 即使通过了其他受信任工作区，无 exec 且在白名单外的路径依然被拒绝
  const dlvStillOutside = parseToolJson(await registered.get('forge_workbench_doc_deliver').execute({
    docTitle: '仍越界路径',
    templateName: 'V1.6',
    docxPath: outsideDocx,
  }, { cwd: customWsDir }));
  assert.equal(dlvStillOutside.ok, false);
  assert.equal(dlvStillOutside.code, 'INVALID_DELIVERABLE');

  // 错误收敛测试：读取不存在的需求不应抛错，返回脱敏 JSON
  const errOut = parseToolJson(await registered.get('forge_workbench_requirement_read').execute({
    requirementId: 'NOPE',
  }));
  assert.equal(errOut.ok, false);
  assert.equal(errOut.code, 'BAD_REQUEST');

  // 卸载应释放全部 11 个工具、Skill provider 与服务资源
  for (const d of disposers) d();
  assert.equal(registered.size, 0);
  assert.equal(registeredProviders.length, 0);
});

test('apply survives strict Cordis proxy throwing on uninjected properties and binds via ctx.inject', async (t) => {
  useIsolatedConfigPath(t);
  const baseUrl = await startMockServer(t);
  const injectCallbacks = [];
  const registeredTools = new Map();
  const registeredSkillProviders = [];
  let registeredRoute = null;
  const strictProxyTarget = {
    provide() {},
    effect() {},
    get() {
      return undefined;
    },
    inject(deps, cb) {
      injectCallbacks.push({ deps, cb });
      return () => {};
    },
  };
  const strictCtx = new Proxy(strictProxyTarget, {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && ['iam', 'connection', 'devops', 'gitee', 'webServer', 'tools', 'skills'].includes(prop)) {
        throw new Error(`cannot get property "${prop}" without inject`);
      }
      return Reflect.get(target, prop, receiver);
    },
  });

  const service = apply(strictCtx, {
    enabled: true,
    apiBaseUrl: baseUrl,
    authMode: 'iam',
    requestTimeoutMs: 5000,
  });

  assert.equal(registeredTools.size, 0);
  assert.equal(registeredSkillProviders.length, 0);
  assert.equal(registeredRoute, null);

  const injectDisposers = [];
  // 模拟 Cordis 异步就绪并触发 inject 回调
  for (const { deps, cb } of injectCallbacks) {
    if (deps.includes('iam')) {
      injectDisposers.push(cb({
        iam: {
          getSession: () => ({ signedIn: true, principal: { subject: '000001' } }),
          getAccessToken: async () => 'mock-dop-token',
        },
      }));
    } else if (deps.includes('connection')) {
      injectDisposers.push(cb({
        connection: {
          admit: () => ({ peer: { principal: { kind: 'owner' } } }),
        },
      }));
    } else if (deps.includes('tools')) {
      injectDisposers.push(cb({
        tools: {
          register(def) {
            registeredTools.set(def.name, def);
            return () => registeredTools.delete(def.name);
          },
        },
      }));
    } else if (deps.includes('skills')) {
      injectDisposers.push(cb({
        skills: {
          registerProvider(factory) {
            const p = factory();
            registeredSkillProviders.push(p);
            return () => {
              const idx = registeredSkillProviders.indexOf(p);
              if (idx >= 0) registeredSkillProviders.splice(idx, 1);
            };
          },
        },
      }));
    } else if (deps.includes('webServer')) {
      injectDisposers.push(cb({
        webServer: {
          register(route) {
            registeredRoute = route;
            return () => {
              registeredRoute = null;
            };
          },
        },
      }));
    }
  }

  assert.equal(registeredTools.size, 15);
  assert.equal(registeredSkillProviders.length, 1);
  const asyncListed = await registeredSkillProviders[0].list();
  assert.equal(asyncListed[0].name, 'dop-req-docgen');
  const asyncGot = await registeredSkillProviders[0].get('dop-req-docgen');
  assert.ok(asyncGot && typeof asyncGot.content === 'string' && asyncGot.content.length > 0);
  assert.ok(registeredRoute && registeredRoute.path === '/api/forge-devops-workbench');

  // 模拟调用注册的 HTTP route 确认通过凭据服务打通 /bootstrap
  let resStatus = 0;
  let resBody = '';
  await registeredRoute.handler(
    {
      method: 'GET',
      url: '/api/forge-devops-workbench/bootstrap',
      headers: { 'x-forge-workbench-request': '1' },
    },
    {
      setHeader() {},
      end(body) {
        resBody = body;
      },
      set statusCode(code) {
        resStatus = code;
      },
      get statusCode() {
        return resStatus;
      },
    },
  );
  assert.equal(resStatus, 200);
  const bootstrap = JSON.parse(resBody);
  assert.equal(bootstrap.ready, true);

  // 验证 output.render 不对 execute() 的 { content } 返回值二次 JSON 包裹
  const reqTool = registeredTools.get('forge_workbench_requirement_read');
  const execVal = await reqTool.execute({ requirementId: 'a6524d93122e4aab96022254da0c05cf' });
  const rendered = reqTool.output.render({}, execVal);
  assert.deepEqual(rendered, execVal.content);

  for (const d of injectDisposers) d?.();
  assert.equal(registeredTools.size, 0);
  assert.equal(registeredSkillProviders.length, 0);
  service.dispose();
});

test('forge_workbench_kb_search routes through EKB direct search with score filtering, architecture scope, and ..docx expand', async (t) => {
  useIsolatedConfigPath(t);
  const baseUrl = await startMockServer(t);

  const registered = new Map();
  const fakeCtx = {
    inject(deps, cb) {
      if (deps.includes('iam')) {
        return cb({
          iam: {
            getSession: () => ({ signedIn: true, principal: { subject: 'ekb-user' } }),
            getAccessToken: async () => 'mock-dop-token',
          },
        });
      }
      if (deps.includes('tools')) {
        return cb({
          tools: {
            register(def) {
              registered.set(def.name, def);
              return () => registered.delete(def.name);
            },
          },
        });
      }
      return () => {};
    },
    effect() {
      return () => {};
    },
  };

  // 0. 零 ekb 配置开箱直连 EKB（使用 DEFAULT_EKB_CONFIG + IAM subject 推导）
  const defaultService = apply(fakeCtx, {
    enabled: true,
    apiBaseUrl: baseUrl,
    authMode: 'iam',
    requestTimeoutMs: 5000,
  });
  const defaultKbTool = registered.get('forge_workbench_kb_search');
  const defaultReq = parseToolJson(await defaultKbTool.execute({
    query: '组织结算',
    scope: 'requirement',
    expandDocName: '示例企业_组织结算升级_业务需求说明书_V1.0..docx',
  }));
  assert.equal(defaultReq.ok, true);
  assert.equal(defaultReq.channel, 'ekb-direct');
  assert.equal(defaultReq.hitCount, 2);
  assert.ok(defaultReq.expandedDoc && defaultReq.expandedDoc.docId === 'ID-MOCK-2001');

  const defaultArch = parseToolJson(await defaultKbTool.execute({
    query: '接口规范',
    scope: 'architecture',
  }));
  assert.equal(defaultArch.ok, true);
  assert.equal(defaultArch.channel, 'ekb-direct');
  assert.equal(defaultArch.hitCount, 1);
  assert.ok(defaultArch.items[0].spaceTitle.includes('架构'));
  defaultService.dispose();

  const service = apply(fakeCtx, {
    enabled: true,
    apiBaseUrl: baseUrl,
    authMode: 'iam',
    requestTimeoutMs: 5000,
    ekb: {
      tenantId: '700000000000000100',
      appId: 'AIH-MOCK',
      userId: 'user-mock',
      requirementKbIds: ['700000000000000101'],
      architectureKbIds: ['700000000000000102'],
      ipPort: '127.0.0.1:80',
      minScore: 0.35,
    },
  });
  t.after(() => service.dispose());

  const kbTool = registered.get('forge_workbench_kb_search');
  // 1. EKB 需求库命中 + 过滤 0.0021 噪声 + sourceName 双点号 (..docx) 反查整篇
  const ekbReq = parseToolJson(await kbTool.execute({
    query: '组织结算',
    scope: 'requirement',
    expandDocName: '示例企业_组织结算升级_业务需求说明书_V1.0..docx',
  }));
  assert.equal(ekbReq.ok, true);
  assert.equal(ekbReq.channel, 'ekb-direct');
  assert.equal(ekbReq.hitCount, 2);
  assert.equal(ekbReq.filteredLowScoreCount, 1);
  assert.equal(ekbReq.items[0].pageId, '900719925474099311');
  assert.ok(ekbReq.expandedDoc && ekbReq.expandedDoc.docId === 'ID-MOCK-2001');

  // 2. scope=architecture 按架构知识库过滤并去除 0.0018 噪声
  const ekbArch = parseToolJson(await kbTool.execute({
    query: '接口规范',
    scope: 'architecture',
  }));
  assert.equal(ekbArch.ok, true);
  assert.equal(ekbArch.channel, 'ekb-direct');
  assert.equal(ekbArch.hitCount, 1);
  assert.equal(ekbArch.filteredLowScoreCount, 1);
  assert.ok(ekbArch.items[0].spaceTitle.includes('架构'));

  // 3. EKB NOMATCH 仅返 0.002 低分片段 -> 过滤后 hitCount=0
  const ekbLowOnly = parseToolJson(await kbTool.execute({
    query: 'NOMATCH_LOW_CHUNKS',
    scope: 'requirement',
  }));
  assert.equal(ekbLowOnly.ok, true);
  assert.equal(ekbLowOnly.channel, 'ekb-direct');
  assert.equal(ekbLowOnly.hitCount, 0);
  assert.equal(ekbLowOnly.filteredLowScoreCount, 1);

  // 4. 强制 mode=proxy 时走 /rdp/vpgatway/aiprovider/api/llm/search
  const proxyForced = parseToolJson(await kbTool.execute({
    query: '组织结算',
    mode: 'proxy',
  }));
  assert.equal(proxyForced.ok, true);
  assert.equal(proxyForced.channel, 'rdp-proxy');
});
