---
name: browser-automation
description: 在已配置企业 npm 源的内网 Windows 主机上，用 playwright-core 与系统 Edge/Chrome 完成浏览器级自动化。用户要求打开、操作或核验指定网页，或点名 browser-automation / enterprise-browser-automation 时使用；先检查 pnpm registry，再按需安装锁定版本并做冒烟，不绕过来源与登录边界。
---

# 内网 Windows 浏览器自动化（playwright-core）

用浏览器级接口（DOM、网络、截图、下载）完成内网页面任务；适用于不能使用 CUA 的 Windows 10 x64。默认只走一条最小链：**企业 npm 源 → `playwright-core` → 系统 Edge/Chrome**。

## 何时使用

- 用户明确要求在一个内网 Windows 浏览器里打开、操作、采集或核验指定页面。
- 能用 `web_fetch` 或内部 HTTP API 完成的只读任务优先走既有工具。
- 不用于绕过登录、访问控制或验证码；不读取用户日常浏览器 profile 或 Cookie；不访问公网依赖源。

**可见不等于授权；安装依赖和启动浏览器前要有用户的明确同意。** 本技能只提供步骤，不注册浏览器工具，不改变 `ui-cua` 的 Windows 版本准入。本版只含 `playwright-core` + 系统浏览器：Puppeteer 与 Chrome DevTools 不在本技能范围内，不要顺手引入。

## 依赖与短路

按顺序检查。任一项不满足就停下，说明缺什么，不要用「应该可以」继续：

1. Windows + PowerShell 可用。
2. 找得到随包 Node 与 pnpm（第 1 步）。
3. pnpm registry 是企业源（第 2 步）；不确定时先停下。
4. 源里有 `playwright-core` 的精确版本（第 3 步）。
5. 系统 Edge 或 Chrome 可启动（第 4 步）。

## 1. 找到随包 Node 与 pnpm

在 `pwsh` 工具里：

```powershell
$rt = $env:DSH_PRIMARY_RUNTIME
$node = Join-Path $rt 'dependencies\node\bin\node.exe'
$pnpm = Join-Path $rt 'dependencies\pnpm\bin\pnpm.mjs'
if ((Test-Path $node) -and (Test-Path $pnpm)) { & $node --version; & $node $pnpm --version }
```

`$env:DSH_PRIMARY_RUNTIME` 在 Forge 桌面壳内指向随包的 `primary-runtime` 目录。若变量为空，尝试 `Get-Command node`、`Get-Command pnpm` 并记录实际使用的绝对路径；找不到就停，不自行安装 Node。

## 2. 检查 pnpm 的 registry（必须先做）

```powershell
& $node $pnpm config get registry
```

- 为空、或仍是 `https://registry.npmjs.org/` 等公网默认源：**不要安装任何包**。把下面的命令交给用户执行（地址由用户/IT 给出，技能不猜、不写死），等用户确认设置完再继续：

  ```powershell
  & $node $pnpm config set registry <企业 npm 源 URL>
  ```

- 需要认证时，由用户在本机终端完成 npm 凭据配置；**不要向用户索要 token，也不要写进命令行、技能、日志或截图**。
- 缺源时只把命令交给用户，不要由 agent 自行改全局 pnpm 配置。registry 是用户确认过的企业源，才继续。

## 3. 只读确认包，再从企业源装精确版本

```powershell
& $node $pnpm view playwright-core@<精确版本> version
```

只读探测失败时先区分：网络错、认证错、版本不存在。然后在一个**专用工作目录**（不在仓库里、不提交）安装：

```powershell
$dir = Join-Path $env:LOCALAPPDATA 'heluo-forge\browser-automation'
New-Item -ItemType Directory -Force -Path $dir | Out-Null
Push-Location $dir
& $node $pnpm add playwright-core@<精确版本> --save-exact --ignore-scripts
Pop-Location
```

- 版本要**精确锁定**并经用户/IT 认可；技能不写死会过期的版本号。种子 `package.json`、版本核对与错误定位见 [Windows 细节](references/windows-notes.md)。
- 只装 `playwright-core`。**不要**装完整 `playwright`、**不要**跑 `playwright install` / `pnpm exec playwright install`，不要从公网 CDN 或 GitHub 下浏览器；也不要并行装 Puppeteer 或 Chrome DevTools。
- 源里没有该包或版本，报给用户/IT，不换公网源。

## 4. 用系统浏览器做冒烟

先定位系统浏览器（通常已装 Edge；否则 Chrome）：

```powershell
@(
  "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe"
) | Where-Object { Test-Path $_ }
```

在 `$dir` 建一个临时 `.mjs`，用 `playwright-core` 启动**无头**系统浏览器并打开本地内容；必须拿到 title 与截图才算成功：

```js
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ channel: 'msedge', headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
  await page.setContent('<title>heluo browser smoke</title><h1>ok</h1>');
  const title = await page.title();
  const shot = process.argv[2];
  await page.screenshot({ path: shot });
  if (title !== 'heluo browser smoke') throw new Error(`unexpected title: ${title}`);
  console.log(JSON.stringify({ title, shot }));
} finally {
  await browser.close();
}
```

`channel` 按实际可用浏览器改成 `'msedge'` 或 `'chrome'`；只有安装路径非标准时才传 `executablePath`。启动报「Executable doesn't exist」或版本不兼容就停下报告，不要回头下载浏览器。

## 5. 真实页面与登录态

- 冒烟通过后才打开用户指定的内网 URL；`page.goto` 设超时，失败先报告现象，不盲目重试。
- 需要登录态时，用 `chromium.launchPersistentContext(profileDir, { channel: 'msedge', headless: false })` 弹出可见窗口，让用户自己完成 SSO / 2FA / 验证码；**不要把密码或验证码放进对话**。
- `profileDir` 是本次自动化专用，**不复用**用户日常 Chrome/Edge 的 profile 或 Cookie 数据库；不导出、不打印 `storageState`、Cookie 或 token。
- 操作完成后 `context.close()` / `browser.close()`；只关自己启动的实例，不结束其它浏览器进程。

## 6. 证据与汇报

- 成功要给出：实际 `node`/`pnpm` 路径、registry host（不写凭据）、锁定的 `playwright-core` 版本、浏览器 channel、`title`、截图路径和一小段确实读到的 DOM 文本。
- 失败要给出：失败步骤、脱敏后的错误摘要、下一步；不可用就写 blocked。
- 不要把「安装成功」当作「页面自动化成功」，也不要把「工具存在」当作已授权访问。

## 失败对照

| 现象 | 处理 |
|---|---|
| `DSH_PRIMARY_RUNTIME` 为空 / 找不到 `node.exe`、`pnpm.mjs` | 找 PATH 上的 node/pnpm；没有就停 |
| `config get registry` 为空或公网地址 | 给用户设置命令，等设置完再继续 |
| `E401` / `E403` / 认证错误 | 请用户配置凭据；不索要、不记录 token |
| `E404` / 版本不存在 | 报告包名和版本给 IT，不换源 |
| 浏览器可执行文件不存在 | 按第 4 步查 Edge/Chrome，仍无就停 |
| `page.goto` 超时 / 证书 / IAM 拒绝 | 报告 URL 与错误；不绕过、不默认设置 `ignoreHTTPSErrors` |
| 进程被 EDR / AppLocker 拦截 | 报告安全策略，不改策略 |
