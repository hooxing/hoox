import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const targetUrl = new URL(
  "../runtime-ts/packages/protocol/src/pi-model-catalog.generated.ts",
  import.meta.url,
);

function normalizeCatalogPrice(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1_000_000) {
    return undefined;
  }
  return Number(value.toFixed(6));
}

/** 仅导出包含至少一项正值的 USD 参考单价，跳过全 0 占位与负值哨兵（如 openrouter/auto）。 */
function catalogPricing(cost) {
  if (cost === undefined || cost === null) return undefined;
  const inputPerMillion = normalizeCatalogPrice(cost.input);
  const outputPerMillion = normalizeCatalogPrice(cost.output);
  const cacheReadPerMillion = normalizeCatalogPrice(cost.cacheRead);
  if (
    (inputPerMillion === undefined || inputPerMillion === 0) &&
    (outputPerMillion === undefined || outputPerMillion === 0) &&
    (cacheReadPerMillion === undefined || cacheReadPerMillion === 0)
  ) {
    return undefined;
  }
  return {
    currency: "USD",
    ...(inputPerMillion === undefined ? {} : { inputPerMillion }),
    ...(outputPerMillion === undefined ? {} : { outputPerMillion }),
    ...(cacheReadPerMillion === undefined || cacheReadPerMillion === 0
      ? {}
      : { cacheReadPerMillion }),
  };
}

const SUPPORTED_MODEL_APIS = [
  "openai-completions",
  "openai-responses",
  "anthropic-messages",
  "google-generative-ai",
];
const SUPPORTED_MODEL_API_SET = new Set(SUPPORTED_MODEL_APIS);

function selectProviderProtocols(models) {
  const counts = new Map();
  for (const model of models) {
    counts.set(model.api, (counts.get(model.api) ?? 0) + 1);
  }
  const ordered = [...counts.keys()].sort(
    (left, right) =>
      (counts.get(right) ?? 0) - (counts.get(left) ?? 0) ||
      SUPPORTED_MODEL_APIS.indexOf(left) - SUPPORTED_MODEL_APIS.indexOf(right),
  );
  return { protocol: ordered[0], protocols: ordered };
}

function selectProviderBaseUrl(provider, models, primaryProtocol) {
  const uniqueUrls = [...new Set(models.map((model) => model.baseUrl).filter(Boolean))];
  if (uniqueUrls.length === 1) return uniqueUrls[0];
  // 混合协议厂商常将 Anthropic 设为 <base>、其余协议设为 <base>/v1；优先选用 <base>/v1，
  // 运行时对 anthropic-messages 自动剥离末尾 /v1 即可共享同一 Provider baseUrl。
  const normalizedUrlSet = new Set(uniqueUrls.map((url) => url.replace(/\/+$/u, "")));
  const sharedV1Url = uniqueUrls.find((url) => {
    const trimmed = url.replace(/\/+$/u, "");
    return trimmed.endsWith("/v1") && normalizedUrlSet.has(trimmed.slice(0, -3));
  });
  if (sharedV1Url !== undefined) return sharedV1Url;
  const primaryModelUrl = models.find((model) => model.api === primaryProtocol)?.baseUrl;
  return primaryModelUrl ?? provider.baseUrl ?? uniqueUrls[0];
}

// 锁定的 Pi 版本仍列出 DeepSeek 已退役的旧模型名。当前名称与规格以官方文档
// https://api-docs.deepseek.com/quick_start/pricing 为准，单价取高峰时段参考价；
// Pi 自带新名称后这项修正不再生效。
const DEEPSEEK_FLASH_MODEL_ID = "deepseek-flash";
const DEEPSEEK_LEGACY_FLASH_MODEL_ID = "deepseek-v4-flash";

function catalogModels(provider) {
  const models = provider.getModels();
  if (provider.id !== "deepseek" || models.some((model) => model.id === DEEPSEEK_FLASH_MODEL_ID)) {
    return models;
  }
  return models.map((model) =>
    model.id === DEEPSEEK_LEGACY_FLASH_MODEL_ID
      ? {
          ...model,
          id: DEEPSEEK_FLASH_MODEL_ID,
          name: "DeepSeek V4.1 Flash",
          input: ["text", "image"],
          contextWindow: 1_048_576,
          maxTokens: 393_216,
          cost: { input: 0.3, output: 1.2, cacheRead: 0.006, cacheWrite: 0 },
        }
      : model,
  );
}

function compatibleProviders() {
  return builtinProviders().flatMap((provider) => {
    const models = catalogModels(provider).filter((model) =>
      SUPPORTED_MODEL_API_SET.has(model.api),
    );
    if (models.length === 0) return [];
    const { protocol, protocols } = selectProviderProtocols(models);
    const baseUrl = selectProviderBaseUrl(provider, models, protocol);
    return baseUrl !== undefined ? [{ provider, models, baseUrl, protocol, protocols }] : [];
  });
}

function render() {
  const indexed = compatibleProviders();
  const providers = indexed
    .map(({ provider, models, baseUrl, protocol, protocols }) => ({
      providerId: provider.id,
      displayName: provider.name,
      protocol,
      protocols,
      baseUrl,
      modelCount: models.length,
    }))
    .sort((left, right) => left.displayName.localeCompare(right.displayName, "zh-CN"));
  const models = indexed
    .flatMap(({ provider, models: providerModels }) =>
      providerModels.map((model) => {
        const pricing = catalogPricing(model.cost);
        // 少数上游目录条目的 maxTokens 略高于 contextWindow（例如 4096 vs 4095），在此钳制以满足契约不变量。
        const maxTokens = Math.min(model.maxTokens, model.contextWindow);
        return {
          providerId: provider.id,
          providerName: provider.name,
          id: model.id,
          name: model.name,
          api: model.api,
          reasoning: model.reasoning,
          input: [...model.input],
          contextWindow: model.contextWindow,
          maxTokens,
          ...(pricing === undefined ? {} : { pricing }),
        };
      }),
    )
    .sort(
      (left, right) =>
        left.id.localeCompare(right.id, "en-US") ||
        left.providerId.localeCompare(right.providerId, "en-US"),
    );
  const header = [
    "// 此文件由 scripts/generate-admin-pi-model-catalog.mjs 从精确锁定的 Pi 版本生成。",
    "// 请勿手工修改；升级 Pi 后运行 pnpm admin:pi-catalog:generate。",
    'import type { PiModelCatalogModelDto, PiModelCatalogProviderDto } from "./admin-control.js";',
    "",
  ].join("\n");
  return `${header}export const LOCAL_PI_MODEL_CATALOG_PROVIDERS: readonly PiModelCatalogProviderDto[] = ${JSON.stringify(
    providers,
    null,
    2,
  )};\n\nexport const LOCAL_PI_MODEL_CATALOG_MODELS: readonly PiModelCatalogModelDto[] = ${JSON.stringify(
    models,
    null,
    2,
  )};\n`;
}

const expected = render();
if (process.argv.includes("--check")) {
  const actual = await readFile(targetUrl, "utf8").catch(() => "");
  if (actual !== expected) {
    throw new Error(
      "共享 Pi 模型目录已过期，请运行 pnpm admin:pi-catalog:generate 并提交生成结果。",
    );
  }
  console.log("共享 Pi 模型目录与当前锁定版本一致。");
} else {
  await writeFile(targetUrl, expected, "utf8");
  console.log(`已生成 ${fileURLToPath(targetUrl)}`);
}
