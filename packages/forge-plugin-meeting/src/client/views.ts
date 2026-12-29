import * as React from 'react';
import { AvatarBadge, CanvasWorkbench, CountText, PluginPageShell, SettingsCard, WorkspaceState, type BannerItem, type WorkspaceStateKind } from '@heluo/forge-ui/patterns';
import { isImeEvent } from '@heluo/forge-ui/runtime';
import type { MeetingEngine, Notice, Snapshot } from './room.ts';

const h = React.createElement;

/** The panel of the sidebar entry; the slot's key. */
export const PANEL_ID = 'meeting';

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
type Tone = 'idle' | 'ok' | 'live' | 'warn';

function Dot({ tone }: { tone: Tone }) {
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

interface LobbyActions {
  setTopic(value: string): void;
  setCode(value: string): void;
  start(): void;
  join(): void;
  recheck(): void;
  openSettings(): void;
}

/** The lobby, as a function of its state: start a meeting or join one, or what keeps it from either. */
export function Lobby({ state, t, topic, code, canOpenSettings, actions }: {
  state: Snapshot;
  t: Translate;
  topic: string;
  code: string;
  canOpenSettings: boolean;
  actions: LobbyActions;
}) {
  const kind = blockedKind(state.lobby);
  if (kind !== null) {
    // Nothing can start until what is missing is there: the page says what, and the way past it.
    return h('div', { className: 'fmeet-state' }, h(WorkspaceState, {
      kind, title: lobbyStatus(state, t),
      action: h('div', { className: 'fmeet-actions fmeet-state-actions' },
        state.lobby === 'iam-required' && canOpenSettings
          ? h('button', { type: 'button', className: 'fmeet-btn', onClick: actions.openSettings }, t('action.open-settings'))
          : null,
        h('button', { type: 'button', className: 'fmeet-btn', onClick: actions.recheck }, t('lobby.recheck'))),
    }));
  }
  const busy = state.busy !== '';
  const disabled = busy || state.lobby !== 'ready';
  return h(CanvasWorkbench, { size: 'sm' }, h('div', { className: 'fmeet-lobby' },
    h(SettingsCard, { className: 'fmeet-card', title: t('start.title') },
      h('p', { className: 'fmeet-hint' }, t('start.hint')),
      h('input', {
        className: 'fmeet-input', value: topic, maxLength: 60, disabled: busy, 'aria-label': t('start.topic'), placeholder: t('start.topic'),
        onChange: (event: React.ChangeEvent<HTMLInputElement>) => actions.setTopic(event.currentTarget.value),
      }),
      h('div', { className: 'fmeet-actions' },
        h('button', { type: 'button', className: 'fmeet-btn fmeet-btn-primary', disabled, onClick: actions.start },
          state.busy === 'join' ? t('joining') : t('start.button')))),
    h(SettingsCard, { className: 'fmeet-card', title: t('join.title') },
      h('form', {
        className: 'fmeet-form',
        onSubmit: (event: React.FormEvent) => { event.preventDefault(); actions.join(); },
      },
      h('input', {
        className: 'fmeet-input', value: code, autoComplete: 'off', spellCheck: false, disabled: busy, 'aria-label': t('join.input'), placeholder: t('join.input'),
        onChange: (event: React.ChangeEvent<HTMLInputElement>) => actions.setCode(event.currentTarget.value),
        // Enter that confirms an input method's candidate puts the word in the box; it does not send the form.
        onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
          if (event.key === 'Enter' && isImeEvent(event.nativeEvent)) event.preventDefault();
        },
      }),
      h('div', { className: 'fmeet-actions' },
        h('button', { type: 'submit', className: 'fmeet-btn', disabled }, state.busy === 'join' ? t('joining') : t('join.button')))))));
}

/** The lobby with what the person typed, kept until the meeting is joined. */
export function LobbyView({ state, engine, t }: { state: Snapshot; engine: MeetingEngine; t: Translate }) {
  const [topic, setTopic] = React.useState('');
  const [code, setCode] = React.useState('');
  return Lobby({
    state, t, topic, code, canOpenSettings: engine.openAccountSettings !== undefined,
    actions: {
      setTopic,
      setCode,
      start: () => { void engine.start(topic); },
      join: () => { void engine.join(code); },
      recheck: () => { void engine.refreshAccount(); },
      openSettings: () => engine.openAccountSettings?.(),
    },
  });
}

/** The picture: this side's own while it shares, else the one shared to it; a caption says which. */
export function Stage({ state, engine, t }: { state: Snapshot; engine: MeetingEngine; t: Translate }) {
  const video = React.useRef<HTMLVideoElement | null>(null);
  // The shape of the picture, as wide as a screen until the stream says its own.
  const [ratio, setRatio] = React.useState(16 / 9);
  const local = state.localSharing ? engine.localStream() : null;
  const remote = state.localSharing ? null : engine.remoteStream();
  const stream = local ?? remote;
  React.useEffect(() => {
    const element = video.current;
    if (element === null) return;
    if (element.srcObject !== stream) element.srcObject = stream;
    // A muted video starts by itself; a refusal here is not worth a message.
    if (stream !== null) element.play().catch(() => undefined);
  }, [stream, state.streams]);
  let caption: string;
  if (state.connection === 'reconnecting') caption = t('connection.reconnecting');
  else if (state.localSharing) caption = t('stage.mine');
  else if (state.sharer !== null) caption = t('stage.remote', { name: state.sharer.name === '' ? t('people.unnamed') : state.sharer.name });
  else if (!state.media) caption = t('stage.unavailable');
  else caption = t('stage.empty');
  return h('div', { className: 'fmeet-stage' },
    stream === null
      // Without a picture the stage says what it waits for, where the picture will be.
      ? h('div', { className: 'fmeet-stage-empty', role: 'status' },
        h(MeetingIcon, { size: 40 }),
        h('p', { className: 'fmeet-stage-empty-text' }, caption))
      // The picture is sized to the stage in the shape of the stream, so no band of the stage shows in it.
      : h('div', { className: 'fmeet-picture', style: { '--fmeet-ratio': String(ratio) } as React.CSSProperties },
        h('video', {
          ref: video, className: 'fmeet-video', autoPlay: true, playsInline: true, muted: true,
          onLoadedMetadata: (event: React.SyntheticEvent<HTMLVideoElement>) => {
            const element = event.currentTarget;
            if (element.videoWidth > 0 && element.videoHeight > 0) setRatio(element.videoWidth / element.videoHeight);
          },
        }),
        h('p', { className: 'fmeet-caption' }, caption)));
}

function People({ state, t }: { state: Snapshot; t: Translate }) {
  const sharing = (id: string): boolean =>
    (state.localSharing && id === state.me) || state.sharer?.id === id;
  return h('div', { className: 'fmeet-people', 'aria-label': t('people') },
    h('ul', { className: 'fmeet-people-list' }, ...state.participants.map((one) => {
      const name = one.name === '' ? t('people.unnamed') : one.name;
      return h('li', { key: one.id, className: 'fmeet-person' },
        h(AvatarBadge, { name, seed: one.id, size: 22 }),
        h('span', { className: 'fmeet-person-name' }, name),
        one.id === state.me ? h('span', { className: 'fmeet-tag' }, t('people.me')) : null,
        sharing(one.id) ? h('span', { className: 'fmeet-tag fmeet-tag-sharing' }, t('people.sharing')) : null);
    })));
}

interface RoomActions {
  togglePeople(): void;
  copyInvite(): void;
  share(): void;
  stopShare(): void;
  leave(): void;
}

/** How many are in the meeting, in the words of the dictionary. */
function peopleCount(state: Snapshot, t: Translate) {
  return h(CountText, { value: state.participants.length, unit: t('people.count.unit') || undefined, className: 'fmeet-count' });
}

/** The meeting, as a function of its state: the picture, who is in it, and what may be done about it. */
export function Room({ state, engine, t, showPeople, actions }: {
  state: Snapshot;
  engine: MeetingEngine;
  t: Translate;
  showPeople: boolean;
  actions: RoomActions;
}) {
  const shareDisabled = state.busy !== '' || !state.media || state.connection !== 'connected';
  return h('div', { className: 'fmeet-room' },
    state.invite === 'manual'
      ? h('div', { className: 'fmeet-manual' },
        h('p', { className: 'fmeet-hint' }, t('copy.manual')),
        h('input', { className: 'fmeet-input', readOnly: true, value: engine.inviteLink(), 'aria-label': t('copy.manual.label'), onFocus: (event: React.FocusEvent<HTMLInputElement>) => event.currentTarget.select() }))
      : null,
    h(Stage, { state, engine, t }),
    showPeople ? h(People, { state, t }) : null,
    h('div', { className: 'fmeet-controls' },
      h('button', { type: 'button', className: 'fmeet-btn', 'aria-pressed': showPeople, onClick: actions.togglePeople },
        t('people'), peopleCount(state, t)),
      h('div', { className: 'fmeet-controls-end' },
        state.localSharing
          ? h('button', { type: 'button', className: 'fmeet-btn fmeet-btn-danger', disabled: state.busy === 'share', onClick: actions.stopShare }, t('share.stop'))
          : h('button', { type: 'button', className: 'fmeet-btn fmeet-btn-primary', disabled: shareDisabled, onClick: actions.share },
            state.busy === 'share' ? t('share.starting') : t('share.start')),
        h('button', { type: 'button', className: 'fmeet-btn', onClick: actions.leave }, t('leave')),
      ),
    ),
  );
}

/** What the top bar of the page shows on the right: the meeting's code and the way to invite others. */
export function MeetingTopbar({ state, engine, t }: { state: Snapshot; engine: MeetingEngine; t: Translate }) {
  if (state.phase !== 'in-meeting') {
    if (lobbyBlocked(state)) return null;
    return h('p', { className: 'fmeet-status', role: 'status' },
      h(Dot, { tone: state.lobby === 'ready' ? 'ok' : 'idle' }),
      h('span', { className: 'fmeet-status-text' }, lobbyStatus(state, t)));
  }
  return h('div', { className: 'fmeet-topbar-group' },
    h('span', { className: 'fmeet-code' }, `${t('room.code')} `, state.roomId ?? ''),
    h('button', { type: 'button', className: 'fmeet-btn fmeet-btn-sm', onClick: () => { void engine.copyInvite(); } },
      state.invite === 'copied' ? t('copy.copied') : t('copy.invite')));
}

/** The meeting with what only the view keeps: whether the participants are listed. */
export function InMeetingView({ state, engine, t }: { state: Snapshot; engine: MeetingEngine; t: Translate }) {
  const [showPeople, setShowPeople] = React.useState(true);
  return Room({
    state, engine, t, showPeople,
    actions: {
      togglePeople: () => setShowPeople((shown) => !shown),
      copyInvite: () => { void engine.copyInvite(); },
      share: () => { void engine.share(); },
      stopShare: () => { void engine.stopShare(); },
      leave: () => { void engine.leave(); },
    },
  });
}

/**
 * What the sidebar opens, on the page shell every full-width panel of the Host
 * shares: the lobby or the meeting, by the engine's state. The lobby asks the
 * Host who is signed in each time it is shown.
 */
export function MeetingPanel({ engine, t }: { engine: MeetingEngine; t: Translate }) {
  // The third argument is what a server render reads; the Host renders in the page, where the first two are all it uses.
  const state = React.useSyncExternalStore(engine.subscribe, engine.getSnapshot, engine.getSnapshot);
  const inMeeting = state.phase === 'in-meeting';
  React.useEffect(() => {
    if (!inMeeting) void engine.refreshAccount();
  }, [engine, inMeeting]);
  const banner = noticeBanner(state.notice, t);
  return h(PluginPageShell, {
    className: 'fmeet-shell',
    errorTitle: t('error.boundary'),
    title: inMeeting ? (state.meetingTitle === '' ? t('meeting.untitled') : state.meetingTitle) : t('title'),
    topbarTrailing: h(MeetingTopbar, { state, engine, t }),
    banners: banner === null ? undefined : [banner],
  }, inMeeting ? h(InMeetingView, { state, engine, t }) : h(LobbyView, { state, engine, t }));
}
