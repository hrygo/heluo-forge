# 技能管理器打包与安装说明

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-SKILLS-002 |
| 文档名称 | 技能管理器打包与安装说明 |
| 版本 | V0.4.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-16 |
| 门禁 | 扩展包闭包、profile 装载及企业底座装配验证 |

本说明描述 `@heluo/forge-plugin-skills-manager` TGZ 的构建、校验、随员工包交付与隔离调试安装。

## 1. 制品与配置边界

- Skill Manager 由自己的 `package.json`、`cordis.patch.yml` 和构建入口生成配置中性的 TGZ。
- 企业员工交付随统一构建的员工包分发（角色 `skills-manager`），不再制作含明文或内嵌凭据文件的独立私版 TGZ。
- Nacos 双网地址与命名空间随员工包的统一配置文件（`config.skillsManager`）交付，专用只读账号密码随 `secrets/` 清单加密交付并在首启写入系统凭据库。
- Nacos 使用专用只读账号，不使用个人 IAM 权限。

## 2. 构建并核验

从仓库根目录使用仓库固定的 Node 与 pnpm 构建并核验配置中性的组件 TGZ（匹配源码对应的企业底座）：

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm --filter @heluo/forge-plugin-skills-manager build
pnpm --filter @heluo/forge-plugin-skills-manager verify
node scripts/build-enterprise-bundle.mjs --entry @heluo/forge-plugin-skills-manager <new-output-dir>
node scripts/verify-enterprise-bundle.mjs <tarball.tgz> --manifest <new-output-dir>/bundle-manifest.json --json
```

企业员工交付通过仓库根的统一构建脚本 `scripts/build-employee-package.mjs`（在 `deploy/build.json` 的 `build.desktopExtensions` 列出 `forge-plugin-skills-manager`）完成；`plugin.skills-manager` 的双网键与校验规则见[Nacos 契约 §1.1](../../../docs/contracts/nacos-skills.md#11-企业发布配置输入)。归档中的 `lib/THIRD-PARTY-NOTICES.txt` 随内联代码交付，构建时根据实际输出模块、依赖版本及原始许可生成，生成物一致性检查同时校验此文件。

## 3. 安装到隔离 profile

使用已核验的配套底座与技能管理器 TGZ，新建隔离测试 profile 后本地安装：

```sh
dsh --profile skills-debug --from-default-profile web --dump-config
dsh plugin --profile skills-debug add <absolute-base.tgz> <absolute-skills-manager.tgz> --offline --ignore-scripts
```

核对两包在同一 profile 中各选择一次，并确认底座实际挂载后再检查技能管理器。不要覆盖现有 profile 配置；依赖安装、bundle 选择和运行时挂载不是同一状态。

## 4. 启动与开发覆盖

随员工包安装时，`forgeEnterpriseBase` 自动公布 `.heluo-enterprise-config.json` 中的 `skillsManager` 命名空间与 `.heluo-network-zone.json` 的网络区域，插件按当前区域调用 `ctx.get('credentials').resolve(...)` 读取凭据；区域未判定（`zone === null`）或未填写 `plugin.skills-manager` 时 Nacos 视为未配置，本地技能管理仍可用。

仅开发调试需要临时覆盖时，在隔离 profile 的 `cordis.patch.yml` 中加入以下配置，并通过启动进程环境提供凭据：

```yaml
- id: heluo-skills-manager
  config:
    nacos:
      serverUrl: http://nacos.corp.example/nacos
      namespaceId: public
      usernameEnv: FORGE_NACOS_USERNAME
      passwordEnv: FORGE_NACOS_PASSWORD
```

使用中性开发包且未配置 Nacos 时，本地技能管理仍可使用。开发覆盖变更后重启对应 DSH profile。

维护人员在隔离环境可用 `dsh --profile skills-debug --dump-config` 核对：

- `@heluo/forge-plugin-skills-manager` 的 `heluo-skills-manager` 行恰好出现一次。
- 其他已安装插件的挂载与配置保留。

包结构和配置 dump 分别证明制品闭包与预期配置；实际挂载需检查运行中的管理路由与工具。浏览器 UI、企业 Nacos 权限和目标平台分别验收。

员工排障只报告插件是否装载，以及 `error.nacos.config`、`error.nacos.auth` 等公开错误分类，不收集整份配置或凭据文件。

## 5. 员工包构建中的校验

统一构建（`scripts/build-employee-package.mjs`）在列出 `skills-manager` 时对 `plugin.skills-manager.*` 执行可选完整性校验：允许全部留空；若填写任意项，则适用网络的 `serverUrl`、`namespaceId`、`secrets.username`、`secrets.password` 均须通过 `validateEnterpriseConfig` 与密钥非空校验，其中 `serverUrl` 路径须以 `/nacos` 结尾，校验在产出任何制品前完成。
