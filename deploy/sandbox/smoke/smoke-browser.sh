#!/usr/bin/env bash
# Hoox 文档 + 浏览器版沙箱（hoox-office-browser）agent-browser 冒烟验收脚本。
# 验证：
#   1. 空工作区基线（/workspace 必须完全为空且对运行账号可写）以及 agent-browser CLI 与无界面 Chromium 可用
#   2. 运行期按需创建 /workspace/downloads 与 AGENT_BROWSER_DOWNLOAD_PATH，打开含中文内容的本地页面、执行 snapshot 交互定位、click 点击与文件下载
#   3. 截取页面 PNG 截图并校验分辨率与像素非空白
set -euo pipefail

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/hoox-browser-smoke.XXXXXX")"
SERVER_PID=""
SESSION_NAME="hoox-smoke-$$"
CREATED_DOWNLOAD_DIR=0

cleanup() {
  agent-browser --session "${SESSION_NAME}" close >/dev/null 2>&1 || true
  if [ -n "${SERVER_PID}" ]; then
    kill "${SERVER_PID}" >/dev/null 2>&1 || true
    wait "${SERVER_PID}" 2>/dev/null || true
  fi
  if [ "${CREATED_DOWNLOAD_DIR}" = "1" ]; then
    rm -rf -- /workspace/downloads
  fi
  rm -rf -- "${WORK_DIR}"
}
trap cleanup EXIT

echo "==> [1/4] 检查空工作区基线、agent-browser 与 Chromium 版本"
if [ ! -d /workspace ] || [ ! -w /workspace ]; then
  echo "FAIL: /workspace 不存在或对当前用户不可写" >&2
  ls -ld /workspace >&2 || true
  exit 1
fi
if [ -n "$(ls -A /workspace)" ]; then
  echo "FAIL: /workspace 镜像基线非空，将导致运行期 assertEmptyWorkspaceBaseline() 失败" >&2
  ls -la /workspace >&2
  exit 1
fi
command -v agent-browser
agent-browser --version
chromium --version

mkdir -p /workspace/downloads
CREATED_DOWNLOAD_DIR=1
export AGENT_BROWSER_DOWNLOAD_PATH=/workspace/downloads

echo "==> [2/4] 启动本地中文测试页面"
cat >"${WORK_DIR}/index.html" <<'HTML'
<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <title>Hoox 浏览器沙箱冒烟测试</title>
    <style>
      body {
        font-family: "Noto Sans CJK SC", sans-serif;
        background: #f5f7fb;
        color: #1e2761;
        padding: 40px;
      }
      .card {
        background: #ffffff;
        border: 2px solid #1e2761;
        border-radius: 12px;
        padding: 24px;
        max-width: 640px;
      }
      button {
        margin-top: 16px;
        padding: 10px 20px;
        font-size: 16px;
        background: #1e2761;
        color: #ffffff;
        border: none;
        border-radius: 6px;
      }
      #status {
        margin-top: 16px;
        font-weight: bold;
        color: #0f766e;
      }
    </style>
  </head>
  <body>
    <div class="card">
      <h1>Hoox 沙箱浏览器冒烟测试</h1>
      <p>验证无界面 Chromium、中文字体渲染与 agent-browser 交互截图链路。</p>
      <button id="action-btn" type="button">确认点击</button>
      <p id="status">等待交互</p>
      <table><thead><tr><th>项目</th><th>合计</th></tr></thead><tbody id="sales"></tbody></table>
      <a id="download-link" href="/sample.txt" download="sample.txt">下载样例</a>
    </div>
    <script>
      document.getElementById("action-btn").addEventListener("click", () => {
        document.getElementById("status").textContent = "点击成功：中文渲染正常";
        const row = document.getElementById("sales").insertRow();
        row.insertCell().textContent = "基础设施";
        row.insertCell().textContent = "300";
      });
    </script>
  </body>
</html>
HTML
printf 'HOOX_BROWSER_DOWNLOAD_OK\n' >"${WORK_DIR}/sample.txt"

PORT_FILE="${WORK_DIR}/port"
python3 - "${WORK_DIR}" "${PORT_FILE}" <<'PY' &
import functools, http.server, pathlib, sys

directory = sys.argv[1]
port_file = pathlib.Path(sys.argv[2])
handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=directory)
server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
port_file.write_text(str(server.server_address[1]), encoding="utf-8")
server.serve_forever()
PY
SERVER_PID=$!

for _ in $(seq 1 40); do
  if [ -s "${PORT_FILE}" ]; then
    break
  fi
  sleep 0.1
done

PORT="$(cat "${PORT_FILE}")"
URL="http://127.0.0.1:${PORT}/index.html"
echo "本地测试页面就绪：${URL}"

echo "==> [3/4] 使用 agent-browser 打开页面、获取快照并执行点击"
agent-browser --session "${SESSION_NAME}" open "${URL}"
SNAPSHOT="$(agent-browser --session "${SESSION_NAME}" snapshot -i)"
echo "${SNAPSHOT}"
printf '%s\n' "${SNAPSHOT}" | grep -F "确认点击" >/dev/null

BTN_REF="$(printf '%s\n' "${SNAPSHOT}" | python3 -c '
import re, sys
text = sys.stdin.read()
for line in text.splitlines():
    if "确认点击" in line:
        m = re.search(r"ref=(e\d+)|@(e\d+)", line)
        if m:
            print("@" + (m.group(1) or m.group(2)))
            sys.exit(0)
sys.exit(1)
')"
echo "定位到按钮引用：${BTN_REF}"
agent-browser --session "${SESSION_NAME}" click "${BTN_REF}"

STATUS_TEXT="$(agent-browser --session "${SESSION_NAME}" get text "#status")"
echo "点击后状态文本：${STATUS_TEXT}"
printf '%s\n' "${STATUS_TEXT}" | grep -F "点击成功：中文渲染正常" >/dev/null
test "$(agent-browser --session "${SESSION_NAME}" get text '#sales td:first-child')" = '基础设施'
test "$(agent-browser --session "${SESSION_NAME}" get text '#sales td:last-child')" = '300'

DOWNLOAD_PATH="${AGENT_BROWSER_DOWNLOAD_PATH}/sample.txt"
agent-browser --session "${SESSION_NAME}" download "#download-link" "${DOWNLOAD_PATH}"
grep -Fx "HOOX_BROWSER_DOWNLOAD_OK" "${DOWNLOAD_PATH}" >/dev/null
echo "OK: AGENT_BROWSER_DOWNLOAD_PATH 下载验证通过 (${DOWNLOAD_PATH})"

echo "==> [4/4] 截取页面截图并校验 PNG 图像"
SHOT_PATH="${WORK_DIR}/browser-smoke.png"
agent-browser --session "${SESSION_NAME}" screenshot "${SHOT_PATH}"

python3 - "${SHOT_PATH}" <<'PY'
import pathlib, sys
from PIL import Image, ImageStat

path = pathlib.Path(sys.argv[1])
assert path.is_file() and path.stat().st_size > 4096, f"截图文件异常：{path}"
img = Image.open(path).convert("RGB")
assert img.width >= 800 and img.height >= 500, f"截图尺寸异常：{img.size}"
stddev = max(ImageStat.Stat(img).stddev)
assert stddev > 5.0, f"截图疑似纯色空白：stddev={stddev}"
print(f"OK: 截图验证通过 ({img.width}x{img.height}, {path.stat().st_size} bytes, stddev={stddev:.1f})")
PY

agent-browser --session "${SESSION_NAME}" close
echo "==> hoox-office-browser 冒烟验收通过"
