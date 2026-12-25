/**
 * 需求域只读模型工具集（需求、用户故事及 RMP 文档只读工具，对齐 CORP-DSH-ENG-003）。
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
  'forge_workbench_template_fetch',
  'forge_workbench_doc_render',
  'forge_workbench_doc_deliver',
  'forge_workbench_oa_req_docs_list',
  'forge_workbench_oa_req_propose',
  'forge_workbench_docgen_sync',
]);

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
      base.images = sec.images.map((img) => ({ assetId: img.assetId, caption: img.caption || '' }));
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
    base.images = sec.images.map((img) => ({ assetId: img.assetId, caption: img.caption || '' }));
  }
  return base;
}

function compactGetSessionForAgent(res, args = {}) {
  if (!res || typeof res !== 'object' || !res.session) return res;
  const sess = res.session;
  const filterScope = String(args?.scope ?? '').trim();
  const filterId = String(args?.chapterId ?? args?.sectionId ?? '').trim();

  // 按单节精准读取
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

  // 全量读取时剔除 blocks/paragraphs 双倍重复，并按当前阶段合理控制非活跃区体积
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
    nextHint = 'Batch synced to STEP 3 canvas. Continue calling append_outline_nodes (<=6 nodes per batch) for remaining chapters, or summarize once all chapters are synced.';
  } else if (action === 'upsert_analysis_section') {
    nextHint = 'Section synced to STEP 2 canvas. Continue calling upsert_analysis_section for remaining sections.';
  } else if (action === 'upsert_chapter') {
    const done = sess.progress?.completedChapters ?? 0;
    const total = sess.progress?.totalChapters ?? 0;
    nextHint = done < total
      ? `Chapter synced (${done}/${total}). Proceed to next chapter with update_progress -> upsert_chapter.`
      : `All ${total} chapters synced to STEP 4 canvas. Notify user to review, run optional EGM review, or land to RDP.`;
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
 * 构造需求域只读工具定义。
 *
 * @param {{
 *   readRequirementDetail: Function,
 *   readStoryDetail: Function,
 *   searchRmpDocs: Function,
 *   getRmpOutline: Function,
 *   readRmpSection: Function,
 * }} service
 */
export function buildRequirementTools(service) {
  return [
    {
      name: 'forge_workbench_requirement_read',
      description:
        'Read-only lookup of a single requirement detail from DevOps platform (requirement number, title, ' +
        'stage/state, manager & businessOwner, sanitized background/description, linked RDP documents, and portalUrl). ' +
        'Never writes to the platform.',
      parameters: {
        type: 'object',
        properties: {
          requirementId: {
            type: 'string',
            description: 'Requirement id or requirement number (e.g. REQ-2026-0001 or <requirement-id>).',
          },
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
      description:
        'Read-only lookup of a user story detail (story code, summary, parent requirement, existing acceptance ' +
        'criteria, associated systemChanges codes for forge_devops_change_context, optional sprint estimate, and portalUrl). ' +
        'Never writes to the platform.',
      parameters: {
        type: 'object',
        properties: {
          storyId: {
            type: 'string',
            description: 'Story id or code (e.g. STORY-2026-0001 or <story-id>).',
          },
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
      description:
        'Search requirement specification documents in RDP (Requirements Management Platform) via /sso exchange. ' +
        'Returns document ids, docname, version, status, and portalUrl.',
      parameters: {
        type: 'object',
        properties: {
          quickSearch: { type: 'string', description: 'Keyword matching doc name or code (optional).' },
          reqCode: { type: 'string', description: 'Optional requirement code filter.' },
          latestOnly: { type: 'boolean', description: 'Whether to query latest published versions only.' },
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
      description:
        'Read the section outline tree of an RDP document (using form-urlencoded query) so specific section iids ' +
        'can be read via forge_workbench_rmp_section_read.',
      parameters: {
        type: 'object',
        properties: {
          docId: { type: 'string', description: 'RDP document id (docid / iid).' },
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
      description:
        'Read sanitized plain text content of a single RDP document outline section by iid. ' +
        'Detects <p class="nodata"></p> empty placeholders and truncates beyond 16 KiB UTF-8.',
      parameters: {
        type: 'object',
        properties: {
          iid: { type: 'string', description: 'RDP section id (idoc_id / iid from outline tree).' },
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
      description:
        'Semantic RAG search against enterprise knowledge bases. Uses EKB direct vector search (/ekb/api/openapi/ai/v1/vector/search) ' +
        'with score filtering and scoped KB routing when configured, and automatically falls back to /rdp/vpgatway/aiprovider/api/llm/search. ' +
        'Returns ranked chunks (exact string IDs, sourceName, rerank score) and optionally expands full .docx text via expandDocName.',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'Business term, architecture question, or requirement phrase to retrieve from the knowledge base.',
          },
          scope: {
            type: 'string',
            enum: ['requirement', 'architecture', 'all'],
            description: 'Target knowledge base scope when using EKB direct search: requirement (default), architecture, or all.',
          },
          knowledgeIds: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional list of pure numeric knowledge base IDs overriding scope defaults (must not use tenantId-kbId hyphen format).',
          },
          topK: {
            type: 'integer',
            description: 'Maximum chunks to return (1-20, default 8).',
          },
          minScore: {
            type: 'number',
            description: 'Minimum rerank score threshold in [0, 1] to filter low-score noise (defaults to runtime config or 0.35 for EKB direct).',
          },
          mode: {
            type: 'string',
            enum: ['auto', 'ekb', 'proxy'],
            description: 'Routing mode: auto (default: EKB direct when configured, fallback to proxy), ekb, or proxy.',
          },
          expandDocName: {
            type: 'string',
            description: 'Optional sourceName from a hit to resolve via listPageByDocVer (handles ..docx suffixes) and download full docx text.',
          },
          maxExpandChars: {
            type: 'integer',
            description: 'Optional character cap (1000-32000, default 12000) when expandDocName is specified.',
          },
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
      description:
        'List or download binary attachments attached to a DevOps requirement (/asd/api/requirement/.../attachment). ' +
        'Downloads are saved to an isolated temporary path (up to 20 MiB) and flag legacy .doc files (needsDocConvert) ' +
        'for conversion via office_convert.',
      parameters: {
        type: 'object',
        properties: {
          requirementId: {
            type: 'string',
            description: 'DevOps requirement UUID or requirement number.',
          },
          action: {
            type: 'string',
            enum: ['list', 'download'],
            description: 'Use "list" to inspect attachments metadata or "download" to fetch one attachment locally.',
          },
          attachmentId: {
            type: 'string',
            description: 'Required 32-char attachment UUID when action is "download".',
          },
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
      description:
        'Read-only parser for local or downloaded .docx and .pdf reference documents. Extracts section/page text and ' +
        'tables, pulls embedded PNG/JPEG/GIF/WebP images to an isolated staging directory (returning per-section ' +
        'imageCount, filePaths, dimensions, imageSummary, and visionGuidance for read_image or text-only fallback). ' +
        'Does not support legacy binary .doc directly (call office_convert first).',
      parameters: {
        type: 'object',
        properties: {
          filePath: {
            type: 'string',
            description: 'Local absolute or workspace path to a .docx or .pdf file.',
          },
          extractImages: {
            type: 'boolean',
            description: 'Whether to extract embedded images to isolated staging files for read_image (default true).',
          },
          maxImages: {
            type: 'integer',
            description: 'Optional cap on extracted images per document (0-24, default 24).',
          },
          maxChars: {
            type: 'integer',
            description: 'Optional text budget across sections (2000-40000, default 24000).',
          },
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
      name: 'forge_workbench_template_fetch',
      description:
        'Optional template sync utility: list templates or sync and inspect a .docx master file. Note that standard templates ' +
        'are already pre-parsed in static req-clarify references and cached locally, so normal document generation should ' +
        'directly call forge_workbench_doc_render without parsing template headings on every turn. Never calls getTabContent.',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['list', 'fetch'],
            description: 'Use "list" to view templates or "fetch" to sync/inspect the cached .docx master path and outline.',
          },
          templateId: {
            type: 'string',
            description: 'Optional template id/docId/key when action is "fetch" (defaults to Business Requirement Spec V1.6).',
          },
          includeOutline: {
            type: 'boolean',
            description: 'Whether to extract Heading1-Heading5 structure from the .docx file (default true).',
          },
          forceRefresh: {
            type: 'boolean',
            description: 'Force re-downloading from RDP and refreshing persistent template cache (default false).',
          },
        },
        required: ['action'],
        additionalProperties: false,
      },
      output: TOOL_OUTPUT,
      async execute(args) {
        try {
          if (args?.action === 'list') {
            return json(await service.listTemplates());
          }
          if (args?.action === 'fetch') {
            return json(await service.fetchTemplate({
              templateId: args?.templateId ?? '',
              includeOutline: args?.includeOutline !== false,
              forceRefresh: Boolean(args?.forceRefresh),
            }));
          }
          return toolFailure(
            'forge_workbench_template_fetch',
            new Error(`Unsupported action: ${String(args?.action ?? '')}`),
          );
        } catch (err) {
          return toolFailure('forge_workbench_template_fetch', err);
        }
      },
    },
    {
      name: 'forge_workbench_doc_render',
      description:
        'Render a formatted .docx requirement document deterministically from the selected official or bundled template ' +
        '(preserving styles, numbering, cover, dynamically rebuilt TOC with bookmarks, revision table, header/footer, media, ' +
        'color-coded tables, and native OOXML flowcharts/architecture maps/wireframes), and by default (autoDeliver: true) validate ' +
        'and publish the workbench delivery card in one step. Supports both single-shot rendering and chunked staged drafting ' +
        '(strongly recommended for full V1.6 documents >10 sections to avoid gateway stream timeouts: call stage="append" in 1-2 ' +
        'batches to accumulate chapters using the returned draftId, then finalize with the same draftId and stage="render"). ' +
        'Once stage="render" returns ok: true, do NOT call office_convert, office_render, pwsh, or external scripts to re-inspect ' +
        'or re-render the generated .docx.',
      parameters: {
        type: 'object',
        properties: {
          stage: {
            type: 'string',
            enum: ['render', 'append'],
            description:
              'Execution stage: "append" stages a batch of sections into an in-memory draft (returning draftId) without writing ' +
              '.docx yet; "render" (default) renders the final .docx (merging accumulated draft sections when draftId is given) ' +
              'and optionally publishes the delivery card.',
          },
          draftId: {
            type: 'string',
            description:
              'Optional draft handle returned by a prior stage="append" call. Reuse the same draftId for subsequent append ' +
              'batches and the final stage="render" call.',
          },
          docTitle: {
            type: 'string',
            description:
              'Finalized requirement document title (used as default output filename; required on single-shot render or first append ' +
              'batch, inherited on later draft calls if omitted).',
          },
          templateId: {
            type: 'string',
            description: 'Target template key or online templateId (e.g. "business-req-v1.6" or "business-req-initiation-v1.6").',
          },
          outputPath: {
            type: 'string',
            description: 'Optional target .docx path in workspace (if omitted, safely writes to a managed path under docTitle.docx).',
          },
          coverSubject: {
            type: 'string',
            description: 'Optional cover page subject replacing XX业务 / XX项目 placeholder on cover table.',
          },
          version: { type: 'string', description: 'Optional document version for revision table (default "V1.0.0").' },
          date: { type: 'string', description: 'Optional date string (YYYY-MM-DD, defaults to today).' },
          author: { type: 'string', description: 'Optional author name for revision table.' },
          reviewer: { type: 'string', description: 'Optional reviewer name for revision table.' },
          revisionSummary: { type: 'string', description: 'Optional first-row revision description.' },
          sections: {
            type: 'array',
            description:
              'Ordered structured content sections with level (1-5), heading, paragraphs[], tables[] (headers/rows or matrixRows), ' +
              'and optional diagrams[] (native OOXML flowchart, layered architecture map, or low-fi wireframe). Required for single-shot ' +
              'render and each stage="append" batch; optional on final stage="render" with draftId when only finalizing staged sections.',
            items: {
              type: 'object',
              properties: {
                level: { type: 'integer' },
                heading: { type: 'string' },
                paragraphs: { type: 'array', items: { type: 'string' } },
                tables: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      caption: { type: 'string' },
                      headers: { type: 'array', items: { type: 'string' } },
                      rows: { type: 'array', items: { type: 'array' } },
                      colCount: { type: 'integer' },
                      matrixRows: { type: 'array', items: { type: 'array' } },
                      headerFill: { type: 'string' },
                      headerColor: { type: 'string' },
                    },
                  },
                },
                diagrams: {
                  type: 'array',
                  description: 'Optional native editable OOXML flowcharts, layered functional architecture maps, or low-fi UI wireframes embedded directly inside the Word section.',
                  items: {
                    type: 'object',
                    properties: {
                      title: { type: 'string', description: 'Figure caption shown above the diagram.' },
                      type: { type: 'string', enum: ['flowchart', 'architecture', 'wireframe'], description: 'Diagram kind: "flowchart" for process/swimlane flow, "architecture" for layered functional map, or "wireframe" for low-fi UI wireframe.' },
                      description: { type: 'string', description: 'Fallback summary when steps/layers/layout are concise.' },
                      note: { type: 'string', description: 'Optional bottom footnote for architecture or diagram blocks.' },
                      layers: {
                        type: 'array',
                        description: 'Layered modules for type="architecture" (functional distribution diagram).',
                        items: {
                          type: 'object',
                          properties: {
                            name: { type: 'string', description: 'Layer title (e.g. presentation, service, data/integration).' },
                            fill: { type: 'string', description: 'Optional 6-char hex background color for the layer header cell.' },
                            modules: {
                              type: 'array',
                              description: 'Module names or objects { name, tag?, items? } within this layer.',
                              items: {},
                            },
                          },
                        },
                      },
                      steps: {
                        type: 'array',
                        description: 'Ordered process steps for type="flowchart".',
                        items: {
                          type: 'object',
                          properties: {
                            label: { type: 'string', description: 'Step title or action.' },
                            role: { type: 'string', description: 'Optional swimlane actor/system.' },
                            note: { type: 'string', description: 'Optional side annotation or rule.' },
                            branch: { type: 'string', description: 'Optional transition/branch label to next step.' },
                          },
                        },
                      },
                      layout: {
                        type: 'object',
                        description: 'Structured UI layout for type="wireframe" (pageTitle, navTabs[], filters[], cards[], tableColumns[], actions[], blocks[]).',
                      },
                      pageTitle: { type: 'string' },
                      navTabs: { type: 'array', items: { type: 'string' } },
                      filters: { type: 'array', items: { type: 'string' } },
                      cards: {
                        type: 'array',
                        items: {
                          type: 'object',
                          properties: {
                            title: { type: 'string' },
                            value: { type: 'string' },
                          },
                        },
                      },
                      tableColumns: { type: 'array', items: { type: 'string' } },
                      actions: { type: 'array', items: { type: 'string' } },
                      blocks: {
                        type: 'array',
                        items: {
                          type: 'object',
                          properties: {
                            kind: { type: 'string', description: 'tabs | filters | kpi | form | table | actions | panel' },
                            label: { type: 'string' },
                            items: { type: 'array', items: { type: 'string' } },
                            columns: { type: 'array', items: { type: 'string' } },
                          },
                        },
                      },
                    },
                  },
                },
              },
              required: ['heading'],
            },
          },
          sourceRefs: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional reference citations (req codes, RMP docs, RAG hit names).',
          },
          reqCode: { type: 'string', description: 'Optional linked requirement code.' },
          markdownPath: { type: 'string', description: 'Optional companion Markdown draft path.' },
          autoDeliver: {
            type: 'boolean',
            description: 'Whether to immediately register the deliverable card (default true).',
          },
        },
        required: [],
        additionalProperties: false,
      },
      output: TOOL_OUTPUT,
      async execute(args, exec) {
        try {
          const trustedWorkspaceRoots = extractTrustedWorkspaceRoots(exec);
          return json(await service.renderDocument({
            stage: args?.stage,
            draftId: args?.draftId,
            docTitle: args?.docTitle,
            templateId: args?.templateId,
            outputPath: args?.outputPath,
            coverSubject: args?.coverSubject,
            version: args?.version,
            date: args?.date,
            author: args?.author,
            reviewer: args?.reviewer,
            revisionSummary: args?.revisionSummary,
            sections: args?.sections,
            sourceRefs: args?.sourceRefs,
            reqCode: args?.reqCode,
            markdownPath: args?.markdownPath,
            autoDeliver: args?.autoDeliver,
          }, { trustedWorkspaceRoots }));
        } catch (err) {
          return toolFailure('forge_workbench_doc_render', err);
        }
      },
    },
    {
      name: 'forge_workbench_doc_deliver',
      description:
        'Validate a generated .docx requirement document on disk (file integrity, ZIP header, OOXML structure) ' +
        'and register delivery metadata so the workbench delivery card is rendered in chat for download and preview.',
      parameters: {
        type: 'object',
        properties: {
          docTitle: {
            type: 'string',
            description: 'Human-readable document title for the finalized requirement document.',
          },
          templateName: {
            type: 'string',
            description: 'Name of the template used (e.g. "业务需求说明书（V1.6）").',
          },
          docxPath: {
            type: 'string',
            description: 'Absolute or workspace-accessible path of the generated non-empty .docx file.',
          },
          markdownPath: {
            type: 'string',
            description: 'Optional companion Markdown draft path.',
          },
          sectionCount: {
            type: 'integer',
            description: 'Optional count of effective sections populated in the document.',
          },
          sourceRefs: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional list of reference citations (req codes, RMP docs, RAG hit names, attachments).',
          },
          reqCode: {
            type: 'string',
            description: 'Optional linked requirement code (reserved for phase-2 save-to-RMP prefill).',
          },
        },
        required: ['docTitle', 'templateName', 'docxPath'],
        additionalProperties: false,
      },
      output: TOOL_OUTPUT,
      async execute(args, exec) {
        try {
          const trustedWorkspaceRoots = extractTrustedWorkspaceRoots(exec);
          return json(await service.deliverDocument({
            docTitle: args?.docTitle,
            templateName: args?.templateName,
            docxPath: args?.docxPath,
            markdownPath: args?.markdownPath,
            sectionCount: args?.sectionCount,
            sourceRefs: args?.sourceRefs,
            reqCode: args?.reqCode,
          }, { trustedWorkspaceRoots }));
        } catch (err) {
          return toolFailure('forge_workbench_doc_deliver', err);
        }
      },
    },
    {
      name: 'forge_workbench_oa_req_docs_list',
      description:
        'Read-only lookup of published RDP requirement documents owned by the current user that have not yet ' +
        'been proposed to OA (/rdp/vpgatway/vrmprovider/rms/api/listReqDoc). Use this to verify candidate docIds ' +
        'and latest published versions before drafting an OA requirement approval proposal.',
      parameters: {
        type: 'object',
        properties: {
          listAll: {
            type: 'boolean',
            description: 'Optional flag passed to listReqDoc when querying broader unproposed documents (default false).',
          },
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
      description:
        'Draft or submit one or more published RDP requirement documents for OA approval. ' +
        'PREFERRED WORKFLOW: After reading the document contents and summarizing requirementName / demandBackground / ' +
        'description, call this tool FIRST with mode="draft" and confirmed=false. That renders an interactive, ' +
        'editable "OA 需求提出审批单" form card right below your reply so the user can edit any field and click ' +
        'the "发送 OA 审批" button directly in the chat. ' +
        'Only pass mode="submit" with confirmed=true if the user explicitly asks you in text to submit directly ' +
        'after reviewing the full preview. If step 1 succeeded and step 2 failed, retry with the returned busReqId ' +
        'to avoid creating duplicate business requirement records.',
      parameters: {
        type: 'object',
        properties: {
          mode: {
            type: 'string',
            enum: ['draft', 'submit'],
            description:
              'Use "draft" (read-only, zero upstream writes) to render the interactive editable OA approval form ' +
              'card in the chat for the user to review and click "发送 OA 审批". Defaults to "submit".',
          },
          confirmed: {
            type: 'boolean',
            description: 'Must be false when mode="draft". Must be explicitly true ONLY for mode="submit" after explicit user confirmation.',
          },
          docs: {
            type: 'array',
            description: 'One or more published RDP documents to associate (each must contain docId).',
            items: {
              type: 'object',
              properties: {
                docId: { type: 'string', description: 'RDP document primary key (idoc_id / docId).' },
                iid: { type: 'string', description: 'Optional RDP list item iid.' },
                code: { type: 'string', description: 'Optional document code.' },
                name: { type: 'string', description: 'Optional document name.' },
                version: { type: 'string', description: 'Optional published version.' },
                departmentName: { type: 'string', description: 'Optional proposing department name.' },
                ownerName: { type: 'string', description: 'Optional document owner name.' },
                docType: { type: 'string', description: 'Optional document type label.' },
                createdDate: { type: 'string', description: 'Optional creation date.' },
              },
              required: ['docId'],
            },
          },
          requirementName: {
            type: 'string',
            description: 'Business requirement title (sbussinessname). Required when busReqId is not provided.',
          },
          demandBackground: {
            type: 'string',
            description: 'Business background and necessity analysis (sdemandbackground). Required when busReqId is not provided.',
          },
          description: {
            type: 'string',
            description: 'Requirement overview (sdescription). Required when busReqId is not provided.',
          },
          assignDate: {
            type: 'string',
            description: 'Optional application date in YYYY-MM-DD format (defaults to today).',
          },
          busReqId: {
            type: 'string',
            description: 'Optional existing busReqId returned from a prior step-1 success when retrying step-2 sync only.',
          },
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
      description:
        'Synchronize local in-memory 4-stage business requirement drafting workspace state (phase progress, ETA estimation, ' +
        'STEP 2 analysis document, STEP 3 rich outline with tables, STEP 4 incremental per-chapter drafts, and non-destructive ' +
        'regeneration previews) with the right-hand workbench panel. Strictly local memory only: NEVER writes to external DOP/RDP servers.',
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
            description:
              'Workspace sync operation (keep each call small <=3000 chars for fast streaming & retry safety): ' +
              '"init_session" creates/attaches a session; "get_session" reads latest user edits (returns full session); ' +
              '"update_progress" updates live step label/phase/activeChapterId; "upsert_analysis_section" (PREFERRED for STEP 2, 1 section/call) ' +
              'or "set_analysis" populates STEP 2 analysis; "append_outline_nodes" (PREFERRED for STEP 3: send <=6 nodes per batch, ' +
              'set replace=true on batch 1 to clear placeholder) or "set_outline" (only for small outlines <=6 nodes) publishes STEP 3 outline; ' +
              '"upsert_chapter" pushes one completed STEP 4 chapter immediately; "propose_revision" sends a regeneration candidate ' +
              'without overwriting existing text. Write actions return a compact <500B receipt to preserve context budget.',
          },
          sessionId: { type: 'string', description: 'Target workspace sessionId (or "latest").' },
          docTitle: { type: 'string', description: 'Business requirement document title.' },
          templateId: { type: 'string', description: 'Target templateId ("business-req-v1.6" or "business-req-initiation-v1.6").' },
          themeSummary: { type: 'string', description: 'Concise requirement theme summary.' },
          phase: {
            type: 'string',
            enum: ['define', 'analyze', 'outline', 'draft'],
            description: 'Current 4-stage workflow phase (define | analyze | outline | draft).',
          },
          stepLabel: { type: 'string', description: 'Short human-readable live status shown on the progress bar.' },
          percent: { type: 'integer', description: 'Optional progress percentage hint (0-100).' },
          activeChapterId: { type: 'string', description: 'Chapter id currently being drafted (highlights section and starts ETA timer).' },
          clarification: {
            type: 'object',
            description: 'Optional clarification summary ({ round, understood[], openQuestions[], assumptions[] }).',
          },
          egmReview: {
            type: 'object',
            description: 'Optional EGM Goldfish review summary ({ status, outlineStatus, findingsSummary }).',
          },
          analysisSections: {
            type: 'array',
            description: 'STEP 2 requirement analysis sections [{ id?, level?, heading, paragraphs?, content?, tables? }] for action="set_analysis".',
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
            description: 'STEP 3 rich outline items [{ id?, level, heading, guidance?, paragraphs?, tables? }] for action="append_outline_nodes" (recommended <=6 items/batch) or "set_outline".',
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
          replace: {
            type: 'boolean',
            description: 'For action="append_outline_nodes": set true ONLY on the first batch to replace default placeholder nodes; omit or false on subsequent batches.',
          },
          done: {
            type: 'boolean',
            description: 'Set true on the final batch/section of the current stage (e.g. last append_outline_nodes or last analysis section) to mark syncing complete on the right-hand canvas.',
          },
          blocks: {
            type: 'array',
            items: { type: 'object' },
            description: 'Optional ordered rich blocks ([{ type: "paragraph", text } | { type: "table", caption?, headers[], rows[][] } | { type: "image", assetId, caption? }]).',
          },
          scope: {
            type: 'string',
            enum: ['analysis', 'outline', 'chapter'],
            description: 'Target document scope for action="propose_revision" or filtered action="get_session".',
          },
          sectionId: { type: 'string', description: 'Target section id for "upsert_analysis_section", "propose_revision", or single-section "get_session".' },
          chapterId: { type: 'string', description: 'Target chapter id for action="upsert_chapter", "propose_revision", or single-chapter "get_session".' },
          level: { type: 'integer', description: 'Heading level (1-5).' },
          heading: { type: 'string', description: 'Section/chapter heading.' },
          paragraphs: { type: 'array', items: { type: 'string' }, description: 'Structured paragraphs.' },
          content: { type: 'string', description: 'Plain/Markdown paragraph text alternative.' },
          tables: { type: 'array', items: { type: 'object' }, description: 'Optional structured tables ({ caption?, headers[], rows[][] }).' },
          images: { type: 'array', items: { type: 'object' }, description: 'Optional user-uploaded image references ({ assetId, caption? }) inherited from prior steps.' },
          diagrams: { type: 'array', items: { type: 'object' }, description: 'Optional native OOXML diagrams.' },
          sourceRefs: { type: 'array', items: { type: 'string' }, description: 'Optional source citations used in this chapter.' },
          reqCode: { type: 'string', description: 'Optional linked DOP requirement code.' },
          instruction: { type: 'string', description: 'Optional user instruction context for action="propose_revision".' },
          mode: { type: 'string', description: 'Optional regeneration mode for action="propose_revision".' },
        },
        required: ['action'],
        additionalProperties: false,
      },
      output: TOOL_OUTPUT,
      async execute(args) {
        try {
          const action = String(args?.action ?? '').trim();
          const res = await service.syncDocgenSession(args ?? {});
          return json(compactDocgenToolResult(action, res, args ?? {}));
        } catch (err) {
          return toolFailure('forge_workbench_docgen_sync', err);
        }
      },
    },
  ];
}
