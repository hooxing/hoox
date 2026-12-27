import { describe, expect, it, vi } from "vitest";
import { discoverProviderModels } from "./model-protocol.js";

const apiKey = "placeholder-provider-credential";
const baseUrl = "https://gateway.example.invalid/api/v1";

describe("上游模型列表", () => {
  it.each(["openai-completions", "openai-responses"] as const)(
    "%s 支持兼容列表格式、容量和分页",
    async (protocol) => {
      const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          Response.json({
            data: [
              {
                id: "model-with-capacity",
                name: "Model with Capacity",
                context_length: 65_536,
                top_provider: { max_completion_tokens: 8_192 },
              },
            ],
            has_more: true,
            last_id: "model/one+two",
          }),
        )
        .mockResolvedValueOnce(Response.json(["model-name-only"]));

      await expect(discoverProviderModels({ protocol, baseUrl, apiKey, fetcher })).resolves.toEqual(
        [
          {
            id: "model-with-capacity",
            name: "Model with Capacity",
            contextWindow: 65_536,
            maxTokens: 8_192,
          },
          { id: "model-name-only", name: "model-name-only" },
        ],
      );
      expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
        `${baseUrl}/models`,
        `${baseUrl}/models?after_id=model%2Fone%2Btwo`,
      ]);
      expect(fetcher.mock.calls[0]?.[1]).toMatchObject({
        method: "GET",
        redirect: "error",
        headers: { authorization: `Bearer ${apiKey}` },
      });
      expect(fetcher.mock.calls[1]?.[1]?.signal).toBe(fetcher.mock.calls[0]?.[1]?.signal);
    },
  );

  it("Anthropic 使用版本头和 after_id，保留接口前缀与参数", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          data: [{ id: "claude-sonnet-4-6", display_name: "Claude Sonnet 4.6" }],
          has_more: true,
          last_id: "claude-sonnet-4-6",
        }),
      )
      .mockResolvedValueOnce(Response.json({ data: [{ id: "claude-opus-4-6" }], has_more: false }));
    await expect(
      discoverProviderModels({
        protocol: "anthropic-messages",
        baseUrl: `${baseUrl}/?region=us`,
        apiKey,
        fetcher,
      }),
    ).resolves.toEqual([
      { id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" },
      { id: "claude-opus-4-6", name: "claude-opus-4-6" },
    ]);
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
      `${baseUrl}/models?region=us&limit=1000`,
      `${baseUrl}/models?region=us&limit=1000&after_id=claude-sonnet-4-6`,
    ]);
    expect(fetcher.mock.calls[0]?.[1]?.headers).toMatchObject({
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    });
  });

  it("Gemini 的第一页只有向量模型时仍继续用 pageToken 读取", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          models: [
            { name: "models/gemini-embedding-001", supportedGenerationMethods: ["embedContent"] },
          ],
          nextPageToken: "next+page/1=",
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          models: [
            {
              name: "models/gemini-2.5-pro",
              displayName: "Gemini 2.5 Pro",
              inputTokenLimit: 1_048_576,
              outputTokenLimit: 65_536,
              supportedGenerationMethods: ["generateContent"],
            },
          ],
        }),
      );
    const geminiUrl = "https://generativelanguage.googleapis.com/v1beta";
    await expect(
      discoverProviderModels({
        protocol: "google-generative-ai",
        baseUrl: geminiUrl,
        apiKey,
        fetcher,
      }),
    ).resolves.toEqual([
      { id: "gemini-2.5-pro", name: "Gemini 2.5 Pro", contextWindow: 1_048_576, maxTokens: 65_536 },
    ]);
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
      `${geminiUrl}/models?pageSize=1000`,
      `${geminiUrl}/models?pageSize=1000&pageToken=next%2Bpage%2F1%3D`,
    ]);
    expect(fetcher.mock.calls[0]?.[1]?.headers).toMatchObject({ "x-goog-api-key": apiKey });
  });

  it.each([
    [401, "HTTP 401"],
    [404, "HTTP 404"],
    [405, "HTTP 405"],
    [501, "HTTP 501"],
    [429, "HTTP 429"],
    [302, "接口返回重定向，请填写最终 HTTPS 地址"],
  ])("HTTP %i 只返回固定的错误说明", async (status, reason) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(apiKey, {
        status,
        headers: { location: "https://redirect.example.invalid/v1/models" },
      }),
    );
    await expect(
      discoverProviderModels({
        protocol: "openai-completions",
        baseUrl,
        apiKey,
        fetcher,
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof Error &&
        error.message === `获取可用模型失败：${reason}` &&
        !error.message.includes(apiKey),
    );
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("第二页超时则整次获取失败，且不返回第一页的模型", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({ data: [{ id: "model-a" }], has_more: true, last_id: "model-a" }),
      )
      .mockImplementationOnce(
        async (_url, init) =>
          new Promise<Response>((_resolve, reject) => {
            const signal = init?.signal;
            signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
          }),
      );
    await expect(
      discoverProviderModels({
        protocol: "openai-completions",
        baseUrl,
        apiKey,
        fetcher,
        timeoutMs: 50,
      }),
    ).rejects.toThrow("请求超时");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("拒绝非 JSON、超大响应及循环游标", async () => {
    const discover = (fetcher: typeof fetch) =>
      discoverProviderModels({ protocol: "openai-completions", baseUrl, apiKey, fetcher });
    await expect(discover(async () => new Response("<html>"))).rejects.toThrow("非 JSON");
    await expect(
      discover(async () => new Response(new Uint8Array(4 * 1024 * 1024 + 1))),
    ).rejects.toThrow("超过 4 MiB 限制");
    const repeat = vi.fn<typeof fetch>(async () =>
      Response.json({ data: [], has_more: true, last_id: "same" }),
    );
    await expect(discover(repeat)).rejects.toThrow("重复返回同一分页游标");
    expect(repeat).toHaveBeenCalledTimes(2);
  });

  it.each(["https://127.0.0.1/v1", "https://10.0.0.1/v1", "https://[::1]/v1"])(
    "默认生产传输拒绝内网目标 %s",
    async (privateUrl) => {
      await expect(
        discoverProviderModels({
          protocol: "openai-completions",
          baseUrl: privateUrl,
          apiKey,
        }),
      ).rejects.toThrow("仅支持可公开访问的 HTTPS 接口地址");
    },
  );
});
