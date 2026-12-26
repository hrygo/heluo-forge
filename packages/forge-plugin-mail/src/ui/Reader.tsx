import type { MailDetail } from './types.ts';

export interface ReaderProps {
  message: MailDetail | null;
  loading: boolean;
  onBack: () => void;
  onReply: (kind: 'reply' | 'reply_all' | 'forward', message: MailDetail) => void;
}

export function Reader({ message, loading, onBack, onReply }: ReaderProps) {
  if (loading && !message) {
    return (
      <div className="fmail-reader-body" aria-busy="true" aria-label="正在加载邮件正文">
        <div className="fmail-reader-skeleton">
          <div className="fmail-skeleton-line fmail-skeleton-md" />
          <div className="fmail-skeleton-line fmail-skeleton-sm" />
          <div className="fmail-skeleton-line" />
          <div className="fmail-skeleton-line fmail-skeleton-snippet" />
          <div className="fmail-skeleton-line fmail-skeleton-subject" />
        </div>
      </div>
    );
  }

  if (!message) {
    return (
      <div className="fmail-reader-body">
        <div className="fmail-empty fmail-empty-reader">
          <svg
            className="fmail-empty-icon"
            width="28"
            height="28"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <rect x="2" y="3.25" width="12" height="9.5" rx="1.5" />
            <path d="M2.5 4.25 8 8.5l5.5-4.25" />
          </svg>
          <span>选择一封邮件查看内容</span>
          <p className="fmail-shortcut-hint">j / k 切换邮件 · c 写新邮件</p>
        </div>
      </div>
    );
  }

  const isSpam = message.spamState === 'spam';
  const isUnknown = message.spamState === 'unknown';
  const receivedLabel = Number.isNaN(Date.parse(message.receivedAt))
    ? ''
    : new Date(message.receivedAt).toLocaleString('zh-CN');
  const toList = Array.isArray(message.to) ? message.to.filter(Boolean) : [];
  const ccList = Array.isArray(message.cc) ? message.cc.filter(Boolean) : [];

  return (
    <>
      <div className="fmail-reader-head">
        {loading ? <div className="fmail-reader-loading-bar" aria-hidden="true" /> : null}
        <div className="fmail-reader-actions">
          <button type="button" className="fmail-btn fmail-back-btn" onClick={onBack}>
            返回列表
          </button>
          <button
            type="button"
            className="fmail-btn"
            disabled={isSpam}
            onClick={() => onReply('reply', message)}
          >
            回复
          </button>
          <button
            type="button"
            className="fmail-btn"
            disabled={isSpam}
            onClick={() => onReply('reply_all', message)}
          >
            全部回复
          </button>
          <button
            type="button"
            className="fmail-btn"
            disabled={isSpam}
            onClick={() => onReply('forward', message)}
          >
            转发
          </button>
        </div>
        <h2 className="fmail-reader-subject">{message.subject || '（无主题）'}</h2>
        <div className="fmail-reader-meta">
          <span className="fmail-reader-sender">
            发件人：{message.from.name ? `${message.from.name} <${message.from.email}>` : message.from.email}
          </span>
          <span className="fmail-list-time">{receivedLabel}</span>
        </div>
        {toList.length > 0 || ccList.length > 0 ? (
          <div className="fmail-reader-recipients">
            {toList.length > 0 ? <span>收件人：{toList.join('、')}</span> : null}
            {ccList.length > 0 ? <span>抄送：{ccList.join('、')}</span> : null}
          </div>
        ) : null}
        {isSpam ? (
          <div className="fmail-danger-note">此邮件位于垃圾邮件夹，已禁用回复与转发。</div>
        ) : null}
        {isUnknown ? (
          <div className="fmail-banner">此邮件尚未完成垃圾邮件判级，请谨慎确认发件人后再回复或转发。</div>
        ) : null}
      </div>

      <div className="fmail-reader-body">
        {message.bodyView.kind === 'html' ? (
          <>
            <p className="fmail-security-note">
              为保护邮箱安全，邮件中的外部链接和图片已禁用，仅显示安全文本与表格内容。
            </p>
            <iframe
              className="fmail-reader-iframe"
              title={message.subject || '邮件正文'}
              sandbox=""
              srcDoc={message.bodyView.sanitizedHtml}
              referrerPolicy="no-referrer"
            />
          </>
        ) : (
          <pre className="fmail-reader-text">{message.bodyView.text}</pre>
        )}
      </div>
    </>
  );
}
