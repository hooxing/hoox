#!/usr/bin/env bash
# Hoox 统一沙箱镜像构建脚本：串联 base -> browser -> provider（cube / tencent-ags / e2b / aliyun）。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

VARIANT="base"
PROVIDER="none"
TAG_PREFIX="hoox-office"
TAG_SUFFIX="local"
PLATFORM=""
APT_MIRROR="${APT_MIRROR:-}"
APT_SECURITY_MIRROR="${APT_SECURITY_MIRROR:-}"
PIP_INDEX_URL="${PIP_INDEX_URL:-}"
PIP_EXTRA_INDEX_URL="${PIP_EXTRA_INDEX_URL:-}"
PIP_TRUSTED_HOST="${PIP_TRUSTED_HOST:-}"
NPM_REGISTRY="${NPM_REGISTRY:-}"
PYTHON_IMAGE="${PYTHON_IMAGE:-}"
NODE_IMAGE="${NODE_IMAGE:-}"
ENVD_IMAGE="${ENVD_IMAGE:-}"

usage() {
  cat <<'EOF'
用法：deploy/sandbox/build.sh [选项]

选项：
  --variant <base|browser>             构建文档版（base）或文档+浏览器版（browser），默认 base
  --provider <none|cube|tencent-ags|e2b|aliyun>
                                       叠加对应云沙箱适配层，默认 none（仅产出统一基镜像；aliyun 仅支持 --variant browser）
  --tag-prefix <name>                  镜像名前缀，默认 hoox-office
  --tag <tag>                          镜像标签，默认 local
  --platform <os/arch>                 透传给 docker build --platform（如 linux/amd64）
  --apt-mirror <url>                   自定义 Debian apt 镜像源（如 https://mirrors.tuna.tsinghua.edu.cn/debian）
  --apt-security-mirror <url>          自定义 Debian security 源（默认由 --apt-mirror 自动推导）
  --pip-index-url <url>                私有/国内 PyPI 源（PIP_INDEX_URL）
  --pip-extra-index-url <url>          额外私有 PyPI 源（PIP_EXTRA_INDEX_URL）
  --pip-trusted-host <host>            私有 PyPI 信任主机名（PIP_TRUSTED_HOST）
  --npm-registry <url>                 私有/国内 npm 源（NPM_REGISTRY）
  -h, --help                           显示本帮助

示例：
  # 1) 构建文档版 + CubeSandbox 适配层
  deploy/sandbox/build.sh --variant base --provider cube --tag v1

  # 2) 使用国内镜像源构建文档 + 浏览器版 + 腾讯云 AGS 适配层
  deploy/sandbox/build.sh --variant browser --provider tencent-ags \
    --apt-mirror https://mirrors.tuna.tsinghua.edu.cn/debian \
    --pip-index-url https://pypi.tuna.tsinghua.edu.cn/simple \
    --npm-registry https://registry.npmmirror.com \
    --tag v1
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --variant) VARIANT="$2"; shift 2 ;;
    --provider) PROVIDER="$2"; shift 2 ;;
    --tag-prefix) TAG_PREFIX="$2"; shift 2 ;;
    --tag) TAG_SUFFIX="$2"; shift 2 ;;
    --platform) PLATFORM="$2"; shift 2 ;;
    --apt-mirror) APT_MIRROR="$2"; shift 2 ;;
    --apt-security-mirror) APT_SECURITY_MIRROR="$2"; shift 2 ;;
    --pip-index-url) PIP_INDEX_URL="$2"; shift 2 ;;
    --pip-extra-index-url) PIP_EXTRA_INDEX_URL="$2"; shift 2 ;;
    --pip-trusted-host) PIP_TRUSTED_HOST="$2"; shift 2 ;;
    --npm-registry) NPM_REGISTRY="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "未知选项：$1" >&2; usage >&2; exit 2 ;;
  esac
done

case "${VARIANT}" in
  base|browser) ;;
  *) echo "--variant 仅支持 base 或 browser，当前为：${VARIANT}" >&2; exit 2 ;;
esac

case "${PROVIDER}" in
  none|cube|tencent-ags|e2b|aliyun) ;;
  *) echo "--provider 仅支持 none、cube、tencent-ags、e2b 或 aliyun，当前为：${PROVIDER}" >&2; exit 2 ;;
esac

if [ "${PROVIDER}" = "aliyun" ] && [ "${VARIANT}" != "browser" ]; then
  echo "--provider aliyun 仅支持 --variant browser（已含办公与浏览器能力），当前为：--variant ${VARIANT}" >&2
  exit 2
fi

platform_args=()
if [ -n "${PLATFORM}" ]; then
  platform_args=(--platform "${PLATFORM}")
fi

base_tag="${TAG_PREFIX}-base:${TAG_SUFFIX}"
base_args=()
[ -n "${PYTHON_IMAGE}" ] && base_args+=(--build-arg "PYTHON_IMAGE=${PYTHON_IMAGE}")
[ -n "${NODE_IMAGE}" ] && base_args+=(--build-arg "NODE_IMAGE=${NODE_IMAGE}")
[ -n "${APT_MIRROR}" ] && base_args+=(--build-arg "APT_MIRROR=${APT_MIRROR}")
[ -n "${APT_SECURITY_MIRROR}" ] && base_args+=(--build-arg "APT_SECURITY_MIRROR=${APT_SECURITY_MIRROR}")
[ -n "${PIP_INDEX_URL}" ] && base_args+=(--build-arg "PIP_INDEX_URL=${PIP_INDEX_URL}")
[ -n "${PIP_EXTRA_INDEX_URL}" ] && base_args+=(--build-arg "PIP_EXTRA_INDEX_URL=${PIP_EXTRA_INDEX_URL}")
[ -n "${PIP_TRUSTED_HOST}" ] && base_args+=(--build-arg "PIP_TRUSTED_HOST=${PIP_TRUSTED_HOST}")
[ -n "${NPM_REGISTRY}" ] && base_args+=(--build-arg "NPM_REGISTRY=${NPM_REGISTRY}")

echo "==> [1] 构建基础文档镜像：${base_tag}"
docker build "${platform_args[@]}" "${base_args[@]}" \
  -f "${SCRIPT_DIR}/base/Dockerfile" \
  -t "${base_tag}" \
  "${SCRIPT_DIR}"

target_image="${base_tag}"

if [ "${VARIANT}" = "browser" ]; then
  browser_tag="${TAG_PREFIX}-browser:${TAG_SUFFIX}"
  browser_args=(--build-arg "BASE_IMAGE=${base_tag}")
  [ -n "${APT_MIRROR}" ] && browser_args+=(--build-arg "APT_MIRROR=${APT_MIRROR}")
  [ -n "${APT_SECURITY_MIRROR}" ] && browser_args+=(--build-arg "APT_SECURITY_MIRROR=${APT_SECURITY_MIRROR}")
  [ -n "${NPM_REGISTRY}" ] && browser_args+=(--build-arg "NPM_REGISTRY=${NPM_REGISTRY}")

  echo "==> [2] 构建文档 + 浏览器镜像：${browser_tag}（运行时需配置 ≥ 2 GiB 内存）"
  docker build "${platform_args[@]}" "${browser_args[@]}" \
    -f "${SCRIPT_DIR}/browser/Dockerfile" \
    -t "${browser_tag}" \
    "${SCRIPT_DIR}"
  target_image="${browser_tag}"
fi

if [ "${PROVIDER}" != "none" ]; then
  provider_tag="${TAG_PREFIX}-${VARIANT}-${PROVIDER}:${TAG_SUFFIX}"
  provider_args=(--build-arg "BASE_IMAGE=${target_image}")
  [ -n "${ENVD_IMAGE}" ] && provider_args+=(--build-arg "ENVD_IMAGE=${ENVD_IMAGE}")
  if [ "${PROVIDER}" = "aliyun" ]; then
    [ -n "${APT_MIRROR}" ] && provider_args+=(--build-arg "APT_MIRROR=${APT_MIRROR}")
    [ -n "${APT_SECURITY_MIRROR}" ] && provider_args+=(--build-arg "APT_SECURITY_MIRROR=${APT_SECURITY_MIRROR}")
  fi

  echo "==> [3] 叠加 ${PROVIDER} 适配层：${provider_tag}"
  docker build "${platform_args[@]}" "${provider_args[@]}" \
    -f "${SCRIPT_DIR}/providers/${PROVIDER}/Dockerfile" \
    -t "${provider_tag}" \
    "${SCRIPT_DIR}"
  target_image="${provider_tag}"
fi

echo "==> 构建完成：${target_image}"
