# macOS 预设

适用于 macOS x64 / arm64，默认用 zsh 或 bash；以下 POSIX 命令两种 shell 都可直接执行。只在 macOS 使用本页路径。

## 1. 运行时位置

`DSH_PRIMARY_RUNTIME` 指向随包的 `primary-runtime` 目录：

- Node：`$DSH_PRIMARY_RUNTIME/dependencies/node/bin/node`
- pnpm 入口：`$DSH_PRIMARY_RUNTIME/dependencies/pnpm/bin/pnpm.mjs`

路径可能含空格，变量引用必须加引号：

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

pnpm 会按当前目录读取 `.npmrc`：先在工作区之外建专用目录并从其中检查，后续 `config get registry`、`view`、`add` 都使用同一 `$dir`，避免换目录后源或凭据配置变化。路径可能含空格，变量引用必须加引号：

```bash
dir="$HOME/Library/Application Support/heluo-forge/browser-automation"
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

常见系统浏览器位于 `/Applications`（或在 `~/Applications`）：

```bash
for app in \
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge' \
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' \
  '/Applications/Chromium.app/Contents/MacOS/Chromium' \
  "$HOME/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge" \
  "$HOME/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"; do
  [ -x "$app" ] && printf '%s\n' "$app"
done
```

把 SKILL.md 第 4 步的脚本保存为 `$dir/smoke.mjs`。标准安装的 Edge / Chrome 可直接传 `channel`（`msedge` 或 `chrome`）：

```bash
"$node" "$dir/smoke.mjs" msedge "$dir/smoke.png"
```

其它安装位置或 Chromium 传检测到的绝对路径（脚本会转成 `executablePath`）。期望 stdout 含 title `heluo browser smoke`、DOM 文本 `ok` 且截图存在。只有 title、DOM 与截图都对，才继续打开真实内网页面。macOS 若以 Gatekeeper / 权限设置拒绝启动，报告 blocked，不修改安全设置。

## 5. 常见失败

| 错误/现象 | 含义 | 动作 |
|---|---|---|
| `E401`、`E403`、`ERR_PNPM_FETCH_401` | registry 需要认证或权限不足 | 请用户配置 npm 凭据；不索要 token |
| `E404`、`ETARGET`、`ERR_PNPM_NO_MATCHING_VERSION` | 源中没有该包或精确版本 | 把包名与版本报给 IT；不换源 |
| `executable doesn't exist`、`channel` 启动失败 | 系统 Edge / Chrome 不在 `/Applications` 或版本不兼容 | 用绝对路径查一遍；仍不行就报 blocked，不下载浏览器 |
| `page.goto` 超时、证书、IAM 拒绝 | 目标站点 / 网络 / 证书问题 | 报告 URL 与错误；不默认 `ignoreHTTPSErrors`，不绕过登录 |
| Gatekeeper、权限或企业安全策略拦截 | macOS 安全策略 | 报告给用户 / IT，不改安全设置 |
