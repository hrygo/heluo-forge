/**
 * 企业配置的声明（CORP-DSH-ENG-005 §4，CORP-DSH-ARCH-009）。
 *
 * 这是发布配置的唯一来源：键表、发布配置文档的段与路径、骨架、类型声明与清单报告都从这里派生，别处不再抄一份。
 * 这里只写名称、类型、落点与说明，不写取值。取值只有一个入口：GitHub `release-bundle` 环境的
 * Secret `HELUO_RELEASE_CONFIG`，它是一份 JSON 文档，分 `common` 与 `plugin` 两部分：通用的取值在
 * `common`，不属于任何插件；插件自己的取值在 `plugin`，一个插件一段。两部分里都是一个命名空间一段，
 * 段里按 `field` 或 `path` 的路径放取值，每个叶子是一个字符串。文档的形状与每个键的说明见
 * `docs/contracts/release-config.d.ts`，由 `node scripts/env-contract.mjs types` 从这里生成，给管理员和
 * 开发者看；管理员照同一命令 `report` 的清单，在 `template` 生成的骨架上填写。每个键的说明就是下面的
 * `description`，其中提到别的键时写它在文档里的路径。
 *
 * 按命名空间组织，每个命名空间写明 `owner`（所属包；没有归属时为 `null`）和它的键：
 *
 * - `under`：这个命名空间的段在文档的哪一部分，必填：通用的写 `common`，属于插件的写 `plugin`。
 * - `section`：这个命名空间在文档里的段名，可省略，默认同命名空间名。
 * - `description`：这个命名空间的段是什么，一句话，可省略；类型声明把它写在段上。
 * - `sensitivity`：`public` 为普通配置，`private` 为私有配置，`secret` 为密钥。
 * - `field`：取值写入的配置字段，支持点号。不是密钥的键必填，出包自己的输入除外；密钥不占字段。
 * - `path`：这个键在文档的段里的路径，可省略，默认同 `field`。密钥必须写：密钥只能放在所属分组的
 *   `secrets` 里——属于某个网络的放在那个网络里，如 `dev.secrets.pulsarToken`；属于插件整体的放在段里
 *   的 `secrets` 下，如 `secrets.clientSecret`。引用名由此推出，不在这里写：路径去掉 `secrets` 就是它在
 *   密钥清单里的名字，`<命名空间>_<名字>` 就是它写入凭据库的引用名。只有插件自己的配置用一个字段给出
 *   引用名时例外，那时用 `refField` 指出那个字段，引用名取它的取值。
 * - `ci`：是否接受它从发布配置文档给出；为 `false` 时写 `reason`。
 * - `description`：这个键的含义与填写约束，必填；`report` 原样输出，没有它管理员无从录入。
 * - `legacy`：仍按旧形态交付的键，不经已声明键的字段自检，清单报告单独列出；这里写出旧形态。
 *
 * 这是纯数据模块，不导入其他包的源码。取值是否被所属插件的配置接受，由出包脚本导入该
 * 插件的校验器核对（`scripts/lib/release-config.mjs`）。
 */
export const ENTERPRISE_CONFIG_SCHEMA = 'heluo-enterprise-config/1';

/** 密钥的取值必须是非空字符串，且不含空字节。 */
const nonEmptySecret = (value) => typeof value === 'string' && value.length > 0 && !value.includes('\0');

// Gitee 整组键共用一个不从文档给出的原因：它们同进同退。
const GITEE_NOT_IN_CI = '员工包里的研发套件保持配置中性，底座没有 Gitee 行；只供含 Gitee 行的历史组合包经独立制包器出包时使用';

/**
 * 企业底座之外随员工包交付的扩展，以及实现它的包。研发套件、小原、技能管理与专家都在这里，
 * 彼此只有一类：桌面扩展。是否启用、适用哪个网络是企业的取值，不在这里：它经文档 `build` 段的
 * `desktopExtensions` 与各扩展的 `extensionZones` 给出。
 *
 * `zoneKey: false` 的扩展不按网络限区，没有区域键：研发套件在两个网络都装，小原按网络区域
 * 选环境，而不是只在一个网络里装。
 */
const DESKTOP_EXTENSIONS = Object.freeze([
  Object.freeze({ role: 'engineering', package: '@heluo/forge-engineering-bundle', zoneKey: false }),
  Object.freeze({ role: 'xiaoyuan', package: '@heluo/forge-plugin-xiaoyuan', zoneKey: false }),
  Object.freeze({ role: 'skills-manager', package: '@heluo/forge-plugin-skills-manager', zoneKey: true }),
  Object.freeze({ role: 'experts', package: '@heluo/forge-plugin-experts', zoneKey: true }),
]);
const ZONED_EXTENSIONS = DESKTOP_EXTENSIONS.filter(({ zoneKey }) => zoneKey);
const EXTENSION_ROLES = DESKTOP_EXTENSIONS.map(({ role }) => role).join('、');

/** 扩展的区域键：`skills-manager` 对应 `HELUO_DESKTOP_EXTENSION_SKILLS_MANAGER_ZONES`。 */
export const desktopExtensionZonesKey = (role) => `HELUO_DESKTOP_EXTENSION_${role.replaceAll('-', '_').toUpperCase()}_ZONES`;

export const ENTERPRISE_CONFIG = Object.freeze({
  iam: {
    owner: '@heluo/forge-core-iam',
    under: 'plugin',
    description: '企业底座 IAM：员工身份认证与模型网关',
    keys: {
      HELUO_IAM_AUTH_MODE: {
        field: 'authMode', sensitivity: 'private', kind: 'enum', required: true,
        description: '认证模式：confidential（企业目标部署必填）或 public（仅兼容无认证换票与刷新的部署）',
      },
      HELUO_IAM_CLIENT_AUTH_METHOD: {
        field: 'clientAuthMethod', sensitivity: 'private', kind: 'enum', required: false,
        description: '客户端认证方法，confidential 必填，须与 IAM 登记的 token_endpoint_auth_method 一致：client_secret_basic 或 client_secret_post；public 模式只允许 none 或省略',
      },
      HELUO_IAM_CLIENT_SECRET_REF: {
        field: 'clientSecretRef', sensitivity: 'private', kind: 'text', required: false,
        description: '客户端密钥的凭据引用名，confidential 必填；它不是密钥，匹配 ^[a-z][a-z0-9-]*$，须与终端管理员预置到本机加密存储时的引用名一致；public 模式禁止设置',
      },
      HELUO_IAM_CLIENT_SECRET: {
        path: 'secrets.clientSecret', refField: 'clientSecretRef', sensitivity: 'secret', kind: 'text', required: false, validate: nonEmptySecret,
        description: 'IAM 客户端密钥；不进包内配置文件，随员工包以加密文件交付，安装时按 plugin.iam.clientSecretRef 给出的引用名写入系统凭据库',
      },
      HELUO_IAM_CLIENT_SECRET_FILE: {
        path: 'secrets.clientSecretFile', refField: 'clientSecretRef', sensitivity: 'secret', kind: 'path', required: false, validate: nonEmptySecret,
        ci: false, reason: '统一构建在 CI 上只读发布配置文档，密钥经 plugin.iam.secrets.clientSecret 给出；这个键读的是本机上的另一个文件，只供独立制包器使用',
        description: '与 plugin.iam.secrets.clientSecret 是同一个密钥，取值是保存它的另一个 0600 文件的路径，两者只能设其中一个',
      },
      HELUO_IAM_CLIENT_ID: {
        field: 'clientId', sensitivity: 'private', kind: 'text', required: true,
        description: '在 IAM 管理台登记的应用 client_id',
      },
      HELUO_IAM_DISCOVERY_URL: {
        field: 'discoveryUrl', sensitivity: 'private', kind: 'url', required: false,
        description: 'OIDC Discovery 文档地址（推荐）；设置后不得再设置 plugin.iam.issuer，issuer 由文档提供',
      },
      HELUO_IAM_ISSUER: {
        field: 'issuer', sensitivity: 'private', kind: 'url', required: false,
        description: '受信任的 issuer；仅在无法访问 Discovery 的显式端点模式下填写，此时四个显式端点键必填',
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
        description: '授权范围，空格或逗号分隔，必须包含 openid；IAM 6.0.3 下填 openid profile',
      },
      HELUO_IAM_REVOCATION_ENDPOINT: {
        field: 'revocationEndpoint', sensitivity: 'private', kind: 'url', required: false,
        description: '访问令牌撤销端点，用于退出登录时以 GET 方式注销远端会话',
      },
      HELUO_IAM_END_SESSION_ENDPOINT: {
        field: 'endSessionEndpoint', sensitivity: 'private', kind: 'url', required: false,
        description: 'RP 全局登出端点，可选，用于 logoutMode=rp 时生成全局登出地址',
      },
      HELUO_IAM_USERINFO_ENDPOINT: {
        field: 'userInfoEndpoint', sensitivity: 'private', kind: 'url', required: false,
        description: 'UserInfo 端点，可选；Discovery 未返回或显式端点模式下需要工号与姓名时填写',
      },
      HELUO_IAM_PROFILE_FIELDS: {
        field: 'profileFields', sensitivity: 'private', kind: 'mapping', required: false,
        description: 'UserInfo 字段映射，格式为 键=claim 逗号分隔，键只允许 workNo 与 name 且不得重复，如 workNo=work_no,name=pinyin；未配置时不请求 UserInfo',
      },
      HELUO_IAM_CALLBACK_ADDRESS: {
        field: 'callbackAddress', sensitivity: 'private', kind: 'enum', required: false,
        description: '回环监听地址：auto（优先 127.0.0.1，缺失时回退 ::1）、127.0.0.1 或 ::1，不接受 localhost',
      },
      HELUO_IAM_CALLBACK_PORT: {
        field: 'callbackPort', sensitivity: 'private', kind: 'integer', required: false,
        description: '回环监听端口：0 为系统动态分配（推荐），或 1024 到 65535 的固定端口',
      },
      HELUO_IAM_REDIRECT_PATH: {
        field: 'redirectPath', sensitivity: 'private', kind: 'path', required: false,
        description: '回调路径，可选，默认 /iam/callback；须以 / 开头，不能为 / 或 /api/forge-iam*',
      },
      HELUO_IAM_POST_LOGOUT_REDIRECT_URI: {
        field: 'postLogoutRedirectUri', sensitivity: 'private', kind: 'url', required: false,
        description: '登出后的回跳地址，可选',
      },
      HELUO_IAM_MANAGED_MODELS_BASE_URL: {
        field: 'managedModels.baseURL', sensitivity: 'private', kind: 'url', required: false,
        description: '企业模型网关的 Base URL，通常以 /v1 结尾，默认仅允许 https',
      },
      HELUO_IAM_DEFAULT_PROVIDER: {
        field: 'defaultProvider', sensitivity: 'private', kind: 'text', required: false,
        description: '默认模型路由的 Provider ID，配置网关时必填，匹配 ^[a-zA-Z0-9][a-zA-Z0-9._-]*$',
      },
      HELUO_IAM_DEFAULT_MODEL: {
        field: 'defaultModel', sensitivity: 'private', kind: 'text', required: false,
        description: '默认模型 ID，可选',
      },
      HELUO_IAM_MODEL_STREAM_IDLE_TIMEOUT_MS: {
        field: 'modelStreamIdleTimeoutMs', sensitivity: 'private', kind: 'integer', required: false,
        description: '企业受管流的空闲超时毫秒数，缺省 630000，为网关 600 秒读超时留出 30 秒回执余量',
      },
      HELUO_IAM_MODEL_STREAM_MAX_RETRIES: {
        field: 'modelStreamMaxRetries', sensitivity: 'private', kind: 'integer', required: false,
        description: '同一模型步骤内流中断的重试上限，缺省 5，0 表示不重试',
      },
      HELUO_IAM_GATEWAY_CONSOLE_URL: {
        field: 'gatewayConsoleUrl', sensitivity: 'private', kind: 'url', required: false,
        description: '企业网关控制台地址，可选，供用户在客户端跳转查看或管理个人网关 Key',
      },
      HELUO_IAM_GATEWAY_RESOURCE: {
        field: 'gatewayResource', sensitivity: 'private', kind: 'text', required: false,
        description: 'RFC 8707 resource 参数，可选，须为非空字符串；IAM 6.0.3 不支持，保持不设',
      },
      HELUO_IAM_ALLOW_INSECURE_HTTP: {
        field: 'allowInsecureHttp', sensitivity: 'private', kind: 'boolean', required: false,
        description: '是否接受内网明文 HTTP；仅受控内网且接受明文传输风险时设为 true，机密模式下会同时启用 allowInsecureClientAuthHttp',
      },
    },
  },
  desktop: {
    owner: '@heluo/forge-desktop',
    under: 'common',
    description: '桌面壳的设置：更新源，以及登录页与工具栏上身份平台的名称',
    keys: {
      HELUO_DESKTOP_UPDATE_URL: {
        field: 'feedUrl', sensitivity: 'private', kind: 'url', required: false,
        description: '桌面更新源地址，必须是 https；内网 http 需同时设 common.desktop.allowInsecureHttp=true',
      },
      HELUO_DESKTOP_UPDATE_CHANNEL: {
        field: 'channel', sensitivity: 'private', kind: 'enum', required: false,
        description: '更新通道，缺省 stable，匹配 ^[a-z0-9][a-z0-9-]*$',
      },
      HELUO_DESKTOP_UPDATE_PUBLIC_KEY: {
        field: 'publicKey', sensitivity: 'private', kind: 'text', required: false,
        description: '更新包签名的 Ed25519 公钥，SPKI PEM；文档里写成一行，去掉换行，可省去 BEGIN 与 END 两行，出包时还原为标准 PEM；可选',
      },
      HELUO_DESKTOP_UPDATE_ALLOW_INSECURE_HTTP: {
        field: 'allowInsecureHttp', sensitivity: 'private', kind: 'boolean', required: false,
        description: '是否接受内网明文 http 更新源，缺省不接受；与 IAM 的同名开关相互独立，分别确认',
      },
      HELUO_IAM_DISPLAY_NAME: {
        field: 'iamDisplayName', sensitivity: 'private', kind: 'text', required: false,
        description: '登录页与工具栏上身份平台的名称，最长 40 个字符；不设则用内置名称',
      },
    },
  },
  network: {
    owner: null,
    under: 'common',
    description: '网络判定入口：安装器按应答的一方判定终端所在的网络',
    // 文档里在 common.networkZones，段里直接是两个网络的入口；它们落在统一配置文件的 install.networkZones。
    section: 'networkZones',
    keys: {
      HELUO_NETWORK_ZONE_DEV_DOP: {
        field: 'networkZones.dev', path: 'dev', sensitivity: 'private', kind: 'url', required: false,
        description: '开发测试网的 DOP 入口，只接受 http(s) origin；安装器在安装时把两个入口各探测一次，按应答的一方判定所在网络',
      },
      HELUO_NETWORK_ZONE_OFFICE_DOP: {
        field: 'networkZones.office', path: 'office', sensitivity: 'private', kind: 'url', required: false,
        description: '办公网的 DOP 入口，约束同上；两个入口须同时给出且不同，都不给时包内没有判定规则，安装器不做网络判定',
      },
    },
  },
  gitee: {
    owner: '@heluo/forge-plugin-gitee',
    under: 'plugin',
    keys: {
      HELUO_GITEE_HOST: {
        field: 'host', sensitivity: 'private', kind: 'host', required: false, ci: false, reason: GITEE_NOT_IN_CI,
        description: '企业 Gitee 主机名，可带端口；不写协议、路径或账号密码',
      },
      HELUO_GITEE_CLI_PATH: {
        field: 'cliPath', sensitivity: 'private', kind: 'path', required: false, ci: false, reason: GITEE_NOT_IN_CI,
        description: 'Gitee CLI 可执行文件名或路径；不接受 URL 与 Windows 包装脚本',
      },
      HELUO_GITEE_TIMEOUT_MS: {
        field: 'timeoutMs', sensitivity: 'private', kind: 'integer', required: false, ci: false, reason: GITEE_NOT_IN_CI,
        description: 'Gitee CLI 调用超时的毫秒数，1000 到 600000',
      },
      HELUO_GITEE_AUTH_ENV: {
        field: 'authEnv', sensitivity: 'private', kind: 'list', required: false, ci: false, reason: GITEE_NOT_IN_CI,
        description: '允许读取的 Gitee 认证环境变量名，逗号分隔，最多 8 个',
      },
      HELUO_GITEE_PERSISTENT_TOKEN: {
        field: 'persistentToken', sensitivity: 'private', kind: 'enum', required: false, ci: false, reason: GITEE_NOT_IN_CI,
        description: '检测到 CLI 配置目录里有持久令牌时的策略：warn 或 block',
      },
    },
  },
  // 小原随包的条件只有一个：文档 build 段的 desktopExtensions 列了它。列了，九个键（两个令牌在内）就必须
  // 齐全（CORP-DSH-ARCH-010 §9.2）；没列，一个键都不能设。两个环境都随包交付，用哪个由安装器判定的
  // 网络区域决定（CORP-DSH-ARCH-008 §4.3），这里没有默认环境。令牌只能随包交付：没有管理员预置。
  // 这一段原样进统一配置文件的 xiaoyuan 命名空间，只去掉各分组里的 `secrets`：每个令牌放在它所属网络
  // 的 `secrets` 里，引用名由路径推出（xiaoyuan_dev_pulsar_token、xiaoyuan_office_pulsar_token）。段里其余的
  // 名字就是插件配置里的名字，两个环境按网络叫 dev 与 office。
  xiaoyuan: {
    owner: '@heluo/forge-plugin-xiaoyuan',
    under: 'plugin',
    description: '小原：企业即时通信里的办公助手，开发测试网与办公网各一套连接',
    keys: {
      HELUO_XIAOYUAN_DEV_API_BASE_URL: {
        field: 'dev.apiBaseUrl', sensitivity: 'private', kind: 'url', required: false,
        description: '小原 DEV 环境（开发测试网）的绑定服务地址，http 或 https，可带网关前缀，不含账号、查询串或片段',
      },
      HELUO_XIAOYUAN_DEV_BROKER_URL: {
        field: 'dev.brokerUrl', sensitivity: 'private', kind: 'text', required: false,
        description: '小原 DEV 环境的 Pulsar Broker 地址，pulsar:// 或 pulsar+ssl://，多个地址用逗号分隔，如 pulsar://broker.corp.example:6650',
      },
      HELUO_XIAOYUAN_DEV_PULSAR_NAMESPACE: {
        field: 'dev.pulsarNamespace', sensitivity: 'private', kind: 'text', required: false,
        description: '小原 DEV 环境的 Pulsar 命名空间；回包租户固定为 aim，填命名空间或 aim/命名空间',
      },
      HELUO_XIAOYUAN_DEV_PULSAR_TOKEN: {
        path: 'dev.secrets.pulsarToken', sensitivity: 'secret', kind: 'text', required: false,
        validate: nonEmptySecret,
        description: '小原 DEV 环境的 Pulsar 令牌；不进统一配置文件，随员工包以加密文件交付，安装时按引用 xiaoyuan_dev_pulsar_token 写入凭据库；common.build.desktopExtensions 列有 xiaoyuan 时必填',
      },
      HELUO_XIAOYUAN_OFFICE_API_BASE_URL: {
        field: 'office.apiBaseUrl', sensitivity: 'private', kind: 'url', required: false,
        description: '小原办公网（OA 环境）的绑定服务地址，约束同 DEV',
      },
      HELUO_XIAOYUAN_OFFICE_BROKER_URL: {
        field: 'office.brokerUrl', sensitivity: 'private', kind: 'text', required: false,
        description: '小原办公网的 Pulsar Broker 地址，约束同 DEV',
      },
      HELUO_XIAOYUAN_OFFICE_PULSAR_NAMESPACE: {
        field: 'office.pulsarNamespace', sensitivity: 'private', kind: 'text', required: false,
        description: '小原办公网的 Pulsar 命名空间，约束同 DEV',
      },
      HELUO_XIAOYUAN_OFFICE_PULSAR_TOKEN: {
        path: 'office.secrets.pulsarToken', sensitivity: 'secret', kind: 'text', required: false,
        validate: nonEmptySecret,
        description: '小原办公网的 Pulsar 令牌；不进统一配置文件，随员工包以加密文件交付，安装时按引用 xiaoyuan_office_pulsar_token 写入凭据库；common.build.desktopExtensions 列有 xiaoyuan 时必填',
      },
      HELUO_XIAOYUAN_BOT_NAME: {
        field: 'botName', sensitivity: 'private', kind: 'text', required: false,
        description: '此实例机器人的显示名，最长 256 个字符；common.build.desktopExtensions 列有 xiaoyuan 时必填',
      },
    },
  },
  // 这个命名空间的键还保持旧的形态，带 `legacy` 标记：不经已声明键的字段自检，清单报告单独
  // 列出。键名仍然只在这里出现一次。
  nacos: {
    owner: '@heluo/forge-plugin-skills-manager',
    under: 'plugin',
    // 只供技能管理器独立包的制包读取，不进发布配置文档；账号密码按 Nacos 技能契约已确认的
    // 要求预置在独立包里。不并入员工构建。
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
    under: 'common',
    description: '统一构建自身的输入：决定出什么包，不进任何文件',
    // 构建自身的输入：它们决定出什么包，不进任何文件，所以没有 `field`，在文档里的路径由 `path` 写明。
    // CI 从发布配置文档读取，本地演练经环境或 KEY=VALUE 文件给出同一组键。扩展登记表也在这里：
    // `desktopExtensions` 只列出角色，登记表说出每个角色是哪个包。
    extensions: DESKTOP_EXTENSIONS,
    keys: {
      HELUO_PUBLIC_LICENSE: {
        path: 'publicLicense', sensitivity: 'public', kind: 'text', required: true,
        description: '公开制品声明的许可证标识',
      },
      HELUO_DESKTOP_EXTENSIONS: {
        path: 'desktopExtensions', sensitivity: 'private', kind: 'list', required: false,
        description: `随员工包交付的扩展，逗号分隔的角色列表，可填的角色以 report 末尾的登记表为准：${EXTENSION_ROLES}；不填时员工包只带企业底座。列了 engineering 时研发套件随包；列了 xiaoyuan 时它的九个键必须齐全`,
      },
      ...Object.fromEntries(ZONED_EXTENSIONS.map(({ role }) => [desktopExtensionZonesKey(role), {
        path: `extensionZones.${role}`, sensitivity: 'private', kind: 'list', required: false,
        description: `${role} 只适用的网络：dev、office 或两者，逗号分隔，不填即双网通用；只在 common.build.desktopExtensions 列有 ${role} 时有效`,
      }])),
      HELUO_COMPANION_NPM_REGISTRY: {
        path: 'companionNpmRegistry', sensitivity: 'private', kind: 'url', required: false,
        description: '研发套件伴随包的 npm 源，内网地址，构建机匿名只读取包；为空时产物不含可选的伴随包。只在 common.build.desktopExtensions 列有 engineering 时有效',
      },
    },
  },
});
