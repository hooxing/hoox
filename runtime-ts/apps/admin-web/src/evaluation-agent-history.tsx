import {
  CaretDownOutlined,
  CaretRightOutlined,
  RedoOutlined,
  RightOutlined,
} from "@ant-design/icons";
import type { EvaluationRedesignResponse, EvaluationSuiteSummary } from "@hoox/protocol";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, message, Spin } from "antd";
import { useEffect, useMemo, useState } from "react";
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
  useEvaluationSessionIdentity,
} from "./evaluation-redesign-session.js";
import type { AgentRevisionSummaryItem } from "./evaluation-revision-labels.js";
import {
  baselineFirst,
  RevokedNotice,
  useEvaluationView,
  useRevokeOnDenied,
} from "./evaluation-view-shared.js";
import { type AdminTranslate, useAdminCopy } from "./i18n/copy.js";

export type HistoryBatch = EvaluationRedesignResponse<"listAgentBatches">["data"]["items"][number];

const HISTORY_PREVIEW_COUNT = 4;

export type ComparisonVerdict =
  | "better"
  | "worse"
  | "same"
  | "running"
  | "queued"
  | "incomplete"
  | "incomparable"
  | "none";

/**
 * 仅在两边都已跑完、无无法判定题且题目集合完全一致时给出「变好／变差／持平」；
 * 进行中、取消或含无法判定题展示对应状态，其余（如未测、改题、抽跑不同子集）统一返回 `none`（界面写「—」）。
 */
export function computeComparisonVerdict(
  online: HistoryBatch | undefined,
  draft: HistoryBatch | undefined,
): ComparisonVerdict {
  if (!online || !draft) return "none";
  if (draft.status === "running" || online.status === "running") return "running";
  if (draft.status === "queued" || online.status === "queued") return "queued";
  if (draft.status === "cancelled" || online.status === "cancelled") return "incomplete";
  if (online.status !== "completed" || draft.status !== "completed") return "none";
  if (online.unknownCases > 0 || draft.unknownCases > 0) return "incomparable";
  if (
    online.totalCases === 0 ||
    draft.totalCases === 0 ||
    online.suiteVersion !== draft.suiteVersion ||
    online.totalCases !== draft.totalCases ||
    online.passedCases + online.failedCases !== online.totalCases ||
    draft.passedCases + draft.failedCases !== draft.totalCases
  ) {
    return "none";
  }
  if (
    online.caseSetDigest !== undefined &&
    draft.caseSetDigest !== undefined &&
    online.caseSetDigest !== draft.caseSetDigest
  ) {
    return "none";
  }
  if (draft.passedCases > online.passedCases) return "better";
  if (draft.passedCases < online.passedCases) return "worse";
  return "same";
}

function indexLatestBySuite(
  items: readonly HistoryBatch[] | undefined,
  revisionId: string | undefined,
): ReadonlyMap<string, HistoryBatch> {
  const bySuite = new Map<string, HistoryBatch>();
  if (!items || !revisionId) return bySuite;
  for (const item of items) {
    if (item.target.revisionId !== revisionId) continue;
    const prev = bySuite.get(item.suiteId);
    if (
      !prev ||
      item.createdAt > prev.createdAt ||
      (item.createdAt === prev.createdAt && item.batchId > prev.batchId)
    ) {
      bySuite.set(item.suiteId, item);
    }
  }
  return bySuite;
}

interface ComparisonRow {
  readonly suiteId: string;
  readonly suiteName: string;
  readonly caseCount: number;
  readonly archived: boolean;
  readonly online: HistoryBatch | undefined;
  readonly draft: HistoryBatch | undefined;
  readonly sortKey: string;
  readonly active: boolean;
}

export interface AgentEvaluationHistoryProps {
  readonly api: EvaluationRedesignApiContract;
  readonly definitionId: string;
  readonly revisions: readonly AgentRevisionSummaryItem[];
  readonly onlineRevisionId: string | undefined;
  readonly suiteId: string | undefined;
  readonly revisionId: string | undefined;
  readonly highlight: readonly string[];
  readonly onFilter: (filter: { suiteId?: string; revisionId?: string }) => void;
  readonly onOpen: (batch: HistoryBatch) => void;
  readonly onCompare: (base: HistoryBatch, other: HistoryBatch) => void;
  readonly onLaunch: () => void;
}

export function AgentEvaluationHistory(props: AgentEvaluationHistoryProps) {
  const { session } = useEvaluationSessionIdentity(props.api);
  // 换了登录会话就整页重建，不沿用上一会话读到的内容和失权结论。
  return <SessionAgentEvaluationHistory key={session} {...props} />;
}

function SessionAgentEvaluationHistory({
  api,
  definitionId,
  revisions,
  onlineRevisionId,
  suiteId,
  revisionId,
  highlight,
  onFilter,
  onOpen,
  onCompare,
  onLaunch,
}: AgentEvaluationHistoryProps) {
  const { t } = useAdminCopy();
  const view = useEvaluationView(api);
  const queryClient = useQueryClient();

  const hasInitialFilter = Boolean(suiteId || revisionId || highlight.length > 0);
  const [historyOpen, setHistoryOpen] = useState(hasInitialFilter);
  useEffect(() => {
    if (suiteId || revisionId || highlight.length > 0) {
      setHistoryOpen(true);
    }
  }, [suiteId, revisionId, highlight.length]);
  const [historyExpanded, setHistoryExpanded] = useState(false);
  const [compareMode, setCompareMode] = useState(false);
  const [picked, setPicked] = useState<readonly HistoryBatch[]>([]);

  const sortedRevisions = useMemo(
    () => [...revisions].sort((left, right) => right.revision - left.revision),
    [revisions],
  );
  const onlineRevision = useMemo(
    () =>
      onlineRevisionId
        ? sortedRevisions.find(
            (item) => item.id === onlineRevisionId && item.status === "published",
          )
        : undefined,
    [onlineRevisionId, sortedRevisions],
  );
  const draftRevision = useMemo(
    () =>
      sortedRevisions.find(
        (item) =>
          item.status === "draft" &&
          (onlineRevision === undefined || item.revision > onlineRevision.revision),
      ),
    [onlineRevision, sortedRevisions],
  );

  const onlineLatestKey = evaluationRedesignKey(
    view.session,
    "latest-per-suite",
    definitionId,
    "online",
    onlineRevision?.id,
  );
  const onlineLatest = useQuery({
    enabled: !view.revoked && onlineRevision !== undefined,
    queryKey: onlineLatestKey,
    queryFn: () =>
      onlineRevision
        ? api.listAgentBatches({
            definitionId,
            revisionId: onlineRevision.id,
            latestPerSuite: true,
            limit: 100,
          })
        : Promise.resolve({ items: [] }),
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchInterval: (query) =>
      query.state.data?.items.some((item) => isBatchActive(item.status)) ? 2_000 : false,
  });

  const draftLatestKey = evaluationRedesignKey(
    view.session,
    "latest-per-suite",
    definitionId,
    "draft",
    draftRevision?.id,
  );
  const draftLatest = useQuery({
    enabled: !view.revoked && draftRevision !== undefined,
    queryKey: draftLatestKey,
    queryFn: () =>
      draftRevision
        ? api.listAgentBatches({
            definitionId,
            revisionId: draftRevision.id,
            latestPerSuite: true,
            limit: 100,
          })
        : Promise.resolve({ items: [] }),
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchInterval: (query) =>
      query.state.data?.items.some((item) => isBatchActive(item.status)) ? 2_000 : false,
  });

  const historyKey = evaluationRedesignKey(
    view.session,
    "history",
    definitionId,
    suiteId,
    revisionId,
  );
  const history = useInfiniteQuery({
    enabled: !view.revoked,
    queryKey: historyKey,
    queryFn: ({ pageParam }) =>
      api.listAgentBatches({
        definitionId,
        ...(suiteId ? { suiteId } : {}),
        ...(revisionId ? { revisionId } : {}),
        ...(pageParam ? { cursor: pageParam } : {}),
      }),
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

  const relatedSuitesKey = evaluationRedesignKey(view.session, "agent-suites", definitionId);
  const relatedSuites = useQuery({
    enabled: !view.revoked,
    queryKey: relatedSuitesKey,
    queryFn: () => api.listSuites({ definitionId, includeArchived: true, limit: 100 }),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });

  const invalidateAll = () => {
    void queryClient.invalidateQueries({
      queryKey: evaluationRedesignKey(view.session, "history", definitionId),
    });
    void queryClient.invalidateQueries({
      queryKey: evaluationRedesignKey(view.session, "latest-per-suite", definitionId),
    });
    void queryClient.invalidateQueries({ queryKey: relatedSuitesKey });
  };

  const cancel = useMutation({
    mutationKey: evaluationRedesignKey(view.session, "cancel-batch"),
    mutationFn: (batch: HistoryBatch) => api.cancelBatch(batch.suiteId, batch.batchId),
    onSettled: invalidateAll,
  });

  const quickLaunch = useMutation({
    mutationKey: evaluationRedesignKey(view.session, "quick-launch"),
    mutationFn: async ({
      suiteId: targetSuiteId,
      targetRevisionId,
    }: {
      readonly suiteId: string;
      readonly targetRevisionId: string;
    }) => {
      const detail = await api.getSuite(targetSuiteId);
      return api.launchBatches(targetSuiteId, {
        expectedContentVersion: detail.contentVersion,
        targets: [{ definitionId, revisionId: targetRevisionId }],
        maxConcurrency: 4,
      });
    },
    onSuccess: invalidateAll,
  });

  useRevokeOnDenied(
    view.revoke,
    onlineLatest.error,
    draftLatest.error,
    history.error,
    relatedSuites.error,
    cancel.error,
    quickLaunch.error,
  );

  const onlineBySuite = useMemo(
    () => indexLatestBySuite(onlineLatest.data?.items, onlineRevision?.id),
    [onlineLatest.data?.items, onlineRevision?.id],
  );
  const draftBySuite = useMemo(
    () => indexLatestBySuite(draftLatest.data?.items, draftRevision?.id),
    [draftLatest.data?.items, draftRevision?.id],
  );

  const historyItems = useMemo(
    () => history.data?.pages.flatMap((page) => page.items) ?? [],
    [history.data?.pages],
  );

  const suitesById = useMemo(() => {
    const map = new Map<string, EvaluationSuiteSummary>();
    for (const suite of relatedSuites.data?.items ?? []) {
      if (suite.usedDefinitionIds.includes(definitionId)) {
        map.set(suite.suiteId, suite);
      }
    }
    return map;
  }, [definitionId, relatedSuites.data?.items]);

  const comparisonRows = useMemo<readonly ComparisonRow[]>(() => {
    const suiteIds = new Set<string>();
    for (const id of draftBySuite.keys()) suiteIds.add(id);
    for (const id of onlineBySuite.keys()) suiteIds.add(id);
    for (const id of suitesById.keys()) suiteIds.add(id);
    if (!suiteId && !revisionId) {
      for (const item of historyItems) suiteIds.add(item.suiteId);
    }

    const rows: ComparisonRow[] = [];
    for (const id of suiteIds) {
      const online = onlineBySuite.get(id);
      const draft = draftBySuite.get(id);
      const summary = suitesById.get(id);
      const fallbackHistory = historyItems.find((item) => item.suiteId === id);
      const suiteName =
        summary?.name ?? draft?.suiteName ?? online?.suiteName ?? fallbackHistory?.suiteName ?? id;
      const caseCount =
        summary?.caseCount ??
        draft?.totalCases ??
        online?.totalCases ??
        fallbackHistory?.totalCases ??
        0;
      const active =
        (draft !== undefined && isBatchActive(draft.status)) ||
        (online !== undefined && isBatchActive(online.status));
      const latestTime = [draft?.createdAt, online?.createdAt, fallbackHistory?.createdAt]
        .filter((value): value is string => value !== undefined)
        .sort()
        .at(-1);
      rows.push({
        suiteId: id,
        suiteName,
        caseCount,
        archived: summary?.status === "archived",
        online,
        draft,
        active,
        sortKey: latestTime ?? summary?.updatedAt ?? "",
      });
    }
    rows.sort((left, right) => {
      if (left.active !== right.active) return left.active ? -1 : 1;
      const byTime = right.sortKey.localeCompare(left.sortKey);
      if (byTime !== 0) return byTime;
      return left.suiteName.localeCompare(right.suiteName);
    });
    return rows;
  }, [draftBySuite, historyItems, onlineBySuite, revisionId, suiteId, suitesById]);

  const suiteFilterOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const row of comparisonRows) map.set(row.suiteId, row.suiteName);
    for (const item of historyItems) map.set(item.suiteId, item.suiteName);
    for (const suite of relatedSuites.data?.items ?? []) {
      if (suite.usedDefinitionIds.includes(definitionId) || suite.suiteId === suiteId) {
        map.set(suite.suiteId, suite.name);
      }
    }
    return [
      { value: "", label: t("evrAllSuites") },
      ...[...map.entries()].map(([value, label]) => ({ value, label })),
    ];
  }, [comparisonRows, definitionId, historyItems, relatedSuites.data?.items, suiteId, t]);

  const versionFilterOptions = useMemo(
    () => [
      { value: "", label: t("evrAllVersions") },
      ...sortedRevisions.map((revision) => {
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
    ],
    [onlineRevisionId, sortedRevisions, t],
  );

  if (view.revoked) return <RevokedNotice />;

  const initialPending =
    history.isPending ||
    (onlineRevision !== undefined && onlineLatest.isPending) ||
    (draftRevision !== undefined && draftLatest.isPending);

  const readError = onlineLatest.error ?? draftLatest.error ?? history.error ?? relatedSuites.error;
  const actionError = [cancel.error, quickLaunch.error].find(
    (err) => err !== null && err !== undefined && !isWriteDiscarded(err),
  );
  const displayFailure = readError ?? actionError;

  const hasBoth = onlineRevision !== undefined && draftRevision !== undefined;
  const onlyOnline = onlineRevision !== undefined && draftRevision === undefined;
  const onlyDraft = onlineRevision === undefined && draftRevision !== undefined;
  const quickLaunchRevision = draftRevision ?? onlineRevision;

  const isCompletelyEmpty =
    !initialPending &&
    !readError &&
    !suiteId &&
    !revisionId &&
    comparisonRows.length === 0 &&
    historyItems.length === 0;

  const isHistoryOpen = historyOpen;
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

  if (initialPending) {
    return (
      <div className="ev-page">
        <Spin aria-label={t("loading")} />
      </div>
    );
  }

  if (isCompletelyEmpty) {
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

  const headTitle = hasBoth
    ? t("evrLiveVsDraft")
    : onlyOnline
      ? t("evrLiveResults")
      : t("evrDraftResults");
  const headHint = onlyOnline ? t("evrNoDraftHint") : onlyDraft ? t("evrNoLiveHint") : undefined;

  return (
    <div className="ev-page">
      {displayFailure && (
        <Alert
          type="error"
          showIcon
          title={displayError(displayFailure, t)}
          action={
            readError ? (
              <Button
                onClick={() => {
                  void history.refetch();
                  void onlineLatest.refetch();
                  void draftLatest.refetch();
                  void relatedSuites.refetch();
                }}
              >
                {t("retry")}
              </Button>
            ) : undefined
          }
        />
      )}

      {(hasBoth || onlyOnline || onlyDraft) && comparisonRows.length > 0 && (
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
                {hasBoth ? (
                  <>
                    <th className="ev-col-online">
                      {t("evrColLiveVer", t("versionN", onlineRevision.revision))}
                    </th>
                    <th className="ev-col-draft">
                      {t("evrColDraftVer", t("versionN", draftRevision.revision))}
                    </th>
                    <th className="ev-col-verdict">{t("evrChange")}</th>
                  </>
                ) : onlyOnline ? (
                  <th className="ev-col-single">
                    {t("evrColLiveVer", t("versionN", onlineRevision.revision))}
                  </th>
                ) : draftRevision ? (
                  <th className="ev-col-single">
                    {t("evrColDraftVer", t("versionN", draftRevision.revision))}
                  </th>
                ) : null}
                <th className="ev-col-action">{t("evrColAction")}</th>
              </tr>
            </thead>
            <tbody>
              {comparisonRows.map((row) => {
                const targetBatch = hasBoth ? row.draft : onlyOnline ? row.online : row.draft;
                const isActiveTarget =
                  targetBatch !== undefined && isBatchActive(targetBatch.status);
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
                    {hasBoth ? (
                      <>
                        <td>
                          <ResultCell
                            batch={row.online}
                            suiteName={row.suiteName}
                            onOpen={onOpen}
                          />
                        </td>
                        <td>
                          <ResultCell batch={row.draft} suiteName={row.suiteName} onOpen={onOpen} />
                        </td>
                        <td>
                          <VerdictTag verdict={computeComparisonVerdict(row.online, row.draft)} />
                        </td>
                      </>
                    ) : (
                      <td>
                        <ResultCell
                          batch={onlyOnline ? row.online : row.draft}
                          suiteName={row.suiteName}
                          onOpen={onOpen}
                        />
                      </td>
                    )}
                    <td className="ev-col-action">
                      {isActiveTarget ? (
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
                      ) : quickLaunchRevision && !row.archived ? (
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

      <section className="ev-card ev-history-card" aria-label={t("evrHistoryTitle")}>
        <div className={`ev-history-head${isHistoryOpen ? " is-open" : ""}`}>
          <button
            type="button"
            className="ev-history-toggle"
            aria-expanded={isHistoryOpen}
            onClick={() => {
              const next = !isHistoryOpen;
              setHistoryOpen(next);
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
                      setHistoryOpen(true);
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
                      setHistoryOpen(true);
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
                    const sampleIndex = batch.samples?.findIndex(
                      (item) => item.batchId === batch.batchId,
                    );
                    const rowClasses = [
                      "ev-history-row",
                      checked ? "is-selected" : "",
                      highlighted ? "is-highlighted" : "",
                    ]
                      .filter(Boolean)
                      .join(" ");
                    return (
                      <tr
                        key={batch.batchId}
                        className={rowClasses}
                        onClick={() => {
                          if (compareMode) togglePick(batch);
                          else onOpen(batch);
                        }}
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
                          <HistoryResultCell batch={batch} t={t} />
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
                      {t("evrShowAllHistory", historyCountLabel)}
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

function MiniBar({
  passed,
  failed = 0,
  unknown = 0,
  total,
}: {
  readonly passed: number;
  readonly failed?: number;
  readonly unknown?: number;
  readonly total: number;
}) {
  const pct = (value: number) => `${total > 0 ? Math.min(100, (value / total) * 100) : 0}%`;
  return (
    <span className="ev-mini-bar" aria-hidden="true">
      {passed > 0 && <span className="seg-pass" style={{ width: pct(passed) }} />}
      {unknown > 0 && <span className="seg-warn" style={{ width: pct(unknown) }} />}
      {failed > 0 && <span className="seg-fail" style={{ width: pct(failed) }} />}
    </span>
  );
}

function ResultCell({
  batch,
  suiteName,
  onOpen,
}: {
  readonly batch: HistoryBatch | undefined;
  readonly suiteName: string;
  readonly onOpen: (batch: HistoryBatch) => void;
}) {
  const { t } = useAdminCopy();
  if (!batch) {
    return <span className="ev-result-main is-muted">{t("evrNotTested")}</span>;
  }
  const done = batch.passedCases + batch.failedCases + batch.unknownCases;
  const timeLabel = formatRelativeAgentTime(batch.createdAt, t);

  if (batch.status === "running") {
    return (
      <button
        type="button"
        className="ev-result-btn"
        aria-label={t("evrOpenRun", suiteName)}
        onClick={() => onOpen(batch)}
      >
        <span className="ev-result-main">
          <span className="ev-running-dot" aria-hidden="true" />
          {t("evrRunningRatio", done, batch.totalCases)}
        </span>
        <span className="ev-result-sub">
          <MiniBar passed={done} total={batch.totalCases} />
          <time dateTime={batch.createdAt}>{timeLabel}</time>
        </span>
      </button>
    );
  }

  if (batch.status === "queued") {
    return (
      <button
        type="button"
        className="ev-result-btn"
        aria-label={t("evrOpenRun", suiteName)}
        onClick={() => onOpen(batch)}
      >
        <span className="ev-result-main is-muted">{batchStatusLabels(t).queued}</span>
        <span className="ev-result-sub">
          <time dateTime={batch.createdAt}>{timeLabel}</time>
        </span>
      </button>
    );
  }

  if (batch.status === "cancelled") {
    return (
      <button
        type="button"
        className="ev-result-btn"
        aria-label={t("evrOpenRun", suiteName)}
        onClick={() => onOpen(batch)}
      >
        <span className="ev-result-main is-muted">
          {t("evrCancelledRatio", done, batch.totalCases)}
        </span>
        <span className="ev-result-sub">
          <time dateTime={batch.createdAt}>{timeLabel}</time>
        </span>
      </button>
    );
  }

  if (batch.status === "failed") {
    return (
      <button
        type="button"
        className="ev-result-btn"
        aria-label={t("evrOpenRun", suiteName)}
        onClick={() => onOpen(batch)}
      >
        <span className="ev-result-main is-alert">{batchStatusLabels(t).failed}</span>
        <span className="ev-result-sub">
          <time dateTime={batch.createdAt}>{timeLabel}</time>
        </span>
      </button>
    );
  }

  if (batch.unknownCases > 0) {
    return (
      <button
        type="button"
        className="ev-result-btn"
        aria-label={t("evrOpenRun", suiteName)}
        onClick={() => onOpen(batch)}
      >
        <span className="ev-result-main">
          <span>{t("evrPassedRatio", batch.passedCases, batch.totalCases)}</span>
          <span className="ev-result-warn">· {t("evrUnknownCount", batch.unknownCases)}</span>
        </span>
        <span className="ev-result-sub">
          <MiniBar
            passed={batch.passedCases}
            failed={batch.failedCases}
            unknown={batch.unknownCases}
            total={batch.totalCases}
          />
          <time dateTime={batch.createdAt}>{timeLabel}</time>
        </span>
      </button>
    );
  }

  return (
    <button
      type="button"
      className="ev-result-btn"
      aria-label={t("evrOpenRun", suiteName)}
      onClick={() => onOpen(batch)}
    >
      <span className="ev-result-main">
        {t("evrPassedRatio", batch.passedCases, batch.totalCases)}
      </span>
      <span className="ev-result-sub">
        <MiniBar passed={batch.passedCases} failed={batch.failedCases} total={batch.totalCases} />
        <time dateTime={batch.createdAt}>{timeLabel}</time>
      </span>
    </button>
  );
}

function HistoryResultCell({
  batch,
  t,
}: {
  readonly batch: HistoryBatch;
  readonly t: AdminTranslate;
}) {
  const done = batch.passedCases + batch.failedCases + batch.unknownCases;
  if (batch.status === "running") {
    return (
      <span className="ev-history-result">
        <span className="ev-history-result-text">
          <span className="ev-running-dot" aria-hidden="true" />
          {t("evrRunningRatio", done, batch.totalCases)}
        </span>
        <MiniBar passed={done} total={batch.totalCases} />
      </span>
    );
  }
  if (batch.status === "queued") {
    return <span className="ev-history-result-text is-muted">{batchStatusLabels(t).queued}</span>;
  }
  if (batch.status === "cancelled") {
    return (
      <span className="ev-history-result-text is-muted">
        {t("evrCancelledRatio", done, batch.totalCases)}
      </span>
    );
  }
  if (batch.status === "failed") {
    return <span className="ev-history-result-text is-alert">{batchStatusLabels(t).failed}</span>;
  }
  if (batch.unknownCases > 0) {
    return (
      <span className="ev-history-result">
        <span className="ev-history-result-text">
          {t("evrPassedRatio", batch.passedCases, batch.totalCases)}
        </span>
        <span className="ev-result-warn">{t("evrUnknownCount", batch.unknownCases)}</span>
      </span>
    );
  }
  return (
    <span className="ev-history-result">
      <span className="ev-history-result-text">
        {t("evrPassedRatio", batch.passedCases, batch.totalCases)}
      </span>
      <MiniBar passed={batch.passedCases} failed={batch.failedCases} total={batch.totalCases} />
    </span>
  );
}

function VerdictTag({ verdict }: { readonly verdict: ComparisonVerdict }) {
  const { t } = useAdminCopy();
  switch (verdict) {
    case "better":
      return <span className="ev-verdict is-better">{t("evrBetter")}</span>;
    case "worse":
      return <span className="ev-verdict is-worse">{t("evrWorse")}</span>;
    case "same":
      return <span className="ev-verdict is-same">{t("evrSame")}</span>;
    case "incomparable":
      return <span className="ev-verdict is-warn">{t("evrIncomparable")}</span>;
    case "incomplete":
      return <span className="ev-verdict is-muted">{t("evrIncomplete")}</span>;
    case "running":
      return <span className="ev-verdict is-muted">{t("evrEvaluating")}</span>;
    case "queued":
      return <span className="ev-verdict is-muted">{batchStatusLabels(t).queued}</span>;
    case "none":
      return <span className="ev-muted">—</span>;
  }
}
