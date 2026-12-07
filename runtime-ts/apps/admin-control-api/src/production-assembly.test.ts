import { ProviderProbeError } from "@hoox/admin-control";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdminControlApiProcessConfiguration } from "./process-entry.js";
import { createProviderProbes } from "./production-assembly.js";

const configuration: AdminControlApiProcessConfiguration = Object.freeze({
  runtimeEnvironment: "test",
  externalToolsAllowPrivateAddresses: false,
  databaseUrl: "postgresql://control:secret@localhost/control",
  skillPublisherDatabaseUrl: "postgresql://publisher:secret@localhost/control",
  databaseSchema: "agent_runtime",
  betterAuthSecret: "test-better-auth-secret-at-least-thirty-two-bytes",
  listenHost: "127.0.0.1",
  listenPort: 3_003,
  shutdownTimeoutMilliseconds: 5_000,
  objectStorage: Object.freeze({
    endpoint: "http://127.0.0.1:19000",
    bucket: "runtime-skill-publications",
    region: "us-east-1",
    accessKeyId: "publisher",
    secretAccessKey: "publisher-secret",
    forcePathStyle: true,
  }),
  trajectoryObjectStorage: Object.freeze({
    endpoint: "http://127.0.0.1:19000",
    bucket: "runtime-trajectories",
    region: "us-east-1",
    accessKeyId: "trajectory",
    secretAccessKey: "trajectory-secret",
    forcePathStyle: true,
  }),
  providerSecrets: Object.freeze({
    modelApiKey: "model-secret",
    modelCredentialEncryptionKey: "model-credential-encryption-key-at-least-32-bytes",
    memoryApiKey: "memory-secret",
  }),
  runtimeDeploymentSettings: Object.freeze({
    compactionEnabledConfigured: true,
    compactionPathConfigured: true,
    historyTimeZoneConfigured: true,
    memoryScopeKeyConfigured: true,
  }),
  developmentAuth: Object.freeze({ userId: "user_admin", token: "development-token" }),
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Provider 连接探针", () => {
  it("直接请求配置的自定义 Provider 地址，并拒绝跟随重定向", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ choices: [{ message: { role: "assistant", content: "OK" } }] }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetcher);
    const probes = createProviderProbes(configuration);
    const apiKey = configuration.providerSecrets.modelApiKey;

    await probes.probeModel(
      {
        providerKey: "custom-newapi",
        displayName: "自建 New API",
        protocol: "openai-completions",
        baseUrl: "https://newapi.example.net/openai/v1/",
        credentialConfigured: true,
        defaultModelId: "model-a",
        models: [
          {
            id: "model-a",
            name: "Model A",
            enabled: true,
            reasoning: false,
            input: ["text"],
            contextWindow: 128_000,
            maxTokens: 8_192,
          },
        ],
      },
      apiKey,
    );
    await probes.probeMemory({
      providerKey: "memory",
      displayName: "长期记忆",
      providerKind: "mem0",
      baseUrl: "https://memory.example.com/",
      apiSecretRef: "deployment:memory-api",
      scopeSecretRef: "deployment:memory-scope",
      requestTimeoutMs: 5_000,
      enabled: true,
    });

    expect(fetcher).toHaveBeenNthCalledWith(
      1,
      new URL("https://newapi.example.net/openai/v1/chat/completions"),
      expect.objectContaining({ method: "POST", redirect: "error" }),
    );
    expect(fetcher).toHaveBeenNthCalledWith(
      2,
      new URL("https://memory.example.com/"),
      expect.objectContaining({ method: "HEAD", redirect: "error" }),
    );
  });

  it("向默认模型发送最小文本生成请求，不依赖 Provider 的模型目录", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(
        async () =>
          new Response(
            JSON.stringify({ choices: [{ message: { role: "assistant", content: "OK" } }] }),
            { status: 200 },
          ),
      );
    vi.stubGlobal("fetch", fetcher);
    const probes = createProviderProbes(configuration);
    const apiKey = configuration.providerSecrets.modelApiKey;
    const provider = {
      providerKey: "main",
      displayName: "主模型",
      protocol: "openai-completions" as const,
      baseUrl: "https://model.example.com/v1/",
      credentialConfigured: true,
      defaultModelId: "model-a",
      models: [
        {
          id: "model-a",
          name: "Model A",
          enabled: true,
          reasoning: false,
          input: ["text" as const],
          contextWindow: 128_000,
          maxTokens: 8_192,
        },
        {
          id: "model-b",
          name: "Model B",
          enabled: false,
          reasoning: true,
          input: ["text" as const],
          contextWindow: 128_000,
          maxTokens: 8_192,
        },
      ],
    };

    await expect(
      probes.probeModel(
        {
          ...provider,
          models: provider.models.map((model) => ({ ...model, enabled: true })),
        },
        apiKey,
      ),
    ).resolves.toBeUndefined();

    expect(fetcher).toHaveBeenCalledOnce();
    const request = fetcher.mock.calls[0];
    expect(request?.[0]).toEqual(new URL("https://model.example.com/v1/chat/completions"));
    expect(JSON.parse(String(request?.[1]?.body))).toMatchObject({
      model: "model-a",
      stream: false,
      max_tokens: 32,
      messages: [{ role: "user", content: "Reply with OK." }],
    });
  });

  it("非 2xx 响应透传 HTTP 状态码与上游简短报错，并彻底脱敏 API Key", async () => {
    const secret = "sk-provider-secret-99887766";
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: { message: `Incorrect API key provided: ${secret} (Bearer ${secret})` },
          }),
          { status: 401, headers: { "content-type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response("<!DOCTYPE html><html><body>502 Bad Gateway</body></html>", {
          status: 502,
          headers: { "content-type": "text/html" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: "model not found" }), { status: 404 }),
      );
    vi.stubGlobal("fetch", fetcher);
    const probes = createProviderProbes(configuration);
    const provider = {
      providerKey: "deepseek",
      displayName: "DeepSeek",
      protocol: "openai-completions" as const,
      baseUrl: "https://api.deepseek.com/v1/",
      credentialConfigured: true,
      defaultModelId: "deepseek-v4-flash",
      models: [
        {
          id: "deepseek-v4-flash",
          name: "DeepSeek V4 Flash",
          enabled: true,
          reasoning: true,
          input: ["text" as const],
          contextWindow: 1_000_000,
          maxTokens: 384_000,
        },
      ],
    };

    const captureProbeError = async (): Promise<ProviderProbeError> => {
      try {
        await probes.probeModel(provider, secret);
      } catch (reason) {
        if (reason instanceof ProviderProbeError) return reason;
        throw reason;
      }
      throw new Error("预期 probeModel 抛出 ProviderProbeError");
    };

    const err401 = await captureProbeError();
    expect(err401.message).toContain("HTTP 401");
    expect(err401.message).toContain("API Key 无效或未授权");
    expect(err401.message).toContain("Incorrect API key provided");
    expect(err401.message).not.toContain(secret);

    const err502 = await captureProbeError();
    expect(err502.message).toBe("模型连接测试失败：HTTP 502（上游服务异常）");

    const err404 = await captureProbeError();
    expect(err404.message).toContain("HTTP 404");
    expect(err404.message).toContain("deepseek-v4-flash");
    expect(err404.message).toContain("model not found");
  });

  it("超时、重定向、网络错误与协议不匹配返回明确分类提示", async () => {
    const provider = {
      providerKey: "main",
      displayName: "主模型",
      protocol: "openai-completions" as const,
      baseUrl: "https://model.example.com/v1/",
      credentialConfigured: true,
      defaultModelId: "model-a",
      models: [
        {
          id: "model-a",
          name: "Model A",
          enabled: true,
          reasoning: false,
          input: ["text" as const],
          contextWindow: 128_000,
          maxTokens: 8_192,
        },
      ],
    };
    const timeoutError = Object.assign(new Error("timed out"), { name: "TimeoutError" });
    const redirectError = new TypeError("fetch failed", {
      cause: new Error("unexpected redirect"),
    });
    const dnsError = new TypeError("fetch failed", {
      cause: Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" }),
    });
    const fetcher = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(timeoutError)
      .mockRejectedValueOnce(redirectError)
      .mockRejectedValueOnce(dnsError)
      .mockResolvedValueOnce(new Response("not-json", { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "resp_1" }), { status: 200 }))
      .mockResolvedValueOnce(new Response(null, { status: 403 }));
    vi.stubGlobal("fetch", fetcher);
    const probes = createProviderProbes(configuration);

    await expect(probes.probeModel(provider, "model-secret")).rejects.toThrow(
      "请求超时（超过 5 秒）",
    );
    await expect(probes.probeModel(provider, "model-secret")).rejects.toThrow("重定向");
    await expect(probes.probeModel(provider, "model-secret")).rejects.toThrow(
      "无法解析域名（ENOTFOUND）",
    );
    await expect(probes.probeModel(provider, "model-secret")).rejects.toThrow("非 JSON 响应");
    await expect(probes.probeModel(provider, "model-secret")).rejects.toThrow(
      "不符合 OpenAI Chat Completions 协议",
    );
    await expect(
      probes.probeMemory({
        providerKey: "memory",
        displayName: "长期记忆",
        providerKind: "mem0",
        baseUrl: "https://memory.example.com/",
        apiSecretRef: "deployment:memory-api",
        scopeSecretRef: "deployment:memory-scope",
        requestTimeoutMs: 5_000,
        enabled: true,
      }),
    ).rejects.toThrow("记忆连接测试失败：HTTP 403");
  });

  it("probeModel 与 discoverModels 按四种协议分发并规范化 Anthropic /v1 前缀", async () => {
    const requests: Array<{ url: string; method: string; headers: Record<string, string> }> = [];
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      requests.push({
        url: String(url),
        method: init?.method ?? "GET",
        headers: (init?.headers ?? {}) as Record<string, string>,
      });
      const href = String(url);
      if (href.endsWith("/responses")) {
        return new Response(
          JSON.stringify({
            status: "completed",
            output: [
              {
                type: "message",
                role: "assistant",
                content: [{ type: "output_text", text: "OK" }],
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (href.endsWith("/v1/messages")) {
        return new Response(
          JSON.stringify({
            type: "message",
            role: "assistant",
            content: [{ type: "thinking", thinking: "checking" }],
          }),
          { status: 200 },
        );
      }
      if (href.includes(":generateContent")) {
        return new Response(
          JSON.stringify({
            candidates: [{ finishReason: "STOP", content: { parts: [{ text: "OK" }] } }],
          }),
          { status: 200 },
        );
      }
      if (href.includes("/v1/models?limit=1000")) {
        return new Response(
          JSON.stringify({
            data: [{ id: "claude-sonnet-4-5", display_name: "Claude Sonnet 4.5" }],
          }),
          { status: 200 },
        );
      }
      if (href.includes("/models?pageSize=1000")) {
        return new Response(
          JSON.stringify({
            models: [
              {
                name: "models/gemini-2.5-pro",
                displayName: "Gemini 2.5 Pro",
                inputTokenLimit: 1_048_576,
                outputTokenLimit: 65_536,
                supportedGenerationMethods: ["generateContent"],
              },
              {
                name: "models/text-embedding-004",
                displayName: "Embedding",
                supportedGenerationMethods: ["embedContent"],
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ data: [{ id: "gpt-5" }] }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetcher);
    const probes = createProviderProbes(configuration);
    const baseModel = {
      name: "M",
      enabled: true,
      reasoning: false,
      input: ["text" as const],
      contextWindow: 128_000,
      maxTokens: 4_096,
    };

    await probes.probeModel(
      {
        providerKey: "openai",
        displayName: "OpenAI",
        protocol: "openai-responses",
        baseUrl: "https://api.openai.com/v1",
        credentialConfigured: true,
        defaultModelId: "gpt-5",
        models: [{ ...baseModel, id: "gpt-5" }],
      },
      "openai-key",
    );
    await probes.probeModel(
      {
        providerKey: "anthropic",
        displayName: "Anthropic",
        protocol: "anthropic-messages",
        baseUrl: "https://api.anthropic.com/v1",
        credentialConfigured: true,
        defaultModelId: "claude-sonnet-4-5",
        models: [{ ...baseModel, id: "claude-sonnet-4-5", reasoning: true }],
      },
      "anthropic-key",
    );
    await probes.probeModel(
      {
        providerKey: "google",
        displayName: "Google",
        protocol: "google-generative-ai",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta",
        credentialConfigured: true,
        defaultModelId: "gemini-2.5-pro",
        models: [{ ...baseModel, id: "gemini-2.5-pro" }],
      },
      "google-key",
    );

    const discoveredAnthropic = await probes.discoverModels?.({
      protocol: "anthropic-messages",
      baseUrl: "https://api.anthropic.com/v1",
      apiKey: "anthropic-key",
      providerKey: "anthropic",
    });
    expect(discoveredAnthropic).toEqual([{ id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5" }]);

    const discoveredGemini = await probes.discoverModels?.({
      protocol: "google-generative-ai",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      apiKey: "google-key",
      providerKey: "google",
    });
    expect(discoveredGemini).toEqual([
      {
        id: "gemini-2.5-pro",
        name: "Gemini 2.5 Pro",
        contextWindow: 1_048_576,
        maxTokens: 65_536,
      },
    ]);

    expect(requests.map((item) => `${item.method} ${item.url}`)).toEqual([
      "POST https://api.openai.com/v1/responses",
      "POST https://api.anthropic.com/v1/messages",
      "POST https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent",
      "GET https://api.anthropic.com/v1/models?limit=1000",
      "GET https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000",
    ]);
  });
});
