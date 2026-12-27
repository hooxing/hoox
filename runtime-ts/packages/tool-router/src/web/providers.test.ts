import type { WebProvider } from "@hoox/protocol";
import { describe, expect, it, vi } from "vitest";
import { WebProviderClient } from "./providers.js";

const key = "placeholder-web-provider-key";
const query = "天气预报";
const result = { url: "https://example.com/article", title: "网页" };
const resolve = async () => ({ address: "93.184.215.14", family: 4 });

const fixtures = [
  {
    provider: "deepseek",
    url: "https://api.deepseek.com/v1/tools/search",
    body: { query, count: 2 },
    response: { results: [{ ...result, summary: "摘要", snippet: "短摘要" }] },
  },
  {
    provider: "baidu",
    url: "https://qianfan.baidubce.com/v2/ai_search/web_search",
    body: {
      messages: [{ role: "user", content: query }],
      search_source: "baidu_search_v2",
      resource_type_filter: [{ type: "web", top_k: 2 }],
    },
    response: {
      request_id: "test-request",
      references: [
        { ...result, type: "web", content: "摘要" },
        { ...result, type: "video" },
      ],
    },
  },
  {
    provider: "tavily",
    url: "https://api.tavily.com/search",
    body: { query, max_results: 2 },
    response: { results: [{ ...result, content: "摘要" }] },
  },
] as const satisfies readonly {
  provider: WebProvider;
  url: string;
  body: object;
  response: object;
}[];

describe("网页供应商协议", () => {
  it.each(fixtures)(
    "$provider Search 请求、Bearer 鉴权与摘要投影",
    async ({ provider, url, body, response }) => {
      const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json(response));
      const found = await new WebProviderClient(send, resolve).search(provider, key, query, 2);
      expect(send).toHaveBeenCalledOnce();
      const [endpoint, options] = send.mock.calls[0] ?? [];
      expect(endpoint).toBe(url);
      expect(options?.method).toBe("POST");
      expect(options?.redirect).toBe("manual");
      expect(new Headers(options?.headers).get("authorization") === `Bearer ${key}`).toBe(true);
      expect(JSON.parse(String(options?.body))).toEqual(body);
      expect(found).toEqual([{ sourceUrl: result.url, title: "网页", snippet: "摘要" }]);
    },
  );

  it("DeepSeek Fetch 和 Tavily Extract 使用各自的 Markdown 响应字段", async () => {
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ title: "标题", content: "# 内容" }))
      .mockResolvedValueOnce(
        Response.json({
          results: [{ url: result.url, raw_content: "# 内容" }],
          failed_results: [],
        }),
      );
    const client = new WebProviderClient(send, resolve);
    expect(await client.extract("deepseek", key, result.url)).toEqual({
      sourceUrl: result.url,
      title: "标题",
      markdown: "# 内容",
    });
    expect(await client.extract("tavily", key, result.url)).toEqual({
      sourceUrl: result.url,
      title: "",
      markdown: "# 内容",
    });
    expect(
      send.mock.calls.map(([url, request]) => [url, JSON.parse(String(request?.body))]),
    ).toEqual([
      ["https://api.deepseek.com/v1/tools/fetch", { url: result.url }],
      ["https://api.tavily.com/extract", { urls: [result.url], format: "markdown" }],
    ]);
  });

  it("保留目标域名解析失败和真实的 HTTP 404", async () => {
    const dnsClient = new WebProviderClient(vi.fn<typeof fetch>(), async () => {
      throw Object.assign(new Error("dns"), { code: "ENOTFOUND" });
    });
    await expect(dnsClient.extract("deepseek", key, result.url)).rejects.toMatchObject({
      code: "TARGET_NETWORK",
      message: "无法访问该网址：域名解析失败",
    });

    const deepseek404 = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ error: { message: "Not Found" } }, { status: 404 }));
    await expect(
      new WebProviderClient(deepseek404, resolve).extract("deepseek", key, result.url),
    ).rejects.toMatchObject({
      code: "TARGET_HTTP",
      message: "目标网页不存在或不可用（HTTP 404）",
      upstreamStatus: 404,
    });
  });

  it.each(["HTTP 404 Not Found", "API key not found", "request 404 failed"])(
    "Tavily 单条错误保留服务状态和脱敏原文 %s",
    async (error) => {
      const send = vi.fn<typeof fetch>().mockResolvedValue(
        Response.json(
          {
            results: [],
            failed_results: [{ url: result.url, error: `${error} ${key}` }],
          },
          { status: 202 },
        ),
      );
      await expect(
        new WebProviderClient(send, resolve).extract("tavily", key, result.url),
      ).rejects.toMatchObject({
        code: "UPSTREAM_HTTP",
        message: `网页服务返回 HTTP 202：${error} [已隐藏]`,
        upstreamStatus: 202,
      });
    },
  );

  it("HTTP 失败、百度 HTTP 200 业务错误与 Tavily 单条失败均不误报成功", async () => {
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({ error: { message: `Key ${key} is invalid` } }, { status: 401 }),
      )
      .mockResolvedValueOnce(Response.json({ code: "InvalidArgument", message: "请求不合法" }))
      .mockResolvedValueOnce(
        Response.json({
          results: [],
          failed_results: [{ url: result.url, error: "Not available" }],
        }),
      );
    const client = new WebProviderClient(send, resolve);
    await expect(client.search("deepseek", key, query, 2)).rejects.toMatchObject({
      code: "UPSTREAM_HTTP",
      upstreamStatus: 401,
      message: "网页服务返回 HTTP 401：Key [已隐藏] is invalid",
    });
    await expect(client.search("baidu", key, query, 2)).rejects.toMatchObject({
      code: "UPSTREAM_HTTP",
      upstreamStatus: 200,
      message: "网页服务返回 HTTP 200 (InvalidArgument)：请求不合法",
    });
    await expect(client.extract("tavily", key, result.url)).rejects.toMatchObject({
      code: "UPSTREAM_HTTP",
      upstreamStatus: 200,
      message: "网页服务返回 HTTP 200：Not available",
    });
  });

  it("百度千帆 HTTP 200 返回数值业务错误码时保留错误详情并脱敏", async () => {
    const payload = {
      error_code: 110,
      error_msg: `Access token ${key} invalid or no longer valid`,
    };
    const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json(payload));
    await expect(
      new WebProviderClient(send, resolve).search("baidu", key, query, 2),
    ).rejects.toMatchObject({
      code: "UPSTREAM_HTTP",
      upstreamStatus: 200,
      message: "网页服务返回 HTTP 200 (110)：Access token [已隐藏] invalid or no longer valid",
    });
  });

  it("丢弃非网页链接，限制条数并拒绝无效或超大响应", async () => {
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          results: [
            { url: "file:///etc/passwd" },
            { ...result, content: "one" },
            { ...result, content: "two" },
          ],
        }),
      )
      .mockResolvedValueOnce(Response.json({ results: "wrong" }))
      .mockResolvedValueOnce(
        Response.json({ results: [{ ...result, content: "a".repeat(2 * 1024 * 1024) }] }),
      );
    const client = new WebProviderClient(send, resolve);
    expect(await client.search("tavily", key, query, 1)).toEqual([
      { sourceUrl: result.url, title: "网页", snippet: "one" },
    ]);
    await expect(client.search("tavily", key, query, 1)).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
    });
    await expect(client.search("tavily", key, query, 1)).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
    });
  });
});
