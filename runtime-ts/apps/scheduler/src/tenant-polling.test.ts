import { type ThreadTitleGenerator, ThreadTitleGenerationConsumer } from "@hoox/thread-title";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TenantPollingLoop } from "./tenant-polling.js";

const tenants = ["tenant-personal-a", "tenant-personal-b", "tenant-team"] as const;
const [tenantId] = tenants;
const intervalMs = 100;

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe.each([
  {
    name: "Cleanup",
    diagnostic: "cleanup 轮询间隔无效",
    label: "Sandbox cleanup 轮询",
  },
  {
    name: "Thread Sandbox 生命周期",
    diagnostic: "Thread Sandbox lifecycle 轮询间隔无效",
    label: "Thread Sandbox lifecycle 轮询",
  },
  {
    name: "Thread 标题生成",
    diagnostic: "标题轮询间隔无效",
    label: "Thread 标题生成轮询",
  },
])("$name 轮询契约", ({ diagnostic, label }) => {
  function create(interval: number, ids: readonly string[] = [tenantId]) {
    const consumer = { drainTenant: async (_tenant: string) => 0, close: async () => {} };
    const list = vi.fn(async () => ids);
    const loop = new TenantPollingLoop(consumer, list, interval, diagnostic, label);
    return { consumer, list, loop };
  }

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
    expect(console.error).toHaveBeenCalledExactlyOnceWith(`${label}失败`);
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
    await vi.advanceTimersByTimeAsync(0);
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

  it("目录失败后重试，每轮只领取一次并跳过失败租户，下一轮重新读取目录", async () => {
    vi.useFakeTimers();
    const { consumer, list, loop } = create(intervalMs, tenants);
    list.mockRejectedValueOnce(new Error("目录不可用 directory-canary"));
    const drain = vi.spyOn(consumer, "drainTenant").mockResolvedValue(1);
    drain.mockRejectedValueOnce(new Error("首个租户暂时不可用"));

    loop.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(drain).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledExactlyOnceWith(`${label}读取租户目录失败`);
    await vi.advanceTimersByTimeAsync(intervalMs);
    expect(drain.mock.calls.flat()).toEqual(tenants);
    list.mockResolvedValueOnce([...tenants, "tenant-new"]);
    await vi.advanceTimersByTimeAsync(intervalMs);
    expect(drain.mock.calls.flat()).toEqual([...tenants, ...tenants, "tenant-new"]);
    await loop.close();
  });

  it("定时器不阻止进程退出；关闭先发出停止信号，再等待在途完成，之后不可重启", async () => {
    vi.useFakeTimers();
    const setInterval = vi.spyOn(globalThis, "setInterval");
    const { consumer, loop } = create(intervalMs, tenants);
    const drainResult = Promise.withResolvers<number>();
    const drain = vi.spyOn(consumer, "drainTenant").mockReturnValue(drainResult.promise);
    const stop = vi.spyOn(consumer, "close");
    const closed = vi.fn();

    loop.start();
    await vi.advanceTimersByTimeAsync(0);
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

it("标题轮询每轮只解析一次全局配置；读取失败不领取，下一轮重新解析", async () => {
  vi.useFakeTimers();
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const store = { claimNext: vi.fn(async () => undefined), complete: vi.fn(), fail: vi.fn() };
  const resolve = vi.fn<() => Promise<ThreadTitleGenerator | undefined>>(async () => undefined);
  resolve.mockRejectedValueOnce(new Error("title-confidential-canary"));
  resolve.mockResolvedValueOnce({ generate: vi.fn() });
  const consumer = new ThreadTitleGenerationConsumer(
    store,
    undefined,
    "titles",
    60_000,
    3,
    5_000,
    resolve,
  );
  const label = "Thread 标题生成轮询";
  const loop = new TenantPollingLoop(
    consumer,
    async () => tenants,
    intervalMs,
    "标题轮询间隔无效",
    label,
  );

  loop.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(resolve).toHaveBeenCalledOnce();
  expect(store.claimNext).not.toHaveBeenCalled();
  expect(log).toHaveBeenCalledExactlyOnceWith(`${label}准备失败`);

  await vi.advanceTimersByTimeAsync(intervalMs);
  expect(resolve).toHaveBeenCalledTimes(2);
  expect(store.claimNext.mock.calls).toEqual(
    tenants.map((id) => [{ tenantId: id, workerId: "titles", leaseMs: 60_000 }]),
  );

  await vi.advanceTimersByTimeAsync(intervalMs);
  expect(resolve).toHaveBeenCalledTimes(3);
  expect(store.claimNext).toHaveBeenCalledTimes(tenants.length);
  await loop.close();
});
