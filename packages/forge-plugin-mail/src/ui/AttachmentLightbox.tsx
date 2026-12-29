import * as React from 'react';
import { IconDownload, IconPaperclip } from './icons.tsx';
import { useModalFocus } from './use-modal-focus.ts';
import type { MailAttachmentMeta } from './types.ts';

export const PREVIEWABLE_ATTACHMENT_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/bmp',
  'application/pdf',
  'text/plain',
  'text/csv',
  'application/json',
  'text/markdown',
]);

function inferPreviewMime(att: MailAttachmentMeta): string {
  const raw = String(att.mimeType ?? '').toLowerCase().split(';')[0].trim();
  if (raw && raw !== 'application/octet-stream') return raw;
  const name = String(att.fileName ?? '').toLowerCase();
  if (name.endsWith('.pdf')) return 'application/pdf';
  if (name.endsWith('.png')) return 'image/png';
  if (name.endsWith('.jpg') || name.endsWith('.jpeg')) return 'image/jpeg';
  if (name.endsWith('.webp')) return 'image/webp';
  if (name.endsWith('.gif')) return 'image/gif';
  if (name.endsWith('.bmp')) return 'image/bmp';
  if (name.endsWith('.csv')) return 'text/csv';
  if (name.endsWith('.json')) return 'application/json';
  if (name.endsWith('.md')) return 'text/markdown';
  if (name.endsWith('.txt') || name.endsWith('.log')) return 'text/plain';
  return raw || 'application/octet-stream';
}

export function isPreviewableAttachment(att: MailAttachmentMeta): boolean {
  return PREVIEWABLE_ATTACHMENT_MIMES.has(inferPreviewMime(att));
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
 * UTF-8 / GB18030 text-like attachments (`txt`, `csv`, `json`, `md`, `log`).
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

  const resolvedMime = attachment ? inferPreviewMime(attachment) : '';
  const isImage = resolvedMime.startsWith('image/');
  const isPdf = resolvedMime === 'application/pdf';

  React.useEffect(() => {
    setZoom(100);
    setErrorText('');
    setTextContent(null);
    if (!attachment) {
      setBlobUrl(null);
      return undefined;
    }

    const mime = inferPreviewMime(attachment);
    const kindImage = mime.startsWith('image/');
    const kindPdf = mime === 'application/pdf';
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
          if (!cancelled) setErrorText('暂无法预览该附件，请尝试直接下载查看。');
          return;
        }
        if (kindImage || kindPdf) {
          const rawBlob = await res.blob();
          if (cancelled) return;
          const typedBlob = kindPdf && rawBlob.type !== 'application/pdf'
            ? new Blob([rawBlob], { type: 'application/pdf' })
            : rawBlob;
          createdObjectUrl = URL.createObjectURL(typedBlob);
          setBlobUrl(createdObjectUrl);
        } else {
          const buf = typeof res.arrayBuffer === 'function'
            ? await res.arrayBuffer()
            : null;
          if (cancelled) return;
          if (buf) {
            setTextContent(decodeTextWithFallback(buf));
          } else {
            const txt = await res.text();
            if (!cancelled) setTextContent(txt);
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
      if (createdObjectUrl) {
        URL.revokeObjectURL(createdObjectUrl);
      }
    };
  }, [attachment, messageId]);

  if (!attachment) return null;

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
            <span className="fmail-attachment-meta">{[resolvedMime || '未知类型', sizeLabel].filter(Boolean).join(' · ')}</span>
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
              alt={attachment.fileName}
              style={{ width: `${zoom}%` }}
            />
          ) : isPdf && blobUrl ? (
            <iframe
              className="fmail-lightbox-pdf"
              title={attachment.fileName}
              src={blobUrl}
            />
          ) : textContent !== null ? (
            <pre className="fmail-lightbox-text">{textContent}</pre>
          ) : null}
        </div>
      </div>
    </div>
  );
}
