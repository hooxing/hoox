import type {
  EvaluationBatchCase,
  EvaluationBatchSummary,
  EvaluationGateDecision,
  EvaluationRedesignAssertion,
  EvaluationSuiteDetail,
} from "@hoox/protocol";
import { type QueryClient, type QueryKey, useQueryClient } from "@tanstack/react-query";
import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { readAdminAccessToken, subscribeAdminSession } from "./admin-session.js";
import { AdminApiError } from "./api.js";
import type { EvaluationRedesignApiContract } from "./evaluation-redesign-api.js";
import { EvaluationRedesignApiError } from "./evaluation-redesign-api.js";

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

export function isSuiteInUseConflict(error: unknown): error is EvaluationRedesignApiError & {
  readonly details: {
    readonly kind: "suite_in_use";
    readonly definitionIds: readonly string[];
  };
} {
  return (
    error instanceof EvaluationRedesignApiError &&
    error.status === 409 &&
    error.details !== undefined &&
    "kind" in error.details &&
    error.details.kind === "suite_in_use"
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

export function isGatesBlockedError(error: unknown): error is EvaluationRedesignApiError & {
  readonly details: {
    readonly definitionId: string;
    readonly revisionId: string;
    readonly rules: readonly EvaluationGateDecision[];
  };
} {
  return (
    error instanceof EvaluationRedesignApiError &&
    error.status === 409 &&
    error.code === "EVALUATION_GATES_BLOCKED" &&
    error.details !== undefined &&
    "rules" in error.details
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
        readonly code:
          | "INVALID_HEADER"
          | "INVALID_ROW"
          | "INVALID_JSON"
          | "INVALID_FIELD"
          | "LIMIT_EXCEEDED";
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

export function requireLaunchableEvaluationSuite(suite: EvaluationSuiteDetail | undefined) {
  if (!suite) throw new Error("请先选择评测集");
  if (!suite.contentAccess || !suite.permissions.canLaunch || suite.status !== "active") {
    throw new Error("当前账号没有发起该评测集运行的权限。");
  }
  if (suite.caseCount === 0) throw new Error("该评测集暂无用例，请先添加用例。");
  return suite;
}

// 失权先使请求世代作废，再清理缓存；React 更新只负责卸载正文与表单。
export function useEvaluationOperationGuard(
  session: string,
  sessionToken: string | undefined,
  isScopeCurrent?: () => boolean,
) {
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
    if (!current()) throw new Error("会话或权限已变更。");
    try {
      const result = await request();
      if (!current()) throw new Error("会话或权限已变更，已丢弃过期响应。");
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
        throw new Error("评测正文访问权限已变化，已丢弃过期响应。");
      }
      if (!result.contentAccess && contentAccess.current === true) {
        revoke();
        throw new Error("评测正文访问权限已变化。");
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

export function formatPassRate(rate: number): string {
  return `${(rate * 100).toFixed(1)}%`;
}

export function formatPassRateDelta(delta: number | null): string {
  if (delta === null) return "—";
  const pct = delta * 100;
  if (Math.abs(pct) < 0.05) return "0.0pp";
  return `${pct > 0 ? "+" : ""}${pct.toFixed(1)}pp`;
}

export function formatBpsAsPercent(bps: number): string {
  const pct = bps / 100;
  return Number.isInteger(pct) ? `${pct}%` : `${pct.toFixed(2).replace(/0+$/u, "")}%`;
}

export function formatLatencyMs(ms: number | null): string {
  if (ms === null) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

export function formatCoverageBadge(coverage: {
  readonly state: "complete" | "partial" | "missing";
  readonly samples: number;
  readonly population: number;
}): string {
  if (coverage.state === "complete") return `${coverage.samples}/${coverage.population}`;
  if (coverage.state === "partial") return `部分覆盖 ${coverage.samples}/${coverage.population}`;
  return "无样本";
}

export function formatUsageTokens(usage: EvaluationBatchSummary["metrics"]["runUsage"]): string {
  if (usage.tokens === null) {
    return usage.tokenCoverage.state === "missing" ? "—" : "部分缺失";
  }
  const base = `${usage.tokens.input.toLocaleString()} / ${usage.tokens.output.toLocaleString()}`;
  const cache =
    usage.tokens.cacheRead > 0 ? ` (缓存 ${usage.tokens.cacheRead.toLocaleString()})` : "";
  const partial =
    usage.tokenCoverage.state === "partial"
      ? ` [${usage.tokenCoverage.samples}/${usage.tokenCoverage.population}]`
      : "";
  return `${base}${cache}${partial}`;
}

/**
 * 金额按币种分组展示；缺失或部分覆盖时不补零、不跨币种求和。
 */
export function formatUsageCosts(usage: EvaluationBatchSummary["metrics"]["runUsage"]): string {
  if (usage.costCoverage.state === "missing" || usage.costs.length === 0) {
    return "—";
  }
  const grouped = usage.costs.map((item) => `${item.currency} ${item.amount}`).join(" · ");
  return usage.costCoverage.state === "partial"
    ? `${grouped}（部分 ${usage.costCoverage.samples}/${usage.costCoverage.population}）`
    : grouped;
}

export const batchStatusLabels: Readonly<Record<EvaluationBatchSummary["status"], string>> = {
  queued: "排队中",
  running: "运行中",
  completed: "已完成",
  failed: "失败",
  cancelled: "已取消",
};

export const outcomeLabels: Readonly<
  Record<
    "queued" | "running" | "passed" | "failed" | "unknown" | "cancelled" | "not_in_batch",
    string
  >
> = {
  queued: "排队中",
  running: "运行中",
  passed: "通过",
  failed: "失败",
  unknown: "未知",
  cancelled: "已取消",
  not_in_batch: "未纳入",
};

export const changeReasonLabels: Readonly<
  Record<"status_change" | "score_drop" | "score_gain" | "coverage_change", string>
> = {
  status_change: "状态变化",
  score_drop: "评分退步",
  score_gain: "评分提升",
  coverage_change: "覆盖变化",
};

export const assertionKindLabels: Readonly<Record<EvaluationRedesignAssertion["kind"], string>> = {
  text_contains: "回复包含文本",
  text_regex: "回复匹配正则",
  tool_called: "调用指定工具",
  tool_called_args: "工具参数匹配",
  artifact_exists: "产出 Artifact",
  model_score: "评审模型评分",
};

export const assertionReasonCodeLabels: Readonly<
  Record<
    | "tool_missing"
    | "args_mismatch"
    | "evidence_unavailable"
    | "evidence_limit"
    | "review_truncated"
    | "review_http_error"
    | "review_format_invalid"
    | "review_deadline"
    | "review_evidence_too_large"
    | "review_unavailable"
    | "run_not_succeeded",
    string
  >
> = {
  tool_missing: "被测 Revision 缺少所需工具",
  args_mismatch: "工具调用参数不匹配",
  evidence_unavailable: "参数或运行取证不可用",
  evidence_limit: "参数取证超出记录预算",
  review_truncated: "评审模型输出被截断（输出预算耗尽）",
  review_http_error: "评审模型请求失败",
  review_format_invalid: "评审模型返回格式无效",
  review_deadline: "评审超过时限",
  review_evidence_too_large: "评审证据超过预算",
  review_unavailable: "评审模型不可用",
  run_not_succeeded: "底层 Run 未成功结束",
};

export const evidenceStatusInfo: Readonly<
  Record<
    EvaluationBatchCase["evidenceStatus"],
    {
      readonly label: string;
      readonly tone: "success" | "warning" | "default";
      readonly detail: string;
    }
  >
> = {
  available: {
    label: "取证完整",
    tone: "success",
    detail: "已记录完整执行与参数取证事实。",
  },
  partial: {
    label: "取证部分可用",
    tone: "warning",
    detail: "部分执行事件或参数证据超出预算或未采集，原批次结论保持不变。",
  },
  not_recorded: {
    label: "历史批次未记录原始取证",
    tone: "warning",
    detail: "该历史批次未采集原始轨迹与参数取证，原批次判定结论保持不变，不伪造轨迹。",
  },
  expired: {
    label: "原始日志已过留存期",
    tone: "warning",
    detail: "底层运行轨迹日志已过留存期，仅展示已持久化的判定汇总。",
  },
  not_started: {
    label: "Run 尚未启动",
    tone: "default",
    detail: "该用例尚未实际启动执行，暂无轨迹事件。",
  },
  redacted: {
    label: "正文已按角色脱敏",
    tone: "default",
    detail: "当前账号无正文访问权限（run_content.read），仅展示结构化判定与事件骨架。",
  },
};

export const gateStateInfo: Readonly<
  Record<
    EvaluationGateDecision["state"],
    { readonly label: string; readonly color: string; readonly description: string }
  >
> = {
  met: {
    label: "已达标",
    color: "success",
    description: "当前草稿在最新评测集版本上通过率满足门槛。",
  },
  below_threshold: {
    label: "未达标",
    color: "error",
    description: "最新完整批次通过率低于配置门槛。",
  },
  missing: {
    label: "缺少评测结果",
    color: "warning",
    description: "当前草稿尚未在该评测集上运行。",
  },
  stale: {
    label: "评测版本过期",
    color: "warning",
    description: "仅有旧版本评测集的历史批次，需基于当前版本重跑。",
  },
  incomplete: {
    label: "批次未完成",
    color: "warning",
    description: "同版本仅有排队中、执行中、不完整或已取消的批次。",
  },
};

export function summarizeAssertion(assertion: EvaluationRedesignAssertion): string {
  switch (assertion.kind) {
    case "text_contains":
      return `包含「${assertion.value}」`;
    case "text_regex":
      return `正则 /${assertion.pattern}/`;
    case "tool_called":
      return `工具 ${assertion.toolName}`;
    case "tool_called_args":
      return `工具参数 ${assertion.toolName}(${Object.keys(assertion.expectedArgs).join(", ")})`;
    case "artifact_exists":
      return assertion.name ? `Artifact ${assertion.name}` : "任意 Artifact";
    case "model_score":
      return `模型评分 ≥ ${assertion.minimumScore}`;
  }
}

export function formatTimestamp(value: string | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? value : date.toLocaleString("zh-CN", { hour12: false });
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

export const caseFileIssueCodeLabels: Readonly<Record<string, string>> = {
  INVALID_HEADER: "表头不符合规范",
  INVALID_ROW: "行格式或列数错误",
  INVALID_JSON: "JSON 解析失败",
  INVALID_FIELD: "字段值不合法",
  LIMIT_EXCEEDED: "超出单文件行数或字段预算上限",
};
