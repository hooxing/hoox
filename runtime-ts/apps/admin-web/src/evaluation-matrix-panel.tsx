import { Identifier } from "./identifier.js";
import { displayError } from "./admin-error-message.js";
import { useAdminCopy } from "./i18n/copy.js";
import type { EvaluationBatchSummary, EvaluationSuiteDetail } from "@hoox/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Empty, Segmented, Select, Space, Spin, Tag } from "antd";
import { useEffect, useMemo, useState } from "react";
import type {
  EvaluationRedesignAgentApiContract,
  EvaluationRedesignApiContract,
} from "./evaluation-redesign-api.js";
import {
  batchStatusLabels,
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
      baselineBatchId ?? "",
      changeFilter,
      currentCursor ?? "",
    ),
    queryFn: () =>
      api.getMatrix(suite.suiteId, {
        ...(batchIdsParam === undefined ? {} : { batchIds: batchIdsParam }),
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
          ? t("cancelledBatchRequested", result.batchId)
          : result.cancellation === "already_requested"
            ? t("batchIsCancelled", result.batchId)
            : t("theBatchIsClosedAnd", result.batchId);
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

  const batchOptions = useMemo(
    () =>
      allBatches.map((item) => {
        const agentName = agentNameById.get(item.target.definitionId) ?? item.target.definitionId;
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
        return {
          value: item.batchId,
          label: `${agentName} · ${revisionLabel} · v${item.suiteVersion} · ${formatPassRate(item.passRate)}`,
          title: formatRevisionTooltip(info, t),
        };
      }),
    [allBatches, agentNameById, revisionMap, t],
  );

  const baselineOptions = useMemo(
    () =>
      columns.map((col) => {
        const agentName = agentNameById.get(col.target.definitionId) ?? col.target.definitionId;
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
        return {
          value: col.batchId,
          label: `${agentName} · ${revisionLabel}`,
          title: formatRevisionTooltip(info, t),
        };
      }),
    [columns, agentNameById, revisionMap, t],
  );

  const activeRowIndex = activeCell
    ? rows.findIndex((row) => row.caseId === activeCell.caseId)
    : -1;
  const activeColumn = activeCell
    ? columns.find((col) => col.batchId === activeCell.batchId)
    : undefined;

  const handleBatchSelectionChange = (values: string[]) => {
    const unique = [...new Set(values)].slice(0, MAX_MATRIX_COLUMNS);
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

      {cancelMutation.isError && !isAuthDenied(cancelMutation.error) && (
        <Alert type="error" showIcon title={displayError(cancelMutation.error, t)} />
      )}

      <section className="eval-redesign-panel" aria-label={t("resultsComparisonMatrix")}>
        <div className="eval-redesign-toolbar">
          <Space wrap className="eval-redesign-toolbar-group">
            <div className="eval-inline-control">
              <span>{t("compareBatchDefaultColumnMaximum")}</span>
              <Select
                aria-label={t("selectComparativeBatch")}
                mode="multiple"
                maxCount={MAX_MATRIX_COLUMNS}
                placeholder={t("defaultDisplayOfTheLast")}
                style={{ minWidth: 260, maxWidth: 460 }}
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
              aria-label={t("resultsChangeFilter")}
              value={changeFilter}
              onChange={(value) => {
                setChangeFilter(value as "all" | "changed" | "regressed");
                resetPagination();
              }}
              options={[
                { label: t("useAllExamples"), value: "all" },
                { label: t("itSJustAChange"), value: "changed" },
                { label: t("justLookBack"), value: "regressed" },
              ]}
            />
          </Space>

          <Space wrap>
            {allBatches.length > 0 && (
              <Button onClick={() => setHistoryOpen((prev) => !prev)}>
                {historyOpen
                  ? t("closeHistory")
                  : t("historyBatch", allBatches.length, nextBatchesCursor ? "+" : "")}
              </Button>
            )}
            <Button onClick={() => void matrixQuery.refetch()} loading={matrixQuery.isFetching}>
              {t("refreshMatrix")}
            </Button>
          </Space>
        </div>

        {historyOpen && allBatches.length > 0 && (
          <div className="eval-redesign-table-wrap">
            <table
              className="admin-table eval-redesign-table"
              aria-label={t("historyRunningBatchReadOnly")}
            >
              <thead>
                <tr>
                  <th>{t("batchId2")}</th>
                  <th>{t("targetReview")}</th>
                  <th>{t("packageVersion")}</th>
                  <th>{t("statusAndPassRate")}</th>
                  <th>{t("launchTime")}</th>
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
                        <Identifier value={batch.batchId} />
                      </td>
                      <td>
                        <div className="eval-target-inline">
                          <strong>
                            {agentNameById.get(batch.target.definitionId) ??
                              batch.target.definitionId}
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
                          <span className="eval-mono">
                            {formatPassRate(batch.passRate)} ({batch.passedCases}/{batch.totalCases}
                            )
                          </span>
                        </Space>
                      </td>
                      <td>
                        <PlatformDate value={batch.createdAt} />
                      </td>
                      <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                        <Space size={4}>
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
                              {t("addContrast")}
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
                  {t("loadMoreHistoricalBatches")}
                </Button>
              </div>
            )}
          </div>
        )}

        <div className="eval-redesign-matrix-hint">
          <span>
            {t("defaultToUseTheMost")}
            <strong>{t("over")}</strong>
            {t("theMatrixDoesNotShow")}
          </span>
        </div>

        {matrixQuery.isError ? (
          <div className="eval-redesign-state">
            <Alert
              type="error"
              showIcon
              title={displayError(matrixQuery.error, t)}
              action={<Button onClick={() => void matrixQuery.refetch()}>{t("retry")}</Button>}
            />
          </div>
        ) : matrixQuery.isLoading ? (
          <div className="eval-redesign-state">
            <Spin aria-label={t("loadingResultsMatrix")} />
          </div>
        ) : columns.length === 0 ? (
          <div className="eval-redesign-state">
            <Empty description={t("theEvaluationHasNotBeen")}>
              {suite.permissions.canLaunch && suite.status === "active" && (
                <Button onClick={onOpenLaunch}>{t("launchFirstRun")}</Button>
              )}
            </Empty>
          </div>
        ) : (
          <div className="eval-matrix-scroll">
            <table className="eval-matrix-table">
              <thead>
                <tr>
                  <th className="eval-matrix-sticky-col">
                    {t("examplesIncludedInEachEvaluation")}
                  </th>
                  {columns.map((col) => {
                    const isBaseline = col.batchId === effectiveBaselineId;
                    const agentName =
                      agentNameById.get(col.target.definitionId) ?? col.target.definitionId;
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
                          <span className="eval-mono">
                            {col.passedCases}/{col.totalCases}
                          </span>
                          {!isBaseline && col.passRateDelta !== null && (
                            <span
                              className={`eval-delta-pill eval-mono ${
                                col.passRateDelta < 0
                                  ? "is-regress"
                                  : col.passRateDelta > 0
                                    ? "is-improve"
                                    : ""
                              }`}
                            >
                              {formatPassRateDelta(col.passRateDelta)}
                            </span>
                          )}
                        </div>

                        <div className="eval-col-badges">
                          <Tag className="eval-mono">v{col.suiteVersion}</Tag>
                          <Tag color={col.status === "failed" ? "error" : "default"}>
                            {batchStatusLabels(t)[col.status]}
                          </Tag>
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

                        {col.suiteVersionDiffers && (
                          <div className="eval-col-warning" role="note">
                            {t("contentVersionIsDifferentFrom", col.suiteVersion)}
                          </div>
                        )}
                        {col.reviewerConfigDiffers && (
                          <div className="eval-col-warning" role="note">
                            {t("theEvaluationConfigurationIsDifferent")}
                          </div>
                        )}

                        <details className="eval-column-details">
                          <summary>{t("detailsOfBatches")}</summary>{" "}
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
                              {isBaseline ? (
                                <Tag>{t("baseline")}</Tag>
                              ) : (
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
                                  {t("letSGetItOut")}
                                </Button>
                              )}
                            </Space>
                          </div>
                          <dl className="eval-col-metrics">
                            <div>
                              <dt>{t("averageDelay")}</dt>
                              <dd className="eval-mono">
                                {formatLatencyMs(col.metrics.averageLatencyMs)} ·{" "}
                                {formatCoverageBadge(col.metrics.latencyCoverage, t)}
                              </dd>
                            </div>
                            <div>
                              <dt>{t("runUsageInputOutputToken")}</dt>
                              <dd className="eval-mono">
                                {formatUsageTokens(col.metrics.runUsage, t)}
                              </dd>
                            </div>
                            <div>
                              <dt>{t("operatingCosts")}</dt>
                              <dd className="eval-mono">
                                {formatUsageCosts(col.metrics.runUsage, t)}
                              </dd>
                            </div>
                            <div>
                              <dt>{t("evaluationUsageCost")}</dt>
                              <dd className="eval-mono">
                                {formatUsageTokens(col.metrics.reviewUsage, t)} ·{" "}
                                {formatUsageCosts(col.metrics.reviewUsage, t)}
                              </dd>
                            </div>
                          </dl>
                          <div className="eval-col-phase2-slot">
                            <span>{t("implementationTime")}</span>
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
                            changeFilter === "all"
                              ? t("theCurrentBatchSelectionIs")
                              : t("noChangesOrRegressionsUnder")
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
                          <Identifier value={row.caseId} />
                        </div>
                      </td>
                      {columns.map((col) => {
                        const cell = row.cells.find((item) => item.batchId === col.batchId);
                        const isBaseline = col.batchId === effectiveBaselineId;
                        if (!cell || cell.outcome === "not_in_batch") {
                          return (
                            <td
                              key={col.batchId}
                              className={`eval-matrix-cell is-absent${isBaseline ? " is-baseline" : ""}`}
                            >
                              <span className="eval-cell-absent">
                                {t("notIncludedInTheInstalment")}
                              </span>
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
                                "viewDetailsOfTheResults",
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
                                <Tag color={outcomeColor}>{outcomeLabels(t)[cell.outcome]}</Tag>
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
                                      ? t("stepBack")
                                      : cell.change === "improved"
                                        ? t("progress")
                                        : t("change3")}
                                  </span>
                                )}
                              </div>
                              <div className="eval-cell-bottom">
                                <span className="eval-mono">
                                  {cell.score !== undefined
                                    ? t("rating2", cell.score.toFixed(2))
                                    : "—"}
                                </span>
                                {cell.changeReason && (
                                  <span className="eval-cell-reason">
                                    {changeReasonLabels(t)[cell.changeReason]}
                                  </span>
                                )}
                              </div>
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
          agentName={
            activeColumn
              ? (agentNameById.get(activeColumn.target.definitionId) ??
                activeColumn.target.definitionId)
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
