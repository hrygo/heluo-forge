# CI 环境变量统一实施方案

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-PLAN-042 |
| 文档名称 | CI 环境变量统一实施方案 |
| 版本 | V0.7 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | 项目负责人（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-15 |
| 门禁 | 每批独立验证后合入；涉及密钥交付的批次提供构建与目标机证据 |

规范正文见 [CI 环境变量与私有配置规范](../engineering/env-and-private-config-conventions.md)（下称规范）。本文记录差距、裁定、批次状态、切换与验收。

> 口径变化（2026-12-13、2026-12-15）：取值入口已由[发布配置单一 Secret 实施方案](2026-12-13-release-config-single-secret.md)（CORP-DSH-PLAN-044）改为环境里的一个 Secret、一份发布配置文档，工作流不再逐键映射；发布配置键只以它在文档里的路径为名，`HELUO_<模块>_<键>` 键名不再存在。本文各节里的键名、逐键映射与「CI 名单」是当时的记录，正文保留为记录。

> 编制依据：2026-12-09 对发布工作流、制包脚本、守卫规则与相关用例的核验，基准为 `main` 的提交 `c56a1ca9`；批次 1、2、5 的验证见 §8。未实际触发发布工作流。GitHub 的 Secret 与 Variable 只按名称核对，取值不可读。
>
> 关联文档：[开发约定](../engineering/development-conventions.md)、[DSH 插件高阶规范](../engineering/dsh-plugin-conventions.md)、[Nacos 技能契约](../contracts/nacos-skills.md)、[桌面打包计划](2026-11-19-desktop-bundle-packaging.md)、[IAM 凭据接入指南](../../packages/forge-core-iam/docs/credential-access.md)、[部署说明](../../deploy/README.md)。

## 1. 交付目标

**CI 环境与发布机配置文件是同一份声明的两个等价入口：员工包构建从两个入口读取同一组键，任一入口出现未声明的键都报错，密钥不进插件包。**

| 交付内容 | 状态 | 批次 |
|---|---|---|
| 声明归包，取代 `scripts/lib/` 里的手工键表 | 已交付 | 1 |
| 两个入口等价，认证模式必填，未声明的键报错 | 已交付 | 2 |
| 双向守卫、清单命令、模板校验与文档路由 | 已交付 | 5 |
| 小原的键由两个 JSON 展平为 9 个标量 | 已交付，见[企业配置单一声明与统一载体实施方案](2026-12-10-enterprise-config-single-source.md#75-步骤-5小原迁移) | 4 |
| 密钥经统一的交付清单进入系统凭据库 | 已交付，见[企业配置单一声明与统一载体实施方案](2026-12-10-enterprise-config-single-source.md#74-步骤-4密钥清单) | 3 |

已交付指实现与离线用例已写完并通过 §8 的检查；是否合入以仓库的合并记录为准，发布工作流尚未用新的映射实跑。批次 3 与批次 4 由企业配置单一声明与统一载体实施方案的步骤 4 与步骤 5 交付，与本节清单条目的不同之处和验证证据见那里，仍是草稿 PR。

不交付：

- 运行时进程环境变量的改名，见规范 §1.2。
- 现有 CI 变量的改名，小原的两个 JSON 键除外。
- 评审工具自己的 Secret。

基线的证据与它对实施的约束：

| 证据（基准为 `main` 的 `c56a1ca9`） | 对实施的约束 |
|---|---|
| 工作流映射 21 个 Secret 与 2 个 Variable，其中 IAM 只有 14 个键能经 CI 传入 | 开放 IAM 的 13 个键 |
| IAM 显式端点模式要求 `HELUO_IAM_AUTHORIZATION_ENDPOINT`、`HELUO_IAM_TOKEN_ENDPOINT`、`HELUO_IAM_JWKS_URI`，三者都不在 CI 名单 | 这三个键必须开放，否则 CI 只能出 Discovery 模式 |
| 桌面更新与登录页显示名只在环境来源下生成侧车文件 | 这两类输入需要支持配置文件 |
| 环境来源经 `configTextFromEnv` 按 14 个键的名单过滤；配置文件来源对未知键报 `CONFIG_UNKNOWN_KEY` | 环境来源改为检查全部 `HELUO_` 变量 |
| 制包器用 `iam.authMode ?? 'public'` 取认证模式 | 改为必填 |
| 用例只断言 CI 键是制包器认识的键；守卫只断言工作流引用的键在允许名单内 | 两处都换成双向断言 |
| Gitee 校验在制包器里是手工镜像；IAM 按字节绑定插件校验器 | Gitee 改为同一做法 |
| Gitee 的 5 个键只用于含 Gitee 行的历史组合包，企业底座没有 Gitee 行 | 不开放映射，员工包构建从两个入口都不读取 |
| 小原对两个 Secret 做 `JSON.parse`，令牌写入插件包内的 `private-environments.json` | 展平为标量键，令牌改走交付清单 |
| Nacos 的 5 个键属于技能管理器独立包，用例明确排除在员工构建之外 | 并入与否先裁定 |
| 配置文件模板手工维护，没有用例引用它 | 模板列出的键集合由检查器校验 |

## 2. 差距与动作

基线差距在本表编号为 B1 至 B10。规范 §2.3 的 G1 至 G3 是交付后仍然存在的差距，对应下表的 B5、B7 与 B10。

| 差距 | 实施动作 | 批次 | 状态 |
|---|---|---|---|
| B1 两个入口可配置的键不同 | 开放 IAM 的 13 个映射；桌面更新与显示名支持配置文件 | 2 | 已交付 |
| B2 显式端点模式无法经 CI 出包 | 开放三个端点键 | 2 | 已交付 |
| B3 环境来源对未知键不报错 | 环境来源检查全部 `HELUO_` 变量 | 2 | 已交付 |
| B4 认证模式缺省为 `public` | 改为必填 | 2 | 已交付 |
| B5 声明分散 | IAM、Gitee 与桌面壳的键归入各自包的声明；Nacos 与小原的 7 个键留在 `LEGACY_RELEASE_KEYS` | 1 | 部分交付 |
| B6 守卫单向 | 映射与声明双向相等，Secret 与 Variable 各自检查 | 1 | 已交付 |
| B7 小原用 JSON Secret | 展平为 9 个标量键，令牌走交付清单 | 3、4 | 已交付，由 PLAN-043 步骤 5 交付 |
| B8 模板手工维护 | 模板列出的键集合等于声明中配置文件接受的键 | 1 | 已交付 |
| B9 Gitee 校验是制包器里的镜像 | 导入插件校验器并按字节绑定 | 1 | 已交付 |
| B10 没有通用的密钥交付清单 | 密钥交付清单贯通安装器与凭据库 | 3 | 已交付，由 PLAN-043 步骤 4 交付 |

证据位置（基准提交）：`.github/workflows/release-bundle.yml` 的员工包作业与 Windows 桌面作业；`scripts/lib/release-config.mjs` 的 `RELEASE_CONFIG_KEYS` 与 `configTextFromEnv`；`scripts/lib/private-bundle.mjs` 的 `IAM_ENV_MAP`、`GITEE_ENV_MAP` 与 `buildConfig`；`scripts/lib/repo-rules.mjs` 的 `checkReleaseBundleWorkflow`；`tests/build-employee-package.test.mjs`；`tests/employee-skills-boundary.test.mjs`。

## 3. 裁定记录

批次 1、2、5 于 2026-12-09 按任务提出人的要求直接实施并提交草稿 PR。下表记录实施时对开工前事项的处理。标为待裁定的事项没有项目负责人的裁定，实现保持原有行为。

| 事项 | 实施时的处理 | 依据与状态 |
|---|---|---|
| 开工顺序 | 独立 PR，直接基于 `main` 实施 | 原建议是等包名重构 [#670](https://github.com/hrygo/heluo-forge/pull/670) 合入后从 `main` 开工；2026-12-09 任务提出人裁定不与 #670 叠加。两支改动同一批文件，后合入的一方需要对齐。#670 先合入（`78b742a9`，修正 `7cef92a1`），本 PR 随后 rebase 到 `main` 的 `50d01d46`：三个声明文件随改名落到 `packages/forge-core-iam`、`packages/forge-plugin-gitee` 与 `services/forge-desktop`，导入路径、独立工具链的文件清单与规范中的包名同步对齐。网络区域判定 [#779](https://github.com/hrygo/heluo-forge/pull/779)（`16a3c6b4`）与画像字段 [#852](https://github.com/hrygo/heluo-forge/pull/852)（`6e9c5102`）随后先合入，本 PR 再 rebase 到 `main` 的 `fa264dab`：#779 映射的两个网络区域键在 `scripts/lib/release-config.mjs` 随构建自身的输入声明，取值写进员工包的 `network-zones.json`，没有插件读取；处置见 §7，复验见 §8。研发套件伴随包 [#857](https://github.com/hrygo/heluo-forge/pull/857)（`d2e22990`）随后先合入，本 PR 再 rebase 到 `main` 的 `d2e22990`：#857 让工作流读取仓库变量 `HELUO_COMPANION_NPM_REGISTRY`，本 PR 的守卫要求工作流读取的变量都在声明之内，文本合并后 `check:repo` 报它不在配置清单里。它是内网 npm 源的地址，2026-12-10 任务提出人裁定按规范 §3.3 改为环境 Secret：键在 `scripts/lib/release-config.mjs` 随构建自身的输入声明为私有配置，工作流改读 Secret，构建自身的输入因此可以是 Secret；处置见 §5 与 §7，复验见 §8 |
| 规范的审核 | 规范以草案随实现一同提交，审核与批准待定 | 原建议是批次 1 开工前完成审核；没有等待 |
| IAM 的 13 个键是否开放给 CI | 全部开放为可选键，均为私有配置 | 采用原建议 |
| Gitee 的 5 个键是否开放给 CI | 不开放；声明为不进 CI 并写明原因，员工包构建从两个入口都不读取 | 基线核验的更正：这些键只用于历史组合包，开放后 CI 也用不上 |
| 桌面更新与登录页显示名是否支持配置文件 | 支持，侧车文件在两个入口都生成 | 采用原建议 |
| Nacos 的键是否并入员工构建 | 不并入；保留为技能管理器独立包的输入与排除用例 | 任务提出人 2026-12-10 裁定不并入员工构建。交付方式不变，[Nacos 技能契约](../contracts/nacos-skills.md)已确认的预置要求保持 |
| 配置文件模板是否改为生成物 | 保持手工维护说明文字，键集合由 `check-template` 与 `check:repo` 校验 | 与原计划不同，原因见 §4.1 |
| 小原的 10 个 Secret 由谁、何时录入 | 未涉及 | 批次 4 开工前裁定 |

关联在途工作：#437 涉及客户端密钥交付文件的加密，与批次 3 相关；#405 涉及凭据环境的统一，与批次 4 相关。

## 4. 批次

### 4.1 批次 1：声明归包

目标是规范 §4 与守卫 R1、R3。状态：已交付；小原与 Nacos 的键未归包，见 B5。

- [x] IAM、Gitee 与桌面壳各自的包内新增 `src/private-config.mjs`，导出 `PRIVATE_CONFIG`；统一构建的输入与员工包的网络区域入口在 `scripts/lib/release-config.mjs` 声明，后者没有插件读取。Nacos 与小原的 7 个键留在 `LEGACY_RELEASE_KEYS`。
- [x] `scripts/lib/release-config.mjs` 与 `scripts/lib/private-bundle.mjs` 改为从声明读取，删除 `IAM_ENV_MAP`、`GITEE_ENV_MAP` 与 `RELEASE_CONFIG_KEYS` 的手工表；`NACOS_ENV_MAP` 作为工具侧名单的来源保留。
- [x] Gitee 校验改为导入插件校验器并按字节绑定，去掉制包器里的镜像常量。
- [x] `scripts/env-contract.mjs` 提供 `report` 与 `check-template`。
- [x] 模板保持手工维护，列出的键集合等于声明中配置文件接受的键，由 `check:repo` 校验。
- [x] `checkReleaseBundleWorkflow` 的单向包含改为映射与声明双向相等，Secret 与 Variable 各自检查。
- [x] `tests/build-employee-package.test.mjs` 的两条单向断言换成双向断言；`tests/check-repo.test.mjs` 覆盖删去一条映射、映射一个未声明的键、漏读一个 Variable。
- [x] 独立制包工具链的文件清单带上校验器与声明文件。

模板没有改为生成物：模板里每条键的说明包含取值来源与相互约束，超出声明的一句话用途。键集合的漂移由检查器拦下，效果与生成物相同。

验证：`pnpm check`；对真实的工作流与模板逐个做六种变异，守卫全部报错后逐字节还原，见 §8。

回退：整批回退。已发布 tag 的重建使用该 tag 提交上的工作流与脚本，不受影响。

### 4.2 批次 2：两个入口等价

目标是规范 §5.3 与 §5.4。状态：已交付。

- [x] 环境来源检查环境中全部 `HELUO_` 而非 `HELUO_FORGE_` 的变量，未声明即报 `CONFIG_UNKNOWN_KEY`。
- [x] `HELUO_IAM_AUTH_MODE` 改为必填。显式 `public` 不把 `authMode` 写进补丁，产物与原来缺省时一致。
- [x] 工作流开放 IAM 的 13 个键，均为可选的私有配置。Gitee 的键不开放。
- [x] 桌面更新与登录页显示名支持配置文件入口，侧车文件在两个入口都生成；取值不合法时在第一份制品产出之前拒绝。
- [x] 网络区域入口同样支持配置文件入口，`network-zones.json` 在两个入口都生成；只给一个入口时在构建前按键名拒绝。
- [x] `HELUO_IAM_CLIENT_SECRET_FILE` 在声明中写 `ci: false` 与原因。
- [x] Nacos 的键保留为技能管理器独立包的输入，员工包构建的排除用例保留。
- [x] 配置文件模板补上桌面壳的 5 个键；发布 SOP 改正认证模式的说明，并指向清单报告。

验证：`pnpm check`；用例覆盖环境来源放入未声明的键、认证模式缺失、显式端点模式只靠环境来源出包、桌面侧车文件与网络区域规则从配置文件生成。

回退：整批回退。GitHub 环境里已有的 Secret 与 Variable 不用改动，旧工作流继续读取原来的键。

### 4.3 批次 3：密钥交付清单

目标是规范 §5.5。状态：已交付，由企业配置单一声明与统一载体实施方案的步骤 4 交付（草稿 PR 待审，目标机未验）。它改动安装器、桌面首启、站点包与草稿终检，并改变凭据库的写入归属。下列条目是立项时的清单；清单的文件名与标志以那一实施方案 §5.4 为准，其中 Nacos 一条不在步骤 4 的范围内。

- [ ] 员工包增加密钥交付清单 `heluo-secrets-delivery/1`；IAM 客户端密钥的现有流程并入，绑定信息保留。
- [ ] 安装器对清单中的每条记录写入系统凭据库并删除文件。
- [ ] 密钥标志贯通站点资格、Linux 打包、桌面回执与草稿终检。
- [ ] 制包自检：密钥取值的字节不出现在补丁与 tarball 中，tarball 内没有密钥文件。
- [ ] Nacos 的 5 个键归入技能管理器的声明，取代 `NACOS_ENV_MAP`；账号密码的交付方式与 [Nacos 技能契约](../contracts/nacos-skills.md)已确认的预置要求一并核对。

验证：`pnpm check`；按 `verify-app-regressions` 技能复测员工包首启与首次企业登录，结果与批次前一致。

回退：整批回退；已写入凭据库的记录保留，不随回退删除。

### 4.4 批次 4：小原迁移

目标是规范 §3.2 与 §6.2。状态：已交付，由企业配置单一声明与统一载体实施方案的步骤 5 交付（草稿 PR 待审，目标机未验）。依赖批次 3 的交付清单。下列条目是立项时的清单，有四处以那一实施方案 §7.5 为准：键是 9 个而不是 10 个，`DEFAULT_ENVIRONMENT` 随 #893 取消，用哪个环境由安装区域决定；这些键映射给员工包作业而不是 Windows 桌面作业；连接信息写进统一配置文件的 `xiaoyuan` 段而不是补丁行；只有 Windows x64 的桌面载荷带小原插件。

- [ ] 在小原的声明中登记 10 个标量键：每个环境的 `API_BASE_URL`、`BROKER_URL`、`PULSAR_NAMESPACE`、`PULSAR_TOKEN`，加 `DEFAULT_ENVIRONMENT` 与 `BOT_NAME`。
- [ ] Windows 桌面作业改为映射这 10 个键；`scripts/stage-desktop-payload.mjs` 与 `scripts/build-employee-package.mjs` 改为逐字段校验，取代 `JSON.parse`。
- [ ] 两个令牌键登记为密钥，经批次 3 的清单交付；连接信息写入 `heluo-xiaoyuan` 补丁行。
- [ ] 插件改为经 `ctx.credentials` 按引用读取令牌，删除 `private-environments.json` 与启动时导入。
- [ ] 未配置任何小原键时不带小原；配置了任一键时，8 个必填键必须齐全。
- [ ] 小原通道契约与模块设计同步字段形态。

验证：`pnpm check`；全新终端安装后确认已安装目录没有密钥文件，小原两个环境可用；升级安装后确认令牌可读。

回退：整批回退。回退后终端读不到按新引用写入的令牌，需要随包重新交付旧结构。

### 4.5 批次 5：守卫收尾与文档

状态：已交付。

- [x] 守卫 R2、R4、R7 及正反向用例，在 `tests/env-contract.test.mjs`；R1 与 R3 随批次 1 落地。
- [x] 规范 §1.3 的状态表按实际落地更新。
- [x] `AGENTS.md` 的路由、`CONTRIBUTING.md` 的检查命令表、DSH 插件高阶规范的复核清单各加一条。

## 5. 切换与运维

| 对象 | 动作 | 时点 |
|---|---|---|
| GitHub 环境里已有的 Secret 与 Variable | 键名不变，不用改动 | 无 |
| `HELUO_IAM_AUTH_MODE` | 认证模式改为必填。`release-bundle` 环境里已保存这一项，见 §8 | 无 |
| 新增开放的 13 个 IAM 键 | 企业需要时才录入，均为可选；不录入不影响构建 | 合入后按需 |
| 发布机配置文件 | 显式写出认证模式；需要更新源、自定义登录页名称或网络区域判定时补对应的键 | 合入后首次制包前 |
| 网络区域的两个 Secret | #779 映射的 `HELUO_NETWORK_ZONE_DEV_DOP` 与 `HELUO_NETWORK_ZONE_OFFICE_DOP` 尚未保存在 `release-bundle` 环境，见 §8。不保存时两者为空，包内没有判定规则，安装器不做网络判定；需要时由管理员录入，两个同时给出 | 按需 |
| `HELUO_COMPANION_NPM_REGISTRY` | #857 让工作流从仓库变量读取伴随包的 npm 源。内网地址按规范 §3.3 存为 `release-bundle` 环境的 Secret，工作流改读 Secret。仓库里没有保存过同名的仓库变量，见 §8；需要伴随包时由管理员录入，不录入时产物不含可选的伴随包 | 按需 |
| 旧 tag 重建 | 旧 tag 使用其提交上的工作流与脚本，不受影响 | 持续 |
| 小原与密钥交付 | 本次不变；切换动作在批次 3、4 开工前补充 | 批次 3、4 开工前 |

## 6. 验收

| 角色 | 入口 | 动作 | 预期 | 状态 |
|---|---|---|---|---|
| 仓库维护者 | `pnpm check` | 删去工作流中任一映射行 | 失败并指出缺失的键 | 反向用例与变异验证覆盖 |
| 仓库维护者 | `pnpm check` | 映射一个未声明的键 | 失败 | 反向用例与变异验证覆盖 |
| 发布工程师 | 本地制包演练 | 配置文件写入未声明的键 | `CONFIG_UNKNOWN_KEY` | 离线用例覆盖 |
| 发布工程师 | 本地制包演练 | 不给出 `HELUO_IAM_AUTH_MODE` | 构建失败 | 离线用例覆盖 |
| 发布工程师 | 发布工作流 | 只用 CI 变量配置 IAM 显式端点模式 | 出包成功 | 环境来源有离线用例；工作流实跑待验 |
| 审计 | 制包自检 | 检查 IAM 客户端密钥的取值 | 不出现在补丁与 tarball 中 | 离线用例覆盖；其余密钥随批次 3 |
| 普通员工 | 全新终端安装 | 安装完成后检查 | 已安装目录没有密钥文件，小原可用 | 待批次 3、4 |

## 7. 风险与未核实项

| 项 | 影响 | 处置 |
|---|---|---|
| 发布工作流未实跑 | 新增的 13 行映射与环境来源的拒绝逻辑只有离线用例证明 | 首次用新工作流出包时核对回执列出的键名；失败时按点名的键处理 |
| Secret 的取值不可读 | 已保存的取值是否有效不知道 | 出包前由管理员对照 `report` 的输出盘点名称 |
| 认证模式改为必填 | 依赖缺省值的现有配置文件会失败 | 属于预期；模板、SOP 与用例同步，报错点名该键 |
| 开放更多映射键 | 每个映射把一个 Secret 交给构建步骤 | 只开放 IAM 的 13 个键，均为私有配置，不含密钥 |
| 与 #670 改动同一批文件 | #670 给包和目录改名，已先合入 | 已处理：本 PR rebase 后带上改名，三个声明文件落到新路径，导入路径、独立工具链的文件清单与文档中的包名已同步；rebase 后复跑 `pnpm check`，见 §8 |
| 与 #779 改动同一批文件 | #779 给工作流映射与制包脚本加了两个网络区域键，已先合入。只做文本合并时这两个键没有声明：环境来源会以 `CONFIG_UNKNOWN_KEY` 拒绝 CI 的制包，工作流守卫与模板校验也会报错 | 已处理：两个键在 `scripts/lib/release-config.mjs` 随构建自身的输入声明，键清单从声明派生，映射守卫、环境来源的未知键检查与模板校验随之覆盖；配置文件入口同样给出。复验见 §8 |
| 与 #857 改动同一批文件 | #857 让工作流读取仓库变量 `HELUO_COMPANION_NPM_REGISTRY`，已先合入。只做文本合并时这个键没有声明：`check:repo` 报工作流引用了配置清单之外的变量，映射守卫的用例失败 | 已处理：键在 `scripts/lib/release-config.mjs` 随构建自身的输入声明为私有配置，工作流改读环境 Secret；这是任务提出人 2026-12-10 的裁定，见 §3。复验见 §8 |
| #852 把 `email` 加为合法的画像键 | 用例中以 `email` 作未知键的反例不再被拒绝 | 已处理：反例改为 `dept` |
| 规范未经审核 | 实现与草案同时变动 | 规范保持草案，审核与批准待定；评审时一并核对 §10 的待确认项 |
| 宿主合并多层补丁的顺序未在上游源码核对 | 规范 §6.1 的三层遮盖顺序依据仓库内文档与用例 | 实机验证时补充证据 |

## 8. 证据

| 验证 | 命令与范围 | 结果 |
|---|---|---|
| 基线 | `pnpm check`，`main` 的提交 `c56a1ca9` | 7373 条用例：7334 通过、39 跳过、0 失败，88 秒 |
| 改动后全量 | `pnpm check`，基于 `main` 的任务分支 | 7390 条用例：7351 通过、39 跳过、0 失败，87 秒；静态检查全部通过 |
| 对齐 #670 后的全量 | `pnpm check`，rebase 到 `main` 的 `50d01d46` 的任务分支 | 7485 条用例：7446 通过、39 跳过、0 失败，101 秒；静态检查全部通过 |
| 对齐 #779 与 #852 后的全量 | `pnpm check`，rebase 到 `main` 的 `fa264dab` 的任务分支 | 7563 条用例：7523 通过、40 跳过、0 失败，测试 90 秒；静态检查全部通过 |
| 对齐 #857 后的全量 | `pnpm check`，rebase 到 `main` 的 `d2e22990` 的任务分支 | 7589 条用例：7549 通过、40 跳过、0 失败，96 秒；静态检查全部通过 |
| 守卫的变异复验（对齐 #670 后） | 改动真实的 `release-bundle.yml` 与配置文件模板共十处，运行 `node scripts/check-repo.mjs` 与 `node scripts/env-contract.mjs check-template`，随后逐字节还原：删去一条映射、映射未声明的键、映射不进 CI 的 Gitee 键、映射只走配置文件的键、停止读取或读取未声明的 Variable、模板漏列、列未声明的键、重复列出、列出尚未归包的键 | 十处全部报错。缺少映射、Variable 与模板的问题点名键名；映射未声明的 Secret 只点名行号 |
| 守卫与用例的变异复验（对齐 #779 后） | 暂时去掉两个网络区域键的声明，即只做文本合并的结果，运行 #779 的用例与 `node scripts/check-repo.mjs`；对真实的 `release-bundle.yml` 删去一条网络区域映射行、把映射的 Secret 改成拼错的名字，运行 `node scripts/check-repo.mjs`；随后逐字节还原 | 不声明时 #779 的用例失败，`check:repo` 报工作流映射了声明之外的 Secret、模板列出无声明的键；删去映射行报缺少该键的映射，拼错名字报映射了声明之外的 Secret 并点名行号 |
| 守卫的变异复验（对齐 #857 后） | 对真实的 `release-bundle.yml` 与 `scripts/lib/release-config.mjs` 改动五处，运行 `node scripts/check-repo.mjs`，随后逐字节还原：把映射行改回仓库变量、删去映射行、拼错 Secret 名、在映射行之外再读一次同名变量、不声明这个键 | 五处全部报错。改回仓库变量、读取清单之外的变量与缺少映射点名键名；拼错名字与不声明只点名行号 |
| 守卫的变异验证 | 逐个改动真实的 `release-bundle.yml` 与配置文件模板，运行 `node scripts/check-repo.mjs` 与 `node scripts/env-contract.mjs check-template`，随后逐字节还原 | 六种变异全部报错并点名键名 |
| 清单 | `node scripts/env-contract.mjs report` | 已声明 42 个键，工具侧名单 7 个，CI Secret 36 个，CI Variable 2 个 |
| GitHub 配置 | `gh secret list --env release-bundle`、`gh secret list`、`gh variable list`，只读名称 | 环境里保存了 17 个 Secret，其中 15 个在映射清单内，含 `HELUO_IAM_AUTH_MODE`，另 2 个是小原的键；#779 映射的两个网络区域 Secret 尚未保存；两个 Variable 在仓库级 |
| 清单（对齐 #857 后） | `node scripts/env-contract.mjs report` | 已声明 43 个键，工具侧名单 7 个，CI Secret 37 个，CI Variable 2 个 |
| GitHub 配置（对齐 #857 后） | `gh secret list --env release-bundle`、`gh variable list`，只读名称 | 环境里仍是 17 个 Secret。`HELUO_COMPANION_NPM_REGISTRY` 既不在环境 Secret 里，也不在仓库变量里，需要伴随包时由管理员录入 |
| 评审整改（#784 评审的四项 Major） | 三条新用例先在未修版本上运行，再在修复后运行；真实仓库运行 `node scripts/check-repo.mjs` 与 `node scripts/env-contract.mjs check-sync`；`pnpm check` | 三条用例在未修版本各因原缺陷失败，修复后通过。命令放在含空格与中文的路径下，修复前 `report` 与 `check-sync` 没有输出、退出码为 0，修复后 `report` 输出 182 行，`check-sync` 报映射块一致。`src/` 嵌套目录下的直读修复前不报，修复后点名；放宽后的 R7 在真实仓库多扫 43 个嵌套文件，没有直读。注释行修复前被当成映射与内联展开，修复后不计，注释掉的变量映射改报未读取。把已声明的密钥映射到别的变量名，修复前只报映射块不符，修复后点名。Windows 未实跑。`pnpm check` 7790 条用例：7746 通过、44 跳过、0 失败，测试 111 秒；静态检查全部通过 |
| 发布工作流 | 未触发 | 待验 |
