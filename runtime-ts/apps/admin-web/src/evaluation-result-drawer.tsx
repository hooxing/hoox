import type {
  EvaluationMatrix,
  EvaluationRedesignAssertion,
  EvaluationRedesignResponse,
} from "@hoox/protocol";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Drawer, Segmented, Select, Space, Spin, Tag, Typography } from "antd";
import { useLayoutEffect, useState } from "react";
import type {
  EvaluationActualArtifact,
  EvaluationActualToolCall,
  EvaluationBatchCaseP2Content,
  EvaluationBatchCaseP2Run,
  EvaluationRedesignApiContract,
  EvaluationTrajectoryP2Page,
} from "./evaluation-redesign-api.js";
import {
  assertionKindLabels,
  assertionReasonCodeLabels,
  evaluationRedesignKey,
  evaluationRedesignReauthorize,
  evidenceStatusInfo,
  formatCoverageBadge,
  formatLatencyMs,
  formatUsageCosts,
  formatUsageTokens,
  isAuthDenied,
  outcomeLabels,
  summarizeAssertion,
  triggerBlobDownload,
  useProtectedDownloadGuard,
} from "./evaluation-redesign-session.js";
import { RevisionLabel, type RevisionLabelEntry } from "./evaluation-revision-labels.js";
import { formatTimestamp } from "./format-time.js";

type TrajectoryData = EvaluationRedesignResponse<"getCaseTrajectory">["data"];
type TrajectoryEvent = TrajectoryData["events"][number];
type VisibleTrajectoryEvent = Extract<
  TrajectoryData,
  { readonly contentAccess: true }
>["events"][number];
type TrajectoryEventContent = NonNullable<VisibleTrajectoryEvent["content"]>;

const laneLabels: Readonly<Record<TrajectoryEvent["lane"], string>> = {
  run: "运行",
  model: "模型",
  tool: "工具",
};

function isStreamingDeltaEvent(event: TrajectoryEvent): boolean {
  return (
    event.kind === "message.delta" ||
    event.kind === "thinking.delta" ||
    event.kind.endsWith(".delta")
  );
}

function formatDeltaGroupSummary(deltaEvents: readonly TrajectoryEvent[]): string {
  let messageCount = 0;
  let thinkingCount = 0;
  let otherCount = 0;
  for (const ev of deltaEvents) {
    if (ev.kind === "message.delta") messageCount += 1;
    else if (ev.kind === "thinking.delta") thinkingCount += 1;
    else otherCount += 1;
  }
  if (thinkingCount === 0 && otherCount === 0) {
    return `消息增量（${messageCount} 条，默认折叠）`;
  }
  if (messageCount === 0 && otherCount === 0) {
    return `思考增量（${thinkingCount} 条，默认折叠）`;
  }
  const parts: string[] = [];
  if (thinkingCount > 0) parts.push(`思考增量 ${thinkingCount} 条`);
  if (messageCount > 0) parts.push(`消息增量 ${messageCount} 条`);
  if (otherCount > 0) parts.push(`其他增量 ${otherCount} 条`);
  return `流式增量（共 ${deltaEvents.length} 条：${parts.join("、")}，默认折叠）`;
}

function copyToClipboard(text: string) {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    void navigator.clipboard.writeText(text).catch(() => undefined);
  }
}

function describeToolArgsMismatch(
  expectedArgs: Readonly<Record<string, unknown>>,
  actualArgs: Readonly<Record<string, unknown>> | undefined,
): string | undefined {
  if (!actualArgs) return undefined;
  const diffs: string[] = [];
  for (const [key, expectedVal] of Object.entries(expectedArgs)) {
    const actualVal = actualArgs[key];
    if (JSON.stringify(actualVal) !== JSON.stringify(expectedVal)) {
      diffs.push(
        `字段 ${key} 不一致：期望 ${JSON.stringify(expectedVal)}，实际传入 ${actualVal === undefined ? "未提供" : JSON.stringify(actualVal)}`,
      );
    }
  }
  return diffs.length > 0 ? diffs.join("；") : undefined;
}

function FailedAssertionComparison({
  assertion,
  score,
  finalReply,
  actualToolCalls,
  actualArtifacts,
  completeEvidence,
}: {
  readonly assertion: EvaluationRedesignAssertion;
  readonly score?: number | undefined;
  readonly finalReply?: string | undefined;
  readonly actualToolCalls?: readonly EvaluationActualToolCall[] | undefined;
  readonly completeEvidence: boolean;
  readonly actualArtifacts?: readonly EvaluationActualArtifact[] | undefined;
}) {
  if (assertion.kind === "text_contains" || assertion.kind === "text_regex") {
    const expectedText =
      assertion.kind === "text_contains"
        ? `${assertion.negate ? "不包含" : "包含"}「${assertion.value}」`
        : `${assertion.negate ? "不匹配" : "匹配"}正则「${assertion.pattern}」`;
    const actualText = finalReply ?? "（没有可用的最终回复）";
    const missNote =
      assertion.kind === "text_contains"
        ? assertion.negate
          ? `未通过说明：最终回复中出现了被禁止包含的文本「${assertion.value}」。`
          : `未通过说明：最终回复中未找到期望文本「${assertion.value}」。`
        : assertion.negate
          ? `未通过说明：最终回复命中了被禁止匹配的正则「${assertion.pattern}」。`
          : `未通过说明：最终回复未匹配正则「${assertion.pattern}」。`;
    return (
      <section className="eval-assertion-comparison" aria-label="断言比对明细">
        <div className="eval-diff-row">
          <div className="eval-diff-label">
            <strong>期望：</strong>
          </div>
          <pre className="eval-diff-box is-expected">{expectedText}</pre>
        </div>
        <div className="eval-diff-row">
          <div className="eval-diff-label">
            <strong>实际比对文本（评分所用 Attempt 的最终回复）：</strong>
            {finalReply && (
              <Button size="small" type="link" onClick={() => copyToClipboard(finalReply)}>
                复制实际内容
              </Button>
            )}
          </div>
          <pre className="eval-diff-box is-actual">{actualText}</pre>
        </div>
        <div className="eval-diff-miss-note">{missNote}</div>
      </section>
    );
  }

  if (assertion.kind === "tool_called") {
    const expectedText = assertion.negate
      ? `期望未调用工具：${assertion.toolName}`
      : `期望调用工具：${assertion.toolName}`;
    return (
      <section className="eval-assertion-comparison" aria-label="断言比对明细">
        <div className="eval-diff-row">
          <div className="eval-diff-label">
            <strong>期望：</strong>
          </div>
          <pre className="eval-diff-box is-expected">{expectedText}</pre>
        </div>
        <div className="eval-diff-row">
          <div className="eval-diff-label">
            <strong>实际调用的工具：</strong>
          </div>
          {actualToolCalls && (actualToolCalls.length > 0 || completeEvidence) ? (
            <pre className="eval-diff-box is-actual">
              {actualToolCalls.length > 0
                ? actualToolCalls.map((call) => call.toolName).join("、")
                : "（本次运行未调用任何工具）"}
            </pre>
          ) : (
            <div className="eval-diff-fallback">
              当前接口暂未返回实际工具调用明细，请展开下方「执行轨迹」的关键步骤核对实际工具调用。
            </div>
          )}
        </div>
      </section>
    );
  }

  if (assertion.kind === "tool_called_args") {
    const expectedJson = JSON.stringify(assertion.expectedArgs, null, 2);
    const matchingCalls = actualToolCalls?.filter((call) => call.toolName === assertion.toolName);
    const availableArgs =
      matchingCalls?.map((call) => call.arguments).filter((args) => args !== undefined) ?? [];
    const argsMissing = matchingCalls?.some((call) => call.arguments === undefined) ?? false;
    const toolNotCalled = completeEvidence && matchingCalls?.length === 0;
    const actualJson =
      availableArgs.length > 0
        ? JSON.stringify(availableArgs.length === 1 ? availableArgs[0] : availableArgs, null, 2)
        : undefined;
    const diffNote = toolNotCalled
      ? `未检测到工具 ${assertion.toolName} 的调用；实际调用的工具：${
          actualToolCalls?.map((call) => call.toolName).join("、") || "无"
        }。`
      : matchingCalls?.length === 1 && !argsMissing && completeEvidence
        ? describeToolArgsMismatch(assertion.expectedArgs, availableArgs[0])
        : undefined;
    return (
      <section className="eval-assertion-comparison" aria-label="断言比对明细">
        <div className="eval-diff-row">
          <div className="eval-diff-label">
            <strong>期望参数（工具 {assertion.toolName}）：</strong>
          </div>
          <pre className="eval-diff-box is-expected">{expectedJson}</pre>
        </div>
        <div className="eval-diff-row">
          <div className="eval-diff-label">
            <strong>实际调用参数：</strong>
            {actualJson && (
              <Button size="small" type="link" onClick={() => copyToClipboard(actualJson)}>
                复制实际参数
              </Button>
            )}
          </div>
          {actualJson || toolNotCalled ? (
            <pre className="eval-diff-box is-actual">
              {actualJson ?? `（未调用工具 ${assertion.toolName}）`}
            </pre>
          ) : (
            <div className="eval-diff-fallback">
              当前接口暂未返回实际工具参数明细，请展开下方「执行轨迹」中工具{" "}
              <code className="eval-mono">{assertion.toolName}</code> 步骤核对实际入参。
            </div>
          )}
          {actualJson && argsMissing && (
            <div className="eval-diff-fallback">部分调用的参数证据不可用。</div>
          )}
        </div>
        {diffNote && <div className="eval-diff-miss-note">{diffNote}</div>}
      </section>
    );
  }

  if (assertion.kind === "artifact_exists") {
    const expectedText = `${assertion.name ? `产物名称为「${assertion.name}」` : "至少产出 1 个交付产物"}${assertion.type ? ` · 类型「${assertion.type}」` : ""}`;
    return (
      <section className="eval-assertion-comparison" aria-label="断言比对明细">
        <div className="eval-diff-row">
          <div className="eval-diff-label">
            <strong>期望产物：</strong>
          </div>
          <pre className="eval-diff-box is-expected">{expectedText}</pre>
        </div>
        <div className="eval-diff-row">
          <div className="eval-diff-label">
            <strong>实际交付产物：</strong>
          </div>
          {actualArtifacts !== undefined ? (
            <pre className="eval-diff-box is-actual">
              {actualArtifacts.length > 0
                ? actualArtifacts
                    .map((item) =>
                      item.mediaType ? `${item.name} (${item.mediaType})` : item.name,
                    )
                    .join("\n")
                : "（本次运行未产出任何交付产物）"}
            </pre>
          ) : (
            <div className="eval-diff-fallback">
              当前接口暂未返回实际产物明细，请展开下方「执行轨迹」核对文件交付步骤。
            </div>
          )}
        </div>
      </section>
    );
  }

  // model_score
  return (
    <section className="eval-assertion-comparison" aria-label="断言比对明细">
      <div className="eval-diff-row">
        <div className="eval-diff-label">
          <strong>评分比对：</strong>
        </div>
        <div className="eval-diff-score-line eval-mono">
          <span>期望最低分 ≥ {assertion.minimumScore.toFixed(2)}</span>
          <span>·</span>
          <span>实际得分：{score !== undefined ? score.toFixed(2) : "—"}</span>
        </div>
      </div>
    </section>
  );
}

export interface EvaluationResultDrawerProps {
  readonly open: boolean;
  readonly api: EvaluationRedesignApiContract;
  readonly session: string;
  readonly sessionToken: string | undefined;
  readonly suiteId: string;
  readonly batchId: string;
  readonly caseId: string;
  readonly column?: EvaluationMatrix["columns"][number] | undefined;
  readonly agentName?: string | undefined;
  readonly revisionInfo?: RevisionLabelEntry | undefined;
  readonly hadContentAccess: boolean;
  readonly isAccessCurrent?: () => boolean;
  readonly readContent?: <T extends { readonly contentAccess: boolean }>(
    request: () => Promise<T>,
  ) => Promise<T>;
  readonly canPrev: boolean;
  readonly canNext: boolean;
  readonly onPrev: () => void;
  readonly onNext: () => void;
  readonly onClose: () => void;
  readonly onAccessRevoked: () => void;
  readonly onOpenRun?: ((tenantId: string, runId: string) => void) | undefined;
}

export function EvaluationResultDrawer({
  open,
  api,
  session,
  sessionToken,
  suiteId,
  batchId,
  caseId,
  column,
  agentName,
  revisionInfo,
  hadContentAccess,
  isAccessCurrent,
  readContent = (request) => request(),
  canPrev,
  canNext,
  onPrev,
  onNext,
  onClose,
  onAccessRevoked,
  onOpenRun,
}: EvaluationResultDrawerProps) {
  const [selectedAttemptId, setSelectedAttemptId] = useState<string>();
  const [extraEvents, setExtraEvents] = useState<readonly TrajectoryEvent[]>([]);
  const [extraNextCursor, setExtraNextCursor] = useState<string | undefined>(undefined);
  const [loadingMore, setLoadingMore] = useState(false);
  const [expandedEventSeq, setExpandedEventSeq] = useState<number>();
  const [trajMode, setTrajMode] = useState<"key" | "all">("key");
  const [downloadError, setDownloadError] = useState<string>();

  const detailQuery = useQuery({
    ...evaluationRedesignReauthorize,
    queryKey: evaluationRedesignKey(session, "batch-case", suiteId, batchId, caseId),
    queryFn: ({ signal }) => readContent(() => api.getBatchCase(suiteId, batchId, caseId, signal)),
    enabled: open,
  });

  const trajectoryQuery = useQuery({
    ...evaluationRedesignReauthorize,
    queryKey: evaluationRedesignKey(
      session,
      "trajectory",
      suiteId,
      batchId,
      caseId,
      selectedAttemptId ?? "",
    ),
    queryFn: ({ signal }) =>
      readContent(() =>
        api.getCaseTrajectory(
          suiteId,
          batchId,
          caseId,
          {
            ...(selectedAttemptId === undefined ? {} : { attemptId: selectedAttemptId }),
            limit: 50,
          },
          signal,
        ),
      ),
    enabled: open && detailQuery.isSuccess && detailQuery.isFetchedAfterMount,
  });

  const detailConfirmed = detailQuery.isSuccess && detailQuery.isFetchedAfterMount;
  const trajectoryConfirmed = trajectoryQuery.isSuccess && trajectoryQuery.isFetchedAfterMount;

  const accessDowngraded =
    (hadContentAccess && detailConfirmed && detailQuery.data.contentAccess === false) ||
    (hadContentAccess && trajectoryConfirmed && trajectoryQuery.data.contentAccess === false) ||
    (detailConfirmed &&
      trajectoryConfirmed &&
      detailQuery.data.contentAccess !== trajectoryQuery.data.contentAccess);

  const authRejected =
    isAuthDenied(detailQuery.error) || isAuthDenied(trajectoryQuery.error) || accessDowngraded;

  const downloadScope =
    open && detailConfirmed && detailQuery.data.contentAccess && !authRejected
      ? `${suiteId}:${batchId}:${caseId}`
      : undefined;

  const { abortAll, runDownload } = useProtectedDownloadGuard(
    downloadScope,
    sessionToken,
    onAccessRevoked,
  );

  useLayoutEffect(() => {
    if (authRejected) {
      abortAll();
      onAccessRevoked();
    }
  }, [authRejected, abortAll, onAccessRevoked]);

  async function handleDownloadAttachment(copyId: string, name: string) {
    if (!downloadScope || isAccessCurrent?.() === false) return;
    setDownloadError(undefined);
    try {
      await runDownload(
        downloadScope,
        (signal) => api.downloadAttachment(suiteId, caseId, copyId, signal),
        (blob) => {
          if (isAccessCurrent?.() !== false) triggerBlobDownload(blob, name);
        },
      );
    } catch (caught) {
      if (!isAuthDenied(caught)) {
        setDownloadError(caught instanceof Error ? caught.message : "下载受保护附件失败");
      }
    }
  }

  async function loadMoreTrajectory() {
    const cursor = extraNextCursor ?? trajectoryQuery.data?.nextCursor;
    if (!cursor || loadingMore || isAccessCurrent?.() === false) return;
    setLoadingMore(true);
    try {
      const page = await readContent(() =>
        api.getCaseTrajectory(suiteId, batchId, caseId, {
          ...(selectedAttemptId === undefined ? {} : { attemptId: selectedAttemptId }),
          cursor,
          limit: 50,
        }),
      );
      if (isAccessCurrent?.() === false) return;
      if (hadContentAccess && !page.contentAccess) {
        onAccessRevoked();
        return;
      }
      setExtraEvents((prev) => [...prev, ...page.events]);
      setExtraNextCursor(page.nextCursor);
    } catch (caught) {
      if (isAuthDenied(caught)) {
        onAccessRevoked();
      }
    } finally {
      setLoadingMore(false);
    }
  }

  const detail = detailConfirmed ? detailQuery.data : undefined;
  const trajectory = trajectoryConfirmed ? trajectoryQuery.data : undefined;
  const allEvents = trajectory ? [...trajectory.events, ...extraEvents] : [];
  const deltaEvents = allEvents.filter(isStreamingDeltaEvent);
  const visibleEvents = allEvents.filter((event) => !isStreamingDeltaEvent(event));
  const omittedDeltaCount =
    (trajectory as (TrajectoryData & EvaluationTrajectoryP2Page) | undefined)?.omittedDeltaCount ??
    0;
  const totalDeltaCount = deltaEvents.length + omittedDeltaCount;
  const nextTrajectoryCursor = extraEvents.length > 0 ? extraNextCursor : trajectory?.nextCursor;

  const detailEvidence = detail ? evidenceStatusInfo[detail.evidenceStatus] : undefined;
  const trajectoryEvidence = trajectory ? evidenceStatusInfo[trajectory.evidenceStatus] : undefined;
  const runTenantId =
    detail?.run !== undefined
      ? (detail.run as typeof detail.run & EvaluationBatchCaseP2Run).tenantId
      : undefined;

  const p2Content = detail?.contentAccess
    ? (detail.content as typeof detail.content & EvaluationBatchCaseP2Content)
    : undefined;

  return (
    <Drawer
      open={open}
      onClose={onClose}
      width="min(760px, 100vw)"
      title={
        detail ? (
          <Space wrap size={8}>
            <span>{detail.name}</span>
            <Tag
              color={
                detail.outcome === "passed"
                  ? "success"
                  : detail.outcome === "failed"
                    ? "error"
                    : detail.outcome === "unknown"
                      ? "warning"
                      : "default"
              }
            >
              {outcomeLabels[detail.outcome]}
            </Tag>
            {detail.score !== undefined && (
              <Tag className="eval-mono">评分 {detail.score.toFixed(2)}</Tag>
            )}
          </Space>
        ) : (
          "评测结果详情"
        )
      }
      footer={
        <div className="eval-drawer-footer">
          <Space>
            <Button size="small" disabled={!canPrev} onClick={onPrev}>
              上一条用例
            </Button>
            <Button size="small" disabled={!canNext} onClick={onNext}>
              下一条用例
            </Button>
          </Space>
          <Space>
            {detail?.run && runTenantId && onOpenRun && (
              <Button
                size="small"
                onClick={() => {
                  onClose();
                  onOpenRun(runTenantId, detail.run?.runId ?? "");
                }}
              >
                在运行记录中调试 ↗
              </Button>
            )}
            <Button onClick={onClose}>关闭</Button>
          </Space>
        </div>
      }
    >
      {detailQuery.isError && !authRejected ? (
        <Alert
          type="error"
          showIcon
          title={detailQuery.error.message}
          action={<Button onClick={() => void detailQuery.refetch()}>重试</Button>}
        />
      ) : !detail ? (
        <div className="eval-redesign-state">
          <Spin aria-label="正在加载用例结果详情" />
        </div>
      ) : (
        <Space
          className="eval-drawer-body-stack"
          orientation="vertical"
          style={{ width: "100%" }}
          size={16}
        >
          <div className="eval-drawer-meta">
            <span className="eval-target-inline">
              目标：
              <strong>{agentName ?? column?.target.definitionId ?? "—"}</strong>
              {column ? (
                <>
                  <span>·</span>
                  <RevisionLabel
                    revisionId={column.target.revisionId}
                    info={revisionInfo}
                    fallbackStatus={column.target.revisionStatus}
                    batchId={detail.batchId}
                  />
                </>
              ) : null}
            </span>
            <span>
              批次：<code className="eval-mono">{detail.batchId}</code>
            </span>
            <span>
              用例：<code className="eval-mono">{detail.caseId}</code>
            </span>
            {detail.run && (
              <span>
                底层 Run：<code className="eval-mono">{detail.run.runId}</code>
              </span>
            )}
          </div>

          <section className="eval-kv-strip" aria-label="单用例运行与评审指标">
            <div className="eval-kv-item">
              <small>平均延迟</small>
              <strong className="eval-mono">
                {formatLatencyMs(detail.metrics.averageLatencyMs)}
              </strong>
              <span>{formatCoverageBadge(detail.metrics.latencyCoverage)}</span>
            </div>
            <div className="eval-kv-item">
              <small>模型生成耗时</small>
              <strong className="eval-mono">
                {formatLatencyMs(detail.run?.modelGenerationMs ?? null)}
              </strong>
            </div>
            <div className="eval-kv-item">
              <small>Run Token</small>
              <strong className="eval-mono">{formatUsageTokens(detail.metrics.runUsage)}</strong>
              <span>{formatUsageCosts(detail.metrics.runUsage)}</span>
            </div>
            <div className="eval-kv-item">
              <small>评审 Token 与费用</small>
              <strong className="eval-mono">{formatUsageTokens(detail.metrics.reviewUsage)}</strong>
              <span>{formatUsageCosts(detail.metrics.reviewUsage)}</span>
            </div>
          </section>

          {detailEvidence && detail.evidenceStatus !== "available" && (
            <Alert
              type={detailEvidence.tone === "warning" ? "warning" : "info"}
              showIcon
              title={detailEvidence.label}
              description={detailEvidence.detail}
            />
          )}

          <section aria-label="断言判定">
            <div className="eval-drawer-section-head">
              <Typography.Title level={5} style={{ margin: 0 }}>
                断言判定（{detail.assertions.length}）
              </Typography.Title>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                失败断言自动展开期望与实际比对明细
              </Typography.Text>
            </div>
            {detail.assertions.length === 0 ? (
              <Typography.Text type="secondary">该用例未配置断言。</Typography.Text>
            ) : (
              <Space orientation="vertical" style={{ width: "100%", marginTop: 10 }} size={10}>
                {detail.assertions.map((item) => {
                  const snapshotAssertion = detail.contentAccess
                    ? detail.content.assertions[item.assertionIndex]
                    : undefined;
                  const explanation = detail.contentAccess
                    ? detail.content.explanations.find(
                        (entry) => entry.assertionIndex === item.assertionIndex,
                      )
                    : undefined;
                  return (
                    <div
                      key={item.assertionIndex}
                      className={`eval-assertion-card is-${item.outcome}`}
                    >
                      <div className="eval-assertion-head">
                        <Space wrap size={6}>
                          <Tag className="eval-mono">#{item.assertionIndex + 1}</Tag>
                          <Tag
                            color={
                              item.outcome === "passed"
                                ? "success"
                                : item.outcome === "failed"
                                  ? "error"
                                  : "warning"
                            }
                          >
                            {outcomeLabels[item.outcome]}
                          </Tag>
                          {snapshotAssertion && (
                            <Tag>{assertionKindLabels[snapshotAssertion.kind]}</Tag>
                          )}
                          {item.score !== undefined && (
                            <span className="eval-mono">评分 {item.score.toFixed(2)}</span>
                          )}
                        </Space>
                        {item.reasonCode && (
                          <Tag color={item.outcome === "failed" ? "error" : "warning"}>
                            {assertionReasonCodeLabels[item.reasonCode]}
                          </Tag>
                        )}
                      </div>

                      {detail.contentAccess ? (
                        <>
                          {snapshotAssertion && (
                            <div className="eval-assertion-summary">
                              {summarizeAssertion(snapshotAssertion)}
                              {item.outcome !== "failed" &&
                                snapshotAssertion.kind === "tool_called_args" && (
                                  <pre className="eval-json-pre">
                                    {JSON.stringify(snapshotAssertion.expectedArgs, null, 2)}
                                  </pre>
                                )}
                            </div>
                          )}
                          {explanation && (
                            <div className="eval-reason-box">
                              <strong>判定理由：</strong>
                              {explanation.reason}
                            </div>
                          )}
                          {item.outcome === "failed" && snapshotAssertion && (
                            <FailedAssertionComparison
                              assertion={snapshotAssertion}
                              score={item.score}
                              finalReply={detail.content.finalReply}
                              completeEvidence={detail.evidenceStatus === "available"}
                              actualToolCalls={
                                Array.isArray(p2Content?.actualToolCalls)
                                  ? p2Content.actualToolCalls
                                  : undefined
                              }
                              actualArtifacts={
                                Array.isArray(p2Content?.actualArtifacts) &&
                                (p2Content.actualArtifacts.length > 0 ||
                                  detail.evidenceStatus === "available" ||
                                  detail.evidenceStatus === "partial")
                                  ? p2Content.actualArtifacts
                                  : undefined
                              }
                            />
                          )}
                        </>
                      ) : (
                        <div className="eval-redacted-box">
                          无正文访问权限，断言期望值与评审理由已按角色脱敏。
                        </div>
                      )}
                    </div>
                  );
                })}
              </Space>
            )}
          </section>

          <section aria-label="输入与最终回复">
            <Typography.Title level={5} style={{ marginTop: 0 }}>
              输入、附件与最终回复
            </Typography.Title>
            {detail.contentAccess ? (
              <Space orientation="vertical" style={{ width: "100%" }} size={10}>
                {detail.content.source && (
                  <Tag color="cyan">
                    导入来源：{detail.content.source.origin} · 租户 {detail.content.source.tenantId}{" "}
                    · 会话 {detail.content.source.threadId} · Run {detail.content.source.runId}
                  </Tag>
                )}
                <div className="eval-io-block">
                  <div className="eval-io-head">用例输入快照</div>
                  <div className="eval-io-body">{detail.content.inputText || "（空输入）"}</div>
                </div>
                {detail.content.attachments.length > 0 && (
                  <div className="eval-io-block">
                    <div className="eval-io-head">
                      快照附件（{detail.content.attachments.length}）
                    </div>
                    <div className="eval-io-body">
                      <Space wrap>
                        {detail.content.attachments.map((att) =>
                          att.kind === "protected_copy" ? (
                            <Space key={att.copyId} size={4}>
                              <Tag>
                                {att.name}（受保护副本 · {att.sizeBytes} B）
                              </Tag>
                              <Button
                                size="small"
                                onClick={() => void handleDownloadAttachment(att.copyId, att.name)}
                              >
                                下载受保护副本
                              </Button>
                            </Space>
                          ) : att.kind === "resource" ? (
                            <Tag key={`${att.resourceId}:${att.versionId}`}>
                              Resource {att.resourceId} ({att.versionId})
                            </Tag>
                          ) : (
                            <Tag key={att.artifactId}>Artifact {att.artifactId}</Tag>
                          ),
                        )}
                      </Space>
                      {downloadError && (
                        <Alert
                          type="error"
                          showIcon
                          title={downloadError}
                          style={{ marginTop: 8 }}
                        />
                      )}
                    </div>
                  </div>
                )}
                <div className="eval-io-block">
                  <div className="eval-io-head eval-io-head-flex">
                    <span>Agent 最终回复</span>
                    {detail.content.finalReply && (
                      <Button
                        size="small"
                        type="link"
                        onClick={() => copyToClipboard(detail.content.finalReply ?? "")}
                      >
                        复制全文
                      </Button>
                    )}
                  </div>
                  <div className="eval-io-body">
                    {detail.content.finalReply ??
                      (detail.content.replyBasis === "unjudged"
                        ? "（本次评分未取得证据，未展示回复）"
                        : "（本次运行未产出文本回复）")}
                  </div>
                  {detail.content.replyBasis === "historical" && (
                    <div className="eval-io-body" role="note">
                      历史结果，证据可能不一致：该结果写入于记录评分 Attempt 之前，回复取自最新
                      Attempt。
                    </div>
                  )}
                </div>
              </Space>
            ) : (
              <div className="eval-redacted-box">
                无正文访问权限（run_content.read），用户输入、受保护附件与 Agent 最终回复已隐藏。
              </div>
            )}
          </section>

          <section aria-label="执行轨迹">
            <div className="eval-drawer-section-head">
              <div>
                <Typography.Title level={5} style={{ margin: 0 }}>
                  执行轨迹
                </Typography.Title>
                {trajectory && totalDeltaCount > 0 && (
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    默认仅显示 {visibleEvents.length} 个关键步骤（已折叠 {totalDeltaCount}{" "}
                    条流式增量）
                  </Typography.Text>
                )}
              </div>
              <Space wrap size={8}>
                {trajectory && totalDeltaCount > 0 && (
                  <Segmented
                    aria-label="轨迹显示粒度"
                    size="small"
                    value={trajMode}
                    onChange={(value) => setTrajMode(value as "key" | "all")}
                    options={[
                      { label: `关键步骤 (${visibleEvents.length})`, value: "key" },
                      {
                        label: `含流式增量 (${visibleEvents.length + totalDeltaCount})`,
                        value: "all",
                      },
                    ]}
                  />
                )}
                {detail.run && detail.run.attempts.length > 1 && (
                  <Select
                    aria-label="选择执行 Attempt"
                    size="small"
                    style={{ minWidth: 220 }}
                    value={
                      selectedAttemptId ??
                      trajectory?.attemptId ??
                      detail.run.attempts[0]?.attemptId
                    }
                    options={detail.run.attempts.map((attempt, index) => ({
                      value: attempt.attemptId,
                      label: `Attempt #${index + 1} · ${evidenceStatusInfo[attempt.evidenceStatus].label}`,
                    }))}
                    onChange={(value) => {
                      setSelectedAttemptId(value);
                      setExtraEvents([]);
                      setExtraNextCursor(undefined);
                    }}
                  />
                )}
              </Space>
            </div>

            {trajectoryQuery.isLoading ? (
              <div className="eval-redesign-state">
                <Spin aria-label="正在加载执行轨迹" />
              </div>
            ) : trajectoryQuery.isError && !authRejected ? (
              <Alert
                type="error"
                showIcon
                title={trajectoryQuery.error.message}
                action={<Button onClick={() => void trajectoryQuery.refetch()}>重试</Button>}
              />
            ) : trajectory ? (
              <Space orientation="vertical" style={{ width: "100%", marginTop: 10 }} size={10}>
                {trajectoryEvidence && trajectory.evidenceStatus !== "available" && (
                  <Alert
                    type={trajectoryEvidence.tone === "warning" ? "warning" : "info"}
                    showIcon
                    title={trajectoryEvidence.label}
                    description={trajectoryEvidence.detail}
                  />
                )}

                {allEvents.length === 0 ? (
                  <Typography.Text type="secondary">
                    当前 Attempt 无可展示的轨迹事件。
                  </Typography.Text>
                ) : (
                  <>
                    <section className="eval-traj-lanes" aria-label="三泳道轨迹概览">
                      {(["run", "model", "tool"] as const).map((lane) => {
                        const laneEvents = visibleEvents.filter((ev) => ev.lane === lane);
                        const total = Math.max(visibleEvents.length, 1);
                        return (
                          <div key={lane} className="eval-traj-lane">
                            <span>{laneLabels[lane]}</span>
                            <div className="eval-traj-track">
                              {laneEvents.map((ev) => {
                                const idx = visibleEvents.indexOf(ev);
                                const leftPct = (idx / total) * 100;
                                const widthPct = Math.max(100 / total, 4);
                                return (
                                  <button
                                    key={`${ev.sequence}-${ev.kind}`}
                                    type="button"
                                    className={`eval-traj-bar is-${lane}${expandedEventSeq === ev.sequence ? " is-selected" : ""}`}
                                    style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                                    title={`#${ev.sequence} ${ev.kind}`}
                                    onClick={() =>
                                      setExpandedEventSeq((prev) =>
                                        prev === ev.sequence ? undefined : ev.sequence,
                                      )
                                    }
                                  />
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}
                    </section>

                    <div className="eval-traj-ledger">
                      {visibleEvents.map((ev) => {
                        const isExpanded = expandedEventSeq === ev.sequence;
                        const content: TrajectoryEventContent | undefined =
                          trajectory.contentAccess && "content" in ev
                            ? (ev.content as TrajectoryEventContent | undefined)
                            : undefined;
                        return (
                          <div
                            key={`${ev.sequence}-${ev.kind}`}
                            className={`eval-traj-entry${isExpanded ? " is-selected" : ""}`}
                          >
                            <button
                              type="button"
                              className="eval-traj-entry-btn"
                              aria-expanded={isExpanded}
                              onClick={() =>
                                setExpandedEventSeq((prev) =>
                                  prev === ev.sequence ? undefined : ev.sequence,
                                )
                              }
                            >
                              <span className="eval-traj-caret" aria-hidden="true">
                                {isExpanded ? "▾" : "▸"}
                              </span>
                              <span className="eval-mono">#{ev.sequence}</span>
                              <Tag>{laneLabels[ev.lane]}</Tag>
                              <strong className="eval-mono">{ev.kind}</strong>
                              <span className="eval-traj-summary">
                                {content?.toolName
                                  ? `工具 ${content.toolName}`
                                  : content?.modelId
                                    ? `模型 ${content.modelId}`
                                    : content?.text
                                      ? content.text.slice(0, 60)
                                      : content?.reasoning
                                        ? content.reasoning.slice(0, 60)
                                        : trajectory.contentAccess
                                          ? (ev.callId ?? "—")
                                          : "（正文已脱敏）"}
                              </span>
                              <span className="eval-mono eval-traj-time">
                                {formatTimestamp(ev.occurredAt)}
                              </span>
                            </button>
                            {isExpanded && (
                              <div className="eval-traj-detail">
                                {trajectory.contentAccess && content ? (
                                  <pre className="eval-json-pre">
                                    {JSON.stringify(content, null, 2)}
                                  </pre>
                                ) : (
                                  <Typography.Text type="secondary">
                                    {trajectory.contentAccess
                                      ? "该事件无额外载荷。"
                                      : "无正文访问权限，事件正文与工具参数载荷已隐藏。"}
                                  </Typography.Text>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                      {deltaEvents.length > 0 && (
                        <details
                          className="eval-traj-delta-group"
                          open={trajMode === "all"}
                          onToggle={(event) => {
                            const opened = event.currentTarget.open;
                            setTrajMode(opened ? "all" : "key");
                          }}
                        >
                          <summary>{formatDeltaGroupSummary(deltaEvents)}</summary>
                          <div className="eval-traj-delta-list">
                            {deltaEvents.map((ev) => {
                              const content: TrajectoryEventContent | undefined =
                                trajectory.contentAccess && "content" in ev
                                  ? (ev.content as TrajectoryEventContent | undefined)
                                  : undefined;
                              const deltaPayload =
                                content?.text ?? content?.reasoning ?? "（无文本载荷）";
                              return (
                                <div key={`${ev.sequence}-${ev.kind}`}>
                                  <span className="eval-mono">#{ev.sequence}</span>{" "}
                                  <span className="eval-traj-delta-kind">{ev.kind}</span>{" "}
                                  <span>
                                    {trajectory.contentAccess ? deltaPayload : "（正文已脱敏）"}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        </details>
                      )}
                    </div>

                    {nextTrajectoryCursor && (
                      <Button
                        size="small"
                        loading={loadingMore}
                        onClick={() => void loadMoreTrajectory()}
                      >
                        加载更多轨迹事件
                      </Button>
                    )}
                  </>
                )}
              </Space>
            ) : null}
          </section>
        </Space>
      )}
    </Drawer>
  );
}
