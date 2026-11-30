import {
  evaluationReviewerPrompt,
  type EvaluationEvidence,
  type EvaluationReviewReasonCode,
} from "@hoox/admin-control";
import type { ModelProviderConfiguration } from "@hoox/admin-control";

// 所有评审模型统一使用 min(maxTokens, 2048) 作为输出上限。上限只是封顶，不改变短 JSON 的实际输出量；
// 不依赖管理员配置的 reasoning 标志（它不能在 Demo 上核对），因为强制思考模型的推理 token 会占用输出预算，
// 固定 256 会导致 finish_reason=length。
const EVALUATION_REVIEWER_MAX_OUTPUT_TOKENS = 2048;
const MAX_RESPONSE_BYTES = 32 * 1024;
const MAX_REASON_LENGTH = 2_000;
const RESPONSE_SCHEMA = Object.freeze({
  name: "evaluation_score",
  strict: true,
  schema: {
    type: "object",
    properties: {
      score: { type: "number", minimum: 0, maximum: 1 },
      reason: { type: "string", minLength: 1, maxLength: MAX_REASON_LENGTH },
    },
    required: ["score", "reason"],
    additionalProperties: false,
  },
});

export interface EvaluationReviewerInput {
  readonly model: { readonly modelId: string };
  readonly configuration: ModelProviderConfiguration;
  readonly apiKey: string;
  readonly rubric: string;
  readonly assertionIndex: number;
  readonly caseInput: string;
  readonly evidence: EvaluationEvidence;
  readonly signal: AbortSignal;
}

export function prepareEvaluationReviewer(input: EvaluationReviewerInput) {
  const model = input.configuration.models.find(
    (candidate) => candidate.id === input.model.modelId && candidate.enabled,
  );
  if (!model) throw new Error("review_unavailable");
  const userTurn = JSON.stringify({
    rubric: input.rubric,
    assertionIndex: input.assertionIndex,
    caseInput: input.caseInput,
    finalReply: input.evidence.finalText,
    toolNames: input.evidence.toolNames,
    artifacts: input.evidence.artifacts,
  });
  if (Buffer.byteLength(userTurn, "utf8") > 48 * 1024) throw new Error("review_evidence_too_large");
  if (input.signal.aborted) throw new Error("review_deadline");
  const structured = !requiresJsonObjectFormat(input.configuration.baseUrl);
  // 不支持 json_schema 的 Provider 只能收到 json_object；Schema 写入系统提示，严格解析规则保持不变。
  const systemPrompt = structured
    ? evaluationReviewerPrompt()
    : `${evaluationReviewerPrompt()}\n输出必须是符合以下 JSON Schema 的 JSON 对象：${JSON.stringify(RESPONSE_SCHEMA.schema)}`;
  const body = JSON.stringify({
    model: model.id,
    max_tokens: Math.min(model.maxTokens, EVALUATION_REVIEWER_MAX_OUTPUT_TOKENS),
    stream: false,
    // 空数组在部分 OpenAI 兼容网关上会被拒绝，因此没有工具时直接省略该字段。
    response_format: structured
      ? { type: "json_schema", json_schema: RESPONSE_SCHEMA }
      : { type: "json_object" },
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userTurn },
    ],
  });
  const url = new URL("chat/completions", `${input.configuration.baseUrl.replace(/\/$/u, "")}/`);
  const init: RequestInit = {
    method: "POST",
    redirect: "error",
    signal: input.signal,
    headers: { authorization: `Bearer ${input.apiKey}`, "content-type": "application/json" },
    body,
  };
  return async (): Promise<ReviewOutcome> => {
    let response: Response;
    try {
      response = await fetch(url, init);
    } catch {
      // 不保留底层错误文本：它可能包含 URL、代理信息或网关返回的任意内容。
      return reviewFailure(
        input.signal.aborted ? "review_deadline" : "review_http_error",
        model.pricing,
      );
    }
    return readReviewResponse(response, model.pricing, input.signal);
  };
}

// 识别范围：z.ai 与 bigmodel.cn 及其子域（忽略末尾的根域点）。这些端点的文档只列出 json_object；
// 其他 Provider 保持原有 json_schema 请求。返回 false 时不做猜测，沿用原行为。
function requiresJsonObjectFormat(baseUrl: string): boolean {
  let hostname: string;
  try {
    hostname = new URL(baseUrl).hostname.toLowerCase().replace(/\.$/u, "");
  } catch {
    return false;
  }
  return (
    hostname === "z.ai" ||
    hostname.endsWith(".z.ai") ||
    hostname === "bigmodel.cn" ||
    hostname.endsWith(".bigmodel.cn")
  );
}

export interface ReviewScored {
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly pricing: ModelProviderConfiguration["models"][number]["pricing"];
  readonly score?: number;
  readonly reason?: string;
  readonly reasonCode?: EvaluationReviewReasonCode;
}
type ReviewOutcome = ReviewScored;

function reviewFailure(
  reasonCode: EvaluationReviewReasonCode,
  pricing: ModelProviderConfiguration["models"][number]["pricing"],
): ReviewOutcome {
  return { pricing, reasonCode };
}

async function readReviewResponse(
  response: Response,
  pricing: ModelProviderConfiguration["models"][number]["pricing"],
  signal: AbortSignal,
): Promise<ReviewOutcome> {
  let raw: string;
  try {
    raw = await readBoundedText(response, MAX_RESPONSE_BYTES);
  } catch {
    return reviewFailure(signal.aborted ? "review_deadline" : "review_format_invalid", pricing);
  }
  // 非 2xx 先于报文格式判断：HTML 错误页应归为 HTTP 错误，而不是格式无效。
  // 报文若恰好是 JSON 且含明确用量，仍保留用量（与原行为一致）。
  if (!response.ok) {
    let usage: ReturnType<typeof readUsage>;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (isRecord(parsed) && !ambiguousFields(raw).has("usage")) usage = readUsage(parsed.usage);
    } catch {
      usage = undefined;
    }
    return { ...usage, pricing, reasonCode: "review_http_error" };
  }
  let payload: unknown;
  let ambiguous: Set<string>;
  try {
    ambiguous = ambiguousFields(raw);
    payload = JSON.parse(raw);
  } catch {
    return reviewFailure("review_format_invalid", pricing);
  }
  if (!isRecord(payload)) return reviewFailure("review_format_invalid", pricing);
  const usage = ambiguous.has("usage") ? undefined : readUsage(payload.usage);
  const usageSnapshot = { ...usage, pricing };

  // 用量先独立返回；评分格式或完成状态无效时，调用方仍能追加权威 usage。
  // 原因码只来自固定枚举，不携带报文正文、reasoning 或底层错误。
  if (ambiguous.has("choices") || !Array.isArray(payload.choices) || payload.choices.length !== 1)
    return { ...usageSnapshot, reasonCode: "review_format_invalid" };
  const choice = payload.choices[0];
  if (!isRecord(choice)) return { ...usageSnapshot, reasonCode: "review_format_invalid" };
  // 推理耗尽输出预算时 content 为空，这里必须显式报告截断，而不是当作格式错误静默丢弃。
  if (choice.finish_reason === "length")
    return { ...usageSnapshot, reasonCode: "review_truncated" };
  if (choice.finish_reason !== "stop" || !isRecord(choice.message))
    return { ...usageSnapshot, reasonCode: "review_format_invalid" };
  const message = choice.message;
  if (
    message.role !== "assistant" ||
    message.refusal != null ||
    message.tool_calls != null ||
    message.function_call != null ||
    typeof message.content !== "string" ||
    Buffer.byteLength(message.content, "utf8") > 4_096
  )
    return { ...usageSnapshot, reasonCode: "review_format_invalid" };
  let parsed: unknown;
  try {
    if (ambiguousFields(message.content).size)
      return { ...usageSnapshot, reasonCode: "review_format_invalid" };
    parsed = JSON.parse(message.content);
  } catch {
    return { ...usageSnapshot, reasonCode: "review_format_invalid" };
  }
  if (
    !isRecord(parsed) ||
    Object.keys(parsed).sort().join(",") !== "reason,score" ||
    typeof parsed.score !== "number" ||
    !Number.isFinite(parsed.score) ||
    parsed.score < 0 ||
    parsed.score > 1 ||
    typeof parsed.reason !== "string" ||
    parsed.reason.trim().length === 0 ||
    parsed.reason.length > MAX_REASON_LENGTH ||
    !isPersistableReason(parsed.reason)
  )
    return { ...usageSnapshot, reasonCode: "review_format_invalid" };
  return { ...usageSnapshot, score: parsed.score, reason: parsed.reason };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readUsage(value: unknown): { inputTokens: number; outputTokens: number } | undefined {
  if (
    !isRecord(value) ||
    typeof value.prompt_tokens !== "number" ||
    !Number.isSafeInteger(value.prompt_tokens) ||
    typeof value.completion_tokens !== "number" ||
    !Number.isSafeInteger(value.completion_tokens) ||
    value.prompt_tokens < 0 ||
    value.completion_tokens < 0
  )
    return undefined;
  return { inputTokens: value.prompt_tokens, outputTokens: value.completion_tokens };
}

function isPersistableReason(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code === 0 || (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d))
      return false;
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      index++;
    } else if (code >= 0xdc00 && code <= 0xdfff) return false;
  }
  return true;
}

function ambiguousFields(source: string): Set<string> {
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

async function readBoundedText(response: Response, limit: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("reviewer_response_empty");
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) throw new Error("reviewer_response_too_large");
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
}
