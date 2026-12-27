import type {
  ThreadCreateClaim,
  ThreadSandboxLifecycleClaim,
  ThreadSandboxLifecycleResolution,
} from "@hoox/persistence/maintenance";
import { FakeSandboxGateway } from "@hoox/sandbox/testing";
import { describe, expect, it, vi } from "vitest";
import { ManagedSandboxGatewayResolver } from "./managed-sandbox-gateway.js";
import {
  ThreadSandboxLifecycleConsumer,
  ThreadSandboxLifecycleRouterResolver,
  type ThreadSandboxLifecycleStore,
} from "./thread-sandbox-lifecycle-consumer.js";

/** 测试用单 Provider 注册表：只把 FakeSandboxGateway 作为 cube 路由目标，不引入真实 Provider。 */
const cubeProviders = (gateway: FakeSandboxGateway) => ({ require: () => gateway as never });

const claim = (
  overrides: Partial<ThreadSandboxLifecycleClaim> = {},
): ThreadSandboxLifecycleClaim => ({
  tenantId: "tenant-test",
  threadId: "thread-test",
  sessionId: "thread-session-test",
  generation: 1,
  effectId: "sandbox-effect-test",
  effectKind: "pause",
  providerKey: "cube",
  providerSandboxId: "fake-1",
  mode: "execute",
  token: "sandbox-effect-claim-test",
  claimGeneration: 1,
  ...overrides,
});

class FakeStore implements ThreadSandboxLifecycleStore {
  authorizeCreateCleanup = vi.fn(async () => true);
  resolveCreate = vi.fn(async () => true);
  next: ThreadSandboxLifecycleClaim | undefined;
  remoteStarted = 0;
  resolutions: ThreadSandboxLifecycleResolution[] = [];

  async claimNext(): Promise<ThreadSandboxLifecycleClaim | undefined> {
    const result = this.next;
    this.next = undefined;
    return result;
  }

  async markRemoteStarted(): Promise<boolean> {
    this.remoteStarted += 1;
    return true;
  }

  async resolve(
    _claim: ThreadSandboxLifecycleClaim,
    resolution: ThreadSandboxLifecycleResolution,
  ): Promise<boolean> {
    this.resolutions.push(resolution);
    return true;
  }
}

describe("Thread Sandbox lifecycle consumer", () => {
  const createClaim: ThreadCreateClaim = {
    ...claim(),
    effectKind: "create",
    providerKey: "aliyun",
    attemptId: "attempt-test",
    requestId: "request-test",
    registryId: "registry-test",
    version: "profile:1",
    sandboxId: null,
    verified: false,
    remainingMs: 90_000,
    claimGeneration: 2,
  };

  it("配置读取短暂断连可重试，确定绑定缺失或网关不支持才停止", async () => {
    const resolve = vi
      .fn()
      .mockRejectedValueOnce(new Error("ECONNRESET"))
      .mockResolvedValue(undefined);
    const providers = cubeProviders(new FakeSandboxGateway());
    const managed = new ManagedSandboxGatewayResolver(
      { resolve } as never,
      providers as never,
      90_000,
    );
    const resolver = new ThreadSandboxLifecycleRouterResolver(providers, 90_000, managed);
    const authorize = vi.fn();
    expect(await resolver.reconcileCreate(createClaim, authorize)).toBe("retry");
    expect(await resolver.reconcileCreate(createClaim, authorize)).toBe("configuration");
    expect(await resolver.reconcileCreate({ ...createClaim, version: "env:test" }, authorize)).toBe(
      "configuration",
    );
    expect(authorize).not.toHaveBeenCalled();
  });

  it("配置读取与远端操作共用 20 秒上限，并受剩余租约和供应商超时限制", async () => {
    vi.useFakeTimers();
    try {
      const pending = new Promise<never>(() => {});
      const reconcileCreate = vi.fn(() => pending);
      const registry = vi.fn().mockReturnValueOnce(pending);
      const resolver = new ThreadSandboxLifecycleRouterResolver(
        cubeProviders(new FakeSandboxGateway()),
        90_000,
        { session: vi.fn(), registry },
      );
      const authorize = vi.fn();
      const stalled = resolver.reconcileCreate(createClaim, authorize);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(await stalled).toBe("retry");
      for (const [remainingMs, timeoutMs, limit] of [
        [90_000, 90_000, 20_000],
        [8000, 9000, 8000],
        [9000, 5000, 5000],
      ] as const) {
        registry.mockResolvedValueOnce({ gateway: { reconcileCreate }, timeoutMs });
        const result = resolver.reconcileCreate({ ...createClaim, remainingMs }, authorize);
        await vi.advanceTimersByTimeAsync(limit);
        expect(await result).toBe("retry");
        expect(reconcileCreate).toHaveBeenLastCalledWith(expect.anything(), authorize, limit);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("托管回收使用旧实例绑定的网关和超时，读取失败时不调用默认供应商", async () => {
    const pause = vi.fn(async () => undefined);
    const kill = vi.fn(async () => undefined);
    const connect = vi.fn(async () => ({ pause, kill }));
    const inspect = vi.fn(async () => "paused" as const);
    const session = vi.fn(async () => ({
      gateway: { connect, inspect } as never,
      timeoutMs: 45000,
    }));
    const requireProvider = vi.fn(() => {
      throw new Error("不应使用活动默认供应商");
    });
    const resolver = new ThreadSandboxLifecycleRouterResolver({ require: requireProvider }, 90000, {
      session,
      registry: vi.fn(),
    });
    const old = claim({ providerKey: "tencent-ags" });
    await expect(resolver.execute(old)).resolves.toBe("paused");
    expect(connect).toHaveBeenCalledWith(old.providerSandboxId, { timeoutMs: 45000 });
    await expect(resolver.reconcile(old)).resolves.toBe("paused");
    await expect(resolver.execute({ ...old, effectKind: "terminate" })).resolves.toBe("terminated");
    expect(kill).toHaveBeenCalledWith({ timeoutMs: 45000, ignoreNotFound: true });
    session.mockRejectedValue(new Error("配置不可用"));
    await expect(resolver.execute(old)).resolves.toBe("unknown");
    expect(requireProvider).not.toHaveBeenCalled();
    expect(connect).toHaveBeenCalledTimes(2);
  });
  it("AGS 生命周期只路由到持久 Provider，过渡态保留 unknown", async () => {
    const pause = vi.fn(async () => undefined);
    const connect = vi.fn(async () => ({ pause }));
    const inspect = vi.fn(async () => "unknown" as const);
    const requireProvider = vi.fn((key: string) => {
      if (key !== "tencent-ags") throw new Error("禁止错误 Provider 路由");
      return { connect, inspect } as never;
    });
    const resolver = new ThreadSandboxLifecycleRouterResolver({ require: requireProvider }, 1000);
    const agsClaim = claim({ providerKey: "tencent-ags", providerSandboxId: "sbi-test" });
    await expect(resolver.execute(agsClaim)).resolves.toBe("paused");
    expect(connect).toHaveBeenCalledWith("sbi-test", { timeoutMs: 1000 });
    await expect(resolver.reconcile(agsClaim)).resolves.toBe("unknown");
    expect(requireProvider).toHaveBeenCalledWith("tencent-ags");
    expect(pause).toHaveBeenCalledOnce();
  });

  it("pending pause 先写 remote marker，确认后只收敛 paused", async () => {
    const gateway = new FakeSandboxGateway();
    await gateway.create({ templateId: "fake" });
    const store = new FakeStore();
    store.next = claim();
    const consumer = new ThreadSandboxLifecycleConsumer(
      store,
      new ThreadSandboxLifecycleRouterResolver(cubeProviders(gateway), 1_000),
      "worker-test",
      30_000,
    );

    await expect(consumer.drainTenant("tenant-test")).resolves.toBe(1);
    expect(store.remoteStarted).toBe(1);
    expect(store.resolutions).toEqual(["paused"]);
    expect(await gateway.inspect("fake-1")).toBe("paused");
  });

  it("unknown 对账不重放原 effect；running 只生成新的 pause intent", async () => {
    const gateway = new FakeSandboxGateway();
    await gateway.create({ templateId: "fake" });
    const store = new FakeStore();
    store.next = claim({ mode: "reconcile" });
    const consumer = new ThreadSandboxLifecycleConsumer(
      store,
      new ThreadSandboxLifecycleRouterResolver(cubeProviders(gateway), 1_000),
      "worker-test",
      30_000,
    );

    await expect(consumer.drainTenant("tenant-test")).resolves.toBe(1);
    expect(store.remoteStarted).toBe(0);
    expect(store.resolutions).toEqual(["retry_pause"]);
    expect(await gateway.inspect("fake-1")).toBe("running");
  });

  it("terminate 对账明确 NOT_FOUND 后收敛 terminated", async () => {
    const gateway = new FakeSandboxGateway();
    const store = new FakeStore();
    store.next = claim({ mode: "reconcile", effectKind: "terminate" });
    const consumer = new ThreadSandboxLifecycleConsumer(
      store,
      new ThreadSandboxLifecycleRouterResolver(cubeProviders(gateway), 1_000),
      "worker-test",
      30_000,
    );

    await expect(consumer.drainTenant("tenant-test")).resolves.toBe(1);
    expect(store.resolutions).toEqual(["terminated"]);
  });
});
