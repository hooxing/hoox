import {
  CheckOutlined,
  ClockCircleOutlined,
  CopyOutlined,
  FileDoneOutlined,
  LoadingOutlined,
  RightOutlined,
  StopOutlined,
} from "@ant-design/icons";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Alert, Button, Spin } from "antd";
import { displayError } from "./admin-error-message.js";
import { AgentAvatar, formatRelativeAgentTime, VersionBadge, versionKindFor } from "./agent-ui.js";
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
  Score,
  ScoreBar,
  useBatchMatrix,
  useEvaluationView,
  useRevokeOnDenied,
  useRevokeOnDowngrade,
} from "./evaluation-view-shared.js";
import { useAdminCopy } from "./i18n/copy.js";

/** 未通过排最前，其次是没有结论的，最后是通过。 */
const outcomeRank = {
  failed: 0,
  unknown: 1,
  cancelled: 2,
  running: 3,
  queued: 4,
  pending: 4,
  not_in_batch: 4,
  scored: 5,
  passed: 5,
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
  readonly onOpenSuite: (suiteId: string) => void;
  readonly onOpenAgent: () => void;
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
  onOpenAgent,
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
  const cancel = useMutation({
    mutationKey: evaluationRedesignKey(view.session, "cancel-batch"),
    mutationFn: () => api.cancelBatch(suiteId, batchId),
    onSettled: () => batch.refetch(),
  });
  useRevokeOnDowngrade(view.revoke, suite.data?.contentAccess);
  useRevokeOnDenied(view.revoke, suite.error, batch.error, history.error, matrix.error);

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

  return (
    <div className="ev-page">
      <div className="ev-crumbs">
        <button type="button" className="ev-link-chip" onClick={onOpenAgent}>
          <AgentAvatar name={agentName} size="sm" /> {agentName} <RightOutlined />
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
        <button type="button" className="ev-link-chip" onClick={() => onOpenSuite(suiteId)}>
          <span className="ev-suite-icon" aria-hidden="true">
            <FileDoneOutlined />
          </span>
          {suite.data.name} <RightOutlined />
        </button>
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
        {onPublish && revisionStatus === "draft" && run.status === "completed" && (
          <Button onClick={() => onPublish(run.target.revisionId)}>{t("evrPublish")}</Button>
        )}
      </div>
      <div className="ev-meta">
        <span className="ev-pill">
          {run.status === "completed" && <CheckOutlined aria-hidden="true" />}
          {isBatchActive(run.status) && <LoadingOutlined aria-hidden="true" />}
          {run.status === "cancelled" && <StopOutlined aria-hidden="true" />}
          {batchStatusLabels(t)[run.status]}
        </span>
        <time className="ev-pill" dateTime={run.createdAt}>
          <ClockCircleOutlined aria-hidden="true" />
          {formatRelativeAgentTime(run.createdAt, t)}
        </time>
        {contentChanged && <span className="ev-pill is-warning">{t("evrSuiteChanged")}</span>}
        <Button
          type="text"
          size="small"
          icon={<CopyOutlined />}
          aria-label={t("evrCopyBatchId")}
          onClick={() => void navigator.clipboard?.writeText(batchId).catch(() => undefined)}
        />
        {run.waitReason && <span role="status">{batchWaitText(run, t)}</span>}
      </div>
      {failure && <Alert type="error" showIcon title={displayError(failure, t)} />}

      <section className="ev-card ev-summary" aria-label={t("evrResult")}>
        <p className="ev-big">
          <strong>{run.passedCases}</strong>
          <span>/ {t("evrCases", run.totalCases)}</span>
        </p>
        <div className="ev-summary-bar">
          <ScoreBar passed={run.passedCases} failed={run.failedCases} total={run.totalCases} />
          <div>
            <span className="ev-tag is-passed">{t("evrPassed", run.passedCases)}</span>
            {run.failedCases > 0 && (
              <span className="ev-tag is-failed">{t("evrFailed", run.failedCases)}</span>
            )}
            {run.unknownCases > 0 && (
              <span className="ev-tag is-unknown">{t("evrUnknownCount", run.unknownCases)}</span>
            )}
            {run.cancelledCases > 0 && (
              <span className="ev-tag is-cancelled">{t("evrCancelled", run.cancelledCases)}</span>
            )}
          </div>
        </div>
        {samples && (
          <ul className="ev-samples" aria-label={t("evrRepeat")}>
            {samples.map((sample, index) => (
              <li key={sample.batchId}>
                <button
                  type="button"
                  aria-current={sample.batchId === batchId}
                  onClick={() => onOpenBatch(sample.batchId)}
                >
                  <span className="ev-sample-head">
                    {t("evrNth", index + 1)}
                    {sample.batchId === batchId ? (
                      <small>{t("evrViewing")}</small>
                    ) : (
                      <RightOutlined aria-hidden="true" />
                    )}
                  </span>
                  <Score passed={sample.passedCases} total={sample.totalCases} />
                  <ScoreBar
                    passed={sample.passedCases}
                    // 样本摘要没有未通过数；运行中、取消和无法判定的题不能算进去。
                    failed={
                      history.data?.items.find((item) => item.batchId === sample.batchId)
                        ?.failedCases ?? 0
                    }
                    total={sample.totalCases}
                  />
                </button>
              </li>
            ))}
          </ul>
        )}
        <details>
          <summary>{t("evrUsage")}</summary>
          <dl>
            <dt>{t("evrAverageDuration")}</dt>
            <dd>{formatLatencyMs(run.metrics.averageLatencyMs)}</dd>
            <dt>Token</dt>
            <dd>{formatUsageTokens(usage, t)}</dd>
            <dt>{t("evrCost")}</dt>
            <dd>{formatUsageCosts(usage, t)}</dd>
            <dt>{t("evrReviewUsage")}</dt>
            <dd>{formatUsageTokens(run.metrics.reviewUsage, t)}</dd>
          </dl>
        </details>
      </section>

      <section className="ev-card">
        {matrix.isPending ? (
          <Spin aria-label={t("loading")} />
        ) : (
          <table className="ev-table">
            <thead>
              <tr>
                <th>{t("evrResult")}</th>
                <th>{t("evrCase")}</th>
                {multiTurn && <th>{t("evrMultiTurn")}</th>}
                {samples && <th>{t("evrRepeats", samples.length)}</th>}
                <th>{t("evrScore")}</th>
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
                        <span className="ev-dots" aria-hidden="true">
                          {row.cells.map((item) => (
                            <i key={item.batchId} className={`is-${item.outcome}`} />
                          ))}
                        </span>{" "}
                        {passed}/{row.cells.length}
                      </td>
                    )}
                    <td>{cell?.score === undefined ? "" : cell.score.toFixed(2)}</td>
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
        />
      )}
    </div>
  );
}
