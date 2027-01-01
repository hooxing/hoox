import {
  CaretDownOutlined,
  CaretRightOutlined,
  RedoOutlined,
  RightOutlined,
} from "@ant-design/icons";
import type { EvaluationRedesignResponse, EvaluationSuiteSummary } from "@hoox/protocol";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, message, Spin } from "antd";
import { useRef, useState } from "react";
import { displayError } from "./admin-error-message.js";
import {
  AdminDropdownSelect,
  formatRelativeAgentTime,
  VersionBadge,
  versionKindFor,
} from "./agent-ui.js";
import { isWriteDiscarded } from "./api.js";
import type { EvaluationRedesignApiContract } from "./evaluation-redesign-api.js";
import {
  batchStatusLabels,
  evaluationRedesignKey,
  isBatchActive,
  requireLaunchableEvaluationSuite,
  useEvaluationOperationGuard,
  useEvaluationSessionIdentity,
} from "./evaluation-redesign-session.js";
import type { AgentRevisionSummaryItem } from "./evaluation-revision-labels.js";
import { baselineFirst, RevokedNotice, ScoreBar } from "./evaluation-view-shared.js";
import { type AdminTranslate, useAdminCopy } from "./i18n/copy.js";

export type HistoryBatch = EvaluationRedesignResponse<"listAgentBatches">["data"]["items"][number];

const HISTORY_PREVIEW_COUNT = 4;

export type ComparisonChange =
  | { readonly kind: "delta"; readonly delta: number }
  | { readonly kind: "same" }
  | { readonly kind: "repeats" }
  | { readonly kind: "running" }
  | { readonly kind: "queued" }
  | { readonly kind: "incomplete" }
  | { readonly kind: "incomparable" }
  | { readonly kind: "none" };

const repeatSamples = (batch: HistoryBatch | undefined) =>
  batch?.samples && batch.samples.length > 1 ? batch.samples : undefined;

/**
 * 重复组按整组判断，代表批次只是组里任意一次；单次就是自身状态。
 * 全部排队记 `queued`，仍有未结束的记 `running`，整组结束记 `completed`。
 */
const groupStatus = (batch: HistoryBatch): HistoryBatch["status"] => {
  const samples = repeatSamples(batch);
  if (!samples) return batch.status;
  if (samples.every((sample) => sample.status === "queued")) return "queued";
  return samples.some((sample) => isBatchActive(sample.status)) ? "running" : "completed";
};

const isGroupActive = (batch: HistoryBatch | undefined): boolean =>
  batch !== undefined && isBatchActive(groupStatus(batch));

/**
 * 仅在两边都已跑完、无无法判定题且两侧均带相同的题目集合摘要时给出草稿通过题数差或「通过数相同」；
 * 两侧都有记录且已结束时，任一侧为重复跑组即返回 `repeats`（界面写「看各次」，不算平均、不下结论）；
 * 进行中、单次取消或含无法判定题展示对应状态，其余统一返回 `none`（界面写「—」）。
 */
export function computeComparisonChange(
  online: HistoryBatch | undefined,
  draft: HistoryBatch | undefined,
): ComparisonChange {
  if (!online || !draft) return { kind: "none" };
  const statuses = [groupStatus(online), groupStatus(draft)];
  if (statuses.includes("running")) return { kind: "running" };
  if (statuses.includes("queued")) return { kind: "queued" };
  if (repeatSamples(online) || repeatSamples(draft)) return { kind: "repeats" };
  if (statuses.includes("cancelled")) return { kind: "incomplete" };
  if (statuses.includes("failed")) return { kind: "none" };
  if (online.unknownCases > 0 || draft.unknownCases > 0) return { kind: "incomparable" };
  if (
    online.totalCases === 0 ||
    draft.totalCases === 0 ||
    online.suiteVersion !== draft.suiteVersion ||
    online.totalCases !== draft.totalCases ||
    (online.scoredCases ?? 0) !== (draft.scoredCases ?? 0) ||
    online.passedCases + online.failedCases + (online.scoredCases ?? 0) !== online.totalCases ||
    draft.passedCases + draft.failedCases + (draft.scoredCases ?? 0) !== draft.totalCases ||
    !online.caseSetDigest ||
    !draft.caseSetDigest ||
    online.caseSetDigest !== draft.caseSetDigest
  ) {
    return { kind: "none" };
  }
  const delta = draft.passedCases - online.passedCases;
  return delta === 0 ? { kind: "same" } : { kind: "delta", delta };
}

export interface AgentEvaluationHistoryProps {
  readonly api: EvaluationRedesignApiContract;
  readonly definitionId: string;
  readonly revisions: readonly AgentRevisionSummaryItem[];
  readonly onlineRevisionId: string | undefined;
  readonly draftRevisionId: string | undefined;
  readonly suiteId: string | undefined;
  readonly revisionId: string | undefined;
  readonly historyOpen: boolean;
  readonly highlight: readonly string[];
  readonly onFilter: (filter: {
    suiteId?: string;
    revisionId?: string;
    historyOpen?: boolean;
  }) => void;
  readonly onHistoryOpenChange: (open: boolean) => void;
  readonly onOpen: (batch: HistoryBatch) => void;
  readonly onCompare: (base: HistoryBatch, other: HistoryBatch) => void;
  readonly onLaunch: () => void;
}

export function AgentEvaluationHistory(props: AgentEvaluationHistoryProps) {
  const { session, sessionToken } = useEvaluationSessionIdentity(props.api);
  // 换了登录会话就整页重建，不沿用上一会话读到的内容和失权结论。
  return (
    <SessionAgentEvaluationHistory
      key={session}
      session={session}
      sessionToken={sessionToken}
      {...props}
    />
  );
}

function SessionAgentEvaluationHistory({
  session,
  sessionToken,
  api,
  definitionId,
  revisions,
  onlineRevisionId,
  draftRevisionId,
  suiteId,
  revisionId,
  historyOpen,
  highlight,
  onFilter,
  onHistoryOpenChange,
  onOpen,
  onCompare,
  onLaunch,
}: AgentEvaluationHistoryProps & {
  readonly session: string;
  readonly sessionToken: string | undefined;
}) {
  const { t } = useAdminCopy();
  const guard = useEvaluationOperationGuard(session, sessionToken);
  const queryClient = useQueryClient();

  const hasFilter = Boolean(suiteId || revisionId || highlight.length > 0);
  const [collapsedWithFilter, setCollapsedWithFilter] = useState(false);
  const [historyExpanded, setHistoryExpanded] = useState(false);
  const [compareMode, setCompareMode] = useState(false);
  const [picked, setPicked] = useState<readonly HistoryBatch[]>([]);
  const historyCardRef = useRef<HTMLElement>(null);

  const onlineRevision = onlineRevisionId
    ? revisions.find((item) => item.id === onlineRevisionId)
    : undefined;
  const draftRevision = draftRevisionId
    ? revisions.find((item) => item.id === draftRevisionId)
    : undefined;

  const useLatestQuery = (
    slot: "online" | "draft",
    targetRevision: AgentRevisionSummaryItem | undefined,
  ) =>
    useQuery({
      enabled: !guard.revoked && targetRevision !== undefined,
      queryKey: evaluationRedesignKey(
        session,
        "latest-per-suite",
        definitionId,
        slot,
        targetRevision?.id,
      ),
      queryFn: () =>
        guard.run(() =>
          api.listAgentBatches({
            definitionId,
            ...(targetRevision ? { revisionId: targetRevision.id } : {}),
            latestPerSuite: true,
            limit: 100,
          }),
        ),
      staleTime: 0,
      gcTime: 0,
      retry: false,
      refetchInterval: (query) =>
        query.state.data?.items.some((item) => isGroupActive(item)) ? 2_000 : false,
    });

  const onlineLatest = useLatestQuery("online", onlineRevision);
  const draftLatest = useLatestQuery("draft", draftRevision);

  const history = useInfiniteQuery({
    enabled: !guard.revoked,
    queryKey: evaluationRedesignKey(session, "history", definitionId, suiteId, revisionId),
    queryFn: ({ pageParam }) =>
      guard.run(() =>
        api.listAgentBatches({
          definitionId,
          ...(suiteId ? { suiteId } : {}),
          ...(revisionId ? { revisionId } : {}),
          ...(pageParam ? { cursor: pageParam } : {}),
        }),
      ),
    initialPageParam: "",
    getNextPageParam: (page) => page.nextCursor,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchInterval: (query) =>
      query.state.data?.pages.some((page) => page.items.some((item) => isBatchActive(item.status)))
        ? 2_000
        : false,
  });

  const relatedSuitesKey = evaluationRedesignKey(session, "agent-suites", definitionId);
  const relatedSuites = useQuery({
    enabled: !guard.revoked,
    queryKey: relatedSuitesKey,
    queryFn: () =>
      guard.run(() => api.listSuites({ definitionId, includeArchived: true, limit: 100 })),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });

  const refreshAll = () =>
    Promise.allSettled([
      queryClient.invalidateQueries({
        queryKey: evaluationRedesignKey(session, "latest-per-suite", definitionId),
      }),
      queryClient.invalidateQueries({
        queryKey: evaluationRedesignKey(session, "history", definitionId),
      }),
      queryClient.invalidateQueries({ queryKey: relatedSuitesKey }),
    ]);

  const cancel = useMutation({
    mutationKey: evaluationRedesignKey(session, "cancel-batch"),
    mutationFn: (batch: HistoryBatch) =>
      guard.run(() => api.cancelBatch(batch.suiteId, batch.batchId)),
    onSettled: refreshAll,
  });

  const quickLaunch = useMutation({
    mutationKey: evaluationRedesignKey(session, "quick-launch"),
    mutationFn: async ({
      suiteId: targetSuiteId,
      targetRevisionId,
    }: {
      readonly suiteId: string;
      readonly targetRevisionId: string;
    }) => {
      const detail = await guard.readContent(() => api.getSuite(targetSuiteId));
      requireLaunchableEvaluationSuite(detail, t);
      return guard.run(() =>
        api.launchBatches(targetSuiteId, {
          expectedContentVersion: detail.contentVersion,
          targets: [{ definitionId, revisionId: targetRevisionId }],
          maxConcurrency: 4,
        }),
      );
    },
    onSuccess: refreshAll,
  });

  if (guard.revoked) return <RevokedNotice />;

  const onlineBySuite = new Map(
    (onlineLatest.data?.items ?? []).map((item) => [item.suiteId, item]),
  );
  const draftBySuite = new Map((draftLatest.data?.items ?? []).map((item) => [item.suiteId, item]));
  const suitesById = new Map<string, EvaluationSuiteSummary>(
    (relatedSuites.data?.items ?? []).map((suite) => [suite.suiteId, suite]),
  );
  const historyItems = history.data?.pages.flatMap((page) => page.items) ?? [];
  // 重复跑的样本摘要没有未通过数，通过数的分母要回到同一批已读到的记录里取。
  const loaded = new Map(
    [...historyItems, ...(onlineLatest.data?.items ?? []), ...(draftLatest.data?.items ?? [])].map(
      (item) => [item.batchId, item],
    ),
  );

  const comparisonRows = [
    ...new Set<string>([...draftBySuite.keys(), ...onlineBySuite.keys(), ...suitesById.keys()]),
  ]
    .flatMap((id) => {
      const online = onlineBySuite.get(id);
      const draft = draftBySuite.get(id);
      const summary = suitesById.get(id);
      const batch = draft ?? online;
      const suiteName = summary?.name ?? batch?.suiteName;
      const caseCount = summary?.caseCount ?? batch?.totalCases;
      if (suiteName === undefined || caseCount === undefined) return [];
      const active = isGroupActive(draft) || isGroupActive(online);
      const latestTime = [draft?.createdAt, online?.createdAt]
        .filter((value): value is string => value !== undefined)
        .sort()
        .at(-1);
      return [
        {
          suiteId: id,
          suiteName,
          caseCount,
          archived: summary?.status === "archived",
          online,
          draft,
          active,
          sortKey: latestTime ?? summary?.updatedAt ?? "",
        },
      ];
    })
    .sort((left, right) =>
      left.active !== right.active
        ? left.active
          ? -1
          : 1
        : right.sortKey.localeCompare(left.sortKey) ||
          left.suiteName.localeCompare(right.suiteName),
    );

  const initialPending =
    history.isPending ||
    (onlineRevision !== undefined && onlineLatest.isPending) ||
    (draftRevision !== undefined && draftLatest.isPending);
  if (initialPending) {
    return (
      <div className="ev-page">
        <Spin aria-label={t("loading")} />
      </div>
    );
  }

  const hasBoth = onlineRevision !== undefined && draftRevision !== undefined;
  const quickLaunchRevision = draftRevision ?? onlineRevision;
  const onlineFailed = onlineRevision !== undefined && onlineLatest.isError;
  const draftFailed = draftRevision !== undefined && draftLatest.isError;
  const topError = [history.error, relatedSuites.error, cancel.error, quickLaunch.error].find(
    (err) => err !== null && err !== undefined && !isWriteDiscarded(err),
  );
  // 若整个对比表没有行且某列失败，把列错误升到顶部提示；已有行时该列就地展示「读取失败」与重试。
  const displayFailure =
    topError ??
    (comparisonRows.length === 0 ? (onlineLatest.error ?? draftLatest.error) : undefined);

  if (
    !displayFailure &&
    !onlineFailed &&
    !draftFailed &&
    !suiteId &&
    !revisionId &&
    comparisonRows.length === 0 &&
    historyItems.length === 0
  ) {
    return (
      <div className="ev-page">
        <section className="ev-card ev-empty-card">
          <p>{draftRevision ? t("evrEmptyDraft") : t("evrEmptyLive")}</p>
          <Button type="primary" onClick={onLaunch}>
            {t("evrLaunch")}
          </Button>
        </section>
      </div>
    );
  }

  const isHistoryOpen = historyOpen || (hasFilter && !collapsedWithFilter);
  const shownHistory = historyExpanded
    ? historyItems
    : historyItems.slice(0, HISTORY_PREVIEW_COUNT);
  const historyCountLabel = history.hasNextPage
    ? `${historyItems.length}+`
    : String(historyItems.length);
  const sameSuite = picked.length === 2 && picked[0]?.suiteId === picked[1]?.suiteId;
  const togglePick = (batch: HistoryBatch) => {
    setPicked((current) => {
      if (current.some((item) => item.batchId === batch.batchId)) {
        return current.filter((item) => item.batchId !== batch.batchId);
      }
      if (current.length >= 2) {
        void message.info(t("evrPickTwo"));
        return current;
      }
      return [...current, batch];
    });
  };

  const suiteFilterOptions = [
    { value: "", label: t("evrAllSuites") },
    ...new Map([
      ...comparisonRows.map((row) => [row.suiteId, row.suiteName] as const),
      ...historyItems.map((item) => [item.suiteId, item.suiteName] as const),
    ]),
  ].map((entry) => (Array.isArray(entry) ? { value: entry[0], label: entry[1] } : entry));

  const versionFilterOptions = [
    { value: "", label: t("evrAllVersions") },
    ...revisions.map((revision) => {
      const base = t("versionN", revision.revision);
      const kind = versionKindFor(revision, onlineRevisionId);
      const suffix =
        kind === "live"
          ? t("verLiveSuffix")
          : kind === "draft"
            ? t("verDraftSuffix")
            : kind === "revoked"
              ? t("verRevokedSuffix")
              : "";
      return {
        value: revision.id,
        label: suffix ? t("evrVersionOptionWithStatus", base, suffix) : base,
      };
    }),
  ];

  const headTitle = hasBoth
    ? t("evrLiveVsDraft")
    : onlineRevision
      ? t("evrLiveResults")
      : t("evrDraftResults");
  const headHint = hasBoth ? undefined : onlineRevision ? t("evrNoDraftHint") : t("evrNoLiveHint");

  return (
    <div className="ev-page">
      {displayFailure && (
        <Alert
          type="error"
          showIcon
          title={displayError(displayFailure, t)}
          action={
            displayFailure === history.error ||
            displayFailure === relatedSuites.error ||
            displayFailure === onlineLatest.error ||
            displayFailure === draftLatest.error ? (
              <Button onClick={() => void refreshAll()}>{t("retry")}</Button>
            ) : undefined
          }
        />
      )}

      {quickLaunchRevision && comparisonRows.length > 0 && (
        <section className="ev-card ev-compare-section" aria-label={headTitle}>
          <header className="ev-card-head">
            <div className="ev-card-head-title">
              <h2>{headTitle}</h2>
              {headHint && <span className="ev-card-head-hint">{headHint}</span>}
            </div>
            <Button size="small" onClick={onLaunch}>
              {t("evrLaunch")}
            </Button>
          </header>
          <table className="ev-compare-table">
            <thead>
              <tr>
                <th className={hasBoth ? "ev-col-suite" : "ev-col-suite-wide"}>
                  {t("evrColSuite")}
                </th>
                {onlineRevision && (
                  <th className={hasBoth ? "ev-col-online" : "ev-col-single"}>
                    {t("evrColLiveVer", t("versionN", onlineRevision.revision))}
                  </th>
                )}
                {draftRevision && (
                  <th className={hasBoth ? "ev-col-draft" : "ev-col-single"}>
                    {t("evrColDraftVer", t("versionN", draftRevision.revision))}
                  </th>
                )}
                {hasBoth && <th className="ev-col-verdict">{t("evrChange")}</th>}
                <th className="ev-col-action">{t("evrColAction")}</th>
              </tr>
            </thead>
            <tbody>
              {comparisonRows.map((row) => {
                const targetBatch = draftRevision ? row.draft : row.online;
                const targetFailed = draftRevision ? draftFailed : onlineFailed;
                const launchingThis =
                  quickLaunch.isPending && quickLaunch.variables?.suiteId === row.suiteId;
                const cancellingThis =
                  cancel.isPending && cancel.variables?.batchId === targetBatch?.batchId;
                return (
                  <tr key={row.suiteId}>
                    <td>
                      <span className="ev-suite-name" title={row.suiteName}>
                        {row.suiteName}
                      </span>
                      <span className="ev-suite-meta">{t("evrCaseCount", row.caseCount)}</span>
                    </td>
                    {onlineRevision && (
                      <td>
                        <ResultCell
                          loaded={loaded}
                          batch={row.online}
                          failed={onlineFailed}
                          onRetry={() => void onlineLatest.refetch()}
                          suiteName={row.suiteName}
                          onOpen={onOpen}
                        />
                      </td>
                    )}
                    {draftRevision && (
                      <td>
                        <ResultCell
                          loaded={loaded}
                          batch={row.draft}
                          failed={draftFailed}
                          onRetry={() => void draftLatest.refetch()}
                          suiteName={row.suiteName}
                          onOpen={onOpen}
                        />
                      </td>
                    )}
                    {hasBoth && (
                      <td>
                        <ChangeCell
                          change={
                            onlineFailed || draftFailed
                              ? { kind: "none" }
                              : computeComparisonChange(row.online, row.draft)
                          }
                          suiteName={row.suiteName}
                          online={row.online}
                          draft={row.draft}
                          onCompare={onCompare}
                          onViewSuiteRuns={() => {
                            setCollapsedWithFilter(false);
                            setHistoryExpanded(true);
                            setCompareMode(false);
                            setPicked([]);
                            onFilter({ suiteId: row.suiteId, historyOpen: true });
                            historyCardRef.current?.scrollIntoView?.({
                              behavior: "smooth",
                              block: "nearest",
                            });
                          }}
                        />
                      </td>
                    )}
                    <td className="ev-col-action">
                      {targetFailed ? null : targetBatch && isGroupActive(targetBatch) ? (
                        targetBatch.canCancel ? (
                          <Button
                            size="small"
                            type="text"
                            aria-label={t("evrCancelRun", row.suiteName)}
                            loading={cancellingThis}
                            disabled={cancel.isPending && !cancellingThis}
                            onClick={() => cancel.mutate(targetBatch)}
                          >
                            {t("cancel")}
                          </Button>
                        ) : null
                      ) : !row.archived ? (
                        <Button
                          size="small"
                          aria-label={
                            targetBatch
                              ? t("evrRerunSuite", row.suiteName)
                              : t("evrRunSuite", row.suiteName)
                          }
                          loading={launchingThis}
                          disabled={quickLaunch.isPending && !launchingThis}
                          onClick={() =>
                            quickLaunch.mutate({
                              suiteId: row.suiteId,
                              targetRevisionId: quickLaunchRevision.id,
                            })
                          }
                        >
                          {targetBatch ? t("evrRerun") : t("evrRunOnce")}
                        </Button>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      )}

      <section
        ref={historyCardRef}
        className="ev-card ev-history-card"
        aria-label={t("evrHistoryTitle")}
      >
        <div className={`ev-history-head${isHistoryOpen ? " is-open" : ""}`}>
          <button
            type="button"
            className="ev-history-toggle"
            aria-expanded={isHistoryOpen}
            onClick={() => {
              const next = !isHistoryOpen;
              setCollapsedWithFilter(hasFilter && !next);
              onHistoryOpenChange(next);
              if (!next) {
                setCompareMode(false);
                setPicked([]);
              }
            }}
          >
            <span className="ev-history-caret" aria-hidden="true">
              {isHistoryOpen ? <CaretDownOutlined /> : <CaretRightOutlined />}
            </span>
            <span>{t("evrHistoryTitle")}</span>
            <span className="ev-count-pill">{historyCountLabel}</span>
          </button>

          {isHistoryOpen && (
            <div className="ev-history-controls">
              {compareMode ? (
                <>
                  <span className="ev-muted tnum">{t("evrPickedCount", picked.length)}</span>
                  {picked.length === 2 && !sameSuite && (
                    <span className="ev-compare-hint" role="status">
                      {t("evrCompareSameSuite")}
                    </span>
                  )}
                  <Button
                    size="small"
                    type="primary"
                    disabled={!sameSuite}
                    onClick={() => {
                      const [first, second] = [...picked].sort(baselineFirst);
                      if (first && second) onCompare(first, second);
                    }}
                  >
                    {t("evrStartCompare")}
                  </Button>
                  <Button
                    size="small"
                    onClick={() => {
                      setCompareMode(false);
                      setPicked([]);
                    }}
                  >
                    {t("cancel")}
                  </Button>
                </>
              ) : (
                <>
                  <AdminDropdownSelect
                    fullWidth={false}
                    className="ev-filter-select"
                    ariaLabel={t("evrSuiteFilter")}
                    value={suiteId ?? ""}
                    options={suiteFilterOptions}
                    onChange={(value) => {
                      setCollapsedWithFilter(false);
                      onFilter({
                        ...(value ? { suiteId: value } : {}),
                        ...(revisionId ? { revisionId } : {}),
                      });
                    }}
                  />
                  <AdminDropdownSelect
                    fullWidth={false}
                    className="ev-filter-select"
                    ariaLabel={t("evrVersionFilter")}
                    value={revisionId ?? ""}
                    options={versionFilterOptions}
                    onChange={(value) => {
                      setCollapsedWithFilter(false);
                      onFilter({
                        ...(suiteId ? { suiteId } : {}),
                        ...(value ? { revisionId: value } : {}),
                      });
                    }}
                  />
                  <Button
                    size="small"
                    disabled={historyItems.length < 2}
                    onClick={() => {
                      setCompareMode(true);
                      setPicked([]);
                    }}
                  >
                    {t("evrCompareTwo")}
                  </Button>
                </>
              )}
            </div>
          )}
        </div>

        {isHistoryOpen &&
          (historyItems.length === 0 ? (
            <p className="ev-empty">{t("evrNoMatchingHistory")}</p>
          ) : (
            <>
              <table className="ev-compare-table ev-history-table">
                <thead>
                  <tr>
                    {compareMode && <th className="ev-col-check" />}
                    <th>{t("evrColSuite")}</th>
                    <th className="ev-col-version">{t("evrVersion")}</th>
                    <th className="ev-col-result">{t("evrResult")}</th>
                    <th className="ev-col-time">{t("evrTime")}</th>
                    <th className="ev-col-chevron" />
                  </tr>
                </thead>
                <tbody>
                  {shownHistory.map((batch) => {
                    const checked = picked.some((item) => item.batchId === batch.batchId);
                    const highlighted = highlight.includes(batch.batchId);
                    const cancellingThis =
                      cancel.isPending && cancel.variables?.batchId === batch.batchId;
                    const sampleIndex = batch.samples?.findIndex(
                      (item) => item.batchId === batch.batchId,
                    );
                    return (
                      <tr
                        key={batch.batchId}
                        className={`ev-history-row${checked ? " is-selected" : ""}${highlighted ? " is-highlighted" : ""}`}
                        onClick={() => (compareMode ? togglePick(batch) : onOpen(batch))}
                      >
                        {compareMode && (
                          <td className="ev-col-check">
                            <input
                              type="checkbox"
                              checked={checked}
                              aria-label={t("evrPick", batch.suiteName)}
                              onClick={(event) => event.stopPropagation()}
                              onChange={() => togglePick(batch)}
                            />
                          </td>
                        )}
                        <td>
                          <div className="ev-history-suite-cell">
                            {compareMode ? (
                              <span className="ev-history-suite-name" title={batch.suiteName}>
                                {batch.suiteName}
                              </span>
                            ) : (
                              <button
                                type="button"
                                className="ev-history-open-btn"
                                title={batch.suiteName}
                                aria-label={t("evrOpenRun", batch.suiteName)}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  onOpen(batch);
                                }}
                              >
                                {batch.suiteName}
                              </button>
                            )}
                            {batch.samples && sampleIndex !== undefined && sampleIndex >= 0 && (
                              <span className="ev-pill" title={t("evrRepeat")}>
                                <RedoOutlined aria-hidden="true" /> {sampleIndex + 1}/
                                {batch.samples.length}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="ev-col-version">
                          <VersionBadge
                            revision={batch.revision}
                            kind={versionKindFor(
                              {
                                id: batch.target.revisionId,
                                status: batch.target.revisionStatus,
                              },
                              onlineRevisionId,
                            )}
                          />
                        </td>
                        <td className="ev-col-result">
                          <div className="ev-history-result-wrap">
                            <BatchResultSummary batch={batch} loaded={loaded} t={t} inline />
                            {!compareMode && batch.canCancel && (
                              <Button
                                size="small"
                                type="text"
                                className="ev-history-cancel"
                                aria-label={t("evrCancelRun", batch.suiteName)}
                                loading={cancellingThis}
                                disabled={cancel.isPending && !cancellingThis}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  cancel.mutate(batch);
                                }}
                              >
                                {t("cancel")}
                              </Button>
                            )}
                          </div>
                        </td>
                        <td className="ev-col-time">
                          <time dateTime={batch.createdAt}>
                            {formatRelativeAgentTime(batch.createdAt, t)}
                          </time>
                        </td>
                        <td className="ev-col-chevron" aria-hidden="true">
                          <RightOutlined />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>

              {(historyItems.length > HISTORY_PREVIEW_COUNT || history.hasNextPage) && (
                <div className="ev-history-foot">
                  {!historyExpanded ? (
                    <Button size="small" type="text" onClick={() => setHistoryExpanded(true)}>
                      {history.hasNextPage
                        ? t("evrShowMoreHistory")
                        : t("evrShowAllHistory", historyItems.length)}
                    </Button>
                  ) : (
                    <>
                      {history.hasNextPage && (
                        <Button
                          size="small"
                          loading={history.isFetchingNextPage}
                          onClick={() => void history.fetchNextPage()}
                        >
                          {t("loadMore")}
                        </Button>
                      )}
                      {historyItems.length > HISTORY_PREVIEW_COUNT && (
                        <Button size="small" type="text" onClick={() => setHistoryExpanded(false)}>
                          {t("evrCollapseHistory")}
                        </Button>
                      )}
                    </>
                  )}
                </div>
              )}
            </>
          ))}
      </section>
    </div>
  );
}

/** 对比表与历史表共用的单次评测结果展示，复用共享的 ScoreBar。 */
function BatchResultSummary({
  batch,
  t,
  inline,
  footer,
  loaded,
}: {
  readonly loaded: ReadonlyMap<string, HistoryBatch>;
  readonly batch: HistoryBatch;
  readonly t: AdminTranslate;
  readonly inline?: boolean;
  readonly footer?: React.ReactNode;
}) {
  const scored = batch.scoredCases ?? 0;
  const done = batch.passedCases + batch.failedCases + batch.unknownCases + scored;
  // 只计分和无法判定的题不进通过数的分母。
  const judged = batch.passedCases + batch.failedCases;
  const ratio = judged > 0 ? t("evrPassedRatio", batch.passedCases, judged) : "—";
  const samples = !inline ? repeatSamples(batch) : undefined;
  let main: React.ReactNode;
  let bar: React.ReactNode = null;

  const status = samples ? groupStatus(batch) : batch.status;

  if (samples && !isBatchActive(status)) {
    const total = samples[0]?.totalCases ?? batch.totalCases;
    const scores = samples.map((sample) => {
      if (sample.status !== "completed") {
        return { passed: batchStatusLabels(t)[sample.status], of: total };
      }
      const item = loaded.get(sample.batchId);
      return {
        passed: sample.passedCases,
        of: item ? item.passedCases + item.failedCases : sample.totalCases,
      };
    });
    main = (
      <span className="ev-repeat-scores">
        {scores.every((score) => score.of === total)
          ? t("evrRepeatScores", scores.map((score) => score.passed).join(" · "), total)
          : t("evrRepeatRatios", scores.map((score) => `${score.passed}/${score.of}`).join(" · "))}
      </span>
    );
  } else if (status === "running") {
    main = (
      <span className="ev-result-main">
        <span className="ev-running-dot" aria-hidden="true" />
        {samples ? t("evrEvaluating") : t("evrRunningRatio", done, batch.totalCases)}
      </span>
    );
    if (!samples) {
      bar = <ScoreBar passed={done} failed={0} total={batch.totalCases} className="ev-mini-bar" />;
    }
  } else if (status === "queued" || status === "cancelled" || status === "failed") {
    main = (
      <span className={`ev-result-main ${status === "failed" ? "is-alert" : "is-muted"}`}>
        {status === "cancelled"
          ? t("evrCancelledRatio", done, batch.totalCases)
          : batchStatusLabels(t)[status]}
      </span>
    );
  } else if (batch.unknownCases > 0) {
    main = (
      <span className="ev-result-main">
        <span>{ratio}</span>
        <span className="ev-result-warn">
          {inline
            ? t("evrUnknownCount", batch.unknownCases)
            : `· ${t("evrUnknownCount", batch.unknownCases)}`}
        </span>
      </span>
    );
    if (!inline) {
      bar = (
        <ScoreBar
          passed={batch.passedCases}
          failed={batch.failedCases}
          unknown={batch.unknownCases}
          total={batch.totalCases - scored}
          className="ev-mini-bar"
        />
      );
    }
  } else {
    main = <span className="ev-result-main">{ratio}</span>;
    bar = (
      <ScoreBar
        passed={batch.passedCases}
        failed={batch.failedCases}
        total={batch.totalCases - scored}
        className="ev-mini-bar"
      />
    );
  }

  return inline ? (
    <span className="ev-history-result">
      {main}
      {bar}
    </span>
  ) : (
    <>
      {main}
      <span className="ev-result-sub">
        {bar}
        {footer}
      </span>
    </>
  );
}

function ResultCell({
  loaded,
  batch,
  failed,
  onRetry,
  suiteName,
  onOpen,
}: {
  readonly loaded: ReadonlyMap<string, HistoryBatch>;
  readonly batch: HistoryBatch | undefined;
  readonly failed: boolean;
  readonly onRetry: () => void;
  readonly suiteName: string;
  readonly onOpen: (batch: HistoryBatch) => void;
}) {
  const { t } = useAdminCopy();
  if (failed) {
    return (
      <span className="ev-cell-error">
        <span>{t("evrLoadFailed")}</span>
        <Button size="small" type="link" onClick={onRetry}>
          {t("retry")}
        </Button>
      </span>
    );
  }
  if (!batch) {
    return <span className="ev-result-main is-muted">{t("evrNotTested")}</span>;
  }
  return (
    <button
      type="button"
      className="ev-result-btn"
      aria-label={t("evrOpenRun", suiteName)}
      onClick={() => onOpen(batch)}
    >
      <BatchResultSummary
        batch={batch}
        loaded={loaded}
        t={t}
        footer={
          <time dateTime={batch.createdAt}>{formatRelativeAgentTime(batch.createdAt, t)}</time>
        }
      />
    </button>
  );
}

function ChangeCell({
  change,
  suiteName,
  online,
  draft,
  onCompare,
  onViewSuiteRuns,
}: {
  readonly change: ComparisonChange;
  readonly suiteName: string;
  readonly online: HistoryBatch | undefined;
  readonly draft: HistoryBatch | undefined;
  readonly onCompare: (base: HistoryBatch, other: HistoryBatch) => void;
  readonly onViewSuiteRuns: () => void;
}) {
  const { t } = useAdminCopy();
  if (change.kind === "none") return <span className="ev-muted">—</span>;
  if (change.kind === "delta" || change.kind === "same") {
    const label =
      change.kind === "same"
        ? t("evrSamePassedCount")
        : change.delta > 0
          ? t("evrDraftDeltaPlus", change.delta)
          : t("evrDraftDeltaMinus", Math.abs(change.delta));
    if (!online || !draft) return <span className="ev-muted">—</span>;
    return (
      <button
        type="button"
        className="ev-delta-btn"
        aria-label={t("evrComparePairAria", suiteName, label)}
        onClick={() => onCompare(online, draft)}
      >
        <span>{label}</span>
        <RightOutlined aria-hidden="true" />
      </button>
    );
  }
  if (change.kind === "repeats") {
    return (
      <button
        type="button"
        className="ev-delta-btn"
        aria-label={t("evrViewSuiteRunsAria", suiteName)}
        onClick={onViewSuiteRuns}
      >
        <span>{t("evrViewRuns")}</span>
        <RightOutlined aria-hidden="true" />
      </button>
    );
  }
  const spec = {
    incomparable: ["is-warn", t("evrIncomparable")],
    incomplete: ["is-muted", t("evrIncomplete")],
    running: ["is-muted", t("evrEvaluating")],
    queued: ["is-muted", batchStatusLabels(t).queued],
  } as const;
  const [cls, label] = spec[change.kind];
  return <span className={`ev-verdict ${cls}`}>{label}</span>;
}
