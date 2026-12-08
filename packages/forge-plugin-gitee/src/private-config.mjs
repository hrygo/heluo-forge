/**
 * 发布配置键声明（CORP-DSH-ENG-005 §4）。
 *
 * 这是 Gitee 插件发布配置键的唯一来源：制包器的键表与配置文件模板校验都从这张表派生。
 * 五个键都是连接参数，令牌不进出包：它在运行时取自用户的凭据库。
 *
 * 这组键不映射进发布工作流：员工包里的研发套件保持配置中性，企业底座没有 Gitee 行，
 * Gitee 主机配置在目标 profile 上。它们只供含 Gitee 行的历史组合包在发布机上出包时使用。
 * 这里只写名称、类型与说明，不写取值。
 */
// The same reason for the whole group: the keys travel together or not at all.
const NOT_IN_CI = '员工包里的研发套件保持配置中性，底座没有 Gitee 行；只供含 Gitee 行的历史组合包在发布机上出包时使用';

import { CONFIG_KEYS } from './runtime-config.mjs';

export const PRIVATE_CONFIG = Object.freeze({
  HELUO_GITEE_HOST: {
    field: 'host', sensitivity: 'private', kind: 'host', required: false, ci: false, reason: NOT_IN_CI,
    description: '企业 Gitee 主机名，可带端口；不写协议、路径或账号密码',
  },
  HELUO_GITEE_CLI_PATH: {
    field: 'cliPath', sensitivity: 'private', kind: 'path', required: false, ci: false, reason: NOT_IN_CI,
    description: 'Gitee CLI 可执行文件名或路径；不接受 URL 与 Windows 包装脚本',
  },
  HELUO_GITEE_TIMEOUT_MS: {
    field: 'timeoutMs', sensitivity: 'private', kind: 'integer', required: false, ci: false, reason: NOT_IN_CI,
    description: 'Gitee CLI 调用超时的毫秒数，1000 到 600000',
  },
  HELUO_GITEE_AUTH_ENV: {
    field: 'authEnv', sensitivity: 'private', kind: 'list', required: false, ci: false, reason: NOT_IN_CI,
    description: '允许读取的 Gitee 认证环境变量名，逗号分隔，最多 8 个',
  },
  HELUO_GITEE_PERSISTENT_TOKEN: {
    field: 'persistentToken', sensitivity: 'private', kind: 'enum', required: false, ci: false, reason: NOT_IN_CI,
    description: '检测到 CLI 配置目录里有持久令牌时的策略：warn 或 block',
  },
});

// A key that names a field the configuration does not accept would be written nowhere.
for (const [key, entry] of Object.entries(PRIVATE_CONFIG)) {
  if (!CONFIG_KEYS.includes(entry.field)) {
    throw new Error(`${key} declares a field the Gitee configuration does not accept: ${entry.field}`);
  }
}
