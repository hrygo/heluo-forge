#!/usr/bin/env bash
# 一键启动本机模拟 IAM、模型网关与已安装的小原 Work。
#
# 默认使用隔离 DSH_HOME（~/.dsh-heluo-mock），首次运行时从 ~/.dsh/profiles/heluo-desktop
# 复制 profile；--check 严格只读不落盘；需要结束旧 App 请显式传入 --quit-old-app，
# 需要重新同步隔离 profile 请传入 --refresh-profile。
set -euo pipefail

ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
command -v node >/dev/null 2>&1 || { printf '启动失败：未找到 node（需要仓库 .node-version 指定的 Node 24）。\n' >&2; exit 1; }
exec node "$ROOT_DIR/scripts/probe/run-installed-mock-iam.mjs" --isolated-home "$@"
