import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { record } from "./client.js";
import type { ResilientAdminClient } from "./gateway.js";
import { missingGrants } from "./grants.js";
import { messages } from "./i18n/index.js";
import { list, missingEventCount, pages, reader } from "./trace.js";
import { readValidationArtifact } from "./validation-artifacts.js";

const maximumCaseFileBytes = 128 * 1024 * 1024;

type ToolCall = {
  turn: number;
  tool: string;
  arguments: unknown;
  result: unknown;
  isError: boolean | null;
};
type DeliveredFile = { turn: number; name: string; type: string | null; path: string | null };
type TurnRun = { runId: string; attemptId: string | undefined; retried: boolean };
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

// 参数和返回是模型侧看到的原始值，没取到为 null；run_code 内部的调用只记了工具名和成败。
function toolCalls(turn: number, events: Record<string, unknown>[]) {
  const calls = new Map<string, ToolCall>();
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
    if (started) call.arguments = event.args ?? null;
    else call.result = event.result ?? null;
  }
  return [...calls.values()];
}

// 在评分材料之外用已有读取接口补材料。任何一步读取失败都只记进 gaps，脚本照常评分。
export function materialReader(
  client: ResilientAdminClient,
  batch: { suiteId: string; batchId: string },
  notify: (message: string) => void,
) {
  const read = reader(client);
  const noticed = new Set<string>();
  let batchRuns: Promise<Record<string, unknown>[]> | undefined;

  async function listBatchRuns(tenantId: string) {
    const data = await read("getEvaluationBatch", batch);
    const target = record(data.target);
    const runs: Record<string, unknown>[] = [];
    let cursor: string | undefined;
    do {
      const envelope = await client.request("listRuns", {
        body: {
          tenantId,
          origin: "evaluation",
          agentDefinitionId: target.definitionId,
          agentRevisionId: target.revisionId,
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

    async function attempt<T>(label: string, operation: Operation, request: () => Promise<T>) {
      try {
        return await request();
      } catch (error) {
        const { status, code, message } = error as Error & { status?: number; code?: string };
        const labels = status === 403 ? await missingGrants(client, operation) : [];
        const grant = labels.length ? messages().missingGrants(labels, "") : undefined;
        gaps.push(`${label}${grant ?? (status ? `HTTP ${status} ${code}` : message)}`);
        if (grant && !noticed.has(grant)) {
          noticed.add(grant);
          notify(`${caseName} · ${label}${grant}`);
        }
        return undefined;
      }
    }

    const detail = await attempt(text.detail, "getEvaluationBatchCase", () =>
      read("getEvaluationBatchCase", path),
    );
    if (!detail)
      return {
        release: () => {},
        data: { files: null, toolTrace: null, usage: null, duration: null, gaps },
      };
    const run = record(detail.run);
    const tenantId = String(run.tenantId);
    const finalRunId = String(run.runId);
    const attempts = list(run.attempts);
    const retried = attempts.length > 1;

    // 重试过时只取被评分的那个 Attempt，和 finalReply、toolCalls 一致。
    const judged = retried
      ? await attempt(text.turn(count, text.tools), "getEvaluationCaseTrajectory", () =>
          read("getEvaluationCaseTrajectory", path),
        )
      : attempts[0];
    const turns: (TurnRun | undefined)[] = Array.from({ length: count });
    turns[count - 1] = { runId: finalRunId, attemptId: judged?.attemptId as string, retried };
    if (count > 1) {
      // 前几轮是同一对话里的更早运行，用例详情只给最后一轮。
      const runs = await attempt(text.earlierTurns, "listRuns", () => {
        batchRuns ??= listBatchRuns(tenantId).catch((error: unknown) => {
          batchRuns = undefined;
          throw error;
        });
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
            retried: Number(item.attemptCount) > 1,
          };
        });
      else if (runs) gaps.push(text.earlierTurns);
    }

    const calls: ToolCall[] = [];
    let traced = false;
    for (const [index, item] of turns.entries()) {
      if (!item?.attemptId) continue;
      const turn = index + 1;
      const found = await attempt(text.turn(turn, text.tools), "getRunTrajectory", async () => {
        const events = await pages(
          read,
          "getRunTrajectory",
          { tenantId, runId: item.runId },
          { attemptId: item.attemptId as string },
          (reason) => gaps.push(text.turn(turn, reason)),
        );
        const lost = missingEventCount(events);
        if (lost > 0) gaps.push(text.turn(turn, messages().trace.missingInternalEvents(lost)));
        return events.length ? toolCalls(turn, events) : undefined;
      });
      traced ||= found !== undefined;
      calls.push(...(found ?? []));
    }

    const content = detail.content === undefined ? {} : record(detail.content);
    const types = content.actualArtifacts === undefined ? [] : list(content.actualArtifacts);
    // 单轮题已知没有交付时不读文件接口，避免为不存在的文件要求下载授权。
    const none = count === 1 && content.actualArtifacts !== undefined && types.length === 0;
    const files: DeliveredFile[] = [];
    let listed = none;
    let totalBytes = 0;
    let directory: ReturnType<typeof temporaryDirectory> | undefined;
    for (const [index, item] of turns.entries()) {
      if (!item || none) continue;
      const turn = index + 1;
      const runPath = { tenantId, runId: item.runId };
      const artifacts = await attempt(text.turn(turn, text.files), "listRunArtifacts", async () =>
        list((await read("listRunArtifacts", runPath)).items),
      );
      if (!artifacts) continue;
      listed = true;
      if (item.retried && artifacts.length) gaps.push(text.turn(turn, text.retried));
      for (const artifact of artifacts) {
        const name = String(artifact.name);
        // 类型只能从用例详情按文件名对到最后一轮；同名数量对不上时分不清是哪一个。
        const typed = turn === count ? types.filter((type) => type.name === name) : [];
        const unique = new Set(typed.map((type) => String(type.mediaType)));
        const sure =
          unique.size === 1 &&
          typed.length === artifacts.filter((other) => other.name === name).length;
        const file = { turn, name, type: sure ? ([...unique][0] ?? null) : null };
        const size = Number(artifact.sizeBytes);
        if (totalBytes + size > maximumCaseFileBytes) {
          files.push({ ...file, path: null });
          gaps.push(text.turn(turn, text.overTotal(name)));
          continue;
        }
        const label = text.turn(turn, text.download(name));
        const local = await attempt(label, "downloadRunArtifact", async () => {
          const response = await client.request("downloadRunArtifact", {
            path: { ...runPath, artifactId: String(artifact.id) },
            signal: AbortSignal.timeout(60_000),
          });
          const { bytes } = await readValidationArtifact(response);
          directory ??= temporaryDirectory();
          const target = join(directory.path, String(files.length + 1));
          writeFileSync(target, bytes, { mode: 0o600 });
          return target;
        });
        if (local) totalBytes += size;
        files.push({ ...file, path: local ?? null });
      }
    }

    const metrics = record(detail.metrics);
    const usage = record(metrics.runUsage);
    const latency = record(metrics.latencyCoverage);
    const average = metrics.averageLatencyMs;
    return {
      release: () => directory?.release(),
      data: {
        // null 表示这部分没取到，空数组表示没有。
        files: listed ? files : null,
        toolTrace: traced ? calls : null,
        usage: { tokens: usage.tokens, coverage: record(usage.tokenCoverage).state },
        duration: {
          totalMs: average === null ? null : Math.round(Number(average) * Number(latency.samples)),
          coverage: latency.state,
        },
        gaps,
      },
    };
  };
}
