import type { EvaluationRedesignResponse } from "@hoox/protocol";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Alert, Button, InputNumber, Select, Space, Spin, Tag, Typography } from "antd";
import { useEffect, useMemo, useState } from "react";
import type {
  EvaluationRedesignAgentApiContract,
  EvaluationRedesignApiContract,
} from "./evaluation-redesign-api.js";
import {
  evaluationRedesignKey,
  evaluationRedesignReauthorize,
  formatCoverageBadge,
  formatLatencyMs,
  formatUsageCosts,
  formatUsageTokens,
  isAuthDenied,
  isContentVersionConflict,
  useEvaluationSessionIdentity,
  usePurgeEvaluationSession,
} from "./evaluation-redesign-session.js";
import {
  RevisionLabel,
  type RevisionLabelEntry,
  buildRevisionLabelMap,
  formatRevisionLabel,
  formatRevisionTooltip,
  lookupRevisionLabel,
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
  const { session } = useEvaluationSessionIdentity(props.api, props.contentAccess);
  return <SessionLaunchPage key={session} session={session} {...props} />;
}

function SessionLaunchPage({
  api,
  agents,
  initialSuiteId,
  initialTarget,
  session,
  onBack,
  onLaunched,
}: EvaluationLaunchPageProps & { readonly session: string }) {
  const purge = usePurgeEvaluationSession(session);
  const [suiteId, setSuiteId] = useState<string>(initialSuiteId ?? "");
  const [pickerDefinitionId, setPickerDefinitionId] = useState<string>(
    initialTarget?.definitionId ?? "",
  );
  const [pickerRevisionId, setPickerRevisionId] = useState<string>(initialTarget?.revisionId ?? "");
  const [targets, setTargets] = useState<readonly SelectedTarget[]>([]);
  const [maxConcurrency, setMaxConcurrency] = useState<number>(4);
  const [launchedResult, setLaunchedResult] =
    useState<EvaluationRedesignResponse<"launchBatches">["data"]>();
  const [conflictVersion, setConflictVersion] = useState<number>();
  const [accessRevoked, setAccessRevoked] = useState(false);

  const suitesQuery = useQuery({
    queryKey: evaluationRedesignKey(session, "launch-suites"),
    queryFn: () => api.listSuites({ limit: 100 }),
    staleTime: 0,
    gcTime: 0,
    enabled: !accessRevoked,
  });

  const suiteDetailQuery = useQuery({
    ...evaluationRedesignReauthorize,
    queryKey: evaluationRedesignKey(session, "launch-suite-detail", suiteId),
    queryFn: () => api.getSuite(suiteId),
    enabled: suiteId !== "" && !accessRevoked,
  });

  const definitionsQuery = useQuery({
    queryKey: evaluationRedesignKey(session, "launch-agents"),
    queryFn: () => agents.listAgentDefinitions(),
    staleTime: 30_000,
    enabled: !accessRevoked,
  });

  const revisionsQuery = useQuery({
    queryKey: evaluationRedesignKey(session, "launch-revisions", pickerDefinitionId),
    queryFn: () => agents.listAgentRevisions(pickerDefinitionId),
    enabled: pickerDefinitionId !== "" && !accessRevoked,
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

  // 如果带有 initialTarget，加载完成后自动预填进目标列表。
  useEffect(() => {
    if (!initialTarget?.definitionId || !initialTarget.revisionId) return;
    if (targets.length > 0 || !definitionsQuery.data || !revisionsQuery.data) return;
    const matchedAgent = definitionsQuery.data.items.find(
      (item) => item.definition.id === initialTarget.definitionId,
    );
    const matchedRevision = testableRevisions.find((item) => item.id === initialTarget.revisionId);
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
      api.previewBatch(suiteId, {
        expectedContentVersion: suiteDetail?.contentVersion ?? 1,
        targets: targetPayload,
        maxConcurrency,
      }),
    enabled:
      Boolean(suiteDetail) &&
      suiteDetail?.permissions.canLaunch === true &&
      suiteDetail.status === "active" &&
      targetPayload.length > 0 &&
      !accessRevoked,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });

  const launchMutation = useMutation({
    gcTime: 0,
    mutationKey: evaluationRedesignKey(session, "launch-batches", suiteId),
    mutationFn: () => {
      if (!suiteDetail) throw new Error("请先选择评测集");
      if (targetPayload.length === 0) throw new Error("请至少添加一个被测目标");
      return api.launchBatches(suiteId, {
        expectedContentVersion: suiteDetail.contentVersion,
        targets: targetPayload,
        maxConcurrency,
      });
    },
    onSuccess: (result) => {
      setConflictVersion(undefined);
      setLaunchedResult(result);
    },
    onError: (caught) => {
      if (isAuthDenied(caught)) {
        setAccessRevoked(true);
        purge();
        return;
      }
      if (isContentVersionConflict(caught)) {
        setConflictVersion(caught.details.currentContentVersion);
      }
    },
  });

  useEffect(() => {
    if (
      isAuthDenied(suitesQuery.error) ||
      isAuthDenied(suiteDetailQuery.error) ||
      isAuthDenied(previewQuery.error) ||
      isAuthDenied(definitionsQuery.error)
    ) {
      setAccessRevoked(true);
      purge();
    }
  }, [
    suitesQuery.error,
    suiteDetailQuery.error,
    previewQuery.error,
    definitionsQuery.error,
    purge,
  ]);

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

  const missingByTarget = useMemo(() => {
    const map = new Map<
      string,
      { readonly toolName: string; readonly affectedCaseCount: number }[]
    >();
    for (const item of previewQuery.data?.missingTools ?? []) {
      const key = `${item.target.definitionId}:${item.target.revisionId}`;
      const list = map.get(key) ?? [];
      list.push({ toolName: item.toolName, affectedCaseCount: item.affectedCaseCount });
      map.set(key, list);
    }
    return map;
  }, [previewQuery.data]);

  if (accessRevoked) {
    return (
      <div className="eval-redesign-page">
        <div>
          <Button onClick={onBack}>返回评测集列表</Button>
        </div>
        <Alert type="error" showIcon title="会话失效或权限已变化，请重新登录并刷新。" />
      </div>
    );
  }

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
            选择独立评测集并添加 1–6 个被测 Agent / Revision
            目标，发起后自动生成独立批次并汇入结果矩阵。
          </Typography.Text>
        </div>
      </div>

      {launchedResult && (
        <Alert
          type="success"
          showIcon
          title={`已成功发起 ${launchedResult.batches.length} 个评测批次`}
          description={
            <Space orientation="vertical" size={6}>
              <span>
                批次 ID：
                {launchedResult.batches.map((b) => b.batchId).join("、")}
              </span>
              {launchedResult.missingTools.length > 0 && (
                <span>提示：部分目标缺少断言要求的工具，结算时对应断言将照常判失败。</span>
              )}
            </Space>
          }
          action={
            <Button
              type="primary"
              onClick={() =>
                onLaunched(
                  suiteId,
                  launchedResult.batches.map((b) => b.batchId),
                )
              }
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
                      title="当前账号没有发起该评测集运行的权限（需具备 run_content.read 的有效 admin 账号与个人 Tenant）。"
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
              <strong>2. 选择被测 Agent 与 Revision（1–{MAX_LAUNCH_TARGETS} 个）</strong>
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
                  尚未选择被测目标，请至少添加一个草稿或已发布 Revision。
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
                第一批固定沿用评测集评审配置，不支持发起时临时覆盖评审模型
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

              <section className="eval-phase2-placeholder" aria-label="重复运行次数预留位">
                <Space style={{ justifyContent: "space-between", width: "100%" }}>
                  <strong>单用例重复运行次数（k）</strong>
                  <Tag>后续版本预留</Tag>
                </Space>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  当前固定为 <code className="eval-mono">k = 1</code>（每条用例在每个目标上运行 1
                  次）。
                </Typography.Text>
              </section>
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
          ) : previewQuery.data ? (
            <dl className="eval-summary-dl">
              <div>
                <dt>评测集版本</dt>
                <dd className="eval-mono">v{previewQuery.data.suiteVersion}</dd>
              </div>
              <div>
                <dt>有效用例数</dt>
                <dd className="eval-mono">{previewQuery.data.totalCases}</dd>
              </div>
              <div>
                <dt>计划创建总 Run 数</dt>
                <dd className="eval-mono">{previewQuery.data.totalRuns}</dd>
              </div>
              <div>
                <dt>工具缺失预警</dt>
                <dd>{previewQuery.data.missingTools.length} 项</dd>
              </div>
              <div>
                <dt>参考 Run 用量与费用</dt>
                <dd className="eval-mono">
                  {previewQuery.data.estimate
                    ? `${formatUsageTokens(previewQuery.data.estimate.runUsage)} · ${formatUsageCosts(previewQuery.data.estimate.runUsage)}`
                    : "暂无历史可比样本"}
                </dd>
              </div>
              <div>
                <dt>参考评审用量与费用</dt>
                <dd className="eval-mono">
                  {previewQuery.data.estimate
                    ? `${formatUsageTokens(previewQuery.data.estimate.reviewUsage)} · ${formatUsageCosts(previewQuery.data.estimate.reviewUsage)}`
                    : "暂无历史可比样本"}
                </dd>
              </div>
              <div>
                <dt>参考平均延迟</dt>
                <dd className="eval-mono">
                  {previewQuery.data.estimate
                    ? `${formatLatencyMs(previewQuery.data.estimate.averageLatencyMs)} (${formatCoverageBadge(previewQuery.data.estimate.latencyCoverage)})`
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
            description="评测将在发起人的个人 Tenant 中真实执行（origin=evaluation），不读取 Playground Mock。工具调用可能产生真实外部副作用，请务必使用测试账号与测试服务，切勿将个人 Tenant 视为外部副作用隔离保证。"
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
                !suiteDetail?.permissions.canLaunch ||
                suiteDetail.status !== "active" ||
                targets.length === 0
              }
              onClick={() => launchMutation.mutate()}
            >
              发起评测运行（{targets.length} 个目标）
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
