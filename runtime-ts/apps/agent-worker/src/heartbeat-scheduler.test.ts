import { isoTimestamp, runId, tenantId, threadId, workspaceId } from "@hoox/domain";
import { runEventWakeKey } from "@hoox/persistence/run-execution";
import type {
  ExecutionFence,
  ExecutionPersistencePort,
  ExecutionScope,
  FenceInspectionResult,
} from "@hoox/run-contracts";
import { describe, expect, it, vi } from "vitest";
import { computeNextHeartbeatDelayMs, HeartbeatRenewalBatcher } from "./heartbeat-scheduler.js";
import { DatabaseRunCancellation, SystemWorkerClock } from "./production-worker-runtime.js";
import { RunWorker } from "./run-worker.js";
import {
  BlockingAgentSession,
  FakeCancellationPort,
  FakeExecutionPersistence,
  FakeRecoveryMetrics,
  FakeRevisionVerifier,
  FakeSandboxRegistry,
  FakeSessionFactory,
  FakeThreadContextBodies,
  fakeSeed,
} from "./testing/fakes.js";

function testScope(tenant: string, run: string, thread = `thread-${run}`): ExecutionScope {
  return {
    tenantId: tenantId(tenant),
    threadId: threadId(thread),
    runId: runId(run),
    rootRunId: runId(run),
    workspaceId: workspaceId(`ws-${run}`),
  };
}

function testFence(
  tenant: string,
  run: string,
  expiresAt = "2026-12-15T00:00:30.000Z",
): ExecutionFence {
  const scope = testScope(tenant, run);
  return {
    scope,
    runClaim: { token: `tok-${run}`, epoch: 1, expiresAt: isoTimestamp(expiresAt) },
    workspaceLease: {
      rootRunId: scope.rootRunId,
      epoch: 1,
      expiresAt: isoTimestamp(expiresAt),
    },
  };
}

describe("按数据库时钟提前打散的心跳调度", () => {
  it("按数据库剩余租约的 1/3 提前调度，仅向更早方向打散并在进程暂停后自动缩短间隔", () => {
    const fence = testFence("tenant-a", "run-1", "2026-12-15T00:00:30.000Z");

    // 正常 30 s 剩余租约：目标 10 s，20% 提前打散落在 8..10 s 之间。
    expect(
      computeNextHeartbeatDelayMs({
        fence,
        databaseNow: "2026-12-15T00:00:00.000Z",
        leaseDurationMs: 30_000,
        heartbeatMs: 10_000,
        random: () => 0,
      }),
    ).toBe(10_000);
    expect(
      computeNextHeartbeatDelayMs({
        fence,
        databaseNow: "2026-12-15T00:00:00.000Z",
        leaseDurationMs: 30_000,
        heartbeatMs: 10_000,
        random: () => 1,
      }),
    ).toBe(8_000);

    // 模拟进程暂停或慢提交后仅剩 6 s：自动提前到 <= 2 s，不等完整 10 s。
    expect(
      computeNextHeartbeatDelayMs({
        fence,
        databaseNow: "2026-12-15T00:00:24.000Z",
        leaseDurationMs: 30_000,
        heartbeatMs: 10_000,
        random: () => 0,
      }),
    ).toBe(2_000);

    // 已到期时立刻触发紧急续租（最小 50 ms）。
    expect(
      computeNextHeartbeatDelayMs({
        fence,
        databaseNow: "2026-12-15T00:00:31.000Z",
        leaseDurationMs: 30_000,
        heartbeatMs: 10_000,
        random: () => 0,
      }),
    ).toBe(50);
  });
});

describe("同租户小批续租与回退开关", () => {
  it("同租户并发续租合批为单次调用，跨租户严格隔离；单项过期/取消单独失败不影响兄弟项", async () => {
    const singleCalls: string[] = [];
    const batchCalls: Array<{ readonly tenantId: string; readonly runIds: readonly string[] }> = [];
    const persistence: Pick<ExecutionPersistencePort, "inspectAndRenew" | "inspectAndRenewBatch"> =
      {
        async inspectAndRenew(input) {
          singleCalls.push(input.fence.scope.runId);
          return { outcome: "fence_lost" };
        },
        async inspectAndRenewBatch(input) {
          batchCalls.push({
            tenantId: input.tenantId,
            runIds: input.items.map((item) => item.fence.scope.runId),
          });
          return input.items.map((item): FenceInspectionResult => {
            if (item.fence.scope.runId === "run-expired") return { outcome: "fence_lost" };
            if (item.fence.scope.runId === "run-cancelled") return { outcome: "cancelled" };
            return {
              outcome: "active",
              fence: item.fence,
              databaseNow: isoTimestamp("2026-12-15T00:00:10.000Z"),
              run: {} as never,
              workspace: {} as never,
            };
          });
        },
      };

    const batcher = new HeartbeatRenewalBatcher(persistence, {
      enabled: true,
      maxBatchSize: 16,
      windowMs: 10,
    });
    const [rValid, rExpired, rCancelled, rOtherTenant] = await Promise.all([
      batcher.renew({ fence: testFence("tenant-a", "run-valid"), leaseDurationMs: 30_000 }),
      batcher.renew({ fence: testFence("tenant-a", "run-expired"), leaseDurationMs: 30_000 }),
      batcher.renew({ fence: testFence("tenant-a", "run-cancelled"), leaseDurationMs: 30_000 }),
      batcher.renew({ fence: testFence("tenant-b", "run-other"), leaseDurationMs: 30_000 }),
    ]);

    expect(rValid.outcome).toBe("active");
    expect(rExpired.outcome).toBe("fence_lost");
    expect(rCancelled.outcome).toBe("cancelled");
    // tenant-b 只有 1 条，直接走单条 inspectAndRenew，绝不与 tenant-a 混批。
    expect(rOtherTenant.outcome).toBe("fence_lost");
    expect(singleCalls).toEqual(["run-other"]);
    expect(batchCalls).toEqual([
      { tenantId: "tenant-a", runIds: ["run-valid", "run-expired", "run-cancelled"] },
    ]);
  });

  it("关闭批处理开关后立即回退到逐条 inspectAndRenew", async () => {
    const singleCalls: string[] = [];
    const batchSpy = vi.fn();
    const persistence: Pick<ExecutionPersistencePort, "inspectAndRenew" | "inspectAndRenewBatch"> =
      {
        async inspectAndRenew(input) {
          singleCalls.push(input.fence.scope.runId);
          return { outcome: "unavailable" };
        },
        inspectAndRenewBatch: batchSpy,
      };

    const batcher = new HeartbeatRenewalBatcher(persistence, { enabled: false });
    const results = await Promise.all([
      batcher.renew({ fence: testFence("tenant-a", "run-1"), leaseDurationMs: 30_000 }),
      batcher.renew({ fence: testFence("tenant-a", "run-2"), leaseDurationMs: 30_000 }),
    ]);
    expect(results.every((item) => item.outcome === "unavailable")).toBe(true);
    expect(singleCalls).toEqual(["run-1", "run-2"]);
    expect(batchSpy).not.toHaveBeenCalled();
  });
});

describe("通知驱动取消与有界兜底", () => {
  it("NOTIFY 仅唤醒 PG 复核而不伪造取消；心跳活跃确认跳过冗余兜底查询，漏通知仍由兜底捕获", async () => {
    vi.useFakeTimers();
    try {
      const scope = testScope("tenant-a", "run-cancel-1");
      let cancelledInDb = false;
      const probe = vi.fn(async () => cancelledInDb);
      const cancellation = new DatabaseRunCancellation(probe, 1_000, {
        wakeDriven: true,
        jitterRatio: 0,
      });

      const signal = cancellation.signalFor(scope);
      // wakeDriven 模式下不立即发起冗余首次 cancel_check。
      expect(probe).toHaveBeenCalledTimes(0);

      // 假通知或提前通知唤醒后，只信 PG 真实结果。
      cancellation.wakeByKey(runEventWakeKey(scope.tenantId, scope.runId));
      await vi.advanceTimersByTimeAsync(0);
      expect(probe).toHaveBeenCalledTimes(1);
      expect(signal.aborted).toBe(false);

      // 心跳持续确认 running：在 2.5 s 内跳过冗余兜底查询。
      await vi.advanceTimersByTimeAsync(500);
      cancellation.recordActiveCheck(scope);
      await vi.advanceTimersByTimeAsync(600);
      cancellation.recordActiveCheck(scope);
      await vi.advanceTimersByTimeAsync(600);
      expect(probe).toHaveBeenCalledTimes(1);

      // 模拟漏通知：DB 已取消且停止收到心跳确认，有界兜底在 1 s 窗口内捕获。
      cancelledInDb = true;
      await vi.advanceTimersByTimeAsync(1_200);
      expect(probe).toHaveBeenCalledTimes(2);
      expect(signal.aborted).toBe(true);
      cancellation.release(scope);
    } finally {
      vi.useRealTimers();
    }
  });

  it("真实取消通知到达后无需等待兜底间隔即刻中止", async () => {
    vi.useFakeTimers();
    try {
      const scope = testScope("tenant-a", "run-cancel-fast");
      let cancelledInDb = false;
      const probe = vi.fn(async () => cancelledInDb);
      const cancellation = new DatabaseRunCancellation(probe, 10_000, {
        wakeDriven: true,
        jitterRatio: 0,
      });

      const signal = cancellation.signalFor(scope);
      cancelledInDb = true;
      cancellation.wakeByKey(runEventWakeKey(scope.tenantId, scope.runId));
      await vi.advanceTimersByTimeAsync(0);
      expect(probe).toHaveBeenCalledTimes(1);
      expect(signal.aborted).toBe(true);
      cancellation.release(scope);
    } finally {
      vi.useRealTimers();
    }
  });

  it("监听断线重连后 wakeAll 立即补查在途 Run", async () => {
    vi.useFakeTimers();
    try {
      const scope = testScope("tenant-a", "run-reconnect");
      const probe = vi.fn(async () => true);
      const cancellation = new DatabaseRunCancellation(probe, 10_000, {
        wakeDriven: true,
        jitterRatio: 0,
      });
      const signal = cancellation.signalFor(scope);
      cancellation.wakeAll();
      await vi.advanceTimersByTimeAsync(0);
      expect(probe).toHaveBeenCalledTimes(1);
      expect(signal.aborted).toBe(true);
      cancellation.release(scope);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("RunWorker 截止时间心跳故障与旧 Attempt 栅栏收敛", () => {
  it("PG 短断后心跳在退避内恢复，并刷新取消检查活跃标记", async () => {
    const persistence = new FakeExecutionPersistence();
    const scope = persistence.addSeed(fakeSeed());
    const originalRenew = persistence.inspectAndRenew.bind(persistence);
    let renewCalls = 0;
    persistence.inspectAndRenew = async (input) => {
      renewCalls += 1;
      // 首次心跳（第 3 次 inspectAndRenew，前两次是启动 stopPoint）注入一次短暂 unavailable。
      if (renewCalls === 3) return { outcome: "unavailable" };
      return await originalRenew(input);
    };
    const activeChecks: string[] = [];
    const cancellation = new FakeCancellationPort();
    const wrappedCancellation = {
      signalFor: (s: ExecutionScope) => cancellation.signalFor(s),
      release: (s: ExecutionScope) => cancellation.release(s),
      recordActiveCheck: (s: ExecutionScope) => activeChecks.push(s.runId),
    };
    const session = new BlockingAgentSession();
    const batcher = new HeartbeatRenewalBatcher(persistence, { enabled: true, windowMs: 5 });
    const worker = new RunWorker(
      {
        persistence,
        heartbeatBatcher: batcher,
        revisions: new FakeRevisionVerifier(),
        sandboxes: new FakeSandboxRegistry(),
        orphanSandboxes: new FakeSandboxRegistry(),
        sessions: new FakeSessionFactory([session]),
        cancellation: wrappedCancellation,
        shutdownSignal: new AbortController().signal,
        clock: new SystemWorkerClock(),
        metrics: new FakeRecoveryMetrics(),
        continuityMetrics: { record: async () => undefined },
        threadContextBodies: new FakeThreadContextBodies(),
      },
      {
        workerId: "worker-fault",
        leaseDurationMs: 5_000,
        heartbeatMs: 120,
        runTimeoutMs: 10_000,
      },
    );

    const execution = worker.execute(scope);
    await vi.waitFor(() => expect(session.prompts).toHaveLength(1));
    await vi.waitFor(() => expect(renewCalls).toBeGreaterThanOrEqual(4), { timeout: 3_000 });
    expect(activeChecks.length).toBeGreaterThanOrEqual(2);

    session.emit({ type: "agent.started" });
    session.emit({ type: "message.delta", delta: "recovered" });
    session.emit({ type: "message.completed", stopReason: "stop" });
    session.emit({ type: "agent.settled" });
    session.complete();
    const result = await execution;
    expect(result.outcome).toBe("succeeded");
  });

  it("旧 Worker 租约失效（fence_lost）时立即中止且绝不提交终态", async () => {
    const persistence = new FakeExecutionPersistence();
    const scope = persistence.addSeed(fakeSeed());
    const originalRenew = persistence.inspectAndRenew.bind(persistence);
    let renewCalls = 0;
    persistence.inspectAndRenew = async (input) => {
      renewCalls += 1;
      // 启动 stopPoint 放行，进入模型等待后的第一次心跳模拟旧租约已过期/被接管。
      if (renewCalls >= 3) return { outcome: "fence_lost" };
      return await originalRenew(input);
    };
    const session = new BlockingAgentSession();
    const worker = new RunWorker(
      {
        persistence,
        revisions: new FakeRevisionVerifier(),
        sandboxes: new FakeSandboxRegistry(),
        orphanSandboxes: new FakeSandboxRegistry(),
        sessions: new FakeSessionFactory([session]),
        cancellation: new FakeCancellationPort(),
        shutdownSignal: new AbortController().signal,
        clock: new SystemWorkerClock(),
        metrics: new FakeRecoveryMetrics(),
        continuityMetrics: { record: async () => undefined },
        threadContextBodies: new FakeThreadContextBodies(),
      },
      {
        workerId: "worker-stale",
        leaseDurationMs: 5_000,
        heartbeatMs: 100,
        runTimeoutMs: 10_000,
      },
    );

    const execution = worker.execute(scope);
    await vi.waitFor(() => expect(session.prompts).toHaveLength(1));
    const result = await execution;
    expect(result.outcome).toBe("fence_lost");
    expect(persistence.record(scope).run.status).toBe("running");
  });
});
