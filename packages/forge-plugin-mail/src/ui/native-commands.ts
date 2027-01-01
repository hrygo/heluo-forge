import type * as React from 'react';
import { resolveMailAccess, type MailPendingNavigation, type MailSharedStore, type QuickSummaryItem, type QuickSummarySnapshot } from './types.ts';

export const MAIL_COMMAND_NAME = 'mail';

export interface MailCommandOption {
  id: string;
  label: string;
  badge?: string;
  detail?: string;
  group?: { name: string; label: string };
  active?: boolean;
}

const PRIORITY_GROUP = { name: 'priority', label: '重点邮件速查' };
const ACTIONS_GROUP = { name: 'actions', label: '快捷指令' };

interface QuickActionDef {
  id: string;
  label: string;
  detail: string;
  nav: MailPendingNavigation;
}

const QUICK_ACTIONS: readonly QuickActionDef[] = [
  {
    id: 'action:briefing',
    label: '生成今日晨报摘要',
    detail: '汇总近 24 小时紧急与重要来信',
    nav: { view: 'today', openBriefing: true },
  },
  {
    id: 'action:today',
    label: '查看今日聚焦',
    detail: '梳理今日到期与待处理重点',
    nav: { view: 'today', todaySubTab: 'today' },
  },
  {
    id: 'action:waiting',
    label: '核对外发派单回执',
    detail: '检查等待他人确认的邮件回执',
    nav: { view: 'today', todaySubTab: 'waiting' },
  },
  {
    id: 'action:workbench',
    label: '打开小原邮件工作台',
    detail: '切换至完整收发箱视图',
    nav: { view: 'mail' },
  },
];

function plainPriority(priority: QuickSummaryItem['priority']): string {
  if (priority === 'P0') return '紧急';
  if (priority === 'P1') return '重要';
  return '';
}

function formatShortTime(iso: string | undefined): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const dt = new Date(ts);
  const now = new Date();
  const sameDay = dt.getFullYear() === now.getFullYear()
    && dt.getMonth() === now.getMonth()
    && dt.getDate() === now.getDate();
  if (sameDay) {
    return dt.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  }
  return `${String(dt.getMonth() + 1).padStart(2, '0')}/${String(dt.getDate()).padStart(2, '0')}`;
}

/**
 * Native `/mail` popupSelect contribution (`commandUi.register`).
 * Zero resident-context token overhead: only executes while the user invokes `/mail`.
 */
export function createMailCommandContribution({
  store,
  icon,
  isAvailable = () => true,
}: {
  store: MailSharedStore;
  icon?: React.ComponentType<{ size?: number; className?: string }>;
  isAvailable?: () => boolean;
}) {
  const messageMap = new Map<string, { id: string; folderId?: string }>();
  const actionMap = new Map<string, MailPendingNavigation>(
    QUICK_ACTIONS.map((action) => [action.id, action.nav]),
  );

  let lastCacheKey = '';
  const clearStaleCache = () => {
    const snap = store.getSnapshot();
    const acct = snap.bootstrap?.account?.accountId ?? '';
    const connected = !snap.iamDenied && resolveMailAccess(snap).isConnected;
    const key = connected && acct ? acct : '';
    if (key !== lastCacheKey) {
      messageMap.clear();
      lastCacheKey = key;
    }
  };
  clearStaleCache();
  store.subscribe?.(clearStaleCache);

  function canUse(): boolean {
    if (!isAvailable()) return false;
    const snap = store.getSnapshot();
    if (snap.iamDenied || snap.bootstrap?.legacyConflict?.detected === true) return false;
    return resolveMailAccess(snap).isConnected;
  }

  return {
    name: MAIL_COMMAND_NAME,
    label: () => '小原邮件',
    description: () => '速查重点邮件或执行快捷指令',
    ...(icon ? { icon } : {}),
    available: () => canUse(),
    ui: {
      kind: 'popupSelect' as const,
      searchLabels: () => ({
        placeholder: '搜索重点邮件或快捷指令…',
        empty: '暂无可显示的邮件或快捷指令',
        noResults: '未找到匹配项',
      }),
      async options(
        _session: { sessionId?: string } | null | undefined,
        signal?: AbortSignal,
      ): Promise<MailCommandOption[]> {
        if (!canUse() || signal?.aborted) return [];
        const options: MailCommandOption[] = [];
        const snap = store.getSnapshot();
        if (!snap.offline) {
          const res = await store.apiFetch<QuickSummarySnapshot>('/quick-summary', {
            method: 'POST',
            body: JSON.stringify({}),
            ...(signal ? { signal } : {}),
          });
          if (!signal?.aborted && res.ok && Array.isArray(res.data?.items)) {
            messageMap.clear();
            const prioRank = (p: QuickSummaryItem['priority']) => (p === 'P0' ? 0 : p === 'P1' ? 1 : 2);
            const sortedItems = [...res.data.items].sort((a, b) => prioRank(a?.priority) - prioRank(b?.priority));
            for (const item of sortedItems.slice(0, 3)) {
              if (!item || typeof item.id !== 'string') continue;
              const optionId = `msg:${item.id}`;
              messageMap.set(optionId, { id: item.id, ...(item.folderId ? { folderId: item.folderId } : {}) });
              const sender = item.from?.name || item.from?.email || '未知发件人';
              const time = formatShortTime(item.receivedAt);
              const badge = plainPriority(item.priority);
              const detail = [sender, time].filter(Boolean).join(' · ');
              options.push({
                id: optionId,
                label: item.subject || '（无主题）',
                ...(badge ? { badge } : {}),
                ...(detail ? { detail } : {}),
                group: PRIORITY_GROUP,
              });
            }
          }
        }
        if (signal?.aborted) return [];
        for (const action of QUICK_ACTIONS) {
          options.push({
            id: action.id,
            label: action.label,
            detail: action.detail,
            group: ACTIONS_GROUP,
          });
        }
        return options;
      },
      async onSelect(
        option: MailCommandOption | null | undefined,
        session?: { sessionId?: string } | null,
      ): Promise<void> {
        if (!option || typeof option.id !== 'string' || !canUse()) return;
        const msgTarget = messageMap.get(option.id);
        if (msgTarget) {
          store.openRightPane?.({
            mode: 'read',
            messageId: msgTarget.id,
            ...(msgTarget.folderId ? { folderId: msgTarget.folderId } : {}),
          }, session?.sessionId ?? null);
          return;
        }
        const nav = actionMap.get(option.id);
        if (nav) {
          store.requestNavigation?.(nav);
          store.openMailPanel?.();
        }
      },
    },
  };
}
