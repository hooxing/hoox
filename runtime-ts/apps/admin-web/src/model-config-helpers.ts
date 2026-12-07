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

export const MODEL_PROTOCOL_OPTIONS: readonly ModelProtocolOption[] = [
  {
    value: "openai-completions",
    label: "OpenAI Chat Completions",
    shortLabel: "Chat Completions",
    endpointHint: "/chat/completions",
    baseUrlPlaceholder: "https://gateway.example.com/v1",
    baseUrlHint:
      "支持 OpenAI Chat Completions 协议（需 https://，例如 https://api.openai.com/v1）。",
  },
  {
    value: "openai-responses",
    label: "OpenAI Responses",
    shortLabel: "Responses",
    endpointHint: "/responses",
    baseUrlPlaceholder: "https://api.openai.com/v1",
    baseUrlHint: "支持 OpenAI Responses 协议（需 https://，例如 https://api.openai.com/v1）。",
  },
  {
    value: "anthropic-messages",
    label: "Anthropic Messages",
    shortLabel: "Anthropic",
    endpointHint: "/v1/messages",
    baseUrlPlaceholder: "https://api.anthropic.com",
    baseUrlHint: "支持 Anthropic Messages 协议（需 https://，末尾可带或不带 /v1）。",
  },
  {
    value: "google-generative-ai",
    label: "Google Gemini",
    shortLabel: "Gemini",
    endpointHint: "/models/{id}:streamGenerateContent",
    baseUrlPlaceholder: "https://generativelanguage.googleapis.com/v1beta",
    baseUrlHint:
      "支持 Google Gemini 原生协议（需 https://，例如 https://generativelanguage.googleapis.com/v1beta）。",
  },
] as const;

const MODEL_PROTOCOL_SET: ReadonlySet<string> = new Set(MODEL_PROVIDER_PROTOCOLS);

export function isModelProviderProtocol(value: string): value is ModelProviderProtocol {
  return MODEL_PROTOCOL_SET.has(value);
}

export function modelProtocolOption(protocol: ModelProviderProtocol): ModelProtocolOption {
  return (
    MODEL_PROTOCOL_OPTIONS.find((item) => item.value === protocol) ??
    (MODEL_PROTOCOL_OPTIONS[0] as ModelProtocolOption)
  );
}

export function formatDiscoverEndpointLabel(
  baseUrl: string,
  protocol: ModelProviderProtocol,
): string {
  const normalized = baseUrl.trim().replace(/\/+$/u, "");
  if (protocol === "anthropic-messages") {
    const withoutV1 = normalized.replace(/\/v1$/u, "");
    return `GET ${withoutV1}/v1/models`;
  }
  return `GET ${normalized}/models`;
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

export function displayedProviderKey(raw: string): string {
  return isSecretLikeProviderKey(raw) ? "疑似密钥（已隐藏）" : raw;
}

export function extractTemplatePlaceholder(url: string): string | undefined {
  return TEMPLATE_PLACEHOLDER_PATTERN.exec(url)?.[0];
}

export function hasTemplatePlaceholder(url: string): boolean {
  return TEMPLATE_PLACEHOLDER_PATTERN.test(url);
}

export function formatTemplateBaseUrlHint(templateUrl: string): string {
  const example = templateUrl.replace(/\{([A-Z0-9_]+)\}/gu, "<$1>");
  return `需手填实际地址，例如 ${example}`;
}

export function hostnameOf(rawUrl: string): string {
  try {
    return new URL(rawUrl).host;
  } catch {
    return "接口地址待修复";
  }
}

export function providerAvatarClass(providerKey: string, isCustom: boolean): string {
  if (isCustom) return "is-custom";
  if (providerKey === "deepseek") return "is-deepseek";
  if (providerKey === "openrouter") return "is-openrouter";
  return "";
}

export function providerMark(displayName: string, fallback = "P"): string {
  const first = Array.from(displayName.trim())[0];
  return (first ?? fallback).toLocaleUpperCase("en-US");
}

/** 解析十进制 K / M 容量简写（如 256K → 256,000、1M → 1,000,000）。 */
export function parseTokenShorthand(raw: string, fallback?: number): TokenParseResult {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return fallback !== undefined
      ? { ok: true, value: fallback, isDefault: true }
      : { ok: false, error: "请输入正整数或 K/M 简写（如 128K、1M）。" };
  }
  const clean = trimmed.replace(/,/gu, "");
  const match = /^(\d+(?:\.\d+)?)\s*([kKmM])?$/u.exec(clean);
  if (match?.[1] === undefined) {
    return { ok: false, error: "格式无效，请输入正整数或 K/M 简写（如 256K、1M）。" };
  }
  const num = Number(match[1]);
  const unit = (match[2] ?? "").toUpperCase();
  const factor = unit === "M" ? 1_000_000 : unit === "K" ? 1_000 : 1;
  const value = Math.round(num * factor);
  if (!Number.isSafeInteger(value) || value < 1 || value > 10_000_000) {
    return { ok: false, error: "范围需在 1 至 10M（10,000,000）之间。" };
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

export function formatExactTokenHint(raw: string, fallback: number): string {
  const parsed = parseTokenShorthand(raw, fallback);
  if (!parsed.ok) return "";
  if (parsed.isDefault) {
    return `留空将使用默认值 ${formatTokenCompact(fallback)}（${fallback.toLocaleString("en-US")}）`;
  }
  return `保存为 ${parsed.value.toLocaleString("en-US")} Token`;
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

export function validateApiKeyInput(raw: string, required: boolean): FieldValidationResult {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return required ? { ok: false, error: "请填写 API Key。" } : { ok: true, value: "" };
  }
  if (/^[A-Z][A-Z0-9_]{1,40}\s*=/u.test(trimmed)) {
    return {
      ok: false,
      error: "检测到整行环境变量赋值（如 KEY=sk-...），请仅粘贴等号右侧的密钥本身。",
    };
  }
  if (/^["'`].*["'`]$/u.test(trimmed) || trimmed.includes('"') || trimmed.includes("'")) {
    return { ok: false, error: "请去掉 API Key 前后的引号。" };
  }
  if (/[\s\r\n]/u.test(trimmed)) {
    return { ok: false, error: "API Key 中不能包含空格或换行符。" };
  }
  if (!/^[\x21-\x7E]+$/u.test(trimmed)) {
    return { ok: false, error: "API Key 仅支持可打印 ASCII 字符，请检查是否误贴中文或全角符号。" };
  }
  return { ok: true, value: trimmed };
}

export function validateBaseUrlInput(raw: string): FieldValidationResult {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return { ok: false, error: "请填写接口地址（Base URL）。" };
  }
  const placeholder = extractTemplatePlaceholder(trimmed);
  if (placeholder !== undefined) {
    return {
      ok: false,
      error: `接口地址包含未替换的占位符 ${placeholder}，请填入实际值。`,
    };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      error: "接口地址格式无效，请以 https:// 开头（例如 https://gateway.example.com/v1）。",
    };
  }
  if (parsed.protocol !== "https:") {
    return { ok: false, error: "接口地址必须使用 https:// 协议（不接受 http://）。" };
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return { ok: false, error: "接口地址不能包含用户名或密码凭据。" };
  }
  return { ok: true, value: trimmed };
}

export function validatePriceInput(raw: string, label: string): string | undefined {
  const trimmed = raw.trim();
  if (trimmed === "") return undefined;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0 || num > 1_000_000) {
    return `${label}需为 0 至 1,000,000 之间的数字。`;
  }
  const decimalMatch = /\.(\d+)$/u.exec(trimmed);
  if (decimalMatch?.[1] !== undefined && decimalMatch[1].length > 6) {
    return `${label}最多保留 6 位小数。`;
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
  prefix: "测试失败" | "获取模型列表失败",
): string | undefined {
  const trimmed = detail?.trim();
  if (trimmed === undefined || trimmed === "") return undefined;
  if (prefix === "测试失败") {
    return trimmed.replace(/^模型连接测试失败[：:]\s*/u, "");
  }
  return trimmed.replace(/^获取模型列表失败[：:]\s*/u, "");
}

export function resolveModelRowSummary(input: {
  readonly contextWindow: string;
  readonly maxTokens: string;
  readonly inputPrice: string;
  readonly currency: string;
}): { readonly text: string; readonly invalid: boolean } {
  const ctxParsed = parseTokenShorthand(input.contextWindow, DEFAULT_MANUAL_CONTEXT_WINDOW);
  const maxParsed = parseTokenShorthand(input.maxTokens, DEFAULT_MANUAL_MAX_TOKENS);
  const ctxLabel = ctxParsed.ok
    ? ctxParsed.isDefault
      ? `默认 ${formatTokenCompact(ctxParsed.value)}`
      : formatTokenCompact(ctxParsed.value)
    : "容量有误";
  const parts = [ctxLabel];
  const trimmedPrice = input.inputPrice.trim();
  if (trimmedPrice !== "" && Number.isFinite(Number(trimmedPrice)) && Number(trimmedPrice) >= 0) {
    parts.push(formatPriceCompact(Number(trimmedPrice), input.currency));
  } else if (maxParsed.ok && ctxParsed.ok && !ctxParsed.isDefault) {
    parts.push(`输出 ${formatTokenCompact(maxParsed.value)}`);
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
