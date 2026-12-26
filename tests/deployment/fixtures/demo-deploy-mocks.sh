#!/usr/bin/env bash
set -euo pipefail

# 完整执行真实发布脚本，仅替换外部进程；所有可写文件都位于测试临时目录。
export HOOX_DEMO_ROOT="$(cd "$FIXTURE_ROOT" && pwd)"
export TMPDIR="$HOOX_DEMO_ROOT/tmp"

compose_services() {
  awk '
    /^services:[[:space:]]*$/ { in_services = 1; next }
    in_services && /^[^[:space:]]/ { exit }
    in_services && /^  [[:alnum:]_-]+:/ {
      service = $1
      sub(/:$/, "", service)
      print service
    }
  ' "$1"
}

docker() {
  printf 'docker %s\n' "$*" >>"$MOCK_LOG"
  local compose_file="" previous_argument="" argument service declared_services=""
  if [[ "$1" == image ]]; then
    case "$2" in
      inspect)
        if [[ "${!#}" == "$HOOX_DEMO_IMAGE" ]]; then
          printf '%s\n' "$MOCK_CURRENT_IMAGE_ID"
        elif [[ "${MOCK_IMAGE_CLEANUP:-}" == previous-missing ]]; then
          return 1
        else
          printf '%s\n' "$MOCK_PREVIOUS_IMAGE_ID"
        fi ;;
      ls)
        grep '^HOOX_DEMO_IMAGE=' "$FIXTURE_ROOT/shared/accepted-release.env" >>"$MOCK_LOG"
        printf '%s\n' "$MOCK_IMAGE_ROWS"
        # 模拟列表部分写出后失败；不能根据不完整结果删除镜像。
        [[ "${MOCK_IMAGE_CLEANUP:-}" != list-failure ]] ;;
      rm)
        [[ "${MOCK_IMAGE_CLEANUP:-}:${!#}" != remove-failure:*:expired ]] ;;
      *) return 2 ;;
    esac
    return $?
  elif [[ "$1" == compose ]]; then
    local env_file=""
    for argument in "$@"; do
      if [[ "$previous_argument" == --env-file ]]; then env_file="$argument"; fi
      if [[ "$previous_argument" == -f ]]; then compose_file="$argument"; fi
      previous_argument="$argument"
    done
    if [[ -f "$compose_file" ]]; then
      declared_services="$(compose_services "$compose_file")"
    fi
    local resolved_image="${HOOX_DEMO_IMAGE-}" resolved_directory="${HOOX_DEMO_RELEASE_DIR-}"
    local resolved_release="${HOOX_DEMO_RELEASE_ID-}" resolved_tenant="${DEMO_TENANT_ID-}" resolved_admin="${DEMO_ADMIN_USER_ID-}"
    if [[ ! ${HOOX_DEMO_IMAGE+x} ]]; then resolved_image="$(sed -n 's/^HOOX_DEMO_IMAGE=//p' "$env_file" | tail -n 1)"; fi
    if [[ ! ${HOOX_DEMO_RELEASE_DIR+x} ]]; then resolved_directory="$(sed -n 's/^HOOX_DEMO_RELEASE_DIR=//p' "$env_file" | tail -n 1)"; fi
    if [[ ! ${HOOX_DEMO_RELEASE_ID+x} ]]; then resolved_release="$(sed -n 's/^HOOX_DEMO_RELEASE_ID=//p' "$env_file" | tail -n 1)"; fi
    if [[ ! ${DEMO_TENANT_ID+x} ]]; then resolved_tenant="$(sed -n 's/^DEMO_TENANT_ID=//p' "$env_file" | tail -n 1)"; fi
    if [[ ! ${DEMO_ADMIN_USER_ID+x} ]]; then resolved_admin="$(sed -n 's/^DEMO_ADMIN_USER_ID=//p' "$env_file" | tail -n 1)"; fi
    if [[ "$*" == *' pull '* ]]; then
      printf 'pull image=%s\n' "$resolved_image" >>"$MOCK_LOG"
    fi
    if [[ "$*" == *' stop '* && "$MOCK_MODE" != candidate-stop-failure ]]; then
      for service in "$@"; do
        case "$service" in
          api|web|admin-control|admin-web|scheduler|worker)
            command rm -f "$FIXTURE_ROOT/$service.image" ;;
        esac
      done
    fi
    if [[ "$*" == *' up '* ]]; then
      printf 'up image=%s\n' "$resolved_image" >>"$MOCK_LOG"
      if [[ "$*" == *' --remove-orphans '* && $'\n'"$declared_services"$'\n' != *$'\n'minio$'\n'* ]]; then
        command rm -f "$FIXTURE_ROOT/minio.running"
        printf 'orphan removed minio\n' >>"$MOCK_LOG"
      fi
      # 模拟带已下架 MinIO 依赖的旧版本 Compose：未传 --pull never 时禁止启动，验证退回绝不触发拉取。
      if [[ $'\n'"$declared_services"$'\n' == *$'\n'minio$'\n'* ]]; then
        if [[ "$*" != *' --pull never '* ]]; then
          printf 'rejected pull-allowed rollback minio compose=%s\n' "$compose_file" >>"$MOCK_LOG"
          return 1
        fi
        printf 'cached-local-minio' >"$FIXTURE_ROOT/minio.running"
        printf 'restored cached minio without pull\n' >>"$MOCK_LOG"
      fi
      for service in "$@"; do
        case "$service" in
          postgres|api|web|admin-control|admin-web|scheduler|worker)
            # pipefail 下不把 printf 管道给 grep -q：bash stdout 按行缓冲，grep -q 提前退出会向 printf 发送 SIGPIPE(141)，导致已声明服务偶发被误判缺失。
            if [[ $'\n'"$declared_services"$'\n' != *$'\n'"$service"$'\n'* ]]; then
              printf 'rejected missing service=%s compose=%s\n' "$service" "$compose_file" >>"$MOCK_LOG"
              return 1
            fi
            if [[ "$service" != postgres ]]; then
              printf '%s' "$resolved_image|$resolved_directory|$resolved_release|$resolved_tenant|$resolved_admin" >"$FIXTURE_ROOT/$service.image"
            fi
            ;;
        esac
      done
    fi
  fi
  if [[ "$*" == *' stop api web scheduler worker'* && "$MOCK_MODE" == candidate-stop-failure ]]; then
    return 48
  fi
  if [[ "$1" == run && "$*" == *scripts/prepare-demo-sandbox-key.mjs ]]; then
    case "$MOCK_MODE" in
      sandbox-key-preflight-failure|sandbox-key-persist|nginx-old-worker-hung)
        for argument in "$@"; do
          if [[ "$argument" == type=bind,src=*,dst=/config/worker.env ]]; then
            local mounted_file="${argument#type=bind,src=}"
            printf 'MODEL_CREDENTIAL_ENCRYPTION_KEY=test-placeholder\n' >>"${mounted_file%,dst=*}"
          fi
        done ;;
    esac
    if [[ "$MOCK_MODE" == sandbox-key-preflight-failure ]]; then return 38; fi
  fi
  if [[ "$*" == *' pull '* && "$MOCK_MODE" == command-failure ]]; then
    return 37
  fi
  if [[ "$*" == *'/docker-entrypoint-initdb.d/10-hoox-demo.sh'* && "$MOCK_MODE" == *pre-migration-failure ]]; then
    return 1
  fi
  if [[ "$*" == *' run --rm migrate'* ]]; then
    if [[ "$MOCK_MODE" == migrate-failure ]]; then
      return 1
    fi
    printf 'migrate schema=%s\n' "$(sed -n 's/^DATABASE_SCHEMA=//p' "$FIXTURE_ROOT/shared/migration.env")" >>"$MOCK_LOG"
    case "$MOCK_MODE" in
      *with-new-migration*|first-install-success|fresh-db-new-migration-failure|mismatched-migration-target-startup-failure)
        printf 'HOOX_MIGRATIONS_APPLIED=1\n' ;;
      migration-report-malformed-startup-failure) printf 'HOOX_MIGRATIONS_APPLIED=invalid\n' ;;
      migration-report-duplicate-startup-failure) printf 'HOOX_MIGRATIONS_APPLIED=0\nHOOX_MIGRATIONS_APPLIED=0\n' ;;
      migration-report-missing-startup-failure) ;;
      *) printf 'HOOX_MIGRATIONS_APPLIED=0\n' ;;
    esac
  fi
  if [[ "$*" == *'--entrypoint node scheduler --input-type=module -e'* ]]; then
    local probe="${!#}" scheduler_url
    scheduler_url="$(sed -n 's/^WEBHOOK_DISPATCHER_DATABASE_URL=//p' "$FIXTURE_ROOT/shared/scheduler.env" | tail -n 1)"
    local directory_url
    directory_url="$(sed -n 's/^DATABASE_TRAJECTORY_DIRECTORY_URL=//p' "$FIXTURE_ROOT/shared/scheduler.env" | tail -n 1)"
    (
      cd "$FIXTURE_ROOT"
      DATABASE_TRAJECTORY_DIRECTORY_URL="$directory_url" WEBHOOK_DISPATCHER_DATABASE_URL="$scheduler_url" node --input-type=module -e "$probe"
    )
    return
  fi
  if [[ "$*" == *'exec -T postgres sh -ec'*'include_actors='* ]]; then
    local query
    query="$(cat)"
    [[ "$query" == *'REPEATABLE READ READ ONLY'*'thread_follow_up_queue'* ]] || return 59
    printf 'legacy inventory\n' >>"$MOCK_LOG"
    case "$MOCK_MODE" in
      legacy-run-present) printf '3\n' ;;
      legacy-inventory-error) return 1 ;;
      legacy-inventory-invalid) printf 'unknown\n' ;;
      *) printf '0\n' ;;
    esac
    return
  fi
  if [[ "$*" == *'exec -T postgres pg_dump'* ]]; then
    if [[ "$MOCK_MODE" == config-export-dump-failure ]]; then
      return 23
    fi
    printf 'INSERT INTO test_schema.admin_control_config_revisions VALUES (1);\n'
  elif [[ "$*" == *'exec -T postgres psql'*'--single-transaction'* ]]; then
    printf 'config restore %s\n' "$(cat | tr '\n' ' ')" >>"$MOCK_LOG"
  elif [[ "$*" == *'exec -T postgres psql'* ]]; then
    local query
    query="$(cat)"
    if [[ "$query" == *runtime_schema_migrations* ]]; then
      printf 'obsolete migration probe\n' >>"$MOCK_LOG"
      # 旧探针始终观察 infra.env 的目标，看不见另一个 Schema 中的迁移。
      if [[ "$query" == *to_regclass* ]]; then printf 'true\n'; else printf '39:39\n'; fi
    elif [[ "$query" == 'SELECT ((SELECT count(*)'* ]]; then
      # 模拟发布前旧库已有配置、迁移后的新库为空。
      if [[ "$MOCK_MODE" == config-export* ]]; then
        printf '5\n'
      elif [[ "$MOCK_MODE" == config-restore ]]; then
        printf '0\n'
      fi
    elif [[ "$query" == *"format('INSERT INTO %I.app_users"* ]]; then
      printf 'INSERT INTO test_schema.app_users VALUES (1);\n'
    elif [[ "$query" == *"format('UPDATE %I.admin_control_generation"* ]]; then
      printf 'UPDATE test_schema.admin_control_generation SET generation=5;\n'
    elif [[ "$query" == 'SELECT EXISTS('* ]]; then
      if [[ "$MOCK_MODE" == existing-account* ]]; then
        printf 'true\n'
      elif [[ "$MOCK_MODE" == account-lookup-invalid* ]]; then
        printf 'unknown\n'
      else
        printf 'false\n'
      fi
    elif [[ "$query" == *'UPDATE '* ]]; then
      if [[ "$MOCK_MODE" == subshell-failure* ]]; then
        return 41
      fi
      printf 'true\n'
    elif [[ "$query" == 'SELECT user_id'* ]]; then
      printf 'user_demo|tenant_demo\n'
    fi
  elif [[ "$*" == *' ps -q '* ]]; then
    printf 'test-%s-container\n' "${!#}"
  elif [[ "$1" == inspect ]]; then
    if [[ "$*" == *'RestartCount'* ]]; then
      if [[ "$MOCK_MODE" == worker-restarting* ]]; then
        printf 'true|3\n'
      else
        printf 'true|0\n'
      fi
    elif [[ "$*" == *test-scheduler-container* && ( "$MOCK_MODE" == *startup-failure* || "$MOCK_MODE" == fresh-db-new-migration-failure ) ]]; then
      printf 'false\n'
    else
      printf 'true\n'
    fi
  elif [[ "$1" == logs && "$MOCK_MODE" != worker-never-started* ]]; then
    printf 'Agent Worker 开发进程已启动\n'
  fi
}

curl() {
  local url="${!#}" host
  if [[ "$url" =~ ^https?://([^/]+)\.hooxing\.cv/ || "$url" == *://hooxing.cv/* || "$url" == *://hoox.aisay.cc/* ]]; then
    host="${url#*://}"
    host="${host%%/*}"
    case "$url" in
      https://*) [[ " $* " == *" --resolve $host:443:127.0.0.1 "* ]] || return 1 ;;
      http://*) [[ " $* " == *" --resolve $host:80:127.0.0.1 "* ]] || return 1 ;;
    esac
    printf 'ingress %s\n' "$url" >>"$MOCK_LOG"
    if [[ "$MOCK_MODE" == alias-tls-failure && "$host" == www.hooxing.cv ]]; then return 60; fi
  fi
  if [[ "$*" == *'/api/internal/deploy-gate'* ]]; then
    printf 'nginx probe\n' >>"$MOCK_LOG"
    if [[ -f "$FIXTURE_ROOT/nginx-active" && "$MOCK_MODE" != nginx-gate-failure ]]; then
      printf 'Hoox internal route blocked\n404'
    fi
    return 0
  fi
  if [[ "$*" == *'/sign-up/email'* ]]; then
    printf 'curl signup\n' >>"$MOCK_LOG"
  elif [[ "$*" == *'/sign-in/email'* ]]; then
    printf 'curl signin\n' >>"$MOCK_LOG"
  fi
  if [[ "$*" == *'--write-out'* ]]; then
    if [[ "$*" == *'%{redirect_url}'* ]]; then
      case "$url" in
        http://*) printf '301 https://%s' "${url#http://}" ;;
        https://app.hooxing.cv/)
          if [[ "$MOCK_MODE" == alias-root-failure ]]; then
            printf '302 https://hoox.aisay.cc/app'
          else
            printf '200 '
          fi ;;
        https://*.hooxing.cv/app/threads/thread_probe\?mode=root)
          printf '308 https://app.hooxing.cv/threads/thread_probe?mode=root' ;;
        https://*.hooxing.cv/admin/runs\?mode=root)
          printf '308 https://admin.hooxing.cv/runs?mode=root' ;;
        *) printf '200 ' ;;
      esac
    elif [[ "$*" == *'/sign-up/email'* && ( "$MOCK_MODE" == explicit-failure* || "$MOCK_MODE" == cleanup-failure* || "$MOCK_MODE" == existing-account* || "$MOCK_MODE" == candidate-stop-failure ) ]]; then
      printf '500'
    elif [[ "$*" == *'/sign-in/email'* && "$MOCK_MODE" == existing-account-signin-failure* ]]; then
      printf '401'
    elif [[ "$*" == *'/v1/admin/control/overview'* && "$*" != *'--config'* ]]; then
      printf '401'
    else
      printf '200'
    fi
  elif [[ "$*" == *'X-Hoox-Mount:'* ]]; then
    printf '<meta name="hoox-root-mount" content="%s" />' "$([[ "$MOCK_MODE" == root-mount-failure ]] || printf '1')"
  elif [[ "$url" == https://app.hooxing.cv/ || "$url" == https://admin.hooxing.cv/ ]]; then
    printf '<meta name="hoox-root-mount" content="1" />'
  fi
}

python3() {
  cat >/dev/null
  if (( $# > 1 )); then
    printf 'hoox_session_test_placeholder\n'
  else
    printf '{}\n'
  fi
}

sudo() {
  if [[ "${MOCK_SUDO_AUDIT:-}" == "1" ]]; then
    printf 'sudo %s\n' "$*" >>"$FIXTURE_ROOT/sudo.commands"
    mock_sudo "$@" | command tee -a "$FIXTURE_ROOT/sudo.stdout"
  else
    mock_sudo "$@"
  fi
}

mock_sudo() {
  local configuration="$FIXTURE_ROOT/nginx-site"
  local bootstrap="$FIXTURE_ROOT/nginx-bootstrap"
  local token="$FIXTURE_ROOT/nginx-token"
  local https="$FIXTURE_ROOT/nginx-https"
  local source target pid_path pid_dir
  case "$1:$2" in
    test:-f)
      case "$3" in
        */hoox-demo.conf) test -f "$configuration" ;;
        */hoox-demo-bootstrap.conf) test -f "$bootstrap" ;;
        */hoox-demo-admin-token.conf) test -f "$token" ;;
        */hoox-demo-https.conf) test -f "$https" ;;
        /etc/letsencrypt/live/hooxing.cv/fullchain.pem) [[ "$MOCK_MODE" != alias-chain-missing ]] ;;
        /etc/letsencrypt/live/hooxing.cv/privkey.pem) [[ "$MOCK_MODE" != alias-key-missing ]] ;;
        *) return 0 ;;
      esac ;;
    openssl:verify)
      [[ "$MOCK_MODE" != certificate-host-mismatch || "$6" != admin.hooxing.cv ]]
      ;;
    nginx:-t)
      if [[ "${3:-}" == -c ]]; then
        if [[ "$MOCK_MODE" == protected-regular ]]; then
          pid_path="$(sed -n 's/^pid "\([^"]*\)";/\1/p' "$4")"
          pid_dir="${pid_path%/*}"
          [[ -d "$pid_dir" && "$pid_dir" != "$TMPDIR" && ! -e "$pid_path" ]] || return 77
          : >"$pid_path"
          printf 'nginx preflight pid\n' >>"$MOCK_LOG"
        fi
        [[ "$MOCK_MODE" != nginx-preflight-failure ]]
      fi ;;
    cat:*/hoox-demo.conf) command cat "$configuration" ;;
    cat:*/hoox-demo-bootstrap.conf) command cat "$bootstrap" ;;
    cat:*/hoox-demo-admin-token.conf) command cat "$token" ;;
    cat:*/hoox-demo-https.conf) command cat "$https" ;;
    install:-o)
      source="${@: -2:1}"
      target="${@: -1}"
      case "$source" in
        /etc/nginx/conf.d/hoox-demo.conf) source="$configuration" ;;
        /etc/nginx/conf.d/hoox-demo-bootstrap.conf) source="$bootstrap" ;;
        /etc/nginx/hoox-demo-admin-token.conf) source="$token" ;;
        /etc/nginx/hoox-demo-https.conf) source="$https" ;;
      esac
      if [[ "$target" == /etc/nginx/hoox-demo-admin-token.conf ]]; then
        command cp "$source" "$token"
      else
        [[ "$3" == "$(id -u)" && "$5" == "$(id -g)" ]] || return 1
        if [[ "$MOCK_MODE" == protected-regular ]]; then
          [[ -d "${target%/*}" && "${target%/*}" != "$TMPDIR" && ! -e "$target" ]] || return 77
          printf 'nginx backup destination\n' >>"$MOCK_LOG"
        fi
        command install -m "$7" "$source" "$target"
      fi ;;
    install:-m)
      source="${@: -2:1}"
      if [[ "${@: -1}" == /etc/nginx/conf.d/hoox-demo-bootstrap.conf ]]; then
        command cp "$source" "$bootstrap"
      elif [[ "${@: -1}" == /etc/nginx/hoox-demo-https.conf ]]; then
        command cp "$source" "$https"
      else
        if grep -q 'old config' "$source"; then
          printf 'nginx restore\n' >>"$MOCK_LOG"
        else
          printf 'nginx install\n' >>"$MOCK_LOG"
        fi
        command cp "$source" "$configuration"
      fi ;;
    rm:-f)
      case "$3" in
        */hoox-demo.conf) command rm -f "$configuration" ;;
        */hoox-demo-bootstrap.conf) command rm -f "$bootstrap" ;;
        */hoox-demo-admin-token.conf) command rm -f "$token" ;;
        */hoox-demo-https.conf) command rm -f "$https" ;;
      esac ;;
    systemctl:reload)
      printf 'nginx reload\n' >>"$MOCK_LOG"
      if [[ ! -f "$configuration" ]] || grep -q 'old config' "$configuration"; then
        command rm -f "$FIXTURE_ROOT/nginx-active"
      else
        : >"$FIXTURE_ROOT/nginx-active"
      fi ;;
    *) return 0 ;;
  esac
}

pgrep() {
  if [[ "$MOCK_MODE" == nginx-old-worker-hung ]]; then printf '142\n'; else return 1; fi
}
sleep() { return 0; }
find() { return 0; }
ln() { printf 'ln %s\n' "$*" >>"$MOCK_LOG"; command ln "$@"; }
rm() {
  printf 'rm\n' >>"$MOCK_LOG"
  if [[ "$MOCK_MODE" == cleanup-failure* && "$*" == *hoox-demo.* ]]; then
    return 59
  fi
  command rm "$@"
}

if [[ "${MOCK_PREFLIGHT_ONLY:-}" == 1 ]]; then
  source "$DEPLOY_SCRIPT" --preflight-only "$FIXTURE_ROOT/staged"
else
  source "$DEPLOY_SCRIPT"
fi
