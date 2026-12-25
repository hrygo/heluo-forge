/**
 * 需求文档交付物校验与有界内存注册表（CORP-DSH-DESIGN-028A §5.1 / §6）。
 *
 * 严格安全红线：
 *   1. 校验 `.docx` 扩展名、常规文件（拒绝目录与符号链接）、Fail-Closed 受控白名单根目录防越界、
 *      可选伴随 `markdownPath` 同白名单与 `.md`/`.markdown` 边界校验、
 *      体积上限 32 MiB、ZIP 本地头魔数、`[Content_Types].xml` + `word/document.xml` 及 OOXML 可解析；
 *   2. 任何校验不通过一律抛出 `INVALID_DELIVERABLE` 或 `BAD_REQUEST`，严禁交付半残或伪造文档；
 *   3. 交付记录仅存进程内存（上限 100 条），下载前二次复核文件真实性；插件 `dispose` 或配置变更时全量清空；
 *   4. 返回的 `downloadUrl` 经 `src/http.mjs` 强校验同源 `connection` 鉴权与 `x-forge-workbench-request: 1` 请求头，
 *      不可直接用于浏览器 `<a href>` 或 `window.open`，调用方必须通过 `fetch` 携带请求头拉取 Blob 下载。
 */
import { Buffer } from 'node:buffer';
import { randomBytes } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { basename, extname, resolve } from 'node:path';
import { ERROR_CODES, WorkbenchError } from '../../shared/errors.mjs';
import { listZipEntries, parseDocxOutlineAndText } from './ooxml.mjs';
import { isWithinAllowedRoots, resolveRealPathPreservingMissingLeaf } from './path-guard.mjs';

export const MAX_DELIVERABLE_BYTES = 32 * 1024 * 1024;
export const MAX_DELIVERY_REGISTRY_SIZE = 100;
export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const ZIP_LOCAL_SIG = 0x04034b50;
const DELIVERY_ID_RE = /^dlv_[a-f0-9]{24}$/u;

function sanitizeFileName(rawPath) {
  const base = basename(String(rawPath ?? ''))
    .replaceAll('\0', '')
    .replace(/[\r\n<>:"/\\|?*]+/gu, '_')
    .trim();
  if (!base || base === '.docx') return '需求文档.docx';
  return base.toLowerCase().endsWith('.docx') ? base : `${base}.docx`;
}

function normalizeSingleLine(raw, maxLen, fieldLabel) {
  const val = String(raw ?? '').replace(/[\r\n]+/gu, ' ').trim();
  if (!val) {
    throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `缺少必填参数 ${fieldLabel}`);
  }
  return val.length > maxLen ? val.slice(0, maxLen) : val;
}

/**
 * 创建需求文档交付物校验与索引注册表。
 *
 * @param {{
 *   runtime: object,
 *   allowedRoots?: string[] | null,
 *   fsOps?: { lstatSync?: Function, realpathSync?: Function, readFileSync?: Function } | null,
 *   logger?: Function,
 * }} options
 */
export function createDeliverableRegistry({
  runtime,
  allowedRoots = [],
  fsOps = null,
  logger,
}) {
  const lstat = fsOps?.lstatSync ?? lstatSync;
  const realpath = fsOps?.realpathSync ?? realpathSync;
  const readFile = fsOps?.readFileSync ?? readFileSync;

  /** @type {Map<string, object>} */
  const registry = new Map();
  /** @type {Map<string, string>} */
  const recordRoots = new Map();

  function clearRegistry() {
    registry.clear();
    recordRoots.clear();
  }

  function assertNotDisposed() {
    if (runtime?.disposed) {
      throw new WorkbenchError(ERROR_CODES.UNAVAILABLE, 'DOP 工作台插件已停用或正在卸载');
    }
  }

  runtime.onDispose(clearRegistry);
  runtime.onConfigChange(clearRegistry);

  function validateDocxFile(rawPath, { notFoundCode = ERROR_CODES.INVALID_DELIVERABLE, extraRoots = [] } = {}) {
    if (typeof rawPath !== 'string' || rawPath.trim() === '' || rawPath.includes('\0')) {
      throw new WorkbenchError(ERROR_CODES.INVALID_DELIVERABLE, 'docxPath 参数无效或包含非法字符');
    }
    const resolvedPath = resolve(rawPath.trim());
    if (extname(resolvedPath).toLowerCase() !== '.docx') {
      throw new WorkbenchError(ERROR_CODES.INVALID_DELIVERABLE, '交付文档必须为 .docx 扩展名');
    }

    let stat;
    try {
      stat = lstat(resolvedPath);
    } catch (err) {
      if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') {
        throw new WorkbenchError(
          notFoundCode,
          notFoundCode === ERROR_CODES.NOT_FOUND
            ? '交付文档已不存在或已被移动'
            : '待交付 .docx 文件不存在，请先生成文件到可读路径',
        );
      }
      throw new WorkbenchError(ERROR_CODES.INVALID_DELIVERABLE, '无法访问待交付 .docx 文件', { cause: err });
    }

    if (typeof stat?.isSymbolicLink === 'function' && stat.isSymbolicLink()) {
      throw new WorkbenchError(ERROR_CODES.INVALID_DELIVERABLE, '拒绝交付符号链接文件');
    }
    if (typeof stat?.isFile !== 'function' || !stat.isFile()) {
      throw new WorkbenchError(ERROR_CODES.INVALID_DELIVERABLE, '待交付路径不是有效常规文件');
    }

    let realTarget = resolvedPath;
    try {
      realTarget = realpath(resolvedPath);
    } catch {
      realTarget = resolvedPath;
    }
    const rootCheck = isWithinAllowedRoots(realTarget, allowedRoots, realpath, extraRoots);
    if (!rootCheck.ok) {
      throw new WorkbenchError(ERROR_CODES.INVALID_DELIVERABLE, '待交付 .docx 文件路径超出允许输出目录边界');
    }

    if (!Number.isFinite(stat.size) || stat.size <= 0) {
      throw new WorkbenchError(ERROR_CODES.INVALID_DELIVERABLE, '待交付 .docx 文件为空文件（0 字节）');
    }
    if (stat.size > MAX_DELIVERABLE_BYTES) {
      throw new WorkbenchError(ERROR_CODES.INVALID_DELIVERABLE, '待交付 .docx 文件体积超过 32 MiB 上限');
    }

    const buffer = readFile(resolvedPath);
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      throw new WorkbenchError(ERROR_CODES.INVALID_DELIVERABLE, '无法读取有效的 .docx 二进制内容');
    }
    if (buffer.length > MAX_DELIVERABLE_BYTES) {
      throw new WorkbenchError(ERROR_CODES.INVALID_DELIVERABLE, '待交付 .docx 文件体积超过 32 MiB 上限');
    }
    if (buffer.length < 22 || buffer.readUInt32LE(0) !== ZIP_LOCAL_SIG) {
      throw new WorkbenchError(ERROR_CODES.INVALID_DELIVERABLE, '文件并非有效 .docx（缺少 ZIP/PK 文件头）');
    }

    let entries;
    let parsed;
    try {
      entries = listZipEntries(buffer);
      if (!entries.includes('[Content_Types].xml') || !entries.includes('word/document.xml')) {
        throw new WorkbenchError(
          ERROR_CODES.INVALID_DELIVERABLE,
          '无效的 .docx 容器：缺少 [Content_Types].xml 或 word/document.xml',
        );
      }
      parsed = parseDocxOutlineAndText(buffer);
    } catch (err) {
      if (err instanceof WorkbenchError && err.code === ERROR_CODES.INVALID_DELIVERABLE) {
        throw err;
      }
      throw new WorkbenchError(
        ERROR_CODES.INVALID_DELIVERABLE,
        `无效或损坏的 .docx 文档结构：${err?.message ?? 'OOXML 解析失败'}`,
        { cause: err },
      );
    }

    return {
      resolvedPath,
      matchedRoot: rootCheck.matchedRoot,
      buffer,
      parsed,
    };
  }

  function validateMarkdownPath(rawPath, { extraRoots = [] } = {}) {
    if (rawPath === undefined || rawPath === null) return '';
    const strRaw = String(rawPath);
    if (strRaw.includes('\0')) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, 'markdownPath 包含非法字符');
    }
    const trimmed = strRaw.trim();
    if (!trimmed) return '';
    if (trimmed.length > 512) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, 'markdownPath 长度不能超过 512 字符');
    }

    const resolvedMd = resolve(trimmed);
    const mdExt = extname(resolvedMd).toLowerCase();
    if (mdExt !== '.md' && mdExt !== '.markdown') {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, 'markdownPath 必须为 .md 或 .markdown 文件');
    }

    let realMd;
    try {
      const st = lstat(resolvedMd);
      if (typeof st?.isSymbolicLink === 'function' && st.isSymbolicLink()) {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, 'markdownPath 拒绝指向符号链接');
      }
      if (typeof st?.isFile === 'function' && !st.isFile()) {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, 'markdownPath 不能指向目录或非文件对象');
      }
      try {
        realMd = realpath(resolvedMd);
      } catch {
        realMd = resolvedMd;
      }
    } catch (err) {
      if (err instanceof WorkbenchError) throw err;
      if (err?.code && err.code !== 'ENOENT' && err.code !== 'ENOTDIR') {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '无法检查 markdownPath 路径状态', { cause: err });
      }
      realMd = resolveRealPathPreservingMissingLeaf(resolvedMd, realpath);
    }

    const mdRootCheck = isWithinAllowedRoots(realMd, allowedRoots, realpath, extraRoots);
    if (!mdRootCheck.ok) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, 'markdownPath 超出允许输出目录边界');
    }
    return realMd.slice(0, 512);
  }

  function deliverDocument(input = {}, callOpts = {}) {
    assertNotDisposed();
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '交付参数必须为对象');
    }

    const docTitle = normalizeSingleLine(input.docTitle, 200, 'docTitle');
    const templateName = normalizeSingleLine(input.templateName, 120, 'templateName');
    const extraRoots = Array.isArray(callOpts?.trustedWorkspaceRoots) ? callOpts.trustedWorkspaceRoots : [];
    const markdownPath = validateMarkdownPath(input.markdownPath, { extraRoots });

    let explicitSectionCount = null;
    if (input.sectionCount !== undefined && input.sectionCount !== null) {
      const n = Number(input.sectionCount);
      if (!Number.isInteger(n) || n < 0 || n > 10000) {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, 'sectionCount 必须为 0–10000 之间的整数');
      }
      explicitSectionCount = n;
    }

    const sourceRefs = Array.isArray(input.sourceRefs)
      ? input.sourceRefs
        .slice(0, 20)
        .map((s) => String(s ?? '').replace(/[\r\n]+/gu, ' ').trim().slice(0, 120))
        .filter(Boolean)
      : [];

    const reqCode = input.reqCode !== undefined && input.reqCode !== null
      ? String(input.reqCode).replace(/[\r\n]+/gu, ' ').trim().slice(0, 64)
      : '';

    const { resolvedPath, matchedRoot, buffer, parsed } = validateDocxFile(input.docxPath, { extraRoots });
    const deliveryId = `dlv_${randomBytes(12).toString('hex')}`;
    const fileName = sanitizeFileName(resolvedPath);
    const sectionCount = explicitSectionCount ?? parsed.headingCount;
    const createdAt = new Date().toISOString();

    const record = Object.freeze({
      deliveryId,
      docTitle,
      fileName,
      templateName,
      docxPath: resolvedPath,
      markdownPath,
      byteSize: buffer.length,
      sectionCount,
      headingCount: parsed.headingCount,
      tableCount: parsed.tableCount,
      sourceRefs: Object.freeze(sourceRefs),
      reqCode,
      createdAt,
      // 注意：该下载路由强制经 src/http.mjs 校验同源 connection 鉴权与 x-forge-workbench-request: 1 请求头，
      // 不能直接赋值给 <a href> 或 window.open，调用方须通过 fetch 携带自定义头拉取 Blob 后下载
      downloadUrl: `/api/forge-devops-workbench/deliverables/${deliveryId}/download`,
    });

    registry.set(deliveryId, record);
    if (matchedRoot) {
      recordRoots.set(deliveryId, matchedRoot);
    }
    while (registry.size > MAX_DELIVERY_REGISTRY_SIZE) {
      const oldestKey = registry.keys().next().value;
      registry.delete(oldestKey);
      recordRoots.delete(oldestKey);
    }

    logger?.('workbench.doc.deliver', {
      deliveryId,
      templateName,
      byteSize: buffer.length,
      sectionCount,
      sourceRefCount: sourceRefs.length,
      outcome: 'ok',
    });

    return {
      ok: true,
      delivery: record,
    };
  }

  function readDeliveryBinary(deliveryId) {
    assertNotDisposed();
    const id = String(deliveryId ?? '').trim();
    if (!DELIVERY_ID_RE.test(id)) {
      throw new WorkbenchError(ERROR_CODES.NOT_FOUND, '交付记录不存在或已过期');
    }
    const rec = registry.get(id);
    if (!rec) {
      throw new WorkbenchError(ERROR_CODES.NOT_FOUND, '交付记录不存在或已过期');
    }

    const savedRoot = recordRoots.get(id);
    const { buffer } = validateDocxFile(rec.docxPath, {
      notFoundCode: ERROR_CODES.NOT_FOUND,
      extraRoots: savedRoot ? [savedRoot] : [],
    });
    return {
      buffer,
      fileName: rec.fileName,
      docTitle: rec.docTitle,
      contentType: DOCX_MIME,
      byteSize: buffer.length,
      deliveryId: id,
    };
  }

  return Object.freeze({
    deliverDocument,
    readDeliveryBinary,
    validateDocxFile,
    clearRegistry,
    get size() {
      return registry.size;
    },
  });
}
