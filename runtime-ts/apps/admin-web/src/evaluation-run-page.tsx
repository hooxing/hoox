import {
  CaretDownOutlined,
  CaretRightOutlined,
  CopyOutlined,
  FileDoneOutlined,
  LoadingOutlined,
  RightOutlined,
  StopOutlined,
} from "@ant-design/icons";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Alert, Button, Spin } from "antd";
import { useState } from "react";
import { displayError } from "./admin-error-message.js";
import { formatRelativeAgentTime, VersionBadge, versionKindFor } from "./agent-ui.js";
import { stopReasonShortLabel } from "./evaluation-multiturn.js";
import type { EvaluationRedesignApiContract } from "./evaluation-redesign-api.js";
import {
  batchStatusLabels,
  batchWaitText,
  evaluationRedesignKey,
  evaluationRedesignReauthorize,
  formatLatencyMs,
  formatUsageCosts,
  formatUsageTokens,
  isBatchActive,
  useEvaluationSessionIdentity,
} from "./evaluation-redesign-session.js";
import {
  type AgentRevisionSummaryItem,
  buildRevisionLabelMap,
  lookupRevisionLabel,
} from "./evaluation-revision-labels.js";
import {
  CaseDrawer,
  type MatrixRow,
  OutcomeTag,
  RevokedNotice,
  useBatchMatrix,
  useEvaluationView,
  useRevokeOnDenied,
  useRevokeOnDowngrade,
} from "./evaluation-view-shared.js";
import { useAdminCopy } from "./i18n/copy.js";

/** 未通过排最前，其次是没有结论和只计分的，最后是通过。 */
const outcomeRank = {
  failed: 0,
  unknown: 1,
  scored: 2,
  cancelled: 3,
  running: 4,
  queued: 5,
  pending: 5,
  not_in_batch: 5,
  passed: 6,
} as const;

export interface EvaluationRunPageProps {
  readonly api: EvaluationRedesignApiContract;
  readonly definitionId: string;
  readonly agentName: string;
  readonly onlineRevisionId: string | undefined;
  readonly revisions: readonly AgentRevisionSummaryItem[];
  readonly suiteId: string;
  readonly batchId: string;
  readonly caseId: string | undefined;
  readonly onCase: (caseId: string | undefined) => void;
  readonly onOpenBatch: (batchId: string) => void;
  readonly onOpenSuite: (suiteId: string, caseId?: string) => void;
  /** 用同一评测集和版本重新发起。 */
  readonly onRelaunch: (revisionId: string) => void;
  readonly onCompare: (baseBatchId: string) => void;
  readonly onPublish?: ((revisionId: string) => void) | undefined;
  readonly onOpenRun?: ((tenantId: string, runId: string) => void) | undefined;
}

export function EvaluationRunPage(props: EvaluationRunPageProps) {
  const { session } = useEvaluationSessionIdentity(props.api);
  // 换了登录会话就整页重建，不沿用上一会话读到的内容和失权结论。
  return <SessionEvaluationRunPage key={session} {...props} />;
}

function SessionEvaluationRunPage({
  api,
  definitionId,
  agentName,
  onlineRevisionId,
  revisions,
  suiteId,
  batchId,
  caseId,
  onCase,
  onOpenBatch,
  onOpenSuite,
  onRelaunch,
  onCompare,
  onPublish,
  onOpenRun,
}: EvaluationRunPageProps) {
  const { t } = useAdminCopy();
  const view = useEvaluationView(api);
  const options = { gcTime: 0, staleTime: 0, retry: false } as const;
  const suite = useQuery({
    ...options,
    ...evaluationRedesignReauthorize,
    queryKey: evaluationRedesignKey(view.session, "suite", suiteId),
    enabled: !view.revoked,
    queryFn: () => api.getSuite(suiteId),
  });
  const batch = useQuery({
    ...options,
    queryKey: evaluationRedesignKey(view.session, "batch", suiteId, batchId),
    enabled: !view.revoked,
    queryFn: () => api.getBatch(suiteId, batchId),
    refetchInterval: (query) =>
      query.state.data && isBatchActive(query.state.data.status) ? 2_000 : false,
  });
  // 连跑的其他几次只有评测历史接口给出。
  const history = useQuery({
    ...options,
    queryKey: evaluationRedesignKey(view.session, "samples", definitionId, suiteId, batchId),
    enabled: !view.revoked && batch.data?.sampleGroupId !== undefined,
    queryFn: () => api.listAgentBatches({ definitionId, suiteId, limit: 100 }),
    refetchInterval: (query) =>
      query.state.data?.items.some((item) => isBatchActive(item.status)) ? 2_000 : false,
  });
  const summary = history.data?.items.find((item) => item.batchId === batchId);
  const samples = summary?.samples;
  const sampled = batch.data?.sampleGroupId === undefined || history.isFetched;
  const matrix = useBatchMatrix(
    api,
    view.session,
    suiteId,
    !view.revoked && batch.data && sampled
      ? (samples?.map((item) => item.batchId) ?? [batchId])
      : [],
  );
  const comparable =
    onlineRevisionId !== undefined &&
    batch.data?.status === "completed" &&
    batch.data.target.revisionId !== onlineRevisionId;
  const online = useQuery({
    ...options,
    queryKey: evaluationRedesignKey(
      view.session,
      "online-batch",
      definitionId,
      suiteId,
      onlineRevisionId ?? "",
    ),
    enabled: !view.revoked && comparable,
    queryFn: () =>
      api.listAgentBatches({
        definitionId,
        suiteId,
        ...(onlineRevisionId ? { revisionId: onlineRevisionId } : {}),
        limit: 20,
      }),
  });
  const onlineBatchId = comparable
    ? online.data?.items.find((item) => item.status === "completed")?.batchId
    : undefined;
  const [usageOpen, setUsageOpen] = useState(false);
  const cancel = useMutation({
    mutationKey: evaluationRedesignKey(view.session, "cancel-batch"),
    mutationFn: () => api.cancelBatch(suiteId, batchId),
    onSettled: () => batch.refetch(),
  });
  useRevokeOnDowngrade(view.revoke, suite.data?.contentAccess);
  useRevokeOnDenied(
    view.revoke,
    suite.error,
    batch.error,
    history.error,
    matrix.error,
    online.error,
  );

  if (view.revoked) return <RevokedNotice />;
  const failure = batch.error ?? suite.error ?? matrix.error ?? cancel.error;
  const run = batch.data;
  if (!run || !suite.data) {
    return (
      <div className="ev-page">
        {failure ? (
          <Alert type="error" showIcon title={displayError(failure, t)} />
        ) : (
          <Spin aria-label={t("loading")} />
        )}
      </div>
    );
  }

  const columns = matrix.data?.columns ?? [];
  const column = columns.find((item) => item.batchId === batchId);
  const cellOf = (row: MatrixRow) => row.cells.find((cell) => cell.batchId === batchId);
  const rows = [...(matrix.data?.rows ?? [])].sort(
    (left, right) =>
      outcomeRank[cellOf(left)?.outcome ?? "pending"] -
      outcomeRank[cellOf(right)?.outcome ?? "pending"],
  );
  const multiTurn = rows.some((row) => cellOf(row)?.turnCount !== undefined);
  const revisionInfo = lookupRevisionLabel(
    buildRevisionLabelMap(revisions),
    definitionId,
    run.target.revisionId,
  );
  const revision = revisionInfo?.sequenceNumber ?? summary?.revision;
  const sampleIndex = samples?.findIndex((item) => item.batchId === batchId) ?? -1;
  const revisionStatus = run.target.revisionStatus;
  const contentChanged = suite.data.contentVersion !== run.suiteVersion;
  const usage = run.metrics.runUsage;

  const decided = run.passedCases + run.failedCases;
  const scoredCases = run.scoredCases ?? 0;
  const pending = run.totalCases - decided - run.unknownCases - scoredCases - run.cancelledCases;
  const passNote = [
    decided > 0 ? t("evalCasesOf", run.passedCases, decided) : "",
    run.unknownCases > 0 ? t("evrUnknownCount", run.unknownCases) : "",
    scoredCases > 0 ? t("evalScoredCount", scoredCases) : "",
    run.cancelledCases > 0 ? t("evrCancelled", run.cancelledCases) : "",
    pending > 0 ? t("evalPendingCount", pending) : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const metricTitle = (label: string) =>
    sampleIndex >= 0 ? t("evalMetricNth", label, sampleIndex + 1) : label;
  const group = run.sampleGroup;
  const repeatMetrics =
    group && group.repeatCount > 1 && group.requiredCases > 0
      ? [
          {
            label: t("evalAtLeastOnce"),
            cases: group.passedAtLeastOnceCases,
            note: `pass@${group.repeatCount}`,
          },
          {
            label: t("evalEveryTime"),
            cases: group.passedEveryTimeCases,
            note: `pass^${group.repeatCount}`,
          },
        ]
      : [];

  return (
    <div className="ev-page">
      <div className="ev-crumbs">
        <button type="button" className="ev-link-chip" onClick={() => onOpenSuite(suiteId)}>
          <span className="ev-suite-icon" aria-hidden="true">
            <FileDoneOutlined />
          </span>
          {suite.data.name} <RightOutlined />
        </button>
        {revision !== undefined && (
          <VersionBadge
            revision={revision}
            kind={versionKindFor(
              { id: run.target.revisionId, status: revisionStatus },
              onlineRevisionId,
            )}
          />
        )}
        <span className="ev-when">
          <time dateTime={run.createdAt}>{formatRelativeAgentTime(run.createdAt, t)}</time>
          {samples && ` · ${t("evalRanTimes", samples.length)}`}
        </span>
        {run.status !== "completed" && (
          <span className="ev-pill">
            {isBatchActive(run.status) && <LoadingOutlined aria-hidden="true" />}
            {run.status === "cancelled" && <StopOutlined aria-hidden="true" />}
            {batchStatusLabels(t)[run.status]}
          </span>
        )}
        {contentChanged && <span className="ev-pill is-warning">{t("evrSuiteChanged")}</span>}
        <Button
          type="text"
          size="small"
          icon={<CopyOutlined />}
          aria-label={t("evrCopyBatchId")}
          onClick={() => void navigator.clipboard?.writeText(batchId).catch(() => undefined)}
        />
        {run.waitReason && <span role="status">{batchWaitText(run, t)}</span>}
        <span className="ev-spacer" />
        {run.canCancel && (
          <Button
            icon={<StopOutlined />}
            loading={cancel.isPending}
            onClick={() => cancel.mutate()}
          >
            {t("evrCancel")}
          </Button>
        )}
        {onlineBatchId && (
          <Button onClick={() => onCompare(onlineBatchId)}>{t("evalCompareOnline")}</Button>
        )}
        {suite.data.status === "active" &&
          revisionStatus !== "revoked" &&
          !isBatchActive(run.status) && (
            <Button onClick={() => onRelaunch(run.target.revisionId)}>{t("evrRerun")}</Button>
          )}
        {onPublish && revisionStatus === "draft" && run.status === "completed" && (
          <Button onClick={() => onPublish(run.target.revisionId)}>{t("evrPublish")}</Button>
        )}
      </div>
      {failure && <Alert type="error" showIcon title={displayError(failure, t)} />}

      <section className="ev-card ev-summary" aria-label={t("evrResult")}>
        <div className="ev-metrics">
          <dl className="ev-metric">
            <dt>{metricTitle(t("evalPassRate"))}</dt>
            <dd className="ev-big">
              {run.passRate === null ? (
                <strong>—</strong>
              ) : (
                <>
                  <strong>{Math.round(run.passRate * 100)}</strong>
                  <span>%</span>
                </>
              )}
            </dd>
            <dd>{passNote}</dd>
          </dl>
          {typeof run.averageScore === "number" && (
            <dl className="ev-metric">
              <dt>{metricTitle(t("evalAverageScore"))}</dt>
              <dd className="ev-big">
                <strong>{run.averageScore.toFixed(2)}</strong>
              </dd>
            </dl>
          )}
          {repeatMetrics.map((metric, index) => (
            <dl
              key={metric.note}
              className={index === 0 ? "ev-metric is-repeat is-first" : "ev-metric is-repeat"}
            >
              <dt>{metric.label}</dt>
              <dd className="ev-big">
                <strong>{metric.cases}</strong>
                <span>/{t("evrCases", group?.requiredCases ?? 0)}</span>
              </dd>
              <dd>{metric.note}</dd>
            </dl>
          ))}
        </div>
        <div className="ev-summary-foot">
          {samples && (
            <ul className="ev-samples" aria-label={t("evrRepeat")}>
              {samples.map((sample, index) => {
                // 样本摘要没有未通过数，从同一次历史读取里取；分母与通过率一致。
                const failed = history.data?.items.find(
                  (item) => item.batchId === sample.batchId,
                )?.failedCases;
                const judged = sample.passedCases + (failed ?? 0);
                return (
                  <li key={sample.batchId}>
                    <button
                      type="button"
                      aria-current={sample.batchId === batchId}
                      onClick={() => onOpenBatch(sample.batchId)}
                    >
                      {t("evrNth", index + 1)}
                      <span>{judged > 0 ? `${sample.passedCases}/${judged}` : "—"}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          <span className="ev-spacer" />
          <Button
            type="text"
            aria-expanded={usageOpen}
            icon={usageOpen ? <CaretDownOutlined /> : <CaretRightOutlined />}
            onClick={() => setUsageOpen(!usageOpen)}
          >
            {t("evrUsage")}
          </Button>
        </div>
        {usageOpen && (
          <dl className="ev-usage">
            <div>
              <dt>{t("evrAverageDuration")}</dt>
              <dd>{formatLatencyMs(run.metrics.averageLatencyMs)}</dd>
            </div>
            <div>
              <dt>Token</dt>
              <dd>{formatUsageTokens(usage, t)}</dd>
            </div>
            <div>
              <dt>{t("evrCost")}</dt>
              <dd>{formatUsageCosts(usage, t)}</dd>
            </div>
            <div>
              <dt>{t("evrReviewUsage")}</dt>
              <dd>{formatUsageTokens(run.metrics.reviewUsage, t)}</dd>
            </div>
          </dl>
        )}
      </section>

      <section className="ev-card">
        {matrix.isPending ? (
          <Spin aria-label={t("loading")} />
        ) : (
          <table className="ev-table">
            <thead>
              <tr>
                <th>{t("evalThisResult")}</th>
                <th>{t("evrCase")}</th>
                {multiTurn && <th>{t("evrMultiTurn")}</th>}
                {samples && <th>{t("evrRepeats", samples.length)}</th>}
                <th className="ev-num">{t("evrScore")}</th>
                <td />
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const cell = cellOf(row);
                const passed = row.cells.filter((item) => item.outcome === "passed").length;
                return (
                  <tr key={row.caseId}>
                    <td>
                      {cell && (
                        <OutcomeTag
                          outcome={cell.outcome}
                          waitingForScript={cell.waitingForScript}
                        />
                      )}
                    </td>
                    <th scope="row">
                      <button type="button" onClick={() => onCase(row.caseId)}>
                        {row.name}
                      </button>
                    </th>
                    {multiTurn && (
                      <td>
                        {cell?.turnCount !== undefined && (
                          <span className="ev-pill">
                            {t("evalMultiTurnTurnsTag", cell.turnCount)}
                            {cell.stopReason && ` · ${stopReasonShortLabel(cell.stopReason, t)}`}
                          </span>
                        )}
                      </td>
                    )}
                    {samples && (
                      <td>
                        {row.cells.every((item) => item.outcome === "scored") ? (
                          "—"
                        ) : (
                          <span
                            className="ev-dots"
                            role="img"
                            aria-label={t("evalRepeatPassed", passed, row.cells.length)}
                          >
                            {row.cells.map((item) => (
                              <i key={item.batchId} className={`is-${item.outcome}`} />
                            ))}
                          </span>
                        )}
                      </td>
                    )}
                    <td className="ev-num">
                      {cell?.score === undefined ? "—" : cell.score.toFixed(2)}
                    </td>
                    <td className="ev-row-chevron" aria-hidden="true">
                      <RightOutlined />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      {caseId && (
        <CaseDrawer
          api={api}
          session={view.session}
          sessionToken={view.sessionToken}
          suiteId={suiteId}
          batchId={batchId}
          caseIds={rows.map((row) => row.caseId)}
          caseId={caseId}
          column={column}
          agentName={agentName}
          revisionInfo={revisionInfo}
          repeatInfo={
            samples && sampleIndex >= 0
              ? { index: sampleIndex + 1, total: samples.length }
              : undefined
          }
          hadContentAccess={suite.data.contentAccess}
          onSelect={onCase}
          onClose={() => onCase(undefined)}
          onAccessRevoked={view.revoke}
          onOpenRun={onOpenRun}
          onEditChecks={(target) => onOpenSuite(suiteId, target)}
        />
      )}
    </div>
  );
}
