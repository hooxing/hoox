import type { EvaluationBatchCase, EvaluationBatchSummary } from "@hoox/protocol";
import type { AdminTranslate } from "./i18n/copy.js";

export const EVALUATION_MAX_TURNS_DEFAULT = 10;
export const EVALUATION_MAX_TURNS_MIN = 1;
export const EVALUATION_MAX_TURNS_MAX = 20;
export const EVALUATION_GOAL_MAX_LENGTH = 65536;

export type EvaluationStopReason = NonNullable<EvaluationBatchCase["stopReason"]>;

export function isMultiTurnDetail(detail: EvaluationBatchCase): boolean {
  return (
    detail.turnCount !== undefined ||
    detail.stopReason !== undefined ||
    (detail.contentAccess &&
      (detail.content.goal !== undefined || (detail.content.turns?.length ?? 0) > 0))
  );
}

export function stopReasonShortLabel(reason: EvaluationStopReason, t: AdminTranslate): string {
  switch (reason) {
    case "completed":
      return t("evalStopReasonCompletedShort");
    case "blocked":
      return t("evalStopReasonBlockedShort");
    case "max_turns":
      return t("evalStopReasonMaxTurnsShort");
    case "simulation_error":
      return t("evalStopReasonSimulationErrorShort");
    case "run_failed":
      return t("evalStopReasonRunFailedShort");
    case "cancelled":
      return t("evalStopReasonCancelledShort");
  }
}

export function stopReasonDetailLabel(reason: EvaluationStopReason, t: AdminTranslate): string {
  switch (reason) {
    case "completed":
      return t("evalStopReasonCompletedDetail");
    case "blocked":
      return t("evalStopReasonBlockedDetail");
    case "max_turns":
      return t("evalStopReasonMaxTurnsDetail");
    case "simulation_error":
      return t("evalStopReasonSimulationErrorDetail");
    case "run_failed":
      return t("evalStopReasonRunFailedDetail");
    case "cancelled":
      return t("evalStopReasonCancelledDetail");
  }
}

export interface SampleGroupOrder {
  readonly index: number;
  readonly total: number;
}

/**
 * 按同一 sampleGroupId 内批次的先后顺序计算「第 N 次，共 M 次」。
 * 创建时间相同时保持原有顺序；仅含 1 个批次时不标序号。
 */
export function computeSampleGroupOrder(
  batches: readonly Pick<EvaluationBatchSummary, "batchId" | "sampleGroupId" | "createdAt">[],
): ReadonlyMap<string, SampleGroupOrder> {
  const groups = new Map<string, { readonly batchId: string; readonly createdAt: string }[]>();
  const seen = new Set<string>();
  for (const batch of batches) {
    if (!batch.sampleGroupId || seen.has(batch.batchId)) continue;
    seen.add(batch.batchId);
    const list = groups.get(batch.sampleGroupId) ?? [];
    list.push({ batchId: batch.batchId, createdAt: batch.createdAt });
    groups.set(batch.sampleGroupId, list);
  }
  const result = new Map<string, SampleGroupOrder>();
  for (const list of groups.values()) {
    if (list.length <= 1) continue;
    const ordered = [...list].sort((a, b) => {
      if (a.createdAt === b.createdAt) return 0;
      return a.createdAt < b.createdAt ? -1 : 1;
    });
    ordered.forEach((entry, idx) => {
      result.set(entry.batchId, { index: idx + 1, total: ordered.length });
    });
  }
  return result;
}
