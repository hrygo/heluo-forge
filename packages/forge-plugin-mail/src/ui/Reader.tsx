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
      <div className="fmail-reader-body">
        <div className="fmail-empty">正在加载邮件正文…</div>
      </div>
    );
  }

  if (!message) {
    return (
      <div className="fmail-reader-body">
        <div className="fmail-empty">选择一封邮件查看内容</div>
      </div>
    );
  }

  const isSpam = message.spamState === 'spam';
  const isUnknown = message.spamState === 'unknown';
  const receivedLabel = Number.isNaN(Date.parse(message.receivedAt))
    ? ''
    : new Date(message.receivedAt).toLocaleString('zh-CN');

  return (
    <>
      <div className="fmail-reader-head">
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
        <h2 className="fmail-title">{message.subject || '（无主题）'}</h2>
        <div className="fmail-list-row-head">
          <span>
            发件人：{message.from.name ? `${message.from.name} <${message.from.email}>` : message.from.email}
          </span>
          <span>{receivedLabel}</span>
        </div>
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
