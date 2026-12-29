import * as React from 'react';
import {
  classifyAttachmentPreview,
  inferAttachmentMime,
  INLINE_PREVIEW_MIMES,
  MAX_TEXT_PREVIEW_BYTES,
} from '../domain/attachment-preview.mjs';
import { IconDownload, IconPaperclip } from './icons.tsx';
import { useAnimatedPresence } from './use-animated-presence.ts';
import { useModalFocus } from './use-modal-focus.ts';
import type { MailAttachmentMeta } from './types.ts';

export const PREVIEWABLE_ATTACHMENT_MIMES = INLINE_PREVIEW_MIMES;

function inferPreviewMime(att: MailAttachmentMeta): string {
  return inferAttachmentMime(att.fileName, att.mimeType);
}

export function isPreviewableAttachment(att: MailAttachmentMeta): boolean {
  return classifyAttachmentPreview(att).previewable;
}

export function formatDownloadErrorMessage(status: number, code?: string): string {
  if (code === 'SESSION_EXPIRED' || status === 401) {
    return '邮箱会话已过期，请重新登录后再下载。';
  }
  if (code === 'INVALID_INPUT' || status === 400) {
    return '附件超过 25 MB 上限或受安全策略限制，无法下载。';
  }
  if (code === 'NOT_FOUND' || status === 404) {
    return '未找到该附件或邮件已变更，请刷新后重试。';
  }
  if (code === 'TRANSPORT_UNAVAILABLE' || status === 503) {
    return '附件下载通道暂不可用，请检查网络后重试。';
  }
  return '下载附件失败，请稍后重试。';
}

export async function downloadAttachmentSafely({
  messageId,
  attachment,
}: {
  messageId: string;
  attachment: MailAttachmentMeta;
}): Promise<{ ok: true } | { ok: false; message: string }> {
  const url = `/mail/v1/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachment.id)}/download`;
  let res: Response;
  try {
    res = await fetch(url, { credentials: 'same-origin' });
  } catch {
    return { ok: false, message: '下载附件失败，请检查网络连接后重试。' };
  }
  if (!res.ok) {
    let code = '';
    try {
      const payload = await res.json() as { error?: { code?: unknown }; code?: unknown };
      if (typeof payload?.error?.code === 'string') code = payload.error.code;
      else if (typeof payload?.code === 'string') code = payload.code;
    } catch {
      code = '';
    }
    return { ok: false, message: formatDownloadErrorMessage(res.status, code) };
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

function formatPreviewByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export interface AttachmentLightboxProps {
  messageId: string;
  attachment: MailAttachmentMeta | null;
  onClose: () => void;
}

/**
 * On-demand safe attachment preview modal supporting raster images, PDF, and
 * UTF-8 / GB18030 text/code/config attachments (capped at 2 MB for text preview).
 * Fetches bytes ONLY on explicit user click using `?inline=1`, creates a Blob URL,
 * and strictly revokes it on close/unmount or attachment change.
 */
export function AttachmentLightbox({ messageId, attachment, onClose }: AttachmentLightboxProps) {
  const [zoom, setZoom] = React.useState(100);
  const [loading, setLoading] = React.useState(false);
  const [downloading, setDownloading] = React.useState(false);
  const [errorText, setErrorText] = React.useState('');
  const [blobUrl, setBlobUrl] = React.useState<string | null>(null);
  const [textContent, setTextContent] = React.useState<string | null>(null);

  const backdropRef = React.useRef<HTMLDivElement | null>(null);
  const dialogRef = React.useRef<HTMLDivElement | null>(null);
  const closeRef = React.useRef<HTMLButtonElement | null>(null);
  const lastDisplayRef = React.useRef<{ messageId: string; attachment: MailAttachmentMeta } | null>(null);
  const activeObjectUrlRef = React.useRef<string | null>(null);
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
  const isImage = resolvedMime.startsWith('image/');
  const isPdf = resolvedMime === 'application/pdf';
  const exceedsDownloadLimit = classification?.reason === 'exceeds_download_limit';

  React.useEffect(() => {
    if (!attachment) {
      return undefined;
    }
    setZoom(100);
    setErrorText('');
    setTextContent(null);
    setDownloading(false);
    if (activeObjectUrlRef.current) {
      URL.revokeObjectURL(activeObjectUrlRef.current);
      activeObjectUrlRef.current = null;
    }

    const previewInfo = classifyAttachmentPreview(attachment);
    if (previewInfo.reason === 'exceeds_download_limit') {
      setLoading(false);
      setBlobUrl(null);
      setErrorText('该附件超过 25 MB 上限，暂不支持端内预览或直接下载。');
      return undefined;
    }
    if (previewInfo.reason === 'too_large_for_preview') {
      setLoading(false);
      setBlobUrl(null);
      setErrorText('该文本文件超过 2 MB，请直接下载查看。');
      return undefined;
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
          try {
            const payload = await res.json() as { error?: { code?: unknown }; code?: unknown };
            if (typeof payload?.error?.code === 'string') code = payload.error.code;
            else if (typeof payload?.code === 'string') code = payload.code;
          } catch {
            code = '';
          }
          if (!cancelled) {
            if (code === 'SESSION_EXPIRED' || res.status === 401) {
              setErrorText('邮箱会话已过期，请重新登录后再预览。');
            } else if (code === 'INVALID_INPUT' || res.status === 400) {
              setErrorText('该附件超过 25 MB 上限或受安全策略限制，暂无法预览。');
            } else {
              setErrorText('暂无法预览该附件，请尝试直接下载查看。');
            }
          }
          return;
        }
        if (kindImage || kindPdf) {
          const respMime = String(res.headers?.get?.('content-type') ?? '').split(';', 1)[0].trim().toLowerCase();
          if (respMime && ((kindPdf && respMime !== 'application/pdf') || (kindImage && !respMime.startsWith('image/')))) {
            if (!cancelled) {
              setErrorText('该附件内容与声明格式不符，已出于安全策略拦截预览，请确认来源后下载。');
            }
            return;
          }
          const rawBlob = await res.blob();
          if (cancelled) return;
          const targetMime = kindPdf
            ? 'application/pdf'
            : (respMime && respMime !== 'application/octet-stream' && respMime.startsWith('image/')
              ? respMime
              : (mime.startsWith('image/') ? mime : ''));
          const typedBlob = targetMime && (!rawBlob.type || rawBlob.type === 'application/octet-stream' || rawBlob.type !== targetMime)
            ? new Blob([rawBlob], { type: targetMime })
            : rawBlob;
          const createdObjectUrl = URL.createObjectURL(typedBlob);
          activeObjectUrlRef.current = createdObjectUrl;
          setBlobUrl(createdObjectUrl);
        } else {
          const buf = typeof res.arrayBuffer === 'function'
            ? await res.arrayBuffer()
            : null;
          if (cancelled) return;
          if (buf) {
            if (buf.byteLength > MAX_TEXT_PREVIEW_BYTES) {
              setErrorText('该文本文件超过 2 MB，请直接下载查看。');
              return;
            }
            setTextContent(decodeTextWithFallback(buf));
          } else {
            const txt = await res.text();
            if (!cancelled) {
              if (txt.length > MAX_TEXT_PREVIEW_BYTES) {
                setErrorText('该文本文件超过 2 MB，请直接下载查看。');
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
  }, [attachment, messageId]);

  React.useEffect(() => {
    if (presence.mounted) return;
    if (activeObjectUrlRef.current) {
      URL.revokeObjectURL(activeObjectUrlRef.current);
      activeObjectUrlRef.current = null;
    }
    setBlobUrl(null);
    setTextContent(null);
    setErrorText('');
    setLoading(false);
  }, [presence.mounted]);

  React.useEffect(() => () => {
    if (activeObjectUrlRef.current) {
      URL.revokeObjectURL(activeObjectUrlRef.current);
      activeObjectUrlRef.current = null;
    }
  }, []);

  if (!presence.mounted || !displayAttachment) return null;

  const sizeLabel = formatPreviewByteSize(displayAttachment.byteSize);

  const handleDownload = async () => {
    if (downloading || exceedsDownloadLimit || !attachment) return;
    setDownloading(true);
    try {
      const outcome = await downloadAttachmentSafely({ messageId: displayMessageId, attachment });
      if (!outcome.ok) {
        setErrorText(outcome.message);
      }
    } finally {
      setDownloading(false);
    }
  };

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
        <div className="fmail-modal-head">
          <div className="fmail-lightbox-title-group">
            <h3 className="fmail-title fmail-title-brand fmail-lightbox-title" title={displayAttachment.fileName}>
              <IconPaperclip size={15} />
              <span>{displayAttachment.fileName}</span>
            </h3>
            <span className="fmail-attachment-meta">
              {[
                resolvedMime === 'application/pdf'
                  ? 'PDF 文档'
                  : resolvedMime.startsWith('image/')
                    ? '图片'
                    : resolvedMime === 'text/plain'
                      ? '纯文本'
                      : (resolvedMime ? '文件' : '未知类型'),
                sizeLabel,
              ].filter(Boolean).join(' · ')}
            </span>
          </div>
          <div className="fmail-topbar-right">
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
            <button
              type="button"
              className="fmail-btn fmail-btn-compact"
              disabled={downloading || exceedsDownloadLimit || !attachment}
              title={exceedsDownloadLimit ? '超过 25 MB 暂不支持直传' : undefined}
              onClick={() => void handleDownload()}
            >
              <IconDownload size={13} />
              <span>{downloading ? '下载中…' : '下载'}</span>
            </button>
            <button ref={closeRef} type="button" className="fmail-btn fmail-btn-compact" onClick={onClose}>
              关闭
            </button>
          </div>
        </div>
        <div className="fmail-modal-body fmail-lightbox-body-wrap">
          <div className="fmail-lightbox-body" data-kind={isPdf ? 'pdf' : (isImage ? 'image' : 'text')}>
            {loading ? (
              <div className="fmail-empty" role="status">正在安全加载预览…</div>
            ) : errorText ? (
              <div className="fmail-danger-note" role="alert">{errorText}</div>
            ) : isImage && blobUrl ? (
              <img
                className="fmail-lightbox-img"
                data-zoom={zoom}
                src={blobUrl}
                alt={displayAttachment.fileName}
                style={{ width: `${zoom}%` }}
              />
            ) : isPdf && blobUrl ? (
              // Intentionally omit `sandbox` on the PDF viewer iframe: Chromium/Electron's built-in
              // MimeHandlerView blocks blob: PDFs inside opaque-origin sandboxed frames, while
              // `allow-scripts allow-same-origin` would neutralize sandboxing. Defense-in-depth relies
              // on Host %PDF magic-byte + active-markup checks, Client Content-Type check, and forced Blob MIME.
              <iframe
                className="fmail-lightbox-pdf"
                title={displayAttachment.fileName}
                src={blobUrl}
                referrerPolicy="no-referrer"
              />
            ) : textContent !== null ? (
              <pre className="fmail-lightbox-text">{textContent}</pre>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
