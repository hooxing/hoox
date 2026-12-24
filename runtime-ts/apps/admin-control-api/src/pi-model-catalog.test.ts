import { MODEL_PROVIDER_PROTOCOLS } from "@hoox/protocol";
import { describe, expect, it } from "vitest";
import { createPiModelCatalog } from "./pi-model-catalog.js";

describe("Pi 后台模型目录快照", () => {
  const catalog = createPiModelCatalog();

  it("无需加载 Provider 运行时即可取得管理草稿初始值", () => {
    expect(catalog.listProviders()).toContainEqual({
      providerId: "deepseek",
      displayName: "DeepSeek",
      protocol: "openai-completions",
      protocols: ["openai-completions"],
      baseUrl: "https://api.deepseek.com",
      modelCount: 2,
    });
    expect(catalog.listProviders()).toContainEqual(
      expect.objectContaining({
        providerId: "anthropic",
        protocol: "anthropic-messages",
        baseUrl: "https://api.anthropic.com",
      }),
    );
    expect(catalog.listProviders()).toContainEqual(
      expect.objectContaining({
        providerId: "google",
        protocol: "google-generative-ai",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      }),
    );
    expect(catalog.listProviders()).toContainEqual(
      expect.objectContaining({
        providerId: "openai",
        protocol: "openai-responses",
        baseUrl: "https://api.openai.com/v1",
      }),
    );
    expect(catalog.findModels({ providerId: "deepseek", limit: 100 })).toEqual([
      expect.objectContaining({
        id: "deepseek-flash",
        api: "openai-completions",
        reasoning: true,
        input: ["text", "image"],
        pricing: {
          currency: "USD",
          inputPerMillion: 0.3,
          outputPerMillion: 1.2,
          cacheReadPerMillion: 0.006,
        },
      }),
      expect.objectContaining({
        id: "deepseek-v4-pro",
        api: "openai-completions",
        reasoning: true,
        pricing: {
          currency: "USD",
          inputPerMillion: 0.435,
          outputPerMillion: 0.87,
          cacheReadPerMillion: 0.003625,
        },
      }),
    ]);
  });

  it("保留目录中有效的 USD 参考单价，并过滤全 0 占位与负值哨兵", () => {
    const allModels = catalog.listProviders().flatMap((provider) =>
      catalog.findModels({
        providerId: provider.providerId,
        limit: Number.MAX_SAFE_INTEGER,
      }),
    );
    const priced = allModels.filter((model) => model.pricing !== undefined);
    expect(priced.length).toBeGreaterThan(400);
    for (const model of priced) {
      const pricing = model.pricing;
      expect(pricing?.currency).toBe("USD");
      for (const value of [
        pricing?.inputPerMillion,
        pricing?.outputPerMillion,
        pricing?.cacheReadPerMillion,
      ]) {
        if (value === undefined) continue;
        expect(Number.isFinite(value)).toBe(true);
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThanOrEqual(1_000_000);
        expect(Number(value.toFixed(6))).toBe(value);
      }
      expect(
        (pricing?.inputPerMillion ?? 0) > 0 ||
          (pricing?.outputPerMillion ?? 0) > 0 ||
          (pricing?.cacheReadPerMillion ?? 0) > 0,
      ).toBe(true);
    }
    const autoRouter = catalog
      .findModels({ providerId: "openrouter", query: "openrouter/auto", limit: 10 })
      .find((model) => model.id === "openrouter/auto");
    expect(autoRouter).toBeDefined();
    expect(autoRouter?.pricing).toBeUndefined();
  });

  it("支持跨 Provider 检索并保留空查询边界", () => {
    expect(catalog.findModels({ query: "  DEEPSEEK-FLASH  ", limit: 1 })).toEqual([
      expect.objectContaining({ providerId: "deepseek", id: "deepseek-flash" }),
    ]);
    expect(catalog.findModels({ limit: 100 })).toEqual([]);
  });

  it("快照只包含拥有 Base URL 的兼容模型，Provider 模型数与查询结果一致", () => {
    const supportedApis = new Set<string>(MODEL_PROVIDER_PROTOCOLS);
    const providers = catalog.listProviders();
    expect(providers.length).toBeGreaterThanOrEqual(32);
    for (const provider of providers) {
      expect(provider.baseUrl).not.toBe("");
      expect(supportedApis.has(provider.protocol)).toBe(true);
      expect(provider.protocols[0]).toBe(provider.protocol);
      const models = catalog.findModels({
        providerId: provider.providerId,
        limit: Number.MAX_SAFE_INTEGER,
      });
      expect(models).toHaveLength(provider.modelCount);
      expect(models.length).toBeGreaterThan(0);
      expect(models.every((model) => supportedApis.has(model.api))).toBe(true);
      expect(models.every((model) => provider.protocols.includes(model.api))).toBe(true);
    }
  });
});
