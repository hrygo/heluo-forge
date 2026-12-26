import type { MailListItem } from './types.ts';

export interface MailListProps {
  items: MailListItem[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  loading: boolean;
}

function formatShortTime(iso: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

export function MailList({ items, selectedId, onSelect, loading }: MailListProps) {
  if (loading && items.length === 0) {
    return (
      <div className="fmail-list-scroll" aria-busy="true">
        <div className="fmail-empty">
          <div className="fmail-skeleton-line" />
        </div>
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <div className="fmail-list-scroll">
        <div className="fmail-empty">当前文件夹暂无邮件</div>
      </div>
    );
  }

  return (
    <div className="fmail-list-scroll" role="listbox" aria-label="邮件列表">
      {items.map((item) => {
        const selected = item.id === selectedId;
        const sender = item.from.name || item.from.email || '未知发件人';
        return (
          <button
            key={item.id}
            type="button"
            className="fmail-list-row"
            role="option"
            aria-selected={selected}
            data-selected={selected ? 'true' : 'false'}
            data-unread={item.isRead ? 'false' : 'true'}
            data-mail-row-id={item.id}
            onClick={() => onSelect(item.id)}
          >
            <div className="fmail-list-row-head">
              <span>{sender}</span>
              <span>{formatShortTime(item.receivedAt)}</span>
            </div>
            <div className="fmail-list-subject">{item.subject || '（无主题）'}</div>
            <div className="fmail-list-row-head">
              <span className="fmail-list-snippet">{item.snippet || ' '}</span>
              {item.spamState === 'spam' ? <span className="fmail-badge">垃圾邮件</span> : null}
              {item.spamState === 'unknown' ? <span className="fmail-badge">未判级</span> : null}
            </div>
          </button>
        );
      })}
    </div>
  );
}
