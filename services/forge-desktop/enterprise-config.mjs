/**
 * 企业配置的声明（CORP-DSH-ENG-005 §4，CORP-DSH-ARCH-009）。
 *
 * 这是发布配置键的唯一来源：制包器的键表、工作流的映射块、配置文件模板与清单报告都从
 * 这里派生，别处不再抄一份。这里只写名称、类型、落点与说明，不写取值；示例一律用占位值。
 *
 * 按命名空间组织，每个命名空间写明 `owner`（所属包；没有归属时为 `null`）和它的键：
 *
 * - `sensitivity`：`public` 为普通配置，`private` 为私有配置，`secret` 为密钥。
 * - `field`：取值写入的配置字段，支持点号；密钥用 `ref` 或 `refField` 指出凭据引用。
 * - `ci`、`channel`：是否映射进发布工作流，以及走 Secret 还是 Variable；`ci` 为 `false` 时写 `reason`。
 * - `job`：映射到工作流的哪个作业，缺省为员工包作业。
 * - `template`：配置文件模板里这个键的说明与占位取值；`active` 为 `true` 的键在模板里不带注释。
 * - `legacy`：仍按旧形态交付的键，不经已声明键的字段自检，清单报告单独列出；这里写出旧形态。
 *
 * 这是纯数据模块，不导入其他包的源码。取值是否被所属插件的配置接受，由出包脚本导入该
 * 插件的校验器核对（`scripts/lib/release-config.mjs`）。
 */
export const ENTERPRISE_CONFIG_SCHEMA = 'heluo-enterprise-config/1';

/** 密钥的取值必须是非空字符串，且不含空字节。 */
const nonEmptySecret = (value) => typeof value === 'string' && value.length > 0 && !value.includes('\0');

// Gitee 整组键共用一个不映射的原因：它们同进同退。
const GITEE_NOT_IN_CI = '员工包里的研发套件保持配置中性，底座没有 Gitee 行；只供含 Gitee 行的历史组合包在发布机上出包时使用';

export const ENTERPRISE_CONFIG = Object.freeze({
  iam: {
    owner: '@heluo/forge-core-iam',
    keys: {
      HELUO_IAM_AUTH_MODE: {
        field: 'authMode', sensitivity: 'private', kind: 'enum', required: true,
        description: '认证模式：confidential（企业目标部署）或 public（仅兼容无认证换票与刷新的部署）',
        template: { note: ['认证模式：confidential（企业目标部署必填）| public（仅兼容无认证换票/刷新的部署）'], example: 'confidential', active: true },
      },
      HELUO_IAM_CLIENT_AUTH_METHOD: {
        field: 'clientAuthMethod', sensitivity: 'private', kind: 'enum', required: false,
        description: '客户端认证方法，confidential 必填，须与 IAM 登记的 token_endpoint_auth_method 一致：client_secret_basic 或 client_secret_post；public 模式只允许 none 或省略',
        template: {
          note: [
            '客户端认证方法（confidential 必填，须与 IAM 登记的 token_endpoint_auth_method 一致）：',
            '可选值：client_secret_basic | client_secret_post（public 模式仅允许 none 或省略）',
          ],
          example: 'client_secret_basic', active: true,
        },
      },
      HELUO_IAM_CLIENT_SECRET_REF: {
        field: 'clientSecretRef', sensitivity: 'private', kind: 'text', required: false,
        description: '客户端密钥的凭据引用名，confidential 必填；它不是密钥，匹配 ^[a-z][a-z0-9-]*$，须与终端上预置的引用名一致',
        template: {
          note: [
            '客户端密钥引用（confidential 必填）：非秘密标识，匹配 ^[a-z][a-z0-9-]*$',
            '必须与终端管理员预置到本机加密存储时的引用名一致；public 模式禁止设置此项',
          ],
          example: 'corp-iam-client-secret', active: true,
        },
      },
      HELUO_IAM_CLIENT_SECRET: {
        refField: 'clientSecretRef', sensitivity: 'secret', kind: 'text', required: false, validate: nonEmptySecret,
        description: 'IAM 客户端密钥；不进补丁，随员工包以独立文件交付，安装时写入系统凭据库',
        template: {},
      },
      HELUO_IAM_CLIENT_SECRET_FILE: {
        refField: 'clientSecretRef', sensitivity: 'secret', kind: 'path', required: false, validate: nonEmptySecret,
        ci: false, reason: '它指向发布机上的另一个 0600 文件，CI 的 runner 上没有这个文件',
        description: '指向发布机上保存客户端密钥的另一个 0600 文件；与 HELUO_IAM_CLIENT_SECRET 只能设其中一个',
        template: {},
      },
      HELUO_IAM_CLIENT_ID: {
        field: 'clientId', sensitivity: 'private', kind: 'text', required: true,
        description: '在 IAM 管理台登记的应用 client_id',
        template: { note: ['在 IAM 管理台登记的应用 client_id（必填）'], example: 'dsh-desktop', active: true },
      },
      HELUO_IAM_DISCOVERY_URL: {
        field: 'discoveryUrl', sensitivity: 'private', kind: 'url', required: false,
        description: 'OIDC Discovery 文档地址（推荐）；设置后不得再设置 HELUO_IAM_ISSUER，issuer 由文档提供',
        template: {
          note: [
            '[方式 A - 推荐] OIDC Discovery 文档地址',
            '注意：启用本项时，禁止同时设置 HELUO_IAM_ISSUER（issuer 由 Discovery 文档自动提供）',
          ],
          example: 'https://iam.corp.example/.well-known/openid-configuration', active: true,
        },
      },
      HELUO_IAM_ISSUER: {
        field: 'issuer', sensitivity: 'private', kind: 'url', required: false,
        description: '受信任的 issuer；仅在不使用 Discovery 的显式端点模式下填写',
        template: { note: ['[方式 B - 显式端点] 仅在无法访问 Discovery 时启用；必须同时取消以下 4 项注释：'], example: 'https://iam.corp.example' },
      },
      HELUO_IAM_AUTHORIZATION_ENDPOINT: {
        field: 'authorizationEndpoint', sensitivity: 'private', kind: 'url', required: false,
        description: '授权端点；显式端点模式必填',
        template: { example: 'https://iam.corp.example/oauth2/authorize' },
      },
      HELUO_IAM_TOKEN_ENDPOINT: {
        field: 'tokenEndpoint', sensitivity: 'private', kind: 'url', required: false,
        description: '令牌端点；显式端点模式必填',
        template: { example: 'https://iam.corp.example/oauth2/token' },
      },
      HELUO_IAM_JWKS_URI: {
        field: 'jwksUri', sensitivity: 'private', kind: 'url', required: false,
        description: 'JWKS 地址；显式端点模式必填',
        template: { example: 'https://iam.corp.example/oauth2/jwks' },
      },
      HELUO_IAM_SCOPES: {
        field: 'scopes', sensitivity: 'private', kind: 'list', required: false,
        description: '授权范围，空格或逗号分隔，必须包含 openid',
        template: {
          note: [
            '授权范围（空格或逗号分隔，必须包含 openid）。',
            'IAM 6.0.3 换票直接返回 refresh_token 且不要求 offline_access，显式收敛为 openid profile',
          ],
          example: 'openid profile', active: true,
        },
      },
      HELUO_IAM_REVOCATION_ENDPOINT: {
        field: 'revocationEndpoint', sensitivity: 'private', kind: 'url', required: false,
        description: '访问令牌撤销端点，用于退出登录时注销远端会话',
        template: {
          note: ['访问令牌撤销端点（D1 GET 撤销方式，用于退出登录时注销远端会话；按实际需要填写）'],
          example: 'https://iam.corp.example/oauth2/revoke', active: true,
        },
      },
      HELUO_IAM_END_SESSION_ENDPOINT: {
        field: 'endSessionEndpoint', sensitivity: 'private', kind: 'url', required: false,
        description: 'RP 全局登出端点，可选',
        template: { note: ['RP 全局登出端点（可选，用于 logoutMode=rp 时生成全局登出地址）'], example: 'https://iam.corp.example/oauth2/logout' },
      },
      HELUO_IAM_USERINFO_ENDPOINT: {
        field: 'userInfoEndpoint', sensitivity: 'private', kind: 'url', required: false,
        description: 'UserInfo 端点，可选；Discovery 未返回或显式端点模式下需要工号与姓名时填写',
        template: { note: ['UserInfo 端点（可选；Discovery 未返回或显式端点模式下需要获取工号/姓名时填写）'], example: 'https://iam.corp.example/oauth2/userinfo' },
      },
      HELUO_IAM_PROFILE_FIELDS: {
        field: 'profileFields', sensitivity: 'private', kind: 'mapping', required: false,
        description: 'UserInfo 字段映射，格式为 键=claim，键只允许 workNo 与 name；未配置时不请求 UserInfo',
        template: {
          note: [
            'UserInfo 字段映射（可选，仅在 IAM 团队书面确认字段口径后取消注释填写）',
            '格式为 键=claim 逗号分隔，键仅允许 workNo / name，禁止重复键；未配置时不请求 UserInfo',
          ],
          example: 'workNo=work_no,name=pinyin',
        },
      },
      HELUO_IAM_CALLBACK_ADDRESS: {
        field: 'callbackAddress', sensitivity: 'private', kind: 'enum', required: false,
        description: '回环监听地址：auto、127.0.0.1 或 ::1',
        template: { note: ['回环监听地址：auto（优先 127.0.0.1，缺失时回退 ::1）| 127.0.0.1 | ::1（禁止 localhost）'], example: 'auto', active: true },
      },
      HELUO_IAM_CALLBACK_PORT: {
        field: 'callbackPort', sensitivity: 'private', kind: 'integer', required: false,
        description: '回环监听端口：0 为系统动态分配，或 1024 到 65535',
        template: { note: ['回环监听端口：0（系统动态分配，推荐配合前缀登记）| 1024-65535（仅精确匹配固定端口时使用）'], example: '0', active: true },
      },
      HELUO_IAM_REDIRECT_PATH: {
        field: 'redirectPath', sensitivity: 'private', kind: 'path', required: false,
        description: '回调路径，可选，默认 /iam/callback',
        template: { note: ['回调路径（可选，默认 /iam/callback；须以 / 开头，不能为 / 或 /api/forge-iam*）'], example: '/iam/callback', active: true },
      },
      HELUO_IAM_POST_LOGOUT_REDIRECT_URI: {
        field: 'postLogoutRedirectUri', sensitivity: 'private', kind: 'url', required: false,
        description: '登出后的回跳地址，可选',
        template: { note: ['登出后回跳地址（可选）'], example: 'http://127.0.0.1:18080/logout-done' },
      },
      HELUO_IAM_MANAGED_MODELS_BASE_URL: {
        field: 'managedModels.baseURL', sensitivity: 'private', kind: 'url', required: false,
        description: '企业模型网关的 Base URL，通常以 /v1 结尾',
        template: { note: ['企业模型网关 Base URL（通常以 /v1 结尾，默认仅允许 https://）'], example: 'https://gateway.corp.example/v1', active: true },
      },
      HELUO_IAM_DEFAULT_PROVIDER: {
        field: 'defaultProvider', sensitivity: 'private', kind: 'text', required: false,
        description: '默认模型路由的 Provider ID，配置网关时必填',
        template: { note: ['默认模型路由 Provider ID（配置网关时必填，匹配 ^[a-zA-Z0-9][a-zA-Z0-9._-]*$）'], example: 'enterprise', active: true },
      },
      HELUO_IAM_DEFAULT_MODEL: {
        field: 'defaultModel', sensitivity: 'private', kind: 'text', required: false,
        description: '默认模型 ID，可选',
        template: { note: ['默认模型 ID（可选）'], example: 'deepseek-chat', active: true },
      },
      HELUO_IAM_MODEL_STREAM_IDLE_TIMEOUT_MS: {
        field: 'modelStreamIdleTimeoutMs', sensitivity: 'private', kind: 'integer', required: false,
        description: '企业受管流的空闲超时毫秒数，缺省 630000',
        template: { note: ['企业受管流缺省为 630000，为网关 600 秒读超时留出 30 秒回执余量。'], example: '630000' },
      },
      HELUO_IAM_MODEL_STREAM_MAX_RETRIES: {
        field: 'modelStreamMaxRetries', sensitivity: 'private', kind: 'integer', required: false,
        description: '同一模型步骤内流中断的重试上限，缺省 5，0 表示不重试',
        template: { note: ['同一模型步骤内流中断的重试上限，缺省 5 次。0 关闭流中断重试。'], example: '5' },
      },
      HELUO_IAM_GATEWAY_CONSOLE_URL: {
        field: 'gatewayConsoleUrl', sensitivity: 'private', kind: 'url', required: false,
        description: '企业网关控制台地址，可选',
        template: { note: ['企业网关控制台地址（可选，供用户在客户端跳转查看/管理个人网关 Key）'], example: 'https://gateway.corp.example/console' },
      },
      HELUO_IAM_GATEWAY_RESOURCE: {
        field: 'gatewayResource', sensitivity: 'private', kind: 'text', required: false,
        description: 'RFC 8707 resource 参数，可选，须为非空字符串',
        template: { note: ['RFC 8707 resource 参数（可选，须非空）。', '注意：IAM 6.0.3 不支持 resource 参数，请保持注释留空'] },
      },
      HELUO_IAM_ALLOW_INSECURE_HTTP: {
        field: 'allowInsecureHttp', sensitivity: 'private', kind: 'boolean', required: false,
        description: '是否接受内网明文 HTTP；仅受控内网且接受明文传输风险时设为 true',
        template: {
          note: ['仅当确认处于受控内网且接受明文传输风险时设为 true（机密模式下会同时启用 allowInsecureClientAuthHttp）'],
          example: 'false', active: true,
        },
      },
    },
  },
  desktop: {
    owner: '@heluo/forge-desktop',
    keys: {
      HELUO_DESKTOP_UPDATE_URL: {
        field: 'feedUrl', sensitivity: 'private', kind: 'url', required: false,
        description: '桌面更新源地址，必须是 https；内网 http 需同时设 HELUO_DESKTOP_UPDATE_ALLOW_INSECURE_HTTP=true',
        template: { note: ['桌面更新源地址，必须是 https；内网 http 需同时把下一项设为 true'], example: 'https://update.corp.example/feed/' },
      },
      HELUO_DESKTOP_UPDATE_CHANNEL: {
        field: 'channel', sensitivity: 'private', kind: 'enum', required: false,
        description: '更新通道，缺省 stable',
        template: { note: ['更新通道，缺省 stable'], example: 'stable' },
      },
      HELUO_DESKTOP_UPDATE_PUBLIC_KEY: {
        field: 'publicKey', sensitivity: 'private', kind: 'text', required: false,
        description: '更新包签名的公钥，可选',
        template: { note: ['更新包签名的公钥，可选'] },
      },
      HELUO_DESKTOP_UPDATE_ALLOW_INSECURE_HTTP: {
        field: 'allowInsecureHttp', sensitivity: 'private', kind: 'boolean', required: false,
        description: '是否接受内网明文 http 更新源；与 IAM 的同名开关相互独立',
        template: {
          note: [
            '是否接受内网明文 http 更新源，缺省不接受。它与 IAM 的 HELUO_IAM_ALLOW_INSECURE_HTTP',
            '相互独立：安装包与 IAM 凭据是两条链路，分别确认',
          ],
          example: 'false',
        },
      },
      HELUO_IAM_DISPLAY_NAME: {
        field: 'iamDisplayName', sensitivity: 'private', kind: 'text', required: false,
        description: '登录页与工具栏上身份平台的名称，最长 40 个字符；不设则用内置名称',
        template: { note: ['登录页与工具栏上身份平台的名称，最长 40 个字符；不设则用内置名称'], example: '集团统一认证' },
      },
    },
  },
  network: {
    owner: null,
    keys: {
      HELUO_NETWORK_ZONE_DEV_DOP: {
        field: 'zones.dev.dop', sensitivity: 'private', kind: 'url', required: false,
        description: '开发测试网的 DOP 入口，只接受 http(s) origin；写入员工包的 network-zones.json，安装时各探测一次以判定所在网络',
        template: {
          note: [
            '开发测试网的 DOP 入口，只接受 http(s) origin。安装器在安装时把两个入口各探测一次，',
            '按应答的一方判定所在网络；两个入口须同时给出且不同，只给一个按配置错误拒绝',
          ],
          example: 'http://devops.corp.example',
        },
      },
      HELUO_NETWORK_ZONE_OFFICE_DOP: {
        field: 'zones.office.dop', sensitivity: 'private', kind: 'url', required: false,
        description: '办公网的 DOP 入口，只接受 http(s) origin；须与开发测试网入口同时给出且不同',
        template: { note: ['办公网的 DOP 入口，约束同上。两个键都不给时包内没有判定规则，安装器不做网络判定'], example: 'http://devopsbg.corp.example' },
      },
    },
  },
  gitee: {
    owner: '@heluo/forge-plugin-gitee',
    keys: {
      HELUO_GITEE_HOST: {
        field: 'host', sensitivity: 'private', kind: 'host', required: false, ci: false, reason: GITEE_NOT_IN_CI,
        description: '企业 Gitee 主机名，可带端口；不写协议、路径或账号密码',
        template: { note: ['企业 Gitee 主机名（可带端口，禁止包含 https:// 前缀、路径或账号密码）'], example: 'gitee.corp.example', active: true },
      },
      HELUO_GITEE_CLI_PATH: {
        field: 'cliPath', sensitivity: 'private', kind: 'path', required: false, ci: false, reason: GITEE_NOT_IN_CI,
        description: 'Gitee CLI 可执行文件名或路径；不接受 URL 与 Windows 包装脚本',
        template: { note: ['Gitee CLI 可执行文件名或绝对路径（可选，禁止 URL 或 .cmd/.bat/.ps1 包装脚本）'], example: 'gitee' },
      },
      HELUO_GITEE_TIMEOUT_MS: {
        field: 'timeoutMs', sensitivity: 'private', kind: 'integer', required: false, ci: false, reason: GITEE_NOT_IN_CI,
        description: 'Gitee CLI 调用超时的毫秒数，1000 到 600000',
        template: { note: ['Gitee CLI 调用超时毫秒数（可选，范围 1000-600000）'], example: '30000' },
      },
      HELUO_GITEE_AUTH_ENV: {
        field: 'authEnv', sensitivity: 'private', kind: 'list', required: false, ci: false, reason: GITEE_NOT_IN_CI,
        description: '允许读取的 Gitee 认证环境变量名，逗号分隔，最多 8 个',
        template: { note: ['允许读取的 Gitee 认证环境变量名（可选，逗号分隔，最多 8 个）'], example: 'GITEE_TOKEN,HELUO_GITEE_TOKEN' },
      },
      HELUO_GITEE_PERSISTENT_TOKEN: {
        field: 'persistentToken', sensitivity: 'private', kind: 'enum', required: false, ci: false, reason: GITEE_NOT_IN_CI,
        description: '检测到 CLI 配置目录里有持久令牌时的策略：warn 或 block',
        template: { note: ['检测到持久化明文令牌时的策略（可选）：warn | block'], example: 'warn' },
      },
    },
  },
  // 以下两个命名空间的键还保持旧的形态，带 `legacy` 标记：不经已声明键的字段自检，清单报告
  // 单独列出。键名仍然只在这里出现一次。
  xiaoyuan: {
    owner: '@heluo/forge-plugin-xiaoyuan',
    keys: {
      // 展平为 10 个标量键之前保留的形态（CORP-DSH-PLAN-041 步骤 5）：整段 JSON，内含令牌。
      HELUO_XIAOYUAN_DEV_CONFIG: { legacy: 'json', sensitivity: 'secret', job: 'desktop-windows', description: '小原 DEV 环境的连接信息与令牌（JSON）' },
      HELUO_XIAOYUAN_OA_CONFIG: { legacy: 'json', sensitivity: 'secret', job: 'desktop-windows', description: '小原 OA 环境的连接信息与令牌（JSON）' },
    },
  },
  nacos: {
    owner: '@heluo/forge-plugin-skills-manager',
    // 只供技能管理器独立包的制包读取，不映射进工作流；账号密码按 Nacos 技能契约已确认的
    // 要求预置在独立包里。不并入员工构建是 2026-12-10 的裁定。
    keys: {
      HELUO_NACOS_SERVER_URL: {
        field: 'serverUrl', legacy: 'standalone-package', sensitivity: 'private', ci: false,
        description: '技能管理器独立包的企业技能库服务根',
      },
      HELUO_NACOS_NAMESPACE_ID: {
        field: 'namespaceId', legacy: 'standalone-package', sensitivity: 'private', ci: false,
        description: '技能管理器独立包的技能库命名空间',
      },
      HELUO_NACOS_USERNAME: {
        field: 'username', legacy: 'standalone-package', sensitivity: 'private', ci: false,
        description: '技能管理器独立包读取技能库的专用只读账号',
      },
      HELUO_NACOS_PASSWORD: {
        field: 'password', legacy: 'standalone-package', sensitivity: 'secret', ci: false,
        description: '技能管理器独立包读取技能库的专用只读账号密码，预置在独立包内',
      },
      HELUO_NACOS_TIMEOUT_MS: {
        field: 'timeoutMs', legacy: 'standalone-package', sensitivity: 'private', ci: false,
        description: '技能管理器独立包访问技能库的超时毫秒数',
      },
    },
  },
  build: {
    owner: null,
    // 构建自身的输入在两个入口都经命令行参数给出。公开的走 Variable；内网地址与其他私有
    // 配置一样走 Secret（CORP-DSH-ENG-005 §3.3）。
    keys: {
      HELUO_PUBLIC_LICENSE: {
        sensitivity: 'public', kind: 'text', required: true, channel: 'variable',
        description: '公开制品声明的许可证标识',
      },
      HELUO_WITH_ENGINEERING: {
        sensitivity: 'public', kind: 'boolean', required: false, channel: 'variable',
        description: '员工包是否附带研发扩展包',
      },
      HELUO_COMPANION_NPM_REGISTRY: {
        sensitivity: 'private', kind: 'url', required: false, channel: 'secret',
        description: '研发套件伴随包的 npm 源，内网地址，构建机匿名只读取包；为空时产物不含可选的伴随包',
      },
    },
  },
});

/**
 * 配置文件模板的章节：标题与键的顺序。每个键的说明与占位取值取自上面的 `template`。
 * 这里必须是发布机配置文件接受的每一个键，且每个键只出现一次。
 *
 * `keys` 里的嵌套数组是一组：组内的键紧挨着排版，中间不留空行。`compact` 为 `true` 时
 * 整节连成一块：标题栏与章节说明之后也不留空行。
 */
export const ENTERPRISE_CONFIG_TEMPLATE = Object.freeze([
  {
    title: 'IAM 认证模式与客户端凭据（必填 / 企业目标部署）',
    keys: ['HELUO_IAM_AUTH_MODE', 'HELUO_IAM_CLIENT_AUTH_METHOD', 'HELUO_IAM_CLIENT_SECRET_REF', 'HELUO_IAM_CLIENT_ID'],
  },
  {
    title: 'IAM 端点发现（二选一：优先使用 Discovery URL）',
    keys: ['HELUO_IAM_DISCOVERY_URL', ['HELUO_IAM_ISSUER', 'HELUO_IAM_AUTHORIZATION_ENDPOINT', 'HELUO_IAM_TOKEN_ENDPOINT', 'HELUO_IAM_JWKS_URI']],
  },
  {
    title: '授权范围、撤销、登出与用户画像',
    keys: ['HELUO_IAM_SCOPES', 'HELUO_IAM_REVOCATION_ENDPOINT', 'HELUO_IAM_END_SESSION_ENDPOINT', 'HELUO_IAM_USERINFO_ENDPOINT', 'HELUO_IAM_PROFILE_FIELDS'],
  },
  {
    title: '本地回环回调配置',
    keys: ['HELUO_IAM_CALLBACK_ADDRESS', 'HELUO_IAM_CALLBACK_PORT', 'HELUO_IAM_REDIRECT_PATH', 'HELUO_IAM_POST_LOGOUT_REDIRECT_URI'],
  },
  {
    title: '企业模型网关配置',
    keys: [
      'HELUO_IAM_MANAGED_MODELS_BASE_URL', 'HELUO_IAM_DEFAULT_PROVIDER',
      ['HELUO_IAM_DEFAULT_MODEL', 'HELUO_IAM_MODEL_STREAM_IDLE_TIMEOUT_MS', 'HELUO_IAM_MODEL_STREAM_MAX_RETRIES'],
      'HELUO_IAM_GATEWAY_CONSOLE_URL', 'HELUO_IAM_GATEWAY_RESOURCE',
    ],
  },
  { title: '内网 HTTP 安全开关', keys: ['HELUO_IAM_ALLOW_INSECURE_HTTP'] },
  {
    title: '企业 Gitee 集成（可选，不需要时整段注释或删除）',
    keys: ['HELUO_GITEE_HOST', 'HELUO_GITEE_CLI_PATH', 'HELUO_GITEE_TIMEOUT_MS', 'HELUO_GITEE_AUTH_ENV', 'HELUO_GITEE_PERSISTENT_TOKEN'],
  },
  {
    title: '桌面更新与登录页名称（可选；写入员工包的侧车文件，不进任何插件补丁）',
    keys: ['HELUO_DESKTOP_UPDATE_URL', 'HELUO_DESKTOP_UPDATE_ALLOW_INSECURE_HTTP', 'HELUO_DESKTOP_UPDATE_CHANNEL', 'HELUO_DESKTOP_UPDATE_PUBLIC_KEY', 'HELUO_IAM_DISPLAY_NAME'],
  },
  {
    title: '网络区域入口（可选；写入员工包的侧车文件 network-zones.json，不进任何插件补丁）',
    keys: ['HELUO_NETWORK_ZONE_DEV_DOP', 'HELUO_NETWORK_ZONE_OFFICE_DOP'],
  },
  {
    title: '敏感密钥键（默认禁止！仅作说明，切勿写入真实密钥）',
    compact: true,
    note: [
      '以下两个键默认会被制包器以 BUNDLE_SECRET_EMBED_UNSUPPORTED 拒绝，密钥应由终端管理员',
      '独立预置到目标机加密存储；仅在显式传入 --embed-client-secret 交付时才会读取：',
    ],
    keys: [['HELUO_IAM_CLIENT_SECRET', 'HELUO_IAM_CLIENT_SECRET_FILE']],
  },
]);
