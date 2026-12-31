import * as React from 'react';
import { CountText, PluginPageShell, WorkspaceState, type BannerItem, type WorkspaceStateKind } from '@heluo/forge-ui/patterns';
import { isImeEvent } from '@heluo/forge-ui/runtime';
import type { MeetingPopout } from './popout.ts';
import { parseRoomInput } from './protocol.ts';
import type { MeetingEngine, Notice, Snapshot } from './room.ts';

const h = React.createElement;

/** The panel of the sidebar entry; the slot's key. */
export const PANEL_ID = 'meeting';
/** Show participant search when a meeting gets larger than a small huddle. */
const PEOPLE_SEARCH_THRESHOLD = 10;

/** A screen with a picture being sent: what the sidebar shows for the meeting. */
export function MeetingIcon({ size = 16 }: { size?: number }) {
  return h('svg', {
    viewBox: '0 0 16 16', width: size, height: size, fill: 'none', stroke: 'currentColor', strokeWidth: 1.4,
    strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: false,
  },
  h('rect', { x: 1.5, y: 2.5, width: 13, height: 9, rx: 1.5 }),
  h('path', { d: 'M5.5 13.5h5' }),
  h('path', { d: 'M6.5 5.5l3.5 1.75L6.5 9z', fill: 'currentColor', stroke: 'none' }));
}

function CopyIcon({ size = 13 }: { size?: number }) {
  return h('svg', {
    viewBox: '0 0 16 16', width: size, height: size, fill: 'none', stroke: 'currentColor', strokeWidth: 1.4,
    strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: false,
  },
  h('rect', { x: 5.5, y: 5.5, width: 8, height: 8, rx: 1.5 }),
  h('path', { d: 'M3.5 10.5H3a1.5 1.5 0 0 1-1.5-1.5V3A1.5 1.5 0 0 1 3 1.5h6A1.5 1.5 0 0 1 10.5 3v.5' }));
}

function PeopleIcon({ size = 13 }: { size?: number }) {
  return h('svg', {
    viewBox: '0 0 16 16', width: size, height: size, fill: 'none', stroke: 'currentColor', strokeWidth: 1.4,
    strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: false,
  },
  h('circle', { cx: 6, cy: 5.2, r: 2.2 }),
  h('path', { d: 'M2 13c0-2 1.8-3.4 4-3.4s4 1.4 4 3.4' }),
  h('path', { d: 'M10.5 3.6a2 2 0 0 1 0 3.7M12 10c1.2.4 2 1.3 2 2.7' }));
}

function ChevronRightIcon({ size = 14 }: { size?: number }) {
  return h('svg', {
    viewBox: '0 0 16 16', width: size, height: size, fill: 'none', stroke: 'currentColor', strokeWidth: 1.5,
    strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: false,
  }, h('path', { d: 'M6 3.5l4.5 4.5L6 12.5' }));
}

function UserOutlineIcon({ size = 28 }: { size?: number }) {
  return h('svg', {
    viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', strokeWidth: 1.5,
    strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: false,
  },
  h('circle', { cx: 12, cy: 12, r: 9 }),
  h('circle', { cx: 12, cy: 9.5, r: 3 }),
  h('path', { d: 'M6.8 18.2a5.5 5.5 0 0 1 10.4 0' }));
}

function FullscreenIcon({ size = 13 }: { size?: number }) {
  return h('svg', {
    viewBox: '0 0 16 16', width: size, height: size, fill: 'none', stroke: 'currentColor', strokeWidth: 1.4,
    strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: false,
  },
  h('path', { d: 'M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10' }));
}

function ExitFullscreenIcon({ size = 13 }: { size?: number }) {
  return h('svg', {
    viewBox: '0 0 16 16', width: size, height: size, fill: 'none', stroke: 'currentColor', strokeWidth: 1.4,
    strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: false,
  },
  h('path', { d: 'M6 2.5V6H2.5M10 2.5V6h3.5M13.5 10H10v3.5M2.5 10H6v3.5' }));
}

function PopoutIcon({ size = 13 }: { size?: number }) {
  return h('svg', {
    viewBox: '0 0 16 16', width: size, height: size, fill: 'none', stroke: 'currentColor', strokeWidth: 1.4,
    strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: false,
  },
  h('path', { d: 'M7 3.5H3.5a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V9' }),
  h('path', { d: 'M9.5 2.5h4v4M13.5 2.5L7.5 8.5' }));
}

/** Whether a DOM element is currently in native fullscreen in its owning document. */
export function isElementFullscreen(el: Element | null): boolean {
  if (el === null) return false;
  return el.ownerDocument?.fullscreenElement === el;
}

/**
 * Toggle native fullscreen on `target`; if the platform or host refuses it,
 * run `fallback` (CSS stage-fill) so the button always works.
 */
export async function toggleElementFullscreen(target: Element | null, fallback: () => void): Promise<void> {
  if (target === null) {
    fallback();
    return;
  }
  const doc = target.ownerDocument;
  if (doc?.fullscreenElement === target && typeof doc.exitFullscreen === 'function') {
    try {
      await doc.exitFullscreen();
    } catch {
      fallback();
    }
    return;
  }
  if (typeof target.requestFullscreen === 'function') {
    try {
      await target.requestFullscreen();
      return;
    } catch {
      // Fall back to in-window fill when native fullscreen is denied or unsupported.
    }
  }
  fallback();
}

/** What the lobby says about itself: the employee when one is proved, otherwise why no meeting can start. */
export function lobbyStatus(state: Snapshot, t: Translate): string {
  if (state.lobby === 'ready') return t('lobby.account', { name: state.account ?? '' });
  return t(`lobby.${state.lobby}`);
}

/** The Host's translate for this plugin's namespace: a key of the dictionaries, with `{name}` placeholders filled from `params`. */
export type Translate = (key: string, params?: Record<string, unknown>) => string;

export function NoticeView({ notice, t }: { notice: Notice | null; t: Translate }) {
  if (notice === null) return null;
  return h('p', {
    className: `fmeet-notice fmeet-notice-${notice.tone}`,
    role: notice.tone === 'error' ? 'alert' : 'status',
  }, t(`notice.${notice.code}`, notice.params));
}

/** The notice as one line for the page shell's banner place, under its top bar; nothing is said, nothing shows. */
export function noticeBanner(notice: Notice | null, t: Translate): BannerItem | null {
  if (notice === null) return null;
  return {
    id: notice.code,
    level: notice.tone === 'error' ? 'p2' : 'p4',
    message: t(`notice.${notice.code}`, notice.params),
  };
}

/** The status dot, by how things stand. */
export type Tone = 'idle' | 'ok' | 'live' | 'warn';

export function Dot({ tone }: { tone: Tone }) {
  return h('span', { className: 'fmeet-dot', 'data-tone': tone, 'aria-hidden': true });
}

/** How the page says a lobby that can neither start nor join a meeting is held up; null when nothing holds it up. */
function blockedKind(lobby: Snapshot['lobby']): WorkspaceStateKind | null {
  switch (lobby) {
    case 'iam-required': return 'auth-required';
    case 'config-incomplete': return 'unavailable';
    case 'host-unavailable': return 'degraded';
    case 'forbidden': return 'error';
    default: return null;
  }
}

/** Whether the lobby lets a meeting start or be joined. */
function lobbyBlocked(state: Snapshot): boolean {
  return blockedKind(state.lobby) !== null;
}

/** Label and disabled flag for the share action across panel and overlay. */
export function shareButtonState(state: Snapshot, t: Translate): { label: string; disabled: boolean } {
  if (state.busy === 'share') return { label: t('share.starting'), disabled: true };
  if (state.connection === 'reconnecting') return { label: t('connection.reconnecting'), disabled: true };
  if (!state.media) {
    const unavailable = state.notice?.code === 'MEETING_MEDIA_UNAVAILABLE';
    return { label: unavailable ? t('stage.unavailable') : t('share.preparing'), disabled: true };
  }
  return { label: t('share.start'), disabled: state.busy !== '' };
}

/** The resolved title shown for an active meeting. */
export function meetingTitleOf(state: Snapshot, t: Translate): string {
  const title = state.meetingTitle.trim();
  return title !== '' ? title : t('title');
}

function imeEnterGuard(event: React.KeyboardEvent<HTMLInputElement>): void {
  if (event.key === 'Enter' && isImeEvent(event.nativeEvent)) event.preventDefault();
}

interface LobbyActions {
  setTopic(value: string): void;
  setCode(value: string): void;
  toggleTopic(): void;
  start(): void;
  join(): void;
  recheck(): void;
  openSettings(): void;
}

/** The lobby, as a focused single-column flow: one primary Start action with optional custom topic, and a smart single-line Join box. */
export function Lobby({ state, t, topic, code, showTopic = false, canOpenSettings, actions }: {
  state: Snapshot;
  t: Translate;
  topic: string;
  code: string;
  showTopic?: boolean;
  canOpenSettings: boolean;
  actions: LobbyActions;
}) {
  if (state.lobby === 'checking') {
    return h('div', { className: 'fmeet-state' },
      h('p', { className: 'fmeet-checking', role: 'status' }, t('lobby.checking')));
  }
  const kind = blockedKind(state.lobby);
  if (kind !== null) {
    // Nothing can start until what is missing is there: a quiet monochrome state says what, and the way past it.
    return h('div', { className: 'fmeet-state' },
      h('div', { className: 'fmeet-state-card' },
        h('span', { className: 'fmeet-state-icon' }, h(UserOutlineIcon, { size: 32 })),
        h(WorkspaceState, {
          kind,
          title: lobbyStatus(state, t),
          action: h('div', { className: 'fmeet-actions fmeet-state-actions' },
            state.lobby === 'iam-required' && canOpenSettings
              ? h('button', { type: 'button', className: 'fmeet-btn fmeet-btn-primary', onClick: actions.openSettings }, t('action.open-settings'))
              : null,
            h('button', { type: 'button', className: 'fmeet-btn', onClick: actions.recheck }, t('lobby.recheck'))),
        })));
  }
  const busy = state.busy !== '';
  const canStart = !busy && state.lobby === 'ready';
  const parsed = parseRoomInput(code);
  const canJoin = canStart && parsed.ok;
  const accountName = state.account ?? '';
  const defaultMeetingTitle = t('lobby.defaultTitle', { name: accountName });

  return h('div', { className: 'fmeet-lobby-wrap' },
    h('div', { className: 'fmeet-lobby' },
      h('div', { className: 'fmeet-hero' },
        h('h2', { className: 'fmeet-hero-title' }, t('title')),
        h('p', { className: 'fmeet-hero-sub' }, t('lobby.subtitle', { name: accountName }))),
      h('form', {
        className: 'fmeet-start-form',
        onSubmit: (event: React.FormEvent) => { event.preventDefault(); if (canStart) actions.start(); },
      },
        showTopic
          ? h('input', {
            className: 'fmeet-input', value: topic, maxLength: 60, disabled: busy,
            'aria-label': t('lobby.topic.label'), placeholder: defaultMeetingTitle,
            onChange: (event: React.ChangeEvent<HTMLInputElement>) => actions.setTopic(event.currentTarget.value),
            onKeyDown: imeEnterGuard,
          })
          : null,
        h('button', { type: 'submit', className: 'fmeet-btn fmeet-btn-primary fmeet-btn-lg fmeet-start-btn', disabled: !canStart },
          state.busy === 'join' ? t('joining') : t('start.button')),
        h('button', {
          type: 'button', className: 'fmeet-link-btn', disabled: busy, 'aria-expanded': showTopic, onClick: actions.toggleTopic,
        }, showTopic ? t('lobby.topic.hide') : t('lobby.topic.add'))),
      h('div', { className: 'fmeet-divider', 'aria-hidden': true },
        h('span', { className: 'fmeet-divider-line' }),
        h('span', { className: 'fmeet-divider-text' }, t('lobby.divider')),
        h('span', { className: 'fmeet-divider-line' })),
      h('form', {
        className: 'fmeet-join-row',
        onSubmit: (event: React.FormEvent) => { event.preventDefault(); if (canJoin) actions.join(); },
      },
        h('input', {
          className: 'fmeet-join-input', value: code, autoComplete: 'off', spellCheck: false, disabled: busy,
          'aria-label': t('join.input'), placeholder: t('join.input'),
          onChange: (event: React.ChangeEvent<HTMLInputElement>) => actions.setCode(event.currentTarget.value),
          onKeyDown: imeEnterGuard,
        }),
        h('button', { type: 'submit', className: 'fmeet-btn fmeet-btn-sm fmeet-join-btn', disabled: !canJoin }, t('join.button')))));
}

/** The lobby with what the person typed, kept until the meeting is joined. */
export function LobbyView({ state, engine, t }: { state: Snapshot; engine: MeetingEngine; t: Translate }) {
  const [topic, setTopic] = React.useState('');
  const [showTopic, setShowTopic] = React.useState(false);
  const [code, setCode] = React.useState('');
  const defaultTitle = t('lobby.defaultTitle', { name: state.account ?? '' });
  return Lobby({
    state, t, topic, code, showTopic, canOpenSettings: engine.openAccountSettings !== undefined,
    actions: {
      setTopic,
      setCode,
      toggleTopic: () => setShowTopic((shown) => {
        if (!shown && topic.trim() === '') setTopic(defaultTitle);
        return !shown;
      }),
      start: () => { void engine.start(showTopic ? topic : ''); },
      join: () => { void engine.join(code); },
      recheck: () => { void engine.refreshAccount(); },
      openSettings: () => engine.openAccountSettings?.(),
    },
  });
}

/** The picture: this side's own while it shares, else the one shared to it; supports native fullscreen with CSS fill fallback. */
export function Stage({ state, engine, t, onShare, onCopyInvite, onPopout }: {
  state: Snapshot;
  engine: MeetingEngine;
  t: Translate;
  onShare: () => void;
  onCopyInvite: () => void;
  onPopout?(): void;
}) {
  const stageRef = React.useRef<HTMLDivElement | null>(null);
  const video = React.useRef<HTMLVideoElement | null>(null);
  // The shape of the picture, as wide as a screen until the stream says its own.
  const [ratio, setRatio] = React.useState(16 / 9);
  const [filled, setFilled] = React.useState(false);
  const [nativeFull, setNativeFull] = React.useState(false);
  const [idleTools, setIdleTools] = React.useState(false);
  const idleTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const local = state.localSharing ? engine.localStream() : null;
  const remote = state.localSharing ? null : engine.remoteStream();
  const stream = local ?? remote;
  const expanded = filled || nativeFull;

  React.useEffect(() => {
    const element = video.current;
    if (element === null) return;
    if (element.srcObject !== stream) element.srcObject = stream;
    // A muted video starts by itself; a refusal here is not worth a message.
    if (stream !== null) element.play().catch(() => undefined);
  }, [stream, state.streams]);

  React.useEffect(() => {
    const doc = stageRef.current?.ownerDocument;
    if (!doc) return undefined;
    const onFsChange = () => setNativeFull(isElementFullscreen(stageRef.current));
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && filled) setFilled(false);
    };
    doc.addEventListener('fullscreenchange', onFsChange);
    doc.addEventListener('keydown', onKeyDown);
    return () => {
      doc.removeEventListener('fullscreenchange', onFsChange);
      doc.removeEventListener('keydown', onKeyDown);
    };
  }, [filled]);

  React.useEffect(() => {
    if (!expanded) {
      if (idleTimer.current !== null) clearTimeout(idleTimer.current);
      idleTimer.current = null;
      setIdleTools(false);
      return undefined;
    }
    const scheduleHide = () => {
      if (idleTimer.current !== null) clearTimeout(idleTimer.current);
      idleTimer.current = setTimeout(() => setIdleTools(true), 2500);
    };
    scheduleHide();
    return () => {
      if (idleTimer.current !== null) clearTimeout(idleTimer.current);
      idleTimer.current = null;
    };
  }, [expanded]);

  const wakeTools = () => {
    if (!expanded) return;
    setIdleTools(false);
    if (idleTimer.current !== null) clearTimeout(idleTimer.current);
    idleTimer.current = setTimeout(() => setIdleTools(true), 2500);
  };

  const toggleExpand = () => {
    if (filled && !nativeFull) {
      setFilled(false);
      return;
    }
    void toggleElementFullscreen(stageRef.current, () => setFilled((on) => !on));
  };

  const shareAction = shareButtonState(state, t);
  if (stream === null) {
    return h('div', { ref: stageRef, className: 'fmeet-stage' },
      h('div', { className: 'fmeet-stage-empty', role: 'status' },
        h('p', { className: 'fmeet-stage-title' }, meetingTitleOf(state, t)),
        h('div', { className: 'fmeet-stage-code-row' },
          h('span', { className: 'fmeet-stage-code' }, state.roomId ?? ''),
          h('button', { type: 'button', className: 'fmeet-btn fmeet-btn-sm', onClick: onCopyInvite },
            h(CopyIcon, { size: 12 }),
            state.invite === 'copied' ? t('copy.copied') : t('copy.invite'))),
        h('button', { type: 'button', className: 'fmeet-btn fmeet-btn-primary', disabled: shareAction.disabled, onClick: onShare },
          h(MeetingIcon, { size: 14 }),
          shareAction.label)));
  }

  let caption: string;
  let dotTone: Tone = 'idle';
  if (state.connection === 'reconnecting') {
    caption = t('connection.reconnecting');
    dotTone = 'warn';
  } else if (state.localSharing) {
    caption = `${t('stage.mine')} · ${state.roomId ?? ''}`;
    dotTone = 'live';
  } else if (state.sharer !== null) {
    caption = t('stage.remote', { name: state.sharer.name === '' ? t('people.unnamed') : state.sharer.name });
    dotTone = 'ok';
  } else {
    caption = t('stage.unavailable');
  }

  const stageClass = filled && !nativeFull ? 'fmeet-stage fmeet-stage-filled' : 'fmeet-stage';
  const toolsClass = idleTools ? 'fmeet-stage-tools fmeet-stage-tools-idle' : 'fmeet-stage-tools';
  const expandLabel = expanded
    ? (nativeFull ? t('stage.fullscreen.exit') : t('stage.fill.exit'))
    : t('stage.fullscreen');

  return h('div', { ref: stageRef, className: stageClass, onMouseMove: wakeTools },
    h('div', {
      className: 'fmeet-picture',
      style: { '--fmeet-ratio': String(ratio) } as React.CSSProperties,
      onDoubleClick: toggleExpand,
    },
      h('video', {
        ref: video, className: 'fmeet-video', autoPlay: true, playsInline: true, muted: true,
        onLoadedMetadata: (event: React.SyntheticEvent<HTMLVideoElement>) => {
          const element = event.currentTarget;
          if (element.videoWidth > 0 && element.videoHeight > 0) setRatio(element.videoWidth / element.videoHeight);
        },
      }),
      h('p', { className: 'fmeet-caption', role: 'status' },
        h(Dot, { tone: dotTone }),
        h('span', null, caption)),
      h('div', { className: toolsClass },
        onPopout
          ? h('button', {
            type: 'button', className: 'fmeet-stage-tool', 'aria-label': t('popout.open'), title: t('popout.open'),
            onClick: (event: React.MouseEvent) => { event.stopPropagation(); onPopout(); },
          }, h(PopoutIcon, { size: 13 }))
          : null,
        h('button', {
          type: 'button', className: 'fmeet-stage-tool', 'aria-label': expandLabel, title: expandLabel,
          'aria-pressed': expanded,
          onClick: (event: React.MouseEvent) => { event.stopPropagation(); toggleExpand(); },
        }, h(expanded ? ExitFullscreenIcon : FullscreenIcon, { size: 13 })))));
}

function People({ state, t, query, onQueryChange, onCollapse }: {
  state: Snapshot;
  t: Translate;
  query: string;
  onQueryChange(value: string): void;
  onCollapse(): void;
}) {
  const sharing = (id: string): boolean =>
    (state.localSharing && id === state.me) || state.sharer?.id === id;
  const trimmed = query.trim().toLowerCase();
  const filtered = trimmed === ''
    ? state.participants
    : state.participants.filter((one) => (one.name === '' ? t('people.unnamed') : one.name).toLowerCase().includes(trimmed));

  return h('aside', { className: 'fmeet-people', 'aria-label': t('people') },
    h('div', { className: 'fmeet-people-head' },
      h('span', { className: 'fmeet-people-title' },
        t('people'),
        ' · ',
        h(CountText, { value: state.participants.length, className: 'fmeet-people-count' })),
      h('button', {
        type: 'button', className: 'fmeet-btn fmeet-btn-sm fmeet-btn-icon',
        'aria-label': t('people.collapse'), title: t('people.collapse'), onClick: onCollapse,
      }, h(ChevronRightIcon, { size: 14 }))),
    state.participants.length >= PEOPLE_SEARCH_THRESHOLD
      ? h('div', { className: 'fmeet-people-search-wrap' },
        h('input', {
          className: 'fmeet-input fmeet-people-search', value: query,
          'aria-label': t('people.search'), placeholder: t('people.search'),
          onChange: (event: React.ChangeEvent<HTMLInputElement>) => onQueryChange(event.currentTarget.value),
          onKeyDown: imeEnterGuard,
        }))
      : null,
    filtered.length === 0
      ? h('p', { className: 'fmeet-people-empty' }, t('people.empty'))
      : h('ul', { className: 'fmeet-people-list' }, ...filtered.map((one) => {
        const name = one.name === '' ? t('people.unnamed') : one.name;
        const initial = Array.from(name)[0] ?? '?';
        return h('li', { key: one.id, className: 'fmeet-person' },
          h('span', { className: 'fmeet-avatar', 'aria-hidden': true }, initial),
          h('span', { className: 'fmeet-person-name' }, name),
          h('span', { className: 'fmeet-person-tags' },
            one.id === state.me ? h('span', { className: 'fmeet-tag' }, t('people.me')) : null,
            sharing(one.id)
              ? h('span', { className: 'fmeet-tag-live' },
                h(Dot, { tone: 'live' }),
                t('people.sharing'))
              : null));
      })));
}

interface RoomActions {
  togglePeople(): void;
  copyInvite(): void;
  share(): void;
  stopShare(): void;
  leave(): void;
  popout?(): void;
  focusPopout?(): void;
  closePopout?(): void;
}

/** The meeting, as a function of its state: the stage, an optional collapsible participant rail, and minimal controls. */
export function Room({ state, engine, t, showPeople = false, peopleQuery = '', onPeopleQueryChange = () => {}, poppedOut = false, actions }: {
  state: Snapshot;
  engine: MeetingEngine;
  t: Translate;
  showPeople?: boolean;
  peopleQuery?: string;
  onPeopleQueryChange?(value: string): void;
  poppedOut?: boolean;
  actions: RoomActions;
}) {
  const hasStream = (state.localSharing ? engine.localStream() : engine.remoteStream()) !== null;
  const shareAction = shareButtonState(state, t);
  if (poppedOut) {
    return h('div', { className: 'fmeet-room' },
      h('div', { className: 'fmeet-stage' },
        h('div', { className: 'fmeet-stage-empty', role: 'status' },
          h(PopoutIcon, { size: 24 }),
          h('p', { className: 'fmeet-stage-title' }, t('popout.active')),
          h('div', { className: 'fmeet-actions' },
            actions.focusPopout
              ? h('button', { type: 'button', className: 'fmeet-btn fmeet-btn-primary', onClick: actions.focusPopout }, t('popout.focus'))
              : null,
            actions.closePopout
              ? h('button', { type: 'button', className: 'fmeet-btn', onClick: actions.closePopout }, t('popout.close'))
              : null))),
      h('div', { className: 'fmeet-controls' },
        state.localSharing
          ? h('button', { type: 'button', className: 'fmeet-btn fmeet-btn-danger-quiet', disabled: state.busy === 'share', onClick: actions.stopShare }, t('share.stop'))
          : null,
        h('button', { type: 'button', className: 'fmeet-btn fmeet-btn-quiet', onClick: actions.leave }, t('leave'))));
  }
  return h('div', { className: 'fmeet-room' },
    state.invite === 'manual'
      ? h('div', { className: 'fmeet-manual-pop', role: 'status' },
        h('p', { className: 'fmeet-hint' }, t('copy.manual')),
        h('textarea', {
          className: 'fmeet-manual-text', readOnly: true, rows: 4,
          value: engine.inviteText(), 'aria-label': t('copy.manual.label'),
          onFocus: (event: React.FocusEvent<HTMLTextAreaElement>) => event.currentTarget.select(),
        }))
      : null,
    h('div', { className: 'fmeet-room-body' },
      h(Stage, { state, engine, t, onShare: actions.share, onCopyInvite: actions.copyInvite, onPopout: actions.popout }),
      showPeople
        ? h(People, { state, t, query: peopleQuery, onQueryChange: onPeopleQueryChange, onCollapse: actions.togglePeople })
        : null),
    h('div', { className: 'fmeet-controls' },
      state.localSharing
        ? h('button', { type: 'button', className: 'fmeet-btn fmeet-btn-danger-quiet', disabled: state.busy === 'share', onClick: actions.stopShare }, t('share.stop'))
        : hasStream
          ? h('button', { type: 'button', className: 'fmeet-btn', disabled: shareAction.disabled, onClick: actions.share }, shareAction.label)
          : null,
      h('button', { type: 'button', className: 'fmeet-btn fmeet-btn-quiet', onClick: actions.leave }, t('leave'))));
}

/** What the top bar of the page shows on the right: plain account status, or unified invite pill, popout button, and participant toggle. */
export function MeetingTopbar({ state, engine, t, showPeople = false, onTogglePeople, poppedOut = false, onPopout, onClosePopout }: {
  state: Snapshot;
  engine: MeetingEngine;
  t: Translate;
  showPeople?: boolean;
  onTogglePeople?(): void;
  poppedOut?: boolean;
  onPopout?(): void;
  onClosePopout?(): void;
}) {
  if (state.phase !== 'in-meeting') {
    if (lobbyBlocked(state) || state.lobby === 'checking') return null;
    return h('p', { className: 'fmeet-status', role: 'status' },
      h(Dot, { tone: state.lobby === 'ready' ? 'ok' : 'idle' }),
      h('span', { className: 'fmeet-status-text' }, lobbyStatus(state, t)));
  }
  return h('div', { className: 'fmeet-topbar-group' },
    h('div', { className: 'fmeet-invite-pill' },
      h('button', {
        type: 'button', className: 'fmeet-invite-code',
        title: t('copy.code.title'), onClick: () => { void engine.copyCode(); },
      }, state.invite === 'code-copied' ? t('copy.code.copied') : (state.roomId ?? '')),
      h('span', { className: 'fmeet-invite-sep', 'aria-hidden': true }),
      h('button', {
        type: 'button', className: 'fmeet-invite-copy',
        onClick: () => { void engine.copyInvite(); },
      },
      h(CopyIcon, { size: 12 }),
      state.invite === 'copied' ? t('copy.copied') : t('copy.invite'))),
    onPopout || onClosePopout
      ? h('button', {
        type: 'button', className: 'fmeet-btn fmeet-btn-sm fmeet-popout-toggle',
        onClick: poppedOut ? onClosePopout : onPopout,
      },
      h(PopoutIcon, { size: 13 }),
      h('span', null, poppedOut ? t('popout.close') : t('popout.open')))
      : null,
    h('button', {
      type: 'button', className: 'fmeet-btn fmeet-btn-sm fmeet-people-toggle',
      'aria-pressed': showPeople, onClick: onTogglePeople,
    },
    h(PeopleIcon, { size: 13 }),
    h('span', null, t('people.short')),
    h(CountText, { value: state.participants.length, className: 'fmeet-people-count' })));
}

/** The meeting with what only the view keeps: whether the participant rail is expanded (default collapsed for maximum stage width). */
export function InMeetingView({ state, engine, t, showPeople, onTogglePeople, poppedOut = false, onPopout, onFocusPopout, onClosePopout }: {
  state: Snapshot;
  engine: MeetingEngine;
  t: Translate;
  showPeople: boolean;
  onTogglePeople(): void;
  poppedOut?: boolean;
  onPopout?(): void;
  onFocusPopout?(): void;
  onClosePopout?(): void;
}) {
  const [peopleQuery, setPeopleQuery] = React.useState('');
  return Room({
    state, engine, t, showPeople, peopleQuery, onPeopleQueryChange: setPeopleQuery, poppedOut,
    actions: {
      togglePeople: onTogglePeople,
      copyInvite: () => { void engine.copyInvite(); },
      share: () => { void engine.share(); },
      stopShare: () => { void engine.stopShare(); },
      leave: () => { void engine.leave(); },
      popout: onPopout,
      focusPopout: onFocusPopout,
      closePopout: onClosePopout,
    },
  });
}

const NOOP_SUBSCRIBE = () => () => undefined;
const ALWAYS_CLOSED = () => false;

/**
 * What the sidebar opens, on the page shell every full-width panel of the Host
 * shares: the lobby or the meeting, by the engine's state. The lobby asks the
 * Host who is signed in each time it is shown.
 */
export function MeetingPanel({ engine, popout, t }: { engine: MeetingEngine; popout?: MeetingPopout; t: Translate }) {
  // The third argument is what a server render reads; the Host renders in the page, where the first two are all it uses.
  const state = React.useSyncExternalStore(engine.subscribe, engine.getSnapshot, engine.getSnapshot);
  const poppedOut = React.useSyncExternalStore(
    popout ? popout.subscribe : NOOP_SUBSCRIBE,
    popout ? popout.isOpen : ALWAYS_CLOSED,
    ALWAYS_CLOSED,
  );
  const inMeeting = state.phase === 'in-meeting';
  const [showPeople, setShowPeople] = React.useState(false);
  const [popoutBlocked, setPopoutBlocked] = React.useState(false);
  React.useEffect(() => {
    if (!inMeeting) {
      setShowPeople(false);
      setPopoutBlocked(false);
      popout?.close();
      void engine.refreshAccount();
    }
  }, [engine, popout, inMeeting]);
  const handlePopout = popout
    ? () => {
      const ok = popout.open();
      setPopoutBlocked(!ok);
    }
    : undefined;
  const banner = popoutBlocked && inMeeting && !poppedOut
    ? { id: 'POPOUT_UNAVAILABLE', level: 'p4' as const, message: t('popout.unavailable') }
    : noticeBanner(state.notice, t);
  const togglePeople = () => setShowPeople((shown) => !shown);
  return h(PluginPageShell, {
    className: 'fmeet-shell',
    errorTitle: t('error.boundary'),
    title: inMeeting ? meetingTitleOf(state, t) : t('title'),
    topbarTrailing: h(MeetingTopbar, {
      state, engine, t, showPeople, onTogglePeople: togglePeople,
      poppedOut,
      onPopout: handlePopout,
      onClosePopout: popout ? () => { setPopoutBlocked(false); popout.close(); } : undefined,
    }),
    banners: banner === null ? undefined : [banner],
  }, inMeeting
    ? h(InMeetingView, {
      state, engine, t, showPeople, onTogglePeople: togglePeople,
      poppedOut,
      onPopout: handlePopout,
      onFocusPopout: popout ? () => popout.focus() : undefined,
      onClosePopout: popout ? () => { setPopoutBlocked(false); popout.close(); } : undefined,
    })
    : h(LobbyView, { state, engine, t }));
}
