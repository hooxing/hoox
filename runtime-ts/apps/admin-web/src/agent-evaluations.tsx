import { errorNotice, adminNotice, useAdminNotice } from "./i18n/notice.js";
import { displayError } from "./admin-error-message.js";
import { localeOf, useAdminCopy } from "./i18n/copy.js";
import type { AgentDefinitionDto, EvaluationBatchSummary } from "@hoox/protocol";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Card,
  Empty,
  Input,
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
import { createContext, useContext, useEffect, useId, useMemo, useState } from "react";
import { agentSessionKey } from "./agent-harness.js";
import type { EvaluationRedesignApiContract } from "./evaluation-redesign-api.js";
import {
  batchStatusLabels,
  batchWaitText,
  canEditReviewerForError,
  canLaunchEvaluationSuite,
  evaluationRedesignKey,
  evaluationRedesignReauthorize,
  formatCoverageBadge,
  formatLatencyMs,
  formatPassRate,
  formatUsageTokens,
  isAuthDenied,
  isBatchActive,
  isContentVersionConflict,
  outcomeLabels,
  preflightErrorTitle,
  readConfirmedEvaluationSuite,
  requireLaunchableEvaluationSuite,
  useEvaluationOperationGuard,
  useEvaluationSessionIdentity,
} from "./evaluation-redesign-session.js";
import { EvaluationResultDrawer } from "./evaluation-result-drawer.js";
import {
  type AgentRevisionSummaryItem,
  buildRevisionLabelMap,
  formatRevisionLabel,
  formatRevisionTooltip,
  lookupRevisionLabel,
  RevisionLabel,
} from "./evaluation-revision-labels.js";
import { formatTimestamp } from "./format-time.js";

type AgentRequest = <T>(request: () => Promise<T>) => Promise<T>;
export const EvaluationExecutionNotice = createContext<string | undefined>(undefined);

export function findOnlineRevision(
  definition: AgentDefinitionDto | undefined,
  revisions: readonly AgentRevisionSummaryItem[],
) {
  return definition?.status === "published"
    ? revisions.find(
        (item) => item.id === definition.currentRevisionId && item.status === "published",
      )
    : undefined;
}

export function canPublishAgentRevision(
  revision: AgentRevisionSummaryItem | undefined,
  onlineRevisionId: string | undefined,
) {
  return (
    revision !== undefined && revision.status !== "revoked" && revision.id !== onlineRevisionId
  );
}

export interface AgentRecentBatchItem extends EvaluationBatchSummary {
  readonly suiteName: string;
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
  key = agentSessionKey,
}: {
  readonly api: EvaluationRedesignApiContract;
  readonly session: string;
  readonly definitionId: string;
  readonly read: AgentRequest;
  readonly enabled: boolean;
  readonly key?: typeof agentSessionKey;
  readonly extraSuiteIds?: readonly string[];
}) {
  const canListSuites = enabled && typeof api.listSuites === "function";
  const canListBatches = enabled && typeof api.listBatches === "function";

  const relatedSuitesQuery = useQuery({
    queryKey: key(session, "recent-eval-suites", definitionId),
    queryFn: () => read(() => api.listSuites({ definitionId, includeArchived: true, limit: 20 })),
    enabled: canListSuites,
    staleTime: 15_000,
    gcTime: 0,
    retry: false,
  });

  const activeSuitesQuery = useQuery({
    queryKey: key(session, "active-eval-suites", definitionId),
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
          queryKey: key(session, "recent-eval-batches", definitionId, suiteId),
          queryFn: () => read(() => api.listBatches(suiteId, { definitionId, limit: 10 })),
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

interface AgentInlineEvaluationPanelProps {
  readonly api: EvaluationRedesignApiContract;
  readonly session: string;
  readonly definitionId: string;
  readonly agentName: string;
  readonly currentRevisionId?: string | undefined;
  readonly initialRevisionId?: string | undefined;
  readonly latestDraft?: AgentRevisionSummaryItem | undefined;
  readonly revisions: readonly AgentRevisionSummaryItem[];
  readonly definitionRevoked: boolean;
  readonly read: AgentRequest;
  readonly write: AgentRequest;
  readonly writeLocked: boolean;
  readonly isScopeCurrent: () => boolean;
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
}

export function AgentInlineEvaluationPanel(props: AgentInlineEvaluationPanelProps) {
  const identity = useEvaluationSessionIdentity(props.api);
  return <AgentInlineEvaluationSession key={identity.session} {...props} identity={identity} />;
}

function AgentInlineEvaluationSession(
  props: AgentInlineEvaluationPanelProps & {
    readonly identity: ReturnType<typeof useEvaluationSessionIdentity>;
  },
) {
  const { t } = useAdminCopy();
  const guard = useEvaluationOperationGuard(
    props.identity.session,
    props.identity.sessionToken,
    props.isScopeCurrent,
  );
  if (guard.revoked) {
    return <Alert type="error" showIcon title={t("sessionExpiredSignInRefresh2")} />;
  }
  return <AgentInlineEvaluationForm {...props} guard={guard} />;
}

function AgentInlineEvaluationForm({
  api,
  session: agentSession,
  identity: { session, sessionToken },
  guard,
  definitionId,
  agentName,
  currentRevisionId,
  initialRevisionId,
  latestDraft,
  revisions,
  definitionRevoked,
  read,
  write,
  writeLocked,
  baselineLocked,
  baselineLockReason,
  onRequestPublish,
  onOpenSuite,
  onOpenEvaluations,
  onOpenRun,
}: AgentInlineEvaluationPanelProps & {
  readonly identity: ReturnType<typeof useEvaluationSessionIdentity>;
  readonly guard: ReturnType<typeof useEvaluationOperationGuard>;
}) {
  const { t } = useAdminCopy();
  const executionNotice = useContext(EvaluationExecutionNotice);
  const queryClient = useQueryClient();
  const testableRevisions = useMemo(
    () => revisions.filter((item) => item.status === "draft" || item.status === "published"),
    [revisions],
  );
  const revisionMap = useMemo(() => buildRevisionLabelMap(revisions), [revisions]);

  const defaultRevisionId =
    testableRevisions.find((item) => item.id === initialRevisionId)?.id ??
    latestDraft?.id ??
    (currentRevisionId && testableRevisions.some((item) => item.id === currentRevisionId)
      ? currentRevisionId
      : undefined) ??
    testableRevisions[0]?.id ??
    "";

  const [selectedRevisionId, setSelectedRevisionId] = useState<string>(defaultRevisionId);
  const [selectedSuiteId, setSelectedSuiteId] = useState<string>("");
  const [maxConcurrency, setMaxConcurrency] = useState<number>(4);
  const concurrencyId = useId();
  const [launchedSuiteIds, setLaunchedSuiteIds] = useState<readonly string[]>([]);
  const [selectedBatchId, setSelectedBatchId] = useState<string>();
  const [revFilter, setRevFilter] = useState<string>("all");
  const [launchError, setLaunchError] = useAdminNotice();
  const [launchNotice, setLaunchNotice] = useAdminNotice();
  const [conflictVersion, setConflictVersion] = useState<number>();
  const [activeCaseId, setActiveCaseId] = useState<string>();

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
    read: (request) => guard.run(() => read(request)),
    key: evaluationRedesignKey,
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

  const suiteKey = evaluationRedesignKey(
    session,
    "inline-eval-suite",
    definitionId,
    selectedSuiteId,
  );
  const suiteDetailQuery = useQuery({
    ...evaluationRedesignReauthorize,
    queryKey: suiteKey,
    queryFn: () => guard.readContent(() => read(() => api.getSuite(selectedSuiteId))),
    enabled: selectedSuiteId !== "" && typeof api.getSuite === "function",
  });

  const suiteDetail =
    suiteDetailQuery.isSuccess && suiteDetailQuery.isFetchedAfterMount
      ? suiteDetailQuery.data
      : undefined;

  const previewQuery = useQuery({
    queryKey: evaluationRedesignKey(
      session,
      "inline-eval-preview",
      definitionId,
      selectedSuiteId,
      suiteDetail?.contentVersion ?? 0,
      selectedRevisionId,
      maxConcurrency,
    ),
    queryFn: () =>
      guard.run(() =>
        read(() =>
          api.previewBatch(selectedSuiteId, {
            expectedContentVersion: suiteDetail?.contentVersion ?? 1,
            targets: [{ definitionId, revisionId: selectedRevisionId }],
            maxConcurrency,
          }),
        ),
      ),
    enabled:
      canLaunchEvaluationSuite(suiteDetail) &&
      selectedRevisionId !== "" &&
      typeof api.previewBatch === "function",
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });

  const currentSuite = () => readConfirmedEvaluationSuite(queryClient, suiteKey);

  function refreshBatches(suiteId: string) {
    for (const key of [evaluationRedesignKey(session), agentSessionKey(agentSession)]) {
      void queryClient.invalidateQueries({
        queryKey: [...key, "recent-eval-suites", definitionId],
      });
      void queryClient.invalidateQueries({
        queryKey: [...key, "recent-eval-batches", definitionId, suiteId],
      });
    }
  }

  const launchMutation = useMutation({
    mutationKey: evaluationRedesignKey(session, "inline-eval-launch", definitionId),
    networkMode: "always",
    gcTime: 0,
    mutationFn: () =>
      guard.run(
        () => {
          const suite = requireLaunchableEvaluationSuite(suiteDetail && currentSuite(), t);
          if (
            definitionRevoked ||
            !testableRevisions.some((item) => item.id === selectedRevisionId)
          ) {
            throw new Error(t("selectVersionToValidate"));
          }
          return write(() =>
            api.launchBatches(selectedSuiteId, {
              expectedContentVersion: suite.contentVersion,
              targets: [{ definitionId, revisionId: selectedRevisionId }],
              maxConcurrency,
            }),
          );
        },
        (result) => {
          if (!canLaunchEvaluationSuite(currentSuite())) return;
          setLaunchError(undefined);
          setConflictVersion(undefined);
          const launchedBatch = result.batches[0];
          setLaunchedSuiteIds((prev) =>
            prev.includes(selectedSuiteId) ? prev : [selectedSuiteId, ...prev],
          );
          if (launchedBatch) {
            setSelectedBatchId(launchedBatch.batchId);
            setRevFilter("all");
            setLaunchNotice(adminNotice("evaluationStarted", suiteDetail?.name ?? selectedSuiteId));
          }
          refreshBatches(selectedSuiteId);
        },
      ),
    onError: (caught) => {
      if (!guard.isCurrent()) return;
      if (isContentVersionConflict(caught)) {
        setConflictVersion(caught.details.currentContentVersion);
        setLaunchError(errorNotice(caught));
        return;
      }
      setLaunchError(errorNotice(caught, adminNotice("evaluationStartError")));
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
    queryKey: evaluationRedesignKey(
      session,
      "inline-eval-matrix",
      definitionId,
      selectedBatch?.suiteId ?? "",
      selectedBatch?.batchId ?? "",
    ),
    queryFn: () =>
      guard.run(() =>
        read(() =>
          api.getMatrix(selectedBatch?.suiteId ?? "", {
            batchIds: selectedBatch?.batchId ?? "",
            limit: 50,
          }),
        ),
      ),
    enabled: Boolean(selectedBatch) && typeof api.getMatrix === "function",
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
    mutationKey: evaluationRedesignKey(session, "inline-eval-cancel", definitionId),
    networkMode: "always",
    gcTime: 0,
    mutationFn: (batch: AgentRecentBatchItem) =>
      guard.run(
        () => {
          const latest = queryClient.getQueryState<{
            readonly items: readonly EvaluationBatchSummary[];
          }>(evaluationRedesignKey(session, "recent-eval-batches", definitionId, batch.suiteId));
          if (
            latest?.status !== "success" ||
            !latest.data?.items.some(
              (item) =>
                item.batchId === batch.batchId && item.canCancel && isBatchActive(item.status),
            )
          ) {
            throw new Error(t("batchCannotCancel"));
          }
          return write(() => api.cancelBatch(batch.suiteId, batch.batchId));
        },
        () => {
          refreshBatches(batch.suiteId);
          void queryClient.invalidateQueries({
            queryKey: evaluationRedesignKey(
              session,
              "inline-eval-matrix",
              definitionId,
              batch.suiteId,
              batch.batchId,
            ),
          });
        },
      ),
  });

  const revisionFilterOptions = useMemo(() => {
    const revIds = [...new Set(batches.map((batch) => batch.target.revisionId))];
    return [
      { label: t("allVersionsCount", batches.length), value: "all" },
      ...revIds.map((revId) => {
        const sample = batches.find((batch) => batch.target.revisionId === revId);
        const rev = revisions.find((item) => item.id === revId);
        const info = lookupRevisionLabel(revisionMap, definitionId, revId);
        const status = rev?.status ?? info?.status ?? sample?.target.revisionStatus;
        const statusLabel =
          status === "published"
            ? t("published")
            : status === "draft"
              ? t("draft")
              : status === "revoked"
                ? t("revoked")
                : "";
        const concise =
          rev !== undefined
            ? t("versionWithSuffix", rev.revision, statusLabel ? ` · ${statusLabel}` : "")
            : formatRevisionLabel({ info, fallbackStatus: sample?.target.revisionStatus }, t);
        return {
          label: concise,
          value: revId,
        };
      }),
    ];
  }, [batches, definitionId, revisionMap, revisions, t]);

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
    !definitionRevoked && canPublishAgentRevision(selectedBatchRevision, currentRevisionId);

  const canLaunchSelected =
    canLaunchEvaluationSuite(suiteDetail) &&
    selectedRevisionId !== "" &&
    !definitionRevoked &&
    !previewQuery.isFetching &&
    !previewQuery.isError;

  return (
    <div className="agent-eval-panel">
      {/* 草稿温和推荐条（绝不阻挡）；已撤销 Agent 不可普通发布，隐藏此提示 */}
      {latestDraft && !definitionRevoked && (
        <section className="agent-eval-guide-bar" aria-label={t("draftEvaluationTipAria")}>
          <div className="agent-eval-guide-copy">
            <strong>{t("draftPendingEvaluateFirst", latestDraft.revision)}</strong>
            <span>{t("evaluationOptionalNote", " ", latestDraft.revision)}</span>
          </div>
          <Button
            size="small"
            disabled={baselineLocked}
            title={baselineLockReason}
            onClick={() => onRequestPublish(latestDraft.id)}
          >
            {t("skipEvaluationPublish")}
          </Button>
        </section>
      )}

      {/* 区块 A：就地发起评测 */}
      <Card
        title={t("evaluateHere")}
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
                {t("maintainSuiteCases")}
              </Button>
            )}
            {onOpenEvaluations && (
              <Button
                size="small"
                type="link"
                onClick={() => onOpenEvaluations(definitionId, selectedRevisionId || undefined)}
              >
                {t("allEvaluationSuites")}
              </Button>
            )}
          </Space>
        }
      >
        <Typography.Paragraph type="secondary" style={{ marginTop: 0, marginBottom: 14 }}>
          {t("suitesIndependentNote")}
        </Typography.Paragraph>

        {activeSuitesError ? (
          <Alert
            type="error"
            showIcon
            title={displayError(activeSuitesError, t, t("suitesLoadError"))}
          />
        ) : activeSuitesLoading ? (
          <Spin aria-label={t("loadingSuites")} />
        ) : activeSuites.length === 0 ? (
          <Empty description={t("noActiveSuites")}>
            {onOpenEvaluations && (
              <Button
                type="primary"
                onClick={() => onOpenEvaluations(definitionId, selectedRevisionId || undefined)}
              >
                {t("createSuiteInEvaluations")}
              </Button>
            )}
          </Empty>
        ) : (
          <div className="agent-eval-launch-grid">
            <div className="agent-eval-launch-form">
              <div className="agent-eval-form-row">
                <div className="eval-field">
                  <span>{t("selectVersionToValidateLabel")}</span>
                  <Select
                    aria-label={t("selectVersionToValidateLabel")}
                    style={{ width: "100%" }}
                    virtual={false}
                    value={selectedRevisionId || undefined}
                    options={testableRevisions.map((item) => {
                      const info = lookupRevisionLabel(revisionMap, definitionId, item.id);
                      const isCurrent = item.id === currentRevisionId;
                      return {
                        value: item.id,
                        label: `${formatRevisionLabel({ info, fallbackStatus: item.status }, t)}${isCurrent ? t("liveParen") : ""}`,
                        title: formatRevisionTooltip(info, t),
                      };
                    })}
                    onChange={(value) => setSelectedRevisionId(value ?? "")}
                  />
                </div>
                <div className="eval-field">
                  <span>{t("selectSharedSuite")}</span>
                  <Select
                    aria-label={t("selectSuite")}
                    style={{ width: "100%" }}
                    showSearch={{ optionFilterProp: "label" }}
                    virtual={false}
                    value={selectedSuiteId || undefined}
                    options={activeSuites.map((suite) => {
                      const sharedCount = suite.usedDefinitionIds.length;
                      return {
                        value: suite.suiteId,
                        label: t(
                          "suiteOptionLabel",
                          suite.name,
                          suite.contentVersion,
                          suite.caseCount,
                          sharedCount > 0 ? t("sharedByAgents", sharedCount) : "",
                        ),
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

              <details className="agent-eval-advanced">
                <summary>{t("advancedSettings")}</summary>
                <label className="agent-eval-concurrency-label" htmlFor={concurrencyId}>
                  {t("maxConcurrency")}
                  <InputNumber
                    id={concurrencyId}
                    size="small"
                    min={1}
                    max={32}
                    value={maxConcurrency}
                    onChange={(value) => setMaxConcurrency(value ?? 4)}
                    style={{ width: 64 }}
                  />
                </label>
              </details>

              <div className="agent-eval-launch-actions">
                <Typography.Text type="secondary" style={{ fontSize: 12, flex: "1 1 240px" }}>
                  {executionNotice ?? t("realExecutionNotice")} {t("configuredToolExecutionNotice")}
                </Typography.Text>
                <Button
                  type="primary"
                  loading={launchMutation.isPending}
                  disabled={!canLaunchSelected || writeLocked}
                  title={
                    suiteDetail && !suiteDetail.permissions.canLaunch
                      ? t("noPermissionRunSuite")
                      : suiteDetail && suiteDetail.caseCount === 0
                        ? t("suiteHasNoCases")
                        : previewQuery.isError
                          ? displayError(previewQuery.error, t)
                          : undefined
                  }
                  onClick={() => {
                    setLaunchError(undefined);
                    setLaunchNotice(undefined);
                    launchMutation.mutate();
                  }}
                >
                  {t("startEvaluation")}
                </Button>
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
                  title={t("suiteContentUpdated", conflictVersion)}
                  action={
                    <Button
                      size="small"
                      onClick={() => {
                        setConflictVersion(undefined);
                        setLaunchError(undefined);
                        void suiteDetailQuery.refetch();
                      }}
                    >
                      {t("refreshLatest")}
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
                      {t(
                        "runningNow",
                        runningBatch.suiteName,
                        formatRevisionLabel(
                          {
                            info: lookupRevisionLabel(
                              revisionMap,
                              definitionId,
                              runningBatch.target.revisionId,
                            ),
                            fallbackStatus: runningBatch.target.revisionStatus,
                          },
                          t,
                        ),
                      )}
                    </strong>
                    <span className="eval-mono">
                      {t(
                        "passedSummary",
                        runningBatch.passedCases,
                        runningBatch.totalCases,
                        " ",
                        batchStatusLabels(t)[runningBatch.status],
                      )}
                    </span>
                  </div>
                  {batchWaitText(runningBatch, t) && (
                    <span className="agent-muted-text">{batchWaitText(runningBatch, t)}</span>
                  )}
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
            <aside className="agent-eval-preview-box" aria-label={t("preflightSummaryAria")}>
              <div className="agent-eval-preview-head">
                <strong>{t("preflight")}</strong>
                {suiteDetail && <Tag className="eval-mono">v{suiteDetail.contentVersion}</Tag>}
              </div>

              {suiteDetailQuery.isLoading ? (
                <Spin size="small" aria-label={t("loadingPreflight")} />
              ) : suiteDetail && !suiteDetail.permissions.canLaunch ? (
                <Alert
                  type="warning"
                  showIcon
                  title={t("noPermissionStartEvaluation")}
                  description={t("needAdminWithWorkspace")}
                />
              ) : suiteDetail && suiteDetail.caseCount === 0 ? (
                <Alert
                  type="info"
                  showIcon
                  title={t("suiteNoValidCases")}
                  description={t("addCasesFirst")}
                />
              ) : previewQuery.isFetching ? (
                <Spin size="small" aria-label={t("preflightingBatch")} />
              ) : previewQuery.isError ? (
                <Alert
                  type="error"
                  showIcon
                  title={preflightErrorTitle(previewQuery.error, suiteDetail, t)}
                  action={
                    canEditReviewerForError(previewQuery.error, suiteDetail) && onOpenSuite ? (
                      <Button
                        size="small"
                        onClick={() =>
                          onOpenSuite(suiteDetail.suiteId, {
                            definitionId,
                            ...(selectedRevisionId ? { revisionId: selectedRevisionId } : {}),
                          })
                        }
                      >
                        {t("goToReviewerSettings")}
                      </Button>
                    ) : undefined
                  }
                />
              ) : previewQuery.data ? (
                <>
                  <dl className="agent-eval-preview-dl">
                    <div>
                      <dt>{t("validCasesRuns")}</dt>
                      <dd className="eval-mono">
                        {t(
                          "casesAndRuns",
                          previewQuery.data.totalCases,
                          previewQuery.data.totalRuns,
                        )}
                      </dd>
                    </div>
                    <div>
                      <dt>{t("gradingMethod")}</dt>
                      <dd>
                        {suiteDetail?.contentAccess && suiteDetail.reviewer
                          ? `${suiteDetail.reviewer.model.providerKey} · ${suiteDetail.reviewer.model.modelId}`
                          : t("deterministicAssertions")}
                      </dd>
                    </div>
                    <div>
                      <dt>{t("referenceLatency")}</dt>
                      <dd className="eval-mono">
                        {previewQuery.data.estimate
                          ? `${formatLatencyMs(previewQuery.data.estimate.averageLatencyMs)} (${formatCoverageBadge(previewQuery.data.estimate.latencyCoverage, t)})`
                          : t("noHistoryYet")}
                      </dd>
                    </div>
                    <div>
                      <dt>{t("referenceTokens")}</dt>
                      <dd className="eval-mono">
                        {previewQuery.data.estimate
                          ? formatUsageTokens(previewQuery.data.estimate.runUsage, t)
                          : t("noHistoryYet")}
                      </dd>
                    </div>
                  </dl>
                  {(previewQuery.data.missingTools ?? []).length === 0 ? (
                    <div className="agent-eval-tool-note is-ok">{t("allToolsAssembled")}</div>
                  ) : (
                    <div className="agent-eval-tool-note is-warn" role="note">
                      {t("missingToolsWarning")}
                      {(previewQuery.data.missingTools ?? [])
                        .map((item) =>
                          t("missingToolAffects", item.toolName, item.affectedCaseCount),
                        )
                        .join("、")}
                      {t("missingToolsNote")}
                    </div>
                  )}
                </>
              ) : (
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {t("preflightAutoShown")}
                </Typography.Text>
              )}
            </aside>
          </div>
        )}
      </Card>

      {/* 区块 B：就地查看当前 Agent 的评测结果 */}
      <Card
        className="agent-eval-card"
        title={t("currentAgentResults")}
        extra={
          <Space wrap size={10}>
            {batches.length > 0 && revisionFilterOptions.length > 1 && (
              <Segmented
                className="agent-eval-rev-filter"
                aria-label={t("filterBatchesByVersion")}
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
                {t("compareInEvaluations")}
              </Button>
            )}
          </Space>
        }
      >
        {batchesLoading ? (
          <Spin aria-label={t("loadingAgentResults")} />
        ) : visibleBatches.length === 0 ? (
          <Empty description={t("noEvaluationsYet")} />
        ) : (
          <div className="agent-eval-results-split">
            {/* 左栏：近期评测批次 */}
            <div className="agent-eval-batch-col">
              <div className="agent-muted-text" style={{ marginBottom: 8 }}>
                {t("clickBatchHint")}
              </div>
              <div className="agent-eval-batch-list">
                {visibleBatches.map((batch) => {
                  const selected = batch.batchId === selectedBatch?.batchId;
                  const pct = batch.passRate === null ? null : Math.round(batch.passRate * 100);
                  const rateClass =
                    pct === null ? "" : pct === 100 ? "is-high" : pct >= 80 ? "is-mid" : "is-low";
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
                          {batchStatusLabels(t)[batch.status]}
                        </Tag>
                        {batch.passRate !== null && (
                          <span className="agent-muted-text eval-mono">
                            {t(
                              "passedFraction",
                              batch.passedCases,
                              batch.passedCases + batch.failedCases,
                            )}
                          </span>
                        )}
                        {batch.unknownCases > 0 && (
                          <Tag>{t("evaluationInconclusiveCount", batch.unknownCases)}</Tag>
                        )}
                      </div>
                      <div className="agent-muted-text eval-mono">
                        {formatTimestamp(batch.createdAt, localeOf(t))}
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
                        {selectedBatch.passRate !== null && (
                          <Tag
                            color={
                              selectedBatch.passedCases === selectedBatch.totalCases &&
                              selectedBatch.totalCases > 0
                                ? "success"
                                : "warning"
                            }
                          >
                            {t(
                              "passedFractionRate",
                              selectedBatch.passedCases,
                              selectedBatch.passedCases + selectedBatch.failedCases,
                              formatPassRate(selectedBatch.passRate),
                            )}
                          </Tag>
                        )}
                        {selectedBatch.unknownCases > 0 && (
                          <Tag>{t("evaluationInconclusiveCount", selectedBatch.unknownCases)}</Tag>
                        )}
                      </Space>
                      {batchWaitText(selectedBatch, t) && (
                        <span className="agent-muted-text">{batchWaitText(selectedBatch, t)}</span>
                      )}
                      <span className="agent-muted-text">{t("clickCaseDetailsHint")}</span>
                    </div>
                    <Space wrap size={8}>
                      {selectedBatch.canCancel && (
                        <Button
                          size="small"
                          danger
                          loading={cancelMutation.isPending}
                          disabled={writeLocked}
                          onClick={() => cancelMutation.mutate(selectedBatch)}
                        >
                          {t("cancelBatch")}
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
                          {t("thenPublishVersion", selectedBatchRevision.revision)}
                        </Button>
                      )}
                    </Space>
                  </div>

                  {selectedBatchMatrixQuery.isLoading ? (
                    <div className="eval-redesign-state">
                      <Spin aria-label={t("loadingBatchResults")} />
                    </div>
                  ) : selectedBatchMatrixQuery.isError ? (
                    <Alert
                      type="error"
                      showIcon
                      title={displayError(selectedBatchMatrixQuery.error, t)}
                      action={
                        <Button
                          size="small"
                          onClick={() => void selectedBatchMatrixQuery.refetch()}
                        >
                          {t("retry")}
                        </Button>
                      }
                    />
                  ) : selectedRows.length === 0 ? (
                    <Empty description={t("batchNoCaseDetails")} />
                  ) : (
                    <div className="eval-redesign-table-wrap">
                      <table className="eval-redesign-table" aria-label={t("batchCaseResults")}>
                        <thead>
                          <tr>
                            <th>{t("caseName")}</th>
                            <th>{t("status")}</th>
                            <th>{t("score")}</th>
                            <th style={{ textAlign: "right" }}>{t("actions")}</th>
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
                                  <Tag color={outcomeColor}>{outcomeLabels(t)[outcome]}</Tag>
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
                                    {t("viewDetailsPlain")}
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

      {selectedBatch && activeCaseId && (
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
          hadContentAccess={false}
          isAccessCurrent={guard.isCurrent}
          readContent={guard.readContent}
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
          onAccessRevoked={guard.revoke}
          {...(onOpenRun
            ? {
                onOpenRun: (tenantId, runId) => {
                  if (guard.isCurrent()) onOpenRun(tenantId, runId);
                },
              }
            : {})}
        />
      )}
    </div>
  );
}

/**
 * 轻量发布确认弹窗：彻底移除发布门槛阻断，仅展示该 Agent / 目标版本的最近评测结果作为参考。
 */
async function findLatestRevisionEvaluation(
  api: EvaluationRedesignApiContract,
  definitionId: string,
  revisionId: string,
  signal: AbortSignal,
): Promise<AgentRecentBatchItem | null> {
  let latest: AgentRecentBatchItem | null = null;
  let cursor: string | undefined;
  do {
    signal.throwIfAborted();
    const page = await api.listSuites(
      {
        definitionId,
        includeArchived: true,
        limit: 100,
        ...(cursor ? { cursor } : {}),
      },
      signal,
    );
    for (let offset = 0; offset < page.items.length; offset += 8) {
      signal.throwIfAborted();
      await Promise.all(
        page.items.slice(offset, offset + 8).map(async (suite) => {
          const { items } = await api.listBatches(
            suite.suiteId,
            {
              definitionId,
              revisionId,
              limit: 1,
            },
            signal,
          );
          const batch = items.find(
            (item) =>
              item.target.definitionId === definitionId && item.target.revisionId === revisionId,
          );
          if (!batch) return;
          const time = Date.parse(batch.createdAt);
          const latestTime = latest ? Date.parse(latest.createdAt) : -Infinity;
          if (
            !latest ||
            time > latestTime ||
            (time === latestTime && batch.batchId > latest.batchId)
          ) {
            latest = { ...batch, suiteName: suite.name };
          }
        }),
      );
    }
    cursor = page.nextCursor;
  } while (cursor);
  signal.throwIfAborted();
  return latest;
}

export function AgentPublishModal({
  open,
  api,
  session,
  definitionId,
  agentName,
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
  browserBlockedSummary,
  targetBrowserEnabled,
  loadTargetBrowserEnabled,
  onOpenSandboxSettings,
}: {
  readonly open: boolean;
  readonly api: EvaluationRedesignApiContract;
  readonly session: string;
  readonly definitionId: string;
  readonly agentName?: string | undefined;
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
  readonly onPublished: (result: AgentDefinitionDto) => Promise<void> | void;
  readonly onOpenSuite?: ((suiteId: string) => void) | undefined;
  readonly onGoToEvaluations?: (() => void) | undefined;
  readonly browserBlockedSummary?: string | undefined;
  readonly targetBrowserEnabled?: boolean | undefined;
  readonly loadTargetBrowserEnabled?: (() => Promise<boolean>) | undefined;
  readonly onOpenSandboxSettings?: (() => void) | undefined;
}) {
  const { t } = useAdminCopy();
  const [submitError, setSubmitError] = useAdminNotice();
  const [reason, setReason] = useState("");
  const reasonFieldId = useId();

  const latestEvaluation = useQuery({
    queryKey: agentSessionKey(session, "publish-eval-reference", definitionId, revisionId),
    enabled: open && typeof api.listSuites === "function" && typeof api.listBatches === "function",
    staleTime: 0,
    gcTime: 0,
    retry: false,
    queryFn: ({ signal }) =>
      read(() => findLatestRevisionEvaluation(api, definitionId, revisionId, signal)),
  });

  useEffect(() => {
    if (open) {
      setSubmitError(undefined);
      setReason("");
    }
  }, [open, setSubmitError]);

  const revisionMap = useMemo(() => buildRevisionLabelMap(revisions ?? []), [revisions]);
  const targetRevisionInfo = lookupRevisionLabel(revisionMap, definitionId, revisionId);
  const targetSummary = (revisions ?? []).find((item) => item.id === revisionId);
  const isRepublishHistory = targetSummary?.status === "published";

  const targetBrowserQuery = useQuery({
    queryKey: agentSessionKey(session, "publish-browser-check", definitionId, revisionId),
    enabled:
      open &&
      browserBlockedSummary !== undefined &&
      targetBrowserEnabled === undefined &&
      loadTargetBrowserEnabled !== undefined,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    queryFn: () =>
      read(() =>
        loadTargetBrowserEnabled === undefined
          ? Promise.resolve(false)
          : loadTargetBrowserEnabled(),
      ),
  });
  const effectiveBrowserBlockedSummary =
    browserBlockedSummary !== undefined &&
    (targetBrowserEnabled === true || targetBrowserQuery.data === true)
      ? browserBlockedSummary
      : undefined;

  const targetRevisionBatch = latestEvaluation.isSuccess ? latestEvaluation.data : undefined;
  const targetRevoked = targetSummary?.status === "revoked";

  const publishMutation = useMutation({
    mutationKey: agentSessionKey(session, "publish-revision", definitionId, revisionId),
    networkMode: "always",
    gcTime: 0,
    mutationFn: () =>
      write(() => {
        if (targetRevoked) throw new Error(t("revokedNotPublishable"));
        return api.publishRevision(definitionId, revisionId, {
          expectedGeneration,
          ...(reason.trim() ? { reason: reason.trim() } : {}),
        });
      }),
    onSuccess: async (result) => {
      setSubmitError(undefined);
      await onPublished(result);
    },
    onError: (caught) => {
      if (isAuthDenied(caught)) {
        return;
      }
      setSubmitError(errorNotice(caught, adminNotice("publishError")));
    },
  });

  const modalTitle = targetSummary
    ? isRepublishHistory
      ? t("confirmRepublishVersion", targetSummary.revision)
      : t("confirmPublishDraftVersion", targetSummary.revision)
    : t("confirmPublishVersion");

  return (
    <Modal
      open={open}
      title={modalTitle}
      width={600}
      okText={t("confirmPublish")}
      cancelText={t("cancel")}
      confirmLoading={publishMutation.isPending}
      okButtonProps={{
        disabled: writeLocked || targetRevoked || Boolean(effectiveBrowserBlockedSummary),
        title: effectiveBrowserBlockedSummary ?? writeLockReason,
      }}
      onCancel={() => {
        if (!publishMutation.isPending) onClose();
      }}
      onOk={() => {
        if (targetRevoked || effectiveBrowserBlockedSummary || !canStartWrite()) return;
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
              ? t("versionNoteLabel", targetSummary.versionNotes.trim())
              : t("noVersionNote")}
          </div>
        </div>

        {effectiveBrowserBlockedSummary && (
          <Alert
            type="warning"
            showIcon
            title={t("browserTemplateBlocksPublish")}
            description={effectiveBrowserBlockedSummary}
            action={
              onOpenSandboxSettings && (
                <Button
                  size="small"
                  onClick={() => {
                    onClose();
                    onOpenSandboxSettings();
                  }}
                >
                  {t("goToSandboxService")}
                </Button>
              )
            }
          />
        )}

        {/* 最近评测结果参考卡片（永不阻挡发布） */}
        {latestEvaluation.isLoading ? (
          <Spin size="small" aria-label={t("loadingRecentEvaluation")} />
        ) : targetRevisionBatch ? (
          isBatchActive(targetRevisionBatch.status) ? (
            <Alert
              type="info"
              showIcon
              title={t(
                "evaluationRunningNote",
                targetSummary?.revision ?? "",
                targetRevisionBatch.suiteName,
              )}
              description={t("evaluationAdvisoryNote")}
            />
          ) : targetRevisionBatch.status === "completed" &&
            targetRevisionBatch.totalCases > 0 &&
            targetRevisionBatch.passedCases === targetRevisionBatch.totalCases ? (
            <Alert
              type="success"
              showIcon
              title={t(
                "latestAllPassed",
                targetRevisionBatch.suiteName,
                targetRevisionBatch.passedCases,
                targetRevisionBatch.passedCases + targetRevisionBatch.failedCases,
                formatPassRate(targetRevisionBatch.passRate),
              )}
              description={t("validationGoodPublishNow")}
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
                    {t("viewDetailsPlain")}
                  </Button>
                )
              }
            />
          ) : (
            <Alert
              type="warning"
              showIcon
              title={
                targetRevisionBatch.passRate === null
                  ? t("evaluationNoVerdicts", targetRevisionBatch.suiteName)
                  : t(
                      "latestPassedPartial",
                      targetRevisionBatch.suiteName,
                      targetRevisionBatch.passedCases,
                      targetRevisionBatch.passedCases + targetRevisionBatch.failedCases,
                      formatPassRate(targetRevisionBatch.passRate),
                    )
              }
              description={t("evaluationAdvisoryNote2")}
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
                    {t("viewDetailsPlain")}
                  </Button>
                )
              }
            />
          )
        ) : (
          <Alert
            type="info"
            showIcon
            title={t("noEvaluationForVersion")}
            description={t("evaluationRecommendedNote")}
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
                  {t("runEvaluation")}
                </Button>
              )
            }
          />
        )}

        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {currentPublishedRevision !== undefined
            ? isRepublishHistory
              ? t("republishConsequence", targetSummary?.revision ?? "", currentPublishedRevision)
              : t("publishReplacesLive", currentPublishedRevision)
            : t("publishTakesEffect")}
        </Typography.Text>

        <label htmlFor={reasonFieldId}>
          {t("agentPublicationReason")}
          <Input.TextArea
            id={reasonFieldId}
            aria-label={t("agentPublicationReason")}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            maxLength={500}
            autoSize={{ minRows: 2, maxRows: 4 }}
          />
        </label>
        {submitError && <Alert type="error" showIcon title={submitError} />}
      </Space>
    </Modal>
  );
}
