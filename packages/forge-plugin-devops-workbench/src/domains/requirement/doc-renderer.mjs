/**
 * 确定性需求文档母版套壳渲染器（CORP-DSH-DESIGN-028A §5.2）。
 *
 * 严格约束：
 *   1. 纯 Node 零第三方依赖执行 OOXML 套壳渲染（无须模型手写 python-docx 脚本），毫秒级完成成文；
 *   2. 严格路径与常规文件校验（拒绝空字节、非 `.docx`、目录或符号链接）；
 *   3. 默认一步衔接 `deliverableRegistry.deliverDocument` 校验并登记交付卡片元数据；
 *   4. 日志仅写入脱敏计数与耗时指标，不记录业务正文。
 */
import { Buffer } from 'node:buffer';
import { randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { ERROR_CODES, WorkbenchError } from '../../shared/errors.mjs';
import { renderDocxFromTemplate } from './ooxml.mjs';
import {
  isWithinAllowedRoots,
  normalizeRootCompare,
  resolveRealPathPreservingMissingLeaf,
} from './path-guard.mjs';

const MAX_RENDER_SECTIONS = 250;
const MAX_ACTIVE_DRAFTS = 12;
const MAX_DRAFT_CHUNKS = 20;
const MAX_DRAFT_JSON_BYTES = 2 * 1024 * 1024;
const DRAFT_TTL_MS = 30 * 60 * 1000;
const DRAFT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/u;

function sanitizeDocxFilename(title) {
  const clean = String(title ?? '')
    .replaceAll('\0', '')
    .replace(/[\r\n<>:"/\\|?*]+/gu, '_')
    .trim();
  const base = clean || '业务需求文档';
  return base.toLowerCase().endsWith('.docx') ? base : `${base}.docx`;
}

/**
 * 创建确定性需求文档母版渲染器。
 *
 * @param {{
 *   runtime: object,
 *   templateStore: { resolveTemplateBuffer: Function },
 *   deliverableRegistry: { deliverDocument: Function },
 *   defaultOutputDir?: string | null,
 *   allowedRoots?: string[] | (() => string[]) | null,
 *   logger?: Function,
 * }} options
 */
export function createDocRenderer({
  runtime,
  templateStore,
  deliverableRegistry,
  defaultOutputDir = null,
  allowedRoots = [],
  logger,
}) {
  /** @type {Set<string>} */
  const managedTempDirs = new Set();
  /** @type {Map<string, object>} */
  const drafts = new Map();

  function cleanupTempDirs() {
    for (const dir of managedTempDirs) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
    managedTempDirs.clear();
  }

  function cleanupAll() {
    cleanupTempDirs();
    drafts.clear();
  }

  runtime.onDispose(cleanupAll);
  runtime.onConfigChange(cleanupAll);

  function pruneExpiredDrafts(now = Date.now()) {
    for (const [id, draft] of drafts.entries()) {
      if (!draft.rendering && now - draft.updatedAt > DRAFT_TTL_MS) {
        drafts.delete(id);
      }
    }
  }

  function evictOldestIdleDraft() {
    pruneExpiredDrafts();
    if (drafts.size < MAX_ACTIVE_DRAFTS) return;
    let oldestId = '';
    let oldestTime = Infinity;
    for (const [id, draft] of drafts.entries()) {
      if (!draft.rendering && draft.updatedAt < oldestTime) {
        oldestTime = draft.updatedAt;
        oldestId = id;
      }
    }
    if (!oldestId) {
      throw new WorkbenchError(ERROR_CODES.CONFLICT_BUSY, '当前并发渲染草稿数已达上限，请稍后重试');
    }
    drafts.delete(oldestId);
  }

  function normalizeOptionalString(val) {
    if (val === undefined || val === null) return undefined;
    const s = String(val).trim();
    return s === '' ? undefined : s;
  }

  function normalizeDocTitle(raw) {
    const clean = String(raw ?? '').replace(/[\r\n]+/gu, ' ').trim();
    if (!clean) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '缺少必填参数 docTitle');
    }
    if (clean.length > 200) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, 'docTitle 长度不能超过 200 字符');
    }
    return clean;
  }

  function mergeSourceRefs(prev = [], next) {
    const out = [];
    const seen = new Set();
    for (const src of [prev, next]) {
      if (!Array.isArray(src)) continue;
      for (const item of src) {
        const clean = String(item ?? '').trim();
        if (clean && !seen.has(clean)) {
          seen.add(clean);
          out.push(clean);
        }
      }
    }
    return out;
  }

  function cloneSections(rawSections) {
    const list = [];
    for (let i = 0; i < rawSections.length; i += 1) {
      const sec = rawSections[i];
      if (!sec || typeof sec !== 'object' || Array.isArray(sec)) {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `sections[${i}] 必须为对象`);
      }
      list.push({ ...sec });
    }
    const approxBytes = Buffer.byteLength(JSON.stringify(list), 'utf8');
    return { sections: list, approxBytes };
  }

  function normalizeStage(raw) {
    if (raw === undefined || raw === null) return 'render';
    const clean = String(raw).trim();
    if (clean === '') return 'render';
    if (clean === 'render' || clean === 'append') return clean;
    throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, 'stage 仅支持 "append" 或 "render"');
  }

  function normalizeDraftId(raw) {
    if (raw === undefined || raw === null) return '';
    const clean = String(raw).trim();
    if (clean === '') return '';
    if (!DRAFT_ID_RE.test(clean)) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, 'draftId 格式不合法，仅允许字母、数字、下划线与连字符');
    }
    return clean;
  }

  function resolveSafeOutputPath(rawOutputPath, docTitle, { extraRoots = [] } = {}) {
    const fileName = sanitizeDocxFilename(docTitle);
    if (!rawOutputPath || String(rawOutputPath).trim() === '') {
      if (defaultOutputDir) {
        const base = resolve(defaultOutputDir);
        mkdirSync(base, { recursive: true });
        return join(base, fileName);
      }
      const tempDir = resolve(mkdtempSync(join(os.tmpdir(), 'heluo-wb-render-')));
      managedTempDirs.add(tempDir);
      return join(tempDir, fileName);
    }

    const raw = String(rawOutputPath).trim();
    if (raw.includes('\0')) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, 'outputPath 包含非法空字节');
    }
    const resolved = resolve(raw);
    if (extname(resolved).toLowerCase() !== '.docx') {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, 'outputPath 必须以 .docx 结尾');
    }

    // 在建目录或写盘前无条件强制校验 Fail-Closed 白名单边界，阻断向越界路径建目录或写文件
    const effectiveExtraRoots = [
      ...(Array.isArray(extraRoots) ? extraRoots : []),
      ...(defaultOutputDir ? [resolve(defaultOutputDir)] : []),
    ];
    const candidateReal = resolveRealPathPreservingMissingLeaf(resolved, realpathSync);
    const check = isWithinAllowedRoots(candidateReal, allowedRoots, realpathSync, effectiveExtraRoots);
    if (!check.ok) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, 'outputPath 超出允许输出目录边界');
    }

    const parent = dirname(resolved);
    mkdirSync(parent, { recursive: true });

    if (existsSync(resolved)) {
      const st = lstatSync(resolved);
      if (typeof st.isSymbolicLink === 'function' && st.isSymbolicLink()) {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '拒绝覆盖符号链接目标');
      }
      if (!st.isFile()) {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, 'outputPath 目标为非文件对象');
      }
    }
    try {
      const parentReal = realpathSync(parent);
      if (existsSync(resolved)) {
        const fileReal = realpathSync(resolved);
        const parentCmp = normalizeRootCompare(parentReal);
        const fileCmp = normalizeRootCompare(fileReal);
        const parentPrefix = parentCmp.endsWith(sep) ? parentCmp : `${parentCmp}${sep}`;
        if (!fileCmp.startsWith(parentPrefix)) {
          throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, 'outputPath 存在越界重定向');
        }
      }
    } catch (err) {
      if (err instanceof WorkbenchError) throw err;
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '无法校验 outputPath 真实路径', { cause: err });
    }

    return resolved;
  }

  function applyDraftMetaPatch(meta, input, nextTitle) {
    if (nextTitle) meta.docTitle = nextTitle;
    const optStrFields = ['templateId', 'outputPath', 'coverSubject', 'version', 'date', 'author', 'reviewer', 'revisionSummary', 'reqCode', 'markdownPath'];
    for (const key of optStrFields) {
      const v = normalizeOptionalString(input[key]);
      if (v !== undefined) meta[key] = v;
    }
    if (typeof input.autoDeliver === 'boolean') {
      meta.autoDeliver = input.autoDeliver;
    }
    if (Array.isArray(input.sourceRefs)) {
      meta.sourceRefs = mergeSourceRefs(meta.sourceRefs, input.sourceRefs);
    }
  }

  async function finalizeRender(params, callOpts = {}) {
    const templateId = String(params.templateId ?? '').trim();
    const tpl = await templateStore.resolveTemplateBuffer({ templateId });

    const rendered = renderDocxFromTemplate(tpl.buffer, {
      docTitle: params.docTitle,
      coverSubject: String(params.coverSubject ?? params.docTitle).trim(),
      version: String(params.version ?? 'V1.0.0').trim(),
      date: String(params.date ?? new Date().toISOString().slice(0, 10)).trim(),
      author: String(params.author ?? '需求编制人').trim(),
      reviewer: String(params.reviewer ?? '').trim(),
      revisionSummary: String(params.revisionSummary ?? '完成需求澄清与规范初稿生成').trim(),
      brandProfile: tpl.brandProfile ?? null,
      sections: params.sections,
    }, {
      styleProfileOverride: tpl.styleProfile ?? null,
    });

    const extraRoots = Array.isArray(callOpts?.trustedWorkspaceRoots) ? callOpts.trustedWorkspaceRoots : [];
    const outPath = resolveSafeOutputPath(params.outputPath, params.docTitle, { extraRoots });
    writeFileSync(outPath, rendered.buffer);

    let delivery = null;
    const autoDeliver = params.autoDeliver !== false;
    if (autoDeliver) {
      const dlvRes = deliverableRegistry.deliverDocument({
        docTitle: params.docTitle,
        templateName: tpl.name,
        docxPath: outPath,
        markdownPath: params.markdownPath,
        sectionCount: rendered.sectionCount,
        sourceRefs: params.sourceRefs,
        reqCode: params.reqCode,
      }, { trustedWorkspaceRoots: extraRoots });
      delivery = dlvRes.delivery;
    }

    logger?.('workbench.doc.render', {
      templateId: tpl.templateId,
      templateSource: tpl.source,
      sectionCount: rendered.sectionCount,
      tableCount: rendered.tableCount,
      diagramCount: rendered.diagramCount,
      byteSize: rendered.buffer.length,
      autoDeliver,
      drafted: Boolean(params.draftId),
      chunksMerged: params.chunksMerged ?? 1,
      outcome: 'ok',
    });

    return {
      ok: true,
      stage: 'render',
      ...(params.draftId ? { draftId: params.draftId, chunksMerged: params.chunksMerged } : {}),
      docxPath: outPath,
      templateId: tpl.templateId,
      templateName: tpl.name,
      templateSource: tpl.source,
      byteSize: rendered.buffer.length,
      sectionCount: rendered.sectionCount,
      tableCount: rendered.tableCount,
      diagramCount: rendered.diagramCount,
      delivery,
    };
  }

  async function renderDocument(input = {}, callOpts = {}) {
    if (runtime?.disposed) {
      throw new WorkbenchError(ERROR_CODES.UNAVAILABLE, 'DOP 工作台插件已停用或正在卸载');
    }
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '渲染参数必须为对象');
    }

    const stage = normalizeStage(input.stage);
    const rawDraftId = normalizeDraftId(input.draftId);

    if (stage === 'append') {
      if (!Array.isArray(input.sections) || input.sections.length === 0) {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, 'stage="append" 时 sections 不能为空，至少传入 1 个章节');
      }
      const { sections: validatedIncoming, approxBytes: addedBytes } = cloneSections(input.sections);

      if (!rawDraftId) {
        const docTitle = normalizeDocTitle(input.docTitle);
        if (validatedIncoming.length > MAX_RENDER_SECTIONS) {
          throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `sections 节点数量不能超过 ${MAX_RENDER_SECTIONS}`);
        }
        if (addedBytes > MAX_DRAFT_JSON_BYTES) {
          throw new WorkbenchError(ERROR_CODES.PAYLOAD_TOO_LARGE, '草稿单批体积超出 2 MiB 安全上限');
        }
        pruneExpiredDrafts();
        if (drafts.size >= MAX_ACTIVE_DRAFTS) {
          evictOldestIdleDraft();
        }
        const draftId = `dft_${randomBytes(8).toString('hex')}`;
        const now = Date.now();
        const meta = { docTitle };
        applyDraftMetaPatch(meta, input, docTitle);
        const draft = {
          draftId,
          meta,
          sections: validatedIncoming,
          approxBytes: addedBytes,
          chunkCount: 1,
          rendering: false,
          createdAt: now,
          updatedAt: now,
        };
        drafts.set(draftId, draft);
        logger?.('workbench.doc.render_draft', {
          stage: 'append',
          draftId,
          chunkIndex: 1,
          addedSections: validatedIncoming.length,
          totalSections: draft.sections.length,
          outcome: 'ok',
        });
        return {
          ok: true,
          stage: 'append',
          draftId,
          docTitle: draft.meta.docTitle,
          templateId: draft.meta.templateId || 'business-req-v1.6',
          chunkIndex: 1,
          addedSections: validatedIncoming.length,
          totalSections: draft.sections.length,
          nextHint: `草稿已暂存（累计 ${draft.sections.length} 节）。继续追加请传相同 draftId 与 stage="append"；末批或完稿生成 .docx 请传相同 draftId 与 stage="render"。`,
        };
      }

      pruneExpiredDrafts();
      const draft = drafts.get(rawDraftId);
      if (!draft) {
        throw new WorkbenchError(
          ERROR_CODES.ITEM_NOT_FOUND,
          `未找到对应文档草稿 draftId=${rawDraftId}，可能已渲染完成、已过期或工作台已重置`,
        );
      }
      if (draft.rendering) {
        throw new WorkbenchError(ERROR_CODES.CONFLICT_BUSY, '该草稿正在渲染中，请勿并发追加同一 draftId');
      }
      if (draft.chunkCount >= MAX_DRAFT_CHUNKS) {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `单份草稿最多支持追加 ${MAX_DRAFT_CHUNKS} 批`);
      }
      if (draft.sections.length + validatedIncoming.length > MAX_RENDER_SECTIONS) {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `sections 节点数量不能超过 ${MAX_RENDER_SECTIONS}`);
      }
      if (draft.approxBytes + addedBytes > MAX_DRAFT_JSON_BYTES) {
        throw new WorkbenchError(ERROR_CODES.PAYLOAD_TOO_LARGE, '草稿累计体积超出 2 MiB 安全上限');
      }
      const nextTitle = normalizeOptionalString(input.docTitle) !== undefined
        ? normalizeDocTitle(input.docTitle)
        : undefined;
      applyDraftMetaPatch(draft.meta, input, nextTitle);
      draft.sections.push(...validatedIncoming);
      draft.approxBytes += addedBytes;
      draft.chunkCount += 1;
      draft.updatedAt = Date.now();
      logger?.('workbench.doc.render_draft', {
        stage: 'append',
        draftId: rawDraftId,
        chunkIndex: draft.chunkCount,
        addedSections: validatedIncoming.length,
        totalSections: draft.sections.length,
        outcome: 'ok',
      });
      return {
        ok: true,
        stage: 'append',
        draftId: rawDraftId,
        docTitle: draft.meta.docTitle,
        templateId: draft.meta.templateId || 'business-req-v1.6',
        chunkIndex: draft.chunkCount,
        addedSections: validatedIncoming.length,
        totalSections: draft.sections.length,
        nextHint: `草稿已暂存（累计 ${draft.sections.length} 节）。继续追加请传相同 draftId 与 stage="append"；末批或完稿生成 .docx 请传相同 draftId 与 stage="render"。`,
      };
    }

    if (input.sections !== undefined && input.sections !== null && !Array.isArray(input.sections)) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, 'sections 必须为数组');
    }
    const rawIncoming = Array.isArray(input.sections) ? input.sections : [];
    const { sections: validatedIncoming, approxBytes: addedBytes } = cloneSections(rawIncoming);

    if (rawDraftId) {
      pruneExpiredDrafts();
      const draft = drafts.get(rawDraftId);
      if (!draft) {
        throw new WorkbenchError(
          ERROR_CODES.ITEM_NOT_FOUND,
          `未找到对应文档草稿 draftId=${rawDraftId}，可能已渲染完成、已过期或工作台已重置`,
        );
      }
      if (draft.rendering) {
        throw new WorkbenchError(ERROR_CODES.CONFLICT_BUSY, '该草稿正在渲染中，请勿重复提交同一 draftId');
      }
      const mergedSections = [...draft.sections, ...validatedIncoming];
      if (mergedSections.length === 0) {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, 'sections 不能为空，至少应包含 1 个章节');
      }
      if (mergedSections.length > MAX_RENDER_SECTIONS) {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `sections 节点数量不能超过 ${MAX_RENDER_SECTIONS}`);
      }
      if (draft.approxBytes + addedBytes > MAX_DRAFT_JSON_BYTES) {
        throw new WorkbenchError(ERROR_CODES.PAYLOAD_TOO_LARGE, '草稿累计体积超出 2 MiB 安全上限');
      }
      const rawTitle = normalizeOptionalString(input.docTitle) ?? draft.meta.docTitle;
      const docTitle = normalizeDocTitle(rawTitle);
      const chunksMerged = draft.chunkCount + (validatedIncoming.length > 0 ? 1 : 0);
      const mergedSourceRefs = Array.isArray(input.sourceRefs) || Array.isArray(draft.meta.sourceRefs)
        ? mergeSourceRefs(draft.meta.sourceRefs, input.sourceRefs)
        : undefined;
      const mergedParams = {
        docTitle,
        templateId: normalizeOptionalString(input.templateId) ?? draft.meta.templateId ?? '',
        outputPath: normalizeOptionalString(input.outputPath) ?? draft.meta.outputPath,
        coverSubject: normalizeOptionalString(input.coverSubject) ?? draft.meta.coverSubject,
        version: normalizeOptionalString(input.version) ?? draft.meta.version,
        date: normalizeOptionalString(input.date) ?? draft.meta.date,
        author: normalizeOptionalString(input.author) ?? draft.meta.author,
        reviewer: normalizeOptionalString(input.reviewer) ?? draft.meta.reviewer,
        revisionSummary: normalizeOptionalString(input.revisionSummary) ?? draft.meta.revisionSummary,
        sourceRefs: mergedSourceRefs,
        reqCode: normalizeOptionalString(input.reqCode) ?? draft.meta.reqCode,
        markdownPath: normalizeOptionalString(input.markdownPath) ?? draft.meta.markdownPath,
        autoDeliver: typeof input.autoDeliver === 'boolean' ? input.autoDeliver : (draft.meta.autoDeliver ?? true),
        sections: mergedSections,
        draftId: rawDraftId,
        chunksMerged,
      };

      draft.rendering = true;
      try {
        const res = await finalizeRender(mergedParams, callOpts);
        drafts.delete(rawDraftId);
        return res;
      } catch (err) {
        if (drafts.has(rawDraftId)) {
          draft.rendering = false;
        }
        throw err;
      }
    }

    const docTitle = normalizeDocTitle(input.docTitle);
    if (validatedIncoming.length === 0) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, 'sections 不能为空，至少应包含 1 个章节');
    }
    if (validatedIncoming.length > MAX_RENDER_SECTIONS) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `sections 节点数量不能超过 ${MAX_RENDER_SECTIONS}`);
    }
    if (addedBytes > MAX_DRAFT_JSON_BYTES) {
      throw new WorkbenchError(ERROR_CODES.PAYLOAD_TOO_LARGE, '渲染载荷体积超出 2 MiB 安全上限');
    }

    return finalizeRender({
      docTitle,
      templateId: input.templateId,
      outputPath: input.outputPath,
      coverSubject: input.coverSubject,
      version: input.version,
      date: input.date,
      author: input.author,
      reviewer: input.reviewer,
      revisionSummary: input.revisionSummary,
      sourceRefs: input.sourceRefs,
      reqCode: input.reqCode,
      markdownPath: input.markdownPath,
      autoDeliver: input.autoDeliver !== false,
      sections: validatedIncoming,
      draftId: '',
      chunksMerged: 1,
    }, callOpts);
  }

  return Object.freeze({
    renderDocument,
    cleanupTempDirs,
    getManagedDirs: () => [...managedTempDirs, ...(defaultOutputDir ? [resolve(defaultOutputDir)] : [])],
    get activeDraftCount() {
      return drafts.size;
    },
  });
}
