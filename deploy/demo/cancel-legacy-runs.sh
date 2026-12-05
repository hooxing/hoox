#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
root="${HOOX_DEMO_ROOT:-/opt/hoox-demo}"
if [[ $# -ne 1 || ( "$1" != --check && "$1" != --execute ) ]]; then
  echo '用法：bash cancel-legacy-runs.sh --check|--execute' >&2
  exit 2
fi
accepted_env="$root/shared/accepted-release.env"
release_dir="$(sed -n 's/^HOOX_DEMO_RELEASE_DIR=//p' "$accepted_env" | tail -n 1)"
if [[ -z "$release_dir" || ! -f "$release_dir/docker-compose.yml" ]]; then
  echo '找不到已验收的 Demo Compose；未取消任何 Run。' >&2
  exit 1
fi
compose() (
  unset HOOX_DEMO_IMAGE HOOX_DEMO_ROOT HOOX_DEMO_RELEASE_DIR HOOX_DEMO_RELEASE_ID DEMO_TENANT_ID DEMO_ADMIN_USER_ID
  docker compose --project-name hoox-demo --env-file "$accepted_env" -f "$release_dir/docker-compose.yml" "$@"
)

# shellcheck source=deploy/demo/legacy-run-inventory.sh
source "$script_dir/legacy-run-inventory.sh"
check_remaining() {
  if ! remaining="$(legacy_run_inventory false)" || [[ ! "$remaining" =~ ^[0-9]+$ ]]; then
    echo '无法盘点 Demo 无队列行的非终态 Run；请检查数据库连接、权限与 Schema。' >&2
    return 1
  fi
  printf 'Demo 无队列行的非终态 Run：%s\n' "$remaining"
}
check_remaining
if [[ "$1" == --check || "$remaining" == 0 ]]; then
  exit 0
fi

if [[ -f "$root/shared/forward-repair-required" ]] ||
  ! writers="$(compose ps --status running --services api admin-control scheduler worker)" ||
  [[ -n "$writers" ]]; then
  echo '取消前必须停止 Demo 业务写入者，且不能存在待前向修复标记；未取消任何 Run。' >&2
  exit 1
fi

if ! inventory="$(legacy_run_inventory true)" || [[ -z "$inventory" ]]; then
  echo '无法生成取消计划；未取消任何 Run。' >&2
  exit 1
fi
# 使用已验收镜像的现有取消命令，不启动 API 监听器，也不把 Run ID 或数据库凭据传给宿主命令行。
cancel_status=0
printf '%s\n' "$inventory" | compose run --rm --no-deps -T --entrypoint node api \
  --input-type=module -e "$(cat "$script_dir/cancel-legacy-runs.mjs")" || cancel_status=$?
unset inventory
check_remaining
if [[ "$remaining" != 0 || "$cancel_status" != 0 ]]; then
  echo '取消未全部确认；请保持维护窗口，处理剩余 Run 后重试。' >&2
  exit 1
fi
