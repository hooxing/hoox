import type {
  PgClaimedRunDispatch,
  PgClaimedWorkerTenantAssignment,
} from "@hoox/persistence/run-execution";
import { describe, expect, it, vi } from "vitest";
import { AgentWorkerPollingLoop } from "./production-worker-runtime.js";
import { TenantFairnessScheduler } from "./tenant-fairness.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function assignment(
  tenantId: string,
  options?: { readonly recovered?: boolean; readonly generation?: number },
): PgClaimedWorkerTenantAssignment {
  return Object.freeze({
    tenantId,
    generation: options?.generation ?? 1,
    claimToken: `claim-${tenantId}`,
    workerId: "worker-fairness",
    ...(options?.recovered === true ? { recovered: true } : {}),
  });
}

function dispatchClaim(tenantId: string, runSuffix: string): PgClaimedRunDispatch {
  return Object.freeze({
    outboxId: `outbox-${tenantId}-${runSuffix}`,
    generation: 1,
    claimToken: `token-${tenantId}-${runSuffix}`,
    scope: {
      tenantId,
      threadId: `thread-${tenantId}-${runSuffix}`,
      runId: `run-${tenantId}-${runSuffix}`,
      rootRunId: `run-${tenantId}-${runSuffix}`,
      workspaceId: `workspace-${tenantId}-${runSuffix}`,
    },
  });
}

describe("TenantFairnessScheduler", () => {
  it("按恢复优先与最少最近服务顺序排列租户", () => {
    const scheduler = new TenantFairnessScheduler();
    const a = assignment("tenant-a");
    const b = assignment("tenant-b");
    const c = assignment("tenant-c");
    const dRecovered = assignment("tenant-d", { recovered: true });

    // 初次均未服务过时，recovered 优先，其余保持原序。
    expect(scheduler.orderAssignments([a, b, c, dRecovered]).map((x) => x.tenantId)).toEqual([
      "tenant-d",
      "tenant-a",
      "tenant-b",
      "tenant-c",
    ]);

    // A、B 已被服务后，未服务的 C 排在前面，A 在 B 前面。
    scheduler.markServed("tenant-a");
    scheduler.markServed("tenant-b");
    expect(scheduler.orderAssignments([a, b, c]).map((x) => x.tenantId)).toEqual([
      "tenant-c",
      "tenant-a",
      "tenant-b",
    ]);

    // 被中断的 B 标记恢复优先后，即使刚刚被服务过仍排在最前。
    scheduler.markRecoveryPriority("tenant-b");
    expect(scheduler.orderAssignments([a, b, c]).map((x) => x.tenantId)).toEqual([
      "tenant-b",
      "tenant-c",
      "tenant-a",
    ]);

    // B 恢复并被服务后，恢复标记自动清除，回到正常轮转尾端。
    scheduler.markServed("tenant-b");
    expect(scheduler.orderAssignments([a, b, c]).map((x) => x.tenantId)).toEqual([
      "tenant-c",
      "tenant-a",
      "tenant-b",
    ]);
  });

  it("首轮公平预算限制多租户单轮领取，单租户直达批量上限，空闲槽位由二轮注水借用", () => {
    const scheduler = new TenantFairnessScheduler();

    // 单租户：直接给予批量上限，避免无谓二次查询。
    expect(
      scheduler.computePass1Budgets({
        tenantCount: 1,
        availableRunSlots: 20,
        perTenantClaimLimit: 4,
        dispatchClaimBatchSize: 12,
      }),
    ).toEqual([12]);

    // 多租户且槽位充裕：每租户封顶于 perTenantClaimLimit。
    expect(
      scheduler.computePass1Budgets({
        tenantCount: 3,
        availableRunSlots: 20,
        perTenantClaimLimit: 4,
        dispatchClaimBatchSize: 25,
      }),
    ).toEqual([4, 4, 4]);

    // 活跃租户多于空闲槽位：前 availableRunSlots 个各得 1 槽，其余为 0。
    expect(
      scheduler.computePass1Budgets({
        tenantCount: 4,
        availableRunSlots: 2,
        perTenantClaimLimit: 4,
        dispatchClaimBatchSize: 25,
      }),
    ).toEqual([1, 1, 0, 0]);

    // 二轮注水借用：按剩余容量公平分配空闲槽位，受各自 dispatchClaimBatchSize 约束。
    expect(
      scheduler.computeBorrowBudgets({
        hungry: [{ alreadyClaimed: 8 }, { alreadyClaimed: 4 }],
        remainingRunSlots: 10,
        dispatchClaimBatchSize: 10,
      }),
    ).toEqual([2, 6]);
  });
});

describe("AgentWorkerPollingLoop 租户公平与恢复优先", () => {
  it("高流量与低流量租户同时到达时：低流量首轮即获槽，高流量二轮借用剩余空闲额度", async () => {
    const queues = new Map<string, PgClaimedRunDispatch[]>([
      [
        "tenant-heavy",
        Array.from({ length: 12 }, (_, index) => dispatchClaim("tenant-heavy", `${index + 1}`)),
      ],
      ["tenant-light", [dispatchClaim("tenant-light", "1")]],
    ]);
    let batchClaimed = false;
    const settled: string[] = [];
    const startedRuns: string[] = [];
    const release = deferred<void>();
    const claimCalls: Array<{ readonly tenantId: string; readonly limit: number }> = [];

    const loop = new AgentWorkerPollingLoop(
      {
        claim: async () => undefined,
        claimBatch: async () => {
          if (batchClaimed) return [];
          batchClaimed = true;
          return [assignment("tenant-heavy"), assignment("tenant-light")];
        },
        settle: async (item) => {
          settled.push(item.tenantId);
          return true;
        },
      },
      {
        claim: async ({ tenantId, limit }) => {
          claimCalls.push({ tenantId, limit });
          const pending = queues.get(tenantId) ?? [];
          return pending.splice(0, limit);
        },
        acknowledge: async () => undefined,
      },
      {
        execute: async (scope) => {
          startedRuns.push(`${scope.tenantId}:${scope.runId}`);
          await release.promise;
          return { outcome: "succeeded" };
        },
      },
      {
        workerId: "worker-fairness",
        pollIntervalMs: 10,
        tenantAssignmentLeaseMs: 30_000,
        dispatchLeaseMs: 30_000,
        concurrencySettings: { workerMaxConcurrentRuns: 8, userMaxConcurrentRunsPerTenant: 10 },
        dispatchClaimBatchSize: 10,
        perTenantClaimLimit: 2,
      },
    );

    loop.start();
    try {
      await vi.waitFor(() => expect(startedRuns).toHaveLength(8));
      // 低流量租户首轮直接拿到它的 1 条 Run，不排队等待高流量租户。
      expect(startedRuns.filter((run) => run.startsWith("tenant-light:"))).toHaveLength(1);
      // 高流量租户首轮领 2 条，二轮借用剩余 5 条空闲槽位，8/8 槽位全部用满（work-conserving）。
      expect(startedRuns.filter((run) => run.startsWith("tenant-heavy:"))).toHaveLength(7);
      expect(claimCalls).toContainEqual({ tenantId: "tenant-heavy", limit: 2 });
      expect(claimCalls).toContainEqual({ tenantId: "tenant-light", limit: 2 });
      expect(claimCalls).toContainEqual({ tenantId: "tenant-heavy", limit: 5 });
      expect(settled.sort()).toEqual(["tenant-heavy", "tenant-light"]);
    } finally {
      release.resolve();
      await loop.close();
    }
  });

  it("活跃租户多于空闲槽位时跨轮次轮转，不饿死靠后租户", async () => {
    const tenants = ["tenant-1", "tenant-2", "tenant-3", "tenant-4"];
    const queues = new Map<string, PgClaimedRunDispatch[]>(
      tenants.map((tenantId) => [
        tenantId,
        [dispatchClaim(tenantId, "r1"), dispatchClaim(tenantId, "r2")],
      ]),
    );
    const wave1Release = deferred<void>();
    const wave2Release = deferred<void>();
    const servedOrder: string[] = [];

    const loop = new AgentWorkerPollingLoop(
      {
        claim: async () => undefined,
        claimBatch: async () =>
          tenants
            .filter((tenantId) => (queues.get(tenantId)?.length ?? 0) > 0)
            .map((tenantId) => assignment(tenantId)),
        settle: async () => true,
      },
      {
        claim: async ({ tenantId, limit }) => {
          const pending = queues.get(tenantId) ?? [];
          return pending.splice(0, limit);
        },
        acknowledge: async () => undefined,
      },
      {
        execute: async (scope) => {
          const index = servedOrder.length;
          servedOrder.push(scope.tenantId);
          if (index < 2) await wave1Release.promise;
          else await wave2Release.promise;
          return { outcome: "succeeded" };
        },
      },
      {
        workerId: "worker-rr",
        pollIntervalMs: 10,
        tenantAssignmentLeaseMs: 30_000,
        dispatchLeaseMs: 30_000,
        concurrencySettings: { workerMaxConcurrentRuns: 2, userMaxConcurrentRunsPerTenant: 2 },
        perTenantClaimLimit: 2,
        tenantMaintenanceLimit: 4,
        maintenance: async () => undefined,
      },
    );

    loop.start();
    try {
      await vi.waitFor(() => expect(servedOrder).toHaveLength(2));
      expect(servedOrder.slice(0, 2).sort()).toEqual(["tenant-1", "tenant-2"]);

      wave1Release.resolve();
      await vi.waitFor(() => expect(servedOrder).toHaveLength(4));
      // 第二波轮转到尚未服务过的 tenant-3、tenant-4，而非重复服务 tenant-1、tenant-2。
      expect(servedOrder.slice(2, 4).sort()).toEqual(["tenant-3", "tenant-4"]);
    } finally {
      wave1Release.resolve();
      wave2Release.resolve();
      await loop.close();
    }
  });

  it("故障过期租约或中断恢复租户在仅剩单槽时优先于新租户获得执行", async () => {
    const queues = new Map<string, PgClaimedRunDispatch[]>([
      ["tenant-fresh", [dispatchClaim("tenant-fresh", "1")]],
      ["tenant-interrupted", [dispatchClaim("tenant-interrupted", "1")]],
      ["tenant-expired", [dispatchClaim("tenant-expired", "1")]],
    ]);
    let interruptedOnce = false;
    const executed: string[] = [];
    const secondRunStarted = deferred<void>();
    const releaseAll = deferred<void>();
    let phase: "interrupt" | "recover" | "done" = "interrupt";

    const loop = new AgentWorkerPollingLoop(
      {
        claim: async () => undefined,
        claimBatch: async () => {
          if (phase === "interrupt") {
            phase = "recover";
            return [assignment("tenant-interrupted")];
          }
          if (phase === "recover") {
            if (!interruptedOnce) return [];
            phase = "done";
            // 同时返回普通新租户、此前被中断的租户以及过期重领租户。
            return [
              assignment("tenant-fresh"),
              assignment("tenant-interrupted"),
              assignment("tenant-expired", { recovered: true }),
            ];
          }
          return [];
        },
        settle: async () => true,
      },
      {
        claim: async ({ tenantId, limit }) => {
          const pending = queues.get(tenantId) ?? [];
          return pending.splice(0, limit);
        },
        acknowledge: async () => undefined,
      },
      {
        execute: async (scope) => {
          executed.push(scope.tenantId);
          if (!interruptedOnce && scope.tenantId === "tenant-interrupted") {
            interruptedOnce = true;
            // 把被中断的 Run 放回队列，模拟 defer 后重领。
            queues.get("tenant-interrupted")?.push(dispatchClaim("tenant-interrupted", "retry"));
            return { outcome: "interrupted", code: "PROTOCOL" };
          }
          secondRunStarted.resolve();
          await releaseAll.promise;
          return { outcome: "succeeded" };
        },
      },
      {
        workerId: "worker-recovery",
        pollIntervalMs: 10,
        tenantAssignmentLeaseMs: 30_000,
        dispatchLeaseMs: 30_000,
        concurrencySettings: { workerMaxConcurrentRuns: 1, userMaxConcurrentRunsPerTenant: 2 },
        tenantMaintenanceLimit: 4,
        maintenance: async () => undefined,
      },
    );

    loop.start();
    try {
      await secondRunStarted.promise;
      // 仅剩 1 槽且 tenant-fresh、tenant-interrupted、tenant-expired 同时到达时，
      // 恢复优先级的 tenant-expired（未服务过的 recovered）领先于刚服务过的 tenant-interrupted 和新租户 tenant-fresh。
      expect(executed).toEqual(["tenant-interrupted", "tenant-expired"]);
    } finally {
      releaseAll.resolve();
      await loop.close();
    }
  });
});
