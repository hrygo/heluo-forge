import * as React from 'react';
import { DSH_DARK_PALETTE, DSH_LIGHT_PALETTE } from '@heluo/forge-ui/tokens';
import {
  classifyAttachmentPreview,
  inferAttachmentMime,
  INLINE_PREVIEW_MIMES,
  MAX_TEXT_PREVIEW_BYTES,
  RASTER_IMAGE_MIMES,
} from '../domain/attachment-preview.mjs';
import { formatByteSize } from './format-utils.ts';
import { IconDownload, IconExternalLink, IconFolder, IconPaperclip, IconSparkles } from './icons.tsx';
import { useAnimatedPresence } from './use-animated-presence.ts';
import { useHostTheme } from './use-host-theme.ts';
import { useModalFocus } from './use-modal-focus.ts';
import type {
  AttachmentDocumentPreview,
  CsvPreviewPayload,
  DocxPreviewPayload,
  DocxTextRun,
  MailAttachmentCacheState,
  MailAttachmentMeta,
  MailSharedStore,
  PptxPreviewPayload,
  XlsxPreviewPayload,
} from './types.ts';

const STRUCTURED_PREVIEW_KINDS = new Set(['docx', 'xlsx', 'pptx', 'csv', 'markdown']);
const LEGACY_OFFICE_KINDS = new Set(['doc', 'xls', 'ppt']);
const OOXML_OFFICE_KINDS = new Set(['docx', 'xlsx', 'pptx']);

const MARKDOWN_IFRAME_CSP = "default-src 'none'; img-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'";

function isStructuredPreviewKind(kind: string | undefined): boolean {
  return typeof kind === 'string' && STRUCTURED_PREVIEW_KINDS.has(kind);
}

function parseMissingFontsHeader(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(decodeURIComponent(raw));
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of parsed) {
      if (typeof item !== 'string') continue;
      // eslint-disable-next-line no-control-regex
      const clean = item.replace(/[\u0000-\u001f\u007f]/gu, '').trim().slice(0, 80);
      if (!clean || seen.has(clean)) continue;
      seen.add(clean);
      out.push(clean);
      if (out.length >= 16) break;
    }
    return out;
  } catch {
    return [];
  }
}

function formatPreviewKindLabel(kind: string | undefined, mime: string): string {
  if (kind === 'doc') return 'Word 文档（旧版）';
  if (kind === 'xls') return 'Excel 表格（旧版）';
  if (kind === 'ppt') return 'PPT 演示文稿（旧版）';
  if (kind === 'docx') return 'Word 文档';
  if (kind === 'xlsx') return 'Excel 表格';
  if (kind === 'pptx') return 'PPT 演示文稿';
  if (kind === 'csv') return '表格文件';
  if (kind === 'markdown') return 'Markdown 文档';
  if (kind === 'pdf' || mime === 'application/pdf') return 'PDF 文档';
  if (kind === 'image' || mime.startsWith('image/')) return '图片';
  if (kind === 'text' || mime === 'text/plain') return '纯文本';
  return mime ? '文件' : '未知类型';
}

function formatDocumentPreviewError(status: number, code?: string, reason?: string): string {
  if (code === 'SESSION_EXPIRED' || status === 401) {
    return '邮箱会话已过期，请重新登录后再预览。';
  }
  if (reason === 'too-large-for-preview') {
    return '文档体积较大，暂不支持端内预览，请使用下方“打开”或“另存为”查看。';
  }
  if (reason === 'encrypted-document') {
    return '该文档已加密，无法直接预览，请使用系统默认应用打开。';
  }
  if (reason === 'corrupt-document') {
    return '无法解析该文档（文件可能已损坏或不是标准格式），请尝试使用系统应用打开。';
  }
  if (reason === 'parse-timeout') {
    return '文档结构过于复杂，预览超时，请使用系统默认应用打开。';
  }
  if (reason === 'office-kit-unavailable') {
    return '当前环境暂不支持旧版 Office 高保真预览，请使用下方「打开」或「另存为」查看原文件。';
  }
  if (reason === 'spam-blocked') {
    return '出于安全策略，已禁止预览该邮件的附件。';
  }
  if (code === 'INVALID_INPUT' || status === 400) {
    return '该附件受安全策略限制或格式暂不支持端内预览，请使用下方“打开”或“另存为”查看。';
  }
  if (reason === 'local-file-missing') {
    return '本机附件副本已缺失，请重试重新下载。';
  }
  if (reason === 'offline-attachment-not-cached') {
    return '当前处于本机只读模式，该附件尚未缓存到本机，重新验证邮箱后可下载。';
  }
  if (code === 'NOT_FOUND' || status === 404) {
    return '该邮件或附件在云端已删除或移动，无法从服务器下载。';
  }
  if (code === 'TRANSPORT_UNAVAILABLE' || status === 503) {
    return '附件通道暂不可用，请检查网络后重试。';
  }
  return '暂无法预览该附件，请尝试使用系统应用打开或保存到本机查看。';
}

export function buildMarkdownPreviewSrcDoc(sanitizedHtml: string, theme: 'light' | 'dark'): string {
  const palette = theme === 'dark' ? DSH_DARK_PALETTE : DSH_LIGHT_PALETTE;
  const bg = palette['--dsw-alias-bg-layer-1'];
  const fg = palette['--dsw-alias-label-primary'];
  const muted = palette['--dsw-alias-label-secondary'];
  const border = palette['--dsw-alias-border-l3'];
  const subtle = palette['--dsw-alias-bg-module-platform'];
  const link = palette['--dsw-alias-state-business-primary'];
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${MARKDOWN_IFRAME_CSP}"><style>
body{margin:0;padding:20px 26px;background:${bg};color:${fg};font:14px/1.72 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;word-break:break-word;}
h1,h2,h3,h4,h5,h6{margin:16px 0 8px;line-height:1.35;font-weight:500;}
strong,b{font-weight:500;}
h1{font-size:20px;border-bottom:1px solid ${border};padding-bottom:6px;}
h2{font-size:16px;}
h3{font-size:14px;}
p,ul,ol,blockquote,pre,table{margin:0 0 12px;}
ul,ol{padding-left:22px;}
blockquote{padding:6px 14px;border-left:3px solid ${border};background:${subtle};color:${muted};border-radius:4px;}
pre{padding:12px 14px;border-radius:6px;background:${subtle};border:1px solid ${border};overflow:auto;font:12px/1.6 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;}
code{padding:1px 4px;border-radius:3px;background:${subtle};font:12px/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;}
pre code{padding:0;background:transparent;}
table{width:100%;border-collapse:collapse;font-size:13px;}
th,td{padding:6px 10px;border:1px solid ${border};text-align:left;}
th{background:${subtle};font-weight:500;}
hr{border:0;border-top:1px solid ${border};margin:16px 0;}
a{color:${link};text-decoration:underline;text-underline-offset:2px;}
a:hover{opacity:0.85;}
.fmail-md-img-placeholder{display:inline-block;padding:2px 8px;border:1px dashed ${border};border-radius:4px;color:${muted};font-size:12px;}
.fmail-md-task{display:inline-block;min-width:14px;color:${muted};}
</style></head><body>${sanitizedHtml}</body></html>`;
}

function parseContentDispositionFilename(header: string | null): string | null {
  if (!header) return null;
  const starMatch = /filename\*\s*=\s*(?:UTF-8''|utf-8'')([^;]+)/u.exec(header);
  if (starMatch?.[1]) {
    try {
      const decoded = decodeURIComponent(starMatch[1].trim().replace(/^"(.*)"$/u, '$1'));
      if (decoded) return decoded;
    } catch {
      // fall back to basic filename
    }
  }
  const plainMatch = /filename\s*=\s*(?:"([^"]+)"|([^;\s]+))/iu.exec(header);
  const candidate = (plainMatch?.[1] ?? plainMatch?.[2] ?? '').trim();
  return candidate || null;
}

export async function downloadAttachmentsArchive({
  messageId,
  attachmentIds,
  suggestedName = '邮件附件打包.zip',
  signal,
}: {
  messageId: string;
  attachmentIds?: string[];
  suggestedName?: string;
  signal?: AbortSignal;
}): Promise<{ ok: true; fileName: string } | { ok: false; aborted?: boolean; code?: string; reason?: string; message: string }> {
  const url = `/mail/v1/messages/${encodeURIComponent(messageId)}/attachments/archive`;
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'content-type': 'application/json',
        'x-heluo-mail': '1',
      },
      body: JSON.stringify(attachmentIds ? { attachmentIds } : {}),
      ...(signal ? { signal } : {}),
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return { ok: false, aborted: true, message: '' };
    }
    return { ok: false, message: '打包下载附件失败，请检查网络连接后重试。' };
  }
  if (!res.ok) {
    let code = '';
    let reason = '';
    try {
      const payload = await res.json() as { error?: { code?: unknown; details?: { reason?: unknown } } };
      if (typeof payload?.error?.code === 'string') code = payload.error.code;
      if (typeof payload?.error?.details?.reason === 'string') reason = payload.error.details.reason;
    } catch {
      code = '';
    }
    if (reason === 'zip-size-limit') {
      return { ok: false, code, reason, message: '所选附件总大小超过 100 MB 打包上限，请逐个另存为。' };
    }
    if (reason === 'zip-count-limit') {
      return { ok: false, code, reason, message: '单次打包最多支持 50 个附件，请逐个另存为。' };
    }
    if (reason === 'insufficient-attachments') {
      return { ok: false, code, reason, message: '至少需要 2 个可打包附件。' };
    }
    if (reason === 'spam-blocked') {
      return { ok: false, code, reason, message: '出于安全策略，已禁止打包下载该邮件附件。' };
    }
    const resolvedCode = code || (res.status === 404 ? 'NOT_FOUND' : undefined);
    return { ok: false, code: resolvedCode, ...(reason ? { reason } : {}), message: formatDownloadErrorMessage(res.status, resolvedCode, reason) };
  }
  try {
    const fileName = parseContentDispositionFilename(res.headers?.get?.('content-disposition') ?? null) || suggestedName || '邮件附件打包.zip';
    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = fileName;
    link.style.display = 'none';
    document.body?.appendChild?.(link);
    link.click();
    link.remove?.();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    return { ok: true, fileName };
  } catch {
    return { ok: false, message: '保存压缩包到本地失败，请稍后重试。' };
  }
}

function renderDocxRuns(runs: DocxTextRun[], keyPrefix: string): React.ReactNode {
  return runs.map((run, idx) => {
    let node: React.ReactNode = run.text;
    if (run.code) node = <code className="fmail-doc-inline-code">{node}</code>;
    if (run.italic) node = <em>{node}</em>;
    if (run.bold) node = <strong>{node}</strong>;
    return <React.Fragment key={`${keyPrefix}-${idx}`}>{node}</React.Fragment>;
  });
}

function DocxPreviewView({ preview }: { preview: DocxPreviewPayload }) {
  return (
    <>
      {preview.truncated ? (
        <div className="fmail-preview-truncation-bar" role="status">
          文档较长，仅展示前 {preview.blocks.length} 个段落/表格；完整内容请使用下方“打开”或“另存为”查看。
        </div>
      ) : null}
      <article className="fmail-doc-paper" data-testid="fmail-preview-docx">
        {preview.blocks.length === 0 ? (
          <div className="fmail-empty">该文档暂无可展示的文字内容。</div>
        ) : preview.blocks.map((block, idx) => {
          if (block.type === 'heading') {
            const level = Math.min(6, Math.max(1, block.level ?? 2));
            const Tag = `h${level}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
            return (
              <Tag key={idx} className="fmail-doc-heading" data-level={String(level)}>
                {renderDocxRuns(block.runs, `h${idx}`)}
              </Tag>
            );
          }
          if (block.type === 'list_item') {
            return (
              <p key={idx} className="fmail-doc-list-item">
                <span className="fmail-doc-list-marker" aria-hidden="true">•</span>
                <span>{renderDocxRuns(block.runs, `l${idx}`)}</span>
              </p>
            );
          }
          if (block.type === 'table') {
            return (
              <div key={idx} className="fmail-doc-table-wrap">
                <table className="fmail-doc-table">
                  <tbody>
                    {block.rows.map((row, rIdx) => (
                      <tr key={rIdx}>
                        {row.map((cell, cIdx) => (
                          <td key={cIdx} colSpan={cell.colSpan > 1 ? cell.colSpan : undefined}>
                            {cell.text}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          }
          return (
            <p key={idx} className="fmail-doc-paragraph">
              {renderDocxRuns(block.runs, `p${idx}`)}
            </p>
          );
        })}
      </article>
    </>
  );
}

function XlsxPreviewView({
  preview,
  activeSheetIdx,
  onSelectSheet,
}: {
  preview: XlsxPreviewPayload;
  activeSheetIdx: number;
  onSelectSheet: (idx: number) => void;
}) {
  const safeIdx = activeSheetIdx >= 0 && activeSheetIdx < preview.sheets.length ? activeSheetIdx : 0;
  const sheet = preview.sheets[safeIdx] ?? null;
  if (!sheet) {
    return <div className="fmail-empty" data-testid="fmail-preview-xlsx">该工作簿暂无可展示的工作表。</div>;
  }
  const hasHeader = sheet.rows.length > 0;
  const headerRow = hasHeader ? sheet.rows[0] : [];
  const bodyRows = hasHeader ? sheet.rows.slice(1) : [];
  return (
    <div className="fmail-sheet-viewer" data-testid="fmail-preview-xlsx">
      <div className="fmail-sheet-tabs" role="tablist" aria-label="工作表切换">
        {preview.sheets.map((item, idx) => (
          <button
            key={`${item.name}-${idx}`}
            type="button"
            role="tab"
            className="fmail-sheet-tab"
            aria-selected={idx === safeIdx}
            onClick={() => onSelectSheet(idx)}
          >
            {item.name}
          </button>
        ))}
      </div>
      <div className="fmail-sheet-meta">
        <span>共 {sheet.totalRows} 行 · {sheet.totalCols} 列</span>
        {preview.truncatedSheets || sheet.truncatedRows || sheet.truncatedCols ? (
          <span>已截取部分内容预览，完整数据请打开原文件</span>
        ) : null}
      </div>
      <div className="fmail-sheet-scroll">
        {sheet.rows.length === 0 ? (
          <div className="fmail-empty">当前工作表为空。</div>
        ) : (
          <table className="fmail-sheet-table">
            <thead>
              <tr>
                {headerRow.map((val, cIdx) => (
                  <th key={cIdx}>{val}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {bodyRows.map((row, rIdx) => (
                <tr key={rIdx}>
                  {row.map((val, cIdx) => (
                    <td key={cIdx}>{val}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

function CsvPreviewView({ preview }: { preview: CsvPreviewPayload }) {
  return (
    <div className="fmail-sheet-viewer" data-testid="fmail-preview-csv">
      <div className="fmail-sheet-meta">
        <span>共 {preview.totalRows} 行 · {preview.totalCols} 列</span>
        {preview.truncatedRows || preview.truncatedCols ? (
          <span>已截取前 {preview.rows.length} 行预览，完整内容请打开原文件</span>
        ) : null}
      </div>
      <div className="fmail-sheet-scroll">
        {preview.headers.length === 0 && preview.rows.length === 0 ? (
          <div className="fmail-empty">该表格文件为空。</div>
        ) : (
          <table className="fmail-sheet-table">
            <thead>
              <tr>
                {preview.headers.map((val, cIdx) => (
                  <th key={cIdx}>{val}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {preview.rows.map((row, rIdx) => (
                <tr key={rIdx}>
                  {row.map((val, cIdx) => (
                    <td key={cIdx}>{val}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

function PptxPreviewView({ preview }: { preview: PptxPreviewPayload }) {
  return (
    <>
      {preview.truncatedSlides ? (
        <div className="fmail-preview-truncation-bar" role="status">
          演示文稿共 {preview.totalSlides} 页，当前展示前 {preview.slides.length} 页。
        </div>
      ) : null}
      <div className="fmail-slides-viewer" data-testid="fmail-preview-pptx">
        {preview.slides.length === 0 ? (
          <div className="fmail-empty">该演示文稿暂无可展示的幻灯片文字。</div>
        ) : preview.slides.map((slide) => (
          <section key={slide.index} className="fmail-slide-card">
            <div className="fmail-slide-head">
              <h4 className="fmail-slide-title">{slide.title || `第 ${slide.index} 页`}</h4>
              <span className="fmail-slide-index">第 {slide.index} 页 / 共 {preview.totalSlides} 页</span>
            </div>
            {slide.paragraphs.length > 0 ? (
              <ul className="fmail-slide-list">
                {slide.paragraphs.map((p, idx) => (
                  <li key={idx} className="fmail-slide-item" data-level={String(p.level)}>
                    {p.text}
                  </li>
                ))}
              </ul>
            ) : null}
            {slide.tables.map((tbl, tIdx) => (
              <div key={tIdx} className="fmail-doc-table-wrap">
                <table className="fmail-doc-table">
                  <tbody>
                    {tbl.map((row, rIdx) => (
                      <tr key={rIdx}>
                        {row.map((cell, cIdx) => (
                          <td key={cIdx}>{cell}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))}
            {slide.notes ? (
              <div className="fmail-slide-notes">
                <span className="fmail-slide-notes-label">演讲者备注</span>
                <span>{slide.notes}</span>
              </div>
            ) : null}
          </section>
        ))}
      </div>
    </>
  );
}

export const PREVIEWABLE_ATTACHMENT_MIMES = INLINE_PREVIEW_MIMES;

function inferPreviewMime(att: MailAttachmentMeta): string {
  return inferAttachmentMime(att.fileName, att.mimeType);
}

export function isPreviewableAttachment(att: MailAttachmentMeta): boolean {
  return classifyAttachmentPreview(att).previewable;
}

export function formatDownloadErrorMessage(status: number, code?: string, reason?: string): string {
  if (code === 'SESSION_EXPIRED' || status === 401) {
    return '邮箱会话已过期，请重新登录后再操作。';
  }
  if (code === 'INVALID_INPUT' || status === 400) {
    return '附件受安全策略限制或超出 2 GB 上限，无法处理。';
  }
  if (reason === 'local-file-missing') {
    return '本机附件副本已缺失，请重试重新下载。';
  }
  if (reason === 'offline-attachment-not-cached') {
    return '当前处于本机只读模式，该附件尚未缓存到本机，重新验证邮箱后可下载。';
  }
  if (code === 'NOT_FOUND' || status === 404) {
    return '该邮件或附件在云端已删除或移动，无法从服务器下载。';
  }
  if (code === 'TRANSPORT_UNAVAILABLE' || status === 503) {
    return '附件通道暂不可用，请检查网络后重试。';
  }
  return '处理附件失败，请稍后重试。';
}

export async function performAttachmentAction({
  store,
  messageId,
  attachmentId,
  action,
  confirmDangerous = false,
}: {
  store?: MailSharedStore;
  messageId: string;
  attachmentId: string;
  action: 'open' | 'reveal' | 'save-as';
  confirmDangerous?: boolean;
}): Promise<
  | { ok: true; cancelled?: boolean }
  | { ok: false; reason: 'dangerous-confirm'; code?: string; message: string }
  | { ok: false; reason?: string; code?: string; message: string }
> {
  const path = `/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}/${action}`;
  const body = action === 'open' ? { confirmDangerous } : {};
  let res: { ok: true; status: number; data: { ok?: boolean; cancelled?: boolean } } | { ok: false; status: number; code: string; details?: Record<string, unknown> };
  if (store?.apiFetch) {
    res = await store.apiFetch<{ ok?: boolean; cancelled?: boolean }>(path, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  } else {
    try {
      const raw = await fetch(`/mail/v1${path}`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'content-type': 'application/json',
          'x-heluo-mail': '1',
        },
        body: JSON.stringify(body),
      });
      if (raw.ok) {
        res = { ok: true, status: raw.status, data: await raw.json().catch(() => ({ ok: true })) };
      } else {
        const errPayload = await raw.json().catch(() => ({})) as { error?: { code?: string; details?: Record<string, unknown> } };
        res = {
          ok: false,
          status: raw.status,
          code: typeof errPayload?.error?.code === 'string' ? errPayload.error.code : '',
          details: errPayload?.error?.details,
        };
      }
    } catch {
      return { ok: false, message: '操作失败，请检查网络或桌面应用状态后重试。' };
    }
  }
  if (res.ok) {
    return { ok: true, ...(typeof res.data?.cancelled === 'boolean' ? { cancelled: res.data.cancelled } : {}) };
  }
  if (res.status === 409 && res.details?.reason === 'dangerous-extension-confirm-required') {
    return { ok: false, reason: 'dangerous-confirm', code: res.code, message: '此文件为可执行程序或脚本，请确认来源可信后再打开。' };
  }
  const reason = typeof res.details?.reason === 'string' ? res.details.reason : undefined;
  return { ok: false, ...(reason ? { reason } : {}), code: res.code, message: formatDownloadErrorMessage(res.status, res.code, reason) };
}

export async function prepareAttachmentDownload({
  store,
  messageId,
  attachmentId,
}: {
  store?: MailSharedStore;
  messageId: string;
  attachmentId: string;
}): Promise<{ ok: true; cache: MailAttachmentCacheState | null } | { ok: false; code?: string; reason?: string; message: string }> {
  const path = `/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}/prepare`;
  if (store?.apiFetch) {
    const res = await store.apiFetch<{ attachment?: MailAttachmentMeta }>(path, {
      method: 'POST',
      body: JSON.stringify({ wait: false }),
    });
    if (!res.ok) {
      const reason = typeof res.details?.reason === 'string' ? res.details.reason : undefined;
      return { ok: false, code: res.code, ...(reason ? { reason } : {}), message: formatDownloadErrorMessage(res.status, res.code, reason) };
    }
    return { ok: true, cache: res.data?.attachment?.cache ?? null };
  }
  try {
    const raw = await fetch(`/mail/v1${path}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', 'x-heluo-mail': '1' },
      body: JSON.stringify({ wait: false }),
    });
    if (!raw.ok) {
      let code = '';
      let reason = '';
      try {
        const errPayload = await raw.json() as { error?: { code?: unknown; details?: { reason?: unknown } }; code?: unknown };
        if (typeof errPayload?.error?.code === 'string') code = errPayload.error.code;
        else if (typeof errPayload?.code === 'string') code = errPayload.code;
        if (typeof errPayload?.error?.details?.reason === 'string') reason = errPayload.error.details.reason;
      } catch {
        code = '';
      }
      const resolvedCode = code || (raw.status === 404 ? 'NOT_FOUND' : undefined);
      return { ok: false, code: resolvedCode, ...(reason ? { reason } : {}), message: formatDownloadErrorMessage(raw.status, resolvedCode, reason) };
    }
    const data = await raw.json() as { attachment?: MailAttachmentMeta };
    return { ok: true, cache: data?.attachment?.cache ?? null };
  } catch {
    return { ok: false, message: '启动附件下载失败，请稍后重试。' };
  }
}

export async function cancelAttachmentDownload({
  store,
  messageId,
  attachmentId,
}: {
  store?: MailSharedStore;
  messageId: string;
  attachmentId: string;
}): Promise<{ ok: true; cache: MailAttachmentCacheState | null } | { ok: false; message: string }> {
  const path = `/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}/cancel`;
  if (store?.apiFetch) {
    const res = await store.apiFetch<{ attachment?: MailAttachmentMeta }>(path, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    if (!res.ok) return { ok: false, message: formatDownloadErrorMessage(res.status, res.code) };
    return { ok: true, cache: res.data?.attachment?.cache ?? null };
  }
  try {
    const raw = await fetch(`/mail/v1${path}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', 'x-heluo-mail': '1' },
      body: JSON.stringify({}),
    });
    if (!raw.ok) return { ok: false, message: formatDownloadErrorMessage(raw.status) };
    const data = await raw.json() as { attachment?: MailAttachmentMeta };
    return { ok: true, cache: data?.attachment?.cache ?? null };
  } catch {
    return { ok: false, message: '取消下载失败，请稍后重试。' };
  }
}

export async function downloadAttachmentSafely({
  messageId,
  attachment,
}: {
  messageId: string;
  attachment: MailAttachmentMeta;
}): Promise<{ ok: true } | { ok: false; code?: string; reason?: string; message: string }> {
  const url = `/mail/v1/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachment.id)}/download`;
  let res: Response;
  try {
    res = await fetch(url, { credentials: 'same-origin' });
  } catch {
    return { ok: false, message: '下载附件失败，请检查网络连接后重试。' };
  }
  if (!res.ok) {
    let code = '';
    let reason = '';
    try {
      const payload = await res.json() as { error?: { code?: unknown; details?: { reason?: unknown } }; code?: unknown };
      if (typeof payload?.error?.code === 'string') code = payload.error.code;
      else if (typeof payload?.code === 'string') code = payload.code;
      if (typeof payload?.error?.details?.reason === 'string') reason = payload.error.details.reason;
    } catch {
      code = '';
    }
    const resolvedCode = code || (res.status === 404 ? 'NOT_FOUND' : undefined);
    return { ok: false, code: resolvedCode, ...(reason ? { reason } : {}), message: formatDownloadErrorMessage(res.status, resolvedCode, reason) };
  }
  try {
    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = attachment.fileName || 'attachment';
    link.style.display = 'none';
    document.body?.appendChild?.(link);
    link.click();
    link.remove?.();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    return { ok: true };
  } catch {
    return { ok: false, message: '保存附件到本地失败，请稍后重试。' };
  }
}

function decodeTextWithFallback(buffer: ArrayBuffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    try {
      return new TextDecoder('gb18030').decode(buffer);
    } catch {
      return new TextDecoder('utf-8').decode(buffer);
    }
  }
}

export interface AttachmentLightboxProps {
  store?: MailSharedStore;
  messageId: string;
  attachment: MailAttachmentMeta | null;
  attachments?: MailAttachmentMeta[];
  onSelectAttachment?: (attachment: MailAttachmentMeta) => void;
  supportsNativeFileActions?: boolean;
  supportsAttachmentDownload?: boolean;
  onAskInChat?: (forceNewSession?: boolean) => void;
  onOpenSettings?: () => void;
  hostTheme?: 'light' | 'dark';
  onNotify?: (message: string) => void;
  onCacheStale?: (messageId: string) => void;
  onCacheRefreshed?: (messageId: string) => void;
  onClose: () => void;
}

/**
 * On-demand safe attachment preview modal backed strictly by the Host local
 * attachment cache (raster images & PDF up to 100 MB, Office OOXML up to 25 MB,
 * CSV/TSV up to 5 MB, Markdown & UTF-8/GB18030 text up to 2 MB, truncated prefix
 * preview for > 2 MB plain text). Fetches bytes or parsed preview JSON ONLY on
 * explicit user click, creates Blob URLs for binary media, and strictly revokes
 * them on close/unmount or attachment change.
 */
export function AttachmentLightbox({
  store,
  messageId,
  attachment,
  attachments,
  onSelectAttachment,
  supportsNativeFileActions = false,
  supportsAttachmentDownload = true,
  onAskInChat,
  onOpenSettings,
  hostTheme,
  onNotify,
  onCacheStale,
  onCacheRefreshed,
  onClose,
}: AttachmentLightboxProps) {
  const detectedTheme = useHostTheme();
  const effectiveTheme = hostTheme ?? detectedTheme;
  const isMacPlatform = typeof navigator !== 'undefined' && /mac/iu.test(navigator.platform || navigator.userAgent || '');
  const revealLabel = isMacPlatform ? '在访达中显示' : '在文件夹中显示';
  const [zoom, setZoom] = React.useState(100);
  const [loading, setLoading] = React.useState(false);
  const [downloading, setDownloading] = React.useState(false);
  const [archivingZip, setArchivingZip] = React.useState(false);
  const [inlineStatus, setInlineStatus] = React.useState<{ text: string; tone: 'ok' | 'error' } | null>(null);
  const [confirmDangerOpen, setConfirmDangerOpen] = React.useState(false);
  const [remoteDeleted, setRemoteDeleted] = React.useState(false);
  const [errorText, setErrorText] = React.useState('');
  const [loadingLabel, setLoadingLabel] = React.useState('正在安全加载预览…');
  const [blobUrl, setBlobUrl] = React.useState<string | null>(null);
  const [textContent, setTextContent] = React.useState<string | null>(null);
  const [textTruncated, setTextTruncated] = React.useState(false);
  const [docPreview, setDocPreview] = React.useState<AttachmentDocumentPreview | null>(null);
  const [activeSheetIdx, setActiveSheetIdx] = React.useState(0);
  const [previewMode, setPreviewMode] = React.useState<'fast' | 'high-fidelity'>('fast');
  const [highFidelityAvailable, setHighFidelityAvailable] = React.useState(false);
  const [missingFonts, setMissingFonts] = React.useState<string[]>([]);
  const [pdfEngine, setPdfEngine] = React.useState<'native' | 'office-kit'>('native');
  const [fallbackNotice, setFallbackNotice] = React.useState('');

  const backdropRef = React.useRef<HTMLDivElement | null>(null);
  const dialogRef = React.useRef<HTMLDivElement | null>(null);
  const closeRef = React.useRef<HTMLButtonElement | null>(null);
  const lastDisplayRef = React.useRef<{ messageId: string; attachment: MailAttachmentMeta } | null>(null);
  const activeObjectUrlRef = React.useRef<string | null>(null);
  const zipAbortRef = React.useRef<AbortController | null>(null);
  const open = Boolean(attachment);
  if (attachment) {
    lastDisplayRef.current = { messageId, attachment };
  }
  const presence = useAnimatedPresence(open, { exitMs: 110, elementRef: backdropRef });

  useModalFocus(open, dialogRef, closeRef, onClose);

  const displayAttachment = attachment ?? lastDisplayRef.current?.attachment ?? null;
  const displayMessageId = attachment ? messageId : (lastDisplayRef.current?.messageId ?? messageId);
  const classification = displayAttachment ? classifyAttachmentPreview(displayAttachment) : null;
  const resolvedMime = displayAttachment ? inferPreviewMime(displayAttachment) : '';
  const isImage = classification?.kind === 'image';
  const isPdf = classification?.kind === 'pdf';
  const isMarkdown = classification?.kind === 'markdown';
  const isOoxml = Boolean(classification?.kind && OOXML_OFFICE_KINDS.has(classification.kind));
  const isLegacyOffice = Boolean(classification?.kind && LEGACY_OFFICE_KINDS.has(classification.kind));
  const isStructured = isStructuredPreviewKind(classification?.kind);
  const showingOfficeKitPdf = Boolean(blobUrl && pdfEngine === 'office-kit');
  const exceedsDownloadLimit = classification?.reason === 'exceeds_download_limit';

  React.useEffect(() => {
    if (!attachment) return;
    setZoom(100);
    setActiveSheetIdx(0);
    setInlineStatus(null);
    setDownloading(false);
    setConfirmDangerOpen(false);
    setPreviewMode('fast');
    setHighFidelityAvailable(false);
    setFallbackNotice('');
    setRemoteDeleted(attachment.cache?.status === 'failed' && attachment.cache?.errorCode === 'NOT_FOUND');
  }, [attachment, messageId]);

  React.useEffect(() => {
    if (!attachment) {
      return undefined;
    }
    setErrorText('');
    setTextContent(null);
    setTextTruncated(false);
    setDocPreview(null);
    setMissingFonts([]);
    setPdfEngine('native');
    setLoadingLabel(attachment.cache?.status === 'ready' ? '正在安全加载预览…' : '正在准备本机附件并解析预览…');
    if (activeObjectUrlRef.current) {
      URL.revokeObjectURL(activeObjectUrlRef.current);
      activeObjectUrlRef.current = null;
    }

    if (attachment.cache?.status === 'failed' && attachment.cache?.errorCode === 'NOT_FOUND') {
      setRemoteDeleted(true);
      setLoading(false);
      setBlobUrl(null);
      setErrorText('该邮件或附件在云端已删除或移动，本机未缓存副本，无法预览或下载。');
      return undefined;
    }

    const previewInfo = classifyAttachmentPreview(attachment) as ReturnType<typeof classifyAttachmentPreview> & { truncated?: boolean };
    if (previewInfo.reason === 'exceeds_download_limit') {
      setLoading(false);
      setBlobUrl(null);
      setErrorText('该附件超过 2 GB 上限，暂不支持端内预览或下载。');
      return undefined;
    }
    if (previewInfo.reason === 'too_large_for_preview') {
      setLoading(false);
      setBlobUrl(null);
      setErrorText('该文件体积较大，请保存到本机或使用系统默认应用打开查看。');
      return undefined;
    }
    if (!previewInfo.previewable || previewInfo.reason === 'unsupported_type') {
      const lowerName = (attachment.fileName || '').toLowerCase();
      const lowerMime = (attachment.mimeType || '').toLowerCase();
      const isActiveMarkup = /\.(svg|svgz|html?|xhtml)$/u.test(lowerName)
        || lowerMime.includes('svg')
        || lowerMime.includes('html');
      setLoading(false);
      setBlobUrl(null);
      setErrorText(
        isActiveMarkup
          ? '出于安全策略，已拦截 SVG / HTML 文件的端内预览，请下载原件或使用系统受控方式核验。'
          : '暂不支持该文件格式的端内预览，请下载原件或使用系统默认应用打开查看。',
      );
      return undefined;
    }

    // High-fidelity OfficeKit PDF conversion (required for legacy .doc/.xls/.ppt or user-selected OOXML toggle).
    const useOfficeKitPdf = Boolean(
      previewInfo.requiresOfficeKit || (previewMode === 'high-fidelity' && previewInfo.supportsHighFidelity),
    );
    if (useOfficeKitPdf) {
      const controller = new AbortController();
      let cancelled = false;
      const previewUrl = `/mail/v1/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachment.id)}/preview?mode=high-fidelity`;
      setLoading(true);
      setBlobUrl(null);
      setLoadingLabel(previewInfo.requiresOfficeKit ? '正在通过高保真引擎渲染只读预览…' : '正在切换为高保真版式预览…');

      void (async () => {
        try {
          const res = await fetch(previewUrl, { credentials: 'same-origin', signal: controller.signal });
          if (cancelled) return;
          if (!res.ok) {
            let code = '';
            let reason = '';
            try {
              const errJson = await res.json() as { error?: { code?: unknown; details?: { reason?: unknown } } };
              if (typeof errJson?.error?.code === 'string') code = errJson.error.code;
              if (typeof errJson?.error?.details?.reason === 'string') reason = errJson.error.details.reason;
            } catch {
              code = '';
            }
            if ((reason === 'office-kit-unavailable' || reason === 'parse-timeout' || res.status >= 500) && !previewInfo.requiresOfficeKit) {
              if (reason === 'office-kit-unavailable') setHighFidelityAvailable(false);
              setFallbackNotice(
                reason === 'parse-timeout'
                  ? '高保真版式渲染超时，已自动切换为极速结构预览'
                  : '高保真版式引擎暂不可用，已切换为极速结构预览',
              );
              setPreviewMode('fast');
              return;
            }
            if ((code === 'NOT_FOUND' || res.status === 404) && reason !== 'local-file-missing') {
              setRemoteDeleted(true);
            }
            onCacheStale?.(messageId);
            setErrorText(formatDocumentPreviewError(res.status, code, reason));
            return;
          }
          const respMime = String(res.headers?.get?.('content-type') ?? '').split(';', 1)[0].trim().toLowerCase();
          if (respMime !== 'application/pdf') {
            setErrorText('高保真预览返回格式异常，已出于安全策略拦截渲染。');
            return;
          }
          const fonts = parseMissingFontsHeader(res.headers?.get?.('x-fmail-missing-fonts'));
          const rawBlob = await res.blob();
          if (cancelled) return;
          const typedBlob = !rawBlob.type || rawBlob.type !== 'application/pdf'
            ? new Blob([rawBlob], { type: 'application/pdf' })
            : rawBlob;
          const createdObjectUrl = URL.createObjectURL(typedBlob);
          activeObjectUrlRef.current = createdObjectUrl;
          setBlobUrl(createdObjectUrl);
          setPdfEngine('office-kit');
          setMissingFonts(fonts);
          setHighFidelityAvailable(true);
          if (attachment.cache?.status !== 'ready') onCacheRefreshed?.(messageId);
        } catch (err) {
          if (cancelled || (err instanceof Error && err.name === 'AbortError')) return;
          if (!previewInfo.requiresOfficeKit) {
            setHighFidelityAvailable(false);
            setFallbackNotice('高保真版式引擎暂不可用，已切换为极速结构预览');
            setPreviewMode('fast');
          } else {
            setErrorText('高保真预览加载失败，请使用下方「打开」或「另存为」查看原文件。');
          }
        } finally {
          if (!cancelled) setLoading(false);
        }
      })();

      return () => {
        cancelled = true;
        controller.abort();
      };
    }

    // Bounded >2 MB plain-text prefix preview via /preview.
    if (previewInfo.kind === 'text' && previewInfo.truncated) {
      const controller = new AbortController();
      let cancelled = false;
      let finished = false;
      let pollTimer: number | null = null;
      const previewPath = `/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachment.id)}/preview`;
      setLoading(true);
      setBlobUrl(null);
      if (attachment.cache?.status !== 'ready' && store?.apiFetch && typeof window !== 'undefined' && typeof window.setInterval === 'function') {
        pollTimer = window.setInterval(() => {
          if (cancelled || finished) return;
          void store.apiFetch<{ attachments: MailAttachmentMeta[] }>(`/messages/${encodeURIComponent(messageId)}/attachments`)
            .then((res) => {
              if (cancelled || finished || !res.ok || !Array.isArray(res.data?.attachments)) return;
              const match = res.data.attachments.find((item) => item.id === attachment.id);
              const cache = match?.cache;
              if (!cache) return;
              if (cache.status === 'downloading') {
                const pct = cache.totalBytes && cache.totalBytes > 0
                  ? Math.min(99, Math.max(0, Math.round((cache.receivedBytes / cache.totalBytes) * 100)))
                  : null;
                setLoadingLabel(pct !== null ? `正在下载到本机 ${pct}%…` : '正在下载到本机…');
              } else if (cache.status === 'ready') {
                setLoadingLabel('正在解析文本预览…');
              }
            })
            .catch(() => {});
        }, 600);
      }
      void (async () => {
        try {
          let payload: { ok: true; data: { preview?: { kind?: string; text?: string; truncated?: boolean } } } | { ok: false; status: number; code: string; reason: string };
          if (store?.apiFetch) {
            const res = await store.apiFetch<{ preview?: { kind?: string; text?: string; truncated?: boolean } }>(previewPath, { signal: controller.signal });
            payload = res.ok
              ? { ok: true, data: res.data }
              : { ok: false, status: res.status, code: res.code, reason: typeof res.details?.reason === 'string' ? res.details.reason : '' };
          } else {
            const raw = await fetch(`/mail/v1${previewPath}`, { credentials: 'same-origin', signal: controller.signal });
            if (raw.ok) {
              payload = { ok: true, data: await raw.json() as { preview?: { kind?: string; text?: string; truncated?: boolean } } };
            } else {
              let code = '';
              let reason = '';
              try {
                const errJson = await raw.json() as { error?: { code?: unknown; details?: { reason?: unknown } }; code?: unknown };
                if (typeof errJson?.error?.code === 'string') code = errJson.error.code;
                else if (typeof errJson?.code === 'string') code = errJson.code;
                if (typeof errJson?.error?.details?.reason === 'string') reason = errJson.error.details.reason;
              } catch {
                code = '';
              }
              payload = { ok: false, status: raw.status, code, reason };
            }
          }
          if (cancelled) return;
          if (!payload.ok || typeof payload.data?.preview?.text !== 'string') {
            if (!payload.ok) {
              if ((payload.code === 'NOT_FOUND' || payload.status === 404) && payload.reason !== 'local-file-missing') {
                setRemoteDeleted(true);
              }
              onCacheStale?.(messageId);
            }
            setErrorText(formatDocumentPreviewError(payload.ok ? 400 : payload.status, payload.ok ? '' : payload.code, payload.ok ? '' : payload.reason));
            return;
          }
          setTextContent(payload.data.preview.text);
          setTextTruncated(true);
          if (attachment.cache?.status !== 'ready') onCacheRefreshed?.(messageId);
        } catch (err) {
          if (cancelled || (err instanceof Error && err.name === 'AbortError')) return;
          setErrorText('加载文本预览失败，请直接下载查看。');
        } finally {
          finished = true;
          if (pollTimer !== null) window.clearInterval(pollTimer);
          if (!cancelled) setLoading(false);
        }
      })();
      return () => {
        cancelled = true;
        finished = true;
        if (pollTimer !== null) window.clearInterval(pollTimer);
        controller.abort();
      };
    }

    // Structured local document previews (DOCX / XLSX / PPTX / CSV / TSV / Markdown).
    if (isStructuredPreviewKind(previewInfo.kind)) {
      const controller = new AbortController();
      let cancelled = false;
      let finished = false;
      let pollTimer: number | null = null;
      const previewPath = `/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachment.id)}/preview`;

      setLoading(true);
      setBlobUrl(null);

      if (attachment.cache?.status !== 'ready' && store?.apiFetch && typeof window !== 'undefined' && typeof window.setInterval === 'function') {
        pollTimer = window.setInterval(() => {
          if (cancelled || finished) return;
          void store.apiFetch<{ attachments: MailAttachmentMeta[] }>(`/messages/${encodeURIComponent(messageId)}/attachments`)
            .then((res) => {
              if (cancelled || finished || !res.ok || !Array.isArray(res.data?.attachments)) return;
              const match = res.data.attachments.find((item) => item.id === attachment.id);
              const cache = match?.cache;
              if (!cache) return;
              if (cache.status === 'downloading') {
                const pct = cache.totalBytes && cache.totalBytes > 0
                  ? Math.min(99, Math.max(0, Math.round((cache.receivedBytes / cache.totalBytes) * 100)))
                  : null;
                setLoadingLabel(pct !== null ? `正在下载到本机 ${pct}%…` : '正在下载到本机…');
              } else if (cache.status === 'ready') {
                setLoadingLabel('正在解析文档预览…');
              }
            })
            .catch(() => {});
        }, 600);
      }

      void (async () => {
        try {
          let payload: { ok: true; data: { preview?: AttachmentDocumentPreview; highFidelityAvailable?: boolean } } | { ok: false; status: number; code: string; reason: string };
          if (store?.apiFetch) {
            const res = await store.apiFetch<{ preview?: AttachmentDocumentPreview; highFidelityAvailable?: boolean }>(previewPath, { signal: controller.signal });
            if (res.ok) {
              payload = { ok: true, data: res.data };
            } else {
              payload = {
                ok: false,
                status: res.status,
                code: res.code,
                reason: typeof res.details?.reason === 'string' ? res.details.reason : '',
              };
            }
          } else {
            const raw = await fetch(`/mail/v1${previewPath}`, { credentials: 'same-origin', signal: controller.signal });
            if (raw.ok) {
              const data = await raw.json() as { preview?: AttachmentDocumentPreview; highFidelityAvailable?: boolean };
              payload = { ok: true, data };
            } else {
              let code = '';
              let reason = '';
              try {
                const errJson = await raw.json() as { error?: { code?: unknown; details?: { reason?: unknown } } };
                if (typeof errJson?.error?.code === 'string') code = errJson.error.code;
                if (typeof errJson?.error?.details?.reason === 'string') reason = errJson.error.details.reason;
              } catch {
                code = '';
              }
              payload = { ok: false, status: raw.status, code, reason };
            }
          }
          if (cancelled) return;
          if (!payload.ok) {
            if ((payload.code === 'NOT_FOUND' || payload.status === 404) && payload.reason !== 'local-file-missing') {
              setRemoteDeleted(true);
            }
            onCacheStale?.(messageId);
            setErrorText(formatDocumentPreviewError(payload.status, payload.code, payload.reason));
            return;
          }
          if (!payload.data?.preview) {
            setErrorText('暂无法解析该文档内容，请尝试使用系统应用打开。');
            return;
          }
          if (payload.data.highFidelityAvailable === true) {
            setHighFidelityAvailable(true);
          }
          setDocPreview(payload.data.preview);
          if (attachment.cache?.status !== 'ready') onCacheRefreshed?.(messageId);
        } catch (err) {
          if (cancelled || (err instanceof Error && err.name === 'AbortError')) return;
          setErrorText('加载文档预览失败，请检查网络连接后重试。');
        } finally {
          finished = true;
          if (pollTimer !== null) window.clearInterval(pollTimer);
          if (!cancelled) setLoading(false);
        }
      })();

      return () => {
        cancelled = true;
        finished = true;
        if (pollTimer !== null) window.clearInterval(pollTimer);
        controller.abort();
      };
    }

    const mime = previewInfo.mime;
    const kindImage = previewInfo.kind === 'image';
    const kindPdf = previewInfo.kind === 'pdf';
    const url = `/mail/v1/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachment.id)}/download?inline=1`;
    const controller = new AbortController();
    let cancelled = false;

    setLoading(true);
    setBlobUrl(null);

    void (async () => {
      try {
        const res = await fetch(url, { credentials: 'same-origin', signal: controller.signal });
        if (!res.ok) {
          let code = '';
          let reason = '';
          try {
            const payload = await res.json() as { error?: { code?: unknown; details?: { reason?: unknown } }; code?: unknown };
            if (typeof payload?.error?.code === 'string') code = payload.error.code;
            else if (typeof payload?.code === 'string') code = payload.code;
            if (typeof payload?.error?.details?.reason === 'string') reason = payload.error.details.reason;
          } catch {
            code = '';
          }
          if (!cancelled) {
            if ((code === 'NOT_FOUND' || res.status === 404) && reason !== 'local-file-missing') {
              setRemoteDeleted(true);
            }
            onCacheStale?.(messageId);
            setErrorText(formatDocumentPreviewError(res.status, code, reason));
          }
          return;
        }
        if (kindImage || kindPdf) {
          const respMime = String(res.headers?.get?.('content-type') ?? '').split(';', 1)[0].trim().toLowerCase();
          if (respMime && ((kindPdf && respMime !== 'application/pdf') || (kindImage && !RASTER_IMAGE_MIMES.has(respMime)))) {
            if (!cancelled) {
              setErrorText('该附件内容与声明格式不符，已出于安全策略拦截预览，请确认来源后下载。');
            }
            return;
          }
          const rawBlob = await res.blob();
          if (cancelled) return;
          const targetMime = kindPdf
            ? 'application/pdf'
            : (respMime && RASTER_IMAGE_MIMES.has(respMime)
              ? respMime
              : (RASTER_IMAGE_MIMES.has(mime) ? mime : ''));
          const typedBlob = targetMime && (!rawBlob.type || rawBlob.type === 'application/octet-stream' || rawBlob.type !== targetMime)
            ? new Blob([rawBlob], { type: targetMime })
            : rawBlob;
          const createdObjectUrl = URL.createObjectURL(typedBlob);
          activeObjectUrlRef.current = createdObjectUrl;
          setBlobUrl(createdObjectUrl);
          if (attachment.cache?.status !== 'ready') onCacheRefreshed?.(messageId);
        } else {
          const buf = typeof res.arrayBuffer === 'function'
            ? await res.arrayBuffer()
            : null;
          if (cancelled) return;
          if (buf) {
            if (buf.byteLength > MAX_TEXT_PREVIEW_BYTES) {
              setTextContent(decodeTextWithFallback(buf.slice(0, MAX_TEXT_PREVIEW_BYTES)));
              setTextTruncated(true);
              return;
            }
            setTextContent(decodeTextWithFallback(buf));
          } else {
            const txt = await res.text();
            if (!cancelled) {
              if (txt.length > MAX_TEXT_PREVIEW_BYTES) {
                setTextContent(txt.slice(0, MAX_TEXT_PREVIEW_BYTES));
                setTextTruncated(true);
                return;
              }
              setTextContent(txt);
            }
          }
        }
      } catch (err) {
        if (cancelled || (err instanceof Error && err.name === 'AbortError')) return;
        setErrorText('加载附件预览失败，请检查网络连接后重试。');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [attachment, messageId, previewMode]);

  React.useEffect(() => {
    if (presence.mounted) return;
    if (zipAbortRef.current) {
      zipAbortRef.current.abort();
      zipAbortRef.current = null;
    }
    if (activeObjectUrlRef.current) {
      URL.revokeObjectURL(activeObjectUrlRef.current);
      activeObjectUrlRef.current = null;
    }
    setBlobUrl(null);
    setTextContent(null);
    setDocPreview(null);
    setActiveSheetIdx(0);
    setPreviewMode('fast');
    setHighFidelityAvailable(false);
    setMissingFonts([]);
    setPdfEngine('native');
    setFallbackNotice('');
    setErrorText('');
    setInlineStatus(null);
    setConfirmDangerOpen(false);
    setArchivingZip(false);
    setRemoteDeleted(false);
    setLoading(false);
  }, [presence.mounted]);

  React.useEffect(() => () => {
    if (zipAbortRef.current) {
      zipAbortRef.current.abort();
      zipAbortRef.current = null;
    }
    if (activeObjectUrlRef.current) {
      URL.revokeObjectURL(activeObjectUrlRef.current);
      activeObjectUrlRef.current = null;
    }
  }, []);

  if (!presence.mounted || !displayAttachment) return null;

  const sizeLabel = formatByteSize(displayAttachment.byteSize);

  const nativeAvailable = supportsNativeFileActions || displayAttachment.cache?.nativeActionsAvailable === true;

  const handleActionFailure = (outcome: { code?: string; reason?: string; message: string }) => {
    if (outcome.code === 'NOT_FOUND' && outcome.reason !== 'local-file-missing') {
      setRemoteDeleted(true);
    }
    onCacheStale?.(displayMessageId);
    setErrorText(outcome.message);
  };

  const handleDownload = async () => {
    if (downloading || exceedsDownloadLimit || remoteDeleted || !attachment) return;
    setDownloading(true);
    try {
      if (nativeAvailable) {
        const outcome = await performAttachmentAction({
          store,
          messageId: displayMessageId,
          attachmentId: attachment.id,
          action: 'save-as',
        });
        if (!outcome.ok) {
          handleActionFailure(outcome);
          setInlineStatus({ text: outcome.message, tone: 'error' });
        } else if (!outcome.cancelled) {
          setInlineStatus({ text: '附件已保存到本机', tone: 'ok' });
          onNotify?.('附件已保存到本机');
        }
        return;
      }
      const outcome = await downloadAttachmentSafely({ messageId: displayMessageId, attachment });
      if (!outcome.ok) {
        handleActionFailure(outcome);
        setInlineStatus({ text: outcome.message, tone: 'error' });
      } else {
        setInlineStatus({ text: `已开始下载「${attachment.fileName}」`, tone: 'ok' });
      }
    } finally {
      setDownloading(false);
    }
  };

  const handleOpenSystem = async (confirmed = false) => {
    if (downloading || remoteDeleted || !attachment) return;
    if (attachment.cache?.dangerousOpen && !confirmed) {
      setConfirmDangerOpen(true);
      return;
    }
    setDownloading(true);
    try {
      const outcome = await performAttachmentAction({
        store,
        messageId: displayMessageId,
        attachmentId: attachment.id,
        action: 'open',
        confirmDangerous: confirmed,
      });
      if (!outcome.ok) {
        if (outcome.reason === 'dangerous-confirm') {
          setConfirmDangerOpen(true);
        } else {
          setConfirmDangerOpen(false);
          handleActionFailure(outcome);
        }
      } else {
        setConfirmDangerOpen(false);
      }
    } finally {
      setDownloading(false);
    }
  };

  const handleReveal = async () => {
    if (downloading || remoteDeleted || !attachment) return;
    setDownloading(true);
    try {
      const outcome = await performAttachmentAction({
        store,
        messageId: displayMessageId,
        attachmentId: attachment.id,
        action: 'reveal',
      });
      if (!outcome.ok) {
        handleActionFailure(outcome);
      }
    } finally {
      setDownloading(false);
    }
  };

  const archiveEligible = Array.isArray(attachments)
    ? attachments.filter((att) => (
      att.kind !== 'inline'
      && classifyAttachmentPreview(att).reason !== 'exceeds_download_limit'
      && !(att.cache?.status === 'failed' && att.cache?.errorCode === 'NOT_FOUND')
      && (att.cache?.status === 'ready' || supportsAttachmentDownload)
    ))
    : [];
  const archiveTotalBytes = archiveEligible.reduce((sum, att) => sum + (Number.isFinite(Number(att.byteSize)) ? Number(att.byteSize) : 0), 0);
  const archiveTotalLabel = formatByteSize(archiveTotalBytes);
  const archiveExceedsCap = archiveEligible.length > 50 || archiveTotalBytes > 100 * 1024 * 1024;
  const isOfficeDoc = docPreview?.kind === 'docx' || docPreview?.kind === 'xlsx' || docPreview?.kind === 'pptx';

  return (
    <div
      ref={backdropRef}
      className="fmail-modal-backdrop fmail-lightbox-backdrop"
      data-motion={presence.phase}
      role="dialog"
      aria-modal="true"
      aria-label={`附件预览：${displayAttachment.fileName}`}
      data-testid="fmail-attachment-lightbox"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="fmail-modal fmail-lightbox-modal" data-motion={presence.phase} ref={dialogRef} tabIndex={-1}>
        <div className="fmail-modal-head fmail-modal-head-stack">
          <div className="fmail-wb-card-head">
            <div className="fmail-lightbox-title-group">
              <h3 className="fmail-title fmail-title-brand fmail-lightbox-title" title={displayAttachment.fileName}>
                <IconPaperclip size={15} />
                <span>{displayAttachment.fileName}</span>
              </h3>
              <span className="fmail-attachment-meta">
                {[
                  formatPreviewKindLabel(classification?.kind, resolvedMime),
                  sizeLabel,
                ].filter(Boolean).join(' · ')}
              </span>
            </div>
            <div className="fmail-topbar-right">
            {isOoxml && (highFidelityAvailable || previewMode === 'high-fidelity') ? (
              <div className="fmail-lightbox-mode-toggle" role="group" aria-label="预览模式" data-testid="fmail-lightbox-mode-toggle">
                <button
                  type="button"
                  className="fmail-lightbox-mode-btn"
                  aria-pressed={previewMode === 'fast'}
                  data-testid="fmail-lightbox-mode-fast"
                  onClick={() => {
                    setFallbackNotice('');
                    setPreviewMode('fast');
                  }}
                >
                  极速结构预览
                </button>
                <button
                  type="button"
                  className="fmail-lightbox-mode-btn"
                  aria-pressed={previewMode === 'high-fidelity'}
                  data-testid="fmail-lightbox-mode-hifi"
                  onClick={() => {
                    setFallbackNotice('');
                    setPreviewMode('high-fidelity');
                  }}
                >
                  高保真版式
                </button>
              </div>
            ) : null}
            {isImage ? (
              <div className="fmail-lightbox-zoom" role="group" aria-label="缩放控制">
                <button
                  type="button"
                  className="fmail-btn fmail-btn-compact"
                  aria-label="缩小"
                  disabled={zoom <= 50}
                  onClick={() => setZoom((z) => Math.max(50, z - 25))}
                >
                  −
                </button>
                <button
                  type="button"
                  className="fmail-btn fmail-btn-compact"
                  aria-label="重置缩放"
                  onClick={() => setZoom(100)}
                >
                  {zoom}%
                </button>
                <button
                  type="button"
                  className="fmail-btn fmail-btn-compact"
                  aria-label="放大"
                  disabled={zoom >= 250}
                  onClick={() => setZoom((z) => Math.min(250, z + 25))}
                >
                  +
                </button>
              </div>
            ) : null}
            <button ref={closeRef} type="button" className="fmail-btn fmail-btn-compact" onClick={onClose}>
              Esc 关闭
            </button>
            </div>
          </div>
          {Array.isArray(attachments) && attachments.length > 1 && onSelectAttachment ? (
            <div className="fmail-lightbox-tabs" role="tablist" aria-label="切换附件预览" data-testid="fmail-lightbox-tabs">
              {attachments.filter((att) => !att.isInline || att.id === displayAttachment.id).map((att) => {
                const info = classifyAttachmentPreview(att);
                const lowerName = (att.fileName || '').toLowerCase();
                const lowerMime = (att.mimeType || '').toLowerCase();
                const isActiveMarkup = /\.(svg|svgz|html?|xhtml)$/u.test(lowerName)
                  || lowerMime.includes('svg')
                  || lowerMime.includes('html');
                const isDangerous = att.cache?.dangerousOpen === true;
                const blocked = isActiveMarkup || info.reason === 'exceeds_download_limit';
                const downloadOnly = !blocked && (!info.previewable || info.reason === 'unsupported_type');
                const marker = blocked
                  ? '（拦截）'
                  : isDangerous
                    ? '（需确认）'
                    : (downloadOnly
                      ? '（仅下载）'
                      : (OOXML_OFFICE_KINDS.has(info.kind) || LEGACY_OFFICE_KINDS.has(info.kind) ? '（只读）' : ''));
                return (
                  <button
                    key={att.id}
                    type="button"
                    role="tab"
                    aria-selected={att.id === displayAttachment.id}
                    className="fmail-workspace-tab"
                    data-blocked={blocked ? 'true' : undefined}
                    data-danger={isDangerous ? 'true' : undefined}
                    data-active={att.id === displayAttachment.id ? 'true' : 'false'}
                    onClick={() => onSelectAttachment(att)}
                  >
                    {att.fileName}{marker}
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>
        {inlineStatus ? (
          <div
            className="fmail-lightbox-inline-status"
            data-tone={inlineStatus.tone}
            role={inlineStatus.tone === 'error' ? 'alert' : 'status'}
            data-testid="fmail-lightbox-inline-status"
          >
            {inlineStatus.text}
          </div>
        ) : null}
        {confirmDangerOpen ? (
          <div className="fmail-attachment-danger-confirm" role="alert">
            <span>此附件为可执行程序或脚本文件，打开后可能运行代码。请确认来源可信后再继续。</span>
            <div className="fmail-settings-actions">
              <button type="button" className="fmail-btn fmail-btn-compact" data-variant="danger" disabled={downloading || remoteDeleted} onClick={() => void handleOpenSystem(true)}>
                确认打开
              </button>
              <button type="button" className="fmail-btn fmail-btn-compact" disabled={downloading} onClick={() => setConfirmDangerOpen(false)}>
                取消
              </button>
            </div>
          </div>
        ) : null}
        <div className="fmail-modal-body fmail-lightbox-body-wrap">
          <div
            className="fmail-lightbox-body"
            data-kind={isPdf || showingOfficeKitPdf ? 'pdf' : (isImage ? 'image' : (isMarkdown ? 'markdown' : (isStructured ? 'document' : 'text')))}
          >
            {fallbackNotice ? (
              <div className="fmail-missing-fonts-bar" role="status" data-testid="fmail-hifi-fallback-bar">
                {fallbackNotice}
              </div>
            ) : null}
            {showingOfficeKitPdf ? (
              <div className="fmail-office-readonly-bar" data-testid="fmail-office-readonly-bar">
                <span className="fmail-badge" data-tone="ok">高保真只读预览 · 宏已禁用</span>
                <span className="fmail-wb-item-meta">
                  {isLegacyOffice ? '已通过本机文档引擎只读渲染' : '已按高保真版式渲染'}{sizeLabel ? ` · ${sizeLabel}` : ''}
                </span>
              </div>
            ) : isOfficeDoc ? (
              <div className="fmail-office-readonly-bar" data-testid="fmail-office-readonly-bar">
                <span className="fmail-badge" data-tone="ok">本机只读预览{sizeLabel ? ` · ${sizeLabel}` : ''}</span>
                <span className="fmail-wb-item-meta">免装办公软件 · 仅读取文档文本与表格结构，绝不执行宏与脚本</span>
              </div>
            ) : null}
            {showingOfficeKitPdf && missingFonts.length > 0 ? (
              <div className="fmail-missing-fonts-bar" role="status" data-testid="fmail-missing-fonts-bar">
                本机缺少字体（{missingFonts.join('、')}），已自动代渲染 · 原文件未修改
              </div>
            ) : null}
            {loading ? (
              <div className="fmail-empty" role="status">{loadingLabel}</div>
            ) : errorText ? (
              <div className="fmail-danger-note" role="alert">{errorText}</div>
            ) : docPreview?.kind === 'docx' ? (
              <DocxPreviewView preview={docPreview} />
            ) : docPreview?.kind === 'xlsx' ? (
              <XlsxPreviewView
                preview={docPreview}
                activeSheetIdx={activeSheetIdx}
                onSelectSheet={setActiveSheetIdx}
              />
            ) : docPreview?.kind === 'pptx' ? (
              <PptxPreviewView preview={docPreview} />
            ) : docPreview?.kind === 'csv' ? (
              <CsvPreviewView preview={docPreview} />
            ) : docPreview?.kind === 'markdown' ? (
              <iframe
                className="fmail-lightbox-markdown"
                data-testid="fmail-preview-markdown"
                title={displayAttachment.fileName}
                sandbox="allow-popups allow-popups-to-escape-sandbox"
                referrerPolicy="no-referrer"
                srcDoc={buildMarkdownPreviewSrcDoc(docPreview.sanitizedHtml, effectiveTheme)}
              />
            ) : isImage && blobUrl ? (
              <img
                className="fmail-lightbox-img"
                data-zoom={zoom}
                src={blobUrl}
                alt={displayAttachment.fileName}
                style={zoom === 100 ? undefined : { width: `${zoom}%` }}
              />
            ) : (isPdf || showingOfficeKitPdf) && blobUrl ? (
              // Intentionally omit `sandbox` on the PDF viewer iframe: Chromium/Electron's built-in
              // MimeHandlerView blocks blob: PDFs inside opaque-origin sandboxed frames, while
              // `allow-scripts allow-same-origin` would neutralize sandboxing. Defense-in-depth relies
              // on Host %PDF magic-byte + active-markup checks, Client Content-Type check, and forced Blob MIME.
              // Keep `blob:` URL (over same-origin URL) to preserve Content-Type validation and fallback error handling;
              // hide thumbnail nav pane on officeKit previews and fit width so wide spreadsheets do not clip right edges.
              <iframe
                className="fmail-lightbox-pdf"
                title={displayAttachment.fileName}
                src={showingOfficeKitPdf ? `${blobUrl}#navpanes=0&view=FitH` : `${blobUrl}#view=FitH`}
                referrerPolicy="no-referrer"
              />
            ) : textContent !== null ? (
              <>
                {textTruncated ? (
                  <div className="fmail-preview-truncation-bar" role="status" data-testid="fmail-text-truncation-bar">
                    该纯文本超过 2 MB，仅预览前 2 MB 内容；完整内容请点击下方下载原件。
                  </div>
                ) : null}
                <pre className="fmail-lightbox-text">{textContent}</pre>
              </>
            ) : null}
          </div>
        </div>
        <div className="fmail-lightbox-actions-bar" data-testid="fmail-lightbox-actions-bar">
          {archiveEligible.length >= 2 ? (
            <button
              type="button"
              className="fmail-btn fmail-btn-compact"
              data-testid="fmail-lightbox-zip-btn"
              disabled={archivingZip || archiveExceedsCap}
              title={archiveExceedsCap ? '超过打包上限（最多 50 个附件且总计不超过 100 MB）' : '将非内联附件打包导出为 ZIP'}
              onClick={() => {
                if (archivingZip || archiveExceedsCap) return;
                const controller = new AbortController();
                zipAbortRef.current = controller;
                setArchivingZip(true);
                setInlineStatus(null);
                void downloadAttachmentsArchive({
                  messageId: displayMessageId,
                  attachmentIds: archiveEligible.map((a) => a.id),
                  suggestedName: '邮件附件打包.zip',
                  signal: controller.signal,
                }).then((out) => {
                  if (!out.ok) {
                    if (out.aborted) return;
                    setInlineStatus({ text: out.message, tone: 'error' });
                    onNotify?.(out.message);
                  } else {
                    const msg = `已打包下载 ${archiveEligible.length} 个附件（${out.fileName}）`;
                    setInlineStatus({ text: msg, tone: 'ok' });
                    onNotify?.(`已打包下载 ${archiveEligible.length} 个附件`);
                  }
                }).finally(() => {
                  if (zipAbortRef.current === controller) zipAbortRef.current = null;
                  setArchivingZip(false);
                });
              }}
            >
              <IconDownload size={13} />
              <span>{archivingZip ? '打包中…' : `打包导出 ZIP（${archiveEligible.length} 个${archiveTotalLabel ? ` · ${archiveTotalLabel}` : ''}）`}</span>
            </button>
          ) : null}
          <div className="fmail-lightbox-actions-right">
            {onAskInChat ? (
              <button
                type="button"
                className="fmail-btn fmail-btn-compact"
                data-testid="fmail-lightbox-ask-ai-btn"
                aria-label="问小原 · 总结或拟稿"
                title="问小原 · 总结或拟稿"
                onClick={(event) => {
                  const forceNew = Boolean(event?.metaKey || event?.ctrlKey || event?.shiftKey);
                  onClose();
                  onAskInChat(forceNew);
                }}
              >
                <IconSparkles size={13} />
                <span>小原</span>
              </button>
            ) : null}
            {nativeAvailable ? (
              <>
                <button
                  type="button"
                  className="fmail-btn fmail-btn-compact"
                  disabled={downloading || exceedsDownloadLimit || remoteDeleted || !attachment}
                  onClick={() => void handleOpenSystem(false)}
                >
                  <IconExternalLink size={13} />
                  <span>打开</span>
                </button>
                <button
                  type="button"
                  className="fmail-btn fmail-btn-compact"
                  disabled={downloading || exceedsDownloadLimit || remoteDeleted || !attachment}
                  onClick={() => void handleReveal()}
                >
                  <IconFolder size={13} />
                  <span>{revealLabel}</span>
                </button>
              </>
            ) : null}
            <button
              type="button"
              className="fmail-btn fmail-btn-compact"
              disabled={downloading || exceedsDownloadLimit || remoteDeleted || !attachment}
              title={remoteDeleted ? '原附件在云端已删除且本机未缓存' : (exceedsDownloadLimit ? '超过 2 GB 暂不支持下载' : '下载原件（上限 2 GB）')}
              onClick={() => void handleDownload()}
            >
              <IconDownload size={13} />
              <span>{downloading ? '处理中…' : (nativeAvailable ? '另存为' : '下载原件（上限 2 GB）')}</span>
            </button>
          </div>
        </div>
        <footer className="fmail-lightbox-policy-footer" data-testid="fmail-lightbox-policy-footer">
          <span>图片/PDF 100 MB、办公文档 25 MB、表格文本 5 MB、纯文本 2 MB、打包 50 个 / 100 MB、下载上限 2 GB；严禁内联打开 SVG / HTML</span>
          {onOpenSettings ? (
            <button
              type="button"
              className="fmail-inline-link"
              onClick={() => {
                onClose();
                onOpenSettings();
              }}
            >
              本地缓存管理：设置 → 小原邮件
            </button>
          ) : (
            <span>本地缓存管理请前往「设置 → 小原邮件」</span>
          )}
        </footer>
      </div>
    </div>
  );
}
