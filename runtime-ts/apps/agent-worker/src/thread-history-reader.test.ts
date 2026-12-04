import {
  digestCanonical,
  runId,
  sha256Digest,
  tenantId,
  threadId,
  workspaceId,
} from "@hoox/domain";
import type { ThreadContextHistoryPort, ThreadContinuityMetricsPort } from "@hoox/run-contracts";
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
  contextThroughSequence: -1,
};

describe("Worker Thread Context 读取", () => {
  it("即使已启用 V2 读取，unsupported 仍只做一次 shadow 读取并回退每 Run Session", async () => {
    const readActiveHistory = vi
      .fn<ThreadContextHistoryPort["readActiveHistory"]>()
      .mockResolvedValue({ outcome: "unsupported" });
    const record = vi.fn<ThreadContinuityMetricsPort["record"]>().mockResolvedValue(undefined);
    const read = createThreadHistoryReader({ readActiveHistory }, { record }, true);

    await expect(read(input, compatibility)).resolves.toBeUndefined();
    expect(readActiveHistory).toHaveBeenCalledExactlyOnceWith({
      scope: input.scope,
      attemptId: input.attemptId,
      throughSequence: -1,
      compatibilityDigest: digestCanonical(compatibility),
      mode: "shadow",
    });
    expect(record).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        metricName: "context_rebuild_latency_ms",
        outcome: "unsupported",
      }),
    );
  });

  it.each(["legacy_gap", "unavailable"] as const)("V2 读取的 %s 不回退", async (outcome) => {
    const readActiveHistory = vi
      .fn<ThreadContextHistoryPort["readActiveHistory"]>()
      .mockResolvedValue({ outcome });
    const record = vi.fn<ThreadContinuityMetricsPort["record"]>().mockResolvedValue(undefined);
    const read = createThreadHistoryReader({ readActiveHistory }, { record }, true);

    await expect(read({ ...input, contextThroughSequence: 1 }, compatibility)).rejects.toThrow(
      `THREAD_CONTEXT_${outcome.toUpperCase()}`,
    );
    expect(readActiveHistory).toHaveBeenCalledTimes(1);
  });
});
