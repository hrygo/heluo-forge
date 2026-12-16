/**
 * The desktop shell's channel, in the Host. `services/forge-desktop/src/iam-channel.mjs`
 * is the other end; a plugin reaches this one as `ctx.iam.openTrusted`.
 *
 * A plugin calls it to have its own authorization page opened in the sign-in
 * session the shell keeps for the process, so the person is not asked again for
 * the enterprise account they just gave. It answers `{ opened: true, origin }`
 * or throws an `IamError` with a fixed code. It lends the session to a window
 * and nothing to the plugin: the identity platform's cookie, the tokens and the
 * one-time code never pass this way, and the plugin's own callback stays its own.
 *
 * The two ends decide different things. The shell decides what may be opened:
 * the plugin and the origin of the address must be registered in the employee
 * package, and the shell must have signed in itself in this process. This side
 * decides who may ask: only in the desktop shell, only while the employee's own
 * session is confirmed here, and only with a well-formed request. An employee
 * session that cannot be confirmed refuses the call; nothing is sent.
 *
 * `pluginId` is the caller's word for itself. Every plugin in the Host runs with
 * the same privileges, so the name is an attribution for the shell's audit trail
 * and a guard against a typo, not proof of who asked. What the checks hold is
 * the address a window goes to, never who typed the name.
 */
import { randomUUID } from 'node:crypto';

import { IamError } from './errors.mjs';
import { safeMessage } from './service-helpers.mjs';

/** The channel's tag, as every message of it carries it. The shell declares the same string; a contract test keeps them in step. */
export const DESKTOP_CHANNEL = 'heluo-desktop-iam/1';
export const TRUSTED_OPEN_TIMEOUT_MS = 30_000;
/** The same bounds the shell judges an address with. */
const MAX_URL_LENGTH = 8 * 1024;
const MAX_REASON_LENGTH = 64;
/** A package name, scope included, as npm limits one. */
const MAX_PLUGIN_ID_LENGTH = 214;

/**
 * What the shell refused with, by its own code, as the code thrown here. The
 * shell's "no session is kept" is, to the plugin that asked, the same as "no
 * capability": there is nothing to lend either way. A code the shell says that
 * is not here is a failure, never a refusal the plugin could act on.
 */
export const THROWN_FOR_SHELL = Object.freeze({
  TRUSTED_OPEN_UNAVAILABLE: 'IAM_TRUSTED_OPEN_UNAVAILABLE',
  TRUSTED_SESSION_UNAVAILABLE: 'IAM_TRUSTED_OPEN_UNAVAILABLE',
  TRUSTED_REQUEST_INVALID: 'IAM_TRUSTED_OPEN_INVALID',
  TRUSTED_URL_INVALID: 'IAM_TRUSTED_OPEN_INVALID',
  TRUSTED_PLUGIN_UNKNOWN: 'IAM_TRUSTED_OPEN_PLUGIN_UNKNOWN',
  TRUSTED_ORIGIN_NOT_ALLOWED: 'IAM_TRUSTED_OPEN_NOT_ALLOWED',
  TRUSTED_WINDOW_FAILED: 'IAM_TRUSTED_OPEN_FAILED',
});

const refuse = (code) => new IamError(code, safeMessage(code));

/**
 * Why a trusted open is refused on this side, before anything is sent, or null.
 * Pure. In the order a caller can act on: the capability, the employee, the request.
 *
 * @param {{desktop: boolean, connected: boolean, principal: object|undefined|null, request: unknown}} ask
 * @returns {'IAM_TRUSTED_OPEN_UNAVAILABLE'|'IAM_NOT_SIGNED_IN'|'IAM_TRUSTED_OPEN_INVALID'|null}
 */
export function trustedOpenRefusal({ desktop, connected, principal, request }) {
  if (!desktop || !connected) return 'IAM_TRUSTED_OPEN_UNAVAILABLE';
  // The session lent is the employee's own: it must be confirmed here, now.
  if (principal === undefined || principal === null || typeof principal !== 'object') return 'IAM_NOT_SIGNED_IN';
  const { pluginId, url, reason } = request ?? {};
  if (request === null || typeof request !== 'object' || Array.isArray(request)
    || typeof pluginId !== 'string' || pluginId === '' || pluginId.length > MAX_PLUGIN_ID_LENGTH
    || typeof url !== 'string' || url === '' || url.length > MAX_URL_LENGTH
    || (reason !== undefined && (typeof reason !== 'string' || reason.length > MAX_REASON_LENGTH))) {
    return 'IAM_TRUSTED_OPEN_INVALID';
  }
  return null;
}

/**
 * The calling end of the channel. One ask is one message with an id of its own
 * and one reply; an ask that is not answered in time, or whose channel goes
 * away, is refused and never answered later. `desktop` is whether the Host runs
 * in the desktop shell; `getPrincipal` is the base's own word on the employee
 * session, read at each ask.
 *
 * @param {{ipc: {connected?: boolean, send: Function}, desktop: boolean, getPrincipal: () => object|undefined,
 *   setTimer?: Function, clearTimer?: Function, timeoutMs?: number}} options
 */
export function createDesktopChannel({ ipc, desktop, getPrincipal, setTimer = setTimeout, clearTimer = clearTimeout, timeoutMs = TRUSTED_OPEN_TIMEOUT_MS }) {
  const pending = new Map();

  /** One message of the channel: the reply to an ask that is still waiting. Anything else is left alone. */
  function receive(message) {
    if (message === null || typeof message !== 'object' || message.channel !== DESKTOP_CHANNEL
      || message.type !== 'open-trusted-result' || typeof message.id !== 'string') return;
    const waiter = pending.get(message.id);
    if (waiter === undefined) return;
    pending.delete(message.id);
    clearTimer(waiter.timer);
    if (message.opened === true && typeof message.origin === 'string' && message.origin !== '') {
      waiter.resolve({ opened: true, origin: message.origin });
      return;
    }
    waiter.reject(message.opened === false && typeof message.code === 'string' && Object.hasOwn(THROWN_FOR_SHELL, message.code)
      ? refuse(THROWN_FOR_SHELL[message.code])
      : refuse('IAM_TRUSTED_OPEN_FAILED'));
  }

  /** Nothing will be answered any more: every ask still waiting is refused. */
  function drop(code = 'IAM_TRUSTED_OPEN_UNAVAILABLE') {
    const waiting = [...pending.values()];
    pending.clear();
    for (const waiter of waiting) {
      clearTimer(waiter.timer);
      waiter.reject(refuse(code));
    }
  }

  return {
    receive,
    drop,
    openTrusted(input) {
      // The request carries the caller's three fields and nothing else of what it handed in.
      const request = { pluginId: input?.pluginId, url: input?.url, reason: input?.reason };
      const refusal = trustedOpenRefusal({ desktop, connected: ipc.connected === true, principal: getPrincipal(), request });
      if (refusal !== null) return Promise.reject(refuse(refusal));
      return new Promise((resolve, reject) => {
        const id = randomUUID();
        const timer = setTimer(() => {
          pending.delete(id);
          reject(refuse('IAM_TRUSTED_OPEN_TIMEOUT'));
        }, timeoutMs);
        timer?.unref?.();
        pending.set(id, { resolve, reject, timer });
        // The reason is the caller's own word for its audit trail and nothing else: it is not read here.
        const { pluginId, url, reason } = request;
        try {
          ipc.send({ channel: DESKTOP_CHANNEL, type: 'open-trusted', id, pluginId, url, ...(reason === undefined ? {} : { reason }) }, (error) => {
            // The message was not sent: the ask ends here. One already answered or dropped is left as it is.
            if (!error || !pending.delete(id)) return;
            clearTimer(timer);
            reject(refuse('IAM_TRUSTED_OPEN_UNAVAILABLE'));
          });
        } catch {
          pending.delete(id);
          clearTimer(timer);
          reject(refuse('IAM_TRUSTED_OPEN_UNAVAILABLE'));
        }
      });
    },
  };
}

/**
 * The channel of a Host that runs in the desktop shell, owned by the plugin's
 * lifecycle: it listens from the effect and stops with it. A Host with no
 * channel to the shell — not in the desktop shell, or started without one —
 * gets a channel that refuses every ask as unavailable, so `ctx.iam.openTrusted`
 * is always there to call and always answers.
 *
 * Only a Host in the desktop shell (`desktop`) looks for the channel at all: a channel
 * of some other parent is not the shell's, and is not read.
 *
 * @param {{effect: Function}} ctx the plugin's context
 * @param {{desktop: boolean, ipc?: object, getPrincipal: () => object|undefined}} options
 */
export function mountDesktopChannel(ctx, { desktop, ipc = process, getPrincipal }) {
  const unavailable = { openTrusted: () => Promise.reject(refuse('IAM_TRUSTED_OPEN_UNAVAILABLE')) };
  if (!desktop || ipc.connected !== true || typeof ipc.on !== 'function' || typeof ctx?.effect !== 'function') return unavailable;
  const channel = createDesktopChannel({ ipc, desktop: true, getPrincipal });
  const listen = (message) => channel.receive(message);
  const dispose = () => {
    ipc.off('message', listen);
    ipc.off('disconnect', dispose);
    channel.drop();
  };
  ctx.effect(() => {
    ipc.on('message', listen);
    ipc.once('disconnect', dispose);
    // The channel must not be what keeps the Host alive.
    ipc.channel?.unref();
    return dispose;
  });
  return { openTrusted: channel.openTrusted };
}
