# Coremail 集成验证记录

验收判据见[详细设计](../coremail-bundled-activation.md)与[实施计划](../../plans/2026-12-01-coremail-bundled-activation.md)。

## 公开仓发布隔离

公开 tag 工作流固定为 `rehearsal`。员工、独立插件、macOS、Windows 和两个 Linux 作业在各自 runner 回读最终文件。可信步骤通过 GitHub job output 传递回执摘要。回执绑定仓库、tag、源提交、运行及重跑号、作业、说明摘要和每项资产的名称、格式、目标、字节数及 SHA-256。

仓库检查拒绝公开工作流引用 `HELUO_COREMAIL_REPOSITORY_URL` 或 `HELUO_COREMAIL_PROBE_URL`。回归覆盖发布与普通工作流的点号和括号访问。私有环境的实际变量设置、受控选版及 profile 注入属于 S1 取证。

员工闭包逐项核对清单和摘要，并验内嵌 tarball、包体闭包与源码。桌面回读检查安装容器中的员工闭包和 ASAR 成员。独立插件作业先核对下载的员工 ZIP 与同一次运行的员工资产摘要。上传进程持有校验过的字节快照，收到无效回执或实物差异时在首个 API 请求前拒绝，并在有效回执后解析远端 tag 指向的提交。

```sh
node --test tests/upload-draft-release.test.mjs tests/extract-plugin-assets.test.mjs tests/check-repo.test.mjs tests/public-release-seal.test.mjs tests/stage-desktop-payload.test.mjs
pnpm check:repo
```

本机验证覆盖员工 ZIP、独立包闭包、通过 7-Zip 回读的目录 ZIP，以及 `hdiutil` 对合成 DMG 的只读挂载、回读和卸载。合成场景覆盖无回执、错渠道、混装、嵌套受限件、清单摘要变化、ASAR 受限成员、同尺寸资产替换和远端 tag 移动。Linux CI 用 `dpkg-deb` 生成两种架构的合成样件；目标 runner 的实际 DMG、NSIS、DEB 发布作业及真实受控制品放行仍按各自环境取证。

## DSH S0 样机

2026-12-01 在 macOS arm64 上使用从仓库 `.dsh-version` 和 `.node-version` 读取的锁定版本复跑。宿主为官方 DSH `0.2.2-rc.5`，Node 为 `24.21.0`。样机使用两个临时 DSH home，分别初始化 `web` 和基于 web 模板的 `heluo-desktop`。每个 profile 以同一真实 DSH 进程和同一 `workspace-write` Agent 完成整组验证。样机使用合成资源和持有权。

```sh
node scripts/probe/run-coremail-s0.mjs "$(command -v dsh)"
```

两个 profile 均通过，命令退出码为 0。每相位读取 Host 工具注册表、真实工具派发、资源结果及 Host 的 Client boot graph。

| 相位 | Host 资源 | 工具可见及持有者派发 | Client boot graph |
| --- | --- | --- | --- |
| 休眠 | 404 | 关闭 | 缺席 |
| 启用 | 200 | 可见且派发成功 | 已发布 |
| 撤回 | 404 | 关闭 | 已撤回 |
| 部分挂载失败并补偿 | 404 | 关闭 | 已撤回 |

- `ctx.loader.create` 使用内存 root 条目，`ctx.loader.remove` 回收条目。样机校验 `package.json`、`cordis.yml`、`cordis.patch.yml` 前后 SHA-256 一致。
- 原生禁用哨兵从 `pluginManager.listPlugins()` 回读为禁用，且未执行。另一 Agent 的工具派发与撤回前保存的处理器调用被拒。两次合成持有权均收到释放回执。
- 在隔离副本删去 Loader 回收操作后，真实宿主返回 403，样机因撤回判据要求 404 而失败。
- 当前证据覆盖 Host 侧 Client 图。浏览器 SSE 与 Client effect 注销、安装后 Forge Desktop 壳、真实 Coremail 接口及跨设备行为分别验收。
