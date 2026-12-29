import { AdminApiError, isWriteDiscarded } from "./api.js";
import { EvaluationRedesignApiError } from "./evaluation-redesign-api.js";
import { type AdminTranslate, legacy, type AdminMessageKey, zh } from "./i18n/copy.js";

export const ADMIN_OPERATION_FAILED_MESSAGE = legacy("actionIncompleteRefresh");

const errorLabels: Readonly<Record<string, AdminMessageKey>> = {
  INVALID_REQUEST: "invalidRequest",
  INVALID_ARGUMENT: "invalidRequest",
  INVALID_VALUE: "invalidRequest",
  KEY_MISSING: "missingApiKey",
  REFERENCE_INVALID: "invalidReference",
  UNAUTHORIZED: "sessionExpired",
  NOT_AUTHORIZED: "sessionExpired",
  FORBIDDEN: "accessDenied",
  FORBIDDEN_IN_PRODUCTION: "accessDenied",
  NOT_FOUND: "resourceNotFound",
  CONFLICT: "resourceChanged",
  INVALID_STATE: "resourceChanged",
  RATE_LIMITED: "rateLimit",
  PAYLOAD_TOO_LARGE: "requestTooLarge",
  UNSUPPORTED_MEDIA_TYPE: "unsupportedFileType",
  DEPENDENCY_UNAVAILABLE: "dependencyUnavailable",
  TRANSACTION_OUTCOME_UNKNOWN: "checkOperationResult",
  AGENT_REVISION_UNAVAILABLE: "revisionUnavailable",
  AGENT_BOUND_TO_USER_APP: "agentBoundToUserApp",
  USER_APP_FEATURE_SETTINGS_CONFLICT: "resourceChanged",
  FEATURE_DISABLED: "featureDisabled",
  EVALUATION_SUITE_CONTENT_VERSION_CONFLICT: "resourceChanged",
  EVALUATION_CASE_IMPORT_INVALID: "invalidRequest",
  EVALUATION_CASE_EXPORT_ATTACHMENTS_PRESENT: "evaluationExportAttachments",
  REGEX_INVALID: "reasonRegexInvalid",
  REVIEWER_REQUIRED: "evaluationReviewerRequired",
  REVIEWER_UNPUBLISHED: "evaluationReviewerUnpublished",
  REVIEWER_STALE: "evaluationReviewerStale",
  REVIEWER_DISABLED: "evaluationReviewerDisabled",
  REVIEWER_KEY_MISSING: "evaluationReviewerKeyMissing",
  UPSTREAM_MODEL_LIST_UNAVAILABLE: "dependencyUnavailable",
  UPSTREAM_MODEL_LIST_UNSUPPORTED: "modelListUnavailable",
};

export function adminErrorMessage(
  reason: unknown,
  t: AdminTranslate = zh,
  fallback = t("actionIncompleteRefresh"),
): string {
  if (isWriteDiscarded(reason)) return "";
  if (!(reason instanceof AdminApiError)) return fallback;
  if (
    reason instanceof EvaluationRedesignApiError &&
    reason.details?.kind === "invalid_tool_response_target"
  ) {
    const { toolName, bodyByteLimit } = reason.details;
    return bodyByteLimit === undefined
      ? t("configuredToolMissing", toolName)
      : t("configuredToolBodyTooLarge", toolName, bodyByteLimit);
  }
  if (t === zh) return reason.message;
  const key =
    reason.code && Object.hasOwn(errorLabels, reason.code) ? errorLabels[reason.code] : undefined;
  const description = t(key ?? (reason.status === 0 ? "networkRequestError" : "unknownAdminError"));
  return reason.status > 0 ? t("errorWithHttpStatus", description, reason.status) : description;
}

export function displayError(reason: unknown, t: AdminTranslate, fallback?: string): string {
  if (t === zh && reason instanceof Error && !isWriteDiscarded(reason)) return reason.message;
  return adminErrorMessage(reason, t, fallback);
}

export function operationDetail(detail: string, code: string | undefined, t: AdminTranslate) {
  if (t === zh) return detail;
  const key = code && Object.hasOwn(errorLabels, code) ? errorLabels[code] : undefined;
  return t(key ?? "unknownAdminError");
}
