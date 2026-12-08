# syntax=docker/dockerfile:1.7
#
# hoox-office-base：Hoox 统一办公文档沙箱基础镜像（无 Provider 绑定、无浏览器）。
#
# 特性：
# - Python 3.12 + Node.js 22 双栈 + 无界面 LibreOffice + Poppler + Pandoc + qpdf + 合规中英文字体。
# - 所有依赖集中在 deploy/sandbox/manifests/，部署者加包只改清单或追加 manifests/extra/*，无需改本文件。
# - 支持 APT_MIRROR / PIP_INDEX_URL / PIP_EXTRA_INDEX_URL / PIP_TRUSTED_HOST / NPM_REGISTRY 私有源构建参数。
# - 构建上下文：deploy/sandbox（例：docker build -f deploy/sandbox/base/Dockerfile -t hoox-office-base:local deploy/sandbox）。

ARG PYTHON_IMAGE=python:3.12-slim-trixie@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016
ARG NODE_IMAGE=node:22-trixie-slim@sha256:f0960f8dc047f358e3fb428f36ccba21732194fa5f0cac849f401e63e62fb9e6

FROM ${NODE_IMAGE} AS node-runtime
FROM ${PYTHON_IMAGE}

ARG APT_MIRROR=""
ARG APT_SECURITY_MIRROR=""
ARG PIP_INDEX_URL=""
ARG PIP_EXTRA_INDEX_URL=""
ARG PIP_TRUSTED_HOST=""
ARG NPM_REGISTRY=""

ENV DEBIAN_FRONTEND=noninteractive \
    LANG=C.UTF-8 \
    LC_ALL=C.UTF-8 \
    PYTHONUTF8=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    SAL_USE_VCLPLUGIN=svp \
    NODE_PATH=/usr/local/lib/node_modules \
    MATPLOTLIBRC=/etc/matplotlib/matplotlibrc

# 从官方 Node.js 22 同代 Debian 镜像复制运行时，避免外部脚本依赖并兼容离线/私有镜像仓库。
COPY --from=node-runtime /usr/local/bin/node /usr/local/bin/node
COPY --from=node-runtime /usr/local/lib/node_modules /usr/local/lib/node_modules

RUN ln -sf ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && ln -sf ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
    && ln -sf /usr/local/lib/node_modules /node_modules

# 1. 系统依赖层（合并主清单与 manifests/extra/apt-packages.txt）
COPY manifests/apt-packages.txt /tmp/hoox-manifests/apt-packages.txt
COPY manifests/extra/apt-packages.txt /tmp/hoox-manifests/extra-apt-packages.txt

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
      /tmp/hoox-manifests/apt-packages.txt \
      /tmp/hoox-manifests/extra-apt-packages.txt | sort -u)"; \
    apt-get -o Acquire::Retries=5 update; \
    # shellcheck disable=SC2086
    apt-get -o Acquire::Retries=5 install -y --no-install-recommends ${packages}; \
    sed -i -E 's/^# *(zh_CN\.UTF-8 UTF-8)/\1/' /etc/locale.gen; \
    locale-gen; \
    rm -rf /var/lib/apt/lists/* /tmp/hoox-manifests

# 2. 中英文字体别名与 Matplotlib 中文配置
COPY config/fonts-local.conf /etc/fonts/local.conf
COPY config/matplotlibrc /etc/matplotlib/matplotlibrc

RUN fc-cache -fv

# 3. Python 依赖层（合并主清单与 manifests/extra/requirements.txt，支持私有 PyPI 参数）
COPY manifests/requirements.txt /tmp/hoox-manifests/requirements.txt
COPY manifests/extra/requirements.txt /tmp/hoox-manifests/extra-requirements.txt

RUN set -eux; \
    if [ -n "${PIP_INDEX_URL}" ]; then export PIP_INDEX_URL="${PIP_INDEX_URL}"; fi; \
    if [ -n "${PIP_EXTRA_INDEX_URL}" ]; then export PIP_EXTRA_INDEX_URL="${PIP_EXTRA_INDEX_URL}"; fi; \
    if [ -n "${PIP_TRUSTED_HOST}" ]; then export PIP_TRUSTED_HOST="${PIP_TRUSTED_HOST}"; fi; \
    pip install --no-cache-dir -r /tmp/hoox-manifests/requirements.txt; \
    if sed -e 's/[[:space:]]*#.*$//' -e '/^[[:space:]]*$/d' \
        /tmp/hoox-manifests/extra-requirements.txt | grep -q .; then \
      pip install --no-cache-dir -r /tmp/hoox-manifests/extra-requirements.txt; \
    fi; \
    rm -rf /tmp/hoox-manifests

# 4. Node.js 全局依赖层（合并主清单与 manifests/extra/npm-packages.txt，支持私有 npm 源）
COPY manifests/npm-packages.txt /tmp/hoox-manifests/npm-packages.txt
COPY manifests/extra/npm-packages.txt /tmp/hoox-manifests/extra-npm-packages.txt

RUN set -eux; \
    packages="$(sed -e 's/[[:space:]]*#.*$//' -e '/^[[:space:]]*$/d' \
      /tmp/hoox-manifests/npm-packages.txt \
      /tmp/hoox-manifests/extra-npm-packages.txt)"; \
    if [ -n "${packages}" ]; then \
      registry_arg=""; \
      if [ -n "${NPM_REGISTRY}" ]; then registry_arg="--registry=${NPM_REGISTRY}"; fi; \
      # 不传 --omit=optional，确保 sharp 等原生平台二进制通过 optionalDependencies 正常安装。
      # shellcheck disable=SC2086
      npm install --global --omit=dev --no-audit --no-fund ${registry_arg} ${packages}; \
      npm cache clean --force; \
    fi; \
    rm -rf /tmp/hoox-manifests

# 5. 创建标准沙箱非 root 运行账号（uid=1000，与 CubeSandbox / E2B envd 约定一致）并预热 LibreOffice
# /workspace 必须保持完全为空，避免新沙箱触发运行期 assertEmptyWorkspaceBaseline() 校验失败；
# /workspace/output、/workspace/browser、/workspace/downloads 等目录由运行期按需创建。
RUN set -eux; \
    if ! id -u user >/dev/null 2>&1; then \
      useradd --create-home --uid 1000 --shell /bin/bash user; \
    fi; \
    echo 'user ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/user; \
    chmod 0440 /etc/sudoers.d/user; \
    mkdir -p /workspace /resources /var/log; \
    chown user:user /workspace; \
    chmod 0775 /workspace; \
    su -s /bin/bash user -c 'soffice --headless --nologo --nodefault --norestore --version'

# 构建期最小健康自检：确认核心命令、模块、中文 fontconfig 与无 AGPL 组件。
RUN set -eux; \
    command -v python3; \
    command -v node; \
    command -v soffice; \
    command -v pdftoppm; \
    command -v pdftotext; \
    command -v pandoc; \
    command -v qpdf; \
    command -v markitdown; \
    ! command -v gs; \
    test -d /workspace && test -z "$(ls -A /workspace)"; \
    fc-match "Microsoft YaHei" | grep -qi "Noto Sans CJK"; \
    fc-match "SimSun" | grep -qi "Noto Serif CJK"; \
    node -e "for (const name of ['docx','pptxgenjs','react','react-dom','react-icons','sharp']) require(name)"; \
    python3 -c "import importlib.util, docx, openpyxl, pptx, pypdf, pdfplumber, reportlab, weasyprint, markitdown, defusedxml, lxml, PIL, pypdfium2, pdf2image, pandas, numpy, matplotlib; assert importlib.util.find_spec('fitz') is None"

WORKDIR /workspace

LABEL org.opencontainers.image.title="hoox-office-base" \
      org.opencontainers.image.description="Hoox unified document-processing sandbox base image (Python + Node + LibreOffice + CJK fonts)" \
      org.opencontainers.image.licenses="Apache-2.0"
