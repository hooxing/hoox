# syntax=docker/dockerfile:1.7
#
# hoox-office-browser：Hoox 文档 + 浏览器沙箱镜像（基于 hoox-office-base 叠加 Chromium + agent-browser）。
#
# 内存要求：运行时沙箱必须配置 ≥ 2 GiB 内存（推荐 2 vCPU / 2–4 GiB RAM）；低于 2 GiB 时 Chromium 容易触发 OOM。
# 构建上下文：deploy/sandbox
# 示例：docker build -f deploy/sandbox/browser/Dockerfile --build-arg BASE_IMAGE=hoox-office-base:local -t hoox-office-browser:local deploy/sandbox

ARG BASE_IMAGE=hoox-office-base:local
FROM ${BASE_IMAGE}

ARG APT_MIRROR=""
ARG APT_SECURITY_MIRROR=""
ARG NPM_REGISTRY=""

USER root

# 1. 安装无界面 Chromium 及所需系统运行库
COPY manifests/browser-apt-packages.txt /tmp/hoox-manifests/browser-apt-packages.txt

RUN set -eux; \
    if [ -n "${APT_MIRROR}" ] && [ -f /etc/apt/sources.list.d/debian.sources ]; then \
      mirror="${APT_MIRROR%/}"; \
      sed -i -E "s|^URIs: https?://deb\\.debian\\.org/debian$|URIs: ${mirror}|g" \
        /etc/apt/sources.list.d/debian.sources; \
      if [ -n "${APT_SECURITY_MIRROR}" ]; then \
        sec_mirror="${APT_SECURITY_MIRROR%/}"; \
      else \
        sec_mirror="${mirror}-security"; \
      fi; \
      sed -i -E "s|^URIs: https?://deb\\.debian\\.org/debian-security$|URIs: ${sec_mirror}|g" \
        /etc/apt/sources.list.d/debian.sources; \
    fi; \
    packages="$(sed -e 's/[[:space:]]*#.*$//' -e '/^[[:space:]]*$/d' \
      /tmp/hoox-manifests/browser-apt-packages.txt | sort -u)"; \
    apt-get -o Acquire::Retries=5 update; \
    # shellcheck disable=SC2086
    apt-get -o Acquire::Retries=5 install -y --no-install-recommends ${packages}; \
    rm -rf /var/lib/apt/lists/* /tmp/hoox-manifests

# 2. 安装 vercel-labs/agent-browser（Apache-2.0，不传 --omit=optional 以保留原生 Rust CLI）
COPY manifests/browser-npm-packages.txt /tmp/hoox-manifests/browser-npm-packages.txt

RUN set -eux; \
    packages="$(sed -e 's/[[:space:]]*#.*$//' -e '/^[[:space:]]*$/d' \
      /tmp/hoox-manifests/browser-npm-packages.txt)"; \
    registry_arg=""; \
    if [ -n "${NPM_REGISTRY}" ]; then registry_arg="--registry=${NPM_REGISTRY}"; fi; \
    # shellcheck disable=SC2086
    npm install --global --omit=dev --no-audit --no-fund ${registry_arg} ${packages}; \
    npm cache clean --force; \
    rm -rf /tmp/hoox-manifests

# 使用系统 Chromium（root 与 uid=1000 的 user 账号均可直接访问），并为受限沙箱容器预置无沙箱与 /dev/shm 兼容参数。
ENV AGENT_BROWSER_EXECUTABLE_PATH=/usr/bin/chromium \
    AGENT_BROWSER_ARGS="--no-sandbox,--disable-dev-shm-usage"

# 同步写入 /etc/environment 与 /etc/profile.d，兼容未继承 OCI ENV 的 envd / 登录 shell。
RUN set -eux; \
    printf 'AGENT_BROWSER_EXECUTABLE_PATH=/usr/bin/chromium\nAGENT_BROWSER_ARGS=--no-sandbox,--disable-dev-shm-usage\n' >> /etc/environment; \
    printf 'export AGENT_BROWSER_EXECUTABLE_PATH="${AGENT_BROWSER_EXECUTABLE_PATH:-/usr/bin/chromium}"\nexport AGENT_BROWSER_ARGS="${AGENT_BROWSER_ARGS:---no-sandbox,--disable-dev-shm-usage}"\n' > /etc/profile.d/hoox-agent-browser.sh; \
    chmod 0644 /etc/profile.d/hoox-agent-browser.sh; \
    command -v chromium; \
    command -v agent-browser; \
    agent-browser --version; \
    su -s /bin/bash user -c 'agent-browser --version'; \
    test -d /workspace && test -z "$(ls -A /workspace)"

USER user
WORKDIR /workspace

LABEL org.opencontainers.image.title="hoox-office-browser" \
      org.opencontainers.image.description="Hoox document + headless Chromium + agent-browser sandbox image (requires >= 2 GiB RAM)" \
      org.opencontainers.image.licenses="Apache-2.0"
