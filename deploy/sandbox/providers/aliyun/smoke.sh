#!/usr/bin/env bash
# 阿里云 Agent Sandbox（极速版）MicroVM 镜像断网冒烟检查。
# 验证平台默认非 root 用户、免密 sudo、系统组件、无预置主机密钥与 machine-id、空可写 /workspace 与核心运行时。
set -euo pipefail

test "$(id -un)" = user
test "$(id -u)" = 1000
test "$PWD" = /home/user
test "$HOME" = /home/user
test "$(getent passwd user | cut -d: -f6-)" = /home/user:/bin/bash
test "$(sudo -n id -u)" = 0

for file in /etc/passwd /etc/group; do
  test -f "$file"
  test ! -L "$file"
  sudo -n test -w "$file"
  test ! -w "$file"
done

test "$(stat -c %U:%G /workspace)" = user:user
test -w /workspace
test -z "$(ls -A /workspace)"

test -x /bin/bash
test -x /sbin/init
test "$(readlink -f /sbin/init)" = /usr/lib/systemd/systemd

for package in systemd systemd-sysv openssh-server sudo chrony fuse3 iptables; do
  test "$(dpkg-query -W -f='${Status}' "$package")" = 'install ok installed'
  test -f "/usr/share/doc/$package/copyright"
  dpkg-query -W "$package"
done

test -f /etc/machine-id
test ! -s /etc/machine-id
if [ -e /var/lib/dbus/machine-id ] && [ ! -L /var/lib/dbus/machine-id ]; then
  echo "FAIL: 镜像中不得残留独立的 /var/lib/dbus/machine-id" >&2
  exit 1
fi
if compgen -G '/etc/ssh/ssh_host_*' >/dev/null; then
  echo "FAIL: 镜像中不得分发 SSH 主机密钥" >&2
  exit 1
fi
test -f /etc/systemd/system/ssh.service.d/host-keys.conf
grep -Fx 'ExecCondition=/usr/bin/ssh-keygen -A' /etc/systemd/system/ssh.service.d/host-keys.conf >/dev/null

sudo -n ssh-keygen -A
sudo -n mkdir -p /run/sshd
sudo -n /usr/sbin/sshd -t

test "$AGENT_BROWSER_EXECUTABLE_PATH" = /usr/bin/chromium
test "$AGENT_BROWSER_ARGS" = '--no-sandbox,--disable-dev-shm-usage'
! command -v gs >/dev/null 2>&1

python3 --version
node --version
soffice --version
chromium --version
agent-browser --version
