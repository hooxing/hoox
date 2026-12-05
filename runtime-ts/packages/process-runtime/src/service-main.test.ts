import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EnvironmentConfigurationError } from "./environment.js";
import { runServiceProcessMain } from "./service-main.js";
import type { ReadinessStatus, RunningServiceProcess } from "./service-process.js";

function running(readiness: ReadinessStatus, close = vi.fn(async () => undefined)) {
  return {
    lifecycle: {} as RunningServiceProcess["lifecycle"],
    liveness: () => ({ status: "live" as const }),
    readiness: vi.fn(async () => readiness),
    close,
  } satisfies RunningServiceProcess;
}

const originalExitCode = process.exitCode;

beforeEach(() => {
  process.exitCode = undefined;
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
});

afterEach(() => {
  process.exitCode = originalExitCode;
  vi.restoreAllMocks();
});

describe("服务进程统一启动编排", () => {
  it("就绪后输出启动完成日志，不设置失败退出码", async () => {
    const handle = running({ status: "ready" });
    await runServiceProcessMain({ label: "API 生产进程", start: async () => handle });
    expect(console.info).toHaveBeenCalledExactlyOnceWith("API 生产进程已启动");
    expect(handle.readiness).toHaveBeenCalledOnce();
    expect(process.exitCode).toBeUndefined();
  });

  it("未就绪且不在容忍清单中时关闭资源并以失败退出，不报告已启动", async () => {
    const close = vi.fn(async () => undefined);
    await runServiceProcessMain({
      label: "API 生产进程",
      tolerableNotReadyChecks: ["sandbox"],
      start: async () =>
        running({ status: "not_ready", failedChecks: ["database", "sandbox"] }, close),
    });
    expect(close).toHaveBeenCalledOnce();
    expect(process.exitCode).toBe(1);
    expect(console.error).toHaveBeenCalledExactlyOnceWith("API 生产进程启动失败");
    expect(console.info).not.toHaveBeenCalled();
  });

  it("未就绪但没有任何失败检查时不得报告已启动", async () => {
    const close = vi.fn(async () => undefined);
    await runServiceProcessMain({
      label: "API 生产进程",
      tolerableNotReadyChecks: ["sandbox"],
      start: async () => running({ status: "not_ready", failedChecks: [] }, close),
    });
    expect(close).toHaveBeenCalledOnce();
    expect(process.exitCode).toBe(1);
    expect(console.info).not.toHaveBeenCalled();
  });

  it("只有容忍清单内的检查未就绪时保持运行并输出等待说明", async () => {
    const close = vi.fn(async () => undefined);
    await runServiceProcessMain({
      label: "Scheduler 生产进程",
      tolerableNotReadyChecks: ["sandbox-providers"],
      waitingMessage: "Scheduler 等待沙箱配置",
      start: async () =>
        running({ status: "not_ready", failedChecks: ["sandbox-providers"] }, close),
    });
    expect(close).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
    expect(console.info).toHaveBeenNthCalledWith(1, "Scheduler 等待沙箱配置");
    expect(console.info).toHaveBeenNthCalledWith(2, "Scheduler 生产进程已启动");
  });

  it("环境配置错误只输出 CODE:KEY，不输出底层值", async () => {
    await runServiceProcessMain({
      label: "Scheduler 生产进程",
      start: async () => {
        throw new EnvironmentConfigurationError([
          { code: "INVALID", key: "S3_FORCE_PATH_STYLE" },
          { code: "MISSING", key: "S3_SECRET_ACCESS_KEY" },
        ]);
      },
    });
    expect(console.error).toHaveBeenCalledExactlyOnceWith(
      "Scheduler 生产进程启动失败：环境配置无效：INVALID:S3_FORCE_PATH_STYLE,MISSING:S3_SECRET_ACCESS_KEY",
    );
    expect(process.exitCode).toBe(1);
  });

  it("非配置异常隐藏底层消息，并把诊断交给调用方脱敏处理", async () => {
    const onStartupFailure = vi.fn();
    const cause = new Error("postgres://user:password@db/hoox");
    await runServiceProcessMain({
      label: "API 开发进程",
      start: async () => {
        throw cause;
      },
      onStartupFailure,
    });
    expect(console.error).toHaveBeenCalledExactlyOnceWith("API 开发进程启动失败");
    expect(onStartupFailure).toHaveBeenCalledExactlyOnceWith(cause);
    expect(process.exitCode).toBe(1);
  });

  it("关闭失败回调只输出稳定类别", async () => {
    await runServiceProcessMain({
      label: "Agent Worker 生产进程",
      start: async (onShutdownFailure) => {
        onShutdownFailure();
        return running({ status: "ready" });
      },
    });
    expect(console.error).toHaveBeenCalledExactlyOnceWith("Agent Worker 生产进程关闭失败");
    expect(console.info).toHaveBeenCalledWith("Agent Worker 生产进程已启动");
  });

  it("未就绪路径中关闭资源再次失败也不会覆盖稳定的启动失败日志", async () => {
    await runServiceProcessMain({
      label: "API 生产进程",
      start: async () =>
        running(
          { status: "not_ready", failedChecks: ["database"] },
          vi.fn(async () => {
            throw new Error("driver-secret-canary");
          }),
        ),
    });
    expect(console.error).toHaveBeenCalledExactlyOnceWith("API 生产进程启动失败");
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("secret-canary");
  });
});
