# syntax=docker/dockerfile:1.7
#
# 阿里云 Agent Sandbox（极速版）MicroVM 适配层：基于 hoox-office-browser（已含办公与浏览器能力）
# 追加阿里云 MicroVM 二代要求的系统组件（systemd、openssh-server、sudo、chrony、fuse3、iptables）。
# 仅提供浏览器版一个镜像，不在镜像中分发构建期生成的 SSH 主机密钥与 /etc/machine-id。
#
# 示例：
#   deploy/sandbox/build.sh --variant browser --provider aliyun --platform linux/amd64 --tag local
#   docker build --platform linux/amd64 -f deploy/sandbox/providers/aliyun/Dockerfile \
#     --build-arg BASE_IMAGE=hoox-office-browser:local \
#     -t hoox-office-browser-aliyun:local deploy/sandbox

ARG BASE_IMAGE=hoox-office-browser:local
FROM ${BASE_IMAGE}

ARG APT_MIRROR=""
ARG APT_SECURITY_MIRROR=""

USER root
WORKDIR /home/user

# 不在镜像中分发构建时生成的主机密钥和机器标识；sshd 校验配置之前再补齐密钥。
RUN set -eux; \
    command -v chromium; \
    command -v agent-browser; \
    if [ -n "${APT_MIRROR}" ] && [ -f /etc/apt/sources.list.d/debian.sources ]; then \
      mirror="${APT_MIRROR%/}"; \
      sed -i -E "s|^URIs: https?://deb\\.debian\\.org/debian$|URIs: ${mirror}|g" \
        /etc/apt/sources.list.d/debian.sources; \
      sec_mirror="${APT_SECURITY_MIRROR:+${APT_SECURITY_MIRROR%/}}"; \
      sec_mirror="${sec_mirror:-${mirror}-security}"; \
      sed -i -E "s|^URIs: https?://deb\\.debian\\.org/debian-security$|URIs: ${sec_mirror}|g" \
        /etc/apt/sources.list.d/debian.sources; \
    fi; \
    apt-get -o Acquire::Retries=5 update; \
    apt-get -o Acquire::Retries=5 install -y --no-install-recommends \
      systemd systemd-sysv openssh-server sudo chrony fuse3 iptables; \
    rm -rf /var/lib/apt/lists/*; \
    rm -f /etc/ssh/ssh_host_*; \
    truncate -s 0 /etc/machine-id; \
    if [ -e /var/lib/dbus/machine-id ] && [ ! -L /var/lib/dbus/machine-id ]; then \
      rm -f /var/lib/dbus/machine-id; \
    fi; \
    mkdir -p /etc/systemd/system/ssh.service.d; \
    printf '%s\n' '[Service]' 'ExecCondition=/usr/bin/ssh-keygen -A' \
      > /etc/systemd/system/ssh.service.d/host-keys.conf; \
    ! command -v gs; \
    test -d /workspace && test -z "$(ls -A /workspace)"

CMD ["/sbin/init"]

LABEL org.opencontainers.image.title="hoox-office-browser-aliyun" \
      org.opencontainers.image.description="Hoox document + headless Chromium + agent-browser sandbox image for Alibaba Cloud Agent Sandbox MicroVM (requires >= 2 GiB RAM)" \
      org.opencontainers.image.licenses="Apache-2.0"
