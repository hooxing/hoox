import { setTimeout as sleep } from "node:timers/promises";
import { readJson, serve } from "./mock-server.mjs";
import { userText } from "./real-model.mjs";
import {
  artifact,
  artifactCommand,
  artifactPath,
  fixedCommand,
  inputs,
  longTurnDelayMs,
  longTurns,
} from "./scenarios.mjs";

export const modelId = "benchmark-mock";
export const mockTextChunk = "基准测试。";
const toolByInput = new Map([
  [inputs.sandbox, "exec_command"],
  [inputs.tool, "todo_write"],
]);

export function scriptedLoadReply(messages, longTurnWaitMs) {
  const userIndex = messages.findLastIndex((message) => message.role === "user");
  const input = userText(messages[userIndex]);
  if (
    input !== inputs.long &&
    input !== inputs["long-context"] &&
    input !== inputs["sandbox-artifact"]
  )
    return;
  const turn = messages.slice(userIndex + 1).filter((message) => message.role === "tool").length;
  if (input === inputs["sandbox-artifact"]) {
    if (turn === 0) return { tool: "exec_command", arguments: { cmd: artifactCommand } };
    if (turn === 1)
      return { tool: "deliver_file", arguments: { path: artifactPath, name: artifact.name } };
    return;
  }
  const turns = input === inputs["long-context"] || longTurnWaitMs !== undefined ? 2 : longTurns;
  if (turn < turns) {
    return {
      tool: "todo_write",
      arguments: {
        todos: Array.from({ length: turns }, (_, index) => ({
          id: `bench_${index}`,
          content: `基准测试步骤 ${index + 1}`,
          status: index <= turn ? "completed" : "pending",
        })),
      },
      content: mockTextChunk,
      ...(longTurnWaitMs === undefined
        ? input === inputs["long-context"]
          ? {}
          : { finishDelayMs: longTurnDelayMs }
        : { firstTokenMs: longTurnWaitMs }),
    };
  }
  if (longTurnWaitMs !== undefined) return { firstTokenMs: longTurnWaitMs };
}

export function startMockOpenAi(config) {
  const stats = {
    requests: 0,
    rateLimited: 0,
    unavailable: 0,
    dropped: 0,
    timedWrites: 0,
    maxWriteDelayMs: 0,
  };
  const recordDelay = (target) => {
    stats.timedWrites++;
    stats.maxWriteDelayMs = Math.max(stats.maxWriteDelayMs, performance.now() - target);
  };
  return serve(async (request, response, signal) => {
    if (request.method !== "POST" || request.url !== "/v1/chat/completions") {
      response.writeHead(404).end();
      return;
    }
    const { messages, stream, model, tools } = await readJson(request);
    if (model !== modelId || stream !== true || !Array.isArray(messages)) {
      response.writeHead(400).end();
      return;
    }
    const call = ++stats.requests;
    const scripted =
      (await config.script?.(messages, signal, tools)) ??
      scriptedLoadReply(messages, config.longTurnWaitMs);
    const fault = scripted?.fault ?? config.faults[call - 1];
    if (fault === "429" || fault === "503") {
      stats[fault === "429" ? "rateLimited" : "unavailable"]++;
      response.writeHead(Number(fault), { "content-type": "application/json" }).end(
        JSON.stringify({
          error: {
            code: fault === "429" ? "rate_limit_exceeded" : "service_unavailable",
            message: "Benchmark injected failure",
          },
        }),
      );
      return;
    }

    const last = messages.at(-1);
    const text = userText(last);
    const toolName = scripted?.tool ?? (last?.role === "user" ? toolByInput.get(text) : undefined);
    const envelope = (delta, finishReason, usage) => ({
      id: `chatcmpl-bench-${call}`,
      object: "chat.completion.chunk",
      created: 1_764_000_000,
      model: modelId,
      choices: [{ index: 0, delta, finish_reason: finishReason }],
      ...(usage === undefined ? {} : { usage }),
    });
    const write = (delta, finishReason = null, usage) =>
      response.write(`data: ${JSON.stringify(envelope(delta, finishReason, usage))}\n\n`);
    response.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
    });
    response.flushHeaders();
    const start = performance.now();
    const waitUntil = async (offset) => {
      const target = start + offset;
      await sleep(Math.max(0, target - performance.now()), undefined, { signal });
      recordDelay(target);
    };
    const argument =
      scripted?.arguments ??
      (toolName === "exec_command"
        ? { cmd: fixedCommand }
        : { todos: [{ id: "bench", content: "基准测试", status: "completed" }] });
    const chunks = toolName
      ? [
          {
            role: "assistant",
            ...(scripted?.content ? { content: scripted.content } : {}),
            ...(scripted?.reasoning ? { reasoning_content: scripted.reasoning } : {}),
            tool_calls: [
              {
                index: 0,
                id: `call_bench_${call}`,
                type: "function",
                function: { name: toolName, arguments: JSON.stringify(argument) },
              },
            ],
          },
        ]
      : Array.from({ length: scripted?.text ? 1 : config.chunks }, (_, index) => ({
          ...(index === 0 ? { role: "assistant" } : {}),
          content: scripted?.text ?? mockTextChunk,
        }));

    const firstTokenMs = scripted?.firstTokenMs ?? config.firstTokenMs;
    for (const [index, delta] of chunks.entries()) {
      await waitUntil(firstTokenMs + index * config.chunkIntervalMs);
      write(delta);
      if (fault === "drop" && index + 1 === Math.min(config.dropAfterChunks, chunks.length)) {
        stats.dropped++;
        // 先让当前分片交给 TCP，再制造缺少结束帧的连接失败。
        await sleep(Math.max(1, config.chunkIntervalMs), undefined, { signal });
        response.destroy();
        return;
      }
    }
    await waitUntil(
      firstTokenMs + chunks.length * config.chunkIntervalMs + (scripted?.finishDelayMs ?? 0),
    );
    write({}, toolName ? "tool_calls" : "stop", {
      prompt_tokens: 16,
      completion_tokens: chunks.length,
      total_tokens: 16 + chunks.length,
    });
    response.end("data: [DONE]\n\n");
  }, stats);
}
