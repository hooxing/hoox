import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { Tool } from "@earendil-works/pi-ai";
import { encodeControlledToolReceipt, ToolObservationPipeline } from "@hoox/context-policy";
import {
  assertThreadActiveHistory,
  threadActiveHistoryDigest,
} from "@hoox/run-contracts/thread-history";
import { Type } from "typebox";
import { describe, expect, it } from "vitest";
import {
  createModelPiProvider,
  createProtocolThreadTitleInvoker,
  discoverProviderModels,
  matchProtocolWireTraceUrl,
  ModelProtocolProbeError,
  probeModelProvider,
} from "./model-protocol.js";
import { normalizeOfficialDeepSeekV4FlashPayload } from "./deepseek-v4-model.js";

interface RecordedRequest {
  readonly method: string;
  readonly path: string;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body: Record<string, unknown> | undefined;
}

async function withMockServer(
  handler: (
    request: RecordedRequest,
    raw: IncomingMessage,
    response: ServerResponse,
  ) => void | Promise<void>,
  run: (baseUrl: string, requests: readonly RecordedRequest[]) => Promise<void>,
): Promise<void> {
  const requests: RecordedRequest[] = [];
  const server = createServer((raw, response) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of raw) chunks.push(Buffer.from(chunk));
      const text = Buffer.concat(chunks).toString("utf8");
      const recorded: RecordedRequest = {
        method: raw.method ?? "GET",
        path: raw.url ?? "/",
        headers: raw.headers,
        body: text.length > 0 ? (JSON.parse(text) as Record<string, unknown>) : undefined,
      };
      requests.push(recorded);
      await handler(recorded, raw, response);
    })().catch((error) => {
      if (!response.headersSent) response.writeHead(500, { "content-type": "text/plain" });
      response.end(String(error));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("测试服务未监听");
    await run(`http://127.0.0.1:${address.port}`, requests);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
}

const sampleTool: Tool = {
  name: "lookup_weather",
  description: "查询城市天气",
  parameters: Type.Object({ city: Type.String() }),
};

// 1x1 透明 PNG base64 最小测试夹具。
const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const baseModel = {
  id: "custom-chat",
  name: "自定义模型",
  enabled: true,
  reasoning: false,
  input: ["text", "image"] as const,
  contextWindow: 64_000,
  maxTokens: 4_096,
};

describe("多协议 Pi Provider 与流式/工具/推理/图片回归", () => {
  it.each(["custom-chat", "deepseek-v4-flash"])(
    "openai-completions(%s) 保留请求头优先级、推理兼容与流式文本",
    async (modelId) => {
      await withMockServer(
        (_request, _raw, response) => {
          response.writeHead(200, { "content-type": "text/event-stream" });
          for (const chunk of [
            {
              choices: [
                { index: 0, delta: { role: "assistant", content: "完成" }, finish_reason: null },
              ],
            },
            { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
            { choices: [], usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 } },
          ]) {
            response.write(
              `data: ${JSON.stringify({ id: "test-completion", object: "chat.completion.chunk", created: 1, model: modelId, ...chunk })}\n\n`,
            );
          }
          response.end("data: [DONE]\n\n");
        },
        async (origin, requests) => {
          const runtime = await createModelPiProvider({
            protocol: "openai-completions",
            baseUrl: `${origin}/v1`,
            apiKey: "test-only-wire-key",
            defaultModelId: modelId,
            models: [{ ...baseModel, id: modelId, reasoning: true, input: ["text"] }],
          });
          expect(runtime.model).toMatchObject({
            provider: "runtime-model-provider",
            api: "openai-completions",
            id: modelId,
            reasoning: true,
          });
          const result = await runtime.modelRuntime.complete(
            { ...runtime.model, headers: { "x-model-boundary": "model", "x-precedence": "model" } },
            {
              systemPrompt: "稳定系统指令",
              messages: [{ role: "user", content: "开始", timestamp: 1 }],
            },
            {
              maxTokens: 512,
              maxRetries: 0,
              reasoningEffort: "high",
              headers: { "x-request-boundary": "request", "x-precedence": "request" },
              transformHeaders: (headers) => ({ ...headers, "x-final-boundary": "transformed" }),
            },
          );
          expect(result.stopReason).toBe("stop");
          expect(result.usage).toMatchObject({ input: 7, output: 3, totalTokens: 10 });
          const request = requests[0];
          expect(request?.path).toBe("/v1/chat/completions");
          expect(request?.headers.authorization).toBe("Bearer test-only-wire-key");
          expect(request?.headers).toMatchObject({
            "x-model-boundary": "model",
            "x-request-boundary": "request",
            "x-precedence": "request",
            "x-final-boundary": "transformed",
          });
          if (modelId === "deepseek-v4-flash") {
            expect(request?.body).toMatchObject({
              max_tokens: 512,
              thinking: { type: "enabled" },
              messages: [
                { role: "system", content: "稳定系统指令" },
                { role: "user", content: "开始" },
              ],
            });
            expect(request?.body).not.toHaveProperty("reasoning_effort");
          } else {
            expect(request?.body).toMatchObject({
              max_completion_tokens: 512,
              reasoning_effort: "high",
              store: false,
            });
          }
          expect(JSON.stringify(request?.body).includes("test-only-wire-key")).toBe(false);
        },
      );
    },
  );

  it("openai-completions 支持工具调用、图片输入与错误映射", async () => {
    let turn = 0;
    await withMockServer(
      (_request, _raw, response) => {
        turn += 1;
        if (turn === 1) {
          response.writeHead(200, { "content-type": "text/event-stream" });
          for (const chunk of [
            {
              choices: [
                {
                  index: 0,
                  delta: {
                    role: "assistant",
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_oai_1",
                        type: "function",
                        function: { name: "lookup_weather", arguments: '{"city":"上海"}' },
                      },
                    ],
                  },
                  finish_reason: null,
                },
              ],
            },
            { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
          ]) {
            response.write(
              `data: ${JSON.stringify({ id: "c1", model: "gpt-chat", ...chunk })}\n\n`,
            );
          }
          response.end("data: [DONE]\n\n");
          return;
        }
        response.writeHead(429, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: "rate limited" } }));
      },
      async (origin, requests) => {
        const runtime = await createModelPiProvider({
          protocol: "openai-completions",
          baseUrl: `${origin}/v1`,
          apiKey: "test-key",
          defaultModelId: "gpt-chat",
          models: [{ ...baseModel, id: "gpt-chat" }],
        });
        const first = await runtime.modelRuntime.completeSimple(
          runtime.model,
          {
            messages: [
              {
                role: "user",
                content: [
                  { type: "text", text: "看图查天气" },
                  { type: "image", data: TINY_PNG_BASE64, mimeType: "image/png" },
                ],
                timestamp: 1,
              },
            ],
            tools: [sampleTool],
          },
          { maxTokens: 256, maxRetries: 0 },
        );
        expect(first.stopReason).toBe("toolUse");
        expect(first.content).toContainEqual(
          expect.objectContaining({
            type: "toolCall",
            id: "call_oai_1",
            name: "lookup_weather",
            arguments: { city: "上海" },
          }),
        );
        expect(JSON.stringify(requests[0]?.body)).toContain("image_url");

        const second = await runtime.modelRuntime.completeSimple(
          runtime.model,
          { messages: [{ role: "user", content: "重试", timestamp: 2 }] },
          { maxTokens: 64, maxRetries: 0 },
        );
        expect(second.stopReason).toBe("error");
        expect(second.errorMessage).toContain("rate limited");
      },
    );
  });

  it("openai-responses 支持流式文本、推理摘要、复合工具 ID（含 |）、图片与错误映射", async () => {
    let turn = 0;
    await withMockServer(
      (_request, _raw, response) => {
        turn += 1;
        if (turn === 1) {
          response.writeHead(200, { "content-type": "text/event-stream" });
          const events = [
            {
              type: "response.output_item.added",
              output_index: 0,
              item: { id: "rs_1", type: "reasoning", summary: [] },
            },
            {
              type: "response.reasoning_summary_part.added",
              output_index: 0,
              summary_index: 0,
              part: { type: "summary_text", text: "" },
            },
            {
              type: "response.reasoning_summary_text.delta",
              output_index: 0,
              summary_index: 0,
              delta: "先查北京天气",
            },
            {
              type: "response.output_item.done",
              output_index: 0,
              item: {
                id: "rs_1",
                type: "reasoning",
                summary: [{ type: "summary_text", text: "先查北京天气" }],
              },
            },
            {
              type: "response.output_item.added",
              output_index: 1,
              item: {
                id: "fc_100",
                type: "function_call",
                call_id: "call_100",
                name: "lookup_weather",
                arguments: "",
              },
            },
            {
              type: "response.function_call_arguments.delta",
              output_index: 1,
              delta: '{"city":"北京"}',
            },
            {
              type: "response.output_item.done",
              output_index: 1,
              item: {
                id: "fc_100",
                type: "function_call",
                call_id: "call_100",
                name: "lookup_weather",
                arguments: '{"city":"北京"}',
              },
            },
            {
              type: "response.completed",
              response: {
                id: "resp_1",
                status: "completed",
                usage: {
                  input_tokens: 15,
                  output_tokens: 9,
                  total_tokens: 24,
                  input_tokens_details: { cached_tokens: 0 },
                },
              },
            },
          ];
          for (const event of events) {
            response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
          }
          response.end();
          return;
        }
        if (turn === 2) {
          response.writeHead(200, { "content-type": "text/event-stream" });
          const events = [
            {
              type: "response.output_item.added",
              output_index: 0,
              item: { id: "msg_2", type: "message", role: "assistant", content: [] },
            },
            {
              type: "response.content_part.added",
              output_index: 0,
              content_index: 0,
              part: { type: "output_text", text: "" },
            },
            {
              type: "response.output_text.delta",
              output_index: 0,
              content_index: 0,
              delta: "北京晴 22°C",
            },
            {
              type: "response.output_item.done",
              output_index: 0,
              item: {
                id: "msg_2",
                type: "message",
                role: "assistant",
                content: [{ type: "output_text", text: "北京晴 22°C" }],
              },
            },
            {
              type: "response.completed",
              response: {
                id: "resp_2",
                status: "completed",
                usage: { input_tokens: 20, output_tokens: 6, total_tokens: 26 },
              },
            },
          ];
          for (const event of events) {
            response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
          }
          response.end();
          return;
        }
        response.writeHead(401, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: "invalid api key" } }));
      },
      async (origin, requests) => {
        const runtime = await createModelPiProvider({
          providerKey: "openai",
          displayName: "OpenAI",
          protocol: "openai-responses",
          baseUrl: `${origin}/v1`,
          apiKey: "test-openai-key",
          defaultModelId: "gpt-5",
          models: [{ ...baseModel, id: "gpt-5", reasoning: true }],
        });
        expect(runtime.model.provider).toBe("openai");
        expect(runtime.model.api).toBe("openai-responses");

        const first = await runtime.modelRuntime.completeSimple(
          runtime.model,
          {
            systemPrompt: "你是天气助手",
            messages: [
              {
                role: "user",
                content: [
                  { type: "text", text: "北京天气？" },
                  { type: "image", data: TINY_PNG_BASE64, mimeType: "image/png" },
                ],
                timestamp: 1,
              },
            ],
            tools: [sampleTool],
          },
          { maxTokens: 256, maxRetries: 0, reasoning: "medium" },
        );
        expect(first.stopReason).toBe("toolUse");
        const toolCall = first.content.find((item) => item.type === "toolCall");
        expect(toolCall).toMatchObject({
          id: "call_100|fc_100",
          name: "lookup_weather",
          arguments: { city: "北京" },
        });
        expect(first.content).toContainEqual(
          expect.objectContaining({ type: "thinking", thinking: "先查北京天气" }),
        );
        expect(requests[0]?.path).toBe("/v1/responses");
        expect(JSON.stringify(requests[0]?.body)).toContain("input_image");

        // 回归验证：含 `|` 的 OpenAI Responses 复合工具调用 ID 能通过受控回执管道与历史校验。
        const compoundId = toolCall?.type === "toolCall" ? toolCall.id : "";
        const pipeline = new ToolObservationPipeline(
          { persistTrace: async () => ({ outcome: "unavailable" }) },
          {
            appendToolCall: async () => ({ outcome: "created" }),
            appendToolResult: async () => ({ outcome: "created" }),
          },
          {
            readControlledReceipt: async () =>
              encodeControlledToolReceipt("lookup_weather", "succeeded"),
          },
          { maxModelObservationBytes: 4_096 },
        );
        const recorded = await pipeline.record({
          binding: {
            tenantId: "tenant_a",
            threadId: "thread_a",
            runId: "run_a",
            rootRunId: "run_a",
            workspaceId: "ws_a",
            attemptId: "attempt_a",
            agentThreadId: "agent_a",
            runClaimToken: "claim_a",
            runClaimEpoch: 1,
            workspaceLeaseRootRunId: "run_a",
            workspaceLeaseEpoch: 1,
          },
          idempotencyKey: `attempt.attempt_a.tool.${compoundId}`,
          toolCallId: compoundId,
          toolName: "lookup_weather",
        });
        expect(recorded.outcome).toBe("recorded");

        const unsignedHistory = {
          schemaVersion: 1 as const,
          projectionSchemaVersion: 1 as const,
          throughSequence: 3,
          messages: [
            { sequence: 1, role: "user" as const, text: "北京天气？", timestamp: 1 },
            {
              sequence: 2,
              role: "assistant" as const,
              content: [
                {
                  type: "toolCall" as const,
                  id: compoundId,
                  name: "lookup_weather",
                  arguments: { city: "北京" },
                },
              ],
              api: "openai-responses",
              provider: "openai",
              model: "gpt-5",
              stopReason: "toolUse" as const,
              timestamp: 2,
            },
            {
              sequence: 3,
              role: "toolResult" as const,
              toolCallId: compoundId,
              toolName: "lookup_weather",
              text: "晴 22°C",
              isError: false,
              timestamp: 3,
            },
          ],
        };
        expect(() =>
          assertThreadActiveHistory({
            ...unsignedHistory,
            digest: threadActiveHistoryDigest(unsignedHistory),
          }),
        ).not.toThrow();

        const second = await runtime.modelRuntime.completeSimple(
          runtime.model,
          {
            systemPrompt: "你是天气助手",
            messages: [
              { role: "user", content: "北京天气？", timestamp: 1 },
              first,
              {
                role: "toolResult",
                toolCallId: compoundId,
                toolName: "lookup_weather",
                content: [{ type: "text", text: "晴 22°C" }],
                isError: false,
                timestamp: 2,
              },
            ],
            tools: [sampleTool],
          },
          { maxTokens: 256, maxRetries: 0 },
        );
        expect(second.stopReason).toBe("stop");
        expect(second.content).toContainEqual(
          expect.objectContaining({ type: "text", text: "北京晴 22°C" }),
        );
        expect(JSON.stringify(requests[1]?.body)).toContain("function_call_output");

        const third = await runtime.modelRuntime.completeSimple(
          runtime.model,
          { messages: [{ role: "user", content: "失败测试", timestamp: 3 }] },
          { maxTokens: 64, maxRetries: 0 },
        );
        expect(third.stopReason).toBe("error");
        expect(third.errorMessage).toContain("invalid api key");
      },
    );
  });

  it("anthropic-messages 剥离末尾 /v1、携带 x-api-key、支持 thinking/签名/工具调用/图片与错误映射", async () => {
    let turn = 0;
    await withMockServer(
      (_request, _raw, response) => {
        turn += 1;
        if (turn === 1) {
          response.writeHead(200, { "content-type": "text/event-stream" });
          const events = [
            {
              type: "message_start",
              message: {
                id: "msg_ant_1",
                type: "message",
                role: "assistant",
                content: [],
                model: "claude-sonnet-4-5",
                usage: { input_tokens: 18, output_tokens: 1 },
              },
            },
            {
              type: "content_block_start",
              index: 0,
              content_block: { type: "thinking", thinking: "" },
            },
            {
              type: "content_block_delta",
              index: 0,
              delta: { type: "thinking_delta", thinking: "思考深圳天气" },
            },
            {
              type: "content_block_delta",
              index: 0,
              delta: { type: "signature_delta", signature: "sig_ant_xyz" },
            },
            { type: "content_block_stop", index: 0 },
            {
              type: "content_block_start",
              index: 1,
              content_block: {
                type: "tool_use",
                id: "toolu_01",
                name: "lookup_weather",
                input: {},
              },
            },
            {
              type: "content_block_delta",
              index: 1,
              delta: { type: "input_json_delta", partial_json: '{"city":"深圳"}' },
            },
            { type: "content_block_stop", index: 1 },
            {
              type: "message_delta",
              delta: { stop_reason: "tool_use" },
              usage: { output_tokens: 14 },
            },
            { type: "message_stop" },
          ];
          for (const event of events) {
            response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
          }
          response.end();
          return;
        }
        if (turn === 2) {
          response.writeHead(200, { "content-type": "text/event-stream" });
          const events = [
            {
              type: "message_start",
              message: {
                id: "msg_ant_2",
                type: "message",
                role: "assistant",
                content: [],
                model: "claude-sonnet-4-5",
                usage: { input_tokens: 30, output_tokens: 1 },
              },
            },
            {
              type: "content_block_start",
              index: 0,
              content_block: { type: "text", text: "" },
            },
            {
              type: "content_block_delta",
              index: 0,
              delta: { type: "text_delta", text: "深圳多云 26°C" },
            },
            { type: "content_block_stop", index: 0 },
            {
              type: "message_delta",
              delta: { stop_reason: "end_turn" },
              usage: { output_tokens: 7 },
            },
            { type: "message_stop" },
          ];
          for (const event of events) {
            response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
          }
          response.end();
          return;
        }
        response.writeHead(403, { "content-type": "application/json" });
        response.end(JSON.stringify({ type: "error", error: { message: "forbidden model" } }));
      },
      async (origin, requests) => {
        const runtime = await createModelPiProvider({
          providerKey: "anthropic",
          displayName: "Anthropic",
          protocol: "anthropic-messages",
          // 刻意传入末尾带 /v1 的地址，验证不会拼出 /v1/v1/messages。
          baseUrl: `${origin}/v1`,
          apiKey: "test-anthropic-key",
          defaultModelId: "claude-sonnet-4-5",
          models: [{ ...baseModel, id: "claude-sonnet-4-5", reasoning: true }],
        });
        expect(runtime.model.baseUrl).toBe(origin);

        const first = await runtime.modelRuntime.completeSimple(
          runtime.model,
          {
            systemPrompt: "你是助手",
            messages: [
              {
                role: "user",
                content: [
                  { type: "text", text: "看图查深圳" },
                  { type: "image", data: TINY_PNG_BASE64, mimeType: "image/png" },
                ],
                timestamp: 1,
              },
            ],
            tools: [sampleTool],
          },
          { maxTokens: 4_096, maxRetries: 0, reasoning: "low" },
        );
        expect(first.stopReason).toBe("toolUse");
        expect(first.content).toContainEqual(
          expect.objectContaining({
            type: "thinking",
            thinking: "思考深圳天气",
            thinkingSignature: "sig_ant_xyz",
          }),
        );
        expect(first.content).toContainEqual(
          expect.objectContaining({
            type: "toolCall",
            id: "toolu_01",
            name: "lookup_weather",
            arguments: { city: "深圳" },
          }),
        );
        expect(requests[0]?.path).toBe("/v1/messages");
        expect(requests[0]?.headers["x-api-key"]).toBe("test-anthropic-key");
        expect(JSON.stringify(requests[0]?.body)).toContain('"type":"base64"');

        const second = await runtime.modelRuntime.completeSimple(
          runtime.model,
          {
            systemPrompt: "你是助手",
            messages: [
              { role: "user", content: "深圳天气", timestamp: 1 },
              first,
              {
                role: "toolResult",
                toolCallId: "toolu_01",
                toolName: "lookup_weather",
                content: [{ type: "text", text: "多云 26°C" }],
                isError: false,
                timestamp: 2,
              },
            ],
            tools: [sampleTool],
          },
          { maxTokens: 256, maxRetries: 0 },
        );
        expect(second.stopReason).toBe("stop");
        expect(second.content).toContainEqual(
          expect.objectContaining({ type: "text", text: "深圳多云 26°C" }),
        );
        expect(JSON.stringify(requests[1]?.body)).toContain("tool_result");

        const third = await runtime.modelRuntime.completeSimple(
          runtime.model,
          { messages: [{ role: "user", content: "错误测试", timestamp: 3 }] },
          { maxTokens: 64, maxRetries: 0 },
        );
        expect(third.stopReason).toBe("error");
        expect(third.errorMessage).toContain("forbidden model");
      },
    );

    // 验证 DeepSeek payload 规范化不会污染非 openai-completions 协议。
    const anthropicPayload = { model: "deepseek-v4-flash", tool_choice: { type: "auto" } };
    expect(
      normalizeOfficialDeepSeekV4FlashPayload(
        "deepseek-v4-flash",
        anthropicPayload,
        "anthropic-messages",
      ),
    ).toBe(anthropicPayload);
  });

  it("google-generative-ai 支持 x-goog-api-key、流式思考/签名、工具调用、图片与错误映射", async () => {
    let turn = 0;
    await withMockServer(
      (_request, _raw, response) => {
        turn += 1;
        if (turn === 1) {
          response.writeHead(200, { "content-type": "text/event-stream" });
          const chunks = [
            {
              responseId: "gem_resp_1",
              candidates: [
                {
                  content: {
                    role: "model",
                    parts: [
                      {
                        thought: true,
                        text: "思考杭州天气",
                        thoughtSignature: "c2lnX2dlbWluaQ==",
                      },
                      {
                        functionCall: {
                          id: "gem_call_1",
                          name: "lookup_weather",
                          args: { city: "杭州" },
                        },
                      },
                    ],
                  },
                  finishReason: "STOP",
                },
              ],
              usageMetadata: {
                promptTokenCount: 12,
                candidatesTokenCount: 8,
                thoughtsTokenCount: 4,
              },
            },
          ];
          for (const chunk of chunks) {
            response.write(`data: ${JSON.stringify(chunk)}\n\n`);
          }
          response.end();
          return;
        }
        if (turn === 2) {
          response.writeHead(200, { "content-type": "text/event-stream" });
          response.write(
            `data: ${JSON.stringify({
              responseId: "gem_resp_2",
              candidates: [
                {
                  content: { role: "model", parts: [{ text: "杭州小雨 19°C" }] },
                  finishReason: "STOP",
                },
              ],
              usageMetadata: { promptTokenCount: 22, candidatesTokenCount: 5 },
            })}\n\n`,
          );
          response.end();
          return;
        }
        response.writeHead(500, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { code: 500, message: "gemini internal error" } }));
      },
      async (origin, requests) => {
        const runtime = await createModelPiProvider({
          providerKey: "google",
          displayName: "Google",
          protocol: "google-generative-ai",
          baseUrl: `${origin}/v1beta`,
          apiKey: "test-gemini-key",
          defaultModelId: "gemini-2.5-pro",
          models: [{ ...baseModel, id: "gemini-2.5-pro", reasoning: true }],
        });
        const first = await runtime.modelRuntime.completeSimple(
          runtime.model,
          {
            systemPrompt: "你是助手",
            messages: [
              {
                role: "user",
                content: [
                  { type: "text", text: "看图查杭州" },
                  { type: "image", data: TINY_PNG_BASE64, mimeType: "image/png" },
                ],
                timestamp: 1,
              },
            ],
            tools: [sampleTool],
          },
          { maxTokens: 512, maxRetries: 0, reasoning: "low" },
        );
        expect(first.stopReason).toBe("toolUse");
        expect(first.content).toContainEqual(
          expect.objectContaining({
            type: "thinking",
            thinking: "思考杭州天气",
            thinkingSignature: "c2lnX2dlbWluaQ==",
          }),
        );
        expect(first.content).toContainEqual(
          expect.objectContaining({
            type: "toolCall",
            name: "lookup_weather",
            arguments: { city: "杭州" },
          }),
        );
        expect(requests[0]?.path).toBe(
          "/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse",
        );
        expect(requests[0]?.headers["x-goog-api-key"]).toBe("test-gemini-key");
        expect(JSON.stringify(requests[0]?.body)).toContain("inlineData");

        const call = first.content.find((item) => item.type === "toolCall");
        const second = await runtime.modelRuntime.completeSimple(
          runtime.model,
          {
            systemPrompt: "你是助手",
            messages: [
              { role: "user", content: "杭州天气", timestamp: 1 },
              first,
              {
                role: "toolResult",
                toolCallId: call?.type === "toolCall" ? call.id : "gem_call_1",
                toolName: "lookup_weather",
                content: [{ type: "text", text: "小雨 19°C" }],
                isError: false,
                timestamp: 2,
              },
            ],
            tools: [sampleTool],
          },
          { maxTokens: 256, maxRetries: 0 },
        );
        expect(second.stopReason).toBe("stop");
        expect(second.content).toContainEqual(
          expect.objectContaining({ type: "text", text: "杭州小雨 19°C" }),
        );
        expect(JSON.stringify(requests[1]?.body)).toContain("functionResponse");

        const third = await runtime.modelRuntime.completeSimple(
          runtime.model,
          { messages: [{ role: "user", content: "错误测试", timestamp: 3 }] },
          { maxTokens: 64, maxRetries: 0 },
        );
        expect(third.stopReason).toBe("error");
        expect(third.errorMessage).toContain("gemini internal error");
      },
    );
  });

  it("混合协议 Provider 复用单个 baseUrl 同时分发四种协议并保留内置厂商请求头", async () => {
    await withMockServer(
      (request, _raw, response) => {
        response.writeHead(200, { "content-type": "text/event-stream" });
        if (request.path === "/zen/v1/chat/completions") {
          response.write(
            `data: ${JSON.stringify({ id: "1", choices: [{ index: 0, delta: { content: "oai-chat" }, finish_reason: "stop" }] })}\n\n`,
          );
          response.end("data: [DONE]\n\n");
          return;
        }
        if (request.path === "/zen/v1/responses") {
          response.write(
            `event: response.output_item.done\ndata: ${JSON.stringify({ type: "response.output_item.done", output_index: 0, item: { id: "m", type: "message", role: "assistant", content: [{ type: "output_text", text: "oai-resp" }] } })}\n\n`,
          );
          response.write(
            `event: response.completed\ndata: ${JSON.stringify({ type: "response.completed", response: { id: "r", status: "completed", usage: { input_tokens: 1, output_tokens: 1 } } })}\n\n`,
          );
          response.end();
          return;
        }
        if (request.path === "/zen/v1/messages") {
          response.write(
            `event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { id: "a", role: "assistant", content: [], usage: { input_tokens: 1, output_tokens: 1 } } })}\n\n`,
          );
          response.write(
            `event: content_block_start\ndata: ${JSON.stringify({ type: "content_block_start", index: 0, content_block: { type: "text", text: "ant" } })}\n\n`,
          );
          response.write(
            `event: message_delta\ndata: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } })}\n\n`,
          );
          response.end(`event: message_stop\ndata: {"type":"message_stop"}\n\n`);
          return;
        }
        response.write(
          `data: ${JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text: "gem" }] }, finishReason: "STOP" }] })}\n\n`,
        );
        response.end();
      },
      async (origin, requests) => {
        const runtime = await createModelPiProvider({
          providerKey: "opencode",
          displayName: "OpenCode Zen",
          protocol: "openai-responses",
          baseUrl: `${origin}/zen/v1`,
          apiKey: "zen-key",
          defaultModelId: "m-resp",
          models: [
            { ...baseModel, id: "m-resp" },
            { ...baseModel, id: "m-chat", protocol: "openai-completions" },
            { ...baseModel, id: "m-ant", protocol: "anthropic-messages" },
            { ...baseModel, id: "m-gem", protocol: "google-generative-ai" },
          ],
        });
        for (const id of ["m-resp", "m-chat", "m-ant", "m-gem"]) {
          const m = runtime.modelRuntime.getModel("opencode", id);
          if (m === undefined) throw new Error(`missing model ${id}`);
          const res = await runtime.modelRuntime.completeSimple(
            m,
            { messages: [{ role: "user", content: "hi", timestamp: 1 }] },
            { maxTokens: 32, maxRetries: 0 },
          );
          expect(res.stopReason).toBe("stop");
        }
        expect(requests.map((item) => item.path)).toEqual([
          "/zen/v1/responses",
          "/zen/v1/chat/completions",
          "/zen/v1/messages",
          "/zen/v1/models/m-gem:streamGenerateContent?alt=sse",
        ]);
      },
    );

    const kimi = await createModelPiProvider({
      providerKey: "kimi-coding",
      protocol: "anthropic-messages",
      baseUrl: "https://api.kimi.com/coding",
      apiKey: "kimi-key",
      defaultModelId: "kimi-for-coding",
      models: [
        { ...baseModel, id: "kimi-for-coding" },
        { ...baseModel, id: "kimi-custom-future" },
      ],
    });
    expect(kimi.model.headers).toMatchObject({ "User-Agent": "KimiCLI/1.5" });
    expect(kimi.modelRuntime.getModel("kimi-coding", "kimi-custom-future")?.headers).toMatchObject({
      "User-Agent": "KimiCLI/1.5",
    });
  });

  it.each([
    ["https://api.z.ai/api/paas/v4", "glm-test", true],
    ["https://open.bigmodel.cn/api/paas/v4", "glm-test", true],
    ["https://glm.example.com/v1", "glm-test", false],
    ["https://api.z.ai/api/paas/v4", "other-model", false],
  ])("只为智谱官方端点的 GLM 打开参数流：%s %s", async (baseUrl, id, enabled) => {
    const runtime = await createModelPiProvider({
      protocol: "openai-completions",
      baseUrl,
      apiKey: "test-only-key",
      defaultModelId: id,
      models: [{ ...baseModel, id }],
    });
    expect(
      (runtime.model.compat as { zaiToolStream?: boolean } | undefined)?.zaiToolStream === true,
    ).toBe(enabled);
  });

  it("相同 Provider 标识的独立配置不会共享凭据，默认模型未启用时拒绝装配", async () => {
    const [first, second] = await Promise.all(
      ["first", "second"].map((label) =>
        createModelPiProvider({
          protocol: "openai-completions",
          baseUrl: `https://${label}.example.com/v1`,
          apiKey: `${label}-test-only-key`,
          defaultModelId: label,
          models: [{ ...baseModel, id: label }],
        }),
      ),
    );
    if (!first || !second) throw new Error("测试未完成模型装配");
    await first.modelRuntime.logout(first.model.provider);
    expect(await first.modelRuntime.getAuth(first.model)).toBeUndefined();
    expect((await second.modelRuntime.getAuth(second.model))?.auth.apiKey).toBe(
      "second-test-only-key",
    );
    await expect(
      createModelPiProvider({
        protocol: "anthropic-messages",
        baseUrl: "https://api.anthropic.com",
        apiKey: "test-key",
        defaultModelId: "m1",
        models: [{ ...baseModel, id: "m1", enabled: false }],
      }),
    ).rejects.toThrow("模型 Provider 默认模型无效");
  });
});

describe("统一单轮探活、模型发现、标题调用器与 wire trace 端点匹配", () => {
  it("probeModelProvider / discoverProviderModels / titleInvoker 覆盖四种协议与错误脱敏", async () => {
    const secret = "placeholder-model-probe-key";
    const encoded = Buffer.from(secret).toString("base64");
    await withMockServer(
      (request, _raw, response) => {
        if (request.path === "/err/v1/messages") {
          response.writeHead(401, { "content-type": "application/json" });
          response.end(JSON.stringify({ error: { message: `bad key ${secret} ${encoded}` } }));
          return;
        }
        if (request.path === "/big/v1/chat/completions") {
          response.writeHead(200, { "content-type": "application/json" });
          response.write("x".repeat(40_000));
          response.end("y".repeat(40_000));
          return;
        }
        if (request.path === "/v1/chat/completions") {
          response.writeHead(200, { "content-type": "application/json" });
          response.end(
            JSON.stringify({
              choices: [{ message: { content: '{"title":"采购合同审查"}' } }],
              usage: { prompt_tokens: 11, completion_tokens: 4 },
            }),
          );
          return;
        }
        if (request.path === "/v1/responses") {
          response.writeHead(200, { "content-type": "application/json" });
          response.end(
            JSON.stringify({
              status: "completed",
              output: [
                {
                  type: "message",
                  role: "assistant",
                  content: [{ type: "output_text", text: '{"title":"接口升级方案"}' }],
                },
              ],
              usage: { input_tokens: 12, output_tokens: 5 },
            }),
          );
          return;
        }
        if (request.path === "/v1/messages") {
          response.writeHead(200, { "content-type": "application/json" });
          response.end(
            JSON.stringify({
              type: "message",
              role: "assistant",
              stop_reason: "end_turn",
              content: [{ type: "text", text: '{"title":"架构评审纪要"}' }],
              usage: { input_tokens: 13, output_tokens: 6 },
            }),
          );
          return;
        }
        if (request.path === "/v1beta/models/gemini-2.5-flash:generateContent") {
          response.writeHead(200, { "content-type": "application/json" });
          response.end(
            JSON.stringify({
              candidates: [
                {
                  finishReason: "STOP",
                  content: { parts: [{ text: '{"title":"测试报告汇总"}' }] },
                },
              ],
              usageMetadata: { promptTokenCount: 14, candidatesTokenCount: 7 },
            }),
          );
          return;
        }
        if (request.path === "/v1/models") {
          response.writeHead(200, { "content-type": "application/json" });
          response.end(
            JSON.stringify({
              data: [
                {
                  id: "gpt-4.1",
                  name: "GPT-4.1",
                  context_length: 1_000_000,
                  top_provider: { max_completion_tokens: 32_768 },
                },
              ],
            }),
          );
          return;
        }
        if (request.path === "/v1/models?limit=1000") {
          response.writeHead(200, { "content-type": "application/json" });
          response.end(
            JSON.stringify({
              data: [{ id: "claude-sonnet-4-5", display_name: "Claude Sonnet 4.5" }],
            }),
          );
          return;
        }
        response.writeHead(404);
        response.end();
      },
      async (origin) => {
        for (const [protocol, baseUrl, modelId, expectedTitle, expectedIn, expectedOut] of [
          ["openai-completions", `${origin}/v1`, "gpt-4.1", "采购合同审查", 11, 4],
          ["openai-responses", `${origin}/v1`, "gpt-5", "接口升级方案", 12, 5],
          ["anthropic-messages", `${origin}/v1`, "claude-sonnet-4-5", "架构评审纪要", 13, 6],
          ["google-generative-ai", `${origin}/v1beta`, "gemini-2.5-flash", "测试报告汇总", 14, 7],
        ] as const) {
          const invoker = createProtocolThreadTitleInvoker({
            protocol,
            baseUrl,
            apiKey: secret,
            modelId,
          });
          const result = await invoker({
            systemPrompt: "sys",
            userPrompt: "usr",
            maxOutputTokens: 64,
            signal: AbortSignal.timeout(5_000),
          });
          expect(result).toEqual({
            ok: true,
            text: `{"title":"${expectedTitle}"}`,
            promptTokens: expectedIn,
            completionTokens: expectedOut,
          });
        }

        // 无 Content-Length 分块超限响应在标题调用器中收敛为 INVALID_RESPONSE。
        const oversizedInvoker = createProtocolThreadTitleInvoker({
          protocol: "openai-completions",
          baseUrl: `${origin}/big/v1`,
          apiKey: secret,
          modelId: "m",
        });
        await expect(
          oversizedInvoker({
            systemPrompt: "sys",
            userPrompt: "usr",
            maxOutputTokens: 64,
            signal: AbortSignal.timeout(5_000),
          }),
        ).resolves.toEqual({ ok: false, errorCode: "INVALID_RESPONSE" });

        // probeModelProvider 脱敏隐藏密钥。
        await expect(
          probeModelProvider({
            protocol: "anthropic-messages",
            baseUrl: `${origin}/err/v1`,
            apiKey: secret,
            defaultModelId: "claude-sonnet-4-5",
            models: [{ id: "claude-sonnet-4-5", enabled: true, maxTokens: 4_096 }],
          }),
        ).rejects.toSatisfy((error: unknown) => {
          return (
            error instanceof ModelProtocolProbeError &&
            error.message.includes("HTTP 401") &&
            !error.message.includes(secret) &&
            !error.message.includes(encoded)
          );
        });

        await expect(
          discoverProviderModels({
            protocol: "openai-completions",
            baseUrl: `${origin}/v1`,
            apiKey: secret,
            fetcher: fetch,
          }),
        ).resolves.toEqual([
          { id: "gpt-4.1", name: "GPT-4.1", contextWindow: 1_000_000, maxTokens: 32_768 },
        ]);
        await expect(
          discoverProviderModels({
            protocol: "anthropic-messages",
            baseUrl: `${origin}/v1`,
            apiKey: secret,
            fetcher: fetch,
            providerKey: "github-copilot",
          }),
        ).resolves.toEqual([{ id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5" }]);
      },
    );
  });

  it("matchProtocolWireTraceUrl 精确匹配四种协议端点并拒绝无关路径或跨源请求", () => {
    expect(
      matchProtocolWireTraceUrl(
        new URL("https://opencode.ai/zen/v1/chat/completions"),
        "https://opencode.ai/zen/v1",
      ),
    ).toBe(true);
    expect(
      matchProtocolWireTraceUrl(
        new URL("https://opencode.ai/zen/v1/responses"),
        "https://opencode.ai/zen/v1",
      ),
    ).toBe(true);
    expect(
      matchProtocolWireTraceUrl(
        new URL("https://opencode.ai/zen/v1/messages"),
        "https://opencode.ai/zen/v1",
      ),
    ).toBe(true);
    expect(
      matchProtocolWireTraceUrl(
        new URL("https://api.anthropic.com/v1/messages"),
        "https://api.anthropic.com",
      ),
    ).toBe(true);
    expect(
      matchProtocolWireTraceUrl(
        new URL(
          "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse",
        ),
        "https://generativelanguage.googleapis.com/v1beta",
      ),
    ).toBe(true);
    expect(
      matchProtocolWireTraceUrl(
        new URL("https://opencode.ai/zen/v1/models"),
        "https://opencode.ai/zen/v1",
      ),
    ).toBe(false);
    expect(
      matchProtocolWireTraceUrl(
        new URL("https://evil.example.com/zen/v1/responses"),
        "https://opencode.ai/zen/v1",
      ),
    ).toBe(false);
  });
});
