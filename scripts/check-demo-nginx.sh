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
  printf '}\n'
} >"$work/nginx.conf"
sed -e "s/@@BUCKET@@/agent-runtime-demo/g" -e "s/@@DOMAIN@@/$primary/g" \
  "$templates/nginx-https.conf.template" >"$work/hoox-demo-https.conf"
printf 'proxy_set_header Authorization "Bearer ci-placeholder";\n' >"$work/hoox-demo-admin-token.conf"
if grep -Hn '@@' "$work"/*.conf; then
  echo "Demo nginx 模板含未替换的占位符" >&2
  exit 1
fi

for domain in "$primary" "$backup"; do
  mkdir -p "$work/live/$domain"
  openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj "/CN=$domain" \
    -keyout "$work/live/$domain/privkey.pem" -out "$work/live/$domain/fullchain.pem" 2>/dev/null
done

docker run --rm --network none \
  -v "$work/nginx.conf:/etc/nginx/nginx.conf:ro" \
  -v "$work/hoox-demo-https.conf:/etc/nginx/hoox-demo-https.conf:ro" \
  -v "$work/hoox-demo-admin-token.conf:/etc/nginx/hoox-demo-admin-token.conf:ro" \
  -v "$work/live:/etc/letsencrypt/live:ro" \
  "$image" nginx -t
