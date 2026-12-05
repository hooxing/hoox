import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SandboxCleanupConsumer, SandboxCleanupPollingLoop } from "./sandbox-cleanup-consumer.js";
import {
  ThreadSandboxLifecycleConsumer,
  ThreadSandboxLifecyclePollingLoop,
} from "./thread-sandbox-lifecycle-consumer.js";

const tenantId = "tenant-polling-test";
const intervalMs = 100;

function cleanupLoop(interval: number) {
  const consumer = new SandboxCleanupConsumer(
    {
      claimNext: async () => undefined,
      markRemoteStarted: async () => false,
      complete: async () => false,
      unknown: async () => false,
    },
    { settle: async () => "unknown" },
    "worker-polling-test",
  );
  return { consumer, loop: new SandboxCleanupPollingLoop(consumer, tenantId, interval) };
}

function threadLifecycleLoop(interval: number) {
  const consumer = new ThreadSandboxLifecycleConsumer(
    {
      claimNext: async () => undefined,
      markRemoteStarted: async () => false,
      resolve: async () => false,
    },
    { execute: async () => "unknown", reconcile: async () => "unknown" },
    "worker-polling-test",
    210_000,
  );
  return { consumer, loop: new ThreadSandboxLifecyclePollingLoop(consumer, tenantId, interval) };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe.each([
  {
    name: "Cleanup",
    create: cleanupLoop,
    diagnostic: "cleanup 轮询间隔无效",
    failure: "Sandbox cleanup 轮询失败",
  },
  {
    name: "Thread Sandbox 生命周期",
    create: threadLifecycleLoop,
    diagnostic: "Thread Sandbox lifecycle 轮询间隔无效",
    failure: "Thread Sandbox lifecycle 轮询失败",
  },
])("$name 轮询契约", ({ create, diagnostic, failure }) => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("消费失败只输出稳定轮询类别，不输出底层错误文本", async () => {
    vi.useFakeTimers();
    const { consumer, loop } = create(intervalMs);
    vi.spyOn(consumer, "drainTenant").mockRejectedValueOnce(
      new Error("postgres://user:db-secret-canary@host/db"),
    );

    loop.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(console.error).toHaveBeenCalledExactlyOnceWith(failure);
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("canary");
    await loop.close();
  });

  it("校验轮询间隔边界并保留各入口诊断", () => {
    for (const invalid of [49, 600_001, 50.5, Number.NaN]) {
      expect(() => create(invalid)).toThrow(new TypeError(diagnostic));
    }
    expect(() => create(50)).not.toThrow();
    expect(() => create(600_000)).not.toThrow();
  });

  it("启动立即消费；重复启动或在途经过多个间隔均不重入，拒绝后下次定时仍可消费", async () => {
    vi.useFakeTimers();
    const { consumer, loop } = create(intervalMs);
    const first = Promise.withResolvers<number>();
    const drain = vi.spyOn(consumer, "drainTenant").mockReturnValueOnce(first.promise);

    loop.start();
    loop.start();
    expect(drain).toHaveBeenCalledExactlyOnceWith(tenantId);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(3 * intervalMs);
    expect(drain).toHaveBeenCalledOnce();

    first.reject(new Error("模拟单次消费失败"));
    await vi.advanceTimersByTimeAsync(intervalMs);
    expect(drain).toHaveBeenCalledTimes(2);
    expect(drain).toHaveBeenLastCalledWith(tenantId);
    await loop.close();
  });

  it("定时器不阻止进程退出；关闭先发出停止信号，再等待在途完成，之后不可重启", async () => {
    vi.useFakeTimers();
    const setInterval = vi.spyOn(globalThis, "setInterval");
    const { consumer, loop } = create(intervalMs);
    const drainResult = Promise.withResolvers<number>();
    const drain = vi.spyOn(consumer, "drainTenant").mockReturnValue(drainResult.promise);
    const stop = vi.spyOn(consumer, "close");
    const closed = vi.fn();

    loop.start();
    expect(setInterval.mock.results[0]?.value.hasRef()).toBe(false);
    const closing = loop.close().then(closed);
    expect(stop).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    loop.start();
    await vi.advanceTimersByTimeAsync(3 * intervalMs);
    expect(closed).not.toHaveBeenCalled();
    expect(drain).toHaveBeenCalledOnce();

    drainResult.resolve(0);
    await closing;
    expect(closed).toHaveBeenCalledOnce();
    loop.start();
    expect(vi.getTimerCount()).toBe(0);
    expect(drain).toHaveBeenCalledOnce();
  });
});
