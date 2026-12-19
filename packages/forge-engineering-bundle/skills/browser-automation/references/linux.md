# Linux 预设

适用于 Linux x64 / arm64 的 bash（也可用 POSIX shell）。只在 Linux 使用本页路径；不要沿用 Windows 的路径或 PowerShell 语法。

## 1. 运行时位置

`DSH_PRIMARY_RUNTIME` 指向随包的 `primary-runtime` 目录：

- Node：`$DSH_PRIMARY_RUNTIME/dependencies/node/bin/node`
- pnpm 入口：`$DSH_PRIMARY_RUNTIME/dependencies/pnpm/bin/pnpm.mjs`

```bash
rt=${DSH_PRIMARY_RUNTIME:-}
node="$rt/dependencies/node/bin/node"
pnpm="$rt/dependencies/pnpm/bin/pnpm.mjs"
if [ -x "$node" ] && [ -f "$pnpm" ]; then
  "$node" --version
  "$node" "$pnpm" --version
fi
```

变量为空时，只回退到 PATH 上已存在的 `node` / `pnpm`，记录实际绝对路径；都没有就停下，不安装 Node。

## 2. 专用目录与 registry 检查

专用目录使用 XDG state 路径（未设置 `XDG_STATE_HOME` 时用 `$HOME/.local/state`），不在仓库里。pnpm 会按当前目录读取 `.npmrc`：先建并进入该目录，后续 `config get registry`、`view`、`add` 都使用同一 `$dir`，避免换目录后源或凭据配置变化：

```bash
dir="${XDG_STATE_HOME:-$HOME/.local/state}/heluo-forge/browser-automation"
mkdir -p "$dir"
( cd "$dir" && "$node" "$pnpm" config get registry )
```

结果为空或是公网默认 registry（如 `https://registry.npmjs.org/`）时停下，把设置命令交给用户（地址由用户或 IT 给，仓库与技能里不写真实内网地址）：

```bash
"$node" "$pnpm" config set registry https://registry.corp.example/npm/
```

设置后再在同一 `$dir` 检查一次。需要认证时由用户在本机终端完成 npm 凭据配置，不索要、不回显、不记录 token。

只读确认可用版本（仍在同一 `$dir`）：

```bash
( cd "$dir" && "$node" "$pnpm" view playwright-core@<精确版本> version )
```

## 3. 最小 package.json 与精确安装

仍在第 2 步的 `$dir` 中写入最小 `package.json` 并从同一目录安装：

```bash
cat > "$dir/package.json" <<'JSON'
{"name":"heluo-browser-automation","private":true,"type":"module"}
JSON
( cd "$dir" && "$node" "$pnpm" add playwright-core@<精确版本> --save-exact --ignore-scripts )
```

安装后读取 `$dir/node_modules/playwright-core/package.json` 的 `version`，与锁定的精确版本核对。`--ignore-scripts` 阻止依赖生命周期脚本；只装 `playwright-core`，它不下载浏览器。不装完整 `playwright`，不调用 `playwright install`。

## 4. 浏览器定位与冒烟脚本

先找 PATH 上的系统 Chrome、Chromium 或 Edge：

```bash
for name in google-chrome google-chrome-stable chromium chromium-browser microsoft-edge microsoft-edge-stable; do
  path=$(command -v "$name" 2>/dev/null) && [ -n "$path" ] && printf '%s\n' "$path"
done
```

把 SKILL.md 第 4 步的脚本保存为 `$dir/smoke.mjs`，把检测到的绝对路径作为第一个参数（脚本会转成 `executablePath`）：

```bash
browser=$(command -v google-chrome || command -v chromium || command -v microsoft-edge)
test -n "$browser" && "$node" "$dir/smoke.mjs" "$browser" "$dir/smoke.png"
```

期望 stdout 含 title `heluo browser smoke`、DOM 文本 `ok` 且截图存在。只有 title、DOM 与截图都对，才继续打开真实内网页面。Linux 的 `channel` 仅在平台实际确认支持时传；`google-chrome` 是命令名不是 `channel`，检测到的绝对路径走 `executablePath`。缺系统库、无显示会话或 AppArmor / SELinux / userns 沙箱阻止时报告 blocked：不运行会自动装系统包的 `playwright install-deps`，不默认加 `--no-sandbox`，不改安全策略。

## 5. 常见失败

| 错误/现象 | 含义 | 动作 |
|---|---|---|
| `E401`、`E403`、`ERR_PNPM_FETCH_401` | registry 需要认证或权限不足 | 请用户配置 npm 凭据；不索要 token |
| `E404`、`ETARGET`、`ERR_PNPM_NO_MATCHING_VERSION` | 源中没有该包或精确版本 | 把包名与版本报给 IT；不换源 |
| `executable doesn't exist`、`channel` 启动失败 | 系统 Chrome / Chromium / Edge 不可用或版本不兼容 | 用绝对路径再试一次；仍不行就报 blocked，不下载浏览器 |
| 缺 `libnss3` 等系统库、无显示、沙箱或 userns 错误 | Linux 前置或安全策略不足 | 报告缺项给用户 / IT；不绕过沙箱、不改策略 |
| `page.goto` 超时、证书、IAM 拒绝 | 目标站点 / 网络 / 证书问题 | 报告 URL 与错误；不默认 `ignoreHTTPSErrors`，不绕过登录 |
