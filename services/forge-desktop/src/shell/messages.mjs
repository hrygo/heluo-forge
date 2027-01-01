/**
 * What the shell calls itself, and what it tells a user whose shell has
 * stopped. Text only: which failure is shown, and where, is decided elsewhere.
 */

/** The product's name: the window, the tray and every dialog are titled with it. */
export const TITLE = '小原 Work';

// Recovery guidance for the status page and fatal startup dialog.
const GUIDANCE = Object.freeze({
  ASSETS_NOT_FOUND: '缺少安装文件。请向管理员获取完整的小原 Work 安装包。',
  ASSETS_INVALID: '安装文件不完整或已被改动。请向管理员获取新的小原 Work 安装包。',
  ASSETS_ARCHIVE_INVALID: '没能保存安装文件。请把诊断信息发给管理员。',
  FIRST_RUN_FAILED: '首次准备没有完成。请重试，如果仍然失败，请联系管理员。',
  FIRST_RUN_FOUNDATION_UNVERIFIED: '无法确认安装文件齐全且版本匹配。请向管理员获取新的小原 Work 安装包。',
  FIRST_RUN_MARKER: '没能保存首次使用的设置。重试后如果仍然失败，请联系管理员。',
  BAD_ARGUMENT: '请用完整的小原 Work 安装包重新安装。',
  BIND_HOST_REJECTED: '启动设置有问题。请联系管理员。',
  SPAWN_FAILED: '请重新打开小原 Work。如果还是打不开，请联系管理员。',
  START_TIMEOUT: '启动时间太长。请重新打开小原 Work。',
  PORT_CONFLICT: '本机端口被其他程序占用。请关闭可能占用本机端口的程序（或重启电脑）后点「重试」；如果仍失败，请联系管理员。',
  EXITED_BEFORE_READY: '启动中断了。请重新打开小原 Work。',
  PROFILE_INCOMPATIBLE: '旧设置与当前版本不兼容。请重置桌面配置后重试。',
  EXITED: '请重新打开小原 Work。如果还是打不开，请联系管理员。',
  LAUNCH_URL_INVALID: '工作台地址有问题。请联系管理员。',
  LAUNCH_URL_REJECTED: '工作台地址有问题。请联系管理员。',
  WORKSPACE_HTTP_ERROR: '工作台页面暂时打不开。请重新打开小原 Work。',
  WORKSPACE_FOUNDATION_UNVERIFIED: '请联系管理员检查安装，修好后重新打开小原 Work。',
  STOPPED: '请重新打开小原 Work。',
  STOPPING: '小原 Work 还在退出。请稍后再打开。',
  RENDERER_CRASHED: '工作台页面意外中断。请点「重新加载工作台」；重新加载不会中断正在运行的任务。',
  RENDERER_OOM: '工作台页面因内存不足中断。请点「重新加载工作台」；如果反复出现，请关闭占用内存的程序后重试。',
  RENDERER_KILLED: '工作台页面已结束。请点「重新加载工作台」；重新加载不会中断正在运行的任务。',
  RENDERER_ABNORMAL_EXIT: '工作台页面意外结束。请点「重新加载工作台」；重新加载不会中断正在运行的任务。',
  RENDERER_LAUNCH_FAILED: '工作台页面无法启动。请重新打开小原 Work。',
  RENDERER_INTEGRITY_FAILURE: '工作台页面校验失败。请重新打开小原 Work；如果仍然失败，请联系管理员。',
  RENDERER_GONE: '工作台页面意外结束。请点「重新加载工作台」。',
  RENDERER_CRASH_LOOP: '工作台页面多次异常中断。请点「重新加载工作台」；如果仍然频繁发生，请把诊断信息发给管理员。',
  EMBEDDED_RUNTIME_MISSING: '请用完整的小原 Work 安装包重新安装。',
  HOST_VERSION_UNVERIFIED: '无法确认内置运行环境版本。请使用完整的小原 Work 安装包重新安装。',
  INSTALLER_CAPABILITY_MISSING: '安装文件与当前版本不匹配。请向管理员获取新的小原 Work 安装包。',
  IAM_SECRET_DELIVERY_NOT_WRITABLE: '请联系管理员检查安装文件的权限，处理后重试。',
  IAM_SECRET_DELIVERY_CHANGED: '请联系管理员核对安装文件，处理后重试。',
  IAM_CLI_REGISTRATION_BUSY: '命令行工具正在安装或修复。请稍后再试。',
  IAM_CLI_TARGET_CONFLICT: '本机命令行工具登记与其他安装或旧目录记录冲突。请清理冲突的 CLI 登记文件后重试，或联系管理员。',
  IAM_CLI_TARGET_INCOMPATIBLE: '命令行工具与当前版本不匹配。请在小原 Work 的托盘菜单选择「修复命令行工具」。',
  IAM_CLI_LAUNCHER_OUTDATED: '命令行启动器版本过旧，与当前小原 Work 版本不匹配。请在小原 Work 的托盘菜单选择「修复命令行工具」。',
  IAM_CLI_TARGET_OUTDATED: '桌面应用的命令行登记格式过旧，与当前启动器不匹配。请升级小原 Work 或在托盘菜单选择「修复命令行工具」。',
  IAM_CLI_PROTOCOL_MISMATCH: '命令行启动器与当前桌面应用入口协议不匹配。请在小原 Work 的托盘菜单选择「修复命令行工具」。',
  UPDATE_NOTICE_STATE_FAILED: '无法保存更新状态。请检查应用数据目录是否可写。',
  UPDATE_ROLLBACK_PREPARE_FAILED: '无法保留旧版回滚归档。请确认磁盘空间与目录权限后重试。',
  UPDATE_STOP_FAILED: '工作台暂未退出。请完成当前任务后重试。',
  OFFICE_ENGINE_SOURCE_MISSING: 'Office 引擎打包源目录缺失。请重新获取完整安装包。',
  OFFICE_ENGINE_ARCHIVE_INVALID: 'Office 引擎归档格式无效。请用完整的小原 Work 安装包重新安装。',
  OFFICE_ENGINE_ARCHIVE_CORRUPT: 'Office 引擎归档已损坏。请用完整的小原 Work 安装包重新安装。',
  OFFICE_ENGINE_ARCHIVE_TOO_LARGE: 'Office 引擎归档超出安全体积上限。请用完整的小原 Work 安装包重新安装。',
  OFFICE_ENGINE_DIGEST_MISMATCH: 'Office 引擎归档校验失败。请用完整的小原 Work 安装包重新安装。',
  OFFICE_ENGINE_MANIFEST_MISSING: '缺少 Office 引擎清单。请用完整的小原 Work 安装包重新安装。',
  OFFICE_ENGINE_MANIFEST_INVALID: 'Office 引擎清单无效。请用完整的小原 Work 安装包重新安装。',
  OFFICE_ENGINE_ARCHIVE_MISSING: '缺少 Office 引擎归档。请用完整的小原 Work 安装包重新安装。',
  OFFICE_ENGINE_INCOMPLETE: '首次解压的 Office 引擎不完整。请重试，若仍失败请重新安装应用。',
  OFFICE_ENGINE_DISK_FULL: '首次解压 Office 引擎时本地磁盘空间不足。请清理空间后重试。',
  OFFICE_ENGINE_LOCK_TIMEOUT: '正在等待其他进程完成 Office 引擎解压，超时未就绪。请稍后重试。',
  OFFICE_ENGINE_ACCESS_DENIED: '首次解压 Office 引擎被系统权限或安全软件拦截。请检查终端安全策略后重试。',
  OFFICE_ENGINE_EXTRACT_FAILED: '首次解压 Office 引擎失败。请重试，若仍失败请把诊断信息发给管理员。',
  UPGRADE_STATE_FAILED: '升级前未能完成本地工作区与定时任务状态备份，原有数据尚未迁移且未加载新版引擎。请检查磁盘可用空间与 ~/.dsh 目录读写权限后点「重试」；若仍失败，请把诊断信息发给管理员。',
  UPGRADE_STATE_UNREADABLE: '升级前未能读取或校验本地工作区与定时任务状态文件，原有数据尚未迁移。请检查 ~/.dsh/storages 目录及文件的读写权限和格式完整性后点「重试」。',
  UPGRADE_STATE_SNAPSHOT_NO_SPACE: '升级前备份本地状态时磁盘可用空间不足，原有数据尚未迁移。请释放至少数 MB 磁盘空间后点「重试」。',
  UPGRADE_STATE_SNAPSHOT_WRITE_FAILED: '升级前写入本地状态备份失败，原有数据尚未迁移。请确认 ~/.dsh/enterprise-archives 目录可写且未被安全软件拦截后点「重试」。',
  UPGRADE_STATE_INVALID_SNAPSHOT: '本地状态快照清单或文件摘要校验未通过，未修改当前状态文件。请核对快照目录完整性后重试。',
  UPGRADE_STATE_RESTORE_FAILED: '恢复本地状态快照时写入失败。请检查 ~/.dsh/storages 与旁路备份目录权限后重试。',
  UNKNOWN: '请重新打开小原 Work。如果还是打不开，请联系管理员。',
});

/** The guidance shown for a failure code; null when there is none. */
export function guidanceFor(code) {
  return GUIDANCE[code] ?? null;
}

/** Fixed text only. Unrelated failures keep their usual recovery guidance. */
export function workspaceConfigGuidance(reason) {
  switch (reason) {
    case 'profile_config_encoding':
      return { reason: '企业配置文件编码有误', remedy: '请将 .heluo-enterprise-config.json 保存为 UTF-8，再点「重试」。' };
    case 'profile_config_invalid':
      return { reason: '企业配置文件格式有误', remedy: '请检查 .heluo-enterprise-config.json 的 JSON 格式，保存为 UTF-8 后点「重试」。' };
    case 'profile_config_too_large':
      return { reason: '企业配置文件过大', remedy: '请让管理员将 .heluo-enterprise-config.json 缩减到 256 KiB 以内，再点「重试」。' };
    case 'iam_gateway_invalid':
      return { reason: '模型网关地址有误', remedy: '请检查企业配置中的 managedModels.baseURL，填写完整的 HTTP 或 HTTPS 地址，去掉账号、密码、查询参数和片段后点「重试」。' };
    default:
      return null;
  }
}

/** Fixed recovery guidance when pre-upgrade state snapshot gate stops before DSH loads. */
export function upgradeStateGuidance(reason) {
  switch (reason) {
    case 'upgrade_state_snapshot_no_space':
      return {
        reason: '升级前状态备份空间不足（数据尚未迁移）',
        remedy: '升级前未能备份本地工作区与定时任务状态，原有数据尚未迁移。请清理磁盘可用空间后点「重试」；若仍失败，请把诊断信息发给管理员。',
      };
    case 'upgrade_state_unreadable':
      return {
        reason: '升级前状态文件无法核验（数据尚未迁移）',
        remedy: '升级前发现本地状态文件不可读、为符号链接或格式异常，原有数据尚未迁移。请检查 ~/.dsh/storages 下的 workspace.json 与 schedule.json 权限及内容后点「重试」。',
      };
    case 'upgrade_state_snapshot_write_failed':
      return {
        reason: '升级前状态备份写入失败（数据尚未迁移）',
        remedy: '升级前无法写入状态备份目录，原有数据尚未迁移。请确认 ~/.dsh/enterprise-archives 目录可写且未被占用或拦截后点「重试」。',
      };
    default:
      return {
        reason: '升级前状态备份未完成（数据尚未迁移）',
        remedy: GUIDANCE.UPGRADE_STATE_FAILED,
      };
  }
}
