import type { ExecutionPhaseTiming } from "@hoox/domain";
import type {
  PgClaimedRunDispatch,
  PgClaimedWorkerTenantAssignment,
} from "@hoox/persistence/run-execution";
import type { ExecutionScope, SandboxSessionRef } from "@hoox/run-contracts";
import {
  SandboxCreateUnknownError,
  SandboxRuntimeError,
  type UncertainLifecycleEvent,
} from "@hoox/sandbox";
import { describe, expect, it, vi } from "vitest";
import {
  AgentWorkerPollingLoop,
  CubeSandboxSessionRegistry,
  DatabaseRunCancellation,
  E2BSandboxSessionRegistry,
  ProcessShutdown,
  ProviderSandboxSessionRegistry,
  TencentAgsSandboxSessionRegistry,
} from "./production-worker-runtime.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function claim(suffix = "worker-loop"): PgClaimedRunDispatch {
  return {
    outboxId: `outbox-${suffix}`,
    generation: 1,
    claimToken: `dispatch-claim-${suffix}`,
    scope: {
      tenantId: `tenant-${suffix}`,
      threadId: `thread-${suffix}`,
      runId: `run-${suffix}`,
      rootRunId: `run-${suffix}`,
      workspaceId: `workspace-${suffix}`,
    },
  };
}

function tenantAssignment(suffix = "worker-loop"): PgClaimedWorkerTenantAssignment {
  return {
    tenantId: `tenant-${suffix}`,
    generation: 1,
    claimToken: `tenant-claim-${suffix}`,
    workerId: "worker-loop",
  };
}

describe("Agent Worker production polling loop", () => {
  it("缺少模型或配置读取失败时不领取，配置出现后自动恢复", async () => {
    let configured = false;
    let unavailable = false;
    const assignmentClaim = vi.fn(async () => undefined);
    const dispatchClaim = vi.fn(async () => []);
    const canClaim = vi.fn(async () => {
      if (unavailable) throw new Error("unavailable");
      return configured;
    });
    const loop = new AgentWorkerPollingLoop(
      { claim: assignmentClaim, settle: async () => true },
      { claim: dispatchClaim, acknowledge: async () => undefined },
      { execute: async () => ({ outcome: "succeeded" }) },
      {
        workerId: "waiting-model",
        pollIntervalMs: 5,
        tenantAssignmentLeaseMs: 1000,
        dispatchLeaseMs: 1000,
        canClaim,
      },
    );
    loop.start();
    await vi.waitFor(() => expect(canClaim).toHaveBeenCalled());
    expect(assignmentClaim).not.toHaveBeenCalled();
    expect(dispatchClaim).not.toHaveBeenCalled();
    unavailable = true;
    configured = true;
    canClaim.mockClear();
    await vi.waitFor(() => expect(canClaim).toHaveBeenCalled());
    expect(assignmentClaim).not.toHaveBeenCalled();
    unavailable = false;
    await vi.waitFor(() => expect(assignmentClaim).toHaveBeenCalled());
    await loop.close();
  });

  it.each([
    { result: { outcome: "succeeded" }, ack: { outcome: "terminal" } },
    {
      result: { outcome: "interrupted", code: "PROTOCOL" },
      ack: { outcome: "defer", retryAfterMilliseconds: 1000 },
    },
  ] as const)("dispatch 对 $result.outcome 以原 fence 确认或重排", async ({ result, ack }) => {
    const acknowledged = deferred<void>();
    const expected = claim();
    let claimed = false;
    const acknowledgements: unknown[] = [];
    const settled: PgClaimedWorkerTenantAssignment[] = [];
    const loop = new AgentWorkerPollingLoop(
      {
        claim: async () => (claimed ? undefined : tenantAssignment()),
        settle: async (assignment) => {
          settled.push(assignment);
          return true;
        },
      },
      {
        claim: async () => {
          if (claimed) return [];
          claimed = true;
          return [expected];
        },
        acknowledge: async (input) => {
          acknowledgements.push(input);
          acknowledged.resolve(undefined);
        },
      },
      { execute: async () => result },
      {
        workerId: "worker-loop",
        pollIntervalMs: 10,
        tenantAssignmentLeaseMs: 30_000,
        dispatchLeaseMs: 30_000,
      },
    );
    loop.start();
    await acknowledged.promise;
    await loop.close();
    expect(acknowledgements).toEqual([{ claim: expected, ...ack }]);
    expect(settled).toEqual([tenantAssignment()]);
  });

  it("PostgreSQL 通知会跳过长轮询等待并立即重新领取 dispatch", async () => {
    const firstPoll = deferred<void>();
    const acknowledged = deferred<void>();
    let ready = false;
    let assignmentClaimed = false;
    let assignmentCalls = 0;
    const loop = new AgentWorkerPollingLoop(
      {
        claim: async () => {
          assignmentCalls += 1;
          if (assignmentCalls === 1) {
            firstPoll.resolve();
            return undefined;
          }
          if (!ready || assignmentClaimed) return undefined;
          assignmentClaimed = true;
          return tenantAssignment("notify");
        },
        settle: async () => true,
      },
      {
        claim: async () => [claim("notify")],
        acknowledge: async () => acknowledged.resolve(),
      },
      { execute: async () => ({ outcome: "succeeded" }) },
      {
        workerId: "worker-loop",
        pollIntervalMs: 60_000,
        tenantAssignmentLeaseMs: 30_000,
        dispatchLeaseMs: 30_000,
      },
    );

    loop.start();
    await firstPoll.promise;
    ready = true;
    loop.wake();
    await acknowledged.promise;
    await loop.close();
    expect(assignmentCalls).toBeGreaterThanOrEqual(2);
  });

  it("并行领取不同 Tenant 时共享 Worker 空闲槽位预算", async () => {
    const assignments = [tenantAssignment("a"), tenantAssignment("b")];
    const claimBatch = vi.fn(async () => assignments.splice(0));
    const claimOne = vi.fn(async () => undefined);
    const first = deferred<readonly PgClaimedRunDispatch[]>();
    const second = deferred<readonly PgClaimedRunDispatch[]>();
    const release = deferred<void>();
    const claimDispatch = vi.fn(({ tenantId }: { tenantId: string; limit: number }) =>
      tenantId === "tenant-a" ? first.promise : second.promise,
    );
    const execute = vi.fn(async () => {
      await release.promise;
      return { outcome: "succeeded" } as const;
    });
    const loop = new AgentWorkerPollingLoop(
      { claim: claimOne, claimBatch, settle: async () => true },
      { claim: claimDispatch, acknowledge: async () => undefined },
      { execute },
      {
        workerId: "worker-loop",
        pollIntervalMs: 10,
        tenantAssignmentLeaseMs: 30_000,
        dispatchLeaseMs: 30_000,
        concurrencySettings: { workerMaxConcurrentRuns: 2, userMaxConcurrentRunsPerTenant: 2 },
        maintenance: async () => undefined,
      },
    );
    loop.start();
    try {
      await vi.waitFor(() => expect(claimDispatch).toHaveBeenCalledTimes(2));
      expect(claimBatch).toHaveBeenCalledWith({
        workerId: "worker-loop",
        leaseMilliseconds: 30_000,
        limit: 2,
      });
      expect(claimOne).not.toHaveBeenCalled();
      expect(claimDispatch.mock.calls.map(([input]) => input.limit)).toEqual([1, 1]);
      first.resolve([claim("a")]);
      second.resolve([claim("b")]);
      await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(2));
    } finally {
      first.resolve([]);
      second.resolve([]);
      release.resolve();
      await loop.close();
    }
  });

  it("在线提高并发无需重启，下调和读取失败保留在途任务及最后有效设置", async () => {
    const assignments = ["a", "b", "c", "d"].map((suffix) => tenantAssignment(suffix));
    const releases = [deferred<void>(), deferred<void>(), deferred<void>(), deferred<void>()];
    let settings = { workerMaxConcurrentRuns: 1, userMaxConcurrentRunsPerTenant: 2 };
    let failed = false;
    let reads = 0;
    let executions = 0;
    const observedUserLimits: number[] = [];
    const loop = new AgentWorkerPollingLoop(
      { claim: async () => assignments.shift(), settle: async () => true },
      {
        claim: async ({ tenantId, userMaxConcurrentRunsPerTenant }) => {
          observedUserLimits.push(userMaxConcurrentRunsPerTenant);
          return [claim(tenantId.replace("tenant-", ""))];
        },
        acknowledge: async () => undefined,
      },
      {
        execute: async () => {
          const index = executions++;
          await releases[index]?.promise;
          return { outcome: "succeeded" };
        },
      },
      {
        workerId: "worker-live-settings",
        pollIntervalMs: 5,
        tenantAssignmentLeaseMs: 30000,
        dispatchLeaseMs: 30000,
        resolveConcurrencySettings: async () => {
          reads++;
          if (failed) throw new Error("temporary-read-failure");
          return settings;
        },
      },
    );
    loop.start();
    await vi.waitFor(() => expect(executions).toBe(1));
    settings = { workerMaxConcurrentRuns: 3, userMaxConcurrentRunsPerTenant: 4 };
    loop.wake();
    await vi.waitFor(() => expect(executions).toBe(3));
    settings = { workerMaxConcurrentRuns: 1, userMaxConcurrentRunsPerTenant: 6 };
    const readCount = reads;
    loop.wake();
    await vi.waitFor(() => expect(reads).toBeGreaterThan(readCount));
    failed = true;
    releases[0]?.resolve();
    releases[1]?.resolve();
    const beforeFailure = reads;
    await vi.waitFor(() => expect(reads).toBeGreaterThan(beforeFailure));
    expect(executions).toBe(3);
    releases[2]?.resolve();
    await vi.waitFor(() => expect(executions).toBe(4));
    expect(observedUserLimits).toEqual([2, 4, 4, 6]);
    releases[3]?.resolve();
    await loop.close();
  });

  it("固定启动时的部署并发配置，在 Worker 上限处停止继续领取", async () => {
    const assignments = [
      tenantAssignment("parallel-a"),
      tenantAssignment("parallel-b"),
      tenantAssignment("parallel-c"),
    ];
    const releases = [deferred<void>(), deferred<void>(), deferred<void>()];
    const startedTwo = deferred<void>();
    let executions = 0;
    let active = 0;
    let maximumActive = 0;
    const concurrencySettings = {
      workerMaxConcurrentRuns: 2,
      userMaxConcurrentRunsPerTenant: 3,
    };
    const loop = new AgentWorkerPollingLoop(
      {
        claim: async () => assignments.shift(),
        settle: async () => true,
      },
      {
        claim: async ({ tenantId, userMaxConcurrentRunsPerTenant }) => {
          expect(userMaxConcurrentRunsPerTenant).toBe(3);
          const suffix = tenantId.replace("tenant-", "");
          return [claim(suffix)];
        },
        acknowledge: async () => undefined,
      },
      {
        execute: async () => {
          const index = executions;
          executions += 1;
          active += 1;
          maximumActive = Math.max(maximumActive, active);
          if (executions === 2) startedTwo.resolve();
          await releases[index]?.promise;
          active -= 1;
          return { outcome: "succeeded" };
        },
      },
      {
        workerId: "worker-loop",
        pollIntervalMs: 10,
        tenantAssignmentLeaseMs: 30_000,
        dispatchLeaseMs: 30_000,
        concurrencySettings,
      },
    );

    concurrencySettings.workerMaxConcurrentRuns = 5;
    concurrencySettings.userMaxConcurrentRunsPerTenant = 7;
    loop.start();
    await startedTwo.promise;
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(executions).toBe(2);
    expect(maximumActive).toBe(2);

    releases[0]?.resolve();
    await vi.waitFor(() => expect(executions).toBe(3));
    releases[1]?.resolve();
    releases[2]?.resolve();
    await loop.close();
  });

  it("在模型执行前释放 Tenant 调度租约，避免同团队不同 Thread 被长任务串行化", async () => {
    const executionStarted = deferred<void>();
    const finishExecution = deferred<void>();
    const events: string[] = [];
    let assignmentClaimed = false;
    const loop = new AgentWorkerPollingLoop(
      {
        claim: async () => {
          if (assignmentClaimed) return undefined;
          assignmentClaimed = true;
          return tenantAssignment();
        },
        settle: async () => {
          events.push("settle-assignment");
          return true;
        },
      },
      {
        claim: async () => {
          events.push("claim-dispatch");
          return [claim()];
        },
        acknowledge: async () => undefined,
      },
      {
        execute: async () => {
          events.push("execute-run");
          executionStarted.resolve();
          await finishExecution.promise;
          return { outcome: "succeeded" };
        },
      },
      {
        workerId: "worker-loop",
        pollIntervalMs: 10,
        tenantAssignmentLeaseMs: 30_000,
        dispatchLeaseMs: 30_000,
      },
    );

    loop.start();
    await executionStarted.promise;
    expect(events).toEqual(["claim-dispatch", "settle-assignment", "execute-run"]);
    finishExecution.resolve();
    await loop.close();
  });

  it("Tenant 控制面领取失败时不进入任何业务 Tenant 队列", async () => {
    const claimAttempted = deferred<void>();
    let dispatchClaims = 0;
    const loop = new AgentWorkerPollingLoop(
      {
        claim: async () => {
          claimAttempted.resolve();
          throw new Error("控制面暂时不可用");
        },
        settle: async () => true,
      },
      {
        claim: async () => {
          dispatchClaims += 1;
          return [];
        },
        acknowledge: async () => undefined,
      },
      { execute: async () => ({ outcome: "succeeded" }) },
      {
        workerId: "worker-loop",
        pollIntervalMs: 10,
        tenantAssignmentLeaseMs: 30_000,
        dispatchLeaseMs: 30_000,
      },
    );

    loop.start();
    await claimAttempted.promise;
    await loop.close();
    expect(dispatchClaims).toBe(0);
  });

  it("Tenant settle 暂时失败不丢弃已经取得的 dispatch", async () => {
    const acknowledged = deferred<void>();
    let assignmentClaimed = false;
    let executions = 0;
    const loop = new AgentWorkerPollingLoop(
      {
        claim: async () => {
          if (assignmentClaimed) return undefined;
          assignmentClaimed = true;
          return tenantAssignment();
        },
        settle: async () => {
          throw new Error("settle 暂时不可用");
        },
      },
      {
        claim: async () => [claim()],
        acknowledge: async () => acknowledged.resolve(),
      },
      {
        execute: async () => {
          executions += 1;
          return { outcome: "succeeded" };
        },
      },
      {
        workerId: "worker-loop",
        pollIntervalMs: 10,
        tenantAssignmentLeaseMs: 30_000,
        dispatchLeaseMs: 30_000,
      },
    );

    loop.start();
    await acknowledged.promise;
    await loop.close();
    expect(executions).toBe(1);
  });

  it("stopAccepting 停止新领取并等待在途 RunWorker 与 ack 完成", async () => {
    const started = deferred<void>();
    const finish = deferred<void>();
    const closed = deferred<void>();
    let claimCount = 0;
    let ackCount = 0;
    let assignmentClaimed = false;
    const loop = new AgentWorkerPollingLoop(
      {
        claim: async () => {
          if (assignmentClaimed) return undefined;
          assignmentClaimed = true;
          return tenantAssignment();
        },
        settle: async () => true,
      },
      {
        claim: async () => {
          claimCount += 1;
          return claimCount === 1 ? [claim()] : [];
        },
        acknowledge: async () => {
          ackCount += 1;
        },
      },
      {
        execute: async () => {
          started.resolve();
          await finish.promise;
          return { outcome: "succeeded" };
        },
      },
      {
        workerId: "worker-loop",
        pollIntervalMs: 10,
        tenantAssignmentLeaseMs: 30_000,
        dispatchLeaseMs: 30_000,
      },
    );
    loop.start();
    await started.promise;
    let didClose = false;
    void loop.close().then(() => {
      didClose = true;
      closed.resolve();
    });
    await Promise.resolve();
    expect(didClose).toBe(false);
    finish.resolve();
    await closed.promise;
    expect(claimCount).toBe(1);
    expect(ackCount).toBe(1);
  });

  it("claim 在关闭后才返回时只 defer，不执行 RunWorker", async () => {
    const pendingClaim = deferred<readonly PgClaimedRunDispatch[]>();
    const claimStarted = deferred<void>();
    const acknowledged = deferred<void>();
    const expected = claim();
    let executions = 0;
    const acknowledgements: unknown[] = [];
    let assignmentClaimed = false;
    const loop = new AgentWorkerPollingLoop(
      {
        claim: async () => {
          if (assignmentClaimed) return undefined;
          assignmentClaimed = true;
          return tenantAssignment();
        },
        settle: async () => true,
      },
      {
        claim: async () => {
          claimStarted.resolve();
          return pendingClaim.promise;
        },
        acknowledge: async (input) => {
          acknowledgements.push(input);
          acknowledged.resolve();
        },
      },
      {
        execute: async () => {
          executions += 1;
          return { outcome: "succeeded" };
        },
      },
      {
        workerId: "worker-loop",
        pollIntervalMs: 10,
        tenantAssignmentLeaseMs: 30_000,
        dispatchLeaseMs: 30_000,
      },
    );
    loop.start();
    await claimStarted.promise;
    const closing = loop.close();
    pendingClaim.resolve([expected]);
    await acknowledged.promise;
    await closing;
    expect(executions).toBe(0);
    expect(acknowledgements).toEqual([
      { claim: expected, outcome: "defer", retryAfterMilliseconds: 1_000 },
    ]);
  });

  it("durable maintenance 失败不阻塞 dispatch，并在后续再次领取时重试", async () => {
    const recovered = deferred<void>();
    const retry = vi.fn(async () => undefined);
    let maintenanceCalls = 0;
    let claimCalls = 0;
    const loop = new AgentWorkerPollingLoop(
      {
        claim: async () => tenantAssignment(),
        settle: async () => true,
        retry,
      },
      {
        claim: async () => {
          claimCalls += 1;
          return [];
        },
        acknowledge: async () => undefined,
      },
      { execute: async () => ({ outcome: "succeeded" }) },
      {
        workerId: "worker-loop",
        pollIntervalMs: 10,
        tenantAssignmentLeaseMs: 30_000,
        dispatchLeaseMs: 30_000,
        maintenance: async (tenantId) => {
          expect(tenantId).toBe("tenant-worker-loop");
          maintenanceCalls += 1;
          if (maintenanceCalls === 1) throw new Error("维护依赖暂时不可用");
          recovered.resolve();
        },
      },
    );

    loop.start();
    await recovered.promise;
    await loop.close();
    expect(maintenanceCalls).toBeGreaterThanOrEqual(2);
    expect(claimCalls).toBeGreaterThanOrEqual(2);
    expect(retry).toHaveBeenCalledWith(tenantAssignment());
  });

  it("进程停机信号与业务取消信号相互独立", () => {
    const shutdown = new ProcessShutdown();
    const cancellation = new DatabaseRunCancellation();
    const scope = claim().scope as ExecutionScope;
    const businessSignal = cancellation.signalFor(scope);

    shutdown.request();

    expect(shutdown.signal.aborted).toBe(true);
    expect(businessSignal.aborted).toBe(false);
    cancellation.release(scope);
  });

  it("轮询到数据库 Run cancelled 后实时中止业务信号并允许释放", async () => {
    let cancelled = false;
    const probe = vi.fn(async () => cancelled);
    const cancellation = new DatabaseRunCancellation(probe, 10);
    const scope = claim().scope as ExecutionScope;
    const businessSignal = cancellation.signalFor(scope);

    await vi.waitFor(() => expect(probe).toHaveBeenCalled());
    cancelled = true;
    await vi.waitFor(() => expect(businessSignal.aborted).toBe(true));

    cancellation.release(scope);
  });
});

describe("Sandbox 开发执行预检", () => {
  it("覆盖管理面、模板创建、数据面命令并始终清理临时 Sandbox", async () => {
    const registry = new CubeSandboxSessionRegistry(
      { apiUrl: "http://127.0.0.1:18080", defaultOperationTimeoutMs: 5_000 },
      "template-development-preflight",
      120,
      90_000,
    );
    const probe = vi.spyOn(registry.gateway, "probe").mockResolvedValue();
    const command = vi.fn(async () => ({
      stdout: "hoox-sandbox-ready",
      stderr: "",
      exitCode: 0,
    }));
    const kill = vi.fn(async () => undefined);
    const create = vi.spyOn(registry.gateway, "create").mockResolvedValue({
      id: "sandbox-development-preflight",
      command,
      runCode: async () => ({ stdout: [], stderr: [] }),
      readFile: async () => "",
      writeFile: async () => undefined,
      pause: async () => undefined,
      kill,
    });

    await expect(registry.probeExecution()).resolves.toBeUndefined();

    expect(probe).toHaveBeenCalledOnce();
    expect(create).toHaveBeenCalledWith(
      { templateId: "template-development-preflight", ttlSeconds: 30 },
      { timeoutMs: 90_000 },
    );
    expect(command).toHaveBeenCalledWith("printf hoox-sandbox-ready", {
      timeoutMs: 5_000,
    });
    expect(kill).toHaveBeenCalledWith({ timeoutMs: 90_000, ignoreNotFound: true });
  });

  it("数据面返回异常时仍清理临时 Sandbox并使预检失败", async () => {
    const registry = new CubeSandboxSessionRegistry(
      { apiUrl: "http://127.0.0.1:18080" },
      "template-development-preflight-failed",
    );
    vi.spyOn(registry.gateway, "probe").mockResolvedValue();
    const kill = vi.fn(async () => undefined);
    vi.spyOn(registry.gateway, "create").mockResolvedValue({
      id: "sandbox-development-preflight-failed",
      command: async () => ({ stdout: "wrong", stderr: "", exitCode: 0 }),
      runCode: async () => ({ stdout: [], stderr: [] }),
      readFile: async () => "",
      writeFile: async () => undefined,
      pause: async () => undefined,
      kill,
    });

    await expect(registry.probeExecution()).rejects.toMatchObject({ code: "PROTOCOL" });
    expect(kill).toHaveBeenCalledOnce();
  });
});

describe("生产 Workspace revision 安全下限", () => {
  it("Cube 新建和恢复挂载按需受限卷，不预加载文件或在清理时装配数据", async () => {
    const materialize = vi.fn(async () => undefined);
    const mount = { name: `rfs3-${"a".repeat(64)}`, path: "/resources" as const };
    const ensure = vi.fn(async () => mount);
    const registry = new CubeSandboxSessionRegistry(
      { apiUrl: "http://127.0.0.1:18080" },
      "template-resource-snapshot",
      120,
      90_000,
      { materialize },
      { ensure, probe: async () => undefined },
    );
    const sandbox = {
      id: "sandbox-resource-snapshot",
      command: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
      runCode: async () => ({ stdout: [], stderr: [] }),
      readFile: async () => "",
      writeFile: async () => undefined,
      pause: async () => undefined,
      kill: async () => undefined,
    };
    const create = vi.spyOn(registry.gateway, "create").mockResolvedValue(sandbox);
    vi.spyOn(registry.gateway, "connect").mockResolvedValue(sandbox);
    const scope = claim().scope as ExecutionScope;
    const signal = new AbortController().signal;
    const input = { scope, signal, registryId: "registry-snapshot" };

    await expect(
      registry.create({ ...input, requiresResourceFilesystem: false }),
    ).resolves.toMatchObject({ outcome: "ready" });
    expect(materialize).not.toHaveBeenCalled();
    await expect(
      registry.create({ ...input, requiresResourceFilesystem: true }),
    ).resolves.toMatchObject({ outcome: "ready" });
    expect(create.mock.calls.map(([call]) => call.volumeMounts)).toEqual([undefined, [mount]]);
    expect(ensure).toHaveBeenCalledExactlyOnceWith(scope, signal);
    expect(materialize).not.toHaveBeenCalled();
    const resume = {
      ...input,
      providerKey: "cube" as const,
      providerSandboxId: sandbox.id,
      requiresResourceFilesystem: true,
    };
    await expect(registry.connect(resume)).resolves.toMatchObject({ outcome: "ready" });
    expect(materialize).not.toHaveBeenCalled();
    await expect(registry.connect({ ...resume, forCleanup: true })).resolves.toMatchObject({
      outcome: "ready",
    });
    expect(materialize).not.toHaveBeenCalled();
  });

  it("Sandbox 创建显式使用 lifecycle 超时，不被 Gateway 的五秒普通操作上限截断", async () => {
    const registry = new CubeSandboxSessionRegistry(
      { apiUrl: "http://127.0.0.1:18080", defaultOperationTimeoutMs: 5_000 },
      "template-create-lifecycle-timeout",
      120,
      90_000,
    );
    const create = vi.spyOn(registry.gateway, "create").mockResolvedValue({
      id: "sandbox-create-lifecycle-timeout",
      command: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
      runCode: async () => ({ stdout: [], stderr: [] }),
      readFile: async () => "",
      writeFile: async () => undefined,
      pause: async () => undefined,
      kill: async () => undefined,
    });
    const signal = new AbortController().signal;

    await expect(
      registry.create({
        scope: claim().scope as ExecutionScope,
        registryId: "registry-create-lifecycle-timeout",
        signal,
        requiresResourceFilesystem: false,
      }),
    ).resolves.toMatchObject({ outcome: "ready" });

    expect(create).toHaveBeenCalledWith(expect.anything(), { signal, timeoutMs: 90_000 });
  });

  it("附件要求 ResourceFS 但未配置快照物化器 时失败关闭", async () => {
    const registry = new CubeSandboxSessionRegistry(
      { apiUrl: "http://127.0.0.1:18080" },
      "template-resource-required",
    );
    const create = vi.spyOn(registry.gateway, "create");
    const scope = claim().scope as ExecutionScope;
    const signal = new AbortController().signal;

    await expect(
      registry.acquire({ scope, signal, requiresResourceFilesystem: true }),
    ).resolves.toEqual({ outcome: "failed", code: "SANDBOX_FAILED" });
    await expect(
      registry.create({
        scope,
        registryId: "thread-registry-resource-required",
        signal,
        requiresResourceFilesystem: true,
      }),
    ).resolves.toEqual({ outcome: "failed", code: "SANDBOX_FAILED" });
    expect(create).not.toHaveBeenCalled();
  });

  it("Sandbox 连接同样显式使用 lifecycle 超时", async () => {
    const registry = new CubeSandboxSessionRegistry(
      { apiUrl: "http://127.0.0.1:18080", defaultOperationTimeoutMs: 5_000 },
      "template-connect-lifecycle-timeout",
      120,
      90_000,
    );
    const connect = vi.spyOn(registry.gateway, "connect").mockResolvedValue({
      id: "sandbox-connect-lifecycle-timeout",
      command: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
      runCode: async () => ({ stdout: [], stderr: [] }),
      readFile: async () => "",
      writeFile: async () => undefined,
      pause: async () => undefined,
      kill: async () => undefined,
    });
    const signal = new AbortController().signal;

    await expect(
      registry.connect({
        scope: claim().scope as ExecutionScope,
        registryId: "registry-connect-lifecycle-timeout",
        providerKey: "cube",
        providerSandboxId: "sandbox-connect-lifecycle-timeout",
        signal,
      }),
    ).resolves.toMatchObject({ outcome: "ready" });

    expect(connect).toHaveBeenCalledWith("sandbox-connect-lifecycle-timeout", {
      signal,
      timeoutMs: 90_000,
    });
  });

  it("Sandbox 收尾使用 lifecycle 专用超时，不继承普通命令的短超时", async () => {
    const controls: unknown[] = [];
    const registry = new CubeSandboxSessionRegistry(
      { apiUrl: "http://127.0.0.1:18080", defaultOperationTimeoutMs: 5_000 },
      "template-lifecycle-timeout",
      120,
      90_000,
    );
    const result = await registry.settle({
      scope: claim().scope as ExecutionScope,
      cleanupIntentId: "cleanup-lifecycle-timeout",
      disposition: "pause",
      session: {
        registryId: "registry-lifecycle-timeout",
        providerKey: "cube",
        providerSandboxId: "sandbox-lifecycle-timeout",
        mode: "created",
        sandbox: {
          id: "sandbox-lifecycle-timeout",
          command: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
          runCode: async () => ({ stdout: [], stderr: [] }),
          readFile: async () => "",
          writeFile: async () => undefined,
          pause: async (control) => {
            controls.push(control);
          },
          kill: async () => undefined,
        },
      },
    });

    expect(result).toEqual({ outcome: "settled" });
    expect(controls).toEqual([{ timeoutMs: 90_000 }]);
  });

  it("Workspace capability 逐字段绑定 acquire 时的 ExecutionScope，不能跨 tenant/thread/workspace 重放", async () => {
    const registry = new CubeSandboxSessionRegistry(
      { apiUrl: "http://127.0.0.1:18080" },
      "template-workspace-binding",
    );
    const scope = claim().scope as ExecutionScope;
    const session: SandboxSessionRef = Object.freeze({
      registryId: "registry-bound",
      providerKey: "cube",
      providerSandboxId: "sandbox-bound",
      mode: "created",
      sandbox: {
        id: "sandbox-bound",
        command: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
        runCode: async () => ({ stdout: [], stderr: [] }),
        readFile: async () => "",
        writeFile: async () => undefined,
        pause: async () => undefined,
        kill: async () => undefined,
      },
    });
    // acquire 的外部网络调用不属于本单元测试；仅以 registry 私有事实模拟其已完成绑定的结果。
    (
      registry as unknown as {
        readonly workspaceBindings: WeakMap<object, unknown>;
      }
    ).workspaceBindings.set(session, {
      registryId: session.registryId,
      providerKey: "cube",
      providerSandboxId: session.providerSandboxId,
      scope: { ...scope },
    });

    await expect(registry.workspaceCapability({ scope, session }).current()).resolves.toMatchObject(
      {
        sessionId: session.providerSandboxId,
        scope: {
          tenantId: scope.tenantId,
          threadId: scope.threadId,
          workspaceId: scope.workspaceId,
        },
      },
    );
    const alteredScopes: readonly ExecutionScope[] = [
      { ...scope, tenantId: "other-tenant" } as unknown as ExecutionScope,
      { ...scope, threadId: "other-thread" } as unknown as ExecutionScope,
      { ...scope, workspaceId: "other-workspace" } as unknown as ExecutionScope,
      { ...scope, runId: "other-run" } as unknown as ExecutionScope,
      { ...scope, rootRunId: "other-root-run" } as unknown as ExecutionScope,
    ];
    for (const altered of alteredScopes) {
      expect(() => registry.workspaceCapability({ scope: altered, session })).toThrow(
        "未授予 Sandbox Workspace capability",
      );
    }
  });

  it("E2B 创建后先建立安全 /workspace 根目录再返回 Session", async () => {
    const commands: string[] = [];
    const command = vi.fn(async (value: string) => {
      commands.push(value);
      return { stdout: "", stderr: "", exitCode: 0 };
    });
    const kill = vi.fn(async () => undefined);
    const registry = new E2BSandboxSessionRegistry(
      { apiKey: "opaque-e2b-test-key" },
      "base",
      3_600,
      90_000,
    );
    vi.spyOn(registry.gateway, "create").mockResolvedValue({
      id: "sandbox-e2b-workspace-root",
      command,
      runCode: async () => ({ stdout: [], stderr: [] }),
      readFile: async () => "",
      writeFile: async () => undefined,
      pause: async () => undefined,
      kill,
    });

    await expect(
      registry.create({
        scope: claim().scope as ExecutionScope,
        registryId: "registry-e2b-workspace-root",
        signal: new AbortController().signal,
        requiresResourceFilesystem: false,
      }),
    ).resolves.toMatchObject({ outcome: "ready" });
    expect(command).toHaveBeenCalledOnce();
    expect(commands[0]).toContain('sudo install -d -o "$uid" -g "$gid" -m 0700 /workspace');
    expect(kill).not.toHaveBeenCalled();
  });

  it("AGS 恢复状态未知时保留实例身份供持久对账", async () => {
    const registry = new TencentAgsSandboxSessionRegistry(
      { apiKey: "test-ags", domain: "ags.example.invalid" },
      "hoox",
      3600,
    );
    vi.spyOn(registry.gateway, "connect").mockRejectedValue(
      new SandboxRuntimeError("UNKNOWN", "恢复状态未知"),
    );
    await expect(
      registry.connect({
        scope: claim().scope as ExecutionScope,
        registryId: "registry-ags-unknown",
        providerKey: "tencent-ags",
        providerSandboxId: "sbi-unknown",
        signal: new AbortController().signal,
      }),
    ).resolves.toMatchObject({
      outcome: "unknown",
      event: { providerKey: "tencent-ags", sandboxId: "sbi-unknown" },
    });
  });

  it("AGS Thread 使用到期销毁策略并完成 Workspace 初始化", async () => {
    const commands: string[] = [];
    const command = vi.fn(async (value: string) => {
      commands.push(value);
      return { stdout: "", stderr: "", exitCode: 0 };
    });
    const kill = vi.fn(async () => undefined);
    const registry = new TencentAgsSandboxSessionRegistry(
      { apiKey: "opaque-ags-test-key", domain: "ags.example.invalid" },
      "base",
      3_600,
      90_000,
    );
    vi.spyOn(registry.gateway, "create").mockResolvedValue({
      id: "sandbox-e2b-workspace-root",
      command,
      runCode: async () => ({ stdout: [], stderr: [] }),
      readFile: async () => "",
      writeFile: async () => undefined,
      pause: async () => undefined,
      kill,
    });

    await expect(
      registry.create({
        scope: claim().scope as ExecutionScope,
        registryId: "registry-e2b-workspace-root",
        signal: new AbortController().signal,
        requiresResourceFilesystem: false,
      }),
    ).resolves.toMatchObject({ outcome: "ready" });
    expect(command).toHaveBeenCalledOnce();
    expect(commands[0]).toContain('sudo install -d -o "$uid" -g "$gid" -m 0700 /workspace');
    expect(kill).not.toHaveBeenCalled();
    expect(registry.gateway.create).toHaveBeenCalledWith(
      expect.objectContaining({ lifecycle: { onTimeout: "kill", autoResume: false } }),
      expect.anything(),
    );
    expect(registry.defaultProviderKey).toBe("tencent-ags");
  });

  it("分开记录沙箱创建、连接恢复、初始化和资源准备，诊断失败不改变 ready", async () => {
    const phases: ExecutionPhaseTiming[] = [];
    const sandbox = {
      id: "sandbox-timing",
      command: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
      readFile: async () => "",
      writeFile: async () => undefined,
      pause: async () => undefined,
      kill: async () => undefined,
    };
    const registry = new ProviderSandboxSessionRegistry(
      { providerKey: "e2b", create: async () => sandbox, connect: async () => sandbox } as never,
      "base",
      3600,
      90000,
      { materialize: async () => undefined },
      { initialize: async () => undefined },
    );
    const phaseTiming = {
      record: (span: ExecutionPhaseTiming) => {
        phases.push(span);
        throw new Error("diagnostic failed");
      },
    };
    const scope = claim().scope as ExecutionScope;
    await expect(
      registry.acquire({
        scope,
        signal: new AbortController().signal,
        requiresResourceFilesystem: true,
        phaseTiming,
      }),
    ).resolves.toMatchObject({ outcome: "ready" });
    await expect(
      registry.connect({
        scope,
        registryId: "registry-timing",
        providerKey: "e2b",
        providerSandboxId: sandbox.id,
        signal: new AbortController().signal,
        phaseTiming,
      }),
    ).resolves.toMatchObject({ outcome: "ready" });
    expect(phases.map((span) => span.phase)).toEqual([
      "sandbox_create",
      "sandbox_initialize",
      "sandbox_resource_prepare",
      "sandbox_connect",
      "sandbox_initialize",
      "sandbox_resource_prepare",
    ]);
  });

  it("Sandbox 初始化失败且清理未知时保留 providerSandboxId 供恢复清理路由", async () => {
    const sandbox = {
      id: "sandbox-e2b-prepare-unknown",
      command: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
      runCode: async () => ({ stdout: [], stderr: [] }),
      readFile: async () => "",
      writeFile: async () => undefined,
      pause: async () => undefined,
      kill: async () => {
        throw new Error("cleanup unavailable");
      },
    };
    const registry = new ProviderSandboxSessionRegistry(
      { providerKey: "e2b", create: async () => sandbox } as never,
      "base",
      3_600,
      90_000,
      undefined,
      {
        initialize: async () => {
          throw new Error("prepare failed");
        },
      },
    );

    await expect(
      registry.acquire({
        scope: claim().scope as ExecutionScope,
        signal: new AbortController().signal,
        requiresResourceFilesystem: false,
      }),
    ).resolves.toMatchObject({
      outcome: "unknown",
      event: {
        providerKey: "e2b",
        stage: "cleanup_after_create",
        sandboxId: "sandbox-e2b-prepare-unknown",
        actualTtlSeconds: 3_600,
        requestId: expect.stringMatching(/^prepare-/u),
      },
    });
  });

  it("并发创建分别保留随调用返回的未知结果", async () => {
    const first = deferred<void>();
    const [known, unconfirmed] = [
      {
        providerKey: "e2b",
        kind: "sandbox_create_outcome_unknown",
        stage: "cleanup_after_create",
        requestId: "request-known",
        sandboxId: "sandbox-known",
        actualTtlSeconds: 90,
        occurredAt: new Date(0).toISOString(),
      },
      {
        providerKey: "e2b",
        kind: "sandbox_create_outcome_unknown",
        stage: "create_response",
        requestId: "request-unconfirmed",
        actualTtlSeconds: 120,
        occurredAt: new Date(1).toISOString(),
      },
    ] as const satisfies readonly UncertainLifecycleEvent[];
    const create = vi
      .fn()
      .mockImplementationOnce(async () => {
        await first.promise;
        throw new SandboxCreateUnknownError("创建结果未知", undefined, known);
      })
      .mockRejectedValueOnce(new SandboxCreateUnknownError("创建结果未知", undefined, unconfirmed));
    const registry = new ProviderSandboxSessionRegistry(
      { providerKey: "e2b", create } as never,
      "base",
    );
    const input = {
      scope: claim().scope as ExecutionScope,
      signal: new AbortController().signal,
      requiresResourceFilesystem: false,
    };
    const pending = registry.acquire(input);
    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    const second = await registry.create({ ...input, registryId: "registry-second" });
    first.resolve();
    expect(await pending).toEqual({ outcome: "unknown", event: known });
    expect(second).toEqual({ outcome: "unknown", event: unconfirmed });
  });

  it("创建取消先返回时保留在途清理的 UNKNOWN 事实", async () => {
    const event = {
      providerKey: "e2b",
      kind: "sandbox_create_outcome_unknown",
      stage: "cleanup_after_create",
      requestId: "request-pending",
      sandboxId: "sandbox-pending",
      actualTtlSeconds: 90,
      occurredAt: new Date(0).toISOString(),
    } as const;
    const pending = new SandboxCreateUnknownError("清理中", undefined, event);
    const create = vi
      .fn()
      .mockRejectedValue(new SandboxRuntimeError("CANCELLED", "已取消", pending));
    const registry = new ProviderSandboxSessionRegistry(
      { providerKey: "e2b", create } as never,
      "base",
    );
    await expect(
      registry.acquire({
        scope: claim().scope as ExecutionScope,
        signal: new AbortController().signal,
        requiresResourceFilesystem: false,
      }),
    ).resolves.toEqual({ outcome: "unknown", event });
  });

  it("E2B ResourceFS required 缺少受控物化器时仍在远端 create 前失败关闭", async () => {
    const create = vi.fn();
    const registry = new ProviderSandboxSessionRegistry(
      {
        providerKey: "e2b",
        create,
      } as never,
      "base",
    );

    await expect(
      registry.acquire({
        scope: claim().scope as ExecutionScope,
        signal: new AbortController().signal,
        requiresResourceFilesystem: true,
      }),
    ).resolves.toEqual({ outcome: "failed", code: "SANDBOX_FAILED" });
    expect(create).not.toHaveBeenCalled();
  });

  it("E2B ResourceFS required 在 create 后完成受控物化再返回 Session", async () => {
    const sandbox = {
      id: "sandbox-e2b-materialized",
      command: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
      runCode: async () => ({ stdout: [], stderr: [] }),
      readFile: async () => "",
      writeFile: async () => undefined,
      pause: async () => undefined,
      kill: async () => undefined,
    };
    const create = vi.fn(async () => sandbox);
    const materialize = vi.fn(async () => undefined);
    const registry = new ProviderSandboxSessionRegistry(
      { providerKey: "e2b", create } as never,
      "base",
      120,
      90_000,
      { materialize },
    );
    const signal = new AbortController().signal;
    const runScope = claim().scope as ExecutionScope;

    await expect(
      registry.acquire({ scope: runScope, signal, requiresResourceFilesystem: true }),
    ).resolves.toMatchObject({ outcome: "ready" });
    expect(create).toHaveBeenCalledOnce();
    expect(materialize).toHaveBeenCalledWith({
      scope: runScope,
      sandbox,
      signal,
      snapshotMode: "bounded",
    });
  });

  it("Thread 沙箱连接只复用通过刷新校验的视图，失败时退役实例", async () => {
    const kill = vi.fn(async () => undefined);
    const sandbox = {
      id: "sandbox-prior-view",
      command: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
      runCode: async () => ({ stdout: [], stderr: [] }),
      readFile: async () => "",
      writeFile: async () => undefined,
      pause: async () => undefined,
      kill,
    };
    const connect = vi.fn(async () => sandbox);
    const materialize = vi.fn(async () => undefined);
    const registry = new ProviderSandboxSessionRegistry(
      { providerKey: "e2b", connect } as never,
      "base",
      120,
      90_000,
      { materialize },
    );
    const input = {
      scope: claim().scope as ExecutionScope,
      registryId: "registry-prior-view",
      providerKey: "e2b" as const,
      providerSandboxId: sandbox.id,
      signal: new AbortController().signal,
      requiresResourceFilesystem: true,
    };
    await expect(registry.connect(input)).resolves.toMatchObject({ outcome: "ready" });
    expect(materialize).toHaveBeenCalledWith({
      scope: input.scope,
      sandbox,
      signal: input.signal,
      reuse: true,
      snapshotMode: "bounded",
    });
    materialize.mockRejectedValue(new Error("视图不能确认"));
    await expect(registry.connect(input)).resolves.toEqual({ outcome: "not_found" });
    expect(kill).toHaveBeenCalledWith({ timeoutMs: 90_000, ignoreNotFound: true });

    kill.mockRejectedValue(new Error("释放结果未知"));
    await expect(registry.connect(input)).resolves.toMatchObject({
      outcome: "unknown",
      event: { providerKey: "e2b", sandboxId: sandbox.id },
    });
    await expect(registry.connect({ ...input, forCleanup: true })).resolves.toMatchObject({
      outcome: "ready",
    });
    expect(materialize).toHaveBeenCalledTimes(3);
  });
});
