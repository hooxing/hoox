#!/usr/bin/env bash
set -euo pipefail

root="${HOOX_DEMO_ROOT:-/opt/hoox-demo}"
release_id="${RELEASE_ID:?RELEASE_ID is required}"
preflight_only=false
shared_dir="$root/shared"
case "$#:${1:-}" in
  0:) image="${HOOX_DEMO_IMAGE:?HOOX_DEMO_IMAGE is required}" ;;
  1:--preflight-only|2:--preflight-only)
    preflight_only=true
    shared_dir="${2:-$shared_dir}"
    image=""
    ;;
  *) echo "用法：remote-deploy.sh [--preflight-only [共享配置目录]]" >&2; exit 2 ;;
esac
domain="${HOOX_DEMO_DOMAIN:-hooxing.cv}"
certificate_hosts=(hooxing.cv www.hooxing.cv hoox.hooxing.cv app.hooxing.cv admin.hooxing.cv)
backup_domain=hoox.aisay.cc
LC_ALL=C
if (( ${#domain} > 253 )) ||
  [[ ! "$domain" =~ ^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$ ]]; then
  echo "Demo 域名格式无效" >&2
  exit 2
fi
if [[ "$domain" != "${certificate_hosts[0]}" ]]; then
  if [[ " ${certificate_hosts[*]} " == *" $domain "* ]]; then
    echo "Demo 主域名与子域名重复" >&2
    exit 2
  fi
  backup_domain="$domain"
fi
hosts=("${certificate_hosts[@]}" "$backup_domain")
release_dir="$root/releases/$release_id"
compose_file="$release_dir/docker-compose.yml"
compose_env="$shared_dir/compose.env"
compose_input_env="$compose_env"
previous_release=""
previous_image="$image"
accepted_env="$shared_dir/accepted-release.env"
forward_repair="$shared_dir/forward-repair-required"
temporary_files=()
candidate_took_over=false
nginx_configuration_touched=false
nginx_scratch_dir=""
nginx_previous_configuration=""
nginx_bootstrap_configuration=""
nginx_previous_admin_token=""
nginx_previous_https=""
nginx_admin_token="/etc/nginx/hoox-demo-admin-token.conf"
nginx_https="/etc/nginx/hoox-demo-https.conf"

if [[ ! -f "$compose_file" || ! -f "$release_dir/postgres-init.sh" ||
  ! -f "$release_dir/nginx.conf.template" || ! -f "$release_dir/nginx-https.conf.template" ]]; then
  echo "Demo 发布包不完整" >&2
  exit 2
fi
for file in infra.env migration.env api.env admin-control.env scheduler.env worker.env demo-account.env; do
  if [[ ! -f "$shared_dir/$file" ]]; then
    echo "Demo 服务器缺少共享配置：$file" >&2
    exit 2
  fi
done
for certificate_domain in "${certificate_hosts[0]}" "$backup_domain"; do
  for file in fullchain.pem privkey.pem; do
    certificate_file="/etc/letsencrypt/live/$certificate_domain/$file"
    if ! sudo test -f "$certificate_file"; then
      echo "Demo 缺少 Nginx TLS 证书文件：$certificate_file" >&2
      exit 2
    fi
  done
done
for host in "${hosts[@]}"; do
  certificate_domain="${certificate_hosts[0]}"
  if [[ "$host" == "$backup_domain" ]]; then certificate_domain="$backup_domain"; fi
  chain="/etc/letsencrypt/live/$certificate_domain/fullchain.pem"
  if ! sudo openssl verify -purpose sslserver -verify_hostname "$host" -untrusted "$chain" "$chain" >/dev/null 2>&1; then
    echo "Demo Nginx TLS 证书链或域名校验失败：$host" >&2
    exit 2
  fi
done

shared_value() {
  sed -n "s/^$2=//p" "$shared_dir/$1" | tail -n 1
}

verify_public_configuration() {
  local file origin trusted host
  for file in api.env admin-control.env; do
    if [[ "$(shared_value "$file" DEMO_PUBLIC_ORIGIN)" != https://app.hooxing.cv ]]; then
      echo "Demo $file 的 DEMO_PUBLIC_ORIGIN 必须为 https://app.hooxing.cv" >&2
      return 1
    fi
  done
  trusted="$(shared_value api.env BETTER_AUTH_TRUSTED_ORIGINS)"
  for host in "${hosts[@]}"; do
    if [[ ",$trusted," != *",https://$host,"* ]]; then
      echo "Demo api.env 的 BETTER_AUTH_TRUSTED_ORIGINS 缺少 https://$host" >&2
      return 1
    fi
  done
  local -a origins
  IFS=, read -r -a origins <<<"$trusted"
  for origin in "${origins[@]}"; do
    if [[ ! "$origin" =~ ^https://[a-z0-9.-]+$ || " ${hosts[*]} " != *" ${origin#https://} "* ]]; then
      echo "Demo api.env 的 BETTER_AUTH_TRUSTED_ORIGINS 含未配置的 HTTPS 源" >&2
      return 1
    fi
  done
}
if ! verify_public_configuration; then
  exit 2
fi

# 目录读取与 Webhook 投递使用独立凭据。部署前跨文件校对，不将密码或 DSN 写入日志。
verify_scheduler_database() {
  local LC_ALL=C role_key="DATABASE_${1}_ROLE" password_key="DATABASE_${1}_PASSWORD" url_key="$2"
  local role scheduler_url encoded decoded database
  database="$(shared_value infra.env POSTGRES_DB)"
  role="$(shared_value infra.env "$role_key")"
  if [[ ! "$role" =~ ^[a-z_][a-z0-9_]{0,62}$ ]] ||
    [[ -z "$(shared_value infra.env "$password_key")" ]]; then
    echo "Demo infra.env 缺少有效的 $1 数据库角色或密码" >&2
    return 1
  fi
  if [[ "$(shared_value migration.env "$role_key")" != "$role" ]]; then
    echo "Demo migration.env 的 $1 角色与 infra.env 不一致" >&2
    return 1
  fi
  scheduler_url="$(shared_value scheduler.env "$url_key")"
  if [[ "$(shared_value scheduler.env "$role_key")" != "$role" ]] ||
    [[ ! "$scheduler_url" =~ ^postgres(ql)?://([^:@/]+):([^@/?#]+)@127\.0\.0\.1:15432/([^/?#]+)$ ]] ||
    [[ "${BASH_REMATCH[2]}" != "$role" || "${BASH_REMATCH[4]}" != "$database" ]]; then
    echo "Demo scheduler.env 的 $1 角色或连接与 infra.env 不一致" >&2
    return 1
  fi
  encoded="${BASH_REMATCH[3]}"
  # 按 URL 百分号编码比较密码；不能把反斜杠直接交给 printf %b，也不允许 NUL。
  if [[ "$encoded" == *'\'* || "$encoded" == *'%00'* || "${encoded//%[[:xdigit:]][[:xdigit:]]/}" == *'%'* ]]; then
    echo "Demo scheduler.env 的 $1 密码编码无效" >&2
    return 1
  fi
  printf -v decoded '%b' "${encoded//%/\\x}"
  if [[ "$decoded" != "$(shared_value infra.env "$password_key")" ]]; then
    echo "Demo scheduler.env 的 $1 凭据与 infra.env 不一致" >&2
    return 1
  fi
}
verify_scheduler_configuration() {
  local scheduler_key
  verify_scheduler_database WEBHOOK_DISPATCHER WEBHOOK_DISPATCHER_DATABASE_URL || return 1
  verify_scheduler_database TRAJECTORY_DIRECTORY DATABASE_TRAJECTORY_DIRECTORY_URL || return 1
  if [[ -n "$(shared_value scheduler.env DATABASE_WORKER_COORDINATOR_URL)" ]]; then
    echo "Demo scheduler.env 不得包含 Worker Coordinator 凭据" >&2
    return 1
  fi
  scheduler_key="$(shared_value scheduler.env WEBHOOK_SECRET_ENCRYPTION_KEY)"
  if (( ${#scheduler_key} < 32 )) ||
    [[ "$(shared_value api.env WEBHOOK_SECRET_ENCRYPTION_KEY)" != "$scheduler_key" ]]; then
    echo "Demo api.env 与 scheduler.env 必须配置相同且不少于 32 字节的 WEBHOOK_SECRET_ENCRYPTION_KEY" >&2
    return 1
  fi
}
if ! verify_scheduler_configuration; then
  exit 2
fi

verify_external_s3_endpoint() {
  local file="$1" key="$2" simple_value="$3" lines value normalized trusted
  lines="$(grep -c "^[[:space:]]*$key[[:space:]]*=" "$shared_dir/$file" || true)"
  if [[ "$lines" == 0 ]]; then
    echo "Demo $file 缺少环境变量：${key}" >&2
    return 1
  fi
  value="$(sed -n "s/^$key=//p" "$shared_dir/$file")"
  if [[ "$lines" != 1 || ! "$value" =~ $simple_value ]]; then
    echo "Demo $file 环境变量格式无效：${key}（须为不加引号、无空白和注释的单行 $key=值）" >&2
    return 1
  fi
  normalized="$(printf '%s' "${value%/}" | tr '[:upper:]' '[:lower:]')"
  if [[ ! "$normalized" =~ ^https?://[^/]+(/.*)?$ ]]; then
    echo "Demo $file 的 ${key} 必须为有效的 HTTP(S) 对象存储地址" >&2
    return 1
  fi
  if [[ "$normalized" =~ ^https?://(127\.0\.0\.1|localhost|\[::1\]|0\.0\.0\.0):1900[01](/|$) ]] ||
    [[ "$normalized" =~ ^https?://minio(:900[01])?(/|$) ]]; then
    echo "Demo $file 的 ${key} 不能指向已移除的本机 MinIO，请配置外部对象存储" >&2
    return 1
  fi
  if [[ "$file" == api.env && "$key" == S3_PUBLIC_ENDPOINT ]]; then
    trusted="$(shared_value api.env BETTER_AUTH_TRUSTED_ORIGINS)"
    if [[ ",$trusted," == *",$normalized,"* ]]; then
      echo "Demo api.env 的 S3_PUBLIC_ENDPOINT 不能指向 Demo 站点域名（Nginx 不再转发对象存储）" >&2
      return 1
    fi
  fi
}

verify_object_storage_configuration() {
  # 只接受“KEY=值”的最简单行：不加引号、无注释、无空白、无 CR、无 $ 插值，且每个键恰好一行。
  # 预检不实现 dotenv/Compose 的完整语法，避免与运行时解析产生偏差；不满足时要求改写为该形式。
  local file key lines value
  local simple_value="^[^][:space:][:cntrl:]\"#\$\\\\']+\$"
  for file in scheduler.env admin-control.env; do
    for key in S3_ENDPOINT S3_BUCKET S3_REGION S3_ACCESS_KEY_ID S3_SECRET_ACCESS_KEY S3_FORCE_PATH_STYLE; do
      lines="$(grep -c "^[[:space:]]*$key[[:space:]]*=" "$shared_dir/$file" || true)"
      if [[ "$lines" == 0 ]]; then
        echo "Demo $file 缺少环境变量：${key}" >&2
        return 1
      fi
      value="$(sed -n "s/^$key=//p" "$shared_dir/$file")"
      if [[ "$lines" != 1 || ! "$value" =~ $simple_value ]]; then
        echo "Demo $file 环境变量格式无效：${key}（须为不加引号、无空白和注释的单行 $key=值）" >&2
        return 1
      fi
      if [[ "$key" == S3_FORCE_PATH_STYLE && "$value" != true && "$value" != false ]]; then
        echo "Demo $file 环境变量无效：${key}" >&2
        return 1
      fi
    done
  done
  for file in api.env worker.env scheduler.env admin-control.env; do
    verify_external_s3_endpoint "$file" S3_ENDPOINT "$simple_value" || return 1
  done
  verify_external_s3_endpoint api.env S3_PUBLIC_ENDPOINT "$simple_value" || return 1
  verify_external_s3_endpoint admin-control.env SKILL_PUBLISHER_S3_ENDPOINT "$simple_value" || return 1
}
if ! verify_object_storage_configuration; then
  exit 2
fi

if [[ -f "$accepted_env" ]]; then
  previous_release="$(shared_value accepted-release.env HOOX_DEMO_RELEASE_DIR)"
  previous_image="$(shared_value accepted-release.env HOOX_DEMO_IMAGE)" || previous_image=""
fi

# 临时文件在创建后立即登记，不依赖下一次创建或复制成功。
new_temporary_file() {
  local file
  file="$(mktemp "${2:-${TMPDIR:-/tmp}/hoox-demo.XXXXXX}")" || return 1
  temporary_files+=("$file")
  printf -v "$1" '%s' "$file"
}

copy_atomically() {
  local target="$2" candidate
  new_temporary_file candidate "$target.XXXXXX" || return 1
  cat "$1" >"$candidate" && mv -f -- "$candidate" "$target"
}

render_compose_env() {
  local target_image="$1" tenant_id="$2" admin_user_id="$3"
  printf 'HOOX_DEMO_IMAGE=%s\n' "$target_image"
  printf 'HOOX_DEMO_ROOT=%s\n' "$root"
  printf 'HOOX_DEMO_RELEASE_DIR=%s\n' "$release_dir"
  printf 'HOOX_DEMO_RELEASE_ID=%s\n' "$(basename "$release_dir")"
  if [[ -n "$tenant_id" ]]; then
    printf 'DEMO_TENANT_ID=%s\n' "$tenant_id"
  fi
  if [[ -n "$admin_user_id" ]]; then
    printf 'DEMO_ADMIN_USER_ID=%s\n' "$admin_user_id"
  fi
}

write_compose_env() {
  local temporary
  new_temporary_file temporary "$compose_env.XXXXXX" || return 1
  render_compose_env "$@" >"$temporary" && mv -f -- "$temporary" "$compose_env"
}

existing_tenant=""
existing_admin_user=""
if [[ -f "$compose_env" ]]; then
  existing_tenant="$(sed -n 's/^DEMO_TENANT_ID=//p' "$compose_env" | tail -n 1)"
  existing_admin_user="$(sed -n 's/^DEMO_ADMIN_USER_ID=//p' "$compose_env" | tail -n 1)"
fi
compose() (
  # 所有发布插值都取自明确传入的 env 文件，不使用调用方环境。
  unset HOOX_DEMO_IMAGE HOOX_DEMO_ROOT HOOX_DEMO_RELEASE_DIR HOOX_DEMO_RELEASE_ID DEMO_TENANT_ID DEMO_ADMIN_USER_ID
  docker compose --project-name hoox-demo --env-file "$compose_input_env" -f "$compose_file" "$@"
)

# shellcheck source=deploy/demo/runtime-config.sh
source "$(dirname "${BASH_SOURCE[0]}")/runtime-config.sh"
# shellcheck source=deploy/demo/legacy-run-inventory.sh
source "$(dirname "${BASH_SOURCE[0]}")/legacy-run-inventory.sh"

wait_http() {
  local url="$1"
  local attempts="${2:-60}"
  local curl_config="${3:-}"
  local curl_options=(--fail --silent --show-error --max-time 5)
  if [[ -n "$curl_config" ]]; then
    curl_options+=(--config "$curl_config")
  fi
  for ((attempt = 1; attempt <= attempts; attempt += 1)); do
    if curl "${curl_options[@]}" "${@:4}" "$url" >/dev/null; then
      return 0
    fi
    sleep 2
  done
  return 1
}

wait_worker_started() {
  local container_id state
  for ((attempt = 1; attempt <= 60; attempt += 1)); do
    container_id="$(compose ps -q worker)"
    if [[ -n "$container_id" ]]; then
      state="$(docker inspect --format '{{.State.Running}}|{{.RestartCount}}' "$container_id")"
      # 短暂 Running 不证明已开始消费；启动失败重启必须让发布失败，而不是由 API readiness 掩盖。
      if [[ "$state" != "true|0" ]]; then
        echo "Demo Worker 启动失败或发生重启" >&2
        return 1
      fi
      if docker logs "$container_id" 2>&1 | grep -Fx 'Agent Worker 开发进程已启动' >/dev/null; then
        return 0
      fi
    fi
    sleep 2
  done
  echo "Demo Worker 未在期限内完成启动" >&2
  return 1
}

cleanup() {
  local cleanup_failed=false
  if (( ${#temporary_files[@]} > 0 )) && ! rm -f -- "${temporary_files[@]}"; then
    cleanup_failed=true
  fi
  if [[ -n "$nginx_scratch_dir" ]] && ! rm -rf -- "$nginx_scratch_dir"; then
    cleanup_failed=true
  fi
  if [[ "$cleanup_failed" == true ]]; then
    echo "Demo 发布临时文件清理失败，请检查临时目录与 shared 目录中残留的受限文件" >&2
  fi
}

backup_nginx_configuration() {
  local source="$1" backup="$nginx_scratch_dir/$2"
  if sudo test -f "$source"; then
    # sudo 可能审计标准输出；令牌等配置只在文件之间复制。
    sudo install -o "$(id -u)" -g "$(id -g)" -m 0600 -- "$source" "$backup" || return 1
    printf -v "$2" '%s' "$backup"
  fi
}

demo_https() {
  local host="$1" path="$2"
  shift 2
  curl --noproxy '*' --resolve "$host:443:127.0.0.1" --silent --show-error --max-time 30 \
    "$@" "https://$host$path"
}

restore_nginx() {
  if [[ -n "$nginx_previous_admin_token" ]]; then
    sudo install -o root -g root -m 0600 "$nginx_previous_admin_token" "$nginx_admin_token" || return 1
  else
    sudo rm -f "$nginx_admin_token" || return 1
  fi
  if [[ -n "$nginx_previous_https" ]]; then
    sudo install -m 0644 "$nginx_previous_https" "$nginx_https" || return 1
  else
    sudo rm -f "$nginx_https" || return 1
  fi
  if [[ -n "$nginx_previous_configuration" ]]; then
    sudo install -m 0644 "$nginx_previous_configuration" /etc/nginx/conf.d/hoox-demo.conf || return 1
  else
    sudo rm -f /etc/nginx/conf.d/hoox-demo.conf || return 1
  fi
  if [[ -n "$nginx_bootstrap_configuration" ]]; then
    sudo install -m 0644 "$nginx_bootstrap_configuration" /etc/nginx/conf.d/hoox-demo-bootstrap.conf || return 1
  fi
  sudo nginx -t && sudo systemctl reload nginx
}

restore_nginx_if_touched() {
  if [[ "$nginx_configuration_touched" == "true" ]] && ! restore_nginx; then
    echo "Demo 恢复 Nginx 配置失败，请人工排查" >&2
  fi
}

rollback() {
  local status=$?
  trap - EXIT
  if (( status == 0 )); then
    return 0
  fi
  set +e
  if [[ "$candidate_took_over" == "false" ]]; then
    restore_nginx_if_touched
    cleanup
    exit "$status"
  fi
  local stopped=true
  compose stop admin-control admin-web >/dev/null 2>&1 || stopped=false
  compose stop api web scheduler worker >/dev/null 2>&1 || stopped=false
  if [[ "$stopped" == "false" ]]; then
    echo "Demo 无法确认候选服务已停止；保留 Nginx 内部路由隔离，不再自动回滚旧镜像，请人工排查" >&2
  else
    restore_nginx_if_touched
  fi
  if [[ -f "$forward_repair" ]]; then
    echo "Hoox Demo 发布失败：数据库已应用新迁移或迁移状态不确定；保留新数据库，不再自动回滚旧镜像，请排查后发布修复版本（前向修复）" >&2
    cleanup
    exit "$status"
  fi
  if [[ "$stopped" == "false" ]]; then
    cleanup
    exit "$status"
  fi
  if [[ -z "$previous_release" || ! -f "$previous_release/docker-compose.yml" || ! -s "$accepted_env" ]]; then
    echo "Hoox Demo 发布失败：没有可用的已验收版本记录，不再自动回滚旧镜像" >&2
    cleanup
    exit "$status"
  fi
  if copy_atomically "$accepted_env" "$compose_env"; then
    compose_file="$previous_release/docker-compose.yml"
    local -a restore_services=(postgres api web scheduler worker admin-control admin-web)
    # 退回上一版本（包括仍含已下架 MinIO 依赖的旧版本）时禁止拉取，只使用本机缓存镜像。
    compose up -d --pull never --force-recreate "${restore_services[@]}" || true
    ln -sfn "$previous_release" "$root/current"
  else
    echo "Demo 无法写入已验收的 Compose 配置，请人工排查" >&2
    cleanup
    exit "$status"
  fi
  echo "Hoox Demo 发布失败，已尝试恢复上一应用版本；数据库迁移不会自动回退" >&2
  cleanup
  exit "$status"
}
# 在替换 Nginx 文件或启动容器之前，校验候选路由及证书与私钥的匹配情况。
trap cleanup EXIT
DEV_ADMIN_CONTROL_TOKEN="$(shared_value admin-control.env DEV_ADMIN_CONTROL_TOKEN)"
if [[ ! "$DEV_ADMIN_CONTROL_TOKEN" =~ ^[A-Za-z0-9._~-]+$ ]] ||
  (( ${#DEV_ADMIN_CONTROL_TOKEN} < 32 || ${#DEV_ADMIN_CONTROL_TOKEN} > 512 )); then
  echo "Demo Admin Control Token 格式无效" >&2
  exit 1
fi
new_temporary_file nginx_candidate
new_temporary_file nginx_compatibility_candidate
new_temporary_file nginx_https_candidate
new_temporary_file admin_token_candidate
new_temporary_file nginx_preflight
new_temporary_file nginx_preflight_https
# root 在私有目录内创建 PID 和备份，避免在粘滞目录中打开其他用户预建的文件。
nginx_scratch_dir="$(mktemp -d "${TMPDIR:-/tmp}/hoox-demo-preflight.XXXXXX")"
printf -v host_map '%s $host; ' "${hosts[@]}"
sed -e "s/@@DOMAIN@@/$domain/g" -e "s/@@CERT_HOSTS@@/${certificate_hosts[*]}/g" \
  -e "s/@@HOST_MAP@@/$host_map/g" -e "s/@@BACKUP_DOMAIN@@/$backup_domain/g" \
  "$release_dir/nginx.conf.template" >"$nginx_candidate"
sed -e '/^    app\.hooxing\.cv workspace;$/d' -e '/^    admin\.hooxing\.cv admin;$/d' \
  "$nginx_candidate" >"$nginx_compatibility_candidate"
sed -e "s/@@DOMAIN@@/$domain/g" \
  "$release_dir/nginx-https.conf.template" >"$nginx_https_candidate"
printf 'proxy_set_header Authorization "Bearer %s";\n' "$DEV_ADMIN_CONTROL_TOKEN" \
  >"$admin_token_candidate"
sed "s|include $nginx_admin_token;|include \"$admin_token_candidate\";|g" \
  "$nginx_https_candidate" >"$nginx_preflight_https"
test_nginx_candidate() {
  local pid_file="$nginx_scratch_dir/$2.pid"
  {
    printf 'error_log stderr;\npid "%s";\nevents {}\nhttp {\n  access_log off;\n' "$pid_file"
    sed "s|include $nginx_https;|include \"$nginx_preflight_https\";|g" "$1"
    printf '}\n'
  } >"$nginx_preflight"
  sudo nginx -t -c "$nginx_preflight"
}
if ! test_nginx_candidate "$nginx_candidate" nginx ||
  ! test_nginx_candidate "$nginx_compatibility_candidate" compatibility; then
  echo "Demo Nginx 候选配置预检失败，未切换线上配置" >&2
  exit 2
fi
if [[ "$preflight_only" == "true" ]]; then
  echo "Demo 域名、共享配置与 Nginx 候选配置预检通过"
  exit 0
fi

# EXIT 覆盖显式 exit，且只在主 shell 回滚，避免命令替换中的失败重复恢复。
trap rollback EXIT
new_temporary_file candidate_compose_env "$compose_env.XXXXXX"
render_compose_env "$image" "$existing_tenant" "$existing_admin_user" >"$candidate_compose_env"
compose_input_env="$candidate_compose_env"

compose pull api web admin-control admin-web scheduler worker migrate
# 密钥准备可以写入三个 env；先在暂存副本上执行，失败时不改动现用配置。
sandbox_env_files=(admin-control.env worker.env scheduler.env)
sandbox_env_copies=()
sandbox_env_mounts=()
for file in "${sandbox_env_files[@]}"; do
  new_temporary_file sandbox_env_copy "$shared_dir/$file.XXXXXX"
  cat "$shared_dir/$file" >"$sandbox_env_copy"
  sandbox_env_copies+=("$sandbox_env_copy")
  sandbox_env_mounts+=(--mount "type=bind,src=$sandbox_env_copy,dst=/config/$file")
done
docker run --rm --network none --user "$(id -u):$(id -g)" \
  "${sandbox_env_mounts[@]}" \
  "$image" node scripts/prepare-demo-sandbox-key.mjs
# 旧版没有内部端点；先排空旧网关，再允许候选改动数据库或启动 API。
new_temporary_file admin_curl_config
backup_nginx_configuration /etc/nginx/conf.d/hoox-demo.conf nginx_previous_configuration
backup_nginx_configuration /etc/nginx/conf.d/hoox-demo-bootstrap.conf nginx_bootstrap_configuration
backup_nginx_configuration "$nginx_admin_token" nginx_previous_admin_token
backup_nginx_configuration "$nginx_https" nginx_previous_https
nginx_initial_candidate="$nginx_candidate"
# 首次切换时保留旧镜像的入口，待新静态服务能实际输出根挂载页面后再开放永久跳转。
if [[ -z "$nginx_previous_configuration" ]] ||
  ! grep -Fq '    app.hooxing.cv workspace;' "$nginx_previous_configuration"; then
  nginx_initial_candidate="$nginx_compatibility_candidate"
fi
nginx_configuration_touched=true
sudo install -o root -g root -m 0600 "$admin_token_candidate" "$nginx_admin_token"
sudo install -m 0644 "$nginx_https_candidate" "$nginx_https"
sudo install -m 0644 "$nginx_initial_candidate" /etc/nginx/conf.d/hoox-demo.conf
sudo rm -f /etc/nginx/conf.d/hoox-demo-bootstrap.conf
sudo nginx -t
# 旧 worker 可能仍在处理 reload 前接入的连接，必须先退出。
old_nginx_workers="$(pgrep -f '^nginx: worker process')" || [[ $? == 1 ]]
sudo systemctl reload nginx
# reload 仅发信号；确认新规则已在本机 TLS 入口提供服务后，才能启动注册内部命令的 API。
internal_response=""
for ((attempt = 1; attempt <= 30; attempt += 1)); do
  internal_response="$(demo_https "$domain" /api/internal/deploy-gate --max-time 5 \
    --write-out '%{http_code}')" || internal_response=""
  live_nginx_workers="$(pgrep -f '^nginx: worker process')" || [[ $? == 1 ]]
  old_worker_alive=false
  for pid in $old_nginx_workers; do
    if grep -Fxq "$pid" <<<"$live_nginx_workers"; then old_worker_alive=true; break; fi
  done
  if [[ "$internal_response" == $'Hoox internal route blocked\n404' && "$old_worker_alive" == "false" ]]; then
    break
  fi
  sleep 1
done
if [[ "$internal_response" != $'Hoox internal route blocked\n404' ]]; then
  echo "Demo Nginx 内部路由隔离未生效，未开始候选接管" >&2
  exit 1
fi
if [[ "$old_worker_alive" == "true" ]]; then
  echo "Demo Nginx 旧 worker 未在期限内退出，未开始候选接管" >&2
  exit 1
fi
for host in "${hosts[@]}"; do
  if [[ "$host" == "$domain" ]]; then continue; fi
  if ! internal_response="$(demo_https "$host" /api/internal/deploy-gate --max-time 5 --write-out '%{http_code}')" ||
    [[ "$internal_response" != $'Hoox internal route blocked\n404' ]]; then
    echo "Demo Nginx TLS 或内部路由隔离检查未通过：$host" >&2
    exit 1
  fi
done

# 重建前仍连着上一 epoch 的数据库；切换数据卷时这是保住配置的最后时机。
export_runtime_config before-deploy
# 重建基础设施可能影响现用应用；仅从此处开始允许停止服务和重建已验收版本。
mv -f -- "$candidate_compose_env" "$compose_env"
compose_input_env="$compose_env"
candidate_took_over=true
for i in "${!sandbox_env_files[@]}"; do
  file="$shared_dir/${sandbox_env_files[i]}"
  if ! cmp -s "${sandbox_env_copies[i]}" "$file"; then
    mv -f -- "${sandbox_env_copies[i]}" "$file"
  fi
done
# 关闭时 Worker 需要 PostgreSQL 来收尾并释放租约。容器宽限覆盖进程的关闭期限。
compose stop --timeout 20 worker
compose up -d --force-recreate postgres
# 只经 TCP 判定就绪：首次初始化期间的临时服务器只监听 Unix socket，避免与初始化脚本并发。
postgres_ready=false
for ((attempt = 1; attempt <= 60; attempt += 1)); do
  if compose exec -T postgres sh -c 'pg_isready -q -h 127.0.0.1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'; then
    postgres_ready=true
    break
  fi
  sleep 2
done
if [[ "$postgres_ready" != "true" ]]; then
  echo "Demo PostgreSQL 未在期限内就绪" >&2
  exit 1
fi
# 保留数据卷时初始化脚本不会自动执行；发布前幂等补齐新增的受限角色（如 Webhook Dispatcher），
# 角色与密码只来自容器内 infra.env，不经宿主机命令行。
compose exec -T postgres sh /docker-entrypoint-initdb.d/10-hoox-demo.sh
# 已有角色不改密码；复用 Scheduler 服务的环境文件、网络与 DSN 做真实认证，失败时禁止迁移。
# pg 仅声明在 Scheduler 包中，必须从该包解析，且不得把底层连接错误中的凭据写入日志。
compose --profile ops run --rm --no-deps --entrypoint node scheduler --input-type=module -e '
  import { createRequire } from "node:module";
  const { Client } = createRequire(`${process.cwd()}/runtime-ts/apps/scheduler/package.json`)("pg");
  for (const key of ["WEBHOOK_DISPATCHER_DATABASE_URL", "DATABASE_TRAJECTORY_DIRECTORY_URL"]) {
    let client;
    try {
      if (!process.env[key]) throw new Error();
      client = new Client({connectionString: process.env[key], connectionTimeoutMillis: 10000, query_timeout: 10000});
      await client.connect();
      await client.query("SELECT 1");
    } catch {
      console.error(`Demo Scheduler 的 ${key} 数据库认证探针失败，已停止迁移`);
      process.exitCode = 1;
      break;
    } finally {
      await client?.end().catch(() => {});
    }
  }
'
# 业务迁移可能更新持久化契约；其余旧写入者也不得跨越迁移提交。
compose stop api admin-control scheduler
# 旧写入者已停止；拒绝在遗留 Run 未取消时切换到唯一的 V2 执行路径。
if ! legacy_run_count="$(legacy_run_inventory false)" || [[ ! "$legacy_run_count" =~ ^[0-9]+$ ]]; then
  echo '无法验证 Demo 的历史 Run 已排空；请检查数据库连接、权限与 Schema，未启动迁移。' >&2
  exit 1
fi
if [[ "$legacy_run_count" != 0 ]]; then
  printf 'Demo 存在 %s 个无队列行的非终态 Run；请在维护窗口运行 cancel-legacy-runs.sh --execute，再重试部署。\n' "$legacy_run_count" >&2
  exit 1
fi
# 在迁移启动前持久化不确定状态，覆盖迁移提交后、结果返回前进程中断的窗口。
inherited_forward_repair=false
if [[ -f "$forward_repair" ]]; then
  inherited_forward_repair=true
else
  (umask 077; : >"$forward_repair")
fi
migration_output="$(compose --profile ops run --rm migrate)" || {
  echo "Demo 迁移命令失败" >&2
  exit 1
}
migration_result="$(grep '^HOOX_MIGRATIONS_APPLIED' <<<"$migration_output" || true)"
unset migration_output
if [[ "$migration_result" == HOOX_MIGRATIONS_APPLIED=0 && "$inherited_forward_repair" == "false" ]]; then
  rm -f -- "$forward_repair"
fi
unset migration_result
restore_runtime_config

set -a
# shellcheck disable=SC1091
source "$shared_dir/infra.env"
# shellcheck disable=SC1091
source "$shared_dir/demo-account.env"
set +a
compose up -d api web
wait_http "http://127.0.0.1:3001/live"
wait_http "http://127.0.0.1:4173/"
wait_http "https://$domain/api/ready" 60 "" --noproxy '*' --resolve "$domain:443:127.0.0.1"

account_payload="$(python3 - <<'PY'
import json, os
print(json.dumps({
    "name": os.environ["DEMO_ACCOUNT_DISPLAY_NAME"],
    "email": os.environ["DEMO_ACCOUNT_EMAIL"],
    "password": os.environ["DEMO_ACCOUNT_PASSWORD"],
}, ensure_ascii=False))
PY
)"
demo_account_exists="$(printf '%s\n' \
  "SELECT EXISTS(SELECT 1 FROM :\"runtime_schema\".better_auth_users WHERE email=lower(:'demo_email'))::text;" \
  | compose exec -T postgres psql \
      --username "$POSTGRES_USER" \
      --dbname "$POSTGRES_DB" \
      --set=runtime_schema="$DATABASE_SCHEMA" \
      --set=demo_email="$DEMO_ACCOUNT_EMAIL" \
      --tuples-only --no-align)"
if [[ "$demo_account_exists" != "true" && "$demo_account_exists" != "false" ]]; then
  echo "Demo 账号存在性检查失败" >&2
  exit 1
fi
new_temporary_file cookie_jar
new_temporary_file account_response
if [[ "$demo_account_exists" == "false" ]]; then
  # 已有账号继续使用原凭据；注册关闭、重复注册防护或邮件发送策略不应阻断重复发布。
  signup_status="$(demo_https "$domain" /api/api/auth/sign-up/email --output "$account_response" --write-out '%{http_code}' \
  --header 'Content-Type: application/json' \
  --header "Origin: https://$domain" \
  --header "Referer: https://$domain/" \
  --cookie-jar "$cookie_jar" --data "$account_payload")"
  if [[ "$signup_status" != "200" && "$signup_status" != "201" && "$signup_status" != "409" && "$signup_status" != "422" ]]; then
    echo "Demo 账号注册失败：HTTP $signup_status" >&2
    echo "空库重建时开放注册默认关闭，需先在后台「身份与登录」打开后重新部署。" >&2
    exit 1
  fi
fi
demo_identity_verified="$(printf '%s\n' \
  "WITH target AS (UPDATE :\"runtime_schema\".better_auth_users SET email_verified=true,updated_at=clock_timestamp() WHERE email=lower(:'demo_email') RETURNING email_verified) SELECT email_verified::text FROM target LIMIT 1;" \
  | compose exec -T postgres psql \
      --username "$POSTGRES_USER" \
      --dbname "$POSTGRES_DB" \
      --set=runtime_schema="$DATABASE_SCHEMA" \
      --set=demo_email="$DEMO_ACCOUNT_EMAIL" \
      --tuples-only --no-align)"
if [[ "$demo_identity_verified" != "true" ]]; then
  echo "Demo 账号邮箱验证初始化失败" >&2
  exit 1
fi
signin_payload="$(python3 - <<'PY'
import json, os
print(json.dumps({
    "email": os.environ["DEMO_ACCOUNT_EMAIL"],
    "password": os.environ["DEMO_ACCOUNT_PASSWORD"],
}, ensure_ascii=False))
PY
)"
signin_status="$(demo_https "$domain" /api/api/auth/sign-in/email --output "$account_response" --write-out '%{http_code}' \
  --header 'Content-Type: application/json' --header 'Sec-Fetch-Site: same-origin' \
  --header "Origin: https://$domain" --header "Referer: https://$domain/" \
  --cookie "$cookie_jar" --cookie-jar "$cookie_jar" --data "$signin_payload")"
if [[ "$signin_status" != 200 ]]; then
  echo "Demo 账号登录初始化失败：HTTP $signin_status" >&2
  exit 1
fi
exchange_status="$(demo_https "$domain" /api/v1/auth/exchange --output "$account_response" --write-out '%{http_code}' \
  --request POST --header "Origin: https://$domain" --cookie "$cookie_jar")"
if [[ "$exchange_status" != "200" ]]; then
  echo "Demo 账号 Session 交换失败" >&2
  exit 1
fi
admin_access_token="$(python3 - "$account_response" <<'PY'
import json, sys
with open(sys.argv[1], encoding="utf-8") as response_file:
    payload = json.load(response_file)
token = payload.get("data", {}).get("accessToken")
if not isinstance(token, str) or not token.startswith("hoox_session_"):
    raise SystemExit(1)
print(token)
PY
)"
printf 'header = "Authorization: Bearer %s"\n' "$admin_access_token" >"$admin_curl_config"

account_record="$(printf '%s\n' \
  "SELECT user_id||'|'||personal_tenant_id FROM :\"runtime_schema\".user_accounts WHERE normalized_email=lower(:'demo_email') LIMIT 1;" \
  | compose exec -T postgres psql \
      --username "$POSTGRES_USER" \
      --dbname "$POSTGRES_DB" \
      --set=runtime_schema="$DATABASE_SCHEMA" \
      --set=demo_email="$DEMO_ACCOUNT_EMAIL" \
      --tuples-only --no-align)"
IFS='|' read -r admin_user_id tenant_id <<<"$account_record"
if [[ ! "$tenant_id" =~ ^tenant_[a-zA-Z0-9_-]+$ || ! "$admin_user_id" =~ ^[A-Za-z0-9][A-Za-z0-9_-]{2,127}$ ]]; then
  echo "Demo Tenant 或管理员初始化失败" >&2
  exit 1
fi
printf '%s\n' \
  "INSERT INTO :\"runtime_schema\".platform_control_operators(user_id,role,status) VALUES(:'demo_user_id','admin','active') ON CONFLICT (user_id) DO UPDATE SET role='admin',status='active',updated_at=clock_timestamp(); INSERT INTO :\"runtime_schema\".platform_skill_operators(user_id,role,status) VALUES(:'demo_user_id','admin','active') ON CONFLICT (user_id) DO UPDATE SET role='admin',status='active',version_token=platform_skill_operators.version_token+1,updated_at=clock_timestamp(); UPDATE :\"runtime_schema\".installation_state SET administrator_user_id=:'demo_user_id',initialized_at=COALESCE(initialized_at,clock_timestamp()) WHERE singleton=true AND administrator_user_id IS NULL;" \
  | compose exec -T postgres psql \
      --username "$POSTGRES_USER" \
      --dbname "$POSTGRES_DB" \
      --set=runtime_schema="$DATABASE_SCHEMA" \
      --set=demo_user_id="$admin_user_id" \
      --quiet
write_compose_env "$image" "$tenant_id" "$admin_user_id"
# --remove-orphans 会停掉并移除已从 Compose 删除的旧容器（如旧 MinIO），不删除任何数据卷。
compose up -d --remove-orphans --force-recreate api admin-control admin-web scheduler worker
wait_http "http://127.0.0.1:3003/live"
wait_http "http://127.0.0.1:4174/"
sleep 10
for service in api web admin-control admin-web scheduler worker; do
  container_id="$(compose ps -q "$service")"
  if [[ -z "$container_id" || "$(docker inspect --format '{{.State.Running}}' "$container_id")" != "true" ]]; then
    echo "Demo 服务未保持运行：$service" >&2
    compose logs --no-color --tail 80 "$service" >&2 || true
    exit 1
  fi
done
wait_worker_started
wait_http "http://127.0.0.1:3001/ready"
wait_http "http://127.0.0.1:3003/ready"
for mount in workspace:4173 admin:4174; do
  if ! curl --noproxy '*' --fail --silent --show-error --max-time 5 \
    --header "X-Hoox-Mount: ${mount%:*}" "http://127.0.0.1:${mount#*:}/" |
    grep -F 'name="hoox-root-mount" content="1"' >/dev/null; then
    echo "Demo 静态服务根挂载检查失败：${mount%:*}" >&2
    exit 1
  fi
done
if [[ "$nginx_initial_candidate" != "$nginx_candidate" ]]; then
  sudo install -m 0644 "$nginx_candidate" /etc/nginx/conf.d/hoox-demo.conf
  sudo nginx -t
  sudo systemctl reload nginx
  wait_http "https://app.hooxing.cv/threads/thread_probe" 15 "" --noproxy '*' --resolve 'app.hooxing.cv:443:127.0.0.1'
fi
admin_overview="/v1/admin/control/overview"
wait_http "https://$domain$admin_overview" 60 "$admin_curl_config" --noproxy '*' --resolve "$domain:443:127.0.0.1"
for host in "${hosts[@]}"; do
  expected_mount=""
  legacy_paths=(/app /admin/)
  legacy_targets=()
  case "$host" in
    app.hooxing.cv|admin.hooxing.cv)
      expected_mount="1"
      legacy_paths=('/app/threads/thread_probe?mode=root' '/admin/runs?mode=root')
      legacy_targets=('https://app.hooxing.cv/threads/thread_probe?mode=root' 'https://admin.hooxing.cv/runs?mode=root')
      ;;
  esac
  http_redirect="$(curl --noproxy '*' --resolve "$host:80:127.0.0.1" --silent --show-error --max-time 5 \
    --output /dev/null --write-out '%{http_code} %{redirect_url}' "http://$host/")"
  root_response="$(demo_https "$host" / --output /dev/null --write-out '%{http_code} %{redirect_url}')"
  if [[ "$http_redirect" != "301 https://$host/" || "$root_response" != "200 " ]]; then
    echo "Demo 域名的 HTTP 跳转或 HTTPS 根入口与预期不符：$host" >&2
    exit 1
  fi
  if [[ -n "$expected_mount" ]] &&
    ! demo_https "$host" / --fail | grep -F 'name="hoox-root-mount" content="1"' >/dev/null; then
    echo "Demo 域名根路径未挂载应用：$host" >&2
    exit 1
  fi
  for i in "${!legacy_paths[@]}"; do
    path="${legacy_paths[i]}"
    status="$(demo_https "$host" "$path" --output /dev/null --write-out '%{http_code} %{redirect_url}')"
    expected="200 "
    if [[ "${#legacy_targets[@]}" != 0 ]]; then expected="308 ${legacy_targets[i]}"; fi
    if [[ "$status" != "$expected" ]]; then
      echo "Demo 域名旧入口检查失败：$host$path" >&2
      exit 1
    fi
  done
  status="$(demo_https "$host" /api/ready --output /dev/null --write-out '%{http_code}')"
  if [[ "$status" != 200 ]]; then
    echo "Demo 域名自检失败：$host/api/ready 返回 HTTP $status" >&2
    exit 1
  fi
  unauthorized_status="$(demo_https "$host" "$admin_overview" --output /dev/null --write-out '%{http_code}')"
  admin_status="$(demo_https "$host" "$admin_overview" --config "$admin_curl_config" --output /dev/null --write-out '%{http_code}')"
  if [[ "$unauthorized_status" != 401 || "$admin_status" != 200 ]]; then
    echo "Demo 后台鉴权自检失败：$host（无会话 HTTP $unauthorized_status，有会话 HTTP $admin_status）" >&2
    exit 1
  fi
  logout_cookie="$cookie_jar"
  if [[ "$host" != "$domain" ]]; then
    # 用无会话 Cookie 触发现有 CSRF 检查，避免部署探针耗尽同一来源 IP 的登录限额。
    logout_cookie="hoox-deploy-origin-probe=1"
  fi
  logout_status="$(demo_https "$host" /api/api/auth/sign-out --output /dev/null --write-out '%{http_code}' \
    --request POST --header "Origin: https://$host" --cookie "$logout_cookie")"
  if [[ "$logout_status" != 200 ]]; then
    echo "Demo 账号退出失败：$host 返回 HTTP $logout_status" >&2
    exit 1
  fi
done
rm -f "$cookie_jar" "$account_response"

ln -sfn "$release_dir" "$root/current"
copy_atomically "$compose_env" "$accepted_env"
trap - EXIT
if [[ -f "$forward_repair" ]] && ! rm -f -- "$forward_repair"; then
  echo "Demo 发布已验收，但无法清除待前向修复标记，请人工排查" >&2
fi
cleanup
export_runtime_config after-deploy

find "$root/releases" -mindepth 1 -maxdepth 1 -type d -printf '%T@ %p\n' \
  | sort -nr \
  | awk 'NR>5 {print $2}' \
  | while IFS= read -r old_release; do
      if [[ "$old_release" != "$release_dir" && "$old_release" != "$previous_release" ]]; then
        rm -rf -- "$old_release"
      fi
    done

cleanup_demo_images() {
  local repository=ghcr.io/hooxing/hoox-demo current_id previous_id removals ref
  [[ "$image" == "$repository@"* ]] || return 0

  # 保留当前和上一次已验收的镜像及其全部别名，剩余名额按镜像创建时间补足 3 个不同 ID。
  if [[ "$previous_image" != "$repository@"* ]] ||
    ! current_id="$(docker image inspect --format '{{.Id}}' "$image" 2>/dev/null)" ||
    ! previous_id="$(docker image inspect --format '{{.Id}}' "$previous_image" 2>/dev/null)" ||
    ! removals="$(TZ=UTC docker image ls --digests --no-trunc \
      --format '{{.CreatedAt}}|{{.Repository}}|{{.Tag}}|{{.Digest}}|{{.ID}}' 2>/dev/null \
      | LC_ALL=C sort -r \
      | awk -F '|' -v repo="$repository" -v current="$current_id" -v previous="$previous_id" \
          -v current_ref="$image" -v previous_ref="$previous_image" '
        $2 == repo {
          id = $5
          if (NF != 5 || id !~ /^sha256:[0-9a-f]+$/ || length(id) != 71) exit 1
          canonical = repo "@" $4
          if (id == current || canonical == current_ref) { keep[id] = 1; found_current = 1 }
          if (id == previous || canonical == previous_ref) { keep[id] = 1; found_previous = 1 }
          if (!(id in ordered)) {
            ordered[id] = 1
            ids[++n] = id
          }
          if ($3 ~ /^[[:alnum:]_][[:alnum:]_.-]*$/) ref = repo ":" $3
          else if ($3 == "<none>" && $4 ~ /^sha256:[0-9a-f]+$/ && length($4) == 71) ref = canonical
          else exit 1
          if ((ref in refs) && refs[ref] != id) exit 1
          refs[ref] = id
        }
        END {
          if (!found_current || !found_previous) exit 1
          for (id in keep) kept++
          for (i = 1; i <= n && kept < 3; i++) {
            if (!(ids[i] in keep)) { keep[ids[i]] = 1; kept++ }
          }
          for (ref in refs) if (!(refs[ref] in keep)) print ref
        }
      ')"; then
    echo "无法确认 Demo 镜像保留范围，跳过旧镜像清理" >&2
    return 0
  fi
  while IFS= read -r ref; do
    if [[ -n "$ref" ]] && ! docker image rm --no-prune "$ref" >/dev/null 2>&1; then
      echo "无法清理旧 Demo 镜像：$ref" >&2
    fi
  done <<<"$removals"
}

cleanup_demo_images
echo "Hoox Demo 发布完成：$release_id"
