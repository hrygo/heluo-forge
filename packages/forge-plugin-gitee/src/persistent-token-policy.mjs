/**
 * 落盘凭据（CLI 配置目录里的令牌文件）的处置策略常量。
 *
 * 单独收拢为零依赖纯常量模块，供 `runtime-config.mjs`（原样 re-export）与 `gitee-adapter.mjs`
 * 共用，避免无 `node_modules` 的浅克隆 FinOps 门禁加载 `./resident-context` 时经由
 * `runtime-config.mjs` 传递解析 `@heluo/forge-enterprise-bundle`。
 */

/**
 * - `warn`（默认）：检测到只告警，照常执行——企业环境常由 CLI 自己管理凭据，
 *   落盘凭据自检只是诊断信息；
 * - `block`：检测到即拒绝（合规场景），`GITEE_PERSISTENT_TOKEN` 仍是固定 reason。
 */
export const PERSISTENT_TOKEN_POLICIES = Object.freeze(['warn', 'block']);
export const DEFAULT_PERSISTENT_TOKEN_POLICY = 'warn';

/** block 策略唯一的用户可见拦截文案：适配器预检与 CLI 拒绝共用，避免两处漂移。 */
export const PERSISTENT_TOKEN_BLOCK_MESSAGE = '检测到 CLI 配置目录存在持久令牌：当前策略为 block，已停止执行；请删除该明文令牌，然后在终端运行 gh auth login 存入系统凭据库';
