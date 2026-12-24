import type { HooxAdminClient } from "@hoox/sdk/admin";
import { invalidResponse, record } from "./client.js";
import { messages } from "./i18n/index.js";

type Operation = Parameters<HooxAdminClient["request"]>[0];
export type TraceSource = "run" | "user-run" | "case";

const runOperations = {
  run: { detail: "getRun", content: "getRunContent", events: "getRunTrajectory" },
  "user-run": {
    detail: "getUserAppRun",
    content: "getUserAppRunContent",
    events: "getUserAppRunTrajectory",
  },
} as const;

// 服务端时间线对单段回复和推理只保留末尾这么多字符。
const timelineTextLimit = 32_768;
const maximumPages = 1_000;
const active = new Set(["queued", "running", "waiting", "pending", "launching", "processing"]);

type Read = (
  operation: Operation,
  path: Record<string, string>,
  query?: Record<string, string | number>,
) => Promise<Record<string, unknown>>;

function reader(client: HooxAdminClient): Read {
  return async (operation, path, query = {}) => {
    const envelope = await client.request(operation, {
      path,
      query,
      signal: AbortSignal.timeout(60_000),
    } as Parameters<HooxAdminClient["request"]>[1]);
    return record(record(envelope).data);
  };
}

function list(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) invalidResponse();
  return value.map(record);
}

// 兼容未返回 argumentStatus 的后台。
const permitFreeTools = new Set([
  "skill",
  "todo_write",
  "collapse_process_for_final_answer",
  "run_code",
  "spawn_agent",
  "send_message",
  "followup_task",
  "wait_agent",
  "interrupt_agent",
  "list_agents",
]);

function partialReasons(
  events: Record<string, unknown>[],
  evidenceGaps: Record<string, unknown> | undefined,
  argumentImpact: string,
) {
  const text = messages().trace;
  const argumentGapReasons: Readonly<Record<string, string>> = text.argumentStatus;
  const missingEvents = evidenceGaps?.missingEvents;
  const reasons: string[] = [];
  if (typeof missingEvents === "number" && missingEvents > 0)
    reasons.push(text.missingEvents(missingEvents));
  if (evidenceGaps?.incompleteArguments === false) return reasons;
  const missing = events.flatMap((event) => {
    if (event.kind !== "tool.started") return [];
    const content = event.content === undefined ? {} : record(event.content);
    const name = String(content.toolName ?? text.unknownTool);
    const status = content.argumentStatus;
    if (typeof status === "string") {
      const reason = Object.hasOwn(argumentGapReasons, status)
        ? argumentGapReasons[status]
        : undefined;
      return reason ? [text.toolCall(String(event.sequence), name, reason)] : [];
    }
    return content.arguments === undefined && !permitFreeTools.has(name)
      ? [text.toolCall(String(event.sequence), name, undefined)]
      : [];
  });
  reasons.push(
    missing.length
      ? text.missingArguments(missing, argumentImpact)
      : text.someArgumentsMissing(argumentImpact),
  );
  return reasons;
}

async function pages(
  read: Read,
  operation: Operation,
  path: Record<string, string>,
  query: Record<string, string | number>,
  gap: (reason: string) => void,
  argumentImpact = messages().trace.argumentImpact,
) {
  const text = messages().trace;
  const events: Record<string, unknown>[] = [];
  const statuses = new Set<string>();
  let evidenceGaps: Record<string, unknown> | undefined;
  let cursor: string | undefined;
  for (let page = 0; ; page += 1) {
    if (page === maximumPages) {
      gap(text.tooManyPages(maximumPages));
      break;
    }
    const data = await read(operation, path, { ...query, ...(cursor ? { cursor } : {}) });
    events.push(...list(data.events));
    if (typeof data.evidenceStatus === "string") statuses.add(data.evidenceStatus);
    if (data.evidenceGaps !== undefined) evidenceGaps = record(data.evidenceGaps);
    if (data.contentAccess === false) statuses.add("redacted");
    const next = typeof data.nextCursor === "string" ? data.nextCursor : undefined;
    if (data.hasMore === true && !next) invalidResponse();
    if (!next || next === cursor) break;
    cursor = next;
  }
  for (const status of statuses) {
    if (status === "partial") {
      for (const reason of partialReasons(events, evidenceGaps, argumentImpact)) gap(reason);
    } else if (status !== "available") gap(text.evidenceStatus(status));
  }
  const truncated = events.filter((event) => event.truncated === true);
  if (truncated.length) gap(text.truncatedEvents(truncated.map((event) => String(event.sequence))));
  if (!events.length) gap(text.noEvents);
  return events;
}

// 丢失的轨迹事件仍占用序号；每个 Session 从 1 连续编号，空号就是缺口。
function missingEventCount(events: Record<string, unknown>[]) {
  const sessions = new Map<string, Set<number>>();
  for (const event of events) {
    const key = JSON.stringify([event.agentThreadId, event.agentTurnId]);
    const seen = sessions.get(key) ?? new Set<number>();
    if (typeof event.sequence === "number") seen.add(event.sequence);
    sessions.set(key, seen);
  }
  let missing = 0;
  for (const seen of sessions.values())
    missing += [...seen].reduce((max, value) => Math.max(max, value), 0) - seen.size;
  return missing;
}

async function collectRun(
  read: Read,
  source: "run" | "user-run",
  path: { tenantId: string; runId: string },
  gaps: string[],
) {
  const text = messages().trace;
  const operations = runOperations[source];
  const detail = await read(operations.detail, path);
  const run = record(detail.run);
  if (typeof run.status === "string" && active.has(run.status))
    gaps.push(text.unfinished(run.status));
  const attempts = [];
  let finalReply: { attemptId: string; text: string; stopReason?: unknown } | null = null;
  for (const attempt of list(run.attempts)) {
    const attemptId = String(attempt.attemptId);
    const gap = (reason: string) => gaps.push(text.attempt(attemptId, reason));
    const content = await read(operations.content, path, { attemptId });
    if (content.contentAccess !== true) gap(text.noContentAccess);
    const timeline = record(content.timeline);
    for (const item of list(timeline.records)) {
      const reply = item.detail === undefined ? undefined : record(item.detail).text;
      if (typeof reply !== "string") continue;
      if (reply.length >= timelineTextLimit)
        gap(text.truncatedTimeline(String(item.id), timelineTextLimit));
      if (item.kind === "assistant" && reply)
        finalReply = { attemptId, text: reply, stopReason: record(item.detail).stopReason };
    }
    const events = await pages(read, operations.events, path, { attemptId }, gap);
    const missing = missingEventCount(events);
    if (missing > 0) gap(text.missingInternalEvents(missing));
    attempts.push({ ...attempt, timeline, events });
  }
  if (!attempts.length) gaps.push(text.noAttempts);
  if (!finalReply) gaps.push(text.noFinalReply);
  else if (finalReply.stopReason !== undefined && finalReply.stopReason !== "stop")
    gaps.push(text.unfinishedReply(String(finalReply.stopReason)));
  return { run, input: run.userInput ?? null, finalReply, attempts };
}

async function collectCase(
  read: Read,
  client: HooxAdminClient,
  path: { suiteId: string; batchId: string; caseId: string },
  gaps: string[],
) {
  const text = messages().trace;
  const detail = await read("getEvaluationBatchCase", path);
  if (detail.contentAccess !== true) gaps.push(text.caseNoContentAccess);
  if (detail.run === undefined) {
    gaps.push(text.caseNoRun);
    return { case: detail, attempts: [], runTrace: null };
  }
  const run = record(detail.run);
  const assertions =
    detail.contentAccess === true && detail.content !== undefined
      ? record(detail.content).assertions
      : undefined;
  const argumentImpact =
    Array.isArray(assertions) &&
    !list(assertions).some((assertion) => assertion.kind === "tool_called_args")
      ? text.caseNeedsNoArguments
      : text.caseArgumentImpact;
  const attempts = [];
  for (const attempt of list(run.attempts)) {
    const attemptId = String(attempt.attemptId);
    const events = await pages(
      read,
      "getEvaluationCaseTrajectory",
      path,
      { attemptId, limit: 100 },
      (reason) => gaps.push(text.attempt(attemptId, reason)),
      argumentImpact,
    );
    attempts.push({ ...attempt, events });
  }
  if (!attempts.length) gaps.push(text.caseNoAttempts);
  // 运行接口另有按空间的正文授权；取不到时保留评测视图并写明缺口。
  let runTrace = null;
  const runGaps: string[] = [];
  try {
    runTrace = await collectRun(
      reader(client),
      "run",
      { tenantId: String(run.tenantId), runId: String(run.runId) },
      runGaps,
    );
    gaps.push(...runGaps);
  } catch (error) {
    const status = (error as { status?: number }).status;
    if (status !== 403 && status !== 404) throw error;
    gaps.push(text.caseNoRunTrace);
  }
  return { case: detail, attempts, runTrace };
}

export async function collectTrace(
  client: HooxAdminClient,
  source: TraceSource,
  path: Record<string, string>,
) {
  const gaps: string[] = [];
  const read = reader(client);
  const body =
    source === "case"
      ? await collectCase(read, client, path as Parameters<typeof collectCase>[2], gaps)
      : await collectRun(read, source, path as Parameters<typeof collectRun>[2], gaps);
  return {
    notice: messages().trace.notice,
    source,
    complete: gaps.length === 0,
    gaps,
    ...body,
  };
}
