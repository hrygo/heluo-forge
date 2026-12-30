import * as React from 'react';
import { resolveQuickOverlayLayout } from '@heluo/forge-ui/patterns';
import { isImeEvent } from '@heluo/forge-ui/runtime';
import type { MeetingEngine, Snapshot } from './room.ts';
import { Dot, NoticeView, meetingTitleOf, shareButtonState, type Tone, type Translate } from './views.ts';

const h = React.createElement;

/** After the mail capsule among the entries on the left of the conversation input. */
export const CAPSULE_ORDER = 26;
/** After the mail quick view among what the shell's overlay layer holds. */
export const SHARE_BAR_ORDER = 85;
/** Clear vertical gap between the floating bar and the anchored capsule. */
const ANCHOR_GAP = 12;
const VIEWPORT_MARGIN = 12;
const BAR_MAX_WIDTH = 360;

export interface AnchorRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** Whether the bar is shown, and where its capsule sits. The capsule and the bar read it together. */
export interface BarState {
  getOpen(): boolean;
  getAnchor(): AnchorRect | null;
  subscribe(listener: () => void): () => void;
  setOpen(open: boolean): void;
  setAnchor(anchor: AnchorRect | null): void;
}

export function createBarState(): BarState {
  let open = false;
  let anchor: AnchorRect | null = null;
  const listeners = new Set<() => void>();
  const notify = () => { for (const listener of [...listeners]) listener(); };
  return {
    getOpen: () => open,
    getAnchor: () => anchor,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setOpen: (value) => {
      if (open === value) return;
      open = value;
      notify();
    },
    setAnchor: (value) => {
      anchor = value;
      notify();
    },
  };
}

/**
 * What the capsule shows while a meeting is active: only the two live states
 * (`参会中` or `共享中`). Outside a meeting, the composer shows nothing; lobby
 * onboarding stays inside the meeting panel itself.
 */
function capsuleFace(state: Snapshot, t: Translate): { text: string; tone: Tone } | null {
  if (state.phase !== 'in-meeting') return null;
  return state.localSharing
    ? { text: t('capsule.sharing'), tone: 'live' }
    : { text: t('capsule.meeting'), tone: 'ok' };
}

/** What one press of the active status capsule does: toggles the floating meeting control bar. */
export function pressCapsule(engine: MeetingEngine, bar: BarState): void {
  if (engine.getSnapshot().phase !== 'in-meeting') {
    bar.setOpen(false);
    return;
  }
  bar.setOpen(!bar.getOpen());
}

/** A cross, drawn the way the Host's icons are: a stroke in the colour around it. */
export function CloseIcon() {
  return h('svg', {
    viewBox: '0 0 16 16', width: 14, height: 14, fill: 'none', stroke: 'currentColor', strokeWidth: 1.5,
    strokeLinecap: 'round', 'aria-hidden': true, focusable: false,
  }, h('path', { d: 'M4 4l8 8M12 4l-8 8' }));
}

export function Capsule({ state, t, expanded, buttonRef, actions }: {
  state: Snapshot;
  t: Translate;
  expanded: boolean;
  buttonRef?: React.RefObject<HTMLButtonElement | null>;
  actions: { press(): void };
}) {
  const face = capsuleFace(state, t);
  if (face === null) return null;
  // The capsule is rendered outside the panel: it carries the scope the framework's tokens are defined on.
  return h('button', {
    ref: buttonRef,
    type: 'button',
    className: 'fui-scope fmeet-capsule',
    'aria-expanded': expanded,
    title: face.text,
    onClick: actions.press,
  },
  h(Dot, { tone: face.tone }),
  h('span', null, face.text));
}

/** The status capsule on the conversation input bar: visible only while in a meeting. */
export function ComposerEntry({ engine, bar, t }: { engine: MeetingEngine; bar: BarState; t: Translate }) {
  const state = React.useSyncExternalStore(engine.subscribe, engine.getSnapshot, engine.getSnapshot);
  const open = React.useSyncExternalStore(bar.subscribe, bar.getOpen, bar.getOpen);
  const buttonRef = React.useRef<HTMLButtonElement | null>(null);

  const measure = React.useCallback(() => {
    const node = buttonRef.current;
    if (node === null || typeof node.getBoundingClientRect !== 'function') return;
    const rect = node.getBoundingClientRect();
    bar.setAnchor({ left: rect.left, top: rect.top, width: rect.width, height: rect.height });
  }, [bar]);

  React.useEffect(() => {
    if (state.phase !== 'in-meeting' && open) bar.setOpen(false);
  }, [state.phase, open, bar]);

  React.useEffect(() => {
    if (!open || state.phase !== 'in-meeting' || typeof window === 'undefined') return;
    measure();
    const onChange = () => measure();
    window.addEventListener('resize', onChange);
    window.addEventListener('scroll', onChange, true);
    return () => {
      window.removeEventListener('resize', onChange);
      window.removeEventListener('scroll', onChange, true);
    };
  }, [open, state.phase, measure]);

  return Capsule({
    state,
    t,
    expanded: open,
    buttonRef,
    actions: {
      press: () => {
        measure();
        pressCapsule(engine, bar);
      },
    },
  });
}

export interface BarActions {
  copyInvite(): void;
  copyCode(): void;
  share(): void;
  stopShare(): void;
  leave(): void;
  close(): void;
}

/** The compact floating meeting bar above the active status capsule: strictly two states (`参会中` / `共享中`). */
export function ShareBar({ state, engine, t, actions, maxHeight, style }: {
  state: Snapshot;
  engine: MeetingEngine;
  t: Translate;
  actions: BarActions;
  /** The most the bar may take of the window, from the framework's budget; beyond it the bar scrolls. */
  maxHeight?: number;
  style?: React.CSSProperties;
}) {
  if (state.phase !== 'in-meeting') return null;
  const isSharing = state.localSharing;
  const statusTone: Tone = isSharing ? 'live' : 'ok';
  const statusText = isSharing ? t('capsule.sharing') : t('capsule.meeting');
  const shareAction = shareButtonState(state, t);
  const mergedStyle: React.CSSProperties = {
    ...style,
    ...(maxHeight === undefined ? undefined : { maxHeight: `${maxHeight}px` }),
  };
  return h('div', {
    className: 'fmeet-sharebar', role: 'dialog', 'aria-modal': 'false', 'aria-label': t('title'),
    style: Object.keys(mergedStyle).length === 0 ? undefined : mergedStyle,
  },
    h('div', { className: 'fmeet-bar-head' },
      h('span', { className: 'fmeet-bar-status', role: 'status' },
        h(Dot, { tone: statusTone }),
        h('span', null, statusText)),
      h('button', {
        type: 'button', className: 'fmeet-bar-code',
        title: t('copy.code.title'), onClick: actions.copyCode,
      }, state.invite === 'code-copied' ? t('copy.code.copied') : (state.roomId ?? '')),
      h('button', {
        type: 'button', className: 'fmeet-bar-link', onClick: actions.copyInvite,
      }, state.invite === 'copied' ? t('copy.copied') : t('copy.invite')),
      h('span', { className: 'fmeet-space' }),
      h('button', {
        type: 'button', className: 'fmeet-btn fmeet-btn-sm fmeet-btn-icon',
        'aria-label': t('bar.close'), title: t('bar.close'), onClick: actions.close,
      }, h(CloseIcon))),
    h('div', { className: 'fmeet-bar-body' },
      h('p', { className: 'fmeet-bar-title' }, meetingTitleOf(state, t)),
      h(NoticeView, { notice: state.notice, t }),
      state.invite === 'manual'
        ? h('div', { className: 'fmeet-manual' },
          h('p', { className: 'fmeet-hint' }, t('copy.manual')),
          h('textarea', {
            className: 'fmeet-manual-text', readOnly: true, rows: 3,
            value: engine.inviteText(), 'aria-label': t('copy.manual.label'),
            onFocus: (event: React.FocusEvent<HTMLTextAreaElement>) => event.currentTarget.select(),
          }))
        : null,
      h('div', { className: 'fmeet-bar-actions' },
        isSharing
          ? h('button', { type: 'button', className: 'fmeet-btn fmeet-btn-sm fmeet-btn-danger-quiet', disabled: state.busy === 'share', onClick: actions.stopShare }, t('share.stop'))
          : h('button', { type: 'button', className: 'fmeet-btn fmeet-btn-sm fmeet-btn-primary', disabled: shareAction.disabled, onClick: actions.share }, shareAction.label),
        h('button', { type: 'button', className: 'fmeet-btn fmeet-btn-sm fmeet-btn-quiet', onClick: actions.leave }, t('bar.leave')))));
}

/** The height the bar's budget is worked out for: the window's, or a usual one where there is no window. */
function windowSize(): { width: number; height: number } {
  if (typeof window === 'undefined') return { width: 1280, height: 720 };
  return {
    width: Number.isFinite(window.innerWidth) ? window.innerWidth : 1280,
    height: Number.isFinite(window.innerHeight) ? window.innerHeight : 720,
  };
}

/** Computes anchored coordinates so the floating card sits cleanly 12px above the capsule without overlapping the composer. */
function anchorPosition(anchor: AnchorRect | null, viewport: { width: number; height: number }): React.CSSProperties | undefined {
  if (anchor === null) return undefined;
  const maxLeft = Math.max(VIEWPORT_MARGIN, viewport.width - Math.min(BAR_MAX_WIDTH, viewport.width - VIEWPORT_MARGIN * 2) - VIEWPORT_MARGIN);
  const left = Math.round(Math.min(Math.max(VIEWPORT_MARGIN, anchor.left), maxLeft));
  const bottom = Math.round(Math.max(VIEWPORT_MARGIN, viewport.height - anchor.top + ANCHOR_GAP));
  return { position: 'fixed', left: `${left}px`, bottom: `${bottom}px` };
}

/**
 * The floating bar in the shell's overlay layer: nothing while closed or
 * outside a meeting. Open, it stays 12px above the capsule, keeps to the
 * framework's height budget, and closes on Escape (ignoring IME events).
 */
export function ShareBarLayer({ engine, bar, t }: {
  engine: MeetingEngine;
  bar: BarState;
  t: Translate;
}) {
  const state = React.useSyncExternalStore(engine.subscribe, engine.getSnapshot, engine.getSnapshot);
  const open = React.useSyncExternalStore(bar.subscribe, bar.getOpen, bar.getOpen);
  const anchor = React.useSyncExternalStore(bar.subscribe, bar.getAnchor, bar.getAnchor);
  const [viewport, setViewport] = React.useState(windowSize);

  React.useEffect(() => {
    if (!open || typeof window === 'undefined') return;
    const onResize = () => setViewport(windowSize());
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
    };
  }, [open]);

  React.useEffect(() => {
    if (!open || typeof document === 'undefined') return;
    const onKey = (event: KeyboardEvent) => {
      // A key of an input method is not for the bar.
      if (isImeEvent(event)) return;
      if (event.key === 'Escape') bar.setOpen(false);
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open, bar]);

  if (!open || state.phase !== 'in-meeting') return null;
  const layout = resolveQuickOverlayLayout(viewport.height, state.notice === null ? 0 : 1);
  return h('div', { className: 'fui-scope fmeet-bar-layer', 'data-tier': layout.tier },
    h(ShareBar, {
      state,
      engine,
      t,
      maxHeight: layout.maxHeight,
      style: anchorPosition(anchor, viewport),
      actions: {
        copyInvite: () => { void engine.copyInvite(); },
        copyCode: () => { void engine.copyCode(); },
        share: () => { void engine.share(); },
        stopShare: () => { void engine.stopShare(); },
        // Leaving from the bar ends what the bar was opened for.
        leave: () => { bar.setOpen(false); void engine.leave(); },
        close: () => { bar.setOpen(false); },
      },
    }));
}
