import type {
  AdminPublishAgentRevisionWithGatesResult,
  AgentDefinitionDto,
  EvaluationBatchSummary,
  EvaluationSuiteSummary,
} from "@hoox/protocol";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Card,
  Empty,
  InputNumber,
  Modal,
  Progress,
  Segmented,
  Select,
  Space,
  Spin,
  Tag,
  Typography,
} from "antd";
import { useCallback, useEffect, useMemo, useState } from "react";
import { agentSessionKey } from "./agent-harness.js";
import type {
  EvaluationRedesignApiContract,
  EvaluationSuiteP2Summary,
} from "./evaluation-redesign-api.js";
import {
  batchStatusLabels,
  evaluationRedesignReauthorize,
  formatCoverageBadge,
  formatLatencyMs,
  formatPassRate,
  formatTimestamp,
  formatUsageTokens,
  isAuthDenied,
  isBatchActive,
  isContentVersionConflict,
  outcomeLabels,
} from "./evaluation-redesign-session.js";
import { EvaluationResultDrawer } from "./evaluation-result-drawer.js";
import {
  type AgentRevisionSummaryItem,
  RevisionLabel,
  buildRevisionLabelMap,
  formatRevisionLabel,
  formatRevisionTooltip,
  lookupRevisionLabel,
} from "./evaluation-revision-labels.js";

type AgentRequest = <T>(request: () => Promise<T>) => Promise<T>;

export type AgentPublishResult =
  | AdminPublishAgentRevisionWithGatesResult
  | (AgentDefinitionDto & {
      readonly evaluationGateWarnings?: AdminPublishAgentRevisionWithGatesResult["evaluationGateWarnings"];
    });

export interface AgentRecentBatchItem extends EvaluationBatchSummary {
  readonly suiteName: string;
}

function suiteUsedAgentCount(suite: EvaluationSuiteSummary): number {
  const extended = suite as EvaluationSuiteSummary & EvaluationSuiteP2Summary;
  if (Array.isArray(extended.usedDefinitionIds)) {
    return extended.usedDefinitionIds.length;
  }
  const unique = new Set<string>(suite.gateDefinitionIds);
  if (suite.recentBatch?.target.definitionId) {
    unique.add(suite.recentBatch.target.definitionId);
  }
  return unique.size;
}

/**
 * 汇总当前 Agent 在独立评测集上的近期批次。
 * 复用现有 listSuites + listBatches，并与本会话新发起的评测集合流；仅在 enabled 时请求。
 */
export function useAgentRecentEvaluationBatches({
  api,
  session,
  definitionId,
  read,
  enabled,
  extraSuiteIds = [],
}: {
  readonly api: EvaluationRedesignApiContract;
  readonly session: string;
  readonly definitionId: string;
  readonly read: AgentRequest;
  readonly enabled: boolean;
  readonly extraSuiteIds?: readonly string[];
}) {
  const canListSuites = enabled && typeof api.listSuites === "function";
  const canListBatches = enabled && typeof api.listBatches === "function";

  const relatedSuitesQuery = useQuery({
    queryKey: agentSessionKey(session, "recent-eval-suites", definitionId),
    queryFn: () => read(() => api.listSuites({ definitionId, includeArchived: true, limit: 20 })),
    enabled: canListSuites,
    staleTime: 15_000,
    gcTime: 0,
    retry: false,
  });

  const activeSuitesQuery = useQuery({
    queryKey: agentSessionKey(session, "active-eval-suites", definitionId),
    queryFn: () => read(() => api.listSuites({ limit: 100 })),
    enabled: canListSuites,
    staleTime: 30_000,
    gcTime: 0,
    retry: false,
  });

  const suiteNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const suite of activeSuitesQuery.data?.items ?? []) {
      map.set(suite.suiteId, suite.name);
    }
    for (const suite of relatedSuitesQuery.data?.items ?? []) {
      map.set(suite.suiteId, suite.name);
    }
    return map;
  }, [activeSuitesQuery.data, relatedSuitesQuery.data]);

  const targetSuiteIds = useMemo(() => {
    const ids = new Set<string>();
    for (const suiteId of extraSuiteIds) {
      if (suiteId) ids.add(suiteId);
    }
    for (const suite of relatedSuitesQuery.data?.items ?? []) {
      ids.add(suite.suiteId);
    }
    return [...ids].slice(0, 8);
  }, [extraSuiteIds, relatedSuitesQuery.data]);

  const batchQueries = useQueries({
    queries: canListBatches
      ? targetSuiteIds.map((suiteId) => ({
          queryKey: agentSessionKey(session, "recent-eval-batches", definitionId, suiteId),
          queryFn: () => read(() => api.listBatches(suiteId, { limit: 10 })),
          staleTime: 10_000,
          gcTime: 0,
          retry: false,
          refetchInterval: (query: {
            readonly state: {
              readonly data: { readonly items: readonly EvaluationBatchSummary[] } | undefined;
            };
          }) => {
            const list = query.state.data?.items ?? [];
            return list.some(
              (item) => item.target.definitionId === definitionId && isBatchActive(item.status),
            )
              ? 2_000
              : false;
          },
        }))
      : [],
  });

  const batches = useMemo<readonly AgentRecentBatchItem[]>(() => {
    const byId = new Map<string, AgentRecentBatchItem>();
    for (const query of batchQueries) {
      for (const batch of query.data?.items ?? []) {
        if (batch.target.definitionId !== definitionId) continue;
        byId.set(batch.batchId, {
          ...batch,
          suiteName: suiteNameById.get(batch.suiteId) ?? batch.suiteId,
        });
      }
    }
    return [...byId.values()]
      .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))
      .slice(0, 20);
  }, [batchQueries, definitionId, suiteNameById]);

  const activeSuites = useMemo(
    () => (activeSuitesQuery.data?.items ?? []).filter((suite) => suite.status === "active"),
    [activeSuitesQuery.data],
  );

  const loading = relatedSuitesQuery.isLoading || batchQueries.some((query) => query.isLoading);

  return {
    batches,
    activeSuites,
    activeSuitesLoading: activeSuitesQuery.isLoading,
    activeSuitesError: activeSuitesQuery.error,
    relatedSuitesError: relatedSuitesQuery.error,
    suiteNameById,
    loading,
  };
}

export function AgentInlineEvaluationPanel({
  api,
  session,
  sessionToken,
  definitionId,
  agentName,
  currentRevisionId,
  latestDraft,
  revisions,
  definitionRevoked,
  read,
  baselineLocked,
  baselineLockReason,
  onRequestPublish,
  onOpenSuite,
  onOpenEvaluations,
  onOpenRun,
}: {
  readonly api: EvaluationRedesignApiContract;
  readonly session: string;
  readonly sessionToken: string | undefined;
  readonly definitionId: string;
  readonly agentName: string;
  readonly currentRevisionId?: string | undefined;
  readonly latestDraft?: AgentRevisionSummaryItem | undefined;
  readonly revisions: readonly AgentRevisionSummaryItem[];
  readonly definitionRevoked: boolean;
  readonly read: AgentRequest;
  readonly baselineLocked: boolean;
  readonly baselineLockReason?: string | undefined;
  readonly onRequestPublish: (revisionId: string) => void;
  readonly onOpenSuite?:
    | ((
        suiteId: string,
        options?: {
          readonly tab?: "runs" | "cases";
          readonly definitionId?: string;
          readonly revisionId?: string;
          readonly batchIds?: readonly string[];
        },
      ) => void)
    | undefined;
  readonly onOpenEvaluations?: ((definitionId: string, revisionId?: string) => void) | undefined;
  readonly onOpenRun?: ((tenantId: string, runId: string) => void) | undefined;
}) {
  const queryClient = useQueryClient();
  const testableRevisions = useMemo(
    () => revisions.filter((item) => item.status === "draft" || item.status === "published"),
    [revisions],
  );
  const revisionMap = useMemo(() => buildRevisionLabelMap(revisions), [revisions]);

  const defaultRevisionId =
    latestDraft?.id ??
    (currentRevisionId && testableRevisions.some((item) => item.id === currentRevisionId)
      ? currentRevisionId
      : undefined) ??
    testableRevisions[0]?.id ??
    "";

  const [selectedRevisionId, setSelectedRevisionId] = useState<string>(defaultRevisionId);
  const [selectedSuiteId, setSelectedSuiteId] = useState<string>("");
  const [maxConcurrency, setMaxConcurrency] = useState<number>(4);
  const [launchedSuiteIds, setLaunchedSuiteIds] = useState<readonly string[]>([]);
  const [selectedBatchId, setSelectedBatchId] = useState<string>();
  const [revFilter, setRevFilter] = useState<string>("all");
  const [launchError, setLaunchError] = useState<string>();
  const [launchNotice, setLaunchNotice] = useState<string>();
  const [conflictVersion, setConflictVersion] = useState<number>();
  const [activeCaseId, setActiveCaseId] = useState<string>();
  const [drawerAccessRevoked, setDrawerAccessRevoked] = useState(false);

  useEffect(() => {
    if (
      selectedRevisionId === "" ||
      !testableRevisions.some((item) => item.id === selectedRevisionId)
    ) {
      setSelectedRevisionId(defaultRevisionId);
    }
  }, [defaultRevisionId, selectedRevisionId, testableRevisions]);

  const {
    batches,
    activeSuites,
    activeSuitesLoading,
    activeSuitesError,
    loading: batchesLoading,
  } = useAgentRecentEvaluationBatches({
    api,
    session,
    definitionId,
    read,
    enabled: true,
    extraSuiteIds: launchedSuiteIds,
  });

  useEffect(() => {
    if (selectedSuiteId !== "" && activeSuites.some((item) => item.suiteId === selectedSuiteId)) {
      return;
    }
    const firstActive = activeSuites[0];
    if (firstActive) {
      setSelectedSuiteId(firstActive.suiteId);
    }
  }, [activeSuites, selectedSuiteId]);

  const suiteDetailQuery = useQuery({
    ...evaluationRedesignReauthorize,
    queryKey: agentSessionKey(session, "inline-eval-suite", definitionId, selectedSuiteId),
    queryFn: () => read(() => api.getSuite(selectedSuiteId)),
    enabled: selectedSuiteId !== "" && typeof api.getSuite === "function" && !drawerAccessRevoked,
  });

  const suiteDetail =
    suiteDetailQuery.isSuccess && suiteDetailQuery.isFetchedAfterMount
      ? suiteDetailQuery.data
      : undefined;

  const previewQuery = useQuery({
    queryKey: agentSessionKey(
      session,
      "inline-eval-preview",
      definitionId,
      selectedSuiteId,
      suiteDetail?.contentVersion ?? 0,
      selectedRevisionId,
      maxConcurrency,
    ),
    queryFn: () =>
      read(() =>
        api.previewBatch(selectedSuiteId, {
          expectedContentVersion: suiteDetail?.contentVersion ?? 1,
          targets: [{ definitionId, revisionId: selectedRevisionId }],
          maxConcurrency,
        }),
      ),
    enabled:
      Boolean(suiteDetail) &&
      suiteDetail?.status === "active" &&
      suiteDetail.permissions.canLaunch &&
      suiteDetail.caseCount > 0 &&
      selectedRevisionId !== "" &&
      typeof api.previewBatch === "function" &&
      !drawerAccessRevoked,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });

  const launchMutation = useMutation({
    mutationKey: agentSessionKey(session, "inline-eval-launch", definitionId),
    networkMode: "always",
    gcTime: 0,
    mutationFn: () => {
      const suiteKey = agentSessionKey(session, "inline-eval-suite", definitionId, selectedSuiteId);
      const liveSuite =
        queryClient.getQueryData<Awaited<ReturnType<EvaluationRedesignApiContract["getSuite"]>>>(
          suiteKey,
        ) ?? suiteDetail;
      if (!liveSuite) throw new Error("请先选择评测集");
      if (!selectedRevisionId) throw new Error("请先选择要验证的版本");
      if (!liveSuite.permissions.canLaunch) {
        throw new Error("当前账号没有发起该评测集运行的权限。");
      }
      if (liveSuite.caseCount === 0) {
        throw new Error("该评测集暂无用例，请先添加用例。");
      }
      return api.launchBatches(selectedSuiteId, {
        expectedContentVersion: liveSuite.contentVersion,
        targets: [{ definitionId, revisionId: selectedRevisionId }],
        maxConcurrency,
      });
    },
    onSuccess: async (result) => {
      setLaunchError(undefined);
      setConflictVersion(undefined);
      const launchedBatch = result.batches[0];
      setLaunchedSuiteIds((prev) =>
        prev.includes(selectedSuiteId) ? prev : [selectedSuiteId, ...prev],
      );
      if (launchedBatch) {
        setSelectedBatchId(launchedBatch.batchId);
        setRevFilter("all");
        setLaunchNotice(
          `已发起评测（${suiteDetail?.name ?? selectedSuiteId}），结果将在下方实时更新。`,
        );
      }
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: agentSessionKey(session, "recent-eval-suites", definitionId),
        }),
        queryClient.invalidateQueries({
          queryKey: agentSessionKey(session, "recent-eval-batches", definitionId, selectedSuiteId),
        }),
      ]);
    },
    onError: (caught) => {
      if (isAuthDenied(caught)) {
        setDrawerAccessRevoked(true);
        return;
      }
      if (isContentVersionConflict(caught)) {
        setConflictVersion(caught.details.currentContentVersion);
        setLaunchError(caught.message);
        return;
      }
      setLaunchError(caught instanceof Error ? caught.message : "发起评测失败，请稍后重试。");
    },
  });

  const visibleBatches = useMemo(
    () =>
      revFilter === "all"
        ? batches
        : batches.filter((batch) => batch.target.revisionId === revFilter),
    [batches, revFilter],
  );

  const selectedBatch = useMemo(
    () => visibleBatches.find((batch) => batch.batchId === selectedBatchId) ?? visibleBatches[0],
    [visibleBatches, selectedBatchId],
  );

  const selectedBatchMatrixQuery = useQuery({
    queryKey: agentSessionKey(
      session,
      "inline-eval-matrix",
      definitionId,
      selectedBatch?.suiteId ?? "",
      selectedBatch?.batchId ?? "",
    ),
    queryFn: () =>
      read(() =>
        api.getMatrix(selectedBatch?.suiteId ?? "", {
          batchIds: selectedBatch?.batchId ?? "",
          limit: 50,
        }),
      ),
    enabled: Boolean(selectedBatch) && typeof api.getMatrix === "function" && !drawerAccessRevoked,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchInterval: (query) => {
      const cols = query.state.data?.columns ?? [];
      if (selectedBatch && isBatchActive(selectedBatch.status)) return 2_000;
      return cols.some((col) => isBatchActive(col.status)) ? 2_000 : false;
    },
  });

  const cancelMutation = useMutation({
    mutationKey: agentSessionKey(session, "inline-eval-cancel", definitionId),
    gcTime: 0,
    mutationFn: (batch: AgentRecentBatchItem) => api.cancelBatch(batch.suiteId, batch.batchId),
    onSuccess: async (_result, batch) => {
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: agentSessionKey(session, "recent-eval-batches", definitionId, batch.suiteId),
        }),
        queryClient.invalidateQueries({
          queryKey: agentSessionKey(
            session,
            "inline-eval-matrix",
            definitionId,
            batch.suiteId,
            batch.batchId,
          ),
        }),
      ]);
    },
  });

  const revisionFilterOptions = useMemo(() => {
    const revIds = [...new Set(batches.map((batch) => batch.target.revisionId))];
    return [
      { label: `全部版本 (${batches.length})`, value: "all" },
      ...revIds.map((revId) => {
        const sample = batches.find((batch) => batch.target.revisionId === revId);
        const rev = revisions.find((item) => item.id === revId);
        const info = lookupRevisionLabel(revisionMap, definitionId, revId);
        const status = rev?.status ?? info?.status ?? sample?.target.revisionStatus;
        const statusLabel =
          status === "published"
            ? "已发布"
            : status === "draft"
              ? "草稿"
              : status === "revoked"
                ? "已撤销"
                : "";
        const concise =
          rev !== undefined
            ? `第 ${rev.revision} 版${statusLabel ? ` · ${statusLabel}` : ""}`
            : formatRevisionLabel({ info, fallbackStatus: sample?.target.revisionStatus });
        return {
          label: concise,
          value: revId,
        };
      }),
    ];
  }, [batches, definitionId, revisionMap, revisions]);

  const runningBatch = useMemo(
    () => batches.find((batch) => isBatchActive(batch.status)),
    [batches],
  );

  const selectedMatrix = selectedBatchMatrixQuery.data;
  const selectedColumn = selectedMatrix?.columns.find(
    (col) => col.batchId === selectedBatch?.batchId,
  );
  const selectedRows = selectedMatrix?.rows ?? [];
  const activeRowIndex = activeCaseId
    ? selectedRows.findIndex((row) => row.caseId === activeCaseId)
    : -1;

  const selectedBatchRevision = selectedBatch
    ? revisions.find((item) => item.id === selectedBatch.target.revisionId)
    : undefined;
  const canPublishSelectedBatch =
    Boolean(selectedBatch) &&
    !definitionRevoked &&
    selectedBatchRevision !== undefined &&
    selectedBatchRevision.status !== "revoked" &&
    selectedBatchRevision.id !== currentRevisionId;

  const handleDrawerRevoked = useCallback(() => {
    setActiveCaseId(undefined);
    setDrawerAccessRevoked(true);
  }, []);

  const canLaunchSelected =
    Boolean(suiteDetail) &&
    suiteDetail?.status === "active" &&
    suiteDetail.permissions.canLaunch &&
    suiteDetail.caseCount > 0 &&
    selectedRevisionId !== "" &&
    !definitionRevoked;

  return (
    <div className="agent-eval-panel">
      {/* 草稿温和推荐条（绝不阻挡） */}
      {latestDraft && !definitionRevoked && (
        <section className="agent-eval-guide-bar" aria-label="草稿推荐评测提示">
          <div className="agent-eval-guide-copy">
            <strong>第 {latestDraft.revision} 版草稿待发布 · 建议先在下方跑一次评测</strong>
            <span>
              评测是推荐步骤而非强制门槛，无论是否评测或通过率高低，你都可以随时发布第{" "}
              {latestDraft.revision} 版。
            </span>
          </div>
          <Button
            size="small"
            disabled={baselineLocked}
            title={baselineLockReason}
            onClick={() => onRequestPublish(latestDraft.id)}
          >
            跳过评测，直接发布
          </Button>
        </section>
      )}

      {drawerAccessRevoked && (
        <Alert
          type="error"
          showIcon
          title="会话失效或权限已变化，请重新登录并刷新。"
          description="为保护评测正文与受保护附件，已清除本地正文缓存并关闭结果抽屉。"
        />
      )}

      {/* 区块 A：就地发起评测 */}
      <Card
        title="就地发起评测"
        extra={
          <Space wrap size={8}>
            {selectedSuiteId && onOpenSuite && (
              <Button
                size="small"
                onClick={() =>
                  onOpenSuite(selectedSuiteId, {
                    tab: "cases",
                    definitionId,
                    ...(selectedRevisionId ? { revisionId: selectedRevisionId } : {}),
                  })
                }
              >
                维护该评测集用例 →
              </Button>
            )}
            {onOpenEvaluations && (
              <Button
                size="small"
                type="link"
                onClick={() => onOpenEvaluations(definitionId, selectedRevisionId || undefined)}
              >
                全部评测集 ↗
              </Button>
            )}
          </Space>
        }
      >
        <Typography.Paragraph type="secondary" style={{ marginTop: 0, marginBottom: 14 }}>
          评测集独立于 Agent，多个 Agent 可共用同一套评测集；运行结果归属当前 Agent 与对应版本。
        </Typography.Paragraph>

        {activeSuitesError ? (
          <Alert
            type="error"
            showIcon
            title={
              activeSuitesError instanceof Error ? activeSuitesError.message : "无法读取评测集列表"
            }
          />
        ) : activeSuitesLoading ? (
          <Spin aria-label="正在加载可用评测集" />
        ) : activeSuites.length === 0 ? (
          <Empty description="平台暂无活跃评测集">
            {onOpenEvaluations && (
              <Button
                type="primary"
                onClick={() => onOpenEvaluations(definitionId, selectedRevisionId || undefined)}
              >
                前往评测中心新建评测集
              </Button>
            )}
          </Empty>
        ) : (
          <div className="agent-eval-launch-grid">
            <div className="agent-eval-launch-form">
              <div className="agent-eval-form-row">
                <div className="eval-field">
                  <span>选择要验证的版本</span>
                  <Select
                    aria-label="选择要验证的版本"
                    style={{ width: "100%" }}
                    virtual={false}
                    value={selectedRevisionId || undefined}
                    options={testableRevisions.map((item) => {
                      const info = lookupRevisionLabel(revisionMap, definitionId, item.id);
                      const isCurrent = item.id === currentRevisionId;
                      return {
                        value: item.id,
                        label: `${formatRevisionLabel({ info, fallbackStatus: item.status })}${isCurrent ? "（当前线上）" : ""}`,
                        title: formatRevisionTooltip({ revisionId: item.id, info }),
                      };
                    })}
                    onChange={(value) => setSelectedRevisionId(value ?? "")}
                  />
                </div>
                <div className="eval-field">
                  <span>选择独立评测集（可跨 Agent 共用）</span>
                  <Select
                    aria-label="选择独立评测集"
                    style={{ width: "100%" }}
                    showSearch={{ optionFilterProp: "label" }}
                    virtual={false}
                    value={selectedSuiteId || undefined}
                    options={activeSuites.map((suite) => {
                      const sharedCount = suiteUsedAgentCount(suite);
                      return {
                        value: suite.suiteId,
                        label: `${suite.name}（v${suite.contentVersion} · ${suite.caseCount} 条用例${sharedCount > 0 ? ` · ${sharedCount} 个 Agent 共用` : ""}）`,
                      };
                    })}
                    onChange={(value) => {
                      setSelectedSuiteId(value ?? "");
                      setLaunchError(undefined);
                      setConflictVersion(undefined);
                    }}
                  />
                </div>
              </div>

              <div className="agent-eval-launch-actions">
                <Typography.Text type="secondary" style={{ fontSize: 12, flex: "1 1 240px" }}>
                  真实执行提示：评测会在你的个人租户中真实调用模型与工具（不读取 Playground
                  Mock），请确认外部工具对接安全环境。
                </Typography.Text>
                <Space size={8} wrap>
                  <span className="agent-eval-concurrency-label">
                    并发
                    <InputNumber
                      aria-label="最大并发数"
                      size="small"
                      min={1}
                      max={32}
                      value={maxConcurrency}
                      onChange={(value) => setMaxConcurrency(value ?? 4)}
                      style={{ width: 64 }}
                    />
                  </span>
                  <Button
                    type="primary"
                    loading={launchMutation.isPending}
                    disabled={!canLaunchSelected}
                    title={
                      suiteDetail && !suiteDetail.permissions.canLaunch
                        ? "当前账号没有发起该评测集运行的权限"
                        : suiteDetail && suiteDetail.caseCount === 0
                          ? "该评测集暂无用例"
                          : undefined
                    }
                    onClick={() => {
                      setLaunchError(undefined);
                      setLaunchNotice(undefined);
                      launchMutation.mutate();
                    }}
                  >
                    发起评测
                  </Button>
                </Space>
              </div>

              {launchNotice && (
                <Alert
                  type="success"
                  showIcon
                  closable
                  onClose={() => setLaunchNotice(undefined)}
                  title={launchNotice}
                />
              )}

              {conflictVersion !== undefined && (
                <Alert
                  type="warning"
                  showIcon
                  title={`评测集内容版本已更新至 v${conflictVersion}`}
                  action={
                    <Button
                      size="small"
                      onClick={() => {
                        setConflictVersion(undefined);
                        setLaunchError(undefined);
                        void suiteDetailQuery.refetch();
                      }}
                    >
                      刷新最新版本
                    </Button>
                  }
                />
              )}

              {launchError && conflictVersion === undefined && (
                <Alert type="error" showIcon title={launchError} />
              )}

              {runningBatch && (
                <div className="agent-eval-running-banner" role="status">
                  <div className="agent-eval-running-head">
                    <strong>
                      正在运行：{runningBatch.suiteName}（
                      {formatRevisionLabel({
                        info: lookupRevisionLabel(
                          revisionMap,
                          definitionId,
                          runningBatch.target.revisionId,
                        ),
                        fallbackStatus: runningBatch.target.revisionStatus,
                      })}
                      ）
                    </strong>
                    <span className="eval-mono">
                      {runningBatch.passedCases} / {runningBatch.totalCases} 通过 ·{" "}
                      {batchStatusLabels[runningBatch.status]}
                    </span>
                  </div>
                  <Progress
                    percent={
                      runningBatch.totalCases > 0
                        ? Math.max(
                            12,
                            Math.round((runningBatch.passedCases / runningBatch.totalCases) * 100),
                          )
                        : 15
                    }
                    size="small"
                    status="active"
                    showInfo={false}
                  />
                </div>
              )}
            </div>

            {/* 发起前实时预检摘要 */}
            <aside className="agent-eval-preview-box" aria-label="发起前预检摘要">
              <div className="agent-eval-preview-head">
                <strong>发起前预检</strong>
                {suiteDetail && <Tag className="eval-mono">v{suiteDetail.contentVersion}</Tag>}
              </div>

              {suiteDetailQuery.isLoading ? (
                <Spin size="small" aria-label="正在加载评测集预检" />
              ) : suiteDetail && !suiteDetail.permissions.canLaunch ? (
                <Alert
                  type="warning"
                  showIcon
                  title="当前账号无发起评测权限"
                  description="需要具备正文读取权限的管理员账号与个人租户方可发起运行。"
                />
              ) : suiteDetail && suiteDetail.caseCount === 0 ? (
                <Alert
                  type="info"
                  showIcon
                  title="该评测集暂无有效用例"
                  description="请先前往维护该评测集用例，添加至少 1 条用例后再发起评测。"
                />
              ) : previewQuery.isFetching ? (
                <Spin size="small" aria-label="正在预检评测批次" />
              ) : previewQuery.isError ? (
                <Alert type="error" showIcon title={previewQuery.error.message} />
              ) : previewQuery.data ? (
                <>
                  <dl className="agent-eval-preview-dl">
                    <div>
                      <dt>有效用例 / 运行数</dt>
                      <dd className="eval-mono">
                        {previewQuery.data.totalCases} 条 / {previewQuery.data.totalRuns} 次运行
                      </dd>
                    </div>
                    <div>
                      <dt>评审方式</dt>
                      <dd>
                        {suiteDetail?.contentAccess && suiteDetail.reviewer
                          ? `${suiteDetail.reviewer.model.providerKey} · ${suiteDetail.reviewer.model.modelId}`
                          : "确定性断言"}
                      </dd>
                    </div>
                    <div>
                      <dt>参考单次延迟</dt>
                      <dd className="eval-mono">
                        {previewQuery.data.estimate
                          ? `${formatLatencyMs(previewQuery.data.estimate.averageLatencyMs)} (${formatCoverageBadge(previewQuery.data.estimate.latencyCoverage)})`
                          : "暂无历史参考"}
                      </dd>
                    </div>
                    <div>
                      <dt>参考 Token（输入/输出）</dt>
                      <dd className="eval-mono">
                        {previewQuery.data.estimate
                          ? formatUsageTokens(previewQuery.data.estimate.runUsage)
                          : "暂无历史参考"}
                      </dd>
                    </div>
                  </dl>
                  {(previewQuery.data.missingTools ?? []).length === 0 ? (
                    <div className="agent-eval-tool-note is-ok">
                      当前所选版本已装配该评测集断言涉及的全部工具。
                    </div>
                  ) : (
                    <div className="agent-eval-tool-note is-warn" role="note">
                      工具缺失预警：
                      {(previewQuery.data.missingTools ?? [])
                        .map((item) => `${item.toolName}（影响 ${item.affectedCaseCount} 条用例）`)
                        .join("、")}
                      。不阻止发起，结算时对应断言将判失败。
                    </div>
                  )}
                </>
              ) : (
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  选择版本与独立评测集后自动展示预检摘要。
                </Typography.Text>
              )}
            </aside>
          </div>
        )}
      </Card>

      {/* 区块 B：就地查看当前 Agent 的评测结果 */}
      <Card
        className="agent-eval-card"
        title="当前 Agent 的评测结果"
        extra={
          <Space wrap size={10}>
            {batches.length > 0 && revisionFilterOptions.length > 1 && (
              <Segmented
                aria-label="按版本筛选评测批次"
                size="small"
                value={revFilter}
                options={revisionFilterOptions}
                onChange={(value) => setRevFilter(String(value))}
              />
            )}
            {selectedBatch && onOpenSuite && (
              <Button
                size="small"
                onClick={() =>
                  onOpenSuite(selectedBatch.suiteId, {
                    tab: "runs",
                    definitionId,
                    revisionId: selectedBatch.target.revisionId,
                    batchIds: [selectedBatch.batchId],
                  })
                }
              >
                在评测中心多版本对比 →
              </Button>
            )}
          </Space>
        }
      >
        {batchesLoading ? (
          <Spin aria-label="正在加载当前 Agent 的评测结果" />
        ) : visibleBatches.length === 0 ? (
          <Empty description="当前 Agent 尚无评测记录，可在上方选择评测集立即运行。" />
        ) : (
          <div className="agent-eval-results-split">
            {/* 左栏：近期评测批次 */}
            <div className="agent-eval-batch-col">
              <div className="agent-muted-text" style={{ marginBottom: 8 }}>
                点击批次，在右侧就地查看逐条用例结果
              </div>
              <div className="agent-eval-batch-list">
                {visibleBatches.map((batch) => {
                  const selected = batch.batchId === selectedBatch?.batchId;
                  const pct = Math.round(batch.passRate * 100);
                  const rateClass = pct === 100 ? "is-high" : pct >= 80 ? "is-mid" : "is-low";
                  const revInfo = lookupRevisionLabel(
                    revisionMap,
                    definitionId,
                    batch.target.revisionId,
                  );
                  return (
                    <button
                      key={batch.batchId}
                      type="button"
                      className={`agent-eval-batch-card${selected ? " is-selected" : ""}`}
                      aria-pressed={selected}
                      onClick={() => {
                        setSelectedBatchId(batch.batchId);
                        setActiveCaseId(undefined);
                      }}
                    >
                      <div className="agent-eval-batch-card-top">
                        <strong>{batch.suiteName}</strong>
                        <span className={`agent-eval-batch-rate eval-mono ${rateClass}`}>
                          {formatPassRate(batch.passRate)}
                        </span>
                      </div>
                      <div className="agent-eval-batch-card-tags">
                        <RevisionLabel
                          revisionId={batch.target.revisionId}
                          info={revInfo}
                          fallbackStatus={batch.target.revisionStatus}
                          showCopy={false}
                        />
                        <Tag className="eval-mono">v{batch.suiteVersion}</Tag>
                        <Tag
                          color={
                            batch.status === "completed"
                              ? "success"
                              : batch.status === "failed"
                                ? "error"
                                : isBatchActive(batch.status)
                                  ? "processing"
                                  : "default"
                          }
                        >
                          {batchStatusLabels[batch.status]}
                        </Tag>
                        <span className="agent-muted-text eval-mono">
                          {batch.passedCases}/{batch.totalCases} 通过
                        </span>
                      </div>
                      <div className="agent-muted-text eval-mono">
                        {formatTimestamp(batch.createdAt)}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 右栏：选中批次逐条用例结果 */}
            <div className="agent-eval-cases-col">
              {selectedBatch && (
                <>
                  <div className="agent-eval-batch-summary">
                    <div className="agent-eval-batch-summary-copy">
                      <Space wrap size={8}>
                        <strong>{selectedBatch.suiteName}</strong>
                        <Tag className="eval-mono">v{selectedBatch.suiteVersion}</Tag>
                        <RevisionLabel
                          revisionId={selectedBatch.target.revisionId}
                          info={lookupRevisionLabel(
                            revisionMap,
                            definitionId,
                            selectedBatch.target.revisionId,
                          )}
                          fallbackStatus={selectedBatch.target.revisionStatus}
                          batchId={selectedBatch.batchId}
                        />
                        <Tag
                          color={
                            selectedBatch.passedCases === selectedBatch.totalCases &&
                            selectedBatch.totalCases > 0
                              ? "success"
                              : "warning"
                          }
                        >
                          通过 {selectedBatch.passedCases} / {selectedBatch.totalCases}（
                          {formatPassRate(selectedBatch.passRate)}）
                        </Tag>
                      </Space>
                      <span className="agent-muted-text">
                        点击任意用例「查看明细」，就地查看失败断言比对与关键步骤轨迹。
                      </span>
                    </div>
                    <Space wrap size={8}>
                      {selectedBatch.canCancel && (
                        <Button
                          size="small"
                          danger
                          loading={cancelMutation.isPending}
                          onClick={() => cancelMutation.mutate(selectedBatch)}
                        >
                          取消批次
                        </Button>
                      )}
                      {canPublishSelectedBatch && selectedBatchRevision && (
                        <Button
                          size="small"
                          type="primary"
                          disabled={baselineLocked}
                          title={baselineLockReason}
                          onClick={() => onRequestPublish(selectedBatchRevision.id)}
                        >
                          接着发布第 {selectedBatchRevision.revision} 版
                        </Button>
                      )}
                    </Space>
                  </div>

                  {selectedBatchMatrixQuery.isLoading ? (
                    <div className="eval-redesign-state">
                      <Spin aria-label="正在加载批次用例结果" />
                    </div>
                  ) : selectedBatchMatrixQuery.isError ? (
                    <Alert
                      type="error"
                      showIcon
                      title={selectedBatchMatrixQuery.error.message}
                      action={
                        <Button
                          size="small"
                          onClick={() => void selectedBatchMatrixQuery.refetch()}
                        >
                          重试
                        </Button>
                      }
                    />
                  ) : selectedRows.length === 0 ? (
                    <Empty description="该批次暂无用例明细" />
                  ) : (
                    <div className="eval-redesign-table-wrap">
                      <table className="eval-redesign-table" aria-label="当前批次逐条用例结果">
                        <thead>
                          <tr>
                            <th>用例名称</th>
                            <th>状态</th>
                            <th>评分</th>
                            <th style={{ textAlign: "right" }}>操作</th>
                          </tr>
                        </thead>
                        <tbody>
                          {selectedRows.map((row) => {
                            const cell = row.cells.find(
                              (entry) => entry.batchId === selectedBatch.batchId,
                            );
                            const outcome = cell?.outcome ?? "not_in_batch";
                            const outcomeColor =
                              outcome === "passed"
                                ? "success"
                                : outcome === "failed"
                                  ? "error"
                                  : outcome === "unknown"
                                    ? "warning"
                                    : outcome === "running" || outcome === "queued"
                                      ? "processing"
                                      : "default";
                            const canOpen = cell?.canOpenDetail === true;
                            return (
                              <tr
                                key={row.caseId}
                                className={canOpen ? "eval-row-clickable" : undefined}
                                onClick={() => {
                                  if (canOpen) setActiveCaseId(row.caseId);
                                }}
                              >
                                <td>
                                  <strong>{row.name}</strong>
                                </td>
                                <td>
                                  <Tag color={outcomeColor}>{outcomeLabels[outcome]}</Tag>
                                </td>
                                <td className="eval-mono">
                                  {cell?.score !== undefined ? cell.score.toFixed(2) : "—"}
                                </td>
                                <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                                  <Button
                                    size="small"
                                    type={outcome === "failed" ? "primary" : "default"}
                                    disabled={!canOpen}
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      if (canOpen) setActiveCaseId(row.caseId);
                                    }}
                                  >
                                    查看明细
                                  </Button>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        )}
      </Card>

      {selectedBatch && activeCaseId && !drawerAccessRevoked && (
        <EvaluationResultDrawer
          key={`${selectedBatch.batchId}:${activeCaseId}`}
          open
          api={api}
          session={session}
          sessionToken={sessionToken}
          suiteId={selectedBatch.suiteId}
          batchId={selectedBatch.batchId}
          caseId={activeCaseId}
          column={selectedColumn}
          agentName={agentName}
          revisionInfo={lookupRevisionLabel(
            revisionMap,
            definitionId,
            selectedBatch.target.revisionId,
          )}
          hadContentAccess={suiteDetail?.contentAccess === true}
          canPrev={activeRowIndex > 0}
          canNext={activeRowIndex >= 0 && activeRowIndex < selectedRows.length - 1}
          onPrev={() => {
            const prev = selectedRows[activeRowIndex - 1];
            if (prev) setActiveCaseId(prev.caseId);
          }}
          onNext={() => {
            const next = selectedRows[activeRowIndex + 1];
            if (next) setActiveCaseId(next.caseId);
          }}
          onClose={() => setActiveCaseId(undefined)}
          onAccessRevoked={handleDrawerRevoked}
          {...(onOpenRun ? { onOpenRun } : {})}
        />
      )}
    </div>
  );
}

/**
 * 轻量发布确认弹窗：彻底移除发布门槛阻断，仅展示该 Agent / 目标版本的最近评测结果作为参考。
 */
export function AgentPublishModal({
  open,
  api,
  session,
  definitionId,
  agentName,
  availabilityLabel,
  currentPublishedRevision,
  revisionId,
  revisions,
  expectedGeneration,
  read,
  write,
  canStartWrite,
  writeLocked,
  writeLockReason,
  onClose,
  onPublished,
  onOpenSuite,
  onGoToEvaluations,
}: {
  readonly open: boolean;
  readonly api: EvaluationRedesignApiContract;
  readonly session: string;
  readonly definitionId: string;
  readonly agentName?: string | undefined;
  readonly availabilityLabel?: string | undefined;
  readonly currentPublishedRevision?: number | undefined;
  readonly revisionId: string;
  readonly revisions?: readonly AgentRevisionSummaryItem[] | undefined;
  readonly expectedGeneration: number;
  readonly read: AgentRequest;
  readonly write: AgentRequest;
  readonly canStartWrite: () => boolean;
  readonly writeLocked: boolean;
  readonly writeLockReason?: string | undefined;
  readonly onClose: () => void;
  readonly onPublished: (result: AgentPublishResult) => Promise<void> | void;
  readonly onOpenSuite?: ((suiteId: string) => void) | undefined;
  readonly onGoToEvaluations?: (() => void) | undefined;
}) {
  const [submitError, setSubmitError] = useState<string>();

  const { batches, loading: batchesLoading } = useAgentRecentEvaluationBatches({
    api,
    session,
    definitionId,
    read,
    enabled: open,
  });

  useEffect(() => {
    if (open) {
      setSubmitError(undefined);
    }
  }, [open]);

  const revisionMap = useMemo(() => buildRevisionLabelMap(revisions ?? []), [revisions]);
  const targetRevisionInfo = lookupRevisionLabel(revisionMap, definitionId, revisionId);
  const targetSummary = (revisions ?? []).find((item) => item.id === revisionId);
  const isRepublishHistory = targetSummary?.status === "published";

  const targetRevisionBatch = useMemo(
    () => batches.find((batch) => batch.target.revisionId === revisionId),
    [batches, revisionId],
  );
  const latestAgentBatch = batches[0];

  const publishMutation = useMutation({
    mutationKey: agentSessionKey(session, "publish-revision", definitionId, revisionId),
    networkMode: "always",
    gcTime: 0,
    mutationFn: () =>
      write(() =>
        api.publishRevision(definitionId, revisionId, {
          expectedGeneration,
        }),
      ),
    onSuccess: async (result) => {
      setSubmitError(undefined);
      await onPublished(result);
    },
    onError: (caught) => {
      if (isAuthDenied(caught)) {
        return;
      }
      setSubmitError(caught instanceof Error ? caught.message : "发布失败，请稍后重试。");
    },
  });

  const modalTitle = targetSummary
    ? isRepublishHistory
      ? `确认重新发布第 ${targetSummary.revision} 版`
      : `确认发布第 ${targetSummary.revision} 版草稿`
    : "确认发布版本";

  return (
    <Modal
      open={open}
      title={modalTitle}
      width={600}
      okText="确认发布"
      cancelText="取消"
      confirmLoading={publishMutation.isPending}
      okButtonProps={{ disabled: writeLocked, title: writeLockReason }}
      onCancel={() => {
        if (!publishMutation.isPending) onClose();
      }}
      onOk={() => {
        if (!canStartWrite()) return;
        setSubmitError(undefined);
        publishMutation.mutate();
      }}
    >
      <Space orientation="vertical" style={{ width: "100%" }} size={14}>
        <div className="agent-publish-target-meta">
          <Space wrap size={8}>
            {agentName && <strong>{agentName}</strong>}
            <RevisionLabel
              revisionId={revisionId}
              info={targetRevisionInfo}
              fallbackStatus={targetSummary?.status ?? "draft"}
            />
          </Space>
          <div className="agent-muted-text">
            {targetSummary?.versionNotes?.trim()
              ? `版本说明：${targetSummary.versionNotes.trim()}`
              : "未填写版本说明"}
            {availabilityLabel ? ` · 开放范围：${availabilityLabel}` : ""}
          </div>
        </div>

        {/* 最近评测结果参考卡片（永不阻挡发布） */}
        {batchesLoading ? (
          <Spin size="small" aria-label="正在加载最近评测结果参考" />
        ) : targetRevisionBatch ? (
          isBatchActive(targetRevisionBatch.status) ? (
            <Alert
              type="info"
              showIcon
              title={`评测参考：第 ${targetSummary?.revision ?? ""} 版有一条「${targetRevisionBatch.suiteName}」评测正在运行中`}
              description="评测结果仅作参考，不阻挡发布。你可直接确认发布，或稍后在「评测」页签查看完成结果。"
            />
          ) : targetRevisionBatch.totalCases > 0 &&
            targetRevisionBatch.passedCases === targetRevisionBatch.totalCases ? (
            <Alert
              type="success"
              showIcon
              title={`评测参考：最近一次「${targetRevisionBatch.suiteName}」全部通过（${targetRevisionBatch.passedCases}/${targetRevisionBatch.totalCases} · ${formatPassRate(targetRevisionBatch.passRate)}）`}
              description="校验结果良好，确认后将立即发布上线。"
              action={
                onOpenSuite && (
                  <Button
                    size="small"
                    type="link"
                    onClick={() => {
                      onClose();
                      onOpenSuite(targetRevisionBatch.suiteId);
                    }}
                  >
                    查看明细
                  </Button>
                )
              }
            />
          ) : (
            <Alert
              type="warning"
              showIcon
              title={`评测参考：最近一次「${targetRevisionBatch.suiteName}」通过 ${targetRevisionBatch.passedCases}/${targetRevisionBatch.totalCases} 条用例（${formatPassRate(targetRevisionBatch.passRate)}）`}
              description="评测结果仅作参考，不阻挡发布。你可以直接确认发布，或取消后调整配置再重评。"
              action={
                onOpenSuite && (
                  <Button
                    size="small"
                    type="link"
                    onClick={() => {
                      onClose();
                      onOpenSuite(targetRevisionBatch.suiteId);
                    }}
                  >
                    查看明细
                  </Button>
                )
              }
            />
          )
        ) : (
          <Alert
            type="info"
            showIcon
            title="评测参考：该版本尚未运行过评测（不影响直接发布）"
            description={
              latestAgentBatch
                ? `该 Agent 最近一次评测为「${latestAgentBatch.suiteName}」（${formatPassRate(latestAgentBatch.passRate)}）。评测是推荐步骤而非强制门槛，你可直接确认发布，或先前往「评测」页签验证当前版本。`
                : "评测是推荐步骤而非强制门槛，你可直接确认发布，或先前往「评测」页签选评测集验证。"
            }
            action={
              onGoToEvaluations && (
                <Button
                  size="small"
                  type="link"
                  onClick={() => {
                    onClose();
                    onGoToEvaluations();
                  }}
                >
                  去评测
                </Button>
              )
            }
          />
        )}

        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {currentPublishedRevision !== undefined
            ? isRepublishHistory
              ? `确认后将把历史第 ${targetSummary?.revision ?? ""} 版重新设为当前线上版本（替换第 ${currentPublishedRevision} 版）。`
              : `发布后将立即替换线上第 ${currentPublishedRevision} 版生效。随时可在「版本与发布」页签查看或重新发布任意未撤销版本。`
            : "发布后将立即按当前开放范围对终端用户生效。随时可在「版本与发布」页签查看或重新发布任意未撤销版本。"}
        </Typography.Text>

        {submitError && <Alert type="error" showIcon title={submitError} />}
      </Space>
    </Modal>
  );
}

export { AgentPublishModal as AgentPublishGateModal };
