import {
  digestCanonical,
  runId,
  sha256Digest,
  tenantId,
  threadId,
  workspaceId,
} from "@hoox/domain";
import {
  type ThreadContextHistoryPort,
  type ThreadContinuityMetricsPort,
  threadActiveHistoryDigest,
} from "@hoox/run-contracts";
import { describe, expect, it, vi } from "vitest";
import { createThreadHistoryReader } from "./thread-history-reader.js";

const digest = sha256Digest("a".repeat(64));
const compatibility = {
  modelId: "model",
  modelCompatibilityHash: digest,
  promptPolicyHash: digest,
  toolSchemaHash: digest,
  skillManifestHash: digest,
};
const input = {
  scope: {
    tenantId: tenantId("tenant"),
    threadId: threadId("thread"),
    runId: runId("run"),
    rootRunId: runId("run"),
    workspaceId: workspaceId("workspace"),
  },
  attemptId: "attempt",
  contextThroughSequence: 1,
};

function harness(result: Awaited<ReturnType<ThreadContextHistoryPort["readActiveHistory"]>>) {
  const readActiveHistory = vi
    .fn<ThreadContextHistoryPort["readActiveHistory"]>()
    .mockResolvedValue(result);
  const record = vi.fn<ThreadContinuityMetricsPort["record"]>().mockResolvedValue(undefined);
  return {
    read: createThreadHistoryReader({ readActiveHistory }, { record }),
    readActiveHistory,
    record,
  };
}

describe("Worker Thread Context 读取", () => {
  it.each(["unsupported", "unavailable"] as const)(
    "%s 失败关闭，不回退每 Run Session",
    async (outcome) => {
      const { read, readActiveHistory, record } = harness({ outcome });
      await expect(read(input, compatibility)).rejects.toThrow(
        `THREAD_CONTEXT_${outcome.toUpperCase()}`,
      );
      expect(readActiveHistory).toHaveBeenCalledExactlyOnceWith({
        scope: input.scope,
        attemptId: input.attemptId,
        throughSequence: 1,
        compatibilityDigest: digestCanonical(compatibility),
      });
      expect(record).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          metricName: "context_rebuild_latency_ms",
          outcome,
        }),
      );
    },
  );

  it("历史缺口保持为 V2 runtime 提示，不回退、不使 Attempt 失败", async () => {
    const unsigned = {
      schemaVersion: 1,
      projectionSchemaVersion: 1,
      throughSequence: 1,
      messages: [
        {
          sequence: 1,
          role: "runtimeNotice",
          code: "legacy_history_gap",
          text: "旧会话缺失历史",
          timestamp: 0,
        },
      ],
    } as const;
    const history = { ...unsigned, digest: threadActiveHistoryDigest(unsigned) };
    const { read, readActiveHistory, record } = harness({ outcome: "ready", history });
    await expect(read(input, compatibility)).resolves.toEqual(history);
    expect(readActiveHistory).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ outcome: "legacy_gap" }));
  });
});
