/**
 * The Host's read-only stream of the employee session's state, as the web client
 * reads it: one view when the stream opens, then one whenever it changes. It
 * carries no token; it is the same view the polling route returns.
 *
 * A stream that ends — the Host went away, the network dropped — is opened again
 * after a pause, so a Host that starts again is read again from its current
 * state. `stop()` ends that for good.
 */

const API_PREFIX = '/api/forge-iam';
const REOPEN_PAUSE_MS = 2_000;
const MAX_SSE_TEXT_LENGTH = 1024 * 1024;

/**
 * The views of one server-sent event stream: the `data` lines of each event,
 * parsed, in order. What is not a view object is left out; the stream's other
 * fields and event names are not used by this route.
 */
export async function* sseViews(body, signal) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  const viewOf = (block) => {
    const data = block.split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).replace(/^ /u, ''))
      .join('\n');
    if (data === '') return undefined;
    try {
      const view = JSON.parse(data);
      return view !== null && typeof view === 'object' && !Array.isArray(view) ? view : undefined;
    } catch {
      return undefined;
    }
  };
  const abort = () => void reader.cancel().catch(() => {});
  try {
    if (signal?.aborted) return;
    signal?.addEventListener('abort', abort, { once: true });
    for (;;) {
      if (signal?.aborted) return;
      const { value, done } = await reader.read();
      if (signal?.aborted) return;
      text += done ? decoder.decode() : decoder.decode(value, { stream: true });
      // A line that ends in CR LF keeps its CR when split on LF alone; the spec's line ends are both.
      text = text.replaceAll('\r\n', '\n');
      if (text.length > MAX_SSE_TEXT_LENGTH) throw new Error('SSE_FRAME_TOO_LARGE');
      let cut;
      while ((cut = text.indexOf('\n\n')) >= 0) {
        const view = viewOf(text.slice(0, cut));
        text = text.slice(cut + 2);
        if (view !== undefined) yield view;
      }
      if (done) {
        const last = viewOf(text);
        if (last !== undefined) yield last;
        return;
      }
    }
  } finally {
    signal?.removeEventListener('abort', abort);
    void reader.cancel().catch(() => {});
  }
}

/**
 * Whether a view the Host pushed ends the session the shell keeps, and why.
 *
 * The session is the one the employee signed in under. It ends when the Host
 * says the employee signed out (or has no configuration to be signed in under),
 * when the client authentication it was signed in under changed, or when the
 * employee the Host reports is another one than the one it was signed in under.
 * A token that lapsed and a Host that cannot be reached end nothing: the Host
 * still holds that employee's session, and the identity platform decides how
 * long its own cookie counts.
 *
 * @param {object} view the Host's view
 * @param {string|null} principal the employee the kept session was signed in under, if the Host has said
 * @returns {'signed-out'|'client-auth-changed'|'principal-changed'|null}
 */
export function sessionEndOf(view, principal) {
  if (view?.error === 'IAM_CLIENT_AUTH_CHANGED') return 'client-auth-changed';
  if (view?.state === 'signed-out' || view?.state === 'unconfigured') return 'signed-out';
  if (typeof view?.principal === 'string' && view.principal !== '' && principal !== null && view.principal !== principal) return 'principal-changed';
  return null;
}

/**
 * Read the stream under `origin` with the workspace's own session, call `onView`
 * for each view, and reopen it `pauseMs` after it ends until `stop()` is called.
 * A reply that is not the stream (the Host not up yet, or refusing) is an end
 * like any other. Nothing here decides anything of the views.
 *
 * A stream that could not be opened or that broke is an end too, and is told
 * as `onError('FETCH')` or `onError('STREAM')`: a defect in the caller (an
 * address that is not an origin) would otherwise look like a Host that is
 * never up. An address that is not an origin is refused when called.
 *
 * @param {{fetch: Function}} session the workspace's Electron session, holding the Host's cookie
 * @param {string} origin the workspace's origin
 * @param {{onView: (view: object) => void, onError?: (code: 'FETCH'|'STREAM') => void,
 *   pauseMs?: number, setTimer?: Function, clearTimer?: Function}} options
 */
export function subscribeIamEvents(session, origin, { onView, onError = () => {}, pauseMs = REOPEN_PAUSE_MS, setTimer = setTimeout, clearTimer = clearTimeout }) {
  const address = new URL(`${API_PREFIX}/events`, origin).href;
  const controller = new AbortController();
  let timer = null;
  let resume = null;
  const pause = () => new Promise((resolve) => {
    // Stopped while waiting for the pause: the loop must still run to its end.
    if (controller.signal.aborted) {
      resolve();
      return;
    }
    resume = () => {
      resume = null;
      timer = null;
      resolve();
    };
    timer = setTimer(resume, pauseMs);
    timer?.unref?.();
  });

  async function read() {
    let response;
    try {
      response = await session.fetch(address, {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
        redirect: 'error',
        headers: { accept: 'text/event-stream' },
        signal: controller.signal,
      });
    } catch {
      // The Host went away or refused the connection.
      if (!controller.signal.aborted) onError('FETCH');
      return;
    }
    if (!response.ok || !response.body) {
      try {
        await response.body?.cancel?.();
      } catch {
        // A body that cannot be cancelled is still a reply that is not the stream.
      }
      return;
    }
    try {
      for await (const view of sseViews(response.body, controller.signal)) {
        if (controller.signal.aborted) return;
        const pending = onView(view);
        if (pending !== undefined && pending !== null && typeof pending.then === 'function') {
          void Promise.resolve(pending).catch(() => {});
        }
      }
    } catch {
      // The stream broke without a frame.
      if (!controller.signal.aborted) onError('STREAM');
    }
  }

  const loop = (async () => {
    while (!controller.signal.aborted) {
      await read();
      if (controller.signal.aborted) return;
      await pause();
    }
  })();
  return {
    stop() {
      controller.abort();
      if (timer !== null) clearTimer(timer);
      timer = null;
      resume?.();
      return loop;
    },
  };
}
