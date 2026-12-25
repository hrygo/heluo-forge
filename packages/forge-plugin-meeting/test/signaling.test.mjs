import assert from 'node:assert/strict';
import test from 'node:test';
import { createSignaling } from '../src/client/signaling.ts';

/** A socket as the signaling sees it, with the service's answers driven by hand. */
class FakeSocket {
  constructor() {
    this.id = undefined;
    this.connected = false;
    this.handlers = new Map();
    this.sent = [];
    this.disconnects = 0;
  }

  on(event, listener) {
    if (!this.handlers.has(event)) this.handlers.set(event, new Set());
    this.handlers.get(event).add(listener);
  }

  off(event, listener) {
    this.handlers.get(event)?.delete(listener);
  }

  emit(event, ...args) {
    this.sent.push([event, ...args]);
  }

  disconnect() {
    this.disconnects += 1;
    this.connected = false;
  }

  /** The service says something to this socket. */
  server(event, ...args) {
    for (const listener of [...this.handlers.get(event) ?? []]) listener(...args);
  }

  /** The service drops the connection. */
  drop() {
    this.connected = false;
    this.server('disconnect', 'transport close');
  }

  connect(id = 'socket-1') {
    this.id = id;
    this.connected = true;
    this.server('connect');
  }

  listeners(event) {
    return this.handlers.get(event)?.size ?? 0;
  }

  sentEvents() {
    return this.sent.map(([event]) => event);
  }
}

const tick = () => new Promise((resolve) => setImmediate(resolve));
const SERVICE = 'http://meeting.corp.example:3000';

/** The socket connects while the signaling opens; awaiting the open first would wait for a connection that nobody starts. */
async function connected(f, id = 'socket-1') {
  const opened = f.signaling.open(SERVICE);
  f.socket.connect(id);
  await opened;
}

function fixture({ timeoutMs = 40 } = {}) {
  const sockets = [];
  const states = [];
  const events = [];
  const signaling = createSignaling({
    connect: () => { const socket = new FakeSocket(); sockets.push(socket); return socket; },
    timeoutMs,
  });
  signaling.onConnection((state) => states.push(state));
  signaling.onRoom((event) => events.push(event));
  return { signaling, states, events, get socket() { return sockets[0]; } };
}

test('the signaling connects once the socket does, and knows the socket id the service will know the participant by', async () => {
  const f = fixture();
  const opened = f.signaling.open(SERVICE);
  f.socket.connect('socket-7');
  await opened;
  assert.equal(f.signaling.isConnected(), true);
  assert.equal(f.signaling.socketId(), 'socket-7');
  assert.equal(f.states.length, 0, 'the first connection is awaited by open, not announced');
  await f.signaling.open(SERVICE);
  assert.equal(f.socket.listeners('connect'), 1, 'a second open changes nothing');
});

test('a service that cannot be reached refuses the connection: there is nothing to retry before a first connection', async () => {
  const f = fixture();
  const opened = f.signaling.open(SERVICE);
  f.socket.server('connect_error', new Error('websocket error'));
  await assert.rejects(opened, (error) => error.code === 'MEETING_SERVER_UNREACHABLE');
  assert.deepEqual(f.states, ['failed']);
  // A later connection does not answer the refused open.
  f.socket.connect('late');
  assert.equal(f.signaling.isConnected(), true);
  assert.equal(f.states.length, 1, 'a first connection that arrives late is not a reconnection');
});

test('to join, the socket id is the participant id, and the answer is the room info of that room', async () => {
  const f = fixture();
  await connected(f, 'socket-7');
  const joined = f.signaling.join('ABC-123-DEF', f.signaling.socketId(), '张三', '周会');
  assert.deepEqual(f.socket.sent, [['join-room', 'ABC-123-DEF', 'socket-7', '张三', '周会']]);
  // The room info of another room is for someone else's join.
  f.socket.server('room-users', [{ id: 'socket-7', username: '张三' }]);
  f.socket.server('room-info', { meetingTitle: '别的会议', roomId: 'XYZ-999-XYZ' });
  f.socket.server('room-info', { meetingTitle: '周会', roomId: 'ABC-123-DEF' });
  assert.deepEqual(await joined, { title: '周会' });
  assert.equal(f.events[0].type, 'users');
  assert.equal(f.socket.listeners('room-info'), 1, 'the join listener is gone once answered');
  assert.equal(f.socket.listeners('room-full'), 0);
  assert.equal(f.socket.listeners('error'), 0);
});

test('a full room, a refusal and a silent service each end the join with its own failure', async () => {
  for (const [drive, code] of [
    [(socket) => socket.server('room-full', 'ABC-123-DEF'), 'MEETING_ROOM_FULL'],
    [(socket) => socket.server('error', { message: 'producer not found' }), 'MEETING_SERVER_ERROR'],
    [(socket) => socket.server('room-full', 'XYZ-999-XYZ'), 'MEETING_JOIN_TIMEOUT'],
    [() => {}, 'MEETING_JOIN_TIMEOUT'],
  ]) {
    const f = fixture();
    await connected(f);
    const joined = f.signaling.join('ABC-123-DEF', f.signaling.socketId(), '张三', '');
    drive(f.socket);
    await assert.rejects(joined, (error) => error.code === code && error.message === code, code);
    assert.equal(f.socket.listeners('room-info'), 1);
    assert.equal(f.socket.listeners('error'), 0, 'nothing waits on the service any more');
  }
});

test('requests go out one at a time: the next is sent when the one before is answered, refused or timed out', async () => {
  const f = fixture();
  await connected(f, 'socket-1');
  const first = f.signaling.request('get-router-rtp-capabilities', ['ABC-123-DEF']);
  const second = f.signaling.request('create-webrtc-transport', ['ABC-123-DEF', 'recv']);
  const third = f.signaling.request('produce', [{ transportId: 't1' }]);
  await tick();
  assert.deepEqual(f.socket.sentEvents(), ['get-router-rtp-capabilities'], 'the first request is in flight alone');
  f.socket.server('router-rtp-capabilities', { codecs: ['vp8'] });
  assert.deepEqual(await first, { codecs: ['vp8'] });
  await tick();
  assert.deepEqual(f.socket.sentEvents(), ['get-router-rtp-capabilities', 'create-webrtc-transport']);
  f.socket.server('error', { message: 'no room' });
  await assert.rejects(second, (error) => error.code === 'MEETING_SERVER_ERROR');
  await tick();
  // A refused request does not hold the queue.
  assert.deepEqual(f.socket.sentEvents(), ['get-router-rtp-capabilities', 'create-webrtc-transport', 'produce']);
  f.socket.server('produce-accepted', { id: 'producer-1' });
  assert.deepEqual(await third, { id: 'producer-1' });
  assert.equal(f.socket.listeners('produce-accepted'), 0);
  assert.equal(f.socket.listeners('webrtc-transport-created'), 0);
});

test('a request the service never answers times out, and the queue moves on', async () => {
  const f = fixture({ timeoutMs: 10 });
  await connected(f, 'socket-1');
  const slow = f.signaling.request('consume', [{ producerId: 'p1' }]);
  const next = f.signaling.request('resume-consumer', [{ consumerId: 'c1' }]);
  await assert.rejects(slow, (error) => error.code === 'MEETING_SIGNAL_TIMEOUT');
  await tick();
  assert.deepEqual(f.socket.sentEvents(), ['consume', 'resume-consumer']);
  f.socket.server('consumer-resumed');
  assert.equal(await next, undefined);
  // The late answer to the timed-out request is not anyone's.
  f.socket.server('consume-accepted', { id: 'c-late' });
  assert.equal(f.socket.listeners('consume-accepted'), 0);
});

test('the arguments of each request go out in the shape the service reads', async () => {
  const f = fixture();
  await connected(f, 'socket-1');
  const asked = [
    f.signaling.request('get-router-rtp-capabilities', ['ABC-123-DEF']),
    f.signaling.request('create-webrtc-transport', ['ABC-123-DEF', 'send']),
    f.signaling.request('connect-transport', [{ transportId: 't1', dtlsParameters: { role: 'client' } }]),
    f.signaling.request('produce', [{ transportId: 't1', kind: 'video', rtpParameters: {} }]),
    f.signaling.request('consume', [{ transportId: 't2', producerId: 'p1', rtpCapabilities: {} }]),
    f.signaling.request('resume-consumer', [{ consumerId: 'c1' }]),
  ];
  for (const event of ['router-rtp-capabilities', 'webrtc-transport-created', 'transport-connected', 'produce-accepted', 'consume-accepted', 'consumer-resumed']) {
    await tick();
    f.socket.server(event, {});
  }
  assert.deepEqual(await Promise.all(asked), [{}, {}, {}, {}, {}, {}]);
  assert.deepEqual(f.socket.sent, [
    ['get-router-rtp-capabilities', 'ABC-123-DEF'],
    ['create-webrtc-transport', 'ABC-123-DEF', 'send'],
    ['connect-transport', { transportId: 't1', dtlsParameters: { role: 'client' } }],
    ['produce', { transportId: 't1', kind: 'video', rtpParameters: {} }],
    ['consume', { transportId: 't2', producerId: 'p1', rtpCapabilities: {} }],
    ['resume-consumer', { consumerId: 'c1' }],
  ]);
});

test("the room's events reach the engine as read, whatever the service made of them", () => {
  const f = fixture();
  void f.signaling.open(SERVICE);
  f.socket.server('room-users', [
    { id: 'a', username: ' 张三 ' }, { id: 'a', username: 'again' }, { username: 'no id' }, null, 'x', 7,
    { id: 'b' }, { id: 'c', username: 42 }, { id: 'd', username: '名'.repeat(100) },
  ]);
  f.socket.server('room-info', { meetingTitle: ' 周会 ', roomId: 'ABC-123-DEF' });
  f.socket.server('room-info', null);
  f.socket.server('screen-share-started', undefined);
  f.socket.server('producer-closed', { producerId: 5 });
  f.socket.server('room-info', 'text');
  f.socket.server('screen-share-started', 'a');
  f.socket.server('screen-share-stopped', null);
  f.socket.server('new-producer', { producerId: ' p1 ', peerId: 'a', kind: 'video' });
  f.socket.server('new-producer', []);
  f.socket.server('producer-closed', { producerId: 'p1' });
  f.socket.server('producer-closed', 3);
  f.socket.server('user-disconnected', 'c');
  f.socket.server('room-full', 'ABC-123-DEF');
  f.socket.server('unheard-of', {});
  assert.deepEqual(f.events, [
    { type: 'users', users: [{ id: 'a', name: '张三' }, { id: 'b', name: 'b' }, { id: 'c', name: 'c' }, { id: 'd', name: '名'.repeat(64) }] },
    { type: 'info', title: '周会' },
    { type: 'share-started', userId: 'a' },
    { type: 'producer', producerId: 'p1', peerId: 'a', kind: 'video' },
    { type: 'producer-closed', producerId: 'p1' },
    { type: 'left', userId: 'c' },
  ]);
});

test('after a first connection each drop and return is news; the attempts ending is news too', async () => {
  const f = fixture();
  await connected(f, 'socket-1');
  f.socket.drop();
  assert.equal(f.signaling.isConnected(), false);
  f.socket.connect('socket-2');
  assert.deepEqual(f.states, ['reconnecting', 'reconnected']);
  assert.equal(f.signaling.socketId(), 'socket-2');
  // A failed attempt to return is not news by itself: the socket keeps trying.
  f.socket.server('connect_error', new Error('x'));
  f.socket.server('reconnect_failed');
  assert.deepEqual(f.states, ['reconnecting', 'reconnected', 'failed']);
});

test('what is only told to the service goes out while connected, and never after the signaling is closed', async () => {
  const f = fixture();
  const opened = f.signaling.open(SERVICE);
  f.signaling.notify('leave-room', 'ABC-123-DEF', 'socket-1');
  assert.deepEqual(f.socket.sent, [], 'nothing goes out while disconnected');
  f.socket.connect();
  await opened;
  f.signaling.notify('screen-share-started', 'ABC-123-DEF', 'socket-1');
  assert.deepEqual(f.socket.sent, [['screen-share-started', 'ABC-123-DEF', 'socket-1']]);
  const listened = [...f.socket.handlers.keys()];
  f.signaling.close();
  f.signaling.close();
  assert.equal(f.socket.disconnects, 1);
  for (const event of listened) assert.equal(f.socket.listeners(event), 0, event);
  assert.equal(f.signaling.isConnected(), false);
  f.signaling.notify('leave-room', 'ABC-123-DEF', 'socket-1');
  assert.equal(f.socket.sent.length, 1);
  assert.throws(() => f.signaling.join('ABC-123-DEF', 'x', 'y', ''), (error) => error.code === 'MEETING_FAILED');
});
