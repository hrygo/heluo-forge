import * as React from 'react';
import type { MeetingEngine, Notice, Snapshot } from './room.ts';

const h = React.createElement;

/** The Host's translate for this plugin's namespace: a key of the dictionaries, with `{name}` placeholders filled from `params`. */
export type Translate = (key: string, params?: Record<string, unknown>) => string;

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

export function NoticeView({ notice, t }: { notice: Notice | null; t: Translate }) {
  if (notice === null) return null;
  return h('p', {
    className: `fmeet-notice fmeet-notice-${notice.tone}`,
    role: notice.tone === 'error' ? 'alert' : 'status',
  }, t(`notice.${notice.code}`, notice.params));
}

interface LobbyActions {
  setTopic(value: string): void;
  setCode(value: string): void;
  start(): void;
  join(): void;
  recheck(): void;
  openSettings(): void;
}

/** The lobby, as a function of its state: start a meeting or join one. */
export function Lobby({ state, t, topic, code, canOpenSettings, actions }: {
  state: Snapshot;
  t: Translate;
  topic: string;
  code: string;
  canOpenSettings: boolean;
  actions: LobbyActions;
}) {
  const busy = state.busy !== '';
  const settled = state.lobby === 'ready' || state.lobby === 'checking';
  const blocked = state.lobby === 'iam-required' || state.lobby === 'config-incomplete' || state.lobby === 'host-unavailable' || state.lobby === 'forbidden';
  return h('div', { className: 'fmeet-lobby' },
    h('header', { className: 'fmeet-head' },
      h('h1', { className: 'fmeet-title' }, t('title')),
      h('p', { className: 'fmeet-status' + (settled ? '' : ' fmeet-status-warning'), role: 'status' }, lobbyStatus(state, t)),
      state.lobby === 'iam-required' && canOpenSettings
        ? h('button', { type: 'button', className: 'fmeet-btn', onClick: actions.openSettings }, t('action.open-settings'))
        : null,
      blocked
        ? h('button', { type: 'button', className: 'fmeet-btn', onClick: actions.recheck }, t('lobby.recheck'))
        : null,
    ),
    h(NoticeView, { notice: state.notice, t }),
    h('section', { className: 'fmeet-card' },
      h('h2', { className: 'fmeet-card-title' }, t('start.title')),
      h('p', { className: 'fmeet-hint' }, t('start.hint')),
      h('input', {
        className: 'fmeet-input', value: topic, maxLength: 60, disabled: busy, 'aria-label': t('start.topic'), placeholder: t('start.topic'),
        onChange: (event: React.ChangeEvent<HTMLInputElement>) => actions.setTopic(event.currentTarget.value),
      }),
      h('div', { className: 'fmeet-actions' },
        h('button', { type: 'button', className: 'fmeet-btn fmeet-btn-primary', disabled: busy || !settled, onClick: actions.start },
          state.busy === 'join' ? t('joining') : t('start.button'))),
    ),
    h('form', {
      className: 'fmeet-card',
      onSubmit: (event: React.FormEvent) => { event.preventDefault(); actions.join(); },
    },
    h('h2', { className: 'fmeet-card-title' }, t('join.title')),
    h('input', {
      className: 'fmeet-input', value: code, autoComplete: 'off', spellCheck: false, disabled: busy, 'aria-label': t('join.input'), placeholder: t('join.input'),
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => actions.setCode(event.currentTarget.value),
    }),
    h('div', { className: 'fmeet-actions' },
      h('button', { type: 'submit', className: 'fmeet-btn fmeet-btn-primary', disabled: busy || !settled },
        state.busy === 'join' ? t('joining') : t('join.button'))),
    ),
  );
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
    stream === null ? null : h('video', { ref: video, className: 'fmeet-video', autoPlay: true, playsInline: true, muted: true }),
    h('p', { className: 'fmeet-caption' }, caption),
  );
}

function People({ state, t }: { state: Snapshot; t: Translate }) {
  const sharing = (id: string): boolean =>
    (state.localSharing && id === state.me) || state.sharer?.id === id;
  return h('section', { className: 'fmeet-people', 'aria-label': t('people') },
    h('h2', { className: 'fmeet-card-title' }, `${t('people')} · ${t('people.count', { count: String(state.participants.length) })}`),
    h('ul', { className: 'fmeet-people-list' }, ...state.participants.map((one) => h('li', { key: one.id, className: 'fmeet-person' },
      h('span', { className: 'fmeet-person-name' }, one.name === '' ? t('people.unnamed') : one.name),
      one.id === state.me ? h('span', { className: 'fmeet-tag' }, t('people.me')) : null,
      sharing(one.id) ? h('span', { className: 'fmeet-tag' }, t('people.sharing')) : null,
    ))),
  );
}

interface RoomActions {
  togglePeople(): void;
  copyInvite(): void;
  share(): void;
  stopShare(): void;
  leave(): void;
}

/** The meeting, as a function of its state. */
export function Room({ state, engine, t, showPeople, actions }: {
  state: Snapshot;
  engine: MeetingEngine;
  t: Translate;
  showPeople: boolean;
  actions: RoomActions;
}) {
  const shareDisabled = state.busy !== '' || !state.media || state.connection !== 'connected';
  return h('div', { className: 'fmeet-room' },
    h('header', { className: 'fmeet-head' },
      h('div', null,
        h('h1', { className: 'fmeet-title' }, state.meetingTitle === '' ? t('meeting.untitled') : state.meetingTitle),
        h('p', { className: 'fmeet-subtitle' },
          h('span', null, `${t('room.code')} `), h('span', { className: 'fmeet-code' }, state.roomId ?? '')),
      ),
      h('button', { type: 'button', className: 'fmeet-btn', onClick: actions.copyInvite },
        state.invite === 'copied' ? t('copy.copied') : t('copy.invite')),
    ),
    state.invite === 'manual'
      ? h('div', { className: 'fmeet-card' },
        h('p', { className: 'fmeet-hint' }, t('copy.manual')),
        h('input', { className: 'fmeet-input', readOnly: true, value: engine.inviteLink(), 'aria-label': t('copy.manual.label'), onFocus: (event: React.FocusEvent<HTMLInputElement>) => event.currentTarget.select() }),
      )
      : null,
    h(NoticeView, { notice: state.notice, t }),
    h(Stage, { state, engine, t }),
    showPeople ? h(People, { state, t }) : null,
    h('footer', { className: 'fmeet-bar' },
      state.localSharing
        ? h('button', { type: 'button', className: 'fmeet-btn', disabled: state.busy === 'share', onClick: actions.stopShare }, t('share.stop'))
        : h('button', { type: 'button', className: 'fmeet-btn fmeet-btn-primary', disabled: shareDisabled, onClick: actions.share },
          state.busy === 'share' ? t('share.starting') : t('share.start')),
      h('button', { type: 'button', className: 'fmeet-btn', 'aria-pressed': showPeople, onClick: actions.togglePeople }, t('people')),
      h('span', { className: 'fmeet-space' }),
      h('button', { type: 'button', className: 'fmeet-btn', onClick: actions.leave }, t('leave')),
    ),
  );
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
 * What the sidebar opens: the lobby or the meeting, by the engine's state. The
 * lobby asks the Host who is signed in each time it is shown.
 */
export function MeetingPanel({ engine, t }: { engine: MeetingEngine; t: Translate }) {
  // The third argument is what a server render reads; the Host renders in the page, where the first two are all it uses.
  const state = React.useSyncExternalStore(engine.subscribe, engine.getSnapshot, engine.getSnapshot);
  const inMeeting = state.phase === 'in-meeting';
  React.useEffect(() => {
    if (!inMeeting) void engine.refreshAccount();
  }, [engine, inMeeting]);
  return h('div', { className: 'fmeet-panel' },
    inMeeting ? h(InMeetingView, { state, engine, t }) : h(LobbyView, { state, engine, t }));
}
