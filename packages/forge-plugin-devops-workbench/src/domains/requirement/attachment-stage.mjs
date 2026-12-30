/**
 * DOP 需求附件列举与受控隔离下载模块（CORP-DSH-TOOLS-002 §3.4.1 & CORP-DSH-DESIGN-028A §5.1）。
 *
 * 严格安全红线：
 *   1. 禁止将未经清洗的远端文件名直接拼接至路径；强校验基础名 + `resolve()` 严格落于隔离暂存目录内；
 *   2. 严格执行单文件字节上限（默认 20 MiB），超限中断下载并零落盘；
 *   3. 识别 OLE2 魔数（`D0 CF 11 E0 A1 B1 1A E1`）与 `.doc` 扩展名，标注 `needsDocConvert: true`；
 *   4. 在插件停用或配置变更时通过 `runtime.onDispose` / `runtime.onConfigChange` 彻底删除隔离暂存目录。
 */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { basename, extname, join, resolve, sep } from 'node:path';
import { ERROR_CODES, WorkbenchError } from '../../shared/errors.mjs';
import { normalizeRootCompare } from './path-guard.mjs';

const DEFAULT_MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const OLE2_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/u;

function assertSafeAttachmentId(attachmentId, requestId) {
  const clean = String(attachmentId ?? '').trim();
  if (!clean || !SAFE_ID_RE.test(clean)) {
    throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '无效的 DOP 附件标识 attachmentId', { requestId });
  }
  return clean;
}

function parseContentDispositionFilename(headerValue) {
  const raw = String(headerValue ?? '').trim();
  if (!raw) return '';
  const utf8Match = /filename\*\s*=\s*(?:utf-8''|UTF-8'')([^;\r\n]+)/u.exec(raw);
  if (utf8Match) {
    try {
      return decodeURIComponent(utf8Match[1].trim().replace(/^["']|["']$/gu, ''));
    } catch {
      return utf8Match[1].trim();
    }
  }
  const plainMatch = /filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;\r\n]+)/u.exec(raw);
  if (!plainMatch) return '';
  const candidate = (plainMatch[1] ?? plainMatch[2] ?? '').trim();
  try {
    return candidate.includes('%') ? decodeURIComponent(candidate) : candidate;
  } catch {
    return candidate;
  }
}

function sanitizeSafeFileName(rawName, contentType, attachmentId) {
  const base = basename(String(rawName ?? '').replace(/\\/gu, '/').trim());
  const cleaned = base
    .replace(/[\x00-\x1f<>:"/|?*]/gu, '_')
    .replace(/^\.+/u, '')
    .trim();
  const extRaw = extname(cleaned).toLowerCase();
  let safeExt = /^\.[a-z0-9]{1,10}$/u.test(extRaw) ? extRaw : '';
  if (!safeExt) {
    const ct = String(contentType ?? '').toLowerCase();
    if (ct.includes('wordprocessingml')) safeExt = '.docx';
    else if (ct.includes('msword')) safeExt = '.doc';
    else if (ct.includes('pdf')) safeExt = '.pdf';
    else if (ct.includes('markdown')) safeExt = '.md';
    else safeExt = '.bin';
  }
  const stemRaw = (cleaned ? cleaned.slice(0, cleaned.length - extRaw.length) : `attachment-${attachmentId.slice(0, 8)}`)
    .replace(/\.+$/u, '')
    .slice(0, 80);
  const stem = stemRaw || `attachment-${attachmentId.slice(0, 8)}`;
  return `${stem}${safeExt}`;
}

function isLegacyDoc(buffer, fileName, contentType) {
  const ext = extname(String(fileName ?? '')).toLowerCase();
  const hasOle2Magic = buffer.length >= 8 && buffer.subarray(0, 8).equals(OLE2_MAGIC);
  const ct = String(contentType ?? '').toLowerCase();
  return ext === '.doc' || hasOle2Magic || (ct.includes('msword') && !ct.includes('wordprocessingml'));
}

/**
 * 创建 DOP 需求附件暂存管理器。
 *
 * @param {{
 *   runtime: object,
 *   getDopClient: () => object,
 *   stageRootDir?: string | null,
 *   maxBytes?: number,
 *   logger?: Function,
 * }} options
 */
export function createAttachmentStage({
  runtime,
  getDopClient,
  stageRootDir = null,
  maxBytes = DEFAULT_MAX_ATTACHMENT_BYTES,
  logger,
}) {
  let activeStageDir = '';

  function ensureStageDir() {
    if (activeStageDir && existsSync(activeStageDir)) return activeStageDir;
    if (stageRootDir) {
      const rootResolved = resolve(stageRootDir);
      mkdirSync(rootResolved, { recursive: true });
      // 在共享父目录下创建独占 run-* 子目录，确保清理时绝不误删 stageRootDir 内其他内容
      activeStageDir = resolve(mkdtempSync(join(rootResolved, 'run-')));
    } else {
      activeStageDir = resolve(mkdtempSync(join(os.tmpdir(), 'heluo-wb-att-')));
    }
    return activeStageDir;
  }

  function cleanupStageDir() {
    if (!activeStageDir) return;
    const target = activeStageDir;
    activeStageDir = '';
    if (stageRootDir) {
      const rootResolved = resolve(stageRootDir);
      const targetResolved = resolve(target);
      const rootCmp = normalizeRootCompare(rootResolved);
      const targetCmp = normalizeRootCompare(targetResolved);
      const rootPrefix = rootCmp.endsWith(sep) ? rootCmp : `${rootCmp}${sep}`;
      if (targetCmp === rootCmp || !targetCmp.startsWith(rootPrefix)) {
        return;
      }
    }
    try {
      rmSync(target, { recursive: true, force: true });
    } catch {
      // 忽略清理竞争
    }
  }

  runtime.onDispose(cleanupStageDir);
  runtime.onConfigChange(cleanupStageDir);

  async function listRequirementAttachments({ requirementId, signal, requestId = '' } = {}) {
    runtime.assertActive();
    const cleanId = String(requirementId ?? '').trim();
    if (!cleanId) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '缺少需求标识 requirementId', { requestId });
    }
    runtime.resolveAuthSession({ allowSignedOut: false });
    const tracked = runtime.trackController(signal);

    try {
      const dop = typeof getDopClient === 'function' ? getDopClient() : getDopClient;
      if (!dop || typeof dop.requestDop !== 'function') {
        throw new WorkbenchError(ERROR_CODES.CONFIG_MISSING, undefined, { upstream: 'dop-api', requestId });
      }
      const raw = await dop.requestDop({
        method: 'GET',
        path: `/asd/api/requirement/${encodeURIComponent(cleanId)}/attachment`,
        routeKey: 'requirements.attachments',
        signal: tracked.controller.signal,
        requestId,
      });
      const list = Array.isArray(raw)
        ? raw
        : (Array.isArray(raw?.items) ? raw.items : (Array.isArray(raw?.data) ? raw.data : []));

      const items = list.map((item) => ({
        attachmentId: String(item?.id ?? item?.attachmentId ?? ''),
        requirementId: String(item?.requirementId ?? cleanId),
        fileName: String(item?.fileName ?? ''),
        fileSize: Number.isFinite(Number(item?.fileSize)) ? Number(item.fileSize) : 0,
        type: String(item?.type ?? ''),
        uploadDate: String(item?.uploadDate ?? ''),
        uploadUser: item?.uploadUser
          ? { loginCode: String(item.uploadUser.loginCode ?? ''), name: String(item.uploadUser.name ?? '') }
          : null,
      }));

      logger?.('workbench.attachment.stage', {
        requirementId: cleanId.slice(0, 12),
        action: 'list',
        count: items.length,
        outcome: 'ok',
      });

      return {
        ok: true,
        requirementId: cleanId,
        count: items.length,
        items,
      };
    } finally {
      tracked.release();
    }
  }

  async function downloadRequirementAttachment({ requirementId = '', attachmentId, signal, requestId = '' } = {}) {
    runtime.assertActive();
    const cleanAttachmentId = assertSafeAttachmentId(attachmentId, requestId);
    runtime.resolveAuthSession({ allowSignedOut: false });
    const tracked = runtime.trackController(signal);

    try {
      const dop = typeof getDopClient === 'function' ? getDopClient() : getDopClient;
      if (!dop || typeof dop.requestDopBinary !== 'function') {
        throw new WorkbenchError(ERROR_CODES.CONFIG_MISSING, undefined, { upstream: 'dop-api', requestId });
      }
      const binary = await dop.requestDopBinary({
        method: 'GET',
        path: `/asd/api/requirement/${encodeURIComponent(cleanAttachmentId)}/attachment/download`,
        routeKey: 'requirements.attachmentDownload',
        maxBytes,
        signal: tracked.controller.signal,
        requestId,
      });

      const rawHeaderName = parseContentDispositionFilename(binary.contentDisposition);
      const safeName = sanitizeSafeFileName(rawHeaderName, binary.contentType, cleanAttachmentId);
      const dir = ensureStageDir();
      const uniqueSubDir = resolve(dir, `${cleanAttachmentId.slice(0, 12)}-${randomUUID().slice(0, 8)}`);
      if (!uniqueSubDir.startsWith(`${dir}${sep}`)) {
        throw new WorkbenchError(ERROR_CODES.FORBIDDEN, '附件隔离路径校验失败', { requestId });
      }
      mkdirSync(uniqueSubDir, { recursive: true });
      const localPath = resolve(uniqueSubDir, safeName);
      if (!localPath.startsWith(`${uniqueSubDir}${sep}`)) {
        throw new WorkbenchError(ERROR_CODES.FORBIDDEN, '附件目标文件名校验失败', { requestId });
      }

      writeFileSync(localPath, binary.buffer);
      const needsDocConvert = isLegacyDoc(binary.buffer, safeName, binary.contentType);

      logger?.('workbench.attachment.stage', {
        requirementId: String(requirementId || '').slice(0, 12),
        action: 'download',
        byteSize: binary.byteSize,
        needsDocConvert,
        outcome: 'ok',
      });

      return {
        ok: true,
        requirementId: String(requirementId ?? ''),
        attachmentId: cleanAttachmentId,
        localPath,
        fileName: safeName,
        contentType: binary.contentType,
        byteSize: binary.byteSize,
        needsDocConvert,
        hint: needsDocConvert
          ? '旧版 .doc 附件已下载就绪，可直接调用 forge_workbench_doc_inspect 原生解析正文与表格（若遇密码加密或损坏再尝试宿主 office_convert / document_convert，严禁执行 shell 读取原始字节）。'
          : '附件已就绪，可直接调用 forge_workbench_doc_inspect 解析正文、表格与内嵌图片。',
      };
    } finally {
      tracked.release();
    }
  }

  return Object.freeze({
    listRequirementAttachments,
    downloadRequirementAttachment,
    cleanupStageDir,
    getActiveStageDir: () => activeStageDir,
  });
}
