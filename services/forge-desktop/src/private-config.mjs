/**
 * 发布配置键声明（CORP-DSH-ENG-005 §4）。
 *
 * 这是桌面壳发布配置键的唯一来源：工作流的允许名单与配置文件模板校验都从这张表派生。
 * 取值不进插件补丁，由员工包构建写进侧车文件，桌面壳在运行时读取：
 * `desktop-update.json`（`heluo-desktop-update/1`）与 `desktop-presentation.json`
 * （`heluo-desktop-presentation/1`）。这里只写名称、类型与说明，不写取值。
 */
export const PRIVATE_CONFIG = Object.freeze({
  HELUO_DESKTOP_UPDATE_URL: {
    field: 'feedUrl', sensitivity: 'private', kind: 'url', required: false,
    description: '桌面更新源地址，必须是 https；内网 http 需同时设 HELUO_DESKTOP_UPDATE_ALLOW_INSECURE_HTTP=true',
  },
  HELUO_DESKTOP_UPDATE_CHANNEL: {
    field: 'channel', sensitivity: 'private', kind: 'enum', required: false,
    description: '更新通道，缺省 stable',
  },
  HELUO_DESKTOP_UPDATE_PUBLIC_KEY: {
    field: 'publicKey', sensitivity: 'private', kind: 'text', required: false,
    description: '更新包签名的公钥，可选',
  },
  HELUO_DESKTOP_UPDATE_ALLOW_INSECURE_HTTP: {
    field: 'allowInsecureHttp', sensitivity: 'private', kind: 'boolean', required: false,
    description: '是否接受内网明文 http 更新源；与 IAM 的同名开关相互独立',
  },
  HELUO_IAM_DISPLAY_NAME: {
    field: 'iamDisplayName', sensitivity: 'private', kind: 'text', required: false,
    description: '登录页与工具栏上身份平台的名称，最长 40 个字符；不设则用内置名称',
  },
});
