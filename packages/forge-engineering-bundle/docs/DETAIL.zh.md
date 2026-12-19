# 研发套件

适用于小原 Work 桌面应用的可选研发工作台，集成 DevOps 变更、Gitee 代码托管和 Issue 交付。启用套件前，请在同一 profile 安装并启用精确匹配的「企业底座」；不需单独安装 IAM。

## 主要功能

- **企业研发工具**（`设置 → 企业研发工具`）：统一查看 DevOps 与 Gitee 工具连接状态并管理参数。
- **DevOps 与 Gitee 协同**：支持变更查询、仓库与 Issue/PR 检索、评审辅助及受控提交。
- **问题交付 Skill**（`enterprise-issue-delivery`）：在对话中辅助完成单 Issue 核实与交付验证。
- **内网浏览器自动化 Skill**（`enterprise-browser-automation`）：在已配置企业 npm 源的 Windows、macOS 或 Linux 主机上，按当前 OS 的平台预设引导检查 pnpm 源、按需安装 `playwright-core` 并用系统 Edge/Chrome 做浏览器级自动化；不替代 CUA，不改变平台准入。

## 使用方式

1. 在匹配底座已挂载的 profile 打开 **设置 → 插件**，启用「研发套件」。
2. 前往 **设置 → 企业研发工具** 查看 DevOps 和 Gitee 的就绪状态。
3. 查询 DOP「我的变更」前，先在 **设置 → 企业账号** 登录。本机 CLI 登录或业务 Token 仅用于下游服务认证，不能替代员工会话；经授权可在工具面板加密托管 Token，不改动本机 CLI 配置。
