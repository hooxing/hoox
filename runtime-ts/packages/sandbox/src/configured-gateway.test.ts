import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createConfiguredSandboxGateway,
  probeConfiguredSandbox,
  type SandboxProbeError,
} from "./configured-gateway.js";

const fixture = vi.hoisted(() => {
  const handle = {
    id: "probe-sandbox",
    command: vi.fn(),
    writeFile: vi.fn(),
    readFile: vi.fn(),
    pause: vi.fn(),
    kill: vi.fn(),
  };
  const gateway = { create: vi.fn(), connect: vi.fn(), inspect: vi.fn() };
  // biome-ignore lint/complexity/useArrowFunction: 模拟被 new 调用的 Gateway 构造函数。
  const factory = vi.fn(function () {
    return gateway;
  });
  return { handle, gateway, factory };
});
vi.mock("./aliyun-gateway.js", () => ({ AliyunSandboxGateway: fixture.factory }));
vi.mock("./cube-gateway.js", () => ({ CubeSandboxGateway: fixture.factory }));
vi.mock("./e2b-gateway.js", () => ({ E2BSandboxGateway: fixture.factory }));
vi.mock("./tencent-ags-gateway.js", () => ({ TencentAgsSandboxGateway: fixture.factory }));
const input = {
  providerKey: "tencent-ags" as const,
  endpoint: "sandbox.example.test",
  apiKey: "test-key",
  operationTimeoutMs: 60000,
  sessionTtlSeconds: 3600,
  lifecycleTimeoutMs: 90000,
  templateId: "test-template",
  idleAction: "pause" as const,
};
beforeEach(() => {
  vi.clearAllMocks();
  fixture.gateway.create.mockResolvedValue(fixture.handle);
  fixture.gateway.connect.mockResolvedValue(fixture.handle);
  fixture.gateway.inspect.mockResolvedValue("not_found");
  fixture.handle.command.mockResolvedValue({ exitCode: 0, stdout: "python-ready node-ready" });
  fixture.handle.readFile.mockResolvedValue("hoox-sandbox-ready");
  fixture.handle.kill.mockResolvedValue(undefined);
});
describe("托管沙箱连接与探测", () => {
  it("Cube 代理属于配置版本，缺省时明确禁用进程代理继承", () => {
    createConfiguredSandboxGateway({ ...input, providerKey: "cube" });
    expect(fixture.factory).toHaveBeenLastCalledWith(
      expect.objectContaining({ proxyNodeIp: null, proxyPort: 80, proxyScheme: "http" }),
    );
    createConfiguredSandboxGateway({
      ...input,
      providerKey: "cube",
      cubeProxy: { host: "proxy.example.test", port: 8443, scheme: "https" },
    });
    expect(fixture.factory).toHaveBeenLastCalledWith(
      expect.objectContaining({
        proxyNodeIp: "proxy.example.test",
        proxyPort: 8443,
        proxyScheme: "https",
      }),
    );
  });
  it("暂停策略验证恢复和文件保留，最后确认销毁", async () => {
    await probeConfiguredSandbox(input);
    expect(fixture.gateway.create).toHaveBeenCalledWith(
      { templateId: "test-template", ttlSeconds: 300 },
      { timeoutMs: 90000 },
    );
    expect(fixture.handle.pause).toHaveBeenCalledOnce();
    expect(fixture.gateway.connect).toHaveBeenCalledWith("probe-sandbox", { timeoutMs: 90000 });
    expect(fixture.handle.readFile).toHaveBeenCalledTimes(2);
    expect(fixture.handle.kill).toHaveBeenCalledOnce();
    expect(fixture.gateway.inspect).toHaveBeenCalledOnce();
  });
  it("销毁策略不要求暂停；执行失败仍清理，清理失败不能通过", async () => {
    await probeConfiguredSandbox({ ...input, idleAction: "kill" });
    expect(fixture.handle.pause).not.toHaveBeenCalled();
    fixture.handle.command.mockRejectedValueOnce(new Error("test execution failure"));
    await expect(probeConfiguredSandbox(input)).rejects.toThrow("test execution failure");
    expect(fixture.handle.kill).toHaveBeenCalledTimes(2);
    fixture.handle.kill.mockRejectedValueOnce(new Error("test cleanup failure"));
    await expect(probeConfiguredSandbox(input)).rejects.toThrow("test cleanup failure");
  });
  it("复用默认模板作为浏览器模板时在单次实例中校验内存 ≥ 2 GiB 与 agent-browser", async () => {
    fixture.handle.command
      .mockResolvedValueOnce({ exitCode: 0, stdout: "python-ready\nnode-ready\n", stderr: "" })
      .mockResolvedValueOnce({
        exitCode: 0,
        stdout: "HOOX_BROWSER_MEM_SOURCE=cgroup\nHOOX_BROWSER_MEM_MIB=2048\n",
        stderr: "",
      })
      .mockResolvedValueOnce({
        exitCode: 0,
        stdout: "HOOX_BROWSER_TITLE=hoox-browser-probe\n",
        stderr: "",
      });
    const report = await probeConfiguredSandbox({
      ...input,
      idleAction: "kill",
      browserTemplateId: "test-template",
    });
    expect(report).toEqual({ browserReady: true, browserMemoryMb: 2048 });
    expect(fixture.gateway.create).toHaveBeenCalledTimes(1);
    expect(fixture.handle.kill).toHaveBeenCalledTimes(1);
    const browserProbeCmd = String(fixture.handle.command.mock.calls[2]?.[0] ?? "");
    expect(browserProbeCmd).toContain("--session");
    expect(browserProbeCmd).toContain("--profile");
    expect(browserProbeCmd).toContain("snapshot -i");
    expect(browserProbeCmd).toContain("AGENT_BROWSER_EXECUTABLE_PATH");
  });
  it("独立浏览器模板会分别探活两个模板，内存不足与缺少浏览器时抛受控错误并清理实例", async () => {
    fixture.handle.command
      .mockResolvedValueOnce({ exitCode: 0, stdout: "python-ready\nnode-ready\n", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: "python-ready\nnode-ready\n", stderr: "" })
      .mockResolvedValueOnce({
        exitCode: 0,
        stdout: "HOOX_BROWSER_MEM_SOURCE=meminfo\nHOOX_BROWSER_MEM_MIB=1980\n",
        stderr: "",
      })
      .mockResolvedValueOnce({
        exitCode: 0,
        stdout: "HOOX_BROWSER_TITLE=hoox-browser-probe\n",
        stderr: "",
      });
    const report = await probeConfiguredSandbox({
      ...input,
      idleAction: "kill",
      browserTemplateId: "hoox-browser-2g",
    });
    expect(report).toEqual({ browserReady: true, browserMemoryMb: 1980 });
    expect(fixture.gateway.create).toHaveBeenNthCalledWith(
      1,
      { templateId: "test-template", ttlSeconds: 300 },
      { timeoutMs: 90000 },
    );
    expect(fixture.gateway.create).toHaveBeenNthCalledWith(
      2,
      { templateId: "hoox-browser-2g", ttlSeconds: 300 },
      { timeoutMs: 90000 },
    );

    vi.clearAllMocks();
    fixture.gateway.create.mockResolvedValue(fixture.handle);
    fixture.gateway.inspect.mockResolvedValue("not_found");
    fixture.handle.readFile.mockResolvedValue("hoox-sandbox-ready");
    fixture.handle.kill.mockResolvedValue(undefined);
    fixture.handle.command
      .mockResolvedValueOnce({ exitCode: 0, stdout: "python-ready\nnode-ready\n", stderr: "" })
      .mockResolvedValueOnce({
        exitCode: 0,
        stdout: "HOOX_BROWSER_MEM_SOURCE=cgroup\nHOOX_BROWSER_MEM_MIB=512\n",
        stderr: "",
      });
    await expect(
      probeConfiguredSandbox({
        ...input,
        idleAction: "kill",
        browserTemplateId: "test-template",
      }),
    ).rejects.toMatchObject({
      name: "SandboxProbeError",
      code: "BROWSER_MEMORY_INSUFFICIENT",
      browserMemoryMb: 512,
    } satisfies Partial<SandboxProbeError>);
    expect(fixture.handle.kill).toHaveBeenCalledTimes(1);

    vi.clearAllMocks();
    fixture.gateway.create.mockResolvedValue(fixture.handle);
    fixture.gateway.inspect.mockResolvedValue("not_found");
    fixture.handle.readFile.mockResolvedValue("hoox-sandbox-ready");
    fixture.handle.kill.mockResolvedValue(undefined);
    fixture.handle.command
      .mockResolvedValueOnce({ exitCode: 0, stdout: "python-ready\nnode-ready\n", stderr: "" })
      .mockResolvedValueOnce({
        exitCode: 0,
        stdout: "HOOX_BROWSER_MEM_SOURCE=cgroup\nHOOX_BROWSER_MEM_MIB=4096\n",
        stderr: "",
      })
      .mockResolvedValueOnce({
        exitCode: 41,
        stdout: "HOOX_BROWSER_BIN_MISSING\n",
        stderr: "",
      });
    await expect(
      probeConfiguredSandbox({
        ...input,
        idleAction: "kill",
        browserTemplateId: "test-template",
      }),
    ).rejects.toMatchObject({
      name: "SandboxProbeError",
      code: "BROWSER_RUNTIME_UNAVAILABLE",
      browserMemoryMb: 4096,
    } satisfies Partial<SandboxProbeError>);
    expect(fixture.handle.kill).toHaveBeenCalledTimes(1);
  });
  it("阿里云探活带自动暂停与自动恢复并校验 300 秒下限", async () => {
    await probeConfiguredSandbox({
      ...input,
      providerKey: "aliyun",
      endpoint: "cn-beijing.sandbox.aliyuncs.com",
    });
    expect(fixture.gateway.create).toHaveBeenCalledWith(
      {
        templateId: "test-template",
        ttlSeconds: 300,
        lifecycle: { onTimeout: "pause", autoResume: true },
      },
      { timeoutMs: 90000 },
    );
    expect(fixture.handle.pause).toHaveBeenCalledOnce();
    expect(fixture.gateway.connect).toHaveBeenCalledWith("probe-sandbox", { timeoutMs: 90000 });
    expect(fixture.handle.kill).toHaveBeenCalledOnce();
    expect(fixture.gateway.inspect).toHaveBeenCalledOnce();
    await expect(
      probeConfiguredSandbox({
        ...input,
        providerKey: "aliyun",
        endpoint: "cn-beijing.sandbox.aliyuncs.com",
        sessionTtlSeconds: 299,
      }),
    ).rejects.toThrow("300");

    vi.stubEnv("E2B_SANDBOX_URL", "https://conflict.example.invalid");
    try {
      await expect(
        probeConfiguredSandbox({
          ...input,
          providerKey: "aliyun",
          endpoint: "cn-beijing.sandbox.aliyuncs.com",
        }),
      ).rejects.toMatchObject({
        name: "SandboxProbeError",
        code: "ALIYUN_CONFLICTING_E2B_ENV",
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
