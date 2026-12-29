/**
 * Pure unit tests for the unified desktop command model (`desktop-commands.mjs`):
 * version formatting, cross-surface capability consistency, update state
 * transitions, recovery/CLI/log visibility, platform/tray fallback rules,
 * revision keys, and the versioned workbench settings contract script.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  COMMAND_IDS,
  WORKBENCH_SETTINGS_CONTRACT_GLOBAL,
  WORKBENCH_SETTINGS_CONTRACT_VERSION,
  formatAboutDetails,
  formatStatusSummary,
  formatTrayToolTip,
  formatVersionTag,
  normalizeVersion,
  resolveDesktopCommands,
  workbenchOpenSettingsScript,
} from '../src/desktop-commands.mjs';

function baseSnapshot(overrides = {}) {
  return {
    platform: 'darwin',
    title: '小原 Work',
    appVersion: '0.2.10',
    dshVersion: '0.3.0-rc.2',
    quitting: false,
    workspaceLoaded: true,
    onStatusPage: false,
    statusAction: null,
    firstRunInstallActive: false,
    pendingRetry: false,
    pendingProfileReset: false,
    pendingWorkspaceRetry: false,
    cliOutcome: null,
    cliRepairActive: false,
    updaterReachable: true,
    hasUpdater: true,
    updateForce: false,
    checkingUpdate: false,
    updateDownloading: false,
    updateOperation: false,
    retryingUpdate: false,
    updateModel: null,
    canShowUpdateNotice: true,
    canRetryUpdate: false,
    packageActionLabel: null,
    hasLogDirectory: true,
    trayAttached: true,
    ...overrides,
  };
}

test('version formatting is normalized consistently across About, status summary, and tooltip', () => {
  assert.equal(normalizeVersion('v0.2.10'), '0.2.10');
  assert.equal(normalizeVersion(' V0.2.10 '), '0.2.10');
  assert.equal(normalizeVersion(''), '');
  assert.equal(normalizeVersion(null), '');
  assert.equal(formatVersionTag('0.2.10'), 'v0.2.10');
  assert.equal(formatVersionTag('v0.2.10'), 'v0.2.10');
  assert.equal(formatVersionTag(''), '');

  assert.deepEqual(formatAboutDetails({ appVersion: 'v0.2.10', dshVersion: '0.3.0-rc.2' }), [
    '桌面端版本：v0.2.10',
    '运行时版本：v0.3.0-rc.2',
  ]);
  assert.deepEqual(formatAboutDetails({ appVersion: '', dshVersion: undefined }), []);

  assert.equal(formatStatusSummary(baseSnapshot({ appVersion: 'v0.2.10' })), '小原 Work v0.2.10');
  assert.equal(formatStatusSummary(baseSnapshot({ appVersion: undefined })), '小原 Work');
  assert.equal(formatStatusSummary(baseSnapshot({ quitting: true })), '小原 Work v0.2.10');
  assert.equal(formatStatusSummary(baseSnapshot({ workspaceLoaded: false, pendingRetry: true })), '小原 Work v0.2.10');
  assert.equal(formatStatusSummary(baseSnapshot({ workspaceLoaded: false, pendingWorkspaceRetry: true })), '小原 Work v0.2.10');
  assert.equal(formatStatusSummary(baseSnapshot({ workspaceLoaded: false })), '小原 Work v0.2.10');

  assert.equal(
    formatTrayToolTip(baseSnapshot({ updateModel: { phase: 'available', version: 'v0.2.11' } })),
    '小原 Work — 有可用更新 v0.2.11',
  );
  assert.equal(
    formatTrayToolTip(baseSnapshot({ updateModel: { phase: 'downloading', version: '0.2.11' } })),
    '小原 Work — 正在下载更新 v0.2.11',
  );
  assert.equal(
    formatTrayToolTip(baseSnapshot({ updateModel: { phase: 'download-error', version: '0.2.11' } })),
    '小原 Work — 更新未完成',
  );
});

test('app.settings shares one enabled predicate across appMenu and tray', () => {
  const loaded = resolveDesktopCommands(baseSnapshot());
  assert.equal(loaded.byId.get(COMMAND_IDS.APP_SETTINGS).enabled, true);
  assert.equal(loaded.surfaces.appMenu.find((c) => c.id === COMMAND_IDS.APP_SETTINGS).enabled, true);
  assert.equal(loaded.surfaces.tray.find((c) => c.id === COMMAND_IDS.APP_SETTINGS).enabled, true);

  for (const overrides of [
    { workspaceLoaded: false },
    { onStatusPage: true },
    { quitting: true },
  ]) {
    const disabled = resolveDesktopCommands(baseSnapshot(overrides));
    assert.equal(disabled.byId.get(COMMAND_IDS.APP_SETTINGS).enabled, false);
    assert.equal(disabled.surfaces.appMenu.find((c) => c.id === COMMAND_IDS.APP_SETTINGS).enabled, false);
    assert.equal(disabled.surfaces.tray.find((c) => c.id === COMMAND_IDS.APP_SETTINGS).enabled, false);
  }
});

test('update slot stays synchronized across appMenu and tray for notice, non-notice action, and check states', () => {
  // 1. Notice available
  const notice = resolveDesktopCommands(baseSnapshot({
    updateModel: { phase: 'ready', version: '0.3.0', primary: 'install' },
    canShowUpdateNotice: true,
  }));
  assert.equal(notice.surfaces.appMenu.some((c) => c.id === COMMAND_IDS.UPDATE_REVEAL_NOTICE), true);
  assert.equal(notice.surfaces.tray.some((c) => c.id === COMMAND_IDS.UPDATE_REVEAL_NOTICE), true);
  assert.equal(notice.byId.get(COMMAND_IDS.UPDATE_REVEAL_NOTICE).label, '查看可用更新…');
  assert.equal(notice.byId.get(COMMAND_IDS.UPDATE_REVEAL_NOTICE).trayLabel, '更新待安装 v0.3.0');

  // 2. Non-notice active update action (e.g. updatePage unavailable) surfaces on BOTH appMenu and tray
  const action = resolveDesktopCommands(baseSnapshot({
    updateModel: { phase: 'ready', version: '0.3.0', primary: 'install' },
    canShowUpdateNotice: false,
    packageActionLabel: '安装更新',
  }));
  assert.equal(action.surfaces.appMenu.find((c) => c.id === COMMAND_IDS.UPDATE_ACTION)?.label, '安装更新 0.3.0');
  assert.equal(action.surfaces.tray.find((c) => c.id === COMMAND_IDS.UPDATE_ACTION)?.trayLabel, '安装更新 0.3.0');
  assert.equal(action.byId.has(COMMAND_IDS.UPDATE_CHECK), false);

  // 3. Idle check update
  const idle = resolveDesktopCommands(baseSnapshot());
  assert.equal(idle.surfaces.appMenu.find((c) => c.id === COMMAND_IDS.UPDATE_CHECK)?.label, '检查更新…');
  assert.equal(idle.surfaces.tray.find((c) => c.id === COMMAND_IDS.UPDATE_CHECK)?.trayLabel, '检查更新');
  assert.equal(idle.byId.get(COMMAND_IDS.UPDATE_CHECK).enabled, true);

  // 4. Checking update disables check across surfaces
  const checking = resolveDesktopCommands(baseSnapshot({ checkingUpdate: true }));
  assert.equal(checking.byId.get(COMMAND_IDS.UPDATE_CHECK).enabled, false);
  assert.equal(checking.byId.get(COMMAND_IDS.UPDATE_CHECK).label, '正在检查更新…');
  assert.equal(checking.byId.get(COMMAND_IDS.UPDATE_CHECK).trayLabel, '正在检查更新…');
});

test('recovery, CLI repair, logs, and About propagate to fallbackHelp when tray is unavailable', () => {
  const withTray = resolveDesktopCommands(baseSnapshot({
    platform: 'win32',
    trayAttached: true,
    pendingProfileReset: true,
    pendingRetry: true,
    pendingWorkspaceRetry: true,
    cliOutcome: { status: 'path-manual' },
  }));
  assert.deepEqual(withTray.surfaces.fallbackHelp, []);

  const withoutTray = resolveDesktopCommands(baseSnapshot({
    platform: 'win32',
    trayAttached: false,
    pendingProfileReset: true,
    pendingRetry: true,
    pendingWorkspaceRetry: true,
    cliOutcome: { status: 'path-manual' },
  }));
  assert.deepEqual(
    withoutTray.surfaces.fallbackHelp.map((c) => c.id),
    [
      COMMAND_IDS.APP_ABOUT,
      COMMAND_IDS.RECOVERY_RESET_PROFILE,
      COMMAND_IDS.RECOVERY_RETRY_SETUP,
      COMMAND_IDS.RECOVERY_RETRY_WORKSPACE,
      COMMAND_IDS.CLI_REPAIR,
      COMMAND_IDS.LOGS_OPEN,
    ],
  );
  assert.equal(
    withoutTray.byId.get(COMMAND_IDS.CLI_REPAIR).meta.cliStatus,
    'path-manual',
  );
});

test('CLI repair labels cover every outcome and mark only abnormal states urgent', () => {
  const cases = [
    { status: 'registered', label: '修复命令行工具', urgent: false },
    { status: 'unavailable', label: '修复命令行（不可用）', urgent: true },
    { status: 'path-manual', label: '修复命令行（需手动）', urgent: true },
  ];

  for (const { status, label, urgent } of cases) {
    const resolved = resolveDesktopCommands(baseSnapshot({
      platform: 'win32',
      trayAttached: true,
      cliOutcome: { status },
    }));
    const repair = resolved.byId.get(COMMAND_IDS.CLI_REPAIR);
    assert.equal(repair.label, label, `${status} label`);
    assert.equal(repair.meta.cliStatus, status, `${status} status metadata`);
    assert.equal(repair.meta.urgent, urgent, `${status} urgency`);
    const updating = resolveDesktopCommands(baseSnapshot({ cliOutcome: { status }, updateOperation: true }));
    assert.equal(updating.byId.get(COMMAND_IDS.CLI_REPAIR).enabled, false);
  }
});

test('revision keys stay stable when surface inputs are unchanged and change on state transitions', () => {
  const a = resolveDesktopCommands(baseSnapshot());
  const b = resolveDesktopCommands(baseSnapshot());
  assert.deepEqual(a.revisions, b.revisions);

  const c = resolveDesktopCommands(baseSnapshot({ workspaceLoaded: false }));
  assert.notEqual(c.revisions.appMenu, a.revisions.appMenu);
  assert.notEqual(c.revisions.tray, a.revisions.tray);
  assert.equal(c.revisions.fallbackHelp, a.revisions.fallbackHelp);
});

test('workbenchOpenSettingsScript uses explicit versioned contract and zero DOM selectors', () => {
  const script = workbenchOpenSettingsScript();
  assert.equal(script.includes(WORKBENCH_SETTINGS_CONTRACT_GLOBAL), true);
  assert.equal(script.includes(`api.version !== ${WORKBENCH_SETTINGS_CONTRACT_VERSION}`), true);
  assert.equal(script.includes('querySelector'), false);
  assert.equal(script.includes('.click('), false);
});
