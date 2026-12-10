/**
 * 需求文档模板目录与母版管理（CORP-DSH-TOOLS-002 §3.4.1 & CORP-DSH-DESIGN-028A §5.1）。
 *
 * 严格约束：
 *   1. 常规场景默认基于固定语义 templateId 与随包脱敏 20-part OOXML 壳（`*.ooxml-shell.json`）+ 品牌档案缓存渲染，零网络下载与解析耗时；
 *      仅当显式传入 `forceRefresh: true` 时通过 `entityid=137` + `rms/api/downloadDoc?docId=<idoc_id>` 拉取在线母版，**禁止**对模板条目调用 `getTabContent` 或 `getOutlineTree`；
 *   2. 母版解析优先级：本地预置官方模板目录（`HELUO_WORKBENCH_TEMPLATE_DIR` 或 `~/.dsh/templates/forge-devops-workbench`）
 *      > 随包脱敏 OOXML 模板壳 + `doc-brand-profile` 品牌档案（`source: 'cached-shell'`）
 *      > 显式 `forceRefresh: true` 在线 `downloadDoc` 与本机持久化同步缓存（`~/.dsh/cache/forge-devops-workbench/templates`）
 *      > 随包极简 JSON 规格兜底（`assets/templates/*.template.json`）；
 *   3. 内存 `styleProfileCache` 按模板唯一提取并缓存 `styles.xml`/`numbering.xml`/表格样式指纹，避免每次重复解析；
 *   4. 当显式传入隔离 `cacheRootDir`（如单元测试）时，随 `runtime.onDispose` / `onConfigChange` 彻底清理。
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ERROR_CODES, WorkbenchError } from '../../shared/errors.mjs';
import {
  buildDocxBufferFromOoxmlShell,
  buildMinimalDocxBuffer,
  buildOutlineTree,
  extractTemplateStyleProfile,
  parseDocxOutlineAndText,
} from './ooxml.mjs';

export const DEFAULT_TEMPLATE_KEY = 'business-req-v1.6';
export const INITIATION_TEMPLATE_KEY = 'business-req-initiation-v1.6';
export const DEFAULT_ASSETS_TEMPLATES_DIR = resolve(
  fileURLToPath(new URL('../../../assets/templates', import.meta.url)),
);

function resolveDefaultDshHome() {
  return process.env.DSH_HOME?.trim() || join(os.homedir(), '.dsh');
}

export function resolveDefaultPersistentTemplateCacheDir() {
  return join(resolveDefaultDshHome(), 'cache', 'forge-devops-workbench', 'templates');
}

export function resolveDefaultLocalTemplateDir() {
  return process.env.HELUO_WORKBENCH_TEMPLATE_DIR?.trim()
    || join(resolveDefaultDshHome(), 'templates', 'forge-devops-workbench');
}

const BUNDLED_TEMPLATES = Object.freeze([
  Object.freeze({
    key: 'business-req-v1.6',
    shellFile: 'business-req-v1.6.ooxml-shell.json',
    specFile: 'business-req-v1.6.template.json',
    name: '（适用需求分析阶段）业务需求说明书V1.6',
    displayPattern: '（适用需求分析阶段）：{orgShortName}_XX业务_业务需求说明书V1.6',
    fileName: '业务需求说明书V1.6.docx',
    reqType: '业务需求（需求分析阶段）',
    reqTypeCode: '10',
    isDefault: true,
    headings: [
      { level: 1, text: '需求概述' },
      { level: 2, text: '背景' },
      { level: 2, text: '目标' },
      { level: 2, text: '相关方' },
      { level: 2, text: '术语定义' },
      { level: 2, text: '参考资料' },
      { level: 1, text: '业务流程' },
      { level: 1, text: '功能清单' },
      { level: 1, text: '产品范围' },
      { level: 1, text: '业务功能类需求' },
      { level: 2, text: '<业务/模块名称>' },
      { level: 3, text: '<一级功能名称>' },
      { level: 4, text: '<二级功能名称>' },
      { level: 5, text: '服务模式属性' },
      { level: 5, text: '业务描述' },
      { level: 5, text: '业务流程' },
      { level: 5, text: '操作步骤' },
      { level: 5, text: '输入输出（关键业务要素）' },
      { level: 5, text: '业务规则' },
      { level: 5, text: '收费场景' },
      { level: 5, text: '凭证要素' },
      { level: 5, text: '核算场景' },
      { level: 5, text: '授权规则' },
      { level: 5, text: '异常处理' },
      { level: 5, text: '备注说明' },
      { level: 1, text: '统计报表类需求' },
      { level: 2, text: '<业务/模块名称>' },
      { level: 3, text: '<一级功能名称>' },
      { level: 4, text: '业务描述' },
      { level: 4, text: '报表表样' },
      { level: 4, text: '业务规则' },
      { level: 1, text: '数据埋点类需求' },
      { level: 2, text: '埋点方案' },
      { level: 3, text: '指标梳理' },
      { level: 3, text: '事件设计' },
      { level: 1, text: '非功能类需求' },
      { level: 2, text: '安全性要求' },
      { level: 2, text: '性能要求' },
      { level: 2, text: '易用性要求' },
      { level: 2, text: '可扩展性要求' },
      { level: 1, text: '附录' },
    ],
  }),
  Object.freeze({
    key: 'business-req-initiation-v1.6',
    shellFile: 'business-req-initiation-v1.6.ooxml-shell.json',
    specFile: 'business-req-initiation-v1.6.template.json',
    name: '（适用项目立项阶段）业务需求方案V1.6',
    displayPattern: '（适用项目立项阶段）：{orgShortName}_XX项目_业务需求方案V1.6',
    fileName: '业务需求方案V1.6.docx',
    reqType: '业务需求（项目立项阶段）',
    reqTypeCode: '10',
    isDefault: false,
    headings: [
      { level: 1, text: '需求概述' },
      { level: 2, text: '背景' },
      { level: 2, text: '建设目标' },
      { level: 2, text: '实施必要性' },
      { level: 1, text: '总体项目范围' },
      { level: 2, text: '功能分布图' },
      { level: 2, text: '功能范围' },
      { level: 1, text: '总体业务流程' },
      { level: 1, text: '总体业务规则' },
      { level: 1, text: '业务异常处理' },
      { level: 1, text: '非功能性需求' },
      { level: 1, text: '业务效益目标' },
    ],
  }),
]);

function rowTemplateLabel(row) {
  return `${String(row?.sname ?? row?.name ?? '')} ${String(row?.sfilename ?? row?.fileName ?? '')} ${String(row?.ireq_type ?? row?.reqType ?? '')}`;
}

function isBusinessRequirementRow(row) {
  const label = rowTemplateLabel(row);
  if (label.includes('软件需求') || label.includes('详细设计')) return false;
  const code = String(row?.ireq_typevpval ?? row?.reqTypeCode ?? '');
  return code === '10' || label.includes('业务需求');
}

function isAnalysisStageTemplate(row) {
  const label = rowTemplateLabel(row);
  return label.includes('需求分析阶段') || label.includes('业务需求说明书');
}

function isInitiationStageTemplate(row) {
  const label = rowTemplateLabel(row);
  return label.includes('项目立项阶段') || label.includes('业务需求方案');
}

function stageOrderOf(row) {
  if (isAnalysisStageTemplate(row)) return 0;
  if (isInitiationStageTemplate(row)) return 1;
  return 2;
}

function guessBundledKey(itemOrId) {
  const txt = typeof itemOrId === 'string'
    ? itemOrId
    : `${itemOrId?.templateId ?? ''} ${itemOrId?.ireq_typevpval ?? ''} ${itemOrId?.name ?? ''} ${itemOrId?.reqType ?? ''} ${itemOrId?.fileName ?? ''}`;
  if (txt.includes('initiation') || txt.includes('立项') || txt.includes('业务需求方案')) {
    return INITIATION_TEMPLATE_KEY;
  }
  return DEFAULT_TEMPLATE_KEY;
}

function matchLocalPresetFile(localDir, bundledKey) {
  if (!localDir || !existsSync(localDir)) return null;
  let files;
  try {
    files = readdirSync(localDir, { withFileTypes: true })
      .filter((e) => e.isFile() && /\.docx$/iu.test(e.name) && !e.name.startsWith('~$'))
      .map((e) => e.name)
      .sort();
  } catch {
    return null;
  }
  if (files.length === 0) return null;

  const isInit = bundledKey === INITIATION_TEMPLATE_KEY;
  const exact = files.find((fn) => {
    if (fn === `${bundledKey}.docx`) return true;
    return isInit
      ? /立项|业务需求方案|initiation/iu.test(fn)
      : (/需求分析|业务需求说明书/iu.test(fn) && !/立项|业务需求方案/iu.test(fn));
  });
  if (!exact) return null;
  return {
    fileName: exact,
    fullPath: join(localDir, exact),
  };
}

/**
 * 创建需求模板目录与 `.docx` 母版缓存管理器。
 *
 * @param {{
 *   runtime: object,
 *   getRmpClient: () => object,
 *   cacheRootDir?: string | null,
 *   localTemplateDir?: string | null,
 *   assetsTemplatesDir?: string | null,
 *   logger?: Function,
 * }} options
 */
export function createTemplateStore({
  runtime,
  getRmpClient,
  cacheRootDir = null,
  localTemplateDir = undefined,
  assetsTemplatesDir = DEFAULT_ASSETS_TEMPLATES_DIR,
  logger,
}) {
  const isPersistentCache = cacheRootDir === null || cacheRootDir === undefined;
  const resolvedLocalDir = localTemplateDir === undefined
    ? resolveDefaultLocalTemplateDir()
    : (typeof localTemplateDir === 'string' ? localTemplateDir.trim() : '');

  let activeCacheDir = '';
  /** @type {Map<string, { docId: string, name: string, fileName: string, reqType: string, localPath: string, byteSize: number }>} */
  const onlineFileCache = new Map();
  /** @type {Map<string, object>} */
  const styleProfileCache = new Map();

  function ensureCacheDir() {
    if (activeCacheDir && existsSync(activeCacheDir)) return activeCacheDir;
    if (isPersistentCache) {
      const persistentDir = resolve(resolveDefaultPersistentTemplateCacheDir());
      mkdirSync(persistentDir, { recursive: true });
      activeCacheDir = persistentDir;
    } else if (cacheRootDir) {
      mkdirSync(cacheRootDir, { recursive: true });
      activeCacheDir = resolve(cacheRootDir);
    } else {
      activeCacheDir = resolve(mkdtempSync(join(os.tmpdir(), 'heluo-wb-tpl-')));
    }
    return activeCacheDir;
  }

  function cleanupCache() {
    onlineFileCache.clear();
    styleProfileCache.clear();
    if (isPersistentCache || !activeCacheDir) {
      activeCacheDir = '';
      return;
    }
    const target = activeCacheDir;
    activeCacheDir = '';
    try {
      rmSync(target, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }

  runtime.onDispose(cleanupCache);
  runtime.onConfigChange(cleanupCache);

  function readCachedStyleProfile(cacheKey, buffer) {
    if (styleProfileCache.has(cacheKey)) {
      return styleProfileCache.get(cacheKey);
    }
    const profile = extractTemplateStyleProfile(buffer);
    styleProfileCache.set(cacheKey, profile);
    return profile;
  }

  async function loadOptionalBrandProfile(signal) {
    if (typeof runtime?.loadBrandProfile !== 'function') return null;
    try {
      return await runtime.loadBrandProfile({ signal });
    } catch {
      return null;
    }
  }

  function bundledListPayload(fallbackReason = '', brandProfile = null) {
    const orgShort = String(brandProfile?.orgShortName || brandProfile?.orgName || '示例企业').trim() || '示例企业';
    return {
      ok: true,
      source: brandProfile?.source === 'aic' ? 'cached-shell' : 'bundled',
      fallbackReason,
      items: BUNDLED_TEMPLATES.map((tpl) => ({
        templateId: tpl.key,
        docId: '',
        code: tpl.key.toUpperCase(),
        name: tpl.displayPattern.replace('{orgShortName}', orgShort),
        fileName: `${orgShort}_${tpl.fileName}`,
        reqType: tpl.reqType,
        reqTypeCode: tpl.reqTypeCode,
        isDefault: tpl.isDefault,
        source: brandProfile?.source === 'aic' ? 'cached-shell' : 'bundled',
      })),
    };
  }

  async function queryOnlineTemplates({ signal, requestId }) {
    if (runtime.disposed || !runtime.configuredApiBaseUrl) {
      return { items: null, reason: '未配置企业 DOP 服务地址' };
    }
    const auth = runtime.resolveAuthSession({ allowSignedOut: true });
    if (!auth.ready) {
      return { items: null, reason: '未登录企业 IAM 会话' };
    }
    const rmp = typeof getRmpClient === 'function' ? getRmpClient() : getRmpClient;
    if (!rmp || typeof rmp.queryPageData !== 'function') {
      return { items: null, reason: 'RDP 客户端不可用' };
    }

    const raw = await rmp.queryPageData({
      sessionKey: auth.sessionKey,
      entityid: '137',
      currentPage: 1,
      numPerPage: 50,
      signal,
      requestId,
    });
    const rows = Array.isArray(raw?.data?.resultList) ? raw.data.resultList : [];
    if (rows.length === 0) {
      return { items: null, reason: '在线实体 137 模板列表为空' };
    }
    const businessRows = rows.filter(isBusinessRequirementRow);
    if (businessRows.length === 0) {
      return { items: null, reason: '在线实体 137 未返回可用的业务需求模板' };
    }
    const mapped = businessRows.map((r) => ({
      templateId: String(r?.iid ?? r?.idoc_id ?? r?.scode ?? ''),
      docId: String(r?.idoc_id ?? ''),
      code: String(r?.scode ?? ''),
      name: String(r?.sname ?? r?.sfilename ?? ''),
      fileName: String(r?.sfilename ?? `${r?.sname ?? '需求模板'}.docx`),
      reqType: String(r?.ireq_type ?? ''),
      reqTypeCode: String(r?.ireq_typevpval ?? ''),
      stageOrder: stageOrderOf(r),
      isDefault: isAnalysisStageTemplate(r),
      source: 'online',
    }));
    mapped.sort((a, b) => a.stageOrder - b.stageOrder || Number(b.isDefault) - Number(a.isDefault));
    const finalItems = mapped.map(({ stageOrder: _stageOrder, ...rest }) => rest);
    let defaultAssigned = false;
    for (const it of finalItems) {
      if (it.isDefault && !defaultAssigned) {
        defaultAssigned = true;
      } else {
        it.isDefault = false;
      }
    }
    if (!defaultAssigned && finalItems[0]) finalItems[0].isDefault = true;
    return { items: finalItems, sessionKey: auth.sessionKey, reason: '' };
  }

  async function listTemplates({ forceOnline = false, signal, requestId = '' } = {}) {
    if (runtime.disposed) {
      throw new WorkbenchError(ERROR_CODES.UNAVAILABLE, 'DOP 工作台插件已停用或正在卸载', { requestId });
    }
    const tracked = runtime.trackController(signal);
    try {
      const brandProfile = await loadOptionalBrandProfile(tracked.controller.signal);
      if (!forceOnline) {
        // 固定使用语义 ID，直接结合品牌接口动态呈现名称，免去每次打开弹窗调 RDP 下载清单
        return bundledListPayload('', brandProfile);
      }
      const online = await queryOnlineTemplates({ signal: tracked.controller.signal, requestId });
      if (online.items) {
        return {
          ok: true,
          source: 'online',
          fallbackReason: '',
          items: online.items,
        };
      }
      return bundledListPayload(online.reason, brandProfile);
    } catch (err) {
      if (err?.code === ERROR_CODES.CONFLICT_BUSY) throw err;
      return bundledListPayload(err?.message ?? '在线模板列表拉取失败');
    } finally {
      tracked.release();
    }
  }

  function loadBundledTemplateBuffer(key, brandProfile = null) {
    const spec = BUNDLED_TEMPLATES.find((t) => t.key === key) ?? BUNDLED_TEMPLATES[0];
    let buffer = null;
    let shellStyleProfile = null;
    let resolvedSource = 'bundled';
    if (assetsTemplatesDir) {
      const shellPath = join(assetsTemplatesDir, spec.shellFile);
      if (existsSync(shellPath)) {
        const shellJson = JSON.parse(readFileSync(shellPath, 'utf8'));
        buffer = buildDocxBufferFromOoxmlShell(shellJson, {
          logoPngBuffer: brandProfile?.logo?.pngBuffer ?? null,
          extentCx: brandProfile?.logo?.extentCx,
          extentCy: brandProfile?.logo?.extentCy,
        });
        shellStyleProfile = shellJson.styleProfile ?? null;
        resolvedSource = 'cached-shell';
      } else {
        const specPath = join(assetsTemplatesDir, spec.specFile);
        if (existsSync(specPath)) {
          const rawSpec = JSON.parse(readFileSync(specPath, 'utf8'));
          buffer = buildMinimalDocxBuffer(rawSpec);
        }
      }
    }
    if (!buffer) {
      buffer = buildMinimalDocxBuffer({
        title: spec.name,
        headings: spec.headings,
        paragraphs: ['本母版由工作台内置中性标准结构生成，可供套壳填充需求正文。'],
      });
    }
    const dir = ensureCacheDir();
    const localPath = join(dir, `bundled-${spec.key}.docx`);
    writeFileSync(localPath, buffer);
    return { spec, buffer, localPath, shellStyleProfile, resolvedSource };
  }

  async function resolveTemplateBuffer({ templateId = '', forceRefresh = false, signal, requestId = '' } = {}) {
    if (runtime.disposed) {
      throw new WorkbenchError(ERROR_CODES.UNAVAILABLE, 'DOP 工作台插件已停用或正在卸载', { requestId });
    }
    const tracked = runtime.trackController(signal);
    const reqKey = String(templateId ?? '').trim();
    const guessedKey = guessBundledKey(reqKey);
    const bundledSpec = BUNDLED_TEMPLATES.find((t) => t.key === guessedKey) ?? BUNDLED_TEMPLATES[0];

    let resolvedSource = 'bundled';
    let fromCache = false;
    let fallbackReason = '';
    let docId = '';
    let resolvedId = reqKey || DEFAULT_TEMPLATE_KEY;
    let name = '';
    let fileName = '';
    let reqType = '';
    let buffer = null;
    let localPath = '';
    let styleProfileOverride = null;

    try {
      const brandProfile = await loadOptionalBrandProfile(tracked.controller.signal);

      // 优先级 1：检查本地预置官方模板目录（供企业临时应急替换新版模板）
      if (!forceRefresh) {
        const preset = resolvedLocalDir ? matchLocalPresetFile(resolvedLocalDir, bundledSpec.key) : null;
        if (preset && existsSync(preset.fullPath)) {
          const buf = readFileSync(preset.fullPath);
          if (buf.length > 22 && buf.readUInt32LE(0) === 0x04034b50) {
            buffer = buf;
            localPath = preset.fullPath;
            resolvedId = bundledSpec.key;
            name = bundledSpec.name;
            fileName = preset.fileName;
            reqType = bundledSpec.reqType;
            resolvedSource = 'local-preset';
          }
        }
      }

      // 优先级 2（常规默认主路径）：使用随包明文脱敏原版 OOXML 壳 + 品牌接口数据，零网络下载、零解析耗时
      if (!buffer && !forceRefresh) {
        const bundled = loadBundledTemplateBuffer(bundledSpec.key, brandProfile);
        if (bundled.resolvedSource === 'cached-shell') {
          buffer = bundled.buffer;
          localPath = bundled.localPath;
          resolvedId = bundled.spec.key;
          const orgShort = String(brandProfile?.orgShortName || '示例企业').trim();
          name = bundled.spec.displayPattern.replace('{orgShortName}', orgShort);
          fileName = `${orgShort}_${bundled.spec.fileName}`;
          reqType = bundled.spec.reqType;
          styleProfileOverride = bundled.shellStyleProfile;
          resolvedSource = 'cached-shell';
          fromCache = true;
        }
      }

      // 优先级 3：显式 forceRefresh=true 拉取在线实体 137 + 持久化磁盘/内存缓存
      let onlineMeta = null;
      let sessionKey = '';
      if (!buffer && forceRefresh === true) {
        try {
          const online = await queryOnlineTemplates({ signal: tracked.controller.signal, requestId });
          if (online.items && online.items.length > 0) {
            sessionKey = online.sessionKey;
            onlineMeta = reqKey === ''
              ? (online.items.find((it) => it.isDefault) ?? online.items[0])
              : online.items.find((it) => {
                if (it.templateId === reqKey || it.docId === reqKey || it.code === reqKey || it.name === reqKey) {
                  return true;
                }
                if (reqKey === DEFAULT_TEMPLATE_KEY && isAnalysisStageTemplate(it)) return true;
                if (reqKey === INITIATION_TEMPLATE_KEY && isInitiationStageTemplate(it)) return true;
                return false;
              }) ?? null;
            if (!onlineMeta && /^\d+$|^ID-MOCK-\d+$/u.test(reqKey)) {
              onlineMeta = {
                templateId: reqKey,
                docId: reqKey,
                name: `需求模板 ${reqKey}`,
                fileName: `${reqKey}.docx`,
                reqType: '',
              };
            }
          } else {
            fallbackReason = online.reason;
          }
        } catch (err) {
          if (err?.code === ERROR_CODES.CONFLICT_BUSY) throw err;
          fallbackReason = err?.message ?? '在线模板清单读取失败';
        }
      }

      if (!buffer && onlineMeta?.docId && sessionKey) {
        docId = onlineMeta.docId;
        const safeDocFile = `online-${docId.replace(/[^A-Za-z0-9_-]/gu, '_')}.docx`;
        const memCached = !forceRefresh ? onlineFileCache.get(docId) : null;
        if (memCached && existsSync(memCached.localPath)) {
          buffer = readFileSync(memCached.localPath);
          localPath = memCached.localPath;
          name = memCached.name;
          fileName = memCached.fileName;
          reqType = memCached.reqType;
          resolvedId = onlineMeta.templateId;
          resolvedSource = 'online';
          fromCache = true;
        } else {
          const cacheDir = ensureCacheDir();
          const diskCandidate = join(cacheDir, safeDocFile);
          if (!forceRefresh && isPersistentCache && existsSync(diskCandidate)) {
            const diskBuf = readFileSync(diskCandidate);
            if (diskBuf.length > 22 && diskBuf.readUInt32LE(0) === 0x04034b50) {
              buffer = diskBuf;
              localPath = diskCandidate;
              name = onlineMeta.name;
              fileName = onlineMeta.fileName;
              reqType = onlineMeta.reqType;
              resolvedId = onlineMeta.templateId;
              resolvedSource = 'online';
              fromCache = true;
              onlineFileCache.set(docId, {
                docId,
                name,
                fileName,
                reqType,
                localPath,
                byteSize: diskBuf.length,
              });
            }
          }

          if (!buffer) {
            try {
              const rmp = typeof getRmpClient === 'function' ? getRmpClient() : getRmpClient;
              const bin = await rmp.downloadDoc({
                sessionKey,
                docId,
                signal: tracked.controller.signal,
                requestId,
              });
              localPath = diskCandidate;
              writeFileSync(localPath, bin.buffer);
              buffer = bin.buffer;
              name = onlineMeta.name;
              fileName = onlineMeta.fileName;
              reqType = onlineMeta.reqType;
              resolvedId = onlineMeta.templateId;
              resolvedSource = 'online';
              onlineFileCache.set(docId, {
                docId,
                name,
                fileName,
                reqType,
                localPath,
                byteSize: bin.buffer.length,
              });
            } catch (err) {
              if (err?.code === ERROR_CODES.CONFLICT_BUSY) throw err;
              fallbackReason = `在线下载模板失败（${err?.message ?? 'downloadDoc failed'}），已回退内置母版`;
            }
          }
        }
      }

      // 优先级 4：OOXML 壳或极简 JSON 规格兜底
      if (!buffer) {
        const key = guessBundledKey(onlineMeta ?? reqKey);
        const bundled = loadBundledTemplateBuffer(key, brandProfile);
        const orgShort = String(brandProfile?.orgShortName || '示例企业').trim();
        buffer = bundled.buffer;
        localPath = bundled.localPath;
        resolvedId = bundled.spec.key;
        name = bundled.spec.displayPattern.replace('{orgShortName}', orgShort);
        fileName = `${orgShort}_${bundled.spec.fileName}`;
        reqType = bundled.spec.reqType;
        styleProfileOverride = bundled.shellStyleProfile;
        resolvedSource = bundled.resolvedSource;
      }

      const styleProfile = styleProfileOverride
        || readCachedStyleProfile(`${resolvedSource}:${resolvedId}:${localPath}`, buffer);

      return {
        templateId: resolvedId,
        docId,
        name,
        fileName,
        reqType,
        source: resolvedSource,
        fromCache,
        fallbackReason,
        localPath,
        buffer,
        styleProfile,
        brandProfile,
      };
    } finally {
      tracked.release();
    }
  }

  async function fetchTemplate({ templateId = '', includeOutline = true, forceRefresh = false, signal, requestId = '' } = {}) {
    const resolved = await resolveTemplateBuffer({ templateId, forceRefresh, signal, requestId });
    const parsed = includeOutline !== false
      ? parseDocxOutlineAndText(resolved.buffer)
      : { headingCount: 0, headings: [], outlineTree: [], paragraphCount: 0, tableCount: 0 };

    let headings = parsed.headings;
    let headingCount = parsed.headingCount;
    let outlineTree = parsed.outlineTree;
    if (includeOutline !== false && headingCount === 0) {
      const matchedSpec = BUNDLED_TEMPLATES.find((t) => t.key === resolved.templateId)
        ?? BUNDLED_TEMPLATES.find((t) => t.key === guessBundledKey(resolved.templateId));
      if (matchedSpec && Array.isArray(matchedSpec.headings) && matchedSpec.headings.length > 0) {
        headings = matchedSpec.headings.map((item) => ({ level: item.level, text: item.text }));
        headingCount = headings.length;
        outlineTree = buildOutlineTree(headings);
      }
    }

    logger?.('workbench.template.fetch', {
      templateId: resolved.templateId,
      source: resolved.source,
      headingCount,
      outcome: 'ok',
    });

    return {
      ok: true,
      templateId: resolved.templateId,
      docId: resolved.docId,
      name: resolved.name,
      fileName: resolved.fileName,
      reqType: resolved.reqType,
      source: resolved.source,
      fallbackReason: resolved.fallbackReason,
      templateDocxPath: resolved.localPath,
      byteSize: resolved.buffer.length,
      headingCount,
      headings,
      outlineTree,
    };
  }

  return Object.freeze({
    listTemplates,
    fetchTemplate,
    resolveTemplateBuffer,
    cleanupCache,
  });
}
