import { IconBookRules, IconCheckCircle, IconMail } from './icons.tsx';
import type { MailSharedStore } from './types.ts';

export const MAIL_USER_TEXT_RULE_ID = 'forge-mail-ref';

const MAIL_USER_TEXT_MENTION_RE = /@\[([^\]\n]{1,160})\]\((forge-mail:(msg|todo|knowledge):([A-Za-z0-9._:@/-]{1,200}))\)/gu;
const MAIL_USER_TEXT_CLOSE_TAG = '[/forge-mail]';

export interface MailUserTextMatch {
  id: typeof MAIL_USER_TEXT_RULE_ID;
  start: number;
  end: number;
  data: {
    ref: string;
    kind: 'msg' | 'todo' | 'knowledge';
    targetId: string;
    label: string;
  };
}

/**
 * `uiConversation.userText` rule folding serialized mail references back into
 * compact clickable chips in sent user bubbles while keeping the serialized
 * redacted body visible to the model.
 */
export const mailReferenceUserTextRule = {
  id: MAIL_USER_TEXT_RULE_ID,
  order: 15,
  match(text: string, from: number): MailUserTextMatch | undefined {
    if (typeof text !== 'string' || text.length === 0) return undefined;
    MAIL_USER_TEXT_MENTION_RE.lastIndex = Math.max(0, from);
    const match = MAIL_USER_TEXT_MENTION_RE.exec(text);
    if (!match) return undefined;
    const start = match.index;
    const mentionEnd = start + match[0].length;
    let end = mentionEnd;
    if (text.startsWith('\n', mentionEnd)) {
      const afterNewline = text.slice(mentionEnd + 1);
      const startsMailBlock = afterNewline.startsWith('[引用邮件]')
        || afterNewline.startsWith('[引用邮件待办]')
        || afterNewline.startsWith('[引用已确认邮件知识]');
      if (startsMailBlock) {
        const closeAt = text.indexOf(MAIL_USER_TEXT_CLOSE_TAG, mentionEnd + 1);
        const nextMention = text.indexOf('@[', mentionEnd + 1);
        if (closeAt >= 0 && (nextMention < 0 || nextMention > closeAt)) {
          end = closeAt + MAIL_USER_TEXT_CLOSE_TAG.length;
        }
      }
    }
    return {
      id: MAIL_USER_TEXT_RULE_ID,
      start,
      end,
      data: {
        ref: match[2],
        kind: match[3] as 'msg' | 'todo' | 'knowledge',
        targetId: match[4],
        label: match[1].trim() || '小原邮件引用',
      },
    };
  },
};

export interface MailUserTextReferenceProps {
  store: MailSharedStore;
  sessionId?: string | null;
  node?: {
    data?: {
      ref?: string;
      kind?: 'msg' | 'todo' | 'knowledge';
      targetId?: string;
      label?: string;
    };
  };
  raw?: string;
  interactive?: boolean;
}

/**
 * `conversation.user.text.node` renderer for folded mail/todo/knowledge chips.
 */
export function MailUserTextReference({
  store,
  sessionId = null,
  node,
  raw,
  interactive = true,
}: MailUserTextReferenceProps) {
  const data = node?.data;
  const label = data?.label || raw || '小原邮件引用';
  const kind = data?.kind ?? 'msg';
  const targetId = data?.targetId ?? '';
  const RefIcon = kind === 'todo' ? IconCheckCircle : kind === 'knowledge' ? IconBookRules : IconMail;

  if (!interactive || !targetId) {
    return (
      <span className="fmail-user-ref-chip" title={label}>
        <RefIcon size={13} />
        <span className="fmail-user-ref-chip-label">{label}</span>
      </span>
    );
  }

  const handleOpen = () => {
    if (kind === 'msg') {
      store.setLinkedContext?.({
        messageId: targetId,
        subject: label,
      }, sessionId);
      store.openRightPane?.({ mode: 'read', messageId: targetId }, sessionId);
      return;
    }
    store.requestNavigation?.(
      kind === 'todo'
        ? { view: 'todos', todoId: targetId }
        : { view: 'knowledge', cardId: targetId },
    );
    store.openMailPanel?.();
  };

  return (
    <button
      type="button"
      className="fmail-user-ref-chip"
      data-interactive="true"
      title={`查看：${label}`}
      onClick={handleOpen}
    >
      <RefIcon size={13} />
      <span className="fmail-user-ref-chip-label">{label}</span>
    </button>
  );
}
