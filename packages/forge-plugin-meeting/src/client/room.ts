import { IDENTITY_LOST, MeetingFailure, failureOf, within, type FailureCode } from './failures.ts';
import { ROOM_ID_EXAMPLE, createRoomId, inviteLink, parseRoomInput } from './protocol.ts';
import { readSession, type Session } from './session.ts';
import { createSignaling, type Connect, type ConnectionState, type Participant, type RoomEvent, type Signaling } from './signaling.ts';
import { createSfu, type DeviceFactory, type Sfu, type SfuTrackSource } from './sfu.ts';

/** How the lobby stands: whether a meeting may be started or joined, and if not, why. */
export type LobbyStatus = 'checking' | 'ready' | 'iam-required' | 'config-incomplete' | 'host-unavailable' | 'forbidden';

/** Something to tell, in the words of the dictionary; `tone` is how it reads. */
export interface Notice {
  readonly code: FailureCode;
  readonly params?: Record<string, string>;
  readonly tone: 'info' | 'success' | 'error';
}

export interface Snapshot {
  readonly phase: 'lobby' | 'in-meeting';
  readonly lobby: LobbyStatus;
  /** The signed-in employee's name, once the Host has proved one. */
  readonly account: string | null;
  /** The one action in flight, if any: every action is single-flight. */
  readonly busy: '' | 'join' | 'share';
  readonly roomId: string | null;
  readonly meetingTitle: string;
  readonly participants: readonly Participant[];
  /** This participant's id on the service. */
  readonly me: string | null;
  /** Who else is sharing now, if anyone; `localSharing` says whether this side is. */
  readonly sharer: Participant | null;
  readonly localSharing: boolean;
  readonly connection: 'connected' | 'reconnecting';
  /** Whether this page can send and receive the picture; false when the media could not be set up. */
  readonly media: boolean;
  readonly invite: 'idle' | 'copied' | 'code-copied' | 'manual';
  readonly notice: Notice | null;
  /** Changes each time a picture to show is added or removed. */
  readonly streams: number;
}

const INITIAL: Snapshot = Object.freeze({
  phase: 'lobby', lobby: 'checking', account: null, busy: '', roomId: null, meetingTitle: '', participants: [], me: null,
  sharer: null, localSharing: false, connection: 'connected', media: false, invite: 'idle', notice: null, streams: 0,
}) as Snapshot;

/** A refusal of the Host that the lobby states as its own status rather than as a message. */
const LOBBY_STATUS: Readonly<Record<string, LobbyStatus>> = {
  MEETING_IAM_REQUIRED: 'iam-required',
  MEETING_CONFIG_INCOMPLETE: 'config-incomplete',
  MEETING_HOST_UNAVAILABLE: 'host-unavailable',
  MEETING_FORBIDDEN: 'forbidden',
  MEETING_AUTH_REQUIRED: 'forbidden',
};

const TOPIC_LIMIT = 60;

const errorNotice = (code: FailureCode, params?: Record<string, string>): Notice => ({ code, params, tone: 'error' });
const infoNotice = (code: FailureCode, params?: Record<string, string>): Notice => ({ code, params, tone: 'info' });
const defaultMacOs = (): boolean => typeof navigator !== 'undefined' && /Macintosh/u.test(navigator.userAgent);
const defaultWriteClipboard = (text: string): Promise<void> => navigator.clipboard.writeText(text);

export interface EngineOptions {
  fetchSession?: () => Promise<Session>;
  connect: Connect;
  createDevice: DeviceFactory;
  /** Asks for a screen or a window, as a picture and never its sound; only the desktop shell answers it. */
  displayMedia: () => Promise<MediaStream>;
  /** Whether this page is one a screen may be asked on: the entry says so for the desktop shell alone. */
  captureAvailable: () => boolean;
  /** Whether this is a Mac, for the words that follow a refused capture. */
  macOs?: () => boolean;
  writeClipboard?: (text: string) => Promise<void>;
  createRoomId?: () => string;
  /** Formats the structured invite copied to the clipboard; defaults to the bare invite link. */
  formatInvite?: (info: { sender: string; title: string; roomId: string; link: string }) => string;
  /** Default title used when starting a meeting with no custom topic. */
  defaultTitle?: (displayName: string) => string;
  /** Opens the settings section of the enterprise account, when the Host has one. */
  openAccountSettings?: () => void;
  timeouts?: { join?: number; signal?: number; recheck?: number; copied?: number };
}

export interface MeetingEngine {
  getSnapshot(): Snapshot;
  subscribe(listener: () => void): () => void;
  /** Asks the Host who is signed in and whether the service is configured: what the lobby shows. */
  refreshAccount(): Promise<void>;
  /** Starts a meeting as its first participant; `topic` is its optional title. */
  start(topic?: string): Promise<void>;
  /** Joins by meeting code or invite link. */
  join(input: string): Promise<void>;
  /** Shares a screen or a window the person chooses in the shell's picker. */
  share(): Promise<void>;
  stopShare(): Promise<void>;
  copyInvite(): Promise<void>;
  copyCode(): Promise<void>;
  leave(): Promise<void>;
  /** The picture someone else is sharing, if any. */
  remoteStream(): MediaStream | null;
  /** This side's own picture while it shares. */
  localStream(): MediaStream | null;
  /** The link others paste to join; empty outside a meeting. */
  inviteLink(): string;
  /** The formatted invite text put on the clipboard; empty outside a meeting. */
  inviteText(): string;
  readonly openAccountSettings?: () => void;
  /** Ends everything now without a message, as when the plugin is unloaded. */
  dispose(): void;
}

interface Picture {
  readonly producerId: string;
  readonly source: SfuTrackSource;
  readonly stream: MediaStream;
}

/**
 * The one meeting of this page: its state, and the actions on it. Each action
 * is single-flight and re-reads the employee before it does anything; when the
 * employee is no longer proved the meeting is left. Nothing is kept on disk.
 */
export function createMeetingEngine(options: EngineOptions): MeetingEngine {
  const session = options.fetchSession ?? readSession;
  const timeouts = { join: 15_000, signal: 8_000, recheck: 30_000, copied: 2_000, ...options.timeouts };
  const { displayMedia, captureAvailable } = options;
  const macOs = options.macOs ?? defaultMacOs;
  const writeClipboard = options.writeClipboard ?? defaultWriteClipboard;
  const newRoomId = options.createRoomId ?? createRoomId;
  const defaultTitle = options.defaultTitle ?? ((name: string) => `${name}预定的会议`);

  let snapshot: Snapshot = INITIAL;
  const listeners = new Set<() => void>();
  // Each meeting has its own number; work started for an earlier one ends without a trace.
  let generation = 0;
  let employee: Session | null = null;
  let signaling: Signaling | null = null;
  let sfu: Sfu | null = null;
  /** Whether the service has this socket in the room. */
  let joined = false;
  let producer: SfuTrackSource | null = null;
  let local: MediaStream | null = null;
  /** The picture watched per participant. */
  const watched = new Map<string, Picture>();
  const consuming = new Set<string>();
  /** Producers announced before the media was ready, by id and participant. */
  const waiting = new Map<string, string>();
  let recheck: ReturnType<typeof setTimeout> | null = null;
  let recheckFailures = 0;
  let copied: ReturnType<typeof setTimeout> | null = null;
  let accountFlight: Promise<void> | null = null;
  let copying = false;

  function set(patch: Partial<Snapshot>): void {
    snapshot = { ...snapshot, ...patch };
    for (const listener of [...listeners]) listener();
  }

  const inMeeting = (run: number): boolean => run === generation && snapshot.phase === 'in-meeting';

  function stopTracks(stream: MediaStream): void {
    for (const track of stream.getTracks()) track.stop();
  }

  function hasProducer(producerId: string): boolean {
    return waiting.has(producerId) || consuming.has(producerId)
      || [...watched.values()].some((picture) => picture.producerId === producerId);
  }

  function dropPeer(peerId: string): void {
    const picture = watched.get(peerId);
    if (picture === undefined) return;
    watched.delete(peerId);
    picture.source.close();
    set({ streams: snapshot.streams + 1 });
  }

  function dropProducer(producerId: string): void {
    for (const [peerId, picture] of watched) {
      if (picture.producerId === producerId) {
        dropPeer(peerId);
        return;
      }
    }
  }

  function clearPictures(): void {
    for (const picture of watched.values()) picture.source.close();
    watched.clear();
    consuming.clear();
    waiting.clear();
    sfu?.close();
    sfu = null;
  }

  /** Ends this side's share and tells the service, while it still can be told. */
  function releaseShare(): void {
    const share = producer;
    const stream = local;
    producer = null;
    local = null;
    if (stream) stopTracks(stream);
    if (share !== null && signaling !== null && signaling.isConnected() && snapshot.roomId !== null) {
      // Both: the first makes the others drop the picture, the second clears the sharer.
      signaling.notify('close-producer', { producerId: share.id });
      signaling.notify('stop-screen-share', snapshot.roomId);
    }
    share?.close();
  }

  async function watch(run: number, producerId: string, peerId: string): Promise<void> {
    const media = sfu;
    if (producerId === '' || peerId === '' || hasProducer(producerId)) return;
    if (media === null || !snapshot.media) {
      waiting.set(producerId, peerId);
      return;
    }
    consuming.add(producerId);
    // One picture per participant: a newer producer from the same person takes the place of the old one.
    dropPeer(peerId);
    let source: SfuTrackSource;
    try {
      source = await media.consume(producerId, () => { if (run === generation) dropProducer(producerId); });
    } catch {
      consuming.delete(producerId);
      if (inMeeting(run)) set({ notice: errorNotice('MEETING_MEDIA_FAILED') });
      return;
    }
    consuming.delete(producerId);
    if (!inMeeting(run) || sfu !== media) {
      source.close();
      return;
    }
    dropPeer(peerId);
    watched.set(peerId, { producerId, source, stream: new MediaStream([source.track]) });
    set({ streams: snapshot.streams + 1 });
  }

  /** The device and both transports; the producers announced meanwhile are watched once it is done. */
  async function prepareMedia(run: number, roomId: string): Promise<void> {
    const line = signaling;
    if (sfu !== null || line === null) return;
    const media = createSfu({ request: line.request, createDevice: options.createDevice });
    sfu = media;
    try {
      await media.open(roomId);
    } catch {
      if (sfu !== media) return;
      media.close();
      sfu = null;
      if (inMeeting(run)) set({ media: false, notice: errorNotice('MEETING_MEDIA_UNAVAILABLE') });
      return;
    }
    if (sfu !== media) {
      media.close();
      return;
    }
    set({ media: true });
    if (!inMeeting(run) || sfu !== media) return;
    const announced = [...waiting];
    waiting.clear();
    for (const [producerId, peerId] of announced) void watch(run, producerId, peerId);
  }

  function cancelRecheck(): void {
    if (recheck !== null) clearTimeout(recheck);
    recheck = null;
  }

  /** Every so often the employee is read again; two failures in a row, or one that says the employee is gone, end the meeting. */
  function scheduleRecheck(run: number): void {
    cancelRecheck();
    recheck = setTimeout(async () => {
      recheck = null;
      if (!inMeeting(run) || snapshot.connection !== 'connected') return;
      try {
        const fresh = await session();
        if (!inMeeting(run)) return;
        employee = fresh;
        recheckFailures = 0;
      } catch (error) {
        if (!inMeeting(run)) return;
        const failure = failureOf(error);
        if (IDENTITY_LOST.has(failure.code) || ++recheckFailures >= 2) {
          leaveWith(failure.code, failure.params);
          return;
        }
      }
      if (inMeeting(run)) scheduleRecheck(run);
    }, timeouts.recheck);
    // Nowhere to unref in a page; under Node the wait does not keep the process alive.
    recheck.unref?.();
  }

  function cancelCopied(): void {
    if (copied !== null) clearTimeout(copied);
    copied = null;
  }

  function teardown(): void {
    joined = false;
    clearPictures();
    signaling?.close();
    signaling = null;
  }

  /** Leaves the meeting and says why in `code`; `MEETING_LEFT` is when the person chose to. */
  function leaveWith(code: FailureCode, params?: Record<string, string>): void {
    generation += 1;
    cancelRecheck();
    cancelCopied();
    releaseShare();
    const line = signaling;
    if (line !== null && joined && snapshot.roomId !== null && snapshot.me !== null) line.notify('leave-room', snapshot.roomId, snapshot.me);
    teardown();
    const status = LOBBY_STATUS[code];
    set({
      phase: 'lobby',
      lobby: status ?? (snapshot.lobby === 'ready' ? 'ready' : snapshot.lobby),
      account: status === undefined ? snapshot.account : null,
      busy: '',
      roomId: null,
      meetingTitle: '',
      participants: [],
      me: null,
      sharer: null,
      localSharing: false,
      connection: 'connected',
      media: false,
      invite: 'idle',
      notice: { code, params, tone: code === 'MEETING_LEFT' ? 'info' : 'error' },
      streams: snapshot.streams + 1,
    });
  }

  function onRoom(run: number, event: RoomEvent): void {
    if (run !== generation) return;
    switch (event.type) {
      case 'users': {
        const { sharer: current } = snapshot;
        const sharer = current === null ? null : event.users.find((one) => one.id === current.id) ?? null;
        if (current !== null && sharer === null) dropPeer(current.id);
        for (const peerId of [...watched.keys()]) {
          if (!event.users.some((one) => one.id === peerId)) dropPeer(peerId);
        }
        set({ participants: event.users, sharer });
        return;
      }
      case 'info':
        if (event.title !== '') set({ meetingTitle: event.title });
        return;
      case 'share-started':
        // This side's own start comes back too; `localSharing` already says it.
        if (event.userId !== '' && event.userId !== snapshot.me) {
          set({ sharer: snapshot.participants.find((one) => one.id === event.userId) ?? { id: event.userId, name: '' } });
        }
        return;
      case 'share-stopped':
      case 'left':
        if (snapshot.sharer?.id === event.userId) {
          dropPeer(event.userId);
          set({ sharer: null });
        }
        return;
      case 'producer':
        if (event.kind === 'video' && event.peerId !== snapshot.me) void watch(run, event.producerId, event.peerId);
        return;
      case 'producer-closed':
        dropProducer(event.producerId);
        return;
    }
  }

  function onConnection(run: number, state: ConnectionState): void {
    if (!inMeeting(run)) return;
    if (state === 'reconnected') {
      void rejoin(run);
      return;
    }
    if (state === 'failed') {
      leaveWith('MEETING_SERVER_UNREACHABLE');
      return;
    }
    // The service dropped this member's media with the old connection: the share is over, the pictures are gone.
    cancelRecheck();
    const wasSharing = snapshot.localSharing;
    releaseShare();
    clearPictures();
    joined = false;
    set({
      connection: 'reconnecting',
      media: false,
      sharer: null,
      localSharing: false,
      notice: wasSharing ? infoNotice('MEETING_SHARE_ENDED_DISCONNECT') : infoNotice('MEETING_DISCONNECTED'),
      streams: snapshot.streams + 1,
    });
  }

  /** With a new socket id this is a new participant to the service: the employee is read again, the room joined again. */
  async function rejoin(run: number): Promise<void> {
    const line = signaling;
    const roomId = snapshot.roomId;
    if (line === null || roomId === null) return;
    try {
      const fresh = await session();
      if (!inMeeting(run)) return;
      employee = fresh;
      const userId = line.socketId();
      const welcome = await within(timeouts.join, line.join(roomId, userId, fresh.displayName, snapshot.meetingTitle), 'MEETING_JOIN_TIMEOUT');
      if (!inMeeting(run)) return;
      joined = true;
      recheckFailures = 0;
      set({
        me: userId,
        connection: 'connected',
        meetingTitle: welcome.title || snapshot.meetingTitle,
        participants: snapshot.participants.some((one) => one.id === userId) ? snapshot.participants : [...snapshot.participants, { id: userId, name: fresh.displayName }],
        notice: { code: 'MEETING_RECONNECTED', tone: 'success' },
      });
      scheduleRecheck(run);
      await prepareMedia(run, roomId);
    } catch (error) {
      if (!inMeeting(run)) return;
      leaveWith(failureOf(error).code, failureOf(error).params);
    }
  }

  /** A refusal of the Host while no meeting is running: the lobby states it. */
  function refusedInLobby(failure: MeetingFailure): void {
    const status = LOBBY_STATUS[failure.code];
    set({
      busy: '',
      lobby: status ?? snapshot.lobby,
      account: status === undefined ? snapshot.account : null,
      notice: status === undefined ? errorNotice(failure.code, failure.params) : null,
    });
  }

  async function enter(roomId: string, topic: string, useDefaultTitle = false): Promise<void> {
    if (snapshot.phase !== 'lobby' || snapshot.busy !== '') return;
    const run = ++generation;
    set({ busy: 'join', notice: null });
    let fresh: Session;
    try {
      fresh = await session();
    } catch (error) {
      if (run === generation) refusedInLobby(failureOf(error));
      return;
    }
    if (run !== generation) return;
    employee = fresh;
    const resolvedTopic = topic !== '' ? topic : (useDefaultTitle ? defaultTitle(fresh.displayName) : '');
    set({ lobby: 'ready', account: fresh.displayName });
    const line = createSignaling({ connect: options.connect, timeoutMs: timeouts.signal });
    signaling = line;
    line.onRoom((event) => onRoom(run, event));
    line.onConnection((state) => onConnection(run, state));
    try {
      await within(timeouts.join, line.open(fresh.serverUrl), 'MEETING_JOIN_TIMEOUT');
      if (run !== generation) return;
      // The participant id is the socket's id: the service keys the room by it and compares it with the socket.
      const userId = line.socketId();
      if (userId === '') throw new MeetingFailure('MEETING_JOIN_TIMEOUT');
      const welcome = await within(timeouts.join, line.join(roomId, userId, fresh.displayName, resolvedTopic), 'MEETING_JOIN_TIMEOUT');
      if (run !== generation) return;
      joined = true;
      recheckFailures = 0;
      set({
        phase: 'in-meeting',
        roomId,
        me: userId,
        meetingTitle: welcome.title || resolvedTopic,
        participants: snapshot.participants.length > 0 ? snapshot.participants : [{ id: userId, name: fresh.displayName }],
        connection: 'connected',
        localSharing: false,
        media: false,
        invite: 'idle',
        busy: '',
        streams: 0,
      });
      scheduleRecheck(run);
      await prepareMedia(run, roomId);
    } catch (error) {
      if (run !== generation) return;
      const failure = failureOf(error);
      teardown();
      set({ busy: '', notice: errorNotice(failure.code, failure.params) });
    }
  }

  async function refreshAccount(): Promise<void> {
    if (accountFlight !== null) return accountFlight;
    if (snapshot.phase !== 'lobby') return;
    set({ lobby: 'checking' });
    accountFlight = (async () => {
      try {
        const fresh = await session();
        if (snapshot.phase !== 'lobby') return;
        employee = fresh;
        set({ lobby: 'ready', account: fresh.displayName });
      } catch (error) {
        if (snapshot.phase !== 'lobby') return;
        const failure = failureOf(error);
        set({ lobby: LOBBY_STATUS[failure.code] ?? 'host-unavailable', account: null });
      } finally {
        accountFlight = null;
      }
    })();
    return accountFlight;
  }

  async function start(topic = ''): Promise<void> {
    await enter(newRoomId(), topic.trim().slice(0, TOPIC_LIMIT), true);
  }

  async function join(input: string): Promise<void> {
    const parsed = parseRoomInput(input);
    if (!parsed.ok) {
      if (snapshot.phase === 'lobby' && snapshot.busy === '') set({ notice: errorNotice('MEETING_BAD_INPUT', { example: ROOM_ID_EXAMPLE }) });
      return;
    }
    await enter(parsed.roomId, '', false);
  }

  const sharerElsewhere = (): Participant | null => {
    const { sharer } = snapshot;
    return sharer !== null && sharer.id !== snapshot.me ? sharer : null;
  };

  /** How a capture that did not happen reads: quietly when the person chose nothing or the system refused it, and on a Mac with where that is allowed. */
  function captureRefused(error: unknown): Notice {
    const name = (error as { name?: unknown } | null)?.name;
    if (name !== 'NotAllowedError' && name !== 'AbortError') return errorNotice('MEETING_MEDIA_FAILED');
    return infoNotice(macOs() ? 'MEETING_SHARE_CANCELLED_MAC' : 'MEETING_SHARE_CANCELLED');
  }

  async function share(): Promise<void> {
    const run = generation;
    const { phase, busy, localSharing } = snapshot;
    if (phase !== 'in-meeting' || busy !== '' || localSharing) return;
    if (snapshot.connection !== 'connected') {
      set({ notice: infoNotice('MEETING_DISCONNECTED') });
      return;
    }
    if (!captureAvailable()) {
      set({ notice: errorNotice('MEETING_SHARE_UNSUPPORTED') });
      return;
    }
    if (!snapshot.media) {
      set({ notice: errorNotice('MEETING_MEDIA_UNAVAILABLE') });
      return;
    }
    const busySharer = sharerElsewhere();
    if (busySharer !== null) {
      set({ notice: errorNotice('MEETING_SHARE_BUSY', { name: busySharer.name }) });
      return;
    }
    set({ busy: 'share', notice: null });
    try {
      // The employee is read again before anything leaves this desktop.
      const fresh = await session();
      if (!inMeeting(run)) return;
      employee = fresh;
      const taken = sharerElsewhere();
      if (taken !== null) {
        set({ notice: errorNotice('MEETING_SHARE_BUSY', { name: taken.name }) });
        return;
      }
      let stream: MediaStream;
      try {
        stream = await displayMedia();
      } catch (error) {
        // Nothing chosen, or the system would not allow it: nothing is left to repair.
        if (inMeeting(run)) set({ notice: captureRefused(error) });
        return;
      }
      if (!inMeeting(run)) {
        stopTracks(stream);
        return;
      }
      const track = stream.getVideoTracks()[0];
      const media = sfu;
      if (track === undefined || media === null) {
        stopTracks(stream);
        set({ notice: errorNotice(track === undefined ? 'MEETING_MEDIA_FAILED' : 'MEETING_MEDIA_UNAVAILABLE') });
        return;
      }
      let made: SfuTrackSource;
      try {
        made = await media.produce(track);
      } catch {
        stopTracks(stream);
        if (inMeeting(run)) set({ notice: errorNotice('MEETING_MEDIA_FAILED') });
        return;
      }
      if (!inMeeting(run) || sfu !== media) {
        made.close();
        stopTracks(stream);
        return;
      }
      producer = made;
      local = stream;
      // The system's own "stop sharing" ends the track: the share ends with it.
      track.addEventListener('ended', () => {
        if (inMeeting(run) && snapshot.localSharing) endShare(infoNotice('MEETING_SHARE_ENDED'));
      });
      const roomId = snapshot.roomId;
      if (roomId !== null) signaling?.notify('screen-share-started', roomId, snapshot.me);
      set({ localSharing: true, streams: snapshot.streams + 1 });
    } catch (error) {
      if (!inMeeting(run)) return;
      const failure = failureOf(error);
      if (IDENTITY_LOST.has(failure.code)) {
        leaveWith(failure.code, failure.params);
        return;
      }
      set({ notice: errorNotice(failure.code, failure.params) });
    } finally {
      if (inMeeting(run)) set({ busy: '' });
    }
  }

  /** Ends this side's share from this side, and says so unless `notice` says more. */  function endShare(notice: Notice): void {
    releaseShare();
    set({ localSharing: false, streams: snapshot.streams + 1, notice });
  }

  async function stopShare(): Promise<void> {
    if (!snapshot.localSharing || snapshot.busy === 'share') return;
    endShare(infoNotice('MEETING_SHARE_ENDED'));
  }

  const inviteLinkOf = (): string => employee !== null && snapshot.roomId !== null ? inviteLink(employee.serverUrl, snapshot.roomId) : '';
  const inviteTextOf = (): string => {
    const link = inviteLinkOf();
    if (link === '' || snapshot.roomId === null) return '';
    if (!options.formatInvite) return link;
    return options.formatInvite({
      sender: employee?.displayName ?? snapshot.account ?? '',
      title: snapshot.meetingTitle,
      roomId: snapshot.roomId,
      link,
    });
  };

  async function writeWithFeedback(text: string, target: 'copied' | 'code-copied'): Promise<void> {
    if (text === '' || copying) return;
    copying = true;
    try {
      await writeClipboard(text);
      if (snapshot.phase !== 'in-meeting') return;
      cancelCopied();
      set({ invite: target });
      copied = setTimeout(() => {
        copied = null;
        if (snapshot.invite === target) set({ invite: 'idle' });
      }, timeouts.copied);
      copied.unref?.();
    } catch {
      // The clipboard is not to be had here: the invite is shown to be copied by hand.
      if (snapshot.phase === 'in-meeting') set({ invite: 'manual' });
    } finally {
      copying = false;
    }
  }

  async function copyInvite(): Promise<void> {
    await writeWithFeedback(inviteTextOf(), 'copied');
  }

  async function copyCode(): Promise<void> {
    if (snapshot.roomId === null) return;
    await writeWithFeedback(snapshot.roomId, 'code-copied');
  }

  async function leave(): Promise<void> {
    if (snapshot.phase !== 'in-meeting') return;
    leaveWith('MEETING_LEFT');
  }

  function dispose(): void {
    generation += 1;
    cancelRecheck();
    cancelCopied();
    releaseShare();
    teardown();
    listeners.clear();
  }

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    get openAccountSettings() { return options.openAccountSettings; },
    refreshAccount,
    start,
    join,
    share,
    stopShare,
    copyInvite,
    copyCode,
    leave,
    remoteStream: () => {
      const { sharer } = snapshot;
      return sharer === null ? null : watched.get(sharer.id)?.stream ?? null;
    },
    localStream: () => (snapshot.localSharing && local !== null ? local : null),
    inviteLink: inviteLinkOf,
    inviteText: inviteTextOf,
    dispose,
  };
}
