import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { invalidResponse, record } from "./client.js";
import type { ResilientAdminClient } from "./gateway.js";
import { missingGrants } from "./grants.js";
import { messages } from "./i18n/index.js";
import { list, missingEventCount, pages, reader } from "./trace.js";
import { maximumDownloadBytes, readValidationArtifact } from "./validation-artifacts.js";

// 拿不到的内容照实标明：not_recorded 是没有记录或已过期，too_large 是超过读取或下载上限。
type Missing = "not_recorded" | "too_large";
type ToolCall = {
  turn: number;
  tool: string;
  arguments: unknown;
  result: unknown;
  isError: boolean | null;
  missing?: Missing;
};
type DeliveredFile = {
  turn: number;
  name: string;
  type: string | null;
  path: string | null;
  missing?: Missing;
};
type TurnRun = { runId: string; attemptId: string };
type CasePath = { suiteId: string; batchId: string; caseId: string };
type Operation = Parameters<typeof missingGrants>[1];

/** 脚本的临时目录。正常结束和被中断都要删掉，里面是交付文件正文。 */
function temporaryDirectory() {
  const path = mkdtempSync(join(tmpdir(), "hoox-grader-"));
  const signals = ["SIGINT", "SIGTERM"] as const;
  const release = () => {
    for (const signal of signals) process.off(signal, interrupted);
    rmSync(path, { recursive: true, force: true });
  };
  const interrupted = (signal: NodeJS.Signals) => {
    release();
    // 还有别的监听者时由它决定退出；否则按原信号退出。
    if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
  };
  for (const signal of signals) process.on(signal, interrupted);
  return { path, release };
}

// 文件名来自 Agent，只能当作目录内的一个文件名使用。
function localFileName(name: string) {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: 文件名里不能带控制字符。
  const safe = name.replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/gu, "_");
  if (safe === "" || safe === "." || safe === "..") return "file";
  if (Buffer.byteLength(safe) <= 200) return safe;
  const extension = extname(safe);
  return `file${Buffer.byteLength(extension) <= 32 ? extension : ""}`;
}

/**
 * 从一个 Attempt 的内部轨迹里取全部工具调用。参数和返回是模型侧看到的原始值；
 * run_code 内部的调用只记了工具名和成败。
 */
function toolCalls(turn: number, events: Record<string, unknown>[]) {
  const calls = new Map<string, ToolCall>();
  // 有完整 Pi 事件的调用；run_code 内部调用没有。
  const full = new Set<string>();
  const oversized = events.some((item) => item.truncated === true);
  for (const item of events) {
    if (item.truncated === true) continue;
    const event = item.event === undefined ? {} : record(item.event);
    const nested = item.type === "runtime_tool_event" ? record(event.event) : undefined;
    const started = item.type === "tool_execution_start" || nested?.type === "tool.started";
    const ended = item.type === "tool_execution_end" || nested?.type === "tool.completed";
    if (!started && !ended) continue;
    const key = JSON.stringify([item.agentThreadId, nested ? nested.callId : event.toolCallId]);
    const call = calls.get(key) ?? {
      turn,
      tool: String(nested ? nested.name : event.toolName),
      arguments: null,
      result: null,
      isError: null,
    };
    calls.set(key, call);
    if (ended) call.isError = Boolean(nested ? nested.isError : event.isError);
    if (nested) continue;
    full.add(key);
    if (started) call.arguments = event.args ?? null;
    else call.result = event.result ?? null;
  }
  for (const [key, call] of calls)
    if (call.arguments === null || call.result === null)
      call.missing = oversized && full.has(key) ? "too_large" : "not_recorded";
  return [...calls.values()];
}

/**
 * 在评分材料之外补交付文件、工具调用、用量和耗时。全部来自已有的读取接口，
 * 权限和审计与单独读取一致；无权或不存在的部分写进 gaps，其余照给。
 */
export function materialReader(
  client: ResilientAdminClient,
  batch: { suiteId: string; batchId: string },
  notify: (message: string) => void,
) {
  const read = reader(client);
  const noticed = new Set<string>();
  let batchRuns: Promise<Record<string, unknown>[]> | undefined;

  async function listBatchRuns(tenantId: string) {
    const { data } = await client.request("getEvaluationBatch", {
      path: batch,
      signal: AbortSignal.timeout(30_000),
    });
    const runs: Record<string, unknown>[] = [];
    let cursor: string | undefined;
    do {
      const envelope = await client.request("listRuns", {
        body: {
          tenantId,
          origin: "evaluation",
          agentDefinitionId: data.target.definitionId,
          agentRevisionId: data.target.revisionId,
          createdFrom: data.createdAt,
          limit: 200,
          ...(cursor === undefined ? {} : { cursor }),
        },
        signal: AbortSignal.timeout(60_000),
      } as never);
      const page = record(record(envelope).data);
      runs.push(...list(page.items));
      cursor = typeof page.nextCursor === "string" ? page.nextCursor : undefined;
    } while (cursor);
    return runs;
  }

  return async function readMaterials(path: CasePath, caseName: string, count: number) {
    const text = messages().materials;
    const gaps: string[] = [];
    const denied = new Set<"tools" | "files">();

    // 403 和 404 只让这部分缺省；其他错误照常中止，避免拿残缺材料评分。
    async function attempt<T>(
      part: "tools" | "files",
      operation: Operation,
      turn: number,
      request: () => Promise<T>,
    ): Promise<T | undefined> {
      try {
        return await request();
      } catch (error) {
        const { status, code, serverMessage } = error as {
          status?: number;
          code?: string;
          serverMessage?: string;
        };
        if (status !== 403 && status !== 404) throw error;
        if (status === 404) {
          gaps.push(text.turn(turn, text.notFound[part]));
          return undefined;
        }
        denied.add(part);
        const labels = await missingGrants(client, operation);
        const reason = labels.length
          ? messages().missingGrants(labels, "")
          : `HTTP 403 ${code}${serverMessage ? ` · ${serverMessage}` : ""}`;
        const gap = `${text.denied[part]}${reason}`;
        gaps.push(gap);
        if (!noticed.has(gap)) notify(`${caseName} · ${gap}`);
        noticed.add(gap);
        return undefined;
      }
    }

    const detail = record(
      record(
        await client.request("getEvaluationBatchCase", {
          path,
          signal: AbortSignal.timeout(30_000),
        }),
      ).data,
    );
    const run = record(detail.run);
    const tenantId = String(run.tenantId);
    const finalRunId = String(run.runId);
    const attempts = list(run.attempts);

    // 有多个 Attempt 时取评分依据的那个，和 finalReply、toolCalls 一致。
    const judged =
      attempts.length === 1
        ? attempts[0]?.attemptId
        : (await read("getEvaluationCaseTrajectory", path)).attemptId;
    const turns: (TurnRun | undefined)[] = Array.from({ length: count });
    turns[count - 1] = { runId: finalRunId, attemptId: String(judged) };
    if (count > 1) {
      // 前几轮是同一对话里的更早运行，用例详情只给最后一轮。
      const runs = await attempt("tools", "listRuns", 1, () => {
        batchRuns ??= listBatchRuns(tenantId);
        return batchRuns;
      });
      const last = runs?.find((item) => item.runId === finalRunId);
      const earlier = (runs ?? [])
        .filter(
          (item) =>
            item.threadId === last?.threadId && String(item.createdAt) < String(last?.createdAt),
        )
        .sort((left, right) => String(left.createdAt).localeCompare(String(right.createdAt)));
      if (earlier.length === count - 1)
        earlier.forEach((item, index) => {
          turns[index] = {
            runId: String(item.runId),
            attemptId: String(item.latestAttemptId),
          };
        });
      else gaps.push(text.earlierTurns);
    }

    const calls: ToolCall[] = [];
    let tracedTurns = 0;
    for (const [index, item] of turns.entries()) {
      if (!item || denied.has("tools")) continue;
      const turn = index + 1;
      const events = await attempt("tools", "getRunTrajectory", turn, () =>
        pages(
          read,
          "getRunTrajectory",
          { tenantId, runId: item.runId },
          { attemptId: item.attemptId },
          (reason) => gaps.push(text.turn(turn, reason)),
        ),
      );
      if (!events?.length) continue;
      const lost = missingEventCount(events);
      if (lost > 0) gaps.push(text.turn(turn, messages().trace.missingInternalEvents(lost)));
      tracedTurns += 1;
      calls.push(...toolCalls(turn, events));
    }

    const content = detail.content === undefined ? {} : record(detail.content);
    const types = content.actualArtifacts === undefined ? undefined : list(content.actualArtifacts);
    const files: DeliveredFile[] = [];
    let listedTurns = 0;
    let directory: ReturnType<typeof temporaryDirectory> | undefined;
    try {
      for (const [index, item] of turns.entries()) {
        const turn = index + 1;
        if (!item || denied.has("files")) continue;
        // 单轮题已知没有交付时不再读取，避免为不存在的文件要求下载授权。
        if (count === 1 && types?.length === 0) {
          listedTurns += 1;
          continue;
        }
        const runPath = { tenantId, runId: item.runId };
        const listed = await attempt("files", "listRunArtifacts", turn, () =>
          read("listRunArtifacts", runPath),
        );
        if (!listed) continue;
        listedTurns += 1;
        for (const artifact of list(listed.items)) {
          const name = String(artifact.name);
          // 只有最后一轮的类型可从用例详情读到，前几轮不按扩展名猜。
          const matches = new Set(
            turn === count
              ? types?.filter((type) => type.name === name).map((type) => String(type.mediaType))
              : [],
          );
          const file = { turn, name, type: matches.size === 1 ? ([...matches][0] ?? null) : null };
          if (Number(artifact.sizeBytes) > maximumDownloadBytes) {
            files.push({ ...file, path: null, missing: "too_large" });
            gaps.push(text.turn(turn, text.fileTooLarge(name)));
            continue;
          }
          const bytes = await attempt("files", "downloadRunArtifact", turn, async () => {
            const response = await client.request("downloadRunArtifact", {
              path: { ...runPath, artifactId: String(artifact.id) },
              signal: AbortSignal.timeout(60_000),
            });
            return (await readValidationArtifact(response)).bytes;
          });
          if (!bytes) continue;
          directory ??= temporaryDirectory();
          // 每个文件单独一层，同名交付互不覆盖。
          const folder = join(directory.path, String(files.length + 1));
          mkdirSync(folder, { mode: 0o700 });
          const local = join(folder, localFileName(name));
          writeFileSync(local, bytes, { flag: "wx", mode: 0o600 });
          files.push({ ...file, path: local });
        }
      }
    } catch (error) {
      directory?.release();
      throw error;
    }

    const metrics = record(detail.metrics);
    const usage = record(metrics.runUsage);
    const latency = record(metrics.latencyCoverage);
    const average = metrics.averageLatencyMs;
    if (average !== null && typeof average !== "number") return invalidResponse();
    return {
      release: () => directory?.release(),
      data: {
        // null 表示这部分没取到，空数组表示没有。
        files: denied.has("files") || listedTurns === 0 ? null : files,
        toolTrace: tracedTurns === 0 ? null : calls,
        usage: { tokens: usage.tokens, coverage: record(usage.tokenCoverage).state },
        duration: {
          totalMs: average === null ? null : Math.round(average * Number(latency.samples)),
          coverage: latency.state,
        },
        gaps,
      },
    };
  };
}
