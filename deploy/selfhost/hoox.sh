#!/bin/sh
# 自托管的备份、恢复、升级与查看安装令牌。启动直接用 docker compose。
set -eu

here=$(cd "$(dirname "$0")" && pwd)
backups=${HOOX_BACKUP_DIR:-$here/backups}
apps="api admin-control worker scheduler web admin-web"

compose() {
  docker compose -f "$here/docker-compose.yml" ${HOOX_COMPOSE_OVERRIDE:+-f "$HOOX_COMPOSE_OVERRIDE"} "$@"
}

backup() {
  stamp=$(date -u +%Y%m%dT%H%M%SZ)
  target="$backups/$stamp"
  mkdir -p "$target"
  chmod 700 "$backups" "$target"
  compose up -d --wait postgres
  # 停止写入方，数据库与文件才是同一时刻的。出错时用 start 拉起原有容器，不换版本。
  trap 'compose start seaweedfs $apps' EXIT
  compose stop $apps seaweedfs
  compose run --rm --no-deps -T -e HOST_OWNER="$(id -u):$(id -g)" -v "$target:/backup" tools '
    . /run/hoox/infra.env
    PGPASSWORD="$POSTGRES_PASSWORD" pg_dump -h postgres -U "$POSTGRES_USER" -Fc -f /backup/database.dump "$POSTGRES_DB"
    tar -C /data -czf /backup/files.tar.gz .
    cp /run/hoox-master/master.json /backup/secrets.json
    chmod 600 /backup/*
    chown "$HOST_OWNER" /backup/*
  '
  # 等服务恢复可用再报告完成；--no-recreate 沿用原有容器，不在备份时换版本。
  compose up -d --wait --no-recreate
  trap - EXIT
  echo "备份完成：$target（含全部密钥，按秘密保管）"
}

restore() {
  source_dir=$(cd "${1:?用法：hoox.sh restore <备份目录> [--yes]}" && pwd)
  for file in database.dump files.tar.gz secrets.json; do
    [ -f "$source_dir/$file" ] || { echo "备份目录缺少 $file" >&2; exit 1; }
  done
  if [ "${2:-}" != "--yes" ]; then
    printf '恢复会删除当前全部数据并用备份覆盖。输入 yes 继续：'
    read -r answer
    [ "$answer" = "yes" ] || { echo "已取消"; exit 1; }
  fi
  # 删除现有数据前把备份完整读一遍。--list 只读目录，截断的转储要靠全量读取发现。
  compose run --rm --no-deps -T -v "$source_dir:/backup:ro" tools '
    pg_restore --list /backup/database.dump >/dev/null
    pg_restore -f /dev/null /backup/database.dump
    tar -tzf /backup/files.tar.gz >/dev/null
  ' || { echo "备份损坏或不完整，现有数据未改动" >&2; exit 1; }
  compose run --rm --no-deps -T init node deploy/selfhost/init.mjs check-secrets \
    < "$source_dir/secrets.json" || { echo "备份的密钥文件无效，现有数据未改动" >&2; exit 1; }
  compose down --volumes --remove-orphans
  # 先由应用镜像建出属主正确的卷，再写回备份中的密钥与文件。
  compose run --rm --no-deps -T init
  compose run --rm --no-deps -T -v "$source_dir:/backup:ro" tools '
    cp /backup/secrets.json /run/hoox-master/master.json
    chown 1000:1000 /run/hoox-master/master.json
    chmod 600 /run/hoox-master/master.json
    tar -C /data -xzf /backup/files.tar.gz
  '
  compose up -d --wait postgres
  compose run --rm --no-deps -T db-prepare
  compose run --rm --no-deps -T -v "$source_dir:/backup:ro" tools '
    . /run/hoox/infra.env
    PGPASSWORD="$POSTGRES_PASSWORD" pg_restore -h postgres -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
      --clean --if-exists --exit-on-error /backup/database.dump
  '
  compose up -d --wait
  echo "恢复完成"
}

case "${1:-}" in
  backup) backup ;;
  restore) shift; restore "$@" ;;
  upgrade)
    # 先备好新镜像，失败时现网不动；迁移只向前，换版本前必须留备份。
    # 与 Compose 一致：环境变量优先于 .env。设为拉取时说明 HOOX_IMAGE 指向已发布镜像。
    policy=${HOOX_PULL_POLICY:-$(sed -n 's/^HOOX_PULL_POLICY=//p' "$here/.env" 2>/dev/null | tail -n 1)}
    if [ "${policy:-never}" = never ]; then compose build; else compose pull init; fi
    backup
    compose up -d --wait
    ;;
  setup-token) compose run --rm --no-deps -T init node deploy/selfhost/init.mjs setup-token ;;
  *)
    echo "用法：hoox.sh backup | restore <备份目录> | upgrade | setup-token" >&2
    exit 2
    ;;
esac
