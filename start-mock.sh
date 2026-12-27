#!/usr/bin/env bash
# 一键启动本机模拟 IAM、模型网关（复用已监听的本地网关或启动内置模拟网关）和已安装的小原 Work。
#
# 默认使用隔离的 DSH_HOME（~/.dsh-heluo-mock），首次运行时从 ~/.dsh/profiles/heluo-desktop
# 复制 profile，避免与新版 DSH 共享的 ~/.dsh/storages/workspace.json 发生存储版本冲突；
# 不修改原 profile、共享工作区数据或凭据。
set -euo pipefail

ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
LAUNCHER="$ROOT_DIR/scripts/probe/run-installed-mock-iam.mjs"
SOURCE_DSH_HOME="${HELUO_MOCK_SOURCE_DSH_HOME:-$HOME/.dsh}"
MOCK_DSH_HOME="${HELUO_MOCK_DSH_HOME:-$HOME/.dsh-heluo-mock}"
SOURCE_PROFILE="$SOURCE_DSH_HOME/profiles/heluo-desktop"
MOCK_PROFILE="$MOCK_DSH_HOME/profiles/heluo-desktop"

if [ "${1:-}" = "--help" ] || [ "${1:-}" = "-h" ]; then
  cat <<'EOF'
用法：./start-mock.sh [选项]

一键启动本机模拟 IAM、模型网关和已安装的小原 Work。默认使用隔离的 DSH_HOME：
~/.dsh-heluo-mock（首次运行从 ~/.dsh/profiles/heluo-desktop 复制 profile）。

环境变量：
  HELUO_MOCK_DSH_HOME         隔离 DSH_HOME，默认 ~/.dsh-heluo-mock
  HELUO_MOCK_SOURCE_DSH_HOME  源 DSH_HOME，默认 ~/.dsh
  MOCK_SUBJECT                模拟主体，默认 E1001
  MOCK_IAM_CLIENT_SECRET      合成客户端密钥（仅 confidential；省略时读取本机预置的凭据）

其余选项原样传给 scripts/probe/run-installed-mock-iam.mjs，例如：
  --check           只校验并打印启动计划
  --app <path>      指定已安装 App 路径
  --ttl-seconds <n> 模拟访问令牌有效期

按 ⌘Q 退出 App 或在本终端按 Ctrl+C 停止本轮；只关闭窗口不会停止服务。
EOF
  exit 0
fi

fail() { printf '启动失败：%s\n' "$*" >&2; exit 1; }

command -v node >/dev/null 2>&1 || fail "未找到 node（需要仓库 .node-version 指定的 Node 24）。"
[ -d "$SOURCE_PROFILE" ] || fail "未找到已安装小原 Work 的 profile：$SOURCE_PROFILE（请先安装并启动一次小原 Work）。"
[ -f "$LAUNCHER" ] || fail "未找到 mock 启动器：$LAUNCHER。"

if [ ! -d "$MOCK_PROFILE" ]; then
  mkdir -p "$MOCK_DSH_HOME/profiles"
  cp -R "$SOURCE_PROFILE" "$MOCK_PROFILE"
  printf '已创建隔离测试 profile：%s\n' "$MOCK_PROFILE"
fi

# 默认从本机凭据库读取已预置的合成客户端密钥：不打印、不写入磁盘、不进命令行参数。
if [ -z "${MOCK_IAM_CLIENT_SECRET:-}" ]; then
  if ! MOCK_IAM_CLIENT_SECRET="$(MOCK_PROFILE_DIR="$MOCK_PROFILE" node --input-type=module <<'NODE'
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const profile = process.env.MOCK_PROFILE_DIR;
const fail = (message) => { process.stderr.write(`${message}\n`); process.exit(1); };

let config;
try { config = JSON.parse(fs.readFileSync(path.join(profile, '.heluo-enterprise-config.json'), 'utf8')); }
catch { fail('无法读取 profile 的 .heluo-enterprise-config.json。'); }
const iam = config?.config?.iam ?? config?.iam;
if (!iam || (iam.authMode !== 'confidential' && iam.authMode !== 'public')) fail('profile 的企业 IAM 配置缺少 authMode 或模式无效。');
if (iam.authMode === 'public') process.exit(0);
if (typeof iam.clientSecretRef !== 'string' || typeof iam.clientId !== 'string' || typeof iam.clientAuthMethod !== 'string') {
  fail('profile 的企业 IAM 配置缺少 clientSecretRef、clientId 或 clientAuthMethod。');
}

const packageDir = path.join(profile, 'node_modules/@heluo/forge-enterprise-bundle/node_modules/@heluo/forge-core-credentials-keychain/src');
let createDefaultBackend;
try { ({ createDefaultBackend } = await import(pathToFileURL(path.join(packageDir, 'backend-registry.mjs')).href)); }
catch { fail('无法加载 profile 内的凭据包；请先完成小原 Work 安装。'); }
const storeDirectory = path.join(process.env.HOME, 'Library/Application Support/HeluoForge');
let records;
try { ({ iamClientSecretRecords: records } = createDefaultBackend({ directory: storeDirectory, readOnly: true })); }
catch { fail('无法打开本机凭据库。'); }
const pinned = await records.pin(`heluo-forge/iam/record/iam-client-secret/${iam.clientSecretRef}`);
if (!pinned) fail(`凭据库中没有 ${iam.clientSecretRef} 的客户端密钥记录；请按本地模拟指南预置合成密钥，或通过 MOCK_IAM_CLIENT_SECRET 提供。`);
let record;
try { record = JSON.parse(pinned.value); } catch { fail('凭据库中的客户端密钥记录不是有效 JSON。'); }
const payload = record?.payload;
if (record?.kind !== 'grant' || typeof payload?.value !== 'string' || payload.value.length === 0) fail('凭据库中的客户端密钥记录无效。');
if (payload.clientId !== iam.clientId || payload.method !== iam.clientAuthMethod) fail('凭据库中的客户端密钥绑定与 profile 配置不一致。');
if (!/^http:\/\/(?:127\.0\.0\.1|\[::1\]|localhost)(?::\d+)?$/u.test(payload.issuer ?? '')) fail('凭据库中的客户端密钥未绑定到回环模拟 IAM；请按 mock 验收规范预置。');
process.stdout.write(payload.value);
NODE
)"; then
    fail "无法读取本机预置的合成客户端密钥。请先按本地模拟指南预置密钥，或先在终端无回显地设置 MOCK_IAM_CLIENT_SECRET 后重试。"
  fi
  export MOCK_IAM_CLIENT_SECRET
fi

export DSH_HOME="$MOCK_DSH_HOME"
if [ -z "${MOCK_SUBJECT:-}" ]; then MOCK_SUBJECT="E1001"; fi
export MOCK_SUBJECT
printf '模拟环境使用隔离 DSH_HOME：%s\n' "$DSH_HOME"
exec node "$LAUNCHER" --quit-old-app "$@"
