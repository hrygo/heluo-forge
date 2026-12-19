---
name: browser-automation
description: 在已配置企业 npm 源的内网 Windows、macOS 或 Linux 主机上，用 playwright-core 与系统 Edge/Chrome 完成浏览器级自动化。用户要求打开、操作或核验指定网页，或点名 browser-automation / enterprise-browser-automation 时使用；先检查 pnpm registry，再按平台预设安装锁定版本并做冒烟，不绕过来源与登录边界。
---

# 内网浏览器自动化（playwright-core）

用浏览器级接口（DOM、网络、截图、下载）完成内网页面任务；适用于不能使用 CUA 或更适合在宿主内做结构化操作的 Windows、macOS、Linux 主机。默认只走一条最小链：**企业 npm 源 → `playwright-core` → 系统 Edge/Chrome（Linux 可为系统 Chromium）**。

## 何时使用

- 用户明确要求在一个内网浏览器里打开、操作、采集或核验指定页面。
- 能用 `web_fetch` 或内部 HTTP API 完成的只读任务优先走既有工具。
- 不用于绕过登录、访问控制或验证码；不读取用户日常浏览器 profile 或 Cookie；不访问公网依赖源。

**可见不等于授权；安装依赖和启动浏览器前要有用户的明确同意。** 本技能只提供步骤，不注册浏览器工具，不改变 `ui-cua` 的平台准入。本版只含 `playwright-core` + 系统浏览器：Puppeteer 与 Chrome DevTools 不在本技能范围内，不要顺手引入。

## 平台预设

先确认宿主机操作系统，只读对应的一份平台参考并照其命令执行：

| 平台 | 平台细节 |
|---|---|
| Windows 10/11 x64 | [Windows 预设](references/windows.md)：PowerShell、`node.exe`、`%LOCALAPPDATA%`、系统 Edge/Chrome |
| macOS（x64 / arm64） | [macOS 预设](references/macos.md)：zsh/bash、`bin/node`、`~/Library/Application Support/heluo-forge/browser-automation`、`/Applications` 内的 Edge/Chrome |
| Linux（x64 / arm64） | [Linux 预设](references/linux.md)：bash、`bin/node`、`${XDG_STATE_HOME:-$HOME/.local/state}/heluo-forge/browser-automation`、系统 Chrome/Chromium/Edge |

不要跨平台共用路径或命令；如宿主系统不在上表，停止并报告。

## 依赖与短路

按顺序检查。任一项不满足就停下，说明缺什么，不要用「应该可以」继续：

1. 当前系统命中上面的一个平台预设，且有对应的 shell 工具。
2. 找得到随包 Node 与 pnpm（第 1 步）。
3. pnpm registry 是企业源（第 2 步）；不确定时先停下。
4. 源里有 `playwright-core` 的精确版本（第 3 步）。
5. 系统 Edge、Chrome 或平台参考中列出的 Chromium 可启动（第 4 步）。

## 1. 找到随包 Node 与 pnpm

`DSH_PRIMARY_RUNTIME` 在 Forge 桌面壳内指向随包的 `primary-runtime` 目录。Windows 的 Node 是 `dependencies\node\bin\node.exe`，macOS / Linux 是 `dependencies/node/bin/node`；pnpm 入口三个平台都是 `dependencies/pnpm/bin/pnpm.mjs`。完整定位命令见对应平台参考：

- Windows：`$env:DSH_PRIMARY_RUNTIME`、PowerShell 的 `Join-Path` 和 `Test-Path`；
- macOS / Linux：`${DSH_PRIMARY_RUNTIME}` 与 `.../dependencies/node/bin/node`、`.../dependencies/pnpm/bin/pnpm.mjs`，用 `-x`、`-f` 检查存在。

若变量为空，尝试 PATH 上的 `node`（macOS/Linux 亦可 `command -v`）与 `pnpm` 并记录实际使用的绝对路径；找不到就停，不自行安装 Node。始终用找到的 Node 执行 pnpm 入口。

## 2. 在专用工作目录中检查 pnpm 的 registry（必须先做）

先按平台参考定义并创建专用工作目录 `$dir`，**进入该目录后**再检查 **`pnpm config get registry`**（POSIX：`"$node" "$pnpm" config get registry`；PowerShell：`& $node $pnpm config get registry`）。`pnpm` 会按当前目录读取 `.npmrc`：在仓库里检查、再切到 `$dir` 安装，可能得到不同的源。后文的 `view` 与 `add` 也必须在同一个 `$dir` 内执行；中途换过目录就回到 `$dir` 重新检查。

- 为空、或仍是 `https://registry.npmjs.org/` 等公网默认源：**不要安装任何包**。把对应平台参考中的 `pnpm config set registry` 命令交给用户执行（地址由用户/IT 给出，技能不猜、不写死），等用户确认设置完再继续。
- 需要认证时，由用户在本机终端完成 npm 凭据配置；**不要向用户索要 token，也不要写进命令行、技能、日志或截图**。
- 缺源时只把命令交给用户，不要由 agent 自行改全局 pnpm 配置。registry 是用户确认过的企业源，才继续。

## 3. 只读确认包，再从企业源装精确版本

仍在上面的同一专用工作目录 `$dir` 中，先执行 `view playwright-core@<精确版本> version`（具体引用语法见平台参考）。只读探测失败时先区分：网络错、认证错、版本不存在。然后在该**专用工作目录**（不在仓库里、不提交）安装：

- Windows：`%LOCALAPPDATA%\heluo-forge\browser-automation`；
- macOS：`~/Library/Application Support/heluo-forge/browser-automation`；
- Linux：`${XDG_STATE_HOME:-$HOME/.local/state}/heluo-forge/browser-automation`。

```powershell
# Windows：先按 Windows 预设的说明进入 $dir
& $node $pnpm add playwright-core@<精确版本> --save-exact --ignore-scripts
```

```bash
# macOS / Linux：$node 与 $pnpm 已按平台参考设为绝对路径
cd "$dir" && "$node" "$pnpm" add playwright-core@<精确版本> --save-exact --ignore-scripts
```

- 以上 `view`、`add` 都必须在已验证 registry 的同一 `$dir` 内执行；目录内 `package.json` 的种子写法与版本核对见对应平台参考。
- 版本要**精确锁定**并经用户/IT 认可；技能不写死会过期的版本号。
- 只装 `playwright-core`。**不要**装完整 `playwright`、**不要**跑 `playwright install` / `pnpm exec playwright install`，不要从公网 CDN 或 GitHub 下浏览器；也不要并行装 Puppeteer 或 Chrome DevTools。
- 源里没有该包或版本，报给用户/IT，不换公网源。

## 4. 用系统浏览器做冒烟

先按平台参考定位系统浏览器（Windows / macOS 通常有 Edge 或 Chrome；Linux 可为 Chrome、Chromium 或 Edge）。用专用目录内的 `smoke.mjs` 启动**无头**系统浏览器并打开本地内容，必须拿到 title、DOM 文本与截图才算成功：

```js
import { chromium } from 'playwright-core';

const [browser, shot] = process.argv.slice(2);
if (!browser || !shot) throw new Error('usage: node smoke.mjs <channel|executablePath> <screenshot>');
const launch = browser.includes('/') || browser.includes('\\')
  ? { executablePath: browser }
  : { channel: browser };
const browserInstance = await chromium.launch({ ...launch, headless: true });
try {
  const page = await browserInstance.newPage({ viewport: { width: 1366, height: 900 } });
  await page.setContent('<title>heluo browser smoke</title><h1>ok</h1>');
  const title = await page.title();
  const heading = (await page.locator('h1').textContent())?.trim();
  if (title !== 'heluo browser smoke') throw new Error(`unexpected title: ${title}`);
  if (heading !== 'ok') throw new Error(`unexpected heading: ${heading}`);
  await page.screenshot({ path: shot });
  console.log(JSON.stringify({ title, heading, shot }));
} finally {
  await browserInstance.close();
}
```

- Windows / macOS 的 Playwright `channel` 用 `'msedge'` 或 `'chrome'`；Linux 优先传检测到的浏览器绝对路径（`executablePath`），`channel` 只在平台参考确认可用时传。`channel` 或路径必须来自实际检测，不要猜；标准安装的 Edge/Chrome 优先用 `channel`，其它路径用 `executablePath`。
- 启动报「Executable doesn't exist」或版本不兼容就停下报告，不要回头下载浏览器。Linux 缺系统库、显示/沙箱或 AppArmor/SELinux 阻止时同样报告 blocked，**不要默认加 `--no-sandbox`**。

## 5. 真实页面与登录态

- 冒烟通过后才打开用户指定的内网 URL；`page.goto` 设超时，失败先报告现象，不盲目重试。
- 需要登录态时，用 `chromium.launchPersistentContext(profileDir, { channel: 'msedge', headless: false })` 弹出可见窗口（Linux Chromium 用对应 `executablePath`），让用户自己完成 SSO / 2FA / 验证码；**不要把密码或验证码放进对话**。
- `profileDir` 是本次自动化专用（放在上面平台参考的专用目录下），**不复用**用户日常 Chrome/Edge 的 profile 或 Cookie 数据库；不导出、不打印 `storageState`、Cookie 或 token。
- 操作完成后 `context.close()` / `browser.close()`；只关自己启动的实例，不结束其它浏览器进程。

## 6. 证据与汇报

- 成功要给出：实际 `node`/`pnpm` 路径、registry host（不写凭据）、锁定的 `playwright-core` 版本、浏览器 `channel` 或 `executablePath`、`title`、截图路径和一小段确实读到的 DOM 文本。
- 失败要给出：失败步骤、脱敏后的错误摘要、下一步；不可用就写 blocked。
- 不要把「安装成功」当作「页面自动化成功」，也不要把「工具存在」当作已授权访问。

## 失败对照

| 现象 | 处理 |
|---|---|
| `DSH_PRIMARY_RUNTIME` 为空 / 找不到随包 Node 或 `pnpm.mjs` | 按平台参考找 PATH 上的 node/pnpm；没有就停 |
| `config get registry` 为空或公网地址 | 给用户对应平台的设置命令，等设置完再继续 |
| `E401` / `E403` / 认证错误 | 请用户配置凭据；不索要、不记录 token |
| `E404` / 版本不存在 | 报告包名和版本给 IT，不换源 |
| 浏览器可执行文件不存在 | 按平台参考查 Edge/Chrome/Chromium，仍无就停 |
| `page.goto` 超时 / 证书 / IAM 拒绝 | 报告 URL 与错误；不绕过、不默认设置 `ignoreHTTPSErrors` |
| EDR / AppLocker / 沙箱 / 缺系统库 / 无显示 | 报告平台安全策略或缺失前置；不改策略、不加 `--no-sandbox`、不下载浏览器 |
