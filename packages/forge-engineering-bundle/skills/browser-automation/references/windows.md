# Windows 预设

适用于 Windows 10/11 x64 的 PowerShell（`pwsh`）。只在 Windows 使用本页路径；不要共用 macOS / Linux 的 POSIX 命令。

## 1. 运行时位置

`$env:DSH_PRIMARY_RUNTIME` 指向随包的 `primary-runtime` 目录：

- Node：`dependencies\node\bin\node.exe`
- pnpm 入口：`dependencies\pnpm\bin\pnpm.mjs`

始终用随包 Node 运行 pnpm 入口，不依赖 PATH 上另一个同名安装：

```powershell
$rt = $env:DSH_PRIMARY_RUNTIME
$node = Join-Path $rt 'dependencies\node\bin\node.exe'
$pnpm = Join-Path $rt 'dependencies\pnpm\bin\pnpm.mjs'
if ((Test-Path $node) -and (Test-Path $pnpm)) { & $node --version; & $node $pnpm --version }
```

变量为空时，只回退到 PATH 上已存在的 `node` / `pnpm`（`Get-Command`），记录实际绝对路径；都没有就停下，不安装 Node。

## 2. 专用目录与 registry 检查

pnpm 会按当前目录读取 `.npmrc`：先在工作区之外建专用目录并进入，后续 `config get registry`、`view`、`add` 都留在这个目录里执行，避免换目录后源或凭据配置变化。不要把 node_modules 与浏览器 profile 提交进仓库：

```powershell
$dir = Join-Path $env:LOCALAPPDATA 'heluo-forge\browser-automation'
New-Item -ItemType Directory -Force -Path $dir | Out-Null
Push-Location $dir
& $node $pnpm config get registry
```

结果为空或是公网默认 registry（如 `https://registry.npmjs.org/`）时停下，把设置命令交给用户（地址由用户或 IT 给，仓库与技能里不写真实内网地址）：

```powershell
& $node $pnpm config set registry https://registry.corp.example/npm/
```

设置后再在同一 `$dir` 检查一次。需要认证时由用户在本机终端完成 npm 凭据配置，不索要、不回显、不记录 token。

只读确认可用版本（仍在同一 `$dir`）：

```powershell
& $node $pnpm view playwright-core@<精确版本> version
```

## 3. 最小 package.json 与精确安装

仍在第 2 步的 `$dir` 中写入最小 `package.json`，从同一目录安装并在完成后返回原目录：

```powershell
@'
{"name":"heluo-browser-automation","private":true,"type":"module"}
'@ | Set-Content -Path (Join-Path $dir 'package.json') -Encoding utf8
& $node $pnpm add playwright-core@<精确版本> --save-exact --ignore-scripts
Get-Content (Join-Path $dir 'node_modules\playwright-core\package.json') | ConvertFrom-Json | Select-Object -ExpandProperty version
Pop-Location
```

`--ignore-scripts` 阻止依赖生命周期脚本；只装 `playwright-core`，它不下载浏览器。不装完整 `playwright`，不调用 `playwright install`。

## 4. 浏览器定位与冒烟脚本

通常已装 Edge，否则 Chrome：

```powershell
@(
  "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe"
) | Where-Object { Test-Path $_ }
```

把 SKILL.md 第 4 步的脚本保存为 `$dir\smoke.mjs`，用检测到的 `channel`（`'msedge'` 或 `'chrome'`）调用：

```powershell
$channel = 'msedge'
Push-Location $dir
& $node (Join-Path $dir 'smoke.mjs') $channel (Join-Path $dir 'smoke.png')
Pop-Location
Test-Path (Join-Path $dir 'smoke.png')
```

如果浏览器不在标准位置，把检测到的绝对路径作为 `smoke.mjs` 的第一个参数，不要猜 `channel`。期望 stdout 含 title `heluo browser smoke`、DOM 文本 `ok` 且截图存在。只有 title、DOM 与截图都对，才继续打开真实内网页面。

## 5. 常见失败

| 错误/现象 | 含义 | 动作 |
|---|---|---|
| `E401`、`E403`、`ERR_PNPM_FETCH_401` | registry 需要认证或权限不足 | 请用户配置 npm 凭据；不索要 token |
| `E404`、`ETARGET`、`ERR_PNPM_NO_MATCHING_VERSION` | 源中没有该包或精确版本 | 把包名与版本报给 IT；不换源 |
| `executable doesn't exist`、`channel` 启动失败 | 系统 Edge/Chrome 不在标准位置或版本不兼容 | 用绝对路径查一遍；仍不行就报 blocked，不下载浏览器 |
| `page.goto` 超时、`ERR_CERT_AUTHORITY_INVALID`、IAM 拒绝 | 目标站点/网络/证书问题 | 报告 URL 与错误；不默认 `ignoreHTTPSErrors`，不绕过登录 |
| EDR / AppLocker 拦截 node 或浏览器启动 | 终端安全策略 | 报告给用户/IT，不改策略 |
