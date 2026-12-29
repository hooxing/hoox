import { AssistantMarkdown } from "@hoox/chat-ui/markdown";
import type {
  EvaluationMatrix,
  EvaluationRedesignAssertion,
  EvaluationRedesignResponse,
} from "@hoox/protocol";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Drawer, Segmented, Select, Space, Spin, Tag, Typography } from "antd";
import { useLayoutEffect, useState } from "react";
import { displayError } from "./admin-error-message.js";
import {
  isMultiTurnDetail,
  type SampleGroupOrder,
  stopReasonDetailLabel,
  stopReasonShortLabel,
} from "./evaluation-multiturn.js";
import type {
  EvaluationActualArtifact,
  EvaluationActualToolCall,
  EvaluationBatchCaseP2Content,
  EvaluationBatchCaseP2Run,
  EvaluationRedesignApiContract,
  EvaluationTrajectoryP2Page,
} from "./evaluation-redesign-api.js";
import {
  assertionKindLabel,
  assertionReasonCodeLabels,
  evaluationRedesignKey,
  evaluationRedesignReauthorize,
  evidenceStatusInfo,
  formatCoverageBadge,
  formatLatencyMs,
  formatUsageCosts,
  formatUsageTokens,
  isAuthDenied,
  outcomeLabels,
  summarizeAssertion,
  triggerBlobDownload,
  useProtectedDownloadGuard,
} from "./evaluation-redesign-session.js";
import { RevisionLabel, type RevisionLabelEntry } from "./evaluation-revision-labels.js";
import { EvaluationToolResponses } from "./evaluation-tool-responses.js";
import { formatTimestamp } from "./format-time.js";
import { type AdminTranslate, localeOf, useAdminCopy, zh } from "./i18n/copy.js";
import { adminNotice, errorNotice, useAdminNotice } from "./i18n/notice.js";
import { CopyIdButton } from "./identifier.js";

type TrajectoryData = EvaluationRedesignResponse<"getCaseTrajectory">["data"];
type TrajectoryEvent = TrajectoryData["events"][number];
type VisibleTrajectoryEvent = Extract<
  TrajectoryData,
  { readonly contentAccess: true }
>["events"][number];
type TrajectoryEventContent = NonNullable<VisibleTrajectoryEvent["content"]>;
type EvidenceGaps = Extract<TrajectoryData, { contentAccess: true }>["evidenceGaps"];

function describeEvidenceGaps(
  gaps: EvidenceGaps,
  requiresToolArguments: boolean | undefined,
  t: AdminTranslate,
) {
  if (!gaps) return undefined;
  const descriptions: string[] = [];
  if (gaps.missingEvents > 0) descriptions.push(t("evidenceMissingEvents", gaps.missingEvents));
  if (gaps.incompleteArguments) {
    descriptions.push(t("evidenceMissingArguments"));
    descriptions.push(
      t(requiresToolArguments === false ? "evidenceArgumentsUnused" : "evidenceArgumentsImpact"),
    );
  }
  return descriptions.join(" ");
}

const argumentStatusLabels = (t: AdminTranslate) => ({
  available: undefined,
  partial: t("evidenceArgumentsRestricted"),
  limit: t("evidenceArgumentsLimit"),
  not_recorded: t("evidenceArgumentsNotRecorded"),
  not_retained: t("evidenceArgumentsNotRetained"),
});

const laneLabels = (t: AdminTranslate = zh): Readonly<Record<TrajectoryEvent["lane"], string>> => ({
  run: t("run"),
  model: t("model"),
  tool: t("tools"),
});

function isStreamingDeltaEvent(event: TrajectoryEvent): boolean {
  return (
    event.kind === "message.delta" ||
    event.kind === "thinking.delta" ||
    event.kind.endsWith(".delta")
  );
}

function formatDeltaGroupSummary(
  deltaEvents: readonly TrajectoryEvent[],
  t: AdminTranslate = zh,
): string {
  let messageCount = 0;
  let thinkingCount = 0;
  let otherCount = 0;
  for (const ev of deltaEvents) {
    if (ev.kind === "message.delta") messageCount += 1;
    else if (ev.kind === "thinking.delta") thinkingCount += 1;
    else otherCount += 1;
  }
  if (thinkingCount === 0 && otherCount === 0) {
    return t("messageDeltasCollapsed", messageCount);
  }
  if (messageCount === 0 && otherCount === 0) {
    return t("thinkingDeltasCollapsed", thinkingCount);
  }
  const parts: string[] = [];
  if (thinkingCount > 0) parts.push(t("thinkingDeltasCount", thinkingCount));
  if (messageCount > 0) parts.push(t("messageDeltasCount", messageCount));
  if (otherCount > 0) parts.push(t("otherDeltasCount", otherCount));
  return t("streamDeltasCollapsed", deltaEvents.length, parts.join("、"));
}

function copyToClipboard(text: string) {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    void navigator.clipboard.writeText(text).catch(() => undefined);
  }
}

function describeToolArgsMismatch(
  expectedArgs: Readonly<Record<string, unknown>>,
  actualArgs: Readonly<Record<string, unknown>> | undefined,
  t: AdminTranslate = zh,
): string | undefined {
  if (!actualArgs) return undefined;
  const diffs: string[] = [];
  for (const [key, expectedVal] of Object.entries(expectedArgs)) {
    const actualVal = actualArgs[key];
    if (JSON.stringify(actualVal) !== JSON.stringify(expectedVal)) {
      diffs.push(
        t(
          "fieldMismatch",
          key,
          JSON.stringify(expectedVal),
          actualVal === undefined ? t("argumentNotProvided") : JSON.stringify(actualVal),
        ),
      );
    }
  }
  return diffs.length > 0 ? diffs.join("；") : undefined;
}

function FailedAssertionComparison({
  assertion,
  score,
  finalReply,
  actualToolCalls,
  actualArtifacts,
  completeEvidence,
}: {
  readonly assertion: EvaluationRedesignAssertion;
  readonly score?: number | undefined;
  readonly finalReply?: string | undefined;
  readonly actualToolCalls?: readonly EvaluationActualToolCall[] | undefined;
  readonly completeEvidence: boolean;
  readonly actualArtifacts?: readonly EvaluationActualArtifact[] | undefined;
}) {
  const { t } = useAdminCopy();
  if (assertion.kind === "text_contains" || assertion.kind === "text_regex") {
    const expectedText = summarizeAssertion(assertion, t);
    const actualText = finalReply ?? t("noFinalReply");
    const missNote =
      assertion.kind === "text_contains"
        ? assertion.negate
          ? t("notPassedForbiddenText", assertion.value)
          : t("notPassedMissingText", assertion.value)
        : assertion.negate
          ? t("notPassedForbiddenRegex", assertion.pattern)
          : t("notPassedRegexNoMatch", assertion.pattern);
    return (
      <section className="eval-assertion-comparison" aria-label={t("assertionComparisonDetails")}>
        <div className="eval-diff-row">
          <div className="eval-diff-label">
            <strong>{t("expectedColon")}</strong>
          </div>
          <pre className="eval-diff-box is-expected">{expectedText}</pre>
        </div>
        <div className="eval-diff-row">
          <div className="eval-diff-label">
            <strong>{t("actualComparedText")}</strong>
            {finalReply && (
              <Button size="small" type="link" onClick={() => copyToClipboard(finalReply)}>
                {t("copyActualContent")}
              </Button>
            )}
          </div>
          <pre className="eval-diff-box is-actual">{actualText}</pre>
        </div>
        <div className="eval-diff-miss-note">{missNote}</div>
      </section>
    );
  }

  if (assertion.kind === "tool_called") {
    const expectedText = summarizeAssertion(assertion, t);
    const formatCall = (call: EvaluationActualToolCall) => {
      if (call.status === "succeeded") return t("toolCallStatusSucceeded", call.toolName);
      if (call.status === "failed") return t("toolCallStatusFailed", call.toolName);
      if (call.status === "unknown") return t("toolCallStatusUnknown", call.toolName);
      return call.toolName;
    };
    return (
      <section className="eval-assertion-comparison" aria-label={t("assertionComparisonDetails")}>
        <div className="eval-diff-row">
          <div className="eval-diff-label">
            <strong>{t("expectedColon")}</strong>
          </div>
          <pre className="eval-diff-box is-expected">{expectedText}</pre>
        </div>
        <div className="eval-diff-row">
          <div className="eval-diff-label">
            <strong>{t("toolsActuallyCalled")}</strong>
          </div>
          {actualToolCalls && (actualToolCalls.length > 0 || completeEvidence) ? (
            <pre className="eval-diff-box is-actual">
              {actualToolCalls.length > 0
                ? actualToolCalls.map(formatCall).join("、")
                : t("noToolsCalledThisRun")}
            </pre>
          ) : (
            <div className="eval-diff-fallback">{t("toolDetailsNotReturned")}</div>
          )}
        </div>
      </section>
    );
  }

  if (assertion.kind === "tool_called_args") {
    const expectedJson = JSON.stringify(assertion.expectedArgs, null, 2);
    const matchingCalls = actualToolCalls?.filter((call) => call.toolName === assertion.toolName);
    const availableArgs =
      matchingCalls?.map((call) => call.arguments).filter((args) => args !== undefined) ?? [];
    const argsMissing = matchingCalls?.some((call) => call.arguments === undefined) ?? false;
    const toolNotCalled = completeEvidence && matchingCalls?.length === 0;
    const actualJson =
      availableArgs.length > 0
        ? JSON.stringify(availableArgs.length === 1 ? availableArgs[0] : availableArgs, null, 2)
        : undefined;
    const diffNote = toolNotCalled
      ? t(
          "toolNotDetected",
          assertion.toolName,
          actualToolCalls?.map((call) => call.toolName).join("、") || t("noToolCalls"),
        )
      : matchingCalls?.length === 1 && !argsMissing && completeEvidence
        ? describeToolArgsMismatch(assertion.expectedArgs, availableArgs[0], t)
        : undefined;
    return (
      <section className="eval-assertion-comparison" aria-label={t("assertionComparisonDetails")}>
        <div className="eval-diff-row">
          <div className="eval-diff-label">
            <strong>{t("expectedArgsForTool", assertion.toolName)}</strong>
          </div>
          <pre className="eval-diff-box is-expected">{expectedJson}</pre>
        </div>
        <div className="eval-diff-row">
          <div className="eval-diff-label">
            <strong>{t("actualCallArgs")}</strong>
            {actualJson && (
              <Button size="small" type="link" onClick={() => copyToClipboard(actualJson)}>
                {t("copyActualArgs")}
              </Button>
            )}
          </div>
          {actualJson || toolNotCalled ? (
            <pre className="eval-diff-box is-actual">
              {actualJson ?? t("toolNotCalledParen", assertion.toolName)}
            </pre>
          ) : (
            <div className="eval-diff-fallback">
              {t("argsDetailsNotReturned1", " ")}
              <code className="eval-mono">{assertion.toolName}</code>
              {t("argsDetailsNotReturned2")}
            </div>
          )}
          {actualJson && argsMissing && (
            <div className="eval-diff-fallback">{t("someArgsEvidenceUnavailable")}</div>
          )}
        </div>
        {diffNote && <div className="eval-diff-miss-note">{diffNote}</div>}
      </section>
    );
  }

  if (assertion.kind === "artifact_exists") {
    const expectedText = `${assertion.name ? t("artifactNameIs", assertion.name) : t("atLeastOneDeliverable")}${assertion.type ? t("typeSuffix", assertion.type) : ""}`;
    return (
      <section className="eval-assertion-comparison" aria-label={t("assertionComparisonDetails")}>
        <div className="eval-diff-row">
          <div className="eval-diff-label">
            <strong>{t("expectedArtifactColon")}</strong>
          </div>
          <pre className="eval-diff-box is-expected">{expectedText}</pre>
        </div>
        <div className="eval-diff-row">
          <div className="eval-diff-label">
            <strong>{t("actualDeliverablesColon")}</strong>
          </div>
          {actualArtifacts !== undefined ? (
            <pre className="eval-diff-box is-actual">
              {actualArtifacts.length > 0
                ? actualArtifacts
                    .map((item) =>
                      item.mediaType ? `${item.name} (${item.mediaType})` : item.name,
                    )
                    .join("\n")
                : t("noDeliverablesThisRun")}
            </pre>
          ) : (
            <div className="eval-diff-fallback">{t("artifactDetailsNotReturned")}</div>
          )}
        </div>
      </section>
    );
  }

  if (assertion.kind === "local_grader") return null;

  return (
    <section className="eval-assertion-comparison" aria-label={t("assertionComparisonDetails")}>
      <div className="eval-diff-row">
        <div className="eval-diff-label">
          <strong>{t("scoreComparisonColon")}</strong>
        </div>
        <div className="eval-diff-score-line eval-mono">
          <span>{t("expectedMinScore", assertion.minimumScore.toFixed(2))}</span>
          <span>·</span>
          <span>
            {t("actualScoreColon")}
            {score !== undefined ? score.toFixed(2) : "—"}
          </span>
        </div>
      </div>
    </section>
  );
}

export interface EvaluationResultDrawerProps {
  readonly open: boolean;
  readonly api: EvaluationRedesignApiContract;
  readonly session: string;
  readonly sessionToken: string | undefined;
  readonly suiteId: string;
  readonly batchId: string;
  readonly caseId: string;
  readonly column?: EvaluationMatrix["columns"][number] | undefined;
  readonly repeatInfo?: SampleGroupOrder | undefined;
  readonly agentName?: string | undefined;
  readonly revisionInfo?: RevisionLabelEntry | undefined;
  readonly hadContentAccess: boolean;
  readonly isAccessCurrent?: () => boolean;
  readonly readContent?: <T extends { readonly contentAccess: boolean }>(
    request: () => Promise<T>,
  ) => Promise<T>;
  readonly canPrev: boolean;
  readonly canNext: boolean;
  readonly onPrev: () => void;
  readonly onNext: () => void;
  readonly onClose: () => void;
  readonly onAccessRevoked: () => void;
  readonly onOpenRun?: ((tenantId: string, runId: string) => void) | undefined;
}

export function EvaluationResultDrawer({
  open,
  api,
  session,
  sessionToken,
  suiteId,
  batchId,
  caseId,
  column,
  repeatInfo,
  agentName,
  revisionInfo,
  hadContentAccess,
  isAccessCurrent,
  readContent = (request) => request(),
  canPrev,
  canNext,
  onPrev,
  onNext,
  onClose,
  onAccessRevoked,
  onOpenRun,
}: EvaluationResultDrawerProps) {
  const { t } = useAdminCopy();
  const [selectedAttemptId, setSelectedAttemptId] = useState<string>();
  const [extraEvents, setExtraEvents] = useState<readonly TrajectoryEvent[]>([]);
  const [extraNextCursor, setExtraNextCursor] = useState<string | undefined>(undefined);
  const [loadingMore, setLoadingMore] = useState(false);
  const [expandedEventSeq, setExpandedEventSeq] = useState<number>();
  const [trajMode, setTrajMode] = useState<"key" | "all">("key");
  const [downloadError, setDownloadError] = useAdminNotice();

  const detailQuery = useQuery({
    ...evaluationRedesignReauthorize,
    queryKey: evaluationRedesignKey(session, "batch-case", suiteId, batchId, caseId),
    queryFn: ({ signal }) => readContent(() => api.getBatchCase(suiteId, batchId, caseId, signal)),
    enabled: open,
  });

  const trajectoryQuery = useQuery({
    ...evaluationRedesignReauthorize,
    queryKey: evaluationRedesignKey(
      session,
      "trajectory",
      suiteId,
      batchId,
      caseId,
      selectedAttemptId ?? "",
    ),
    queryFn: ({ signal }) =>
      readContent(() =>
        api.getCaseTrajectory(
          suiteId,
          batchId,
          caseId,
          {
            ...(selectedAttemptId === undefined ? {} : { attemptId: selectedAttemptId }),
            limit: 50,
          },
          signal,
        ),
      ),
    enabled: open && detailQuery.isSuccess && detailQuery.isFetchedAfterMount,
  });

  const detailConfirmed = detailQuery.isSuccess && detailQuery.isFetchedAfterMount;
  const trajectoryConfirmed = trajectoryQuery.isSuccess && trajectoryQuery.isFetchedAfterMount;

  const accessDowngraded =
    (hadContentAccess && detailConfirmed && detailQuery.data.contentAccess === false) ||
    (hadContentAccess && trajectoryConfirmed && trajectoryQuery.data.contentAccess === false) ||
    (detailConfirmed &&
      trajectoryConfirmed &&
      detailQuery.data.contentAccess !== trajectoryQuery.data.contentAccess);

  const authRejected =
    isAuthDenied(detailQuery.error) || isAuthDenied(trajectoryQuery.error) || accessDowngraded;

  const downloadScope =
    open && detailConfirmed && detailQuery.data.contentAccess && !authRejected
      ? `${suiteId}:${batchId}:${caseId}`
      : undefined;

  const { abortAll, runDownload } = useProtectedDownloadGuard(
    downloadScope,
    sessionToken,
    onAccessRevoked,
  );

  useLayoutEffect(() => {
    if (authRejected) {
      abortAll();
      onAccessRevoked();
    }
  }, [authRejected, abortAll, onAccessRevoked]);

  async function handleDownloadAttachment(copyId: string, name: string) {
    if (!downloadScope || isAccessCurrent?.() === false) return;
    setDownloadError(undefined);
    try {
      await runDownload(
        downloadScope,
        (signal) => api.downloadAttachment(suiteId, caseId, copyId, signal),
        (blob) => {
          if (isAccessCurrent?.() !== false) triggerBlobDownload(blob, name);
        },
      );
    } catch (caught) {
      if (!isAuthDenied(caught)) {
        setDownloadError(errorNotice(caught, adminNotice("protectedDownloadError")));
      }
    }
  }

  async function loadMoreTrajectory() {
    const cursor = extraNextCursor ?? trajectoryQuery.data?.nextCursor;
    if (!cursor || loadingMore || isAccessCurrent?.() === false) return;
    setLoadingMore(true);
    try {
      const page = await readContent(() =>
        api.getCaseTrajectory(suiteId, batchId, caseId, {
          ...(selectedAttemptId === undefined ? {} : { attemptId: selectedAttemptId }),
          cursor,
          limit: 50,
        }),
      );
      if (isAccessCurrent?.() === false) return;
      if (hadContentAccess && !page.contentAccess) {
        onAccessRevoked();
        return;
      }
      setExtraEvents((prev) => [...prev, ...page.events]);
      setExtraNextCursor(page.nextCursor);
    } catch (caught) {
      if (isAuthDenied(caught)) {
        onAccessRevoked();
      }
    } finally {
      setLoadingMore(false);
    }
  }

  const detail = detailConfirmed ? detailQuery.data : undefined;
  const trajectory = trajectoryConfirmed ? trajectoryQuery.data : undefined;
  const allEvents = trajectory ? [...trajectory.events, ...extraEvents] : [];
  const deltaEvents = allEvents.filter(isStreamingDeltaEvent);
  const visibleEvents = allEvents.filter((event) => !isStreamingDeltaEvent(event));
  const omittedDeltaCount =
    (trajectory as (TrajectoryData & EvaluationTrajectoryP2Page) | undefined)?.omittedDeltaCount ??
    0;
  const totalDeltaCount = deltaEvents.length + omittedDeltaCount;
  const nextTrajectoryCursor = extraEvents.length > 0 ? extraNextCursor : trajectory?.nextCursor;

  const detailEvidence = detail ? evidenceStatusInfo(t)[detail.evidenceStatus] : undefined;
  const trajectoryEvidence = trajectory
    ? evidenceStatusInfo(t)[trajectory.evidenceStatus]
    : undefined;
  const detailGaps = detail?.contentAccess ? detail.content.evidenceGaps : undefined;
  const requiresToolArguments = detail?.contentAccess
    ? detail.content.assertions.some((assertion) => assertion.kind === "tool_called_args")
    : undefined;
  const trajectoryGaps = trajectory?.contentAccess ? trajectory.evidenceGaps : undefined;
  const argumentLabels = argumentStatusLabels(t);
  const runTenantId =
    detail?.run !== undefined
      ? (detail.run as typeof detail.run & EvaluationBatchCaseP2Run).tenantId
      : undefined;

  const p2Content = detail?.contentAccess
    ? (detail.content as typeof detail.content & EvaluationBatchCaseP2Content)
    : undefined;
  const isMultiTurn = detail ? isMultiTurnDetail(detail) : false;
  const multiTurnGoal = detail?.contentAccess ? detail.content.goal : undefined;
  const multiTurnMaxTurns = detail?.contentAccess ? detail.content.maxTurns : undefined;
  const multiTurnStopExplanation = detail?.contentAccess
    ? detail.content.stopExplanation
    : undefined;
  const multiTurnTurns = detail?.contentAccess ? detail.content.turns : undefined;
  const hideEmptyMultiTurnTrace =
    isMultiTurn &&
    !trajectoryQuery.isError &&
    (trajectoryQuery.isLoading || (trajectory !== undefined && allEvents.length === 0));
  const formatTurnToolCall = (call: EvaluationActualToolCall) => {
    const parts = [call.toolName];
    if (call.status === "succeeded") parts.push(t("evalMultiTurnToolSucceeded"));
    else if (call.status === "failed") parts.push(t("evalMultiTurnToolFailed"));
    else if (call.status === "unknown") parts.push(t("evalMultiTurnToolUnknown"));
    return parts.join(" · ");
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      width="min(760px, 100vw)"
      title={
        detail ? (
          <Space wrap size={8}>
            <span>{detail.name}</span>
            <Tag
              color={
                detail.outcome === "passed"
                  ? "default"
                  : detail.outcome === "failed"
                    ? "error"
                    : detail.outcome === "unknown"
                      ? "warning"
                      : "default"
              }
            >
              {outcomeLabels(t)[detail.outcome]}
            </Tag>
            {detail.score !== undefined && (
              <Tag className="eval-mono">{t("scoreN", detail.score.toFixed(2))}</Tag>
            )}
            {detail.turnCount !== undefined && (
              <Tag>{t("evalMultiTurnTurnsTag", detail.turnCount)}</Tag>
            )}
          </Space>
        ) : (
          t("evaluationResultDetails")
        )
      }
      footer={
        <div className="eval-drawer-footer">
          <Space>
            <Button size="small" disabled={!canPrev} onClick={onPrev}>
              {t("previousCase")}
            </Button>
            <Button size="small" disabled={!canNext} onClick={onNext}>
              {t("nextCase")}
            </Button>
          </Space>
          <Space>
            {detail?.run && runTenantId && onOpenRun && (
              <Button
                size="small"
                onClick={() => {
                  onClose();
                  onOpenRun(runTenantId, detail.run?.runId ?? "");
                }}
              >
                {t("debugInRuns")}
              </Button>
            )}
            <Button onClick={onClose}>{t("close")}</Button>
          </Space>
        </div>
      }
    >
      {detailQuery.isError && !authRejected ? (
        <Alert
          type="error"
          showIcon
          title={displayError(detailQuery.error, t)}
          action={<Button onClick={() => void detailQuery.refetch()}>{t("retry")}</Button>}
        />
      ) : !detail ? (
        <div className="eval-redesign-state">
          <Spin aria-label={t("loadingCaseResult")} />
        </div>
      ) : (
        <Space
          className="eval-drawer-body-stack"
          orientation="vertical"
          style={{ width: "100%" }}
          size={16}
        >
          <div className="eval-drawer-meta">
            <span className="eval-target-inline">
              {t("targetColon")}
              <strong>
                {agentName ??
                  (t === zh ? (column?.target.definitionId ?? "—") : t("agentNameUnavailable"))}
              </strong>
              {column ? (
                <>
                  <span>·</span>
                  <RevisionLabel
                    revisionId={column.target.revisionId}
                    info={revisionInfo}
                    fallbackStatus={column.target.revisionStatus}
                    batchId={detail.batchId}
                  />
                </>
              ) : null}
              {repeatInfo && repeatInfo.total > 1 ? (
                <>
                  <span>·</span>
                  <span>{t("evalMultiTurnRepeatOf", repeatInfo.index, repeatInfo.total)}</span>
                </>
              ) : null}
            </span>
          </div>

          <section className="eval-kv-strip" aria-label={t("caseRunAndJudgeMetrics")}>
            <div className="eval-kv-item">
              <small>{isMultiTurn ? t("evalMultiTurnAverageLatency") : t("averageLatency")}</small>
              <strong className="eval-mono">
                {formatLatencyMs(detail.metrics.averageLatencyMs)}
              </strong>
              <span>
                {detail.turnCount !== undefined
                  ? t("evalMultiTurnTurnsAverage", detail.turnCount)
                  : formatCoverageBadge(detail.metrics.latencyCoverage, t)}
              </span>
            </div>
            <div className="eval-kv-item">
              <small>{t("modelGenerationTime")}</small>
              <strong className="eval-mono">
                {formatLatencyMs(detail.run?.modelGenerationMs ?? null)}
              </strong>
              {detail.turnCount !== undefined && (
                <span>{t("evalMultiTurnTurnsTotal", detail.turnCount)}</span>
              )}
            </div>
            <div className="eval-kv-item">
              <small>{t("runTokens")}</small>
              <strong className="eval-mono">{formatUsageTokens(detail.metrics.runUsage, t)}</strong>
              <span>{formatUsageCosts(detail.metrics.runUsage, t)}</span>
            </div>
            <div className="eval-kv-item">
              <small>{t("judgeTokensAndCost")}</small>
              <strong className="eval-mono">
                {formatUsageTokens(detail.metrics.reviewUsage, t)}
              </strong>
              <span>
                {isMultiTurn
                  ? formatUsageCosts(detail.metrics.reviewUsage, t) === "—"
                    ? t("evalMultiTurnIncludesSimulation")
                    : `${formatUsageCosts(detail.metrics.reviewUsage, t)} · ${t("evalMultiTurnIncludesSimulation")}`
                  : formatUsageCosts(detail.metrics.reviewUsage, t)}
              </span>
            </div>
          </section>

          {detail.stopReason && (
            <section
              className={`eval-stop-reason${
                detail.stopReason === "simulation_error" || detail.stopReason === "run_failed"
                  ? " is-error"
                  : ""
              }`}
              aria-label={t(
                "evalMultiTurnStopReasonPrefix",
                stopReasonShortLabel(detail.stopReason, t),
              )}
            >
              <div className="eval-stop-reason-title">
                <strong>
                  {t("evalMultiTurnStopReasonPrefix", stopReasonDetailLabel(detail.stopReason, t))}
                </strong>
                {detail.turnCount !== undefined && (
                  <span>
                    {multiTurnMaxTurns !== undefined
                      ? t("evalMultiTurnTurnsProgress", detail.turnCount, multiTurnMaxTurns)
                      : t("evalMultiTurnTurnsCountOnly", detail.turnCount)}
                  </span>
                )}
              </div>
              {multiTurnStopExplanation && (
                <div className="eval-stop-reason-detail">{multiTurnStopExplanation}</div>
              )}
            </section>
          )}

          {detailEvidence && detail.evidenceStatus !== "available" && (
            <Alert
              type={detailEvidence.tone === "warning" ? "warning" : "info"}
              showIcon
              title={detailEvidence.label}
              description={
                describeEvidenceGaps(detailGaps, requiresToolArguments, t) ?? detailEvidence.detail
              }
            />
          )}

          <section aria-label={t("assertionResults")}>
            <div className="eval-drawer-section-head">
              <Typography.Title level={5} style={{ margin: 0 }}>
                {t("assertionResultsCount", detail.assertions.length)}
              </Typography.Title>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {isMultiTurn
                  ? t("evalMultiTurnAssertionScopeShort")
                  : t("failedAssertionsAutoExpand")}
              </Typography.Text>
            </div>
            {detail.assertions.length === 0 ? (
              <Typography.Text type="secondary">{t("noAssertionsConfigured")}</Typography.Text>
            ) : (
              <Space orientation="vertical" style={{ width: "100%", marginTop: 10 }} size={10}>
                {detail.assertions.map((item) => {
                  const snapshotAssertion = detail.contentAccess
                    ? detail.content.assertions[item.assertionIndex]
                    : undefined;
                  const explanation = detail.contentAccess
                    ? detail.content.explanations.find(
                        (entry) => entry.assertionIndex === item.assertionIndex,
                      )
                    : undefined;
                  return (
                    <div
                      key={item.assertionIndex}
                      className={`eval-assertion-card is-${item.outcome}`}
                    >
                      <div className="eval-assertion-head">
                        <Space wrap size={6}>
                          <Tag className="eval-mono">#{item.assertionIndex + 1}</Tag>
                          <Tag
                            color={
                              item.outcome === "passed"
                                ? "default"
                                : item.outcome === "failed"
                                  ? "error"
                                  : "warning"
                            }
                          >
                            {outcomeLabels(t)[item.outcome]}
                          </Tag>
                          {snapshotAssertion && (
                            <Tag>{assertionKindLabel(snapshotAssertion, t)}</Tag>
                          )}
                          {item.score !== undefined && (
                            <span className="eval-mono">{t("scoreN", item.score.toFixed(2))}</span>
                          )}
                        </Space>
                        {item.reasonCode && (
                          <Tag color={item.outcome === "failed" ? "error" : "warning"}>
                            {assertionReasonCodeLabels(t)[item.reasonCode]}
                          </Tag>
                        )}
                      </div>

                      {item.reasonCode === "local_grader_pending" && (
                        <div className="eval-grader-command-box">
                          <div className="eval-grader-command-head">
                            <span>{t("scriptGraderCommandHint")}</span>
                            <CopyIdButton
                              value={`hoox eval run ${detail.suiteId} --batch ${detail.batchId} -- node ./evals/grader.mjs`}
                              label={t("copyCommand")}
                              showLabel
                            />
                          </div>
                          <pre className="eval-json-pre eval-grader-command">
                            {`hoox eval run ${detail.suiteId} --batch ${detail.batchId} -- node ./evals/grader.mjs`}
                          </pre>
                        </div>
                      )}

                      {detail.contentAccess ? (
                        <>
                          {snapshotAssertion && snapshotAssertion.kind !== "local_grader" && (
                            <div className="eval-assertion-summary">
                              {summarizeAssertion(snapshotAssertion, t)}
                              {item.outcome !== "failed" &&
                                snapshotAssertion.kind === "tool_called_args" && (
                                  <pre className="eval-json-pre">
                                    {JSON.stringify(snapshotAssertion.expectedArgs, null, 2)}
                                  </pre>
                                )}
                            </div>
                          )}
                          {explanation && (
                            <div className="eval-reason-box">
                              <strong>{t("reasonColon")}</strong>
                              {explanation.reason}
                            </div>
                          )}
                          {(item.outcome === "failed" ||
                            (item.outcome === "unknown" &&
                              snapshotAssertion?.kind === "tool_called" &&
                              snapshotAssertion.requireSuccess)) &&
                            snapshotAssertion && (
                              <FailedAssertionComparison
                                assertion={snapshotAssertion}
                                score={item.score}
                                finalReply={detail.content.finalReply}
                                completeEvidence={
                                  detail.evidenceStatus === "available" ||
                                  detailGaps?.missingEvents === 0
                                }
                                actualToolCalls={
                                  Array.isArray(p2Content?.actualToolCalls)
                                    ? p2Content.actualToolCalls
                                    : undefined
                                }
                                actualArtifacts={
                                  Array.isArray(p2Content?.actualArtifacts) &&
                                  (p2Content.actualArtifacts.length > 0 ||
                                    detail.evidenceStatus === "available" ||
                                    detail.evidenceStatus === "partial")
                                    ? p2Content.actualArtifacts
                                    : undefined
                                }
                              />
                            )}
                        </>
                      ) : (
                        <div className="eval-redacted-box">{t("assertionDetailsRedacted")}</div>
                      )}
                    </div>
                  );
                })}
              </Space>
            )}
          </section>

          <section
            aria-label={
              detail.contentAccess && multiTurnTurns && multiTurnTurns.length > 0
                ? t("evalMultiTurnConversation")
                : t("inputAndFinalReply")
            }
          >
            <Typography.Title level={5} style={{ marginTop: 0 }}>
              {detail.contentAccess && multiTurnTurns && multiTurnTurns.length > 0
                ? t("evalMultiTurnConversation")
                : t("inputAttachmentsFinalReply")}
            </Typography.Title>
            {detail.contentAccess ? (
              <Space orientation="vertical" style={{ width: "100%" }} size={10}>
                {detail.content.source && (
                  <Tag>
                    {t(
                      "importSourceLine",
                      detail.content.source.origin,
                      detail.content.source.tenantId,
                      " ",
                      detail.content.source.threadId,
                      detail.content.source.runId,
                    )}
                  </Tag>
                )}
                {multiTurnTurns && multiTurnTurns.length > 0 ? (
                  <>
                    {multiTurnGoal && (
                      <details className="eval-goal-details">
                        <summary>{t("evalMultiTurnGoalHiddenFromAgent")}</summary>
                        <pre className="eval-json-pre">{multiTurnGoal}</pre>
                      </details>
                    )}
                    <EvaluationToolResponses responses={detail.content.toolResponses} />
                    {detail.content.attachments.length > 0 && (
                      <div className="eval-io-block">
                        <div className="eval-io-head">
                          {t("snapshotAttachments", detail.content.attachments.length)}
                        </div>
                        <div className="eval-io-body">
                          <Space wrap>
                            {detail.content.attachments.map((att) =>
                              att.kind === "protected_copy" ? (
                                <Space key={att.copyId} size={4}>
                                  <Tag>{t("protectedCopySize", att.name, att.sizeBytes)}</Tag>
                                  <Button
                                    size="small"
                                    onClick={() =>
                                      void handleDownloadAttachment(att.copyId, att.name)
                                    }
                                  >
                                    {t("downloadProtectedCopy")}
                                  </Button>
                                </Space>
                              ) : att.kind === "resource" ? (
                                <Tag key={`${att.resourceId}:${att.versionId}`}>
                                  Resource {att.resourceId} ({att.versionId})
                                </Tag>
                              ) : (
                                <Tag key={att.artifactId}>Artifact {att.artifactId}</Tag>
                              ),
                            )}
                          </Space>
                          {downloadError && (
                            <Alert
                              type="error"
                              showIcon
                              title={downloadError}
                              style={{ marginTop: 8 }}
                            />
                          )}
                        </div>
                      </div>
                    )}
                    <div className="eval-chat-turns">
                      {multiTurnTurns.map((turn, turnIndex) => {
                        const turnOccurrence = multiTurnTurns
                          .slice(0, turnIndex)
                          .filter(
                            (prev) =>
                              prev.input === turn.input && prev.finalReply === turn.finalReply,
                          ).length;
                        const turnKey = `${turn.input}:${turn.finalReply ?? ""}:${turnOccurrence}`;
                        return (
                          <div key={turnKey} className="eval-chat-turn">
                            <div className="eval-turn-head">
                              <span>{t("evalMultiTurnTurnN", turnIndex + 1)}</span>
                            </div>
                            <div className="eval-chat-msg is-user">
                              <span className="eval-chat-role">
                                {t("evalMultiTurnUserRole")}
                                <span className="eval-chat-role-sub">
                                  {turn.simulated
                                    ? t("evalMultiTurnSimulatedUser")
                                    : t("evalMultiTurnInitialPrompt")}
                                </span>
                              </span>
                              <p className="eval-chat-bubble">{turn.input}</p>
                            </div>
                            {turn.actualToolCalls.length > 0 && (
                              <div className="eval-chat-msg">
                                <span className="eval-chat-role">
                                  {t("evalMultiTurnToolsRole")}
                                </span>
                                <div className="eval-turn-tools">
                                  {turn.actualToolCalls.map((call, callIdx) => {
                                    const callOccurrence = turn.actualToolCalls
                                      .slice(0, callIdx)
                                      .filter((prev) => prev.toolName === call.toolName).length;
                                    return (
                                      <span
                                        key={`${turnKey}:${call.toolName}:${callOccurrence}`}
                                        className="eval-turn-tool-call eval-mono"
                                      >
                                        {formatTurnToolCall(call)}
                                      </span>
                                    );
                                  })}
                                </div>
                              </div>
                            )}
                            <div className="eval-chat-msg">
                              <span className="eval-chat-role">Agent</span>
                              <div className="eval-chat-reply">
                                {turn.finalReply === undefined ? (
                                  t("evalMultiTurnNoReply")
                                ) : (
                                  <AssistantMarkdown locale={localeOf(t)} text={turn.finalReply} />
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </>
                ) : (
                  <>
                    <div className="eval-io-block">
                      <div className="eval-io-head">{t("caseInputSnapshot")}</div>
                      <div className="eval-io-body">
                        {detail.content.inputText || t("emptyInput")}
                      </div>
                    </div>
                    <EvaluationToolResponses responses={detail.content.toolResponses} />
                    {detail.content.attachments.length > 0 && (
                      <div className="eval-io-block">
                        <div className="eval-io-head">
                          {t("snapshotAttachments", detail.content.attachments.length)}
                        </div>
                        <div className="eval-io-body">
                          <Space wrap>
                            {detail.content.attachments.map((att) =>
                              att.kind === "protected_copy" ? (
                                <Space key={att.copyId} size={4}>
                                  <Tag>{t("protectedCopySize", att.name, att.sizeBytes)}</Tag>
                                  <Button
                                    size="small"
                                    onClick={() =>
                                      void handleDownloadAttachment(att.copyId, att.name)
                                    }
                                  >
                                    {t("downloadProtectedCopy")}
                                  </Button>
                                </Space>
                              ) : att.kind === "resource" ? (
                                <Tag key={`${att.resourceId}:${att.versionId}`}>
                                  Resource {att.resourceId} ({att.versionId})
                                </Tag>
                              ) : (
                                <Tag key={att.artifactId}>Artifact {att.artifactId}</Tag>
                              ),
                            )}
                          </Space>
                          {downloadError && (
                            <Alert
                              type="error"
                              showIcon
                              title={downloadError}
                              style={{ marginTop: 8 }}
                            />
                          )}
                        </div>
                      </div>
                    )}
                    <div className="eval-io-block">
                      <div className="eval-io-head eval-io-head-flex">
                        <span>{t("agentFinalReply")}</span>
                        {detail.content.finalReply && (
                          <Button
                            size="small"
                            type="link"
                            onClick={() => copyToClipboard(detail.content.finalReply ?? "")}
                          >
                            {t("copyFullText")}
                          </Button>
                        )}
                      </div>
                      <div className="eval-io-body">
                        {detail.content.finalReply ??
                          (detail.content.replyBasis === "unjudged"
                            ? t("noEvidenceNoReply")
                            : t("noTextReplyThisRun"))}
                      </div>
                      {detail.content.replyBasis === "historical" && (
                        <div className="eval-io-body" role="note">
                          {t("historicalReplyNote")}
                        </div>
                      )}
                    </div>
                  </>
                )}
              </Space>
            ) : (
              <div className="eval-redacted-box">{t("contentHiddenNoAccess")}</div>
            )}
          </section>

          {!hideEmptyMultiTurnTrace && (
            <section aria-label={t("executionTrace")}>
              <div className="eval-drawer-section-head">
                <div>
                  <Typography.Title level={5} style={{ margin: 0 }}>
                    {t("executionTrace")}
                  </Typography.Title>
                  {trajectory && totalDeltaCount > 0 && (
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {t("traceDefaultSummary", visibleEvents.length, totalDeltaCount, " ")}
                    </Typography.Text>
                  )}
                </div>
                <Space wrap size={8}>
                  {trajectory && totalDeltaCount > 0 && (
                    <Segmented
                      aria-label={t("traceGranularity")}
                      size="small"
                      value={trajMode}
                      onChange={(value) => setTrajMode(value as "key" | "all")}
                      options={[
                        { label: t("keySteps", visibleEvents.length), value: "key" },
                        {
                          label: t("withStreamingDeltas", visibleEvents.length + totalDeltaCount),
                          value: "all",
                        },
                      ]}
                    />
                  )}
                  {detail.run && detail.run.attempts.length > 1 && (
                    <Select
                      aria-label={t("selectRunRecord")}
                      size="small"
                      style={{ minWidth: 220 }}
                      value={
                        selectedAttemptId ??
                        trajectory?.attemptId ??
                        detail.run.attempts[0]?.attemptId
                      }
                      options={detail.run.attempts.map((attempt, index) => ({
                        value: attempt.attemptId,
                        label: t(
                          "runRecordN",
                          index + 1,
                          evidenceStatusInfo(t)[attempt.evidenceStatus].label,
                        ),
                      }))}
                      onChange={(value) => {
                        setSelectedAttemptId(value);
                        setExtraEvents([]);
                        setExtraNextCursor(undefined);
                      }}
                    />
                  )}
                </Space>
              </div>

              {trajectoryQuery.isLoading ? (
                <div className="eval-redesign-state">
                  <Spin aria-label={t("loadingTrace")} />
                </div>
              ) : trajectoryQuery.isError && !authRejected ? (
                <Alert
                  type="error"
                  showIcon
                  title={displayError(trajectoryQuery.error, t)}
                  action={
                    <Button onClick={() => void trajectoryQuery.refetch()}>{t("retry")}</Button>
                  }
                />
              ) : trajectory ? (
                <Space orientation="vertical" style={{ width: "100%", marginTop: 10 }} size={10}>
                  {trajectoryEvidence && trajectory.evidenceStatus !== "available" && (
                    <Alert
                      type={trajectoryEvidence.tone === "warning" ? "warning" : "info"}
                      showIcon
                      title={trajectoryEvidence.label}
                      description={
                        describeEvidenceGaps(trajectoryGaps, requiresToolArguments, t) ??
                        trajectoryEvidence.detail
                      }
                    />
                  )}

                  {allEvents.length === 0 ? (
                    <Typography.Text type="secondary">{t("noTraceEvents")}</Typography.Text>
                  ) : (
                    <>
                      <section className="eval-traj-lanes" aria-label={t("threeLaneOverview")}>
                        {(["run", "model", "tool"] as const).map((lane) => {
                          const laneEvents = visibleEvents.filter((ev) => ev.lane === lane);
                          const total = Math.max(visibleEvents.length, 1);
                          return (
                            <div key={lane} className="eval-traj-lane">
                              <span>{laneLabels(t)[lane]}</span>
                              <div className="eval-traj-track">
                                {laneEvents.map((ev) => {
                                  const idx = visibleEvents.indexOf(ev);
                                  const leftPct = (idx / total) * 100;
                                  const widthPct = Math.max(100 / total, 4);
                                  return (
                                    <button
                                      key={`${ev.sequence}-${ev.kind}`}
                                      type="button"
                                      className={`eval-traj-bar is-${lane}${expandedEventSeq === ev.sequence ? " is-selected" : ""}`}
                                      style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                                      title={`#${ev.sequence} ${ev.kind}`}
                                      onClick={() =>
                                        setExpandedEventSeq((prev) =>
                                          prev === ev.sequence ? undefined : ev.sequence,
                                        )
                                      }
                                    />
                                  );
                                })}
                              </div>
                            </div>
                          );
                        })}
                      </section>

                      <div className="eval-traj-ledger">
                        {visibleEvents.map((ev) => {
                          const isExpanded = expandedEventSeq === ev.sequence;
                          const content: TrajectoryEventContent | undefined =
                            trajectory.contentAccess && "content" in ev
                              ? (ev.content as TrajectoryEventContent | undefined)
                              : undefined;
                          const argumentLabel =
                            content?.argumentStatus && argumentLabels[content.argumentStatus];
                          return (
                            <div
                              key={`${ev.sequence}-${ev.kind}`}
                              className={`eval-traj-entry${isExpanded ? " is-selected" : ""}`}
                            >
                              <button
                                type="button"
                                className="eval-traj-entry-btn"
                                aria-expanded={isExpanded}
                                onClick={() =>
                                  setExpandedEventSeq((prev) =>
                                    prev === ev.sequence ? undefined : ev.sequence,
                                  )
                                }
                              >
                                <span className="eval-traj-caret" aria-hidden="true">
                                  {isExpanded ? "▾" : "▸"}
                                </span>
                                <span className="eval-mono">#{ev.sequence}</span>
                                <Tag>{laneLabels(t)[ev.lane]}</Tag>
                                <strong className="eval-mono">{ev.kind}</strong>
                                <span className="eval-traj-summary">
                                  {content?.toolName
                                    ? t("toolLabel", content.toolName)
                                    : content?.modelId
                                      ? t("modelN", content.modelId)
                                      : content?.text
                                        ? content.text.slice(0, 60)
                                        : content?.reasoning
                                          ? content.reasoning.slice(0, 60)
                                          : trajectory.contentAccess
                                            ? (ev.callId ?? "—")
                                            : t("contentRedactedParen")}
                                  {argumentLabel && ` · ${argumentLabel}`}
                                  {content?.fields?.configured === true &&
                                    ` · ${t("configuredToolResponseUsed")}`}
                                </span>
                                <span className="eval-mono eval-traj-time">
                                  {formatTimestamp(ev.occurredAt, localeOf(t))}
                                </span>
                              </button>
                              {isExpanded && (
                                <div className="eval-traj-detail">
                                  {trajectory.contentAccess && content ? (
                                    <pre className="eval-json-pre">
                                      {JSON.stringify(content, null, 2)}
                                    </pre>
                                  ) : (
                                    <Typography.Text type="secondary">
                                      {trajectory.contentAccess
                                        ? t("noExtraPayload")
                                        : t("eventContentHidden")}
                                    </Typography.Text>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })}
                        {deltaEvents.length > 0 && (
                          <details
                            className="eval-traj-delta-group"
                            open={trajMode === "all"}
                            onToggle={(event) => {
                              const opened = event.currentTarget.open;
                              setTrajMode(opened ? "all" : "key");
                            }}
                          >
                            <summary>{formatDeltaGroupSummary(deltaEvents, t)}</summary>
                            <div className="eval-traj-delta-list">
                              {deltaEvents.map((ev) => {
                                const content: TrajectoryEventContent | undefined =
                                  trajectory.contentAccess && "content" in ev
                                    ? (ev.content as TrajectoryEventContent | undefined)
                                    : undefined;
                                const deltaPayload =
                                  content?.text ?? content?.reasoning ?? t("noTextPayload");
                                return (
                                  <div key={`${ev.sequence}-${ev.kind}`}>
                                    <span className="eval-mono">#{ev.sequence}</span>{" "}
                                    <span className="eval-traj-delta-kind">{ev.kind}</span>{" "}
                                    <span>
                                      {trajectory.contentAccess
                                        ? deltaPayload
                                        : t("contentRedactedParen")}
                                    </span>
                                  </div>
                                );
                              })}
                            </div>
                          </details>
                        )}
                      </div>

                      {nextTrajectoryCursor && (
                        <Button
                          size="small"
                          loading={loadingMore}
                          onClick={() => void loadMoreTrajectory()}
                        >
                          {t("loadMoreTraceEvents")}
                        </Button>
                      )}
                    </>
                  )}
                </Space>
              ) : null}
            </section>
          )}
        </Space>
      )}
    </Drawer>
  );
}
