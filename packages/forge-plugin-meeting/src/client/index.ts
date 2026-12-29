import * as React from 'react';
import { injectPluginStyles, PluginErrorBoundary } from '@heluo/forge-ui/runtime';
import fuiPatternsCss from '@heluo/forge-ui/patterns.css';
import fuiTokensCss from '@heluo/forge-ui/tokens.css';
import { captureAvailable, captureDisplay, connectSocket, createMediasoupDevice } from './adapters.ts';
import {
  CAPSULE_ORDER, Capsule, CloseIcon, ComposerEntry, SHARE_BAR_ORDER, ShareBar, ShareBarLayer, createBarState, pressCapsule, startAndShare,
} from './composer.ts';
import { en, zh } from './locales.ts';
import { createMeetingEngine, type MeetingEngine } from './room.ts';
import stylesCss from './styles.css';
import {
  InMeetingView, Lobby, LobbyView, MeetingIcon, MeetingPanel, MeetingTopbar, PANEL_ID, Room, Stage, type Translate, lobbyStatus, noticeBanner,
} from './views.ts';

const h = React.createElement;

export const PLUGIN_ID = '@heluo/forge-plugin-meeting';
/** The stylesheet's name on the page: the plugin's own under the Host's convention. */
export const STYLE_PLUGIN_CSS = '@heluo/forge-plugin-meeting/client.css';
export const NAMESPACE = 'forge-meeting';
/** Below the skills entry in the list of panels the sidebar offers. */
export const SIDEBAR_PANEL_ORDER = 3;
export const inject = ['slots', 'locale'];
/** The settings section of the enterprise account, as the base's IAM plugin registers it. */
const ACCOUNT_SECTION = 'forge-iam';

export interface ClientContext {
  locale: {
    bind(namespace: string): Translate;
    register(namespace: string, dictionaries: { zh: Record<string, string>; en: Record<string, string> }): unknown;
  };
  slots: {
    inject(name: string, listener: () => unknown): unknown;
    register(meta: Record<string, unknown>, component: unknown): unknown;
  };
  effect(register: () => unknown, label?: string): unknown;
  get?(name: string): unknown;
  readonly settings?: unknown;
}

let shared: MeetingEngine | null = null;

/** The one meeting of this page. It outlives the panel: back in the conversation the connection and the share go on, and the panel shows them again on return. */
export function meetingEngine(options: Parameters<typeof createMeetingEngine>[0]): MeetingEngine {
  if (shared === null) shared = createMeetingEngine(options);
  return shared;
}

/**
 * The one stylesheet of the plugin on the page: the framework's token layer
 * and its pattern styles, then the plugin's own rules. What takes it down
 * again is returned only by the call that put it up, so a second copy of the
 * plugin mounted beside the first never removes what it does not own.
 */
export function injectMeetingStyles(): (() => void) | null {
  return injectPluginStyles(PLUGIN_ID, STYLE_PLUGIN_CSS, [fuiTokensCss, fuiPatternsCss, stylesCss].join('\n'));
}

/**
 * Opens the enterprise account's section of the settings, when the Host has a
 * settings service to open it with. The strict context throws on a service
 * read that was not declared, so the probes stay in `try`.
 */
export function accountSettingsOpener(ctx: ClientContext): (() => void) | undefined {
  const candidates: unknown[] = [];
  try {
    const service = typeof ctx.get === 'function' ? ctx.get('settings') : null;
    if (service !== null && typeof service === 'object') candidates.push(service);
    if (ctx.settings !== null && typeof ctx.settings === 'object') candidates.push(ctx.settings);
  } catch {
    // No settings service here: the message alone still says where to sign in.
  }
  for (const candidate of candidates) {
    for (const method of ['openSection', 'selectSection'] as const) {
      const open = (candidate as Record<string, unknown>)[method];
      if (typeof open === 'function') {
        return () => {
          try {
            (open as (id: string) => void).call(candidate, ACCOUNT_SECTION);
          } catch {
            // The Host did not take the section: opening settings is a best effort.
          }
        };
      }
    }
  }
  return undefined;
}

/**
 * Opens the meeting's panel in the main area, when the Host has a layout
 * service to select it with; the bar offers the panel only when it can.
 */
function panelOpener(ctx: ClientContext): (() => void) | undefined {
  let layout: unknown = null;
  try {
    layout = typeof ctx.get === 'function' ? ctx.get('layout') : null;
  } catch {
    // No layout service here: the bar does without the panel.
  }
  if (layout === null || typeof layout !== 'object') return undefined;
  const select = (layout as Record<string, unknown>).selectPanel;
  if (typeof select !== 'function') return undefined;
  return () => {
    try {
      (select as (id: string) => void).call(layout, PANEL_ID);
    } catch {
      // The Host did not select the panel: opening it is a best effort.
    }
  };
}

export function apply(ctx: ClientContext): void {
  const t = ctx.locale.bind(NAMESPACE);
  const engine = meetingEngine({
    connect: connectSocket,
    createDevice: createMediasoupDevice,
    displayMedia: captureDisplay,
    captureAvailable,
    openAccountSettings: accountSettingsOpener(ctx),
  });
  // Whether the bar over the conversation input is up: the capsule and the bar read it together.
  const bar = createBarState();
  const openPanel = panelOpener(ctx);
  // A trouble in one of the places the plugin fills is said there, and leaves the rest of the page as it was.
  const guarded = (what: string, component: (props: Record<string, unknown>) => React.ReactElement) =>
    (props: Record<string, unknown>) => h(PluginErrorBoundary, { title: what }, component(props));
  // A place the Host may not offer is tried for: without that slot the meeting has no entry there, and nothing else changes.
  const optional = (name: string, register: () => unknown, label: string) => ctx.effect(() => {
    try {
      return ctx.slots.inject(name, register);
    } catch {
      return undefined;
    }
  }, label);
  ctx.effect(() => ctx.locale.register(NAMESPACE, { zh, en }), 'forge-meeting: copy');
  ctx.effect(() => injectMeetingStyles() ?? (() => undefined), 'forge-meeting: styles');
  ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: SIDEBAR_PANEL_ORDER, label: () => t('title'), locale: NAMESPACE,
  }, (props?: { size?: number }) => h(MeetingIcon, props ?? {}))), 'forge-meeting: sidebar entry');
  // The conversation input's entry: one press starts a meeting and shares a screen.
  optional('conversation.input.left', () => ctx.slots.register({
    name: 'conversation.input.left', id: PANEL_ID, order: CAPSULE_ORDER, label: () => t('capsule.share'), locale: NAMESPACE,
  }, guarded(t('title'), () => h(ComposerEntry, { engine, bar, t }))), 'forge-meeting: conversation entry');
  // What the press leads to, and the meeting while it lasts: a bar over the input, in the shell's overlay.
  optional('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: PANEL_ID, order: SHARE_BAR_ORDER,
  }, guarded(t('error.boundary'), () => h(ShareBarLayer, { engine, bar, t, openPanel }))), 'forge-meeting: share bar');
  ctx.effect(() => ctx.slots.register({
    name: 'main', key: PANEL_ID, locale: NAMESPACE, inject: () => ({ t }),
  }, guarded(t('error.boundary'), () => h(MeetingPanel, { engine, t }))), 'forge-meeting: panel');
}

export {
  CAPSULE_ORDER,
  Capsule,
  CloseIcon,
  ComposerEntry,
  InMeetingView,
  Lobby,
  LobbyView,
  MeetingIcon,
  MeetingPanel,
  MeetingTopbar,
  PANEL_ID,
  Room,
  SHARE_BAR_ORDER,
  ShareBar,
  ShareBarLayer,
  Stage,
  createBarState,
  lobbyStatus,
  noticeBanner,
  pressCapsule,
  startAndShare,
};
