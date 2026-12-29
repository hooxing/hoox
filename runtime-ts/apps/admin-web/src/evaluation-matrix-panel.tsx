import type { EvaluationBatchSummary, EvaluationSuiteDetail } from "@hoox/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Empty, Segmented, Select, Space, Spin, Tag } from "antd";
import { useEffect, useMemo, useState } from "react";
import { displayError } from "./admin-error-message.js";
import { isWriteDiscarded } from "./api.js";
import { computeSampleGroupOrder, stopReasonShortLabel } from "./evaluation-multiturn.js";
import type {
  EvaluationRedesignAgentApiContract,
  EvaluationRedesignApiContract,
} from "./evaluation-redesign-api.js";
import {
  batchStatusLabels,
  batchWaitText,
  changeReasonLabels,
  evaluationRedesignKey,
  formatCoverageBadge,
  formatLatencyMs,
  formatPassRate,
  formatPassRateDelta,
  formatUsageCosts,
  formatUsageTokens,
  isAuthDenied,
  isBatchActive,
  outcomeLabels,
} from "./evaluation-redesign-session.js";
import { EvaluationResultDrawer } from "./evaluation-result-drawer.js";
import {
  formatRevisionLabel,
  formatRevisionTooltip,
  lookupRevisionLabel,
  RevisionLabel,
  useAgentRevisionLabelMap,
} from "./evaluation-revision-labels.js";
import { useAdminCopy } from "./i18n/copy.js";
import { CopyIdButton } from "./identifier.js";
import { PlatformDate } from "./platform-page.js";

const MAX_MATRIX_COLUMNS = 6;

export interface EvaluationMatrixPanelProps {
  readonly api: EvaluationRedesignApiContract;
  readonly agents: EvaluationRedesignAgentApiContract;
  readonly session: string;
  readonly sessionToken: string | undefined;
  readonly suite: EvaluationSuiteDetail;
  readonly hadContentAccess: boolean;
  readonly agentNameById: ReadonlyMap<string, string>;
  readonly initialBatchIds?: readonly string[];
  readonly onAccessRevoked: () => void;
  readonly onOpenLaunch: () => void;
  readonly onOpenAgent?: (definitionId: string) => void;
  readonly onOpenRun?: (tenantId: string, runId: string) => void;
}

export function EvaluationMatrixPanel({
  api,
  agents,
  session,
  sessionToken,
  suite,
  hadContentAccess,
  agentNameById,
  initialBatchIds,
  onAccessRevoked,
  onOpenLaunch,
  onOpenAgent,
  onOpenRun,
}: EvaluationMatrixPanelProps) {
  const { t } = useAdminCopy();
  const queryClient = useQueryClient();
  const [selectedBatchIds, setSelectedBatchIds] = useState<readonly string[] | undefined>(() =>
    initialBatchIds && initialBatchIds.length > 0
      ? [...new Set(initialBatchIds)].slice(0, MAX_MATRIX_COLUMNS)
      : undefined,
  );
  const [baselineBatchId, setBaselineBatchId] = useState<string | undefined>(undefined);
  const [sampleGroupId, setSampleGroupId] = useState<string>();
  const [changeFilter, setChangeFilter] = useState<"all" | "changed" | "regressed">("all");
  const [cursorHistory, setCursorHistory] = useState<(string | undefined)[]>([undefined]);
  const [activeCell, setActiveCell] = useState<{
    readonly batchId: string;
    readonly caseId: string;
  }>();
  const [cancelNotice, setCancelNotice] = useState<string>();
  const [extraBatches, setExtraBatches] = useState<readonly EvaluationBatchSummary[]>([]);
  const [extraBatchesNextCursor, setExtraBatchesNextCursor] = useState<string | undefined>(
    undefined,
  );
  const [loadingMoreBatches, setLoadingMoreBatches] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);

  const currentCursor = cursorHistory[cursorHistory.length - 1];
  const resetPagination = () => setCursorHistory([undefined]);

  const batchesQuery = useQuery({
    queryKey: evaluationRedesignKey(session, "batches", suite.suiteId),
    queryFn: () => api.listBatches(suite.suiteId, { limit: 50 }),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });

  const nextBatchesCursor =
    extraBatches.length > 0 ? extraBatchesNextCursor : batchesQuery.data?.nextCursor;

  async function loadMoreBatches() {
    if (!nextBatchesCursor || loadingMoreBatches) return;
    setLoadingMoreBatches(true);
    try {
      const page = await api.listBatches(suite.suiteId, {
        cursor: nextBatchesCursor,
        limit: 50,
      });
      setExtraBatches((prev) => [...prev, ...page.items]);
      setExtraBatchesNextCursor(page.nextCursor);
    } catch (caught) {
      if (isAuthDenied(caught)) {
        onAccessRevoked();
      }
    } finally {
      setLoadingMoreBatches(false);
    }
  }

  const batchIdsParam =
    selectedBatchIds && selectedBatchIds.length > 0 ? selectedBatchIds.join(",") : undefined;

  const matrixQuery = useQuery({
    queryKey: evaluationRedesignKey(
      session,
      "matrix",
      suite.suiteId,
      batchIdsParam ?? "",
      sampleGroupId ?? "",
      baselineBatchId ?? "",
      changeFilter,
      currentCursor ?? "",
    ),
    queryFn: () =>
      api.getMatrix(suite.suiteId, {
        ...(batchIdsParam === undefined ? {} : { batchIds: batchIdsParam }),
        ...(sampleGroupId === undefined ? {} : { sampleGroupId }),
        ...(baselineBatchId === undefined ? {} : { baselineBatchId }),
        change: changeFilter,
        ...(currentCursor === undefined ? {} : { cursor: currentCursor }),
        limit: 50,
      }),
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchInterval: (query) => {
      const cols = query.state.data?.columns ?? [];
      return cols.some((col) => isBatchActive(col.status)) ? 2_000 : false;
    },
  });

  const cancelMutation = useMutation({
    gcTime: 0,
    mutationKey: evaluationRedesignKey(session, "cancel-batch", suite.suiteId),
    mutationFn: (batchId: string) => api.cancelBatch(suite.suiteId, batchId),
    onSuccess: async (result) => {
      const msg =
        result.cancellation === "requested"
          ? t("cancelRequested", result.batchId)
          : result.cancellation === "already_requested"
            ? t("alreadyCancelling", result.batchId)
            : t("alreadyFinished", result.batchId);
      setCancelNotice(msg);
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: evaluationRedesignKey(session, "matrix", suite.suiteId),
        }),
        queryClient.invalidateQueries({
          queryKey: evaluationRedesignKey(session, "batches", suite.suiteId),
        }),
      ]);
    },
  });

  useEffect(() => {
    if (
      isAuthDenied(matrixQuery.error) ||
      isAuthDenied(batchesQuery.error) ||
      isAuthDenied(cancelMutation.error)
    ) {
      setActiveCell(undefined);
      onAccessRevoked();
    }
  }, [matrixQuery.error, batchesQuery.error, cancelMutation.error, onAccessRevoked]);

  const matrix = matrixQuery.data;
  const columns = matrix?.columns ?? [];
  const rows = matrix?.rows ?? [];
  const effectiveBaselineId = matrix?.baselineBatchId ?? baselineBatchId ?? undefined;

  const allBatches = useMemo(() => {
    const byId = new Map<string, EvaluationBatchSummary>();
    for (const item of batchesQuery.data?.items ?? []) byId.set(item.batchId, item);
    for (const item of extraBatches) {
      if (!byId.has(item.batchId)) byId.set(item.batchId, item);
    }
    for (const col of columns) {
      if (!byId.has(col.batchId)) byId.set(col.batchId, col);
    }
    return [...byId.values()];
  }, [batchesQuery.data, extraBatches, columns]);

  const revisionMap = useAgentRevisionLabelMap({
    agents,
    session,
    definitionIds: allBatches.map((item) => item.target.definitionId),
  });

  const sampleOrderByBatchId = useMemo(
    () => computeSampleGroupOrder([...columns, ...allBatches]),
    [columns, allBatches],
  );

  const batchOptions = useMemo(
    () =>
      allBatches.map((item) => {
        const agentName =
          agentNameById.get(item.target.definitionId) ?? t("evaluationAgentUnavailable");
        const info = lookupRevisionLabel(
          revisionMap,
          item.target.definitionId,
          item.target.revisionId,
        );
        const revisionLabel = formatRevisionLabel(
          {
            info,
            fallbackStatus: item.target.revisionStatus,
          },
          t,
        );
        const repeatOrder = sampleOrderByBatchId.get(item.batchId);
        const repeatSuffix = repeatOrder
          ? ` · ${t("evalMultiTurnRepeatN", repeatOrder.index)}`
          : "";
        return {
          value: item.batchId,
          label: `${agentName} · ${revisionLabel}${repeatSuffix} · v${item.suiteVersion} · ${formatPassRate(item.passRate)}`,
          title: formatRevisionTooltip(info, t),
        };
      }),
    [allBatches, agentNameById, revisionMap, sampleOrderByBatchId, t],
  );

  const baselineOptions = useMemo(
    () =>
      columns.map((col) => {
        const agentName =
          agentNameById.get(col.target.definitionId) ?? t("evaluationAgentUnavailable");
        const info = lookupRevisionLabel(
          revisionMap,
          col.target.definitionId,
          col.target.revisionId,
        );
        const revisionLabel = formatRevisionLabel(
          {
            info,
            fallbackStatus: col.target.revisionStatus,
          },
          t,
        );
        const repeatOrder = sampleOrderByBatchId.get(col.batchId);
        const repeatSuffix = repeatOrder
          ? ` · ${t("evalMultiTurnRepeatN", repeatOrder.index)}`
          : "";
        return {
          value: col.batchId,
          label: `${agentName} · ${revisionLabel}${repeatSuffix}`,
          title: formatRevisionTooltip(info, t),
        };
      }),
    [columns, agentNameById, revisionMap, sampleOrderByBatchId, t],
  );

  const activeRowIndex = activeCell
    ? rows.findIndex((row) => row.caseId === activeCell.caseId)
    : -1;
  const activeColumn = activeCell
    ? columns.find((col) => col.batchId === activeCell.batchId)
    : undefined;

  const handleBatchSelectionChange = (values: string[]) => {
    const unique = [...new Set(values)].slice(0, MAX_MATRIX_COLUMNS);
    setSampleGroupId(undefined);
    setSelectedBatchIds(unique.length > 0 ? unique : undefined);
    if (baselineBatchId && (unique.length === 0 || !unique.includes(baselineBatchId))) {
      setBaselineBatchId(undefined);
    }
    resetPagination();
  };

  const handleBaselineChange = (nextBaseline: string | undefined) => {
    setBaselineBatchId(nextBaseline);
    resetPagination();
  };

  return (
    <div className="eval-redesign-section">
      {cancelNotice && (
        <Alert
          type="info"
          showIcon
          closable
          onClose={() => setCancelNotice(undefined)}
          title={cancelNotice}
        />
      )}

      {cancelMutation.isError &&
        !isWriteDiscarded(cancelMutation.error) &&
        !isAuthDenied(cancelMutation.error) && (
          <Alert type="error" showIcon title={displayError(cancelMutation.error, t)} />
        )}

      <section className="eval-redesign-panel" aria-label={t("resultsMatrix")}>
        <div className="eval-redesign-toolbar">
          <Space wrap className="eval-redesign-toolbar-group">
            <div className="eval-inline-control">
              <span>{t("compareBatchesHint")}</span>
              <Select
                aria-label={t("selectCompareBatches")}
                mode="multiple"
                maxCount={MAX_MATRIX_COLUMNS}
                placeholder={t("defaultLastFour")}
                style={{ width: 420, maxWidth: "100%" }}
                virtual={false}
                value={selectedBatchIds ? [...selectedBatchIds] : columns.map((c) => c.batchId)}
                options={batchOptions}
                onChange={handleBatchSelectionChange}
              />
            </div>

            <div className="eval-inline-control">
              <span>{t("baselineColumn")}</span>
              <Select
                aria-label={t("selectBaselineBatch")}
                style={{ minWidth: 240 }}
                virtual={false}
                disabled={columns.length === 0}
                value={effectiveBaselineId ?? undefined}
                options={baselineOptions}
                onChange={(value) => handleBaselineChange(value)}
              />
            </div>

            <Segmented
              aria-label={t("resultChangeFilter")}
              value={changeFilter}
              onChange={(value) => {
                setChangeFilter(value as "all" | "changed" | "regressed");
                resetPagination();
              }}
              options={[
                { label: t("allCases"), value: "all" },
                { label: t("changesOnly"), value: "changed" },
                { label: t("regressionsOnly"), value: "regressed" },
              ]}
            />
          </Space>

          <Space wrap>
            {allBatches.length > 0 && (
              <Button onClick={() => setHistoryOpen((prev) => !prev)}>
                {historyOpen
                  ? t("hideHistoryBatches")
                  : t("historyBatches", allBatches.length, nextBatchesCursor ? "+" : "")}
              </Button>
            )}
            <Button onClick={() => void matrixQuery.refetch()} loading={matrixQuery.isFetching}>
              {t("refreshMatrix")}
            </Button>
          </Space>
        </div>

        {historyOpen && allBatches.length > 0 && (
          <div className="eval-redesign-table-wrap">
            <table className="admin-table eval-redesign-table" aria-label={t("historyBatchesList")}>
              <thead>
                <tr>
                  <th>{t("batchId")}</th>
                  <th>{t("targetAgentVersion")}</th>
                  <th>{t("suiteVersionColumn")}</th>
                  <th>{t("statusAndPassRate")}</th>
                  <th>{t("startedAt")}</th>
                  <th style={{ textAlign: "right" }}>{t("actions")}</th>
                </tr>
              </thead>
              <tbody>
                {allBatches.map((batch) => {
                  const activeIds = selectedBatchIds
                    ? [...selectedBatchIds]
                    : columns.map((col) => col.batchId);
                  const inMatrix = activeIds.includes(batch.batchId);
                  return (
                    <tr key={batch.batchId}>
                      <td className="eval-id">
                        <CopyIdButton value={batch.batchId} label={t("copyIdentifier")} />
                      </td>
                      <td>
                        <div className="eval-target-inline">
                          <strong>
                            {agentNameById.get(batch.target.definitionId) ??
                              t("evaluationAgentUnavailable")}
                          </strong>
                          <span>·</span>
                          <RevisionLabel
                            revisionId={batch.target.revisionId}
                            info={lookupRevisionLabel(
                              revisionMap,
                              batch.target.definitionId,
                              batch.target.revisionId,
                            )}
                            fallbackStatus={batch.target.revisionStatus}
                            batchId={batch.batchId}
                          />
                        </div>
                      </td>
                      <td className="eval-mono">v{batch.suiteVersion}</td>
                      <td>
                        <Space size={6} wrap>
                          <Tag>{batchStatusLabels(t)[batch.status]}</Tag>
                          {batchWaitText(batch, t) && (
                            <span className="agent-muted-text">{batchWaitText(batch, t)}</span>
                          )}
                          <span className="eval-mono">
                            {formatPassRate(batch.passRate)}
                            {batch.passRate !== null &&
                              ` (${batch.passedCases}/${batch.passedCases + batch.failedCases})`}
                          </span>
                          {batch.unknownCases > 0 && (
                            <Tag>{t("evaluationInconclusiveCount", batch.unknownCases)}</Tag>
                          )}
                        </Space>
                      </td>
                      <td>
                        <PlatformDate value={batch.createdAt} />
                      </td>
                      <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                        <Space size={4}>
                          {batch.sampleGroupId && (
                            <Button
                              size="small"
                              type="link"
                              onClick={() => {
                                setSampleGroupId(batch.sampleGroupId);
                                setSelectedBatchIds(undefined);
                                setBaselineBatchId(undefined);
                                resetPagination();
                              }}
                            >
                              {t("evaluationShowSamples")}
                            </Button>
                          )}
                          {inMatrix ? (
                            <Tag>{t("alreadyInMatrix")}</Tag>
                          ) : (
                            <Button
                              size="small"
                              type="link"
                              disabled={activeIds.length >= MAX_MATRIX_COLUMNS}
                              onClick={() =>
                                handleBatchSelectionChange([...activeIds, batch.batchId])
                              }
                            >
                              {t("addToComparison")}
                            </Button>
                          )}
                          {batch.canCancel && (
                            <Button
                              size="small"
                              danger
                              type="text"
                              loading={
                                cancelMutation.isPending &&
                                cancelMutation.variables === batch.batchId
                              }
                              onClick={() => cancelMutation.mutate(batch.batchId)}
                            >
                              {t("cancelBatch")}
                            </Button>
                          )}
                        </Space>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {nextBatchesCursor && (
              <div className="eval-redesign-footer">
                <Button
                  size="small"
                  loading={loadingMoreBatches}
                  onClick={() => void loadMoreBatches()}
                >
                  {t("loadMoreHistory")}
                </Button>
              </div>
            )}
          </div>
        )}

        <div className="eval-redesign-matrix-hint">{t("evaluationComparisonHint")}</div>

        {matrixQuery.isError ? (
          <div className="eval-redesign-state">
            <Alert
              type="error"
              showIcon
              title={displayError(matrixQuery.error, t)}
              action={<Button onClick={() => void matrixQuery.refetch()}>{t("retry")}</Button>}
            />
          </div>
        ) : matrixQuery.isPending ? (
          <div className="eval-redesign-state">
            <Spin aria-label={t("loadingResultsMatrix")} />
          </div>
        ) : columns.length === 0 ? (
          <div className="eval-redesign-state">
            <Empty description={t("suiteNeverRun")}>
              {suite.permissions.canLaunch && suite.status === "active" && (
                <Button onClick={onOpenLaunch}>{t("startFirstRun")}</Button>
              )}
            </Empty>
          </div>
        ) : (
          <div className="eval-matrix-scroll">
            <table className="eval-matrix-table">
              <thead>
                <tr>
                  <th className="eval-matrix-sticky-col">{t("casesIncludedPerRun")}</th>
                  {columns.map((col) => {
                    const isBaseline = col.batchId === effectiveBaselineId;
                    const repeatOrder = sampleOrderByBatchId.get(col.batchId);
                    const agentName =
                      agentNameById.get(col.target.definitionId) ?? t("evaluationAgentUnavailable");
                    const revisionInfo = lookupRevisionLabel(
                      revisionMap,
                      col.target.definitionId,
                      col.target.revisionId,
                    );
                    return (
                      <th
                        key={col.batchId}
                        className={`eval-matrix-col-head${isBaseline ? " is-baseline" : ""}`}
                      >
                        <div className="eval-col-rate-row">
                          <strong className="eval-col-rate eval-mono">
                            {formatPassRate(col.passRate)}
                          </strong>
                          {col.passRate !== null && (
                            <span className="eval-mono">
                              {col.passedCases}/{col.passedCases + col.failedCases}
                            </span>
                          )}
                        </div>
                        {col.comparedCases !== null && (
                          <div className="eval-col-rate-row eval-redesign-muted-line">
                            <span>{t("evaluationComparedCases", col.comparedCases)}</span>
                            {col.passRateDelta !== null && (
                              <span
                                className={`eval-delta-pill eval-mono ${
                                  col.passRateDelta < 0
                                    ? "is-regress"
                                    : col.passRateDelta > 0
                                      ? "is-improve"
                                      : ""
                                }`}
                              >
                                {formatPassRateDelta(col.passRateDelta, t)}
                              </span>
                            )}
                          </div>
                        )}

                        <div className="eval-col-badges">
                          {isBaseline && <Tag>{t("baseline")}</Tag>}
                          {repeatOrder && <Tag>{t("evalMultiTurnRepeatN", repeatOrder.index)}</Tag>}
                          <Tag className="eval-mono">v{col.suiteVersion}</Tag>
                          <Tag color={col.status === "failed" ? "error" : "default"}>
                            {batchStatusLabels(t)[col.status]}
                          </Tag>
                          {col.unknownCases > 0 && (
                            <Tag>{t("evaluationInconclusiveCount", col.unknownCases)}</Tag>
                          )}
                          {col.passedToUnknownCases > 0 && (
                            <Tag>
                              {t("evaluationPassedToUnknownCount", col.passedToUnknownCases)}
                            </Tag>
                          )}
                          {col.canCancel && (
                            <Button
                              size="small"
                              danger
                              type="text"
                              loading={
                                cancelMutation.isPending && cancelMutation.variables === col.batchId
                              }
                              onClick={() => cancelMutation.mutate(col.batchId)}
                            >
                              {t("cancelBatch")}
                            </Button>
                          )}
                        </div>
                        {batchWaitText(col, t) && (
                          <div className="agent-muted-text">{batchWaitText(col, t)}</div>
                        )}

                        {col.suiteVersionDiffers && (
                          <div className="eval-col-warning" role="note">
                            {t("contentVersionDiffers", col.suiteVersion)}
                          </div>
                        )}
                        {col.reviewerConfigDiffers && (
                          <div className="eval-col-warning" role="note">
                            {t("judgeConfigDiffers")}
                          </div>
                        )}

                        <details className="eval-column-details">
                          <summary>{t("batchDetails")}</summary>{" "}
                          <div className="eval-col-top">
                            <div className="eval-col-identity">
                              {onOpenAgent ? (
                                <button
                                  type="button"
                                  className="eval-redesign-link-btn"
                                  onClick={() => onOpenAgent(col.target.definitionId)}
                                >
                                  {agentName}
                                </button>
                              ) : (
                                <strong>{agentName}</strong>
                              )}
                              <RevisionLabel
                                revisionId={col.target.revisionId}
                                info={revisionInfo}
                                fallbackStatus={col.target.revisionStatus}
                                batchId={col.batchId}
                              />
                            </div>
                            <Space size={4} wrap>
                              {!isBaseline && (
                                <Button
                                  size="small"
                                  type="link"
                                  style={{ padding: 0, height: "auto" }}
                                  onClick={() => handleBaselineChange(col.batchId)}
                                >
                                  {t("setAsBaseline")}
                                </Button>
                              )}
                              {col.target.revisionStatus === "draft" && onOpenAgent && (
                                <Button
                                  size="small"
                                  type="default"
                                  onClick={() => onOpenAgent(col.target.definitionId)}
                                >
                                  {t("goPublishArrow")}
                                </Button>
                              )}
                            </Space>
                          </div>
                          <dl className="eval-col-metrics">
                            <div>
                              <dt>{t("averageLatency")}</dt>
                              <dd className="eval-mono">
                                {formatLatencyMs(col.metrics.averageLatencyMs)} ·{" "}
                                {formatCoverageBadge(col.metrics.latencyCoverage, t)}
                              </dd>
                            </div>
                            <div>
                              <dt>{t("runUsageTokens")}</dt>
                              <dd className="eval-mono">
                                {formatUsageTokens(col.metrics.runUsage, t)}
                              </dd>
                            </div>
                            <div>
                              <dt>{t("runCost")}</dt>
                              <dd className="eval-mono">
                                {formatUsageCosts(col.metrics.runUsage, t)}
                              </dd>
                            </div>
                            <div>
                              <dt>{t("judgeUsageCost")}</dt>
                              <dd className="eval-mono">
                                {formatUsageTokens(col.metrics.reviewUsage, t)} ·{" "}
                                {formatUsageCosts(col.metrics.reviewUsage, t)}
                              </dd>
                            </div>
                          </dl>
                          <div className="eval-col-phase2-slot">
                            <span>{t("executionTime")}</span>
                            <PlatformDate value={col.createdAt} />
                          </div>
                        </details>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 ? (
                  <tr>
                    <td colSpan={columns.length + 1}>
                      <div className="eval-redesign-state">
                        <Empty
                          description={
                            changeFilter === "all" ? t("noCasesInBatch") : t("noChangesUnderFilter")
                          }
                        />
                      </div>
                    </td>
                  </tr>
                ) : (
                  rows.map((row) => (
                    <tr key={row.caseId}>
                      <td className="eval-matrix-sticky-col">
                        <div className="eval-case-row-name">
                          <strong>{row.name}</strong>
                          {row.imported && <Tag>{t("import")}</Tag>}
                        </div>
                        <div className="eval-redesign-muted-line eval-mono">
                          <CopyIdButton value={row.caseId} label={t("copyIdentifier")} />
                        </div>
                      </td>
                      {columns.map((col) => {
                        const cell = row.cells.find((item) => item.batchId === col.batchId);
                        const sample =
                          col.sampleGroupId &&
                          columns.find((item) => item.sampleGroupId === col.sampleGroupId)
                            ?.batchId === col.batchId
                            ? row.sampleRates?.find(
                                (item) => item.sampleGroupId === col.sampleGroupId,
                              )
                            : undefined;
                        const isBaseline = col.batchId === effectiveBaselineId;
                        if (!cell || cell.outcome === "not_in_batch") {
                          return (
                            <td
                              key={col.batchId}
                              className={`eval-matrix-cell is-absent${isBaseline ? " is-baseline" : ""}`}
                            >
                              <span className="eval-cell-absent">{t("notInBatch")}</span>
                            </td>
                          );
                        }
                        const isSelected =
                          activeCell?.batchId === col.batchId && activeCell?.caseId === row.caseId;
                        const changeClass =
                          cell.change === "regressed"
                            ? "is-regressed"
                            : cell.change === "improved"
                              ? "is-improved"
                              : cell.change === "changed"
                                ? "is-changed"
                                : "";
                        const outcomeColor =
                          cell.outcome === "failed"
                            ? "error"
                            : cell.outcome === "unknown"
                              ? "warning"
                              : "default";

                        const cellRevisionLabel = formatRevisionLabel(
                          {
                            info: lookupRevisionLabel(
                              revisionMap,
                              col.target.definitionId,
                              col.target.revisionId,
                            ),
                            fallbackStatus: col.target.revisionStatus,
                          },
                          t,
                        );
                        const cellMultiTurnParts = [
                          cell.turnCount !== undefined
                            ? t("evalMultiTurnTurnsTag", cell.turnCount)
                            : undefined,
                          cell.stopReason ? stopReasonShortLabel(cell.stopReason, t) : undefined,
                        ].filter((part): part is string => part !== undefined);
                        const cellMultiTurnSummary =
                          cellMultiTurnParts.length > 0
                            ? cellMultiTurnParts.join(" · ")
                            : undefined;

                        return (
                          <td
                            key={col.batchId}
                            className={`eval-matrix-cell ${changeClass}${isBaseline ? " is-baseline" : ""}${isSelected ? " is-selected" : ""}`}
                          >
                            <button
                              type="button"
                              className="eval-cell-trigger"
                              disabled={!cell.canOpenDetail}
                              aria-label={t(
                                "viewCellResult",
                                row.name,
                                cellRevisionLabel,
                                col.target.revisionId,
                              )}
                              onClick={() => {
                                if (cell.canOpenDetail) {
                                  setActiveCell({ batchId: col.batchId, caseId: row.caseId });
                                }
                              }}
                            >
                              <div className="eval-cell-top">
                                <Tag color={outcomeColor}>
                                  {cell.outcome === "unknown" && cell.waitingForScript
                                    ? t("reasonScriptGraderPending")
                                    : outcomeLabels(t)[cell.outcome]}
                                </Tag>
                                {cell.change !== "unchanged" && (
                                  <span
                                    className={`eval-change-badge ${
                                      cell.change === "regressed"
                                        ? "is-regress"
                                        : cell.change === "improved"
                                          ? "is-improve"
                                          : "is-changed"
                                    }`}
                                  >
                                    {cell.change === "regressed"
                                      ? t("regression")
                                      : cell.change === "improved"
                                        ? t("improvement")
                                        : t("change")}
                                  </span>
                                )}
                              </div>
                              {cellMultiTurnSummary && (
                                <div className="eval-cell-multiturn">{cellMultiTurnSummary}</div>
                              )}
                              {(cell.score !== undefined ||
                                cell.changeReason !== undefined ||
                                !cellMultiTurnSummary) && (
                                <div className="eval-cell-bottom">
                                  {(cell.score !== undefined || !cellMultiTurnSummary) && (
                                    <span className="eval-mono">
                                      {cell.score !== undefined
                                        ? t("scoreN", cell.score.toFixed(2))
                                        : "—"}
                                    </span>
                                  )}
                                  {cell.changeReason && (
                                    <span className="eval-cell-reason">
                                      {changeReasonLabels(t)[cell.changeReason]}
                                    </span>
                                  )}
                                </div>
                              )}
                              {sample && (
                                <div className="eval-redesign-muted-line">
                                  {t(
                                    "evaluationSampleCounts",
                                    (
                                      [
                                        ["evaluationSamplePassed", sample.passed],
                                        ["evaluationSampleFailed", sample.failed],
                                        ["evaluationSampleUnknown", sample.unknown],
                                        ["evaluationSampleCancelled", sample.cancelled],
                                        ["evaluationSamplePending", sample.pending],
                                      ] as const
                                    )
                                      .filter(([, count]) => count > 0)
                                      .map(([label, count]) => t(label, count))
                                      .join(" · "),
                                  )}
                                </div>
                              )}
                            </button>
                          </td>
                        );
                      })}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}

        {(cursorHistory.length > 1 || matrix?.nextCursor) && (
          <div className="eval-redesign-footer">
            <Button
              disabled={cursorHistory.length <= 1 || matrixQuery.isFetching}
              onClick={() => setCursorHistory((prev) => prev.slice(0, -1))}
            >
              {t("previousPage")}
            </Button>
            <Button
              disabled={!matrix?.nextCursor || matrixQuery.isFetching}
              onClick={() => {
                const next = matrix?.nextCursor;
                if (next) setCursorHistory((prev) => [...prev, next]);
              }}
            >
              {t("nextPage")}
            </Button>
          </div>
        )}
      </section>

      {activeCell && (
        <EvaluationResultDrawer
          key={`${activeCell.batchId}:${activeCell.caseId}`}
          open
          api={api}
          session={session}
          sessionToken={sessionToken}
          suiteId={suite.suiteId}
          batchId={activeCell.batchId}
          caseId={activeCell.caseId}
          column={activeColumn}
          repeatInfo={sampleOrderByBatchId.get(activeCell.batchId)}
          agentName={
            activeColumn
              ? (agentNameById.get(activeColumn.target.definitionId) ??
                t("evaluationAgentUnavailable"))
              : undefined
          }
          revisionInfo={
            activeColumn
              ? lookupRevisionLabel(
                  revisionMap,
                  activeColumn.target.definitionId,
                  activeColumn.target.revisionId,
                )
              : undefined
          }
          hadContentAccess={hadContentAccess}
          canPrev={activeRowIndex > 0}
          canNext={activeRowIndex >= 0 && activeRowIndex < rows.length - 1}
          onPrev={() => {
            if (activeRowIndex <= 0) return;
            const prevRow = rows[activeRowIndex - 1];
            if (prevRow) {
              setActiveCell({ batchId: activeCell.batchId, caseId: prevRow.caseId });
            }
          }}
          onNext={() => {
            if (activeRowIndex < 0 || activeRowIndex >= rows.length - 1) return;
            const nextRow = rows[activeRowIndex + 1];
            if (nextRow) {
              setActiveCell({ batchId: activeCell.batchId, caseId: nextRow.caseId });
            }
          }}
          onClose={() => setActiveCell(undefined)}
          onAccessRevoked={() => {
            setActiveCell(undefined);
            onAccessRevoked();
          }}
          {...(onOpenRun ? { onOpenRun } : {})}
        />
      )}
    </div>
  );
}
