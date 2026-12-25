import { get as httpsGet } from "node:https";
import { isIP } from "node:net";
import { Readable } from "node:stream";
import {
  type Api,
  createModels,
  createProvider,
  envApiKeyAuth,
  InMemoryCredentialStore,
  lazyApi,
  type Model,
  type Models,
  type ProviderHeaders,
  type ProviderStreams,
} from "@earendil-works/pi-ai";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import { redactProbeMessage } from "@hoox/process-runtime";
import type { ModelProviderProtocol } from "@hoox/protocol";
import { validateExternalHttpsTarget } from "@hoox/tool-router";
import {
  isOfficialDeepSeekV4FlashModel,
  officialDeepSeekV4FlashModelProtocol,
} from "./deepseek-v4-model.js";

const DEFAULT_PROVIDER_ID = "runtime-model-provider";
const ANTHROPIC_API_VERSION = "2023-06-01";
// OpenAI Responses 拒绝 max_output_tokens < 16（参见 pi-ai/dist/api/openai-responses.js）。
const OPENAI_RESPONSES_MIN_OUTPUT_TOKENS = 16;
const DISCOVER_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const DISCOVER_MAX_PAGES = 20;
const DEFAULT_PROBE_TIMEOUT_MS = 5_000;

/** 仅承载已脱敏、可安全返回给管理员或日志的协议探测错误。 */
export class ModelProtocolProbeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModelProtocolProbeError";
  }
}

export interface CreateModelPiProviderInput {
  readonly providerKey?: string;
  readonly displayName?: string;
  readonly protocol: ModelProviderProtocol;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly defaultModelId: string;
  readonly models: readonly {
    readonly id: string;
    readonly name: string;
    readonly protocol?: ModelProviderProtocol;
    readonly enabled: boolean;
    readonly reasoning: boolean;
    readonly input: readonly ("text" | "image")[];
    readonly contextWindow: number;
    readonly maxTokens: number;
  }[];
}

export interface ProtocolStructuredOutputSpec {
  readonly name: string;
  readonly schema: Readonly<Record<string, unknown>>;
  /** Gemini responseSchema 不支持 additionalProperties 等关键字，可显式提供裁剪后的 Schema。 */
  readonly googleSchema?: Readonly<Record<string, unknown>>;
  /** 仅 openai-completions 生效：true 时使用 json_object 并把 Schema 写入 systemPrompt。 */
  readonly preferJsonObject?: boolean;
}

export interface InvokeProtocolSingleTurnInput {
  readonly protocol: ModelProviderProtocol;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly modelId: string;
  readonly providerKey?: string;
  readonly systemPrompt?: string;
  readonly userPrompt: string;
  readonly maxOutputTokens: number;
  readonly temperature?: number;
  /** 仅 openai-completions 发送 reasoning_effort；调用方须确认目标模型接受该值。 */
  readonly reasoningEffort?: "low" | "high" | "max";
  readonly structuredOutput?: ProtocolStructuredOutputSpec;
  readonly maxResponseBytes: number;
  readonly maxErrorBytes?: number;
  readonly signal: AbortSignal;
  readonly fetcher?: typeof fetch;
  /** true 时把仅含思考/推理内容的响应视作有效连通响应（兼容强制思考模型探活）。 */
  readonly allowReasoningOnly?: boolean;
  /** true 时启用严格解析：检测重复 JSON 键、要求单 choice/candidate、拒绝 refusal/tool_call。 */
  readonly strict?: boolean;
}

export interface ProtocolSingleTurnUsage {
  readonly inputTokens?: number;
  readonly outputTokens?: number;
}

export type ProtocolSingleTurnResult =
  | {
      readonly outcome: "ok";
      readonly text: string;
      readonly reasoningOnly: boolean;
      readonly finishReason: "stop" | "length" | "other";
      readonly usage?: ProtocolSingleTurnUsage;
    }
  | {
      readonly outcome: "transport_error";
      readonly error: unknown;
      readonly aborted: boolean;
    }
  | {
      readonly outcome: "http_error";
      readonly status: number;
      readonly rawBody: string;
      readonly usage?: ProtocolSingleTurnUsage;
    }
  | {
      readonly outcome: "response_too_large";
    }
  | {
      readonly outcome: "invalid_json";
    }
  | {
      readonly outcome: "invalid_format";
      readonly detail: string;
      readonly usage?: ProtocolSingleTurnUsage;
    };

export interface DiscoveredProtocolModel {
  readonly id: string;
  readonly name: string;
  readonly contextWindow?: number;
  readonly maxTokens?: number;
}

export interface ProbeModelProviderInput {
  readonly providerKey?: string;
  readonly protocol: ModelProviderProtocol;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly defaultModelId: string;
  readonly models: readonly {
    readonly id: string;
    readonly protocol?: ModelProviderProtocol;
    readonly enabled: boolean;
    readonly maxTokens: number;
  }[];
  readonly timeoutMs?: number;
  readonly fetcher?: typeof fetch;
}

export interface DiscoverProviderModelsInput {
  readonly protocol: ModelProviderProtocol;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly providerKey?: string;
  readonly timeoutMs?: number;
  readonly fetcher?: typeof fetch;
}

interface BuiltinModelMetadataIndex {
  readonly byProviderModelApi: ReadonlyMap<string, Model<Api>>;
  readonly defaultHeadersByProvider: ReadonlyMap<string, Readonly<Record<string, string>>>;
}

let cachedBuiltinIndex: BuiltinModelMetadataIndex | undefined;

function toPlainHeaders(headers: ProviderHeaders | undefined): Record<string, string> | undefined {
  if (headers === undefined) return undefined;
  const output: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (typeof value === "string" && value.length > 0) {
      output[key] = value;
    }
  }
  return Object.keys(output).length > 0 ? output : undefined;
}

function builtinModelIndex(): BuiltinModelMetadataIndex {
  if (cachedBuiltinIndex !== undefined) return cachedBuiltinIndex;
  const byProviderModelApi = new Map<string, Model<Api>>();
  const defaultHeadersByProvider = new Map<string, Readonly<Record<string, string>>>();
  for (const provider of builtinProviders()) {
    for (const model of provider.getModels()) {
      byProviderModelApi.set(`${provider.id}\0${model.id}\0${model.api}`, model);
      if (!defaultHeadersByProvider.has(provider.id)) {
        const plain = toPlainHeaders(model.headers);
        if (plain !== undefined) {
          defaultHeadersByProvider.set(provider.id, Object.freeze(plain));
        }
      }
    }
  }
  cachedBuiltinIndex = { byProviderModelApi, defaultHeadersByProvider };
  return cachedBuiltinIndex;
}

function lookupBuiltinHeaders(
  providerKey: string | undefined,
  modelId: string | undefined,
  protocol: ModelProviderProtocol,
): Record<string, string> {
  if (providerKey === undefined) return {};
  const index = builtinModelIndex();
  if (modelId !== undefined) {
    const exact = index.byProviderModelApi.get(`${providerKey}\0${modelId}\0${protocol}`);
    const plain = toPlainHeaders(exact?.headers);
    if (plain !== undefined) return plain;
  }
  const fallback = index.defaultHeadersByProvider.get(providerKey);
  return fallback === undefined ? {} : { ...fallback };
}

function normalizeBaseUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  const path = url.pathname.replace(/\/+$/u, "");
  return `${url.origin}${path}${url.search}`;
}

/**
 * Anthropic SDK 与直连路径均会追加 `/v1/messages`（及 `/v1/models`），
 * 因此先剥离末尾单个 `/v1`，避免用户或混合协议目录填写 `.../v1` 时拼出 `/v1/v1/...`。
 */
function normalizeAnthropicBaseUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  let path = url.pathname.replace(/\/+$/u, "");
  if (path === "/v1") path = "";
  else if (path.endsWith("/v1")) path = path.slice(0, -3);
  return `${url.origin}${path}${url.search}`;
}

function resolveProtocolBaseUrl(protocol: ModelProviderProtocol, baseUrl: string): string {
  return protocol === "anthropic-messages"
    ? normalizeAnthropicBaseUrl(baseUrl)
    : normalizeBaseUrl(baseUrl);
}

function joinEndpoint(normalizedBaseUrl: string, relativePath: string): URL {
  const base = new URL(normalizedBaseUrl);
  const path = base.pathname.replace(/\/+$/u, "");
  base.pathname = `${path}/${relativePath.replace(/^\/+/u, "")}`;
  return base;
}

function protocolDisplayName(protocol: ModelProviderProtocol): string {
  switch (protocol) {
    case "openai-completions":
      return "OpenAI Chat Completions";
    case "openai-responses":
      return "OpenAI Responses";
    case "anthropic-messages":
      return "Anthropic Messages";
    case "google-generative-ai":
      return "Google Gemini";
  }
}

/** 匹配同一 Provider 根地址下四种原生协议的模型请求端点，用于模型 wire trace 抓包过滤。 */
export function matchProtocolWireTraceUrl(requestUrl: URL, baseUrl: string): boolean {
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    return false;
  }
  if (requestUrl.origin !== base.origin) return false;
  const basePath = base.pathname.replace(/\/+$/u, "");
  const anthropicBasePath =
    basePath === "/v1" ? "" : basePath.endsWith("/v1") ? basePath.slice(0, -3) : basePath;
  const reqPath = requestUrl.pathname.replace(/\/+$/u, "");
  if (reqPath === `${basePath}/chat/completions`) return true;
  if (reqPath === `${basePath}/responses`) return true;
  if (reqPath === `${anthropicBasePath}/v1/messages`) return true;
  const modelsPrefix = `${basePath}/models/`;
  if (reqPath.startsWith(modelsPrefix)) {
    const tail = reqPath.slice(modelsPrefix.length);
    return /^[^/]+:(?:streamGenerateContent|generateContent)$/u.test(tail);
  }
  return false;
}

function createSupportedApiMap(): Record<ModelProviderProtocol, ProviderStreams> {
  return {
    "openai-completions": lazyApi(() => import("@earendil-works/pi-ai/api/openai-completions")),
    "openai-responses": lazyApi(() => import("@earendil-works/pi-ai/api/openai-responses")),
    "anthropic-messages": lazyApi(() => import("@earendil-works/pi-ai/api/anthropic-messages")),
    "google-generative-ai": lazyApi(() => import("@earendil-works/pi-ai/api/google-generative-ai")),
  };
}

/** 仅注册已发布配置中的启用模型，按模型/供应商协议分发到 pi-ai 原生实现；凭据仅留在内存。 */
export async function createModelPiProvider(
  configuration: CreateModelPiProviderInput,
): Promise<Readonly<{ modelRuntime: Models; model: Model<ModelProviderProtocol> }>> {
  const enabledModels = configuration.models.filter((model) => model.enabled);
  if (!enabledModels.some((model) => model.id === configuration.defaultModelId)) {
    throw new Error("模型 Provider 默认模型无效");
  }
  const providerId = configuration.providerKey?.trim() || DEFAULT_PROVIDER_ID;
  const credentials = new InMemoryCredentialStore();
  await credentials.modify(providerId, async () => ({
    type: "api_key",
    key: configuration.apiKey,
  }));
  const modelRuntime = createModels({ credentials });
  const index = builtinModelIndex();
  const models: Model<ModelProviderProtocol>[] = enabledModels.map((model) => {
    const api = model.protocol ?? configuration.protocol;
    const modelBaseUrl = resolveProtocolBaseUrl(api, configuration.baseUrl);
    const builtin = index.byProviderModelApi.get(`${providerId}\0${model.id}\0${api}`);
    if (api === "openai-completions" && isOfficialDeepSeekV4FlashModel(model.id)) {
      return {
        id: model.id,
        name: model.name,
        provider: providerId,
        baseUrl: modelBaseUrl,
        api: "openai-completions",
        ...officialDeepSeekV4FlashModelProtocol(),
        input: [...model.input],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: model.contextWindow,
        maxTokens: model.maxTokens,
      };
    }
    const headers = builtin?.headers ?? index.defaultHeadersByProvider.get(providerId);
    const origin = new URL(modelBaseUrl).origin;
    // tool_stream 是智谱传输选项，和参与缓存的消息与工具 Schema 无关。
    const compat =
      api === "openai-completions" &&
      /^glm-/iu.test(model.id) &&
      (origin === "https://api.z.ai" || origin === "https://open.bigmodel.cn")
        ? { ...builtin?.compat, zaiToolStream: true }
        : builtin?.compat;
    const thinkingLevelMap = model.reasoning ? builtin?.thinkingLevelMap : undefined;
    return {
      id: model.id,
      name: model.name,
      provider: providerId,
      baseUrl: modelBaseUrl,
      api,
      reasoning: model.reasoning,
      input: [...model.input],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: model.contextWindow,
      maxTokens: model.maxTokens,
      ...(compat === undefined ? {} : { compat }),
      ...(thinkingLevelMap === undefined ? {} : { thinkingLevelMap }),
      ...(headers === undefined ? {} : { headers }),
    } as Model<ModelProviderProtocol>;
  });
  modelRuntime.setProvider(
    createProvider<ModelProviderProtocol>({
      id: providerId,
      name: configuration.displayName ?? "Runtime Model Provider",
      baseUrl: resolveProtocolBaseUrl(configuration.protocol, configuration.baseUrl),
      auth: { apiKey: envApiKeyAuth("Runtime API key", []) },
      models,
      api: createSupportedApiMap(),
    }),
  );
  const model = models.find((candidate) => candidate.id === configuration.defaultModelId);
  if (!model) throw new Error("模型配置无法解析");
  return Object.freeze({ modelRuntime, model });
}

function buildAuthHeaders(
  protocol: ModelProviderProtocol,
  apiKey: string,
  providerKey?: string,
): Record<string, string> {
  if (protocol === "anthropic-messages") {
    return {
      ...(providerKey === "github-copilot"
        ? { authorization: `Bearer ${apiKey}` }
        : { "x-api-key": apiKey }),
      "anthropic-version": ANTHROPIC_API_VERSION,
    };
  }
  if (protocol === "google-generative-ai") {
    return { "x-goog-api-key": apiKey };
  }
  return { authorization: `Bearer ${apiKey}` };
}

function stripUnsupportedGoogleSchemaKeywords(value: unknown): Record<string, unknown> {
  const convert = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(convert);
    if (!isRecord(node)) return node;
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(node)) {
      if (key === "additionalProperties" || key === "$schema") continue;
      if (key === "type" && typeof entry === "string") {
        out[key] = entry.toUpperCase();
        continue;
      }
      out[key] = convert(entry);
    }
    return out;
  };
  const converted = convert(value);
  return isRecord(converted) ? converted : {};
}

function buildSingleTurnRequest(input: InvokeProtocolSingleTurnInput): {
  readonly url: URL;
  readonly headers: Record<string, string>;
  readonly body: string;
} {
  const normalizedBase = resolveProtocolBaseUrl(input.protocol, input.baseUrl);
  const builtinHeaders = lookupBuiltinHeaders(input.providerKey, input.modelId, input.protocol);
  const headers: Record<string, string> = {
    ...builtinHeaders,
    ...buildAuthHeaders(input.protocol, input.apiKey, input.providerKey),
    "content-type": "application/json",
  };

  switch (input.protocol) {
    case "openai-completions": {
      const preferJsonObject = input.structuredOutput?.preferJsonObject === true;
      const systemPrompt =
        input.structuredOutput !== undefined && preferJsonObject
          ? `${input.systemPrompt ?? ""}\n输出必须是符合以下 JSON Schema 的 JSON 对象：${JSON.stringify(input.structuredOutput.schema)}`.trim()
          : input.systemPrompt;
      const messages = [
        ...(systemPrompt !== undefined && systemPrompt.length > 0
          ? [{ role: "system", content: systemPrompt }]
          : []),
        { role: "user", content: input.userPrompt },
      ];
      return {
        url: joinEndpoint(normalizedBase, "chat/completions"),
        headers,
        body: JSON.stringify({
          model: input.modelId,
          ...(input.temperature === undefined ? {} : { temperature: input.temperature }),
          max_tokens: input.maxOutputTokens,
          ...(input.reasoningEffort === undefined
            ? {}
            : { reasoning_effort: input.reasoningEffort }),
          stream: false,
          ...(input.structuredOutput === undefined
            ? {}
            : {
                response_format: preferJsonObject
                  ? { type: "json_object" }
                  : {
                      type: "json_schema",
                      json_schema: {
                        name: input.structuredOutput.name,
                        strict: true,
                        schema: input.structuredOutput.schema,
                      },
                    },
              }),
          messages,
        }),
      };
    }
    case "openai-responses": {
      return {
        url: joinEndpoint(normalizedBase, "responses"),
        headers,
        body: JSON.stringify({
          model: input.modelId,
          ...(input.systemPrompt !== undefined && input.systemPrompt.length > 0
            ? { instructions: input.systemPrompt }
            : {}),
          input: [{ role: "user", content: input.userPrompt }],
          ...(input.temperature === undefined ? {} : { temperature: input.temperature }),
          max_output_tokens: Math.max(OPENAI_RESPONSES_MIN_OUTPUT_TOKENS, input.maxOutputTokens),
          stream: false,
          ...(input.structuredOutput === undefined
            ? {}
            : {
                text: {
                  format: {
                    type: "json_schema",
                    name: input.structuredOutput.name,
                    strict: true,
                    schema: input.structuredOutput.schema,
                  },
                },
              }),
        }),
      };
    }
    case "anthropic-messages": {
      // 跨 Anthropic 官方与第三方 Anthropic 兼容端点（MiniMax / Kimi / Fireworks 等），
      // 把 Schema 约束写入字节稳定的 system 提示可避免依赖各家支持不一的 beta header。
      const systemPrompt =
        input.structuredOutput !== undefined
          ? `${input.systemPrompt ?? ""}\n只输出符合以下 JSON Schema 的严格 JSON 对象，不要 Markdown 围栏或额外说明：${JSON.stringify(input.structuredOutput.schema)}`.trim()
          : input.systemPrompt;
      return {
        url: joinEndpoint(normalizedBase, "v1/messages"),
        headers,
        body: JSON.stringify({
          model: input.modelId,
          max_tokens: input.maxOutputTokens,
          stream: false,
          ...(systemPrompt !== undefined && systemPrompt.length > 0
            ? { system: systemPrompt }
            : {}),
          ...(input.temperature === undefined ? {} : { temperature: input.temperature }),
          messages: [{ role: "user", content: input.userPrompt }],
        }),
      };
    }
    case "google-generative-ai": {
      const bareModelId = input.modelId.replace(/^models\//u, "");
      const generationConfig: Record<string, unknown> = {
        maxOutputTokens: input.maxOutputTokens,
        ...(input.temperature === undefined ? {} : { temperature: input.temperature }),
        ...(input.structuredOutput === undefined
          ? {}
          : {
              responseMimeType: "application/json",
              responseSchema:
                input.structuredOutput.googleSchema ??
                stripUnsupportedGoogleSchemaKeywords(input.structuredOutput.schema),
            }),
      };
      return {
        url: joinEndpoint(
          normalizedBase,
          `models/${encodeURIComponent(bareModelId)}:generateContent`,
        ),
        headers,
        body: JSON.stringify({
          ...(input.systemPrompt !== undefined && input.systemPrompt.length > 0
            ? { systemInstruction: { parts: [{ text: input.systemPrompt }] } }
            : {}),
          contents: [{ role: "user", parts: [{ text: input.userPrompt }] }],
          generationConfig,
        }),
      };
    }
  }
}

function safeNonNegativeInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function extractUsage(
  protocol: ModelProviderProtocol,
  payload: Record<string, unknown>,
  ambiguous: ReadonlySet<string> | undefined,
  requireBoth: boolean,
): ProtocolSingleTurnUsage | undefined {
  if (protocol === "google-generative-ai") {
    if (ambiguous?.has("usageMetadata")) return undefined;
    const meta = payload.usageMetadata;
    if (!isRecord(meta)) return undefined;
    const inputTokens = safeNonNegativeInteger(meta.promptTokenCount);
    const candidatesTokens = safeNonNegativeInteger(meta.candidatesTokenCount);
    const thoughtsTokens = safeNonNegativeInteger(meta.thoughtsTokenCount);
    const outputTokens =
      candidatesTokens === undefined
        ? undefined
        : thoughtsTokens === undefined
          ? candidatesTokens
          : Number.isSafeInteger(candidatesTokens + thoughtsTokens)
            ? candidatesTokens + thoughtsTokens
            : undefined;
    return finalizeUsage(inputTokens, outputTokens, requireBoth);
  }
  if (ambiguous?.has("usage")) return undefined;
  const usage = payload.usage;
  if (!isRecord(usage)) return undefined;
  if (protocol === "openai-completions") {
    return finalizeUsage(
      safeNonNegativeInteger(usage.prompt_tokens),
      safeNonNegativeInteger(usage.completion_tokens),
      requireBoth,
    );
  }
  return finalizeUsage(
    safeNonNegativeInteger(usage.input_tokens),
    safeNonNegativeInteger(usage.output_tokens),
    requireBoth,
  );
}

function finalizeUsage(
  inputTokens: number | undefined,
  outputTokens: number | undefined,
  requireBoth: boolean,
): ProtocolSingleTurnUsage | undefined {
  if (requireBoth) {
    return inputTokens !== undefined && outputTokens !== undefined
      ? { inputTokens, outputTokens }
      : undefined;
  }
  if (inputTokens === undefined && outputTokens === undefined) return undefined;
  return {
    ...(inputTokens === undefined ? {} : { inputTokens }),
    ...(outputTokens === undefined ? {} : { outputTokens }),
  };
}

function parseSingleTurnPayload(
  input: InvokeProtocolSingleTurnInput,
  payload: Record<string, unknown>,
  ambiguous: ReadonlySet<string> | undefined,
): ProtocolSingleTurnResult {
  const strict = input.strict === true;
  const allowReasoningOnly = input.allowReasoningOnly === true;
  const usage = extractUsage(input.protocol, payload, ambiguous, strict);
  const withUsage = usage === undefined ? {} : { usage };

  switch (input.protocol) {
    case "openai-completions": {
      const invalidDetail =
        "上游返回格式不符合 OpenAI Chat Completions 协议（缺少 choices[].message）";
      if (ambiguous?.has("choices") || !Array.isArray(payload.choices)) {
        return { outcome: "invalid_format", detail: invalidDetail, ...withUsage };
      }
      if (strict) {
        if (payload.choices.length !== 1) {
          return { outcome: "invalid_format", detail: invalidDetail, ...withUsage };
        }
        const choice = payload.choices[0];
        if (!isRecord(choice)) {
          return { outcome: "invalid_format", detail: invalidDetail, ...withUsage };
        }
        if (choice.finish_reason === "length") {
          return {
            outcome: "ok",
            text: "",
            reasoningOnly: false,
            finishReason: "length",
            ...withUsage,
          };
        }
        if (choice.finish_reason !== "stop" || !isRecord(choice.message)) {
          return { outcome: "invalid_format", detail: invalidDetail, ...withUsage };
        }
        const message = choice.message;
        if (
          message.role !== "assistant" ||
          message.refusal != null ||
          message.tool_calls != null ||
          message.function_call != null ||
          typeof message.content !== "string"
        ) {
          return { outcome: "invalid_format", detail: invalidDetail, ...withUsage };
        }
        return {
          outcome: "ok",
          text: message.content,
          reasoningOnly: false,
          finishReason: "stop",
          ...withUsage,
        };
      }
      for (const choice of payload.choices) {
        if (!isRecord(choice) || !isRecord(choice.message)) continue;
        const finishReason =
          choice.finish_reason === "length"
            ? "length"
            : choice.finish_reason === "stop" || choice.finish_reason === undefined
              ? "stop"
              : "other";
        if (typeof choice.message.content === "string") {
          return {
            outcome: "ok",
            text: choice.message.content,
            reasoningOnly: false,
            finishReason,
            ...withUsage,
          };
        }
        if (allowReasoningOnly && typeof choice.message.reasoning_content === "string") {
          return {
            outcome: "ok",
            text: choice.message.reasoning_content,
            reasoningOnly: true,
            finishReason,
            ...withUsage,
          };
        }
      }
      return { outcome: "invalid_format", detail: invalidDetail, ...withUsage };
    }

    case "openai-responses": {
      const invalidDetail =
        "上游返回格式不符合 OpenAI Responses 协议（缺少 output[].content[].text）";
      if (
        payload.error != null ||
        ambiguous?.has("output") ||
        ambiguous?.has("status") ||
        ambiguous?.has("incomplete_details")
      ) {
        return { outcome: "invalid_format", detail: invalidDetail, ...withUsage };
      }
      const status = payload.status;
      const incompleteReason = isRecord(payload.incomplete_details)
        ? payload.incomplete_details.reason
        : undefined;
      const isTruncated = status === "incomplete" && incompleteReason === "max_output_tokens";
      if (strict && isTruncated) {
        return {
          outcome: "ok",
          text: "",
          reasoningOnly: false,
          finishReason: "length",
          ...withUsage,
        };
      }
      if (strict && status !== "completed") {
        return { outcome: "invalid_format", detail: invalidDetail, ...withUsage };
      }
      const finishReason = isTruncated
        ? "length"
        : status === "completed" || status === undefined
          ? "stop"
          : "other";
      if (!Array.isArray(payload.output)) {
        return { outcome: "invalid_format", detail: invalidDetail, ...withUsage };
      }
      const textParts: string[] = [];
      const reasoningParts: string[] = [];
      let hasReasoning = false;
      for (const item of payload.output) {
        if (!isRecord(item)) {
          if (strict) return { outcome: "invalid_format", detail: invalidDetail, ...withUsage };
          continue;
        }
        if (item.type === "reasoning") {
          hasReasoning = true;
          if (Array.isArray(item.summary)) {
            for (const entry of item.summary) {
              if (isRecord(entry) && typeof entry.text === "string") {
                reasoningParts.push(entry.text);
              }
            }
          }
          continue;
        }
        if (item.type === "message") {
          if (strict && item.role !== "assistant") {
            return { outcome: "invalid_format", detail: invalidDetail, ...withUsage };
          }
          if (!Array.isArray(item.content)) {
            if (strict) return { outcome: "invalid_format", detail: invalidDetail, ...withUsage };
            continue;
          }
          for (const part of item.content) {
            if (!isRecord(part)) {
              if (strict) return { outcome: "invalid_format", detail: invalidDetail, ...withUsage };
              continue;
            }
            if (part.type === "output_text" && typeof part.text === "string") {
              textParts.push(part.text);
            } else if (strict) {
              return { outcome: "invalid_format", detail: invalidDetail, ...withUsage };
            }
          }
          continue;
        }
        if (strict) {
          return { outcome: "invalid_format", detail: invalidDetail, ...withUsage };
        }
      }
      if (textParts.length > 0) {
        return {
          outcome: "ok",
          text: textParts.join(""),
          reasoningOnly: false,
          finishReason,
          ...withUsage,
        };
      }
      if (!strict && typeof payload.output_text === "string") {
        return {
          outcome: "ok",
          text: payload.output_text,
          reasoningOnly: false,
          finishReason,
          ...withUsage,
        };
      }
      if (allowReasoningOnly && hasReasoning) {
        return {
          outcome: "ok",
          text: reasoningParts.join(""),
          reasoningOnly: true,
          finishReason,
          ...withUsage,
        };
      }
      return { outcome: "invalid_format", detail: invalidDetail, ...withUsage };
    }

    case "anthropic-messages": {
      const invalidDetail = "上游返回格式不符合 Anthropic Messages 协议（缺少 content[].text）";
      if (
        ambiguous?.has("content") ||
        ambiguous?.has("stop_reason") ||
        ambiguous?.has("role") ||
        (payload.type !== undefined && payload.type !== "message") ||
        !Array.isArray(payload.content)
      ) {
        return { outcome: "invalid_format", detail: invalidDetail, ...withUsage };
      }
      const stopReason = payload.stop_reason;
      const isTruncated = stopReason === "max_tokens";
      if (strict && isTruncated) {
        return {
          outcome: "ok",
          text: "",
          reasoningOnly: false,
          finishReason: "length",
          ...withUsage,
        };
      }
      const isStop =
        stopReason === "end_turn" || stopReason === "stop_sequence" || stopReason === undefined;
      if (strict && (!isStop || payload.role !== "assistant")) {
        return { outcome: "invalid_format", detail: invalidDetail, ...withUsage };
      }
      const finishReason = isTruncated ? "length" : isStop ? "stop" : "other";
      const textParts: string[] = [];
      const reasoningParts: string[] = [];
      let hasReasoning = false;
      for (const block of payload.content) {
        if (!isRecord(block)) {
          if (strict) return { outcome: "invalid_format", detail: invalidDetail, ...withUsage };
          continue;
        }
        if (block.type === "text" && typeof block.text === "string") {
          textParts.push(block.text);
        } else if (block.type === "thinking" || block.type === "redacted_thinking") {
          hasReasoning = true;
          if (typeof block.thinking === "string") reasoningParts.push(block.thinking);
        } else if (strict) {
          return { outcome: "invalid_format", detail: invalidDetail, ...withUsage };
        }
      }
      if (textParts.length > 0) {
        return {
          outcome: "ok",
          text: textParts.join(""),
          reasoningOnly: false,
          finishReason,
          ...withUsage,
        };
      }
      if (allowReasoningOnly && hasReasoning) {
        return {
          outcome: "ok",
          text: reasoningParts.join(""),
          reasoningOnly: true,
          finishReason,
          ...withUsage,
        };
      }
      return { outcome: "invalid_format", detail: invalidDetail, ...withUsage };
    }

    case "google-generative-ai": {
      const invalidDetail =
        "上游返回格式不符合 Google Gemini 协议（缺少 candidates[].content.parts[].text）";
      if (ambiguous?.has("candidates") || !Array.isArray(payload.candidates)) {
        return { outcome: "invalid_format", detail: invalidDetail, ...withUsage };
      }
      if (strict ? payload.candidates.length !== 1 : payload.candidates.length < 1) {
        return { outcome: "invalid_format", detail: invalidDetail, ...withUsage };
      }
      const candidate = payload.candidates[0];
      if (!isRecord(candidate)) {
        return { outcome: "invalid_format", detail: invalidDetail, ...withUsage };
      }
      const rawFinish = candidate.finishReason;
      const isTruncated = rawFinish === "MAX_TOKENS";
      if (strict && isTruncated) {
        return {
          outcome: "ok",
          text: "",
          reasoningOnly: false,
          finishReason: "length",
          ...withUsage,
        };
      }
      const isStop = rawFinish === "STOP" || rawFinish === undefined;
      if (strict && !isStop) {
        return { outcome: "invalid_format", detail: invalidDetail, ...withUsage };
      }
      const finishReason = isTruncated ? "length" : isStop ? "stop" : "other";
      const content = candidate.content;
      if (!isRecord(content) || !Array.isArray(content.parts)) {
        return { outcome: "invalid_format", detail: invalidDetail, ...withUsage };
      }
      const textParts: string[] = [];
      const reasoningParts: string[] = [];
      let hasReasoning = false;
      for (const part of content.parts) {
        if (!isRecord(part)) {
          if (strict) return { outcome: "invalid_format", detail: invalidDetail, ...withUsage };
          continue;
        }
        if (part.thought === true) {
          hasReasoning = true;
          if (typeof part.text === "string") reasoningParts.push(part.text);
        } else if (typeof part.text === "string") {
          textParts.push(part.text);
        } else if (strict) {
          return { outcome: "invalid_format", detail: invalidDetail, ...withUsage };
        }
      }
      if (textParts.length > 0) {
        return {
          outcome: "ok",
          text: textParts.join(""),
          reasoningOnly: false,
          finishReason,
          ...withUsage,
        };
      }
      if (allowReasoningOnly && hasReasoning) {
        return {
          outcome: "ok",
          text: reasoningParts.join(""),
          reasoningOnly: true,
          finishReason,
          ...withUsage,
        };
      }
      return { outcome: "invalid_format", detail: invalidDetail, ...withUsage };
    }
  }
}

/** 统一单轮非流式协议调用：供连接测试、标题生成与评测打分复用，禁止重定向并限制响应体积。 */
export async function invokeProtocolSingleTurn(
  input: InvokeProtocolSingleTurnInput,
): Promise<ProtocolSingleTurnResult> {
  const fetcher = input.fetcher ?? fetch;
  const { url, headers, body } = buildSingleTurnRequest(input);
  let response: Response;
  try {
    response = await fetcher(url, {
      method: "POST",
      headers,
      body,
      redirect: "error",
      signal: input.signal,
    });
  } catch (error) {
    return { outcome: "transport_error", error, aborted: input.signal.aborted };
  }

  if (!response.ok) {
    const errorLimit = input.maxErrorBytes ?? input.maxResponseBytes;
    const rawBody = await readTruncatedText(response, errorLimit, !input.strict);
    if (input.signal.aborted) {
      return { outcome: "transport_error", error: input.signal.reason, aborted: true };
    }
    let usage: ProtocolSingleTurnUsage | undefined;
    if (rawBody !== "") {
      try {
        const ambiguous = input.strict ? ambiguousJsonFields(rawBody) : undefined;
        const parsed: unknown = JSON.parse(rawBody);
        if (isRecord(parsed)) {
          usage = extractUsage(input.protocol, parsed, ambiguous, input.strict === true);
        }
      } catch {
        usage = undefined;
      }
    }
    return {
      outcome: "http_error",
      status: response.status,
      rawBody,
      ...(usage === undefined ? {} : { usage }),
    };
  }

  let raw: string;
  try {
    raw = await readStrictBoundedText(response, input.maxResponseBytes);
  } catch (error) {
    if (input.signal.aborted) {
      return { outcome: "transport_error", error, aborted: true };
    }
    if (error instanceof Error && error.message === "PROVIDER_RESPONSE_TOO_LARGE") {
      return { outcome: "response_too_large" };
    }
    return { outcome: "invalid_json" };
  }

  let ambiguous: Set<string> | undefined;
  let payload: unknown;
  try {
    if (input.strict) ambiguous = ambiguousJsonFields(raw);
    payload = JSON.parse(raw) as unknown;
  } catch {
    return { outcome: "invalid_json" };
  }
  if (!isRecord(payload)) {
    return { outcome: "invalid_json" };
  }
  return parseSingleTurnPayload(input, payload, ambiguous);
}

/** 按默认模型解析协议执行最小文本请求探活，保留脱敏错误分类。 */
export async function probeModelProvider(input: ProbeModelProviderInput): Promise<void> {
  const configuredModel = input.models.find(
    (candidate) => candidate.id === input.defaultModelId && candidate.enabled,
  );
  if (configuredModel === undefined) {
    throw new ModelProtocolProbeError("模型连接测试失败：默认模型未配置或未启用");
  }
  const protocol = configuredModel.protocol ?? input.protocol;
  const timeoutMs = input.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const result = await invokeProtocolSingleTurn({
    protocol,
    baseUrl: input.baseUrl,
    apiKey: input.apiKey,
    modelId: input.defaultModelId,
    ...(input.providerKey === undefined ? {} : { providerKey: input.providerKey }),
    userPrompt: "Reply with OK.",
    maxOutputTokens: Math.min(configuredModel.maxTokens, 32),
    maxResponseBytes: 64 * 1024,
    maxErrorBytes: 8 * 1024,
    allowReasoningOnly: true,
    signal: AbortSignal.timeout(timeoutMs),
    ...(input.fetcher === undefined ? {} : { fetcher: input.fetcher }),
  });

  switch (result.outcome) {
    case "ok":
      return;
    case "transport_error":
      throw new ModelProtocolProbeError(
        formatProtocolTransportError("模型", result.error, timeoutMs, input.apiKey),
      );
    case "http_error": {
      const snippet = extractSanitizedErrorSnippet(result.rawBody, input.apiKey);
      const summary = formatProtocolHttpStatus(result.status, input.defaultModelId);
      throw new ModelProtocolProbeError(
        redactProbeMessage(
          snippet === undefined
            ? `模型连接测试失败：${summary}`
            : `模型连接测试失败：${summary}：${snippet}`,
          input.apiKey,
          320,
        ),
      );
    }
    case "response_too_large":
      throw new ModelProtocolProbeError("模型连接测试失败：上游响应超过 64 KiB 限制");
    case "invalid_json":
      throw new ModelProtocolProbeError(
        `模型连接测试失败：上游返回非 JSON 响应，请检查接口地址是否为 ${protocolDisplayName(protocol)} 端点`,
      );
    case "invalid_format":
      throw new ModelProtocolProbeError(`模型连接测试失败：${result.detail}`);
  }
}

/** 按协议调用上游模型列表接口发现可用模型（最多读取 4 MiB，禁止重定向）。 */
async function openPublicModelList(
  url: URL,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<Response> {
  const target = await validateExternalHttpsTarget(url.href, { signal });
  const address = target.addresses.find((candidate) => isIP(candidate) === 4) ?? target.address;
  const family = isIP(address);
  // 保留原始 Host 与 TLS 校验名称，连接时固定 DNS 检查通过的地址。
  return new Promise((resolve, reject) => {
    const request = httpsGet(
      target.url,
      {
        agent: false,
        signal,
        family,
        lookup: (_host, _options, callback) => callback(null, address, family),
        headers: { ...headers, "accept-encoding": "identity" },
      },
      (response) => {
        const receivedStatus = response.statusCode ?? 502;
        const status = receivedStatus >= 200 && receivedStatus <= 599 ? receivedStatus : 502;
        const length = response.headers["content-length"];
        const responseHeaders = length === undefined ? undefined : { "content-length": length };
        if (status < 200 || status >= 300 || status === 204 || status === 205) {
          response.destroy();
          resolve(new Response(null, { status }));
          return;
        }
        resolve(
          new Response(Readable.toWeb(response) as ReadableStream<Uint8Array>, {
            status,
            ...(responseHeaders === undefined ? {} : { headers: responseHeaders }),
          }),
        );
      },
    );
    request.once("error", reject);
  });
}

export async function discoverProviderModels(
  input: DiscoverProviderModelsInput,
): Promise<readonly DiscoveredProtocolModel[]> {
  const timeoutMs = input.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const signal = AbortSignal.timeout(timeoutMs);
  const baseUrl = new URL(input.baseUrl);
  if (baseUrl.username !== "" || baseUrl.password !== "") {
    throw new ModelProtocolProbeError("获取可用模型失败：接口地址不能包含凭据");
  }
  const normalizedBase = resolveProtocolBaseUrl(input.protocol, input.baseUrl);
  const builtinHeaders = lookupBuiltinHeaders(input.providerKey, undefined, input.protocol);
  const headers: Record<string, string> = {
    ...builtinHeaders,
    ...buildAuthHeaders(input.protocol, input.apiKey, input.providerKey),
    accept: "application/json",
  };
  let url: URL;
  switch (input.protocol) {
    case "openai-completions":
    case "openai-responses":
      url = joinEndpoint(normalizedBase, "models");
      break;
    case "anthropic-messages":
      url = joinEndpoint(normalizedBase, "v1/models");
      url.searchParams.set("limit", "1000");
      break;
    case "google-generative-ai":
      url = joinEndpoint(normalizedBase, "models");
      url.searchParams.set("pageSize", "1000");
      break;
  }

  const models: DiscoveredProtocolModel[] = [];
  const seenCursors = new Set<string>();
  let remainingBytes = DISCOVER_MAX_RESPONSE_BYTES;
  const cursorParameter = input.protocol === "google-generative-ai" ? "pageToken" : "after_id";
  url.searchParams.delete(cursorParameter);

  for (let page = 0; page < DISCOVER_MAX_PAGES; page++) {
    let response: Response;
    let raw: string;
    try {
      signal.throwIfAborted();
      response = await (input.fetcher === undefined
        ? openPublicModelList(url, headers, signal)
        : input.fetcher(new URL(url.href), { method: "GET", headers, redirect: "error", signal }));
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new ModelProtocolProbeError(discoveryHttpError(response.status));
      }
      raw = await readStrictBoundedText(response, remainingBytes);
      signal.throwIfAborted();
    } catch (error) {
      if (error instanceof ModelProtocolProbeError) throw error;
      if (signal.aborted || (error instanceof Error && error.name === "TimeoutError")) {
        throw new ModelProtocolProbeError(
          `获取可用模型失败：请求超时（超过 ${Math.max(1, Math.round(timeoutMs / 1000))} 秒）`,
        );
      }
      if (error instanceof Error && error.message === "EXTERNAL_TARGET_REJECTED") {
        throw new ModelProtocolProbeError("获取可用模型失败：仅支持可公开访问的 HTTPS 接口地址");
      }
      if (error instanceof Error && error.message === "PROVIDER_RESPONSE_TOO_LARGE") {
        throw new ModelProtocolProbeError("获取可用模型失败：上游模型列表响应超过 4 MiB 限制");
      }
      if (
        error instanceof TypeError &&
        "code" in error &&
        error.code === "ERR_ENCODING_INVALID_ENCODED_DATA"
      ) {
        throw invalidModelListJson(input.protocol);
      }
      throw new ModelProtocolProbeError("获取可用模型失败：无法连接上游或读取模型列表");
    }
    remainingBytes -= Buffer.byteLength(raw);
    let payload: unknown;
    try {
      payload = JSON.parse(raw) as unknown;
    } catch {
      throw invalidModelListJson(input.protocol);
    }
    for (const model of parseModelListPage(input.protocol, payload)) models.push(model);
    const cursor = modelListCursor(input.protocol, payload);
    if (cursor === undefined) return models;
    if (seenCursors.has(cursor)) {
      throw new ModelProtocolProbeError("获取可用模型失败：上游重复返回同一分页游标");
    }
    seenCursors.add(cursor);
    url.searchParams.set(cursorParameter, cursor);
  }
  throw new ModelProtocolProbeError("获取可用模型失败：上游模型列表超过 20 页限制");
}

function discoveryHttpError(status: number): string {
  if (status >= 300 && status < 400) {
    return "获取可用模型失败：接口返回重定向，请填写最终 HTTPS 地址";
  }
  if (status === 404 || status === 405 || status === 501) {
    return `获取可用模型失败：HTTP ${status}，此地址未提供模型列表接口，请核对接口地址`;
  }
  return `获取可用模型失败：${formatProtocolHttpStatus(status)}`;
}

function invalidModelListJson(protocol: ModelProviderProtocol): ModelProtocolProbeError {
  return new ModelProtocolProbeError(
    `获取可用模型失败：上游返回非 JSON 响应，请检查接口地址是否为 ${protocolDisplayName(protocol)} 端点`,
  );
}

function modelListCursor(protocol: ModelProviderProtocol, payload: unknown): string | undefined {
  if (!isRecord(payload)) return undefined;
  const gemini = protocol === "google-generative-ai";
  const cursor = gemini ? payload.nextPageToken : payload.last_id;
  if (gemini ? cursor == null || cursor === "" : payload.has_more !== true) return undefined;
  if (typeof cursor !== "string" || cursor.trim() === "" || cursor.length > 4_096) {
    throw new ModelProtocolProbeError("获取可用模型失败：上游分页游标无效");
  }
  return cursor;
}

function parseModelListPage(
  protocol: ModelProviderProtocol,
  payload: unknown,
): readonly DiscoveredProtocolModel[] {
  const models: DiscoveredProtocolModel[] = [];
  if (protocol === "google-generative-ai") {
    if (!isRecord(payload) || !Array.isArray(payload.models)) {
      throw new ModelProtocolProbeError(
        "获取可用模型失败：上游返回格式不符合 Google Gemini 模型列表协议（缺少 models 数组）",
      );
    }
    for (const entry of payload.models) {
      if (!isRecord(entry) || typeof entry.name !== "string") continue;
      if (
        Array.isArray(entry.supportedGenerationMethods) &&
        !entry.supportedGenerationMethods.includes("generateContent")
      ) {
        continue;
      }
      const id = entry.name.replace(/^models\//u, "").trim();
      if (id === "") continue;
      const displayName =
        typeof entry.displayName === "string" && entry.displayName.trim() !== ""
          ? entry.displayName.trim()
          : id;
      const contextWindow = boundedPositiveInt(entry.inputTokenLimit, 10_000_000);
      const maxTokens = boundedPositiveInt(entry.outputTokenLimit, 10_000_000);
      models.push({
        id,
        name: displayName,
        ...(contextWindow === undefined ? {} : { contextWindow }),
        ...(maxTokens === undefined ? {} : { maxTokens }),
      });
    }
    return models;
  }

  if (protocol === "anthropic-messages") {
    if (!isRecord(payload) || !Array.isArray(payload.data)) {
      throw new ModelProtocolProbeError(
        "获取可用模型失败：上游返回格式不符合 Anthropic 模型列表协议（缺少 data 数组）",
      );
    }
    for (const entry of payload.data) {
      if (!isRecord(entry) || typeof entry.id !== "string") continue;
      const id = entry.id.trim();
      if (id === "") continue;
      const displayName =
        typeof entry.display_name === "string" && entry.display_name.trim() !== ""
          ? entry.display_name.trim()
          : id;
      models.push({ id, name: displayName });
    }
    return models;
  }

  const list = Array.isArray(payload)
    ? payload
    : isRecord(payload) && Array.isArray(payload.data)
      ? payload.data
      : isRecord(payload) && Array.isArray(payload.models)
        ? payload.models
        : undefined;
  if (list === undefined) {
    throw new ModelProtocolProbeError(
      `获取可用模型失败：上游返回格式不符合 ${protocolDisplayName(protocol)} 模型列表协议（缺少 data 数组）`,
    );
  }
  for (const entry of list) {
    const row = isRecord(entry) ? entry : undefined;
    const id = typeof entry === "string" ? entry : (row?.id ?? row?.name);
    if (typeof id !== "string" || id.trim() === "") continue;
    const name =
      typeof row?.name === "string" && row.name.trim() !== "" ? row.name.trim() : id.trim();
    const contextWindow = boundedPositiveInt(row?.context_length, 10_000_000);
    const topProvider = isRecord(row?.top_provider) ? row.top_provider : undefined;
    const maxTokens = boundedPositiveInt(topProvider?.max_completion_tokens, 10_000_000);
    models.push({
      id: id.trim(),
      name,
      ...(contextWindow === undefined ? {} : { contextWindow }),
      ...(maxTokens === undefined ? {} : { maxTokens }),
    });
  }
  return models;
}

/** 构造供 `@hoox/thread-title` `ModelThreadTitleGenerator` 注入的多协议标题调用器。 */
export function createProtocolThreadTitleInvoker(options: {
  readonly protocol: ModelProviderProtocol;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly modelId: string;
  readonly providerKey?: string;
  readonly fetcher?: typeof fetch;
}): (input: {
  readonly systemPrompt: string;
  readonly userPrompt: string;
  readonly maxOutputTokens: number;
  readonly signal: AbortSignal;
}) => Promise<
  | {
      readonly ok: true;
      readonly text: string;
      readonly promptTokens?: number;
      readonly completionTokens?: number;
    }
  | {
      readonly ok: false;
      readonly errorCode: "MODEL_TIMEOUT" | "PROVIDER_UNAVAILABLE" | "INVALID_RESPONSE";
    }
> {
  const base = new URL(options.baseUrl);
  if (base.username !== "" || base.password !== "") {
    throw new TypeError("标题模型 URL 禁止携带凭据");
  }
  if (options.apiKey.trim().length === 0 || Buffer.byteLength(options.apiKey, "utf8") > 8_192) {
    throw new TypeError("标题模型 API Key 无效");
  }
  if (options.modelId.trim().length === 0 || Buffer.byteLength(options.modelId, "utf8") > 512) {
    throw new TypeError("标题模型 ID 无效");
  }
  return async ({ systemPrompt, userPrompt, maxOutputTokens, signal }) => {
    const result = await invokeProtocolSingleTurn({
      protocol: options.protocol,
      baseUrl: options.baseUrl,
      apiKey: options.apiKey,
      modelId: options.modelId,
      ...(options.providerKey === undefined ? {} : { providerKey: options.providerKey }),
      systemPrompt,
      userPrompt,
      maxOutputTokens,
      temperature: 0,
      maxResponseBytes: 65_536,
      maxErrorBytes: 0,
      signal,
      ...(options.fetcher === undefined ? {} : { fetcher: options.fetcher }),
    });
    switch (result.outcome) {
      case "ok":
        return {
          ok: true,
          text: result.text,
          ...(result.usage?.inputTokens === undefined
            ? {}
            : { promptTokens: result.usage.inputTokens }),
          ...(result.usage?.outputTokens === undefined
            ? {}
            : { completionTokens: result.usage.outputTokens }),
        };
      case "transport_error":
        return {
          ok: false,
          errorCode: result.aborted ? "MODEL_TIMEOUT" : "PROVIDER_UNAVAILABLE",
        };
      case "http_error":
        return { ok: false, errorCode: "PROVIDER_UNAVAILABLE" };
      case "response_too_large":
      case "invalid_json":
      case "invalid_format":
        return { ok: false, errorCode: "INVALID_RESPONSE" };
    }
  };
}

export function formatProtocolHttpStatus(status: number, modelId?: string): string {
  switch (status) {
    case 400:
      return "HTTP 400（请求参数或模型不兼容）";
    case 401:
      return "HTTP 401（API Key 无效或未授权）";
    case 403:
      return "HTTP 403（无权访问该接口或模型）";
    case 404:
      return modelId === undefined
        ? "HTTP 404（接口地址不存在）"
        : `HTTP 404（接口地址或默认模型「${modelId}」不存在）`;
    case 408:
      return "HTTP 408（上游请求超时）";
    case 422:
      return "HTTP 422（请求参数无法处理）";
    case 429:
      return "HTTP 429（请求限流或配额不足）";
    default:
      return status >= 500 ? `HTTP ${status}（上游服务异常）` : `HTTP ${status}`;
  }
}

export function formatProtocolTransportError(
  label: "模型" | "记忆" | "获取可用模型",
  error: unknown,
  timeoutMs: number,
  apiKey: string,
): string {
  const prefix = label === "获取可用模型" ? "获取可用模型失败" : `${label}连接测试失败`;
  const err = error instanceof Error ? error : undefined;
  if (err?.name === "TimeoutError" || err?.name === "AbortError") {
    const seconds = Math.max(1, Math.round(timeoutMs / 1000));
    return `${prefix}：请求超时（超过 ${seconds} 秒）`;
  }
  const cause =
    err !== undefined && "cause" in err && typeof err.cause === "object" && err.cause !== null
      ? (err.cause as { readonly code?: unknown; readonly message?: unknown })
      : undefined;
  const causeMessage = typeof cause?.message === "string" ? cause.message : (err?.message ?? "");
  if (/redirect/iu.test(causeMessage)) {
    return `${prefix}：接口返回重定向，请填写最终 HTTPS 地址`;
  }
  const code = typeof cause?.code === "string" ? cause.code : undefined;
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") {
    return `${prefix}：无法解析域名（${code}）`;
  }
  if (code === "ECONNREFUSED") {
    return `${prefix}：目标服务拒绝连接（${code}）`;
  }
  if (code === "ECONNRESET") {
    return `${prefix}：连接被远端重置（${code}）`;
  }
  if (
    code === "ETIMEDOUT" ||
    code === "UND_ERR_CONNECT_TIMEOUT" ||
    code === "UND_ERR_HEADERS_TIMEOUT"
  ) {
    return `${prefix}：连接超时（${code}）`;
  }
  if (
    code !== undefined &&
    (code.startsWith("CERT_") ||
      code.startsWith("ERR_TLS_") ||
      code === "UNABLE_TO_VERIFY_LEAF_SIGNATURE" ||
      code === "DEPTH_ZERO_SELF_SIGNED_CERT")
  ) {
    return `${prefix}：TLS 证书校验失败（${code}）`;
  }
  const safeCode = code === undefined ? "" : redactProbeMessage(code, apiKey, 48);
  return safeCode === ""
    ? `${prefix}：无法连接目标服务`
    : `${prefix}：无法连接目标服务（${safeCode}）`;
}

/** 扫描原始 JSON 文本中出现重复键的顶层字段名，供严格响应解析拒绝歧义报文。 */
export function ambiguousJsonFields(source: string): Set<string> {
  const ambiguous = new Set<string>();
  let index = 0;
  const whitespace = () => {
    while (/\s/u.test(source[index] ?? "")) index++;
  };
  const stringToken = (): string => {
    const start = index++;
    while (index < source.length) {
      const char = source[index++];
      if (char === "\\") index++;
      else if (char === '"') return JSON.parse(source.slice(start, index)) as string;
    }
    throw new SyntaxError("unterminated_json_string");
  };
  const value = (field?: string): void => {
    whitespace();
    if (source[index] === '"') {
      stringToken();
      return;
    }
    if (source[index] === "{") {
      index++;
      whitespace();
      const keys = new Set<string>();
      if (source[index] === "}") {
        index++;
        return;
      }
      for (;;) {
        whitespace();
        if (source[index] !== '"') throw new SyntaxError("invalid_json_object");
        const key = stringToken();
        if (keys.has(key)) ambiguous.add(field ?? key);
        keys.add(key);
        whitespace();
        if (source[index++] !== ":") throw new SyntaxError("invalid_json_object");
        value(field ?? key);
        whitespace();
        const separator = source[index++];
        if (separator === "}") return;
        if (separator !== ",") throw new SyntaxError("invalid_json_object");
      }
    }
    if (source[index] === "[") {
      index++;
      whitespace();
      if (source[index] === "]") {
        index++;
        return;
      }
      for (;;) {
        value(field);
        whitespace();
        const separator = source[index++];
        if (separator === "]") return;
        if (separator !== ",") throw new SyntaxError("invalid_json_array");
      }
    }
    const start = index;
    while (index < source.length && !/[\s,}\]]/u.test(source[index] ?? "")) index++;
    if (start === index) throw new SyntaxError("invalid_json_value");
  };
  value();
  whitespace();
  if (index !== source.length) throw new SyntaxError("trailing_json_data");
  return ambiguous;
}

function extractSanitizedErrorSnippet(raw: string, apiKey: string): string | undefined {
  const trimmed = raw.trim();
  if (trimmed === "") return undefined;
  let extracted: string | undefined;
  try {
    extracted = extractUpstreamErrorMessage(JSON.parse(trimmed) as unknown);
  } catch {
    if (!/^<(?:!doctype|html|[a-z])/iu.test(trimmed)) {
      extracted = trimmed;
    }
  }
  if (extracted === undefined) return undefined;
  const sanitized = redactProbeMessage(extracted, apiKey, 160);
  return sanitized === "" ? undefined : sanitized;
}

export function extractUpstreamErrorMessage(payload: unknown): string | undefined {
  if (Array.isArray(payload) && payload.length > 0) {
    return extractUpstreamErrorMessage(payload[0]);
  }
  if (!isRecord(payload)) return undefined;
  if (isRecord(payload.error)) {
    const nested = payload.error;
    if (typeof nested.message === "string" && nested.message.trim() !== "") return nested.message;
    if (typeof nested.status === "string" && nested.status.trim() !== "") return nested.status;
    if (typeof nested.code === "string" && nested.code.trim() !== "") return nested.code;
    if (typeof nested.type === "string" && nested.type.trim() !== "") return nested.type;
  }
  for (const key of ["error", "message", "detail", "msg"] as const) {
    const candidate = payload[key];
    if (typeof candidate === "string" && candidate.trim() !== "") return candidate;
  }
  return undefined;
}

async function readTruncatedText(
  response: Response,
  maximumBytes: number,
  allowPartial: boolean,
): Promise<string> {
  if (maximumBytes <= 0) {
    await response.body?.cancel().catch(() => undefined);
    return "";
  }
  try {
    const reader = response.body?.getReader();
    if (reader === undefined) return "";
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const item = await reader.read();
        if (item.done) break;
        const remaining = maximumBytes - size;
        if (remaining <= 0) {
          await reader.cancel().catch(() => undefined);
          if (!allowPartial) return "";
          break;
        }
        if (item.value.byteLength > remaining) {
          if (!allowPartial) {
            await reader.cancel().catch(() => undefined);
            return "";
          }
          chunks.push(item.value.subarray(0, remaining));
          size += remaining;
          await reader.cancel().catch(() => undefined);
          break;
        }
        chunks.push(item.value);
        size += item.value.byteLength;
      }
    } finally {
      reader.releaseLock();
    }
    return new TextDecoder("utf-8", { fatal: !allowPartial }).decode(Buffer.concat(chunks, size));
  } catch {
    return "";
  }
}

async function readStrictBoundedText(response: Response, maximumBytes: number): Promise<string> {
  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maximumBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error("PROVIDER_RESPONSE_TOO_LARGE");
  }
  const reader = response.body?.getReader();
  if (reader === undefined) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const item = await reader.read();
      if (item.done) break;
      size += item.value.byteLength;
      if (size > maximumBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error("PROVIDER_RESPONSE_TOO_LARGE");
      }
      chunks.push(item.value);
    }
  } finally {
    reader.releaseLock();
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size));
}

function boundedPositiveInt(value: unknown, maximum: number): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= maximum
    ? value
    : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
