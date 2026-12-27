import {
  isoTimestamp,
  runId,
  sha256Digest,
  tenantId,
  threadId,
  workspaceId,
  workspaceRevisionId,
} from "@hoox/domain";
import { describe, expect, it } from "vitest";
import {
  cancelledToolResult,
  isExternalCancellationFinalizationMutation,
  outboxPayloadDigest,
  rolloutProjectionDigest,
  runtimeMutationDigest,
  sandboxCleanupIdentityDigest,
  workspaceChangeDigest,
} from "./mutation-protocol.js";
import type { RuntimeMutation } from "./ports.js";

function cancellationMutation(): RuntimeMutation {
  return {
    schemaVersion: 1,
    commandDigest: "a".repeat(64),
    idempotencyKey: "attempt-test/final/cancelled",
    fence: {},
    expectedAttemptVersion: 3,
    nextAttemptStatus: "cancelled",
    nextStage: "finished",
    events: [
      {
        schemaVersion: 1,
        kind: "agent_event",
        sequence: 4,
        payload: {
          type: "runtime.notice",
          level: "error",
          code: "CANCELLED",
          message: "任务已取消",
          source: "terminal_fallback",
        },
      },
      {
        schemaVersion: 1,
        kind: "attempt_state_changed",
        sequence: 5,
        payload: { status: "cancelled", stage: "finished", code: "CANCELLED" },
      },
    ],
    outbox: [],
    nextRunStatus: "cancelled",
    releaseFences: true,
  } as unknown as RuntimeMutation;
}

describe("外部取消终态 mutation 窄门", () => {
  it("只允许在终态前附加固定的工具停止事实，拒绝重复调用和其他事件", () => {
    const valid = cancellationMutation();
    const payload = cancelledToolResult("call", "http__lookup");
    const accepts = (...events: unknown[]) =>
      isExternalCancellationFinalizationMutation(
        {
          ...valid,
          events: [
            ...events.map((payload) => ({
              schemaVersion: 1,
              kind: "agent_event",
              sequence: 3,
              payload,
            })),
            ...valid.events,
          ] as RuntimeMutation["events"],
        },
        "attempt-test",
      );
    expect(accepts(payload)).toBe(true);
    expect(accepts(payload, payload)).toBe(false);
    expect(accepts({ ...payload, isError: false })).toBe(false);
    expect(accepts({ ...payload, failure: { ...payload.failure, message: "非受控正文" } })).toBe(
      false,
    );
    expect(accepts({ type: "message.delta", delta: "非受控正文" })).toBe(false);
  });
  it("只接受固定取消终态，并拒绝取消后继续写模型或 Workspace", () => {
    const valid = cancellationMutation();
    expect(isExternalCancellationFinalizationMutation(valid, "attempt-test")).toBe(true);
    expect(
      isExternalCancellationFinalizationMutation(
        { ...valid, idempotencyKey: "attempt-test/event/6" },
        "attempt-test",
      ),
    ).toBe(false);
    expect(
      isExternalCancellationFinalizationMutation(
        { ...valid, nextAttemptStatus: "succeeded" },
        "attempt-test",
      ),
    ).toBe(false);
    expect(
      isExternalCancellationFinalizationMutation(
        { ...valid, workspaceChange: {} as never },
        "attempt-test",
      ),
    ).toBe(false);
  });
});

describe("持久化协议入口的黄金摘要", () => {
  const at = isoTimestamp("2026-01-01T00:00:00.000Z");
  const scope = {
    tenantId: tenantId("tenant"),
    threadId: threadId("thread"),
    runId: runId("run"),
    rootRunId: runId("run"),
    workspaceId: workspaceId("workspace"),
  };
  const cleanup = {
    schemaVersion: 1,
    kind: "sandbox_cleanup",
    idempotencyKey: "cleanup",
    armed: true,
    state: "started",
    payload: {
      registryId: "registry",
      providerKey: "cube",
      providerSandboxId: "sandbox",
      disposition: "close",
    },
  } as const;
  const projection = {
    schemaVersion: 2,
    checkpointId: "checkpoint",
    items: [
      { kind: "turn", role: "user", text: "旧" },
      { kind: "turn", role: "assistant", text: "新" },
    ],
  } as const;
  const workspace = {
    tenantId: scope.tenantId,
    threadId: scope.threadId,
    rootRunId: scope.rootRunId,
    workspaceId: scope.workspaceId,
    revisionId: workspaceRevisionId("revision"),
    candidateOperationKey: "publish",
    candidateOperationDigest: sha256Digest("a".repeat(64)),
    manifest: { schemaVersion: 1, tenantId: scope.tenantId, digest: "b".repeat(64), entries: [] },
  } as const;

  it("mutation 回执绑定双栅栏身份和正文，但排除续租时间", () => {
    const { commandDigest: _, ...mutation } = cancellationMutation();
    const command = {
      ...mutation,
      fence: {
        scope,
        runClaim: { token: "claim", epoch: 4, expiresAt: at },
        workspaceLease: { rootRunId: scope.rootRunId, epoch: 5, expiresAt: at },
      },
      outbox: [cleanup],
    };
    const expected = "a42b4bb2049103c62f8314305fb1187093b72b515ba0615206074f403333874c";
    expect(runtimeMutationDigest(command)).toBe(expected);
    expect(
      runtimeMutationDigest({
        ...command,
        fence: {
          ...command.fence,
          runClaim: {
            ...command.fence.runClaim,
            expiresAt: isoTimestamp("2026-01-01T00:01:00.000Z"),
          },
        },
      }),
    ).toBe(expected);
  });

  it("cleanup 回执正文含 armedAt，身份不含 disposition", () => {
    expect(outboxPayloadDigest(cleanup, at)).toBe(
      "de503e5147bbf73aed2c2481842b2f7e73817915ad70053820acaa76c52c6a0c",
    );
    expect(sandboxCleanupIdentityDigest(cleanup)).toBe(
      "65fec1045d64f4417c1fe2a566ed9d861e2d34230490db2c29b5ccf9c0af2e09",
    );
  });

  it("固定 Rollout 恢复投影及 Workspace 变更摘要", () => {
    expect(rolloutProjectionDigest(projection)).toBe(
      "68cd841d234aaaba05711c80ab80223d6e86ae3fd0ca67628647e444a90198cb",
    );
    expect(workspaceChangeDigest(workspace)).toBe(
      "ab967aaa521bd780d91a8ac612a58219853443301cd0a19fe87803e57f72c325",
    );
  });
});
