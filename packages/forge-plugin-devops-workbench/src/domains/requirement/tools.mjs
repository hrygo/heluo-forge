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
]);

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
        'Controlled write tool to submit one or more published RDP requirement documents for OA approval via ' +
        'the two-step RDP workflow: (1) POST /vrm/business/createBusinessTask to obtain busReqId, then ' +
        '(2) POST /rms/dataSync/demandSynchronization to trigger OA flow. ' +
        'MANDATORY SAFETY GATE: You MUST first read the documents, draft requirementName / demandBackground / ' +
        'description, display the full preview to the user, and obtain explicit confirmation before passing ' +
        'confirmed: true. If step 1 succeeded and step 2 failed, retry with the returned busReqId to avoid creating ' +
        'duplicate business requirement records.',
      parameters: {
        type: 'object',
        properties: {
          confirmed: {
            type: 'boolean',
            description: 'Must be explicitly true ONLY after the user has reviewed and confirmed the full proposal.',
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
  ];
}
