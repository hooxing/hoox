import { digestCanonical, type RolloutCompatibilityIdentity } from "@hoox/domain";
import type {
  AgentSessionFactoryPort,
  ThreadContextHistoryPort,
  ThreadContinuityMetricsPort,
} from "@hoox/run-contracts";
import type { ThreadActiveHistoryV1 } from "@hoox/run-contracts/thread-history";

export function createThreadHistoryReader(
  history: ThreadContextHistoryPort,
  metrics: ThreadContinuityMetricsPort,
  readEnabled: boolean,
): (
  input: Pick<
    Parameters<AgentSessionFactoryPort["create"]>[0],
    "scope" | "attemptId" | "contextThroughSequence"
  >,
  compatibility: RolloutCompatibilityIdentity,
) => Promise<ThreadActiveHistoryV1 | undefined> {
  return async (input, compatibility) => {
    const compatibilityDigest = digestCanonical(compatibility);
    const throughSequence = input.contextThroughSequence ?? 0;
    const readHistory = async (
      mode: "shadow" | "read",
      sample: "primary" | "comparison" | "active",
    ) => {
      const startedAt = Date.now();
      const result = await history.readActiveHistory({
        scope: input.scope,
        attemptId: input.attemptId,
        throughSequence,
        compatibilityDigest,
        mode,
      });
      await metrics
        .record({
          tenantId: input.scope.tenantId,
          threadId: input.scope.threadId,
          runId: input.scope.runId,
          observationId: `${input.attemptId}:context-rebuild:${sample}:${throughSequence}`,
          metricName: "context_rebuild_latency_ms",
          value: Math.max(0, Date.now() - startedAt),
          unit: "milliseconds",
          outcome: result.outcome,
        })
        .catch(() => undefined);
      return result;
    };
    const recordDigestMismatch = async (sample: "shadow" | "active") => {
      await metrics
        .record({
          tenantId: input.scope.tenantId,
          threadId: input.scope.threadId,
          runId: input.scope.runId,
          observationId: `${input.attemptId}:context-digest-mismatch:${sample}:${throughSequence}`,
          metricName: "context_recovery_digest_mismatch_total",
          value: 1,
          unit: "count",
          reason: sample,
        })
        .catch(() => undefined);
    };
    const shadow = await readHistory("shadow", "primary");
    if (shadow.outcome !== "ready") {
      // 不支持读时保留每 Run Session 回退；历史缺口或不可用不视为不支持。
      if (shadow.outcome === "unsupported") return undefined;
      if (readEnabled) {
        throw new Error(`THREAD_CONTEXT_${shadow.outcome.toUpperCase()}`);
      }
      return undefined;
    }
    const comparison = await readHistory("shadow", "comparison");
    if (comparison.outcome !== "ready" || comparison.history.digest !== shadow.history.digest) {
      await recordDigestMismatch("shadow");
      if (readEnabled) {
        throw new Error("THREAD_CONTEXT_SHADOW_DIGEST_MISMATCH");
      }
      return undefined;
    }
    if (!readEnabled) return undefined;
    const active = await readHistory("read", "active");
    if (active.outcome !== "ready" || active.history.digest !== comparison.history.digest) {
      await recordDigestMismatch("active");
      throw new Error("THREAD_CONTEXT_SHADOW_DIGEST_MISMATCH");
    }
    return active.history;
  };
}
