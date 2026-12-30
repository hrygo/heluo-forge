import { MeetingFailure } from './failures.ts';

export interface Participant {
  /** The participant's id on the service: its socket id. */
  readonly id: string;
  readonly name: string;
}

/**
 * The transport under the signaling: a Socket.IO socket, or whatever a test
 * hands in. Only what the signaling uses.
 */
export interface SignalSocket {
  readonly connected: boolean;
  readonly id: string | undefined;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  off(event: string, listener: (...args: unknown[]) => void): unknown;
  emit(event: string, ...args: unknown[]): unknown;
  disconnect(): unknown;
}

export type Connect = (serverUrl: string) => SignalSocket;

/**
 * What the page asks of the service, and the event the service answers the
 * requester with. The answers carry no request id, so one request is in flight
 * at a time.
 */
const ANSWERS = {
  'get-router-rtp-capabilities': 'router-rtp-capabilities',
  'create-webrtc-transport': 'webrtc-transport-created',
  'connect-transport': 'transport-connected',
  produce: 'produce-accepted',
  consume: 'consume-accepted',
  'resume-consumer': 'consumer-resumed',
} as const;
export type RequestName = keyof typeof ANSWERS;

/** A request of the page: the arguments go out in order, the answer comes back as is. */
export type Requester = (name: RequestName, args: readonly unknown[]) => Promise<unknown>;

export type RoomEvent =
  | { type: 'users'; users: Participant[] }
  | { type: 'info'; title: string }
  | { type: 'share-started'; userId: string }
  | { type: 'share-stopped'; userId: string }
  | { type: 'producer'; producerId: string; peerId: string; kind: string }
  | { type: 'producer-closed'; producerId: string }
  | { type: 'left'; userId: string };

/** `reconnecting` and `reconnected` follow each other while the service is unreachable; `failed` ends the attempts. */
export type ConnectionState = 'reconnecting' | 'reconnected' | 'failed';

const ROOM_EVENTS: readonly string[] = [
  'room-users', 'room-info', 'screen-share-started', 'screen-share-stopped', 'new-producer', 'producer-closed', 'user-disconnected',
];

const NAME_LIMIT = 64;
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

/** The room's list as the service sends it, without duplicates and with each name kept short. */
function participants(value: unknown): Participant[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: Participant[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const id = text(item.id);
    if (id === '' || seen.has(id)) continue;
    seen.add(id);
    const name = text(item.username).slice(0, NAME_LIMIT);
    out.push({ id, name: name === '' ? id : name });
  }
  return out;
}

export interface Signaling {
  /** Connects to the service; refused when it cannot be reached. */
  open(serverUrl: string): Promise<void>;
  /** Join as `userId`, the socket's own id: the service keys the room by it and compares it with the socket. Resolves with the meeting's title. */
  join(roomId: string, userId: string, displayName: string, meetingTitle: string): Promise<{ title: string }>;
  /** One request at a time; each times out on its own. */
  request: Requester;
  /** Tell the service something it does not answer; nothing goes out while disconnected. */
  notify(event: string, ...args: unknown[]): void;
  onRoom(listener: (event: RoomEvent) => void): void;
  onConnection(listener: (state: ConnectionState) => void): void;
  /** The socket's id, empty before the first connection. */
  socketId(): string;
  isConnected(): boolean;
  /** Ends the connection; the signaling cannot be opened again. */
  close(): void;
}

/**
 * The signaling to the meeting service over one socket: the room join, the
 * requests the media needs, and the room's events. The socket is created when
 * the signaling first opens, and is the signaling's to close.
 */
export function createSignaling({ connect, timeoutMs = 8000 }: { connect: Connect; timeoutMs?: number }): Signaling {
  const roomListeners = new Set<(event: RoomEvent) => void>();
  const connectionListeners = new Set<(state: ConnectionState) => void>();
  let socket: SignalSocket | null = null;
  let address = '';
  let opened: Promise<void> | null = null;
  let everConnected = false;
  let closed = false;
  let tail: Promise<unknown> = Promise.resolve();

  function roomEvent(name: string): (...args: unknown[]) => void {
    return (...args: unknown[]) => {
      const [first] = args;
      const tell = (event: RoomEvent) => { for (const listener of roomListeners) listener(event); };
      switch (name) {
        case 'room-users': tell({ type: 'users', users: participants(first) }); return;
        case 'room-info':
          if (isRecord(first)) tell({ type: 'info', title: text(first.meetingTitle) });
          return;
        case 'screen-share-started': if (text(first) !== '') tell({ type: 'share-started', userId: text(first) }); return;
        case 'screen-share-stopped': if (text(first) !== '') tell({ type: 'share-stopped', userId: text(first) }); return;
        case 'new-producer':
          if (isRecord(first) && text(first.producerId) !== '' && text(first.peerId) !== '') {
            tell({ type: 'producer', producerId: text(first.producerId), peerId: text(first.peerId), kind: text(first.kind) });
          }
          return;
        case 'producer-closed':
          if (isRecord(first) && text(first.producerId) !== '') tell({ type: 'producer-closed', producerId: text(first.producerId) });
          return;
        case 'user-disconnected': if (text(first) !== '') tell({ type: 'left', userId: text(first) }); return;
        default: return; // `room-full` answers a join; it is read there.
      }
    };
  }

  const tellConnection = (state: ConnectionState) => { for (const listener of connectionListeners) listener(state); };
  // The first connection is awaited by `open`; each one after a drop is news to the room.
  const onConnect = () => {
    if (everConnected) tellConnection('reconnected');
    everConnected = true;
  };
  const onDisconnect = () => { if (everConnected) tellConnection('reconnecting'); };
  // Before the first connection there is nothing to retry for the person: the service was not reached.
  const onConnectError = () => { if (!everConnected) tellConnection('failed'); };
  const onReconnectFailed = () => tellConnection('failed');
  const roomHandlers: ReadonlyArray<readonly [string, (...args: unknown[]) => void]> = ROOM_EVENTS.map((name) => [name, roomEvent(name)]);
  const connectionHandlers: ReadonlyArray<readonly [string, () => void]> = [
    ['connect', onConnect], ['disconnect', onDisconnect], ['connect_error', onConnectError], ['reconnect_failed', onReconnectFailed],
  ];

  /** The socket, created on first use and listening from then on. */
  function line(): SignalSocket {
    if (closed) throw new MeetingFailure('MEETING_FAILED');
    if (socket === null) {
      socket = connect(address);
      for (const [name, handler] of roomHandlers) socket.on(name, handler);
      for (const [name, handler] of connectionHandlers) socket.on(name, handler);
    }
    return socket;
  }

  function open(serverUrl: string): Promise<void> {
    if (opened !== null) return opened;
    address = serverUrl;
    const current = line();
    opened = new Promise<void>((resolve, reject) => {
      let settled = false;
      const settle = (outcome: () => void) => {
        if (settled) return;
        settled = true;
        current.off('connect', connected);
        current.off('connect_error', unreachable);
        outcome();
      };
      // A socket already connected when listened to never announces that first connection again.
      const connected = () => { everConnected = true; settle(() => resolve()); };
      const unreachable = () => settle(() => reject(new MeetingFailure('MEETING_SERVER_UNREACHABLE')));
      current.on('connect', connected);
      current.on('connect_error', unreachable);
      if (current.connected) connected();
    });
    return opened;
  }

  function join(roomId: string, userId: string, displayName: string, meetingTitle: string): Promise<{ title: string }> {
    const current = line();
    return new Promise<{ title: string }>((resolve, reject) => {
      let settled = false;
      const settle = (outcome: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        current.off('room-info', info);
        current.off('room-full', full);
        current.off('error', refused);
        outcome();
      };
      // `room-info` goes to the whole room each time someone joins: only the one for this room answers this join.
      const info = (payload: unknown) => {
        if (isRecord(payload) && text(payload.roomId) === roomId) settle(() => resolve({ title: text(payload.meetingTitle) }));
      };
      const full = (room: unknown) => { if (room === roomId) settle(() => reject(new MeetingFailure('MEETING_ROOM_FULL'))); };
      const refused = () => settle(() => reject(new MeetingFailure('MEETING_SERVER_ERROR')));
      // A join the service does not answer is a join that timed out: the person was never in the meeting.
      const timer = setTimeout(() => settle(() => reject(new MeetingFailure('MEETING_JOIN_TIMEOUT'))), timeoutMs);
      current.on('room-info', info);
      current.on('room-full', full);
      current.on('error', refused);
      current.emit('join-room', roomId, userId, displayName, meetingTitle);
    });
  }

  /** One request at a time: the next goes out when this one is answered, refused or timed out. */
  function request(name: RequestName, args: readonly unknown[]): Promise<unknown> {
    const run = (): Promise<unknown> => {
      const current = line();
      const answer = ANSWERS[name];
      return new Promise<unknown>((resolve, reject) => {
        let settled = false;
        const settle = (outcome: () => void) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          current.off(answer, replied);
          current.off('error', refused);
          outcome();
        };
        const replied = (payload: unknown) => settle(() => resolve(payload));
        const refused = () => settle(() => reject(new MeetingFailure('MEETING_SERVER_ERROR')));
        const timer = setTimeout(() => settle(() => reject(new MeetingFailure('MEETING_SIGNAL_TIMEOUT'))), timeoutMs);
        current.on(answer, replied);
        current.on('error', refused);
        current.emit(name, ...args);
      });
    };
    const result = tail.then(run, run);
    tail = result.catch(() => undefined);
    return result;
  }

  /** Tell the service something it does not answer. */
  function notify(event: string, ...args: unknown[]): void {
    if (socket === null || closed || !socket.connected) return;
    socket.emit(event, ...args);
  }

  function close(): void {
    if (closed) return;
    closed = true;
    const current = socket;
    socket = null;
    if (current === null) return;
    for (const [name, handler] of roomHandlers) current.off(name, handler);
    for (const [name, handler] of connectionHandlers) current.off(name, handler);
    current.disconnect();
  }

  return {
    open, join, request, notify, close,
    onRoom: (listener) => { roomListeners.add(listener); },
    onConnection: (listener) => { connectionListeners.add(listener); },
    socketId: () => socket?.id ?? '',
    isConnected: () => socket !== null && socket.connected,
  };
}
