import { validateAliyunSandboxTtl } from "@hoox/domain/aliyun-sandbox";
import { AliyunSandboxGateway } from "./aliyun-gateway.js";
import { CubeSandboxGateway } from "./cube-gateway.js";
import { E2BSandboxGateway } from "./e2b-gateway.js";
import { TencentAgsSandboxGateway } from "./tencent-ags-gateway.js";
import type { SandboxHandle, SandboxProviderKey } from "./types.js";

/** 启用沙箱浏览器能力时要求的最低容器/微虚拟机内存（2 GiB）。 */
const MIN_BROWSER_SANDBOX_MEMORY_MIB = 2048;
/** Firecracker 等微虚拟机内核会预留约 50-100 MiB，MemTotal 达到 1900 MiB 即视为 2 GiB 规格。 */
const MIN_BROWSER_VM_MEMINFO_MIB = 1900;

type SandboxProbeFailureCode =
  | "BROWSER_MEMORY_INSUFFICIENT"
  | "BROWSER_RUNTIME_UNAVAILABLE"
  | "ALIYUN_CONFLICTING_E2B_ENV";

/** 仅承载受控、脱敏的沙箱探活失败码与数值指标，避免向上暴露上游 SDK 凭据。 */
export class SandboxProbeError extends Error {
  readonly browserMemoryMb?: number;

  constructor(
    readonly code: SandboxProbeFailureCode,
    message: string,
    details?: { readonly browserMemoryMb?: number },
  ) {
    super(message);
    this.name = "SandboxProbeError";
    if (details?.browserMemoryMb !== undefined) {
      this.browserMemoryMb = details.browserMemoryMb;
    }
  }
}

interface SandboxProbeReport {
  readonly browserReady: boolean;
  readonly browserMemoryMb?: number;
}

export function createConfiguredSandboxGateway(input: {
  providerKey: SandboxProviderKey;
  endpoint: string;
  cubeProxy?: { readonly host: string; readonly port: number; readonly scheme: "http" | "https" };
  apiKey?: string;
  operationTimeoutMs: number;
  sessionTtlSeconds: number;
}) {
  if (input.providerKey === "cube")
    return new CubeSandboxGateway({
      apiUrl: input.endpoint,
      apiKey: input.apiKey ?? null,
      // 托管连接使用版本内代理配置，禁止继承 SDK 的进程级代理环境变量。
      proxyNodeIp: input.cubeProxy?.host ?? null,
      proxyPort: input.cubeProxy?.port ?? 80,
      proxyScheme: input.cubeProxy?.scheme ?? "http",
      defaultOperationTimeoutMs: input.operationTimeoutMs,
      maxCreateTtlSeconds: input.sessionTtlSeconds,
      timeout: input.sessionTtlSeconds,
    });
  if (!input.apiKey) throw new Error("托管沙箱凭据缺失");
  const options = {
    apiKey: input.apiKey,
    domain: input.endpoint,
    defaultOperationTimeoutMs: input.operationTimeoutMs,
    maxCreateTtlSeconds: input.sessionTtlSeconds,
    connectTtlSeconds: input.sessionTtlSeconds,
  };
  if (input.providerKey === "aliyun") {
    validateAliyunSandboxTtl(input.sessionTtlSeconds);
    return new AliyunSandboxGateway(options);
  }
  return input.providerKey === "e2b"
    ? new E2BSandboxGateway(options)
    : new TencentAgsSandboxGateway(options);
}

/** 后台发布前使用真实模板验证执行、可选浏览器能力与所选空闲策略；清理失败也不能记为健康。 */
export async function probeConfiguredSandbox(
  input: Parameters<typeof createConfiguredSandboxGateway>[0] & {
    templateId: string;
    browserTemplateId?: string;
    lifecycleTimeoutMs: number;
    idleAction: "pause" | "kill";
  },
): Promise<SandboxProbeReport> {
  const gateway = createConfiguredSandboxGateway(input);
  if (
    input.providerKey === "aliyun" &&
    (process.env.E2B_SANDBOX_URL || process.env.E2B_ACCESS_TOKEN)
  ) {
    throw new SandboxProbeError(
      "ALIYUN_CONFLICTING_E2B_ENV",
      "使用阿里云沙箱时请移除服务端全局环境变量 E2B_SANDBOX_URL 和 E2B_ACCESS_TOKEN",
    );
  }
  const control = { timeoutMs: Math.min(input.operationTimeoutMs, 30000) };
  const browserControl = { timeoutMs: Math.min(input.operationTimeoutMs, 60000) };
  const lifecycle = { timeoutMs: input.lifecycleTimeoutMs };
  const sharedBrowserTemplate =
    input.browserTemplateId !== undefined && input.browserTemplateId === input.templateId;
  let browserReport: SandboxProbeReport = { browserReady: false };

  const probeTemplate = async (
    templateId: string,
    verifyBrowser: boolean,
  ): Promise<SandboxProbeReport> => {
    const sandbox = await gateway.create(
      {
        templateId,
        ttlSeconds: Math.min(input.sessionTtlSeconds, 300),
        ...(input.providerKey === "aliyun"
          ? { lifecycle: { onTimeout: "pause" as const, autoResume: true } }
          : {}),
      },
      lifecycle,
    );
    let report: SandboxProbeReport = { browserReady: false };
    try {
      await verifyBaseSandboxRuntime(sandbox, input.providerKey, control);
      if (verifyBrowser) {
        report = await verifyBrowserSandboxRuntime(sandbox, browserControl);
      }
      if (input.idleAction === "pause") {
        await sandbox.pause(lifecycle);
        const resumed = await gateway.connect(sandbox.id, lifecycle);
        if (
          (await resumed.readFile("/tmp/hoox-sandbox-probe.txt", control)) !== "hoox-sandbox-ready"
        )
          throw new Error("沙箱恢复文件校验失败");
      }
    } finally {
      await sandbox.kill({ ...lifecycle, ignoreNotFound: true });
    }
    if ((await gateway.inspect(sandbox.id, control)) !== "not_found")
      throw new Error("沙箱探测实例尚未清理");
    return report;
  };

  browserReport = await probeTemplate(input.templateId, sharedBrowserTemplate);
  if (input.browserTemplateId !== undefined && !sharedBrowserTemplate) {
    browserReport = await probeTemplate(input.browserTemplateId, true);
  }
  return browserReport;
}

async function verifyBaseSandboxRuntime(
  sandbox: SandboxHandle,
  providerKey: SandboxProviderKey,
  control: { readonly timeoutMs: number },
): Promise<void> {
  const command = await sandbox.command(
    `${providerKey === "cube" ? "" : "sudo -n true && "}python3 -c 'print("python-ready")' && node -e 'console.log("node-ready")'`,
    control,
  );
  if (
    command.exitCode !== 0 ||
    !command.stdout.includes("python-ready") ||
    !command.stdout.includes("node-ready")
  ) {
    throw new Error("沙箱模板执行依赖校验失败");
  }
  const path = "/tmp/hoox-sandbox-probe.txt";
  await sandbox.writeFile(path, "hoox-sandbox-ready", control);
  if ((await sandbox.readFile(path, control)) !== "hoox-sandbox-ready") {
    throw new Error("沙箱文件读写校验失败");
  }
}

async function verifyBrowserSandboxRuntime(
  sandbox: SandboxHandle,
  control: { readonly timeoutMs: number },
): Promise<SandboxProbeReport> {
  const memoryProbe = await sandbox.command(
    `python3 -c '
import re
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
print(f"HOOX_BROWSER_MEM_SOURCE={source}")
print(f"HOOX_BROWSER_MEM_MIB={limit_bytes // (1024 * 1024)}")
'`,
    control,
  );
  const sourceMatch = /HOOX_BROWSER_MEM_SOURCE=(cgroup|meminfo|unknown)/u.exec(memoryProbe.stdout);
  const mibMatch = /HOOX_BROWSER_MEM_MIB=(\d+)/u.exec(memoryProbe.stdout);
  const source = sourceMatch?.[1] ?? "unknown";
  const measuredMb = mibMatch?.[1] === undefined ? 0 : Number.parseInt(mibMatch[1], 10);
  const minimumRequired =
    source === "meminfo" ? MIN_BROWSER_VM_MEMINFO_MIB : MIN_BROWSER_SANDBOX_MEMORY_MIB;
  if (
    memoryProbe.exitCode !== 0 ||
    !Number.isSafeInteger(measuredMb) ||
    measuredMb < minimumRequired
  ) {
    throw new SandboxProbeError(
      "BROWSER_MEMORY_INSUFFICIENT",
      `浏览器沙箱模板内存不足（实测 ${measuredMb} MiB，至少需要 ${MIN_BROWSER_SANDBOX_MEMORY_MIB} MiB）`,
      { browserMemoryMb: Number.isSafeInteger(measuredMb) ? measuredMb : 0 },
    );
  }

  const browserProbe = await sandbox.command(
    [
      "set -eu",
      'command -v agent-browser >/dev/null 2>&1 && (command -v chromium >/dev/null 2>&1 || [ -x "${AGENT_BROWSER_EXECUTABLE_PATH:-}" ] || [ -n "${AGENT_BROWSER_CDP:-}" ]) || { echo "HOOX_BROWSER_BIN_MISSING"; exit 41; }',
      'WORK_DIR="$(mktemp -d /tmp/hoox-browser-probe-XXXXXX)"',
      'PROFILE_DIR="$WORK_DIR/profile"',
      'mkdir -p "$PROFILE_DIR"',
      'SESSION_NAME="hoox-probe-$$"',
      'SERVER_PID=""',
      'cleanup() { agent-browser --session "$SESSION_NAME" --profile "$PROFILE_DIR" close >/dev/null 2>&1 || true; if [ -n "$SERVER_PID" ]; then kill "$SERVER_PID" >/dev/null 2>&1 || true; wait "$SERVER_PID" 2>/dev/null || true; fi; rm -rf -- "$WORK_DIR"; }',
      "trap cleanup EXIT",
      `printf '<!doctype html><html><head><meta charset="utf-8"><title>hoox-browser-probe</title></head><body><button type="button">ready</button></body></html>\\n' > "$WORK_DIR/index.html"`,
      `python3 -c 'import functools,http.server,pathlib,sys; h=functools.partial(http.server.SimpleHTTPRequestHandler,directory=sys.argv[1]); s=http.server.ThreadingHTTPServer(("127.0.0.1",0),h); pathlib.Path(sys.argv[2]).write_text(str(s.server_address[1]),encoding="utf-8"); s.serve_forever()' "$WORK_DIR" "$WORK_DIR/port" </dev/null >/dev/null 2>&1 &`,
      "SERVER_PID=$!",
      'for _ in $(seq 1 40); do [ -s "$WORK_DIR/port" ] && break; sleep 0.1; done',
      '[ -s "$WORK_DIR/port" ] || exit 42',
      'PORT="$(cat "$WORK_DIR/port")"',
      'agent-browser --session "$SESSION_NAME" --profile "$PROFILE_DIR" open "http://127.0.0.1:$PORT/index.html" >/dev/null',
      'agent-browser --session "$SESSION_NAME" --profile "$PROFILE_DIR" snapshot -i >/dev/null',
      'TITLE="$(agent-browser --session "$SESSION_NAME" --profile "$PROFILE_DIR" get title)"',
      'printf "HOOX_BROWSER_TITLE=%s\\n" "$TITLE"',
    ].join("\n"),
    control,
  );
  if (
    browserProbe.exitCode !== 0 ||
    !browserProbe.stdout.includes("HOOX_BROWSER_TITLE=hoox-browser-probe")
  ) {
    throw new SandboxProbeError(
      "BROWSER_RUNTIME_UNAVAILABLE",
      "浏览器沙箱模板缺少可用的 agent-browser 或无界面 Chromium",
      { browserMemoryMb: measuredMb },
    );
  }

  return Object.freeze({ browserReady: true, browserMemoryMb: measuredMb });
}
