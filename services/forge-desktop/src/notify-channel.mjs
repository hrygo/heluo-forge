/**
 * The channel between the desktop shell and the Host's enterprise base on the
 * child's IPC handle for Agent user-confirmation desktop notifications.
 *
 * Shares the child IPC handle with telemetry (`telemetry/index.mjs`) and the
 * trusted-open channel (`iam-channel.mjs`), ignoring all messages belonging to
 * other channels. Validates payload shape and field bounds before handing
 * events to the shell's notification controller.
 */

export const NOTIFY_CHANNEL = 'heluo-desktop-notify/1';
const MAX_ID_LENGTH = 128;
const MAX_KIND_LENGTH = 32;
const MAX_TITLE_LENGTH = 120;
const MAX_BODY_LENGTH = 200;
const MAX_SESSION_ID_LENGTH = 128;

function boundedString(value, maxLength) {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLength ? value : null;
}

/**
 * @param {{onEvent?: (event: {type: 'channel-error', code: string}) => void}} [options]
 */
export function createNotifyChannel({ onEvent = () => {} } = {}) {
  let child = null;
  let binding = null;
  let handlers = { onRequested: null, onSettled: null };

  function receive(message) {
    if (message === null || typeof message !== 'object' || message.channel !== NOTIFY_CHANNEL) return;
    const id = boundedString(message.id, MAX_ID_LENGTH);
    if (id === null) return;

    if (message.type === 'confirm-requested') {
      const body = boundedString(message.body, MAX_BODY_LENGTH);
      if (body === null) return;
      const title = boundedString(message.title, MAX_TITLE_LENGTH);
      const kind = boundedString(message.kind, MAX_KIND_LENGTH) ?? 'unknown';
      const sessionId = message.sessionId === null || message.sessionId === undefined
        ? null
        : boundedString(message.sessionId, MAX_SESSION_ID_LENGTH);
      if (message.sessionId !== null && message.sessionId !== undefined && sessionId === null) return;
      try {
        handlers.onRequested?.({ id, kind, title, body, sessionId });
      } catch {
        onEvent({ type: 'channel-error', code: 'NOTIFY_FAILED' });
      }
      return;
    }

    if (message.type === 'confirm-settled') {
      try {
        handlers.onSettled?.({ id });
      } catch {
        onEvent({ type: 'channel-error', code: 'SETTLE_FAILED' });
      }
    }
  }

  return {
    /** Wire the shell's notification controller callbacks once assembled. */
    serve({ onRequested = null, onSettled = null } = {}) {
      handlers = {
        onRequested: typeof onRequested === 'function' ? onRequested : null,
        onSettled: typeof onSettled === 'function' ? onSettled : null,
      };
    },

    /** Attach to the spawned Host child process; a new handle replaces any prior one. */
    attach(handle) {
      if (!handle?.connected || child === handle) return;
      if (binding !== null) {
        binding.handle.removeListener?.('message', binding.onMessage);
        binding.handle.removeListener?.('disconnect', binding.onDisconnect);
        binding = null;
      }
      child = handle;
      const onMessage = (message) => { if (child === handle) receive(message); };
      const onDisconnect = () => {
        if (child !== handle) return;
        child = null;
        handle.removeListener?.('message', onMessage);
        handle.removeListener?.('disconnect', onDisconnect);
        if (binding?.handle === handle) binding = null;
      };
      binding = { handle, onMessage, onDisconnect };
      handle.once?.('disconnect', onDisconnect);
      handle.on?.('message', onMessage);
    },
  };
}
