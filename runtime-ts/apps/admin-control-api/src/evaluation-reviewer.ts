import {
  type EvaluationEvidence,
  type EvaluationReviewReasonCode,
  evaluationReviewerPrompt,
  type ModelProviderConfiguration,
  resolveModelProtocol,
  reviewerPriorTurns,
} from "@hoox/admin-control";
import { ambiguousJsonFields, invokeProtocolSingleTurn } from "@hoox/pi-adapter/model-protocol";
import type { EvaluationPriorTurn } from "@hoox/protocol";

// 所有评审模型统一使用 min(maxTokens, 8192) 作为输出上限，不依赖管理员配置的 reasoning 标志。
// 强制思考模型的推理 token 计入该上限，2048 会被思考用尽而得不到评分。上限只封顶，不改变短 JSON 的输出量。
// 调整时须同步评审时限（pg-evaluation-driver 的 REVIEW_TIMEOUT_MS）。
const EVALUATION_REVIEWER_MAX_OUTPUT_TOKENS = 8192;
// 响应体含 reasoning_content，须容得下用满输出上限的思考文本及其 JSON 转义。
const MAX_RESPONSE_BYTES = 256 * 1024;
const MAX_REASON_LENGTH = 2_000;
const RESPONSE_SCHEMA = Object.freeze({
  type: "object",
  properties: {
    score: { type: "number", minimum: 0, maximum: 1 },
    reason: { type: "string", minLength: 1, maxLength: MAX_REASON_LENGTH },
  },
  required: ["score", "reason"],
  additionalProperties: false,
});
// Google Gemini responseSchema 不接受 additionalProperties / minLength / maxLength / minimum / maximum 以外的严格字段；
// 保持最小合法 OBJECT schema，数值范围与理由长度由下方严格解析统一兜底。
const GOOGLE_RESPONSE_SCHEMA = Object.freeze({
  type: "OBJECT",
  properties: {
    score: { type: "NUMBER" },
    reason: { type: "STRING" },
  },
  required: ["score", "reason"],
});

export interface EvaluationReviewerInput {
  readonly model: { readonly modelId: string };
  readonly configuration: ModelProviderConfiguration;
  readonly apiKey: string;
  readonly rubric: string;
  readonly assertionIndex: number;
  readonly caseInput: string;
  readonly priorTurns?: readonly EvaluationPriorTurn[];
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
    ...reviewerPriorTurns(input.priorTurns),
    caseInput: input.caseInput,
    finalReply: input.evidence.finalText,
    toolNames: input.evidence.toolNames,
    artifacts: input.evidence.artifacts,
  });
  if (Buffer.byteLength(userTurn, "utf8") > 48 * 1024) throw new Error("review_evidence_too_large");
  if (input.signal.aborted) throw new Error("review_deadline");

  const protocol = resolveModelProtocol(input.configuration, model);
  const zaiEndpoint =
    protocol === "openai-completions" && isZaiEndpoint(input.configuration.baseUrl);
  // GLM-5.2 起支持 reasoning_effort，默认 max；GLM-5.3 系列强制思考且只接受 max/high/low。
  // 评审取 high：保留深度思考，同时避免默认强度长时间占用输出上限。其他模型不发送该字段。
  const reasoningEffort =
    zaiEndpoint && /^glm-5\.[234](?:$|-)/iu.test(model.id) ? ("high" as const) : undefined;
  const maxOutputTokens = Math.min(model.maxTokens, EVALUATION_REVIEWER_MAX_OUTPUT_TOKENS);

  return async (): Promise<ReviewOutcome> => {
    const result = await invokeProtocolSingleTurn({
      protocol,
      baseUrl: input.configuration.baseUrl,
      apiKey: input.apiKey,
      modelId: model.id,
      providerKey: input.configuration.providerKey,
      systemPrompt: evaluationReviewerPrompt(),
      userPrompt: userTurn,
      maxOutputTokens,
      ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
      structuredOutput: {
        name: "evaluation_score",
        schema: RESPONSE_SCHEMA,
        googleSchema: GOOGLE_RESPONSE_SCHEMA,
        // 智谱端点的文档只列出 json_object。
        preferJsonObject: zaiEndpoint,
      },
      maxResponseBytes: MAX_RESPONSE_BYTES,
      maxErrorBytes: MAX_RESPONSE_BYTES,
      strict: true,
      signal: input.signal,
    });

    switch (result.outcome) {
      case "transport_error":
        // 不保留底层错误文本：它可能包含 URL、代理信息或网关返回的任意内容。
        return reviewFailure(
          result.aborted ? "review_deadline" : "review_http_error",
          model.pricing,
        );
      case "http_error":
        return { ...result.usage, pricing: model.pricing, reasonCode: "review_http_error" };
      case "response_too_large":
      case "invalid_json":
        return reviewFailure("review_format_invalid", model.pricing);
      case "invalid_format":
        return { ...result.usage, pricing: model.pricing, reasonCode: "review_format_invalid" };
      case "ok": {
        const usageSnapshot = { ...result.usage, pricing: model.pricing };
        // 推理耗尽输出预算时正文为空，显式报告截断而非静默归为格式错误。
        if (result.finishReason === "length") {
          return { ...usageSnapshot, reasonCode: "review_truncated" };
        }
        if (result.finishReason !== "stop" || Buffer.byteLength(result.text, "utf8") > 4_096) {
          return { ...usageSnapshot, reasonCode: "review_format_invalid" };
        }
        const text = result.text.trim();
        // 仅接受包住整个 JSON 的单个代码围栏，歧义检查仍针对原始 JSON。
        const json = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/iu.exec(text)?.[1] ?? text;
        let parsed: unknown;
        try {
          if (ambiguousJsonFields(json).size > 0) {
            return { ...usageSnapshot, reasonCode: "review_format_invalid" };
          }
          parsed = JSON.parse(json);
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
        ) {
          return { ...usageSnapshot, reasonCode: "review_format_invalid" };
        }
        return { ...usageSnapshot, score: parsed.score, reason: parsed.reason };
      }
    }
  };
}

// 识别范围：z.ai 与 bigmodel.cn 及其子域（忽略末尾的根域点）。
function isZaiEndpoint(baseUrl: string): boolean {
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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
