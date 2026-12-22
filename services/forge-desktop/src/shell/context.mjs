/**
 * The shell's state in one container, grouped by the controller that is its
 * only writer (`shell.mjs` assembles them). A controller reads any group; a
 * change that is another controller's to make is asked of that controller over
 * the bridge, never made here. Nothing in this file decides anything.
 */
import { windowChrome } from '../window-chrome.mjs';

/**
 * @param {{platform: string, dark: boolean, allowedHttpOrigin: string|null, updater: object|null}} shell
 *   `allowedHttpOrigin` and `updater` are the package's optional settings; null without them
 * @returns {object} the state, one group per controller
 */
export function createShellContext({ platform, dark, allowedHttpOrigin, updater }) {
  return {
    // The lifecycle controller alone: whether the app is on its way out.
    lifecycle: { quitting: false, powerMonitor: null },

    // The window controller alone: the window, its content view, and what the view shows and trusts.
    ui: {
      window: null,
      windowPresented: false,
      content: null,
      chrome: windowChrome({ platform, dark }),
      trustedOrigin: null,
      allowedHttpOrigin,
      // The sign-in session's policy and the trusted open registration of the package; null until it is read.
      trustedOpen: null,
      // The sign-in toolbar's platform name; null means the product default.
      iamDisplayName: null,
      onStatusPage: false,
      workspaceLoaded: false,
      statusAction: null,
      statusLoad: null,
      statusStep: null,
      statusDetail: null,
      // Whether the user opened the optional first-run waiting mini-game on status.html.
      statusGameActive: false,
      // The query the status page was last loaded with, for a reload after its renderer ends.
      statusQuery: null,
      // The workspace address a crashed page was on, for a reload that keeps its route and token.
      recoveryUrl: null,
      // A workspace crash whose reload waits for an update operation to end.
      recoveryPending: false,
      // A workspace renderer ending that a page load may race; the crash handler owns recovery.
      rendererGoneSeq: 0,
      diagnosisTarget: null,
      diagnosingLoad: null,
    },

    // The tray controller alone.
    menu: { tray: null, fallbackMenu: null },

    // The native-ux controller alone: persisted desktop preferences and silent-start state.
    nativeUx: {
      zoomFactor: 1,
      openAtLogin: true,
      globalHotkeyEnabled: false,
      hotkeyRegistered: false,
      startHidden: false,
      controlsAvailable: false,
    },

    // The workspace controller alone.
    workspace: {
      runtime: null,
      runtimeStopAttempted: null,
      // The read-only check of the installed profile, kept for the workspace start at hand.
      workspaceVerify: null,
      powerProbeInFlight: false,
      portReclaimTried: false,
      // A page reload after a renderer ended is under way.
      reloading: false,
    },

    // The context-action controller alone: system menu actions waiting for the workspace page.
    actions: {
      pending: [],
    },

    // The first-run controller alone: the setup under way and the retries the tray and the status page offer.
    firstRun: {
      firstRunInstall: null,
      retrying: false,
      pendingRetry: false,
      pendingProfileReset: false,
      pendingNetworkZone: false,
      selectedNetworkZone: null,
      pendingWorkspaceRetry: false,
      resetRetryCount: 0,
      // The launcher a first run left for the time the workspace starts.
      deferredCliRepair: false,
      // The engineering CLI toolchain deferred until the workspace is loaded.
      deferredToolchainReconcile: false,
      toolchainReconcile: null,
      toolchainReconcileAbort: null,
      // User-installed plugins restored asynchronously after a profile rebuild.
      userPluginsRestore: null,
      userPluginsRestoreAbort: null,
      iamWatchTimer: null,
      iamWatchInFlight: false,
      iamWatchAttempt: 0,
    },

    // The first-run controller alone: the command-line tool's registration.
    cli: { cliOutcome: null, cliRepair: null },

    // The update controller alone.
    update: {
      checkingUpdate: false,
      updateCheckTimer: null,
      retryingUpdate: false,
      updater,
      // The updater, resolved once per boot; a check in flight, shared by whoever asks for it.
      updaterReady: null,
      updaterReachable: false,
      updateInFlight: null,
      // The answer of the check that began at boot, kept until a workspace start consults it, with when it began.
      updatePrefetch: null,
      updateAvailable: false,
      updateDownloading: false,
      updateReady: false,
      updateVersion: null,
      // What the feed says of the update: plain text, or nothing.
      updateNotes: null,
      updateForce: false,
      updateOfferRequired: false,
      updateNotice: null,
      updateNoticeUnavailable: false,
      updatePreferences: null,
      updateExpanded: false,
      updateShownVersion: null,
      updateFeedback: null,
      updateOperation: false,
      // The download under way: how it is ended, and how far it was last reported to be.
      updateAbort: null,
      updateProgress: null,
      updateStopPending: false,
      updateSuccess: null,
      updateRequiredPhase: null,
      updateRequiredPrimary: null,
      updateRequiredRevision: 0,
    },
  };
}
