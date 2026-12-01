import type { EvaluationReviewerModelOption, EvaluationSuiteDetail } from "@hoox/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Input, Modal, Select, Space, Spin, Tabs, Tag, Typography } from "antd";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { EvaluationCasesPanel } from "./evaluation-cases-panel.js";
import { EvaluationMatrixPanel } from "./evaluation-matrix-panel.js";
import type {
  EvaluationRedesignAgentApiContract,
  EvaluationRedesignApiContract,
  EvaluationSuiteP2Summary,
} from "./evaluation-redesign-api.js";
import {
  evaluationRedesignKey,
  evaluationRedesignReauthorize,
  isAuthDenied,
  isContentVersionConflict,
  reviewerModelKey,
  useEvaluationSessionIdentity,
  usePurgeEvaluationSession,
} from "./evaluation-redesign-session.js";
import {
  RevisionLabel,
  lookupRevisionLabel,
  useAgentRevisionLabelMap,
} from "./evaluation-revision-labels.js";
import type { EvaluationAgentContext } from "./evaluation-suites-page.js";

export interface EvaluationSuiteDetailPageProps {
  readonly api: EvaluationRedesignApiContract;
  readonly agents: EvaluationRedesignAgentApiContract;
  readonly suiteId: string;
  /** 打开评测集默认落在结果矩阵（"runs"）。 */
  readonly defaultTab?: "runs" | "cases";
  readonly initialBatchIds?: readonly string[];
  readonly contextAgent?: EvaluationAgentContext | undefined;
  readonly contentAccess?: boolean;
  readonly onBack: () => void;
  readonly onOpenLaunch: (suiteId: string) => void;
  readonly onOpenAgent?: (definitionId: string) => void;
  readonly onOpenRun?: (tenantId: string, runId: string) => void;
  readonly onTabChange?: (tab: "runs" | "cases") => void;
}

export function EvaluationSuiteDetailPage(props: EvaluationSuiteDetailPageProps) {
  const { session, sessionToken } = useEvaluationSessionIdentity(props.api, props.contentAccess);
  return (
    <SessionSuiteDetail
      key={`${session}:${props.suiteId}`}
      session={session}
      sessionToken={sessionToken}
      {...props}
    />
  );
}

function SessionSuiteDetail({
  api,
  agents,
  suiteId,
  defaultTab = "runs",
  initialBatchIds,
  contextAgent,
  contentAccess: forcedContentAccess,
  session,
  sessionToken,
  onBack,
  onOpenLaunch,
  onOpenAgent,
  onOpenRun,
  onTabChange,
}: EvaluationSuiteDetailPageProps & {
  readonly session: string;
  readonly sessionToken: string | undefined;
}) {
  const queryClient = useQueryClient();
  const purge = usePurgeEvaluationSession(session);
  const [activeTab, setActiveTab] = useState<"runs" | "cases">(defaultTab);
  const [accessRevoked, setAccessRevoked] = useState(false);
  const [editMetaOpen, setEditMetaOpen] = useState(false);
  const [metaNotice, setMetaNotice] = useState<string>();
  const previousContentAccess = useRef<boolean | undefined>(undefined);

  const definitionsQuery = useQuery({
    queryKey: evaluationRedesignKey(session, "agents"),
    queryFn: () => agents.listAgentDefinitions(),
    staleTime: 30_000,
    enabled: !accessRevoked,
  });

  const suiteQuery = useQuery({
    ...evaluationRedesignReauthorize,
    queryKey: evaluationRedesignKey(session, "suite", suiteId),
    queryFn: () => api.getSuite(suiteId),
    enabled: !accessRevoked,
  });

  const reviewerModelsQuery = useQuery({
    ...evaluationRedesignReauthorize,
    queryKey: evaluationRedesignKey(session, "reviewer-models", suiteId),
    queryFn: () => api.listReviewerModels(),
    enabled: !accessRevoked,
  });

  const suiteConfirmed = suiteQuery.isSuccess && suiteQuery.isFetchedAfterMount;
  const modelsConfirmed = reviewerModelsQuery.isSuccess && reviewerModelsQuery.isFetchedAfterMount;
  const confirmed = suiteConfirmed && modelsConfirmed;
  const effectiveContentAccess =
    confirmed &&
    forcedContentAccess !== false &&
    suiteQuery.data.contentAccess &&
    reviewerModelsQuery.data.contentAccess;

  const accessMismatch =
    confirmed &&
    (suiteQuery.data.contentAccess !== reviewerModelsQuery.data.contentAccess ||
      (previousContentAccess.current === true && !effectiveContentAccess));

  const rejected =
    isAuthDenied(definitionsQuery.error) ||
    isAuthDenied(suiteQuery.error) ||
    isAuthDenied(reviewerModelsQuery.error) ||
    accessMismatch;

  const revokeSession = useCallback(() => {
    setAccessRevoked(true);
    setEditMetaOpen(false);
    previousContentAccess.current = undefined;
    purge();
  }, [purge]);

  useLayoutEffect(() => {
    if (rejected || accessRevoked) {
      if (!accessRevoked) setAccessRevoked(true);
      setEditMetaOpen(false);
      previousContentAccess.current = undefined;
      purge();
    } else if (confirmed) {
      previousContentAccess.current = effectiveContentAccess;
    }
  }, [rejected, accessRevoked, confirmed, effectiveContentAccess, purge]);

  const agentNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of definitionsQuery.data?.items ?? []) {
      map.set(item.definition.id, item.revision?.displayName ?? item.definition.id);
    }
    return map;
  }, [definitionsQuery.data]);

  const contextRevisionMap = useAgentRevisionLabelMap({
    agents,
    session,
    definitionIds: contextAgent?.revisionId ? [contextAgent.definitionId] : [],
  });

  if (accessRevoked || rejected) {
    return (
      <div className="eval-redesign-page">
        <div>
          <Button onClick={onBack}>返回评测集列表</Button>
        </div>
        <Alert
          type="error"
          showIcon
          title="会话失效或权限已变化，请重新登录并刷新。"
          description="为保护评测正文与受保护附件，已立即清除本地正文缓存并中止在途下载。"
        />
      </div>
    );
  }

  if (suiteQuery.isError) {
    return (
      <div className="eval-redesign-page">
        <div>
          <Button onClick={onBack}>返回评测集列表</Button>
        </div>
        <Alert
          type="error"
          showIcon
          title={suiteQuery.error.message}
          action={<Button onClick={() => void suiteQuery.refetch()}>重试</Button>}
        />
      </div>
    );
  }

  if (!confirmed) {
    return (
      <div className="eval-redesign-page">
        <div className="eval-redesign-state">
          <Spin aria-label="正在确认评测集权限与元数据" />
        </div>
      </div>
    );
  }

  const suite = suiteQuery.data;
  const reviewerModels = reviewerModelsQuery.data.contentAccess
    ? reviewerModelsQuery.data.models
    : [];
  const extendedSuite = suite as EvaluationSuiteDetail & EvaluationSuiteP2Summary;
  const sharedAgentIds = Array.isArray(extendedSuite.usedDefinitionIds)
    ? extendedSuite.usedDefinitionIds
    : suite.gateDefinitionIds;
  const contextAgentName = contextAgent
    ? (agentNameById.get(contextAgent.definitionId) ?? contextAgent.definitionId)
    : undefined;
  const contextRevisionInfo = contextAgent?.revisionId
    ? lookupRevisionLabel(contextRevisionMap, contextAgent.definitionId, contextAgent.revisionId)
    : undefined;

  return (
    <div className="eval-redesign-page">
      <div className="eval-redesign-breadcrumb">
        <Button size="small" onClick={onBack}>
          ← 返回评测集列表
        </Button>
        <Typography.Text type="secondary" className="eval-mono">
          {suite.suiteId}
        </Typography.Text>
      </div>

      {contextAgent && (
        <section className="eval-context-strip" aria-label="来源 Agent 上下文">
          <div className="eval-context-strip-copy">
            <span>来源 Agent：</span>
            <strong>{contextAgentName}</strong>
            {contextAgent.revisionId && (
              <RevisionLabel
                revisionId={contextAgent.revisionId}
                info={contextRevisionInfo}
                showCopy={false}
              />
            )}
            <span className="eval-context-strip-hint">
              · 点击「发起运行」将自动预填此目标，查看结果后可一键回详情发布
            </span>
          </div>
          {onOpenAgent && (
            <Button
              size="small"
              type="primary"
              onClick={() => onOpenAgent(contextAgent.definitionId)}
            >
              返回「{contextAgentName}」去发布 →
            </Button>
          )}
        </section>
      )}

      <div className="eval-redesign-head">
        <div>
          <div className="eval-redesign-suite-title">
            <Typography.Title level={2} style={{ margin: 0 }}>
              {suite.name}
            </Typography.Title>
            <Tag className="eval-mono">v{suite.contentVersion}</Tag>
            <Tag color={suite.status === "active" ? "success" : "default"}>
              {suite.status === "active" ? "活跃" : "已归档"}
            </Tag>
            <Tag>{suite.caseCount} 条用例</Tag>
            {sharedAgentIds.length > 0 && (
              <Tag color="blue">{sharedAgentIds.length} 个 Agent 共用</Tag>
            )}
          </div>
          {suite.description && (
            <Typography.Paragraph type="secondary" style={{ margin: "6px 0 0" }}>
              {suite.description}
            </Typography.Paragraph>
          )}
          {sharedAgentIds.length > 0 && (
            <Space wrap size={6} style={{ marginTop: 8 }}>
              <Typography.Text type="secondary">共用过的 Agent：</Typography.Text>
              {sharedAgentIds.map((id) =>
                onOpenAgent ? (
                  <Button
                    key={id}
                    size="small"
                    type="link"
                    style={{ padding: 0, height: "auto" }}
                    onClick={() => onOpenAgent(id)}
                  >
                    {agentNameById.get(id) ?? id}
                  </Button>
                ) : (
                  <Tag key={id}>{agentNameById.get(id) ?? id}</Tag>
                ),
              )}
            </Space>
          )}
        </div>
        <Space wrap>
          {suite.permissions.canWrite && suite.status === "active" && (
            <Button onClick={() => setEditMetaOpen(true)}>编辑评测集与评审配置</Button>
          )}
          {suite.permissions.canLaunch && suite.status === "active" && (
            <Button
              type="primary"
              disabled={suite.caseCount === 0}
              title={suite.caseCount === 0 ? "请先添加至少 1 条用例后再发起运行" : undefined}
              onClick={() => onOpenLaunch(suite.suiteId)}
            >
              发起运行
            </Button>
          )}
        </Space>
      </div>

      {metaNotice && (
        <Alert
          type="success"
          showIcon
          closable
          onClose={() => setMetaNotice(undefined)}
          title={metaNotice}
        />
      )}

      {!suite.contentAccess && (
        <Alert
          type="info"
          showIcon
          title="只读脱敏视图（无 run_content.read 权限）"
          description="可查看评测集结构、结果矩阵、断言判定状态与事件骨架；用例正文、导入来源、附件内容与模型评审理由已由服务端按角色脱敏。"
        />
      )}

      {suite.contentAccess && (
        <section className="eval-redesign-config-strip" aria-label="默认评审配置">
          <Space wrap size={16}>
            <span>
              <Typography.Text type="secondary">默认评审模型：</Typography.Text>
              <strong className="eval-mono">
                {suite.reviewer
                  ? `${suite.reviewer.model.providerKey} · ${suite.reviewer.model.modelId} (rev ${suite.reviewer.model.providerRevision})`
                  : "未配置（仅执行确定性断言）"}
              </strong>
            </span>
            {suite.reviewer && (
              <span>
                <Typography.Text type="secondary">评分标准：</Typography.Text>
                <span>{suite.reviewer.rubric}</span>
              </span>
            )}
          </Space>
        </section>
      )}

      <Tabs
        activeKey={activeTab}
        onChange={(key) => {
          const next = key === "cases" ? "cases" : "runs";
          setActiveTab(next);
          onTabChange?.(next);
        }}
        items={[
          {
            key: "runs",
            label: "结果矩阵",
            children: (
              <EvaluationMatrixPanel
                api={api}
                agents={agents}
                session={session}
                sessionToken={sessionToken}
                suite={suite}
                hadContentAccess={effectiveContentAccess || previousContentAccess.current === true}
                agentNameById={agentNameById}
                {...(initialBatchIds === undefined ? {} : { initialBatchIds })}
                onAccessRevoked={revokeSession}
                onOpenLaunch={() => onOpenLaunch(suite.suiteId)}
                {...(onOpenAgent ? { onOpenAgent } : {})}
                {...(onOpenRun ? { onOpenRun } : {})}
              />
            ),
          },
          {
            key: "cases",
            label: `用例 (${suite.caseCount})`,
            children: (
              <EvaluationCasesPanel
                api={api}
                session={session}
                sessionToken={sessionToken}
                suite={suite}
                hadContentAccess={effectiveContentAccess || previousContentAccess.current === true}
                onAccessRevoked={revokeSession}
                onSuiteMutated={async () => {
                  await queryClient.invalidateQueries({
                    queryKey: evaluationRedesignKey(session, "suite", suiteId),
                  });
                }}
              />
            ),
          },
        ]}
      />

      {editMetaOpen && suite.contentAccess && (
        <EditSuiteMetaModal
          api={api}
          session={session}
          suite={suite}
          models={reviewerModels}
          onClose={() => setEditMetaOpen(false)}
          onAccessRevoked={revokeSession}
          onUpdated={async (updated) => {
            setEditMetaOpen(false);
            setMetaNotice(`评测集元数据已更新至 v${updated.contentVersion}。`);
            await queryClient.invalidateQueries({
              queryKey: evaluationRedesignKey(session, "suite", suiteId),
            });
          }}
        />
      )}
    </div>
  );
}

function EditSuiteMetaModal({
  api,
  session,
  suite,
  models,
  onClose,
  onAccessRevoked,
  onUpdated,
}: {
  readonly api: EvaluationRedesignApiContract;
  readonly session: string;
  readonly suite: Extract<EvaluationSuiteDetail, { readonly contentAccess: true }>;
  readonly models: readonly EvaluationReviewerModelOption[];
  readonly onClose: () => void;
  readonly onAccessRevoked: () => void;
  readonly onUpdated: (updated: EvaluationSuiteDetail) => Promise<void>;
}) {
  const [name, setName] = useState(suite.name);
  const [description, setDescription] = useState(suite.description);
  const initialModelKey = suite.reviewer ? reviewerModelKey(suite.reviewer.model) : undefined;
  const [selectedModelKey, setSelectedModelKey] = useState<string | undefined>(initialModelKey);
  const [rubric, setRubric] = useState(suite.reviewer?.rubric ?? "");
  const [expectedVersion, setExpectedVersion] = useState(suite.contentVersion);
  const [conflictVersion, setConflictVersion] = useState<number>();
  const [error, setError] = useState<string>();

  const modelOptions = useMemo(() => {
    const entries = models.map((item) => ({
      key: reviewerModelKey(item),
      model: item as Extract<
        EvaluationSuiteDetail,
        { readonly contentAccess: true }
      >["reviewer"] extends { readonly model: infer M } | null
        ? M
        : never,
      label: `${item.providerKey} · ${item.modelId} (rev ${item.providerRevision})`,
    }));
    if (
      suite.reviewer &&
      initialModelKey !== undefined &&
      !entries.some((entry) => entry.key === initialModelKey)
    ) {
      entries.unshift({
        key: initialModelKey,
        model: suite.reviewer.model,
        label: `${suite.reviewer.model.providerKey} · ${suite.reviewer.model.modelId} (rev ${suite.reviewer.model.providerRevision} · 当前已配置)`,
      });
    }
    return entries;
  }, [models, suite.reviewer, initialModelKey]);

  const updateMutation = useMutation({
    gcTime: 0,
    mutationKey: evaluationRedesignKey(session, "update-suite-meta", suite.suiteId),
    mutationFn: () => {
      const trimmedName = name.trim();
      if (!trimmedName) throw new Error("评测集名称不能为空");
      const matchedModel = modelOptions.find((item) => item.key === selectedModelKey)?.model;
      if (matchedModel && rubric.trim().length === 0) {
        throw new Error("配置评审模型时请填写评分标准");
      }
      return api.updateSuite(suite.suiteId, {
        expectedContentVersion: expectedVersion,
        changes: {
          name: trimmedName,
          description: description.trim(),
          reviewer: matchedModel ? { model: matchedModel, rubric: rubric.trim() } : null,
        },
      });
    },
    onSuccess: async (updated) => {
      await onUpdated(updated);
    },
    onError: (caught) => {
      if (isAuthDenied(caught)) {
        onAccessRevoked();
        return;
      }
      if (isContentVersionConflict(caught)) {
        setConflictVersion(caught.details.currentContentVersion);
        setError(caught.message);
        return;
      }
      setError(caught instanceof Error ? caught.message : "更新评测集失败");
    },
  });

  return (
    <Modal
      open
      title="编辑评测集与默认评审配置"
      okText="保存更新"
      cancelText="取消"
      confirmLoading={updateMutation.isPending}
      onCancel={() => {
        if (!updateMutation.isPending) onClose();
      }}
      onOk={() => {
        setError(undefined);
        updateMutation.mutate();
      }}
    >
      <Space orientation="vertical" style={{ width: "100%" }} size={12}>
        <div className="eval-field">
          <span>评测集名称</span>
          <Input
            aria-label="编辑评测集名称"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div className="eval-field">
          <span>用途说明</span>
          <Input.TextArea
            aria-label="编辑评测集说明"
            rows={3}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
        </div>
        <div className="eval-field">
          <span>默认评审模型</span>
          <Select
            aria-label="编辑评审模型"
            allowClear
            placeholder="不配置评审模型"
            value={selectedModelKey}
            onChange={setSelectedModelKey}
            options={modelOptions.map((item) => ({
              value: item.key,
              label: item.label,
            }))}
          />
        </div>
        {selectedModelKey && (
          <div className="eval-field">
            <span>通用评分标准</span>
            <Input.TextArea
              aria-label="编辑评分标准"
              rows={3}
              value={rubric}
              onChange={(event) => setRubric(event.target.value)}
            />
          </div>
        )}
        {conflictVersion !== undefined && (
          <Alert
            type="warning"
            showIcon
            title={`版本冲突：服务端已更新至 v${conflictVersion}`}
            description="当前输入已保留。请确认版本更新后点击下方按钮刷新预期版本再提交。"
            action={
              <Button
                size="small"
                onClick={async () => {
                  const latest = await api.getSuite(suite.suiteId);
                  setExpectedVersion(latest.contentVersion);
                  setConflictVersion(undefined);
                  setError(undefined);
                }}
              >
                同步最新版本 v{conflictVersion}
              </Button>
            }
          />
        )}
        {error && conflictVersion === undefined && <Alert type="error" showIcon title={error} />}
      </Space>
    </Modal>
  );
}
