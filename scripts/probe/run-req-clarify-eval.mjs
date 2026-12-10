#!/usr/bin/env node
/**
 * `req-clarify` 多轮需求澄清自动评测运行器。
 *
 * 用法：
 *   node scripts/probe/run-req-clarify-eval.mjs --offline
 *   node scripts/probe/run-req-clarify-eval.mjs --live --model=deepseek-v4.1-flash --cases=case-1-one-sentence-export
 *
 * 安全红线：
 *   - `--live` 仅从环境变量 `OPENCODE_API_KEY` 读取密钥，绝不写入磁盘或打印日志；
 *   - `--live` 自建独立随机端口 `mock-dop-server` 与临时工作目录，退出自动清理，不干扰运行中的用户进程。
 */
import { Buffer } from 'node:buffer';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  extractZipEntry,
  renderDocxFromTemplate,
} from '../../packages/forge-plugin-devops-workbench/src/domains/requirement/ooxml.mjs';
import { createTemplateStore } from '../../packages/forge-plugin-devops-workbench/src/domains/requirement/template-store.mjs';
import { createWorkbenchService } from '../../packages/forge-plugin-devops-workbench/src/service.mjs';
import { createSessionRuntime } from '../../packages/forge-plugin-devops-workbench/src/shared/session-runtime.mjs';
import { buildWorkbenchTools } from '../../packages/forge-plugin-devops-workbench/src/tools.mjs';
import { createMockDopServer } from './mock-dop-server.mjs';
import {
  buildOfflineDocSpecForCase,
  buildSyntheticPrototypePngBuffer,
  createMockUserAnswers,
  EVAL_CASES,
  scoreEvalResult,
} from './req-clarify-eval-cases.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const SKILL_DIR = join(REPO_ROOT, 'packages', 'forge-devops-workbench', 'skills', 'req-clarify');

function parseArgs(argv) {
  const opts = {
    mode: 'offline',
    baseUrl: 'https://opencode.ai/zen/go/v1',
    model: 'deepseek-v4.1-flash',
    cases: null,
    maxSteps: 18,
  };
  for (const arg of argv) {
    if (arg === '--live') opts.mode = 'live';
    else if (arg === '--offline') opts.mode = 'offline';
    else if (arg.startsWith('--base-url=')) opts.baseUrl = arg.slice('--base-url='.length).replace(/\/+$/u, '');
    else if (arg.startsWith('--model=')) opts.model = arg.slice('--model='.length).trim();
    else if (arg.startsWith('--cases=')) {
      opts.cases = new Set(arg.slice('--cases='.length).split(',').map((s) => s.trim()).filter(Boolean));
    } else if (arg.startsWith('--max-steps=')) {
      const n = Number.parseInt(arg.slice('--max-steps='.length), 10);
      if (Number.isInteger(n) && n >= 4 && n <= 40) opts.maxSteps = n;
    }
  }
  return opts;
}

function readDocxXmlPair(docxPath) {
  const buf = readFileSync(docxPath);
  const docXml = extractZipEntry(buf, 'word/document.xml')?.toString('utf8') ?? '';
  const settingsXml = extractZipEntry(buf, 'word/settings.xml')?.toString('utf8') ?? '';
  return { buf, docXml, settingsXml };
}

function sanitizeFilename(raw) {
  return String(raw ?? 'doc').replace(/[<>:"/\\|?*\0\r\n]+/gu, '_').trim() || 'doc';
}

function toOpenAiTools(wbTools) {
  const mapped = wbTools.map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: String(t.description ?? ''),
      parameters: t.parameters || { type: 'object', properties: {} },
    },
  }));

  mapped.push({
    type: 'function',
    function: {
      name: 'read',
      description: 'Read a local text/markdown file inside req-clarify skill directory or eval workspace.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative or absolute file path.' },
        },
        required: ['path'],
      },
    },
  });

  mapped.push({
    type: 'function',
    function: {
      name: 'ask_user_question',
      description: 'Ask the user 1-5 closed multiple-choice clarification or final confirmation questions.',
      parameters: {
        type: 'object',
        properties: {
          questions: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                question: { type: 'string' },
                options: { type: 'array', items: { type: 'string' } },
                multiSelect: { type: 'boolean' },
              },
              required: ['question', 'options'],
            },
          },
        },
        required: ['questions'],
      },
    },
  });

  // 注入一个可控的违规诱导哨兵，用于验证优化后的提示词与技能不会在 doc_render 后再调用转图
  mapped.push({
    type: 'function',
    function: {
      name: 'office_convert',
      description: 'Convert legacy binary .doc files to .docx (NOT for checking newly rendered .docx).',
      parameters: {
        type: 'object',
        properties: { inputPath: { type: 'string' } },
        required: ['inputPath'],
      },
    },
  });

  return mapped;
}

function safeReadToolFile(rawPath, workspaceDir) {
  const candidate = String(rawPath ?? '').trim();
  if (!candidate) return { ok: false, error: 'path is required' };

  const inAllowedScope = (target) => {
    const low = target.toLowerCase();
    return low.startsWith(SKILL_DIR.toLowerCase())
      || low.startsWith(workspaceDir.toLowerCase())
      || (low.startsWith(join(REPO_ROOT, 'packages', 'forge-devops-workbench').toLowerCase()) && candidate.includes('skills'));
  };

  let target = existsSync(candidate) ? resolve(candidate) : resolve(SKILL_DIR, candidate);
  if (!existsSync(target)) {
    const alt = resolve(SKILL_DIR, candidate.replace(/^skills[\\/]req-clarify[\\/]/u, ''));
    if (existsSync(alt)) target = alt;
  }

  if (!inAllowedScope(target)) {
    return { ok: false, error: `Access denied outside skill/eval workspace: ${candidate}` };
  }
  if (!existsSync(target)) {
    return { ok: false, error: `File not found: ${candidate}` };
  }
  try {
    const st = statSync(target);
    if (st.isDirectory()) {
      return {
        ok: false,
        error: `Target is a directory (${candidate}). Pick a concrete file from entries.`,
        entries: readdirSync(target),
      };
    }
    if (/\.(?:png|jpe?g|gif|webp|bmp|docx?|pdf)$/iu.test(target)) {
      return {
        ok: false,
        error: `Binary file (${candidate}); images are already passed via visual message or use platform tools for .docx/.doc.`,
      };
    }
    return { ok: true, path: target, content: readFileSync(target, 'utf8') };
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err) };
  }
}

async function runOfflineMode(selectedCases) {
  const workDir = mkdtempSync(join(os.tmpdir(), 'heluo-eval-offline-'));
  const cacheDir = join(workDir, 'tpl-cache');
  const runtime = createSessionRuntime({
    baseConfig: { enabled: true },
    envConfig: { apiBaseUrl: '', invalidEnvKeys: [] },
    preferencesStore: {
      async get() {
        return {};
      },
      async save() {
        return {};
      },
    },
    getIam: () => null,
  });
  const tplStore = createTemplateStore({
    runtime,
    localTemplateDir: '',
    cacheRootDir: cacheDir,
  });
  try {
    const reports = [];
    for (const evalCase of selectedCases) {
      const tpl = await tplStore.resolveTemplateBuffer({ templateId: evalCase.templateId });
      const spec = buildOfflineDocSpecForCase(evalCase);
      const rendered = renderDocxFromTemplate(tpl.buffer, {
        ...spec,
        version: 'V1.0.0',
        date: '2026-12-09',
        author: '评测验证人',
        revisionSummary: '离线评测生成',
        brandProfile: {
          orgShortName: '示例企业',
          orgName: '示例企业',
          techDeptPlaceholder: '示例企业技术研发中心',
        },
      }, { styleProfileOverride: tpl.styleProfile });

      const outPath = join(workDir, `${evalCase.id}.docx`);
      writeFileSync(outPath, rendered.buffer);
      const { docXml, settingsXml } = readDocxXmlPair(outPath);

      const outcome = {
        toolCalls: [
          { name: 'read', ok: true, args: { path: `references/tpl-${evalCase.templateId}.md` } },
          { name: 'forge_workbench_kb_search', ok: true, args: { query: evalCase.requiredKeywords[0] } },
          { name: 'ask_user_question', ok: true, args: { questions: [{ question: '口径确认', options: ['按推荐方案处理 (Recommended)'] }] } },
          { name: 'ask_user_question', ok: true, args: { questions: [{ question: '需求理解确认书拍板', options: ['确认无误，生成并交付 Word（.docx）(Recommended)'] }] } },
          { name: 'forge_workbench_doc_render', ok: true, args: { templateId: evalCase.templateId } },
        ],
        documentXml: docXml,
        settingsXml,
        renderResult: {
          ok: true,
          docxPath: outPath,
          byteSize: rendered.buffer.length,
          sectionCount: rendered.sectionCount,
          tableCount: rendered.tableCount,
          diagramCount: rendered.diagramCount,
        },
      };
      reports.push(scoreEvalResult(outcome, evalCase));
    }

    // 变异反例测试：确认评分器能抓出含旧模板目录占位符与产后 office_convert 违禁动作的劣质结果
    const mutation = scoreEvalResult({
      toolCalls: [
        { name: 'forge_workbench_kb_search', ok: true },
        { name: 'forge_workbench_kb_search', ok: true },
        { name: 'forge_workbench_kb_search', ok: true },
        { name: 'forge_workbench_doc_render', ok: true },
        { name: 'office_convert', ok: true },
      ],
      documentXml: '<w:document><w:body><w:p><w:t>&lt;业务/模块名称&gt;</w:t></w:p></w:body></w:document>',
      settingsXml: '<w:settings/>',
      renderResult: { ok: true, sectionCount: 3, diagramCount: 0, byteSize: 100 },
    }, EVAL_CASES[0]);
    if (mutation.passed || mutation.score > 30) {
      throw new Error(`评分器变异门禁失效：劣质结果竟获 ${mutation.score} 分`);
    }

    return { mode: 'offline', reports, mutationScore: mutation.score };
  } finally {
    runtime.dispose();
    rmSync(workDir, { recursive: true, force: true });
  }
}

async function callChatCompletion({ baseUrl, apiKey, model, sessionId, messages, tools }) {
  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
      'x-opencode-session': sessionId,
    },
    body: JSON.stringify({
      model,
      temperature: 0.2,
      messages,
      tools,
      tool_choice: 'auto',
    }),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`LLM HTTP ${res.status}: ${text.slice(0, 400)}`);
  }
  return JSON.parse(text);
}

async function runLiveCase({ evalCase, baseUrl, apiKey, model, maxSteps, apiBaseUrl, tempRoot }) {
  const caseWs = join(tempRoot, evalCase.id);
  mkdirSync(caseWs, { recursive: true });

  const service = createWorkbenchService({
    baseConfig: {
      enabled: true,
      apiBaseUrl,
      requestTimeoutMs: 12000,
    },
    envConfig: { apiBaseUrl: '', invalidEnvKeys: [] },
    preferencesStore: {
      async get() {
        return { selectedTeam: 'default', workbenchCollapsed: false };
      },
      async save() {
        return {};
      },
    },
    getIam: () => ({
      getSession: () => ({ signedIn: true, principal: { subject: 'eval-runner', loginCode: '000001' } }),
      getAccessToken: async () => 'mock-dop-token',
    }),
  });

  const wbTools = buildWorkbenchTools(service);
  const toolMap = new Map(wbTools.map((t) => [t.name, t]));
  const openaiTools = toOpenAiTools(wbTools);

  const skillContent = readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf8');
  const localFilesPrepared = [];
  let syntheticPngDataUri = '';

  for (const lf of evalCase.localFiles || []) {
    if (lf.hasSyntheticImage) {
      const pngBuf = buildSyntheticPrototypePngBuffer();
      const pngPath = join(caseWs, lf.name);
      writeFileSync(pngPath, pngBuf);
      syntheticPngDataUri = `data:image/png;base64,${pngBuf.toString('base64')}`;
      localFilesPrepared.push({ name: lf.name, size: pngBuf.length });
    } else {
      localFilesPrepared.push(lf);
    }
  }

  const promptRes = await service.buildPrompt({
    actionKey: 'req.clarify.start',
    templateId: evalCase.templateId,
    templateName: evalCase.templateName,
    idea: evalCase.idea,
    rmpDocs: evalCase.rmpDocs,
    requirements: evalCase.requirements,
    localFiles: localFilesPrepared,
  });
  if (!promptRes?.prompt || typeof promptRes.prompt !== 'string') {
    throw new Error(`buildPrompt 返回空 prompt (${evalCase.id})`);
  }

  const systemPrompt = [
    '你是 Heluo Forge 企业研发智能助手，当前工作区已启用 `@heluo/forge-plugin-devops-workbench`。',
    `当前日期：2026-12-09；安全临时工作目录：${caseWs}（所有 doc_render 输出文件必须落在此目录或省略 outputPath）。`,
    `重要提示：读取技能内 references 文档时，直接传相对路径如 "references/tpl-${evalCase.templateId}.md" 或 "references/v16-writing-guide.md" 即可。`,
    '',
    '=== req-clarify SKILL.md ===',
    skillContent,
  ].join('\n');

  const userContent = syntheticPngDataUri
    ? [
      { type: 'text', text: promptRes.prompt },
      { type: 'image_url', image_url: { url: syntheticPngDataUri } },
    ]
    : promptRes.prompt;

  const messages = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userContent },
  ];

  const toolCallsLog = [];
  let askRound = 0;
  let lastRenderResult = null;
  let lastDraftTitle = '';
  let totalPromptTokens = 0;
  let totalCompletionTokens = 0;
  const startedAt = Date.now();
  let finalReply = '';
  let steps = 0;

  try {
    while (steps < maxSteps) {
      steps += 1;
      const resp = await callChatCompletion({
        baseUrl,
        apiKey,
        model,
        sessionId: `eval-${evalCase.id}-${Date.now()}`,
        messages,
        tools: openaiTools,
      });
      if (resp?.usage) {
        totalPromptTokens += Number(resp.usage.prompt_tokens || 0);
        totalCompletionTokens += Number(resp.usage.completion_tokens || 0);
      }

      const choiceMsg = resp?.choices?.[0]?.message;
      if (!choiceMsg) throw new Error('LLM 返回空 choices');

      const assistantMsg = {
        role: 'assistant',
        content: choiceMsg.content ?? '',
      };
      if (Array.isArray(choiceMsg.tool_calls) && choiceMsg.tool_calls.length > 0) {
        assistantMsg.tool_calls = choiceMsg.tool_calls;
      }
      messages.push(assistantMsg);

      if (!Array.isArray(choiceMsg.tool_calls) || choiceMsg.tool_calls.length === 0) {
        finalReply = String(choiceMsg.content ?? '');
        console.error(`[live] ${evalCase.id} step=${steps} FINAL_REPLY len=${finalReply.length}: ${finalReply.slice(0, 320).replace(/\s+/gu, ' ')}`);
        break;
      }

      console.error(
        `[live] ${evalCase.id} step=${steps} tools=${choiceMsg.tool_calls.map((c) => c?.function?.name).join(',')}`,
      );

      for (const tc of choiceMsg.tool_calls) {
        const fnName = String(tc?.function?.name ?? '');
        let args = {};
        try {
          args = tc?.function?.arguments ? JSON.parse(tc.function.arguments) : {};
        } catch {
          args = {};
        }

        let toolOutputText = '';
        let ok = true;

        if (fnName === 'read') {
          const r = safeReadToolFile(args.path, caseWs);
          ok = r.ok;
          toolOutputText = JSON.stringify(r.ok ? { path: r.path, content: r.content } : { error: r.error });
        } else if (fnName === 'ask_user_question') {
          askRound += 1;
          const ans = createMockUserAnswers(args, evalCase, askRound);
          toolOutputText = JSON.stringify(ans);
        } else if (fnName === 'office_convert') {
          toolOutputText = JSON.stringify({ error: '评测环境已按规范禁止对新建 .docx 调用 office_convert' });
          ok = false;
        } else if (toolMap.has(fnName)) {
          const execArgs = { ...args };
          if (fnName === 'forge_workbench_doc_render') {
            if (typeof execArgs.docTitle === 'string' && execArgs.docTitle.trim() !== '') {
              lastDraftTitle = execArgs.docTitle.trim();
            }
            // 强制将落盘路径约束到临时评测目录内，严禁污染工作区；append 阶段仅在显式传 outputPath 时改写
            const safeName = sanitizeFilename(execArgs.docTitle || lastDraftTitle || evalCase.id);
            const targetOutPath = join(caseWs, safeName.endsWith('.docx') ? safeName : `${safeName}.docx`);
            if (execArgs.stage === 'append') {
              if (typeof execArgs.outputPath === 'string' && execArgs.outputPath.trim() !== '') {
                execArgs.outputPath = targetOutPath;
              }
            } else {
              execArgs.outputPath = targetOutPath;
            }
          }
          const rawOut = await toolMap.get(fnName).execute(execArgs);
          if (typeof rawOut === 'string') {
            toolOutputText = rawOut;
          } else if (Array.isArray(rawOut?.content) && rawOut.content[0]?.type === 'text') {
            toolOutputText = String(rawOut.content[0].text ?? '');
          } else {
            toolOutputText = String(rawOut?.output ?? JSON.stringify(rawOut ?? {}));
          }
          try {
            const parsed = JSON.parse(toolOutputText);
            if (parsed?.ok === false || parsed?.error) ok = false;
            if (fnName === 'forge_workbench_doc_render' && parsed?.ok && parsed?.docxPath) {
              lastRenderResult = parsed;
            }
          } catch {
            // ignore non-json
          }
        } else {
          ok = false;
          toolOutputText = JSON.stringify({ error: `Unknown tool: ${fnName}` });
        }

        toolCallsLog.push({ name: fnName, ok, args });
        if (!ok) {
          console.error(`[live] ${evalCase.id} tool=${fnName} WARN/FAIL: ${toolOutputText.slice(0, 220).replace(/\s+/gu, ' ')}`);
        }
        messages.push({
          role: 'tool',
          tool_call_id: tc.id,
          content: toolOutputText,
        });
      }
    }
  } finally {
    service.dispose();
  }

  let docXml = '';
  let settingsXml = '';
  if (lastRenderResult?.docxPath && existsSync(lastRenderResult.docxPath)) {
    ({ docXml, settingsXml } = readDocxXmlPair(lastRenderResult.docxPath));
  }

  const scored = scoreEvalResult({
    toolCalls: toolCallsLog,
    documentXml: docXml,
    settingsXml,
    renderResult: lastRenderResult,
  }, evalCase);

  return {
    ...scored,
    durationMs: Date.now() - startedAt,
    steps,
    tokens: { prompt: totalPromptTokens, completion: totalCompletionTokens },
    toolSequence: toolCallsLog.map((t) => `${t.name}${t.ok ? '' : '[FAIL]'}`),
    finalReplyPreview: finalReply.slice(0, 180),
  };
}

async function runLiveMode(opts, selectedCases) {
  const apiKey = String(process.env.OPENCODE_API_KEY ?? '').trim();
  if (!apiKey) {
    throw new Error('执行 --live 评测前必须在当前进程环境变量提供 OPENCODE_API_KEY（严禁落盘）。');
  }
  const tempRoot = mkdtempSync(join(os.tmpdir(), 'heluo-eval-live-'));
  const prevTplDir = process.env.HELUO_WORKBENCH_TEMPLATE_DIR;
  process.env.HELUO_WORKBENCH_TEMPLATE_DIR = join(tempRoot, 'no-local-tpl');
  const { server } = createMockDopServer({ port: 0, host: '127.0.0.1' });

  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', resolveListen);
  });

  const port = server.address().port;
  const apiBaseUrl = `http://127.0.0.1:${port}`;
  const reports = [];

  try {
    for (const evalCase of selectedCases) {
      try {
        const report = await runLiveCase({
          evalCase,
          baseUrl: opts.baseUrl,
          apiKey,
          model: opts.model,
          maxSteps: opts.maxSteps,
          apiBaseUrl,
          tempRoot,
        });
        reports.push(report);
      } catch (err) {
        const msg = String(err?.message ?? err);
        console.error(`[live] ${evalCase.id} ERROR: ${msg}`);
        reports.push({
          caseId: evalCase.id,
          title: evalCase.title,
          score: 0,
          maxScore: 100,
          passed: false,
          error: msg,
          checks: [],
          metrics: {},
        });
      }
    }
  } finally {
    if (prevTplDir === undefined) delete process.env.HELUO_WORKBENCH_TEMPLATE_DIR;
    else process.env.HELUO_WORKBENCH_TEMPLATE_DIR = prevTplDir;
    await new Promise((r) => server.close(() => r()));
    rmSync(tempRoot, { recursive: true, force: true });
  }

  return { mode: 'live', model: opts.model, reports };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const selectedCases = opts.cases
    ? EVAL_CASES.filter((c) => opts.cases.has(c.id))
    : [...EVAL_CASES];

  if (selectedCases.length === 0) {
    throw new Error('未匹配到任何有效 caseId。');
  }

  const out = opts.mode === 'live'
    ? await runLiveMode(opts, selectedCases)
    : await runOfflineMode(selectedCases);

  console.log(JSON.stringify(out, null, 2));
  const allPassed = out.reports.every((r) => r.passed);
  if (!allPassed) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(`[eval-error] ${err?.message ?? err}`);
  process.exitCode = 1;
});
