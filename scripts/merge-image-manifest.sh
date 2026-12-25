#!/bin/sh
# 把 <镜像>:<版本>-amd64 与 -arm64 合并为 <镜像>:<版本>，并确认两种架构都在清单里。
# 用法：scripts/merge-image-manifest.sh <镜像> <版本>；调用前须已登录目标仓库。
set -eu

image="$1"
tag="$2"

docker buildx imagetools create --tag "$image:$tag" "$image:$tag-amd64" "$image:$tag-arm64"

raw="$(docker buildx imagetools inspect --raw "$image:$tag")"
# 带来源证明时清单里还有 unknown/unknown 的证明条目，只核对 linux 镜像。
platforms="$(printf '%s' "$raw" |
  jq -r '[.manifests[].platform | select(.os == "linux") | .architecture] | sort | join(",")')"
if [ "$platforms" != "amd64,arm64" ]; then
  echo "清单应包含 amd64 与 arm64，实际：$platforms" >&2
  exit 1
fi
echo "$image:$tag 包含 linux/amd64 与 linux/arm64。"
