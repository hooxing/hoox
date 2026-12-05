import { EnvironmentConfigurationError } from "@hoox/process-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { startProcess, selectEnvironment, loadEnvironment } = vi.hoisted(() => ({
  startProcess: vi.fn(),
  selectEnvironment: vi.fn(),
  loadEnvironment: vi.fn(),
}));

vi.mock("./process-entry.js", () => ({
  startAdminControlApiProcess: startProcess,
  selectAdminControlApiProcessEnvironment: selectEnvironment,
}));
vi.mock("@hoox/process-runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@hoox/process-runtime")>()),
  loadDevelopmentEnvironment: loadEnvironment,
}));

const originalExitCode = process.exitCode;

function readyProcess(status: "ready" | "not_ready" = "ready") {
  return {
    readiness: vi.fn(async () =>
      status === "ready" ? { status } : { status, failedChecks: ["database"] },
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

describe.each([
  ["development", "开发"],
  ["production", "生产"],
])("Admin Control API %s 入口", (runtimeEnvironment, label) => {
  async function runMain() {
    selectEnvironment.mockReturnValue({ RUNTIME_ENV: runtimeEnvironment });
    if (runtimeEnvironment === "development") await import("./development-main.js");
    else await import("./production-main.js");
  }

  it("就绪后输出启动日志", async () => {
    const running = readyProcess();
    startProcess.mockResolvedValue(running);
    await runMain();
    expect(running.readiness).toHaveBeenCalledOnce();
    expect(console.info).toHaveBeenCalledExactlyOnceWith(`Admin Control API ${label}进程已启动`);
    expect(process.exitCode).toBeUndefined();
  });

  it("启动后未就绪时关闭进程并以失败退出", async () => {
    const running = readyProcess("not_ready");
    startProcess.mockResolvedValue(running);
    await runMain();
    expect(running.close).toHaveBeenCalledOnce();
    expect(process.exitCode).toBe(1);
    expect(console.error).toHaveBeenCalledExactlyOnceWith(`Admin Control API ${label}进程启动失败`);
  });

  it("配置错误只输出 CODE:KEY 诊断，不输出值或堆栈", async () => {
    startProcess.mockRejectedValue(
      new EnvironmentConfigurationError([{ code: "MISSING", key: "BETTER_AUTH_SECRET" }]),
    );
    await runMain();
    expect(process.exitCode).toBe(1);
    expect(console.error).toHaveBeenCalledExactlyOnceWith(
      `Admin Control API ${label}进程启动失败：环境配置无效：MISSING:BETTER_AUTH_SECRET`,
    );
  });

  it("非配置异常隐藏底层错误与凭据", async () => {
    startProcess.mockRejectedValue(new Error("postgres://user:canary-password@db/hoox"));
    await runMain();
    expect(process.exitCode).toBe(1);
    expect(console.error).toHaveBeenCalledExactlyOnceWith(`Admin Control API ${label}进程启动失败`);
  });
});
