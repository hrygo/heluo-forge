import assert from 'node:assert/strict';
import test from 'node:test';
import { createSfu } from '../src/client/sfu.ts';

const CAPABILITIES = { codecs: ['vp8'] };

/** A mediasoup device with transports that behave as the library's do, as far as this module uses them. */
function fakeDeviceFactory() {
  const made = { devices: [], transports: [] };
  const factory = () => {
    const device = {
      rtpCapabilities: CAPABILITIES,
      loaded: [],
      async load(options) { device.loaded.push(options); },
      createSendTransport(options) { return fakeTransport('send', options, made.transports); },
      createRecvTransport(options) { return fakeTransport('recv', options, made.transports); },
    };
    made.devices.push(device);
    return device;
  };
  return { factory, devices: made.devices, transports: made.transports };
}

function fakeTransport(kind, options, registry) {
  const handlers = {};
  const transport = {
    id: `${kind}-transport`,
    kind,
    options,
    handlers,
    closed: false,
    producers: [],
    consumers: [],
    on(event, listener) { handlers[event] = listener; },
    close() { transport.closed = true; },
    /** What the library does when asked to produce: asks the application for the producer's id first. */
    async produce(parameters) {
      const answer = await new Promise((resolve, reject) => handlers.produce({ kind: 'video', rtpParameters: { codecs: ['vp8'] } }, resolve, reject));
      const producer = { id: answer.id, closed: false, close() { producer.closed = true; } };
      transport.producers.push(producer);
      return producer;
    },
    async consume(consumerOptions) {
      const events = {};
      const consumer = {
        id: consumerOptions.id, producerId: consumerOptions.producerId, closed: false, events,
        track: { id: `track-of-${consumerOptions.id}`, kind: 'video' },
        on(event, listener) { events[event] = listener; },
        close() { consumer.closed = true; },
      };
      transport.consumers.push(consumer);
      return consumer;
    },
  };
  registry.push(transport);
  return transport;
}

/** The signaling's request as a service would answer it; each answer can be replaced, and a request made to fail. */
function fakeRequest() {
  const state = {
    calls: [],
    fail: new Set(),
    answers: {
      'get-router-rtp-capabilities': () => CAPABILITIES,
      'create-webrtc-transport': (args) => ({ id: `${args[1]}-options` }),
      'connect-transport': () => undefined,
      produce: () => ({ id: 'producer-1' }),
      consume: (args) => ({ id: `consumer-for-${args[0].producerId}`, producerId: args[0].producerId, kind: 'video', rtpParameters: {} }),
      'resume-consumer': () => undefined,
    },
  };
  state.request = async (name, args) => {
    state.calls.push([name, ...args]);
    if (state.fail.has(name)) throw new Error(`service refused ${name}`);
    return state.answers[name](args);
  };
  return state;
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

async function opened() {
  const request = fakeRequest();
  const device = fakeDeviceFactory();
  const sfu = createSfu({ request: request.request, createDevice: device.factory });
  await sfu.open('ABC-123-DEF');
  return { sfu, request, device };
}

test('opening reads the room capabilities, loads the device and asks the service for both transports', async () => {
  const { sfu, request, device } = await opened();
  assert.deepEqual(request.calls, [
    ['get-router-rtp-capabilities', 'ABC-123-DEF'],
    ['create-webrtc-transport', 'ABC-123-DEF', 'recv'],
    ['create-webrtc-transport', 'ABC-123-DEF', 'send'],
  ]);
  assert.deepEqual(device.devices[0].loaded, [{ routerRtpCapabilities: CAPABILITIES }]);
  assert.equal(device.transports[0].options.id, 'recv-options');
  assert.equal(device.transports[1].options.id, 'send-options');
  await sfu.open('ABC-123-DEF');
  assert.equal(request.calls.length, 3, 'open again changes nothing');
});

test('nothing is produced or consumed before the media is open, or after it is closed', async () => {
  const request = fakeRequest();
  const sfu = createSfu({ request: request.request, createDevice: fakeDeviceFactory().factory });
  const track = { kind: 'video' };
  await assert.rejects(sfu.produce(track), (error) => error.code === 'MEETING_MEDIA_UNAVAILABLE');
  await assert.rejects(sfu.consume('p1', () => {}), (error) => error.code === 'MEETING_MEDIA_UNAVAILABLE');
  await sfu.open('ABC-123-DEF');
  sfu.close();
  await assert.rejects(sfu.produce(track), (error) => error.code === 'MEETING_MEDIA_UNAVAILABLE');
  await assert.rejects(sfu.consume('p1', () => {}), (error) => error.code === 'MEETING_MEDIA_UNAVAILABLE');
  await assert.rejects(sfu.open('ABC-123-DEF'), (error) => error.code === 'MEETING_MEDIA_UNAVAILABLE');
});

test('a failure anywhere in opening ends the half-made media and is passed on', async () => {
  for (const [breakAt, expected] of [
    ['before anything is made', 0],
    ['after the first transport', 1],
  ]) {
    const request = fakeRequest();
    if (expected === 0) request.fail.add('get-router-rtp-capabilities');
    else request.answers['create-webrtc-transport'] = (args) => { if (args[1] === 'send') throw new Error('service refused send'); return { id: 'recv-options' }; };
    const device = fakeDeviceFactory();
    const sfu = createSfu({ request: request.request, createDevice: device.factory });
    await assert.rejects(sfu.open('ABC-123-DEF'), /service refused/u);
    assert.equal(device.transports.length, expected);
    assert.ok(device.transports.every((transport) => transport.closed), 'a transport that was made is closed');
    await assert.rejects(sfu.produce({ kind: 'video' }), (error) => error.code === 'MEETING_MEDIA_UNAVAILABLE');
  }
  const broken = createSfu({ request: fakeRequest().request, createDevice: () => { throw new TypeError('UnsupportedDevice'); } });
  await assert.rejects(broken.open('ABC-123-DEF'), /UnsupportedDevice/u);
});

test('a transport asked to connect has the service connect it with its DTLS parameters', async () => {
  const { sfu, request, device } = await opened();
  const [receiving, sending] = device.transports;
  let done = false;
  let failed;
  const dtlsParameters = { role: 'client', fingerprints: [] };
  receiving.handlers.connect({ dtlsParameters }, () => { done = true; }, (error) => { failed = error; });
  await tick();
  assert.deepEqual(request.calls[3], ['connect-transport', { transportId: 'recv-transport', dtlsParameters }]);
  assert.equal(done, true);
  request.fail.add('connect-transport');
  sending.handlers.connect({ dtlsParameters }, () => { done = false; }, (error) => { failed = error; });
  await tick();
  assert.match(failed.message, /service refused connect-transport/u);
  assert.equal(done, true, 'a refused connection is not reported as made');
});

test('producing asks the service for the producer in the shape it reads, and keeps the track to hand back', async () => {
  const { sfu, request, device } = await opened();
  const track = { kind: 'video', id: 'track-1' };
  const source = await sfu.produce(track);
  assert.equal(request.calls[3][0], 'produce');
  assert.deepEqual(request.calls[3][1], { transportId: 'send-transport', kind: 'video', rtpParameters: { codecs: ['vp8'] } });
  assert.equal(source.id, 'producer-1');
  assert.equal(source.track, track);
  const producer = device.transports[1].producers[0];
  assert.equal(producer.closed, false);
  source.close();
  assert.equal(producer.closed, true);

  request.answers.produce = () => ({});
  // An answer without a producer id is a refusal, as the library reports it.
  await assert.rejects(sfu.produce(track), (error) => error.code === 'MEETING_SERVER_ERROR');
});

test('consuming asks the service for the consumer, resumes it, and ends with the service', async () => {
  const { sfu, request, device } = await opened();
  const ended = [];
  const source = await sfu.consume('producer-9', () => ended.push('ended'));
  assert.deepEqual(request.calls[3], ['consume', { transportId: 'recv-transport', producerId: 'producer-9', rtpCapabilities: CAPABILITIES }]);
  assert.deepEqual(request.calls[4], ['resume-consumer', { consumerId: 'consumer-for-producer-9' }]);
  const consumer = device.transports[0].consumers[0];
  assert.equal(consumer.producerId, 'producer-9');
  assert.equal(source.id, consumer.id);
  assert.equal(source.track, consumer.track);
  consumer.events.trackended();
  consumer.events.transportclose();
  assert.deepEqual(ended, ['ended', 'ended']);
  source.close();
  assert.equal(consumer.closed, true);

  // A consumer the service does not resume is closed, not kept as a picture.
  request.fail.add('resume-consumer');
  await assert.rejects(sfu.consume('producer-10', () => {}), /service refused resume-consumer/u);
  assert.equal(device.transports[0].consumers[1].closed, true);
  request.fail.clear();
  request.fail.add('consume');
  await assert.rejects(sfu.consume('producer-11', () => {}), /service refused consume/u);
  assert.equal(device.transports[0].consumers.length, 2);
});

test('closing ends every producer, consumer and transport this side had, once', async () => {
  const { sfu, device } = await opened();
  const [receiving, sending] = device.transports;
  await sfu.consume('producer-1', () => {});
  await sfu.produce({ kind: 'video' });
  sfu.close();
  assert.ok([...receiving.consumers, ...sending.producers, receiving, sending].every((thing) => thing.closed));
  sfu.close();
  assert.equal(receiving.consumers[0].closed, true);
});
