#!/usr/bin/env bash
set -euo pipefail
set -m
umask 077

if [[ $# -ne 1 || "$1" != *.dmg || ! -f "$1" ]]; then
  printf '%s\n' '用法：bash scripts/probe/run-desktop-iam-uat.sh <macOS arm64 模拟测试包.dmg>' >&2
  exit 2
fi
if [[ $(uname -s) != Darwin || $(uname -m) != arm64 ]]; then
  printf '%s\n' '此测试入口适用于 Apple Silicon Mac。' >&2
  exit 2
fi

image="$(cd -- "$(dirname -- "$1")" && pwd -P)/$(basename -- "$1")"
mock_script="$(cd -- "$(dirname -- "$0")" && pwd -P)/mock-iam-gateway.mjs"
iam_origin=http://127.0.0.1:15599
discovery="$iam_origin/.well-known/openid-configuration"
for port in 15599 15600 30810; do
  if /usr/sbin/lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null; then
    printf '测试端口 %s 已被占用。\n' "$port" >&2
    exit 1
  fi
done

uat_dir=$(mktemp -d "${TMPDIR:-/tmp}/xiaoyuan-iam-uat.XXXXXXXX")
mount_dir="$uat_dir/image"
mkdir "$mount_dir" "$uat_dir/test-home" "$uat_dir/user-data" "$uat_dir/dsh"
mounted=false
mock_pid=''
app_pid=''

cleanup() {
  trap '' INT TERM
  if [[ -n "$mock_pid" ]]; then kill "$mock_pid" 2>/dev/null || :; fi
  if [[ -n "$app_pid" ]]; then
    # The App and its Host run in their own job group. On TERM the App may ask for confirmation.
    kill -TERM -- "-$app_pid" 2>/dev/null || :
    for attempt in {1..20}; do
      if ! kill -0 -- "-$app_pid" 2>/dev/null; then break; fi
      sleep 0.1
    done
    kill -KILL -- "-$app_pid" 2>/dev/null || :
    wait "$app_pid" 2>/dev/null || :
  fi
  if $mounted; then hdiutil detach "$mount_dir" >/dev/null 2>&1 || :; fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

hdiutil attach "$image" -readonly -nobrowse -mountpoint "$mount_dir"
mounted=true
shopt -s nullglob
apps=("$mount_dir"/*.app)
if [[ ${#apps[@]} -ne 1 ]]; then
  printf '%s\n' '测试镜像应包含一个 App。' >&2
  exit 1
fi
binding="${apps[0]}/Contents/Resources/enterprise-assets/enterprise-plugin/client-secret.json"
if [[ $(plutil -extract discoveryUrl raw -o - "$binding" 2>/dev/null) != "$discovery" ||
      $(plutil -extract clientId raw -o - "$binding" 2>/dev/null) != heluo-local-uat ]]; then
  printf '%s\n' '测试包须使用 heluo-local-uat 和本机 15599 端口的模拟 IAM 配置。' >&2
  exit 1
fi
app="$uat_dir/$(basename -- "${apps[0]}")"
ditto --clone "${apps[0]}" "$app"
hdiutil detach "$mount_dir"
mounted=false

executable=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$app/Contents/Info.plist")
node="$app/Contents/Resources/primary-runtime/dependencies/node/bin/node"
env -i HOME="$uat_dir/test-home" PATH=/usr/bin:/bin:/usr/sbin:/sbin \
  MOCK_IAM_PORT=15599 MOCK_GATEWAY_PORT=15600 MOCK_IAM_INTERACTIVE=1 \
  MOCK_IAM_ACCESS_TTL_SECONDS=90 MOCK_IAM_CLIENT_SECRET=mock-local-secret \
  "$node" "$mock_script" > "$uat_dir/mock.log" 2>&1 &
mock_pid=$!
ready=false
for attempt in {1..30}; do
  kill -0 "$mock_pid" 2>/dev/null || break
  if curl -qfs --noproxy '*' --max-time 1 "$discovery" >/dev/null &&
     curl -qfs --noproxy '*' --max-time 1 "$iam_origin/jwks" >/dev/null; then
    ready=true
    break
  fi
  sleep 1
done
if ! $ready; then
  printf '无法启动模拟服务。日志 %s/mock.log\n' "$uat_dir" >&2
  exit 1
fi

credential_dir="$uat_dir/test-home/Library/Application Support/HeluoForge"
printf '隔离测试目录 %s\n' "$uat_dir"
printf '隔离凭据目录 %s\n' "$credential_dir"
printf '独立浏览器入口 %s/mock/business\n' "$iam_origin"
env -i HOME="$uat_dir/test-home" DSH_HOME="$uat_dir/dsh" PATH=/usr/bin:/bin:/usr/sbin:/sbin \
  HELUO_FORGE_STORE_DIRECTORY="$credential_dir" HELUO_DESKTOP_IAM_MOCK=1 \
  "$app/Contents/MacOS/$executable" --user-data-dir="$uat_dir/user-data" &
app_pid=$!
wait "$app_pid"
app_pid=''
