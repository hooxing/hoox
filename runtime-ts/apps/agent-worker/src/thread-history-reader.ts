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
): (
  input: Pick<
    Parameters<AgentSessionFactoryPort["create"]>[0],
    "scope" | "attemptId" | "contextThroughSequence"
  >,
  compatibility: RolloutCompatibilityIdentity,
) => Promise<ThreadActiveHistoryV1> {
  return async (input, compatibility) => {
    const throughSequence = input.contextThroughSequence ?? 0;
    const startedAt = Date.now();
    const result = await history.readActiveHistory({
      scope: input.scope,
      attemptId: input.attemptId,
      throughSequence,
      compatibilityDigest: digestCanonical(compatibility),
    });
    const outcome =
      result.outcome === "ready" &&
      result.history.messages.some(
        (message) => message.role === "runtimeNotice" && message.code === "legacy_history_gap",
      )
        ? "legacy_gap"
        : result.outcome;
    await metrics
      .record({
        tenantId: input.scope.tenantId,
        threadId: input.scope.threadId,
        runId: input.scope.runId,
        observationId: `${input.attemptId}:context-rebuild:active:${throughSequence}`,
        metricName: "context_rebuild_latency_ms",
        value: Math.max(0, Date.now() - startedAt),
        unit: "milliseconds",
        outcome,
      })
      .catch(() => undefined);
    if (result.outcome !== "ready")
      throw new Error(`THREAD_CONTEXT_${result.outcome.toUpperCase()}`);
    return result.history;
  };
}
