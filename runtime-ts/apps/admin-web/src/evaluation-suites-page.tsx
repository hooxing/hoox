import type { EvaluationReviewerModelOption, EvaluationSuiteSummary } from "@hoox/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Checkbox,
  Empty,
  Input,
  Modal,
  Select,
  Space,
  Spin,
  Tag,
  Typography,
} from "antd";
import { useEffect, useMemo, useState } from "react";
import type {
  EvaluationRedesignAgentApiContract,
  EvaluationRedesignApiContract,
  EvaluationSuiteP2Summary,
} from "./evaluation-redesign-api.js";
import {
  batchStatusLabels,
  evaluationRedesignKey,
  evaluationRedesignReauthorize,
  formatPassRate,
  formatTimestamp,
  isAuthDenied,
  isContentVersionConflict,
  isSuiteInUseConflict,
  reviewerModelKey,
  useEvaluationSessionIdentity,
  usePurgeEvaluationSession,
} from "./evaluation-redesign-session.js";
import {
  RevisionLabel,
  lookupRevisionLabel,
  useAgentRevisionLabelMap,
} from "./evaluation-revision-labels.js";

export interface EvaluationAgentContext {
  readonly definitionId: string;
  readonly revisionId?: string | undefined;
}

export interface EvaluationSuitesPageProps {
  readonly api: EvaluationRedesignApiContract;
  readonly agents: EvaluationRedesignAgentApiContract;
  readonly initialDefinitionId?: string;
  readonly initialRevisionId?: string;
  readonly initialIncludeArchived?: boolean;
  readonly contentAccess?: boolean;
  readonly onOpenSuite: (
    suiteId: string,
    tab?: "runs" | "cases",
    context?: EvaluationAgentContext,
  ) => void;
  readonly onOpenLaunch: (suiteId?: string, context?: EvaluationAgentContext) => void;
  readonly onOpenAgent?: (definitionId: string) => void;
}

function resolveSharedAgentIds(suite: EvaluationSuiteSummary): readonly string[] {
  const extended = suite as EvaluationSuiteSummary & EvaluationSuiteP2Summary;
  if (Array.isArray(extended.usedDefinitionIds)) {
    return extended.usedDefinitionIds;
  }
  const unique = new Set<string>(suite.gateDefinitionIds);
  if (suite.recentBatch?.target.definitionId) {
    unique.add(suite.recentBatch.target.definitionId);
  }
  return [...unique];
}

export function EvaluationSuitesPage(props: EvaluationSuitesPageProps) {
  const { session } = useEvaluationSessionIdentity(props.api, props.contentAccess);
  return <SessionSuitesPage key={session} session={session} {...props} />;
}

function SessionSuitesPage({
  api,
  agents,
  initialDefinitionId,
  initialRevisionId,
  initialIncludeArchived,
  session,
  onOpenSuite,
  onOpenLaunch,
  onOpenAgent,
}: EvaluationSuitesPageProps & { readonly session: string }) {
  const queryClient = useQueryClient();
  const purge = usePurgeEvaluationSession(session);
  const [search, setSearch] = useState("");
  const [definitionId, setDefinitionId] = useState<string | undefined>(initialDefinitionId);
  const [contextAgent, setContextAgent] = useState<EvaluationAgentContext | undefined>(() =>
    initialDefinitionId
      ? {
          definitionId: initialDefinitionId,
          ...(initialRevisionId ? { revisionId: initialRevisionId } : {}),
        }
      : undefined,
  );
  const [includeArchived, setIncludeArchived] = useState(initialIncludeArchived === true);
  const [cursorHistory, setCursorHistory] = useState<(string | undefined)[]>([undefined]);
  const [createOpen, setCreateOpen] = useState(false);
  const [archiveTarget, setArchiveTarget] = useState<EvaluationSuiteSummary>();
  const [archiveError, setArchiveError] = useState<{
    readonly message: string;
    readonly definitionIds?: readonly string[];
  }>();
  const [notice, setNotice] = useState<string>();

  const currentCursor = cursorHistory[cursorHistory.length - 1];

  const resetPagination = () => setCursorHistory([undefined]);

  const definitionsQuery = useQuery({
    queryKey: evaluationRedesignKey(session, "agents"),
    queryFn: () => agents.listAgentDefinitions(),
    staleTime: 30_000,
  });

  const suitesQuery = useQuery({
    queryKey: evaluationRedesignKey(
      session,
      "suites",
      search.trim(),
      definitionId ?? "",
      includeArchived,
      currentCursor ?? "",
    ),
    queryFn: () =>
      api.listSuites({
        ...(search.trim() ? { search: search.trim() } : {}),
        ...(definitionId ? { definitionId } : {}),
        ...(includeArchived ? { includeArchived: true } : {}),
        ...(currentCursor ? { cursor: currentCursor } : {}),
        limit: 50,
      }),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });

  const reviewerModelsQuery = useQuery({
    ...evaluationRedesignReauthorize,
    queryKey: evaluationRedesignKey(session, "reviewer-models-create"),
    queryFn: () => api.listReviewerModels(),
    enabled: createOpen,
  });

  useEffect(() => {
    if (isAuthDenied(suitesQuery.error) || isAuthDenied(reviewerModelsQuery.error)) {
      setCreateOpen(false);
      setArchiveTarget(undefined);
      purge();
    }
  }, [suitesQuery.error, reviewerModelsQuery.error, purge]);

  const agentNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of definitionsQuery.data?.items ?? []) {
      map.set(item.definition.id, item.revision?.displayName ?? item.definition.id);
    }
    return map;
  }, [definitionsQuery.data]);

  const archiveMutation = useMutation({
    gcTime: 0,
    mutationKey: evaluationRedesignKey(session, "archive-suite"),
    mutationFn: (suite: EvaluationSuiteSummary) =>
      api.archiveSuite(suite.suiteId, suite.contentVersion),
    onSuccess: async (result) => {
      setArchiveTarget(undefined);
      setArchiveError(undefined);
      setNotice(`已归档评测集（v${result.contentVersion}），历史运行记录保留只读可查。`);
      await queryClient.invalidateQueries({
        queryKey: evaluationRedesignKey(session, "suites"),
      });
    },
    onError: (caught) => {
      if (isSuiteInUseConflict(caught)) {
        setArchiveError({
          message: caught.message,
          definitionIds: caught.details.definitionIds,
        });
        return;
      }
      if (isContentVersionConflict(caught)) {
        setArchiveError({
          message: `${caught.message} 请刷新列表后重试归档。`,
        });
        return;
      }
      setArchiveError({
        message: caught instanceof Error ? caught.message : "归档评测集失败，请重试。",
      });
    },
  });

  const items = suitesQuery.data?.items ?? [];
  const revisionMap = useAgentRevisionLabelMap({
    agents,
    session,
    definitionIds: [
      ...items.map((suite) => suite.recentBatch?.target.definitionId),
      contextAgent?.definitionId,
    ],
  });
  const canCreate = suitesQuery.data?.canCreate === true;
  const activeCount = items.filter((item) => item.status === "active").length;
  const totalCaseCount = items.reduce((sum, item) => sum + item.caseCount, 0);
  const contextAgentName = contextAgent
    ? (agentNameById.get(contextAgent.definitionId) ?? contextAgent.definitionId)
    : undefined;
  const contextRevisionInfo = contextAgent?.revisionId
    ? lookupRevisionLabel(revisionMap, contextAgent.definitionId, contextAgent.revisionId)
    : undefined;

  return (
    <div className="eval-redesign-page">
      <div className="eval-redesign-head">
        <div>
          <Typography.Title level={2} style={{ margin: 0 }}>
            评测集
          </Typography.Title>
          <Typography.Text type="secondary">
            评测集独立于 Agent 维护，多个 Agent 可共用同一套评测集；运行结果归属各自 Agent 与版本。
          </Typography.Text>
        </div>
        <Space wrap>
          {canCreate && (
            <>
              <Button onClick={() => onOpenLaunch(undefined, contextAgent)}>发起运行</Button>
              <Button type="primary" onClick={() => setCreateOpen(true)}>
                新建评测集
              </Button>
            </>
          )}
        </Space>
      </div>

      {contextAgent && (
        <section className="eval-context-strip" aria-label="来源 Agent 上下文">
          <div className="eval-context-strip-copy">
            <span>当前上下文 Agent：</span>
            <strong>{contextAgentName}</strong>
            {contextAgent.revisionId && (
              <RevisionLabel
                revisionId={contextAgent.revisionId}
                info={contextRevisionInfo}
                showCopy={false}
              />
            )}
            <span className="eval-context-strip-hint">
              · 进入任意评测集发起运行时将自动预选此目标，评完可一键返回发布
            </span>
          </div>
          <Space wrap size={8}>
            {onOpenAgent && (
              <Button
                size="small"
                type="primary"
                onClick={() => onOpenAgent(contextAgent.definitionId)}
              >
                返回 Agent 去发布 →
              </Button>
            )}
            <Button
              size="small"
              onClick={() => {
                setContextAgent(undefined);
                setDefinitionId(undefined);
                resetPagination();
              }}
            >
              清除上下文
            </Button>
          </Space>
        </section>
      )}

      {notice && (
        <Alert
          type="success"
          showIcon
          closable
          onClose={() => setNotice(undefined)}
          title={notice}
        />
      )}

      <section className="eval-redesign-stats" aria-label="评测集概览">
        <div className="eval-redesign-stat-card">
          <span className="eval-redesign-stat-label">本页评测集</span>
          <strong className="eval-redesign-stat-value">{items.length}</strong>
          <span className="eval-redesign-stat-sub">活跃 {activeCount} 个</span>
        </div>
        <div className="eval-redesign-stat-card">
          <span className="eval-redesign-stat-label">可复用验证用例</span>
          <strong className="eval-redesign-stat-value">{totalCaseCount}</strong>
          <span className="eval-redesign-stat-sub">点击评测集进入多版本结果矩阵</span>
        </div>
      </section>

      <section className="eval-redesign-panel">
        <div className="eval-redesign-toolbar">
          <Space wrap className="eval-redesign-toolbar-group">
            <Input
              aria-label="搜索评测集"
              placeholder="搜索评测集名称或说明"
              allowClear
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                resetPagination();
              }}
              style={{ width: 240 }}
            />
            <Select
              aria-label="按运行过的 Agent 筛选"
              placeholder="全部 Agent 的评测集"
              allowClear
              showSearch={{ optionFilterProp: "label" }}
              virtual={false}
              value={definitionId}
              onChange={(value) => {
                setDefinitionId(value);
                resetPagination();
              }}
              style={{ width: 220 }}
              options={(definitionsQuery.data?.items ?? []).map(({ definition, revision }) => ({
                value: definition.id,
                label: revision?.displayName ?? definition.id,
              }))}
            />
            <Checkbox
              checked={includeArchived}
              onChange={(event) => {
                setIncludeArchived(event.target.checked);
                resetPagination();
              }}
            >
              显示已归档
            </Checkbox>
          </Space>
          <Button onClick={() => void suitesQuery.refetch()} loading={suitesQuery.isFetching}>
            刷新
          </Button>
        </div>

        {suitesQuery.isError ? (
          <div className="eval-redesign-state">
            <Alert
              type="error"
              showIcon
              title={
                isAuthDenied(suitesQuery.error)
                  ? "会话失效或当前账号无权限查看评测集。"
                  : suitesQuery.error.message
              }
              action={<Button onClick={() => void suitesQuery.refetch()}>重试</Button>}
            />
          </div>
        ) : suitesQuery.isLoading ? (
          <div className="eval-redesign-state">
            <Spin aria-label="正在加载评测集" />
          </div>
        ) : items.length === 0 ? (
          <div className="eval-redesign-state">
            <Empty description="暂无符合条件的评测集" />
          </div>
        ) : (
          <div className="eval-redesign-table-wrap">
            <table className="eval-redesign-table">
              <thead>
                <tr>
                  <th>评测集</th>
                  <th>用例数</th>
                  <th>共用过的 Agent</th>
                  <th>最近评测结果</th>
                  <th>更新时间</th>
                  <th style={{ textAlign: "right" }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {items.map((suite) => {
                  const recent = suite.recentBatch;
                  const sharedAgentIds = resolveSharedAgentIds(suite);
                  return (
                    <tr key={suite.suiteId}>
                      <td>
                        <div className="eval-redesign-suite-title">
                          <button
                            type="button"
                            className="eval-redesign-link-btn"
                            onClick={() => onOpenSuite(suite.suiteId, "runs", contextAgent)}
                          >
                            {suite.name}
                          </button>
                          <Tag className="eval-mono">v{suite.contentVersion}</Tag>
                          {suite.status === "archived" && <Tag>已归档</Tag>}
                        </div>
                        {suite.description && (
                          <div className="eval-redesign-muted-line">{suite.description}</div>
                        )}
                      </td>
                      <td className="eval-mono">{suite.caseCount}</td>
                      <td>
                        {sharedAgentIds.length === 0 ? (
                          <Typography.Text type="secondary">尚无 Agent 运行记录</Typography.Text>
                        ) : (
                          <Space wrap size={4}>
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
                      </td>
                      <td>
                        {recent ? (
                          <div className="eval-redesign-recent-batch">
                            <Space size={6} wrap>
                              <Tag
                                color={
                                  recent.status === "completed"
                                    ? "success"
                                    : recent.status === "failed"
                                      ? "error"
                                      : recent.status === "running" || recent.status === "queued"
                                        ? "processing"
                                        : "default"
                                }
                              >
                                {batchStatusLabels[recent.status]}
                              </Tag>
                              <strong className="eval-mono">
                                {formatPassRate(recent.passRate)}
                              </strong>
                            </Space>
                            <div className="eval-redesign-muted-line eval-target-inline">
                              <span>
                                {agentNameById.get(recent.target.definitionId) ??
                                  recent.target.definitionId}
                              </span>
                              <span>·</span>
                              <RevisionLabel
                                revisionId={recent.target.revisionId}
                                info={lookupRevisionLabel(
                                  revisionMap,
                                  recent.target.definitionId,
                                  recent.target.revisionId,
                                )}
                                fallbackStatus={recent.target.revisionStatus}
                                batchId={recent.batchId}
                              />
                            </div>
                          </div>
                        ) : (
                          <Typography.Text type="secondary">尚无运行记录</Typography.Text>
                        )}
                      </td>
                      <td className="eval-mono">{formatTimestamp(suite.updatedAt)}</td>
                      <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                        <Space size={4}>
                          <Button
                            size="small"
                            type="link"
                            onClick={() => onOpenSuite(suite.suiteId, "runs", contextAgent)}
                          >
                            结果矩阵
                          </Button>
                          <Button
                            size="small"
                            type="link"
                            onClick={() => onOpenSuite(suite.suiteId, "cases", contextAgent)}
                          >
                            用例
                          </Button>
                          {canCreate && suite.status === "active" && (
                            <Button
                              size="small"
                              type="link"
                              disabled={suite.caseCount === 0}
                              title={suite.caseCount === 0 ? "请先添加用例后再发起运行" : undefined}
                              onClick={() => onOpenLaunch(suite.suiteId, contextAgent)}
                            >
                              发起运行
                            </Button>
                          )}
                          {canCreate && suite.status === "active" && (
                            <Button
                              size="small"
                              type="text"
                              danger
                              onClick={() => {
                                setArchiveError(undefined);
                                setArchiveTarget(suite);
                              }}
                            >
                              归档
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

        {(cursorHistory.length > 1 || suitesQuery.data?.nextCursor) && (
          <div className="eval-redesign-footer">
            <Button
              disabled={cursorHistory.length <= 1 || suitesQuery.isFetching}
              onClick={() => setCursorHistory((prev) => prev.slice(0, -1))}
            >
              上一页
            </Button>
            <Button
              disabled={!suitesQuery.data?.nextCursor || suitesQuery.isFetching}
              onClick={() => {
                const next = suitesQuery.data?.nextCursor;
                if (next) setCursorHistory((prev) => [...prev, next]);
              }}
            >
              下一页
            </Button>
          </div>
        )}
      </section>

      {createOpen && (
        <CreateSuiteModal
          api={api}
          session={session}
          models={
            reviewerModelsQuery.data?.contentAccess ? reviewerModelsQuery.data.models : undefined
          }
          onClose={() => setCreateOpen(false)}
          onCreated={async (suiteId) => {
            setCreateOpen(false);
            await queryClient.invalidateQueries({
              queryKey: evaluationRedesignKey(session, "suites"),
            });
            onOpenSuite(suiteId, "cases", contextAgent);
          }}
        />
      )}

      {archiveTarget && (
        <Modal
          open
          title={`归档评测集：${archiveTarget.name}`}
          okText="确认归档"
          cancelText="取消"
          okButtonProps={{ danger: true }}
          confirmLoading={archiveMutation.isPending}
          onCancel={() => {
            if (!archiveMutation.isPending) {
              setArchiveTarget(undefined);
              setArchiveError(undefined);
            }
          }}
          onOk={() => archiveMutation.mutate(archiveTarget)}
        >
          <Space orientation="vertical" style={{ width: "100%" }} size={12}>
            <Typography.Paragraph style={{ margin: 0 }}>
              归档后该评测集变为只读，历史运行与结果矩阵仍可查看，但不可编辑或发起新运行。归档将校验当前内容版本{" "}
              <code className="eval-mono">v{archiveTarget.contentVersion}</code>。
            </Typography.Paragraph>
            {archiveError && (
              <Alert
                type="error"
                showIcon
                title={archiveError.message}
                description={
                  archiveError.definitionIds && archiveError.definitionIds.length > 0 ? (
                    <div>
                      仍引用该评测集的 Agent：
                      {archiveError.definitionIds
                        .map((id) => `${agentNameById.get(id) ?? id} (${id})`)
                        .join("、")}
                    </div>
                  ) : undefined
                }
              />
            )}
          </Space>
        </Modal>
      )}
    </div>
  );
}

function CreateSuiteModal({
  api,
  session,
  models,
  onClose,
  onCreated,
}: {
  readonly api: EvaluationRedesignApiContract;
  readonly session: string;
  readonly models: readonly EvaluationReviewerModelOption[] | undefined;
  readonly onClose: () => void;
  readonly onCreated: (suiteId: string) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [selectedModelKey, setSelectedModelKey] = useState<string>();
  const [rubric, setRubric] = useState("");
  const [error, setError] = useState<string>();

  const createMutation = useMutation({
    gcTime: 0,
    mutationKey: evaluationRedesignKey(session, "create-suite"),
    mutationFn: () => {
      const trimmedName = name.trim();
      if (!trimmedName) throw new Error("请填写评测集名称");
      const matchedModel = models?.find((item) => reviewerModelKey(item) === selectedModelKey);
      if (matchedModel && rubric.trim().length === 0) {
        throw new Error("配置评审模型时请填写评分标准");
      }
      return api.createSuite({
        name: trimmedName,
        description: description.trim(),
        ...(matchedModel ? { reviewer: { model: matchedModel, rubric: rubric.trim() } } : {}),
      });
    },
    onSuccess: async (created) => {
      await onCreated(created.suiteId);
    },
    onError: (caught) => {
      setError(caught instanceof Error ? caught.message : "创建评测集失败，请重试。");
    },
  });

  return (
    <Modal
      open
      title="新建评测集"
      okText="创建并进入用例"
      cancelText="取消"
      confirmLoading={createMutation.isPending}
      onCancel={() => {
        if (!createMutation.isPending) onClose();
      }}
      onOk={() => {
        setError(undefined);
        createMutation.mutate();
      }}
    >
      <Space orientation="vertical" style={{ width: "100%" }} size={12}>
        <div className="eval-field">
          <span>评测集名称</span>
          <Input
            aria-label="新评测集名称"
            placeholder="例如：售后退款核心回归集"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div className="eval-field">
          <span>用途说明</span>
          <Input.TextArea
            aria-label="新评测集说明"
            rows={3}
            placeholder="描述该评测集覆盖的业务场景与质量要求"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
        </div>
        {models && (
          <>
            <div className="eval-field">
              <span>默认评审模型（可选）</span>
              <Select
                aria-label="新评测集评审模型"
                allowClear
                placeholder="仅含模型评分断言时需要配置"
                value={selectedModelKey}
                onChange={setSelectedModelKey}
                options={models.map((item) => ({
                  value: reviewerModelKey(item),
                  label: `${item.providerKey} · ${item.modelId} (rev ${item.providerRevision})`,
                }))}
              />
            </div>
            {selectedModelKey && (
              <div className="eval-field">
                <span>通用评分标准</span>
                <Input.TextArea
                  aria-label="新评测集评分标准"
                  rows={3}
                  placeholder="说明评审模型打分依据与红线规则"
                  value={rubric}
                  onChange={(event) => setRubric(event.target.value)}
                />
              </div>
            )}
          </>
        )}
        {error && <Alert type="error" showIcon title={error} />}
      </Space>
    </Modal>
  );
}
