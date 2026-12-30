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
  regions?: string[];
  modals?: boolean;
  displayKeys: string;
  scope: string;
  note?: string;
}

export interface HostShortcutsService {
  register?: (entry: {
    id: string;
    label: string;
    aliases: string[];
    defaults: Partial<Record<ShortcutPlatformKey, ShortcutChord>>;
    regions?: string[];
    modals?: boolean;
    resolve: (context?: { target?: EventTarget | null; isEditing?: boolean; isComposing?: boolean }) => { status: 'run' | 'pass'; run?: () => void };
  }) => (() => void) | void;
}

const ALL_PLATFORMS: readonly ShortcutPlatformKey[] = [
  'desktop:macos',
  'desktop:windows',
  'desktop:linux',
  'web:macos',
  'web:windows',
  'web:linux',
];

function allPlatforms(chord: ShortcutChord): Partial<Record<ShortcutPlatformKey, ShortcutChord>> {
  const out: Partial<Record<ShortcutPlatformKey, ShortcutChord>> = {};
  for (const key of ALL_PLATFORMS) {
    out[key] = { modifiers: [...chord.modifiers], code: chord.code };
  }
  return out;
}

/**
 * Authoritative XiaoYuan Mail shortcut definitions registered in DSH `shortcuts` (F19).
 * Avoids every host-reserved binding (`⌘K`, `⌘B`, `⌥⌘B`, `⌘N`, `⌘O`, `⌘,`, `⌘/`,
 * `⌘T`, `⌘P`, `⌃\``, `⌥⌘O`, `⌥⌘G`, `⇧⌘U`, and `web:*` `session.fork` `⇧⌘F`).
 */
export const MAIL_SHORTCUT_DEFS: readonly MailShortcutDefinition[] = Object.freeze([
  {
    id: 'forge-mail.open',
    label: '打开小原邮件',
    aliases: ['小原邮件', '邮箱工作台'],
    defaults: allPlatforms({ modifiers: ['primary', 'alt'], code: 'KeyM' }),
    displayKeys: '⌥⌘M',
    scope: '全局',
  },
  {
    id: 'forge-mail.quickOverlay',
    label: '小原邮件速览浮层',
    aliases: ['邮件速览', '悬浮窗'],
    defaults: allPlatforms({ modifiers: ['primary', 'alt'], code: 'KeyE' }),
    displayKeys: '⌥⌘E',
    scope: '全局',
  },
  {
    id: 'forge-mail.globalSearch',
    label: '跨文件夹搜索邮件',
    aliases: ['全局邮件搜索', '搜索邮件'],
    defaults: {
      'desktop:macos': { modifiers: ['primary', 'shift'], code: 'KeyF' },
      'desktop:windows': { modifiers: ['primary', 'shift'], code: 'KeyF' },
      'desktop:linux': { modifiers: ['primary', 'shift'], code: 'KeyF' },
      'web:macos': { modifiers: ['primary', 'alt', 'shift'], code: 'KeyF' },
      'web:windows': { modifiers: ['primary', 'alt', 'shift'], code: 'KeyF' },
      'web:linux': { modifiers: ['primary', 'alt', 'shift'], code: 'KeyF' },
    },
    displayKeys: '⇧⌘F（Web ⌥⇧⌘F）',
    scope: '全局 / 邮件',
    note: 'Web 端避让宿主会话分叉快捷键',
  },
  {
    id: 'forge-mail.compose',
    label: '新建邮件',
    aliases: ['写信', '起草邮件'],
    regions: ['page'],
    modals: false,
    defaults: {
      'desktop:macos': { modifiers: [], code: 'KeyC' },
      'desktop:windows': { modifiers: [], code: 'KeyC' },
    },
    displayKeys: 'C',
    scope: '邮件工作台（桌面端）',
    note: '仅在邮件面板且非编辑态触发',
  },
]);

/**
 * Read-only catalog consumed by the Settings shortcut view.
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

function isTargetEditable(target: EventTarget | null | undefined): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as { tagName?: string; isContentEditable?: boolean };
  const tag = String(el.tagName ?? '').toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(el.isContentEditable);
}

/**
 * Register XiaoYuan Mail shortcuts in DSH `shortcuts`, returning a single disposer.
 */
export function registerMailShortcuts({
  shortcuts,
  getActivePanelId,
  handlers,
}: {
  shortcuts: HostShortcutsService;
  getActivePanelId: () => string | null;
  handlers: {
    open: () => void;
    quickOverlay: () => void;
    globalSearch: () => void;
    compose: () => void;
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
        label: def.label,
        aliases: [...def.aliases],
        defaults: def.defaults,
        ...(def.regions ? { regions: [...def.regions] } : {}),
        ...(typeof def.modals === 'boolean' ? { modals: def.modals } : {}),
        resolve(context) {
          if (context?.isComposing) return { status: 'pass' };
          if (def.id === 'forge-mail.compose') {
            if (getActivePanelId() !== 'forge-mail') return { status: 'pass' };
            if (context?.isEditing || isTargetEditable(context?.target)) return { status: 'pass' };
            return { status: 'run', run: handlers.compose };
          }
          if (def.id === 'forge-mail.open') return { status: 'run', run: handlers.open };
          if (def.id === 'forge-mail.quickOverlay') return { status: 'run', run: handlers.quickOverlay };
          return { status: 'run', run: handlers.globalSearch };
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
