import { type AdminTranslate, zh } from "./i18n/copy.js";
import {
  MODEL_PROVIDER_PROTOCOLS,
  type ModelProviderModelConfigurationDto,
  type ModelProviderProtocol,
  type ModelProviderRevisionDto,
  type PiModelCatalogProviderDto,
} from "@hoox/protocol";

export const DEFAULT_MANUAL_CONTEXT_WINDOW = 128_000;
export const DEFAULT_MANUAL_MAX_TOKENS = 16_000;
export const MAX_PROVIDER_MODELS = 100;
export const LARGE_CATALOG_THRESHOLD = 10;

export const CONTEXT_WINDOW_CHIPS = ["32K", "128K", "200K", "256K", "1M"] as const;
export const MAX_TOKENS_CHIPS = ["8K", "16K", "64K", "128K", "384K"] as const;

export interface ModelProtocolOption {
  readonly value: ModelProviderProtocol;
  readonly label: string;
  readonly shortLabel: string;
  readonly endpointHint: string;
  readonly baseUrlPlaceholder: string;
  readonly baseUrlHint: string;
}

export const MODEL_PROTOCOL_OPTIONS = (t: AdminTranslate = zh): readonly ModelProtocolOption[] =>
  [
    {
      value: "openai-completions",
      label: "OpenAI Chat Completions",
      shortLabel: "Chat Completions",
      endpointHint: "/chat/completions",
      baseUrlPlaceholder: "https://gateway.example.com/v1",
      baseUrlHint: t("protocolOpenAiChat"),
    },
    {
      value: "openai-responses",
      label: "OpenAI Responses",
      shortLabel: "Responses",
      endpointHint: "/responses",
      baseUrlPlaceholder: "https://api.openai.com/v1",
      baseUrlHint: t("protocolOpenAiResponses"),
    },
    {
      value: "anthropic-messages",
      label: "Anthropic Messages",
      shortLabel: "Anthropic",
      endpointHint: "/v1/messages",
      baseUrlPlaceholder: "https://api.anthropic.com",
      baseUrlHint: t("protocolAnthropic"),
    },
    {
      value: "google-generative-ai",
      label: "Google Gemini",
      shortLabel: "Gemini",
      endpointHint: "/models/{id}:streamGenerateContent",
      baseUrlPlaceholder: "https://generativelanguage.googleapis.com/v1beta",
      baseUrlHint: t("protocolGemini"),
    },
  ] as const;

const MODEL_PROTOCOL_SET: ReadonlySet<string> = new Set(MODEL_PROVIDER_PROTOCOLS);

export function isModelProviderProtocol(value: string): value is ModelProviderProtocol {
  return MODEL_PROTOCOL_SET.has(value);
}

export function modelProtocolOption(
  protocol: ModelProviderProtocol,
  t: AdminTranslate = zh,
): ModelProtocolOption {
  return (
    MODEL_PROTOCOL_OPTIONS(t).find((item) => item.value === protocol) ??
    (MODEL_PROTOCOL_OPTIONS(t)[0] as ModelProtocolOption)
  );
}

export interface PinnedModelCatalogEntry {
  readonly providerKey: string;
  readonly providerDisplayName: string;
  readonly providerRevision: number;
  readonly modelId: string;
  readonly modelName: string;
  readonly contextWindow: number;
  readonly supportsImages: boolean;
  readonly inputPricePerMillion?: number;
  readonly currency?: string;
}

/** 从已保存的模型供应商快照构造 Agent 选模型所需的展示元数据。 */
export function buildPinnedModelCatalog(
  revisions: readonly ModelProviderRevisionDto[],
): readonly PinnedModelCatalogEntry[] {
  const entries: PinnedModelCatalogEntry[] = [];
  for (const revision of revisions) {
    const config = revision.configuration;
    if (!config.credentialConfigured || isSecretLikeProviderKey(config.providerKey)) continue;
    for (const model of config.models) {
      if (!model.enabled) continue;
      entries.push({
        providerKey: config.providerKey,
        providerDisplayName: config.displayName,
        providerRevision: revision.revision,
        modelId: model.id,
        modelName: model.name,
        contextWindow: model.contextWindow,
        supportsImages: model.input.includes("image"),
        ...(model.pricing?.inputPerMillion === undefined
          ? {}
          : {
              inputPricePerMillion: model.pricing.inputPerMillion,
              currency: model.pricing.currency,
            }),
      });
    }
  }
  return entries;
}

/** 供应商标识到显示名：同一标识取最新版本的名称，疑似密钥的标识不收。 */
export function providerDisplayNames(
  revisions: readonly ModelProviderRevisionDto[],
): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  const latest = new Map<string, number>();
  for (const revision of revisions) {
    const { providerKey, displayName } = revision.configuration;
    const trimmed = displayName.trim();
    if (!providerKey || !trimmed || isSecretLikeProviderKey(providerKey)) continue;
    const previous = latest.get(providerKey);
    if (previous === undefined || revision.revision >= previous) {
      latest.set(providerKey, revision.revision);
      names.set(providerKey, trimmed);
    }
  }
  return names;
}

const TEMPLATE_PLACEHOLDER_PATTERN = /\{[A-Z0-9_]+\}/u;
const SECRET_LIKE_PROVIDER_KEY_PATTERN =
  /^(?:(?:sk|rk|pk)[._-][a-z0-9_-]{16,}|(?:gh[pousr]|xox[baprs]|hf)[_-][a-z0-9_-]{16,})$/iu;
const REDACTED_PROVIDER_KEY = "sensitive-identifier-redacted";

export type TokenParseResult =
  | { readonly ok: true; readonly value: number; readonly isDefault: boolean }
  | { readonly ok: false; readonly error: string };

export type FieldValidationResult =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly error: string };

export function isSecretLikeProviderKey(raw: string): boolean {
  const normalized = raw.trim();
  return normalized === REDACTED_PROVIDER_KEY || SECRET_LIKE_PROVIDER_KEY_PATTERN.test(normalized);
}

export function extractTemplatePlaceholder(url: string): string | undefined {
  return TEMPLATE_PLACEHOLDER_PATTERN.exec(url)?.[0];
}

export function hasTemplatePlaceholder(url: string): boolean {
  return TEMPLATE_PLACEHOLDER_PATTERN.test(url);
}

export function formatTemplateBaseUrlHint(templateUrl: string, t: AdminTranslate = zh): string {
  const example = templateUrl.replace(/\{([A-Z0-9_]+)\}/gu, "<$1>");
  return t("enterRealUrl", example);
}

export function hostnameOf(rawUrl: string, t: AdminTranslate = zh): string {
  try {
    return new URL(rawUrl).host;
  } catch {
    return t("baseUrlNeedsFix");
  }
}

/** 解析十进制 K / M 容量简写（如 256K → 256,000、1M → 1,000,000）。 */
export function parseTokenShorthand(
  raw: string,
  fallback?: number,
  t: AdminTranslate = zh,
): TokenParseResult {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return fallback !== undefined
      ? { ok: true, value: fallback, isDefault: true }
      : { ok: false, error: t("tokenCountHint") };
  }
  const clean = trimmed.replace(/,/gu, "");
  const match = /^(\d+(?:\.\d+)?)\s*([kKmM])?$/u.exec(clean);
  if (match?.[1] === undefined) {
    return { ok: false, error: t("tokenCountInvalid") };
  }
  const num = Number(match[1]);
  const unit = (match[2] ?? "").toUpperCase();
  const factor = unit === "M" ? 1_000_000 : unit === "K" ? 1_000 : 1;
  const value = Math.round(num * factor);
  if (!Number.isSafeInteger(value) || value < 1 || value > 10_000_000) {
    return { ok: false, error: t("tokenCountRange") };
  }
  return { ok: true, value, isDefault: false };
}

/** 仅对精确十进制整 K / 整 M 归一化，用于输入框回填以免误改 8,192 / 131,072 等精确容量。 */
export function formatTokenEditable(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return String(value);
  if (value % 1_000_000 === 0) return `${value / 1_000_000}M`;
  if (value >= 1_000_000 && (value * 10) % 1_000_000 === 0) return `${value / 1_000_000}M`;
  if (value % 1_000 === 0) return `${value / 1_000}K`;
  return String(Math.round(value));
}

/** 用于单行摘要与选项标签的紧凑容量格式（兼容常见 2 的幂容量）。 */
export function formatTokenCompact(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return String(value);
  if (value % 1_000_000 === 0) return `${value / 1_000_000}M`;
  if (value >= 1_000_000 && (value * 10) % 1_000_000 === 0) return `${value / 1_000_000}M`;
  if (value % 1_000 === 0) return `${value / 1_000}K`;
  if (value === 1_048_576) return "1M";
  if (value === 262_144) return "256K";
  if (value === 131_072) return "128K";
  if (value === 65_536) return "64K";
  if (value === 32_768) return "32K";
  if (value === 16_384) return "16K";
  if (value === 8_192) return "8K";
  return value.toLocaleString("en-US");
}

export function formatExactTokenHint(
  raw: string,
  fallback: number,
  t: AdminTranslate = zh,
): string {
  const parsed = parseTokenShorthand(raw, fallback, t);
  if (!parsed.ok) return "";
  if (parsed.isDefault) {
    return t("blankUsesDefault", formatTokenCompact(fallback), fallback.toLocaleString("en-US"));
  }
  return t("savedAsTokens", parsed.value.toLocaleString("en-US"));
}

export function formatPriceCompact(amount: number, currency = "USD"): string {
  if (!Number.isFinite(amount) || amount < 0) return "";
  const normalizedCurrency = currency.trim().toUpperCase() || "USD";
  const rounded = amount === 0 ? 0 : amount < 0.001 ? amount : Number(amount.toFixed(3));
  const amountText = String(rounded);
  if (normalizedCurrency === "USD") return `$${amountText}`;
  if (normalizedCurrency === "CNY" || normalizedCurrency === "JPY") return `¥${amountText}`;
  if (normalizedCurrency === "EUR") return `€${amountText}`;
  return `${amountText} ${normalizedCurrency}`;
}

export function validateApiKeyInput(
  raw: string,
  required: boolean,
  t: AdminTranslate = zh,
): FieldValidationResult {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return required ? { ok: false, error: t("apiKeyRequired") } : { ok: true, value: "" };
  }
  if (/^[A-Z][A-Z0-9_]{1,40}\s*=/u.test(trimmed)) {
    return {
      ok: false,
      error: t("apiKeyEnvAssignment"),
    };
  }
  if (/^["'`].*["'`]$/u.test(trimmed) || trimmed.includes('"') || trimmed.includes("'")) {
    return { ok: false, error: t("apiKeyRemoveQuotes") };
  }
  if (/[\s\r\n]/u.test(trimmed)) {
    return { ok: false, error: t("apiKeyNoWhitespace") };
  }
  if (!/^[\x21-\x7E]+$/u.test(trimmed)) {
    return { ok: false, error: t("apiKeyAsciiOnly") };
  }
  return { ok: true, value: trimmed };
}

export function validateBaseUrlInput(raw: string, t: AdminTranslate = zh): FieldValidationResult {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return { ok: false, error: t("baseUrlRequired") };
  }
  const placeholder = extractTemplatePlaceholder(trimmed);
  if (placeholder !== undefined) {
    return {
      ok: false,
      error: t("baseUrlPlaceholderLeft", placeholder),
    };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      error: t("baseUrlInvalid"),
    };
  }
  if (parsed.protocol !== "https:") {
    return { ok: false, error: t("baseUrlHttpsOnly") };
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return { ok: false, error: t("baseUrlNoCredentials") };
  }
  return { ok: true, value: trimmed };
}

export function validatePriceInput(
  raw: string,
  label: string,
  t: AdminTranslate = zh,
): string | undefined {
  const trimmed = raw.trim();
  if (trimmed === "") return undefined;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0 || num > 1_000_000) {
    return t("priceRange", label);
  }
  const decimalMatch = /\.(\d+)$/u.exec(trimmed);
  if (decimalMatch?.[1] !== undefined && decimalMatch[1].length > 6) {
    return t("priceDecimals", label);
  }
  return undefined;
}

export function buildCustomProviderKey(
  displayName: string,
  existingKeys: ReadonlySet<string>,
): string {
  const slug = displayName
    .trim()
    .toLocaleLowerCase("en-US")
    .replace(/[^a-z0-9._-]+/gu, "-")
    .replace(/^[^a-z0-9]+|[-._]+$/gu, "")
    .slice(0, 48);
  if (slug.length > 0 && !existingKeys.has(slug) && !isSecretLikeProviderKey(slug)) {
    return slug;
  }
  return `custom-${crypto.randomUUID().slice(0, 12)}`;
}

export function latestModelRevisions(
  revisions: readonly ModelProviderRevisionDto[],
): readonly ModelProviderRevisionDto[] {
  const latest = new Map<string, ModelProviderRevisionDto>();
  for (const revision of revisions) {
    const key = revision.configuration.providerKey;
    const current = latest.get(key);
    if (current === undefined || current.revision < revision.revision) latest.set(key, revision);
  }
  return [...latest.values()].sort((left, right) => {
    const leftActive = left.status === "active" ? 0 : 1;
    const rightActive = right.status === "active" ? 0 : 1;
    return (
      leftActive - rightActive ||
      left.configuration.displayName.localeCompare(right.configuration.displayName, "zh-CN")
    );
  });
}

const FEATURED_CATALOG_ORDER = new Map<string, number>([
  ["deepseek", 0],
  ["openai", 1],
  ["anthropic", 2],
  ["google", 3],
  ["openrouter", 4],
  ["moonshotai-cn", 5],
  ["zai-coding-cn", 6],
  ["minimax-cn", 7],
  ["kimi-coding", 8],
  ["qwen-token-plan-cn", 9],
  ["groq", 10],
  ["together", 11],
  ["fireworks", 12],
]);

export function sortCatalogProviders(
  providers: readonly PiModelCatalogProviderDto[],
): readonly PiModelCatalogProviderDto[] {
  return [...providers].sort((left, right) => {
    const leftRank = FEATURED_CATALOG_ORDER.get(left.providerId) ?? 999;
    const rightRank = FEATURED_CATALOG_ORDER.get(right.providerId) ?? 999;
    return leftRank - rightRank || left.displayName.localeCompare(right.displayName, "zh-CN");
  });
}

const RECOMMENDED_LARGE_CATALOG_IDS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  openrouter: [
    "anthropic/claude-sonnet-4.6",
    "openai/gpt-5",
    "google/gemini-2.5-pro",
    "anthropic/claude-sonnet-4",
    "deepseek/deepseek-v4-pro",
  ],
  openai: ["gpt-5", "gpt-4.1", "gpt-4o"],
  anthropic: ["claude-sonnet-4-5", "claude-opus-4-6", "claude-haiku-4-5"],
  google: ["gemini-2.5-pro", "gemini-2.5-flash", "gemini-2.5-flash-lite"],
});

export function pickInitialLargeCatalogIds(
  providerId: string,
  models: readonly { readonly id: string }[],
): ReadonlySet<string> {
  const preferred = RECOMMENDED_LARGE_CATALOG_IDS[providerId] ?? [];
  const available = new Set(models.map((item) => item.id));
  const picked = preferred.filter((id) => available.has(id)).slice(0, 3);
  if (picked.length > 0) return new Set(picked);
  return new Set(models.slice(0, Math.min(3, models.length)).map((item) => item.id));
}

export function stripDefaultModelPrefix(
  detail: string | undefined,
  prefix: "test" | "list",
): string | undefined {
  const trimmed = detail?.trim();
  if (trimmed === undefined || trimmed === "") return undefined;
  if (prefix === "test") {
    return trimmed.replace(/^模型连接测试失败[：:]\s*/u, "");
  }
  return trimmed.replace(/^获取(?:可用模型|模型列表)失败[：:]\s*/u, "");
}

export function resolveModelRowSummary(
  input: {
    readonly contextWindow: string;
    readonly maxTokens: string;
    readonly inputPrice: string;
    readonly currency: string;
  },
  t: AdminTranslate = zh,
): { readonly text: string; readonly invalid: boolean } {
  const ctxParsed = parseTokenShorthand(input.contextWindow, DEFAULT_MANUAL_CONTEXT_WINDOW, t);
  const maxParsed = parseTokenShorthand(input.maxTokens, DEFAULT_MANUAL_MAX_TOKENS, t);
  const ctxLabel = ctxParsed.ok
    ? ctxParsed.isDefault
      ? t("defaultValue", formatTokenCompact(ctxParsed.value))
      : formatTokenCompact(ctxParsed.value)
    : t("capacityInvalid");
  const parts = [ctxLabel];
  const trimmedPrice = input.inputPrice.trim();
  if (trimmedPrice !== "" && Number.isFinite(Number(trimmedPrice)) && Number(trimmedPrice) >= 0) {
    parts.push(formatPriceCompact(Number(trimmedPrice), input.currency));
  } else if (maxParsed.ok && ctxParsed.ok && !ctxParsed.isDefault) {
    parts.push(t("outputValue", formatTokenCompact(maxParsed.value)));
  }
  return {
    text: parts.join(" · "),
    invalid:
      !ctxParsed.ok ||
      !maxParsed.ok ||
      (ctxParsed.ok && maxParsed.ok && maxParsed.value > ctxParsed.value),
  };
}

export function resolveSavedDefaultModelId(
  models: readonly ModelProviderModelConfigurationDto[],
  preferredModelId?: string,
): string {
  if (
    preferredModelId !== undefined &&
    models.some((model) => model.id === preferredModelId && model.enabled)
  ) {
    return preferredModelId;
  }
  return models.find((model) => model.enabled)?.id ?? models[0]?.id ?? "";
}
