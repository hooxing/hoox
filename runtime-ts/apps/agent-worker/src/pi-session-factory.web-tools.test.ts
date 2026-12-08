import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  InMemoryCredentialStore,
} from "@earendil-works/pi-ai";
import { encodeControlledToolReceipt } from "@hoox/context-policy";
import type { WebToolsConfiguration } from "@hoox/protocol";
import { WebProviderClient, WebToolRuntime } from "@hoox/tool-router";
import { expect, it, vi } from "vitest";
import { PiWorkerSessionFactory } from "./pi-session-factory.js";
import { RunWorker } from "./run-worker.js";
import { fakeAgentSnapshot } from "./testing/agent-snapshot.js";
import {
  FakeCancellationPort,
  FakeClock,
  FakeExecutionPersistence,
  FakeRecoveryMetrics,
  FakeRevisionVerifier,
  FakeSandboxRegistry,
  FakeThreadContextBodies,
  fakeSeed,
} from "./testing/fakes.js";

it("Worker 同轮处理多个网页调用并完成回执，不启动沙箱且后续调用读取新配置", async () => {
  const faux = fauxProvider({ api: "faux-web", provider: "faux-web", tokensPerSecond: 100_000 });
  const credentials = new InMemoryCredentialStore();
  await credentials.modify(faux.provider.id, async () => ({
    type: "api_key",
    key: "placeholder-model-key",
  }));
  const runtime = createModels({ credentials });
  runtime.setProvider(faux.provider);
  const conf: Pick<
    WebToolsConfiguration,
    "enabled" | "searchProvider" | "fetchProvider" | "defaultResultCount"
  > = {
    enabled: true,
    searchProvider: "deepseek",
    fetchProvider: null,
    defaultResultCount: 3,
  };
  const send = vi.fn<typeof fetch>().mockImplementation(async () =>
    Response.json({
      results: [{ title: "来源", url: "https://example.com/post", snippet: "搜索摘要" }],
    }),
  );
  const builtin = vi.fn(async (url: string) => ({
    sourceUrl: url,
    title: "网页",
    markdown: "不可信正文",
  }));
  const web = new WebToolRuntime(
    {
      readConfiguration: async () => ({ ...conf }),
      resolveConnection: async () => ({ ...conf, apiKey: "placeholder-web-key" }),
    },
    new WebProviderClient(send),
    builtin,
  );
  const receipts: { callId: string; receipt: string }[] = [];
  const sessions = new PiWorkerSessionFactory(
    faux.getModel(),
    runtime,
    (_input, outputs) => {
      let pendingCallId: string | undefined;
      return {
        // 与 PostgreSQL Rollout 一样：未闭合的 tool_call 后只能写同 ID 的 tool_result。
        recordStarted: async (call) => {
          if (pendingCallId !== undefined) return "conflict";
          pendingCallId = call.toolCallId;
          return "recorded";
        },
        record: async (call) => {
          if (pendingCallId !== call.toolCallId) return { outcome: "conflict" };
          const receipt = await outputs.readControlledReceipt(call);
          if (receipt === undefined) return { outcome: "conflict" };
          receipts.push({ callId: call.toolCallId, receipt });
          pendingCallId = undefined;
          return { outcome: "recorded", observation: receipt, isTruncated: false };
        },
      };
    },
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    web,
  );
  const persistence = new FakeExecutionPersistence();
  const sandboxes = new FakeSandboxRegistry();
  const worker = new RunWorker(
    {
      persistence,
      sessions,
      revisions: new FakeRevisionVerifier(),
      sandboxes,
      orphanSandboxes: sandboxes,
      threadContextBodies: new FakeThreadContextBodies(),
      cancellation: new FakeCancellationPort(),
      clock: new FakeClock(),
      metrics: new FakeRecoveryMetrics(),
    },
    { workerId: "web-session-worker", runTimeoutMs: 60_000 },
  );
  const seed = (name: string, builtinTools: string[]) =>
    persistence.addSeed({
      ...fakeSeed(name),
      agent: fakeAgentSnapshot({
        tools: {
          mode: "configured",
          toolCallingMode: "native",
          builtinTools,
          externalTools: [],
          clientTools: [],
        },
      }),
    });
  let invalidPayload = false;
  faux.setResponses([
    (ctx) => {
      expect(ctx.tools?.map((tool) => tool.name)).toEqual(
        expect.arrayContaining(["web_search", "web_fetch"]),
      );
      return fauxAssistantMessage(
        [
          fauxToolCall("web_search", { query: "search first" }, { id: "call-search-a" }),
          fauxToolCall("web_search", { query: "search second" }, { id: "call-search-b" }),
        ],
        { stopReason: "toolUse" },
      );
    },
    (ctx) => {
      if (
        !JSON.stringify(ctx.messages.filter((message) => message.role === "toolResult")).includes(
          "搜索摘要",
        )
      )
        invalidPayload = true;
      return fauxAssistantMessage(
        [
          fauxToolCall("web_fetch", { url: "https://example.com/post" }, { id: "call-fetch-a" }),
          fauxToolCall("web_fetch", { url: "https://example.com/other" }, { id: "call-fetch-b" }),
        ],
        { stopReason: "toolUse" },
      );
    },
    (ctx) => {
      const messages = JSON.stringify(
        ctx.messages.filter((message) => message.role === "toolResult"),
      );
      if (
        !messages.includes("不可信正文") ||
        !messages.includes("https://example.com/other") ||
        messages.includes("placeholder-web-key")
      )
        invalidPayload = true;
      conf.enabled = false;
      return fauxAssistantMessage(
        fauxToolCall("web_fetch", { url: "https://example.com/post" }, { id: "call-disabled" }),
        { stopReason: "toolUse" },
      );
    },
    fauxAssistantMessage("完成"),
    (ctx) => {
      expect(ctx.tools?.map((tool) => tool.name)).not.toContain("web_search");
      expect(ctx.tools?.map((tool) => tool.name)).toContain("web_fetch");
      return fauxAssistantMessage("未选择搜索");
    },
  ]);
  expect(await worker.execute(seed("web-enabled", ["web_search", "web_fetch"]))).toEqual({
    outcome: "succeeded",
  });
  expect(invalidPayload).toBe(false);
  expect(send.mock.calls.map(([, options]) => JSON.parse(String(options?.body)))).toEqual([
    { query: "search first", count: 3 },
    { query: "search second", count: 3 },
  ]);
  expect(builtin.mock.calls.map(([url]) => url)).toEqual([
    "https://example.com/post",
    "https://example.com/other",
  ]);
  expect(receipts).toEqual([
    { callId: "call-search-a", receipt: encodeControlledToolReceipt("web_search", "succeeded") },
    { callId: "call-search-b", receipt: encodeControlledToolReceipt("web_search", "succeeded") },
    { callId: "call-fetch-a", receipt: encodeControlledToolReceipt("web_fetch", "succeeded") },
    { callId: "call-fetch-b", receipt: encodeControlledToolReceipt("web_fetch", "succeeded") },
    { callId: "call-disabled", receipt: encodeControlledToolReceipt("web_fetch", "failed") },
  ]);
  conf.enabled = true;
  expect(await worker.execute(seed("web-agent-fetch-only", ["web_fetch"]))).toEqual({
    outcome: "succeeded",
  });
  expect(sandboxes.acquireCount).toBe(0);
});
