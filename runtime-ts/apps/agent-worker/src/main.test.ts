import { EnvironmentConfigurationError } from "@hoox/process-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { startProcess, selectEnvironment, loadEnvironment } = vi.hoisted(() => ({
  startProcess: vi.fn(),
  selectEnvironment: vi.fn(),
  loadEnvironment: vi.fn(),
}));

vi.mock("./process-entry.js", () => ({
  startWorkerProcess: startProcess,
  selectWorkerProcessEnvironment: selectEnvironment,
}));
vi.mock("@hoox/process-runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@hoox/process-runtime")>()),
  loadDevelopmentEnvironment: loadEnvironment,
}));

const originalExitCode = process.exitCode;

function processHandle(status: "ready" | "not_ready" | "waiting") {
  return {
    readiness: vi.fn(async () =>
      status === "ready"
        ? { status: "ready" }
        : status === "waiting"
          ? { status: "not_ready", failedChecks: ["model-runtime", "sandbox"] }
          : { status: "not_ready", failedChecks: ["database"] },
    ),
    close: vi.fn(async () => undefined),
  };
}

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
  loadEnvironment.mockResolvedValue({});
  process.exitCode = undefined;
});

afterEach(() => {
  process.exitCode = originalExitCode;
  vi.restoreAllMocks();
});

describe("API 生产入口", () => {
  it("就绪后输出启动日志且不设置失败退出码", async () => {
    selectEnvironment.mockReturnValue({ RUNTIME_ENV: "production" });
    const handle = processHandle("ready");
    startProcess.mockResolvedValue(handle);
    await import("./production-main.js");
    expect(handle.readiness).toHaveBeenCalledOnce();
    expect(console.info).toHaveBeenCalledExactlyOnceWith("Agent Worker 生产进程已启动");
    expect(process.exitCode).toBeUndefined();
  });

  it("仅模型或沙箱未就绪时保持运行并输出等待说明", async () => {
    selectEnvironment.mockReturnValue({ RUNTIME_ENV: "production" });
    const handle = processHandle("waiting");
    startProcess.mockResolvedValue(handle);
    await import("./production-main.js");
    expect(handle.close).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
    expect(console.info).toHaveBeenNthCalledWith(
      1,
      "Agent Worker 等待模型或沙箱配置；配置完成后会自动开始领取任务",
    );
    expect(console.info).toHaveBeenNthCalledWith(2, "Agent Worker 生产进程已启动");
  });

  it("未就绪时关闭进程并以失败退出", async () => {
    selectEnvironment.mockReturnValue({ RUNTIME_ENV: "production" });
    const handle = processHandle("not_ready");
    startProcess.mockResolvedValue(handle);
    await import("./production-main.js");
    expect(handle.close).toHaveBeenCalledOnce();
    expect(process.exitCode).toBe(1);
    expect(console.error).toHaveBeenCalledExactlyOnceWith("Agent Worker 生产进程启动失败");
  });

  it("配置错误输出 CODE:KEY 而不输出值", async () => {
    selectEnvironment.mockReturnValue({ RUNTIME_ENV: "production" });
    startProcess.mockRejectedValue(
      new EnvironmentConfigurationError([{ code: "MISSING", key: "API_JWT_ISSUER" }]),
    );
    await import("./production-main.js");
    expect(process.exitCode).toBe(1);
    expect(console.error).toHaveBeenCalledExactlyOnceWith(
      "Agent Worker 生产进程启动失败：环境配置无效：MISSING:API_JWT_ISSUER",
    );
  });

  it("拒绝非 production 运行环境，不进入装配", async () => {
    selectEnvironment.mockReturnValue({ RUNTIME_ENV: "development" });
    await import("./production-main.js");
    expect(startProcess).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
    expect(console.error).toHaveBeenCalledExactlyOnceWith("Agent Worker 生产进程启动失败");
  });
});

describe("API 开发入口", () => {
  it("拒绝 production 运行环境，不进入装配", async () => {
    selectEnvironment.mockReturnValue({ RUNTIME_ENV: "production" });
    await import("./development-main.js");
    expect(startProcess).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
    expect(console.error).toHaveBeenCalledExactlyOnceWith("Agent Worker 开发进程启动失败");
  });

  it("development 环境就绪后输出开发进程启动日志", async () => {
    selectEnvironment.mockReturnValue({ RUNTIME_ENV: "development" });
    const handle = processHandle("ready");
    startProcess.mockResolvedValue(handle);
    await import("./development-main.js");
    expect(console.info).toHaveBeenCalledExactlyOnceWith("Agent Worker 开发进程已启动");
    expect(process.exitCode).toBeUndefined();
  });

  it("开发入口同样只容忍模型或沙箱未就绪", async () => {
    selectEnvironment.mockReturnValue({ RUNTIME_ENV: "development" });
    const handle = processHandle("waiting");
    startProcess.mockResolvedValue(handle);
    await import("./development-main.js");
    expect(handle.close).not.toHaveBeenCalled();
    expect(console.info).toHaveBeenCalledWith("Agent Worker 开发进程已启动");
  });

  it("非 Quickstart 模式下不输出启动诊断，仅输出固定文案", async () => {
    selectEnvironment.mockReturnValue({ RUNTIME_ENV: "development" });
    startProcess.mockRejectedValue(new Error("postgres://user:canary-password@db/hoox"));
    await import("./development-main.js");
    expect(console.error).toHaveBeenCalledExactlyOnceWith("Agent Worker 开发进程启动失败");
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("canary");
  });
});
