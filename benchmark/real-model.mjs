import { once } from "node:events";
import { isIP } from "node:net";
import { sseFrames } from "./load-driver.mjs";
import { readJson, serve } from "./mock-server.mjs";
import { digest } from "./verification.mjs";

const dimensions = ["input", "output", "cacheRead", "cacheWrite"];

export function readRealModelEnvironment(env = process.env) {
  const compat = env.SMOKE_OPENAI_COMPAT_API_KEY?.trim();
  const prefix = compat ? "SMOKE_OPENAI_COMPAT" : "SMOKE_OPENAI";
  const apiKey = env[`${prefix}_API_KEY`]?.trim();
  const id = env[`${prefix}_MODEL`]?.trim();
  let base;
  try {
    base = new URL(env[`${prefix}_BASE_URL`]);
  } catch {
    // 统一报告变量名，避免打印地址中的凭据。
  }
  const host = base?.hostname.replace(/\.$/u, "");
  if (
    !apiKey ||
    !id ||
    !/^[\w./:@-]{1,255}$/u.test(id) ||
    id.includes(apiKey) ||
    !base ||
    base.protocol !== "https:" ||
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    !host.includes(".") ||
    isIP(host) ||
    /(?:^|\.)(?:hooxing\.cv|aisay\.cc|localhost|local)$/u.test(host)
  ) {
    throw new Error(
      "real 套件需要 SMOKE_OPENAI_COMPAT_{BASE_URL,API_KEY,MODEL} 或 SMOKE_OPENAI_{BASE_URL,API_KEY,MODEL}，地址须为独立 HTTPS 模型端点",
    );
  }
  let pricing = null;
  if (env.BENCHMARK_MODEL_PRICING) {
    try {
      const source = JSON.parse(env.BENCHMARK_MODEL_PRICING);
      if (!/^[A-Z]{3}$/u.test(source.currency)) throw new Error();
      pricing = { currency: source.currency };
      for (const key of dimensions) {
        const value = source[key];
        if (value !== undefined && (!Number.isFinite(value) || value < 0)) throw new Error();
        pricing[key] = value ?? null;
      }
    } catch {
      throw new Error("BENCHMARK_MODEL_PRICING 需要货币代码和非负的每百万 Token 单价");
    }
  }
  return {
    id,
    apiKey,
    url: `${base.href.replace(/\/+$/u, "")}/chat/completions`,
    provider: compat ? "openai-compatible" : "openai",
    pricing,
  };
}

function tokenCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function normalizeUsage(usage) {
  if (!usage) return null;
  const totalInput = tokenCount(usage.prompt_tokens);
  const output = tokenCount(usage.completion_tokens);
  const cacheRead = tokenCount(
    usage.prompt_tokens_details?.cached_tokens ?? usage.prompt_cache_hit_tokens,
  );
  const cacheWrite = tokenCount(usage.prompt_tokens_details?.cache_write_tokens ?? 0);
  if (
    totalInput === null ||
    output === null ||
    cacheWrite === null ||
    (cacheRead ?? 0) + cacheWrite > totalInput
  )
    return null;
  return {
    totalInput,
    output,
    cacheRead,
    cacheWrite,
    input: cacheRead === null ? null : totalInput - cacheRead - cacheWrite,
  };
}

export function summarizeUsage(calls, pricing) {
  const totals = Object.fromEntries(
    ["totalInput", ...dimensions].map((key) => [
      key,
      calls.length && calls.every((call) => call.usage?.[key] != null)
        ? calls.reduce((sum, call) => sum + call.usage[key], 0)
        : null,
    ]),
  );
  const canPrice =
    pricing &&
    dimensions.every((key) => totals[key] === 0 || (totals[key] !== null && pricing[key] !== null));
  return {
    ...totals,
    calls: calls.length,
    reportedCalls: calls.filter((call) => call.usage !== null).length,
    cacheHitRate:
      totals.totalInput > 0 && totals.cacheRead !== null
        ? totals.cacheRead / totals.totalInput
        : null,
    cost: canPrice
      ? dimensions.reduce((sum, key) => sum + totals[key] * (pricing[key] ?? 0), 0) / 1_000_000
      : null,
    currency: pricing?.currency ?? null,
  };
}

const REQUEST_TIME_PREFIX =
  /^\[RUNTIME_REQUEST_TIME schema=1\]\n[^\n]+\n\[\/RUNTIME_REQUEST_TIME\]\n/u;

export function userText(message) {
  const raw = Array.isArray(message?.content)
    ? message.content
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("")
    : message?.content;
  return typeof raw === "string" ? raw.replace(REQUEST_TIME_PREFIX, "") : raw;
}

export function requestDigests({ messages, tools }) {
  return {
    capability: digest(
      JSON.stringify({
        messages: messages.filter(({ role }) => ["system", "developer"].includes(role)),
        tools,
      }),
    ),
    prefix: digest(JSON.stringify({ messages, tools })),
  };
}

export function requestHistoryExtends(previous, current, { strict = false } = {}) {
  const length = previous.messages.length;
  return (
    current.messages.length >= length + Number(strict) &&
    JSON.stringify(previous.tools) === JSON.stringify(current.tools) &&
    JSON.stringify(previous.messages) === JSON.stringify(current.messages.slice(0, length))
  );
}

export async function startRealOpenAi(config, localKey, requestUpstream = fetch) {
  const active = new Map();
  const stats = { requests: 0, rateLimited: 0, unavailable: 0, dropped: 0, uncorrelated: 0 };
  const server = await serve(async (request, response, signal) => {
    if (request.method !== "POST" || request.url !== "/v1/chat/completions") {
      response.writeHead(404).end();
      return;
    }
    if (request.headers.authorization !== `Bearer ${localKey}`) {
      response.writeHead(401).end();
      return;
    }
    const payload = await readJson(request);
    const { messages, model, stream } = payload;
    if (model !== config.id || stream !== true || !Array.isArray(messages)) {
      response.writeHead(400).end();
      return;
    }
    const firstUser = userText(messages.find(({ role }) => role === "user"));
    const caseId = /^\[hoox-benchmark\/([a-z0-9-]+)\]/u.exec(firstUser)?.[1];
    stats.requests++;
    const sample = active.get(caseId);
    if (!sample) {
      stats.uncorrelated++;
      response.writeHead(400).end();
      return;
    }
    const call = {
      ...requestDigests(payload),
      request: { messages, tools: payload.tools },
      usage: null,
      status: null,
      tools: [],
    };
    sample.push(call);
    for (const message of messages) {
      for (const tool of message.tool_calls ?? []) {
        try {
          call.tools.push({
            id: tool.id,
            name: tool.function.name,
            arguments: JSON.parse(tool.function.arguments),
          });
        } catch {
          // 无效参数不会满足工具断言。
        }
      }
    }
    try {
      const upstream = await requestUpstream(config.url, {
        method: "POST",
        redirect: "error",
        signal,
        headers: { authorization: `Bearer ${config.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          ...payload,
          stream_options: { ...payload.stream_options, include_usage: true },
        }),
      });
      call.status = upstream.status;
      if (!upstream.ok) {
        await upstream.body?.cancel();
        if (upstream.status === 429) stats.rateLimited++;
        if (upstream.status === 503) stats.unavailable++;
        response
          .writeHead(upstream.status, {
            "content-type": "application/json",
            ...(upstream.headers.has("retry-after")
              ? { "retry-after": upstream.headers.get("retry-after") }
              : {}),
          })
          .end('{"error":{"message":"Benchmark provider request failed"}}');
        return;
      }
      if (!upstream.body || !upstream.headers.get("content-type")?.includes("text/event-stream")) {
        await upstream.body?.cancel();
        response.writeHead(502).end();
        return;
      }
      response.writeHead(200, { "content-type": "text/event-stream" });
      let done = false;
      for await (const frame of sseFrames(upstream.body)) {
        if (frame.data === "[DONE]") done = true;
        else {
          const { usage } = JSON.parse(frame.data);
          if (usage) call.usage = normalizeUsage(usage);
        }
        if (!response.write(`data: ${frame.data.replaceAll("\n", "\ndata: ")}\n\n`))
          await once(response, "drain", { signal });
      }
      if (!done) stats.dropped++;
      response.end();
    } catch {
      stats.dropped++;
      if (response.headersSent) response.destroy();
      else response.writeHead(502).end();
    }
  }, stats);
  return {
    ...server,
    capture(caseId) {
      if (active.has(caseId)) throw new Error("评测用例已有在途请求");
      const calls = [];
      active.set(caseId, calls);
      return { calls, close: () => active.delete(caseId) };
    },
  };
}
