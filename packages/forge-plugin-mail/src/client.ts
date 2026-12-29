import * as React from 'react';
import { injectPluginStyles, PluginErrorBoundary } from '@heluo/forge-ui/runtime';
import fuiTokensCss from '@heluo/forge-ui/tokens.css';
import fuiPatternsCss from '@heluo/forge-ui/patterns.css';
import { App } from './ui/App.tsx';
import { AttachmentLightbox } from './ui/AttachmentLightbox.tsx';
import { Compose } from './ui/Compose.tsx';
import { ComposerCapsule } from './ui/ComposerCapsule.tsx';
import { DraftsPanel } from './ui/DraftsPanel.tsx';
import { FolderPicker } from './ui/FolderPicker.tsx';
import { GlobalSearchModal } from './ui/GlobalSearchModal.tsx';
import { KnowledgeWorkbench } from './ui/KnowledgeWorkbench.tsx';
import { MailAuthOnboardingCard } from './ui/MailAuthOnboardingCard.tsx';
import { MAIL_AUTH_TURN_KEY, MailAuthTurnCard, mailAuthTurnDefinition, MailToolViewCard } from './ui/MailChatCards.tsx';
import { MailList } from './ui/MailList.tsx';
import { QuickOverlay } from './ui/QuickOverlay.tsx';
import { Reader } from './ui/Reader.tsx';
import { RecallModal } from './ui/RecallModal.tsx';
import { RecipientPicker } from './ui/RecipientPicker.tsx';
import { Settings } from './ui/Settings.tsx';
import { SendJobStatus } from './ui/SendJobStatus.tsx';
import { TemplatesPanel } from './ui/TemplatesPanel.tsx';
import { TodayWorkbench } from './ui/TodayWorkbench.tsx';
import type { BootstrapSnapshot, MailPendingNavigation, MailSharedStore, MailStoreSnapshot } from './ui/types.ts';
import tokensCss from './ui/styles/tokens.css';
import layoutCss from './ui/styles/layout.css';
import listReaderCss from './ui/styles/list-reader.css';
import composeCss from './ui/styles/compose.css';
import overlaysCss from './ui/styles/overlays.css';
import capsuleOverlayCss from './ui/styles/capsule-overlay.css';
import workbenchCss from './ui/styles/workbench.css';
import chatCardsCss from './ui/styles/chat-cards.css';

export const PLUGIN_ID = '@heluo/forge-plugin-mail';
export const MAIN_PANEL_KEY = 'forge-mail';
export const SETTINGS_SECTION_ORDER = 58;
export const SIDEBAR_ENTRY_ORDER = 30;
export const COMPOSER_CAPSULE_ORDER = 25;
export const QUICK_OVERLAY_ORDER = 80;
export const MAIL_AUTH_TURN_TAIL_ORDER = 42;
export const MAIL_TOOL_NAMES = [
  'forge_mail_status',
  'forge_mail_today',
  'forge_mail_search',
  'forge_mail_read_context',
  'forge_mail_briefing',
  'forge_mail_todos',
  'forge_mail_knowledge',
] as const;
export const STYLE_PLUGIN_CSS = '@heluo/forge-plugin-mail/client.css';
const API_PREFIX = '/mail/v1';
const REACHABILITY_RETRY_DELAYS_MS = [5_000, 15_000, 30_000, 60_000] as const;

/** Cordis service dependencies for the browser half. */
export const inject = ['slots', 'locale'];

/**
 * Insert the single plugin stylesheet. Returns its disposer only when this
 * module created the tag, so a co-mounted instance never removes a tag it does
 * not own. The `data-plugin-css` marker is the host-wide stylesheet contract.
 */
export function injectMailStyles(): (() => void) | null {
  return injectPluginStyles(
    PLUGIN_ID,
    STYLE_PLUGIN_CSS,
    [fuiTokensCss, fuiPatternsCss, tokensCss, layoutCss, listReaderCss, composeCss, overlaysCss, capsuleOverlayCss, workbenchCss, chatCardsCss].join('\n'),
  );
}

export function createMailStore(
  apiBase = API_PREFIX,
  hooks: {
    openMailPanel?: () => boolean;
    openChatView?: () => boolean;
    openPeerPanel?: (panelId: string) => boolean;
    handoffToChatDraft?: (text: string) => Promise<'draft' | 'clipboard' | 'unavailable'>;
  } = {},
): MailSharedStore {
  let snapshot: MailStoreSnapshot = {
    initialized: false,
    iamDenied: false,
    offline: false,
    bootstrap: null,
    statusMessage: '',
    quickOverlayOpen: false,
    pendingNavigation: null,
  };
  const listeners = new Set<() => void>();

  function emit(patch: Partial<MailStoreSnapshot>) {
    snapshot = { ...snapshot, ...patch };
    for (const listener of listeners) listener();
  }

  async function apiFetch<T>(
    path: string,
    init: RequestInit = {},
  ): Promise<{ ok: true; status: number; data: T } | { ok: false; status: number; code: string }> {
    const method = (init.method ?? 'GET').toUpperCase();
    const headers: Record<string, string> = {
      ...(init.headers as Record<string, string> | undefined),
    };
    if (method !== 'GET' && method !== 'HEAD') {
      headers['content-type'] = 'application/json';
      headers['x-heluo-mail'] = '1';
    }
    let response: Response;
    let text: string;
    try {
      response = await fetch(`${apiBase}${path}`, {
        ...init,
        method,
        headers,
        credentials: 'same-origin',
      });
      text = await response.text();
    } catch {
      return { ok: false, status: 0, code: 'TRANSPORT_UNAVAILABLE' };
    }
    let parsed: Record<string, unknown> = {};
    if (text) {
      try {
        parsed = JSON.parse(text) as Record<string, unknown>;
      } catch {
        parsed = {};
      }
    }
    if (!response.ok) {
      const errObj = parsed.error as { code?: string; details?: { reason?: unknown } } | undefined;
      const code = typeof errObj?.code === 'string' ? errObj.code : 'TRANSPORT_UNAVAILABLE';
      if (code === 'IAM_DENIED') {
        emit({ iamDenied: true });
      } else if (code === 'SESSION_EXPIRED' && snapshot.bootstrap) {
        emit({
          bootstrap: {
            ...snapshot.bootstrap,
            bound: false,
            auth: {
              ...snapshot.bootstrap.auth,
              state: 'needs-login',
              reason: 'session-expired',
            },
          },
        });
      } else if (code === 'MAIL_NOT_BOUND' && snapshot.bootstrap) {
        const reason = typeof errObj?.details?.reason === 'string' ? errObj.details.reason : null;
        if (
          reason === 'account-mismatch'
          || reason === 'email-unmapped'
          || reason === 'config-missing'
          || reason === 'transport-unavailable'
        ) {
          emit({
            bootstrap: {
              ...snapshot.bootstrap,
              bound: false,
              auth: {
                ...snapshot.bootstrap.auth,
                state: 'unavailable',
                reason,
                lastVerifiedAt: null,
              },
            },
          });
        } else if (
          reason === 'initial'
          || reason === 'session-expired'
          || reason === 'cancelled'
          || reason === 'timeout'
          || reason === 'network'
        ) {
          emit({
            bootstrap: {
              ...snapshot.bootstrap,
              bound: false,
              auth: {
                ...snapshot.bootstrap.auth,
                state: 'needs-login',
                reason,
              },
            },
          });
        }
      }
      return { ok: false, status: response.status, code };
    }
    return { ok: true, status: response.status, data: parsed as T };
  }

  async function refreshBootstrap(): Promise<BootstrapSnapshot | null> {
    const res = await apiFetch<BootstrapSnapshot>('/bootstrap');
    if (!res.ok) {
      emit({ initialized: true });
      return null;
    }
    emit({ initialized: true, iamDenied: false, bootstrap: res.data });
    return res.data;
  }

  async function postAuthAction(path: '/auth/start' | '/auth/cancel', body: Record<string, unknown> = {}): Promise<void> {
    const res = await apiFetch<{ auth: BootstrapSnapshot['auth'] }>(path, {
      method: 'POST',
      body: JSON.stringify(body),
    });
    if (res.ok && snapshot.bootstrap) {
      emit({
        bootstrap: {
          ...snapshot.bootstrap,
          bound: res.data.auth.state === 'connected',
          auth: res.data.auth,
        },
      });
    } else {
      await refreshBootstrap();
    }
  }

  const startAuth = (revalidate = false): Promise<void> => postAuthAction(
    '/auth/start',
    revalidate ? { revalidate: true } : {},
  );
  const cancelAuth = (): Promise<void> => postAuthAction('/auth/cancel');

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    refreshBootstrap,
    startAuth,
    cancelAuth,
    announce(message) {
      emit({ statusMessage: message });
    },
    setOffline(offline) {
      if (snapshot.offline !== offline) emit({ offline });
    },
    setUnreadCount(count) {
      if (!snapshot.bootstrap) return;
      if (snapshot.bootstrap.unreadCount === count) return;
      emit({
        bootstrap: {
          ...snapshot.bootstrap,
          unreadCount: count,
        },
      });
    },
    setActiveDraftCount(count) {
      if (!snapshot.bootstrap) return;
      const safeCount = Math.max(0, Math.trunc(Number.isFinite(count) ? count : 0));
      if (snapshot.bootstrap.activeDraftCount === safeCount) return;
      emit({
        bootstrap: {
          ...snapshot.bootstrap,
          activeDraftCount: safeCount,
        },
      });
    },
    setQuickOverlayOpen(open) {
      const next = Boolean(open);
      if (Boolean(snapshot.quickOverlayOpen) === next) return;
      emit({ quickOverlayOpen: next });
    },
    requestNavigation(nav: MailPendingNavigation) {
      emit({ pendingNavigation: nav ?? null });
    },
    consumeNavigation() {
      const current = snapshot.pendingNavigation ?? null;
      if (current !== null) emit({ pendingNavigation: null });
      return current;
    },
    openMailPanel() {
      if (typeof hooks.openMailPanel === 'function' && hooks.openMailPanel()) return true;
      emit({ statusMessage: '请点击左侧栏“小原邮件”入口查看' });
      return false;
    },
    openChatView() {
      if (typeof hooks.openChatView === 'function' && hooks.openChatView()) return true;
      emit({ statusMessage: '请点击左侧栏主对话入口返回' });
      return false;
    },
    openPeerPanel(panelId: string) {
      if (typeof hooks.openPeerPanel === 'function' && hooks.openPeerPanel(panelId)) return true;
      emit({ statusMessage: '目标工作台暂未启用或无法跳转' });
      return false;
    },
    async handoffToChatDraft(text: string) {
      if (typeof hooks.handoffToChatDraft === 'function') {
        return hooks.handoffToChatDraft(text);
      }
      if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        try {
          await navigator.clipboard.writeText(text);
          return 'clipboard';
        } catch {
          return 'unavailable';
        }
      }
      return 'unavailable';
    },
    apiFetch,
  };
}

interface SlotRegistrationOptions {
  name: string;
  id?: string;
  key?: string;
  order?: number;
  label?: string | (() => string);
}

interface SlotService {
  inject(name: string, callback: () => void | (() => void)): (() => void) | void;
  register(options: SlotRegistrationOptions, component: React.ComponentType<any>): (() => void) | void;
}

interface SettingsNavigationService {
  openSection?: (sectionId: string) => void;
  selectSection?: (sectionId: string) => void;
}

interface SlotContext {
  slots?: SlotService;
  layout?: {
    selectPanel?: (panelId: string | null) => void;
  };
  inject?: (services: string[], callback: (scope: SlotContext) => void | (() => void)) => unknown;
  get?: (name: string) => unknown;
  effect?: (callback: () => void | (() => void)) => unknown;
  on?: (event: string, listener: () => void) => unknown;
}

interface AvailabilitySnapshot {
  visible?: boolean;
  reachable?: boolean;
  reason?: string;
}

function settingsOpenerFor(ctx: SlotContext): ((sectionId: string) => void) | null {
  let service: unknown = null;
  try {
    service = typeof ctx.get === 'function' ? ctx.get('settings') : null;
  } catch {
    // Optional host service is not available through the strict context proxy.
  }
  if (!service || typeof service !== 'object') return null;
  const candidate = service as SettingsNavigationService;
  const fn = typeof candidate.openSection === 'function'
    ? candidate.openSection
    : typeof candidate.selectSection === 'function'
      ? candidate.selectSection
      : null;
  if (!fn) return null;
  return (sectionId: string) => {
    try {
      fn.call(service, sectionId);
    } catch {
      // The topbar fallback stays hidden when the host refuses navigation.
    }
  };
}

export function apply(ctx: SlotContext): void {
  if (typeof ctx?.slots?.register !== 'function' || typeof ctx?.slots?.inject !== 'function') return;

  let layoutRef: SlotContext['layout'] | null = null;
  type ComposerInputFace = {
    setDraft?: (text: string) => unknown;
    persistDraft?: () => unknown;
    focus?: () => unknown;
    captureInsertion?: () => unknown;
    insertText?: (text: string, span: unknown) => boolean;
    requestDraftInitialization?: (p: { prompt: string; whenDraftExists?: 'replace' | 'append' | 'keep' }) => unknown;
  };
  let conversationRef: {
    input?: {
      for?: (target: unknown) => unknown;
      requestDraftInitialization?: (binding: unknown, payload: { prompt: string; whenDraftExists?: 'replace' | 'append' | 'keep' }) => unknown;
      setDraft?: (text: string) => unknown;
    };
  } | null = null;
  let sessionsRef: {
    getActiveSessionId?: () => string | null;
    activeSessionId?: string | null;
    binding?: (sid: string) => { ctx?: unknown } | null | undefined;
  } | null = null;
  let sidebarRightRef: { mounted?: { getSnapshot?: () => string | null } } | null = null;
  let activeInputActions: ComposerInputFace | null = null;
  let activeSessionIdFromCapsule: string | null = null;
  let lastCapsuleSessionId: string | null = null;
  let turnTailReady = false;
  let uiConversationReady = false;
  const toolShowsLoginButton = () => !(turnTailReady && uiConversationReady);

  const openPeerPanel = (panelId: string | null): boolean => {
    const candidate = layoutRef ?? (typeof ctx.get === 'function' ? (() => {
      try {
        return ctx.get('layout') as SlotContext['layout'] | null;
      } catch {
        return null;
      }
    })() : null);
    if (candidate && typeof candidate.selectPanel === 'function') {
      try {
        candidate.selectPanel(panelId);
        return true;
      } catch {
        return false;
      }
    }
    return false;
  };
  const openMailPanel = (): boolean => openPeerPanel(MAIN_PANEL_KEY);
  const openChatView = (): boolean => openPeerPanel(null);

  const tryWriteFace = (face: ComposerInputFace | null | undefined, payload: string): boolean => {
    if (!face) return false;
    if (typeof face.setDraft === 'function') {
      face.setDraft(payload);
      if (typeof face.persistDraft === 'function') face.persistDraft();
      if (typeof face.focus === 'function') face.focus();
      return true;
    }
    if (typeof face.captureInsertion === 'function' && typeof face.insertText === 'function') {
      const span = face.captureInsertion();
      if (face.insertText(payload, span) === true) {
        if (typeof face.persistDraft === 'function') face.persistDraft();
        if (typeof face.focus === 'function') face.focus();
        return true;
      }
    }
    return false;
  };

  // Draft-only handoff: strictly forbidden to call .submit() / requestSubmit() / send().
  const handoffToChatDraft = async (text: string): Promise<'draft' | 'clipboard' | 'unavailable'> => {
    const payload = String(text ?? '');
    if (!payload) return 'unavailable';
    try {
      if (tryWriteFace(activeInputActions, payload)) {
        return 'draft';
      }
      const inputSvc = conversationRef?.input;
      const liveHostSid = typeof sessionsRef?.getActiveSessionId === 'function'
        ? sessionsRef.getActiveSessionId()
        : (sessionsRef?.activeSessionId ?? null);
      const activeSid = activeSessionIdFromCapsule
        ?? sidebarRightRef?.mounted?.getSnapshot?.()
        ?? liveHostSid
        ?? lastCapsuleSessionId;
      if (inputSvc && activeSid) {
        const binding = typeof sessionsRef?.binding === 'function' ? sessionsRef.binding(activeSid) : null;
        if (binding?.ctx && typeof inputSvc.for === 'function') {
          const boundFace = inputSvc.for(binding.ctx) as ComposerInputFace | null;
          if (tryWriteFace(boundFace, payload)) {
            return 'draft';
          }
        }
        if (binding && typeof inputSvc.requestDraftInitialization === 'function') {
          const initResult = inputSvc.requestDraftInitialization(binding, {
            prompt: payload,
            whenDraftExists: 'replace',
          });
          if (initResult !== 'blocked') {
            return 'draft';
          }
        }
        if (typeof inputSvc.for === 'function') {
          const target = inputSvc.for(activeSid) as ComposerInputFace | null;
          if (tryWriteFace(target, payload)) {
            return 'draft';
          }
          if (target && typeof target.requestDraftInitialization === 'function') {
            target.requestDraftInitialization({ prompt: payload, whenDraftExists: 'replace' });
            return 'draft';
          }
        }
      }
      if (inputSvc && typeof inputSvc.setDraft === 'function') {
        inputSvc.setDraft(payload);
        return 'draft';
      }
    } catch {
      // Fall through to clipboard fallback.
    }
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(payload);
        return 'clipboard';
      } catch {
        return 'unavailable';
      }
    }
    return 'unavailable';
  };

  const store = createMailStore(API_PREFIX, { openMailPanel, openChatView, openPeerPanel, handoffToChatDraft });
  const openSettings = settingsOpenerFor(ctx);
  const cleanupListeners: Array<() => void> = [
    store.subscribe(() => {
      if (store.getSnapshot().iamDenied) {
        activeInputActions = null;
        activeSessionIdFromCapsule = null;
        lastCapsuleSessionId = null;
      }
    }),
  ];
  if (typeof ctx.inject === 'function') {
    try {
      const disposeLayout = ctx.inject(['layout'], (scope) => {
        layoutRef = scope?.layout ?? null;
        return () => {
          if (layoutRef === (scope?.layout ?? null)) layoutRef = null;
        };
      });
      if (typeof disposeLayout === 'function') cleanupListeners.push(disposeLayout as () => void);
    } catch {
      // Optional layout service missing: keep graceful fallback.
    }
    try {
      const disposeSidebarRight = ctx.inject(['sidebarRight'], (scope) => {
        const s = scope as unknown as { sidebarRight?: typeof sidebarRightRef };
        sidebarRightRef = s?.sidebarRight ?? null;
        return () => {
          if (sidebarRightRef === (s?.sidebarRight ?? null)) sidebarRightRef = null;
        };
      });
      if (typeof disposeSidebarRight === 'function') cleanupListeners.push(disposeSidebarRight as () => void);
    } catch {
      // Optional sidebarRight service unavailable.
    }
    try {
      const disposeConv = ctx.inject(['conversation', 'sessions'], (scope) => {
        const s = scope as unknown as { conversation?: typeof conversationRef; sessions?: typeof sessionsRef };
        conversationRef = s?.conversation ?? null;
        sessionsRef = s?.sessions ?? null;
        return () => {
          if (conversationRef === (s?.conversation ?? null)) conversationRef = null;
          if (sessionsRef === (s?.sessions ?? null)) sessionsRef = null;
        };
      });
      if (typeof disposeConv === 'function') cleanupListeners.push(disposeConv as () => void);
    } catch {
      // Optional conversation draft bridge unavailable.
    }
    try {
      const disposeUiConv = ctx.inject(['uiConversation'], (scope) => {
        const events = (scope as unknown as { uiConversation?: { events?: { register?: (def: unknown) => unknown } } })?.uiConversation?.events;
        if (!events || typeof events.register !== 'function') return undefined;
        const disposeNode = events.register(mailAuthTurnDefinition);
        uiConversationReady = true;
        return () => {
          uiConversationReady = false;
          if (typeof disposeNode === 'function') (disposeNode as () => void)();
        };
      });
      if (typeof disposeUiConv === 'function') cleanupListeners.push(disposeUiConv as () => void);
    } catch {
      // Optional uiConversation service unavailable.
    }
  }
  let mounted = false;
  let disposed = false;
  let checking = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let retryAttempt = 0;
  let styleDisposer: (() => void) | null = null;
  const slotDisposers: Array<() => void> = [];

  function MailIcon({ size = 16 }: { size?: number; active?: boolean }) {
    return React.createElement(
      'svg',
      {
        xmlns: 'http://www.w3.org/2000/svg',
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
      },
      React.createElement('rect', { key: 'body', x: 2, y: 3.25, width: 12, height: 9.5, rx: 1.5 }),
      React.createElement('path', { key: 'flap', d: 'M2.5 4.25 8 8.5l5.5-4.25' }),
    );
  }

  function SidebarTrailingBadge() {
    const [snap, setSnap] = React.useState(() => store.getSnapshot());
    React.useEffect(() => store.subscribe(() => setSnap(store.getSnapshot())), []);
    const auth = snap.bootstrap?.auth;
    if (auth?.state === 'needs-login' && auth.reason === 'session-expired') {
      return React.createElement(
        'span',
        { className: 'fmail-sidebar-badge', 'data-tone': 'warn' },
        '需验证',
      );
    }
    const unread = snap.bootstrap?.unreadCount;
    if (auth?.state === 'connected' && typeof unread === 'number' && unread > 0) {
      return React.createElement(
        'span',
        {
          className: 'fmail-sidebar-badge',
          'data-tone': 'unread',
          'aria-label': `${unread} 封未读`,
        },
        unread > 99 ? '99+' : String(unread),
      );
    }
    return null;
  }

  function MailMain(props: {
    usePanelInfo?: (selector: (info: { activePanelId: string | null }) => string | null) => string | null;
  }) {
    const activePanelId = typeof props?.usePanelInfo === 'function'
      ? props.usePanelInfo((info) => info.activePanelId)
      : null;
    const active = typeof props?.usePanelInfo === 'function'
      ? activePanelId === MAIN_PANEL_KEY
      : true;
    return React.createElement(
      PluginErrorBoundary,
      { title: '小原邮件界面加载异常，请重试' },
      React.createElement(App, {
        store,
        panelActive: active,
        onOpenSettings: openSettings ? () => openSettings(MAIN_PANEL_KEY) : undefined,
      }),
    );
  }

  function SettingsSection() {
    return React.createElement(
      PluginErrorBoundary,
      { title: '小原邮件设置加载异常，请重试' },
      React.createElement(Settings, { store }),
    );
  }

  function CapsuleEntry(props: { inputActions?: ComposerInputFace; sessionId?: string | null }) {
    const inputActions = props?.inputActions ?? null;
    const sessionId = typeof props?.sessionId === 'string' && props.sessionId ? props.sessionId : null;
    React.useEffect(() => {
      if (inputActions) activeInputActions = inputActions;
      if (sessionId) {
        activeSessionIdFromCapsule = sessionId;
        lastCapsuleSessionId = sessionId;
      }
      return () => {
        if (inputActions && activeInputActions === inputActions) activeInputActions = null;
        if (sessionId && activeSessionIdFromCapsule === sessionId) activeSessionIdFromCapsule = null;
      };
    }, [inputActions, sessionId]);
    return React.createElement(
      PluginErrorBoundary,
      { title: '小原邮件' },
      React.createElement(ComposerCapsule, { store }),
    );
  }

  function QuickOverlayEntry() {
    return React.createElement(
      PluginErrorBoundary,
      { title: '小原邮件速览加载异常' },
      React.createElement(QuickOverlay, { store }),
    );
  }

  function AuthTurnTailEntry(props: { turn?: { data?: { get?: (key: string) => unknown } } }) {
    return React.createElement(
      PluginErrorBoundary,
      { title: '小原邮件登录引导加载异常' },
      React.createElement(MailAuthTurnCard, { store, turn: props?.turn }),
    );
  }

  function ToolViewEntry(props: { block?: { meta?: unknown; content?: Array<{ type?: string; text?: string }> }; phase?: string }) {
    return React.createElement(
      PluginErrorBoundary,
      { title: '小原邮件卡片加载异常' },
      React.createElement(MailToolViewCard, {
        store,
        block: props?.block,
        phase: props?.phase,
        showLoginButton: toolShowsLoginButton(),
      }),
    );
  }

  function injectSlot(name: string, setup: () => void | (() => void), optional = false): void {
    try {
      const dispose = ctx.slots!.inject(name, setup);
      if (typeof dispose === 'function') slotDisposers.push(dispose);
    } catch (error) {
      if (!optional) throw error;
    }
  }

  function mountSlots(): void {
    if (mounted || disposed) return;
    mounted = true;
    if (!styleDisposer) styleDisposer = injectMailStyles();

    // The list id addresses the matching keyed `main` slot: the host owns
    // selection, so no private layout call is needed to open the panel.
    injectSlot('sidebar.panellist', () => ctx.slots!.register({
      name: 'sidebar.panellist',
      id: MAIN_PANEL_KEY,
      order: SIDEBAR_ENTRY_ORDER,
      label: '小原邮件',
    }, MailIcon));

    injectSlot('main', () => ctx.slots!.register({
      name: 'main',
      key: MAIN_PANEL_KEY,
    }, MailMain));

    injectSlot('settings.section', () => ctx.slots!.register({
      name: 'settings.section',
      id: MAIN_PANEL_KEY,
      order: SETTINGS_SECTION_ORDER,
      label: '小原邮件',
    }, SettingsSection));

    injectSlot('settings.section.icon', () => ctx.slots!.register({
      name: 'settings.section.icon',
      id: MAIN_PANEL_KEY,
    }, MailIcon), true);

    injectSlot('sidebar.panellist.trailing', () => ctx.slots!.register({
      name: 'sidebar.panellist.trailing',
      id: MAIN_PANEL_KEY,
    }, SidebarTrailingBadge), true);

    injectSlot('conversation.input.left', () => ctx.slots!.register({
      name: 'conversation.input.left',
      id: MAIN_PANEL_KEY,
      order: COMPOSER_CAPSULE_ORDER,
      label: '小原邮件',
    }, CapsuleEntry), true);

    injectSlot('shell.overlay', () => ctx.slots!.register({
      name: 'shell.overlay',
      id: MAIN_PANEL_KEY,
      order: QUICK_OVERLAY_ORDER,
    }, QuickOverlayEntry), true);

    injectSlot('conversation.chat.turnTail', () => {
      const dispose = ctx.slots!.register({
        name: 'conversation.chat.turnTail',
        id: MAIL_AUTH_TURN_KEY,
        order: MAIL_AUTH_TURN_TAIL_ORDER,
      }, AuthTurnTailEntry);
      turnTailReady = true;
      return () => {
        turnTailReady = false;
        if (typeof dispose === 'function') dispose();
      };
    }, true);

    for (const toolName of MAIL_TOOL_NAMES) {
      injectSlot('tool.call.toolview', () => ctx.slots!.register({
        name: 'tool.call.toolview',
        key: toolName,
      }, ToolViewEntry), true);
    }

    // Fetch live /bootstrap immediately after mounting so capsule/overlay confirm
    // absence of legacy dsh-mail conflict before rendering (CORP-DSH-PLAN-051 §4.3).
    void store.refreshBootstrap();
  }

  function unmountSlots(): void {
    if (!mounted) return;
    mounted = false;
    activeInputActions = null;
    activeSessionIdFromCapsule = null;
    lastCapsuleSessionId = null;
    const toDispose = slotDisposers.splice(0).reverse();
    for (const dispose of toDispose) {
      try {
        dispose();
      } catch {
        // Ignore host slot disposal errors.
      }
    }
  }

  function clearRetry(): void {
    if (retryTimer !== null) clearTimeout(retryTimer);
    retryTimer = null;
  }

  function scheduleRetry(): void {
    if (disposed || retryTimer !== null) return;
    const delay = REACHABILITY_RETRY_DELAYS_MS[Math.min(retryAttempt, REACHABILITY_RETRY_DELAYS_MS.length - 1)];
    retryAttempt += 1;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (disposed) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      void refreshAvailability(true);
    }, delay);
  }

  async function refreshAvailability(force = false): Promise<void> {
    if (disposed || checking) return;
    checking = true;
    let reachable = false;
    try {
      const res = await store.apiFetch<AvailabilitySnapshot>(
        force ? '/availability?refresh=1' : '/availability',
      );
      if (disposed) return;
      reachable = res.ok && res.data.visible === true && res.data.reachable === true;
      store.setOffline(!reachable);
      if (reachable) {
        retryAttempt = 0;
        clearRetry();
        mountSlots();
      }
    } finally {
      checking = false;
      if (!disposed && !reachable) scheduleRetry();
    }
  }

  // Fail-closed: zero UI slots or styles until webmail reachability is confirmed.
  void refreshAvailability(false);

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    const onOnline = () => {
      clearRetry();
      void refreshAvailability(true);
    };
    // Never tear down a mounted workspace on a transient browser offline event:
    // the draft may hold the user's only copy of unsaved text.
    const onOffline = () => {
      store.setOffline(true);
      scheduleRetry();
    };
    const onFocus = () => {
      if (mounted && !store.getSnapshot().offline) void store.refreshBootstrap();
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener('focus', onFocus);
    cleanupListeners.push(() => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('focus', onFocus);
    });
  }
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    const onVisibility = () => {
      if (!document.hidden) {
        void refreshAvailability(!mounted || store.getSnapshot().offline);
        if (mounted && !store.getSnapshot().offline) void store.refreshBootstrap();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    cleanupListeners.push(() => {
      document.removeEventListener('visibilitychange', onVisibility);
    });
  }

  const teardown = () => {
    disposed = true;
    activeInputActions = null;
    activeSessionIdFromCapsule = null;
    lastCapsuleSessionId = null;
    clearRetry();
    for (const cleanup of cleanupListeners.splice(0)) {
      try {
        cleanup();
      } catch {
        // Ignore.
      }
    }
    unmountSlots();
    if (styleDisposer) {
      try {
        styleDisposer();
      } catch {
        // Ignore.
      }
      styleDisposer = null;
    }
  };

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => teardown);
  } else if (typeof ctx.on === 'function') {
    ctx.on('dispose', teardown);
  }
}

export {
  App,
  AttachmentLightbox,
  Compose,
  ComposerCapsule,
  DraftsPanel,
  FolderPicker,
  GlobalSearchModal,
  KnowledgeWorkbench,
  MailAuthOnboardingCard,
  MailAuthTurnCard,
  MailList,
  MailToolViewCard,
  QuickOverlay,
  Reader,
  RecallModal,
  RecipientPicker,
  SendJobStatus,
  Settings,
  TemplatesPanel,
  TodayWorkbench,
  mailAuthTurnDefinition,
};
