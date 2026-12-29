import {
  IconBriefing,
  IconCard,
  IconCheckCircle,
  IconMail,
  IconSearch,
  IconSunFocus,
} from './icons.tsx';
import { MailAuthOnboardingCard, type MailAuthOnboardingMeta } from './MailAuthOnboardingCard.tsx';
import { formatPriorityLabel } from './priority-labels.ts';
import type { MailSharedStore } from './types.ts';

export const MAIL_AUTH_TURN_KEY = 'forge-mail-auth';

const CARD_KIND_LABEL: Record<string, string> = {
  summary: '摘要',
  decision: '决策',
  fact: '事实',
  process: '流程',
  contact_note: '联系人备注',
};

const TODO_PRIORITY_LABEL: Record<string, string> = {
  high: '高优',
  normal: '普通',
  low: '低优',
};

const RECALL_STATUS_LABEL: Record<string, string> = {
  recalled: '已撤回',
  recall_unverified: '撤回待核验',
  failed: '撤回失败',
  pending_approval: '撤回待确认',
  submitting: '撤回中',
  cancelled: '已取消撤回',
};
export const MAIL_AUTH_CODES = new Set([
  'MAIL_NOT_LOGGED_IN',
  'SESSION_EXPIRED',
  'MAIL_ACCOUNT_MISMATCH',
  'MAIL_AUTHORIZING',
  'MAIL_UNAVAILABLE',
]);

function eventDataOf(event: unknown): Record<string, unknown> {
  if (!event || typeof event !== 'object') return {};
  const data = (event as { data?: unknown }).data;
  return data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
}

export function mailAuthMetaOf(meta: unknown): MailAuthOnboardingMeta | null {
  if (!meta || typeof meta !== 'object') return null;
  const obj = meta as Record<string, unknown>;
  if (obj.kind !== 'mail-auth-required') return null;
  const code = typeof obj.code === 'string' ? obj.code : '';
  if (code && !MAIL_AUTH_CODES.has(code)) return null;
  return {
    kind: 'mail-auth-required',
    code: code || 'MAIL_NOT_LOGGED_IN',
    reason: typeof obj.reason === 'string' ? obj.reason : 'initial',
    email: typeof obj.email === 'string' ? obj.email : null,
    webmailHost: typeof obj.webmailHost === 'string' ? obj.webmailHost : '',
    canStartAuth: obj.canStartAuth === true,
    message: typeof obj.message === 'string' ? obj.message : '',
  };
}

function applyAuthTurnEvent(
  state: { turn: number; auth: MailAuthOnboardingMeta | null },
  event: unknown,
): { turn: number; auth: MailAuthOnboardingMeta | null } {
  const auth = mailAuthMetaOf(eventDataOf(event).meta);
  return auth === null ? state : { turn: state.turn, auth };
}

/**
 * Host `uiConversation.events` node aggregating `mail-auth-required` tool results
 * into `turn.data` so the login onboarding card appears cleanly once below the reply.
 */
export const mailAuthTurnDefinition = {
  kind: MAIL_AUTH_TURN_KEY,
  match(event: { type?: string; data?: { turn?: unknown } }) {
    const data = eventDataOf(event);
    if (event?.type !== 'tool/result') return null;
    if (typeof data.turn !== 'number' || !Number.isFinite(data.turn)) return null;
    return { id: String(data.turn), role: 'start' as const };
  },
  start(_context: unknown, match: { event: unknown }) {
    return applyAuthTurnEvent({ turn: Number(eventDataOf(match.event).turn), auth: null }, match.event);
  },
  update(context: { state?: { turn: number; auth: MailAuthOnboardingMeta | null } }, match: { event: unknown }) {
    return applyAuthTurnEvent(
      context.state ?? { turn: Number(eventDataOf(match.event).turn), auth: null },
      match.event,
    );
  },
  buildLocationData(
    context: { state?: { turn: number; auth: MailAuthOnboardingMeta | null } },
    scope: string,
    previous: { kind?: string; turn?: number; key?: string; value?: { auth?: MailAuthOnboardingMeta | null } } | null,
  ) {
    if (scope !== 'turn' || !context.state?.auth) return null;
    const value = { auth: context.state.auth };
    if (previous?.kind === 'turn' && previous.turn === context.state.turn
      && previous.key === MAIL_AUTH_TURN_KEY && previous.value?.auth === value.auth) {
      return previous;
    }
    return { kind: 'turn', turn: context.state.turn, key: MAIL_AUTH_TURN_KEY, value };
  },
};

export interface MailAuthTurnCardProps {
  store: MailSharedStore;
  turn?: { data?: { get?: (key: string) => unknown } };
}

export function MailAuthTurnCard({ store, turn }: MailAuthTurnCardProps) {
  const value = turn?.data && typeof turn.data.get === 'function' ? turn.data.get(MAIL_AUTH_TURN_KEY) : null;
  const auth = mailAuthMetaOf((value as { auth?: unknown } | null)?.auth);
  if (!auth) return null;
  return <MailAuthOnboardingCard store={store} meta={auth} showActionButton />;
}

function metaFromBlock(block: { meta?: unknown; content?: Array<{ type?: string; text?: string }> } | null | undefined): Record<string, unknown> | null {
  if (block?.meta && typeof block.meta === 'object') return block.meta as Record<string, unknown>;
  if (Array.isArray(block?.content)) {
    for (const part of block.content) {
      if (part?.type === 'text' && typeof part.text === 'string') {
        try {
          const parsed = JSON.parse(part.text);
          if (parsed && typeof parsed === 'object') return parsed as Record<string, unknown>;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

export interface MailToolViewCardProps {
  store: MailSharedStore;
  block?: { meta?: unknown; content?: Array<{ type?: string; text?: string }> };
  phase?: string;
  showLoginButton?: boolean;
}

export function MailToolViewCard({ store, block, phase = 'result', showLoginButton = true }: MailToolViewCardProps) {
  if (phase !== 'result') {
    return (
      <div className="fmail-chat-card">
        <p className="fmail-chat-card-meta">正在查询小原邮件…</p>
      </div>
    );
  }
  const meta = metaFromBlock(block);
  if (!meta) return null;

  const authMeta = mailAuthMetaOf(meta);
  if (authMeta) {
    return <MailAuthOnboardingCard store={store} meta={authMeta} showActionButton={showLoginButton} />;
  }

  const navigateMail = (item: { id?: string; messageId?: string; folderId?: string; messageFolderId?: string }) => {
    store.requestNavigation?.({
      view: 'mail',
      messageId: item.messageId ?? item.id,
      folderId: item.messageFolderId ?? item.folderId,
    });
    store.openMailPanel?.();
  };

  if (meta.kind === 'mail-error') {
    return (
      <div className="fmail-chat-card">
        <h4 className="fmail-chat-card-title fmail-wb-card-title-row"><IconMail size={14} /><span>小原邮件</span></h4>
        <p className="fmail-chat-card-note">{String(meta.message ?? '请求未完成')}</p>
      </div>
    );
  }

  if (meta.kind === 'mail-status') {
    return (
      <div className="fmail-chat-card">
        <div className="fmail-chat-card-head">
          <h4 className="fmail-chat-card-title fmail-wb-card-title-row"><IconMail size={14} /><span>小原邮件状态</span></h4>
          <span className="fmail-auth-pill">已连接</span>
        </div>
        <div className="fmail-chat-card-stats">
          <span>{String(meta.email ?? '')}</span>
          <span>未读 {Number(meta.unreadClean ?? 0)}</span>
          <span>草稿 {Number(meta.activeDrafts ?? 0)}</span>
          <span>待发 {Number(meta.pendingSends ?? 0)}</span>
          {Number(meta.outstandingCommitments ?? 0) > 0 ? (
            <button
              type="button"
              className="fmail-chat-pill-btn"
              onClick={() => {
                store.requestNavigation?.({ view: 'today', todaySubTab: 'waiting' });
                store.openMailPanel?.();
              }}
            >
              等待回执 {Number(meta.outstandingCommitments)}
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  if (meta.kind === 'mail-today' || meta.kind === 'mail-search') {
    const items = Array.isArray(meta.items) ? meta.items as Array<Record<string, unknown>> : [];
    const title = meta.kind === 'mail-today' ? '今日聚焦邮件' : `邮件检索（${String(meta.q ?? '全部')}）`;
    const outstandingCount = Number((meta.counts as Record<string, unknown> | undefined)?.outstandingCommitments ?? 0);
    return (
      <div className="fmail-chat-card">
        <div className="fmail-chat-card-head">
          <h4 className="fmail-chat-card-title fmail-wb-card-title-row">
            {meta.kind === 'mail-today' ? <IconSunFocus size={14} /> : <IconSearch size={14} />}
            <span>{title}</span>
          </h4>
          <div className="fmail-chat-card-actions">
            {meta.kind === 'mail-today' && outstandingCount > 0 ? (
              <button
                type="button"
                className="fmail-chat-pill-btn"
                onClick={() => {
                  store.requestNavigation?.({ view: 'today', todaySubTab: 'waiting' });
                  store.openMailPanel?.();
                }}
              >
                等待回执 {outstandingCount}
              </button>
            ) : null}
            <button
              type="button"
              className="fmail-chat-btn"
              onClick={() => {
                store.requestNavigation?.({ view: meta.kind === 'mail-today' ? 'today' : 'mail' });
                store.openMailPanel?.();
              }}
            >
              打开工作台
            </button>
          </div>
        </div>
        {meta.headline ? <p className="fmail-chat-card-meta">{String(meta.headline)}</p> : null}
        {items.length > 0 ? (
          <ul className="fmail-chat-list" role="list">
            {items.map((item, idx) => (
              <li key={String(item.id ?? idx)} className="fmail-chat-row-item">
                <button
                  type="button"
                  className="fmail-chat-row-btn"
                  onClick={() => navigateMail(item as { id?: string; folderId?: string })}
                >
                  <span className="fmail-chat-row-title">
                    {String(item.subject ?? '（无主题）')}
                    {item.replied === true ? ' · 已回复' : ''}
                  </span>
                  <span>{formatPriorityLabel(typeof item.priority === 'string' ? item.priority : undefined)}</span>
                </button>
                {item.id ? (
                  <button
                    type="button"
                    className="fmail-chat-btn"
                    onClick={() => {
                      store.requestNavigation?.({ view: 'mail', composeReplyMessageId: String(item.id) });
                      store.openMailPanel?.();
                    }}
                  >
                    起草回复
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="fmail-chat-card-meta">暂无匹配邮件</p>
        )}
      </div>
    );
  }

  if (meta.kind === 'mail-briefing') {
    const topActions = Array.isArray(meta.topActions) ? meta.topActions as Array<Record<string, unknown>> : [];
    return (
      <div className="fmail-chat-card">
        <div className="fmail-chat-card-head">
          <h4 className="fmail-chat-card-title fmail-wb-card-title-row"><IconBriefing size={14} /><span>邮件晨报摘要</span></h4>
          <div className="fmail-chat-card-actions">
            <span className="fmail-auth-pill">本地即时汇总</span>
            <button
              type="button"
              className="fmail-chat-btn"
              onClick={() => {
                store.requestNavigation?.({ view: 'today', openBriefing: true });
                store.openMailPanel?.();
              }}
            >
              打开晨报抽屉
            </button>
          </div>
        </div>
        <p className="fmail-chat-card-meta">{String(meta.headline ?? '')}</p>
        {topActions.length > 0 ? (
          <ul className="fmail-chat-list" role="list">
            {topActions.map((act, idx) => (
              <li key={String(act.messageId ?? idx)}>
                <button
                  type="button"
                  className="fmail-chat-row-btn"
                  onClick={() => navigateMail(act as { messageId?: string; folderId?: string })}
                >
                  <span className="fmail-chat-row-title">{String(act.title ?? '')}</span>
                  <span>{act.hasConflict ? '期限冲突' : String(act.deadline ?? (act.level ? formatPriorityLabel(String(act.level)) : ''))}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    );
  }

  if (meta.kind === 'mail-todos') {
    const items = Array.isArray(meta.items) ? meta.items as Array<Record<string, unknown>> : [];
    return (
      <div className="fmail-chat-card">
        <div className="fmail-chat-card-head">
          <h4 className="fmail-chat-card-title fmail-wb-card-title-row"><IconCheckCircle size={14} /><span>邮件待办（{Number(meta.total ?? items.length)}）</span></h4>
          <button
            type="button"
            className="fmail-chat-btn"
            onClick={() => {
              store.requestNavigation?.({ view: 'todos' });
              store.openMailPanel?.();
            }}
          >
            管理待办
          </button>
        </div>
        {items.length > 0 ? (
          <ul className="fmail-chat-list" role="list">
            {items.map((item, idx) => (
              <li key={String(item.id ?? idx)} className="fmail-chat-row-item">
                <div className="fmail-chat-row-btn">
                  <span className="fmail-chat-row-title">{String(item.title ?? '')}</span>
                  <span>{String(item.dueDate ?? TODO_PRIORITY_LABEL[String(item.priority ?? '')] ?? '')}</span>
                </div>
                {item.messageId ? (
                  <button
                    type="button"
                    className="fmail-chat-btn"
                    onClick={() => navigateMail(item as { messageId?: string; messageFolderId?: string })}
                  >
                    查看原邮件
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="fmail-chat-card-meta">暂无待办项</p>
        )}
      </div>
    );
  }

  if (meta.kind === 'mail-knowledge') {
    const cards = Array.isArray(meta.cards) ? meta.cards as Array<Record<string, unknown>> : [];
    return (
      <div className="fmail-chat-card">
        <div className="fmail-chat-card-head">
          <h4 className="fmail-chat-card-title fmail-wb-card-title-row"><IconCard size={14} /><span>知识卡片（{Number(meta.cardCount ?? cards.length)}）</span></h4>
          <div className="fmail-chat-card-actions">
            <span className="fmail-chat-card-meta">规则 {Number(meta.ruleCount ?? 0)} 条</span>
            <button
              type="button"
              className="fmail-chat-btn"
              onClick={() => {
                store.requestNavigation?.({ view: 'knowledge' });
                store.openMailPanel?.();
              }}
            >
              打开知识库
            </button>
          </div>
        </div>
        {cards.length > 0 ? (
          <ul className="fmail-chat-list" role="list">
            {cards.map((card, idx) => (
              <li key={String(card.id ?? idx)} className="fmail-chat-row-btn">
                <span className="fmail-chat-row-title">{String(card.title ?? '')}</span>
                <span>{CARD_KIND_LABEL[String(card.kind ?? '')] ?? String(card.kind ?? '')}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="fmail-chat-card-meta">暂无已确认知识卡片</p>
        )}
      </div>
    );
  }

  if (meta.kind === 'mail-context') {
    const entities = Array.isArray(meta.entities) ? meta.entities as Array<Record<string, unknown>> : [];
    return (
      <div className="fmail-chat-card">
        <div className="fmail-chat-card-head">
          <h4 className="fmail-chat-card-title">{String(meta.subject || '邮件上下文')}</h4>
          <div className="fmail-chat-card-actions">
            {meta.messageId ? (
              <button
                type="button"
                className="fmail-chat-btn"
                onClick={() => {
                  store.requestNavigation?.({ view: 'mail', composeReplyMessageId: String(meta.messageId) });
                  store.openMailPanel?.();
                }}
              >
                起草回复
              </button>
            ) : null}
            <button
              type="button"
              className="fmail-chat-btn"
              onClick={() => navigateMail({ messageId: String(meta.messageId ?? '') })}
            >
              查看原邮件
            </button>
          </div>
        </div>
        <p className="fmail-chat-card-meta">
          共 {Number(meta.messageCount ?? 1)} 封
          {meta.replied === true ? ' · 已回复' : ''}
          {Number(meta.attachmentCount ?? 0) > 0 ? ` · 附件 ${Number(meta.attachmentCount)}` : ''}
          {meta.recallStatus ? ` · ${RECALL_STATUS_LABEL[String(meta.recallStatus)] ?? '撤回处理中'}` : ''}
          {meta.truncated ? ' · 正文已按安全预算截断' : ''}
        </p>
        {(meta.senderDomain && typeof meta.senderDomain === 'object') || entities.length > 0 ? (
          <div className="fmail-chat-card-actions">
            {meta.senderDomain && typeof meta.senderDomain === 'object' ? (
              <span
                className="fmail-auth-pill"
                data-tone={(meta.senderDomain as { scope?: string }).scope === 'external' ? 'warn' : undefined}
              >
                {String((meta.senderDomain as { label?: string }).label ?? '')}
              </span>
            ) : null}
            {entities.map((ent, idx) => (
              <span key={`${String(ent.kind ?? 'ent')}:${idx}`} className="fmail-auth-pill">
                {String(ent.value ?? ent.label ?? '')}
              </span>
            ))}
          </div>
        ) : null}
      </div>
    );
  }

  return null;
}
