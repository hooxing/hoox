#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TRACE="$(mktemp)"
trap 'rm -f -- "${TRACE}"' EXIT

case "${1:-}" in
  office) SMOKE=smoke-office.sh ;;
  browser) SMOKE=smoke-browser.sh ;;
  *) echo "用法：bash run-traced-smoke.sh office|browser" >&2; exit 2 ;;
esac

# 冒烟只处理合成数据。执行轨迹留在临时文件，失败日志也不输出完整命令。
PS4='+ ' BASH_XTRACEFD=9 bash -x "${SCRIPT_DIR}/${SMOKE}" 9>"${TRACE}"
python3 "${SCRIPT_DIR}/check-install-trace.py" --bash-trace "${TRACE}"
