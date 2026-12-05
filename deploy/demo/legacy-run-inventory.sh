#!/usr/bin/env bash

# Compose 必须指向要审计的 Demo；管理员连接只读，取消另用 API 的受限身份。
legacy_run_inventory() {
  local include_actors="$1" inventory_sql
  inventory_sql="$(dirname "${BASH_SOURCE[0]}")/legacy-run-inventory.sql"
  compose exec -T postgres sh -ec '
    PGCONNECT_TIMEOUT=5 exec psql -XqAt -v ON_ERROR_STOP=1 \
      -v schema="$DATABASE_SCHEMA" -v include_actors="$1" \
      -U "$POSTGRES_USER" -d "$POSTGRES_DB"
  ' sh "$include_actors" <"$inventory_sql" 2>/dev/null
}
