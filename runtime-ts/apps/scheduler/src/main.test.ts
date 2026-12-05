import { EnvironmentConfigurationError } from "@hoox/process-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { startProcess, selectEnvironment, loadEnvironment } = vi.hoisted(() => ({
  startProcess: vi.fn(),
  selectEnvironment: vi.fn(),
  loadEnvironment: vi.fn(),
}));

vi.mock("./process-entry.js", () => ({
  startSchedulerProcess: startProcess,
  selectSchedulerProcessEnvironment: selectEnvironment,
}));
vi.mock("@hoox/process-runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@hoox/process-runtime")>()),
  loadDevelopmentEnvironment: loadEnvironment,
}));

const originalExitCode = process.exitCode;

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  loadEnvironment.mockResolvedValue({});
});

afterEach(() => {
  process.exitCode = originalExitCode;
  vi.restoreAllMocks();
});

describe.each([
  ["development", "开发"],
  ["production", "生产"],
])("Scheduler %s 启动失败日志", (runtimeEnvironment, label) => {
  async function runMain() {
    selectEnvironment.mockReturnValue({ RUNTIME_ENV: runtimeEnvironment });
    if (runtimeEnvironment === "development") await import("./development-main.js");
    else await import("./production-main.js");
  }

  it.each(["MISSING", "INVALID"] as const)(
    "输出 %s 的变量名与稳定分类，不输出值或堆栈",
    async (code) => {
      startProcess.mockRejectedValue(
        new EnvironmentConfigurationError([
          { code, key: "S3_SECRET_ACCESS_KEY" },
          { code, key: "S3_FORCE_PATH_STYLE" },
        ]),
      );
      await runMain();
      expect(process.exitCode).toBe(1);
      expect(console.error).toHaveBeenCalledExactlyOnceWith(
        `Scheduler ${label}进程启动失败：环境配置无效：${code}:S3_FORCE_PATH_STYLE,${code}:S3_SECRET_ACCESS_KEY`,
      );
    },
  );

  it("非配置异常仍隐藏底层错误和秘密", async () => {
    startProcess.mockRejectedValue(
      new Error("s3-secret-canary postgres://user:password@invalid/db"),
    );
    await runMain();
    expect(process.exitCode).toBe(1);
    expect(console.error).toHaveBeenCalledExactlyOnceWith(`Scheduler ${label}进程启动失败`);
  });
});

describe.each([
  ["development", "开发"],
  ["production", "生产"],
])("Scheduler %s 就绪编排", (runtimeEnvironment, label) => {
  beforeEach(() => {
    vi.spyOn(console, "info").mockImplementation(() => {});
  });

  async function runMain() {
    selectEnvironment.mockReturnValue({ RUNTIME_ENV: runtimeEnvironment });
    if (runtimeEnvironment === "development") await import("./development-main.js");
    else await import("./production-main.js");
  }

  it("仅沙箱 Provider 未就绪时保持运行并输出等待说明", async () => {
    const close = vi.fn(async () => undefined);
    startProcess.mockResolvedValue({
      readiness: async () => ({ status: "not_ready", failedChecks: ["sandbox-providers"] }),
      close,
    });
    await runMain();
    expect(close).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
    expect(console.info).toHaveBeenNthCalledWith(1, "Scheduler 等待沙箱配置；保存配置后自动就绪");
    expect(console.info).toHaveBeenNthCalledWith(2, `Scheduler ${label}进程已启动`);
  });

  it("其他检查未就绪时关闭进程并以失败退出", async () => {
    const close = vi.fn(async () => undefined);
    startProcess.mockResolvedValue({
      readiness: async () => ({ status: "not_ready", failedChecks: ["database"] }),
      close,
    });
    await runMain();
    expect(close).toHaveBeenCalledOnce();
    expect(process.exitCode).toBe(1);
    expect(console.error).toHaveBeenCalledExactlyOnceWith(`Scheduler ${label}进程启动失败`);
  });
});
