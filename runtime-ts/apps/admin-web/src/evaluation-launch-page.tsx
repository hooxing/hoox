import { CheckOutlined } from "@ant-design/icons";
import { type EvaluationRedesignResponse, evaluationMaxRepeats } from "@hoox/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, InputNumber, Select, Space, Spin, Typography } from "antd";
import { useEffect, useId, useMemo, useState } from "react";
import { displayError } from "./admin-error-message.js";
import type { RevisionSummaryItem } from "./agent-harness.js";
import { AgentAvatar, RevisionSelect, VersionBadge, versionKindFor } from "./agent-ui.js";
import { isWriteDiscarded } from "./api.js";
import type { AdminControlApiContract } from "./control-api.js";
import type {
  EvaluationRedesignAgentApiContract,
  EvaluationRedesignApiContract,
} from "./evaluation-redesign-api.js";
import {
  canEditReviewerForError,
  canLaunchEvaluationSuite,
  evaluationRedesignKey,
  evaluationRedesignReauthorize,
  formatCoverageBadge,
  formatLatencyMs,
  formatUsageCosts,
  formatUsageTokens,
  isContentVersionConflict,
  preflightErrorTitle,
  readConfirmedEvaluationSuite,
  requireLaunchableEvaluationSuite,
  useEvaluationOperationGuard,
  useEvaluationSessionIdentity,
} from "./evaluation-redesign-session.js";
import {
  buildRevisionLabelMap,
  lookupRevisionLabel,
  RevisionLabel,
  type RevisionLabelEntry,
} from "./evaluation-revision-labels.js";
import { useAdminCopy } from "./i18n/copy.js";
import { providerDisplayNames } from "./model-config-helpers.js";
import { WorkspacePageHead } from "./workspace-page-head.js";

const MAX_LAUNCH_TARGETS = 6;

function pickPreferredRevision<
  T extends { readonly id: string; readonly status: "draft" | "published" },
>(
  revisions: readonly T[],
  onlineRevisionId: string | undefined,
  excludeIds?: ReadonlySet<string>,
): T | undefined {
  const available = excludeIds ? revisions.filter((item) => !excludeIds.has(item.id)) : revisions;
  return (
    available.find((item) => item.status === "draft") ??
    (onlineRevisionId ? available.find((item) => item.id === onlineRevisionId) : undefined) ??
    available.find((item) => item.status === "published") ??
    available[0]
  );
}

function launched(result: EvaluationRedesignResponse<"launchBatches">["data"]) {
  return [
    result.batches.map((batch) => batch.batchId),
    [...new Set(result.batches.map((batch) => batch.target.definitionId))],
  ] as const;
}

interface SelectedTarget {
  readonly definitionId: string;
  readonly definitionName: string;
  readonly revisionId: string;
  readonly revisionInfo?: RevisionLabelEntry | undefined;
  readonly revisionStatus: "draft" | "published";
}

export interface EvaluationLaunchPageProps {
  readonly api: EvaluationRedesignApiContract;
  readonly agents: EvaluationRedesignAgentApiContract;
  readonly initialSuiteId?: string;
  readonly initialTarget?: { readonly definitionId: string; readonly revisionId?: string };
  readonly contentAccess?: boolean;
  readonly modelProviderApi?:
    | Partial<Pick<AdminControlApiContract, "listModelProviders">>
    | undefined;
  readonly onBack: () => void;
  readonly onLaunched: (
    suiteId: string,
    batchIds: readonly string[],
    definitionIds: readonly string[],
  ) => void;
  readonly onOpenSuite?: ((suiteId: string) => void) | undefined;
}

export function EvaluationLaunchPage(props: EvaluationLaunchPageProps) {
  const identity = useEvaluationSessionIdentity(props.api, props.contentAccess);
  const { definitionId, revisionId } = props.initialTarget ?? {};
  return (
    <SessionLaunchPage
      key={JSON.stringify([identity.session, props.initialSuiteId, definitionId, revisionId])}
      {...props}
      sessionToken={identity.sessionToken}
    />
  );
}

function SessionLaunchPage(
  props: EvaluationLaunchPageProps & {
    readonly sessionToken: string | undefined;
  },
) {
  const { t } = useAdminCopy();
  const [session] = useState(() => crypto.randomUUID());
  const guard = useEvaluationOperationGuard(session, props.sessionToken);
  if (guard.revoked || props.contentAccess === false) {
    return (
      <div className="admin-page agent-page-wide workspace-page eval-redesign-page">
        <WorkspacePageHead
          title={t("evrLaunch")}
          parent={{ label: t("evaluationSuites"), onBack: props.onBack }}
        />
        <Alert type="error" showIcon title={t("sessionExpiredSignInRefresh2")} />
      </div>
    );
  }
  return (
    <EvaluationLaunchForm
      {...props}
      session={session}
      guard={guard}
      onBack={() => {
        guard.retire();
        props.onBack();
      }}
    />
  );
}

function EvaluationLaunchForm({
  api,
  agents,
  initialSuiteId,
  initialTarget,
  modelProviderApi,
  session,
  onBack,
  onLaunched,
  onOpenSuite,
  guard,
}: EvaluationLaunchPageProps & {
  readonly session: string;
  readonly guard: ReturnType<typeof useEvaluationOperationGuard>;
}) {
  const { t } = useAdminCopy();
  const queryClient = useQueryClient();
  const [suiteId, setSuiteId] = useState<string>(initialSuiteId ?? "");
  const [pickerDefinitionId, setPickerDefinitionId] = useState<string>(
    initialTarget?.definitionId ?? "",
  );
  const [pickerRevisionId, setPickerRevisionId] = useState<string>(initialTarget?.revisionId ?? "");
  const [autoSelectAgentId, setAutoSelectAgentId] = useState<string>("");
  const [addingCompare, setAddingCompare] = useState<boolean>(false);
  const [targets, setTargets] = useState<readonly SelectedTarget[]>([]);
  const [maxConcurrency, setMaxConcurrency] = useState<number>(4);
  const [repeats, setRepeats] = useState(1);
  const repeatsFieldId = useId();
  const [launchedResult, setLaunchedResult] = useState<{
    suiteId: string;
    result: EvaluationRedesignResponse<"launchBatches">["data"];
  }>();
  const [conflictVersion, setConflictVersion] = useState<number>();

  const providerNamesQuery = useQuery({
    queryKey: evaluationRedesignKey(session, "launch-provider-names"),
    queryFn: async () =>
      providerDisplayNames((await modelProviderApi?.listModelProviders?.()) ?? []),
    enabled: modelProviderApi?.listModelProviders !== undefined,
    staleTime: 30_000,
    gcTime: 0,
    retry: false,
  });

  const suitesQuery = useQuery({
    queryKey: evaluationRedesignKey(session, "launch-suites"),
    queryFn: () => guard.run(() => api.listSuites({ limit: 100 })),
    staleTime: 0,
    gcTime: 0,
  });

  const suiteKey = evaluationRedesignKey(session, "launch-suite-detail", suiteId);
  const suiteDetailQuery = useQuery({
    ...evaluationRedesignReauthorize,
    queryKey: suiteKey,
    queryFn: () => guard.readContent(() => api.getSuite(suiteId)),
    enabled: suiteId !== "",
  });

  const definitionsQuery = useQuery({
    queryKey: evaluationRedesignKey(session, "launch-agents"),
    queryFn: () => guard.run(() => agents.listAgentDefinitions()),
    staleTime: 30_000,
  });

  const revisionsQuery = useQuery({
    queryKey: evaluationRedesignKey(session, "launch-revisions", pickerDefinitionId),
    queryFn: () => guard.run(() => agents.listAgentRevisions(pickerDefinitionId)),
    enabled: pickerDefinitionId !== "",
    staleTime: 0,
    gcTime: 0,
  });

  const ownDefinitionId = initialTarget?.definitionId ?? "";
  const ownRevisionsQuery = useQuery({
    queryKey: evaluationRedesignKey(session, "launch-revisions", ownDefinitionId),
    queryFn: () => guard.run(() => agents.listAgentRevisions(ownDefinitionId)),
    enabled: ownDefinitionId !== "",
    staleTime: 0,
    gcTime: 0,
  });

  const activeSuites = useMemo(
    () => (suitesQuery.data?.items ?? []).filter((item) => item.status === "active"),
    [suitesQuery.data],
  );

  // 按最近一次评测从新到旧，每套题一条。
  const recentBatchesQuery = useQuery({
    queryKey: evaluationRedesignKey(session, "launch-recent-batches", ownDefinitionId),
    queryFn: () =>
      guard.run(() =>
        api.listAgentBatches({ definitionId: ownDefinitionId, latestPerSuite: true, limit: 100 }),
      ),
    enabled: ownDefinitionId !== "" && !initialSuiteId,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });

  // 未指定评测集时的默认项。从某个 Agent 进来只预选它最近测过的那套，没测过或读不到就留给用户选，
  // 免得直接开始时跑了不相干的题。
  useEffect(() => {
    if (suiteId !== "") return;
    const preferred =
      ownDefinitionId === ""
        ? activeSuites[0]?.suiteId
        : recentBatchesQuery.data?.items.find((batch) =>
            activeSuites.some((item) => item.suiteId === batch.suiteId),
          )?.suiteId;
    if (preferred) setSuiteId(preferred);
  }, [suiteId, ownDefinitionId, activeSuites, recentBatchesQuery.data]);

  const pickerRevisionMap = useMemo(
    () => buildRevisionLabelMap(revisionsQuery.data?.items ?? []),
    [revisionsQuery.data],
  );

  const testableRevisions = useMemo(
    () =>
      (revisionsQuery.data?.items ?? []).filter(
        (item): item is typeof item & { readonly status: "draft" | "published" } =>
          item.status === "draft" || item.status === "published",
      ),
    [revisionsQuery.data],
  );

  // 如果带有 initialTarget，加载完成后自动预填进目标列表（缺省 revisionId 时优先草稿，其次线上版）。
  useEffect(() => {
    if (!initialTarget?.definitionId) return;
    if (targets.length > 0 || !definitionsQuery.data || !revisionsQuery.data) return;
    if (revisionsQuery.data.definition.id !== initialTarget.definitionId) return;
    const matchedAgent = definitionsQuery.data.items.find(
      (item) => item.definition.id === initialTarget.definitionId,
    );
    const matchedRevision =
      (initialTarget.revisionId
        ? testableRevisions.find((item) => item.id === initialTarget.revisionId)
        : undefined) ??
      pickPreferredRevision(testableRevisions, revisionsQuery.data.definition.currentRevisionId);
    if (!matchedRevision) return;
    setTargets([
      {
        definitionId: initialTarget.definitionId,
        definitionName: matchedAgent?.revision?.displayName ?? initialTarget.definitionId,
        revisionId: matchedRevision.id,
        revisionInfo: lookupRevisionLabel(
          pickerRevisionMap,
          initialTarget.definitionId,
          matchedRevision.id,
        ),
        revisionStatus: matchedRevision.status,
      },
    ]);
    setPickerDefinitionId("");
    setPickerRevisionId("");
  }, [
    initialTarget,
    targets.length,
    definitionsQuery.data,
    revisionsQuery.data,
    pickerRevisionMap,
    testableRevisions,
  ]);

  // 独立发起页选完 Agent 后直接选中首选版本（有草稿选草稿，否则选线上），不用再多点两步。
  useEffect(() => {
    if (!autoSelectAgentId || autoSelectAgentId !== pickerDefinitionId) return;
    if (!definitionsQuery.data || !revisionsQuery.data) return;
    if (revisionsQuery.data.definition.id !== pickerDefinitionId) return;
    const preferred = pickPreferredRevision(
      testableRevisions,
      revisionsQuery.data.definition.currentRevisionId,
    );
    setAutoSelectAgentId("");
    if (!preferred) return;
    const matchedAgent = definitionsQuery.data.items.find(
      (item) => item.definition.id === pickerDefinitionId,
    );
    setTargets([
      {
        definitionId: pickerDefinitionId,
        definitionName: matchedAgent?.revision?.displayName ?? pickerDefinitionId,
        revisionId: preferred.id,
        revisionInfo: lookupRevisionLabel(pickerRevisionMap, pickerDefinitionId, preferred.id),
        revisionStatus: preferred.status,
      },
    ]);
    setPickerDefinitionId("");
    setPickerRevisionId("");
    setAddingCompare(false);
  }, [
    autoSelectAgentId,
    pickerDefinitionId,
    definitionsQuery.data,
    revisionsQuery.data,
    pickerRevisionMap,
    testableRevisions,
  ]);

  // 追加对比版本时，选完 Agent 自动预选尚未加入的首选版本。
  useEffect(() => {
    if (!addingCompare || !pickerDefinitionId || pickerRevisionId) return;
    if (!revisionsQuery.data || revisionsQuery.data.definition.id !== pickerDefinitionId) return;
    const excluded = new Set(
      targets
        .filter((item) => item.definitionId === pickerDefinitionId)
        .map((item) => item.revisionId),
    );
    const preferred = pickPreferredRevision(
      testableRevisions,
      revisionsQuery.data.definition.currentRevisionId,
      excluded,
    );
    if (preferred) setPickerRevisionId(preferred.id);
  }, [
    addingCompare,
    pickerDefinitionId,
    pickerRevisionId,
    revisionsQuery.data,
    targets,
    testableRevisions,
  ]);

  const suiteDetail =
    suiteDetailQuery.isSuccess && suiteDetailQuery.isFetchedAfterMount
      ? suiteDetailQuery.data
      : undefined;

  const targetPayload = useMemo(
    () =>
      targets.map((item) => ({
        definitionId: item.definitionId,
        revisionId: item.revisionId,
      })),
    [targets],
  );

  const previewQuery = useQuery({
    queryKey: evaluationRedesignKey(
      session,
      "batch-preview",
      suiteId,
      suiteDetail?.contentVersion ?? 0,
      maxConcurrency,
      repeats,
      targetPayload.map((item) => `${item.definitionId}:${item.revisionId}`).join(","),
    ),
    queryFn: () =>
      guard.run(() =>
        api.previewBatch(suiteId, {
          expectedContentVersion: suiteDetail?.contentVersion ?? 1,
          targets: targetPayload,
          maxConcurrency,
          ...(repeats > 1 ? { repeats } : {}),
        }),
      ),
    enabled: canLaunchEvaluationSuite(suiteDetail) && targetPayload.length > 0,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });

  const currentSuite = (id: string) =>
    readConfirmedEvaluationSuite(
      queryClient,
      evaluationRedesignKey(session, "launch-suite-detail", id),
    );

  const launchMutation = useMutation({
    gcTime: 0,
    networkMode: "always",
    mutationKey: evaluationRedesignKey(session, "launch-batches", suiteId),
    mutationFn: () =>
      guard.run(
        () => {
          const suite = requireLaunchableEvaluationSuite(suiteDetail && currentSuite(suiteId), t);
          if (targetPayload.length === 0) throw new Error(t("addAtLeastOneTarget"));
          return api.launchBatches(suiteId, {
            expectedContentVersion: suite.contentVersion,
            targets: targetPayload,
            maxConcurrency,
            ...(repeats > 1 ? { repeats } : {}),
          });
        },
        (result) => {
          if (!canLaunchEvaluationSuite(currentSuite(suiteId))) return;
          setConflictVersion(undefined);
          setLaunchedResult({ suiteId, result });
          onLaunched(suiteId, ...launched(result));
        },
      ),
    onError: (caught) => {
      if (guard.isCurrent() && isContentVersionConflict(caught)) {
        setConflictVersion(caught.details.currentContentVersion);
      }
    },
  });

  function addTarget() {
    if (!pickerDefinitionId || !pickerRevisionId) return;
    if (targets.length >= MAX_LAUNCH_TARGETS) return;
    if (
      targets.some(
        (item) => item.definitionId === pickerDefinitionId && item.revisionId === pickerRevisionId,
      )
    ) {
      return;
    }
    const agent = definitionsQuery.data?.items.find(
      (item) => item.definition.id === pickerDefinitionId,
    );
    const rev = testableRevisions.find((item) => item.id === pickerRevisionId);
    if (!rev) return;
    setTargets((prev) => [
      ...prev,
      {
        definitionId: pickerDefinitionId,
        definitionName: agent?.revision?.displayName ?? pickerDefinitionId,
        revisionId: rev.id,
        revisionInfo: lookupRevisionLabel(pickerRevisionMap, pickerDefinitionId, rev.id),
        revisionStatus: rev.status,
      },
    ]);
    setPickerDefinitionId("");
    setPickerRevisionId("");
    setAddingCompare(false);
  }

  // 从某个 Agent 进来时，版本单选只替换本 Agent 的首个目标，另外加入的目标保留。
  function pickOwnRevision(rev: (typeof ownRevisions)[number]) {
    setTargets((prev) => {
      const index = prev.findIndex((item) => item.definitionId === ownDefinitionId);
      const next: SelectedTarget = {
        definitionId: ownDefinitionId,
        definitionName: ownName,
        revisionId: rev.id,
        revisionInfo: lookupRevisionLabel(ownRevisionMap, ownDefinitionId, rev.id),
        revisionStatus: rev.status,
      };
      const rest = prev.filter(
        (item, at) =>
          at !== index && !(item.definitionId === ownDefinitionId && item.revisionId === rev.id),
      );
      return index < 0 ? [next, ...rest].slice(0, MAX_LAUNCH_TARGETS) : [next, ...rest];
    });
  }
  const ownRevisionMap = buildRevisionLabelMap(ownRevisionsQuery.data?.items ?? []);
  const ownRevisions = (ownRevisionsQuery.data?.items ?? []).filter(
    (item): item is typeof item & { readonly status: "draft" | "published" } =>
      item.status === "draft" || item.status === "published",
  );
  const ownName =
    definitionsQuery.data?.items.find((item) => item.definition.id === ownDefinitionId)?.revision
      ?.displayName ?? t("agentNameUnavailable");
  const ownTarget = targets.find((item) => item.definitionId === ownDefinitionId);

  const preview = canLaunchEvaluationSuite(suiteDetail) ? previewQuery.data : undefined;
  const missingByTarget = useMemo(() => {
    const map = new Map<
      string,
      { readonly toolName: string; readonly affectedCaseCount: number }[]
    >();
    for (const item of preview?.missingTools ?? []) {
      const key = `${item.target.definitionId}:${item.target.revisionId}`;
      const list = map.get(key) ?? [];
      list.push({ toolName: item.toolName, affectedCaseCount: item.affectedCaseCount });
      map.set(key, list);
    }
    return map;
  }, [preview]);

  // 多轮评测的 totalRuns 是回复上限，这里要的是题目运行次数。
  const plannedRuns =
    preview &&
    (preview.maxSimulatedReplies === undefined
      ? preview.totalRuns
      : preview.totalCases * targets.length * repeats);

  const selectableAgents = useMemo(
    () =>
      (definitionsQuery.data?.items ?? [])
        .filter(
          ({ definition }) => definition.status !== "disabled" && definition.status !== "revoked",
        )
        .map(({ definition, revision }) => ({
          value: definition.id,
          label: revision?.displayName ?? t("agentNameUnavailable"),
        })),
    [definitionsQuery.data, t],
  );

  const targetPicker = (
    <div className="eval-target-picker">
      <Select
        aria-label={t("targetAgent")}
        placeholder={t("selectAgent")}
        showSearch={{ optionFilterProp: "label" }}
        virtual={false}
        value={pickerDefinitionId || undefined}
        options={selectableAgents}
        onChange={(value) => {
          setPickerDefinitionId(value ?? "");
          setPickerRevisionId("");
        }}
      />
      <RevisionSelect
        ariaLabel={t("targetVersion")}
        placeholder={
          pickerDefinitionId
            ? revisionsQuery.isLoading
              ? t("loadingVersions")
              : t("selectDraftOrPublished")
            : t("selectAgentFirst")
        }
        disabled={!pickerDefinitionId || revisionsQuery.isLoading}
        items={testableRevisions as readonly RevisionSummaryItem[]}
        definitionId={pickerDefinitionId}
        revisionMap={pickerRevisionMap}
        onlineRevisionId={revisionsQuery.data?.definition?.currentRevisionId}
        value={pickerRevisionId}
        onChange={setPickerRevisionId}
      />
      <div className="ev-launch-actions">
        <Button
          disabled={
            !pickerDefinitionId || !pickerRevisionId || targets.length >= MAX_LAUNCH_TARGETS
          }
          onClick={addTarget}
        >
          {t("addTarget")}
        </Button>
        <Button
          type="text"
          onClick={() => {
            setAddingCompare(false);
            setPickerDefinitionId("");
            setPickerRevisionId("");
          }}
        >
          {t("cancel")}
        </Button>
      </div>
    </div>
  );

  const addCompareButton =
    targets.length > 0 && targets.length < MAX_LAUNCH_TARGETS && !addingCompare ? (
      <div className="ev-launch-actions">
        <Button
          size="small"
          onClick={() => {
            setAddingCompare(true);
            setPickerDefinitionId("");
            setPickerRevisionId("");
          }}
        >
          + {t("evrAddCompareTarget")}
        </Button>
      </div>
    ) : null;

  const targetList = (items: readonly SelectedTarget[]) => (
    <Space orientation="vertical" style={{ width: "100%" }} size={8}>
      {items.map((target) => (
        <div key={`${target.definitionId}:${target.revisionId}`} className="eval-target-card">
          <div className="eval-target-card-top">
            <Space wrap size={6}>
              <strong>{target.definitionName}</strong>
              <RevisionLabel
                revisionId={target.revisionId}
                info={target.revisionInfo}
                fallbackStatus={target.revisionStatus}
              />
            </Space>
            <Button
              size="small"
              type="text"
              danger
              onClick={() => {
                setTargets((prev) =>
                  prev.filter(
                    (item) =>
                      !(
                        item.definitionId === target.definitionId &&
                        item.revisionId === target.revisionId
                      ),
                  ),
                );
                // 移除最后一个目标即回到首次选择，未确认的对比选择不能带过去。
                if (targets.length === 1) {
                  setAddingCompare(false);
                  setPickerDefinitionId("");
                  setPickerRevisionId("");
                  setAutoSelectAgentId("");
                }
              }}
            >
              {t("remove")}
            </Button>
          </div>
          {missingNote(target)}
        </div>
      ))}
    </Space>
  );

  function missingNote(target: SelectedTarget) {
    const missing = missingByTarget.get(`${target.definitionId}:${target.revisionId}`) ?? [];
    return (
      missing.length > 0 && (
        <div className="eval-missing-tools-note" role="note">
          {t("missingToolsWarning")}
          {missing
            .map((item) => t("missingToolAffects", item.toolName, item.affectedCaseCount))
            .join("、")}
          {t("missingToolsStartAllowed")}
        </div>
      )
    );
  }

  return (
    <div className="admin-page agent-page-wide workspace-page eval-redesign-page">
      <WorkspacePageHead
        title={t("evrLaunch")}
        parent={{
          label: initialSuiteId ? (suiteDetail?.name ?? t("suiteDetails")) : t("evaluationSuites"),
          onBack,
        }}
      />
      {launchedResult && (
        <Alert
          type="success"
          showIcon
          title={t("batchesStarted", launchedResult.result.batches.length)}
          description={
            launchedResult.result.missingTools.length > 0 ? t("someTargetsMissingTools") : undefined
          }
          action={
            <Button
              onClick={() => {
                if (
                  !guard.isCurrent() ||
                  !canLaunchEvaluationSuite(currentSuite(launchedResult.suiteId))
                )
                  return;
                onLaunched(launchedResult.suiteId, ...launched(launchedResult.result));
              }}
            >
              {t("evrViewRecords")}
            </Button>
          }
        />
      )}

      {conflictVersion !== undefined && (
        <Alert
          type="warning"
          showIcon
          title={t("suiteVersionUpdated", conflictVersion)}
          description={t("mustSyncLatestSnapshot")}
          action={
            <Button
              size="small"
              onClick={async () => {
                setConflictVersion(undefined);
                await suiteDetailQuery.refetch();
              }}
            >
              {t("refreshLatest")}
            </Button>
          }
        />
      )}

      <div className="eval-launch-grid">
        <div className="eval-redesign-panel ev-launch-steps">
          <section className="ev-launch-step" aria-label={t("evrLaunchVersion")}>
            <span className="ev-step-no" aria-hidden="true">
              1
            </span>
            <div className="ev-step-body">
              <strong>{t("evrLaunchVersion")}</strong>
              {ownDefinitionId ? (
                <>
                  <span className="ev-launch-agent">
                    <AgentAvatar name={ownName} size="sm" /> {ownName}
                  </span>
                  <div
                    className="ev-version-options"
                    role="radiogroup"
                    aria-label={t("targetVersion")}
                  >
                    {ownRevisions.map((rev) => (
                      <label key={rev.id} className="ev-version-option">
                        <input
                          type="radio"
                          name="ev-launch-version"
                          checked={ownTarget?.revisionId === rev.id}
                          onChange={() => pickOwnRevision(rev)}
                        />
                        <VersionBadge
                          revision={rev.revision}
                          kind={versionKindFor(
                            rev,
                            ownRevisionsQuery.data?.definition?.currentRevisionId,
                          )}
                        />
                      </label>
                    ))}
                  </div>
                  {ownTarget && missingNote(ownTarget)}
                  {targets.length > (ownTarget ? 1 : 0) &&
                    targetList(targets.filter((item) => item !== ownTarget))}
                  {addCompareButton}
                  {addingCompare && targetPicker}
                </>
              ) : (
                <>
                  {targets.length > 0 && (
                    <Typography.Text type="secondary">
                      {t("selectedOfMax", targets.length, MAX_LAUNCH_TARGETS)}
                    </Typography.Text>
                  )}
                  {targets.length === 0 ? (
                    <>
                      <Select
                        aria-label={t("targetAgent")}
                        placeholder={t("selectAgent")}
                        showSearch={{ optionFilterProp: "label" }}
                        virtual={false}
                        style={{ width: "100%" }}
                        value={pickerDefinitionId || undefined}
                        options={selectableAgents}
                        onChange={(value) => {
                          const nextId = value ?? "";
                          setPickerDefinitionId(nextId);
                          setPickerRevisionId("");
                          setAutoSelectAgentId(nextId);
                        }}
                      />
                      {pickerDefinitionId &&
                        revisionsQuery.isSuccess &&
                        revisionsQuery.data.definition.id === pickerDefinitionId &&
                        testableRevisions.length === 0 && (
                          <Typography.Text type="secondary">
                            {t("evrNoTestableRevisions")}
                          </Typography.Text>
                        )}
                    </>
                  ) : (
                    <>
                      {targetList(targets)}
                      {addCompareButton}
                      {addingCompare && targetPicker}
                    </>
                  )}
                </>
              )}
            </div>
          </section>

          <section className="ev-launch-step" aria-label={t("evrLaunchSuite")}>
            <span className="ev-step-no" aria-hidden="true">
              2
            </span>
            <div className="ev-step-body">
              <strong>{t("evrLaunchSuite")}</strong>
              {suitesQuery.isLoading ? (
                <Spin />
              ) : (
                <Select
                  aria-label={t("selectEvaluationSuite")}
                  placeholder={t("selectActiveSuite")}
                  style={{ width: "100%" }}
                  virtual={false}
                  value={suiteId || undefined}
                  options={activeSuites.map((item) => ({
                    value: item.suiteId,
                    label: t("evrSuiteOption", item.name, item.caseCount),
                  }))}
                  onChange={(value) => {
                    setSuiteId(value ?? "");
                    setLaunchedResult(undefined);
                    setConflictVersion(undefined);
                  }}
                />
              )}

              {suiteDetail &&
                ((suiteDetail.contentAccess && suiteDetail.reviewer) ||
                  !suiteDetail.permissions.canLaunch) && (
                  <div className="eval-suite-meta-box">
                    {suiteDetail.contentAccess && suiteDetail.reviewer && (
                      <span>
                        {t("judgeModelColon")}
                        <strong>
                          {[
                            providerNamesQuery.data?.get(suiteDetail.reviewer.model.providerKey),
                            suiteDetail.reviewer.model.modelId,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </strong>
                      </span>
                    )}
                    {!suiteDetail.permissions.canLaunch && (
                      <Alert type="warning" showIcon title={t("noPermissionRunSuiteAdmin")} />
                    )}
                  </div>
                )}
            </div>
          </section>

          <details className="ev-launch-advanced">
            <summary>{t("advancedExecution")}</summary>
            <div className="eval-launch-params">
              <div className="eval-field">
                <span>{t("maxBatchConcurrencyRange")}</span>
                <InputNumber
                  aria-label={t("maxBatchConcurrency")}
                  min={1}
                  max={32}
                  value={maxConcurrency}
                  onChange={(value) => setMaxConcurrency(value ?? 1)}
                />
              </div>
              <label className="eval-field" htmlFor={repeatsFieldId}>
                <span>{t("evaluationRepeats")}</span>
                <InputNumber
                  id={repeatsFieldId}
                  aria-label={t("evaluationRepeats")}
                  min={1}
                  max={evaluationMaxRepeats}
                  precision={0}
                  value={repeats}
                  onChange={(value) => setRepeats(value ?? 1)}
                />
              </label>
            </div>
          </details>
        </div>

        <aside
          className="eval-redesign-panel eval-launch-summary ev-launch-summary"
          aria-label={t("preflightAndEstimate")}
        >
          <span className="ev-muted">{t("evrWillRun")}</span>
          <p className="ev-big">
            <strong>{plannedRuns ?? "—"}</strong>
            <span>{t("evrTimesUnit")}</span>
          </p>

          {previewQuery.isFetching ? (
            <Spin aria-label={t("preflightingBatch")} />
          ) : previewQuery.isError ? (
            <Alert
              type={isContentVersionConflict(previewQuery.error) ? "warning" : "error"}
              showIcon
              title={preflightErrorTitle(previewQuery.error, suiteDetail, t)}
              action={
                isContentVersionConflict(previewQuery.error) ? (
                  <Button size="small" onClick={() => void suiteDetailQuery.refetch()}>
                    {t("refreshLatest")}
                  </Button>
                ) : canEditReviewerForError(previewQuery.error, suiteDetail) && onOpenSuite ? (
                  <Button size="small" onClick={() => onOpenSuite(suiteDetail.suiteId)}>
                    {t("goToReviewerSettings")}
                  </Button>
                ) : undefined
              }
            />
          ) : preview ? (
            <>
              <div className="ev-launch-pills">
                <span className="ev-pill">{t("evrCaseCount", preview.totalCases)}</span>
                <span className="ev-pill">
                  {t("evrAgentCount", new Set(targets.map((item) => item.definitionId)).size)}
                </span>
                {preview.missingTools.length === 0 ? (
                  <span className="ev-tag is-passed">
                    <CheckOutlined aria-hidden="true" /> {t("evrToolsReady")}
                  </span>
                ) : (
                  <span className="ev-pill is-warning">
                    {t("evrToolsMissing", preview.missingTools.length)}
                  </span>
                )}
                {preview.estimate && (
                  <span className="ev-pill">
                    {t("evrAbout", formatUsageCosts(preview.estimate.runUsage, t))}
                  </span>
                )}
              </div>
              <details>
                <summary>{t("evrPreflightDetails")}</summary>
                <dl className="eval-summary-dl">
                  <div>
                    <dt>{t("validCaseCount")}</dt>
                    <dd className="eval-mono">{preview.totalCases}</dd>
                  </div>
                  {preview.maxSimulatedReplies !== undefined ? (
                    <>
                      <div>
                        <dt>{t("evalMultiTurnMaxAgentReplies")}</dt>
                        <dd className="eval-mono">{preview.totalRuns}</dd>
                      </div>
                      <div>
                        <dt>{t("evalMultiTurnMaxSimulatedReplies")}</dt>
                        <dd className="eval-mono">{preview.maxSimulatedReplies}</dd>
                      </div>
                    </>
                  ) : (
                    <div>
                      <dt>{t("plannedRuns")}</dt>
                      <dd className="eval-mono">{preview.totalRuns}</dd>
                    </div>
                  )}
                  <div>
                    <dt>{t("missingToolsWarningTitle")}</dt>
                    <dd>{t("itemCount", preview.missingTools.length)}</dd>
                  </div>
                  <div>
                    <dt>{t("referenceRunUsageCost")}</dt>
                    <dd className="eval-mono">
                      {preview.estimate
                        ? `${formatUsageTokens(preview.estimate.runUsage, t)} · ${formatUsageCosts(preview.estimate.runUsage, t)}`
                        : t("noComparableHistory")}
                    </dd>
                  </div>
                  <div>
                    <dt>{t("referenceJudgeUsageCost")}</dt>
                    <dd className="eval-mono">
                      {preview.estimate
                        ? `${formatUsageTokens(preview.estimate.reviewUsage, t)} · ${formatUsageCosts(preview.estimate.reviewUsage, t)}`
                        : t("noComparableHistory")}
                    </dd>
                  </div>
                  <div>
                    <dt>{t("referenceAverageLatency")}</dt>
                    <dd className="eval-mono">
                      {preview.estimate
                        ? `${formatLatencyMs(preview.estimate.averageLatencyMs)} (${formatCoverageBadge(preview.estimate.latencyCoverage, t)})`
                        : "—"}
                    </dd>
                  </div>
                </dl>
              </details>
            </>
          ) : (
            <Typography.Text type="secondary">
              {t(targets.length > 0 && !suiteId ? "selectActiveSuite" : "preflightHintAddTarget")}
            </Typography.Text>
          )}

          {launchMutation.isError &&
            !isWriteDiscarded(launchMutation.error) &&
            conflictVersion === undefined && (
              <Alert type="error" showIcon title={displayError(launchMutation.error, t)} />
            )}
          <Button
            type="primary"
            size="large"
            block
            loading={launchMutation.isPending}
            disabled={
              !canLaunchEvaluationSuite(suiteDetail) ||
              targets.length === 0 ||
              previewQuery.isFetching ||
              previewQuery.isError ||
              (repeats > 1 && !preview) ||
              Boolean(launchedResult)
            }
            title={previewQuery.isError ? displayError(previewQuery.error, t) : undefined}
            onClick={() => launchMutation.mutate()}
          >
            {launchedResult ? t("startedOpeningMatrix") : t("evrStart")}
          </Button>
          <p className="ev-launch-footnote">
            {t("realCallWarning")} {t("configuredToolExecutionNotice")}
          </p>
        </aside>
      </div>
    </div>
  );
}
