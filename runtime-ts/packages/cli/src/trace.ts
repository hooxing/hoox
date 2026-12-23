import type { HooxAdminClient } from "@hoox/sdk/admin";
import { invalidResponse, record } from "./client.js";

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

// 与迁移 0108 一致：这些平台内置工具不消费副作用许可，后台不留参数，也不计为缺口。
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

// 评测轨迹的 partial 只表示工具参数取证不全；缺口须指出具体调用。
function partialReason(events: Record<string, unknown>[]) {
  const missing = events.flatMap((event) => {
    if (event.kind !== "tool.started") return [];
    const content = event.content === undefined ? {} : record(event.content);
    const name = String(content.toolName ?? "未知工具");
    return content.arguments === undefined && !permitFreeTools.has(name)
      ? [`sequence ${event.sequence} ${name}`]
      : [];
  });
  return missing.length
    ? `后台标记轨迹证据状态为 partial：${missing.length} 次工具调用没有参数记录（${missing.join("、")}），调用事件本身仍在`
    : "后台标记轨迹证据状态为 partial：有工具调用的参数未完整留存（含受限字段、超过上限或已过期）";
}

async function pages(
  read: Read,
  operation: Operation,
  path: Record<string, string>,
  query: Record<string, string | number>,
  gap: (reason: string) => void,
) {
  const events: Record<string, unknown>[] = [];
  const statuses = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; ; page += 1) {
    if (page === maximumPages) {
      gap(`轨迹超过 ${maximumPages} 页，其余事件未读取`);
      break;
    }
    const data = await read(operation, path, { ...query, ...(cursor ? { cursor } : {}) });
    events.push(...list(data.events));
    if (typeof data.evidenceStatus === "string") statuses.add(data.evidenceStatus);
    if (data.contentAccess === false) statuses.add("redacted");
    const next = typeof data.nextCursor === "string" ? data.nextCursor : undefined;
    if (data.hasMore === true && !next) invalidResponse();
    if (!next || next === cursor) break;
    cursor = next;
  }
  for (const status of statuses)
    if (status !== "available")
      gap(status === "partial" ? partialReason(events) : `后台标记轨迹证据状态为 ${status}`);
  const truncated = events.filter((event) => event.truncated === true);
  if (truncated.length)
    gap(
      `${truncated.length} 个事件超过后台单页上限，正文被后台省略（sequence：${truncated.map((event) => event.sequence).join("、")}）`,
    );
  if (!events.length) gap("没有轨迹事件：可能尚未记录，或已超过保留期");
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
  const operations = runOperations[source];
  const detail = await read(operations.detail, path);
  const run = record(detail.run);
  if (typeof run.status === "string" && active.has(run.status))
    gaps.push(`运行尚未结束（状态 ${run.status}），结束后重新导出`);
  const attempts = [];
  let finalReply: { attemptId: string; text: string; stopReason?: unknown } | null = null;
  for (const attempt of list(run.attempts)) {
    const attemptId = String(attempt.attemptId);
    const gap = (reason: string) => gaps.push(`Attempt ${attemptId}：${reason}`);
    const content = await read(operations.content, path, { attemptId });
    if (content.contentAccess !== true) gap("当前凭据无权读取正文");
    const timeline = record(content.timeline);
    for (const item of list(timeline.records)) {
      const text = item.detail === undefined ? undefined : record(item.detail).text;
      if (typeof text !== "string") continue;
      if (text.length >= timelineTextLimit)
        gap(
          `时间线记录 ${item.id} 的文字只保留末尾 ${timelineTextLimit} 个字符，完整内容以 events 为准`,
        );
      if (item.kind === "assistant" && text)
        finalReply = { attemptId, text, stopReason: record(item.detail).stopReason };
    }
    const events = await pages(read, operations.events, path, { attemptId }, gap);
    const missing = missingEventCount(events);
    if (missing > 0) gap(`内部轨迹缺少 ${missing} 条事件（序号不连续，写入时丢失或已过期）`);
    attempts.push({ ...attempt, timeline, events });
  }
  if (!attempts.length) gaps.push("运行还没有 Attempt");
  if (!finalReply) gaps.push("没有取得最终回复");
  else if (finalReply.stopReason !== undefined && finalReply.stopReason !== "stop")
    gaps.push(`最后一段回复未正常结束（stopReason：${String(finalReply.stopReason)}）`);
  return { run, input: run.userInput ?? null, finalReply, attempts };
}

async function collectCase(
  read: Read,
  client: HooxAdminClient,
  path: { suiteId: string; batchId: string; caseId: string },
  gaps: string[],
) {
  const detail = await read("getEvaluationBatchCase", path);
  if (detail.contentAccess !== true) gaps.push("当前凭据无权读取这条用例的正文");
  if (detail.run === undefined) {
    gaps.push("这条用例还没有运行记录");
    return { case: detail, attempts: [], runTrace: null };
  }
  const run = record(detail.run);
  const attempts = [];
  for (const attempt of list(run.attempts)) {
    const attemptId = String(attempt.attemptId);
    const events = await pages(
      read,
      "getEvaluationCaseTrajectory",
      path,
      { attemptId, limit: 100 },
      (reason) => gaps.push(`Attempt ${attemptId}：${reason}`),
    );
    attempts.push({ ...attempt, events });
  }
  if (!attempts.length) gaps.push("这条用例还没有 Attempt");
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
    gaps.push("当前凭据不能读取这条运行的内部轨迹，文件只含评测视图的轨迹");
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
    notice: "本文件可能包含终端用户的真实对话内容。读取已按后台权限审计。",
    source,
    complete: gaps.length === 0,
    gaps,
    ...body,
  };
}
