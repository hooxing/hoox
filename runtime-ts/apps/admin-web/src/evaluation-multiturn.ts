import type { EvaluationBatchCase } from "@hoox/protocol";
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
