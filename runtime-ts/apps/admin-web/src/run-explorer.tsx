import {
  ApartmentOutlined,
  CopyOutlined,
  InfoCircleOutlined,
  LoadingOutlined,
  MessageOutlined,
  ToolOutlined,
} from "@ant-design/icons";
import { AssistantMarkdown } from "@hoox/chat-ui/markdown";
import type { RunScreeningDetail, RunScreeningLabel } from "@hoox/protocol";
import { projectInternalTrajectory } from "@hoox/trajectory";
import { Alert, Button, Checkbox, Select, Space, Tooltip } from "antd";
import {
  createContext,
  type FormEvent,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { AddRunsToSuiteModal, type SuiteRun } from "./add-runs-to-suite-modal.js";
import { operationDetail } from "./admin-error-message.js";
import {
  type AgentOption,
  agentOptionLabel,
  historyAgentOptions,
  toAgentOption,
} from "./agent-options.js";
import type { AgentDefinitionApiContract } from "./control-api.js";
import type { EvaluationRedesignApiContract } from "./evaluation-redesign-api.js";
import {
  type AgentRevisionSummaryItem,
  buildRevisionLabelMap,
  formatRevisionLabel,
  lookupRevisionLabel,
} from "./evaluation-revision-labels.js";
import { type AdminTranslate, legacy, localeOf, useAdminCopy, zh } from "./i18n/copy.js";
import { apiErrorNotice, useAdminNotice } from "./i18n/notice.js";
import { Identifier } from "./identifier.js";
import {
  type IntegrationApi,
  type IntegrationTenantDto,
  integrationApi,
} from "./integration-api.js";
import { MODEL_FAILURE_LABELS } from "./model-failure-labels.js";
import { PlatformDate } from "./platform-page.js";
import { PlaygroundArtifacts } from "./playground-artifacts.js";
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
  runStatuses,
} from "./run-explorer-api.js";
import {
  readRunFilterParams,
  type RunViewFilters,
  type TimePreset,
  toRunListFilters,
} from "./run-explorer-url.js";
import type { RunScreeningApiContract } from "./run-screening-api.js";
import {
  formatScreeningConfidence,
  isIssueCategory,
  RUN_SCREENING_CATEGORIES,
  RUN_SCREENING_LABELS,
  screeningCategoryLabel,
  screeningCategoryTone,
  screeningReasonTextLocalized,
  screeningSourceLabel,
  screeningStatusText,
  screeningSubLabel,
} from "./run-screening-catalog.js";
import { RunScreeningEvidenceDrawer } from "./run-screening-evidence-drawer.js";
import { RunScreeningLaunchDrawer } from "./run-screening-launch-drawer.js";
import { RunScreeningMetricsPanel } from "./run-screening-metrics.js";
import { RunScreeningSettingsDrawer } from "./run-screening-settings-drawer.js";
import { adminBasePath } from "./site-route.js";
import { runUserName, workspaceOptions, workspacePopupClassNames } from "./workspace-label.js";
import { WorkspacePageHead } from "./workspace-page-head.js";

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
  // 丢失的事件仍占用序号；每个 Session 从 1 连续编号。只读到前缀时空号同样代表缺失。
  const missingEvents = [...sessions.values()].reduce(
    (total, session) =>
      total +
      session.reduce((max, event) => Math.max(max, event.sequence), 0) -
      new Set(session.map((event) => event.sequence)).size,
    0,
  );
  const projected = [...sessions.entries()].map(([sessionId, sessionEvents]) => {
    const projection = projectInternalTrajectory(
      sessionEvents.map(({ agentThreadId: _thread, agentTurnId: _turn, ...event }) => event),
    );
    const thread = sessionEvents[0]?.agentThreadId;
    const main = !thread || thread === "main";
    const sessionLabel = main ? "" : legacy("subtaskLabel", thread);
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
          const cacheDenominator =
            totals.inputTokens + totals.cacheReadTokens + totals.cacheWriteTokens;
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
    missingEvents,
  };
}

export const runStatusLabels = (t: AdminTranslate = zh): Readonly<Record<RunStatus, string>> => ({
  queued: t("queued"),
  running: t("running"),
  waiting: t("waitingForAnswer"),
  succeeded: t("succeeded"),
  failed: t("failed"),
  cancelled: t("canceled"),
});

const runOriginLabels = (t: AdminTranslate = zh): Readonly<Record<RunOrigin, string>> => ({
  normal: t("sourceUserApp"),
  evaluation: t("evaluations"),
  playground: "Playground",
  api: "API",
});

const recordKindLabels = (t: AdminTranslate = zh): Readonly<Record<string, string>> => ({
  state: t("status"),
  reasoning: t("reasoning"),
  assistant: t("reply"),
  tool: t("tools"),
  waiting: t("wait"),
  recovery: t("restore"),
  runtime: t("runtime"),
  error: t("error"),
});

function formatDate(value: string | undefined, t: AdminTranslate): string {
  if (value === undefined) return "—";
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? "—" : date.toLocaleString(localeOf(t), { hour12: false });
}

export function formatDuration(value: number | undefined, t: AdminTranslate = zh): string {
  if (value === undefined) return "—";
  if (value < 1_000) return `${Math.round(value)} ms`;
  if (value < 60_000) return `${(value / 1_000).toFixed(1)} s`;
  const minutes = Math.floor(value / 60_000);
  const seconds = Math.round((value % 60_000) / 1_000);
  return t("minutesSeconds", minutes, seconds);
}

function formatCount(value: number | undefined, t: AdminTranslate): string {
  return (value ?? 0).toLocaleString(localeOf(t));
}

export function runStatusLabel(value: string, t: AdminTranslate = zh): string {
  return runStatusLabels(t)[value as RunStatus] ?? value;
}

export function runOriginLabel(origin: string | null, t: AdminTranslate = zh): string {
  if (origin === null) return t("notRecorded");
  return runOriginLabels(t)[origin as RunOrigin] ?? origin;
}

/**
 * 统一以运行账本 run.usage 计算全部 Token 与缓存统计，确保列表、详情顶部 KPI 与详情底部汇总 100% 一致。
 */
export function computeRunUsageMetrics(usage: RunSummaryDto["usage"]) {
  // 缓存写入缺失（历史 Run 或 Provider 未上报）按 0 计入分母。
  const totalInputTokens =
    usage.inputTokens + usage.cacheReadTokens + (usage.cacheWriteTokens ?? 0);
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

/** 姓名在前、邮箱作次要文字；没有姓名才只显示邮箱。 */
function Person({
  name,
  email,
  fallback,
}: {
  readonly name: string | undefined;
  readonly email: string | undefined;
  readonly fallback?: string;
}) {
  const shownName = name?.trim();
  if (!shownName || shownName === email) {
    return <span className="run-person">{email ?? shownName ?? fallback}</span>;
  }
  return (
    <span className="run-person">
      <span>{shownName}</span>
      {email && <span className="run-person-email">{email}</span>}
    </span>
  );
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

/**
 * 数据库 `created_at` 精确到微秒，而 JS `ISOString` 截断到毫秒；
 * 单条筛查仍由 `runIds` 精确限定记录，时间窗口向两侧各扩 1 秒避免微秒截断导致误判 NOT_FOUND。
 */
function singleRunTimeWindow(createdAt: string): {
  readonly createdFrom: string;
  readonly createdTo: string;
} {
  const timestamp = Date.parse(createdAt);
  if (!Number.isFinite(timestamp)) {
    return { createdFrom: createdAt, createdTo: createdAt };
  }
  return {
    createdFrom: new Date(timestamp - 1_000).toISOString(),
    createdTo: new Date(timestamp + 1_000).toISOString(),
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
  t: AdminTranslate = zh,
): ExtractedRunError | undefined {
  if (!detail) return undefined;
  const run = detail.run;
  const isErroredRun = run.status === "failed" || run.errorCount > 0;

  const trajError = trajectory?.records.findLast((record) => record.isError);
  const timelineError = detail.timeline.records.findLast(
    (record) =>
      !isMissingPlaygroundMock(record, run.origin === "playground") &&
      (record.status === "failed" ||
        record.kind === "error" ||
        record.kind === "recovery" ||
        record.event === "error"),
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
      location: t(
        "occurredAtTurn",
        trajError.sessionLabel
          ? `${t === zh ? trajError.sessionLabel : t("trajectorySubtask")} · `
          : "",
        trajError.turn,
      ),
      trajectoryRecordId: trajError.id,
    };
  }

  if (timelineError && parsedTimeline) {
    return {
      code: parsedTimeline.code,
      message: parsedTimeline.message,
      location: t(
        "occurredAtSeq",
        timelineError.sequence,
        timelineError.step !== undefined ? t("stepSuffix", timelineError.step) : "",
      ),
    };
  }

  if (isErroredRun) {
    return {
      message: t("executionErrorExpand"),
    };
  }

  return undefined;
}

/** 历史运行没有这份记录，此时不显示，不写“未知原因”。 */
function modelFailureText(detail: RunDetailDto | undefined, t: AdminTranslate): string | undefined {
  const failure = detail?.run.attempts.find(
    (attempt) => attempt.attemptId === detail.attemptId,
  )?.modelFailure;
  if (failure === undefined) return undefined;
  return t(
    "modelFailureReason",
    [
      t(MODEL_FAILURE_LABELS[failure.category]),
      failure.httpStatus === undefined ? undefined : `HTTP ${failure.httpStatus}`,
      failure.providerCode,
      failure.providerMessage,
    ]
      .filter((part) => part !== undefined)
      .join(" · "),
  );
}

function RunRow({
  run,
  agentNameById,
  onOpen,
  screeningEnabled = false,
  onInspectEvidence,
  onScreenSingle,
  selected = false,
  onSelect,
}: {
  readonly run: RunSummaryDto;
  readonly agentNameById: ReadonlyMap<string, string>;
  readonly onOpen: (run: RunSummaryDto) => void;
  readonly screeningEnabled?: boolean;
  readonly onInspectEvidence?: ((run: RunSummaryDto) => void) | undefined;
  readonly onScreenSingle?: ((run: RunSummaryDto) => void) | undefined;
  readonly selected?: boolean;
  readonly onSelect?: ((run: RunSummaryDto, selected: boolean) => void) | undefined;
}) {
  const { t } = useAdminCopy();
  const status = run.status;
  const metrics = computeRunUsageMetrics(run.usage);
  const agentName =
    run.agentDisplayName ??
    (run.agentDefinitionId ? agentNameById.get(run.agentDefinitionId) : undefined) ??
    run.agentDefinitionId ??
    t("agentNotRecorded");
  const revisionText =
    run.agentRevisionNumber !== undefined ? t("versionN", run.agentRevisionNumber) : undefined;
  const screening = run.screening;
  const finishedConversation =
    ["succeeded", "failed", "cancelled"].includes(run.status) &&
    (run.origin === "normal" || run.origin === "api");
  const canScreenSingle = screeningEnabled && !screening && finishedConversation;
  return (
    <tr
      className="run-row-clickable"
      onClick={(event) => {
        if (!(event.target as Element).closest(".run-select-cell")) onOpen(run);
      }}
    >
      {onSelect && (
        <td className="run-select-cell">
          {finishedConversation && (
            <Checkbox
              aria-label={t("selectRun", run.userInput ?? run.runId)}
              checked={selected}
              onChange={(event) => onSelect(run, event.target.checked)}
            />
          )}
        </td>
      )}
      <td className="run-primary-cell" title={run.userInput ?? t("noUserInputRecorded")}>
        <div className="run-question">{run.userInput ?? t("noUserInputRecorded")}</div>
        <div className="run-agent-row">
          <strong title={run.agentDefinitionId ?? undefined}>{agentName}</strong>
          {revisionText && <span className="run-inline-pill">{revisionText}</span>}
        </div>
        <div className="run-meta-line is-people">
          <Person name={runUserName(run, t)} email={run.userEmail} fallback={t("unknownUser")} />
        </div>
        <div className="run-meta-line">
          <span>{runOriginLabel(run.origin, t)}</span>
        </div>
        {(run.conversationCreatorDisplayName || run.conversationCreatorEmail) && (
          <div className="run-meta-line is-people">
            <span>{t("conversationCreator")}</span>
            <Person
              name={run.conversationCreatorDisplayName}
              email={run.conversationCreatorEmail}
            />
          </div>
        )}
      </td>
      {screeningEnabled && (
        <td className="run-screening-cell">
          {screening?.category ? (
            <div className="run-screening-cell-inner">
              <button
                type="button"
                className={`screening-pill is-${screeningCategoryTone(screening.category)}`}
                style={{ border: 0, cursor: "pointer" }}
                onClick={(event) => {
                  event.stopPropagation();
                  onInspectEvidence?.(run);
                }}
              >
                {screeningCategoryLabel(screening.category, t)}
              </button>
              {screening.label && (
                <span className="screening-sub-tag">{screeningSubLabel(screening.label, t)}</span>
              )}
              {formatScreeningConfidence(screening) && (
                <span className="screening-conf">
                  {t("screeningCategoryConfidence", formatScreeningConfidence(screening) ?? "")}
                </span>
              )}
            </div>
          ) : screening ? (
            <span className="screening-pill is-muted">
              {screeningStatusText(screening.status, t)}
            </span>
          ) : (
            <div className="run-screening-cell-inner">
              <span className="eval-redesign-muted-line">{t("screeningNotScreenedText")}</span>
              {canScreenSingle && onScreenSingle && (
                <Button
                  size="small"
                  onClick={(event) => {
                    event.stopPropagation();
                    onScreenSingle(run);
                  }}
                >
                  {t("screeningSingleRun")}
                </Button>
              )}
            </div>
          )}
        </td>
      )}
      <td>
        <span className={`run-status ${status}`}>{runStatusLabel(status, t)}</span>
      </td>
      <td>
        <PlatformDate value={run.createdAt} />
      </td>
      <td className="tnum">{formatDuration(run.durationMs, t)}</td>
      <td className="run-token-cell">
        <div className="tnum">
          <strong>{formatCount(metrics.totalInputTokens, t)}</strong> /{" "}
          {formatCount(run.usage.outputTokens, t)}
        </div>
        <div className="run-token-sub eval-mono">
          {run.usage.cacheReadTokens > 0
            ? t(
                "withCacheHit",
                formatCount(run.usage.cacheReadTokens, t),
                formatCacheHitRate(metrics.cacheHitRate),
              )
            : t("cacheHitZero")}
        </div>
      </td>
      <td className="run-table-actions">
        <div className="run-table-actions-inner">
          {screeningEnabled && onInspectEvidence && (
            <button
              type="button"
              className="run-view-btn"
              onClick={(event) => {
                event.stopPropagation();
                onInspectEvidence(run);
              }}
            >
              {t("screeningRowEvidence")}
            </button>
          )}
          <button
            type="button"
            className="run-view-btn"
            onClick={(event) => {
              event.stopPropagation();
              onOpen(run);
            }}
          >
            {t("view")}
          </button>
          <button
            type="button"
            className="text-button"
            onClick={(event) => {
              event.stopPropagation();
              copyText(run.runId);
            }}
            aria-label={t("copyRunId")}
            title={t === zh ? run.runId : t("copyRunId")}
          >
            <CopyOutlined />
          </button>
        </div>
      </td>
    </tr>
  );
}

const sameRun = (left: SuiteRun, right: SuiteRun) =>
  left.tenantId === right.tenantId && left.runId === right.runId;

/**
 * 运行记录列表。按 Agent 名称、Run 状态与时间快捷预设筛选。
 */
export function RunExplorerList({
  api,
  agentApi,
  screeningApi,
  evaluationApi,
  tenantApi,
  onOpen,
  onOpenScreening,
  onOpenGroup,
  onOpenAgent,
  onOpenSuite,
  onOpenSandboxes,
  onOpenSkills,
  initialSearch = window.location.search,
  onFiltersApplied,
}: {
  readonly api: RunExplorerApiContract;
  readonly agentApi?: Partial<AgentDefinitionApiContract> | undefined;
  readonly screeningApi?: RunScreeningApiContract | undefined;
  readonly evaluationApi?: EvaluationRedesignApiContract | undefined;
  readonly tenantApi?: Pick<IntegrationApi, "listTenants"> | undefined;
  readonly onOpen: (run: RunSummaryDto) => void;
  readonly onOpenScreening?: (() => void) | undefined;
  readonly onOpenGroup?: ((groupId: string) => void) | undefined;
  readonly onOpenAgent?: ((definitionId: string) => void) | undefined;
  readonly onOpenSuite?: ((suiteId: string) => void) | undefined;
  readonly onOpenSandboxes?: (() => void) | undefined;
  readonly onOpenSkills?: (() => void) | undefined;
  /** 进入页面时的网址参数，用于恢复筛选条件。 */
  readonly initialSearch?: string | undefined;
  readonly onFiltersApplied?: ((filters: RunViewFilters, range: TimePreset) => void) | undefined;
}) {
  const { t } = useAdminCopy();
  const [initial] = useState(() => {
    const { filters: fromUrl, range } = readRunFilterParams(initialSearch);
    return {
      fromUrl,
      range,
      filters:
        range === "all" || range === "custom"
          ? fromUrl
          : { ...fromUrl, ...resolveTimeRange(range, "", "") },
    };
  });
  const [tenantId, setTenantId] = useState(initial.fromUrl.tenantId ?? "");
  // 空间下拉框里输入了但还没有选中的文字。
  const [tenantQuery, setTenantQuery] = useState("");
  const [tenantQueryProblem, setTenantQueryProblem] = useState<"none" | "many">();
  const tenantDropdownOpen = useRef(false);
  const [agentDefinitionId, setAgentDefinitionId] = useState(
    initial.fromUrl.agentDefinitionId ?? "",
  );
  const [agentRevisionId, setAgentRevisionId] = useState(initial.fromUrl.agentRevisionId ?? "");
  const [origin, setOrigin] = useState<RunViewFilters["origin"] | "">(initial.fromUrl.origin ?? "");
  const [showArchived, setShowArchived] = useState(initial.fromUrl.showArchived ?? false);
  const [status, setStatus] = useState<RunStatus | "">(initial.fromUrl.status ?? "");
  const [timePreset, setTimePreset] = useState<TimePreset>(initial.range);
  const [createdFrom, setCreatedFrom] = useState(
    isoToLocalInput(initial.fromUrl.createdFrom ?? null),
  );
  const [createdTo, setCreatedTo] = useState(isoToLocalInput(initial.fromUrl.createdTo ?? null));
  const [search, setSearch] = useState("");
  const [moreOpen, setMoreOpen] = useState(
    Boolean(
      initial.fromUrl.tenantId ||
        initial.fromUrl.origin ||
        initial.fromUrl.agentRevisionId ||
        initial.range === "custom",
    ),
  );
  const [filters, setFilters] = useState<RunViewFilters>(initial.filters);
  const [page, setPage] = useState<RunPageDto>();
  const [error, setError] = useAdminNotice();
  const [busy, setBusy] = useState(true);

  const [agentOptions, setAgentOptions] = useState<readonly AgentOption[]>([]);
  const [revisionOptions, setRevisionOptions] = useState<readonly AgentRevisionSummaryItem[]>([]);
  const [tenants, setTenants] = useState<readonly IntegrationTenantDto[]>([]);
  const [screeningCategory, setScreeningCategory] = useState<
    RunListFilters["screeningCategory"] | ""
  >(initial.fromUrl.screeningCategory ?? "");
  const [screeningLabel, setScreeningLabel] = useState<RunScreeningLabel | "">(
    initial.fromUrl.screeningLabel ?? "",
  );
  const [screeningStatus, setScreeningStatus] = useState<RunListFilters["screeningStatus"] | "">(
    initial.fromUrl.screeningStatus ?? "",
  );
  const [screeningMetric, setScreeningMetric] = useState<RunListFilters["screeningMetric"] | "">(
    initial.fromUrl.screeningMetric ?? "",
  );
  const [screeningNotice, setScreeningNotice] = useState<string>();
  const [launchOpen, setLaunchOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [evidenceIndex, setEvidenceIndex] = useState<number>();
  const [selected, setSelected] = useState<readonly SuiteRun[]>([]);
  const [suiteRuns, setSuiteRuns] = useState<readonly SuiteRun[]>();

  useEffect(() => {
    if (!screeningApi) return;
    let active = true;
    const reader = tenantApi ?? integrationApi;
    void reader
      .listTenants()
      .then((items) => {
        if (active) setTenants(items);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [screeningApi, tenantApi]);

  useEffect(() => {
    let active = true;
    if (typeof agentApi?.listAgentDefinitions !== "function") return;
    void agentApi
      .listAgentDefinitions()
      .then((list) => {
        if (!active) return;
        setAgentOptions(
          list.items.map((item) =>
            toAgentOption(
              item,
              item.revision?.displayName ??
                (t === zh ? item.definition.id : t("agentNameUnavailable")),
            ),
          ),
        );
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [agentApi, t]);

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
    async (next: RunViewFilters, append: boolean) => {
      setBusy(true);
      setError(undefined);
      try {
        const result = await api.listRuns(toRunListFilters(next));
        if (!append) setSelected([]);
        setPage((current) =>
          append && current !== undefined
            ? {
                ...result,
                items: [...current.items, ...result.items],
                // 续页不重复计算，沿用首页结论。
                ...(current.archivedHidden ? { archivedHidden: true } : {}),
              }
            : result,
        );
      } catch (reason) {
        setError(apiErrorNotice(reason));
      } finally {
        setBusy(false);
      }
    },
    [api, setError],
  );

  useEffect(() => {
    void load(initial.filters, false);
  }, [initial, load]);

  const runQuery = (next: RunViewFilters) => {
    setFilters(next);
    onFiltersApplied?.(next, timePreset);
    void load(next, false);
  };

  /**
   * 查询前确定空间条件。输入的文字只对应一个空间时直接采用；
   * 否则返回 undefined 并在输入框旁说明，不能沿用旧条件显示别的空间。
   */
  const settleTenant = (): string | undefined => {
    const text = tenantQuery.trim().toLowerCase();
    if (!text) return tenantId.trim();
    const options = workspaceOptions(tenants, t);
    const exact = options.filter((item) => item.label.toLowerCase() === text);
    const matches =
      exact.length === 1
        ? exact
        : options.filter((item) => item.label.toLowerCase().includes(text));
    const [match] = matches;
    if (matches.length !== 1 || !match) {
      setTenantQueryProblem(matches.length === 0 ? "none" : "many");
      setMoreOpen(true);
      return undefined;
    }
    setTenantId(match.value);
    setTenantQuery("");
    setTenantQueryProblem(undefined);
    return match.value;
  };

  const buildFilters = useCallback(
    (
      selectedTenant: string,
      overrides?: {
        readonly screeningCategory?: RunListFilters["screeningCategory"] | "";
        readonly screeningLabel?: RunScreeningLabel | "";
        readonly screeningStatus?: RunListFilters["screeningStatus"] | "";
        readonly screeningMetric?: RunListFilters["screeningMetric"] | "";
        readonly showArchived?: boolean;
      },
    ): RunViewFilters => {
      const nextCat =
        overrides?.screeningCategory !== undefined
          ? overrides.screeningCategory
          : screeningCategory;
      const nextLbl =
        overrides?.screeningLabel !== undefined ? overrides.screeningLabel : screeningLabel;
      const nextSt =
        overrides?.screeningStatus !== undefined ? overrides.screeningStatus : screeningStatus;
      const nextMetric = overrides?.screeningMetric ?? screeningMetric;
      const timeRange = resolveTimeRange(timePreset, createdFrom, createdTo);
      return {
        ...(selectedTenant ? { tenantId: selectedTenant } : {}),
        ...(agentDefinitionId.trim() ? { agentDefinitionId: agentDefinitionId.trim() } : {}),
        ...(agentRevisionId.trim() ? { agentRevisionId: agentRevisionId.trim() } : {}),
        ...(origin ? { origin } : {}),
        ...((overrides?.showArchived ?? showArchived) ? { showArchived: true } : {}),
        ...(status === "" ? {} : { status }),
        ...timeRange,
        ...(search.trim() ? { search: search.trim() } : {}),
        ...(nextCat ? { screeningCategory: nextCat } : {}),
        ...(nextLbl ? { screeningLabel: nextLbl } : {}),
        ...(nextSt ? { screeningStatus: nextSt } : {}),
        ...(nextMetric ? { screeningMetric: nextMetric } : {}),
      };
    },
    [
      agentDefinitionId,
      agentRevisionId,
      createdFrom,
      createdTo,
      origin,
      screeningCategory,
      screeningLabel,
      screeningStatus,
      screeningMetric,
      search,
      showArchived,
      status,
      timePreset,
    ],
  );

  const applyScreeningFilter = (next: {
    readonly category?: RunListFilters["screeningCategory"] | "";
    readonly label?: RunScreeningLabel | "";
    readonly status?: RunListFilters["screeningStatus"] | "";
    readonly metric?: RunListFilters["screeningMetric"] | "";
  }) => {
    const nextCat = next.category !== undefined ? next.category : screeningCategory;
    const nextLbl = next.label !== undefined ? next.label : screeningLabel;
    const nextSt = next.status !== undefined ? next.status : screeningStatus;
    const selectedTenant = settleTenant();
    if (selectedTenant === undefined) return;
    setScreeningNotice(undefined);
    setScreeningCategory(nextCat);
    setScreeningLabel(nextLbl);
    setScreeningStatus(nextSt);
    setScreeningMetric(next.metric ?? screeningMetric);
    runQuery(
      buildFilters(selectedTenant, {
        screeningCategory: nextCat,
        screeningLabel: nextLbl,
        screeningStatus: nextSt,
        screeningMetric: next.metric ?? screeningMetric,
      }),
    );
  };

  const applyShowArchived = (next: boolean) => {
    const selectedTenant = settleTenant();
    if (selectedTenant === undefined) return;
    setShowArchived(next);
    runQuery(buildFilters(selectedTenant, { showArchived: next }));
  };

  const handleScreenSingleRun = async (run: RunSummaryDto) => {
    if (!screeningApi) return;
    setError(undefined);
    try {
      await screeningApi.launch({
        tenantId: run.tenantId,
        ...singleRunTimeWindow(run.createdAt),
        runIds: [run.runId],
      });
      setScreeningNotice(t("screeningSingleQueued"));
      setPage((current) =>
        current
          ? {
              ...current,
              items: current.items.map((item) =>
                item.runId === run.runId && item.tenantId === run.tenantId
                  ? { ...item, screening: { status: "queued" } }
                  : item,
              ),
            }
          : current,
      );
    } catch (reason) {
      setError(apiErrorNotice(reason));
    }
  };

  const handleReviewedRun = (
    reviewedTenantId: string,
    reviewedRunId: string,
    updated: RunScreeningDetail,
  ) => {
    setPage((current) =>
      current
        ? {
            ...current,
            items: current.items.map((item) =>
              item.tenantId === reviewedTenantId && item.runId === reviewedRunId
                ? {
                    ...item,
                    screening: {
                      status: updated.status,
                      ...(updated.category ? { category: updated.category } : {}),
                      ...(updated.label ? { label: updated.label } : {}),
                      ...(updated.source ? { source: updated.source } : {}),
                      ...(updated.confidence !== undefined
                        ? { confidence: updated.confidence }
                        : {}),
                    },
                  }
                : item,
            ),
          }
        : current,
    );
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const selectedTenant = settleTenant();
    if (selectedTenant === undefined) return;
    runQuery(buildFilters(selectedTenant));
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
    setShowArchived(false);
    setTenantId("");
    setTenantQuery("");
    setTenantQueryProblem(undefined);
    setScreeningCategory("");
    setScreeningLabel("");
    setScreeningStatus("");
    setScreeningMetric("");
    setScreeningNotice(undefined);
    setFilters({});
    onFiltersApplied?.({}, "all");
    void load({}, false);
  };

  const visibleItems = page?.items ?? [];
  const activeEvidenceRun = evidenceIndex !== undefined ? visibleItems[evidenceIndex] : undefined;
  const canScreenRuns = Boolean(screeningApi && page?.contentAccess);
  const canAddToSuite = Boolean(evaluationApi && page?.contentAccess);
  const toggleSelected = (run: SuiteRun, checked: boolean) =>
    setSelected((current) =>
      checked ? [...current, run] : current.filter((item) => !sameRun(item, run)),
    );

  return (
    <section
      className="admin-page agent-page-wide workspace-page run-explorer"
      aria-label={t("navRuns")}
    >
      <WorkspacePageHead
        title={t("navRuns")}
        description={
          page === undefined
            ? busy
              ? t("loadingRuns")
              : undefined
            : t("recordsShownHint", page.items.length)
        }
        actions={
          <Space wrap>
            <Button disabled={busy} onClick={() => void load(filters, false)}>
              {t("refresh")}
            </Button>
            {canScreenRuns && (
              <>
                <Button
                  onClick={() => {
                    setSettingsOpen(true);
                  }}
                >
                  {t("screeningSettingsBtn")}
                </Button>
                <Button
                  type="primary"
                  onClick={() => {
                    setLaunchOpen(true);
                  }}
                >
                  {t("screeningScreenCurrentRuns")}
                </Button>
              </>
            )}
          </Space>
        }
      />
      {screeningNotice && (
        <Alert
          type="info"
          showIcon
          closable
          onClose={() => setScreeningNotice(undefined)}
          title={screeningNotice}
          style={{ marginBottom: 16 }}
        />
      )}
      <div className="admin-card run-list-card">
        <form id="run-filters" className="run-filters-card" onSubmit={submit}>
          <div className="run-filters-main">
            <input
              aria-label={t("searchUserQuestions")}
              className="run-filter-search"
              placeholder={t("searchRunsPlaceholder")}
              value={search}
              maxLength={200}
              onChange={(event) => setSearch(event.target.value)}
            />

            {agentOptions.length > 0 ? (
              <select
                aria-label={t("filterByAgentName")}
                value={agentDefinitionId}
                onChange={(event) => {
                  setAgentDefinitionId(event.target.value);
                  setAgentRevisionId("");
                }}
              >
                <option value="">{t("allAgents")}</option>
                {agentDefinitionId &&
                  !agentOptions.some((item) => item.id === agentDefinitionId) && (
                    <option value={agentDefinitionId}>{t("agentNameUnavailable")}</option>
                  )}
                {historyAgentOptions(agentOptions).map((item) => (
                  <option key={item.id} value={item.id}>
                    {agentOptionLabel(item, t)}
                  </option>
                ))}
              </select>
            ) : (
              <input
                aria-label="Agent ID"
                placeholder={t("filterByAgent")}
                value={agentDefinitionId}
                onChange={(event) => setAgentDefinitionId(event.target.value)}
              />
            )}

            <select
              aria-label={t("status")}
              value={status}
              onChange={(event) => setStatus(event.target.value as RunStatus | "")}
            >
              <option value="">{t("allStatuses")}</option>
              {runStatuses.map((value) => (
                <option key={value} value={value}>
                  {runStatusLabels(t)[value]}
                </option>
              ))}
            </select>

            <select
              aria-label={t("timeRange")}
              value={timePreset}
              onChange={(event) => {
                const next = event.target.value as TimePreset;
                setTimePreset(next);
                if (next === "custom") setMoreOpen(true);
              }}
            >
              <option value="all">{t("allTime")}</option>
              <option value="24h">{t("last24HoursOption")}</option>
              <option value="7d">{t("last7Days")}</option>
              <option value="30d">{t("last30Days")}</option>
              <option value="custom">{t("customRange")}</option>
            </select>

            <Checkbox
              checked={showArchived}
              disabled={busy}
              onChange={(event) => applyShowArchived(event.target.checked)}
            >
              {t("showArchived")}
            </Checkbox>

            <button
              type="button"
              className="text-button run-more-toggle"
              aria-expanded={moreOpen}
              onClick={() => setMoreOpen((prev) => !prev)}
            >
              {moreOpen ? t("lessFilters") : t("moreFilters")}
            </button>

            <Button autoInsertSpace={false} htmlType="submit" disabled={busy}>
              {t("search")}
            </Button>
            <button type="button" className="text-button" disabled={busy} onClick={resetFilters}>
              {t("reset")}
            </button>
          </div>

          {moreOpen && (
            <div className="run-filters-extra">
              <label>
                {t("runSource")}
                <select
                  aria-label={t("runSource")}
                  value={origin}
                  onChange={(event) =>
                    setOrigin(event.target.value as RunViewFilters["origin"] | "")
                  }
                >
                  <option value="">{t("sourceFormal")}</option>
                  <option value="all">{t("allSources")}</option>
                  <option value="normal">{t("sourceUserApp")}</option>
                  <option value="evaluation">{t("evaluations")}</option>
                  <option value="playground">Playground</option>
                  <option value="api">API</option>
                </select>
              </label>

              {tenants.length > 0 ? (
                <div className="run-filter-field">
                  <span>{t("workspace")}</span>
                  <Select
                    className="run-filter-workspace"
                    classNames={workspacePopupClassNames}
                    aria-label={t("workspace")}
                    {...(tenantQueryProblem
                      ? { status: "error" as const, "aria-describedby": "run-workspace-problem" }
                      : {})}
                    showSearch={{
                      optionFilterProp: "label",
                      searchValue: tenantQuery,
                      // 下拉框收起时组件会清空搜索词，那不是用户删除，要保留给查询时判断。
                      onSearch: (next) => {
                        if (!next && !tenantDropdownOpen.current) return;
                        setTenantQuery(next);
                        setTenantQueryProblem(undefined);
                      },
                    }}
                    onOpenChange={(open) => {
                      tenantDropdownOpen.current = open;
                    }}
                    virtual={false}
                    value={tenantId}
                    options={[
                      { value: "", label: t("allWorkspaces") },
                      ...workspaceOptions(tenants, t),
                      ...(tenantId && !tenants.some((item) => item.tenantId === tenantId)
                        ? [{ value: tenantId, label: t("unknownWorkspace") }]
                        : []),
                    ]}
                    onChange={(next) => {
                      setTenantId(next);
                      setTenantQuery("");
                      setTenantQueryProblem(undefined);
                    }}
                  />
                  {tenantQueryProblem && (
                    <p id="run-workspace-problem" className="run-filter-problem" role="alert">
                      {t(
                        tenantQueryProblem === "none"
                          ? "workspaceQueryNoMatch"
                          : "workspaceQueryManyMatches",
                      )}
                    </p>
                  )}
                </div>
              ) : (
                <label>
                  {t("workspace")}
                  <input
                    aria-label={t("workspace")}
                    value={tenantId}
                    maxLength={256}
                    placeholder={t("allWorkspaces")}
                    onChange={(event) => setTenantId(event.target.value)}
                  />
                </label>
              )}

              {revisionOptions.length > 0 ? (
                <label>
                  {t("agentVersion")}
                  <select
                    aria-label={t("agentVersion")}
                    value={agentRevisionId}
                    onChange={(event) => setAgentRevisionId(event.target.value)}
                  >
                    <option value="">{t("allVersions")}</option>
                    {revisionOptions.map((item) => {
                      const info = lookupRevisionLabel(revisionMap, agentDefinitionId, item.id);
                      return (
                        <option key={item.id} value={item.id}>
                          {formatRevisionLabel({ info, fallbackStatus: item.status }, t)}
                        </option>
                      );
                    })}
                  </select>
                </label>
              ) : (
                <label>
                  {t("agentVersion")}
                  <input
                    aria-label="Revision ID"
                    placeholder={agentDefinitionId ? t("allVersions") : t("selectAgentFirst")}
                    disabled={agentOptions.length > 0 && !agentDefinitionId}
                    value={agentRevisionId}
                    onChange={(event) => setAgentRevisionId(event.target.value)}
                  />
                </label>
              )}

              {timePreset === "custom" && (
                <>
                  <label>
                    {t("createdAfter")}
                    <input
                      aria-label={t("createdAfter")}
                      type="datetime-local"
                      value={createdFrom}
                      onChange={(event) => setCreatedFrom(event.target.value)}
                    />
                  </label>
                  <label>
                    {t("createdBefore")}
                    <input
                      aria-label={t("createdBefore")}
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

        {canScreenRuns && (
          <section className="runs-screening-strip" aria-label={t("screeningTitle")}>
            <div className="runs-screening-chips">
              <button
                type="button"
                className={`runs-screening-chip${!screeningCategory && !screeningStatus && !screeningLabel && !screeningMetric ? " is-active" : ""}`}
                onClick={() =>
                  applyScreeningFilter({ category: "", label: "", status: "", metric: "" })
                }
              >
                {t("screeningFilterAll")}
              </button>
              <button
                type="button"
                className={`runs-screening-chip is-alert${screeningCategory === "has_issue" ? " is-active" : ""}`}
                onClick={() =>
                  applyScreeningFilter({ category: "has_issue", label: "", status: "" })
                }
              >
                {t("screeningFilterHasIssue")}
              </button>
              <button
                type="button"
                className={`runs-screening-chip${screeningStatus === "needs_review" ? " is-active" : ""}`}
                onClick={() =>
                  applyScreeningFilter({ category: "", label: "", status: "needs_review" })
                }
              >
                {t("screeningFilterNeedsReview")}
              </button>
              <button
                type="button"
                className={`runs-screening-chip${screeningStatus === "not_screened" ? " is-active" : ""}`}
                onClick={() =>
                  applyScreeningFilter({ category: "", label: "", status: "not_screened" })
                }
              >
                {t("screeningFilterNotScreened")}
              </button>
              <button
                type="button"
                className={`runs-screening-chip${screeningCategory === "no_issue" ? " is-active" : ""}`}
                onClick={() =>
                  applyScreeningFilter({ category: "no_issue", label: "", status: "" })
                }
              >
                {t("screeningFilterNoIssue")}
              </button>
            </div>
            <div className="runs-screening-controls">
              <select
                aria-label={t("screeningFilterCategoryLabel")}
                className="runs-screening-select"
                value={screeningCategory}
                onChange={(event) =>
                  applyScreeningFilter({
                    category: event.target.value as RunListFilters["screeningCategory"] | "",
                    status: "",
                  })
                }
              >
                <option value="">{t("screeningAllCategories")}</option>
                <option value="has_issue">{t("screeningFilterHasIssue")}</option>
                {RUN_SCREENING_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {screeningCategoryLabel(cat, t)}
                  </option>
                ))}
              </select>
              <select
                aria-label={t("screeningFilterSubLabel")}
                className="runs-screening-select"
                value={screeningLabel}
                onChange={(event) =>
                  applyScreeningFilter({
                    label: event.target.value as RunScreeningLabel | "",
                  })
                }
              >
                <option value="">{t("screeningAllLabels")}</option>
                {RUN_SCREENING_LABELS.map((lbl) => (
                  <option key={lbl} value={lbl}>
                    {screeningSubLabel(lbl, t)}
                  </option>
                ))}
              </select>
              <select
                aria-label={t("screeningMetricFilter")}
                className="runs-screening-select"
                value={screeningMetric}
                onChange={(event) =>
                  applyScreeningFilter({
                    metric: event.target.value as RunListFilters["screeningMetric"] | "",
                  })
                }
              >
                <option value="">{t("screeningMetricFilter")}</option>
                <option value="incomplete">{t("screeningMetricIncomplete")}</option>
                <option value="constraint_violation">
                  {t("screeningMetricConstraintViolation")}
                </option>
                <option value="fact_conflict">{t("screeningMetricFactConflict")}</option>
                <option value="better_path">{t("screeningMetricBetterPath")}</option>
              </select>
              {onOpenScreening && (
                <button type="button" className="text-button" onClick={onOpenScreening}>
                  {t("screeningViewBatches")} ↗
                </button>
              )}
            </div>
          </section>
        )}

        {error !== undefined && (
          <div className="error-banner" role="alert">
            {error}
          </div>
        )}

        {page !== undefined && (filters.origin === undefined || page.archivedHidden) && (
          <p className="screening-form-hint run-scope-hint" role="status">
            {filters.origin === undefined && <span>{t("formalRunsOnlyHint")}</span>}
            {page.archivedHidden && <span>{t("archivedRunsHiddenHint")}</span>}
          </p>
        )}

        {page === undefined ? (
          <p className="empty-state">{busy ? t("loadingRuns") : t("noDataYet")}</p>
        ) : page.items.length === 0 ? (
          <div className="empty-state">
            <p>{t("noMatchingRunRecords")}</p>
            {page.qualityCoverage && (
              <p className="screening-form-hint">
                {t(
                  "qualityFilterCoverage",
                  page.qualityCoverage.judged,
                  page.qualityCoverage.unjudged,
                )}
              </p>
            )}
          </div>
        ) : (
          <>
            <div className="run-table-wrap">
              <table className="admin-table run-table">
                <thead>
                  <tr>
                    {canAddToSuite && <th className="run-select-cell" />}
                    <th>{t("questionAgent")}</th>
                    {canScreenRuns && <th>{t("screeningFilterCategoryLabel")}</th>}
                    <th>{t("status")}</th>
                    <th>{t("createdAt")}</th>
                    <th>{t("duration")}</th>
                    <th>
                      {t("tokensTotalInOut", " ")}
                      <Tooltip title={t("totalInputExplain")}>
                        <button type="button" className="run-info" aria-label={t("tokenStatsInfo")}>
                          <InfoCircleOutlined />
                        </button>
                      </Tooltip>
                    </th>
                    <th>
                      {t("actionsWithSuffix", " ")}
                      <Tooltip title={t("rowClickHint")}>
                        <button
                          type="button"
                          className="run-info"
                          aria-label={t("howToViewDetails")}
                        >
                          <InfoCircleOutlined />
                        </button>
                      </Tooltip>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {page.items.map((run, index) => (
                    <RunRow
                      key={`${run.tenantId}/${run.runId}`}
                      run={run}
                      agentNameById={agentNameById}
                      onOpen={onOpen}
                      screeningEnabled={canScreenRuns}
                      onInspectEvidence={canScreenRuns ? () => setEvidenceIndex(index) : undefined}
                      onScreenSingle={
                        canScreenRuns ? (item) => void handleScreenSingleRun(item) : undefined
                      }
                      selected={selected.some((item) => sameRun(item, run))}
                      onSelect={canAddToSuite ? toggleSelected : undefined}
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
            {t("loadMore")}
          </button>
        )}
        {selected.length > 0 && (
          <div className="run-selection-bar">
            <span>{t("runsSelected", selected.length)}</span>
            <Button type="primary" onClick={() => setSuiteRuns(selected)}>
              {t("screeningAddToSuite")}
            </Button>
          </div>
        )}
      </div>

      {evaluationApi && suiteRuns && (
        <AddRunsToSuiteModal
          runs={suiteRuns}
          api={evaluationApi}
          onClose={() => setSuiteRuns(undefined)}
          onAdded={() => setSelected([])}
          onOpenSuite={onOpenSuite}
        />
      )}

      {canScreenRuns && screeningApi && (
        <>
          <RunScreeningLaunchDrawer
            open={launchOpen}
            workspaces={workspaceOptions(tenants, t)}
            api={screeningApi}
            agentOptions={agentOptions}
            prefill={{
              ...(tenantId.trim() ? { tenantId: tenantId.trim() } : {}),
              ...(agentDefinitionId ? { agentDefinitionId } : {}),
              ...(origin === "normal" || origin === "api" ? { origin } : {}),
              ...(timePreset !== "all" ? { timePreset } : {}),
            }}
            onClose={() => setLaunchOpen(false)}
            onOpenSettings={() => {
              setLaunchOpen(false);
              setSettingsOpen(true);
            }}
            onLaunched={(group) => {
              setScreeningNotice(t("screeningLaunchedNotice"));
              if (onOpenGroup) onOpenGroup(group.id);
              else void load(filters, false);
            }}
          />

          <RunScreeningSettingsDrawer
            open={settingsOpen}
            api={screeningApi}
            agentOptions={agentOptions}
            onClose={() => setSettingsOpen(false)}
            onSaved={() => setScreeningNotice(t("screeningSettingsSaved"))}
          />

          <RunScreeningEvidenceDrawer
            open={activeEvidenceRun !== undefined}
            tenantId={activeEvidenceRun?.tenantId}
            runId={activeEvidenceRun?.runId}
            runApi={api}
            screeningApi={screeningApi}
            agentNameById={agentNameById}
            hasPrev={evidenceIndex !== undefined && evidenceIndex > 0}
            hasNext={evidenceIndex !== undefined && evidenceIndex < visibleItems.length - 1}
            onPrev={() => setEvidenceIndex((i) => (i !== undefined && i > 0 ? i - 1 : i))}
            onNext={() =>
              setEvidenceIndex((i) => (i !== undefined && i < visibleItems.length - 1 ? i + 1 : i))
            }
            onClose={() => setEvidenceIndex(undefined)}
            onOpenFullRun={(tid, rid) => {
              const matched = visibleItems.find(
                (item) => item.tenantId === tid && item.runId === rid,
              );
              setEvidenceIndex(undefined);
              if (matched) onOpen(matched);
            }}
            {...(onOpenAgent ? { onOpenAgent } : {})}
            {...(onOpenSandboxes ? { onOpenSandboxes } : {})}
            {...(onOpenSkills ? { onOpenSkills } : {})}
            {...(evaluationApi
              ? {
                  onAddToSuite: (tid: string, rid: string) =>
                    setSuiteRuns([{ tenantId: tid, runId: rid }]),
                }
              : {})}
            onReviewed={handleReviewedRun}
          />
        </>
      )}
    </section>
  );
}

function detailText(record: RunTimelineRecordDto): string | undefined {
  const text = record.detail?.text;
  return typeof text === "string" && text.length > 0 ? text : undefined;
}

const RunMoreTarget = createContext<HTMLElement | null>(null);

function recordedEventSummary(record: RunTimelineRecordDto, t: AdminTranslate): string {
  if (
    t === zh ||
    record.kind === "assistant" ||
    record.kind === "reasoning" ||
    record.kind === "waiting"
  )
    return record.summary;
  const kind = record.event;
  if (kind === "agent.started") return t("noticeModelStarted");
  if (kind === "agent.completed") return t("noticeModelFinished");
  if (kind === "todo.updated") return t("noticeChecklistUpdated");
  if (kind === "queue.updated") return t("noticeQueueUpdated");
  if (record.kind === "error" || kind === "runtime.notice") {
    const code = typeof record.detail?.code === "string" ? record.detail.code : undefined;
    return operationDetail(record.summary, code, t);
  }
  return t("noticeRunActivity");
}

function toolAction(name: unknown, fallback: string, t: AdminTranslate = zh) {
  const labels: Record<string, string> = {
    web_fetch: t("stepReadWebPage"),
    web_search: t("stepSearchWeb"),
    read: t("toolRead"),
    write: t("toolWrite"),
    edit: t("toolEdit"),
    bash: t("toolExecCommand"),
    run_code: t("stepRunCode"),
    list_agents: t("stepViewSubtask"),
    spawn_agent: t("stepStartSubtask"),
    publish_artifact: t("stepPublishFile"),
  };
  if (typeof name === "string" && labels[name]) return labels[name];
  return t === zh && /\p{Script=Han}/u.test(fallback) && !/[a-z_]{2,}/i.test(fallback)
    ? fallback
    : t("stepCallTool");
}

function isMissingPlaygroundMock(record: RunTimelineRecordDto, playground: boolean): boolean {
  const failure = record.detail?.failure;
  const code = "PLAYGROUND_MOCK_NOT_CONFIGURED";
  return (
    playground &&
    record.kind === "tool" &&
    record.status === "failed" &&
    (record.detail?.failureCode === code ||
      (typeof failure === "object" &&
        failure !== null &&
        "code" in failure &&
        failure.code === code))
  );
}

function TimelineRecord({
  record,
  showContent,
  playground,
}: {
  readonly record: RunTimelineRecordDto;
  readonly showContent: boolean;
  readonly playground: boolean;
}) {
  const { t } = useAdminCopy();
  const text = showContent ? detailText(record) : undefined;
  const tool = record.kind === "tool";
  const label = tool
    ? toolAction(record.detail?.name ?? record.detail?.toolName ?? record.event, record.summary, t)
    : record.kind === "assistant"
      ? t("reply")
      : record.kind === "reasoning"
        ? t("stepThinking")
        : (recordKindLabels(t)[record.kind] ?? t("stepExecution"));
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
      {record.durationMs != null && <small>{formatDuration(record.durationMs, t)}</small>}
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
      {isMissingPlaygroundMock(record, playground) && <p>{t("playgroundMockMissing")}</p>}
      {record.kind === "assistant" && (text || record.summary) ? (
        <div className="run-reply">
          <AssistantMarkdown locale={localeOf(t)} text={text ?? record.summary} />
        </div>
      ) : (
        !tool &&
        recordedEventSummary(record, t) !== label && <p>{recordedEventSummary(record, t)}</p>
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
  screeningApi,
  evaluationApi,
  tenantId,
  runId,
  onBack,
  onOpenAgent,
  onOpenSuite,
  onOpenSandboxes,
  onOpenSkills,
  live = false,
}: {
  readonly api: RunExplorerApiContract;
  readonly agentApi?: Partial<AgentDefinitionApiContract> | undefined;
  readonly screeningApi?: RunScreeningApiContract | undefined;
  readonly evaluationApi?: EvaluationRedesignApiContract | undefined;
  readonly tenantId: string;
  readonly runId: string;
  readonly onBack?: () => void;
  readonly onOpenAgent?: ((definitionId: string, revisionId?: string) => void) | undefined;
  readonly onOpenSuite?: ((suiteId: string) => void) | undefined;
  readonly onOpenSandboxes?: (() => void) | undefined;
  readonly onOpenSkills?: (() => void) | undefined;
  readonly live?: boolean;
}) {
  const { t } = useAdminCopy();
  const [moreTarget, setMoreTarget] = useState<HTMLElement | null>(null);
  const [attemptId, setAttemptId] = useState<string>();
  const [detail, setDetail] = useState<RunDetailDto>();
  const [error, setError] = useAdminNotice();
  const [reload, setReload] = useState(0);
  const [trajectorySnapshot, setTrajectorySnapshot] = useState<RunTrajectoryDto>();
  const [focusRecordRequest, setFocusRecordRequest] = useState<{
    readonly recordId: string;
    readonly seq: number;
  }>();
  const [resolvedRevision, setResolvedRevision] = useState<AgentRevisionSummaryItem>();
  const [resolvedAgentName, setResolvedAgentName] = useState<string>();
  const [reviewDrawerOpen, setReviewDrawerOpen] = useState(false);
  const [metricEvidence, setMetricEvidence] = useState<RunScreeningDetail["evidence"]>();
  const [suiteModalOpen, setSuiteModalOpen] = useState(false);
  const [screeningBannerNotice, setScreeningBannerNotice] = useState<string>();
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
        setError(apiErrorNotice(reason));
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
    () => extractRunError(detail, trajectorySnapshot, t),
    [detail, trajectorySnapshot, t],
  );
  const modelFailure = modelFailureText(detail, t);
  const agentName =
    run?.agentDisplayName ?? resolvedAgentName ?? run?.agentDefinitionId ?? t("notRecorded");
  const revisionNumber = run?.agentRevisionNumber ?? resolvedRevision?.revision;
  const revisionStatus = run?.agentRevisionStatus ?? resolvedRevision?.status;
  const revisionNotes = run?.agentRevisionNotes ?? resolvedRevision?.versionNotes;
  const revisionLabel =
    revisionNumber !== undefined
      ? t(
          "versionWithSuffix",
          revisionNumber,
          revisionNotes?.trim() ? ` · ${revisionNotes.trim()}` : "",
        )
      : (run?.agentRevisionId ?? t("notRecorded"));

  return (
    <section
      className="admin-page agent-page-wide workspace-page run-detail"
      aria-label={t("runDetails")}
    >
      {!live && (
        <WorkspacePageHead
          title={run?.userInput || run?.threadTitle || t("runDetails")}
          description={
            <span className="run-detail-subline">
              {run && (
                <>
                  <span className={`run-status ${run.status}`}>
                    {runStatusLabel(run.status, t)}
                  </span>
                  <span>{formatDate(run.createdAt, t)}</span>
                </>
              )}
              <button type="button" className="text-button" onClick={() => copyText(runId)}>
                {t("copyId")}
              </button>
            </span>
          }
          parent={onBack ? { label: t("navRuns"), onBack } : undefined}
          actions={
            <Space wrap>
              {screeningApi &&
                run &&
                !run.screening &&
                ["succeeded", "failed", "cancelled"].includes(run.status) &&
                (run.origin === "normal" || run.origin === "api") && (
                  <Button
                    onClick={() => {
                      void screeningApi
                        .launch({
                          tenantId,
                          ...singleRunTimeWindow(run.createdAt),
                          runIds: [runId],
                        })
                        .then(() => {
                          setScreeningBannerNotice(t("screeningSingleQueued"));
                          setReload((value) => value + 1);
                        })
                        .catch((reason) => setError(apiErrorNotice(reason)));
                    }}
                  >
                    {t("screeningSingleRun")}
                  </Button>
                )}
              {run !== undefined && run.attempts.length > 0 && (
                <label className="run-attempt-inline">
                  <span>{t("executionCount")}</span>
                  <select
                    aria-label={t("selectRunRecord")}
                    value={detail?.attemptId ?? ""}
                    onChange={(event) => setAttemptId(event.target.value)}
                  >
                    {run.attempts.map((attempt, index) => (
                      <option key={attempt.attemptId} value={attempt.attemptId}>
                        #{index + 1} · {runStatusLabel(attempt.status, t)} ·{" "}
                        {formatDate(attempt.createdAt, t)}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </Space>
          }
        />
      )}
      <div className="admin-card run-detail-body">
        {screeningBannerNotice && (
          <Alert
            type="success"
            showIcon
            closable
            onClose={() => setScreeningBannerNotice(undefined)}
            title={screeningBannerNotice}
            style={{ margin: "12px 26px 0" }}
          />
        )}

        {!live && run?.screening && (
          <section
            className={`screening-verdict-banner${isIssueCategory(run.screening.category) ? "" : " is-clean"}`}
            style={{ margin: "16px 26px 8px" }}
            aria-label={t("screeningTitle")}
          >
            <div className="screening-verdict-head">
              <div className="screening-diag-head">
                <span
                  className={`screening-pill is-${screeningCategoryTone(run.screening.category)}`}
                >
                  {run.screening.category
                    ? screeningCategoryLabel(run.screening.category, t)
                    : screeningStatusText(run.screening.status, t)}
                </span>
                {run.screening.label && (
                  <span className="screening-sub-tag">
                    {screeningSubLabel(run.screening.label, t)}
                  </span>
                )}
                {screeningSourceLabel(run.screening.source, t) && (
                  <span className="screening-pill is-muted">
                    {screeningSourceLabel(run.screening.source, t)}
                  </span>
                )}
                {formatScreeningConfidence(run.screening) && (
                  <span className="screening-conf">
                    {t(
                      "screeningCategoryConfidence",
                      formatScreeningConfidence(run.screening) ?? "",
                    )}
                  </span>
                )}
              </div>
              <Space wrap size={8}>
                {run.screening.evidence && (
                  <Button
                    size="small"
                    onClick={() => {
                      const ev = run.screening?.evidence;
                      if (!ev) return;
                      if (ev.attemptId && ev.attemptId !== detail?.attemptId) {
                        setAttemptId(ev.attemptId);
                      }
                      const matchedTimeline = detail?.timeline.records.find(
                        (rec) => ev.sequence >= rec.sequence && ev.sequence <= rec.endSequence,
                      );
                      const matchedTrace = trajectorySnapshot?.records.find(
                        (rec) =>
                          rec.id.includes(`:${ev.sequence}`) ||
                          (matchedTimeline && rec.summary === matchedTimeline.summary),
                      );
                      if (matchedTrace) {
                        focusSeqRef.current += 1;
                        setFocusRecordRequest({
                          recordId: matchedTrace.id,
                          seq: focusSeqRef.current,
                        });
                      } else {
                        setReviewDrawerOpen(true);
                      }
                    }}
                  >
                    {t("screeningJumpToEvidence")} (#{run.screening.evidence.sequence})
                  </Button>
                )}
                {screeningApi && (
                  <Button size="small" onClick={() => setReviewDrawerOpen(true)}>
                    {t("screeningReviewCategory")}
                  </Button>
                )}
                {evaluationApi && (
                  <Button size="small" type="primary" onClick={() => setSuiteModalOpen(true)}>
                    {t("screeningAddToSuite")}
                  </Button>
                )}
              </Space>
            </div>
            <p className="screening-verdict-reason">
              {screeningReasonTextLocalized(run.screening, t)}
            </p>
            {run.screening.candidates && run.screening.candidates.length > 0 && (
              <div className="screening-candidates">
                <span>{t("screeningCandidatesLabel")}</span>
                {run.screening.candidates.slice(0, 4).map((cand) => (
                  <span key={cand.category} className="screening-candidate-chip">
                    {screeningCategoryLabel(cand.category, t)} {Math.round(cand.probability * 100)}%
                  </span>
                ))}
              </div>
            )}
            {run.screening.metrics && screeningApi && (
              <RunScreeningMetricsPanel
                metrics={run.screening.metrics}
                assessment={run.screening.assessment}
                onJump={(anchor) => {
                  setMetricEvidence(anchor);
                  setReviewDrawerOpen(true);
                }}
              />
            )}
          </section>
        )}
        {error !== undefined && (
          <div className="error-banner" role="alert">
            {error}
            <button
              type="button"
              className="text-button"
              onClick={() => setReload((value) => value + 1)}
            >
              {t("reloadTrace")}
            </button>
          </div>
        )}

        {!live && run && (
          // 发起人与对话创建者可能不是同一人，放在首屏，不收进「更多」。
          <dl className="run-people" title={t("workspaceIdLabel", tenantId)}>
            <div>
              <dt>{t("runInitiator")}</dt>
              <dd>
                <Person
                  name={runUserName(run, t)}
                  email={run.userEmail}
                  fallback={t("unknownUser")}
                />
              </dd>
            </div>
            {(run.conversationCreatorDisplayName || run.conversationCreatorEmail) && (
              <div>
                <dt>{t("conversationCreator")}</dt>
                <dd>
                  <Person
                    name={run.conversationCreatorDisplayName}
                    email={run.conversationCreatorEmail}
                  />
                </dd>
              </div>
            )}
          </dl>
        )}

        {run?.status === "cancelled" ? (
          <p className="boundary-note" role="status">
            {t("runStoppedNotice")}
          </p>
        ) : (
          extractedError && (
            <section className="run-error-summary-card" role="alert" aria-label={t("errorSummary")}>
              <div className="run-error-summary-copy">
                <div className="run-error-summary-head">
                  <strong>
                    {run?.status === "failed" ? t("runExecutionError") : t("executionError")}
                  </strong>
                  {extractedError.code && (
                    <>
                      <code className="run-error-code-pill eval-mono">{extractedError.code}</code>
                      <button
                        type="button"
                        className="text-button"
                        onClick={() => copyText(extractedError.code ?? "")}
                      >
                        {t("copyErrorCode")}
                      </button>
                    </>
                  )}
                </div>
                <div className="run-error-summary-message">
                  {extractedError.code === undefined && t !== zh
                    ? t("trajectoryUnknownError")
                    : operationDetail(extractedError.message, extractedError.code, t)}
                </div>
                {modelFailure !== undefined && (
                  <div className="run-error-summary-message">{modelFailure}</div>
                )}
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
                  {t("jumpToTraceError")}
                </button>
              )}
            </section>
          )
        )}

        {!live && run && ["queued", "running", "waiting"].includes(run.status) && (
          <p className="boundary-note">{t("runMetricsPending")}</p>
        )}

        {run &&
          usageMetrics &&
          (live ? (
            <div className="playground-run-meta">
              <span>
                {runStatusLabel(run.status, t)} · {formatDuration(run.durationMs, t)} ·{" "}
                {formatCount(usageMetrics.totalTokens, t)} Token
              </span>
              <a
                href={`${adminBasePath}runs/${encodeURIComponent(tenantId)}/${encodeURIComponent(runId)}`}
              >
                {t("fullRunRecord")}
              </a>
            </div>
          ) : (
            <section className="run-detail-metrics" aria-label={t("runKeyMetrics")}>
              {[
                [
                  t("callCountModelTool"),
                  `${formatCount(run.modelCalls, t)} / ${formatCount(run.toolCalls, t)}`,
                ],
                [t("duration"), formatDuration(run.durationMs, t)],
                ["Token", formatCount(usageMetrics.totalTokens, t)],
                [t("cacheHitRate"), formatCacheHitRate(usageMetrics.cacheHitRate)],
              ].map(([label, value]) => (
                <span className="run-kpi-card" key={label}>
                  <small>{label}</small>
                  <strong>{value}</strong>
                </span>
              ))}
            </section>
          ))}
        {detail?.contentAccess && run?.userInput && (
          <section className="run-question-full">
            <h3>{t("question")}</h3>
            <p>{run.userInput}</p>
          </section>
        )}
        {detail !== undefined ? (
          <section aria-label={t("executionProcess")} className="run-process">
            <h3>{t("executionProcess")}</h3>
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
              {t("loadingRun")}
            </p>
          )
        )}
        {detail?.contentAccess &&
          run &&
          (run.origin === "playground" || run.origin === "evaluation") &&
          ["succeeded", "failed", "cancelled"].includes(run.status) && (
            <PlaygroundArtifacts key={`${tenantId}/${runId}`} tenantId={tenantId} runId={runId} />
          )}
        {!live && detail?.contentAccess && run?.feedback !== undefined && (
          <section className="run-feedback-card" aria-label={t("endUserFeedback")}>
            <h3>{t("endUserFeedback")}</h3>
            {run.feedback.length === 0 ? (
              <p className="run-feedback-empty">{t("noFeedbackYet")}</p>
            ) : (
              run.feedback.map((feedback) => (
                <article key={feedback.userId} className="run-feedback-item">
                  <strong>{feedback.rating === "up" ? t("thumbsUp") : t("thumbsDown")}</strong>
                  <small>
                    {" "}
                    · {t === zh ? feedback.userId : <Identifier value={feedback.userId} />} ·{" "}
                    {formatDate(feedback.updatedAt, t)}
                  </small>
                  {feedback.comment !== undefined && <p>{feedback.comment}</p>}
                </article>
              ))
            )}
          </section>
        )}
        {run && (
          <details className="run-more">
            <summary>{t("more")}</summary>
            <div ref={setMoreTarget} />
            {run !== undefined && (
              <section className="run-identity-strip" aria-label={t("attributionAndContext")}>
                <div className="run-id-cell">
                  <span className="run-id-label">{t("ownerAgent")}</span>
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
                  <span className="run-id-label">{t("executedVersion")}</span>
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
                          ? t("published")
                          : revisionStatus === "draft"
                            ? t("draft")
                            : revisionStatus === "revoked"
                              ? t("revoked")
                              : revisionStatus}
                      </span>
                    )}
                  </div>
                </div>
                <div className="run-id-cell">
                  <span className="run-id-label">{t("runSource")}</span>
                  <div className="run-id-val">
                    <span
                      className={`run-inline-pill${run.origin === "evaluation" ? " is-eval" : ""}`}
                    >
                      {runOriginLabel(run.origin, t)}
                    </span>
                  </div>
                </div>
              </section>
            )}

            <p>{t("failedToolCalls", formatCount(run.failedToolCalls, t))}</p>
            <p>
              {t(
                "tokenBreakdown",
                formatCount(run.usage.inputTokens, t),
                " ",
                formatCount(run.usage.cacheReadTokens, t),
                formatCount(run.usage.outputTokens, t),
                " ",
              )}
            </p>
          </details>
        )}
      </div>

      {!live && screeningApi && (
        <RunScreeningEvidenceDrawer
          open={reviewDrawerOpen}
          tenantId={tenantId}
          runId={runId}
          initialScreening={run?.screening}
          initialEvidence={metricEvidence}
          runApi={api}
          screeningApi={screeningApi}
          onClose={() => {
            setReviewDrawerOpen(false);
            setMetricEvidence(undefined);
          }}
          {...(onOpenAgent ? { onOpenAgent: (defId: string) => onOpenAgent(defId) } : {})}
          {...(onOpenSandboxes ? { onOpenSandboxes } : {})}
          {...(onOpenSkills ? { onOpenSkills } : {})}
          {...(evaluationApi ? { onAddToSuite: () => setSuiteModalOpen(true) } : {})}
          onReviewed={(_tid, _rid, updated) => {
            setDetail((current) =>
              current ? { ...current, run: { ...current.run, screening: updated } } : current,
            );
            setScreeningBannerNotice(t("screeningReviewSaved"));
          }}
        />
      )}

      {!live && evaluationApi && suiteModalOpen && (
        <AddRunsToSuiteModal
          runs={[{ tenantId, runId }]}
          api={evaluationApi}
          onClose={() => setSuiteModalOpen(false)}
          onOpenSuite={onOpenSuite}
        />
      )}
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
  const { t } = useAdminCopy();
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
      api.readTrajectory?.(...args) ?? Promise.reject(new Error(legacy("traceUnavailable")));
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
        {t(
          "loadingFullTrace",
          trajectoryProgress.events.toLocaleString(localeOf(t)),
          (trajectoryProgress.bytes / (1024 * 1024)).toFixed(1),
        )}
      </p>
    );
  }
  const timeline = detail.timeline;
  return (
    <>
      {trajectoryError && (
        <p className="boundary-note" role="alert">
          {t("fullTraceError")}
        </p>
      )}
      {trajectory !== undefined && trajectory.records.length === 0 && (
        <p className="boundary-note">{t("runPredatesFullTrace")}</p>
      )}
      {timeline.records.length === 0 ? (
        <p className="empty-state" role="status">
          {live
            ? t("noExecutionEventsYet", runStatusLabel(detail.run.status, t))
            : t("runPredatesNoEvents")}
        </p>
      ) : (
        <>
          <ol className="run-timeline">
            {timeline.records.map((record) => (
              <TimelineRecord
                key={record.id}
                record={record}
                showContent={detail.contentAccess}
                playground={detail.run.origin === "playground"}
              />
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
  const { t } = useAdminCopy();
  const json = useMemo(() => JSON.stringify(detail, null, 2), [detail]);
  return (
    <div className="trajectory-entry-detail">
      <button type="button" className="text-button" onClick={() => copyText(json)}>
        {t("copyJson")}
      </button>
      <pre className="run-timeline-content">{json}</pre>
    </div>
  );
}

function trajectoryRecordLabel(record: RunTrajectoryRecordDto, t: AdminTranslate): string {
  if (t === zh) return record.label;
  switch (record.kind) {
    case "tool":
    case "subtool":
      return toolAction(record.label, record.summary, t);
    case "assistant":
      return t("reply");
    case "reasoning":
      return t("reasoning");
    case "user":
      return t("userInput");
    default:
      return t(record.isError ? "trajectoryUnknownError" : "noticeRunActivity");
  }
}

function trajectoryRecordTitle(record: RunTrajectoryRecordDto, t: AdminTranslate): string {
  if (t === zh) return `${record.sessionLabel} · ${record.label}: ${record.summary}`;
  const label = trajectoryRecordLabel(record, t);
  return record.sessionLabel ? `${t("trajectorySubtask")} · ${label}` : label;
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
  const { t } = useAdminCopy();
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
      <div className="trajectory-toolbar" role="toolbar" aria-label={t("traceViewControls")}>
        <div className="trajectory-toolbar-checks">
          <label>
            <input
              type="checkbox"
              checked={showDuration}
              onChange={(event) => setShowDuration(event.target.checked)}
            />
            <span>{t("elapsed")}</span>
          </label>
          <label>
            <input
              type="checkbox"
              checked={showTurns}
              onChange={(event) => setShowTurns(event.target.checked)}
            />
            <span>{t("turns")}</span>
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
            <span>{t("calls")}</span>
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
            <span>{t("subcalls")}</span>
          </label>
        </div>
        <div className="trajectory-toolbar-right">
          <input
            aria-label={t("searchTrace")}
            placeholder={t("searchTracePlaceholder")}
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
              {allVisibleExpanded ? t("collapseAll") : t("expandAll")}
            </button>
          )}
        </div>
      </div>
      {lastPage > 0 && (
        <nav className="trajectory-toolbar" aria-label={t("traceWindow")}>
          <button
            type="button"
            disabled={start === 0}
            onClick={() => setPage(start / trajectoryWindowSize - 1)}
          >
            {t("previousGroup")}
          </button>
          <span aria-live="polite">
            {t("showingRange", start + 1, start + visibleRecords.length, records.length)}
          </span>
          <button
            type="button"
            disabled={page >= lastPage}
            onClick={() => setPage(start / trajectoryWindowSize + 1)}
          >
            {t("nextGroup")}
          </button>
        </nav>
      )}
      <section className="trajectory-timeline" aria-label={t("traceTimeline")}>
        {(["input", "model", "tools"] as const).map((lane) => (
          <div className="trajectory-lane" key={lane}>
            <strong>
              {lane === "input" ? t("input") : lane === "model" ? t("model") : t("tools")}
            </strong>
            <div className="trajectory-lane-track">
              {visibleRecords
                .filter((record) => record.lane === lane)
                .map((record) => (
                  <button
                    type="button"
                    key={record.id}
                    aria-label={
                      t === zh
                        ? `${record.sessionLabel} ${record.label} ${record.summary}`
                        : trajectoryRecordTitle(record, t)
                    }
                    title={trajectoryRecordTitle(record, t)}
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
          <span>{t("turnLabel", usage.turns)}</span>
          <span>{t("callsWithFailures", usage.calls, usage.failedCalls)}</span>
          <span>
            {t("generationSpeed", " ")}
            {ledger.outputTokensPerSecond === null
              ? "—"
              : `${ledger.outputTokensPerSecond.toFixed(1)} tok/s`}
          </span>
          <span>
            {t("contextUsage")}
            {contextPercent === undefined ? "—" : `${contextPercent}%`}
          </span>
        </div>
      </section>
    </>
  );
  return (
    <section className="trajectory-debugger" aria-label={t("fullRunTrace")}>
      {trajectory.missingEvents > 0 && (
        <p className="boundary-note" role="status">
          {t("missingEvents", trajectory.missingEvents.toLocaleString(localeOf(t)))}
        </p>
      )}
      {trajectory.partial && (
        <p className="boundary-note" role="status">
          {trajectory.truncatedEvents > 0
            ? t("oversizeEvents", trajectory.truncatedEvents.toLocaleString(localeOf(t)))
            : t("readLimitReached")}
          {t(
            "summaryPartial",
            trajectory.loadedEvents.toLocaleString(localeOf(t)),
            (trajectory.loadedBytes / (1024 * 1024)).toFixed(1),
          )}
        </p>
      )}
      <div className="trajectory-ledger">
        {[...groups].map(([groupKey, turnRecords]) => (
          <section className="trajectory-turn" key={groupKey}>
            {showTurns && (
              <h3>
                {turnRecords[0]?.sessionLabel ? turnRecords[0].sessionLabel + " · " : ""}
                {t("turnOrdinal", " ", turnNumbers.get(groupKey))}
              </h3>
            )}
            {turnRecords.map((record) => {
              const isExpanded = expanded.has(record.id);
              const reply = assistantReply(record);
              const isTool = record.kind === "tool" || record.kind === "subtool";
              const label = isTool
                ? toolAction(record.label, record.summary, t)
                : record.kind === "assistant"
                  ? reply
                    ? t("reply")
                    : t("stepThinking")
                  : record.kind === "user"
                    ? t("question")
                    : record.kind === "reasoning"
                      ? t("stepThinking")
                      : t("executionRecords");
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
                      {record.durationMs == null ? "" : formatDuration(record.durationMs, t)}{" "}
                      {isExpanded ? "▾" : "▸"}
                    </span>
                  </button>
                  {reply && (
                    <div className="run-reply">
                      <AssistantMarkdown locale={localeOf(t)} text={reply} />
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
          <summary>{t("more")}</summary>
          {controls}
        </details>
      )}

      {trajectory.records.length === 0 && (
        <p className="empty-state">
          {trajectory.partial ? t("nothingProjectable") : t("runPredatesViewTimeline")}
        </p>
      )}
    </section>
  );
}
