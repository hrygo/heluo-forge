import type { MailContextMenuDispatch, MailListItem } from './types.ts';

export const MAIL_MESSAGE_MENU_TARGET = 'forge-mail-message';
export const MAIL_CONTEXT_MENU_PROVIDER_ID = 'forge-mail-message-menu';

export interface MailMenuAction {
  id: string;
  label: string;
  icon?: string;
  badge?: string;
  shortcutHint?: string;
  separatorBefore?: boolean;
  run?: () => void;
  children?: MailMenuAction[];
}

export interface MailMenuContext {
  item: MailListItem;
  readOnly: boolean;
  supportsReadState: boolean;
  dispatch: MailContextMenuDispatch;
}

/**
 * Build host-aligned context menu actions for a mail list item (`DESIGN.md` / F19).
 *
 * Security & honesty guards:
 * - Read-only mode exposes zero mutation/handoff entries.
 * - `spam` / `unknown` messages never expose AI handoff, todo, or knowledge entries.
 * - Unread/read toggle is omitted when the transport lacks `supportsReadState`.
 * - `toggle_done` intentionally omits an `E` keycap because no panel hotkey is bound to `E`.
 */
export function buildMailMessageMenuActions({
  item,
  readOnly,
  supportsReadState,
  dispatch,
}: MailMenuContext): MailMenuAction[] {
  if (!item || readOnly) return [];
  const actions: MailMenuAction[] = [];

  if (supportsReadState) {
    actions.push({
      id: 'toggle_read',
      label: item.isRead ? '标为未读' : '标为已读',
      shortcutHint: 'U',
      run: () => dispatch('toggle_read', item),
    });
  }

  actions.push({
    id: 'toggle_done',
    label: item.triageState === 'done' ? '恢复待处理' : '标为已完成',
    run: () => dispatch('toggle_done', item),
  });

  actions.push({
    id: 'snooze',
    label: '延后提醒',
    children: [
      {
        id: 'snooze_2h',
        label: '2 小时后',
        run: () => dispatch('snooze_2h', item),
      },
      {
        id: 'snooze_tomorrow9',
        label: '明天 09:00',
        run: () => dispatch('snooze_tomorrow9', item),
      },
      {
        id: 'snooze_nextmon9',
        label: '下周一 09:00',
        run: () => dispatch('snooze_nextmon9', item),
      },
    ],
  });

  const isClean = item.spamState !== 'spam' && item.spamState !== 'unknown';
  if (isClean) {
    actions.push({
      id: 'handoff_group',
      label: '小原',
      icon: 'sparkles',
      separatorBefore: true,
      children: [
        {
          id: 'handoff_new',
          label: '在新对话中问小原',
          badge: '默认',
          run: () => dispatch('handoff_new', item),
        },
        {
          id: 'handoff_current',
          label: '追加到当前对话',
          run: () => dispatch('handoff_current', item),
        },
        {
          id: 'extract_todos',
          label: '提取待办与截止日',
          run: () => dispatch('extract_todos', item),
        },
      ],
    });
    actions.push({
      id: 'create_todo',
      label: '转为邮件待办',
      separatorBefore: true,
      run: () => dispatch('create_todo', item),
    });
    actions.push({
      id: 'create_knowledge',
      label: '沉淀为知识',
      run: () => dispatch('create_knowledge', item),
    });
  }

  actions.push({
    id: 'archive',
    label: item.triageState === 'archived' ? '取消归档' : '归档',
    separatorBefore: !isClean,
    run: () => dispatch('archive', item),
  });

  return actions;
}

export interface HostContextMenuTargetValue {
  item?: MailListItem;
  readOnly?: boolean;
  supportsReadState?: boolean;
}

export interface HostContextMenuTarget {
  kind?: string;
  target?: string;
  value?: HostContextMenuTargetValue;
  data?: HostContextMenuTargetValue;
  item?: MailListItem;
  readOnly?: boolean;
  supportsReadState?: boolean;
}

export interface HostContextMenusService {
  register?: (provider: {
    id: string;
    target: string;
    order: number;
    resolve: (target: HostContextMenuTarget | HostContextMenuTargetValue) => MailMenuAction[];
  }) => (() => void) | void;
  open?: (target: HostContextMenuTarget, point: { x: number; y: number }) => unknown;
}

/**
 * Register the mail list context menu provider with DSH `contextMenus`.
 * DSH passes `target.value` directly to `resolve`; this also tolerates
 * wrapped `{ value }` / `{ data }` payloads from older or simulated callers.
 */
export function registerMailContextMenuProvider({
  contextMenus,
  getDispatch,
}: {
  contextMenus: HostContextMenusService;
  getDispatch: () => MailContextMenuDispatch | null;
}): (() => void) {
  if (!contextMenus || typeof contextMenus.register !== 'function') {
    return () => {};
  }
  const dispose = contextMenus.register({
    id: MAIL_CONTEXT_MENU_PROVIDER_ID,
    target: MAIL_MESSAGE_MENU_TARGET,
    order: 10,
    resolve(rawTarget) {
      const dispatch = getDispatch();
      const target = rawTarget as HostContextMenuTarget | undefined;
      const payload: HostContextMenuTargetValue | undefined = target?.item
        ? target
        : (target?.value?.item ? target.value : (target?.data?.item ? target.data : undefined));
      const item = payload?.item;
      if (!dispatch || !item) return [];
      const readOnly = Boolean(payload?.readOnly);
      const supportsReadState = Boolean(payload?.supportsReadState);
      return buildMailMessageMenuActions({ item, readOnly, supportsReadState, dispatch });
    },
  });
  return typeof dispose === 'function' ? dispose : () => {};
}
