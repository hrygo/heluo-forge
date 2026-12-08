/**
 * 发布配置键声明（CORP-DSH-ENG-005 §4）。
 *
 * 这是 IAM 发布配置键的唯一来源：制包器的键表、工作流的允许名单与配置文件模板校验都从
 * 这张表派生，别处不再抄一份。这里只写名称、类型与说明，不写取值；示例一律用占位值。
 *
 * - `sensitivity`：`private` 为私有配置，`secret` 为密钥。
 * - `field`：取值写入的配置字段；密钥用 `refField` 指出凭据引用来自哪个字段。
 * - `ci`：是否映射进发布工作流，缺省为 `true`；为 `false` 时必须写 `reason`。
 */
import { CONFIG_FIELDS } from './config.mjs';

const nonEmptySecret = (value) => typeof value === 'string' && value.length > 0 && !value.includes('\0');

export const PRIVATE_CONFIG = Object.freeze({
  HELUO_IAM_AUTH_MODE: {
    field: 'authMode', sensitivity: 'private', kind: 'enum', required: true,
    description: '认证模式：confidential（企业目标部署）或 public（仅兼容无认证换票与刷新的部署）',
  },
  HELUO_IAM_CLIENT_AUTH_METHOD: {
    field: 'clientAuthMethod', sensitivity: 'private', kind: 'enum', required: false,
    description: '客户端认证方法，confidential 必填，须与 IAM 登记的 token_endpoint_auth_method 一致：client_secret_basic 或 client_secret_post；public 模式只允许 none 或省略',
  },
  HELUO_IAM_CLIENT_SECRET_REF: {
    field: 'clientSecretRef', sensitivity: 'private', kind: 'text', required: false,
    description: '客户端密钥的凭据引用名，confidential 必填；它不是密钥，匹配 ^[a-z][a-z0-9-]*$，须与终端上预置的引用名一致',
  },
  HELUO_IAM_CLIENT_SECRET: {
    refField: 'clientSecretRef', sensitivity: 'secret', kind: 'text', required: false, validate: nonEmptySecret,
    description: 'IAM 客户端密钥；不进补丁，随员工包以独立文件交付，安装时写入系统凭据库',
  },
  HELUO_IAM_CLIENT_SECRET_FILE: {
    refField: 'clientSecretRef', sensitivity: 'secret', kind: 'path', required: false, validate: nonEmptySecret,
    ci: false, reason: '它指向发布机上的另一个 0600 文件，CI 的 runner 上没有这个文件',
    description: '指向发布机上保存客户端密钥的另一个 0600 文件；与 HELUO_IAM_CLIENT_SECRET 只能设其中一个',
  },
  HELUO_IAM_CLIENT_ID: {
    field: 'clientId', sensitivity: 'private', kind: 'text', required: true,
    description: '在 IAM 管理台登记的应用 client_id',
  },
  HELUO_IAM_DISCOVERY_URL: {
    field: 'discoveryUrl', sensitivity: 'private', kind: 'url', required: false,
    description: 'OIDC Discovery 文档地址（推荐）；设置后不得再设置 HELUO_IAM_ISSUER，issuer 由文档提供',
  },
  HELUO_IAM_ISSUER: {
    field: 'issuer', sensitivity: 'private', kind: 'url', required: false,
    description: '受信任的 issuer；仅在不使用 Discovery 的显式端点模式下填写',
  },
  HELUO_IAM_AUTHORIZATION_ENDPOINT: {
    field: 'authorizationEndpoint', sensitivity: 'private', kind: 'url', required: false,
    description: '授权端点；显式端点模式必填',
  },
  HELUO_IAM_TOKEN_ENDPOINT: {
    field: 'tokenEndpoint', sensitivity: 'private', kind: 'url', required: false,
    description: '令牌端点；显式端点模式必填',
  },
  HELUO_IAM_JWKS_URI: {
    field: 'jwksUri', sensitivity: 'private', kind: 'url', required: false,
    description: 'JWKS 地址；显式端点模式必填',
  },
  HELUO_IAM_SCOPES: {
    field: 'scopes', sensitivity: 'private', kind: 'list', required: false,
    description: '授权范围，空格或逗号分隔，必须包含 openid',
  },
  HELUO_IAM_REVOCATION_ENDPOINT: {
    field: 'revocationEndpoint', sensitivity: 'private', kind: 'url', required: false,
    description: '访问令牌撤销端点，用于退出登录时注销远端会话',
  },
  HELUO_IAM_END_SESSION_ENDPOINT: {
    field: 'endSessionEndpoint', sensitivity: 'private', kind: 'url', required: false,
    description: 'RP 全局登出端点，可选',
  },
  HELUO_IAM_USERINFO_ENDPOINT: {
    field: 'userInfoEndpoint', sensitivity: 'private', kind: 'url', required: false,
    description: 'UserInfo 端点，可选；Discovery 未返回或显式端点模式下需要工号与姓名时填写',
  },
  HELUO_IAM_PROFILE_FIELDS: {
    field: 'profileFields', sensitivity: 'private', kind: 'mapping', required: false,
    description: 'UserInfo 字段映射，格式为 键=claim，键只允许 workNo 与 name；未配置时不请求 UserInfo',
  },
  HELUO_IAM_CALLBACK_ADDRESS: {
    field: 'callbackAddress', sensitivity: 'private', kind: 'enum', required: false,
    description: '回环监听地址：auto、127.0.0.1 或 ::1',
  },
  HELUO_IAM_CALLBACK_PORT: {
    field: 'callbackPort', sensitivity: 'private', kind: 'integer', required: false,
    description: '回环监听端口：0 为系统动态分配，或 1024 到 65535',
  },
  HELUO_IAM_REDIRECT_PATH: {
    field: 'redirectPath', sensitivity: 'private', kind: 'path', required: false,
    description: '回调路径，可选，默认 /iam/callback',
  },
  HELUO_IAM_POST_LOGOUT_REDIRECT_URI: {
    field: 'postLogoutRedirectUri', sensitivity: 'private', kind: 'url', required: false,
    description: '登出后的回跳地址，可选',
  },
  HELUO_IAM_MANAGED_MODELS_BASE_URL: {
    field: 'managedModels.baseURL', sensitivity: 'private', kind: 'url', required: false,
    description: '企业模型网关的 Base URL，通常以 /v1 结尾',
  },
  HELUO_IAM_DEFAULT_PROVIDER: {
    field: 'defaultProvider', sensitivity: 'private', kind: 'text', required: false,
    description: '默认模型路由的 Provider ID，配置网关时必填',
  },
  HELUO_IAM_DEFAULT_MODEL: {
    field: 'defaultModel', sensitivity: 'private', kind: 'text', required: false,
    description: '默认模型 ID，可选',
  },
  HELUO_IAM_MODEL_STREAM_IDLE_TIMEOUT_MS: {
    field: 'modelStreamIdleTimeoutMs', sensitivity: 'private', kind: 'integer', required: false,
    description: '企业受管流的空闲超时毫秒数，缺省 630000',
  },
  HELUO_IAM_MODEL_STREAM_MAX_RETRIES: {
    field: 'modelStreamMaxRetries', sensitivity: 'private', kind: 'integer', required: false,
    description: '同一模型步骤内流中断的重试上限，缺省 5，0 表示不重试',
  },
  HELUO_IAM_GATEWAY_CONSOLE_URL: {
    field: 'gatewayConsoleUrl', sensitivity: 'private', kind: 'url', required: false,
    description: '企业网关控制台地址，可选',
  },
  HELUO_IAM_GATEWAY_RESOURCE: {
    field: 'gatewayResource', sensitivity: 'private', kind: 'text', required: false,
    description: 'RFC 8707 resource 参数，可选，须为非空字符串',
  },
  HELUO_IAM_ALLOW_INSECURE_HTTP: {
    field: 'allowInsecureHttp', sensitivity: 'private', kind: 'boolean', required: false,
    description: '是否接受内网明文 HTTP；仅受控内网且接受明文传输风险时设为 true',
  },
});

// A key that names a field the configuration does not accept would be written nowhere.
// `allowInsecureHttp` is the one exception: it is a maker-side switch kept in the
// configuration snapshot and written into the patch as `allowInsecureClientAuthHttp`.
const MAKER_FIELDS = new Set(['allowInsecureHttp']);
for (const [key, entry] of Object.entries(PRIVATE_CONFIG)) {
  const root = entry.field?.split('.')[0];
  if (root !== undefined && !CONFIG_FIELDS.includes(root) && !MAKER_FIELDS.has(root)) {
    throw new Error(`${key} declares a field the IAM configuration does not accept: ${entry.field}`);
  }
}
