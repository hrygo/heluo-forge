import * as React from 'react';
import {
  classifyAttachmentPreview,
  inferAttachmentMime,
  INLINE_PREVIEW_MIMES,
  MAX_TEXT_PREVIEW_BYTES,
} from '../domain/attachment-preview.mjs';
import { IconDownload, IconExternalLink, IconFolder, IconPaperclip } from './icons.tsx';
import { useAnimatedPresence } from './use-animated-presence.ts';
import { useModalFocus } from './use-modal-focus.ts';
import type { MailAttachmentCacheState, MailAttachmentMeta, MailSharedStore } from './types.ts';

export const PREVIEWABLE_ATTACHMENT_MIMES = INLINE_PREVIEW_MIMES;

function inferPreviewMime(att: MailAttachmentMeta): string {
  return inferAttachmentMime(att.fileName, att.mimeType);
}

export function isPreviewableAttachment(att: MailAttachmentMeta): boolean {
  return classifyAttachmentPreview(att).previewable;
}

export function formatDownloadErrorMessage(status: number, code?: string): string {
  if (code === 'SESSION_EXPIRED' || status === 401) {
    return '邮箱会话已过期，请重新登录后再操作。';
  }
  if (code === 'INVALID_INPUT' || status === 400) {
    return '附件受安全策略限制或超出 2 GB 上限，无法处理。';
  }
  if (code === 'NOT_FOUND' || status === 404) {
    return '未找到该附件或邮件已变更，请刷新后重试。';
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
  | { ok: false; reason: 'dangerous-confirm'; message: string }
  | { ok: false; reason?: string; message: string }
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
    return { ok: false, reason: 'dangerous-confirm', message: '此文件为可执行程序或脚本，请确认来源可信后再打开。' };
  }
  return { ok: false, message: formatDownloadErrorMessage(res.status, res.code) };
}

export async function prepareAttachmentDownload({
  store,
  messageId,
  attachmentId,
}: {
  store?: MailSharedStore;
  messageId: string;
  attachmentId: string;
}): Promise<{ ok: true; cache: MailAttachmentCacheState | null } | { ok: false; message: string }> {
  const path = `/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}/prepare`;
  if (store?.apiFetch) {
    const res = await store.apiFetch<{ attachment?: MailAttachmentMeta }>(path, {
      method: 'POST',
      body: JSON.stringify({ wait: false }),
    });
    if (!res.ok) return { ok: false, message: formatDownloadErrorMessage(res.status, res.code) };
    return { ok: true, cache: res.data?.attachment?.cache ?? null };
  }
  try {
    const raw = await fetch(`/mail/v1${path}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', 'x-heluo-mail': '1' },
      body: JSON.stringify({ wait: false }),
    });
    if (!raw.ok) return { ok: false, message: formatDownloadErrorMessage(raw.status) };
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
  store?: MailSharedStore;
  messageId: string;
  attachment: MailAttachmentMeta | null;
  supportsNativeFileActions?: boolean;
  onNotify?: (message: string) => void;
  onClose: () => void;
}

/**
 * On-demand safe attachment preview modal backed strictly by the Host local
 * attachment cache (raster images & PDF up to 100 MB, UTF-8 / GB18030 text up
 * to 2 MB). Fetches bytes ONLY on explicit user click using `?inline=1`, creates
 * a Blob URL, and strictly revokes it on close/unmount or attachment change.
 */
export function AttachmentLightbox({
  store,
  messageId,
  attachment,
  supportsNativeFileActions = false,
  onNotify,
  onClose,
}: AttachmentLightboxProps) {
  const [zoom, setZoom] = React.useState(100);
  const [loading, setLoading] = React.useState(false);
  const [downloading, setDownloading] = React.useState(false);
  const [confirmDangerOpen, setConfirmDangerOpen] = React.useState(false);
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
    setConfirmDangerOpen(false);
    if (activeObjectUrlRef.current) {
      URL.revokeObjectURL(activeObjectUrlRef.current);
      activeObjectUrlRef.current = null;
    }

    const previewInfo = classifyAttachmentPreview(attachment);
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
              setErrorText('该附件受安全策略限制或超出大小上限，暂无法预览。');
            } else {
              setErrorText('暂无法预览该附件，请尝试保存到本机查看。');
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

  const nativeAvailable = supportsNativeFileActions || displayAttachment.cache?.nativeActionsAvailable === true;

  const handleDownload = async () => {
    if (downloading || exceedsDownloadLimit || !attachment) return;
    setDownloading(true);
    try {
      if (nativeAvailable) {
        const outcome = await performAttachmentAction({
          store,
          messageId: displayMessageId,
          attachmentId: attachment.id,
          action: 'save-as',
        });
        if (!outcome.ok) setErrorText(outcome.message);
        else if (!outcome.cancelled) onNotify?.('附件已保存到本机');
        return;
      }
      const outcome = await downloadAttachmentSafely({ messageId: displayMessageId, attachment });
      if (!outcome.ok) {
        setErrorText(outcome.message);
      }
    } finally {
      setDownloading(false);
    }
  };

  const handleOpenSystem = async (confirmed = false) => {
    if (downloading || !attachment) return;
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
        if (outcome.reason === 'dangerous-confirm') setConfirmDangerOpen(true);
        else setErrorText(outcome.message);
      } else {
        setConfirmDangerOpen(false);
      }
    } finally {
      setDownloading(false);
    }
  };

  const handleReveal = async () => {
    if (downloading || !attachment) return;
    setDownloading(true);
    try {
      const outcome = await performAttachmentAction({
        store,
        messageId: displayMessageId,
        attachmentId: attachment.id,
        action: 'reveal',
      });
      if (!outcome.ok) setErrorText(outcome.message);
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
            {nativeAvailable ? (
              <>
                <button
                  type="button"
                  className="fmail-btn fmail-btn-compact"
                  disabled={downloading || exceedsDownloadLimit || !attachment}
                  onClick={() => void handleOpenSystem(false)}
                >
                  <IconExternalLink size={13} />
                  <span>打开</span>
                </button>
                <button
                  type="button"
                  className="fmail-btn fmail-btn-compact"
                  disabled={downloading || exceedsDownloadLimit || !attachment}
                  onClick={() => void handleReveal()}
                >
                  <IconFolder size={13} />
                  <span>在文件夹中显示</span>
                </button>
              </>
            ) : null}
            <button
              type="button"
              className="fmail-btn fmail-btn-compact"
              disabled={downloading || exceedsDownloadLimit || !attachment}
              title={exceedsDownloadLimit ? '超过 2 GB 暂不支持下载' : undefined}
              onClick={() => void handleDownload()}
            >
              <IconDownload size={13} />
              <span>{downloading ? '处理中…' : (nativeAvailable ? '另存为' : '下载')}</span>
            </button>
            <button ref={closeRef} type="button" className="fmail-btn fmail-btn-compact" onClick={onClose}>
              关闭
            </button>
          </div>
        </div>
        {confirmDangerOpen ? (
          <div className="fmail-attachment-danger-confirm" role="alert">
            <span>此附件为可执行程序或脚本文件，打开后可能运行代码。请确认来源可信后再继续。</span>
            <div className="fmail-settings-actions">
              <button type="button" className="fmail-btn fmail-btn-compact" data-variant="danger" disabled={downloading} onClick={() => void handleOpenSystem(true)}>
                确认打开
              </button>
              <button type="button" className="fmail-btn fmail-btn-compact" disabled={downloading} onClick={() => setConfirmDangerOpen(false)}>
                取消
              </button>
            </div>
          </div>
        ) : null}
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
