/**
 * The channel between the shell and the Host's base on the child's IPC handle:
 * what `ctx.iam.openTrusted` in the Host calls, and what answers it here. It
 * shares the handle with telemetry (`telemetry/index.mjs`) and reads nothing of
 * another channel. The handle is the shell's own child's, so a message is the
 * Host's word as a whole: which plugin in it asked is the Host's to say.
 *
 * A reply is `{ opened: true, origin }`, or `{ opened: false, code }` with one
 * of the fixed codes of `TRUSTED_OPEN`. What a refusal is not told is why in any
 * other words: no address, no path, and never the error an open threw.
 */
import { TRUSTED_OPEN } from './trusted-open-codes.mjs';

/** The channel's tag, as every message of it carries it. The Host's base declares the same string; a contract test keeps them in step. */
export const IAM_CHANNEL = 'heluo-desktop-iam/1';
const MAX_ID_LENGTH = 128;

/**
 * @param {{onEvent?: (event: {type: 'channel-error', code: string}) => void}} [options]
 *   told when a reply could not be sent or an open threw
 */
export function createIamChannel({ onEvent = () => {} } = {}) {
  let child = null;
  let binding = null;
  // What the shell opens a trusted page with; set by the shell once it is assembled.
  let openTrusted = null;

  function reply(handle, id, result) {
    if (!handle.connected) return;
    const tell = () => onEvent({ type: 'channel-error', code: 'IPC' });
    try {
      handle.send({ ...result, channel: IAM_CHANNEL, type: 'open-trusted-result', id }, (error) => { if (error) tell(); });
    } catch {
      tell();
    }
  }

  async function receive(message, handle) {
    if (message === null || typeof message !== 'object' || message.channel !== IAM_CHANNEL || message.type !== 'open-trusted') return;
    if (typeof message.id !== 'string' || message.id === '' || message.id.length > MAX_ID_LENGTH) return;
    // The request is judged by the trusted open itself; here only its shape as a message is known.
    const request = { pluginId: message.pluginId, url: message.url, reason: message.reason };
    try {
      reply(handle, message.id, openTrusted === null ? { opened: false, code: TRUSTED_OPEN.UNAVAILABLE } : await openTrusted(request));
    } catch {
      onEvent({ type: 'channel-error', code: 'OPEN_FAILED' });
      reply(handle, message.id, { opened: false, code: TRUSTED_OPEN.WINDOW_FAILED });
    }
  }

  return {
    /** What the shell opens a trusted page with; until then every ask is refused as unavailable. */
    serve(open) {
      openTrusted = typeof open === 'function' ? open : null;
    },

    /** The child the Host runs in: a new one replaces the one before it. */
    attach(handle) {
      if (!handle.connected || child === handle) return;
      if (binding !== null) {
        binding.handle.removeListener?.('message', binding.onMessage);
        binding.handle.removeListener?.('disconnect', binding.onDisconnect);
        binding = null;
      }
      child = handle;
      const onMessage = (message) => { if (child === handle) void receive(message, handle); };
      const onDisconnect = () => {
        if (child !== handle) return;
        child = null;
        handle.removeListener?.('message', onMessage);
        handle.removeListener?.('disconnect', onDisconnect);
        if (binding?.handle === handle) binding = null;
      };
      binding = { handle, onMessage, onDisconnect };
      handle.once('disconnect', onDisconnect);
      handle.on('message', onMessage);
    },
  };
}
