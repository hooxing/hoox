import { createPortal } from "react-dom";
import {
  ApartmentOutlined,
  ToolOutlined,
  MessageOutlined,
  LoadingOutlined,
} from "@ant-design/icons";
import { AssistantMarkdown } from "@hoox/chat-ui/markdown";
import { PlaygroundArtifacts } from "./playground-artifacts.js";
import { CopyOutlined, InfoCircleOutlined } from "@ant-design/icons";
import { Button, Tooltip } from "antd";
import { PlatformDate } from "./platform-page.js";
import { WorkspacePageHead } from "./workspace-page-head.js";
import { projectInternalTrajectory } from "@hoox/trajectory";
import {
  type FormEvent,
  createContext,
  useContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { adminErrorMessage } from "./admin-error-message.js";
import type { AgentDefinitionApiContract } from "./control-api.js";
import {
  type AgentRevisionSummaryItem,
  buildRevisionLabelMap,
  formatRevisionLabel,
  lookupRevisionLabel,
} from "./evaluation-revision-labels.js";
import {
  type RunDetailDto,
  type RunExplorerApiContract,
  type RunListFilters,
  type RunOrigin,
  type RunPageDto,
  type RunStatus,
  type RunSummaryDto,
  type RunTimelineRecordDto,
  type RunTrajectoryDto,
  type RunTrajectoryPageDto,
  type RunTrajectoryRecordDto,
  runOrigins,
  runStatuses,
} from "./run-explorer-api.js";

export async function loadTrajectoryPages(
  readPage: NonNullable<RunExplorerApiContract["readTrajectory"]>,
  tenantId: string,
  runId: string,
  attemptId: string,
  onProgress: (progress: { readonly events: number; readonly bytes: number }) => void,
  limits = { events: 50_000, bytes: 20 * 1024 * 1024 },
) {
  const events: RunTrajectoryPageDto["events"][number][] = [];
  let loadedBytes = 0;
  let truncatedEvents = 0;
  let cursor: string | undefined;
  let partial = false;
  let limitReached = false;
  let hasNextPage = true;
  while (hasNextPage) {
    const page = await readPage(tenantId, runId, attemptId, cursor);
    if (
      events.length + page.events.length > limits.events ||
      loadedBytes + page.bytes > limits.bytes
    ) {
      partial = true;
      limitReached = true;
      onProgress({ events: events.length, bytes: loadedBytes });
      break;
    }
    for (const pageEvent of page.events) {
      if (pageEvent.truncated === true) {
        partial = true;
        truncatedEvents += 1;
      }
      events.push(pageEvent);
    }
    loadedBytes += page.bytes;
    onProgress({ events: events.length, bytes: loadedBytes });
    hasNextPage = !limitReached && page.hasMore && page.nextCursor !== undefined;
    if (!hasNextPage) break;
    cursor = page.nextCursor;
  }
  const sessions = new Map<string, typeof events>();
  for (const event of events) {
    const sessionId = JSON.stringify([event.agentThreadId, event.agentTurnId]);
    const session = sessions.get(sessionId) ?? [];
    session.push(event);
    sessions.set(sessionId, session);
  }
  const projected = [...sessions.entries()].map(([sessionId, sessionEvents]) => {
    const projection = projectInternalTrajectory(
      sessionEvents.map(({ agentThreadId: _thread, agentTurnId: _turn, ...event }) => event),
    );
    const thread = sessionEvents[0]?.agentThreadId;
    const main = !thread || thread === "main";
    const sessionLabel = main ? "" : `子任务：${thread}`;
    const sessionTimestamps = sessionEvents
      .map((event) => Date.parse(event.occurredAt))
      .filter(Number.isFinite);
    const sessionStart = sessionTimestamps.length > 0 ? Math.min(...sessionTimestamps) : 0;
    return { sessionId, sessionLabel, projection, sessionStart };
  });
  const timestamps = events.map((event) => Date.parse(event.occurredAt)).filter(Number.isFinite);
  const firstTimestamp = timestamps.length > 0 ? Math.min(...timestamps) : 0;
  const projections = projected
    .flatMap(({ sessionId, sessionLabel, projection, sessionStart }) =>
      projection.records.map((record, order) => ({
        ...record,
        id: `${encodeURIComponent(sessionId)}:${record.id}`,
        sessionId,
        sessionLabel,
        // 会话内保留投影的单调相对时间，跨会话只用会话起点的墙钟差对齐，避免同毫秒事件乱序。
        monotonicOffsetMs: Math.max(0, sessionStart - firstTimestamp) + record.monotonicOffsetMs,
        order,
      })),
    )
    .sort(
      (left, right) =>
        left.monotonicOffsetMs - right.monotonicOffsetMs ||
        (left.sessionId === right.sessionId
          ? left.order - right.order
          : left.sessionId.localeCompare(right.sessionId)),
    );
  const sessionStats = projected.map(({ projection }) => projection.stats);
  const recordsByTurn = new Map<string, typeof projections>();
  for (const record of projections) {
    const key = JSON.stringify([record.sessionId, record.turn]);
    const group = recordsByTurn.get(key) ?? [];
    group.push(record);
    recordsByTurn.set(key, group);
  }
  const turns = projected.flatMap(({ sessionId, sessionLabel, projection }) =>
    projection.turns.map((turn) => ({
      ...turn,
      sessionId,
      sessionLabel,
      records: recordsByTurn.get(JSON.stringify([sessionId, turn.turn])) ?? [],
    })),
  );
  const stats =
    sessionStats.length === 1 && sessionStats[0] !== undefined
      ? sessionStats[0]
      : (() => {
          const totals = sessionStats.reduce(
            (total, item) => ({
              events: total.events + item.events,
              records: total.records + item.records,
              turns: total.turns + item.turns,
              calls: total.calls + item.calls,
              failedCalls: total.failedCalls + item.failedCalls,
              inputTokens: total.inputTokens + item.inputTokens,
              outputTokens: total.outputTokens + item.outputTokens,
              cacheReadTokens: total.cacheReadTokens + item.cacheReadTokens,
              cacheWriteTokens: total.cacheWriteTokens + item.cacheWriteTokens,
              modelDurationMs: total.modelDurationMs + item.modelDurationMs,
              modelWaitDurationMs:
                total.modelWaitDurationMs === null || item.modelWaitDurationMs === null
                  ? null
                  : total.modelWaitDurationMs + item.modelWaitDurationMs,
              durationMs: Math.max(total.durationMs, item.durationMs),
            }),
            {
              events: 0,
              records: 0,
              turns: 0,
              calls: 0,
              failedCalls: 0,
              inputTokens: 0,
              outputTokens: 0,
              cacheReadTokens: 0,
              cacheWriteTokens: 0,
              modelDurationMs: 0,
              modelWaitDurationMs: 0 as number | null,
              durationMs: 0,
            },
          );
          const cacheDenominator = totals.inputTokens + totals.cacheReadTokens;
          return {
            ...totals,
            outputTokensPerSecond:
              totals.modelDurationMs > 0
                ? (totals.outputTokens / totals.modelDurationMs) * 1_000
                : null,
            cacheHitRate: cacheDenominator > 0 ? totals.cacheReadTokens / cacheDenominator : null,
          };
        })();
  return {
    turns,
    records: projections,
    stats,
    partial,
    loadedEvents: events.length,
    loadedBytes,
    truncatedEvents,
  };
}

export const runStatusLabels: Readonly<Record<RunStatus, string>> = {
  queued: "排队中",
  running: "运行中",
  waiting: "等待回答",
  succeeded: "成功",
  failed: "失败",
  recovery_required: "需要恢复",
  cancelled: "已取消",
};

const runOriginLabels: Readonly<Record<RunOrigin, string>> = {
  normal: "工作台",
  evaluation: "评测",
  playground: "Playground",
  api: "API",
};

const recordKindLabels: Readonly<Record<string, string>> = {
  state: "状态",
  reasoning: "推理",
  assistant: "回复",
  tool: "工具",
  waiting: "等待",
  recovery: "恢复",
  runtime: "运行时",
  error: "错误",
};

type TimePreset = "all" | "24h" | "7d" | "30d" | "custom";

function formatDate(value: string | undefined): string {
  if (value === undefined) return "—";
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? "—" : date.toLocaleString("zh-CN", { hour12: false });
}

export function formatDuration(value: number | undefined): string {
  if (value === undefined) return "—";
  if (value < 1_000) return `${Math.round(value)} ms`;
  if (value < 60_000) return `${(value / 1_000).toFixed(1)} s`;
  const minutes = Math.floor(value / 60_000);
  const seconds = Math.round((value % 60_000) / 1_000);
  return `${minutes} 分 ${seconds} 秒`;
}

function formatCount(value: number | undefined): string {
  return (value ?? 0).toLocaleString("zh-CN");
}

function displayedRunStatus(run: RunSummaryDto): string {
  return run.latestAttemptStatus === "recovery_required" ? "recovery_required" : run.status;
}

function statusLabel(value: string): string {
  return runStatusLabels[value as RunStatus] ?? value;
}

function originLabel(origin: string | null): string {
  if (origin === null) return "未记录";
  return runOriginLabels[origin as RunOrigin] ?? origin;
}

/**
 * 统一以运行账本 run.usage 计算全部 Token 与缓存统计，确保列表、详情顶部 KPI 与详情底部汇总 100% 一致。
 */
export function computeRunUsageMetrics(usage: RunSummaryDto["usage"]) {
  const totalInputTokens = usage.inputTokens + usage.cacheReadTokens;
  const totalTokens = totalInputTokens + usage.outputTokens;
  const cacheHitRate = totalInputTokens > 0 ? usage.cacheReadTokens / totalInputTokens : null;
  const outputTokensPerSecond =
    usage.generationDurationMs > 0
      ? usage.outputTokens / (usage.generationDurationMs / 1_000)
      : null;
  return {
    totalInputTokens,
    totalTokens,
    cacheHitRate,
    outputTokensPerSecond,
  };
}

function formatCacheHitRate(rate: number | null): string {
  if (rate === null) return "—";
  const pct = Number((rate * 100).toFixed(1));
  return Number.isInteger(pct) ? `${pct}%` : `${pct.toFixed(1)}%`;
}

function copyText(text: string) {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    void navigator.clipboard.writeText(text).catch(() => undefined);
  }
}

/** datetime-local 输入按浏览器本地时区解释，提交前转为 UTC ISO 时间。 */
export function localInputToIso(value: string): string | undefined {
  if (value.length === 0) return undefined;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.valueOf())) return undefined;
  const normalized = parsed.toISOString();
  return isoToLocalInput(normalized) === value ? normalized : undefined;
}

export function isoToLocalInput(value: string | null): string {
  if (value === null) return "";
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp)
    ? new Date(timestamp - new Date(timestamp).getTimezoneOffset() * 60_000)
        .toISOString()
        .slice(0, 16)
    : "";
}

function resolveTimeRange(
  preset: TimePreset,
  customFrom: string,
  customTo: string,
): { readonly createdFrom?: string; readonly createdTo?: string } {
  if (preset === "all") return {};
  if (preset === "custom") {
    const from = localInputToIso(customFrom);
    const to = localInputToIso(customTo);
    return {
      ...(from === undefined ? {} : { createdFrom: from }),
      ...(to === undefined ? {} : { createdTo: to }),
    };
  }
  const now = Date.now();
  const hours = preset === "24h" ? 24 : preset === "7d" ? 24 * 7 : 24 * 30;
  return {
    createdFrom: new Date(now - hours * 3_600_000).toISOString(),
  };
}

interface ExtractedRunError {
  readonly code?: string | undefined;
  readonly message: string;
  readonly location?: string | undefined;
  readonly trajectoryRecordId?: string | undefined;
}

function extractTextFromToolResult(value: unknown): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  const content = (value as Record<string, unknown>).content;
  if (!Array.isArray(content)) return undefined;
  const parts = content
    .map((item) =>
      item && typeof item === "object" && typeof (item as Record<string, unknown>).text === "string"
        ? ((item as Record<string, unknown>).text as string).trim()
        : "",
    )
    .filter((text) => text.length > 0);
  return parts.length > 0 ? parts.join("\n") : undefined;
}

function extractRecordCodeAndMessage(
  detail: unknown,
  fallbackSummary: string,
): {
  readonly code?: string | undefined;
  readonly message: string;
  readonly hasDetailedMessage: boolean;
} {
  if (detail && typeof detail === "object") {
    const record = detail as Record<string, unknown>;
    const rawCode = record.code ?? record.errorCode;
    const rawMessage = record.message ?? record.errorMessage;
    const nestedError =
      record.error && typeof record.error === "object"
        ? (record.error as Record<string, unknown>)
        : undefined;
    const nestedEvent =
      record.event && typeof record.event === "object"
        ? (record.event as Record<string, unknown>)
        : undefined;
    const code =
      typeof rawCode === "string" && rawCode.trim()
        ? rawCode.trim()
        : typeof nestedError?.code === "string" && nestedError.code.trim()
          ? nestedError.code.trim()
          : typeof nestedEvent?.code === "string" && nestedEvent.code.trim()
            ? nestedEvent.code.trim()
            : undefined;
    const toolResultText =
      extractTextFromToolResult(record.result) ?? extractTextFromToolResult(nestedEvent?.result);
    const detailedMessage =
      typeof rawMessage === "string" && rawMessage.trim()
        ? rawMessage.trim()
        : typeof nestedError?.message === "string" && nestedError.message.trim()
          ? nestedError.message.trim()
          : typeof nestedEvent?.message === "string" && nestedEvent.message.trim()
            ? nestedEvent.message.trim()
            : toolResultText;
    if (detailedMessage) {
      return { code, message: detailedMessage, hasDetailedMessage: true };
    }
    return { code, message: fallbackSummary, hasDetailedMessage: false };
  }
  return { message: fallbackSummary, hasDetailedMessage: false };
}

function extractRunError(
  detail: RunDetailDto | undefined,
  trajectory: RunTrajectoryDto | undefined,
): ExtractedRunError | undefined {
  if (!detail) return undefined;
  const run = detail.run;
  const isErroredRun =
    run.status === "failed" ||
    run.latestAttemptStatus === "recovery_required" ||
    run.errorCount > 0;

  const trajError = trajectory?.records.findLast((record) => record.isError);
  const timelineError = detail.timeline.records.findLast(
    (record) =>
      record.status === "failed" ||
      record.kind === "error" ||
      record.kind === "recovery" ||
      record.event === "error",
  );
  const parsedTraj = trajError
    ? extractRecordCodeAndMessage(trajError.detail, trajError.summary)
    : undefined;
  const parsedTimeline = timelineError
    ? extractRecordCodeAndMessage(timelineError.detail, timelineError.summary)
    : undefined;

  if (trajError && parsedTraj) {
    return {
      code: parsedTraj.code ?? parsedTimeline?.code,
      message: parsedTraj.hasDetailedMessage
        ? parsedTraj.message
        : parsedTimeline?.hasDetailedMessage
          ? parsedTimeline.message
          : parsedTraj.message,
      location: `发生位置：${trajError.sessionLabel ? trajError.sessionLabel + " · " : ""}第 ${trajError.turn} 轮${run.latestAttemptStatus === "recovery_required" ? " · 本次执行已暂停，等待恢复。" : ""}`,
      trajectoryRecordId: trajError.id,
    };
  }

  if (timelineError && parsedTimeline) {
    return {
      code: parsedTimeline.code,
      message: parsedTimeline.message,
      location: `发生位置：序列 #${timelineError.sequence}${timelineError.step !== undefined ? ` · 第 ${timelineError.step} 步` : ""}${run.latestAttemptStatus === "recovery_required" ? " · 本次执行已暂停，等待恢复。" : ""}`,
    };
  }

  if (isErroredRun) {
    return {
      message:
        run.latestAttemptStatus === "recovery_required"
          ? "本次执行已暂停，等待恢复。"
          : "本次运行未能成功完成，请展开下方轨迹排查异常步骤。",
    };
  }

  return undefined;
}

function RunRow({
  run,
  agentNameById,
  onOpen,
}: {
  readonly run: RunSummaryDto;
  readonly agentNameById: ReadonlyMap<string, string>;
  readonly onOpen: (run: RunSummaryDto) => void;
}) {
  const status = displayedRunStatus(run);
  const metrics = computeRunUsageMetrics(run.usage);
  const agentName =
    run.agentDisplayName ??
    (run.agentDefinitionId ? agentNameById.get(run.agentDefinitionId) : undefined) ??
    run.agentDefinitionId ??
    "未记录 Agent";
  const revisionText =
    run.agentRevisionNumber !== undefined ? `第 ${run.agentRevisionNumber} 版` : undefined;
  const userLabel = run.userEmail ?? run.userDisplayName ?? "未知用户";
  return (
    <tr className="run-row-clickable" onClick={() => onOpen(run)}>
      <td className="run-primary-cell" title={run.userInput ?? "暂无用户输入记录"}>
        <div className="run-question">{run.userInput ?? "暂无用户输入记录"}</div>
        <div className="run-agent-row">
          <strong title={run.agentDefinitionId ?? undefined}>{agentName}</strong>
          {revisionText && <span className="run-inline-pill">{revisionText}</span>}
        </div>
        <div className="run-meta-line">
          <span>{userLabel}</span>
          <span aria-hidden="true">·</span>
          <span>{originLabel(run.origin)}</span>
        </div>
      </td>
      <td>
        <span className={`run-status ${status}`}>{statusLabel(status)}</span>
        {run.latestAttemptStatus === "recovery_required" && (
          <small className="run-recovery-hint">本次执行已暂停，等待恢复。</small>
        )}
      </td>
      <td>
        <PlatformDate value={run.createdAt} />
      </td>
      <td className="tnum">{formatDuration(run.durationMs)}</td>
      <td className="run-token-cell">
        <div className="tnum">
          <strong>{formatCount(metrics.totalInputTokens)}</strong> /{" "}
          {formatCount(run.usage.outputTokens)}
        </div>
        <div className="run-token-sub eval-mono">
          {run.usage.cacheReadTokens > 0
            ? `含缓存 ${formatCount(run.usage.cacheReadTokens)} (${formatCacheHitRate(metrics.cacheHitRate)})`
            : "缓存命中 0"}
        </div>
      </td>
      <td className="run-table-actions">
        <div className="run-table-actions-inner">
          <button
            type="button"
            className="text-button"
            onClick={(event) => {
              event.stopPropagation();
              copyText(run.runId);
            }}
            aria-label="复制运行 ID"
            title={run.runId}
          >
            <CopyOutlined />
          </button>
          <button
            type="button"
            className="run-view-btn"
            onClick={(event) => {
              event.stopPropagation();
              onOpen(run);
            }}
          >
            查看
          </button>
        </div>
      </td>
    </tr>
  );
}

/**
 * 运行记录列表。按 Agent 名称、状态（含需要恢复）与时间快捷预设筛选。
 */
export function RunExplorerList({
  api,
  agentApi,
  onOpen,
}: {
  readonly api: RunExplorerApiContract;
  readonly agentApi?: Partial<AgentDefinitionApiContract> | undefined;
  readonly onOpen: (run: RunSummaryDto) => void;
}) {
  const [initialFilters] = useState<RunListFilters>(() => {
    const initialParams = new URLSearchParams(window.location.search);
    const initialTenantId = initialParams.get("tenantId") ?? "";
    const initialAgentDefinitionId = initialParams.get("agentDefinitionId") ?? "";
    const initialAgentRevisionId = initialParams.get("agentRevisionId") ?? "";
    const rawOrigin = initialParams.get("origin");
    const initialOrigin = runOrigins.find((value) => value === rawOrigin);
    const rawStatus = initialParams.get("status");
    const initialStatus = runStatuses.find((value) => value === rawStatus);
    const initialFrom = initialParams.get("createdFrom");
    const initialTo = initialParams.get("createdTo");
    return {
      ...(initialTenantId ? { tenantId: initialTenantId } : {}),
      ...(initialAgentDefinitionId ? { agentDefinitionId: initialAgentDefinitionId } : {}),
      ...(initialAgentRevisionId ? { agentRevisionId: initialAgentRevisionId } : {}),
      ...(initialOrigin ? { origin: initialOrigin } : {}),
      ...(initialStatus ? { status: initialStatus } : {}),
      ...(initialFrom ? { createdFrom: initialFrom } : {}),
      ...(initialTo ? { createdTo: initialTo } : {}),
    };
  });
  const initialParams = new URLSearchParams(window.location.search);
  const initialTenantId = initialParams.get("tenantId") ?? "";
  const initialAgentDefinitionId = initialParams.get("agentDefinitionId") ?? "";
  const initialAgentRevisionId = initialParams.get("agentRevisionId") ?? "";
  const rawOrigin = initialParams.get("origin");
  const initialOrigin = runOrigins.find((value) => value === rawOrigin);
  const rawStatus = initialParams.get("status");
  const initialStatus = runStatuses.find((value) => value === rawStatus);
  const initialFrom = initialParams.get("createdFrom");
  const initialTo = initialParams.get("createdTo");

  const [tenantId, setTenantId] = useState(initialTenantId);
  const [agentDefinitionId, setAgentDefinitionId] = useState(initialAgentDefinitionId);
  const [agentRevisionId, setAgentRevisionId] = useState(initialAgentRevisionId);
  const [origin, setOrigin] = useState<RunListFilters["origin"] | "">(initialOrigin ?? "");
  const [status, setStatus] = useState<RunStatus | "">(initialStatus ?? "");
  const [timePreset, setTimePreset] = useState<TimePreset>(
    initialFrom || initialTo ? "custom" : "all",
  );
  const [createdFrom, setCreatedFrom] = useState(isoToLocalInput(initialFrom));
  const [createdTo, setCreatedTo] = useState(isoToLocalInput(initialTo));
  const [search, setSearch] = useState("");
  const [moreOpen, setMoreOpen] = useState(
    Boolean(initialTenantId || initialOrigin || initialAgentRevisionId || initialFrom || initialTo),
  );
  const [filters, setFilters] = useState<RunListFilters>(initialFilters);
  const [page, setPage] = useState<RunPageDto>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  const [agentOptions, setAgentOptions] = useState<
    readonly { readonly id: string; readonly name: string }[]
  >([]);
  const [revisionOptions, setRevisionOptions] = useState<readonly AgentRevisionSummaryItem[]>([]);

  useEffect(() => {
    let active = true;
    if (typeof agentApi?.listAgentDefinitions !== "function") return;
    void agentApi
      .listAgentDefinitions()
      .then((list) => {
        if (!active) return;
        setAgentOptions(
          list.items.map(({ definition, revision }) => ({
            id: definition.id,
            name: revision?.displayName ?? definition.id,
          })),
        );
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [agentApi]);

  useEffect(() => {
    let active = true;
    if (!agentDefinitionId || typeof agentApi?.listAgentRevisions !== "function") {
      setRevisionOptions([]);
      return;
    }
    void agentApi
      .listAgentRevisions(agentDefinitionId)
      .then((history) => {
        if (!active) return;
        setRevisionOptions(history.items);
      })
      .catch(() => {
        if (active) setRevisionOptions([]);
      });
    return () => {
      active = false;
    };
  }, [agentApi, agentDefinitionId]);

  const agentNameById = useMemo(
    () => new Map(agentOptions.map((item) => [item.id, item.name])),
    [agentOptions],
  );
  const revisionMap = useMemo(() => buildRevisionLabelMap(revisionOptions), [revisionOptions]);

  const load = useCallback(
    async (next: RunListFilters, append: boolean) => {
      setBusy(true);
      setError(undefined);
      try {
        const result = await api.listRuns(next);
        setPage((current) =>
          append && current !== undefined
            ? { ...result, items: [...current.items, ...result.items] }
            : result,
        );
      } catch (reason) {
        setError(adminErrorMessage(reason));
      } finally {
        setBusy(false);
      }
    },
    [api],
  );

  useEffect(() => {
    void load(initialFilters, false);
  }, [initialFilters, load]);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const timeRange = resolveTimeRange(timePreset, createdFrom, createdTo);
    const next: RunListFilters = {
      ...(tenantId.trim().length === 0 ? {} : { tenantId: tenantId.trim() }),
      ...(agentDefinitionId.trim() ? { agentDefinitionId: agentDefinitionId.trim() } : {}),
      ...(agentRevisionId.trim() ? { agentRevisionId: agentRevisionId.trim() } : {}),
      ...(origin ? { origin } : {}),
      ...(status === "" ? {} : { status }),
      ...timeRange,
      ...(search.trim() ? { search: search.trim() } : {}),
    };
    setFilters(next);
    void load(next, false);
  };

  const resetFilters = () => {
    setSearch("");
    setAgentDefinitionId("");
    setAgentRevisionId("");
    setStatus("");
    setTimePreset("all");
    setCreatedFrom("");
    setCreatedTo("");
    setOrigin("");
    setTenantId("");
    setFilters({});
    void load({}, false);
  };

  return (
    <section
      className="admin-page agent-page-wide workspace-page run-explorer"
      aria-label="运行记录"
    >
      <WorkspacePageHead
        title="运行记录"
        description={`已显示 ${page?.items.length ?? 0} 条记录 · 查看用户问题、耗时及失败原因。`}
        actions={
          <>
            <Button disabled={busy} onClick={() => void load(filters, false)}>
              刷新
            </Button>
          </>
        }
      />
      <div className="admin-card run-list-card">
        <form id="run-filters" className="run-filters-card" onSubmit={submit}>
          <div className="run-filters-main">
            <input
              aria-label="搜索用户问题"
              className="run-filter-search"
              placeholder="搜索用户问题、会话标题或错误码"
              value={search}
              maxLength={200}
              onChange={(event) => setSearch(event.target.value)}
            />

            {agentOptions.length > 0 ? (
              <select
                aria-label="按 Agent 名称筛选"
                value={agentDefinitionId}
                onChange={(event) => {
                  setAgentDefinitionId(event.target.value);
                  setAgentRevisionId("");
                }}
              >
                <option value="">全部 Agent</option>
                {agentOptions.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            ) : (
              <input
                aria-label="Agent ID"
                placeholder="按 Agent 筛选"
                value={agentDefinitionId}
                onChange={(event) => setAgentDefinitionId(event.target.value)}
              />
            )}

            <select
              aria-label="状态"
              value={status}
              onChange={(event) => setStatus(event.target.value as RunStatus | "")}
            >
              <option value="">全部状态</option>
              {runStatuses.map((value) => (
                <option key={value} value={value}>
                  {runStatusLabels[value]}
                </option>
              ))}
            </select>

            <select
              aria-label="时间范围"
              value={timePreset}
              onChange={(event) => {
                const next = event.target.value as TimePreset;
                setTimePreset(next);
                if (next === "custom") setMoreOpen(true);
              }}
            >
              <option value="all">全部时间</option>
              <option value="24h">最近 24 小时</option>
              <option value="7d">最近 7 天</option>
              <option value="30d">最近 30 天</option>
              <option value="custom">自定义时间段…</option>
            </select>

            <button
              type="button"
              className="text-button run-more-toggle"
              aria-expanded={moreOpen}
              onClick={() => setMoreOpen((prev) => !prev)}
            >
              {moreOpen ? "收起筛选 ▴" : "更多筛选 ▾"}
            </button>

            <Button autoInsertSpace={false} htmlType="submit" disabled={busy}>
              查询
            </Button>
            <button type="button" className="text-button" disabled={busy} onClick={resetFilters}>
              重置
            </button>
          </div>

          {moreOpen && (
            <div className="run-filters-extra">
              <label>
                运行来源
                <select
                  aria-label="运行来源"
                  value={origin}
                  onChange={(event) =>
                    setOrigin(event.target.value as RunListFilters["origin"] | "")
                  }
                >
                  <option value="">全部来源</option>
                  <option value="normal">工作台</option>
                  <option value="evaluation">评测</option>
                  <option value="playground">Playground</option>
                  <option value="api">API</option>
                </select>
              </label>

              <label>
                空间
                <input
                  aria-label="空间"
                  value={tenantId}
                  maxLength={256}
                  placeholder="全部空间"
                  onChange={(event) => setTenantId(event.target.value)}
                />
              </label>

              {revisionOptions.length > 0 ? (
                <label>
                  Agent 版本
                  <select
                    aria-label="Agent 版本"
                    value={agentRevisionId}
                    onChange={(event) => setAgentRevisionId(event.target.value)}
                  >
                    <option value="">全部版本</option>
                    {revisionOptions.map((item) => {
                      const info = lookupRevisionLabel(revisionMap, agentDefinitionId, item.id);
                      return (
                        <option key={item.id} value={item.id}>
                          {formatRevisionLabel({ info, fallbackStatus: item.status })}
                        </option>
                      );
                    })}
                  </select>
                </label>
              ) : (
                <label>
                  Agent 版本
                  <input
                    aria-label="Revision ID"
                    placeholder={agentDefinitionId ? "全部版本" : "请先选择 Agent"}
                    disabled={agentOptions.length > 0 && !agentDefinitionId}
                    value={agentRevisionId}
                    onChange={(event) => setAgentRevisionId(event.target.value)}
                  />
                </label>
              )}

              {timePreset === "custom" && (
                <>
                  <label>
                    创建不早于
                    <input
                      aria-label="创建不早于"
                      type="datetime-local"
                      value={createdFrom}
                      onChange={(event) => setCreatedFrom(event.target.value)}
                    />
                  </label>
                  <label>
                    创建不晚于
                    <input
                      aria-label="创建不晚于"
                      type="datetime-local"
                      value={createdTo}
                      onChange={(event) => setCreatedTo(event.target.value)}
                    />
                  </label>
                </>
              )}
            </div>
          )}
        </form>

        {error !== undefined && (
          <div className="error-banner" role="alert">
            {error}
          </div>
        )}

        {page === undefined ? (
          <p className="empty-state">{busy ? "正在读取运行记录…" : "暂无数据。"}</p>
        ) : page.items.length === 0 ? (
          <p className="empty-state">没有符合条件的运行记录。</p>
        ) : (
          <>
            <div className="run-table-wrap">
              <table className="admin-table run-table">
                <thead>
                  <tr>
                    <th>提问 / Agent</th>
                    <th>状态</th>
                    <th>创建时间</th>
                    <th>耗时</th>
                    <th>
                      Token（总输入 / 输出）{" "}
                      <Tooltip title="总输入 = 新输入 + 缓存命中，与运行详情一致。">
                        <button type="button" className="run-info" aria-label="Token 统计说明">
                          <InfoCircleOutlined />
                        </button>
                      </Tooltip>
                    </th>
                    <th>
                      操作{" "}
                      <Tooltip title="点击行或查看按钮可打开运行详情。">
                        <button type="button" className="run-info" aria-label="如何查看详情">
                          <InfoCircleOutlined />
                        </button>
                      </Tooltip>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {page.items.map((run) => (
                    <RunRow
                      key={`${run.tenantId}/${run.runId}`}
                      run={run}
                      agentNameById={agentNameById}
                      onOpen={onOpen}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        {page?.nextCursor !== undefined && (
          <button
            type="button"
            className="quiet-button run-load-more"
            disabled={busy}
            onClick={() => {
              if (page.nextCursor !== undefined)
                void load({ ...filters, cursor: page.nextCursor }, true);
            }}
          >
            加载更多
          </button>
        )}
      </div>
    </section>
  );
}

function detailText(record: RunTimelineRecordDto): string | undefined {
  const text = record.detail?.text;
  return typeof text === "string" && text.length > 0 ? text : undefined;
}

const RunMoreTarget = createContext<HTMLElement | null>(null);

function toolAction(name: unknown, fallback: string) {
  const labels: Record<string, string> = {
    web_fetch: "读取网页",
    web_search: "搜索网页",
    read: "读取文件",
    write: "写入文件",
    edit: "编辑文件",
    bash: "执行命令",
    run_code: "运行代码",
    list_agents: "查看子任务",
    spawn_agent: "创建子任务",
    publish_artifact: "发布文件",
  };
  if (typeof name === "string" && labels[name]) return labels[name];
  return /[一-龥]/u.test(fallback) && !/[a-z_]{2,}/i.test(fallback) ? fallback : "调用工具";
}

function TimelineRecord({
  record,
  showContent,
}: {
  readonly record: RunTimelineRecordDto;
  readonly showContent: boolean;
}) {
  const text = showContent ? detailText(record) : undefined;
  const tool = record.kind === "tool";
  const label = tool
    ? toolAction(record.detail?.name ?? record.detail?.toolName ?? record.event, record.summary)
    : record.kind === "assistant"
      ? "回复"
      : record.kind === "reasoning"
        ? "思考"
        : (recordKindLabels[record.kind] ?? "执行");
  const info = showContent ? record.detail : undefined;
  const line = (
    <>
      <span aria-hidden="true">
        {tool ? (
          <ToolOutlined />
        ) : record.kind === "reasoning" ? (
          <LoadingOutlined />
        ) : (
          <MessageOutlined />
        )}
      </span>
      <strong>{label}</strong>
      {record.durationMs != null && <small>{formatDuration(record.durationMs)}</small>}
    </>
  );
  return (
    <li className={`conversation-action ${record.status === "failed" ? "is-error" : ""}`}>
      {info && record.kind !== "assistant" ? (
        <details>
          <summary>{line}</summary>
          <pre className="run-timeline-content">{JSON.stringify(info, null, 2)}</pre>
        </details>
      ) : (
        <div className="conversation-line">{line}</div>
      )}
      {record.kind === "assistant" && (text || record.summary) ? (
        <div className="run-reply">
          <AssistantMarkdown text={text ?? record.summary} />
        </div>
      ) : (
        !tool && record.summary !== label && <p>{record.summary}</p>
      )}
    </li>
  );
}

/**
 * 持有正文权限的管理员自动读取正文并静默写审计；正文仅保存在组件状态中，切换 Attempt 或离开即丢弃。
 */
export function RunExplorerDetail({
  api,
  agentApi,
  tenantId,
  runId,
  onBack,
  onOpenAgent,
  live = false,
}: {
  readonly api: RunExplorerApiContract;
  readonly agentApi?: Partial<AgentDefinitionApiContract> | undefined;
  readonly tenantId: string;
  readonly runId: string;
  readonly onBack?: () => void;
  readonly onOpenAgent?: ((definitionId: string, revisionId?: string) => void) | undefined;
  readonly live?: boolean;
}) {
  const [moreTarget, setMoreTarget] = useState<HTMLElement | null>(null);
  const [attemptId, setAttemptId] = useState<string>();
  const [detail, setDetail] = useState<RunDetailDto>();
  const [error, setError] = useState<string>();
  const [reload, setReload] = useState(0);
  const [trajectorySnapshot, setTrajectorySnapshot] = useState<RunTrajectoryDto>();
  const [focusRecordRequest, setFocusRecordRequest] = useState<{
    readonly recordId: string;
    readonly seq: number;
  }>();
  const [resolvedRevision, setResolvedRevision] = useState<AgentRevisionSummaryItem>();
  const [resolvedAgentName, setResolvedAgentName] = useState<string>();
  const focusSeqRef = useRef(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reload 只用于读取失败后手动刷新，不重新受理 Run。
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    setDetail(undefined);
    setTrajectorySnapshot(undefined);
    setError(undefined);
    async function readOutline() {
      try {
        const next = await api.getRun(tenantId, runId, attemptId);
        if (cancelled) return;
        setDetail(next);
        // 活跃 Run 仍定时刷新；管理员每次详情读取都由服务端独立记录审计。
        if (live && ["queued", "running", "waiting"].includes(next.run.status)) {
          timer = setTimeout(() => void readOutline(), 2000);
        }
      } catch (reason) {
        if (cancelled) return;
        setDetail(undefined);
        setError(adminErrorMessage(reason));
      }
    }
    void readOutline();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [api, tenantId, runId, attemptId, live, reload]);

  const run = detail?.run;

  // 若后端暂未直出 agentRevisionNumber，前端优雅降级通过 listAgentRevisions 回查版本可读名称。
  useEffect(() => {
    let active = true;
    const defId = run?.agentDefinitionId;
    const revId = run?.agentRevisionId;
    if (!defId || typeof agentApi?.listAgentRevisions !== "function") {
      setResolvedRevision(undefined);
      setResolvedAgentName(undefined);
      return;
    }
    if (run.agentRevisionNumber !== undefined && run.agentDisplayName) {
      setResolvedRevision(undefined);
      setResolvedAgentName(undefined);
      return;
    }
    void agentApi
      .listAgentRevisions(defId)
      .then((history) => {
        if (!active) return;
        const matched = revId ? history.items.find((item) => item.id === revId) : undefined;
        setResolvedRevision(matched);
        setResolvedAgentName(matched?.displayName ?? history.items[0]?.displayName);
      })
      .catch(() => {
        if (active) {
          setResolvedRevision(undefined);
          setResolvedAgentName(undefined);
        }
      });
    return () => {
      active = false;
    };
  }, [
    agentApi,
    run?.agentDefinitionId,
    run?.agentRevisionId,
    run?.agentRevisionNumber,
    run?.agentDisplayName,
  ]);

  const usageMetrics = run ? computeRunUsageMetrics(run.usage) : undefined;
  const extractedError = useMemo(
    () => extractRunError(detail, trajectorySnapshot),
    [detail, trajectorySnapshot],
  );
  const agentName =
    run?.agentDisplayName ?? resolvedAgentName ?? run?.agentDefinitionId ?? "未记录";
  const revisionNumber = run?.agentRevisionNumber ?? resolvedRevision?.revision;
  const revisionStatus = run?.agentRevisionStatus ?? resolvedRevision?.status;
  const revisionNotes = run?.agentRevisionNotes ?? resolvedRevision?.versionNotes;
  const revisionLabel =
    revisionNumber !== undefined
      ? `第 ${revisionNumber} 版${revisionNotes?.trim() ? ` · ${revisionNotes.trim()}` : ""}`
      : (run?.agentRevisionId ?? "未记录");

  return (
    <section className="admin-page agent-page-wide workspace-page run-detail" aria-label="运行详情">
      {!live && (
        <WorkspacePageHead
          title={run?.userInput || run?.threadTitle || "运行详情"}
          description={
            <span className="run-detail-subline">
              {run && (
                <>
                  <span className={`run-status ${displayedRunStatus(run)}`}>
                    {statusLabel(displayedRunStatus(run))}
                  </span>
                  <span>{formatDate(run.createdAt)}</span>
                </>
              )}
              <button type="button" className="text-button" onClick={() => copyText(runId)}>
                复制 ID
              </button>
            </span>
          }
          parent={onBack ? { label: "运行记录", onBack } : undefined}
          actions={
            run !== undefined &&
            run.attempts.length > 0 && (
              <label className="run-attempt-inline">
                <span>执行次数</span>
                <select
                  aria-label="选择执行记录"
                  value={detail?.attemptId ?? ""}
                  onChange={(event) => setAttemptId(event.target.value)}
                >
                  {run.attempts.map((attempt, index) => (
                    <option key={attempt.attemptId} value={attempt.attemptId}>
                      #{index + 1} · {statusLabel(attempt.status)} · {formatDate(attempt.createdAt)}
                    </option>
                  ))}
                </select>
              </label>
            )
          }
        />
      )}
      <div className="admin-card run-detail-body">
        {error !== undefined && (
          <div className="error-banner" role="alert">
            {error}
            <button
              type="button"
              className="text-button"
              onClick={() => setReload((value) => value + 1)}
            >
              重新读取轨迹
            </button>
          </div>
        )}

        {extractedError && (
          <section className="run-error-summary-card" role="alert" aria-label="错误摘要">
            <div className="run-error-summary-copy">
              <div className="run-error-summary-head">
                <strong>
                  {run?.latestAttemptStatus === "recovery_required"
                    ? "运行异常中断"
                    : "运行执行失败"}
                </strong>
                {extractedError.code && (
                  <>
                    <code className="run-error-code-pill eval-mono">{extractedError.code}</code>
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => copyText(extractedError.code ?? "")}
                    >
                      复制错误码
                    </button>
                  </>
                )}
              </div>
              <div className="run-error-summary-message">{extractedError.message}</div>
              {extractedError.location && (
                <div className="run-error-summary-loc">{extractedError.location}</div>
              )}
            </div>
            {extractedError.trajectoryRecordId && (
              <button
                type="button"
                className="quiet-button run-jump-error-btn"
                onClick={() => {
                  focusSeqRef.current += 1;
                  setFocusRecordRequest({
                    recordId: extractedError.trajectoryRecordId ?? "",
                    seq: focusSeqRef.current,
                  });
                }}
              >
                定位到轨迹错误行 ↓
              </button>
            )}
          </section>
        )}

        {run &&
          usageMetrics &&
          (live ? (
            <div className="playground-run-meta">
              <span>
                {statusLabel(displayedRunStatus(run))} · {formatDuration(run.durationMs)} ·{" "}
                {formatCount(usageMetrics.totalTokens)} Token
              </span>
              <a
                href={`${import.meta.env.BASE_URL}runs/${encodeURIComponent(tenantId)}/${encodeURIComponent(runId)}`}
              >
                完整运行记录
              </a>
            </div>
          ) : (
            <section className="run-detail-metrics" aria-label="运行关键指标">
              {[
                [
                  "调用次数（模型 / 工具）",
                  `${formatCount(run.modelCalls)} / ${formatCount(run.toolCalls)}`,
                ],
                ["耗时", formatDuration(run.durationMs)],
                ["Token", formatCount(usageMetrics.totalTokens)],
                ["缓存命中率", formatCacheHitRate(usageMetrics.cacheHitRate)],
              ].map(([label, value]) => (
                <span className="run-kpi-card" key={label}>
                  <small>{label}</small>
                  <strong>{value}</strong>
                </span>
              ))}
              {run.latestAttemptStatus === "recovery_required" && (
                <small>本次执行已暂停，等待恢复。</small>
              )}
            </section>
          ))}
        {detail?.contentAccess && run?.userInput && (
          <section className="run-question-full">
            <h3>提问</h3>
            <p>{run.userInput}</p>
          </section>
        )}
        {detail !== undefined ? (
          <section aria-label="执行过程" className="run-process">
            <h3>执行过程</h3>
            <RunMoreTarget.Provider value={moreTarget}>
              <RunAttemptTimeline
                key={`${detail.attemptId}/${detail.contentAccess}`}
                api={api}
                tenantId={tenantId}
                runId={runId}
                live={live}
                detail={detail}
                focusRecordRequest={focusRecordRequest}
                onTrajectoryLoaded={setTrajectorySnapshot}
              />
            </RunMoreTarget.Provider>
          </section>
        ) : (
          !error && (
            <p className="empty-state" role="status">
              正在读取运行…
            </p>
          )
        )}
        {live &&
          detail?.contentAccess &&
          run &&
          ["succeeded", "failed", "cancelled"].includes(run.status) && (
            <PlaygroundArtifacts threadId={run.threadId} runId={runId} />
          )}
        {!live && detail?.contentAccess && run?.feedback !== undefined && (
          <section className="run-feedback-card" aria-label="终端用户反馈">
            <h3>终端用户反馈</h3>
            {run.feedback.length === 0 ? (
              <p className="run-feedback-empty">暂无反馈</p>
            ) : (
              run.feedback.map((feedback) => (
                <article key={feedback.userId} className="run-feedback-item">
                  <strong>{feedback.rating === "up" ? "点赞" : "点踩"}</strong>
                  <small>
                    {" "}
                    · {feedback.userId} · {formatDate(feedback.updatedAt)}
                  </small>
                  {feedback.comment !== undefined && <p>{feedback.comment}</p>}
                </article>
              ))
            )}
          </section>
        )}
        {run && (
          <details className="run-more">
            <summary>更多</summary>
            <div ref={setMoreTarget} />
            {run !== undefined && (
              <section className="run-identity-strip" aria-label="执行归属与上下文">
                <div className="run-id-cell">
                  <span className="run-id-label">所属 Agent</span>
                  <div className="run-id-val">
                    {run.agentDefinitionId && onOpenAgent ? (
                      <button
                        type="button"
                        className="text-button run-agent-link"
                        title={run.agentDefinitionId}
                        onClick={() => onOpenAgent(run.agentDefinitionId ?? "")}
                      >
                        {agentName} ↗
                      </button>
                    ) : (
                      <strong title={run.agentDefinitionId ?? undefined}>{agentName}</strong>
                    )}
                  </div>
                </div>
                <div className="run-id-cell">
                  <span className="run-id-label">执行版本</span>
                  <div className="run-id-val">
                    {run.agentDefinitionId && run.agentRevisionId && onOpenAgent ? (
                      <button
                        type="button"
                        className="text-button run-agent-link"
                        title={run.agentRevisionId}
                        onClick={() =>
                          onOpenAgent(run.agentDefinitionId ?? "", run.agentRevisionId ?? undefined)
                        }
                      >
                        {revisionLabel}
                      </button>
                    ) : (
                      <span title={run.agentRevisionId ?? undefined}>{revisionLabel}</span>
                    )}
                    {revisionStatus && (
                      <span className="run-inline-pill">
                        {revisionStatus === "published"
                          ? "已发布"
                          : revisionStatus === "draft"
                            ? "草稿"
                            : revisionStatus === "revoked"
                              ? "已撤销"
                              : revisionStatus}
                      </span>
                    )}
                  </div>
                </div>
                <div className="run-id-cell">
                  <span className="run-id-label">发起用户与空间</span>
                  <div className="run-id-val" title={`空间 ID：${tenantId}`}>
                    <span>{run.userEmail ?? run.userDisplayName ?? "未知用户"}</span>
                  </div>
                </div>
                <div className="run-id-cell">
                  <span className="run-id-label">运行来源</span>
                  <div className="run-id-val">
                    <span
                      className={`run-inline-pill${run.origin === "evaluation" ? " is-eval" : ""}`}
                    >
                      {originLabel(run.origin)}
                    </span>
                  </div>
                </div>
              </section>
            )}

            <p>失败工具 {formatCount(run.failedToolCalls)} 次</p>
            <p>
              新输入 {formatCount(run.usage.inputTokens)} · 缓存读取{" "}
              {formatCount(run.usage.cacheReadTokens)} · 输出 {formatCount(run.usage.outputTokens)}{" "}
              Token
            </p>
          </details>
        )}
      </div>
    </section>
  );
}

function RunAttemptTimeline({
  api,
  tenantId,
  runId,
  detail,
  live,
  focusRecordRequest,
  onTrajectoryLoaded,
}: {
  readonly api: RunExplorerApiContract;
  readonly tenantId: string;
  readonly runId: string;
  readonly detail: RunDetailDto;
  readonly live: boolean;
  readonly focusRecordRequest?: { readonly recordId: string; readonly seq: number } | undefined;
  readonly onTrajectoryLoaded: (trajectory: RunTrajectoryDto | undefined) => void;
}) {
  const [trajectory, setTrajectory] = useState<RunTrajectoryDto>();
  const [trajectoryError, setTrajectoryError] = useState(false);
  const [trajectoryProgress, setTrajectoryProgress] = useState({
    events: 0,
    bytes: 0,
    loading: false,
  });
  useEffect(() => {
    let cancelled = false;
    setTrajectory(undefined);
    onTrajectoryLoaded(undefined);
    setTrajectoryError(false);
    setTrajectoryProgress({ events: 0, bytes: 0, loading: false });
    // Playground 的详情轮询已返回经过审计的最新事件，单次读取的调试快照会遮住后续回复。
    if (live || detail.attemptId === undefined || api.readTrajectory === undefined) return;
    const attemptId = detail.attemptId;
    const readPage = (...args: Parameters<NonNullable<RunExplorerApiContract["readTrajectory"]>>) =>
      api.readTrajectory?.(...args) ?? Promise.reject(new Error("轨迹接口不可用"));
    const readAllPages = async () => {
      setTrajectoryProgress({ events: 0, bytes: 0, loading: true });
      try {
        const result = await loadTrajectoryPages(
          readPage,
          tenantId,
          runId,
          attemptId,
          (progress) => {
            if (!cancelled) setTrajectoryProgress({ ...progress, loading: true });
          },
        );
        if (cancelled) return;
        setTrajectory(result);
        onTrajectoryLoaded(result);
        setTrajectoryProgress({
          events: result.loadedEvents,
          bytes: result.loadedBytes,
          loading: false,
        });
      } catch {
        if (!cancelled) {
          setTrajectoryError(true);
          setTrajectoryProgress((prev) => ({ ...prev, loading: false }));
        }
      }
    };
    void readAllPages();
    return () => {
      cancelled = true;
    };
  }, [api, tenantId, runId, detail.attemptId, live, onTrajectoryLoaded]);

  if (trajectory !== undefined && (trajectory.records.length > 0 || trajectory.partial)) {
    return (
      <DeepSeekTrajectoryDebugger
        trajectory={trajectory}
        questionShown={Boolean(detail.contentAccess && detail.run.userInput)}
        usage={detail.run.usage}
        focusRecordRequest={focusRecordRequest}
      />
    );
  }
  if (trajectoryProgress.loading) {
    return (
      <p className="boundary-note" role="status">
        正在读取完整轨迹：{trajectoryProgress.events.toLocaleString()} 条事件，
        {(trajectoryProgress.bytes / (1024 * 1024)).toFixed(1)} MB
      </p>
    );
  }
  const timeline = detail.timeline;
  return (
    <>
      {trajectoryError && (
        <p className="boundary-note" role="alert">
          完整轨迹读取失败；以下显示现有持久事件时间线，请稍后重试。
        </p>
      )}
      {trajectory !== undefined && trajectory.records.length === 0 && (
        <p className="boundary-note">该运行早于完整轨迹记录，以下显示现有持久事件时间线。</p>
      )}
      {timeline.records.length === 0 ? (
        <p className="empty-state" role="status">
          {live
            ? `${statusLabel(displayedRunStatus(detail.run))}，尚无执行事件。`
            : "该运行早于完整轨迹记录；该执行记录尚无持久事件。"}
        </p>
      ) : (
        <>
          <ol className="run-timeline">
            {timeline.records.map((record) => (
              <TimelineRecord key={record.id} record={record} showContent={detail.contentAccess} />
            ))}
          </ol>
        </>
      )}
    </>
  );
}

// 两个视图共享同一记录窗口；展开长 JSON 不会改变窗口边界。
const trajectoryWindowSize = 20;

function appendSearchTerms(value: unknown, terms: string[]): void {
  if (value === null || typeof value !== "object") {
    terms.push(String(value));
    return;
  }
  for (const [key, item] of Object.entries(value)) {
    terms.push(key);
    appendSearchTerms(item, terms);
  }
}

function assistantReply(record: RunTrajectoryRecordDto) {
  if (record.kind !== "assistant") return;
  const detail = record.detail;
  if (!detail || typeof detail !== "object" || !("message" in detail)) return;
  const message = detail.message;
  if (!message || typeof message !== "object" || !("content" in message)) return;
  if (typeof message.content === "string") return message.content;
  if (Array.isArray(message.content))
    return message.content
      .filter((part) => part?.type === "text" && typeof part.text === "string")
      .map((part) => part.text)
      .join("\n\n");
  return undefined;
}

function TrajectoryDetail({ detail }: { readonly detail: unknown }) {
  const json = useMemo(() => JSON.stringify(detail, null, 2), [detail]);
  return (
    <div className="trajectory-entry-detail">
      <button type="button" className="text-button" onClick={() => copyText(json)}>
        复制 JSON
      </button>
      <pre className="run-timeline-content">{json}</pre>
    </div>
  );
}

export function DeepSeekTrajectoryDebugger({
  trajectory,
  questionShown = false,
  usage: runUsage,
  focusRecordRequest,
}: {
  readonly trajectory: RunTrajectoryDto;
  readonly questionShown?: boolean;
  readonly usage: RunSummaryDto["usage"];
  readonly focusRecordRequest?: { readonly recordId: string; readonly seq: number } | undefined;
}) {
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string>();
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => new Set(trajectory.records.filter((record) => record.isError).map((record) => record.id)),
  );
  const [showDuration, setShowDuration] = useState(true);
  const [showTurns, setShowTurns] = useState(true);
  const [showCalls, setShowCalls] = useState(true);
  const [showSubcalls, setShowSubcalls] = useState(true);
  const [page, setPage] = useState(0);
  const needle = query.trim().toLocaleLowerCase();
  const searching = needle !== "";
  const searchIndex = useMemo(() => {
    if (!searching) return undefined;
    return trajectory.records.map((record) => {
      const terms = [record.label, record.summary];
      appendSearchTerms(record.detail, terms);
      return terms.join(" ").toLocaleLowerCase();
    });
  }, [searching, trajectory.records]);
  const firstQuestion = questionShown
    ? trajectory.records.find((item) => item.kind === "user" && !item.sessionLabel)
    : undefined;
  const records = useMemo(
    () =>
      trajectory.records.filter((record, index) => {
        if (record === firstQuestion) return false;
        if (!showCalls && (record.kind === "tool" || record.kind === "subtool")) return false;
        if (!showSubcalls && record.kind === "subtool") return false;
        return searchIndex === undefined || searchIndex[index]?.includes(needle);
      }),
    [trajectory.records, firstQuestion, needle, searchIndex, showCalls, showSubcalls],
  );

  useEffect(() => {
    if (!focusRecordRequest) return;
    const idx = records.findIndex((record) => record.id === focusRecordRequest.recordId);
    if (idx < 0) return;
    const targetPage = Math.floor(idx / trajectoryWindowSize);
    setPage(targetPage);
    setSelectedId(focusRecordRequest.recordId);
    setExpanded((current) => {
      const next = new Set(current);
      next.add(focusRecordRequest.recordId);
      return next;
    });
    const el = document.querySelector<HTMLElement>(
      `[data-trajectory-id="${CSS.escape(focusRecordRequest.recordId)}"]`,
    );
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [focusRecordRequest, records]);

  const lastPage = Math.max(0, Math.ceil(records.length / trajectoryWindowSize) - 1);
  const start = Math.min(page, lastPage) * trajectoryWindowSize;
  const visibleRecords = records.slice(start, start + trajectoryWindowSize);
  const turnNumbers = useMemo(() => {
    const numbers = new Map<string, number>();
    for (const record of trajectory.records) {
      const key = `${record.sessionId}:${record.turn}`;
      if (!numbers.has(key)) numbers.set(key, numbers.size + 1);
    }
    return numbers;
  }, [trajectory.records]);
  const groups = new Map<string, RunTrajectoryRecordDto[]>();
  for (const record of visibleRecords) {
    const groupKey = `${record.sessionId}:${record.turn}`;
    const group = groups.get(groupKey) ?? [];
    group.push(record);
    groups.set(groupKey, group);
  }
  const origin = records[0]?.monotonicOffsetMs ?? 0;
  const maxOffset = Math.max(
    1,
    ...records.map((record) => record.monotonicOffsetMs - origin + (record.durationMs ?? 0)),
  );
  const usage = trajectory.stats;
  const ledger = computeRunUsageMetrics(runUsage);
  const contextPercent =
    usage.contextWindowTokens === undefined || usage.contextWindowTokens === 0
      ? undefined
      : Math.min(100, Math.round((usage.inputTokens / usage.contextWindowTokens) * 100));
  const select = (record: RunTrajectoryRecordDto) => setSelectedId(record.id);
  const allVisibleExpanded =
    visibleRecords.length > 0 && visibleRecords.every((record) => expanded.has(record.id));

  const moreTarget = useContext(RunMoreTarget);
  const controls = (
    <>
      <div className="trajectory-toolbar" role="toolbar" aria-label="轨迹视图控制">
        <div className="trajectory-toolbar-checks">
          <label>
            <input
              type="checkbox"
              checked={showDuration}
              onChange={(event) => setShowDuration(event.target.checked)}
            />
            <span>时长</span>
          </label>
          <label>
            <input
              type="checkbox"
              checked={showTurns}
              onChange={(event) => setShowTurns(event.target.checked)}
            />
            <span>轮次</span>
          </label>
          <label>
            <input
              type="checkbox"
              checked={showCalls}
              onChange={(event) => {
                setShowCalls(event.target.checked);
                setPage(0);
              }}
            />
            <span>调用</span>
          </label>
          <label>
            <input
              type="checkbox"
              checked={showSubcalls}
              onChange={(event) => {
                setShowSubcalls(event.target.checked);
                setPage(0);
              }}
            />
            <span>子调用</span>
          </label>
        </div>
        <div className="trajectory-toolbar-right">
          <input
            aria-label="搜索轨迹"
            placeholder="搜索轨迹步骤、工具名或错误码"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setPage(0);
            }}
          />
          {visibleRecords.length > 0 && (
            <button
              type="button"
              className="quiet-button"
              onClick={() => {
                setExpanded((current) => {
                  const next = new Set(current);
                  if (allVisibleExpanded) {
                    for (const record of visibleRecords) next.delete(record.id);
                  } else {
                    for (const record of visibleRecords) next.add(record.id);
                  }
                  return next;
                });
              }}
            >
              {allVisibleExpanded ? "全部收起" : "全部展开"}
            </button>
          )}
        </div>
      </div>
      {lastPage > 0 && (
        <nav className="trajectory-toolbar" aria-label="轨迹显示窗口">
          <button
            type="button"
            disabled={start === 0}
            onClick={() => setPage(start / trajectoryWindowSize - 1)}
          >
            上一组
          </button>
          <span aria-live="polite">
            显示 {start + 1}–{start + visibleRecords.length} / {records.length} 条记录
          </span>
          <button
            type="button"
            disabled={page >= lastPage}
            onClick={() => setPage(start / trajectoryWindowSize + 1)}
          >
            下一组
          </button>
        </nav>
      )}
      <section className="trajectory-timeline" aria-label="轨迹时间轴">
        {(["input", "model", "tools"] as const).map((lane) => (
          <div className="trajectory-lane" key={lane}>
            <strong>{lane === "input" ? "输入" : lane === "model" ? "模型" : "工具"}</strong>
            <div className="trajectory-lane-track">
              {visibleRecords
                .filter((record) => record.lane === lane)
                .map((record) => (
                  <button
                    type="button"
                    key={record.id}
                    aria-label={`${record.sessionLabel} ${record.label} ${record.summary}`}
                    title={`${record.sessionLabel} · ${record.label}: ${record.summary}`}
                    aria-pressed={selectedId === record.id}
                    className={`trajectory-bar ${record.kind}${record.isError ? " is-error" : ""} ${selectedId === record.id ? "selected" : ""}`}
                    style={{
                      left: `${Math.max(0, ((record.monotonicOffsetMs - origin) / maxOffset) * 100)}%`,
                      width: `${Math.max(1.5, ((showDuration ? (record.durationMs ?? 0) : 1) / maxOffset) * 100)}%`,
                    }}
                    onClick={() => select(record)}
                  />
                ))}
            </div>
          </div>
        ))}
      </section>
      <section className="trajectory-summary-stats">
        <div className="trajectory-summary-items">
          <span>轮次 {usage.turns}</span>
          <span>
            调用 {usage.calls}（失败 {usage.failedCalls}）
          </span>
          <span>
            生成速度{" "}
            {ledger.outputTokensPerSecond === null
              ? "—"
              : `${ledger.outputTokensPerSecond.toFixed(1)} tok/s`}
          </span>
          <span>上下文占用 {contextPercent === undefined ? "—" : `${contextPercent}%`}</span>
        </div>
      </section>
    </>
  );
  return (
    <section className="trajectory-debugger" aria-label="完整运行轨迹">
      {trajectory.partial && (
        <p className="boundary-note" role="status">
          {trajectory.truncatedEvents > 0
            ? `有 ${trajectory.truncatedEvents.toLocaleString()} 条超大事件仅显示有界占位；`
            : "已达到读取上限；"}
          汇总仅覆盖已加载部分（{trajectory.loadedEvents.toLocaleString()} 条事件，
          {(trajectory.loadedBytes / (1024 * 1024)).toFixed(1)} MB）。
        </p>
      )}
      <div className="trajectory-ledger">
        {[...groups].map(([groupKey, turnRecords]) => (
          <section className="trajectory-turn" key={groupKey}>
            {showTurns && (
              <h3>
                {turnRecords[0]?.sessionLabel ? turnRecords[0].sessionLabel + " · " : ""}第{" "}
                {turnNumbers.get(groupKey)} 轮
              </h3>
            )}
            {turnRecords.map((record) => {
              const isExpanded = expanded.has(record.id);
              const reply = assistantReply(record);
              const isTool = record.kind === "tool" || record.kind === "subtool";
              const label = isTool
                ? toolAction(record.label, record.summary)
                : record.kind === "assistant"
                  ? reply
                    ? "回复"
                    : "思考"
                  : record.kind === "user"
                    ? "提问"
                    : record.kind === "reasoning"
                      ? "思考"
                      : "执行记录";
              return (
                <article
                  className={`trajectory-entry${record.isError ? " is-error" : ""}${selectedId === record.id ? " selected" : ""}`}
                  data-trajectory-id={record.id}
                  key={record.id}
                >
                  <button
                    type="button"
                    className="trajectory-entry-toggle"
                    aria-expanded={isExpanded}
                    onClick={() => {
                      select(record);
                      setExpanded((current) => {
                        const next = new Set(current);
                        if (next.has(record.id)) next.delete(record.id);
                        else next.add(record.id);
                        return next;
                      });
                    }}
                  >
                    <span aria-hidden="true">
                      {isTool ? (
                        <ToolOutlined />
                      ) : record.kind === "assistant" || record.kind === "user" ? (
                        <MessageOutlined />
                      ) : (
                        <ApartmentOutlined />
                      )}
                    </span>
                    <span className="trajectory-summary">{label}</span>
                    <span className="trajectory-duration eval-mono">
                      {record.durationMs == null ? "" : formatDuration(record.durationMs)}{" "}
                      {isExpanded ? "▾" : "▸"}
                    </span>
                  </button>
                  {reply && (
                    <div className="run-reply">
                      <AssistantMarkdown text={reply} />
                    </div>
                  )}
                  {isExpanded && <TrajectoryDetail detail={record.detail} />}
                </article>
              );
            })}
          </section>
        ))}
      </div>
      {moreTarget ? (
        createPortal(controls, moreTarget)
      ) : (
        <details>
          <summary>更多</summary>
          {controls}
        </details>
      )}

      {trajectory.records.length === 0 && (
        <p className="empty-state">
          {trajectory.partial
            ? "已加载部分暂无可投影记录。"
            : "该运行早于完整轨迹记录，以下可查看现有事件时间线。"}
        </p>
      )}
    </section>
  );
}
