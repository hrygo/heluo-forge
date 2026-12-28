/**
 * The update, from the package's update settings to the hand-off to the
 * installer: the check that begins with the window and is consulted by every
 * workspace start, the periodic and the manual check, the download, the notice
 * in the corner, a required update's status page, and the actions taken on
 * either — download, retry, open, locate, install, exit.
 *
 * Assembled by `shell.mjs` with the Electron interface, the shell's state
 * (`context.mjs`) and a `bridge` to the other controllers; this controller
 * writes only the `update` group of the state.
 */

import { dirname } from 'node:path';

import { failureRecord } from '../diagnostic.mjs';
import { fail } from '../errors.mjs';
import { createUpdateNoticeView } from '../update-notice-view.mjs';
import { OVERLAY_HEIGHT } from '../window-chrome.mjs';
import { TITLE } from './messages.mjs';

const DEFAULT_UPDATE_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;

/**
 * How old a completed successful update prefetch (`idle` or `available`) may be
 * when a continuous workspace start reads it. Settled failure answers are never
 * reused across pauses so a newly reachable forced update still stops launch.
 */
const UPDATE_PREFETCH_MAX_AGE_MS = 120_000;

const PACKAGE_ACTIONS = {
  'install-nsis': ['install', '安装更新'],
  'install-zip': ['install', '安装更新'],
  'reveal-nsis': ['locate-nsis', '打开安装包所在文件夹'],
  'reveal-managed': ['locate-managed', '查看安装包'],
  'open-dmg': ['open-dmg', '打开安装包'],
  'open-deb': ['open-deb', '打开系统安装器'],
  'reveal-zip': ['locate-zip', '查看 ZIP'],
};

/** The actions that hand the package to the system. Once it is open, this copy leaves for the install. */
const OPENS_PACKAGE = new Set(['open-deb', 'open-dmg', 'retry-open']);

const versionLabel = (version) => (version?.startsWith('v') ? version : `v${version}`);

/** What the feed says of an update: plain text as the updater read it, or nothing. */
function releaseNotesOf(available) {
  return typeof available?.releaseNotes === 'string' && available.releaseNotes !== '' ? available.releaseNotes : null;
}

export function createUpdateController({ electron, options, context, log, now, record, iamLogin, environment, verifiedAssets, timing, bridge }) {
  const { assetsCandidates, platform } = options;
  const profileReady = Promise.withResolvers();

  /**
   * The updater, resolved once per boot from the package's optional settings.
   * They never block an already-initialized workspace: what cannot be read is
   * left as it is and the answer is null. It is asked for as soon as the window
   * is up, so that the update check is under way while the environment, a first
   * run and the profile check proceed; its answer is still consulted before the
   * workspace starts.
   */
  function prepareUpdater({ prefetch = false } = {}) {
    // Only the workspace start (or its retry) knows the final profile directory
    // and that the installer has finished writing the network record.
    if (!prefetch) profileReady.resolve();
    if (context.update.updaterReady === null) {
      context.update.updaterReady = Promise.resolve().then(async () => {
        const needsUpdater = context.update.updater === null && typeof options.resolveUpdater === 'function';
        if (context.ui.iamDisplayName === null || context.ui.allowedHttpOrigin === null || context.ui.trustedOpen === null || needsUpdater) {
          try {
            const assets = await verifiedAssets.verify();
            const { iamDisplayName, allowedHttpOrigin, trustedOpen } = verifiedAssets.settings(assets);
            bridge.setIamDisplayName(iamDisplayName);
            bridge.allowHttpOrigin(allowedHttpOrigin);
            bridge.setTrustedOpenPolicy(trustedOpen);
            if (needsUpdater) {
              context.update.updater = await options.resolveUpdater(assets.directory, {
                readNetworkZoneRecord: async () => {
                  await profileReady.promise;
                  if (context.lifecycle.quitting) return null;
                  const installer = await options.loadInstaller(assets.installerPath);
                  return installer.readNetworkZoneRecord(environment.resolvedProfileDir());
                },
              });
            }
          } catch {
            // Optional package settings do not block an already-initialized workspace.
          }
        }
        if (context.update.updatePreferences === null && context.update.updater) {
          const { createUpdateNoticeState } = await import('../update-notice-state.mjs');
          context.update.updatePreferences = createUpdateNoticeState({
            path: options.updateStatePath,
            scope: context.update.updater.getScopeKey?.(),
            currentVersion: context.update.updater.getState?.().currentVersion,
            now,
            processRunning: options.updateProcessRunning,
          });
        }
        return context.update.updater;
      }).catch((error) => {
        // A preference store that could not be read is asked again at the next start.
        context.update.updaterReady = null;
        throw error;
      });
    }
    return context.update.updaterReady;
  }

  /**
   * The update check in flight, shared: a caller that arrives while one is under
   * way waits for the same answer, instead of being handed the updater's
   * `checking` state as if it were a result.
   */
  function requestUpdateCheck() {
    if (context.update.updateInFlight === null) {
      const checkStart = performance.now();
      context.update.updateInFlight = context.update.updater.checkForUpdates()
        .then((checked) => {
          timing.stage('updateCheckMs', checkStart);
          return checked;
        })
        .finally(() => {
          context.update.updateInFlight = null;
        });
    }
    return context.update.updateInFlight;
  }

  async function persistedForceOutcome() {
    if (typeof options.updateStatePath !== 'string' || options.updateStatePath === ''
      || typeof options.appVersion !== 'string' || options.appVersion === '') {
      return null;
    }
    const { readActiveForcePolicy } = await import('../updater.mjs');
    const policy = await readActiveForcePolicy(dirname(options.updateStatePath), { currentVersion: options.appVersion });
    if (policy === null) return null;
    return {
      status: 'available',
      available: {
        version: policy.targetVersion,
        path: policy.path ?? '',
        sha512: policy.sha512 ?? '',
        size: policy.size ?? 0,
        forceUpdate: policy.forceUpdate === true,
        minSupportedVersion: policy.minSupportedVersion ?? null,
        force: true,
        fromPersistedPolicy: true,
        downloadUrl: null,
        blockmapUrl: null,
      },
      error: { code: 'UPDATE_OFFLINE', message: 'update configuration is unavailable while forced update policy is active' },
    };
  }

  function applyForcedBeforeWorkspace(checked) {
    context.update.updateVersion = checked.available.version ?? null;
    context.update.updateNotes = releaseNotesOf(checked.available);
    context.update.updateForce = true;
    context.update.updateOfferRequired = true;
    context.update.updateReady = false;
    bridge.showStatus({
      state: 'failed',
      code: 'UPDATE_REQUIRED',
      reason: `当前版本过低，正在下载强制更新 ${context.update.updateVersion ?? ''}`.trim(),
    });
    bridge.refreshTray();
  }

  async function checkBeforeWorkspace() {
    if (context.lifecycle.quitting) return null;
    const updater = context.update.updater;
    if (!updater) {
      const persisted = await persistedForceOutcome();
      if (persisted !== null) {
        log.info('update.check', { status: 'available', version: persisted.available.version, code: persisted.error.code });
        applyForcedBeforeWorkspace(persisted);
        return persisted;
      }
      if (context.update.updateForce) {
        return {
          status: 'available',
          available: { version: context.update.updateVersion, force: true },
          error: { code: 'UPDATE_CHECK_FAILED' },
        };
      }
      return null;
    }
    // The check that began at boot is this start's answer while it is new, whether
    // it is still under way or already in; an older one is left behind and the
    // start asks again.
    const prefetched = context.update.updatePrefetch;
    context.update.updatePrefetch = null;
    let checked;
    if (prefetched === null) {
      checked = await requestUpdateCheck();
    } else if (prefetched.settledAt === null) {
      checked = await (performance.now() - prefetched.at <= UPDATE_PREFETCH_MAX_AGE_MS
        ? prefetched.promise
        : requestUpdateCheck());
    } else {
      let prior = null;
      try {
        prior = await prefetched.promise;
      } catch {
        prior = null;
      }
      const reusable = (prior?.status === 'idle' || prior?.status === 'available')
        && performance.now() - prefetched.settledAt <= UPDATE_PREFETCH_MAX_AGE_MS;
      checked = reusable ? prior : await requestUpdateCheck();
    }
    const force = checked?.available?.force;
    log.info('update.check', {
      status: checked?.status ?? null,
      ...(checked?.available?.version === undefined ? {} : { version: checked.available.version }),
      ...(checked?.error == null ? {} : { code: checked.error.code ?? null }),
    });
    if (context.lifecycle.quitting) return checked;
    if (checked?.status !== 'available' || typeof force !== 'boolean') return checked;
    context.update.updateVersion = checked.available.version ?? null;
    context.update.updateNotes = releaseNotesOf(checked.available);
    context.update.updateForce = force;
    context.update.updateOfferRequired = force;
    if (context.update.updateForce) {
      applyForcedBeforeWorkspace(checked);
    }
    return checked;
  }

  async function stageDownloadedUpdate() {
    const updater = context.update.updater;
    if (context.lifecycle.quitting) return;
    if (!updater) {
      if (context.update.updateForce) updateDownloadFailed('UPDATE_CHECK_FAILED');
      return;
    }
    // The signal ends the download if the application leaves meanwhile; the updater's own `cancelDownload` ends it from the notice.
    const controller = new AbortController();
    context.update.updateAbort = controller;
    context.update.updateDownloading = true;
    updatePresentation({ allowAutomatic: false });
    let ready;
    let cancelled = false;
    try {
      ready = await updater.downloadUpdate({ signal: controller.signal, onProgress: handleUpdateProgress });
    } catch (error) {
      if (error?.code === 'UPDATE_DOWNLOAD_CANCELLED') cancelled = true;
      else ready = { status: 'error', error };
    } finally {
      context.update.updateAbort = null;
      context.update.updateDownloading = false;
      clearUpdateProgress();
    }
    if (context.lifecycle.quitting) return;
    if (cancelled) {
      // The update is still offered. What was fetched stays beside the package for the next attempt.
      log.info('update.download', { status: 'cancelled', ...(context.update.updateVersion === null ? {} : { version: context.update.updateVersion }) });
      updatePresentation({ allowAutomatic: false });
      return;
    }
    log.info('update.download', {
      status: ready?.status ?? null,
      ...(ready.available?.version === undefined ? {} : { version: ready.available.version }),
      ...(ready.error == null ? {} : { code: ready.error.code ?? null }),
    });
    context.update.updateReady = ready.status === 'ready';
    if (ready.status !== 'ready') {
      updateDownloadFailed(ready.error?.code ?? 'UPDATE_DOWNLOAD_FAILED');
      return;
    }
    context.update.updateAvailable = false;
    context.update.updateVersion = ready.available?.version ?? context.update.updateVersion;
    updatePreference((preferences) => preferences.observeOffer(context.update.updateVersion));
    context.update.updateFeedback = null;
    context.update.updateShownVersion = null;
    updatePresentation();
  }

  /**
   * What the updater reports of the download under way: the system's own
   * progress bar, and the page that shows the download. The page is told in
   * place; it is not loaded again for it.
   */
  function handleUpdateProgress(progress) {
    context.update.updateProgress = progress;
    const bar = context.ui.window;
    if (bar === null || bar.isDestroyed()) return;
    if (Number.isFinite(progress?.percent)) bar.setProgressBar?.(Math.min(100, Math.max(0, progress.percent)) / 100);
    // A download of unknown length: a bar in motion on Windows, the one system whose bar can be
    // told a distance again afterwards. The Dock's cannot leave that mode, and Linux has none.
    else if (platform === 'win32') bar.setProgressBar?.(2);
    if (context.update.updateForce) pushUpdateProgress();
    else context.update.updateNotice?.setProgress(progress);
  }

  /** The status page of a required update, told where its download is. Only numbers reach the page. */
  function pushUpdateProgress() {
    if (!context.ui.onStatusPage || context.lifecycle.quitting || context.update.updateProgress === null) return;
    const { percent, transferredBytes, totalBytes, bytesPerSecond } = context.update.updateProgress;
    const number = (value) => (Number.isFinite(value) ? value : null);
    const report = {
      percent: number(percent),
      transferredBytes: number(transferredBytes) ?? 0,
      totalBytes: number(totalBytes),
      bytesPerSecond: number(bytesPerSecond),
    };
    void Promise.resolve(
      context.ui.content?.webContents.executeJavaScript?.(`window.__heluoSetProgress?.(${JSON.stringify(report)})`),
    ).catch(() => {});
  }

  /** The download is over, however it went: the system's progress bar goes with it. */
  function clearUpdateProgress() {
    context.update.updateProgress = null;
    context.update.updateNotice?.setProgress(null);
    const bar = context.ui.window;
    if (bar !== null && !bar.isDestroyed()) bar.setProgressBar?.(-1);
  }

  /** The application is leaving: the download under way ends with it. */
  function endUpdateDownload() {
    context.update.updateAbort?.abort();
  }

  const updateCheckIntervalMs = options.updateCheckIntervalMs === undefined
    ? DEFAULT_UPDATE_CHECK_INTERVAL_MS
    : options.updateCheckIntervalMs;

  function stopPeriodicUpdateCheck() {
    if (context.update.updateCheckTimer !== null) {
      clearInterval(context.update.updateCheckTimer);
      context.update.updateCheckTimer = null;
    }
  }

  function schedulePeriodicUpdateCheck() {
    if (!context.update.updater || context.lifecycle.quitting || context.update.updateCheckTimer !== null) return;
    if (!Number.isFinite(updateCheckIntervalMs) || updateCheckIntervalMs <= 0) return;
    const timer = setInterval(() => {
      void runUpdateCheck({ manual: false });
    }, updateCheckIntervalMs);
    timer.unref?.();
    context.update.updateCheckTimer = timer;
  }

  async function runUpdateCheck({ manual = false } = {}) {
    if (!context.update.updater || !context.update.updaterReachable || context.lifecycle.quitting || context.update.checkingUpdate || context.update.retryingUpdate || context.update.updateOperation) {
      return null;
    }
    if (!manual && (context.update.updateReady || context.update.updateAvailable || context.update.updateDownloading || context.update.updateForce || context.update.updateFeedback !== null)) {
      return null;
    }
    context.update.checkingUpdate = true;
    if (manual) bridge.refreshTray();
    try {
      const checked = await requestUpdateCheck();
      log.info('update.check', {
        status: checked?.status ?? null,
        ...(checked?.available?.version === undefined ? {} : { version: checked.available.version }),
        ...(checked?.error == null ? {} : { code: checked.error.code ?? null }),
        ...(manual ? { trigger: 'manual' } : { trigger: 'periodic' }),
      });
      if (context.lifecycle.quitting) return checked;
      if (checked?.status === 'available') {
        if (checked.available.version !== context.update.updateVersion) context.update.updateExpanded = false;
        if (checked.available.force === true && !context.update.updateOfferRequired) context.update.updateShownVersion = null;
        context.update.updateOfferRequired = checked.available.force === true;
        context.update.updateVersion = checked.available.version;
        context.update.updateNotes = releaseNotesOf(checked.available);
        if (checked.available.force === true) {
          context.update.updateAvailable = false;
          await stageDownloadedUpdate();
          if (manual && context.update.updateReady) revealUpdateNotice();
        } else {
          context.update.updateAvailable = true;
          context.update.updateReady = false;
          context.update.updateFeedback = null;
          updatePresentation();
          if (manual) revealUpdateNotice();
        }
      } else if (checked?.status === 'idle') {
        context.update.updateAvailable = false;
        context.update.updateReady = false;
        context.update.updateFeedback = null;
        updatePresentation();
        if (manual && context.ui.window) {
          await electron.dialog.showMessageBox(context.ui.window, {
            type: 'info',
            title: TITLE,
            message: '当前已是最新版本',
            ...(options.appVersion ? { detail: `当前版本：v${options.appVersion}` } : {}),
          });
        }
      } else {
        const code = checked?.error?.code ?? 'UPDATE_CHECK_FAILED';
        context.update.updateAvailable = false;
        context.update.updateReady = false;
        if (manual) {
          updateDownloadFailed(code);
          revealUpdateNotice();
        } else {
          log.warn('update.check-failed', { code, trigger: 'periodic' });
        }
      }
      return checked;
    } catch (error) {
      if (!context.lifecycle.quitting) {
        const code = error?.code ?? 'UPDATE_CHECK_FAILED';
        context.update.updateReady = false;
        if (manual) {
          updateDownloadFailed(code);
          revealUpdateNotice();
        } else {
          log.warn('update.check-failed', { code, trigger: 'periodic' });
        }
      }
      return null;
    } finally {
      context.update.checkingUpdate = false;
      if (!context.lifecycle.quitting) bridge.refreshTray();
    }
  }

  function updatePreference(operation) {
    if (context.update.updatePreferences === null) return null;
    try {
      return operation(context.update.updatePreferences);
    } catch {
      record(failureRecord({ at: now(), code: 'UPDATE_NOTICE_STATE_FAILED' }));
      return null;
    }
  }

  function packageAction() {
    if (!context.update.updateReady) return null;
    return context.update.updater.getAction();
  }

  function updateModel() {
    const stored = updatePreference((preferences) => preferences.status(context.update.updateVersion));
    if (stored?.phase === 'updated' && context.ui.workspaceLoaded) context.update.updateSuccess = stored.version;
    if (context.update.updateSuccess !== null) return { phase: 'updated', version: context.update.updateSuccess, primary: 'none' };
    const version = context.update.updateVersion;
    const action = packageAction();
    const [primary = 'none'] = PACKAGE_ACTIONS[action] ?? [];
    const feedback = context.update.updateFeedback ?? (stored?.phase === 'failed' && action !== null ? { phase: 'apply-error' } : null);
    if (feedback?.phase === 'installing') return { phase: 'installing', version, primary: 'none' };
    // A required update is downloaded whether or not the employee would rather not.
    if (context.update.updateDownloading && (context.update.updateAvailable || context.update.updateForce) && !context.update.updateReady) {
      return { phase: 'downloading', version, primary: 'none' };
    }
    if (stored?.phase === 'pending' && feedback?.phase !== 'download-error') {
      return { ...stored, primary: action === null ? 'none' : 'locate-package', packageVersion: action === null ? null : version };
    }
    if (feedback !== null) {
      const { phase, problem = '', needsPackage = false } = feedback;
      if (phase === 'download-error') return { phase, version, primary: 'retry-download', needsPackage, problem };
      if (phase === 'opened') return { phase, version, primary: 'exit', canReopen: action === 'open-dmg' || action === 'open-deb' };
      if (phase === 'open-error') return { phase, version, primary: 'retry-open', canLocate: action === 'open-dmg' || action === 'open-deb' };
      if (context.update.updateStopPending) return { phase, version, primary: 'none', problem };
      return { phase, version, primary: primary === 'install' ? 'retry-install' : primary, problem };
    }
    if (context.update.updateAvailable && !context.update.updateReady) {
      return { phase: 'available', version, primary: 'download', canSnooze: !context.update.updateOfferRequired, notes: context.update.updateNotes };
    }
    return action === null ? null : { phase: 'ready', version, primary, canSnooze: !context.update.updateOfferRequired, notes: context.update.updateNotes };
  }

  function canShowUpdateNotice() {
    return context.ui.workspaceLoaded && !context.update.updateForce && !context.lifecycle.quitting && !context.update.updateNoticeUnavailable
      && typeof options.updatePage === 'string' && options.updatePage !== '';
  }

  function refreshUpdateNotice({ focus = false, allowAutomatic = false } = {}) {
    if (!canShowUpdateNotice() || !context.ui.window?.isVisible() || context.ui.window.isDestroyed()) return;
    const model = updateModel();
    if (model === null) {
      context.update.updateExpanded = false;
      context.update.updateNotice?.hide();
      return;
    }
    if (!context.ui.window.isFocused() && context.update.updateNotice === null) return;
    if (allowAutomatic && !context.update.updateOperation && context.ui.window.isFocused()
      && (model.phase === 'available' || model.phase === 'ready' || model.phase === 'updated')
      && context.update.updateShownVersion !== model.version
      && (model.phase === 'updated' || context.update.updateOfferRequired
        || !updatePreference((preferences) => preferences.isDeferred(model.version)))) {
      context.update.updateExpanded = true;
      context.update.updateShownVersion = model.version;
    }
    if (!context.update.updateExpanded) {
      context.update.updateNotice?.hide();
      return;
    }
    context.update.updateNotice ??= createUpdateNoticeView({
      electron,
      window: context.ui.window,
      workspace: context.ui.content.webContents,
      path: options.updatePage,
      topClearance: context.ui.chrome.frameless ? OVERLAY_HEIGHT : context.ui.chrome.barHeight,
      onAction: (action, expectedPrimary) => handleUpdateAction(action, { fromNotice: true, expectedPrimary }),
      onError: () => {
        context.update.updateNoticeUnavailable = true;
        record(failureRecord({ at: now(), code: 'UPDATE_NOTICE_LOAD_FAILED' }));
        log.error('update.notice-load-failed');
        bridge.refreshTray();
      },
    });
    const expanded = context.update.updateExpanded;
    void context.update.updateNotice.show({
      expanded: expanded ? '1' : '0',
      phase: model.phase,
      version: model.version ?? '',
      packageVersion: model.packageVersion ?? '',
      primary: model.primary,
      problem: model.problem ?? '',
      canLocate: model.canLocate ? '1' : '0',
      canReopen: model.canReopen ? '1' : '0',
      canSnooze: model.canSnooze ? '1' : '0',
      notes: model.notes ?? '',
      needsPackage: model.needsPackage ? '1' : '0',
      dark: electron.nativeTheme?.shouldUseDarkColors ? '1' : '0',
    }, { focus }).then((shown) => {
      if (shown && expanded && model.phase === 'updated' && context.ui.window?.isFocused()) {
        updatePreference((preferences) => preferences.acknowledgeUpdated(model.version));
      }
    });
  }

  function showRequiredUpdate() {
    const model = updateModel();
    if (model === null) return;
    context.update.updateRequiredPhase = model.phase;
    context.update.updateRequiredPrimary = model.primary;
    bridge.showStatus({
      state: 'failed',
      code: 'UPDATE_REQUIRED',
      // While the download is under way the page has nothing to act on: it accepts no signal at all.
      ...(model.phase === 'download-error' ? { action: 'retry-update' } : model.phase === 'downloading' ? {} : { action: 'apply-update' }),
      reason: `当前版本需要更新至 ${context.update.updateVersion ?? ''} 后才能进入工作台。`.trim(),
      updateRevision: String(++context.update.updateRequiredRevision),
      updatePrimary: model.primary,
      updatePhase: model.phase,
      updateVersion: model.version ?? '',
      updatePackageVersion: model.packageVersion ?? '',
      updateProblem: model.problem ?? '',
      updateLocate: model.canLocate ? '1' : '0',
      updateReopen: model.canReopen ? '1' : '0',
      updateNeedsPackage: model.needsPackage ? '1' : '0',
      ...(options.diagnosticLog && model.phase.endsWith('-error') ? { log: options.diagnosticLog } : {}),
    });
  }

  function updatePresentation({ focus = false, allowAutomatic = true } = {}) {
    if (context.update.updateForce) showRequiredUpdate();
    else refreshUpdateNotice({ focus, allowAutomatic });
    bridge.refreshTray();
  }

  function updateDownloadFailed(code) {
    context.update.updateFeedback = {
      phase: 'download-error',
      needsPackage: code === 'UPDATE_PACKAGE_CHANGED',
      problem: code === 'UPDATE_DISK_SPACE_LOW' ? 'disk' : '',
    };
    record(failureRecord({ at: now(), code }));
    log.warn('update.download-failed', { code });
    updatePresentation({ allowAutomatic: false });
  }

  function canRetryUpdate() {
    return context.update.updateFeedback?.phase === 'download-error' && !context.update.updateReady && !context.update.retryingUpdate
      && !context.update.updateOperation && !context.lifecycle.quitting;
  }

  async function retryUpdateCheckAndDownload() {
    if (!canRetryUpdate()) return;
    context.update.retryingUpdate = true;
    const required = context.update.updateForce;
    if (required) bridge.showStatus({ state: 'failed', code: 'UPDATE_REQUIRED', reason: '正在检查强制更新。' });
    bridge.refreshTray();
    try {
      if (required && context.update.updater === null) {
        verifiedAssets.reset();
        context.update.updaterReady = null;
        await prepareUpdater();
        if (context.update.updater) offerUpdateActions();
      }
      const checked = required ? await checkBeforeWorkspace() : await requestUpdateCheck();
      if (context.lifecycle.quitting) return;
      if (!required) {
        if (checked?.status === 'available') {
          if (checked.available.version !== context.update.updateVersion) context.update.updateExpanded = false;
          if (checked.available.force === true && !context.update.updateOfferRequired) context.update.updateShownVersion = null;
          context.update.updateOfferRequired = checked.available.force === true;
          context.update.updateVersion = checked.available.version;
          context.update.updateNotes = releaseNotesOf(checked.available);
          context.update.updateAvailable = checked.available.force !== true;
          context.update.updateFeedback = null;
          await stageDownloadedUpdate();
        } else if (checked?.status === 'idle') {
          context.update.updateAvailable = false;
          context.update.updateFeedback = null;
          updatePresentation();
        } else {
          updateDownloadFailed(checked?.error?.code ?? 'UPDATE_CHECK_FAILED');
        }
        return;
      }
      if (checked?.status === 'available' && checked.available?.force === true) {
        await stageDownloadedUpdate();
        return;
      }
      // A completed check returns idle when the current version needs no update.
      const canContinue = checked?.status === 'idle'
        || (checked?.status === 'available' && checked.available?.force === false);
      if (!canContinue) {
        updateDownloadFailed(checked?.error?.code ?? 'UPDATE_CHECK_FAILED');
        return;
      }
      context.update.updateForce = false;
      context.update.updateFeedback = null;
      bridge.refreshTray();
      if (context.workspace.runtime === null) {
        bridge.showStatus({ state: 'starting' });
        await bridge.startWorkspace({ checkedUpdate: checked });
      }
    } catch (error) {
      if (!context.lifecycle.quitting) updateDownloadFailed(error?.code ?? 'UPDATE_CHECK_FAILED');
    } finally {
      context.update.retryingUpdate = false;
      if (!context.lifecycle.quitting) bridge.refreshTray();
    }
  }

  async function handleUpdateAction(action, { fromNotice = false, expectedPrimary } = {}) {
    if (context.lifecycle.quitting || context.update.updateOperation || (fromNotice && !context.ui.workspaceLoaded)) return;
    const model = updateModel();
    if (model === null) return;
    if (expectedPrimary !== undefined && expectedPrimary !== model.primary) {
      updatePresentation();
      return;
    }
    if (action === 'toggle') {
      if (model.phase === 'updated' && context.update.updateExpanded) {
        context.update.updateSuccess = null;
        context.ui.content.webContents.focus();
      }
      context.update.updateExpanded = !context.update.updateExpanded;
      updatePresentation({ focus: true, allowAutomatic: false });
      return;
    }
    if (action === 'snooze' && model.canSnooze) {
      const saved = updatePreference((preferences) => { preferences.defer(model.version); return true; });
      context.update.updateExpanded = false;
      context.update.updateShownVersion = saved ? null : model.version;
      updatePresentation({ focus: true, allowAutomatic: false });
      return;
    }
    if (action === 'cancel') {
      // A download is ended by the updater, which keeps what it fetched for the next attempt.
      if (model.phase !== 'downloading') return;
      log.info('update.action', { action, version: model.version });
      context.update.updater.cancelDownload();
      return;
    }
    if (action !== 'primary' && action !== 'locate' && action !== 'reopen') return;
    if (action === 'locate' && !model.canLocate) return;
    if (action === 'reopen' && !model.canReopen) return;
    const primary = action === 'locate' ? 'locate-package' : action === 'reopen' ? 'retry-open' : model.primary;
    if (primary === 'none') return;
    log.info('update.action', { action: primary, version: model.version });
    if (primary === 'download') {
      context.update.updateDownloading = true;
      context.update.updateFeedback = null;
      updatePresentation({ focus: fromNotice, allowAutomatic: false });
      await stageDownloadedUpdate();
      bridge.refreshTray();
      return;
    }
    if (primary === 'retry-download') {
      await retryUpdateCheckAndDownload();
      return;
    }
    context.update.updateOperation = true;
    try {
      bridge.refreshTray();
      if (primary === 'install' || primary === 'retry-install') await applyPendingUpdate(model.version);
      else if (primary === 'exit') await bridge.quit({ fromUpdate: true });
      else {
        if (OPENS_PACKAGE.has(primary) && !(await exitAgreedForPackage(model.version))) {
          updatePresentation({ focus: fromNotice, allowAutomatic: false });
          return;
        }
        const result = await context.update.updater.openUpdatePackage({
          openPath: (target) => electron.shell.openPath(target),
          showInFolder: options.showInFolder ?? ((target) => electron.shell.showItemInFolder(target)),
          reveal: primary === 'locate-package',
        });
        const opened = result.action === 'open-dmg' || result.action === 'open-deb';
        if (opened) context.update.updateFeedback = { phase: 'opened' };
        updatePresentation({ focus: fromNotice, allowAutomatic: false });
        // The system has the package: this copy leaves for the install. Should it fail to,
        // the notice already says the package is open and offers the way out.
        if (opened) await bridge.quit({ fromUpdate: true });
      }
    } catch (error) {
      if (error?.code === 'UPDATE_PACKAGE_CHANGED') {
        context.update.updateReady = false;
        updateDownloadFailed(error.code);
      } else if (primary !== 'exit') {
        context.update.updateFeedback = { phase: 'open-error' };
        updatePresentation({ focus: fromNotice, allowAutomatic: false });
      }
    } finally {
      context.update.updateOperation = false;
      if (!context.lifecycle.quitting) bridge.refreshTray();
      // A crash during the confirmation waited for this flow; recover it if the app stayed.
      bridge.resumeRendererRecovery();
    }
  }

  async function restartWorkspaceAfterUpdate(runtime) {
    if (runtime === null || context.workspace.runtime !== runtime || context.update.updateForce || context.lifecycle.quitting) return;
    bridge.releaseRuntime();
    bridge.showStatus({ state: 'starting' });
    await bridge.startWorkspace({ checkedUpdate: { status: 'idle' } });
  }

  /**
   * The question an install that ends this copy asks first, the way an installer
   * the app starts itself does: the workspace may be busy. A dialog that cannot
   * be shown answers no.
   */
  async function asksToLeaveFor(version) {
    try {
      const { response } = await electron.dialog.showMessageBox(context.ui.window, {
        type: 'question',
        title: TITLE,
        message: `安装 ${versionLabel(version)} 需要退出小原 Work。进行中的任务可能中断。`,
        buttons: ['退出并安装', '继续工作'],
        defaultId: 1,
        cancelId: 1,
      });
      return response === 0;
    } catch {
      return false;
    }
  }

  // Agreed once for a version in this run: a retry after the system handler failed is not asked for again.
  let exitAgreedFor = null;

  /**
   * A package the system installs replaces this copy's files, and what runs —
   * the profile, the command-line registration — belongs to the version being
   * replaced until the app starts again. The employee agrees to leave for it
   * before it is opened.
   */
  async function exitAgreedForPackage(version) {
    if (exitAgreedFor === version) return true;
    if (!(await asksToLeaveFor(version))) return false;
    exitAgreedFor = version;
    return true;
  }

  async function applyPendingUpdate(version) {
    const runtime = context.workspace.runtime;
    let stopped = false;
    let lateStop = null;
    let began = false;
    let confirmed = false;
    const beginInstall = () => {
      const saved = updatePreference((preferences) => { preferences.beginInstall(version); return true; });
      if (!saved) fail('UPDATE_NOTICE_STATE_FAILED', 'could not record the installation attempt');
      began = true;
    };
    try {
      if (!(await asksToLeaveFor(version)) || context.lifecycle.quitting) return;
      confirmed = true;
      log.info('update.apply', { version });
      context.update.updateFeedback = { phase: 'installing' };
      updatePresentation({ allowAutomatic: false });
      const result = await context.update.updater.applyUpdate({
        stopRuntime: async () => {
          await iamLogin.cancel();
          const droppedToolchain = bridge.abortToolchainReconcile?.() ?? null;
          const droppedUserPlugins = bridge.abortUserPluginsRestore?.() ?? null;
          const droppedTasks = [droppedToolchain, droppedUserPlugins].filter((task) => task !== null);
          if (droppedTasks.length > 0) {
            let timer = null;
            await Promise.race([
              Promise.allSettled(droppedTasks),
              new Promise((resolveWait) => {
                timer = setTimeout(resolveWait, options.failureStopWaitMs ?? 5_000);
              }),
            ]);
            clearTimeout(timer);
          }
          stopped = await bridge.stopRuntimeBounded((completion) => { lateStop = completion; });
          if (!stopped) fail('UPDATE_STOP_FAILED', 'the workspace is still running');
          // before-quit vetoes exit while registration holds the lease. Wait before
          // handing off, while we still own the app and can recover from a failure.
          if (context.cli.cliRepair !== null) await context.cli.cliRepair;
          if (options.prepareDesktopRollback !== undefined) await options.prepareDesktopRollback();
        },
        spawnInstaller: options.spawnInstaller && ((...args) => {
          beginInstall();
          return options.spawnInstaller(...args);
        }),
        applyZipUpdate: options.applyZipUpdate && ((path) => options.applyZipUpdate(path, { beforeHandoff: beginInstall })),
      });
      if (result.processId !== undefined) updatePreference((preferences) => preferences.setInstallerPid(result.processId));
      bridge.leaveForUpdate(version);
    } catch (error) {
      if (!confirmed || context.lifecycle.quitting) return;
      options.telemetry?.record?.({ action: 'upgrade', outcome: 'failed' });
      log.warn('update.apply-failed', { code: error?.code ?? 'UPDATE_APPLY_FAILED' });
      if (began) updatePreference((preferences) => preferences.failInstall());
      context.update.updateStopPending = lateStop !== null;
      if (error?.code === 'UPDATE_PACKAGE_CHANGED') {
        context.update.updateReady = false;
        updateDownloadFailed(error.code);
      } else if (error?.code === 'UPDATE_INSTALL_SCOPE_CHANGED' || error?.code === 'UPDATE_MANUAL_INSTALL_REQUIRED') {
        context.update.updateFeedback = null;
        updatePresentation({ focus: true, allowAutomatic: false });
      } else {
        const problem = new Map([
          ['UPDATE_STOP_FAILED', 'stop'], ['UPDATE_NOTICE_STATE_FAILED', 'record'],
          ['UPDATE_ROLLBACK_PREPARE_FAILED', 'rollback'], ['EACCES', 'permission'],
        ]).get(error?.code) ?? 'start';
        context.update.updateFeedback = { phase: 'apply-error', problem };
        record(failureRecord({ at: now(), code: error?.code ?? 'UPDATE_APPLY_FAILED', message: error?.message }));
        updatePresentation({ focus: true, allowAutomatic: false });
      }
      if (stopped) await restartWorkspaceAfterUpdate(runtime);
      if (lateStop !== null) {
        void lateStop.then(async (exited) => {
          context.update.updateStopPending = false;
          if (context.lifecycle.quitting) return;
          if (exited) {
            context.update.updateFeedback = null;
            await restartWorkspaceAfterUpdate(runtime);
          } else {
            updatePresentation({ allowAutomatic: false });
            // The service stayed; a renderer crash deferred by this stop can be recovered.
            bridge.resumeRendererRecovery();
          }
        }).catch(bridge.report);
      }
    }
  }

  function revealUpdateNotice() {
    if (!canShowUpdateNotice() || updateModel() === null) return;
    bridge.reveal();
    context.update.updateExpanded = true;
    refreshUpdateNotice({ focus: true });
  }

  /** The check that began with the window: its answer is kept for the workspace start to consult. */
  function prefetchUpdateCheck() {
    const entry = { at: performance.now(), settledAt: null, promise: null };
    entry.promise = requestUpdateCheck().then(
      (checked) => { entry.settledAt = performance.now(); return checked; },
      (error) => { entry.settledAt = performance.now(); throw error; },
    );
    context.update.updatePrefetch = entry;
    void entry.promise.catch(() => {});
  }

  /** Discard any pre-boot update verdict before waiting on interactive recovery or retry. */
  function clearUpdatePrefetch() {
    context.update.updatePrefetch = null;
  }

  /** A workspace start has consulted the updater: update actions are offered from here on. */
  function offerUpdateActions() {
    context.update.updaterReachable = true;
  }

  /** The installed package's action as the tray spells it; undefined without a downloaded package. */
  function packageActionLabel() {
    return PACKAGE_ACTIONS[packageAction()]?.[1];
  }

  return {
    prepareUpdater, prefetchUpdateCheck, clearUpdatePrefetch, offerUpdateActions, checkBeforeWorkspace, stageDownloadedUpdate,
    stopPeriodicUpdateCheck, schedulePeriodicUpdateCheck, runUpdateCheck, updateModel, canShowUpdateNotice,
    refreshUpdateNotice, updatePresentation, canRetryUpdate, retryUpdateCheckAndDownload, handleUpdateAction,
    revealUpdateNotice, packageActionLabel, pushUpdateProgress, endUpdateDownload,
  };
}
