import type {
  EvaluationBatchCase,
  EvaluationBatchSummary,
  EvaluationMatrix,
  EvaluationRedesignAssertion,
  EvaluationSuiteDetail,
} from "@hoox/protocol";
import { type QueryClient, type QueryKey, useQueryClient } from "@tanstack/react-query";
import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { displayError } from "./admin-error-message.js";
import { readAdminAccessToken, subscribeAdminSession } from "./admin-session.js";
import { AdminApiError } from "./api.js";
import type { EvaluationRedesignApiContract } from "./evaluation-redesign-api.js";
import { EvaluationRedesignApiError } from "./evaluation-redesign-api.js";
import { type AdminTranslate, localeOf, useAdminCopy, zh } from "./i18n/copy.js";

export const evaluationRedesignKey = (session: string, ...parts: unknown[]) => [
  "admin-eval-redesign",
  session,
  ...parts,
];

export const evaluationRedesignReauthorize = {
  staleTime: 0,
  gcTime: 0,
  refetchOnMount: "always",
  refetchOnWindowFocus: "always",
  refetchInterval: 2_000,
  retry: false,
} as const;

export function isAuthDenied(error: unknown): boolean {
  return error instanceof AdminApiError && (error.status === 401 || error.status === 403);
}

export function preflightErrorTitle(
  error: unknown,
  suite: EvaluationSuiteDetail | undefined,
  t: AdminTranslate,
) {
  const message = displayError(error, t);
  return suite ? t("suitePreflightErrorTitle", suite.name, message) : message;
}

export function canEditReviewerForError(
  error: unknown,
  suite: EvaluationSuiteDetail | undefined,
): suite is Extract<EvaluationSuiteDetail, { readonly contentAccess: true }> {
  return (
    error instanceof AdminApiError &&
    error.code?.startsWith("REVIEWER_") === true &&
    suite?.contentAccess === true &&
    suite.permissions.canWrite &&
    suite.status === "active"
  );
}

export function isContentVersionConflict(error: unknown): error is EvaluationRedesignApiError & {
  readonly details: {
    readonly kind: "content_version";
    readonly suiteId: string;
    readonly currentContentVersion: number;
  };
} {
  return (
    error instanceof EvaluationRedesignApiError &&
    error.status === 409 &&
    error.details !== undefined &&
    "kind" in error.details &&
    error.details.kind === "content_version"
  );
}

export function isAttachmentsConfirmConflict(
  error: unknown,
): error is EvaluationRedesignApiError & {
  readonly details: {
    readonly kind: "attachments_require_confirmation";
    readonly affectedCaseCount: number;
  };
} {
  return (
    error instanceof EvaluationRedesignApiError &&
    error.status === 409 &&
    error.details !== undefined &&
    "kind" in error.details &&
    error.details.kind === "attachments_require_confirmation"
  );
}

export function isInvalidCaseFileError(error: unknown): error is EvaluationRedesignApiError & {
  readonly details: {
    readonly kind: "invalid_case_file";
    readonly report: {
      readonly valid: boolean;
      readonly rowCount: number;
      readonly issues: readonly {
        readonly row: number;
        readonly field: "row" | "name" | "inputText" | "assertions";
        readonly path?: string;
        readonly code:
          | "INVALID_HEADER"
          | "INVALID_ROW"
          | "INVALID_JSON"
          | "INVALID_FIELD"
          | "LIMIT_EXCEEDED"
          | "REGEX_INVALID";
      }[];
      readonly hasMoreIssues: boolean;
    };
  };
} {
  return (
    error instanceof EvaluationRedesignApiError &&
    error.status === 400 &&
    error.details !== undefined &&
    "kind" in error.details &&
    error.details.kind === "invalid_case_file"
  );
}

/**
 * 为评测改版页面提供会话世代标识：会话令牌、API 实例或受控开关变化时立即旋转世代，
 * 避免不同会话共享 React Query 缓存或编辑器状态。
 */
export function useEvaluationSessionIdentity(
  api: EvaluationRedesignApiContract,
  contentAccess?: boolean,
): { readonly session: string; readonly sessionToken: string | undefined } {
  const token = useSyncExternalStore(subscribeAdminSession, readAdminAccessToken);
  const ref = useRef<{
    token: string | undefined;
    api: EvaluationRedesignApiContract;
    contentAccess: boolean | undefined;
    session: string;
  } | null>(null);
  if (
    !ref.current ||
    token !== ref.current.token ||
    api !== ref.current.api ||
    contentAccess !== ref.current.contentAccess
  ) {
    ref.current = {
      token,
      api,
      contentAccess,
      session: crypto.randomUUID(),
    };
  }
  return { session: ref.current.session, sessionToken: token };
}

export function usePurgeEvaluationSession(session: string) {
  const queryClient = useQueryClient();
  const purge = useCallback(() => {
    const key = evaluationRedesignKey(session);
    void queryClient.cancelQueries({ queryKey: key });
    queryClient.removeQueries({ queryKey: key });
    const mutations = queryClient.getMutationCache();
    for (const mutation of mutations.findAll({ mutationKey: key })) {
      mutations.remove(mutation);
    }
  }, [queryClient, session]);

  useLayoutEffect(() => purge, [purge]);
  return purge;
}

export function readConfirmedEvaluationSuite(client: QueryClient, queryKey: QueryKey) {
  const state = client.getQueryState<EvaluationSuiteDetail>(queryKey);
  return state?.status === "success" ? state.data : undefined;
}

export function canLaunchEvaluationSuite(suite: EvaluationSuiteDetail | undefined) {
  return (
    suite?.contentAccess === true &&
    suite.status === "active" &&
    suite.permissions.canLaunch &&
    suite.caseCount > 0
  );
}

export function requireLaunchableEvaluationSuite(
  suite: EvaluationSuiteDetail | undefined,
  t: AdminTranslate = zh,
) {
  if (!suite) throw new Error(t("selectSuiteFirst"));
  if (!suite.contentAccess || !suite.permissions.canLaunch || suite.status !== "active") {
    throw new Error(t("noPermissionRunSuiteDot"));
  }
  if (suite.caseCount === 0) throw new Error(t("suiteEmptyAddCases"));
  return suite;
}

// 失权先使请求世代作废，再清理缓存；React 更新只负责卸载正文与表单。
export function useEvaluationOperationGuard(
  session: string,
  sessionToken: string | undefined,
  isScopeCurrent?: () => boolean,
) {
  const { t } = useAdminCopy();
  const purge = usePurgeEvaluationSession(session);
  const [revoked, setRevoked] = useState(false);
  const active = useRef<symbol | undefined>(undefined);
  const denied = useRef(false);
  const contentAccess = useRef<boolean | undefined>(undefined);
  const redactionGeneration = useRef(0);
  const isCurrent = () =>
    active.current !== undefined &&
    !denied.current &&
    sessionToken === readAdminAccessToken() &&
    (isScopeCurrent?.() ?? true);

  const revoke = () => {
    if (active.current === undefined || denied.current) return;
    denied.current = true;
    setRevoked(true);
    purge();
  };

  const retire = useCallback(() => {
    active.current = undefined;
    purge();
  }, [purge]);

  useLayoutEffect(() => {
    active.current = Symbol();
    const unsubscribe = subscribeAdminSession(() => {
      if (sessionToken !== readAdminAccessToken()) retire();
    });
    return () => {
      active.current = undefined;
      unsubscribe();
    };
  }, [retire, sessionToken]);

  const run = async <T,>(request: () => Promise<T>, accept?: (result: T) => void): Promise<T> => {
    const generation = active.current;
    const current = () => active.current === generation && isCurrent();
    if (!current()) throw new Error(t("sessionOrPermissionChanged"));
    try {
      const result = await request();
      if (!current()) throw new Error(t("sessionChangedDiscarded"));
      accept?.(result);
      return result;
    } catch (error) {
      if (current() && isAuthDenied(error)) revoke();
      throw error;
    }
  };

  const readContent = <T extends { readonly contentAccess: boolean }>(
    request: () => Promise<T>,
  ) => {
    const generation = redactionGeneration.current;
    return run(request, (result) => {
      if (result.contentAccess && generation !== redactionGeneration.current) {
        throw new Error(t("contentAccessChangedDiscarded"));
      }
      if (!result.contentAccess && contentAccess.current === true) {
        revoke();
        throw new Error(t("contentAccessChanged"));
      }
      if (!result.contentAccess && contentAccess.current === undefined) {
        // 首次确认只读后，先前在途的正文响应不能覆盖已知权限。
        redactionGeneration.current += 1;
      }
      contentAccess.current = result.contentAccess;
    });
  };

  return { revoked, revoke, retire, isCurrent, run, readContent };
}

/**
 * 同步中止所有在途受保护附件下载与文件导出，并在响应到达前复核会话令牌与权限世代。
 */
export function useProtectedDownloadGuard(
  activeScope: string | undefined,
  sessionToken: string | undefined,
  onAuthRevoked: () => void,
) {
  const stateRef = useRef<
    { readonly scope: string; readonly pending: Set<AbortController> } | undefined
  >(undefined);

  const abortAll = useCallback(() => {
    const current = stateRef.current;
    stateRef.current = undefined;
    if (current) {
      for (const controller of current.pending) controller.abort();
    }
  }, []);

  useLayoutEffect(() => {
    if (!activeScope) {
      abortAll();
      return;
    }
    const pending = new Set<AbortController>();
    stateRef.current = { scope: activeScope, pending };
    return abortAll;
  }, [activeScope, abortAll]);

  const runDownload = useCallback(
    async <T,>(
      scope: string,
      fetchData: (signal: AbortSignal) => Promise<T>,
      deliver: (data: T) => void,
    ): Promise<boolean> => {
      const active = stateRef.current;
      if (!active || active.scope !== scope) return false;
      const controller = new AbortController();
      const canDeliver = () =>
        !controller.signal.aborted &&
        stateRef.current === active &&
        sessionToken === readAdminAccessToken();
      if (!canDeliver()) return false;
      active.pending.add(controller);
      try {
        const data = await fetchData(controller.signal);
        if (!canDeliver()) return false;
        deliver(data);
        return true;
      } catch (caught) {
        if (!canDeliver()) return false;
        if (isAuthDenied(caught)) {
          // 失权响应与并发下载可能同批结算，必须在 React 提交前同步中止全部在途请求。
          abortAll();
          onAuthRevoked();
        }
        throw caught;
      } finally {
        active.pending.delete(controller);
      }
    },
    [abortAll, onAuthRevoked, sessionToken],
  );

  return { abortAll, runDownload };
}

export function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function formatPassRate(rate: number | null): string {
  return rate === null ? "—" : `${(rate * 100).toFixed(1)}%`;
}

export function formatPassRateDelta(delta: number, t: AdminTranslate): string {
  const points = delta * 100;
  const value = Math.abs(points) < 0.05 ? "0.0" : `${points > 0 ? "+" : ""}${points.toFixed(1)}`;
  return t("evaluationPercentagePoints", value);
}

export function formatLatencyMs(ms: number | null): string {
  if (ms === null) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

export function formatCoverageBadge(
  coverage: {
    readonly state: "complete" | "partial" | "missing";
    readonly samples: number;
    readonly population: number;
  },
  t: AdminTranslate = zh,
): string {
  if (coverage.state === "complete") return `${coverage.samples}/${coverage.population}`;
  if (coverage.state === "partial")
    return t("partialCoverage", coverage.samples, coverage.population);
  return t("noSamples");
}

export function formatUsageTokens(
  usage: EvaluationBatchSummary["metrics"]["runUsage"],
  t: AdminTranslate = zh,
): string {
  if (usage.tokens === null) {
    return usage.tokenCoverage.state === "missing" ? "—" : t("partiallyMissing");
  }
  const base = `${usage.tokens.input.toLocaleString(localeOf(t))} / ${usage.tokens.output.toLocaleString(localeOf(t))}`;
  const cache =
    usage.tokens.cacheRead > 0
      ? t("cacheSuffix", usage.tokens.cacheRead.toLocaleString(localeOf(t)))
      : "";
  const partial =
    usage.tokenCoverage.state === "partial"
      ? ` [${usage.tokenCoverage.samples}/${usage.tokenCoverage.population}]`
      : "";
  return `${base}${cache}${partial}`;
}

/**
 * 金额按币种分组展示；缺失或部分覆盖时不补零、不跨币种求和。
 */
export function formatUsageCosts(
  usage: EvaluationBatchSummary["metrics"]["runUsage"],
  t: AdminTranslate = zh,
): string {
  if (usage.costCoverage.state === "missing" || usage.costs.length === 0) {
    return "—";
  }
  const grouped = usage.costs.map((item) => `${item.currency} ${item.amount}`).join(" · ");
  return usage.costCoverage.state === "partial"
    ? t("partialOfTotal", grouped, usage.costCoverage.samples, usage.costCoverage.population)
    : grouped;
}

export const batchStatusLabels = (
  t: AdminTranslate = zh,
): Readonly<Record<EvaluationBatchSummary["status"], string>> => ({
  queued: t("queued"),
  running: t("running"),
  completed: t("completed"),
  failed: t("failed"),
  cancelled: t("canceled"),
});

/** 后端给出原因时才返回说明；界面不自行推断。 */
export const batchWaitText = (
  batch: Pick<EvaluationBatchSummary, "waitReason">,
  t: AdminTranslate = zh,
): string | undefined =>
  batch.waitReason ? t("evaluationWaitingUserRunLimit", batch.waitReason.limit) : undefined;

export const outcomeLabels = (
  t: AdminTranslate = zh,
): Readonly<
  Record<
    "queued" | "running" | "passed" | "failed" | "unknown" | "cancelled" | "not_in_batch",
    string
  >
> => ({
  queued: t("queued"),
  running: t("running"),
  passed: t("passed"),
  failed: t("evaluationOutcomeFailed"),
  unknown: t("evaluationOutcomeUnknown"),
  cancelled: t("canceled"),
  not_in_batch: t("notIncluded"),
});

export const changeReasonLabels = (
  t: AdminTranslate = zh,
): Readonly<
  Record<NonNullable<EvaluationMatrix["rows"][number]["cells"][number]["changeReason"]>, string>
> => ({
  status_change: t("statusChange"),
  passed_to_unknown: t("evaluationPassedToUnknown"),
  coverage_change: t("coverageChange"),
});

export const assertionKindLabels = (
  t: AdminTranslate = zh,
): Readonly<Record<EvaluationRedesignAssertion["kind"], string>> => ({
  text_contains: t("assertionReplyContains"),
  text_regex: t("assertionReplyMatches"),
  tool_called: t("assertionToolCalled"),
  tool_called_args: t("assertionToolArgs"),
  artifact_exists: t("assertionArtifact"),
  model_score: t("assertionJudgeScore"),
  local_grader: t("assertionScriptGrader"),
});

/** 单条断言的类型名称；取反时必须改用否定说法。 */
export function assertionKindLabel(
  assertion: EvaluationRedesignAssertion,
  t: AdminTranslate = zh,
): string {
  if ("negate" in assertion && assertion.negate) {
    switch (assertion.kind) {
      case "text_contains":
        return t("assertionReplyNotContains");
      case "text_regex":
        return t("assertionReplyNotMatches");
      case "tool_called":
        return t("assertionToolNotCalled");
    }
  }
  return assertionKindLabels(t)[assertion.kind];
}

export const assertionReasonCodeLabels = (
  t: AdminTranslate = zh,
): Readonly<
  Record<
    | "tool_missing"
    | "args_mismatch"
    | "evidence_unavailable"
    | "evidence_limit"
    | "regex_invalid"
    | "review_truncated"
    | "review_http_error"
    | "review_format_invalid"
    | "review_deadline"
    | "review_evidence_too_large"
    | "review_unavailable"
    | "local_grader_pending"
    | "run_not_succeeded"
    | "case_cancelled",
    string
  >
> => ({
  tool_missing: t("reasonMissingTools"),
  args_mismatch: t("reasonToolArgsMismatch"),
  evidence_unavailable: t("reasonEvidenceUnavailable"),
  evidence_limit: t("reasonEvidenceOverBudget"),
  regex_invalid: t("reasonRegexInvalid"),
  review_truncated: t("reasonJudgeOutputTruncated"),
  review_http_error: t("reasonJudgeRequestError"),
  review_format_invalid: t("reasonJudgeInvalidFormat"),
  review_deadline: t("reasonJudgeTimeout"),
  review_evidence_too_large: t("reasonJudgeEvidenceOverBudget"),
  review_unavailable: t("reasonJudgeUnavailable"),
  local_grader_pending: t("reasonScriptGraderPending"),
  run_not_succeeded: t("reasonRunNotSuccessful"),
  case_cancelled: t("canceled"),
});

export const evidenceStatusInfo = (
  t: AdminTranslate = zh,
): Readonly<
  Record<
    EvaluationBatchCase["evidenceStatus"],
    {
      readonly label: string;
      readonly tone: "success" | "warning" | "default";
      readonly detail: string;
    }
  >
> => ({
  available: {
    label: t("evidenceComplete"),
    tone: "success",
    detail: t("evidenceCompleteDetail"),
  },
  partial: {
    label: t("evidencePartial"),
    tone: "warning",
    detail: t("evidencePartialDetail"),
  },
  not_recorded: {
    label: t("evidenceNotRecorded"),
    tone: "warning",
    detail: t("evidenceNotRecordedDetail"),
  },
  expired: {
    label: t("logsExpired"),
    tone: "warning",
    detail: t("logsExpiredDetail"),
  },
  not_started: {
    label: t("runNotStarted"),
    tone: "default",
    detail: t("runNotStartedDetail"),
  },
  redacted: {
    label: t("contentRedacted"),
    tone: "default",
    detail: t("contentRedactedDetail"),
  },
});

export function summarizeAssertion(
  assertion: EvaluationRedesignAssertion,
  t: AdminTranslate = zh,
): string {
  switch (assertion.kind) {
    case "text_contains":
      return t(assertion.negate ? "notContainsText" : "containsText", assertion.value);
    case "text_regex":
      return t(assertion.negate ? "notRegexLabel" : "regexLabel", assertion.pattern);
    case "tool_called":
      if (assertion.requireSuccess)
        return t(
          assertion.negate ? "noSuccessfulToolLabel" : "successfulToolLabel",
          assertion.toolName,
        );
      return t(assertion.negate ? "notToolLabel" : "toolLabel", assertion.toolName);
    case "tool_called_args":
      return t("toolArgsLabel", assertion.toolName, Object.keys(assertion.expectedArgs).join(", "));
    case "artifact_exists":
      return `${assertion.name ? `Artifact ${assertion.name}` : t("anyArtifact")}${
        assertion.type ? t("typeSuffix", assertion.type) : ""
      }`;
    case "model_score":
      return t("modelScoreAtLeast", assertion.minimumScore);
    case "local_grader":
      return t("assertionScriptGrader");
  }
}

export function isBatchActive(status: EvaluationBatchSummary["status"]): boolean {
  return status === "queued" || status === "running";
}

/**
 * 规范化评审模型标识键，避免 PostgreSQL jsonb 重排对象键序后与客户端 JSON.stringify 不一致。
 */
export function reviewerModelKey(model: {
  readonly providerKey: string;
  readonly providerRevision: number;
  readonly modelId: string;
  readonly providerDigest?: string | undefined;
}): string {
  return `${model.providerKey}\u0000${model.providerRevision}\u0000${model.modelId}\u0000${model.providerDigest ?? ""}`;
}

export const caseFileIssueCodeLabels = (
  t: AdminTranslate = zh,
): Readonly<Record<string, string>> => ({
  INVALID_HEADER: t("importErrHeader"),
  INVALID_ROW: t("importErrRow"),
  INVALID_JSON: t("importErrJson"),
  INVALID_FIELD: t("importErrFieldValue"),
  LIMIT_EXCEEDED: t("importErrLimit"),
  REGEX_INVALID: t("reasonRegexInvalid"),
});
