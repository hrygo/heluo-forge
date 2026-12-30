import { Device } from 'mediasoup-client';
import { io } from 'socket.io-client';
import type { SignalSocket } from './signaling.ts';
import type { SfuDevice } from './sfu.ts';

/** What the socket tries on its own before the page gives up: about a minute and a half, one to five seconds apart. */
const RECONNECT_ATTEMPTS = 20;

/**
 * Only WebSocket: the service admits its own page by CORS, and a WebSocket
 * handshake is not held to it. Each meeting gets a socket of its own.
 */
export function connectSocket(serverUrl: string): SignalSocket {
  return io(serverUrl, {
    transports: ['websocket'],
    reconnection: true,
    reconnectionAttempts: RECONNECT_ATTEMPTS,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 5000,
    timeout: 15_000,
    forceNew: true,
  }) as unknown as SignalSocket;
}

export function createMediasoupDevice(): SfuDevice {
  return new Device() as unknown as SfuDevice;
}

/**
 * Whether a screen may be asked for here: only in the desktop shell, whose
 * pages say they are Electron. Elsewhere `getDisplayMedia` exists too, but the
 * picker would be the browser's own, outside the product; sharing stays in the shell.
 */
export function captureAvailable(): boolean {
  return typeof navigator !== 'undefined' && /\bElectron\//u.test(navigator.userAgent)
    && typeof navigator.mediaDevices?.getDisplayMedia === 'function';
}

/** A screen or a window as a picture, at most full HD at 30 frames a second; never its sound. */
export function captureDisplay(): Promise<MediaStream> {
  return navigator.mediaDevices.getDisplayMedia({
    video: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } },
    audio: false,
  });
}
