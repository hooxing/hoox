import { projectInternalTrajectory } from "@hoox/trajectory";
import type {
  RunDetailDto,
  RunExplorerApiContract,
  RunTimelineRecordDto,
  RunTrajectoryPageDto,
  RunTrajectoryRecordDto,
} from "./run-explorer-api.js";

type TraceEvent = RunTrajectoryPageDto["events"][number];

export interface TraceEvents {
  readonly events: readonly TraceEvent[];
  readonly bytes: number;
  readonly truncated: number;
  /** 达到读取上限，后面的事件没有读。 */
  readonly limited: boolean;
  /** 刷新时从最后一页的游标重读，前面的事件原样保留。 */
  readonly resume: {
    readonly cursor: string | undefined;
    readonly events: number;
    readonly bytes: number;
    readonly truncated: number;
  };
}

export async function loadTraceEvents(
  readPage: NonNullable<RunExplorerApiContract["readTrajectory"]>,
  tenantId: string,
  runId: string,
  attemptId: string,
  {
    previous,
    stopped,
    onProgress,
    limits = { events: 50_000, bytes: 20 * 1024 * 1024 },
  }: {
    readonly previous?: TraceEvents | undefined;
    /** 调用方已经离开时不再翻页：每一页都是一次正文读取和审计。 */
    readonly stopped?: () => boolean;
    readonly onProgress?: (events: number, bytes: number) => void;
    readonly limits?: { readonly events: number; readonly bytes: number };
  } = {},
): Promise<TraceEvents> {
  if (previous?.limited) return previous;
  let cursor = previous?.resume.cursor;
  const events = previous ? previous.events.slice(0, previous.resume.events) : [];
  let bytes = previous?.resume.bytes ?? 0;
  let truncated = previous?.resume.truncated ?? 0;
  let resume = { cursor, events: events.length, bytes, truncated };
  let limited = false;
  while (!stopped?.()) {
    resume = { cursor, events: events.length, bytes, truncated };
    const page = await readPage(tenantId, runId, attemptId, cursor);
    if (events.length + page.events.length > limits.events || bytes + page.bytes > limits.bytes) {
      limited = true;
      break;
    }
    for (const event of page.events) {
      if (event.truncated === true) truncated += 1;
      events.push(event);
    }
    bytes += page.bytes;
    onProgress?.(events.length, bytes);
    if (!page.hasMore || page.nextCursor === undefined) break;
    cursor = page.nextCursor;
  }
  return { events, bytes, truncated, limited, resume };
}

/** 按 Session 分别投影，再按时间合成一条轨迹。 */
export function projectTrace(events: readonly TraceEvent[]) {
  const sessions = new Map<string, TraceEvent[]>();
  for (const event of events) {
    const sessionId = JSON.stringify([event.agentThreadId, event.agentTurnId]);
    const session = sessions.get(sessionId);
    if (session) session.push(event);
    else sessions.set(sessionId, [event]);
  }
  // 丢失的事件仍占用序号；每个 Session 从 1 连续编号。只读到前缀时空号同样代表缺失。
  let missing = 0;
  let first = Number.POSITIVE_INFINITY;
  const projected = [...sessions].map(([sessionId, items]) => {
    let max = 0;
    let start = Number.POSITIVE_INFINITY;
    for (const event of items) {
      max = Math.max(max, event.sequence);
      const time = Date.parse(event.occurredAt);
      if (Number.isFinite(time)) start = Math.min(start, time);
    }
    missing += max - new Set(items.map((event) => event.sequence)).size;
    first = Math.min(first, start);
    const thread = items[0]?.agentThreadId;
    return {
      sessionId,
      // 只存子任务的 Session 名，界面文字在渲染时按语言拼。
      sessionLabel: !thread || thread === "main" ? "" : thread,
      start,
      records: projectInternalTrajectory(
        items.map(({ agentThreadId: _thread, agentTurnId: _turn, ...event }) => event),
      ).records,
    };
  });
  const records: (RunTrajectoryRecordDto & { readonly order: number })[] = projected.flatMap(
    ({ sessionId, sessionLabel, start, records: items }) =>
      items.map((record, order) => ({
        ...record,
        // 投影 ID 带结束序号，步骤进行中会变；起始序号不变。
        id: `${encodeURIComponent(sessionId)}:${record.sequence}`,
        sessionId,
        sessionLabel,
        // 会话内保留投影的单调相对时间，跨会话只用会话起点的墙钟差对齐，避免同毫秒事件乱序。
        monotonicOffsetMs:
          (Number.isFinite(start) && Number.isFinite(first) ? start - first : 0) +
          record.monotonicOffsetMs,
        order,
      })),
  );
  records.sort(
    (left, right) =>
      left.monotonicOffsetMs - right.monotonicOffsetMs ||
      (left.sessionId === right.sessionId
        ? left.order - right.order
        : left.sessionId.localeCompare(right.sessionId)),
  );
  return { records, missing };
}

export interface TraceCall {
  readonly callId: string;
  readonly name: string;
  readonly args: unknown;
}

export interface TraceStep {
  readonly id: string;
  readonly kind: "system" | "input" | "model" | "tool" | "note";
  readonly sessionLabel: string;
  readonly turn: number;
  readonly offsetMs: number;
  readonly durationMs?: number | undefined;
  readonly isError: boolean;
  readonly isRunning: boolean;
  /** 列表里单行显示的正文；工具行另用名称、参数和结果拼出。 */
  readonly text: string;
  readonly name?: string;
  readonly callId?: string;
  readonly args?: unknown;
  readonly result?: unknown;
  readonly thinking?: string;
  readonly reply?: string;
  readonly errorMessage?: string | undefined;
  readonly errorCode?: string | undefined;
  readonly calls?: readonly TraceCall[];
  /** 模型回复里「【节点】」开头的行，作阶段分隔。 */
  readonly milestones?: readonly string[];
  readonly raw: unknown;
}

const object = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
const string = (value: unknown): string => (typeof value === "string" ? value : "");

/** 工具结果里常见的 `content[].text`。 */
export function contentText(value: unknown): string {
  const content = object(value)?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => string(object(part)?.text).trim())
    .filter(Boolean)
    .join("\n");
}

function errorFields(value: unknown): { code?: string | undefined; message?: string | undefined } {
  const record = object(value);
  if (!record) return {};
  const nested = object(record.error) ?? object(object(record.result)?.error);
  return {
    code: string(record.code ?? record.errorCode ?? nested?.code).trim() || undefined,
    message:
      string(record.message ?? record.errorMessage ?? nested?.message).trim() ||
      contentText(record.result) ||
      undefined,
  };
}

const MILESTONE = /^[\s>#*-]*【节点】\s*(.+?)\**$/gmu;
const milestonesOf = (text: string) => [...text.matchAll(MILESTONE)].map((match) => match[1] ?? "");
/** 节点行已经作为分隔条显示，正文里不再重复；整段只有节点行时保留原文。 */
const withoutMilestones = (text: string) => text.replace(MILESTONE, "").trim() || text;

// 运行时为模型加在用户原话前面的块；只在展示时略过，原始内容不动。
const RUNTIME_BLOCK = /^\[(RUNTIME_[A-Z_]+) [^\]\n]*\]\n[\s\S]*?\n\[\/\1\]\n/u;

/** 列表和内容区显示的用户原话。首轮里记忆、技能文字也排在原话前面，一并略过。 */
function userWords(text: string, userInput: string | undefined): string {
  let rest = text;
  while (RUNTIME_BLOCK.test(rest)) rest = rest.replace(RUNTIME_BLOCK, "");
  return userInput && rest.endsWith(userInput) ? userInput : rest;
}

/** 完整轨迹记录 → 页面步骤。`active` 为 Run 仍在执行。 */
export function stepsFromTrajectory(
  records: readonly RunTrajectoryRecordDto[],
  active: boolean,
  userInput?: string | undefined,
  providerNames?: ReadonlyMap<string, string> | undefined,
): TraceStep[] {
  // userInput 是首轮原话；中途插话可能恰好以它结尾，不能据此截短。
  const prompt = records.find((record) => record.sessionLabel === "" && record.label === "USER");
  return records.map((record) => {
    const detail = object(record.detail);
    const base = {
      id: record.id,
      sessionLabel: record.sessionLabel,
      turn: record.turn,
      offsetMs: record.monotonicOffsetMs,
      durationMs: record.durationMs ?? undefined,
      isError: record.isError,
      isRunning: false,
      raw: record.detail,
    };
    if (record.kind === "system") {
      const model = object(detail?.model);
      const providerKey = string(model?.provider).trim();
      const modelId = string(model?.id).trim();
      const providerName = providerKey ? (providerNames?.get(providerKey) ?? providerKey) : "";
      const text =
        providerName || modelId
          ? [providerName, modelId].filter(Boolean).join(" / ")
          : record.summary;
      return { ...base, kind: "system", text };
    }
    if (record.kind === "user") {
      const text =
        string(detail?.text) || contentText(object(detail?.message) ?? detail) || record.summary;
      return {
        ...base,
        kind: "input",
        text: userWords(text, record === prompt ? userInput : undefined),
      };
    }
    if (record.kind === "assistant" || record.kind === "reasoning") {
      const message = object(detail?.message);
      const content = message?.content;
      const parts = Array.isArray(content) ? content.map((part) => object(part) ?? {}) : [];
      const join = (type: string, key: string) =>
        parts
          .filter((part) => part.type === type)
          .map((part) => string(part[key]))
          .filter(Boolean)
          .join("\n\n");
      const written = typeof content === "string" ? content : join("text", "text");
      const reply = withoutMilestones(written);
      const thinking = join("thinking", "thinking");
      const calls = parts
        .filter((part) => part.type === "toolCall")
        .map((part) => ({
          callId: string(part.id),
          name: string(part.name),
          args: part.arguments,
        }));
      const errorMessage = record.isError
        ? string(message?.errorMessage) || string(message?.stopReason) || record.summary
        : undefined;
      const isRunning = active && !record.isError && !string(message?.stopReason);
      return {
        ...base,
        kind: "model",
        isRunning,
        thinking,
        reply,
        calls,
        errorMessage,
        milestones: milestonesOf(written),
        text: errorMessage ?? (reply || thinking || calls.map((call) => call.name).join("、")),
      };
    }
    if (record.kind === "tool" || record.kind === "subtool") {
      const start = object(detail?.start);
      const end = object(detail?.end);
      const result = end?.result ?? end?.details;
      const error = record.isError ? errorFields(end) : {};
      return {
        ...base,
        kind: "tool",
        name: record.label,
        callId: string(detail?.callId),
        args: start?.args ?? start?.input,
        result,
        isRunning: active && detail !== undefined && detail.end === null,
        errorMessage: record.isError ? (error.message ?? record.summary) : undefined,
        errorCode: error.code,
        text: record.label,
      };
    }
    const error = record.isError ? errorFields(record.detail) : {};
    return {
      ...base,
      kind: "note",
      text: record.summary,
      errorCode: error.code,
      errorMessage: record.isError ? (error.message ?? record.summary) : undefined,
    };
  });
}

/**
 * 没有完整轨迹时（无正文权限、旧运行、读取失败）用持久事件时间线；
 * 无权限时服务端只给结构，这里不补任何正文。
 */
export function stepsFromTimeline(
  detail: RunDetailDto,
  summaryOf: (record: RunTimelineRecordDto) => string,
): TraceStep[] {
  const { records } = detail.timeline;
  const active = isActiveRun(detail.run.status);
  const first = Date.parse(records[0]?.startedAt ?? "");
  const steps: TraceStep[] = [];
  const modelByStep = new Map<number, number>();
  for (const record of records) {
    const info = record.detail;
    const failed = record.status === "failed";
    // 生命周期记录不是用户关心的步骤。
    if (!failed && (record.kind === "state" || /^agent\./u.test(record.event))) continue;
    const start = Date.parse(record.startedAt);
    const base = {
      id: record.id,
      sessionLabel: "",
      turn: 1,
      offsetMs: Number.isFinite(start - first) ? Math.max(0, start - first) : 0,
      durationMs: record.durationMs,
      isError: failed,
      isRunning: active && record.status === "running",
      raw: detail.contentAccess ? info : undefined,
    };
    const content = detail.contentAccess ? string(info?.text) : "";
    if (record.kind === "tool") {
      const failure = errorFields(info?.failure ?? info);
      // 无正文权限时结构接口只给 failureCode。
      const code = string(info?.failureCode) || failure.code;
      steps.push({
        ...base,
        kind: "tool",
        name: record.event,
        callId: string(info?.callId),
        args: detail.contentAccess ? (info?.args ?? info?.input) : undefined,
        errorMessage: failed ? (failure.message ?? summaryOf(record)) : undefined,
        errorCode: failed ? code : undefined,
        text: record.event,
      });
      continue;
    }
    if (record.kind === "reasoning" || record.kind === "assistant") {
      const text = content || summaryOf(record);
      const patch =
        record.kind === "reasoning"
          ? { thinking: text }
          : { reply: withoutMilestones(text), milestones: milestonesOf(content) };
      const at = record.step === undefined ? undefined : modelByStep.get(record.step);
      const current = at === undefined ? undefined : steps[at];
      // 同一步的思考和回复是同一次模型调用。
      if (current && at !== undefined) {
        steps[at] = {
          ...current,
          ...patch,
          text: patch.reply ?? text,
          isRunning: base.isRunning,
          isError: current.isError || failed,
          durationMs: (current.durationMs ?? 0) + (record.durationMs ?? 0),
        };
        continue;
      }
      if (record.step !== undefined) modelByStep.set(record.step, steps.length);
      steps.push({ ...base, kind: "model", text: patch.reply ?? text, calls: [], ...patch });
      continue;
    }
    const error = failed ? errorFields(info) : {};
    steps.push({
      ...base,
      kind: "note",
      text: content || summaryOf(record),
      errorCode: error.code,
      errorMessage: failed ? (error.message ?? summaryOf(record)) : undefined,
    });
  }
  return steps;
}

export const isActiveRun = (status: string): boolean =>
  status === "queued" || status === "running" || status === "waiting";

/** 这次运行最后的回复；子任务的回复不算。 */
export const finalReply = (steps: readonly TraceStep[]): TraceStep | undefined =>
  steps.findLast((step) => !step.sessionLabel && step.reply);

/** 打开时看哪一步：失败看出错处，运行中看最新，其余看最后的回复。 */
export function defaultStepId(steps: readonly TraceStep[], status: string): string | undefined {
  const found =
    status === "failed"
      ? steps.findLast((step) => step.isError)
      : isActiveRun(status)
        ? (steps.findLast((step) => step.isRunning) ?? steps.at(-1))
        : finalReply(steps);
  return (found ?? steps.at(-1))?.id;
}

/** 筛查证据按持久事件序号定位；轨迹里用工具调用号或第几次模型调用对应。 */
export function evidenceStepId(
  detail: RunDetailDto,
  steps: readonly TraceStep[],
  sequence: number,
): string | undefined {
  const record = detail.timeline.records.find(
    (item) => sequence >= item.sequence && sequence <= item.endSequence,
  );
  if (!record) return undefined;
  const direct = steps.find((step) => step.id === record.id);
  if (direct) return direct.id;
  const callId = string(record.detail?.callId);
  if (record.kind === "tool") return steps.find((step) => callId && step.callId === callId)?.id;
  if (record.step === undefined) return undefined;
  return steps.filter((step) => step.kind === "model" && !step.sessionLabel)[record.step - 1]?.id;
}
