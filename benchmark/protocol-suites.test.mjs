import { readFile } from "node:fs/promises";
import { parseEnv } from "node:util";
import { expect, it } from "vitest";
import {
  normalizeUsage,
  readRealModelEnvironment,
  requestDigests,
  requestHistoryExtends,
  startRealOpenAi,
  summarizeUsage,
  userText,
} from "./real-model.mjs";
import { cases, caseInput, evaluationRunCount } from "./real-suite.mjs";
import { createRecoveryModel, recoverySteps } from "./recovery-suite.mjs";

const pricing = { currency: "USD", input: 1, output: 2, cacheRead: 0.25, cacheWrite: 3 };

it("userText 提取用户正文时剥离运行时请求时间块，不影响完整前缀字节比较", () => {
  const timedMessage = {
    role: "user",
    content: [
      {
        type: "text",
        text: [
          "[RUNTIME_REQUEST_TIME schema=1]",
          '{"date":"2026-12-26","weekday":"Saturday","timeZone":"Asia/Shanghai"}',
          "[/RUNTIME_REQUEST_TIME]",
          "[hoox-benchmark/case-1] 发布文件",
        ].join("\n"),
      },
    ],
  };
  expect(userText(timedMessage)).toBe("[hoox-benchmark/case-1] 发布文件");
  expect(userText({ role: "user", content: "普通输入" })).toBe("普通输入");
});

it("模型前缀摘要保留工具 Schema 的传输顺序", () => {
  const messages = [{ role: "system", content: "固定系统提示词" }];
  const first = requestDigests({ messages, tools: [{ name: "tool", description: "固定工具" }] });
  const second = requestDigests({ messages, tools: [{ description: "固定工具", name: "tool" }] });
  expect(first.capability).not.toBe(second.capability);
  expect(first.prefix).not.toBe(second.prefix);
});

it("同 Thread 前缀按序列化字节验证思考、工具参数和文件回执", () => {
  const first = {
    tools: [{ name: "deliver_file", description: "发布文件" }],
    messages: [{ role: "user", content: "发布文件" }],
  };
  const withTool = {
    ...first,
    messages: [
      ...first.messages,
      {
        role: "assistant",
        reasoning_content: "文件已准备",
        tool_calls: [
          {
            id: "call_file_fixture",
            function: { name: "deliver_file", arguments: '{"path":"a.txt","name":"a.txt"}' },
          },
        ],
      },
      { role: "tool", tool_call_id: "call_file_fixture", content: '{"artifact":"a.txt"}' },
    ],
  };
  const followup = {
    ...withTool,
    messages: [...withTool.messages, { role: "user", content: "发布了哪个文件？" }],
  };
  const strict = { strict: true };
  expect(requestHistoryExtends(first, withTool, strict)).toBe(true);
  expect(requestHistoryExtends(withTool, followup, strict)).toBe(true);
  expect(requestHistoryExtends(withTool, withTool)).toBe(true);
  expect(requestHistoryExtends(withTool, withTool, strict)).toBe(false);
  expect(requestHistoryExtends(withTool, first)).toBe(false);

  for (const change of [
    (request) => {
      request.messages[1].reasoning_content += "。";
    },
    (request) => {
      request.messages[1].tool_calls[0].function.arguments = '{"name":"a.txt","path":"a.txt"}';
    },
    (request) => {
      request.messages[2].content += " ";
    },
    (request) => {
      request.tools[0] = { description: "发布文件", name: "deliver_file" };
    },
  ]) {
    const altered = structuredClone(followup);
    change(altered);
    expect(requestHistoryExtends(withTool, altered, strict)).toBe(false);
  }
});

it("按调用归一化缓存读写与费用，按总输入 Token 加权命中率", () => {
  const usage = [
    normalizeUsage({
      prompt_tokens: 200,
      completion_tokens: 20,
      prompt_tokens_details: { cached_tokens: 100, cache_write_tokens: 20 },
    }),
    normalizeUsage({ prompt_tokens: 100, completion_tokens: 10, prompt_cache_hit_tokens: 0 }),
  ];
  const calls = usage.map((usage) => ({ usage }));
  expect(summarizeUsage(calls, pricing)).toMatchObject({
    totalInput: 300,
    input: 180,
    output: 30,
    cacheRead: 100,
    cacheWrite: 20,
    cacheHitRate: 1 / 3,
    cost: 325 / 1_000_000,
    reportedCalls: 2,
  });
  expect(summarizeUsage(calls, null).cost).toBeNull();
  expect(summarizeUsage([...calls, { usage: null }], pricing)).toMatchObject({
    totalInput: null,
    output: null,
    cacheHitRate: null,
    cost: null,
    reportedCalls: 2,
    calls: 3,
  });
  const missing = normalizeUsage({ prompt_tokens: 100, completion_tokens: 20 });
  expect(summarizeUsage([{ usage: missing }], pricing)).toMatchObject({
    totalInput: 100,
    input: null,
    cacheRead: null,
    cacheHitRate: null,
    cost: null,
  });
  expect(
    normalizeUsage({ prompt_tokens: 4, completion_tokens: 0, prompt_cache_hit_tokens: 5 }),
  ).toBeNull();
});

it("校验 Benchmark 环境示例并拒绝 Demo 或含凭据的 URL", async () => {
  const env = parseEnv(await readFile(new URL(".env.example", import.meta.url), "utf8"));
  expect(readRealModelEnvironment(env)).toMatchObject({
    id: env.SMOKE_OPENAI_COMPAT_MODEL,
    url: "https://provider.example.invalid/v1/chat/completions",
    pricing: { currency: "USD", cacheRead: 0.25 },
  });
  for (const addr of [
    "https://app.hooxing.cv/v1",
    "https://hoox.aisay.cc/v1",
    "https://key-placeholder@provider.example.invalid/v1",
    "http://provider.example.invalid/v1",
    "https://127.0.0.1/v1",
  ]) {
    expect(() => readRealModelEnvironment({ ...env, SMOKE_OPENAI_COMPAT_BASE_URL: addr })).toThrow(
      "地址须为独立 HTTPS 模型端点",
    );
  }
  expect(() => readRealModelEnvironment({})).toThrow("SMOKE_OPENAI_COMPAT_");
  expect(() => readRealModelEnvironment({ ...env, BENCHMARK_MODEL_PRICING: "null" })).toThrow(
    "BENCHMARK_MODEL_PRICING",
  );
});

it("仅转发已登记用例的流，保留各轮用量、请求前缀摘要和重试状态", async () => {
  let requests = 0;
  const relay = await startRealOpenAi(
    {
      id: "fixed-model",
      url: "https://provider.example.invalid/v1/chat/completions",
      apiKey: "test-key-placeholder",
    },
    "test-relay-key-placeholder",
    async (url, options) => {
      requests++;
      expect(url).toContain("provider.example.invalid");
      expect(options.redirect).toBe("error");
      expect(options.headers.authorization).toBe("Bearer test-key-placeholder");
      expect(JSON.parse(options.body).stream_options.include_usage).toBe(true);
      if (requests === 1) return new Response("不透传的供应商报错正文", { status: 429 });
      return new Response(
        'data: {"choices":[],"usage":{"prompt_tokens":20,"completion_tokens":2,"prompt_tokens_details":{"cached_tokens":10}}}\n\n' +
          "data: [DONE]\n\n",
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  );
  const item = cases[0];
  const call = (input, key = "test-relay-key-placeholder") =>
    fetch(`${relay.origin}/v1/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: "fixed-model",
        stream: true,
        tools: [],
        messages: [
          { role: "system", content: "固定系统提示词" },
          { role: "user", content: input },
        ],
      }),
    });
  try {
    const unauthorized = await call(caseInput(item), "wrong-placeholder");
    expect(unauthorized.status).toBe(401);
    await unauthorized.body.cancel();
    const denied = await call("未登记的合成样本");
    expect(denied.status).toBe(400);
    await denied.body.cancel();
    const capture = relay.capture(item.id);
    const failed = await call(caseInput(item));
    expect(failed.status).toBe(429);
    expect(await failed.text()).not.toContain("供应商报错正文");
    const passed = await call(caseInput(item));
    expect(await passed.text()).toContain("[DONE]");
    expect(capture.calls.map(({ status }) => status)).toEqual([429, 200]);
    expect(capture.calls[0].prefix).toBe(capture.calls[1].prefix);
    expect(capture.calls[1].usage).toMatchObject({ totalInput: 20, cacheRead: 10 });
    capture.close();
    expect(relay.stats).toMatchObject({ requests: 3, rateLimited: 1, uncorrelated: 1 });
    expect(cases).toHaveLength(12);
    expect(evaluationRunCount).toBe(28);
  } finally {
    await relay.close();
  }
});

it("恢复脚本在发布回执后暂停，并在相同前缀上注入两种状态码", async () => {
  const mock = createRecoveryModel();
  const state = mock.begin("model-backoff");
  const abort = AbortSignal.timeout(1_000);
  const messages = [{ role: "user", content: "[hoox-recovery/model-backoff/head]" }];
  const first = await mock.script(messages, abort, []);
  expect(first.tool).toBe("exec_command");
  messages.push(
    { role: "assistant", tool_calls: [{ id: "command", function: { name: first.tool } }] },
    { role: "tool", tool_call_id: "command" },
  );
  const second = await mock.script(messages, abort, []);
  expect(second.tool).toBe("deliver_file");
  messages.push(
    { role: "assistant", tool_calls: [{ id: "delivery", function: { name: second.tool } }] },
    { role: "tool", tool_call_id: "delivery" },
  );
  const checkpoint = mock.script(messages, abort, []);
  expect(state.checkpoint).toHaveLength(1);
  expect(state.injected).toHaveLength(0);
  state.released = true;
  expect(await checkpoint).toMatchObject({ fault: "429" });
  expect(await mock.script(messages, abort, [])).toMatchObject({ fault: "503" });
  expect(await mock.script(messages, abort, [])).toEqual({ text: "RECOVERY-DELIVERED" });
  expect(new Set(state.checkpoint.map(({ prefix }) => prefix)).size).toBe(1);
  expect(recoverySteps({})).toHaveLength(7);
});
