import type { MailShortcutCatalogEntry } from './types.ts';

export interface ShortcutChord {
  modifiers: Array<'primary' | 'alt' | 'shift' | 'ctrl'>;
  code: string;
}

export type ShortcutPlatformKey =
  | 'desktop:macos'
  | 'desktop:windows'
  | 'desktop:linux'
  | 'web:macos'
  | 'web:windows'
  | 'web:linux';

export interface MailShortcutDefinition {
  id: string;
  label: string;
  aliases: string[];
  defaults: Partial<Record<ShortcutPlatformKey, ShortcutChord>>;
  regions: string[];
  modals: string[];
  displayKeys: string;
  scope: string;
  note?: string;
}

export interface HostShortcutsService {
  register?: (entry: {
    id: string;
    label: () => string;
    aliases: string[];
    defaults: Partial<Record<ShortcutPlatformKey, ShortcutChord>>;
    regions: string[];
    modals: string[];
    resolve: (context?: { target?: EventTarget | null; isEditing?: boolean; isComposing?: boolean }) => { status: 'handled' | 'pass'; run?: () => void };
  }) => (() => void) | void;
}

// Intentionally omits `web:linux`: the locked DSH host restricts `web:linux` shortcuts
// to a narrow host allowlist (`primary+Slash`, `primary+shift+Comma/Period`).
const ALL_PLATFORMS: readonly ShortcutPlatformKey[] = [
  'desktop:macos',
  'desktop:windows',
  'desktop:linux',
  'web:macos',
  'web:windows',
];

function allPlatforms(chord: ShortcutChord): Partial<Record<ShortcutPlatformKey, ShortcutChord>> {
  const out: Partial<Record<ShortcutPlatformKey, ShortcutChord>> = {};
  for (const key of ALL_PLATFORMS) {
    out[key] = { modifiers: [...chord.modifiers], code: chord.code };
  }
  return out;
}

/**
 * Editable cross-panel modifier shortcuts registered in DSH `shortcuts` (F19).
 * Avoids every host-reserved binding (`⌘K`, `⌘B`, `⌥⌘B`, `⌘N`, `⌘O`, `⌘,`, `⌘/`,
 * `⌘T`, `⌘P`, `⌃\``, `⌥⌘O`, `⌥⌘G`, `⇧⌘U`, and `web:*` `session.fork` `⇧⌘F`).
 */
export const MAIL_SHORTCUT_DEFS: readonly MailShortcutDefinition[] = Object.freeze([
  {
    id: 'forge-mail.open',
    label: '打开小原邮件',
    aliases: ['小原邮件', '邮箱工作台'],
    defaults: allPlatforms({ modifiers: ['primary', 'alt'], code: 'KeyM' }),
    regions: ['page', 'editable'],
    modals: [],
    displayKeys: '⌥⌘M',
    scope: '切换至邮件主工作台',
  },
  {
    id: 'forge-mail.quickOverlay',
    label: '邮件速览浮窗',
    aliases: ['邮件速览', '悬浮窗'],
    defaults: allPlatforms({ modifiers: ['primary', 'alt'], code: 'KeyE' }),
    regions: ['page', 'editable'],
    modals: [],
    displayKeys: '⌥⌘E',
    scope: '展开或收起对话内快捷速览',
  },
  {
    id: 'forge-mail.globalSearch',
    label: '全局邮件检索',
    aliases: ['跨文件夹搜索邮件', '搜索邮件'],
    defaults: {
      'desktop:macos': { modifiers: ['primary', 'shift'], code: 'KeyF' },
      'desktop:windows': { modifiers: ['primary', 'shift'], code: 'KeyF' },
      'desktop:linux': { modifiers: ['primary', 'shift'], code: 'KeyF' },
      'web:macos': { modifiers: ['primary', 'alt', 'shift'], code: 'KeyF' },
      'web:windows': { modifiers: ['primary', 'alt', 'shift'], code: 'KeyF' },
    },
    regions: ['page', 'editable'],
    modals: [],
    displayKeys: '⇧⌘F（Web ⌥⇧⌘F）',
    scope: '跨邮件、待办与已确认知识搜索',
    note: 'Web 端避让宿主会话分叉快捷键',
  },
]);

/**
 * Panel-scoped single-key shortcuts intentionally kept outside global remapping (F19).
 */
export const MAIL_PANEL_READONLY_SHORTCUTS: readonly MailShortcutCatalogEntry[] = Object.freeze([
  {
    id: 'forge-mail.panel.compose',
    label: '写新邮件（仅在邮件工作台内生效）',
    keys: 'C',
    scope: '邮件工作台',
  },
  {
    id: 'forge-mail.panel.toggleRead',
    label: '已读 / 未读切换（仅在邮件工作台内生效）',
    keys: 'U',
    scope: '邮件工作台',
  },
  {
    id: 'forge-mail.panel.next',
    label: '下一封邮件（仅在邮件工作台内生效）',
    keys: 'J',
    scope: '邮件工作台',
  },
  {
    id: 'forge-mail.panel.prev',
    label: '上一封邮件（仅在邮件工作台内生效）',
    keys: 'K',
    scope: '邮件工作台',
  },
  {
    id: 'forge-mail.panel.search',
    label: '聚焦列表搜索框（仅在邮件工作台内生效）',
    keys: '/',
    scope: '邮件工作台',
  },
]);

/**
 * Read-only catalog of editable host-managed shortcuts consumed by Settings.
 */
export function readMailShortcutCatalog(): MailShortcutCatalogEntry[] {
  return MAIL_SHORTCUT_DEFS.map((def) => ({
    id: def.id,
    label: def.label,
    keys: def.displayKeys,
    scope: def.scope,
    ...(def.note ? { note: def.note } : {}),
  }));
}

export function readMailPanelReadonlyShortcuts(): MailShortcutCatalogEntry[] {
  return MAIL_PANEL_READONLY_SHORTCUTS.map((entry) => ({ ...entry }));
}

/**
 * Register XiaoYuan Mail editable cross-panel shortcuts in DSH `shortcuts`.
 */
export function registerMailShortcuts({
  shortcuts,
  handlers,
}: {
  shortcuts: HostShortcutsService;
  getActivePanelId?: () => string | null;
  handlers: {
    open: () => void;
    quickOverlay: () => void;
    globalSearch: () => void;
    compose?: () => void;
  };
}): (() => void) {
  if (!shortcuts || typeof shortcuts.register !== 'function') {
    return () => {};
  }
  const disposers: Array<() => void> = [];
  for (const def of MAIL_SHORTCUT_DEFS) {
    try {
      const dispose = shortcuts.register({
        id: def.id,
        label: () => def.label,
        aliases: [...def.aliases],
        defaults: def.defaults,
        regions: [...def.regions],
        modals: [...def.modals],
        resolve(context) {
          if (context?.isComposing) return { status: 'pass' };
          if (def.id === 'forge-mail.open') return { status: 'handled', run: handlers.open };
          if (def.id === 'forge-mail.quickOverlay') return { status: 'handled', run: handlers.quickOverlay };
          return { status: 'handled', run: handlers.globalSearch };
        },
      });
      if (typeof dispose === 'function') disposers.push(dispose);
    } catch {
      // One rejected shortcut must not prevent the remaining registrations.
    }
  }
  return () => {
    for (const dispose of disposers.splice(0).reverse()) {
      try {
        dispose();
      } catch {
        // Ignore shortcut disposal errors.
      }
    }
  };
}
