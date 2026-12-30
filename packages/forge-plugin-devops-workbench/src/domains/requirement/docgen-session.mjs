/**
 * 业务需求文档工作区会话状态机、按章结构化块管理、候选修订预览、Host 受控图床与动态耗时估算引擎。
 *
 * 职责边界：
 *   1. 管理纯内存有界会话（最多 20 个，随插件 dispose 或配置切换自动清理含托管临时图片目录）；
 *   2. 维护 4 步渐进明晰流（define → analyze → outline → draft，向下兼容旧阶段别名），
 *      STEP 2（需求分析）/ STEP 3（构建大纲）/ STEP 4（生成初稿）共用统一按章结构化块（段落 + 表格 + 图片引用）；
 *   3. 支持单章「重新生成」候选预览（propose_revision → 复制/替换），不经用户确认绝不覆盖正文；
 *   4. 向主对话生成阶段推进、单章重新生成及 EGM 金鱼双关卡评审提示词，绝不自动发送消息，也绝不暴露外部写接口。
 */
import { Buffer } from 'node:buffer';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { extname, join, resolve } from 'node:path';
import { ERROR_CODES, WorkbenchError } from '../../shared/errors.mjs';

export const MAX_DOCGEN_SESSIONS = 20;
export const DEFAULT_CHAPTER_ESTIMATE_MS = 18 * 1000;
const MAX_ASSET_BYTES = 5 * 1024 * 1024;
const MAX_ASSETS_PER_SESSION = 30;
const MAX_SECTIONS_PER_SCOPE = 120;

export const DOCGEN_PHASES = Object.freeze([
  'define',
  'analyze',
  'outline',
  'draft',
]);

export const SECTION_SCOPES = Object.freeze([
  'analysis',
  'outline',
  'chapter',
]);

export const CHAPTER_POLISH_MODES = Object.freeze([
  'continue',
  'expand',
  'shorten',
  'polish',
  'proofread',
  'add_table',
  'custom',
  'egm_review',
  'egm_outline_review',
]);

const POLISH_MODE_LABELS = Object.freeze({
  continue: '继续写',
  expand: '扩写',
  shorten: '精简',
  polish: '润色',
  proofread: '纠错',
  add_table: '补充表格',
  custom: '重新生成',
  egm_review: '金鱼终审（EGM）',
  egm_outline_review: '金鱼审大纲（EGM）',
});

const POLISH_MODE_RULES = Object.freeze({
  continue: '基于原文上下文、写作风格与业务逻辑，在结尾继续扩展约 80% 篇幅，保持风格一致且不重复已有内容。',
  expand: '丰富业务细节、边界规则、表格要素与示例数据（篇幅增加约 50%-100%），保持原有章节结构与专业语气。',
  shorten: '保留核心业务规则与关键结论，剔除冗余表述，将篇幅精简至原文的 30%-50% 左右。',
  polish: '优化语言流畅度、逻辑衔接与企业专业术语，消除歧义，严格保持业务原意与事实口径不变。',
  proofread: '检查并修正错别字、语法错误、标点误用、口径前后矛盾与逻辑不通之处，做到最小改动。',
  add_table: '在保留正文核心规则的基础上，补充结构化业务规则表/字段要素表/异常处理表，以标准 tables 数组输出。',
});

const DEFAULT_ANALYSIS_SECTIONS = Object.freeze([
  {
    id: 'ana-1',
    level: 1,
    heading: '1 业务理解',
    paragraphs: ['待大模型结合核心主题与参考资料生成业务痛点、建设目标（量化口径）与定位说明。'],
    tables: [],
    images: [],
  },
  {
    id: 'ana-2',
    level: 1,
    heading: '2 业务范围',
    paragraphs: ['待明确适用渠道、面向客群、关键系统交互边界与覆盖业务环节。'],
    tables: [],
    images: [],
  },
  {
    id: 'ana-3',
    level: 1,
    heading: '3 业务流程',
    paragraphs: ['待梳理端到端业务流程节点、角色分工与关键异常分支。'],
    tables: [],
    images: [],
  },
]);

const DEFAULT_V16_OUTLINE = Object.freeze([
  {
    id: 'sec-1',
    level: 1,
    heading: '1 业务理解与背景目标',
    guidance: '编写说明：阐述业务痛点、建设目标（可量化指标）与产品定位。',
    tables: [
      {
        caption: '参考示例：建设目标量化指标',
        headers: ['目标指标', '目标值', '统计口径', '数据来源'],
        rows: [['', '', '', '']],
      },
    ],
  },
  {
    id: 'sec-2',
    level: 1,
    heading: '2 业务范围与涉及渠道',
    guidance: '编写说明：明确适用渠道、面向客群、关联系统与业务边界。',
    tables: [],
  },
  {
    id: 'sec-3',
    level: 1,
    heading: '3 业务流程与核心流转',
    guidance: '编写说明：端到端流程节点、角色分工与关键状态流转。',
    tables: [],
  },
  {
    id: 'sec-4',
    level: 1,
    heading: '4 核心功能需求',
    guidance: '编写说明：按功能点拆分业务描述、界面/操作要素、业务规则、异常处理与权限。',
    tables: [],
  },
  {
    id: 'sec-5',
    level: 1,
    heading: '5 报表与批量功能需求',
    guidance: '编写说明：涉及报表表样、查询口径或日终批处理规则（不涉及注明本次不涉及）。',
    tables: [],
  },
  {
    id: 'sec-6',
    level: 1,
    heading: '6 收费、凭证与核算规则',
    guidance: '编写说明：计费规则、凭证要素与账务核算场景（不涉及注明本次不涉及）。',
    tables: [
      {
        caption: '参考示例：核算场景',
        headers: ['序号', '交易场景', '交易场景细分', '备注说明'],
        rows: [['1', '', '', '']],
      },
    ],
  },
  {
    id: 'sec-7',
    level: 1,
    heading: '7 数据埋点与运营监控',
    guidance: '编写说明：埋点指标、触发事件与量化目标表。',
    tables: [],
  },
  {
    id: 'sec-8',
    level: 1,
    heading: '8 技术支撑与非功能需求',
    guidance: '编写说明：性能指标、安全合规、权限审计、可用性与兼容性。',
    tables: [],
  },
]);

function normalizeText(val, maxLen = 2000) {
  const s = String(val ?? '').replace(/\0/gu, '').trim();
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

const TITLE_PLACEHOLDER_RE = /^(?:XX|X{2,}|某某|业务\/?产品名称|项目名称|产品名称|核心目标|渠道名称|适用渠道|渠道|核心痛点|痛点|核心流程|受众|客群|目标客群|受众\/?客群|功能名称|系统名称|关键指标)$/iu;

/**
 * 从主题描述中提炼干净的默认文档标题，避免将「请作为资深业务产品经理…」模板前缀机械截断成标题。
 *
 * @param {string} themeSummary
 * @returns {string}
 */
export function deriveAutoDocTitle(themeSummary) {
  const raw = normalizeText(themeSummary, 1000);
  if (!raw) return '未命名业务需求说明书';

  // 1. 优先识别【...】或《...》中的真实业务名称（过滤通用骨架占位符）
  const bracketMatches = [...raw.matchAll(/[【《]([^】》\r\n]{2,32})[】》]/gu)];
  for (const m of bracketMatches) {
    const candidate = String(m[1] ?? '').trim().replace(/^针对|^围绕|^关于/u, '').trim();
    if (!candidate || TITLE_PLACEHOLDER_RE.test(candidate)) continue;
    if (/^(?:如|例如|示例|可选|待补充|背景|目标|核心痛点|适用渠道|核心流程|建设目标)/u.test(candidate)) continue;
    const clean = candidate.replace(/[\r\n\t]+/gu, ' ').slice(0, 24).trim();
    if (clean.length >= 2) {
      return /(?:需求说明书|需求方案)$/u.test(clean) ? clean : `${clean}_业务需求说明书`;
    }
  }

  // 2. 剥离常见角色设定/模板引导语前缀，提取第一句有效业务短语
  let stripped = raw
    .replace(/^请(?:你)?(?:作为|以|扮演)[^，。；;\r\n]{0,40}(?:[，。；;\r\n]+|\s+)/u, '')
    .replace(/^(?:请帮我|帮我|请|需要|现需|拟|计划)?(?:撰写|编写|起草|梳理|生成|设计|输出)?(?:一份|一个)?(?:针对|围绕|关于|为我)?/u, '')
    .replace(/^[【《\s:：,，-]+/u, '')
    .trim();

  const firstClause = stripped.split(/[。！？；;\r\n]/u)[0]?.trim() ?? '';
  const cleanClause = firstClause
    .replace(/[【】《》]/gu, '')
    .replace(/\s+/gu, ' ')
    .slice(0, 24)
    .trim();

  if (
    !cleanClause
    || cleanClause.length < 2
    || TITLE_PLACEHOLDER_RE.test(cleanClause)
    || /(?:业务\/?产品名称|项目名称|产品名称|XX|某某|请填写|核心痛点|目标客群)/iu.test(cleanClause)
    || /^(?:请作为|请你作为|资深业务产品经理|产品经理|针对以下|帮我整理)/u.test(cleanClause)
  ) {
    return '未命名业务需求说明书';
  }
  return /(?:需求说明书|需求方案)$/u.test(cleanClause) ? cleanClause : `${cleanClause}_业务需求说明书`;
}

function normalizeTemplateId(raw) {
  const clean = String(raw ?? '').trim();
  if (clean === 'business-req-initiation-v1.6') return 'business-req-initiation-v1.6';
  return 'business-req-v1.6';
}

function templateDisplayName(templateId) {
  return templateId === 'business-req-initiation-v1.6'
    ? '（适用项目立项阶段）业务需求方案V1.6'
    : '（适用需求分析阶段）业务需求说明书V1.6';
}

function normalizePhase(raw, fallback = 'define') {
  const clean = String(raw ?? '').trim();
  if (DOCGEN_PHASES.includes(clean)) return clean;
  // 向下兼容既有 4 阶段键名
  if (clean === 'clarify_outline') return 'outline';
  if (clean === 'draft_polish' || clean === 'deliver_land') return 'draft';
  return fallback;
}

function phaseToIndex(phase) {
  const idx = DOCGEN_PHASES.indexOf(phase);
  return idx >= 0 ? idx + 1 : 1;
}

function normalizeTables(rawTables) {
  if (!Array.isArray(rawTables)) return [];
  const out = [];
  for (const tbl of rawTables.slice(0, 20)) {
    if (!tbl || typeof tbl !== 'object') continue;
    const headers = Array.isArray(tbl.headers)
      ? tbl.headers.slice(0, 16).map((h) => normalizeText(h, 120))
      : [];
    const rows = Array.isArray(tbl.rows)
      ? tbl.rows.slice(0, 80).map((r) => (
        Array.isArray(r)
          ? r.slice(0, 16).map((c) => (typeof c === 'object' && c !== null && typeof c.text === 'string'
            ? normalizeText(c.text, 500)
            : normalizeText(c, 500)))
          : []
      ))
      : [];
    if (headers.length === 0 && rows.length === 0) continue;
    out.push({
      caption: normalizeText(tbl.caption ?? tbl.title ?? '', 160),
      headers,
      rows,
    });
  }
  return out;
}

function normalizeImages(rawImages) {
  if (!Array.isArray(rawImages)) return [];
  const out = [];
  const seen = new Set();
  for (const img of rawImages.slice(0, 16)) {
    if (!img || typeof img !== 'object') continue;
    const assetId = normalizeText(img.assetId, 64).replace(/[^A-Za-z0-9_-]/gu, '');
    if (!assetId || seen.has(assetId)) continue;
    seen.add(assetId);
    const rawWidthPct = String(img.widthPct ?? '').trim();
    const widthPct = /^(?:100|[1-9]\d?)%$/u.test(rawWidthPct) ? rawWidthPct : '';
    const rawScale = String(img.widthScale ?? '').trim();
    const widthScale = /^(?:30|50|100)%$/u.test(rawScale) ? rawScale : '';
    const rawDisplayW = Math.round(Number(img.displayWidthPx) || 0);
    const displayWidthPx = rawDisplayW >= 24 && rawDisplayW <= 4096 ? rawDisplayW : 0;
    out.push({
      assetId,
      caption: normalizeText(img.caption ?? '', 160),
      fileName: normalizeText(img.fileName ?? '', 120),
      mimeType: normalizeText(img.mimeType ?? 'image/png', 64),
      widthPx: Math.max(0, Number(img.widthPx) || 0),
      heightPx: Math.max(0, Number(img.heightPx) || 0),
      ...(displayWidthPx ? { displayWidthPx } : {}),
      ...(widthScale ? { widthScale } : {}),
      ...(widthPct ? { widthPct } : {}),
    });
  }
  return out;
}

function trimPreservingFullWidthIndent(raw) {
  const s = String(raw ?? '').replace(/\0/gu, '').replace(/\r\n/gu, '\n');
  if (!s.trim()) return '';
  return s
    .split('\n')
    .map((line) => {
      if (!line.trim()) return '';
      return line.replace(/^[ \t]+/u, '').replace(/[ \t\u3000]+$/u, '');
    })
    .filter((line) => line.length > 0)
    .join('\n');
}

function ensureDefaultChineseIndent(text) {
  const clean = trimPreservingFullWidthIndent(text);
  if (!clean) return '';
  return clean
    .split('\n')
    .map((line) => {
      if (!line.trim()) return '';
      if (/^\u3000/u.test(line)) return line;
      if (/^(?:[-*•·]|(?:\d+[.、)）])|\*\*[^*\n]+\*\*$)/u.test(line)) return line;
      return `\u3000\u3000${line}`;
    })
    .filter(Boolean)
    .join('\n');
}

function normalizeParagraphs(inputParagraphs, inputContent, fallback = [], { applyDefaultIndent = false } = {}) {
  const fmt = (raw) => (applyDefaultIndent ? ensureDefaultChineseIndent(raw) : trimPreservingFullWidthIndent(raw));
  if (Array.isArray(inputParagraphs)) {
    return inputParagraphs
      .slice(0, 120)
      .map(fmt)
      .filter(Boolean);
  }
  if (typeof inputContent === 'string') {
    return inputContent
      .replace(/\0/gu, '')
      .split(/\r?\n\r?\n+/u)
      .map(fmt)
      .filter(Boolean);
  }
  return Array.isArray(fallback) ? [...fallback] : [];
}

function normalizeBlocks(rawBlocks, { applyDefaultIndent = false } = {}) {
  if (!Array.isArray(rawBlocks)) return [];
  const out = [];
  const seenAssets = new Set();
  for (const blk of rawBlocks.slice(0, 160)) {
    if (!blk || typeof blk !== 'object') continue;
    const type = String(blk.type ?? '').trim();
    if (type === 'paragraph') {
      const rawText = String(blk.text ?? blk.content ?? '');
      const text = applyDefaultIndent
        ? ensureDefaultChineseIndent(rawText)
        : trimPreservingFullWidthIndent(rawText);
      if (!text) continue;
      out.push({ type: 'paragraph', text: text.slice(0, 8000) });
      continue;
    }
    if (type === 'table') {
      const normalized = normalizeTables([blk]);
      if (normalized.length > 0) {
        out.push({ type: 'table', ...normalized[0] });
      }
      continue;
    }
    if (type === 'image') {
      const normalized = normalizeImages([blk]);
      if (normalized.length > 0 && !seenAssets.has(normalized[0].assetId)) {
        seenAssets.add(normalized[0].assetId);
        out.push({ type: 'image', ...normalized[0] });
      }
    }
  }
  return out;
}

function buildBlocksFromFields({ paragraphs = [], tables = [], images = [] } = {}) {
  const out = [];
  for (const p of Array.isArray(paragraphs) ? paragraphs : []) {
    const text = trimPreservingFullWidthIndent(p);
    if (text) out.push({ type: 'paragraph', text });
  }
  for (const t of Array.isArray(tables) ? tables : []) {
    if (t && typeof t === 'object') out.push({ type: 'table', ...t });
  }
  for (const img of Array.isArray(images) ? images : []) {
    if (img && typeof img === 'object' && img.assetId) out.push({ type: 'image', ...img });
  }
  return out;
}

function deriveFieldsFromBlocks(blocks) {
  const paragraphs = [];
  const tables = [];
  const images = [];
  for (const blk of Array.isArray(blocks) ? blocks : []) {
    if (!blk || typeof blk !== 'object') continue;
    if (blk.type === 'paragraph' && blk.text) {
      paragraphs.push(blk.text);
    } else if (blk.type === 'table') {
      tables.push({
        caption: blk.caption || '',
        headers: Array.isArray(blk.headers) ? [...blk.headers] : [],
        rows: Array.isArray(blk.rows) ? blk.rows.map((r) => (Array.isArray(r) ? [...r] : [])) : [],
      });
    } else if (blk.type === 'image' && blk.assetId) {
      images.push({
        assetId: blk.assetId,
        caption: blk.caption || '',
        fileName: blk.fileName || '',
        mimeType: blk.mimeType || 'image/png',
        widthPx: Number(blk.widthPx) || 0,
        heightPx: Number(blk.heightPx) || 0,
        ...(blk.displayWidthPx ? { displayWidthPx: Number(blk.displayWidthPx) } : {}),
        ...(blk.widthScale ? { widthScale: blk.widthScale } : {}),
        ...(blk.widthPct ? { widthPct: blk.widthPct } : {}),
      });
    }
  }
  return { paragraphs, tables, images };
}

function resolveSectionContentFields(input, prev = null, { fallbackGuidance = '', applyDefaultIndent = false } = {}) {
  if (Array.isArray(input?.blocks)) {
    const blocks = normalizeBlocks(input.blocks, { applyDefaultIndent });
    const derived = deriveFieldsFromBlocks(blocks);
    return { blocks, ...derived };
  }
  const hasExplicitFields = input?.paragraphs !== undefined
    || input?.content !== undefined
    || input?.tables !== undefined
    || input?.images !== undefined
    || input?.guidance !== undefined;
  if (!hasExplicitFields && prev && Array.isArray(prev.blocks) && prev.blocks.length > 0) {
    const blocks = normalizeBlocks(prev.blocks);
    return { blocks, ...deriveFieldsFromBlocks(blocks) };
  }
  const paragraphs = normalizeParagraphs(
    input?.paragraphs,
    input?.content ?? (input?.guidance !== undefined ? input.guidance : undefined),
    prev?.paragraphs ?? (fallbackGuidance ? [fallbackGuidance] : []),
    { applyDefaultIndent },
  );
  const tables = input?.tables !== undefined ? normalizeTables(input.tables) : (prev?.tables ?? []);
  const images = input?.images !== undefined ? normalizeImages(input.images) : (prev?.images ?? []);
  return {
    paragraphs,
    tables,
    images,
    blocks: buildBlocksFromFields({ paragraphs, tables, images }),
  };
}

function cloneBlocks(blocks) {
  if (!Array.isArray(blocks)) return [];
  return blocks.map((b) => {
    if (!b || typeof b !== 'object') return b;
    if (b.type === 'table') {
      return {
        type: 'table',
        caption: b.caption || '',
        headers: Array.isArray(b.headers) ? [...b.headers] : [],
        rows: Array.isArray(b.rows) ? b.rows.map((r) => (Array.isArray(r) ? [...r] : [])) : [],
      };
    }
    return { ...b };
  });
}

function parseOutlineNumberTuple(heading) {
  const m = /^\s*(\d+(?:\.\d+)*)(?:\s+|、|\.(?=\s|$))/u.exec(String(heading ?? ''));
  if (!m) return null;
  const parts = m[1].split('.').map((seg) => Number.parseInt(seg, 10));
  if (parts.length === 0 || parts.some((n) => !Number.isInteger(n) || n < 0)) return null;
  return parts;
}

function compareOutlineNumberTuples(a, b) {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}

/**
 * 按章节数字序号（如 4.5.2.1 应紧插在 4.5.2 之后、4.6 之前）将大模型分批后补的节点归位插入，
 * 避免后补 H4 子节被追加到整篇大纲末尾（例如 8.5 之后）。无数字序号的节点保持末尾追加。
 */
function insertOutlineNodeInOrder(outline, node) {
  const targetTuple = parseOutlineNumberTuple(node?.heading);
  if (!targetTuple) {
    outline.push(node);
    return;
  }
  let insertAt = -1;
  for (let i = 0; i < outline.length; i += 1) {
    const curTuple = parseOutlineNumberTuple(outline[i]?.heading);
    if (!curTuple) continue;
    if (compareOutlineNumberTuples(curTuple, targetTuple) > 0) {
      insertAt = i;
      break;
    }
  }
  if (insertAt >= 0) {
    outline.splice(insertAt, 0, node);
  } else {
    outline.push(node);
  }
}

function countSectionWords(section) {
  if (!section || typeof section !== 'object') return 0;
  let total = String(section.heading ?? '').length;
  if (Array.isArray(section.paragraphs)) {
    for (const p of section.paragraphs) total += String(p ?? '').length;
  } else if (typeof section.guidance === 'string') {
    total += section.guidance.length;
  }
  if (Array.isArray(section.tables)) {
    for (const t of section.tables) {
      if (Array.isArray(t?.headers)) total += t.headers.join('').length;
      if (Array.isArray(t?.rows)) {
        for (const row of t.rows) {
          if (Array.isArray(row)) total += row.map((c) => String(c ?? '')).join('').length;
        }
      }
    }
  }
  return total;
}

function normalizeOutlineNodes(rawNodes) {
  if (!Array.isArray(rawNodes)) return [];
  const out = [];
  const seen = new Set();
  for (let i = 0; i < Math.min(rawNodes.length, MAX_SECTIONS_PER_SCOPE); i += 1) {
    const raw = rawNodes[i];
    if (!raw || typeof raw !== 'object') continue;
    const heading = normalizeText(raw.heading ?? raw.title, 200);
    if (!heading) continue;
    let id = normalizeText(raw.id, 64).replace(/[^A-Za-z0-9_-]/gu, '');
    if (!id || seen.has(id)) {
      id = `sec-${i + 1}-${randomBytes(3).toString('hex')}`;
    }
    seen.add(id);
    const levelRaw = Number(raw.level);
    const level = Number.isInteger(levelRaw) && levelRaw >= 1 && levelRaw <= 5 ? levelRaw : 1;
    const rawGuidance = normalizeText(raw.guidance ?? raw.summary ?? '', 4000);
    const content = resolveSectionContentFields(raw, null, { fallbackGuidance: rawGuidance });
    const guidance = rawGuidance || content.paragraphs.join('\n\n').slice(0, 4000);
    out.push({
      id,
      level,
      heading,
      guidance,
      paragraphs: content.paragraphs,
      tables: content.tables,
      images: content.images,
      blocks: content.blocks,
      status: ['pending', 'generating', 'done', 'revised'].includes(raw.status) ? raw.status : 'pending',
    });
  }
  return out;
}

function normalizeAnalysisSections(rawSections) {
  if (!Array.isArray(rawSections)) return [];
  const out = [];
  const seen = new Set();
  for (let i = 0; i < Math.min(rawSections.length, MAX_SECTIONS_PER_SCOPE); i += 1) {
    const raw = rawSections[i];
    if (!raw || typeof raw !== 'object') continue;
    const heading = normalizeText(raw.heading ?? raw.title, 200);
    if (!heading) continue;
    let id = normalizeText(raw.id, 64).replace(/[^A-Za-z0-9_-]/gu, '');
    if (!id || seen.has(id)) {
      id = `ana-${i + 1}-${randomBytes(3).toString('hex')}`;
    }
    seen.add(id);
    const levelRaw = Number(raw.level);
    const level = Number.isInteger(levelRaw) && levelRaw >= 1 && levelRaw <= 5 ? levelRaw : 1;
    const content = resolveSectionContentFields(raw, null, { applyDefaultIndent: true });
    const sec = {
      id,
      level,
      heading,
      paragraphs: content.paragraphs,
      tables: content.tables,
      images: content.images,
      blocks: content.blocks,
      wordCount: 0,
      revisionCount: Number(raw.revisionCount) || 0,
      updatedAtMs: Number(raw.updatedAtMs) || 0,
    };
    sec.wordCount = countSectionWords(sec);
    out.push(sec);
  }
  return out;
}

/**
 * 校验图片二进制魔数并解析像素尺寸（零第三方依赖）。
 *
 * @param {Buffer} buf
 */
export function inspectImageBinary(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 16) {
    throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '上传图片为空或文件头损坏');
  }
  if (buf.length > MAX_ASSET_BYTES) {
    throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `单张图片不能超过 ${Math.round(MAX_ASSET_BYTES / (1024 * 1024))} MB`);
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A + IHDR (bytes 16..24)
  if (
    buf.length >= 24
    && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47
    && buf[4] === 0x0D && buf[5] === 0x0A && buf[6] === 0x1A && buf[7] === 0x0A
  ) {
    const widthPx = buf.readUInt32BE(16);
    const heightPx = buf.readUInt32BE(20);
    return { mimeType: 'image/png', ext: 'png', widthPx: widthPx || 800, heightPx: heightPx || 450 };
  }

  // JPEG: FF D8 FF
  if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) {
    let widthPx = 800;
    let heightPx = 450;
    let offset = 2;
    while (offset + 9 < buf.length) {
      if (buf[offset] !== 0xFF) {
        offset += 1;
        continue;
      }
      const marker = buf[offset + 1];
      if (marker === 0xD8 || marker === 0xD9) {
        offset += 2;
        continue;
      }
      const segLen = buf.readUInt16BE(offset + 2);
      if (segLen < 2 || offset + 2 + segLen > buf.length) break;
      if (marker === 0xC0 || marker === 0xC1 || marker === 0xC2) {
        heightPx = buf.readUInt16BE(offset + 5) || heightPx;
        widthPx = buf.readUInt16BE(offset + 7) || widthPx;
        break;
      }
      offset += 2 + segLen;
    }
    return { mimeType: 'image/jpeg', ext: 'jpg', widthPx, heightPx };
  }

  // WebP: RIFF....WEBP
  if (
    buf.length >= 16
    && buf.subarray(0, 4).toString('ascii') === 'RIFF'
    && buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { mimeType: 'image/webp', ext: 'webp', widthPx: 800, heightPx: 450 };
  }

  throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '仅支持 PNG、JPEG 或 WebP 格式图片（魔数校验未通过）');
}

function formatSectionPlainText(sec) {
  const parts = [];
  if (Array.isArray(sec?.blocks) && sec.blocks.length > 0) {
    for (const blk of sec.blocks) {
      if (!blk || typeof blk !== 'object') continue;
      if (blk.type === 'paragraph' && blk.text) {
        parts.push(blk.text);
      } else if (blk.type === 'table') {
        if (blk.caption) parts.push(blk.caption);
        if (Array.isArray(blk.headers) && blk.headers.length > 0) {
          parts.push(`| ${blk.headers.join(' | ')} |`);
          parts.push(`| ${blk.headers.map(() => '---').join(' | ')} |`);
        }
        if (Array.isArray(blk.rows)) {
          for (const r of blk.rows) {
            if (Array.isArray(r)) parts.push(`| ${r.join(' | ')} |`);
          }
        }
      } else if (blk.type === 'image') {
        const rawCap = String(blk.caption ?? '').trim();
        const cap = rawCap && !/^image\.(?:png|jpe?g|gif|webp)$/iu.test(rawCap) ? rawCap : '文档配图';
        parts.push(`[插图 assetId="${blk.assetId}" caption="${cap}"（工作台内存资产，非本地磁盘文件，透传 assetId 即可）]`);
      }
    }
    return parts.join('\n\n');
  }
  if (Array.isArray(sec?.paragraphs) && sec.paragraphs.length > 0) {
    parts.push(...sec.paragraphs);
  }
  if (Array.isArray(sec?.tables)) {
    for (const tbl of sec.tables) {
      if (tbl?.caption) parts.push(tbl.caption);
      if (Array.isArray(tbl?.headers) && tbl.headers.length > 0) {
        parts.push(`| ${tbl.headers.join(' | ')} |`);
        parts.push(`| ${tbl.headers.map(() => '---').join(' | ')} |`);
      }
      if (Array.isArray(tbl?.rows)) {
        for (const r of tbl.rows) {
          if (Array.isArray(r)) parts.push(`| ${r.join(' | ')} |`);
        }
      }
    }
  }
  if (Array.isArray(sec?.images)) {
    for (const img of sec.images) {
      if (img?.assetId) {
        const rawCap = String(img.caption ?? '').trim();
        const cap = rawCap && !/^image\.(?:png|jpe?g|gif|webp)$/iu.test(rawCap) ? rawCap : '文档配图';
        parts.push(`[插图 assetId="${img.assetId}" caption="${cap}"（工作台内存资产，非本地磁盘文件，透传 assetId 即可）]`);
      }
    }
  }
  return parts.join('\n\n');
}

function isDoneSignal(input, stepLabel = '') {
  if (input?.done === true || input?.completed === true) return true;
  if (String(input?.activityState ?? '').trim() === 'idle') return true;
  const lbl = String(stepLabel || input?.stepLabel || '');
  return /(?:已完成|全部完成|全部同步|请审阅|可点击|轮到你|已就绪)/u.test(lbl);
}

function isContainerOutlineNode(outline, idx) {
  if (!Array.isArray(outline) || idx < 0 || idx >= outline.length - 1) return false;
  const curLevel = Math.max(1, Number(outline[idx]?.level) || 1);
  const nextLevel = Math.max(1, Number(outline[idx + 1]?.level) || 1);
  return nextLevel > curLevel;
}

function isOutlineNodeCompleted(outline, idx, chaptersMap) {
  const node = outline[idx];
  if (!node) return false;
  if (chaptersMap.has(node.id)) return true;
  if (!isContainerOutlineNode(outline, idx)) return false;
  const curLevel = Math.max(1, Number(node.level) || 1);
  let hasLeaf = false;
  for (let j = idx + 1; j < outline.length; j += 1) {
    const lvl = Math.max(1, Number(outline[j]?.level) || 1);
    if (lvl <= curLevel) break;
    if (!isContainerOutlineNode(outline, j)) {
      hasLeaf = true;
      if (!chaptersMap.has(outline[j].id)) return false;
    }
  }
  return hasLeaf;
}

function computeProgress(session, nowMs) {
  const totalChapters = session.outline.length;
  const doneCount = session.outline.filter((_, i) => isOutlineNodeCompleted(session.outline, i, session.chapters)).length;
  const isAwaitingSend = session.activityState === 'awaiting_send';
  const isIdle = session.activityState === 'idle';
  const elapsedMs = (!isAwaitingSend && session.runStartedAtMs > 0)
    ? Math.max(0, (isIdle ? (session.updatedAtMs || nowMs) : nowMs) - session.runStartedAtMs)
    : 0;

  const durations = [];
  for (const ch of session.chapters.values()) {
    if (Number.isFinite(ch.durationMs) && ch.durationMs > 500 && ch.durationMs < 300000) {
      durations.push(ch.durationMs);
    }
  }
  const avgChapterMs = durations.length > 0
    ? Math.round(durations.reduce((sum, n) => sum + n, 0) / durations.length)
    : DEFAULT_CHAPTER_ESTIMATE_MS;

  const remainingChapters = Math.max(0, totalChapters - doneCount);
  let estimatedRemainingMs = 0;
  let percent = 0;

  if (isAwaitingSend && doneCount === 0 && session.analysisSections.length === 0) {
    percent = 5;
    estimatedRemainingMs = 0;
  } else if (session.phase === 'define') {
    percent = Math.min(15, Math.max(5, session.progressHintPercent ?? 10));
    estimatedRemainingMs = isAwaitingSend ? 0 : Math.max(15000, remainingChapters * avgChapterMs);
  } else if (session.phase === 'analyze') {
    percent = Math.min(30, Math.max(15, session.progressHintPercent ?? (session.analysisReady ? 30 : 20)));
    estimatedRemainingMs = (isAwaitingSend || isIdle) ? 0 : Math.max(10000, remainingChapters * avgChapterMs);
  } else if (session.phase === 'outline') {
    percent = Math.min(50, Math.max(30, session.progressHintPercent ?? (totalChapters > 0 ? 50 : 38)));
    estimatedRemainingMs = (isAwaitingSend || isIdle) ? 0 : remainingChapters * avgChapterMs;
  } else {
    if (session.landing?.status === 'done' || session.delivery || (totalChapters > 0 && doneCount >= totalChapters)) {
      percent = 100;
      estimatedRemainingMs = 0;
    } else {
      const ratio = totalChapters > 0 ? doneCount / totalChapters : 0;
      percent = Math.min(99, Math.max(52, Math.round(52 + ratio * 48)));
      estimatedRemainingMs = isAwaitingSend ? 0 : remainingChapters * avgChapterMs;
    }
  }

  return {
    phase: session.phase,
    phaseIndex: phaseToIndex(session.phase),
    totalPhases: DOCGEN_PHASES.length,
    activityState: session.activityState || 'idle',
    awaitingSendTip: session.awaitingSendTip || '',
    pendingChapterId: session.pendingChapterId || '',
    percent,
    stepLabel: session.stepLabel || '准备就绪',
    activeChapterId: session.activeChapterId || '',
    lastUpdatedChapterId: session.lastUpdatedChapterId || '',
    completedChapters: doneCount,
    totalChapters,
    elapsedMs,
    avgChapterMs,
    estimatedRemainingMs,
    startedAtMs: session.runStartedAtMs || session.startedAtMs,
    updatedAtMs: session.updatedAtMs,
  };
}

function serializeSession(session, nowMs) {
  const chapters = [];
  for (let i = 0; i < session.outline.length; i += 1) {
    const node = session.outline[i];
    const ch = session.chapters.get(node.id);
    const autoDoneContainer = !ch && isOutlineNodeCompleted(session.outline, i, session.chapters);
    chapters.push({
      id: node.id,
      level: node.level,
      heading: node.heading,
      guidance: node.guidance,
      status: session.activeChapterId === node.id
        ? 'generating'
        : (ch ? (ch.revisionCount > 0 ? 'revised' : 'done') : (autoDoneContainer ? 'done' : 'pending')),
      wordCount: ch ? ch.wordCount : 0,
      revisionCount: ch ? ch.revisionCount : 0,
      durationMs: ch ? ch.durationMs : 0,
      updatedAtMs: ch ? ch.updatedAtMs : 0,
      paragraphs: ch ? ch.paragraphs : [],
      tables: ch ? ch.tables : [],
      images: ch ? ch.images : [],
      blocks: ch
        ? cloneBlocks(ch.blocks?.length ? ch.blocks : buildBlocksFromFields(ch))
        : [],
      diagrams: ch ? ch.diagrams : [],
      sourceRefs: ch ? ch.sourceRefs : [],
      previewText: ch && Array.isArray(ch.paragraphs) && ch.paragraphs.length > 0
        ? ch.paragraphs.slice(0, 2).join('\n').slice(0, 260)
        : '',
    });
  }

  const pendingRevisions = {};
  for (const [k, rev] of session.pendingRevisions.entries()) {
    pendingRevisions[k] = {
      ...rev,
      paragraphs: [...(rev.paragraphs || [])],
      tables: (rev.tables || []).map((t) => ({ ...t })),
      images: (rev.images || []).map((img) => ({ ...img })),
      blocks: cloneBlocks(rev.blocks?.length ? rev.blocks : buildBlocksFromFields(rev)),
    };
  }

  return {
    sessionId: session.sessionId,
    revisionSeq: session.revisionSeq,
    docTitle: session.docTitle,
    templateId: session.templateId,
    templateName: templateDisplayName(session.templateId),
    themeSummary: session.themeSummary,
    phase: session.phase,
    analysisReady: Boolean(session.analysisReady),
    outlineReady: Boolean(session.outlineReady),
    analysisSections: session.analysisSections.map((s) => ({
      ...s,
      paragraphs: [...s.paragraphs],
      tables: s.tables.map((t) => ({ ...t })),
      images: s.images.map((img) => ({ ...img })),
      blocks: cloneBlocks(s.blocks?.length ? s.blocks : buildBlocksFromFields(s)),
    })),
    clarification: {
      round: session.clarification.round,
      understood: [...session.clarification.understood],
      openQuestions: [...session.clarification.openQuestions],
      assumptions: [...session.clarification.assumptions],
    },
    outline: session.outline.map((n) => ({
      ...n,
      paragraphs: [...(n.paragraphs || (n.guidance ? [n.guidance] : []))],
      tables: (n.tables || []).map((t) => ({ ...t })),
      images: (n.images || []).map((img) => ({ ...img })),
      blocks: cloneBlocks(n.blocks?.length ? n.blocks : buildBlocksFromFields({
        paragraphs: n.paragraphs || (n.guidance ? [n.guidance] : []),
        tables: n.tables || [],
        images: n.images || [],
      })),
      status: session.activeChapterId === n.id
        ? 'generating'
        : (session.chapters.has(n.id)
          ? (session.chapters.get(n.id).revisionCount > 0 ? 'revised' : 'done')
          : 'pending'),
      wordCount: session.chapters.get(n.id)?.wordCount ?? countSectionWords(n),
    })),
    chapters,
    pendingRevisions,
    assetCount: session.assets.size,
    sourceRefs: [...session.sourceRefs],
    reqCode: session.reqCode,
    egmReview: { ...session.egmReview },
    progress: computeProgress(session, nowMs),
    delivery: session.delivery ? { ...session.delivery } : null,
    landing: session.landing ? {
      ...session.landing,
      steps: Array.isArray(session.landing.steps) ? session.landing.steps.map((s) => ({ ...s })) : [],
      result: session.landing.result ? { ...session.landing.result } : null,
    } : null,
    createdAtMs: session.createdAtMs,
    updatedAtMs: session.updatedAtMs,
  };
}

/**
 * 创建业务需求文档工作区会话管理器。
 *
 * @param {{
 *   runtime: object,
 *   now?: () => number,
 *   logger?: Function,
 * }} options
 */
export function createDocgenSessionManager({
  runtime,
  now = Date.now,
  logger,
}) {
  /** @type {Map<string, object>} */
  const sessions = new Map();
  let latestSessionId = '';
  let managedAssetRoot = '';

  function ensureAssetDir(sessionId) {
    if (!managedAssetRoot) {
      managedAssetRoot = resolve(mkdtempSync(join(os.tmpdir(), 'heluo-wb-docgen-assets-')));
    }
    const dir = join(managedAssetRoot, sessionId);
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  function cleanupSessionAssets(sessionId) {
    if (!managedAssetRoot || !sessionId) return;
    try {
      rmSync(join(managedAssetRoot, sessionId), { recursive: true, force: true });
    } catch {
      // ignore
    }
  }

  function clearAll() {
    sessions.clear();
    latestSessionId = '';
    if (managedAssetRoot) {
      try {
        rmSync(managedAssetRoot, { recursive: true, force: true });
      } catch {
        // ignore
      }
      managedAssetRoot = '';
    }
  }

  runtime.onDispose(clearAll);
  runtime.onConfigChange(clearAll);

  function bumpSeq(sess, ts) {
    sess.revisionSeq += 1;
    sess.updatedAtMs = ts;
  }

  function evictIfNeeded() {
    while (sessions.size >= MAX_DOCGEN_SESSIONS) {
      const oldestKey = sessions.keys().next().value;
      sessions.delete(oldestKey);
      cleanupSessionAssets(oldestKey);
      if (latestSessionId === oldestKey) latestSessionId = '';
    }
  }

  function resolveSession(sessionId) {
    const clean = String(sessionId ?? '').trim();
    if (!clean || clean === 'latest') {
      if (latestSessionId && sessions.has(latestSessionId)) {
        return sessions.get(latestSessionId);
      }
      return null;
    }
    return sessions.get(clean) ?? null;
  }

  function requireSession(sessionId) {
    const sess = resolveSession(sessionId);
    if (!sess) {
      throw new WorkbenchError(ERROR_CODES.NOT_FOUND, '未找到对应的业务需求工作区会话');
    }
    return sess;
  }

  function createSession(input = {}) {
    runtime.assertActive();
    evictIfNeeded();
    const ts = now();
    const sessionId = `dg_${randomBytes(8).toString('hex')}`;
    const templateId = normalizeTemplateId(input.templateId);
    const themeSummary = normalizeText(input.themeSummary ?? input.idea ?? '', 4000);
    const docTitle = normalizeText(input.docTitle, 200) || deriveAutoDocTitle(themeSummary);
    const initialOutline = Array.isArray(input.outline) && input.outline.length > 0
      ? normalizeOutlineNodes(input.outline)
      : normalizeOutlineNodes(DEFAULT_V16_OUTLINE);
    const initialAnalysis = Array.isArray(input.analysisSections) && input.analysisSections.length > 0
      ? normalizeAnalysisSections(input.analysisSections)
      : normalizeAnalysisSections(DEFAULT_ANALYSIS_SECTIONS);

    const session = {
      sessionId,
      revisionSeq: 1,
      docTitle,
      templateId,
      themeSummary,
      phase: normalizePhase(input.phase, 'define'),
      activityState: input.fromAgent ? 'running' : 'awaiting_send',
      awaitingSendTip: input.fromAgent
        ? ''
        : '「需求分析」已填入左侧对话框，请点击发送',
      pendingChapterId: '',
      stepLabel: normalizeText(input.stepLabel, 120)
        || (input.fromAgent ? '已关联工作区会话，开始梳理需求' : '等待你在左侧对话框点击发送'),
      progressHintPercent: null,
      activeChapterId: '',
      lastUpdatedChapterId: '',
      activeChapterStartedAtMs: 0,
      analysisReady: Boolean(Array.isArray(input.analysisSections) && input.analysisSections.length > 0),
      outlineReady: Boolean(Array.isArray(input.outline) && input.outline.length > 0),
      analysisSections: initialAnalysis,
      clarification: {
        round: 0,
        understood: [],
        openQuestions: [],
        assumptions: [],
      },
      outline: initialOutline,
      chapters: new Map(),
      pendingRevisions: new Map(),
      assets: new Map(),
      sourceRefs: Array.isArray(input.sourceRefs)
        ? input.sourceRefs.slice(0, 20).map((s) => normalizeText(s, 120)).filter(Boolean)
        : [],
      reqCode: normalizeText(input.reqCode, 64),
      egmReview: {
        status: 'idle',
        outlineStatus: 'idle',
        findingsSummary: '',
      },
      delivery: null,
      landing: null,
      startedAtMs: ts,
      runStartedAtMs: input.fromAgent ? ts : 0,
      createdAtMs: ts,
      updatedAtMs: ts,
    };

    sessions.set(sessionId, session);
    latestSessionId = sessionId;

    const launchPrompt = buildLaunchPrompt(session, {
      rmpDocs: Array.isArray(input.rmpDocs) ? input.rmpDocs : [],
      requirements: Array.isArray(input.requirements) ? input.requirements : [],
      localFiles: Array.isArray(input.localFiles) ? input.localFiles : [],
    });

    logger?.('workbench.docgen.session_created', {
      sessionId,
      templateId,
      outlineCount: session.outline.length,
    });

    return {
      ok: true,
      session: serializeSession(session, ts),
      launchPrompt,
    };
  }

  function buildLaunchPrompt(session, { rmpDocs = [], requirements = [], localFiles = [] } = {}) {
    const refLines = [];
    for (const d of rmpDocs.slice(0, 8)) {
      if (!d || typeof d !== 'object') continue;
      const name = normalizeText(d.docName ?? d.docname ?? d.name ?? d.docId, 120);
      const id = normalizeText(d.docId ?? d.docid ?? d.iid, 64);
      if (name) refLines.push(`- [RDP 文档] 《${name}》${id ? ` [docId: ${id}]` : ''}`);
    }
    for (const r of requirements.slice(0, 8)) {
      if (!r || typeof r !== 'object') continue;
      const no = normalizeText(r.no ?? r.requirementNo ?? r.requirementId, 64);
      const name = normalizeText(r.name ?? r.requirementName, 120);
      if (no || name) refLines.push(`- [DOP 需求] ${[no, name].filter(Boolean).join(' ')}`);
    }
    for (const f of localFiles.slice(0, 8)) {
      const fname = typeof f === 'string' ? normalizeText(f, 120) : normalizeText(f?.name, 120);
      if (fname) refLines.push(`- [本地文件] ${fname}`);
    }

    const lines = [
      '[来源：DOP 工作台 · 智能生成业需文档 · STEP 1→2 需求分析]',
      `工作区会话标识：${session.sessionId}`,
      `目标文档模板：《${templateDisplayName(session.templateId)}》（templateId: ${session.templateId}）`,
      `文档标题草案：${session.docTitle}`,
      '',
      '请加载 `dop-req-docgen` 技能，按 4 步渐进明晰流程协作推进，并通过 `forge_workbench_docgen_sync` 小步快跑、实时同步到右侧工作区（sessionId 固定传上方会话标识）：',
      '1. 先调用 `forge_workbench_docgen_sync(action="update_progress", phase="analyze")` 汇报动作，再按需检索知识库（`forge_workbench_kb_search` 1-2 次）与参考文档（`forge_workbench_doc_inspect`）；',
      '2. 用 `ask_user_question` 以 1-2 轮高信息密度提问对齐核心业务缺口（边界、客群、量化目标、核算/合规口径）；每完成 1 节需求分析立即调用 `forge_workbench_docgen_sync(action="upsert_analysis_section", sectionId="ana-1"...)` 逐节推到右侧 STEP 2 画布（不要攒齐 4 节再一次传，便于右侧实时渐显与失败重试）；',
      '3. 待我在右侧审阅分析稿、选定模板并点击「形成大纲文档」后，再按一级大章分批调用 `append_outline_nodes`（每次 ≤6 节、单次入参 ≤3000 字，第 1 批传 `replace: true`）输出带编写说明与参考表头的分级大纲（STEP 3）；',
      '4. 待大纲审定（可选经 `@heluo/forge-plugin-egm` 金鱼独立评审）后，逐章调 `upsert_chapter` 生成完整初稿（STEP 4），绝不替我调用 RDP 写接口。',
      '',
      `【业务需求主题】\n${session.themeSummary || '（请结合所选参考资料与我确认业务目标与核心功能范围）'}`,
    ];
    if (refLines.length > 0) {
      lines.push('', `【参考资料】\n${refLines.join('\n')}`);
    }
    return lines.join('\n');
  }

  function listSessions() {
    runtime.assertActive();
    const ts = now();
    const items = [];
    for (const sess of sessions.values()) {
      const prog = computeProgress(sess, ts);
      items.push({
        sessionId: sess.sessionId,
        docTitle: sess.docTitle,
        templateId: sess.templateId,
        themeSummary: sess.themeSummary,
        phase: sess.phase,
        percent: prog.percent,
        completedChapters: prog.completedChapters,
        totalChapters: prog.totalChapters,
        hasDelivery: Boolean(sess.delivery),
        landingStatus: sess.landing?.status ?? 'idle',
        updatedAtMs: sess.updatedAtMs,
      });
    }
    items.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
    const active = resolveSession('latest');
    return {
      ok: true,
      latestSessionId: active?.sessionId ?? '',
      items,
      activeSession: active ? serializeSession(active, ts) : null,
    };
  }

  function getSession(sessionId, { sinceSeq = 0 } = {}) {
    runtime.assertActive();
    const sess = requireSession(sessionId);
    const cleanSince = Number(sinceSeq) || 0;
    if (cleanSince > 0 && sess.revisionSeq <= cleanSince) {
      return {
        ok: true,
        unchanged: true,
        sessionId: sess.sessionId,
        revisionSeq: sess.revisionSeq,
      };
    }
    return {
      ok: true,
      unchanged: false,
      session: serializeSession(sess, now()),
    };
  }

  function setAnalysisSections(sessionId, input = {}) {
    runtime.assertActive();
    const sess = requireSession(sessionId);
    const ts = now();
    const sections = normalizeAnalysisSections(input.analysisSections ?? input.sections);
    if (sections.length === 0) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '需求分析章节不能为空');
    }
    sess.analysisSections = sections.map((s) => ({ ...s, updatedAtMs: ts }));
    sess.analysisReady = true;
    if (typeof input.docTitle === 'string' && input.docTitle.trim()) {
      sess.docTitle = normalizeText(input.docTitle, 200);
    }
    if (input.templateId) {
      sess.templateId = normalizeTemplateId(input.templateId);
    }
    if (!input.manualEdit) {
      sess.activityState = isDoneSignal(input, input.stepLabel) ? 'idle' : 'running';
      sess.awaitingSendTip = '';
      if (!sess.runStartedAtMs) sess.runStartedAtMs = ts;
    }
    if (sess.phase === 'define') {
      sess.phase = 'analyze';
    }
    sess.stepLabel = normalizeText(input.stepLabel, 120) || `需求分析已更新（共 ${sections.length} 节）`;
    bumpSeq(sess, ts);
    return {
      ok: true,
      session: serializeSession(sess, ts),
    };
  }

  function upsertAnalysisSection(sessionId, input = {}) {
    runtime.assertActive();
    const sess = requireSession(sessionId);
    const ts = now();
    const sectionId = normalizeText(input.sectionId ?? input.chapterId ?? input.id, 64);
    const heading = normalizeText(input.heading ?? input.title, 200);
    let idx = sectionId ? sess.analysisSections.findIndex((s) => s.id === sectionId) : -1;
    if (idx < 0 && heading) {
      idx = sess.analysisSections.findIndex((s) => s.heading === heading);
    }
    const prev = idx >= 0 ? sess.analysisSections[idx] : null;
    if (!prev && !heading) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '写入需求分析节必须提供有效的 sectionId 或 heading');
    }
    const levelRaw = Number(input.level);
    const level = Number.isInteger(levelRaw) && levelRaw >= 1 && levelRaw <= 5 ? levelRaw : (prev?.level ?? 1);
    const content = resolveSectionContentFields(input, prev, { applyDefaultIndent: !input.manualEdit });
    const nextSec = {
      id: prev?.id || sectionId || `ana-${sess.analysisSections.length + 1}-${randomBytes(3).toString('hex')}`,
      level,
      heading: heading || prev.heading,
      paragraphs: content.paragraphs,
      tables: content.tables,
      images: content.images,
      blocks: content.blocks,
      wordCount: 0,
      revisionCount: prev ? prev.revisionCount + 1 : 0,
      updatedAtMs: ts,
    };
    nextSec.wordCount = countSectionWords(nextSec);
    if (idx >= 0) {
      sess.analysisSections[idx] = nextSec;
    } else {
      sess.analysisSections.push(nextSec);
    }
    sess.analysisReady = true;
    if (!input.manualEdit) {
      sess.activityState = isDoneSignal(input, input.stepLabel) ? 'idle' : 'running';
      sess.awaitingSendTip = '';
      if (!sess.runStartedAtMs) sess.runStartedAtMs = ts;
    }
    if (sess.phase === 'define') sess.phase = 'analyze';
    sess.stepLabel = input.manualEdit
      ? `已保存需求分析：${nextSec.heading}`
      : `已更新需求分析：${nextSec.heading}`;
    bumpSeq(sess, ts);
    return {
      ok: true,
      sectionId: nextSec.id,
      session: serializeSession(sess, ts),
    };
  }

  function enrichImageRef(sess, rawImg) {
    if (!rawImg || typeof rawImg !== 'object' || !rawImg.assetId) return rawImg;
    const meta = sess.assets.get(rawImg.assetId);
    if (!meta) return rawImg;
    return {
      assetId: rawImg.assetId,
      caption: rawImg.caption || meta.caption || '',
      fileName: rawImg.fileName || meta.fileName || '',
      mimeType: rawImg.mimeType || meta.mimeType || 'image/png',
      widthPx: rawImg.widthPx || meta.widthPx || 0,
      heightPx: rawImg.heightPx || meta.heightPx || 0,
      ...(rawImg.displayWidthPx ? { displayWidthPx: Number(rawImg.displayWidthPx) } : {}),
      ...(rawImg.widthScale ? { widthScale: rawImg.widthScale } : {}),
      ...(rawImg.widthPct ? { widthPct: rawImg.widthPct } : {}),
    };
  }

  function enrichContentImages(sess, content) {
    if (!content) return content;
    const images = (content.images || []).map((img) => enrichImageRef(sess, img));
    const blocks = (content.blocks || []).map((blk) => (
      blk?.type === 'image' ? { type: 'image', ...enrichImageRef(sess, blk) } : blk
    ));
    return { ...content, images, blocks };
  }

  function scoreHeadingMatch(sourceHeading, targetHeading) {
    const a = String(sourceHeading ?? '').replace(/^\d+(?:\.\d+)*\s*/u, '').trim();
    const b = String(targetHeading ?? '').replace(/^\d+(?:\.\d+)*\s*/u, '').trim();
    if (!a || !b) return 0;
    if (b.includes(a) || a.includes(b)) return 10;
    let score = 0;
    const keywords = ['理解', '背景', '目标', '范围', '渠道', '流程', '流转', '功能', '报表', '批量', '收费', '凭证', '核算', '埋点', '监控', '约束', '合规', '安全', '非功能'];
    for (const kw of keywords) {
      if (a.includes(kw) && b.includes(kw)) score += 3;
    }
    return score;
  }

  /**
   * 跨步防丢失兜底：将 STEP 2（需求分析）中用户插入但尚未挂到任何 STEP 3 大纲节的图片，
   * 按标题语义相似度自动无损挂载到最相关的大纲节点中（匹配不到时挂第 1 节）。
   */
  function inheritAnalysisImagesToOutline(sess) {
    if (!Array.isArray(sess.analysisSections) || !Array.isArray(sess.outline) || sess.outline.length === 0) {
      return;
    }
    const existingOutlineAssets = new Set();
    for (const node of sess.outline) {
      for (const img of node.images || []) {
        if (img?.assetId) existingOutlineAssets.add(img.assetId);
      }
    }
    for (const ana of sess.analysisSections) {
      for (const rawImg of ana.images || []) {
        if (!rawImg?.assetId || existingOutlineAssets.has(rawImg.assetId)) continue;
        let bestIdx = 0;
        let bestScore = -1;
        for (let i = 0; i < sess.outline.length; i += 1) {
          const sc = scoreHeadingMatch(ana.heading, sess.outline[i].heading);
          if (sc > bestScore) {
            bestScore = sc;
            bestIdx = i;
          }
        }
        const target = sess.outline[bestIdx];
        const enriched = enrichImageRef(sess, rawImg);
        target.images = [...(target.images || []), enriched];
        target.blocks = [...(target.blocks || []), { type: 'image', ...enriched }];
        existingOutlineAssets.add(rawImg.assetId);
      }
    }
  }

  function updateOutline(sessionId, input = {}) {
    runtime.assertActive();
    const sess = requireSession(sessionId);
    const ts = now();
    const nodes = normalizeOutlineNodes(input.outline ?? input.nodes).map((n) => ({
      ...n,
      ...enrichContentImages(sess, n),
    }));
    if (nodes.length === 0) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '大纲节点不能为空');
    }
    sess.outline = nodes;
    sess.outlineReady = true;
    inheritAnalysisImagesToOutline(sess);
    if (typeof input.docTitle === 'string' && input.docTitle.trim()) {
      sess.docTitle = normalizeText(input.docTitle, 200);
    }
    if (input.templateId) {
      sess.templateId = normalizeTemplateId(input.templateId);
    }
    if (input.phase) {
      sess.phase = normalizePhase(input.phase, sess.phase);
    } else if (sess.phase === 'define' || sess.phase === 'analyze') {
      sess.phase = 'outline';
    }
    const validIds = new Set(nodes.map((n) => n.id));
    for (const chId of [...sess.chapters.keys()]) {
      if (!validIds.has(chId)) sess.chapters.delete(chId);
    }
    sess.stepLabel = normalizeText(input.stepLabel, 120) || `大纲已更新（共 ${nodes.length} 节）`;
    bumpSeq(sess, ts);
    return {
      ok: true,
      session: serializeSession(sess, ts),
    };
  }

  function appendOutlineNodes(sessionId, input = {}) {
    runtime.assertActive();
    const sess = requireSession(sessionId);
    const ts = now();
    const incoming = normalizeOutlineNodes(input.outline ?? input.nodes).map((n) => ({
      ...n,
      ...enrichContentImages(sess, n),
    }));
    if (incoming.length === 0) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '增量大纲节点不能为空');
    }

    if (input.replace === true) {
      sess.outline = incoming;
      const validIds = new Set(incoming.map((n) => n.id));
      for (const chId of [...sess.chapters.keys()]) {
        if (!validIds.has(chId)) sess.chapters.delete(chId);
      }
    } else {
      for (const node of incoming) {
        let existIdx = sess.outline.findIndex((n) => n.id === node.id);
        if (existIdx < 0) {
          existIdx = sess.outline.findIndex((n) => n.heading === node.heading);
        }
        if (existIdx >= 0) {
          const prevNode = sess.outline[existIdx];
          const mergedImages = node.images.length > 0 ? node.images : (prevNode.images || []);
          const mergedBlocks = node.images.length > 0 || (prevNode.images || []).length === 0
            ? node.blocks
            : [...node.blocks, ...(prevNode.images || []).map((img) => ({ type: 'image', ...img }))];
          sess.outline[existIdx] = { ...node, id: prevNode.id, images: mergedImages, blocks: mergedBlocks };
        } else if (sess.outline.length < MAX_SECTIONS_PER_SCOPE) {
          insertOutlineNodeInOrder(sess.outline, node);
        }
      }
    }

    if (input.done === true || isDoneSignal(input, input.stepLabel)) {
      inheritAnalysisImagesToOutline(sess);
    }
    sess.outlineReady = true;

    if (typeof input.docTitle === 'string' && input.docTitle.trim()) {
      sess.docTitle = normalizeText(input.docTitle, 200);
    }
    if (input.templateId) {
      sess.templateId = normalizeTemplateId(input.templateId);
    }
    if (input.phase) {
      sess.phase = normalizePhase(input.phase, sess.phase);
    } else if (sess.phase === 'define' || sess.phase === 'analyze') {
      sess.phase = 'outline';
    }
    const nextStepLabel = normalizeText(input.stepLabel, 120)
      || (input.done === true
        ? `大纲已全部同步完成（共 ${sess.outline.length} 节），请审阅`
        : `大纲已同步（本批 ${incoming.length} 节，累计 ${sess.outline.length} 节）`);
    sess.activityState = isDoneSignal(input, nextStepLabel) ? 'idle' : 'running';
    sess.awaitingSendTip = '';
    if (!sess.runStartedAtMs) sess.runStartedAtMs = ts;
    sess.stepLabel = nextStepLabel;
    bumpSeq(sess, ts);
    return {
      ok: true,
      addedCount: incoming.length,
      totalOutlineCount: sess.outline.length,
      session: serializeSession(sess, ts),
    };
  }

  function updateOutlineNode(sessionId, sectionId, input = {}) {
    runtime.assertActive();
    const sess = requireSession(sessionId);
    const ts = now();
    const cleanId = normalizeText(sectionId, 64);
    const idx = sess.outline.findIndex((n) => n.id === cleanId);
    if (idx < 0) {
      throw new WorkbenchError(ERROR_CODES.NOT_FOUND, '未找到对应的大纲章节');
    }
    const prev = sess.outline[idx];
    const heading = normalizeText(input.heading ?? input.title, 200) || prev.heading;
    const levelRaw = Number(input.level);
    const level = Number.isInteger(levelRaw) && levelRaw >= 1 && levelRaw <= 5 ? levelRaw : prev.level;
    const content = resolveSectionContentFields(input, prev, { fallbackGuidance: prev.guidance || '' });
    const guidance = content.paragraphs.join('\n\n').slice(0, 4000);
    sess.outline[idx] = {
      ...prev,
      level,
      heading,
      guidance,
      paragraphs: content.paragraphs,
      tables: content.tables,
      images: content.images,
      blocks: content.blocks,
    };
    sess.outlineReady = true;
    const existingChapter = sess.chapters.get(cleanId);
    if (existingChapter) {
      existingChapter.heading = heading;
      existingChapter.level = level;
    }
    sess.stepLabel = `已保存大纲章节：${heading}`;
    bumpSeq(sess, ts);
    return {
      ok: true,
      sectionId: cleanId,
      session: serializeSession(sess, ts),
    };
  }

  function upsertChapter(sessionId, input = {}) {
    runtime.assertActive();
    const sess = requireSession(sessionId);
    const ts = now();
    const heading = normalizeText(input.heading ?? input.title, 200);
    let chapterId = normalizeText(input.chapterId ?? input.sectionId ?? input.id, 64);

    let outlineNode = chapterId ? sess.outline.find((n) => n.id === chapterId) : null;
    if (!outlineNode && heading) {
      outlineNode = sess.outline.find((n) => n.heading === heading);
    }
    if (!outlineNode) {
      if (!heading) {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '写入章节必须提供有效的 chapterId 或 heading');
      }
      const levelRaw = Number(input.level);
      const level = Number.isInteger(levelRaw) && levelRaw >= 1 && levelRaw <= 5 ? levelRaw : 1;
      chapterId = chapterId || `sec-${sess.outline.length + 1}-${randomBytes(3).toString('hex')}`;
      outlineNode = {
        id: chapterId,
        level,
        heading,
        guidance: normalizeText(input.guidance, 4000),
        paragraphs: [],
        tables: [],
        images: [],
        blocks: [],
        status: 'done',
      };
      insertOutlineNodeInOrder(sess.outline, outlineNode);
    } else {
      chapterId = outlineNode.id;
      if (heading) outlineNode.heading = heading;
      if (Number.isInteger(Number(input.level)) && Number(input.level) >= 1 && Number(input.level) <= 5) {
        outlineNode.level = Number(input.level);
      }
    }

    const prev = sess.chapters.get(chapterId);
    let content = enrichContentImages(sess, resolveSectionContentFields(input, prev, { applyDefaultIndent: !input.manualEdit }));
    // STEP 3 → STEP 4 跨步无损继承：大模型生成初稿时若未显式携带图片或遗漏了大纲节中的用户表格，自动从对应大纲节点保留
    if (!input.manualEdit) {
      const inheritedImages = content.images.length === 0 && Array.isArray(outlineNode.images) && outlineNode.images.length > 0
        ? outlineNode.images.map((img) => enrichImageRef(sess, img))
        : [];
      const inheritedTables = content.tables.length === 0 && Array.isArray(outlineNode.tables) && outlineNode.tables.length > 0
        ? outlineNode.tables.map((t) => ({
          caption: t.caption || '',
          headers: Array.isArray(t.headers) ? [...t.headers] : [],
          rows: Array.isArray(t.rows) ? t.rows.map((r) => (Array.isArray(r) ? [...r] : [])) : [],
        }))
        : [];
      if (inheritedImages.length > 0 || inheritedTables.length > 0) {
        const nextBlocks = [...content.blocks];
        for (const t of inheritedTables) nextBlocks.push({ type: 'table', ...t });
        for (const img of inheritedImages) nextBlocks.push({ type: 'image', ...img });
        content = {
          paragraphs: content.paragraphs,
          tables: inheritedTables.length > 0 ? inheritedTables : content.tables,
          images: inheritedImages.length > 0 ? inheritedImages : content.images,
          blocks: nextBlocks,
        };
      }
    }
    const diagrams = Array.isArray(input.diagrams) ? input.diagrams : (prev?.diagrams ?? []);
    const sourceRefs = Array.isArray(input.sourceRefs)
      ? input.sourceRefs.slice(0, 20).map((s) => normalizeText(s, 120)).filter(Boolean)
      : (prev?.sourceRefs ?? []);

    const explicitDuration = Number(input.durationMs);
    const measuredDuration = Number.isFinite(explicitDuration) && explicitDuration > 0
      ? Math.round(explicitDuration)
      : (sess.activeChapterId === chapterId && sess.activeChapterStartedAtMs > 0
        ? Math.max(1000, ts - sess.activeChapterStartedAtMs)
        : (prev?.durationMs || Math.max(1000, Math.min(90000, ts - sess.updatedAtMs))));

    const chapterObj = {
      id: chapterId,
      level: outlineNode.level,
      heading: outlineNode.heading,
      paragraphs: content.paragraphs,
      tables: content.tables,
      images: content.images,
      blocks: content.blocks,
      diagrams,
      sourceRefs,
      wordCount: 0,
      revisionCount: prev ? prev.revisionCount + 1 : 0,
      durationMs: measuredDuration,
      updatedAtMs: ts,
    };
    chapterObj.wordCount = countSectionWords(chapterObj);
    sess.chapters.set(chapterId, chapterObj);
    sess.outlineReady = true;
    sess.lastUpdatedChapterId = chapterId;

    for (const ref of sourceRefs) {
      if (!sess.sourceRefs.includes(ref) && sess.sourceRefs.length < 20) {
        sess.sourceRefs.push(ref);
      }
    }

    if (sess.activeChapterId === chapterId) {
      sess.activeChapterId = '';
      sess.activeChapterStartedAtMs = 0;
    }
    if (sess.pendingChapterId === chapterId) {
      sess.pendingChapterId = '';
    }
    const doneCount = sess.outline.filter((_, i) => isOutlineNodeCompleted(sess.outline, i, sess.chapters)).length;
    if (!input.manualEdit) {
      sess.activityState = (doneCount >= sess.outline.length || isDoneSignal(input, input.stepLabel))
        ? 'idle'
        : 'running';
      sess.awaitingSendTip = '';
      if (!sess.runStartedAtMs) sess.runStartedAtMs = ts;
    } else if (sess.activityState === 'awaiting_send' && !sess.pendingChapterId) {
      sess.activityState = 'idle';
      sess.awaitingSendTip = '';
    }
    if (sess.phase === 'define' || sess.phase === 'analyze' || sess.phase === 'outline') {
      sess.phase = 'draft';
    }
    const customStepLabel = normalizeText(input.stepLabel, 120);
    if (input.manualEdit) {
      sess.stepLabel = `已保存章节：${outlineNode.heading}`;
    } else if (customStepLabel) {
      sess.stepLabel = customStepLabel;
    } else if (prev) {
      sess.stepLabel = `已修订章节：${outlineNode.heading}（第 ${chapterObj.revisionCount} 次修订）`;
    } else {
      sess.stepLabel = `已完成第 ${doneCount}/${sess.outline.length} 章：${outlineNode.heading}`;
    }
    bumpSeq(sess, ts);

    return {
      ok: true,
      chapterId,
      session: serializeSession(sess, ts),
    };
  }

  function saveManualChapterEdit(sessionId, chapterId, input = {}) {
    return upsertChapter(sessionId, {
      ...input,
      chapterId,
      manualEdit: true,
    });
  }

  function saveSection(sessionId, scope, sectionId, input = {}) {
    const cleanScope = String(scope ?? 'chapter').trim();
    if (!SECTION_SCOPES.includes(cleanScope)) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `不支持的文档作用域: ${cleanScope}`);
    }
    if (cleanScope === 'analysis') {
      return upsertAnalysisSection(sessionId, { ...input, sectionId, manualEdit: true });
    }
    if (cleanScope === 'outline') {
      return updateOutlineNode(sessionId, sectionId, { ...input, manualEdit: true });
    }
    return saveManualChapterEdit(sessionId, sectionId, input);
  }

  function locateSection(sess, scope, sectionId) {
    const cleanScope = SECTION_SCOPES.includes(scope) ? scope : 'chapter';
    const cleanId = normalizeText(sectionId, 64);
    if (cleanScope === 'analysis') {
      const sec = sess.analysisSections.find((s) => s.id === cleanId);
      return sec ? { scope: 'analysis', section: sec } : null;
    }
    if (cleanScope === 'outline') {
      const node = sess.outline.find((n) => n.id === cleanId);
      return node ? { scope: 'outline', section: node } : null;
    }
    const node = sess.outline.find((n) => n.id === cleanId);
    if (!node) return null;
    const ch = sess.chapters.get(cleanId);
    return {
      scope: 'chapter',
      section: ch || {
        id: node.id,
        level: node.level,
        heading: node.heading,
        paragraphs: [],
        tables: [],
        images: [],
      },
    };
  }

  function proposeRevision(sessionId, input = {}) {
    runtime.assertActive();
    const sess = requireSession(sessionId);
    const ts = now();
    const scope = SECTION_SCOPES.includes(String(input.scope ?? '').trim())
      ? String(input.scope).trim()
      : 'chapter';
    const sectionId = normalizeText(input.sectionId ?? input.chapterId ?? input.id, 64);
    const found = locateSection(sess, scope, sectionId);
    if (!found) {
      throw new WorkbenchError(ERROR_CODES.NOT_FOUND, '未找到候选修订对应的目标章节');
    }
    const key = `${scope}:${found.section.id}`;
    const prevRev = sess.pendingRevisions.get(key);
    const content = resolveSectionContentFields(input, {
      paragraphs: [],
      tables: found.section.tables ?? [],
      images: found.section.images ?? [],
    }, { applyDefaultIndent: true });
    if (content.paragraphs.length === 0 && content.tables.length === 0 && content.images.length === 0) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '候选修订内容不能为空');
    }

    const revObj = {
      revisionId: `rev_${randomBytes(4).toString('hex')}`,
      scope,
      sectionId: found.section.id,
      heading: normalizeText(input.heading ?? input.title, 200) || found.section.heading,
      instruction: prevRev?.instruction || normalizeText(input.instruction, 800),
      mode: prevRev?.mode || normalizeText(input.mode, 32) || 'custom',
      status: 'ready',
      paragraphs: content.paragraphs,
      tables: content.tables,
      images: content.images,
      blocks: content.blocks,
      plainText: formatSectionPlainText(content),
      updatedAtMs: ts,
    };
    sess.pendingRevisions.set(key, revObj);
    sess.activityState = 'running';
    sess.awaitingSendTip = '';
    if (!sess.runStartedAtMs) sess.runStartedAtMs = ts;
    if (sess.pendingChapterId === found.section.id) {
      sess.pendingChapterId = '';
    }
    sess.stepLabel = `已生成「${revObj.heading}」候选结果，请对比后点击替换`;
    bumpSeq(sess, ts);
    return {
      ok: true,
      revision: revObj,
      session: serializeSession(sess, ts),
    };
  }

  function applyRevision(sessionId, scope, sectionId, input = {}) {
    runtime.assertActive();
    const sess = requireSession(sessionId);
    const cleanScope = SECTION_SCOPES.includes(String(scope ?? '').trim()) ? String(scope).trim() : 'chapter';
    const cleanId = normalizeText(sectionId, 64);
    const key = `${cleanScope}:${cleanId}`;
    const rev = sess.pendingRevisions.get(key);

    const hasCustomBody = Array.isArray(input.blocks)
      || Array.isArray(input.paragraphs)
      || (typeof input.content === 'string' && input.content.trim() !== '')
      || Array.isArray(input.tables)
      || Array.isArray(input.images);

    if (!rev && !hasCustomBody) {
      throw new WorkbenchError(ERROR_CODES.NOT_FOUND, '当前章节暂无可替换的生成结果');
    }

    const payload = {
      heading: normalizeText(input.heading, 200) || rev?.heading || undefined,
      blocks: Array.isArray(input.blocks)
        ? input.blocks
        : (!hasCustomBody && Array.isArray(rev?.blocks) && rev.blocks.length > 0 ? rev.blocks : undefined),
      paragraphs: Array.isArray(input.paragraphs)
        ? input.paragraphs
        : (typeof input.content === 'string' && input.content.trim() !== '' ? undefined : rev?.paragraphs),
      content: typeof input.content === 'string' && input.content.trim() !== '' ? input.content : undefined,
      tables: input.tables !== undefined ? input.tables : rev?.tables,
      images: input.images !== undefined ? input.images : rev?.images,
    };

    const out = saveSection(sessionId, cleanScope, cleanId, payload);
    sess.pendingRevisions.delete(key);
    bumpSeq(sess, now());
    return {
      ...out,
      session: serializeSession(sess, now()),
    };
  }

  function dismissRevision(sessionId, scope, sectionId) {
    runtime.assertActive();
    const sess = requireSession(sessionId);
    const cleanScope = SECTION_SCOPES.includes(String(scope ?? '').trim()) ? String(scope).trim() : 'chapter';
    const cleanId = normalizeText(sectionId, 64);
    sess.pendingRevisions.delete(`${cleanScope}:${cleanId}`);
    bumpSeq(sess, now());
    return {
      ok: true,
      session: serializeSession(sess, now()),
    };
  }

  function updateProgress(sessionId, input = {}) {
    runtime.assertActive();
    const sess = requireSession(sessionId);
    const ts = now();

    if (input.fromAgent !== false) {
      sess.activityState = isDoneSignal(input, input.stepLabel) ? 'idle' : 'running';
      sess.awaitingSendTip = '';
      if (!sess.runStartedAtMs) sess.runStartedAtMs = ts;
    }
    if (input.phase) {
      sess.phase = normalizePhase(input.phase, sess.phase);
    }
    if (input.templateId) {
      sess.templateId = normalizeTemplateId(input.templateId);
    }
    if (typeof input.stepLabel === 'string' && input.stepLabel.trim()) {
      sess.stepLabel = normalizeText(input.stepLabel, 120);
    }
    if (Number.isFinite(Number(input.percent))) {
      sess.progressHintPercent = Math.max(0, Math.min(100, Math.round(Number(input.percent))));
    }
    if (typeof input.activeChapterId === 'string') {
      const nextCh = input.activeChapterId.trim();
      if (nextCh && nextCh !== sess.activeChapterId) {
        sess.activeChapterId = nextCh;
        sess.activeChapterStartedAtMs = ts;
      } else if (!nextCh) {
        sess.activeChapterId = '';
        sess.activeChapterStartedAtMs = 0;
      }
    }
    if (input.clarification && typeof input.clarification === 'object') {
      const rawC = input.clarification;
      const nested = rawC.clarification && typeof rawC.clarification === 'object' ? rawC.clarification : null;
      const c = nested ? { ...nested, ...rawC } : rawC;
      const roundVal = c.round !== undefined ? c.round : nested?.round;
      if (Number.isInteger(Number(roundVal)) && Number(roundVal) >= 0) {
        sess.clarification.round = Number(roundVal);
      }
      const understoodList = Array.isArray(c.understood) ? c.understood : (Array.isArray(nested?.understood) ? nested.understood : null);
      if (understoodList) {
        sess.clarification.understood = understoodList.slice(0, 30).map((s) => normalizeText(s, 200)).filter(Boolean);
      }
      const openQList = Array.isArray(c.openQuestions) ? c.openQuestions : (Array.isArray(nested?.openQuestions) ? nested.openQuestions : null);
      if (openQList) {
        sess.clarification.openQuestions = openQList.slice(0, 15).map((s) => normalizeText(s, 200)).filter(Boolean);
      }
      const assumList = Array.isArray(c.assumptions) ? c.assumptions : (Array.isArray(nested?.assumptions) ? nested.assumptions : null);
      if (assumList) {
        sess.clarification.assumptions = assumList.slice(0, 20).map((s) => normalizeText(s, 200)).filter(Boolean);
      }
    }
    if (input.egmReview && typeof input.egmReview === 'object') {
      if (['idle', 'requested', 'done'].includes(input.egmReview.status)) {
        sess.egmReview.status = input.egmReview.status;
      }
      if (['idle', 'requested', 'done'].includes(input.egmReview.outlineStatus)) {
        sess.egmReview.outlineStatus = input.egmReview.outlineStatus;
      }
      if (typeof input.egmReview.findingsSummary === 'string') {
        sess.egmReview.findingsSummary = normalizeText(input.egmReview.findingsSummary, 1000);
      }
    }
    if (typeof input.docTitle === 'string' && input.docTitle.trim()) {
      sess.docTitle = normalizeText(input.docTitle, 200);
    }

    bumpSeq(sess, ts);
    return {
      ok: true,
      session: serializeSession(sess, ts),
    };
  }

  function recordDelivery(sessionId, delivery) {
    const sess = resolveSession(sessionId);
    if (!sess || !delivery) return null;
    const ts = now();
    sess.delivery = { ...delivery };
    sess.phase = 'draft';
    sess.stepLabel = `已生成高保真 Word：${delivery.fileName || delivery.docTitle}`;
    bumpSeq(sess, ts);
    return serializeSession(sess, ts);
  }

  function recordLandingSnapshot(sessionId, snapshot) {
    const sess = resolveSession(sessionId);
    if (!sess || !snapshot) return null;
    const ts = now();
    sess.landing = snapshot;
    sess.phase = 'draft';
    if (snapshot.status === 'done') {
      const pubVer = snapshot.result?.version || '0.1.0';
      sess.stepLabel = `已落库 RDP 并发布 v${pubVer}（docId: ${snapshot.result?.docId || '--'}）`;
    } else if (snapshot.status === 'error') {
      sess.stepLabel = `落库 RDP 失败：${snapshot.error || '请重试'}`;
    } else {
      const activeStep = Array.isArray(snapshot.steps)
        ? snapshot.steps.find((s) => s.key === snapshot.currentStep)
        : null;
      sess.stepLabel = activeStep?.detail || activeStep?.label || '正在落库 RDP...';
    }
    bumpSeq(sess, ts);
    return serializeSession(sess, ts);
  }

  function buildStepTransitionPrompt(sessionId, input = {}) {
    runtime.assertActive();
    const sess = requireSession(sessionId);
    const ts = now();
    const targetStep = String(input.targetStep ?? '').trim();
    if (input.templateId) {
      sess.templateId = normalizeTemplateId(input.templateId);
    }

    if (targetStep === 'outline') {
      if (!sess.analysisReady) {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '请先完成「2.需求分析」后再形成大纲文档');
      }
      const analysisText = sess.analysisSections
        .map((s) => `## ${s.heading}\n${formatSectionPlainText(s)}`)
        .join('\n\n')
        .slice(0, 8000);
      const prompt = [
        '[来源：DOP 工作台 · STEP 2→3 形成大纲文档]',
        `工作区会话标识：${sess.sessionId}`,
        `已选需求模板：《${templateDisplayName(sess.templateId)}》（templateId: ${sess.templateId}）`,
        `文档标题：${sess.docTitle}`,
        '',
        '我已确认右侧 STEP 2 需求分析稿与所选 V1.6 模板。请基于以下需求分析内容，按**「小步快跑、分批落库」**方式生成完整的分级业务需求大纲，立即同步至右侧 STEP 3 大纲画布：',
        '- **严禁**单次 `set_outline` 一次性塞入超过 6 个节点（容易撑爆工具参数解析导致整批失败）；',
        '- **必须**按一级大章分批调用 `forge_workbench_docgen_sync(action="append_outline_nodes", phase="outline")`：',
        '  1. 第 1 批传 `replace: true`（清空默认占位）+ 第 1~2 个一级大章及其子节点（≤6 节）；',
        '  2. 后续每批只传 1 个一级大章及其子节点（3~6 节、单次入参 ≤3000 字，不传 `replace`），**最后一批同时传 `done: true`** 告知右侧停止同步动画；每批写完右侧立刻可见，若单批失败可直接重试该批；',
        '- **大纲粒度控制**：全篇**实质内容节控制在 12~20 节**（含一级大章分组总计 ≤24 节，聚焦 V1.6 业务需求口径，不越界拆写技术接口/数据库实现，不适用章节合并为单节注明「本次不涉及」），且每批连同该章子节点一次推完；',
        '- **可审阅、可直接修改的实质大纲（严禁空洞方法论与空表壳）**：',
        '  1. **分组父标题**（下挂子节的一级标题，如「1 业务理解与背景目标」「4 产品范围」）：`guidance` 直接传空字符串 `""`（不写“总纲：三段式展开”这类空话，由子节承载实质内容）；',
        '  2. **实质子节**：`guidance` / `paragraphs` **严禁只写一句“以表格承载/段落说明其区别”这类空泛写法说明**！必须直接列出 **3–5 条具体可审阅的业务要点（100–220 字）**，写明关键客群、渠道、核心规则、默认值+可配置策略及边界口径，让业务人员能直接核对并原地修改；',
        '  3. **实质预填表格**：关键章节（基本信息、量化指标、范围边界、功能规则、报表/收费/埋点等）附带的 `tables` **严禁只留空表头或 1 行全空骨架**！必须按已确认需求分析内容预填 **2–4 行具体业务数据行**（如具体产品名、客群、渠道、目标值、默认规则），便于用户在 STEP 3 直接改单元格定口径；',
        '  4. 禁止在要点中预埋大量 `A-1~A-6` 待确认编号，常规参数直接按行业默认值+可配置策略收敛；',
        '- 充分吸收我在需求分析稿中手工修改的文字、新增的表格，以及标注了 `[插图 assetId="..."]` 的图片——请将对应 `images: [{ assetId, caption }]` 原样挂接到最匹配的大纲章节中，不得丢失。**注意**：工作台插图托管在隔离资产库中，**严禁调用 `glob`/`pwsh`/`bash`/`read_file` 去本地磁盘或 `.dsh` 目录查找图片文件**，直接透传 `assetId` 即可。',
        '',
        '【已确认的需求分析稿】',
        analysisText || sess.themeSummary,
      ].join('\n');

      sess.phase = 'outline';
      sess.activityState = 'awaiting_send';
      sess.awaitingSendTip = '「形成大纲文档」已填入左侧对话框，请点击发送';
      bumpSeq(sess, ts);
      return {
        ok: true,
        prompt,
        session: serializeSession(sess, ts),
        meta: { targetStep, title: '形成大纲文档' },
      };
    }

    if (targetStep === 'draft') {
      if (!sess.outlineReady || sess.outline.length === 0) {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '请先在「3.构建大纲」生成并确认大纲后再生成文档初稿');
      }
      const outlineText = sess.outline
        .map((n, i) => {
          const isGroup = isContainerOutlineNode(sess.outline, i);
          const desc = formatSectionPlainText({
            blocks: n.blocks,
            paragraphs: n.paragraphs?.length ? n.paragraphs : (n.guidance ? [n.guidance] : []),
            tables: n.tables,
            images: n.images,
          });
          const tag = isGroup
            ? `[分组父标题，跳过无需调 upsert_chapter 凑导读废话]`
            : `[chapterId: ${n.id}]`;
          return `${'#'.repeat(Math.min(4, Math.max(1, n.level || 1)))} ${n.heading} ${tag}${isGroup ? '' : `\n${desc}`}`;
        })
        .join('\n\n')
        .slice(0, 10000);
      const fuseKb = input.fuseKbAssets !== false;
      const prompt = [
        '[来源：DOP 工作台 · STEP 3→4 生成业务需求文档初稿]',
        `工作区会话标识：${sess.sessionId}`,
        `文档标题：${sess.docTitle}`,
        `目标模板：《${templateDisplayName(sess.templateId)}》`,
        '',
        '我已审定右侧 STEP 3 完整大纲与各节编写说明。请严格按以下大纲**逐节精炼生成正式业务需求文档初稿**：',
        fuseKb
          ? '- 结合已检索的企业知识库（EKB）与参考文档口径，确保业务术语、合规及业务口径准确；'
          : '- 严格基于当前已确认需求分析与大纲要点撰写；',
        '- **正式业务需求体裁（严禁水话与元叙述）**：直接客观陈述业务规则、操作流程与口径边界；**严禁写“本章旨在 / 为保证开发与验收口径一致，每一功能点包含五要素 / 各节与第 X 章对应 / 在正文中统一以【待补充】标注”等 AI 自我解说套话**；紧贴业务需求定位，不越界写开发技术接口细节；',
        '- **默认+可配置收敛（消灭满屏待确认）**：频次上限、免打扰时段、渠道降级顺序、留存期限、批处理阈值等常规运营/系统参数，直接写明**合理行业默认值 + 支持参数配置**；**严禁在正文中自创 `(待确认项 A-3)` 编号或堆砌 `【待补充】`**；',
        '- **跳过分组父标题、省去冗余进度调用**：带 `[分组父标题]` 标记的章节直接跳过，只对带 `[chapterId: ...]` 的实质内容节逐节调用 `forge_workbench_docgen_sync(action="upsert_chapter", chapterId="<chapterId>", paragraphs=[...], tables=[...], images=[...])`（**不要在每节前再重复调用 `update_progress`**，后端会自动推进进度与剩余耗时）；',
        '- **篇幅精炼（单节 250–450 字或 1 张清晰规则表）**：优先用“简洁要点 + 规则表”替代大段重复散文；大纲中已标注 `[插图 assetId="..."]` 的图片由工作台隔离资产库托管，**严禁调用 `glob`/`pwsh`/`read_file` 查找本地磁盘文件**，在本节 `images`/`blocks` 内保持原样透传 `assetId` 即可；',
        '- 全章完成后提示我在右侧复核、发起金鱼终审或一键保存至需求平台。',
        '',
        '【已审定大纲】',
        outlineText,
      ].join('\n');

      sess.phase = 'draft';
      sess.activityState = 'awaiting_send';
      sess.awaitingSendTip = '「生成文档初稿」已填入左侧对话框，请点击发送';
      bumpSeq(sess, ts);
      return {
        ok: true,
        prompt,
        session: serializeSession(sess, ts),
        meta: { targetStep, title: '生成文档初稿' },
      };
    }

    throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `不支持的阶段推进目标: ${targetStep || '(empty)'}`);
  }

  /**
   * 毫秒级将当前工作区内存中的最新大纲或完整初稿直接导出为单份受控 Markdown 快照，
   * 供零上下文金鱼 subagent 直接并行读取，避免大象模型再用 write 手抄拆分成 part-a/b/c.md 浪费数分钟。
   */
  function exportReviewSnapshot(sessionId, { scope = 'chapter' } = {}) {
    runtime.assertActive();
    const sess = requireSession(sessionId);
    const cleanScope = scope === 'outline' ? 'outline' : (scope === 'analysis' ? 'analysis' : 'chapter');
    const dir = ensureAssetDir(sess.sessionId);
    const filePath = join(dir, `egm-review-${cleanScope}.md`);

    const lines = [
      `# ${sess.docTitle}`,
      '',
      `> 会话标识：${sess.sessionId} ｜ 模板：《${templateDisplayName(sess.templateId)}》 ｜ 快照范围：${cleanScope}`,
      '',
    ];
    let sectionCount = 0;
    if (cleanScope === 'analysis') {
      for (const sec of sess.analysisSections) {
        sectionCount += 1;
        const hashes = '#'.repeat(Math.min(5, Math.max(2, (sec.level || 1) + 1)));
        lines.push(`${hashes} ${sec.heading} [sectionId: ${sec.id}]`, '', formatSectionPlainText(sec) || '（暂无内容）', '');
      }
    } else if (cleanScope === 'outline') {
      for (const node of sess.outline) {
        sectionCount += 1;
        const hashes = '#'.repeat(Math.min(5, Math.max(2, (node.level || 1) + 1)));
        const body = formatSectionPlainText({
          blocks: node.blocks,
          paragraphs: node.paragraphs?.length ? node.paragraphs : (node.guidance ? [node.guidance] : []),
          tables: node.tables,
          images: node.images,
        });
        lines.push(`${hashes} ${node.heading} [sectionId: ${node.id}]`, '', body || '（暂无编写说明）', '');
      }
    } else {
      for (const node of sess.outline) {
        sectionCount += 1;
        const ch = sess.chapters.get(node.id);
        const hashes = '#'.repeat(Math.min(5, Math.max(2, (node.level || 1) + 1)));
        const body = ch
          ? formatSectionPlainText(ch)
          : `（本章尚未生成正文；大纲编写说明：${node.guidance || '无'}）`;
        lines.push(`${hashes} ${node.heading} [chapterId: ${node.id}]`, '', body || '（暂无正文）', '');
      }
    }

    const content = lines.join('\n');
    writeFileSync(filePath, content, 'utf8');
    return {
      ok: true,
      sessionId: sess.sessionId,
      scope: cleanScope,
      filePath,
      sectionCount,
      charCount: content.length,
    };
  }

  function buildChapterActionPrompt(sessionId, input = {}) {
    runtime.assertActive();
    const sess = requireSession(sessionId);
    const ts = now();
    const mode = String(input.mode ?? 'polish').trim();
    if (!CHAPTER_POLISH_MODES.includes(mode)) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `不支持的章节动作类型: ${mode}`);
    }

    if (mode === 'egm_outline_review') {
      sess.egmReview.outlineStatus = 'requested';
      const snap = exportReviewSnapshot(sess.sessionId, { scope: 'outline' });
      const outlineDigest = sess.outline
        .map((n, idx) => `${idx + 1}. [H${n.level}] ${n.heading}（id: ${n.id}）：${(n.guidance || '').slice(0, 120)}`)
        .join('\n');
      const prompt = [
        `/egm-review [DOP 工作台 · 🐟 金鱼审大纲] 《${sess.docTitle}》`,
        `工作区会话标识：${sess.sessionId}`,
        `完整待审大纲快照文件（系统已毫秒预导出，直接供金鱼读取）：${snap.filePath}`,
        '',
        '请对当前业务需求大纲执行「大象与金鱼（EGM）」零上下文独立评审（严禁调 `skills_search` 搜 egm，因 `@heluo/forge-plugin-egm` 的 9 项技能均为 `modelInvocable: false` 显式斜杠指令）：',
        '- **禁止重复导出/拆写文件**：完整大纲已由工作台预导出到上方单个快照文件，请直接把该文件路径传给零上下文 `subagent` 并行读取，**严禁再用 `write` 手抄拆分成 `part-a/b/c.md`**；如大纲有新改动可调 `forge_workbench_docgen_sync(action="export_snapshot", scope="outline")` 刷新；',
        '- 若上方 `/egm-review` 已被宿主展开，严格按该技能指引通过零上下文 `subagent`（不用 `subagent_fork`）审查（注意适配器文档位于包根 `docs/dsh-adapter.md`，切勿探测不存在的 `upstream/docs/dsh-adapter.md`）；',
        '- 若当前环境未安装 `@heluo/forge-plugin-egm`（未展开斜杠技能），请直接用零上下文 `subagent` 并行派发 3 位独立金鱼盲审员（全局范围视角 / 业务口径与异常边界视角 / 合规与可落地视角）读取上方快照立即盲审；',
        '- 重点检查：1）是否遗漏关键业务场景、异常分支、核算/收费/凭证、风控合规、权限或埋点章节；2）层级与编写说明是否存在重叠、矛盾或未落到具体表样的空泛条目；',
        '- 汇总 P0/P1/P2 建议后，先调 `forge_workbench_docgen_sync(action="update_progress", egmReview={ outlineStatus: "done", findingsSummary }, done=true)` 回写评审摘要，待我确认后再按需分批调 `append_outline_nodes` 更新大纲。',
        '',
        '【当前大纲概览】',
        outlineDigest,
      ].join('\n');

      sess.activityState = 'awaiting_send';
      sess.awaitingSendTip = '「金鱼审大纲」已填入左侧对话框，请点击发送';
      bumpSeq(sess, ts);
      return {
        ok: true,
        prompt,
        snapshotPath: snap.filePath,
        session: serializeSession(sess, ts),
        meta: {
          mode,
          title: `金鱼审大纲 · ${sess.docTitle.slice(0, 20)}`,
          deliveryNote: '已预导出大纲快照并生成 EGM 金鱼审大纲提示词，写入左侧草稿箱，不会自动发送。',
        },
      };
    }

    if (mode === 'egm_review') {
      sess.egmReview.status = 'requested';
      const snap = exportReviewSnapshot(sess.sessionId, { scope: 'chapter' });
      const chapterDigest = sess.outline
        .map((n, idx) => {
          const ch = sess.chapters.get(n.id);
          return `${idx + 1}. ${n.heading}（chapterId: ${n.id}，${ch ? `${ch.wordCount}字` : '待生成'}）`;
        })
        .join('\n');

      const prompt = [
        `/egm-review [DOP 工作台 · 🐟 金鱼终审] 《${sess.docTitle}》`,
        `工作区会话标识：${sess.sessionId}`,
        `完整待审初稿快照文件（系统已毫秒预导出全文 ${snap.sectionCount} 节，直接供金鱼读取）：${snap.filePath}`,
        '',
        '请对当前业务需求文档初稿执行「大象与金鱼（EGM）」零上下文独立终审挑刺（严禁调 `skills_search` 搜 egm，因 `@heluo/forge-plugin-egm` 的 9 项技能均为 `modelInvocable: false` 显式斜杠指令）：',
        '- **禁止重复导出/拆写文件**：全文初稿（含全部表格与章节 ID）已由工作台预导出到上方单个快照文件，请直接把该文件路径传给 3 位零上下文 `subagent` 并行读取，**严禁再用 `write` 手抄拆分成 `part-a/b/c.md`**；',
        '- 若上方 `/egm-review` 已被宿主展开，严格按该技能指引通过零上下文 `subagent`（不用 `subagent_fork`）独立盲审（注意适配器文档位于包根 `docs/dsh-adapter.md`，切勿探测不存在的 `upstream/docs/dsh-adapter.md`）；',
        '- 若当前环境未安装 `@heluo/forge-plugin-egm`（未展开斜杠技能），请直接用零上下文 `subagent` 并行派发 3 位独立金鱼盲审员（全局极简视角 / 业务口径一致性与边界挑刺视角 / 落地与合规风险视角）读取上方快照立即盲审；',
        '- 重点审查：1）各章业务口径是否前后一致（角色、渠道、金额精度、异常处理与埋点指标）；2）是否存在隐含假设未澄清、边界场景遗漏、伪需求或过度设计；',
        '- 输出按原章节编号与 `chapterId` 归类的 P0/P1/P2 评审发现，并先调 `forge_workbench_docgen_sync(action="update_progress", egmReview={ status: "done", findingsSummary }, done=true)` 回写评审摘要；待我确认修订项后，逐章调用 `update_progress(activeChapterId, stepLabel="金鱼终审修订：<原章节标题>")` 与 `upsert_chapter`（带相同 `stepLabel`，禁止自编「第 X 章」误导序号）精准回写右侧画布。',
        '',
        '【当前章节索引】',
        chapterDigest,
      ].join('\n');

      sess.activityState = 'awaiting_send';
      sess.awaitingSendTip = '「金鱼终审」已填入左侧对话框，请点击发送';
      bumpSeq(sess, ts);
      return {
        ok: true,
        prompt,
        snapshotPath: snap.filePath,
        session: serializeSession(sess, ts),
        meta: {
          mode,
          title: `金鱼终审 · ${sess.docTitle.slice(0, 20)}`,
          deliveryNote: '已预导出初稿全文快照并生成 EGM 金鱼评审提示词，确认后写入主对话草稿箱，不会自动发送。',
        },
      };
    }

    const scope = SECTION_SCOPES.includes(String(input.scope ?? '').trim())
      ? String(input.scope).trim()
      : 'chapter';
    const sectionId = normalizeText(input.sectionId ?? input.chapterId, 64);
    const found = locateSection(sess, scope, sectionId);
    if (!found) {
      throw new WorkbenchError(ERROR_CODES.NOT_FOUND, '未找到要重新生成的目标章节');
    }
    const sec = found.section;
    const customInstruction = normalizeText(input.instruction, 800);
    if (mode === 'custom' && !customInstruction) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '请输入具体的重新生成/修改需求');
    }

    const modeLabel = POLISH_MODE_LABELS[mode] || '重新生成';
    const modeRule = mode === 'custom'
      ? `按以下用户需求对本章重新生成/修订：${customInstruction}`
      : `${POLISH_MODE_RULES[mode]}${customInstruction ? ` 补充要求：${customInstruction}` : ''}`;

    const originalText = formatSectionPlainText(sec).slice(0, 5000)
      || (sec.guidance ? sec.guidance.slice(0, 3000) : '（本章尚未生成正文，请先基于大纲指导撰写完整内容）');

    const scopeLabelMap = { analysis: '需求分析', outline: '大纲章节', chapter: '初稿章节' };
    const previewMode = input.previewOnly !== false;
    const syncDirective = previewMode
      ? `生成完成后，**不要直接覆盖原文**，请立即调用 \`forge_workbench_docgen_sync(action="propose_revision", sessionId="${sess.sessionId}", scope="${scope}", sectionId="${sec.id}", paragraphs=[...], tables=[...])\` 将新版本推送到右侧「重新生成 → 生成结果」框，供我对比后点击「复制」或「替换」。`
      : `请先与我确认或展示修订结果；当我确认满意时，立即调用 \`forge_workbench_docgen_sync(action="upsert_chapter")\` 将最终正文与表格精准回填覆盖到该 chapterId（保持其他章节不变）。`;

    const prompt = [
      `[来源：DOP 工作台 · ${scopeLabelMap[scope]}重新生成（${modeLabel}）]`,
      `工作区会话标识：${sess.sessionId}`,
      `目标范围：${scope} / ${sec.heading}（sectionId: ${sec.id}）`,
      `操作类型：${modeLabel}`,
      '',
      `处理要求：${modeRule}`,
      syncDirective,
      '',
      '【当前章节内容】',
      originalText,
    ].join('\n');

    if (previewMode) {
      sess.pendingRevisions.set(`${scope}:${sec.id}`, {
        revisionId: `pending_${randomBytes(3).toString('hex')}`,
        scope,
        sectionId: sec.id,
        heading: sec.heading,
        instruction: customInstruction || modeLabel,
        mode,
        status: 'pending',
        paragraphs: [],
        tables: [],
        images: [],
        plainText: '',
        updatedAtMs: ts,
      });
    }

    sess.activityState = 'awaiting_send';
    sess.pendingChapterId = sec.id;
    sess.awaitingSendTip = `「${sec.heading.slice(0, 14)}」重新生成已填入左侧，请点击发送`;
    bumpSeq(sess, ts);

    return {
      ok: true,
      prompt,
      session: serializeSession(sess, ts),
      meta: {
        mode,
        scope,
        sectionId: sec.id,
        chapterId: sec.id,
        title: `重新生成 · ${sec.heading.slice(0, 20)}`,
        deliveryNote: '已生成重新生成指令并写入左侧草稿箱，确认后点击发送即可查看候选结果。',
      },
    };
  }

  function uploadAsset(sessionId, { buffer, fileName = '', caption = '' } = {}) {
    runtime.assertActive();
    const sess = requireSession(sessionId);
    if (sess.assets.size >= MAX_ASSETS_PER_SESSION) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `单会话最多上传 ${MAX_ASSETS_PER_SESSION} 张图片`);
    }
    const rawBuf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer ?? []);
    const info = inspectImageBinary(rawBuf);
    const assetId = `img_${randomBytes(6).toString('hex')}`;
    const cleanFileName = normalizeText(fileName, 120).replace(/[<>:"/\\|?*]+/gu, '_')
      || `${assetId}.${info.ext}`;
    const safeName = extname(cleanFileName) ? cleanFileName : `${cleanFileName}.${info.ext}`;
    const dir = ensureAssetDir(sess.sessionId);
    const filePath = join(dir, `${assetId}.${info.ext}`);
    writeFileSync(filePath, rawBuf);

    const meta = {
      assetId,
      fileName: safeName,
      caption: normalizeText(caption, 160),
      mimeType: info.mimeType,
      ext: info.ext,
      byteSize: rawBuf.length,
      widthPx: info.widthPx,
      heightPx: info.heightPx,
      filePath,
      createdAtMs: now(),
    };
    sess.assets.set(assetId, meta);
    bumpSeq(sess, meta.createdAtMs);

    return {
      ok: true,
      asset: {
        assetId: meta.assetId,
        fileName: meta.fileName,
        caption: meta.caption,
        mimeType: meta.mimeType,
        byteSize: meta.byteSize,
        widthPx: meta.widthPx,
        heightPx: meta.heightPx,
      },
    };
  }

  function readAsset(sessionId, assetId) {
    runtime.assertActive();
    const sess = requireSession(sessionId);
    const cleanId = normalizeText(assetId, 64).replace(/[^A-Za-z0-9_-]/gu, '');
    const meta = sess.assets.get(cleanId);
    if (!meta || !existsSync(meta.filePath)) {
      throw new WorkbenchError(ERROR_CODES.NOT_FOUND, '未找到对应的工作区图片资源');
    }
    const buffer = readFileSync(meta.filePath);
    return {
      buffer,
      contentType: meta.mimeType,
      fileName: meta.fileName,
      ext: meta.ext,
      widthPx: meta.widthPx,
      heightPx: meta.heightPx,
      caption: meta.caption,
    };
  }

  function resolveSingleRenderImage(sess, ref) {
    const meta = sess.assets.get(ref?.assetId);
    if (!meta || !existsSync(meta.filePath)) return null;
    if (meta.ext !== 'png' && meta.ext !== 'jpg') return null;
    try {
      return {
        buffer: readFileSync(meta.filePath),
        ext: meta.ext,
        mimeType: meta.mimeType,
        widthPx: meta.widthPx || ref.widthPx || 800,
        heightPx: meta.heightPx || ref.heightPx || 450,
        ...(ref.displayWidthPx ? { displayWidthPx: Number(ref.displayWidthPx) } : {}),
        ...(ref.widthScale ? { widthScale: ref.widthScale } : {}),
        ...(ref.widthPct ? { widthPct: ref.widthPct } : {}),
        caption: normalizeText(ref.caption ?? meta.caption ?? '', 160),
      };
    } catch {
      return null;
    }
  }

  function resolveRenderImages(sess, imageRefs = []) {
    const out = [];
    for (const ref of Array.isArray(imageRefs) ? imageRefs : []) {
      const resolved = resolveSingleRenderImage(sess, ref);
      if (resolved) out.push(resolved);
    }
    return out;
  }

  function resolveRenderBlocks(sess, rawBlocks = []) {
    const out = [];
    for (const blk of Array.isArray(rawBlocks) ? rawBlocks : []) {
      if (!blk || typeof blk !== 'object') continue;
      if (blk.type === 'paragraph' && blk.text) {
        out.push({ type: 'paragraph', text: blk.text });
      } else if (blk.type === 'table') {
        out.push({
          type: 'table',
          caption: blk.caption || '',
          headers: Array.isArray(blk.headers) ? [...blk.headers] : [],
          rows: Array.isArray(blk.rows) ? blk.rows.map((r) => (Array.isArray(r) ? [...r] : [])) : [],
        });
      } else if (blk.type === 'image') {
        const resolved = resolveSingleRenderImage(sess, blk);
        if (resolved) out.push({ type: 'image', ...resolved });
      }
    }
    return out;
  }

  function buildSectionsForRender(sessionId) {
    const sess = requireSession(sessionId);
    const sections = [];
    for (const node of sess.outline) {
      const ch = sess.chapters.get(node.id);
      if (ch) {
        const mergedImages = resolveRenderImages(sess, ch.images?.length ? ch.images : node.images);
        const renderBlocks = Array.isArray(ch.blocks) && ch.blocks.length > 0
          ? resolveRenderBlocks(sess, ch.blocks)
          : [];
        sections.push({
          level: ch.level,
          heading: ch.heading,
          paragraphs: ch.paragraphs.length > 0 ? ch.paragraphs : ['本次不涉及'],
          ...(ch.tables.length > 0 ? { tables: ch.tables } : {}),
          ...(ch.diagrams.length > 0 ? { diagrams: ch.diagrams } : {}),
          ...(mergedImages.length > 0 ? { images: mergedImages } : {}),
          ...(renderBlocks.length > 0 ? { blocks: renderBlocks } : {}),
        });
      } else {
        const nodeImages = resolveRenderImages(sess, node.images);
        const nodeBlocks = Array.isArray(node.blocks) && node.blocks.length > 0
          ? resolveRenderBlocks(sess, node.blocks)
          : [];
        sections.push({
          level: node.level,
          heading: node.heading,
          paragraphs: [node.guidance ? `【待补充】${node.guidance}` : '本次不涉及'],
          ...(node.tables?.length > 0 ? { tables: node.tables } : {}),
          ...(nodeImages.length > 0 ? { images: nodeImages } : {}),
          ...(nodeBlocks.length > 0 ? { blocks: nodeBlocks } : {}),
        });
      }
    }
    return {
      session: sess,
      sections,
    };
  }

  /**
   * 面向大模型 `forge_workbench_docgen_sync` 工具的统一入口（严格只读写本地内存会话，零外部写操作）。
   */
  function syncFromAgent(input = {}) {
    runtime.assertActive();
    const action = String(input.action ?? '').trim();
    if (action === 'init_session') {
      if (input.sessionId && sessions.has(String(input.sessionId).trim())) {
        const sid = String(input.sessionId).trim();
        updateProgress(sid, {
          phase: input.phase || 'analyze',
          stepLabel: input.stepLabel || '已关联工作区会话，开始梳理需求',
          docTitle: input.docTitle,
          templateId: input.templateId,
          clarification: input.clarification,
        });
        return getSession(sid);
      }
      const created = createSession({ ...input, fromAgent: true });
      return { ok: true, session: created.session };
    }
    if (action === 'get_session') {
      const sess = resolveSession(input.sessionId || 'latest');
      if (!sess) return { ok: true, session: null };
      return { ok: true, session: serializeSession(sess, now()) };
    }
    if (action === 'update_progress') {
      return updateProgress(input.sessionId || 'latest', { ...input, fromAgent: true });
    }
    if (action === 'set_analysis') {
      return setAnalysisSections(input.sessionId || 'latest', input);
    }
    if (action === 'upsert_analysis_section') {
      return upsertAnalysisSection(input.sessionId || 'latest', input);
    }
    if (action === 'set_outline') {
      const out = updateOutline(input.sessionId || 'latest', input);
      const sess = resolveSession(input.sessionId || 'latest');
      if (sess) {
        sess.activityState = 'running';
        sess.awaitingSendTip = '';
        if (!sess.runStartedAtMs) sess.runStartedAtMs = now();
      }
      return out;
    }
    if (action === 'append_outline_nodes') {
      return appendOutlineNodes(input.sessionId || 'latest', input);
    }
    if (action === 'upsert_chapter') {
      return upsertChapter(input.sessionId || 'latest', input);
    }
    if (action === 'propose_revision') {
      return proposeRevision(input.sessionId || 'latest', input);
    }
    if (action === 'export_snapshot') {
      return exportReviewSnapshot(input.sessionId || 'latest', { scope: input.scope || 'chapter' });
    }
    throw new WorkbenchError(
      ERROR_CODES.BAD_REQUEST,
      `forge_workbench_docgen_sync 不支持的 action: ${action || '(empty)'}`,
    );
  }

  return Object.freeze({
    createSession,
    listSessions,
    getSession,
    setAnalysisSections,
    upsertAnalysisSection,
    updateOutline,
    appendOutlineNodes,
    updateOutlineNode,
    upsertChapter,
    saveManualChapterEdit,
    saveSection,
    proposeRevision,
    applyRevision,
    dismissRevision,
    updateProgress,
    recordDelivery,
    recordLandingSnapshot,
    buildStepTransitionPrompt,
    buildChapterActionPrompt,
    exportReviewSnapshot,
    uploadAsset,
    readAsset,
    buildSectionsForRender,
    syncFromAgent,
    clearAll,
    get size() {
      return sessions.size;
    },
  });
}
