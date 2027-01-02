import type { MailEmbeddedChatState, MailReferenceInsert } from './types.ts';

export interface EmbeddedStarterPrompt {
  id: string;
  label: string;
  desc: string;
  prompt: string;
}

export const EMBEDDED_STARTER_PROMPTS: EmbeddedStarterPrompt[] = [
  { id: 'summary', label: '总结要点', desc: '提炼核心结论与时间节点', prompt: '请提炼当前邮件的核心结论与关键时间节点，并列出需要我确认的事项。' },
  { id: 'reply', label: '起草回复', desc: '生成简洁回复草稿不自动发送', prompt: '请基于当前邮件帮我拟一封简洁得体的回复草稿（仅草稿，不自动发送）。' },
  { id: 'todos', label: '提取待办', desc: '列出行动项、责任人与期限', prompt: '请识别当前邮件中需要跟进的行动项，列出负责人、截止时间与建议优先级。' },
];

export interface EmbeddedStarterDraftSpec {
  prompt: string;
  shortPrompt?: string;
  reference?: MailReferenceInsert;
}

/**
 * Shared wire-format builder for embedded mail starter prompts so
 * `MailEmbeddedChatPane` and `MailInputDock` produce identical drafts.
 */
export function buildEmbeddedStarterDraft(
  embedded: Pick<MailEmbeddedChatState, 'linkedMessageId' | 'linkedSubject'> | null | undefined,
  promptText: string,
): EmbeddedStarterDraftSpec {
  if (!embedded?.linkedMessageId) {
    return { prompt: promptText };
  }
  const wireTitle = String(embedded.linkedSubject || '（无主题）')
    .replace(/[\r\n]+/gu, ' ')
    .replace(/\[/gu, '(')
    .replace(/\]/gu, ')')
    .trim()
    .slice(0, 120) || '（无主题）';
  const mailRef = `forge-mail:msg:${embedded.linkedMessageId}`;
  return {
    prompt: `@[${wireTitle}](${mailRef}) ${promptText}`,
    shortPrompt: promptText,
    reference: {
      source: 'forge-mail',
      ref: mailRef,
      label: wireTitle,
      appearance: 'file',
      clipboardText: `邮件：${wireTitle}`,
    },
  };
}
