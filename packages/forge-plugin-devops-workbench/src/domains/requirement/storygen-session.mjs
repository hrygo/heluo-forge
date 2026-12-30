/**
 * 智能拆分用户故事 4 步渐进工作区会话状态机（context → skeleton → ac_detail → schedule_commit）。
 *
 * 职责边界：
 *   1. 管理纯内存有界会话（最多 20 个，随插件 dispose 或配置切换自动清理）；
 *   2. 维护需求上下文、未关联/已关联需求条目差集、附件选择、拆分数控制、故事骨架、逐条 AC 富文本与主辅办排期；
 *   3. 支持单条「重新生成」候选预览（propose_revision → 复制/替换），不经用户确认绝不覆盖正文；
 *   4. 执行严格的落库前本地预检（重名、AC 字符数 >= 11 且 HTML <= 10000、上线日期 >= 今日、主辅办分队互斥且经理齐备）；
 *   5. 本模块仅管理内存草稿与提示词生成，真正写回 DOP 必须由用户在右侧 STEP 4 手动点击触发。
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { ERROR_CODES, WorkbenchError } from '../../shared/errors.mjs';

export const MAX_STORYGEN_SESSIONS = 20;
export const MAX_STORIES_PER_SESSION = 30;
export const MIN_AC_PLAIN_CHARS = 11;
export const MAX_AC_HTML_CHARS = 10000;
export const MAX_SUMMARY_CHARS = 500;
export const MAX_AS_A_CHARS = 250;
export const MAX_ACCOUNTING_CHARS = 4000;
export const DEFAULT_STORY_ESTIMATE_MS = 14 * 1000;

export const STORYGEN_PHASES = Object.freeze([
  'context',
  'skeleton',
  'ac_detail',
  'schedule_commit',
]);

export const SPLIT_MODES = Object.freeze([
  'req_items',
  'req_content',
]);

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/u;

function normalizeText(val, maxLen = 2000) {
  const s = String(val ?? '').replace(/\0/gu, '').trim();
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

function escapeHtml(raw) {
  return String(raw ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function stripHtmlToPlainText(html) {
  return String(html ?? '')
    .replace(/<br\s*\/?>/giu, '\n')
    .replace(/<\/(?:p|div|li|h[1-6]|tr)>/giu, '\n')
    .replace(/<[^>]+>/gu, '')
    .replaceAll('&nbsp;', ' ')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replace(/\r\n/gu, '\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
}

export function plainAcToHtml(rawText, acImages = []) {
  const text = String(rawText ?? '').replace(/\0/gu, '').replace(/\r\n/gu, '\n').trim();
  const images = Array.isArray(acImages) ? acImages.filter((im) => im && typeof im === 'object') : [];
  const imgById = new Map(images.map((im) => [String(im.id ?? ''), im]));
  const usedIds = new Set();

  const renderImgTag = (im) => {
    const src = String(im?.remoteFilePath ?? '').trim();
    if (!src) return '';
    const alt = escapeHtml(im.caption || im.fileName || 'AC配图');
    return `<p><img src="${escapeHtml(src)}" alt="${alt}" /></p>`;
  };

  let html = '';
  if (text && /<(?:p|div|ul|ol|li|br|h[1-6])\b/iu.test(text)) {
    html = text;
  } else if (text) {
    const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
    html = lines
      .map((line) => {
        const marker = /^\[\[IMG:([a-zA-Z0-9_-]+)\]\]$/u.exec(line);
        if (marker) {
          const hit = imgById.get(marker[1]);
          if (hit) {
            usedIds.add(hit.id);
            return renderImgTag(hit);
          }
          return '';
        }
        return /^【[^】]{2,20}】$/u.test(line)
          ? `<p><strong>${escapeHtml(line)}</strong></p>`
          : `<p>${escapeHtml(line)}</p>`;
      })
      .filter(Boolean)
      .join('');
  }

  for (const im of images) {
    if (usedIds.has(im.id)) continue;
    const tag = renderImgTag(im);
    if (tag) html += tag;
  }
  return html.slice(0, MAX_AC_HTML_CHARS);
}

export function resolveAcHtmlForCommit(story, uploadedImages = []) {
  const images = Array.isArray(uploadedImages) ? uploadedImages.filter((im) => im && im.id && im.remoteFilePath) : [];
  const imgById = new Map(images.map((im) => [String(im.id), im]));
  const rawHtml = String(story?.descriptionHtml ?? '').trim();

  if (!rawHtml) {
    return plainAcToHtml(story?.acText || '', images);
  }

  const usedIds = new Set();
  const replaced = rawHtml.replace(/<img\b([^>]*)>/giu, (fullTag, attrStr) => {
    const idMatch = /\bdata-img-id\s*=\s*["']([^"']+)["']/iu.exec(attrStr)
      || /\bsrc\s*=\s*["']ac-img:\/\/([^"']+)["']/iu.exec(attrStr);
    if (!idMatch) return fullTag;
    const hit = imgById.get(idMatch[1]);
    if (!hit) return '';
    usedIds.add(hit.id);
    const widthMatch = /\bstyle\s*=\s*["']([^"']*)["']/iu.exec(attrStr);
    let safeWidthStyle = '';
    if (widthMatch) {
      const wProp = /(?:^|;)\s*width\s*:\s*([0-9.]+(?:%|px))/iu.exec(widthMatch[1]);
      if (wProp) safeWidthStyle = ` style="width:${escapeHtml(wProp[1])};max-width:100%;height:auto;"`;
    }
    const alt = escapeHtml(hit.caption || hit.fileName || 'AC配图');
    return `<img src="${escapeHtml(hit.remoteFilePath)}" alt="${alt}"${safeWidthStyle} />`;
  });

  // 当已有富文本 HTML（rawHtml 非空）时，以画布内实际保留的 <img> 为唯一真源，不再把用户已删图片追加回末尾
  return replaced.slice(0, MAX_AC_HTML_CHARS);
}

export function countAcEffectiveChars(acTextOrHtml, acImages = []) {
  const plain = stripHtmlToPlainText(acTextOrHtml)
    .replace(/\[\[IMG:[a-zA-Z0-9_-]+\]\]/gu, '')
    .replace(/详细规则：/gu, '')
    .replace(/界面设计：/gu, '')
    .replace(/\s+/gu, '');
  const htmlImgCount = (String(acTextOrHtml ?? '').match(/<img\b[^>]*>/giu) || []).length;
  const arrImgCount = Array.isArray(acImages) ? acImages.length : 0;
  return plain.length + Math.max(htmlImgCount, arrImgCount);
}

const MAX_STORY_IMAGES = 8;
const MAX_STORY_IMAGE_BYTES = 5 * 1024 * 1024;

function detectStoryImageType(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { mimeType: 'image/png', ext: '.png' };
  }
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mimeType: 'image/jpeg', ext: '.jpg' };
  }
  if (buf.subarray(0, 6).toString('ascii') === 'GIF87a' || buf.subarray(0, 6).toString('ascii') === 'GIF89a') {
    return { mimeType: 'image/gif', ext: '.gif' };
  }
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    return { mimeType: 'image/webp', ext: '.webp' };
  }
  return null;
}

export function formatTodayLocalIso(nowFn = () => Date.now()) {
  const d = new Date(nowFn());
  const y = String(d.getFullYear());
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function normalizePhase(raw, fallback = 'context') {
  const clean = String(raw ?? '').trim();
  return STORYGEN_PHASES.includes(clean) ? clean : fallback;
}

function normalizeSplitMode(raw, fallback = 'req_content') {
  const clean = String(raw ?? '').trim();
  return SPLIT_MODES.includes(clean) ? clean : fallback;
}

function normalizeReqItemRef(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = normalizeText(raw.id ?? raw.iid, 80);
  const code = normalizeText(raw.code, 80);
  const name = normalizeText(raw.name ?? raw.docartname, 200);
  if (!id && !code && !name) return null;
  return {
    id,
    code,
    name: name || code || id,
    version: normalizeText(raw.version ?? raw.docartver, 40),
    initId: normalizeText(raw.initId ?? raw.initid, 80),
    docName: normalizeText(raw.docName ?? raw.docname, 200),
    docVer: normalizeText(raw.docVer ?? raw.docver, 40),
    linkedStoryId: normalizeText(raw.linkedStoryId ?? raw.storyId, 80),
    linkedStoryCode: normalizeText(raw.linkedStoryCode ?? raw.storyCode, 80),
    linkedStoryName: normalizeText(raw.linkedStoryName ?? raw.storyName, 200),
    linked: Boolean(raw.linked || raw.linkedStoryId || raw.storyId),
  };
}

function normalizeTeamRef(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = normalizeText(raw.id, 80);
  if (!id) return null;
  return {
    id,
    name: normalizeText(raw.name, 160) || id,
    parentName: normalizeText(raw.parentName ?? raw.parent?.name, 160),
  };
}

function normalizeUserRef(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const loginCode = normalizeText(raw.loginCode ?? raw.id, 80);
  if (!loginCode) return null;
  return {
    loginCode,
    name: normalizeText(raw.name, 120) || loginCode,
    typeId: normalizeText(raw.typeId ?? raw.type?.id, 40) || 'employee',
  };
}

function normalizeIdNameRef(raw, fallbackId = '', fallbackName = '') {
  if (raw && typeof raw === 'object') {
    const id = normalizeText(raw.id, 80);
    if (id) {
      return {
        id,
        name: normalizeText(raw.name, 120) || fallbackName || id,
      };
    }
  }
  if (typeof raw === 'string' && raw.trim()) {
    return { id: raw.trim(), name: fallbackName || raw.trim() };
  }
  return fallbackId ? { id: fallbackId, name: fallbackName || fallbackId } : null;
}

function normalizeAssistanceList(rawList) {
  if (!Array.isArray(rawList)) return [];
  const out = [];
  for (const item of rawList.slice(0, 12)) {
    if (!item || typeof item !== 'object') continue;
    const team = normalizeTeamRef(item.team);
    const manager = normalizeUserRef(item.manager);
    if (!team && !manager) continue;
    out.push({
      team: team || { id: '', name: '', parentName: '' },
      manager: manager || { loginCode: '', name: '', typeId: 'employee' },
    });
  }
  return out;
}

function normalizeStoryPoint(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0 || num > 100) return null;
  return Math.round(num * 10) / 10;
}

function normalizeDateStr(raw) {
  const s = String(raw ?? '').trim().slice(0, 10);
  return ISO_DATE_RE.test(s) ? s : '';
}

function normalizeStoryItem(input, fallbackKey, defaults = {}) {
  const src = input && typeof input === 'object' ? input : {};
  const storyKey = normalizeText(src.storyKey ?? src.key ?? src.id, 64) || fallbackKey;
  const rawAcText = typeof src.acText === 'string'
    ? src.acText
    : (typeof src.acceptanceCriteria === 'string'
      ? src.acceptanceCriteria
      : (typeof src.description === 'string' ? stripHtmlToPlainText(src.description) : ''));
  const acText = normalizeText(rawAcText, MAX_AC_HTML_CHARS);
  const rawHtml = typeof src.descriptionHtml === 'string' && src.descriptionHtml.trim()
    ? src.descriptionHtml.trim().slice(0, MAX_AC_HTML_CHARS)
    : (typeof src.description === 'string' && /<(?:p|div|ul|ol|li|br)\b/iu.test(src.description)
      ? src.description.trim().slice(0, MAX_AC_HTML_CHARS)
      : plainAcToHtml(acText));

  const reqItems = Array.isArray(src.reqItems)
    ? src.reqItems.map(normalizeReqItemRef).filter(Boolean).slice(0, 40)
    : [];

  const acImages = Array.isArray(src.acImages)
    ? src.acImages
      .filter((im) => im && typeof im === 'object' && im.id)
      .slice(0, MAX_STORY_IMAGES)
      .map((im) => ({
        id: normalizeText(im.id, 64),
        fileName: normalizeText(im.fileName, 160) || 'ac-image.png',
        mimeType: normalizeText(im.mimeType, 60) || 'image/png',
        byteSize: Number(im.byteSize) || 0,
        caption: normalizeText(im.caption, 160),
        dataUrl: typeof im.dataUrl === 'string' ? im.dataUrl : '',
        remoteFilePath: normalizeText(im.remoteFilePath, 400),
      }))
    : [];

  const acCharCount = countAcEffectiveChars(acText || rawHtml, acImages);
  const status = src.status === 'ready' || src.status === 'streaming' || src.status === 'skeleton'
    ? src.status
    : (acCharCount >= MIN_AC_PLAIN_CHARS ? 'ready' : 'skeleton');

  const stripRolePrefix = (val, re) => normalizeText(val, MAX_AS_A_CHARS).replace(re, '').trim();

  return {
    storyKey,
    summary: normalizeText(src.summary ?? src.title, MAX_SUMMARY_CHARS),
    scopeBrief: normalizeText(src.scopeBrief ?? src.scope ?? src.rationale, 1000),
    descAsA: stripRolePrefix(src.descAsA ?? src.roleDescription, /^作为[\s:：，,]*/u),
    descIWant: stripRolePrefix(src.descIWant ?? src.activityDescription, /^我想要[\s:：，,]*/u),
    descSoThat: stripRolePrefix(src.descSoThat ?? src.valueDescription, /^以便于[\s:：，,]*/u),
    acText,
    acImages,
    descriptionHtml: rawHtml,
    acCharCount,
    acHtmlLength: rawHtml.length,
    accountingRule: normalizeText(src.accountingRule, MAX_ACCOUNTING_CHARS),
    reqItems,
    planOnlineDate: normalizeDateStr(src.planOnlineDate ?? defaults.planOnlineDate ?? ''),
    team: normalizeTeamRef(src.team) ?? (defaults.team ? { ...defaults.team } : null),
    manager: normalizeUserRef(src.manager) ?? (defaults.manager ? { ...defaults.manager } : null),
    priority: normalizeIdNameRef(src.priority, defaults.priority?.id || 'medium', defaults.priority?.name || '中'),
    category: normalizeIdNameRef(src.category, defaults.category?.id || 'requirement', defaults.category?.name || '需求类'),
    storyPoint: normalizeStoryPoint(src.storyPoint),
    assistanceStories: normalizeAssistanceList(src.assistanceStories),
    selected: src.selected !== false,
    status,
    commitStatus: ['idle', 'creating', 'created', 'failed'].includes(src.commitStatus) ? src.commitStatus : 'idle',
    createdStoryId: normalizeText(src.createdStoryId, 80),
    createdStoryCode: normalizeText(src.createdStoryCode, 80),
    createdPortalUrl: normalizeText(src.createdPortalUrl, 400),
    commitError: normalizeText(src.commitError, 400),
    pendingRevision: src.pendingRevision && typeof src.pendingRevision === 'object' ? { ...src.pendingRevision } : null,
    updatedAt: Number.isFinite(src.updatedAt) ? src.updatedAt : Date.now(),
  };
}

/**
 * 对单个故事执行落库前规则校验（对齐 StoryResource.createMainStory 与前端 AddStory 强校验）。
 *
 * @param {object} story
 * @param {{ existingSummarySet: Set<string>, batchSummaryCounts: Map<string, number>, todayIso: string, requireSchedule?: boolean }} ctx
 */
export function validateStoryForCommit(story, {
  existingSummarySet = new Set(),
  batchSummaryCounts = new Map(),
  todayIso = formatTodayLocalIso(),
  requireSchedule = true,
} = {}) {
  const issues = [];
  const summary = String(story?.summary ?? '').trim();
  const normalizedSummary = summary.toLowerCase();

  if (!summary) {
    issues.push({ field: 'summary', message: '用户故事名称不能为空' });
  } else if (summary.length > MAX_SUMMARY_CHARS) {
    issues.push({ field: 'summary', message: `用户故事名称不能超过 ${MAX_SUMMARY_CHARS} 个字符` });
  } else {
    if (existingSummarySet.has(normalizedSummary)) {
      issues.push({ field: 'summary', message: '与当前需求下已有用户故事重名，请修改标题' });
    }
    if ((batchSummaryCounts.get(normalizedSummary) || 0) > 1) {
      issues.push({ field: 'summary', message: '与本次待拆分的其他用户故事重名，请区分标题' });
    }
  }

  if (String(story?.descAsA ?? '').length > MAX_AS_A_CHARS) {
    issues.push({ field: 'descAsA', message: `「作为」不能超过 ${MAX_AS_A_CHARS} 个字符` });
  }
  if (String(story?.descIWant ?? '').length > MAX_AS_A_CHARS) {
    issues.push({ field: 'descIWant', message: `「我想要」不能超过 ${MAX_AS_A_CHARS} 个字符` });
  }
  if (String(story?.descSoThat ?? '').length > MAX_AS_A_CHARS) {
    issues.push({ field: 'descSoThat', message: `「以便于」不能超过 ${MAX_AS_A_CHARS} 个字符` });
  }

  const INTERNAL_KEY_LEAK_RE = /\b(?:st-\d+|stg_[a-z0-9]{6,})\b/iu;
  const UNRESOLVED_PLACEHOLDER_RE = /(?:【\s*待(?:业务|技术|后续)?确认\s*】|\[\s*待(?:业务|技术|后续)?确认\s*\]|[（(]\s*(?:归属)?待(?:业务|技术|后续)?确认\s*[)）]|待业务确认|\bTBD\b)/iu;

  if (INTERNAL_KEY_LEAK_RE.test(summary)) {
    issues.push({
      field: 'summary',
      message: '标题包含工作区内部临时编号（如 st-1），落库后不可读，请改为明确的业务标题',
    });
  }

  const acHtml = story?.descriptionHtml || plainAcToHtml(story?.acText || '', story?.acImages || []);
  const acPlain = String(story?.acText || '').trim() || acHtml.replace(/<[^>]+>/gu, ' ').trim();
  const acChars = countAcEffectiveChars(story?.acText || acHtml, story?.acImages || []);
  if (acChars < MIN_AC_PLAIN_CHARS) {
    issues.push({ field: 'acText', message: `AC 有效内容至少需要 ${MIN_AC_PLAIN_CHARS} 个字符（当前 ${acChars} 字）` });
  }
  if (acHtml.length > MAX_AC_HTML_CHARS) {
    issues.push({ field: 'acText', message: `AC 富文本长度超出 ${MAX_AC_HTML_CHARS} 字符上限` });
  }
  if (INTERNAL_KEY_LEAK_RE.test(acPlain)) {
    issues.push({
      field: 'acText',
      message: 'AC 包含工作区内部临时编号（如 st-1/st-2），落库后研发与研发智能体无法识别，请替换为明确的故事标题或业务能力名称',
    });
  }
  if (UNRESOLVED_PLACEHOLDER_RE.test(acPlain)) {
    issues.push({
      field: 'acText',
      message: 'AC 存在未确认占位词（如【待确认】/待业务确认/TBD），请先与用户澄清拍板或改为可执行的默认/可配置策略',
    });
  }
  if (String(story?.accountingRule ?? '').length > MAX_ACCOUNTING_CHARS) {
    issues.push({ field: 'accountingRule', message: `会计准则不能超过 ${MAX_ACCOUNTING_CHARS} 个字符` });
  }

  if (requireSchedule) {
    const mainTeamId = String(story?.team?.id ?? '').trim();
    if (!mainTeamId) {
      issues.push({ field: 'team', message: '请选择主办分队' });
    }
    const mainMgrCode = String(story?.manager?.loginCode ?? '').trim();
    if (!mainMgrCode) {
      issues.push({ field: 'manager', message: '请选择主办开发经理' });
    } else if (story?.manager?.typeId && story.manager.typeId !== 'employee') {
      issues.push({ field: 'manager', message: '主办开发经理必须为正式员工（employee）' });
    }

    const planDate = normalizeDateStr(story?.planOnlineDate);
    if (story?.planOnlineDate && !planDate) {
      issues.push({ field: 'planOnlineDate', message: '计划上线时间格式必须为 yyyy-MM-dd' });
    } else if (planDate && planDate < todayIso) {
      issues.push({ field: 'planOnlineDate', message: `计划上线时间（${planDate}）不能早于今天（${todayIso}）` });
    }

    const seenAssistTeams = new Set();
    const assistList = Array.isArray(story?.assistanceStories) ? story.assistanceStories : [];
    for (let i = 0; i < assistList.length; i += 1) {
      const as = assistList[i];
      const aTeamId = String(as?.team?.id ?? '').trim();
      const aMgrCode = String(as?.manager?.loginCode ?? '').trim();
      if (!aTeamId && !aMgrCode) continue;
      if (!aTeamId) {
        issues.push({ field: `assistanceStories.${i}.team`, message: `第 ${i + 1} 条辅办缺少分队` });
      }
      if (!aMgrCode) {
        issues.push({ field: `assistanceStories.${i}.manager`, message: `第 ${i + 1} 条辅办缺少开发经理` });
      }
      if (aTeamId && mainTeamId && aTeamId === mainTeamId) {
        issues.push({ field: `assistanceStories.${i}.team`, message: `第 ${i + 1} 条辅办分队不能与主办分队相同` });
      }
      if (aTeamId && seenAssistTeams.has(aTeamId)) {
        issues.push({ field: `assistanceStories.${i}.team`, message: `第 ${i + 1} 条辅办分队重复` });
      }
      if (aTeamId) seenAssistTeams.add(aTeamId);
      if (as?.manager?.typeId && as.manager.typeId !== 'employee') {
        issues.push({ field: `assistanceStories.${i}.manager`, message: `第 ${i + 1} 条辅办开发经理必须为正式员工（employee）` });
      }
    }
  }

  return issues;
}

/**
 * 创建智能拆分用户故事会话状态管理器。
 *
 * @param {{ runtime: object, now?: () => number, logger?: Function }} options
 */
export function createStorygenSessionManager({ runtime, now = () => Date.now(), logger } = {}) {
  /** @type {Map<string, object>} */
  const sessions = new Map();
  let latestSessionId = '';
  let snapshotRootDir = '';

  function ensureSnapshotDir(sessionId) {
    if (!snapshotRootDir) {
      snapshotRootDir = mkdtempSync(join(os.tmpdir(), 'heluo-wb-storygen-'));
    }
    const dir = join(snapshotRootDir, String(sessionId || 'default').replace(/[^A-Za-z0-9_-]/gu, '_'));
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  function cleanupAll() {
    sessions.clear();
    latestSessionId = '';
    if (snapshotRootDir) {
      try {
        if (existsSync(snapshotRootDir)) {
          rmSync(snapshotRootDir, { recursive: true, force: true });
        }
      } catch {
        // 忽略清理竞争
      }
      snapshotRootDir = '';
    }
  }

  if (typeof runtime?.onReset === 'function') {
    runtime.onReset(cleanupAll);
  }

  function evictOverflowIfNeeded() {
    if (sessions.size < MAX_STORYGEN_SESSIONS) return;
    let oldestKey = '';
    let oldestTs = Number.POSITIVE_INFINITY;
    for (const [sid, sess] of sessions.entries()) {
      if (sess.updatedAt < oldestTs) {
        oldestTs = sess.updatedAt;
        oldestKey = sid;
      }
    }
    if (oldestKey) {
      sessions.delete(oldestKey);
      if (latestSessionId === oldestKey) latestSessionId = '';
    }
  }

  function resolveSession(sessionId, { allowLatest = true } = {}) {
    const clean = String(sessionId ?? '').trim();
    if (!clean || clean === 'latest') {
      if (allowLatest && latestSessionId && sessions.has(latestSessionId)) {
        return sessions.get(latestSessionId);
      }
      throw new WorkbenchError(ERROR_CODES.NOT_FOUND, '未找到活跃的故事拆分工作区会话，请先从需求列表打开「拆解用户故事」。');
    }
    const found = sessions.get(clean);
    if (!found) {
      throw new WorkbenchError(ERROR_CODES.NOT_FOUND, `故事拆分会话不存在或已重置: ${clean}`);
    }
    return found;
  }

  function computeCoverageAndIssues(sess) {
    const existingSet = new Set(
      (sess.existingStories || [])
        .map((s) => String(s.summary ?? '').trim().toLowerCase())
        .filter(Boolean),
    );
    const activeStories = (sess.stories || []).filter((s) => s.selected !== false);
    const batchCounts = new Map();
    for (const st of activeStories) {
      const k = String(st.summary ?? '').trim().toLowerCase();
      if (k) batchCounts.set(k, (batchCounts.get(k) || 0) + 1);
    }

    const todayIso = formatTodayLocalIso(now);
    const storyValidation = {};
    let skeletonIssueCount = 0;
    let acIssueCount = 0;
    let commitIssueCount = 0;

    for (const st of sess.stories || []) {
      if (st.selected === false) {
        storyValidation[st.storyKey] = { skeletonIssues: [], acIssues: [], commitIssues: [] };
        continue;
      }
      const allCommitIssues = validateStoryForCommit(st, {
        existingSummarySet: existingSet,
        batchSummaryCounts: batchCounts,
        todayIso,
        requireSchedule: true,
      });
      const skeletonIssues = allCommitIssues.filter((i) => i.field === 'summary' || i.field.startsWith('desc'));
      const acIssues = allCommitIssues.filter((i) => i.field === 'summary' || i.field.startsWith('desc') || i.field === 'acText' || i.field === 'accountingRule');
      storyValidation[st.storyKey] = {
        skeletonIssues,
        acIssues,
        commitIssues: allCommitIssues,
      };
      if (skeletonIssues.length > 0) skeletonIssueCount += 1;
      if (acIssues.length > 0) acIssueCount += 1;
      if (allCommitIssues.length > 0) commitIssueCount += 1;
    }

    // 计算条目覆盖率
    const selectedItemIds = new Set(sess.selectedReqItemIds || []);
    const coveredItemIds = new Set();
    for (const st of activeStories) {
      for (const item of st.reqItems || []) {
        const key = item.id || item.initId || item.code;
        if (key) coveredItemIds.add(key);
      }
    }
    const uncoveredReqItems = (sess.availableReqItems || []).filter((item) => {
      const key = item.id || item.initId || item.code;
      return selectedItemIds.has(key) && !coveredItemIds.has(key);
    });

    const totalStories = sess.stories.length;
    const selectedCount = activeStories.length;
    const acReadyCount = activeStories.filter((s) => countAcEffectiveChars(s.acText || s.descriptionHtml) >= MIN_AC_PLAIN_CHARS).length;
    const createdCount = sess.stories.filter((s) => s.commitStatus === 'created').length;
    const failedCount = sess.stories.filter((s) => s.commitStatus === 'failed').length;

    const canEnterStep2 = sess.mode === 'req_items'
      ? (sess.selectedReqItemIds.length > 0 || sess.availableReqItems.length === 0)
      : true;
    const canEnterStep3 = selectedCount > 0 && skeletonIssueCount === 0;
    const canEnterStep4 = selectedCount > 0 && acIssueCount === 0 && acReadyCount === selectedCount;
    const canCommit = Boolean(sess.controlCheck?.allowed !== false)
      && selectedCount > 0
      && commitIssueCount === 0
      && activeStories.some((s) => s.commitStatus !== 'created');

    return {
      todayIso,
      storyValidation,
      uncoveredReqItems,
      counts: {
        totalStories,
        selectedCount,
        acReadyCount,
        createdCount,
        failedCount,
        skeletonIssueCount,
        acIssueCount,
        commitIssueCount,
      },
      gates: {
        canEnterStep2,
        canEnterStep3,
        canEnterStep4,
        canCommit,
      },
    };
  }

  function snapshotSession(sess) {
    const analysis = computeCoverageAndIssues(sess);
    const total = analysis.counts.selectedCount || sess.targetCount || 0;
    const done = sess.phase === 'ac_detail'
      ? analysis.counts.acReadyCount
      : (sess.phase === 'schedule_commit' ? analysis.counts.createdCount : sess.stories.length);
    const percent = sess.progress.done
      ? 100
      : (total > 0 ? Math.min(99, Math.round((done / Math.max(1, total)) * 100)) : (sess.progress.percent || 0));

    return {
      sessionId: sess.sessionId,
      revisionSeq: sess.revisionSeq,
      createdAt: sess.createdAt,
      updatedAt: sess.updatedAt,
      requirementId: sess.requirementId,
      requirementNo: sess.requirementNo,
      requirementName: sess.requirementName,
      requirementMeta: { ...sess.requirementMeta },
      controlCheck: { ...sess.controlCheck },
      phase: sess.phase,
      mode: sess.mode,
      targetCountMode: sess.targetCountMode,
      targetCount: sess.targetCount,
      extraInstruction: sess.extraInstruction,
      availableReqItems: sess.availableReqItems.map((it) => ({ ...it })),
      selectedReqItemIds: [...sess.selectedReqItemIds],
      existingStories: sess.existingStories.map((st) => ({ ...st })),
      attachments: sess.attachments.map((att) => ({ ...att })),
      selectedAttachmentIds: [...sess.selectedAttachmentIds],
      defaultSchedule: {
        planOnlineDate: sess.defaultSchedule.planOnlineDate,
        team: sess.defaultSchedule.team ? { ...sess.defaultSchedule.team } : null,
        manager: sess.defaultSchedule.manager ? { ...sess.defaultSchedule.manager } : null,
        priority: sess.defaultSchedule.priority ? { ...sess.defaultSchedule.priority } : null,
        category: sess.defaultSchedule.category ? { ...sess.defaultSchedule.category } : null,
      },
      stories: sess.stories.map((st) => ({
        ...st,
        acImages: (st.acImages || []).map((im) => ({ ...im })),
        reqItems: (st.reqItems || []).map((ri) => ({ ...ri })),
        team: st.team ? { ...st.team } : null,
        manager: st.manager ? { ...st.manager } : null,
        priority: st.priority ? { ...st.priority } : null,
        category: st.category ? { ...st.category } : null,
        assistanceStories: (st.assistanceStories || []).map((a) => ({
          team: a.team ? { ...a.team } : null,
          manager: a.manager ? { ...a.manager } : null,
        })),
        pendingRevision: st.pendingRevision ? { ...st.pendingRevision } : null,
        validation: analysis.storyValidation[st.storyKey] || { skeletonIssues: [], acIssues: [], commitIssues: [] },
      })),
      uncoveredReqItems: analysis.uncoveredReqItems.map((it) => ({ ...it })),
      overlaps: [...sess.overlaps],
      egmReview: { ...sess.egmReview },
      counts: analysis.counts,
      gates: analysis.gates,
      todayIso: analysis.todayIso,
      progress: {
        ...sess.progress,
        percent,
        remainingEstMs: sess.progress.syncing && total > done ? (total - done) * DEFAULT_STORY_ESTIMATE_MS : 0,
      },
    };
  }

  function touch(sess) {
    sess.revisionSeq += 1;
    sess.updatedAt = now();
  }

  function createSession(input = {}) {
    const reqId = normalizeText(input.requirementId, 80);
    if (!reqId) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '创建故事拆分会话缺少 requirementId');
    }

    // 若同一需求已存在未提交完成的会话且未强制新建，则直接复用（避免切页签丢进度）
    if (!input.forceNew) {
      for (const existing of sessions.values()) {
        if (existing.requirementId === reqId) {
          latestSessionId = existing.sessionId;
          // 可刷新最新上下文元数据但不冲掉用户已编辑的故事草稿
          if (Array.isArray(input.existingStories) && input.existingStories.length > 0) {
            existing.existingStories = input.existingStories.slice(0, 200).map((s) => ({
              id: normalizeText(s.id, 80),
              code: normalizeText(s.code, 60),
              summary: normalizeText(s.summary, 300),
              stateName: normalizeText(s.stateName ?? s.state?.name, 60),
              teamName: normalizeText(s.teamName ?? s.team?.name, 120),
              managerName: normalizeText(s.managerName ?? s.manager?.name, 100),
              planOnlineDate: normalizeDateStr(s.planOnlineDate),
            }));
          }
          if (input.controlCheck && typeof input.controlCheck === 'object') {
            existing.controlCheck = {
              allowed: input.controlCheck.allowed !== false,
              reason: normalizeText(input.controlCheck.reason, 300),
            };
          }
          touch(existing);
          return { ok: true, reused: true, session: snapshotSession(existing) };
        }
      }
    }

    evictOverflowIfNeeded();
    const sessionId = `stg_${randomBytes(6).toString('hex')}`;
    const ts = now();

    const availableReqItems = Array.isArray(input.availableReqItems)
      ? input.availableReqItems.map(normalizeReqItemRef).filter(Boolean).slice(0, 200)
      : [];
    const unlinkedIds = availableReqItems
      .filter((it) => !it.linked)
      .map((it) => it.id || it.initId || it.code)
      .filter(Boolean);

    const hasUnlinkedItems = unlinkedIds.length > 0;
    const defaultMode = input.mode
      ? normalizeSplitMode(input.mode, hasUnlinkedItems ? 'req_items' : 'req_content')
      : (hasUnlinkedItems ? 'req_items' : 'req_content');

    const defaultTeam = normalizeTeamRef(input.defaultTeam);
    const defaultManager = normalizeUserRef(input.defaultManager);
    const defaultPlanDate = normalizeDateStr(input.defaultPlanOnlineDate);

    const sess = {
      sessionId,
      revisionSeq: 1,
      createdAt: ts,
      updatedAt: ts,
      requirementId: reqId,
      requirementNo: normalizeText(input.requirementNo, 80),
      requirementName: normalizeText(input.requirementName, 300) || reqId,
      requirementMeta: {
        stageName: normalizeText(input.requirementMeta?.stageName, 80),
        stateName: normalizeText(input.requirementMeta?.stateName, 80),
        modeName: normalizeText(input.requirementMeta?.modeName, 80),
        managerName: normalizeText(input.requirementMeta?.managerName, 100),
        businessOwnerName: normalizeText(input.requirementMeta?.businessOwnerName, 100),
        portalUrl: normalizeText(input.requirementMeta?.portalUrl, 400),
        backgroundSummary: normalizeText(input.requirementMeta?.backgroundSummary, 1000),
        descriptionSummary: normalizeText(input.requirementMeta?.descriptionSummary, 1000),
      },
      controlCheck: {
        allowed: input.controlCheck?.allowed !== false,
        reason: normalizeText(input.controlCheck?.reason, 300),
      },
      phase: normalizePhase(input.phase, 'context'),
      mode: defaultMode,
      targetCountMode: input.targetCountMode === 'fixed' ? 'fixed' : 'auto',
      targetCount: Math.max(1, Math.min(15, Number(input.targetCount) || (hasUnlinkedItems ? Math.min(8, Math.max(1, unlinkedIds.length)) : 4))),
      extraInstruction: normalizeText(input.extraInstruction, 1000),
      availableReqItems,
      selectedReqItemIds: Array.isArray(input.selectedReqItemIds)
        ? input.selectedReqItemIds.map((id) => normalizeText(id, 80)).filter(Boolean)
        : unlinkedIds,
      existingStories: Array.isArray(input.existingStories)
        ? input.existingStories.slice(0, 200).map((s) => ({
          id: normalizeText(s.id, 80),
          code: normalizeText(s.code, 60),
          summary: normalizeText(s.summary, 300),
          stateName: normalizeText(s.stateName ?? s.state?.name, 60),
          teamName: normalizeText(s.teamName ?? s.team?.name, 120),
          managerName: normalizeText(s.managerName ?? s.manager?.name, 100),
          planOnlineDate: normalizeDateStr(s.planOnlineDate),
        }))
        : [],
      attachments: Array.isArray(input.attachments)
        ? input.attachments.slice(0, 60).map((a) => ({
          id: normalizeText(a.id, 80),
          fileName: normalizeText(a.fileName, 240),
          type: normalizeText(a.type, 40),
          fileSize: Number(a.fileSize) || 0,
          uploadDate: normalizeText(a.uploadDate, 40),
        })).filter((a) => a.id)
        : [],
      selectedAttachmentIds: Array.isArray(input.selectedAttachmentIds)
        ? input.selectedAttachmentIds.map((id) => normalizeText(id, 80)).filter(Boolean)
        : (Array.isArray(input.attachments)
          ? input.attachments
            .filter((a) => a && /\.(?:docx?|pdf)$/iu.test(String(a.fileName || '').trim()))
            .slice(0, 3)
            .map((a) => normalizeText(a.id, 80))
            .filter(Boolean)
          : []),
      defaultSchedule: {
        planOnlineDate: defaultPlanDate,
        team: defaultTeam,
        manager: defaultManager,
        priority: normalizeIdNameRef(input.defaultPriority, 'medium', '中'),
        category: normalizeIdNameRef(input.defaultCategory, 'requirement', '需求类'),
      },
      stories: [],
      overlaps: [],
      egmReview: {
        status: 'idle',
        skeletonStatus: 'idle',
        acStatus: 'idle',
        reviewedAt: 0,
        summary: '',
        findingsCount: 0,
      },
      progress: {
        activityState: 'idle',
        pendingPhase: '',
        syncing: false,
        done: false,
        stepLabel: '待选择拆分范围',
        activeStoryKey: '',
        percent: 0,
      },
    };

    sessions.set(sessionId, sess);
    latestSessionId = sessionId;
    logger?.('workbench.storygen.session_created', {
      sessionId,
      mode: sess.mode,
      availableReqItems: availableReqItems.length,
      unlinkedReqItems: unlinkedIds.length,
      existingStories: sess.existingStories.length,
    });
    return { ok: true, reused: false, session: snapshotSession(sess) };
  }

  function listSessions() {
    const items = [...sessions.values()]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((s) => ({
        sessionId: s.sessionId,
        requirementId: s.requirementId,
        requirementNo: s.requirementNo,
        requirementName: s.requirementName,
        phase: s.phase,
        mode: s.mode,
        storyCount: s.stories.length,
        updatedAt: s.updatedAt,
      }));
    return { ok: true, latestSessionId, items };
  }

  function getSession(sessionId, { sinceSeq = 0 } = {}) {
    const sess = resolveSession(sessionId);
    if (sinceSeq > 0 && sess.revisionSeq <= sinceSeq) {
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
      session: snapshotSession(sess),
    };
  }

  function updateContext(sessionId, input = {}) {
    const sess = resolveSession(sessionId);
    if (input.mode !== undefined) {
      sess.mode = normalizeSplitMode(input.mode, sess.mode);
    }
    if (input.targetCountMode !== undefined) {
      sess.targetCountMode = input.targetCountMode === 'fixed' ? 'fixed' : 'auto';
    }
    if (input.targetCount !== undefined) {
      const n = Number(input.targetCount);
      if (Number.isFinite(n)) {
        sess.targetCount = Math.max(1, Math.min(15, Math.round(n)));
      }
    }
    if (input.extraInstruction !== undefined) {
      sess.extraInstruction = normalizeText(input.extraInstruction, 1000);
    }
    if (Array.isArray(input.selectedReqItemIds)) {
      sess.selectedReqItemIds = [...new Set(input.selectedReqItemIds.map((id) => normalizeText(id, 80)).filter(Boolean))];
    }
    if (Array.isArray(input.selectedAttachmentIds)) {
      sess.selectedAttachmentIds = [...new Set(input.selectedAttachmentIds.map((id) => normalizeText(id, 80)).filter(Boolean))];
    }
    if (input.phase !== undefined) {
      sess.phase = normalizePhase(input.phase, sess.phase);
    }
    touch(sess);
    return { ok: true, session: snapshotSession(sess) };
  }

  function addManualStory(sessionId, input = {}) {
    const sess = resolveSession(sessionId);
    if (sess.stories.length >= MAX_STORIES_PER_SESSION) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `单次拆分最多支持 ${MAX_STORIES_PER_SESSION} 个用户故事`);
    }
    const nextIdx = sess.stories.length + 1;
    let candidateKey = `st-${nextIdx}`;
    const usedKeys = new Set(sess.stories.map((s) => s.storyKey));
    let seq = nextIdx;
    while (usedKeys.has(candidateKey)) {
      seq += 1;
      candidateKey = `st-${seq}`;
    }
    const created = normalizeStoryItem(
      {
        summary: input.summary || `新用户故事 ${seq}`,
        scopeBrief: input.scopeBrief || '',
        descAsA: input.descAsA || '',
        descIWant: input.descIWant || '',
        descSoThat: input.descSoThat || '',
        acText: input.acText || '',
        reqItems: input.reqItems || [],
      },
      candidateKey,
      sess.defaultSchedule,
    );
    sess.stories.push(created);
    touch(sess);
    return { ok: true, storyKey: created.storyKey, session: snapshotSession(sess) };
  }

  function removeStory(sessionId, storyKey) {
    const sess = resolveSession(sessionId);
    const key = normalizeText(storyKey, 64);
    const idx = sess.stories.findIndex((s) => s.storyKey === key);
    if (idx === -1) {
      throw new WorkbenchError(ERROR_CODES.NOT_FOUND, `故事不存在: ${key}`);
    }
    if (sess.stories[idx].commitStatus === 'created') {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '已创建到 DOP 的用户故事不可移除');
    }
    sess.stories.splice(idx, 1);
    touch(sess);
    return { ok: true, session: snapshotSession(sess) };
  }

  function saveManualStory(sessionId, storyKey, patch = {}) {
    const sess = resolveSession(sessionId);
    const key = normalizeText(storyKey, 64);
    const idx = sess.stories.findIndex((s) => s.storyKey === key);
    if (idx === -1) {
      throw new WorkbenchError(ERROR_CODES.NOT_FOUND, `故事不存在: ${key}`);
    }
    const prev = sess.stories[idx];
    if (prev.commitStatus === 'created') {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '该用户故事已创建至 DOP，不允许再修改草稿');
    }

    const merged = {
      ...prev,
      ...(patch.summary !== undefined ? { summary: patch.summary } : {}),
      ...(patch.scopeBrief !== undefined ? { scopeBrief: patch.scopeBrief } : {}),
      ...(patch.descAsA !== undefined ? { descAsA: patch.descAsA } : {}),
      ...(patch.descIWant !== undefined ? { descIWant: patch.descIWant } : {}),
      ...(patch.descSoThat !== undefined ? { descSoThat: patch.descSoThat } : {}),
      ...(patch.acText !== undefined ? { acText: patch.acText, descriptionHtml: '' } : {}),
      ...(patch.descriptionHtml !== undefined ? { descriptionHtml: patch.descriptionHtml } : {}),
      ...(patch.accountingRule !== undefined ? { accountingRule: patch.accountingRule } : {}),
      ...(patch.reqItems !== undefined ? { reqItems: patch.reqItems } : {}),
      ...(patch.planOnlineDate !== undefined ? { planOnlineDate: patch.planOnlineDate } : {}),
      ...(patch.team !== undefined ? { team: patch.team } : {}),
      ...(patch.manager !== undefined ? { manager: patch.manager } : {}),
      ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
      ...(patch.category !== undefined ? { category: patch.category } : {}),
      ...(patch.storyPoint !== undefined ? { storyPoint: patch.storyPoint } : {}),
      ...(patch.assistanceStories !== undefined ? { assistanceStories: patch.assistanceStories } : {}),
      ...(patch.selected !== undefined ? { selected: Boolean(patch.selected) } : {}),
      // 修改后重置失败态便于重试
      commitStatus: prev.commitStatus === 'failed' ? 'idle' : prev.commitStatus,
      commitError: prev.commitStatus === 'failed' ? '' : prev.commitError,
    };
    sess.stories[idx] = normalizeStoryItem(merged, prev.storyKey, sess.defaultSchedule);
    touch(sess);
    return { ok: true, storyKey: prev.storyKey, session: snapshotSession(sess) };
  }

  function addStoryImage(sessionId, storyKey, { buffer, fileName = '', caption = '' } = {}) {
    const sess = resolveSession(sessionId);
    const key = normalizeText(storyKey, 64);
    const idx = sess.stories.findIndex((s) => s.storyKey === key);
    if (idx === -1) {
      throw new WorkbenchError(ERROR_CODES.NOT_FOUND, `故事不存在: ${key}`);
    }
    const st = sess.stories[idx];
    if (st.commitStatus === 'created') {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '该用户故事已创建至 DOP，禁止修改配图');
    }
    const existingImages = Array.isArray(st.acImages) ? st.acImages : [];
    if (existingImages.length >= MAX_STORY_IMAGES) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `单条故事最多附带 ${MAX_STORY_IMAGES} 张图片`);
    }
    const rawBuf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer ?? []);
    if (rawBuf.length === 0) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '上传图片内容为空');
    }
    if (rawBuf.length > MAX_STORY_IMAGE_BYTES) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '单张图片不能超过 5 MB');
    }
    const detected = detectStoryImageType(rawBuf);
    if (!detected) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '仅支持 PNG / JPEG / GIF / WebP 格式图片');
    }
    const imgId = `img_${randomBytes(4).toString('hex')}`;
    const cleanName = normalizeText(fileName, 140) || `ac-${imgId}${detected.ext}`;
    const imgItem = {
      id: imgId,
      fileName: cleanName,
      mimeType: detected.mimeType,
      byteSize: rawBuf.length,
      caption: normalizeText(caption, 160),
      dataUrl: `data:${detected.mimeType};base64,${rawBuf.toString('base64')}`,
      remoteFilePath: '',
    };
    sess.stories[idx] = normalizeStoryItem(
      { ...st, acImages: [...existingImages, imgItem] },
      st.storyKey,
      sess.defaultSchedule,
    );
    touch(sess);
    return { ok: true, storyKey: key, image: { ...imgItem }, session: snapshotSession(sess) };
  }

  function removeStoryImage(sessionId, storyKey, imageId) {
    const sess = resolveSession(sessionId);
    const key = normalizeText(storyKey, 64);
    const targetId = normalizeText(imageId, 64);
    const idx = sess.stories.findIndex((s) => s.storyKey === key);
    if (idx === -1) {
      throw new WorkbenchError(ERROR_CODES.NOT_FOUND, `故事不存在: ${key}`);
    }
    const st = sess.stories[idx];
    if (st.commitStatus === 'created') {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '该用户故事已创建至 DOP，禁止删除配图');
    }
    const nextImages = (st.acImages || []).filter((im) => im.id !== targetId);
    const nextAcText = String(st.acText || '').replace(new RegExp(`\\n?\\[\\[IMG:${targetId}\\]\\]`, 'gu'), '').trim();
    const nextDescHtml = String(st.descriptionHtml || '')
      .replace(new RegExp(`<img\\b[^>]*(?:data-img-id=["']${targetId}["']|src=["']ac-img://${targetId}["'])[^>]*>`, 'giu'), '')
      .trim();
    sess.stories[idx] = normalizeStoryItem(
      { ...st, acImages: nextImages, acText: nextAcText, descriptionHtml: nextDescHtml },
      st.storyKey,
      sess.defaultSchedule,
    );
    touch(sess);
    return { ok: true, storyKey: key, imageId: targetId, session: snapshotSession(sess) };
  }

  function recordStoryImageRemotePath(sessionId, storyKey, imageId, remoteFilePath) {
    const sess = resolveSession(sessionId);
    const st = sess.stories.find((s) => s.storyKey === normalizeText(storyKey, 64));
    if (!st || !Array.isArray(st.acImages)) return;
    const hit = st.acImages.find((im) => im.id === imageId);
    if (hit) {
      hit.remoteFilePath = normalizeText(remoteFilePath, 400);
      touch(sess);
    }
  }

  function batchAssignSchedule(sessionId, input = {}) {
    const sess = resolveSession(sessionId);
    const applyPlanDate = input.planOnlineDate !== undefined;
    const applyTeam = input.team !== undefined;
    const applyManager = input.manager !== undefined;
    const applyPriority = input.priority !== undefined;
    const applyCategory = input.category !== undefined;
    const onlyEmpty = Boolean(input.onlyEmpty);
    const targetKeys = Array.isArray(input.storyKeys) && input.storyKeys.length > 0
      ? new Set(input.storyKeys.map((k) => normalizeText(k, 64)))
      : null;

    const nextDate = applyPlanDate ? normalizeDateStr(input.planOnlineDate) : '';
    const nextTeam = applyTeam ? normalizeTeamRef(input.team) : null;
    const nextManager = applyManager ? normalizeUserRef(input.manager) : null;
    const nextPriority = applyPriority ? normalizeIdNameRef(input.priority, 'medium', '中') : null;
    const nextCategory = applyCategory ? normalizeIdNameRef(input.category, 'requirement', '需求类') : null;

    if (applyPlanDate && nextDate) sess.defaultSchedule.planOnlineDate = nextDate;
    if (applyTeam && nextTeam) sess.defaultSchedule.team = nextTeam;
    if (applyManager && nextManager) sess.defaultSchedule.manager = nextManager;
    if (applyPriority && nextPriority) sess.defaultSchedule.priority = nextPriority;
    if (applyCategory && nextCategory) sess.defaultSchedule.category = nextCategory;

    let updatedCount = 0;
    for (let i = 0; i < sess.stories.length; i += 1) {
      const st = sess.stories[i];
      if (st.selected === false || st.commitStatus === 'created') continue;
      if (targetKeys && !targetKeys.has(st.storyKey)) continue;

      const patch = { ...st };
      let changed = false;
      if (applyPlanDate && (!onlyEmpty || !st.planOnlineDate)) {
        patch.planOnlineDate = nextDate;
        changed = true;
      }
      if (applyTeam && nextTeam && (!onlyEmpty || !st.team?.id)) {
        patch.team = { ...nextTeam };
        // 主办分队变化时剔除与其同名的辅办条目避免校验冲突
        patch.assistanceStories = (st.assistanceStories || []).filter((a) => a.team?.id !== nextTeam.id);
        changed = true;
      }
      if (applyManager && nextManager && (!onlyEmpty || !st.manager?.loginCode)) {
        patch.manager = { ...nextManager };
        changed = true;
      }
      if (applyPriority && nextPriority && (!onlyEmpty || !st.priority?.id)) {
        patch.priority = { ...nextPriority };
        changed = true;
      }
      if (applyCategory && nextCategory && (!onlyEmpty || !st.category?.id)) {
        patch.category = { ...nextCategory };
        changed = true;
      }
      if (changed) {
        if (patch.commitStatus === 'failed') {
          patch.commitStatus = 'idle';
          patch.commitError = '';
        }
        sess.stories[i] = normalizeStoryItem(patch, st.storyKey, sess.defaultSchedule);
        updatedCount += 1;
      }
    }
    touch(sess);
    return { ok: true, updatedCount, session: snapshotSession(sess) };
  }

  function applyRevision(sessionId, storyKey) {
    const sess = resolveSession(sessionId);
    const key = normalizeText(storyKey, 64);
    const idx = sess.stories.findIndex((s) => s.storyKey === key);
    if (idx === -1) {
      throw new WorkbenchError(ERROR_CODES.NOT_FOUND, `故事不存在: ${key}`);
    }
    const st = sess.stories[idx];
    const rev = st.pendingRevision;
    if (!rev) {
      throw new WorkbenchError(ERROR_CODES.NOT_FOUND, '当前故事没有待采纳的候选修订');
    }
    const isSkeletonRev = rev.targetStage === 'skeleton';
    const merged = {
      ...st,
      ...(rev.summary ? { summary: rev.summary } : {}),
      ...(rev.scopeBrief ? { scopeBrief: rev.scopeBrief } : {}),
      ...(rev.descAsA !== undefined && rev.descAsA !== '' ? { descAsA: rev.descAsA } : {}),
      ...(rev.descIWant !== undefined && rev.descIWant !== '' ? { descIWant: rev.descIWant } : {}),
      ...(rev.descSoThat !== undefined && rev.descSoThat !== '' ? { descSoThat: rev.descSoThat } : {}),
      ...(!isSkeletonRev && rev.acText ? { acText: rev.acText, descriptionHtml: '' } : {}),
      ...(!isSkeletonRev && rev.accountingRule !== undefined && rev.accountingRule !== '' ? { accountingRule: rev.accountingRule } : {}),
      pendingRevision: null,
    };
    sess.stories[idx] = normalizeStoryItem(merged, st.storyKey, sess.defaultSchedule);
    touch(sess);
    return { ok: true, storyKey: key, session: snapshotSession(sess) };
  }

  function dismissRevision(sessionId, storyKey) {
    const sess = resolveSession(sessionId);
    const key = normalizeText(storyKey, 64);
    const st = sess.stories.find((s) => s.storyKey === key);
    if (!st) {
      throw new WorkbenchError(ERROR_CODES.NOT_FOUND, `故事不存在: ${key}`);
    }
    st.pendingRevision = null;
    touch(sess);
    return { ok: true, storyKey: key, session: snapshotSession(sess) };
  }

  function precheckSession(sessionId) {
    const sess = resolveSession(sessionId);
    const snap = snapshotSession(sess);
    const errors = [];
    if (snap.controlCheck.allowed === false) {
      errors.push({ storyKey: '_global', field: 'control', message: snap.controlCheck.reason || '当前需求暂不允许新建用户故事' });
    }
    for (const st of snap.stories) {
      if (st.selected === false || st.commitStatus === 'created') continue;
      for (const iss of st.validation?.commitIssues || []) {
        errors.push({ storyKey: st.storyKey, summary: st.summary, ...iss });
      }
    }
    return {
      ok: true,
      canCommit: snap.gates.canCommit && errors.length === 0,
      errors,
      session: snap,
    };
  }

  function recordStoryCommitState(sessionId, storyKey, statePatch = {}) {
    const sess = resolveSession(sessionId);
    const st = sess.stories.find((s) => s.storyKey === storyKey);
    if (!st) return null;
    if (statePatch.commitStatus) st.commitStatus = statePatch.commitStatus;
    if (statePatch.createdStoryId !== undefined) st.createdStoryId = normalizeText(statePatch.createdStoryId, 80);
    if (statePatch.createdStoryCode !== undefined) st.createdStoryCode = normalizeText(statePatch.createdStoryCode, 80);
    if (statePatch.createdPortalUrl !== undefined) st.createdPortalUrl = normalizeText(statePatch.createdPortalUrl, 400);
    if (statePatch.commitError !== undefined) st.commitError = normalizeText(statePatch.commitError, 400);
    if (statePatch.commitStatus === 'created') {
      // 同步加入已有故事集合，防止后续继续拆时与新创建的故事重名
      const existsAlready = sess.existingStories.some((e) => e.id === st.createdStoryId || e.summary === st.summary);
      if (!existsAlready) {
        sess.existingStories.unshift({
          id: st.createdStoryId || st.storyKey,
          code: st.createdStoryCode || '',
          summary: st.summary,
          stateName: '待分析',
          teamName: st.team?.name || '',
          managerName: st.manager?.name || '',
          planOnlineDate: st.planOnlineDate || '',
        });
      }
    }
    touch(sess);
    return snapshotSession(sess);
  }

  /**
   * 毫秒级将当前故事拆分工作区的需求背景、已有故事、勾选需求条目与待建故事摘要/AC
   * 导出为单份受控 Markdown 快照，供 `/egm-review` 零上下文金鱼子代理直接并行读取。
   */
  function exportReviewSnapshot(sessionId, { stage = 'auto' } = {}) {
    const sess = resolveSession(sessionId);
    const snap = snapshotSession(sess);
    const effStage = stage === 'skeleton' || stage === 'ac_detail'
      ? stage
      : (sess.phase === 'ac_detail' || sess.phase === 'schedule_commit' ? 'ac_detail' : 'skeleton');
    const dir = ensureSnapshotDir(sess.sessionId);
    const filePath = join(dir, `egm-story-review-${effStage}.md`);

    const selectedStories = snap.stories.filter((s) => s.selected !== false);
    const selectedItemSet = new Set(snap.selectedReqItemIds || []);
    const selectedItems = (snap.availableReqItems || []).filter((it) =>
      selectedItemSet.has(it.id || it.initId || it.code),
    );

    const lines = [
      `# 用户故事拆分待审快照：${snap.requirementNo || snap.requirementId} · ${snap.requirementName}`,
      '',
      `> 会话标识：${snap.sessionId} ｜ 评审阶段：${effStage === 'skeleton' ? 'STEP 2 故事摘要评审' : 'STEP 3 故事 AC 评审'} ｜ 拆分模式：${snap.mode === 'req_items' ? '按未关联需求条目' : '按需求正文与已有故事补拆'}`,
      '',
      '## 一、原需求背景与描述',
      `- 需求编号：${snap.requirementNo || '--'}`,
      `- 阶段/模式：${snap.requirementMeta?.stageName || '--'} / ${snap.requirementMeta?.modeName || '--'}`,
      snap.requirementMeta?.backgroundSummary ? `- 需求背景：${snap.requirementMeta.backgroundSummary}` : '- 需求背景：（无）',
      snap.requirementMeta?.descriptionSummary ? `- 需求描述：${snap.requirementMeta.descriptionSummary}` : '- 需求描述：（无）',
      '',
      `## 二、已有用户故事（共 ${snap.existingStories.length} 条，新故事禁止重名或功能重叠）`,
      ...(snap.existingStories.length > 0
        ? snap.existingStories.slice(0, 40).map((es, i) => `${i + 1}. \`${es.code || es.id}\` ${es.summary}${es.stateName ? `（${es.stateName}）` : ''}`)
        : ['（当前需求尚无已有用户故事）']),
      '',
    ];

    if (selectedItems.length > 0) {
      lines.push(`## 三、本次勾选待覆盖的需求条目（共 ${selectedItems.length} 条）`);
      for (let i = 0; i < selectedItems.length; i += 1) {
        const it = selectedItems[i];
        lines.push(`${i + 1}. \`${it.code || it.id}\` ${it.name}${it.version ? ` (v${it.version})` : ''}${it.linked ? ` [已关联 ${it.linkedStoryCode}]` : ' [未关联]'}`);
      }
      if (snap.uncoveredReqItems.length > 0) {
        lines.push('', `> 未分配给任何待建故事的条目（${snap.uncoveredReqItems.length} 条）：${snap.uncoveredReqItems.map((i) => `${i.code || i.id} ${i.name}`).join('、')}`);
      }
      lines.push('');
    }

    lines.push(`## ${selectedItems.length > 0 ? '四' : '三'}、本次待建用户故事（共 ${selectedStories.length} 条）`, '');
    for (let i = 0; i < selectedStories.length; i += 1) {
      const st = selectedStories[i];
      lines.push(`### ${i + 1}. [${st.storyKey}] ${st.summary || '（未命名）'}`);
      if (st.scopeBrief) lines.push(`- **用户故事说明（供细化为 AC）**：${st.scopeBrief}`);
      if (st.descAsA || st.descIWant || st.descSoThat) {
        lines.push(`- **故事描述**：作为 ${st.descAsA || '—'}，我想要 ${st.descIWant || '—'}，以便于 ${st.descSoThat || '—'}`);
      }
      if (st.reqItems?.length > 0) {
        lines.push(`- **绑定需求条目**：${st.reqItems.map((ri) => `${ri.code || ri.id} ${ri.name}`).join('；')}`);
      }
      if (effStage === 'ac_detail') {
        lines.push('- **验收标准（AC）**：', '', st.acText || '（暂未填写 AC）', '');
        if (st.accountingRule) lines.push(`- **会计准则**：${st.accountingRule}`);
      }
      lines.push('');
    }

    const content = lines.join('\n');
    writeFileSync(filePath, content, 'utf8');
    return {
      ok: true,
      sessionId: sess.sessionId,
      stage: effStage,
      filePath,
      storyCount: selectedStories.length,
      charCount: content.length,
    };
  }

  /**
   * 构造左侧对话引导提示词（阶段推进 / 金鱼审摘要 / 金鱼审 AC），仅回填草稿箱，绝不自动发送。
   */
  function buildStepTransitionPrompt(sessionId, input = {}) {
    const sess = resolveSession(sessionId);
    const action = String(input.action ?? '').trim();
    const snap = snapshotSession(sess);

    if (action === 'to_skeleton') {
      if (!snap.gates.canEnterStep2) {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '请至少选择 1 条需求条目，或切换为「按需求内容与已有故事补拆」模式。');
      }
      // 保持停留在当前步骤等待用户发送，待模型开始回写（update_progress/append_skeletons）时再自动切入 STEP 2
      sess.progress = {
        activityState: 'awaiting_send',
        pendingPhase: 'skeleton',
        syncing: false,
        done: false,
        stepLabel: '「生成故事摘要」提示词已填入左侧对话框，等待发送...',
        activeStoryKey: '',
        percent: 0,
      };
      touch(sess);

      const selectedItems = sess.availableReqItems.filter((it) =>
        sess.selectedReqItemIds.includes(it.id || it.initId || it.code),
      );
      const selectedAtts = sess.attachments.filter((a) => sess.selectedAttachmentIds.includes(a.id));
      const countDirective = sess.targetCountMode === 'fixed'
        ? `目标拆分数量：**精确拆分为 ${sess.targetCount} 个用户故事**`
        : `目标拆分数量：**由你结合需求粒度与 INVEST 原则自动推荐（建议不超过 ${Math.max(4, sess.targetCount)} 个）**`;

      const lines = [
        `请加载 \`dop-story-split\` 技能，为需求【${sess.requirementNo || sess.requirementId} · ${sess.requirementName}】（requirementId: \`${sess.requirementId}\`）执行 **STEP 2：规划用户故事摘要**（工作区会话 \`${sess.sessionId}\`）。`,
        '',
        '### 拆分范围与约束',
        `- 拆分模式：${sess.mode === 'req_items' ? '按选定的未关联需求条目拆分' : '按需求正文、文档附件与已有故事补拆剩余故事'}`,
        `- ${countDirective}`,
        `- 已有用户故事数量：${sess.existingStories.length} 个（**必须严格去重**，新故事标题不得与已有故事重名，功能范围不得重叠；下方已列标题，无需逐条调 \`forge_workbench_story_read\`）`,
      ];
      if (sess.existingStories.length > 0) {
        for (const es of sess.existingStories.slice(0, 20)) {
          lines.push(`  - 已有：\`${es.code || es.id}\` ${es.summary}`);
        }
      }
      if (sess.requirementMeta?.backgroundSummary) {
        lines.push(`- 需求背景摘要：${sess.requirementMeta.backgroundSummary.slice(0, 300)}`);
      }
      if (sess.requirementMeta?.descriptionSummary) {
        lines.push(`- 需求描述摘要：${sess.requirementMeta.descriptionSummary.slice(0, 400)}`);
      }
      if (sess.mode === 'req_items' && selectedItems.length > 0) {
        lines.push(`- 已勾选需求条目（${selectedItems.length} 条，请并发调 \`forge_workbench_req_items_read(itemId=...)\` 读取条目正文）：`);
        for (const it of selectedItems.slice(0, 30)) {
          lines.push(`  - \`${it.code || it.id}\` ${it.name}${it.version ? ` (v${it.version})` : ''} [itemId=${it.id}]`);
        }
      } else if (sess.availableReqItems.length === 0) {
        lines.push('- 需求条目状态：**已确认为 0 条（无未关联需求条目），无需再调用 `forge_workbench_req_items_read`**。');
      }
      if (selectedAtts.length > 0) {
        lines.push(`- 已勾选参考附件（${selectedAtts.length} 份，\`.doc\`/\`.docx\`/\`.pdf\` 均可直接用 \`forge_workbench_doc_inspect\` 原生解析，**仅下载上方已勾选附件，勿额外下载未勾选附件**）：`);
        for (const a of selectedAtts.slice(0, 10)) {
          lines.push(`  - \`${a.id}\` ${a.fileName}`);
        }
      } else {
        lines.push('- 已勾选参考附件：无（无需再调 `forge_workbench_requirement_attachments` 下载附件）。');
      }
      if (sess.extraInstruction) {
        lines.push(`- 用户补充拆分要求：${sess.extraInstruction}`);
      }
      lines.push(
        '',
        '### 执行要求（高效取证 + 克制澄清 + 分批小步同步）',
        `1. 先调 \`forge_workbench_storygen_sync(action="update_progress", sessionId="${sess.sessionId}", phase="skeleton", stepLabel="正在读取需求材料与已有故事...")\`；`,
        `2. **取证控制在 1–2 轮并行只读工具内**：有勾选条目时直接并发调 \`forge_workbench_req_items_read(itemId)\`；已勾选的 \`.doc\`/\`.docx\`/\`.pdf\` 附件下载后直接调 \`forge_workbench_doc_inspect\` 原生解析（**严禁运行 \`pwsh\`/shell/sleep 排查进程**，单份附件若加密或损坏直接跳过降级）；`,
        '3. 仅当存在**会改变拆分布局或跨故事归属的重大歧义**时，用 1 轮简洁的 `ask_user_question`（最多 1–2 题，每题给推荐默认项）与我拍板；细枝末节直接采用最佳实践，避免反复提问；',
        `4. 调用 \`forge_workbench_storygen_sync(action="append_skeletons", sessionId="${sess.sessionId}", ...)\` 同步故事摘要到右侧 STEP 2 画布：**每次调用最多传 2–3 条故事（超过 3 条分批推送，仅首批传 \`replace: true\`，末批传 \`done: true\`），每条 \`scopeBrief\` 精炼控制在 60–120 字**，避免单次 JSON 参数过长截断；故事标题与正文严禁出现 \`st-1\`/\`st-2\` 等临时标识；`,
        '5. 本阶段**先定故事摘要不写长篇 AC**，严禁调用任何写平台接口；完成后提醒我在右侧调整故事摘要并进入 STEP 3 细化 AC。',
      );
      return {
        ok: true,
        action,
        phase: sess.phase,
        pendingPhase: 'skeleton',
        prompt: lines.join('\n'),
        session: snapshotSession(sess),
      };
    }

    if (action === 'to_ac_detail') {
      if (!snap.gates.canEnterStep3) {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '请先在 STEP 2 确认至少 1 条无重名故事摘要，再进入 STEP 3 细化 AC。');
      }
      // 保持停留在当前步骤等待用户发送，待模型开始回写（update_progress/upsert_story_ac）时再自动切入 STEP 3
      sess.progress = {
        activityState: 'awaiting_send',
        pendingPhase: 'ac_detail',
        syncing: false,
        done: false,
        stepLabel: '「逐个细化 AC」提示词已填入左侧对话框，等待发送...',
        activeStoryKey: '',
        percent: 0,
      };
      touch(sess);

      const selectedStories = sess.stories.filter((s) => s.selected !== false);
      const lines = [
        `请基于工作区会话 \`${sess.sessionId}\` 中用户在右侧确认的最新故事摘要（需求 ${sess.requirementNo || sess.requirementId}），执行 **STEP 3：逐个细化用户故事 AC（验收标准）**。`,
        '',
        `### 待细化用户故事（共 ${selectedStories.length} 条；下方 \`storyKey\` 仅用于工具入参定位，严禁写入故事标题或 AC 正文）`,
        ...selectedStories.map((st, i) => `${i + 1}. [工具定位键: \`${st.storyKey}\`] **${st.summary}**${st.scopeBrief ? ` — ${st.scopeBrief}` : ''}`),
        '',
        '### 执行要求（面向研发与研发智能体的确定性 AC + 逐条实时同步）',
        `1. 先调 \`forge_workbench_storygen_sync(action="update_progress", sessionId="${sess.sessionId}", phase="ac_detail", stepLabel="正在读取故事摘要并检查待拍板口径...")\` 与 \`get_session\` 读取用户在右侧可能修改过的最新标题与摘要；`,
        '2. **克制澄清 + 确定性定稿 AC**：若资料或上一步已澄清清楚，直接按行业最佳实践或可落地默认/可配置策略（如「支持配置化管理，默认 180 天」）写出定稿 AC；仅当存在**无法推断且直接影响数据模型/接口契约的关键业务分歧**时，才用 1 轮极简 `ask_user_question`（最多 1–2 题，给推荐默认值）请我拍板；**严禁在 AC 正文中残留 `【待确认】`、`待业务确认`、`TBD` 等模糊占位词**；',
        '3. **自包含且禁用临时编号**：每条故事落库后会独立交付给研发人员和研发智能体开发验收，**严禁在 `summary`、`descAsA/IWant/SoThat`、`acText`、`accountingRule` 中出现 `st-1`、`st-2` 等工作区临时键**；提及同批其他故事请直接写其业务能力或可读中文标题（如「《异常预警规则配置》故事」），提及已落库 DOP 故事请写正式编号+中文标题；',
        '4. **采用业界「三段式混合标准（BDD 场景 + 规则边界 + 异常权限）」编写 AC**（总长建议 250~650 字、聚焦可观测业务行为 What 而非内部代码实现 How、二值可判且禁用“合理/及时/友好”等模糊词）：',
        '   - `【主流程场景】`：1–3 条核心场景，采用 `编号、场景名：前置「...」；当「...」时；系统「可观测结果与状态变更」`（Given-When-Then 结构，便于研发和研发智能体直接转为自动化用例）；',
        '   - `【规则与边界】`：1–3 条关键数据口径、幂等/去重键、默认与可配置策略及明确不做范围（Out of Scope）；',
        '   - `【异常与权限】`：1–2 条失败重试/降级策略、空态/越界拦截与无权限拒绝行为；',
        '   - 按顺序**每完成 1 条故事直接调用一次** `forge_workbench_storygen_sync(action="upsert_story_ac", sessionId, storyKey, descAsA, descIWant, descSoThat, acText, accountingRule)` 同步到右侧 STEP 3 画布（无需在每条故事前重复调 `update_progress`），最后一条传 `done: true`；',
        '5. **严格字段归属**：`descAsA / descIWant / descSoThat` 直接填写角色、目标与价值正文，不重复自带「作为/我想要/以便于」前缀；**`accountingRule`（会计准则）仅在需求明确涉及财务记账、会计分录、科目核算规则时填写，普通功能/报表/告警/审批类故事必须传空字符串 `""`**，严禁将业务边界说明、互斥备注塞进 `accountingRule`；',
        '6. 严禁自动提交到 DOP，完成后引导我在右侧检查或发起「🐟 金鱼审 AC」，再进入 STEP 4 配置排期与主辅办落库。',
      ];
      return {
        ok: true,
        action,
        phase: sess.phase,
        pendingPhase: 'ac_detail',
        prompt: lines.join('\n'),
        session: snapshotSession(sess),
      };
    }

    if (action === 'egm_review' || action === 'egm_review_skeleton' || action === 'egm_review_ac') {
      const selectedStories = sess.stories.filter((s) => s.selected !== false);
      if (selectedStories.length === 0) {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '当前暂无可审查的用户故事，请先生成故事摘要或 AC。');
      }
      const reviewStage = action === 'egm_review_skeleton'
        ? 'skeleton'
        : (action === 'egm_review_ac'
          ? 'ac_detail'
          : (sess.phase === 'ac_detail' || sess.phase === 'schedule_commit' ? 'ac_detail' : 'skeleton'));
      const isSkeletonReview = reviewStage === 'skeleton';
      const reviewTitle = isSkeletonReview ? '金鱼审摘要' : '金鱼审 AC';

      const snapFile = exportReviewSnapshot(sess.sessionId, { stage: reviewStage });
      sess.egmReview = {
        ...sess.egmReview,
        status: 'pending',
        ...(isSkeletonReview ? { skeletonStatus: 'pending' } : { acStatus: 'pending' }),
      };
      sess.progress = {
        activityState: 'awaiting_send',
        pendingPhase: sess.phase,
        syncing: false,
        done: false,
        stepLabel: `「${reviewTitle}」提示词已填入左侧对话框，等待发送...`,
        activeStoryKey: '',
        percent: sess.progress.percent,
      };
      touch(sess);

      const storyDigest = selectedStories
        .map((st, i) => `${i + 1}. \`${st.storyKey}\` ${st.summary}${st.reqItems?.length ? `（条目：${st.reqItems.map((r) => r.code || r.name).join('、')}）` : ''}`)
        .join('\n');

      const focusDimensions = isSkeletonReview
        ? [
          '1. **范围完整性与无遗漏**：对照快照里的原需求描述与勾选需求条目，是否遗漏关键功能点、异常链路或未覆盖条目；',
          '2. **去重与边界切分**：是否与快照所列已有用户故事或同批其他故事存在功能重叠、重名风险；',
          '3. **INVEST 粒度评估**：每条故事是否独立可验收、能否在单迭代交付（不过大也不碎片化）；注意本阶段为 STEP 2 摘要评审，**暂未编写详细 AC，切勿因缺少 AC 而报缺陷**。',
        ]
        : [
          '1. **研发与研发智能体可执行性（P0 必查）**：逐条检查是否泄露工作区临时编号（如 `st-1`/`st-2`）导致落库后不可读；是否残留 `【待确认】`、`待业务确认`、`TBD` 等未拍板占位符导致研发或智能体无法落地；脱离本次对话能否独立开发验收；',
          '2. **业界 AC 标准与可测试性**：检查是否符合「主流程场景（前置/触发/预期）+ 规则与边界 + 异常与权限」结构，是否存在模糊词（如“合理”“尽快”“正常展示”）或过度耦合内部代码实现，是否每条可直接转化为 Pass/Fail 测试用例；',
          '3. **异常、边界、权限与一致性**：是否覆盖失败重试、并发幂等、空态/越界、角色权限控制，以及各故事 AC 与摘要、原需求、已有故事是否一致无冲突。',
        ];

      const lines = [
        `/egm-review [DOP 工作台 · 🐟 ${reviewTitle}] ${sess.requirementNo || sess.requirementId} · ${sess.requirementName}`,
        `工作区会话标识：${sess.sessionId}`,
        `完整待审快照文件（系统已毫秒预导出 ${snapFile.storyCount} 条故事及需求/去重上下文，直接供金鱼读取）：${snapFile.filePath}`,
        '',
        '请对当前用户故事拆分结果执行「大象与金鱼（EGM）」零上下文独立评审（**严禁调 `skills_search` 搜 egm**，因 `@heluo/forge-plugin-egm` 的技能均为 `modelInvocable: false` 显式斜杠指令）：',
        `- **极速聚焦，禁止写盘或重拉接口**：完整待审材料已由工作台预导出到上方单个快照文件，请直接把该文件路径传给零上下文 \`subagent\` 并行盲审，**严禁重复调用 RDP/ASD 查询接口，严禁在用户工作区用 \`write\`/\`edit\` 新建或修改任何评审报告 \`.md\` 文件**；如故事有新改动可调 \`forge_workbench_storygen_sync(action="export_snapshot", sessionId="${sess.sessionId}", stage="${reviewStage}")\` 刷新快照；`,
        '- **控制噪音与耗时**：每位金鱼盲审员直读预导出快照，聚焦输出 **最多 3–5 条最高价值 P0/P1 问题**（简明扼要，严禁凑数十条琐碎意见拉长耗时）；',
        '- 若上方 `/egm-review` 已被宿主展开，严格按该技能指引通过零上下文 `subagent`（不用 `subagent_fork`）快速并行盲审（注意适配器文档位于包根 `docs/dsh-adapter.md`，切勿探测不存在的 `upstream/docs/dsh-adapter.md`，也无需反复 `glob` 扫描目录）；',
        '- 若当前环境未安装 `@heluo/forge-plugin-egm`（未展开斜杠技能），请直接用零上下文 `subagent` 并行派发 3 位独立金鱼盲审员（范围完整性视角 / 去重与粒度视角 / 异常边界与可测试性视角）直读上方快照快速盲审；',
        '',
        '### 重点核查维度',
        ...focusDimensions,
        '',
        `### 输出与回写`,
        `- 按 \`storyKey\` 归类输出 P0/P1/P2 问题清单，并调用 \`forge_workbench_storygen_sync(action="record_egm_review", sessionId="${sess.sessionId}", stage="${reviewStage}", summary, findingsCount)\` 回写评审结论到右侧工作区；`,
        '- **先输出评审清单由我确认**，未经我确认不得直接覆写故事卡片。',
        '',
        '【待审故事清单】',
        storyDigest,
      ];
      return {
        ok: true,
        action,
        reviewStage,
        snapshotPath: snapFile.filePath,
        phase: sess.phase,
        prompt: lines.join('\n'),
        session: snapshotSession(sess),
      };
    }

    throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `不支持的故事拆分流转动作: ${action}`);
  }

  /**
   * 构造单条故事「重新生成 AC / 调整骨架」提示词，要求模型推到 pendingRevision 候选框，不覆盖原文。
   */
  function buildStoryActionPrompt(sessionId, input = {}) {
    const sess = resolveSession(sessionId);
    const storyKey = normalizeText(input.storyKey, 64);
    const st = sess.stories.find((s) => s.storyKey === storyKey);
    if (!st) {
      throw new WorkbenchError(ERROR_CODES.NOT_FOUND, `故事不存在: ${storyKey}`);
    }
    const mode = String(input.mode ?? 'regenerate_ac').trim();
    const isSkeletonMode = mode === 'regenerate_skeleton';
    const instruction = normalizeText(input.instruction, 600);

    const lines = isSkeletonMode
      ? [
        `请针对工作区会话 \`${sess.sessionId}\` 中的单条用户故事 \`${st.storyKey}\`（**${st.summary}**）执行 **STEP 2 故事摘要重新生成**（仅调整摘要，尚未进入 STEP 3）。`,
        instruction ? `- 用户修改要求：${instruction}` : '- 请结合需求上下文优化该故事的标题、角色价值三段式与范围说明。',
        `- 当前标题：${st.summary}`,
        st.descAsA || st.descIWant || st.descSoThat
          ? `- 当前故事描述：作为「${st.descAsA || '—'}」，我想要「${st.descIWant || '—'}」，以便于「${st.descSoThat || '—'}」`
          : '',
        st.scopeBrief ? `- 当前用户故事说明：${st.scopeBrief.slice(0, 300)}` : '',
        '',
        '### 输出约束（STEP 2 摘要阶段，严禁提前生成 AC）',
        `1. **严禁直接覆盖原文，严禁在本步编写或传入 \`acText\` / \`accountingRule\`**！请调用 \`forge_workbench_storygen_sync(action="propose_revision", sessionId="${sess.sessionId}", storyKey="${st.storyKey}", targetStage="skeleton", summary, descAsA, descIWant, descSoThat, scopeBrief, notes)\` 将新版摘要推送到右侧 STEP 2 该卡片的「候选结果」框，由我对比后点击「复制」或「替换原文」。`,
        '2. 保持标题不与已有故事重名，\`descAsA / descIWant / descSoThat\` 直接写内容不重复带前缀，\`scopeBrief\` 精炼控制在 60–150 字；严禁在正文出现 `st-1`/`st-2` 等工作区内部临时编号或 `【待确认】` 占位词。',
      ].filter(Boolean)
      : [
        `请针对工作区会话 \`${sess.sessionId}\` 中的单条用户故事 \`${st.storyKey}\`（**${st.summary}**）执行 **STEP 3 验收标准 AC 重新生成**。`,
        instruction ? `- 用户修改要求：${instruction}` : '- 请补充更清晰的业务规则、异常分支与可测试验收标准。',
        st.scopeBrief ? `- 用户故事说明（上一步约定）：${st.scopeBrief.slice(0, 300)}` : '',
        st.acText ? `- 当前 AC 摘要：${st.acText.slice(0, 300)}` : '- 当前 AC 为空，请结合需求背景与关联条目生成完整可测试 AC。',
        '',
        '### 输出约束（STEP 3 AC 细化阶段）',
        `1. **严禁直接覆盖原文**！请调用 \`forge_workbench_storygen_sync(action="propose_revision", sessionId="${sess.sessionId}", storyKey="${st.storyKey}", targetStage="ac_detail", acText, accountingRule, notes)\` 将新版本推送到右侧 STEP 3 该卡片的「候选结果」框，由我对比后点击「复制」或「替换原文」。`,
        '2. AC 按业界「【主流程场景】（前置/当/系统预期）+【规则与边界】+【异常与权限】」三段式标准编写（纯文本 ≥ 11 字、250~650 字），**严禁出现 `st-1`/`st-2` 等工作区内部临时编号，严禁残留 `【待确认】`/`待业务确认`/`TBD` 占位词**（运行期参数写成默认+可配置策略）；**`accountingRule`（会计准则）仅涉及财务记账/科目核算分录类故事填写，普通故事必须传空 `""`**。',
      ].filter(Boolean);
    return {
      ok: true,
      storyKey: st.storyKey,
      mode,
      targetStage: isSkeletonMode ? 'skeleton' : 'ac_detail',
      prompt: lines.join('\n'),
      session: snapshotSession(sess),
    };
  }

  /**
   * 供模型工具 `forge_workbench_storygen_sync` 调用的同步入口（严禁包含任何写 DOP 动作）。
   */
  function syncFromAgent(args = {}) {
    const action = String(args.action ?? '').trim();
    if (!action) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, 'forge_workbench_storygen_sync 缺少 action 参数');
    }

    if (action === 'get_session') {
      const sess = resolveSession(args.sessionId);
      return { ok: true, session: snapshotSession(sess) };
    }

    const sess = resolveSession(args.sessionId);

    if (action === 'update_progress') {
      if (args.phase) sess.phase = normalizePhase(args.phase, sess.phase);
      sess.progress = {
        activityState: args.done === true ? 'done' : 'running',
        pendingPhase: '',
        syncing: args.done === true ? false : true,
        done: args.done === true,
        stepLabel: normalizeText(args.stepLabel, 120) || sess.progress.stepLabel,
        activeStoryKey: normalizeText(args.activeStoryKey ?? args.storyKey, 64),
        percent: Number.isFinite(args.percent) ? Math.max(0, Math.min(100, Math.round(args.percent))) : sess.progress.percent,
      };
      touch(sess);
      return { ok: true, action, session: snapshotSession(sess) };
    }

    if (action === 'append_skeletons' || action === 'upsert_skeleton') {
      const incoming = action === 'upsert_skeleton'
        ? [args.story && typeof args.story === 'object' ? args.story : args]
        : (Array.isArray(args.stories) ? args.stories : []);
      if (incoming.length === 0) {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `${action} 至少需要传入 1 条故事骨架`);
      }
      if (args.replace === true) {
        // 保留已创建成功的历史项，仅替换未提交草稿
        sess.stories = sess.stories.filter((s) => s.commitStatus === 'created');
      }
      if (Array.isArray(args.overlaps)) {
        sess.overlaps = args.overlaps.slice(0, 20).map((o) => normalizeText(o, 240)).filter(Boolean);
      }

      const itemById = new Map();
      for (const it of sess.availableReqItems) {
        if (it.id) itemById.set(it.id, it);
        if (it.initId) itemById.set(it.initId, it);
        if (it.code) itemById.set(it.code, it);
      }

      let addedCount = 0;
      for (const raw of incoming.slice(0, 12)) {
        if (!raw || typeof raw !== 'object') continue;
        const rawKey = normalizeText(raw.storyKey ?? raw.key ?? raw.id, 64);
        const existingIdx = rawKey ? sess.stories.findIndex((s) => s.storyKey === rawKey) : -1;
        const resolvedReqItems = Array.isArray(raw.reqItems)
          ? raw.reqItems.map((ref) => {
            if (typeof ref === 'string') return itemById.get(ref.trim()) || null;
            if (ref && typeof ref === 'object') {
              const hit = itemById.get(String(ref.id ?? ref.iid ?? ref.code ?? '').trim());
              return hit || normalizeReqItemRef(ref);
            }
            return null;
          }).filter(Boolean)
          : (Array.isArray(raw.reqItemIds)
            ? raw.reqItemIds.map((id) => itemById.get(String(id ?? '').trim())).filter(Boolean)
            : undefined);

        if (existingIdx >= 0) {
          const prev = sess.stories[existingIdx];
          if (prev.commitStatus === 'created') continue;
          sess.stories[existingIdx] = normalizeStoryItem(
            {
              ...prev,
              ...raw,
              ...(resolvedReqItems !== undefined ? { reqItems: resolvedReqItems } : {}),
              storyKey: prev.storyKey,
            },
            prev.storyKey,
            sess.defaultSchedule,
          );
          addedCount += 1;
        } else {
          if (sess.stories.length >= MAX_STORIES_PER_SESSION) break;
          const nextKey = rawKey || `st-${sess.stories.length + 1}`;
          sess.stories.push(
            normalizeStoryItem(
              {
                ...raw,
                ...(resolvedReqItems !== undefined ? { reqItems: resolvedReqItems } : {}),
                storyKey: nextKey,
              },
              nextKey,
              sess.defaultSchedule,
            ),
          );
          addedCount += 1;
        }
      }

      sess.phase = normalizePhase(args.phase, 'skeleton');
      sess.progress = {
        activityState: args.done === true ? 'done' : 'running',
        pendingPhase: '',
        syncing: args.done === true ? false : true,
        done: args.done === true,
        stepLabel: normalizeText(args.stepLabel, 120)
          || (args.done === true ? `已生成 ${sess.stories.length} 条用户故事摘要` : `正在同步故事摘要（已就绪 ${sess.stories.length} 条）`),
        activeStoryKey: '',
        percent: args.done === true ? 100 : Math.min(95, Math.round((sess.stories.length / Math.max(1, sess.targetCount)) * 100)),
      };
      touch(sess);
      return { ok: true, action, addedCount, session: snapshotSession(sess) };
    }

    if (action === 'upsert_story_ac') {
      const storyKey = normalizeText(args.storyKey ?? args.key, 64);
      if (!storyKey) {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, 'upsert_story_ac 缺少 storyKey');
      }
      const idx = sess.stories.findIndex((s) => s.storyKey === storyKey);
      if (idx === -1) {
        throw new WorkbenchError(ERROR_CODES.NOT_FOUND, `未找到故事骨架: ${storyKey}`);
      }
      const prev = sess.stories[idx];
      if (prev.commitStatus === 'created') {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `故事 ${storyKey} 已创建至 DOP，禁止修改`);
      }

      const merged = {
        ...prev,
        ...(args.summary ? { summary: args.summary } : {}),
        ...(args.scopeBrief !== undefined ? { scopeBrief: args.scopeBrief } : {}),
        ...(args.descAsA !== undefined ? { descAsA: args.descAsA } : {}),
        ...(args.descIWant !== undefined ? { descIWant: args.descIWant } : {}),
        ...(args.descSoThat !== undefined ? { descSoThat: args.descSoThat } : {}),
        ...(args.acText !== undefined ? { acText: args.acText, descriptionHtml: '' } : {}),
        ...(args.descriptionHtml !== undefined ? { descriptionHtml: args.descriptionHtml } : {}),
        ...(args.accountingRule !== undefined ? { accountingRule: args.accountingRule } : {}),
        status: 'ready',
      };
      sess.stories[idx] = normalizeStoryItem(merged, prev.storyKey, sess.defaultSchedule);
      sess.phase = 'ac_detail';
      const selected = sess.stories.filter((s) => s.selected !== false);
      const readyCount = selected.filter((s) => countAcEffectiveChars(s.acText || s.descriptionHtml) >= MIN_AC_PLAIN_CHARS).length;
      const allDone = args.done === true || (selected.length > 0 && readyCount >= selected.length);
      sess.progress = {
        activityState: allDone ? 'done' : 'running',
        pendingPhase: '',
        syncing: !allDone,
        done: allDone,
        stepLabel: normalizeText(args.stepLabel, 120)
          || (allDone ? `已完成全部 ${readyCount} 条故事 AC 细化` : `正在细化 AC（${readyCount}/${selected.length}）`),
        activeStoryKey: allDone ? '' : storyKey,
        percent: selected.length > 0 ? Math.round((readyCount / selected.length) * 100) : 0,
      };
      touch(sess);
      return { ok: true, action, storyKey, session: snapshotSession(sess) };
    }

    if (action === 'propose_revision') {
      const storyKey = normalizeText(args.storyKey ?? args.key, 64);
      const st = sess.stories.find((s) => s.storyKey === storyKey);
      if (!st) {
        throw new WorkbenchError(ERROR_CODES.NOT_FOUND, `未找到故事: ${storyKey}`);
      }
      const rawStage = String(args.targetStage ?? args.stage ?? '').trim();
      const targetStage = rawStage === 'skeleton' || rawStage === 'ac_detail'
        ? rawStage
        : (sess.phase === 'skeleton' || sess.phase === 'context' ? 'skeleton' : 'ac_detail');
      const isSkeletonRev = targetStage === 'skeleton';
      const stripRolePrefix = (val, re) => normalizeText(val, MAX_AS_A_CHARS).replace(re, '').trim();
      const revision = {
        revisionId: `rev_${randomBytes(4).toString('hex')}`,
        targetStage,
        summary: normalizeText(args.summary, MAX_SUMMARY_CHARS),
        scopeBrief: normalizeText(args.scopeBrief, 1000),
        descAsA: stripRolePrefix(args.descAsA, /^作为[\s:：，,]*/u),
        descIWant: stripRolePrefix(args.descIWant, /^我想要[\s:：，,]*/u),
        descSoThat: stripRolePrefix(args.descSoThat, /^以便于[\s:：，,]*/u),
        // STEP 2 摘要修订严格隔离，绝不混入 AC 或会计准则，避免串进 STEP 3
        acText: isSkeletonRev ? '' : normalizeText(args.acText ?? args.acceptanceCriteria, MAX_AC_HTML_CHARS),
        accountingRule: isSkeletonRev ? '' : normalizeText(args.accountingRule, MAX_ACCOUNTING_CHARS),
        notes: normalizeText(args.notes, 400),
        createdAt: now(),
      };
      st.pendingRevision = revision;
      sess.progress = {
        activityState: 'done',
        pendingPhase: '',
        syncing: false,
        done: true,
        stepLabel: isSkeletonRev
          ? `已生成「${st.summary}」候选摘要，请对比后点击替换`
          : `已生成「${st.summary}」候选 AC，请对比后点击替换`,
        activeStoryKey: storyKey,
        percent: 100,
      };
      touch(sess);
      return { ok: true, action, storyKey, targetStage, revision, session: snapshotSession(sess) };
    }

    if (action === 'export_snapshot') {
      return exportReviewSnapshot(sess.sessionId, { stage: String(args.stage ?? 'auto').trim() });
    }

    if (action === 'record_egm_review') {
      const stg = String(args.stage ?? '').trim();
      const isSk = stg === 'skeleton' || (stg !== 'ac_detail' && sess.phase === 'skeleton');
      sess.egmReview = {
        ...sess.egmReview,
        status: 'done',
        ...(isSk ? { skeletonStatus: 'done' } : { acStatus: 'done' }),
        reviewedAt: now(),
        summary: normalizeText(args.summary, 1000) || '金鱼独立评审已完成',
        findingsCount: Math.max(0, Number(args.findingsCount) || 0),
      };
      sess.progress = {
        activityState: 'done',
        pendingPhase: '',
        syncing: false,
        done: true,
        stepLabel: isSk ? '金鱼审摘要已完成' : '金鱼审 AC 已完成',
        activeStoryKey: '',
        percent: 100,
      };
      touch(sess);
      return { ok: true, action, session: snapshotSession(sess) };
    }

    throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `不支持的故事拆分同步动作: ${action}`);
  }

  return Object.freeze({
    createSession,
    listSessions,
    getSession,
    updateContext,
    addManualStory,
    removeStory,
    saveManualStory,
    addStoryImage,
    removeStoryImage,
    recordStoryImageRemotePath,
    batchAssignSchedule,
    applyRevision,
    dismissRevision,
    precheckSession,
    recordStoryCommitState,
    buildStepTransitionPrompt,
    buildStoryActionPrompt,
    syncFromAgent,
    cleanupAll,
  });
}
