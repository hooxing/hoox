import { errorNotice, adminNotice, useAdminNotice } from "./i18n/notice.js";
import { useAdminCopy } from "./i18n/copy.js";
import type { AgentDefinitionDto, EvaluationBatchSummary } from "@hoox/protocol";
import { useMutation, useQueries, useQuery } from "@tanstack/react-query";
import { Alert, Button, Input, Modal, Space, Spin, Typography } from "antd";
import { useEffect, useId, useMemo, useState } from "react";
import { agentSessionKey } from "./agent-harness.js";
import type { EvaluationRedesignApiContract } from "./evaluation-redesign-api.js";
import { formatPassRate, isAuthDenied, isBatchActive } from "./evaluation-redesign-session.js";
import {
  type AgentRevisionSummaryItem,
  buildRevisionLabelMap,
  lookupRevisionLabel,
  RevisionLabel,
} from "./evaluation-revision-labels.js";

type AgentRequest = <T>(request: () => Promise<T>) => Promise<T>;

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
  onOpenEvaluation,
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
  readonly onOpenEvaluation?: ((suiteId: string, batchId: string) => void) | undefined;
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
              action={
                onOpenEvaluation && (
                  <Button
                    size="small"
                    type="link"
                    onClick={() => {
                      onClose();
                      onOpenEvaluation(targetRevisionBatch.suiteId, targetRevisionBatch.batchId);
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
              action={
                onOpenEvaluation && (
                  <Button
                    size="small"
                    type="link"
                    onClick={() => {
                      onClose();
                      onOpenEvaluation(targetRevisionBatch.suiteId, targetRevisionBatch.batchId);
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
