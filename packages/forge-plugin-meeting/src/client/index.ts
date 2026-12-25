import * as React from 'react';
import { captureAvailable, captureDisplay, connectSocket, createMediasoupDevice } from './adapters.ts';
import { en, zh } from './locales.ts';
import { createMeetingEngine, type MeetingEngine } from './room.ts';
import { ensureStyles } from './styles.ts';
import { MeetingIcon, MeetingPanel, PANEL_ID, type Translate } from './views.ts';

const h = React.createElement;

export const NAMESPACE = 'forge-meeting';
/** Below the skills entry in the list of panels the sidebar offers. */
export const PANEL_ORDER = 3;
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

export function apply(ctx: ClientContext): void {
  const t = ctx.locale.bind(NAMESPACE);
  ctx.effect(() => ctx.locale.register(NAMESPACE, { zh, en }), 'forge-meeting: copy');
  ctx.effect(() => ensureStyles(), 'forge-meeting: styles');
  ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: PANEL_ORDER, label: () => t('title'), locale: NAMESPACE,
  }, (props?: { size?: number }) => h(MeetingIcon, props ?? {}))), 'forge-meeting: sidebar entry');
  ctx.effect(() => ctx.slots.register({
    name: 'main', key: PANEL_ID, locale: NAMESPACE, inject: () => ({ t }),
  }, () => h(MeetingPanel, {
    engine: meetingEngine({
      connect: connectSocket,
      createDevice: createMediasoupDevice,
      displayMedia: captureDisplay,
      captureAvailable,
      openAccountSettings: accountSettingsOpener(ctx),
    }),
    t,
  })), 'forge-meeting: panel');
}
