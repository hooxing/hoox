import type { EvaluationRunSummary, EvaluationSuite } from "@hoox/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Card, Input, Select, Space, Spin, Tag, Typography } from "antd";
import { useNavigate } from "react-router-dom";
import { useEffect, useState } from "react";
import { readAdminSessionGeneration } from "./admin-session.js";
import type { AdminControlApi, AgentDefinitionApiContract } from "./control-api.js";
import { EvaluationThreadImportModal } from "./evaluation-thread-import-modal.js";

const apiInstanceIds = new WeakMap<object, number>();
let nextApiInstanceId = 1;

function evaluationQueryScope(api: object, contentAccess: boolean | undefined) {
  let apiId = apiInstanceIds.get(api);
  if (apiId === undefined) {
    apiId = nextApiInstanceId;
    nextApiInstanceId += 1;
    apiInstanceIds.set(api, apiId);
  }
  return [apiId, readAdminSessionGeneration(), contentAccess ?? "server"] as const;
}

const emptySuite = (definitionId: string): EvaluationSuite => ({
  id: `eval_${crypto.randomUUID().replaceAll("-", "")}`,
  definitionId,
  name: "新评测集",
  description: "",
  cases: [
    {
      id: `case_${crypto.randomUUID().replaceAll("-", "")}`,
      name: "新用例",
      inputText: "",
      attachments: [],
      assertions: [{ kind: "text_contains", value: "" }],
    },
  ],
});

function assertionKey(
  assertions: EvaluationSuite["cases"][number]["assertions"],
  assertion: EvaluationSuite["cases"][number]["assertions"][number],
): string {
  const index = assertions.indexOf(assertion);
  const sameKindBefore = assertions
    .slice(0, index)
    .filter((item) => item.kind === assertion.kind).length;
  return `${assertion.kind}-${sameKindBefore}`;
}

export function EvaluationsPage({
  agents,
  api,
  contentAccess,
}: {
  readonly agents: AgentDefinitionApiContract;
  readonly api: AdminControlApi;
  readonly contentAccess?: boolean;
}) {
  const queryClient = useQueryClient();
  const queryScope = evaluationQueryScope(api, contentAccess);
  const [definitionId, setDefinitionId] = useState("");
  const [suite, setSuite] = useState<EvaluationSuite>();
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [attachmentError, setAttachmentError] = useState<string>();
  const definitions = useQuery({
    queryKey: ["admin-agent-definitions", ...queryScope],
    queryFn: () => agents.listAgentDefinitions(),
  });
  const suites = useQuery({
    queryKey: ["admin-evaluation-suites", definitionId, ...queryScope],
    queryFn: () => api.listEvaluationSuites(definitionId),
    enabled: definitionId !== "",
    staleTime: 0,
    gcTime: 0,
  });
  const checkImportAccess = api.checkEvaluationImportAccess;
  const importAccess = useQuery({
    queryKey: ["admin-evaluation-import-access", definitionId, ...queryScope],
    queryFn: () =>
      checkImportAccess
        ? checkImportAccess(definitionId)
        : Promise.resolve({ contentAccess: contentAccess === true }),
    enabled: definitionId !== "" && checkImportAccess !== undefined && contentAccess !== false,
    staleTime: 0,
    gcTime: 0,
  });
  const save = useMutation({
    mutationFn: (value: EvaluationSuite) => api.saveEvaluationSuite(value),
    onSuccess: async (_result, value) =>
      queryClient.invalidateQueries({ queryKey: ["admin-evaluation-suites", value.definitionId] }),
  });
  const agentsList = definitions.data?.items ?? [];
  const suiteContentDenied = (suites.data ?? []).some((item) => item.contentAccess === false);
  const canImportFromThread =
    contentAccess !== false &&
    !suiteContentDenied &&
    !importAccess.isError &&
    (checkImportAccess !== undefined
      ? importAccess.isSuccess && importAccess.data.contentAccess === true
      : contentAccess === true);
  useEffect(() => {
    if (!canImportFromThread && importModalOpen) {
      setImportModalOpen(false);
    }
  }, [canImportFromThread, importModalOpen]);
  useEffect(() => {
    if (!suite) return;
    const accessRevoked =
      contentAccess === false ||
      importAccess.isError ||
      importAccess.data?.contentAccess === false ||
      suiteContentDenied;
    if (!accessRevoked) return;
    const matched = suites.data?.find((item) => item.id === suite.id);
    setSuite(matched?.contentAccess === false ? matched : undefined);
  }, [
    contentAccess,
    importAccess.data?.contentAccess,
    importAccess.isError,
    suite,
    suiteContentDenied,
    suites.data,
  ]);
  if (definitions.isLoading) return <Spin aria-label="正在读取 Agent" />;
  if (definitions.isError) return <Alert type="error" title="读取 Agent 失败，请重试。" />;
  return (
    <Space direction="vertical" size="large" style={{ width: "100%" }}>
      <Typography.Paragraph>
        评测集用于验证同一 Agent 的不同
        Revision。每个用例包含输入和可视化断言；评测运行与结果对比可在此查看，支持从真实
        Thread（normal / api）导入并持有受保护附件副本。模型评审尚未启用。
      </Typography.Paragraph>
      <Select
        aria-label="选择 Agent"
        placeholder="选择 Agent"
        style={{ width: "100%", maxWidth: 360 }}
        showSearch={{ optionFilterProp: "label" }}
        virtual={false}
        value={definitionId || undefined}
        options={agentsList.map(({ definition, revision }) => ({
          value: definition.id,
          label: `${revision?.displayName ?? definition.id}${definition.status === "draft" ? "（草稿）" : ""}`,
        }))}
        onChange={(value) => {
          setDefinitionId(value ?? "");
          setSuite(undefined);
        }}
      />
      {definitionId && (
        <>
          {suites.isLoading ? (
            <Spin />
          ) : suites.isError ? (
            <Alert type="error" title="评测集读取失败。" />
          ) : (
            <Space wrap>
              {(suites.data ?? []).map((item) => (
                <Button key={item.id} onClick={() => setSuite(item)}>
                  {item.name}
                </Button>
              ))}
              <Button type="primary" onClick={() => setSuite(emptySuite(definitionId))}>
                新建评测集
              </Button>
              <Button disabled={!canImportFromThread} onClick={() => setImportModalOpen(true)}>
                从真实对话导入
              </Button>
              {!canImportFromThread && (
                <Typography.Text type="secondary">
                  {importAccess.isError
                    ? "正文访问权限校验失败，已禁用从真实对话导入"
                    : checkImportAccess !== undefined &&
                        importAccess.isLoading &&
                        contentAccess !== false &&
                        !suiteContentDenied
                      ? "正在确认正文访问权限…"
                      : "无正文访问权限（需具备 run_content.read 的 admin 角色），不能从真实对话导入"}
                </Typography.Text>
              )}
            </Space>
          )}
          <EvaluationRunsPanel
            key={definitionId}
            definitionId={definitionId}
            suite={suite}
            agents={agents}
            api={api}
            queryScope={queryScope}
            canReadDetails={canImportFromThread}
          />
          {suite && (
            <Card title="评测集与用例">
              <Space direction="vertical" style={{ width: "100%" }}>
                <Input
                  aria-label="评测集名称"
                  value={suite.name}
                  onChange={(event) => setSuite({ ...suite, name: event.target.value })}
                />
                <Input.TextArea
                  aria-label="评测集用途说明"
                  value={suite.description}
                  onChange={(event) => setSuite({ ...suite, description: event.target.value })}
                />
                <Select
                  aria-label="评审模型"
                  allowClear
                  placeholder="选择评审模型（可选）"
                  value={
                    suite.reviewerModel === undefined
                      ? undefined
                      : JSON.stringify(suite.reviewerModel)
                  }
                  options={(definitions.data?.pinnedModelOptions ?? []).map((model) => ({
                    value: JSON.stringify(model),
                    label: `${model.providerKey} · ${model.modelId}`,
                  }))}
                  onChange={(value) => {
                    if (value === undefined) {
                      const {
                        reviewerModel: _model,
                        reviewerRubric: _rubric,
                        ...withoutReview
                      } = suite;
                      setSuite(withoutReview);
                      return;
                    }
                    const reviewerModel = definitions.data?.pinnedModelOptions.find(
                      (model) => JSON.stringify(model) === value,
                    );
                    if (reviewerModel) {
                      setSuite({
                        ...suite,
                        reviewerModel,
                        reviewerRubric: suite.reviewerRubric ?? "",
                      });
                    }
                  }}
                />
                {suite.reviewerModel && (
                  <Input.TextArea
                    aria-label="评分标准"
                    value={suite.reviewerRubric ?? ""}
                    onChange={(event) => setSuite({ ...suite, reviewerRubric: event.target.value })}
                  />
                )}
                {suite.cases.map((testCase, index) => {
                  const isRedactedImportedCase =
                    suite.contentAccess === false &&
                    (testCase.name === "[已脱敏导入用例]" || testCase.source !== undefined);
                  return (
                    <Card
                      key={testCase.id}
                      size="small"
                      title={`用例 ${index + 1}`}
                      extra={
                        suite.contentAccess !== false ? (
                          <Button
                            size="small"
                            danger
                            onClick={() =>
                              setSuite({
                                ...suite,
                                cases: suite.cases.filter(
                                  (_item, itemIndex) => itemIndex !== index,
                                ),
                              })
                            }
                          >
                            删除用例
                          </Button>
                        ) : null
                      }
                    >
                      <Space direction="vertical" style={{ width: "100%" }}>
                        {suite.contentAccess !== false && testCase.source && (
                          <Tag color="cyan">
                            导入来源：{testCase.source.origin} · Thread {testCase.source.threadId} ·
                            Run {testCase.source.runId}
                          </Tag>
                        )}
                        <Input
                          aria-label="用例名称"
                          disabled={isRedactedImportedCase}
                          value={testCase.name}
                          onChange={(event) =>
                            setSuite({
                              ...suite,
                              cases: suite.cases.map((item, itemIndex) =>
                                itemIndex === index ? { ...item, name: event.target.value } : item,
                              ),
                            })
                          }
                        />
                        {suite.contentAccess === false ? (
                          <Typography.Text type="secondary">
                            无正文访问权限，输入与附件内容已隐藏
                          </Typography.Text>
                        ) : (
                          <>
                            <Input.TextArea
                              aria-label="用户输入"
                              value={testCase.inputText}
                              onChange={(event) =>
                                setSuite({
                                  ...suite,
                                  cases: suite.cases.map((item, itemIndex) =>
                                    itemIndex === index
                                      ? { ...item, inputText: event.target.value }
                                      : item,
                                  ),
                                })
                              }
                            />
                            {testCase.attachments.length > 0 && (
                              <Space wrap>
                                {testCase.attachments.map((att, attIndex) => (
                                  <Space
                                    key={
                                      att.kind === "protected_copy"
                                        ? att.copyId
                                        : att.kind === "resource"
                                          ? `${att.resourceId}:${att.versionId}`
                                          : att.artifactId
                                    }
                                    size={4}
                                  >
                                    <Tag>
                                      {att.kind === "protected_copy"
                                        ? `${att.name}（受保护副本 · ${att.sizeBytes} B）`
                                        : att.kind === "resource"
                                          ? `Resource ${att.resourceId}`
                                          : `Artifact ${att.artifactId}`}
                                    </Tag>
                                    {att.kind === "protected_copy" &&
                                      api.readEvaluationProtectedAttachment && (
                                        <Button
                                          size="small"
                                          onClick={async () => {
                                            const readAttachment =
                                              api.readEvaluationProtectedAttachment;
                                            if (!readAttachment) return;
                                            setAttachmentError(undefined);
                                            try {
                                              const blob = await readAttachment(
                                                definitionId,
                                                suite.id,
                                                testCase.id,
                                                att.copyId,
                                              );
                                              const url = URL.createObjectURL(blob);
                                              const anchor = document.createElement("a");
                                              anchor.href = url;
                                              anchor.download = att.name;
                                              anchor.click();
                                              URL.revokeObjectURL(url);
                                            } catch (caught) {
                                              setAttachmentError(
                                                caught instanceof Error
                                                  ? caught.message
                                                  : "下载受保护附件失败",
                                              );
                                            }
                                          }}
                                        >
                                          下载受保护副本
                                        </Button>
                                      )}
                                    <Button
                                      size="small"
                                      onClick={() =>
                                        setSuite({
                                          ...suite,
                                          cases: suite.cases.map((item, itemIndex) =>
                                            itemIndex === index
                                              ? {
                                                  ...item,
                                                  attachments: item.attachments.filter(
                                                    (_entry, entryIndex) => entryIndex !== attIndex,
                                                  ),
                                                }
                                              : item,
                                          ),
                                        })
                                      }
                                    >
                                      移除附件
                                    </Button>
                                  </Space>
                                ))}
                              </Space>
                            )}
                          </>
                        )}
                        {testCase.assertions.map((assertion, assertionIndex) => (
                          <Space
                            key={`${testCase.id}-${assertionKey(testCase.assertions, assertion)}`}
                          >
                            <Select
                              aria-label="断言类型"
                              disabled={isRedactedImportedCase}
                              value={assertion.kind}
                              options={[
                                { value: "text_contains", label: "回复包含文本" },
                                { value: "text_regex", label: "回复匹配正则" },
                                { value: "tool_called", label: "调用指定工具" },
                                { value: "artifact_exists", label: "产出 Artifact" },
                                { value: "model_score", label: "评审模型评分" },
                              ]}
                              onChange={(kind) =>
                                setSuite({
                                  ...suite,
                                  cases: suite.cases.map((item, itemIndex) =>
                                    itemIndex === index
                                      ? {
                                          ...item,
                                          assertions: item.assertions.map((entry, entryIndex) =>
                                            entryIndex === assertionIndex
                                              ? kind === "text_contains"
                                                ? { kind, value: "" }
                                                : kind === "text_regex"
                                                  ? { kind, pattern: "" }
                                                  : kind === "tool_called"
                                                    ? { kind, toolName: "" }
                                                    : kind === "artifact_exists"
                                                      ? { kind }
                                                      : { kind, minimumScore: 0.7 }
                                              : entry,
                                          ),
                                        }
                                      : item,
                                  ),
                                })
                              }
                            />
                            <Input
                              aria-label="断言值"
                              disabled={isRedactedImportedCase}
                              value={
                                "value" in assertion
                                  ? assertion.value
                                  : "pattern" in assertion
                                    ? assertion.pattern
                                    : "toolName" in assertion
                                      ? assertion.toolName
                                      : assertion.kind === "model_score"
                                        ? String(assertion.minimumScore)
                                        : (assertion.name ?? "")
                              }
                              onChange={(event) =>
                                setSuite({
                                  ...suite,
                                  cases: suite.cases.map((item, itemIndex) =>
                                    itemIndex === index
                                      ? {
                                          ...item,
                                          assertions: item.assertions.map((entry, entryIndex) => {
                                            if (entryIndex !== assertionIndex) return entry;
                                            if (entry.kind === "text_contains")
                                              return { ...entry, value: event.target.value };
                                            if (entry.kind === "text_regex")
                                              return { ...entry, pattern: event.target.value };
                                            if (entry.kind === "tool_called")
                                              return { ...entry, toolName: event.target.value };
                                            if (entry.kind === "model_score")
                                              return {
                                                ...entry,
                                                minimumScore: Number(event.target.value),
                                              };
                                            return { ...entry, name: event.target.value };
                                          }),
                                        }
                                      : item,
                                  ),
                                })
                              }
                            />
                          </Space>
                        ))}
                        {!isRedactedImportedCase && (
                          <Button
                            onClick={() =>
                              setSuite({
                                ...suite,
                                cases: suite.cases.map((item, itemIndex) =>
                                  itemIndex === index
                                    ? {
                                        ...item,
                                        assertions: [
                                          ...item.assertions,
                                          { kind: "text_contains", value: "" },
                                        ],
                                      }
                                    : item,
                                ),
                              })
                            }
                          >
                            添加断言
                          </Button>
                        )}
                      </Space>
                    </Card>
                  );
                })}
                <Space>
                  <Button
                    onClick={() =>
                      setSuite({
                        ...suite,
                        cases: [
                          ...suite.cases,
                          {
                            id: `case_${crypto.randomUUID().replaceAll("-", "")}`,
                            name: "新用例",
                            inputText: "",
                            attachments: [],
                            assertions: [],
                          },
                        ],
                      })
                    }
                  >
                    添加用例
                  </Button>
                  <Button
                    type="primary"
                    loading={save.isPending}
                    onClick={() => save.mutate(suite)}
                  >
                    保存评测集
                  </Button>
                </Space>
                {save.isError && <Alert type="error" title="评测集保存失败，请检查输入并重试。" />}
                {attachmentError && <Alert type="error" title={attachmentError} />}
              </Space>
            </Card>
          )}
          <EvaluationThreadImportModal
            open={importModalOpen && canImportFromThread}
            definitionId={definitionId}
            suites={suites.data ?? []}
            defaultSuiteId={suite?.id}
            api={api}
            onClose={() => setImportModalOpen(false)}
            onImported={async (result) => {
              await queryClient.invalidateQueries({
                queryKey: ["admin-evaluation-suites", definitionId],
              });
              const updated = await api.listEvaluationSuites(definitionId);
              const matched = updated.find((item) => item.id === result.suiteId);
              if (matched) setSuite(matched);
            }}
          />
        </>
      )}
    </Space>
  );
}

function EvaluationRunsPanel({
  definitionId,
  suite,
  agents,
  api,
  queryScope,
  canReadDetails,
}: {
  readonly definitionId: string;
  readonly suite: EvaluationSuite | undefined;
  readonly agents: AgentDefinitionApiContract;
  readonly api: AdminControlApi;
  readonly canReadDetails: boolean;
  readonly queryScope: readonly [number, number, boolean | "server"];
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [revisionId, setRevisionId] = useState<string>();
  const [concurrency, setConcurrency] = useState(1);
  const [selectedRunId, setSelectedRunId] = useState<string>();
  const [leftRunId, setLeftRunId] = useState<string>();
  const [rightRunId, setRightRunId] = useState<string>();
  const revisions = useQuery({
    queryKey: ["admin-agent-history", definitionId, ...queryScope],
    queryFn: () => agents.listAgentRevisions(definitionId),
  });
  const runs = useQuery({
    queryKey: ["admin-evaluation-runs", definitionId, ...queryScope],
    queryFn: () => api.listEvaluationRuns(definitionId),
    staleTime: 0,
    gcTime: 0,
    refetchInterval: 2_000,
  });
  const bodyScope = [...queryScope, canReadDetails] as const;
  useEffect(() => {
    if (canReadDetails) return;
    for (const key of ["admin-evaluation-run", "admin-evaluation-compare"]) {
      const filter = { queryKey: [key, definitionId] };
      void queryClient.cancelQueries(filter);
      queryClient.removeQueries(filter);
    }
  }, [canReadDetails, definitionId, queryClient]);
  const detail = useQuery({
    queryKey: ["admin-evaluation-run", definitionId, selectedRunId, ...bodyScope],
    queryFn: () => api.readEvaluationRun(definitionId, selectedRunId ?? ""),
    enabled: canReadDetails && selectedRunId !== undefined,
    staleTime: 0,
    gcTime: 0,
    refetchInterval: (query) =>
      query.state.data && !["queued", "running"].includes(query.state.data.run.status)
        ? false
        : 2_000,
  });
  const start = useMutation({
    mutationFn: () => {
      if (suite === undefined) throw new Error("请先选择评测集");
      return api.startEvaluationRun(definitionId, suite.id, {
        id: `evaluation_${crypto.randomUUID().replaceAll("-", "")}`,
        revisionId: revisionId ?? "",
        maxConcurrency: concurrency,
      });
    },
    onSuccess: async (result) => {
      setSelectedRunId(result.id);
      await queryClient.invalidateQueries({ queryKey: ["admin-evaluation-runs", definitionId] });
    },
  });
  const cancel = useMutation({
    mutationFn: (runId: string) => api.cancelEvaluationRun(definitionId, runId),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["admin-evaluation-runs", definitionId] });
      await queryClient.invalidateQueries({ queryKey: ["admin-evaluation-run", definitionId] });
    },
  });
  const comparison = useQuery({
    queryKey: ["admin-evaluation-compare", definitionId, leftRunId, rightRunId, ...bodyScope],
    queryFn: () => api.compareEvaluationRuns(definitionId, leftRunId ?? "", rightRunId ?? ""),
    enabled: canReadDetails && Boolean(leftRunId && rightRunId && leftRunId !== rightRunId),
    staleTime: 0,
    gcTime: 0,
  });
  const runItems = runs.data ?? [];
  const selectedRun = runItems.find((item) => item.id === selectedRunId);
  return (
    <Card title="批量评测与结果">
      <Space direction="vertical" style={{ width: "100%" }}>
        <Typography.Text type="secondary">
          在草稿或已发布 Revision 上运行用例；运行使用当前管理员的个人空间，不读取 Playground Mock。
        </Typography.Text>
        {revisions.isError && <Alert type="error" title="读取 Revision 失败。" />}
        <Space wrap>
          <Select
            aria-label="评测目标 Revision"
            placeholder="选择目标 Revision"
            value={revisionId}
            options={(revisions.data?.items ?? [])
              .filter((item) => item.status === "draft" || item.status === "published")
              .map((item) => ({ value: item.id, label: `版本 ${item.revision} · ${item.status}` }))}
            onChange={setRevisionId}
          />
          <Input
            aria-label="单次最大并发"
            type="number"
            min={1}
            max={32}
            value={concurrency}
            onChange={(event) =>
              setConcurrency(Math.max(1, Math.min(32, Number(event.target.value))))
            }
          />
          <Button
            type="primary"
            disabled={suite?.contentAccess === false || !revisionId || !suite?.cases.length}
            loading={start.isPending}
            onClick={() => start.mutate()}
          >
            发起评测
          </Button>
        </Space>
        {start.isError && <Alert type="error" title="评测启动失败。" />}
        {runs.isError ? (
          <Alert type="error" title="评测运行列表读取失败。" />
        ) : (
          <Space wrap>
            {runItems.map((item) => (
              <Button
                key={item.id}
                type={selectedRunId === item.id ? "primary" : "default"}
                onClick={() => setSelectedRunId(item.id)}
              >
                {item.revisionId} · {item.status} · {item.passedCases}/{item.totalCases}
              </Button>
            ))}
          </Space>
        )}
        {(selectedRun?.status === "queued" || selectedRun?.status === "running") && (
          <Button danger loading={cancel.isPending} onClick={() => cancel.mutate(selectedRun.id)}>
            取消评测
          </Button>
        )}
        {detail.isLoading && <Spin aria-label="正在读取评测结果" />}
        {detail.isError && <Alert type="error" title="评测结果读取失败。" />}
        {canReadDetails && detail.data && (
          <>
            <Typography.Paragraph>
              通过率 {(detail.data.run.passRate * 100).toFixed(1)}%，通过{" "}
              {detail.data.run.passedCases}，失败 {detail.data.run.failedCases}，未知{" "}
              {detail.data.run.unknownCases}，取消 {detail.data.run.cancelledCases}
            </Typography.Paragraph>
            {detail.data.results.map((result) => (
              <Card
                key={result.caseId}
                size="small"
                title={`${result.caseName} · ${{ queued: "排队中", running: "运行中", passed: "通过", failed: "失败", cancelled: "已取消", unknown: "未知" }[result.outcome]}`}
              >
                <Space direction="vertical">
                  {result.reason && <Typography.Text>{result.reason}</Typography.Text>}
                  {result.runId && result.tenantId && (
                    <Button
                      onClick={() =>
                        navigate(
                          `/runs/${encodeURIComponent(result.tenantId ?? "")}/${encodeURIComponent(result.runId ?? "")}`,
                        )
                      }
                    >
                      调试对应 Run
                    </Button>
                  )}
                </Space>
              </Card>
            ))}
          </>
        )}
        <Space wrap>
          <Select
            aria-label="对比左侧运行"
            placeholder="选择左侧运行"
            value={leftRunId}
            options={runItems.map(runOption)}
            onChange={setLeftRunId}
          />
          <Select
            aria-label="对比右侧运行"
            placeholder="选择右侧运行"
            value={rightRunId}
            options={runItems.map(runOption)}
            onChange={setRightRunId}
          />
        </Space>
        {canReadDetails && comparison.data && (
          <>
            <Typography.Paragraph>
              通过率：{(comparison.data.leftPassRate * 100).toFixed(1)}% →{" "}
              {(comparison.data.rightPassRate * 100).toFixed(1)}%
            </Typography.Paragraph>
            {comparison.data.cases
              .filter((item) => item.changed)
              .map((item) => (
                <Typography.Text key={item.caseId}>
                  {item.caseName}：{item.leftOutcome ?? "无结果"} → {item.rightOutcome ?? "无结果"}
                </Typography.Text>
              ))}
          </>
        )}
      </Space>
    </Card>
  );
}

function runOption(run: EvaluationRunSummary) {
  return {
    value: run.id,
    label: `${run.revisionId} · ${run.status} · ${run.passedCases}/${run.totalCases}`,
  };
}
