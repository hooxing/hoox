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
  const [session] = useState(() => crypto.randomUUID());
  const guard = useEvaluationOperationGuard(session, props.sessionToken);
  if (guard.revoked || props.contentAccess === false) {
    return (
      <div className="eval-redesign-page">
        <div>
          <Button onClick={props.onBack}>返回评测集列表</Button>
        </div>
        <Alert type="error" showIcon title="会话失效或权限已变化，请重新登录并刷新。" />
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
          const suite = requireLaunchableEvaluationSuite(suiteDetail && currentSuite(suiteId));
          if (targetPayload.length === 0) throw new Error("请至少添加一个被测目标");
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
    <div className="eval-redesign-page">
      <div className="eval-redesign-breadcrumb">
        <Button size="small" onClick={onBack}>
          ← 返回
        </Button>
        <Typography.Text type="secondary">发起评测运行</Typography.Text>
      </div>

      <div className="eval-redesign-head">
        <div>
          <Typography.Title level={2} style={{ margin: 0 }}>
            发起评测运行
          </Typography.Title>
          <Typography.Text type="secondary">
            选择独立评测集并添加 1–6 个被测 Agent 与版本目标，发起后自动生成独立批次并跳转结果矩阵。
          </Typography.Text>
        </div>
      </div>

      {launchedResult && (
        <Alert
          type="success"
          showIcon
          title={`已成功发起 ${launchedResult.result.batches.length} 个评测批次`}
          description={
            <Space orientation="vertical" size={6}>
              <span>
                批次 ID：
                {launchedResult.result.batches.map((b) => b.batchId).join("、")}
              </span>
              {launchedResult.result.missingTools.length > 0 && (
                <span>提示：部分目标缺少断言要求的工具，结算时对应断言将照常判失败。</span>
              )}
            </Space>
          }
          action={
            <Button
              type="primary"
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
              前往结果矩阵
            </Button>
          }
        />
      )}

      {conflictVersion !== undefined && (
        <Alert
          type="warning"
          showIcon
          title={`评测集版本已更新至 v${conflictVersion}`}
          description="发起前必须对齐最新内容版本快照，请刷新评测集信息后重新预检并提交。"
          action={
            <Button
              size="small"
              onClick={async () => {
                setConflictVersion(undefined);
                await suiteDetailQuery.refetch();
              }}
            >
              刷新最新版本
            </Button>
          }
        />
      )}

      <div className="eval-launch-grid">
        <div className="eval-launch-main">
          <section className="eval-redesign-panel eval-launch-card" aria-label="步骤 1：选择评测集">
            <div className="eval-launch-card-head">
              <strong>1. 选择评测集</strong>
              <Typography.Text type="secondary">
                批次启动时固定当前内容版本与用例快照
              </Typography.Text>
            </div>
            <div className="eval-launch-card-body">
              {suitesQuery.isLoading ? (
                <Spin />
              ) : (
                <Select
                  aria-label="选择评测集"
                  placeholder="请选择活跃评测集"
                  style={{ width: "100%" }}
                  virtual={false}
                  value={suiteId || undefined}
                  options={activeSuites.map((item) => ({
                    value: item.suiteId,
                    label: `${item.name}（v${item.contentVersion} · ${item.caseCount} 条用例）`,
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
                    <span>有效用例：{suiteDetail.caseCount} 条</span>
                    {suiteDetail.contentAccess && (
                      <span>
                        评审模型：
                        <strong className="eval-mono">
                          {suiteDetail.reviewer
                            ? `${suiteDetail.reviewer.model.providerKey} · ${suiteDetail.reviewer.model.modelId}`
                            : "未配置（仅确定性断言）"}
                        </strong>
                      </span>
                    )}
                  </Space>
                  {!suiteDetail.permissions.canLaunch && (
                    <Alert
                      type="warning"
                      showIcon
                      title="当前账号没有发起该评测集运行的权限（需具备正文访问权限的管理员账号与个人租户）。"
                    />
                  )}
                </div>
              )}
            </div>
          </section>

          <section
            className="eval-redesign-panel eval-launch-card"
            aria-label="步骤 2：选择被测目标"
          >
            <div className="eval-launch-card-head">
              <strong>2. 选择被测 Agent 与版本（1–{MAX_LAUNCH_TARGETS} 个）</strong>
              <Typography.Text type="secondary">
                已选 {targets.length} / {MAX_LAUNCH_TARGETS}
              </Typography.Text>
            </div>
            <div className="eval-launch-card-body">
              <div className="eval-target-picker">
                <Select
                  aria-label="目标 Agent"
                  placeholder="选择 Agent"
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
                      label: revision?.displayName ?? definition.id,
                    }))}
                  onChange={(value) => {
                    setPickerDefinitionId(value ?? "");
                    setPickerRevisionId("");
                  }}
                />
                <Select
                  aria-label="目标 Revision"
                  placeholder={pickerDefinitionId ? "选择草稿或已发布版本" : "请先选择 Agent"}
                  disabled={!pickerDefinitionId}
                  loading={revisionsQuery.isLoading}
                  virtual={false}
                  value={pickerRevisionId || undefined}
                  options={testableRevisions.map((rev) => {
                    const info = lookupRevisionLabel(pickerRevisionMap, pickerDefinitionId, rev.id);
                    return {
                      value: rev.id,
                      label: formatRevisionLabel({ info, fallbackStatus: rev.status }),
                      title: formatRevisionTooltip({ revisionId: rev.id, info }),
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
                  + 加入目标
                </Button>
              </div>

              {targets.length === 0 ? (
                <Typography.Text type="secondary">
                  尚未选择被测目标，请至少添加一个草稿或已发布版本。
                </Typography.Text>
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
                            移除
                          </Button>
                        </div>
                        {missing.length > 0 && (
                          <div className="eval-missing-tools-note" role="note">
                            工具缺失预警：
                            {missing
                              .map(
                                (item) =>
                                  `${item.toolName}（影响 ${item.affectedCaseCount} 条用例）`,
                              )
                              .join("、")}
                            。发起不会被阻止，但结算时对应断言将照常判失败。
                          </div>
                        )}
                      </div>
                    );
                  })}
                </Space>
              )}
            </div>
          </section>

          <section className="eval-redesign-panel eval-launch-card" aria-label="步骤 3：执行参数">
            <div className="eval-launch-card-head">
              <strong>3. 执行参数</strong>
              <Typography.Text type="secondary">
                沿用该评测集已配置的评审模型与断言规则
              </Typography.Text>
            </div>
            <div className="eval-launch-card-body eval-launch-params">
              <div className="eval-field">
                <span>单批次最大并发（1–32）</span>
                <InputNumber
                  aria-label="单批次最大并发"
                  min={1}
                  max={32}
                  value={maxConcurrency}
                  onChange={(value) => setMaxConcurrency(value ?? 1)}
                />
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  实际调度同时受平台全局并发分配器约束。
                </Typography.Text>
              </div>
            </div>
          </section>
        </div>

        <aside className="eval-redesign-panel eval-launch-summary" aria-label="运行预检与预估">
          <Typography.Title level={4} style={{ marginTop: 0 }}>
            运行预检与预估
          </Typography.Title>

          {previewQuery.isFetching ? (
            <Spin aria-label="正在预检评测批次" />
          ) : previewQuery.isError ? (
            <Alert
              type={isContentVersionConflict(previewQuery.error) ? "warning" : "error"}
              showIcon
              title={previewQuery.error.message}
              action={
                isContentVersionConflict(previewQuery.error) ? (
                  <Button size="small" onClick={() => void suiteDetailQuery.refetch()}>
                    刷新最新版本
                  </Button>
                ) : undefined
              }
            />
          ) : preview ? (
            <dl className="eval-summary-dl">
              <div>
                <dt>评测集版本</dt>
                <dd className="eval-mono">v{preview.suiteVersion}</dd>
              </div>
              <div>
                <dt>有效用例数</dt>
                <dd className="eval-mono">{preview.totalCases}</dd>
              </div>
              <div>
                <dt>计划创建总 Run 数</dt>
                <dd className="eval-mono">{preview.totalRuns}</dd>
              </div>
              <div>
                <dt>工具缺失预警</dt>
                <dd>{preview.missingTools.length} 项</dd>
              </div>
              <div>
                <dt>参考 Run 用量与费用</dt>
                <dd className="eval-mono">
                  {preview.estimate
                    ? `${formatUsageTokens(preview.estimate.runUsage)} · ${formatUsageCosts(preview.estimate.runUsage)}`
                    : "暂无历史可比样本"}
                </dd>
              </div>
              <div>
                <dt>参考评审用量与费用</dt>
                <dd className="eval-mono">
                  {preview.estimate
                    ? `${formatUsageTokens(preview.estimate.reviewUsage)} · ${formatUsageCosts(preview.estimate.reviewUsage)}`
                    : "暂无历史可比样本"}
                </dd>
              </div>
              <div>
                <dt>参考平均延迟</dt>
                <dd className="eval-mono">
                  {preview.estimate
                    ? `${formatLatencyMs(preview.estimate.averageLatencyMs)} (${formatCoverageBadge(preview.estimate.latencyCoverage)})`
                    : "—"}
                </dd>
              </div>
            </dl>
          ) : (
            <Typography.Text type="secondary">
              选择评测集并添加至少 1 个目标后，自动展示服务端预检结果与开销参考。
            </Typography.Text>
          )}

          <Alert
            type="warning"
            showIcon
            title="真实执行与副作用提示"
            description="评测将在发起人的个人租户中真实调用模型与工具（不读取 Playground Mock）。工具调用可能产生真实外部副作用，请确认已对接隔离环境，切勿将个人租户视为外部副作用隔离保证。"
          />

          {launchMutation.isError && conflictVersion === undefined && (
            <Alert type="error" showIcon title={launchMutation.error.message} />
          )}

          <Space orientation="vertical" style={{ width: "100%" }} size={8}>
            <Button
              type="primary"
              block
              loading={launchMutation.isPending}
              disabled={
                !canLaunchEvaluationSuite(suiteDetail) ||
                targets.length === 0 ||
                Boolean(launchedResult)
              }
              onClick={() => launchMutation.mutate()}
            >
              {launchedResult
                ? "已发起，正在进入结果矩阵…"
                : `发起评测运行（${targets.length} 个目标）`}
            </Button>
            <Button block onClick={onBack}>
              取消并返回
            </Button>
          </Space>
        </aside>
      </div>
    </div>
  );
}
