/**
 * Unified desktop command model: single source of truth for menu and tray
 * commands, version formatting, capability/enabled predicates, status summary,
 * tooltip, workbench settings contract, and per-surface revision keys.
 *
 * Pure module: no Electron import and no side effects. Platform adapters
 * (`application-menu.mjs`, `tray-controller.mjs`) project this model onto
 * native macOS menus, cross-platform trays, and no-tray fallback Help menus.
 */

export const WORKBENCH_SETTINGS_CONTRACT_VERSION = 1;
export const WORKBENCH_SETTINGS_CONTRACT_GLOBAL = '__heluoDesktopCommand';

export const COMMAND_IDS = Object.freeze({
  APP_ABOUT: 'app.about',
  APP_SETTINGS: 'app.settings',
  APP_QUIT: 'app.quit',
  WINDOW_REVEAL: 'window.reveal',
  LOGS_OPEN: 'logs.open',
  UPDATE_CHECK: 'update.check',
  UPDATE_REVEAL_NOTICE: 'update.reveal-notice',
  UPDATE_ACTION: 'update.action',
  RECOVERY_RESET_PROFILE: 'recovery.reset-profile',
  RECOVERY_RETRY_SETUP: 'recovery.retry-setup',
  RECOVERY_RETRY_WORKSPACE: 'recovery.retry-workspace',
  CLI_REPAIR: 'cli.repair',
  VIEW_ZOOM_RESET: 'view.zoom-reset',
  VIEW_ZOOM_IN: 'view.zoom-in',
  VIEW_ZOOM_OUT: 'view.zoom-out',
  NATIVE_OPEN_AT_LOGIN: 'native.open-at-login',
  NATIVE_GLOBAL_HOTKEY: 'native.global-hotkey',
});

const UPDATE_ACTION_LABELS = Object.freeze({
  download: '下载更新',
  'retry-install': '重试安装',
  'retry-open': '重试打开',
  exit: '退出小原 Work',
  'retry-download': '重试下载更新',
  'locate-package': '查看安装包',
});

/** Normalize a version string by trimming and stripping a leading `v`/`V`. */
export function normalizeVersion(raw) {
  if (typeof raw !== 'string') return '';
  return raw.trim().replace(/^v/iu, '');
}

/** Format a version tag as `v<version>`, or `''` when absent. */
export function formatVersionTag(raw) {
  const normalized = normalizeVersion(raw);
  return normalized === '' ? '' : `v${normalized}`;
}

/** Format the version detail lines shown in the About dialog. */
export function formatAboutDetails({ appVersion, dshVersion } = {}) {
  const lines = [];
  const desktop = formatVersionTag(appVersion);
  if (desktop !== '') lines.push(`桌面端版本：${desktop}`);
  const runtime = formatVersionTag(dshVersion);
  if (runtime !== '') lines.push(`运行时版本：${runtime}`);
  return lines;
}

/**
 * Explicit versioned contract invocation for opening settings inside the
 * trusted workbench page. Never queries or clicks arbitrary DOM selectors.
 */
export function workbenchOpenSettingsScript() {
  const key = JSON.stringify(WORKBENCH_SETTINGS_CONTRACT_GLOBAL);
  const version = WORKBENCH_SETTINGS_CONTRACT_VERSION;
  return [
    '(() => {',
    `  const api = window[${key}];`,
    `  if (!api || api.version !== ${version} || typeof api.openSettings !== 'function') {`,
    "    return { ok: false, code: 'SETTINGS_CONTRACT_UNAVAILABLE' };",
    '  }',
    '  const result = api.openSettings();',
    `  if (result && result.ok === true) return { ok: true, version: ${version} };`,
    "  return { ok: false, code: 'SETTINGS_OPEN_REJECTED' };",
    '})()',
  ].join('\n');
}

function isWorkspaceUnready(snapshot) {
  return Boolean(
    snapshot.pendingWorkspaceRetry
    || (snapshot.onStatusPage && snapshot.statusAction === 'reload-workspace'),
  );
}

/** Format the non-clickable status summary at the top of the tray menu. */
export function formatStatusSummary(snapshot) {
  const title = snapshot.title ?? '小原 Work';
  const versionTag = formatVersionTag(snapshot.appVersion);
  const versionSuffix = versionTag === '' ? '' : ` ${versionTag}`;
  const state = snapshot.quitting
    ? '正在退出'
    : snapshot.workspaceLoaded
      ? '运行中'
      : (snapshot.firstRunInstallActive || snapshot.pendingRetry || snapshot.pendingProfileReset)
        ? '初始化中'
        : isWorkspaceUnready(snapshot)
          ? '工作台未就绪'
          : '启动中';
  return `${title}${versionSuffix} · ${state}`;
}

/** Format the tray icon hover tooltip for the current state snapshot. */
export function formatTrayToolTip(snapshot) {
  const title = snapshot.title ?? '小原 Work';
  const model = snapshot.updateModel ?? null;
  const versionTag = formatVersionTag(model?.version);
  const versionSuffix = versionTag === '' ? '' : ` ${versionTag}`;
  switch (model?.phase) {
    case 'available':
    case 'ready': return `${title} — 有可用更新${versionSuffix}`;
    case 'downloading': return `${title} — 正在下载更新${versionSuffix}`;
    case 'opened':
    case 'installing':
    case 'pending': return `${title} — 等待安装更新${versionSuffix}`;
    case 'download-error':
    case 'apply-error':
    case 'open-error': return `${title} — 更新未完成`;
    default: break;
  }
  if (snapshot.pendingProfileReset || snapshot.pendingRetry) return `${title} — 需要处理配置`;
  if (isWorkspaceUnready(snapshot)) return `${title} — 工作台未就绪`;
  return title;
}

function trayUpdateNoticeLabel(model) {
  const versionTag = formatVersionTag(model?.version);
  const versionSuffix = versionTag === '' ? '' : ` ${versionTag}`;
  switch (model?.phase) {
    case 'available': return `发现新版本${versionSuffix}`;
    case 'downloading': return `正在下载更新${versionSuffix}…`;
    case 'ready':
    case 'opened': return `更新待安装${versionSuffix}`;
    case 'installing':
    case 'pending': return `等待安装${versionSuffix} 完成`;
    case 'download-error':
    case 'apply-error':
    case 'open-error': return '更新未完成，点击处理';
    default: return '检查更新';
  }
}

function cliRepairLabel(cliOutcome) {
  if (cliOutcome?.status === 'unavailable') return '修复命令行工具（暂不可用）';
  if (cliOutcome?.status === 'path-manual') return '修复命令行工具（需用完整命令）';
  return '修复命令行工具';
}

function serializeSurfaceCommands(list, labelKey = 'label') {
  return list.map((cmd) => [
    cmd.id,
    cmd[labelKey] ?? cmd.label,
    cmd.enabled,
    cmd.accelerator ?? null,
    cmd.checked ?? null,
    cmd.meta ?? null,
  ]);
}

/**
 * Resolve the unified desktop command descriptors and per-surface revision keys
 * from a pure shell state snapshot.
 */
export function resolveDesktopCommands(snapshot) {
  const title = snapshot.title ?? '小原 Work';
  const platform = snapshot.platform ?? 'linux';
  const quitting = Boolean(snapshot.quitting);
  const workspaceLoaded = Boolean(snapshot.workspaceLoaded);
  const onStatusPage = Boolean(snapshot.onStatusPage);
  const firstRunInstallActive = Boolean(snapshot.firstRunInstallActive);
  const pendingProfileReset = Boolean(snapshot.pendingProfileReset);
  const pendingRetry = Boolean(snapshot.pendingRetry);
  const pendingWorkspaceRetry = Boolean(snapshot.pendingWorkspaceRetry);
  const cliOutcome = snapshot.cliOutcome ?? null;
  const cliRepairActive = Boolean(snapshot.cliRepairActive);
  const updaterReachable = Boolean(snapshot.updaterReachable);
  const hasUpdater = Boolean(snapshot.hasUpdater);
  const updateForce = Boolean(snapshot.updateForce);
  const checkingUpdate = Boolean(snapshot.checkingUpdate);
  const updateDownloading = Boolean(snapshot.updateDownloading);
  const updateOperation = Boolean(snapshot.updateOperation);
  const retryingUpdate = Boolean(snapshot.retryingUpdate);
  const updateModel = snapshot.updateModel ?? null;
  const canShowUpdateNotice = Boolean(snapshot.canShowUpdateNotice);
  const canRetryUpdate = Boolean(snapshot.canRetryUpdate);
  const packageActionLabel = snapshot.packageActionLabel ?? null;
  const hasLogDirectory = Boolean(snapshot.hasLogDirectory);
  const trayAttached = Boolean(snapshot.trayAttached);
  const controlsAvailable = Boolean(snapshot.controlsAvailable);
  const openAtLogin = Boolean(snapshot.openAtLogin);
  const globalHotkeyEnabled = Boolean(snapshot.globalHotkeyEnabled);

  const aboutDetails = formatAboutDetails({
    appVersion: snapshot.appVersion,
    dshVersion: snapshot.dshVersion,
  });

  const hasActiveUpdate = updateModel !== null && updateModel.phase !== 'updated';
  const hasNotice = canShowUpdateNotice && hasActiveUpdate;

  const primaryAction = updateModel?.primary ?? null;
  const primaryLabel = primaryAction ? (UPDATE_ACTION_LABELS[primaryAction] ?? packageActionLabel) : null;
  const hasPrimaryUpdateAction = Boolean(
    !hasNotice
    && hasActiveUpdate
    && primaryAction
    && primaryAction !== 'none'
    && primaryLabel
    && (primaryAction !== 'retry-download' || canRetryUpdate),
  );

  const canCheckUpdate = Boolean(
    updaterReachable
    && hasUpdater
    && !updateForce
    && !checkingUpdate
    && !(updateDownloading && hasActiveUpdate)
    && !updateOperation
    && !retryingUpdate
    && !quitting,
  );
  const canOpenSettings = Boolean(workspaceLoaded && !onStatusPage && !quitting);

  /** @type {Array<{
   *   id: string,
   *   label: string,
   *   trayLabel?: string,
   *   enabled: boolean,
   *   visible: boolean,
   *   accelerator?: string,
   *   trayAccelerator?: string,
   *   surfaces: string[],
   *   group: string,
   *   meta?: object,
   * }>} */
  const commands = [];

  // 1. About (macOS app menu and no-tray fallback Help menu; omitted from tray)
  commands.push({
    id: COMMAND_IDS.APP_ABOUT,
    label: `关于 ${title}`,
    enabled: true,
    visible: true,
    surfaces: ['appMenu', 'fallbackHelp'],
    group: 'about',
    meta: { versionDetails: aboutDetails },
  });

  // 2. Settings
  commands.push({
    id: COMMAND_IDS.APP_SETTINGS,
    label: '设置…',
    enabled: canOpenSettings,
    visible: true,
    accelerator: 'CommandOrControl+,',
    surfaces: ['appMenu', 'tray'],
    group: 'settings',
  });

  // macOS View menu zoom commands share the workspace availability predicate.
  for (const [id, label, accelerator] of [
    [COMMAND_IDS.VIEW_ZOOM_RESET, '实际大小', 'CommandOrControl+0'],
    [COMMAND_IDS.VIEW_ZOOM_IN, '放大', 'CommandOrControl+='],
    [COMMAND_IDS.VIEW_ZOOM_OUT, '缩小', 'CommandOrControl+-'],
  ]) {
    commands.push({
      id,
      label,
      enabled: canOpenSettings,
      visible: true,
      accelerator,
      surfaces: ['appMenu'],
      group: 'view',
    });
  }

  // 3. Reveal window (invoked by tray icon click; omitted from tray context menu)
  commands.push({
    id: COMMAND_IDS.WINDOW_REVEAL,
    label: '显示窗口',
    enabled: !quitting || firstRunInstallActive,
    visible: true,
    surfaces: [],
    group: 'window',
  });

  // 4. Recovery & CLI repair
  if (pendingProfileReset) {
    commands.push({
      id: COMMAND_IDS.RECOVERY_RESET_PROFILE,
      label: '重置桌面配置并重试',
      enabled: !quitting,
      visible: true,
      surfaces: ['tray', 'fallbackHelp', 'appMenuHelp'],
      group: 'recovery',
    });
  }

  if (pendingRetry) {
    commands.push({
      id: COMMAND_IDS.RECOVERY_RETRY_SETUP,
      label: '重试企业配置',
      enabled: !quitting,
      visible: true,
      surfaces: ['tray', 'fallbackHelp', 'appMenuHelp'],
      group: 'recovery',
    });
  }

  if (pendingWorkspaceRetry) {
    commands.push({
      id: COMMAND_IDS.RECOVERY_RETRY_WORKSPACE,
      label: '重新启动工作台',
      enabled: !quitting,
      visible: true,
      surfaces: ['tray', 'fallbackHelp', 'appMenuHelp'],
      group: 'recovery',
    });
  }

  if (cliOutcome !== null) {
    const cliUrgent = cliOutcome?.status === 'unavailable' || cliOutcome?.status === 'path-manual';
    commands.push({
      id: COMMAND_IDS.CLI_REPAIR,
      label: cliRepairLabel(cliOutcome),
      enabled: !cliRepairActive && !firstRunInstallActive && !quitting,
      visible: true,
      surfaces: ['tray', 'fallbackHelp', 'appMenuHelp'],
      group: 'recovery',
      meta: { cliStatus: cliOutcome?.status ?? null, urgent: cliUrgent },
    });
  }

  // 5. Update command (single unified slot across appMenu and tray)
  if (hasNotice) {
    commands.push({
      id: COMMAND_IDS.UPDATE_REVEAL_NOTICE,
      label: '查看可用更新…',
      trayLabel: trayUpdateNoticeLabel(updateModel),
      enabled: !quitting,
      visible: true,
      trayAccelerator: 'CommandOrControl+Alt+U',
      surfaces: ['appMenu', 'tray'],
      group: 'update',
      meta: { phase: updateModel.phase, version: updateModel.version ?? null },
    });
  } else if (hasPrimaryUpdateAction) {
    const versionPart = normalizeVersion(updateModel?.version);
    const resolvedLabel = primaryAction === 'install'
      ? `${primaryLabel} ${versionPart}`.trim()
      : primaryLabel;
    commands.push({
      id: COMMAND_IDS.UPDATE_ACTION,
      label: resolvedLabel,
      trayLabel: resolvedLabel,
      enabled: !quitting,
      visible: true,
      surfaces: ['appMenu', 'tray'],
      group: 'update',
      meta: { version: updateModel?.version ?? null, primary: primaryAction },
    });
  } else {
    const showInTray = updaterReachable && hasUpdater && !updateForce;
    commands.push({
      id: COMMAND_IDS.UPDATE_CHECK,
      label: checkingUpdate ? '正在检查更新…' : '检查更新…',
      trayLabel: checkingUpdate ? '正在检查更新…' : '检查更新',
      enabled: canCheckUpdate,
      visible: true,
      surfaces: showInTray ? ['appMenu', 'tray'] : ['appMenu'],
      group: 'update',
    });
  }

  // 5b. Packaged desktop-native toggles.
  if (controlsAvailable) {
    commands.push({
      id: COMMAND_IDS.NATIVE_OPEN_AT_LOGIN,
      label: '开机自动启动',
      enabled: !quitting,
      visible: true,
      checked: openAtLogin,
      surfaces: ['tray'],
      group: 'native',
      meta: { type: 'checkbox', checked: openAtLogin },
    });
    commands.push({
      id: COMMAND_IDS.NATIVE_GLOBAL_HOTKEY,
      label: '全局快捷键唤起',
      enabled: !quitting,
      visible: true,
      checked: globalHotkeyEnabled,
      trayAccelerator: 'CommandOrControl+Shift+X',
      surfaces: ['tray'],
      group: 'native',
      meta: { type: 'checkbox', checked: globalHotkeyEnabled },
    });
  }

  // 6. Logs
  if (hasLogDirectory) {
    commands.push({
      id: COMMAND_IDS.LOGS_OPEN,
      label: '打开日志文件夹',
      enabled: true,
      visible: true,
      surfaces: ['tray', 'fallbackHelp', 'appMenuHelp'],
      group: 'logs',
    });
  }

  // 7. Quit
  commands.push({
    id: COMMAND_IDS.APP_QUIT,
    label: `退出 ${title}`,
    trayLabel: '退出',
    enabled: !quitting,
    visible: true,
    accelerator: 'CommandOrControl+Q',
    surfaces: ['appMenu', 'tray'],
    group: 'quit',
  });

  const byId = new Map(commands.map((cmd) => [cmd.id, cmd]));
  const forSurface = (surface) => commands.filter((cmd) => cmd.visible && cmd.surfaces.includes(surface));

  const statusSummary = formatStatusSummary(snapshot);
  const toolTip = formatTrayToolTip(snapshot);

  const trayCommands = forSurface('tray');
  const appMenuCommands = forSurface('appMenu');
  const appMenuHelpCommands = forSurface('appMenuHelp');
  const fallbackHelpCommands = trayAttached ? [] : forSurface('fallbackHelp');

  const revisions = {
    tray: JSON.stringify({
      statusSummary,
      toolTip,
      items: serializeSurfaceCommands(trayCommands, 'trayLabel'),
    }),
    appMenu: JSON.stringify({
      platform,
      title,
      app: serializeSurfaceCommands(appMenuCommands, 'label'),
      help: serializeSurfaceCommands(appMenuHelpCommands, 'label'),
    }),
    fallbackHelp: JSON.stringify({
      platform,
      trayAttached,
      items: serializeSurfaceCommands(fallbackHelpCommands, 'label'),
    }),
  };

  return {
    title,
    platform,
    aboutDetails,
    statusSummary,
    toolTip,
    commands,
    byId,
    surfaces: {
      tray: trayCommands,
      appMenu: appMenuCommands,
      appMenuHelp: appMenuHelpCommands,
      fallbackHelp: fallbackHelpCommands,
    },
    revisions,
  };
}
