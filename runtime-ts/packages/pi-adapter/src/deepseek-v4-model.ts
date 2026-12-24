import type { Api, Model, ModelThinkingLevel, ThinkingLevelMap } from "@earendil-works/pi-ai";

/** DeepSeek 官方 Oh My Pi 集成使用的稳定模型 ID。 */
export const DEEPSEEK_V4_FLASH_MODEL_ID = "deepseek-v4-flash";
/** 官方当前的 Flash 模型名；旧名仍被接受并指向同一模型，两者须按同一协议处理。 */
export const DEEPSEEK_FLASH_MODEL_ID = "deepseek-flash";
export const DEEPSEEK_V4_FLASH_DEFAULT_THINKING_LEVEL = "high" as const;

const reasoningEffortMap = Object.freeze<ThinkingLevelMap>({
  off: null,
  minimal: null,
  low: null,
  medium: null,
  high: null,
  xhigh: null,
  max: null,
});

export function isOfficialDeepSeekV4FlashModel(modelId: string): boolean {
  return modelId === DEEPSEEK_V4_FLASH_MODEL_ID || modelId === DEEPSEEK_FLASH_MODEL_ID;
}

export function officialDeepSeekV4FlashModelProtocol(): Readonly<
  Pick<Model<"openai-completions">, "reasoning" | "thinkingLevelMap" | "compat">
> {
  return Object.freeze({
    reasoning: true,
    thinkingLevelMap: reasoningEffortMap,
    compat: Object.freeze({
      supportsStore: false,
      supportsDeveloperRole: false,
      supportsReasoningEffort: false,
      supportsUsageInStreaming: true,
      maxTokensField: "max_tokens" as const,
      requiresToolResultName: false,
      requiresAssistantAfterToolResult: false,
      requiresThinkingAsText: false,
      requiresReasoningContentOnAssistantMessages: true,
      thinkingFormat: "deepseek" as const,
      supportsStrictMode: true,
    }),
  });
}

export function defaultModelThinkingLevel(
  model: Pick<Model<Api>, "id" | "reasoning"> & { readonly api?: Api },
): ModelThinkingLevel {
  const isOpenAiCompletions = (model.api ?? "openai-completions") === "openai-completions";
  return (isOpenAiCompletions && isOfficialDeepSeekV4FlashModel(model.id)) || model.reasoning
    ? DEEPSEEK_V4_FLASH_DEFAULT_THINKING_LEVEL
    : "off";
}

/**
 * 当前 Pi 版本尚未公开 DeepSeek 官方配置中的三个兼容字段。这里在最终 payload
 * 边界补齐同义约束：禁用 tool_choice，并保证工具调用消息携带非空 content 与
 * reasoning_content；thinking 始终使用官方启用格式。仅对 openai-completions 生效。
 */
export function normalizeOfficialDeepSeekV4FlashPayload(
  modelId: string,
  payload: unknown,
  api: Api = "openai-completions",
): unknown {
  if (
    api !== "openai-completions" ||
    !isOfficialDeepSeekV4FlashModel(modelId) ||
    !isRecord(payload)
  )
    return payload;
  const { tool_choice: _toolChoice, ...rest } = payload;
  return {
    ...rest,
    thinking: { type: "enabled" },
    ...(Array.isArray(payload.messages)
      ? {
          messages: payload.messages.map((message) => {
            if (
              !isRecord(message) ||
              message.role !== "assistant" ||
              !Array.isArray(message.tool_calls)
            ) {
              return message;
            }
            return {
              ...message,
              content: typeof message.content === "string" ? message.content : "",
              reasoning_content:
                typeof message.reasoning_content === "string" ? message.reasoning_content : "",
            };
          }),
        }
      : {}),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
