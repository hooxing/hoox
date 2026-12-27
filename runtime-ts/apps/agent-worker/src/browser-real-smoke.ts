import {
  type Context,
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  InMemoryCredentialStore,
} from "@earendil-works/pi-ai";
import {
  bindTrustedPiModelContextCapability,
  createSafePiSession,
  DEFAULT_AGENT_OPERATOR_INSTRUCTIONS,
  type PiSessionController,
} from "@hoox/pi-adapter";
import {
  AliyunSandboxGateway,
  CubeSandboxGateway,
  E2BSandboxGateway,
  type SandboxGateway,
  type SandboxHandle,
  TencentAgsSandboxGateway,
} from "@hoox/sandbox";
import {
  aliyunSmokeConfigFromEnv,
  cubeSmokeConfigFromEnv,
  e2bConfigFromEnv,
  tencentAgsSmokeConfigFromEnv,
} from "@hoox/sandbox/smoke-env";
import {
  digestRunSkillSnapshot,
  effectiveSkillSnapshotDigest,
  mergeAvailableSkillsWithBuiltins,
  renderBuiltinSkillInstruction,
  resolveBuiltinSkillInvocation,
  resolveBuiltinSkillsForAgent,
  type RunSkillSnapshot,
} from "@hoox/skill";

import { browserSmokeResultMatches } from "./browser-smoke-result.js";

const useAliyun = process.argv.includes("--aliyun");
const useE2B = process.argv.includes("--e2b");
const useTencentAgs = process.argv.includes("--tencent-ags");
const allowDefaultTemplate = process.argv.includes("--allow-default-template");
if (!useAliyun && !useE2B && !useTencentAgs && process.env.REAL_PI_BROWSER_SMOKE !== "1") {
  throw new Error(
    "真实浏览器端到端冒烟默认关闭；请传入 --e2b / --tencent-ags / --aliyun 或设置 REAL_PI_BROWSER_SMOKE=1",
  );
}

const providerName = useAliyun
  ? "Alibaba Cloud Agent Sandbox"
  : useTencentAgs
    ? "Tencent AGS"
    : useE2B
      ? "E2B"
      : "CubeSandbox";
let gateway: SandboxGateway;
let templateId: string;

if (useAliyun) {
  const config = aliyunSmokeConfigFromEnv(process.env);
  const chosen = config.browserTemplateId ?? (allowDefaultTemplate ? config.templateId : undefined);
  assert(
    chosen !== undefined,
    "缺少 ALIYUN_SANDBOX_BROWSER_TEMPLATE_ID（如需验证默认模板请加 --allow-default-template）",
  );
  gateway = new AliyunSandboxGateway({ ...config, defaultOperationTimeoutMs: 90_000 });
  templateId = chosen;
} else if (useTencentAgs) {
  const config = tencentAgsSmokeConfigFromEnv(process.env);
  const chosen = config.browserTemplateId ?? (allowDefaultTemplate ? config.templateId : undefined);
  assert(
    chosen !== undefined,
    "缺少 TENCENT_AGS_BROWSER_TEMPLATE_ID（如需验证默认模板请加 --allow-default-template）",
  );
  gateway = new TencentAgsSandboxGateway({ ...config, defaultOperationTimeoutMs: 90_000 });
  templateId = chosen;
} else if (useE2B) {
  const config = e2bConfigFromEnv(process.env);
  const chosen = config.browserTemplateId ?? (allowDefaultTemplate ? config.templateId : undefined);
  assert(
    chosen !== undefined,
    "缺少 E2B_BROWSER_TEMPLATE_ID（如需验证默认模板请加 --allow-default-template）",
  );
  gateway = new E2BSandboxGateway({ ...config, defaultOperationTimeoutMs: 90_000 });
  templateId = chosen;
} else {
  const config = cubeSmokeConfigFromEnv(process.env);
  const chosen = config.browserTemplateId ?? (allowDefaultTemplate ? config.templateId : undefined);
  assert(
    chosen !== undefined,
    "缺少 CUBESANDBOX_BROWSER_TEMPLATE_ID（如需验证默认模板请加 --allow-default-template）",
  );
  gateway = new CubeSandboxGateway({ ...config, defaultOperationTimeoutMs: 90_000 });
  templateId = chosen;
}

let sandbox: SandboxHandle | undefined;
let controller: PiSessionController | undefined;

const browserMemoryAndBinaryCheck = `python3 -c '
import os, re, shutil
def read_limit():
    cgroup_val = None
    for path in ("/sys/fs/cgroup/memory.max", "/sys/fs/cgroup/memory/memory.limit_in_bytes"):
        try:
            raw = open(path, "r", encoding="utf-8").read().strip()
            if raw and raw != "max":
                val = int(raw)
                if 0 < val < (1 << 50):
                    cgroup_val = val
                    break
        except Exception:
            pass
    meminfo_val = None
    try:
        text = open("/proc/meminfo", "r", encoding="utf-8").read()
        match = re.search(r"^MemTotal:\\s+(\\d+)\\s+kB", text, re.M)
        if match:
            meminfo_val = int(match.group(1)) * 1024
    except Exception:
        pass
    if cgroup_val is not None and meminfo_val is not None:
        return ("meminfo", meminfo_val) if meminfo_val < cgroup_val else ("cgroup", cgroup_val)
    if cgroup_val is not None:
        return ("cgroup", cgroup_val)
    if meminfo_val is not None:
        return ("meminfo", meminfo_val)
    return ("unknown", 0)
source, limit_bytes = read_limit()
mib = limit_bytes // (1024 * 1024)
minimum = 1900 if source == "meminfo" else 2048
print(f"MEM_SOURCE={source} MEM_MIB={mib}")
assert mib >= minimum, f"memory too low: {mib} MiB"
assert shutil.which("agent-browser"), "agent-browser missing"
exec_path = os.environ.get("AGENT_BROWSER_EXECUTABLE_PATH", "")
assert (
    shutil.which("chromium")
    or (exec_path and os.access(exec_path, os.X_OK))
    or os.environ.get("AGENT_BROWSER_CDP")
), "chromium missing"
print("BROWSER_PREFLIGHT_OK")
'`;

// 与 deploy/sandbox/smoke/smoke-browser.sh 对齐：在沙箱内启动临时本地 HTTP 中文页，
// 验证 --session + 临时 --profile 的打开、无障碍快照解析、填表、点击、带标注截图校验与文件下载。
const browserWorkflowCommand = `set -euo pipefail
WORK_DIR="$(mktemp -d "\${TMPDIR:-/tmp}/hoox-browser-smoke-XXXXXX")"
PROFILE_DIR="\${WORK_DIR}/profile"
SERVER_DIR="\${WORK_DIR}/site"
SESSION_NAME="hoox-smoke-$$"
SERVER_PID=""
mkdir -p "\${PROFILE_DIR}" "\${SERVER_DIR}" /workspace/browser /workspace/downloads
export AGENT_BROWSER_CONTENT_BOUNDARIES=1
export AGENT_BROWSER_MAX_OUTPUT=30000

cat > "\${SERVER_DIR}/index.html" <<'HTML'
<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <title>Hoox 浏览器沙箱冒烟页</title>
    <style>
      body { font-family: "Noto Sans CJK SC", sans-serif; background: #f5f7fb; color: #1e2761; padding: 32px; }
      .card { background: #ffffff; border: 2px solid #1e2761; border-radius: 12px; padding: 24px; max-width: 640px; }
    </style>
  </head>
  <body>
    <div class="card">
      <h1>Hoox 沙箱浏览器冒烟页</h1>
      <label for="query">查询词</label>
      <input id="query" aria-label="查询词" type="text" />
      <button id="submit" type="button" onclick="document.getElementById('result').textContent='DONE:' + document.getElementById('query').value">提交查询</button>
      <div id="result">PENDING</div>
      <a id="download-link" href="/report.txt" download="report.txt">下载报告</a>
    </div>
  </body>
</html>
HTML
printf 'HOOX_BROWSER_DOWNLOAD_OK\n' > "\${SERVER_DIR}/report.txt"

python3 - "\${SERVER_DIR}" "\${WORK_DIR}/port" <<'PY' &
import functools, http.server, pathlib, sys
handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=sys.argv[1])
server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
pathlib.Path(sys.argv[2]).write_text(str(server.server_address[1]), encoding="utf-8")
server.serve_forever()
PY
SERVER_PID=$!

cleanup() {
  agent-browser --session "\${SESSION_NAME}" --profile "\${PROFILE_DIR}" close >/dev/null 2>&1 || true
  if [ -n "\${SERVER_PID}" ]; then
    kill "\${SERVER_PID}" >/dev/null 2>&1 || true
    wait "\${SERVER_PID}" 2>/dev/null || true
  fi
  rm -rf -- "\${WORK_DIR}"
}
trap cleanup EXIT

for _ in $(seq 1 40); do
  [ -s "\${WORK_DIR}/port" ] && break
  sleep 0.1
done
PORT="$(cat "\${WORK_DIR}/port")"

agent-browser --session "\${SESSION_NAME}" --profile "\${PROFILE_DIR}" open "http://127.0.0.1:\${PORT}/index.html"
agent-browser --session "\${SESSION_NAME}" --profile "\${PROFILE_DIR}" wait "#query"
SNAPSHOT="$(agent-browser --session "\${SESSION_NAME}" --profile "\${PROFILE_DIR}" snapshot -i)"
printf '%s\n' "\${SNAPSHOT}"
BTN_REF="$(printf '%s\n' "\${SNAPSHOT}" | python3 -c '
import re, sys
for line in sys.stdin.read().splitlines():
    if "提交查询" in line:
        m = re.search(r"ref=(e\\d+)|@(e\\d+)", line)
        if m:
            print("@" + (m.group(1) or m.group(2)))
            sys.exit(0)
sys.exit(1)
')"
agent-browser --session "\${SESSION_NAME}" --profile "\${PROFILE_DIR}" fill "#query" "hoox-ok"
agent-browser --session "\${SESSION_NAME}" --profile "\${PROFILE_DIR}" click "\${BTN_REF}"
RESULT_TEXT="$(agent-browser --session "\${SESSION_NAME}" --profile "\${PROFILE_DIR}" get text "#result")"
printf 'RESULT_TEXT=%s\n' "\${RESULT_TEXT}"
agent-browser --session "\${SESSION_NAME}" --profile "\${PROFILE_DIR}" screenshot --annotate /workspace/browser/smoke.png
agent-browser --session "\${SESSION_NAME}" --profile "\${PROFILE_DIR}" download "#download-link" /workspace/downloads/report.txt
python3 - /workspace/browser/smoke.png <<'PY'
import pathlib, sys
from PIL import Image, ImageStat
path = pathlib.Path(sys.argv[1])
assert path.is_file() and path.stat().st_size > 4096
img = Image.open(path).convert("RGB")
assert img.width >= 800 and img.height >= 500
assert max(ImageStat.Stat(img).stddev) > 5.0
PY
test -s /workspace/downloads/report.txt
echo "BROWSER_WORKFLOW_OK"
`;

try {
  console.log(`[1/6] 创建真实 ${providerName} 浏览器沙箱`);
  sandbox = await gateway.create({ templateId, ttlSeconds: 240 });
  if (useAliyun || useE2B || useTencentAgs) {
    const preparation = await sandbox.command(
      'set -eu\n[ ! -L /workspace ]\nsudo install -d -o "$(id -u)" -g "$(id -g)" -m 0700 /workspace\n[ -d /workspace ]\n[ ! -L /workspace ]',
    );
    assert(preparation.exitCode === 0 && preparation.stderr === "", "冒烟夹具无法准备 /workspace");
  }

  console.log("[2/6] 装配内置 browser Skill 与 Pi Session（Faux Provider）");
  const builtins = resolveBuiltinSkillsForAgent({ browserEnabled: true });
  const emptySnapshot: RunSkillSnapshot = Object.freeze({
    schemaVersion: 1 as const,
    items: Object.freeze([]),
    digest: digestRunSkillSnapshot({ items: [] }),
  });

  let loadedBrowserSkill = false;
  let preflightPassed = false;
  let workflowPassed = false;
  let screenshotImageRead = false;
  let downloadVerified = false;

  const faux = fauxProvider({
    api: "faux-real-browser-smoke",
    provider: "faux-real-browser-smoke",
    tokensPerSecond: 10_000,
  });
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall("skill", { skill: "browser" }), { stopReason: "toolUse" }),
    (context) => {
      loadedBrowserSkill = lastToolResultContainsText(context, "skill", "agent-browser");
      return fauxAssistantMessage(
        fauxToolCall("exec_command", { cmd: browserMemoryAndBinaryCheck, timeout_ms: 30_000 }),
        { stopReason: "toolUse" },
      );
    },
    (context) => {
      preflightPassed = lastExecCommandStdoutContains(context, "BROWSER_PREFLIGHT_OK");
      return fauxAssistantMessage(
        fauxToolCall("exec_command", { cmd: browserWorkflowCommand, timeout_ms: 60_000 }),
        { stopReason: "toolUse" },
      );
    },
    (context) => {
      workflowPassed =
        lastExecCommandStdoutContains(context, browserSmokeResultMatches) &&
        lastExecCommandStdoutContains(context, "BROWSER_WORKFLOW_OK");
      return fauxAssistantMessage(fauxToolCall("read", { path: "/workspace/browser/smoke.png" }), {
        stopReason: "toolUse",
      });
    },
    (context) => {
      screenshotImageRead = lastToolResultContainsImage(context, "read", "image/png");
      return fauxAssistantMessage(
        fauxToolCall("read", { path: "/workspace/downloads/report.txt" }),
        { stopReason: "toolUse" },
      );
    },
    (context) => {
      downloadVerified = lastToolResultContainsText(context, "read", "HOOX_BROWSER_DOWNLOAD_OK");
      return fauxAssistantMessage("浏览器端到端冒烟验证完成");
    },
  ]);

  const credentials = new InMemoryCredentialStore();
  await credentials.modify(faux.provider.id, async () => ({
    type: "api_key",
    key: "test-only-key",
  }));
  const modelRuntime = createModels({ credentials });
  modelRuntime.setProvider(faux.provider);
  const model = faux.getModel();

  controller = await createSafePiSession({
    model,
    operatorInstructions: DEFAULT_AGENT_OPERATOR_INSTRUCTIONS,
    modelContext: bindTrustedPiModelContextCapability(modelRuntime, model),
    modelRuntime,
    sandbox,
    availableSkills: mergeAvailableSkillsWithBuiltins(emptySnapshot, builtins),
    skillSnapshotDigest: effectiveSkillSnapshotDigest(emptySnapshot, builtins),
    skillToolExecutor: {
      invoke: async (request) => {
        const matched = resolveBuiltinSkillInvocation(emptySnapshot, builtins, request.skill);
        assert(matched !== undefined, `未找到内置 Skill：${request.skill}`);
        return renderBuiltinSkillInstruction(matched, request.args).modelText;
      },
      projectError: (error) => ({
        status: "failed",
        code: "SKILL_NOT_INSTALLED",
        message: error instanceof Error ? error.message : "skill failed",
        correctable: true,
        fatal: false,
      }),
    },
    authorizeToolEffect: async () => ({
      consumedAtMonotonicMs: performance.now(),
      maxContinuationDelayMs: 250,
    }),
    createToolObservationRecorder: (outputs) => ({
      record: async (call) => {
        const observation = await outputs.readControlledReceipt(call);
        return observation === undefined
          ? { outcome: "conflict" as const }
          : { outcome: "recorded" as const, observation, isTruncated: false };
      },
    }),
  });

  console.log("[3/6] 执行完整浏览器技能链路（skill -> 内存预检 -> 交互/截图/下载 -> read 查图）");
  await controller.prompt("使用 browser 技能验证沙箱浏览器能力");

  console.log("[4/6] 校验模型回执与图片块");
  assert(loadedBrowserSkill, "模型未成功加载内置 browser Skill 指令");
  assert(preflightPassed, "浏览器沙箱内存 ≥ 2 GiB 或 agent-browser 预检未通过");
  assert(workflowPassed, "agent-browser 打开、快照、填表、点击、截图或下载流程失败");
  assert(screenshotImageRead, "read 工具未能以 image/png 图片块返回截图");
  assert(downloadVerified, "下载文件内容校验失败");

  console.log("[5/6] 旁路核查工作区下载文件");
  const downloaded = await sandbox.readFile("/workspace/downloads/report.txt");
  assert(downloaded.trim() === "HOOX_BROWSER_DOWNLOAD_OK", "工作区下载文件内容不符");
  console.log(`[6/6] ${providerName} 浏览器端到端冒烟通过，进入 finally 清理`);
} finally {
  controller?.dispose();
  if (sandbox) {
    await sandbox.kill({ ignoreNotFound: true, timeoutMs: 90_000 });
    console.log("真实浏览器沙箱清理完成");
  }
}

function assert(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function lastToolResultContainsText(context: Context, toolName: string, expected: string): boolean {
  const result = context.messages.at(-1);
  if (result?.role !== "toolResult" || result.toolName !== toolName || result.isError) return false;
  return result.content.some((block) => block.type === "text" && block.text.includes(expected));
}

function lastToolResultContainsImage(
  context: Context,
  toolName: string,
  mimeType: string,
): boolean {
  const result = context.messages.at(-1);
  if (result?.role !== "toolResult" || result.toolName !== toolName || result.isError) return false;
  return result.content.some((block) => block.type === "image" && block.mimeType === mimeType);
}

function lastExecCommandStdoutContains(
  context: Context,
  expected: string | ((stdout: string) => boolean),
): boolean {
  const result = context.messages.at(-1);
  if (result?.role !== "toolResult" || result.toolName !== "exec_command" || result.isError) {
    return false;
  }
  return result.content.some((block) => {
    if (block.type !== "text") return false;
    try {
      const parsed = JSON.parse(block.text) as { exit_code?: unknown; stdout?: unknown };
      return (
        parsed.exit_code === 0 &&
        typeof parsed.stdout === "string" &&
        (typeof expected === "string" ? parsed.stdout.includes(expected) : expected(parsed.stdout))
      );
    } catch {
      return false;
    }
  });
}
