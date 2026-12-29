import * as React from 'react';
import { IconDownload, IconPaperclip } from './icons.tsx';
import { useModalFocus } from './use-modal-focus.ts';
import type { MailAttachmentMeta } from './types.ts';

export const PREVIEWABLE_ATTACHMENT_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'text/plain',
]);

export function isPreviewableAttachment(att: MailAttachmentMeta): boolean {
  const mime = String(att.mimeType ?? '').toLowerCase().split(';')[0].trim();
  return PREVIEWABLE_ATTACHMENT_MIMES.has(mime);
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
 * On-demand safe attachment preview modal.
 * Fetches bytes ONLY on explicit user click using `?inline=1`, creates a Blob URL,
 * and strictly revokes it on close/unmount or attachment change.
 */
export function AttachmentLightbox({ messageId, attachment, onClose }: AttachmentLightboxProps) {
  const [zoom, setZoom] = React.useState(100);
  const [loading, setLoading] = React.useState(false);
  const [errorText, setErrorText] = React.useState('');
  const [blobUrl, setBlobUrl] = React.useState<string | null>(null);
  const [textContent, setTextContent] = React.useState<string | null>(null);

  const dialogRef = React.useRef<HTMLDivElement | null>(null);
  const closeRef = React.useRef<HTMLButtonElement | null>(null);
  const open = Boolean(attachment);

  useModalFocus(open, dialogRef, closeRef, onClose);

  React.useEffect(() => {
    setZoom(100);
    setErrorText('');
    setTextContent(null);
    if (!attachment) {
      setBlobUrl(null);
      return undefined;
    }

    const mime = String(attachment.mimeType ?? '').toLowerCase().split(';')[0].trim();
    const isImage = mime.startsWith('image/');
    const url = `/mail/v1/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachment.id)}/download?inline=1`;
    const controller = new AbortController();
    let createdObjectUrl: string | null = null;
    let cancelled = false;

    setLoading(true);
    setBlobUrl(null);

    void (async () => {
      try {
        const res = await fetch(url, { credentials: 'same-origin', signal: controller.signal });
        if (!res.ok) {
          if (!cancelled) setErrorText('暂无法预览该附件，请尝试直接下载或前往企业邮箱查看。');
          return;
        }
        if (isImage) {
          const blob = await res.blob();
          if (cancelled) return;
          createdObjectUrl = URL.createObjectURL(blob);
          setBlobUrl(createdObjectUrl);
        } else {
          const txt = await res.text();
          if (cancelled) return;
          setTextContent(txt);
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
      if (createdObjectUrl) {
        URL.revokeObjectURL(createdObjectUrl);
      }
    };
  }, [attachment, messageId]);

  if (!attachment) return null;

  const mime = String(attachment.mimeType ?? '').toLowerCase().split(';')[0].trim();
  const isImage = mime.startsWith('image/');
  const sizeLabel = formatPreviewByteSize(attachment.byteSize);
  const downloadHref = `/mail/v1/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachment.id)}/download`;

  return (
    <div
      className="fmail-modal-backdrop fmail-lightbox-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`附件预览：${attachment.fileName}`}
      data-testid="fmail-attachment-lightbox"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="fmail-modal fmail-lightbox-modal" ref={dialogRef} tabIndex={-1}>
        <div className="fmail-drafts-head">
          <div className="fmail-lightbox-title-group">
            <h3 className="fmail-title fmail-title-brand fmail-lightbox-title" title={attachment.fileName}>
              <IconPaperclip size={15} />
              <span>{attachment.fileName}</span>
            </h3>
            <span className="fmail-attachment-meta">{[mime || '未知类型', sizeLabel].filter(Boolean).join(' · ')}</span>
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
            <a className="fmail-btn fmail-btn-compact" href={downloadHref} download={attachment.fileName}>
              <IconDownload size={13} />
              <span>下载</span>
            </a>
            <button ref={closeRef} type="button" className="fmail-btn fmail-btn-compact" onClick={onClose}>
              关闭
            </button>
          </div>
        </div>
        <div className="fmail-lightbox-body">
          {loading ? (
            <div className="fmail-empty" role="status">正在安全加载预览…</div>
          ) : errorText ? (
            <div className="fmail-danger-note" role="alert">{errorText}</div>
          ) : isImage && blobUrl ? (
            <img
              className="fmail-lightbox-img"
              data-zoom={zoom}
              src={blobUrl}
              alt={attachment.fileName}
              style={{ width: `${zoom}%` }}
            />
          ) : textContent !== null ? (
            <pre className="fmail-lightbox-text">{textContent}</pre>
          ) : null}
        </div>
      </div>
    </div>
  );
}
