import { MeetingFailure } from './failures.ts';
import type { Requester } from './signaling.ts';

/**
 * What this side holds with the service for one track: its id on the service,
 * the track, and the way to end it.
 */
export interface SfuTrackSource {
  readonly id: string;
  readonly track: MediaStreamTrack;
  close(): void;
}

export interface Sfu {
  /** Reads the room's capabilities and prepares both transports. Until it resolves nothing can be watched or shared. */
  open(roomId: string): Promise<void>;
  /** Watch one producer: the track is the shared picture, and `onEnded` is called when the service stops it. */
  consume(producerId: string, onEnded: () => void): Promise<SfuTrackSource>;
  /** Send one track: resolves when the service has accepted the producer. */
  produce(track: MediaStreamTrack): Promise<SfuTrackSource>;
  /** Everything this side had with the service is over: producers, consumers and transports. */
  close(): void;
}

/** The mediasoup `Device`, as this module uses it; a test hands in its own. */
export interface SfuDevice {
  load(options: { routerRtpCapabilities: unknown }): Promise<void>;
  readonly rtpCapabilities: unknown;
  createSendTransport(options: unknown): SfuTransport;
  createRecvTransport(options: unknown): SfuTransport;
}

export interface SfuConsumer {
  readonly id: string;
  readonly producerId: string;
  readonly track: MediaStreamTrack;
  on(event: 'trackended' | 'transportclose', listener: () => void): unknown;
  close(): void;
}

export interface SfuProducer {
  readonly id: string;
  close(): void;
}

export interface SfuTransport {
  readonly id: string;
  on(event: 'connect', listener: (dtls: { dtlsParameters: unknown }, callback: () => void, errback: (error: unknown) => void) => void): unknown;
  on(event: 'produce', listener: (parameters: { kind: string; rtpParameters: unknown }, callback: (options: { id: string }) => void, errback: (error: unknown) => void) => void): unknown;
  produce(parameters: { track: MediaStreamTrack; encodings: unknown; codecOptions: unknown }): Promise<SfuProducer>;
  consume(options: unknown): Promise<SfuConsumer>;
  close(): void;
}

export type DeviceFactory = () => SfuDevice;

// One picture of a screen: the service caps it, and the encoder is asked to start gently for older machines.
const SHARE_ENCODINGS = [{ maxBitrate: 1500000 }];
const SHARE_CODEC_OPTIONS = { videoGoogleStartBitrate: 1000 };

const notReady = () => new MeetingFailure('MEETING_MEDIA_UNAVAILABLE');

/**
 * The media side of a meeting over the service's SFU: the device, one transport
 * to send and one to receive, and the producers and consumers made with them.
 * Everything the service is asked goes through `request`, one request at a time.
 */
export function createSfu({ request, createDevice }: { request: Requester; createDevice: DeviceFactory }): Sfu {
  let device: SfuDevice | null = null;
  let sending: SfuTransport | null = null;
  let receiving: SfuTransport | null = null;
  /** The producers and consumers to end with `close`. */
  const live = new Set<{ close(): void }>();
  let closed = false;

  /** A transport of the service, wired to ask it to connect, and to accept what is produced on it. */
  async function transport(roomId: string, direction: 'send' | 'recv'): Promise<SfuTransport> {
    const options = await request('create-webrtc-transport', [roomId, direction]);
    const made = direction === 'send' ? (device as SfuDevice).createSendTransport(options) : (device as SfuDevice).createRecvTransport(options);
    made.on('connect', ({ dtlsParameters }, callback, errback) => {
      request('connect-transport', [{ transportId: made.id, dtlsParameters }]).then(() => callback(), errback);
    });
    if (direction === 'send') {
      made.on('produce', ({ kind, rtpParameters }, callback, errback) => {
        request('produce', [{ transportId: made.id, kind, rtpParameters }]).then((answer) => {
          const id = (answer as { id?: unknown } | null)?.id;
          if (typeof id === 'string' && id !== '') callback({ id });
          else errback(new MeetingFailure('MEETING_SERVER_ERROR'));
        }, errback);
      });
    }
    return made;
  }

  async function open(roomId: string): Promise<void> {
    if (closed) throw notReady();
    if (device !== null) return;
    const made = createDevice();
    try {
      const routerRtpCapabilities = await request('get-router-rtp-capabilities', [roomId]);
      await made.load({ routerRtpCapabilities });
      device = made;
      receiving = await transport(roomId, 'recv');
      sending = await transport(roomId, 'send');
    } catch (error) {
      // Half a media setup is worth nothing: it is all ended, and another is made when one is needed.
      close();
      throw error;
    }
  }

  function keep<T extends { close(): void }>(source: T): T {
    live.add(source);
    return source;
  }

  async function consume(producerId: string, onEnded: () => void): Promise<SfuTrackSource> {
    if (device === null || receiving === null) throw notReady();
    const options = await request('consume', [{ transportId: receiving.id, producerId, rtpCapabilities: device.rtpCapabilities }]);
    const consumer = await receiving.consume(options);
    if (closed) {
      consumer.close();
      throw notReady();
    }
    keep(consumer);
    // The service closed the producer, or the transport is gone: the picture is over either way.
    consumer.on('trackended', onEnded);
    consumer.on('transportclose', onEnded);
    try {
      await request('resume-consumer', [{ consumerId: consumer.id }]);
    } catch (error) {
      // A consumer the service never resumed stays paused: it is not a picture.
      live.delete(consumer);
      consumer.close();
      throw error;
    }
    return {
      id: consumer.id,
      track: consumer.track,
      close: () => { live.delete(consumer); consumer.close(); },
    };
  }

  async function produce(track: MediaStreamTrack): Promise<SfuTrackSource> {
    if (sending === null) throw notReady();
    const producer = keep(await sending.produce({ track, encodings: SHARE_ENCODINGS, codecOptions: SHARE_CODEC_OPTIONS }));
    if (closed) {
      producer.close();
      throw notReady();
    }
    return { id: producer.id, track, close: () => { live.delete(producer); producer.close(); } };
  }

  function close(): void {
    closed = true;
    for (const source of live) {
      try { source.close(); } catch { // already closed by the transport
      }
    }
    live.clear();
    sending?.close();
    receiving?.close();
    sending = null;
    receiving = null;
    device = null;
  }

  return { open, consume, produce, close };
}
