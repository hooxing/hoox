import type {
  AdminPublishAgentRevisionWithGatesResult,
  EvaluationGateDecision,
  EvaluationGateRule,
} from "@hoox/protocol";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Card,
  Empty,
  InputNumber,
  Modal,
  Select,
  Space,
  Spin,
  Tag,
  Typography,
} from "antd";
import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { agentSessionKey, useAgentSessionIdentity } from "./agent-harness.js";
import type { EvaluationRedesignApiContract } from "./evaluation-redesign-api.js";
import {
  formatBpsAsPercent,
  formatLatencyMs,
  formatPassRate,
  formatTimestamp,
  formatUsageCosts,
  gateStateInfo,
  isAuthDenied,
  isGatesBlockedError,
} from "./evaluation-redesign-session.js";
import {
  type AgentRevisionSummaryItem,
  buildRevisionLabelMap,
  lookupRevisionLabel,
  RevisionLabel,
} from "./evaluation-revision-labels.js";

const gatesKey = (session: string, definitionId: string) =>
  agentSessionKey(session, "gates", definitionId);
const precheckKey = (session: string, definitionId: string, revisionId: string | undefined) =>
  agentSessionKey(session, "gate-precheck", definitionId, revisionId);

export function AgentEvaluationGatesPanel({
  api,
  session,
  definitionId,
  draftRevisionId,
  revisions,
  onAuthRevoked,
  onOpenSuite,
  onOpenLaunch,
}: {
  readonly api: EvaluationRedesignApiContract;
  readonly session?: string | undefined;
  readonly definitionId: string;
  readonly draftRevisionId?: string | undefined;
  readonly revisions?: readonly AgentRevisionSummaryItem[] | undefined;
  readonly onAuthRevoked?: (() => void) | undefined;
  readonly onOpenSuite?: ((suiteId: string) => void) | undefined;
  readonly onOpenLaunch?:
    | ((suiteId: string, definitionId: string, revisionId?: string) => void)
    | undefined;
}) {
  const { session: fallbackSession } = useAgentSessionIdentity(api);
  const effectiveSession = session ?? fallbackSession;
  const queryClient = useQueryClient();
  const [draftRules, setDraftRules] = useState<readonly EvaluationGateRule[] | undefined>(
    undefined,
  );
  const [newSuiteId, setNewSuiteId] = useState<string>();
  const [newPercent, setNewPercent] = useState<number>(95);
  const [newMode, setNewMode] = useState<"block" | "warn">("block");
  const [notice, setNotice] = useState<string>();
  const [error, setError] = useState<string>();

  const gatesQuery = useQuery({
    queryKey: gatesKey(effectiveSession, definitionId),
    queryFn: () => api.getGates(definitionId),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });

  const suitesQuery = useQuery({
    queryKey: agentSessionKey(effectiveSession, "gate-suites", definitionId),
    queryFn: () => api.listSuites({ limit: 100 }),
    staleTime: 30_000,
    gcTime: 0,
    retry: false,
  });

  const precheckQuery = useQuery({
    queryKey: precheckKey(effectiveSession, definitionId, draftRevisionId),
    queryFn: () => api.precheckGates(definitionId, draftRevisionId ?? ""),
    enabled: Boolean(draftRevisionId),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });

  const authDenied =
    isAuthDenied(gatesQuery.error) ||
    isAuthDenied(suitesQuery.error) ||
    isAuthDenied(precheckQuery.error);

  useLayoutEffect(() => {
    if (authDenied) onAuthRevoked?.();
  }, [authDenied, onAuthRevoked]);

  const suiteNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of suitesQuery.data?.items ?? []) {
      map.set(item.suiteId, item.name);
    }
    return map;
  }, [suitesQuery.data]);

  const revisionMap = useMemo(() => buildRevisionLabelMap(revisions ?? []), [revisions]);

  const precheckBySuiteId = useMemo(() => {
    const map = new Map<string, EvaluationGateDecision>();
    for (const rule of precheckQuery.data?.rules ?? []) {
      map.set(rule.suiteId, rule);
    }
    return map;
  }, [precheckQuery.data]);

  const draftRevisionInfo = draftRevisionId
    ? lookupRevisionLabel(revisionMap, definitionId, draftRevisionId)
    : undefined;

  const activeRules = draftRules ?? gatesQuery.data?.rules ?? [];
  const isDirty = draftRules !== undefined;

  const availableSuites = useMemo(() => {
    const used = new Set(activeRules.map((rule) => rule.suiteId));
    return (suitesQuery.data?.items ?? []).filter(
      (item) => item.status === "active" && !used.has(item.suiteId),
    );
  }, [suitesQuery.data, activeRules]);

  const saveMutation = useMutation({
    mutationKey: agentSessionKey(effectiveSession, "save-gates", definitionId),
    gcTime: 0,
    mutationFn: () => {
      if (!gatesQuery.data) throw new Error("尚未读取门槛配置");
      return api.replaceGates(definitionId, {
        expectedGeneration: gatesQuery.data.generation,
        rules: [...activeRules],
      });
    },
    onSuccess: async (updated) => {
      setDraftRules(undefined);
      setError(undefined);
      setNotice(
        `发布门槛已保存（共 ${updated.rules.length} 条规则，generation ${updated.generation}）。`,
      );
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: gatesKey(effectiveSession, definitionId) }),
        queryClient.invalidateQueries({
          queryKey: agentSessionKey(effectiveSession, "gate-precheck", definitionId),
        }),
        queryClient.invalidateQueries({
          queryKey: agentSessionKey(effectiveSession, "history"),
        }),
      ]);
    },
    onError: (caught) => {
      if (isAuthDenied(caught)) {
        onAuthRevoked?.();
        return;
      }
      setError(caught instanceof Error ? caught.message : "保存发布门槛失败，请刷新后重试。");
    },
  });

  function updateRules(
    updater: (current: readonly EvaluationGateRule[]) => readonly EvaluationGateRule[],
  ) {
    setDraftRules(updater(activeRules));
    setNotice(undefined);
    setError(undefined);
  }

  function addRule() {
    if (!newSuiteId) return;
    const bps = Math.max(0, Math.min(10000, Math.round(newPercent * 100)));
    updateRules((current) => [
      ...current,
      { suiteId: newSuiteId, minimumPassRateBps: bps, mode: newMode },
    ]);
    setNewSuiteId(undefined);
  }

  return (
    <Card
      title="发布门槛（评测）"
      extra={
        gatesQuery.data?.canManageGates && isDirty ? (
          <Space>
            <Button
              disabled={saveMutation.isPending}
              onClick={() => {
                setDraftRules(undefined);
                setError(undefined);
              }}
            >
              放弃修改
            </Button>
            <Button
              type="primary"
              loading={saveMutation.isPending}
              onClick={() => saveMutation.mutate()}
            >
              保存发布门槛
            </Button>
          </Space>
        ) : null
      }
    >
      {gatesQuery.isLoading ? (
        <Spin aria-label="正在加载发布门槛配置" />
      ) : gatesQuery.isError ? (
        <Alert
          type="error"
          showIcon
          title={gatesQuery.error.message}
          action={<Button onClick={() => void gatesQuery.refetch()}>重试</Button>}
        />
      ) : gatesQuery.data ? (
        <Space orientation="vertical" style={{ width: "100%" }} size={12}>
          <Typography.Text type="secondary">
            按独立评测集配置此 Agent
            的发布门槛，每条规则可设为「阻断发布」或「仅告警」。发布事务自动核验最新完整同版批次，不随
            YAML 导出或覆盖。
          </Typography.Text>

          {draftRevisionId && (
            <div className="eval-redesign-muted-line eval-target-inline">
              <span>当前预检草稿：</span>
              <RevisionLabel
                revisionId={draftRevisionId}
                info={draftRevisionInfo}
                fallbackStatus="draft"
              />
            </div>
          )}

          {!gatesQuery.data.canManageGates && (
            <Alert
              type="info"
              showIcon
              title="当前账号仅可查看发布门槛（需具备 run_content.read 的平台管理员方可修改配置）。"
            />
          )}

          {notice && <Alert type="success" showIcon title={notice} />}
          {error && (
            <Alert
              type="error"
              showIcon
              title={error}
              action={
                <Button
                  size="small"
                  onClick={() => {
                    setError(undefined);
                    setDraftRules(undefined);
                    void gatesQuery.refetch();
                  }}
                >
                  刷新配置
                </Button>
              }
            />
          )}

          {gatesQuery.data.canManageGates && (
            <div className="eval-gate-add-row">
              <Select
                aria-label="选择门槛评测集"
                placeholder="选择未归档评测集"
                style={{ minWidth: 220, flex: 1 }}
                virtual={false}
                value={newSuiteId}
                options={availableSuites.map((item) => ({
                  value: item.suiteId,
                  label: `${item.name} (v${item.contentVersion})`,
                }))}
                onChange={setNewSuiteId}
              />
              <InputNumber
                aria-label="新门槛最低通过率"
                min={0}
                max={100}
                step={1}
                suffix="%"
                value={newPercent}
                onChange={(value) => setNewPercent(value ?? 0)}
              />
              <Select
                aria-label="新门槛模式"
                value={newMode}
                style={{ width: 130 }}
                options={[
                  { value: "block", label: "阻断发布" },
                  { value: "warn", label: "仅告警" },
                ]}
                onChange={(value) => setNewMode(value as "block" | "warn")}
              />
              <Button disabled={!newSuiteId} onClick={addRule}>
                + 添加门槛规则
              </Button>
            </div>
          )}

          {activeRules.length === 0 ? (
            <Empty description="尚未配置发布门槛规则" />
          ) : (
            <div className="eval-redesign-table-wrap">
              <table className="eval-redesign-table">
                <thead>
                  <tr>
                    <th>独立评测集</th>
                    <th>最低通过率</th>
                    <th>策略模式</th>
                    {draftRevisionId && <th>当前草稿预检状态</th>}
                    <th style={{ textAlign: "right" }}>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {activeRules.map((rule) => {
                    const precheck = precheckBySuiteId.get(rule.suiteId);
                    const stateMeta = precheck ? gateStateInfo[precheck.state] : undefined;
                    return (
                      <tr key={rule.suiteId}>
                        <td>
                          <strong>{suiteNameById.get(rule.suiteId) ?? rule.suiteId}</strong>
                          <div className="eval-redesign-muted-line eval-mono">{rule.suiteId}</div>
                        </td>
                        <td>
                          {gatesQuery.data.canManageGates ? (
                            <InputNumber
                              aria-label={`最低通过率 ${rule.suiteId}`}
                              min={0}
                              max={100}
                              step={0.5}
                              suffix="%"
                              value={rule.minimumPassRateBps / 100}
                              onChange={(value) => {
                                const bps = Math.max(
                                  0,
                                  Math.min(10000, Math.round((value ?? 0) * 100)),
                                );
                                updateRules((current) =>
                                  current.map((entry) =>
                                    entry.suiteId === rule.suiteId
                                      ? { ...entry, minimumPassRateBps: bps }
                                      : entry,
                                  ),
                                );
                              }}
                            />
                          ) : (
                            <span className="eval-mono">
                              {formatBpsAsPercent(rule.minimumPassRateBps)}
                            </span>
                          )}
                        </td>
                        <td>
                          {gatesQuery.data.canManageGates ? (
                            <Select
                              aria-label={`策略模式 ${rule.suiteId}`}
                              value={rule.mode}
                              style={{ width: 124 }}
                              options={[
                                { value: "block", label: "阻断发布" },
                                { value: "warn", label: "仅告警" },
                              ]}
                              onChange={(mode) =>
                                updateRules((current) =>
                                  current.map((entry) =>
                                    entry.suiteId === rule.suiteId
                                      ? { ...entry, mode: mode as "block" | "warn" }
                                      : entry,
                                  ),
                                )
                              }
                            />
                          ) : (
                            <Tag color={rule.mode === "block" ? "error" : "warning"}>
                              {rule.mode === "block" ? "阻断发布" : "仅告警"}
                            </Tag>
                          )}
                        </td>
                        {draftRevisionId && (
                          <td>
                            {precheck && stateMeta ? (
                              <Space orientation="vertical" size={2}>
                                <Space wrap size={4}>
                                  <Tag color={stateMeta.color}>{stateMeta.label}</Tag>
                                  <Tag className="eval-mono">要求 v{precheck.suiteVersion}</Tag>
                                  {precheck.passRate !== undefined && (
                                    <span className="eval-mono">
                                      实测 {formatPassRate(precheck.passRate)}
                                    </span>
                                  )}
                                </Space>
                                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                                  {stateMeta.description}
                                </Typography.Text>
                                {precheck.batchId && (
                                  <div className="eval-redesign-muted-line eval-target-inline">
                                    <span>证据批次：</span>
                                    <RevisionLabel
                                      revisionId={draftRevisionId}
                                      info={draftRevisionInfo}
                                      fallbackStatus="draft"
                                      batchId={precheck.batchId}
                                      copyValue={precheck.batchId}
                                      copyLabel="复制批次 ID"
                                    />
                                  </div>
                                )}
                              </Space>
                            ) : (
                              <Typography.Text type="secondary">保存后刷新预检</Typography.Text>
                            )}
                          </td>
                        )}
                        <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                          <Space size={4}>
                            {onOpenSuite && (
                              <Button
                                size="small"
                                type="link"
                                onClick={() => onOpenSuite(rule.suiteId)}
                              >
                                查看矩阵
                              </Button>
                            )}
                            {onOpenLaunch && (
                              <Button
                                size="small"
                                type="link"
                                onClick={() =>
                                  onOpenLaunch(rule.suiteId, definitionId, draftRevisionId)
                                }
                              >
                                去运行
                              </Button>
                            )}
                            {gatesQuery.data.canManageGates && (
                              <Button
                                size="small"
                                type="text"
                                danger
                                onClick={() =>
                                  updateRules((current) =>
                                    current.filter((entry) => entry.suiteId !== rule.suiteId),
                                  )
                                }
                              >
                                移除
                              </Button>
                            )}
                          </Space>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Space>
      ) : null}
    </Card>
  );
}

export function AgentPublishGateModal({
  open,
  api,
  session,
  definitionId,
  revisionId,
  revisions,
  expectedGeneration,
  onAuthRevoked,
  onClose,
  onPublished,
  onOpenSuite,
  onOpenLaunch,
}: {
  readonly open: boolean;
  readonly api: EvaluationRedesignApiContract;
  readonly session?: string | undefined;
  readonly definitionId: string;
  readonly revisionId: string;
  readonly revisions?: readonly AgentRevisionSummaryItem[] | undefined;
  readonly expectedGeneration: number;
  readonly onAuthRevoked?: (() => void) | undefined;
  readonly onClose: () => void;
  readonly onPublished: (result: AdminPublishAgentRevisionWithGatesResult) => Promise<void> | void;
  readonly onOpenSuite?: ((suiteId: string) => void) | undefined;
  readonly onOpenLaunch?:
    | ((suiteId: string, definitionId: string, revisionId: string) => void)
    | undefined;
}) {
  const { session: fallbackSession } = useAgentSessionIdentity(api);
  const effectiveSession = session ?? fallbackSession;
  const [blockedRules, setBlockedRules] = useState<readonly EvaluationGateDecision[]>();
  const [submitError, setSubmitError] = useState<string>();

  const precheckQuery = useQuery({
    queryKey: agentSessionKey(effectiveSession, "publish-gate-precheck", definitionId, revisionId),
    queryFn: () => api.precheckGates(definitionId, revisionId),
    enabled: open,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });

  const suitesQuery = useQuery({
    queryKey: agentSessionKey(effectiveSession, "publish-gate-suites", definitionId),
    queryFn: () => api.listSuites({ limit: 100 }),
    enabled: open,
    staleTime: 30_000,
    gcTime: 0,
    retry: false,
  });

  const authDenied = isAuthDenied(precheckQuery.error) || isAuthDenied(suitesQuery.error);
  useLayoutEffect(() => {
    if (authDenied) onAuthRevoked?.();
  }, [authDenied, onAuthRevoked]);

  useEffect(() => {
    if (open) {
      setBlockedRules(undefined);
      setSubmitError(undefined);
    }
  }, [open]);

  const suiteNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of suitesQuery.data?.items ?? []) {
      map.set(item.suiteId, item.name);
    }
    return map;
  }, [suitesQuery.data]);

  const revisionMap = useMemo(() => buildRevisionLabelMap(revisions ?? []), [revisions]);
  const targetRevisionInfo = lookupRevisionLabel(revisionMap, definitionId, revisionId);

  const publishMutation = useMutation({
    mutationKey: agentSessionKey(effectiveSession, "publish-revision", definitionId, revisionId),
    gcTime: 0,
    mutationFn: () =>
      api.publishRevision(definitionId, revisionId, {
        expectedGeneration: precheckQuery.data?.generation ?? expectedGeneration,
      }),
    onSuccess: async (result) => {
      setBlockedRules(undefined);
      setSubmitError(undefined);
      await onPublished(result);
    },
    onError: (caught) => {
      if (isAuthDenied(caught)) {
        onAuthRevoked?.();
        return;
      }
      if (isGatesBlockedError(caught)) {
        setBlockedRules(caught.details.rules);
        setSubmitError(caught.message);
        return;
      }
      setSubmitError(caught instanceof Error ? caught.message : "发布失败，请稍后重试。");
    },
  });

  const displayedRules = blockedRules ?? precheckQuery.data?.rules ?? [];
  const decision = blockedRules ? "block" : precheckQuery.data?.decision;

  return (
    <Modal
      open={open}
      title="发布版本 · 评测门槛核验"
      width={680}
      okText={decision === "allow_with_warnings" ? "带告警确认发布" : "确认发布"}
      cancelText="取消"
      confirmLoading={publishMutation.isPending}
      onCancel={() => {
        if (!publishMutation.isPending) onClose();
      }}
      onOk={() => {
        setSubmitError(undefined);
        publishMutation.mutate();
      }}
    >
      <Space orientation="vertical" style={{ width: "100%" }} size={14}>
        <div className="eval-redesign-muted-line eval-target-inline">
          <span>待发布版本：</span>
          <RevisionLabel revisionId={revisionId} info={targetRevisionInfo} fallbackStatus="draft" />
        </div>
        <Typography.Text type="secondary">
          以下预检仅作发布前提示；最终放行、告警或阻断以服务端发布事务中的实时校验结果为准。
        </Typography.Text>

        {precheckQuery.isLoading ? (
          <Spin aria-label="正在预检发布门槛" />
        ) : precheckQuery.isError ? (
          <Alert
            type="error"
            showIcon
            title={precheckQuery.error.message}
            action={<Button onClick={() => void precheckQuery.refetch()}>重新预检</Button>}
          />
        ) : (
          <>
            {decision === "allow" && (
              <Alert
                type="success"
                showIcon
                title={
                  displayedRules.length === 0
                    ? "当前 Agent 未配置发布门槛，可直接提交发布。"
                    : "全部发布门槛规则已满足，可提交发布。"
                }
              />
            )}
            {decision === "allow_with_warnings" && (
              <Alert
                type="warning"
                showIcon
                title="存在「仅告警」规则未满足"
                description="发布不会被拦截，但未满足的告警规则将随本次发布记录在审计日志与响应结果中。"
              />
            )}
            {decision === "block" && (
              <Alert
                type="error"
                showIcon
                title={submitError ?? "存在「阻断发布」规则未满足"}
                description="请先针对最新评测集版本运行并通过对应评测集；若刚完成评测，可直接提交以服务端事务结果为准。"
              />
            )}

            {displayedRules.length > 0 && (
              <Space orientation="vertical" style={{ width: "100%" }} size={8}>
                {displayedRules.map((rule) => {
                  const meta = gateStateInfo[rule.state];
                  const rowTone =
                    rule.state === "met"
                      ? "is-met"
                      : rule.mode === "block"
                        ? "is-block"
                        : "is-warn";
                  return (
                    <div key={rule.suiteId} className={`eval-gate-check-item ${rowTone}`}>
                      <Space orientation="vertical" size={2}>
                        <Space wrap size={6}>
                          <strong>{suiteNameById.get(rule.suiteId) ?? rule.suiteId}</strong>
                          <Tag className="eval-mono">要求 v{rule.suiteVersion}</Tag>
                          <Tag color={rule.mode === "block" ? "error" : "warning"}>
                            {rule.mode === "block" ? "阻断发布" : "仅告警"}
                          </Tag>
                          <Tag color={meta.color}>{meta.label}</Tag>
                        </Space>
                        <div className="eval-redesign-muted-line eval-target-inline">
                          <span>
                            门槛 ≥ {formatBpsAsPercent(rule.minimumPassRateBps)}
                            {rule.passRate !== undefined
                              ? ` · 实测 ${formatPassRate(rule.passRate)}`
                              : " · 尚无同版完整实测"}
                          </span>
                          {rule.batchId && (
                            <>
                              <span>·</span>
                              <span>证据批次：</span>
                              <RevisionLabel
                                revisionId={revisionId}
                                info={targetRevisionInfo}
                                fallbackStatus="draft"
                                batchId={rule.batchId}
                                copyValue={rule.batchId}
                                copyLabel="复制批次 ID"
                              />
                            </>
                          )}
                        </div>
                      </Space>
                      <Space size={4}>
                        {onOpenSuite && (
                          <Button size="small" onClick={() => onOpenSuite(rule.suiteId)}>
                            矩阵
                          </Button>
                        )}
                        {onOpenLaunch && rule.state !== "met" && (
                          <Button
                            size="small"
                            type="primary"
                            ghost
                            onClick={() => onOpenLaunch(rule.suiteId, definitionId, revisionId)}
                          >
                            去评测
                          </Button>
                        )}
                      </Space>
                    </div>
                  );
                })}
              </Space>
            )}
          </>
        )}

        {submitError && !blockedRules && <Alert type="error" showIcon title={submitError} />}
      </Space>
    </Modal>
  );
}

/**
 * 展示当前 Agent 在独立评测集上的近期评测批次（基于真实 listSuites + listBatches 数据）。
 */
export function AgentRecentBatchesCard({
  api,
  session,
  definitionId,
  revisions,
  onAuthRevoked,
  onOpenSuite,
  onOpenEvaluations,
}: {
  readonly api: EvaluationRedesignApiContract;
  readonly session?: string | undefined;
  readonly definitionId: string;
  readonly revisions?: readonly AgentRevisionSummaryItem[] | undefined;
  readonly onAuthRevoked?: (() => void) | undefined;
  readonly onOpenSuite?: ((suiteId: string) => void) | undefined;
  readonly onOpenEvaluations?: ((definitionId: string) => void) | undefined;
}) {
  const { session: fallbackSession } = useAgentSessionIdentity(api);
  const effectiveSession = session ?? fallbackSession;
  const canListBatches = typeof api.listBatches === "function";
  const suitesQuery = useQuery({
    queryKey: agentSessionKey(effectiveSession, "recent-eval-suites", definitionId),
    queryFn: () => api.listSuites({ definitionId, includeArchived: true, limit: 20 }),
    enabled: typeof api.listSuites === "function",
    staleTime: 30_000,
    gcTime: 0,
    retry: false,
  });

  const suiteItems = suitesQuery.data?.items ?? [];
  const batchQueries = useQueries({
    queries: canListBatches
      ? suiteItems.slice(0, 6).map((suite) => ({
          queryKey: agentSessionKey(
            effectiveSession,
            "recent-eval-batches",
            definitionId,
            suite.suiteId,
          ),
          queryFn: () => api.listBatches(suite.suiteId, { limit: 10 }),
          staleTime: 30_000,
          gcTime: 0,
          retry: false,
        }))
      : [],
  });

  const authDenied =
    isAuthDenied(suitesQuery.error) || batchQueries.some((query) => isAuthDenied(query.error));
  useLayoutEffect(() => {
    if (authDenied) onAuthRevoked?.();
  }, [authDenied, onAuthRevoked]);

  const revisionMap = useMemo(() => buildRevisionLabelMap(revisions ?? []), [revisions]);
  const suiteNameById = useMemo(
    () => new Map(suiteItems.map((suite) => [suite.suiteId, suite.name])),
    [suiteItems],
  );

  const recentBatches = useMemo(() => {
    const collected = batchQueries.flatMap((query) => query.data?.items ?? []);
    return collected
      .filter((batch) => batch.target.definitionId === definitionId)
      .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))
      .slice(0, 10);
  }, [batchQueries, definitionId]);

  const loading = suitesQuery.isLoading || batchQueries.some((query) => query.isLoading);

  return (
    <Card
      title="近期评测批次"
      extra={
        onOpenEvaluations ? (
          <Button size="small" onClick={() => onOpenEvaluations(definitionId)}>
            前往评测中心 →
          </Button>
        ) : undefined
      }
    >
      {loading ? (
        <Spin aria-label="正在读取近期评测批次" />
      ) : recentBatches.length === 0 ? (
        <Empty description="暂无该 Agent 的近期评测批次记录" />
      ) : (
        <div className="eval-redesign-table-wrap">
          <table className="eval-redesign-table">
            <thead>
              <tr>
                <th>Agent 版本</th>
                <th>独立评测集</th>
                <th>通过率</th>
                <th>平均时延 / 批次费用</th>
                <th>完成时间</th>
                <th style={{ textAlign: "right" }}>操作</th>
              </tr>
            </thead>
            <tbody>
              {recentBatches.map((batch) => {
                const revInfo = lookupRevisionLabel(
                  revisionMap,
                  batch.target.definitionId,
                  batch.target.revisionId,
                );
                const passRate = batch.passRate;
                const passTagColor =
                  passRate === null || passRate === undefined
                    ? "default"
                    : passRate >= 0.9
                      ? "success"
                      : passRate >= 0.7
                        ? "warning"
                        : "error";
                return (
                  <tr key={batch.batchId}>
                    <td>
                      <RevisionLabel
                        revisionId={batch.target.revisionId}
                        info={revInfo}
                        fallbackStatus={batch.target.revisionStatus}
                        batchId={batch.batchId}
                      />
                    </td>
                    <td>
                      <span>{suiteNameById.get(batch.suiteId) ?? batch.suiteId}</span>{" "}
                      <span className="eval-mono eval-redesign-muted-line">
                        v{batch.suiteVersion}
                      </span>
                    </td>
                    <td>
                      <Tag color={passTagColor} className="eval-mono">
                        {passRate !== null && passRate !== undefined
                          ? `${formatPassRate(passRate)}（${batch.passedCases}/${batch.totalCases}）`
                          : `${batch.passedCases}/${batch.totalCases}`}
                      </Tag>
                    </td>
                    <td className="eval-mono">
                      {formatLatencyMs(batch.metrics.averageLatencyMs)} ·{" "}
                      {formatUsageCosts(batch.metrics.runUsage)}
                    </td>
                    <td>{formatTimestamp(batch.finishedAt ?? batch.createdAt)}</td>
                    <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                      {onOpenSuite && (
                        <Button size="small" type="link" onClick={() => onOpenSuite(batch.suiteId)}>
                          查看矩阵
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
