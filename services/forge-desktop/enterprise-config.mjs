/**
 * 企业配置的声明（CORP-DSH-ENG-005 §4，CORP-DSH-ARCH-009）。
 *
 * 这是发布配置的唯一来源：键表、发布配置文档的段与路径、骨架、JSON Schema 与清单报告都从这里派生，别处不再抄一份。
 * 这里只写名称、类型、落点与说明，不写取值。取值只有一个入口：GitHub `release-bundle` 环境的
 * Secret `HELUO_RELEASE_CONFIG`，它是一份 JSON 文档，分 `common` 与 `plugin` 两部分：通用的取值在
 * `common`，不属于任何插件；插件自己的取值在 `plugin`，一个插件一段。两部分里都是一个命名空间一段，
 * 段里每个键在它的路径上，每个叶子是一个字符串。文档的形状与每个键的说明见
 * `docs/contracts/release-config.schema.json`，由 `node scripts/env-contract.mjs schema` 从这里生成的 JSON Schema：
 * 管理员在文档里写 `$schema` 指向它，编辑器即补全键名并标出不合形状的写法；管理员照同一命令 `report` 的清单，
 * 在 `template` 生成的骨架上填写。每个键的说明就是下面的 `description`，其中提到别的键时写它在文档里的路径。
 *
 * 唯一的例外是哪些扩展随员工包交付、哪些安装后不启用、各自适用哪个网络：它不是密钥，也不是内网地址，说明的是这个 tag 出什么包，
 * 取值在仓库的构建配置文件 `deploy/build.json`，随代码一起评审。它在 `build` 命名空间里照常声明，带 `ci: false`。
 *
 * 按命名空间组织，每个命名空间写明 `owner`（所属包；没有归属时为 `null`）和它的键。键没有别的名字：
 * `keys` 的属性名就是它在文档的段里的路径，支持点号，如 `dev.apiBaseUrl`、`secrets.clientSecret`；前面
 * 加上部分与段名，就是它在文档里的完整路径，如 `plugin.xiaoyuan.dev.apiBaseUrl`。声明、键记录、读取方、
 * 报错与清单报告都只认这个路径，没有环境变量名。
 *
 * - `under`：这个命名空间的段在文档的哪一部分，必填：通用的写 `common`，属于插件的写 `plugin`。
 * - `section`：这个命名空间在文档里的段名，可省略，默认同命名空间名。
 * - `description`：这个命名空间的段是什么，一句话，可省略；JSON Schema 把它写在段上。
 * - `sensitivity`：`public` 为普通配置，`private` 为私有配置，`secret` 为密钥。
 * - `field`：取值写入的配置字段，只在它不是键自己的路径时写，如网络区域的入口落在统一配置文件的
 *   `install.networkZones` 下。不写时取值落在同名的配置字段上，所以段里的名字就是插件配置里的名字。
 *   密钥不占字段；出包自己的输入没有字段。
 * - 密钥的路径含一层 `secrets`：密钥只能放在所属分组的 `secrets` 里——属于某个网络的放在那个网络里，
 *   如 `dev.secrets.pulsarToken`；属于插件整体的放在段里的 `secrets` 下，如 `secrets.clientSecret`。
 *   引用名由此推出，不在这里写：路径去掉 `secrets` 就是它在密钥清单里的名字，`<命名空间>_<名字>` 就是
 *   它写入凭据库的引用名。只有插件自己的配置用一个字段给出引用名时例外，那时用 `refField` 指出那个
 *   字段，引用名取它的取值。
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

// 扩展列表与区域键共用一个不从文档给出的原因：它们一起从仓库的构建配置文件读取。
const EXTENSIONS_FROM_REPOSITORY = '哪些扩展随包与各自适用的网络由仓库的构建配置文件 deploy/build.json 给出，随代码评审，不从发布配置文档给出';

/**
 * 企业底座之外随员工包交付的扩展，以及实现它的包。研发套件、小原、技能管理、DOP 工作台、专家与右键菜单都在这里，
 * 彼此只有一类：桌面扩展。哪些随包、各自适用哪个网络不在这里：它由仓库的构建配置文件 `deploy/build.json`
 * 的 `build` 段给出，列表与区域键用插件的目录名称呼一个插件（`packages/` 下的目录，写完整包名也认）。
 *
 * `role` 是它在员工包里的短名：清单的行与包内目录 `<role>-plugin/` 用它，终端上的桌面壳按它认包。写构建
 * 配置文件的人用不到它。
 *
 * `zoneKey: true` 的扩展可以限定网络，声明为它多出一个区域键；这个键不写，它就在两个网络都装。
 * `zoneKey: false` 的扩展不按网络限区，没有区域键：研发套件与 DOP 工作台在两个网络都装。小原限定了网络就只在
 * 那些网络装，必填的键也只算那些网络；不限定时两个网络的连接都随包交付，它运行时按网络区域选环境。
 */
const DESKTOP_EXTENSIONS = Object.freeze([
  Object.freeze({ role: 'engineering', package: '@heluo/forge-engineering-bundle', zoneKey: false }),
  Object.freeze({ role: 'xiaoyuan', package: '@heluo/forge-plugin-xiaoyuan', zoneKey: true }),
  Object.freeze({ role: 'skills-manager', package: '@heluo/forge-plugin-skills-manager', zoneKey: true }),
  Object.freeze({ role: 'experts', package: '@heluo/forge-plugin-experts', zoneKey: true }),
  Object.freeze({ role: 'devops-workbench', package: '@heluo/forge-plugin-devops-workbench', zoneKey: false }),
  Object.freeze({ role: 'egm', package: '@heluo/forge-plugin-egm', zoneKey: false }),
  Object.freeze({ role: 'ppt-report', package: '@heluo/forge-plugin-ppt-report', zoneKey: false }),
  Object.freeze({ role: 'desktop-actions', package: '@heluo/forge-plugin-desktop-actions', zoneKey: false }),
  Object.freeze({ role: 'docs', package: '@heluo/forge-plugin-wps', zoneKey: true }),
  Object.freeze({ role: 'mail', package: '@heluo/forge-plugin-mail', zoneKey: false }),
]);
const ZONED_EXTENSIONS = DESKTOP_EXTENSIONS.filter(({ zoneKey }) => zoneKey);

/**
 * 插件的目录名：`packages/` 下的目录，即包名去掉作用域，如 `@heluo/forge-plugin-xiaoyuan` 是
 * `forge-plugin-xiaoyuan`。构建配置文件的列表与区域键用它。
 */
export const extensionDirectoryOf = (packageName) => packageName.replace(/^@[^/]+\//u, '');
const EXTENSION_DIRECTORIES = DESKTOP_EXTENSIONS.map(({ package: packageName }) => extensionDirectoryOf(packageName)).join('、');

/** 扩展的区域键在 `build` 段里的路径：`forge-plugin-skills-manager` 对应 `extensionZones.forge-plugin-skills-manager`。 */
export const extensionZonesPath = (directory) => `extensionZones.${directory}`;

export const ENTERPRISE_CONFIG = Object.freeze({
  iam: {
    owner: '@heluo/forge-core-iam',
    under: 'plugin',
    description: '企业底座 IAM：员工身份认证与模型网关',
    keys: {
      authMode: {
        sensitivity: 'private', kind: 'enum', required: true,
        description: '认证模式：confidential（企业目标部署必填）或 public（仅兼容无认证换票与刷新的部署）',
      },
      clientAuthMethod: {
        sensitivity: 'private', kind: 'enum', required: false,
        description: '客户端认证方法，confidential 必填，须与 IAM 登记的 token_endpoint_auth_method 一致：client_secret_basic 或 client_secret_post；public 模式只允许 none 或省略',
      },
      clientSecretRef: {
        sensitivity: 'private', kind: 'text', required: false,
        description: '客户端密钥的凭据引用名，confidential 必填；它不是密钥，匹配 ^[a-z][a-z0-9-]*$，须与终端管理员预置到本机加密存储时的引用名一致；public 模式禁止设置',
      },
      'secrets.clientSecret': {
        refField: 'clientSecretRef', sensitivity: 'secret', kind: 'text', required: false, validate: nonEmptySecret,
        description: 'IAM 客户端密钥；不进包内配置文件，随员工包以加密文件交付，安装时按 plugin.iam.clientSecretRef 给出的引用名写入系统凭据库',
      },
      clientId: {
        sensitivity: 'private', kind: 'text', required: true,
        description: '在 IAM 管理台登记的应用 client_id',
      },
      discoveryUrl: {
        sensitivity: 'private', kind: 'url', required: false,
        description: 'OIDC Discovery 文档地址（推荐）；设置后不得再设置 plugin.iam.issuer，issuer 由文档提供',
      },
      issuer: {
        sensitivity: 'private', kind: 'url', required: false,
        description: '受信任的 issuer；仅在无法访问 Discovery 的显式端点模式下填写，此时四个显式端点键必填',
      },
      authorizationEndpoint: {
        sensitivity: 'private', kind: 'url', required: false,
        description: '授权端点；显式端点模式必填',
      },
      tokenEndpoint: {
        sensitivity: 'private', kind: 'url', required: false,
        description: '令牌端点；显式端点模式必填',
      },
      jwksUri: {
        sensitivity: 'private', kind: 'url', required: false,
        description: 'JWKS 地址；显式端点模式必填',
      },
      scopes: {
        sensitivity: 'private', kind: 'list', required: false,
        description: '授权范围，空格或逗号分隔，必须包含 openid；IAM 6.0.3 下填 openid profile',
      },
      revocationEndpoint: {
        sensitivity: 'private', kind: 'url', required: false,
        description: '访问令牌撤销端点，用于退出登录时以 GET 方式注销远端会话',
      },
      endSessionEndpoint: {
        sensitivity: 'private', kind: 'url', required: false,
        description: 'RP 全局登出端点，可选，用于 logoutMode=rp 时生成全局登出地址',
      },
      userInfoEndpoint: {
        sensitivity: 'private', kind: 'url', required: false,
        description: 'UserInfo 端点，可选。需要员工资料且 Discovery 未返回端点或采用显式端点模式时填写',
      },
      profileFields: {
        sensitivity: 'private', kind: 'mapping', required: false,
        description: 'UserInfo 字段映射。键可选 workNo、name、email、oaAccount、department、departmentPath，不得重复。多个映射用英文逗号分隔，如 workNo=employeeNumber,name=displayName,department=orgName,departmentPath=orgPath。未配置时不请求 UserInfo',
      },
      callbackAddress: {
        sensitivity: 'private', kind: 'enum', required: false,
        description: '回环监听地址：auto（优先 127.0.0.1，缺失时回退 ::1）、127.0.0.1 或 ::1，不接受 localhost',
      },
      callbackPort: {
        sensitivity: 'private', kind: 'integer', required: false,
        description: '回环监听端口：0 为系统动态分配（推荐），或 1024 到 65535 的固定端口',
      },
      redirectPath: {
        sensitivity: 'private', kind: 'path', required: false,
        description: '回调路径，可选，默认 /iam/callback；须以 / 开头，不能为 / 或 /api/forge-iam*',
      },
      postLogoutRedirectUri: {
        sensitivity: 'private', kind: 'url', required: false,
        description: '登出后的回跳地址，可选',
      },
      'managedModels.baseURL': {
        sensitivity: 'private', kind: 'url', required: false,
        description: '两网共用的模型网关 Base URL，通常以 /v1 结尾，默认仅允许 https；按网络配置时留空',
      },
      'dev.managedModels.baseURL': {
        sensitivity: 'private', kind: 'url', required: false,
        description: '开发测试网模型网关 Base URL，默认仅允许 https；分网时须配置 common.networkZones、plugin.iam.defaultProvider 及两网各自的网关和控制台地址',
      },
      'dev.gatewayConsoleUrl': {
        sensitivity: 'private', kind: 'url', required: false,
        description: '开发测试网申请个人 Key 的控制台地址，分网时必填；与 plugin.iam.dev.managedModels.baseURL 一起选用',
      },
      'office.managedModels.baseURL': {
        sensitivity: 'private', kind: 'url', required: false,
        description: '办公网模型网关 Base URL，默认仅允许 https；分网时须配置 common.networkZones、plugin.iam.defaultProvider 及两网各自的网关和控制台地址',
      },
      'office.gatewayConsoleUrl': {
        sensitivity: 'private', kind: 'url', required: false,
        description: '办公网申请个人 Key 的控制台地址，分网时必填；与 plugin.iam.office.managedModels.baseURL 一起选用',
      },
      defaultProvider: {
        sensitivity: 'private', kind: 'text', required: false,
        description: '默认模型路由的 Provider ID，配置网关时必填，匹配 ^[a-zA-Z0-9][a-zA-Z0-9._-]*$',
      },
      defaultModel: {
        sensitivity: 'private', kind: 'text', required: false,
        description: '默认模型 ID，可选',
      },
      modelStreamIdleTimeoutMs: {
        sensitivity: 'private', kind: 'integer', required: false,
        description: '企业受管流的空闲超时毫秒数，缺省 630000，为网关 600 秒读超时留出 30 秒回执余量',
      },
      modelStreamMaxRetries: {
        sensitivity: 'private', kind: 'integer', required: false,
        description: '同一模型步骤内流中断的重试上限，缺省 5，0 表示不重试',
      },
      maxContextWindow: {
        sensitivity: 'private', kind: 'integer', required: false,
        description: '企业模型上下文窗口的系统强制上限（Token 数），缺省 256000（256K）；任何用户设置及历史配置恢复均不得超过此上限',
      },
      gatewayConsoleUrl: {
        sensitivity: 'private', kind: 'url', required: false,
        description: '两网共用的网关控制台地址，可选，供用户在客户端跳转查看或管理个人网关 Key；按网络配置时留空',
      },
      gatewayCredentialGuideUrl: {
        sensitivity: 'private', kind: 'url', required: false,
        description: '创建个人网关凭证的操作教程地址，可选，供用户在客户端查看获取 Key 的指引',
      },
      gatewayClaimUrl: {
        sensitivity: 'private', kind: 'url', required: false,
        description: '两网共用的自动换票服务地址（根地址或完整接口地址，默认拼接 /v1/keys/claim），可选，默认仅允许 https；内网明文 http 需设 plugin.iam.allowInsecureHttp=true；按网络配置时留空',
      },
      'dev.gatewayClaimUrl': {
        sensitivity: 'private', kind: 'url', required: false,
        description: '开发测试网自动换票服务地址，可选，默认仅允许 https；与 plugin.iam.dev.managedModels.baseURL 一起选用',
      },
      'office.gatewayClaimUrl': {
        sensitivity: 'private', kind: 'url', required: false,
        description: '办公网自动换票服务地址，可选，默认仅允许 https；与 plugin.iam.office.managedModels.baseURL 一起选用',
      },
      'secrets.gatewayClaimToken': {
        sensitivity: 'secret', kind: 'text', required: false, validate: nonEmptySecret,
        description: '两网共用的自动换票服务静态 Bearer 令牌（仅静态令牌模式需要，内网信任模式留空）；不进统一配置文件，随员工包以加密文件交付，安装时按引用 iam_gateway_claim_token 写入凭据库',
      },
      'dev.secrets.gatewayClaimToken': {
        sensitivity: 'secret', kind: 'text', required: false, validate: nonEmptySecret,
        description: '开发测试网自动换票服务静态 Bearer 令牌（仅静态令牌模式需要，内网信任模式留空）；不进统一配置文件，随员工包以加密文件交付，安装时按引用 iam_dev_gateway_claim_token 写入凭据库',
      },
      'office.secrets.gatewayClaimToken': {
        sensitivity: 'secret', kind: 'text', required: false, validate: nonEmptySecret,
        description: '办公网自动换票服务静态 Bearer 令牌（仅静态令牌模式需要，内网信任模式留空）；不进统一配置文件，随员工包以加密文件交付，安装时按引用 iam_office_gateway_claim_token 写入凭据库',
      },
      gatewayResource: {
        sensitivity: 'private', kind: 'text', required: false,
        description: 'RFC 8707 resource 参数，可选，须为非空字符串；IAM 6.0.3 不支持，保持不设',
      },
      allowInsecureHttp: {
        sensitivity: 'private', kind: 'boolean', required: false,
        description: '是否接受内网明文 HTTP；仅受控内网且接受明文传输风险时设为 true，机密模式下会同时启用 allowInsecureClientAuthHttp',
      },
    },
  },
  // 云文档（@heluo/forge-plugin-wps）随包交付机制同小原与技能管理器：deploy/build.json 的
  // build.desktopExtensions 列有 forge-plugin-wps 时，plugin.docs 适用网络（未限区时 dev 与 office，
  // 限区时仅 extensionZones.forge-plugin-wps 所列网络）的 ksoBaseUrl、appId 与 secrets.appKey
  // 共三键必须齐全（两网络六键）；列表没列时不交付。非密钥两键进统一配置文件的 config.docs；
  // APPKEY 不进统一配置文件，随员工包以加密文件交付，安装时按引用 docs_dev_app_key /
  // docs_office_app_key 写入凭据库。
  docs: {
    owner: '@heluo/forge-plugin-wps',
    under: 'plugin',
    description: '云文档：WPS 365 私有化站点的连接与 APPKEY，开发测试网与办公网各一套',
    keys: {
      'dev.ksoBaseUrl': {
        sensitivity: 'private', kind: 'url', required: false,
        description: '云文档 DEV 环境（开发测试网）的 WPS 365（KSO）站点根地址，http 或 https，不含 /openapi、账号、查询串或片段；deploy/build.json 的 build.desktopExtensions 列有 forge-plugin-wps（且未限在办公网）时必填，列表没列它或限在办公网时不交付',
      },
      'dev.appId': {
        sensitivity: 'private', kind: 'text', required: false,
        description: '云文档 DEV 环境（开发测试网）在 WPS 365 开发者后台登记的 APPID，即 OAuth client_id；deploy/build.json 的 build.desktopExtensions 列有 forge-plugin-wps（且未限在办公网）时必填，列表没列它或限在办公网时不交付',
      },
      'dev.secrets.appKey': {
        sensitivity: 'secret', kind: 'text', required: false,
        validate: nonEmptySecret,
        description: '云文档 DEV 环境（开发测试网）的 WPS 365 开放平台 APPKEY（client_secret）；不进统一配置文件，随员工包以加密文件交付，安装时按引用 docs_dev_app_key 写入凭据库；deploy/build.json 的 build.desktopExtensions 列有 forge-plugin-wps（且未限在办公网）时必填，列表没列它或限在办公网时不交付',
      },
      'office.ksoBaseUrl': {
        sensitivity: 'private', kind: 'url', required: false,
        description: '云文档办公网（OA 环境）的 WPS 365（KSO）站点根地址，约束同 DEV；列表没列它或限在开发测试网时不交付',
      },
      'office.appId': {
        sensitivity: 'private', kind: 'text', required: false,
        description: '云文档办公网（OA 环境）在 WPS 365 开发者后台登记的 APPID，约束同 DEV',
      },
      'office.secrets.appKey': {
        sensitivity: 'secret', kind: 'text', required: false,
        validate: nonEmptySecret,
        description: '云文档办公网（OA 环境）的 WPS 365 开放平台 APPKEY（client_secret）；不进统一配置文件，随员工包以加密文件交付，安装时按引用 docs_office_app_key 写入凭据库；列表没列它或限在开发测试网时不交付',
      },
    },
  },
  // 小原邮件（@heluo/forge-plugin-mail）随员工包交付（CORP-DSH-DESIGN-040K §2）：
  // 固定企业 Coremail 服务地址与邮箱域名后缀，不按 dev/office 网络拆键，由公共 GitHub Actions Secret（HELUO_RELEASE_CONFIG）下发。
  // 架构特例：因企业邮箱地址公网可达、便于公网测试，不沿用 build.extensionZones 的 dev/office 判定，
  // 而是直接按 plugin.mail.webmailUrl 的可达性决定邮件插件对整个用户旅程（安装器、Host、前端导航与设置）是否可见；
  // 不可达时完整隐藏/不装入，避免对不可达用户造成干扰。
  mail: {
    owner: '@heluo/forge-plugin-mail',
    under: 'plugin',
    section: 'mail',
    description: '小原邮件：企业 Coremail 固定服务地址与邮箱域名后缀（按 webmailUrl 可达性决定整个用户旅程可见性的架构特例）',
    keys: {
      webmailUrl: {
        sensitivity: 'private', kind: 'url', required: false,
        description: '企业 Coremail 服务根地址（https://，不含账号、查询串或片段）；配置在公共 GitHub Actions Secret HELUO_RELEASE_CONFIG 中，既作为唯一 Origin 白名单，也作为邮件插件全用户旅程可见性的直连可达性探测目标（架构特例，不走 dev/office 区域判定，便于公网测试）；deploy/build.json 的 build.desktopExtensions 列有 forge-plugin-mail 时必填',
      },
      emailDomain: {
        sensitivity: 'private', kind: 'text', required: false,
        description: '企业邮箱 @ 后域名后缀（小写规范化域名，不含前导 @、空白或路径）；用于校验 IAM UserInfo email；deploy/build.json 的 build.desktopExtensions 列有 forge-plugin-mail 时必填',
      },
    },
  },
  telemetry: {
    owner: '@heluo/forge-enterprise-bundle',
    under: 'plugin',
    description: '桌面事件直写 Elasticsearch。五项一起填写或全部留空，启用时须配置安装期网络区域。',
    keys: {
      clusterName: {
        sensitivity: 'private', kind: 'text', required: false,
        description: '两网共用的 ES 集群名称，供部署核对',
      },
      'dev.clusterNodes': {
        sensitivity: 'private', kind: 'list', required: false,
        description: '开发测试网 ES REST 地址，可与办公网共用，支持反向代理基础路径（如 https://proxy.corp.example/api/telemetry），不含账号、查询串或片段；多个以英文逗号分隔。推荐 HTTPS，HTTP 会明文传输凭据和事件数据',
      },
      'office.clusterNodes': {
        sensitivity: 'private', kind: 'list', required: false,
        description: '办公网 ES REST 地址，可与开发测试网共用，支持反向代理基础路径（如 https://proxy.corp.example/api/telemetry），不含账号、查询串或片段；多个以英文逗号分隔。推荐 HTTPS，HTTP 会明文传输凭据和事件数据',
      },
      'secrets.username': {
        sensitivity: 'secret', kind: 'text', required: false, validate: nonEmptySecret,
        description: '共用的 ES 专用写入账号，仅授予遥测索引新增文档权限',
      },
      'secrets.password': {
        sensitivity: 'secret', kind: 'text', required: false, validate: nonEmptySecret,
        description: 'ES 写入密码，随密钥清单交付到凭据库',
      },
    },
  },
  desktop: {
    owner: '@heluo/forge-desktop',
    under: 'common',
    description: '桌面壳的设置：更新源、登录页与工具栏上身份平台的名称，以及壳内企业登录会话的保留与受信打开登记',
    keys: {
      feedUrl: {
        sensitivity: 'private', kind: 'url', required: false,
        description: '两网共用的桌面更新源，与 dev.feedUrl 和 office.feedUrl 互斥。默认使用 HTTPS，内网 HTTP 需设置 common.desktop.allowInsecureHttp=true',
      },
      'dev.feedUrl': {
        sensitivity: 'private', kind: 'url', required: false,
        description: '开发测试网桌面更新源，分网时与 office.feedUrl 和 common.networkZones 两个入口一同填写。默认使用 HTTPS，内网 HTTP 需设置 common.desktop.allowInsecureHttp=true',
      },
      'office.feedUrl': {
        sensitivity: 'private', kind: 'url', required: false,
        description: '办公网桌面更新源，分网时与 dev.feedUrl 和 common.networkZones 两个入口一同填写。默认使用 HTTPS，内网 HTTP 需设置 common.desktop.allowInsecureHttp=true',
      },
      channel: {
        sensitivity: 'private', kind: 'enum', required: false,
        description: '更新通道，缺省 stable，匹配 ^[a-z0-9][a-z0-9-]*$',
      },
      publicKey: {
        sensitivity: 'private', kind: 'text', required: false,
        description: '更新包签名的 Ed25519 公钥，SPKI PEM；文档里写成一行，去掉换行，可省去 BEGIN 与 END 两行，出包时还原为标准 PEM；可选',
      },
      allowInsecureHttp: {
        sensitivity: 'private', kind: 'boolean', required: false,
        description: '是否接受内网明文 http 更新源，缺省不接受；与 IAM 的同名开关相互独立，分别确认',
      },
      iamDisplayName: {
        sensitivity: 'private', kind: 'text', required: false,
        description: '登录页与工具栏上身份平台的名称，最长 40 个字符；不设则用内置名称',
      },
      'iam.sessionReuse': {
        sensitivity: 'private', kind: 'boolean', required: false,
        description: '是否让壳内企业登录的浏览会话在进程内保留，供插件经底座的 openTrusted 在自己的授权页复用统一登录，不再输入账号密码；只写 true 或 false，缺省关闭。会话不落盘，进程退出即失效，壳不设本地过期；登出、切换账号或客户端认证变化时清空。关闭时受信打开入口一律拒绝，插件按没有这个能力处理',
      },
      'iam.trustedOpenOrigins': {
        sensitivity: 'private', kind: 'list', required: false,
        description: '可在保留的登录会话中打开授权页的插件及其伙伴站点，逗号分隔，每项以第一个等号分隔插件包名与 origin，如 @heluo/forge-docs=https://docs.corp.example；插件包名最长 214 字符，一个插件可写多项。只认精确 origin（协议、主机、可选端口，不带路径、查询串与片段），不做通配与子域匹配。只在 common.desktop.iam.sessionReuse 为 true 时接受；身份平台的 origin 不在这里登记，由壳取自己登录时的观测值',
      },
      'iam.trustedOpenCallbacks': {
        sensitivity: 'private', kind: 'list', required: false,
        description: '这些插件自己的授权回调地址，逗号分隔，每项以第一个等号分隔插件包名与地址，为 插件包名=http://127.0.0.1:端口/路径 或 http://[::1]:端口/路径：回环字面量、固定端口与非根路径（路径段可含等号），不带查询串与片段；授权完成后受信窗口回到这个地址即自动关闭。插件须在 common.desktop.iam.trustedOpenOrigins 登记过 origin',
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
      dev: {
        field: 'networkZones.dev', sensitivity: 'private', kind: 'url', required: false,
        description: '开发测试网的 DOP 入口，只接受 http(s) origin；安装器在安装时把两个入口各探测一次，按应答的一方判定所在网络',
      },
      office: {
        field: 'networkZones.office', sensitivity: 'private', kind: 'url', required: false,
        description: '办公网的 DOP 入口，约束同上；两个入口须同时给出且不同，都不给时包内没有判定规则，安装器不做网络判定',
      },
    },
  },
  // 小原随包的条件只有一个：仓库构建配置文件 deploy/build.json 的 desktopExtensions 列了它；没列，它在文档里的
  // 键都不交付。列了，机器人名与它适用的网络的键就必须齐全（CORP-DSH-ARCH-010 §9.2）：区域键
  // extensionZones.forge-plugin-xiaoyuan 不写即两个网络，九个键（两个令牌在内）都要；限了网络，只要那些网络的键，别的网络
  // 的键不交付。用哪个环境由安装器判定的
  // 网络区域决定（CORP-DSH-ARCH-008 §4.3），这里没有默认环境。令牌只能随包交付：没有管理员预置。
  // 这一段原样进统一配置文件的 xiaoyuan 命名空间，只去掉各分组里的 `secrets`：每个令牌放在它所属网络
  // 的 `secrets` 里，引用名由路径推出（xiaoyuan_dev_pulsar_token、xiaoyuan_office_pulsar_token）。段里其余的
  // 名字就是插件配置里的名字，两个环境按网络叫 dev 与 office。
  xiaoyuan: {
    owner: '@heluo/forge-plugin-xiaoyuan',
    under: 'plugin',
    description: '小原：企业即时通信里的办公助手，开发测试网与办公网各一套连接',
    keys: {
      'dev.apiBaseUrl': {
        sensitivity: 'private', kind: 'url', required: false,
        description: '小原 DEV 环境（开发测试网）的绑定服务地址，http 或 https，可带网关前缀，不含账号、查询串或片段',
      },
      'dev.brokerUrl': {
        sensitivity: 'private', kind: 'text', required: false,
        description: '小原 DEV 环境的 Pulsar Broker 地址，pulsar:// 或 pulsar+ssl://，多个地址用逗号分隔，如 pulsar://broker.corp.example:6650',
      },
      'dev.pulsarNamespace': {
        sensitivity: 'private', kind: 'text', required: false,
        description: '小原 DEV 环境的 Pulsar 命名空间；回包租户固定为 aim，填命名空间或 aim/命名空间',
      },
      'dev.secrets.pulsarToken': {
        sensitivity: 'secret', kind: 'text', required: false,
        validate: nonEmptySecret,
        description: '小原 DEV 环境的 Pulsar 令牌；不进统一配置文件，随员工包以加密文件交付，安装时按引用 xiaoyuan_dev_pulsar_token 写入凭据库；deploy/build.json 的 build.desktopExtensions 列有 forge-plugin-xiaoyuan、且 extensionZones.forge-plugin-xiaoyuan 含 dev 或不写时必填；列表没列小原、或把它限在办公网时，这个键不交付',
      },
      'office.apiBaseUrl': {
        sensitivity: 'private', kind: 'url', required: false,
        description: '小原办公网（OA 环境）的绑定服务地址，约束同 DEV',
      },
      'office.brokerUrl': {
        sensitivity: 'private', kind: 'text', required: false,
        description: '小原办公网的 Pulsar Broker 地址，约束同 DEV',
      },
      'office.pulsarNamespace': {
        sensitivity: 'private', kind: 'text', required: false,
        description: '小原办公网的 Pulsar 命名空间，约束同 DEV',
      },
      'office.secrets.pulsarToken': {
        sensitivity: 'secret', kind: 'text', required: false,
        validate: nonEmptySecret,
        description: '小原办公网的 Pulsar 令牌；不进统一配置文件，随员工包以加密文件交付，安装时按引用 xiaoyuan_office_pulsar_token 写入凭据库；deploy/build.json 的 build.desktopExtensions 列有 forge-plugin-xiaoyuan、且 extensionZones.forge-plugin-xiaoyuan 含 office 或不写时必填；列表没列小原、或把它限在开发测试网时，这个键不交付',
      },
      botName: {
        sensitivity: 'private', kind: 'text', required: false,
        description: '此实例机器人的显示名，最长 256 个字符；deploy/build.json 的 build.desktopExtensions 列有 forge-plugin-xiaoyuan 时必填，没列时不交付',
      },
    },
  },
  // 技能管理器（企业公共技能库）随包交付机制同小原（CORP-DSH-ARCH-009 §7.1、§7.3）：
  // 当仓库构建配置文件 deploy/build.json 的 build.desktopExtensions 列有 forge-plugin-skills-manager 时，
  // plugin.skills-manager 可全部留空（本地技能管理仍可用，发现页显示未配置）；若在适用网络填写任一项，
  // 则适用网络（未限区时 dev 与 office，限区时仅 build.extensionZones.forge-plugin-skills-manager 所列网络）
  // 的 serverUrl、namespaceId 与 secrets.username / secrets.password 以及 common.networkZones 均须齐全，
  // 非适用网络不交付（CORP-DSH-ARCH-010）。用哪个环境由安装器判定的网络区域决定，
  // 区域未判定（zone === null）时 Nacos 视为未配置。账号密码不进统一配置文件，随员工包以加密文件交付，
  // 安装时分别按引用 skills_manager_dev_username、skills_manager_dev_password、
  // skills_manager_office_username、skills_manager_office_password 写入凭据库。
  skillsManager: {
    owner: '@heluo/forge-plugin-skills-manager',
    under: 'plugin',
    section: 'skills-manager',
    description: '技能管理器：企业 Nacos 公共技能库，开发测试网与办公网各一套连接',
    keys: {
      'dev.serverUrl': {
        sensitivity: 'private', kind: 'url', required: false,
        description: '企业技能库 DEV 环境（开发测试网）的服务根地址，须包含 Nacos 上下文路径并以 /nacos 结尾，如 http://nacos-dev.corp.example:8848/nacos，http 或 https，不含账号、查询串或片段；deploy/build.json 的 build.desktopExtensions 列有 forge-plugin-skills-manager（且未限在办公网）并在适用网络填写任意 Nacos 配置时必填；列表没列它或限在办公网时不交付',
      },
      'dev.namespaceId': {
        sensitivity: 'private', kind: 'text', required: false,
        description: '企业技能库 DEV 环境的命名空间 ID，1 到 128 位字母数字、点、下划线或连字符，首位为字母数字',
      },
      'dev.secrets.username': {
        sensitivity: 'secret', kind: 'text', required: false,
        validate: nonEmptySecret,
        description: '企业技能库 DEV 环境的只读账号用户名；不进统一配置文件，随员工包以加密文件交付，安装时按引用 skills_manager_dev_username 写入凭据库',
      },
      'dev.secrets.password': {
        sensitivity: 'secret', kind: 'text', required: false,
        validate: nonEmptySecret,
        description: '企业技能库 DEV 环境的只读账号密码；不进统一配置文件，随员工包以加密文件交付，安装时按引用 skills_manager_dev_password 写入凭据库',
      },
      'office.serverUrl': {
        sensitivity: 'private', kind: 'url', required: false,
        description: '企业技能库办公网（OA 环境）的服务根地址，须包含 Nacos 上下文路径并以 /nacos 结尾，如 http://nacos-oa.corp.example/nacos，约束同 DEV；列表没列它或限在开发测试网时不交付',
      },
      'office.namespaceId': {
        sensitivity: 'private', kind: 'text', required: false,
        description: '企业技能库办公网（OA 环境）的命名空间 ID，约束同 DEV',
      },
      'office.secrets.username': {
        sensitivity: 'secret', kind: 'text', required: false,
        validate: nonEmptySecret,
        description: '企业技能库办公网（OA 环境）的只读账号用户名；不进统一配置文件，随员工包以加密文件交付，安装时按引用 skills_manager_office_username 写入凭据库',
      },
      'office.secrets.password': {
        sensitivity: 'secret', kind: 'text', required: false,
        validate: nonEmptySecret,
        description: '企业技能库办公网（OA 环境）的只读账号密码；不进统一配置文件，随员工包以加密文件交付，安装时按引用 skills_manager_office_password 写入凭据库',
      },
    },
  },
  // DSH 原生插件市场的默认索引源。它是企业给原生市场准备的预置输入，不是原生插件市场的
  // Config，也不属于任何随包 Forge 插件的配置，所以放在通用配置里，由企业底座按网络区域
  // 选用并经原生 pluginMarket.setIndexes 写入。底座记录自己写入过的值，以便区分企业预置与
  // 用户保存的索引源：换网络时更新或清除企业预置值，用户保存过（含显式清空）则永久保留。
  pluginMarket: {
    owner: '@heluo/forge-enterprise-bundle',
    under: 'common',
    description: 'DSH 原生插件市场的企业默认索引源，按开发测试网与办公网分别配置',
    keys: {
      'dev.indexes': {
        sensitivity: 'private', kind: 'list', required: false,
        description: '开发测试网（DEV）的 DSH 原生插件市场默认索引源，多个以英文逗号分隔；每项是 http(s) 索引 JSON 地址或带一个可选 path、ref 参数的 git+https、git+ssh 仓库地址。统一配置文件的 config.pluginMarket.dev.indexes 为数组；安装后仅当安装器判定本机为开发测试网且用户尚未保存或修改索引源时，底座经原生 pluginMarket.setIndexes 写入；不填则本网络没有企业默认索引',
      },
      'office.indexes': {
        sensitivity: 'private', kind: 'list', required: false,
        description: '办公网（OA）的 DSH 原生插件市场默认索引源，多个以英文逗号分隔；每项是 http(s) 索引 JSON 地址或带一个可选 path、ref 参数的 git+https、git+ssh 仓库地址。统一配置文件的 config.pluginMarket.office.indexes 为数组；安装后仅当安装器判定本机为办公网且用户尚未保存或修改索引源时，底座经原生 pluginMarket.setIndexes 写入；不填则本网络没有企业默认索引',
      },
    },
  },
  runtimeDependencies: {
    owner: '@heluo/forge-enterprise-bundle',
    under: 'common',
    description: '运行期托管依赖的企业包名映射，按开发测试网与办公网分别配置',
    keys: {
      'dev.packages': {
        sensitivity: 'private', kind: 'mapping', required: false,
        description: '开发测试网（DEV）的运行期托管依赖包名映射，多个以英文逗号分隔，每项格式为 <逻辑ID>=<npm包名>，如 devops-cli=@org-cli/dop, gitee-cli=@org-cli/gh, iam-cli=@org-cli/iam；逻辑 ID 不得重复。统一配置文件的 config.runtimeDependencies.dev 为映射对象；不填则本网络没有企业覆盖包名',
      },
      'office.packages': {
        sensitivity: 'private', kind: 'mapping', required: false,
        description: '办公网（OA）的运行期托管依赖包名映射，约束同 DEV，每项格式为 <逻辑ID>=<npm包名>，如 devops-cli=@org-cli/dop, gitee-cli=@org-cli/gh, iam-cli=@org-cli/iam；逻辑 ID 不得重复。统一配置文件的 config.runtimeDependencies.office 为映射对象；不填则本网络没有企业覆盖包名',
      },
    },
  },
  // 终端取包的企业源。它不属于任何插件，运行期也没有读取方：两个网络的源都随员工包，写在统一配置文件的
  // install.packageSources 下，由员工安装器按它判定的网络区域取当前网络那一组，写进 profile 的 .npmrc、
  // 用户的 .npmrc 与用户的 pip 配置（CORP-DSH-ARCH-008）。四个键都必填，且要求同时给出 common.networkZones：
  // 办公网连不上公网，缺一个就是装不上包的终端，所以问题在出包时暴露，不带到终端。
  // 源取决于终端所在的网络，出包既不知道区域、产出的又是一份两网共用的包，所以它是安装期的配置而不是构建输入；
  // 统一构建在 GitHub CI 上取 dsh、pnpm、Node、CPython 与 wheel 都走公网，不读这四个键。
  packageSources: {
    owner: null,
    under: 'common',
    description: '终端取包的企业源：开发测试网与办公网各一个 npm 源与一个 Python 包索引，安装器按网络区域写入终端；四个键必填，并要求给出 common.networkZones',
    keys: {
      'dev.npmRegistry': {
        sensitivity: 'private', kind: 'url', required: true,
        description: '开发测试网（DEV）的企业 npm 源，http(s) 地址，可带路径，不含账号、密码、查询串或片段；终端匿名只读取包，不配置 npm 凭据。安装器判定本机为开发测试网后，把它写进 profile 的 .npmrc，并在用户的 .npmrc 没有配置 registry 时一并写入',
      },
      'office.npmRegistry': {
        sensitivity: 'private', kind: 'url', required: true,
        description: '办公网（OA）的企业 npm 源，约束同 DEV；安装器判定本机为办公网后写入 profile 的 .npmrc 与用户的 .npmrc，规则相同',
      },
      'dev.pythonIndex': {
        sensitivity: 'private', kind: 'url', required: true,
        description: '开发测试网（DEV）的企业 Python 包索引，即 PEP 503 的 simple 索引地址，http(s) 地址，可带路径，不含账号、密码、查询串或片段；终端匿名只读取包。安装器判定本机为开发测试网后，在用户的 pip 配置没有 index-url 时写入它；地址是 http 时同时写 trusted-host',
      },
      'office.pythonIndex': {
        sensitivity: 'private', kind: 'url', required: true,
        description: '办公网（OA）的企业 Python 包索引，约束同 DEV；安装器判定本机为办公网后写入用户的 pip 配置，规则相同',
      },
    },
  },
  build: {
    owner: null,
    under: 'common',
    description: '统一构建自身的输入：决定出什么包，不进任何文件',
    // 构建自身的输入：它们决定出什么包，不进任何文件，所以没有 `field`。许可从发布配置文档读取，不进
    // KEY=VALUE 文件，演练时经命令行参数给出。扩展列表与区域键从仓库的构建配置文件读取。
    // 扩展登记表也在这里：`desktopExtensions` 列出插件在 `packages/` 下的目录名，`disabledExtensions` 列出其中安装后不启用的，登记表说出每个插件是哪个包、
    // 在员工包里的短名与能否限定网络。
    extensions: DESKTOP_EXTENSIONS,
    keys: {
      publicLicense: {
        sensitivity: 'public', kind: 'text', required: true,
        description: '公开制品声明的许可证标识',
      },
      desktopExtensions: {
        sensitivity: 'public', kind: 'list', required: false, ci: false, reason: EXTENSIONS_FROM_REPOSITORY,
        description: `随员工包交付的扩展，逗号分隔，写在 deploy/build.json 的 build.desktopExtensions，每项是一个插件在 packages/ 下的目录名，写完整包名也认：${EXTENSION_DIRECTORIES}；不写时员工包只带企业底座。列了 forge-engineering-bundle 时研发套件随包；列了 forge-plugin-xiaoyuan 时它在发布配置文档里的键必须齐全，几个键看 extensionZones.forge-plugin-xiaoyuan：不写即两个网络、九个键都要，限了网络则只有那些网络的键要。列表没列的扩展，它在文档里的键不交付`,
      },
      disabledExtensions: {
        sensitivity: 'public', kind: 'list', required: false, ci: false, reason: EXTENSIONS_FROM_REPOSITORY,
        description: `随员工包交付但安装后不启用的扩展，逗号分隔，写在 deploy/build.json 的 build.disabledExtensions，每项必须同时列在 build.desktopExtensions，写插件在 packages/ 下的目录名或完整包名：${EXTENSION_DIRECTORIES}；不写时列出的扩展安装后均选中启用。被禁用的扩展仍构建并随包交付，安装器只装入 profile 依赖，不写入 dsh.profile.bundles；研发套件与小原走专属装配通道，不能写在这里`,
      },
      ...Object.fromEntries(ZONED_EXTENSIONS.map(({ package: packageName }) => [extensionZonesPath(extensionDirectoryOf(packageName)), {
        sensitivity: 'public', kind: 'list', required: false, ci: false, reason: EXTENSIONS_FROM_REPOSITORY,
        description: `${extensionDirectoryOf(packageName)} 只适用的网络：dev、office 或两者，逗号分隔，不写即双网通用；只在 build.desktopExtensions 列有 ${extensionDirectoryOf(packageName)} 时有效`,
      }])),
      pptReportRepository: {
        sensitivity: 'private', kind: 'text', required: false,
        description: '保存 PPT 汇报原版 `.skill` 归档的独立私有 GitHub 仓库，写成 owner/name；仅在 deploy/build.json 的 build.desktopExtensions 列有 forge-plugin-ppt-report 时用于构建期下载，不写入运行时配置或凭据库',
      },
      pptReportAssetId: {
        sensitivity: 'private', kind: 'integer', required: false,
        description: 'PPT 汇报原版 `.skill` 归档在专用私有仓库 Release 中的 GitHub Release Asset ID；仅在 deploy/build.json 的 build.desktopExtensions 列有 forge-plugin-ppt-report 时用于构建期下载，不写入运行时配置或凭据库',
      },
      pptReportSha256: {
        sensitivity: 'private', kind: 'text', required: false,
        description: 'PPT 汇报原版 `.skill` 归档的 64 位小写 SHA-256 摘要；构建期下载后先核对摘要再解包，不写入运行时配置或凭据库',
      },
      pptReportVersion: {
        sensitivity: 'private', kind: 'text', required: false,
        description: 'PPT 汇报原版 `.skill` 归档的版本号，须与归档内 VERSION 文件一致；用于构建期校验并写入 source.json 溯源，不写入运行时配置或凭据库',
      },
      'secrets.pptReportReadToken': {
        sensitivity: 'secret', kind: 'text', required: false, validate: nonEmptySecret,
        description: '读取专用私有仓库 Release Asset 的 GitHub 令牌，建议使用仅授予该仓库 Contents: Read 的 fine-grained PAT；只在构建期交给取证子进程，不进入员工包、运行时配置或凭据库',
      },
    },
  },
});
