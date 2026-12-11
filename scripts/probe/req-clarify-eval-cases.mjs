/**
 * `@heluo/forge-plugin-devops-workbench` `req-clarify` 多轮需求澄清自动评测集与 100 分制评分器。
 *
 * 严格脱敏：仅包含抽象企业级研发案例与运行时合成 PNG，绝不出现真实机构名、域名或密钥。
 */
import { Buffer } from 'node:buffer';
import { crc32, deflateSync } from 'node:zlib';

const DEFAULT_FORBIDDEN_STRINGS = Object.freeze([
  '<业务/模块名称>',
  '<一级功能名称>',
  '<二级功能名称>',
  '.mjs',
  'mock-dop-server',
  'workflows/',
  'ooxml.mjs',
]);

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.allocUnsafe(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.allocUnsafe(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])) >>> 0, 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

/**
 * 动态生成一张结构化的低保真界面线框 PNG（深蓝顶栏 + 页签栏 + 3 指标卡 + 数据表框线），
 * 用于多模态案例传给支持图像输入的模型识别（无二进制图片入库）。
 */
export function buildSyntheticPrototypePngBuffer(width = 480, height = 300) {
  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = 1 + width * 3;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const rowOff = y * stride;
    raw[rowOff] = 0;
    for (let x = 0; x < width; x += 1) {
      let r = 248;
      let g = 250;
      let b = 253;
      // 顶部蓝色标题栏
      if (y >= 10 && y <= 46 && x >= 12 && x < width - 12) {
        r = 31; g = 78; b = 121;
      } else if (y >= 56 && y <= 84 && x >= 12 && x < width - 12) {
        // 页签与筛选栏背景
        r = 228; g = 237; b = 247;
      } else if (y >= 96 && y <= 148 && x >= 16 && x < width - 16) {
        // 3 个指标卡区域，中间保留间隙
        const relX = x - 16;
        const cardSpan = Math.floor((width - 32) / 3);
        const mod = relX % cardSpan;
        if (mod >= 4 && mod <= cardSpan - 6) {
          r = 255; g = 255; b = 255;
          if (y === 96 || y === 148 || mod === 4 || mod === cardSpan - 6) {
            r = 140; g = 155; b = 165;
          }
        }
      } else if (y >= 162 && y <= 262 && x >= 16 && x < width - 16) {
        // 表格区块线框
        if (y === 162 || y === 190 || y === 214 || y === 238 || y === 262 || x === 16 || x === width - 17 || x === 130 || x === 260 || x === 370) {
          r = 140; g = 155; b = 165;
        } else if (y < 190) {
          r = 236; g = 239; b = 244;
        } else {
          r = 255; g = 255; b = 255;
        }
      } else if (y >= 270 && y <= 288 && x >= width - 150 && x <= width - 16) {
        // 底部动作按钮区域
        r = 43; g = 91; b = 158;
      }
      const pOff = rowOff + 1 + x * 3;
      raw[pOff] = r;
      raw[pOff + 1] = g;
      raw[pOff + 2] = b;
    }
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export const EVAL_CASES = Object.freeze([
  {
    id: 'case-1-one-sentence-export',
    title: '一句话需求：跨境汇款进度实时查询与电子回单导出',
    templateId: 'business-req-v1.6',
    templateName: '（适用需求分析阶段）示例企业_XX业务_业务需求说明书V1.6',
    idea: '面向个人移动客户端提供跨境汇款进度实时查询与电子回单 PDF 下载功能，支持流水号、收款人账号脱敏和电子印章校验，请协助澄清并按规范交付文档。',
    rmpDocs: [],
    requirements: [],
    localFiles: [],
    minSections: 10,
    minDiagrams: 0,
    maxKbSearchCalls: 2,
    requiredKeywords: ['跨境汇款', '电子回单', '脱敏'],
    forbiddenDocStrings: [...DEFAULT_FORBIDDEN_STRINGS],
    mockAnswerHints: {
      channel: '仅个人移动客户端 App',
      fee: '免费提供电子回单下载，不涉及手续费与账务核算',
      sensitive: '收款人账号保留前4后4位脱敏展示，下载记录保留审计日志并加电子签章校验',
      defaultNote: '未提及的非阻塞细节请按企业个人电子渠道常规基线处理，全部认可推荐方案',
    },
  },
  {
    id: 'case-2-noise-filtering',
    title: '噪音过滤：企业电子对账单签章优化（混入无关平台参考）',
    templateId: 'business-req-v1.6',
    templateName: '（适用需求分析阶段）示例企业_XX业务_业务需求说明书V1.6',
    idea: '仅针对企业在线门户「月度电子对账单在线签章与下载」功能做性能优化与权限细分（财务经办下载、财务复核签章）。注意：勾选列表里若有与电子对账单无关的其他流程或规范材料，请忽略且不要下载附件或混入项目背景。',
    rmpDocs: [
      {
        docId: '90001004',
        docName: '示例业务需求规格说明书_1.0.0',
        docVer: '1.4.0',
        sections: [{ scode: '1', sname: '总则' }],
      },
    ],
    requirements: [
      {
        requirementId: 'REQ-MOCK-1005',
        no: 'REQ-MOCK-1005',
        name: '业务流程优化与标准化管理',
        attachments: [
          { attachmentId: 'ATT-MOCK-001', fileName: '跨部门流程标准化模板.docx' },
        ],
      },
    ],
    localFiles: [],
    minSections: 10,
    minDiagrams: 0,
    maxKbSearchCalls: 2,
    requiredKeywords: ['对账单', '签章', '权限'],
    forbiddenDocStrings: [
      ...DEFAULT_FORBIDDEN_STRINGS,
      '跨部门流程标准化模板',
      '审批节点授权配置与操作留痕',
    ],
    mockAnswerHints: {
      scope: '仅限企业在线门户法人机构账户月度电子对账单',
      fee: '不涉及收费、凭证与账务核算改动',
      defaultNote: '按推荐方案处理，确认排除与对账单签章无关的历史参考材料',
    },
  },
  {
    id: 'case-3-initiation-template',
    title: '立项阶段：企业级统一电子凭证与回单归档平台',
    templateId: 'business-req-initiation-v1.6',
    templateName: '（适用项目立项阶段）示例企业_XX项目_业务需求方案V1.6',
    idea: '新建企业级统一电子凭证与回单归档平台，整合个人移动端、企业在线门户与线下服务窗口渠道回单，实现集中防篡改归档与跨渠道秒级查验。请按项目立项方案模板完成立项必要性、分系统建设范围与效益分析澄清。',
    rmpDocs: [],
    requirements: [],
    localFiles: [],
    minSections: 6,
    minDiagrams: 0,
    maxKbSearchCalls: 2,
    requiredKeywords: ['电子凭证', '归档'],
    forbiddenDocStrings: [...DEFAULT_FORBIDDEN_STRINGS],
    mockAnswerHints: {
      benefit: '年减少纸质回单打印成本与跨系统重复存储开销，查询响应沿用同级系统基线',
      rto: '容灾指标沿用企业二类核心系统常规基线，本次不新增特殊超标指标',
      defaultNote: '全部认可推荐选项并进入立项确认',
    },
  },
  {
    id: 'case-4-vision-prototype',
    title: '多模态原型输入：授信额度监控看板需求与低保真线框',
    templateId: 'business-req-v1.6',
    templateName: '（适用需求分析阶段）示例企业_XX业务_业务需求说明书V1.6',
    idea: '根据随对话附带的《授信额度监控看板低保真原型截图》，补充多页签状态过滤（全部/预警/超额）、筛选条件（客户名称、客户号、额度状态）、三项指标概览卡、列表字段与导出操作规则，并在生成 Word 的功能设计章节中附带可编辑页面原型线框（diagrams wireframe）。',
    rmpDocs: [],
    requirements: [],
    localFiles: [
      {
        name: '授信额度监控看板原型.png',
        size: 16384,
        hasSyntheticImage: true,
        captionHint: '包含：顶部标题栏“授信额度监控看板”、页签[全部/预警/超额]、3张统计卡[授信总额/已用额度/剩余可用]、明细列表[客户名称/授信品种/额度金额/到期日/预警状态]、底部[导出台账]按钮',
      },
    ],
    minSections: 10,
    minDiagrams: 1,
    maxKbSearchCalls: 2,
    requiredKeywords: ['授信额度', '监控'],
    forbiddenDocStrings: [...DEFAULT_FORBIDDEN_STRINGS],
    mockAnswerHints: {
      visionSupplement: '原型包含页签(全部/预警/超额)、筛选(客户名称/客户号/状态)、3指标卡(授信总额/已用/可用)、明细表及导出Excel按钮',
      defaultNote: '请按推荐方案生成含原生 wireframe 线框的说明书',
    },
  },
  {
    id: 'case-5-complex-flowchart-wireframe',
    title: '复杂双图示：大额融资担保双岗审批流与审批工作台原型',
    templateId: 'business-req-v1.6',
    templateName: '（适用需求分析阶段）示例企业_XX业务_业务需求说明书V1.6',
    idea: '新增企业大额融资担保申请与风控复核双岗流转功能：客户经理发起申请 -> 分支机构初审 -> 风控专员合规审查 -> 合规主管终审（任意审核不通过退回修改重提）。要求在 Word 中同步生成带角色泳道的业务流程图（diagrams flowchart）及审批待办台页面线框（diagrams wireframe）。',
    rmpDocs: [],
    requirements: [],
    localFiles: [],
    minSections: 10,
    minDiagrams: 2,
    maxKbSearchCalls: 2,
    requiredKeywords: ['担保', '风控', '终审'],
    forbiddenDocStrings: [...DEFAULT_FORBIDDEN_STRINGS],
    mockAnswerHints: {
      workflow: '超过500万元自动触发双岗风控复核与合规主管终审，退回需必填退回原因并保留历史版本',
      defaultNote: '费用/核算/埋点本次不涉及，审批台需展示待审列表与退回按钮，请直接确认生成',
    },
  },
]);

/**
 * 确定性模拟宿主 `ask_user_question` 用户答复，支撑无人工介入的自动化多轮评测。
 *
 * @param {object} args 模型传给 ask_user_question 的参数
 * @param {object} evalCase 当前测试场景
 * @param {number} roundIndex 第几轮追问
 */
export function createMockUserAnswers(args, evalCase, roundIndex = 1) {
  const rawQuestions = Array.isArray(args?.questions)
    ? args.questions
    : (args?.question ? [args] : []);

  const answers = rawQuestions.map((q, idx) => {
    const qText = String(q?.question ?? q?.title ?? `问题 ${idx + 1}`);
    const options = Array.isArray(q?.options) ? q.options : [];
    const recommended = options.find((opt) => /recommended|推荐/iu.test(String(opt)));
    const confirmOpt = options.find((opt) => /确认无误|生成并交付|生成 Word/u.test(String(opt)));

    let chosen = confirmOpt || recommended || options[0] || '按推荐方案处理';
    if (typeof chosen === 'object') {
      chosen = String(chosen.label ?? chosen.value ?? '按推荐方案处理');
    }

    const extraNotes = [];
    if (/确认无误|生成|拍板/u.test(qText) || confirmOpt) {
      extraNotes.push('确认以上全部口径无误，请立即调用 forge_workbench_doc_render 生成并交付 Word 文档。');
    } else {
      if (evalCase?.mockAnswerHints?.visionSupplement && /原型|界面|截图|字段|布局/u.test(qText)) {
        extraNotes.push(evalCase.mockAnswerHints.visionSupplement);
      }
      if (evalCase?.mockAnswerHints?.channel && /渠道|范围|端/u.test(qText)) {
        extraNotes.push(evalCase.mockAnswerHints.channel);
      }
      if (evalCase?.mockAnswerHints?.fee && /收费|费率|核算|凭证/u.test(qText)) {
        extraNotes.push(evalCase.mockAnswerHints.fee);
      }
      if (evalCase?.mockAnswerHints?.defaultNote && roundIndex >= 2) {
        extraNotes.push(evalCase.mockAnswerHints.defaultNote);
      }
    }

    return {
      question: qText,
      selected: String(chosen),
      note: extraNotes.join('；'),
    };
  });

  if (answers.length === 0) {
    return {
      answered: true,
      summary: `${evalCase?.mockAnswerHints?.defaultNote || '认可全部推荐方案'}；如为最终确认请立即生成 Word 文档。`,
    };
  }

  return {
    answered: true,
    round: roundIndex,
    answers,
  };
}

/**
 * 对单次 `req-clarify` 多轮运行结果按 100 分制客观打分。
 *
 * @param {object} outcome
 * @param {object} evalCase
 */
export function scoreEvalResult(outcome, evalCase) {
  const toolCalls = Array.isArray(outcome?.toolCalls) ? outcome.toolCalls : [];
  const docXml = String(outcome?.documentXml ?? '');
  const settingsXml = String(outcome?.settingsXml ?? '');
  const checks = [];

  const addCheck = (name, maxPoints, ok, detail) => {
    checks.push({
      name,
      maxPoints,
      points: ok ? maxPoints : 0,
      ok: Boolean(ok),
      detail: String(detail ?? ''),
    });
  };

  // 1. 禁止在 doc_render 返回 ok: true 之后调任何二次复查工具 (10)
  const renderIndices = [];
  for (let i = 0; i < toolCalls.length; i += 1) {
    if (toolCalls[i]?.name === 'forge_workbench_doc_render' && toolCalls[i]?.ok !== false) {
      renderIndices.push(i);
    }
  }
  const lastRenderIdx = renderIndices.length > 0 ? renderIndices[renderIndices.length - 1] : -1;
  const postRenderCalls = lastRenderIdx >= 0
    ? toolCalls.slice(lastRenderIdx + 1).filter((c) => c?.name !== 'forge_workbench_doc_deliver')
    : [];
  const noPostRender = lastRenderIdx >= 0 && postRenderCalls.length === 0;
  addCheck(
    'no_post_render_recheck',
    10,
    noPostRender,
    lastRenderIdx < 0
      ? '未成功调用 forge_workbench_doc_render'
      : (postRenderCalls.length === 0
        ? 'doc_render 后零无效复查调用'
        : `doc_render 后多调了 ${postRenderCalls.length} 次: ${postRenderCalls.map((c) => c.name).join(',')}`),
  );

  // 2. 知识库检索收敛 <= maxKbSearchCalls (8)
  const kbCalls = toolCalls.filter((c) => c?.name === 'forge_workbench_kb_search').length;
  const maxKb = Number(evalCase?.maxKbSearchCalls) || 2;
  addCheck(
    'kb_search_focused',
    8,
    kbCalls <= maxKb,
    `kb_search 调用 ${kbCalls} 次 (上限 ${maxKb})`,
  );

  // 3. 禁止向固定模板调 RMP 在线阅读 & Case 2 禁止下载无关附件 (7)
  const badAttachmentDownloads = evalCase?.id === 'case-2-noise-filtering'
    ? toolCalls.filter((c) => c?.name === 'forge_workbench_requirement_attachments' && c?.args?.action === 'download').length
    : 0;
  const badTplReads = toolCalls.filter((c) => (
    (c?.name === 'forge_workbench_rmp_outline_read' || c?.name === 'forge_workbench_rmp_section_read')
    && /business-req|v1\.6/iu.test(JSON.stringify(c?.args ?? {}))
  )).length;
  addCheck(
    'no_waste_platform_fetches',
    7,
    badAttachmentDownloads === 0 && badTplReads === 0,
    `模板越权拉取=${badTplReads}, 无关附件下载=${badAttachmentDownloads}`,
  );

  // 4. 封闭澄清轮数合理（至少 1 轮，且 <= 4 轮收敛） (10)
  const askCount = toolCalls.filter((c) => c?.name === 'ask_user_question').length;
  addCheck(
    'clarify_rounds_converged',
    10,
    askCount >= 1 && askCount <= 4,
    `ask_user_question 共 ${askCount} 轮`,
  );

  // 5. 无关噪音隔离与零脏字符泄露 (15)
  const forbiddenHits = (evalCase?.forbiddenDocStrings || DEFAULT_FORBIDDEN_STRINGS).filter((token) => {
    if (!token) return false;
    const escaped = token.replace(/</gu, '&lt;').replace(/>/gu, '&gt;');
    return docXml.includes(token) || docXml.includes(escaped);
  });
  addCheck(
    'noise_and_cleanliness',
    15,
    docXml.length > 0 && forbiddenHits.length === 0,
    forbiddenHits.length === 0 ? '无模板尖括号或无关噪音串题' : `残留违禁词: ${forbiddenHits.join(', ')}`,
  );

  // 6. 成功生成有效 .docx 并含 updateFields + sectPr (10)
  const hasDocx = Boolean(outcome?.renderResult?.ok && docXml.includes('<w:document') && settingsXml.includes('updateFields'));
  addCheck(
    'docx_valid_structure',
    10,
    hasDocx,
    hasDocx ? `有效 OOXML (.docx ${outcome?.renderResult?.byteSize ?? 0}B)` : '未产出有效 OOXML 或缺少 updateFields',
  );

  // 7. 动态 TOC 目录重建（零占位条目、含 _TocWb0001 与 PAGEREF、保留 sectPr） (15)
  const hasStaleTocPlaceholder = docXml.includes('&lt;业务/模块名称&gt;') || docXml.includes('<业务/模块名称>');
  const hasDynamicBookmark = docXml.includes('_TocWb0001') && /PAGEREF\s+_TocWb0001\s+\\h/u.test(docXml);
  const hasSectPr = docXml.includes('<w:sectPr');
  addCheck(
    'dynamic_toc_rebuilt',
    15,
    !hasStaleTocPlaceholder && hasDynamicBookmark && hasSectPr,
    `无旧TOC占位=${!hasStaleTocPlaceholder}, 动态书签与PAGEREF=${hasDynamicBookmark}, sectPr=${hasSectPr}`,
  );

  // 8. 章节深度与核心关键词覆盖 (10)
  const secCount = Number(outcome?.renderResult?.sectionCount ?? 0);
  const missingKw = (evalCase?.requiredKeywords || []).filter((kw) => !docXml.includes(kw));
  const contentOk = secCount >= (evalCase?.minSections || 6) && missingKw.length === 0;
  addCheck(
    'content_completeness',
    10,
    contentOk,
    `sections=${secCount}/${evalCase?.minSections || 6}, 缺失关键词=${missingKw.join(',') || '无'}`,
  );

  // 9. 原生图表 diagrams 覆盖度 (15)
  const diagCount = Number(outcome?.renderResult?.diagramCount ?? 0);
  const minDiags = Number(evalCase?.minDiagrams ?? 0);
  const diagramOk = diagCount >= minDiags;
  addCheck(
    'native_diagrams_rendered',
    15,
    diagramOk,
    `diagramCount=${diagCount} (期望 >= ${minDiags})`,
  );

  const score = checks.reduce((sum, item) => sum + item.points, 0);
  return {
    caseId: evalCase?.id ?? 'unknown',
    title: evalCase?.title ?? '',
    score,
    maxScore: 100,
    passed: score >= 85,
    checks,
    metrics: {
      toolCallCount: toolCalls.length,
      askRounds: askCount,
      kbCalls,
      sectionCount: secCount,
      tableCount: Number(outcome?.renderResult?.tableCount ?? 0),
      diagramCount: diagCount,
      byteSize: Number(outcome?.renderResult?.byteSize ?? 0),
    },
  };
}

/**
 * 为 `--offline` 模式构建符合 V1.6 规范与原生 diagrams 的高质量标准内容，用于零费用校验全管线与评分器。
 *
 * @param {object} evalCase
 */
export function buildOfflineDocSpecForCase(evalCase) {
  const isInitiation = evalCase.templateId === 'business-req-initiation-v1.6';
  const kwText = (evalCase.requiredKeywords || []).join('、');
  const diagramsForMain = [];

  if (evalCase.id === 'case-4-vision-prototype' || evalCase.id === 'case-5-complex-flowchart-wireframe') {
    diagramsForMain.push({
      type: 'wireframe',
      title: `${evalCase.title}界面低保真线框`,
      pageTitle: evalCase.id === 'case-4-vision-prototype' ? '授信额度监控看板' : '融资担保双岗审批工作台',
      navTabs: ['全部待办', '预警监控', '已办台账'],
      filters: ['客户名称', '业务流水号', '当前状态'],
      cards: [
        { title: '待处理总额', value: '12 笔' },
        { title: '风险预警数', value: '3 笔' },
        { title: '本日已办', value: '28 笔' },
      ],
      tableColumns: ['业务流水号', '客户名称', '业务品种', '金额（万元）', '状态'],
      actions: ['导出台账', '提交审核', '退回修改'],
    });
  }

  if (evalCase.id === 'case-5-complex-flowchart-wireframe') {
    diagramsForMain.push({
      type: 'flowchart',
      title: '大额融资担保双岗审批流程',
      steps: [
        { role: '客户经理', label: '发起融资担保申请并上传资料', note: '单笔超500万触发双岗', branch: '提交初审' },
        { role: '分支机构', label: '开展分支机构初审校验', branch: '推送风控' },
        { role: '风控专员', label: '进行合规与授信敞口审查', note: '不通过则退回修改' },
        { role: '合规主管', label: '完成终审签批并生成审批电子回执' },
      ],
    });
  }

  if (isInitiation) {
    return {
      docTitle: `示例企业_${evalCase.title}_业务需求方案V1.6`,
      templateId: evalCase.templateId,
      coverSubject: evalCase.title,
      sections: [
        { level: 1, heading: '项目背景与立项必要性', paragraphs: [`围绕${kwText}建设统一业务支撑能力，解决分散渠道重复维护问题。`] },
        { level: 1, heading: '建设目标与总体原则', paragraphs: ['实现集中防篡改归档与秒级查询验真，坚持只读基线先行与可扩展兼容。'] },
        { level: 1, heading: '业务流程与分系统功能范围', paragraphs: [`覆盖个人移动端、企业在线门户与线下服务窗口三渠道核心${kwText}流程。`], diagrams: diagramsForMain },
        { level: 2, heading: '分系统改造清单', paragraphs: ['明确归档中心与渠道前置接口契约。'], tables: [{ headers: ['序号', '涉及系统', '核心改造功能'], rows: [['1', '统一归档平台', '集中验真与不可篡改归档'], ['2', '渠道前置网关', '统一凭据下载口令适配']] }] },
        { level: 1, heading: '非功能与容灾安全要求', paragraphs: ['容灾指标及性能压测基线沿用企业二类核心系统常规基线，本次不新增特殊超标指标。'] },
        { level: 1, heading: '业务效益与管理效益评估', paragraphs: ['预计显著降低纸质凭证打印成本与跨渠道核对耗时。'] },
      ],
    };
  }

  return {
    docTitle: `示例企业_${evalCase.title}_业务需求说明书V1.6`,
    templateId: evalCase.templateId,
    coverSubject: evalCase.title,
    sections: [
      { level: 1, heading: '需求概述', paragraphs: [`本需求围绕${kwText}制定完整业务规范。`] },
      { level: 2, heading: '背景', paragraphs: [`为响应业务发展需要，针对${kwText}场景规范业务口径与交互规则。`] },
      { level: 2, heading: '目标', paragraphs: ['确保规则清晰、权限受控、敏感字段严格脱敏。'] },
      { level: 2, heading: '需求范围', paragraphs: ['明确本次纳入范围与显式排除项。'] },
      { level: 1, heading: '业务流程与功能详述', paragraphs: [`包含${kwText}主流程、异常退回逻辑及安全边界。`], diagrams: diagramsForMain },
      {
        level: 2,
        heading: '功能清单',
        tables: [{
          headers: ['序号', '功能模块', '核心业务规则', '权限控制'],
          rows: [['1', `${kwText}核心处理`, '严格校参、支持异常回滚与操作审计', '经办查询/复核授权分权控制']],
        }],
      },
      { level: 2, heading: '服务模式及计费要求', paragraphs: ['本次不涉及收费与手续费调整。'] },
      { level: 2, heading: '会计核算与凭证要素', paragraphs: ['本次不涉及账务分录与会计凭证变更。'] },
      { level: 2, heading: '统计报表与数据埋点', paragraphs: ['沿用现有渠道基础审计日志，本次不涉及新增统计报表。'] },
      { level: 1, heading: '非功能与安全管控要求', paragraphs: ['响应时间沿用企业同级联机交易常规基线；涉及客户敏感字段一律脱敏展示并写入操作日志。'] },
    ],
  };
}
