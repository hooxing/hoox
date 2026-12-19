import type {
  RunScreeningCategory,
  RunScreeningDetail,
  RunScreeningLabel,
  RunScreeningSummary,
} from "@hoox/protocol";
import { type AdminTranslate, localeOf, zh } from "./i18n/copy.js";

export const RUN_SCREENING_CATEGORIES: readonly RunScreeningCategory[] = [
  "tool",
  "instructions",
  "skill",
  "model",
  "context_memory",
  "sandbox",
  "external",
  "user_input",
  "other",
  "insufficient_evidence",
  "no_issue",
];

export const RUN_SCREENING_LABELS: readonly RunScreeningLabel[] = [
  "invalid_tool_parameters",
  "ignored_tool_error",
  "wrong_tool",
  "goal_drift",
  "lost_conversation_state",
  "stale_memory",
  "constraint_ignored",
  "unapproved_write",
  "data_misread",
  "knowledge_gap",
  "incomplete_task",
  "external_service_failure",
  "persistent_external_failure",
  "business_rule_violation",
];

/** 与后端 packages/admin-control/src/run-screening.ts 的细类归属保持一致。 */
const LABEL_CATEGORIES: Readonly<Record<RunScreeningLabel, readonly RunScreeningCategory[]>> = {
  invalid_tool_parameters: ["model", "tool", "skill"],
  ignored_tool_error: ["model", "tool", "skill"],
  wrong_tool: ["model", "skill", "tool"],
  goal_drift: ["context_memory", "model"],
  lost_conversation_state: ["context_memory"],
  stale_memory: ["context_memory"],
  constraint_ignored: ["model", "instructions", "skill"],
  unapproved_write: ["model", "instructions", "tool"],
  data_misread: ["model", "user_input"],
  knowledge_gap: ["model", "instructions", "skill"],
  incomplete_task: ["model", "instructions", "skill", "user_input"],
  external_service_failure: ["external", "tool", "sandbox"],
  persistent_external_failure: ["external", "tool", "sandbox"],
  business_rule_violation: ["model", "instructions", "skill", "other"],
};

export function screeningLabelsForCategory(
  category: RunScreeningCategory,
): readonly RunScreeningLabel[] {
  return RUN_SCREENING_LABELS.filter((label) => LABEL_CATEGORIES[label].includes(category));
}

export function isIssueCategory(category: RunScreeningCategory | undefined): boolean {
  return category !== undefined && category !== "no_issue" && category !== "insufficient_evidence";
}

export function screeningCategoryLabel(
  category: RunScreeningCategory,
  t: AdminTranslate = zh,
): string {
  switch (category) {
    case "model":
      return t("screeningCatModel");
    case "instructions":
      return t("screeningCatInstructions");
    case "skill":
      return t("screeningCatSkill");
    case "tool":
      return t("screeningCatTool");
    case "sandbox":
      return t("screeningCatSandbox");
    case "context_memory":
      return t("screeningCatContextMemory");
    case "user_input":
      return t("screeningCatUserInput");
    case "external":
      return t("screeningCatExternal");
    case "other":
      return t("screeningCatOther");
    case "insufficient_evidence":
      return t("screeningCatInsufficientEvidence");
    case "no_issue":
      return t("screeningCatNoIssue");
  }
}

export function screeningSubLabel(label: RunScreeningLabel, t: AdminTranslate = zh): string {
  switch (label) {
    case "invalid_tool_parameters":
      return t("screeningLblInvalidToolParams");
    case "ignored_tool_error":
      return t("screeningLblIgnoredToolError");
    case "wrong_tool":
      return t("screeningLblWrongTool");
    case "goal_drift":
      return t("screeningLblGoalDrift");
    case "lost_conversation_state":
      return t("screeningLblLostState");
    case "stale_memory":
      return t("screeningLblStaleMemory");
    case "constraint_ignored":
      return t("screeningLblConstraintIgnored");
    case "unapproved_write":
      return t("screeningLblUnapprovedWrite");
    case "data_misread":
      return t("screeningLblDataMisread");
    case "knowledge_gap":
      return t("screeningLblKnowledgeGap");
    case "incomplete_task":
      return t("screeningLblIncompleteTask");
    case "external_service_failure":
      return t("screeningLblExternalServiceFailure");
    case "persistent_external_failure":
      return t("screeningLblPersistentExternalFailure");
    case "business_rule_violation":
      return t("screeningLblBusinessRuleViolation");
  }
}

export function screeningSourceLabel(
  source: RunScreeningSummary["source"],
  t: AdminTranslate = zh,
): string | undefined {
  if (source === "decision") return t("screeningSourceDecision");
  if (source === "rule") return t("screeningSourceRule");
  if (source === "manual") return t("screeningSourceManual");
  return undefined;
}

export function screeningStatusText(
  status: RunScreeningSummary["status"],
  t: AdminTranslate = zh,
): string {
  switch (status) {
    case "not_screened":
      return t("screeningNotScreenedText");
    case "queued":
      return t("screeningQueuedText");
    case "processing":
      return t("screeningProcessingText");
    case "needs_review":
      return t("screeningNeedsReviewText");
    case "cancelled":
      return t("screeningCancelledText");
    case "failed":
      return t("screeningFailedText");
    case "completed":
      return t("screeningBatchStatusCompleted");
  }
}

export function screeningFailureLabel(
  failure: RunScreeningDetail["failure"],
  t: AdminTranslate = zh,
): string | undefined {
  switch (failure) {
    case "configuration_changed":
      return t("screeningFailConfigChanged");
    case "provider_unavailable":
      return t("screeningFailProviderUnavailable");
    case "provider_blocked":
      return t("screeningFailProviderBlocked");
    case "provider_rate_limited":
      return t("screeningFailProviderRateLimited");
    case "provider_request_rejected":
      return t("screeningFailProviderRequestRejected");
    case "provider_timeout":
      return t("screeningFailProviderTimeout");
    case "invalid_response":
      return t("screeningFailInvalidResponse");
    case "interrupted":
      return t("screeningFailInterrupted");
    case "source_unavailable":
      return t("screeningFailSourceUnavailable");
    default:
      return undefined;
  }
}

export function screeningReasonTextLocalized(
  screening: RunScreeningDetail | undefined,
  t: AdminTranslate = zh,
): string {
  if (!screening) return "";
  const failure = screeningFailureLabel(screening.failure, t);
  if (failure) return failure;
  const isEn = localeOf(t) === "en";
  if (screening.reasonText) {
    const text = isEn ? screening.reasonText.en : screening.reasonText.zh;
    if (text.trim()) return text;
  }
  return t("screeningNoReasonYet");
}

export function formatScreeningConfidence(
  screening: RunScreeningSummary | undefined,
): string | undefined {
  const confidence = screening?.status === "completed" ? screening.confidence : undefined;
  if (confidence === undefined || !Number.isFinite(confidence)) return undefined;
  return `${Math.round(confidence * 100)}%`;
}

export function formatScreeningCostUsd(costUsd: number): string {
  if (!Number.isFinite(costUsd) || costUsd <= 0) return "$0.00";
  if (costUsd < 0.0001) return "<$0.0001";
  if (costUsd < 0.1) return `$${costUsd.toFixed(4)}`;
  return `$${costUsd.toFixed(2)}`;
}

export function formatScreeningTokens(tokens: number, t: AdminTranslate = zh): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(2)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}K`;
  return tokens.toLocaleString(localeOf(t));
}

export function screeningCategoryTone(
  category: RunScreeningCategory | undefined,
): "alert" | "pine" | "muted" {
  if (!category || category === "no_issue") return "muted";
  if (category === "insufficient_evidence") return "muted";
  if (category === "external" || category === "sandbox") return "alert";
  return "pine";
}
