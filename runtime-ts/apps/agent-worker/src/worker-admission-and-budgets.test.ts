import { channel, subscribe, unsubscribe } from "node:diagnostics_channel";
import { describe, expect, it, vi } from "vitest";
import { ConcurrencyBudget } from "./concurrency-budget.js";
import { AgentWorkerPollingLoop } from "./production-worker-runtime.js";
import { RunWorker } from "./run-worker.js";
import {
  BlockingAgentSession,
  FakeCancellationPort,
  FakeClock,
  FakeExecutionPersistence,
  FakeRecoveryMetrics,
  FakeRevisionVerifier,
  FakeSandboxRegistry,
  FakeSessionFactory,
  FakeThreadContextBodies,
  fakeSeed,
} from "./testing/fakes.js";
import {
  type AdmissionMetricsSample,
  detectContainerMemoryLimitBytes,
  WorkerAdmissionController,
} from "./worker-admission.js";

describe("独立并发预算与模型等待释放", () => {
  it("并发预算按 FIFO 排队，且等待中中止不泄漏额度", async () => {
    const budget = new ConcurrencyBudget(1, "test");
    const releaseFirst = await budget.acquire();
    expect(budget.used).toBe(1);

    const aborted = new AbortController();
    const cancelledWait = budget.acquire(aborted.signal);
    const order: string[] = [];
    const secondWait = budget.acquire().then((release) => {
      order.push("second");
      return release;
    });
    expect(budget.queued).toBe(2);

    aborted.abort(new Error("cancelled"));
    await expect(cancelledWait).rejects.toThrow("cancelled");
    expect(budget.queued).toBe(1);

    releaseFirst();
    const releaseSecond = await secondWait;
    expect(order).toEqual(["second"]);
    expect(budget.used).toBe(1);

    releaseSecond();
    expect(budget.used).toBe(0);
    expect(budget.queued).toBe(0);
  });

  it("Run 等待模型期间释放启动与工具执行预算，仅保留 Session 与逻辑槽", async () => {
    const startupBudget = new ConcurrencyBudget(1, "startup");
    const toolBudget = new ConcurrencyBudget(1, "tool");
    const sandboxBudget = new ConcurrencyBudget(1, "sandbox");
    const persistence = new FakeExecutionPersistence();
    const scope = persistence.addSeed(fakeSeed());
    const session = new BlockingAgentSession();
    const sessions = new FakeSessionFactory([session]);
    const worker = new RunWorker(
      {
        persistence,
        revisions: new FakeRevisionVerifier(),
        sandboxes: new FakeSandboxRegistry(),
        orphanSandboxes: new FakeSandboxRegistry(),
        sessions,
        cancellation: new FakeCancellationPort(),
        shutdownSignal: new AbortController().signal,
        clock: new FakeClock(),
        metrics: new FakeRecoveryMetrics(),
        continuityMetrics: { record: async () => undefined },
        threadContextBodies: new FakeThreadContextBodies(),
        concurrencyBudgets: {
          startup: startupBudget,
          sandboxPrepare: sandboxBudget,
          toolExecution: toolBudget,
        },
      },
      {
        workerId: "worker-budget",
        leaseDurationMs: 30_000,
        heartbeatMs: 10_000,
        runTimeoutMs: 60_000,
      },
    );

    const execution = worker.execute(scope);
    await vi.waitFor(() => expect(session.prompts).toHaveLength(1));

    // 已进入模型等待：启动、沙箱准备和工具预算必须全部释放为 0。
    expect(startupBudget.used).toBe(0);
    expect(sandboxBudget.used).toBe(0);
    expect(toolBudget.used).toBe(0);

    // 工具调用开始并申请外部副作用许可时占用工具执行预算，tool.completed 到达后立即释放。
    session.emit({ type: "agent.started" });
    session.emit({ type: "tool.started", callId: "call-1", name: "exec_command" });
    const authorize = sessions.toolAuthorizers[0];
    expect(authorize).toBeDefined();
    await authorize?.({
      callId: "call-1",
      toolName: "exec_command",
      argsDigest: "a".repeat(64) as never,
    });
    expect(toolBudget.used).toBe(1);

    session.emit({
      type: "tool.completed",
      callId: "call-1",
      name: "exec_command",
      isError: false,
    });
    expect(toolBudget.used).toBe(0);

    session.emit({ type: "message.delta", delta: "done" });
    session.emit({ type: "message.completed", stopReason: "stop" });
    session.emit({ type: "agent.settled" });
    session.complete();
    const result = await execution;
    expect(result.outcome).toBe("succeeded");
    expect(startupBudget.used).toBe(0);
    expect(toolBudget.used).toBe(0);
  });
});

describe("基于负载与容器内存边界的滞回准入控制", () => {
  it("读取容器 cgroup v2/v1 内存上限并忽略无限制哨兵值", () => {
    expect(
      detectContainerMemoryLimitBytes((path) =>
        path === "/sys/fs/cgroup/memory.max" ? "2147483648\n" : "",
      ),
    ).toBe(2_147_483_648);
    expect(
      detectContainerMemoryLimitBytes((path) =>
        path === "/sys/fs/cgroup/memory.max"
          ? "max\n"
          : path === "/sys/fs/cgroup/memory/memory.limit_in_bytes"
            ? "1073741824\n"
            : "",
      ),
    ).toBe(1_073_741_824);
    expect(
      detectContainerMemoryLimitBytes((path) =>
        path === "/sys/fs/cgroup/memory.max" ? "9223372036854771712\n" : "max\n",
      ),
    ).toBeUndefined();
  });

  it("单 Run 大对象导致 RSS/heap 超限或事件循环/PG 池拥塞时暂停新领取，并按滞回恢复", () => {
    const events: Array<Record<string, unknown>> = [];
    const listener = (message: unknown) => {
      const event = message as Record<string, unknown>;
      if (event.kind === "admission") events.push(event);
    };
    subscribe("hoox.worker.observation", listener);

    let metrics: AdmissionMetricsSample = {
      rssBytes: 400 * 1024 * 1024,
      heapUsedBytes: 200 * 1024 * 1024,
      eventLoopDelayP99Ms: 20,
      poolWaitingCount: 0,
      poolQueuedAcquireMs: 0,
    };
    const controller = new WorkerAdmissionController({
      maxRssBytes: 700 * 1024 * 1024,
      maxHeapBytes: 500 * 1024 * 1024,
      maxEventLoopDelayP99Ms: 200,
      maxPoolWaitingCount: 8,
      maxPoolQueuedAcquireMs: 200,
      sampleMetrics: () => metrics,
    });
    try {
      expect(controller.evaluate().admitting).toBe(true);

      // 单 Run 分配大对象突破 RSS 上限（700 MiB）
      metrics = { ...metrics, rssBytes: 720 * 1024 * 1024 };
      const throttled = controller.evaluate();
      expect(throttled.admitting).toBe(false);
      expect(throttled.reasons).toEqual(["rss"]);

      // 略低于 700 MiB 但仍高于 85% 滞回低水位（595 MiB）时继续限流
      metrics = { ...metrics, rssBytes: 650 * 1024 * 1024 };
      expect(controller.evaluate().admitting).toBe(false);

      // 回落至低水位以下后恢复领取
      metrics = { ...metrics, rssBytes: 580 * 1024 * 1024 };
      expect(controller.evaluate().admitting).toBe(true);

      // 事件循环延迟与 PG 池排队触发限流
      metrics = { ...metrics, eventLoopDelayP99Ms: 260, poolWaitingCount: 10 };
      const overloaded = controller.evaluate();
      expect(overloaded.admitting).toBe(false);
      expect(overloaded.reasons).toEqual(["event_loop_delay", "pool_waiters"]);

      // 延迟仍高于 50% 低水位（100 ms）时继续限流
      metrics = { ...metrics, eventLoopDelayP99Ms: 120, poolWaitingCount: 2 };
      expect(controller.evaluate().admitting).toBe(false);

      metrics = { ...metrics, eventLoopDelayP99Ms: 80, poolWaitingCount: 2 };
      expect(controller.evaluate().admitting).toBe(true);

      expect(events.map((item) => item.admitting)).toEqual([false, true, false, true]);
    } finally {
      unsubscribe("hoox.worker.observation", listener);
      controller.close();
    }
  });

  it("单次 PG 池排队毛刺不会因后续低延迟排队被永久锁死在限流状态", async () => {
    vi.useFakeTimers();
    const poolChannel = channel("hoox.postgres.pool");
    const controller = new WorkerAdmissionController({
      maxRssBytes: null,
      maxHeapBytes: null,
      maxEventLoopDelayP99Ms: 10_000,
      maxPoolWaitingCount: 32,
      maxPoolQueuedAcquireMs: 250,
      poolApplicationName: "hoox-admission-decay-test",
      readPoolWaitingCount: () => 0,
    });
    try {
      poolChannel.publish({
        name: "hoox-admission-decay-test",
        queued: true,
        durationMs: 300,
      });
      expect(controller.evaluate().admitting).toBe(false);

      // 持续出现 1 ms 的轻度排队不应刷新旧 300 ms 峰值；超过 2 秒滑窗后自动恢复。
      vi.advanceTimersByTime(1_000);
      poolChannel.publish({
        name: "hoox-admission-decay-test",
        queued: true,
        durationMs: 1,
      });
      vi.advanceTimersByTime(1_100);
      poolChannel.publish({
        name: "hoox-admission-decay-test",
        queued: true,
        durationMs: 1,
      });
      expect(controller.evaluate().admitting).toBe(true);
    } finally {
      controller.close();
      vi.useRealTimers();
    }
  });
});

describe("调度器 200 槽显式档位、批量解耦与热降档排空", () => {
  it("200 槽显式档位解耦 PG 领取批量，热降档和负载准入暂停新领取并自然排空", async () => {
    let settings = { workerMaxConcurrentRuns: 200, userMaxConcurrentRunsPerTenant: 2 };
    let admitting = true;
    const claimLimits: number[] = [];
    const batchLimits: number[] = [];
    const inFlight: Array<() => void> = [];
    let nextRun = 0;

    const loop = new AgentWorkerPollingLoop(
      {
        async claimBatch(input) {
          batchLimits.push(input.limit);
          return [
            {
              tenantId: "tenant-a",
              generation: 1,
              claimToken: "tok-1",
              workerId: input.workerId,
            },
          ];
        },
        async claim() {
          return undefined;
        },
        async settle() {
          return true;
        },
      },
      {
        async claim(input) {
          claimLimits.push(input.limit);
          if (nextRun >= 4) return [];
          const count = Math.min(2, input.limit);
          return Array.from({ length: count }, () => {
            const id = `run-${++nextRun}`;
            return {
              outboxId: `out-${id}`,
              generation: 1,
              claimToken: `ct-${id}`,
              scope: {
                tenantId: input.tenantId,
                runId: id,
                threadId: `thread-${id}`,
                workspaceId: `ws-${id}`,
                rootRunId: id,
              },
            };
          });
        },
        async acknowledge() {},
      },
      {
        async execute() {
          await new Promise<void>((resolve) => {
            inFlight.push(resolve);
          });
          return { outcome: "succeeded" };
        },
      },
      {
        workerId: "worker-200",
        pollIntervalMs: 10,
        tenantAssignmentLeaseMs: 30_000,
        dispatchLeaseMs: 30_000,
        concurrencySettings: settings,
        dispatchClaimBatchSize: 25,
        tenantMaintenanceLimit: 4,
        resolveConcurrencySettings: async () => settings,
        canAdmit: () => admitting,
      },
    );

    loop.start();
    try {
      await vi.waitFor(() => expect(inFlight.length).toBe(4));
      // 200 空闲槽位时，单次 PG 领取批量被解耦并限制在 25 以内（绝不超过 100）。
      expect(batchLimits[0]).toBe(25);
      expect(claimLimits.every((limit) => limit <= 25)).toBe(true);

      // 热降档到 2 槽：在途 4 条不中断，且停止新领取直到排空至低于新上限。
      settings = { workerMaxConcurrentRuns: 2, userMaxConcurrentRunsPerTenant: 2 };
      const claimsBeforeDownscale = claimLimits.length;
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect(claimLimits.length).toBe(claimsBeforeDownscale);

      // 负载准入关闭时同样不领取新任务。
      admitting = false;
      while (inFlight.length > 0) inFlight.shift()?.();
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect(claimLimits.length).toBe(claimsBeforeDownscale);

      // 恢复准入后立即继续领取。
      admitting = true;
      await vi.waitFor(() => expect(claimLimits.length).toBeGreaterThan(claimsBeforeDownscale));
    } finally {
      while (inFlight.length > 0) inFlight.shift()?.();
      await loop.close();
    }
  });
});
