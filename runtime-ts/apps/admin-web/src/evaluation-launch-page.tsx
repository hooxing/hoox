import { Identifier } from "./identifier.js";
import { displayError } from "./admin-error-message.js";
import { zh, useAdminCopy } from "./i18n/copy.js";
import { WorkspacePageHead } from "./workspace-page-head.js";
import type { EvaluationRedesignResponse } from "@hoox/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, InputNumber, Select, Space, Spin, Tag, Typography } from "antd";
import { useEffect, useMemo, useState } from "react";
import type {
  EvaluationRedesignAgentApiContract,
  EvaluationRedesignApiContract,
} from "./evaluation-redesign-api.js";
import {
  canLaunchEvaluationSuite,
  evaluationRedesignKey,
  evaluationRedesignReauthorize,
  formatCoverageBadge,
  formatLatencyMs,
  formatUsageCosts,
  formatUsageTokens,
  isContentVersionConflict,
  readConfirmedEvaluationSuite,
  requireLaunchableEvaluationSuite,
  useEvaluationOperationGuard,
  useEvaluationSessionIdentity,
} from "./evaluation-redesign-session.js";
import {
  buildRevisionLabelMap,
  formatRevisionLabel,
  formatRevisionTooltip,
  lookupRevisionLabel,
  RevisionLabel,
  type RevisionLabelEntry,
} from "./evaluation-revision-labels.js";

const MAX_LAUNCH_TARGETS = 6;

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
  readonly onBack: () => void;
  readonly onLaunched: (suiteId: string, batchIds: readonly string[]) => void;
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
          title={t("launchEvaluationRun")}
          description={t("selectTheEvaluationSetAnd")}
          parent={{ label: t("evaluationSuites"), onBack: props.onBack }}
        />
        <Alert type="error" showIcon title={t("pleaseReEnterAndRefresh")} />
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
  session,
  onBack,
  onLaunched,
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
  const [targets, setTargets] = useState<readonly SelectedTarget[]>([]);
  const [maxConcurrency, setMaxConcurrency] = useState<number>(4);
  const [launchedResult, setLaunchedResult] = useState<{
    suiteId: string;
    result: EvaluationRedesignResponse<"launchBatches">["data"];
  }>();
  const [conflictVersion, setConflictVersion] = useState<number>();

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

  // 默认选中第一个活跃评测集（若未指定）。
  useEffect(() => {
    if (suiteId !== "" || !suitesQuery.data) return;
    const firstActive = suitesQuery.data.items.find((item) => item.status === "active");
    if (firstActive) setSuiteId(firstActive.suiteId);
  }, [suiteId, suitesQuery.data]);

  const activeSuites = useMemo(
    () => (suitesQuery.data?.items ?? []).filter((item) => item.status === "active"),
    [suitesQuery.data],
  );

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

  // 如果带有 initialTarget，加载完成后自动预填进目标列表（缺省 revisionId 时自动选最新草稿或首个版本）。
  useEffect(() => {
    if (!initialTarget?.definitionId) return;
    if (targets.length > 0 || !definitionsQuery.data || !revisionsQuery.data) return;
    const matchedAgent = definitionsQuery.data.items.find(
      (item) => item.definition.id === initialTarget.definitionId,
    );
    const matchedRevision =
      (initialTarget.revisionId
        ? testableRevisions.find((item) => item.id === initialTarget.revisionId)
        : undefined) ??
      testableRevisions.find((item) => item.status === "draft") ??
      testableRevisions[0];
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
  }, [
    initialTarget,
    targets.length,
    definitionsQuery.data,
    revisionsQuery.data,
    pickerRevisionMap,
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
      targetPayload.map((item) => `${item.definitionId}:${item.revisionId}`).join(","),
    ),
    queryFn: () =>
      guard.run(() =>
        api.previewBatch(suiteId, {
          expectedContentVersion: suiteDetail?.contentVersion ?? 1,
          targets: targetPayload,
          maxConcurrency,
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
          if (targetPayload.length === 0) throw new Error(t("pleaseAddAtLeastOne"));
          return api.launchBatches(suiteId, {
            expectedContentVersion: suite.contentVersion,
            targets: targetPayload,
            maxConcurrency,
          });
        },
        (result) => {
          if (!canLaunchEvaluationSuite(currentSuite(suiteId))) return;
          setConflictVersion(undefined);
          setLaunchedResult({ suiteId, result });
          onLaunched(
            suiteId,
            result.batches.map((batch) => batch.batchId),
          );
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
    setPickerRevisionId("");
  }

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

  return (
    <div className="admin-page agent-page-wide workspace-page eval-redesign-page">
      <WorkspacePageHead
        title={t("launchEvaluationRun")}
        description={t("selectTheEvaluationSetTo")}
        parent={{
          label: initialSuiteId
            ? (suiteDetail?.name ?? t("detailsOfTheAssessment"))
            : t("evaluationSuites"),
          onBack,
        }}
        actions={
          <Button
            type="primary"
            loading={launchMutation.isPending}
            disabled={
              !canLaunchEvaluationSuite(suiteDetail) ||
              targets.length === 0 ||
              Boolean(launchedResult)
            }
            onClick={() => launchMutation.mutate()}
          >
            {launchedResult
              ? t("launchedEnteringTheResultsMatrix")
              : t("launchEvaluationRunTargets", targets.length)}
          </Button>
        }
      />
      {launchedResult && (
        <Alert
          type="success"
          showIcon
          title={t("approvalsSuccessfullyLaunched", launchedResult.result.batches.length)}
          description={
            <Space orientation="vertical" size={6}>
              <span>
                {t("batchId")}
                {t === zh
                  ? launchedResult.result.batches.map((b) => b.batchId).join("、")
                  : launchedResult.result.batches.map((b) => (
                      <Identifier key={b.batchId} value={b.batchId} />
                    ))}
              </span>
              {launchedResult.result.missingTools.length > 0 && (
                <span>{t("nintendoSomeTargetsLackThe")}</span>
              )}
            </Space>
          }
          action={
            <Button
              onClick={() => {
                if (
                  !guard.isCurrent() ||
                  !canLaunchEvaluationSuite(currentSuite(launchedResult.suiteId))
                )
                  return;
                onLaunched(
                  launchedResult.suiteId,
                  launchedResult.result.batches.map((batch) => batch.batchId),
                );
              }}
            >
              {t("goToResultsMatrix")}
            </Button>
          }
        />
      )}

      {conflictVersion !== undefined && (
        <Alert
          type="warning"
          showIcon
          title={t("evaluationSetVersionUpdatedTo", conflictVersion)}
          description={t("theLaunchMustBePreceded")}
          action={
            <Button
              size="small"
              onClick={async () => {
                setConflictVersion(undefined);
                await suiteDetailQuery.refetch();
              }}
            >
              {t("refreshTheLatestVersion")}
            </Button>
          }
        />
      )}

      <div className="eval-launch-grid">
        <div className="eval-launch-main">
          <section
            className="eval-redesign-panel eval-launch-card"
            aria-label={t("stepSelectEvaluationSet")}
          >
            <div className="eval-launch-card-head">
              <strong>{t("selectionEvaluationSuite")}</strong>
              <Typography.Text type="secondary">
                {t("stapleCurrentContentVersionAnd")}
              </Typography.Text>
            </div>
            <div className="eval-launch-card-body">
              {suitesQuery.isLoading ? (
                <Spin />
              ) : (
                <Select
                  aria-label={t("selectEvaluationSet")}
                  placeholder={t("pleaseSelectAnActiveEvaluation")}
                  style={{ width: "100%" }}
                  virtual={false}
                  value={suiteId || undefined}
                  options={activeSuites.map((item) => ({
                    value: item.suiteId,
                    label: t("vExample", item.name, item.contentVersion, item.caseCount),
                  }))}
                  onChange={(value) => {
                    setSuiteId(value ?? "");
                    setLaunchedResult(undefined);
                    setConflictVersion(undefined);
                  }}
                />
              )}

              {suiteDetail && (
                <div className="eval-suite-meta-box">
                  <Space wrap size={12}>
                    <Tag className="eval-mono">v{suiteDetail.contentVersion}</Tag>
                    <span>{t("validExample", suiteDetail.caseCount)}</span>
                    {suiteDetail.contentAccess && (
                      <span>
                        {t("reviewModel")}
                        <strong className="eval-mono">
                          {suiteDetail.reviewer
                            ? `${suiteDetail.reviewer.model.providerKey} · ${suiteDetail.reviewer.model.modelId}`
                            : t("unconfiguratedOnlyCertaintyAssertion")}
                        </strong>
                      </span>
                    )}
                  </Space>
                  {!suiteDetail.permissions.canLaunch && (
                    <Alert type="warning" showIcon title={t("theCurrentAccountNumberDoes")} />
                  )}
                </div>
              )}
            </div>
          </section>

          <section
            className="eval-redesign-panel eval-launch-card"
            aria-label={t("stepChoosingTheTarget")}
          >
            <div className="eval-launch-card-head">
              <strong>{t("selectionOfTestedAgentWith", MAX_LAUNCH_TARGETS)}</strong>
              <Typography.Text type="secondary">
                {t("selected3", targets.length, MAX_LAUNCH_TARGETS)}
              </Typography.Text>
            </div>
            <div className="eval-launch-card-body">
              <div className="eval-target-picker">
                <Select
                  aria-label={t("target")}
                  placeholder={t("selectAgent")}
                  showSearch={{ optionFilterProp: "label" }}
                  virtual={false}
                  value={pickerDefinitionId || undefined}
                  options={(definitionsQuery.data?.items ?? [])
                    .filter(
                      ({ definition }) =>
                        definition.status !== "disabled" && definition.status !== "revoked",
                    )
                    .map(({ definition, revision }) => ({
                      value: definition.id,
                      label:
                        revision?.displayName ??
                        (t === zh ? definition.id : t("agentNameUnavailable")),
                    }))}
                  onChange={(value) => {
                    setPickerDefinitionId(value ?? "");
                    setPickerRevisionId("");
                  }}
                />
                <Select
                  aria-label={t("objective")}
                  placeholder={
                    pickerDefinitionId
                      ? t("selectDraftOrPublishedVersion")
                      : t("pleaseSelectAgentFirst")
                  }
                  disabled={!pickerDefinitionId}
                  loading={revisionsQuery.isLoading}
                  virtual={false}
                  value={pickerRevisionId || undefined}
                  options={testableRevisions.map((rev) => {
                    const info = lookupRevisionLabel(pickerRevisionMap, pickerDefinitionId, rev.id);
                    return {
                      value: rev.id,
                      label: formatRevisionLabel({ info, fallbackStatus: rev.status }, t),
                      title: formatRevisionTooltip(info, t),
                    };
                  })}
                  onChange={(value) => setPickerRevisionId(value ?? "")}
                />
                <Button
                  disabled={
                    !pickerDefinitionId || !pickerRevisionId || targets.length >= MAX_LAUNCH_TARGETS
                  }
                  onClick={addTarget}
                >
                  {t("addTarget")}
                </Button>
              </div>

              {targets.length === 0 ? (
                <Typography.Text type="secondary">{t("theTargetHasNotBeen")}</Typography.Text>
              ) : (
                <Space orientation="vertical" style={{ width: "100%" }} size={8}>
                  {targets.map((target) => {
                    const key = `${target.definitionId}:${target.revisionId}`;
                    const missing = missingByTarget.get(key) ?? [];
                    return (
                      <div key={key} className="eval-target-card">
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
                            onClick={() =>
                              setTargets((prev) =>
                                prev.filter(
                                  (item) =>
                                    !(
                                      item.definitionId === target.definitionId &&
                                      item.revisionId === target.revisionId
                                    ),
                                ),
                              )
                            }
                          >
                            {t("remove")}
                          </Button>
                        </div>
                        {missing.length > 0 && (
                          <div className="eval-missing-tools-note" role="note">
                            {t("toolsMissingEarlyWarning")}
                            {missing
                              .map((item) =>
                                t("impactOnInstance", item.toolName, item.affectedCaseCount),
                              )
                              .join("、")}
                            {t("launchWillNotBeStopped")}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </Space>
              )}
            </div>
          </section>

          <details className="eval-redesign-panel eval-launch-card">
            <summary className="eval-launch-card-head">
              {t("advancedImplementationParameters")}
            </summary>
            <div className="eval-launch-card-body eval-launch-params">
              <div className="eval-field">
                <span>{t("maximumSingleBatch")}</span>
                <InputNumber
                  aria-label={t("maximumSingleBatchSimultaneousDistribution")}
                  min={1}
                  max={32}
                  value={maxConcurrency}
                  onChange={(value) => setMaxConcurrency(value ?? 1)}
                />
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {t("theActualScheduleIsSimultaneously")}
                </Typography.Text>
              </div>
            </div>
          </details>
        </div>

        <aside
          className="eval-redesign-panel eval-launch-summary"
          aria-label={t("runPreCheckAndPre")}
        >
          <Typography.Title level={4} style={{ marginTop: 0 }}>
            {t("runPreCheckAndPre")}
          </Typography.Title>

          {previewQuery.isFetching ? (
            <Spin aria-label={t("preCheckingApprovals")} />
          ) : previewQuery.isError ? (
            <Alert
              type={isContentVersionConflict(previewQuery.error) ? "warning" : "error"}
              showIcon
              title={displayError(previewQuery.error, t)}
              action={
                isContentVersionConflict(previewQuery.error) ? (
                  <Button size="small" onClick={() => void suiteDetailQuery.refetch()}>
                    {t("refreshTheLatestVersion")}
                  </Button>
                ) : undefined
              }
            />
          ) : preview ? (
            <dl className="eval-summary-dl">
              <div>
                <dt>{t("evaluationVersion")}</dt>
                <dd className="eval-mono">v{preview.suiteVersion}</dd>
              </div>
              <div>
                <dt>{t("validUseOfCases")}</dt>
                <dd className="eval-mono">{preview.totalCases}</dd>
              </div>
              <div>
                <dt>{t("numberOfOperationsPlanned")}</dt>
                <dd className="eval-mono">{preview.totalRuns}</dd>
              </div>
              <div>
                <dt>{t("toolMissingEarlyWarning")}</dt>
                <dd>{t("entry", preview.missingTools.length)}</dd>
              </div>
              <div>
                <dt>{t("referenceToOperationalUsageAnd")}</dt>
                <dd className="eval-mono">
                  {preview.estimate
                    ? `${formatUsageTokens(preview.estimate.runUsage, t)} · ${formatUsageCosts(preview.estimate.runUsage, t)}`
                    : t("noHistoricalComparableSamplesAvailable")}
                </dd>
              </div>
              <div>
                <dt>{t("referenceEvaluationUsageAndCosts")}</dt>
                <dd className="eval-mono">
                  {preview.estimate
                    ? `${formatUsageTokens(preview.estimate.reviewUsage, t)} · ${formatUsageCosts(preview.estimate.reviewUsage, t)}`
                    : t("noHistoricalComparableSamplesAvailable")}
                </dd>
              </div>
              <div>
                <dt>{t("referenceAverageDelay")}</dt>
                <dd className="eval-mono">
                  {preview.estimate
                    ? `${formatLatencyMs(preview.estimate.averageLatencyMs)} (${formatCoverageBadge(preview.estimate.latencyCoverage, t)})`
                    : "—"}
                </dd>
              </div>
            </dl>
          ) : (
            <Typography.Text type="secondary">{t("selectTheEvaluationSetAnd2")}</Typography.Text>
          )}

          <Alert type="warning" showIcon title={t("theEvaluationWillIndeedCall")} />

          {launchMutation.isError && conflictVersion === undefined && (
            <Alert type="error" showIcon title={displayError(launchMutation.error, t)} />
          )}
        </aside>
      </div>
    </div>
  );
}
