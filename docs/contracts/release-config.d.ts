/**
 * 发布配置文档的形状（CORP-DSH-ENG-005 §4）。
 *
 * 由 `node scripts/env-contract.mjs types` 从声明 `services/forge-desktop/enterprise-config.mjs` 生成，不手改：
 * 改声明，再运行 `node scripts/env-contract.mjs types > docs/contracts/release-config.d.ts`。
 * 这里只有名称与说明，没有取值。取值是 GitHub `release-bundle` 环境的 Secret `HELUO_RELEASE_CONFIG`，
 * 一份同形状的 JSON：分 `common` 与 `plugin` 两部分，每个键一个字符串，没有问号的键必填。
 * 要填写的骨架由 `node scripts/env-contract.mjs template` 给出，保存前用
 * `node scripts/env-contract.mjs validate <文件>` 核对。
 *
 * 密钥只写在所属分组的 `secrets` 里，排在各分组的最后：属于某个网络的放在那个网络里，如
 * `plugin.xiaoyuan.office.secrets.pulsarToken`；属于插件整体的放在它那一段里，如 `plugin.iam.secrets.clientSecret`。
 * 密钥不进包内的配置文件，随员工包以加密文件交付，安装时按引用名写入凭据库。引用名由路径得出：
 * 去掉 `secrets` 是它在密钥清单里的名字，前面加上命名空间并改成小写下划线，就是引用名，
 * 如 `xiaoyuan_office_pulsar_token`。
 */
export interface ReleaseConfig {
  /** 不属于任何插件的取值：出包自己的输入、桌面壳的设置与网络判定入口 */
  common?: {
    /** 桌面壳的设置：更新源，以及登录页与工具栏上身份平台的名称（@heluo/forge-desktop） */
    desktop?: {
      /** 桌面更新源地址，必须是 https；内网 http 需同时设 common.desktop.allowInsecureHttp=true */
      feedUrl?: string;
      /** 更新通道，缺省 stable，匹配 ^[a-z0-9][a-z0-9-]*$ */
      channel?: string;
      /** 更新包签名的 Ed25519 公钥，SPKI PEM；文档里写成一行，去掉换行，可省去 BEGIN 与 END 两行，出包时还原为标准 PEM；可选 */
      publicKey?: string;
      /** 是否接受内网明文 http 更新源，缺省不接受；与 IAM 的同名开关相互独立，分别确认 */
      allowInsecureHttp?: string;
      /** 登录页与工具栏上身份平台的名称，最长 40 个字符；不设则用内置名称 */
      iamDisplayName?: string;
    };
    /** 网络判定入口：安装器按应答的一方判定终端所在的网络 */
    networkZones?: {
      /** 开发测试网的 DOP 入口，只接受 http(s) origin；安装器在安装时把两个入口各探测一次，按应答的一方判定所在网络 */
      dev?: string;
      /** 办公网的 DOP 入口，约束同上；两个入口须同时给出且不同，都不给时包内没有判定规则，安装器不做网络判定 */
      office?: string;
    };
    /** 统一构建自身的输入：决定出什么包，不进任何文件 */
    build?: {
      /** 公开制品声明的许可证标识（必填） */
      publicLicense: string;
      /** 随员工包交付的扩展，逗号分隔的角色列表，可填的角色以 report 末尾的登记表为准：engineering、xiaoyuan、skills-manager、experts；不填时员工包只带企业底座。列了 engineering 时研发套件随包；列了 xiaoyuan 时它的九个键必须齐全 */
      desktopExtensions?: string;
      extensionZones?: {
        /** skills-manager 只适用的网络：dev、office 或两者，逗号分隔，不填即双网通用；只在 common.build.desktopExtensions 列有 skills-manager 时有效 */
        "skills-manager"?: string;
        /** experts 只适用的网络：dev、office 或两者，逗号分隔，不填即双网通用；只在 common.build.desktopExtensions 列有 experts 时有效 */
        experts?: string;
      };
      /** 研发套件伴随包的 npm 源，内网地址，构建机匿名只读取包；为空时产物不含可选的伴随包。只在 common.build.desktopExtensions 列有 engineering 时有效 */
      companionNpmRegistry?: string;
    };
  };
  /** 插件自己的取值，一个插件一段 */
  plugin?: {
    /** 企业底座 IAM：员工身份认证与模型网关（@heluo/forge-core-iam） */
    iam?: {
      /** 认证模式：confidential（企业目标部署必填）或 public（仅兼容无认证换票与刷新的部署）（必填） */
      authMode: string;
      /** 客户端认证方法，confidential 必填，须与 IAM 登记的 token_endpoint_auth_method 一致：client_secret_basic 或 client_secret_post；public 模式只允许 none 或省略 */
      clientAuthMethod?: string;
      /** 客户端密钥的凭据引用名，confidential 必填；它不是密钥，匹配 ^[a-z][a-z0-9-]*$，须与终端管理员预置到本机加密存储时的引用名一致；public 模式禁止设置 */
      clientSecretRef?: string;
      /** 在 IAM 管理台登记的应用 client_id（必填） */
      clientId: string;
      /** OIDC Discovery 文档地址（推荐）；设置后不得再设置 plugin.iam.issuer，issuer 由文档提供 */
      discoveryUrl?: string;
      /** 受信任的 issuer；仅在无法访问 Discovery 的显式端点模式下填写，此时四个显式端点键必填 */
      issuer?: string;
      /** 授权端点；显式端点模式必填 */
      authorizationEndpoint?: string;
      /** 令牌端点；显式端点模式必填 */
      tokenEndpoint?: string;
      /** JWKS 地址；显式端点模式必填 */
      jwksUri?: string;
      /** 授权范围，空格或逗号分隔，必须包含 openid；IAM 6.0.3 下填 openid profile */
      scopes?: string;
      /** 访问令牌撤销端点，用于退出登录时以 GET 方式注销远端会话 */
      revocationEndpoint?: string;
      /** RP 全局登出端点，可选，用于 logoutMode=rp 时生成全局登出地址 */
      endSessionEndpoint?: string;
      /** UserInfo 端点，可选；Discovery 未返回或显式端点模式下需要工号与姓名时填写 */
      userInfoEndpoint?: string;
      /** UserInfo 字段映射，格式为 键=claim 逗号分隔，键只允许 workNo 与 name 且不得重复，如 workNo=work_no,name=pinyin；未配置时不请求 UserInfo */
      profileFields?: string;
      /** 回环监听地址：auto（优先 127.0.0.1，缺失时回退 ::1）、127.0.0.1 或 ::1，不接受 localhost */
      callbackAddress?: string;
      /** 回环监听端口：0 为系统动态分配（推荐），或 1024 到 65535 的固定端口 */
      callbackPort?: string;
      /** 回调路径，可选，默认 /iam/callback；须以 / 开头，不能为 / 或 /api/forge-iam* */
      redirectPath?: string;
      /** 登出后的回跳地址，可选 */
      postLogoutRedirectUri?: string;
      managedModels?: {
        /** 企业模型网关的 Base URL，通常以 /v1 结尾，默认仅允许 https */
        baseURL?: string;
      };
      /** 默认模型路由的 Provider ID，配置网关时必填，匹配 ^[a-zA-Z0-9][a-zA-Z0-9._-]*$ */
      defaultProvider?: string;
      /** 默认模型 ID，可选 */
      defaultModel?: string;
      /** 企业受管流的空闲超时毫秒数，缺省 630000，为网关 600 秒读超时留出 30 秒回执余量 */
      modelStreamIdleTimeoutMs?: string;
      /** 同一模型步骤内流中断的重试上限，缺省 5，0 表示不重试 */
      modelStreamMaxRetries?: string;
      /** 企业网关控制台地址，可选，供用户在客户端跳转查看或管理个人网关 Key */
      gatewayConsoleUrl?: string;
      /** RFC 8707 resource 参数，可选，须为非空字符串；IAM 6.0.3 不支持，保持不设 */
      gatewayResource?: string;
      /** 是否接受内网明文 HTTP；仅受控内网且接受明文传输风险时设为 true，机密模式下会同时启用 allowInsecureClientAuthHttp */
      allowInsecureHttp?: string;
      /** 这个分组的密钥：不进包内配置文件，随员工包以加密文件交付，安装时按引用名写入凭据库，引用名的得出见文件开头 */
      secrets?: {
        /** IAM 客户端密钥；不进包内配置文件，随员工包以加密文件交付，安装时按 plugin.iam.clientSecretRef 给出的引用名写入系统凭据库 */
        clientSecret?: string;
      };
    };
    /** 小原：企业即时通信里的办公助手，开发测试网与办公网各一套连接（@heluo/forge-plugin-xiaoyuan） */
    xiaoyuan?: {
      dev?: {
        /** 小原 DEV 环境（开发测试网）的绑定服务地址，http 或 https，可带网关前缀，不含账号、查询串或片段 */
        apiBaseUrl?: string;
        /** 小原 DEV 环境的 Pulsar Broker 地址，pulsar:// 或 pulsar+ssl://，多个地址用逗号分隔，如 pulsar://broker.corp.example:6650 */
        brokerUrl?: string;
        /** 小原 DEV 环境的 Pulsar 命名空间；回包租户固定为 aim，填命名空间或 aim/命名空间 */
        pulsarNamespace?: string;
        /** 这个分组的密钥：不进包内配置文件，随员工包以加密文件交付，安装时按引用名写入凭据库，引用名的得出见文件开头 */
        secrets?: {
          /** 小原 DEV 环境的 Pulsar 令牌；不进统一配置文件，随员工包以加密文件交付，安装时按引用 xiaoyuan_dev_pulsar_token 写入凭据库；common.build.desktopExtensions 列有 xiaoyuan 时必填 */
          pulsarToken?: string;
        };
      };
      office?: {
        /** 小原办公网（OA 环境）的绑定服务地址，约束同 DEV */
        apiBaseUrl?: string;
        /** 小原办公网的 Pulsar Broker 地址，约束同 DEV */
        brokerUrl?: string;
        /** 小原办公网的 Pulsar 命名空间，约束同 DEV */
        pulsarNamespace?: string;
        /** 这个分组的密钥：不进包内配置文件，随员工包以加密文件交付，安装时按引用名写入凭据库，引用名的得出见文件开头 */
        secrets?: {
          /** 小原办公网的 Pulsar 令牌；不进统一配置文件，随员工包以加密文件交付，安装时按引用 xiaoyuan_office_pulsar_token 写入凭据库；common.build.desktopExtensions 列有 xiaoyuan 时必填 */
          pulsarToken?: string;
        };
      };
      /** 此实例机器人的显示名，最长 256 个字符；common.build.desktopExtensions 列有 xiaoyuan 时必填 */
      botName?: string;
    };
  };
}
