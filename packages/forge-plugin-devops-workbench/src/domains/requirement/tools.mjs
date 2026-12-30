/**
 * 需求域模型工具集（只读查询、OA 草案与本地草稿同步，对齐 CORP-DSH-ENG-003 / CORP-DSH-ENG-006 / CORP-DSH-ENG-007）。
 */
import { json, TOOL_OUTPUT, toolFailure } from '../../shared/tool-helpers.mjs';
import { extractTrustedWorkspaceRoots } from './path-guard.mjs';

export const REQUIREMENT_TOOL_NAMES = Object.freeze([
  'forge_workbench_requirement_read',
  'forge_workbench_story_read',
  'forge_workbench_rmp_doc_search',
  'forge_workbench_rmp_outline_read',
  'forge_workbench_rmp_section_read',
  'forge_workbench_kb_search',
  'forge_workbench_requirement_attachments',
  'forge_workbench_doc_inspect',
  'forge_workbench_oa_req_docs_list',
  'forge_workbench_oa_req_propose',
  'forge_workbench_docgen_sync',
  'forge_workbench_req_items_read',
  'forge_workbench_storygen_sync',
]);

const SHARED_PARAMS = Object.freeze({
  requirementId: Object.freeze({ type: 'string', description: 'DevOps requirement UUID or code.' }),
  reqCode: Object.freeze({ type: 'string', description: 'Optional requirement code (e.g. REQ-2026-0001).' }),
  docId: Object.freeze({ type: 'string', description: 'RDP document ID.' }),
  sessionId: Object.freeze({ type: 'string', description: 'Workspace sessionId (or "latest").' }),
  docTitle: Object.freeze({ type: 'string', description: 'Requirement document title.' }),
  templateId: Object.freeze({ type: 'string', description: 'Template ID (business-req-v1.6 | business-req-initiation-v1.6).' }),
});

const DOCGEN_ACTION_HINTS = Object.freeze({
  init_session: 'Pass docTitle, templateId, themeSummary, phase="analyze".',
  get_session: 'Pass sessionId; optionally scope="analysis"|"outline"|"chapter" and sectionId/chapterId.',
  update_progress: 'Pass sessionId, phase, stepLabel, optional percent/clarification/egmReview.',
  set_analysis: 'Pass sessionId and analysisSections:[{ id?, heading, paragraphs?, tables? }]. Prefer upsert_analysis_section (1 section/call).',
  upsert_analysis_section: 'Pass sessionId, sectionId, heading, paragraphs[], optional tables[]/images[].',
  append_outline_nodes: 'Pass sessionId, outline:[{ id?, level, heading, guidance?, tables?, images? }] (<=6 nodes/batch); set replace:true on batch 1 and done:true on final batch.',
  set_outline: 'Only for small outlines <=6 nodes; prefer append_outline_nodes.',
  upsert_chapter: 'Pass sessionId, chapterId, heading, paragraphs[], optional tables[]/images[]/blocks[].',
  propose_revision: 'Pass sessionId, scope="analysis"|"outline"|"chapter", sectionId/chapterId, paragraphs[], optional tables[].',
  export_snapshot: 'Pass sessionId and scope="outline"|"chapter" to export a Markdown snapshot for Goldfish review.',
});

const STORYGEN_ACTION_HINTS = Object.freeze({
  get_session: 'Pass sessionId (or "latest").',
  update_progress: 'Pass sessionId, phase, stepLabel, optional percent/activeStoryKey.',
  append_skeletons: 'Pass sessionId, stories:[{ storyKey?, summary, scopeBrief, descAsA, descIWant, descSoThat, reqItemIds? }] (<=3/batch); replace:true on batch 1, done:true on last batch.',
  upsert_skeleton: 'Pass sessionId, storyKey, and updated skeleton fields.',
  upsert_story_ac: 'Pass sessionId, storyKey, acText (>=11 chars, 3-part format, no st-* or TBD), descAsA/IWant/SoThat, accountingRule ("" for non-accounting), done on last story.',
  propose_revision: 'Pass sessionId, storyKey, targetStage="skeleton"|"ac_detail", and revised fields (never overwrites original directly).',
  record_egm_review: 'Pass sessionId, stage="skeleton"|"ac_detail", summary, findingsCount.',
  export_snapshot: 'Pass sessionId and stage="skeleton"|"ac_detail".',
});

function withActionHint(toolName, err, hintMap, action) {
  const failure = toolFailure(toolName, err);
  const hint = hintMap[String(action ?? '').trim()];
  if (!hint) return failure;
  try {
    const parsed = JSON.parse(String(failure?.content?.[0]?.text ?? '{}'));
    parsed.hint = hint;
    return json(parsed);
  } catch {
    return failure;
  }
}

function stripSectionForAgent(sec, { includeFullBody = true } = {}) {
  if (!sec || typeof sec !== 'object') return sec;
  const base = {
    id: sec.id,
    level: sec.level,
    heading: sec.heading,
    ...(sec.status ? { status: sec.status } : {}),
    ...(Number.isFinite(sec.wordCount) ? { wordCount: sec.wordCount } : {}),
  };
  if (!includeFullBody) {
    if (sec.guidance) base.guidance = String(sec.guidance).slice(0, 180);
    if (Array.isArray(sec.images) && sec.images.length > 0) {
      base.images = sec.images.map((img) => ({
        assetId: img.assetId,
        caption: img.caption && !/^image\.(?:png|jpe?g|gif|webp)$/iu.test(String(img.caption).trim()) ? img.caption : '',
      }));
    }
    if (Array.isArray(sec.tables) && sec.tables.length > 0) {
      base.tableCount = sec.tables.length;
    }
    return base;
  }
  if (sec.guidance) base.guidance = sec.guidance;
  if (Array.isArray(sec.paragraphs) && sec.paragraphs.length > 0) base.paragraphs = sec.paragraphs;
  if (Array.isArray(sec.tables) && sec.tables.length > 0) base.tables = sec.tables;
  if (Array.isArray(sec.images) && sec.images.length > 0) {
    base.images = sec.images.map((img) => ({
      assetId: img.assetId,
      caption: img.caption && !/^image\.(?:png|jpe?g|gif|webp)$/iu.test(String(img.caption).trim()) ? img.caption : '',
    }));
  }
  return base;
}

function compactGetSessionForAgent(res, args = {}) {
  if (!res || typeof res !== 'object' || !res.session) return res;
  const sess = res.session;
  const filterScope = String(args?.scope ?? '').trim();
  const filterId = String(args?.chapterId ?? args?.sectionId ?? '').trim();

  if (filterId) {
    const scope = filterScope || (sess.phase === 'analyze' ? 'analysis' : (sess.phase === 'outline' ? 'outline' : 'chapter'));
    const list = scope === 'analysis'
      ? (sess.analysisSections || [])
      : (scope === 'outline' ? (sess.outline || []) : (sess.chapters || []));
    const hit = list.find((it) => it.id === filterId) || null;
    return {
      ok: Boolean(res.ok),
      sessionId: sess.sessionId,
      revisionSeq: sess.revisionSeq,
      phase: sess.phase,
      scope,
      section: hit ? stripSectionForAgent(hit, { includeFullBody: true }) : null,
    };
  }

  const totalOutline = Array.isArray(sess.outline) ? sess.outline.length : 0;
  const compactMode = totalOutline > 24 && !filterScope;
  const includeAnalysis = !filterScope || filterScope === 'analysis';
  const includeOutline = !filterScope || filterScope === 'outline';
  const includeChapters = !filterScope || filterScope === 'chapter';

  return {
    ok: Boolean(res.ok),
    session: {
      sessionId: sess.sessionId,
      revisionSeq: sess.revisionSeq,
      docTitle: sess.docTitle,
      templateId: sess.templateId,
      templateName: sess.templateName,
      phase: sess.phase,
      analysisReady: sess.analysisReady,
      clarification: sess.clarification,
      assetCount: sess.assetCount,
      egmReview: sess.egmReview,
      progress: sess.progress,
      ...(includeAnalysis
        ? {
          analysisSections: (sess.analysisSections || []).map((s) =>
            stripSectionForAgent(s, { includeFullBody: !compactMode || sess.phase === 'analyze' || filterScope === 'analysis' }),
          ),
        }
        : {}),
      ...(includeOutline
        ? {
          outline: (sess.outline || []).map((n) =>
            stripSectionForAgent(n, { includeFullBody: !compactMode || sess.phase === 'outline' || filterScope === 'outline' }),
          ),
        }
        : {}),
      ...(includeChapters
        ? {
          chapters: (sess.chapters || []).map((c) =>
            stripSectionForAgent(c, { includeFullBody: !compactMode || filterScope === 'chapter' }),
          ),
        }
        : {}),
    },
    ...(sess.assetCount > 0
      ? { assetHint: 'User-pasted images are hosted in workbench memory by assetId (NOT local disk files). Never call glob/pwsh/read_file to locate image.png or assetId on disk; simply preserve { assetId, caption } in outline/chapters.' }
      : {}),
    ...(compactMode
      ? { hint: 'Compact view returned for large document (>24 sections). Pass scope="analysis"|"outline"|"chapter" or chapterId to inspect full text of specific sections.' }
      : {}),
  };
}

function compactDocgenToolResult(action, res, args = {}) {
  if (!res || typeof res !== 'object') return res;
  if (action === 'get_session') return compactGetSessionForAgent(res, args);
  if (action === 'export_snapshot') return res;
  const sess = res.session;
  if (!sess || typeof sess !== 'object') return res;

  let nextHint = '';
  if (action === 'append_outline_nodes') {
    nextHint = args?.done === true
      ? 'All outline chapters synced to STEP 3 canvas. Do NOT call get_session again to verify; concisely summarize for the user.'
      : 'Batch synced to STEP 3 canvas. Continue calling append_outline_nodes (<=6 nodes per batch) for remaining chapters, and pass done:true on the final batch.';
  } else if (action === 'upsert_analysis_section') {
    nextHint = 'Section synced to STEP 2 canvas. Continue calling upsert_analysis_section for remaining sections.';
  } else if (action === 'upsert_chapter') {
    const done = sess.progress?.completedChapters ?? 0;
    const total = sess.progress?.totalChapters ?? 0;
    nextHint = done < total
      ? `Chapter synced (${done}/${total}). Proceed directly to the next substantive leaf chapter with upsert_chapter (no update_progress needed before each chapter; skip pure parent group headings).`
      : `All ${total} chapters synced to STEP 4 canvas. Do NOT call get_session again; concisely notify user to review, run optional EGM review, or save to RDP.`;
  } else if (action === 'propose_revision') {
    nextHint = 'Candidate revision pushed to right-hand regeneration preview box. Ask user to copy or click Replace.';
  }

  return {
    ok: Boolean(res.ok),
    action,
    sessionId: sess.sessionId,
    revisionSeq: sess.revisionSeq,
    phase: sess.phase,
    stepLabel: sess.progress?.stepLabel || '',
    percent: sess.progress?.percent ?? 0,
    counts: {
      analysis: Array.isArray(sess.analysisSections) ? sess.analysisSections.length : 0,
      outline: Array.isArray(sess.outline) ? sess.outline.length : 0,
      completedChapters: sess.progress?.completedChapters ?? 0,
      totalChapters: sess.progress?.totalChapters ?? 0,
    },
    ...(res.sectionId ? { sectionId: res.sectionId } : {}),
    ...(res.chapterId ? { chapterId: res.chapterId } : {}),
    ...(res.revision?.revisionId ? { revisionId: res.revision.revisionId } : {}),
    ...(Number.isInteger(res.addedCount) ? { batchCount: res.addedCount } : {}),
    ...(nextHint ? { nextHint } : {}),
  };
}

/**
 * 构造需求域模型工具定义（按固定顺序注册，保障 KV-Cache 前缀确定性）。
 */
export function buildRequirementTools(service) {
  return [
    {
      name: 'forge_workbench_requirement_read',
      description: 'Read-only lookup of a DevOps requirement detail (code, title, stage, owners, description, linked RDP docs). Never writes.',
      parameters: {
        type: 'object',
        properties: {
          requirementId: SHARED_PARAMS.requirementId,
        },
        required: ['requirementId'],
        additionalProperties: false,
      },
      output: TOOL_OUTPUT,
      async execute(args) {
        try {
          return json(await service.readRequirementDetail({ requirementId: args?.requirementId }));
        } catch (err) {
          return toolFailure('forge_workbench_requirement_read', err);
        }
      },
    },
    {
      name: 'forge_workbench_story_read',
      description: 'Read-only lookup of a user story detail (code, summary, parent requirement, AC, systemChanges, sprint). Never writes.',
      parameters: {
        type: 'object',
        properties: {
          storyId: { type: 'string', description: 'Story ID or code (e.g. STORY-2026-0001).' },
        },
        required: ['storyId'],
        additionalProperties: false,
      },
      output: TOOL_OUTPUT,
      async execute(args) {
        try {
          return json(await service.readStoryDetail({ storyId: args?.storyId }));
        } catch (err) {
          return toolFailure('forge_workbench_story_read', err);
        }
      },
    },
    {
      name: 'forge_workbench_rmp_doc_search',
      description: 'Read-only search of requirement documents in RDP (returns docId, name, version, status, portalUrl). Never writes.',
      parameters: {
        type: 'object',
        properties: {
          quickSearch: { type: 'string', description: 'Keyword matching doc name or code.' },
          reqCode: SHARED_PARAMS.reqCode,
          latestOnly: { type: 'boolean', description: 'Published latest versions only.' },
        },
        additionalProperties: false,
      },
      output: TOOL_OUTPUT,
      async execute(args) {
        try {
          return json(await service.searchRmpDocs({
            quickSearch: args?.quickSearch ?? '',
            reqCode: args?.reqCode ?? '',
            latestOnly: Boolean(args?.latestOnly),
          }));
        } catch (err) {
          return toolFailure('forge_workbench_rmp_doc_search', err);
        }
      },
    },
    {
      name: 'forge_workbench_rmp_outline_read',
      description: 'Read-only fetch of an RDP document section outline tree (returns section iids for forge_workbench_rmp_section_read). Never writes.',
      parameters: {
        type: 'object',
        properties: {
          docId: SHARED_PARAMS.docId,
        },
        required: ['docId'],
        additionalProperties: false,
      },
      output: TOOL_OUTPUT,
      async execute(args) {
        try {
          return json(await service.getRmpOutline({ docId: args?.docId }));
        } catch (err) {
          return toolFailure('forge_workbench_rmp_outline_read', err);
        }
      },
    },
    {
      name: 'forge_workbench_rmp_section_read',
      description: 'Read-only fetch of sanitized plain text for one RDP document section by iid (<=16 KiB). Never writes.',
      parameters: {
        type: 'object',
        properties: {
          iid: { type: 'string', description: 'Section iid from outline tree.' },
        },
        required: ['iid'],
        additionalProperties: false,
      },
      output: TOOL_OUTPUT,
      async execute(args) {
        try {
          return json(await service.readRmpSection({ iid: args?.iid }));
        } catch (err) {
          return toolFailure('forge_workbench_rmp_section_read', err);
        }
      },
    },
    {
      name: 'forge_workbench_kb_search',
      description: 'Read-only semantic RAG search across enterprise knowledge bases (returns ranked chunks; optionally expands full .docx via expandDocName). Do NOT use for listing user RDP docs (use rmp_doc_search). Never writes.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search query.' },
          scope: { type: 'string', enum: ['requirement', 'architecture', 'all'], description: 'KB scope (default requirement).' },
          knowledgeIds: { type: 'array', items: { type: 'string' }, description: 'Pure numeric KB IDs overriding scope (no hyphenated tenantId-kbId).' },
          topK: { type: 'integer', description: 'Max chunks (1-20, default 8).' },
          minScore: { type: 'number', description: 'Min rerank score in [0,1].' },
          mode: { type: 'string', enum: ['auto', 'ekb', 'proxy'], description: 'Routing mode (default auto).' },
          expandDocName: { type: 'string', description: 'Hit sourceName to expand full .docx text.' },
          maxExpandChars: { type: 'integer', description: 'Expansion cap (1000-32000, default 12000).' },
        },
        required: ['query'],
        additionalProperties: false,
      },
      output: TOOL_OUTPUT,
      async execute(args) {
        try {
          return json(await service.searchKnowledgeBase({
            query: args?.query,
            scope: args?.scope,
            knowledgeIds: args?.knowledgeIds,
            topK: args?.topK,
            minScore: args?.minScore,
            mode: args?.mode,
            expandDocName: args?.expandDocName ?? '',
            maxExpandChars: args?.maxExpandChars,
          }));
        } catch (err) {
          return toolFailure('forge_workbench_kb_search', err);
        }
      },
    },
    {
      name: 'forge_workbench_requirement_attachments',
      description: 'Read-only list or local download (<=20 MiB) of DevOps requirement attachments (.docx/.doc/.pdf parseable via forge_workbench_doc_inspect). Never writes to platform.',
      parameters: {
        type: 'object',
        properties: {
          requirementId: SHARED_PARAMS.requirementId,
          action: { type: 'string', enum: ['list', 'download'], description: 'List metadata or download locally.' },
          attachmentId: { type: 'string', description: '32-char attachment UUID (required for download).' },
        },
        required: ['requirementId', 'action'],
        additionalProperties: false,
      },
      output: TOOL_OUTPUT,
      async execute(args) {
        try {
          if (args?.action === 'list') {
            return json(await service.listRequirementAttachments({ requirementId: args?.requirementId }));
          }
          if (args?.action === 'download') {
            return json(await service.downloadRequirementAttachment({
              requirementId: args?.requirementId,
              attachmentId: args?.attachmentId,
            }));
          }
          return toolFailure(
            'forge_workbench_requirement_attachments',
            new Error(`Unsupported action: ${String(args?.action ?? '')}`),
          );
        } catch (err) {
          return toolFailure('forge_workbench_requirement_attachments', err);
        }
      },
    },
    {
      name: 'forge_workbench_doc_inspect',
      description: 'Read-only parser for local .docx, legacy .doc, and .pdf files (extracts text, tables, and staged embedded images). Never modifies source files.',
      parameters: {
        type: 'object',
        properties: {
          filePath: { type: 'string', description: 'Workspace or downloaded file path.' },
          extractImages: { type: 'boolean', description: 'Extract embedded images for read_image (default true).' },
          maxImages: { type: 'integer', description: 'Image cap (0-24, default 24).' },
          maxChars: { type: 'integer', description: 'Text cap (2000-40000, default 24000).' },
        },
        required: ['filePath'],
        additionalProperties: false,
      },
      output: TOOL_OUTPUT,
      async execute(args, exec) {
        try {
          const trustedWorkspaceRoots = extractTrustedWorkspaceRoots(exec);
          return json(await service.inspectDocument({
            filePath: args?.filePath,
            extractImages: args?.extractImages,
            maxImages: args?.maxImages,
            maxChars: args?.maxChars,
          }, { trustedWorkspaceRoots }));
        } catch (err) {
          return toolFailure('forge_workbench_doc_inspect', err);
        }
      },
    },
    {
      name: 'forge_workbench_oa_req_docs_list',
      description: 'Read-only list of published RDP documents owned by current user not yet proposed to OA. Never writes.',
      parameters: {
        type: 'object',
        properties: {
          listAll: { type: 'boolean', description: 'Include broader unproposed docs (default false).' },
        },
        additionalProperties: false,
      },
      output: TOOL_OUTPUT,
      async execute(args) {
        try {
          return json(await service.listProposableOaDocs({
            listAll: Boolean(args?.listAll),
          }));
        } catch (err) {
          return toolFailure('forge_workbench_oa_req_docs_list', err);
        }
      },
    },
    {
      name: 'forge_workbench_oa_req_propose',
      description: 'Draft or submit published RDP docs for OA approval. Call mode="draft" with confirmed=false first (read-only editable form card); pass mode="submit" with confirmed=true ONLY after explicit user confirmation. Reuse returned busReqId on step-2 retry to prevent duplicates.',
      parameters: {
        type: 'object',
        properties: {
          mode: { type: 'string', enum: ['draft', 'submit'], description: '"draft" (no writes, default recommended) or "submit".' },
          confirmed: { type: 'boolean', description: 'false for draft; true ONLY for confirmed submit.' },
          docs: {
            type: 'array',
            description: 'Published RDP docs to attach (docId required).',
            items: {
              type: 'object',
              properties: {
                docId: SHARED_PARAMS.docId,
                iid: { type: 'string' },
                code: { type: 'string' },
                name: { type: 'string' },
                version: { type: 'string' },
                departmentName: { type: 'string' },
                ownerName: { type: 'string' },
                docType: { type: 'string' },
                createdDate: { type: 'string' },
              },
              required: ['docId'],
            },
          },
          requirementName: { type: 'string', description: 'Requirement title (required without busReqId).' },
          demandBackground: { type: 'string', description: 'Business background (required without busReqId).' },
          description: { type: 'string', description: 'Requirement overview (required without busReqId).' },
          assignDate: { type: 'string', description: 'YYYY-MM-DD (default today).' },
          busReqId: { type: 'string', description: 'Prior step-1 busReqId for step-2 retry only.' },
        },
        required: ['confirmed', 'docs'],
        additionalProperties: false,
      },
      output: TOOL_OUTPUT,
      async execute(args) {
        try {
          return json(await service.proposeOaRequirement({
            mode: args?.mode,
            confirmed: args?.confirmed,
            docs: args?.docs,
            requirementName: args?.requirementName,
            demandBackground: args?.demandBackground,
            description: args?.description,
            assignDate: args?.assignDate,
            busReqId: args?.busReqId,
          }));
        } catch (err) {
          const failure = toolFailure('forge_workbench_oa_req_propose', err);
          if (err && typeof err === 'object' && err.busReqId) {
            try {
              const rawText = failure?.content?.[0]?.text;
              const parsed = JSON.parse(String(rawText ?? '{}'));
              parsed.busReqId = err.busReqId;
              parsed.failedStep = err.failedStep || 'demandSynchronization';
              return json(parsed);
            } catch {
              return failure;
            }
          }
          return failure;
        }
      },
    },
    {
      name: 'forge_workbench_docgen_sync',
      description: 'Sync local in-memory 4-stage business requirement doc workspace (define->analyze->outline->draft) and non-destructive revision previews. Strictly local memory: NEVER writes to DOP/RDP servers. See dop-req-docgen skill for action payloads.',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: [
              'init_session',
              'get_session',
              'update_progress',
              'set_analysis',
              'upsert_analysis_section',
              'set_outline',
              'append_outline_nodes',
              'upsert_chapter',
              'propose_revision',
              'export_snapshot',
            ],
            description: 'Workspace sync action (keep calls small <=3000 chars).',
          },
          sessionId: SHARED_PARAMS.sessionId,
          docTitle: SHARED_PARAMS.docTitle,
          templateId: SHARED_PARAMS.templateId,
          themeSummary: { type: 'string' },
          phase: { type: 'string', enum: ['define', 'analyze', 'outline', 'draft'] },
          stepLabel: { type: 'string' },
          percent: { type: 'integer' },
          activeChapterId: { type: 'string' },
          clarification: { type: 'object' },
          egmReview: { type: 'object' },
          analysisSections: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                level: { type: 'integer' },
                heading: { type: 'string' },
                paragraphs: { type: 'array', items: { type: 'string' } },
                content: { type: 'string' },
                tables: { type: 'array', items: { type: 'object' } },
              },
              required: ['heading'],
            },
          },
          outline: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                level: { type: 'integer' },
                heading: { type: 'string' },
                guidance: { type: 'string' },
                paragraphs: { type: 'array', items: { type: 'string' } },
                tables: { type: 'array', items: { type: 'object' } },
                images: { type: 'array', items: { type: 'object' } },
              },
              required: ['heading'],
            },
          },
          replace: { type: 'boolean', description: 'true ONLY on batch 1 of append_outline_nodes.' },
          done: { type: 'boolean', description: 'true on final batch/section of stage.' },
          blocks: { type: 'array', items: { type: 'object' } },
          scope: { type: 'string', enum: ['analysis', 'outline', 'chapter'] },
          sectionId: { type: 'string' },
          chapterId: { type: 'string' },
          level: { type: 'integer' },
          heading: { type: 'string' },
          paragraphs: { type: 'array', items: { type: 'string' } },
          content: { type: 'string' },
          tables: { type: 'array', items: { type: 'object' } },
          images: { type: 'array', items: { type: 'object' } },
          diagrams: { type: 'array', items: { type: 'object' } },
          sourceRefs: { type: 'array', items: { type: 'string' } },
          reqCode: SHARED_PARAMS.reqCode,
          instruction: { type: 'string' },
          mode: { type: 'string' },
        },
        required: ['action'],
        additionalProperties: false,
      },
      output: TOOL_OUTPUT,
      async execute(args) {
        const action = String(args?.action ?? '').trim();
        try {
          const res = await service.syncDocgenSession(args ?? {});
          return json(compactDocgenToolResult(action, res, args ?? {}));
        } catch (err) {
          return withActionHint('forge_workbench_docgen_sync', err, DOCGEN_ACTION_HINTS, action);
        }
      },
    },
    {
      name: 'forge_workbench_req_items_read',
      description: 'Read-only lookup of merged requirement items (marked linked/unlinked to stories); pass itemId to fetch sanitized plain-text body of one item. Never writes.',
      parameters: {
        type: 'object',
        properties: {
          requirementId: SHARED_PARAMS.requirementId,
          reqCode: SHARED_PARAMS.reqCode,
          itemId: { type: 'string', description: '19-digit item iid to read its body.' },
        },
        additionalProperties: false,
      },
      output: TOOL_OUTPUT,
      async execute(args) {
        try {
          if (args?.itemId) {
            return json(await service.readRequirementItemContent({ itemId: args.itemId }));
          }
          return json(await service.listRequirementItemsMerged({
            requirementId: args?.requirementId ?? '',
            reqCode: args?.reqCode ?? '',
          }));
        } catch (err) {
          return toolFailure('forge_workbench_req_items_read', err);
        }
      },
    },
    {
      name: 'forge_workbench_storygen_sync',
      description: 'Sync local in-memory 4-stage User Story Split Workspace (context->skeleton->ac_detail->schedule_commit). Strictly local draft: NEVER creates stories in DOP. See dop-story-split skill for AC format and batching rules.',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: [
              'get_session',
              'update_progress',
              'append_skeletons',
              'upsert_skeleton',
              'upsert_story_ac',
              'propose_revision',
              'record_egm_review',
              'export_snapshot',
            ],
          },
          sessionId: SHARED_PARAMS.sessionId,
          stage: { type: 'string', enum: ['skeleton', 'ac_detail', 'auto'] },
          targetStage: { type: 'string', enum: ['skeleton', 'ac_detail'], description: 'Explicit stage for propose_revision.' },
          phase: { type: 'string', enum: ['context', 'skeleton', 'ac_detail', 'schedule_commit'] },
          stepLabel: { type: 'string' },
          percent: { type: 'integer' },
          activeStoryKey: { type: 'string' },
          replace: { type: 'boolean', description: 'true on batch 1 of append_skeletons.' },
          done: { type: 'boolean', description: 'true on final batch/story.' },
          stories: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                storyKey: { type: 'string' },
                summary: { type: 'string' },
                scopeBrief: { type: 'string' },
                descAsA: { type: 'string' },
                descIWant: { type: 'string' },
                descSoThat: { type: 'string' },
                reqItemIds: { type: 'array', items: { type: 'string' } },
                reqItems: { type: 'array', items: { type: 'object' } },
              },
              required: ['summary'],
            },
          },
          overlaps: { type: 'array', items: { type: 'string' } },
          storyKey: { type: 'string' },
          summary: { type: 'string', description: 'Unique story title (<=500) or EGM summary.' },
          scopeBrief: { type: 'string' },
          descAsA: { type: 'string' },
          descIWant: { type: 'string' },
          descSoThat: { type: 'string' },
          acText: { type: 'string', description: '3-part AC (>=11 chars; no temp st-* keys or TBD placeholders).' },
          accountingRule: { type: 'string', description: 'Financial accounting rules ONLY; MUST be "" otherwise.' },
          notes: { type: 'string' },
          findingsCount: { type: 'integer' },
        },
        required: ['action'],
        additionalProperties: false,
      },
      output: TOOL_OUTPUT,
      async execute(args) {
        const action = String(args?.action ?? '').trim();
        try {
          const res = await service.syncStorygenSession(args ?? {});
          if (action === 'export_snapshot') return json(res);
          if (action === 'get_session') {
            const s = res?.session;
            if (!s) return json(res);
            return json({
              ok: Boolean(res?.ok),
              session: {
                ...s,
                stories: (s.stories || []).map(({ descriptionHtml: _html, acImages, ...rest }) => ({
                  ...rest,
                  acImages: (acImages || []).map(({ dataUrl: _dataUrl, ...imgMeta }) => imgMeta),
                })),
              },
            });
          }
          const s = res?.session;
          const targetStory = res?.storyKey
            ? (s?.stories || []).find((st) => st.storyKey === res.storyKey)
            : null;
          const validationIssues = targetStory
            ? (targetStory.validation?.acIssues || targetStory.validation?.skeletonIssues || [])
            : [];
          return json({
            ok: Boolean(res?.ok),
            action,
            sessionId: s?.sessionId || '',
            revisionSeq: s?.revisionSeq ?? 0,
            phase: s?.phase || '',
            counts: s?.counts || {},
            uncoveredReqItemsCount: Array.isArray(s?.uncoveredReqItems) ? s.uncoveredReqItems.length : 0,
            ...(res?.storyKey ? { storyKey: res.storyKey } : {}),
            ...(Number.isInteger(res?.addedCount) ? { addedCount: res.addedCount } : {}),
            ...(res?.revision?.revisionId ? { revisionId: res.revision.revisionId } : {}),
            ...(validationIssues.length > 0 ? { validationIssues } : {}),
          });
        } catch (err) {
          return withActionHint('forge_workbench_storygen_sync', err, STORYGEN_ACTION_HINTS, action);
        }
      },
    },
  ];
}
