import * as React from 'react';
import type { MeetingEngine, Snapshot } from './room.ts';
import { MeetingIcon, NoticeView, lobbyStatus, type Translate } from './views.ts';

const h = React.createElement;

/** After the mail capsule among the entries on the left of the conversation input. */
export const CAPSULE_ORDER = 26;
/** After the mail quick view among what the shell's overlay layer holds. */
export const SHARE_BAR_ORDER = 85;

/**
 * Starts a meeting and shares at once: the one gesture the conversation input
 * offers. A meeting already under way is kept, and a share already on is not
 * asked for again. A start that does not reach the meeting shares nothing.
 */
export async function startAndShare(engine: MeetingEngine): Promise<void> {
  if (engine.getSnapshot().phase !== 'in-meeting') await engine.start();
  const state = engine.getSnapshot();
  if (state.phase === 'in-meeting' && !state.localSharing) await engine.share();
}

/** Whether the bar is shown. The capsule and the bar read it together, whichever of them is on the page. */
export interface BarState {
  getOpen(): boolean;
  subscribe(listener: () => void): () => void;
  setOpen(open: boolean): void;
}

export function createBarState(): BarState {
  let open = false;
  const listeners = new Set<() => void>();
  return {
    getOpen: () => open,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setOpen: (value) => {
      open = value;
      for (const listener of listeners) listener();
    },
  };
}

type Tone = 'idle' | 'ok' | 'live' | 'warn';

/** What the capsule says of the meeting, how its dot reads, and whether a press would do anything. */
function capsuleFace(state: Snapshot, t: Translate): { text: string; tone: Tone; disabled: boolean } {
  if (state.phase === 'in-meeting') {
    return state.localSharing
      ? { text: t('capsule.sharing'), tone: 'live', disabled: false }
      : { text: t('capsule.meeting'), tone: 'ok', disabled: false };
  }
  if (state.busy === 'join') return { text: t('capsule.starting'), tone: 'idle', disabled: true };
  if (state.lobby === 'checking') return { text: t('title'), tone: 'idle', disabled: true };
  if (state.lobby !== 'ready') return { text: t('title'), tone: 'warn', disabled: false };
  return { text: t('capsule.share'), tone: 'idle', disabled: false };
}

/** What one press of the capsule does, by where the meeting stands: told apart from the view so that it reads without a render. */
export function pressCapsule(engine: MeetingEngine, bar: BarState): void {
  const state = engine.getSnapshot();
  if (state.phase === 'in-meeting') {
    // The meeting goes on whatever the bar does: a press shows or hides what it says of it.
    bar.setOpen(!bar.getOpen());
    return;
  }
  // Outside a meeting the bar stays up: it says what is being started, or what is missing.
  bar.setOpen(true);
  if (state.lobby === 'ready' && state.busy === '') void startAndShare(engine);
}

export function Capsule({ state, t, expanded, actions }: {
  state: Snapshot;
  t: Translate;
  expanded: boolean;
  actions: { press(): void };
}) {
  const face = capsuleFace(state, t);
  return h('button', {
    type: 'button', className: 'fmeet-capsule', disabled: face.disabled, 'aria-expanded': expanded,
    title: face.text, onClick: actions.press,
  },
  h(MeetingIcon, { size: 14 }),
  h('span', null, face.text),
  h('span', { className: 'fmeet-capsule-dot', 'data-tone': face.tone, 'aria-hidden': true }));
}

/** The capsule on the page: the meeting by the engine, the bar by its own state. */
export function ComposerEntry({ engine, bar, t }: { engine: MeetingEngine; bar: BarState; t: Translate }) {
  const state = React.useSyncExternalStore(engine.subscribe, engine.getSnapshot, engine.getSnapshot);
  const open = React.useSyncExternalStore(bar.subscribe, bar.getOpen, bar.getOpen);
  const asked = React.useRef(false);
  React.useEffect(() => {
    // Who is signed in is asked once here: the capsule must know whether a meeting may start.
    if (asked.current) return;
    asked.current = true;
    if (engine.getSnapshot().phase !== 'in-meeting') void engine.refreshAccount();
  }, [engine]);
  return Capsule({ state, t, expanded: open, actions: { press: () => pressCapsule(engine, bar) } });
}

/** How the meeting stands, in a line: what is shared, what is lost, or that nothing is on yet. */
function barState(state: Snapshot, t: Translate): { text: string; tone: Tone } {
  if (state.busy === 'share') return { text: t('share.starting'), tone: 'idle' };
  if (state.localSharing) return { text: t('stage.mine'), tone: 'live' };
  if (state.connection === 'reconnecting') return { text: t('connection.reconnecting'), tone: 'warn' };
  if (!state.media) return { text: t('stage.unavailable'), tone: 'warn' };
  if (state.sharer !== null) {
    return { text: t('stage.remote', { name: state.sharer.name === '' ? t('people.unnamed') : state.sharer.name }), tone: 'ok' };
  }
  return { text: t('bar.idle'), tone: 'idle' };
}

export interface BarActions {
  copyInvite(): void;
  share(): void;
  /** Outside a meeting: starts one and shares at once. */
  startShare(): void;
  stopShare(): void;
  leave(): void;
  recheck(): void;
  openSettings(): void;
  openPanel(): void;
  close(): void;
}

const compact = 'fmeet-btn fmeet-btn-compact';

/** The bar, as a function of the meeting's state: the meeting in a line, and what may be done about it. */
export function ShareBar({ state, engine, t, canOpenSettings, canOpenPanel, actions }: {
  state: Snapshot;
  engine: MeetingEngine;
  t: Translate;
  canOpenSettings: boolean;
  canOpenPanel: boolean;
  actions: BarActions;
}) {
  const inMeeting = state.phase === 'in-meeting';
  const settled = state.lobby === 'ready' || state.lobby === 'checking';
  const blocked = state.lobby === 'iam-required' || state.lobby === 'config-incomplete' || state.lobby === 'host-unavailable' || state.lobby === 'forbidden';
  const status: { text: string; tone: Tone } = inMeeting
    ? barState(state, t)
    : { text: lobbyStatus(state, t), tone: settled ? 'idle' : 'warn' };
  const shareDisabled = state.busy !== '' || !state.media || state.connection !== 'connected';
  return h('div', { className: 'fmeet-sharebar', role: 'dialog', 'aria-label': t('title') },
    h('div', { className: 'fmeet-bar-head' },
      h(MeetingIcon, { size: 16 }),
      h('span', { className: 'fmeet-bar-title' }, t('title')),
      inMeeting
        ? h('span', { className: 'fmeet-bar-code' }, `${t('room.code')} `, h('span', { className: 'fmeet-code' }, state.roomId ?? ''))
        : null,
      h('span', { className: 'fmeet-capsule-dot', 'data-tone': status.tone, 'aria-hidden': true }),
      h('span', { className: 'fmeet-bar-state' + (status.tone === 'warn' ? ' fmeet-status-warning' : ''), role: 'status' }, status.text),
      h('span', { className: 'fmeet-space' }),
      h('button', { type: 'button', className: 'fmeet-bar-close', 'aria-label': t('bar.close'), title: t('bar.close'), onClick: actions.close }, '×'),
    ),
    h(NoticeView, { notice: state.notice, t }),
    inMeeting && state.invite === 'manual'
      ? h('div', { className: 'fmeet-bar-manual' },
        h('p', { className: 'fmeet-hint' }, t('copy.manual')),
        h('input', {
          className: 'fmeet-input', readOnly: true, value: engine.inviteLink(), 'aria-label': t('copy.manual.label'),
          onFocus: (event: React.FocusEvent<HTMLInputElement>) => event.currentTarget.select(),
        }))
      : null,
    inMeeting
      ? h('p', { className: 'fmeet-hint' }, t('bar.hint'))
      : null,
    h('div', { className: 'fmeet-bar-actions' },
      inMeeting
        ? h('button', { type: 'button', className: compact, onClick: actions.copyInvite },
          state.invite === 'copied' ? t('copy.copied') : t('copy.invite'))
        : null,
      inMeeting && state.localSharing
        ? h('button', { type: 'button', className: compact, disabled: state.busy === 'share', onClick: actions.stopShare }, t('share.stop'))
        : null,
      inMeeting && !state.localSharing
        ? h('button', { type: 'button', className: `${compact} fmeet-btn-primary`, disabled: shareDisabled, onClick: actions.share },
          state.busy === 'share' ? t('share.starting') : t('share.start'))
        : null,
      inMeeting
        ? h('button', { type: 'button', className: compact, onClick: actions.leave }, t('leave'))
        : null,
      !inMeeting && state.lobby === 'iam-required' && canOpenSettings
        ? h('button', { type: 'button', className: compact, onClick: actions.openSettings }, t('action.open-settings'))
        : null,
      !inMeeting && blocked
        ? h('button', { type: 'button', className: compact, onClick: actions.recheck }, t('lobby.recheck'))
        : null,
      !inMeeting && state.lobby === 'ready'
        ? h('button', { type: 'button', className: `${compact} fmeet-btn-primary`, disabled: state.busy !== '', onClick: actions.startShare }, t('capsule.share'))
        : null,
      canOpenPanel
        ? h('button', { type: 'button', className: compact, onClick: actions.openPanel }, t('bar.open-panel'))
        : null,
    ));
}

/** The bar in the shell's overlay layer: nothing while it is closed; Escape closes it, and only then is the key listened for. */
export function ShareBarLayer({ engine, bar, t, openPanel }: {
  engine: MeetingEngine;
  bar: BarState;
  t: Translate;
  openPanel?: () => void;
}) {
  const state = React.useSyncExternalStore(engine.subscribe, engine.getSnapshot, engine.getSnapshot);
  const open = React.useSyncExternalStore(bar.subscribe, bar.getOpen, bar.getOpen);
  React.useEffect(() => {
    if (!open || typeof document === 'undefined') return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') bar.setOpen(false);
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open, bar]);
  if (!open) return null;
  return h('div', { className: 'fmeet-bar-layer' }, ShareBar({
    state, engine, t,
    canOpenSettings: engine.openAccountSettings !== undefined,
    canOpenPanel: openPanel !== undefined,
    actions: {
      copyInvite: () => { void engine.copyInvite(); },
      share: () => { void engine.share(); },
      startShare: () => { void startAndShare(engine); },
      stopShare: () => { void engine.stopShare(); },
      // Leaving from the bar ends what the bar was opened for.
      leave: () => { bar.setOpen(false); void engine.leave(); },
      recheck: () => { void engine.refreshAccount(); },
      openSettings: () => { engine.openAccountSettings?.(); },
      openPanel: () => { openPanel?.(); },
      close: () => { bar.setOpen(false); },
    },
  }));
}
