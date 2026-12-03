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
import { formatTimestamp } from "./format-time.js";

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
          ? `已请求取消批次 ${result.batchId}。`
          : result.cancellation === "already_requested"
            ? `批次 ${result.batchId} 已处于取消中。`
            : `批次 ${result.batchId} 已结束，无需取消。`;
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
        const revisionLabel = formatRevisionLabel({
          info,
          fallbackStatus: item.target.revisionStatus,
        });
        return {
          value: item.batchId,
          label: `${agentName} · ${revisionLabel} · v${item.suiteVersion} · ${formatPassRate(item.passRate)}`,
          title: formatRevisionTooltip({
            revisionId: item.target.revisionId,
            info,
            batchId: item.batchId,
          }),
        };
      }),
    [allBatches, agentNameById, revisionMap],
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
        const revisionLabel = formatRevisionLabel({
          info,
          fallbackStatus: col.target.revisionStatus,
        });
        return {
          value: col.batchId,
          label: `${agentName} · ${revisionLabel}`,
          title: formatRevisionTooltip({
            revisionId: col.target.revisionId,
            info,
            batchId: col.batchId,
          }),
        };
      }),
    [columns, agentNameById, revisionMap],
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
        <Alert type="error" showIcon title={cancelMutation.error.message} />
      )}

      <section className="eval-redesign-panel" aria-label="结果对比矩阵">
        <div className="eval-redesign-toolbar">
          <Space wrap className="eval-redesign-toolbar-group">
            <div className="eval-inline-control">
              <span>对比批次（默认 4 列，最多 6 列）</span>
              <Select
                aria-label="选择对比批次"
                mode="multiple"
                maxCount={MAX_MATRIX_COLUMNS}
                placeholder="默认展示最近 4 个批次"
                style={{ minWidth: 260, maxWidth: 460 }}
                virtual={false}
                value={selectedBatchIds ? [...selectedBatchIds] : columns.map((c) => c.batchId)}
                options={batchOptions}
                onChange={handleBatchSelectionChange}
              />
            </div>

            <div className="eval-inline-control">
              <span>基线列</span>
              <Select
                aria-label="选择基线批次"
                style={{ minWidth: 240 }}
                virtual={false}
                disabled={columns.length === 0}
                value={effectiveBaselineId ?? undefined}
                options={baselineOptions}
                onChange={(value) => handleBaselineChange(value)}
              />
            </div>

            <Segmented
              aria-label="结果变化筛选"
              value={changeFilter}
              onChange={(value) => {
                setChangeFilter(value as "all" | "changed" | "regressed");
                resetPagination();
              }}
              options={[
                { label: "全部用例", value: "all" },
                { label: "只看变化", value: "changed" },
                { label: "只看退步", value: "regressed" },
              ]}
            />
          </Space>

          <Space wrap>
            {allBatches.length > 0 && (
              <Button onClick={() => setHistoryOpen((prev) => !prev)}>
                {historyOpen
                  ? "收起历史批次"
                  : `历史批次 (${allBatches.length}${nextBatchesCursor ? "+" : ""})`}
              </Button>
            )}
            <Button onClick={() => void matrixQuery.refetch()} loading={matrixQuery.isFetching}>
              刷新矩阵
            </Button>
          </Space>
        </div>

        {historyOpen && allBatches.length > 0 && (
          <div className="eval-redesign-table-wrap">
            <table className="eval-redesign-table" aria-label="历史运行批次只读列表">
              <thead>
                <tr>
                  <th>批次 ID</th>
                  <th>目标 Agent / Revision</th>
                  <th>套件版本</th>
                  <th>状态与通过率</th>
                  <th>发起时间</th>
                  <th style={{ textAlign: "right" }}>操作</th>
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
                      <td className="eval-mono">{batch.batchId}</td>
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
                          <Tag>{batchStatusLabels[batch.status]}</Tag>
                          <span className="eval-mono">
                            {formatPassRate(batch.passRate)} ({batch.passedCases}/{batch.totalCases}
                            )
                          </span>
                        </Space>
                      </td>
                      <td className="eval-mono">{formatTimestamp(batch.createdAt)}</td>
                      <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                        <Space size={4}>
                          {inMatrix ? (
                            <Tag color="blue">已在矩阵中</Tag>
                          ) : (
                            <Button
                              size="small"
                              type="link"
                              disabled={activeIds.length >= MAX_MATRIX_COLUMNS}
                              onClick={() =>
                                handleBatchSelectionChange([...activeIds, batch.batchId])
                              }
                            >
                              加入对比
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
                              取消批次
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
                  加载更多历史批次
                </Button>
              </div>
            )}
          </div>
        )}

        <div className="eval-redesign-matrix-hint">
          <span>
            默认以最近的已发布批次作为基线；模型评分下降<strong>超过 0.15</strong>
            时由服务端标为评分退步。矩阵不显示正文，点击任意已执行单元格可打开结果详情抽屉。
          </span>
        </div>

        {matrixQuery.isError ? (
          <div className="eval-redesign-state">
            <Alert
              type="error"
              showIcon
              title={matrixQuery.error.message}
              action={<Button onClick={() => void matrixQuery.refetch()}>重试</Button>}
            />
          </div>
        ) : matrixQuery.isLoading ? (
          <div className="eval-redesign-state">
            <Spin aria-label="正在加载结果矩阵" />
          </div>
        ) : columns.length === 0 ? (
          <div className="eval-redesign-state">
            <Empty description="该评测集尚无运行批次">
              {suite.permissions.canLaunch && suite.status === "active" && (
                <Button type="primary" onClick={onOpenLaunch}>
                  发起首次运行
                </Button>
              )}
            </Empty>
          </div>
        ) : (
          <div className="eval-matrix-scroll">
            <table className="eval-matrix-table">
              <thead>
                <tr>
                  <th className="eval-matrix-sticky-col">用例（按快照并集）</th>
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
                              <Tag color="green">基线</Tag>
                            ) : (
                              <Button
                                size="small"
                                type="link"
                                style={{ padding: 0, height: "auto" }}
                                onClick={() => handleBaselineChange(col.batchId)}
                              >
                                设为基线
                              </Button>
                            )}
                            {col.target.revisionStatus === "draft" && onOpenAgent && (
                              <Button
                                size="small"
                                type="primary"
                                ghost
                                onClick={() => onOpenAgent(col.target.definitionId)}
                              >
                                去发布 →
                              </Button>
                            )}
                          </Space>
                        </div>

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
                          <Tag
                            color={
                              col.status === "completed"
                                ? "success"
                                : col.status === "failed"
                                  ? "error"
                                  : isBatchActive(col.status)
                                    ? "processing"
                                    : "default"
                            }
                          >
                            {batchStatusLabels[col.status]}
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
                              取消批次
                            </Button>
                          )}
                        </div>

                        {col.suiteVersionDiffers && (
                          <div className="eval-col-warning" role="note">
                            内容版本与基线不同（v{col.suiteVersion}）
                          </div>
                        )}
                        {col.reviewerConfigDiffers && (
                          <div className="eval-col-warning" role="note">
                            评审配置与基线不同，评分变化不可直接比较
                          </div>
                        )}

                        <dl className="eval-col-metrics">
                          <div>
                            <dt>平均延迟</dt>
                            <dd className="eval-mono">
                              {formatLatencyMs(col.metrics.averageLatencyMs)} ·{" "}
                              {formatCoverageBadge(col.metrics.latencyCoverage)}
                            </dd>
                          </div>
                          <div>
                            <dt>Run 用量（输入 / 输出 Token）</dt>
                            <dd className="eval-mono">{formatUsageTokens(col.metrics.runUsage)}</dd>
                          </div>
                          <div>
                            <dt>Run 费用</dt>
                            <dd className="eval-mono">{formatUsageCosts(col.metrics.runUsage)}</dd>
                          </div>
                          <div>
                            <dt>评审用量 / 费用</dt>
                            <dd className="eval-mono">
                              {formatUsageTokens(col.metrics.reviewUsage)} ·{" "}
                              {formatUsageCosts(col.metrics.reviewUsage)}
                            </dd>
                          </div>
                        </dl>

                        <div className="eval-col-phase2-slot">
                          <span>执行时间</span>
                          <span className="eval-mono">{formatTimestamp(col.createdAt)}</span>
                        </div>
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
                              ? "当前所选批次暂无用例记录"
                              : "当前筛选条件下没有变化或退步的用例"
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
                          {row.imported && <Tag>导入</Tag>}
                        </div>
                        <div className="eval-redesign-muted-line eval-mono">{row.caseId}</div>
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
                              <span className="eval-cell-absent">未纳入该批次</span>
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
                          cell.outcome === "passed"
                            ? "success"
                            : cell.outcome === "failed"
                              ? "error"
                              : cell.outcome === "unknown"
                                ? "warning"
                                : cell.outcome === "running" || cell.outcome === "queued"
                                  ? "processing"
                                  : "default";

                        const cellRevisionLabel = formatRevisionLabel({
                          info: lookupRevisionLabel(
                            revisionMap,
                            col.target.definitionId,
                            col.target.revisionId,
                          ),
                          fallbackStatus: col.target.revisionStatus,
                        });

                        return (
                          <td
                            key={col.batchId}
                            className={`eval-matrix-cell ${changeClass}${isBaseline ? " is-baseline" : ""}${isSelected ? " is-selected" : ""}`}
                          >
                            <button
                              type="button"
                              className="eval-cell-trigger"
                              disabled={!cell.canOpenDetail}
                              aria-label={`查看 ${row.name} 在 ${cellRevisionLabel} (${col.target.revisionId}) 的结果详情`}
                              onClick={() => {
                                if (cell.canOpenDetail) {
                                  setActiveCell({ batchId: col.batchId, caseId: row.caseId });
                                }
                              }}
                            >
                              <div className="eval-cell-top">
                                <Tag color={outcomeColor}>{outcomeLabels[cell.outcome]}</Tag>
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
                                      ? "退步"
                                      : cell.change === "improved"
                                        ? "进步"
                                        : "变化"}
                                  </span>
                                )}
                              </div>
                              <div className="eval-cell-bottom">
                                <span className="eval-mono">
                                  {cell.score !== undefined ? `评分 ${cell.score.toFixed(2)}` : "—"}
                                </span>
                                {cell.changeReason && (
                                  <span className="eval-cell-reason">
                                    {changeReasonLabels[cell.changeReason]}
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
              上一页
            </Button>
            <Button
              disabled={!matrix?.nextCursor || matrixQuery.isFetching}
              onClick={() => {
                const next = matrix?.nextCursor;
                if (next) setCursorHistory((prev) => [...prev, next]);
              }}
            >
              下一页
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
