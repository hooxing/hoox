import type { EvaluationMatrix, EvaluationRedesignResponse } from "@hoox/protocol";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Drawer, Select, Space, Spin, Tag, Typography } from "antd";
import { useLayoutEffect, useState } from "react";
import type { EvaluationRedesignApiContract } from "./evaluation-redesign-api.js";
import {
  assertionKindLabels,
  assertionReasonCodeLabels,
  evaluationRedesignKey,
  evaluationRedesignReauthorize,
  evidenceStatusInfo,
  formatCoverageBadge,
  formatLatencyMs,
  formatTimestamp,
  formatUsageCosts,
  formatUsageTokens,
  isAuthDenied,
  outcomeLabels,
  summarizeAssertion,
  triggerBlobDownload,
  useProtectedDownloadGuard,
} from "./evaluation-redesign-session.js";
import { RevisionLabel, type RevisionLabelEntry } from "./evaluation-revision-labels.js";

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
  readonly canPrev: boolean;
  readonly canNext: boolean;
  readonly onPrev: () => void;
  readonly onNext: () => void;
  readonly onClose: () => void;
  readonly onAccessRevoked: () => void;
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
  canPrev,
  canNext,
  onPrev,
  onNext,
  onClose,
  onAccessRevoked,
}: EvaluationResultDrawerProps) {
  const [selectedAttemptId, setSelectedAttemptId] = useState<string>();
  const [extraEvents, setExtraEvents] = useState<readonly TrajectoryEvent[]>([]);
  const [extraNextCursor, setExtraNextCursor] = useState<string | undefined>(undefined);
  const [loadingMore, setLoadingMore] = useState(false);
  const [expandedEventSeq, setExpandedEventSeq] = useState<number>();
  const [downloadError, setDownloadError] = useState<string>();

  const detailQuery = useQuery({
    ...evaluationRedesignReauthorize,
    queryKey: evaluationRedesignKey(session, "batch-case", suiteId, batchId, caseId),
    queryFn: ({ signal }) => api.getBatchCase(suiteId, batchId, caseId, signal),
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
    if (!downloadScope) return;
    setDownloadError(undefined);
    try {
      await runDownload(
        downloadScope,
        (signal) => api.downloadAttachment(suiteId, caseId, copyId, signal),
        (blob) => triggerBlobDownload(blob, name),
      );
    } catch (caught) {
      if (!isAuthDenied(caught)) {
        setDownloadError(caught instanceof Error ? caught.message : "下载受保护附件失败");
      }
    }
  }

  async function loadMoreTrajectory() {
    const cursor = extraNextCursor ?? trajectoryQuery.data?.nextCursor;
    if (!cursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await api.getCaseTrajectory(suiteId, batchId, caseId, {
        ...(selectedAttemptId === undefined ? {} : { attemptId: selectedAttemptId }),
        cursor,
        limit: 50,
      });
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
  const deltaEvents = allEvents.filter((event) => event.kind === "message.delta");
  const visibleEvents = allEvents.filter((event) => event.kind !== "message.delta");
  const nextTrajectoryCursor = extraEvents.length > 0 ? extraNextCursor : trajectory?.nextCursor;

  const detailEvidence = detail ? evidenceStatusInfo[detail.evidenceStatus] : undefined;
  const trajectoryEvidence = trajectory ? evidenceStatusInfo[trajectory.evidenceStatus] : undefined;

  return (
    <Drawer
      open={open}
      onClose={onClose}
      width="min(740px, 100vw)"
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
          <Button onClick={onClose}>关闭</Button>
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
        <Space orientation="vertical" style={{ width: "100%" }} size={16}>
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
            <Typography.Title level={5} style={{ marginTop: 0 }}>
              断言判定（{detail.assertions.length}）
            </Typography.Title>
            {detail.assertions.length === 0 ? (
              <Typography.Text type="secondary">该用例未配置断言。</Typography.Text>
            ) : (
              <Space orientation="vertical" style={{ width: "100%" }} size={10}>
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
                              {snapshotAssertion.kind === "tool_called_args" && (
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
                          {item.outcome === "failed" &&
                            snapshotAssertion &&
                            (snapshotAssertion.kind === "text_contains" ||
                              snapshotAssertion.kind === "text_regex") && (
                              <section
                                className="eval-assertion-comparison"
                                aria-label="断言比对明细"
                              >
                                <div>
                                  <strong>期望：</strong>
                                  <code className="eval-mono">
                                    {snapshotAssertion.kind === "text_contains"
                                      ? `${snapshotAssertion.negate ? "不包含" : "包含"}「${snapshotAssertion.value}」`
                                      : `${snapshotAssertion.negate ? "不匹配" : "匹配"}正则「${snapshotAssertion.pattern}」`}
                                  </code>
                                </div>
                                <div>
                                  <strong>实际比对文本（评分所用 Attempt 的最终回复）：</strong>
                                  <pre className="eval-json-pre">
                                    {detail.content.finalReply ?? "（没有可用的最终回复）"}
                                  </pre>
                                </div>
                              </section>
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
                    导入来源：{detail.content.source.origin} · Tenant{" "}
                    {detail.content.source.tenantId} · Thread {detail.content.source.threadId} · Run{" "}
                    {detail.content.source.runId}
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
                  <div className="eval-io-head">Agent 最终回复</div>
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
              <Typography.Title level={5} style={{ margin: 0 }}>
                执行轨迹
              </Typography.Title>
              {detail.run && detail.run.attempts.length > 1 && (
                <Select
                  aria-label="选择执行 Attempt"
                  size="small"
                  style={{ minWidth: 220 }}
                  value={
                    selectedAttemptId ?? trajectory?.attemptId ?? detail.run.attempts[0]?.attemptId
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
              <Space orientation="vertical" style={{ width: "100%" }} size={10}>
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
                              onClick={() =>
                                setExpandedEventSeq((prev) =>
                                  prev === ev.sequence ? undefined : ev.sequence,
                                )
                              }
                            >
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
                        <details className="eval-traj-delta-group">
                          <summary>消息增量（{deltaEvents.length} 条，默认折叠）</summary>
                          <div className="eval-traj-delta-list">
                            {deltaEvents.map((ev) => {
                              const content: TrajectoryEventContent | undefined =
                                trajectory.contentAccess && "content" in ev
                                  ? (ev.content as TrajectoryEventContent | undefined)
                                  : undefined;
                              return (
                                <div key={`${ev.sequence}-${ev.kind}`}>
                                  <span className="eval-mono">#{ev.sequence}</span>
                                  {trajectory.contentAccess
                                    ? (content?.text ?? "（无文本载荷）")
                                    : "（正文已脱敏）"}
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
