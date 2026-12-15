# @heluo/forge-plugin-egm

状态：可用

> 关联设计：[EGM 随包技能插件详细设计](../../docs/design/plugins/forge-egm.md) · 关联规范：[DSH 插件高阶规范](../../docs/engineering/dsh-plugin-conventions.md) · 关联问题：[Issue #992](https://github.com/hrygo/heluo-forge/issues/992)

`@heluo/forge-plugin-egm` 将上游 [google/elephant-goldfish-model](https://github.com/google/elephant-goldfish-model)（Apache-2.0）由仓库 lock 固定 commit 与归档摘要，在员工包构建期下载、校验并打包进 `upstream/` 快照目录，并在运行时通过 DSH `skills.registerProvider('egm')` 提供完整 9 个 EGM 技能及 `agents/`、`resources/`、`docs/` 资源。

## 运行边界

- **只读包内快照**：运行时不联网、不执行 `git clone`、不读取 `~/.dsh/egm`，也不向 `~/.dsh/skills` 复制文件。
- **双网通用且无独立配置**：不声明企业配置键或密钥，不依赖企业网关或 Nacos 服务。
- **优先级与调用策略**：provider `rank` 为 `600`，项目技能（`100/200`）与用户个人技能（`400/500`）优先覆盖同名条目；只有 `/egm` 路由器可被模型自动加载（`modelInvocable: true`），自然语言请求可触发 EGM，8 个专项仍保持上游仅用户显式 `/egm-*` 调用（`modelInvocable: false`）。只输入 `/egm` 或自然语言请求 EGM 且未指定流程、action argument、活动工作流时，router-only 默认提示使用 `egm-lite`。
- **准入失败即拒绝（fail-closed）**：若包内 `upstream/` 快照缺失、结构不完整或校验失败，插件抛出 `EgmSnapshotError` 并拒绝注册。

## 目录结构

- `src/snapshot.mjs`：YAML frontmatter 解析、相对链接核验与 `upstream/` 快照准入校验。
- `src/provider.mjs`：`egm` provider 构造、`resourceBase` 映射与 DSH 适配提示拼接。
- `src/index.mjs`：Cordis Host 装配入口（`inject: ['skills']`，幂等注册与 `ctx.effect` 回收）。
- `docs/dsh-adapter.md`：随包分发的 DSH 适配手册。
- `docs/DETAIL.zh.md` / `docs/DETAIL.md`：面向终端用户的中英文插件详情页。
- `upstream/`：仅在构建员工包出包 TGZ 时注入，不作为上游源码副本提交到本仓库。

## 验证与未验项

- 本地可运行 `node --test packages/forge-plugin-egm/test/*.test.mjs`。隔离 DSH Host 测试必须显式设置 `DSH_HOST_PROBE_REQUIRED=1`：`DSH_HOST_PROBE_REQUIRED=1 node --test tests/forge-egm-host.test.mjs`，并使用与 `.dsh-version` 相同的 DSH 可执行（`DSH_BIN` 或可发现的 `dsh`）；未设置时该套件为声明性跳过，不算实测。
- 真实 `v*` tag 构建及四端目标机实机安装/升级验收见[设计文档实现与验证记录](../../docs/design/plugins/forge-egm.md#实现与验证记录)。
