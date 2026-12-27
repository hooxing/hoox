#!/usr/bin/env bash
# 用真实 nginx 校验 Demo 入口模板：map 哈希桶放不下过长的普通键等错误，只有加载配置时才会暴露。
# 占位符的替换方式须与 deploy/demo/remote-deploy.sh 的预检一致；镜像版本与服务器一样早于 1.25。
set -euo pipefail

image="nginx:1.24.0-alpine@sha256:77e5d4a6ad906c5d3793764085706577fa705b1dc6f244ea0241c4b5e2155385"
templates="$(cd "$(dirname "${BASH_SOURCE[0]}")/../deploy/demo" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT

primary=hooxing.cv
hosts=("$primary" "www.$primary" "hoox.$primary" "app.$primary" "admin.$primary")
backup=hoox.aisay.cc
printf -v host_map '%s $host; ' "${hosts[@]}" "$backup"
{
  printf 'events {}\nhttp {\n  access_log off;\n'
  sed -e "s/@@DOMAIN@@/$primary/g" -e "s/@@CERT_HOSTS@@/${hosts[*]}/g" \
    -e "s/@@HOST_MAP@@/$host_map/g" -e "s/@@BACKUP_DOMAIN@@/$backup/g" \
    "$templates/nginx.conf.template"
  # 在隔离网络里模拟身份服务和后台，只有原会话到达后台才能拿到 HTTP 工具权限。
  cat <<'NGINX'
server {
  listen 127.0.0.1:3001;
  location = /v1/auth/demo-admin-access {
    if ($http_authorization != "Bearer hoox_session_ci") { return 401; }
    return 204;
  }
  location = /v1/resources/uploads {
    if ($http_authorization != "Bearer hoox_session_ci") { return 401; }
    return 200 uploaded;
  }
}
server {
  listen 127.0.0.1:3003;
  location = /v1/admin/control/access {
    if ($http_authorization != "Bearer hoox_session_ci") { return 403; }
    return 200 '{"data":{"allowed":true,"canManageHttpTools":true}}';
  }
  location = /v1/admin/control/agent-access {
    if ($http_authorization !~ "^Bearer hoox_at_0{43}$") { return 403; }
    if ($http_cookie != "") { return 403; }
    return 200 cli;
  }
  location /v1/admin/control/ {
    if ($http_authorization != "Bearer hoox_session_ci") { return 403; }
    return 200 session;
  }
}
}
NGINX
} >"$work/nginx.conf"
sed -e "s/@@BUCKET@@/agent-runtime-demo/g" -e "s/@@DOMAIN@@/$primary/g" \
  "$templates/nginx-https.conf.template" >"$work/hoox-demo-https.conf"
if grep -Hn '@@' "$work"/*.conf; then
  echo "Demo nginx 模板含未替换的占位符" >&2
  exit 1
fi

for domain in "$primary" "$backup"; do
  mkdir -p "$work/live/$domain"
  openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj "/CN=$domain" \
    -keyout "$work/live/$domain/privkey.pem" -out "$work/live/$domain/fullchain.pem" 2>/dev/null
done

docker run --rm -i --network none \
  -v "$work/nginx.conf:/etc/nginx/nginx.conf:ro" \
  -v "$work/hoox-demo-https.conf:/etc/nginx/hoox-demo-https.conf:ro" \
  -v "$work/live:/etc/letsencrypt/live:ro" \
  "$image" sh -es <<'SH'
nginx -t
nginx
probe() {
  path="$1" token="$2" expected="$3"
  shift 3
  result="$(curl --noproxy '*' --resolve admin.hooxing.cv:443:127.0.0.1 -ksS --max-time 5 \
    -H "Authorization: Bearer $token" -w ':%{http_code}' "$@" "https://admin.hooxing.cv$path")"
  if [ "$result" != "$expected" ]; then
    echo "Demo nginx 转发检查失败：$path" >&2
    exit 1
  fi
}
admin=/v1/admin/control
cli="hoox_at_$(printf '%043d' 0)"
probe "$admin/access" hoox_session_ci '{"data":{"allowed":true,"canManageHttpTools":true}}:200'
probe "$admin/access" "$cli" :401 -o /dev/null
probe "$admin/external-tools/http" "$cli" :401 -o /dev/null
probe "$admin/agent-access" "$cli" cli:200 -b 'ci=1'
probe "$admin/runs/thread_ci/run_ci/trajectory" hoox_session_ci session:200
probe "$admin/evaluation-suites" hoox_session_ci session:200 -d '{}'
probe /api/v1/resources/uploads hoox_session_ci uploaded:200 -d 'fixture'
SH
