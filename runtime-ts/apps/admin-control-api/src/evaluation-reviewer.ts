import { evaluationReviewerPrompt, type EvaluationEvidence } from "@hoox/admin-control";
import type { ModelProviderConfiguration } from "@hoox/admin-control";

const EVALUATION_REVIEWER_MAX_OUTPUT_TOKENS = 256;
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
  if (!model) throw new Error("reviewer_model_unavailable");
  const userTurn = JSON.stringify({
    rubric: input.rubric,
    assertionIndex: input.assertionIndex,
    caseInput: input.caseInput,
    finalReply: input.evidence.finalText,
    toolNames: input.evidence.toolNames,
    artifacts: input.evidence.artifacts,
  });
  if (Buffer.byteLength(userTurn, "utf8") > 48 * 1024)
    throw new Error("reviewer_evidence_too_large");
  if (input.signal.aborted) throw new Error("reviewer_deadline_exceeded");
  const body = JSON.stringify({
    model: model.id,
    max_tokens: Math.min(model.maxTokens, EVALUATION_REVIEWER_MAX_OUTPUT_TOKENS),
    stream: false,
    tools: [],
    response_format: { type: "json_schema", json_schema: RESPONSE_SCHEMA },
    messages: [
      { role: "system", content: evaluationReviewerPrompt() },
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
  return async () => readReviewResponse(await fetch(url, init), model.pricing);
}

async function readReviewResponse(
  response: Response,
  pricing: ModelProviderConfiguration["models"][number]["pricing"],
) {
  const raw = await readBoundedText(response, MAX_RESPONSE_BYTES);
  const ambiguous = ambiguousFields(raw);
  const payload: unknown = JSON.parse(raw);
  if (!isRecord(payload)) throw new Error("reviewer_response_invalid");
  const usage = ambiguous.has("usage") ? undefined : readUsage(payload.usage);
  const usageSnapshot = { ...usage, pricing };

  // 用量先独立返回；评分格式或完成状态无效时，调用方仍能追加权威 usage。
  if (
    !response.ok ||
    ambiguous.has("choices") ||
    !Array.isArray(payload.choices) ||
    payload.choices.length !== 1
  )
    return usageSnapshot;
  const choice = payload.choices[0];
  if (!isRecord(choice) || choice.finish_reason !== "stop" || !isRecord(choice.message))
    return usageSnapshot;
  const message = choice.message;
  if (
    message.role !== "assistant" ||
    message.refusal != null ||
    message.tool_calls != null ||
    message.function_call != null ||
    typeof message.content !== "string" ||
    Buffer.byteLength(message.content, "utf8") > 4_096
  )
    return usageSnapshot;
  let parsed: unknown;
  try {
    if (ambiguousFields(message.content).size) return usageSnapshot;
    parsed = JSON.parse(message.content);
  } catch {
    return usageSnapshot;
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
    return usageSnapshot;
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
