import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { describe, expect, it, vi } from "vitest";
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

describe("RunWorker 心跳观测通道", () => {
  it("有订阅者时通过 diagnostics_channel 上报预定延迟、lane 排队与续租提交分解", async () => {
    const observations: Array<Record<string, unknown>> = [];
    const listener = (message: unknown) => {
      observations.push(message as Record<string, unknown>);
    };
    subscribe("hoox.worker.observation", listener);

    const persistence = new FakeExecutionPersistence();
    const scope = persistence.addSeed(fakeSeed());
    const session = new BlockingAgentSession();
    const clock = new FakeClock();
    const worker = new RunWorker(
      {
        persistence,
        revisions: new FakeRevisionVerifier(),
        sandboxes: new FakeSandboxRegistry(),
        orphanSandboxes: new FakeSandboxRegistry(),
        sessions: new FakeSessionFactory([session]),
        cancellation: new FakeCancellationPort(),
        shutdownSignal: new AbortController().signal,
        clock,
        metrics: new FakeRecoveryMetrics(),
        continuityMetrics: { record: async () => undefined },
        threadContextBodies: new FakeThreadContextBodies(),
      },
      {
        workerId: "worker-obs",
        leaseDurationMs: 30_000,
        heartbeatMs: 10_000,
        runTimeoutMs: 60_000,
      },
    );

    try {
      const execution = worker.execute(scope);
      await vi.waitFor(() => expect(session.prompts).toHaveLength(1));
      await clock.tickHeartbeat();
      session.emit({ type: "agent.started" });
      session.emit({ type: "message.delta", delta: "ok" });
      session.emit({ type: "message.completed", stopReason: "stop" });
      session.emit({ type: "agent.settled" });
      session.complete();
      const result = await execution;
      expect(result.outcome).toBe("succeeded");

      const heartbeats = observations.filter((item) => item.kind === "heartbeat");
      expect(heartbeats).toHaveLength(1);
      expect(heartbeats[0]).toMatchObject({
        kind: "heartbeat",
        runId: scope.runId,
        outcome: "renewed",
      });
      expect(typeof heartbeats[0]?.scheduledDelayMs).toBe("number");
      expect(typeof heartbeats[0]?.laneWaitMs).toBe("number");
      expect(typeof heartbeats[0]?.renewDurationMs).toBe("number");
      expect(typeof heartbeats[0]?.totalMs).toBe("number");
      expect(Number(heartbeats[0]?.totalMs)).toBeGreaterThanOrEqual(
        Number(heartbeats[0]?.renewDurationMs),
      );
    } finally {
      unsubscribe("hoox.worker.observation", listener);
    }
  });
});
