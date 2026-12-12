/**
 * DSH workspace driver (`workspace-fusion` mode) for 小原 Work.
 *
 * Encapsulates all DSH-specific runtime, profile, pnpm, CLI registration, and
 * enterprise package verification details behind the `RuntimeDriver` contract so
 * `desktop-shell-core` (`src/shell.mjs` and `src/shell/*`) stays free of
 * hardcoded DSH parameters.
 */

import { isCoremailRuntimeReady } from '../src/coremail-runtime.mjs';
import {
  coremailIntegrityRecord,
  coremailPreparationRecord,
  coremailRuntimeRecord,
  firstRunDone,
  installerTimings,
  installerVerdict,
  readDiagnosisTarget,
  statusQuery,
} from '../src/diagnostic.mjs';
import { fail } from '../src/errors.mjs';
import {
  archiveProfileForRebuild,
  confirmProfileBackup,
  discardRestoredDeliverySecret,
  employeePackageHasCli,
  firstRunNeeded,
  identifyEmployeePackage,
  initializeProfile,
  inspectFoundationLock,
  invalidatePreviousFirstRunMarker,
  readFirstRunMarker,
  repairProfileCli,
  verifyCoremailPayload as defaultVerifyCoremailPayload,
  writeFirstRunMarker,
} from '../src/first-run.mjs';

const API_PREFIX = '/api/forge-iam';
const HOST_TIMEOUT_MS = 30_000;
const CANCEL_TIMEOUT_MS = 5_000;
const SETTLED_HOST_STATES = new Set(['unconfigured', 'signed-out', 'ready', 'expired', 'unreachable', 'error']);

async function postHostIam(session, origin, action, timeout) {
  return session.fetch(new URL(`${API_PREFIX}/${action}`, origin).href, {
    method: 'POST',
    credentials: 'include',
    redirect: 'error',
    headers: {
      'content-type': 'application/json',
      'x-forge-iam-request': '1',
      'x-forge-iam-desktop': '1',
    },
    body: '{}',
    signal: AbortSignal.timeout(timeout),
  });
}

/**
 * Default `IamAuthAdapter` for DSH workspace mode: proxies sign-in and cancel
 * requests to the embedded DSH Host's `/api/forge-iam/*` endpoints.
 */
export function createDshHttpIamAdapter() {
  return {
    mode: 'dsh-http',
    async beginSignIn({ workspaceSession, origin }) {
      const response = await postHostIam(workspaceSession, origin, 'sign-in', HOST_TIMEOUT_MS);
      let result = null;
      let bodyInvalid = false;
      try {
        result = await response.json();
      } catch {
        bodyInvalid = true;
      }
      return { ok: response.ok, httpStatus: response.status, bodyInvalid, result };
    },
    async cancelSignIn({ workspaceSession, origin }) {
      try {
        const response = await postHostIam(workspaceSession, origin, 'cancel', CANCEL_TIMEOUT_MS);
        if (!response.ok) {
          await response.body?.cancel();
          return null;
        }
        const view = (await response.json())?.view;
        return SETTLED_HOST_STATES.has(view?.state) ? view : null;
      } catch {
        return null;
      }
    },
  };
}

/**
 * Create a `RuntimeDriver` for the DSH workspace-fusion shell (小原 Work).
 *
 * @param {object} options
 * @returns {object} RuntimeDriver
 */
export function createDshWorkspaceDriver(options = {}) {
  const {
    platform = process.platform,
    assetsCandidates = [],
    markerPath,
    profile,
    dshVersion,
    embeddedCommand,
    cliNode,
    loginPathVerified,
    loginPath,
    exec,
    scriptExec,
    loadInstaller,
    preflightDesktopDelivery,
    pnpmStore,
    verifyWorkspace,
    preflightCoremail,
    prepareCoremail,
    verifyCoremailPayload,
    createRuntime,
    spawnProfile,
    runtimeOptions,
    port,
    runtimePidStore,
    orphanReclaim,
    probeLocalService,
    prepareDesktopRollback,
    resolveUpdater,
    diagnosticLog,
    appMeta = {},
  } = options;

  const iamAuthAdapter = options.iamAuthAdapter ?? createDshHttpIamAdapter();

  return {
    mode: 'workspace-fusion',
    appMeta: {
      appId: appMeta.appId ?? 'com.heluo.forge.desktop',
      productName: appMeta.productName ?? '小原 Work',
      upgradeGuid: appMeta.upgradeGuid ?? null,
      userDataDirName: appMeta.userDataDirName ?? 'forge-desktop',
      ...(typeof dshVersion === 'string' ? { dshVersion } : {}),
    },
    iamAuthAdapter,

    // DSH workspace metadata & runtime wiring used by controllers
    profile,
    dshVersion,
    embeddedCommand,
    cliNode,
    loginPathVerified,
    loginPath,
    port,
    runtimePidStore,
    orphanReclaim,
    createRuntime,
    runtimeOptions,
    resolveUpdater,
    verifyWorkspace,

    preflight() {
      return options.preflight?.();
    },

    requiresFirstRun(profileDir, current = identifyEmployeePackage({ candidates: assetsCandidates })) {
      return firstRunNeeded({
        markerPath,
        manifestDigest: current?.manifestDigest ?? null,
        profile,
        dshVersion,
        profileDir,
      });
    },

    hasCliLauncher() {
      const candidate = identifyEmployeePackage({ candidates: assetsCandidates });
      return candidate !== null && employeePackageHasCli(candidate.directory) ? candidate : null;
    },

    async repairCli({ candidate, env, profileDir, verifiedAssets, fresh, isQuitting }) {
      const assets = await verifiedAssets.verify({ candidates: [candidate.directory], fresh, deferCoremail: true });
      if (firstRunNeeded({ markerPath, manifestDigest: assets.manifestDigest, profile, dshVersion, profileDir })) {
        fail('IAM_CLI_TARGET_INCOMPATIBLE', 'the desktop profile has no matching installation record');
      }
      const installer = await loadInstaller(assets.installerPath);
      if (isQuitting()) return null;
      return repairProfileCli({
        assets,
        installer,
        env,
        profileDir,
        cliNode,
        loginPathVerified: loginPathVerified?.(),
        loginPath: loginPath?.(),
      });
    },

    async prepareFirstRun({ resolvedEnv, profileDir, verifiedAssets, bridge, log, now, isQuitting }) {
      const assets = await verifiedAssets.verify({ deferCoremail: true });
      log.info('first-run.begin', { package: assets.manifest?.version ?? null });
      const installer = await loadInstaller(assets.installerPath);
      if (isQuitting()) return null;
      preflightDesktopDelivery?.(installer, assets.pluginDirectory);
      const resolvedPnpmStore = typeof pnpmStore === 'function' ? await pnpmStore() : undefined;
      if (isQuitting()) return null;

      const recordedDshVersion = readFirstRunMarker(markerPath)?.dshVersion;
      const canRebuild = typeof profileDir === 'string' && profileDir !== '' && typeof dshVersion === 'string' && dshVersion !== '';
      const needsRebuild = canRebuild && typeof recordedDshVersion === 'string' && recordedDshVersion !== '' && recordedDshVersion !== dshVersion;
      if (!needsRebuild) invalidatePreviousFirstRunMarker(markerPath, assets.manifestDigest);
      if (canRebuild && needsRebuild) {
        await archiveProfileForRebuild({
          assets,
          env: resolvedEnv,
          profileDir,
          markerPath,
          now,
          canArchive: () => !isQuitting(),
        });
        if (isQuitting()) return null;
      }

      bridge.dropWorkspaceVerification();
      return { assets, installer, pnpmStore: resolvedPnpmStore };
    },

    async executeFirstRun({ assets, installer, resolvedEnv, resolvedPnpmStore, networkZone, bridge, record, log, now, context, reportCliOutcome }) {
      const outcome = await initializeProfile({
        assets,
        installer,
        env: resolvedEnv,
        exec,
        scriptExec,
        profile,
        dsh: embeddedCommand,
        pnpmStore: resolvedPnpmStore,
        cliNode,
        loginPathVerified: loginPathVerified?.(),
        loginPath: loginPath?.(),
        networkZone,
      });

      if (outcome.result.clientSecret === 'pending-discovery') {
        await bridge.checkedProfile();
        const verdict = installerVerdict(outcome.result.iamDiscovery);
        context.firstRun.pendingRetry = true;
        record(firstRunDone({ at: now(), outcome }));
        log.info('first-run.waiting-iam', { code: verdict.code });
        bridge.refreshTray();
        const query = statusQuery({ state: 'waiting-iam', code: verdict.code, verdict, log: diagnosticLog, action: 'retry-setup' });
        bridge.showStatus(query, readDiagnosisTarget({ reason: verdict.reason }));
        return false;
      }

      await bridge.checkedProfile();
      const secretDeliveryDigest = outcome.result.clientSecret === 'provisioned' ? assets.secretDeliveryDigest : null;
      if (writeFirstRunMarker(markerPath, {
        manifestDigest: assets.manifestDigest,
        profile,
        dshVersion,
        secretDeliveryDigest,
        clientSecretScopeDigest: outcome.result.clientSecretScopeDigest,
      }) === null) {
        fail('FIRST_RUN_MARKER', 'the first-run record could not be written');
      }
      record(firstRunDone({ at: now(), outcome }));
      const timings = installerTimings(outcome?.result?.timings);
      log.info('first-run.done', {
        code: outcome?.code,
        status: outcome?.result?.status ?? 'UNKNOWN',
        ...(timings === undefined ? {} : { timings }),
      });
      if (assets.manifest.cli !== undefined) {
        if (outcome.result.cli?.status === 'deferred') context.firstRun.deferredCliRepair = true;
        else reportCliOutcome(outcome.result.cli);
      }
      context.firstRun.pendingNetworkZone = false;
      context.firstRun.selectedNetworkZone = null;
      return true;
    },

    confirmProfileStart(profileDir) {
      confirmProfileBackup(profileDir);
      if (typeof dshVersion !== 'string' || dshVersion === '') return;
      const marker = readFirstRunMarker(markerPath);
      if (marker === null || (typeof marker.dshVersion === 'string' && marker.dshVersion !== '')) return;
      try {
        writeFirstRunMarker(markerPath, { ...marker, dshVersion });
      } catch {
        // A legacy compatible marker can be backfilled on a subsequent startup.
      }
    },

    firstRunFailureAction(error, { profileDir, resetRetryCount }) {
      if (error?.code !== 'FIRST_RUN_FAILED') return 'retry-setup';
      const installerCode = installerVerdict(error?.details)?.code;
      if (installerCode === 'NETWORK_ZONE_UNDETERMINED') return 'select-network-zone';
      if (installerCode !== 'FOUNDATION_TRANSACTION_LOCKED') return 'retry-setup';
      if (resetRetryCount >= 2) return 'retry-setup';
      return inspectFoundationLock(profileDir).recoverable ? 'reset-setup' : 'retry-setup';
    },

    async resetProfile({ verifiedAssets, env, profileDir, now, isQuitting }) {
      const assets = await verifiedAssets.verify({ fresh: true });
      if (preflightDesktopDelivery !== undefined) {
        const installer = await loadInstaller(assets.installerPath);
        if (isQuitting()) return false;
        preflightDesktopDelivery(installer, assets.pluginDirectory);
      }
      await archiveProfileForRebuild({
        assets,
        env,
        profileDir,
        markerPath,
        clearRecoveryLock: true,
        now,
        canArchive: () => !isQuitting(),
      });
      return !isQuitting();
    },

    async discardRestoredDeliverySecret({ verified, profileDir, verifiedAssets, signal }) {
      return discardRestoredDeliverySecret({
        candidates: assetsCandidates,
        markerPath,
        profile,
        profileDir,
        credentialStoreUsesDefaults: verified?.credentialStoreUsesDefaults,
        scriptExec,
        signal,
        locateAssets: ({ candidates, deferCoremail }) => verifiedAssets.verify({ candidates, deferCoremail }),
      });
    },

    async reconcileConcurrency(_signal) {
      return { status: 'ok' };
    },

    spawnRuntime({ foundation = false } = {}) {
      return spawnProfile?.(foundation);
    },

    async probeHealth(timeoutMs) {
      if (typeof probeLocalService !== 'function') return true;
      return Boolean(await probeLocalService(timeoutMs));
    },

    async onIamRevoked(_reason) {
      // Handled by DSH Host in workspace-fusion mode.
    },

    async onUpdatePrepare() {
      if (typeof prepareDesktopRollback === 'function') {
        await prepareDesktopRollback();
      }
    },

    canRunCoremailTask() {
      return typeof preflightCoremail === 'function';
    },

    async runCoremailTask(directory, { signal, record }) {
      let failedStageRecord = coremailIntegrityRecord;
      try {
        if (signal.aborted) return;
        const verify = verifyCoremailPayload ?? defaultVerifyCoremailPayload;
        const integrity = await verify(directory, { signal });
        if (signal.aborted || integrity === null || integrity?.status === 'absent') return;
        record(coremailIntegrityRecord(integrity));
        if (integrity?.status !== 'passed') return;

        failedStageRecord = coremailRuntimeRecord;
        const runtime = await preflightCoremail({ signal });
        if (signal.aborted || runtime === null) return;
        record(coremailRuntimeRecord(runtime));
        if (profile !== 'heluo-desktop' || !isCoremailRuntimeReady(runtime) || typeof prepareCoremail !== 'function') return;

        failedStageRecord = coremailPreparationRecord;
        const preparation = await prepareCoremail(directory, { signal });
        if (!signal.aborted) record(coremailPreparationRecord(preparation));
      } catch {
        if (signal.aborted) return;
        try {
          record(failedStageRecord());
        } catch {
          // A diagnostic failure must also leave the task settled for shutdown.
        }
      }
    },
  };
}
