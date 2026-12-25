/**
 * The screen the workspace may show of this desktop, and how the person chooses it.
 *
 * Only the workspace may start a screen capture (`getDisplayMedia`): the request
 * has to come from the frame the shell loaded, on the origin it trusts, with the
 * person behind it (a user gesture), and one at a time. What is handed over is
 * one screen or one window the person chose — in the system's own picker on
 * macOS 15 and later, elsewhere in the shell's picker (`display-picker.mjs`,
 * loaded when it is first needed) — and never a microphone.
 *
 * The decisions are pure functions; `createDisplayCapture` wires them to the
 * Electron session. Which `media` request is a screen capture at all is decided
 * before this module is asked (`navigation.mjs`).
 */

/** What may be chosen from: a whole screen, or one window. */
export const SOURCE_TYPES = Object.freeze(['screen', 'window']);
/** The picture the picker shows of each; the stream itself is not touched until a choice is made. */
export const THUMBNAIL_SIZE = Object.freeze({ width: 320, height: 200 });

/**
 * Why a screen capture request is refused. Each is one rule of
 * `displayRequestAllowed`, with a test that fails without it; the two that
 * follow a request are what became of it.
 */
export const DISPLAY_REFUSALS = Object.freeze({
  NOT_READY: 'NOT_READY',
  NO_FRAME: 'NO_FRAME',
  NOT_MAIN_FRAME: 'NOT_MAIN_FRAME',
  ORIGIN: 'ORIGIN',
  NO_GESTURE: 'NO_GESTURE',
  NO_VIDEO: 'NO_VIDEO',
  BUSY: 'BUSY',
  SCREEN_NOT_ALLOWED: 'SCREEN_NOT_ALLOWED',
  PICKER_UNAVAILABLE: 'PICKER_UNAVAILABLE',
});

/**
 * The origin a request says it comes from, written the way the shell keeps its
 * trusted one. Electron hands the request's `securityOrigin` with a trailing
 * slash (`http://127.0.0.1:30810/`); what identifies the page is the origin alone.
 * Null when it is no address.
 */
function originOfRequest(securityOrigin) {
  try {
    return new URL(String(securityOrigin)).origin;
  } catch {
    return null;
  }
}

/**
 * Whether the workspace may be asked to choose a screen for this request: null
 * when it may, a rule of `DISPLAY_REFUSALS` when it may not.
 *
 *   - `ready`: the workspace page is the one loaded and the shell is not quitting;
 *   - the request comes from `workspaceFrame`, the main frame of the view the
 *     shell loaded — a sub-frame, another view or another window is refused;
 *   - its origin is `origin`, the one the shell trusts for this profile;
 *   - `userGesture` is true: Chromium does not refuse a capture nobody asked for;
 *   - a picture is asked for;
 *   - `busy`: no other request is being answered.
 */
export function displayRequestAllowed(request, { workspaceFrame, origin, ready, busy }) {
  if (!ready) return DISPLAY_REFUSALS.NOT_READY;
  if (!request?.frame) return DISPLAY_REFUSALS.NO_FRAME;
  if (request.frame !== workspaceFrame) return DISPLAY_REFUSALS.NOT_MAIN_FRAME;
  if (originOfRequest(request.securityOrigin) !== origin) return DISPLAY_REFUSALS.ORIGIN;
  if (request.userGesture !== true) return DISPLAY_REFUSALS.NO_GESTURE;
  if (request.videoRequested !== true) return DISPLAY_REFUSALS.NO_VIDEO;
  if (busy) return DISPLAY_REFUSALS.BUSY;
  return null;
}

/**
 * Whether the platform's own screen picker takes over: macOS 15 and later. The
 * system then shows its picker and this shell's handler is not asked, so the
 * choice is the person's in the system's window. `release` is what `os.release()`
 * reports, the Darwin version there: 24 is macOS 15.
 */
export function systemPickerAvailable(platform, release) {
  if (platform !== 'darwin' || typeof release !== 'string') return false;
  const major = Number.parseInt(release, 10);
  return Number.isInteger(major) && major >= 24;
}

/**
 * Where macOS lets this app record the screen (`granted`, `denied`,
 * `restricted` or `not-determined`), or null where the platform does not say.
 */
export function screenAccess(electron, platform) {
  if (platform !== 'darwin' || typeof electron.systemPreferences?.getMediaAccessStatus !== 'function') return null;
  try {
    const status = electron.systemPreferences.getMediaAccessStatus('screen');
    return typeof status === 'string' ? status : null;
  } catch {
    return null;
  }
}

/** Whether the system has been told not to let the app record the screen. */
export const screenBlocked = (status) => status === 'denied' || status === 'restricted';

/** The list the picker shows: each screen or window by its place, its name as the system gives it and its picture. */
export function pickerSources(sources) {
  return sources.map((source, index) => ({
    index,
    kind: String(source.id ?? '').startsWith('screen:') ? 'screen' : 'window',
    name: String(source.name ?? ''),
    thumbnail: typeof source.thumbnail?.toDataURL === 'function' ? String(source.thumbnail.toDataURL()) : '',
  }));
}

/** What is handed over for a source the person chose: its picture, and never its sound. */
export const streamsFor = (source) => ({ video: source });

/**
 * The display media request handler of the workspace's session, with the state
 * that outlives one request: the request being answered and the picker window.
 * `cancel()` ends the request in flight without a screen; `dispose()` also
 * forgets the picker. Events name what became of a request and why, never what
 * was on the screen.
 */
export function createDisplayCapture({ electron, window, workspace, platform, osRelease = '', pickerPage, windowIcon, isReady, origin, onEvent = () => {} }) {
  const useSystemPicker = systemPickerAvailable(platform, osRelease);
  // The request being answered, from its arrival until the person has chosen or given up.
  let pending = null;
  let picker = null;
  let loading = null;

  function openPicker(model) {
    if (typeof pickerPage !== 'string' || pickerPage === '') return Promise.reject(new Error(DISPLAY_REFUSALS.PICKER_UNAVAILABLE));
    if (picker === null) {
      loading ??= import('./display-picker.mjs').then(({ createDisplayPicker }) => {
        picker = createDisplayPicker({ electron, owner: window, page: pickerPage, platform, windowIcon });
        return picker;
      });
      loading.catch(() => { loading = null; });
    }
    return loading.then((current) => current.open(model));
  }

  /** End the request in flight once: with a chosen source, or without one. */
  function settle(turn, source, event) {
    if (turn.done) return;
    turn.done = true;
    if (pending === turn) pending = null;
    if (picker !== null) picker.close();
    onEvent(event);
    try {
      turn.callback(source === null ? null : streamsFor(source));
    } catch {
      // The page that asked is gone; nothing is left to tell.
    }
  }

  async function answer(turn) {
    // macOS without the system picker: there is nothing to choose until the app may record the screen.
    const access = useSystemPicker ? null : screenAccess(electron, platform);
    if (screenBlocked(access)) {
      const choice = await openPicker({ mode: 'denied' }).then((shown) => shown, () => null);
      if (choice?.action === 'settings') {
        try {
          void Promise.resolve(electron.shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture')).catch(() => {});
        } catch {
          // No system settings to open: the page still said where they are.
        }
      }
      settle(turn, null, { type: 'refused', reason: DISPLAY_REFUSALS.SCREEN_NOT_ALLOWED });
      return;
    }
    let sources;
    try {
      sources = await electron.desktopCapturer.getSources({ types: [...SOURCE_TYPES], thumbnailSize: { ...THUMBNAIL_SIZE }, fetchWindowIcons: false });
    } catch {
      settle(turn, null, { type: 'failed', reason: 'SOURCES_FAILED' });
      return;
    }
    if (turn.done) return;
    // null is a picker that could not be asked; what the picker answered is its action.
    const choice = await openPicker({ mode: 'sources', sources: pickerSources(sources) }).then((picked) => picked, () => null);
    if (choice === null) {
      settle(turn, null, { type: 'failed', reason: DISPLAY_REFUSALS.PICKER_UNAVAILABLE });
      return;
    }
    if (choice.action === 'pick') {
      const chosen = Number.isInteger(choice.index) ? sources[choice.index] : undefined;
      settle(turn, chosen ?? null, chosen === undefined
        ? { type: 'refused', reason: 'PICK_OUT_OF_RANGE' }
        : { type: 'granted', via: 'shell-picker' });
      return;
    }
    // `cancel` and `settings` are the person's answer; a picker that failed or was closed chose nothing either.
    settle(turn, null, { type: 'cancelled', reason: ['failed', 'closed'].includes(choice.action) ? 'PICKER_CLOSED' : choice.action });
  }

  /** What the session asks for each `getDisplayMedia` of a page it has let through. */
  function handler(request, callback) {
    const refusal = displayRequestAllowed(request, {
      workspaceFrame: workspace.mainFrame,
      origin: origin(),
      ready: isReady(),
      busy: pending !== null,
    });
    if (refusal !== null) {
      onEvent({ type: 'refused', reason: refusal });
      callback(null);
      return;
    }
    const turn = { callback, done: false };
    pending = turn;
    onEvent({ type: 'asked' });
    // An answer that itself fails ends the request: nothing is left waiting, and the next request is not told `BUSY`.
    void answer(turn).catch(() => settle(turn, null, { type: 'failed', reason: 'ANSWER_FAILED' }));
  }

  /** The workspace left, the window is closing or the shell is quitting: no request stays open. */
  function cancel() {
    if (pending === null) return;
    settle(pending, null, { type: 'cancelled', reason: 'left' });
  }

  function dispose() {
    cancel();
    const current = picker;
    picker = null;
    loading = null;
    current?.destroy();
  }

  return { handler, handlerOptions: Object.freeze({ useSystemPicker }), cancel, dispose };
}
