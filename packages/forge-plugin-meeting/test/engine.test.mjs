import assert from 'node:assert/strict';
import test from 'node:test';
import { MeetingFailure } from '../src/client/failures.ts';
import { createMeetingEngine } from '../src/client/room.ts';

const SERVICE = 'http://meeting.corp.example:3000';
const ROOM = 'ABC-123-DEF';
const tick = () => new Promise((resolve) => setImmediate(resolve));

/** What the page's `MediaStream` is, as far as the engine uses it. */
class FakeMediaStream {
  constructor(tracks = []) { this.tracks = [...tracks]; }
  getTracks() { return [...this.tracks]; }
  getVideoTracks() { return this.tracks.filter((track) => track.kind === 'video'); }
}
globalThis.MediaStream = FakeMediaStream;

let trackNumber = 0;
function fakeTrack(kind = 'video') {
  const listeners = {};
  return {
    id: `track-${trackNumber += 1}`, kind, stopped: false, listeners,
    stop() { this.stopped = true; },
    addEventListener(event, listener) { listeners[event] = listener; },
    end() { listeners.ended?.(); },
  };
}

const streamOf = (tracks) => new FakeMediaStream(tracks);

/** Waits for `predicate`, giving the timers a chance to fire; fails with `message` after about `rounds` turns. */
async function until(predicate, message, rounds = 700) {
  for (let round = 0; round < rounds; round += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 3));
  }
  assert.fail(message);
}

/**
 * The meeting service as its source behaves, for one test: who joined, what
 * was told to it, and what it tells back.
 */
class FakeService {
  constructor({ title = '屏幕共享会议', users = [], full = false, answerJoin = true } = {}) {
    this.title = title;
    this.users = users;
    this.full = full;
    this.answerJoin = answerJoin;
    this.refuseProduce = false;
    this.holdCapabilities = false;
    this.heldCapabilities = [];
    this.joins = [];
    this.told = [];
    this.sockets = [];
    this.producers = new Map();
    this.sharer = null;
    this.counter = 0;
    this.nextId = 0;
  }

  socket() {
    const service = this;
    const socket = {
      id: undefined, connected: false, joined: null, handlers: new Map(), sent: [], disconnects: 0,
      on(event, listener) {
        if (!socket.handlers.has(event)) socket.handlers.set(event, new Set());
        socket.handlers.get(event).add(listener);
      },
      off(event, listener) { socket.handlers.get(event)?.delete(listener); },
      server(event, ...args) { for (const listener of [...socket.handlers.get(event) ?? []]) listener(...args); },
      disconnect() { socket.disconnects += 1; socket.connected = false; socket.joined = null; service.drop(socket); },
      emit(event, ...args) { socket.sent.push([event, ...args]); service.hear(socket, event, args); },
      /** The connection drops: the service loses this member and tells the others. */
      drop() {
        socket.connected = false;
        socket.server('disconnect', 'transport close');
        service.drop(socket);
        socket.joined = null;
      },
      /** Connected on the next turn, as a real socket is. */
      connect() {
        setTimeout(() => { socket.id = `socket-${service.nextId += 1}`; socket.connected = true; service.sockets.push(socket); socket.server('connect'); }, 0);
        return socket;
      },
    };
    return socket;
  }

  /** What the room's sockets other than `sender` are told. */
  room(sender, event, ...args) {
    for (const other of this.sockets) if (other !== sender && other.joined !== null && other.connected) other.server(event, ...args);
  }

  drop(socket) {
    if (socket.joined === null) return;
    this.users = this.users.filter((one) => one.id !== socket.id);
    if (this.sharer === socket.id) {
      this.sharer = null;
      this.room(socket, 'screen-share-stopped', socket.id);
    }
    this.room(socket, 'user-disconnected', socket.id);
  }

  hear(socket, event, args) {
    this.told.push([event, ...args]);
    switch (event) {
      case 'join-room': {
        const [roomId, userId, username, meetingTitle] = args;
        this.joins.push({ roomId, userId, username, meetingTitle });
        if (!this.answerJoin) return;
        if (this.full) { socket.server('room-full', roomId); return; }
        socket.joined = roomId;
        if (!this.users.some((one) => one.id === userId)) this.users = [...this.users, { id: userId, username }];
        for (const member of this.sockets) if (member.joined === roomId) {
          member.server('room-users', this.users);
          member.server('room-info', { meetingTitle: this.title || meetingTitle, roomId });
        }
        if (this.sharer !== null) socket.server('screen-share-started', this.sharer);
        for (const [producerId, producer] of this.producers) {
          socket.server('new-producer', { producerId, peerId: producer.peerId, kind: 'video' });
        }
        return;
      }
      case 'get-router-rtp-capabilities':
        if (this.holdCapabilities) {
          this.heldCapabilities.push(() => socket.server('router-rtp-capabilities', { codecs: [] }));
          return;
        }
        socket.server('router-rtp-capabilities', { codecs: [] });
        return;
      case 'create-webrtc-transport': socket.server('webrtc-transport-created', { id: `${args[1]}-transport` }); return;
      case 'connect-transport': socket.server('transport-connected'); return;
      case 'produce':
        if (this.refuseProduce) { socket.server('error', { message: 'refused' }); return; }
        {
        const producerId = `producer-${this.counter += 1}`;
        this.producers.set(producerId, { peerId: socket.id });
        socket.server('produce-accepted', { id: producerId });
        this.room(socket, 'new-producer', { producerId, peerId: socket.id, kind: 'video' });
        return;
      }
      case 'consume': socket.server('consume-accepted', { id: `consumer-${this.counter += 1}`, producerId: args[0].producerId, kind: 'video', rtpParameters: {} }); return;
      case 'resume-consumer': socket.server('consumer-resumed'); return;
      case 'close-producer': this.producers.delete(args[0].producerId); this.room(socket, 'producer-closed', { producerId: args[0].producerId }); return;
      case 'screen-share-started':
        this.sharer = args[1];
        for (const member of this.sockets) if (member.joined !== null) member.server('screen-share-started', args[1]);
        return;
      case 'stop-screen-share':
        if (this.sharer === socket.id) {
          this.sharer = null;
          for (const member of this.sockets) if (member.joined !== null) member.server('screen-share-stopped', socket.id);
        }
        return;
      case 'leave-room':
        this.users = this.users.filter((one) => one.id !== args[1]);
        this.room(socket, 'user-disconnected', args[1]);
        return;
      default: return;
    }
  }
}

/** A mediasoup device whose transports behave as the library's do, as far as the plugin uses them. */
function fakeDevice() {
  return {
    rtpCapabilities: { codecs: [] },
    async load() {},
    createSendTransport(options) { return fakeTransport('send', options); },
    createRecvTransport(options) { return fakeTransport('recv', options); },
  };
}

function fakeTransport(kind) {
  const handlers = {};
  return {
    id: `${kind}-transport`, handlers, closed: false,
    on(event, listener) { handlers[event] = listener; },
    close() { this.closed = true; },
    async produce() {
      const answer = await new Promise((resolve, reject) => handlers.produce({ kind: 'video', rtpParameters: {} }, resolve, reject));
      return { id: answer.id, close() {} };
    },
    async consume(options) {
      return { id: options.id, producerId: options.producerId, track: fakeTrack(), on() {}, close() {} };
    },
  };
}

/** An engine on a fake service, with the page's abilities replaced by knobs. */
function world({ service: serviceOptions = {}, mac = false, recheck = 10_000, formatInvite = undefined } = {}) {
  const service = serviceOptions instanceof FakeService ? serviceOptions : new FakeService(serviceOptions);
  const sockets = [];
  const asked = [];
  const captured = [];
  const clipboard = [];
  const knobs = {
    session: { displayName: '张三', serverUrl: SERVICE },
    sessionFailure: null,
    capture: async () => streamOf([fakeTrack()]),
    captureAvailable: true,
    clipboardFails: false,
    mediaFails: false,
  };
  const engine = createMeetingEngine({
    fetchSession: async () => { asked.push(1); if (knobs.sessionFailure) throw knobs.sessionFailure; return knobs.session; },
    connect: () => { const socket = service.socket(); sockets.push(socket); return socket.connect(); },
    createDevice: () => { if (knobs.mediaFails) throw new TypeError('UnsupportedDevice'); return fakeDevice(); },
    displayMedia: () => { captured.push(1); return knobs.capture(); },
    captureAvailable: () => knobs.captureAvailable,
    macOs: () => mac,
    formatInvite,
    writeClipboard: async (text) => { if (knobs.clipboardFails) throw new Error('NotAllowed'); clipboard.push(text); },
    createRoomId: () => ROOM,
    timeouts: { join: 2_000, signal: 2_000, recheck, copied: 15 },
  });
  const changes = [];
  engine.subscribe(() => changes.push(engine.getSnapshot().phase));
  return { engine, service, sockets, asked, captured, clipboard, knobs, changes };
}

/** Starts a meeting and waits until its media is ready. */
async function inMeeting(w, topic = '') {
  await w.engine.start(topic);
  await until(() => w.engine.getSnapshot().media, 'media ready');
  return w.engine.getSnapshot();
}

const failure = (code) => new MeetingFailure(code);
const noScreen = async () => { throw new Error('no screen is asked for in these meetings'); };

test('the lobby asks the Host who is signed in, and states what it is told', async () => {
  const w = world();
  assert.equal(w.engine.getSnapshot().phase, 'lobby');
  assert.equal(w.engine.getSnapshot().lobby, 'checking');
  const first = w.engine.refreshAccount();
  const second = w.engine.refreshAccount();
  const third = w.engine.refreshAccount();
  await Promise.all([first, second, third]);
  let state = w.engine.getSnapshot();
  assert.equal(state.lobby, 'ready');
  assert.equal(state.account, '张三');
  assert.equal(w.asked.length, 1);

  for (const [code, lobby] of [
    ['MEETING_IAM_REQUIRED', 'iam-required'], ['MEETING_CONFIG_INCOMPLETE', 'config-incomplete'],
    ['MEETING_HOST_UNAVAILABLE', 'host-unavailable'], ['MEETING_FORBIDDEN', 'forbidden'], ['MEETING_AUTH_REQUIRED', 'forbidden'],
  ]) {
    w.knobs.sessionFailure = failure(code);
    await w.engine.refreshAccount();
    state = w.engine.getSnapshot();
    assert.equal(state.lobby, lobby, code);
    assert.equal(state.account, null, code);
    assert.equal(state.notice, null, 'the lobby states it in its status, not as a message');
  }
  w.knobs.sessionFailure = new TypeError('not ours');
  await w.engine.refreshAccount();
  assert.equal(w.engine.getSnapshot().lobby, 'host-unavailable');
  w.knobs.sessionFailure = null;
  // Not asked again while in a meeting.
  await inMeeting(w);
  const askedBefore = w.asked.length;
  await w.engine.refreshAccount();
  assert.equal(w.asked.length, askedBefore);
});

test('starting a meeting joins it as the socket id, with the employee name and the topic, and readies the media', async () => {
  const w = world({ service: { title: '' } });
  const state = await inMeeting(w, ' 周会 ');
  assert.equal(w.service.joins.length, 1);
  const [join] = w.service.joins;
  assert.deepEqual([join.roomId, join.userId, join.username, join.meetingTitle], [ROOM, 'socket-1', '张三', '周会']);
  assert.equal(join.userId, w.sockets[0].id, 'the participant id is the socket id, as the service compares them');
  assert.equal(state.phase, 'in-meeting');
  assert.equal(state.roomId, ROOM);
  assert.equal(state.meetingTitle, '周会', 'the title is the one the service states for the room');
  assert.equal(state.me, 'socket-1');
  assert.deepEqual(state.participants, [{ id: 'socket-1', name: '张三' }]);
  assert.equal(state.media, true);
  assert.equal(state.busy, '');
  assert.equal(state.connection, 'connected');
  assert.deepEqual(state.participants.length, 1);
  assert.deepEqual(w.changes.slice(0, 3), ['lobby', 'lobby', 'lobby']);
  assert.ok(w.changes.includes('in-meeting'));
  const asked = w.service.told.map(([event]) => event);
  assert.deepEqual(asked.slice(0, 5), ['join-room', 'get-router-rtp-capabilities', 'create-webrtc-transport', 'create-webrtc-transport']);
});

test('joining reads a meeting code or closed-loop invite text; web URLs and nonsense are refused before anything is asked', async () => {
  const w = world();
  await w.engine.join('abc 123 def');
  await until(() => w.engine.getSnapshot().media, 'joined by typed code');
  assert.equal(w.service.joins[0].roomId, ROOM);
  await w.engine.leave();
  await w.engine.join(`张三 邀请你加入小原会议\n会议号：${ROOM}`);
  await until(() => w.engine.getSnapshot().media, 'joined by closed-loop invite text');
  assert.equal(w.service.joins[1].roomId, ROOM);
  assert.equal(w.service.joins[1].meetingTitle, '');
  await w.engine.leave();

  const quiet = world();
  for (const input of ['', 'nonsense', `http://meeting.corp.example:3000/?roomId=${ROOM}`, 'http://x/?roomId=nope']) await quiet.engine.join(input);
  assert.equal(quiet.service.sockets.length, 0, 'nothing is connected for an input that is no code');
  assert.equal(quiet.asked.length, 0);
  const state = quiet.engine.getSnapshot();
  assert.equal(state.phase, 'lobby');
  assert.deepEqual(state.notice, { code: 'MEETING_BAD_INPUT', params: { example: 'ABC-123-DEF' }, tone: 'error' });
});

test('a full room, an unreachable service and a silent service each bring the person back to the lobby with the reason', async () => {
  const full = world({ service: { full: true } });
  await full.engine.start();
  let state = full.engine.getSnapshot();
  assert.equal(state.phase, 'lobby');
  assert.equal(state.notice.code, 'MEETING_ROOM_FULL');
  assert.equal(full.sockets[0].disconnects, 1, 'the socket is closed');

  const dark = world();
  const socket = dark.service.socket();
  dark.sockets.push(socket);
  // Nothing answers: the page gives up after its own wait.
  dark.engine = createMeetingEngine({
    fetchSession: async () => ({ displayName: '张三', serverUrl: SERVICE }),
    connect: () => socket,
    createDevice: fakeDevice,
    displayMedia: noScreen,
    captureAvailable: () => false,
    timeouts: { join: 20, signal: 20 },
  });
  const starting = dark.engine.start();
  await until(() => dark.service.told.length === 0 && dark.engine.getSnapshot().busy === 'join', 'waiting for the connection');
  socket.server('connect_error', new Error('refused'));
  await starting;
  state = dark.engine.getSnapshot();
  assert.equal(state.phase, 'lobby');
  assert.equal(state.notice.code, 'MEETING_SERVER_UNREACHABLE');
  assert.equal(socket.disconnects, 1);

  const silent = world({ service: { answerJoin: false } });
  const engine = createMeetingEngine({
    fetchSession: async () => ({ displayName: '张三', serverUrl: SERVICE }),
    connect: () => silent.service.socket().connect(),
    createDevice: fakeDevice,
    displayMedia: noScreen,
    captureAvailable: () => false,
    timeouts: { join: 20, signal: 20 },
  });
  await engine.start();
  state = engine.getSnapshot();
  assert.equal(state.phase, 'lobby');
  assert.equal(state.notice.code, 'MEETING_JOIN_TIMEOUT');
});

test('when the Host refuses before a meeting, the lobby states it and nothing is connected', async () => {
  const w = world();
  w.knobs.sessionFailure = failure('MEETING_IAM_REQUIRED');
  await w.engine.start();
  let state = w.engine.getSnapshot();
  assert.equal(state.phase, 'lobby');
  assert.equal(state.lobby, 'iam-required');
  assert.equal(state.notice, null);
  assert.equal(w.service.sockets.length, 0);
  w.knobs.sessionFailure = failure('MEETING_HOST_UNAVAILABLE');
  await w.engine.start();
  assert.equal(w.engine.getSnapshot().lobby, 'host-unavailable');
});

test('one action at a time: a second start or join while one is on its way does nothing', async () => {
  const w = world();
  const first = w.engine.start();
  const second = w.engine.join(ROOM);
  const third = w.engine.start();
  assert.equal(w.engine.getSnapshot().busy, 'join');
  assert.equal(w.engine.getSnapshot().phase, 'lobby');
  await Promise.all([first, second, third]);
  await until(() => w.engine.getSnapshot().media, 'media ready');
  assert.equal(w.service.sockets.length, 1);
  assert.equal(w.service.joins.length, 1);
  assert.equal(w.engine.getSnapshot().busy, '');
});

test('sharing asks for a screen, produces it as the socket id, and tells the service the share started', async () => {
  const w = world();
  await inMeeting(w);
  const askedBefore = w.asked.length;
  const sharing = w.engine.share();
  assert.equal(w.engine.getSnapshot().busy, 'share');
  await sharing;
  let state = w.engine.getSnapshot();
  assert.equal(w.captured.length, 1);
  assert.equal(w.asked.length, askedBefore + 1, 'the employee is read again before anything leaves');
  const told = w.service.told.map(([event]) => event);
  assert.equal(told.at(-1), 'screen-share-started');
  assert.deepEqual(w.service.told.at(-1).slice(1), [ROOM, 'socket-1']);
  assert.deepEqual(told.filter((event) => event === 'produce').length, 1);
  assert.equal(state.localSharing, true);
  assert.equal(state.sharer, null, 'this side is not someone else');
  assert.equal(state.busy, '');
  assert.ok(w.engine.localStream() instanceof FakeMediaStream);
  assert.equal(w.engine.remoteStream(), null);
  assert.equal(w.service.sharer, 'socket-1');
  // While sharing, asking again does nothing.
  await w.engine.share();
  assert.equal(w.captured.length, 1);
});

test('while someone else shares, a share is refused with their name and no screen is asked for', async () => {
  const w = world();
  await inMeeting(w);
  const socket = w.sockets[0];
  socket.server('user-connected', { id: 'socket-2', username: '李四' });
  socket.server('room-users', [{ id: 'socket-1', username: '张三' }, { id: 'socket-2', username: '李四' }]);
  socket.server('screen-share-started', 'socket-2');
  await w.engine.share();
  const state = w.engine.getSnapshot();
  assert.equal(w.captured.length, 0);
  assert.deepEqual(state.notice, { code: 'MEETING_SHARE_BUSY', params: { name: '李四' }, tone: 'error' });
  assert.equal(state.sharer.name, '李四');
  socket.server('screen-share-stopped', 'socket-2');
  assert.equal(w.engine.getSnapshot().sharer, null);
});

test('a capture that is cancelled or refused is quiet; on a Mac the words also say where recording is allowed', async () => {
  for (const [name, mac, code] of [
    ['NotAllowedError', false, 'MEETING_SHARE_CANCELLED'], ['AbortError', false, 'MEETING_SHARE_CANCELLED'],
    ['NotAllowedError', true, 'MEETING_SHARE_CANCELLED_MAC'], ['NotReadableError', false, 'MEETING_MEDIA_FAILED'],
  ]) {
    const w = world({ mac });
    await inMeeting(w);
    w.knobs.capture = async () => { throw Object.assign(new Error('no'), { name }); };
    await w.engine.share();
    const state = w.engine.getSnapshot();
    assert.equal(state.notice.code, code, name);
    assert.equal(state.notice.tone, code === 'MEETING_MEDIA_FAILED' ? 'error' : 'info', name);
    assert.equal(state.localSharing, false);
    assert.equal(state.busy, '', name);
    assert.equal(w.engine.localStream(), null);
  }
});

test('a share cannot start where no screen can be asked for, where the media is not ready, or while reconnecting', async () => {
  const nowhere = world();
  nowhere.knobs.captureAvailable = false;
  await inMeeting(nowhere);
  await nowhere.engine.share();
  assert.equal(nowhere.engine.getSnapshot().notice.code, 'MEETING_SHARE_UNSUPPORTED');
  assert.equal(nowhere.captured.length, 0);

  const noMedia = world();
  noMedia.knobs.mediaFails = true;
  await noMedia.engine.start();
  await until(() => noMedia.engine.getSnapshot().notice !== null, 'media refused');
  assert.equal(noMedia.engine.getSnapshot().media, false);
  assert.equal(noMedia.engine.getSnapshot().notice.code, 'MEETING_MEDIA_UNAVAILABLE');
  assert.equal(noMedia.engine.getSnapshot().phase, 'in-meeting', 'the person is in the meeting, only the picture is not available');
  await noMedia.engine.share();
  assert.equal(noMedia.engine.getSnapshot().notice.code, 'MEETING_MEDIA_UNAVAILABLE');

  const dropped = world();
  await inMeeting(dropped);
  dropped.sockets[0].drop();
  await dropped.engine.share();
  assert.equal(dropped.engine.getSnapshot().notice.code, 'MEETING_DISCONNECTED');
  assert.equal(dropped.captured.length, 0);
});

test('a share the service does not take is undone: the screen is released and nothing is left half open', async () => {
  const w = world();
  await inMeeting(w);
  const track = fakeTrack();
  w.knobs.capture = async () => streamOf([track]);
  w.service.refuseProduce = true;
  await w.engine.share();
  const state = w.engine.getSnapshot();
  assert.equal(state.notice.code, 'MEETING_MEDIA_FAILED');
  assert.equal(state.notice.tone, 'error');
  assert.equal(track.stopped, true, 'the screen is released');
  assert.equal(state.localSharing, false);
  assert.equal(state.busy, '', 'the action is over');
  assert.equal(w.engine.localStream(), null);
  assert.equal(w.service.told.some(([event]) => event === 'screen-share-started'), false);
  // Once the service takes it, sharing works.
  w.service.refuseProduce = false;
  await w.engine.share();
  assert.equal(w.engine.getSnapshot().localSharing, true);
});

test('stopping a share releases the screen and tells the service both to close the producer and to clear the sharer', async () => {
  const w = world();
  await inMeeting(w);
  await w.engine.share();
  const track = w.engine.localStream().getVideoTracks()[0];
  await w.engine.stopShare();
  const state = w.engine.getSnapshot();
  const told = w.service.told.map(([event]) => event).slice(-2);
  assert.deepEqual(told, ['close-producer', 'stop-screen-share']);
  assert.equal(track.stopped, true);
  assert.equal(state.localSharing, false);
  assert.equal(state.notice.code, 'MEETING_SHARE_ENDED');
  assert.equal(w.engine.localStream(), null);
  assert.equal(w.service.producers.size, 0);
  // Stopping again is nothing.
  await w.engine.stopShare();
  assert.equal(w.service.told.filter(([event]) => event === 'close-producer').length, 1);

  // The system's own "stop sharing" ends the track: the share ends with it.
  const again = world();
  await inMeeting(again);
  await again.engine.share();
  again.engine.localStream().getVideoTracks()[0].end();
  assert.equal(again.engine.getSnapshot().localSharing, false);
  assert.equal(again.service.told.map(([event]) => event).includes('close-producer'), true);
});

test('a picture shared by someone else is watched from its announcement, once, and goes when the service closes it', async () => {
  const w = world();
  await inMeeting(w);
  const socket = w.sockets[0];
  socket.server('room-users', [{ id: 'socket-1', username: '张三' }, { id: 'socket-2', username: '李四' }]);
  socket.server('screen-share-started', 'socket-2');
  socket.server('new-producer', { producerId: 'producer-7', peerId: 'socket-2', kind: 'video' });
  socket.server('new-producer', { producerId: 'producer-7', peerId: 'socket-2', kind: 'video' });
  await until(() => w.engine.remoteStream() !== null, 'picture watched');
  const consumes = w.service.told.filter(([event]) => event === 'consume');
  assert.equal(consumes.length, 1, 'one consumer for one producer');
  assert.deepEqual(consumes[0][1], { transportId: 'recv-transport', producerId: 'producer-7', rtpCapabilities: { codecs: [] } });
  assert.equal(w.service.told.map(([event]) => event).includes('resume-consumer'), true);
  const stream = w.engine.remoteStream();
  assert.equal(stream.getVideoTracks().length, 1);
  assert.equal(w.engine.getSnapshot().sharer.name, '李四');

  socket.server('producer-closed', { producerId: 'producer-7' });
  assert.equal(w.engine.remoteStream(), null);
  socket.server('screen-share-stopped', 'socket-2');
  assert.equal(w.engine.getSnapshot().sharer, null);
});

test('a picture announced before the media is ready is watched once the media is; audio is never watched', async () => {
  const w = world({ service: { users: [{ id: 'socket-9', username: '王五' }] } });
  w.service.producers.set('producer-early', { peerId: 'socket-9' });
  w.service.sharer = 'socket-9';
  const consumesWhen = [];
  w.engine.subscribe(() => consumesWhen.push([w.engine.getSnapshot().media, w.service.told.filter(([event]) => event === 'consume').length]));
  await w.engine.start();
  await until(() => w.engine.remoteStream() !== null, 'early producer watched');
  assert.deepEqual(consumesWhen.filter(([media]) => media).slice(0, 1), [[true, 0]], 'nothing is watched before the media is ready');
  const consumes = w.service.told.filter(([event]) => event === 'consume');
  assert.equal(consumes.length, 1);
  assert.equal(consumes[0][1].producerId, 'producer-early');
  w.sockets[0].server('new-producer', { producerId: 'producer-audio', peerId: 'socket-9', kind: 'audio' });
  w.sockets[0].server('new-producer', { producerId: 'producer-mine', peerId: 'socket-1', kind: 'video' });
  await tick();
  assert.equal(w.service.told.filter(([event]) => event === 'consume').length, 1, 'neither sound nor this side\'s own producer is watched');
});

test('a producer announced while media.open() is in flight is queued instead of failing immediately with MEETING_MEDIA_FAILED', async () => {
  const w = world({ service: { users: [{ id: 'socket-9', username: '王五' }] } });
  w.service.holdCapabilities = true;
  const joining = w.engine.join(ROOM);
  await until(() => w.service.heldCapabilities.length === 1, 'media.open() awaiting router capabilities');
  assert.equal(w.engine.getSnapshot().media, false);
  // Real backend emits `new-producer` asynchronously after `room-info` (via getActiveProducers().then()).
  w.sockets[0].server('screen-share-started', 'socket-9');
  w.sockets[0].server('new-producer', { producerId: 'producer-in-flight', peerId: 'socket-9', kind: 'video' });
  await tick();
  assert.equal(w.engine.getSnapshot().notice, null, 'must not raise MEETING_MEDIA_FAILED before media is open');
  assert.equal(w.service.told.filter(([event]) => event === 'consume').length, 0, 'must not consume before media is open');
  w.service.holdCapabilities = false;
  for (const release of w.service.heldCapabilities.splice(0)) release();
  await joining;
  await until(() => w.engine.remoteStream() !== null, 'queued producer watched once media is open');
  assert.equal(w.engine.getSnapshot().notice, null);
  const consumes = w.service.told.filter(([event]) => event === 'consume');
  assert.equal(consumes.length, 1);
  assert.equal(consumes[0][1].producerId, 'producer-in-flight');
});

test('a drop of the connection ends the share and the pictures, and a return joins again under the new socket id', async () => {
  const w = world();
  await inMeeting(w);
  await w.engine.share();
  const socket = w.sockets[0];
  const track = w.engine.localStream().getVideoTracks()[0];
  socket.drop();
  let state = w.engine.getSnapshot();
  assert.equal(state.connection, 'reconnecting');
  assert.equal(state.notice.code, 'MEETING_SHARE_ENDED_DISCONNECT');
  assert.equal(track.stopped, true);
  assert.equal(state.localSharing, false);
  assert.equal(state.media, false);
  assert.equal(w.engine.localStream(), null);
  assert.equal(w.service.told.some(([event]) => event === 'close-producer'), false, 'a dropped connection cannot be told; the service drops the member itself');

  // The socket comes back with another id.
  socket.id = 'socket-2';
  socket.connected = true;
  socket.server('connect');
  await until(() => w.engine.getSnapshot().media, 'media ready again');
  state = w.engine.getSnapshot();
  assert.equal(state.connection, 'connected');
  assert.equal(state.me, 'socket-2');
  assert.equal(state.notice.code, 'MEETING_RECONNECTED');
  assert.deepEqual(w.service.joins.map((join) => join.userId), ['socket-1', 'socket-2']);
  assert.equal(w.service.joins[1].meetingTitle, '屏幕共享会议', 'the room is joined again with the title it had');
  assert.deepEqual(state.participants, [{ id: 'socket-2', name: '张三' }]);
});

test('when the attempts to return end, the person is back in the lobby and told why', async () => {
  const w = world();
  await inMeeting(w);
  const socket = w.sockets[0];
  socket.drop();
  socket.server('reconnect_failed');
  const state = w.engine.getSnapshot();
  assert.equal(state.phase, 'lobby');
  assert.equal(state.notice.code, 'MEETING_SERVER_UNREACHABLE');
  assert.equal(socket.disconnects, 1);
});

test('the employee is read again during a meeting: lost, the meeting is left at once; twice unreachable, it is left too', async () => {
  const w = world({ recheck: 15 });
  await inMeeting(w);
  const engine = w.engine;
  const askedBefore = w.asked.length;
  await until(() => w.asked.length > askedBefore, 'first recheck');
  assert.equal(engine.getSnapshot().phase, 'in-meeting');
  w.knobs.sessionFailure = failure('MEETING_IAM_REQUIRED');
  await until(() => engine.getSnapshot().phase === 'lobby', 'left on a lost employee');
  assert.equal(engine.getSnapshot().lobby, 'iam-required');
  assert.equal(engine.getSnapshot().account, null);
  assert.equal(engine.getSnapshot().notice.code, 'MEETING_IAM_REQUIRED');
  assert.equal(w.sockets[0].disconnects, 1);
  assert.equal(w.service.told.map(([event]) => event).includes('leave-room'), true);

  const flaky = world({ recheck: 15 });
  await inMeeting(flaky);
  flaky.knobs.sessionFailure = failure('MEETING_HOST_UNAVAILABLE');
  await until(() => flaky.engine.getSnapshot().phase === 'lobby', 'left after two unreachable reads');
  assert.equal(flaky.engine.getSnapshot().notice.code, 'MEETING_HOST_UNAVAILABLE');
  assert.equal(flaky.engine.getSnapshot().lobby, 'host-unavailable');

  const once = world({ recheck: 15 });
  await inMeeting(once);
  const seen = once.asked.length;
  once.knobs.sessionFailure = failure('MEETING_HOST_UNAVAILABLE');
  await until(() => once.asked.length > seen, 'one failed read');
  once.knobs.sessionFailure = null;
  await until(() => once.asked.length > seen + 1, 'then a good one');
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(once.engine.getSnapshot().phase, 'in-meeting', 'a single failure that passes is nothing');
});

test('a share is refused once the employee is no longer proved, and that leaves the meeting', async () => {
  const w = world();
  await inMeeting(w);
  w.knobs.sessionFailure = failure('MEETING_IAM_REQUIRED');
  await w.engine.share();
  const state = w.engine.getSnapshot();
  assert.equal(w.captured.length, 0, 'nothing leaves the desktop');
  assert.equal(state.phase, 'lobby');
  assert.equal(state.lobby, 'iam-required');
  assert.equal(state.notice.code, 'MEETING_IAM_REQUIRED');
});

test('leaving tells the service, closes everything, and brings the person to a lobby that is ready', async () => {
  const w = world();
  await inMeeting(w);
  await w.engine.share();
  w.sockets[0].server('room-users', [{ id: 'socket-1', username: '张三' }, { id: 'socket-2', username: '李四' }]);
  await w.engine.leave();
  const state = w.engine.getSnapshot();
  assert.deepEqual(w.service.told.map(([event]) => event).slice(-3), ['close-producer', 'stop-screen-share', 'leave-room']);
  assert.deepEqual(w.service.told.at(-1).slice(1), [ROOM, 'socket-1']);
  assert.equal(w.sockets[0].disconnects, 1);
  assert.equal(state.phase, 'lobby');
  assert.deepEqual(state.notice, { code: 'MEETING_LEFT', params: undefined, tone: 'info' });
  assert.equal(state.roomId, null);
  assert.deepEqual(state.participants, []);
  assert.equal(state.me, null);
  assert.equal(state.localSharing, false);
  assert.equal(state.connection, 'connected');
  assert.equal(state.media, false);
  assert.equal(w.engine.inviteText(), '');
  assert.equal(w.engine.remoteStream(), null);
  await w.engine.leave();
  assert.equal(w.service.told.filter(([event]) => event === 'leave-room').length, 1);
});

test('the invite copies closed-loop meeting code guidance with no web URL, confirmed for a moment', async () => {
  const w = world();
  await inMeeting(w);
  assert.equal(w.engine.inviteText().includes('http'), false, 'no web address in invite text');
  assert.ok(w.engine.inviteText().includes(ROOM));
  await w.engine.copyInvite();
  assert.equal(w.clipboard.length, 1);
  assert.equal(w.clipboard[0].includes('http'), false);
  assert.ok(w.clipboard[0].includes(ROOM));
  assert.equal(w.engine.getSnapshot().invite, 'copied');
  await until(() => w.engine.getSnapshot().invite === 'idle', 'the confirmation passes');
  await w.engine.copyCode();
  assert.deepEqual(w.clipboard.at(-1), ROOM);
  assert.equal(w.engine.getSnapshot().invite, 'code-copied');
  await until(() => w.engine.getSnapshot().invite === 'idle', 'the code confirmation passes');
  w.knobs.clipboardFails = true;
  await w.engine.copyInvite();
  assert.equal(w.engine.getSnapshot().invite, 'manual', 'the invite text is shown to be copied by hand');
});

test('starting with no topic uses the signed-in employee name as a non-empty default title; formatted invite uses sender, title and code only', async () => {
  const w = world({ service: new FakeService({ title: '' }), formatInvite: (info) => `${info.sender}|${info.title}|${info.roomId}` });
  await w.engine.start('   ');
  assert.equal(w.service.joins[0].meetingTitle, '张三预定的会议');
  assert.equal(w.engine.getSnapshot().meetingTitle, '张三预定的会议');
  await w.engine.copyInvite();
  assert.deepEqual(w.clipboard, [`张三|张三预定的会议|${ROOM}`]);
});

test('disposing ends everything without a word; afterwards nothing listens and nothing is asked', async () => {
  const w = world();
  await inMeeting(w);
  await w.engine.share();
  const track = w.engine.localStream().getVideoTracks()[0];
  w.engine.dispose();
  assert.equal(track.stopped, true);
  assert.equal(w.sockets[0].disconnects, 1);
  assert.equal(w.changes.length > 0, true);
  assert.equal(w.engine.getSnapshot().localSharing, true, 'a disposed engine does not report any more');
  const before = w.changes.length;
  w.sockets[0].server('room-users', []);
  assert.equal(w.changes.length, before);
});
