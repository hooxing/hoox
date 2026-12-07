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

function compatibleProviders() {
  return builtinProviders().flatMap((provider) => {
    // 当前运行时、数据库约束与直连探针/标题/评测调用仅支持 openai-completions；保留过滤避免导入不可用厂商。
    const models = provider.getModels().filter((model) => model.api === "openai-completions");
    const baseUrl = provider.baseUrl ?? models[0]?.baseUrl;
    return models.length > 0 && baseUrl !== undefined ? [{ provider, models, baseUrl }] : [];
  });
}

function render() {
  const indexed = compatibleProviders();
  const providers = indexed
    .map(({ provider, models, baseUrl }) => ({
      providerId: provider.id,
      displayName: provider.name,
      baseUrl,
      modelCount: models.length,
    }))
    .sort((left, right) => left.displayName.localeCompare(right.displayName, "zh-CN"));
  const models = indexed
    .flatMap(({ provider, models: providerModels }) =>
      providerModels.map((model) => {
        const pricing = catalogPricing(model.cost);
        return {
          providerId: provider.id,
          providerName: provider.name,
          id: model.id,
          name: model.name,
          api: "openai-completions",
          reasoning: model.reasoning,
          input: [...model.input],
          contextWindow: model.contextWindow,
          maxTokens: model.maxTokens,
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
