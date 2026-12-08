import { WEB_MAX_RESULT_COUNT, type WebFetchProvider, type WebProvider } from "@hoox/protocol";
import type { WebPage } from "./builtin-fetch.js";
import { parsePublicUrl, resolvePublicAddress } from "./public-url.js";
import {
  projectWebFailure,
  targetHttpFailure,
  targetNetworkFailure,
  WebToolError,
} from "./web-errors.js";

const SEARCH = {
  deepseek: "https://api.deepseek.com/v1/tools/search",
  baidu: "https://qianfan.baidubce.com/v2/ai_search/web_search",
  tavily: "https://api.tavily.com/search",
};
const FETCH = {
  deepseek: "https://api.deepseek.com/v1/tools/fetch",
  tavily: "https://api.tavily.com/extract",
};
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 20_000;

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function redact(value: string, key: string) {
  return value.replaceAll(key, "[已隐藏]").replaceAll(encodeURIComponent(key), "[已隐藏]");
}

function rejected(status: number, value: Record<string, unknown>, key: string): WebToolError {
  const source = record(value.error);
  const rawCode = text(value.code) || text(source.code) || text(source.type);
  const code = /^[a-z\d_-]{1,80}$/iu.test(rawCode) ? redact(rawCode, key) : "";
  const rawMessage =
    text(source.message) ||
    text(value.message) ||
    text(record(value.detail).error) ||
    text(value.detail);
  const message = redact(rawMessage, key)
    .replace(/[\p{C}]/gu, " ")
    .slice(0, 240)
    .trim();
  return new WebToolError(
    "UPSTREAM_HTTP",
    `网页服务返回 HTTP ${status}${code ? ` (${code})` : ""}${message ? `：${message}` : ""}`,
    status,
  );
}

function invalidResponse(): never {
  throw new WebToolError("INVALID_RESPONSE", "网页服务没有返回预期的数据");
}

async function responseJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) return undefined;
  try {
    const decoder = new TextDecoder();
    let size = 0;
    let content = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) return undefined;
      content += decoder.decode(value, { stream: true });
    }
    try {
      return JSON.parse(content + decoder.decode());
    } catch {
      return undefined;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

export interface WebSearchResult {
  sourceUrl: string;
  title: string;
  snippet: string;
}

export class WebProviderClient {
  constructor(
    private readonly send: typeof fetch = globalThis.fetch,
    private readonly resolveAddress = resolvePublicAddress,
  ) {}

  async search(
    provider: WebProvider,
    key: string,
    searchQuery: string,
    count: number,
    signal?: AbortSignal,
  ): Promise<WebSearchResult[]> {
    const query = searchQuery.trim();
    if (
      !query ||
      [...query].length > 128 ||
      !Number.isInteger(count) ||
      count < 1 ||
      count > WEB_MAX_RESULT_COUNT
    )
      throw new WebToolError(
        "ARGUMENTS_INVALID",
        "搜索词不能为空且不得超过 128 字，结果数须在允许范围内",
      );
    const body =
      provider === "deepseek"
        ? { query, count }
        : provider === "baidu"
          ? {
              messages: [{ role: "user", content: query }],
              search_source: "baidu_search_v2",
              resource_type_filter: [{ type: "web", top_k: count }],
            }
          : { query, max_results: count };
    const response = await this.post(SEARCH[provider], key, body, signal);
    const items = provider === "baidu" ? response.references : response.results;
    if (!Array.isArray(items)) invalidResponse();
    const results: WebSearchResult[] = [];
    for (const item of items) {
      const entry = record(item);
      if (provider === "baidu" && entry.type !== undefined && entry.type !== "web") continue;
      try {
        results.push({
          sourceUrl: parsePublicUrl(redact(text(entry.url), key)).href,
          title: redact(text(entry.title), key).slice(0, 300),
          snippet: redact(
            text(entry.summary) || text(entry.snippet) || text(entry.content),
            key,
          ).slice(0, 1200),
        });
      } catch {
        continue;
      }
      if (results.length === count) break;
    }
    return results;
  }

  async extract(
    provider: WebFetchProvider,
    key: string,
    input: string,
    callerSignal?: AbortSignal,
  ): Promise<WebPage> {
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    const signal = callerSignal === undefined ? timeout : AbortSignal.any([timeout, callerSignal]);
    try {
      const url = parsePublicUrl(input);
      // 服务端只向供应商发送 URL；抓取目的地和重定向仍由供应商控制，Hoox 不直接跟随。
      try {
        await this.resolveAddress(url, signal);
      } catch (error) {
        if (error instanceof WebToolError || signal.aborted) throw projectWebFailure(error, signal);
        throw targetNetworkFailure(error);
      }
      const response = await this.post(
        FETCH[provider],
        key,
        provider === "deepseek" ? { url: url.href } : { urls: [url.href], format: "markdown" },
        signal,
      );
      if (provider === "deepseek") {
        if (typeof response.content !== "string" || !response.content.trim()) invalidResponse();
        return {
          sourceUrl: url.href,
          title: redact(text(response.title), key),
          markdown: redact(response.content, key),
        };
      }
      if (!Array.isArray(response.results)) invalidResponse();
      const result = record(response.results[0]);
      if (typeof result.raw_content !== "string" || !result.raw_content.trim()) {
        const failure = Array.isArray(response.failed_results)
          ? record(response.failed_results[0])
          : {};
        if (typeof failure.error === "string") {
          const status = /\b404\b|not found/iu.test(failure.error) ? 404 : undefined;
          if (status !== undefined) throw targetHttpFailure(status);
          throw rejected(200, { message: failure.error }, key);
        }
        invalidResponse();
      }
      const sourceUrl = parsePublicUrl(redact(text(result.url) || url.href, key)).href;
      return { sourceUrl, title: "", markdown: redact(result.raw_content, key) };
    } catch (error) {
      throw projectWebFailure(error, signal);
    }
  }

  private async post(url: string, key: string, body: unknown, callerSignal?: AbortSignal) {
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    const signal = callerSignal === undefined ? timeout : AbortSignal.any([timeout, callerSignal]);
    try {
      const response = await this.send(url, {
        method: "POST",
        redirect: "manual",
        headers: {
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify(body),
        signal,
      });
      const payload = record(await responseJson(response));
      if (url === FETCH.deepseek && response.status === 404)
        throw targetHttpFailure(response.status);
      const { error_code: baiduErrorCode, error_msg: baiduErrorMessage } = payload;
      if (
        url === SEARCH.baidu &&
        typeof baiduErrorCode === "number" &&
        Number.isSafeInteger(baiduErrorCode) &&
        baiduErrorCode !== 0
      )
        throw rejected(
          response.status,
          { code: String(baiduErrorCode), message: baiduErrorMessage },
          key,
        );
      if (
        !response.ok ||
        typeof payload.code === "string" ||
        Object.keys(record(payload.error)).length > 0
      )
        throw rejected(response.status, payload, key);
      return payload;
    } catch (error) {
      throw projectWebFailure(error, signal);
    }
  }
}
