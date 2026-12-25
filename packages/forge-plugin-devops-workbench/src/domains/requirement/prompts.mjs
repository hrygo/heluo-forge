/**
 * 需求域工程提示词构造器（CORP-DSH-TOOLS-002 §5）。
 *
 * 覆盖一期 4 类需求/故事提示词：
 *   req.create.one_sentence / req.clarify.from_doc / req.card.clarify_and_split / story.card.design_and_prep
 */
import { Buffer } from 'node:buffer';
import { ERROR_CODES, WorkbenchError } from '../../shared/errors.mjs';
import {
  ASK_USER_QUESTION_GUIDE,
  formatPerson,
  MAX_CLARIFY_IDEA_CHARS,
  MAX_DOC_INJECT_BYTES,
  MAX_ONE_SENTENCE_CHARS,
  stripHtmlToText,
  truncateUtf8Bytes,
} from '../../shared/prompt-utils.mjs';

export const REQUIREMENT_PROMPT_ACTION_KEYS = Object.freeze([
  'req.clarify.start',
  'req.create.one_sentence',
  'req.clarify.from_doc',
  'req.card.clarify_and_split',
  'story.card.design_and_prep',
  'req.oa.propose',
]);

function buildClarifyStartPrompt(input) {
  const idea = String(input.idea ?? '').trim();
  if (idea.length > MAX_CLARIFY_IDEA_CHARS) {
    throw new WorkbenchError(
      ERROR_CODES.BAD_REQUEST,
      `业务诉求描述不能超过 ${MAX_CLARIFY_IDEA_CHARS} 个字符`,
    );
  }
  const rmpDocs = Array.isArray(input.rmpDocs) ? input.rmpDocs.filter((d) => d && typeof d === 'object') : [];
  const requirements = Array.isArray(input.requirements)
    ? input.requirements.filter((r) => r && typeof r === 'object')
    : [];
  const localFiles = Array.isArray(input.localFiles)
    ? input.localFiles
      .filter((f) => (typeof f === 'string' && f.trim() !== '') || (f && typeof f === 'object' && String(f.name ?? '').trim() !== ''))
      .slice(0, 10)
      .map((f) => {
        if (typeof f === 'string') return { name: f.trim(), size: null };
        const n = Number(f.size);
        return {
          name: String(f.name ?? '').trim(),
          size: Number.isFinite(n) && n >= 0 ? n : null,
        };
      })
    : [];

  if (idea === '' && rmpDocs.length === 0 && requirements.length === 0 && localFiles.length === 0) {
    throw new WorkbenchError(
      ERROR_CODES.BAD_REQUEST,
      '请至少填写业务诉求、选择平台参考资料，或拖入本地文件',
    );
  }

  const templateId = String(input.templateId ?? '').trim() || 'business-req-v1.6';
  const templateName = String(input.templateName ?? '').trim() || '（适用需求分析阶段）业务需求说明书V1.6';
  const ownerName = String(input.ownerName ?? '').trim() || '当前用户';

  const warnings = [];
  const cappedRmp = rmpDocs.slice(0, 10);
  if (rmpDocs.length > 10) warnings.push('单次提示词最多携带前 10 份 RDP 文档坐标，其余未写入');
  const cappedReqs = requirements.slice(0, 10);
  if (requirements.length > 10) warnings.push('单次提示词最多携带前 10 条 DOP 需求坐标，其余未写入');

  const refLines = [];
  for (const doc of cappedRmp) {
    const docId = String(doc.docId ?? doc.docid ?? doc.iid ?? '').trim();
    const docName = String(doc.docName ?? doc.docname ?? doc.name ?? '').trim() || docId || '未命名 RDP 文档';
    const docVer = String(doc.docVer ?? doc.docver ?? '').trim();
    const verLabel = docVer ? ` (版本 ${docVer})` : '';
    const idLabel = docId ? ` [docId: ${docId}]` : '';
    const secs = Array.isArray(doc.sections)
      ? doc.sections.map((s) => `${s?.scode ?? ''} ${s?.sname ?? ''}`.trim() || String(s?.iid ?? '')).filter(Boolean)
      : [];
    const secLabel = secs.length > 0 ? `；选定章节：${secs.slice(0, 8).join('、')}` : '';
    refLines.push(`- [RDP 文档] 《${docName}》${verLabel}${idLabel}${secLabel}`);
  }

  for (const req of cappedReqs) {
    const reqId = String(req.requirementId ?? req.id ?? '').trim();
    const reqNo = String(req.requirementNo ?? req.no ?? '').trim();
    const reqName = String(req.requirementName ?? req.name ?? '').trim();
    const titlePart = [reqNo, reqName].filter(Boolean).join(' ') || reqId || '未命名 DOP 需求';
    const idPart = reqId ? ` [requirementId: ${reqId}]` : '';
    const atts = Array.isArray(req.attachments) ? req.attachments.filter((a) => a && typeof a === 'object') : [];
    const attNames = atts
      .slice(0, 8)
      .map((a) => {
        const fid = String(a.attachmentId ?? a.id ?? '').trim();
        const fname = String(a.fileName ?? a.name ?? '').trim() || fid;
        return fid ? `${fname}(attachmentId:${fid})` : fname;
      })
      .filter(Boolean);
    const attPart = attNames.length > 0 ? `；关联附件：${attNames.join('、')}` : '';
    refLines.push(`- [DOP 需求] ${titlePart}${idPart}${attPart}`);
  }

  const localFileLines = localFiles.map((f) => {
    const kb = f.size !== null ? ` (${Math.max(1, Math.round(f.size / 1024))} KB)` : '';
    return `- [本地附件] ${f.name}${kb}`;
  });

  const rawRefText = refLines.join('\n');
  const cappedRefs = rawRefText
    ? truncateUtf8Bytes(rawRefText, MAX_DOC_INJECT_BYTES)
    : { text: '', truncated: false };
  if (cappedRefs.truncated) {
    warnings.push('参考资料坐标摘要超过 16 KiB 上限，已安全截断');
  }

  const isInitiation = templateId.includes('initiation') || templateName.includes('立项') || templateName.includes('业务需求方案');
  const stageHint = isInitiation
    ? '（项目立项阶段：侧重立项背景、建设目标、实施必要性、分系统总体范围、容灾/安全与业务/管理效益双表）'
    : '（需求分析阶段：侧重存量优化/新功能完整流程、规则要素、收费凭证核算、敏感数据评估与异常边界）';
  const staticSpecFile = isInitiation
    ? 'references/tpl-business-req-initiation-v1.6.md'
    : 'references/tpl-business-req-v1.6.md';

  const parts = [
    '[来源：DOP 工作台 · 需求澄清与编写]',
    `发起人（只读归属）：${ownerName}`,
    `目标文档模板：《${templateName}》（templateId: ${templateId}）${stageHint}`,
    `预解析模板规范：请直接读取 req-clarify 技能随附静态规范 \`${staticSpecFile}\`（已预置完整标题树、表头列与检查清单，无需调用工具再解析模板）。`,
    '',
    '请加载 `req-clarify` 技能，围绕我的诉求与上下文材料开展“并行拉取现状与静读规范 -> 多轮封闭澄清 -> 确认书拍板 -> 母版套壳成文并交付”高效闭环：',
    '1. 优先并行读取已勾选的平台参考资料与对话附件，按本地模板静态规范对齐骨架；',
    '   - 先做主题相关性筛选，仅当平台参考文档/需求与我的诉求主题明确相关时才读取正文章节与下载附件，无关材料严禁写入项目背景、正文与 sourceRefs（被排除材料仅在确认书对话提及，严禁把被排除的文档/附件名写入最终 Word；业务正文禁止抄写底层源码路径）；',
    '   - 解析本地或下载的 `.docx` / `.pdf` 文档时优先调用 `forge_workbench_doc_inspect` 抽取文字与内嵌图片（老旧 `.doc` 先调 `office_convert`）；若附带独立截图或文档解出内嵌图片且当前模型支持图像输入，请按需调 `read_image` 提取页面/流程要点；若当前模型不支持读图，先在首轮澄清明确说明「文档某节含图未识别，当前模型不支持图片识别，请切换支持图片的模型或直接补充核心元素」再继续（无需强求高保真）；',
    '2. 知识库检索（`forge_workbench_kb_search`）聚焦精准查询，最多 1~2 次，避免重复冗余检索；禁止向固定业务模板调用 `getTabContent`/`getOutlineTree`；',
    '3. 通过 `ask_user_question` 以高信息密度合并开展 2~3 轮封闭式澄清（每轮 3~5 题）并输出《需求理解确认书》拍板后，勿在思考中预写全文，按模板规范组装 `sections`（含 `diagrams`: `architecture` / `flowchart` / `wireframe`）调用 **`forge_workbench_doc_render`** 成文交付：完整长文档请拆为 2~3 批串行调用（前 1~2 批传 `stage: "append"` 获取 `draftId`，末批传同 `draftId` 与 `stage: "render"`、`autoDeliver: true` 合并生成 `.docx` 并发布交付卡片；短文档可单次直出）；',
    '4. 重要纪律：`forge_workbench_doc_render` 返回 `ok: true` 即已完成动态目录重建、书签绑定与母版样式封包，**严禁事后再调用 `office_convert`、`office_render`、`pwsh`、Word COM 或 LibreOffice 二次转图或拆包复查**，直接向用户简洁交付结果。',
    '',
    `【业务诉求】\n${idea || '（请结合所选平台参考资料与本对话附件进行梳理并澄清完善）'}`,
    '',
    `【已选平台参考资料坐标】\n${cappedRefs.text || '（无平台参考资料；本次以自由诉求及对话框附件为主）'}`,
  ];

  if (localFileLines.length > 0) {
    parts.push('', `【已附带本地文件（随本对话附件一并提交）】\n${localFileLines.join('\n')}`);
  }

  parts.push(
    '',
    '约束：一期保持平台只读，未经明确授权不得调用写接口修改需求管理平台或 DOP 单据。',
  );

  const prompt = parts.join('\n');
  const sourceCount = cappedRmp.length + cappedReqs.length;
  const summaryParts = [`模板《${templateName}》`];
  if (sourceCount > 0) summaryParts.push(`${sourceCount} 份平台资料`);
  if (localFiles.length > 0) summaryParts.push(`${localFiles.length} 个本地附件`);
  const titleHint = idea ? idea.slice(0, 18) : (localFiles[0]?.name || templateName).slice(0, 18);

  return {
    ok: true,
    prompt,
    meta: {
      promptKind: 'req.clarify.start',
      title: `需求澄清 · ${titleHint}`,
      sourceSummary: summaryParts.join(' + '),
      templateId,
      templateName,
      docCount: sourceCount,
      localFileCount: localFiles.length,
      byteLength: Buffer.byteLength(prompt, 'utf8'),
      charLength: prompt.length,
      truncated: cappedRefs.truncated,
      emptySections: [],
      warnings,
      deliveryNote: '请核对提示词与已附带本地附件，确认写入新会话后按需检查再手动发送。',
    },
  };
}

function buildOneSentencePrompt(input) {
  const idea = String(input.idea ?? '').trim();
  if (idea === '') {
    throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '请输入一句话业务想法');
  }
  if (idea.length > MAX_ONE_SENTENCE_CHARS) {
    throw new WorkbenchError(
      ERROR_CODES.BAD_REQUEST,
      `初步想法不能超过 ${MAX_ONE_SENTENCE_CHARS} 个字符`,
    );
  }
  const ownerName = String(input.ownerName ?? '').trim() || '当前用户';

  const prompt = [
    '[来源：DOP 工作台 · 一句话新建需求]',
    `发起人（只读归属）：${ownerName}`,
    '',
    '请引导我完成多轮业务需求澄清，并按企业标准需求规格模板整理结构化草案：',
    '1. 先聚焦核心业务目标、受众角色、涉及渠道与前后端系统边界（必要时可先用 forge_workbench_rmp_doc_search / forge_workbench_todo_summary 检索相近历史需求）；',
    '2. 业务规则、阈值、安全合规或异常处理口径缺失时，调用 ask_user_question 提供候选选项让我直接在对话框点选对齐；',
    '3. 待关键口径对齐后，输出包含背景、功能清单、异常兜底与合规检查点的需求文档草稿。',
    '',
    ASK_USER_QUESTION_GUIDE,
    '',
    `我的初步想法：${idea}`,
    '',
    '约束：未经我明确确认不得调用写接口向需求平台或 DOP 平台创建/覆盖单据。',
  ].join('\n');

  return {
    ok: true,
    prompt,
    meta: {
      promptKind: 'req.create.one_sentence',
      title: '一句话新建需求澄清',
      sourceSummary: '工作台快捷入口 · 一句话新建需求',
      docCount: 0,
      byteLength: Buffer.byteLength(prompt, 'utf8'),
      charLength: prompt.length,
      truncated: false,
      emptySections: [],
      warnings: [],
      deliveryNote: '请核对提示词内容后手动填入对话草稿箱或复制，系统不会自动发送。',
    },
  };
}

function buildFromDocPrompt(input) {
  const origin = input.source === 'local' ? 'local' : 'rmp';
  const docName = String(input.docName ?? input.fileName ?? '').trim();
  const docVer = String(input.docVer ?? '').trim();
  if (docName === '') {
    throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '缺少待澄清文档名称');
  }

  const sections = Array.isArray(input.sections) ? input.sections : [];
  const emptySections = [];
  const warnings = Array.isArray(input.warnings) ? [...input.warnings] : [];
  const blocks = [];

  if (origin === 'local') {
    const cleaned = stripHtmlToText(input.content ?? '');
    if (cleaned.text === '') {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '本地上传文档正文为空，无法构造澄清上下文');
    }
    blocks.push(cleaned.text);
  } else {
    if (sections.length === 0) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '请至少选择一个大纲章节或上传本地文档');
    }
    for (const sec of sections) {
      const label = [sec.scode, sec.sname].filter(Boolean).join(' ').trim() || String(sec.iid ?? '未命名章节');
      const cleaned = stripHtmlToText(sec.html ?? sec.text ?? '');
      if (cleaned.isEmptyPlaceholder || cleaned.text === '') {
        emptySections.push(label);
        continue;
      }
      blocks.push(`### ${label}\n${cleaned.text}`);
    }
  }

  const rawJoined = blocks.join('\n\n');
  const capped = truncateUtf8Bytes(rawJoined, MAX_DOC_INJECT_BYTES);
  const truncationNotice = capped.truncated
    ? `\n\n[注：文档正文超出 16 KiB 上限，已安全截断保留前 ${capped.byteLength} 字节；其余章节可在对话中按需继续读取]`
    : '';
  const emptyNotice = emptySections.length > 0
    ? `\n[注：以下所选 RDP 章节暂无正文内容（nodata）：${emptySections.join('、')}]`
    : '';

  if (emptySections.length > 0) {
    warnings.push(`已自动跳过 ${emptySections.length} 个无正文（nodata）章节`);
  }
  if (capped.truncated) {
    warnings.push('文档正文超过 16 KiB 注入上限，已截断保留核心前缀');
  }

  const verSuffix = docVer ? `（版本 ${docVer}）` : '';
  const bodySection = capped.text !== ''
    ? `【已注入文档上下文】\n${capped.text}${truncationNotice}${emptyNotice}`
    : `【已注入文档上下文】\n（所选节点均为无正文占位，请结合文档标题《${docName}》展开缺失检查）${emptyNotice}`;

  const prompt = [
    `[来源：DOP 工作台 · 已有文档澄清（${origin === 'local' ? '本地上传' : 'RDP'}）]`,
    `文档名称：《${docName}》${verSuffix}`,
    '',
    '请对照企业需求模板规范，针对下列已加载文档上下文开展缺口体检与多轮澄清（如需核对关联单据或补充章节正文，可按需调用 forge_workbench_rmp_outline_read / forge_workbench_rmp_section_read / forge_workbench_requirement_read）：',
    '1. 先输出简明结构化缺口体检清单（章节缺失、业务规则模糊、边界值缺失、异常兜底与安全/合规遗漏）；',
    '2. 针对体检发现的关键缺口，立即调用 ask_user_question 生成带推荐选项的选择卡片供我在对话框直接点选；',
    '3. 对齐完成后生成修订对照摘要。',
    '',
    ASK_USER_QUESTION_GUIDE,
    '',
    bodySection,
    '',
    '约束：未经我明确确认不得覆盖或写回需求管理平台原文档。',
  ].join('\n');

  return {
    ok: true,
    prompt,
    meta: {
      promptKind: 'req.clarify.from_doc',
      title: `文档澄清 · ${docName.slice(0, 24)}`,
      sourceSummary: `${origin === 'local' ? '本地文档' : 'RDP 文档'}《${docName}》${verSuffix}`,
      docCount: 1,
      byteLength: Buffer.byteLength(prompt, 'utf8'),
      charLength: prompt.length,
      truncated: capped.truncated,
      emptySections,
      warnings,
      deliveryNote: '确认将携带上述文档摘要进入对话草稿，绝不自动发送。',
    },
  };
}

function buildRequirementCardPrompt(input) {
  const req = input.requirement;
  if (!req || typeof req !== 'object') {
    throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '缺少需求详情对象');
  }
  const mode = input.mode === 'qa' ? 'qa' : 'split';
  const reqNo = String(req.no ?? req.requirementNo ?? req.id ?? '').trim() || '未知需求号';
  const reqName = String(req.name ?? req.requirementName ?? '').trim() || '未命名需求';
  const stageName = String(req.stage?.name ?? req.stage ?? '未知阶段');
  const stateName = String(req.state?.name ?? req.state ?? '未知状态');
  const managerText = formatPerson(req.manager ?? req.managerUser);
  const bizOwnerText = formatPerson(req.businessOwner ?? req.businessOwnerUser);

  // 从 77 字段中白名单提取业务核心字段，严禁注入冗余审批/系统全量
  const background = stripHtmlToText(req.backGround).text || '（无背景描述）';
  const description = stripHtmlToText(req.description).text || '（无详细描述）';
  const benefit = stripHtmlToText(req.reqBenefit).text;
  const reqDocs = Array.isArray(req.reqDocs)
    ? req.reqDocs.map((d) => String(d?.docName ?? d?.docname ?? d?.name ?? d?.code ?? '')).filter(Boolean)
    : [];

  const backgroundTrunc = truncateUtf8Bytes(background, 2048);
  const descriptionTrunc = truncateUtf8Bytes(description, 4096);
  const benefitTrunc = benefit ? truncateUtf8Bytes(benefit, 1024) : { text: '', truncated: false };
  const truncated = backgroundTrunc.truncated || descriptionTrunc.truncated || benefitTrunc.truncated;

  const contextLines = [
    `需求编号：${reqNo}`,
    `需求标题：${reqName}`,
    `阶段/状态：${stageName} / ${stateName}`,
    `需求经理：${managerText}｜业务负责人：${bizOwnerText}`,
    `计划上线日：${req.onlineDate ? String(req.onlineDate) : '--'}`,
    `业务背景：${backgroundTrunc.text}`,
    `需求描述：${descriptionTrunc.text}`,
  ];
  if (benefit) contextLines.push(`预期收益：${benefitTrunc.text}`);
  if (reqDocs.length > 0) contextLines.push(`关联文档目录：${reqDocs.join('、')}`);

  const taskInstruction = mode === 'qa'
    ? [
      `请基于需求 ${reqNo}（${reqName}）以上上下文开展定向问答梳理（如需进一步查看需求全貌或关联 RDP 文档正文，请调用 forge_workbench_requirement_read、forge_workbench_rmp_doc_search、forge_workbench_rmp_outline_read 与 forge_workbench_rmp_section_read）：`,
      '1. 提炼核心业务流程、渠道范围、参数阈值口径与异常边界；',
      '2. 若文档或字段存在缺口需我确认，调用 ask_user_question 列出选项供我在对话框点选，严禁编造缺失参数；',
      '3. 对齐后总结需核验的安全与合规要点。',
    ]
    : [
      `请围绕需求 ${reqNo}（${reqName}）协助澄清并拆解用户故事（先按需调用 forge_workbench_requirement_read 及关联 RDP 文档工具 forge_workbench_rmp_outline_read / forge_workbench_rmp_section_read 读取完整背景与章节内容）：`,
      '1. 对照背景、描述与文档中的规则/阈值/渠道/合规口径缺口，先通过 ask_user_question 弹出候选选项卡片让我直接在对话框点选对齐；',
      '2. 口径对齐后按企业用户故事颗粒度拆解任务清单，标注需要联动「安全」或「合规」评审的故事及理由；',
      '3. 输出可审阅的故事拆分预览表供我确认。',
    ];

  const prompt = [
    `[来源：DOP 工作台 · ${mode === 'qa' ? '需求定向上下文问答' : '需求澄清与拆分用户故事'}]`,
    ...contextLines,
    '',
    ...taskInstruction,
    '',
    ASK_USER_QUESTION_GUIDE,
    '',
    '约束：请优先通过只读工具读取真实上下文；未经我明确确认不得向 DOP 平台写入或覆盖故事。',
  ].join('\n');

  return {
    ok: true,
    prompt,
    meta: {
      promptKind: 'req.card.clarify_and_split',
      title: `${mode === 'qa' ? '需求问答' : '拆解故事'} · ${reqNo}`,
      sourceSummary: `需求 ${reqNo}（${reqName.slice(0, 24)}）`,
      docCount: reqDocs.length,
      byteLength: Buffer.byteLength(prompt, 'utf8'),
      charLength: prompt.length,
      truncated,
      emptySections: [],
      warnings: [],
      deliveryNote: `已携带需求 ${reqNo} 核心 77 字段白名单摘要，确认后写入草稿箱。`,
    },
  };
}

function extractChangeCodes(systemChanges) {
  if (!Array.isArray(systemChanges)) return [];
  return systemChanges
    .map((item) => {
      if (typeof item === 'string') return item.trim();
      if (item && typeof item === 'object') return String(item.code ?? item.changeCode ?? item.no ?? '').trim();
      return '';
    })
    .filter(Boolean);
}

function buildStoryCardPrompt(input) {
  const story = input.story;
  if (!story || typeof story !== 'object') {
    throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '缺少用户故事详情对象');
  }
  const code = String(story.code ?? story.id ?? '').trim() || '未知故事号';
  const summary = String(story.summary ?? '').trim() || '未命名用户故事';
  const parentReqNo = String(story.requirement?.no ?? '').trim() || '--';
  const parentReqName = String(story.requirement?.name ?? '').trim() || '';
  const assigneeText = formatPerson(story.assignee);
  const bizOwnerText = formatPerson(story.businessOwner);
  const stateName = String(story.state?.name ?? '未知状态');

  const desc = stripHtmlToText(story.description).text || '（无描述）';
  const ac = stripHtmlToText(story.storyAC ?? story.acceptanceCriteria).text;
  const changeCodes = extractChangeCodes(story.systemChanges);

  const sprintItems = Array.isArray(input.sprintIssue?.items) ? input.sprintIssue.items : [];
  const sprintEntry = sprintItems[0];
  const sprintLabel = sprintEntry?.sprint?.name
    ? String(sprintEntry.sprint.name)
    : '当前接口未返回迭代归属（请核实迭代列表）';
  const pointLabel = sprintEntry?.storyPoints != null
    ? String(sprintEntry.storyPoints)
    : (story.storyPoint != null ? String(story.storyPoint) : '未估算/null');

  const descTrunc = truncateUtf8Bytes(desc, 4096);
  const acTrunc = ac ? truncateUtf8Bytes(ac, 3072) : { text: '', truncated: false };
  const truncated = descTrunc.truncated || acTrunc.truncated;

  const lines = [
    '[来源：DOP 工作台 · 用户故事设计与 AC 准备]',
    `故事编号：${code}`,
    `故事标题：${summary}`,
    `所属需求：${parentReqNo}${parentReqName ? `（${parentReqName}）` : ''}`,
    `状态/计划上线：${stateName} / ${story.planOnlineDate ? String(story.planOnlineDate) : '--'}`,
    `迭代与故事点：${sprintLabel} / ${pointLabel}`,
    `经办人：${assigneeText}｜业务负责人：${bizOwnerText}`,
    `故事描述：${descTrunc.text}`,
    `现有验收准则（AC）：${ac ? acTrunc.text : '（缺失，待澄清补充）'}`,
    `关联系统变更单：${changeCodes.length > 0 ? changeCodes.join('、') : '（暂无关联系统变更单）'}`,
  ];

  const toolHints = Array.isArray(input.cliHints?.suggestions) ? input.cliHints.suggestions : [];
  if (toolHints.length > 0) {
    lines.push(`可用本地 CLI 串联：${toolHints.join('；')}`);
  }

  lines.push(
    '',
    '请基于上述用户故事上下文执行设计与验收准备（如需核对故事全量与关联父需求，可调用 forge_workbench_story_read 与 forge_workbench_requirement_read；存在变更单号时优先调用 forge_devops_change_context 补全变更级上下文）：',
    '1. 核查描述与 AC 是否存在边界条件、失败回滚、权限控制或审计留痕口径缺口，存在缺口时调用 ask_user_question 提供选项让我直接在对话框点选，严禁编造；',
    '2. 口径对齐后输出规范的 Given-When-Then 结构化 AC，以及关联系统/接口改造设计检查清单；',
    '3. 若存在关联系统变更单号，整合变更单维度受影响系统范围与独立验收要点。',
    '',
    ASK_USER_QUESTION_GUIDE,
    '',
    '约束：未经我明确确认不得回填覆盖 DOP 故事 AC 或修改系统变更状态。',
  );

  const prompt = lines.join('\n');
  return {
    ok: true,
    prompt,
    meta: {
      promptKind: 'story.card.design_and_prep',
      title: `故事澄清 · ${code}`,
      sourceSummary: `故事 ${code}（所属需求 ${parentReqNo}）`,
      docCount: changeCodes.length,
      byteLength: Buffer.byteLength(prompt, 'utf8'),
      charLength: prompt.length,
      truncated,
      emptySections: [],
      warnings: ac ? [] : ['当前用户故事缺少 AC，已提示引导优先补全'],
      deliveryNote: `已附带故事 ${code} 上下文与关联变更信息，确认后写入草稿箱。`,
    },
  };
}

function buildOaProposePrompt(input) {
  const rawDocs = Array.isArray(input.docs) ? input.docs.filter((d) => d && typeof d === 'object') : [];
  if (rawDocs.length === 0) {
    throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '请至少选择 1 份已发版需求文档以发起 OA审批');
  }

  const warnings = [];
  const cappedDocs = rawDocs.slice(0, 20);
  if (rawDocs.length > 20) {
    warnings.push('单次 OA审批 最多携带前 20 份需求文档，其余未写入');
  }

  const docLines = [];
  const cleanNames = [];
  for (const doc of cappedDocs) {
    const docId = String(doc.docId ?? doc.idoc_id ?? doc.docid ?? '').trim();
    if (!docId) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '所选需求文档缺少有效 docId');
    }
    const iid = String(doc.iid ?? '').trim();
    const code = String(doc.code ?? doc.scode ?? '').trim();
    const name = String(doc.name ?? doc.sname ?? doc.docName ?? '').trim() || docId;
    const ver = String(doc.lastPubVersion ?? doc.version ?? doc.sdoc_version ?? doc.ver ?? '').trim();
    const dept = String(doc.departmentName ?? doc.idepartmentid ?? '').trim();
    const docOwner = String(doc.ownerName ?? doc.inamerole ?? '').trim();
    const createdDate = String(doc.createdDate ?? doc.dcreatordate ?? '').trim();
    cleanNames.push(name);
    const metaParts = [
      ver ? `版本 ${ver}` : '',
      code ? `编号 ${code}` : '',
      dept ? `提出部门 ${dept}` : '',
      docOwner ? `负责人 ${docOwner}` : '',
      createdDate ? `创建日期 ${createdDate}` : '',
      `docId: ${docId}`,
      iid ? `iid: ${iid}` : '',
    ].filter(Boolean);
    docLines.push(`- 《${name}》（${metaParts.join('｜')}）`);
  }

  const ownerName = String(input.ownerName ?? '').trim() || '当前用户';
  const prompt = [
    '[来源：DOP 工作台 · OA审批]',
    `申请人（默认当前登录人）：${ownerName}`,
    `待关联需求文档（共 ${cappedDocs.length} 份）：`,
    ...docLines,
    '',
    '请基于上述需求文档的真实内容，为我生成面向**领导审批**的 OA 需求提出申请单：',
    '1. 先并行调用只读工具读取所选文档的大纲与核心正文章节（`forge_workbench_rmp_outline_read`、`forge_workbench_rmp_section_read`），必要时调用 `forge_workbench_oa_req_docs_list` 核对可提交状态与最新发版版本；无需调用 `ask_user_question` 发起需求澄清问卷，直接提炼正式审批文案即可。',
    '2. 紧扣文档实际业务内容，以**正式、精炼、直奔主题的公文汇报口吻**提炼以下 3 个 OA 申请必填字段（多文档场景请整合成统一业务主题，内容须忠于文档，不得编造未提及事项）：',
    '   - **需求名称**（`requirementName`）：10–25 字简洁正式的业务名称（如「企业客户重要通知主动提醒服务建设需求」）；严禁携带文档编号、版本号、`-test`、冒号前缀或括号说明。',
    '   - **需求背景及必要性分析**（`demandBackground`）：1–2 段简洁流畅的正式汇报段落（约 120–240 字），只阐明当前业务痛点/管理短板、建设必要性与预期业务价值。',
    '   - **需求概述**（`description`）：精炼正式的核心建设内容概述（约 150–300 字），用 2–4 条简明要点概括核心建设能力、业务覆盖范围与关键成效，让审批领导快速看懂“做什么、解决什么问题”。',
    '   - **写作红线（严禁违反）**：',
    '     * 严禁在正文中出现任何文档章节编号（如 `1.1`、`1.2`、`1.3`、`第 X 章`、`《xxx》某节`）；',
    '     * 严禁重复罗列文档编号、版本号、或“关联文档：xxx / 覆盖范围：xxx”等元信息（关联文档已在上方表格展示）；',
    '     * 严禁暴露内部编写或审稿过程（如“此节原文为空白章节”“空正文”“待澄清口径”“待专项确认”“本轮澄清结论”“通过 OA 流程固化需求基线”等自白话术）；若某章节为空直接忽略不提。',
    '3. 提炼完成后，**立即调用 `forge_workbench_oa_req_propose`** 并传入 `mode: "draft"`、`confirmed: false` 以及上述完整字段和 `docs` 列表（完整保留每份文档的 `docId`、`iid`、`code`、`name`、`version`、`departmentName`、`ownerName`、`createdDate`）。该草稿调用不会触发任何写接口，会在当前对话回复下方直接渲染可编辑的「OA 需求提出审批单」表单卡片；',
    '4. 用简短文字提示我：可以直接在下方表单卡片中核对或微调内容，确认无误后点击卡片上的 **「发送 OA 审批」** 按钮完成提交（如希望调整表述，也可直接在对话中告知）。',
    '',
    '强约束：未经我明确指示，严禁向 `forge_workbench_oa_req_propose` 传入 `confirmed: true` 或触发任何写接口；由我亲手点击卡片上的「发送 OA 审批」按钮完成最终提交。',
  ].join('\n');

  const titleHint = cleanNames.length > 1
    ? `${cleanNames[0].slice(0, 14)} 等 ${cleanNames.length} 份文档`
    : cleanNames[0].slice(0, 22);

  return {
    ok: true,
    prompt,
    meta: {
      promptKind: 'req.oa.propose',
      title: `OA审批 · ${titleHint}`,
      sourceSummary: `需求文档 OA审批（${cappedDocs.length} 份）`,
      docCount: cappedDocs.length,
      byteLength: Buffer.byteLength(prompt, 'utf8'),
      charLength: prompt.length,
      truncated: false,
      emptySections: [],
      warnings,
      deliveryNote: '已携带所选需求文档坐标写入对话草稿箱（未自动发送），发送后由小原读取正文并生成 OA 申请预览待您确认。',
    },
  };
}

/**
 * 需求域提示词统一入口。
 *
 * @param {object} spec
 */
export function buildRequirementPrompt(spec) {
  if (!spec || typeof spec !== 'object') {
    throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '提示词构造参数必须为对象');
  }
  const key = spec.actionKey;
  if (key === 'req.clarify.start') return buildClarifyStartPrompt(spec);
  if (key === 'req.create.one_sentence') return buildOneSentencePrompt(spec);
  if (key === 'req.clarify.from_doc') return buildFromDocPrompt(spec);
  if (key === 'req.card.clarify_and_split') return buildRequirementCardPrompt(spec);
  if (key === 'story.card.design_and_prep') return buildStoryCardPrompt(spec);
  if (key === 'req.oa.propose') return buildOaProposePrompt(spec);

  throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `需求域不支持的提示词动作键: ${String(key ?? '')}`);
}
